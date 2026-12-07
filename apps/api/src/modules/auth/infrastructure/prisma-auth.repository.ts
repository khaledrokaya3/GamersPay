import { randomUUID } from 'node:crypto';
import { sanitizeAuditMetadata } from '../../../shared';
import { Database, isUniqueViolation, type Sql } from '../../../db/database';
import { SetupAlreadyCompleteError } from '../../../shared-kernel/domain-error';
import { AuditWrite, AuthRepository, OwnerRecord, SessionRecord } from '../domain/auth.repository';
import { LockoutSnapshot } from '../domain/lockout.policy';

export class PrismaAuthRepository extends AuthRepository {
  constructor(private readonly db: Database) {
    super();
  }

  override async findOwner(): Promise<OwnerRecord | null> {
    return this.db.one<OwnerRecord>(
      `SELECT id, password_hash AS passwordHash FROM users WHERE singleton_key = N'owner'`,
    );
  }

  override async getLockout(scope: string): Promise<LockoutSnapshot> {
    const row = await this.db.one<{ failures: number; lastFailureAt: Date | null }>(
      `SELECT failures, last_failure_at AS lastFailureAt FROM lockout_counters WHERE scope = @scope`,
      { scope },
    );
    if (!row) return { consecutiveFailures: 0, lastFailureAt: null };
    return { consecutiveFailures: row.failures, lastFailureAt: row.lastFailureAt };
  }

  override async createOwnerAndSession(input: {
    passwordHash: string;
    sessionId: string;
    now: Date;
    expiresAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
    audit: AuditWrite;
  }): Promise<{ userId: string }> {
    try {
      return await this.dbTransaction(async (tx) => {
        const userId = randomUUID();
        await tx.exec(
          `INSERT INTO users (id, password_hash, created_at, password_changed_at)
           VALUES (@id, @passwordHash, @now, @now)`,
          { id: userId, passwordHash: input.passwordHash, now: input.now },
        );
        await tx.exec(`INSERT INTO app_settings (id, updated_at) VALUES (N'singleton', @now)`, {
          now: input.now,
        });
        await tx.exec(
          `INSERT INTO sessions (id, user_id, created_at, expires_at, ip_address, user_agent)
           VALUES (@id, @userId, @now, @expiresAt, @ipAddress, @userAgent)`,
          {
            id: input.sessionId,
            userId,
            now: input.now,
            expiresAt: input.expiresAt,
            ipAddress: input.ipAddress,
            userAgent: input.userAgent,
          },
        );
        await writeAudit(tx, { ...input.audit, userId }, input.now);
        return { userId };
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new SetupAlreadyCompleteError();
      throw error;
    }
  }

  override async recordFailedLogin(input: {
    scopes: string[];
    now: Date;
    audit: AuditWrite;
  }): Promise<void> {
    await this.dbTransaction(async (tx) => {
      for (const scope of input.scopes) await bumpLockout(tx, scope, input.now, true);
      await writeAudit(tx, input.audit, input.now);
    });
  }

  override async recordSuccessfulLogin(input: {
    userId: string;
    scopesToReset: string[];
    sessionId: string;
    now: Date;
    expiresAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
    audit: AuditWrite;
  }): Promise<void> {
    await this.dbTransaction(async (tx) => {
      for (const scope of input.scopesToReset) await bumpLockout(tx, scope, input.now, false);
      await tx.exec(
        `INSERT INTO sessions (id, user_id, created_at, expires_at, ip_address, user_agent)
         VALUES (@id, @userId, @now, @expiresAt, @ipAddress, @userAgent)`,
        {
          id: input.sessionId,
          userId: input.userId,
          now: input.now,
          expiresAt: input.expiresAt,
          ipAddress: input.ipAddress,
          userAgent: input.userAgent,
        },
      );
      await writeAudit(tx, input.audit, input.now);
    });
  }

  override async findSession(sessionId: string): Promise<SessionRecord | null> {
    return this.db.one<SessionRecord>(
      `SELECT id, user_id AS userId, created_at AS createdAt, expires_at AS expiresAt, revoked_at AS revokedAt
       FROM sessions WHERE id = @id`,
      { id: sessionId },
    );
  }

  override async revokeSession(input: {
    sessionId: string;
    now: Date;
    audit: AuditWrite;
  }): Promise<void> {
    await this.dbTransaction(async (tx) => {
      await tx.exec(`UPDATE sessions SET revoked_at = @now WHERE id = @id AND revoked_at IS NULL`, {
        id: input.sessionId,
        now: input.now,
      });
      await writeAudit(tx, input.audit, input.now);
    });
  }

  override async changePassword(input: {
    userId: string;
    passwordHash: string;
    scopesToReset: string[];
    now: Date;
    audit: AuditWrite;
  }): Promise<void> {
    await this.dbTransaction(async (tx) => {
      await tx.exec(
        `UPDATE users SET password_hash = @passwordHash, password_changed_at = @now WHERE id = @id`,
        { id: input.userId, passwordHash: input.passwordHash, now: input.now },
      );
      await tx.exec(
        `UPDATE sessions SET revoked_at = @now WHERE user_id = @userId AND revoked_at IS NULL`,
        { userId: input.userId, now: input.now },
      );
      for (const scope of input.scopesToReset) await bumpLockout(tx, scope, input.now, false);
      await writeAudit(tx, input.audit, input.now);
    });
  }

  private dbTransaction<T>(run: (tx: Sql) => Promise<T>): Promise<T> {
    return this.db.transaction(run);
  }
}

async function bumpLockout(db: Sql, scope: string, now: Date, increment: boolean): Promise<void> {
  if (increment) {
    await db.exec(
      `MERGE lockout_counters AS target
       USING (SELECT @scope AS scope) AS source ON target.scope = source.scope
       WHEN MATCHED THEN UPDATE SET failures = target.failures + 1, last_failure_at = @now, updated_at = @now
       WHEN NOT MATCHED THEN INSERT (scope, failures, last_failure_at, updated_at)
         VALUES (@scope, 1, @now, @now);`,
      { scope, now },
    );
    return;
  }
  await db.exec(
    `MERGE lockout_counters AS target
     USING (SELECT @scope AS scope) AS source ON target.scope = source.scope
     WHEN MATCHED THEN UPDATE SET failures = 0, last_failure_at = NULL, updated_at = @now
     WHEN NOT MATCHED THEN INSERT (scope, failures, last_failure_at, updated_at)
       VALUES (@scope, 0, NULL, @now);`,
    { scope, now },
  );
}

export async function writeAudit(db: Sql, audit: AuditWrite, createdAt: Date): Promise<void> {
  const metadata = sanitizeAuditMetadata(audit.metadata);
  await db.exec(
    `INSERT INTO audit_logs (id, action, user_id, ip_address, metadata, created_at)
     VALUES (@id, @action, @userId, @ipAddress, @metadata, @createdAt)`,
    {
      id: randomUUID(),
      action: audit.action,
      userId: audit.userId,
      ipAddress: audit.ipAddress,
      metadata: metadata ? JSON.stringify(metadata) : null,
      createdAt,
    },
  );
}
