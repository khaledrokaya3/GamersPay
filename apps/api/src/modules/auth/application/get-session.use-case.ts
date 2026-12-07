import { ErrorCode } from '../../../shared';
import { Clock } from '../../../shared-kernel/clock';
import { DomainError } from '../../../shared-kernel/domain-error';
import { AuthRepository } from '../domain/auth.repository';
import { isSessionUsable, sessionRemainingMs } from '../domain/session.policy';

export class GetSessionUseCase {
  constructor(
    private readonly auth: AuthRepository,
    private readonly clock: Clock,
  ) {}

  async execute(sessionId: string): Promise<{ expiresAt: string; remainingMs: number }> {
    const session = await this.auth.findSession(sessionId);
    const now = this.clock.now();
    if (!session || !isSessionUsable(session, now)) {
      throw new DomainError(ErrorCode.AUTH_UNAUTHORIZED, 'Unauthorized', 401);
    }
    return {
      expiresAt: session.expiresAt.toISOString(),
      remainingMs: sessionRemainingMs(session.expiresAt, now),
    };
  }
}
