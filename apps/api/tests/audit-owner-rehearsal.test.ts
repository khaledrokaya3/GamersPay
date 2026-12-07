import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';
import { createTestPinCipher } from './helpers/fixtures.js';
import { SystemClock } from '../src/shared-kernel/clock.js';
import { EnvService } from '../src/config/env.service.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import { EntryModeService } from '../src/modules/entry-mode/entry-mode.service.js';
import { InvestmentsService } from '../src/modules/investments/investments.service.js';
import { FinanceService } from '../src/modules/finance/finance.service.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';
import { ReportsService } from '../src/modules/reports/reports.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';

const root = resolve(__dirname, '../../..');

async function executeSqlScript(sql: LocalDb, filePath: string) {
  const content = await readFile(filePath, 'utf8');
  for (const batch of content.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
    if (batch.trim()) await sql.exec(batch);
  }
}

const actor = {
  userId: '00000000-0000-0000-0000-000000000001',
  role: 'owner',
  ipAddress: '127.0.0.1',
  userAgent: 'audit-rehearsal',
};

const dummyEnv = {
  config: {
    pinEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    pinHmacKey: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  },
} as unknown as EnvService;

test(
  'ROUND 7 ITEM 8: Owner Startup Rehearsal Script on Disposable LocalDB',
  {
    skip: process.env.RUN_LOCALDB_BOT_TESTS !== '1',
    timeout: 300000,
  },
  async (_t) => {
    await withDisposableLocalDb(async (app, bot) => {
      const db = app.asDatabase();
      await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
      await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

      const now = new Date('2026-11-10T10:00:00Z');
      await app.exec(
        `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@userId, N'owner', N'test-hash', @now, @now);
         UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000;`,
        { userId: actor.userId, now },
      );

      // Bot setup with 1 user with $50 opening deposit
      await bot.exec(
        `INSERT INTO dbo.users (id) VALUES (1);
         INSERT INTO dbo.integration_contract (component, version, ready) VALUES (N'MoneyTrackerGearUp', 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages ON;
         INSERT INTO dbo.gearup_packages (id, name, price_usd, price_egp, active, package_version)
         VALUES (201, N'Package 201', 50.0, 2500.0, 1, 1);
         SET IDENTITY_INSERT dbo.gearup_packages OFF;

         SET IDENTITY_INSERT dbo.deposits ON;
         INSERT INTO dbo.deposits (id, user_id, amount, currency, method, status, created_at)
         VALUES (1, 1, 50.0, N'USD', N'crypto', N'confirmed', @now);
         SET IDENTITY_INSERT dbo.deposits OFF;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (1, N'DepositCredited', N'1', N'USD', 50.0000, NULL, NULL, @now);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        { now },
      );

      const cipher = createTestPinCipher();
      const clock = new SystemClock();
      const safeOpenBot = async () => bot.asDatabase();
      const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, safeOpenBot);
      const wallets = new WalletService(db, clock);
      const investments = new InvestmentsService(db);
      const finance = new FinanceService(db, wallets);
      const botSync = new BotSyncService(db, safeOpenBot);
      const orders = new OrdersService(db, cipher, wallets);
      const reports = new ReportsService(db, safeOpenBot);

      // =========================================================================
      // STEP 1: ENTER OPENING DATA IN ENTRY MODE
      // Numbers: $1,000 USD, 50,000 EGP @ 50, 10 codes @ $20, $200 debt lent,
      //          15,000 EGP investment, $50 bot deposit.
      // =========================================================================
      // 1. Balances
      await entryMode.updateDraftBalances(
        {
          usdCash: '1000.0000',
          egpPerUsd: '50.0000',
          botUnspentUsd: '50.0000',
          botUnspentEgp: '0.0000',
          startWithoutBot: false,
        },
        actor,
      );
      await entryMode.addEgpLot(
        { amount: '50000.0000', rateSnapshot: '50.0000', note: 'Opening 50k EGP lot' },
        actor,
      );
      await entryMode.confirmSection('balances', actor);

      // 2. Stock (10 codes @ $20 USD each = $200 USD)
      const gameId = randomUUID();
      const subId = randomUUID();
      const prodId = randomUUID();
      await app.exec(
        `INSERT INTO dbo.games (id, name_ar, name_en, updated_at) VALUES (@gameId, N'Game Ar', N'Rehearsal Game', @now);
         INSERT INTO dbo.subcategories (id, game_id, name_ar, name_en, fulfillment_kind, purchase_asset, stock_owner, sort_order, active, updated_at)
         VALUES (@subId, @gameId, N'Sub Ar', N'Rehearsal Sub', N'Cards', N'USD', N'website', 1, 1, @now);
         INSERT INTO dbo.products (id, subcategory_id, name_ar, name_en, default_sell_price, purchase_price, active, updated_at)
         VALUES (@prodId, @subId, N'Product Ar', N'10 USD Code', 25.0000, 20.0000, 1, @now);`,
        { gameId, subId, prodId, now },
      );

      for (let i = 1; i <= 10; i++) {
        const code = `CODE-REHEARSAL-${i}`;
        const enc = cipher.encrypt(code);
        await app.exec(
          `INSERT INTO dbo.entry_mode_stock (id, product_id, cost_price, code_cipher, code_iv, code_hash, masked_code, batch_operation_id, created_at)
           VALUES (NEWID(), @prodId, 20.0000, @pinCipher, @iv, @hmac, N'CODE-***', N'batch-1', @now)`,
          { prodId, pinCipher: enc.cipher, iv: enc.iv, hmac: cipher.hash(code), now },
        );
      }
      await entryMode.confirmSection('stock', actor);

      // 3. Debts ($200 USD lent to customer)
      await entryMode.addDebtDraft(
        {
          direction: 'Lent',
          personName: 'Debt Customer John',
          principal: '200.0000',
          paidAmount: '0.0000',
          currency: 'USD',
          dueDate: null,
          notes: null,
        },
        actor,
      );
      await entryMode.confirmSection('debts', actor);

      // 4. Bills (0 opening bills)
      await entryMode.confirmSection('bills', actor);

      // 5. Investments (15,000 EGP investment)
      await entryMode.addInvestmentDraft(
        {
          kind: 'direct_stocks',
          name: 'Opening Egyptian Equities',
          amountEgp: '15000.0000',
          startDate: now.toISOString(),
        },
        actor,
      );
      await entryMode.confirmSection('investments', actor);

      // 6. Bot (watermark: 1, opening unspent deposit: $50 USD)
      await entryMode.confirmSection('bot', actor);

      // =========================================================================
      // STEP 2: PREVIEW & VERIFY EXACT OPENING NUMBERS
      // =========================================================================
      const preview = await entryMode.preview();

      // Invariant: Total Capital = Stock ($200) + Wallets ($1000 USD + $1000 EGP) + Investments ($300) + Net Debts ($200) = $2,700.0000 USD
      assert.equal(
        preview.totalCapitalUsd,
        '2700.0000',
        'Opening Total Capital must be exactly $2,700.0000 USD',
      );
      assert.equal(
        preview.openingProfitUsd,
        '0.0000',
        'Opening Starting Profit must be identically $0.0000',
      );
      assert.equal(preview.breakdown.usdCashBalance, '1000.0000');
      assert.equal(preview.breakdown.egpValueUsd, '1000.0000'); // 50,000 / 50.0
      assert.equal(preview.breakdown.stockValueUsd, '200.0000'); // 10 codes @ $20
      assert.equal(preview.breakdown.debtsNetUsd, '200.0000'); // $200 lent
      assert.equal(preview.breakdown.investmentsValueUsd, '300.0000'); // 15,000 / 50.0

      // Bot analytics blocks: visible as analytics only, NOT summed into Total Capital
      assert.equal(preview.breakdown.botUnspentUsd, '50.0000');

      // =========================================================================
      // STEP 3: EXECUTE GO LIVE CUTOVER
      // =========================================================================
      const goLiveResult = await entryMode.goLive(
        {
          operationId: randomUUID(),
          confirmation: 'GO LIVE',
          previewToken: preview.previewToken,
        },
        actor,
      );
      assert.equal(goLiveResult.success, true);

      // Verify immediate post-cutover capital summary
      const initialCapital = await reports.capitalSummary();
      assert.equal(
        initialCapital.totalCapitalUsd,
        '2700.0000',
        'Post-cutover Total Capital must be identically $2,700.0000 USD',
      );

      // =========================================================================
      // 5 POST-GO-LIVE CHECKS (VERIFIED ON DISPOSABLE DB)
      // =========================================================================

      // CHECK 1: Sell 1 code for $25.0000 USD cash (Paid in full)
      // Expected: Stock decreases by $20 (10 -> 9 codes = $180 value).
      //           USD Cash increases by $25 ($1,000 -> $1,025).
      //           Total Capital becomes $2,705.0000 USD (+$5.0000 profit).
      //           Realized Profit = +$5.0000 USD.
      const orderDraft1 = {
        operationId: randomUUID(),
        date: new Date().toISOString(),
        saleCurrency: 'USD' as const,
        fullyPaid: true,
        customerName: 'Customer Bob',
        lines: [
          { source: 'Stock' as const, productId: prodId, quantity: 1, strategy: 'FIFO' as const },
        ],
        warningDays: 3,
      };
      const quote1 = await orders.preview(orderDraft1);
      await orders.create({ ...orderDraft1, expectedPricingToken: quote1.pricingToken }, actor);

      const cap1 = await reports.capitalSummary();
      assert.equal(cap1.stock.count, 9);
      assert.equal(cap1.stock.valueUsd, '180.0000');
      assert.equal(cap1.usdCash.balanceUsd, '1025.0000');
      assert.equal(cap1.totalCapitalUsd, '2705.0000'); // $180 + $1025 + $1000 + $300 + $200

      // CHECK 2: Customer repays $100.0000 USD of the debt
      // Expected: USD Cash increases by $100 ($1,025 -> $1,125).
      //           Net Debts decreases by $100 ($200 -> $100).
      //           Total Capital remains identically $2,705.0000 USD (Asset swap, $0 profit leak).
      const debtsList = await finance.listDebts();
      const openDebt = debtsList[0];
      await finance.addDebtPayment(
        openDebt.id,
        {
          amount: '100.0000',
          date: new Date().toISOString(),
          operationId: randomUUID(),
        },
        actor,
      );

      const cap2 = await reports.capitalSummary();
      assert.equal(cap2.usdCash.balanceUsd, '1125.0000');
      assert.equal(cap2.debts.netUsd, '100.0000');
      assert.equal(cap2.totalCapitalUsd, '2705.0000'); // $180 + $1125 + $1000 + $300 + $100

      // CHECK 3: Sell/exit the 15,000 EGP investment for 16,000 EGP cash (1,000 EGP profit)
      // Expected: EGP Cash increases by 16,000 EGP (50,000 -> 66,000 = $1,320 USD @ 50).
      //           Investment balance decreases by 15,000 EGP (15,000 -> 0 = $0 USD).
      //           Total Capital becomes $2,725.0000 USD (+$20 USD capital gain).
      const invList = await investments.summary();
      const openInv = invList.investments[0];
      await investments.sell(
        openInv.id,
        {
          kind: 'direct_stocks',
          isFull: true,
          saleAmount: '16000.0000',
          expectedVersion: openInv.version,
          operationId: randomUUID(),
        },
        actor,
      );

      const cap3 = await reports.capitalSummary();
      assert.equal(cap3.wallets.egp.balance, '66000.0000');
      assert.equal(cap3.wallets.egp.valueUsd, '1320.0000');
      assert.equal(cap3.investments.balanceEgp, '0.0000');
      assert.equal(cap3.investments.valueUsd, '0.0000');
      assert.equal(cap3.totalCapitalUsd, '2725.0000'); // $180 + $1125 + $1320 + $0 + $100

      // Prepare the bot sale: the opening $50 deposit pays a $20 code cost.
      // The expense reduces the wallet while the available code adds the same stock value.
      const expenseCategory = (await finance.listCategories()).find(
        (category) => category.type === 'expense',
      );
      assert.ok(expenseCategory, 'An expense category is required for the bot code cost');
      await finance.createTransaction(
        {
          type: 'expense',
          amount: '20.0000',
          currency: 'USD',
          date: new Date().toISOString(),
          categoryId: expenseCategory.id,
          note: 'Opening bot code cost',
          operationId: randomUUID(),
        },
        actor,
      );
      await bot.exec(
        `INSERT INTO dbo.gearup_pins
           (package_id, pin_encrypted, pin_hash, status, acquisition_cost_usd, origin)
         VALUES (201, N'enc-rehearsal-sold', N'hash-rehearsal-sold', N'available', 20.0000, N'MoneyTracker');`,
      );
      await app.exec(
        `UPDATE dbo.bot_integration_state SET opening_stock_cost_usd = 20.0000 WHERE id = 1;`,
      );
      const capBotCode = await reports.capitalSummary();
      assert.equal(capBotCode.usdCash.balanceUsd, '1105.0000');
      assert.equal(capBotCode.stock.valueUsd, '200.0000');
      assert.equal(capBotCode.totalCapitalUsd, '2725.0000');

      // CHECK 4: Bot sale of 1 package for $50.0000 USD
      // Expected: Customer uses $50 bot unspent deposit.
      //           Bot unspent deposits becomes $0.0000.
      //           Bot purchases becomes $50.0000.
      //           The $20 costed code leaves stock, so Total Capital becomes $2,705.0000 USD.
      const tSale = new Date();
      await bot.exec(
        `SET IDENTITY_INSERT dbo.gearup_purchases ON;
         INSERT INTO dbo.gearup_purchases (id, user_id, package_id, quantity, currency, unit_price, total_price, balance_usd_before, balance_usd_after, balance_egp_before, balance_egp_after, status, created_at)
         VALUES (2, 1, 201, 1, N'USD', 50.0, 50.0, 50, 0, 0, 0, N'completed', @tSale);
         SET IDENTITY_INSERT dbo.gearup_purchases OFF;
         UPDATE dbo.gearup_pins
         SET status = N'sold', sold_at = @tSale, purchase_id = 2
         WHERE package_id = 201 AND status = N'available' AND acquisition_cost_usd = 20.0000;
         SET IDENTITY_INSERT dbo.integration_events ON;
         INSERT INTO dbo.integration_events (id, event_kind, source_id, currency, amount, package_id, quantity, completed_at)
         VALUES (2, N'GearUpPurchased', N'2', N'USD', 50.0000, 201, 1, @tSale);
         SET IDENTITY_INSERT dbo.integration_events OFF;`,
        { tSale },
      );
      await botSync.sync();

      const cap4 = await reports.capitalSummary();
      assert.equal(cap4.bot.unspentDepositsUsd, '0.0000');
      assert.equal(cap4.bot.purchasesTotalUsd, '50.0000');
      assert.equal(cap4.stock.count, 9);
      assert.equal(cap4.stock.valueUsd, '180.0000');
      assert.equal(cap4.bot.gearupCodesProfitUsd, '30.0000');
      assert.equal(cap4.totalCapitalUsd, '2705.0000'); // Stock cost leaves capital; bot cash remains excluded

      // CHECK 5: Convert 10,000 EGP to USD at 50 EGP/USD
      // Expected: EGP Cash decreases by 10,000 EGP (66,000 -> 56,000 = $1,120 USD @ 50).
      //           USD Cash increases by $200 USD ($1,105 -> $1,305 USD).
      //           Total Capital remains identically $2,705.0000 USD ($180 + $1305 + $1120 + $0 + $100).
      //           LIFO lot correctly consumed. Zero capital leak.
      await wallets.convert(
        {
          egpSpent: '10000.0000',
          egpPerUsd: '50.0000',
          date: new Date().toISOString(),
          operationId: randomUUID(),
        },
        actor,
      );

      const cap5 = await reports.capitalSummary();
      assert.equal(cap5.wallets.egp.balance, '56000.0000');
      assert.equal(cap5.wallets.egp.valueUsd, '1120.0000');
      assert.equal(cap5.usdCash.balanceUsd, '1305.0000');
      assert.equal(cap5.totalCapitalUsd, '2705.0000'); // $180 + $1305 + $1120 + $0 + $100

      console.log(`\n=======================================================`);
      console.log(`OWNER REHEARSAL SCRIPT VERIFIED ON LOCALDB`);
      console.log(`- Opening Total Capital: $2,700.0000 USD`);
      console.log(`- Opening Profit: $0.0000 USD`);
      console.log(`- Check 1 (Sale 1 code): $2,705.0000 USD (+5 USD profit)`);
      console.log(`- Check 2 (Debt payment): $2,705.0000 USD (0 profit leak)`);
      console.log(`- Check 3 (Inv redemption): $2,725.0000 USD (+20 USD profit)`);
      console.log(`- Check 4 (Bot sale): $2,705.0000 USD (sold $20 code leaves stock)`);
      console.log(`- Check 5 (FX conversion): $2,705.0000 USD (0 profit leak)`);
      console.log(`ALL 5 POST-GO-LIVE CHECKS PROVEN AND VERIFIED ON REAL SQL.`);
      console.log(`=======================================================\n`);
    });
  },
);
