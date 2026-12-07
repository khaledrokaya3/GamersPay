import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { clientIp } from '../common/http/client-meta.js';
import { parseBody } from '../http/parse.js';
import { requireUser, routeSpec } from '../http/route.js';
import { DomainError } from '../shared-kernel/domain-error.js';
import { ErrorCode } from '../shared/errors.js';
import { moneyStringSchema } from '../shared/commerce.js';
import { appendAudit } from '../modules/audit/infrastructure/append-audit.js';

export const activityQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    kind: z
      .enum(['all', 'DepositCredited', 'GearUpPurchased', 'LinkPurchased', 'PinImportAccepted'])
      .default('all'),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .superRefine((value, ctx) => {
    if (Boolean(value.from) !== Boolean(value.to)) {
      ctx.addIssue({
        code: 'custom',
        path: value.from ? ['to'] : ['from'],
        message: 'from and to must be provided together',
      });
      return;
    }
    if (value.from && value.to) {
      const span = new Date(value.to).getTime() - new Date(value.from).getTime();
      if (span <= 0 || span > 27 * 60 * 60 * 1000) {
        ctx.addIssue({
          code: 'custom',
          path: ['to'],
          message: 'Bot activity range must be positive and no longer than 27 hours',
        });
      }
    }
  });
const packageCreate = z
  .object({
    name: z.string().trim().min(1).max(200),
    priceUsd: z.string().regex(/^\d+(?:\.\d{1,4})?$/),
    priceEgp: z.string().regex(/^\d+(?:\.\d{1,4})?$/),
    active: z.boolean().optional(),
    operationId: z.string().min(1).max(128),
  })
  .strict();
const packageUpdate = packageCreate.extend({
  expectedVersion: z.number().int().positive(),
  archived: z.boolean().optional(),
});
const packageId = (params: unknown) =>
  parseBody(z.object({ id: z.coerce.number().int().positive().max(2147483647) }), params).id;
const importPins = z
  .object({
    codes: z.array(z.string().max(512)).min(1).max(500),
    unitCostUsd: moneyStringSchema,
    operationId: z.string().min(1).max(64),
  })
  .strict();
const removePins = z
  .object({ count: z.number().int().min(1).max(500), operationId: z.string().min(1).max(64) })
  .strict();
const stockQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['all', 'available', 'sold', 'removed']).default('all'),
  search: z.string().trim().max(64).optional(),
});

function validToken(received: string | undefined, expected: string | undefined): boolean {
  if (!received || !expected) return false;
  return timingSafeEqual(
    createHash('sha256').update(received).digest(),
    createHash('sha256').update(expected).digest(),
  );
}

export async function registerBotRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/bot/status',
    routeSpec({ tag: 'bot', summary: 'Bot integration status' }),
    async () => ({
      ...(await app.ctx.bot.status()),
      configured: Boolean(app.ctx.env.config.botDatabaseUrl && app.ctx.env.config.botSyncToken),
    }),
  );
  app.get('/bot/activity', routeSpec({ tag: 'bot', summary: 'Bot activity' }), (request) => {
    const query = parseBody(activityQuery, request.query);
    return app.ctx.bot.activity(
      query.page,
      query.kind,
      query.from ? new Date(query.from) : undefined,
      query.to ? new Date(query.to) : undefined,
    );
  });
  app.get('/bot/packages', routeSpec({ tag: 'bot', summary: 'GearUp packages and stock' }), () =>
    app.ctx.botCatalog.packages(),
  );
  app.post(
    '/bot/packages',
    routeSpec({ tag: 'bot', summary: 'Create shared GearUp package' }),
    async (request) => {
      const body = parseBody(packageCreate, request.body);
      const result = await app.ctx.botCatalog.create(body);
      const user = requireUser(request);
      await appendAudit(app.ctx.db, {
        action: 'bot.package.create',
        userId: user.userId,
        ipAddress: clientIp(request),
        metadata: { packageId: result.packageId },
      });
      return result;
    },
  );
  app.patch(
    '/bot/packages/:id',
    routeSpec({ tag: 'bot', summary: 'Update a GearUp package' }),
    (request) => {
      const body = parseBody(packageUpdate, request.body);
      return app.ctx.botCatalog.update(packageId(request.params), body);
    },
  );
  app.post(
    '/bot/packages/:id/pins/import',
    routeSpec({ tag: 'bot', summary: 'Import shared GearUp cards' }),
    async (request) => {
      const id = packageId(request.params),
        body = parseBody(importPins, request.body);
      const result = await app.ctx.botStock.import(id, body);
      const user = requireUser(request);
      await appendAudit(app.ctx.db, {
        action: 'bot.stock.import',
        userId: user.userId,
        ipAddress: clientIp(request),
        metadata: { packageId: id, accepted: result.valid },
      });
      return result;
    },
  );
  app.get(
    '/bot/packages/:id/pins',
    routeSpec({ tag: 'bot', summary: 'List decrypted shared GearUp cards' }),
    (request) => {
      requireUser(request);
      const query = parseBody(stockQuery, request.query);
      return app.ctx.botStock.list(packageId(request.params), query);
    },
  );
  app.post(
    '/bot/packages/:id/pins/remove',
    routeSpec({ tag: 'bot', summary: 'Remove shared GearUp cards' }),
    async (request) => {
      const id = packageId(request.params),
        body = parseBody(removePins, request.body);
      const result = await app.ctx.botStock.remove(id, body);
      const user = requireUser(request);
      await appendAudit(app.ctx.db, {
        action: 'bot.stock.remove',
        userId: user.userId,
        ipAddress: clientIp(request),
        metadata: { packageId: id, count: result.removed },
      });
      return result;
    },
  );
  app.post(
    '/bot/start',
    routeSpec({ tag: 'bot', summary: 'Start importing new bot events' }),
    (request) => {
      const user = requireUser(request);
      if (!app.ctx.env.config.botSyncToken) {
        throw new DomainError(ErrorCode.CONFLICT, 'Bot scheduler token is not configured', 409);
      }
      return app.ctx.bot.start({ userId: user.userId, ipAddress: clientIp(request) });
    },
  );
  app.post('/bot/stop', routeSpec({ tag: 'bot', summary: 'Stop bot event import' }), (request) => {
    const user = requireUser(request);
    return app.ctx.bot.stop({ userId: user.userId, ipAddress: clientIp(request) });
  });
  app.post(
    '/bot/sync',
    routeSpec({
      tag: 'bot',
      summary: 'Scheduler bot event scan',
      isPublic: true,
      limit: { max: 12, timeWindow: 60_000 },
    }),
    (request) => {
      const header = request.headers['x-bot-sync-token'];
      if (
        !validToken(
          typeof header === 'string' ? header : undefined,
          app.ctx.env.config.botSyncToken,
        )
      ) {
        throw new DomainError(ErrorCode.AUTH_UNAUTHORIZED, 'Unauthorized', 401);
      }
      return app.ctx.bot.sync(true);
    },
  );
  app.post(
    '/bot/reconcile',
    routeSpec({ tag: 'bot', summary: 'Import existing completed bot activity' }),
    (request) => {
      requireUser(request);
      return app.ctx.bot.reconcile();
    },
  );
}
