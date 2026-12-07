import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { InvestmentsService } from '../src/modules/investments/investments.service';
import { WalletService } from '../src/modules/wallets/wallet.service';
import { availableEgpLotsQuery } from '../src/modules/investments/investment-funding';
import { summarizeCashEntries } from '../src/modules/reports/reports.service';
import type { InvestmentSchedule } from '../src/shared/investments';
import { withDisposableLocalDb } from './helpers/localdb';
import type { Sql } from '../src/db/database';

async function script(sql: Sql, path: string) {
  for (const batch of (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im))
    if (batch.trim()) await sql.exec(batch);
}
const actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };
test(
  'investment money: real SQL funding, return, held accrual and replay',
  {
    skip:
      process.env.RUN_LOCALDB_BOT_TESTS !== '1'
        ? 'Explicit disposable LocalDB opt-in required'
        : false,
    timeout: 420000,
  },
  async (t) => {
    await withDisposableLocalDb(async (app) => {
      await script(app, resolve(__dirname, '../../../docs/DATABASE_SCHEMA.sql'));
      const migration = resolve(__dirname, '../sql/20261028-investments.sql');
      await script(app, migration);
      await script(app, migration);
      await app.exec(
        `INSERT INTO dbo.users(id,singleton_key,password_hash,created_at,password_changed_at) VALUES(@id,N'owner',N'test',SYSUTCDATETIME(),SYSUTCDATETIME());
      UPDATE dbo.bookkeeping_state SET initialized_at=SYSUTCDATETIME(),cutover_at='2026-01-01';
      UPDATE dbo.wallets SET balance=1000 WHERE asset=N'EGP';
      INSERT INTO dbo.wallet_entries(id,operation_id,effect_key,asset,units,kind,income_eligible,created_at) VALUES(NEWID(),N'test-opening',N'egp',N'EGP',1000,N'Opening',1,'2026-01-01')`,
        { id: actor.userId },
      );
      let now = new Date('2026-10-29T19:01:00Z');
      const service = new InvestmentsService(app.asDatabase(), () => now);
      const create = (amount = '100') =>
        service.create(
          {
            name: 'Test stock',
            kind: 'Stock',
            currency: 'EGP',
            amount,
            startAt: now.toISOString(),
            operationId: randomUUID(),
          },
          actor,
        );
      await t.test(
        'EGP principal transfers do not create profit; sale gains and retries count once',
        async () => {
          const created = await create();
          assert.equal((await service.summary()).cash.EGP, '900.0000');
          const body = {
            operationId: randomUUID(),
            expectedVersion: created.version,
            saleAmount: '120',
          };
          const sold = await service.close(created.id, body, actor);
          await service.close(created.id, body, actor);
          assert.equal(sold.realizedProfit, '20.0000');
          assert.equal((await service.summary()).cash.EGP, '1020.0000');
          const entries = await app.query<Parameters<typeof summarizeCashEntries>[0][number]>(
            `SELECT type,CONVERT(varchar(40),amount) AS amount,currency,accounting_version AS accountingVersion,profit_eligible AS profitEligible,date FROM dbo.transactions`,
          );
          assert.equal(summarizeCashEntries(entries).netCashProfitUsd, '20.0000');
          await assert.rejects(
            service.close(created.id, { ...body, saleAmount: '121' }, actor),
            /different|claimed/i,
          );
          await assert.rejects(create('1021'), /Insufficient/);
        },
      );
      await t.test(
        'EGP sources stay reserved until return; only gain becomes a new convertible receipt',
        async () => {
          const created = await create();
          const available = async () =>
            (
              await app.query<{ units: string; allocatedEgp: string }>(availableEgpLotsQuery)
            ).reduce((sum, row) => sum + Number(row.units) - Number(row.allocatedEgp), 0);
          assert.equal((await service.summary()).cash.EGP, '900.0000');
          assert.equal(await available(), 900);
          await service.close(
            created.id,
            { operationId: randomUUID(), expectedVersion: created.version, saleAmount: '120' },
            actor,
          );
          assert.equal((await service.summary()).cash.EGP, '1020.0000');
          assert.equal(await available(), 1020);
          const loss = await create();
          await service.close(
            loss.id,
            { operationId: randomUUID(), expectedVersion: loss.version, saleAmount: '80' },
            actor,
          );
          assert.equal((await service.summary()).cash.EGP, '1000.0000');
          assert.equal(await available(), 1000);
        },
      );
      await t.test(
        'weekend returns do not compound until release and overlapping scans are harmless',
        async () => {
          const schedule: InvestmentSchedule = {
            frequency: 'daily',
            percentage: '10',
            paymentTime: '20:00',
            timeZone: 'Africa/Cairo',
            weekdays: [0, 1, 2, 3, 4, 6],
            weekDay: 0,
            monthDay: 1,
            yearMonth: 1,
            yearDay: 1,
          };
          const created = await service.create(
            {
              name: 'Daily savings',
              kind: 'Yield',
              currency: 'EGP',
              amount: '10',
              startAt: now.toISOString(),
              operationId: randomUUID(),
              schedule,
            },
            actor,
          );
          now = new Date('2026-10-30T18:01:00Z');
          await service.processDue();
          let detail = await service.detail(created.id, 1);
          assert.equal(detail.investment.balance, '10.0000');
          assert.equal(detail.investment.pendingProfit, '1.0000');
          await assert.rejects(
            service.close(
              created.id,
              { operationId: randomUUID(), expectedVersion: detail.investment.version },
              actor,
            ),
            /held|pending/i,
          );
          now = new Date('2026-10-31T18:01:00Z');
          await Promise.all([service.processDue(), service.processDue()]);
          detail = await service.detail(created.id, 1);
          assert.equal(detail.investment.balance, '12.0000');
          assert.equal(detail.investment.pendingProfit, '0.0000');
          assert.equal(detail.events.filter((e) => e.scheduledAt).length, 2);
          await service.close(
            created.id,
            { operationId: randomUUID(), expectedVersion: detail.investment.version },
            actor,
          );
          now = new Date('2026-11-02T18:01:00Z');
          await service.processDue();
          assert.equal((await service.detail(created.id, 1)).investment.balance, '0.0000');
          assert.equal((await service.summary()).cash.EGP, '1022.0000');
        },
      );
      await t.test(
        'rate edits preserve earlier occurrences and stale versions cannot overwrite them',
        async () => {
          const schedule: InvestmentSchedule = {
            frequency: 'daily',
            percentage: '1',
            paymentTime: '20:00',
            timeZone: 'Africa/Cairo',
            weekdays: [0, 1, 2, 3, 4, 5, 6],
            weekDay: 0,
            monthDay: 1,
            yearMonth: 1,
            yearDay: 1,
          };
          const created = await service.create(
            {
              name: 'Changing rate',
              kind: 'Yield',
              currency: 'EGP',
              amount: '100',
              startAt: now.toISOString(),
              operationId: randomUUID(),
              schedule,
            },
            actor,
          );
          now = new Date(now.getTime() + 86400000);
          await service.processDue();
          await assert.rejects(
            service.edit(
              created.id,
              {
                operationId: randomUUID(),
                expectedVersion: created.version,
                schedule: { ...schedule, percentage: '2' },
              },
              actor,
            ),
            /changed/i,
          );
          let detail = await service.detail(created.id, 1);
          assert.equal(detail.investment.balance, '101.0000');
          await service.edit(
            created.id,
            {
              operationId: randomUUID(),
              expectedVersion: detail.investment.version,
              schedule: { ...schedule, percentage: '2' },
            },
            actor,
          );
          now = new Date(now.getTime() + 86400000);
          await service.processDue();
          detail = await service.detail(created.id, 1);
          assert.equal(detail.investment.balance, '103.0200');
          assert.deepEqual(
            detail.events
              .filter((e) => e.scheduledAt)
              .map((e) => Number(e.percentage))
              .sort(),
            [1, 2],
          );
          await service.close(
            created.id,
            { operationId: randomUUID(), expectedVersion: detail.investment.version },
            actor,
          );
        },
      );
      await t.test(
        'competing investments cannot both spend the same available EGP cash',
        async () => {
          const before = (await service.summary()).cash.EGP;
          assert.equal(before, '1025.0200');
          const attempts = await Promise.allSettled([create('700'), create('700')]);
          assert.equal(attempts.filter((item) => item.status === 'fulfilled').length, 1);
          const accepted = attempts.find((item) => item.status === 'fulfilled');
          assert.ok(accepted?.status === 'fulfilled');
          assert.equal((await service.summary()).cash.EGP, '325.0200');
          await service.close(
            accepted.value.id,
            {
              operationId: randomUUID(),
              expectedVersion: accepted.value.version,
              saleAmount: '700',
            },
            actor,
          );
          assert.equal((await service.summary()).cash.EGP, before);
        },
      );
      await t.test(
        'actual journal edits/voids and EGP conversion preserve spendable cash and reserved lots',
        async () => {
          const before = (await service.summary()).cash.EGP,
            id = randomUUID();
          await app.exec(
            `INSERT INTO dbo.transactions(id,currency,type,amount,date,category_id,source_kind,accounting_version,profit_eligible)
          VALUES(@id,N'EGP',N'income',100,@now,(SELECT TOP(1) id FROM dbo.categories),N'Manual',2,1)`,
            { id, now },
          );
          assert.equal(Number((await service.summary()).cash.EGP), Number(before) + 100);
          await app.exec(`UPDATE dbo.transactions SET amount=80 WHERE id=@id`, { id });
          assert.equal(Number((await service.summary()).cash.EGP), Number(before) + 80);
          await app.exec(`UPDATE dbo.transactions SET voided_at=@now WHERE id=@id`, { id, now });
          assert.equal((await service.summary()).cash.EGP, before);
          const holding = await create('900');
          const wallets = new WalletService(app.asDatabase());
          await assert.rejects(
            wallets.convert(
              {
                operationId: randomUUID(),
                egpSpent: '150',
                egpPerUsd: '50',
                date: new Date().toISOString(),
              },
              actor,
            ),
            /Insufficient/,
          );
          await wallets.convert(
            {
              operationId: randomUUID(),
              egpSpent: '100',
              egpPerUsd: '50',
              date: new Date().toISOString(),
            },
            actor,
          );
          assert.equal((await service.summary()).cash.EGP, '0.0000');
          await service.close(
            holding.id,
            { operationId: randomUUID(), expectedVersion: holding.version, saleAmount: '900' },
            actor,
          );
          assert.equal((await service.summary()).cash.EGP, '900.0000');
          const lots = await app.query<{ units: string; allocatedEgp: string }>(
            availableEgpLotsQuery,
          );
          assert.equal(
            lots.reduce((sum, row) => sum + Number(row.units) - Number(row.allocatedEgp), 0),
            900,
          );
        },
      );
      await t.test(
        'overflow remains readable and repairable; failed accounts cannot starve healthy savings',
        async () => {
          const schedule: InvestmentSchedule = {
            frequency: 'daily',
            percentage: '100',
            paymentTime: '20:00',
            timeZone: 'Africa/Cairo',
            weekdays: [0, 1, 2, 3, 4, 5, 6],
            weekDay: 0,
            monthDay: 1,
            yearMonth: 1,
            yearDay: 1,
          };
          const big = await service.create(
            {
              name: 'Large savings',
              kind: 'Yield',
              currency: 'EGP',
              amount: '60000000000000',
              startAt: now.toISOString(),
              operationId: randomUUID(),
              schedule,
            },
            actor,
          );
          // Existing bad configurations fixture: all 25 poison rows sort before the healthy one.
          await app.exec(
            `DECLARE @i int=0; WHILE @i<24 BEGIN
          INSERT INTO dbo.investments(id,name,kind,currency,principal,balance,schedule_json,start_at,next_due_at)
          VALUES(NEWID(),N'Overflow fixture',N'Yield',N'EGP',60000000000000,60000000000000,@schedule,@start,DATEADD(minute,-1,@due)); SET @i=@i+1; END`,
            { schedule: JSON.stringify(schedule), start: now, due: new Date(big.nextDueAt!) },
          );
          const healthy = await service.create(
            {
              name: 'Healthy savings',
              kind: 'Yield',
              currency: 'EGP',
              amount: '10',
              startAt: now.toISOString(),
              operationId: randomUUID(),
              schedule: { ...schedule, percentage: '1', paymentTime: '20:01' },
            },
            actor,
          );
          now = new Date(now.getTime() + 86400000 + 120000);
          await service.processDue();
          await service.processDue();
          assert.equal((await service.detail(healthy.id, 1)).investment.balance, '10.1000');
          const failed = (await service.detail(big.id, 1)).investment;
          assert.equal(failed.balance, '60000000000000.0000');
          assert.ok(failed.processingError);
          await service.edit(
            big.id,
            {
              operationId: randomUUID(),
              expectedVersion: failed.version,
              schedule: { ...schedule, percentage: '0' },
            },
            actor,
          );
          await service.processDue();
          const repaired = (await service.detail(big.id, 1)).investment;
          assert.equal(repaired.processingError, null);
          assert.equal(repaired.balance, '60000000000000.0000');
          await service.close(
            big.id,
            { operationId: randomUUID(), expectedVersion: repaired.version },
            actor,
          );
          assert.equal((await service.detail(big.id, 1)).investment.status, 'Closed');
        },
      );
    });
  },
);
