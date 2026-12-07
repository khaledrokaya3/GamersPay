import Decimal from 'decimal.js';
import {
  cairoDayKey,
  cairoDayStart,
  calculateProfit,
  debtBalance,
  parseMoney,
  toStorageString,
} from '../../shared';
import type { Database } from '../../db/database';
import { orderPaymentRefundsSql } from '../orders/order-payment-balances';

type Line = {
  productId: string;
  productName: string;
  source: string;
  quantity: number;
  returnedQuantity: number;
  unitCost: string;
  pins: { costSnapshot: string; returnedAt: Date | null }[];
};

type LoadedOrder = {
  id: string;
  date: Date;
  totalSellPrice: string;
  refundedAmount: string;
  lines: Line[];
};

export type CashReportEntry = {
  type: string;
  amount: string;
  currency: string;
  accountingVersion: number;
  profitEligible: boolean;
  sourceKind: string;
  date: Date;
};

export function summarizeCashEntries(entries: CashReportEntry[]) {
  let income = parseMoney('0');
  let expenses = parseMoney('0');
  for (const entry of entries) {
    if (entry.currency !== 'USD' || entry.accountingVersion !== 2 || !entry.profitEligible)
      continue;
    if (entry.type === 'income') income = income.plus(entry.amount);
    if (entry.type === 'expense') expenses = expenses.plus(entry.amount);
  }
  return {
    usdIncome: toStorageString(income),
    usdExpenses: toStorageString(expenses),
    netCashProfitUsd: toStorageString(income.minus(expenses)),
  };
}

/**
 * Source kinds that never move USD cash, excluded from the net profit/loss
 * cash-movement total: opening balances recorded at the bookkeeping cutover,
 * and investment gain/loss realizations (gain/loss-only amounts posted
 * without a wallet movement).
 */
const NET_CASH_EXCLUDED_SOURCE_KINDS = new Set(['OpeningCapital', 'InvestmentRealization']);

/**
 * Net profit/loss on a pure USD cash-movement basis: every v2 ledger entry in
 * USD counts by its type, regardless of profit eligibility. Unlike
 * summarizeCashEntries this deliberately includes debt principal and
 * repayment movements, personal entries, and the non-profit-eligible portion
 * of EGP-to-USD conversion receipts, because all of them move USD cash.
 * EGP/CNY entries never count; EGP reaches the total only through the USD
 * income leg of an EGP-to-USD conversion (source kind FxConversion).
 */
export function summarizeNetCashEntries(entries: CashReportEntry[]) {
  let inflows = parseMoney('0');
  let outflows = parseMoney('0');
  for (const entry of entries) {
    if (entry.currency !== 'USD' || entry.accountingVersion !== 2) continue;
    if (NET_CASH_EXCLUDED_SOURCE_KINDS.has(entry.sourceKind)) continue;
    if (entry.type === 'income') inflows = inflows.plus(entry.amount);
    if (entry.type === 'expense') outflows = outflows.plus(entry.amount);
  }
  return {
    inflowsUsd: toStorageString(inflows),
    outflowsUsd: toStorageString(outflows),
    netUsd: toStorageString(inflows.minus(outflows)),
  };
}

export class ReportsService {
  constructor(
    private readonly db: Database,
    private readonly openBot: (() => Promise<Database>) | null = null,
  ) {}

  async dashboard(from: Date, to: Date, todayFrom?: Date, todayTo?: Date) {
    const state = await this.db.one<{ cutoverAt: Date }>(
      `SELECT cutover_at AS cutoverAt FROM bookkeeping_state WHERE singleton_key = N'singleton'`,
    );
    const cutoverAt = state?.cutoverAt ?? null;
    const span = to.getTime() - from.getTime();
    const previousFrom = new Date(from.getTime() - span - 1);
    const previousTo = new Date(from.getTime() - 1);
    const effectiveFrom = (start: Date) => (cutoverAt && start < cutoverAt ? cutoverAt : start);
    // Net profit/loss "today" always means the current Africa/Cairo day,
    // computed server-side regardless of the requested period or the
    // client-supplied today bounds. A Cairo day lasts 23-25 hours, so
    // +30h from its start always lands inside the next Cairo day.
    const cairoTodayFrom = cairoDayStart(new Date());
    const cairoTodayTo = new Date(
      cairoDayStart(new Date(cairoTodayFrom.getTime() + 30 * 60 * 60 * 1000)).getTime() - 1,
    );
    const [currentEntries, previousEntries, todayEntries, currentMargin, previousMargin, netTodayEntries] =
      await Promise.all([
        this.cashEntries(effectiveFrom(from), to),
        this.cashEntries(effectiveFrom(previousFrom), previousTo),
        todayFrom && todayTo
          ? this.cashEntries(effectiveFrom(todayFrom), todayTo)
          : Promise.resolve(null),
        this.informationalMargin(effectiveFrom(from), to),
        this.informationalMargin(effectiveFrom(previousFrom), previousTo),
        this.cashEntries(effectiveFrom(cairoTodayFrom), cairoTodayTo),
      ]);
    const legacyTo = cutoverAt ? new Date(Math.min(to.getTime(), cutoverAt.getTime() - 1)) : to;
    const legacyPreviousTo = cutoverAt
      ? new Date(Math.min(previousTo.getTime(), cutoverAt.getTime() - 1))
      : previousTo;
    const legacy =
      from <= legacyTo || previousFrom <= legacyPreviousTo
        ? {
            from: from.toISOString(),
            to: legacyTo.toISOString(),
            current: await this.legacyTotals(from, legacyTo),
            previous: await this.legacyTotals(previousFrom, legacyPreviousTo),
            series: await this.legacySeries(from, legacyTo),
            cashflow: await this.legacyCashflow(legacyTo),
          }
        : null;
    const current = { ...summarizeCashEntries(currentEntries), estimatedMarginUsd: currentMargin };
    const previous = {
      ...summarizeCashEntries(previousEntries),
      estimatedMarginUsd: previousMargin,
    };
    return {
      accountingVersion: 2,
      cutoverAt: cutoverAt?.toISOString() ?? null,
      current,
      previous,
      today: todayEntries ? summarizeCashEntries(todayEntries) : null,
      netProfit: {
        current: summarizeNetCashEntries(currentEntries),
        today: summarizeNetCashEntries(netTodayEntries),
      },
      previousAvailable: cutoverAt !== null && previousTo >= cutoverAt,
      estimatedMarginUsd: currentMargin,
      series: this.cashSeries(currentEntries),
      legacy,
      view: 'cashProfit' as const,
    };
  }

  async full(from: Date, to: Date, todayFrom?: Date, todayTo?: Date) {
    const dash = await this.dashboard(from, to, todayFrom, todayTo);
    const cashFrom =
      dash.cutoverAt && from < new Date(dash.cutoverAt) ? new Date(dash.cutoverAt) : from;
    const [trading, transactions, debts, pins, wallets, botStock] = await Promise.all([
      this.tradingBetween(cashFrom, to),
      this.cashEntries(cashFrom, to),
      this.openDebts(),
      this.stockPins(),
      this.currentWallets(),
      this.botStock(),
    ]);
    const expenseByCategory = new Map<
      string,
      { name: string; amount: ReturnType<typeof parseMoney> }
    >();
    for (const tx of transactions.filter(
      (item) =>
        item.type === 'expense' &&
        item.currency === 'USD' &&
        item.accountingVersion === 2 &&
        item.profitEligible,
    )) {
      const row = expenseByCategory.get(tx.categoryId) ?? {
        name: tx.categoryName,
        amount: parseMoney('0'),
      };
      row.amount = row.amount.plus(tx.amount);
      expenseByCategory.set(tx.categoryId, row);
    }
    return {
      ...dash,
      wallets,
      botStock,
      trading,
      sourceMix: {
        stockUnits: trading
          .filter((row) => row.source === 'Stock')
          .reduce((sum, row) => sum + row.units, 0),
        externalUnits: trading
          .filter((row) => row.source === 'External')
          .reduce((sum, row) => sum + row.units, 0),
        topUpUnits: trading
          .filter((row) => row.source === 'TopUp')
          .reduce((sum, row) => sum + row.units, 0),
      },
      expenses: [...expenseByCategory.values()].map((row) => ({
        name: row.name,
        amount: toStorageString(row.amount),
      })),
      debts: this.debtReport(debts),
      inventory: {
        count: pins.length + botStock.count,
        value: toStorageString(
          pins
            .reduce((sum, pin) => sum.plus(pin.costPrice), parseMoney('0'))
            .plus(botStock.valueUsd),
        ),
      },
      cashflow: this.cashflowByCurrency(transactions),
      viewNote:
        'USD cash profit uses eligible cash entries. Trading margin is informational. Legacy profit is separate.',
    };
  }

  private debtReport(
    debts: {
      direction: string;
      personName: string;
      principal: string;
      status: string;
      dueDate: Date | null;
      payments: { amount: string }[];
      orderId: string | null;
      currency: string;
    }[],
  ) {
    const byCurrency: Record<string, { lent: string; borrowed: string }> = {
      USD: { lent: '0.0000', borrowed: '0.0000' },
      CNY: { lent: '0.0000', borrowed: '0.0000' },
      EGP: { lent: '0.0000', borrowed: '0.0000' },
    };
    const people = [];
    for (const debt of debts) {
      if (debt.status === 'WrittenOff' || debt.status === 'Cancelled') continue;
      const balance = debtBalance(
        debt.principal,
        debt.payments.map((payment) => payment.amount),
      );
      if (balance.status === 'Settled') continue;
      const totals = byCurrency[debt.currency];
      if (!totals) continue;
      const direction = debt.direction === 'Borrowed' ? 'borrowed' : 'lent';
      totals[direction] = toStorageString(parseMoney(totals[direction]).plus(balance.remaining));
      people.push({
        name: debt.personName,
        remaining: balance.remaining,
        direction: debt.direction,
        currency: debt.currency,
        orderId: debt.orderId,
        dueDate: debt.dueDate?.toISOString() ?? null,
      });
    }
    return { lent: byCurrency.USD!.lent, borrowed: byCurrency.USD!.borrowed, byCurrency, people };
  }

  private async legacyTotals(from: Date, to: Date) {
    const [orders, transactions] = await Promise.all([
      this.ordersBetween(from, to),
      this.transactionsBetween(from, to),
    ]);
    let revenue = parseMoney('0');
    let cost = parseMoney('0');
    for (const order of orders) {
      const profit = calculateProfit({
        stockCosts: order.lines.flatMap((line) =>
          line.pins.filter((pin) => !pin.returnedAt).map((pin) => pin.costSnapshot),
        ),
        externalLines: order.lines
          .filter((line) => line.source === 'External')
          .map((line) => ({
            quantity: line.quantity - line.returnedQuantity,
            unitCost: line.unitCost,
          })),
        totalSellPrice: order.totalSellPrice,
        refundedAmount: order.refundedAmount,
      });
      revenue = revenue.plus(profit.netSellPrice);
      cost = cost.plus(profit.totalCost);
    }
    const tradingProfit = revenue.minus(cost);
    const otherIncome = transactions
      .filter((tx) => tx.type === 'income')
      .reduce((sum, tx) => sum.plus(tx.amount), parseMoney('0'));
    const expenses = transactions
      .filter((tx) => tx.type === 'expense')
      .reduce((sum, tx) => sum.plus(tx.amount), parseMoney('0'));
    return {
      revenue: toStorageString(revenue),
      cost: toStorageString(cost),
      tradingProfit: toStorageString(tradingProfit),
      otherIncome: toStorageString(otherIncome),
      expenses: toStorageString(expenses),
      netProfit: toStorageString(tradingProfit.plus(otherIncome).minus(expenses)),
    };
  }

  private async legacySeries(from: Date, to: Date) {
    const [orders, transactions] = await Promise.all([
      this.ordersBetween(from, to),
      this.transactionsBetween(from, to),
    ]);
    const buckets = new Map<
      string,
      {
        revenue: ReturnType<typeof parseMoney>;
        cost: ReturnType<typeof parseMoney>;
        income: ReturnType<typeof parseMoney>;
        expense: ReturnType<typeof parseMoney>;
      }
    >();
    const bucket = (date: Date) => {
      const key = cairoDayKey(date);
      const row = buckets.get(key) ?? {
        revenue: parseMoney('0'),
        cost: parseMoney('0'),
        income: parseMoney('0'),
        expense: parseMoney('0'),
      };
      buckets.set(key, row);
      return row;
    };
    for (const order of orders) {
      const row = bucket(order.date);
      const profit = calculateProfit({
        stockCosts: order.lines.flatMap((line) =>
          line.pins.filter((pin) => !pin.returnedAt).map((pin) => pin.costSnapshot),
        ),
        externalLines: order.lines
          .filter((line) => line.source === 'External')
          .map((line) => ({
            quantity: line.quantity - line.returnedQuantity,
            unitCost: line.unitCost,
          })),
        totalSellPrice: order.totalSellPrice,
        refundedAmount: order.refundedAmount,
      });
      row.revenue = row.revenue.plus(profit.netSellPrice);
      row.cost = row.cost.plus(profit.totalCost);
    }
    for (const tx of transactions) {
      const row = bucket(tx.date);
      if (tx.type === 'income') row.income = row.income.plus(tx.amount);
      else row.expense = row.expense.plus(tx.amount);
    }
    let cumulative = parseMoney('0');
    return [...buckets.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, row]) => {
        const profit = row.revenue.minus(row.cost).plus(row.income).minus(row.expense);
        cumulative = cumulative.plus(profit);
        return {
          date,
          revenue: toStorageString(row.revenue),
          cost: toStorageString(row.cost),
          income: toStorageString(row.income),
          expense: toStorageString(row.expense),
          profit: toStorageString(profit),
          cumulative: toStorageString(cumulative),
        };
      });
  }

  private cashSeries(entries: CashReportEntry[]) {
    const byDay = new Map<string, CashReportEntry[]>();
    for (const entry of entries) {
      const date = cairoDayKey(entry.date);
      const bucket = byDay.get(date) ?? [];
      bucket.push(entry);
      byDay.set(date, bucket);
    }
    let cumulative = parseMoney('0');
    return [...byDay]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, rows]) => {
        const summary = summarizeCashEntries(rows);
        cumulative = cumulative.plus(summary.netCashProfitUsd);
        return { date, ...summary, cumulative: toStorageString(cumulative) };
      });
  }

  private async legacyCashflow(to: Date) {
    const [payments, transactions, pins] = await Promise.all([
      this.db.query<{ date: Date; amount: string }>(
        `SELECT p.date, CONVERT(varchar(40), p.amount) AS amount FROM order_payments p
         JOIN orders o ON o.id = p.order_id WHERE o.accounting_version = 1 AND o.status <> N'Cancelled'
           AND p.currency = N'USD' AND p.date <= @to`,
        { to },
      ),
      this.transactionsBetween(new Date('0001-01-01T00:00:00Z'), to),
      this.db.query<{ addedAt: Date; costPrice: string }>(
        `SELECT added_at AS addedAt, CONVERT(varchar(40), cost_price) AS costPrice FROM pins
         WHERE added_at <= @to AND removed_at IS NULL`,
        { to },
      ),
    ]);
    const events = [
      ...payments.map((row) => ({ date: row.date, in: row.amount, out: '0.0000' })),
      ...transactions.map((row) => ({
        date: row.date,
        in: row.type === 'income' ? row.amount : '0.0000',
        out: row.type === 'expense' ? row.amount : '0.0000',
      })),
      ...pins.map((row) => ({ date: row.addedAt, in: '0.0000', out: row.costPrice })),
    ].sort((a, b) => a.date.getTime() - b.date.getTime());
    let balance = parseMoney('0');
    return events.map((event) => {
      balance = balance.plus(event.in).minus(event.out);
      return {
        ...event,
        date: cairoDayKey(event.date),
        balance: toStorageString(balance),
      };
    });
  }

  private cashflowByCurrency(entries: CashReportEntry[]) {
    const balances = new Map<string, ReturnType<typeof parseMoney>>();
    const byCurrency: Record<string, { date: string; in: string; out: string; balance: string }[]> =
      { USD: [], CNY: [], EGP: [] };
    for (const entry of [...entries].sort((a, b) => a.date.getTime() - b.date.getTime())) {
      const balance = (balances.get(entry.currency) ?? parseMoney('0')).plus(
        entry.type === 'income' ? entry.amount : parseMoney(entry.amount).negated(),
      );
      balances.set(entry.currency, balance);
      const rows = byCurrency[entry.currency] ?? [];
      rows.push({
        date: entry.date.toISOString(),
        in: entry.type === 'income' ? entry.amount : '0.0000',
        out: entry.type === 'expense' ? entry.amount : '0.0000',
        balance: toStorageString(balance),
      });
      byCurrency[entry.currency] = rows;
    }
    return { byCurrency, balanceBasis: 'periodNetMovement' as const };
  }

  private cashEntries(from: Date, to: Date) {
    return this.db.query<CashReportEntry & { categoryId: string; categoryName: string }>(
      `SELECT t.type, CONVERT(varchar(40), t.amount) AS amount, t.date, t.currency,
              t.accounting_version AS accountingVersion, t.profit_eligible AS profitEligible,
              ISNULL(t.source_kind, N'Manual') AS sourceKind,
              t.category_id AS categoryId, c.name_en AS categoryName
       FROM transactions t JOIN categories c ON c.id = t.category_id
       WHERE t.voided_at IS NULL AND t.date >= @from AND t.date <= @to ORDER BY t.date, t.id`,
      { from, to },
    );
  }

  private async informationalMargin(from: Date, to: Date) {
    const row = await this.db.one<{ margin: string }>(
      `SELECT CONVERT(varchar(40), ISNULL(SUM((CASE WHEN sale_currency=N'USD' THEN total_sell_price ELSE usd_list_total END) - cost_usd_snapshot), 0)) AS margin
       FROM orders WHERE accounting_version = 2 AND status <> N'Cancelled' AND date >= @from AND date <= @to`,
      { from, to },
    );
    return row?.margin ?? '0.0000';
  }

  private tradingBetween(from: Date, to: Date) {
    return this.db.query<{
      id: string;
      name: string;
      source: string;
      units: number;
      cost: string;
      revenue: string;
    }>(
      `SELECT l.product_id AS id, COALESCE(l.product_name_snapshot, p.name_en) AS name, l.source,
              SUM(l.quantity) AS units, CONVERT(varchar(40), SUM(l.line_cost_usd_snapshot)) AS cost,
              CONVERT(varchar(40), SUM(COALESCE(l.sell_total_usd_snapshot,CASE WHEN o.sale_currency=N'USD' THEN l.sell_total_snapshot ELSE l.sell_unit_usd_snapshot * l.quantity END))) AS revenue
       FROM order_lines l JOIN orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id
       WHERE o.accounting_version = 2 AND o.status <> N'Cancelled' AND o.date >= @from AND o.date <= @to
       GROUP BY l.product_id, COALESCE(l.product_name_snapshot, p.name_en), l.source`,
      { from, to },
    );
  }

  private async currentWallets() {
    const rows = await this.db.query<{
      asset: string;
      balance: string;
      usdPerUnit: string | null;
      version: number;
    }>(
      `SELECT asset, CONVERT(varchar(40), balance) AS balance, CONVERT(varchar(40), usd_per_unit) AS usdPerUnit, version FROM wallets ORDER BY asset`,
    );
    return rows.map((row) => ({
      ...row,
      valuationUsd:
        row.asset !== 'EGP' && row.usdPerUnit
          ? toStorageString(parseMoney(row.balance).times(row.usdPerUnit))
          : null,
    }));
  }

  private async ordersBetween(from: Date, to: Date): Promise<LoadedOrder[]> {
    const orders = await this.db.query<Omit<LoadedOrder, 'lines'>>(
      `SELECT id, date, CONVERT(varchar(40), total_sell_price) AS totalSellPrice, CONVERT(varchar(40), refunded_amount) AS refundedAmount
       FROM orders WHERE accounting_version = 1 AND date >= @from AND date <= @to AND status <> N'Cancelled'`,
      { from, to },
    );
    return this.attachLines(orders);
  }

  private async attachLines(orders: Omit<LoadedOrder, 'lines'>[]): Promise<LoadedOrder[]> {
    if (orders.length === 0) return [];
    if (orders.length > 500) {
      const result: LoadedOrder[] = [];
      for (let start = 0; start < orders.length; start += 500)
        result.push(...(await this.attachLines(orders.slice(start, start + 500))));
      return result;
    }
    const params = Object.fromEntries(orders.map((order, index) => [`o${index}`, order.id]));
    const clause = orders.map((_, index) => `@o${index}`).join(', ');
    const lines = await this.db.query<{
      id: string;
      orderId: string;
      productId: string;
      productName: string;
      source: string;
      quantity: number;
      returnedQuantity: number;
      unitCost: string;
    }>(
      `SELECT l.id, l.order_id AS orderId, l.product_id AS productId, p.name_en AS productName, l.source, l.quantity,
              l.returned_quantity AS returnedQuantity, CONVERT(varchar(40), l.unit_cost) AS unitCost
       FROM order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id IN (${clause})`,
      params,
    );
    const pins = lines.length
      ? await this.db.query<{ orderLineId: string; costSnapshot: string; returnedAt: Date | null }>(
          `SELECT lp.order_line_id AS orderLineId, CONVERT(varchar(40), lp.cost_snapshot) AS costSnapshot, lp.returned_at AS returnedAt
           FROM order_line_pins lp JOIN order_lines l ON l.id = lp.order_line_id WHERE l.order_id IN (${clause})`,
          params,
        )
      : [];
    return orders.map((order) => ({
      ...order,
      lines: lines
        .filter((line) => line.orderId === order.id)
        .map((line) => ({ ...line, pins: pins.filter((pin) => pin.orderLineId === line.id) })),
    }));
  }

  private transactionsBetween(from: Date, to: Date) {
    return this.db.query<{
      type: string;
      amount: string;
      date: Date;
      categoryId: string;
      categoryName: string;
    }>(
      `SELECT t.type, CONVERT(varchar(40), t.amount) AS amount, t.date, t.category_id AS categoryId, c.name_en AS categoryName
       FROM transactions t JOIN categories c ON c.id = t.category_id
       WHERE t.voided_at IS NULL AND t.accounting_version = 1 AND t.source_kind = N'Manual'
         AND t.currency = N'USD' AND t.date >= @from AND t.date <= @to`,
      { from, to },
    );
  }

  private async openDebts(withoutOrder = false) {
    const debts = await this.db.query<{
      id: string;
      direction: string;
      personName: string;
      principal: string;
      status: string;
      dueDate: Date | null;
      orderId: string | null;
      currency: string;
      date: Date;
    }>(
      `SELECT id, direction, person_name AS personName, CONVERT(varchar(40), principal) AS principal, status, due_date AS dueDate, order_id AS orderId, date, currency
       FROM debts WHERE archived_at IS NULL AND cancelled_at IS NULL AND ISNULL(is_personal, 0) = 0 ${withoutOrder ? 'AND order_id IS NULL' : ''}`,
    );
    if (debts.length === 0) return [];
    const payments = await this.db.query<{ debtId: string; amount: string; date: Date }>(
      `SELECT p.debt_id AS debtId, CONVERT(varchar(40),p.amount-COALESCE(r.refundAmount,0)) AS amount,p.date FROM debt_payments p
       LEFT JOIN ${orderPaymentRefundsSql} r ON r.payment_id=p.order_payment_id
       WHERE debt_id IN (SELECT id FROM debts WHERE archived_at IS NULL AND cancelled_at IS NULL AND ISNULL(is_personal, 0) = 0 ${withoutOrder ? 'AND order_id IS NULL' : ''})`,
    );
    return debts.map((debt) => ({
      ...debt,
      payments: payments.filter((payment) => payment.debtId === debt.id),
    }));
  }

  private async botStock(): Promise<{ count: number; valueUsd: ReturnType<typeof parseMoney> }> {
    if (!this.openBot) {
      return { count: 0, valueUsd: parseMoney('0') };
    }
    if (this.openBot) {
      try {
        const bot = await this.openBot();
        try {
          const row = await bot.one<{ count: number; valueUsd: string }>(
            `SELECT COALESCE(SUM(CASE WHEN pins.status = N'available' AND (pins.import_status = N'active' OR pins.import_status IS NULL) THEN 1 ELSE 0 END), 0) AS count,
                    CONVERT(varchar(40), COALESCE(SUM(CASE WHEN pins.status = N'available' AND (pins.import_status = N'active' OR pins.import_status IS NULL) THEN pins.acquisition_cost_usd ELSE 0 END), 0)) AS valueUsd
             FROM dbo.gearup_pins pins`,
          );
          if (row) {
            return {
              count: Number(row.count ?? 0),
              valueUsd: parseMoney(row.valueUsd ?? '0'),
            };
          }
        } finally {
          await bot.close().catch(() => {});
        }
      } catch {
        // Fallback gracefully if bot DB is unavailable
      }
    }
    const row = await this.db
      .one<{ openingStockCostUsd: string }>(
        `SELECT CONVERT(varchar(40), COALESCE(opening_stock_cost_usd, 0)) AS openingStockCostUsd
         FROM dbo.bot_integration_state WHERE id = 1`,
      )
      .catch(() => null);
    return {
      count: 0,
      valueUsd: parseMoney(row?.openingStockCostUsd ?? '0'),
    };
  }

  private stockPins() {
    return this.db.query<{ costPrice: string }>(
      `SELECT CONVERT(varchar(40), cost_price) AS costPrice FROM pins WHERE removed_at IS NULL AND status IN (N'InStock', N'Returned')`,
    );
  }

  async capitalSummary() {
    const [
      pins,
      wallets,
      botStock,
      exchangeRow,
      investments,
      botTotals,
      botInventory,
      _cashRow,
      personalCashRow,
      workEgpCashRow,
      personalEgpCashRow,
      debts,
      botStateRow,
    ] = await Promise.all([
      this.stockPins(),
      this.currentWallets(),
      this.botStock(),
      this.db.one<{ egpPerUsd: string | null }>(
        `SELECT CONVERT(varchar(40), egp_per_usd) AS egpPerUsd FROM dbo.exchange_settings WHERE singleton_key = 'singleton'`,
      ),
      this.db
        .one<{ principal: string; balance: string }>(
          `SELECT CONVERT(varchar(40), COALESCE(SUM(cost_basis_egp), 0)) AS principal,
                  CONVERT(varchar(40), COALESCE(SUM(balance), 0)) AS balance
           FROM dbo.investments WHERE status <> N'Closed'`,
        )
        .catch(() => ({ principal: '0', balance: '0' })),
      this.db
        .query<{ eventKind: string; currency: string; total: string }>(
          `SELECT event_kind AS eventKind, currency, CONVERT(varchar(40), SUM(amount)) AS total
           FROM dbo.bot_events GROUP BY event_kind, currency`,
        )
        .catch(() => []),
      this.db
        .one<{ expenseUsd: string }>(
          `SELECT CONVERT(varchar(40), COALESCE(SUM(b.accepted_count * b.unit_cost_usd), 0)) AS expenseUsd
           FROM dbo.bot_inventory_batches b
           WHERE b.created_at >= (
             SELECT COALESCE(cutover_at, '1970-01-01') FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'
           )`,
        )
        .catch(() => ({ expenseUsd: '0.0000' })),
      this.db.one<{ balance: string }>(
        `SELECT CONVERT(varchar(40), COALESCE(SUM(CASE WHEN type = N'income' THEN amount ELSE -amount END), 0)) AS balance
           FROM dbo.transactions
           WHERE currency = N'USD' AND accounting_version = 2 AND voided_at IS NULL AND ISNULL(is_personal, 0) = 0`,
      ),
      this.db.one<{ balance: string }>(
        `SELECT CONVERT(varchar(40), COALESCE(SUM(CASE WHEN type = N'income' THEN amount ELSE -amount END), 0)) AS balance
           FROM dbo.transactions
           WHERE currency = N'USD' AND accounting_version = 2 AND voided_at IS NULL AND is_personal = 1`,
      ),
      this.db.one<{ balance: string }>(
        `SELECT CONVERT(varchar(40), COALESCE(SUM(CASE WHEN type = N'income' THEN amount ELSE -amount END), 0)) AS balance
           FROM dbo.transactions
           WHERE currency = N'EGP' AND accounting_version = 2 AND voided_at IS NULL AND ISNULL(is_personal, 0) = 0`,
      ),
      this.db.one<{ balance: string }>(
        `SELECT CONVERT(varchar(40), COALESCE(SUM(CASE WHEN type = N'income' THEN amount ELSE -amount END), 0)) AS balance
           FROM dbo.transactions
           WHERE currency = N'EGP' AND accounting_version = 2 AND voided_at IS NULL AND is_personal = 1`,
      ),
      this.openDebts(),
      this.db
        .one<{
          openingUsd: string;
          openingEgp: string;
          openingEgpRate: string | null;
          openingStockCostUsd: string;
        }>(
          `SELECT CONVERT(varchar(40), COALESCE(opening_usd_deposit, 0)) AS openingUsd,
                  CONVERT(varchar(40), COALESCE(opening_egp_deposit, 0)) AS openingEgp,
                  CONVERT(varchar(40), opening_egp_rate) AS openingEgpRate,
                  CONVERT(varchar(40), COALESCE(opening_stock_cost_usd, 0)) AS openingStockCostUsd
           FROM dbo.bot_integration_state WHERE id = 1`,
        )
        .catch(() => ({
          openingUsd: '0.0000',
          openingEgp: '0.0000',
          openingEgpRate: null,
          openingStockCostUsd: '0.0000',
        })),
    ]);

    const egpPerUsdStr = exchangeRow?.egpPerUsd ?? '50';
    const egpPerUsd = parseMoney(egpPerUsdStr).gt(0) ? parseMoney(egpPerUsdStr) : parseMoney('50');

    // 1. Stock
    const stockCount = pins.length + botStock.count;
    const stockValue = pins
      .reduce((sum, pin) => sum.plus(pin.costPrice), parseMoney('0'))
      .plus(botStock.valueUsd);

    // 2. Wallets
    const huawei = wallets.find((w) => w.asset === 'HUAWEI');
    const cny = wallets.find((w) => w.asset === 'CNY');
    const egp = wallets.find((w) => w.asset === 'EGP');
    const usdWallet = wallets.find((w) => w.asset === 'USD');

    const huaweiBalance = huawei ? parseMoney(huawei.balance) : parseMoney('0');
    const huaweiRate = huawei?.usdPerUnit ? parseMoney(huawei.usdPerUnit) : null;
    const huaweiValueUsd = huaweiRate ? huaweiBalance.times(huaweiRate) : parseMoney('0');

    const cnyBalance = cny ? parseMoney(cny.balance) : parseMoney('0');
    const cnyRate = cny?.usdPerUnit ? parseMoney(cny.usdPerUnit) : null;
    const cnyValueUsd = cnyRate ? cnyBalance.times(cnyRate) : parseMoney('0');

    const egpBalance = egp ? parseMoney(egp.balance) : parseMoney('0');
    const egpValueUsd = egpBalance.div(egpPerUsd);

    const usdWalletBalance = usdWallet ? parseMoney(usdWallet.balance) : parseMoney('0');
    const usdValueUsd = usdWalletBalance;

    // 3. Investments (stored in EGP, valued in USD)
    const invPrincipalEgp = investments ? parseMoney(investments.principal) : parseMoney('0');
    const invBalanceEgp = investments ? parseMoney(investments.balance) : parseMoney('0');
    const invValueUsd = invBalanceEgp.div(egpPerUsd);

    // 4. Bot unspent deposits & GearUp codes profit
    const botUsdDeposits = parseMoney(
      botTotals.find((row) => row.eventKind === 'DepositCredited' && row.currency === 'USD')
        ?.total ?? '0',
    );
    const botEgpDeposits = parseMoney(
      botTotals.find((row) => row.eventKind === 'DepositCredited' && row.currency === 'EGP')
        ?.total ?? '0',
    );
    const botUsdPurchases = parseMoney(
      botTotals.find((row) => row.eventKind === 'GearUpPurchased' && row.currency === 'USD')
        ?.total ?? '0',
    );
    const botEgpPurchases = parseMoney(
      botTotals.find((row) => row.eventKind === 'GearUpPurchased' && row.currency === 'EGP')
        ?.total ?? '0',
    );
    const botOpeningStockCost = parseMoney(botStateRow?.openingStockCostUsd ?? '0');
    const botExpenseUsd = parseMoney(botInventory?.expenseUsd ?? '0').plus(botOpeningStockCost);

    const botOpeningUsd = parseMoney(botStateRow?.openingUsd ?? '0');
    const botOpeningEgp = parseMoney(botStateRow?.openingEgp ?? '0');
    const botUnspentUsd = botOpeningUsd.plus(botUsdDeposits).minus(botUsdPurchases);
    const botUnspentEgp = botOpeningEgp.plus(botEgpDeposits).minus(botEgpPurchases);
    const botUnspentTotalUsd = botUnspentUsd.plus(botUnspentEgp.div(egpPerUsd));
    const botPurchasesUsd = botUsdPurchases.plus(botEgpPurchases.div(egpPerUsd));
    const botGearupProfitUsd = botPurchasesUsd.minus(botExpenseUsd);

    // 5. USD & EGP Cash in hand
    const personalUsdCashBalance = personalCashRow
      ? parseMoney(personalCashRow.balance)
      : parseMoney('0');
    const workEgpCashBalance = workEgpCashRow
      ? parseMoney(workEgpCashRow.balance)
      : parseMoney('0');
    const personalEgpCashBalance = personalEgpCashRow
      ? parseMoney(personalEgpCashRow.balance)
      : parseMoney('0');
    const personalEgpCashUsd = personalEgpCashBalance.div(egpPerUsd);

    // 6. Net Debts (USD, EGP converted, CNY converted)
    const debtRep = this.debtReport(debts);
    const usdDebtsLent = parseMoney(debtRep.byCurrency.USD?.lent ?? '0');
    const usdDebtsBorrowed = parseMoney(debtRep.byCurrency.USD?.borrowed ?? '0');

    const egpDebtsLent = parseMoney(debtRep.byCurrency.EGP?.lent ?? '0');
    const egpDebtsBorrowed = parseMoney(debtRep.byCurrency.EGP?.borrowed ?? '0');
    const egpDebtsLentUsd = egpDebtsLent.div(egpPerUsd);
    const egpDebtsBorrowedUsd = egpDebtsBorrowed.div(egpPerUsd);

    const cnyDebtsLent = parseMoney(debtRep.byCurrency.CNY?.lent ?? '0');
    const cnyDebtsBorrowed = parseMoney(debtRep.byCurrency.CNY?.borrowed ?? '0');
    const cnyDebtsLentUsd = cnyRate ? cnyDebtsLent.times(cnyRate) : parseMoney('0');
    const cnyDebtsBorrowedUsd = cnyRate ? cnyDebtsBorrowed.times(cnyRate) : parseMoney('0');

    // lentUsd / borrowedUsd are all-currency totals converted at the current
    // rate, exactly like netUsd, so lentUsd - borrowedUsd = netUsd and the
    // grand total below is unchanged. The web capital page composes its EGP
    // view from these USD fields (x egpPerUsd), so EGP debts come back as
    // their native amounts there instead of missing from the breakdown.
    const debtsLentUsd = usdDebtsLent.plus(egpDebtsLentUsd).plus(cnyDebtsLentUsd);
    const debtsBorrowedUsd = usdDebtsBorrowed.plus(egpDebtsBorrowedUsd).plus(cnyDebtsBorrowedUsd);
    const totalNetDebtsUsd = debtsLentUsd.minus(debtsBorrowedUsd);

    // Grand Total Capital USD:
    // Total Capital = Stock + Physical Wallets (USD, EGP, CNY, Huawei) + Investments + Net Debts.
    // Bot unspent deposits and purchases are virtual analytics tracking only and are NOT summed into capital.
    const personalCashUsd = personalUsdCashBalance.plus(personalEgpCashUsd);

    const totalCapital = stockValue
      .plus(huaweiValueUsd)
      .plus(cnyValueUsd)
      .plus(egpValueUsd)
      .plus(usdValueUsd)
      .plus(invValueUsd)
      .plus(totalNetDebtsUsd);

    return {
      totalCapitalUsd: toStorageString(totalCapital),
      stock: {
        count: stockCount,
        valueUsd: toStorageString(stockValue),
      },
      wallets: {
        huawei: {
          balance: toStorageString(huaweiBalance),
          usdPerUnit: huawei?.usdPerUnit ?? null,
          valueUsd: toStorageString(huaweiValueUsd),
        },
        cny: {
          balance: toStorageString(cnyBalance),
          usdPerUnit: cny?.usdPerUnit ?? null,
          valueUsd: toStorageString(cnyValueUsd),
        },
        egp: {
          balance: toStorageString(egpBalance),
          egpPerUsd: toStorageString(egpPerUsd),
          valueUsd: toStorageString(egpValueUsd),
        },
      },
      investments: {
        principalEgp: toStorageString(invPrincipalEgp),
        balanceEgp: toStorageString(invBalanceEgp),
        valueUsd: toStorageString(invValueUsd),
      },
      bot: {
        unspentDepositsUsd: toStorageString(botUnspentUsd),
        unspentDepositsEgp: toStorageString(botUnspentEgp),
        unspentDepositsTotalUsd: toStorageString(botUnspentTotalUsd),
        gearupCodesProfitUsd: toStorageString(botGearupProfitUsd),
        purchasesTotalUsd: toStorageString(botPurchasesUsd),
      },
      usdCash: {
        balanceUsd: toStorageString(usdWalletBalance),
        balanceEgp: toStorageString(workEgpCashBalance),
        valueUsd: toStorageString(usdWalletBalance),
      },
      personalUsdCash: {
        balanceUsd: toStorageString(personalUsdCashBalance),
        balanceEgp: toStorageString(personalEgpCashBalance),
        valueUsd: toStorageString(personalCashUsd),
      },
      debts: {
        lentUsd: toStorageString(debtsLentUsd),
        borrowedUsd: toStorageString(debtsBorrowedUsd),
        netUsd: toStorageString(totalNetDebtsUsd),
      },
      rates: {
        huaweiUsdPerUnit: huawei?.usdPerUnit ?? null,
        cnyUsdPerUnit: cny?.usdPerUnit ?? null,
        egpPerUsd: toStorageString(egpPerUsd),
      },
    };
  }

  async capitalDailyLedger(from: Date | string, to: Date | string) {
    const fromDate = from instanceof Date ? from : new Date(from);
    const toDate = to instanceof Date ? to : new Date(to);

    const exchangeRow = await this.db.one<{ egpPerUsd: string | null }>(
      `SELECT CONVERT(varchar(40), egp_per_usd) AS egpPerUsd FROM dbo.exchange_settings WHERE singleton_key = 'singleton'`,
    );
    const defaultEgpPerUsd = parseMoney(exchangeRow?.egpPerUsd ?? '50');

    // 1. Orders on that day
    const orders = await this.db.query<{
      id: string;
      number: number;
      date: Date | string;
      saleCurrency: string;
      sellingRateSnapshot: string | null;
      lineId: string;
      quantity: number;
      fulfillmentKind: string;
      purchaseAsset: string;
      lineCostUsd: string | null;
      sellTotalUsd: string | null;
      sellTotal: string | null;
      gameName: string | null;
      productName: string | null;
    }>(
      `SELECT o.id, o.number, o.date, o.sale_currency AS saleCurrency,
              CONVERT(varchar(40), o.selling_rate_snapshot) AS sellingRateSnapshot,
              ol.id AS lineId, ol.quantity,
              ol.fulfillment_kind_snapshot AS fulfillmentKind,
              ol.purchase_asset_snapshot AS purchaseAsset,
              CONVERT(varchar(40), ol.line_cost_usd_snapshot) AS lineCostUsd,
              CONVERT(varchar(40), ol.sell_total_usd_snapshot) AS sellTotalUsd,
              CONVERT(varchar(40), ol.sell_total_snapshot) AS sellTotal,
              ol.game_name_snapshot AS gameName,
              ol.product_name_snapshot AS productName
       FROM dbo.orders o
       JOIN dbo.order_lines ol ON ol.order_id = o.id
       WHERE o.status <> N'Cancelled'
         AND o.date >= @from AND o.date < @to
       ORDER BY o.date DESC`,
      { from: fromDate, to: toDate },
    );

    // 1b. Payments made on that day for orders created on that day
    const currentOrderPayments = await this.db.query<{
      orderId: string;
      paidToday: string;
    }>(
      `SELECT p.order_id AS orderId,
              CONVERT(varchar(40), SUM(p.amount - COALESCE(r.refundAmount, 0))) AS paidToday
       FROM dbo.order_payments p
       JOIN dbo.orders o ON o.id = p.order_id
       LEFT JOIN ${orderPaymentRefundsSql} r ON r.payment_id = p.id
       WHERE o.status <> N'Cancelled'
         AND o.date >= @from AND o.date < @to
         AND p.date >= @from AND p.date < @to
       GROUP BY p.order_id`,
      { from: fromDate, to: toDate },
    );
    const paidTodayByOrderId = new Map(
      currentOrderPayments.map((row) => [row.orderId.toLowerCase(), parseMoney(row.paidToday)]),
    );

    // 1c. Prior order debt payments collected on that day
    const priorOrderPayments = await this.db.query<{
      paymentId: string;
      orderId: string;
      orderNumber: number;
      customerName: string | null;
      saleCurrency: string;
      sellingRateSnapshot: string | null;
      fulfillmentKind: string;
      purchaseAsset: string;
      productName: string | null;
      amountPaid: string;
    }>(
      `SELECT p.id AS paymentId, p.order_id AS orderId,
              o.number AS orderNumber, o.customer_name AS customerName,
              o.sale_currency AS saleCurrency,
              CONVERT(varchar(40), o.selling_rate_snapshot) AS sellingRateSnapshot,
              (SELECT TOP 1 ol.fulfillment_kind_snapshot FROM dbo.order_lines ol WHERE ol.order_id = o.id) AS fulfillmentKind,
              (SELECT TOP 1 ol.purchase_asset_snapshot FROM dbo.order_lines ol WHERE ol.order_id = o.id) AS purchaseAsset,
              (SELECT TOP 1 ol.product_name_snapshot FROM dbo.order_lines ol WHERE ol.order_id = o.id) AS productName,
              CONVERT(varchar(40), p.amount - COALESCE(r.refundAmount, 0)) AS amountPaid
       FROM dbo.order_payments p
       JOIN dbo.orders o ON o.id = p.order_id
       LEFT JOIN ${orderPaymentRefundsSql} r ON r.payment_id = p.id
       WHERE o.status <> N'Cancelled'
         AND p.date >= @from AND p.date < @to
         AND o.date < @from`,
      { from: fromDate, to: toDate },
    );

    // 2. Bot purchases on that day
    const botEvents = await this.db
      .query<{
        id: string;
        completedAt: Date | string;
        currency: string;
        amount: string;
        packageId: number | null;
        quantity: number | null;
        packageName: string | null;
        exchangeRate: string | null;
      }>(
        `SELECT e.id, e.completed_at AS completedAt, e.currency,
              CONVERT(varchar(40), e.amount) AS amount, e.package_id AS packageId, e.quantity,
              CONVERT(varchar(40), e.exchange_rate) AS exchangeRate,
              p.name_en AS packageName,
              CONVERT(varchar(40), p.purchase_price) AS unitCostUsd
       FROM dbo.bot_events e
       LEFT JOIN dbo.bot_product_links link ON link.bot_package_id = e.package_id
       LEFT JOIN dbo.products p ON p.id = link.product_id
       WHERE e.event_kind = N'GearUpPurchased'
         AND e.completed_at >= @from AND e.completed_at < @to
       ORDER BY e.completed_at DESC`,
        { from: fromDate, to: toDate },
      )
      .catch(() => []);

    // 3. Cash expenses on that day
    const expenses = await this.db
      .query<{
        id: string;
        date: Date | string;
        currency: string;
        amount: string;
        categoryNameEn: string;
        categoryNameAr: string;
        note: string | null;
      }>(
        `SELECT t.id, t.date, t.currency, CONVERT(varchar(40), t.amount) AS amount,
              c.name_en AS categoryNameEn, c.name_ar AS categoryNameAr, t.note
       FROM dbo.transactions t
       LEFT JOIN dbo.categories c ON c.id = t.category_id
       WHERE t.type = N'expense'
         AND t.accounting_version = 2
         AND t.voided_at IS NULL
         AND ISNULL(t.is_personal, 0) = 0
         AND (
           t.source_kind IN (N'BillPayment', N'BillOccurrence')
           OR (t.source_kind = N'Manual' AND t.source_id IS NULL)
         )
         AND t.date >= @from AND t.date < @to
       ORDER BY t.date DESC`,
        { from: fromDate, to: toDate },
      )
      .catch(() => []);

    // 4. General incomes on that day
    const generalIncomes = await this.db
      .query<{
        id: string;
        date: Date | string;
        currency: string;
        amount: string;
        categoryNameEn: string;
        categoryNameAr: string;
        note: string | null;
      }>(
        `SELECT t.id, t.date, t.currency, CONVERT(varchar(40), t.amount) AS amount,
              c.name_en AS categoryNameEn, c.name_ar AS categoryNameAr, t.note
       FROM dbo.transactions t
       LEFT JOIN dbo.categories c ON c.id = t.category_id
       WHERE t.type = N'income'
         AND t.accounting_version = 2
         AND t.voided_at IS NULL
         AND ISNULL(t.is_personal, 0) = 0
         AND t.source_kind = N'Manual'
         AND t.source_id IS NULL
         AND t.date >= @from AND t.date < @to
       ORDER BY t.date DESC`,
        { from: fromDate, to: toDate },
      )
      .catch(() => []);

    // 5. Stock purchases on that day (Codes added)
    const stockPurchases = await this.db
      .query<{
        id: string;
        date: Date | string;
        currency: string;
        amount: string;
        note: string | null;
        productName: string | null;
        pinCount: number;
      }>(
        `SELECT t.id, t.date, t.currency, CONVERT(varchar(40), t.amount) AS amount,
              t.note,
              (SELECT TOP 1 COALESCE(p.name_en, p.name_ar) FROM dbo.pins pin JOIN dbo.products p ON p.id = pin.product_id WHERE pin.purchase_batch_id = t.source_id) AS productName,
              ISNULL((SELECT COUNT(1) FROM dbo.pins pin WHERE pin.purchase_batch_id = t.source_id), 0) AS pinCount
       FROM dbo.transactions t
       WHERE t.accounting_version = 2
         AND t.voided_at IS NULL
         AND t.source_kind = N'StockPurchase'
         AND NOT EXISTS (
           SELECT 1 FROM dbo.transactions rev
           WHERE rev.reversal_of = t.id AND rev.voided_at IS NULL
         )
         AND t.date >= @from AND t.date < @to
       ORDER BY t.date DESC`,
        { from: fromDate, to: toDate },
      )
      .catch(() => []);

    // 6. Debt movements on that day
    const debtMovements = await this.db
      .query<{
        id: string;
        date: Date | string;
        currency: string;
        amount: string;
        type: string;
        sourceKind: string;
        contactName: string | null;
        note: string | null;
        direction: string | null;
        debtPersonName: string | null;
      }>(
        `SELECT t.id, t.date, t.currency, CONVERT(varchar(40), t.amount) AS amount,
              t.type, t.source_kind AS sourceKind, t.contact_name AS contactName, t.note,
              d.direction, d.person_name AS debtPersonName
       FROM dbo.transactions t
       LEFT JOIN dbo.debts d ON d.id = t.source_id OR d.id = (SELECT TOP 1 dp.debt_id FROM dbo.debt_payments dp WHERE dp.id = t.source_id)
       WHERE t.accounting_version = 2
         AND t.voided_at IS NULL
         AND ISNULL(t.is_personal, 0) = 0
         AND t.source_kind IN (N'ManualDebtPrincipal', N'ManualDebtPayment')
         AND t.date >= @from AND t.date < @to
       ORDER BY t.date DESC`,
        { from: fromDate, to: toDate },
      )
      .catch(() => []);

    type LedgerEntry = {
      id: string;
      time: string;
      kind:
        | 'order_profit'
        | 'bot_profit'
        | 'expense'
        | 'income'
        | 'stock_purchase'
        | 'debt_movement'
        | 'other';
      stream: string;
      titleEn: string;
      titleAr: string;
      amountUsd: string;
      count: number;
      isPositive: boolean;
      link: string;
      items?: {
        id: string;
        title: string;
        amountUsd: string;
        isPositive: boolean;
        reference?: string;
      }[];
    };

    // Calculate middle-of-day date string for day links
    const dayStr = cairoDayKey(fromDate);

    const streamGroups = new Map<
      string,
      {
        id: string;
        stream: string;
        kind: LedgerEntry['kind'];
        titleEn: string;
        titleAr: string;
        link: string;
        amountTotal: ReturnType<typeof parseMoney>;
        count: number;
        items: NonNullable<LedgerEntry['items']>;
      }
    >();

    const getGroup = (
      stream: string,
      kind: LedgerEntry['kind'],
      titleEn: string,
      titleAr: string,
      link: string,
    ) => {
      let g = streamGroups.get(stream);
      if (!g) {
        g = {
          id: stream,
          stream,
          kind,
          titleEn,
          titleAr,
          link,
          amountTotal: parseMoney('0'),
          count: 0,
          items: [],
        };
        streamGroups.set(stream, g);
      }
      return g;
    };

    let positiveTotal = parseMoney('0');
    let negativeTotal = parseMoney('0');

    const orderTotalsMap = new Map<string, { totalSellPrice: ReturnType<typeof parseMoney> }>();
    for (const line of orders) {
      const orderKey = line.id.toLowerCase();
      let totals = orderTotalsMap.get(orderKey);
      if (!totals) {
        totals = { totalSellPrice: parseMoney('0') };
        orderTotalsMap.set(orderKey, totals);
      }
      if (line.sellTotal) {
        totals.totalSellPrice = totals.totalSellPrice.plus(line.sellTotal);
      }
    }

    // 1. Process orders created on this day (cash-realized profit)
    for (const line of orders) {
      const orderKey = line.id.toLowerCase();
      const totals = orderTotalsMap.get(orderKey);
      const paidToday = paidTodayByOrderId.get(orderKey) ?? parseMoney('0');
      const paidRatio =
        totals && totals.totalSellPrice.gt(0)
          ? parseMoney(
              Decimal.min(1, Decimal.max(0, paidToday.div(totals.totalSellPrice))).toString(),
            )
          : parseMoney('0');

      let lineSellUsd = parseMoney('0');
      if (line.sellTotalUsd) {
        lineSellUsd = parseMoney(line.sellTotalUsd);
      } else if (line.sellTotal) {
        const rate = line.sellingRateSnapshot
          ? parseMoney(line.sellingRateSnapshot)
          : defaultEgpPerUsd;
        lineSellUsd = parseMoney(line.sellTotal).div(rate);
      }

      const linePaidUsd = lineSellUsd.times(paidRatio);
      const lineCostUsd = line.lineCostUsd ? parseMoney(line.lineCostUsd) : parseMoney('0');
      const profit = linePaidUsd.minus(lineCostUsd);

      const isTopUp = line.fulfillmentKind === 'TopUp';
      const isEgp = (line.saleCurrency || 'USD').toUpperCase() === 'EGP';
      const asset = (line.purchaseAsset || 'USD').toUpperCase();

      let stream: string;
      let streamEn: string;
      let streamAr: string;
      let link: string;

      if (!isTopUp) {
        if (isEgp) {
          stream = 'cards_egp';
          streamEn = 'Cards orders profit (EGP)';
          streamAr = 'أرباح طلبات كروت (بالجنيه)';
          link = `/cards?day=${dayStr}&currency=EGP`;
        } else {
          stream = 'cards_usd';
          streamEn = 'Cards orders profit (USD)';
          streamAr = 'أرباح طلبات كروت (بالدولار)';
          link = `/cards?day=${dayStr}&currency=USD`;
        }
      } else {
        if (isEgp) {
          if (asset === 'HUAWEI') {
            stream = 'topup_egp_huawei';
            streamEn = 'Huawei top-up orders profit (EGP)';
            streamAr = 'أرباح طلبات شحن هواوي (بالجنيه)';
            link = `/topups?day=${dayStr}&currency=EGP&purchaseAsset=HUAWEI`;
          } else if (asset === 'CNY') {
            stream = 'topup_egp_yuan';
            streamEn = 'Chinese Yuan top-up orders profit (EGP)';
            streamAr = 'أرباح طلبات شحن يوان صيني (بالجنيه)';
            link = `/topups?day=${dayStr}&currency=EGP&purchaseAsset=CNY`;
          } else {
            stream = 'topup_egp_visa';
            streamEn = 'Visa top-up orders profit (EGP)';
            streamAr = 'أرباح طلبات شحن فيزا (بالجنيه)';
            link = `/topups?day=${dayStr}&currency=EGP&purchaseAsset=USD`;
          }
        } else {
          if (asset === 'HUAWEI') {
            stream = 'topup_usd_huawei';
            streamEn = 'Huawei top-up orders profit (USD)';
            streamAr = 'أرباح طلبات شحن هواوي (بالدولار)';
            link = `/topups?day=${dayStr}&currency=USD&purchaseAsset=HUAWEI`;
          } else if (asset === 'CNY') {
            stream = 'topup_usd_yuan';
            streamEn = 'Chinese Yuan top-up orders profit (USD)';
            streamAr = 'أرباح طلبات شحن يوان صيني (بالدولار)';
            link = `/topups?day=${dayStr}&currency=USD&purchaseAsset=CNY`;
          } else {
            stream = 'topup_usd_visa';
            streamEn = 'Visa top-up orders profit (USD)';
            streamAr = 'أرباح طلبات شحن فيزا (بالدولار)';
            link = `/topups?day=${dayStr}&currency=USD&purchaseAsset=USD`;
          }
        }
      }

      const isPos = profit.gte(0);
      if (isPos) {
        positiveTotal = positiveTotal.plus(profit);
      } else {
        negativeTotal = negativeTotal.plus(profit.abs());
      }

      const grp = getGroup(stream, 'order_profit', streamEn, streamAr, link);
      grp.amountTotal = grp.amountTotal.plus(profit);
      grp.count += 1;
      grp.items.push({
        id: line.lineId,
        title: line.productName || 'Order item',
        amountUsd: toStorageString(profit),
        isPositive: isPos,
        reference: `Order #${line.number}`,
      });
    }

    // 1b. Process prior order debt payments collected on that day (cross-day realization)
    for (const p of priorOrderPayments) {
      const amount = parseMoney(p.amountPaid);
      if (amount.lte(0)) continue;
      let amountUsd = amount;
      if ((p.saleCurrency || 'USD').toUpperCase() === 'EGP') {
        const rate = p.sellingRateSnapshot ? parseMoney(p.sellingRateSnapshot) : defaultEgpPerUsd;
        amountUsd = amount.div(rate);
      }

      const isTopUp = p.fulfillmentKind === 'TopUp';
      const isEgp = (p.saleCurrency || 'USD').toUpperCase() === 'EGP';
      const asset = (p.purchaseAsset || 'USD').toUpperCase();

      let stream: string;
      let streamEn: string;
      let streamAr: string;
      let link: string;

      if (!isTopUp) {
        if (isEgp) {
          stream = 'cards_egp';
          streamEn = 'Cards orders profit (EGP)';
          streamAr = 'أرباح طلبات كروت (بالجنيه)';
          link = `/cards?day=${dayStr}&currency=EGP`;
        } else {
          stream = 'cards_usd';
          streamEn = 'Cards orders profit (USD)';
          streamAr = 'أرباح طلبات كروت (بالدولار)';
          link = `/cards?day=${dayStr}&currency=USD`;
        }
      } else {
        if (isEgp) {
          if (asset === 'HUAWEI') {
            stream = 'topup_egp_huawei';
            streamEn = 'Huawei top-up orders profit (EGP)';
            streamAr = 'أرباح طلبات شحن هواوي (بالجنيه)';
            link = `/topups?day=${dayStr}&currency=EGP&purchaseAsset=HUAWEI`;
          } else if (asset === 'CNY') {
            stream = 'topup_egp_yuan';
            streamEn = 'Chinese Yuan top-up orders profit (EGP)';
            streamAr = 'أرباح طلبات شحن يوان صيني (بالجنيه)';
            link = `/topups?day=${dayStr}&currency=EGP&purchaseAsset=CNY`;
          } else {
            stream = 'topup_egp_visa';
            streamEn = 'Visa top-up orders profit (EGP)';
            streamAr = 'أرباح طلبات شحن فيزا (بالجنيه)';
            link = `/topups?day=${dayStr}&currency=EGP&purchaseAsset=USD`;
          }
        } else {
          if (asset === 'HUAWEI') {
            stream = 'topup_usd_huawei';
            streamEn = 'Huawei top-up orders profit (USD)';
            streamAr = 'أرباح طلبات شحن هواوي (بالدولار)';
            link = `/topups?day=${dayStr}&currency=USD&purchaseAsset=HUAWEI`;
          } else if (asset === 'CNY') {
            stream = 'topup_usd_yuan';
            streamEn = 'Chinese Yuan top-up orders profit (USD)';
            streamAr = 'أرباح طلبات شحن يوان صيني (بالدولار)';
            link = `/topups?day=${dayStr}&currency=USD&purchaseAsset=CNY`;
          } else {
            stream = 'topup_usd_visa';
            streamEn = 'Visa top-up orders profit (USD)';
            streamAr = 'أرباح طلبات شحن فيزا (بالدولار)';
            link = `/topups?day=${dayStr}&currency=USD&purchaseAsset=USD`;
          }
        }
      }

      positiveTotal = positiveTotal.plus(amountUsd);
      const grp = getGroup(stream, 'order_profit', streamEn, streamAr, link);
      grp.amountTotal = grp.amountTotal.plus(amountUsd);
      grp.count += 1;
      grp.items.push({
        id: p.paymentId,
        title: `${p.productName ?? 'Order'} debt payment (${p.customerName || 'Customer'})`,
        amountUsd: toStorageString(amountUsd),
        isPositive: true,
        reference: `Order #${p.orderNumber}`,
      });
    }

    // 2. Process bot purchases with pin cost deduction (GAP 2)
    for (const b of botEvents) {
      let revenueUsd = parseMoney(b.amount);
      if (b.currency === 'EGP') {
        const rate =
          b.exchangeRate && Number(b.exchangeRate) > 0
            ? parseMoney(b.exchangeRate)
            : defaultEgpPerUsd;
        revenueUsd = revenueUsd.div(rate);
      }
      const unitCost = (b as { unitCostUsd?: string | null }).unitCostUsd
        ? parseMoney((b as { unitCostUsd?: string | null }).unitCostUsd!)
        : parseMoney('0');
      const qty = b.quantity && b.quantity > 0 ? b.quantity : 1;
      const totalCostUsd = unitCost.times(qty);
      const netProfitUsd = revenueUsd.minus(totalCostUsd);

      // Owner decision (BUG-05): Bot sale margin is informational only.
      // It counts as $0 in Total Capital and in daily trading profit totals.
      const grp = getGroup(
        'bot',
        'bot_profit',
        'Bot GearUp sales (Info Only)',
        'مبيعات بوت جير أب (معلوماتي فقط)',
        `/bot?day=${dayStr}`,
      );
      grp.count += 1;
      grp.items.push({
        id: b.id,
        title: `${b.packageName || 'GearUp package'} (Margin: ${netProfitUsd.gte(0) ? '+' : ''}${toStorageString(netProfitUsd)} USD)`,
        amountUsd: '0.0000',
        isPositive: netProfitUsd.gte(0),
        reference: `Sale: ${toStorageString(revenueUsd)} USD | Cost: ${toStorageString(totalCostUsd)} USD`,
      });
    }

    // 3. Process expenses
    for (const exp of expenses) {
      let expUsd = parseMoney(exp.amount);
      if (exp.currency === 'EGP') {
        expUsd = expUsd.div(defaultEgpPerUsd);
      }
      negativeTotal = negativeTotal.plus(expUsd);

      const grp = getGroup(
        'expense',
        'expense',
        'General expenses',
        'مصروفات عامة',
        '/finance?tab=transactions',
      );
      grp.amountTotal = grp.amountTotal.minus(expUsd);
      grp.count += 1;
      grp.items.push({
        id: exp.id,
        title: exp.categoryNameEn || 'Expense',
        amountUsd: toStorageString(expUsd.negated()),
        isPositive: false,
        reference: exp.note ?? undefined,
      });
    }

    // 4. Process general incomes
    for (const inc of generalIncomes) {
      let incUsd = parseMoney(inc.amount);
      if (inc.currency === 'EGP') {
        incUsd = incUsd.div(defaultEgpPerUsd);
      }
      positiveTotal = positiveTotal.plus(incUsd);

      const grp = getGroup(
        'income',
        'income',
        'General incomes',
        'إيرادات عامة',
        '/finance?tab=transactions',
      );
      grp.amountTotal = grp.amountTotal.plus(incUsd);
      grp.count += 1;
      grp.items.push({
        id: inc.id,
        title: inc.categoryNameEn || 'General Income',
        amountUsd: toStorageString(incUsd),
        isPositive: true,
        reference: inc.note ?? undefined,
      });
    }

    // 5. Process stock purchases (Codes added - capital neutral)
    for (const sp of stockPurchases) {
      let costUsd = parseMoney(sp.amount);
      if (sp.currency === 'EGP') {
        costUsd = costUsd.div(defaultEgpPerUsd);
      }

      const grp = getGroup(
        'stock_purchase',
        'stock_purchase',
        'Codes stock added',
        'إضافة أكواد للمخزون',
        '/stock',
      );
      grp.count += 1;
      const countDesc = sp.pinCount > 0 ? ` (${sp.pinCount} codes)` : '';
      const title = sp.productName
        ? `${sp.productName}${countDesc}`
        : sp.note || 'Codes stock batch';
      grp.items.push({
        id: sp.id,
        title,
        amountUsd: '0.0000',
        isPositive: true,
        reference: `Cost: ${sp.amount} ${sp.currency} (~${toStorageString(costUsd)} USD) -> Stock Asset`,
      });
    }

    // 6. Process debt movements (Capital neutral)
    for (const dm of debtMovements) {
      let amtUsd = parseMoney(dm.amount);
      if (dm.currency === 'EGP') {
        amtUsd = amtUsd.div(defaultEgpPerUsd);
      }

      const grp = getGroup(
        'debt_movement',
        'debt_movement',
        'Debt movements',
        'حركات الديون',
        '/finance/debts',
      );
      grp.count += 1;
      const person = dm.contactName || dm.debtPersonName || 'Counterparty';
      const action =
        dm.sourceKind === 'ManualDebtPrincipal'
          ? dm.direction === 'Borrowed'
            ? `Borrowed from ${person}`
            : `Lent to ${person}`
          : dm.direction === 'Borrowed'
            ? `Repaid debt to ${person}`
            : `Received repayment from ${person}`;
      grp.items.push({
        id: dm.id,
        title: action,
        amountUsd: '0.0000',
        isPositive: true,
        reference: `${dm.amount} ${dm.currency} (~${toStorageString(amtUsd)} USD) - Capital neutral`,
      });
    }

    // Fixed display ordering
    const streamOrder = [
      'cards_usd',
      'cards_egp',
      'topup_usd_visa',
      'topup_usd_yuan',
      'topup_usd_huawei',
      'topup_egp_visa',
      'topup_egp_yuan',
      'topup_egp_huawei',
      'bot',
      'income',
      'expense',
      'stock_purchase',
      'debt_movement',
    ];

    const entries: LedgerEntry[] = [];
    for (const s of streamOrder) {
      const g = streamGroups.get(s);
      if (g && g.count > 0) {
        entries.push({
          id: g.id,
          time: fromDate.toISOString(),
          kind: g.kind,
          stream: g.stream,
          titleEn: g.titleEn,
          titleAr: g.titleAr,
          amountUsd: toStorageString(g.amountTotal),
          count: g.count,
          isPositive: g.amountTotal.gte(0),
          link: g.link,
          items: g.items,
        });
      }
    }

    const netChange = positiveTotal.minus(negativeTotal);

    return {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      netChangeUsd: toStorageString(netChange),
      positiveProfitUsd: toStorageString(positiveTotal),
      negativeExpenseUsd: toStorageString(negativeTotal),
      entries,
    };
  }
}
