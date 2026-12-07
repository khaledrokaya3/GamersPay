import Decimal from 'decimal.js';

export type BotDailyEvent = {
  eventKind: 'DepositCredited' | 'GearUpPurchased' | 'LinkPurchased';
  botUserId: string | null;
  currency: 'USD' | 'EGP';
  amount: string;
  exchangeRate: string | null;
  soldCostUsd: string | null;
  completedAt: Date;
  outboxId: string;
};

export type BotDailyStatistics = {
  depositsUsd: string;
  depositsUsdCount: number;
  depositsEgp: string;
  depositsEgpCount: number;
  unspentDepositsUsd: string;
  unspentDepositsEgp: string;
  gearupSalesUsd: string;
  gearupSalesUsdCount: number;
  gearupSalesEgp: string;
  gearupSalesEgpCount: number;
  linksSalesUsd: string;
  linksSalesUsdCount: number;
  linksSalesEgp: string;
  linksSalesEgpCount: number;
  linksProfitUsd: string;
  gearupSoldCostUsd: string;
  withdrawnFromOldUsd: string;
  withdrawnFromOldEgp: string;
  inventoryExpenseUsd: string;
  inventoryExpenseCount: number;
  gearupProfitUsd: string;
  netProfitTodayUsd: string;
  incomplete: boolean;
};

type Pool = { currency: 'USD' | 'EGP'; balance: Decimal };

function compareOutbox(left: string, right: string): number {
  try {
    const leftId = BigInt(left);
    const rightId = BigInt(right);
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
  } catch {
    return left.localeCompare(right);
  }
}

function asUsd(
  amount: Decimal,
  currency: 'USD' | 'EGP',
  exchangeRate: string | null,
): Decimal | null {
  if (currency === 'USD') return amount;
  if (!exchangeRate) return null;
  const rate = new Decimal(exchangeRate);
  return rate.isFinite() && rate.gt(0) ? amount.div(rate) : null;
}

/**
 * Design v3 (bot statistics plan §5.4): one chronological pass over the window's
 * events. Both purchase kinds drain the same per-(customer, currency) pools by
 * their full amount; profit no longer depends on pool coverage. GearUp profit is
 * sale value (USD terms) minus the sold codes' snapshotted cost; links profit is
 * the purchase amount itself. `remainingStart*` is the caller's per-currency
 * Remaining balance at the window start, used only for the "withdrawn from old
 * deposits" attribution (§5.5).
 */
export function calculateBotDailyStatistics(
  events: BotDailyEvent[],
  inventoryExpenseUsd: string,
  inventoryExpenseCount: number,
  remainingStartUsd = '0',
  remainingStartEgp = '0',
): BotDailyStatistics {
  const pools = new Map<string, Pool>();
  let depositsUsd = new Decimal(0);
  let depositsEgp = new Decimal(0);
  let depositsUsdCount = 0;
  let depositsEgpCount = 0;
  let depositsUsdTerms = new Decimal(0);
  let gearupSalesUsd = new Decimal(0);
  let gearupSalesEgp = new Decimal(0);
  let gearupSalesUsdCount = 0;
  let gearupSalesEgpCount = 0;
  let gearupSalesUsdTerms = new Decimal(0);
  let gearupSoldCostUsd = new Decimal(0);
  let linksSalesUsd = new Decimal(0);
  let linksSalesEgp = new Decimal(0);
  let linksSalesUsdCount = 0;
  let linksSalesEgpCount = 0;
  let linksProfitUsd = new Decimal(0);
  let purchasesUsd = new Decimal(0);
  let purchasesEgp = new Decimal(0);
  let incomplete = false;

  const ordered = [...events].sort((left, right) => {
    const dateDifference = left.completedAt.getTime() - right.completedAt.getTime();
    return dateDifference || compareOutbox(left.outboxId, right.outboxId);
  });

  const drain = (poolKey: string, currency: 'USD' | 'EGP', amount: Decimal) => {
    const current = pools.get(poolKey)?.balance ?? new Decimal(0);
    pools.set(poolKey, { currency, balance: current.minus(amount) });
  };

  for (const event of ordered) {
    const amount = new Decimal(event.amount);
    const hasUser = Boolean(event.botUserId && /^\d{1,40}$/.test(event.botUserId));
    const poolKey = hasUser
      ? `${event.botUserId}:${event.currency}`
      : `unknown:${event.eventKind}:${event.outboxId}:${event.currency}`;
    if (!hasUser) incomplete = true;

    if (event.eventKind === 'DepositCredited') {
      if (event.currency === 'USD') {
        depositsUsd = depositsUsd.plus(amount);
        depositsUsdCount += 1;
      } else {
        depositsEgp = depositsEgp.plus(amount);
        depositsEgpCount += 1;
      }
      // A legacy EGP deposit without a snapshot rate contributes nothing to
      // the USD-terms figure (its deposit-day rate is reconstructed at the
      // lifetime level, plan §19); it does not flag the day incomplete.
      const usd = asUsd(amount, event.currency, event.exchangeRate);
      if (usd) depositsUsdTerms = depositsUsdTerms.plus(usd);
      const current = pools.get(poolKey)?.balance ?? new Decimal(0);
      pools.set(poolKey, { currency: event.currency, balance: current.plus(amount) });
      continue;
    }

    if (event.currency === 'USD') purchasesUsd = purchasesUsd.plus(amount);
    else purchasesEgp = purchasesEgp.plus(amount);
    drain(poolKey, event.currency, amount);

    if (event.eventKind === 'GearUpPurchased') {
      if (event.currency === 'USD') {
        gearupSalesUsd = gearupSalesUsd.plus(amount);
        gearupSalesUsdCount += 1;
      } else {
        gearupSalesEgp = gearupSalesEgp.plus(amount);
        gearupSalesEgpCount += 1;
      }
      const saleUsd = asUsd(amount, event.currency, event.exchangeRate);
      if (saleUsd) gearupSalesUsdTerms = gearupSalesUsdTerms.plus(saleUsd);
      else incomplete = true;
      if (event.soldCostUsd) gearupSoldCostUsd = gearupSoldCostUsd.plus(event.soldCostUsd);
      else incomplete = true;
      continue;
    }

    // LinkPurchased: revenue is profit (virtual product, no cost record exists).
    // sold_cost_usd is always NULL for links and must never flag incompleteness.
    if (event.currency === 'USD') {
      linksSalesUsd = linksSalesUsd.plus(amount);
      linksSalesUsdCount += 1;
    } else {
      linksSalesEgp = linksSalesEgp.plus(amount);
      linksSalesEgpCount += 1;
    }
    const linksUsd = asUsd(amount, event.currency, event.exchangeRate);
    if (linksUsd) linksProfitUsd = linksProfitUsd.plus(linksUsd);
    else incomplete = true;
  }

  let unspentDepositsUsd = new Decimal(0);
  let unspentDepositsEgp = new Decimal(0);
  for (const pool of pools.values()) {
    if (pool.currency === 'USD') unspentDepositsUsd = unspentDepositsUsd.plus(pool.balance);
    else unspentDepositsEgp = unspentDepositsEgp.plus(pool.balance);
  }
  const expense = new Decimal(inventoryExpenseUsd);
  const withdrawnFromOld = (purchases: Decimal, remainingStart: string) =>
    Decimal.min(purchases, Decimal.max(new Decimal(remainingStart), 0));
  return {
    depositsUsd: depositsUsd.toFixed(4),
    depositsUsdCount,
    depositsEgp: depositsEgp.toFixed(4),
    depositsEgpCount,
    unspentDepositsUsd: unspentDepositsUsd.toFixed(4),
    unspentDepositsEgp: unspentDepositsEgp.toFixed(4),
    gearupSalesUsd: gearupSalesUsd.toFixed(4),
    gearupSalesUsdCount,
    gearupSalesEgp: gearupSalesEgp.toFixed(4),
    gearupSalesEgpCount,
    linksSalesUsd: linksSalesUsd.toFixed(4),
    linksSalesUsdCount,
    linksSalesEgp: linksSalesEgp.toFixed(4),
    linksSalesEgpCount,
    linksProfitUsd: linksProfitUsd.toFixed(4),
    gearupSoldCostUsd: gearupSoldCostUsd.toFixed(4),
    withdrawnFromOldUsd: withdrawnFromOld(purchasesUsd, remainingStartUsd).toFixed(4),
    withdrawnFromOldEgp: withdrawnFromOld(purchasesEgp, remainingStartEgp).toFixed(4),
    inventoryExpenseUsd: expense.toFixed(4),
    inventoryExpenseCount,
    gearupProfitUsd: gearupSalesUsdTerms.minus(gearupSoldCostUsd).toFixed(4),
    netProfitTodayUsd: depositsUsdTerms.minus(expense).toFixed(4),
    incomplete,
  };
}
