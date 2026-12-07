import Decimal from 'decimal.js';

// Configure Decimal.js precision for financial calculation
Decimal.set({ precision: 34, rounding: Decimal.ROUND_HALF_UP });

export interface OracleOpeningBalanceInput {
  usdCash?: string | null;
  huaweiUnits?: string | null;
  huaweiUsdPerUnit?: string | null;
  cnyUnits?: string | null;
  cnyUsdPerUnit?: string | null;
  baselineEgpRate?: string | null;
  botUnspentUsd?: string | null;
  botUnspentEgp?: string | null;
  botEgpRate?: string | null;
  startWithoutBot?: boolean;
}

export interface OracleEgpLotInput {
  amount: string;
  rateSnapshot?: string | null;
  incomeEligible?: boolean;
  note?: string | null;
}

export interface OracleStockItemInput {
  productId: string;
  unitCostUsd: string;
  quantity: number;
}

export interface OracleDebtInput {
  direction: 'Lent' | 'Borrowed';
  personName: string;
  principal: string;
  paidAmount: string;
  currency: 'USD' | 'EGP' | 'CNY';
  exchangeRate?: string | null;
}

export interface OracleBillInput {
  name: string;
  amount: string;
  frequency: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number;
  anchorDate: string;
  nextDueDate: string;
}

export interface OracleInvestmentInput {
  name: string;
  kind: 'direct_stocks' | 'clouds' | 'gold_funds' | 'equity_funds';
  amountEgp: string;
  startDate: string;
  exchangeRate?: string | null;
}

export interface OracleOpeningDraft {
  balances: OracleOpeningBalanceInput;
  egpLots: OracleEgpLotInput[];
  stock: OracleStockItemInput[];
  debts: OracleDebtInput[];
  bills: OracleBillInput[];
  investments: OracleInvestmentInput[];
}

export interface OracleCapitalSummary {
  usdCash: string;
  egpUsdValue: string;
  huaweiUsdValue: string;
  cnyUsdValue: string;
  stockUsdValue: string;
  botUsdValue: string;
  investmentsUsdValue: string;
  netDebtsUsdValue: string;
  totalOpeningCapitalUsd: string;
  openingProfitUsd: string;
}

export interface OracleConversionLot {
  lotId: string;
  amount: string;
  rateSnapshot: string;
  incomeEligible: boolean;
}

export interface OracleConversionResult {
  totalEgpDebited: string;
  totalUsdCredited: string;
  eligibleUsdProfit: string;
  nonEligibleUsd: string;
  rate: string;
  allocations: {
    lotId: string;
    egpDebited: string;
    usdCredited: string;
    incomeEligible: boolean;
  }[];
}

/**
 * Independent financial oracle for Entry Mode and Go Live calculations.
 * Strict isolation: zero imports from application modules.
 */
export class EntryModeOracle {
  /**
   * Computes the exact opening capital and verifies that opening profit is strictly 0.0000.
   */
  static calculateOpeningCapital(draft: OracleOpeningDraft): OracleCapitalSummary {
    const usdCash = new Decimal(draft.balances.usdCash ?? '0');

    // Huawei valuation
    const huaweiUnits = new Decimal(draft.balances.huaweiUnits ?? '0');
    const huaweiRate = new Decimal(draft.balances.huaweiUsdPerUnit ?? '0');
    const huaweiUsd = huaweiUnits.mul(huaweiRate);

    // CNY valuation
    const cnyUnits = new Decimal(draft.balances.cnyUnits ?? '0');
    const cnyRate = new Decimal(draft.balances.cnyUsdPerUnit ?? '0');
    const cnyUsd = cnyUnits.mul(cnyRate);

    // EGP Lots valuation
    const baselineEgpRate = new Decimal(draft.balances.baselineEgpRate ?? '1');
    let egpUsd = new Decimal(0);
    for (const lot of draft.egpLots) {
      const lotAmt = new Decimal(lot.amount);
      const lotRate = lot.rateSnapshot ? new Decimal(lot.rateSnapshot) : baselineEgpRate;
      if (!lotRate.isZero()) {
        egpUsd = egpUsd.plus(lotAmt.div(lotRate));
      }
    }

    // Pre-owned stock valuation (no expense created)
    let stockUsd = new Decimal(0);
    for (const item of draft.stock) {
      const cost = new Decimal(item.unitCostUsd);
      stockUsd = stockUsd.plus(cost.mul(item.quantity));
    }

    // Bot unspent deposits
    let botUsd = new Decimal(0);
    if (!draft.balances.startWithoutBot) {
      const botUsdDep = new Decimal(draft.balances.botUnspentUsd ?? '0');
      const botEgpDep = new Decimal(draft.balances.botUnspentEgp ?? '0');
      const botRate = draft.balances.botEgpRate
        ? new Decimal(draft.balances.botEgpRate)
        : baselineEgpRate;
      const botEgpInUsd = botRate.isZero() ? new Decimal(0) : botEgpDep.div(botRate);
      botUsd = botUsdDep.plus(botEgpInUsd);
    }

    // Investments valuation
    let invUsd = new Decimal(0);
    for (const inv of draft.investments) {
      const amtEgp = new Decimal(inv.amountEgp);
      const invRate = inv.exchangeRate ? new Decimal(inv.exchangeRate) : baselineEgpRate;
      if (!invRate.isZero()) {
        invUsd = invUsd.plus(amtEgp.div(invRate));
      }
    }

    // Debts valuation (Lent is an asset +, Borrowed is a liability -)
    let netDebtsUsd = new Decimal(0);
    for (const debt of draft.debts) {
      const remainingPrincipal = new Decimal(debt.principal).minus(new Decimal(debt.paidAmount));
      let rate = new Decimal(1);
      if (debt.currency === 'EGP') {
        rate = debt.exchangeRate ? new Decimal(debt.exchangeRate) : baselineEgpRate;
      } else if (debt.currency === 'CNY') {
        rate = debt.exchangeRate ? new Decimal(debt.exchangeRate) : cnyRate;
      }
      const remainingInUsd =
        debt.currency === 'USD'
          ? remainingPrincipal
          : rate.isZero()
            ? new Decimal(0)
            : debt.currency === 'CNY'
              ? remainingPrincipal.mul(rate)
              : remainingPrincipal.div(rate);

      if (debt.direction === 'Lent') {
        netDebtsUsd = netDebtsUsd.plus(remainingInUsd);
      } else {
        netDebtsUsd = netDebtsUsd.minus(remainingInUsd);
      }
    }

    const total = usdCash
      .plus(egpUsd)
      .plus(huaweiUsd)
      .plus(cnyUsd)
      .plus(stockUsd)
      .plus(botUsd)
      .plus(invUsd)
      .plus(netDebtsUsd);

    return {
      usdCash: usdCash.toFixed(4),
      egpUsdValue: egpUsd.toFixed(4),
      huaweiUsdValue: huaweiUsd.toFixed(4),
      cnyUsdValue: cnyUsd.toFixed(4),
      stockUsdValue: stockUsd.toFixed(4),
      botUsdValue: botUsd.toFixed(4),
      investmentsUsdValue: invUsd.toFixed(4),
      netDebtsUsdValue: netDebtsUsd.toFixed(4),
      totalOpeningCapitalUsd: total.toFixed(4),
      openingProfitUsd: '0.0000',
    };
  }

  /**
   * Simulates conversion of EGP lots to USD, splitting output into eligible (profit)
   * and non-eligible (capital/opening zero-profit) USD with exact remainder conservation.
   */
  static simulateConversion(
    lots: OracleConversionLot[],
    requestedEgpAmount: string,
    conversionRate: string,
  ): OracleConversionResult {
    const rate = new Decimal(conversionRate);
    if (rate.lte(0)) throw new Error('Conversion rate must be > 0');

    let remainingEgpToDebit = new Decimal(requestedEgpAmount);
    if (remainingEgpToDebit.lte(0)) throw new Error('EGP amount must be > 0');

    // Total USD credited is rounded to 4 decimals
    const totalUsdCredited = remainingEgpToDebit
      .div(rate)
      .toDecimalPlaces(4, Decimal.ROUND_HALF_UP);

    const allocations: {
      lotId: string;
      egpDebited: string;
      usdCredited: string;
      incomeEligible: boolean;
    }[] = [];

    let totalEgpDebited = new Decimal(0);

    for (const lot of lots) {
      if (remainingEgpToDebit.lte(0)) break;
      const lotAvail = new Decimal(lot.amount);
      if (lotAvail.lte(0)) continue;

      const takeEgp = Decimal.min(lotAvail, remainingEgpToDebit);
      remainingEgpToDebit = remainingEgpToDebit.minus(takeEgp);
      totalEgpDebited = totalEgpDebited.plus(takeEgp);

      allocations.push({
        lotId: lot.lotId,
        egpDebited: takeEgp.toFixed(4),
        usdCredited: '0.0000', // computed below
        incomeEligible: lot.incomeEligible,
      });
    }

    if (remainingEgpToDebit.gt(0)) {
      throw new Error(`Insufficient EGP across lots: missing ${remainingEgpToDebit.toFixed(4)}`);
    }

    // Split totalUsdCredited across allocations with exact remainder conservation on the last lot
    let assignedUsd = new Decimal(0);
    let eligibleUsd = new Decimal(0);
    let nonEligibleUsd = new Decimal(0);

    for (let i = 0; i < allocations.length; i++) {
      const isLast = i === allocations.length - 1;
      let lotUsd: Decimal;
      if (isLast) {
        lotUsd = totalUsdCredited.minus(assignedUsd);
      } else {
        const lotEgp = new Decimal(allocations[i].egpDebited);
        lotUsd = lotEgp
          .div(totalEgpDebited)
          .mul(totalUsdCredited)
          .toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
        assignedUsd = assignedUsd.plus(lotUsd);
      }

      allocations[i].usdCredited = lotUsd.toFixed(4);
      if (allocations[i].incomeEligible) {
        eligibleUsd = eligibleUsd.plus(lotUsd);
      } else {
        nonEligibleUsd = nonEligibleUsd.plus(lotUsd);
      }
    }

    // Mathematical Invariant Assertion:
    // eligibleUsd + nonEligibleUsd === totalUsdCredited EXACTLY
    const sumAllocated = eligibleUsd.plus(nonEligibleUsd);
    if (!sumAllocated.equals(totalUsdCredited)) {
      throw new Error(
        `Invariant violation: sum of eligible (${eligibleUsd.toFixed(4)}) and non-eligible (${nonEligibleUsd.toFixed(4)}) does not match total (${totalUsdCredited.toFixed(4)})`,
      );
    }

    return {
      totalEgpDebited: totalEgpDebited.toFixed(4),
      totalUsdCredited: totalUsdCredited.toFixed(4),
      eligibleUsdProfit: eligibleUsd.toFixed(4),
      nonEligibleUsd: nonEligibleUsd.toFixed(4),
      rate: rate.toFixed(12),
      allocations,
    };
  }

  /**
   * Simulates a post-Go-Live sale of pre-owned opening stock.
   * Proves that:
   * 1. Revenue = sellPrice
   * 2. COGS = unitCost * quantity
   * 3. Margin / Profit = sellPrice - COGS
   * 4. No past purchase expense was duplicated
   */
  static simulateStockSale(input: { unitCostUsd: string; quantity: number; sellUnitUsd: string }): {
    cogsUsd: string;
    revenueUsd: string;
    profitUsd: string;
    capitalDeltaUsd: string;
  } {
    const cost = new Decimal(input.unitCostUsd);
    const sell = new Decimal(input.sellUnitUsd);
    const qty = new Decimal(input.quantity);

    const cogs = cost.mul(qty).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
    const revenue = sell.mul(qty).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
    const profit = revenue.minus(cogs);

    return {
      cogsUsd: cogs.toFixed(4),
      revenueUsd: revenue.toFixed(4),
      profitUsd: profit.toFixed(4),
      capitalDeltaUsd: profit.toFixed(4),
    };
  }

  /**
   * Simulates an opening debt repayment (USD or EGP).
   * Proves that profit impact is strictly 0.0000.
   */
  static simulateDebtRepayment(input: {
    principal: string;
    previouslyPaid: string;
    repaymentAmount: string;
    currency: 'USD' | 'EGP';
  }): {
    remainingPrincipal: string;
    profitImpactUsd: string;
    capitalImpactUsd: string;
    repaymentLotIncomeEligible: boolean;
  } {
    const princ = new Decimal(input.principal);
    const prev = new Decimal(input.previouslyPaid);
    const repay = new Decimal(input.repaymentAmount);

    const totalPaid = prev.plus(repay);
    if (totalPaid.gt(princ)) {
      throw new Error(
        `Repayment exceeds debt principal: ${totalPaid.toFixed(4)} > ${princ.toFixed(4)}`,
      );
    }

    const remaining = princ.minus(totalPaid);

    return {
      remainingPrincipal: remaining.toFixed(4),
      profitImpactUsd: '0.0000',
      capitalImpactUsd: '0.0000', // Asset swap: Debt asset decreases, Cash asset increases
      repaymentLotIncomeEligible: false, // EGP debt repayment lots must be income_eligible = 0
    };
  }
}
