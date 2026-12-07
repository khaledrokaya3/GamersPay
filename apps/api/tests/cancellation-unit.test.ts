import test from 'node:test';
import assert from 'node:assert/strict';
import { OrdersService } from '../src/modules/orders/orders.service';
import type { Database, Sql } from '../src/db/database';
import type { WalletService } from '../src/modules/wallets/wallet.service';
import type { PinCipher } from '../src/modules/inventory/infrastructure/pin-cipher';

function cancellationFixture(status: string) {
  const order = { id: '00000000-0000-4000-8000-000000000001', status, accountingVersion: 2 };
  let restores = 0;
  let deletedHistory = false;
  const sql: Sql = {
    async one<T>(statement: string) {
      return (statement.includes('orders') ? order : null) as T | null;
    },
    async query<T>() {
      return [] as T[];
    },
    async exec(statement: string) {
      if (/DELETE FROM (debt|order)/i.test(statement)) deletedHistory = true;
      if (statement.includes('UPDATE orders SET status')) order.status = 'Cancelled';
      return 1;
    },
  };
  const db = {
    ...sql,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(sql),
  } as unknown as Database;
  const wallets = {
    reverseOrderMovements: async () => {
      restores++;
    },
  } as unknown as WalletService;
  return {
    service: new OrdersService(db, {} as PinCipher, wallets),
    order,
    get restores() {
      return restores;
    },
    get deletedHistory() {
      return deletedHistory;
    },
  };
}

test('cancellation replay is harmless and never restores units twice', async () => {
  const fixture = cancellationFixture('Cancelled');
  const result = await fixture.service.cancel(fixture.order.id, {
    userId: 'owner',
    ipAddress: null,
  });
  assert.equal(result.status, 'Cancelled');
  assert.equal(fixture.restores, 0);
});

test('V2 cancellation restores wallet movements and preserves debt payment history', async () => {
  const fixture = cancellationFixture('Completed');
  await fixture.service.cancel(fixture.order.id, { userId: 'owner', ipAddress: null });
  assert.equal(fixture.order.status, 'Cancelled');
  assert.equal(fixture.restores, 1);
  assert.equal(fixture.deletedHistory, false);
});

test('cancelling external cards returns encrypted codes to stock and keeps their one purchase expense', async () => {
  const order = { id: 'order-id', status: 'Completed', accountingVersion: 2 };
  const lineId = 'line-id';
  const writes: { sql: string; params?: Record<string, unknown> }[] = [];
  const tx: Sql = {
    one: async <T>(sql: string) => (sql.includes('FROM orders') ? order : null) as T | null,
    query: async <T>(sql: string) => {
      if (sql.includes('external_codes_cipher'))
        return [
          {
            id: lineId,
            productId: 'product-id',
            externalCodesCipher: 'cipher',
            externalCodesIv: 'iv',
            unitCost: '4.0000',
          },
        ] as T[];
      if (sql.includes('FROM transactions t'))
        return [
          { id: 'purchase-expense', sourceKind: 'OrderPurchase', effectKey: `exp-${lineId}` },
        ] as T[];
      return [] as T[];
    },
    exec: async (sql: string, params?: Record<string, unknown>) => {
      writes.push({ sql, params });
      if (sql.includes('UPDATE orders SET status')) order.status = 'Cancelled';
      return 1;
    },
  };
  const db = {
    ...tx,
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as Database;
  const cipher = {
    decrypt: () => JSON.stringify([' RETURN-CARD-1 ', 'RETURN-CARD-2']),
    encrypt: () => ({ cipher: 'encrypted-pin', iv: 'pin-iv', keyVersion: 1 }),
    hash: (code: string) => `hash-${code}`,
  } as unknown as PinCipher;
  const wallets = { reverseOrderMovements: async () => undefined } as unknown as WalletService;
  const service = new OrdersService(db, cipher, wallets);
  await service.cancel(order.id, { userId: 'owner', ipAddress: null });
  const pin = writes.find((write) => write.sql.includes('INSERT INTO pins'));
  assert.ok(pin);
  assert.equal(pin.params?.productId0, 'product-id');
  assert.equal(pin.params?.codeHash0, 'hash-RETURN-CARD-1');
  assert.equal(pin.params?.codeHash1, 'hash-RETURN-CARD-2');
  assert.equal(pin.params?.costPrice0, '4.0000');
  assert.match(pin.sql, /N'Returned'/);
  assert.equal(
    writes.some((write) => write.sql.includes('INSERT INTO dbo.transactions')),
    false,
  );
  await service.cancel(order.id, { userId: 'owner', ipAddress: null }, 'another-cancel-attempt');
  assert.equal(writes.filter((write) => write.sql.includes('INSERT INTO pins')).length, 1);
});

// Order #10 regression: a catalog external order whose purchase cost was
// recorded as a legacy OrderDirectPurchase entry (line id as source id, no
// `exp-` effect key). The codes return to stock with their value, so that
// purchase entry must be KEPT — only the customer receipt reverses.
test('cancelling external cards keeps a legacy direct-purchase cost entry and reverses the receipt', async () => {
  const order = { id: 'order-10', status: 'PartiallyPaid', accountingVersion: 2 };
  const lineId = 'line-10';
  const writes: { sql: string; params?: Record<string, unknown> }[] = [];
  const tx: Sql = {
    one: async <T>(sql: string) => {
      if (sql.includes('FROM orders')) return order as T;
      if (sql.includes('reversal_of = @originalId')) return null as T | null;
      if (sql.includes('FROM dbo.transactions'))
        return {
          id: 'receipt-entry',
          currency: 'USD',
          type: 'income',
          amount: '10.0000',
          categoryId: 'category',
          profitEligible: true,
          contactId: null,
          contactName: null,
        } as T;
      return null as T | null;
    },
    query: async <T>(sql: string) => {
      if (sql.includes('external_codes_cipher'))
        return [
          {
            id: lineId,
            productId: 'product-id',
            externalCodesCipher: 'cipher',
            externalCodesIv: 'iv',
            unitCost: '1.5000',
            lineCostUsd: '3.0000',
          },
        ] as T[];
      if (sql.includes('FROM transactions t'))
        return [
          {
            id: 'receipt-entry',
            currency: 'USD',
            sourceKind: 'OrderReceipt',
            sourceId: 'payment-id',
            effectKey: null,
          },
          {
            id: 'direct-purchase-entry',
            currency: 'USD',
            sourceKind: 'OrderDirectPurchase',
            sourceId: lineId,
            effectKey: null,
          },
        ] as T[];
      return [] as T[];
    },
    exec: async (sql: string, params?: Record<string, unknown>) => {
      writes.push({ sql, params });
      if (sql.includes('UPDATE orders SET status')) order.status = 'Cancelled';
      return 1;
    },
  };
  const db = {
    ...tx,
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as Database;
  const cipher = {
    decrypt: () => JSON.stringify(['CARD-A', 'CARD-B']),
    encrypt: () => ({ cipher: 'encrypted-pin', iv: 'pin-iv', keyVersion: 1 }),
    hash: (code: string) => `hash-${code}`,
  } as unknown as PinCipher;
  const wallets = { reverseOrderMovements: async () => undefined } as unknown as WalletService;
  const service = new OrdersService(db, cipher, wallets);
  await service.cancel(order.id, { userId: 'owner', ipAddress: null });

  // Both codes are back in stock as Returned at 1.5 each (stock value +3).
  const pin = writes.find((write) => write.sql.includes('INSERT INTO pins'));
  assert.ok(pin);
  assert.equal(pin.params?.costPrice0, '1.5000');
  assert.equal(pin.params?.costPrice1, '1.5000');
  assert.match(pin.sql, /N'Returned'/);

  // Exactly one cash reversal is posted: the customer receipt. The legacy
  // direct-purchase cost entry is NOT reversed (capital must not rise).
  const reversals = writes.filter((write) => write.sql.includes('INSERT INTO dbo.transactions'));
  assert.equal(reversals.length, 1);
  assert.equal(reversals[0]?.params?.originalId, 'receipt-entry');
});
