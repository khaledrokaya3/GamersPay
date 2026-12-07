import type { FastifyInstance } from 'fastify';
import { auditQuerySchema } from '../shared';
import { parseBody } from '../http/parse';
import { routeSpec } from '../http/route';

export async function registerAuditRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/audit',
    routeSpec({
      tag: 'audit',
      summary: 'Paged audit log',
      description: 'Query: cursor, limit (1-50, default 20), action.',
    }),
    (request) => {
      const query = parseBody(auditQuerySchema, request.query);
      return app.ctx.audit.execute(query.limit, query.cursor, query.action);
    },
  );
}
