import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ManagedAccountsService } from '../src/modules/managed-accounts/managed-accounts.service.js';
import { PinCipher } from '../src/modules/inventory/infrastructure/pin-cipher.js';
import type { Database } from '../src/db/database.js';

test('ManagedAccountsService CRUD operations with AES-GCM encrypted passwords', async () => {
  const env = {
    config: {
      pinEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      pinHmacKey: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
    },
  } as unknown as { config: { pinEncryptionKey: string; pinHmacKey: string } };
  const cipher = new PinCipher(env as never);

  const memoryStore: Record<string, unknown>[] = [];
  const db = {
    exec: async (sql: string, params?: Record<string, unknown>) => {
      const p = params ?? {};
      if (sql.includes('INSERT INTO dbo.managed_accounts')) {
        memoryStore.push({
          id: p.id,
          platformType: p.platformType,
          email: p.email,
          passwordCiphertext: p.cipher,
          passwordIv: p.iv,
          balance: p.balance,
          notes: p.notes,
          createdAt: p.now,
          updatedAt: p.now,
        });
        return 1;
      }
      if (sql.includes('UPDATE dbo.managed_accounts')) {
        const item = memoryStore.find((m) => m.id === p.id);
        if (item) {
          item.platformType = p.platformType;
          item.email = p.email;
          item.passwordCiphertext = p.cipher;
          item.passwordIv = p.iv;
          item.balance = p.balance;
          item.notes = p.notes;
          item.updatedAt = p.now;
          return 1;
        }
        return 0;
      }
      if (sql.includes('DELETE FROM dbo.managed_accounts')) {
        const index = memoryStore.findIndex((m) => m.id === p.id);
        if (index >= 0) {
          memoryStore.splice(index, 1);
          return 1;
        }
        return 0;
      }
      return 0;
    },
    query: async () => memoryStore,
    one: async (_sql: string, params?: Record<string, unknown>) =>
      memoryStore.find((m) => m.id === params?.id) ?? null,
  } as unknown as Database;

  const service = new ManagedAccountsService(db, cipher);

  // 1. Create an account
  const created = await service.create({
    platformType: 'Razer',
    email: 'gamer@example.com',
    password: 'SuperSecretPassword123!',
    balance: '500 Gold',
    notes: 'Primary top-up account',
  });

  assert.equal(created.platformType, 'Razer');
  assert.equal(created.email, 'gamer@example.com');
  assert.equal(created.password, 'SuperSecretPassword123!');
  assert.equal(created.balance, '500 Gold');

  // Verify memoryStore holds encrypted ciphertext, NOT plaintext
  assert.notEqual(memoryStore[0].passwordCiphertext, 'SuperSecretPassword123!');
  assert.ok(memoryStore[0].passwordIv);

  // 2. List accounts
  const list = await service.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].email, 'gamer@example.com');
  assert.equal(list[0].password, 'SuperSecretPassword123!');

  // 3. Update account
  const updated = await service.update(created.id, {
    platformType: 'Razer',
    email: 'gamer_updated@example.com',
    password: 'NewPassword456!',
    balance: '600 Gold',
    notes: 'Updated notes',
  });
  assert.equal(updated.email, 'gamer_updated@example.com');
  assert.equal(updated.password, 'NewPassword456!');
  assert.equal(updated.balance, '600 Gold');

  // 4. Remove account
  await service.remove(created.id);
  const afterRemove = await service.list();
  assert.equal(afterRemove.length, 0);
});
