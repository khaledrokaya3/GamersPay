import { SESSION_TTL_MS } from '../../../shared';

export interface SessionState {
  expiresAt: Date;
  revokedAt: Date | null;
}

export function sessionExpiresAt(loginAt: Date): Date {
  return new Date(loginAt.getTime() + SESSION_TTL_MS);
}

export function isSessionExpired(expiresAt: Date, now: Date): boolean {
  return now.getTime() >= expiresAt.getTime();
}

export function isSessionUsable(session: SessionState, now: Date): boolean {
  if (session.revokedAt !== null) return false;
  return !isSessionExpired(session.expiresAt, now);
}

export function sessionRemainingMs(expiresAt: Date, now: Date): number {
  return Math.max(0, expiresAt.getTime() - now.getTime());
}
