import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/create-app';
import type { AppContext } from '../src/context';
import type { Database, Sql, SqlValue } from '../src/db/database';
import { SetupOwnerUseCase } from '../src/modules/auth/application/setup-owner.use-case';
import { GetSessionUseCase } from '../src/modules/auth/application/get-session.use-case';
import type { SessionRecord } from '../src/modules/auth/domain/auth.repository';
import { PrismaAuthRepository } from '../src/modules/auth/infrastructure/prisma-auth.repository';
import { JwtSessionTokenizer } from '../src/modules/auth/infrastructure/jwt-session.tokenizer';
import { CryptoIdGenerator } from '../src/shared-kernel/id-generator';
import type { EnvService } from '../src/config/env.service';

test('the first setup session accepts SQL Server GUID casing and still enforces identity and lifetime', async () => {
  const now = new Date();
  let storedSession: SessionRecord | null = null;
  const tx: Sql = {
    one: async (statement) =>
      statement.includes('FROM sessions') ? (storedSession as never) : null,
    query: async () => [],
    exec: async (statement, params: Record<string, SqlValue> = {}) => {
      if (statement.includes('INSERT INTO sessions')) {
        // tedious returns uniqueidentifier values in uppercase by default.
        storedSession = {
          id: String(params.id).toUpperCase(),
          userId: String(params.userId).toUpperCase(),
          createdAt: params.now as Date,
          expiresAt: params.expiresAt as Date,
          revokedAt: null,
        };
      }
      return 1;
    },
  };
  const db = {
    ...tx,
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as Database;
  const auth = new PrismaAuthRepository(db);
  const clock = { now: () => now };
  const env = {
    config: {
      jwtSecret: 'test-only-session-signing-key-with-32-characters',
      trustProxy: false,
      isProduction: false,
      cookieSecure: false,
      frontendOrigin: 'http://localhost:5173',
    },
  } as EnvService;
  const tokens = new JwtSessionTokenizer(env);
  const ctx = {
    env,
    clock,
    auth,
    tokens,
    setupOwner: new SetupOwnerUseCase(
      auth,
      { hash: async () => 'test-only-password-hash', verify: async () => true },
      clock,
      new CryptoIdGenerator(),
    ),
    session: new GetSessionUseCase(auth, clock),
  } as unknown as AppContext;
  const app = await createApp(ctx);
  try {
    const csrf = 'a'.repeat(64);
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      cookies: { csrf_token: csrf },
      headers: { 'x-csrf-token': csrf },
      payload: { password: '12345678' },
    });
    assert.equal(setup.statusCode, 200, setup.body);
    const cookie = setup.cookies.find((entry) => entry.name === 'mt_session');
    assert.ok(cookie);
    const request = (token = cookie.value) =>
      app.inject({ method: 'GET', url: '/api/auth/session', cookies: { mt_session: token } });

    const accepted = await request();
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.ok(accepted.json<{ remainingMs: number }>().remainingMs > 0);
    assert.ok(storedSession);
    const session = storedSession as SessionRecord;
    const unrelated = await tokens.sign({
      userId: '00000000-0000-4000-8000-000000000099',
      sessionId: session.id,
      issuedAt: now,
      expiresAt: session.expiresAt,
    });
    assert.equal((await request(unrelated)).statusCode, 401);
    session.revokedAt = now;
    assert.equal((await request()).statusCode, 401);
    session.revokedAt = null;
    session.expiresAt = now;
    assert.equal((await request()).statusCode, 401);
  } finally {
    await app.close();
  }
});
