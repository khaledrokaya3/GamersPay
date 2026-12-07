import { LOCKOUT_TIERS } from '../../../shared';

export interface LockoutSnapshot {
  consecutiveFailures: number;
  lastFailureAt: Date | null;
}

export interface LockoutDecision {
  locked: boolean;
  retryAt: Date | null;
  retryAfterMs: number;
}

export function lockoutDurationMs(consecutiveFailures: number): number {
  for (const tier of LOCKOUT_TIERS) {
    if (consecutiveFailures >= tier.failures) return tier.durationMs;
  }
  return 0;
}

export function evaluateLockout(snapshot: LockoutSnapshot, now: Date): LockoutDecision {
  const duration = lockoutDurationMs(snapshot.consecutiveFailures);
  if (duration === 0 || snapshot.lastFailureAt === null) {
    return { locked: false, retryAt: null, retryAfterMs: 0 };
  }
  const retryAt = new Date(snapshot.lastFailureAt.getTime() + duration);
  if (now.getTime() >= retryAt.getTime()) {
    return { locked: false, retryAt: null, retryAfterMs: 0 };
  }
  return { locked: true, retryAt, retryAfterMs: retryAt.getTime() - now.getTime() };
}

export function stricterLockout(left: LockoutDecision, right: LockoutDecision): LockoutDecision {
  return left.retryAfterMs >= right.retryAfterMs ? left : right;
}

export function lockoutScopes(ipAddress: string): readonly string[] {
  return [`ip:${ipAddress}`, 'global'];
}
