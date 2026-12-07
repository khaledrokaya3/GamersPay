import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { Database, Sql, SqlValue } from '../src/db/database.js';
import { FinanceService } from '../src/modules/finance/finance.service.js';
import { ensureCashCategory } from '../src/modules/finance/financial-postings.js';
import type { WalletService } from '../src/modules/wallets/wallet.service.js';
import { registerFinanceRoutes } from '../src/routes/finance.js';
import type { AppContext } from '../src/context.js';

type Row = Record<string, SqlValue>;
const now = new Date(Date.now() - 1000).toISOString();
const actor = { userId: 'owner', ipAddress: null };

test('new generated cash categories store readable English and Arabic names', async () => {
  const writes: Row[] = [];
  const tx = {
    one: async () => null,
    exec: async (_sql: string, values: Row) => {
      writes.push(values);
      return 1;
    },
  } as unknown as Sql;
  await ensureCashCategory(tx, 'expense.exchange', 'expense');
  assert.equal(writes[0]?.nameEn, 'EGP converted');
  assert.equal(writes[0]?.nameAr, 'جنيه محوّل');
});

/** Models only service boundaries used here; SQL concurrency remains an integration check. */
function fixture(state = { initializedAt: new Date(0) as Date | null, cutoverAt: new Date(0) }) {
  const operations = new Map<string, Row>();
  const transactions: Row[] = [];
  const debts: Row[] = [];
  const payments: Row[] = [];
  const bills: Row[] = [];
  const walletEntries: Row[] = [];
  const writes: { sql: string; values: Row }[] = [];
  const db: Sql & { transaction<T>(run: (tx: Sql) => Promise<T>): Promise<T> } = {
    async one<T>(sql: string, values: Row = {}) {
      let result: Row | undefined;
      if (sql.includes('financial_operations')) result = operations.get(String(values.operationId));
      else if (sql.includes('bookkeeping_state')) result = state;
      else if (sql.includes('FROM dbo.wallet_entries e'))
        result = walletEntries.find(
          (entry) =>
            entry.transactionId === values.transactionId &&
            entry.kind === 'ManualIncome' &&
            !walletEntries.some((candidate) => candidate.reversalOf === entry.id),
        );
      else if (sql.includes('investment_egp_reservations'))
        result = {
          reservedEgp:
            walletEntries.find((entry) => entry.id === values.receiptId)?.reservedEgp ?? '0',
        };
      else if (sql.includes('COUNT(*)') && sql.includes('debt_payments'))
        result = { count: payments.filter((row) => row.debtId === values.id).length };
      else if (sql.includes('FROM transactions')) {
        result = transactions.find((row) => row.id === values.id || row.billId === values.id);
        if (result && sql.includes('debtLinked'))
          result = { ...result, debtLinked: result.sourceId != null };
      } else if (sql.includes('FROM debts')) result = debts.find((row) => row.id === values.id);
      else if (sql.includes('FROM bill_occurrences'))
        result = bills.find((row) => row.id === values.id);
      else if (sql.includes('FROM categories'))
        result = { id: 'category', archivedAt: null, type: values.type ?? 'expense' };
      return (result ?? null) as T | null;
    },
    async query<T>(sql: string, values: Row = {}) {
      if (sql.includes('FROM transactions'))
        return transactions.filter((row) => !values.id || row.id === values.id) as T[];
      if (sql.includes('FROM debt_payments'))
        return payments.filter((row) => Object.values(values).includes(row.debtId)) as T[];
      return [];
    },
    async exec(sql, values = {}) {
      writes.push({ sql, values });
      if (sql.includes('INSERT INTO dbo.financial_operations'))
        operations.set(String(values.operationId), {
          id: values.operationId!,
          kind: values.kind!,
          requestHash: values.requestHash!,
          resultJson: values.resultJson!,
        });
      else if (/INSERT INTO (dbo\.)?transactions/.test(sql))
        transactions.push({
          ...values,
          currency: values.currency ?? 'USD',
          sourceKind:
            values.sourceKind ?? (sql.includes("N'BillOccurrence'") ? 'BillOccurrence' : 'Manual'),
          date: values.date!,
          voidedAt: null,
          editable: true,
        });
      else if (sql.includes('INSERT INTO dbo.wallet_entries'))
        walletEntries.push({
          ...values,
          allocatedEgp: '0',
          reservedEgp: '0',
        });
      else if (sql.includes('UPDATE dbo.wallet_entries')) {
        const entry = walletEntries.find((row) => row.id === values.id);
        if (entry) {
          entry.units = values.units!;
          if (values.incomeEligible !== undefined) entry.incomeEligible = values.incomeEligible;
        }
      } else if (sql.includes('INSERT INTO debts'))
        debts.push({ ...values, status: 'Open', orderId: null, archivedAt: null });
      else if (sql.includes('INSERT INTO debt_payments')) payments.push({ ...values });
      else if (sql.includes('UPDATE debts SET status')) {
        const debt = debts.find((row) => row.id === values.id);
        if (debt) debt.status = values.status!;
      } else if (sql.includes('UPDATE transactions SET voided_at')) {
        const row = transactions.find((item) => item.id === values.id);
        if (row) row.voidedAt = new Date();
      } else if (sql.includes("UPDATE bill_occurrences SET status = N'Paid'")) {
        const row = bills.find((item) => item.id === values.id);
        if (row) row.status = 'Paid';
      }
      return 1;
    },
    async transaction<T>(run: (tx: Sql) => Promise<T>) {
      return run(db);
    },
  };
  return {
    service: new FinanceService(db as Database, {} as WalletService),
    transactions,
    debts,
    payments,
    bills,
    walletEntries,
    writes,
  };
}

test('manual transaction retries return the same id and create one cash entry', async () => {
  const { service, transactions } = fixture();
  const input = {
    type: 'expense' as const,
    amount: '10.00',
    date: now,
    categoryId: 'category',
    operationId: 'manual-create',
  };
  const first = await service.createTransaction(input, actor);
  const second = await service.createTransaction(input, actor);
  assert.ok(first && second);
  assert.equal(first?.id, second?.id);
  assert.equal(transactions.length, 1);
  await assert.rejects(service.createTransaction({ ...input, amount: '11.00' }, actor), {
    errorCode: 'IDEMPOTENCY_CONFLICT',
  });
});

test('editing a legacy manual entry cannot move it across the reporting cutover', async () => {
  const cutoverAt = new Date(Date.now() - 5000);
  const { service, transactions, writes } = fixture({ initializedAt: cutoverAt, cutoverAt });
  transactions.push({
    id: 'legacy',
    type: 'expense',
    amount: '10',
    date: new Date(cutoverAt.getTime() - 1000),
    categoryId: 'category',
    note: null,
    voidedAt: null,
    sourceKind: 'Manual',
    sourceId: null,
    accountingVersion: 1,
  });
  await assert.rejects(
    service.updateTransaction('legacy', {
      date: new Date().toISOString(),
      operationId: 'legacy-move',
    }),
    { errorCode: 'VALIDATION_ERROR' },
  );
  assert.equal(
    writes.some((write) => write.sql.includes('UPDATE transactions SET type')),
    false,
  );
});

for (const currency of ['CNY', 'EGP', 'USD'] as const) {
  test(`manual ${currency} principal and repayment remain in original currency without wallet changes`, async () => {
    const { service, transactions, payments } = fixture();
    const input = {
      direction: 'Lent' as const,
      personName: 'A',
      principal: '12',
      currency,
      date: now,
      operationId: `create-${currency}`,
    };
    const debt = await service.createDebt(input, actor);
    const replay = await service.createDebt(input, actor);
    assert.equal(debt.id, replay.id);
    assert.equal(transactions.length, 1);
    assert.equal(transactions[0]?.currency, currency);
    const principal = transactions[0];
    assert.equal(principal?.sourceKind, 'ManualDebtPrincipal');
    assert.equal(principal?.profitEligible, false);
    const payment = { amount: '12', date: now, operationId: `pay-${currency}` };
    const settled = await service.addDebtPayment(debt.id, payment, actor);
    assert.equal(settled.remaining, '0.0000');
    await service.addDebtPayment(debt.id, payment, actor);
    assert.equal(payments.length, 1);
    assert.equal(transactions.length, 2);
    assert.equal(transactions[1]?.currency, currency);
    assert.equal(transactions[1]?.sourceKind, 'ManualDebtPayment');
  });
}

test('archiving a manual debt cancels the debt and voids both principal and payment transactions (GAP 13)', async () => {
  const { service, writes } = fixture();
  const debt = await service.createDebt(
    {
      direction: 'Lent',
      personName: 'Bob',
      principal: '100',
      currency: 'USD',
      date: now,
      operationId: 'create-debt-archive-test',
    },
    actor,
  );
  await service.archiveDebt(debt.id);
  const cancelWrite = writes.find((w) => w.sql.includes("UPDATE debts SET status = N'Cancelled'"));
  assert.ok(cancelWrite, 'debts table updated to Cancelled and archived');
  const voidPrincipalWrite = writes.find((w) =>
    w.sql.includes("source_kind = N'ManualDebtPrincipal'"),
  );
  assert.ok(voidPrincipalWrite, 'principal transaction voided');
  const voidPaymentWrite = writes.find((w) => w.sql.includes("source_kind = N'ManualDebtPayment'"));
  assert.ok(voidPaymentWrite, 'payment transactions voided');
});

test('a generated debt journal cannot be edited or voided independently', async () => {
  const { service, transactions } = fixture();
  transactions.push({ id: 'generated', sourceKind: 'ManualDebtPrincipal', voidedAt: null });
  await assert.rejects(service.updateTransaction('generated', { note: 'change' }), {
    errorCode: 'GENERATED_TRANSACTION_IMMUTABLE',
  });
  await assert.rejects(service.voidTransaction('generated'), {
    errorCode: 'GENERATED_TRANSACTION_IMMUTABLE',
  });
});

test('currency is immutable even before a manual debt has payments', async () => {
  const { service } = fixture();
  const debt = await service.createDebt(
    {
      direction: 'Lent',
      personName: 'A',
      principal: '12',
      currency: 'CNY',
      date: now,
      operationId: 'create',
    },
    actor,
  );
  await assert.rejects(service.updateDebt(debt.id, { currency: 'USD' }), {
    errorCode: 'CURRENCY_MISMATCH',
  });
});

test('zero amounts and invalid dates are rejected before writing cash', async () => {
  const { service, transactions } = fixture();
  await assert.rejects(
    service.createTransaction(
      { type: 'income', amount: '0', date: now, categoryId: 'category' },
      actor,
    ),
    { errorCode: 'VALIDATION_ERROR' },
  );
  await assert.rejects(
    service.createTransaction(
      { type: 'income', amount: '1', date: 'invalid-date', categoryId: 'category' },
      actor,
    ),
    { errorCode: 'VALIDATION_ERROR' },
  );
  await assert.rejects(
    service.createTransaction(
      { type: 'income', amount: '1', date: '2000-02-30T00:00:00.000Z', categoryId: 'category' },
      actor,
    ),
    { errorCode: 'VALIDATION_ERROR' },
  );
  assert.equal(transactions.length, 0);
});

test('manual edits and voids preserve operation identity and reject changed retry bodies', async () => {
  const { service, writes } = fixture();
  const row = await service.createTransaction(
    { type: 'expense', amount: '10', date: now, categoryId: 'category', operationId: 'create' },
    actor,
  );
  assert.ok(row);
  const input = { amount: '11', operationId: 'edit' };
  await service.updateTransaction(row.id, input);
  await service.updateTransaction(row.id, input);
  assert.equal(
    writes.filter((write) => write.sql.includes('UPDATE transactions SET type')).length,
    1,
  );
  await assert.rejects(service.updateTransaction(row.id, { ...input, amount: '12' }), {
    errorCode: 'IDEMPOTENCY_CONFLICT',
  });
  await service.voidTransaction(row.id, 'void');
  await service.voidTransaction(row.id, 'void');
  assert.equal(
    writes.filter((write) => write.sql.includes('UPDATE transactions SET voided_at')).length,
    1,
  );
});

test('manual debt principal edits target the generated principal journal and replay only once', async () => {
  const { service, writes } = fixture();
  const debt = await service.createDebt(
    {
      direction: 'Lent',
      personName: 'A',
      principal: '12',
      currency: 'CNY',
      date: now,
      operationId: 'create',
    },
    actor,
  );
  const change = { principal: '20', direction: 'Borrowed' as const, operationId: 'edit-debt' };
  await service.updateDebt(debt.id, change);
  await service.updateDebt(debt.id, change);
  const updates = writes.filter(
    (write) => write.sql.includes('UPDATE transactions') && write.sql.includes('source_id'),
  );
  assert.equal(updates.length, 1);
  assert.equal(updates[0]?.values.amount, '20.0000');
  assert.equal(updates[0]?.values.type, 'income');
  assert.ok(updates[0]?.sql.includes('ManualDebtPrincipal'));
});

test('cancelled and settled manual debts reject fresh payments without additional cash', async () => {
  const { service, debts, transactions } = fixture();
  const debt = await service.createDebt(
    { direction: 'Lent', personName: 'A', principal: '12', date: now, operationId: 'create' },
    actor,
  );
  debts[0]!.status = 'Cancelled';
  await assert.rejects(
    service.addDebtPayment(
      debt.id,
      { amount: '1', date: now, operationId: 'pay-cancelled' },
      actor,
    ),
    { errorCode: 'VALIDATION_ERROR' },
  );
  debts[0]!.status = 'Settled';
  await assert.rejects(
    service.addDebtPayment(debt.id, { amount: '1', date: now, operationId: 'pay-settled' }, actor),
    { errorCode: 'VALIDATION_ERROR' },
  );
  assert.equal(transactions.length, 1);
});

test('legacy manual debt journals are also protected from generic transaction edits', async () => {
  const { service, transactions, debts } = fixture();
  debts.push({ id: 'debt', principal: '10' });
  transactions.push({
    id: 'legacy-journal',
    sourceId: 'debt',
    sourceKind: 'Manual',
    voidedAt: null,
  });
  await assert.rejects(service.updateTransaction('legacy-journal', { amount: '20' }), {
    errorCode: 'GENERATED_TRANSACTION_IMMUTABLE',
  });
});

test('bill payment retries produce one V2 source-linked USD expense', async () => {
  const { service, transactions, bills } = fixture();
  bills.push({ id: 'bill', status: 'Pending', categoryId: 'category', name: 'Rent' });
  const first = await service.payOccurrence('bill', '10', now, 'pay-bill');
  const second = await service.payOccurrence('bill', '10', now, 'pay-bill');
  assert.equal(first.id, second.id);
  assert.equal(transactions.length, 1);
  assert.equal(transactions[0]?.sourceKind, 'BillOccurrence');
  assert.equal(transactions[0]?.billId, 'bill');
  await assert.rejects(service.payOccurrence('bill', '11', now, 'pay-bill'), {
    errorCode: 'IDEMPOTENCY_CONFLICT',
  });
});

test('new manual cash writes require reconciled setup and cannot be backdated before cutover', async () => {
  for (const state of [
    { initializedAt: null, cutoverAt: new Date(0) },
    { initializedAt: new Date(0), cutoverAt: new Date() },
  ]) {
    const { service, transactions } = fixture(state);
    await assert.rejects(
      service.createTransaction(
        { type: 'expense', amount: '1', date: now, categoryId: 'category' },
        actor,
      ),
      { errorCode: state.initializedAt ? 'VALIDATION_ERROR' : 'BOOKKEEPING_SETUP_REQUIRED' },
    );
    assert.equal(transactions.length, 0);
  }
});

test('Finance PATCH and void routes accept and forward the operation identity', async () => {
  const app = Fastify();
  app.decorate('ctx', {
    finance: {
      updateTransaction: async (_id: string, input: object) => input,
      updateDebt: async (_id: string, input: object) => input,
      voidTransaction: async (_id: string, operationId: string) => ({ operationId }),
    },
  } as unknown as AppContext);
  await registerFinanceRoutes(app);
  try {
    const id = '00000000-0000-4000-8000-000000000001';
    for (const resource of ['transactions', 'debts']) {
      const response = await app.inject({
        method: 'PATCH',
        url: `/finance/${resource}/${id}`,
        payload: { operationId: 'patch-operation' },
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().operationId, 'patch-operation');
    }
    const response = await app.inject({
      method: 'POST',
      url: `/finance/transactions/${id}/void`,
      payload: { operationId: 'void-operation' },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().operationId, 'void-operation');
  } finally {
    await app.close();
  }
});

test('personal transaction flag marks profit_eligible as 0 and preserves is_personal in writes', async () => {
  const { service, writes } = fixture();
  await service.createTransaction(
    {
      type: 'expense',
      amount: '50',
      categoryId: 'category',
      isPersonal: true,
      operationId: 'personal-exp',
    },
    actor,
  );
  const insert = writes.find((w) => w.sql.includes('INSERT INTO transactions'));
  assert.ok(insert, 'transaction inserted');
  assert.equal(insert.values.isPersonal, 1);
  assert.equal(insert.values.profitEligible, 0);

  await service.createTransaction(
    {
      type: 'income',
      amount: '100',
      categoryId: 'category',
      isPersonal: false,
      operationId: 'work-inc',
    },
    actor,
  );
  const workInsert = writes.find((w) => w.values.operationId === 'work-inc');
  assert.ok(workInsert, 'work transaction inserted');
  assert.equal(workInsert.values.isPersonal, 0);
  assert.equal(workInsert.values.profitEligible, 1);
});

test('updating transaction date throws VALIDATION_ERROR because date is immutable', async () => {
  const { service } = fixture();
  const tx = await service.createTransaction(
    {
      type: 'expense',
      amount: '25',
      date: now,
      categoryId: 'category',
      operationId: 'tx-immutable-test',
    },
    actor,
  );
  await assert.rejects(
    service.updateTransaction(tx.id, {
      date: '2025-01-01T00:00:00.000Z',
      operationId: 'tx-date-edit',
    }),
    { errorCode: 'VALIDATION_ERROR' },
  );
});

test('personal debt propagates is_personal to both debts table and linked debt transactions', async () => {
  const { service, writes } = fixture();
  const debt = await service.createDebt(
    {
      direction: 'Lent',
      personName: 'Friend',
      principal: '200',
      currency: 'USD',
      isPersonal: true,
      operationId: 'personal-debt-test',
    },
    actor,
  );
  assert.ok(debt);
  const debtInsert = writes.find((w) => w.sql.includes('INSERT INTO debts'));
  assert.ok(debtInsert, 'debt inserted');
  assert.equal(debtInsert.values.isPersonal, 1);

  const txInsert = writes.find(
    (w) =>
      w.sql.includes("source_kind = N'ManualDebtPrincipal'") ||
      w.values.sourceKind === 'ManualDebtPrincipal',
  );
  assert.ok(txInsert, 'debt transaction inserted');
  assert.equal(txInsert.values.isPersonal, 1);
});

test('manual transactions support both USD and EGP currency selection and update', async () => {
  const { service, writes } = fixture();
  const egpTx = await service.createTransaction(
    {
      type: 'expense',
      amount: '500',
      currency: 'EGP',
      categoryId: 'category',
      operationId: 'manual-egp-exp',
    },
    actor,
  );
  assert.ok(egpTx);
  const insert = writes.find((w) => w.values.operationId === 'manual-egp-exp');
  assert.ok(insert, 'transaction inserted');
  assert.equal(insert.values.currency, 'EGP');

  await service.updateTransaction(egpTx.id, {
    currency: 'USD',
    operationId: 'edit-currency-to-usd',
  });
  const update = writes.find(
    (w) => w.sql.includes('UPDATE transactions SET type') && w.values.id === egpTx.id,
  );
  assert.ok(update, 'transaction updated');
  assert.equal(update.values.currency, 'USD');
});

test('manual EGP income creates a convertible receipt lot and protects allocated amounts', async () => {
  const { service, walletEntries } = fixture();
  const income = await service.createTransaction(
    {
      type: 'income',
      amount: '100',
      currency: 'EGP',
      categoryId: 'category',
      operationId: 'manual-egp-income',
    },
    actor,
  );
  const receipt = walletEntries.find((entry) => entry.kind === 'ManualIncome');
  assert.ok(receipt, 'manual EGP income receipt lot inserted');
  assert.equal(receipt.transactionId, income.id);
  assert.equal(receipt.units, '100.0000');
  assert.equal(receipt.incomeEligible, true);

  await service.updateTransaction(income.id, {
    amount: '120',
    operationId: 'manual-egp-income-grow',
  });
  const replacement = walletEntries.find(
    (entry) =>
      entry.kind === 'ManualIncome' &&
      entry.id !== receipt.id &&
      !walletEntries.some((candidate) => candidate.reversalOf === entry.id),
  );
  assert.ok(replacement, 'amount edit replaces the original receipt lot');
  assert.equal(replacement.units, '120.0000');
  assert.ok(
    walletEntries.some((entry) => entry.reversalOf === receipt.id),
    'amount edit reverses the old lot instead of mutating it',
  );

  replacement.allocatedEgp = '50.0000';
  await assert.rejects(
    service.updateTransaction(income.id, {
      amount: '40',
      operationId: 'manual-egp-income-shrink',
    }),
    { errorCode: 'CONFLICT' },
  );
  await assert.rejects(service.voidTransaction(income.id, 'manual-egp-income-void'), {
    errorCode: 'CONFLICT',
  });
  await service.updateTransaction(income.id, {
    amount: '130',
    operationId: 'manual-egp-income-grow-after-allocation',
  });
  assert.equal(replacement.units, '130.0000');

  await service.createTransaction(
    {
      type: 'income',
      amount: '25',
      currency: 'EGP',
      categoryId: 'category',
      isPersonal: true,
      operationId: 'manual-personal-egp-income',
    },
    actor,
  );
  assert.ok(
    walletEntries.some(
      (entry) =>
        entry.kind === 'ManualIncome' && entry.units === '25.0000' && !entry.incomeEligible,
    ),
    'personal EGP income remains convertible but is not cash-profit eligible',
  );
});

test('bills support EGP currency and paying an EGP bill records an EGP expense', async () => {
  const { service, transactions, bills, writes } = fixture();
  await service.createRule({
    name: 'Internet',
    amount: '600',
    currency: 'EGP',
    amountIsEstimate: false,
    categoryId: 'category',
    frequency: 'monthly',
    interval: 1,
    startDate: '2026-11-01',
    reminderDaysBefore: 1,
    autoCreate: true,
  });
  const ruleInsert = writes.find((w) => w.sql.includes('INSERT INTO bill_rules'));
  assert.ok(ruleInsert, 'rule inserted');
  assert.equal(ruleInsert.values.currency, 'EGP');

  bills.push({
    id: 'bill-egp-1',
    status: 'Pending',
    categoryId: 'category',
    name: 'Internet',
    currency: 'EGP',
  });
  const paid = await service.payOccurrence('bill-egp-1', '600', now, 'pay-egp-bill');
  assert.ok(paid);
  assert.equal(transactions.length, 1);
  assert.equal(transactions[0]?.currency, 'EGP');
  assert.equal(transactions[0]?.sourceKind, 'BillOccurrence');
});
