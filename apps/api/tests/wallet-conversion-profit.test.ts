import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import Decimal from 'decimal.js';
import { allocateConversionLots } from '../src/shared/pricing';
import { EntryModeOracle } from './helpers/entry-mode-oracle';
import { WalletService } from '../src/modules/wallets/wallet.service';
import type { SqlValue } from '../src/db/database';

function createMockDb(options: {
  lots: {
    id: string;
    units: string;
    incomeEligible: boolean;
    allocatedEgp?: string;
    receivedAt?: string;
  }[];
  balance: string;
}) {
  const writes: { sql: string; params: Record<string, SqlValue> }[] = [];
  const queries: string[] = [];
  const db = {
    transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const tx = {
        one: async (sql: string) => {
          if (sql.includes('financial_operations')) return null;
          if (sql.includes('bookkeeping_state'))
            return { initializedAt: new Date('2026-10-01'), cutoverAt: new Date('2026-10-01') };
          if (sql.includes('wallets'))
            return { balance: options.balance, usdPerUnit: '0.020000000000', version: 1 };
          if (sql.includes('exchange_settings'))
            return { egpPerUsd: '50.000000000000', version: 1 };
          if (sql.includes('categories')) return { id: 'cat-exchange' };
          return null;
        },
        query: async (sql: string) => {
          if (sql.includes('FROM dbo.wallet_entries e')) {
            queries.push(sql);
            const direction = sql.includes('ORDER BY e.created_at DESC') ? -1 : 1;
            return [...options.lots]
              .sort((left, right) => {
                if (!left.receivedAt || !right.receivedAt) return 0;
                return direction * left.receivedAt.localeCompare(right.receivedAt);
              })
              .map((l) => ({
                id: l.id,
                units: l.units,
                incomeEligible: l.incomeEligible,
                allocatedEgp: l.allocatedEgp ?? '0.0000',
              }));
          }
          if (sql.includes('SELECT asset'))
            return [{ asset: 'CNY' }, { asset: 'EGP' }, { asset: 'HUAWEI' }];
          return [];
        },
        exec: async (sql: string, params: Record<string, SqlValue> = {}) => {
          writes.push({ sql, params });
          return 1;
        },
      };
      return fn(tx);
    },
  };
  return { db: db as unknown, writes, queries };
}

test('T3A (a): normal customer EGP receipt converted after go-live counts as cash profit exactly as today', async () => {
  const { db, writes } = createMockDb({
    balance: '5000.0000',
    lots: [{ id: 'cust-lot-1', units: '5000.0000', incomeEligible: true }],
  });

  const wallets = new WalletService(db as never);
  await wallets.convert(
    {
      operationId: randomUUID(),
      egpSpent: '5000.00',
      egpPerUsd: '50.00',
      date: new Date().toISOString(),
    },
    { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null },
  );

  // Assert cash transactions
  const usdTx = writes.filter(
    (w) => w.sql.includes('INSERT INTO dbo.transactions') && w.params.currency === 'USD',
  );

  // Exactly 1 entry posted for customer receipt conversion
  assert.equal(usdTx.length, 1);
  assert.equal(usdTx[0]?.params.amount, '100.0000');
  assert.equal(usdTx[0]?.params.profitEligible, true);
  assert.equal(usdTx[0]?.params.effectKey, 'fx_income');
});

test('EGP conversion consumes the newest sale receipt before older opening cash', async () => {
  const { db, writes, queries } = createMockDb({
    balance: '5100.0000',
    lots: [
      {
        id: 'opening-lot-oldest',
        units: '5000.0000',
        incomeEligible: false,
        receivedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'sale-lot-newest',
        units: '100.0000',
        incomeEligible: true,
        receivedAt: '2026-11-24T00:00:00.000Z',
      },
    ],
  });

  const wallets = new WalletService(db as never);
  await wallets.convert(
    {
      operationId: randomUUID(),
      egpSpent: '100.00',
      egpPerUsd: '50.00',
      date: new Date().toISOString(),
    },
    { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null },
  );

  const usdTx = writes.filter(
    (write) =>
      write.sql.includes('INSERT INTO dbo.transactions') && write.params.currency === 'USD',
  );
  assert.equal(usdTx.length, 1);
  assert.equal(usdTx[0]?.params.amount, '2.0000');
  assert.equal(usdTx[0]?.params.profitEligible, true);
  assert.match(queries.join('\n'), /ORDER BY e\.created_at DESC,e\.id DESC/);
});

test('T3A (b): conversion mixing opening lots and customer lots splits USD exactly to 4 decimals with no lost or gained cents', async () => {
  const { db, writes } = createMockDb({
    balance: '5000.0000',
    lots: [
      { id: 'opening-lot-1', units: '3000.0000', incomeEligible: false },
      { id: 'customer-receipt-1', units: '2000.0000', incomeEligible: true },
    ],
  });

  const wallets = new WalletService(db as never);
  await wallets.convert(
    {
      operationId: randomUUID(),
      egpSpent: '5000.00',
      egpPerUsd: '50.00',
      date: new Date().toISOString(),
    },
    { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null },
  );

  const usdTx = writes.filter(
    (w) => w.sql.includes('INSERT INTO dbo.transactions') && w.params.currency === 'USD',
  );

  // Exactly 2 entries posted: one profit-eligible (customer), one non-eligible (opening)
  assert.equal(usdTx.length, 2);

  const eligibleTx = usdTx.find((w) => w.params.profitEligible === true);
  const nonEligibleTx = usdTx.find((w) => w.params.profitEligible === false);

  assert.ok(eligibleTx, 'Eligible USD transaction exists');
  assert.ok(nonEligibleTx, 'Non-eligible USD transaction exists');

  assert.equal(eligibleTx.params.amount, '40.0000');
  assert.equal(eligibleTx.params.effectKey, 'fx_income');

  assert.equal(nonEligibleTx.params.amount, '60.0000');
  assert.equal(nonEligibleTx.params.effectKey, 'fx_income_non_eligible');

  // Exact conservation invariant
  const totalUsd = new Decimal(String(eligibleTx.params.amount))
    .plus(String(nonEligibleTx.params.amount))
    .toFixed(4);
  assert.equal(totalUsd, '100.0000');
});

test('T3A (c): oracle parity on randomized mixed lot conversions across 50 iterations', () => {
  for (let seed = 1; seed <= 50; seed++) {
    // Generate pseudo-random amounts
    const rateNum = 48.0 + ((seed * 17) % 5) + ((seed * 31) % 100) / 1000;
    const rateStr = rateNum.toFixed(6);

    const lot1Amt = (1000 + ((seed * 137) % 5000)).toFixed(4); // Opening (incomeEligible: false)
    const lot2Amt = (1000 + ((seed * 251) % 5000)).toFixed(4); // Customer (incomeEligible: true)
    const lot3Amt = (500 + ((seed * 389) % 3000)).toFixed(4); // Customer (incomeEligible: true)

    const totalAvailable = new Decimal(lot1Amt).plus(lot2Amt).plus(lot3Amt);
    // Convert 70% of available EGP
    const debitEgp = totalAvailable.mul(0.7).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
    const expectedTotalUsd = new Decimal(debitEgp)
      .div(rateStr)
      .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
      .toFixed(4);

    const lots = [
      { id: 'lot-opening', availableEgp: lot1Amt, incomeEligible: false },
      { id: 'lot-customer-1', availableEgp: lot2Amt, incomeEligible: true },
      { id: 'lot-customer-2', availableEgp: lot3Amt, incomeEligible: true },
    ];

    // Application allocation
    const appAllocations = allocateConversionLots(lots, debitEgp, expectedTotalUsd);
    let appEligible = new Decimal(0);
    let appNonEligible = new Decimal(0);
    for (const a of appAllocations) {
      if (a.incomeEligible) {
        appEligible = appEligible.plus(a.usdAmount);
      } else {
        appNonEligible = appNonEligible.plus(a.usdAmount);
      }
    }

    // Oracle simulation
    const oracleResult = EntryModeOracle.simulateConversion(
      [
        { lotId: 'lot-opening', amount: lot1Amt, rateSnapshot: rateStr, incomeEligible: false },
        { lotId: 'lot-customer-1', amount: lot2Amt, rateSnapshot: rateStr, incomeEligible: true },
        { lotId: 'lot-customer-2', amount: lot3Amt, rateSnapshot: rateStr, incomeEligible: true },
      ],
      debitEgp,
      rateStr,
    );

    // Parity assertions
    assert.equal(
      appEligible.toFixed(4),
      oracleResult.eligibleUsdProfit,
      `Iteration ${seed} eligible USD mismatch`,
    );
    assert.equal(
      appNonEligible.toFixed(4),
      oracleResult.nonEligibleUsd,
      `Iteration ${seed} non-eligible USD mismatch`,
    );
    assert.equal(
      appEligible.plus(appNonEligible).toFixed(4),
      oracleResult.totalUsdCredited,
      `Iteration ${seed} sum conservation mismatch`,
    );
  }
});
