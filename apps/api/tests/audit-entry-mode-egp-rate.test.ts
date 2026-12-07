import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import Decimal from 'decimal.js';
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

test('AUDIT ENTRY MODE: Block preview and Go Live when EGP exists without an exchange rate', async (t) => {
  await t.test(
    'Scenario 1: EGP lot without baseline EGP rate blocks preview and throws RATE_NOT_CONFIGURED on Go Live',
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

        // Draft with USD only, NO egpPerUsd
        await entryMode.updateDraftBalances(
          {
            usdCash: '1000.0000',
            startWithoutBot: true,
          },
          actor,
        );

        // Add EGP lot (50,000 EGP)
        await entryMode.addEgpLot({ amount: '50000.0000', rateSnapshot: '50.0000' }, actor);

        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const preview = await entryMode.preview();

        // 1. Preview must fail canGoLive because EGP exists without baseline egpPerUsd
        assert.equal(
          preview.canGoLive,
          false,
          'canGoLive must be false when EGP exists without baseline rate',
        );
        const hasRateError = preview.errors.some((e) => e.path === 'balances.egpPerUsd');
        assert.equal(hasRateError, true, 'preview.errors must contain balances.egpPerUsd');

        // 2. Go Live attempt must throw RATE_NOT_CONFIGURED
        let thrownError: unknown = null;
        try {
          await entryMode.goLive(
            {
              operationId: randomUUID(),
              confirmation: 'GO LIVE',
              previewToken: preview.previewToken,
            },
            actor,
          );
        } catch (err) {
          thrownError = err;
        }

        assert.ok(thrownError, 'goLive must throw an error');
        assert.ok(thrownError instanceof DomainError, 'thrown error must be DomainError');
        assert.equal(
          (thrownError as DomainError).errorCode,
          ErrorCode.RATE_NOT_CONFIGURED,
          `Expected RATE_NOT_CONFIGURED, got ${(thrownError as DomainError).errorCode}`,
        );
      });
    },
  );

  await t.test(
    'Scenario 2: EGP debt without baseline EGP rate blocks preview and throws RATE_NOT_CONFIGURED on Go Live',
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

        await entryMode.addDebtDraft(
          {
            personName: 'Supplier Cairo',
            direction: 'Borrowed',
            principal: '20000.0000',
            paidAmount: '0.0000',
            currency: 'EGP',
            dueDate: now.toISOString(),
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
        assert.equal(preview.canGoLive, false);
        assert.ok(preview.errors.some((e) => e.path === 'balances.egpPerUsd'));

        let thrownError: unknown = null;
        try {
          await entryMode.goLive(
            {
              operationId: randomUUID(),
              confirmation: 'GO LIVE',
              previewToken: preview.previewToken,
            },
            actor,
          );
        } catch (err) {
          thrownError = err;
        }

        assert.ok(thrownError instanceof DomainError);
        assert.equal((thrownError as DomainError).errorCode, ErrorCode.RATE_NOT_CONFIGURED);
      });
    },
  );

  await t.test(
    'Scenario 3: When EGP baseline rate IS set, preview passes and Go Live sets exchange_settings',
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

        await entryMode.updateDraftBalances(
          {
            usdCash: '1000.0000',
            egpPerUsd: '50.0000',
            startWithoutBot: true,
          },
          actor,
        );

        await entryMode.addEgpLot({ amount: '50000.0000', rateSnapshot: '50.0000' }, actor);

        await entryMode.confirmSection('balances', actor);
        await entryMode.confirmSection('stock', actor);
        await entryMode.confirmSection('debts', actor);
        await entryMode.confirmSection('bills', actor);
        await entryMode.confirmSection('investments', actor);
        await entryMode.confirmSection('bot', actor);

        const preview = await entryMode.preview();
        assert.equal(preview.canGoLive, true);
        assert.equal(preview.errors.length, 0);
        // 50,000 EGP at 50 = 1,000 USD
        assert.equal(preview.breakdown.egpValueUsd, '1000.0000');

        await entryMode.goLive(
          {
            operationId: randomUUID(),
            confirmation: 'GO LIVE',
            previewToken: preview.previewToken,
          },
          actor,
        );

        const rateRow = await app.one<{ egpPerUsd: string }>(
          `SELECT CONVERT(varchar(40), egp_per_usd) AS egpPerUsd FROM dbo.exchange_settings WHERE singleton_key = N'singleton'`,
        );
        assert.ok(rateRow?.egpPerUsd);
        assert.equal(new Decimal(rateRow.egpPerUsd).toFixed(4), '50.0000');
      });
    },
  );
});
