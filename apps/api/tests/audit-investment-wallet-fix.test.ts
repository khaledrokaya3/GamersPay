import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import type { EnvService } from '../src/config/env.service.js';
import { EntryModeService } from '../src/modules/entry-mode/entry-mode.service.js';
import { InvestmentsService } from '../src/modules/investments/investments.service.js';
import { SystemClock } from '../src/shared-kernel/clock.js';
import { createTestPinCipher } from './helpers/fixtures.js';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';

const root = resolve(__dirname, '../../..');

async function executeSqlScript(sql: LocalDb, filePath: string) {
  const content = await readFile(filePath, 'utf8');
  for (const batch of content.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
    if (batch.trim()) await sql.exec(batch);
  }
}

const actor = {
  userId: '00000000-0000-4000-8000-000000000001',
  role: 'owner',
  ipAddress: '127.0.0.1',
};

const dummyEnv = {
  config: {
    pinEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    pinHmacKey: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  },
} as unknown as EnvService;

test('AUDIT INVESTMENTS: Proving and fixing EGP wallet double-posting on redemption', async (t) => {
  await t.test(
    'Scenario 1: Redemption right after Go Live with GAIN credits wallet once (50,000 + 16,500 = 66,500 EGP, not 68,000)',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);
        const investments = new InvestmentsService(db);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;`,
          { userId: actor.userId, now },
        );

        // Entry Mode setup
        await entryMode.updateDraftBalances(
          {
            usdCash: '1000.0000',
            egpPerUsd: '50.0000',
            startWithoutBot: true,
          },
          actor,
        );
        await entryMode.addEgpLot({ amount: '50000.0000', rateSnapshot: '50.0000' }, actor);
        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);

        await entryMode.addInvestmentDraft(
          {
            name: 'Misr Stock Fund',
            kind: 'direct_stocks',
            amountEgp: '15000.0000',
            startDate: now.toISOString(),
          },
          actor,
        );
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const preview = await entryMode.preview();
        assert.equal(preview.canGoLive, true);

        await entryMode.goLive(
          {
            operationId: randomUUID(),
            confirmation: 'GO LIVE',
            previewToken: preview.previewToken,
          },
          actor,
        );

        // Verify wallet after Go Live: exactly 50,000 EGP (not deducted)
        const egpAfterGoLive = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );
        assert.equal(egpAfterGoLive?.balance, '50000.0000');

        const liveInv = await app.one<{ id: string }>(
          `SELECT id FROM dbo.investments WHERE name = N'Misr Stock Fund'`,
        );
        assert.ok(liveInv);

        // Sell for 16,500 EGP (1,500 EGP profit)
        await investments.sell(
          liveInv.id,
          {
            kind: 'direct_stocks',
            isFull: true,
            saleAmount: '16500.0000',
            expectedVersion: 1,
            operationId: randomUUID(),
          },
          actor,
        );

        const egpAfterRedeem = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );

        // Opening EGP: 50,000. Sale proceeds: 16,500.
        // Expected balance: 50,000 + 16,500 = 66,500.0000 EGP.
        assert.equal(
          egpAfterRedeem?.balance,
          '66500.0000',
          'Wallet balance must be 66,500.0000 EGP (no double credit)',
        );
      });
    },
  );

  await t.test(
    'Scenario 2: Redemption with LOSS credits sale proceeds once and does NOT double-deduct loss',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);
        const investments = new InvestmentsService(db);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;`,
          { userId: actor.userId, now },
        );

        await entryMode.updateDraftBalances(
          { usdCash: '1000.0000', egpPerUsd: '50.0000', startWithoutBot: true },
          actor,
        );
        await entryMode.addEgpLot({ amount: '50000.0000', rateSnapshot: '50.0000' }, actor);
        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const preview = await entryMode.preview();
        await entryMode.goLive(
          {
            operationId: randomUUID(),
            confirmation: 'GO LIVE',
            previewToken: preview.previewToken,
          },
          actor,
        );

        // Buy new direct stocks position for 10,000 EGP from active wallet
        const created = await investments.create(
          {
            name: 'Loss Stock Test',
            kind: 'direct_stocks',
            amount: '10000.0000',
            startAt: now.toISOString(),
            operationId: randomUUID(),
          },
          actor,
        );

        const egpAfterFund = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );
        // 50,000 - 10,000 = 40,000 EGP
        assert.equal(egpAfterFund?.balance, '40000.0000');

        // Sell for 8,000 EGP (2,000 EGP loss)
        await investments.sell(
          created.id,
          {
            kind: 'direct_stocks',
            isFull: true,
            saleAmount: '8000.0000',
            expectedVersion: created.version,
            operationId: randomUUID(),
          },
          actor,
        );

        const egpAfterLoss = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );
        // Wallet was 40,000. Received 8,000. Expected: exactly 48,000.0000.
        // If loss was double-debited, it would be 48,000 - 2,000 = 46,000.
        assert.equal(
          egpAfterLoss?.balance,
          '48000.0000',
          'Wallet balance must be 48,000.0000 EGP (loss not double-deducted)',
        );
      });
    },
  );

  await t.test(
    'Scenario 3: Partial redemption with GAIN credits partial proceeds once',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);
        const investments = new InvestmentsService(db);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;`,
          { userId: actor.userId, now },
        );

        await entryMode.updateDraftBalances(
          { usdCash: '1000.0000', egpPerUsd: '50.0000', startWithoutBot: true },
          actor,
        );
        await entryMode.addEgpLot({ amount: '50000.0000', rateSnapshot: '50.0000' }, actor);
        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const preview = await entryMode.preview();
        await entryMode.goLive(
          {
            operationId: randomUUID(),
            confirmation: 'GO LIVE',
            previewToken: preview.previewToken,
          },
          actor,
        );

        // Create Equity Fund: 100 units at 100 EGP = 10,000 EGP
        const created = await investments.create(
          {
            name: 'Equity Fund Alpha',
            kind: 'equity_funds',
            fundKind: 'growth',
            unitsCount: '100.00000000',
            unitPrice: '100.0000',
            startAt: now.toISOString(),
            operationId: randomUUID(),
          },
          actor,
        );

        // Wallet: 50,000 - 10,000 = 40,000 EGP
        const egpFunded = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );
        assert.equal(egpFunded?.balance, '40000.0000');

        // Update equity price to 120 EGP (gain of 20 per unit) with future effective date
        await investments.updateEquityPrice(
          created.id,
          {
            unitPrice: '120.0000',
            effectiveAt: new Date(Date.now() + 60000).toISOString(),
          },
          actor,
        );

        const latestPrice = await app.one<{ id: string }>(
          `SELECT TOP 1 id FROM dbo.investment_price_history WHERE investment_id = @id ORDER BY effective_at DESC`,
          { id: created.id },
        );
        assert.ok(latestPrice);

        // Sell 50 units (partial sale).
        // Cost basis: 50 * 100 = 5,000 EGP.
        // Sale proceeds: 50 * 120 = 6,000 EGP. Gain = 1,000 EGP.
        await investments.sell(
          created.id,
          {
            kind: 'equity_funds',
            isFull: false,
            units: '50.00000000',
            expectedPriceId: latestPrice.id,
            expectedVersion: created.version + 1, // incremented by price update
            operationId: randomUUID(),
          },
          actor,
        );

        const egpAfterPartial = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );
        // Wallet was 40,000. Received 6,000 proceeds.
        // Expected wallet: 40,000 + 6,000 = 46,000.0000 EGP.
        // If gain was double-credited, it would be 47,000.0000 EGP.
        assert.equal(
          egpAfterPartial?.balance,
          '46000.0000',
          'Wallet balance must be 46,000.0000 EGP (gain credited once on partial redemption)',
        );

        // Check remaining position in database
        const remaining = await app.one<{ balance: string; units: string; costBasis: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance,
                  CONVERT(varchar(40), units_count) AS units,
                  CONVERT(varchar(40), cost_basis_egp) AS costBasis
           FROM dbo.investments WHERE id = @id`,
          { id: created.id },
        );
        assert.equal(remaining?.units, '50.00000000');
        assert.equal(remaining?.costBasis, '5000.0000');
      });
    },
  );

  await t.test(
    'Scenario 4: Periodic cloud accrual and profit withdrawal (wallet untouched during accrual, credited once on withdrawal)',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);
        const investments = new InvestmentsService(db);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;`,
          { userId: actor.userId, now },
        );

        await entryMode.updateDraftBalances(
          { usdCash: '1000.0000', egpPerUsd: '50.0000', startWithoutBot: true },
          actor,
        );
        await entryMode.addEgpLot({ amount: '50000.0000', rateSnapshot: '50.0000' }, actor);
        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const preview = await entryMode.preview();
        await entryMode.goLive(
          {
            operationId: randomUUID(),
            confirmation: 'GO LIVE',
            previewToken: preview.previewToken,
          },
          actor,
        );

        // Create clouds investment: 10,000 EGP, 10% daily
        const created = await investments.create(
          {
            name: 'Cloud Return Test',
            kind: 'clouds',
            amount: '10000.0000',
            startAt: new Date(now.getTime() - 86400000 * 2).toISOString(),
            schedule: {
              frequency: 'daily',
              percentage: '10.0000',
              paymentTime: '12:00',
              timeZone: 'Africa/Cairo',
              weekdays: [0, 1, 2, 3, 4, 5, 6],
              weekDay: 0,
              monthDay: 1,
              yearMonth: 1,
              yearDay: 1,
            },
            operationId: randomUUID(),
          },
          actor,
        );

        // Wallet was 50,000 - 10,000 = 40,000 EGP
        const walletBeforeAccrual = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );
        assert.equal(walletBeforeAccrual?.balance, '40000.0000');

        // Run processDue to trigger accrual
        const { processed } = await investments.processDue();
        assert.ok(processed >= 1);

        // INVARIANT: Accrual must NOT alter physical wallet balance (profit is credited in investment balance/creditedProfit)
        const walletAfterAccrual = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );
        assert.equal(
          walletAfterAccrual?.balance,
          '40000.0000',
          'Physical wallet balance must remain unchanged during periodic accrual',
        );

        // Check investment row: credited_profit must have accumulated
        const invRow = await app.one<{ balance: string; credited: string; version: number }>(
          `SELECT CONVERT(varchar(40), balance) AS balance,
                  CONVERT(varchar(40), credited_profit) AS credited,
                  version
           FROM dbo.investments WHERE id = @id`,
          { id: created.id },
        );
        const creditedAmount = Number(invRow?.credited);
        assert.ok(creditedAmount > 0, 'Investment should have credited profit');

        // Partial withdrawal of 1,000 EGP profit
        await investments.sell(
          created.id,
          {
            kind: 'clouds',
            isFull: false,
            withdrawAmount: '1000.0000',
            expectedVersion: invRow!.version,
            operationId: randomUUID(),
          },
          actor,
        );

        const walletAfterWithdrawal = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );
        // Wallet was 40,000. Withdrew 1,000. Must be exactly 41,000.0000 EGP.
        assert.equal(
          walletAfterWithdrawal?.balance,
          '41000.0000',
          'Wallet balance must be 41,000.0000 EGP (withdrawn profit credited exactly once)',
        );
      });
    },
  );

  await t.test(
    'Scenario 5: Reversal / idempotent re-execution does not double credit or corrupt wallet balance',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);
        const investments = new InvestmentsService(db);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;`,
          { userId: actor.userId, now },
        );

        await entryMode.updateDraftBalances(
          { usdCash: '1000.0000', egpPerUsd: '50.0000', startWithoutBot: true },
          actor,
        );
        await entryMode.addEgpLot({ amount: '50000.0000', rateSnapshot: '50.0000' }, actor);
        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const preview = await entryMode.preview();
        await entryMode.goLive(
          {
            operationId: randomUUID(),
            confirmation: 'GO LIVE',
            previewToken: preview.previewToken,
          },
          actor,
        );

        const created = await investments.create(
          {
            name: 'Idempotency Stock',
            kind: 'direct_stocks',
            amount: '5000.0000',
            startAt: now.toISOString(),
            operationId: randomUUID(),
          },
          actor,
        );

        // Wallet is 45,000 EGP
        const opId = randomUUID();
        await investments.sell(
          created.id,
          {
            kind: 'direct_stocks',
            isFull: true,
            saleAmount: '6000.0000',
            expectedVersion: created.version,
            operationId: opId,
          },
          actor,
        );

        const walletAfterFirstSell = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );
        assert.equal(walletAfterFirstSell?.balance, '51000.0000');

        // Re-executing identical sale operation (idempotent replay)
        await investments.sell(
          created.id,
          {
            kind: 'direct_stocks',
            isFull: true,
            saleAmount: '6000.0000',
            expectedVersion: created.version,
            operationId: opId,
          },
          actor,
        );

        const walletAfterReplay = await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
        );
        // Wallet must still be exactly 51,000.0000 (never double-counted on retry)
        assert.equal(
          walletAfterReplay?.balance,
          '51000.0000',
          'Wallet balance must remain 51,000.0000 EGP after replay',
        );
      });
    },
  );
});
