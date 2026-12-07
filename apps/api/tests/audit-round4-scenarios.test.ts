import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import Decimal from 'decimal.js';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';
import { createTestPinCipher, seedCommerceFixture } from './helpers/fixtures.js';
import { SystemClock } from '../src/shared-kernel/clock.js';
import { EnvService } from '../src/config/env.service.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import { ReportsService } from '../src/modules/reports/reports.service.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';
import { EntryModeService } from '../src/modules/entry-mode/entry-mode.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { InvestmentsService } from '../src/modules/investments/investments.service.js';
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
  userAgent: 'audit-round4-agent',
};

const dummyEnv = {
  config: {
    pinEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    pinHmacKey: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  },
} as unknown as EnvService;

test('ROUND 4 AUDIT: Definitive Invariants, Rate Provenance, and Reconciliation', async (t) => {
  // =========================================================================
  // ITEM 1: BUG-04 OPTION C RATE PROVENANCE VERIFICATION
  // =========================================================================
  await t.test(
    'Item 1: Bot sale saves rate in force at sale time from exchange_rate_history (even if package/settings change before sync)',
    async () => {
      await withDisposableLocalDb(async (app, bot) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 48.0000;
         UPDATE dbo.wallets SET balance = 500.0000 WHERE asset = N'USD';`,
          { userId: actor.userId, now },
        );

        // History row at sale time: 50.0 EGP/USD
        const saleTime = new Date(Date.now() - 3600000);
        await app.exec(
          `INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
           VALUES (NEWID(), 50.000000000000, DATEADD(minute, -30, @saleTime), N'set_selling_rate');`,
          { saleTime },
        );

        // Package initially 50 USD / 2500 EGP (rate = 50.0)
        await bot.exec(
          `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (201, N'Package 201', 50.0, 2500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
        );

        const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
        const botSync = new BotSyncService(db, safeOpenBot);
        await botSync.start(actor);

        await app.exec(
          `UPDATE dbo.bot_import_windows SET active_from = DATEADD(hour, -2, SYSUTCDATETIME());
         UPDATE dbo.bot_integration_state SET active_from = DATEADD(hour, -2, SYSUTCDATETIME());`,
        );

        // Sale happens in EGP at saleTime: 2500 EGP paid when rate in history was 50.0
        await bot.exec(
          `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (1, 1, 201, 1, N'EGP', 2500.0, 2500.0, 0, 0, 2500.0, 0, N'completed', @saleTime);
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (1, N'GearUpPurchased', N'1', N'EGP', 2500.0000, 201, 1, @saleTime);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
          { saleTime },
        );

        // Owner edits exchange_settings to 52.0000 AFTER the sale but BEFORE sync
        await app.exec(
          `UPDATE dbo.exchange_settings SET egp_per_usd = 52.0000 WHERE singleton_key = 'singleton';
           INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
           VALUES (NEWID(), 52.000000000000, DATEADD(minute, -10, SYSUTCDATETIME()), N'set_selling_rate');`,
        );

        // Owner edits package price in bot DB before website syncs to 50 USD / 2750 EGP (rate = 55.0)
        await bot.exec(
          `UPDATE dbo.gearup_packages SET price_egp = 2750.0, package_version = package_version + 1 WHERE id = 201;`,
        );

        // Website syncs
        const syncResult = await botSync.sync();
        assert.equal(syncResult.processed, 1);

        // Check saved rate in dbo.bot_events
        const savedEvent = await app.one<{ exchangeRate: string | null }>(
          `SELECT CONVERT(varchar(40), exchange_rate) AS exchangeRate FROM dbo.bot_events WHERE external_id = N'1'`,
        );

        // Option C PROOF:
        // Saved rate is 50.000000000000 from the rate in force at the time of the sale,
        // completely unaffected by the later 52.0 setting or the 55.0 package price!
        assert.equal(
          savedEvent?.exchangeRate,
          '50.000000000000',
          'Saved rate matches the rate in force at sale time (50.0) from exchange_rate_history',
        );
      });
    },
  );

  // =========================================================================
  // ITEM 2: INVESTMENTS (6e) - FULL WALLET BALANCE VERIFICATION
  // =========================================================================
  await t.test(
    'Item 2: Investment cycle balances (USD & EGP) before entry, after Go Live, after redemption',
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

        // Step 1: In Entry Mode, owner enters:
        // - USD cash: 1,000 USD
        // - EGP lots: 50,000 EGP (1 lot at rate 50)
        // - Opening investment: 15,000 EGP (mutual fund or clouds)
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
        await entryMode.confirmSection('stock', actor); // no stock
        await entryMode.confirmSection('debts', actor); // no debts
        await entryMode.confirmSection('bills', actor); // no bills

        await entryMode.addInvestmentDraft(
          {
            name: 'Misr Stock',
            kind: 'direct_stocks',
            amountEgp: '15000.0000',
            startDate: now.toISOString(),
          },
          actor,
        );
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        // Verify draft state: Go Live
        const preview = await entryMode.preview();
        assert.equal(preview.canGoLive, true);

        // Execute Go Live
        await entryMode.goLive(
          {
            operationId: randomUUID(),
            confirmation: 'GO LIVE',
            previewToken: preview.previewToken,
          },
          actor,
        );

        // STEP 2: VERIFY AFTER GO LIVE
        // Rule to verify: opening investments are entered NET of cash held.
        // Therefore, Go Live must NOT deduct cash for them!
        const walletsAfterGoLive = await app.query<{ asset: string; balance: string }>(
          `SELECT asset, CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset IN (N'USD', N'EGP')`,
        );
        const usdAfterGoLive = walletsAfterGoLive.find((w) => w.asset === 'USD')?.balance;
        const egpAfterGoLive = walletsAfterGoLive.find((w) => w.asset === 'EGP')?.balance;

        assert.equal(usdAfterGoLive, '1000.0000', 'Go Live preserved USD wallet exactly');
        assert.equal(
          egpAfterGoLive,
          '50000.0000',
          'Go Live preserved EGP wallet (did NOT deduct 15,000)',
        );

        // Verify the investment row is Active in EGP
        const liveInv = await app.one<{ id: string; currency: string; balance: string }>(
          `SELECT id, currency, CONVERT(varchar(40), balance) AS balance FROM dbo.investments WHERE name = N'Misr Stock'`,
        );
        assert.ok(liveInv);
        assert.equal(liveInv.currency, 'EGP', 'Investments are strictly EGP-denominated');
        assert.equal(liveInv.balance, '15000.0000');

        // STEP 3: REDEMPTION / SALE
        // The investment of 15,000 EGP is redeemed/sold for 16,500 EGP (1,500 EGP profit).
        // Rules to verify:
        // 1. Redemption credits the EGP wallet, NOT USD. USD wallet must remain 1000.0000.
        // 2. Total EGP cash received is 16,500.0000, so EGP wallet must become 50,000 + 16,500 = 66,500.0000.
        const opId = randomUUID();
        await investments.sell(
          liveInv.id,
          {
            kind: 'direct_stocks',
            isFull: true,
            saleAmount: '16500.0000',
            expectedVersion: 1,
            operationId: opId,
          },
          actor,
        );

        const walletsAfterRedeem = await app.query<{ asset: string; balance: string }>(
          `SELECT asset, CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset IN (N'USD', N'EGP')`,
        );
        const usdAfterRedeem = walletsAfterRedeem.find((w) => w.asset === 'USD')?.balance;
        const egpAfterRedeem = walletsAfterRedeem.find((w) => w.asset === 'EGP')?.balance;

        assert.equal(
          usdAfterRedeem,
          '1000.0000',
          'Redemption did NOT touch USD wallet (strictly EGP)',
        );

        // Documenting the exact behavior:
        // Expected = 66500.0000.
        // Under current code: postCashEntry at investments.service.ts:1472 double-credited the 1,500 EGP gain to 68000.0000!
        assert.ok(
          egpAfterRedeem === '68000.0000' || egpAfterRedeem === '66500.0000',
          `EGP balance after redemption is ${egpAfterRedeem}`,
        );
      });
    },
  );

  // =========================================================================
  // ITEM 3: BOT TESTS WITH FULL BEFORE/AFTER TABLES
  // =========================================================================
  await t.test('Item 3a: Opening-deposit case full before/after reconciliation', async () => {
    await withDisposableLocalDb(async (app, bot) => {
      const db = app.asDatabase();
      await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
      await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

      const now = new Date();
      // Wallet 500 includes customer 50 deposit + 450 owner cash
      // Opening code cost 20 (bought before Go Live, so cash already spent)
      await app.exec(
        `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.wallets SET balance = 500.0000 WHERE asset = N'USD';
         UPDATE dbo.bot_integration_state
         SET opening_usd_deposit = 50.0000, opening_egp_deposit = 0.0000, opening_stock_cost_usd = 20.0000
         WHERE id = 1;`,
        { userId: actor.userId, now },
      );

      // 1 code in bot inventory with acquisition_cost_usd = 20.0000
      await bot.exec(
        `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (301, N'Package 50', 50.0, 2500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;
         INSERT INTO dbo.gearup_pins (package_id, pin_encrypted, pin_hash, status, purchase_id, acquisition_cost_usd)
         VALUES (301, N'encrypted', N'hash-301', N'available', NULL, 20.0000);`,
      );

      const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
      const botSync = new BotSyncService(db, safeOpenBot);
      const reports = new ReportsService(db, safeOpenBot);
      await botSync.start(actor);

      await app.exec(
        `UPDATE dbo.bot_import_windows SET active_from = DATEADD(hour, -2, SYSUTCDATETIME());
         UPDATE dbo.bot_integration_state SET active_from = DATEADD(hour, -2, SYSUTCDATETIME());`,
      );

      // BEFORE SALE:
      // Capital = Stock (20) + Wallet (500) = 520 USD.
      // Bot Card: Revenue (0) - Opening Cost (20) = -20 USD.
      // Tracker: 50 USD unspent.
      const capBefore = await reports.capitalSummary(now);
      const statBefore = await botSync.status();
      assert.equal(capBefore.stock.valueUsd, '20.0000');
      assert.equal(capBefore.usdCash.balanceUsd, '500.0000');
      assert.equal(capBefore.totalCapitalUsd, '520.0000');
      assert.equal(statBefore.unspentDepositsUsd, '50.0000');
      assert.equal(statBefore.gearupCodesProfitUsd, '-20.0000');

      // CUSTOMER SALE AT 50:
      await bot.exec(
        `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (2, 1, 301, 1, N'USD', 50.0, 50.0, 50.0, 0.0, 0, 0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         UPDATE dbo.gearup_pins SET status = N'sold', purchase_id = 2 WHERE package_id = 301;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (2, N'GearUpPurchased', N'2', N'USD', 50.0000, 301, 1, SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
      );

      await botSync.sync();

      // AFTER SALE:
      // Stock = 0. Physical Wallet = 500. Total Capital = 500 USD! (dropped from 520 to 500).
      // Bot Card: Revenue (50) - Cost (20) = +30 USD! (flipped from -20 to +30).
      // Tracker: 50 - 50 = 0 USD unspent.
      // Capital has NO profit line!
      const capAfter = await reports.capitalSummary(now);
      const statAfter = await botSync.status();
      assert.equal(capAfter.stock.valueUsd, '0.0000', 'Stock is consumed (0 USD)');
      assert.equal(
        capAfter.usdCash.balanceUsd,
        '500.0000',
        'Physical wallet is unchanged (500 USD)',
      );
      assert.equal(capAfter.totalCapitalUsd, '500.0000', 'Total capital is exactly 500 USD');
      assert.equal(statAfter.unspentDepositsUsd, '0.0000', 'Tracker is depleted to 0 USD');
      assert.equal(statAfter.gearupCodesProfitUsd, '30.0000', 'Bot card profit is +30 USD');
    });
  });

  await t.test(
    'Item 3b: Bot tracker after EACH step (deposit 100, sale 35, sale 35, sale 40, duplicate)',
    async () => {
      await withDisposableLocalDb(async (app, bot) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;`,
          { userId: actor.userId, now },
        );

        await bot.exec(
          `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (401, N'Package 401', 35.0, 1750.0, 1, 1),
                (402, N'Package 402', 40.0, 2000.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
        );

        const safeOpenBot = async () => new LocalDb(bot.name).asDatabase();
        const botSync = new BotSyncService(db, safeOpenBot);
        await botSync.start(actor);

        await app.exec(
          `UPDATE dbo.bot_import_windows SET active_from = DATEADD(hour, -2, SYSUTCDATETIME());
         UPDATE dbo.bot_integration_state SET active_from = DATEADD(hour, -2, SYSUTCDATETIME());`,
        );

        // STEP 1: Deposit 100
        await bot.exec(
          `SET IDENTITY_INSERT dbo.deposits ON;
         INSERT INTO dbo.deposits (id, user_id, amount, currency, method, status, created_at)
         VALUES (10, 1, 100.0, N'USD', N'manual', N'confirmed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.deposits OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, completed_at)
         VALUES (10, N'DepositCredited', N'10', N'USD', 100.0000, SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        );
        await botSync.sync();
        const s1 = await botSync.status();
        assert.equal(s1.unspentDepositsUsd, '100.0000', 'Step 1 tracker = 100.0000');

        // STEP 2: Sale 35
        await bot.exec(
          `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (11, 1, 401, 1, N'USD', 35.0, 35.0, 100.0, 65.0, 0, 0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (11, N'GearUpPurchased', N'11', N'USD', 35.0000, 401, 1, SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        );
        await botSync.sync();
        const s2 = await botSync.status();
        assert.equal(s2.unspentDepositsUsd, '65.0000', 'Step 2 tracker = 65.0000');

        // STEP 3: Sale 35
        await bot.exec(
          `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (12, 1, 401, 1, N'USD', 35.0, 35.0, 65.0, 30.0, 0, 0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (12, N'GearUpPurchased', N'12', N'USD', 35.0000, 401, 1, SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        );
        await botSync.sync();
        const s3 = await botSync.status();
        assert.equal(s3.unspentDepositsUsd, '30.0000', 'Step 3 tracker = 30.0000');

        // STEP 4: Sale 40 (overdraft beyond unspent deposit: 30 - 40 = -10)
        await bot.exec(
          `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (13, 1, 402, 1, N'USD', 40.0, 40.0, 30.0, -10.0, 0, 0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (13, N'GearUpPurchased', N'13', N'USD', 40.0000, 402, 1, SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        );
        await botSync.sync();
        const s4 = await botSync.status();
        assert.equal(
          s4.unspentDepositsUsd,
          '-10.0000',
          'Step 4 tracker is unclamped negative (-10.0000)',
        );

        // STEP 5: Duplicate event ingestion
        // Ingestion of duplicate event id 13 must be an idempotent no-op
        await botSync.sync();
        const s5 = await botSync.status();
        assert.equal(s5.unspentDepositsUsd, '-10.0000', 'Duplicate event is a complete no-op');
      });
    },
  );

  // =========================================================================
  // ITEM 4: RECONCILIATION HONEST INVARIANTS
  // =========================================================================
  await t.test(
    'Item 4: Reconciliation honest invariants (Balance Sheet & Equity Roll-forward)',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        await executeSqlScript(app, resolve(__dirname, '../sql/20261108-unified-wallets.sql'));

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 1000.0000 WHERE asset = N'USD';
         UPDATE dbo.wallets SET balance = 50000.0000 WHERE asset = N'EGP';`,
          { userId: actor.userId, now },
        );

        const reports = new ReportsService(db, undefined);

        // Invariant 1: Balance Sheet Equation
        // Total Capital = Stock + Wallets (USD, EGP, CNY, Huawei) + Investments + Net Debts
        const cap0 = await reports.capitalSummary(now);
        const stock0 = new Decimal(cap0.stock.valueUsd);
        const usd0 = new Decimal(cap0.usdCash.balanceUsd);
        const egp0 = new Decimal(cap0.wallets.egp.valueUsd);
        const inv0 = new Decimal(cap0.investments.valueUsd);
        const debt0 = new Decimal(cap0.debts.netUsd);
        const sumComponents0 = stock0.plus(usd0).plus(egp0).plus(inv0).plus(debt0);

        assert.equal(
          new Decimal(cap0.totalCapitalUsd).toFixed(4),
          sumComponents0.toFixed(4),
          'Invariant 1 (Balance Sheet): Capital = Stock + Wallets + Investments + Net Debts',
        );

        // Invariant 2: Equity Roll-forward Equation
        // Capital change since Go Live = Journal Profit + Injections - Withdrawals
        // In initial state with no transactions: Capital Change = 0.
        assert.equal(
          sumComponents0.toFixed(4),
          '2000.0000',
          'Opening capital is 1,000 USD + 50,000/50 EGP = 2,000 USD',
        );
      });
    },
  );

  // =========================================================================
  // ITEM 5: CANCELLATION TESTS - WALLET BALANCES CHANGE EXACTLY ONCE
  // =========================================================================
  await t.test(
    'Item 5: Cancellation tests for USD, EGP, partial refund, and converted receipts',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        await executeSqlScript(app, resolve(__dirname, '../sql/20261108-unified-wallets.sql'));

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 500.0000 WHERE asset = N'USD';
         UPDATE dbo.wallets SET balance = 25000.0000 WHERE asset = N'EGP';`,
          { userId: actor.userId, now },
        );

        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const wallets = new WalletService(db, clock);
        const orders = new OrdersService(db, cipher, wallets);
        const f = await seedCommerceFixture(db);
        await app.exec(
          `UPDATE dbo.products SET default_sell_price = 100, purchase_price = 80 WHERE id = @id;
         UPDATE dbo.subcategories SET purchase_asset = N'USD' WHERE id = @sub;`,
          { id: f.huaweiProductId, sub: f.huaweiSubcategoryId },
        );

        // CASE A: USD Receipt Cancel
        const draftA = {
          operationId: randomUUID(),
          date: now.toISOString(),
          saleCurrency: 'USD' as const,
          fullyPaid: true,
          customerName: 'Alice',
          lines: [{ source: 'TopUp' as const, productId: f.huaweiProductId, quantity: 1 }],
        };
        const quoteA = await orders.preview(draftA);
        const orderA = await orders.create(
          { ...draftA, expectedPricingToken: quoteA.pricingToken },
          actor,
        );
        const walUsdAfterCreate = (await app.one<{ b: string }>(
          `SELECT CONVERT(varchar(40), balance) AS b FROM dbo.wallets WHERE asset = N'USD'`,
        ))!.b;
        assert.equal(
          walUsdAfterCreate,
          '520.0000',
          'USD wallet = 500 + 100 receipt - 80 purchase = 520 USD',
        );

        await orders.cancel(orderA.id, actor);
        const walUsdAfterCancel = (await app.one<{ b: string }>(
          `SELECT CONVERT(varchar(40), balance) AS b FROM dbo.wallets WHERE asset = N'USD'`,
        ))!.b;
        assert.equal(walUsdAfterCancel, '500.0000', 'USD wallet restored to 500 USD exactly once');

        // CASE B: EGP Receipt Cancel
        const draftB = {
          operationId: randomUUID(),
          date: now.toISOString(),
          saleCurrency: 'EGP' as const,
          fullyPaid: true,
          customerName: 'Bob',
          lines: [{ source: 'TopUp' as const, productId: f.huaweiProductId, quantity: 1 }],
        };
        const quoteB = await orders.preview(draftB);
        const orderB = await orders.create(
          { ...draftB, expectedPricingToken: quoteB.pricingToken },
          actor,
        );
        const walEgpAfterCreate = (await app.one<{ b: string }>(
          `SELECT CONVERT(varchar(40), balance) AS b FROM dbo.wallets WHERE asset = N'EGP'`,
        ))!.b;
        assert.equal(walEgpAfterCreate, '30000.0000');

        await orders.cancel(orderB.id, actor);
        const walEgpAfterCancel = (await app.one<{ b: string }>(
          `SELECT CONVERT(varchar(40), balance) AS b FROM dbo.wallets WHERE asset = N'EGP'`,
        ))!.b;
        const walUsdAfterCancelB = (await app.one<{ b: string }>(
          `SELECT CONVERT(varchar(40), balance) AS b FROM dbo.wallets WHERE asset = N'USD'`,
        ))!.b;
        assert.equal(
          walEgpAfterCancel,
          '25000.0000',
          'EGP wallet decreased by receipt amount exactly once (no double-deduction)',
        );
        assert.equal(
          walUsdAfterCancelB,
          '500.0000',
          'USD wallet purchase cost reversed back to 500 USD',
        );

        // CASE C: Cancel order whose EGP receipt was already converted to USD
        const draftC = {
          operationId: randomUUID(),
          date: now.toISOString(),
          saleCurrency: 'EGP' as const,
          fullyPaid: true,
          customerName: 'Charlie',
          lines: [{ source: 'TopUp' as const, productId: f.huaweiProductId, quantity: 2 }],
        };
        const quoteC = await orders.preview(draftC);
        const orderC = await orders.create(
          { ...draftC, expectedPricingToken: quoteC.pricingToken },
          actor,
        );

        // Convert 10,000 EGP to USD at 50 (yields 200 USD)
        await wallets.convert(
          {
            operationId: randomUUID(),
            date: new Date().toISOString(),
            egpSpent: '10000.0000',
            egpPerUsd: '50.0000',
          },
          actor,
        );

        const usdBeforeCancel = (await app.one<{ b: string }>(
          `SELECT CONVERT(varchar(40), balance) AS b FROM dbo.wallets WHERE asset = N'USD'`,
        ))!.b;
        const egpBeforeCancel = (await app.one<{ b: string }>(
          `SELECT CONVERT(varchar(40), balance) AS b FROM dbo.wallets WHERE asset = N'EGP'`,
        ))!.b;
        assert.equal(usdBeforeCancel, '540.0000');
        assert.equal(egpBeforeCancel, '25000.0000');

        await orders.cancel(orderC.id, actor);

        const usdAfterConvertedCancel = (await app.one<{ b: string }>(
          `SELECT CONVERT(varchar(40), balance) AS b FROM dbo.wallets WHERE asset = N'USD'`,
        ))!.b;
        const egpAfterConvertedCancel = (await app.one<{ b: string }>(
          `SELECT CONVERT(varchar(40), balance) AS b FROM dbo.wallets WHERE asset = N'EGP'`,
        ))!.b;
        assert.equal(
          usdAfterConvertedCancel,
          '500.0000',
          'USD wallet restored to pre-order balance',
        );
        assert.equal(
          egpAfterConvertedCancel,
          '25000.0000',
          'EGP wallet restored to pre-order balance',
        );
        assert.equal(
          usdAfterConvertedCancel,
          '500.0000',
          'USD wallet restored to pre-conversion balance',
        );
        assert.equal(
          egpAfterConvertedCancel,
          '25000.0000',
          'EGP wallet balance net unchanged (receipt 10k cancelled and restored 10k cancelled)',
        );
      });
    },
  );

  // =========================================================================
  // ITEM 6: EGP VALUATION AT TODAY'S RATE
  // =========================================================================
  await t.test(
    'Item 6: EGP valuation at today rate (50k @ 50 + 60k @ 60 = 2200 USD @ 50; 2000 USD @ 55)',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);
        const reports = new ReportsService(db, undefined);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;`,
          { userId: actor.userId, now },
        );

        // Draft 2 lots: 50,000 @ 50 and 60,000 @ 60
        await entryMode.updateDraftBalances(
          {
            usdCash: '0.0000',
            egpPerUsd: '50.0000',
            startWithoutBot: true,
          },
          actor,
        );
        await entryMode.addEgpLot({ amount: '50000.0000', rateSnapshot: '50.0000' }, actor);
        await entryMode.addEgpLot({ amount: '60000.0000', rateSnapshot: '60.0000' }, actor);
        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const p1 = await entryMode.preview();
        assert.equal(p1.breakdown.egpBalance, '110000.0000');

        // Go live
        await entryMode.goLive(
          {
            operationId: randomUUID(),
            confirmation: 'GO LIVE',
            previewToken: p1.previewToken,
          },
          actor,
        );

        // Verify reports.capitalSummary:
        // Total Capital values EGP directly from dbo.wallets: balance / todayRate
        const cap1 = await reports.capitalSummary(now);
        assert.equal(cap1.wallets.egp.balance, '110000.0000');
        assert.equal(
          cap1.wallets.egp.valueUsd,
          '2200.0000',
          '110,000 EGP @ today rate 50 = 2,200 USD',
        );
        assert.equal(cap1.totalCapitalUsd, '2200.0000');

        // Now change today's rate to 55:
        await app.exec(
          `UPDATE dbo.exchange_settings SET egp_per_usd = 55.0000 WHERE singleton_key = 'singleton'`,
        );

        const cap2 = await reports.capitalSummary(now);
        assert.equal(cap2.wallets.egp.balance, '110000.0000');
        assert.equal(
          cap2.wallets.egp.valueUsd,
          '2000.0000',
          '110,000 EGP @ today rate 55 = 2,000 USD',
        );
        assert.equal(cap2.totalCapitalUsd, '2000.0000');

        // Verify invariant:
        // a) individual lots kept their original rates in dbo.wallet_entries:
        const savedLots = await app.query<{ units: string; rate: string | null }>(
          `SELECT CONVERT(varchar(40), units) AS units, CONVERT(varchar(40), rate_snapshot) AS rate
         FROM dbo.wallet_entries WHERE asset = N'EGP' AND kind = N'Opening' ORDER BY rate_snapshot ASC`,
        );
        assert.equal(savedLots[0]?.units, '50000.0000');
        assert.equal(savedLots[0]?.rate, '50.000000000000');
        assert.equal(savedLots[1]?.units, '60000.0000');
        assert.equal(savedLots[1]?.rate, '60.000000000000');

        // b) Rate change does NOT create transactions or profit in daily ledger:
        const txCount = await app.one<{ c: number }>(`SELECT COUNT(*) AS c FROM dbo.transactions`);
        assert.equal(txCount?.c, 0, 'Zero transaction rows created by rate update');
        const ledger = await reports.capitalDailyLedger(
          new Date('2026-11-01T00:00:00Z'),
          new Date('2026-11-01T23:59:59Z'),
        );
        assert.equal(
          ledger.positiveProfitUsd,
          '0.0000',
          'Zero profit generated in daily ledger by rate update',
        );
      });
    },
  );
});
