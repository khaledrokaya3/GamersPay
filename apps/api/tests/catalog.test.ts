import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withTestDatabase, cleanDatabase } from './helpers/database.js';
import { seedCommerceFixture } from './helpers/fixtures.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { validateGameImage } from '../src/modules/catalog/game-image.js';
import type { UploadedFile } from '../src/http/upload.js';

const VALID_PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('Catalog Purchase Metadata and Durable Images', () => {
  it('tree returns subcategory kind/asset and pricingReady distinguishing stock from procurement', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const catalog = new CatalogService(db);

      // Add a stock-only product (Cards subcategory, sell price 5, no purchasePrice)
      const stockOnlyProduct = await catalog.createProduct({
        subcategoryId: fixture.cardSubcategoryId,
        name: 'Stock Only Card',
        defaultSellPrice: '5.0000',
        purchasePrice: null,
      });

      const tree = await catalog.tree(false);
      assert.ok(tree.games.length >= 1);
      const game = tree.games.find((g) => g.id.toLowerCase() === fixture.gameId.toLowerCase());
      assert.ok(game);

      // Verify no raw image data in tree
      assert.equal(game.imageUrl, null);
      assert.equal(game.imageVersion, null);
      assert.equal((game as Record<string, unknown>).imageData, undefined);
      assert.equal((game as Record<string, unknown>).base64, undefined);

      const cardSub = game.subcategories.find(
        (s) => s.id.toLowerCase() === fixture.cardSubcategoryId.toLowerCase(),
      )!;
      assert.ok(cardSub);
      assert.equal(cardSub.fulfillmentKind, 'Cards');
      assert.equal(cardSub.purchaseAsset, 'USD');

      const topupSub = game.subcategories.find(
        (s) => s.id.toLowerCase() === fixture.huaweiSubcategoryId.toLowerCase(),
      )!;
      assert.ok(topupSub);
      assert.equal(topupSub.fulfillmentKind, 'TopUp');
      assert.equal(topupSub.purchaseAsset, 'HUAWEI');

      // Check stock-only product in Cards subcategory:
      // Can be quoted for stock without purchasePrice, but procurement is false
      const stockProdInTree = cardSub.products.find(
        (p) => p.id.toLowerCase() === stockOnlyProduct.id.toLowerCase(),
      )!;
      assert.ok(stockProdInTree);
      assert.equal(stockProdInTree.purchasePrice, null);
      assert.equal(stockProdInTree.defaultSellPrice, '5.0000');
      assert.equal(stockProdInTree.pricingReady.stock, true);
      assert.equal(stockProdInTree.pricingReady.procurement, false);

      // Check topup product (200 native points cost and 5 sell price survive as strings)
      const topupProdInTree = topupSub.products.find(
        (p) => p.id.toLowerCase() === fixture.huaweiProductId.toLowerCase(),
      )!;
      assert.ok(topupProdInTree);
      assert.equal(topupProdInTree.purchasePrice, '200.0000');
      assert.equal(topupProdInTree.defaultSellPrice, '5.0000');
      assert.equal(topupProdInTree.pricingReady.stock, false); // TopUp can never be fulfilled via Stock
      assert.equal(topupProdInTree.pricingReady.procurement, true);
    });
  });

  it('enforces active/archived parent checks and bumps pricing version on price change', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      await seedCommerceFixture(db);
      const catalog = new CatalogService(db);

      // Cannot create subcategory under archived game
      const archivedGame = await catalog.createGame({ name: 'Archived Game' });
      await catalog.archiveGame(archivedGame.id);

      await assert.rejects(
        () => catalog.createSubcategory({ gameId: archivedGame.id, name: 'Archived Sub' }),
        /Cannot create subcategory in archived game/,
      );

      // Cannot create product under archived subcategory
      const activeGame = await catalog.createGame({ name: 'Active Game' });
      const sub = await catalog.createSubcategory({ gameId: activeGame.id, name: 'Active Sub' });
      await catalog.archiveSubcategory(sub.id);

      await assert.rejects(
        () => catalog.createProduct({ subcategoryId: sub.id, name: 'Test Product' }),
        /Cannot create product in archived subcategory/,
      );

      // Inactive parent game rejects subcategory
      const inactiveGame = await catalog.createGame({ name: 'Inactive Game' });
      await catalog.updateGame(inactiveGame.id, { active: false });
      await assert.rejects(
        () => catalog.createSubcategory({ gameId: inactiveGame.id, name: 'Sub Under Inactive' }),
        /Cannot create subcategory in inactive game/,
      );

      // Active mutation bumps pricing version
      const activeSub = await catalog.createSubcategory({
        gameId: activeGame.id,
        name: 'Another Sub',
      });
      const prod = await catalog.createProduct({
        subcategoryId: activeSub.id,
        name: 'Dynamic Pricing Product',
        purchasePrice: '10.0000',
        defaultSellPrice: '15.0000',
      });
      assert.equal(prod.pricingVersion, 1);

      // Update name only -> pricingVersion should not change
      const afterNameUpdate = await catalog.updateProduct(prod.id, { name: 'Renamed Product' });
      assert.equal(afterNameUpdate.pricingVersion, 1);

      // Update sell price -> pricingVersion must bump to 2
      const afterPriceUpdate = await catalog.updateProduct(prod.id, {
        defaultSellPrice: '18.0000',
      });
      assert.equal(afterPriceUpdate.pricingVersion, 2);

      // Update purchase price -> pricingVersion must bump to 3
      const afterCostUpdate = await catalog.updateProduct(prod.id, {
        purchasePrice: '12.0000',
      });
      assert.equal(afterCostUpdate.pricingVersion, 3);
    });
  });

  it('prevents incompatible fulfillment kind change when cards are in stock', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const catalog = new CatalogService(db);

      // Add a pin InStock for the card product in cardSubcategory
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (NEWID(), @productId, 'cipher', 'iv', 'hash', 1, 4.00, N'InStock', SYSUTCDATETIME())`,
        { productId: fixture.cardProductId },
      );

      // Attempting to change cardSubcategory to TopUp must fail with CONFLICT
      await assert.rejects(
        () =>
          catalog.updateSubcategory(fixture.cardSubcategoryId, {
            fulfillmentKind: 'TopUp',
          }),
        /Cannot change fulfillment kind to TopUp while cards are in stock/,
      );
    });
  });

  it('handles game image upload, versioning, retrieval, archive persistence and deletion', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const catalog = new CatalogService(db);

      // Validate game image utility
      const upload: UploadedFile = {
        buffer: VALID_PNG_1X1,
        mimetype: 'image/png',
        originalname: 'test.png',
        size: VALID_PNG_1X1.length,
        fields: {},
      };
      const validated = validateGameImage(upload);
      assert.equal(validated.mimeType, 'image/png');
      assert.ok(validated.base64.length > 0);

      // Put image version 1
      const res1 = await catalog.putImage(fixture.gameId, validated);
      assert.equal(res1.imageVersion, 1);
      assert.match(res1.imageUrl, new RegExp(`/image\\?v=1-\\d+$`));

      // Tree now reflects image URL and version
      const tree1 = await catalog.tree(false);
      const game1 = tree1.games.find((g) => g.id.toLowerCase() === fixture.gameId.toLowerCase())!;
      assert.equal(game1.imageVersion, 1);
      assert.equal(game1.imageUrl, res1.imageUrl);

      // Get image returns exact bytes and mime type
      const img1 = await catalog.getImage(fixture.gameId);
      assert.equal(img1.mimeType, 'image/png');
      assert.equal(img1.version, 1);
      assert.deepEqual(img1.data, VALID_PNG_1X1);

      // Put image replacement -> bumps version to 2
      const res2 = await catalog.putImage(fixture.gameId, validated);
      assert.equal(res2.imageVersion, 2);
      assert.match(res2.imageUrl, new RegExp(`/image\\?v=2-\\d+$`));

      const img2 = await catalog.getImage(fixture.gameId);
      assert.equal(img2.version, 2);

      // Archiving game preserves image in DB
      await catalog.archiveGame(fixture.gameId);
      const imgAfterArchive = await catalog.getImage(fixture.gameId);
      assert.equal(imgAfterArchive.version, 2);

      // Delete image
      await catalog.deleteImage(fixture.gameId);
      await assert.rejects(() => catalog.getImage(fixture.gameId), /Game image not found/);
    });
  });

  it('validates uploaded image bounds and rejects spoofed or oversized files', () => {
    // Empty file
    assert.throws(
      () =>
        validateGameImage({
          buffer: Buffer.alloc(0),
          mimetype: 'image/png',
          originalname: 'empty.png',
          size: 0,
          fields: {},
        }),
      /Image file is empty/,
    );

    // Oversized > 2MB
    assert.throws(
      () =>
        validateGameImage({
          buffer: Buffer.alloc(2_000_001),
          mimetype: 'image/png',
          originalname: 'huge.png',
          size: 2_000_001,
          fields: {},
        }),
      /exceeds maximum limit of 2,000,000 bytes/,
    );

    // Spoofed MIME type: declares image/jpeg but magic bytes are PNG
    assert.throws(
      () =>
        validateGameImage({
          buffer: VALID_PNG_1X1,
          mimetype: 'image/jpeg',
          originalname: 'fake.jpg',
          size: VALID_PNG_1X1.length,
          fields: {},
        }),
      /does not match detected image format/,
    );

    // Unsupported format (e.g. SVG or text file)
    assert.throws(
      () =>
        validateGameImage({
          buffer: Buffer.from('<svg width="100" height="100"></svg>'),
          mimetype: 'image/svg+xml',
          originalname: 'icon.svg',
          size: 36,
          fields: {},
        }),
      /Unsupported image type/,
    );
  });
});
