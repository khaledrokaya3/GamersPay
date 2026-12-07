import type { FastifyInstance } from 'fastify';
import { routeSpec } from '../http/route';

export async function registerHealthRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/health',
    routeSpec({
      tag: 'health',
      summary: 'Database health',
      isPublic: true,
      limit: false,
    }),
    async (_request, reply) => {
      try {
        await app.ctx.db.query('SELECT 1 AS ok');
        return { status: 'ok' as const };
      } catch {
        return reply.status(503).send({ status: 'degraded' as const });
      }
    },
  );
}
