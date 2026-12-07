import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import type { Database } from '../src/db/database';
import { DomainError } from '../src/shared-kernel/domain-error';
import type { AuthRepository } from '../src/modules/auth/domain/auth.repository';
import type { PasswordHasher } from '../src/modules/auth/domain/password-hasher';
import { ResetDatabaseUseCase } from '../src/modules/settings/application/reset-database.use-case';
import {
  DROP_FOREIGN_KEYS_BATCH,
  DROP_TABLES_BATCH,
  DatabaseResetService,
  RESET_CONNECTION_TIMEOUT_MS,
  RESET_REQUEST_TIMEOUT_MS,
  splitSqlBatches,
  sqlBatchLabel,
} from '../src/modules/settings/database-reset.service';

const meta = { ipAddress: '127.0.0.1', userAgent: null };

test('splitSqlBatches splits only on lines containing only GO', () => {
  const script = [
    'SELECT 1;',
    'GO',
    'SELECT 2;',
    '  go  ',
    'SELECT N\'GO\';', // GO inside a statement line is not a separator
    'SELECT 3;',
    'GO',
    '',
  ].join('\n');
  const batches = splitSqlBatches(script);
  assert.equal(batches.length, 3);
  assert.match(batches[0]!, /SELECT 1;/);
  assert.match(batches[1]!, /SELECT 2;/);
  assert.match(batches[2]!, /SELECT N'GO';/);
  assert.match(batches[2]!, /SELECT 3;/);
});

test('splitSqlBatches strips a BOM and drops empty batches', () => {
  const batches = splitSqlBatches('\uFEFFSELECT 1;\nGO\n\nGO\nSELECT 2;');
  assert.equal(batches.length, 2);
  assert.equal(batches[0]?.trim(), 'SELECT 1;');
  assert.equal(batches[1]?.trim(), 'SELECT 2;');
});

test('the shipped schema copy is byte-identical to docs/DATABASE_SCHEMA.sql', () => {
  const docs = readFileSync(resolve(__dirname, '../../../docs/DATABASE_SCHEMA.sql'));
  const copy = readFileSync(resolve(__dirname, '../sql/DATABASE_SCHEMA.sql'));
  assert.ok(docs.equals(copy), 'apps/api/sql/DATABASE_SCHEMA.sql drifted from docs/DATABASE_SCHEMA.sql');
});

function fakeAuth(verifyResult: boolean): { auth: AuthRepository; hasher: PasswordHasher } {
  const auth = {
    findOwner: async () => ({ id: 'owner-1', passwordHash: 'stored-hash' }),
  } as unknown as AuthRepository;
  const hasher = {
    hash: async () => 'unused',
    verify: async () => verifyResult,
  } as unknown as PasswordHasher;
  return { auth, hasher };
}

test('wrong password performs no reset and no database calls', async () => {
  let resetCalls = 0;
  const resetService = {
    reset: async () => {
      resetCalls += 1;
    },
  } as unknown as DatabaseResetService;
  const { auth, hasher } = fakeAuth(false);
  const useCase = new ResetDatabaseUseCase(auth, hasher, resetService);
  await assert.rejects(
    () => useCase.execute('owner-1', '87654321', meta),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.errorCode, 'AUTH_CURRENT_PASSWORD_INVALID');
      assert.equal(error.statusCode, 401);
      return true;
    },
  );
  assert.equal(resetCalls, 0);
});

test('reset drops foreign keys, drops tables, replays schema batches in order, clears uploads, then writes one audit row', async () => {
  const calls: string[] = [];
  const batchesSeen: string[][] = [];
  const optionsSeen: Array<{ requestTimeoutMs?: number; connectionTimeoutMs?: number }> = [];
  const fakeDb = {
    executeBatchesSequentially: async (
      batches: readonly string[],
      options: { requestTimeoutMs?: number; connectionTimeoutMs?: number } = {},
    ) => {
      calls.push('script');
      batchesSeen.push([...batches]);
      optionsSeen.push(options);
    },
    exec: async (statement: string, params: Record<string, unknown> = {}) => {
      calls.push('exec');
      assert.match(statement, /INSERT INTO audit_logs/);
      assert.equal(params.action, 'database.reset');
      assert.equal(params.userId, null);
      assert.equal(params.ipAddress, '127.0.0.1');
      return 1;
    },
  } as unknown as Database;
  const service = new DatabaseResetService(fakeDb, {
    loadSchema: async () => 'CREATE TABLE a (id int);\nGO\nCREATE TABLE b (id int);\nGO\n',
    clearUploads: async () => {
      calls.push('uploads');
    },
    logError: () => {},
  });
  await service.reset(meta);
  assert.deepEqual(calls, ['script', 'uploads', 'exec']);
  assert.equal(batchesSeen.length, 1);
  const batches = batchesSeen[0]!;
  assert.equal(batches.length, 4);
  assert.equal(batches[0], DROP_FOREIGN_KEYS_BATCH);
  assert.equal(batches[1], DROP_TABLES_BATCH);
  assert.match(batches[2]!, /CREATE TABLE a/);
  assert.match(batches[3]!, /CREATE TABLE b/);
  assert.match(DROP_FOREIGN_KEYS_BATCH, /sys\.foreign_keys/);
  assert.match(DROP_TABLES_BATCH, /sys\.tables/);
  // The reset pool must not run with the 15s mssql request-timeout default.
  assert.equal(optionsSeen[0]?.requestTimeoutMs, RESET_REQUEST_TIMEOUT_MS);
  assert.equal(RESET_REQUEST_TIMEOUT_MS, 600_000);
  assert.equal(optionsSeen[0]?.connectionTimeoutMs, RESET_CONNECTION_TIMEOUT_MS);
  assert.equal(RESET_CONNECTION_TIMEOUT_MS, 60_000);
});

test('sqlBatchLabel returns the first meaningful line, skipping comments', () => {
  assert.equal(sqlBatchLabel('\n-- a note\n\nCREATE TABLE a (id int);'), 'CREATE TABLE a (id int);');
  assert.equal(
    sqlBatchLabel('/*\n  header comment\n*/\nSET ANSI_NULLS ON;'),
    'SET ANSI_NULLS ON;',
  );
  assert.equal(sqlBatchLabel('/* one-liner */ BEGIN TRANSACTION;'), 'BEGIN TRANSACTION;');
  assert.equal(sqlBatchLabel('   \n -- only comments\n'), 'empty batch');
});

test('a failing batch aborts the reset with the batch number, its label, and the SQL error', async () => {
  const logged: string[] = [];
  const fakeDb = {
    executeBatchesSequentially: async (
      batches: readonly string[],
      options: { onBatchStart?: (batchNumber: number, batch: string) => void } = {},
    ) => {
      for (const [index, batch] of batches.entries()) {
        options.onBatchStart?.(index + 1, batch);
        if (index + 1 === 3) throw new Error("Invalid object name 'dbo.widgets'.");
      }
    },
    exec: async () => {
      throw new Error('exec must not run after a failed script');
    },
  } as unknown as Database;
  const service = new DatabaseResetService(fakeDb, {
    loadSchema: async () => 'CREATE TABLE a (id int);\nGO\nCREATE TABLE b (id int);\nGO\n',
    clearUploads: async () => {
      throw new Error('uploads must not run after a failed script');
    },
    logError: (message) => {
      logged.push(message);
    },
  });
  await assert.rejects(
    () => service.reset(meta),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /batch 3 of 4/);
      assert.match(error.message, /CREATE TABLE a \(id int\);/);
      assert.match(error.message, /Invalid object name 'dbo\.widgets'\./);
      return true;
    },
  );
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /batch 3 of 4/);
});

interface ExecCall {
  statement: string;
  params: Record<string, unknown>;
}

function fakeWebsiteDb(execCalls: ExecCall[]): Database {
  return {
    executeBatchesSequentially: async () => {},
    exec: async (statement: string, params: Record<string, unknown> = {}) => {
      execCalls.push({ statement, params });
      return 1;
    },
  } as unknown as Database;
}

test('reset bookmarks bot sync cursors at the bot MAX(id) values after the rebuild', async () => {
  const execCalls: ExecCall[] = [];
  let botClosed = false;
  const fakeBot = {
    one: async (statement: string) => {
      if (/gearup_admin_events/.test(statement)) return { maxId: 43 };
      if (/integration_events/.test(statement)) return { maxId: 128 };
      throw new Error(`unexpected bot query: ${statement}`);
    },
    close: async () => {
      botClosed = true;
    },
  } as unknown as Database;
  const service = new DatabaseResetService(fakeWebsiteDb(execCalls), {
    loadSchema: async () => 'CREATE TABLE a (id int);\nGO\n',
    clearUploads: async () => {},
    openBot: async () => fakeBot,
    logError: () => {
      throw new Error('nothing should be logged on the happy path');
    },
  });
  await service.reset(meta);
  const adminUpdate = execCalls.find((call) => /bot_admin_sync_state/.test(call.statement));
  assert.ok(adminUpdate, 'bot_admin_sync_state must be bookmarked');
  assert.match(adminUpdate.statement, /cursor_id = @adminMax/);
  assert.match(adminUpdate.statement, /bootstrapped = 1/);
  assert.match(adminUpdate.statement, /last_error = NULL/);
  assert.equal(adminUpdate.params.adminMax, '43');
  const customerUpdate = execCalls.find((call) => /bot_integration_state/.test(call.statement));
  assert.ok(customerUpdate, 'bot_integration_state must be bookmarked');
  assert.match(customerUpdate.statement, /cursor_id = @customerMax/);
  assert.doesNotMatch(customerUpdate.statement, /active = 1/);
  assert.equal(customerUpdate.params.customerMax, '128');
  assert.equal(botClosed, true);
  // The audit row is still written, after the bookmarks.
  const audit = execCalls.find((call) => /INSERT INTO audit_logs/.test(call.statement));
  assert.ok(audit);
  assert.ok(execCalls.indexOf(audit) > execCalls.indexOf(customerUpdate));
});

test('reset still succeeds when the bot bookmark read fails, and logs it loudly', async () => {
  const execCalls: ExecCall[] = [];
  const logged: string[] = [];
  const fakeBot = {
    one: async () => {
      throw new Error('bot database unreachable');
    },
    close: async () => {},
  } as unknown as Database;
  const service = new DatabaseResetService(fakeWebsiteDb(execCalls), {
    loadSchema: async () => 'CREATE TABLE a (id int);\nGO\n',
    clearUploads: async () => {},
    openBot: async () => fakeBot,
    logError: (message) => {
      logged.push(message);
    },
  });
  await service.reset(meta);
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /FAILED to bookmark bot sync cursors/);
  assert.equal(
    execCalls.some((call) => /bot_admin_sync_state|bot_integration_state/.test(call.statement)),
    false,
  );
  assert.ok(execCalls.some((call) => /INSERT INTO audit_logs/.test(call.statement)));
});

test('reset succeeds with no bot database configured and warns that cursors stay at 0', async () => {
  const execCalls: ExecCall[] = [];
  const logged: string[] = [];
  const service = new DatabaseResetService(fakeWebsiteDb(execCalls), {
    loadSchema: async () => 'CREATE TABLE a (id int);\nGO\n',
    clearUploads: async () => {},
    logError: (message) => {
      logged.push(message);
    },
  });
  await service.reset(meta);
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /BOT_DATABASE_URL is not configured/);
  assert.ok(execCalls.some((call) => /INSERT INTO audit_logs/.test(call.statement)));
});

test('correct password delegates to the reset service exactly once', async () => {
  let resetCalls = 0;
  const resetService = {
    reset: async () => {
      resetCalls += 1;
    },
  } as unknown as DatabaseResetService;
  const { auth, hasher } = fakeAuth(true);
  const useCase = new ResetDatabaseUseCase(auth, hasher, resetService);
  await useCase.execute('owner-1', '12345678', meta);
  assert.equal(resetCalls, 1);
});
