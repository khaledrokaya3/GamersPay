import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import type { EnvService } from '../src/config/env.service.js';
import { EntryModeService } from '../src/modules/entry-mode/entry-mode.service.js';
import { SystemClock } from '../src/shared-kernel/clock.js';
import { DomainError } from '../src/shared-kernel/domain-error.js';
import { ErrorCode } from '../src/shared/errors.js';
import { createTestPinCipher } from './helpers/fixtures.js';
import { withDisposableLocalDb, LocalDb } from './helpers/localdb.js';

const root = resolve(__dirname, '../../..');

async function executeSqlScript(sql: LocalDb, filePath: string) {
  const content = await readFile(filePath, 'utf8');
  for (const batch of content.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
    if (batch.trim()) await sql.exec(batch);
  }
}

const actor = {
  userId: '00000000-0000-4000-8000-000000000001',
  role: 'owner',
  ipAddress: '127.0.0.1',
};

const dummyEnv = {
  config: {
    pinEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    pinHmacKey: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  },
} as unknown as EnvService;

test('AUDIT ROUND 6 ITEM 5: Wide EGP guard across all EGP exposure sources and non-positive rates', async (t) => {
  await t.test(
    'Case 1: EGP investment draft without rate (balance=0, lots=0) blocks preview and Go Live',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
           VALUES (@userId, N'owner', N'test-hash', @now, @now);`,
          { userId: actor.userId, now },
        );

        await entryMode.updateDraftBalances({ usdCash: '1000.0000', startWithoutBot: true }, actor);

        // Add EGP investment
        await entryMode.addInvestmentDraft(
          {
            name: 'Gold Fund Cairo',
            kind: 'gold_funds',
            amountEgp: '25000.0000',
            startDate: now.toISOString(),
          },
          actor,
        );

        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const preview = await entryMode.preview();
        assert.equal(preview.canGoLive, false, 'canGoLive must be false');
        assert.ok(
          preview.errors.some((e) => e.path === 'balances.egpPerUsd'),
          'preview.errors must require balances.egpPerUsd',
        );

        await assert.rejects(
          entryMode.goLive(
            {
              operationId: randomUUID(),
              confirmation: 'GO LIVE',
              previewToken: preview.previewToken,
            },
            actor,
          ),
          (err: unknown) => err instanceof DomainError && err.errorCode === ErrorCode.RATE_NOT_CONFIGURED,
        );
      });
    },
  );

  await t.test(
    'Case 2: EGP bot deposit draft without rate (balance=0, lots=0) blocks preview and Go Live',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
           VALUES (@userId, N'owner', N'test-hash', @now, @now);`,
          { userId: actor.userId, now },
        );

        // Draft with botUnspentEgp = 15000, but NO egpPerUsd
        await entryMode.updateDraftBalances(
          {
            usdCash: '1000.0000',
            botUnspentEgp: '15000.0000',
            botUnspentUsd: '0.0000',
            startWithoutBot: false,
          },
          actor,
        );

        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const preview = await entryMode.preview();
        assert.equal(preview.canGoLive, false, 'canGoLive must be false when botUnspentEgp has no rate');
        assert.ok(
          preview.errors.some((e) => e.path === 'balances.egpPerUsd'),
          'preview.errors must require balances.egpPerUsd',
        );

        await assert.rejects(
          entryMode.goLive(
            {
              operationId: randomUUID(),
              confirmation: 'GO LIVE',
              previewToken: preview.previewToken,
            },
            actor,
          ),
          (err: unknown) => err instanceof DomainError && err.errorCode === ErrorCode.RATE_NOT_CONFIGURED,
        );
      });
    },
  );

  await t.test(
    'Case 3: Physical EGP wallet balance > 0 in dbo.wallets blocks preview and Go Live if rate missing',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
           VALUES (@userId, N'owner', N'test-hash', @now, @now);
           UPDATE dbo.wallets SET balance = 5000.0000 WHERE asset = N'EGP';`,
          { userId: actor.userId, now },
        );

        await entryMode.updateDraftBalances({ usdCash: '1000.0000', startWithoutBot: true }, actor);

        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const preview = await entryMode.preview();
        assert.equal(
          preview.canGoLive,
          false,
          'canGoLive must be false when physical EGP wallet has balance without rate',
        );
        assert.ok(
          preview.errors.some((e) => e.path === 'balances.egpPerUsd'),
          'preview.errors must require balances.egpPerUsd',
        );

        await assert.rejects(
          entryMode.goLive(
            {
              operationId: randomUUID(),
              confirmation: 'GO LIVE',
              previewToken: preview.previewToken,
            },
            actor,
          ),
          (err: unknown) => err instanceof DomainError && err.errorCode === ErrorCode.RATE_NOT_CONFIGURED,
        );
      });
    },
  );

  await t.test(
    'Case 4: Rate of 0 is rejected on updateDraftBalances and blocks preview/Go Live',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
           VALUES (@userId, N'owner', N'test-hash', @now, @now);`,
          { userId: actor.userId, now },
        );

        // 1. updateDraftBalances with egpPerUsd = '0' must throw VALIDATION_ERROR
        await assert.rejects(
          entryMode.updateDraftBalances({ egpPerUsd: '0.0000' as string }, actor),
          (err: unknown) => err instanceof DomainError && err.errorCode === ErrorCode.VALIDATION_ERROR,
        );

        // 2. Direct SQL update with egp_per_usd = 0 must be rejected by database CHECK constraint
        await assert.rejects(
          app.exec(
            `UPDATE dbo.entry_mode_balances SET egp_per_usd = 0.0000 WHERE singleton_key = N'singleton'`,
          ),
          /CK_entry_mode_balances_rate/,
          'Database constraint CK_entry_mode_balances_rate must reject rate of 0',
        );
      });
    },
  );

  await t.test(
    'Case 5: Negative rate is rejected on updateDraftBalances and rejected by database CHECK constraint',
    async () => {
      await withDisposableLocalDb(async (app) => {
        const db = app.asDatabase();
        await executeSqlScript(app, resolve(root, 'docs/DATABASE_SCHEMA.sql'));
        const cipher = createTestPinCipher();
        const clock = new SystemClock();
        const entryMode = new EntryModeService(db, cipher, clock, dummyEnv, undefined);

        const now = new Date();
        await app.exec(
          `INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
           VALUES (@userId, N'owner', N'test-hash', @now, @now);`,
          { userId: actor.userId, now },
        );

        // 1. updateDraftBalances with negative egpPerUsd must throw VALIDATION_ERROR
        await assert.rejects(
          entryMode.updateDraftBalances({ egpPerUsd: '-50.0000' as string }, actor),
          (err: unknown) => err instanceof DomainError && err.errorCode === ErrorCode.VALIDATION_ERROR,
        );

        // 2. Direct SQL update with negative egp_per_usd must be rejected by database CHECK constraint
        await assert.rejects(
          app.exec(
            `UPDATE dbo.entry_mode_balances SET egp_per_usd = -50.0000 WHERE singleton_key = N'singleton'`,
          ),
          /CK_entry_mode_balances_rate/,
          'Database constraint CK_entry_mode_balances_rate must reject negative rate',
        );
      });
    },
  );
});
