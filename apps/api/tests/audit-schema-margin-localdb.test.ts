import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import type { Sql } from '../src/db/database';
import type { OrderDraftV2 } from '../src/shared/commerce';
import { OrdersService } from '../src/modules/orders/orders.service';
import { ReportsService } from '../src/modules/reports/reports.service';
import { WalletService } from '../src/modules/wallets/wallet.service';
import { cleanDatabase } from './helpers/database';
import { seedCommerceFixture } from './helpers/fixtures';
import { withDisposableLocalDb } from './helpers/localdb';

async function script(db: Sql, file: string) {
  for (const batch of (await readFile(file, 'utf8')).replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im))
    if (batch.trim()) await db.exec(batch);
}

const investmentTables = "(N'investments',N'investment_events',N'investment_egp_reservations')";
async function investmentMetadata(db: Sql) {
  const queries = {
    columns: `SELECT t.name AS tableName,c.name AS columnName,ty.name AS typeName,c.max_length AS maxLength,
      c.precision,c.scale,c.is_nullable AS nullable,c.is_identity AS identityColumn,c.is_computed AS computedColumn,
      d.definition AS defaultDefinition FROM sys.tables t JOIN sys.columns c ON c.object_id=t.object_id
      JOIN sys.types ty ON ty.user_type_id=c.user_type_id
      LEFT JOIN sys.default_constraints d ON d.object_id=c.default_object_id
      WHERE SCHEMA_NAME(t.schema_id)=N'dbo' AND t.name IN ${investmentTables} ORDER BY t.name,c.column_id`,
    checks: `SELECT t.name AS tableName,CASE WHEN ch.is_system_named=0 THEN ch.name ELSE NULL END AS constraintName,
      ch.definition,ch.is_disabled AS disabled,ch.is_not_trusted AS notTrusted
      FROM sys.tables t JOIN sys.check_constraints ch ON ch.parent_object_id=t.object_id
      WHERE SCHEMA_NAME(t.schema_id)=N'dbo' AND t.name IN ${investmentTables} ORDER BY t.name,ch.name`,
    indexes: `SELECT t.name AS tableName,i.name AS indexName,i.type_desc AS indexType,i.is_unique AS uniqueIndex,
      i.is_primary_key AS primaryKey,i.is_unique_constraint AS uniqueConstraint,i.filter_definition AS filterDefinition,
      c.name AS columnName,ic.key_ordinal AS keyOrdinal,ic.is_descending_key AS descendingKey,
      ic.is_included_column AS includedColumn FROM sys.tables t JOIN sys.indexes i ON i.object_id=t.object_id
      JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
      JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
      WHERE SCHEMA_NAME(t.schema_id)=N'dbo' AND t.name IN ${investmentTables} AND i.index_id>0
      ORDER BY t.name,i.name,ic.index_column_id`,
    foreignKeys: `SELECT t.name AS tableName,CASE WHEN fk.is_system_named=0 THEN fk.name ELSE NULL END AS constraintName,
      c.name AS columnName,rt.name AS referencedTable,rc.name AS referencedColumn,
      fk.delete_referential_action_desc AS deleteAction,fk.update_referential_action_desc AS updateAction,
      fk.is_disabled AS disabled,fk.is_not_trusted AS notTrusted,fkc.constraint_column_id AS columnOrdinal
      FROM sys.tables t JOIN sys.foreign_keys fk ON fk.parent_object_id=t.object_id
      JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id=fk.object_id
      JOIN sys.columns c ON c.object_id=t.object_id AND c.column_id=fkc.parent_column_id
      JOIN sys.tables rt ON rt.object_id=fkc.referenced_object_id
      JOIN sys.columns rc ON rc.object_id=rt.object_id AND rc.column_id=fkc.referenced_column_id
      WHERE SCHEMA_NAME(t.schema_id)=N'dbo' AND t.name IN ${investmentTables}
      ORDER BY t.name,fk.name,fkc.constraint_column_id`,
  };
  const result: Record<string, Record<string, unknown>[]> = {};
  for (const [name, sql] of Object.entries(queries)) {
    result[name] = (await db.query<Record<string, unknown>>(sql)).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          typeof value === 'string'
            ? value.replace(/\s+/g, '').replaceAll('[', '').replaceAll(']', '').toLowerCase()
            : value,
        ]),
      ),
    );
    assert.ok(result[name].length > 0, `${name} metadata exists`);
  }
  return result;
}

const entryModeTables =
  "(N'entry_mode_status',N'entry_mode_balances',N'entry_mode_egp_lots',N'entry_mode_stock',N'entry_mode_debts',N'entry_mode_bills',N'entry_mode_investments',N'entry_mode_audit_snapshots')";
async function entryModeMetadata(db: Sql) {
  const queries = {
    columns: `SELECT t.name AS tableName,c.name AS columnName,ty.name AS typeName,c.max_length AS maxLength,
      c.precision,c.scale,c.is_nullable AS nullable,c.is_identity AS identityColumn,c.is_computed AS computedColumn,
      d.definition AS defaultDefinition FROM sys.tables t JOIN sys.columns c ON c.object_id=t.object_id
      JOIN sys.types ty ON ty.user_type_id=c.user_type_id
      LEFT JOIN sys.default_constraints d ON d.object_id=c.default_object_id
      WHERE SCHEMA_NAME(t.schema_id)=N'dbo' AND t.name IN ${entryModeTables} ORDER BY t.name,c.column_id`,
    checks: `SELECT t.name AS tableName,CASE WHEN ch.is_system_named=0 THEN ch.name ELSE NULL END AS constraintName,
      ch.definition,ch.is_disabled AS disabled,ch.is_not_trusted AS notTrusted
      FROM sys.tables t JOIN sys.check_constraints ch ON ch.parent_object_id=t.object_id
      WHERE SCHEMA_NAME(t.schema_id)=N'dbo' AND t.name IN ${entryModeTables} ORDER BY t.name,ch.name`,
    indexes: `SELECT t.name AS tableName,i.name AS indexName,i.type_desc AS indexType,i.is_unique AS uniqueIndex,
      i.is_primary_key AS primaryKey,i.is_unique_constraint AS uniqueConstraint,i.filter_definition AS filterDefinition,
      c.name AS columnName,ic.key_ordinal AS keyOrdinal,ic.is_descending_key AS descendingKey,
      ic.is_included_column AS includedColumn FROM sys.tables t JOIN sys.indexes i ON i.object_id=t.object_id
      JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
      JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
      WHERE SCHEMA_NAME(t.schema_id)=N'dbo' AND t.name IN ${entryModeTables} AND i.index_id>0
      ORDER BY t.name,i.name,ic.index_column_id`,
    foreignKeys: `SELECT t.name AS tableName,CASE WHEN fk.is_system_named=0 THEN fk.name ELSE NULL END AS constraintName,
      c.name AS columnName,rt.name AS referencedTable,rc.name AS referencedColumn,
      fk.delete_referential_action_desc AS deleteAction,fk.update_referential_action_desc AS updateAction,
      fk.is_disabled AS disabled,fk.is_not_trusted AS notTrusted,fkc.constraint_column_id AS columnOrdinal
      FROM sys.tables t JOIN sys.foreign_keys fk ON fk.parent_object_id=t.object_id
      JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id=fk.object_id
      JOIN sys.columns c ON c.object_id=t.object_id AND c.column_id=fkc.parent_column_id
      JOIN sys.tables rt ON rt.object_id=fkc.referenced_object_id
      JOIN sys.columns rc ON rc.object_id=rt.object_id AND rc.column_id=fkc.referenced_column_id
      WHERE SCHEMA_NAME(t.schema_id)=N'dbo' AND t.name IN ${entryModeTables}
      ORDER BY t.name,fk.name,fkc.constraint_column_id`,
  };
  const result: Record<string, Record<string, unknown>[]> = {};
  for (const [name, sql] of Object.entries(queries)) {
    result[name] = (await db.query<Record<string, unknown>>(sql)).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          typeof value === 'string'
            ? value.replace(/\s+/g, '').replaceAll('[', '').replaceAll(']', '').toLowerCase()
            : value,
        ]),
      ),
    );
    assert.ok(result[name].length > 0, `${name} entry-mode metadata exists`);
  }
  return result;
}

test(
  'audit verification: fresh schema parity and actual-invoice margins on disposable SQL',
  {
    skip: process.env.RUN_LOCALDB_BOT_TESTS !== '1',
    timeout: 240000,
  },
  async (t) => {
    await withDisposableLocalDb(async (app, upgraded) => {
      const schema = resolve(__dirname, '../../../docs/DATABASE_SCHEMA.sql');
      await script(app, schema);
      await script(app, schema);
      await script(upgraded, schema);
      await upgraded.exec(
        'DROP TABLE dbo.investment_egp_reservations; DROP TABLE dbo.investment_events; DROP TABLE dbo.investment_price_history; DROP TABLE dbo.investment_rate_history; DROP TABLE dbo.investments; DROP TABLE dbo.investment_gold_prices;',
      );
      await script(upgraded, resolve(__dirname, '../sql/20261101-investment-types.sql'));
      await upgraded.exec(`
        DROP TABLE dbo.entry_mode_audit_snapshots;
        DROP TABLE dbo.entry_mode_investments;
        DROP TABLE dbo.entry_mode_bills;
        DROP TABLE dbo.entry_mode_debts;
        DROP TABLE dbo.entry_mode_stock;
        DROP TABLE dbo.entry_mode_egp_lots;
        DROP TABLE dbo.entry_mode_balances;
        DROP TABLE dbo.entry_mode_status;
        ALTER TABLE dbo.bot_integration_state DROP CONSTRAINT DF_bot_integration_state_opening_usd;
        ALTER TABLE dbo.bot_integration_state DROP COLUMN opening_usd_deposit;
        ALTER TABLE dbo.bot_integration_state DROP CONSTRAINT DF_bot_integration_state_opening_egp;
        ALTER TABLE dbo.bot_integration_state DROP COLUMN opening_egp_deposit;
      `);
      await script(upgraded, resolve(__dirname, '../sql/20261102-entry-mode.sql'));
      await script(upgraded, resolve(__dirname, '../sql/20261102-entry-mode.sql'));
      await t.test(
        'fresh investment columns, checks, defaults, indexes and foreign keys match the upgrade',
        async () => {
          assert.deepEqual(await investmentMetadata(app), await investmentMetadata(upgraded));
          for (const db of [app, upgraded]) {
            assert.equal(
              (
                await db.one<{ found: number }>(
                  "SELECT CASE WHEN OBJECT_ID(N'dbo.investment_cash_state',N'U') IS NULL THEN 0 ELSE 1 END AS found",
                )
              )?.found,
              0,
            );
            const insert = `INSERT INTO investments(id,name,kind,currency,principal,balance,cost_basis_egp,start_at)
          VALUES(@id,N'Parity account',N'direct_stocks',@currency,10,10,10,SYSUTCDATETIME())`;
            await assert.rejects(
              db.exec(insert, { id: randomUUID(), currency: 'USD' }),
              /CK_investments_currency/,
            );
            const id = randomUUID();
            await db.exec(insert, { id, currency: 'EGP' });
            const actual = await db.one<{ status: string; version: number; pending: string }>(
              'SELECT status,version,CONVERT(varchar(40),pending_profit) AS pending FROM investments WHERE id=@id',
              { id },
            );
            assert.deepEqual(actual, { status: 'Active', version: 1, pending: '0.0000' });
          }
          assert.equal(
            (
              await app.one<{ size: number }>(
                "SELECT COL_LENGTH(N'dbo.bot_events',N'activity_details_json') AS size",
              )
            )?.size,
            4000,
          );
          assert.equal(
            (
              await app.one<{ name: string }>(
                "SELECT name_en AS name FROM subcategories WHERE id='70AA0000-0000-4000-8000-000000000002'",
              )
            )?.name,
            'GearUp Codes',
          );
        },
      );
      await t.test(
        'fresh entry-mode schema matches the upgrade migration, seeds singletons, and enforces constraints',
        async () => {
          // (a) fresh replay creates the 8 entry_mode_* tables
          const expectedTables = [
            'entry_mode_status',
            'entry_mode_balances',
            'entry_mode_egp_lots',
            'entry_mode_stock',
            'entry_mode_debts',
            'entry_mode_bills',
            'entry_mode_investments',
            'entry_mode_audit_snapshots',
          ];
          for (const table of expectedTables) {
            const row = await app.one<{ found: number }>(
              `SELECT CASE WHEN OBJECT_ID(N'dbo.${table}', N'U') IS NOT NULL THEN 1 ELSE 0 END AS found`,
            );
            assert.equal(row?.found, 1, `Table dbo.${table} exists on fresh schema replay`);
          }

          // (b) the upgrade file produces identical column metadata to the fresh schema
          assert.deepEqual(await entryModeMetadata(app), await entryModeMetadata(upgraded));
          for (const db of [app, upgraded]) {
            const botCols = await db.query<{ col: string }>(
              `SELECT name AS col FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.bot_integration_state') AND name IN (N'opening_usd_deposit', N'opening_egp_deposit') ORDER BY name`,
            );
            assert.equal(botCols.length, 2);
            const statusRow = await db.one<{ singletonKey: string }>(
              `SELECT singleton_key FROM dbo.entry_mode_status WHERE singleton_key = N'singleton'`,
            );
            assert.equal(statusRow?.singletonKey, 'singleton');
            const balancesRow = await db.one<{ singletonKey: string }>(
              `SELECT singleton_key FROM dbo.entry_mode_balances WHERE singleton_key = N'singleton'`,
            );
            assert.equal(balancesRow?.singletonKey, 'singleton');
          }

          // (c) direct inserts violating the CHECK constraints are rejected
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_status (singleton_key) VALUES (N'not_singleton')`),
            /CK_entry_mode_status_singleton/,
          );
          await assert.rejects(
            app.exec(
              `INSERT INTO dbo.entry_mode_balances (singleton_key) VALUES (N'not_singleton')`,
            ),
            /CK_entry_mode_balances_singleton/,
          );
          await assert.rejects(
            app.exec(
              `UPDATE dbo.entry_mode_balances SET usd_cash = -1 WHERE singleton_key = N'singleton'`,
            ),
            /CK_entry_mode_balances_usd/,
          );
          await assert.rejects(
            app.exec(
              `UPDATE dbo.entry_mode_balances SET egp_per_usd = 0 WHERE singleton_key = N'singleton'`,
            ),
            /CK_entry_mode_balances_rate/,
          );
          await assert.rejects(
            app.exec(
              `UPDATE dbo.entry_mode_balances SET huawei_units = 10, huawei_usd_per_unit = 0 WHERE singleton_key = N'singleton'`,
            ),
            /CK_entry_mode_balances_huawei/,
          );
          await assert.rejects(
            app.exec(
              `UPDATE dbo.entry_mode_balances SET cny_units = 10, cny_usd_per_unit = -0.5 WHERE singleton_key = N'singleton'`,
            ),
            /CK_entry_mode_balances_cny/,
          );
          await assert.rejects(
            app.exec(
              `UPDATE dbo.entry_mode_balances SET bot_unspent_usd = -10 WHERE singleton_key = N'singleton'`,
            ),
            /CK_entry_mode_balances_bot/,
          );
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_egp_lots (amount) VALUES (0)`),
            /CK_entry_mode_egp_lots_amount/,
          );
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_egp_lots (amount, rate_snapshot) VALUES (100, 0)`),
            /CK_entry_mode_egp_lots_rate/,
          );
          const prod = await app.one<{ id: string }>(`SELECT TOP 1 id FROM dbo.products`);
          if (prod) {
            await assert.rejects(
              app.exec(
                `INSERT INTO dbo.entry_mode_stock (product_id, code_cipher, code_iv, code_hash, cost_price, masked_code, batch_operation_id)
                VALUES (@pid, N'cipher', N'iv', N'hash', -5, N'****', N'batch1')`,
                { pid: prod.id },
              ),
              /CK_entry_mode_stock_cost/,
            );
          }
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_debts (direction, person_name, principal, paid_amount, currency)
              VALUES (N'InvalidDir', N'John', 100, 0, N'USD')`),
            /CK_entry_mode_debts_direction/,
          );
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_debts (direction, person_name, principal, paid_amount, currency)
              VALUES (N'Lent', N'John', 100, 0, N'EUR')`),
            /CK_entry_mode_debts_currency/,
          );
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_debts (direction, person_name, principal, paid_amount, currency)
              VALUES (N'Lent', N'John', 0, 0, N'USD')`),
            /CK_entry_mode_debts_amounts/,
          );
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_debts (direction, person_name, principal, paid_amount, currency)
              VALUES (N'Lent', N'John', 100, 150, N'USD')`),
            /CK_entry_mode_debts_amounts/,
          );
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_bills (name, amount, frequency, interval, anchor_date, next_due_date)
              VALUES (N'Internet', 50, N'biweekly', 1, SYSUTCDATETIME(), SYSUTCDATETIME())`),
            /CK_entry_mode_bills_frequency/,
          );
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_bills (name, amount, frequency, interval, anchor_date, next_due_date)
              VALUES (N'Internet', 50, N'monthly', 0, SYSUTCDATETIME(), SYSUTCDATETIME())`),
            /CK_entry_mode_bills_interval/,
          );
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_bills (name, amount, frequency, interval, anchor_date, next_due_date)
              VALUES (N'Internet', 0, N'monthly', 1, SYSUTCDATETIME(), SYSUTCDATETIME())`),
            /CK_entry_mode_bills_amount/,
          );
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_investments (name, kind, amount_egp, start_date)
              VALUES (N'Fund 1', N'crypto', 1000, SYSUTCDATETIME())`),
            /CK_entry_mode_investments_kind/,
          );
          await assert.rejects(
            app.exec(`INSERT INTO dbo.entry_mode_investments (name, kind, amount_egp, start_date)
              VALUES (N'Fund 1', N'clouds', 0, SYSUTCDATETIME())`),
            /CK_entry_mode_investments_amount/,
          );
        },
      );
      await t.test(
        'USD margins use rounded invoices across quote, list, detail and reports; EGP retains saved USD value',
        async () => {
          const db = app.asDatabase();
          await cleanDatabase(db);
          const f = await seedCommerceFixture(db);
          const actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };
          const wallets = new WalletService(db);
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
          await wallets.setSellingRate(
            { operationId: randomUUID(), expectedVersion: 1, egpPerUsd: '50' },
            actor,
          );
          const orders = new OrdersService(db, f.pinCipher, wallets);
          const reports = new ReportsService(db);
          const from = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
          const to = new Date(from.getTime() + 86400000);
          const cases = [
            {
              currency: 'USD',
              sell: '5.5555',
              qty: 1,
              partial: false,
              invoice: '5.56',
              margin: '1.5600',
              cumulative: '1.5600',
              revenue: '5.5600',
            },
            {
              currency: 'USD',
              sell: '5.5555',
              qty: 1,
              partial: true,
              invoice: '5.56',
              margin: '1.5600',
              cumulative: '3.1200',
              revenue: '11.1200',
            },
            {
              currency: 'USD',
              sell: '3.3333',
              qty: 1,
              partial: false,
              invoice: '3.33',
              margin: '-0.6700',
              cumulative: '2.4500',
              revenue: '14.4500',
            },
            {
              currency: 'USD',
              sell: '5.5555',
              qty: 3,
              partial: false,
              invoice: '16.67',
              margin: '4.6700',
              cumulative: '7.1200',
              revenue: '31.1200',
            },
            {
              currency: 'EGP',
              sell: '5.5555',
              qty: 1,
              partial: false,
              invoice: '277.78',
              margin: '1.5555',
              cumulative: '8.6755',
              revenue: '36.6755',
            },
          ] as const;
          for (const c of cases) {
            const draft: OrderDraftV2 = {
              operationId: randomUUID(),
              date: new Date().toISOString(),
              saleCurrency: c.currency,
              fullyPaid: !c.partial,
              ...(c.partial ? { paidAmount: '2' } : {}),
              contactId: f.customerId,
              customerName: 'Margin customer',
              warningDays: 3,
              lines: [
                {
                  source: 'External',
                  productId: f.cardProductId,
                  quantity: c.qty,
                  nativeUnitCost: '4',
                  sellUnitUsd: c.sell,
                },
              ],
            };
            const quote = await orders.preview(draft);
            assert.equal(quote.totalSellPrice, c.invoice);
            assert.equal(quote.estimatedMarginUsd, c.margin);
            const created = await orders.create(
              { ...draft, expectedPricingToken: quote.pricingToken },
              actor,
            );
            const detail = await orders.detail(created.id, { page: 1, pageSize: 10 });
            assert.equal(detail.profit, c.partial ? '-2.0000' : c.margin);
            assert.equal(detail.estimatedMarginUsd, c.margin);
            const listed = (await orders.list()).find(
              (row) => row.id.toLowerCase() === created.id.toLowerCase(),
            );
            assert.ok(listed);
            assert.equal(listed.tradingProfitUsd, c.partial ? '-2.0000' : c.margin);
            assert.equal(listed.lineSummaries[0]?.profitUsd, c.partial ? '-2.0000' : c.margin);
            const report = await reports.full(from, to);
            assert.equal(report.estimatedMarginUsd, c.cumulative);
            const product = report.trading.find(
              (row) => row.id.toLowerCase() === f.cardProductId.toLowerCase(),
            );
            assert.ok(product);
            assert.equal(product.revenue, c.revenue);
          }
        },
      );
    });
  },
);
