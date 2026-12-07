export interface CurrentSession {
  userId: string;
  sessionId: string;
  expiresAt: Date;
}

declare module 'fastify' {
  interface FastifyInstance {
    ctx: import('../context').AppContext;
  }

  interface FastifyRequest {
    currentUser: CurrentSession | null;
  }

  interface FastifyContextConfig {
    public?: boolean;
  }
}
