import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { clientIp } from '../common/http/client-meta';
import { parseBody } from '../http/parse';
import { requireUser, routeSpec } from '../http/route';
import { readUpload } from '../http/upload';

const rowSchema = z.object({
  line: z.number().int().positive(),
  code: z.string().max(500),
  cost: z.string().max(40).nullable().optional(),
  expiry: z.string().max(40).nullable().optional(),
});

const importBody = z
  .object({
    productId: z.string().uuid(),
    operationId: z.string().min(1).max(64).optional(),
    vendorId: z.string().uuid().nullable().optional(),
    defaultCost: z
      .string()
      .regex(/^\d+(\.\d+)?$/)
      .nullable()
      .optional(),
    defaultExpiry: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
    rows: z.array(rowSchema).min(1).max(5000),
  })
  .strict();

const idsBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).strict();
const removeCountBody = z
  .object({
    productId: z.string().uuid(),
    count: z.number().int().positive().max(500),
    operationId: z.string().min(1).max(64),
  })
  .strict();

const revertBatchBody = z
  .object({
    batchId: z.string().uuid(),
    productId: z.string().uuid(),
  })
  .strict();

const restoreRemovedBody = z
  .object({
    productId: z.string().uuid(),
    codes: z.array(z.string().min(1).max(500)).min(1).max(5000),
    costPrice: z
      .string()
      .regex(/^\d+(\.\d+)?$/)
      .nullable()
      .optional(),
  })
  .strict();

export async function registerInventoryRoutes(app: FastifyInstance): Promise<void> {
  const tag = 'inventory';

  app.get(
    `/${tag}/template.csv`,
    routeSpec({ tag, summary: 'CSV template for pin import' }),
    (_request, reply) =>
      reply
        .type('text/csv; charset=utf-8')
        .header('content-disposition', 'attachment; filename="pin-template.csv"')
        .send('code,cost,expiry\n'),
  );

  app.get(`/${tag}/stock`, routeSpec({ tag, summary: 'Stock counts' }), () =>
    app.ctx.inventory.stockTree(),
  );

  app.get(`/${tag}/pins`, routeSpec({ tag, summary: 'Pins for one product' }), (request) => {
    const query = request.query as {
      productId?: unknown;
      status?: unknown;
      search?: unknown;
      warningDays?: unknown;
      page?: unknown;
      pageSize?: unknown;
      sort?: unknown;
    };
    return app.ctx.inventory.listPins({
      productId: typeof query.productId === 'string' ? query.productId : '',
      status: typeof query.status === 'string' && query.status !== 'all' ? query.status : undefined,
      search: typeof query.search === 'string' ? query.search : undefined,
      warningDays: Number(typeof query.warningDays === 'string' ? query.warningDays : 7) || 7,
      page: Number(typeof query.page === 'string' ? query.page : 1) || 1,
      pageSize: Number(typeof query.pageSize === 'string' ? query.pageSize : 20) || 20,
      sort: typeof query.sort === 'string' ? query.sort : undefined,
    });
  });

  app.post(`/${tag}/preview`, routeSpec({ tag, summary: 'Preview pasted pin rows' }), (request) =>
    app.ctx.inventory.preview(parseBody(importBody.pick({ rows: true }), request.body)),
  );

  app.post(
    `/${tag}/preview-file`,
    routeSpec({ tag, summary: 'Preview a pin file' }),
    async (request) => app.ctx.inventory.previewFile(await uploaded(request)),
  );

  app.post(
    `/${tag}/import-file`,
    routeSpec({ tag, summary: 'Import pins from a file', limit: { max: 20, timeWindow: 60_000 } }),
    async (request) => {
      const user = requireUser(request);
      const file = await uploaded(request);
      return app.ctx.inventory.importFile(
        file,
        parseBody(importBody.omit({ rows: true }), {
          productId: file?.fields.productId ?? '',
          defaultCost: file?.fields.defaultCost || null,
          operationId: file?.fields.operationId,
        }),
        actor(request, user.userId),
      );
    },
  );

  app.post(
    `/${tag}/import`,
    routeSpec({ tag, summary: 'Import pasted pins', limit: { max: 20, timeWindow: 60_000 } }),
    (request) => {
      const user = requireUser(request);
      return app.ctx.inventory.importPins(
        parseBody(importBody, request.body),
        actor(request, user.userId),
      );
    },
  );

  app.post(
    `/${tag}/reveal`,
    routeSpec({ tag, summary: 'Reveal pin codes', limit: { max: 30, timeWindow: 60_000 } }),
    (request) => {
      const user = requireUser(request);
      return app.ctx.inventory.reveal(
        parseBody(idsBody, request.body).ids,
        actor(request, user.userId),
      );
    },
  );

  app.post(
    `/${tag}/download`,
    routeSpec({
      tag,
      summary: 'Download pin codes as text',
      limit: { max: 10, timeWindow: 60_000 },
    }),
    async (request, reply) => {
      const user = requireUser(request);
      const text = await app.ctx.inventory.download(
        parseBody(idsBody, request.body).ids,
        actor(request, user.userId),
      );
      const body = text.length === 0 || text.endsWith('\n') ? text : `${text}\n`;
      return reply
        .type('text/plain; charset=utf-8')
        .header('content-disposition', 'attachment; filename="pins.txt"')
        .send(body);
    },
  );

  app.post(`/${tag}/remove`, routeSpec({ tag, summary: 'Remove pins from stock' }), (request) => {
    const user = requireUser(request);
    return app.ctx.inventory.remove(
      parseBody(idsBody, request.body).ids,
      actor(request, user.userId),
    );
  });

  app.post(
    `/${tag}/remove-count`,
    routeSpec({ tag, summary: 'Remove and download in-stock pins by count' }),
    async (request, reply) => {
      const user = requireUser(request);
      const text = await app.ctx.inventory.removeByCount(
        parseBody(removeCountBody, request.body),
        actor(request, user.userId),
      );
      const body = text.endsWith('\n') ? text : `${text}\n`;
      return reply
        .type('text/plain; charset=utf-8')
        .header('content-disposition', 'attachment; filename="removed-pins.txt"')
        .send(body);
    },
  );

  app.post(
    `/${tag}/revert-batch`,
    routeSpec({ tag, summary: 'Revert pin import batch' }),
    (request) => {
      const user = requireUser(request);
      return app.ctx.inventory.revertBatch(
        parseBody(revertBatchBody, request.body),
        actor(request, user.userId),
      );
    },
  );

  app.post(
    `/${tag}/restore-removed`,
    routeSpec({ tag, summary: 'Restore removed pins to InStock' }),
    (request) => {
      const user = requireUser(request);
      return app.ctx.inventory.restoreRemoved(
        parseBody(restoreRemovedBody, request.body),
        actor(request, user.userId),
      );
    },
  );
}

function actor(request: FastifyRequest, userId: string) {
  return { userId, ipAddress: clientIp(request) };
}

async function uploaded(request: FastifyRequest) {
  const file = await readUpload(request);
  if (!file) return undefined;
  return {
    size: file.size,
    originalname: file.originalname,
    buffer: file.buffer,
    mimetype: file.mimetype,
    fields: file.fields,
  };
}
