import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Database, Sql, SqlValue } from '../src/db/database.js';
import { BotCatalogService } from '../src/modules/bot/bot-catalog.service.js';
import { BotPinCipher } from '../src/modules/bot/bot-pin-cipher.js';
import { BotStockService } from '../src/modules/bot/bot-stock.service.js';
import type { PinCipher } from '../src/modules/inventory/infrastructure/pin-cipher.js';

test('bot cipher preserves bot format, trims codes and detects tampering', () => {
  const cipher = new BotPinCipher('test-only-bot-key-at-least-sixteen');
  const encrypted = cipher.encrypt('  CODE-123  ');
  assert.equal(encrypted.split(':').length, 3);
  assert.equal(cipher.decrypt(encrypted), 'CODE-123');
  assert.equal(cipher.hash(' CODE-123 '), cipher.hash('CODE-123'));
  const parts = encrypted.split(':');
  parts[1] = Buffer.alloc(16).toString('base64');
  assert.throws(() => cipher.decrypt(parts.join(':')));
});

function packageHarness() {
  const pkg = {
    id: 7,
    name: 'Original',
    priceUsd: '5.0000',
    priceEgp: '250.0000',
    active: 1,
    packageVersion: 2,
  };
  const operations = new Map<string, { operationKind: string; resultJson: string }>();
  const events: Record<string, SqlValue>[] = [];
  const sql: Sql = {
    async one(statement, params = {}) {
      if (statement.includes('sp_getapplock')) return { result: 0 } as never;
      if (statement.includes('gearup_operation_results'))
        return (operations.get(String(params.operationId)) ?? null) as never;
      if (statement.includes('gearup_packages')) return { ...pkg } as never;
      throw new Error(`Unexpected query: ${statement}`);
    },
    async query() {
      return [] as never;
    },
    async exec(statement, params = {}) {
      if (statement.includes('UPDATE dbo.gearup_packages')) {
        pkg.name = String(params.name);
        pkg.priceUsd = String(params.priceUsd);
        pkg.priceEgp = String(params.priceEgp);
        pkg.active = params.active ? 1 : 0;
        pkg.packageVersion++;
      }
      if (statement.includes('INSERT INTO dbo.gearup_operation_results'))
        operations.set(String(params.operationId), {
          operationKind: String(params.kind),
          resultJson: String(params.resultJson),
        });
      if (statement.includes('INSERT INTO dbo.gearup_admin_events')) events.push(params);
      return 1;
    },
  };
  const bot = {
    ...sql,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(sql),
    close: async () => {},
  } as Database;
  const local = { query: async () => [] } as unknown as Database;
  const service = new BotCatalogService(
    local,
    async () => bot,
    async () => {},
  );
  return { service, pkg, events };
}

test('package update emits one durable event, retries safely and rejects stale edits', async () => {
  const { service, pkg, events } = packageHarness();
  const input = {
    name: 'Updated',
    priceUsd: '6.0000',
    priceEgp: '320.0000',
    active: false,
    expectedVersion: 2,
    operationId: 'update-1',
  };
  await service.update(7, input);
  assert.equal(pkg.active, 0);
  assert.equal(pkg.name, 'Updated');
  assert.equal(events.length, 1);
  await service.update(7, input);
  assert.equal(events.length, 1);
  await assert.rejects(
    service.update(7, { ...input, operationId: 'update-2', active: true }),
    /changed|version/i,
  );
  assert.equal(pkg.active, 0);
  await assert.rejects(service.update(7, { ...input, name: 'Different' }), /different|conflict/i);
});

test('shared stock quotes use bot prices and reject unknown acquisition costs', async () => {
  let cost: string | null = '3.0000';
  const bot = {
    one: async () => ({
      id: 7,
      name: 'Card',
      priceUsd: '8.0000',
      priceEgp: '440.0000',
      active: 1,
      packageVersion: 4,
    }),
    query: async () => [
      { id: 21, cost, addedAt: new Date(), expiryDate: null, wasReturned: false },
    ],
    close: async () => {},
  } as unknown as Database;
  const local = { one: async () => ({ packageId: 7 }) } as unknown as Database;
  const service = new BotStockService(
    local,
    async () => bot,
    new BotPinCipher('test-only-bot-key-at-least-sixteen'),
    {} as PinCipher,
    async () => {},
  );
  const quote = await service.quote('product', 1, 'fifo');
  assert.equal(quote.priceEgp, '440.0000');
  assert.equal(quote.costUsd, '3.0000');
  assert.deepEqual(quote.pinIds, ['21']);
  cost = null;
  await assert.rejects(service.quote('product', 1, 'fifo'), /acquisition cost/i);
});

test('stale recovery cannot release an order attempt that replaced its snapshot', async () => {
  let remoteOpened = 0;
  const stale = {
    operationId: 'mt:create:request',
    orderId: 'old-order',
    botOperationId: 'old-claim',
    state: 'Pending',
    kind: 'claim',
    requestHash: 'hash',
  };
  const writes: string[] = [];
  const sql: Sql = {
    query: async () => [stale] as never,
    one: async (statement) =>
      statement.includes('sp_getapplock')
        ? ({ result: 0 } as never)
        : statement.includes('bot_stock_operations')
          ? ({ state: 'Pending', orderId: 'new-order', botOperationId: 'new-claim' } as never)
          : null,
    exec: async (statement) => {
      writes.push(statement);
      return 1;
    },
  };
  const local = {
    ...sql,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(sql),
  } as Database;
  const service = new BotStockService(
    local,
    async () => {
      remoteOpened++;
      throw new Error('Must not open bot');
    },
    null,
    {} as PinCipher,
    async () => {},
  );
  await service.recover(stale.operationId, stale.orderId);
  assert.equal(remoteOpened, 0);
  assert.equal(writes.length, 0);
  await assert.rejects(service.begin(sql, stale), /attempt|changed/i);
});

test('immediate compensation matches SQL UUIDs regardless of driver letter casing', async () => {
  const lower = 'aa112233-4455-4666-8777-8899aabbccdd';
  let released = false,
    opened = 0;
  const intent = {
    operationId: 'mt:create:case',
    orderId: lower.toUpperCase(),
    botOperationId: 'mt:claim:case',
    state: 'Pending',
    kind: 'claim',
    requestHash: 'hash',
  };
  const tx: Sql = {
    query: async () => [intent] as never,
    one: async (statement) =>
      statement.includes('sp_getapplock')
        ? ({ result: 0 } as never)
        : statement.includes('bot_stock_operations')
          ? (intent as never)
          : null,
    exec: async (_statement, params = {}) => {
      if (params.state === 'Released') released = true;
      return 1;
    },
  };
  const local = {
    ...tx,
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as Database;
  const remote = {
    ...tx,
    one: async (statement: string) =>
      statement.includes('sp_getapplock') ? { result: 0 } : { id: 'restore-already-committed' },
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(remote as unknown as Sql),
    close: async () => {},
  } as unknown as Database;
  const service = new BotStockService(
    local,
    async () => {
      opened++;
      return remote;
    },
    null,
    {} as PinCipher,
    async () => {},
  );
  await service.recover(intent.operationId, lower);
  assert.equal(opened, 1);
  assert.equal(released, true);
});
