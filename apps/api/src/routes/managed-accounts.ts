import type { FastifyInstance } from 'fastify';
import { parseBody } from '../http/parse.js';
import { routeId, routeSpec } from '../http/route.js';
import { managedAccountInputSchema } from '../shared/managed-accounts.js';

export async function registerManagedAccountsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/managed-accounts',
    routeSpec({ tag: 'managed-accounts', summary: 'List managed accounts' }),
    () => app.ctx.managedAccounts.list(),
  );

  app.post(
    '/managed-accounts',
    routeSpec({ tag: 'managed-accounts', summary: 'Create managed account' }),
    (request) => app.ctx.managedAccounts.create(parseBody(managedAccountInputSchema, request.body)),
  );

  app.patch(
    '/managed-accounts/:id',
    routeSpec({ tag: 'managed-accounts', summary: 'Update managed account' }),
    (request) =>
      app.ctx.managedAccounts.update(
        routeId(request.params),
        parseBody(managedAccountInputSchema, request.body),
      ),
  );

  app.delete(
    '/managed-accounts/:id',
    routeSpec({ tag: 'managed-accounts', summary: 'Delete managed account' }),
    async (request) => {
      await app.ctx.managedAccounts.remove(routeId(request.params));
      return { ok: true };
    },
  );
}
