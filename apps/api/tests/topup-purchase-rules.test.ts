import assert from 'node:assert/strict';
import test from 'node:test';
import type { Database, Sql, SqlValue } from '../src/db/database';
import { CatalogService } from '../src/modules/catalog/catalog.service';
import { InventoryService } from '../src/modules/inventory/inventory.service';
import type { PinCipher } from '../src/modules/inventory/infrastructure/pin-cipher';
import { OrdersService } from '../src/modules/orders/orders.service';
import type { WalletService } from '../src/modules/wallets/wallet.service';
import type { FulfillmentKind, OrderDraftV2, PurchaseAsset } from '../src/shared/commerce';

const productId = '00000000-0000-4000-8000-000000000001';
const gameId = '00000000-0000-4000-8000-000000000002';
const subcategoryId = '00000000-0000-4000-8000-000000000003';
const actor = { userId: 'owner', ipAddress: null };
const invalidCards = /Codes must use USD.*TopUp/i;

function fixture(kind: FulfillmentKind = 'Cards', asset: PurchaseAsset = 'USD') {
  const writes: { statement: string; params: Record<string, SqlValue> }[] = [];
  const sub = {
    id: subcategoryId,
    gameId,
    nameAr: 'Sub',
    nameEn: 'Sub',
    active: true,
    archivedAt: null,
    fulfillmentKind: kind,
    purchaseAsset: asset,
    stockOwner: 'website',
  };
  const product = {
    ...sub,
    productId,
    subcategoryId,
    purchasePrice: '2',
    defaultSellPrice: '5',
    pricingVersion: 1,
    productActive: true,
    subcategoryActive: true,
    gameActive: true,
    productArchivedAt: null,
    subcategoryArchivedAt: null,
    gameArchivedAt: null,
  };
  const sql: Sql = {
    async one<T>(statement: string) {
      if (statement.includes('financial_operations')) return null;
      if (statement.includes('bookkeeping_state'))
        return { initializedAt: new Date(), cutoverAt: new Date(0) } as T;
      if (statement.includes('COUNT(*)')) return { count: 0 } as T;
      if (statement.includes('FROM products p')) return product as T;
      if (statement.includes('FROM subcategories')) return sub as T;
      if (statement.includes('FROM games')) return { active: true, archivedAt: null } as T;
      return { usdPerUnit: '0.5', balance: '10000', egpPerUsd: '50' } as T;
    },
    async query<T>(statement: string) {
      if (statement.includes('FROM products')) return [product] as T[];
      if (statement.includes('FROM pins'))
        return [
          {
            id: 'pin',
            cost: '2',
            status: 'InStock',
            wasReturned: false,
            expiryDate: null,
            addedAt: new Date(0),
          },
        ] as T[];
      return [];
    },
    async exec(statement, params = {}) {
      writes.push({ statement, params });
      return 1;
    },
  };
  const db = {
    ...sql,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(sql),
  } as Database;
  const orders = new OrdersService(db, {} as PinCipher, {} as WalletService);
  const draft: OrderDraftV2 = {
    operationId: 'new-order',
    date: new Date().toISOString(),
    saleCurrency: 'USD',
    fullyPaid: true,
    warningDays: 3,
    expectedPricingToken: 'forged',
    lines: [{ source: 'External', productId, quantity: 1, nativeUnitCost: '2', sellUnitUsd: '5' }],
  };
  return { db, writes, sub, orders, draft, catalog: new CatalogService(db) };
}

for (const asset of ['HUAWEI', 'CNY'] as const) {
  test(`catalog creation rejects ${asset} Codes, including defaulted Cards kind`, async () => {
    for (const fulfillmentKind of [undefined, 'Cards'] as const) {
      const f = fixture();
      await assert.rejects(
        f.catalog.createSubcategory({
          gameId,
          name: 'Invalid',
          purchaseAsset: asset,
          fulfillmentKind,
        }),
        invalidCards,
      );
      assert.equal(f.writes.length, 0);
    }
  });

  test(`catalog patch validates effective kind and asset for ${asset}`, async () => {
    const card = fixture();
    await assert.rejects(
      card.catalog.updateSubcategory(subcategoryId, { purchaseAsset: asset }),
      invalidCards,
    );
    assert.equal(card.writes.length, 0);
    const nativeTopUp = fixture('TopUp', asset);
    await assert.rejects(
      nativeTopUp.catalog.updateSubcategory(subcategoryId, { fulfillmentKind: 'Cards' }),
      invalidCards,
    );
    assert.equal(nativeTopUp.writes.length, 0);
    const legacy = fixture('Cards', asset);
    await assert.rejects(
      legacy.catalog.updateSubcategory(subcategoryId, { name: 'Rename' }),
      invalidCards,
    );
    assert.equal(legacy.sub.purchaseAsset, asset);
    assert.equal(legacy.writes.length, 0);
  });

  test(`new quote and create reject legacy ${asset} Codes for every source`, async () => {
    for (const source of ['Stock', 'External', 'TopUp'] as const) {
      const f = fixture('Cards', asset);
      f.draft.lines =
        source === 'Stock'
          ? [{ source, productId, quantity: 1, strategy: 'fifo' }]
          : [{ source, productId, quantity: 1 }];
      await assert.rejects(f.orders.preview(f.draft), invalidCards);
      await assert.rejects(f.orders.create(f.draft, actor), invalidCards);
      assert.equal(f.writes.length, 0);
      assert.equal(f.sub.purchaseAsset, asset);
    }
  });

  test(`stock import rejects legacy ${asset} Codes before accepting a new financial write`, async () => {
    const f = fixture('Cards', asset);
    const inventory = new InventoryService(f.db, {} as PinCipher);
    await assert.rejects(
      inventory.importPins(
        {
          operationId: 'new-import',
          productId,
          defaultCost: '2',
          rows: [],
        },
        actor,
      ),
      invalidCards,
    );
    assert.equal(f.writes.length, 0);
    assert.equal(f.sub.purchaseAsset, asset);
  });
}

test('TopUp retains all three purchase assets and Codes retain USD', async () => {
  for (const asset of ['USD', 'HUAWEI', 'CNY'] as const) {
    const f = fixture('TopUp', asset);
    await f.catalog.createSubcategory({
      gameId,
      name: 'TopUp',
      fulfillmentKind: 'TopUp',
      purchaseAsset: asset,
    });
    assert.equal(f.writes[0]!.params.purchaseAsset, asset);
    f.draft.lines = [{ source: 'TopUp', productId, quantity: 1 }];
    const quote = await f.orders.preview(f.draft);
    assert.equal(quote.lines[0]!.purchaseAsset, asset);
    assert.equal(quote.costUsdSnapshot, asset === 'USD' ? '2.0000' : '1.0000');
  }
  const cards = fixture();
  await cards.catalog.createSubcategory({ gameId, name: 'Codes' });
  assert.equal(cards.writes[0]!.params.purchaseAsset, 'USD');
  assert.equal((await cards.orders.preview(cards.draft)).costUsdSnapshot, '2.0000');
});
