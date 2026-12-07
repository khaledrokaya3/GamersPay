import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { FinanceService } from '../src/modules/finance/finance.service';
import { InvestmentsService } from '../src/modules/investments/investments.service';
import { WalletService } from '../src/modules/wallets/wallet.service';
import type { InvestmentSchedule } from '../src/shared/investments';
import { withDisposableLocalDb, type LocalDb } from './helpers/localdb';
import type { Sql } from '../src/db/database';

// PR #10 follow-up regressions (fixes A and B). Both defects only exist
// against real SQL Server behaviour — a duplicate clustered-PK insert
// (A) and a NOT NULL column omitted from an INSERT (B) — so, per the
// PR #10 lesson, these run the real service flows against
// DATABASE_SCHEMA.sql and stay gated behind the same LocalDB opt-in as
// the other suites. Mocked-DB tests are not the gate for this round.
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

async function egpBalance(app: LocalDb): Promise<string> {
  return (await app.one<{ balance: string }>(
    `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset=N'EGP'`,
  ))!.balance;
}

async function egpEntriesSum(app: LocalDb): Promise<string> {
  return (await app.one<{ total: string }>(
    `SELECT CONVERT(varchar(40), COALESCE(SUM(units),0)) AS total FROM dbo.wallet_entries WHERE asset=N'EGP'`,
  ))!.total;
}

async function openingLotId(app: LocalDb): Promise<string> {
  const row = await app.one<{ id: string }>(
    `SELECT id FROM dbo.wallet_entries WHERE kind=N'Opening' AND asset=N'EGP'`,
  );
  assert.ok(row);
  return row.id;
}

async function reservationRows(
  app: LocalDb,
  investmentId: string,
  receiptEntryId: string,
): Promise<{ reserved: string }[]> {
  return app.query<{ reserved: string }>(
    `SELECT CONVERT(varchar(40), reserved_egp) AS reserved FROM dbo.investment_egp_reservations
     WHERE investment_id=@investmentId AND receipt_entry_id=@receiptEntryId`,
    { investmentId, receiptEntryId },
  );
}

const cloudsSchedule: InvestmentSchedule = {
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

test(
  'fix A1: funding the same direct_stocks position twice against the same lot succeeds (upsert)',
  { skip: gated, timeout: 420000 },
  async () => {
    await withDisposableLocalDb(async (app) => {
      await setupBase(app, '100000');
      const now = new Date();
      const service = new InvestmentsService(app.asDatabase(), () => now);
      const startAt = new Date(now.getTime() - 3600000).toISOString();
      const lotId = await openingLotId(app);

      // Khaled's repro: first fund works, every second fund 500'd pre-fix
      // because the reservation INSERT hit PK (investment_id, receipt_entry_id).
      const created = await service.create(
        {
          kind: 'direct_stocks',
          name: 'QA Stocks',
          amount: '1000',
          quantity: '10',
          startAt,
          operationId: randomUUID(),
        },
        actor,
      );
      assert.equal((await reservationRows(app, created.id, lotId)).length, 1);
      assert.equal((await reservationRows(app, created.id, lotId))[0]!.reserved, '1000.0000');
      assert.equal(await egpBalance(app), '99000.0000');

      const funded1 = await service.fund(
        created.id,
        { kind: 'direct_stocks', amount: '500', operationId: randomUUID() },
        actor,
      );
      assert.equal(funded1.balance, '1500.0000');
      const rows1 = await reservationRows(app, created.id, lotId);
      assert.equal(rows1.length, 1, 'second fund must reuse the existing reservation row');
      assert.equal(rows1[0]!.reserved, '1500.0000');
      assert.equal(await egpBalance(app), '98500.0000');

      const funded2 = await service.fund(
        created.id,
        { kind: 'direct_stocks', amount: '250', operationId: randomUUID() },
        actor,
      );
      assert.equal(funded2.balance, '1750.0000');
      const rows2 = await reservationRows(app, created.id, lotId);
      assert.equal(rows2.length, 1);
      assert.equal(rows2[0]!.reserved, '1750.0000', 'reserved_egp equals the sum of all funds');
      assert.equal(await egpBalance(app), '98250.0000');
      assert.equal(await egpEntriesSum(app), await egpBalance(app), 'wallet and ledger stay exact');
    });
  },
);

test(
  'fix A2: fund, partial withdraw, fund again against the same lot succeeds with exact figures',
  { skip: gated, timeout: 420000 },
  async () => {
    await withDisposableLocalDb(async (app) => {
      await setupBase(app, '100000');
      const now = new Date();
      const service = new InvestmentsService(app.asDatabase(), () => now);
      const startAt = new Date(now.getTime() - 3600000).toISOString();
      const lotId = await openingLotId(app);

      const created = await service.create(
        {
          kind: 'clouds',
          name: 'QA Cloud',
          amount: '1000',
          schedule: cloudsSchedule,
          startAt,
          operationId: randomUUID(),
        },
        actor,
      );
      const funded = await service.fund(
        created.id,
        { kind: 'clouds', amount: '500', operationId: randomUUID() },
        actor,
      );
      assert.equal(funded.balance, '1500.0000');
      assert.equal((await reservationRows(app, created.id, lotId))[0]!.reserved, '1500.0000');
      assert.equal(await egpBalance(app), '98500.0000');

      // Partial withdraw of pure principal releases part of the reservation;
      // the row stays (at 1,200), so the next fund must upsert it.
      const withdrawn = await service.sell(
        created.id,
        {
          kind: 'clouds',
          isFull: false,
          withdrawAmount: '300',
          expectedVersion: funded.version,
          operationId: randomUUID(),
        },
        actor,
      );
      assert.equal(withdrawn.balance, '1200.0000');
      const afterWithdraw = await reservationRows(app, created.id, lotId);
      assert.equal(afterWithdraw.length, 1);
      assert.equal(afterWithdraw[0]!.reserved, '1200.0000');
      assert.equal(await egpBalance(app), '98800.0000');

      const refunded = await service.fund(
        created.id,
        { kind: 'clouds', amount: '200', operationId: randomUUID() },
        actor,
      );
      assert.equal(refunded.balance, '1400.0000');
      const afterRefund = await reservationRows(app, created.id, lotId);
      assert.equal(afterRefund.length, 1, 'fund after partial withdraw reuses the released row');
      assert.equal(afterRefund[0]!.reserved, '1400.0000');
      assert.equal(await egpBalance(app), '98600.0000');
      assert.equal(await egpEntriesSum(app), await egpBalance(app));
    });
  },
);

test(
  'fix A3: double-funding an equity_funds position succeeds (shared fundInvestment helper)',
  { skip: gated, timeout: 420000 },
  async () => {
    await withDisposableLocalDb(async (app) => {
      await setupBase(app, '100000');
      const now = new Date();
      const service = new InvestmentsService(app.asDatabase(), () => now);
      const startAt = new Date(now.getTime() - 3600000).toISOString();
      const lotId = await openingLotId(app);

      // Khaled's QA Equity repro: first fund 200 OK, second fund 500 pre-fix.
      const created = await service.create(
        {
          kind: 'equity_funds',
          name: 'QA Equity',
          fundKind: 'index',
          unitsCount: '10',
          unitPrice: '100',
          startAt,
          operationId: randomUUID(),
        },
        actor,
      );
      assert.equal(created.balance, '1000.0000');

      const funded1 = await service.fund(
        created.id,
        { kind: 'equity_funds', unitsCount: '5', unitPrice: '100', operationId: randomUUID() },
        actor,
      );
      assert.equal(funded1.balance, '1500.0000');
      const funded2 = await service.fund(
        created.id,
        { kind: 'equity_funds', unitsCount: '2', unitPrice: '100', operationId: randomUUID() },
        actor,
      );
      assert.equal(funded2.balance, '1700.0000');
      const rows = await reservationRows(app, created.id, lotId);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.reserved, '1700.0000');
      assert.equal(await egpBalance(app), '98300.0000');
      assert.equal(await egpEntriesSum(app), await egpBalance(app));
    });
  },
);

test(
  'fix B: every recordSimpleEgpWalletEntry flow writes its EGP ledger row (created_at regression)',
  { skip: gated, timeout: 420000 },
  async () => {
    await withDisposableLocalDb(async (app) => {
      await setupBase(app, '100000');
      const finance = new FinanceService(app.asDatabase(), new WalletService(app.asDatabase()));
      const cat = await categoryId(app);
      const entriesByKind = (kind: string) =>
        app.query<{ units: string; effectKey: string; createdDate: string }>(
          `SELECT CONVERT(varchar(40), units) AS units, effect_key AS effectKey,
                  CONVERT(varchar(10), created_at, 23) AS createdDate
           FROM dbo.wallet_entries WHERE asset=N'EGP' AND kind=@kind ORDER BY created_at, effect_key`,
          { kind },
        );
      // B7 is asserted after every step: ledger movement == wallet movement.
      const expectReconciled = async (expectedBalance: string) => {
        assert.equal(await egpBalance(app), expectedBalance);
        assert.equal(
          await egpEntriesSum(app),
          expectedBalance,
          'SUM(wallet_entries EGP) must equal wallets.EGP — zero new gap',
        );
      };

      // B1 — manual EGP expense 77 (pre-fix: 500, created_at omitted).
      const expense = await finance.createTransaction({
        type: 'expense',
        amount: '77',
        currency: 'EGP',
        categoryId: cat,
        date: '2026-06-01',
        operationId: randomUUID(),
      });
      assert.ok(expense);
      const expenseRows = await entriesByKind('ManualExpense');
      assert.deepEqual(
        expenseRows.map((r) => [r.units, r.createdDate]),
        [['-77.0000', '2026-06-01']],
        'expense writes one -77 row stamped with the transaction entry date',
      );
      await expectReconciled('99923.0000');

      // B2 — EGP debt create, Lent 1,000 and Borrowed 2,000.
      const lent = await finance.createDebt(
        {
          direction: 'Lent',
          personName: 'Lent Person',
          principal: '1000',
          currency: 'EGP',
          date: '2026-06-01',
          operationId: randomUUID(),
        },
        actor,
      );
      await expectReconciled('98923.0000');
      const borrowed = await finance.createDebt(
        {
          direction: 'Borrowed',
          personName: 'Borrowed Person',
          principal: '2000',
          currency: 'EGP',
          date: '2026-06-01',
          operationId: randomUUID(),
        },
        actor,
      );
      await expectReconciled('100923.0000');
      const principalRows = await entriesByKind('ManualDebtPrincipal');
      assert.deepEqual(
        principalRows.map((r) => r.units).sort(),
        ['-1000.0000', '2000.0000'],
        'Lent principal is -1,000 (cash out), Borrowed principal is +2,000 (cash in)',
      );

      // B3 — EGP debt payment 500 on the borrowed debt (cash out).
      await finance.addDebtPayment(
        borrowed.id,
        { amount: '500', date: '2026-06-02', operationId: randomUUID() },
        actor,
      );
      const paymentRows = await entriesByKind('ManualDebtPayment');
      assert.deepEqual(
        paymentRows.map((r) => [r.units, r.createdDate]),
        [['-500.0000', '2026-06-02']],
      );
      await expectReconciled('100423.0000');

      // B4 — EGP bill pay 450.
      const today = new Date().toISOString().slice(0, 10);
      const ruleId = randomUUID();
      const occId = randomUUID();
      await app.exec(
        `INSERT INTO dbo.bill_rules(id,name,amount,currency,category_id,frequency,interval,start_date,anchor_date,active)
           VALUES(@ruleId, N'EGP bill', 450, N'EGP', @cat, N'monthly', 1, @today, @today, 1);
         INSERT INTO dbo.bill_occurrences(id,rule_id,due_date,amount,currency,status)
           VALUES(@occId, @ruleId, @today, 450, N'EGP', N'Pending')`,
        { ruleId, occId, cat, today },
      );
      await finance.payOccurrence(occId, '450', today, randomUUID());
      const billRows = await entriesByKind('BillPayment');
      assert.deepEqual(
        billRows.map((r) => [r.units, r.createdDate]),
        [['-450.0000', today]],
        'bill payment writes one -450 row stamped with the payment date',
      );
      await expectReconciled('99973.0000');

      // B5 — principal edit on the payment-free Lent debt: 1,000 -> 1,400
      // (net cash delta -400, one edit row).
      await finance.updateDebt(lent.id, { principal: '1400', operationId: randomUUID() });
      const editRows = (await entriesByKind('ManualDebtPrincipal')).filter(
        (r) => r.effectKey === `debt-principal-edit-${lent.id}`,
      );
      assert.deepEqual(
        editRows.map((r) => r.units),
        ['-400.0000'],
      );
      await expectReconciled('99573.0000');

      // B5b — direction edit on a fresh payment-free debt: Borrowed 600 ->
      // Lent 600 (net cash delta -1,200, one edit row).
      const flip = await finance.createDebt(
        {
          direction: 'Borrowed',
          personName: 'Flip Person',
          principal: '600',
          currency: 'EGP',
          date: '2026-06-01',
          operationId: randomUUID(),
        },
        actor,
      );
      await expectReconciled('100173.0000');
      await finance.updateDebt(flip.id, { direction: 'Lent', operationId: randomUUID() });
      const flipRows = (await entriesByKind('ManualDebtPrincipal')).filter(
        (r) => r.effectKey === `debt-principal-edit-${flip.id}`,
      );
      assert.deepEqual(
        flipRows.map((r) => r.units),
        ['-1200.0000'],
      );
      await expectReconciled('98973.0000');

      // B6 — cancel/archive the edited Lent debt: its principal transaction
      // (now 1,400 out) reverses in full via the helper.
      await finance.archiveDebt(lent.id);
      const cancelRows = (await entriesByKind('ManualDebtPrincipal')).filter((r) =>
        r.effectKey.startsWith('debt-cancel-'),
      );
      assert.deepEqual(
        cancelRows.map((r) => r.units),
        ['1400.0000'],
      );
      // B7 — final reconciliation over every exercised flow.
      await expectReconciled('100373.0000');
    });
  },
);
