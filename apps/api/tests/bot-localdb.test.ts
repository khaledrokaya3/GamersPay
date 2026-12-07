import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import type { Database, Sql } from '../src/db/database.js';
import { BotAdminSyncService } from '../src/modules/bot/bot-admin-sync.service.js';
import { BotCatalogService } from '../src/modules/bot/bot-catalog.service.js';
import { BotPinCipher } from '../src/modules/bot/bot-pin-cipher.js';
import { BotStockService } from '../src/modules/bot/bot-stock.service.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { WalletService } from '../src/modules/wallets/wallet.service.js';
import type { Actor, OrderDraftV2 } from '../src/shared/commerce.js';
import { createTestPinCipher } from './helpers/fixtures.js';
import { withDisposableLocalDb } from './helpers/localdb.js';

const root = resolve(__dirname, '../../..');
const actor: Actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };
const migrations = [
  '20261026-wallet-trading.sql',
  '20261026-midasbuy-gearup.sql',
  '20261027-bot-import-windows.sql',
  '20261027-gearup-shared-stock.sql',
  '20261028-gearup-subcategory-ownership.sql',
];
async function script(sql: Sql, path: string) {
  for (const batch of (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im))
    if (batch.trim()) await sql.exec(batch);
}
async function count(sql: Sql, statement: string): Promise<number> {
  return (await sql.one<{ count: number }>(statement))!.count;
}

test(
  'disposable LocalDB: migrations, shared catalog, import, orders and compensation',
  {
    skip:
      process.env.RUN_LOCALDB_BOT_TESTS !== '1'
        ? 'Set RUN_LOCALDB_BOT_TESTS=1 to create disposable Windows LocalDB databases'
        : false,
    timeout: 420_000,
  },
  async (t) => {
    await withDisposableLocalDb(async (app, bot, openBot) => {
      const db = app.asDatabase();
      await script(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
      for (const file of migrations.slice(0, 2))
        await script(app, resolve(root, 'apps/api/sql', file));
      await script(bot, resolve(__dirname, 'helpers/bot-schema.sql'));
      await app.exec(
        `INSERT INTO dbo.users (id,singleton_key,password_hash,created_at,password_changed_at)
      VALUES (@id,N'owner_test',N'hash',SYSUTCDATETIME(),SYSUTCDATETIME());
      UPDATE dbo.bookkeeping_state SET initialized_at=SYSUTCDATETIME(),cutover_at=DATEADD(day,-1,SYSUTCDATETIME());`,
        { id: actor.userId },
      );

      await t.test(
        'migration corrects a generated purchase exactly once and retains deposit income',
        async () => {
          await app.exec(`DECLARE @purchase uniqueidentifier=NEWID(),@deposit uniqueidentifier=NEWID(),@category uniqueidentifier=(SELECT TOP(1) id FROM dbo.categories);
        INSERT INTO dbo.bot_events (id,epoch,outbox_id,event_kind,external_id,currency,amount,completed_at)
        VALUES (@purchase,1,991,N'GearUpPurchased',N'legacy-purchase',N'USD',5,SYSUTCDATETIME()),
               (@deposit,1,992,N'DepositCredited',N'legacy-deposit',N'USD',20,SYSUTCDATETIME());
        INSERT INTO dbo.transactions (id,currency,type,amount,date,category_id,source_kind,source_id,operation_id,effect_key,accounting_version)
        VALUES (NEWID(),N'USD',N'income',5,SYSUTCDATETIME(),@category,N'BotPurchase',@purchase,N'bot-991',N'purchase',2),
               (NEWID(),N'USD',N'income',20,SYSUTCDATETIME(),@category,N'BotDeposit',@deposit,N'bot-992',N'deposit',2);`);
          for (const file of migrations.slice(2))
            await script(app, resolve(root, 'apps/api/sql', file));
          for (const file of migrations) await script(app, resolve(root, 'apps/api/sql', file));
          assert.equal(
            await count(
              app,
              `SELECT COUNT(*) AS count FROM dbo.transactions r JOIN dbo.transactions p ON r.reversal_of=p.id WHERE p.source_kind=N'BotPurchase'`,
            ),
            1,
          );
          assert.equal(
            await count(
              app,
              `SELECT COUNT(*) AS count FROM dbo.transactions r JOIN dbo.transactions p ON r.reversal_of=p.id WHERE p.source_kind=N'BotDeposit'`,
            ),
            0,
          );
          assert.equal(
            await count(
              app,
              `SELECT COUNT(*) AS count FROM dbo.transactions WHERE source_kind=N'BotDeposit' AND type=N'income' AND amount=20`,
            ),
            1,
          );
        },
      );

      const admin = new BotAdminSyncService(db);
      const catalog = new BotCatalogService(db, openBot, (remote, id, archived) =>
        admin.refreshPackage(remote, id, archived),
      );
      const cipher = createTestPinCipher();
      const botCipher = new BotPinCipher('local-disposable-test-bot-key');
      const stock = new BotStockService(db, openBot, botCipher, cipher, (remote) =>
        admin.sync(remote),
      );
      const wallets = new WalletService(db);
      const orders = new OrdersService(db, cipher, wallets, stock);
      const createPackage = (name: string) =>
        catalog.create({
          name,
          priceUsd: '8.0000',
          priceEgp: '435.0000',
          operationId: randomUUID(),
        });
      const main = await createPackage('Shared LocalDB package');
      const productId = (await app.one<{ productId: string }>(
        `SELECT product_id AS productId FROM dbo.bot_product_links WHERE bot_package_id=@id`,
        { id: main.packageId },
      ))!.productId;
      function draft(id = productId, saleCurrency: 'USD' | 'EGP' = 'USD'): OrderDraftV2 {
        return {
          operationId: randomUUID(),
          date: new Date().toISOString(),
          saleCurrency,
          fullyPaid: true,
          warningDays: 7,
          contactId: null,
          customerName: null,
          lines: [{ productId: id, source: 'Stock', quantity: 1, strategy: 'fifo' }],
        };
      }
      async function command(service: OrdersService, body = draft()) {
        const quote = await service.preview(body);
        return { ...body, expectedPricingToken: quote.pricingToken };
      }

      await t.test(
        'package create/update retries, stale versions, archive and re-enable use real SQL',
        async () => {
          const input = {
            name: 'Updated shared package',
            priceUsd: '9.0000',
            priceEgp: '490.0000',
            active: true,
            operationId: randomUUID(),
            expectedVersion: main.packageVersion,
          };
          const updated = await catalog.update(main.packageId, input);
          await catalog.update(main.packageId, input);
          assert.equal(
            await count(
              bot,
              `SELECT COUNT(*) AS count FROM dbo.gearup_admin_events WHERE event_kind=N'PackageUpdated'`,
            ),
            1,
          );
          await assert.rejects(
            catalog.update(main.packageId, { ...input, operationId: randomUUID() }),
            /changed|version/i,
          );
          await assert.rejects(
            catalog.update(main.packageId, { ...input, name: 'Conflicting replay' }),
            /different|conflict/i,
          );
          const archived = await catalog.update(main.packageId, {
            ...input,
            expectedVersion: updated.packageVersion,
            archived: true,
            operationId: randomUUID(),
          });
          assert.ok(
            (await app.one<{ archivedAt: Date | null }>(
              `SELECT archived_at AS archivedAt FROM dbo.products WHERE id=@id`,
              { id: productId },
            ))!.archivedAt,
          );
          await catalog.update(main.packageId, {
            ...input,
            expectedVersion: archived.packageVersion,
            active: true,
            operationId: randomUUID(),
          });
          assert.equal(
            (await app.one<{ archivedAt: Date | null }>(
              `SELECT archived_at AS archivedAt FROM dbo.products WHERE id=@id`,
              { id: productId },
            ))!.archivedAt,
            null,
          );
          const replay = {
            name: 'Create replay',
            priceUsd: '2',
            priceEgp: '110',
            operationId: randomUUID(),
          };
          const lifecycle = await catalog.create(replay);
          assert.equal(lifecycle.packageId, (await catalog.create(replay)).packageId);
          const archiveInput = {
            ...replay,
            expectedVersion: 1,
            archived: true,
            operationId: randomUUID(),
          };
          await catalog.update(lifecycle.packageId, archiveInput);
          await catalog.update(lifecycle.packageId, {
            ...replay,
            active: true,
            expectedVersion: 2,
            operationId: randomUUID(),
          });
          await catalog.update(lifecycle.packageId, {
            ...replay,
            active: false,
            expectedVersion: 3,
            operationId: randomUUID(),
          });
          await catalog.update(lifecycle.packageId, archiveInput);
          const mirror = await app.one<{ active: boolean; archivedAt: Date | null }>(
            `SELECT p.active,p.archived_at AS archivedAt FROM dbo.products p JOIN dbo.bot_product_links l ON l.product_id=p.id WHERE l.bot_package_id=@id`,
            { id: lifecycle.packageId },
          );
          assert.equal(mirror!.active, false);
          assert.equal(
            mirror!.archivedAt,
            null,
            'replaying an old archive cannot override a later enable then disable',
          );
        },
      );

      await t.test(
        'duplicate import, expense and activation are exactly once while customer sync is stopped',
        async () => {
          const input = {
            codes: ['PIN-LOCAL-1', 'PIN-LOCAL-2', 'PIN-LOCAL-1'],
            unitCostUsd: '3.0000',
            operationId: randomUUID(),
          };
          const first = await stock.import(main.packageId, input);
          assert.equal(first.valid, 2);
          assert.equal(first.duplicates, 1);
          assert.equal(first.pendingSync, false);
          await stock.import(main.packageId, input);
          await admin.sync(bot.asDatabase());
          await admin.sync(bot.asDatabase());
          assert.equal(
            await count(
              bot,
              `SELECT COUNT(*) AS count FROM dbo.gearup_pins WHERE import_status=N'active'`,
            ),
            2,
          );
          assert.equal(
            await count(app, `SELECT COUNT(*) AS count FROM dbo.bot_inventory_batches`),
            1,
          );
          assert.equal(
            await count(
              app,
              `SELECT COUNT(*) AS count FROM dbo.transactions WHERE source_kind=N'StockPurchase' AND amount=6`,
            ),
            1,
          );
          assert.equal(
            (await app.one<{ active: boolean }>(
              `SELECT active FROM dbo.bot_integration_state WHERE id=1`,
            ))!.active,
            false,
          );
        },
      );

      await t.test(
        'manual cancellation restores only its claims and snapshots can be resold',
        async () => {
          const body = await command(orders, draft(productId, 'EGP'));
          const result = await orders.create(body, actor);
          assert.equal(result.quote.totalSellPrice, '490.00');
          assert.equal((await orders.create(body, actor)).id, result.id);
          const owned = (await bot.one<{ id: number }>(
            `SELECT id FROM dbo.gearup_pins WHERE manual_claim_order_id=@id`,
            { id: result.id },
          ))!.id;
          await bot.exec(
            `INSERT INTO dbo.users(id) VALUES(1);
        INSERT INTO dbo.gearup_purchases(user_id,package_id,quantity,currency,unit_price,total_price,balance_usd_before,balance_usd_after,balance_egp_before,balance_egp_after)
        VALUES(1,@packageId,1,N'USD',9,9,20,11,0,0);
        UPDATE dbo.gearup_pins SET status=N'sold',purchase_id=SCOPE_IDENTITY(),sold_at=SYSUTCDATETIME() WHERE package_id=@packageId AND status=N'available';`,
            { packageId: main.packageId },
          );
          await orders.cancel(result.id, actor, randomUUID());
          assert.equal(
            await count(
              bot,
              `SELECT COUNT(*) AS count FROM dbo.gearup_pins WHERE status=N'available'`,
            ),
            1,
          );
          assert.equal(
            await count(
              bot,
              `SELECT COUNT(*) AS count FROM dbo.gearup_pins WHERE status=N'sold' AND purchase_id IS NOT NULL`,
            ),
            1,
          );
          assert.equal(
            await count(
              app,
              `SELECT COUNT(*) AS count FROM dbo.pins WHERE status IN (N'InStock',N'Returned')`,
            ),
            0,
          );
          const resale = await orders.create(await command(orders), actor);
          assert.notEqual(resale.id, result.id);
          assert.equal(
            (await bot.one<{ id: number }>(
              `SELECT id FROM dbo.gearup_pins WHERE manual_claim_order_id=@id`,
              { id: resale.id },
            ))!.id,
            owned,
          );
          assert.equal(await count(app, `SELECT COUNT(*) AS count FROM dbo.bot_pin_snapshots`), 1);
          await orders.cancel(resale.id, actor, randomUUID());
        },
      );

      await t.test(
        'failed local save is recovered and a repeated restore cannot undo a later customer sale',
        async () => {
          let offline = false;
          const failingCipher = createTestPinCipher();
          failingCipher.encrypt = () => {
            offline = true;
            throw new Error('Injected local encryption failure after remote claim');
          };
          // A fresh package/card ensures snapshot encryption is attempted.
          const pkg = await createPackage('Recovery');
          await stock.import(pkg.packageId, {
            codes: ['PIN-RECOVERY'],
            unitCostUsd: '2',
            operationId: randomUUID(),
          });
          const id = (await app.one<{ productId: string }>(
            `SELECT product_id AS productId FROM dbo.bot_product_links WHERE bot_package_id=@id`,
            { id: pkg.packageId },
          ))!.productId;
          const reconnect = async (): Promise<Database> => {
            if (offline) throw new Error('Injected bot outage during compensation');
            return openBot();
          };
          const recovering = new BotStockService(
            db,
            reconnect,
            botCipher,
            failingCipher,
            (remote) => admin.sync(remote),
          );
          const failedOrders = new OrdersService(db, failingCipher, wallets, recovering);
          const body = await command(failedOrders, draft(id));
          await assert.rejects(failedOrders.create(body, actor), /Injected/);
          assert.equal(
            await count(
              bot,
              `SELECT COUNT(*) AS count FROM dbo.gearup_pins WHERE package_id=${pkg.packageId} AND status=N'sold'`,
            ),
            1,
          );
          offline = false;
          const intentId = `mt:create:${body.operationId}`;
          await recovering.recover(intentId);
          assert.equal(
            (await app.one<{ state: string }>(
              `SELECT state FROM dbo.bot_stock_operations WHERE operation_id=@id`,
              { id: intentId },
            ))!.state,
            'Released',
          );
          await bot.exec(
            `UPDATE dbo.gearup_pins SET status=N'sold',purchase_id=(SELECT TOP(1) id FROM dbo.gearup_purchases),sold_at=SYSUTCDATETIME() WHERE package_id=@id`,
            { id: pkg.packageId },
          );
          // Force a repeated pending recovery, simulating a lost local acknowledgement.
          await app.exec(
            `UPDATE dbo.bot_stock_operations SET state=N'Pending' WHERE operation_id=@id`,
            { id: intentId },
          );
          await recovering.recover(intentId);
          assert.equal(
            await count(
              bot,
              `SELECT COUNT(*) AS count FROM dbo.gearup_pins WHERE package_id=${pkg.packageId} AND status=N'sold' AND purchase_id IS NOT NULL`,
            ),
            1,
          );
        },
      );

      await t.test(
        'concurrent customer/manual claims cannot sell the same card twice',
        async () => {
          const pkg = await createPackage('Race');
          await stock.import(pkg.packageId, {
            codes: ['PIN-RACE'],
            unitCostUsd: '2',
            operationId: randomUUID(),
          });
          const id = (await app.one<{ productId: string }>(
            `SELECT product_id AS productId FROM dbo.bot_product_links WHERE bot_package_id=@id`,
            { id: pkg.packageId },
          ))!.productId;
          const body = await command(orders, draft(id));
          // Bot checkout's guarded claim, executed on an independent real SQL connection.
          const customer = () =>
            bot.transaction(async (tx) => {
              const pin = await tx.one<{ id: number }>(
                `SELECT TOP(1) id FROM dbo.gearup_pins WITH (UPDLOCK,READPAST) WHERE package_id=@id AND status=N'available' AND import_status=N'active' ORDER BY id`,
                { id: pkg.packageId },
              );
              if (!pin) throw new Error('Customer lost shared stock race');
              const changed = await tx.exec(
                `UPDATE dbo.gearup_pins SET status=N'sold',sold_at=SYSUTCDATETIME(),purchase_id=(SELECT TOP(1) id FROM dbo.gearup_purchases) WHERE id=@id AND status=N'available' AND import_status=N'active'`,
                { id: pin.id },
              );
              assert.equal(changed, 1);
            });
          const results = await Promise.allSettled([orders.create(body, actor), customer()]);
          assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
          assert.equal(
            await count(
              bot,
              `SELECT COUNT(*) AS count FROM dbo.gearup_pins WHERE package_id=${pkg.packageId} AND status=N'sold'`,
            ),
            1,
          );
        },
      );

      await t.test(
        'real customer outbox drains a closed enabled interval and excludes activity after stop',
        async () => {
          await bot.exec(
            `INSERT INTO dbo.integration_contract(component,version,ready) VALUES(N'MoneyTrackerGearUp',1,1)`,
          );
          const sync = new BotSyncService(db, openBot);
          await sync.start(actor);
          await bot.exec(
            `INSERT INTO dbo.deposits(user_id,method,amount,status) VALUES(1,N'test',12,N'confirmed');
        INSERT INTO dbo.integration_events(event_kind,source_id,currency,amount,package_id,quantity,completed_at)
        VALUES(N'DepositCredited',N'1',N'USD',12,NULL,NULL,SYSUTCDATETIME()),
        (N'GearUpPurchased',N'1',N'USD',4,@id,1,SYSUTCDATETIME())`,
            { id: main.packageId },
          );
          await sync.stop(actor);
          await bot.exec(`INSERT INTO dbo.deposits(user_id,method,amount,status) VALUES(1,N'test',99,N'confirmed');
        INSERT INTO dbo.integration_events(event_kind,source_id,currency,amount,completed_at)
        VALUES(N'DepositCredited',N'2',N'USD',99,SYSUTCDATETIME())`);
          await sync.reconcile();
          await sync.reconcile();
          assert.equal(
            await count(app, `SELECT COUNT(*) AS count FROM dbo.bot_events WHERE external_id=N'1'`),
            2,
          );
          assert.equal(
            await count(app, `SELECT COUNT(*) AS count FROM dbo.bot_events WHERE external_id=N'2'`),
            0,
          );
          assert.equal(
            await count(
              app,
              `SELECT COUNT(*) AS count FROM dbo.transactions WHERE source_kind=N'BotDeposit' AND amount=12`,
            ),
            1,
          );
          assert.equal(
            await count(
              app,
              `SELECT COUNT(*) AS count FROM dbo.transactions WHERE source_kind=N'BotPurchase'`,
            ),
            1,
          ); // Only the legacy fixture.
        },
      );
    });
  },
);
