import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { FinanceService } from '../src/modules/finance/finance.service';
import { InvestmentsService } from '../src/modules/investments/investments.service';
import { ReportsService } from '../src/modules/reports/reports.service';
import { WalletService } from '../src/modules/wallets/wallet.service';
import type { InvestmentSchedule } from '../src/shared/investments';
import { withDisposableLocalDb, type LocalDb } from './helpers/localdb';
import type { Sql } from '../src/db/database';

// Test-round-6 regressions (defects 1, 2, 3, 4, 6). Defect 5 is covered by
// tests/docs-auth-unit.test.ts. These need a real SQL Server (LocalDB on
// Windows) and stay gated behind the same opt-in as the other LocalDB suites.
const gated =
  process.env.RUN_LOCALDB_BOT_TESTS !== '1'
    ? 'Explicit disposable LocalDB opt-in required'
    : false;
const actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };

async function script(sql: Sql, path: string) {
  for (const batch of (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im))
    if (batch.trim()) await sql.exec(batch);
}

const MIGRATIONS = [
  '20261026-wallet-trading.sql',
  '20261027-bot-import-windows.sql',
  '20261027-gearup-shared-stock.sql',
  '20261028-gearup-subcategory-label.sql',
  '20261028-gearup-subcategory-ownership.sql',
  '20261028-investments.sql',
  '20261029-commerce-details.sql',
  '20261029-order-adjustments.sql',
  '20261101-investment-types.sql',
  '20261102-entry-mode.sql',
  '20261107-bills-currency.sql',
  '20261107-managed-accounts.sql',
  '20261107-personal-transactions.sql',
  '20261108-bot-sale-exchange-rate.sql',
  '20261108-exchange-rate-history.sql',
  '20261108-unified-wallets.sql',
  '20261109-bot-pending-events.sql',
  '20261124-bot-daily-statistics.sql',
  '20261124-inventory-revert-repair.sql',
  '20261124-manual-egp-income-lots.sql',
  '20261127-investment-full-sale.sql',
  '20261127-pin-import-line-order.sql',
  '20261128-bot-links-statistics.sql',
  '20261128-oneoff-order-lines.sql',
];

async function setupBase(app: LocalDb, egpOpening: string) {
  await script(app, resolve(__dirname, '../../../docs/DATABASE_SCHEMA.sql'));
  for (const migration of MIGRATIONS) await script(app, resolve(__dirname, '../sql', migration));
  await app.exec(
    `INSERT INTO dbo.users(id,singleton_key,password_hash,created_at,password_changed_at) VALUES(@id,N'owner',N'test',SYSUTCDATETIME(),SYSUTCDATETIME());
     UPDATE dbo.bookkeeping_state SET initialized_at=SYSUTCDATETIME(),cutover_at='2026-01-01';
     UPDATE dbo.exchange_settings SET egp_per_usd=50 WHERE singleton_key=N'singleton';
     UPDATE dbo.wallets SET balance=@egp WHERE asset=N'EGP';
     INSERT INTO dbo.wallet_entries(id,operation_id,effect_key,asset,units,kind,income_eligible,created_at)
       VALUES(NEWID(),N'test-opening',N'egp',N'EGP',@egp,N'Opening',1,'2026-01-01');
     INSERT INTO dbo.categories(id,seed_key,name_ar,name_en,type,color,icon)
       SELECT NEWID(),N'test-cat',N'Test',N'Test',N'expense',N'#000000',N'test'
       WHERE NOT EXISTS (SELECT 1 FROM dbo.categories)`,
    { id: actor.userId, egp: egpOpening },
  );
}

async function categoryId(app: LocalDb): Promise<string> {
  const row = await app.one<{ id: string }>(`SELECT TOP 1 id FROM dbo.categories ORDER BY id`);
  assert.ok(row);
  return row.id;
}

test(
  'defect 1: direct_stocks funding succeeds with and without quantity; clouds control',
  { skip: gated, timeout: 420000 },
  async () => {
    await withDisposableLocalDb(async (app) => {
      await setupBase(app, '100000');
      const now = new Date();
      const service = new InvestmentsService(app.asDatabase(), () => now);
      const startAt = new Date(now.getTime() - 3600000).toISOString();

      const withQty = await service.create(
        {
          kind: 'direct_stocks',
          name: 'Stocks with quantity',
          amount: '1000',
          quantity: '10',
          startAt,
          operationId: randomUUID(),
        },
        actor,
      );
      const fundedNoQty = await service.fund(
        withQty.id,
        { kind: 'direct_stocks', amount: '500', operationId: randomUUID() },
        actor,
      );
      assert.equal(fundedNoQty.balance, '1500.0000');
      assert.equal(fundedNoQty.quantity, '10.0000', 'absent quantity leaves the stored value untouched');
      const fundedQty = await service.fund(
        withQty.id,
        { kind: 'direct_stocks', amount: '250', quantity: '5', operationId: randomUUID() },
        actor,
      );
      assert.equal(fundedQty.balance, '1750.0000');
      assert.equal(fundedQty.quantity, '15.0000', 'provided quantity only ever increases the stored value');

      const noQty = await service.create(
        {
          kind: 'direct_stocks',
          name: 'Stocks without quantity',
          amount: '1000',
          startAt,
          operationId: randomUUID(),
        },
        actor,
      );
      assert.equal(noQty.quantity, null);
      const fundedNull = await service.fund(
        noQty.id,
        { kind: 'direct_stocks', amount: '500', operationId: randomUUID() },
        actor,
      );
      assert.equal(fundedNull.quantity, null, 'funding a NULL-quantity position must not invent a quantity');
      const fundedFromNull = await service.fund(
        noQty.id,
        { kind: 'direct_stocks', amount: '100', quantity: '2', operationId: randomUUID() },
        actor,
      );
      assert.equal(fundedFromNull.quantity, '2.0000');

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
      const cloud = await service.create(
        { kind: 'clouds', name: 'Cloud control', amount: '1000', schedule, startAt, operationId: randomUUID() },
        actor,
      );
      const fundedCloud = await service.fund(
        cloud.id,
        { kind: 'clouds', amount: '500', operationId: randomUUID() },
        actor,
      );
      assert.equal(fundedCloud.balance, '1500.0000');
    });
  },
);

test(
  'defect 2: setting a gold price succeeds while an active digital position exists',
  { skip: gated, timeout: 420000 },
  async () => {
    await withDisposableLocalDb(async (app) => {
      await setupBase(app, '100000');
      const now = new Date();
      const service = new InvestmentsService(app.asDatabase(), () => now);
      const startAt = new Date(now.getTime() - 3600000).toISOString();

      // No position yet: succeeds (this was never broken).
      const first = await service.setGoldPrice({ karat: 21, pricePerGram: '3000' }, actor);
      const gold = await service.create(
        {
          kind: 'gold_funds',
          name: 'Digital gold',
          typeMode: 'digital',
          karat: 21,
          weightGrams: '10',
          expectedPriceId: first.id,
          startAt,
          operationId: randomUUID(),
        },
        actor,
      );
      assert.equal(gold.balance, '30000.0000');

      // Active digital position for karat 21: pre-fix this 500'd because the
      // repricing event operation_id was 84 chars into an nvarchar(64).
      await service.setGoldPrice({ karat: 21, pricePerGram: '3300' }, actor);
      const row = await app.one<{ balance: string }>(
        `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.investments WHERE id=@id`,
        { id: gold.id },
      );
      assert.equal(row?.balance, '33000.0000');
      const events = await app.query<{ op: string }>(
        `SELECT operation_id AS op FROM dbo.investment_events WHERE investment_id=@id AND kind=N'PriceUpdated'`,
        { id: gold.id },
      );
      assert.equal(events.length, 1);
      assert.ok(events[0]!.op.length <= 64, 'event operation_id must fit nvarchar(64)');

      // Karat without a position still works.
      await service.setGoldPrice({ karat: 24, pricePerGram: '4000' }, actor);
    });
  },
);

test(
  'defect 3: EGP expenses and EGP debt flows write wallet_entries rows; the 1,077 gap closes',
  { skip: gated, timeout: 420000 },
  async () => {
    await withDisposableLocalDb(async (app) => {
      await setupBase(app, '100000');
      const finance = new FinanceService(app.asDatabase(), new WalletService(app.asDatabase()));
      const cat = await categoryId(app);
      const egpEntries = () =>
        app.query<{ kind: string; units: string; transactionId: string | null }>(
          `SELECT kind, CONVERT(varchar(40), units) AS units, transaction_id AS transactionId
           FROM dbo.wallet_entries WHERE asset=N'EGP' ORDER BY created_at, kind`,
        );
      const egpBalance = async () =>
        (await app.one<{ balance: string }>(
          `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset=N'EGP'`,
        ))!.balance;
      const egpEntriesSum = async () =>
        (await app.one<{ total: string }>(
          `SELECT CONVERT(varchar(40), COALESCE(SUM(units),0)) AS total FROM dbo.wallet_entries WHERE asset=N'EGP'`,
        ))!.total;

      // Khaled's repro: 77 EGP manual expense + 1,000 EGP debt payment.
      const expense = await finance.createTransaction({
        type: 'expense',
        amount: '77',
        currency: 'EGP',
        categoryId: cat,
        date: '2026-06-01',
        operationId: randomUUID(),
      });
      const debt = await finance.createDebt(
        {
          direction: 'Borrowed',
          personName: 'Test Person',
          principal: '5000',
          currency: 'EGP',
          date: '2026-06-01',
          operationId: randomUUID(),
        },
        actor,
      );
      await finance.addDebtPayment(
        debt.id,
        { amount: '1000', date: '2026-06-02', operationId: randomUUID() },
        actor,
      );

      const entries = await egpEntries();
      const expenseRows = entries.filter((e) => e.transactionId === expense!.id);
      assert.deepEqual(
        expenseRows.map((e) => [e.kind, e.units]),
        [['ManualExpense', '-77.0000']],
        'manual EGP expense writes exactly one -77 ManualExpense row',
      );
      const paymentRows = entries.filter((e) => e.kind === 'ManualDebtPayment');
      assert.deepEqual(
        paymentRows.map((e) => e.units),
        ['-1000.0000'],
        'EGP debt payment writes a -1,000 ManualDebtPayment row',
      );
      const principalRows = entries.filter((e) => e.kind === 'ManualDebtPrincipal');
      assert.deepEqual(
        principalRows.map((e) => e.units),
        ['5000.0000'],
        'EGP borrowed principal writes a +5,000 ManualDebtPrincipal row',
      );
      assert.equal(await egpBalance(), '103923.0000');
      assert.equal(
        await egpEntriesSum(),
        await egpBalance(),
        'wallets.EGP reconciles with SUM(wallet_entries) — no 1,077 gap',
      );

      // Income control: still exactly one (lot) row, never double-posted.
      const income = await finance.createTransaction({
        type: 'income',
        amount: '200',
        currency: 'EGP',
        categoryId: cat,
        date: '2026-06-03',
        operationId: randomUUID(),
      });
      const incomeRows = (await egpEntries()).filter((e) => e.transactionId === income!.id);
      assert.equal(incomeRows.length, 1);
      assert.equal(incomeRows[0]!.kind, 'ManualIncome');
      assert.equal(await egpEntriesSum(), await egpBalance());

      // Edit + void keep the ledger in step with the balance.
      await finance.updateTransaction(expense!.id, { amount: '100', operationId: randomUUID() });
      assert.equal(await egpEntriesSum(), await egpBalance());
      await finance.voidTransaction(expense!.id, randomUUID());
      assert.equal(await egpEntriesSum(), await egpBalance());
      assert.equal(await egpBalance(), '104200.0000');
    });
  },
);

test(
  'defect 4: capital debts convert EGP (and CNY) into lentUsd/borrowedUsd; both views reconcile',
  { skip: gated, timeout: 420000 },
  async () => {
    await withDisposableLocalDb(async (app) => {
      await setupBase(app, '0');
      await app.exec(
        `INSERT INTO dbo.debts(id,direction,currency,person_name,principal,date,status) VALUES
           (NEWID(), N'Lent',     N'USD', N'Usd Lent',     100,  '2026-06-01', N'Open'),
           (NEWID(), N'Borrowed', N'USD', N'Usd Borrowed', 40,   '2026-06-01', N'Open'),
           (NEWID(), N'Lent',     N'EGP', N'Egp Lent',     750,  '2026-06-01', N'Open'),
           (NEWID(), N'Borrowed', N'EGP', N'Egp Borrowed', 5000, '2026-06-01', N'Open')`,
      );
      const reports = new ReportsService(app.asDatabase());
      const summary = await reports.capitalSummary();

      // USD view at rate 50: 750 EGP lent = +15 USD; 5,000 EGP borrowed = +100 USD.
      assert.equal(summary.debts.lentUsd, '115.0000');
      assert.equal(summary.debts.borrowedUsd, '140.0000');
      assert.equal(summary.debts.netUsd, '-25.0000');
      assert.equal(
        Number(summary.debts.lentUsd) - Number(summary.debts.borrowedUsd),
        Number(summary.debts.netUsd),
        'lentUsd - borrowedUsd = netUsd',
      );

      // EGP view composition (the web page multiplies the USD fields by
      // egpPerUsd): EGP debts must come back as their native amounts, and
      // nothing else in the view may move.
      const egpPerUsd = 50;
      assert.equal(Number(summary.debts.lentUsd) * egpPerUsd, 100 * egpPerUsd + 750);
      assert.equal(Number(summary.debts.borrowedUsd) * egpPerUsd, 40 * egpPerUsd + 5000);
      assert.equal(Number(summary.debts.netUsd) * egpPerUsd, -1250);
    });
  },
);

test(
  'defect 6: paying the upcoming monthly bill early chains the following occurrence',
  { skip: gated, timeout: 420000 },
  async () => {
    await withDisposableLocalDb(async (app) => {
      await setupBase(app, '0');
      // Relative dates: generateBills anchors on the real today.
      const now = new Date();
      const firstOf = (offsetMonths: number) => {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offsetMonths, 1));
        return d.toISOString().slice(0, 10);
      };
      const m0 = firstOf(0);
      const m1 = firstOf(1);
      const m2 = firstOf(2);
      const m3 = firstOf(3);
      const cat = await categoryId(app);
      const ruleId = randomUUID();
      const occId = randomUUID();
      await app.exec(
        `INSERT INTO dbo.bill_rules(id,name,amount,currency,category_id,frequency,interval,start_date,anchor_date,active)
           VALUES(@ruleId, N'Monthly test', 300, N'USD', @cat, N'monthly', 1, @m1, @m0, 1);
         INSERT INTO dbo.bill_occurrences(id,rule_id,due_date,amount,currency,status)
           VALUES(NEWID(), @ruleId, @m0, 300, N'USD', N'Paid');
         INSERT INTO dbo.bill_occurrences(id,rule_id,due_date,amount,currency,status)
           VALUES(@occId, @ruleId, @m1, 300, N'USD', N'Pending')`,
        { ruleId, occId, cat, m0, m1 },
      );
      const finance = new FinanceService(app.asDatabase(), new WalletService(app.asDatabase()));
      const occurrences = () =>
        app.query<{ dueDate: string; status: string }>(
          `SELECT CONVERT(varchar(10), due_date, 23) AS dueDate, status FROM dbo.bill_occurrences
           WHERE rule_id=@ruleId ORDER BY due_date`,
          { ruleId },
        );

      // Pay next month's occurrence today (early), like Khaled paying the
      // 2026-12-01 bill on 2026-11-29.
      await finance.payOccurrence(occId, '300', now.toISOString().slice(0, 10), randomUUID());
      let rows = await occurrences();
      assert.deepEqual(
        rows.map((r) => [r.dueDate, r.status]),
        [
          [m0, 'Paid'],
          [m1, 'Paid'],
          [m2, 'Pending'],
        ],
        'the following month appears as the single upcoming Pending occurrence',
      );

      // Pay that one early too: the chain advances one more month.
      const second = await app.one<{ id: string }>(
        `SELECT id FROM dbo.bill_occurrences WHERE rule_id=@ruleId AND status=N'Pending'`,
        { ruleId },
      );
      await finance.payOccurrence(second!.id, '300', now.toISOString().slice(0, 10), randomUUID());
      rows = await occurrences();
      assert.deepEqual(
        rows.map((r) => [r.dueDate, r.status]),
        [
          [m0, 'Paid'],
          [m1, 'Paid'],
          [m2, 'Paid'],
          [m3, 'Pending'],
        ],
      );

      // An unpaid upcoming occurrence spawns nothing extra on re-read.
      await finance.listBills();
      rows = await occurrences();
      assert.equal(rows.filter((r) => r.status === 'Pending').length, 1);
      assert.equal(rows.length, 4);
    });
  },
);
