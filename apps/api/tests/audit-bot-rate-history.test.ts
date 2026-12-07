import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import Decimal from 'decimal.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';

const root = resolve(__dirname, '../../..');

async function executeSqlScript(sql: LocalDb, filePath: string) {
  const content = await readFile(filePath, 'utf8');
  for (const batch of content.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
    if (batch.trim()) await sql.exec(batch);
  }
}

const actor = {
  userId: '00000000-0000-0000-0000-000000000001',
  role: 'admin',
  ipAddress: '127.0.0.1',
};

test('AUDIT BUG-04: Exchange rate history and sale-time rate provenance', async (t) => {
  await t.test(
    'Scenario 1: Rates changed before sync; multiple rate changes; card profit invariant under future rate & package changes',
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
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         UPDATE dbo.wallets SET balance = 500.0000 WHERE asset = N'USD';`,
          { userId: actor.userId, now },
        );

        // Seed initial history row at T0 (2 hours ago): 50.0 EGP/USD
        const t0 = new Date(Date.now() - 7200000);
        await app.exec(
          `INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
           VALUES (NEWID(), 50.000000000000, @t0, N'go_live');`,
          { t0 },
        );

        await bot.exec(
          `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (201, N'Package 201', 50.0, 2500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
        );

        const safeOpenBot = async () => bot.asDatabase();
        const botSync = new BotSyncService(db, safeOpenBot);
        await botSync.start(actor);

        await app.exec(
          `UPDATE dbo.bot_import_windows SET active_from = DATEADD(hour, -3, SYSUTCDATETIME());
         UPDATE dbo.bot_integration_state SET active_from = DATEADD(hour, -3, SYSUTCDATETIME());`,
        );

        // Sale 1 happens at T1 (1 hour ago) when rate was 50.0: 2500 EGP = 50 USD
        const t1 = new Date(Date.now() - 3600000);
        await bot.exec(
          `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (1, 1, 201, 1, N'EGP', 2500.0, 2500.0, 0, 0, 2500.0, 0, N'completed', @t1);
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (1, N'GearUpPurchased', N'1', N'EGP', 2500.0000, 201, 1, @t1);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
          { t1 },
        );

        // Rate changes to 52.0 at T2 (30 minutes ago)
        const t2 = new Date(Date.now() - 1800000);
        await app.exec(
          `UPDATE dbo.exchange_settings SET egp_per_usd = 52.0000 WHERE singleton_key = 'singleton';
           INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
           VALUES (NEWID(), 52.000000000000, @t2, N'set_selling_rate');`,
          { t2 },
        );

        // Sale 2 happens at T3 (15 minutes ago) when rate was 52.0: 2600 EGP = 50 USD
        const t3 = new Date(Date.now() - 900000);
        await bot.exec(
          `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (2, 1, 201, 1, N'EGP', 2600.0, 2600.0, 0, 0, 2600.0, 0, N'completed', @t3);
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (2, N'GearUpPurchased', N'2', N'EGP', 2600.0000, 201, 1, @t3);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
          { t3 },
        );

        // Rate changes again to 55.0 at T4 (5 minutes ago), and package price modified to 2750 EGP
        const t4 = new Date(Date.now() - 300000);
        await app.exec(
          `UPDATE dbo.exchange_settings SET egp_per_usd = 55.0000 WHERE singleton_key = 'singleton';
           INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
           VALUES (NEWID(), 55.000000000000, @t4, N'set_selling_rate');`,
          { t4 },
        );
        await bot.exec(
          `UPDATE dbo.gearup_packages SET price_egp = 2750.0, package_version = package_version + 1 WHERE id = 201;`,
        );

        // Website syncs at T5
        const syncResult = await botSync.sync();
        assert.equal(syncResult.processed, 2);

        // Check saved rate for Sale 1 (must be 50.0, NOT 55.0)
        const event1 = await app.one<{ exchangeRate: string | null }>(
          `SELECT CONVERT(varchar(40), exchange_rate) AS exchangeRate FROM dbo.bot_events WHERE external_id = N'1'`,
        );
        assert.equal(
          event1?.exchangeRate,
          '50.000000000000',
          'Sale 1 must be saved with the rate in force at T1 (50.0), not later rate',
        );

        // Check saved rate for Sale 2 (must be 52.0, NOT 55.0)
        const event2 = await app.one<{ exchangeRate: string | null }>(
          `SELECT CONVERT(varchar(40), exchange_rate) AS exchangeRate FROM dbo.bot_events WHERE external_id = N'2'`,
        );
        assert.equal(
          event2?.exchangeRate,
          '52.000000000000',
          'Sale 2 must be saved with the rate in force at T3 (52.0), not later rate',
        );

        // Initial Card status computation:
        // Sale 1: 2500 / 50 = 50 USD.
        // Sale 2: 2600 / 52 = 50 USD. Total revenue = 100 USD.
        const initialStatus = await botSync.status();

        // INVARIANT TEST: Later rate change and package change must NOT change the card result
        await app.exec(
          `UPDATE dbo.exchange_settings SET egp_per_usd = 60.0000 WHERE singleton_key = 'singleton';
           INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
           VALUES (NEWID(), 60.000000000000, SYSUTCDATETIME(), N'set_selling_rate');`,
        );
        await bot.exec(
          `UPDATE dbo.gearup_packages SET price_egp = 3300.0, price_usd = 55.0 WHERE id = 201;`,
        );

        const statusAfterChanges = await botSync.status();
        assert.equal(
          statusAfterChanges.gearupCodesProfitUsd,
          initialStatus.gearupCodesProfitUsd,
          'Card profit must remain identical when rates or package prices change later',
        );
      });
    },
  );

  await t.test('Scenario 2: USD sale stores exchange_rate = null', async () => {
    await withDisposableLocalDb(async (app, bot) => {
      const db = app.asDatabase();
      await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
      await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

      const now = new Date();
      await app.exec(
        `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;`,
        { userId: actor.userId, now },
      );

      await bot.exec(
        `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (202, N'USD Package', 25.0, 1250.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
      );

      const safeOpenBot = async () => bot.asDatabase();
      const botSync = new BotSyncService(db, safeOpenBot);
      await botSync.start(actor);

      await app.exec(
        `UPDATE dbo.bot_import_windows SET active_from = DATEADD(hour, -1, SYSUTCDATETIME());
         UPDATE dbo.bot_integration_state SET active_from = DATEADD(hour, -1, SYSUTCDATETIME());`,
      );

      // USD sale
      await bot.exec(
        `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (10, 1, 202, 1, N'USD', 25.0, 25.0, 25.0, 0, 0, 0, N'completed', SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (10, N'GearUpPurchased', N'10', N'USD', 25.0000, 202, 1, SYSUTCDATETIME());
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
      );

      const syncResult = await botSync.sync();
      assert.equal(syncResult.processed, 1);

      const usdEvent = await app.one<{ exchangeRate: string | null }>(
        `SELECT exchange_rate AS exchangeRate FROM dbo.bot_events WHERE external_id = N'10'`,
      );
      assert.equal(usdEvent?.exchangeRate, null, 'USD sale must store NULL exchange_rate');
    });
  });

  await t.test(
    'Scenario 3: Event older than rate history (beyond 60s skew) leaves event unsynced and reports BOT_RATE_MISSING in last_error',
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
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         DELETE FROM dbo.exchange_rate_history;`,
          { userId: actor.userId, now },
        );

        // Rate history starts 10 minutes ago
        const rateStartTime = new Date(Date.now() - 600000);
        await app.exec(
          `INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
           VALUES (NEWID(), 50.000000000000, @rateStartTime, N'go_live');`,
          { rateStartTime },
        );

        await bot.exec(
          `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (203, N'Package Old', 10.0, 500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
        );

        const safeOpenBot = async () => bot.asDatabase();
        const botSync = new BotSyncService(db, safeOpenBot);
        await botSync.start(actor);

        await app.exec(
          `UPDATE dbo.bot_import_windows SET active_from = DATEADD(hour, -5, SYSUTCDATETIME());
         UPDATE dbo.bot_integration_state SET active_from = DATEADD(hour, -5, SYSUTCDATETIME());`,
        );

        // Sale happened 2 hours ago (way older than rateStartTime, exceeds 60s tolerance)
        const oldSaleTime = new Date(Date.now() - 7200000);
        await bot.exec(
          `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (99, 1, 203, 1, N'EGP', 500.0, 500.0, 0, 0, 500.0, 0, N'completed', @oldSaleTime);
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (99, N'GearUpPurchased', N'99', N'EGP', 500.0000, 203, 1, @oldSaleTime);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
          { oldSaleTime },
        );

        // Sync isolates event to bot_pending_events with BOT_RATE_MISSING rather than blocking sync
        const syncResult = await botSync.sync();
        assert.equal(syncResult.processed, 0, 'No events should be processed into bot_events');

        // Verify event was NOT synced
        const eventRow = await app.one<{ id: string }>(
          `SELECT id FROM dbo.bot_events WHERE external_id = N'99'`,
        );
        assert.equal(eventRow, null, 'Event must remain unsynced');

        // Verify event is in dbo.bot_pending_events
        const pendingRow = await app.one<{ outboxId: number; errorMessage: string }>(
          `SELECT outbox_id AS outboxId, error_message AS errorMessage FROM dbo.bot_pending_events WHERE outbox_id = 99`,
        );
        assert.equal(pendingRow?.outboxId, 99);
        assert.ok(pendingRow?.errorMessage.includes('No exchange rate found in history'));

        // Verify last_error in bot_integration_state is populated
        const stateRow = await app.one<{ lastError: string | null }>(
          `SELECT last_error AS lastError FROM dbo.bot_integration_state WHERE id = 1`,
        );
        assert.ok(stateRow?.lastError?.includes('No exchange rate found in history'));
      });
    },
  );

  await t.test(
    'Scenario 4: Additive migration upgrades existing database and backfills rate history idempotently',
    async () => {
      await withDisposableLocalDb(async (app) => {
        // Run DATABASE_SCHEMA.sql WITHOUT exchange_rate_history to simulate existing database
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        await app.exec(`DROP TABLE dbo.exchange_rate_history;`);

        // Seed existing exchange settings
        await app.exec(
          `UPDATE dbo.exchange_settings SET egp_per_usd = 49.5000, updated_at = '2026-11-01T12:00:00Z' WHERE singleton_key = 'singleton';`,
        );

        // Run additive migration 20261108-exchange-rate-history.sql
        const migrationPath = resolve(root, 'apps/api/sql/20261108-exchange-rate-history.sql');
        await executeSqlScript(app, migrationPath);

        // Verify table exists and has backfill row
        const row = await app.one<{ egpPerUsd: string; source: string }>(
          `SELECT CONVERT(varchar(40), egp_per_usd) AS egpPerUsd, source FROM dbo.exchange_rate_history`,
        );
        assert.equal(new Decimal(row?.egpPerUsd ?? '0').toFixed(4), '49.5000');
        assert.equal(row?.source, 'backfill');

        // Re-running migration is idempotent (no error, no duplicate rows)
        await executeSqlScript(app, migrationPath);
        const count = await app.one<{ total: number }>(
          `SELECT COUNT(*) AS total FROM dbo.exchange_rate_history`,
        );
        assert.equal(count?.total, 1);
      });
    },
  );
});
