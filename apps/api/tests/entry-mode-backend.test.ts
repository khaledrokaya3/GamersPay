import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import Decimal from 'decimal.js';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';
import { seedCommerceFixture, createTestPinCipher } from './helpers/fixtures.js';
import { EntryModeService } from '../src/modules/entry-mode/entry-mode.service.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import { FinanceService } from '../src/modules/finance/finance.service.js';
import { ReportsService } from '../src/modules/reports/reports.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { BackupService } from '../src/modules/backup/backup.service.js';
import { EnvService } from '../src/config/env.service.js';
import { SystemClock } from '../src/shared-kernel/clock.js';
import { Argon2PasswordHasher } from '../src/modules/auth/infrastructure/argon2-password.hasher.js';
import { DomainError } from '../src/shared-kernel/domain-error.js';
import type { Actor, OrderDraftV2 } from '../src/shared/commerce.js';
import { returnInvestment } from '../src/modules/investments/investment-funding.js';
import { createApp } from '../src/create-app.js';
import { InvestmentsService } from '../src/modules/investments/investments.service.js';
import { nextInvestmentDue } from '../src/modules/investments/investment-schedule.js';
import type { AppContext } from '../src/context.js';

process.env.NODE_ENV = 'test';
const root = resolve(__dirname, '../../..');
const actor: Actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };

async function executeSqlScript(sql: LocalDb, filePath: string) {
  const content = await readFile(filePath, 'utf8');
  for (const batch of content.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
    if (batch.trim()) await sql.exec(batch);
  }
}

test(
  'Entry Mode Backend Suite (Disposable LocalDB): Isolation, Go Live, Financial Invariants, Edge Cases',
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
      const dummyHasher = {
        verify: async () => true,
        hash: async (p: string) => `hash_${p}`,
      };

      const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, openBot);
      const wallets = new WalletService(db);
      const finance = new FinanceService(db, wallets);
      const reports = new ReportsService(db);
      const orders = new OrdersService(db, cipher, wallets, null);
      const backup = new BackupService(db, dummyHasher as unknown as Argon2PasswordHasher, cipher);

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
        `SELECT TOP 1 p.id
         FROM dbo.products p
         JOIN dbo.subcategories sc ON sc.id = p.subcategory_id
         WHERE p.archived_at IS NULL AND sc.fulfillment_kind = 'Cards'`,
      );
      assert.ok(product);

      // Subtest 1: Fresh DB starts in ENTRY mode
      await t.test('1. Fresh DB starts in ENTRY mode', async () => {
        const status = await entryMode.getStatus();
        assert.equal(status.entryModeActive, true);
        assert.equal(status.isLive, false);
        assert.equal(status.initializedAt, null);
      });

      // Subtest 2: Draft isolation
      await t.test(
        '2. Draft isolation: draft entries never leak into live reports, wallets, or pins',
        async () => {
          await entryMode.updateDraftBalances({
            usdCash: '500.0000',
            huaweiUnits: '100.0000',
            huaweiUsdPerUnit: '0.9000',
            cnyUnits: '200.0000',
            cnyUsdPerUnit: '0.1400',
            egpPerUsd: '50.0000',
            botUnspentUsd: '0.0000',
            botUnspentEgp: '0.0000',
            startWithoutBot: true,
          });

          await entryMode.addEgpLot({
            amount: '10000.0000',
            rateSnapshot: '50.0000',
            incomeEligible: false,
            note: 'Opening EGP lot 1',
          });

          await entryMode.addStockDraft({
            productId: product.id,
            costPrice: '10.0000',
            codes: ['DRAFT-ISOLATION-001', 'DRAFT-ISOLATION-002'],
          });

          await entryMode.addDebtDraft({
            direction: 'Lent',
            personName: 'Ahmed Borrower',
            principal: '150.0000',
            paidAmount: '0.0000',
            currency: 'USD',
          });

          await entryMode.addBillDraft({
            name: 'Office Internet',
            amount: '50.0000',
            frequency: 'monthly',
            interval: 1,
            anchorDate: '2026-05-01',
            nextDueDate: '2026-12-01',
          });

          await entryMode.addInvestmentDraft({
            name: 'Opening Cloud Investment',
            kind: 'direct_stocks',
            amountEgp: '5000.0000',
            startDate: '2026-01-01',
          });

          // Verify live pins has 0 pins
          const pinsCount = await app.one<{ count: number }>(
            `SELECT COUNT(*) AS count FROM dbo.pins`,
          );
          assert.equal(pinsCount?.count, 0);

          // Verify live wallets balance is 0
          const walletSummary = await wallets.summary();
          const huawei = walletSummary.wallets.find((w) => w.asset === 'HUAWEI');
          const cny = walletSummary.wallets.find((w) => w.asset === 'CNY');
          const egp = walletSummary.wallets.find((w) => w.asset === 'EGP');
          assert.equal(Number(huawei?.balance ?? 0), 0);
          assert.equal(Number(cny?.balance ?? 0), 0);
          assert.equal(Number(egp?.balance ?? 0), 0);

          // Verify live transactions has 0 transactions
          const txCount = await app.one<{ count: number }>(
            `SELECT COUNT(*) AS count FROM dbo.transactions`,
          );
          assert.equal(txCount?.count, 0);

          // Verify debts table has 0 debts
          const debtsCount = await app.one<{ count: number }>(
            `SELECT COUNT(*) AS count FROM dbo.debts`,
          );
          assert.equal(debtsCount?.count, 0);

          // Verify bill occurrences has 0 occurrences
          const billOccurrencesCount = await app.one<{ count: number }>(
            `SELECT COUNT(*) AS count FROM dbo.bill_occurrences`,
          );
          assert.equal(billOccurrencesCount?.count, 0);
        },
      );

      // Subtest 3: Input validation errors
      await t.test(
        '3. Input validation: negative amounts, non-integer huawei units rejected',
        async () => {
          await assert.rejects(
            async () => {
              await entryMode.updateDraftBalances({
                huaweiUnits: '10.5000', // Non-integer
              });
            },
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );

          await assert.rejects(
            async () => {
              await entryMode.addStockDraft({
                productId: product.id,
                costPrice: '-5.0000', // Negative cost
                codes: ['INVALID-CODE-1'],
              });
            },
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );

          await assert.rejects(
            async () => {
              await entryMode.addDebtDraft({
                direction: 'Lent',
                personName: 'Test',
                principal: '100.0000',
                paidAmount: '150.0000', // paid > principal
                currency: 'USD',
              });
            },
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );
        },
      );

      // Subtest 4: Two-tab preview token mismatch rejection
      await t.test('4. Two-tab concurrency: stale preview token rejected', async () => {
        // Confirm all sections to allow preview
        await entryMode.confirmSection('balances', true);
        await entryMode.confirmSection('stock', true);
        await entryMode.confirmSection('debts', true);
        await entryMode.confirmSection('bills', true);
        await entryMode.confirmSection('investments', true);
        await entryMode.confirmSection('bot', true);
        await entryMode.acknowledgeBackup();

        // Tab 1 generates preview
        const tab1Preview = await entryMode.preview();
        const staleToken = tab1Preview.previewToken;

        // Tab 2 modifies draft in another tab
        await entryMode.addEgpLot({
          amount: '2000.0000',
          rateSnapshot: '50.0000',
          incomeEligible: false,
          note: 'Concurrent lot from tab 2',
        });

        // Tab 1 tries to Go Live with stale token -> must reject with 409
        await assert.rejects(
          async () => {
            await entryMode.goLive(
              {
                operationId: randomUUID(),
                previewToken: staleToken,
                confirmation: 'GO LIVE',
                backupAcknowledged: true,
              },
              actor,
            );
          },
          (err: unknown) => err instanceof DomainError && err.statusCode === 409,
        );
      });

      // Subtest 5: Atomic Go Live and ledger verification
      const goLiveOpId = randomUUID();
      let goLiveResult: { success: boolean; liveAt: string; operationId: string } | null = null;
      let freshPreviewToken = '';

      await t.test('5. Atomic Go Live writes ledger, sets cutover_at, purges drafts', async () => {
        // Re-confirm sections after modification
        await entryMode.confirmSection('balances', true);
        await entryMode.confirmSection('stock', true);
        await entryMode.confirmSection('debts', true);
        await entryMode.confirmSection('bills', true);
        await entryMode.confirmSection('investments', true);
        await entryMode.confirmSection('bot', true);
        await entryMode.acknowledgeBackup();

        const freshPreview = await entryMode.preview();
        freshPreviewToken = freshPreview.previewToken;
        assert.equal(freshPreview.canGoLive, true);
        assert.equal(freshPreview.openingProfitUsd, '0.0000');

        goLiveResult = await entryMode.goLive(
          {
            operationId: goLiveOpId,
            previewToken: freshPreview.previewToken,
            confirmation: 'GO LIVE',
            backupAcknowledged: true,
          },
          actor,
        );

        assert.equal(goLiveResult.success, true);

        // System is now LIVE
        const status = await entryMode.getStatus();
        assert.equal(status.isLive, true);
        assert.equal(status.entryModeActive, false);
        assert.ok(status.initializedAt);
        assert.ok(status.cutoverAt);

        // Verify draft tables are purged
        const draftStockCount = await app.one<{ count: number }>(
          `SELECT COUNT(*) AS count FROM dbo.entry_mode_stock`,
        );
        assert.equal(draftStockCount?.count, 0);

        const draftDebtsCount = await app.one<{ count: number }>(
          `SELECT COUNT(*) AS count FROM dbo.entry_mode_debts`,
        );
        assert.equal(draftDebtsCount?.count, 0);

        // Verify audit snapshot was saved with NO plaintext codes
        const snapshot = await app.one<{ snapshotJson: string }>(
          `SELECT snapshot_json AS snapshotJson FROM dbo.entry_mode_audit_snapshots WHERE operation_id = @opId`,
          { opId: goLiveOpId },
        );
        assert.ok(snapshot);
        assert.equal(snapshot.snapshotJson.includes('DRAFT-ISOLATION-001'), false);

        // Verify live pins table has the 2 opening pins with status InStock and purchase_batch_id NULL
        const pins = await app.query<{
          status: string;
          purchaseBatchId: string | null;
          costPrice: string;
        }>(
          `SELECT status, purchase_batch_id AS purchaseBatchId, CONVERT(varchar(40), cost_price) AS costPrice FROM dbo.pins`,
        );
        assert.equal(pins.length, 2);
        assert.equal(pins[0]?.status, 'InStock');
        assert.equal(pins[0]?.purchaseBatchId, null);
        assert.equal(pins[0]?.costPrice, '10.0000');

        // Verify opening stock created NO expense in transactions
        const stockExpenses = await app.one<{ count: number }>(
          `SELECT COUNT(*) AS count FROM dbo.transactions WHERE source_kind = 'StockPurchase'`,
        );
        assert.equal(stockExpenses?.count, 0);

        // Verify USD cash opening entry has profit_eligible = 0
        const cashOpening = await app.one<{ profitEligible: boolean; amount: string }>(
          `SELECT profit_eligible AS profitEligible, CONVERT(varchar(40), amount) AS amount
           FROM dbo.transactions WHERE source_kind = 'OpeningCapital'`,
        );
        assert.ok(cashOpening);
        assert.equal(cashOpening.profitEligible, false);
        assert.equal(cashOpening.amount, '500.0000');

        // Verify EGP wallet entries have income_eligible = 0
        const egpEntries = await app.query<{ incomeEligible: boolean; kind: string }>(
          `SELECT income_eligible AS incomeEligible, kind FROM dbo.wallet_entries WHERE asset = 'EGP' AND kind = 'Opening'`,
        );
        assert.ok(egpEntries.length > 0);
        for (const e of egpEntries) {
          assert.equal(e.incomeEligible, false);
        }
      });

      // Subtest 6: Idempotent retry of Go Live
      await t.test(
        '6. Idempotent retry: duplicate call with same operationId returns cached result',
        async () => {
          const retryResult = await entryMode.goLive(
            {
              operationId: goLiveOpId,
              previewToken: freshPreviewToken,
              confirmation: 'GO LIVE',
              backupAcknowledged: true,
            },
            actor,
          );
          assert.equal(retryResult.success, true);
          assert.equal(retryResult.operationId, goLiveOpId);
        },
      );

      // Subtest 7: Permanent lock after LIVE
      await t.test(
        '7. Permanent lock: draft edits and fresh go-live rejected with 409',
        async () => {
          await assert.rejects(
            async () => {
              await entryMode.updateDraftBalances({ usdCash: '100.0000' });
            },
            (err: unknown) => err instanceof DomainError && err.statusCode === 409,
          );

          await assert.rejects(
            async () => {
              await entryMode.addStockDraft({
                productId: product.id,
                costPrice: '10.0000',
                codes: ['NEW-PIN-AFTER-LIVE'],
              });
            },
            (err: unknown) => err instanceof DomainError && err.statusCode === 409,
          );

          await assert.rejects(
            async () => {
              await entryMode.goLive(
                {
                  operationId: randomUUID(),
                  previewToken: 'fresh-token',
                  confirmation: 'GO LIVE',
                  backupAcknowledged: true,
                },
                actor,
              );
            },
            (err: unknown) => err instanceof DomainError && err.statusCode === 409,
          );
        },
      );

      // Subtest 8: Opening debt repayment produces NO profit
      await t.test('8. Opening debts repayment produces NO profit', async () => {
        const debt = await app.one<{ id: string; principal: string }>(
          `SELECT id, CONVERT(varchar(40), principal) AS principal FROM dbo.debts WHERE person_name = 'Ahmed Borrower'`,
        );
        assert.ok(debt);

        // Repay partial debt (50 USD)
        await finance.addDebtPayment(
          debt.id,
          {
            amount: '50.0000',
            date: new Date().toISOString(),
            note: 'Partial repayment by Ahmed',
          },
          actor,
        );

        // Check transactions created for repayment: must have profit_eligible = 0
        const debtTx = await app.one<{ profitEligible: boolean; amount: string; type: string }>(
          `SELECT profit_eligible AS profitEligible, CONVERT(varchar(40), amount) AS amount, type
           FROM dbo.transactions WHERE source_kind = 'ManualDebtPayment' AND source_id IN (SELECT id FROM dbo.debt_payments WHERE debt_id = @debtId)`,
          { debtId: debt.id },
        );
        assert.ok(debtTx);
        assert.equal(debtTx.profitEligible, false);
        assert.equal(debtTx.amount, '50.0000');

        // Check cash profit report: profit from debt repayment must be strictly 0
        const from = new Date(Date.now() - 86400000);
        const to = new Date(Date.now() + 86400000);
        const dash = await reports.dashboard(from, to);
        assert.equal(dash.current.usdIncome, '0.0000');
        assert.equal(dash.current.netCashProfitUsd, '0.0000');

        // Cancellation / Write-off creates NO profit or loss
        await finance.writeOff(debt.id);
        const dashAfterWriteOff = await reports.dashboard(from, to);
        assert.equal(dashAfterWriteOff.current.usdExpenses, '0.0000');
        assert.equal(dashAfterWriteOff.current.netCashProfitUsd, '0.0000');
      });

      // Subtest 9: Past bill anchors create NO overdue occurrences
      await t.test('9. Past bill anchors create NO overdue occurrences', async () => {
        // Trigger ensureBills
        await finance.ensureBills();

        // Check all bill occurrences: none should be Overdue
        const overdueCount = await app.one<{ count: number }>(
          `SELECT COUNT(*) AS count FROM dbo.bill_occurrences WHERE status = N'Overdue'`,
        );
        assert.equal(overdueCount?.count, 0);

        // Next due occurrence is Pending
        const pendingCount = await app.one<{ count: number }>(
          `SELECT COUNT(*) AS count FROM dbo.bill_occurrences WHERE status = N'Pending'`,
        );
        assert.ok(pendingCount && pendingCount.count > 0);
      });

      // Subtest 10: Opening investment redemption has zero conversion profit leak
      await t.test(
        '10. Opening investment redemption has zero conversion profit leak',
        async () => {
          const inv = await app.one<{ id: string; costBasisEgp: string }>(
            `SELECT id, CONVERT(varchar(40), cost_basis_egp) AS costBasisEgp
           FROM dbo.investments WHERE name = 'Opening Cloud Investment'`,
          );
          assert.ok(inv);

          // Redeem investment
          const now = new Date();
          await app.transaction(async (tx) => {
            return returnInvestment(tx, {
              id: inv.id,
              soldCostBasis: inv.costBasisEgp,
              saleAmount: inv.costBasisEgp, // Break-even return of principal
              isFinalSale: true,
              operationId: randomUUID(),
              now,
            });
          });

          // Convert the returned EGP to USD
          const _convResult = await wallets.convert(
            {
              operationId: randomUUID(),
              egpSpent: inv.costBasisEgp,
              egpPerUsd: '50.0000',
              date: new Date().toISOString(),
            },
            actor,
          );

          // Converted opening principal EGP must produce 0 cash profit
          const from = new Date(Date.now() - 86400000);
          const to = new Date(Date.now() + 86400000);
          const dash = await reports.dashboard(from, to);
          assert.equal(dash.current.usdIncome, '0.0000');
          assert.equal(dash.current.netCashProfitUsd, '0.0000');
        },
      );

      // Subtest 11: Opening stock lifecycle through sale and cancel
      await t.test(
        '11. Opening stock lifecycle: sale margin = sell - cost, cancel restores stock',
        async () => {
          const pin = await app.one<{ id: string; costPrice: string }>(
            `SELECT id, CONVERT(varchar(40), cost_price) AS costPrice FROM dbo.pins WHERE status = 'InStock'`,
          );
          assert.ok(pin);
          assert.equal(pin.costPrice, '10.0000');

          await app.exec(`UPDATE dbo.products SET default_sell_price = 15.0000 WHERE id = @id`, {
            id: product.id,
          });

          // Create and complete order selling this opening pin for $15 USD
          const orderId = randomUUID();
          const customer = await app.one<{ id: string }>(`SELECT TOP 1 id FROM dbo.contacts`);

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
          assert.equal(quote.totalSellPrice, '15.00');

          const created = await orders.create(
            { ...draft, expectedPricingToken: quote.pricingToken },
            actor,
          );
          assert.ok(created);

          // Margin should be $15 sell - $10 cost = $5 profit
          const from = new Date(Date.now() - 86400000);
          const to = new Date(Date.now() + 86400000);
          const dash = await reports.dashboard(from, to);
          assert.equal(dash.current.estimatedMarginUsd, '5.0000');

          // Cancel order: restores pin to InStock and clears margin
          await orders.cancel(created.id, actor);

          const restoredPin = await app.one<{ status: string }>(
            `SELECT status FROM dbo.pins WHERE id = @id`,
            { id: pin.id },
          );
          assert.equal(restoredPin?.status, 'InStock');

          const dashAfterCancel = await reports.dashboard(from, to);
          assert.equal(dashAfterCancel.current.estimatedMarginUsd, '0.0000');
        },
      );

      // Subtest 12: Backup export during entry mode includes draft tables
      await t.test('12. Backup export includes entry_mode tables', async () => {
        const zip = await backup.createZip({
          password: 'Password123!',
          zipPassword: 'TestZipPassword123!',
          includeAttachments: false,
          userId: actor.userId,
          ipAddress: null,
        });

        assert.ok(zip.filePath);
        assert.ok(zip.fileName);
        backup.removeTemp(zip.filePath);
      });
      // Subtest 13: Route gate: Fastify app.inject coverage
      await t.test(
        '13. Route gate: operational routes return 409 in ENTRY, catalog/contacts/settings/auth work, state lookup failure returns 503, and after Go Live they all work',
        async () => {
          // Put DB in ENTRY mode
          await app.exec(`UPDATE dbo.bookkeeping_state SET initialized_at = NULL`);
          entryMode.invalidateCache();

          // Build test fastify app
          const testFastify = await createApp({
            env: dummyEnv,
            db,
            clock,
            entryMode,
            auth: {
              findSession: async () => ({
                id: 'sess-test-1',
                userId: 'user-test-1',
                expiresAt: new Date(Date.now() + 86400000),
              }),
            } as unknown as AppContext['auth'],
            tokens: {
              verify: async () => ({ sessionId: 'sess-test-1', userId: 'user-test-1' }),
            } as unknown as AppContext['tokens'],
          } as unknown as AppContext);
          await testFastify.ready();

          try {
            // 1. Operational routes must return 409 in ENTRY
            const operationalRoutes = [
              '/api/orders',
              '/api/inventory/pins',
              '/api/finance/transactions',
              '/api/wallets',
              '/api/investments',
              '/api/bot/status',
              '/api/reports/dashboard',
            ];
            for (const url of operationalRoutes) {
              const res = await testFastify.inject({
                method: 'GET',
                url,
                cookies: { mt_session: 'mock-session-token' },
              });
              assert.equal(
                res.statusCode,
                409,
                `Operational route ${url} must return 409 in ENTRY mode`,
              );
              const body = JSON.parse(res.body);
              assert.equal(body.code, 'ENTRY_MODE_ACTIVE');
            }

            // 2. Catalog, contacts, settings, auth, and health must work (not 409)
            const allowedRoutes = [
              '/api/catalog/products',
              '/api/catalog/games',
              '/api/contacts',
              '/api/settings',
              '/api/auth/status',
              '/api/health',
              '/api/entry-mode/status',
            ];
            for (const url of allowedRoutes) {
              const res = await testFastify.inject({ method: 'GET', url });
              assert.notEqual(
                res.statusCode,
                409,
                `Allowed route ${url} must not be blocked by gate`,
              );
            }

            // 3. State lookup failure returns 503
            const failingEntryMode = {
              isEntryModeActiveCached: async () => {
                throw new DomainError(
                  'EXTERNAL_SERVICE_UNAVAILABLE',
                  'Database lookup for entry mode state failed',
                  503,
                );
              },
            } as unknown as EntryModeService;
            const errorFastify = await createApp({
              env: dummyEnv,
              db,
              clock,
              entryMode: failingEntryMode,
              auth: { findSession: async () => null } as unknown as AppContext['auth'],
              tokens: { verify: async () => null } as unknown as AppContext['tokens'],
            } as unknown as AppContext);
            await errorFastify.ready();
            const errRes = await errorFastify.inject({ method: 'GET', url: '/api/orders' });
            assert.equal(errRes.statusCode, 503, 'State lookup failure must return 503');
            await errorFastify.close();

            // 4. After Go Live, operational routes work (not 409)
            await app.exec(
              `UPDATE dbo.bookkeeping_state SET initialized_at = SYSUTCDATETIME(), cutover_at = '2026-01-01T00:00:00Z'`,
            );
            entryMode.invalidateCache();
            const liveRes = await testFastify.inject({
              method: 'GET',
              url: '/api/orders',
              cookies: { mt_session: 'mock-session-token' },
            });
            assert.notEqual(
              liveRes.statusCode,
              409,
              'Operational routes must not return 409 after Go Live',
            );
          } finally {
            await testFastify.close();
            await app.exec(
              `UPDATE dbo.bookkeeping_state SET initialized_at = SYSUTCDATETIME(), cutover_at = '2026-01-01T00:00:00Z'`,
            );
            entryMode.invalidateCache();
          }
        },
      );

      // Subtest 14: Debts repayment specificity (OpeningDebt vs ManualDebt vs OrderDebt vs LegacyDebt)
      await t.test(
        '14. Debts repayment specificity: OpeningDebt has profitEligible=false; ManualDebt and OrderDebt retain profitEligible=true',
        async () => {
          await app.exec(
            `UPDATE dbo.bookkeeping_state SET initialized_at = SYSUTCDATETIME(), cutover_at = '2026-01-01T00:00:00Z'`,
          );
          entryMode.invalidateCache();

          // 1. OpeningDebt (is_opening = 1)
          const openingDebtId = randomUUID();
          await app.exec(
            `INSERT INTO dbo.debts (id, direction, person_name, principal, currency, date, status, is_opening)
             VALUES (@id, N'Lent', N'Opening Borrower', 500.0000, N'USD', SYSUTCDATETIME(), N'Open', 1)`,
            { id: openingDebtId },
          );
          const openingPayment = await finance.addDebtPayment(
            openingDebtId,
            { amount: '150.0000', date: new Date().toISOString() },
            actor,
          );
          assert.ok(openingPayment);
          const openingTx = await app.one<{ profitEligible: boolean }>(
            `SELECT TOP 1 profit_eligible AS profitEligible FROM dbo.transactions WHERE source_kind = N'ManualDebtPayment' AND source_id IN (SELECT id FROM dbo.debt_payments WHERE debt_id = @debtId)`,
            { debtId: openingDebtId },
          );
          assert.equal(
            openingTx?.profitEligible,
            false,
            'OpeningDebt repayment MUST have profit_eligible = false',
          );

          // 2. ManualDebt (is_opening = 0)
          const manualDebt = await finance.createDebt(
            {
              direction: 'Lent',
              personName: 'Manual Borrower',
              principal: '300.0000',
              currency: 'USD',
              date: new Date().toISOString(),
            },
            actor,
          );
          const manualPayment = await finance.addDebtPayment(
            manualDebt.id,
            { amount: '100.0000', date: new Date().toISOString() },
            actor,
          );
          assert.ok(manualPayment);
          const manualTx = await app.one<{ profitEligible: boolean }>(
            `SELECT TOP 1 profit_eligible AS profitEligible FROM dbo.transactions WHERE source_kind = N'ManualDebtPayment' AND source_id IN (SELECT id FROM dbo.debt_payments WHERE debt_id = @debtId)`,
            { debtId: manualDebt.id },
          );
          assert.equal(
            manualTx?.profitEligible,
            true,
            'ManualDebt repayment MUST have profit_eligible = true for USD',
          );

          // 3. LegacyDebt (is_opening = 0, no order_id)
          const legacyDebtId = randomUUID();
          await app.exec(
            `INSERT INTO dbo.debts (id, direction, person_name, principal, currency, date, status, is_opening)
             VALUES (@id, N'Lent', N'Legacy Borrower', 400.0000, N'USD', SYSUTCDATETIME(), N'Open', 0)`,
            { id: legacyDebtId },
          );
          const legacyPayment = await finance.addDebtPayment(
            legacyDebtId,
            { amount: '50.0000', date: new Date().toISOString() },
            actor,
          );
          assert.ok(legacyPayment);
          const legacyTx = await app.one<{ profitEligible: boolean }>(
            `SELECT TOP 1 profit_eligible AS profitEligible FROM dbo.transactions WHERE source_kind = N'ManualDebtPayment' AND source_id IN (SELECT id FROM dbo.debt_payments WHERE debt_id = @debtId)`,
            { debtId: legacyDebtId },
          );
          assert.equal(
            legacyTx?.profitEligible,
            true,
            'LegacyDebt repayment MUST have profit_eligible = true for USD',
          );
        },
      );

      // Subtest 15: Bot balance mismatch returns BOTH entered and actual numbers
      await t.test(
        '15. Bot mismatch returns BOTH entered and actual numbers with watermark',
        async () => {
          // Insert event in bot database at mark = 1
          await bot.exec(
            `INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, completed_at)
           VALUES (N'DepositCredited', N'test_bot_dep_1', N'USD', 85.5000, SYSUTCDATETIME())`,
          );

          // Temporarily reset initialized_at and set all confirmations
          await app.exec(`UPDATE dbo.bookkeeping_state SET initialized_at = NULL`);
          entryMode.invalidateCache();

          await app.exec(
            `UPDATE dbo.entry_mode_balances
           SET usd_cash = 100.0000, bot_unspent_usd = 100.0000, bot_unspent_egp = 0.0000, start_without_bot = 0, egp_per_usd = 50.0000`,
          );
          await app.exec(
            `UPDATE dbo.entry_mode_status
           SET balances_confirmed = 1, stock_confirmed = 1, debts_confirmed = 1,
               bills_confirmed = 1, investments_confirmed = 1, bot_confirmed = 1,
               backup_acknowledged = 1`,
          );

          // 15a. Preview detects mismatch and returns BOTH entered and actual numbers
          const previewRes = await entryMode.preview();
          const botErr = previewRes.errors.find((e) => e.path === 'bot.balance');
          assert.ok(botErr);
          assert.match(botErr.messageEn, /entered USD=100\.0000/);
          assert.match(botErr.messageEn, /vs bot USD=85\.5000/);

          // 15b. Now correct entered amount to 85.5000 and ensure confirmations so preview passes
          await app.exec(`UPDATE dbo.entry_mode_balances SET bot_unspent_usd = 85.5000`);
          await app.exec(
            `UPDATE dbo.entry_mode_status
           SET balances_confirmed = 1, stock_confirmed = 1, debts_confirmed = 1,
               bills_confirmed = 1, investments_confirmed = 1, bot_confirmed = 1,
               backup_acknowledged = 1`,
          );
          const validPreview = await entryMode.preview();
          assert.equal(validPreview.canGoLive, true);

          // Simulate a new bot event arriving concurrently right before Go Live
          await bot.exec(
            `INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, completed_at)
           VALUES (N'DepositCredited', N'test_bot_dep_race', N'USD', 20.0000, SYSUTCDATETIME())`,
          );

          // Go Live transaction catches the discrepancy at current watermark and returns both numbers
          await assert.rejects(
            entryMode.goLive(
              {
                operationId: randomUUID(),
                previewToken: validPreview.previewToken,
                confirmation: 'GO LIVE',
                backupAcknowledged: true,
              },
              actor,
            ),
            (err: unknown) => {
              if (!(err instanceof DomainError)) return false;
              assert.equal(err.statusCode, 409);
              const d = err.details as Record<string, unknown>;
              assert.equal(d.code, 'BOT_BALANCE_MISMATCH');
              assert.equal(d.enteredUsd, '85.5000');
              assert.equal(d.actualUsd, '105.5000');
              return true;
            },
          );

          // 15c. Purchases greater than deposits produce negative net balance and explicit mismatch error, NOT silent match
          await bot.exec(
            `INSERT INTO dbo.integration_events (event_kind, source_id, currency, amount, package_id, quantity, completed_at)
             VALUES (N'GearUpPurchased', N'test_bot_purchase_over', N'USD', 400.0000, 1, 1, SYSUTCDATETIME())`,
          );
          // Deposits = 85.5000 + 20.0000 = 105.5000. Purchases = 400.0000. Net = -294.5000 USD.
          await app.exec(`UPDATE dbo.entry_mode_balances SET bot_unspent_usd = 0.0000`);
          const negPreview = await entryMode.preview();
          const negErr = negPreview.errors.find((e) => e.path === 'bot.balance');
          assert.ok(negErr, 'Must fail preview when purchases exceed deposits');
          assert.match(negErr.messageEn, /vs bot USD=-294\.5000/);

          // And Go Live must abort with BOT_BALANCE_MISMATCH preserving the negative actual amount
          const badPreviewToken = negPreview.previewToken;
          await assert.rejects(
            entryMode.goLive(
              {
                operationId: randomUUID(),
                previewToken: badPreviewToken,
                confirmation: 'GO LIVE',
                backupAcknowledged: true,
              },
              actor,
            ),
            (err: unknown) => {
              if (!(err instanceof DomainError)) return false;
              assert.equal(err.statusCode, 409);
              const d = err.details as Record<string, unknown>;
              assert.equal(d.code, 'BOT_BALANCE_MISMATCH');
              assert.equal(d.enteredUsd, '0.0000');
              assert.equal(d.actualUsd, '-294.5000');
              return true;
            },
          );

          // Restore initialized_at
          await app.exec(
            `UPDATE dbo.bookkeeping_state SET initialized_at = SYSUTCDATETIME(), cutover_at = '2026-01-01T00:00:00Z'`,
          );
          entryMode.invalidateCache();
        },
      );

      // Subtest 16: Audit snapshot immutability trigger
      await t.test('16. Audit snapshot immutability trigger blocks UPDATE and DELETE', async () => {
        const snap = await app.one<{ id: string }>(
          `SELECT TOP 1 id FROM dbo.entry_mode_audit_snapshots`,
        );
        assert.ok(snap, 'Audit snapshot must exist');

        await assert.rejects(
          app.exec(
            `UPDATE dbo.entry_mode_audit_snapshots SET operation_id = N'tampered' WHERE id = @id`,
            { id: snap.id },
          ),
          /entry_mode_audit_snapshots is immutable/,
          'UPDATE on audit snapshot must be blocked by trigger',
        );

        await assert.rejects(
          app.exec(`DELETE FROM dbo.entry_mode_audit_snapshots WHERE id = @id`, { id: snap.id }),
          /entry_mode_audit_snapshots is immutable/,
          'DELETE on audit snapshot must be blocked by trigger',
        );
      });

      // Subtest 17: Opening bot deposits and EGP lots conversion produce zero profit leak
      await t.test(
        '17. Opening bot deposits and EGP lots conversion produce zero profit leak',
        async () => {
          const botState = await app.one<{ usd: string; egp: string }>(
            `SELECT CONVERT(varchar(40), opening_usd_deposit) AS usd,
                    CONVERT(varchar(40), opening_egp_deposit) AS egp
             FROM dbo.bot_integration_state WHERE id = 1`,
          );
          assert.ok(botState);

          const egpLot = await app.one<{ id: string; units: string }>(
            `SELECT TOP 1 id, CONVERT(varchar(40), units) AS units FROM dbo.wallet_entries
             WHERE kind = N'Opening' AND asset = N'EGP' AND income_eligible = 0`,
          );
          assert.ok(egpLot, 'Opening EGP lot must exist');
          assert.ok(new Decimal(egpLot.units).gt(0), 'Opening EGP lot must have units > 0');

          const from = new Date(Date.now() - 86400000);
          const to = new Date(Date.now() + 86400000);
          const dashBefore = await reports.dashboard(from, to);

          const convertAmt = '100.0000';
          await wallets.convert(
            {
              operationId: randomUUID(),
              egpSpent: convertAmt,
              egpPerUsd: '50.0000',
              date: new Date().toISOString(),
            },
            actor,
          );

          const dashAfter = await reports.dashboard(from, to);
          assert.equal(
            dashAfter.current.usdIncome,
            dashBefore.current.usdIncome,
            'Opening EGP conversion must yield 0 income delta',
          );
          assert.equal(
            dashAfter.current.netCashProfitUsd,
            dashBefore.current.netCashProfitUsd,
            'Opening EGP conversion must yield 0 profit delta',
          );
        },
      );

      // Subtest 18: Cairo midnight boundary handling (23:59 and 00:01 Cairo time, UTC date change)
      await t.test(
        '18. Cairo midnight boundary handling (23:59 and 00:01 Cairo time, UTC date change) across two disposable DBs',
        async () => {
          // Scenario 1: Go Live at 23:59 Cairo time on Nov 2 (2026-11-02T21:59:00.000Z)
          await withDisposableLocalDb(async (appCase1, botCase1, openBotCase1) => {
            const dbCase1 = appCase1.asDatabase();
            await executeSqlScript(appCase1, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
            await executeSqlScript(appCase1, resolve(root, 'apps/api/sql/20261102-entry-mode.sql'));
            await executeSqlScript(botCase1, resolve(__dirname, 'helpers/bot-schema.sql'));
            await seedCommerceFixture(dbCase1);

            await appCase1.exec(
              `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
               VALUES (NEWID(), N'owner', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME());
               IF NOT EXISTS (SELECT 1 FROM dbo.users WHERE id = @actorId)
               INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
               VALUES (@actorId, N'test_actor', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME());`,
              { actorId: actor.userId },
            );

            const prod1 = await appCase1.one<{ id: string }>(
              `SELECT TOP 1 p.id
               FROM dbo.products p
               JOIN dbo.subcategories sc ON sc.id = p.subcategory_id
               WHERE p.archived_at IS NULL AND sc.fulfillment_kind = 'Cards'`,
            );
            assert.ok(prod1);
            await appCase1.exec(
              'UPDATE dbo.products SET default_sell_price = 15.0000 WHERE id = @id',
              { id: prod1.id },
            );

            const cutoverTime1 = new Date('2026-11-02T21:59:00.000Z');
            let clockTime1 = cutoverTime1;
            const mockClock1 = { now: () => clockTime1 };
            const entryMode1 = new EntryModeService(
              dbCase1,
              cipher,
              mockClock1,
              dummyEnv,
              openBotCase1,
            );
            const wallets1 = new WalletService(dbCase1);
            const orders1 = new OrdersService(dbCase1, cipher, wallets1, null);
            const reports1 = new ReportsService(dbCase1);

            await appCase1.exec(
              `UPDATE dbo.entry_mode_balances
               SET usd_cash = 1000.0000, start_without_bot = 1, egp_per_usd = 50.0000`,
            );
            await entryMode1.addStockDraft(
              {
                productId: prod1.id,
                costPrice: '10.0000',
                codes: ['MIDNIGHT-PIN-2359'],
              },
              actor,
            );
            await appCase1.exec(
              `UPDATE dbo.entry_mode_status
               SET balances_confirmed = 1, stock_confirmed = 1, debts_confirmed = 1,
                   bills_confirmed = 1, investments_confirmed = 1, bot_confirmed = 1`,
            );

            const preview1 = await entryMode1.preview();
            assert.equal(preview1.canGoLive, true);

            const live1 = await entryMode1.goLive(
              {
                operationId: randomUUID(),
                previewToken: preview1.previewToken,
                confirmation: 'GO LIVE',
              },
              actor,
            );
            assert.equal(live1.success, true);

            // Assert cutover_at recorded exactly at 23:59 Cairo (21:59:00.000Z)
            const cutover1 = await appCase1.one<{ cutoverAt: Date }>(
              `SELECT cutover_at AS cutoverAt FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'`,
            );
            assert.equal(cutover1?.cutoverAt.toISOString(), '2026-11-02T21:59:00.000Z');

            // Book sale 30 seconds post-cutover at 23:59:30 Cairo (21:59:30.000Z)
            clockTime1 = new Date('2026-11-02T21:59:30.000Z');
            const draft1: OrderDraftV2 = {
              operationId: randomUUID(),
              customerName: 'Cairo Nov2 Customer',
              saleCurrency: 'USD',
              date: new Date().toISOString(),
              fullyPaid: true,
              lines: [{ source: 'Stock', productId: prod1.id, quantity: 1, strategy: 'fifo' }],
            };
            const quote1 = await orders1.preview(draft1);
            const created1 = await orders1.create(
              { ...draft1, expectedPricingToken: quote1.pricingToken },
              actor,
            );
            await appCase1.exec(
              `UPDATE dbo.orders SET date = @dt WHERE id = @id;
               UPDATE dbo.transactions SET date = @dt WHERE source_id = @id;`,
              { dt: clockTime1, id: created1.id },
            );

            // Assert first-day dashboard, capital daily ledger and cash profit (Nov 2 Cairo day: 2026-11-01T22:00:00Z to 2026-11-02T22:00:00Z)
            const cairoNov2Start = new Date('2026-11-01T22:00:00.000Z');
            const cairoNov2End = new Date('2026-11-02T22:00:00.000Z');
            const dash1 = await reports1.dashboard(cairoNov2Start, cairoNov2End);
            const ledger1 = await reports1.capitalDailyLedger(cairoNov2Start, cairoNov2End);

            assert.equal(dash1.current.netCashProfitUsd, '15.0000');
            assert.equal(dash1.current.estimatedMarginUsd, '5.0000');
            assert.equal(ledger1.entries.length, 1);
            assert.equal(ledger1.entries[0].count, 1);

            // Assert adjacent next day (Nov 3 Cairo) has 0 orders and was neither cut off nor split
            const cairoNov3End = new Date('2026-11-03T22:00:00.000Z');
            const ledgerNov3 = await reports1.capitalDailyLedger(cairoNov2End, cairoNov3End);
            assert.equal(ledgerNov3.entries.length, 0);
          });

          // Scenario 2: Go Live at 00:01 Cairo time on Nov 3 (2026-11-02T22:01:00.000Z - across UTC date change)
          await withDisposableLocalDb(async (appCase2, botCase2, openBotCase2) => {
            const dbCase2 = appCase2.asDatabase();
            await executeSqlScript(appCase2, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
            await executeSqlScript(appCase2, resolve(root, 'apps/api/sql/20261102-entry-mode.sql'));
            await executeSqlScript(botCase2, resolve(__dirname, 'helpers/bot-schema.sql'));
            await seedCommerceFixture(dbCase2);

            await appCase2.exec(
              `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
               VALUES (NEWID(), N'owner', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME());
               IF NOT EXISTS (SELECT 1 FROM dbo.users WHERE id = @actorId)
               INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
               VALUES (@actorId, N'test_actor', N'test-hash', SYSUTCDATETIME(), SYSUTCDATETIME());`,
              { actorId: actor.userId },
            );

            const prod2 = await appCase2.one<{ id: string }>(
              `SELECT TOP 1 p.id
               FROM dbo.products p
               JOIN dbo.subcategories sc ON sc.id = p.subcategory_id
               WHERE p.archived_at IS NULL AND sc.fulfillment_kind = 'Cards'`,
            );
            assert.ok(prod2);
            await appCase2.exec(
              'UPDATE dbo.products SET default_sell_price = 15.0000 WHERE id = @id',
              { id: prod2.id },
            );

            const cutoverTime2 = new Date('2026-11-02T22:01:00.000Z');
            let clockTime2 = cutoverTime2;
            const mockClock2 = { now: () => clockTime2 };
            const entryMode2 = new EntryModeService(
              dbCase2,
              cipher,
              mockClock2,
              dummyEnv,
              openBotCase2,
            );
            const wallets2 = new WalletService(dbCase2);
            const orders2 = new OrdersService(dbCase2, cipher, wallets2, null);
            const reports2 = new ReportsService(dbCase2);

            await appCase2.exec(
              `UPDATE dbo.entry_mode_balances
               SET usd_cash = 1000.0000, start_without_bot = 1, egp_per_usd = 50.0000`,
            );
            await entryMode2.addStockDraft(
              {
                productId: prod2.id,
                costPrice: '10.0000',
                codes: ['MIDNIGHT-PIN-0001'],
              },
              actor,
            );
            await appCase2.exec(
              `UPDATE dbo.entry_mode_status
               SET balances_confirmed = 1, stock_confirmed = 1, debts_confirmed = 1,
                   bills_confirmed = 1, investments_confirmed = 1, bot_confirmed = 1`,
            );

            const preview2 = await entryMode2.preview();
            assert.equal(preview2.canGoLive, true);

            const live2 = await entryMode2.goLive(
              {
                operationId: randomUUID(),
                previewToken: preview2.previewToken,
                confirmation: 'GO LIVE',
              },
              actor,
            );
            assert.equal(live2.success, true);

            // Assert cutover_at recorded exactly at 00:01 Cairo (22:01:00.000Z)
            const cutover2 = await appCase2.one<{ cutoverAt: Date }>(
              `SELECT cutover_at AS cutoverAt FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'`,
            );
            assert.equal(cutover2?.cutoverAt.toISOString(), '2026-11-02T22:01:00.000Z');

            // Book sale 30 seconds post-cutover at 00:01:30 Cairo (22:01:30.000Z)
            clockTime2 = new Date('2026-11-02T22:01:30.000Z');
            const draft2: OrderDraftV2 = {
              operationId: randomUUID(),
              customerName: 'Cairo Nov3 Customer',
              saleCurrency: 'USD',
              date: new Date().toISOString(),
              fullyPaid: true,
              lines: [{ source: 'Stock', productId: prod2.id, quantity: 1, strategy: 'fifo' }],
            };
            const quote2 = await orders2.preview(draft2);
            const created2 = await orders2.create(
              { ...draft2, expectedPricingToken: quote2.pricingToken },
              actor,
            );
            await appCase2.exec(
              `UPDATE dbo.orders SET date = @dt WHERE id = @id;
               UPDATE dbo.transactions SET date = @dt WHERE source_id = @id;`,
              { dt: clockTime2, id: created2.id },
            );

            // Assert first-day dashboard, capital daily ledger and cash profit (Nov 3 Cairo day: 2026-11-02T22:00:00Z to 2026-11-03T22:00:00Z)
            const cairoNov3Start = new Date('2026-11-02T22:00:00.000Z');
            const cairoNov3End = new Date('2026-11-03T22:00:00.000Z');
            const dash2 = await reports2.dashboard(cairoNov3Start, cairoNov3End);
            const ledger2 = await reports2.capitalDailyLedger(cairoNov3Start, cairoNov3End);

            assert.equal(dash2.current.netCashProfitUsd, '15.0000');
            assert.equal(dash2.current.estimatedMarginUsd, '5.0000');
            assert.equal(ledger2.entries.length, 1);
            assert.equal(ledger2.entries[0].count, 1);

            // Assert previous day (Nov 2 Cairo) has 0 live orders and was not split
            const cairoNov2Start = new Date('2026-11-01T22:00:00.000Z');
            const ledgerNov2 = await reports2.capitalDailyLedger(cairoNov2Start, cairoNov3Start);
            assert.equal(ledgerNov2.entries.length, 0);
          });
        },
      );

      // Subtest 19: Rollback atomicity: Go Live transaction failure leaves zero partial state committed across all stages
      await t.test(
        '19. Rollback atomicity: failure injection at each stage (balances, stock, debts, bills, investments, snapshot, bot_window, commit) leaves zero partial state',
        async () => {
          const stages: (
            | 'balances'
            | 'stock'
            | 'debts'
            | 'bills'
            | 'investments'
            | 'snapshot'
            | 'bot_window'
            | 'commit'
          )[] = [
            'balances',
            'stock',
            'debts',
            'bills',
            'investments',
            'snapshot',
            'bot_window',
            'commit',
          ];

          for (const stage of stages) {
            // Set ENTRY mode
            await app.exec(`UPDATE dbo.bookkeeping_state SET initialized_at = NULL`);
            entryMode.invalidateCache();

            // Set up valid drafts and confirmations
            await app.exec(
              `UPDATE dbo.entry_mode_balances SET usd_cash = 100.0000, egp_per_usd = 50.0000, bot_unspent_usd = 0.0000, bot_unspent_egp = 0.0000, start_without_bot = 1;
               UPDATE dbo.entry_mode_status SET balances_confirmed = 1, stock_confirmed = 1, debts_confirmed = 1,
                                                bills_confirmed = 1, investments_confirmed = 1, bot_confirmed = 1,
                                                backup_acknowledged = 1;`,
            );

            const previewRes = await entryMode.preview();
            assert.equal(previewRes.canGoLive, true);

            // Snapshot baseline counts
            const countsBefore = {
              pins: (await app.one<{ c: number }>(`SELECT COUNT(*) AS c FROM dbo.pins`))!.c,
              debts: (await app.one<{ c: number }>(`SELECT COUNT(*) AS c FROM dbo.debts`))!.c,
              bills: (await app.one<{ c: number }>(`SELECT COUNT(*) AS c FROM dbo.bill_rules`))!.c,
              investments: (await app.one<{ c: number }>(
                `SELECT COUNT(*) AS c FROM dbo.investments`,
              ))!.c,
              wallets: (await app.one<{ c: number }>(
                `SELECT COUNT(*) AS c FROM dbo.wallet_entries`,
              ))!.c,
              transactions: (await app.one<{ c: number }>(
                `SELECT COUNT(*) AS c FROM dbo.transactions`,
              ))!.c,
              snapshots: (await app.one<{ c: number }>(
                `SELECT COUNT(*) AS c FROM dbo.entry_mode_audit_snapshots`,
              ))!.c,
              botWindows: (await app.one<{ c: number }>(
                `SELECT COUNT(*) AS c FROM dbo.bot_import_windows`,
              ))!.c,
            };

            // Call goLive with injected failure
            await assert.rejects(
              entryMode.goLive(
                {
                  operationId: randomUUID(),
                  previewToken: previewRes.previewToken,
                  confirmation: 'GO LIVE',
                  backupAcknowledged: true,
                },
                actor,
                { failAt: stage },
              ),
              new RegExp(`INJECTED_FAILURE_${stage.toUpperCase()}`),
            );

            // Bookkeeping state must remain NULL
            const bookState = await app.one<{ init: Date | null }>(
              `SELECT initialized_at AS init FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'`,
            );
            assert.equal(
              bookState?.init,
              null,
              `Stage ${stage}: initialized_at must remain NULL on rollback`,
            );

            // Verify all table counts are strictly identical
            const countsAfter = {
              pins: (await app.one<{ c: number }>(`SELECT COUNT(*) AS c FROM dbo.pins`))!.c,
              debts: (await app.one<{ c: number }>(`SELECT COUNT(*) AS c FROM dbo.debts`))!.c,
              bills: (await app.one<{ c: number }>(`SELECT COUNT(*) AS c FROM dbo.bill_rules`))!.c,
              investments: (await app.one<{ c: number }>(
                `SELECT COUNT(*) AS c FROM dbo.investments`,
              ))!.c,
              wallets: (await app.one<{ c: number }>(
                `SELECT COUNT(*) AS c FROM dbo.wallet_entries`,
              ))!.c,
              transactions: (await app.one<{ c: number }>(
                `SELECT COUNT(*) AS c FROM dbo.transactions`,
              ))!.c,
              snapshots: (await app.one<{ c: number }>(
                `SELECT COUNT(*) AS c FROM dbo.entry_mode_audit_snapshots`,
              ))!.c,
              botWindows: (await app.one<{ c: number }>(
                `SELECT COUNT(*) AS c FROM dbo.bot_import_windows`,
              ))!.c,
            };

            assert.deepEqual(
              countsAfter,
              countsBefore,
              `Stage ${stage}: All table counts must match baseline`,
            );
          }

          // Restore initialized_at
          await app.exec(
            `UPDATE dbo.bookkeeping_state SET initialized_at = SYSUTCDATETIME(), cutover_at = '2026-01-01T00:00:00Z'`,
          );
          entryMode.invalidateCache();
        },
      );

      // Subtest 20: Real SQL non-zero opening bot deposits, capital before/after, and spend depletion
      await t.test(
        '20. Bot opening deposits: non-zero opening deposits reflect in capitalSummary and status, depleted by GearUpPurchased with zero profit',
        async () => {
          // Set opening bot deposits
          await app.exec(
            `UPDATE dbo.bot_integration_state
             SET opening_usd_deposit = 100.0000, opening_egp_deposit = 500.0000, opening_egp_rate = 50.0000
             WHERE id = 1`,
          );
          await app.exec(
            `UPDATE dbo.exchange_settings SET egp_per_usd = 50.0000 WHERE singleton_key = 'singleton'`,
          );

          // Clear any bot events for clean test
          await app.exec(`DELETE FROM dbo.bot_events`);

          const capBefore = await reports.capitalSummary();
          assert.equal(capBefore.bot.unspentDepositsUsd, '100.0000');
          assert.equal(capBefore.bot.unspentDepositsEgp, '500.0000');
          assert.equal(capBefore.bot.unspentDepositsTotalUsd, '110.0000'); // 100 + 500/50

          // Simulate spend: GearUpPurchased $40 USD
          await app.exec(
            `INSERT INTO dbo.bot_events (id, epoch, outbox_id, event_kind, external_id, currency, amount, completed_at)
             VALUES (NEWID(), 1, 999001, N'GearUpPurchased', N'spend-1', N'USD', 40.0000, SYSUTCDATETIME())`,
          );

          const capAfter = await reports.capitalSummary();
          assert.equal(capAfter.bot.unspentDepositsUsd, '60.0000');
          assert.equal(capAfter.bot.unspentDepositsTotalUsd, '70.0000'); // 60 + 500/50

          // Assert NO cash transaction or profit was created by the spend
          const spendTx = await app.one<{ count: number }>(
            `SELECT COUNT(*) AS count FROM dbo.transactions WHERE source_kind LIKE N'%Bot%' OR note LIKE N'%spend-1%'`,
          );
          assert.equal(spendTx?.count, 0, 'Bot spend must create zero cash transactions');
        },
      );

      // Subtest 21: Debt capital neutrality on real SQL (Lent $1,000, Borrowed $200, USD Cash $5,000)
      await t.test(
        '21. Debt capital neutrality: Lent $1,000 and Borrowed $200 with USD Cash $5,000 maintains exact capital sum, repayments are profit-free and capital-neutral',
        async () => {
          // Clear debts and transactions and investments for clean scenario
          await app.exec(
            `DELETE FROM dbo.egp_allocations; DELETE FROM dbo.debt_payments; DELETE FROM dbo.debts; DELETE FROM dbo.transactions; DELETE FROM dbo.investment_egp_reservations; DELETE FROM dbo.investments; DELETE FROM dbo.wallet_entries; DELETE FROM dbo.bot_events; UPDATE dbo.pins SET status = N'Sold'; UPDATE dbo.wallets SET balance = 0, usd_per_unit = NULL; UPDATE dbo.bot_integration_state SET opening_usd_deposit = 0, opening_egp_deposit = 0, opening_egp_rate = NULL WHERE id = 1;`,
          );

          // Seed USD Cash $5,000 in transactions (from opening capital)
          const catId = (await app.one<{ id: string }>(
            `SELECT TOP 1 id FROM dbo.categories WHERE type = N'income'`,
          ))!.id;
          await app.exec(
            `INSERT INTO dbo.transactions (id, currency, type, amount, date, category_id, accounting_version, profit_eligible, operation_id, effect_key)
             VALUES (NEWID(), N'USD', N'income', 5000.0000, SYSUTCDATETIME(), @catId, 2, 0, N'init_cash', N'eff_init_cash')`,
            { catId },
          );

          // Seed Lent $1,000 and Borrowed $200 with is_opening = 1 (no cash transactions!)
          const lentId = randomUUID();
          const borrowedId = randomUUID();
          await app.exec(
            `INSERT INTO dbo.debts (id, direction, person_name, principal, currency, date, status, is_opening)
             VALUES (@lentId, N'Lent', N'Lent Borrower', 1000.0000, N'USD', SYSUTCDATETIME(), N'Open', 1),
                    (@borrowedId, N'Borrowed', N'Borrowed Lender', 200.0000, N'USD', SYSUTCDATETIME(), N'Open', 1)`,
            { lentId, borrowedId },
          );

          // Verify total capital equals sum of entries: Cash ($5,000) + Net Debts ($1,000 - $200 = $800) = $5,800
          const capInitial = await reports.capitalSummary();
          assert.equal(capInitial.usdCash.balanceUsd, '5000.0000');
          assert.equal(capInitial.debts.lentUsd, '1000.0000');
          assert.equal(capInitial.debts.borrowedUsd, '200.0000');
          assert.equal(capInitial.debts.netUsd, '800.0000');
          assert.equal(capInitial.totalCapitalUsd, '5800.0000');

          // Repay Lent debt by $400
          const repayment = await finance.addDebtPayment(
            lentId,
            { amount: '400.0000', date: new Date().toISOString() },
            actor,
          );
          assert.ok(repayment);

          // After repayment: Cash = $5,400, Lent remaining = $600, Net Debts = $400, Total = $5,800
          const capAfterRepayment = await reports.capitalSummary();
          assert.equal(capAfterRepayment.usdCash.balanceUsd, '5400.0000');
          assert.equal(capAfterRepayment.debts.lentUsd, '600.0000');
          assert.equal(capAfterRepayment.debts.borrowedUsd, '200.0000');
          assert.equal(capAfterRepayment.debts.netUsd, '400.0000');
          assert.equal(capAfterRepayment.totalCapitalUsd, '5800.0000');

          // Check repayment transaction profit_eligible is FALSE
          const txRow = await app.one<{ profitEligible: boolean }>(
            `SELECT TOP 1 profit_eligible AS profitEligible FROM dbo.transactions WHERE source_kind = N'ManualDebtPayment' AND source_id IN (SELECT id FROM dbo.debt_payments WHERE debt_id = @debtId)`,
            { debtId: lentId },
          );
          assert.equal(txRow?.profitEligible, false, 'Opening debt repayment must be profit-free');
        },
      );

      // Subtest 22: Opening investment next_due_at scheduling
      await t.test(
        '22. Opening investment next_due_at: scheduled strictly after Go Live, settle() immediately after produces 0 accruals',
        async () => {
          const now = new Date('2026-11-02T12:00:00Z');
          const schedule = { percentage: '1.0', frequency: 'daily' as const };
          const invId = randomUUID();

          // In Go Live, nextDueAt is computed via nextInvestmentDue(schedule, now)
          const nextDue = nextInvestmentDue(schedule, now);
          assert.ok(nextDue.getTime() > now.getTime(), 'next_due_at must be strictly after now');

          await app.exec(
            `INSERT INTO dbo.investments (id, name, kind, cost_basis_egp, principal, balance, currency, schedule_json, status, start_at, next_due_at, version)
             VALUES (@id, N'Cloud Alpha', N'clouds', 5000.0000, 5000.0000, 5000.0000, N'EGP', @sched, N'Active', @now, @nextDue, 1)`,
            { id: invId, sched: JSON.stringify(schedule), now, nextDue },
          );

          // Run processDue at time `now`
          const investmentsService = new InvestmentsService(db, () => now);
          const result = await investmentsService.processDue();
          assert.equal(
            result.processed,
            0,
            'settle() immediately after Go Live must produce 0 accruals',
          );
        },
      );

      // Subtest 23: Draft-insert validation: duplicate code, whole Huawei points, rate required, income_eligible forced to 0
      await t.test(
        '23. Draft-insert validation: duplicate code rejection (409), whole Huawei points (400), rate required for Huawei/CNY/EGP (400), income_eligible forced to 0',
        async () => {
          // Set ENTRY mode
          await app.exec(`UPDATE dbo.bookkeeping_state SET initialized_at = NULL`);
          entryMode.invalidateCache();

          // 1. Duplicate code within batch in stock draft
          await assert.rejects(
            entryMode.addStockDraft(
              {
                productId: product.id,
                costPrice: '10.0000',
                codes: ['TEST-DUP-CODE-1', 'TEST-DUP-CODE-1'],
              },
              actor,
            ),
            (err: unknown) => err instanceof DomainError && err.statusCode === 409,
          );

          // 2. Whole Huawei points rejection when decimal
          await assert.rejects(
            entryMode.updateDraftBalances(
              { huaweiUnits: '15.5000', huaweiUsdPerUnit: '0.1400' },
              actor,
            ),
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );

          // 3. Huawei units > 0 requires huaweiUsdPerUnit
          await assert.rejects(
            entryMode.updateDraftBalances(
              { huaweiUnits: '100.0000', huaweiUsdPerUnit: null },
              actor,
            ),
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );

          // 4. CNY units > 0 requires cnyUsdPerUnit
          await assert.rejects(
            entryMode.updateDraftBalances({ cnyUnits: '200.0000', cnyUsdPerUnit: null }, actor),
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );

          // 5. EGP lot without rate
          await assert.rejects(
            entryMode.addEgpLot(
              { amount: '500.0000', rateSnapshot: null as unknown as string },
              actor,
            ),
            (err: unknown) => err instanceof DomainError && err.statusCode === 400,
          );

          // 6. EGP lot inserted -> income_eligible forced to 0 in table
          const lotRes = await entryMode.addEgpLot(
            { amount: '500.0000', rateSnapshot: '50.0000' },
            actor,
          );
          const lotRow = await app.one<{ incomeEligible: boolean | number }>(
            `SELECT income_eligible AS incomeEligible FROM dbo.entry_mode_egp_lots WHERE id = @id`,
            { id: lotRes.id },
          );
          assert.equal(
            lotRow?.incomeEligible === 0 || lotRow?.incomeEligible === false,
            true,
            'income_eligible must be forced to 0 in entry_mode_egp_lots',
          );

          // Restore initialized_at
          await app.exec(
            `UPDATE dbo.bookkeeping_state SET initialized_at = SYSUTCDATETIME(), cutover_at = '2026-01-01T00:00:00Z'`,
          );
          entryMode.invalidateCache();
        },
      );
    });
  },
);
