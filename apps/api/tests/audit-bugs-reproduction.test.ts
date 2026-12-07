import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';
import { ReportsService } from '../src/modules/reports/reports.service.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';
import { EntryModeService } from '../src/modules/entry-mode/entry-mode.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import { SystemClock } from '../src/shared-kernel/clock.js';
import { createTestPinCipher, seedCommerceFixture } from './helpers/fixtures.js';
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
  'AUDIT REPRODUCTION: Bugs 2, 3, 4, 5, 6 and Package Cost Overwrite',
  {
    skip:
      process.env.RUN_LOCALDB_BOT_TESTS !== '1'
        ? 'Set RUN_LOCALDB_BOT_TESTS=1 to run disposable LocalDB audit tests'
        : false,
    timeout: 360_000,
  },
  async (t) => {
    // BUG-02 REPRODUCTION: Order Edit EGP refund double-deduction
    await t.test('BUG-02 REPRODUCTION: Order Edit EGP refund double deduction', async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));

        // Seed owner and cutover
        const cutover = new Date(Date.now() - 3600000);
        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
             VALUES (@userId, N'owner', N'test-hash', @cutover, @cutover);
             UPDATE dbo.bookkeeping_state SET initialized_at = @cutover, cutover_at = @cutover;
             UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;`,
          { userId: actor.userId, cutover },
        );

        const f = await seedCommerceFixture(db);
        const mySubId = randomUUID();
        const myProductId = randomUUID();
        await app.exec(
          `INSERT INTO dbo.subcategories (id, game_id, name_ar, name_en, fulfillment_kind, purchase_asset, sort_order, active, updated_at)
             VALUES (@mySubId, @gameId, N'TopUp', N'TopUp', N'TopUp', N'HUAWEI', 1, 1, @now);
             INSERT INTO dbo.products (id, subcategory_id, name_ar, name_en, default_sell_price, purchase_price, sort_order, active, updated_at)
             VALUES (@myProductId, @mySubId, N'TopUp 500', N'TopUp 500', 10.0000, 4.0000, 1, 1, @now);`,
          { mySubId, myProductId, gameId: f.gameId, now },
        );

        const cipher = createTestPinCipher();
        const wallets = new WalletService(db);
        const orders = new OrdersService(db, cipher, wallets);

        // Seed wallets starting balances and rates
        await app.exec(
          `UPDATE dbo.wallets SET balance = 10000.0000, usd_per_unit = 0.140000000000 WHERE asset = N'HUAWEI';
             UPDATE dbo.wallets SET balance = 1000.0000, usd_per_unit = 0.140000000000 WHERE asset = N'CNY';
             UPDATE dbo.wallets SET balance = 0.0000, usd_per_unit = 0.020000000000 WHERE asset = N'EGP';`,
        );

        // Create an EGP order for 500 EGP, fully paid (wallet balance becomes +500)
        const draft = {
          operationId: randomUUID(),
          date: now.toISOString(),
          saleCurrency: 'EGP' as const,
          fullyPaid: true,
          customerName: 'Customer 1',
          contactId: f.customerId,
          lines: [
            { source: 'TopUp' as const, productId: myProductId, quantity: 1, costUsd: '4.0000' },
          ],
          warningDays: 3,
        };
        const quote = await orders.preview(draft);
        const created = await orders.create(
          { ...draft, expectedPricingToken: quote.pricingToken },
          actor,
        );

        let egpBal = (await wallets.summary()).wallets.find((w) => w.asset === 'EGP')!.balance;
        assert.equal(egpBal, '500.0000', 'Wallet should have +500 EGP from order payment');

        // Edit order: reduce price from 500 to 300 EGP -> refund of 200 EGP to customer
        // EGP wallet balance should become: 500 - 200 = 300 EGP.
        const detail = await orders.detail(created.id, { page: 1, pageSize: 10 });
        await orders.edit(
          created.id,
          {
            operationId: randomUUID(),
            expectedStateToken: detail.editStateToken!,
            date: now.toISOString(),
            totalSellPrice: '300.00',
            lineCosts: [],
            paidDifference: false,
            refundConfirmed: true,
          },
          actor,
        );

        egpBal = (await wallets.summary()).wallets.find((w) => w.asset === 'EGP')!.balance;

        // CRITICAL ASSERTION:
        // Expected wallet balance: 300.0000 EGP (500 - 200).
        // BUG: postCashEntry subtracts 200, then order-adjustments.ts:444 subtracts 200 again -> balance becomes 100.0000!
        assert.equal(
          egpBal,
          '300.0000',
          'CRITICAL BUG-02: EGP wallet balance must be 300 EGP (500 - 200 refund). Double deduction causes 100 EGP!',
        );
      });
    });

    // BUG-03 REPRODUCTION: Bot EGP Deposit double crediting
    await t.test('BUG-03 REPRODUCTION: Bot EGP deposit double crediting', async () => {
      await withDisposableLocalDb(async (app, bot) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

        const now = new Date('2026-11-01T00:00:00Z');
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
             VALUES (@userId, N'owner', N'test-hash', @now, @now);
             UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;`,
          { userId: actor.userId, now },
        );

        await bot.exec(
          `INSERT INTO dbo.users (id) VALUES (1);
             INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);`,
        );

        const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
        const botSync = new BotSyncService(db, safeOpenBot);
        const wallets = new WalletService(db);
        await botSync.start(actor);

        // Initial EGP wallet balance = 0.0000
        await app.exec(`UPDATE dbo.wallets SET balance = 0.0000 WHERE asset = N'EGP'`);

        // Deposit 1,000 EGP via bot
        await bot.exec(
          `SET IDENTITY_INSERT dbo.deposits ON;
             INSERT INTO dbo.deposits (id, user_id, method, amount, status, currency)
             VALUES (3001, 1, N'manual', 1000.0000, N'confirmed', N'egp');
             SET IDENTITY_INSERT dbo.deposits OFF;
             INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, completed_at)
             VALUES (N'DepositCredited', N'3001', N'EGP', 1000.0000, SYSUTCDATETIME());`,
        );
        await botSync.sync();

        const egpBal = (await wallets.summary()).wallets.find((w) => w.asset === 'EGP')!.balance;

        // CRITICAL ASSERTION:
        // Expected wallet balance: 1000.0000 EGP.
        // BUG: postCashEntry adds 1000, then bot-sync.service.ts:609 adds 1000 again -> balance becomes 2000.0000!
        assert.equal(
          egpBal,
          '1000.0000',
          'CRITICAL BUG-03: EGP wallet balance must be 1000 EGP. Double crediting causes 2000 EGP!',
        );

        // USD deposit verification: must credit USD wallet exactly once
        await app.exec(`UPDATE dbo.wallets SET balance = 0.0000 WHERE asset = N'USD'`);
        await bot.exec(
          `SET IDENTITY_INSERT dbo.deposits ON;
             INSERT INTO dbo.deposits (id, user_id, method, amount, status, currency)
             VALUES (3002, 1, N'manual', 100.0000, N'confirmed', N'usd');
             SET IDENTITY_INSERT dbo.deposits OFF;
             INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, completed_at)
             VALUES (N'DepositCredited', N'3002', N'USD', 100.0000, SYSUTCDATETIME());`,
        );
        await botSync.sync();
        const usdBal = (await wallets.summary()).wallets.find((w) => w.asset === 'USD')!.balance;
        assert.equal(usdBal, '100.0000', 'USD wallet balance must be 100 USD (credited once)');
      });
    });

    // BUG-04 REPRODUCTION: Bot Sale EGP conversion uses live rate instead of sale rate
    await t.test(
      'BUG-04 REPRODUCTION: Bot Sale EGP conversion changes retroactively when live rate changes',
      async () => {
        await withDisposableLocalDb(async (app, bot) => {
          const db = app.asDatabase();
          await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
          await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

          const now = new Date('2026-11-01T00:00:00Z');
          await app.exec(
            `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
             VALUES (@userId, N'owner', N'test-hash', @now, @now);
             UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
             UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000 WHERE singleton_key = 'singleton';`,
            { userId: actor.userId, now },
          );

          const botPackageId = 102;
          await bot.exec(
            `INSERT INTO dbo.users (id) VALUES (1);
             INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
             SET IDENTITY_INSERT dbo.gearup_packages ON;
             INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active)
             VALUES (@botPackageId, N'Package EGP 500', 10.0, 500.0, 1);
             SET IDENTITY_INSERT dbo.gearup_packages OFF;
             INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
             VALUES (@botPackageId, N'enc-p4', N'hash-p4', N'available', 20.0000, N'MoneyTracker');`,
            { botPackageId },
          );

          await app.exec(
            `UPDATE dbo.bot_integration_state SET opening_stock_cost_usd = 20.0000 WHERE id = 1`,
          );

          const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
          const botSync = new BotSyncService(db, safeOpenBot);
          await botSync.start(actor);

          // Sale: Package sold for 500 EGP at rate 50 EGP/USD = 10 USD revenue.
          // Acquisition cost was 20 USD.
          // Expected card profit: 10 - 20 = -10.0000 USD.
          await bot.exec(
            `SET IDENTITY_INSERT dbo.gearup_purchases ON;
             INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status)
             VALUES (4001, 1, @botPackageId, 1, N'EGP', 500.0000, 500.0000, 0.0000, 0.0000, 500.0000, 0.0000, N'completed');
             SET IDENTITY_INSERT dbo.gearup_purchases OFF;
             UPDATE dbo.gearup_pins SET status = N'sold', sold_at = SYSUTCDATETIME(), purchase_id = 4001 WHERE package_id = @botPackageId;
             INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, package_id, quantity, completed_at)
             VALUES (N'GearUpPurchased', N'4001', N'EGP', 500.0000, @botPackageId, 1, SYSUTCDATETIME());`,
            { botPackageId },
          );
          await botSync.sync();

          let status = await botSync.status();
          assert.equal(
            status.gearupCodesProfitUsd,
            '-10.0000',
            'Profit should be -10 USD at 50 rate',
          );

          // Now live exchange rate changes from 50 to 100 EGP/USD:
          await app.exec(
            `UPDATE dbo.exchange_settings SET egp_per_usd = 100.0000 WHERE singleton_key = 'singleton'`,
          );

          status = await botSync.status();

          // CRITICAL ASSERTION:
          // The sold code was sold at 50 EGP/USD. Historical profit should remain -10.0000 USD!
          // BUG: botSync.status() uses current live rate (100) -> 500 EGP becomes 5 USD -> profit retroactively becomes -15.0000 USD!
          assert.equal(
            status.gearupCodesProfitUsd,
            '-10.0000',
            'CRITICAL BUG-04: Sold code profit must stay -10 USD using its sale rate, not drift to -15 USD with live rate!',
          );
        });
      },
    );

    // BUG-05 REPRODUCTION: Daily ledger double-counts bot sales margin into daily trading profit
    await t.test(
      'BUG-05 REPRODUCTION: Daily ledger leaks bot code sales into daily trading profit totals',
      async () => {
        await withDisposableLocalDb(async (app, bot) => {
          const db = app.asDatabase();
          await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
          await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

          const now = new Date('2026-11-01T00:00:00Z');
          await app.exec(
            `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
             VALUES (@userId, N'owner', N'test-hash', @now, @now);
             UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;`,
            { userId: actor.userId, now },
          );

          const botPackageId = 103;
          await bot.exec(
            `INSERT INTO dbo.users (id) VALUES (1);
             INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
             SET IDENTITY_INSERT dbo.gearup_packages ON;
             INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active)
             VALUES (@botPackageId, N'Package 50', 50.0, 2500.0, 1);
             SET IDENTITY_INSERT dbo.gearup_packages OFF;
             INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
             VALUES (@botPackageId, N'enc-p5', N'hash-p5', N'available', 20.0000, N'MoneyTracker');`,
            { botPackageId },
          );
          await app.exec(
            `UPDATE dbo.bot_integration_state SET opening_stock_cost_usd = 20.0000 WHERE id = 1`,
          );

          const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
          const botSync = new BotSyncService(db, safeOpenBot);
          const reports = new ReportsService(db, safeOpenBot);
          await botSync.start(actor);

          // A bot code is sold for 50 USD (deposit was already in wallet or pre-funded)
          await bot.exec(
            `SET IDENTITY_INSERT dbo.gearup_purchases ON;
             INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status)
             VALUES (5001, 1, @botPackageId, 1, N'USD', 50.0000, 50.0000, 50.0000, 0.0000, 0.0000, 0.0000, N'completed');
             SET IDENTITY_INSERT dbo.gearup_purchases OFF;
             UPDATE dbo.gearup_pins SET status = N'sold', sold_at = SYSUTCDATETIME(), purchase_id = 5001 WHERE package_id = @botPackageId;
             INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, package_id, quantity, completed_at)
             VALUES (N'GearUpPurchased', N'5001', N'USD', 50.0000, @botPackageId, 1, SYSUTCDATETIME());`,
            { botPackageId },
          );
          await botSync.sync();

          const from = new Date(Date.now() - 3600000);
          const to = new Date(Date.now() + 3600000);
          const ledger = await reports.capitalDailyLedger(from, to);

          // Owner Decision 5:
          // GearUp margin from bot sale is INFORMATION ONLY.
          // It counts as 0 in Total Capital and 0 in daily trading profit totals!
          // BUG: reports.service.ts:1354 takes revenueUsd - totalCostUsd (30) and adds it to positiveTotal!
          assert.equal(
            ledger.positiveProfitUsd,
            '0.0000',
            'CRITICAL BUG-05: Bot code sale margin must be 0.0000 in daily trading profit totals (info only)!',
          );
        });
      },
    );

    // BUG-06 REPRODUCTION: botSync.status() fallback double-expenses codes imported post-cutover
    await t.test(
      'BUG-06 REPRODUCTION: botSync.status() fallback double-expenses codes imported post-cutover',
      async () => {
        await withDisposableLocalDb(async (app, bot) => {
          const db = app.asDatabase();
          await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
          await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

          const now = new Date('2026-11-01T00:00:00Z');
          await app.exec(
            `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
             VALUES (@userId, N'owner', N'test-hash', @now, @now);
             UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
             UPDATE dbo.bot_integration_state SET opening_stock_cost_usd = 0.0000 WHERE id = 1;`,
            { userId: actor.userId, now },
          );

          const botPackageId = 104;
          const productId = randomUUID();
          await app.exec(
            `INSERT INTO dbo.products (id, subcategory_id, name_ar, name_en, default_sell_price, purchase_price, sort_order, active, updated_at)
             VALUES (@productId, '70AA0000-0000-4000-8000-000000000002', N'Pkg 104', N'Pkg 104', 50.0000, 20.0000, 1, 1, @now);
             INSERT INTO dbo.bot_product_links (product_id, bot_package_id) VALUES (@productId, @botPackageId);`,
            { productId, botPackageId, now },
          );

          await bot.exec(
            `INSERT INTO dbo.users (id) VALUES (1);
             INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
             SET IDENTITY_INSERT dbo.gearup_packages ON;
             INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active)
             VALUES (@botPackageId, N'Package 104', 50.0, 2500.0, 1);
             SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
            { botPackageId },
          );

          const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
          const botSync = new BotSyncService(db, safeOpenBot);
          await botSync.start(actor);

          // Post-cutover batch import: 1 code at cost $20.0000 USD
          await app.exec(
            `INSERT INTO dbo.bot_inventory_batches (id, operation_id, product_id, accepted_count, unit_cost_usd, activated_at, created_at)
             VALUES (NEWID(), N'batch-104', @productId, 1, 20.0000, SYSUTCDATETIME(), SYSUTCDATETIME());`,
            { productId },
          );
          await bot.exec(
            `INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
             VALUES (@botPackageId, N'enc-p6', N'hash-p6', N'available', 20.0000, N'MoneyTracker');`,
            { botPackageId },
          );

          const status = await botSync.status();

          // CRITICAL ASSERTION:
          // Total expense must be 20.0000 USD (the batch).
          // BUG: Because opening_stock_cost_usd was 0, status() fallback queries gearup_pins, sets openingStockCostUsd = 20, and adds batch 20 -> total expense becomes 40.0000!
          assert.equal(
            status.inventoryExpenseUsd,
            '20.0000',
            'CRITICAL BUG-06: Total inventory expense must be 20 USD. Fallback incorrectly doubles it to 40 USD!',
          );
        });
      },
    );

    // PACKAGE COST IN ENTRY MODE: Overwrite protection
    await t.test(
      'PACKAGE COST: Entry Mode updatePackageCost only prices unpriced codes unless confirmed',
      async () => {
        await withDisposableLocalDb(async (app, bot) => {
          const db = app.asDatabase();
          await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
          await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

          const botPackageId = 105;
          await bot.exec(
            `INSERT INTO dbo.users (id) VALUES (1);
             SET IDENTITY_INSERT dbo.gearup_packages ON;
             INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active)
             VALUES (@botPackageId, N'Package 105', 50.0, 2500.0, 1);
             SET IDENTITY_INSERT dbo.gearup_packages OFF;
             -- 5 codes with existing cost 15.0000, 5 codes with NO cost (NULL)
             INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
             VALUES (@botPackageId, N'c1', N'h1', N'available', 15.0000, N'BotAdmin'),
                    (@botPackageId, N'c2', N'h2', N'available', 15.0000, N'BotAdmin'),
                    (@botPackageId, N'c3', N'h3', N'available', 15.0000, N'BotAdmin'),
                    (@botPackageId, N'c4', N'h4', N'available', 15.0000, N'BotAdmin'),
                    (@botPackageId, N'c5', N'h5', N'available', 15.0000, N'BotAdmin'),
                    (@botPackageId, N'c6', N'h6', N'available', NULL, N'BotAdmin'),
                    (@botPackageId, N'c7', N'h7', N'available', NULL, N'BotAdmin'),
                    (@botPackageId, N'c8', N'h8', N'available', NULL, N'BotAdmin'),
                    (@botPackageId, N'c9', N'h9', N'available', NULL, N'BotAdmin'),
                    (@botPackageId, N'c10', N'h10', N'available', NULL, N'BotAdmin');`,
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

          const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
          const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, safeOpenBot);

          // Call updatePackageCost with cost 20.0000 without overwrite confirmation:
          // MUST update ONLY the 5 unpriced codes!
          const res = await entryMode.updatePackageCost(String(botPackageId), {
            costUsd: '20.0000',
          });

          // CRITICAL ASSERTION:
          // Updated count must be 5 (only codes with NULL cost).
          // CURRENT BEHAVIOR: Updates ALL 10 codes, overwriting the 5 existing codes without warning!
          assert.equal(
            res.updatedCount,
            5,
            'CRITICAL: updatePackageCost must update ONLY the 5 unpriced codes when overwrite is not confirmed!',
          );
        });
      },
    );
  },
);
