import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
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
  'AUDIT BUG-04 ITEM 3: Paradox - Setting rate today does NOT unstick older bot sale with completed_at in the past',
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
         UPDATE dbo.bookkeeping_state SET initialized_at = @now, cutover_at = @now;`,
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
      const walletService = new WalletService(db);
      await botSync.start(actor);

      // Exchange rate history is empty at the start
      await app.exec(`DELETE FROM dbo.exchange_rate_history`);

      // Set import window from 2026-06-15 00:00:00Z
      await app.exec(
        `UPDATE dbo.bot_import_windows SET active_from = '2026-06-15T00:00:00Z';
         UPDATE dbo.bot_integration_state SET active_from = '2026-06-15T00:00:00Z';`,
      );

      // Event 101: EGP sale at past timestamp T0 = 2026-06-15 10:00:00Z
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

      // 1. First sync attempt: fails rate lookup because history is empty
      await botSync.sync();

      // Verify event 101 is isolated in dbo.bot_pending_events
      const pendingBefore = await app.one<{ outboxId: string; errorMessage: string }>(
        `SELECT CONVERT(varchar(40), outbox_id) AS outboxId, error_message AS errorMessage
         FROM dbo.bot_pending_events WHERE outbox_id = 101`,
      );
      assert.ok(pendingBefore, 'Event 101 must be placed in bot_pending_events');

      // 2. Owner notices the error and updates the exchange rate via standard app service:
      // setSellingRate sets rate to 50.0 with effective_from = SYSUTCDATETIME() (which is > t101).
      const settingsBefore = await app.one<{ version: number }>(
        `SELECT version FROM dbo.exchange_settings WHERE singleton_key = 'singleton'`,
      );
      await walletService.setSellingRate(
        {
          operationId: 'op-rate-change-1',
          egpPerUsd: '50.0000',
          expectedVersion: settingsBefore!.version,
        },
        actor,
      );

      // 3. Second sync attempt: owner expects the event to resolve because a rate now exists
      await botSync.sync();

      // 4. PARADOX DEMONSTRATION:
      // Because rate effective_from was inserted as SYSUTCDATETIME() (current time > 2026-06-15 10:00:00Z),
      // the query `effective_from <= @completedAt` STILL matches 0 rows!
      const event101InEvents = await app.one<{ id: string }>(
        `SELECT id FROM dbo.bot_events WHERE outbox_id = 101`,
      );
      assert.equal(
        event101InEvents,
        null,
        'PARADOX: Event 101 is NOT resolved even though owner set the selling rate today',
      );

      const pendingAfter = await app.one<{ outboxId: string; errorMessage: string }>(
        `SELECT CONVERT(varchar(40), outbox_id) AS outboxId, error_message AS errorMessage
         FROM dbo.bot_pending_events WHERE outbox_id = 101`,
      );
      assert.ok(
        pendingAfter,
        'PARADOX: Event 101 remains stuck in bot_pending_events because effective_from > completed_at',
      );

      const status = await botSync.status();
      assert.equal(
        status.pendingEventsCount,
        1,
        'PARADOX: status reports 1 pending event awaiting exchange rate',
      );
      assert.match(
        status.lastError ?? '',
        /BOT_RATE_MISSING|exchange rate/i,
        'PARADOX: Status continues to report missing exchange rate error to owner',
      );
    });
  },
);
