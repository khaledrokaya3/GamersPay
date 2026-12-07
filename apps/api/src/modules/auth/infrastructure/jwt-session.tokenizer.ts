import { SignJWT, jwtVerify } from 'jose';
import { EnvService } from '../../../config/env.service';
import { SessionTokenPayload, SessionTokenizer } from '../domain/session-tokenizer';

export class JwtSessionTokenizer extends SessionTokenizer {
  private readonly key: Uint8Array;

  constructor(env: EnvService) {
    super();
    this.key = new TextEncoder().encode(env.config.jwtSecret);
  }

  override async sign(input: {
    userId: string;
    sessionId: string;
    issuedAt: Date;
    expiresAt: Date;
  }): Promise<string> {
    return new SignJWT({ sid: input.sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(input.userId)
      .setIssuedAt(Math.floor(input.issuedAt.getTime() / 1000))
      .setExpirationTime(Math.floor(input.expiresAt.getTime() / 1000))
      .sign(this.key);
  }

  override async verify(token: string): Promise<SessionTokenPayload | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'] });
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return null;
      return { userId: payload.sub, sessionId: payload.sid };
    } catch {
      return null;
    }
  }
}
