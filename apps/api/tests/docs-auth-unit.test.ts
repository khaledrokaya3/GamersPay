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

// Defect 5 regression: /api/docs and /api/docs/json used to be exempt from the
// session hook (isDocs), so the full API spec was public. They must behave
// like every other /api route: 401 without a session, 200 with one.
test('API docs require a session: 401 unauthenticated, 200 authenticated', async () => {
  const now = new Date();
  let storedSession: SessionRecord | null = null;
  const tx: Sql = {
    one: async (statement) =>
      statement.includes('FROM sessions') ? (storedSession as never) : null,
    query: async () => [],
    exec: async (statement, params: Record<string, SqlValue> = {}) => {
      if (statement.includes('INSERT INTO sessions')) {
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
    const unauthenticatedSpec = await app.inject({ method: 'GET', url: '/api/docs/json' });
    assert.equal(unauthenticatedSpec.statusCode, 401, unauthenticatedSpec.body);
    const unauthenticatedUi = await app.inject({ method: 'GET', url: '/api/docs/' });
    assert.equal(unauthenticatedUi.statusCode, 401, unauthenticatedUi.body);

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

    const authenticatedSpec = await app.inject({
      method: 'GET',
      url: '/api/docs/json',
      cookies: { mt_session: cookie.value },
    });
    assert.equal(authenticatedSpec.statusCode, 200, authenticatedSpec.body);
    const spec = authenticatedSpec.json<{ paths: Record<string, unknown> }>();
    assert.ok(spec.paths['/api/auth/session'], 'spec should describe the API routes');
  } finally {
    await app.close();
  }
});
