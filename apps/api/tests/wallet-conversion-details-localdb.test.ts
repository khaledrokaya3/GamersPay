import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { withDisposableLocalDb } from './helpers/localdb';
import { cleanDatabase } from './helpers/database';
import { WalletService } from '../src/modules/wallets/wallet.service';

test(
  'daily EGP history retains conversion USD details without treating transfers as sales',
  { skip: process.env.RUN_LOCALDB_BOT_TESTS !== '1', timeout: 120000 },
  async () => {
    await withDisposableLocalDb(async (app) => {
      const schema = await readFile(
        resolve(__dirname, '../../../docs/DATABASE_SCHEMA.sql'),
        'utf8',
      );
      for (const batch of schema.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im))
        if (batch.trim()) await app.exec(batch);
      const db = app.asDatabase();
      await cleanDatabase(db);
      const wallets = new WalletService(db),
        actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };
      await wallets.initializeOpening(
        {
          operationId: randomUUID(),
          nativeWallets: [
            { asset: 'CNY', units: '0', usdPerUnit: null },
            { asset: 'HUAWEI', units: '0', usdPerUnit: null },
          ],
          egpLots: [{ amount: '1000', incomeEligible: true }],
        },
        actor,
      );
      await wallets.convert(
        {
          operationId: randomUUID(),
          usdReceived: '10',
          egpPerUsd: '50',
          date: new Date().toISOString(),
        },
        actor,
      );
      const original = (await wallets.entries('EGP', 1, 100)).rows.find(
        (row) => row.kind === 'ConversionDebit',
      );
      assert.ok(original);
      const from = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`),
        to = new Date(from.getTime() + 86400000);
      const daily = await wallets.entries('EGP', 1, 100, 'all', { from, to }),
        conversion = daily.rows.find((row) => row.id === original.id);
      assert.ok(conversion);
      assert.equal(conversion.originalUsdAmount, '10.0000');
      assert.equal(conversion.correctedUsdAmount, '0.0000');
      assert.equal(conversion.effectiveUsdAmount, '10.0000');
      assert.equal(daily.summary?.resultUsd, '0.0000');
      assert.equal(daily.summary?.receivedUsd, '0.0000');
    });
  },
);
