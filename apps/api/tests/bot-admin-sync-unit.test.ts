import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Database, Sql, SqlValue } from '../src/db/database.js';
import { BotAdminSyncService } from '../src/modules/bot/bot-admin-sync.service.js';

test('an older mirror snapshot cannot overwrite a newer bot package version', async () => {
  const writes: string[] = [];
  const tx: Sql = {
    one: async () => ({ productId: 'product', botPackageVersion: 3 }) as never,
    query: async () => [],
    exec: async (statement) => {
      writes.push(statement);
      return 1;
    },
  };
  const local = {
    ...tx,
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as Database;
  const bot = {
    one: async () => ({
      id: 7,
      name: 'Stale',
      priceUsd: '4',
      priceEgp: '200',
      active: 1,
      packageVersion: 2,
    }),
  } as unknown as Database;
  await new BotAdminSyncService(local).refreshPackage(bot, 7);
  assert.equal(writes.length, 0);
});

test('bot-admin import posts one USD expense and activates codes even with customer import off', async () => {
  const productId = '00000000-0000-4000-8000-000000000010';
  let cursor = 0;
  let batch: { operationId: string; acceptedCount: number; activatedAt: Date | null } | null = null;
  let activePins = 0;
  const writes: { sql: string; params: Record<string, SqlValue> }[] = [];
  const event = {
    id: 1,
    operationId: 'bot-admin:import:1',
    eventKind: 'PinImportAccepted',
    sourceId: 'bot-admin:import:1',
    packageId: 7,
    packageName: null,
    priceUsd: null,
    priceEgp: null,
    acceptedPinIdsJson: '[21,22]',
    acceptedQuantity: 2,
    acquisitionCostUsd: '3.0000',
    acceptedTotalUsd: '6.0000',
    createdAt: new Date('2026-10-26T13:00:00Z'),
  };
  const local: Sql = {
    async one(statement) {
      if (statement.includes('OBJECT_ID')) return { needsBootstrap: 0 } as never;
      if (statement.includes('bot_admin_sync_state'))
        return { cursorId: cursor, bootstrapped: true } as never;
      if (statement.includes('bot_product_links')) return { productId } as never;
      if (statement.includes('categories')) return { id: 'category' } as never;
      return null;
    },
    async query(statement) {
      if (statement.includes('bot_inventory_batches') && batch && !batch.activatedAt)
        return [{ ...batch, acceptedCount: batch.acceptedCount }] as never;
      return [] as never;
    },
    async exec(statement, params = {}) {
      writes.push({ sql: statement, params });
      if (statement.includes('INSERT INTO dbo.bot_inventory_batches')) {
        batch = {
          operationId: String(params.operationId),
          acceptedCount: Number(params.acceptedCount),
          activatedAt: null,
        };
      }
      if (statement.includes('SET cursor_id')) cursor = Number(params.cursorId);
      if (statement.includes('SET activated_at') && batch) batch.activatedAt = new Date();
      return 1;
    },
  };
  const db = {
    ...local,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(local),
  } as Database;
  const bot = {
    async query(statement: string, params: Record<string, SqlValue>) {
      if (statement.includes('gearup_admin_events'))
        return event.id > Number(params.cursorId) ? [event] : [];
      return [];
    },
    async one(statement: string) {
      if (statement.includes('sp_getapplock')) return { result: 0 };
      if (statement.includes('gearup_packages'))
        return { id: 7, name: 'Game card', priceUsd: '8.0000', priceEgp: '400.0000', active: 1 };
      if (statement.includes('gearup_operation_results'))
        return {
          operationKind: 'pin_import',
          resultJson: JSON.stringify({
            importBatchId: event.operationId,
            added: 2,
            acceptedPinIds: [21, 22],
          }),
        };
      if (statement.includes('gearup_pins'))
        return { count: 2, activeCount: activePins, minCost: '3.0000', maxCost: '3.0000' };
      return null;
    },
    async exec(statement: string) {
      if (statement.includes("SET import_status = 'active'")) activePins = 2;
      return 1;
    },
    async transaction<T>(run: (tx: Sql) => Promise<T>) {
      return run(this as unknown as Sql);
    },
  } as Database;
  const service = new BotAdminSyncService(db);

  await service.sync(bot);
  await service.sync(bot);

  assert.equal(cursor, 1);
  assert.equal(writes.filter((row) => row.sql.includes('INSERT INTO dbo.transactions')).length, 1);
  assert.equal(
    writes.find((row) => row.sql.includes('INSERT INTO dbo.transactions'))?.params.amount,
    '6.0000',
  );
  assert.equal(activePins, 2);
  assert.ok(batch?.activatedAt);
});

test('a batch stuck in activation does not block new PIN import expenses', async () => {
  const productId = '00000000-0000-4000-8000-000000000010';
  let cursor = 0;
  const batches: { operationId: string; acceptedCount: number; activatedAt: Date | null }[] = [
    { operationId: 'stuck-op', acceptedCount: 3, activatedAt: null },
  ];
  const writes: { sql: string; params: Record<string, SqlValue> }[] = [];
  const event = {
    id: 5,
    operationId: 'bot-admin:import:5',
    eventKind: 'PinImportAccepted',
    sourceId: 'bot-admin:import:5',
    packageId: 7,
    packageName: null,
    priceUsd: null,
    priceEgp: null,
    acceptedPinIdsJson: '[31,32]',
    acceptedQuantity: 2,
    acquisitionCostUsd: '3.0000',
    acceptedTotalUsd: '6.0000',
    createdAt: new Date('2026-10-26T13:00:00Z'),
  };
  const local: Sql = {
    async one(statement) {
      if (statement.includes('OBJECT_ID')) return { needsBootstrap: 0 } as never;
      if (statement.includes('bot_admin_sync_state'))
        return { cursorId: cursor, bootstrapped: true } as never;
      if (statement.includes('bot_product_links')) return { productId } as never;
      if (statement.includes('categories')) return { id: 'category' } as never;
      return null;
    },
    async query(statement) {
      if (statement.includes('bot_inventory_batches'))
        return batches.filter((batch) => !batch.activatedAt) as never;
      return [] as never;
    },
    async exec(statement, params = {}) {
      writes.push({ sql: statement, params });
      if (statement.includes('INSERT INTO dbo.bot_inventory_batches')) {
        batches.push({
          operationId: String(params.operationId),
          acceptedCount: Number(params.acceptedCount),
          activatedAt: null,
        });
      }
      if (statement.includes('SET cursor_id')) cursor = Number(params.cursorId);
      if (statement.includes('SET activated_at')) {
        const batch = batches.find((row) => row.operationId === params.operationId);
        if (batch) batch.activatedAt = new Date();
      }
      return 1;
    },
  };
  const db = {
    ...local,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(local),
  } as Database;
  const bot = {
    async query(statement: string, params: Record<string, SqlValue>) {
      if (statement.includes('gearup_admin_events'))
        return event.id > Number(params.cursorId) ? [event] : [];
      return [];
    },
    async one(statement: string, params: Record<string, SqlValue> = {}) {
      if (statement.includes('sp_getapplock')) return { result: 0 };
      if (statement.includes('gearup_packages'))
        return { id: 7, name: 'Game card', priceUsd: '8.0000', priceEgp: '400.0000', active: 1 };
      if (statement.includes('gearup_operation_results')) {
        if (params.operationId === 'stuck-op')
          return {
            operationKind: 'pin_import',
            resultJson: JSON.stringify({
              importBatchId: 'stuck-op',
              added: 3,
              acceptedPinIds: [1, 2, 3],
              pendingExpense: true,
            }),
          };
        return {
          operationKind: 'pin_import',
          resultJson: JSON.stringify({
            importBatchId: event.operationId,
            added: 2,
            acceptedPinIds: [31, 32],
            pendingExpense: true,
          }),
        };
      }
      if (statement.includes('gearup_pins')) {
        // The stuck batch lost a pin on the bot side, so its counts can
        // never reconcile; the new batch reconciles exactly.
        if (params.importBatchId === 'stuck-op') return { count: 2, activeCount: 2 };
        return { count: 2, activeCount: 2 };
      }
      return null;
    },
    async exec() {
      return 1;
    },
    async transaction<T>(run: (tx: Sql) => Promise<T>) {
      return run(this as unknown as Sql);
    },
  } as unknown as Database;
  const service = new BotAdminSyncService(db);

  // The stuck batch's error still surfaces (it is recorded as last_error by
  // the caller), but only after the new import has been processed.
  await assert.rejects(service.sync(bot));
  assert.equal(cursor, 5);
  assert.equal(writes.filter((row) => row.sql.includes('INSERT INTO dbo.transactions')).length, 1);
  assert.equal(
    writes.find((row) => row.sql.includes('INSERT INTO dbo.transactions'))?.params.amount,
    '6.0000',
  );
  assert.ok(batches.find((row) => row.operationId === event.operationId)?.activatedAt);
  assert.equal(batches.find((row) => row.operationId === 'stuck-op')?.activatedAt, null);
});
