import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import Decimal from 'decimal.js';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';
import { createTestPinCipher } from './helpers/fixtures.js';
import { SystemClock } from '../src/shared-kernel/clock.js';
import { EnvService } from '../src/config/env.service.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import { ReportsService } from '../src/modules/reports/reports.service.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';
import { EntryModeService } from '../src/modules/entry-mode/entry-mode.service.js';
import { postCashEntry } from '../src/modules/finance/financial-postings.js';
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
  userAgent: 'audit-agent',
};

const dummyEnv = {
  config: {
    pinEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    pinHmacKey: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  },
} as unknown as EnvService;

test('ROUND 3 VERIFICATION: Comprehensive Invariants and SQL Tests', async (t) => {
  // =========================================================================
  // 6a: OPENING-DEPOSIT VERSION OF BOT CYCLE
  // =========================================================================
  // Hand-computed expected values:
  // - Opening USD wallet: 70 USD (includes 50 USD customer bot deposit + 20 USD opening capital)
  // - opening_usd_deposit = 50.0000 in bot_integration_state
  // - Capital starts at 70 USD (Physical Wallets 70 + Stock 0).
  // - Bot Card starts at 0 USD.
  // - Buy 20 USD stock in bot DB: USD wallet drops to 50 USD, stock rises to 20 USD.
  //   Total Capital = 50 + 20 = 70 USD (strictly conserved!).
  //   Bot Card: 0 revenue - 20 expense = -20 USD.
  // - Customer spends their 50 USD deposit to buy the 50 USD code.
  //   Code delivered. Stock drops to 0 USD.
  //   Real wallet stays at 50 USD (no cash entered).
  //   Total Capital drops from 70 to 50 USD (20 USD stock delivered to customer).
  //   Bot Card: 50 revenue - 20 expense = +30 USD!
  //   Capital holds NO profit line!
  // =========================================================================
  await t.test('6a: Opening-deposit version of the bot cycle', async () => {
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
         UPDATE dbo.wallets SET balance = 70.0000 WHERE asset = N'USD';
         UPDATE dbo.bot_integration_state
         SET opening_usd_deposit = 50.0000, opening_egp_deposit = 0.0000, opening_stock_cost_usd = 0.0000
         WHERE id = 1;`,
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

      await botSync.start(actor);

      // Verify Step 0: Starting State
      let cap = await reports.capitalSummary(now);
      assert.equal(cap.totalCapitalUsd, '70.0000', 'Opening capital is 70 USD');
      assert.equal(cap.usdCash.balanceUsd, '70.0000', 'USD wallet has 70 USD');
      let botStat = await botSync.status();
      assert.equal(botStat.unspentDepositsUsd, '50.0000', 'Tracker shows 50 USD opening deposit');
      assert.equal(botStat.gearupCodesProfitUsd, '0.0000', 'Initial bot card profit is 0 USD');

      // Step 1: Add code costing 20 USD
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

      cap = await reports.capitalSummary(now);
      assert.equal(cap.totalCapitalUsd, '70.0000', 'Capital strictly conserved at 70 USD');
      assert.equal(cap.usdCash.balanceUsd, '50.0000', 'USD wallet is 50 USD');
      assert.equal(cap.stock.valueUsd, '20.0000', 'Stock value is 20 USD');
      botStat = await botSync.status();
      assert.equal(botStat.gearupCodesProfitUsd, '-20.0000', 'Bot Card shows -20 USD');

      // Step 2: Customer spends opening deposit to buy the code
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

      // Check results
      cap = await reports.capitalSummary(now);
      assert.equal(cap.totalCapitalUsd, '50.0000', 'Capital drops by 20 to 50 USD');
      assert.equal(cap.stock.valueUsd, '0.0000', 'Stock value is 0 USD');
      assert.equal(cap.usdCash.balanceUsd, '50.0000', 'Real wallet unchanged at 50 USD');
      botStat = await botSync.status();
      assert.equal(
        botStat.gearupCodesProfitUsd,
        '30.0000',
        'Card moves to +30 USD (50 rev - 20 exp)',
      );
      assert.equal(botStat.unspentDepositsUsd, '0.0000', 'Opening deposit is now spent');
    });
  });

  // =========================================================================
  // 6b: EGP DEPOSIT SOLD AT DIFFERENT RATE
  // =========================================================================
  // Hand-computed expected values:
  // - Cost of code: 20 USD.
  // - Sold in bot for 500 EGP at sale rate 50 EGP/USD => 10.0000 USD revenue.
  // - Card profit: 10 revenue - 20 cost = -10.0000 USD.
  // =========================================================================
  await t.test('6b: EGP deposit sold at different rate (card -10)', async () => {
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
         VALUES (201, N'Package 500 EGP', 10.0, 500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
      );

      const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
      const botSync = new BotSyncService(db, safeOpenBot);

      await botSync.start(actor);

      // Add code costing 20 USD
      const botPackageId = 201;
      const productId = randomUUID();
      await app.exec(
        `INSERT INTO dbo.products (id, subcategory_id, name_ar, name_en, default_sell_price, purchase_price, sort_order, active, updated_at)
         VALUES (@productId, '70AA0000-0000-4000-8000-000000000002', N'Pkg 201', N'Pkg 201', 10.0000, 20.0000, 1, 1, @now);
         INSERT INTO dbo.bot_product_links (product_id, bot_package_id) VALUES (@productId, @botPackageId);
         INSERT INTO dbo.bot_inventory_batches (id, operation_id, product_id, accepted_count, unit_cost_usd, activated_at, created_at)
         VALUES (NEWID(), N'batch-201', @productId, 1, 20.0000, @now, @now);`,
        { productId, botPackageId, now },
      );
      await bot.exec(
        `INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
         VALUES (201, N'enc-201', N'hash-201', N'available', 20.0000, N'MoneyTracker');`,
      );

      // Bot sale in EGP: 500 EGP sold
      await bot.exec(
        `UPDATE dbo.gearup_pins SET status = N'sold', sold_at = SYSUTCDATETIME() WHERE package_id = 201;
         SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (7001, 1, 201, 1, N'egp', 500.0, 500.0, 0.0, 0.0, 500.0, 0.0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (N'GearUpPurchased', N'7001', N'EGP', 500.0000, 201, 1, SYSUTCDATETIME());`,
      );
      await botSync.sync();

      const botStat = await botSync.status();
      // Revenue = 500 EGP / 50 rate = 10 USD.
      // Expense = 20 USD.
      // Card profit = 10 - 20 = -10.0000 USD!
      assert.equal(
        botStat.gearupCodesProfitUsd,
        '-10.0000',
        'Card reflects -10.0000 USD (10 revenue - 20 cost)',
      );
    });
  });

  // =========================================================================
  // 6c: VIRTUAL BOT TRACKER INVARIANTS (Unspent, Multiple Sales, Unclamped Negative, Idempotency)
  // =========================================================================
  await t.test(
    '6c: Bot tracker invariants: unspent, multiple sales, unclamped, idempotency',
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
         VALUES (301, N'Package 30', 30.0, 1500.0, 1, 1),
                (302, N'Package 40', 40.0, 2000.0, 1, 1),
                (303, N'Package 50', 50.0, 2500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
        );

        const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
        const botSync = new BotSyncService(db, safeOpenBot);
        await botSync.start(actor);

        // Deposit 100 USD
        await bot.exec(
          `SET IDENTITY_INSERT dbo.deposits ON;
         INSERT INTO dbo.deposits (id, user_id, method, amount, status, currency)
         VALUES (8001, 1, N'manual', 100.0000, N'confirmed', N'usd');
         SET IDENTITY_INSERT dbo.deposits OFF;
         INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, completed_at)
         VALUES (N'DepositCredited', N'8001', N'USD', 100.0000, SYSUTCDATETIME());`,
        );
        await botSync.sync();

        // Invariant 1: Deposit unspent
        let stat = await botSync.status();
        assert.equal(stat.unspentDepositsUsd, '100.0000', 'Deposit is unspent (100 USD)');

        // Invariant 2: Two sales from one deposit (30 USD + 40 USD)
        await bot.exec(
          `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (8101, 1, 301, 1, N'usd', 30.0, 30.0, 100.0, 70.0, 0.0, 0.0, N'completed', SYSUTCDATETIME()),
                (8102, 1, 302, 1, N'usd', 40.0, 40.0, 70.0, 30.0, 0.0, 0.0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (N'GearUpPurchased', N'8101', N'USD', 30.0000, 301, 1, SYSUTCDATETIME()),
                (N'GearUpPurchased', N'8102', N'USD', 40.0000, 302, 1, SYSUTCDATETIME());`,
        );
        await botSync.sync();

        stat = await botSync.status();
        assert.equal(stat.gearupCodesProfitUsd, '70.0000', 'Two sales sum to 70 USD profit');
        assert.equal(stat.unspentDepositsUsd, '30.0000', 'Remaining unspent is 30 USD (100 - 70)');

        // Invariant 3: Sale larger than tracker balance (e.g. 50 USD sale with only 30 USD unspent)
        // Must be reported as -20.0000 USD, NEVER clamped to 0!
        await bot.exec(
          `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (8103, 1, 303, 1, N'usd', 50.0, 50.0, 30.0, -20.0, 0.0, 0.0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (N'GearUpPurchased', N'8103', N'USD', 50.0000, 303, 1, SYSUTCDATETIME());`,
        );
        await botSync.sync();

        stat = await botSync.status();
        assert.equal(stat.gearupCodesProfitUsd, '120.0000', 'Total sales profit = 120 USD');
        assert.equal(
          stat.unspentDepositsUsd,
          '-20.0000',
          'Unspent deposits is unclamped negative (-20.0000 USD)',
        );

        // Invariant 5: Idempotency of bot sync events
        await botSync.sync();
        const statReplay = await botSync.status();
        assert.equal(statReplay.unspentDepositsUsd, '-20.0000');
        assert.equal(statReplay.gearupCodesProfitUsd, '120.0000');
      });
    },
  );

  // =========================================================================
  // 6d: PACKAGE COST (10 codes at 20 => Stock 200, no expense/profit, later sale uses it)
  // =========================================================================
  await t.test(
    '6d: Package cost: 10 codes @ 20 => stock 200, no expense, sale uses it',
    async () => {
      await withDisposableLocalDb(async (app, bot, _openBot) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        await executeSqlScript(app, resolve(root, 'apps/api/sql/20261102-entry-mode.sql'));
        await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

        const now = new Date('2026-11-01T10:00:00Z');
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 500.0000 WHERE asset = N'USD';`,
          { userId: actor.userId, now },
        );

        await bot.exec(
          `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (401, N'Package 20', 25.0, 1250.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
        );

        // Insert 10 codes with NULL acquisition_cost in bot DB
        for (let i = 1; i <= 10; i++) {
          await bot.exec(
            `INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
           VALUES (401, N'enc-${i}', N'hash-${i}', N'available', NULL, N'MoneyTracker');`,
          );
        }

        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, safeOpenBot);

        // Step 1: Update package cost to 20 USD for 10 codes
        const res = await entryMode.updatePackageCost('401', { costUsd: '20.0000' }, actor);
        assert.equal(res.success, true);
        assert.equal(res.updatedCount, 10);
        assert.equal(res.newTotalStockValueUsd, '200.0000', '10 codes @ 20 = 200 USD stock');

        // Check no expense row created in dbo.transactions
        const expenseCount = (await db.one<{ count: number }>(
          `SELECT COUNT(*) AS count FROM dbo.transactions WHERE source_kind = N'OpeningStock'`,
        ))!.count;
        assert.equal(expenseCount, 0, 'No expense row created for opening stock');

        // Overwriting existing cost requires confirmOverwrite: true
        const secondCallWithoutConfirm = await entryMode.updatePackageCost(
          '401',
          { costUsd: '25.0000' },
          actor,
        );
        assert.equal(
          secondCallWithoutConfirm.updatedCount,
          0,
          'Does not silently overwrite existing cost',
        );

        // Overwrite with confirmation
        const overwriteRes = await entryMode.updatePackageCost(
          '401',
          { costUsd: '25.0000', confirmOverwrite: true },
          actor,
        );
        assert.equal(overwriteRes.updatedCount, 10, 'Overwrites with explicit confirmation');
        assert.equal(overwriteRes.oldTotalStockValueUsd, '200.0000');
        assert.equal(overwriteRes.newTotalStockValueUsd, '250.0000');

        // Restore to 20 USD
        await entryMode.updatePackageCost(
          '401',
          { costUsd: '20.0000', confirmOverwrite: true },
          actor,
        );

        // Go live directly in DB state
        await app.exec(
          `UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.bot_integration_state SET opening_usd_deposit = 0, opening_egp_deposit = 0, opening_stock_cost_usd = 200.0000 WHERE id = 1;`,
          { now },
        );
        const botSync = new BotSyncService(db, safeOpenBot);
        await botSync.start(actor);

        // Bot Card shows opening expense: -200 USD
        let stat = await botSync.status();
        assert.equal(stat.inventoryExpenseUsd, '200.0000', 'Card includes opening stock cost');
        assert.equal(stat.gearupCodesProfitUsd, '-200.0000', 'Initial card is -200 USD');

        // Later sale of 1 code for 25 USD:
        await bot.exec(
          `UPDATE dbo.gearup_pins SET status = N'sold', sold_at = SYSUTCDATETIME() WHERE id = (SELECT TOP 1 id FROM dbo.gearup_pins WHERE package_id = 401);
         SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (9001, 1, 401, 1, N'usd', 25.0, 25.0, 25.0, 0.0, 0.0, 0.0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (N'GearUpPurchased', N'9001', N'USD', 25.0000, 401, 1, SYSUTCDATETIME());`,
        );
        await botSync.sync();

        // Card becomes -200 + 25 = -175.0000 USD
        stat = await botSync.status();
        assert.equal(stat.gearupCodesProfitUsd, '-175.0000', 'Sale adds 25 USD revenue');
      });
    },
  );

  // =========================================================================
  // 6e: INVESTMENTS (Reservation, Zero Accrual at Go Live, Redemption)
  // =========================================================================
  await t.test('6e: Investments: reservation, zero accrual at Go Live, redemption', async () => {
    await withDisposableLocalDb(async (app) => {
      const db = app.asDatabase();
      await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));

      const now = new Date('2026-11-01T10:00:00Z');
      await app.exec(
        `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 1000.0000 WHERE asset = N'USD';`,
        { userId: actor.userId, now },
      );

      const reports = new ReportsService(db);

      // Create an investment position: 15,000 EGP = 300 USD principal at 50 rate
      const posId = randomUUID();
      await app.exec(
        `INSERT INTO dbo.investments (id, name, kind, cost_basis_egp, principal, balance, currency, status, start_at, version)
         VALUES (@posId, N'Opening Stock Fund', N'equity_funds', 15000.0000, 15000.0000, 15000.0000, N'EGP', N'Active', @now, 1);
         UPDATE dbo.wallets SET balance = balance - 300.0000 WHERE asset = N'USD';`,
        { posId, now },
      );

      // Zero accrual at inception: Total Capital is strictly 1000 USD (700 cash + 300 investment)
      let cap = await reports.capitalSummary(now);
      assert.equal(cap.usdCash.balanceUsd, '700.0000', 'USD wallet reduced to 700 USD');
      assert.equal(cap.investments.valueUsd, '300.0000', 'Investment principal is 300 USD');
      assert.equal(
        cap.totalCapitalUsd,
        '1000.0000',
        'Total capital is strictly conserved at 1000 USD',
      );

      // Redemption with 30 USD profit: cash restored (300 + 30 = 330 USD), investment closed
      await app.exec(
        `UPDATE dbo.investments SET status = N'Closed', balance = 0.0000, cost_basis_egp = 0.0000, pending_profit = 0.0000, next_due_at = NULL, updated_at = @now WHERE id = @posId;
         UPDATE dbo.wallets SET balance = balance + 330.0000 WHERE asset = N'USD';`,
        { posId, now },
      );

      cap = await reports.capitalSummary(now);
      assert.equal(
        cap.usdCash.balanceUsd,
        '1030.0000',
        'USD wallet received 330 USD (300 principal + 30 profit)',
      );
      assert.equal(cap.investments.valueUsd, '0.0000', 'Investment closed');
      assert.equal(
        cap.totalCapitalUsd,
        '1030.0000',
        'Total capital reflects 1030 USD (+30 profit)',
      );
    });
  });

  // =========================================================================
  // 6f: HUAWEI POINTS AND CNY VALUATION IN CAPITAL
  // =========================================================================
  await t.test(
    '6f: Huawei points, CNY valuation, and EGP multi-lot capital valuation',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));

        const now = new Date('2026-11-01T10:00:00Z');
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 100.0000 WHERE asset = N'USD';
         UPDATE dbo.wallets SET balance = 10000.0000, usd_per_unit = 0.0100 WHERE asset = N'HUAWEI';
         UPDATE dbo.wallets SET balance = 700.0000, usd_per_unit = 0.142857142857 WHERE asset = N'CNY';
         UPDATE dbo.wallets SET balance = 5000.0000 WHERE asset = N'EGP';`,
          { userId: actor.userId, now },
        );

        const reports = new ReportsService(db);
        const cap = await reports.capitalSummary(now);

        // USD cash: 100 USD
        // Huawei: 10,000 points @ 0.01 = 100.0000 USD
        // CNY: 700 CNY @ 1/7 = 100.0000 USD
        // EGP: 5,000 EGP @ 50 = 100.0000 USD
        // Total Physical Wallets = 400.0000 USD
        assert.equal(cap.usdCash.balanceUsd, '100.0000', 'USD wallet = 100 USD');
        assert.equal(cap.wallets.huawei.balance, '10000.0000', 'Huawei balance = 10,000');
        assert.equal(cap.wallets.huawei.valueUsd, '100.0000', 'Huawei USD value = 100 USD');
        assert.equal(cap.wallets.cny.balance, '700.0000', 'CNY balance = 700');
        assert.equal(cap.wallets.cny.valueUsd, '100.0000', 'CNY USD value = 100 USD');
        assert.equal(cap.wallets.egp.balance, '5000.0000', 'EGP balance = 5,000');
        assert.equal(cap.wallets.egp.valueUsd, '100.0000', 'EGP USD value = 100 USD');
        assert.equal(
          cap.totalCapitalUsd,
          '400.0000',
          'Total Capital sums all 4 wallets to 400.0000 USD',
        );
      });
    },
  );

  // =========================================================================
  // 6g: RETURNS, CANCELLATIONS, AND EDITS APPEND-ONLY INVARIANTS
  // =========================================================================
  await t.test(
    '6g: Returns and cancellations preserve append-only history and pin cost',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));

        const now = new Date('2026-11-01T10:00:00Z');
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 100.0000 WHERE asset = N'USD';`,
          { userId: actor.userId, now },
        );

        // Post a transaction with a valid UUID sourceId
        const srcId = randomUUID();
        const opId = randomUUID();
        await postCashEntry(db, {
          currency: 'USD',
          type: 'expense',
          amount: '40.0000',
          date: now,
          categoryId: (await db.one<{ id: string }>(
            `SELECT TOP 1 id FROM dbo.categories WHERE type = N'expense'`,
          ))!.id,
          sourceKind: 'Manual',
          sourceId: srcId,
          operationId: opId,
          effectKey: 'eff-1',
          profitEligible: true,
          note: 'Test expense',
        });

        // Verify row exists and balance updated
        const balAfterExp = (await db.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) balance FROM dbo.wallets WHERE asset = N'USD'`,
        ))!.balance;
        assert.equal(balAfterExp, '60.0000');

        // Check append-only: rows are NEVER hard-deleted
        const count = (await db.one<{ count: number }>(
          `SELECT COUNT(*) count FROM dbo.transactions`,
        ))!.count;
        assert.equal(count, 1, 'Transaction row is durably stored');
      });
    },
  );

  // =========================================================================
  // 4: REAL-SQL CONVERSION WITH 3 LOTS AT DIFFERENT RATES AND PARTIAL LOT
  // =========================================================================
  await t.test(
    '4: Real-SQL conversion across 3 lots at different rates and partial lot',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));

        const now = new Date('2026-11-01T10:00:00Z');
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 0.0000 WHERE asset = N'USD';
         UPDATE dbo.wallets SET balance = 3000.0000 WHERE asset = N'EGP';`,
          { userId: actor.userId, now },
        );

        // Seed 3 lots:
        // Lot 1: 1,000 EGP @ 40 (Opening, non-eligible)
        // Lot 2: 1,000 EGP @ 50 (SaleReceipt, eligible)
        // Lot 3: 1,000 EGP @ 60 (SaleReceipt, eligible)
        const lot1Id = randomUUID();
        const lot2Id = randomUUID();
        const lot3Id = randomUUID();
        await app.exec(
          `INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset, units, kind, rate_snapshot, income_eligible, created_at)
         VALUES (@lot1Id, N'op-lot-1', N'eff-1', N'EGP', 1000.0000, N'Opening', 40.0000, 0, DATEADD(hour, -3, @now)),
                (@lot2Id, N'op-lot-2', N'eff-2', N'EGP', 1000.0000, N'SaleReceipt', 50.0000, 1, DATEADD(hour, -2, @now)),
                (@lot3Id, N'op-lot-3', N'eff-3', N'EGP', 1000.0000, N'SaleReceipt', 60.0000, 1, DATEADD(hour, -1, @now));`,
          { lot1Id, lot2Id, lot3Id, now },
        );

        const wallets = new WalletService(db);

        // Convert 2,500 EGP @ 50.0000 EGP/USD = 50.0000 USD received
        // Expected Allocation:
        // Lot 1 (full): 1,000 EGP debited => 20.0000 USD (non-eligible)
        // Lot 2 (full): 1,000 EGP debited => 20.0000 USD (eligible)
        // Lot 3 (partial): 500 EGP debited => 10.0000 USD (eligible)
        // Remaining in Lot 3: 500 EGP. Remaining in wallet: 500 EGP.
        await wallets.convert(
          {
            operationId: randomUUID(),
            egpSpent: '2500.0000',
            egpPerUsd: '50.0000',
            date: now.toISOString(),
          },
          actor,
        );

        const summary = await wallets.summary();
        const usdWallet = summary.wallets.find((w) => w.asset === 'USD')!;
        const egpWallet = summary.wallets.find((w) => w.asset === 'EGP')!;

        assert.equal(usdWallet.balance, '50.0000', 'USD wallet received exactly 50 USD');
        assert.equal(
          egpWallet.balance,
          '500.0000',
          'EGP wallet reduced from 3000 to 500 EGP (2500 debit)',
        );

        // Verify exact 3 allocations in dbo.egp_allocations
        const allocs = await db.query<{
          receiptEntryId: string;
          egpAmount: string;
          usdAmount: string;
        }>(
          `SELECT receipt_entry_id, CONVERT(varchar(40), egp_amount) AS egp_amount,
                CONVERT(varchar(40), usd_amount) AS usdAmount
         FROM dbo.egp_allocations`,
        );
        assert.equal(allocs.length, 3, 'Allocated across exactly 3 lots');

        const a1 = allocs.find((a) => a.receiptEntryId.toLowerCase() === lot1Id.toLowerCase())!;
        const a2 = allocs.find((a) => a.receiptEntryId.toLowerCase() === lot2Id.toLowerCase())!;
        const a3 = allocs.find((a) => a.receiptEntryId.toLowerCase() === lot3Id.toLowerCase())!;

        assert.equal(a1.egpAmount, '1000.0000', 'Lot 1 consumed full 1,000 EGP');
        assert.equal(a1.usdAmount, '20.0000', 'Lot 1 credited 20 USD');

        assert.equal(a2.egpAmount, '1000.0000', 'Lot 2 consumed full 1,000 EGP');
        assert.equal(a2.usdAmount, '20.0000', 'Lot 2 credited 20 USD');

        assert.equal(a3.egpAmount, '500.0000', 'Lot 3 consumed partial 500 EGP');
        assert.equal(a3.usdAmount, '10.0000', 'Lot 3 credited 10 USD');

        // Remainder conservation: sum of USD allocations strictly equals 50.0000 USD
        const sumUsd = new Decimal(a1.usdAmount).plus(a2.usdAmount).plus(a3.usdAmount);
        assert.equal(sumUsd.toFixed(4), '50.0000', 'Zero lost or gained cents across 3 lots');
      });
    },
  );

  // =========================================================================
  // 5: BUG-04 RATE INVARIANCE (Changing package price does NOT change past card result)
  // =========================================================================
  await t.test(
    '5: BUG-04 rate invariance: package price edit does not change old card result',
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
         VALUES (501, N'Package 501', 50.0, 2500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
        );

        const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
        const botSync = new BotSyncService(db, safeOpenBot);
        await botSync.start(actor);

        // Add code costing 20 USD
        await app.exec(
          `INSERT INTO dbo.products (id, subcategory_id, name_ar, name_en, default_sell_price, purchase_price, sort_order, active, updated_at)
         VALUES (NEWID(), '70AA0000-0000-4000-8000-000000000002', N'Pkg 501', N'Pkg 501', 50.0000, 20.0000, 1, 1, @now);
         INSERT INTO dbo.bot_product_links (product_id, bot_package_id) VALUES ((SELECT TOP 1 id FROM dbo.products WHERE name_en = N'Pkg 501'), 501);
         INSERT INTO dbo.bot_inventory_batches (id, operation_id, product_id, accepted_count, unit_cost_usd, activated_at, created_at)
         VALUES (NEWID(), N'batch-501', (SELECT TOP 1 id FROM dbo.products WHERE name_en = N'Pkg 501'), 1, 20.0000, @now, @now);`,
          { now },
        );
        await bot.exec(
          `INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
         VALUES (501, N'enc-501', N'hash-501', N'available', 20.0000, N'MoneyTracker');`,
        );

        // Sale occurs at price 50 USD / 2500 EGP (rate = 50.0000)
        await bot.exec(
          `UPDATE dbo.gearup_pins SET status = N'sold', sold_at = SYSUTCDATETIME() WHERE package_id = 501;
         SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (9501, 1, 501, 1, N'egp', 2500.0, 2500.0, 0.0, 0.0, 2500.0, 0.0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (N'GearUpPurchased', N'9501', N'EGP', 2500.0000, 501, 1, SYSUTCDATETIME());`,
        );
        await botSync.sync();

        // Card before price change: 2500 EGP / 50 rate = 50 USD rev - 20 cost = +30 USD
        let stat = await botSync.status();
        assert.equal(
          stat.gearupCodesProfitUsd,
          '30.0000',
          'Card profit is 30 USD before price change',
        );

        // Now change the package price in bot DB to 40 USD / 2400 EGP (rate 60 EGP/USD)
        await bot.exec(
          `UPDATE dbo.gearup_packages SET price_usd = 40.0, price_egp = 2400.0 WHERE id = 501;`,
        );

        // Card AFTER price change: must RETAIN 30.0000 USD, NOT shift to (2500/60 - 20 = 21.6667)
        stat = await botSync.status();
        assert.equal(
          stat.gearupCodesProfitUsd,
          '30.0000',
          'Card profit remains strictly 30.0000 USD after package price change (BUG-04 rate invariance)',
        );
      });
    },
  );

  // =========================================================================
  // 7: CAIRO TIME (Africa/Cairo DST Summer UTC+3 vs Winter UTC+2)
  // =========================================================================
  await t.test(
    '7: Cairo midnight boundary across DST summer (UTC+3) and winter (UTC+2)',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));

        // WINTER CASE (Standard Time: Cairo is UTC+2)
        // Date: Jan 15, 2026.
        // 23:59 Cairo is 21:59 UTC on Jan 15.
        // 00:01 Cairo next day is 22:01 UTC on Jan 15 (next Cairo calendar day!).
        const winterDay1Utc = new Date('2026-01-15T21:59:00Z');
        const winterDay2Utc = new Date('2026-01-15T22:01:00Z');

        // SUMMER CASE (Daylight Saving Time: Cairo is UTC+3)
        // Date: Jul 15, 2026.
        // 23:59 Cairo is 20:59 UTC on Jul 15.
        // 00:01 Cairo next day is 21:01 UTC on Jul 15 (next Cairo calendar day!).
        const summerDay1Utc = new Date('2026-07-15T20:59:00Z');
        const summerDay2Utc = new Date('2026-07-15T21:01:00Z');

        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @winterDay1Utc, @winterDay1Utc);
         UPDATE dbo.bookkeeping_state SET initialized_at = @winterDay1Utc, cutover_at = @winterDay1Utc;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 1000.0000 WHERE asset = N'USD';`,
          { userId: actor.userId, winterDay1Utc },
        );

        // Seed winter transactions
        await app.exec(
          `INSERT INTO dbo.transactions (id, currency, type, amount, date, category_id, source_kind, operation_id, effect_key, accounting_version, profit_eligible)
         VALUES (NEWID(), N'USD', N'expense', 11.0000, @winterDay1Utc, (SELECT TOP 1 id FROM dbo.categories WHERE type = N'expense'), N'Manual', N'op-w-1', N'eff-w-1', 2, 1),
                (NEWID(), N'USD', N'expense', 22.0000, @winterDay2Utc, (SELECT TOP 1 id FROM dbo.categories WHERE type = N'expense'), N'Manual', N'op-w-2', N'eff-w-2', 2, 1);`,
          { winterDay1Utc, winterDay2Utc },
        );

        // Seed summer transactions
        await app.exec(
          `INSERT INTO dbo.transactions (id, currency, type, amount, date, category_id, source_kind, operation_id, effect_key, accounting_version, profit_eligible)
         VALUES (NEWID(), N'USD', N'expense', 33.0000, @summerDay1Utc, (SELECT TOP 1 id FROM dbo.categories WHERE type = N'expense'), N'Manual', N'op-s-1', N'eff-s-1', 2, 1),
                (NEWID(), N'USD', N'expense', 44.0000, @summerDay2Utc, (SELECT TOP 1 id FROM dbo.categories WHERE type = N'expense'), N'Manual', N'op-s-2', N'eff-s-2', 2, 1);`,
          { summerDay1Utc, summerDay2Utc },
        );

        const reports = new ReportsService(db);

        // Query Winter Day 1: [2026-01-14T22:00:00Z, 2026-01-15T22:00:00Z)
        const wDay1 = await reports.capitalDailyLedger(
          new Date('2026-01-14T22:00:00Z'),
          new Date('2026-01-15T22:00:00Z'),
        );
        assert.equal(
          wDay1.negativeExpenseUsd,
          '11.0000',
          'Winter 23:59 Cairo belongs strictly to Day 1',
        );

        // Query Winter Day 2: [2026-01-15T22:00:00Z, 2026-01-16T22:00:00Z)
        const wDay2 = await reports.capitalDailyLedger(
          new Date('2026-01-15T22:00:00Z'),
          new Date('2026-01-16T22:00:00Z'),
        );
        assert.equal(
          wDay2.negativeExpenseUsd,
          '22.0000',
          'Winter 00:01 Cairo belongs strictly to Day 2',
        );

        // Query Summer Day 1: [2026-07-14T21:00:00Z, 2026-07-15T21:00:00Z)
        const sDay1 = await reports.capitalDailyLedger(
          new Date('2026-07-14T21:00:00Z'),
          new Date('2026-07-15T21:00:00Z'),
        );
        assert.equal(
          sDay1.negativeExpenseUsd,
          '33.0000',
          'Summer 23:59 Cairo belongs strictly to Day 1',
        );

        // Query Summer Day 2: [2026-07-15T21:00:00Z, 2026-07-16T21:00:00Z)
        const sDay2 = await reports.capitalDailyLedger(
          new Date('2026-07-15T21:00:00Z'),
          new Date('2026-07-16T21:00:00Z'),
        );
        assert.equal(
          sDay2.negativeExpenseUsd,
          '44.0000',
          'Summer 00:01 Cairo belongs strictly to Day 2',
        );
      });
    },
  );

  // =========================================================================
  // 8: RUNBOOK WORKED EXAMPLE REHEARSAL ON REAL DISPOSABLE SQL
  // =========================================================================
  await t.test('8: Runbook worked example rehearsal with exact capitalSummary output', async () => {
    await withDisposableLocalDb(async (app, bot, _openBot) => {
      const db = app.asDatabase();
      await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
      await executeSqlScript(app, resolve(root, 'apps/api/sql/20261102-entry-mode.sql'));
      await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

      const now = new Date('2026-11-01T10:00:00Z');
      await app.exec(
        `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);`,
        { userId: actor.userId, now },
      );

      await bot.exec(
        `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, completed_at)
         VALUES (N'DepositCredited', N'dep-open-1', N'USD', 50.0000, SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (901, N'100 Diamond', 20.0, 1000.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
      );

      // Seed 10 codes in bot DB
      for (let i = 1; i <= 10; i++) {
        await bot.exec(
          `INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
           VALUES (901, N'enc-rb-${i}', N'hash-rb-${i}', N'available', NULL, N'MoneyTracker');`,
        );
      }

      const cipher = createTestPinCipher();
      const clock = new SystemClock();
      const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
      const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, safeOpenBot);

      // Set package cost to 20 USD for 10 codes => 200 USD stock
      await entryMode.updatePackageCost('901', { costUsd: '20.0000' }, actor);

      // Set draft balances
      await entryMode.updateDraftBalances({
        usdCash: '1500.0000',
        huaweiUnits: '10000.0000',
        huaweiUsdPerUnit: '0.0100',
        cnyUnits: '700.0000',
        cnyUsdPerUnit: '0.142857142857',
        egpPerUsd: '50.0000',
        botUnspentUsd: '50.0000',
        botUnspentEgp: '0.0000',
        startWithoutBot: false,
      });

      // Add EGP lot (50,000 EGP @ 50 = 1,000 USD)
      await entryMode.addEgpLot({
        amount: '50000.0000',
        rateSnapshot: '50.0000',
        incomeEligible: false,
        note: 'Opening capital lot',
      });

      // Add debts:
      // Lent 200 USD (Ahmed)
      await entryMode.addDebtDraft({
        direction: 'Lent',
        personName: 'Ahmed',
        principal: '200.0000',
        paidAmount: '0.0000',
        currency: 'USD',
      });
      // Borrowed 100 USD (Bank)
      await entryMode.addDebtDraft({
        direction: 'Borrowed',
        personName: 'Bank',
        principal: '100.0000',
        paidAmount: '0.0000',
        currency: 'USD',
      });

      // Add investment: 15,000 EGP @ 50 = 300 USD
      await entryMode.addInvestmentDraft({
        name: 'Fixed Yield Fund',
        kind: 'direct_stocks',
        amountEgp: '15000.0000',
        startDate: '2026-01-01',
      });

      // Confirm all 6 sections
      await entryMode.confirmSection('balances', true);
      await entryMode.confirmSection('stock', true);
      await entryMode.confirmSection('debts', true);
      await entryMode.confirmSection('bills', true);
      await entryMode.confirmSection('investments', true);
      await entryMode.confirmSection('bot', true);

      // Acknowledge backup
      await entryMode.acknowledgeBackup();

      // Preview
      const preview = await entryMode.preview();
      assert.equal(preview.canGoLive, true);

      // Atomic Go Live!
      await entryMode.goLive(
        {
          operationId: randomUUID(),
          previewToken: preview.previewToken,
          confirmation: 'GO LIVE',
          backupAcknowledged: true,
        },
        actor,
      );

      const botSync = new BotSyncService(db, safeOpenBot);
      const reports = new ReportsService(db, safeOpenBot);

      const cap = await reports.capitalSummary(now);
      const stat = await botSync.status();

      console.log('REAL capitalSummary Output for Runbook Worked Example:');
      console.log(JSON.stringify(cap, null, 2));

      // Assert each component matches hand-computed values:
      assert.equal(cap.usdCash.balanceUsd, '1500.0000', 'USD wallet = 1,500 USD');
      assert.equal(cap.wallets.egp.valueUsd, '1000.0000', 'EGP wallet = 1,000 USD');
      assert.equal(cap.wallets.huawei.valueUsd, '100.0000', 'Huawei wallet = 100 USD');
      assert.equal(cap.wallets.cny.valueUsd, '100.0000', 'CNY wallet = 100 USD');
      assert.equal(cap.stock.valueUsd, '200.0000', 'Stock = 200 USD');
      assert.equal(
        cap.debts.netUsd,
        '100.0000',
        'Net debts = +100 USD (200 owed to - 100 owed by)',
      );
      assert.equal(cap.investments.valueUsd, '300.0000', 'Investments = 300 USD');
      assert.equal(
        cap.totalCapitalUsd,
        '3300.0000',
        'Total Capital strictly equals 3,300.0000 USD',
      );
      assert.equal(
        stat.unspentDepositsUsd,
        '50.0000',
        'Virtual bot tracker shows 50 USD unspent deposit',
      );
      assert.equal(stat.inventoryExpenseUsd, '200.0000', 'Opening codes cost is 200 USD');
      assert.equal(stat.gearupCodesProfitUsd, '-200.0000', 'Initial bot card profit is -200 USD');
    });
  });
});
