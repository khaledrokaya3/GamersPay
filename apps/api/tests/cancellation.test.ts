import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { withTestDatabase, cleanDatabase } from './helpers/database';
import { seedCommerceFixture } from './helpers/fixtures';
import { WalletService } from '../src/modules/wallets/wallet.service';
import { OrdersService } from '../src/modules/orders/orders.service';
import { InventoryService } from '../src/modules/inventory/inventory.service';
import { CatalogService } from '../src/modules/catalog/catalog.service';
import type { Actor, OrderDraftV2 } from '../src/shared/commerce';

const actor: Actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };
const id = () => randomUUID();

test('cancelling one converted EGP order preserves the other order share and original wallet expense', async () => {
  await withTestDatabase(async (db) => {
    await cleanDatabase(db);
    const fixture = await seedCommerceFixture(db);
    const wallets = new WalletService(db);
    await wallets.initializeOpening(
      {
        operationId: id(),
        nativeWallets: [
          { asset: 'HUAWEI', units: '0', usdPerUnit: null },
          { asset: 'CNY', units: '0', usdPerUnit: null },
        ],
        egpLots: [],
      },
      actor,
    );
    await wallets.purchase(
      {
        operationId: id(),
        asset: 'HUAWEI',
        unitsReceived: '5000',
        usdPaid: '100',
        date: new Date().toISOString(),
      },
      actor,
    );
    await wallets.setSellingRate(
      { operationId: id(), egpPerUsd: '53.2', expectedVersion: 1 },
      actor,
    );
    const orders = new OrdersService(db, fixture.pinCipher, wallets);
    const createOrder = async () => {
      const draft: OrderDraftV2 = {
        operationId: id(),
        date: new Date().toISOString(),
        saleCurrency: 'EGP',
        fullyPaid: true,
        lines: [{ source: 'TopUp', productId: fixture.huaweiProductId, quantity: 1 }],
      };
      const quote = await orders.preview(draft);
      return orders.create({ ...draft, expectedPricingToken: quote.pricingToken }, actor);
    };
    const first = await createOrder();
    const second = await createOrder();
    await wallets.convert(
      { operationId: id(), usdReceived: '10', egpPerUsd: '53.2', date: new Date().toISOString() },
      actor,
    );
    const cancelId = id();
    await orders.cancel(first.id, actor, cancelId);
    await orders.cancel(first.id, actor, cancelId);
    const summary = await wallets.summary();
    assert.equal(summary.wallets.find((w) => w.asset === 'HUAWEI')!.balance, '4800');
    assert.equal(
      new Decimal(summary.wallets.find((w) => w.asset === 'EGP')!.balance).toString(),
      '0',
    );
    const profit = await db.one<{ amount: string }>(
      `SELECT CONVERT(varchar(40),SUM(CASE WHEN type=N'income' THEN amount ELSE -amount END)) AS amount FROM transactions WHERE accounting_version=2 AND profit_eligible=1 AND currency=N'USD' AND voided_at IS NULL`,
    );
    assert.equal(new Decimal(profit!.amount).toString(), '-95');
    const survivor = await db.one<{ status: string }>(`SELECT status FROM orders WHERE id=@id`, {
      id: second.id,
    });
    assert.equal(survivor!.status, 'Completed');
    const corrections = await db.one<{ count: number }>(
      `SELECT COUNT(*) AS count FROM transactions WHERE source_kind=N'FxCorrection'`,
    );
    assert.equal(corrections!.count, 1);
  });
});

test('stock cancellation releases ownership for resale without reversing the original import expense', async () => {
  await withTestDatabase(async (db) => {
    await cleanDatabase(db);
    const fixture = await seedCommerceFixture(db);
    const wallets = new WalletService(db);
    await wallets.initializeOpening(
      {
        operationId: id(),
        nativeWallets: [
          { asset: 'HUAWEI', units: '0', usdPerUnit: null },
          { asset: 'CNY', units: '0', usdPerUnit: null },
        ],
        egpLots: [],
      },
      actor,
    );
    await new InventoryService(db, fixture.pinCipher).importPins(
      {
        operationId: id(),
        productId: fixture.cardProductId,
        defaultCost: '4',
        rows: [{ line: 1, code: 'RESALE-PIN' }],
      },
      actor,
    );
    const orders = new OrdersService(db, fixture.pinCipher, wallets);
    const createOrder = async () => {
      const draft: OrderDraftV2 = {
        operationId: id(),
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          { source: 'Stock', productId: fixture.cardProductId, quantity: 1, strategy: 'fifo' },
        ],
      };
      const quote = await orders.preview(draft);
      return orders.create({ ...draft, expectedPricingToken: quote.pricingToken }, actor);
    };
    const first = await createOrder();
    await assert.rejects(
      () =>
        new CatalogService(db).updateSubcategory(fixture.cardSubcategoryId, {
          fulfillmentKind: 'TopUp',
        }),
      /active orders/,
    );
    await orders.cancel(first.id, actor, id());
    const second = await createOrder();
    assert.equal(second.downloadableCodeCount, 1);
    const pin = await db.one<{ soldOrderId: string }>(
      `SELECT sold_order_id AS soldOrderId FROM pins WHERE product_id=@id`,
      { id: fixture.cardProductId },
    );
    assert.equal(pin!.soldOrderId.toLowerCase(), second.id.toLowerCase());
    const imports = await db.one<{ count: number }>(
      `SELECT COUNT(*) AS count FROM transactions WHERE source_kind=N'StockPurchase'`,
    );
    assert.equal(imports!.count, 1);
  });
});
