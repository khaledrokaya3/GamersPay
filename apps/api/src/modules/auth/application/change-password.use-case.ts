import { AuditAction, ErrorCode, isValidPassword } from '../../../shared';
import { Clock } from '../../../shared-kernel/clock';
import { DomainError } from '../../../shared-kernel/domain-error';
import { AuthRepository, RequestMeta } from '../domain/auth.repository';
import { evaluateLockout, lockoutScopes, stricterLockout } from '../domain/lockout.policy';
import { PasswordHasher } from '../domain/password-hasher';

export class ChangePasswordUseCase {
  constructor(
    private readonly auth: AuthRepository,
    private readonly hasher: PasswordHasher,
    private readonly clock: Clock,
  ) {}

  async execute(
    userId: string,
    currentPassword: string,
    newPassword: string,
    meta: RequestMeta,
  ): Promise<void> {
    if (!isValidPassword(currentPassword) || !isValidPassword(newPassword)) {
      throw new DomainError(ErrorCode.AUTH_PASSWORD_WEAK, 'Password is too weak', 400);
    }
    if (currentPassword === newPassword) {
      throw new DomainError(ErrorCode.AUTH_PASSWORD_UNCHANGED, 'Password is unchanged', 400);
    }

    const now = this.clock.now();
    const scopes = lockoutScopes(meta.ipAddress);
    const decisions = await Promise.all(
      scopes.map(async (scope) => evaluateLockout(await this.auth.getLockout(scope), now)),
    );
    const decision = decisions.reduce(stricterLockout);
    if (decision.locked) {
      throw new DomainError(ErrorCode.AUTH_LOCKED, 'Too many attempts', 429, {
        retryAfterMs: decision.retryAfterMs,
      });
    }

    const owner = await this.auth.findOwner();
    const matches =
      owner !== null &&
      owner.id === userId &&
      (await this.hasher.verify(owner.passwordHash, currentPassword));
    if (!matches) {
      await this.auth.recordFailedLogin({
        scopes: [...scopes],
        now,
        audit: {
          action: AuditAction.LoginFailure,
          userId,
          ipAddress: meta.ipAddress,
          metadata: { reason: 'current_password' },
        },
      });
      throw new DomainError(
        ErrorCode.AUTH_CURRENT_PASSWORD_INVALID,
        'Current password is incorrect',
        401,
      );
    }

    await this.auth.changePassword({
      userId,
      passwordHash: await this.hasher.hash(newPassword),
      scopesToReset: [...scopes],
      now,
      audit: {
        action: AuditAction.PasswordChange,
        userId,
        ipAddress: meta.ipAddress,
      },
    });
  }
}
