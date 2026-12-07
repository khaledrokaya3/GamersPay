import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withTestDatabase, cleanDatabase } from './helpers/database.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import { FinanceService } from '../src/modules/finance/finance.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { createTestPinCipher } from './helpers/fixtures.js';
import type { Actor } from '../src/shared/commerce.js';

describe('Settlement and Currency-Aware Debts/Finance', () => {
  const actor: Actor = {
    userId: '00000000-0000-0000-0000-000000000001',
    ipAddress: '127.0.0.1',
  };

  async function initZeroWallets(wallets: WalletService) {
    await wallets.initializeOpening(
      {
        operationId: `init-${randomUUID()}`,
        nativeWallets: [
          { asset: 'HUAWEI', units: '0', usdPerUnit: null },
          { asset: 'CNY', units: '0', usdPerUnit: null },
        ],
        egpLots: [],
      },
      actor,
    );
  }

  it('pays EGP 2500 through linked debt route producing order payment, debt payment, wallet entry, zero USD income and idempotent replay', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const cipher = createTestPinCipher();
      const finance = new FinanceService(db, wallets);
      const _orders = new OrdersService(db, cipher, wallets);

      const orderId = randomUUID();
      const debtId = randomUUID();
      const now = new Date();

      // Seed an order: total 5000 EGP, 2500 initial payment, PartiallyPaid
      await db.exec(
        `INSERT INTO dbo.orders (id, date, total_sell_price, paid_amount, sale_currency, status, accounting_version)
         VALUES (@id, @now, 5000.00, 2500.00, N'EGP', N'PartiallyPaid', 2)`,
        { id: orderId, now },
      );

      // Seed order payment for the initial 2500
      await db.exec(
        `INSERT INTO dbo.order_payments (id, order_id, amount, currency, date)
         VALUES (NEWID(), @orderId, 2500.00, N'EGP', @now)`,
        { orderId, now },
      );

      // Seed linked remainder debt: principal 2500 EGP, Open
      await db.exec(
        `INSERT INTO dbo.debts (id, order_id, direction, person_name, principal, currency, date, status)
         VALUES (@debtId, @orderId, N'Lent', N'Ahmed', 2500.00, N'EGP', @now, N'Open')`,
        { debtId, orderId, now },
      );

      // Verify EGP wallet balance before
      const summaryBefore = await wallets.summary();
      assert.equal(summaryBefore.wallets.find((w) => w.asset === 'EGP')!.balance, '0.00');

      // Pay remainder 2500 EGP through linked debt payment route
      const operationId = 'op-debt-pay-2500';
      const result1 = await finance.addDebtPayment(
        debtId,
        {
          operationId,
          amount: '2500.00',
          date: now.toISOString(),
          note: 'Final settlement',
        },
        actor,
      );

      assert.equal(result1.status, 'Completed');
      assert.equal(result1.paidAmount, '5000.00');
      assert.equal(result1.remaining, '0.00');

      // Check order status is Completed
      const orderAfter = await db.one<{ status: string; paidAmount: string }>(
        `SELECT status, CONVERT(varchar(40), paid_amount) AS paidAmount FROM dbo.orders WHERE id = @orderId`,
        { orderId },
      );
      assert.equal(orderAfter?.status, 'Completed');
      assert.equal(orderAfter?.paidAmount, '5000.0000');

      // Check debt status is Settled
      const debtAfter = await db.one<{ status: string }>(
        `SELECT status FROM dbo.debts WHERE id = @debtId`,
        { debtId },
      );
      assert.equal(debtAfter?.status, 'Settled');

      // Check debt_payments row was created referencing order_payments
      const debtPayments = await db.query<{ amount: string; orderPaymentId: string }>(
        `SELECT CONVERT(varchar(40), amount) AS amount, order_payment_id AS orderPaymentId
         FROM dbo.debt_payments WHERE debt_id = @debtId`,
        { debtId },
      );
      assert.equal(debtPayments.length, 1);
      assert.equal(Number(debtPayments[0]!.amount), 2500);
      assert.ok(debtPayments[0]!.orderPaymentId);

      // Check order_payments row exists with matching ID
      const orderPayments = await db.query<{ id: string; amount: string; currency: string }>(
        `SELECT id, CONVERT(varchar(40), amount) AS amount, currency FROM dbo.order_payments WHERE order_id = @orderId`,
        { orderId },
      );
      assert.equal(orderPayments.length, 2); // Initial 2500 + final 2500
      const finalPayment = orderPayments.find((p) => p.id === debtPayments[0]!.orderPaymentId);
      assert.ok(finalPayment);
      assert.equal(Number(finalPayment.amount), 2500);
      assert.equal(finalPayment.currency, 'EGP');

      // EGP wallet received 2500
      const summaryAfter = await wallets.summary();
      assert.equal(summaryAfter.wallets.find((w) => w.asset === 'EGP')!.balance, '2500.00');

      // ZERO USD income was posted!
      const usdIncome = await db.query<{ amount: string }>(
        `SELECT CONVERT(varchar(40), amount) AS amount FROM dbo.transactions WHERE currency = 'USD' AND type = 'income'`,
      );
      assert.equal(usdIncome.length, 0);

      // Idempotent replay: calling addDebtPayment with the same operationId returns the same result
      const replay = await finance.addDebtPayment(
        debtId,
        {
          operationId,
          amount: '2500.00',
          date: now.toISOString(),
          note: 'Final settlement',
        },
        actor,
      );
      assert.equal(replay.status, 'Completed');
      assert.equal(replay.paidAmount, '5000.00');

      // Total payments count remains unchanged
      const finalOrderPayments = await db.query(
        `SELECT id FROM dbo.order_payments WHERE order_id = @orderId`,
        { orderId },
      );
      assert.equal(finalOrderPayments.length, 2);
    });
  });

  it('rejects invalid payments: negative, excess decimals, future date, cancelled order, and overcollection', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const cipher = createTestPinCipher();
      const orders = new OrdersService(db, cipher, wallets);

      const orderId = randomUUID();
      const now = new Date();

      await db.exec(
        `INSERT INTO dbo.orders (id, date, total_sell_price, paid_amount, sale_currency, status, accounting_version)
         VALUES (@id, @now, 100.00, 50.00, N'USD', N'PartiallyPaid', 2)`,
        { id: orderId, now },
      );

      // Negative amount
      await assert.rejects(
        () => orders.addPayment(orderId, { amount: '-10.00', date: now.toISOString() }, actor),
        /Payment amount must be a positive number/,
      );

      // Zero amount
      await assert.rejects(
        () => orders.addPayment(orderId, { amount: '0', date: now.toISOString() }, actor),
        /Payment amount must be a positive number/,
      );

      // More than 2 decimal places
      await assert.rejects(
        () => orders.addPayment(orderId, { amount: '10.555', date: now.toISOString() }, actor),
        /Payment amount must be a positive number with at most 2 decimal places/,
      );

      // Future date
      const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await assert.rejects(
        () => orders.addPayment(orderId, { amount: '10.00', date: futureDate }, actor),
        /Payment date cannot be in the future/,
      );

      // Overcollection: remaining is 50.00, paying 60.00 rejects
      await assert.rejects(
        () => orders.addPayment(orderId, { amount: '60.00', date: now.toISOString() }, actor),
        /Payment amount exceeds remaining order balance/,
      );

      // Cancelled order rejects payment
      await db.exec(`UPDATE dbo.orders SET status = N'Cancelled' WHERE id = @id`, { id: orderId });
      await assert.rejects(
        () => orders.addPayment(orderId, { amount: '10.00', date: now.toISOString() }, actor),
        /Cannot record payment for a cancelled order/,
      );
    });
  });

  it('handles multi-currency debts and protects manual debt invariants', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const finance = new FinanceService(db, wallets);
      const now = new Date().toISOString();

      // 1. Create USD Lent debt -> posts an expense transaction of 100 USD
      const usdDebt = await finance.createDebt(
        {
          direction: 'Lent',
          personName: 'Customer USD',
          principal: '100.00',
          currency: 'USD',
          date: now,
        },
        actor,
      );
      assert.ok(usdDebt.id);

      const usdExpenses = await db.query<{ amount: string; profitEligible: boolean }>(
        `SELECT CONVERT(varchar(40), amount) AS amount, profit_eligible AS profitEligible
         FROM dbo.transactions WHERE source_id = @id AND type = 'expense'`,
        { id: usdDebt.id },
      );
      assert.equal(usdExpenses.length, 1);
      assert.equal(Number(usdExpenses[0]!.amount), 100);
      assert.equal(usdExpenses[0]!.profitEligible, true);

      // 2. Create CNY Lent debt -> does NOT post any USD transaction, leaves trading wallets untouched
      const cnyDebt = await finance.createDebt(
        {
          direction: 'Lent',
          personName: 'Supplier CNY',
          principal: '500.00',
          currency: 'CNY',
          date: now,
        },
        actor,
      );
      assert.ok(cnyDebt.id);

      const cnyTransactions = await db.query(
        `SELECT id FROM dbo.transactions WHERE source_id = @id`,
        { id: cnyDebt.id },
      );
      assert.equal(cnyTransactions.length, 0);

      // 3. List debts returns currency for each
      const debts = await finance.listDebts();
      const listedUsd = debts.find((d) => d.id.toLowerCase() === usdDebt.id.toLowerCase())!;
      const listedCny = debts.find((d) => d.id.toLowerCase() === cnyDebt.id.toLowerCase())!;
      assert.equal(listedUsd.currency, 'USD');
      assert.equal(listedCny.currency, 'CNY');

      // 4. Pay USD debt partially: 40 USD -> posts income of 40 USD
      await finance.addDebtPayment(
        usdDebt.id,
        {
          amount: '40.00',
          date: now,
          note: 'Partial repayment',
        },
        actor,
      );

      const usdIncomes = await db.query<{ amount: string }>(
        `SELECT CONVERT(varchar(40), amount) AS amount
         FROM dbo.transactions WHERE source_id IN (SELECT id FROM dbo.debt_payments WHERE debt_id = @id) AND type = 'income'`,
        { id: usdDebt.id },
      );
      assert.equal(usdIncomes.length, 1);
      assert.equal(Number(usdIncomes[0]!.amount), 40);

      // 5. Attempting to change principal/direction on debt with payments must reject
      await assert.rejects(
        () => finance.updateDebt(usdDebt.id, { principal: '200.00' }),
        /Cannot edit principal, direction, or currency of a debt with recorded payments/,
      );
    });
  });

  it('guards generated Finance entries from direct edit or void', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const finance = new FinanceService(db, wallets);

      // Pick an existing category
      const cat = await db.one<{ id: string }>(
        `SELECT TOP 1 id FROM dbo.categories WHERE type = 'expense'`,
      );
      const catId = cat!.id;

      // Seed a generated transaction (e.g. from OrderReceipt)
      const generatedId = randomUUID();
      await db.exec(
        `INSERT INTO dbo.transactions (
           id, currency, type, amount, date, category_id,
           source_kind, accounting_version, profit_eligible
         ) VALUES (
           @id, N'USD', N'income', 50.00, SYSUTCDATETIME(),
           @catId, N'OrderReceipt', 2, 1
         )`,
        { id: generatedId, catId },
      );

      // Attempting to update generated transaction rejects with 403 / GENERATED_TRANSACTION_IMMUTABLE
      await assert.rejects(
        () => finance.updateTransaction(generatedId, { amount: '60.00' }),
        /Generated transactions cannot be edited directly/,
      );

      // Attempting to void generated transaction rejects
      await assert.rejects(
        () => finance.voidTransaction(generatedId),
        /Generated transactions cannot be voided directly/,
      );

      // Manual transaction CAN be updated and voided
      const manualTx = await finance.createTransaction({
        type: 'expense',
        amount: '25.00',
        date: new Date().toISOString(),
        categoryId: catId,
        note: 'Office supplies',
      });
      assert.ok(manualTx.id);

      const updated = await finance.updateTransaction(manualTx.id, { amount: '30.00' });
      assert.equal(Number(updated.amount), 30);

      await finance.voidTransaction(manualTx.id);
      const txs = await finance.listTransactions();
      assert.ok(!txs.some((t) => t.id === manualTx.id));
    });
  });

  it('bill payment is idempotent and records one expense with accounting_version 2', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const finance = new FinanceService(db, wallets);

      const cat = await db.one<{ id: string }>(
        `SELECT TOP 1 id FROM dbo.categories WHERE type = 'expense'`,
      );
      const catId = cat!.id;

      const ruleId = randomUUID();
      const occId = randomUUID();
      const now = new Date();

      await db.exec(
        `INSERT INTO dbo.bill_rules (id, name, amount, frequency, interval, start_date, category_id, active)
         VALUES (@ruleId, N'Internet Bill', 60.00, N'monthly', 1, @now, @catId, 1)`,
        { ruleId, now, catId },
      );

      await db.exec(
        `INSERT INTO dbo.bill_occurrences (id, rule_id, due_date, amount, status)
         VALUES (@occId, @ruleId, @now, 60.00, N'Pending')`,
        { occId, ruleId, now },
      );

      // Pay bill occurrence
      const res1 = await finance.payOccurrence(occId, '60.00', now.toISOString());
      assert.ok(res1.id);

      // Verify transaction attributes
      const txRow = await db.one<{
        currency: string;
        sourceKind: string;
        accountingVersion: number;
        profitEligible: boolean;
        amount: string;
      }>(
        `SELECT currency, source_kind AS sourceKind,
                accounting_version AS accountingVersion,
                profit_eligible AS profitEligible,
                CONVERT(varchar(40), amount) AS amount
         FROM dbo.transactions WHERE id = @id`,
        { id: res1.id },
      );
      assert.equal(txRow?.currency, 'USD');
      assert.equal(txRow?.sourceKind, 'BillOccurrence');
      assert.equal(txRow?.accountingVersion, 2);
      assert.equal(txRow?.profitEligible, true);
      assert.equal(Number(txRow?.amount), 60);

      // Occurrence status is Paid
      const occAfter = await db.one<{ status: string }>(
        `SELECT status FROM dbo.bill_occurrences WHERE id = @occId`,
        { occId },
      );
      assert.equal(occAfter?.status, 'Paid');

      // Re-paying the same occurrence returns the existing transaction id (idempotent, no second expense)
      const res2 = await finance.payOccurrence(occId, '60.00', now.toISOString());
      assert.equal(res2.id.toLowerCase(), res1.id.toLowerCase());

      const allOccTx = await db.query(
        `SELECT id FROM dbo.transactions WHERE bill_occurrence_id = @occId`,
        { occId },
      );
      assert.equal(allOccTx.length, 1);
    });
  });
});
