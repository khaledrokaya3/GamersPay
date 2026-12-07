import test from 'node:test';
import assert from 'node:assert/strict';
import { OrdersService } from '../src/modules/orders/orders.service';
import { ReportsService } from '../src/modules/reports/reports.service';
import type { Database } from '../src/db/database';
import type { PinCipher } from '../src/modules/inventory/infrastructure/pin-cipher';
import type { WalletService } from '../src/modules/wallets/wallet.service';

test('order summary calculates realized loss on partial payment and expected profit when fully paid', () => {
  const service = new OrdersService({} as Database, {} as PinCipher, {} as WalletService);

  // Scenario from prompt: Cost = 1.00 USD, Total = 2.00 USD, Paid = 0.50 USD
  const partialOrder = {
    id: 'ord-1',
    number: 3,
    date: new Date('2026-11-05T10:00:00Z'),
    contactId: null,
    customerName: 'Customer',
    saleCurrency: 'USD' as const,
    accountingVersion: 2,
    sellingRateSnapshot: null,
    usdListTotal: '2.0000',
    costUsdSnapshot: '1.0000',
    totalSellPrice: '2.00',
    paidAmount: '0.50',
    refundedAmount: '0.00',
    status: 'PartiallyPaid',
    notes: null,
  };

  const summary = (
    service as unknown as {
      summary: (o: typeof partialOrder) => {
        tradingProfitUsd: string | null;
        expectedProfitUsd: string | null;
        realizedProfitUsd: string | null;
      };
    }
  ).summary(partialOrder);

  // Cash realized: 0.50 paid - 1.00 cost = -0.50 USD loss
  assert.equal(summary.realizedProfitUsd, '-0.5000');
  // Accrual expected: 2.00 total - 1.00 cost = +1.00 USD profit
  assert.equal(summary.expectedProfitUsd, '1.0000');
  // Primary tradingProfitUsd reflects realized loss until fully paid
  assert.equal(summary.tradingProfitUsd, '-0.5000');

  // When customer pays in full:
  const completedOrder = {
    ...partialOrder,
    paidAmount: '2.00',
    status: 'Completed',
  };

  const completedSummary = (
    service as unknown as {
      summary: (o: typeof completedOrder) => {
        tradingProfitUsd: string | null;
        expectedProfitUsd: string | null;
        realizedProfitUsd: string | null;
      };
    }
  ).summary(completedOrder);

  assert.equal(completedSummary.tradingProfitUsd, '1.0000');
  assert.equal(completedSummary.realizedProfitUsd, '1.0000');
  assert.equal(completedSummary.expectedProfitUsd, '1.0000');
});

test('capitalDailyLedger realizes cash loss on day 1 and debt collection profit on day 2', async () => {
  const day1From = new Date('2026-11-05T00:00:00Z');
  const day1To = new Date('2026-11-06T00:00:00Z');

  const day2From = new Date('2026-11-07T00:00:00Z');
  const day2To = new Date('2026-11-08T00:00:00Z');

  const mockDb = {
    one: async () => ({ egpPerUsd: '50.0000' }),
    query: async (sql: string, params: Record<string, unknown>) => {
      // 1. Day 1: Order created with 1 line (Cost = 1.00, Sell = 2.00, Paid today = 0.50)
      if (sql.includes('FROM dbo.orders o') && sql.includes('JOIN dbo.order_lines ol')) {
        const fromDate = params.from as Date;
        if (fromDate.getTime() === day1From.getTime()) {
          return [
            {
              id: 'ord-3',
              number: 3,
              date: new Date('2026-11-05T12:00:00Z'),
              saleCurrency: 'USD',
              sellingRateSnapshot: null,
              lineId: 'line-3',
              quantity: 1,
              fulfillmentKind: 'TopUp',
              purchaseAsset: 'USD',
              lineCostUsd: '1.0000',
              sellTotalUsd: '2.0000',
              sellTotal: '2.0000',
              gameName: 'PUBG',
              productName: '60UC',
            },
          ];
        }
        return [];
      }

      // Payments made on that day for orders created on that day
      if (sql.includes('paidToday') && sql.includes('o.date >= @from')) {
        const fromDate = params.from as Date;
        if (fromDate.getTime() === day1From.getTime()) {
          return [{ orderId: 'ord-3', paidToday: '0.50' }];
        }
        return [];
      }

      // Prior order debt payments collected on that day
      if (sql.includes('amountPaid') && sql.includes('o.date < @from')) {
        const fromDate = params.from as Date;
        if (fromDate.getTime() === day2From.getTime()) {
          // On Day 2, remaining 1.50 USD is collected for Order #3 (created prior to day 2)
          return [
            {
              paymentId: 'pay-2',
              orderId: 'ord-3',
              orderNumber: 3,
              customerName: 'Customer',
              saleCurrency: 'USD',
              sellingRateSnapshot: null,
              fulfillmentKind: 'TopUp',
              purchaseAsset: 'USD',
              productName: '60UC',
              amountPaid: '1.50',
            },
          ];
        }
        return [];
      }

      return [];
    },
  } as unknown as Database;

  const reports = new ReportsService(mockDb);

  // Check Day 1 Ledger:
  const day1Ledger = await reports.capitalDailyLedger(day1From, day1To);
  // Day 1: 0.50 paid - 1.00 cost = -0.50 USD loss
  assert.equal(day1Ledger.positiveProfitUsd, '0.0000');
  assert.equal(day1Ledger.negativeExpenseUsd, '0.5000');
  assert.equal(day1Ledger.netChangeUsd, '-0.5000');

  // Check Day 2 Ledger:
  const day2Ledger = await reports.capitalDailyLedger(day2From, day2To);
  // Day 2: 1.50 debt collected for prior order = +1.50 USD profit
  assert.equal(day2Ledger.positiveProfitUsd, '1.5000');
  assert.equal(day2Ledger.negativeExpenseUsd, '0.0000');
  assert.equal(day2Ledger.netChangeUsd, '1.5000');
});

test('capitalSummary excludes customer order debts from total capital', async () => {
  const executedSqls: string[] = [];
  const mockDb = {
    one: async (sql: string) => {
      executedSqls.push(sql);
      if (sql.includes('exchange_settings')) return { egpPerUsd: '50.0000' };
      if (sql.includes('investments')) return { principal: '0', balance: '0' };
      if (sql.includes('bot_inventory_batches')) return { expenseUsd: '0.0000' };
      if (sql.includes('transactions')) return { balance: '0.5000' }; // 0.50 USD cash in hand
      if (sql.includes('bot_integration_state'))
        return {
          openingUsd: '0.0000',
          openingEgp: '0.0000',
          openingEgpRate: null,
          openingStockCostUsd: '0.0000',
        };
      return null;
    },
    query: async (sql: string) => {
      executedSqls.push(sql);
      if (sql.includes('FROM pins')) return []; // 0 stock pins
      if (sql.includes('FROM wallets')) return []; // 0 wallets
      if (sql.includes('FROM dbo.bot_events')) return [];
      if (sql.includes('FROM debts')) {
        // Assert that the query specifies order_id IS NULL so customer order debts are excluded
        assert.ok(sql.includes('order_id IS NULL'), 'debts query must filter out order_id');
        return [];
      }
      return [];
    },
  } as unknown as Database;

  const reports = new ReportsService(mockDb);
  const summary = await reports.capitalSummary();

  // Total Capital only includes cash (0.50) without 1.50 order debt
  assert.equal(summary.usdCash.balanceUsd, '0.5000');
  assert.equal(summary.totalCapitalUsd, '0.5000');
});
