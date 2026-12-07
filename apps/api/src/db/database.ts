import sql, { type ConnectionPool, type Request, type Transaction } from 'mssql';

export type SqlValue = string | number | boolean | Date | null;

export interface Sql {
  query<T>(statement: string, params?: Record<string, SqlValue>): Promise<T[]>;
  one<T>(statement: string, params?: Record<string, SqlValue>): Promise<T | null>;
  exec(statement: string, params?: Record<string, SqlValue>): Promise<number>;
}

export interface ExecuteBatchesOptions {
  /** Per-request timeout for every batch (mssql default is only 15s). */
  requestTimeoutMs?: number;
  /** Timeout for opening the dedicated pool connection. */
  connectionTimeoutMs?: number;
  /** Called with the 1-based batch number right before a batch executes. */
  onBatchStart?: (batchNumber: number, batch: string) => void;
}

export class Database implements Sql {
  private constructor(
    private readonly pool: ConnectionPool,
    private readonly config: sql.config,
  ) {}

  static async connect(databaseUrl: string): Promise<Database> {
    const config = parseDatabaseUrl(databaseUrl);
    const pool = new sql.ConnectionPool(config);
    await pool.connect();
    return new Database(pool, config);
  }

  async close(): Promise<void> {
    await this.pool.close();
  }

  query<T>(statement: string, params: Record<string, SqlValue> = {}): Promise<T[]> {
    return runQuery<T>(this.pool.request(), statement, params);
  }

  async one<T>(statement: string, params: Record<string, SqlValue> = {}): Promise<T | null> {
    const rows = await this.query<T>(statement, params);
    return rows[0] ?? null;
  }

  async exec(statement: string, params: Record<string, SqlValue> = {}): Promise<number> {
    const request = bind(this.pool.request(), params);
    const result = await request.query(statement);
    return result.rowsAffected.reduce((sum, count) => sum + count, 0);
  }

  /**
   * Runs SQL batches one after another on a single pooled connection
   * (dedicated max-1 pool over the same config). Session state set by an
   * early batch (SET options, BEGIN TRANSACTION) therefore applies to every
   * later batch. Used by the database reset, which replays
   * DATABASE_SCHEMA.sql whose batches share one transaction.
   *
   * `options.onBatchStart` fires with the 1-based batch number (position in
   * the array, empty batches included) right before each non-empty batch
   * runs, so a caller can attribute a failure to the exact batch.
   * `options.requestTimeoutMs` / `options.connectionTimeoutMs` override the
   * mssql defaults (15s request timeout) for this dedicated pool only.
   *
   * Batches are sent with `request.batch()` (a raw tedious SQLBatch), NOT
   * `request.query()`: query() wraps the SQL in sp_executesql, and SQL
   * Server forbids a sp_executesql batch that changes @@TRANCOUNT
   * (error 266, "Transaction count after EXECUTE indicates a mismatching
   * number of BEGIN and COMMIT statements"). DATABASE_SCHEMA.sql relies on
   * bare BEGIN/COMMIT TRANSACTION batches, so it can only be replayed as
   * raw batches, exactly like SSMS sends it. These batches take no
   * parameters, so the raw send changes nothing else.
   */
  async executeBatchesSequentially(
    batches: readonly string[],
    options: ExecuteBatchesOptions = {},
  ): Promise<void> {
    const pool = new sql.ConnectionPool({
      ...this.config,
      ...(options.requestTimeoutMs !== undefined
        ? { requestTimeout: options.requestTimeoutMs }
        : {}),
      ...(options.connectionTimeoutMs !== undefined
        ? { connectionTimeout: options.connectionTimeoutMs }
        : {}),
      pool: { max: 1, min: 0, idleTimeoutMillis: 30_000 },
    });
    await pool.connect();
    try {
      for (const [index, batch] of batches.entries()) {
        if (!batch.trim()) continue;
        options.onBatchStart?.(index + 1, batch);
        await pool.request().batch(batch);
      }
    } finally {
      await pool.close();
    }
  }

  async transaction<T>(run: (db: Sql) => Promise<T>): Promise<T> {
    const tx = new sql.Transaction(this.pool);
    await tx.begin();
    try {
      const result = await run(requestSql(tx));
      await tx.commit();
      return result;
    } catch (error) {
      try {
        await tx.rollback();
      } catch {
        // Rollback error (e.g. if connection closed) should not mask original error
      }
      throw error;
    }
  }
}

export function inList(
  prefix: string,
  values: string[],
): { clause: string; params: Record<string, string> } {
  const params: Record<string, string> = {};
  const names = values.map((value, index) => {
    const key = `${prefix}${index}`;
    params[key] = value;
    return `@${key}`;
  });
  return { clause: names.length > 0 ? names.join(', ') : 'NULL', params };
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'number' in error &&
    (error.number === 2627 || error.number === 2601)
  );
}

function requestSql(tx: Transaction): Sql {
  let queue = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => {},
      () => {},
    );
    return next;
  };

  return {
    query: (statement, params) => enqueue(() => runQuery(tx.request(), statement, params ?? {})),
    async one<T>(statement: string, params?: Record<string, SqlValue>) {
      return enqueue(async () => {
        const rows = await runQuery<T>(tx.request(), statement, params ?? {});
        return rows[0] ?? null;
      });
    },
    async exec(statement, params) {
      return enqueue(async () => {
        const request = bind(tx.request(), params ?? {});
        const result = await request.query(statement);
        return result.rowsAffected.reduce((sum: number, count: number) => sum + count, 0);
      });
    },
  };
}

async function runQuery<T>(
  request: Request,
  statement: string,
  params: Record<string, SqlValue>,
): Promise<T[]> {
  const result = await bind(request, params).query(statement);
  return ((result.recordset ?? []) as Record<string, unknown>[]).map((row) => mapRow(row) as T);
}

function bind(request: Request, params: Record<string, SqlValue>): Request {
  for (const [key, value] of Object.entries(params)) {
    if (value === null) request.input(key, sql.NVarChar, null);
    else if (value instanceof Date) request.input(key, sql.DateTime2, value);
    else if (typeof value === 'boolean') request.input(key, sql.Bit, value);
    else if (typeof value === 'number') request.input(key, sql.Int, value);
    else request.input(key, sql.NVarChar(sql.MAX), value);
  }
  return request;
}

function mapRow(row: Record<string, unknown>): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    mapped[toCamel(key)] = value;
  }
  return mapped;
}

function toCamel(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase());
}

export function parseDatabaseUrl(url: string): sql.config {
  const uri = /^sqlserver:\/\/([^:;]+)(?::(\d+))?(?:;(.*))?$/i.exec(url);
  const settings = new Map<string, string>();
  let server = '';
  let port = 1433;
  if (uri?.[1]) {
    server = uri[1];
    port = Number(uri[2] ?? 1433);
    addSettings(settings, uri[3]);
  } else {
    addSettings(settings, url);
    const serverValue = settings.get('server') ?? settings.get('data source');
    if (serverValue) {
      const serverMatch = /^(.+?)(?:,(\d+))?$/.exec(serverValue);
      server = serverMatch?.[1] ?? '';
      port = Number(serverMatch?.[2] ?? 1433);
    }
  }
  if (!server) throw new Error('Database connection string must include a SQL Server host');
  let password = settings.get('password') ?? '';
  password = unwrapConnectionValue(password);
  return {
    server,
    port,
    database: settings.get('database') ?? settings.get('initial catalog') ?? '',
    user: settings.get('user') ?? settings.get('user id') ?? '',
    password,
    options: {
      encrypt: settings.get('encrypt')?.toLowerCase() !== 'false',
      trustServerCertificate:
        settings.get('trustservercertificate')?.toLowerCase() === 'true' ||
        settings.get('trust server certificate')?.toLowerCase() === 'true',
    },
  };
}

function addSettings(settings: Map<string, string>, value: string | undefined): void {
  for (const part of (value ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const setting = unwrapConnectionValue(part.slice(eq + 1).trim());
    if (key) settings.set(key, setting);
  }
}

function unwrapConnectionValue(value: string): string {
  if (
    (value.startsWith('{') && value.endsWith('}')) ||
    (value.startsWith('"') && value.endsWith('"'))
  ) {
    return value.slice(1, -1);
  }
  return value;
}
