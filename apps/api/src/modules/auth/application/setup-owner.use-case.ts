import { AuditAction, ErrorCode, isValidPassword } from '../../../shared';
import { Clock } from '../../../shared-kernel/clock';
import { DomainError, SetupAlreadyCompleteError } from '../../../shared-kernel/domain-error';
import { IdGenerator } from '../../../shared-kernel/id-generator';
import { AuthRepository, RequestMeta } from '../domain/auth.repository';
import { PasswordHasher } from '../domain/password-hasher';
import { sessionExpiresAt, sessionRemainingMs } from '../domain/session.policy';
import type { IssuedSession } from './auth.types';

export class SetupOwnerUseCase {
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
    const existing = await this.auth.findOwner();
    if (existing) {
      throw new DomainError(ErrorCode.AUTH_SETUP_ALREADY_COMPLETE, 'Setup already completed', 409);
    }

    const now = this.clock.now();
    const expiresAt = sessionExpiresAt(now);
    const sessionId = this.ids.uuid();
    const passwordHash = await this.hasher.hash(password);

    try {
      const created = await this.auth.createOwnerAndSession({
        passwordHash,
        sessionId,
        now,
        expiresAt,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        audit: {
          action: AuditAction.SetupComplete,
          userId: null,
          ipAddress: meta.ipAddress,
        },
      });
      return {
        userId: created.userId,
        sessionId,
        issuedAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
        remainingMs: sessionRemainingMs(expiresAt, now),
      };
    } catch (error) {
      if (error instanceof SetupAlreadyCompleteError) {
        throw new DomainError(
          ErrorCode.AUTH_SETUP_ALREADY_COMPLETE,
          'Setup already completed',
          409,
        );
      }
      throw error;
    }
  }
}
