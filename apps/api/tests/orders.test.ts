import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { withTestDatabase, cleanDatabase } from './helpers/database.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { seedCommerceFixture } from './helpers/fixtures.js';
import type { Actor, OrderDraftV2 } from '../src/shared/commerce.js';
import { ErrorCode } from '../src/shared/errors.js';
import { DomainError } from '../src/shared-kernel/domain-error.js';

describe('Automatic Order Quoting and Atomic Create (Task 6)', () => {
  const actor: Actor = {
    userId: '00000000-0000-0000-0000-000000000001',
    ipAddress: '127.0.0.1',
  };

  async function initZeroWallets(wallets: WalletService) {
    await wallets.initializeOpening(
      {
        operationId: `init-${randomUUID()}`,
        nativeWallets: [
          { asset: 'HUAWEI', units: '0', usdPerUnit: null },
          { asset: 'CNY', units: '0', usdPerUnit: null },
        ],
        egpLots: [],
      },
      actor,
    );
  }

  it('fully paid anonymous order succeeds and creates no debt', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      // Seed 1 pin for cardProductId (cost 4.00)
      const pinId = randomUUID();
      const enc = fixture.pinCipher.encrypt('TEST-PIN-111');
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (@id, @productId, @cipher, @iv, @hash, @kv, 4.0000, N'InStock', SYSUTCDATETIME())`,
        {
          id: pinId,
          productId: fixture.cardProductId,
          cipher: enc.cipher,
          iv: enc.iv,
          hash: 'hash-111',
          kv: enc.keyVersion,
        },
      );

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        contactId: null,
        customerName: null,
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      const quote = await orders.preview(draft);
      assert.equal(quote.totalSellPrice, '5.00');
      assert.equal(quote.paidAmount, '5.00');
      assert.equal(quote.debtAmount, '0.00');
      assert.ok(quote.pricingToken);

      const result = await orders.create(
        { ...draft, expectedPricingToken: quote.pricingToken },
        actor,
      );

      assert.equal(result.quote.totalSellPrice, '5.00');
      assert.equal(result.downloadableCodeCount, 1);

      // Check DB order
      const orderRow = await db.one<{ status: string; paidAmount: string; saleCurrency: string }>(
        `SELECT status, CONVERT(varchar(40), paid_amount) AS paidAmount, sale_currency AS saleCurrency
         FROM dbo.orders WHERE id = @id`,
        { id: result.id },
      );
      assert.equal(orderRow?.status, 'Completed');
      assert.equal(new Decimal(orderRow?.paidAmount ?? '0').toFixed(2), '5.00');
      assert.equal(orderRow?.saleCurrency, 'USD');

      // Check pin status
      const pinRow = await db.one<{ status: string; soldOrderId: string }>(
        `SELECT status, sold_order_id AS soldOrderId FROM dbo.pins WHERE id = @pinId`,
        { pinId },
      );
      assert.equal(pinRow?.status, 'Sold');
      assert.equal(pinRow?.soldOrderId.toLowerCase(), result.id.toLowerCase());

      // Debts should be zero
      const debtsCount = await db.one<{ count: number }>(
        `SELECT COUNT(*) AS count FROM dbo.debts WHERE order_id = @id`,
        { id: result.id },
      );
      assert.equal(debtsCount?.count, 0);

      // One USD receipt cash transaction
      const txRows = await db.query<{ amount: string; type: string; sourceKind: string }>(
        `SELECT CONVERT(varchar(40), amount) AS amount, type, source_kind AS sourceKind
         FROM dbo.transactions WHERE source_id = @id`,
        { id: result.id },
      );
      assert.equal(txRows.length, 1);
      assert.equal(txRows[0]!.type, 'income');
      assert.equal(new Decimal(txRows[0]!.amount).toFixed(2), '5.00');
      assert.equal(txRows[0]!.sourceKind, 'OrderReceipt');
    });
  });

  it('partial anonymous order fails with 400 validation error', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      // Seed 1 pin
      const enc = fixture.pinCipher.encrypt('TEST-PIN-222');
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (NEWID(), @productId, @cipher, @iv, @hash, @kv, 4.0000, N'InStock', SYSUTCDATETIME())`,
        {
          productId: fixture.cardProductId,
          cipher: enc.cipher,
          iv: enc.iv,
          hash: 'hash-222',
          kv: enc.keyVersion,
        },
      );

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: false,
        paidAmount: '2.00',
        contactId: null,
        customerName: null,
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      const quote = await orders.preview(draft);
      assert.equal(quote.debtAmount, '3.00');

      await assert.rejects(
        () => orders.create({ ...draft, expectedPricingToken: quote.pricingToken }, actor),
        (err: unknown) => {
          assert.ok(err instanceof DomainError);
          assert.equal(err.errorCode, ErrorCode.VALIDATION_ERROR);
          assert.equal(err.statusCode, 400);
          return true;
        },
      );
    });
  });

  it('partial named USD 5.00 / paid 2.00 creates debt 3.00 USD and records receipt', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      const enc = fixture.pinCipher.encrypt('TEST-PIN-333');
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (NEWID(), @productId, @cipher, @iv, @hash, @kv, 4.0000, N'InStock', SYSUTCDATETIME())`,
        {
          productId: fixture.cardProductId,
          cipher: enc.cipher,
          iv: enc.iv,
          hash: 'hash-333',
          kv: enc.keyVersion,
        },
      );

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: false,
        paidAmount: '2.00',
        customerName: 'Alice Customer',
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      const quote = await orders.preview(draft);
      const result = await orders.create(
        { ...draft, expectedPricingToken: quote.pricingToken },
        actor,
      );

      const orderRow = await db.one<{ status: string; paidAmount: string }>(
        `SELECT status, CONVERT(varchar(40), paid_amount) AS paidAmount FROM dbo.orders WHERE id = @id`,
        { id: result.id },
      );
      assert.equal(orderRow?.status, 'PartiallyPaid');
      assert.equal(new Decimal(orderRow?.paidAmount ?? '0').toFixed(2), '2.00');

      // Debt record created
      const debtRow = await db.one<{
        principal: string;
        currency: string;
        personName: string;
        direction: string;
        status: string;
      }>(
        `SELECT CONVERT(varchar(40), principal) AS principal, currency, person_name AS personName,
                direction, status
         FROM dbo.debts WHERE order_id = @id`,
        { id: result.id },
      );
      assert.equal(new Decimal(debtRow?.principal ?? '0').toFixed(2), '3.00');
      assert.equal(debtRow?.currency, 'USD');
      assert.equal(debtRow?.direction, 'Lent');
      assert.equal(debtRow?.personName, 'Alice Customer');
      assert.equal(debtRow?.status, 'Open');

      // Cash receipt of 2.00
      const txRow = await db.one<{ amount: string; type: string }>(
        `SELECT CONVERT(varchar(40), amount) AS amount, type FROM dbo.transactions WHERE source_id = @id`,
        { id: result.id },
      );
      assert.equal(new Decimal(txRow?.amount ?? '0').toFixed(2), '2.00');
      assert.equal(txRow?.type, 'income');
    });
  });

  it('EGP 5000 / paid 2500 creates debt 2500 EGP and wallet receipt 2500 only with zero USD income', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      // Configure EGP rate: 1000 EGP / USD (product sells for 5 USD => 5000 EGP)
      await wallets.setSellingRate(
        { operationId: 'op-set-rate', expectedVersion: 1, egpPerUsd: '1000.00' },
        actor,
      );

      const enc = fixture.pinCipher.encrypt('TEST-PIN-444');
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (NEWID(), @productId, @cipher, @iv, @hash, @kv, 4.0000, N'InStock', SYSUTCDATETIME())`,
        {
          productId: fixture.cardProductId,
          cipher: enc.cipher,
          iv: enc.iv,
          hash: 'hash-444',
          kv: enc.keyVersion,
        },
      );

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'EGP',
        fullyPaid: false,
        paidAmount: '2500.00',
        customerName: 'Ahmed EGP',
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      const quote = await orders.preview(draft);
      assert.equal(quote.totalSellPrice, '5000.00');
      assert.equal(quote.paidAmount, '2500.00');
      assert.equal(quote.debtAmount, '2500.00');

      const result = await orders.create(
        { ...draft, expectedPricingToken: quote.pricingToken },
        actor,
      );

      // Debt record created in EGP
      const debtRow = await db.one<{ principal: string; currency: string }>(
        `SELECT CONVERT(varchar(40), principal) AS principal, currency FROM dbo.debts WHERE order_id = @id`,
        { id: result.id },
      );
      assert.equal(new Decimal(debtRow?.principal ?? '0').toFixed(2), '2500.00');
      assert.equal(debtRow?.currency, 'EGP');

      // EGP wallet entry
      const walletEntries = await db.query<{
        asset: string;
        units: string;
        incomeEligible: boolean;
      }>(
        `SELECT asset, CONVERT(varchar(40), units) AS units, income_eligible AS incomeEligible
         FROM dbo.wallet_entries WHERE order_id = @id`,
        { id: result.id },
      );
      assert.equal(walletEntries.length, 1);
      assert.equal(walletEntries[0]!.asset, 'EGP');
      assert.equal(new Decimal(walletEntries[0]!.units).toFixed(2), '2500.00');
      assert.equal(walletEntries[0]!.incomeEligible, true);

      // EGP wallet balance
      const summary = await wallets.summary();
      const egpWallet = summary.wallets.find((w) => w.asset === 'EGP')!;
      assert.equal(new Decimal(egpWallet.balance).toFixed(2), '2500.00');

      // Zero USD transactions posted
      const txCount = await db.one<{ count: number }>(
        `SELECT COUNT(*) AS count FROM dbo.transactions WHERE source_id = @id`,
        { id: result.id },
      );
      assert.equal(txCount?.count, 0);
    });
  });

  it('fully paid browser paidAmount cannot lower server-computed payment', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      const enc = fixture.pinCipher.encrypt('TEST-PIN-555');
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (NEWID(), @productId, @cipher, @iv, @hash, @kv, 4.0000, N'InStock', SYSUTCDATETIME())`,
        {
          productId: fixture.cardProductId,
          cipher: enc.cipher,
          iv: enc.iv,
          hash: 'hash-555',
          kv: enc.keyVersion,
        },
      );

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        paidAmount: '1.00', // tampered attempt
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      const quote = await orders.preview(draft);
      // Server forces paidAmount = 5.00
      assert.equal(quote.paidAmount, '5.00');
      assert.equal(quote.debtAmount, '0.00');

      const result = await orders.create(
        { ...draft, expectedPricingToken: quote.pricingToken },
        actor,
      );
      assert.equal(result.quote.paidAmount, '5.00');

      const orderRow = await db.one<{ paidAmount: string; status: string }>(
        `SELECT CONVERT(varchar(40), paid_amount) AS paidAmount, status FROM dbo.orders WHERE id = @id`,
        { id: result.id },
      );
      assert.equal(new Decimal(orderRow?.paidAmount ?? '0').toFixed(2), '5.00');
      assert.equal(orderRow?.status, 'Completed');
    });
  });

  it('rate/product/stock changes between preview and save -> 409 PRICE_CHANGED and zero writes', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      const enc = fixture.pinCipher.encrypt('TEST-PIN-666');
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (NEWID(), @productId, @cipher, @iv, @hash, @kv, 4.0000, N'InStock', SYSUTCDATETIME())`,
        {
          productId: fixture.cardProductId,
          cipher: enc.cipher,
          iv: enc.iv,
          hash: 'hash-666',
          kv: enc.keyVersion,
        },
      );

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      const previewQuote = await orders.preview(draft);

      // Mutate catalog: bump selling price and pricing_version
      await db.exec(
        `UPDATE dbo.products SET default_sell_price = 7.0000, pricing_version = pricing_version + 1
         WHERE id = @id`,
        { id: fixture.cardProductId },
      );

      // Try creating with stale expectedPricingToken
      await assert.rejects(
        () => orders.create({ ...draft, expectedPricingToken: previewQuote.pricingToken }, actor),
        (err: unknown) => {
          assert.ok(err instanceof DomainError);
          assert.equal(err.errorCode, ErrorCode.PRICE_CHANGED);
          assert.equal(err.statusCode, 409);
          const details = err.details as { quote: { totalSellPrice: string } };
          assert.equal(details.quote.totalSellPrice, '7.00');
          return true;
        },
      );

      // Zero orders created
      const ordersCount = await db.one<{ count: number }>(
        `SELECT COUNT(*) AS count FROM dbo.orders`,
      );
      assert.equal(ordersCount?.count, 0);
    });
  });

  it('same unchanged quote remains usable with a new customer name', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      const enc = fixture.pinCipher.encrypt('TEST-PIN-777');
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (NEWID(), @productId, @cipher, @iv, @hash, @kv, 4.0000, N'InStock', SYSUTCDATETIME())`,
        {
          productId: fixture.cardProductId,
          cipher: enc.cipher,
          iv: enc.iv,
          hash: 'hash-777',
          kv: enc.keyVersion,
        },
      );

      // Preview without customer
      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      const quote = await orders.preview(draft);

      // Create with a new customer name using the exact same quote token
      const result = await orders.create(
        {
          ...draft,
          customerName: 'New Customer Bob',
          expectedPricingToken: quote.pricingToken,
        },
        actor,
      );

      const row = await db.one<{ customerName: string }>(
        `SELECT customer_name AS customerName FROM dbo.orders WHERE id = @id`,
        { id: result.id },
      );
      assert.equal(row?.customerName, 'New Customer Bob');
    });
  });

  it('missing or invalid expected token fails save', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      const enc = fixture.pinCipher.encrypt('TEST-PIN-888');
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (NEWID(), @productId, @cipher, @iv, @hash, @kv, 4.0000, N'InStock', SYSUTCDATETIME())`,
        {
          productId: fixture.cardProductId,
          cipher: enc.cipher,
          iv: enc.iv,
          hash: 'hash-888',
          kv: enc.keyVersion,
        },
      );

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      // Missing token
      await assert.rejects(
        () => orders.create({ ...draft, expectedPricingToken: undefined }, actor),
        (err: unknown) => {
          assert.ok(err instanceof DomainError);
          assert.equal(err.errorCode, ErrorCode.VALIDATION_ERROR);
          assert.equal(err.statusCode, 400);
          return true;
        },
      );

      // Bogus token
      await assert.rejects(
        () => orders.create({ ...draft, expectedPricingToken: 'invalid_sha256_hex_token' }, actor),
        (err: unknown) => {
          assert.ok(err instanceof DomainError);
          assert.equal(err.errorCode, ErrorCode.PRICE_CHANGED);
          assert.equal(err.statusCode, 409);
          return true;
        },
      );
    });
  });

  it('informational cost 4 / margin 1 with USD receipt 5, without expense 4 for prepaid 200-point product', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      // Purchase 5000 Huawei points for 100 USD (rate 0.02 $/point)
      // This writes ONE expense of 100 USD
      await wallets.purchase(
        {
          operationId: 'op-buy-huawei-5000',
          asset: 'HUAWEI',
          unitsReceived: '5000',
          usdPaid: '100.00',
          date: new Date().toISOString(),
        },
        actor,
      );

      // Huawei product sells for 5.00 USD and costs 200 points
      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'TopUp',
            productId: fixture.huaweiProductId,
            quantity: 1,
          },
        ],
      };

      const quote = await orders.preview(draft);
      assert.equal(quote.lines[0]!.nativeUnitsTotal, '200.0000');
      assert.equal(quote.lines[0]!.usdPerUnitSnapshot, '0.020000000000');
      assert.equal(quote.lines[0]!.lineCostUsd, '4.0000');
      assert.equal(quote.totalSellPrice, '5.00');
      assert.equal(quote.costUsdSnapshot, '4.0000');
      assert.equal(quote.estimatedMarginUsd, '1.0000');

      const result = await orders.create(
        { ...draft, expectedPricingToken: quote.pricingToken },
        actor,
      );

      // Huawei wallet balance reduced by 200 (5000 -> 4800)
      const summary = await wallets.summary();
      const huaweiWallet = summary.wallets.find((w) => w.asset === 'HUAWEI')!;
      assert.equal(new Decimal(huaweiWallet.balance).toFixed(0), '4800');

      // Transactions check:
      // Should have:
      // 1. Initial wallet purchase expense 100.00
      // 2. Order receipt income 5.00
      // MUST NOT have any new expense of 4.00!
      const expenses = await db.query<{ amount: string; sourceKind: string }>(
        `SELECT CONVERT(varchar(40), amount) AS amount, source_kind AS sourceKind
         FROM dbo.transactions WHERE type = 'expense'`,
      );
      assert.equal(expenses.length, 1);
      assert.equal(new Decimal(expenses[0]!.amount).toFixed(2), '100.00');
      assert.equal(expenses[0]!.sourceKind, 'WalletPurchase');

      const incomes = await db.query<{ amount: string; sourceKind: string }>(
        `SELECT CONVERT(varchar(40), amount) AS amount, source_kind AS sourceKind
         FROM dbo.transactions WHERE type = 'income' AND source_id = @id`,
        { id: result.id },
      );
      assert.equal(incomes.length, 1);
      assert.equal(new Decimal(incomes[0]!.amount).toFixed(2), '5.00');
      assert.equal(incomes[0]!.sourceKind, 'OrderReceipt');
    });
  });

  it('direct USD 4 external yields one expense 4 and receipt 5', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'External',
            productId: fixture.cardProductId,
            quantity: 1,
            nativeUnitCost: '4.0000',
          },
        ],
      };

      const quote = await orders.preview(draft);
      assert.equal(quote.lines[0]!.lineCostUsd, '4.0000');
      assert.equal(quote.totalSellPrice, '5.00');

      const result = await orders.create(
        { ...draft, expectedPricingToken: quote.pricingToken },
        actor,
      );

      // Verify transactions for this order: 1 expense of 4.00, 1 receipt of 5.00
      const txRows = await db.query<{ type: string; amount: string; sourceKind: string }>(
        `SELECT type, CONVERT(varchar(40), amount) AS amount, source_kind AS sourceKind
         FROM dbo.transactions WHERE source_id = @id ORDER BY type`,
        { id: result.id },
      );
      assert.equal(txRows.length, 2);
      const exp = txRows.find((t) => t.type === 'expense')!;
      assert.equal(new Decimal(exp.amount).toFixed(2), '4.00');
      assert.equal(exp.sourceKind, 'OrderPurchase');

      const inc = txRows.find((t) => t.type === 'income')!;
      assert.equal(new Decimal(inc.amount).toFixed(2), '5.00');
      assert.equal(inc.sourceKind, 'OrderReceipt');
    });
  });

  it('stock import expense survives sale without another cost posting', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      // Simulate stock import expense that happened previously
      await db.exec(
        `INSERT INTO dbo.transactions (
           id, currency, type, amount, date, category_id, source_kind, source_id,
           operation_id, effect_key, accounting_version, profit_eligible
         ) VALUES (
           NEWID(), N'USD', N'expense', 4.00, SYSUTCDATETIME(),
           (SELECT TOP 1 id FROM dbo.categories WHERE type = 'expense'),
           N'StockImport', NEWID(), N'op-import-1', N'import-eff-1', 2, 1
         )`,
      );

      // Seed pin in stock
      const enc = fixture.pinCipher.encrypt('TEST-PIN-999');
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (NEWID(), @productId, @cipher, @iv, @hash, @kv, 4.0000, N'InStock', SYSUTCDATETIME())`,
        {
          productId: fixture.cardProductId,
          cipher: enc.cipher,
          iv: enc.iv,
          hash: 'hash-999',
          kv: enc.keyVersion,
        },
      );

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      const quote = await orders.preview(draft);
      const result = await orders.create(
        { ...draft, expectedPricingToken: quote.pricingToken },
        actor,
      );

      // Check total transactions: still exactly 1 expense (the original StockImport) and 1 receipt
      const expenses = await db.query<{ amount: string; sourceKind: string }>(
        `SELECT CONVERT(varchar(40), amount) AS amount, source_kind AS sourceKind
         FROM dbo.transactions WHERE type = 'expense'`,
      );
      assert.equal(expenses.length, 1);
      assert.equal(expenses[0]!.sourceKind, 'StockImport');

      const receipts = await db.query<{ amount: string; sourceKind: string }>(
        `SELECT CONVERT(varchar(40), amount) AS amount, source_kind AS sourceKind
         FROM dbo.transactions WHERE type = 'income' AND source_id = @id`,
        { id: result.id },
      );
      assert.equal(receipts.length, 1);
      assert.equal(new Decimal(receipts[0]!.amount).toFixed(2), '5.00');
    });
  });

  it('cards without optional codes save and downloadableCodeCount is zero', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'External',
            productId: fixture.cardProductId,
            quantity: 2,
            nativeUnitCost: '4.0000',
            // no codes passed
          },
        ],
      };

      const quote = await orders.preview(draft);
      const result = await orders.create(
        { ...draft, expectedPricingToken: quote.pricingToken },
        actor,
      );

      assert.equal(result.downloadableCodeCount, 0);

      const downloadResult = await orders.download(result.id, actor);
      assert.equal(downloadResult.text, '');
    });
  });

  it('rejects order if products belong to different subcategories', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      const draft: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
          {
            source: 'TopUp',
            productId: fixture.huaweiProductId,
            quantity: 1,
          },
        ],
      };

      await assert.rejects(
        () => orders.preview(draft),
        (err: unknown) => {
          assert.ok(err instanceof DomainError);
          assert.equal(err.errorCode, ErrorCode.VALIDATION_ERROR);
          assert.equal(err.statusCode, 400);
          return true;
        },
      );
    });
  });

  it('rejects source incompatibility with subcategory fulfillment kind', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      // Card product with TopUp source
      const badDraft1: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'TopUp',
            productId: fixture.cardProductId,
            quantity: 1,
          },
        ],
      };

      await assert.rejects(
        () => orders.preview(badDraft1),
        (err: unknown) => {
          assert.ok(err instanceof DomainError);
          assert.equal(err.errorCode, ErrorCode.VALIDATION_ERROR);
          return true;
        },
      );

      // TopUp product with Stock source
      const badDraft2: OrderDraftV2 = {
        operationId: `op-${randomUUID()}`,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'Stock',
            productId: fixture.huaweiProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      await assert.rejects(
        () => orders.preview(badDraft2),
        (err: unknown) => {
          assert.ok(err instanceof DomainError);
          assert.equal(err.errorCode, ErrorCode.VALIDATION_ERROR);
          return true;
        },
      );
    });
  });

  it('idempotent create replay returns identical result without duplicate mutations', async () => {
    await withTestDatabase(async (db) => {
      await cleanDatabase(db);
      const fixture = await seedCommerceFixture(db);
      const wallets = new WalletService(db);
      await initZeroWallets(wallets);
      const orders = new OrdersService(db, fixture.pinCipher, wallets);

      const enc = fixture.pinCipher.encrypt('TEST-PIN-IDEM');
      await db.exec(
        `INSERT INTO dbo.pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, status, added_at)
         VALUES (NEWID(), @productId, @cipher, @iv, @hash, @kv, 4.0000, N'InStock', SYSUTCDATETIME())`,
        {
          productId: fixture.cardProductId,
          cipher: enc.cipher,
          iv: enc.iv,
          hash: 'hash-idem',
          kv: enc.keyVersion,
        },
      );

      const operationId = 'op-replay-order-1';
      const draft: OrderDraftV2 = {
        operationId,
        date: new Date().toISOString(),
        saleCurrency: 'USD',
        fullyPaid: true,
        lines: [
          {
            source: 'Stock',
            productId: fixture.cardProductId,
            quantity: 1,
            strategy: 'fifo',
          },
        ],
      };

      const quote = await orders.preview(draft);
      const result1 = await orders.create(
        { ...draft, expectedPricingToken: quote.pricingToken },
        actor,
      );

      // Replay with identical payload and operationId
      const result2 = await orders.create(
        { ...draft, expectedPricingToken: quote.pricingToken },
        actor,
      );

      assert.equal(result1.id, result2.id);
      assert.equal(result1.number, result2.number);

      // Verify database has exactly 1 order
      const ordersCount = await db.one<{ count: number }>(
        `SELECT COUNT(*) AS count FROM dbo.orders`,
      );
      assert.equal(ordersCount?.count, 1);
    });
  });
});
