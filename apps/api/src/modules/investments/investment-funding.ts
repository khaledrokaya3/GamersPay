import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type { Sql } from '../../db/database';
import { DomainError } from '../../shared-kernel/domain-error';
import { ErrorCode } from '../../shared/errors';
import { orderPaymentRefundsSql } from '../orders/order-payment-balances';

export function investmentReturnParts(soldCostBasis: string, saleAmount: string) {
  const soldBasis = new Decimal(soldCostBasis);
  const received = new Decimal(saleAmount);
  const diff = received.minus(soldBasis);
  const isGain = diff.gt(0);
  const gain = isGain ? diff.toFixed(4) : '0.0000';
  const loss = diff.lt(0) ? diff.negated().toFixed(4) : '0.0000';
  const returnedPrincipal = Decimal.min(soldBasis, received).toFixed(4);
  return {
    soldCostBasis: soldBasis.toFixed(4),
    saleAmount: received.toFixed(4),
    returnedPrincipal,
    gain,
    loss,
  };
}

export async function investmentCash(sql: Sql, lock = false) {
  const egp = await sql.one<{ balance: string }>(
    `SELECT CONVERT(varchar(40),balance) AS balance FROM dbo.wallets ${lock ? 'WITH (UPDLOCK,HOLDLOCK)' : ''} WHERE asset=N'EGP'`,
  );
  return { cash: { EGP: egp?.balance ?? '0.0000' } };
}

const availableEgpLotsSelect = `
DECLARE @reserved TABLE(receipt_entry_id uniqueidentifier PRIMARY KEY,amount decimal(28,4));
IF OBJECT_ID(N'dbo.investment_egp_reservations',N'U') IS NOT NULL
  INSERT INTO @reserved EXEC(N'SELECT receipt_entry_id,SUM(CAST(reserved_egp AS decimal(28,4))) FROM dbo.investment_egp_reservations GROUP BY receipt_entry_id');
SELECT e.id,CONVERT(varchar(30),e.units) AS units,e.income_eligible AS incomeEligible,
 CONVERT(varchar(40),COALESCE(SUM(a.egp_amount),0)+COALESCE(MAX(r.amount),0)+COALESCE(MAX(f.refundAmount),0)) AS allocatedEgp
FROM dbo.wallet_entries e WITH (UPDLOCK,HOLDLOCK)
LEFT JOIN dbo.egp_allocations a ON e.id=a.receipt_entry_id AND a.reversal_of IS NULL
LEFT JOIN @reserved r ON r.receipt_entry_id=e.id
LEFT JOIN ${orderPaymentRefundsSql} f ON f.payment_id=e.payment_id
WHERE e.asset=N'EGP' AND e.kind IN (N'SaleReceipt',N'Opening',N'BotDeposit',N'InvestmentProfit',N'EquityCorrection',N'ManualIncome') AND e.units>0
 AND NOT EXISTS(SELECT 1 FROM dbo.wallet_entries reversed WHERE reversed.reversal_of=e.id)
GROUP BY e.id,e.units,e.income_eligible,e.created_at
HAVING e.units>COALESCE(SUM(a.egp_amount),0)+COALESCE(MAX(r.amount),0)+COALESCE(MAX(f.refundAmount),0)`;

// Investments preserve the established oldest-receipt reservation policy.
export const availableEgpLotsQuery = `${availableEgpLotsSelect}
ORDER BY e.created_at ASC,e.id ASC`;

// Currency conversion recognizes the newest receipt first so recent sales are realized first.
export const availableEgpLotsNewestFirstQuery = `${availableEgpLotsSelect}
ORDER BY e.created_at DESC,e.id DESC`;

export async function fundInvestment(
  sql: Sql,
  input: { id: string; amount: string; operationId: string; now: Date },
) {
  const holdings = await investmentCash(sql, true);
  const balance = holdings.cash.EGP;
  if (new Decimal(balance).lt(input.amount))
    throw new DomainError(ErrorCode.INSUFFICIENT_BALANCE, 'Insufficient EGP available cash', 409);
  const lots = await sql.query<{ id: string; units: string; allocatedEgp: string }>(
    availableEgpLotsQuery,
  );
  let remaining = new Decimal(input.amount);
  for (const lot of lots) {
    if (remaining.isZero()) break;
    const reserved = Decimal.min(remaining, new Decimal(lot.units).minus(lot.allocatedEgp));
    if (reserved.lte(0)) continue;
    // Upsert: a position funding again against a lot it already reserved on
    // (e.g. a partial return released the row to a positive or zero balance)
    // must add to the existing PK row, not insert a duplicate key.
    const updated = await sql.exec(
      `UPDATE dbo.investment_egp_reservations SET reserved_egp=reserved_egp+@amount WHERE investment_id=@id AND receipt_entry_id=@receiptId`,
      { id: input.id, receiptId: lot.id, amount: reserved.toFixed(4) },
    );
    if (updated === 0) {
      await sql.exec(
        `INSERT INTO dbo.investment_egp_reservations(investment_id,receipt_entry_id,reserved_egp) VALUES(@id,@receiptId,@amount)`,
        { id: input.id, receiptId: lot.id, amount: reserved.toFixed(4) },
      );
    }
    remaining = remaining.minus(reserved);
  }
  if (!remaining.isZero())
    throw new DomainError(
      ErrorCode.CONFLICT,
      'EGP wallet receipt lots do not cover this investment',
      409,
    );
  await sql.exec(
    `UPDATE dbo.wallets SET balance=balance-@amount,version=version+1,updated_at=SYSUTCDATETIME() WHERE asset=N'EGP'`,
    { amount: input.amount },
  );
  await egpEntry(
    sql,
    input.operationId,
    'investment_funding',
    new Decimal(input.amount).negated().toFixed(4),
    'InvestmentFunding',
    input.now,
  );
}

async function egpEntry(
  sql: Sql,
  operationId: string,
  effectKey: string,
  amount: string,
  kind: string,
  date: Date,
) {
  if (new Decimal(amount).isZero()) return;
  await sql.exec(
    `INSERT INTO dbo.wallet_entries(id,operation_id,effect_key,asset,units,kind,income_eligible,created_at)
    VALUES(@id,@operationId,@effectKey,N'EGP',@amount,@kind,@eligible,@date)`,
    {
      id: randomUUID(),
      operationId,
      effectKey,
      amount,
      kind,
      eligible: false,
      date,
    },
  );
}

export async function returnInvestment(
  sql: Sql,
  input: {
    id: string;
    soldCostBasis: string;
    saleAmount: string;
    isFinalSale?: boolean;
    operationId: string;
    now: Date;
  },
) {
  const parts = investmentReturnParts(input.soldCostBasis, input.saleAmount);
  await sql.one(`SELECT balance FROM dbo.wallets WITH (UPDLOCK,HOLDLOCK) WHERE asset=N'EGP'`);
  const lots = await sql.query<{ receiptId: string; amount: string }>(
    `SELECT r.receipt_entry_id AS receiptId,CONVERT(varchar(40),r.reserved_egp) AS amount
     FROM dbo.investment_egp_reservations r JOIN dbo.wallet_entries e ON e.id=r.receipt_entry_id
     WHERE r.investment_id=@id AND r.reserved_egp>0 ORDER BY e.created_at,e.id`,
    { id: input.id },
  );
  let release = new Decimal(parts.returnedPrincipal);
  for (const lot of lots) {
    if (release.isZero()) break;
    const amount = Decimal.min(release, lot.amount);
    if (amount.lte(0)) continue;
    await sql.exec(
      `UPDATE dbo.investment_egp_reservations SET reserved_egp=reserved_egp-@amount WHERE investment_id=@id AND receipt_entry_id=@receiptId`,
      { id: input.id, receiptId: lot.receiptId, amount: amount.toFixed(4) },
    );
    release = release.minus(amount);
  }
  if (!release.isZero())
    throw new DomainError(
      ErrorCode.CONFLICT,
      'Investment principal source records are incomplete',
      409,
    );
  if (input.isFinalSale) {
    await sql.exec(
      `UPDATE dbo.investment_egp_reservations SET reserved_egp = 0 WHERE investment_id = @id AND reserved_egp > 0`,
      { id: input.id },
    );
  }
  await sql.exec(
    `UPDATE dbo.wallets SET balance=balance+@amount,version=version+1,updated_at=SYSUTCDATETIME() WHERE asset=N'EGP'`,
    { amount: parts.saleAmount },
  );
  if (new Decimal(parts.returnedPrincipal).gt(0)) {
    await egpEntry(
      sql,
      input.operationId,
      'investment_principal',
      parts.returnedPrincipal,
      'InvestmentReturn',
      input.now,
    );
  }
  if (new Decimal(parts.gain).gt(0)) {
    await egpEntry(
      sql,
      input.operationId,
      'investment_profit',
      parts.gain,
      'InvestmentProfit',
      input.now,
    );
  }
  return parts;
}
