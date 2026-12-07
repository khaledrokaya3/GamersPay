import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { clientIp } from '../common/http/client-meta.js';
import { parseBody } from '../http/parse.js';
import { requireUser, routeSpec } from '../http/route.js';
import {
  purchaseInputSchema,
  sellingRateInputSchema,
  conversionInputSchema,
  equityCorrectionInputSchema,
  walletAssetSchema,
  type Actor,
  type WalletAsset,
} from '../shared/commerce.js';
import { DomainError } from '../shared-kernel/domain-error.js';
import { ErrorCode } from '../shared/errors.js';

function extractActor(request: FastifyRequest): Actor {
  const user = requireUser(request);
  return {
    userId: user.userId,
    ipAddress: clientIp(request),
  };
}

const entriesQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    sign: z.enum(['all', 'positive', 'negative']).default('all'),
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
    { message: 'Wallet range must be one calendar day' },
  );

export async function registerWalletRoutes(app: FastifyInstance): Promise<void> {
  const tag = 'wallets';

  app.get(
    '/wallets',
    routeSpec({ tag, summary: 'Get current wallet balances and exchange rates' }),
    async () => {
      return app.ctx.wallets.summary();
    },
  );

  app.post(
    '/wallets/opening',
    routeSpec({
      tag,
      summary: 'Initialize one-time opening balances (deprecated: use Entry Mode)',
    }),
    async () => {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'POST /wallets/opening is deprecated. Use Entry Mode and Go Live.',
        409,
      );
    },
  );

  app.get(
    '/wallets/:asset/entries',
    routeSpec({ tag, summary: 'Get paginated ledger entries for a wallet' }),
    async (request) => {
      const params = request.params as { asset?: string };
      const assetParsed = walletAssetSchema.safeParse(params.asset?.toUpperCase());
      if (!assetParsed.success) {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid wallet asset: ${params.asset}`,
          400,
        );
      }
      const query = parseBody(entriesQuerySchema, request.query);
      return app.ctx.wallets.entries(
        assetParsed.data as WalletAsset,
        query.page,
        query.pageSize,
        query.sign,
        query.from && query.to ? { from: new Date(query.from), to: new Date(query.to) } : undefined,
      );
    },
  );

  app.post(
    '/wallets/:asset/purchases',
    routeSpec({ tag, summary: 'Record procurement purchase for HUAWEI or CNY' }),
    async (request) => {
      const actor = extractActor(request);
      const params = request.params as { asset?: string };
      const rawAsset = params.asset?.toUpperCase();
      if (rawAsset !== 'HUAWEI' && rawAsset !== 'CNY') {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          `Asset must be HUAWEI or CNY for procurement purchase: ${params.asset}`,
          400,
        );
      }
      const body = parseBody(purchaseInputSchema, request.body);
      return app.ctx.wallets.purchase({ ...body, asset: rawAsset }, actor);
    },
  );

  app.patch(
    '/exchange/rate',
    routeSpec({ tag: 'exchange', summary: 'Update customer EGP-per-USD selling rate' }),
    async (request) => {
      const actor = extractActor(request);
      const body = parseBody(sellingRateInputSchema, request.body);
      return app.ctx.wallets.setSellingRate(body, actor);
    },
  );

  app.post(
    '/exchange/conversions',
    routeSpec({ tag: 'exchange', summary: 'Convert EGP balance to USD' }),
    async (request) => {
      const actor = extractActor(request);
      const body = parseBody(conversionInputSchema, request.body);
      return app.ctx.wallets.convert(body, actor);
    },
  );
  app.post(
    '/wallets/equity-correction',
    routeSpec({ tag, summary: 'Post-go-live balance sheet equity correction' }),
    async (request) => {
      const actor = extractActor(request);
      const body = parseBody(equityCorrectionInputSchema, request.body);
      return app.ctx.wallets.equityCorrection(body, actor);
    },
  );
}
