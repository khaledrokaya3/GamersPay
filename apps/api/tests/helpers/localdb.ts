import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import type { Database, Sql, SqlValue } from '../../src/db/database.js';

const safeName = /^MoneyTracker_gearup_[a-f0-9]{16}_(app|bot)_test$/;

function validateDisposableName(name: string): void {
  if (!safeName.test(name)) throw new Error('Unsafe disposable database name');
}

/** Test-only integrated-auth adapter. It never reads application connection strings. */
export class LocalDb implements Sql {
  private readonly child: ChildProcessWithoutNullStreams;
  private sequence = 0;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private stderr = '';

  constructor(private readonly name: string) {
    if (name !== 'master' && !safeName.test(name)) throw new Error('Unsafe LocalDB name');
    this.child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        resolve(__dirname, 'localdb-rpc.ps1'),
        '-DatabaseName',
        name,
      ],
      { windowsHide: true, stdio: 'pipe' },
    );
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderr += chunk.toString();
    });
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      try {
        const reply = JSON.parse(line, (_key, value: unknown) =>
          typeof value === 'object' && value !== null && '$date' in value
            ? new Date(String(value.$date))
            : value,
        ) as { id: number; result: unknown; error?: string };
        const pending = this.pending.get(reply.id);
        this.pending.delete(reply.id);
        if (reply.error) pending?.reject(new Error(reply.error));
        else pending?.resolve(reply.result);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
    this.child.on('error', (error) => this.fail(error));
    this.child.on('exit', (code) =>
      this.fail(new Error(`LocalDB bridge exited (${code}): ${this.stderr}`)),
    );
  }

  private fail(error: Error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
  private request(
    action: string,
    statement = '',
    params: Record<string, SqlValue> = {},
  ): Promise<unknown> {
    const id = ++this.sequence;
    const values = Object.fromEntries(
      Object.entries(params).map(([key, value]) => [
        key,
        { kind: value === null ? 'null' : value instanceof Date ? 'date' : typeof value, value },
      ]),
    );
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(
        `${JSON.stringify({ id, action, statement, params: values })}\n`,
        (error) => {
          if (error) {
            this.pending.delete(id);
            reject(error);
          }
        },
      );
    });
  }
  async query<T>(statement: string, params: Record<string, SqlValue> = {}): Promise<T[]> {
    const rows = (await this.request('query', statement, params)) as Record<string, unknown>[];
    return (rows ?? []).map(
      (row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key.replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase()),
            value,
          ]),
        ) as T,
    );
  }
  async one<T>(statement: string, params?: Record<string, SqlValue>): Promise<T | null> {
    return (await this.query<T>(statement, params))[0] ?? null;
  }
  async exec(statement: string, params?: Record<string, SqlValue>): Promise<number> {
    return Number(await this.request('exec', statement, params));
  }
  async transaction<T>(run: (sql: Sql) => Promise<T>): Promise<T> {
    const tx = new LocalDb(this.name);
    try {
      await tx.request('begin');
      try {
        const result = await run(tx);
        await tx.request('commit');
        return result;
      } catch (error) {
        await tx.request('rollback');
        throw error;
      }
    } finally {
      await tx.close();
    }
  }
  asDatabase(): Database {
    return new Proxy(this as unknown as Database, {
      get(target, prop, receiver) {
        if (prop === 'close') {
          return async () => {};
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }
  async close(): Promise<void> {
    if (this.child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      this.child.once('exit', () => resolve());
      this.child.stdin.end();
    });
  }
}

export async function withDisposableLocalDb(
  run: (app: LocalDb, bot: LocalDb, openBot: () => Promise<Database>) => Promise<void>,
): Promise<void> {
  if (process.env.RUN_LOCALDB_BOT_TESTS !== '1')
    throw new Error('Explicit RUN_LOCALDB_BOT_TESTS=1 required');
  const suffix = randomBytes(8).toString('hex');
  const appName = `MoneyTracker_gearup_${suffix}_app_test`,
    botName = `MoneyTracker_gearup_${suffix}_bot_test`;
  const master = new LocalDb('master');
  const created: string[] = [];
  let app: LocalDb | undefined, bot: LocalDb | undefined;
  try {
    for (const name of [appName, botName]) {
      if (!safeName.test(name)) throw new Error('Unsafe database name');
      await master.exec(`CREATE DATABASE [${name}]`);
      created.push(name);
    }
    app = new LocalDb(appName);
    bot = new LocalDb(botName);
    await run(app, bot, async () => bot!.asDatabase());
  } finally {
    await app?.close();
    await bot?.close();
    try {
      for (const name of created.reverse()) {
        validateDisposableName(name);
        await master.exec(
          `ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]`,
        );
      }
    } finally {
      await master.close();
    }
  }
}
