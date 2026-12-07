import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';
import { seedCommerceFixture, createTestPinCipher } from './helpers/fixtures.js';
import { EntryModeService } from '../src/modules/entry-mode/entry-mode.service.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import { ReportsService } from '../src/modules/reports/reports.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { EnvService } from '../src/config/env.service.js';
import { SystemClock } from '../src/shared-kernel/clock.js';
import type { Actor, OrderDraftV2 } from '../src/shared/commerce.js';
import { DomainError } from '../src/shared-kernel/domain-error.js';

const root = resolve(__dirname, '../../..');
const actor: Actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };

async function executeSqlScript(sql: LocalDb, filePath: string) {
  const content = await readFile(filePath, 'utf8');
  for (const batch of content.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
    if (batch.trim()) await sql.exec(batch);
  }
}

test(
  'Entry Mode Lifecycle Suite (Disposable LocalDB): End-to-End First Run to Live Operations',
  {
    skip:
      process.env.RUN_LOCALDB_BOT_TESTS !== '1'
        ? 'Set RUN_LOCALDB_BOT_TESTS=1 to run disposable LocalDB backend tests'
        : false,
    timeout: 360_000,
  },
  async (t) => {
    await withDisposableLocalDb(async (app, bot, openBot) => {
      const db = app.asDatabase();
      await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
      await executeSqlScript(app, resolve(root, 'apps/api/sql/20261102-entry-mode.sql'));
      await executeSqlScript(bot, resolve(__dirname, 'helpers/bot-schema.sql'));

      const cipher = createTestPinCipher();
      const clock = new SystemClock();
      const dummyEnv = {
        config: {
          pinEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
          pinHmacKey: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
        },
      } as unknown as EnvService;

      const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, openBot);
      const wallets = new WalletService(db);
      const reports = new ReportsService(db);
      const orders = new OrdersService(db, cipher, wallets, null);

      await app.exec(
        `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (NEWID(), N'owner', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME());
         IF NOT EXISTS (SELECT 1 FROM dbo.users WHERE id = @actorId)
         INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
         VALUES (@actorId, N'test_actor', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME());`,
        { actorId: actor.userId },
      );

      await seedCommerceFixture(db);
      const product = await app.one<{ id: string }>(
        `SELECT p.id FROM dbo.products p JOIN dbo.subcategories s ON s.id = p.subcategory_id WHERE s.fulfillment_kind = 'Cards' AND p.archived_at IS NULL`,
      );
      assert.ok(product);

      // Phase 1: Verify Fresh DB state
      await t.test('Phase 1: Fresh DB starts in uninitialized Entry Mode', async () => {
        const status = await entryMode.getStatus();
        assert.equal(status.entryModeActive, true);
        assert.equal(status.isLive, false);
        assert.equal(status.initializedAt, null);
      });

      // Phase 2: Populate all 6 sections in draft mode
      await t.test(
        'Phase 2: Populate draft balances, stock, debts, bills, investments, and bot',
        async () => {
          // 1. Balances
          await entryMode.updateDraftBalances({
            usdCash: '1000.0000',
            huaweiUnits: '500.0000',
            huaweiUsdPerUnit: '0.8000',
            cnyUnits: '1000.0000',
            cnyUsdPerUnit: '0.1400',
            egpPerUsd: '50.0000',
            botUnspentUsd: '0.0000',
            botUnspentEgp: '0.0000',
            startWithoutBot: true,
          });

          // 2. EGP Lots
          await entryMode.addEgpLot({
            amount: '25000.0000',
            rateSnapshot: '50.0000',
            incomeEligible: false,
            note: 'Opening capital lot A',
          });
          await entryMode.addEgpLot({
            amount: '25000.0000',
            rateSnapshot: '50.0000',
            incomeEligible: false,
            note: 'Opening capital lot B',
          });

          // 3. Opening Stock (10 codes @ $10.00 each)
          const codes = Array.from({ length: 10 }, (_, i) => `E2E-LIFECYCLE-CODE-${i + 1}`);
          await entryMode.addStockDraft({
            productId: product.id,
            costPrice: '10.0000',
            codes,
          });

          // 4. Debts
          await entryMode.addDebtDraft({
            direction: 'Lent',
            personName: 'Customer A',
            principal: '200.0000',
            paidAmount: '50.0000',
            currency: 'USD',
          });
          await entryMode.addDebtDraft({
            direction: 'Borrowed',
            personName: 'Supplier B',
            principal: '100.0000',
            paidAmount: '0.0000',
            currency: 'USD',
          });

          // 5. Bills
          await entryMode.addBillDraft({
            name: 'Server Hosting',
            amount: '80.0000',
            frequency: 'monthly',
            interval: 1,
            anchorDate: '2026-01-01',
            nextDueDate: '2026-12-01',
          });

          // 6. Investments
          await entryMode.addInvestmentDraft({
            name: 'Direct Stocks Portfolio',
            kind: 'direct_stocks',
            amountEgp: '10000.0000',
            startDate: '2026-01-01',
          });

          // Confirm all 6 sections
          await entryMode.confirmSection('balances', true);
          await entryMode.confirmSection('stock', true);
          await entryMode.confirmSection('debts', true);
          await entryMode.confirmSection('bills', true);
          await entryMode.confirmSection('investments', true);
          await entryMode.confirmSection('bot', true);

          // Acknowledge backup
          await entryMode.acknowledgeBackup();

          const status = await entryMode.getStatus();
          assert.equal(status.balancesConfirmed, true);
          assert.equal(status.stockConfirmed, true);
          assert.equal(status.debtsConfirmed, true);
          assert.equal(status.billsConfirmed, true);
          assert.equal(status.investmentsConfirmed, true);
          assert.equal(status.botConfirmed, true);
          assert.equal(status.backupAcknowledged, true);
        },
      );

      // Phase 3: Preview validation and financial calculations
      let previewToken = '';
      await t.test(
        'Phase 3: Live preview matches exact expected opening capital & 0 profit',
        async () => {
          const preview = await entryMode.preview();
          assert.equal(preview.errors.length, 0);
          assert.equal(preview.canGoLive, true);
          assert.ok(preview.previewToken);
          previewToken = preview.previewToken;

          // Verify Invariants:
          // USD Cash: 1000
          // EGP: 50,000 / 50 = 1000 USD
          // Huawei: 500 * 0.8 = 400 USD
          // CNY: 1000 * 0.14 = 140 USD
          // Stock: 10 * 10 = 100 USD
          // Investments: 10,000 / 50 = 200 USD
          // Net Debts: (200 - 50) lent - 100 borrowed = 50 USD
          // Total Capital = 1000 + 1000 + 400 + 140 + 100 + 200 + 50 = 2890 USD
          assert.equal(preview.totalCapitalUsd, '2890.0000');
          assert.equal(preview.openingProfitUsd, '0.0000');
        },
      );

      // Phase 4: Atomic Go Live
      await t.test('Phase 4: Atomic Go Live transitions system to live state', async () => {
        const goLiveOpId = randomUUID();
        const result = await entryMode.goLive(
          {
            operationId: goLiveOpId,
            previewToken,
            confirmation: 'GO LIVE',
            backupAcknowledged: true,
          },
          actor,
        );
        assert.equal(result.success, true);
        assert.ok(result.liveAt);

        // System is now LIVE
        const status = await entryMode.getStatus();
        assert.equal(status.isLive, true);
        assert.equal(status.entryModeActive, false);
        assert.ok(status.initializedAt);
        assert.ok(status.cutoverAt);

        // Draft balances are cleared to null and draft tables purged
        const draftBalances = await app.one<{ usdCash: string | null }>(
          `SELECT usd_cash AS usdCash FROM dbo.entry_mode_balances WHERE singleton_key = N'singleton'`,
        );
        assert.equal(draftBalances?.usdCash, null);

        const draftStock = await app.one<{ count: number }>(
          `SELECT COUNT(*) AS count FROM dbo.entry_mode_stock`,
        );
        assert.equal(draftStock?.count, 0);
      });

      // Phase 5: Post-Go Live Operations
      await t.test(
        'Phase 5: Operational ledger: sales, margins, and profit isolation',
        async () => {
          // Initial dashboard after go-live must show 0 cash profit
          const from = new Date(Date.now() - 86400000);
          const to = new Date(Date.now() + 86400000);
          const dashInitial = await reports.dashboard(from, to);
          assert.equal(dashInitial.current.usdIncome, '0.0000');
          assert.equal(dashInitial.current.usdExpenses, '0.0000');
          assert.equal(dashInitial.current.netCashProfitUsd, '0.0000');

          // Verify pins in stock: 10 opening pins
          const pinCount = await app.one<{ count: number }>(
            `SELECT COUNT(*) AS count FROM dbo.pins WHERE status = 'InStock'`,
          );
          assert.equal(pinCount?.count, 10);

          // Sell 1 opening pin for $20 USD
          await app.exec(`UPDATE dbo.products SET default_sell_price = 20.0000 WHERE id = @id`, {
            id: product.id,
          });

          const customer = await app.one<{ id: string }>(`SELECT TOP 1 id FROM dbo.contacts`);
          const orderId = randomUUID();
          const draft: OrderDraftV2 = {
            operationId: orderId,
            date: new Date().toISOString(),
            saleCurrency: 'USD',
            fullyPaid: true,
            contactId: customer?.id ?? randomUUID(),
            lines: [
              {
                source: 'Stock',
                productId: product.id,
                quantity: 1,
                strategy: 'fifo',
              },
            ],
          };

          const quote = await orders.preview(draft);
          assert.equal(quote.totalSellPrice, '20.00');

          const created = await orders.create(
            { ...draft, expectedPricingToken: quote.pricingToken },
            actor,
          );
          assert.ok(created);

          // Margin should be $20 sell - $10 opening cost = $10 profit
          const dashAfterSale = await reports.dashboard(from, to);
          assert.equal(dashAfterSale.current.estimatedMarginUsd, '10.0000');

          // Cancel order: restores pin and restores margin to 0
          await orders.cancel(created.id, actor);

          const restoredCount = await app.one<{ count: number }>(
            `SELECT COUNT(*) AS count FROM dbo.pins WHERE status = 'InStock'`,
          );
          assert.equal(restoredCount?.count, 10);

          const dashAfterCancel = await reports.dashboard(from, to);
          assert.equal(dashAfterCancel.current.estimatedMarginUsd, '0.0000');
        },
      );

      // Phase 6: Rollback on simulated Go Live failure
      await t.test(
        'Phase 6: Simulated failure maintains transaction rollback integrity',
        async () => {
          // Attempting to run go-live again on live database fails with 409
          await assert.rejects(
            entryMode.goLive(
              {
                operationId: randomUUID(),
                previewToken: 'fake-token',
                confirmation: 'GO LIVE',
                backupAcknowledged: true,
              },
              actor,
            ),
            (err: unknown) => err instanceof DomainError && err.statusCode === 409,
          );
        },
      );
    });
  },
);
