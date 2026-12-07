import assert from 'node:assert/strict';
import test from 'node:test';
import { orderEditInputSchema } from '../src/shared/order-edit';
import { createApp } from '../src/create-app';
import type { AppContext } from '../src/context';
import { OrdersService } from '../src/modules/orders/orders.service';
import type { Database, Sql } from '../src/db/database';
import { createTestPinCipher } from './helpers/fixtures';
import { WalletService } from '../src/modules/wallets/wallet.service';

const base = () => ({
  id: 'order',
  number: 1,
  status: 'Completed',
  accountingVersion: 2,
  totalSellPrice: '100',
  paidAmount: '100',
  costUsdSnapshot: '4',
  saleCurrency: 'USD',
  sellingRateSnapshot: null,
  usdListTotal: '100',
  customerName: 'Alice',
  contactId: null,
  lines: [
    {
      id: 'line',
      source: 'TopUp',
      quantity: 1,
      purchaseAssetSnapshot: 'HUAWEI',
      nativeUnitsTotal: '200',
      usdPerUnitSnapshot: '0.02',
      lineCostUsdSnapshot: '4',
      sellTotalSnapshot: '100',
    },
  ],
  payments: [],
  debt: null,
});
async function calculate(state: unknown, input: object) {
  const module = await import('../src/modules/orders/order-adjustments').catch(() => ({}));
  assert.ok('calculateOrderEdit' in module, 'order editing calculation must exist');
  return (module.calculateOrderEdit as (state: unknown, input: object) => Record<string, unknown>)(
    state,
    {
      totalSellPrice: '100',
      lineCosts: [],
      paidDifference: false,
      refundConfirmed: false,
      customerName: 'Alice',
      ...input,
    },
  );
}
for (const [name, paid, status, total, checked, refund, expectedPaid, debt] of [
  ['paid increase collected', '100', 'Completed', '120', true, false, '120.00', '0.00'],
  ['paid increase becomes debt', '100', 'Completed', '120', false, false, '100.00', '20.00'],
  ['partial increase', '40', 'PartiallyPaid', '120', false, false, '40.00', '80.00'],
  ['partial decrease', '40', 'PartiallyPaid', '60', false, false, '40.00', '20.00'],
  ['partial settled by discount', '40', 'PartiallyPaid', '40', false, false, '40.00', '0.00'],
  ['partial overpayment refunded', '40', 'PartiallyPaid', '30', false, true, '30.00', '0.00'],
  ['full overpayment refunded', '100', 'Completed', '80', false, true, '80.00', '0.00'],
  ['zero invoice refunded', '100', 'Completed', '0', false, true, '0.00', '0.00'],
] as const) {
  test(`order edit: ${name}`, async () => {
    const result = await calculate(
      { ...base(), paidAmount: paid, status },
      {
        totalSellPrice: total,
        paidDifference: checked,
        refundConfirmed: refund,
      },
    );
    assert.equal(result.paidAmount, expectedPaid);
    assert.equal(result.remaining, debt);
  });
}
test('order edit rejects unpaid collection, missing refund confirmation and anonymous debt', async () => {
  await assert.rejects(
    calculate({ ...base(), status: 'PartiallyPaid', paidAmount: '40' }, { paidDifference: true }),
    /paid|payment/i,
  );
  await assert.rejects(calculate(base(), { totalSellPrice: '80' }), /refund/i);
  await assert.rejects(
    calculate({ ...base(), customerName: null }, { totalSellPrice: '120', customerName: '' }),
    /customer/i,
  );
});
test('order edit cost uses original native rate and rejects card costs/fractional points', async () => {
  const result = await calculate(base(), { lineCosts: [{ lineId: 'line', nativeTotal: '250' }] });
  assert.equal(result.costUsdSnapshot, '5.0000');
  const reduced = await calculate(base(), { lineCosts: [{ lineId: 'line', nativeTotal: '150' }] });
  assert.equal(reduced.costUsdSnapshot, '3.0000');
  await assert.rejects(
    calculate(base(), { lineCosts: [{ lineId: 'line', nativeTotal: '1.1' }] }),
    /point|whole/i,
  );
  const stock = base();
  stock.lines[0]!.source = 'Stock';
  await assert.rejects(
    calculate(stock, { lineCosts: [{ lineId: 'line', nativeTotal: '100' }] }),
    /card|top.up/i,
  );
});

test('order edit rejects invalid precision, ranges, duplicate lines and unsupported statuses', async () => {
  for (const value of ['-1', '1.001', 'NaN', 'Infinity', '100000000000000'])
    await assert.rejects(calculate(base(), { totalSellPrice: value }));
  for (const status of ['Cancelled', 'Returned', 'PartiallyReturned'])
    await assert.rejects(calculate({ ...base(), status }, {}));
  await assert.rejects(calculate({ ...base(), accountingVersion: 1 }, {}));
  await assert.rejects(
    calculate({ ...base(), debt: { id: 'debt', status: 'WrittenOff', principal: '10' } }, {}),
  );
  await assert.rejects(
    calculate(base(), {
      lineCosts: [
        { lineId: 'line', nativeTotal: '2' },
        { lineId: 'LINE', nativeTotal: '3' },
      ],
    }),
  );
  const body = {
    operationId: 'x',
    expectedStateToken: 'a'.repeat(64),
    date: new Date().toISOString(),
    totalSellPrice: '0',
    lineCosts: [],
    paidDifference: false,
    refundConfirmed: true,
  };
  assert.ok(orderEditInputSchema.safeParse(body).success);
  assert.equal(orderEditInputSchema.safeParse({ ...body, saleCurrency: 'EGP' }).success, false);
  assert.equal(orderEditInputSchema.safeParse({ ...body, totalSellPrice: '1.001' }).success, false);
});

test('order edit preview and write retain browser CSRF and session protection', async () => {
  let calls = 0;
  const ctx = {
    env: {
      config: {
        trustProxy: false,
        isProduction: false,
        cookieSecure: false,
        frontendOrigin: 'http://localhost:5173',
      },
    },
    orders: {
      edit: async () => {
        calls++;
      },
      previewEdit: async () => {
        calls++;
      },
      editing: async () => {
        calls++;
      },
    },
  } as unknown as AppContext;
  const app = await createApp(ctx);
  try {
    for (const suffix of ['edit', 'edit-preview']) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/orders/00000000-0000-4000-8000-000000000001/${suffix}`,
        payload: {},
      });
      assert.equal(response.statusCode, 403);
    }
    const state = await app.inject({
      method: 'GET',
      url: '/api/orders/00000000-0000-4000-8000-000000000001/edit-state',
    });
    assert.equal(state.statusCode, 401);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

test('order corrections use Cairo today, while expired and future command dates are rejected', async () => {
  const module = await import('../src/modules/orders/order-adjustments');
  assert.ok('orderAdjustmentDate' in module, 'adjustment date must enforce Cairo today');
  const date = module.orderAdjustmentDate as (input: string, cutover: Date, now: Date) => Date;
  const now = new Date('2026-07-15T00:30:00Z'),
    cutover = new Date('2026-01-01');
  assert.equal(
    date('2026-07-14T23:59:59Z', cutover, now).toISOString(),
    '2026-07-14T23:59:59.000Z',
  );
  assert.throws(() => date('2026-07-14T12:00:00Z', cutover, now));
  assert.throws(() => date('2026-07-16T00:30:00Z', cutover, now));
});

test('edited USD order list margin uses invoice cents rather than unrounded list prices', async () => {
  const db = {
    query: async <T>(statement: string) =>
      statement.includes('WITH classified')
        ? ([
            {
              id: 'order',
              number: 1,
              date: new Date(),
              saleCurrency: 'USD',
              accountingVersion: 2,
              totalSellPrice: '5.56',
              paidAmount: '5.56',
              usdListTotal: '5.5555',
              costUsdSnapshot: '3',
              refundedAmount: '0',
              status: 'Completed',
            },
          ] as T[])
        : [],
  } as Sql as Database;
  const service = new OrdersService(db, createTestPinCipher(), new WalletService(db));
  assert.equal((await service.list())[0]?.tradingProfitUsd, '2.5600');
});

test('independently priced EGP cards retain their original USD price relationship across zero edits', async () => {
  const state = {
    ...base(),
    saleCurrency: 'EGP',
    totalSellPrice: '440',
    paidAmount: '440',
    usdListTotal: '8',
    sellingRateSnapshot: null,
    pricingBasisTotal: '440',
    pricingBasisUsd: '8',
  };
  assert.equal(
    (await calculate(state, { totalSellPrice: '220', refundConfirmed: true })).usdListTotal,
    '4.0000',
  );
  assert.equal(
    (
      await calculate(
        { ...state, totalSellPrice: '0', paidAmount: '0', usdListTotal: '0' },
        { totalSellPrice: '220', paidDifference: true },
      )
    ).usdListTotal,
    '4.0000',
  );
});

const oneOffState = () => ({
  id: 'order',
  number: 2,
  status: 'Completed',
  accountingVersion: 2,
  totalSellPrice: '50',
  paidAmount: '50',
  costUsdSnapshot: '30',
  saleCurrency: 'USD',
  sellingRateSnapshot: null,
  usdListTotal: '50',
  customerName: 'Alice',
  contactId: null,
  lines: [
    {
      id: 'line-1',
      productId: null,
      isOneOff: true,
      source: 'External',
      quantity: 5,
      returnedQuantity: 0,
      productName: 'Rare skin pack',
      purchaseAssetSnapshot: 'USD',
      nativeUnitsTotal: '30',
      nativeUnitCostSnapshot: '6',
      usdPerUnitSnapshot: '1',
      lineCostUsdSnapshot: '30',
      sellTotalSnapshot: '50',
      sellUnitUsdSnapshot: '10',
      sellTotalUsdSnapshot: '50',
      hasExternalCodes: true,
    },
  ],
  payments: [],
  debt: null,
});

test('Task 7: one-off edit computes name, quantity, sell and cost changes', async () => {
  const preview = await calculate(oneOffState(), {
    oneOffLines: [
      {
        lineId: 'line-1',
        name: 'Rare skin pack v2',
        quantity: 4,
        nativeUnitCost: '7',
        sellUnitUsd: '12',
        codes: ['A', 'B', 'C', 'D'],
      },
    ],
  });
  assert.equal(preview.changed, true);
  const changes = preview.oneOffChanges as {
    lineId: string;
    name: string | null;
    quantity: number;
    sellTotalUsd: string | null;
    codes: string[] | null;
  }[];
  assert.equal(changes[0]?.name, 'Rare skin pack v2');
  assert.equal(changes[0]?.quantity, 4);
  assert.equal(changes[0]?.sellTotalUsd, '48.0000');
  assert.deepEqual(changes[0]?.codes, ['A', 'B', 'C', 'D']);
  // External one-off cost edit rides the USD line-change machinery: 7 x 4 = 28 vs 30.
  assert.equal(preview.costUsdSnapshot, '28.0000');
});

test('Task 7: one-off edits are rejected against a catalog order', async () => {
  await assert.rejects(
    () => calculate(base(), { oneOffLines: [{ lineId: 'line', name: 'Nope' }] }),
    /Others line edits require an Others order/,
  );
});

test('Task 7: one-off quantity cannot drop below returned quantity or strand codes', async () => {
  const state = oneOffState();
  state.lines[0]!.returnedQuantity = 2;
  await assert.rejects(
    () => calculate(state, { oneOffLines: [{ lineId: 'line-1', quantity: 1, codes: ['A'] }] }),
    /returned quantity/,
  );
  await assert.rejects(
    () => calculate(oneOffState(), { oneOffLines: [{ lineId: 'line-1', quantity: 3 }] }),
    /replacement codes/,
  );
});

// M2 regression: a quantity-only Others edit must recost the line
// (line cost = new qty × buy price), flow into the order cost, and carry
// a cost-correction delta — in the preview calculation itself, so the
// save preview and the saved result agree.
const m2State = () => ({
  id: 'order',
  number: 3,
  status: 'Completed',
  accountingVersion: 2,
  totalSellPrice: '29',
  paidAmount: '29',
  costUsdSnapshot: '8',
  saleCurrency: 'USD',
  sellingRateSnapshot: null,
  usdListTotal: '29',
  customerName: 'Alice',
  contactId: null,
  lines: [
    {
      id: 'line-1',
      productId: null,
      isOneOff: true,
      source: 'External',
      quantity: 2,
      returnedQuantity: 0,
      productName: 'M2 line',
      purchaseAssetSnapshot: 'USD',
      nativeUnitsTotal: '6',
      nativeUnitCostSnapshot: '3',
      usdPerUnitSnapshot: '1',
      lineCostUsdSnapshot: '6',
      sellTotalSnapshot: '20',
      sellUnitUsdSnapshot: '10',
      sellTotalUsdSnapshot: '20',
      hasExternalCodes: false,
    },
    {
      id: 'line-2',
      productId: null,
      isOneOff: true,
      source: 'External',
      quantity: 1,
      returnedQuantity: 0,
      productName: 'Second line',
      purchaseAssetSnapshot: 'USD',
      nativeUnitsTotal: '2',
      nativeUnitCostSnapshot: '2',
      usdPerUnitSnapshot: '1',
      lineCostUsdSnapshot: '2',
      sellTotalSnapshot: '9',
      sellUnitUsdSnapshot: '9',
      sellTotalUsdSnapshot: '9',
      hasExternalCodes: false,
    },
  ],
  payments: [],
  debt: null,
});

test('Others edit: quantity increase recosts the line (M2)', async () => {
  const preview = await calculate(m2State(), {
    oneOffLines: [{ lineId: 'line-1', quantity: 3 }],
  });
  // Line cost 3 × 3 = 9; order cost 8 + 3 = 11 (profit 29 − 11 = 18).
  assert.equal(preview.costUsdSnapshot, '11.0000');
  const lineChanges = preview.lineChanges as {
    lineId: string;
    asset: string;
    nativeTotal: string;
    costUsd: string;
    costUsdDelta: string;
  }[];
  assert.equal(lineChanges.length, 1);
  assert.equal(lineChanges[0]?.lineId, 'line-1');
  assert.equal(lineChanges[0]?.costUsd, '9.0000');
  assert.equal(lineChanges[0]?.costUsdDelta, '3.0000');
});

test('Others edit: quantity decrease recosts the line downwards', async () => {
  const state = m2State();
  state.lines[0]!.quantity = 3;
  state.lines[0]!.nativeUnitsTotal = '9';
  state.lines[0]!.lineCostUsdSnapshot = '9';
  state.costUsdSnapshot = '11';
  const preview = await calculate(state, {
    oneOffLines: [{ lineId: 'line-1', quantity: 2 }],
  });
  assert.equal(preview.costUsdSnapshot, '8.0000');
  const lineChanges = preview.lineChanges as { costUsd: string; costUsdDelta: string }[];
  assert.equal(lineChanges.length, 1);
  assert.equal(lineChanges[0]?.costUsd, '6.0000');
  assert.equal(lineChanges[0]?.costUsdDelta, '-3.0000');
});

test('Others edit: no quantity change posts no cost correction', async () => {
  const preview = await calculate(m2State(), {
    oneOffLines: [{ lineId: 'line-1', name: 'M2 line renamed' }],
  });
  assert.equal(preview.costUsdSnapshot, '8.0000');
  assert.equal((preview.lineChanges as unknown[]).length, 0);
});

test('Others edit: TopUp quantity change recosts at the original rate', async () => {
  const state = m2State();
  const line = state.lines[0]!;
  line.source = 'TopUp';
  line.purchaseAssetSnapshot = 'CNY';
  line.nativeUnitsTotal = '20';
  line.nativeUnitCostSnapshot = '10';
  line.usdPerUnitSnapshot = '0.14';
  line.lineCostUsdSnapshot = '2.8000';
  state.costUsdSnapshot = '4.8000';
  const preview = await calculate(state, {
    oneOffLines: [{ lineId: 'line-1', quantity: 3 }],
  });
  const lineChanges = preview.lineChanges as {
    asset: string;
    nativeTotal: string;
    nativeDelta: string;
    costUsd: string;
    costUsdDelta: string;
  }[];
  assert.equal(lineChanges.length, 1);
  assert.equal(lineChanges[0]?.asset, 'CNY');
  assert.equal(lineChanges[0]?.nativeTotal, '30.0000');
  assert.equal(lineChanges[0]?.nativeDelta, '10.0000');
  assert.equal(lineChanges[0]?.costUsd, '4.2000');
  assert.equal(lineChanges[0]?.costUsdDelta, '1.4000');
  assert.equal(preview.costUsdSnapshot, '6.2000');
});
