export interface IssuedSession {
  userId: string;
  sessionId: string;
  issuedAt: string;
  expiresAt: string;
  remainingMs: number;
}
