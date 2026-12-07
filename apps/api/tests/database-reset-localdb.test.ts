import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { withDisposableLocalDb, type LocalDb } from './helpers/localdb';
import type { Database } from '../src/db/database';
import {
  DatabaseResetService,
  clearUploadFiles,
} from '../src/modules/settings/database-reset.service';

/**
 * End-to-end reset on a disposable LocalDB database: build the schema, add
 * an owner and business rows, run the reset, and prove the database is back
 * to first-install state. Gated like every LocalDB suite — it does NOT run
 * unless RUN_LOCALDB_BOT_TESTS=1 on a Windows host with LocalDB.
 */
test(
  'reset database returns a populated database to first-install state',
  {
    skip: process.env.RUN_LOCALDB_BOT_TESTS !== '1',
    timeout: 240000,
  },
  async () => {
    await withDisposableLocalDb(async (app) => {
      const db = resettableDatabase(app);
      const service = new DatabaseResetService(db);

      // First install, then pollute it with an owner and business data.
      await service.reset({ ipAddress: '127.0.0.1', userAgent: null });
      await app.exec(
        `INSERT INTO users (id, password_hash, created_at, password_changed_at)
         VALUES (@id, N'hash', SYSUTCDATETIME(), SYSUTCDATETIME())`,
        { id: randomUUID() },
      );
      await app.exec(
        `UPDATE wallets SET balance = 42 WHERE asset = N'USD'`,
      );
      await app.exec(
        `UPDATE bookkeeping_state SET initialized_at = SYSUTCDATETIME()`,
      );

      const uploads = mkdtempSync(path.join(tmpdir(), 'mt-reset-uploads-'));
      writeFileSync(path.join(uploads, 'leftover.bin'), 'x');
      try {
        const withUploads = new DatabaseResetService(db, {
          clearUploads: () => clearUploadFiles(uploads),
        });
        await withUploads.reset({ ipAddress: '10.0.0.9', userAgent: null });
        assert.equal(existsSync(path.join(uploads, 'leftover.bin')), false);
      } finally {
        rmSync(uploads, { recursive: true, force: true });
      }

      const users = await app.one<{ count: number }>(`SELECT COUNT(*) AS count FROM users`);
      assert.equal(users?.count, 0, 'owner user must be gone (setup screen returns)');
      const wallets = await app.query<{ asset: string; balance: number }>(
        `SELECT asset, balance FROM wallets`,
      );
      assert.equal(wallets.length, 4);
      for (const wallet of wallets) assert.equal(Number(wallet.balance), 0);
      const state = await app.one<{ initializedAt: Date | null }>(
        `SELECT initialized_at AS initializedAt FROM bookkeeping_state`,
      );
      assert.equal(state?.initializedAt, null, 'entry mode must be un-initialized');
      const audits = await app.query<{ action: string; userId: string | null; ipAddress: string | null }>(
        `SELECT action, user_id AS userId, ip_address AS ipAddress FROM audit_logs`,
      );
      assert.equal(audits.length, 1, 'exactly one audit row survives the reset');
      assert.equal(audits[0]?.action, 'database.reset');
      assert.equal(audits[0]?.userId, null);
      assert.equal(audits[0]?.ipAddress, '10.0.0.9');
    });
  },
);

/** Adapts the single-connection LocalDb bridge to the Database surface the reset service uses. */
function resettableDatabase(app: LocalDb): Database {
  return {
    // Raw-batch semantics, matching production's request.batch(): each
    // batch goes through the bridge as a parameterless SqlCommand, which
    // SqlClient sends as a raw T-SQL batch (sp_executesql is only used when
    // parameters exist). That matters — the schema script's bare
    // BEGIN/COMMIT TRANSACTION batches fail with SQL error 266 under
    // sp_executesql, so this adapter must never route batches through a
    // parameterized query path.
    executeBatchesSequentially: async (batches: readonly string[]) => {
      for (const batch of batches) {
        if (batch.trim()) await app.exec(batch);
      }
    },
    exec: (statement: string, params?: Record<string, never>) => app.exec(statement, params),
    query: (statement: string, params?: Record<string, never>) => app.query(statement, params),
    one: (statement: string, params?: Record<string, never>) => app.one(statement, params),
  } as unknown as Database;
}
