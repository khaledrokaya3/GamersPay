import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type { Sql } from '../../db/database.js';
import type { WalletService } from '../wallets/wallet.service.js';
import type { Actor } from '../../shared/commerce.js';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';
import { postCashEntry, ensureCashCategory } from '../finance/financial-postings.js';
import { appendAudit } from '../audit/infrastructure/append-audit.js';
import { AuditAction } from '../../shared/audit.js';
import { orderPaymentRefundsSql } from './order-payment-balances';

export interface RecordOrderReceiptInput {
  operationId: string;
  orderId: string;
  amount: string;
  date: Date;
  note?: string | null;
  initial: boolean;
  actor: Actor;
}

export interface RecordOrderReceiptResult {
  orderPaymentId: string;
  paidAmount: string;
  remaining: string;
  status: string;
}

export async function recordOrderReceipt(
  tx: Sql,
  wallets: WalletService,
  input: {
    operationId: string;
    orderId: string;
    amount: string;
    date: Date;
    note?: string | null;
    initial: boolean;
    actor: Actor;
  },
): Promise<RecordOrderReceiptResult> {
  // Validate amount: positive decimal with at most 2 decimal places
  if (!/^\d+(\.\d{1,2})?$/.test(input.amount) || Number(input.amount) <= 0) {
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      'Payment amount must be a positive number with at most 2 decimal places',
      400,
      [{ path: 'amount', code: 'invalid' }],
    );
  }

  // Validate date: cannot be in the future (with 1-minute grace for clock skew)
  if (!Number.isFinite(input.date.getTime()) || input.date.getTime() > Date.now() + 60_000) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Payment date cannot be in the future', 400, [
      { path: 'date', code: 'future_date' },
    ]);
  }

  const bookkeeping = await tx.one<{ cutoverAt: Date; initializedAt: Date | null }>(
    `SELECT cutover_at AS cutoverAt, initialized_at AS initializedAt FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'`,
  );
  if (!bookkeeping?.initializedAt)
    throw new DomainError(
      ErrorCode.BOOKKEEPING_SETUP_REQUIRED,
      'Set opening balances before recording payments',
      409,
    );
  if (input.date < bookkeeping.cutoverAt)
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      'Payment date cannot precede bookkeeping rollout',
      400,
    );

  // 1. Lock order
  const order = await tx.one<{
    id: string;
    number: number;
    totalSellPrice: string;
    paidAmount: string;
    saleCurrency: 'USD' | 'EGP';
    status: string;
    accountingVersion: number;
  }>(
    `SELECT id, number,
            CONVERT(varchar(40), total_sell_price) AS totalSellPrice,
            CONVERT(varchar(40), paid_amount) AS paidAmount,
            ISNULL(sale_currency, N'USD') AS saleCurrency,
            status,
            ISNULL(accounting_version, 1) AS accountingVersion
     FROM dbo.orders WITH (UPDLOCK, ROWLOCK)
     WHERE id = @orderId`,
    { orderId: input.orderId },
  );

  if (!order) {
    throw new DomainError(ErrorCode.NOT_FOUND, 'Order not found', 404);
  }

  if (order.status === 'Cancelled') {
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      'Cannot record payment for a cancelled order',
      400,
    );
  }

  if (order.status === 'Completed') {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Order is already fully paid', 400);
  }

  const totalSell = new Decimal(order.totalSellPrice);
  const currentPaid = new Decimal(order.paidAmount);
  const paymentAmount = new Decimal(input.amount);
  const newPaid = currentPaid.plus(paymentAmount);

  if (newPaid.greaterThan(totalSell)) {
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      'Payment amount exceeds remaining order balance',
      400,
      [{ path: 'amount', code: 'too_large' }],
    );
  }

  const remaining = totalSell.minus(newPaid);
  const newOrderStatus = remaining.isZero() ? 'Completed' : 'PartiallyPaid';

  // 2. Lock linked debt (if any)
  const debt = await tx.one<{
    id: string;
    principal: string;
    status: string;
    direction: string;
    currency: string;
  }>(
    `SELECT id, CONVERT(varchar(40), principal) AS principal, status, direction,
            ISNULL(currency, N'USD') AS currency
     FROM dbo.debts WITH (UPDLOCK, ROWLOCK)
     WHERE order_id = @orderId AND archived_at IS NULL`,
    { orderId: input.orderId },
  );

  if (debt) {
    if (debt.status === 'Cancelled') {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Linked debt is cancelled', 400);
    }
    if (debt.status === 'Settled' || debt.status === 'WrittenOff') {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Linked debt is already settled or written off',
        400,
      );
    }
    if (debt.currency !== order.saleCurrency) {
      throw new DomainError(ErrorCode.CURRENCY_MISMATCH, 'Debt currency mismatch', 400);
    }
  }

  // 3. Insert order payment
  const orderPaymentId = randomUUID();
  await tx.exec(
    `INSERT INTO dbo.order_payments (id, order_id, amount, currency, date, note, operation_id)
     VALUES (@id, @orderId, @amount, @currency, @date, @note, @operationId)`,
    {
      id: orderPaymentId,
      orderId: input.orderId,
      amount: paymentAmount.toFixed(2),
      currency: order.saleCurrency,
      date: input.date,
      note: input.note?.trim() || null,
      operationId: input.operationId,
    },
  );

  // 4. Update order paid amount and status
  await tx.exec(
    `UPDATE dbo.orders
     SET paid_amount = @paid, status = @status
     WHERE id = @orderId`,
    {
      orderId: input.orderId,
      paid: newPaid.toFixed(2),
      status: newOrderStatus,
    },
  );

  // 5. If not initial payment and linked debt exists, record debt payment
  if (!input.initial && debt) {
    const debtPaymentId = randomUUID();
    await tx.exec(
      `INSERT INTO dbo.debt_payments (id, debt_id, order_payment_id, amount, date, note)
       VALUES (@id, @debtId, @orderPaymentId, @amount, @date, @note)`,
      {
        id: debtPaymentId,
        debtId: debt.id,
        orderPaymentId,
        amount: paymentAmount.toFixed(2),
        date: input.date,
        note: input.note?.trim() || null,
      },
    );

    // Recompute debt status from sum of payments
    const totalPaidRow = await tx.one<{ totalPaid: string }>(
      `SELECT CONVERT(varchar(40), ISNULL(SUM(p.amount-COALESCE(r.refundAmount,0)), 0)) AS totalPaid
       FROM dbo.debt_payments p LEFT JOIN ${orderPaymentRefundsSql} r ON r.payment_id=p.order_payment_id
       WHERE p.debt_id = @debtId`,
      { debtId: debt.id },
    );

    const debtPrincipal = new Decimal(debt.principal);
    const debtPaid = new Decimal(totalPaidRow?.totalPaid ?? '0');
    const debtRemaining = debtPrincipal.minus(debtPaid);
    const newDebtStatus = debtRemaining.lte(0) ? 'Settled' : 'PartiallyPaid';

    await tx.exec(
      `UPDATE dbo.debts
       SET status = @status
       WHERE id = @debtId`,
      {
        debtId: debt.id,
        status: newDebtStatus,
      },
    );
  }

  // 6. Post cash or wallet movement
  if (order.saleCurrency === 'USD') {
    const isV2 = order.accountingVersion >= 2;
    const categoryId = await ensureCashCategory(tx, 'income.trading', 'income');
    await postCashEntry(tx, {
      currency: 'USD',
      type: 'income',
      amount: paymentAmount.toFixed(2),
      date: input.date,
      categoryId,
      sourceKind: 'OrderReceipt',
      sourceId: input.orderId,
      operationId: input.operationId,
      effectKey: `receipt-${orderPaymentId}`,
      profitEligible: isV2,
      accountingVersion: isV2 ? 2 : 1,
      note: `Payment for order #${order.number}`,
    });
  } else if (order.saleCurrency === 'EGP') {
    await wallets.receiveEgp(tx, {
      amount: paymentAmount.toFixed(2),
      operationId: input.operationId,
      effectKey: `receipt-${orderPaymentId}`,
      orderId: input.orderId,
      paymentId: orderPaymentId,
      date: input.date,
    });
    const categoryId = await ensureCashCategory(tx, 'income.trading', 'income');
    await postCashEntry(
      tx,
      {
        currency: 'EGP',
        type: 'income',
        amount: paymentAmount.toFixed(2),
        date: input.date,
        categoryId,
        sourceKind: 'OrderReceipt',
        sourceId: input.orderId,
        operationId: input.operationId,
        effectKey: `egp-cash-${orderPaymentId}`,
        profitEligible: false,
        note: `Payment for order #${order.number}`,
      },
      { skipWalletUpdate: true },
    );
  }

  // 7. Append audit log
  await appendAudit(tx, {
    action: AuditAction.OrderPayment,
    userId: input.actor.userId,
    ipAddress: input.actor.ipAddress,
    metadata: {
      orderId: input.orderId,
      orderPaymentId,
      amount: paymentAmount.toFixed(2),
      currency: order.saleCurrency,
      remaining: remaining.toFixed(2),
      status: newOrderStatus,
    },
  });

  return {
    orderPaymentId,
    paidAmount: newPaid.toFixed(2),
    remaining: remaining.toFixed(2),
    status: newOrderStatus,
  };
}
