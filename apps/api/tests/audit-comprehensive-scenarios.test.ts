import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import { ReportsService } from '../src/modules/reports/reports.service.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';
import { FinanceService } from '../src/modules/finance/finance.service.js';
import { runFinancialOperation } from '../src/modules/finance/financial-postings.js';
import type { Actor } from '../src/shared-kernel/actor.js';

const root = resolve(__dirname, '../../..');

async function executeSqlScript(sql: LocalDb, filePath: string) {
  const content = await readFile(filePath, 'utf8');
  for (const batch of content.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
    if (batch.trim()) await sql.exec(batch);
  }
}

const actor: Actor = {
  userId: '00000000-0000-0000-0000-000000000001',
  role: 'admin',
  ipAddress: '127.0.0.1',
  userAgent: 'test-agent',
};

test('COMPREHENSIVE FINANCIAL AUDIT: Real SQL Scenarios', async (t) => {
  // Scenario 1: Exact Bot Cycle & Virtual Tracker
  // Owner Specification:
  // wallet 20 -> add code cost 20 -> new deposit 50 -> sale
  // Total Capital: 20 -> 20 -> 70 -> 50
  // Bot Card: 0 -> -20 -> -20 -> +30
  await t.test(
    'Scenario 1: Bot cycle (20 -> 20 -> 70 -> 50 capital, -20 -> -20 -> +30 card)',
    async () => {
      await withDisposableLocalDb(async (app, bot) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

        const now = new Date('2026-11-01T10:00:00Z');
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.bot_integration_state SET opening_usd_deposit = 0, opening_egp_deposit = 0, opening_stock_cost_usd = 0 WHERE id = 1;`,
          { userId: actor.userId, now },
        );

        await bot.exec(
          `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (101, N'Package 50', 50.0, 2500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
        );

        const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
        const botSync = new BotSyncService(db, safeOpenBot);
        const reports = new ReportsService(db, safeOpenBot);

        // Start bot integration properly to set up import window
        await botSync.start(actor);

        // STEP 1: Starting State: Wallet has 20 USD, 0 stock.
        await app.exec(`UPDATE dbo.wallets SET balance = 20.0000 WHERE asset = N'USD'`);
        let cap = await reports.capitalSummary(now);
        assert.equal(cap.totalCapitalUsd, '20.0000', 'Step 1: Starting capital must be 20 USD');
        let botStat = await botSync.status();
        assert.equal(
          botStat.gearupCodesProfitUsd,
          '0.0000',
          'Step 1: Initial card profit is 0 USD',
        );

        // STEP 2: Add code costing 20 USD into bot DB
        // 1 pin at cost 20 USD -> expenses 20 USD from USD wallet, adds stock
        const botPackageId = 101;
        const productId = randomUUID();
        await app.exec(
          `INSERT INTO dbo.products (id, subcategory_id, name_ar, name_en, default_sell_price, purchase_price, sort_order, active, updated_at)
         VALUES (@productId, '70AA0000-0000-4000-8000-000000000002', N'Pkg 101', N'Pkg 101', 50.0000, 20.0000, 1, 1, @now);
         INSERT INTO dbo.bot_product_links (product_id, bot_package_id) VALUES (@productId, @botPackageId);
         INSERT INTO dbo.bot_inventory_batches (id, operation_id, product_id, accepted_count, unit_cost_usd, activated_at, created_at)
         VALUES (NEWID(), N'batch-101', @productId, 1, 20.0000, @now, @now);
         UPDATE dbo.wallets SET balance = balance - 20.0000 WHERE asset = N'USD';`,
          { productId, botPackageId, now },
        );
        await bot.exec(
          `INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
         VALUES (101, N'enc-1', N'hash-1', N'available', 20.0000, N'MoneyTracker');`,
        );

        // Capital check: USD wallet is 0 (20 - 20), stock is 20 USD -> Total Capital = 20 USD (unchanged!)
        cap = await reports.capitalSummary(now);
        assert.equal(
          cap.totalCapitalUsd,
          '20.0000',
          'Step 2: Capital must stay 20 USD after stock purchase',
        );
        assert.equal(cap.stock.valueUsd, '20.0000', 'Step 2: Stock value is 20 USD');
        assert.equal(cap.usdCash.balanceUsd, '0.0000', 'Step 2: Real USD wallet is 0 USD');
        botStat = await botSync.status();
        assert.equal(
          botStat.gearupCodesProfitUsd,
          '-20.0000',
          'Step 2: Card shows -20 USD (inventory expense)',
        );

        // STEP 3: Customer deposits 50 USD into bot
        // Goes into real USD wallet immediately. Capital increases by 50 to 70 USD.
        await bot.exec(
          `SET IDENTITY_INSERT dbo.deposits ON;
         INSERT INTO dbo.deposits (id, user_id, method, amount, status, currency)
         VALUES (5001, 1, N'manual', 50.0000, N'confirmed', N'usd');
         SET IDENTITY_INSERT dbo.deposits OFF;
         INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, completed_at)
         VALUES (N'DepositCredited', N'5001', N'USD', 50.0000, SYSUTCDATETIME());`,
        );
        await botSync.sync();

        // Capital check: USD wallet is 50 USD, stock is 20 USD -> Total Capital = 70 USD
        cap = await reports.capitalSummary(now);
        assert.equal(
          cap.totalCapitalUsd,
          '70.0000',
          'Step 3: Capital must be 70 USD (wallet 50 + stock 20)',
        );
        assert.equal(cap.usdCash.balanceUsd, '50.0000', 'Step 3: Real USD wallet is 50 USD');
        botStat = await botSync.status();
        assert.equal(
          botStat.unspentDepositsUsd,
          '50.0000',
          'Step 3: Virtual tracker holds 50 USD deposit',
        );
        assert.equal(
          botStat.gearupCodesProfitUsd,
          '-20.0000',
          'Step 3: Card still shows -20 USD (deposit does not move card)',
        );

        // STEP 4: Customer buys the 50 USD code
        // Pin marked sold. Stock falls to 0. Real wallets unchanged (50 USD). Total Capital falls to 50 USD.
        // Card moves from -20 to +30 USD!
        await bot.exec(
          `UPDATE dbo.gearup_pins SET status = N'sold', sold_at = SYSUTCDATETIME() WHERE package_id = 101;
         SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (6001, 1, 101, 1, N'usd', 50.0, 50.0, 50.0, 0.0, 0.0, 0.0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (N'GearUpPurchased', N'6001', N'USD', 50.0000, 101, 1, SYSUTCDATETIME());`,
        );
        await botSync.sync();

        // Final Capital check: USD wallet is 50 USD, stock is 0 USD -> Total Capital = 50 USD
        cap = await reports.capitalSummary(now);
        assert.equal(
          cap.totalCapitalUsd,
          '50.0000',
          'Step 4: Final Capital must be 50 USD (wallet 50 + stock 0)',
        );
        assert.equal(cap.stock.valueUsd, '0.0000', 'Step 4: Stock value is 0 USD (pin sold)');
        assert.equal(cap.usdCash.balanceUsd, '50.0000', 'Step 4: USD wallet unchanged at 50 USD');

        // Final Card check: 50 USD sale - 20 USD expense = +30 USD!
        botStat = await botSync.status();
        assert.equal(
          botStat.gearupCodesProfitUsd,
          '30.0000',
          'Step 4: Card moved to +30 USD (50 revenue - 20 expense)',
        );
        assert.equal(
          botStat.unspentDepositsUsd,
          '0.0000',
          'Step 4: Virtual tracker unspent balance is 0 USD',
        );
      });
    },
  );

  // Scenario 2: Debts Capital Neutrality
  // Owner Specification:
  // Lent / Borrowed: repayments are profit-free and capital-neutral. Order receivables excluded from capital.
  await t.test('Scenario 2: Debts capital neutrality and repayment', async () => {
    await withDisposableLocalDb(async (app) => {
      const db = app.asDatabase();
      await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));

      const now = new Date('2026-11-01T10:00:00Z');
      await app.exec(
        `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 500.0000 WHERE asset = N'USD';`,
        { userId: actor.userId, now },
      );

      const wallets = new WalletService(db);
      const finance = new FinanceService(db, wallets);
      const reports = new ReportsService(db);

      // Starting capital: 500 USD cash
      let cap = await reports.capitalSummary(now);
      assert.equal(cap.totalCapitalUsd, '500.0000', 'Initial capital is 500 USD');

      // Lend 200 USD to a friend (manual debt):
      // Cash drops by 200 to 300 USD. Receivable increases by 200.
      // Net debts = +200 USD.
      // Total Capital = 300 cash + 200 debt = 500 USD (Capital neutral!)
      const debt = await finance.createDebt(
        {
          direction: 'Lent',
          personName: 'Ahmed',
          principal: '200.00',
          currency: 'USD',
          notes: 'Loan to friend',
        },
        actor,
      );

      cap = await reports.capitalSummary(now);
      assert.equal(cap.usdCash.balanceUsd, '300.0000', 'USD wallet reduced to 300 USD');
      assert.equal(cap.debts.netUsd, '200.0000', 'Net debt receivable is +200 USD');
      assert.equal(cap.totalCapitalUsd, '500.0000', 'Total capital strictly conserved at 500 USD');

      // Repay 200 USD:
      // Cash increases by 200 to 500 USD. Debt drops to 0.
      // Total Capital = 500 cash + 0 debt = 500 USD (Capital neutral, profit-free!)
      await finance.addDebtPayment(
        debt.id,
        {
          amount: '200.00',
          date: now.toISOString(),
          note: 'Repaid in full',
        },
        actor,
      );

      cap = await reports.capitalSummary(now);
      assert.equal(cap.usdCash.balanceUsd, '500.0000', 'USD wallet restored to 500 USD');
      assert.equal(cap.debts.netUsd, '0.0000', 'Net debt receivable is 0 USD');
      assert.equal(cap.totalCapitalUsd, '500.0000', 'Total capital strictly conserved at 500 USD');
    });
  });

  // Scenario 3: Idempotency & Operation Replay Protection
  await t.test(
    'Scenario 3: Operation replay protection prevents duplicate cash mutations',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));

        const now = new Date('2026-11-01T10:00:00Z');
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.wallets SET balance = 100.0000 WHERE asset = N'USD';`,
          { userId: actor.userId, now },
        );

        const opId = randomUUID();
        const payload = {
          currency: 'USD',
          amount: '25.0000',
          note: 'Idempotency test payload',
        };

        // First execution: deducts 25 USD -> balance = 75 USD
        await db.transaction(async (tx) => {
          return runFinancialOperation(
            tx,
            {
              operationId: opId,
              kind: 'TestOperation',
              canonicalPayload: payload,
            },
            async () => {
              await tx.exec(
                `UPDATE dbo.wallets SET balance = balance - 25.0000 WHERE asset = N'USD'`,
              );
              return { success: true };
            },
          );
        });

        let bal = (await db.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) balance FROM dbo.wallets WHERE asset = N'USD'`,
        ))!.balance;
        assert.equal(bal, '75.0000', 'First operation execution deducted 25 USD');

        // Second execution: replay with SAME operationId -> must be a no-op / return cached result!
        await db.transaction(async (tx) => {
          return runFinancialOperation(
            tx,
            {
              operationId: opId,
              kind: 'TestOperation',
              canonicalPayload: payload,
            },
            async () => {
              // If this runs, it would wrongly deduct another 25 USD!
              await tx.exec(
                `UPDATE dbo.wallets SET balance = balance - 25.0000 WHERE asset = N'USD'`,
              );
              return { success: true };
            },
          );
        });

        bal = (await db.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) balance FROM dbo.wallets WHERE asset = N'USD'`,
        ))!.balance;
        assert.equal(bal, '75.0000', 'Replaying operationId did NOT duplicate balance deduction');
      });
    },
  );

  // Scenario 4: EGP Multi-Rate LIFO Lots and Conversion Remainder
  await t.test(
    'Scenario 4: EGP multi-rate lots allocate newest-first and conserve remainders',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 0.0000 WHERE asset = N'USD';
         UPDATE dbo.wallets SET balance = 1500.0000 WHERE asset = N'EGP';`,
          { userId: actor.userId, now },
        );

        // Seed two distinct EGP lots:
        // Lot 1: 1,000 EGP (income eligible)
        // Lot 2: 500 EGP (not income eligible, e.g. opening capital)
        const lot1Id = randomUUID();
        const lot2Id = randomUUID();
        await app.exec(
          `INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset, units, kind, income_eligible, created_at)
         VALUES (@lot1Id, N'op-lot-1', N'eff-1', N'EGP', 1000.0000, N'SaleReceipt', 1, DATEADD(hour, -2, @now));
         INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset, units, kind, income_eligible, created_at)
         VALUES (@lot2Id, N'op-lot-2', N'eff-2', N'EGP', 500.0000, N'Opening', 0, DATEADD(hour, -1, @now));`,
          { lot1Id, lot2Id, now },
        );

        const wallets = new WalletService(db);

        // Convert 1,200 EGP @ 50 EGP/USD = 24.0000 USD received
        // Expected allocation:
        // Lot 2 (newest): 500 EGP consumed -> 10.0000 USD non-eligible
        // Lot 1: 700 EGP consumed -> 14.0000 USD eligible (leaving 300 EGP in Lot 1)
        await wallets.convert(
          {
            operationId: randomUUID(),
            usdReceived: '24.0000',
            egpPerUsd: '50.0000',
            date: now.toISOString(),
          },
          actor,
        );

        const summary = await wallets.summary();
        const usdWallet = summary.wallets.find((w) => w.asset === 'USD')!;
        const egpWallet = summary.wallets.find((w) => w.asset === 'EGP')!;

        assert.equal(usdWallet.balance, '24.0000', 'USD wallet received exactly 24 USD');
        assert.equal(
          egpWallet.balance,
          '300.0000',
          'EGP wallet reduced from 1500 to 300 EGP (1200 debit)',
        );

        // Verify allocated lots
        const allocs = await db.query<{
          receiptEntryId: string;
          egpAmount: string;
          usdAmount: string;
        }>(
          `SELECT receipt_entry_id, CONVERT(varchar(40), egp_amount) AS egp_amount,
                CONVERT(varchar(40), usd_amount) AS usd_amount
         FROM dbo.egp_allocations`,
        );
        assert.equal(allocs.length, 2, 'Allocated across exactly 2 lots');
        const lot1Alloc = allocs.find(
          (a) => a.receiptEntryId.toLowerCase() === lot1Id.toLowerCase(),
        );
        const lot2Alloc = allocs.find(
          (a) => a.receiptEntryId.toLowerCase() === lot2Id.toLowerCase(),
        );
        assert.ok(lot1Alloc, 'Lot 1 allocation exists');
        assert.ok(lot2Alloc, 'Lot 2 allocation exists');
        assert.equal(lot1Alloc.egpAmount, '700.0000', 'Lot 1 consumed 700 EGP');
        assert.equal(lot1Alloc.usdAmount, '14.0000', 'Lot 1 produced 14 USD');
        assert.equal(lot2Alloc.egpAmount, '500.0000', 'Lot 2 consumed 500 EGP');
        assert.equal(lot2Alloc.usdAmount, '10.0000', 'Lot 2 produced 10 USD');
      });
    },
  );

  // Scenario 5: Cairo Midnight Boundary & First-Day Ledger Isolation
  await t.test(
    'Scenario 5: Cairo midnight cutover (23:59 vs 00:01 Cairo across UTC date)',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));

        // 23:59 Cairo on Nov 1 is 21:59 UTC on Nov 1 (UTC+2)
        const cairoLateNightUtc = new Date('2026-11-01T21:59:00Z');
        // 00:01 Cairo on Nov 2 is 22:01 UTC on Nov 1 (UTC+2) - Next Cairo Day!
        const cairoNextMorningUtc = new Date('2026-11-01T22:01:00Z');

        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @cairoLateNightUtc, @cairoLateNightUtc);
         UPDATE dbo.bookkeeping_state SET initialized_at = @cairoLateNightUtc, cutover_at = @cairoLateNightUtc;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 100.0000 WHERE asset = N'USD';`,
          { userId: actor.userId, cairoLateNightUtc },
        );

        // Post Day 1 expense at 23:59 Cairo (21:59 UTC)
        await app.exec(
          `INSERT INTO dbo.transactions (id, currency, type, amount, date, category_id, source_kind, operation_id, effect_key, accounting_version, profit_eligible)
         VALUES (NEWID(), N'USD', N'expense', 10.0000, @cairoLateNightUtc, (SELECT TOP 1 id FROM dbo.categories WHERE type = N'expense'), N'Manual', N'op-cairo-1', N'eff-cairo-1', 2, 1);
         INSERT INTO dbo.transactions (id, currency, type, amount, date, category_id, source_kind, operation_id, effect_key, accounting_version, profit_eligible)
         VALUES (NEWID(), N'USD', N'expense', 20.0000, @cairoNextMorningUtc, (SELECT TOP 1 id FROM dbo.categories WHERE type = N'expense'), N'Manual', N'op-cairo-2', N'eff-cairo-2', 2, 1);`,
          { cairoLateNightUtc, cairoNextMorningUtc },
        );

        const reports = new ReportsService(db);

        // Cairo Day 1 window in UTC: [2026-10-31T22:00:00Z, 2026-11-01T22:00:00Z)
        const day1From = new Date('2026-10-31T22:00:00Z');
        const day1To = new Date('2026-11-01T22:00:00Z');
        const day1Ledger = await reports.capitalDailyLedger(day1From, day1To);

        // Cairo Day 2 window in UTC: [2026-11-01T22:00:00Z, 2026-11-02T22:00:00Z)
        const day2From = new Date('2026-11-01T22:00:00Z');
        const day2To = new Date('2026-11-02T22:00:00Z');
        const day2Ledger = await reports.capitalDailyLedger(day2From, day2To);

        assert.equal(
          day1Ledger.negativeExpenseUsd,
          '10.0000',
          'Day 1 ledger contains only the 23:59 Cairo expense (10 USD)',
        );
        assert.equal(
          day2Ledger.negativeExpenseUsd,
          '20.0000',
          'Day 2 ledger contains only the 00:01 Cairo expense (20 USD)',
        );
      });
    },
  );
});
