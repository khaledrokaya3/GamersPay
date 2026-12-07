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

test(
  'AUDIT BUG-04 ITEM 3: Stuck bot event isolation and retry on subsequent sync',
  {
    skip: process.env.RUN_LOCALDB_BOT_TESTS !== '1',
    timeout: 300000,
  },
  async (_t) => {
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
         VALUES (201, N'Package 201', 50.0, 2500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
      );

      const safeOpenBot = async () => bot.asDatabase();
      const botSync = new BotSyncService(db, safeOpenBot);
      await botSync.start(actor);

      // Clean exchange rate history so we control exact timestamps
      await app.exec(`DELETE FROM dbo.exchange_rate_history`);

      // Set active window to cover our test events (2026-06-15)
      await app.exec(
        `UPDATE dbo.bot_import_windows SET active_from = '2026-06-15T00:00:00Z';
         UPDATE dbo.bot_integration_state SET active_from = '2026-06-15T00:00:00Z';`,
      );

      // Seed rate effective at T1 = 12:00 UTC (50 EGP/USD)
      const tRate = new Date('2026-06-15T12:00:00.000Z');
      await app.exec(
        `INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
         VALUES (NEWID(), 50.000000000000, @tRate, N'OwnerRateSet')`,
        { tRate },
      );

      // Event 101: EGP sale at 10:00 UTC (2h BEFORE any rate in history -> BOT_RATE_MISSING)
      const t101 = new Date('2026-06-15T10:00:00.000Z');
      await bot.exec(
        `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (101, 1, 201, 1, N'EGP', 2500.0, 2500.0, 0, 0, 2500.0, 0, N'completed', @t101);
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (101, N'GearUpPurchased', N'101', N'EGP', 2500.0000, 201, 1, @t101);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        { t101 },
      );

      // Event 102: USD deposit at 12:30 UTC ($100 USD -> needs no rate)
      const t102 = new Date('2026-06-15T12:30:00.000Z');
      await bot.exec(
        `SET IDENTITY_INSERT dbo.deposits ON;
         INSERT INTO dbo.deposits (id, user_id, amount, currency, method, status, created_at)
         VALUES (102, 1, 100.0, N'USD', N'crypto', N'confirmed', @t102);
         SET IDENTITY_INSERT dbo.deposits OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (102, N'DepositCredited', N'102', N'USD', 100.0000, NULL, NULL, @t102);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        { t102 },
      );

      // Event 103: EGP sale at 13:00 UTC (1h AFTER rate in history -> rate = 50.0)
      const t103 = new Date('2026-06-15T13:00:00.000Z');
      await bot.exec(
        `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (103, 1, 201, 1, N'EGP', 2500.0, 2500.0, 0, 0, 2500.0, 0, N'completed', @t103);
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (103, N'GearUpPurchased', N'103', N'EGP', 2500.0000, 201, 1, @t103);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        { t103 },
      );

      // Run sync: Event 101 fails rate lookup, but 102 and 103 must NOT be blocked!
      await botSync.sync();

      // Verify Event 102 and 103 synced successfully
      const event102 = await app.one<{ id: string; amount: string }>(
        `SELECT id, CONVERT(varchar(40), amount) AS amount FROM dbo.bot_events WHERE outbox_id = 102`,
      );
      assert.ok(event102, 'Event 102 (USD deposit) must sync even if preceding event 101 was stuck');

      const event103 = await app.one<{ id: string; exchangeRate: string | null }>(
        `SELECT id, CONVERT(varchar(40), exchange_rate) AS exchangeRate FROM dbo.bot_events WHERE outbox_id = 103`,
      );
      assert.ok(event103, 'Event 103 (EGP sale with rate) must sync even if preceding event 101 was stuck');
      assert.equal(new Decimal(event103.exchangeRate!).toFixed(4), '50.0000');

      // Verify Event 101 is NOT in dbo.bot_events, but IS in dbo.bot_pending_events
      const event101 = await app.one<{ id: string }>(
        `SELECT id FROM dbo.bot_events WHERE outbox_id = 101`,
      );
      assert.equal(event101, null, 'Event 101 must not be in bot_events yet');

      const pending101 = await app.one<{ outboxId: string; errorMessage: string }>(
        `SELECT CONVERT(varchar(40), outbox_id) AS outboxId, error_message AS errorMessage
         FROM dbo.bot_pending_events WHERE outbox_id = 101`,
      );
      assert.ok(pending101, 'Event 101 must be tracked in dbo.bot_pending_events');

      // Verify status reports the error clearly
      const status1 = await botSync.status();
      assert.ok(status1.lastError, 'Status must report the pending event error to owner');
      assert.match(status1.lastError, /BOT_RATE_MISSING|exchange rate/i);

      // Now owner fixes the issue: adds a backdated rate at 09:00 UTC (48.0 EGP/USD)
      const tBackdated = new Date('2026-06-15T09:00:00.000Z');
      await app.exec(
        `INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
         VALUES (NEWID(), 48.000000000000, @tBackdated, N'OwnerBackdatedFix')`,
        { tBackdated },
      );

      // Re-sync without manual table edits
      await botSync.sync();

      // Event 101 must now be synced with the backdated rate (48.0000)
      const event101Synced = await app.one<{ id: string; exchangeRate: string | null }>(
        `SELECT id, CONVERT(varchar(40), exchange_rate) AS exchangeRate FROM dbo.bot_events WHERE outbox_id = 101`,
      );
      assert.ok(event101Synced, 'Event 101 must now be synced after rate was provided');
      assert.equal(new Decimal(event101Synced.exchangeRate!).toFixed(4), '48.0000');

      // Pending queue must now be empty
      const pendingCount = await app.one<{ count: number }>(
        `SELECT COUNT(*) AS count FROM dbo.bot_pending_events`,
      );
      assert.equal(pendingCount?.count, 0, 'Pending queue must be empty after resolution');

      // Events 102 and 103 must still be present exactly once (no duplicates)
      const total102Count = await app.one<{ count: number }>(
        `SELECT COUNT(*) AS count FROM dbo.bot_events WHERE outbox_id = 102`,
      );
      assert.equal(total102Count?.count, 1, 'Event 102 must exist exactly once');

      const total103Count = await app.one<{ count: number }>(
        `SELECT COUNT(*) AS count FROM dbo.bot_events WHERE outbox_id = 103`,
      );
      assert.equal(total103Count?.count, 1, 'Event 103 must exist exactly once');

      // Status error must be cleared
      const status2 = await botSync.status();
      assert.equal(status2.lastError, null, 'Status lastError must be cleared after resolution');
    });
  },
);
