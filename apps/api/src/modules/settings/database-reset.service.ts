import { existsSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { AuditAction } from '../../shared';
import type { Database } from '../../db/database';
import { appendAudit } from '../audit/infrastructure/append-audit';
import type { RequestMeta } from '../auth/domain/auth.repository';

/**
 * Wipes the WEBSITE database only (the Database instance built from
 * DATABASE_URL) and rebuilds it from DATABASE_SCHEMA.sql, returning the site
 * to its first-install state: no owner user, wallets at 0, entry mode
 * un-initialized. The bot database is only ever READ (never written), and
 * only to bookmark the website-side bot sync cursors at the bot's current
 * MAX(id) after a rebuild, so old bot events are never replayed into the
 * fresh website database.
 */

/** Slow hosted SQL servers need far more than the 15s mssql default. */
export const RESET_REQUEST_TIMEOUT_MS = 600_000;
export const RESET_CONNECTION_TIMEOUT_MS = 60_000;

export const DROP_FOREIGN_KEYS_BATCH = `DECLARE @dropFk nvarchar(max) = N'';
SELECT @dropFk += N'ALTER TABLE ' + QUOTENAME(SCHEMA_NAME(t.schema_id)) + N'.'
  + QUOTENAME(t.name) + N' DROP CONSTRAINT ' + QUOTENAME(fk.name) + N';' + CHAR(10)
FROM sys.foreign_keys AS fk
INNER JOIN sys.tables AS t ON t.object_id = fk.parent_object_id;
IF @dropFk <> N'' EXEC sys.sp_executesql @dropFk;`;

export const DROP_TABLES_BATCH = `DECLARE @dropTables nvarchar(max) = N'';
SELECT @dropTables += N'DROP TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.'
  + QUOTENAME(name) + N';' + CHAR(10)
FROM sys.tables;
IF @dropTables <> N'' EXEC sys.sp_executesql @dropTables;`;

/** Splits a T-SQL script into batches on lines containing only GO. */
export function splitSqlBatches(script: string): string[] {
  return script
    .replace(/^\uFEFF/, '')
    .split(/^\s*GO\s*$/im)
    .filter((batch) => batch.trim().length > 0);
}

export function databaseSchemaCandidates(fromDir: string, cwd: string): string[] {
  return [
    // tsx dev (src/modules/settings) and tsc build (dist/modules/settings).
    path.resolve(fromDir, '../../sql/DATABASE_SCHEMA.sql'),
    // Vercel bundle: vercel-runtime.cjs sits in src/, one level above sql/.
    path.resolve(fromDir, '../sql/DATABASE_SCHEMA.sql'),
    // API launched with apps/api as the working directory.
    path.resolve(cwd, 'sql/DATABASE_SCHEMA.sql'),
    // API launched from the repository root.
    path.resolve(cwd, 'apps/api/sql/DATABASE_SCHEMA.sql'),
  ];
}

export async function loadDatabaseSchema(): Promise<string> {
  for (const candidate of databaseSchemaCandidates(__dirname, process.cwd())) {
    if (existsSync(candidate)) return readFile(candidate, 'utf8');
  }
  throw new Error('DATABASE_SCHEMA.sql copy is missing from apps/api/sql');
}

/** Best-effort removal of every uploaded attachment file; never throws. */
export async function clearUploadFiles(
  uploadsDir: string,
  logFailure: (message: string) => void = (message) => console.error(message),
): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(uploadsDir);
  } catch {
    return; // No uploads directory yet — nothing to clear.
  }
  for (const entry of entries) {
    try {
      await rm(path.join(uploadsDir, entry), { recursive: true, force: true });
    } catch (error) {
      logFailure(
        `Reset database: could not delete upload ${entry}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/** Short human label for a batch: its first meaningful (non-comment) line. */
export function sqlBatchLabel(batch: string): string {
  let inBlockComment = false;
  for (const line of batch.split('\n')) {
    let trimmed = line.trim();
    if (inBlockComment) {
      const end = trimmed.indexOf('*/');
      if (end === -1) continue;
      inBlockComment = false;
      trimmed = trimmed.slice(end + 2).trim();
    }
    while (trimmed.startsWith('/*')) {
      const end = trimmed.indexOf('*/', 2);
      if (end === -1) {
        inBlockComment = true;
        trimmed = '';
        break;
      }
      trimmed = trimmed.slice(end + 2).trim();
    }
    if (!trimmed || trimmed.startsWith('--')) continue;
    return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
  }
  return 'empty batch';
}

export interface DatabaseResetDeps {
  loadSchema: () => Promise<string>;
  clearUploads: () => Promise<void>;
  /** Opens the bot database (same factory BotSyncService receives), or null when BOT_DATABASE_URL is not configured. */
  openBot: (() => Promise<Database>) | null;
  logError: (message: string, error?: unknown) => void;
}

export class DatabaseResetService {
  private readonly deps: DatabaseResetDeps;

  constructor(
    private readonly db: Database,
    deps: Partial<DatabaseResetDeps> = {},
  ) {
    this.deps = {
      loadSchema: deps.loadSchema ?? loadDatabaseSchema,
      clearUploads:
        deps.clearUploads ??
        (() => clearUploadFiles(path.resolve(process.cwd(), 'data/uploads'))),
      openBot: deps.openBot ?? null,
      logError:
        deps.logError ??
        ((message, error) => {
          if (error !== undefined) console.error(message, error);
          else console.error(message);
        }),
    };
  }

  async reset(meta: RequestMeta): Promise<void> {
    const schema = await this.deps.loadSchema();
    const batches = [
      DROP_FOREIGN_KEYS_BATCH,
      DROP_TABLES_BATCH,
      ...splitSqlBatches(schema),
    ];
    // One connection for the whole run: the schema script opens a
    // transaction in an early batch and commits it in the last one.
    // Track the running batch so a failure names the exact batch, its
    // first meaningful line, and the original SQL error instead of
    // surfacing as a context-free INTERNAL.
    let currentBatch = 0;
    try {
      await this.db.executeBatchesSequentially(batches, {
        requestTimeoutMs: RESET_REQUEST_TIMEOUT_MS,
        connectionTimeoutMs: RESET_CONNECTION_TIMEOUT_MS,
        onBatchStart: (batchNumber) => {
          currentBatch = batchNumber;
        },
      });
    } catch (error) {
      const batch = batches[currentBatch - 1] ?? '';
      const original = error instanceof Error ? error.message : String(error);
      const message =
        `Database reset failed at batch ${currentBatch} of ${batches.length} ` +
        `(${sqlBatchLabel(batch)}): ${original}`;
      this.deps.logError(message, error);
      throw new Error(message, { cause: error });
    }
    await this.bookmarkBotCursors();
    await this.deps.clearUploads();
    await appendAudit(this.db, {
      action: AuditAction.DatabaseReset,
      userId: null,
      ipAddress: meta.ipAddress,
      metadata: { source: 'settings' },
    });
  }

  /**
   * Points the fresh website-side bot sync cursors at the bot database's
   * current MAX(id) so no pre-reset bot event is ever replayed: the admin
   * sync scans dbo.gearup_admin_events from bot_admin_sync_state.cursor_id
   * regardless of activation (from 0 on a fresh schema it would replay the
   * whole history), and the customer state is bookmarked the same way
   * activation would, while staying inactive with no open import window.
   * The bot database is only READ. Any failure here is logged loudly and
   * never fails the reset itself.
   */
  private async bookmarkBotCursors(): Promise<void> {
    const openBot = this.deps.openBot;
    if (!openBot) {
      this.deps.logError(
        'Reset database: BOT_DATABASE_URL is not configured, so bot sync cursors ' +
          'were left at 0; old bot events may be replayed if a bot database is connected later.',
      );
      return;
    }
    let bot: Database | null = null;
    try {
      bot = await openBot();
      const adminRow = await bot.one<{ maxId: number | string }>(
        `SELECT ISNULL(MAX(id), 0) AS maxId FROM dbo.gearup_admin_events`,
      );
      const customerRow = await bot.one<{ maxId: number | string }>(
        `SELECT ISNULL(MAX(id), 0) AS maxId FROM dbo.integration_events`,
      );
      const adminMax = String(Number(adminRow?.maxId ?? 0));
      const customerMax = String(Number(customerRow?.maxId ?? 0));
      await this.db.exec(
        `UPDATE dbo.bot_admin_sync_state
         SET cursor_id = @adminMax, bootstrapped = 1, last_error = NULL
         WHERE id = 1`,
        { adminMax },
      );
      await this.db.exec(
        `UPDATE dbo.bot_integration_state SET cursor_id = @customerMax WHERE id = 1`,
        { customerMax },
      );
    } catch (error) {
      this.deps.logError(
        'Reset database: FAILED to bookmark bot sync cursors at the current bot MAX(id). ' +
          'Old bot events may be replayed into the fresh website database on the next bot sync.',
        error,
      );
    } finally {
      if (bot) {
        try {
          await bot.close();
        } catch {
          // Closing the one-off bot connection must not mask the reset.
        }
      }
    }
  }
}
