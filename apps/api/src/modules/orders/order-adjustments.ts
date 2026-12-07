import { createHash, randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type { Database, Sql } from '../../db/database';
import type { Actor } from '../../shared/commerce';
import type { OrderEditInput, OrderEditPreview } from '../../shared/order-edit';
import { DomainError } from '../../shared-kernel/domain-error';
import { ErrorCode } from '../../shared/errors';
import {
  runFinancialOperation,
  postCashEntry,
  ensureCashCategory,
} from '../finance/financial-postings';
import { appendAudit } from '../audit/infrastructure/append-audit';
import type { WalletService } from '../wallets/wallet.service';
import type { PinCipher } from '../inventory/infrastructure/pin-cipher';
import { recordOrderReceipt } from './order-settlement';

export interface EditLine {
  productName?: string | null;
  id: string;
  productId: string | null;
  isOneOff: boolean;
  source: string;
  quantity: number;
  returnedQuantity: number;
  purchaseAssetSnapshot: string;
  nativeUnitsTotal: string;
  nativeUnitCostSnapshot: string | null;
  usdPerUnitSnapshot: string | null;
  lineCostUsdSnapshot: string;
  sellTotalSnapshot: string;
  sellUnitUsdSnapshot: string | null;
  sellTotalUsdSnapshot: string | null;
  hasExternalCodes: boolean;
}
export interface EditPayment {
  id: string;
  amount: string;
  refunded: string;
  debtPaymentId: string | null;
  date: Date;
}
export interface OrderEditState {
  pricingBasisTotal?: string;
  pricingBasisUsd?: string;
  id: string;
  number: number;
  status: string;
  accountingVersion: number;
  totalSellPrice: string;
  paidAmount: string;
  costUsdSnapshot: string;
  usdListTotal: string;
  saleCurrency: 'USD' | 'EGP';
  sellingRateSnapshot: string | null;
  customerName: string | null;
  contactId: string | null;
  lines: EditLine[];
  payments: EditPayment[];
  debt: { id: string; status: string; principal: string } | null;
}
function fail(message: string, status = 400): never {
  throw new DomainError(
    status === 409 ? ErrorCode.CONFLICT : ErrorCode.VALIDATION_ERROR,
    message,
    status,
  );
}
function amount(value: string, decimals: number): Decimal {
  if (!new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(value)) fail('Invalid money precision');
  const result = new Decimal(value);
  if (result.gte('100000000000000')) fail('Amount exceeds supported range');
  return result;
}
export function orderAdjustmentDate(value: string, cutover: Date, now = new Date()): Date {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getTime() > now.getTime() + 60000 || date < cutover)
    fail('Invalid adjustment date');
  const cairoDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  if (cairoDay.format(date) !== cairoDay.format(now))
    fail('Order corrections must be dated today in Cairo');
  return date;
}
export function orderEditToken(state: OrderEditState) {
  return createHash('sha256').update(JSON.stringify(state)).digest('hex');
}
export function calculateOrderEdit(
  state: OrderEditState,
  input: Pick<
    OrderEditInput,
    | 'totalSellPrice'
    | 'lineCosts'
    | 'oneOffLines'
    | 'paidDifference'
    | 'refundConfirmed'
    | 'customerName'
  >,
  confirm = true,
): OrderEditPreview {
  if (state.accountingVersion !== 2 || !['Completed', 'PartiallyPaid'].includes(state.status))
    fail('Order cannot be edited', 409);
  if (state.debt && ['WrittenOff', 'Cancelled'].includes(state.debt.status))
    fail('Linked debt cannot be edited', 409);
  const total = amount(input.totalSellPrice, 2),
    paid = new Decimal(state.paidAmount);
  const allowed = state.status === 'Completed' && total.gt(paid);
  if (input.paidDifference && state.status !== 'Completed')
    fail('Unpaid orders cannot collect a payment in Edit');
  const payment = allowed && input.paidDifference ? total.minus(paid) : new Decimal(0);
  const refund = Decimal.max(0, paid.minus(total));
  const finalPaid = paid.plus(payment).minus(refund),
    remaining = Decimal.max(0, total.minus(finalPaid));
  const name = state.customerName?.trim() || input.customerName?.trim();
  if (confirm && remaining.gt(0) && !name && !state.contactId)
    fail('Customer name is required for the debt');
  if (confirm && refund.gt(0) && !input.refundConfirmed)
    fail('Confirm that the excess was refunded');
  let cost = new Decimal(state.costUsdSnapshot);
  const seen = new Set<string>();
  const lineChanges = input.lineCosts.map((draft) => {
    const id = draft.lineId.toLowerCase();
    if (seen.has(id)) fail('Duplicate top-up line');
    seen.add(id);
    const line = state.lines.find((row) => row.id.toLowerCase() === id);
    if (!line || line.source !== 'TopUp')
      fail('Only top-up costs can be edited; card costs stay unchanged');
    const native = amount(draft.nativeTotal, 4);
    if (line.purchaseAssetSnapshot === 'HUAWEI' && !native.isInteger())
      fail('Huawei points must be whole points');
    const rate =
      line.purchaseAssetSnapshot === 'USD'
        ? new Decimal(1)
        : new Decimal(line.usdPerUnitSnapshot ?? '0');
    if (rate.lte(0)) fail('Original cost valuation rate is missing', 409);
    const nextCost = native.times(rate).toDecimalPlaces(4);
    if (nextCost.gte('100000000000000')) fail('Cost exceeds supported range');
    const delta = nextCost.minus(line.lineCostUsdSnapshot);
    cost = cost.plus(delta);
    return {
      lineId: line.id,
      asset: line.purchaseAssetSnapshot,
      nativeTotal: native.toFixed(4),
      nativeDelta: native.minus(line.nativeUnitsTotal).toFixed(4),
      costUsd: nextCost.toFixed(4),
      costUsdDelta: delta.toFixed(4),
    };
  });
  // Task 7 §7: one-off ("Others") line edits — name, quantity, prices and
  // codes. Purity: valid only when EVERY line of the order is a one-off
  // line; there is no way to convert a line between catalog and one-off.
  const oneOffChanges: OrderEditPreview['oneOffChanges'] = [];
  let oneOffChanged = false;
  const oneOffDrafts = input.oneOffLines ?? [];
  if (oneOffDrafts.length > 0) {
    if (state.lines.some((line) => !line.isOneOff))
      fail('Others line edits require an Others order');
    const seenOneOff = new Set<string>();
    for (const draft of oneOffDrafts) {
      const draftId = draft.lineId.toLowerCase();
      if (seenOneOff.has(draftId)) fail('Duplicate Others line');
      seenOneOff.add(draftId);
      const line = state.lines.find((row) => row.id.toLowerCase() === draftId);
      if (!line || !line.isOneOff) fail('Others line not found');
      const quantity = draft.quantity ?? line.quantity;
      if (quantity < Math.max(1, line.returnedQuantity))
        fail('Quantity cannot be below the returned quantity');
      if (draft.name !== undefined && !draft.name.trim()) fail('Product name is required');
      // One-off cost edits ride the existing line-change machinery. A line
      // is recosted whenever its unit cost is edited OR its quantity
      // changes: line cost = quantity × the line's buy (unit) price, where
      // the unit price is the edited value when given, otherwise the
      // line's original per-unit cost. Without this, a quantity-only edit
      // kept the old line cost and posted no correction.
      const quantityChanged = quantity !== line.quantity;
      if (line.source === 'External' && (draft.nativeUnitCost !== undefined || quantityChanged)) {
        // Cards one-off: native total = unit cost × quantity, rate 1 (USD).
        const unitCost =
          draft.nativeUnitCost !== undefined
            ? amount(draft.nativeUnitCost, 4)
            : line.nativeUnitCostSnapshot != null
              ? new Decimal(line.nativeUnitCostSnapshot)
              : new Decimal(line.nativeUnitsTotal).div(line.quantity);
        const nativeTotal = unitCost.times(quantity);
        const nextCost = nativeTotal.toDecimalPlaces(4);
        if (nextCost.gte('100000000000000')) fail('Cost exceeds supported range');
        const delta = nextCost.minus(line.lineCostUsdSnapshot);
        cost = cost.plus(delta);
        lineChanges.push({
          lineId: line.id,
          asset: 'USD',
          nativeTotal: nativeTotal.toFixed(4),
          nativeDelta: nativeTotal.minus(line.nativeUnitsTotal).toFixed(4),
          costUsd: nextCost.toFixed(4),
          costUsdDelta: delta.toFixed(4),
        });
      }
      if (line.source === 'TopUp' && quantityChanged) {
        // TopUp one-off: native total = per-unit native cost × quantity,
        // valued at the line's original USD-per-unit rate.
        const unitNative =
          line.nativeUnitCostSnapshot != null
            ? new Decimal(line.nativeUnitCostSnapshot)
            : new Decimal(line.nativeUnitsTotal).div(line.quantity);
        const nativeTotal = unitNative.times(quantity);
        if (line.purchaseAssetSnapshot === 'HUAWEI' && !nativeTotal.isInteger())
          fail('Huawei points must be whole points');
        const rate =
          line.purchaseAssetSnapshot === 'USD'
            ? new Decimal(1)
            : new Decimal(line.usdPerUnitSnapshot ?? '0');
        if (rate.lte(0)) fail('Original cost valuation rate is missing', 409);
        const nextCost = nativeTotal.times(rate).toDecimalPlaces(4);
        if (nextCost.gte('100000000000000')) fail('Cost exceeds supported range');
        const delta = nextCost.minus(line.lineCostUsdSnapshot);
        cost = cost.plus(delta);
        lineChanges.push({
          lineId: line.id,
          asset: line.purchaseAssetSnapshot,
          nativeTotal: nativeTotal.toFixed(4),
          nativeDelta: nativeTotal.minus(line.nativeUnitsTotal).toFixed(4),
          costUsd: nextCost.toFixed(4),
          costUsdDelta: delta.toFixed(4),
        });
      }
      if (
        line.source === 'External' &&
        quantity !== line.quantity &&
        line.hasExternalCodes &&
        draft.codes === undefined
      )
        fail('Changing the quantity of a coded line requires the replacement codes');
      if (draft.codes !== undefined) {
        if (line.source !== 'External') fail('Only card lines carry codes');
        if (draft.codes.length !== quantity) fail('Codes count must equal the line quantity');
      }
      let sellUnitUsd: string | null = null;
      let sellTotalUsd: string | null = null;
      let sellTotal: string | null = null;
      if (draft.sellUnitUsd !== undefined) {
        const unit = amount(draft.sellUnitUsd, 4);
        sellUnitUsd = unit.toFixed(4);
        sellTotalUsd = unit.times(quantity).toFixed(4);
        if (state.saleCurrency === 'USD') {
          sellTotal = unit.times(quantity).toFixed(2);
        } else {
          if (!state.sellingRateSnapshot || new Decimal(state.sellingRateSnapshot).lte(0))
            fail('Original selling rate is missing', 409);
          sellTotal = unit.times(quantity).times(state.sellingRateSnapshot).toFixed(2);
        }
      }
      const changed =
        (draft.name !== undefined && draft.name.trim() !== (line.productName ?? '')) ||
        quantity !== line.quantity ||
        draft.codes !== undefined ||
        sellUnitUsd !== null ||
        (line.source === 'External' && draft.nativeUnitCost !== undefined);
      if (changed) oneOffChanged = true;
      oneOffChanges.push({
        lineId: line.id,
        name: draft.name !== undefined ? draft.name.trim() : null,
        quantity,
        sellUnitUsd,
        sellTotalUsd,
        sellTotal,
        codes: draft.codes ?? null,
      });
    }
  }
  if (cost.gte('100000000000000')) fail('Cost exceeds supported range');
  const priceChanged = !total.eq(state.totalSellPrice);
  const usdList =
    state.saleCurrency === 'USD'
      ? total.toFixed(4)
      : !priceChanged
        ? state.usdListTotal
        : state.sellingRateSnapshot && new Decimal(state.sellingRateSnapshot).gt(0)
          ? total.div(state.sellingRateSnapshot).toFixed(4)
          : total
              .times(state.pricingBasisUsd ?? state.usdListTotal)
              .div(state.pricingBasisTotal ?? state.totalSellPrice)
              .toFixed(4);
  if (!new Decimal(usdList).isFinite() || new Decimal(usdList).gte('100000000000000'))
    fail('Invalid original selling rate', 409);
  return {
    expectedStateToken: orderEditToken(state),
    totalSellPrice: total.toFixed(2),
    paidAmount: finalPaid.toFixed(2),
    remaining: remaining.toFixed(2),
    additionalPayment: payment.toFixed(2),
    refund: refund.toFixed(2),
    costUsdSnapshot: cost.toFixed(4),
    usdListTotal: usdList,
    needsCustomer: remaining.gt(0) && !name && !state.contactId,
    needsRefundConfirmation: refund.gt(0),
    paidDifferenceAllowed: allowed,
    changed:
      priceChanged ||
      oneOffChanged ||
      lineChanges.some((line) => !new Decimal(line.nativeDelta).isZero()),
    lineChanges,
    oneOffChanges,
  };
}

export async function loadOrderEditState(
  sql: Sql,
  id: string,
  locked = false,
): Promise<OrderEditState> {
  const hint = locked ? 'WITH (UPDLOCK,HOLDLOCK)' : '';
  const row = await sql.one<Omit<OrderEditState, 'lines' | 'payments' | 'debt'>>(
    `SELECT id,number,status,
    accounting_version accountingVersion, sale_currency saleCurrency,customer_name customerName,contact_id contactId,
    CONVERT(varchar(40),total_sell_price) totalSellPrice,CONVERT(varchar(40),paid_amount) paidAmount,
    CONVERT(varchar(40),cost_usd_snapshot) costUsdSnapshot,CONVERT(varchar(40),usd_list_total) usdListTotal,
    CONVERT(varchar(40),selling_rate_snapshot) sellingRateSnapshot,
    COALESCE((SELECT TOP(1) JSON_VALUE(before_json,'$.pricingBasisTotal') FROM dbo.order_adjustments WHERE order_id=@id ORDER BY CASE WHEN JSON_VALUE(before_json,'$.revision')=N'0' THEN 0 ELSE 1 END,TRY_CONVERT(int,JSON_VALUE(before_json,'$.revision')),created_at,id),CONVERT(varchar(40),total_sell_price)) pricingBasisTotal,
    COALESCE((SELECT TOP(1) JSON_VALUE(before_json,'$.pricingBasisUsd') FROM dbo.order_adjustments WHERE order_id=@id ORDER BY CASE WHEN JSON_VALUE(before_json,'$.revision')=N'0' THEN 0 ELSE 1 END,TRY_CONVERT(int,JSON_VALUE(before_json,'$.revision')),created_at,id),CONVERT(varchar(40),usd_list_total)) pricingBasisUsd,
    (SELECT COUNT(*) FROM dbo.order_adjustments WHERE order_id=@id) revision
    FROM dbo.orders ${hint} WHERE id=@id`,
    { id },
  );
  if (!row) throw new DomainError(ErrorCode.NOT_FOUND, 'Order not found', 404);
  const rawLines = await sql.query<EditLine>(
    `SELECT id,product_id productId,source,quantity,returned_quantity returnedQuantity,product_name_snapshot productName,purchase_asset_snapshot purchaseAssetSnapshot,
    CONVERT(varchar(40),native_units_total) nativeUnitsTotal,CONVERT(varchar(40),native_unit_cost_snapshot) nativeUnitCostSnapshot,CONVERT(varchar(40),usd_per_unit_snapshot) usdPerUnitSnapshot,
    CONVERT(varchar(40),line_cost_usd_snapshot) lineCostUsdSnapshot,CONVERT(varchar(40),sell_total_snapshot) sellTotalSnapshot,
    CONVERT(varchar(40),sell_unit_usd_snapshot) sellUnitUsdSnapshot,CONVERT(varchar(40),sell_total_usd_snapshot) sellTotalUsdSnapshot,
    CASE WHEN external_codes_cipher IS NULL THEN 0 ELSE 1 END hasExternalCodes,
    CASE WHEN product_id IS NULL THEN 1 ELSE 0 END isOneOff
    FROM dbo.order_lines ${hint} WHERE order_id=@id ORDER BY sort_order,id`,
    { id },
  );
  const lines = rawLines.map((line) => ({
    ...line,
    hasExternalCodes: Boolean(line.hasExternalCodes),
    isOneOff: Boolean(line.isOneOff),
  }));
  const payments = await sql.query<EditPayment>(
    `SELECT p.id,CONVERT(varchar(40),p.amount) amount,p.date,
    CONVERT(varchar(40),COALESCE(r.amount,0)) refunded,dp.id debtPaymentId
    FROM dbo.order_payments p ${hint}
    OUTER APPLY(SELECT SUM(amount) amount FROM dbo.order_payment_refunds WHERE payment_id=p.id) r
    LEFT JOIN dbo.debt_payments dp ON dp.order_payment_id=p.id
    WHERE p.order_id=@id ORDER BY p.date,p.id`,
    { id },
  );
  const debt = await sql.one<OrderEditState['debt']>(
    `SELECT id,status,CONVERT(varchar(40),principal) principal
    FROM dbo.debts ${hint} WHERE order_id=@id AND archived_at IS NULL`,
    { id },
  );
  return { ...row, lines, payments, debt };
}

export async function previewOrderEdit(db: Database, id: string, input: OrderEditInput) {
  const state = await loadOrderEditState(db, id);
  if (orderEditToken(state) !== input.expectedStateToken)
    fail('Order changed; refresh before editing', 409);
  return calculateOrderEdit(state, input, false);
}

async function reconcileDebt(
  sql: Sql,
  id: string,
  total: string,
  name: string | null,
  contactId: string | null,
  date: Date,
  create: boolean,
) {
  const payments = await sql.query<{ amount: string; linked: number }>(
    `SELECT
    CONVERT(varchar(40),p.amount-COALESCE(r.amount,0)) amount,
    CASE WHEN EXISTS(SELECT 1 FROM dbo.debt_payments d WHERE d.order_payment_id=p.id) THEN 1 ELSE 0 END linked
    FROM dbo.order_payments p OUTER APPLY(SELECT SUM(amount) amount FROM dbo.order_payment_refunds WHERE payment_id=p.id) r
    WHERE p.order_id=@id`,
    { id },
  );
  const unlinked = payments
    .filter((p) => !p.linked)
    .reduce((sum, p) => sum.plus(p.amount), new Decimal(0));
  const paid = payments
    .filter((p) => p.linked)
    .reduce((sum, p) => sum.plus(p.amount), new Decimal(0));
  const principal = Decimal.max(0, new Decimal(total).minus(unlinked));
  const remaining = principal.minus(paid);
  const status = remaining.lte(0) ? 'Settled' : paid.gt(0) ? 'PartiallyPaid' : 'Open';
  const debt = await sql.one<{ id: string }>(
    'SELECT id FROM dbo.debts WITH (UPDLOCK,HOLDLOCK) WHERE order_id=@id AND archived_at IS NULL',
    { id },
  );
  if (debt)
    await sql.exec('UPDATE dbo.debts SET principal=@principal,status=@status WHERE id=@id', {
      id: debt.id,
      principal: principal.toFixed(4),
      status,
    });
  else if (create && remaining.gt(0))
    await sql.exec(
      `INSERT INTO dbo.debts(id,direction,contact_id,person_name,principal,currency,date,status,order_id,notes)
    SELECT NEWID(),N'Lent',@contactId,@name,@principal,sale_currency,@date,@status,id,N'Order price adjustment' FROM dbo.orders WHERE id=@id`,
      { id, contactId, name: name || 'Customer', principal: principal.toFixed(4), date, status },
    );
}

function proportional(total: string, lines: EditLine[], places: number) {
  const weights = lines.map((line) => new Decimal(line.sellTotalSnapshot ?? '0'));
  let basis = weights.reduce((sum, n) => sum.plus(n), new Decimal(0));
  if (basis.isZero()) {
    lines.forEach((line, i) => {
      weights[i] = new Decimal(line.quantity);
    });
    basis = weights.reduce((sum, n) => sum.plus(n), new Decimal(0));
  }
  let left = new Decimal(total);
  return lines.map((_, i) => {
    const part =
      i === lines.length - 1
        ? left
        : Decimal.min(
            left,
            new Decimal(total).times(weights[i]!).div(basis).toDecimalPlaces(places),
          );
    left = left.minus(part);
    return part.toFixed(places);
  });
}

export async function editOrder(
  db: Database,
  wallets: WalletService,
  cipher: PinCipher,
  id: string,
  input: OrderEditInput,
  actor: Actor,
) {
  return db.transaction((tx) =>
    runFinancialOperation(
      tx,
      {
        operationId: input.operationId,
        kind: 'OrderEdit',
        canonicalPayload: { id: id.toLowerCase(), actor: actor.userId.toLowerCase(), ...input },
      },
      async () => {
        try {
          const state = await loadOrderEditState(tx, id, true);
          if (orderEditToken(state) !== input.expectedStateToken)
            fail('Order changed; refresh before editing', 409);
          const preview = calculateOrderEdit(state, input);
          if (!preview.changed) return { id, changed: false };
          const setup = await tx.one<{ cutover: Date; initialized: Date | null }>(
            `SELECT cutover_at cutover,initialized_at initialized FROM dbo.bookkeeping_state WHERE singleton_key=N'singleton'`,
          );
          if (!setup?.initialized)
            throw new DomainError(
              ErrorCode.BOOKKEEPING_SETUP_REQUIRED,
              'Set opening balances first',
              409,
            );
          const date = orderAdjustmentDate(input.date, setup.cutover);
          await tx.query(
            `SELECT asset FROM dbo.wallets WITH (UPDLOCK,HOLDLOCK) WHERE asset IN(N'CNY',N'EGP',N'HUAWEI') ORDER BY asset`,
          );
          const adjustmentId = randomUUID();
          await tx.exec(
            `INSERT INTO dbo.order_adjustments(id,operation_id,order_id,user_id,before_json,after_json,additional_payment,refund,created_at)
      VALUES(@adjustmentId,@operationId,@id,@userId,@before,@after,@payment,@refund,@date)`,
            {
              adjustmentId,
              operationId: input.operationId,
              id,
              userId: actor.userId,
              before: JSON.stringify(state),
              after: JSON.stringify(preview),
              payment: preview.additionalPayment,
              refund: preview.refund,
              date,
            },
          );
          // Restorations on one line fund increases on another in this transaction.
          for (const asset of ['CNY', 'HUAWEI']) {
            const delta = preview.lineChanges
              .filter((change) => change.asset === asset)
              .reduce((sum, change) => sum.plus(change.nativeDelta), new Decimal(0));
            if (delta.isZero()) continue;
            const wallet = await tx.one<{ balance: string }>(
              'SELECT CONVERT(varchar(40),balance) balance FROM dbo.wallets WHERE asset=@asset',
              { asset },
            );
            const balance = new Decimal(wallet?.balance ?? '0').minus(delta);
            if (balance.lt(0))
              throw new DomainError(
                ErrorCode.INSUFFICIENT_BALANCE,
                'Insufficient native wallet balance',
                400,
              );
            if (balance.gte('100000000000000')) fail('Wallet amount exceeds supported range');
            await tx.exec(
              'UPDATE dbo.wallets SET balance=@balance,version=version+1,updated_at=SYSUTCDATETIME() WHERE asset=@asset',
              { balance: balance.toFixed(4), asset },
            );
          }
          for (const change of preview.lineChanges) {
            const line = state.lines.find((row) => row.id === change.lineId)!;
            const delta = new Decimal(change.nativeDelta);
            if (delta.isZero()) continue;
            if (change.asset === 'USD') {
              const costDelta = new Decimal(change.costUsdDelta);
              if (!costDelta.isZero())
                await postCashEntry(tx, {
                  currency: 'USD',
                  type: costDelta.gt(0) ? 'expense' : 'income',
                  amount: costDelta.abs().toFixed(4),
                  date,
                  categoryId: await ensureCashCategory(
                    tx,
                    costDelta.gt(0) ? 'expense.order.purchase' : 'income.order.adjustment',
                    costDelta.gt(0) ? 'expense' : 'income',
                  ),
                  sourceKind: 'OrderCostAdjustment',
                  sourceId: id,
                  operationId: input.operationId,
                  effectKey: `cost-${line.id}`,
                  profitEligible: true,
                  note:
                    line.source === 'TopUp' ? 'Top-up cost correction' : 'Cards cost correction',
                });
            } else {
              await tx.exec(
                `INSERT INTO dbo.wallet_entries(id,operation_id,effect_key,asset,units,kind,order_id,order_line_id,rate_snapshot,income_eligible,created_at)
          VALUES(NEWID(),@op,@effect,@asset,@units,N'OrderCostAdjustment',@id,@line,@rate,0,@date)`,
                {
                  op: input.operationId,
                  effect: `cost-${line.id}`,
                  asset: change.asset,
                  units: delta.negated().toFixed(4),
                  id,
                  line: line.id,
                  rate: line.usdPerUnitSnapshot,
                  date,
                },
              );
            }
            await tx.exec(
              `UPDATE dbo.order_lines SET native_units_total=@native,native_unit_cost_snapshot=@nativeUnit,line_cost_usd_snapshot=@cost,unit_cost=@unit WHERE id=@line`,
              {
                line: line.id,
                native: change.nativeTotal,
                nativeUnit: new Decimal(change.nativeTotal).div(line.quantity).toFixed(4),
                cost: change.costUsd,
                unit: new Decimal(change.costUsd).div(line.quantity).toFixed(4),
              },
            );
          }
          let refundLeft = new Decimal(preview.refund);
          for (const payment of [...state.payments].reverse()) {
            if (refundLeft.isZero()) break;
            const refund = Decimal.min(
              refundLeft,
              new Decimal(payment.amount).minus(payment.refunded),
            );
            if (refund.lte(0)) continue;
            await tx.exec(
              `INSERT INTO dbo.order_payment_refunds(id,adjustment_id,payment_id,amount,created_at) VALUES(NEWID(),@adjustmentId,@payment,@amount,@date)`,
              { adjustmentId, payment: payment.id, amount: refund.toFixed(4), date },
            );
            refundLeft = refundLeft.minus(refund);
          }
          if (!refundLeft.isZero()) fail('Payment history does not cover refund', 409);
          if (new Decimal(preview.refund).gt(0)) {
            await postCashEntry(tx, {
              currency: state.saleCurrency,
              type: 'expense',
              amount: preview.refund,
              date,
              categoryId: await ensureCashCategory(tx, 'expense.order.refund', 'expense'),
              sourceKind: 'OrderRefund',
              sourceId: id,
              operationId: input.operationId,
              effectKey: 'refund',
              profitEligible: state.saleCurrency === 'USD',
              note: 'Confirmed price-edit refund',
            });
            if (state.saleCurrency === 'EGP') {
              await tx.exec(
                `INSERT INTO dbo.wallet_entries(id,operation_id,effect_key,asset,units,kind,order_id,income_eligible,created_at)
          VALUES(NEWID(),@op,N'refund',N'EGP',-CAST(@amount AS decimal(18,4)),N'OrderRefund',@id,0,@date)`,
                { amount: preview.refund, op: input.operationId, id, date },
              );
            }
          }
          const name = state.customerName?.trim() || input.customerName?.trim() || null;
          const beforeExtraPaid = new Decimal(state.paidAmount).minus(preview.refund);
          await tx.exec(
            `UPDATE dbo.orders SET total_sell_price=@total,paid_amount=@paid,cost_usd_snapshot=@cost,usd_list_total=@usd,
      customer_name=@name,status=@status WHERE id=@id`,
            {
              id,
              total: preview.totalSellPrice,
              paid: beforeExtraPaid.toFixed(2),
              cost: preview.costUsdSnapshot,
              usd: preview.usdListTotal,
              name,
              status: new Decimal(preview.totalSellPrice).gt(beforeExtraPaid)
                ? 'PartiallyPaid'
                : 'Completed',
            },
          );
          if (!new Decimal(state.totalSellPrice).eq(preview.totalSellPrice)) {
            // Task 7 §7.4: lines with an explicit one-off sell edit keep
            // their edited totals; only the remainder is redistributed.
            const explicitSell = new Map(
              preview.oneOffChanges
                .filter((change) => change.sellTotal !== null)
                .map((change) => [change.lineId, change]),
            );
            const otherLines = state.lines.filter((line) => !explicitSell.has(line.id));
            const explicitTotal = [...explicitSell.values()].reduce(
              (sum, change) => sum.plus(change.sellTotal!),
              new Decimal(0),
            );
            const explicitUsd = [...explicitSell.values()].reduce(
              (sum, change) => sum.plus(change.sellTotalUsd!),
              new Decimal(0),
            );
            const sells = proportional(
                new Decimal(preview.totalSellPrice).minus(explicitTotal).toFixed(2),
                otherLines,
                2,
              ),
              usd = proportional(
                new Decimal(preview.usdListTotal).minus(explicitUsd).toFixed(4),
                otherLines,
                4,
              );
            for (const [i, line] of otherLines.entries())
              await tx.exec(
                'UPDATE dbo.order_lines SET sell_total_snapshot=@sell,sell_total_usd_snapshot=@usd,sell_unit_usd_snapshot=@unit WHERE id=@line',
                {
                  line: line.id,
                  sell: sells[i]!,
                  usd: usd[i]!,
                  unit: new Decimal(usd[i]!).div(line.quantity).toFixed(4),
                },
              );
          }
          // Task 7 §7: apply one-off line edits (name, quantity, explicit
          // sell totals, replacement codes) after the money machinery.
          for (const change of preview.oneOffChanges) {
            const line = state.lines.find((row) => row.id === change.lineId)!;
            const costChange = preview.lineChanges.find(
              (entry) => entry.lineId === change.lineId,
            );
            const nativeTotal = costChange?.nativeTotal ?? line.nativeUnitsTotal;
            const lineCost = costChange?.costUsd ?? line.lineCostUsdSnapshot;
            await tx.exec(
              `UPDATE dbo.order_lines SET quantity=@quantity,
                 product_name_snapshot=COALESCE(@name, product_name_snapshot),
                 native_unit_cost_snapshot=@nativeUnit, unit_cost=@unitCost
               WHERE id=@line`,
              {
                line: line.id,
                quantity: change.quantity,
                name: change.name,
                nativeUnit: new Decimal(nativeTotal).div(change.quantity).toFixed(4),
                unitCost: new Decimal(lineCost).div(change.quantity).toFixed(4),
              },
            );
            if (change.sellTotal !== null && change.sellTotalUsd !== null && change.sellUnitUsd !== null)
              await tx.exec(
                `UPDATE dbo.order_lines SET sell_total_snapshot=@sell, sell_total_usd_snapshot=@usd, sell_unit_usd_snapshot=@unit WHERE id=@line`,
                {
                  line: line.id,
                  sell: change.sellTotal,
                  usd: change.sellTotalUsd,
                  unit: change.sellUnitUsd,
                },
              );
            if (change.codes !== null) {
              const encrypted = cipher.encrypt(JSON.stringify(change.codes));
              await tx.exec(
                `UPDATE dbo.order_lines SET external_codes_cipher=@cipher, external_codes_iv=@iv, external_codes_key_version=@keyVersion WHERE id=@line`,
                {
                  line: line.id,
                  cipher: encrypted.cipher,
                  iv: encrypted.iv,
                  keyVersion: encrypted.keyVersion,
                },
              );
            }
          }
          await reconcileDebt(
            tx,
            id,
            preview.totalSellPrice,
            name,
            state.contactId,
            date,
            new Decimal(preview.remaining).gt(0),
          );
          if (new Decimal(preview.additionalPayment).gt(0))
            await recordOrderReceipt(tx, wallets, {
              operationId: input.operationId,
              orderId: id,
              amount: preview.additionalPayment,
              date,
              note: 'Paid order-edit difference',
              initial: false,
              actor,
            });
          await reconcileDebt(tx, id, preview.totalSellPrice, name, state.contactId, date, false);
          await appendAudit(tx, {
            action: 'order.edit',
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: {
              orderId: id,
              adjustmentId,
              total: preview.totalSellPrice,
              refund: preview.refund,
            },
            createdAt: date,
          });
          return { id, adjustmentId, ...preview };
        } catch (error) {
          // This branch is entered only for an unclaimed command. The transaction rolls
          // back before the response; an uncertain client may safely unlock on this proof.
          if (error instanceof DomainError)
            throw new DomainError(error.errorCode, error.message, error.statusCode, {
              orderEditNotCommitted: true,
            });
          throw error;
        }
      },
    ),
  );
}
