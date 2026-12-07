import { AuditAction, ErrorCode, isValidPassword } from '../../../shared';
import { Clock } from '../../../shared-kernel/clock';
import { DomainError } from '../../../shared-kernel/domain-error';
import { IdGenerator } from '../../../shared-kernel/id-generator';
import { AuthRepository, RequestMeta } from '../domain/auth.repository';
import { evaluateLockout, lockoutScopes, stricterLockout } from '../domain/lockout.policy';
import { PasswordHasher } from '../domain/password-hasher';
import { sessionExpiresAt, sessionRemainingMs } from '../domain/session.policy';
import type { IssuedSession } from './auth.types';

export class LoginUseCase {
  constructor(
    private readonly auth: AuthRepository,
    private readonly hasher: PasswordHasher,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  async execute(password: string, meta: RequestMeta): Promise<IssuedSession> {
    if (!isValidPassword(password)) {
      throw new DomainError(ErrorCode.AUTH_PASSWORD_WEAK, 'Password is too weak', 400);
    }

    const now = this.clock.now();
    const scopes = lockoutScopes(meta.ipAddress);
    await this.assertNotLocked(scopes, now, meta);

    const owner = await this.auth.findOwner();
    const valid = await this.hasher.verify(owner?.passwordHash ?? null, password);
    if (!owner || !valid) {
      await this.auth.recordFailedLogin({
        scopes: [...scopes],
        now,
        audit: {
          action: AuditAction.LoginFailure,
          userId: owner?.id ?? null,
          ipAddress: meta.ipAddress,
          metadata: { reason: owner ? 'invalid_password' : 'setup_required' },
        },
      });
      throw new DomainError(
        owner ? ErrorCode.AUTH_INVALID_CREDENTIALS : ErrorCode.AUTH_SETUP_REQUIRED,
        owner ? 'Invalid credentials' : 'Setup required',
        owner ? 401 : 409,
      );
    }

    const sessionId = this.ids.uuid();
    const expiresAt = sessionExpiresAt(now);
    await this.auth.recordSuccessfulLogin({
      userId: owner.id,
      scopesToReset: [...scopes],
      sessionId,
      now,
      expiresAt,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      audit: {
        action: AuditAction.LoginSuccess,
        userId: owner.id,
        ipAddress: meta.ipAddress,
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

  private async assertNotLocked(
    scopes: readonly string[],
    now: Date,
    meta: RequestMeta,
  ): Promise<void> {
    const decisions = await Promise.all(
      scopes.map(async (scope) => evaluateLockout(await this.auth.getLockout(scope), now)),
    );
    const decision = decisions.reduce(stricterLockout);
    if (!decision.locked) return;

    await this.auth.recordFailedLogin({
      scopes: [],
      now,
      audit: {
        action: AuditAction.LoginFailure,
        userId: null,
        ipAddress: meta.ipAddress,
        metadata: { reason: 'locked' },
      },
    });
    throw new DomainError(ErrorCode.AUTH_LOCKED, 'Too many attempts', 429, {
      retryAfterMs: decision.retryAfterMs,
    });
  }
}
