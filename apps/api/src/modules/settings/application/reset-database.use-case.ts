import { ErrorCode, isValidPassword } from '../../../shared';
import { DomainError } from '../../../shared-kernel/domain-error';
import { AuthRepository, RequestMeta } from '../../auth/domain/auth.repository';
import { PasswordHasher } from '../../auth/domain/password-hasher';
import { DatabaseResetService } from '../database-reset.service';

/**
 * Verifies the current owner password, then resets the website database.
 * A wrong password throws before the reset service is touched, so a failed
 * attempt performs zero database writes (no lockout/audit rows either).
 */
export class ResetDatabaseUseCase {
  constructor(
    private readonly auth: AuthRepository,
    private readonly hasher: PasswordHasher,
    private readonly resetService: DatabaseResetService,
  ) {}

  async execute(userId: string, password: string, meta: RequestMeta): Promise<void> {
    if (!isValidPassword(password)) {
      throw new DomainError(ErrorCode.AUTH_PASSWORD_WEAK, 'Password is too weak', 400);
    }
    const owner = await this.auth.findOwner();
    const matches =
      owner !== null &&
      owner.id === userId &&
      (await this.hasher.verify(owner.passwordHash, password));
    if (!matches) {
      throw new DomainError(
        ErrorCode.AUTH_CURRENT_PASSWORD_INVALID,
        'Current password is incorrect',
        401,
      );
    }
    // The single 'database.reset' audit row is written by the reset service
    // after the rebuild, because the old audit_logs table no longer exists.
    await this.resetService.reset(meta);
  }
}
