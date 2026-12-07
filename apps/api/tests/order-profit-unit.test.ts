import test from 'node:test';
import assert from 'node:assert/strict';
import { OrdersService } from '../src/modules/orders/orders.service';
import type { Database, Sql } from '../src/db/database';
import type { WalletService } from '../src/modules/wallets/wallet.service';
import type { PinCipher } from '../src/modules/inventory/infrastructure/pin-cipher';

// Cosmetic fix (order-fixes plan, item 4): a partially paid one-off ("Others")
// order must show the same paid-portion profit as an equivalent catalog order,
// in the list summary and per-line — and a v2 order whose cost snapshot is
// missing must not render as 0 in the list while the detail page
// (profitForOrder) counts the snapshot as zero cost.

const CATALOG_ID = '00000000-0000-4000-8000-000000000101';
const ONEOFF_ID = '00000000-0000-4000-8000-000000000102';
const NOSNAP_ID = '00000000-0000-4000-8000-000000000103';

function orderRow(id: string, number: number, costUsdSnapshot: string | null) {
  return {
    id,
    number,
    date: new Date('2026-11-28T10:00:00Z'),
    contactId: null,
    customerName: 'Tester',
    fulfillmentKind: 'Cards',
    saleCurrency: 'USD',
    accountingVersion: 2,
    sellingRateSnapshot: null,
    usdListTotal: '10.0000',
    costUsdSnapshot,
    totalSellPrice: '10.0000',
    paidAmount: '5.0000',
    refundedAmount: '0.0000',
    status: 'PartiallyPaid',
    notes: null,
  };
}

function lineRow(orderId: string, gameName: string, productName: string) {
  return {
    orderId,
    gameId: null,
    gameName,
    subcategoryName: gameName === 'Others' ? '' : 'Sub',
    productName,
    source: gameName === 'Others' ? 'External' : 'Stock',
    quantity: 1,
    purchaseAsset: 'USD',
    nativeUnits: '8.0000',
    profitUsd: '2.0000',
    costUsd: '8.0000',
    sellTotal: '10.0000',
    imageVersion: null,
    imageUpdatedAt: null,
  };
}

function serviceFor(orders: unknown[], lines: unknown[]) {
  const sql: Sql = {
    async one<T>() {
      return null as T | null;
    },
    async query<T>(statement: string) {
      if (statement.includes('FROM classified')) return orders as T[];
      if (statement.includes('FROM order_lines l')) return lines as T[];
      if (statement.includes('cancelled_order_codes')) return [] as T[];
      return [] as T[];
    },
    async exec() {
      return 0;
    },
  };
  const db = {
    ...sql,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(sql),
  } as unknown as Database;
  return new OrdersService(db, {} as PinCipher, {} as WalletService);
}

test('partially paid one-off order shows the same paid-portion profit as a catalog order', async () => {
  const service = serviceFor(
    [orderRow(CATALOG_ID, 201, '8.0000'), orderRow(ONEOFF_ID, 202, '8.0000')],
    [lineRow(CATALOG_ID, 'Game', 'Catalog product'), lineRow(ONEOFF_ID, 'Others', 'One-off product')],
  );
  const [catalog, oneoff] = await service.list();
  // Paid portion: paid 5 of sell 10, cost 8 -> realized profit 5 - 8 = -3.
  assert.equal(catalog!.tradingProfitUsd, '-3.0000');
  assert.equal(oneoff!.tradingProfitUsd, '-3.0000');
  assert.equal(catalog!.lineSummaries[0]!.profitUsd, '-3.0000');
  assert.equal(oneoff!.lineSummaries[0]!.profitUsd, '-3.0000');
  assert.equal(oneoff!.expectedProfitUsd, '2.0000');
});

const CANCELLED_ID = '00000000-0000-4000-8000-000000000104';

test('cancelled order returns zero profit in the list, not minus its cost', async () => {
  const service = serviceFor(
    [
      { ...orderRow(CANCELLED_ID, 204, '8.0000'), status: 'Cancelled', paidAmount: '0.0000' },
      orderRow(CATALOG_ID, 201, '8.0000'),
    ],
    [lineRow(CATALOG_ID, 'Game', 'Catalog product')],
  );
  const [cancelled, partial] = await service.list();
  // Before the fix this was -8 (0 paid - 8 cost): every cancelled order
  // counted as a loss for any consumer summing API profit.
  assert.equal(cancelled!.tradingProfitUsd, '0.0000');
  assert.equal(cancelled!.expectedProfitUsd, '0.0000');
  assert.equal(cancelled!.realizedProfitUsd, '0.0000');
  // Non-cancelled orders are untouched (PR #8 partial-pay parity case).
  assert.equal(partial!.tradingProfitUsd, '-3.0000');
  assert.equal(partial!.expectedProfitUsd, '2.0000');
});

function detailService(order: Record<string, unknown>) {
  const sql: Sql = {
    async one<T>(statement: string) {
      if (statement.includes('FROM orders') || statement.includes('FROM dbo.orders'))
        return order as T;
      return null as T | null;
    },
    async query<T>() {
      return [] as T[];
    },
    async exec() {
      return 0;
    },
  };
  const db = {
    ...sql,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(sql),
  } as unknown as Database;
  return new OrdersService(db, {} as PinCipher, {} as WalletService);
}

function detailOrderRow(status: string, paidAmount: string) {
  return {
    id: CANCELLED_ID,
    number: 205,
    date: new Date('2026-11-28T10:00:00Z'),
    contactId: null,
    customerName: 'Tester',
    saleCurrency: 'USD',
    accountingVersion: 2,
    sellingRateSnapshot: null,
    usdListTotal: '10.0000',
    costUsdSnapshot: '8.0000',
    totalSellPrice: '10.0000',
    paidAmount,
    refundedAmount: '0.0000',
    status,
    notes: null,
    pricingBasisTotal: '10.0000',
    pricingBasisUsd: '10.0000',
    revision: 0,
  };
}

test('cancelled order returns zero profit in the detail, cost fields unchanged', async () => {
  const service = detailService(detailOrderRow('Cancelled', '0.0000'));
  const detail = await service.detail(CANCELLED_ID, { page: 1, pageSize: 10 });
  assert.equal(detail.profit, '0.0000');
  assert.equal(detail.expectedProfitUsd, '0.0000');
  assert.equal(detail.realizedProfitUsd, '0.0000');
  assert.equal(detail.tradingProfitUsd, '0.0000');
  // Revenue/cost fields stay as recorded — only profit changed.
  assert.equal(detail.totalCost, '8.0000');
  assert.equal(detail.costUsdSnapshot, '8.0000');
});

test('completed order detail profit is unchanged by the cancelled guard', async () => {
  const service = detailService(detailOrderRow('Completed', '10.0000'));
  const detail = await service.detail(CANCELLED_ID, { page: 1, pageSize: 10 });
  assert.equal(detail.profit, '2.0000');
  assert.equal(detail.expectedProfitUsd, '2.0000');
});

test('v2 order with a missing cost snapshot does not show 0 profit in the list', async () => {
  const service = serviceFor(
    [orderRow(NOSNAP_ID, 203, null)],
    [lineRow(NOSNAP_ID, 'Others', 'One-off product')],
  );
  const [order] = await service.list();
  // profitForOrder (detail) treats a missing v2 snapshot as zero cost, so the
  // list must agree: realized profit = paid 5 - 0 = 5, not null (rendered 0).
  assert.equal(order!.tradingProfitUsd, '5.0000');
  assert.equal(order!.realizedProfitUsd, '5.0000');
});
