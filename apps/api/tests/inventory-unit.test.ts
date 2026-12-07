import test from 'node:test';
import assert from 'node:assert/strict';
import { InventoryService } from '../src/modules/inventory/inventory.service';
import type { Database, Sql, SqlValue } from '../src/db/database';
import type { PinCipher } from '../src/modules/inventory/infrastructure/pin-cipher';

function fixture(shared = false) {
  const operations = new Map<string, object>();
  const hashes = new Set<string>();
  const expenses: string[] = [];
  let batches = 0;
  const sql: Sql = {
    async one<T>(statement: string, params: Record<string, SqlValue> = {}) {
      if (statement.includes('financial_operations'))
        return (operations.get(String(params.operationId)) ?? null) as T | null;
      if (statement.includes('bookkeeping_state'))
        return { initializedAt: new Date(), cutoverAt: new Date(0) } as T;
      if (statement.includes('FROM dbo.categories'))
        return { id: '00000000-0000-4000-8000-000000000002' } as T;
      return {
        archivedAt: null,
        fulfillmentKind: 'Cards',
        purchaseAsset: 'USD',
        active: true,
        subcategoryId: shared ? '70aa0000-0000-4000-8000-000000000002' : 'ordinary',
      } as T;
    },
    async query<T>(statement: string) {
      return (
        statement.includes('code_hash') ? [...hashes].map((codeHash) => ({ codeHash })) : []
      ) as T[];
    },
    async exec(statement: string, params: Record<string, SqlValue> = {}) {
      if (statement.includes('INSERT INTO purchase_batches')) batches++;
      if (statement.includes('INSERT INTO pins'))
        for (const key of Object.keys(params).filter((key) => key.startsWith('codeHash')))
          hashes.add(String(params[key]));
      if (statement.includes('INSERT INTO dbo.transactions')) expenses.push(String(params.amount));
      if (statement.includes('INSERT INTO dbo.financial_operations'))
        operations.set(String(params.operationId), {
          kind: params.kind,
          requestHash: params.requestHash,
          resultJson: params.resultJson,
        });
      return 1;
    },
  };
  const db = {
    ...sql,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(sql),
  } as unknown as Database;
  const cipher = {
    hash: (value: string) => value,
    encrypt: () => ({ cipher: 'encrypted', iv: 'iv', keyVersion: 1 }),
  } as unknown as PinCipher;
  return {
    service: new InventoryService(db, cipher),
    expenses,
    hashes,
    get batches() {
      return batches;
    },
  };
}

test('local inventory rejects shared GearUp products before creating an independent stock pool', async () => {
  const f = fixture(true);
  await assert.rejects(
    f.service.importPins(
      {
        productId: '00000000-0000-4000-8000-000000000001',
        defaultCost: '3',
        rows: [{ line: 1, code: 'CODE' }],
      },
      { userId: 'owner', ipAddress: null },
    ),
    /shared bot stock/i,
  );
  assert.equal(f.batches, 0);
});

test('accepted cards create exactly one purchase expense and retry never recharges it', async () => {
  const state = fixture();
  const input = {
    operationId: 'import-test',
    productId: '00000000-0000-4000-8000-000000000001',
    defaultCost: '4',
    rows: [
      { line: 1, code: 'A' },
      { line: 2, code: 'B' },
      { line: 3, code: 'A' },
    ],
  };
  const actor = { userId: 'owner', ipAddress: null };
  const first = await state.service.importPins(input, actor);
  const replay = await state.service.importPins(input, actor);
  assert.equal(first.valid, 2);
  assert.deepEqual(replay, first);
  assert.equal(state.hashes.size, 2);
  assert.equal(state.batches, 1);
  assert.deepEqual(state.expenses, ['8.0000']);
});

test('an import accepting no cards creates neither a batch nor an expense', async () => {
  const state = fixture();
  await state.service.importPins(
    {
      productId: '00000000-0000-4000-8000-000000000001',
      defaultCost: '4',
      rows: [{ line: 1, code: '' }],
    },
    { userId: 'owner', ipAddress: null },
  );
  assert.equal(state.batches, 0);
  assert.equal(state.expenses.length, 0);
});

test('reverting an untouched import batch reverses its cash expense and wallet debit', async () => {
  const writes: { sql: string; params: Record<string, SqlValue> }[] = [];
  let batchLookupSql = '';
  let operation: {
    id: string;
    kind: string;
    requestHash: string;
    resultJson: string;
  } | null = null;
  const sql: Sql = {
    async one<T>(statement: string) {
      if (statement.includes('FROM dbo.financial_operations')) return operation as T | null;
      if (statement.includes('FROM purchase_batches')) {
        batchLookupSql = statement;
        return {
          id: '00000000-0000-4000-8000-000000000010',
          transactionId: '00000000-0000-4000-8000-000000000011',
        } as T;
      }
      if (statement.includes('FROM dbo.transactions WITH'))
        return {
          id: '00000000-0000-4000-8000-000000000011',
          currency: 'USD',
          type: 'expense',
          amount: '2.0000',
          categoryId: '00000000-0000-4000-8000-000000000012',
          profitEligible: true,
          contactId: null,
          contactName: null,
        } as T;
      return null;
    },
    async query<T>() {
      return [] as T[];
    },
    async exec(statement: string, params: Record<string, SqlValue> = {}) {
      writes.push({ sql: statement, params });
      if (statement.includes('DELETE FROM pins')) return 2;
      if (statement.includes('INSERT INTO dbo.financial_operations'))
        operation = {
          id: String(params.operationId),
          kind: String(params.kind),
          requestHash: String(params.requestHash),
          resultJson: String(params.resultJson),
        };
      return 1;
    },
  };
  const db = {
    ...sql,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(sql),
  } as unknown as Database;
  const cipher = {
    hash: (value: string) => value,
    encrypt: () => ({ cipher: 'encrypted', iv: 'iv', keyVersion: 1 }),
  } as unknown as PinCipher;
  const service = new InventoryService(db, cipher);
  const result = await service.revertBatch(
    {
      batchId: '00000000-0000-4000-8000-000000000010',
      productId: '00000000-0000-4000-8000-000000000001',
    },
    { userId: 'owner', ipAddress: null },
  );
  assert.equal(result.revertedCount, 2);
  assert.match(batchLookupSql, /matching\.product_id = @productId/);
  assert.doesNotMatch(batchLookupSql, /batch\.product_id/);
  const replay = await service.revertBatch(
    {
      batchId: '00000000-0000-4000-8000-000000000010',
      productId: '00000000-0000-4000-8000-000000000001',
    },
    { userId: 'owner', ipAddress: null },
  );
  assert.deepEqual(replay, result);
  const reversal = writes.find(
    (write) =>
      write.sql.includes('INSERT INTO dbo.transactions') && write.params.reversalType === 'income',
  );
  assert.ok(reversal, 'stock purchase reversal journal inserted');
  assert.equal(reversal.params.amount, '2.0000');
  assert.equal(reversal.params.operationId, 'stock-revert-00000000-0000-4000-8000-000000000010');
  assert.ok(
    writes.some(
      (write) => write.sql.includes('UPDATE dbo.wallets') && write.params.delta === '2.0000',
    ),
    'USD wallet debit is refunded',
  );
  assert.equal(
    writes.filter((write) => write.sql.includes('UPDATE dbo.wallets')).length,
    1,
    'retry refunds the wallet once',
  );
  assert.equal(
    writes.some((write) => write.sql.includes('UPDATE transactions SET voided_at')),
    false,
  );
});

// Bug C: the Stock page "selected product" tile reads listPins with
// status 'InStock'. Returned codes are available stock, so that filter
// must match the same status set as the list (InStock + Returned) —
// otherwise the tile undercounts by exactly the returned codes.
test('listPins treats the InStock filter as available stock (InStock + Returned)', async () => {
  const statements: string[] = [];
  const sql: Sql = {
    async one<T>(statement: string) {
      statements.push(statement);
      return { total: 0 } as T;
    },
    async query<T>(statement: string) {
      statements.push(statement);
      return [] as T[];
    },
    async exec() {
      return 1;
    },
  };
  const db = {
    ...sql,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(sql),
  } as unknown as Database;
  const cipher = {
    hash: (value: string) => value,
    encrypt: () => ({ cipher: 'encrypted', iv: 'iv', keyVersion: 1 }),
  } as unknown as PinCipher;
  const service = new InventoryService(db, cipher);
  const base = { productId: 'product', warningDays: 3, page: 1, pageSize: 1 };

  await service.listPins({ ...base, status: 'InStock' });
  assert.ok(
    statements.every((statement) => statement.includes(`status IN (N'InStock', N'Returned')`)),
    'InStock filter expands to the available set',
  );

  statements.length = 0;
  await service.listPins({ ...base, status: 'Sold' });
  assert.ok(
    statements.every((statement) => statement.includes('status = @status')),
    'other statuses keep their exact match',
  );

  statements.length = 0;
  await service.listPins({ ...base });
  assert.ok(
    statements.every((statement) => statement.includes('1 = 1')),
    'no status filter stays unfiltered',
  );
});
