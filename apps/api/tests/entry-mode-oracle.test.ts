import assert from 'node:assert/strict';
import test from 'node:test';
import { EntryModeOracle, type OracleOpeningDraft } from './helpers/entry-mode-oracle';

test('oracle: calculateOpeningCapital computes exact capital breakdown and strictly 0.0000 opening profit', () => {
  const draft: OracleOpeningDraft = {
    balances: {
      usdCash: '1000.0000',
      huaweiUnits: '10000.0000',
      huaweiUsdPerUnit: '0.140000000000',
      cnyUnits: '7000.0000',
      cnyUsdPerUnit: '0.140000000000',
      baselineEgpRate: '50.000000000000',
      botUnspentUsd: '200.0000',
      botUnspentEgp: '5000.0000',
      botEgpRate: '50.000000000000',
      startWithoutBot: false,
    },
    egpLots: [
      { amount: '50000.0000', rateSnapshot: '50.000000000000' },
      { amount: '25500.0000', rateSnapshot: '51.000000000000' },
    ],
    stock: [
      { productId: 'prod-1', unitCostUsd: '4.0000', quantity: 75 },
      { productId: 'prod-2', unitCostUsd: '10.0000', quantity: 10 },
    ],
    debts: [
      {
        direction: 'Lent',
        personName: 'Ahmed',
        principal: '500.0000',
        paidAmount: '200.0000',
        currency: 'USD',
      },
      {
        direction: 'Borrowed',
        personName: 'Supplier X',
        principal: '400.0000',
        paidAmount: '200.0000',
        currency: 'USD',
      },
      {
        direction: 'Lent',
        personName: 'Khaled',
        principal: '10000.0000',
        paidAmount: '0.0000',
        currency: 'EGP',
        exchangeRate: '50.000000000000',
      },
    ],
    bills: [
      {
        name: 'Internet',
        amount: '600.0000',
        frequency: 'monthly',
        interval: 1,
        anchorDate: '2026-10-01T00:00:00Z',
        nextDueDate: '2026-11-01T00:00:00Z',
      },
    ],
    investments: [
      {
        name: 'Thndr Stocks',
        kind: 'direct_stocks',
        amountEgp: '50000.0000',
        startDate: '2026-10-15T00:00:00Z',
        exchangeRate: '50.000000000000',
      },
    ],
  };

  const summary = EntryModeOracle.calculateOpeningCapital(draft);

  // Verifications:
  // USD cash = 1,000.0000
  assert.equal(summary.usdCash, '1000.0000');
  // EGP lots = 50,000 / 50 + 25,500 / 51 = 1,000 + 500 = 1,500.0000
  assert.equal(summary.egpUsdValue, '1500.0000');
  // Huawei = 10,000 * 0.14 = 1,400.0000
  assert.equal(summary.huaweiUsdValue, '1400.0000');
  // CNY = 7,000 * 0.14 = 980.0000
  assert.equal(summary.cnyUsdValue, '980.0000');
  // Stock = 75 * 4 + 10 * 10 = 300 + 100 = 400.0000
  assert.equal(summary.stockUsdValue, '400.0000');
  // Bot = 200 + 5,000 / 50 = 300.0000
  assert.equal(summary.botUsdValue, '300.0000');
  // Investments = 50,000 / 50 = 1,000.0000
  assert.equal(summary.investmentsUsdValue, '1000.0000');
  // Net Debts = +300 (USD Lent remaining) - 200 (USD Borrowed remaining) + 200 (EGP Lent remaining: 10,000 / 50) = +300.0000
  assert.equal(summary.netDebtsUsdValue, '300.0000');

  // Total Opening Capital = 1000 + 1500 + 1400 + 980 + 400 + 300 + 1000 + 300 = 6,880.0000
  assert.equal(summary.totalOpeningCapitalUsd, '6880.0000');

  // Opening Profit MUST be exactly 0.0000
  assert.equal(summary.openingProfitUsd, '0.0000');
});

test('oracle: simulateConversion splits eligible and non-eligible USD with exact remainder conservation', () => {
  // Scenario 1: Mixed conversion (opening zero-profit lots vs customer profit lots)
  const lots = [
    {
      lotId: 'opening-lot-1',
      amount: '30000.0000',
      rateSnapshot: '50.000000000000',
      incomeEligible: false,
    },
    {
      lotId: 'customer-receipt-1',
      amount: '20000.0000',
      rateSnapshot: '50.000000000000',
      incomeEligible: true,
    },
  ];

  const result = EntryModeOracle.simulateConversion(lots, '50000.0000', '50.000000000000');

  assert.equal(result.totalEgpDebited, '50000.0000');
  assert.equal(result.totalUsdCredited, '1000.0000');
  assert.equal(result.nonEligibleUsd, '600.0000');
  assert.equal(result.eligibleUsdProfit, '400.0000');

  // Conservation check: 600 + 400 === 1000 exactly
  assert.equal(
    Number(result.eligibleUsdProfit) + Number(result.nonEligibleUsd),
    Number(result.totalUsdCredited),
  );
});

test('oracle: simulateConversion preserves exact cents across fractional 3-way lots', () => {
  // Scenario 2: 10,000 EGP converted at 49.876543210000 across 3 uneven lots
  const lots = [
    {
      lotId: 'opening-lot',
      amount: '3333.3333',
      rateSnapshot: '50.000000000000',
      incomeEligible: false,
    },
    {
      lotId: 'customer-1',
      amount: '3333.3333',
      rateSnapshot: '50.000000000000',
      incomeEligible: true,
    },
    {
      lotId: 'customer-2',
      amount: '3333.3334',
      rateSnapshot: '50.000000000000',
      incomeEligible: true,
    },
  ];

  const result = EntryModeOracle.simulateConversion(lots, '10000.0000', '49.876543210000');

  assert.equal(result.totalEgpDebited, '10000.0000');
  assert.equal(result.totalUsdCredited, '200.4950');

  // Assert sum of split equals totalUsdCredited exactly to 4 decimals
  const sumSplit = (
    parseFloat(result.eligibleUsdProfit) + parseFloat(result.nonEligibleUsd)
  ).toFixed(4);
  assert.equal(sumSplit, result.totalUsdCredited);
  assert.equal(result.allocations.length, 3);
});

test('oracle: simulateStockSale correctly reflects pre-owned stock margin and capital delta', () => {
  const sale = EntryModeOracle.simulateStockSale({
    unitCostUsd: '4.2500',
    quantity: 3,
    sellUnitUsd: '6.0000',
  });

  // Revenue = 3 * 6.0000 = 18.0000
  assert.equal(sale.revenueUsd, '18.0000');
  // COGS = 3 * 4.2500 = 12.7500
  assert.equal(sale.cogsUsd, '12.7500');
  // Profit = 18.0000 - 12.7500 = 5.2500
  assert.equal(sale.profitUsd, '5.2500');
  // Total Capital Delta = +5.2500
  assert.equal(sale.capitalDeltaUsd, '5.2500');
});

test('oracle: simulateDebtRepayment creates zero profit and zero capital delta', () => {
  const repayment = EntryModeOracle.simulateDebtRepayment({
    principal: '1000.0000',
    previouslyPaid: '200.0000',
    repaymentAmount: '300.0000',
    currency: 'USD',
  });

  assert.equal(repayment.remainingPrincipal, '500.0000');
  assert.equal(repayment.profitImpactUsd, '0.0000');
  assert.equal(repayment.capitalImpactUsd, '0.0000');
  assert.equal(repayment.repaymentLotIncomeEligible, false);
});
