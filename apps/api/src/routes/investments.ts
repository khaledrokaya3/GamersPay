import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { clientIp } from '../common/http/client-meta';
import { parseBody } from '../http/parse';
import { requireUser, routeSpec } from '../http/route';
import {
  investmentCreateSchema,
  investmentEditSchema,
  investmentSellSchema,
  investmentFundSchema,
  setGoldPriceSchema,
  updateEquityPriceSchema,
  updateCloudRateSchema,
  type InvestmentGoldPriceDto,
} from '../shared/investments';
import { DomainError } from '../shared-kernel/domain-error';
import { ErrorCode } from '../shared/errors';

const idParam = z.object({ id: z.string().uuid() });
const actor = (request: FastifyRequest) => ({
  userId: requireUser(request).userId,
  ipAddress: clientIp(request),
});

export async function registerInvestmentRoutes(app: FastifyInstance): Promise<void> {
  const tag = 'investments';

  app.get('/investments', routeSpec({ tag, summary: 'Investment balances and positions' }), () =>
    app.ctx.investments.summary(),
  );

  app.get(
    '/investments/gold-prices',
    routeSpec({ tag, summary: 'Get current latest gold prices per karat' }),
    async () => {
      const prices = await app.ctx.investments.getAllLatestGoldPrices();
      if (Array.isArray(prices)) return prices;
      return Object.values(prices).filter((p): p is InvestmentGoldPriceDto => p !== null);
    },
  );

  app.post(
    '/investments/gold-prices/sync-isagha',
    routeSpec({ tag, summary: 'Sync gold prices from iSagha' }),
    (request) => app.ctx.investments.syncGoldPricesFromIsagha(actor(request)),
  );

  app.post(
    '/investments/gold-prices',
    routeSpec({ tag, summary: 'Set current gold price for a karat' }),
    (request) =>
      app.ctx.investments.setGoldPrice(parseBody(setGoldPriceSchema, request.body), actor(request)),
  );

  app.get(
    '/investments/:id',
    routeSpec({ tag, summary: 'Investment details and history' }),
    (request) => {
      const { id } = parseBody(idParam, request.params);
      const { page } = parseBody(
        z.object({ page: z.coerce.number().int().min(1).max(100000).default(1) }),
        request.query,
      );
      return app.ctx.investments.detail(id, page);
    },
  );

  app.post(
    '/investments',
    routeSpec({ tag, summary: 'Create and fund a new investment position' }),
    (request) =>
      app.ctx.investments.create(parseBody(investmentCreateSchema, request.body), actor(request)),
  );

  app.post(
    '/investments/:id/fund',
    routeSpec({ tag, summary: 'Add funds to an active investment position' }),
    (request) =>
      app.ctx.investments.fund(
        parseBody(idParam, request.params).id,
        parseBody(investmentFundSchema, request.body),
        actor(request),
      ),
  );

  app.post(
    '/investments/:id/sell',
    routeSpec({ tag, summary: 'Sell full/partial position or withdraw from clouds' }),
    (request) =>
      app.ctx.investments.sell(
        parseBody(idParam, request.params).id,
        parseBody(investmentSellSchema, request.body),
        actor(request),
      ),
  );

  app.patch(
    '/investments/:id',
    routeSpec({ tag, summary: 'Update investment settings or schedule' }),
    (request) =>
      app.ctx.investments.edit(
        parseBody(idParam, request.params).id,
        parseBody(investmentEditSchema, request.body),
        actor(request),
      ),
  );

  app.post(
    '/investments/:id/price',
    routeSpec({ tag, summary: 'Update unit price for equity fund' }),
    (request) =>
      app.ctx.investments.updateEquityPrice(
        parseBody(idParam, request.params).id,
        parseBody(updateEquityPriceSchema, request.body),
        actor(request),
      ),
  );

  app.post(
    '/investments/:id/rate',
    routeSpec({ tag, summary: 'Update profit percentage rate for clouds' }),
    (request) =>
      app.ctx.investments.updateCloudRate(
        parseBody(idParam, request.params).id,
        parseBody(updateCloudRateSchema, request.body),
        actor(request),
      ),
  );

  app.post(
    '/investments/process',
    routeSpec({ tag, summary: 'Process overdue investment returns' }),
    (request) => {
      requireUser(request);
      return app.ctx.investments.processDue();
    },
  );

  app.post(
    '/investments/sync',
    routeSpec({
      tag,
      summary: 'Server scheduler investment processing',
      isPublic: true,
      limit: { max: 10, timeWindow: 60000 },
    }),
    (request) => {
      const token = request.headers['x-investment-sync-token'];
      const expected = app.ctx.env.config.investmentSyncToken;
      if (
        typeof token !== 'string' ||
        !expected ||
        !timingSafeEqual(
          createHash('sha256').update(token).digest(),
          createHash('sha256').update(expected).digest(),
        )
      )
        throw new DomainError(
          ErrorCode.AUTH_UNAUTHORIZED,
          'Invalid investment scheduler token',
          401,
        );
      return app.ctx.investments.processDue();
    },
  );
}
