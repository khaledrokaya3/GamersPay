import { Decimal } from '../../shared/money';
import { inList, type Sql } from '../../db/database';
import type {
  WalletAsset,
  WalletDaySummary,
  WalletEntryDto,
  WalletEntryPageDto,
  WalletOrderDetails,
} from '../../shared/commerce';

type DayEffect = {
  units: string;
  kind: string;
  usdEffect?: string;
  receivedAmount?: string;
  receivedCurrency?: string;
  receivedUsd?: string;
};
export function walletDayTotals(rows: DayEffect[]): WalletDaySummary {
  let result = new Decimal(0),
    usd = new Decimal(0),
    egp = new Decimal(0),
    egpUsd = new Decimal(0),
    unknown = new Decimal(0),
    units = new Decimal(0),
    purchases = new Decimal(0),
    cost = new Decimal(0);
  for (const row of rows) {
    units = units.plus(row.units);
    result = result.plus(row.usdEffect ?? 0);
    if (row.kind === 'Purchase') purchases = purchases.minus(row.usdEffect ?? 0);
    if (['Spend', 'OrderCostAdjustment', 'OrderReversal', 'OrderCost'].includes(row.kind))
      cost = cost.minus(row.usdEffect ?? 0);
    if (row.receivedCurrency === 'USD') usd = usd.plus(row.receivedAmount ?? 0);
    if (row.receivedCurrency === 'EGP') {
      egp = egp.plus(row.receivedAmount ?? 0);
      if (row.receivedUsd != null) egpUsd = egpUsd.plus(row.receivedUsd);
      else unknown = unknown.plus(row.receivedAmount ?? 0);
    }
  }
  return {
    resultUsd: result.toFixed(4),
    receivedUsd: usd.toFixed(4),
    receivedEgp: egp.toFixed(4),
    receivedEgpUsd: egpUsd.toFixed(4),
    unvaluedEgp: unknown.toFixed(4),
    nativeMovement: units.toFixed(4),
    procurementUsd: purchases.toFixed(4),
    orderCostUsd: cost.toFixed(4),
  };
}
export function allocateWalletAmount(
  amount: string,
  lines: { asset: string; weight: string }[],
): Record<string, string> {
  const grouped = new Map<string, Decimal>();
  for (const line of lines)
    grouped.set(line.asset, (grouped.get(line.asset) ?? new Decimal(0)).plus(line.weight));
  const entries = [...grouped].sort(([a], [b]) => a.localeCompare(b)),
    basis = entries.reduce((sum, [, weight]) => sum.plus(weight), new Decimal(0));
  const total = new Decimal(amount),
    sign = total.isNegative() ? -1 : 1;
  let left = total.abs();
  const output: Record<string, string> = {};
  entries.forEach(([asset, weight], i) => {
    const part =
      i === entries.length - 1
        ? left
        : basis.gt(0)
          ? total.abs().times(weight).div(basis).toDecimalPlaces(4, Decimal.ROUND_DOWN)
          : new Decimal(0);
    left = left.minus(part);
    output[asset] = part.times(sign).toFixed(4);
  });
  return output;
}
type Context = WalletOrderDetails & {
  rate: string | null;
  basisTotal: string;
  basisUsd: string;
  originalCost: string;
  weights: { asset: string; weight: string }[];
};
type BasisJson = {
  totalSellPrice?: string;
  usdListTotal?: string;
  costUsdSnapshot?: string;
  pricingBasisTotal?: string;
  pricingBasisUsd?: string;
  lines?: { id: string; purchaseAssetSnapshot: string; sellTotalSnapshot: string }[];
};
function basisJson(value: string | null): BasisJson {
  try {
    return value ? (JSON.parse(value) as BasisJson) : {};
  } catch {
    return {};
  }
}
async function contexts(sql: Sql, ids: string[]): Promise<Map<string, Context>> {
  const result = new Map<string, Context>();
  for (let offset = 0; offset < ids.length; offset += 200) {
    const bound = inList('order', ids.slice(offset, offset + 200));
    const orders = await sql.query<
      Omit<Context, 'lines' | 'weights'> & { originalJson: string | null }
    >(
      `SELECT o.id,o.number,o.customer_name customerName,o.status,o.sale_currency saleCurrency,
      CONVERT(varchar(40),o.total_sell_price) totalSellPrice,CONVERT(varchar(40),o.paid_amount) paidAmount,CONVERT(varchar(40),o.cost_usd_snapshot) costUsdSnapshot,
      CONVERT(varchar(40),o.selling_rate_snapshot) rate,CONVERT(varchar(40),o.total_sell_price) basisTotal,CONVERT(varchar(40),o.usd_list_total) basisUsd,
      CONVERT(varchar(40),o.cost_usd_snapshot) originalCost,(SELECT TOP(1) before_json FROM dbo.order_adjustments WHERE order_id=o.id ORDER BY CASE WHEN JSON_VALUE(before_json,'$.revision')=N'0' THEN 0 ELSE 1 END,TRY_CONVERT(int,JSON_VALUE(before_json,'$.revision')),created_at,id) originalJson
      FROM dbo.orders o WHERE o.id IN(${bound.clause})`,
      bound.params,
    );
    const lines = await sql.query<WalletOrderDetails['lines'][number] & { orderId: string }>(
      `SELECT l.id,l.order_id orderId,COALESCE(l.game_name_snapshot,g.name_en) gameName,
      COALESCE(l.subcategory_name_snapshot,s.name_en) subcategoryName,COALESCE(l.product_name_snapshot,p.name_en) productName,l.quantity,l.purchase_asset_snapshot asset,
      CONVERT(varchar(40),l.line_cost_usd_snapshot) costUsd,CONVERT(varchar(40),l.sell_total_snapshot) sellTotal,CONVERT(varchar(40),l.native_units_total) nativeUnits
      FROM dbo.order_lines l LEFT JOIN dbo.products p ON p.id=l.product_id LEFT JOIN dbo.subcategories s ON s.id=p.subcategory_id LEFT JOIN dbo.games g ON g.id=s.game_id
      WHERE l.order_id IN(${bound.clause}) ORDER BY l.sort_order,l.id`,
      bound.params,
    );
    for (const row of orders) {
      const original = basisJson(row.originalJson),
        own = lines.filter((line) => line.orderId.toLowerCase() === row.id.toLowerCase());
      const weights = own.map((line) => ({
        asset: line.asset,
        weight:
          original.lines?.find((old) => old.id.toLowerCase() === line.id.toLowerCase())
            ?.sellTotalSnapshot ??
          line.sellTotal ??
          '0',
      }));
      if (weights.every((line) => new Decimal(line.weight).isZero()))
        own.forEach((line, i) => {
          weights[i]!.weight = String(line.quantity);
        });
      result.set(row.id.toLowerCase(), {
        ...row,
        lines: own,
        weights,
        basisTotal: original.pricingBasisTotal ?? original.totalSellPrice ?? row.basisTotal,
        basisUsd: original.pricingBasisUsd ?? original.usdListTotal ?? row.basisUsd,
        originalCost: original.costUsdSnapshot ?? row.originalCost,
      });
    }
  }
  return result;
}
function usdEquivalent(amount: string, order: Context): string | undefined {
  if (order.saleCurrency === 'USD') return new Decimal(amount).toFixed(4);
  if (order.rate && new Decimal(order.rate).gt(0))
    return new Decimal(amount).div(order.rate).toFixed(4);
  return new Decimal(order.basisTotal).gt(0)
    ? new Decimal(amount).times(order.basisUsd).div(order.basisTotal).toFixed(4)
    : undefined;
}
function publicOrder(order: Context): WalletOrderDetails {
  const revenue = usdEquivalent(order.totalSellPrice, order);
  return {
    id: order.id,
    number: order.number,
    customerName: order.customerName,
    status: order.status,
    saleCurrency: order.saleCurrency,
    totalSellPrice: order.totalSellPrice,
    paidAmount: order.paidAmount,
    costUsdSnapshot: order.costUsdSnapshot,
    profitUsd:
      revenue == null ? null : new Decimal(revenue).minus(order.costUsdSnapshot).toFixed(4),
    lines: order.lines.map((line) => ({
      id: line.id,
      gameName: line.gameName,
      subcategoryName: line.subcategoryName,
      productName: line.productName,
      gameImageUrl: line.gameImageUrl,
      quantity: line.quantity,
      asset: line.asset,
      costUsd: line.costUsd,
      sellTotal: line.sellTotal,
      nativeUnits: line.nativeUnits,
      profitUsd:
        usdEquivalent(line.sellTotal, order) == null
          ? null
          : new Decimal(usdEquivalent(line.sellTotal, order)!).minus(line.costUsd).toFixed(4),
    })),
  };
}
export async function walletDailyEntries(
  sql: Sql,
  asset: WalletAsset,
  page: number,
  pageSize: number,
  sign: 'all' | 'positive' | 'negative',
  range: { from: Date; to: Date },
): Promise<WalletEntryPageDto> {
  const params = { asset, from: range.from, to: range.to };
  const rows = await sql.query<
    WalletEntryDto & {
      originalKind: string | null;
      originalRate: string | null;
      usdPaid: string | null;
    }
  >(
    `SELECT e.id,e.operation_id operationId,e.effect_key effectKey,e.asset,CONVERT(varchar(40),e.units) units,e.kind,
    e.order_id orderId,e.order_line_id orderLineId,e.payment_id paymentId,e.allocation_id allocationId,e.reversal_of reversalOf,
    CONVERT(varchar(40),e.rate_snapshot) rateSnapshot,e.income_eligible incomeEligible,CONVERT(varchar(35),e.created_at,127)+'Z' createdAt,
    original.kind originalKind,CONVERT(varchar(40),original.rate_snapshot) originalRate,
    CASE WHEN e.kind=N'ConversionDebit' THEN CONVERT(varchar(40),
      (SELECT COALESCE(SUM(a.usd_amount),0) FROM dbo.egp_allocations a WHERE a.debit_entry_id=e.id AND a.reversal_of IS NULL)) END originalUsdAmount,
    CASE WHEN e.kind=N'ConversionDebit' THEN CONVERT(varchar(40),
      (SELECT COALESCE(SUM(a.usd_amount),0) FROM dbo.egp_allocations a WHERE a.debit_entry_id=e.id AND a.reversal_of IS NOT NULL)) END correctedUsdAmount,
    CASE WHEN e.kind=N'ConversionDebit' THEN CONVERT(varchar(40),
      (SELECT COALESCE(SUM(CASE WHEN a.reversal_of IS NULL THEN a.usd_amount ELSE -a.usd_amount END),0) FROM dbo.egp_allocations a WHERE a.debit_entry_id=e.id)) END effectiveUsdAmount,
    (SELECT CONVERT(varchar(40),SUM(t.amount)) FROM dbo.transactions t WHERE t.source_kind=N'WalletPurchase' AND t.source_id=e.id AND t.voided_at IS NULL) usdPaid
    FROM dbo.wallet_entries e LEFT JOIN dbo.wallet_entries original ON original.id=e.reversal_of
    WHERE e.asset=@asset AND e.created_at>=@from AND e.created_at<@to ORDER BY e.created_at DESC,e.id DESC`,
    params,
  );
  const cash = await sql.query<{
    id: string;
    operationId: string;
    orderId: string;
    type: string;
    amount: string;
    currency: string;
    sourceKind: string;
    createdAt: string;
  }>(
    `SELECT t.id,t.operation_id operationId,o.id orderId,t.type,CONVERT(varchar(40),t.amount) amount,t.currency,
    COALESCE(original.source_kind,t.source_kind) sourceKind,CONVERT(varchar(35),t.date,127)+'Z' createdAt
    FROM dbo.transactions t LEFT JOIN dbo.transactions original ON original.id=t.reversal_of
    JOIN dbo.orders o ON o.id=COALESCE(original.source_id,t.source_id)
    WHERE t.date>=@from AND t.date<@to AND t.voided_at IS NULL AND o.accounting_version=2
    AND COALESCE(original.source_kind,t.source_kind) IN(N'OrderReceipt',N'OrderRefund')
    AND ((@asset=N'EGP' AND t.currency=N'EGP') OR (@asset<>N'EGP' AND EXISTS(SELECT 1 FROM dbo.order_lines l WHERE l.order_id=o.id AND l.purchase_asset_snapshot=@asset)))`,
    params,
  );
  const costOrders =
    asset === 'EGP'
      ? await sql.query<{
          id: string;
          createdAt: string;
          cancelledAt: string | null;
          currentCost: string;
        }>(
          `SELECT id,CONVERT(varchar(35),date,127)+'Z' createdAt,CONVERT(varchar(35),cancelled_at,127)+'Z' cancelledAt,CONVERT(varchar(40),cost_usd_snapshot) currentCost
    FROM dbo.orders WHERE sale_currency=N'EGP' AND accounting_version=2 AND ((date>=@from AND date<@to) OR (cancelled_at>=@from AND cancelled_at<@to))`,
          params,
        )
      : [];
  const adjustments =
    asset === 'EGP'
      ? await sql.query<{ id: string; orderId: string; createdAt: string; costDelta: string }>(
          `SELECT a.id,a.order_id orderId,CONVERT(varchar(35),a.created_at,127)+'Z' createdAt,
    CONVERT(varchar(40),CAST(JSON_VALUE(a.after_json,'$.costUsdSnapshot') AS decimal(18,4))-CAST(JSON_VALUE(a.before_json,'$.costUsdSnapshot') AS decimal(18,4))) costDelta
    FROM dbo.order_adjustments a JOIN dbo.orders o ON o.id=a.order_id WHERE o.sale_currency=N'EGP' AND a.created_at>=@from AND a.created_at<@to`,
          params,
        )
      : [];
  const ids = [
    ...new Set(
      [
        ...rows.map((row) => row.orderId),
        ...cash.map((row) => row.orderId),
        ...costOrders.map((row) => row.id),
        ...adjustments.map((row) => row.orderId),
      ].filter((id): id is string => !!id),
    ),
  ];
  const orders = await contexts(sql, ids),
    events: WalletEntryDto[] = [];
  for (const {
    originalKind,
    originalRate,
    usdPaid,
    originalUsdAmount,
    correctedUsdAmount,
    effectiveUsdAmount,
    ...row
  } of rows) {
    const context = row.orderId ? orders.get(row.orderId.toLowerCase()) : undefined;
    const event: WalletEntryDto = {
      ...row,
      ...(context ? { order: publicOrder(context) } : {}),
      ...(originalUsdAmount != null ? { originalUsdAmount } : {}),
      ...(correctedUsdAmount != null ? { correctedUsdAmount } : {}),
      ...(effectiveUsdAmount != null ? { effectiveUsdAmount } : {}),
    };
    if (row.kind === 'Purchase' && usdPaid != null)
      event.usdEffect = new Decimal(usdPaid).negated().toFixed(4);
    if (
      asset !== 'EGP' &&
      (['Spend', 'OrderCostAdjustment'].includes(row.kind) ||
        (row.kind === 'OrderReversal' &&
          ['Spend', 'OrderCostAdjustment'].includes(originalKind ?? '')))
    )
      event.usdEffect = new Decimal(row.units)
        .times(originalRate ?? row.rateSnapshot ?? '0')
        .toFixed(4);
    if (asset === 'EGP' && row.kind === 'BotDeposit') {
      event.receivedCurrency = 'EGP';
      event.receivedAmount = row.units;
    }
    events.push(event);
  }
  for (const row of cash) {
    const context = orders.get(row.orderId.toLowerCase());
    if (!context) continue;
    const gross = new Decimal(row.amount).times(row.type === 'income' ? 1 : -1).toFixed(4);
    const share =
      asset === 'EGP' ? gross : (allocateWalletAmount(gross, context.weights)[asset] ?? '0');
    if (new Decimal(share).isZero()) continue;
    const usd = usdEquivalent(share, context),
      isRefund = row.sourceKind === 'OrderRefund';
    // EGP physical receipts/refunds already exist in the ledger; retain only the
    // virtual zero-unit cash effect for totals and attach it to the matching row.
    const kind = isRefund
      ? row.type === 'expense'
        ? 'CustomerRefund'
        : 'CustomerRefundReversal'
      : row.type === 'income'
        ? 'CustomerPayment'
        : 'CustomerPaymentReversal';
    const virtual: WalletEntryDto = {
      id: `cash-${row.id}`,
      operationId: row.operationId,
      effectKey: 'receipt-display',
      asset,
      units: '0',
      kind,
      orderId: row.orderId,
      orderLineId: null,
      paymentId: null,
      allocationId: null,
      reversalOf: null,
      rateSnapshot: context.rate,
      incomeEligible: false,
      createdAt: row.createdAt,
      order: publicOrder(context),
      receivedAmount: share,
      receivedCurrency: row.currency,
      receivedUsd: usd,
      usdEffect: usd,
    };
    events.push(virtual);
  }
  if (asset === 'EGP') {
    const costEvent = (id: string, orderId: string, date: string, amount: string) => {
      if (new Decimal(amount).isZero()) return;
      const context = orders.get(orderId.toLowerCase());
      events.push({
        id,
        operationId: id,
        effectKey: 'cost-display',
        asset,
        units: '0',
        kind: 'OrderCost',
        orderId,
        orderLineId: null,
        paymentId: null,
        allocationId: null,
        reversalOf: null,
        rateSnapshot: null,
        incomeEligible: false,
        createdAt: date,
        order: context ? publicOrder(context) : undefined,
        usdEffect: new Decimal(amount).negated().toFixed(4),
      });
    };
    for (const row of costOrders) {
      const order = orders.get(row.id.toLowerCase());
      if (!order) continue;
      const date = new Date(row.createdAt);
      if (date >= range.from && date < range.to)
        costEvent(`cost-${row.id}`, row.id, row.createdAt, order.originalCost);
      if (row.cancelledAt) {
        const cancelled = new Date(row.cancelledAt);
        if (cancelled >= range.from && cancelled < range.to)
          costEvent(
            `cancel-cost-${row.id}`,
            row.id,
            row.cancelledAt,
            new Decimal(row.currentCost).negated().toFixed(4),
          );
      }
    }
    for (const row of adjustments)
      costEvent(`adjust-cost-${row.id}`, row.orderId, row.createdAt, row.costDelta);
  }
  const summary = walletDayTotals(events);
  // Cash, physical units and order costs remain separate accounting effects,
  // but movements for the same order are consolidated into a single card.
  // Totals above are computed before merging.
  const orderGroups = new Map<string, WalletEntryDto[]>();
  const standalone: WalletEntryDto[] = [];

  for (const event of events) {
    if (event.orderId) {
      const key = event.orderId.toLowerCase();
      const list = orderGroups.get(key) ?? [];
      list.push(event);
      orderGroups.set(key, list);
    } else {
      standalone.push(event);
    }
  }

  const combined: WalletEntryDto[] = [...standalone];

  for (const [, group] of orderGroups) {
    const first = group[0];
    if (!first) continue;
    if (group.length === 1) {
      combined.push(first);
      continue;
    }

    const physical = group.find(
      (e) =>
        !e.id.startsWith('cash-') &&
        !e.id.startsWith('cost-') &&
        !e.id.startsWith('cancel-cost-') &&
        !e.id.startsWith('adjust-cost-'),
    );
    const base = physical ?? group.find((e) => e.id.startsWith('cash-')) ?? first;
    const primary: WalletEntryDto = { ...base };

    for (const e of group) {
      if (e === base) continue;

      if (!new Decimal(e.units).isZero()) {
        primary.units = new Decimal(primary.units)
          .plus(e.units)
          .toFixed(asset === 'HUAWEI' ? 0 : 4);
      }
      if (e.receivedAmount != null) {
        primary.receivedAmount = new Decimal(primary.receivedAmount ?? 0)
          .plus(e.receivedAmount)
          .toFixed(4);
        if (!primary.receivedCurrency) {
          primary.receivedCurrency = e.receivedCurrency;
        }
      }
      if (e.receivedUsd != null) {
        primary.receivedUsd = new Decimal(primary.receivedUsd ?? 0).plus(e.receivedUsd).toFixed(4);
      }
      if (e.usdEffect != null) {
        primary.usdEffect = new Decimal(primary.usdEffect ?? 0).plus(e.usdEffect).toFixed(4);
      }
      if (e.createdAt > primary.createdAt) {
        primary.createdAt = e.createdAt;
      }
      if (!primary.order && e.order) {
        primary.order = e.order;
      }
    }

    combined.push(primary);
  }
  const filtered = combined
    .filter((row) => {
      const direction = new Decimal(
        !new Decimal(row.units).isZero() ? row.units : (row.receivedAmount ?? row.usdEffect ?? '0'),
      );
      return sign === 'all' || (sign === 'positive' ? direction.gt(0) : direction.lt(0));
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const validPage = Math.max(1, page),
    size = Math.min(100, Math.max(1, pageSize));
  return {
    rows: filtered.slice((validPage - 1) * size, validPage * size),
    total: filtered.length,
    page: validPage,
    pageSize: size,
    summary,
  };
}
