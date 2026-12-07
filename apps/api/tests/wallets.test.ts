import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withTestDatabase, cleanDatabase } from './helpers/database.js';
import { seedCommerceFixture } from './helpers/fixtures.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import type { Actor } from '../src/shared/commerce.js';

describe('Wallet and Exchange Integration', () => {
  const actor: Actor = {
    userId: '00000000-0000-0000-0000-000000000001',
    ipAddress: '127.0.0.1',
  };

  it('handles one-time opening setup and blocks ordinary financial operations before setup', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const wallets = new WalletService(db);

      // Verify initialization is required
      const summaryBefore = await wallets.summary();
      assert.equal(summaryBefore.initializationRequired, true);

      // Financial operations before setup should reject
      await assert.rejects(
        () =>
          wallets.purchase(
            {
              operationId: 'op-p-before',
              asset: 'HUAWEI',
              unitsReceived: '5000',
              usdPaid: '100',
              date: new Date().toISOString(),
            },
            actor,
          ),
        /Bookkeeping setup required/,
      );

      // Perform opening setup
      const opResult = await wallets.initializeOpening(
        {
          operationId: 'op-init-1',
          nativeWallets: [
            { asset: 'HUAWEI', units: '1000', usdPerUnit: '0.01' },
            { asset: 'CNY', units: '0', usdPerUnit: null },
          ],
          egpLots: [
            { amount: '5320', incomeEligible: true },
            { amount: '5320', incomeEligible: false },
          ],
        },
        actor,
      );
      assert.equal(opResult.success, true);

      const summaryAfter = await wallets.summary();
      assert.equal(summaryAfter.initializationRequired, false);

      const huawei = summaryAfter.wallets.find((w) => w.asset === 'HUAWEI')!;
      assert.equal(huawei.balance, '1000');
      assert.equal(huawei.valuationUsd, '10.0000');

      const egp = summaryAfter.wallets.find((w) => w.asset === 'EGP')!;
      assert.equal(egp.balance, '10640.0000');

      // Verify no purchase expenses were created by opening
      const expenses = await db.query(
        `SELECT * FROM dbo.transactions WHERE source_kind = 'WalletPurchase'`,
      );
      assert.equal(expenses.length, 0);

      // Replay setup should be idempotent
      const replayResult = await wallets.initializeOpening(
        {
          operationId: 'op-init-1',
          nativeWallets: [
            { asset: 'HUAWEI', units: '1000', usdPerUnit: '0.01' },
            { asset: 'CNY', units: '0', usdPerUnit: null },
          ],
          egpLots: [
            { amount: '5320', incomeEligible: true },
            { amount: '5320', incomeEligible: false },
          ],
        },
        actor,
      );
      assert.equal(replayResult.success, true);

      // Distinct second setup should reject
      await assert.rejects(
        () =>
          wallets.initializeOpening(
            {
              operationId: 'op-init-2',
              nativeWallets: [
                { asset: 'HUAWEI', units: '0', usdPerUnit: null },
                { asset: 'CNY', units: '0', usdPerUnit: null },
              ],
              egpLots: [],
            },
            actor,
          ),
        /already initialized/,
      );
    });
  });

  it('processes Huawei purchase (A1-A4 acceptance sequence)', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const wallets = new WalletService(db);

      // Setup explicit zero opening
      await wallets.initializeOpening(
        {
          operationId: 'op-init-zero',
          nativeWallets: [
            { asset: 'HUAWEI', units: '0', usdPerUnit: null },
            { asset: 'CNY', units: '0', usdPerUnit: null },
          ],
          egpLots: [],
        },
        actor,
      );

      // A1: Buy 5,000 Huawei for $100
      await wallets.purchase(
        {
          operationId: 'op-buy-1',
          asset: 'HUAWEI',
          unitsReceived: '5000',
          usdPaid: '100',
          date: new Date().toISOString(),
          note: 'First purchase',
        },
        actor,
      );

      let summary = await wallets.summary();
      let huawei = summary.wallets.find((w) => w.asset === 'HUAWEI')!;
      assert.equal(huawei.balance, '5000');
      assert.equal(huawei.usdPerUnit, '0.020000000000');
      assert.equal(huawei.valuationUsd, '100.0000');

      // Check transaction posted exactly once
      const txRows = await db.query<{ amount: number; type: string; profitEligible: boolean }>(
        `SELECT amount, type, profit_eligible AS profitEligible
         FROM dbo.transactions
         WHERE operation_id = 'op-buy-1'`,
      );
      assert.equal(txRows.length, 1);
      assert.equal(Number(txRows[0]!.amount), 100);
      assert.equal(txRows[0]!.type, 'expense');
      assert.equal(txRows[0]!.profitEligible, true);

      // A2 simulated spend: consume 200 points
      const fixture = await seedCommerceFixture(db);
      const orderId = randomUUID();
      const lineId = randomUUID();
      await db.exec(
        `INSERT INTO dbo.orders (id, date, total_sell_price, status)
         VALUES (@orderId, SYSUTCDATETIME(), 5, 'Completed')`,
        { orderId },
      );
      await db.exec(
        `INSERT INTO dbo.order_lines (id, order_id, product_id, source, quantity, unit_cost)
         VALUES (@lineId, @orderId, @productId, 'TopUp', 1, 4)`,
        { lineId, orderId, productId: fixture.huaweiProductId },
      );

      await db.transaction(async (tx) => {
        await wallets.consume(tx, {
          asset: 'HUAWEI',
          units: '200',
          operationId: 'op-spend-1',
          effectKey: 'spend_200',
          orderId,
          lineId,
          date: new Date(),
        });
      });

      summary = await wallets.summary();
      huawei = summary.wallets.find((w) => w.asset === 'HUAWEI')!;
      assert.equal(huawei.balance, '4800');
      assert.equal(huawei.valuationUsd, '96.0000');

      // Crucial rule: spending creates NO new USD expense!
      const allExpenses = await db.query(`SELECT * FROM dbo.transactions WHERE type = 'expense'`);
      assert.equal(allExpenses.length, 1); // Still only the $100 purchase expense

      // A4 reval: hold remaining and buy 1,000 for $20
      await wallets.purchase(
        {
          operationId: 'op-buy-2',
          asset: 'HUAWEI',
          unitsReceived: '1000',
          usdPaid: '20',
          date: new Date().toISOString(),
        },
        actor,
      );

      summary = await wallets.summary();
      huawei = summary.wallets.find((w) => w.asset === 'HUAWEI')!;
      assert.equal(huawei.balance, '5800');
      assert.equal(huawei.usdPerUnit, '0.020000000000');
      assert.equal(huawei.valuationUsd, '116.0000');
    });
  });

  it('manages customer selling rate and EGP conversions (A11-A12 acceptance sequence)', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const wallets = new WalletService(db);

      // Setup with EGP opening balance of 10,640 (opening lot)
      await wallets.initializeOpening(
        {
          operationId: 'op-init-egp',
          nativeWallets: [
            { asset: 'HUAWEI', units: '0', usdPerUnit: null },
            { asset: 'CNY', units: '0', usdPerUnit: null },
          ],
          egpLots: [{ amount: '10640.00', incomeEligible: false }],
        },
        actor,
      );

      // Set selling rate to 50
      await wallets.setSellingRate(
        {
          operationId: 'op-rate-1',
          egpPerUsd: '50.00',
          expectedVersion: 1,
        },
        actor,
      );

      let summary = await wallets.summary();
      assert.equal(summary.exchange.egpPerUsd, '50.000000000000');

      // Version mismatch should fail
      await assert.rejects(
        () =>
          wallets.setSellingRate(
            {
              operationId: 'op-rate-stale',
              egpPerUsd: '51.00',
              expectedVersion: 1, // expectedVersion is now 2
            },
            actor,
          ),
        /version mismatch/,
      );

      // A11: Convert $200 USD at actual rate 53.2 (debits 10,640 EGP)
      const conversion = {
        operationId: 'op-conv-1',
        egpSpent: '10640.00',
        egpPerUsd: '53.20',
        date: new Date().toISOString(),
      };
      await wallets.convert(conversion, actor);
      await wallets.convert(conversion, actor);

      summary = await wallets.summary();
      const egp = summary.wallets.find((w) => w.asset === 'EGP')!;
      assert.equal(egp.balance, '0.0000');
      // Actual conversion rate becomes the saved rate for future EGP quotes.
      assert.equal(summary.exchange.egpPerUsd, '53.200000000000');
      assert.equal(summary.exchange.version, 3);

      // Check USD income transaction was posted
      const incomes = await db.query<{ amount: number; profitEligible: boolean }>(
        `SELECT amount, profit_eligible AS profitEligible
         FROM dbo.transactions
         WHERE source_kind = 'FxConversion'`,
      );
      assert.equal(incomes.length, 1);
      assert.equal(Number(incomes[0]!.amount), 200);
      assert.equal(incomes[0]!.profitEligible, true);
    });
  });

  it('A12: cancels an order after a mixed conversion spanning orders A and B', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const wallets = new WalletService(db);

      // Init explicit zero
      await wallets.initializeOpening(
        {
          operationId: 'op-init-ab',
          nativeWallets: [
            { asset: 'HUAWEI', units: '0', usdPerUnit: null },
            { asset: 'CNY', units: '0', usdPerUnit: null },
          ],
          egpLots: [],
        },
        actor,
      );

      const orderAId = randomUUID();
      const orderBId = randomUUID();
      const payAId = randomUUID();
      const payBId = randomUUID();

      await db.exec(
        `INSERT INTO dbo.orders (id, date, total_sell_price, sale_currency, status)
         VALUES (@id, SYSUTCDATETIME(), 5320, 'EGP', 'Completed')`,
        { id: orderAId },
      );
      await db.exec(
        `INSERT INTO dbo.orders (id, date, total_sell_price, sale_currency, status)
         VALUES (@id, SYSUTCDATETIME(), 5320, 'EGP', 'Completed')`,
        { id: orderBId },
      );

      await db.exec(
        `INSERT INTO dbo.order_payments (id, order_id, amount, currency, date)
         VALUES (@payAId, @orderAId, 5320, 'EGP', SYSUTCDATETIME()),
                (@payBId, @orderBId, 5320, 'EGP', SYSUTCDATETIME())`,
        { payAId, payBId, orderAId, orderBId },
      );

      // Seed order receipts: Order A = 5320 EGP, Order B = 5320 EGP
      await db.transaction(async (tx) => {
        await wallets.receiveEgp(tx, {
          amount: '5320.00',
          operationId: 'op-pay-a',
          effectKey: 'receipt',
          orderId: orderAId,
          paymentId: payAId,
          date: new Date(),
        });
        await wallets.receiveEgp(tx, {
          amount: '5320.00',
          operationId: 'op-pay-b',
          effectKey: 'receipt',
          orderId: orderBId,
          paymentId: payBId,
          date: new Date(),
        });
      });

      let summary = await wallets.summary();
      assert.equal(summary.wallets.find((w) => w.asset === 'EGP')!.balance, '10640.0000');

      // Convert 10640 EGP for $200 USD (consumes both lots equally: $100 from A, $100 from B)
      await wallets.convert(
        {
          operationId: 'op-conv-ab',
          usdReceived: '200.00',
          egpPerUsd: '53.20',
          date: new Date().toISOString(),
        },
        actor,
      );

      summary = await wallets.summary();
      assert.equal(summary.wallets.find((w) => w.asset === 'EGP')!.balance, '0.0000');

      // Now cancel Order A!
      await db.transaction(async (tx) => {
        await wallets.reverseOrderMovements(tx, orderAId, 'op-cancel-a', new Date());
      });

      summary = await wallets.summary();
      // Final EGP balance should still be 0.00 (Order A restored 5320 converted EGP then reversed 5320 receipt)
      assert.equal(summary.wallets.find((w) => w.asset === 'EGP')!.balance, '0.0000');

      // Check that a conversion correction of $100 expense was posted for Order A's share
      const corrections = await db.query<{ amount: number; type: string }>(
        `SELECT amount, type FROM dbo.transactions WHERE source_kind = 'FxCorrection'`,
      );
      assert.equal(corrections.length, 1);
      assert.equal(Number(corrections[0]!.amount), 100);

      // Order B's portion ($100 effective income) survives untouched!
    });
  });
});
