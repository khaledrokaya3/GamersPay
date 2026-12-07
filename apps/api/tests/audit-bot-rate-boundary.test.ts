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
  'AUDIT BUG-04 ITEM 4: Exact rate lookup tolerance boundaries (effective_from <= completed_at)',
  {
    skip: process.env.RUN_LOCALDB_BOT_TESTS !== '1',
    timeout: 300000,
  },
  async (t) => {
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

      // Clean exchange rate history so we have complete control over timestamps
      await app.exec(`DELETE FROM dbo.exchange_rate_history`);

      // Set active window to cover our test events
      await app.exec(
        `UPDATE dbo.bot_import_windows SET active_from = '2026-06-15T00:00:00Z';
         UPDATE dbo.bot_integration_state SET active_from = '2026-06-15T00:00:00Z';`,
      );

      // Create a fixed reference timestamp for the rate change
      const rateTime = new Date('2026-06-15T12:00:00.000Z');
      await app.exec(
        `INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
         VALUES (NEWID(), 50.000000000000, @rateTime, N'OwnerRateSet')`,
        { rateTime },
      );

      // Boundary 1: Rate changed 1 second before sale (completedAt = rateTime + 1s) -> MUST PASS
      await t.test(
        'Boundary 1: Rate changed 1 second before sale (completedAt = rateTime + 1s) resolves rate',
        async () => {
          const saleTime = new Date(rateTime.getTime() + 1000);
          await bot.exec(
            `SET IDENTITY_INSERT dbo.gearup_purchases ON;
             INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
             VALUES (101, 1, 201, 1, N'EGP', 2500.0, 2500.0, 0, 0, 2500.0, 0, N'completed', @saleTime);
             SET IDENTITY_INSERT dbo.gearup_purchases OFF;
             SET IDENTITY_INSERT dbo.integration_events ON;
             INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
             VALUES (101, N'GearUpPurchased', N'101', N'EGP', 2500.0000, 201, 1, @saleTime);
             SET IDENTITY_INSERT dbo.integration_events OFF;`,
            { saleTime },
          );

          await botSync.sync();

          const event = await app.one<{ exchangeRate: string | null }>(
            `SELECT CONVERT(varchar(40), exchange_rate) AS exchangeRate FROM dbo.bot_events WHERE outbox_id = 101`,
          );
          assert.ok(event, 'Event 101 should be synced');
          assert.equal(
            new Decimal(event.exchangeRate!).toFixed(4),
            '50.0000',
            'Rate must match 50.0000',
          );
        },
      );

      // Boundary 2: Rate changed at EXACT same millisecond as sale (completedAt = rateTime) -> MUST PASS
      await t.test(
        'Boundary 2: Rate changed at exact same millisecond as sale (completedAt = rateTime) resolves rate',
        async () => {
          const saleTime = new Date(rateTime.getTime());
          await bot.exec(
            `SET IDENTITY_INSERT dbo.gearup_purchases ON;
             INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
             VALUES (102, 1, 201, 1, N'EGP', 2500.0, 2500.0, 0, 0, 2500.0, 0, N'completed', @saleTime);
             SET IDENTITY_INSERT dbo.gearup_purchases OFF;
             SET IDENTITY_INSERT dbo.integration_events ON;
             INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
             VALUES (102, N'GearUpPurchased', N'102', N'EGP', 2500.0000, 201, 1, @saleTime);
             SET IDENTITY_INSERT dbo.integration_events OFF;`,
            { saleTime },
          );

          await botSync.sync();

          const event = await app.one<{ exchangeRate: string | null }>(
            `SELECT CONVERT(varchar(40), exchange_rate) AS exchangeRate FROM dbo.bot_events WHERE outbox_id = 102`,
          );
          assert.ok(event, 'Event 102 should be synced');
          assert.equal(
            new Decimal(event.exchangeRate!).toFixed(4),
            '50.0000',
            'Rate must match 50.0000',
          );
        },
      );

      // Boundary 3: Rate changed 1 second AFTER sale (completedAt = rateTime - 1s) with no earlier rate -> MUST FAIL with BOT_RATE_MISSING
      // (Under old +60s tolerance, this incorrectly succeeded!)
      await t.test(
        'Boundary 3: Rate changed 1 second AFTER sale (completedAt = rateTime - 1s) must reject future rate',
        async () => {
          const saleTime = new Date(rateTime.getTime() - 1000);
          await bot.exec(
            `SET IDENTITY_INSERT dbo.gearup_purchases ON;
             INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
             VALUES (103, 1, 201, 1, N'EGP', 2500.0, 2500.0, 0, 0, 2500.0, 0, N'completed', @saleTime);
             SET IDENTITY_INSERT dbo.gearup_purchases OFF;
             SET IDENTITY_INSERT dbo.integration_events ON;
             INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
             VALUES (103, N'GearUpPurchased', N'103', N'EGP', 2500.0000, 201, 1, @saleTime);
             SET IDENTITY_INSERT dbo.integration_events OFF;`,
            { saleTime },
          );

          try {
            await botSync.sync();
          } catch {
            // expected to throw or leave unsynced
          }

          const event = await app.one<{ id: string; exchangeRate: string | null }>(
            `SELECT id, CONVERT(varchar(40), exchange_rate) AS exchangeRate FROM dbo.bot_events WHERE outbox_id = 103`,
          );
          assert.equal(
            event,
            null,
            'Event 103 occurred before any exchange rate existed and must NOT be synced with a future rate',
          );
        },
      );
    });
  },
);
