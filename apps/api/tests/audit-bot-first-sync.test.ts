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
  'AUDIT ITEM 4: First sync after Go Live watermark boundary, bot restart, and deposit arriving while stopped',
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
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;
         INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
         VALUES (NEWID(), 50.000000000000, '2026-01-01T00:00:00Z', N'seed');`,
        { userId: actor.userId, now },
      );

      // Set up initial bot tables
      await bot.exec(
        `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (201, N'Package 201', 50.0, 2500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;`,
      );

      // 1. SEED HISTORICAL EVENTS IN BOT DB PRIOR TO GO-LIVE (Events 1, 2, 3)
      const tPre = new Date('2026-06-01T10:00:00.000Z');
      await bot.exec(
        `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (1, 1, 201, 1, N'USD', 50.0, 50.0, 50, 0, 0, 0, N'completed', @tPre);
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;

         SET IDENTITY_INSERT dbo.deposits ON;
         INSERT INTO dbo.deposits (id, user_id, amount, currency, method, status, created_at)
         VALUES (2, 1, 100.0, N'USD', N'crypto', N'confirmed', @tPre);
         SET IDENTITY_INSERT dbo.deposits OFF;

         SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (3, 1, 201, 1, N'EGP', 2500.0, 2500.0, 0, 0, 2500.0, 0, N'completed', @tPre);
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;

         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES
           (1, N'GearUpPurchased', N'1', N'USD', 50.0000, 201, 1, @tPre),
           (2, N'DepositCredited', N'2', N'USD', 100.0000, NULL, NULL, @tPre),
           (3, N'GearUpPurchased', N'3', N'EGP', 2500.0000, 201, 1, @tPre);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        { tPre },
      );

      // Verify bot watermark before Go Live is 3
      const preWatermark = await bot.one<{ maxId: number }>(
        `SELECT COALESCE(MAX(id), 0) AS maxId FROM dbo.integration_events`,
      );
      assert.equal(preWatermark?.maxId, 3, 'Pre-cutover bot event max id is 3');

      // 2. SIMULATE GO-LIVE WATERMARK REGISTRATION
      // During Go Live, the website captures maxId (3) into bot_import_windows & bot_integration_state
      const goLiveTime = new Date('2026-06-15T00:00:00.000Z');
      await app.exec(
        `DELETE FROM dbo.bot_import_windows;
         INSERT INTO dbo.bot_import_windows (epoch, start_outbox_id, cursor_id, active_from)
         VALUES (1, 3, 3, @goLiveTime);
         UPDATE dbo.bot_integration_state
         SET active = 1, epoch = 1, cursor_id = 3, active_from = @goLiveTime, stopped_at = NULL,
             opening_usd_deposit = 100.0, opening_egp_deposit = 0.0, opening_stock_cost_usd = 0.0
         WHERE id = 1;`,
        { goLiveTime },
      );

      const safeOpenBot = async () => bot.asDatabase();
      const botSync = new BotSyncService(db, safeOpenBot);

      // Initial sync with no post-cutover events
      const syncResult0 = await botSync.sync();
      assert.equal(syncResult0.processed, 0, 'No post-cutover events yet to process');

      // Assert pre-cutover events (1, 2, 3) were NOT imported into dbo.bot_events
      const importedPre = await app.query<{ id: string }>(
        `SELECT id FROM dbo.bot_events WHERE outbox_id IN (1, 2, 3)`,
      );
      assert.equal(importedPre.length, 0, 'Events created before Go Live watermark must NOT be imported');

      // 3. POST-GO-LIVE EVENTS OCCUR IN BOT DB
      const tPost1 = new Date('2026-06-15T10:00:00.000Z');
      const tPost2 = new Date('2026-06-15T11:00:00.000Z');
      await bot.exec(
        `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (4, 1, 201, 1, N'USD', 50.0, 50.0, 50, 0, 0, 0, N'completed', @tPost1);
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;

         SET IDENTITY_INSERT dbo.deposits ON;
         INSERT INTO dbo.deposits (id, user_id, amount, currency, method, status, created_at)
         VALUES (5, 1, 75.0, N'USD', N'crypto', N'confirmed', @tPost2);
         SET IDENTITY_INSERT dbo.deposits OFF;

         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES
           (4, N'GearUpPurchased', N'4', N'USD', 50.0000, 201, 1, @tPost1),
           (5, N'DepositCredited', N'5', N'USD', 75.0000, NULL, NULL, @tPost2);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        { tPost1, tPost2 },
      );

      // Record USD wallet balance before sync
      const usdWalletBefore = await app.one<{ balance: string }>(
        `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = 'USD'`,
      );
      const usdBalBefore = new Decimal(usdWalletBefore?.balance ?? '0');

      // First sync after Go Live
      const syncResult1 = await botSync.sync();
      assert.equal(syncResult1.processed, 2, 'Must import exactly 2 new post-cutover events');

      // Verify events 4 and 5 were imported
      const importedPost = await app.query<{ outboxId: number }>(
        `SELECT outbox_id AS outboxId FROM dbo.bot_events WHERE outbox_id IN (4, 5) ORDER BY outbox_id ASC`,
      );
      assert.equal(importedPost.length, 2, 'Events 4 and 5 must be in dbo.bot_events');

      // Verify USD wallet balance credited by deposit (75.0 USD)
      const usdWalletAfter = await app.one<{ balance: string }>(
        `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = 'USD'`,
      );
      const usdBalAfter = new Decimal(usdWalletAfter?.balance ?? '0');
      assert.equal(
        usdBalAfter.minus(usdBalBefore).toFixed(4),
        '75.0000',
        'USD wallet must be credited exactly once by post-cutover deposit (75 USD)',
      );

      // Repeat sync immediately: must do nothing (idempotent)
      const syncResultRepeat = await botSync.sync();
      assert.equal(syncResultRepeat.processed, 0, 'Subsequent sync must not re-process existing events');

      // 4. BOT RESTART AND DEPOSIT ARRIVING WHILE BOT IS STOPPED
      // Khaled stops the external bot process manually for maintenance.
      // While the bot was stopped or undergoing maintenance, an offline / payment provider webhook
      // deposits funds into the bot database:
      const tStopped = new Date('2026-06-15T14:00:00.000Z');
      await bot.exec(
        `SET IDENTITY_INSERT dbo.deposits ON;
         INSERT INTO dbo.deposits (id, user_id, amount, currency, method, status, created_at)
         VALUES (6, 1, 200.0, N'USD', N'crypto', N'confirmed', @tStopped);
         SET IDENTITY_INSERT dbo.deposits OFF;

         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (6, N'DepositCredited', N'6', N'USD', 200.0000, NULL, NULL, @tStopped);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        { tStopped },
      );

      // Bot service is restarted. To simulate realistic process restart on the website side,
      // we instantiate a fresh BotSyncService instance (simulating server reboot / new worker)
      const restartedBotSync = new BotSyncService(db, safeOpenBot);

      // Sync runs after bot restart:
      const syncResultAfterRestart = await restartedBotSync.sync();
      assert.equal(
        syncResultAfterRestart.processed,
        1,
        'Deposit arriving while bot was stopped must be imported upon restart',
      );

      // Verify event 6 is in dbo.bot_events exactly once
      const event6Rows = await app.query<{ outboxId: number }>(
        `SELECT outbox_id AS outboxId FROM dbo.bot_events WHERE outbox_id = 6`,
      );
      assert.equal(event6Rows.length, 1, 'Event 6 must appear in dbo.bot_events exactly once');

      // Verify wallet credited for event 6 (+200 USD)
      const usdWalletFinal = await app.one<{ balance: string }>(
        `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = 'USD'`,
      );
      const usdBalFinal = new Decimal(usdWalletFinal?.balance ?? '0');
      assert.equal(
        usdBalFinal.minus(usdBalAfter).toFixed(4),
        '200.0000',
        'USD wallet must be credited exactly once by the deposit that arrived while stopped',
      );

      // Verify all events in dbo.bot_events: only 4, 5, 6 (historical 1, 2, 3 never imported)
      const allImported = await app.query<{ outboxId: number }>(
        `SELECT outbox_id AS outboxId FROM dbo.bot_events ORDER BY outbox_id ASC`,
      );
      assert.deepEqual(
        allImported.map((r) => r.outboxId),
        [4, 5, 6],
        'dbo.bot_events must contain strictly events 4, 5, 6 - pre-cutover events 1, 2, 3 never imported',
      );

      // Run sync again to confirm stability
      const syncResultFinal = await restartedBotSync.sync();
      assert.equal(syncResultFinal.processed, 0, 'Final sync has 0 processed');
    });
  },
);
