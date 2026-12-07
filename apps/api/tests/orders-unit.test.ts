import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerOrderRoutes } from '../src/routes/orders';
import { OrdersService } from '../src/modules/orders/orders.service';
import type { Database, Sql } from '../src/db/database';
import type { PinCipher } from '../src/modules/inventory/infrastructure/pin-cipher';
import type { WalletService } from '../src/modules/wallets/wallet.service';
import type { BotStockService } from '../src/modules/bot/bot-stock.service';
import {
  orderDraftV2Schema,
  orderLineDraftSchema,
  type OrderDraftV2,
} from '../src/shared/commerce';

function fixture(purchasePrice = '200', sellPrice = '5', walletBalance = '10000') {
  const productId = '00000000-0000-4000-8000-000000000001';
  const row = {
    productId,
    subcategoryId: 'sub',
    gameId: 'game',
    defaultSellPrice: sellPrice,
    purchasePrice,
    pricingVersion: 1,
    productActive: true,
    gameActive: true,
    subcategoryActive: true,
    productArchivedAt: null,
    gameArchivedAt: null,
    subcategoryArchivedAt: null,
    fulfillmentKind: 'TopUp',
    purchaseAsset: 'HUAWEI',
    productNameEn: 'Product',
  };
  const db: Sql = {
    async query<T>() {
      return [row] as T[];
    },
    async one<T>() {
      return { usdPerUnit: '0.02', egpPerUsd: '53.2', balance: walletBalance } as T;
    },
    async exec() {
      return 1;
    },
  };
  const service = new OrdersService(db as Database, {} as PinCipher, {} as WalletService);
  const draft: OrderDraftV2 = {
    operationId: 'quote',
    date: new Date().toISOString(),
    saleCurrency: 'USD',
    fullyPaid: true,
    warningDays: 3,
    lines: [{ source: 'TopUp', productId, quantity: 1 }],
  };
  return { service, draft, row };
}

test('an order cannot consume a fractional Huawei point hidden by wallet formatting', async () => {
  const { service, draft } = fixture('0.5');
  await assert.rejects(() => service.preview(draft), /whole/i);
});

test('GearUp quotes use shared bot stock and independent EGP prices without an exchange rate', async () => {
  const f = fixture('3', '5');
  Object.assign(f.row, {
    subcategoryId: '70aa0000-0000-4000-8000-000000000002',
    fulfillmentKind: 'Cards',
    purchaseAsset: 'USD',
  });
  const db = (f.service as unknown as { db: Database }).db;
  const stock = {
    quote: async () => ({
      packageId: 7,
      packageVersion: 3,
      name: 'Bot card',
      active: true,
      priceUsd: '8.0000',
      priceEgp: '440.0000',
      costUsd: '3.0000',
      pinIds: ['21'],
    }),
  } as unknown as BotStockService;
  const service = new OrdersService(db, {} as PinCipher, {} as WalletService, stock);
  const draft = {
    ...f.draft,
    saleCurrency: 'EGP' as const,
    lines: [
      {
        productId: f.row.productId,
        quantity: 1,
        source: 'Stock' as const,
        strategy: 'fifo' as const,
      },
    ],
  };
  const quote = await service.preview(draft);
  assert.equal(quote.totalSellPrice, '440.00');
  assert.equal(quote.costUsdSnapshot, '3.0000');
  assert.deepEqual(quote.lines[0]?.pins, ['21']);
  await assert.rejects(
    service.preview({
      ...draft,
      lines: [{ productId: f.row.productId, quantity: 1, source: 'External', nativeUnitCost: '3' }],
    }),
    /shared bot stock/i,
  );
});

test('quote rejects an unaffordable Huawei top-up and accepts exact wallet balance', async () => {
  const insufficient = fixture('200', '5', '199');
  await assert.rejects(() => insufficient.service.preview(insufficient.draft), {
    errorCode: 'INSUFFICIENT_BALANCE',
  });
  const exact = fixture('200', '5', '200');
  assert.equal((await exact.service.preview(exact.draft)).totalSellPrice, '5.00');
});

test('USD quote margins use invoice cents across rounding boundaries, quantities and partial payments', async () => {
  for (const [price, quantity, total, margin] of [
    ['5.5555', 1, '5.56', '1.5600'],
    ['5.5549', 1, '5.55', '1.5500'],
    ['5.5550', 1, '5.56', '1.5600'],
    ['5.5555', 3, '16.67', '4.6700'],
    ['3.3333', 1, '3.33', '-0.6700'],
  ] as const) {
    const { service, draft } = fixture('200', price);
    const body = {
      ...draft,
      fullyPaid: false,
      paidAmount: '1',
      customerName: 'Customer',
      lines: [{ ...draft.lines[0]!, quantity }],
    };
    const quote = await service.preview(body);
    assert.equal(quote.totalSellPrice, total);
    assert.equal(quote.estimatedMarginUsd, margin);
    assert.equal(quote.paidAmount, '1.00');
  }
  const { service, draft } = fixture('200', '5.5555');
  const egp = await service.preview({ ...draft, saleCurrency: 'EGP' });
  assert.equal(egp.estimatedMarginUsd, '1.5555', 'EGP keeps its distinct saved USD equivalent');
});

test('checkout edits re-quote invoice and native top-up cost with authoritative snapshots', async () => {
  const state = fixture('200', '5', '200');
  const input = orderDraftV2Schema.parse({
    ...state.draft,
    totalSellPriceOverride: '7.25',
    lines: [{ ...state.draft.lines[0], nativeTotalCost: '150' }],
  });
  const quote = await state.service.preview(input);
  assert.equal(quote.totalSellPrice, '7.25');
  assert.equal(quote.paidAmount, '7.25');
  assert.equal(quote.usdListTotal, '7.2500');
  assert.equal(quote.lines[0]?.nativeUnitsTotal, '150.0000');
  assert.equal(quote.lines[0]?.lineCostUsd, '3.0000');
  assert.equal(quote.estimatedMarginUsd, '4.2500');

  const catalog = await state.service.preview(state.draft);
  assert.notEqual(quote.pricingToken, catalog.pricingToken);

  const egp = await state.service.preview(
    orderDraftV2Schema.parse({
      ...state.draft,
      saleCurrency: 'EGP',
      totalSellPriceOverride: '106.40',
      lines: [{ ...state.draft.lines[0], nativeTotalCost: '100' }],
    }),
  );
  assert.equal(egp.usdListTotal, '2.0000');
  assert.equal(egp.lines[0]?.sellTotalUsd, '2.0000');
  assert.equal(egp.costUsdSnapshot, '2.0000');
  assert.equal(egp.estimatedMarginUsd, '0.0000');

  assert.throws(() =>
    orderDraftV2Schema.parse({
      ...state.draft,
      totalSellPriceOverride: '6.00',
      lines: [{ source: 'Stock', productId: state.row.productId, quantity: 1 }],
    }),
  );
});

test('checkout edits enforce native affordability, Huawei integers, and exact line allocation', async () => {
  const insufficient = fixture('200', '5', '200');
  await assert.rejects(
    () =>
      insufficient.service.preview(
        orderDraftV2Schema.parse({
          ...insufficient.draft,
          lines: [{ ...insufficient.draft.lines[0], nativeTotalCost: '201' }],
        }),
      ),
    { errorCode: 'INSUFFICIENT_BALANCE' },
  );
  await assert.rejects(() =>
    insufficient.service.preview({
      ...insufficient.draft,
      lines: [{ ...insufficient.draft.lines[0]!, nativeTotalCost: '150.5' }],
    }),
  );

  const state = fixture('100', '5', '1000');
  const second = {
    ...state.row,
    productId: '00000000-0000-4000-8000-000000000002',
  };
  const db = (state.service as unknown as { db: Sql }).db;
  const originalQuery = db.query.bind(db);
  db.query = async function <T>(sql: string, params?: Record<string, unknown>) {
    if (sql.includes('FROM products')) return [state.row, second] as T[];
    return originalQuery<T>(sql, params);
  } as Sql['query'];
  const quote = await state.service.preview(
    orderDraftV2Schema.parse({
      ...state.draft,
      totalSellPriceOverride: '10.01',
      lines: [state.row, second].map((row) => ({
        source: 'TopUp' as const,
        productId: row.productId,
        quantity: 1,
        nativeTotalCost: '100',
      })),
    }),
  );
  assert.deepEqual(
    quote.lines.map((line) => line.sellTotal),
    ['5.01', '5.00'],
  );
});

test('quote checks total Yuan consumption across top-up lines before accepting an order', async () => {
  const state = fixture('4', '5', '7');
  state.row.purchaseAsset = 'CNY';
  const second = { ...state.row, productId: '00000000-0000-4000-8000-000000000002' };
  const db = (state.service as unknown as { db: Sql }).db;
  const originalQuery = db.query.bind(db);
  db.query = async function <T>(sql: string, params?: Record<string, unknown>) {
    if (sql.includes('FROM products')) return [state.row, second] as T[];
    return originalQuery<T>(sql, params);
  } as Sql['query'];
  const draft = {
    ...state.draft,
    lines: [state.row, second].map((row) => ({
      source: 'TopUp' as const,
      productId: row.productId,
      quantity: 1,
    })),
  };
  await assert.rejects(() => state.service.preview(draft), {
    errorCode: 'INSUFFICIENT_BALANCE',
  });
});

test('partial payment must be strictly below total and have two decimal places', async () => {
  const { service, draft } = fixture();
  await assert.rejects(() => service.preview({ ...draft, fullyPaid: false, paidAmount: '5' }));
  await assert.rejects(() => service.preview({ ...draft, fullyPaid: false, paidAmount: '4.9999' }));
});

test('free or overflowing selling totals fail before database insertion', async () => {
  const free = fixture('200', '0');
  await assert.rejects(() => free.service.preview(free.draft));
  const large = fixture('10000000000000');
  large.draft.lines[0]!.quantity = 100;
  await assert.rejects(() => large.service.preview(large.draft));
});

test('external card sale uses entered unit cost and selling price in quote and pricing token', async () => {
  const state = fixture('4', '5');
  state.row.fulfillmentKind = 'Cards';
  state.row.purchaseAsset = 'USD';
  const input = orderDraftV2Schema.parse({
    ...state.draft,
    lines: [
      {
        source: 'External',
        productId: state.row.productId,
        quantity: 3,
        nativeUnitCost: '4',
        sellUnitUsd: '7.5',
      },
    ],
  });
  const quote = await state.service.preview(input);
  assert.equal(quote.totalSellPrice, '22.50');
  assert.equal(quote.costUsdSnapshot, '12.0000');
  assert.equal(quote.estimatedMarginUsd, '10.5000');
  assert.equal(quote.lines[0]!.sellUnitUsd, '7.5000');
  const changed = orderDraftV2Schema.parse({
    ...input,
    lines: [{ ...input.lines[0], sellUnitUsd: '8' }],
  });
  assert.notEqual((await state.service.preview(changed)).pricingToken, quote.pricingToken);
});

test('external EGP sale converts the entered USD selling price using configured FX', async () => {
  const state = fixture('4', '5');
  state.row.fulfillmentKind = 'Cards';
  state.row.purchaseAsset = 'USD';
  const input = orderDraftV2Schema.parse({
    ...state.draft,
    saleCurrency: 'EGP',
    lines: [
      {
        source: 'External',
        productId: state.row.productId,
        quantity: 2,
        nativeUnitCost: '4',
        sellUnitUsd: '7.5',
      },
    ],
  });
  const quote = await state.service.preview(input);
  assert.equal(quote.totalSellPrice, '798.00');
  assert.equal(quote.paidAmount, '798.00');
  assert.equal(quote.costUsdSnapshot, '8.0000');
  assert.equal(quote.estimatedMarginUsd, '7.0000');
});

test('an external sale can use an entered selling price without a catalog selling price', async () => {
  const state = fixture('4', '0');
  state.row.fulfillmentKind = 'Cards';
  state.row.purchaseAsset = 'USD';
  const input = orderDraftV2Schema.parse({
    ...state.draft,
    lines: [
      {
        source: 'External',
        productId: state.row.productId,
        quantity: 1,
        nativeUnitCost: '4',
        sellUnitUsd: '6',
      },
    ],
  });
  assert.equal((await state.service.preview(input)).totalSellPrice, '6.00');
});

test('only External lines may override selling price and the price must fit positive money precision', () => {
  const productId = '00000000-0000-4000-8000-000000000001';
  for (const source of ['TopUp', 'Stock'])
    assert.equal(
      orderLineDraftSchema.safeParse({
        source,
        productId,
        quantity: 1,
        ...(source === 'Stock' ? { strategy: 'fifo' } : {}),
        sellUnitUsd: '7',
      }).success,
      false,
    );
  for (const sellUnitUsd of ['0', '-1', '1e4', '1.00001', '100000000000000'])
    assert.equal(
      orderLineDraftSchema.safeParse({
        source: 'External',
        productId,
        quantity: 1,
        nativeUnitCost: '4',
        sellUnitUsd,
      }).success,
      false,
    );
});

test('order detail includes saved external card codes for display', async () => {
  const db = {
    one: async (sql: string) => {
      if (sql.includes('FROM orders WHERE id'))
        return {
          id: 'order',
          number: 1,
          date: new Date('2026-10-26'),
          contactId: null,
          customerName: null,
          saleCurrency: 'USD',
          accountingVersion: 2,
          sellingRateSnapshot: null,
          usdListTotal: '8',
          costUsdSnapshot: '4',
          totalSellPrice: '8',
          paidAmount: '8',
          refundedAmount: '0',
          status: 'Completed',
          notes: null,
        };
      if (sql.includes('COUNT(*)')) return { total: 0 };
      return { amount: '0' };
    },
    query: async (sql: string) => {
      if (sql.includes('FROM order_lines l'))
        return [
          {
            id: 'line',
            productId: 'product',
            source: 'External',
            quantity: 1,
            returnedQuantity: 0,
            externalCodesCipher: 'encrypted',
            externalCodesIv: 'iv',
            gameNameEn: 'Game',
            subcategoryNameEn: 'Cards',
            productNameEn: 'Gift card',
          },
        ];
      return [];
    },
  } as unknown as Database;
  const cipher = { decrypt: () => '["SECRET-123"]' } as unknown as PinCipher;
  const detail = await new OrdersService(db, cipher, {} as WalletService).detail('order', {
    page: 1,
    pageSize: 10,
  });
  assert.deepEqual(detail.lines[0]?.externalCodes, ['SECRET-123']);
});

test('order history endpoint validates and forwards its selected fulfillment kind', async () => {
  const app = Fastify();
  const requested: { kind?: string; range?: { from: Date; to: Date } }[] = [];
  app.decorate('ctx', {
    orders: {
      list: async (kind?: string, range?: { from: Date; to: Date }) => {
        requested.push({ ...(kind ? { kind } : {}), ...(range ? { range } : {}) });
        return [];
      },
    },
  });
  await registerOrderRoutes(app);
  try {
    for (const kind of ['Cards', 'TopUp'])
      assert.equal((await app.inject(`/orders?kind=${kind}`)).statusCode, 200);
    assert.equal((await app.inject('/orders?kind=Other')).statusCode, 400);
    assert.deepEqual(requested, [{ kind: 'Cards' }, { kind: 'TopUp' }]);
    assert.equal((await app.inject('/orders')).statusCode, 200);
    assert.deepEqual(requested[2], {});
    const from = '2026-10-26T00:00:00.000Z';
    const to = '2026-10-27T00:00:00.000Z';
    assert.equal((await app.inject(`/orders?kind=Cards&from=${from}&to=${to}`)).statusCode, 200);
    assert.equal(requested[3]?.kind, 'Cards');
    assert.equal(requested[3]?.range?.from.toISOString(), from);
    assert.equal(requested[3]?.range?.to.toISOString(), to);
    assert.equal((await app.inject(`/orders?kind=Cards&from=${from}`)).statusCode, 400);
    assert.equal((await app.inject(`/orders?kind=Cards&from=${to}&to=${from}`)).statusCode, 400);
  } finally {
    await app.close();
  }
});

test('a selected day returns every matching order without the old TOP 100 cap', async () => {
  let statement = '';
  let bound: Record<string, unknown> = {};
  const db = {
    query: async (sql: string, params: Record<string, unknown>) => {
      if (!sql.includes('WITH classified')) return [];
      statement = sql;
      bound = params;
      return Array.from({ length: 101 }, (_, index) => ({
        id: `order-${index}`,
        number: index + 1,
        date: new Date('2026-10-26T10:00:00.000Z'),
        customerName: null,
        saleCurrency: 'USD',
        accountingVersion: 2,
        totalSellPrice: '2.00',
        paidAmount: '2.00',
        refundedAmount: '0.00',
        status: 'Completed',
        fulfillmentKind: 'Cards',
      }));
    },
  } as unknown as Database;
  const from = new Date('2026-10-25T21:00:00.000Z');
  const to = new Date('2026-10-26T21:00:00.000Z');
  const result = await new OrdersService(db, {} as PinCipher, {} as WalletService).list('Cards', {
    from,
    to,
  });
  assert.equal(result.length, 101);
  assert.doesNotMatch(statement, /TOP\s+100/i);
  assert.match(statement, /date\s*>=\s*@from/i);
  assert.match(statement, /date\s*<\s*@to/i);
  assert.equal(bound.from, from);
  assert.equal(bound.to, to);
});

test('order history batches product summaries without decrypting codes', async () => {
  const statements: string[] = [];
  const db = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes('cancelled_order_codes')) return [];
      if (sql.includes('WITH classified'))
        return [
          {
            id: 'order-id',
            number: 12,
            date: new Date('2026-10-26T10:00:00Z'),
            customerName: 'Customer',
            saleCurrency: 'EGP',
            accountingVersion: 2,
            costUsdSnapshot: '4.0000',
            totalSellPrice: '300.00',
            paidAmount: '100.00',
            refundedAmount: '0.00',
            status: 'PartiallyPaid',
            fulfillmentKind: 'Cards',
          },
        ];
      return [
        {
          orderId: 'order-id',
          gameId: 'game-id',
          gameName: 'Game',
          subcategoryName: 'Cards',
          productName: '10 USD',
          source: 'Stock',
          quantity: 2,
          costUsd: '4.0000',
          sellTotal: '300.00',
          purchaseAsset: 'USD',
          nativeUnits: '4.0000',
          profitUsd: '2.0000',
          imageVersion: 3,
          imageUpdatedAt: '2026-10-26T08:00:00',
        },
      ];
    },
  } as unknown as Database;
  const rows = await new OrdersService(db, {} as PinCipher, {} as WalletService).list('Cards');
  assert.equal(rows[0]?.costUsdSnapshot, '4.0000');
  assert.deepEqual(rows[0]?.lineSummaries[0], {
    gameName: 'Game',
    subcategoryName: 'Cards',
    productName: '10 USD',
    source: 'Stock',
    quantity: 2,
    costUsd: '4.0000',
    sellTotal: '300.00',
    purchaseAsset: 'USD',
    nativeUnits: '4.0000',
    profitUsd: '-2.0000',
    expectedProfitUsd: '2.0000',
    realizedProfitUsd: '-2.0000',
    gameImageUrl: '/api/catalog/games/game-id/image?v=3-20261026080000',
  });
  assert.equal(rows[0]?.hasInAirCodes, false);
  assert.equal(statements.length, 3);
  assert.doesNotMatch(statements[1]!, /code_cipher|code_iv|pin_encrypted/i);
  assert.doesNotMatch(statements[2]!, /code_cipher|code_iv|pin_encrypted/i);
});

test('Task 7: contract rejects a mixed catalog + Others draft with the plan message', () => {
  const { draft, row } = fixture();
  const mixed = {
    ...draft,
    lines: [
      { source: 'TopUp', productId: row.productId, quantity: 1 },
      {
        source: 'OneOff',
        fulfillmentKind: 'TopUp',
        name: 'Custom pack',
        purchaseAsset: 'USD',
        quantity: 1,
        nativeUnitCost: '3',
        sellUnit: '5',
        sellCurrency: 'USD',
      },
    ],
  };
  const parsed = orderDraftV2Schema.safeParse(mixed);
  assert.equal(parsed.success, false);
  if (!parsed.success) {
    assert.ok(
      parsed.error.issues.some(
        (issue) =>
          issue.message === 'Catalog products and Others products cannot be mixed in one order',
      ),
    );
  }
});

test('Task 7: service quote rejects a mixed draft before any pricing', async () => {
  const { service, draft, row } = fixture();
  const mixed = {
    ...draft,
    lines: [
      { source: 'TopUp', productId: row.productId, quantity: 1 },
      {
        source: 'OneOff',
        fulfillmentKind: 'Cards',
        name: 'Custom card',
        purchaseAsset: 'USD',
        quantity: 1,
        nativeUnitCost: '3',
        sellUnit: '5',
        sellCurrency: 'USD',
        codes: ['CODE-1'],
      },
    ],
  } as unknown as OrderDraftV2;
  await assert.rejects(() => service.preview(mixed), /cannot be mixed in one order/);
});

test('Task 7: one-off Cards quote prices from typed values with no catalog product', async () => {
  const { service, draft } = fixture();
  const oneOff = {
    ...draft,
    lines: [
      {
        source: 'OneOff',
        fulfillmentKind: 'Cards',
        name: 'Rare skin pack',
        purchaseAsset: 'USD',
        quantity: 2,
        nativeUnitCost: '3',
        sellUnit: '5',
        sellCurrency: 'USD',
        codes: ['CODE-1', 'CODE-2'],
      },
    ],
  } as unknown as OrderDraftV2;
  const quote = await service.preview(oneOff);
  assert.equal(quote.totalSellPrice, '10.00');
  assert.equal(quote.lines[0]?.productId, null);
  assert.equal(quote.lines[0]?.name, 'Rare skin pack');
  assert.equal(quote.lines[0]?.oneOff, true);
  assert.equal(quote.lines[0]?.source, 'External');
  assert.equal(quote.lines[0]?.lineCostUsd, '6.0000');
  assert.equal(quote.lines[0]?.sellUnitUsd, '5.0000');
});

test('Task 7: contract enforces one-off asset and codes rules', () => {
  const { draft } = fixture();
  const cardsCny = {
    ...draft,
    lines: [
      {
        source: 'OneOff',
        fulfillmentKind: 'Cards',
        name: 'Custom card',
        purchaseAsset: 'CNY',
        quantity: 1,
        nativeUnitCost: '3',
        sellUnit: '5',
        sellCurrency: 'USD',
      },
    ],
  };
  assert.equal(orderDraftV2Schema.safeParse(cardsCny).success, false);
  const badCodes = {
    ...draft,
    lines: [
      {
        source: 'OneOff',
        fulfillmentKind: 'Cards',
        name: 'Custom card',
        purchaseAsset: 'USD',
        quantity: 2,
        nativeUnitCost: '3',
        sellUnit: '5',
        sellCurrency: 'USD',
        codes: ['ONLY-ONE'],
      },
    ],
  };
  assert.equal(orderDraftV2Schema.safeParse(badCodes).success, false);
  const topUpOverride = {
    ...draft,
    totalSellPriceOverride: '9.99',
    lines: [
      {
        source: 'OneOff',
        fulfillmentKind: 'TopUp',
        name: 'Custom top-up',
        purchaseAsset: 'CNY',
        quantity: 1,
        nativeUnitCost: '20',
        sellUnit: '5',
        sellCurrency: 'USD',
      },
    ],
  };
  assert.equal(orderDraftV2Schema.safeParse(topUpOverride).success, true);
});
