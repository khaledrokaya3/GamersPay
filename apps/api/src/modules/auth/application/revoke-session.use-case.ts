import { AuditAction } from '../../../shared';
import { Clock } from '../../../shared-kernel/clock';
import { AuthRepository, RequestMeta } from '../domain/auth.repository';

export class RevokeSessionUseCase {
  constructor(
    private readonly auth: AuthRepository,
    private readonly clock: Clock,
  ) {}

  async execute(
    sessionId: string,
    userId: string,
    action: typeof AuditAction.Lock | typeof AuditAction.Logout,
    meta: RequestMeta,
  ): Promise<void> {
    await this.auth.revokeSession({
      sessionId,
      now: this.clock.now(),
      audit: {
        action,
        userId,
        ipAddress: meta.ipAddress,
      },
    });
  }
}
