import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { withDisposableLocalDb } from './helpers/localdb';
import { seedCommerceFixture } from './helpers/fixtures';
import { FinanceService } from '../src/modules/finance/finance.service';
import { InventoryService } from '../src/modules/inventory/inventory.service';
import type { WalletService } from '../src/modules/wallets/wallet.service';

test(
  'audit restoration: bill schedules and stock removal on disposable SQL',
  {
    skip: process.env.RUN_LOCALDB_BOT_TESTS !== '1',
    timeout: 240000,
  },
  async (t) => {
    await withDisposableLocalDb(async (app) => {
      for (const batch of (
        await readFile(resolve(__dirname, '../../../docs/DATABASE_SCHEMA.sql'), 'utf8')
      )
        .replace(/^\uFEFF/, '')
        .split(/^\s*GO\s*$/im)) {
        if (batch.trim()) await app.exec(batch);
      }
      const db = app.asDatabase();
      const f = await seedCommerceFixture(db);
      const finance = new FinanceService(db, {} as WalletService);
      await app.exec(
        "UPDATE bookkeeping_state SET initialized_at=SYSUTCDATETIME(),cutover_at='1970-01-01'",
      );
      const scenario = (name: string, run: () => Promise<void>) =>
        t.test(
          name,
          {
            skip:
              !!process.env.AUDIT_BILLS_CASE &&
              !new RegExp(process.env.AUDIT_BILLS_CASE).test(name),
          },
          run,
        );
      const category = await app.one<{ id: string }>(
        "SELECT TOP 1 id FROM categories WHERE type=N'expense'",
      );
      assert.ok(category);
      const day = (offset: number) =>
        new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
      const create = (startDate: string) =>
        finance.createRule({
          name: 'Audit rent',
          amount: '10',
          amountIsEstimate: false,
          categoryId: category.id,
          frequency: 'monthly',
          interval: 1,
          startDate,
          reminderDaysBefore: 1,
          autoCreate: true,
        });
      await scenario(
        'schedule edits replace obsolete payable dates and preserve paid/skipped history',
        async () => {
          const rule = await create(day(1));
          const paidId = randomUUID(),
            skippedId = randomUUID();
          await app.exec(
            `INSERT INTO bill_occurrences (id,rule_id,due_date,amount,status)
        VALUES (@paid,@rule,@past,7,N'Paid'),(@skipped,@rule,@past2,8,N'Skipped')`,
            {
              paid: paidId,
              skipped: skippedId,
              rule: rule.id,
              past: new Date(`${day(-2)}T00:00:00Z`),
              past2: new Date(`${day(-1)}T00:00:00Z`),
            },
          );
          await finance.updateRule(rule.id, { startDate: day(2), amount: '20' });
          await finance.ensureBills();
          const rows = await app.query<{ id: string; due: string; amount: string; status: string }>(
            `SELECT id,CONVERT(varchar(10),due_date,23) AS due,CONVERT(varchar(40),amount) AS amount,status
         FROM bill_occurrences WHERE rule_id=@id ORDER BY due_date`,
            { id: rule.id },
          );
          assert.deepEqual(
            rows
              .filter((r) => r.status === 'Pending' || r.status === 'Overdue')
              .map((r) => [r.due, r.amount]),
            [[day(2), '20.0000']],
          );
          assert.deepEqual(
            rows
              .filter((r) => r.status === 'Paid' || r.status === 'Skipped')
              .map((r) => [r.id.toLowerCase(), r.amount, r.status]),
            [
              [paidId, '7.0000', 'Paid'],
              [skippedId, '8.0000', 'Skipped'],
            ],
          );
        },
      );
      await scenario('a bill starting today is immediately payable', async () => {
        const rule = await create(day(0));
        const today = await app.one<{ status: string }>(
          'SELECT status FROM bill_occurrences WHERE rule_id=@id AND due_date=@today',
          { id: rule.id, today: new Date(`${day(0)}T00:00:00Z`) },
        );
        assert.equal(today?.status, 'Pending');
      });
      await scenario(
        'editing future schedule and amount preserves overdue history and valid occurrence IDs',
        async () => {
          const rule = await create(day(-40));
          const before = await app.query<{ id: string; due: Date; amount: string }>(
            'SELECT id,due_date AS due,CONVERT(varchar(40),amount) AS amount FROM bill_occurrences WHERE rule_id=@id ORDER BY due_date',
            { id: rule.id },
          );
          const past = before.filter((row) => row.due.toISOString().slice(0, 10) < day(0));
          const future = before.filter((row) => row.due.toISOString().slice(0, 10) >= day(0));
          await finance.updateRule(rule.id, { amount: '20' });
          await finance.updateRule(rule.id, { amount: '20' });
          const afterAmount = await app.query<{ id: string; due: Date; amount: string }>(
            'SELECT id,due_date AS due,CONVERT(varchar(40),amount) AS amount FROM bill_occurrences WHERE rule_id=@id ORDER BY due_date',
            { id: rule.id },
          );
          assert.deepEqual(
            afterAmount.filter((row) => row.due.toISOString().slice(0, 10) < day(0)),
            past,
          );
          assert.deepEqual(
            afterAmount
              .filter((row) => row.due.toISOString().slice(0, 10) >= day(0))
              .map((row) => row.id),
            future.map((row) => row.id),
          );
          await finance.updateRule(rule.id, { frequency: 'weekly' });
          await finance.ensureBills();
          await finance.ensureBills();
          const afterSchedule = await app.query<{ id: string; due: Date; amount: string }>(
            'SELECT id,due_date AS due,CONVERT(varchar(40),amount) AS amount FROM bill_occurrences WHERE rule_id=@id ORDER BY due_date',
            { id: rule.id },
          );
          assert.deepEqual(
            afterSchedule.filter((row) => row.due.toISOString().slice(0, 10) < day(0)),
            past,
          );
          const expected = new Date(`${day(-40)}T00:00:00Z`);
          while (expected.toISOString().slice(0, 10) <= day(0))
            expected.setUTCDate(expected.getUTCDate() + 7);
          assert.deepEqual(
            afterSchedule
              .filter((row) => row.due.toISOString().slice(0, 10) > day(0))
              .map((row) => row.due.toISOString().slice(0, 10)),
            [expected.toISOString().slice(0, 10)],
          );
        },
      );
      await scenario(
        'skips preserve paid expenses, repeat safely and reject unknown occurrences',
        async () => {
          await app.exec(
            "UPDATE bookkeeping_state SET initialized_at=SYSUTCDATETIME(),cutover_at='1970-01-01'",
          );
          const rule = await create(day(6));
          const occurrence = await app.one<{ id: string }>(
            'SELECT id FROM bill_occurrences WHERE rule_id=@id',
            { id: rule.id },
          );
          assert.ok(occurrence);
          await finance.payOccurrence(occurrence.id, '10', new Date().toISOString(), randomUUID());
          await assert.rejects(finance.skipOccurrence(occurrence.id), {
            errorCode: 'VALIDATION_ERROR',
          });
          assert.equal(
            (
              await app.one<{ status: string }>(
                'SELECT status FROM bill_occurrences WHERE id=@id',
                { id: occurrence.id },
              )
            )?.status,
            'Paid',
          );
          const skippedRule = await create(day(7));
          const skipped = await app.one<{ id: string }>(
            'SELECT id FROM bill_occurrences WHERE rule_id=@id',
            { id: skippedRule.id },
          );
          assert.ok(skipped);
          await finance.skipOccurrence(skipped.id);
          await finance.skipOccurrence(skipped.id);
          await assert.rejects(finance.skipOccurrence(randomUUID()), { errorCode: 'NOT_FOUND' });
          const racedRule = await create(day(8));
          const raced = await app.one<{ id: string }>(
            'SELECT id FROM bill_occurrences WHERE rule_id=@id',
            { id: racedRule.id },
          );
          assert.ok(raced);
          const results = await Promise.allSettled([
            finance.payOccurrence(raced.id, '10', new Date().toISOString(), randomUUID()),
            finance.skipOccurrence(raced.id),
          ]);
          assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
          const state = await app.one<{ status: string; count: number }>(
            'SELECT status,(SELECT COUNT(*) FROM transactions WHERE bill_occurrence_id=@id) AS count FROM bill_occurrences WHERE id=@id',
            { id: raced.id },
          );
          assert.ok(state);
          assert.equal(state.count, state.status === 'Paid' ? 1 : 0);
        },
      );
      await scenario(
        'all unpaid bills remain listed after more than 200 completed bills',
        async () => {
          const rule = await create(day(9));
          await app.exec(
            `;WITH numbers AS (SELECT TOP 205 ROW_NUMBER() OVER(ORDER BY (SELECT NULL)) AS n FROM sys.all_objects)
          INSERT INTO bill_occurrences(id,rule_id,due_date,amount,status)
          SELECT NEWID(),@rule,DATEADD(day,-n,CAST(GETUTCDATE() AS date)),1,N'Skipped' FROM numbers`,
            { rule: rule.id },
          );
          const unpaid = await app.query<{ id: string }>(
            "SELECT id FROM bill_occurrences WHERE status IN(N'Pending',N'Overdue')",
          );
          const rows = (await finance.listBills()) as { id: string; status: string }[];
          assert.ok(unpaid.length > 1);
          assert.deepEqual(
            new Set(
              rows
                .filter((row) => row.status === 'Pending' || row.status === 'Overdue')
                .map((row) => row.id),
            ),
            new Set(unpaid.map((row) => row.id)),
          );
          assert.equal(
            rows.filter((row) => row.status === 'Paid' || row.status === 'Skipped').length,
            200,
          );
        },
      );
      await scenario(
        'payment racing a schedule edit leaves only the winning payable occurrence',
        async () => {
          for (let attempt = 0; attempt < 3; attempt++) {
            const rule = await create(day(12));
            const old = await app.one<{ id: string }>(
              'SELECT id FROM bill_occurrences WHERE rule_id=@id',
              { id: rule.id },
            );
            assert.ok(old);
            const results = await Promise.allSettled([
              finance.payOccurrence(old.id, '10', new Date().toISOString(), randomUUID()),
              finance.updateRule(rule.id, { startDate: day(13), amount: '20' }),
            ]);
            if (results[1].status === 'rejected') throw results[1].reason;
            const rows = await app.query<{
              id: string;
              status: string;
              amount: string;
              count: number;
            }>(
              `SELECT id,status,CONVERT(varchar(40),amount) AS amount,
              (SELECT COUNT(*) FROM transactions WHERE bill_occurrence_id=o.id) AS count
             FROM bill_occurrences o WHERE rule_id=@id`,
              { id: rule.id },
            );
            assert.equal(rows.filter((row) => row.status === 'Pending').length, 1);
            assert.equal(rows.find((row) => row.status === 'Pending')?.amount, '20.0000');
            if (results[0].status === 'fulfilled') {
              assert.equal(rows.find((row) => row.id === old.id)?.status, 'Paid');
              assert.equal(rows.find((row) => row.id === old.id)?.amount, '10.0000');
              assert.equal(rows.find((row) => row.id === old.id)?.count, 1);
            } else {
              assert.equal((results[0].reason as { errorCode?: string }).errorCode, 'NOT_FOUND');
              assert.equal(
                rows.reduce((sum, row) => sum + row.count, 0),
                0,
              );
            }
          }
        },
      );
      await scenario(
        'generation repairs old drifted future dates while retaining later canonical dates',
        async () => {
          const year = new Date().getUTCFullYear();
          const rule = await create(`${year}-01-31`);
          const validLater = `${year + 1}-01-31`;
          const invalidLater = `${year + 1}-01-28`;
          const validId = randomUUID();
          await app.exec(
            `INSERT INTO bill_occurrences(id,rule_id,due_date,amount,status)
          VALUES(@valid,@rule,@validDate,10,N'Pending'),(NEWID(),@rule,@invalidDate,10,N'Pending')`,
            {
              valid: validId,
              rule: rule.id,
              validDate: new Date(`${validLater}T00:00:00Z`),
              invalidDate: new Date(`${invalidLater}T00:00:00Z`),
            },
          );
          await finance.ensureBills();
          const rows = await app.query<{ id: string; due: string }>(
            'SELECT id,CONVERT(varchar(10),due_date,23) AS due FROM bill_occurrences WHERE rule_id=@id',
            { id: rule.id },
          );
          assert.equal(
            rows.some((row) => row.due === invalidLater),
            false,
          );
          assert.equal(rows.find((row) => row.due === validLater)?.id.toLowerCase(), validId);
        },
      );
      await scenario(
        'old daily bills retain valid current and future occurrences beyond the enumeration cap',
        async () => {
          const ruleId = randomUUID(),
            todayId = randomUUID(),
            futureId = randomUUID();
          await app.exec(
            `INSERT INTO bill_rules(id,name,amount,category_id,frequency,interval,start_date)
          VALUES(@rule,N'Old daily',10,@category,N'daily',1,'2010-01-01');
          INSERT INTO bill_occurrences(id,rule_id,due_date,amount,status)
          VALUES(@todayId,@rule,@today,10,N'Pending'),(@futureId,@rule,@future,10,N'Pending')`,
            {
              rule: ruleId,
              category: category.id,
              todayId,
              futureId,
              today: new Date(`${day(0)}T00:00:00Z`),
              future: new Date(`${day(1)}T00:00:00Z`),
            },
          );
          await finance.ensureBills();
          const rows = await app.query<{ id: string }>(
            'SELECT id FROM bill_occurrences WHERE rule_id=@rule',
            { rule: ruleId },
          );
          assert.deepEqual(
            new Set(rows.map((row) => row.id.toLowerCase())),
            new Set([todayId, futureId]),
          );
        },
      );
      await scenario('parallel generation creates each occurrence once', async () => {
        const rule = await create(day(3));
        await app.exec('DELETE FROM bill_occurrences WHERE rule_id=@id', { id: rule.id });
        await Promise.all([finance.ensureBills(), finance.ensureBills(), finance.ensureBills()]);
        const count = await app.one<{ total: number }>(
          'SELECT COUNT(*) AS total FROM bill_occurrences WHERE rule_id=@id',
          { id: rule.id },
        );
        assert.equal(count?.total, 1);
      });
      await scenario(
        'retried count removal returns the original encrypted cards without removing another batch',
        async () => {
          const inventory = new InventoryService(db, f.pinCipher);
          for (const code of ['FIRST', 'SECOND', 'THIRD']) {
            const encrypted = f.pinCipher.encrypt(code);
            await app.exec(
              `INSERT INTO pins (id,product_id,code_cipher,code_iv,code_hash,key_version,cost_price,status,added_at)
          VALUES (@id,@product,@cipher,@iv,@hash,@version,1,N'InStock',SYSUTCDATETIME())`,
              {
                id: randomUUID(),
                product: f.cardProductId,
                cipher: encrypted.cipher,
                iv: encrypted.iv,
                hash: f.pinCipher.hash(code),
                version: encrypted.keyVersion,
              },
            );
          }
          const command = { productId: f.cardProductId, count: 1, operationId: randomUUID() };
          const actor = { userId: randomUUID(), ipAddress: null };
          await app.exec(
            `INSERT INTO users(id,password_hash,created_at,password_changed_at)
        VALUES(@id,N'test',SYSUTCDATETIME(),SYSUTCDATETIME())`,
            { id: actor.userId },
          );
          const first = await inventory.removeByCount(command, actor);
          assert.equal(await inventory.removeByCount(command, actor), first);
          const counts = await app.one<{ removed: number }>(
            "SELECT COUNT(*) AS removed FROM pins WHERE status=N'Removed'",
          );
          assert.equal(counts?.removed, 1);
          await assert.rejects(inventory.removeByCount({ ...command, count: 2 }, actor), {
            errorCode: 'IDEMPOTENCY_CONFLICT',
          });
          const operation = await app.one<{ result: string }>(
            'SELECT result_json AS result FROM financial_operations WHERE id=@id',
            { id: command.operationId },
          );
          assert.ok(operation);
          assert.equal(/FIRST|SECOND|THIRD/.test(operation.result), false);
        },
      );
    });
  },
);
