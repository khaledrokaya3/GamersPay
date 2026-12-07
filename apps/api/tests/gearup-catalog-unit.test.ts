import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Database } from '../src/db/database.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';

const gameId = '70aa0000-0000-4000-8000-000000000001';
const subcategoryId = '70aa0000-0000-4000-8000-000000000002';
const catalog = new CatalogService({} as Database);

test('permanent GearUp game and bot subcategory cannot be edited or archived', async () => {
  await assert.rejects(catalog.updateGame(gameId, { name: 'Other' }), /permanent/);
  await assert.rejects(catalog.archiveGame(gameId), /permanent/);
  await assert.rejects(catalog.updateSubcategory(subcategoryId, { name: 'Other' }), /permanent/);
  await assert.rejects(catalog.archiveSubcategory(subcategoryId), /permanent/);
});

test('GearUp product creation cannot bypass the bot package mapping', async () => {
  await assert.rejects(
    catalog.createProduct({ subcategoryId, name: 'Unlinked' }),
    /Bot-controlled/,
  );
});

test('ordinary subcategories cannot take ownership of the bot shared package list', async () => {
  const row = {
    id: '00000000-0000-4000-8000-000000000003',
    gameId,
    nameAr: 'Local',
    nameEn: 'Local',
    active: true,
    archivedAt: null,
    stockOwner: 'website',
    fulfillmentKind: 'Cards',
    purchaseAsset: 'USD',
  };
  const sql = {
    one: async (statement: string) => (statement.includes('COUNT(*)') ? { count: 0 } : row),
    exec: async () => 1,
  };
  const service = new CatalogService({
    ...sql,
    transaction: async (run: (tx: typeof sql) => unknown) => run(sql),
  } as unknown as Database);
  await assert.rejects(
    service.createSubcategory({ gameId, name: 'Other stock', stockOwner: 'bot' }),
    /Only the permanent GearUp subcategory/,
  );
  await assert.rejects(
    service.updateSubcategory(row.id, { stockOwner: 'bot' }),
    /Only the permanent GearUp subcategory/,
  );
});
