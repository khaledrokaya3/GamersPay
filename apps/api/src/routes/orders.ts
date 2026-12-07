import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  fulfillmentKindSchema,
  orderDraftV2Schema,
  orderEditInputSchema,
  type OrderDraftV2,
} from '../shared';
import { clientIp } from '../common/http/client-meta';
import { parseBody } from '../http/parse';
import { requireUser, routeId, routeSpec } from '../http/route';

const cancelSchema = z.object({ operationId: z.string().min(1).max(64).optional() }).strict();

const paymentSchema = z
  .object({
    amount: z.string().regex(/^\d+(\.\d{1,2})?$/),
    date: z.string().min(4),
    note: z.string().max(2000).nullable().optional(),
    operationId: z.string().min(1).max(64).optional(),
  })
  .strict();

const downloadSchema = z
  .object({
    productId: z.string().uuid().nullable().optional(),
  })
  .strict();

// Task 7 §17.2: export selected in-air codes of a cancelled one-off order
// into a catalog product's stock.
const exportCodesSchema = z
  .object({
    operationId: z.string().min(1).max(64),
    lineId: z.string().uuid(),
    codeHashes: z.array(z.string().min(1).max(256)).min(1).max(5000),
    productId: z.string().uuid(),
    vendorId: z.string().uuid().nullable().optional(),
    unitCost: z
      .string()
      .regex(/^\d+(\.\d{1,4})?$/)
      .nullable()
      .optional(),
  })
  .strict();

const listQuerySchema = z
  .object({
    kind: fulfillmentKindSchema.optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .refine((query) => Boolean(query.from) === Boolean(query.to), {
    message: 'Both date bounds are required',
  })
  .refine(
    (query) =>
      !query.from ||
      !query.to ||
      (Date.parse(query.to) > Date.parse(query.from) &&
        Date.parse(query.to) - Date.parse(query.from) <= 27 * 60 * 60 * 1000),
    { message: 'Order date range must be one calendar day' },
  );

export async function registerOrderRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/orders/:id/edit-state',
    routeSpec({ tag: 'orders', summary: 'Current immutable money-edit snapshot' }),
    async (request) => ({
      ...(await app.ctx.orders.editing(routeId(request.params))),
      ownerId: requireUser(request).userId.toLowerCase(),
    }),
  );
  app.post(
    '/orders/:id/edit-preview',
    routeSpec({ tag: 'orders', summary: 'Preview order money corrections' }),
    (request) =>
      app.ctx.orders.previewEdit(
        routeId(request.params),
        parseBody(orderEditInputSchema, request.body),
      ),
  );
  app.post(
    '/orders/:id/edit',
    routeSpec({ tag: 'orders', summary: 'Correct order money, payments and debt' }),
    (request) => {
      const user = requireUser(request);
      return app.ctx.orders.edit(
        routeId(request.params),
        parseBody(orderEditInputSchema, request.body),
        actor(request, user.userId),
      );
    },
  );
  app.get(
    '/orders',
    routeSpec({ tag: 'orders', summary: 'List orders by fulfillment kind' }),
    (request) => {
      const query = parseBody(listQuerySchema, request.query);
      return app.ctx.orders.list(
        query.kind,
        query.from && query.to ? { from: new Date(query.from), to: new Date(query.to) } : undefined,
      );
    },
  );

  app.post(
    '/orders/preview',
    routeSpec({ tag: 'orders', summary: 'Quote an order before saving' }),
    (request) =>
      app.ctx.orders.preview(parseBody(orderDraftV2Schema, request.body) as OrderDraftV2),
  );

  app.post('/orders', routeSpec({ tag: 'orders', summary: 'Save an order' }), (request) => {
    const user = requireUser(request);
    return app.ctx.orders.create(
      parseBody(orderDraftV2Schema, request.body) as OrderDraftV2,
      actor(request, user.userId),
    );
  });

  app.get('/orders/:id', routeSpec({ tag: 'orders', summary: 'Order detail' }), (request) => {
    const query = request.query as { page?: unknown; productId?: unknown };
    return app.ctx.orders.detail(routeId(request.params), {
      page: Number(typeof query.page === 'string' ? query.page : 1) || 1,
      pageSize: 10,
      productId: typeof query.productId === 'string' ? query.productId : null,
    });
  });

  app.post(
    '/orders/:id/export-codes-to-stock',
    routeSpec({ tag: 'orders', summary: 'Export cancelled-order codes into stock' }),
    (request) => {
      const user = requireUser(request);
      const body = parseBody(exportCodesSchema, request.body);
      return app.ctx.orders.exportCodesToStock(
        routeId(request.params),
        {
          operationId: body.operationId,
          lineId: body.lineId,
          codeHashes: body.codeHashes,
          productId: body.productId,
          vendorId: body.vendorId ?? null,
          unitCost: body.unitCost ?? null,
        },
        actor(request, user.userId),
      );
    },
  );

  app.post(
    '/orders/:id/cancel',
    routeSpec({ tag: 'orders', summary: 'Cancel an order' }),
    (request) => {
      const user = requireUser(request);
      const body = parseBody(cancelSchema, request.body ?? {});
      return app.ctx.orders.cancel(
        routeId(request.params),
        actor(request, user.userId),
        body.operationId,
      );
    },
  );

  app.post(
    '/orders/:id/return',
    routeSpec({ tag: 'orders', summary: 'Return items from an order' }),
    (_request, reply) =>
      reply.code(410).send({
        code: 'ORDER_NOT_RETURNABLE',
        message: 'Partial returns and refunds were removed. Use order cancellation.',
      }),
  );

  app.post(
    '/orders/:id/payments',
    routeSpec({ tag: 'orders', summary: 'Record an order payment' }),
    (request) => {
      const user = requireUser(request);
      return app.ctx.orders.addPayment(
        routeId(request.params),
        parseBody(paymentSchema, request.body),
        actor(request, user.userId),
      );
    },
  );

  app.post(
    '/orders/:id/download',
    routeSpec({ tag: 'orders', summary: 'Download sold pin codes' }),
    async (request, reply) => {
      const user = requireUser(request);
      const id = routeId(request.params);
      const result = await app.ctx.orders.download(
        id,
        actor(request, user.userId),
        parseBody(downloadSchema, request.body),
      );
      const text = result.text;
      const body = text.length === 0 || text.endsWith('\n') ? text : `${text}\n`;
      return reply
        .type('text/plain; charset=utf-8')
        .header('content-disposition', `attachment; filename="order#${result.number}.txt"`)
        .send(body);
    },
  );
}

function actor(request: FastifyRequest, userId: string) {
  return { userId, ipAddress: clientIp(request) };
}
