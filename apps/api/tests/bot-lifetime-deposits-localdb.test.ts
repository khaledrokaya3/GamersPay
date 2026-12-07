import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import type { Sql } from '../src/db/database.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';
import { withDisposableLocalDb } from './helpers/localdb.js';

// Regression proof for the all-time Net bug (bot-net-egp plan): the lifetime
// deposits query in BotSyncService.lifetimeBotFigures used to put a scalar
// subquery inside SUM(...) — invalid on SQL Server (error 130) — and a
// silent catch then fell back to USD-only deposits, so every EGP deposit
// vanished from totalDepositsUsd and the all-time Net card. The mocked-DB
// unit tests could not see it; only a real SQL Server can. The fix resolves
// the fallback rate per row with OUTER APPLY before the aggregate and lets
// failures surface.
//
// Run on Windows with: RUN_LOCALDB_BOT_TESTS=1 npm run test:bot-lifetime:localdb

const root = resolve(__dirname, '../../..');
const migrations = [
  '20261026-wallet-trading.sql',
  '20261026-midasbuy-gearup.sql',
  '20261027-bot-import-windows.sql',
  '20261027-gearup-shared-stock.sql',
  '20261028-gearup-subcategory-ownership.sql',
  '20261108-bot-sale-exchange-rate.sql',
  '20261108-exchange-rate-history.sql',
  '20261109-bot-pending-events.sql',
  '20261124-bot-daily-statistics.sql',
  '20261128-bot-links-statistics.sql',
];

async function script(sql: Sql, path: string) {
  for (const batch of (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im))
    if (batch.trim()) await sql.exec(batch);
}

test(
  'disposable LocalDB: lifetime bot deposits count EGP at snapshot and history rates',
  {
    skip:
      process.env.RUN_LOCALDB_BOT_TESTS !== '1'
        ? 'Set RUN_LOCALDB_BOT_TESTS=1 to create disposable Windows LocalDB databases'
        : false,
    timeout: 420_000,
  },
  async () => {
    await withDisposableLocalDb(async (app) => {
      const db = app.asDatabase();
      await script(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
      for (const file of migrations) await script(app, resolve(root, 'apps/api/sql', file));
      await app.exec(
        `UPDATE dbo.bookkeeping_state SET initialized_at=SYSUTCDATETIME(),cutover_at=DATEADD(day,-1,SYSUTCDATETIME());
         INSERT INTO dbo.bot_integration_state (id)
         SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM dbo.bot_integration_state WHERE id = 1);`,
      );

      // One known history rate, effective before every deposit below. Any
      // backfilled row is cleared first so the fixture is deterministic.
      await app.exec(`DELETE FROM dbo.exchange_rate_history;
        INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
        VALUES (NEWID(), 25, '2026-01-01T00:00:00', N'test');`);

      // Three deposits, mirroring the Net Today per-event snapshot logic:
      //  - 100 USD (no conversion)
      //  - 1000 EGP with a stored snapshot rate of 50  -> 20 USD
      //  -  500 EGP legacy row, snapshot NULL -> history rate 25 -> 20 USD
      await app.exec(`INSERT INTO dbo.bot_events
          (id, epoch, outbox_id, event_kind, external_id, currency, amount, exchange_rate, completed_at)
        VALUES
          (NEWID(), 1, 1, N'DepositCredited', N'usd-deposit',   N'USD', 100,  NULL, '2026-06-01T10:00:00'),
          (NEWID(), 1, 2, N'DepositCredited', N'egp-snapshot',  N'EGP', 1000, 50,   '2026-06-01T11:00:00'),
          (NEWID(), 1, 3, N'DepositCredited', N'egp-legacy',    N'EGP', 500,  NULL, '2026-06-02T10:00:00');`);

      const service = new BotSyncService(db, null);
      const status = await service.status();

      // 100 + 1000/50 + 500/25 = 140. Before the fix this read 100 (USD only)
      // because the aggregate query failed and the catch hid the error.
      assert.equal(status.totalDepositsUsd, '140.0000');
      assert.equal(status.totalDepositsEgp, '1500.0000');
      // No inventory purchases in this fixture, so Net equals deposits.
      assert.equal(status.netProfitUsd, '140.0000');
    });
  },
);
