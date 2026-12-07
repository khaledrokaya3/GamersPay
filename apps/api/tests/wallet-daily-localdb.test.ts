import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import type { Sql } from '../src/db/database';
import type { OrderDraftV2, WalletAsset } from '../src/shared/commerce';
import type { OrderEditInput } from '../src/shared/order-edit';
import { OrdersService } from '../src/modules/orders/orders.service';
import { WalletService } from '../src/modules/wallets/wallet.service';
import { cleanDatabase } from './helpers/database';
import { seedCommerceFixture } from './helpers/fixtures';
import { withDisposableLocalDb } from './helpers/localdb';

const actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };
const day = { from: new Date('2026-03-14T00:00:00Z'), to: new Date('2026-03-15T00:00:00Z') };
const nextDay = { from: day.to, to: new Date('2026-03-16T00:00:00Z') };
const orderDate = '2026-03-14T10:00:00.000Z';
async function script(sql: Sql, path: string) {
  for (const batch of (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im))
    if (batch.trim()) await sql.exec(batch);
}

test(
  'wallet daily read model: real disposable SQL scenarios',
  {
    skip: process.env.RUN_LOCALDB_BOT_TESTS !== '1',
    timeout: 600_000,
  },
  async (t) => {
    await withDisposableLocalDb(async (app) => {
      await script(app, resolve(__dirname, '../../../docs/DATABASE_SCHEMA.sql'));
      const db = app.asDatabase();
      const scenario = (name: string, run: () => Promise<void>) =>
        t.test(
          name,
          {
            skip:
              !!process.env.WALLET_DAILY_CASE &&
              !new RegExp(process.env.WALLET_DAILY_CASE).test(name),
          },
          run,
        );

      async function fixture(
        options: { fullyPaid?: boolean; saleCurrency?: 'USD' | 'EGP'; purchaseDate?: string } = {},
      ) {
        await cleanDatabase(db);
        await db.exec(
          "UPDATE dbo.bookkeeping_state SET cutover_at='2026-01-01' WHERE singleton_key=N'singleton'",
        );
        const f = await seedCommerceFixture(db),
          wallets = new WalletService(db);
        await wallets.initializeOpening(
          {
            operationId: randomUUID(),
            nativeWallets: [
              { asset: 'CNY', units: '0', usdPerUnit: null },
              { asset: 'HUAWEI', units: '0', usdPerUnit: null },
            ],
            egpLots: [],
          },
          actor,
        );
        await wallets.purchase(
          {
            operationId: randomUUID(),
            asset: 'CNY',
            unitsReceived: '100',
            usdPaid: '5',
            date: options.purchaseDate ?? '2026-03-14T09:00:00.000Z',
          },
          actor,
        );
        await wallets.setSellingRate(
          { operationId: randomUUID(), expectedVersion: 1, egpPerUsd: '50' },
          actor,
        );
        await db.exec(
          `UPDATE dbo.subcategories SET purchase_asset=N'CNY',name_en=N'CNY TopUp' WHERE id=@sub;
        UPDATE dbo.products SET purchase_price=40,default_sell_price=20,name_en=N'40 Yuan package' WHERE id=@product`,
          { sub: f.huaweiSubcategoryId, product: f.huaweiProductId },
        );
        const orders = new OrdersService(db, f.pinCipher, wallets);
        const draft: OrderDraftV2 = {
          operationId: randomUUID(),
          date: orderDate,
          saleCurrency: options.saleCurrency ?? 'USD',
          fullyPaid: options.fullyPaid ?? true,
          ...(!options.fullyPaid && options.fullyPaid !== undefined ? { paidAmount: '10' } : {}),
          customerName: 'Daily customer',
          contactId: f.customerId,
          warningDays: 3,
          lines: [{ source: 'TopUp', productId: f.huaweiProductId, quantity: 1 }],
        };
        const quote = await orders.preview(draft);
        const created = await orders.create(
          { ...draft, expectedPricingToken: quote.pricingToken },
          actor,
        );
        const read = (
          asset: WalletAsset = 'CNY',
          range = day,
          sign: 'all' | 'positive' | 'negative' = 'all',
          page = 1,
          size = 100,
        ) => wallets.entries(asset, page, size, sign, range);
        return { f, wallets, orders, id: created.id, read };
      }

      await scenario(
        'CNY first day subtracts receipt, full order cost and procurement exactly once',
        async () => {
          const { read } = await fixture();
          const result = await read();
          assert.equal(result.summary?.resultUsd, '13.0000');
          assert.equal(result.summary?.receivedUsd, '20.0000');
          assert.equal(result.summary?.procurementUsd, '5.0000');
          assert.equal(result.summary?.orderCostUsd, '2.0000');
          assert.equal(result.summary?.nativeMovement, '60.0000');
          assert.equal(result.rows.filter((row) => row.receivedAmount !== undefined).length, 1);
          assert.equal(result.rows.filter((row) => row.kind === 'Spend').length, 1);
        },
      );

      await scenario(
        'public detailed order projection excludes private original JSON and internal allocation state',
        async () => {
          const { read, id } = await fixture();
          const order = (await read()).rows.find(
            (row) => row.orderId?.toLowerCase() === id.toLowerCase(),
          )?.order;
          assert.ok(order);
          assert.equal(order.customerName, 'Test Customer');
          assert.equal(order.saleCurrency, 'USD');
          assert.equal(Number(order.totalSellPrice), 20);
          assert.equal(Number(order.costUsdSnapshot), 2);
          assert.equal(Number(order.profitUsd), 18);
          assert.ok(order.number > 0);
          assert.equal(order.lines[0]?.gameName, 'Test Game');
          assert.equal(order.lines[0]?.subcategoryName, 'CNY TopUp');
          assert.equal(order.lines[0]?.productName, '40 Yuan package');
          assert.equal(order.lines[0]?.asset, 'CNY');
          assert.equal(Number(order.lines[0]?.nativeUnits), 40);
          assert.doesNotMatch(
            JSON.stringify(order),
            /originalJson|basisTotal|basisUsd|originalCost|weights|before_json|externalCodes/,
          );
        },
      );

      await scenario(
        'partial payment deducts full cost once and midnight collection belongs to the following day',
        async () => {
          const { read, orders, id } = await fixture({
            fullyPaid: false,
            purchaseDate: '2026-03-13T09:00:00.000Z',
          });
          const initial = await read();
          assert.equal(initial.summary?.resultUsd, '8.0000');
          assert.equal(initial.summary?.receivedUsd, '10.0000');
          assert.equal(initial.summary?.orderCostUsd, '2.0000');
          await orders.addPayment(
            id,
            { operationId: randomUUID(), amount: '10', date: nextDay.from.toISOString() },
            actor,
          );
          assert.deepEqual(
            (await read()).summary,
            initial.summary,
            'upper day bound excludes exact-midnight receipt',
          );
          const collected = await read('CNY', nextDay);
          assert.equal(collected.summary?.resultUsd, '10.0000');
          assert.equal(collected.summary?.receivedUsd, '10.0000');
          assert.equal(collected.summary?.orderCostUsd, '0.0000');
          assert.equal(collected.rows.length, 1);
          assert.equal(
            new Date(collected.rows[0]!.createdAt).toISOString(),
            nextDay.from.toISOString(),
          );
        },
      );

      await scenario(
        'pagination and positive-negative filters preserve whole-day summary independently of visible rows',
        async () => {
          const { read } = await fixture();
          const all = await read(),
            positive = await read('CNY', day, 'positive', 1, 1),
            negative = await read('CNY', day, 'negative', 1, 1);
          assert.ok(all.total >= 2);
          assert.equal(positive.total + negative.total, all.total);
          assert.ok(
            Number(positive.rows[0]?.units) > 0 || Number(positive.rows[0]?.receivedAmount) > 0,
          );
          assert.ok(Number(negative.rows[0]?.units) < 0 || Number(negative.rows[0]?.usdEffect) < 0);
          assert.deepEqual(positive.summary, all.summary);
          assert.deepEqual(negative.summary, all.summary);
          const pages = await Promise.all(
            Array.from({ length: all.total + 1 }, (_, i) => read('CNY', day, 'all', i + 1, 1)),
          );
          assert.deepEqual(
            pages.flatMap((page) => page.rows.map((row) => row.id)),
            all.rows.map((row) => row.id),
          );
          for (const page of pages) assert.deepEqual(page.summary, all.summary);
          assert.equal(pages[all.total]?.rows.length, 0);
        },
      );

      await scenario(
        'saved EGP rate values a 1000 receipt as 20 USD on native and EGP pages without duplicate receipt rows',
        async () => {
          const { read, wallets } = await fixture({ saleCurrency: 'EGP' });
          await wallets.setSellingRate(
            { operationId: randomUUID(), expectedVersion: 2, egpPerUsd: '100' },
            actor,
          );
          const cny = await read(),
            egp = await read('EGP');
          assert.equal(cny.summary?.receivedEgp, '1000.0000');
          assert.equal(cny.summary?.receivedEgpUsd, '20.0000');
          assert.equal(cny.summary?.unvaluedEgp, '0.0000');
          assert.equal(cny.summary?.resultUsd, '13.0000');
          assert.equal(egp.summary?.receivedEgp, '1000.0000');
          assert.equal(egp.summary?.receivedEgpUsd, '20.0000');
          assert.equal(egp.summary?.resultUsd, '18.0000');
          assert.equal(egp.summary?.orderCostUsd, '2.0000');
          assert.equal(egp.summary?.nativeMovement, '1000.0000');
          assert.equal(egp.rows.filter((row) => row.receivedAmount !== undefined).length, 1);
          assert.equal(egp.rows.filter((row) => row.kind === 'SaleReceipt').length, 1);
          assert.equal(cny.rows.filter((row) => row.kind === 'Spend').length, 1);
          assert.equal(egp.rows.filter((row) => row.id.startsWith('cash-')).length, 0);
          assert.deepEqual((await read('EGP', day, 'positive', 1, 1)).summary, egp.summary);
        },
      );

      await scenario(
        'historical mixed-asset order allocates its receipt across assets without counting it twice',
        async () => {
          const { read, orders, wallets, f } = await fixture();
          // Current commands require one subcategory/asset. This deliberately constructs
          // an older mixed-asset receipt to exercise the read model's supported history.
          const second = randomUUID();
          await db.exec(
            `INSERT INTO dbo.products(id,subcategory_id,name_ar,name_en,purchase_price,default_sell_price,pricing_version,sort_order,active,updated_at)
        SELECT @second,subcategory_id,name_ar,N'Historical Huawei package',20,10,1,2,1,SYSUTCDATETIME() FROM dbo.products WHERE id=@first`,
            { second, first: f.huaweiProductId },
          );
          const draft: OrderDraftV2 = {
            operationId: randomUUID(),
            date: '2026-03-14T11:00:00.000Z',
            saleCurrency: 'USD',
            fullyPaid: true,
            warningDays: 3,
            lines: [f.huaweiProductId, second].map((productId) => ({
              source: 'TopUp',
              productId,
              quantity: 1,
            })),
          };
          // The fixture's first order consumed 40 CNY; the second needs another 60.
          const quote = await orders.preview(draft),
            created = await orders.create(
              { ...draft, expectedPricingToken: quote.pricingToken },
              actor,
            );
          await db.exec(
            `UPDATE l SET purchase_asset_snapshot=N'HUAWEI' FROM dbo.order_lines l WHERE l.order_id=@id AND l.product_id=@product;
        UPDATE e SET asset=N'HUAWEI' FROM dbo.wallet_entries e JOIN dbo.order_lines l ON l.id=e.order_line_id WHERE l.order_id=@id AND l.product_id=@product;`,
            { id: created.id, product: second },
          );
          const cny = await read(),
            huawei = await wallets.entries('HUAWEI', 1, 100, 'all', day);
          const cnyReceipt = cny.rows.filter(
            (row) =>
              row.orderId?.toLowerCase() === created.id.toLowerCase() &&
              row.receivedAmount !== undefined,
          );
          const huaweiReceipt = huawei.rows.filter(
            (row) =>
              row.orderId?.toLowerCase() === created.id.toLowerCase() &&
              row.receivedAmount !== undefined,
          );
          assert.equal(cnyReceipt.length, 1);
          assert.equal(huaweiReceipt.length, 1);
          assert.equal(cnyReceipt[0]?.receivedAmount, '20.0000');
          assert.equal(huaweiReceipt[0]?.receivedAmount, '10.0000');
          assert.equal(
            Number(cnyReceipt[0]?.receivedAmount) + Number(huaweiReceipt[0]?.receivedAmount),
            30,
          );
        },
      );

      for (const saleCurrency of ['USD', 'EGP'] as const) {
        await scenario(
          `${saleCurrency} refunds, native cost correction and cancellation reverse each effect once without rewriting prior-day result`,
          async () => {
            const { read, orders, id } = await fixture({ saleCurrency });
            const before = await read(),
              beforeEgp = saleCurrency === 'EGP' ? await read('EGP') : null;
            const state = await orders.editing(id);
            const command: OrderEditInput = {
              operationId: randomUUID(),
              expectedStateToken: state.expectedStateToken,
              date: new Date().toISOString(),
              totalSellPrice: saleCurrency === 'USD' ? '15' : '750',
              lineCosts: [{ lineId: state.lines[0]!.id, nativeTotal: '50' }],
              paidDifference: false,
              refundConfirmed: true,
            };
            await orders.edit(id, command, actor);
            const todayStart = new Date();
            todayStart.setUTCHours(0, 0, 0, 0);
            const today = { from: todayStart, to: new Date(todayStart.getTime() + 86400_000) };
            assert.equal((await read('CNY', today)).summary?.resultUsd, '-5.5000');
            assert.deepEqual(
              (await read()).summary,
              before.summary,
              'saved original basis keeps historical profit stable after invoice/cost edit',
            );
            if (beforeEgp) assert.deepEqual((await read('EGP')).summary, beforeEgp.summary);
            const cancelId = randomUUID();
            await orders.cancel(id, actor, cancelId);
            const cancelled = await read('CNY', today);
            assert.equal(cancelled.summary?.resultUsd, '-18.0000');
            assert.equal(
              Number(cancelled.summary?.resultUsd) + Number(before.summary?.resultUsd),
              -5,
            );
            if (saleCurrency === 'EGP') {
              const egp = await read('EGP', today);
              assert.equal(egp.summary?.resultUsd, '-18.0000');
              assert.equal(egp.summary?.receivedEgp, '-1000.0000');
              assert.equal(egp.summary?.nativeMovement, '-1000.0000');
            }
            await orders.cancel(id, actor, cancelId);
            assert.deepEqual((await read('CNY', today)).summary, cancelled.summary);
            assert.deepEqual((await read()).summary, before.summary);
            assert.doesNotMatch(
              JSON.stringify(cancelled.rows),
              /originalJson|before_json|externalCodes/,
            );
          },
        );
      }

      for (const timestampOrder of ['out-of-order', 'identical'] as const) {
        await scenario(
          `original revision survives ${timestampOrder} effective edit timestamps`,
          async () => {
            const { read, orders, id } = await fixture({ saleCurrency: 'EGP' });
            const initial = await read('EGP');
            const later = new Date(Date.now() - 60_000).toISOString();
            const earlier =
              timestampOrder === 'identical' ? later : new Date(Date.now() - 120_000).toISOString();
            for (const [nativeTotal, date] of [
              ['60', later],
              ['80', earlier],
            ]) {
              const state = await orders.editing(id);
              await orders.edit(
                id,
                {
                  operationId: randomUUID(),
                  expectedStateToken: state.expectedStateToken,
                  date: date!,
                  totalSellPrice: '1000',
                  lineCosts: [{ lineId: state.lines[0]!.id, nativeTotal: nativeTotal! }],
                  paidDifference: false,
                  refundConfirmed: false,
                },
                actor,
              );
            }
            if (timestampOrder === 'identical') {
              // Force UUID order to disagree with revision order; a random UUID must
              // never decide which before-snapshot is the original order basis.
              await db.exec(
                `UPDATE dbo.order_adjustments SET id=CASE JSON_VALUE(before_json,'$.revision')
              WHEN N'0' THEN '00000000-0000-4000-8000-000000000002'
              ELSE '00000000-0000-4000-8000-000000000001' END WHERE order_id=@id`,
                { id },
              );
            }
            const historical = await read('EGP');
            assert.equal(historical.summary?.orderCostUsd, '2.0000');
            assert.equal(historical.summary?.resultUsd, '18.0000');
            assert.deepEqual(historical.summary, initial.summary);
          },
        );
      }

      await scenario(
        'commerce details migration can run twice without changing saved bot metadata',
        async () => {
          const id = randomUUID();
          await db.exec(
            `INSERT INTO dbo.bot_events(id,epoch,outbox_id,event_kind,external_id,currency,amount,completed_at,activity_details_json)
        VALUES(@id,1,1,N'DepositCredited',N'1',N'USD',1,SYSUTCDATETIME(),N'{"username":"saved_user"}')`,
            { id },
          );
          const migration = resolve(__dirname, '../sql/20261029-commerce-details.sql');
          await script(app, migration);
          await script(app, migration);
          const saved = await db.one<{ details: string; byteLength: number }>(
            `SELECT activity_details_json details,
        COL_LENGTH(N'dbo.bot_events',N'activity_details_json') byteLength FROM dbo.bot_events WHERE id=@id`,
            { id },
          );
          assert.equal(saved?.details, '{"username":"saved_user"}');
          assert.equal(saved?.byteLength, 4000);
        },
      );
    });
  },
);
