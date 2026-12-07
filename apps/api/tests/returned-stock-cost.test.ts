import assert from 'node:assert/strict';
import test from 'node:test';
import { OrdersService } from '../src/modules/orders/orders.service';
import type { Database, Sql } from '../src/db/database';
import type { PinCipher } from '../src/modules/inventory/infrastructure/pin-cipher';
import type { WalletService } from '../src/modules/wallets/wallet.service';
import { Decimal } from '../src/shared/money';

for (const [quantity, total] of [
  [3, '1.0000'],
  [5000, '0.0001'],
  [5, '1.0000'],
  [5000, '99999999999999.9999'],
] as const)
  test(`returned ${quantity} external codes preserve exact USD line cost ${total} and cancellation replay`, async () => {
    const order = { id: 'order', status: 'Completed', accountingVersion: 2 };
    const costs: string[] = [];
    const sql: Sql = {
      one: async <T>(statement: string) =>
        (statement.includes('FROM orders') ? order : null) as T | null,
      query: async <T>(statement: string) =>
        (statement.includes('external_codes_cipher')
          ? [
              {
                id: 'line',
                productId: 'product',
                externalCodesCipher: 'cipher',
                externalCodesIv: 'iv',
                quantity,
                unitCost: new Decimal(total).div(quantity).toFixed(4),
                lineCostUsd: total,
              },
            ]
          : []) as T[],
      exec: async (statement, params) => {
        if (statement.includes('INSERT INTO pins'))
          for (const [key, value] of Object.entries(params ?? {}))
            if (/^costPrice\d+$/.test(key)) costs.push(String(value));
        if (statement.includes('UPDATE orders SET status')) order.status = 'Cancelled';
        return 1;
      },
    };
    const db = {
      ...sql,
      transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(sql),
    } as Database;
    const cipher = {
      decrypt: () => JSON.stringify(Array.from({ length: quantity }, (_, i) => `CODE-${i}`)),
      encrypt: () => ({ cipher: 'encrypted', iv: 'iv', keyVersion: 1 }),
      hash: (code: string) => code,
    } as unknown as PinCipher;
    const service = new OrdersService(db, cipher, {
      reverseOrderMovements: async () => {},
    } as unknown as WalletService);
    await service.cancel(order.id, { userId: 'owner', ipAddress: null });
    assert.equal(costs.reduce((sum, cost) => sum.plus(cost), new Decimal(0)).toFixed(4), total);
    if (quantity === 3) assert.deepEqual(costs, ['0.3333', '0.3333', '0.3334']);
    assert.ok(costs.every((cost) => new Decimal(cost).gte(0)));
    await service.cancel(order.id, { userId: 'owner', ipAddress: null }, 'retry');
    assert.equal(costs.length, quantity);
  });
