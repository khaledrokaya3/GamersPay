import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Database, Sql, SqlValue } from '../src/db/database.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import type { OpeningInput } from '../src/shared/commerce.js';

const actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };
const opening: OpeningInput = {
  operationId: 'opening',
  nativeWallets: [
    { asset: 'HUAWEI', units: '0', usdPerUnit: null },
    { asset: 'CNY', units: '0', usdPerUnit: null },
  ],
  egpLots: [{ amount: '1.0001', incomeEligible: true }],
};

function fakeDatabase(
  options: {
    initialized?: boolean;
    rows?: Record<string, unknown>[];
    receipts?: Record<string, unknown>[];
    allocations?: Record<string, unknown>[];
    spends?: Record<string, unknown>[];
    balance?: string;
    lots?: Record<string, unknown>[];
    invested?: boolean;
  } = {},
) {
  const writes: { sql: string; params: Record<string, SqlValue> }[] = [];
  const tx = {
    one: async (sql: string) => {
      if (sql.includes('financial_operations')) return null;
      if (sql.includes('bookkeeping_state'))
        return {
          initializedAt: options.initialized ? new Date('2026-10-01') : null,
          cutoverAt: new Date('2026-10-01'),
        };
      if (sql.includes('wallets'))
        return { balance: options.balance ?? '0.0000', usdPerUnit: '0.030000000000', version: 1 };
      if (sql.includes('exchange_settings')) return { egpPerUsd: '50.000000000000', version: 1 };
      if (sql.includes('categories')) return { id: 'category' };
      if (sql.includes('investment_egp_reservations')) return { count: options.invested ? 1 : 0 };
      if (sql.includes('COUNT(*)')) return { count: options.rows?.length ?? 0 };
      throw new Error(`Unexpected scalar query: ${sql}`);
    },
    query: async (sql: string, params: Record<string, SqlValue> = {}) => {
      if (sql.includes('OFFSET')) return options.rows ?? [];
      if (sql.includes("kind IN (N'Spend',N'OrderCostAdjustment')")) return options.spends ?? [];
      if (sql.includes("kind=N'OrderRefund'")) return [];
      if (sql.includes("kind = 'SaleReceipt'")) return options.receipts ?? [];
      if (sql.includes('FROM dbo.wallet_entries e')) return options.lots ?? [];
      if (sql.includes('FROM dbo.egp_allocations'))
        return (options.allocations ?? []).filter(
          (row) => !row.receiptId || row.receiptId === params.receiptId,
        );
      if (sql.includes('SELECT asset'))
        return [{ asset: 'CNY' }, { asset: 'EGP' }, { asset: 'HUAWEI' }];
      throw new Error(`Unexpected list query: ${sql}`);
    },
    exec: async (sql: string, params: Record<string, SqlValue> = {}) => {
      writes.push({ sql, params });
      return 1;
    },
  } as unknown as Sql;
  return {
    db: {
      ...tx,
      transaction: async (run: (sql: Sql) => Promise<unknown>) => run(tx),
    } as unknown as Database,
    tx,
    writes,
  };
}

test('non-conversion wallet history omits optional USD conversion amounts', async () => {
  const { db } = fakeDatabase({
    rows: [
      {
        id: 'entry',
        operationId: 'operation',
        effectKey: 'receipt',
        asset: 'EGP',
        units: '1.0001',
        kind: 'SaleReceipt',
        orderId: 'order',
        orderLineId: null,
        paymentId: 'payment',
        allocationId: null,
        reversalOf: null,
        incomeEligible: true,
        createdAt: '2026-10-26T00:00:00Z',
        rateSnapshot: null,
        originalUsdAmount: null,
        correctedUsdAmount: null,
        effectiveUsdAmount: null,
      },
    ],
  });
  const result = await new WalletService(db).entries('EGP', 1, 20);
  assert.equal(result.rows[0]?.units, '1.0001');
  assert.equal(Object.hasOwn(result.rows[0]!, 'originalUsdAmount'), false);
});

test('wallet sign filter applies before count and pagination for every asset', async () => {
  const calls: { sql: string; params: Record<string, SqlValue> }[] = [];
  const db = {
    one: async (sql: string, params: Record<string, SqlValue>) => {
      calls.push({ sql, params });
      return { count: 23 };
    },
    query: async (sql: string, params: Record<string, SqlValue>) => {
      calls.push({ sql, params });
      return [];
    },
  } as unknown as Database;
  const service = new WalletService(db);
  const incoming = await service.entries('HUAWEI', 2, 10, 'positive');
  assert.equal(incoming.total, 23);
  assert.match(calls[0]!.sql, /units\s*>\s*0/i);
  assert.match(calls[1]!.sql, /units\s*>\s*0/i);
  assert.equal(calls[1]!.params.offset, 10);
  calls.length = 0;
  await service.entries('EGP', 1, 20, 'negative');
  assert.match(calls[0]!.sql, /units\s*<\s*0/i);
  assert.match(calls[1]!.sql, /units\s*<\s*0/i);
  calls.length = 0;
  await service.entries('CNY', 1, 20);
  assert.doesNotMatch(calls[0]!.sql, /units\s*[<>]\s*0/i);
});

test('EGP opening wallet exactly matches four-decimal ledger lots without purchase expense', async () => {
  const { db, writes } = fakeDatabase();
  await new WalletService(db).initializeOpening(opening, actor);
  assert.equal(writes.find((write) => 'totalEgp' in write.params)?.params.totalEgp, '1.0001');
  assert.equal(
    writes.some((write) => write.sql.includes('INSERT INTO dbo.transactions')),
    false,
  );
});

test('opening rejects duplicate native assets before any write', async () => {
  const { db, writes } = fakeDatabase();
  await assert.rejects(
    () =>
      new WalletService(db).initializeOpening(
        { ...opening, nativeWallets: [opening.nativeWallets[0]!, opening.nativeWallets[0]!] },
        actor,
      ),
    { errorCode: 'VALIDATION_ERROR' },
  );
  assert.equal(writes.length, 0);
});

test('purchase rejects a computed rate that cannot fit decimal(28,12)', async () => {
  const { db, writes } = fakeDatabase({ initialized: true });
  await assert.rejects(
    () =>
      new WalletService(db).purchase(
        {
          operationId: 'large-rate',
          asset: 'CNY',
          unitsReceived: '0.0001',
          usdPaid: '99999999999999',
          date: '2026-10-20T00:00:00Z',
        },
        actor,
      ),
    { errorCode: 'VALIDATION_ERROR' },
  );
  assert.equal(writes.length, 0);
});

test('purchase returns validation error when its USD rate would round to zero', async () => {
  const { db, writes } = fakeDatabase({ initialized: true });
  await assert.rejects(
    () =>
      new WalletService(db).purchase(
        {
          operationId: 'tiny-rate',
          asset: 'CNY',
          unitsReceived: '99999999999999',
          usdPaid: '0.0001',
          date: '2026-10-20T00:00:00Z',
        },
        actor,
      ),
    { errorCode: 'VALIDATION_ERROR' },
  );
  assert.equal(writes.length, 0);
});

test('conversion cannot mint USD when the EGP debit rounds to zero', async () => {
  const { db, writes } = fakeDatabase({ initialized: true });
  await assert.rejects(
    () =>
      new WalletService(db).convert(
        {
          operationId: 'zero-debit',
          usdReceived: '0.0001',
          egpPerUsd: '0.0001',
          date: '2026-10-20T00:00:00Z',
        },
        actor,
      ),
    { errorCode: 'VALIDATION_ERROR' },
  );
  assert.equal(writes.length, 0);
});

test('EGP conversion calculates USD, saves its rate and counts all converted USD as profit', async () => {
  const { db, writes } = fakeDatabase({
    initialized: true,
    balance: '10640.0000',
    lots: [
      { id: 'opening-capital', units: '10640.0000', incomeEligible: false, allocatedEgp: '0' },
    ],
  });
  await new WalletService(db).convert(
    {
      operationId: 'convert-egp',
      egpSpent: '10640.00',
      egpPerUsd: '53.20',
      date: '2026-10-20T00:00:00Z',
    },
    actor,
  );
  const savedRate = writes.find((write) => write.sql.includes('UPDATE dbo.exchange_settings'));
  assert.equal(savedRate?.params.rate, '53.20');
  const usdIncome = writes.find(
    (write) =>
      write.sql.includes('INSERT INTO dbo.transactions') && write.params.currency === 'USD',
  );
  assert.equal(usdIncome?.params.amount, '200.0000');
  assert.equal(usdIncome?.params.profitEligible, false);
  assert.equal(
    writes.find((write) => write.params.effectKey === 'conversion_debit_entry')?.params.units,
    '-10640.0000',
  );
});

test('EGP conversion rejects an amount that rounds to zero USD before any write', async () => {
  const { db, writes } = fakeDatabase({ initialized: true, balance: '1' });
  await assert.rejects(
    () =>
      new WalletService(db).convert(
        {
          operationId: 'tiny-egp',
          egpSpent: '0.0001',
          egpPerUsd: '100',
          date: '2026-10-20T00:00:00Z',
        },
        actor,
      ),
    { errorCode: 'VALIDATION_ERROR' },
  );
  assert.equal(writes.length, 0);
});

test('conversion at the saved rate leaves the rate version unchanged', async () => {
  const { db, writes } = fakeDatabase({
    initialized: true,
    balance: '100',
    lots: [{ id: 'opening', units: '100', incomeEligible: true, allocatedEgp: '0' }],
  });
  await new WalletService(db).convert(
    { operationId: 'same-rate', egpSpent: '100', egpPerUsd: '50', date: '2026-10-20T00:00:00Z' },
    actor,
  );
  assert.equal(
    writes.some((write) => write.sql.includes('UPDATE dbo.exchange_settings')),
    false,
  );
});

test('zero USD allocation correction restores EGP without an invalid zero cash transaction', async () => {
  const { db, tx, writes } = fakeDatabase({
    receipts: [{ id: 'receipt', units: '1', incomeEligible: true }],
    allocations: [
      { id: 'allocation', debitEntryId: 'conversion', egpAmount: '1.0000', usdAmount: '0.0000' },
    ],
  });
  await new WalletService(db).reverseOrderMovements(tx, 'order', 'cancel', new Date('2026-10-26'));
  const cash = writes.filter((write) => write.sql.includes('INSERT INTO dbo.transactions'));
  assert.equal(cash.filter((write) => write.params.currency === 'USD').length, 0);
  assert.equal(cash.find((write) => write.params.currency === 'EGP')?.params.amount, '1.0000');
});

test('cancellation corrects only its own receipt shares and restores native units at the current rate', async () => {
  const { db, tx, writes } = fakeDatabase({
    balance: '4800.0000',
    spends: [{ id: 'spend', asset: 'HUAWEI', units: '-200' }],
    receipts: [
      { id: 'receipt-a1', units: '5000', incomeEligible: true },
      { id: 'receipt-a2', units: '1000', incomeEligible: true },
    ],
    allocations: [
      {
        id: 'allocation-a1',
        receiptId: 'receipt-a1',
        debitEntryId: 'conversion-1',
        egpAmount: '2000.0000',
        usdAmount: '40.0000',
      },
      {
        id: 'allocation-a2',
        receiptId: 'receipt-a1',
        debitEntryId: 'conversion-2',
        egpAmount: '1000.0000',
        usdAmount: '25.0000',
      },
      {
        id: 'allocation-a3',
        receiptId: 'receipt-a2',
        debitEntryId: 'conversion-2',
        egpAmount: '1000.0000',
        usdAmount: '20.0000',
      },
      {
        id: 'allocation-b',
        receiptId: 'receipt-b',
        debitEntryId: 'conversion-2',
        egpAmount: '1000.0000',
        usdAmount: '20.0000',
      },
    ],
  });
  await new WalletService(db).reverseOrderMovements(
    tx,
    'order-a',
    'cancel-a',
    new Date('2026-10-26'),
  );
  const cash = writes.filter((write) => write.sql.includes('INSERT INTO dbo.transactions'));
  assert.deepEqual(
    cash.filter((write) => write.params.currency === 'USD').map((write) => write.params.amount),
    ['40.0000', '25.0000', '20.0000'],
  );
  assert.equal(
    cash.some((write) => write.params.sourceId === 'allocation-b'),
    false,
  );
  assert.equal(
    writes.find((write) => write.params.asset === 'HUAWEI' && 'balance' in write.params)?.params
      .balance,
    '5000.0000',
  );
  assert.equal(
    writes.find((write) => write.params.reversalOf === 'spend')?.params.rate,
    '0.030000000000',
  );
  assert.deepEqual(
    writes
      .filter((write) => 'receiptUnits' in write.params)
      .map((write) => write.params.receiptUnits),
    ['5000.0000', '1000.0000'],
  );
});

test('a receipt still funding an investment cannot be cancelled or converted back into free cash', async () => {
  const { db, tx, writes } = fakeDatabase({
    receipts: [{ id: 'invested-receipt', units: '100.0000', incomeEligible: true }],
    invested: true,
  });
  await assert.rejects(
    new WalletService(db).reverseOrderMovements(tx, 'order', 'cancel', new Date()),
    /investment/,
  );
  assert.equal(
    writes.some((write) => 'receiptUnits' in write.params),
    false,
  );
});

test('cancellation keeps native units spent on external cards returned to stock', async () => {
  const { db, tx, writes } = fakeDatabase({
    spends: [
      { id: 'external-spend', asset: 'CNY', units: '-10', orderLineId: 'external-line' },
      { id: 'topup-spend', asset: 'CNY', units: '-5', orderLineId: 'topup-line' },
    ],
  });
  await new WalletService(db).reverseOrderMovements(
    tx,
    'order',
    'cancel',
    new Date('2026-10-26'),
    new Set(['external-line']),
  );
  assert.equal(
    writes.some((write) => write.params.reversalOf === 'external-spend'),
    false,
  );
  assert.equal(
    writes.some((write) => write.params.reversalOf === 'topup-spend'),
    true,
  );
});
