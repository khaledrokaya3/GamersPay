import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';
import { ReportsService } from '../src/modules/reports/reports.service.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';
import { EntryModeService } from '../src/modules/entry-mode/entry-mode.service.js';
import { SystemClock } from '../src/shared-kernel/clock.js';
import { createTestPinCipher } from './helpers/fixtures.js';
import type { EnvService } from '../src/config/env.service.js';
import type { Actor } from '../src/shared/commerce.js';

process.env.NODE_ENV = 'test';
const root = resolve(__dirname, '../../..');
const actor: Actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };

async function executeSqlScript(sql: LocalDb, filePath: string) {
  const content = await readFile(filePath, 'utf8');
  for (const batch of content.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
    if (batch.trim()) await sql.exec(batch);
  }
}

test(
  'AUDIT REPRODUCTION: Bot Customer Deposits & Total Capital Double Counting',
  {
    skip:
      process.env.RUN_LOCALDB_BOT_TESTS !== '1'
        ? 'Set RUN_LOCALDB_BOT_TESTS=1 to run disposable LocalDB audit tests'
        : false,
    timeout: 360_000,
  },
  async (t) => {
    // Subtest 1: Live cycle with New Deposit & Sale (Owner scenario 8)
    // Expected numbers:
    // - Step 1: Wallet starts at 20 USD -> add code cost 20 USD -> wallet 0, stock 20 -> Capital = 20, Card = -20
    // - Step 2: Customer deposit 50 USD -> wallet 50, stock 20 -> Capital = 70, Card = -20
    // - Step 3: Customer buys code for 50 USD -> code sold, stock 0, wallet 50 -> Capital = 50, Card = +30
    await t.test(
      'Scenario 1: Live cycle - Total Capital must NOT double-count bot deposit cash',
      async () => {
        await withDisposableLocalDb(async (app, bot, _openBot) => {
          const db = app.asDatabase();
          await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
          await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

          // Seed owner user
          await app.exec(
            `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
             VALUES (@userId, N'owner', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME())`,
            { userId: actor.userId },
          );

          // GearUp game & subcategory are already seeded by DATABASE_SCHEMA.sql
          const subcategoryId = '70AA0000-0000-4000-8000-000000000002';
          const productId = randomUUID();
          const botPackageId = 101;

          await app.exec(
            `INSERT INTO dbo.products (id, subcategory_id, name_ar, name_en, default_sell_price, purchase_price, sort_order, active, updated_at)
             VALUES (@productId, @subcategoryId, N'باقة 50', N'Package 50', 50.0000, 20.0000, 1, 1, SYSUTCDATETIME());
             INSERT INTO dbo.bot_product_links (product_id, bot_package_id)
             VALUES (@productId, @botPackageId);`,
            { subcategoryId, productId, botPackageId },
          );

          // Seed bot package in bot database
          await bot.exec(
            `INSERT INTO dbo.users (id) VALUES (1);
             SET IDENTITY_INSERT dbo.gearup_packages ON;
             INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active)
             VALUES (@botPackageId, N'Package 50', 50.0, 2500.0, 1);
             SET IDENTITY_INSERT dbo.gearup_packages OFF;
             INSERT INTO dbo.integration_contract (component, version, ready)
             VALUES (N'MoneyTrackerGearUp', 1, 1);`,
            { botPackageId },
          );

          const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
          const reports = new ReportsService(db, safeOpenBot);
          const botSync = new BotSyncService(db, safeOpenBot);

          // Set system to LIVE
          const cutover = new Date('2026-11-01T00:00:00Z');
          await app.exec(
            `UPDATE dbo.bookkeeping_state SET initialized_at = @cutover, cutover_at = @cutover WHERE singleton_key = N'singleton'`,
            { cutover },
          );

          // Start bot integration
          await botSync.start(actor);

          // Step 1: Add code to bot DB at cost 20 USD (stock value = 20)
          // In real life, wallet starts at 20 and is spent on code -> wallet 0, stock 20 -> capital 20
          await app.exec(
            `UPDATE dbo.wallets SET balance = 0.0000 WHERE asset = N'USD';
             UPDATE dbo.bot_integration_state SET opening_stock_cost_usd = 20.0000 WHERE id = 1;`,
          );
          await bot.exec(
            `INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
             VALUES (@botPackageId, N'enc-pin-1', N'hash-pin-1', N'available', 20.0000, N'MoneyTracker');`,
            { botPackageId },
          );

          let cap = await reports.capitalSummary();
          let botStatus = await botSync.status();
          assert.equal(cap.stock.valueUsd, '20.0000', 'Stock value should be 20 USD');
          assert.equal(cap.usdCash.balanceUsd, '0.0000', 'USD wallet should be 0 USD');
          assert.equal(cap.totalCapitalUsd, '20.0000', 'Total Capital should be 20 USD');
          assert.equal(botStatus.gearupCodesProfitUsd, '-20.0000', 'Bot card should be -20 USD');

          // Step 2: New bot customer deposit of 50 USD
          // Real wallet receives 50 USD cash immediately.
          // Total Capital should be: 0 (starting cash) + 50 (deposit cash) + 20 (stock) = 70 USD
          await bot.exec(
            `SET IDENTITY_INSERT dbo.deposits ON;
             INSERT INTO dbo.deposits (id, user_id, method, amount, status, currency)
             VALUES (1001, 1, N'manual', 50.0000, N'confirmed', N'usd');
             SET IDENTITY_INSERT dbo.deposits OFF;
             INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, completed_at)
             VALUES (N'DepositCredited', N'1001', N'USD', 50.0000, SYSUTCDATETIME());`,
          );
          await botSync.sync();

          cap = await reports.capitalSummary();
          botStatus = await botSync.status();
          assert.equal(
            botStatus.unspentDepositsUsd,
            '50.0000',
            'Bot tracker records 50 USD unspent deposit',
          );

          // Verify wallet has the 50 USD cash
          assert.equal(cap.usdCash.balanceUsd, '50.0000', 'USD wallet received 50 USD deposit');

          // CRITICAL ASSERTION:
          // Capital must be 70.0000 USD (Stock 20 + Wallet 50).
          // If the system double-counts deposit via BotUnspentDepositsUsd, this fails with 120.0000!
          assert.equal(
            cap.totalCapitalUsd,
            '70.0000',
            'CRITICAL: Total Capital MUST be 70 USD (wallet 50 + stock 20). No double counting of unspent bot deposits!',
          );

          // Step 3: Customer buys code for 50 USD
          // Code is marked sold in bot, stock drops from 20 to 0. Real wallet remains 50 USD.
          // Capital should fall to 50 USD (Wallet 50 + Stock 0).
          // Bot card should become +30 USD (-20 cost + 50 sale).
          await bot.exec(
            `SET IDENTITY_INSERT dbo.gearup_purchases ON;
             INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status)
             VALUES (2001, 1, @botPackageId, 1, N'USD', 50.0000, 50.0000, 50.0000, 0.0000, 0.0000, 0.0000, N'completed');
             SET IDENTITY_INSERT dbo.gearup_purchases OFF;
             UPDATE dbo.gearup_pins SET status = N'sold', sold_at = SYSUTCDATETIME(), purchase_id = 2001 WHERE package_id = @botPackageId;
             INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, package_id, quantity, completed_at)
             VALUES (N'GearUpPurchased', N'2001', N'USD', 50.0000, @botPackageId, 1, SYSUTCDATETIME());`,
            { botPackageId },
          );
          await botSync.sync();

          cap = await reports.capitalSummary();
          botStatus = await botSync.status();

          assert.equal(cap.stock.valueUsd, '0.0000', 'Stock value should be 0 USD after sale');
          assert.equal(cap.usdCash.balanceUsd, '50.0000', 'USD wallet remains 50 USD');
          assert.equal(botStatus.gearupCodesProfitUsd, '30.0000', 'Bot card should be +30 USD');

          // CRITICAL ASSERTION:
          // Capital must be 50.0000 USD (Wallet 50 + Stock 0).
          // If the system adds BotPurchasesRevenueUsd, this fails with 100.0000!
          assert.equal(
            cap.totalCapitalUsd,
            '50.0000',
            'CRITICAL: Total Capital MUST be 50 USD (wallet 50 + stock 0). No double counting of bot sales revenue!',
          );
        });
      },
    );

    // Subtest 2: Opening Deposit Case (Owner scenario 9)
    // Expected numbers:
    // - Opening wallet USD: 50 (old customer deposit already inside)
    // - Opening stock: 1 code at cost 20
    // - Opening bot deposits: 50
    // - Expected opening Capital: 70 USD (wallet 50 + stock 20). Zero profit.
    // - After sale: Card +30 USD, Capital drops by 20 to 50 USD with NO profit line in capital.
    await t.test(
      'Scenario 2: Opening bot deposits must NOT double-count into Total Capital',
      async () => {
        await withDisposableLocalDb(async (app, bot, _openBot) => {
          const db = app.asDatabase();
          await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
          await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

          // Seed owner user
          await app.exec(
            `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
             VALUES (@userId, N'owner', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME())`,
            { userId: actor.userId },
          );

          const botPackageId = 101;
          await bot.exec(
            `SET IDENTITY_INSERT dbo.gearup_packages ON;
             INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active)
             VALUES (@botPackageId, N'Package 50', 50.0, 2500.0, 1);
             SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
            { botPackageId },
          );

          const cipher = createTestPinCipher();
          const clock = new SystemClock();
          const dummyEnv = {
            config: {
              pinEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
              pinHmacKey: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
            },
          } as unknown as EnvService;

          const openBot = async () => new LocalDb(bot.name).asDatabase();
          const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, openBot);

          // Seed bot DB: 1 available pin at cost 20, 1 customer with 50 USD balance
          await bot.exec(
            `INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
             VALUES (@botPackageId, N'enc-pin-2', N'hash-pin-2', N'available', 20.0000, N'MoneyTracker');
             INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, completed_at)
             VALUES (N'DepositCredited', N'open_dep_1', N'USD', 50.0000, '2026-10-30T00:00:00Z');`,
            { botPackageId },
          );

          // Draft entry mode data:
          // Opening USD cash = 50.0000 (contains the old deposit)
          // Opening bot unspent deposits = 50.0000
          await app.exec(
            `UPDATE dbo.entry_mode_balances
             SET usd_cash = 50.0000, bot_unspent_usd = 50.0000, bot_unspent_egp = 0.0000,
                 start_without_bot = 0, egp_per_usd = 50.0000,
                 updated_at = SYSUTCDATETIME()
             WHERE singleton_key = N'singleton';
             UPDATE dbo.entry_mode_status
             SET balances_confirmed = 1, stock_confirmed = 1, debts_confirmed = 1,
                 bills_confirmed = 1, investments_confirmed = 1, bot_confirmed = 1;`,
          );

          // Preview calculation
          const preview = await entryMode.preview();

          // CRITICAL ASSERTION:
          // Opening Total Capital must be 70.0000 USD (Cash 50 + Stock 20).
          // If preview adds botUnspentTotalUsd (50), this fails with 120.0000!
          assert.equal(
            preview.totalCapitalUsd,
            '70.0000',
            'CRITICAL: Entry Mode Preview Total Capital MUST be 70 USD (Cash 50 + Stock 20). Opening bot deposit must NOT be added on top of cash!',
          );
        });
      },
    );
  },
);
