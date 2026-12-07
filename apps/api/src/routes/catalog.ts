import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseBody } from '../http/parse';
import { routeId, routeSpec } from '../http/route';
import { readUpload } from '../http/upload';
import { validateGameImage } from '../modules/catalog/game-image';
import {
  fulfillmentKindSchema,
  purchaseAssetSchema,
  moneyStringSchema,
  ErrorCode,
} from '../shared';
import { DomainError } from '../shared-kernel/domain-error';

const nameBody = z
  .object({
    name: z.string().trim().min(1).max(200),
  })
  .strict();

const patchName = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    active: z.boolean().optional(),
  })
  .strict();

const reorder = z.object({ ids: z.array(z.string().uuid()).min(1) }).strict();

const subcategoryBody = z
  .object({
    gameId: z.string().uuid(),
    name: z.string().trim().min(1).max(200),
    fulfillmentKind: fulfillmentKindSchema.optional().default('Cards'),
    purchaseAsset: purchaseAssetSchema.optional().default('USD'),
    stockOwner: z.enum(['website', 'bot']).optional().default('website'),
  })
  .strict();

const subcategoryPatch = patchName.extend({
  fulfillmentKind: fulfillmentKindSchema.optional(),
  purchaseAsset: purchaseAssetSchema.optional(),
  stockOwner: z.enum(['website', 'bot']).optional(),
});

const productBody = z
  .object({
    subcategoryId: z.string().uuid(),
    name: z.string().trim().min(1).max(200),
    purchasePrice: moneyStringSchema.nullable().optional(),
    defaultSellPrice: moneyStringSchema.nullable().optional(),
  })
  .strict();

const productPatch = patchName.extend({
  purchasePrice: moneyStringSchema.nullable().optional(),
  defaultSellPrice: moneyStringSchema.nullable().optional(),
});

export async function registerCatalogRoutes(app: FastifyInstance): Promise<void> {
  const tag = 'catalog';

  app.get(
    `/${tag}/tree`,
    routeSpec({ tag, summary: 'Game, subcategory, and product tree' }),
    (request) => {
      const query = request.query as { archived?: unknown };
      return app.ctx.catalog.tree(query.archived === '1');
    },
  );

  app.post(`/${tag}/games`, routeSpec({ tag, summary: 'Create a game' }), (request) =>
    app.ctx.catalog.createGame(parseBody(nameBody, request.body)),
  );
  app.post(`/${tag}/games/reorder`, routeSpec({ tag, summary: 'Reorder games' }), (request) =>
    app.ctx.catalog.reorderGames(parseBody(reorder, request.body).ids),
  );
  app.patch(`/${tag}/games/:id`, routeSpec({ tag, summary: 'Update a game' }), (request) =>
    app.ctx.catalog.updateGame(routeId(request.params), parseBody(patchName, request.body)),
  );
  app.post(`/${tag}/games/:id/archive`, routeSpec({ tag, summary: 'Archive a game' }), (request) =>
    app.ctx.catalog.archiveGame(routeId(request.params)),
  );
  app.post(`/${tag}/games/:id/restore`, routeSpec({ tag, summary: 'Restore a game' }), (request) =>
    app.ctx.catalog.restoreGame(routeId(request.params)),
  );

  app.post(
    `/${tag}/games/:id/image`,
    routeSpec({ tag, summary: 'Upload game image' }),
    async (request) => {
      const id = routeId(request.params);
      const file = await readUpload(request);
      if (!file) {
        throw new DomainError(ErrorCode.VALIDATION_ERROR, 'No image file uploaded', 400);
      }
      const validated = validateGameImage(file);
      return app.ctx.catalog.putImage(id, validated);
    },
  );

  app.get(
    `/${tag}/games/:id/image`,
    routeSpec({ tag, summary: 'Get game image' }),
    async (request, reply) => {
      const id = routeId(request.params);
      const img = await app.ctx.catalog.getImage(id);
      const requestedVersion = (request.query as { v?: unknown }).v;
      const currentVersion = `${img.version}-${img.updatedAt.replace(/\D/g, '')}`;
      if (requestedVersion === currentVersion) reply.removeHeader('Pragma');
      return reply
        .header('Content-Type', img.mimeType)
        .header(
          'Cache-Control',
          requestedVersion === currentVersion
            ? 'private, max-age=31536000, immutable'
            : 'private, no-store',
        )
        .header('X-Content-Type-Options', 'nosniff')
        .send(img.data);
    },
  );

  app.delete(
    `/${tag}/games/:id/image`,
    routeSpec({ tag, summary: 'Delete game image' }),
    async (request) => {
      const id = routeId(request.params);
      await app.ctx.catalog.deleteImage(id);
      return { success: true };
    },
  );

  app.post(
    `/${tag}/subcategories`,
    routeSpec({ tag, summary: 'Create a subcategory' }),
    (request) => app.ctx.catalog.createSubcategory(parseBody(subcategoryBody, request.body)),
  );
  app.post(
    `/${tag}/subcategories/reorder`,
    routeSpec({ tag, summary: 'Reorder subcategories' }),
    (request) => app.ctx.catalog.reorderSubcategories(parseBody(reorder, request.body).ids),
  );
  app.patch(
    `/${tag}/subcategories/:id`,
    routeSpec({ tag, summary: 'Update a subcategory' }),
    (request) =>
      app.ctx.catalog.updateSubcategory(
        routeId(request.params),
        parseBody(subcategoryPatch, request.body),
      ),
  );
  app.post(
    `/${tag}/subcategories/:id/archive`,
    routeSpec({ tag, summary: 'Archive a subcategory' }),
    (request) => app.ctx.catalog.archiveSubcategory(routeId(request.params)),
  );
  app.post(
    `/${tag}/subcategories/:id/restore`,
    routeSpec({ tag, summary: 'Restore a subcategory' }),
    (request) => app.ctx.catalog.restoreSubcategory(routeId(request.params)),
  );

  app.post(`/${tag}/products`, routeSpec({ tag, summary: 'Create a product' }), (request) =>
    app.ctx.catalog.createProduct(parseBody(productBody, request.body)),
  );
  app.post(`/${tag}/products/reorder`, routeSpec({ tag, summary: 'Reorder products' }), (request) =>
    app.ctx.catalog.reorderProducts(parseBody(reorder, request.body).ids),
  );
  app.patch(`/${tag}/products/:id`, routeSpec({ tag, summary: 'Update a product' }), (request) =>
    app.ctx.catalog.updateProduct(routeId(request.params), parseBody(productPatch, request.body)),
  );
  app.post(
    `/${tag}/products/:id/archive`,
    routeSpec({ tag, summary: 'Archive a product' }),
    (request) => app.ctx.catalog.archiveProduct(routeId(request.params)),
  );
  app.post(
    `/${tag}/products/:id/restore`,
    routeSpec({ tag, summary: 'Restore a product' }),
    (request) => app.ctx.catalog.restoreProduct(routeId(request.params)),
  );
}
