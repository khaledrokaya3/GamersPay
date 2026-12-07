export interface SessionTokenPayload {
  userId: string;
  sessionId: string;
}

export abstract class SessionTokenizer {
  abstract sign(input: {
    userId: string;
    sessionId: string;
    issuedAt: Date;
    expiresAt: Date;
  }): Promise<string>;

  abstract verify(token: string): Promise<SessionTokenPayload | null>;
}
