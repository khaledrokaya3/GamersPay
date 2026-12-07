import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import Decimal from 'decimal.js';
import { EntryModeOracle } from './helpers/entry-mode-oracle.js';
import { allocateConversionLots } from '../src/shared/pricing.js';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const root = resolve(__dirname, '../../..');

async function executeSqlScript(sql: LocalDb, filePath: string) {
  const content = await readFile(filePath, 'utf8');
  for (const batch of content.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
    if (batch.trim()) await sql.exec(batch);
  }
}

// Linear Congruential Generator for deterministic pseudo-random numbers
class LcgPrng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  next(): number {
    this.state = (1664525 * this.state + 1013904223) >>> 0;
    return this.state / 0x100000000;
  }
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }
}

test('20,000+ randomized conversion stress suite: application allocateConversionLots vs oracle parity', () => {
  const MASTER_SEED = 20261102;
  const ITERATIONS = 20000;
  const prng = new LcgPrng(MASTER_SEED);

  const startTime = Date.now();
  let totalUsdProcessed = new Decimal(0);
  let totalEgpProcessed = new Decimal(0);
  let maxDiscrepancy = new Decimal(0);

  for (let iter = 1; iter <= ITERATIONS; iter++) {
    // 1. Generate 2 to 8 random lots with diverse rates and eligibility
    const numLots = prng.int(2, 8);
    const lots: {
      lotId: string;
      amount: string;
      rateSnapshot: string;
      incomeEligible: boolean;
    }[] = [];

    let totalAvailEgp = new Decimal(0);

    for (let l = 0; l < numLots; l++) {
      const lotEgp = new Decimal(prng.range(50, 50000)).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
      const lotRate = new Decimal(prng.range(30, 75)).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
      const incomeEligible = prng.next() > 0.5;

      lots.push({
        lotId: `lot-${iter}-${l}`,
        amount: lotEgp.toFixed(4),
        rateSnapshot: lotRate.toFixed(4),
        incomeEligible,
      });

      totalAvailEgp = totalAvailEgp.plus(lotEgp);
    }

    // 2. Generate conversion request within available EGP
    const egpSpentFraction = prng.range(0.1, 1.0);
    const egpSpent = totalAvailEgp.times(egpSpentFraction).toDecimalPlaces(4, Decimal.ROUND_DOWN);

    if (egpSpent.lte(0)) continue;

    const conversionRate = new Decimal(prng.range(35, 70))
      .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
      .toFixed(4);

    // 3. Application calculation
    const egpDebit = egpSpent.toFixed(4);
    const usdReceived = new Decimal(egpDebit)
      .div(conversionRate)
      .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
      .toFixed(4);
    if (new Decimal(usdReceived).lte(0)) continue;

    const availableLots = lots.map((l) => ({
      id: l.lotId,
      availableEgp: l.amount,
      incomeEligible: l.incomeEligible,
    }));
    const appAllocations = allocateConversionLots(availableLots, egpDebit, usdReceived);

    // 4. Oracle simulation
    const oracleResult = EntryModeOracle.simulateConversion(
      lots,
      egpSpent.toFixed(4),
      conversionRate,
    );

    // Verify 1:1 parity between application allocateConversionLots and EntryModeOracle
    assert.equal(
      appAllocations.length,
      oracleResult.allocations.length,
      `[Iter ${iter}] Allocation count mismatch`,
    );

    for (let k = 0; k < appAllocations.length; k++) {
      const appAlloc = appAllocations[k]!;
      const oraAlloc = oracleResult.allocations[k]!;

      assert.equal(appAlloc.receiptEntryId, oraAlloc.lotId, `[Iter ${iter}] Lot ID mismatch`);
      assert.equal(appAlloc.egpAmount, oraAlloc.egpDebited, `[Iter ${iter}] EGP debit mismatch`);
      assert.equal(appAlloc.usdAmount, oraAlloc.usdCredited, `[Iter ${iter}] USD credit mismatch`);
      assert.equal(
        appAlloc.incomeEligible,
        oraAlloc.incomeEligible,
        `[Iter ${iter}] Eligibility mismatch`,
      );

      const diff = new Decimal(appAlloc.usdAmount).minus(oraAlloc.usdCredited).abs();
      if (diff.gt(maxDiscrepancy)) {
        maxDiscrepancy = diff;
      }
    }

    const targetUsd = new Decimal(oracleResult.totalUsdCredited);
    const eligibleUsd = new Decimal(oracleResult.eligibleUsdProfit);
    const nonEligibleUsd = new Decimal(oracleResult.nonEligibleUsd);

    // Invariant A: Sum of lot USD allocations strictly equals total USD credited (zero lost/gained cents)
    const sumAllocUsd = appAllocations.reduce(
      (sum, a) => sum.plus(new Decimal(a.usdAmount)),
      new Decimal(0),
    );
    assert.equal(
      sumAllocUsd.toFixed(4),
      targetUsd.toFixed(4),
      `[Iter ${iter}] Remainder conservation violated: sum=${sumAllocUsd.toFixed(4)} vs target=${targetUsd.toFixed(4)}`,
    );

    // Invariant B: eligibleUsd + nonEligibleUsd strictly equals targetUsd
    assert.equal(
      eligibleUsd.plus(nonEligibleUsd).toFixed(4),
      targetUsd.toFixed(4),
      `[Iter ${iter}] Partition violated: eligible(${eligibleUsd}) + nonEligible(${nonEligibleUsd}) != target(${targetUsd})`,
    );

    // Invariant C: Eligible USD equals sum of eligible lots' allocated USD
    const appEligibleUsd = appAllocations
      .filter((a) => a.incomeEligible)
      .reduce((sum, a) => sum.plus(a.usdAmount), new Decimal(0));
    assert.equal(appEligibleUsd.toFixed(4), eligibleUsd.toFixed(4));

    totalUsdProcessed = totalUsdProcessed.plus(targetUsd);
    totalEgpProcessed = totalEgpProcessed.plus(new Decimal(oracleResult.totalEgpDebited));
  }

  const durationMs = Date.now() - startTime;
  assert.ok(ITERATIONS >= 20000, 'Must run at least 20,000 iterations');
  assert.ok(durationMs < 15000, `Stress suite took too long: ${durationMs}ms`);
  assert.equal(maxDiscrepancy.toFixed(4), '0.0000', 'Discrepancy must be exactly 0.0000');

  console.log(
    `[Stress Test Result] Seed: ${MASTER_SEED} | Trials: ${ITERATIONS} | Max Discrepancy: ${maxDiscrepancy.toFixed(4)} USD | Duration: ${durationMs}ms`,
  );
});

test(
  'Real-SQL mixed-rate conversion test on disposable LocalDB',
  {
    skip:
      process.env.RUN_LOCALDB_BOT_TESTS !== '1'
        ? 'Set RUN_LOCALDB_BOT_TESTS=1 to run disposable LocalDB backend tests'
        : false,
    timeout: 60_000,
  },
  async () => {
    await withDisposableLocalDb(async (app) => {
      const db = app.asDatabase();
      await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
      await executeSqlScript(app, resolve(root, 'apps/api/sql/20261102-entry-mode.sql'));

      // Put database into Live mode
      await app.exec(
        `UPDATE dbo.bookkeeping_state SET initialized_at = SYSUTCDATETIME(), cutover_at = '2026-01-01T00:00:00Z' WHERE singleton_key = 'singleton'`,
      );

      // Seed exchange settings
      await app.exec(
        `UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000 WHERE singleton_key = 'singleton'`,
      );

      // Seed two EGP lots:
      // Lot 1: Opening lot (income_eligible = 0, rate = 50.0000, units = 1000.0000)
      // Lot 2: Customer lot (income_eligible = 1, rate = 60.0000, units = 1000.0000)
      const lot1Id = '11111111-1111-1111-1111-111111111111';
      const lot2Id = '22222222-2222-2222-2222-222222222222';
      await app.exec(
        `INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset, units, kind, rate_snapshot, income_eligible, created_at)
         VALUES (@lot1Id, N'op-init-1', N'eff-1', N'EGP', 1000.0000, N'Opening', 50.0000, 0, '2026-11-01T00:00:00Z'),
                (@lot2Id, N'op-init-2', N'eff-2', N'EGP', 1000.0000, N'SaleReceipt', 60.0000, 1, '2026-11-01T01:00:00Z')`,
        { lot1Id, lot2Id },
      );

      // Set wallet summary balance to 2,000 EGP
      await app.exec(`UPDATE dbo.wallets SET balance = 2000.0000 WHERE asset = 'EGP'`);

      const wallets = new WalletService(db);
      const actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: '127.0.0.1' };

      // Seed user for audit log foreign key
      await app.exec(
        `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@actorId, N'owner', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME())`,
        { actorId: actor.userId },
      );

      // Convert 1,500 EGP at rate 50.0000 -> 30.0000 USD total
      // Lot 1 covers 1,000 EGP -> 20.0000 USD (non-eligible profit)
      // Lot 2 covers 500 EGP -> 10.0000 USD (eligible profit)
      const convResult = await wallets.convert(
        {
          operationId: 'op-conv-mixed-1',
          egpSpent: '1500.0000',
          egpPerUsd: '50.0000',
          date: '2026-11-02T12:00:00Z',
        },
        actor,
      );

      assert.equal(convResult.success, true);

      // Check transactions posted to dbo.transactions (split by profit eligibility)
      const eligibleTx = await app.one<{ amount: string; profitEligible: boolean }>(
        `SELECT CONVERT(varchar(40), amount) AS amount, profit_eligible AS profitEligible
         FROM dbo.transactions WHERE operation_id = N'op-conv-mixed-1' AND profit_eligible = 1`,
      );
      assert.ok(eligibleTx);
      assert.equal(
        eligibleTx.amount,
        '10.0000',
        'Only eligible USD is posted as profit in transactions',
      );
      assert.equal(eligibleTx.profitEligible, true);

      const nonEligibleTx = await app.one<{ amount: string; profitEligible: boolean }>(
        `SELECT CONVERT(varchar(40), amount) AS amount, profit_eligible AS profitEligible
         FROM dbo.transactions WHERE operation_id = N'op-conv-mixed-1' AND profit_eligible = 0`,
      );
      assert.ok(nonEligibleTx);
      assert.equal(
        nonEligibleTx.amount,
        '20.0000',
        'Non-eligible opening USD is posted with profit_eligible = false',
      );
      assert.equal(nonEligibleTx.profitEligible, false);

      // Verify allocations in dbo.egp_allocations
      const allocs = await app.query<{
        receiptEntryId: string;
        egpAmount: string;
        usdAmount: string;
      }>(
        `SELECT receipt_entry_id AS receiptEntryId,
                CONVERT(varchar(40), egp_amount) AS egpAmount,
                CONVERT(varchar(40), usd_amount) AS usdAmount
         FROM dbo.egp_allocations WHERE operation_id = N'op-conv-mixed-1'
         ORDER BY egp_amount DESC`,
      );
      assert.equal(allocs.length, 2);
      assert.equal(allocs[0]?.receiptEntryId, lot1Id);
      assert.equal(allocs[0]?.egpAmount, '1000.0000');
      assert.equal(allocs[0]?.usdAmount, '20.0000');

      assert.equal(allocs[1]?.receiptEntryId, lot2Id);
      assert.equal(allocs[1]?.egpAmount, '500.0000');
      assert.equal(allocs[1]?.usdAmount, '10.0000');

      // Verify exact sum equals total USD received
      const totalAllocatedUsd = new Decimal(allocs[0]!.usdAmount).plus(allocs[1]!.usdAmount);
      assert.equal(totalAllocatedUsd.toFixed(4), '30.0000');
    });
  },
);
