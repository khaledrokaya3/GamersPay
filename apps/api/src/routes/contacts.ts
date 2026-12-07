import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseBody } from '../http/parse';
import { routeId, routeSpec } from '../http/route';

const createContact = z
  .object({
    type: z.enum(['Vendor', 'Customer', 'Both', 'Person']),
    name: z.string().trim().min(1).max(200),
    phone: z.string().max(40).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();

export async function registerContactRoutes(app: FastifyInstance): Promise<void> {
  app.get('/contacts', routeSpec({ tag: 'contacts', summary: 'List contacts' }), (request) => {
    const query = request.query as { search?: unknown };
    return app.ctx.contacts.list(typeof query.search === 'string' ? query.search : undefined);
  });

  app.get('/contacts/:id', routeSpec({ tag: 'contacts', summary: 'Contact detail' }), (request) =>
    app.ctx.contacts.detail(routeId(request.params)),
  );

  app.post('/contacts', routeSpec({ tag: 'contacts', summary: 'Create a contact' }), (request) =>
    app.ctx.contacts.create(parseBody(createContact, request.body)),
  );

  app.patch(
    '/contacts/:id',
    routeSpec({ tag: 'contacts', summary: 'Update a contact' }),
    (request) =>
      app.ctx.contacts.update(
        routeId(request.params),
        parseBody(createContact.partial(), request.body),
      ),
  );

  app.post(
    '/contacts/:id/archive',
    routeSpec({ tag: 'contacts', summary: 'Archive a contact' }),
    (request) => app.ctx.contacts.archive(routeId(request.params)),
  );
}
