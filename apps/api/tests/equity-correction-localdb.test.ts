import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import { ReportsService } from '../src/modules/reports/reports.service.js';
import type { Actor } from '../src/shared/commerce.js';
import { DomainError } from '../src/shared-kernel/domain-error.js';

const root = resolve(__dirname, '../../..');
const actor: Actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };

async function executeSqlScript(sql: LocalDb, filePath: string) {
  const content = await readFile(filePath, 'utf8');
  for (const batch of content.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
    if (batch.trim()) await sql.exec(batch);
  }
}

test(
  'EquityCorrection Suite (Disposable LocalDB): Rules, Live Enforcement, Profit Isolation, and Auditing',
  {
    skip:
      process.env.RUN_LOCALDB_BOT_TESTS !== '1'
        ? 'Set RUN_LOCALDB_BOT_TESTS=1 to run disposable LocalDB backend tests'
        : false,
    timeout: 360_000,
  },
  async (t) => {
    await withDisposableLocalDb(async (app, bot) => {
      const db = app.asDatabase();
      await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
      await executeSqlScript(app, resolve(root, 'apps/api/sql/20261102-entry-mode.sql'));
      await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

      const wallets = new WalletService(db);
      const reports = new ReportsService(db);

      await app.exec(
        `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (NEWID(), N'owner', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME());
         IF NOT EXISTS (SELECT 1 FROM dbo.users WHERE id = @actorId)
         INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@actorId, N'test_actor', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME());`,
        { actorId: actor.userId },
      );

      // Subtest 1: Blocked when system is in ENTRY mode
      await t.test('1. Equity correction is rejected when system is not LIVE', async () => {
        await assert.rejects(
          wallets.equityCorrection(
            {
              operationId: randomUUID(),
              currency: 'USD',
              amount: '100.0000',
              direction: 'Increase',
              reason: 'Initial capital adjustment attempt',
              confirmation: 'CONFIRM',
            },
            actor,
          ),
          (err: unknown) => err instanceof DomainError && err.statusCode === 409,
        );
      });

      // Now set system to LIVE
      const now = new Date();
      await app.exec(
        `UPDATE dbo.bookkeeping_state
         SET initialized_at = @now, cutover_at = @now
         WHERE singleton_key = N'singleton'`,
        { now },
      );

      // Subtest 2: Input validation
      await t.test(
        '2. Input validation: short reason, missing confirm, negative amount rejected',
        async () => {
          // Short reason (< 10 chars)
          await assert.rejects(
            wallets.equityCorrection(
              {
                operationId: randomUUID(),
                currency: 'USD',
                amount: '100.0000',
                direction: 'Increase',
                reason: 'Too short',
                confirmation: 'CONFIRM',
              },
              actor,
            ),
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );

          // Invalid confirmation
          await assert.rejects(
            wallets.equityCorrection(
              {
                operationId: randomUUID(),
                currency: 'USD',
                amount: '100.0000',
                direction: 'Increase',
                reason: 'Valid correction reason explanation',
                confirmation: 'WRONG' as unknown as 'CONFIRM',
              },
              actor,
            ),
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );

          // Zero amount
          await assert.rejects(
            wallets.equityCorrection(
              {
                operationId: randomUUID(),
                currency: 'USD',
                amount: '0.0000',
                direction: 'Increase',
                reason: 'Valid correction reason explanation',
                confirmation: 'CONFIRM',
              },
              actor,
            ),
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );
        },
      );

      // Subtest 3: USD EquityCorrection creates cash entry with profit_eligible = 0
      await t.test(
        '3. USD EquityCorrection creates cash entry with profit_eligible = 0',
        async () => {
          const opId = randomUUID();
          const res = await wallets.equityCorrection(
            {
              operationId: opId,
              currency: 'USD',
              amount: '500.0000',
              direction: 'Increase',
              reason: 'Owner injected additional personal capital',
              confirmation: 'CONFIRM',
            },
            actor,
          );
          assert.equal(res.success, true);

          // Check cash transaction
          const tx = await app.one<{ amount: string; profitEligible: boolean; sourceKind: string }>(
            `SELECT CONVERT(varchar(40), amount) AS amount,
                  profit_eligible AS profitEligible,
                  source_kind AS sourceKind
           FROM dbo.transactions WHERE operation_id = @opId`,
            { opId },
          );
          assert.ok(tx);
          assert.equal(tx.amount, '500.0000');
          assert.equal(tx.profitEligible, false);
          assert.equal(tx.sourceKind, 'EquityCorrection');

          // Check dashboard profit remains exactly 0.0000
          const from = new Date(Date.now() - 86400000);
          const to = new Date(Date.now() + 86400000);
          const dash = await reports.dashboard(from, to);
          assert.equal(dash.current.usdIncome, '0.0000');
          assert.equal(dash.current.netCashProfitUsd, '0.0000');

          // Check audit entry
          const audit = await app.one<{ action: string }>(
            `SELECT action FROM dbo.audit_logs WHERE action = N'wallet.equity_correction'`,
          );
          assert.ok(audit);
        },
      );

      // Subtest 4: EGP EquityCorrection and conversion profit isolation
      await t.test(
        '4. EGP EquityCorrection creates income_eligible=0 wallet entry and zero conversion profit',
        async () => {
          const opId = randomUUID();
          const res = await wallets.equityCorrection(
            {
              operationId: opId,
              currency: 'EGP',
              amount: '25000.0000',
              direction: 'Increase',
              reason: 'Discrepancy reconciliation for EGP bank balance',
              confirmation: 'CONFIRM',
            },
            actor,
          );
          assert.equal(res.success, true);

          // Check wallet balance
          const summary = await wallets.summary();
          const egpWallet = summary.wallets.find((w) => w.asset === 'EGP');
          assert.equal(egpWallet?.balance, '25000.0000');

          // Check wallet entry income_eligible is 0
          const entry = await app.one<{ incomeEligible: boolean; kind: string }>(
            `SELECT income_eligible AS incomeEligible, kind
           FROM dbo.wallet_entries WHERE operation_id = @opId`,
            { opId },
          );
          assert.ok(entry);
          assert.equal(entry.incomeEligible, false);
          assert.equal(entry.kind, 'EquityCorrection');

          // Converting this EGP to USD must produce 0 cash profit
          const convRes = await wallets.convert(
            {
              operationId: randomUUID(),
              egpSpent: '25000.0000',
              egpPerUsd: '50.0000',
              date: new Date().toISOString(),
            },
            actor,
          );
          assert.equal(convRes.success, true);

          const from = new Date(Date.now() - 86400000);
          const to = new Date(Date.now() + 86400000);
          const dash = await reports.dashboard(from, to);
          assert.equal(dash.current.usdIncome, '0.0000');
          assert.equal(dash.current.netCashProfitUsd, '0.0000');
        },
      );

      // Subtest 5: Negative EquityCorrection rejects if balance becomes negative
      await t.test(
        '5. Negative EquityCorrection rejects when balance would become negative',
        async () => {
          await assert.rejects(
            wallets.equityCorrection(
              {
                operationId: randomUUID(),
                currency: 'HUAWEI',
                amount: '1000.0000',
                direction: 'Decrease',
                reason: 'Removal of nonexistent points balance',
                confirmation: 'CONFIRM',
              },
              actor,
            ),
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );
        },
      );
    });
  },
);
