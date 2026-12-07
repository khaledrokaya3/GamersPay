import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  type CatalogTreeDto,
  type FulfillmentKind,
  type PurchaseAsset,
} from '../../shared';
import { Database, type Sql } from '../../db/database';
import { DomainError } from '../../shared-kernel/domain-error';
import type { ValidatedGameImage } from './game-image.js';

type GameRow = {
  id: string;
  nameAr: string;
  nameEn: string;
  iconKey: string | null;
  sortOrder: number;
  active: boolean;
  archivedAt: Date | null;
  imageVersion?: number | null;
  imageUpdatedAt?: string | null;
};

type SubRow = GameRow & {
  gameId: string;
  fulfillmentKind: FulfillmentKind;
  purchaseAsset: PurchaseAsset;
  stockOwner: 'website' | 'bot';
};

type ProductRow = {
  id: string;
  subcategoryId: string;
  nameAr: string;
  nameEn: string;
  purchasePrice: string | null;
  defaultSellPrice: string | null;
  pricingVersion: number;
  sortOrder: number;
  active: boolean;
  archivedAt: Date | null;
};

function names(name: string): { nameAr: string; nameEn: string } {
  const value = name.trim();
  if (!value) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
      { path: 'name', code: 'required' },
    ]);
  }
  return { nameAr: value, nameEn: value };
}

function catalogName(row: { nameAr: string; nameEn: string }): string {
  return row.nameAr || row.nameEn;
}

function isPositive(value: string | null | undefined): boolean {
  if (!value) return false;
  const num = Number(value);
  return !Number.isNaN(num) && num > 0;
}

export class CatalogService {
  constructor(private readonly db: Database) {}

  private static readonly gearUpGameId = '70aa0000-0000-4000-8000-000000000001';
  private static readonly gearUpSubcategoryId = '70aa0000-0000-4000-8000-000000000002';

  private guardPermanentCatalog(id: string): void {
    if (
      id.toLowerCase() === CatalogService.gearUpGameId ||
      id.toLowerCase() === CatalogService.gearUpSubcategoryId
    ) {
      throw new DomainError(ErrorCode.CONFLICT, 'GearUp game and subcategory are permanent', 409);
    }
  }

  async tree(includeArchived: boolean): Promise<CatalogTreeDto> {
    const archived = includeArchived ? '' : 'WHERE g.archived_at IS NULL';
    const games = await this.db.query<GameRow>(
      `SELECT g.id, g.name_ar AS nameAr, g.name_en AS nameEn, g.icon_key AS iconKey, g.sort_order AS sortOrder,
              g.active, g.archived_at AS archivedAt, gi.version AS imageVersion,
              CONVERT(varchar(33), gi.updated_at, 126) AS imageUpdatedAt
       FROM games g
       LEFT JOIN game_images gi ON gi.game_id = g.id
       ${archived}
       ORDER BY g.sort_order`,
    );

    const subArchived = includeArchived
      ? ''
      : 'WHERE s.archived_at IS NULL AND g.archived_at IS NULL';
    const subs = await this.db.query<SubRow>(
      `SELECT s.id, s.game_id AS gameId, s.name_ar AS nameAr, s.name_en AS nameEn, s.sort_order AS sortOrder,
              s.active, s.archived_at AS archivedAt,
              ISNULL(s.fulfillment_kind, N'Cards') AS fulfillmentKind,
              ISNULL(s.purchase_asset, N'USD') AS purchaseAsset,
              ISNULL(s.stock_owner, N'website') AS stockOwner
     FROM subcategories s
     INNER JOIN games g ON g.id = s.game_id
     ${subArchived}
     ORDER BY s.sort_order`,
    );

    const prodArchived = includeArchived
      ? ''
      : 'WHERE p.archived_at IS NULL AND s.archived_at IS NULL AND g.archived_at IS NULL';
    const products = await this.db.query<ProductRow>(
      `SELECT p.id, p.subcategory_id AS subcategoryId, p.name_ar AS nameAr, p.name_en AS nameEn,
              CONVERT(varchar(40), p.purchase_price) AS purchasePrice,
              CONVERT(varchar(40), p.default_sell_price) AS defaultSellPrice,
              ISNULL(p.pricing_version, 1) AS pricingVersion,
              p.sort_order AS sortOrder, p.active, p.archived_at AS archivedAt
     FROM products p
     INNER JOIN subcategories s ON s.id = p.subcategory_id
     INNER JOIN games g ON g.id = s.game_id
     ${prodArchived}
     ORDER BY p.sort_order`,
    );

    const stock = await this.db.query<{ productId: string; count: number; value: string | null }>(
      `SELECT product_id AS productId, COUNT(*) AS count, CONVERT(varchar(40), SUM(cost_price)) AS value
       FROM pins
       WHERE removed_at IS NULL AND status IN (N'InStock', N'Returned')
       GROUP BY product_id`,
    );
    const stockByProduct = new Map(stock.map((row) => [row.productId.toLowerCase(), row]));

    return {
      games: games.map((game) => ({
        id: game.id,
        name: catalogName(game),
        imageUrl:
          game.imageVersion && game.imageUpdatedAt
            ? `/api/catalog/games/${game.id}/image?v=${game.imageVersion}-${game.imageUpdatedAt.replace(/\D/g, '')}`
            : null,
        imageVersion: game.imageVersion ?? null,
        archivedAt: game.archivedAt ? game.archivedAt.toISOString() : null,
        subcategories: subs
          .filter((sub) => sub.gameId.toLowerCase() === game.id.toLowerCase())
          .map((sub) => ({
            id: sub.id,
            name: catalogName(sub),
            fulfillmentKind: sub.fulfillmentKind,
            purchaseAsset: sub.purchaseAsset,
            stockOwner: sub.stockOwner,
            archivedAt: sub.archivedAt ? sub.archivedAt.toISOString() : null,
            products: products
              .filter((product) => product.subcategoryId.toLowerCase() === sub.id.toLowerCase())
              .map((product) => {
                const stockInfo = stockByProduct.get(product.id.toLowerCase());
                const stockCount = stockInfo?.count ?? 0;
                const stockValue = stockInfo?.value ?? '0.0000';
                const hasSellPrice = isPositive(product.defaultSellPrice);
                const hasPurchasePrice = isPositive(product.purchasePrice);
                return {
                  id: product.id,
                  name: catalogName(product),
                  purchasePrice: product.purchasePrice,
                  defaultSellPrice: product.defaultSellPrice,
                  pricingVersion: product.pricingVersion,
                  pricingReady: {
                    stock: sub.fulfillmentKind === 'Cards' && hasSellPrice,
                    procurement: hasSellPrice && hasPurchasePrice,
                  },
                  stockCount,
                  stockValue,
                  active: Boolean(product.active),
                  archivedAt: product.archivedAt ? product.archivedAt.toISOString() : null,
                };
              }),
          })),
      })),
    };
  }

  async createGame(input: { name: string }) {
    const count = await this.db.one<{ count: number }>(`SELECT COUNT(*) AS count FROM games`);
    const named = names(input.name);
    const id = randomUUID();
    await this.db.exec(
      `INSERT INTO games (id, name_ar, name_en, icon_key, sort_order, updated_at)
       VALUES (@id, @nameAr, @nameEn, @iconKey, @sortOrder, SYSUTCDATETIME())`,
      { id, ...named, iconKey: null, sortOrder: count?.count ?? 0 },
    );
    return this.mustGame(id);
  }

  async updateGame(id: string, input: { name?: string; active?: boolean }) {
    this.guardPermanentCatalog(id);
    const current = await this.mustGame(id);
    const named = names(input.name ?? catalogName(current));
    await this.db.exec(
      `UPDATE games
       SET name_ar = @nameAr, name_en = @nameEn, icon_key = @iconKey, active = @active, updated_at = SYSUTCDATETIME()
       WHERE id = @id`,
      {
        id,
        ...named,
        iconKey: current.iconKey,
        active: input.active ?? current.active,
      },
    );
    return this.mustGame(id);
  }

  async archiveGame(id: string) {
    this.guardPermanentCatalog(id);
    await this.mustGame(id);
    await this.db.exec(
      `UPDATE games SET archived_at = SYSUTCDATETIME(), active = 0, updated_at = SYSUTCDATETIME() WHERE id = @id`,
      { id },
    );
  }

  async restoreGame(id: string) {
    await this.mustGame(id);
    await this.db.exec(
      `UPDATE games SET archived_at = NULL, active = 1, updated_at = SYSUTCDATETIME() WHERE id = @id`,
      { id },
    );
  }

  async reorderGames(ids: string[]) {
    await this.reorder('games', ids);
  }

  async createSubcategory(input: {
    gameId: string;
    name: string;
    fulfillmentKind?: FulfillmentKind;
    purchaseAsset?: PurchaseAsset;
    stockOwner?: 'website' | 'bot';
  }) {
    if (input.stockOwner === 'bot') {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Only the permanent GearUp subcategory can use bot stock',
        409,
      );
    }
    const game = await this.mustGame(input.gameId);
    if (game.archivedAt) {
      throw new DomainError(ErrorCode.CONFLICT, 'Cannot create subcategory in archived game', 409);
    }
    if (!game.active) {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot create subcategory in inactive game',
        400,
      );
    }

    const count = await this.db.one<{ count: number }>(
      `SELECT COUNT(*) AS count FROM subcategories WHERE game_id = @gameId`,
      { gameId: input.gameId },
    );
    const id = randomUUID();
    const named = names(input.name);
    const fulfillmentKind = input.fulfillmentKind ?? 'Cards';
    const purchaseAsset = input.purchaseAsset ?? 'USD';
    const stockOwner = input.stockOwner ?? 'website';
    this.validatePurchaseAsset(fulfillmentKind, purchaseAsset);

    await this.db.exec(
      `INSERT INTO subcategories (id, game_id, name_ar, name_en, fulfillment_kind, purchase_asset, stock_owner, sort_order, updated_at)
       VALUES (@id, @gameId, @nameAr, @nameEn, @fulfillmentKind, @purchaseAsset, @stockOwner, @sortOrder, SYSUTCDATETIME())`,
      {
        id,
        gameId: input.gameId,
        ...named,
        fulfillmentKind,
        purchaseAsset,
        stockOwner,
        sortOrder: count?.count ?? 0,
      },
    );
    return this.mustSub(id);
  }

  async updateSubcategory(
    id: string,
    input: {
      name?: string;
      active?: boolean;
      fulfillmentKind?: FulfillmentKind;
      purchaseAsset?: PurchaseAsset;
      stockOwner?: 'website' | 'bot';
    },
  ) {
    this.guardPermanentCatalog(id);
    if (input.stockOwner === 'bot') {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Only the permanent GearUp subcategory can use bot stock',
        409,
      );
    }
    return this.db.transaction(async (tx) => {
      const current = await this.mustSub(id, tx, true);
      const named = names(input.name ?? catalogName(current));
      const newFulfillmentKind = input.fulfillmentKind ?? current.fulfillmentKind;
      const newPurchaseAsset = input.purchaseAsset ?? current.purchaseAsset;
      const newStockOwner = input.stockOwner ?? current.stockOwner;
      this.validatePurchaseAsset(newFulfillmentKind, newPurchaseAsset);

      // If changing fulfillmentKind to TopUp, verify no existing stock
      if (current.fulfillmentKind === 'Cards' && newFulfillmentKind === 'TopUp') {
        const stock = await tx.one<{ count: number }>(
          `SELECT COUNT(*) AS count
         FROM pins p
         INNER JOIN products pr ON pr.id = p.product_id
         WHERE pr.subcategory_id = @id
           AND p.removed_at IS NULL
           AND p.status IN (N'InStock', N'Returned')`,
          { id },
        );
        if ((stock?.count ?? 0) > 0) {
          throw new DomainError(
            ErrorCode.CONFLICT,
            'Cannot change fulfillment kind to TopUp while cards are in stock for this subcategory',
            409,
          );
        }
      }

      // If changing fulfillmentKind or purchaseAsset, verify no active orders exist
      if (
        (input.fulfillmentKind !== undefined &&
          input.fulfillmentKind !== current.fulfillmentKind) ||
        (input.purchaseAsset !== undefined && input.purchaseAsset !== current.purchaseAsset)
      ) {
        const activeOrders = await tx.one<{ count: number }>(
          `SELECT COUNT(*) AS count
         FROM order_lines ol
         INNER JOIN orders o ON o.id = ol.order_id
         INNER JOIN products pr ON pr.id = ol.product_id
         WHERE pr.subcategory_id = @id
           AND o.status IN (N'Pending', N'PartiallyPaid', N'Completed', N'PartiallyReturned')`,
          { id },
        );
        if ((activeOrders?.count ?? 0) > 0) {
          throw new DomainError(
            ErrorCode.CONFLICT,
            'Cannot change fulfillment kind or purchase asset while active orders exist for this subcategory',
            409,
          );
        }
      }

      await tx.exec(
        `UPDATE subcategories
       SET name_ar = @nameAr, name_en = @nameEn, active = @active,
           fulfillment_kind = @fulfillmentKind, purchase_asset = @purchaseAsset, stock_owner = @stockOwner,
           updated_at = SYSUTCDATETIME()
       WHERE id = @id`,
        {
          id,
          ...named,
          active: input.active ?? current.active,
          fulfillmentKind: newFulfillmentKind,
          purchaseAsset: newPurchaseAsset,
          stockOwner: newStockOwner,
        },
      );
      return this.mustSub(id, tx);
    });
  }

  async archiveSubcategory(id: string) {
    this.guardPermanentCatalog(id);
    await this.mustSub(id);
    await this.db.exec(
      `UPDATE subcategories SET archived_at = SYSUTCDATETIME(), active = 0, updated_at = SYSUTCDATETIME() WHERE id = @id`,
      { id },
    );
  }

  async restoreSubcategory(id: string) {
    await this.mustSub(id);
    await this.db.exec(
      `UPDATE subcategories SET archived_at = NULL, active = 1, updated_at = SYSUTCDATETIME() WHERE id = @id`,
      { id },
    );
  }

  async reorderSubcategories(ids: string[]) {
    await this.reorder('subcategories', ids);
  }

  async createProduct(input: {
    subcategoryId: string;
    name: string;
    purchasePrice?: string | null;
    defaultSellPrice?: string | null;
  }) {
    if (input.subcategoryId.toLowerCase() === CatalogService.gearUpSubcategoryId) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Bot-controlled subcategories use products mapped from bot packages',
        409,
      );
    }
    const sub = await this.mustSub(input.subcategoryId);
    if (sub.stockOwner === 'bot') {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Bot-controlled subcategories use products mapped from bot packages',
        409,
      );
    }
    if (sub.archivedAt) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Cannot create product in archived subcategory',
        409,
      );
    }
    if (!sub.active) {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot create product in inactive subcategory',
        400,
      );
    }
    const game = await this.mustGame(sub.gameId);
    if (game.archivedAt) {
      throw new DomainError(ErrorCode.CONFLICT, 'Cannot create product in archived game', 409);
    }
    if (!game.active) {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot create product in inactive game',
        400,
      );
    }

    const count = await this.db.one<{ count: number }>(
      `SELECT COUNT(*) AS count FROM products WHERE subcategory_id = @subcategoryId`,
      { subcategoryId: input.subcategoryId },
    );
    const id = randomUUID();
    const named = names(input.name);
    await this.db.exec(
      `INSERT INTO products (id, subcategory_id, name_ar, name_en, purchase_price, default_sell_price, pricing_version, sort_order, updated_at)
       VALUES (@id, @subcategoryId, @nameAr, @nameEn, @purchasePrice, @defaultSellPrice, 1, @sortOrder, SYSUTCDATETIME())`,
      {
        id,
        subcategoryId: input.subcategoryId,
        ...named,
        purchasePrice: input.purchasePrice ?? null,
        defaultSellPrice: input.defaultSellPrice ?? null,
        sortOrder: count?.count ?? 0,
      },
    );
    return this.mustProduct(id);
  }

  async updateProduct(
    id: string,
    input: {
      name?: string;
      active?: boolean;
      purchasePrice?: string | null;
      defaultSellPrice?: string | null;
    },
  ) {
    const current = await this.mustProduct(id);
    if (current.subcategoryId.toLowerCase() === CatalogService.gearUpSubcategoryId) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'GearUp product changes require bot package sync',
        409,
      );
    }
    const named = names(input.name ?? catalogName(current));
    const newSellPrice =
      input.defaultSellPrice === undefined ? current.defaultSellPrice : input.defaultSellPrice;
    const newPurchasePrice =
      input.purchasePrice === undefined ? current.purchasePrice : input.purchasePrice;
    const newActive = input.active === undefined ? current.active : input.active;

    const priceChanged =
      newSellPrice !== current.defaultSellPrice ||
      newPurchasePrice !== current.purchasePrice ||
      newActive !== current.active;

    await this.db.exec(
      `UPDATE products
       SET name_ar = @nameAr,
           name_en = @nameEn,
           active = @active,
           default_sell_price = @defaultSellPrice,
           purchase_price = @purchasePrice,
           pricing_version = CASE WHEN @priceChanged = 1 THEN pricing_version + 1 ELSE pricing_version END,
           updated_at = SYSUTCDATETIME()
       WHERE id = @id`,
      {
        id,
        ...named,
        active: newActive,
        defaultSellPrice: newSellPrice,
        purchasePrice: newPurchasePrice,
        priceChanged: priceChanged ? 1 : 0,
      },
    );
    return this.mustProduct(id);
  }

  async archiveProduct(id: string) {
    const product = await this.mustProduct(id);
    if (product.subcategoryId.toLowerCase() === CatalogService.gearUpSubcategoryId) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'GearUp product changes require bot package sync',
        409,
      );
    }
    await this.db.exec(
      `UPDATE products SET archived_at = SYSUTCDATETIME(), active = 0, updated_at = SYSUTCDATETIME() WHERE id = @id`,
      { id },
    );
  }

  async restoreProduct(id: string) {
    await this.mustProduct(id);
    await this.db.exec(
      `UPDATE products SET archived_at = NULL, active = 1, updated_at = SYSUTCDATETIME() WHERE id = @id`,
      { id },
    );
  }

  async reorderProducts(ids: string[]) {
    await this.reorder('products', ids);
  }

  async putImage(
    gameId: string,
    image: ValidatedGameImage,
  ): Promise<{ imageVersion: number; imageUrl: string }> {
    const game = await this.mustGame(gameId);
    if (game.archivedAt) {
      throw new DomainError(ErrorCode.CONFLICT, 'Cannot upload image for archived game', 409);
    }

    await this.db.exec(
      `IF EXISTS (SELECT 1 FROM dbo.game_images WHERE game_id = @gameId)
         UPDATE dbo.game_images
         SET mime_type = @mimeType,
             data_base64 = @base64,
             size_bytes = @sizeBytes,
             version = version + 1,
             updated_at = SYSUTCDATETIME()
         WHERE game_id = @gameId
       ELSE
         INSERT INTO dbo.game_images (game_id, mime_type, data_base64, size_bytes, version, updated_at)
         VALUES (@gameId, @mimeType, @base64, @sizeBytes, 1, SYSUTCDATETIME())`,
      {
        gameId,
        mimeType: image.mimeType,
        base64: image.base64,
        sizeBytes: image.sizeBytes,
      },
    );

    const updated = await this.db.one<{ imageVersion: number; updatedAt: string }>(
      `SELECT version AS imageVersion, CONVERT(varchar(33), updated_at, 126) AS updatedAt
       FROM dbo.game_images WHERE game_id = @gameId`,
      { gameId },
    );
    if (!updated) throw new DomainError(ErrorCode.NOT_FOUND, 'Game image not found', 404);
    const version = updated.imageVersion;
    return {
      imageVersion: version,
      imageUrl: `/api/catalog/games/${gameId}/image?v=${version}-${updated.updatedAt.replace(/\D/g, '')}`,
    };
  }

  async getImage(
    gameId: string,
  ): Promise<{ mimeType: string; data: Buffer; version: number; updatedAt: string }> {
    await this.mustGame(gameId);
    const row = await this.db.one<{
      mimeType: string;
      dataBase64: string;
      version: number;
      updatedAt: string;
    }>(
      `SELECT mime_type AS mimeType, data_base64 AS dataBase64, version,
              CONVERT(varchar(33), updated_at, 126) AS updatedAt
       FROM dbo.game_images
       WHERE game_id = @gameId`,
      { gameId },
    );
    if (!row) {
      throw new DomainError(ErrorCode.NOT_FOUND, 'Game image not found', 404);
    }
    return {
      mimeType: row.mimeType,
      data: Buffer.from(row.dataBase64, 'base64'),
      version: row.version,
      updatedAt: row.updatedAt,
    };
  }

  async deleteImage(gameId: string): Promise<void> {
    await this.mustGame(gameId);
    await this.db.exec(`DELETE FROM dbo.game_images WHERE game_id = @gameId`, { gameId });
  }

  private validatePurchaseAsset(kind: FulfillmentKind, asset: PurchaseAsset): void {
    if (kind === 'Cards' && asset !== 'USD') {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Codes must use USD (Visa); Huawei points and CNY are only available for TopUp',
        400,
      );
    }
  }

  private async mustGame(id: string) {
    const game = await this.db.one<GameRow>(
      `SELECT id, name_ar AS nameAr, name_en AS nameEn, icon_key AS iconKey, sort_order AS sortOrder, active, archived_at AS archivedAt
       FROM games WHERE id = @id`,
      { id },
    );
    if (!game) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
    return game;
  }

  private async mustSub(id: string, sql: Sql = this.db, lock = false) {
    const row = await sql.one<SubRow>(
      `SELECT id, game_id AS gameId, name_ar AS nameAr, name_en AS nameEn, sort_order AS sortOrder, active, archived_at AS archivedAt,
              ISNULL(fulfillment_kind, N'Cards') AS fulfillmentKind,
              ISNULL(purchase_asset, N'USD') AS purchaseAsset,
              ISNULL(stock_owner, N'website') AS stockOwner
       FROM subcategories ${lock ? 'WITH (XLOCK, HOLDLOCK)' : ''} WHERE id = @id`,
      { id },
    );
    if (!row) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
    return row;
  }

  private async mustProduct(id: string) {
    const row = await this.db.one<ProductRow>(
      `SELECT id, subcategory_id AS subcategoryId, name_ar AS nameAr, name_en AS nameEn,
              CONVERT(varchar(40), purchase_price) AS purchasePrice,
              CONVERT(varchar(40), default_sell_price) AS defaultSellPrice,
              ISNULL(pricing_version, 1) AS pricingVersion,
              sort_order AS sortOrder, active, archived_at AS archivedAt
     FROM products WHERE id = @id`,
      { id },
    );
    if (!row) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
    return row;
  }

  private async reorder(table: 'games' | 'subcategories' | 'products', ids: string[]) {
    await this.db.transaction(async (tx: Sql) => {
      for (const [index, id] of ids.entries()) {
        await tx.exec(
          `UPDATE ${table} SET sort_order = @sortOrder, updated_at = SYSUTCDATETIME() WHERE id = @id`,
          {
            id,
            sortOrder: index,
          },
        );
      }
    });
  }
}
