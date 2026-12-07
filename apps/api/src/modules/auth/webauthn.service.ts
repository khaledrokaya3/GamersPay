import { randomUUID } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransportFuture,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { AuditAction, ErrorCode } from '../../shared';
import { Database } from '../../db/database';
import { DomainError } from '../../shared-kernel/domain-error';
import { Clock } from '../../shared-kernel/clock';
import { AuthRepository, RequestMeta } from './domain/auth.repository';
import { evaluateLockout, lockoutScopes, stricterLockout } from './domain/lockout.policy';
import { sessionExpiresAt, sessionRemainingMs } from './domain/session.policy';
import { writeAudit } from './infrastructure/prisma-auth.repository';
import type { IssuedSession } from './application/auth.types';

const CHALLENGE_MS = 5 * 60 * 1000;
const KNOWN_TRANSPORTS = new Set([
  'ble',
  'cable',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
]);

interface StoredCredential {
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string | null;
}

export interface WebauthnDevice {
  id: string;
  deviceKind: string;
  ipAddress: string | null;
  location: string | null;
  lastUsedAt: string | null;
}

export class WebauthnService {
  private ready: Promise<void> | null = null;

  constructor(
    private readonly db: Database,
    private readonly auth: AuthRepository,
    private readonly clock: Clock,
  ) {}

  async enabled(): Promise<boolean> {
    try {
      await this.ensure();
    } catch {
      return false;
    }
    const row = await this.db.one<{ total: number }>(
      `SELECT COUNT(*) AS total FROM webauthn_credentials`,
    );
    return (row?.total ?? 0) > 0;
  }

  async list(): Promise<WebauthnDevice[]> {
    await this.ensure();
    const rows = await this.db.query<{
      id: string;
      deviceKind: string | null;
      ipAddress: string | null;
      location: string | null;
      lastUsedAt: Date | null;
      createdAt: Date;
    }>(
      `SELECT id, device_kind AS deviceKind, ip_address AS ipAddress, location,
              last_used_at AS lastUsedAt, created_at AS createdAt
       FROM webauthn_credentials
       ORDER BY COALESCE(last_used_at, created_at) DESC`,
    );
    return rows.map((row) => ({
      id: row.id,
      deviceKind: row.deviceKind || 'computer',
      ipAddress: row.ipAddress,
      location: row.location,
      lastUsedAt: new Date(row.lastUsedAt ?? row.createdAt).toISOString(),
    }));
  }

  async registrationOptions(rpId: string) {
    await this.ensure();
    const owner = await this.requireOwner();
    const existing = await this.credentials();
    const options = await generateRegistrationOptions({
      rpName: 'Money Tracker',
      rpID: rpId,
      userName: 'owner',
      userDisplayName: 'Owner',
      userID: new TextEncoder().encode(owner.id),
      attestationType: 'none',
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'preferred',
        userVerification: 'required',
      },
      preferredAuthenticatorType: 'localDevice',
      excludeCredentials: existing.map((item) => ({
        id: item.credentialId,
        transports: transportsOf(item.transports),
      })),
    });
    await this.saveChallenge('register', options.challenge);
    return options;
  }

  async verifyRegistration(
    response: RegistrationResponseJSON,
    origin: string,
    rpId: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.ensure();
    const owner = await this.requireOwner();
    const challenge = await this.takeChallenge('register');
    let verified;
    try {
      verified = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
        requireUserVerification: true,
      });
    } catch {
      throw new DomainError(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid credentials', 401);
    }
    if (!verified.verified) {
      throw new DomainError(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid credentials', 401);
    }
    const credential = verified.registrationInfo.credential;
    const now = this.clock.now();
    const place = await placeOf(meta.ipAddress);
    await this.db.transaction(async (tx) => {
      await tx.exec(
        `INSERT INTO webauthn_credentials (id, user_id, credential_id, public_key, counter, transports, created_at, device_kind, ip_address, location, last_used_at)
         VALUES (@id, @userId, @credentialId, @publicKey, @counter, @transports, @createdAt, @deviceKind, @ipAddress, @location, @createdAt)`,
        {
          id: randomUUID(),
          userId: owner.id,
          credentialId: credential.id,
          publicKey: Buffer.from(credential.publicKey).toString('base64url'),
          counter: credential.counter,
          transports: response.response.transports?.join(',') ?? null,
          createdAt: now,
          deviceKind: deviceKind(meta.userAgent),
          ipAddress: meta.ipAddress,
          location: place,
        },
      );
      await writeAudit(
        tx,
        {
          action: AuditAction.WebauthnRegister,
          userId: owner.id,
          ipAddress: meta.ipAddress,
        },
        now,
      );
    });
  }

  async authenticationOptions(rpId: string, meta: RequestMeta) {
    await this.ensure();
    await this.assertNotLocked(meta);
    const existing = await this.credentials();
    if (existing.length === 0) {
      throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
    }
    const options = await generateAuthenticationOptions({
      rpID: rpId,
      userVerification: 'required',
      allowCredentials: existing.map((item) => ({
        id: item.credentialId,
        transports: transportsOf(item.transports),
      })),
    });
    await this.saveChallenge('login', options.challenge);
    return options;
  }

  async verifyAuthentication(
    response: AuthenticationResponseJSON,
    origin: string,
    rpId: string,
    meta: RequestMeta,
  ): Promise<IssuedSession> {
    await this.ensure();
    await this.assertNotLocked(meta);
    const stored = (await this.credentials()).find((item) => item.credentialId === response.id);
    const challenge = await this.takeChallenge('login');
    if (!stored) {
      await this.fail(meta, 'unknown');
      throw new DomainError(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid credentials', 401);
    }
    let verified;
    try {
      verified = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
        requireUserVerification: true,
        credential: {
          id: stored.credentialId,
          publicKey: new Uint8Array(Buffer.from(stored.publicKey, 'base64url')),
          counter: stored.counter,
          transports: transportsOf(stored.transports),
        },
      });
    } catch {
      await this.fail(meta, 'invalid');
      throw new DomainError(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid credentials', 401);
    }
    if (!verified.verified) {
      await this.fail(meta, 'invalid');
      throw new DomainError(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid credentials', 401);
    }
    const place = await placeOf(meta.ipAddress);
    await this.db.exec(
      `UPDATE webauthn_credentials
       SET counter = @counter, last_used_at = @now, ip_address = @ipAddress, location = @location, device_kind = @deviceKind
       WHERE credential_id = @credentialId`,
      {
        counter: verified.authenticationInfo.newCounter,
        credentialId: stored.credentialId,
        now: this.clock.now(),
        ipAddress: meta.ipAddress,
        location: place,
        deviceKind: deviceKind(meta.userAgent),
      },
    );
    const owner = await this.requireOwner();
    const now = this.clock.now();
    const sessionId = randomUUID();
    const expiresAt = sessionExpiresAt(now);
    await this.auth.recordSuccessfulLogin({
      userId: owner.id,
      scopesToReset: [...lockoutScopes(meta.ipAddress)],
      sessionId,
      now,
      expiresAt,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      audit: {
        action: AuditAction.LoginSuccess,
        userId: owner.id,
        ipAddress: meta.ipAddress,
        metadata: { method: 'webauthn' },
      },
    });
    return {
      userId: owner.id,
      sessionId,
      issuedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      remainingMs: sessionRemainingMs(expiresAt, now),
    };
  }

  async removeOne(id: string, meta: RequestMeta): Promise<void> {
    await this.ensure();
    const owner = await this.requireOwner();
    const now = this.clock.now();
    const removed = await this.db.exec(`DELETE FROM webauthn_credentials WHERE id = @id`, { id });
    if (removed === 0) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
    await writeAudit(
      this.db,
      {
        action: AuditAction.WebauthnRemove,
        userId: owner.id,
        ipAddress: meta.ipAddress,
      },
      now,
    );
  }

  async remove(meta: RequestMeta): Promise<void> {
    await this.ensure();
    const owner = await this.requireOwner();
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      await tx.exec(`DELETE FROM webauthn_credentials`);
      await tx.exec(`DELETE FROM webauthn_challenges`);
      await writeAudit(
        tx,
        {
          action: AuditAction.WebauthnRemove,
          userId: owner.id,
          ipAddress: meta.ipAddress,
        },
        now,
      );
    });
  }

  private async requireOwner() {
    const owner = await this.auth.findOwner();
    if (!owner) throw new DomainError(ErrorCode.AUTH_SETUP_REQUIRED, 'Setup required', 409);
    return owner;
  }

  private async credentials(): Promise<StoredCredential[]> {
    return this.db.query<StoredCredential>(
      `SELECT credential_id AS credentialId, public_key AS publicKey, counter, transports
       FROM webauthn_credentials`,
    );
  }

  private async saveChallenge(purpose: string, challenge: string): Promise<void> {
    const now = this.clock.now();
    const expiresAt = new Date(now.getTime() + CHALLENGE_MS);
    await this.db.exec(`DELETE FROM webauthn_challenges WHERE purpose = @purpose`, { purpose });
    await this.db.exec(
      `INSERT INTO webauthn_challenges (id, purpose, challenge, expires_at)
       VALUES (@id, @purpose, @challenge, @expiresAt)`,
      { id: randomUUID(), purpose, challenge, expiresAt },
    );
  }

  private async takeChallenge(purpose: string): Promise<string> {
    const now = this.clock.now();
    const row = await this.db.one<{ challenge: string }>(
      `SELECT challenge FROM webauthn_challenges WHERE purpose = @purpose AND expires_at > @now`,
      { purpose, now },
    );
    await this.db.exec(`DELETE FROM webauthn_challenges WHERE purpose = @purpose`, { purpose });
    if (!row) throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400);
    return row.challenge;
  }

  private async fail(meta: RequestMeta, reason: string): Promise<void> {
    const owner = await this.auth.findOwner();
    await this.auth.recordFailedLogin({
      scopes: [...lockoutScopes(meta.ipAddress)],
      now: this.clock.now(),
      audit: {
        action: AuditAction.LoginFailure,
        userId: owner?.id ?? null,
        ipAddress: meta.ipAddress,
        metadata: { reason, method: 'webauthn' },
      },
    });
  }

  private async assertNotLocked(meta: RequestMeta): Promise<void> {
    const now = this.clock.now();
    const scopes = lockoutScopes(meta.ipAddress);
    const decisions = await Promise.all(
      scopes.map(async (scope) => evaluateLockout(await this.auth.getLockout(scope), now)),
    );
    const decision = decisions.reduce(stricterLockout);
    if (!decision.locked) return;
    throw new DomainError(ErrorCode.AUTH_LOCKED, 'Too many attempts', 429, {
      retryAfterMs: decision.retryAfterMs,
    });
  }

  private ensure(): Promise<void> {
    this.ready ??= this.createTables().catch((error: unknown) => {
      this.ready = null;
      throw error;
    });
    return this.ready;
  }

  private async createTables(): Promise<void> {
    await this.db.exec(
      `IF OBJECT_ID(N'dbo.webauthn_credentials', N'U') IS NULL
       CREATE TABLE dbo.webauthn_credentials (
         id uniqueidentifier NOT NULL CONSTRAINT PK_webauthn_credentials PRIMARY KEY,
         user_id uniqueidentifier NOT NULL,
         credential_id nvarchar(1024) NOT NULL,
         public_key nvarchar(max) NOT NULL,
         counter int NOT NULL,
         transports nvarchar(200) NULL,
         created_at datetime2 NOT NULL,
         device_kind nvarchar(40) NULL,
         ip_address nvarchar(64) NULL,
         location nvarchar(120) NULL,
         last_used_at datetime2 NULL,
         CONSTRAINT UQ_webauthn_credential_id UNIQUE (credential_id)
       )`,
    );
    for (const column of [
      `IF COL_LENGTH('dbo.webauthn_credentials', 'device_kind') IS NULL ALTER TABLE dbo.webauthn_credentials ADD device_kind nvarchar(40) NULL`,
      `IF COL_LENGTH('dbo.webauthn_credentials', 'ip_address') IS NULL ALTER TABLE dbo.webauthn_credentials ADD ip_address nvarchar(64) NULL`,
      `IF COL_LENGTH('dbo.webauthn_credentials', 'location') IS NULL ALTER TABLE dbo.webauthn_credentials ADD location nvarchar(120) NULL`,
      `IF COL_LENGTH('dbo.webauthn_credentials', 'last_used_at') IS NULL ALTER TABLE dbo.webauthn_credentials ADD last_used_at datetime2 NULL`,
    ]) {
      await this.db.exec(column);
    }
    await this.db.exec(
      `IF OBJECT_ID(N'dbo.webauthn_challenges', N'U') IS NULL
       CREATE TABLE dbo.webauthn_challenges (
         id uniqueidentifier NOT NULL CONSTRAINT PK_webauthn_challenges PRIMARY KEY,
         purpose nvarchar(16) NOT NULL,
         challenge nvarchar(200) NOT NULL,
         expires_at datetime2 NOT NULL
       )`,
    );
  }
}

function deviceKind(userAgent: string | null): string {
  const ua = userAgent ?? '';
  if (/iPhone/i.test(ua)) return 'iphone';
  if (/iPad/i.test(ua)) return 'ipad';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Mac OS X/i.test(ua)) return 'mac';
  if (/Linux/i.test(ua)) return 'linux';
  return 'computer';
}

function isLocalIp(ip: string): boolean {
  return (
    ip === 'unknown' ||
    ip === '::1' ||
    ip.startsWith('127.') ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip) ||
    ip.startsWith('::ffff:127.')
  );
}

async function placeOf(ip: string): Promise<string> {
  if (isLocalIp(ip)) return 'local';
  try {
    const response = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return '';
    const body = (await response.json()) as { success?: boolean; city?: string; country?: string };
    if (!body.success) return '';
    return [body.city, body.country].filter(Boolean).join(', ');
  } catch {
    return '';
  }
}

function transportsOf(value: string | null): AuthenticatorTransportFuture[] | undefined {
  if (!value) return undefined;
  const items = value.split(',').filter((item) => KNOWN_TRANSPORTS.has(item));
  return items.length > 0 ? (items as AuthenticatorTransportFuture[]) : undefined;
}
