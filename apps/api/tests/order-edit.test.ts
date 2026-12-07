import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { withDisposableLocalDb } from './helpers/localdb';
import { cleanDatabase } from './helpers/database';
import { seedCommerceFixture } from './helpers/fixtures';
import { WalletService } from '../src/modules/wallets/wallet.service';
import { OrdersService } from '../src/modules/orders/orders.service';
import type { Sql } from '../src/db/database';
import { FinanceService } from '../src/modules/finance/finance.service';
import { ContactsService } from '../src/modules/contacts/contacts.service';
import { ReportsService } from '../src/modules/reports/reports.service';
import { InvestmentsService } from '../src/modules/investments/investments.service';
import { availableEgpLotsQuery } from '../src/modules/investments/investment-funding';
import type { OrderEditInput } from '../src/shared/order-edit';

const actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };
async function batches(db: Sql, path: string) {
  for (const batch of (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im))
    if (batch.trim()) await db.exec(batch);
}
test(
  'order edits: atomic saved-rate corrections, debts, refunds and replay on disposable SQL',
  {
    skip: process.env.RUN_LOCALDB_BOT_TESTS !== '1',
    timeout: 600000,
  },
  async (t) => {
    await withDisposableLocalDb(async (app) => {
      await batches(app, resolve(__dirname, '../../../docs/DATABASE_SCHEMA.sql'));
      assert.equal(
        (
          await app.one<{ found: number }>(
            `SELECT CASE WHEN OBJECT_ID(N'dbo.order_adjustments',N'U') IS NULL THEN 0 ELSE 1 END AS found`,
          )
        )?.found,
        1,
        'fresh schema contains order adjustment history',
      );
      // Reproduce the prior schema inside this disposable database, then upgrade it.
      await app.exec(`DROP TABLE dbo.order_payment_refunds; DROP TABLE dbo.order_adjustments;
      ALTER TABLE dbo.order_lines DROP COLUMN sell_total_usd_snapshot;
      ALTER TABLE dbo.wallets DROP CONSTRAINT CK_wallets_balance;
      ALTER TABLE dbo.wallets ADD CONSTRAINT CK_wallets_balance CHECK(balance>=0);`);
      await batches(app, resolve(__dirname, '../sql/20261029-order-adjustments.sql'));
      await batches(app, resolve(__dirname, '../sql/20261029-order-adjustments.sql'));
      await app.exec("UPDATE dbo.wallets SET balance=-1 WHERE asset=N'EGP'");
      await assert.rejects(
        app.exec("UPDATE dbo.wallets SET balance=-1 WHERE asset=N'HUAWEI'"),
        /CHECK|constraint/i,
      );
      await app.exec("UPDATE dbo.wallets SET balance=0 WHERE asset=N'EGP'");
      await batches(app, resolve(__dirname, '../sql/20261108-unified-wallets.sql'));
      await batches(app, resolve(__dirname, '../sql/20261108-unified-wallets.sql'));
      await app.exec("UPDATE dbo.wallets SET balance=-1 WHERE asset=N'USD'");
      await assert.rejects(
        app.exec("UPDATE dbo.wallets SET balance=-1 WHERE asset=N'HUAWEI'"),
        /CHECK|constraint/i,
      );
      await app.exec("UPDATE dbo.wallets SET balance=0 WHERE asset=N'USD'");
      const db = app.asDatabase();
      const scenario = (name: string, run: () => Promise<void>) =>
        t.test(
          name,
          {
            skip:
              !!process.env.ORDER_EDIT_CASE && !new RegExp(process.env.ORDER_EDIT_CASE).test(name),
          },
          run,
        );
      async function fixture(
        fullyPaid = true,
        saleCurrency: 'USD' | 'EGP' = 'USD',
        asset = 'HUAWEI',
        sell = '100',
        quantity = 1,
      ) {
        await db.exec(
          'DELETE FROM dbo.investment_egp_reservations; DELETE FROM dbo.investment_events; DELETE FROM dbo.investment_price_history; DELETE FROM dbo.investment_rate_history; DELETE FROM dbo.investments; DELETE FROM dbo.investment_gold_prices;',
        );
        await cleanDatabase(db);
        const f = await seedCommerceFixture(db),
          wallets = new WalletService(db);
        await wallets.initializeOpening(
          {
            operationId: randomUUID(),
            nativeWallets: [
              { asset: 'HUAWEI', units: '10000', usdPerUnit: '0.02' },
              { asset: 'CNY', units: '1000', usdPerUnit: '0.2' },
            ],
            egpLots: [],
          },
          actor,
        );
        await wallets.setSellingRate(
          { operationId: randomUUID(), expectedVersion: 1, egpPerUsd: '50' },
          actor,
        );
        await db.exec(
          `UPDATE dbo.products SET default_sell_price=@sell,purchase_price=@cost WHERE id=@id;
        UPDATE dbo.subcategories SET purchase_asset=@asset WHERE id=@sub`,
          {
            id: f.huaweiProductId,
            sub: f.huaweiSubcategoryId,
            sell,
            asset,
            cost: asset === 'HUAWEI' ? '200' : '4',
          },
        );
        const orders = new OrdersService(db, f.pinCipher, wallets);
        const draft = {
          operationId: randomUUID(),
          date: new Date().toISOString(),
          saleCurrency,
          fullyPaid,
          paidAmount: fullyPaid ? undefined : '40',
          customerName: 'Alice',
          contactId: f.customerId,
          lines: [{ source: 'TopUp' as const, productId: f.huaweiProductId, quantity }],
          warningDays: 3,
        };
        const quote = await orders.preview(draft);
        const created = await orders.create(
          { ...draft, expectedPricingToken: quote.pricingToken },
          actor,
        );
        return { orders, wallets, id: created.id, f };
      }
      async function command(
        orders: OrdersService,
        id: string,
        total: string,
        more: Partial<OrderEditInput> = {},
      ) {
        const state = await orders.editing(id);
        return {
          operationId: randomUUID(),
          expectedStateToken: state.expectedStateToken,
          date: new Date().toISOString(),
          totalSellPrice: total,
          lineCosts: [],
          paidDifference: false,
          refundConfirmed: false,
          ...more,
        };
      }
      async function edit(
        orders: OrdersService,
        id: string,
        total: string,
        more: Partial<OrderEditInput> = {},
      ) {
        return orders.edit(id, await command(orders, id, total, more), actor);
      }
      const balance = async (wallets: WalletService, asset: string) =>
        Number((await wallets.summary()).wallets.find((w) => w.asset === asset)?.balance);
      await scenario(
        'fully paid price increase collects once and native correction preserves original rate',
        async () => {
          const { orders, wallets, id } = await fixture();
          const detail = await orders.detail(id, { page: 1, pageSize: 10 });
          const command = {
            operationId: randomUUID(),
            expectedStateToken: detail.editStateToken!,
            date: new Date().toISOString(),
            totalSellPrice: '120',
            lineCosts: [{ lineId: detail.lines[0]!.id, nativeTotal: '250' }],
            paidDifference: true,
            refundConfirmed: false,
          };
          await orders.edit(id, command, actor);
          await orders.edit(id, command, actor);
          assert.equal((await orders.detail(id, { page: 1, pageSize: 10 })).paidAmount, '120.0000');
          assert.equal(
            Number((await wallets.summary()).wallets.find((w) => w.asset === 'HUAWEI')?.balance),
            9750,
          );
          await assert.rejects(
            orders.edit(id, { ...command, totalSellPrice: '130' }, actor),
            /operation|payload/i,
          );
          const history = await db.one<{ count: number }>(
            'SELECT COUNT(*) AS count FROM dbo.order_adjustments',
          );
          assert.equal(history?.count, 1);
        },
      );
      await scenario(
        'partial price reductions update debt then settle then refund without another receipt',
        async () => {
          const { orders, id } = await fixture(false);
          for (const [total, remaining, refund] of [
            ['60', '20', false],
            ['40', '0', false],
            ['30', '0', true],
          ] as const) {
            const detail = await orders.detail(id, { page: 1, pageSize: 10 });
            await orders.edit(
              id,
              {
                operationId: randomUUID(),
                expectedStateToken: detail.editStateToken!,
                date: new Date().toISOString(),
                totalSellPrice: total,
                lineCosts: [],
                paidDifference: false,
                refundConfirmed: refund,
              },
              actor,
            );
            const debt = await db.one<{ remaining: string }>(
              `SELECT CONVERT(varchar(40),d.principal-COALESCE((SELECT SUM(p.amount-COALESCE(r.amount,0)) FROM dbo.debt_payments p OUTER APPLY(SELECT SUM(amount) amount FROM dbo.order_payment_refunds WHERE payment_id=p.order_payment_id) r WHERE p.debt_id=d.id),0)) AS remaining FROM dbo.debts d WHERE order_id=@id`,
              { id },
            );
            assert.equal(Number(debt?.remaining), Number(remaining));
          }
          assert.equal(
            (await db.one<{ count: number }>('SELECT COUNT(*) count FROM dbo.order_payments'))
              ?.count,
            1,
          );
          assert.equal(
            Number(
              (
                await db.one<{ paid: string }>(
                  'SELECT paid_amount paid FROM dbo.orders WHERE id=@id',
                  { id },
                )
              )?.paid,
            ),
            30,
          );
        },
      );
      await scenario(
        'refund from a fully converted EGP receipt goes negative without rewriting FX',
        async () => {
          const { orders, wallets, id } = await fixture(true, 'EGP');
          await wallets.convert(
            {
              operationId: randomUUID(),
              egpSpent: '5000',
              egpPerUsd: '50',
              date: new Date().toISOString(),
            },
            actor,
          );
          const detail = await orders.detail(id, { page: 1, pageSize: 10 });
          await orders.edit(
            id,
            {
              operationId: randomUUID(),
              expectedStateToken: detail.editStateToken!,
              date: new Date().toISOString(),
              totalSellPrice: '4800',
              lineCosts: [],
              paidDifference: false,
              refundConfirmed: true,
            },
            actor,
          );
          assert.equal(
            Number((await wallets.summary()).wallets.find((w) => w.asset === 'EGP')?.balance),
            -200,
          );
          assert.equal(
            (
              await db.one<{ count: number }>(
                'SELECT COUNT(*) count FROM dbo.egp_allocations WHERE reversal_of IS NOT NULL',
              )
            )?.count,
            0,
          );
          assert.equal(
            Number(
              (await wallets.summary()).wallets.find((w) => w.asset === 'EGP')?.stats.receivedUnits,
            ),
            4800,
            'receipt statistics deduct confirmed refunds',
          );
        },
      );
      await scenario(
        'anonymous paid increase requires a name, then creates a debt without another receipt',
        async () => {
          const { orders, wallets, id } = await fixture();
          await db.exec('UPDATE dbo.orders SET customer_name=NULL,contact_id=NULL WHERE id=@id', {
            id,
          });
          await assert.rejects(edit(orders, id, '120'), /Customer name/);
          await edit(orders, id, '120', { customerName: 'New customer' });
          const debt = (await new FinanceService(db, wallets).listDebts())[0]!;
          assert.equal(Number(debt.remaining), 20);
          assert.equal(debt.personName, 'New customer');
          assert.equal(
            (await db.one<{ count: number }>('SELECT COUNT(*) count FROM dbo.order_payments'))
              ?.count,
            1,
          );
          await assert.rejects(edit(orders, id, '130', { paidDifference: true }), /Unpaid/);
        },
      );
      await scenario(
        'multi-payment refund reconciles Finance, Contacts, reports and later collection',
        async () => {
          const { orders, wallets, id, f } = await fixture(false);
          await orders.addPayment(
            id,
            { amount: '20', date: new Date().toISOString(), operationId: randomUUID() },
            actor,
          );
          await orders.addPayment(
            id,
            { amount: '10', date: new Date().toISOString(), operationId: randomUUID() },
            actor,
          );
          await edit(orders, id, '50', { refundConfirmed: true });
          await edit(orders, id, '80');
          assert.equal(
            Number((await new FinanceService(db, wallets).listDebts())[0]!.remaining),
            30,
          );
          assert.equal(
            Number((await new ContactsService(db).detail(f.customerId)).outstanding),
            30,
          );
          const report = await new ReportsService(db).full(
            new Date('2026-01-01'),
            new Date(Date.now() + 60000),
          );
          assert.equal(Number(report.debts.people[0]?.remaining), 30);
          await orders.addPayment(
            id,
            { amount: '30', date: new Date().toISOString(), operationId: randomUUID() },
            actor,
          );
          const after = await orders.detail(id, { page: 1, pageSize: 10 });
          assert.equal(after.status, 'Completed');
          assert.equal(Number(after.paidAmount), 80);
          assert.equal(
            Number((await new FinanceService(db, wallets).listDebts())[0]!.remaining),
            0,
          );
          assert.equal(
            after.payments.reduce((sum, p) => sum + Number(p.effectiveAmount), 0),
            80,
          );
        },
      );
      await scenario(
        'native cost reductions and increases cancel back to opening once',
        async () => {
          const { orders, wallets, id } = await fixture();
          const line = (await orders.editing(id)).lines[0]!;
          await edit(orders, id, '100', { lineCosts: [{ lineId: line.id, nativeTotal: '150' }] });
          await edit(orders, id, '80', {
            lineCosts: [{ lineId: line.id, nativeTotal: '250' }],
            refundConfirmed: true,
          });
          assert.equal(await balance(wallets, 'HUAWEI'), 9750);
          const op = randomUUID();
          await orders.cancel(id, actor, op);
          await orders.cancel(id, actor, op);
          assert.equal(await balance(wallets, 'HUAWEI'), 10000);
          assert.equal(
            Number((await orders.detail(id, { page: 1, pageSize: 10 })).cashContributionUsd),
            0,
          );
        },
      );
      await scenario(
        'USD and yuan cost corrections use saved rates and never duplicate prepaid expense',
        async () => {
          for (const asset of ['USD', 'CNY']) {
            const { orders, wallets, id } = await fixture(true, 'USD', asset);
            const line = (await orders.editing(id)).lines[0]!;
            await db.exec('UPDATE dbo.wallets SET usd_per_unit=9 WHERE asset=@asset', { asset });
            await edit(orders, id, '100', { lineCosts: [{ lineId: line.id, nativeTotal: '6' }] });
            const after = await orders.detail(id, { page: 1, pageSize: 10 });
            assert.equal(Number(after.costUsdSnapshot), asset === 'USD' ? 6 : 1.2);
            assert.equal(Number(after.cashContributionUsd), asset === 'USD' ? 94 : 100);
            await edit(orders, id, '100', { lineCosts: [{ lineId: line.id, nativeTotal: '3' }] });
            await orders.cancel(id, actor, randomUUID());
            assert.equal(
              Number((await orders.detail(id, { page: 1, pageSize: 10 })).cashContributionUsd),
              0,
            );
            if (asset === 'CNY') assert.equal(await balance(wallets, 'CNY'), 1000);
          }
        },
      );
      await scenario(
        'cost-only edit uses the rounded USD invoice for displayed margin',
        async () => {
          const { orders, id } = await fixture(true, 'USD', 'USD', '5.5555');
          const line = (await orders.editing(id)).lines[0]!;
          await edit(orders, id, '5.56', { lineCosts: [{ lineId: line.id, nativeTotal: '3' }] });
          const detail = await orders.detail(id, { page: 1, pageSize: 10 });
          assert.equal(Number(detail.profit), 2.56);
          const report = await new ReportsService(db).dashboard(
            new Date('2026-01-01'),
            new Date(Date.now() + 60000),
          );
          assert.equal(Number(report.estimatedMarginUsd), 2.56);
        },
      );
      await scenario(
        'cards edit selling total without changing acquisition cost or delivered codes',
        async () => {
          const { orders, f } = await fixture();
          const draft = {
            operationId: randomUUID(),
            date: new Date().toISOString(),
            saleCurrency: 'USD' as const,
            fullyPaid: true,
            lines: [
              {
                source: 'External' as const,
                productId: f.cardProductId,
                quantity: 2,
                nativeUnitCost: '4',
                sellUnitUsd: '50',
                codes: ['EDIT-CARD-A', 'EDIT-CARD-B'],
              },
            ],
            warningDays: 3,
          };
          const quote = await orders.preview(draft),
            created = await orders.create(
              { ...draft, expectedPricingToken: quote.pricingToken },
              actor,
            );
          const before = await orders.detail(created.id, { page: 1, pageSize: 10 });
          await assert.rejects(
            edit(orders, created.id, '90', {
              refundConfirmed: true,
              lineCosts: [{ lineId: before.lines[0]!.id, nativeTotal: '7' }],
            }),
            /card|top.up/i,
          );
          await edit(orders, created.id, '90', { refundConfirmed: true });
          const after = await orders.detail(created.id, { page: 1, pageSize: 10 });
          assert.equal(Number(after.costUsdSnapshot), 8);
          assert.deepEqual(after.lines[0]!.externalCodes, before.lines[0]!.externalCodes);
          assert.equal(after.lines[0]!.quantity, 2);
        },
      );
      await scenario(
        'large quantity corrections preserve exact line and report USD totals',
        async () => {
          for (const saleCurrency of ['USD', 'EGP'] as const) {
            const { orders, id } = await fixture(true, saleCurrency, 'USD', '1', 3000);
            await edit(orders, id, saleCurrency === 'USD' ? '100' : '5000', {
              refundConfirmed: true,
            });
            const report = await new ReportsService(db).full(
              new Date('2026-01-01'),
              new Date(Date.now() + 60000),
            );
            assert.equal(Number(report.trading[0]?.revenue), 100);
          }
        },
      );
      await scenario(
        'mixed same-asset corrections check the net spend regardless of request order',
        async () => {
          const { orders, f } = await fixture();
          const second = randomUUID();
          await db.exec(
            `INSERT INTO dbo.products(id,subcategory_id,name_ar,name_en,purchase_price,default_sell_price,pricing_version,sort_order,active,updated_at)
        SELECT @second,subcategory_id,name_ar,N'Second top-up',purchase_price,default_sell_price,1,2,1,SYSUTCDATETIME() FROM dbo.products WHERE id=@first`,
            { second, first: f.huaweiProductId },
          );
          const draft = {
            operationId: randomUUID(),
            date: new Date().toISOString(),
            saleCurrency: 'USD' as const,
            fullyPaid: true,
            warningDays: 3,
            lines: [f.huaweiProductId, second].map((productId) => ({
              source: 'TopUp' as const,
              productId,
              quantity: 1,
            })),
          };
          const quote = await orders.preview(draft),
            created = await orders.create(
              { ...draft, expectedPricingToken: quote.pricingToken },
              actor,
            );
          const state = await orders.editing(created.id);
          await db.exec("UPDATE dbo.wallets SET balance=0 WHERE asset=N'HUAWEI'");
          await edit(orders, created.id, '200', {
            lineCosts: [
              { lineId: state.lines[0]!.id, nativeTotal: '250' },
              { lineId: state.lines[1]!.id, nativeTotal: '150' },
            ],
          });
          assert.equal(
            Number(
              (
                await db.one<{ balance: string }>(
                  "SELECT balance FROM dbo.wallets WHERE asset=N'HUAWEI'",
                )
              )?.balance,
            ),
            0,
          );
        },
      );
      await scenario(
        'insufficient native cost and unconfirmed refund roll back every effect',
        async () => {
          const { orders, wallets, id } = await fixture();
          const line = (await orders.editing(id)).lines[0]!;
          const before = await balance(wallets, 'HUAWEI');
          await assert.rejects(
            edit(orders, id, '120', {
              paidDifference: true,
              lineCosts: [{ lineId: line.id, nativeTotal: '20000' }],
            }),
            /Insufficient/,
          );
          await assert.rejects(edit(orders, id, '80'), /Confirm/);
          assert.equal(await balance(wallets, 'HUAWEI'), before);
          assert.equal(
            (await db.one<{ count: number }>('SELECT COUNT(*) count FROM dbo.order_adjustments'))
              ?.count,
            0,
          );
          assert.equal(Number((await orders.editing(id)).paidAmount), 100);
        },
      );
      await scenario(
        'zero totals refund once and no-op changes append no adjustments',
        async () => {
          const { orders, wallets, id } = await fixture();
          await edit(orders, id, '100');
          assert.equal(
            (await db.one<{ count: number }>('SELECT COUNT(*) count FROM dbo.order_adjustments'))
              ?.count,
            0,
          );
          const line = (await orders.editing(id)).lines[0]!;
          await edit(orders, id, '0', {
            refundConfirmed: true,
            lineCosts: [{ lineId: line.id, nativeTotal: '0' }],
          });
          assert.equal(Number((await orders.editing(id)).paidAmount), 0);
          assert.equal(await balance(wallets, 'HUAWEI'), 10000);
          await orders.cancel(id, actor, randomUUID());
          assert.equal(await balance(wallets, 'HUAWEI'), 10000);
        },
      );
      await scenario(
        'invested EGP refund keeps reservations; return releases only net receipt capacity',
        async () => {
          const { orders, wallets, id } = await fixture(true, 'EGP');
          const investments = new InvestmentsService(db);
          const position = await investments.create(
            {
              operationId: randomUUID(),
              name: 'Reserved',
              kind: 'direct_stocks',
              currency: 'EGP',
              amount: '5000',
              startAt: new Date().toISOString(),
            },
            actor,
          );
          await edit(orders, id, '4800', { refundConfirmed: true });
          assert.equal(await balance(wallets, 'EGP'), -200);
          assert.equal(
            Number(
              (
                await db.one<{ amount: string }>(
                  'SELECT SUM(reserved_egp) amount FROM dbo.investment_egp_reservations',
                )
              )?.amount,
            ),
            5000,
          );
          await assert.rejects(orders.cancel(id, actor, randomUUID()), /invest/i);
          await investments.sell(
            position.id,
            {
              kind: 'direct_stocks',
              isFull: true,
              operationId: randomUUID(),
              expectedVersion: position.version,
              saleAmount: '5000',
            },
            actor,
          );
          assert.equal(await balance(wallets, 'EGP'), 4800);
          const lots = await db.query<{ units: string; allocatedEgp: string }>(
            availableEgpLotsQuery,
          );
          assert.equal(
            lots.reduce((sum, lot) => sum + Number(lot.units) - Number(lot.allocatedEgp), 0),
            4800,
          );
          await assert.rejects(
            wallets.convert(
              {
                operationId: randomUUID(),
                egpSpent: '4801',
                egpPerUsd: '50',
                date: new Date().toISOString(),
              },
              actor,
            ),
            /Insufficient/,
          );
          await orders.cancel(id, actor, randomUUID());
          assert.equal(await balance(wallets, 'EGP'), 0);
        },
      );
      await scenario(
        'converted refund then new receipt covers a negative wallet, cancellation reverses net once',
        async () => {
          const { orders, wallets, id } = await fixture(true, 'EGP');
          await wallets.convert(
            {
              operationId: randomUUID(),
              egpSpent: '5000',
              egpPerUsd: '50',
              date: new Date().toISOString(),
            },
            actor,
          );
          await edit(orders, id, '4800', { refundConfirmed: true });
          await edit(orders, id, '5100', { paidDifference: true });
          assert.equal(await balance(wallets, 'EGP'), 100);
          await orders.cancel(id, actor, randomUUID());
          assert.equal(await balance(wallets, 'EGP'), 0);
          assert.equal(
            Number((await orders.detail(id, { page: 1, pageSize: 10 })).cashContributionUsd),
            0,
          );
        },
      );
      await scenario(
        'concurrent edits accept only one current token; payment and cancellation invalidate old edits',
        async () => {
          const { orders, id } = await fixture(false);
          const first = await command(orders, id, '120'),
            second = { ...first, operationId: randomUUID(), totalSellPrice: '130' };
          const results = await Promise.allSettled([
            orders.edit(id, first, actor),
            orders.edit(id, second, actor),
          ]);
          assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
          const stale = await command(orders, id, '140');
          await orders.addPayment(
            id,
            { amount: '10', date: new Date().toISOString(), operationId: randomUUID() },
            actor,
          );
          await assert.rejects(orders.edit(id, stale, actor), /changed/);
          const cancelled = await command(orders, id, '150');
          await orders.cancel(id, actor, randomUUID());
          await assert.rejects(orders.edit(id, cancelled, actor), /changed|cannot/i);
        },
      );
      await scenario(
        'independent EGP pricing preserves its original basis through zero and replay',
        async () => {
          const { orders, id } = await fixture(true, 'EGP');
          await db.exec(
            'UPDATE dbo.orders SET selling_rate_snapshot=NULL,usd_list_total=8 WHERE id=@id',
            { id },
          );
          await edit(orders, id, '2500', { refundConfirmed: true });
          assert.equal(Number((await orders.editing(id)).usdListTotal), 4);
          await edit(orders, id, '0', { refundConfirmed: true });
          const input = await command(orders, id, '2500', { paidDifference: true });
          await orders.edit(id, input, actor);
          await orders.edit(id, input, actor);
          assert.equal(Number((await orders.editing(id)).usdListTotal), 4);
          assert.equal(Number((await orders.editing(id)).paidAmount), 2500);
        },
      );
      await scenario(
        'simultaneous payment, cancellation and duplicate retries preserve atomic results',
        async () => {
          const { orders, wallets, id } = await fixture(false);
          const input = await command(orders, id, '120');
          const results = await Promise.allSettled([
            orders.edit(id, input, actor),
            orders.addPayment(
              id,
              { operationId: randomUUID(), amount: '10', date: new Date().toISOString() },
              actor,
            ),
          ]);
          assert.equal(results[1]!.status, 'fulfilled');
          const current = await orders.editing(id);
          assert.equal(Number(current.paidAmount), 50);
          assert.equal(
            Number(current.totalSellPrice),
            results[0]!.status === 'fulfilled' ? 120 : 100,
          );
          const duplicate = await command(orders, id, '130');
          await Promise.all([orders.edit(id, duplicate, actor), orders.edit(id, duplicate, actor)]);
          const racing = await command(orders, id, '140');
          const cancelled = await Promise.allSettled([
            orders.edit(id, racing, actor),
            orders.cancel(id, actor, randomUUID()),
          ]);
          assert.equal(cancelled[1]!.status, 'fulfilled');
          assert.equal((await orders.editing(id)).status, 'Cancelled');
          assert.equal(await balance(wallets, 'HUAWEI'), 10000);
          assert.equal(
            Number((await orders.detail(id, { page: 1, pageSize: 10 })).cashContributionUsd),
            0,
          );
        },
      );
    });
  },
);
