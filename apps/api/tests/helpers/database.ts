import net from 'net';
import { execSync } from 'child_process';
import { Database, type Sql } from '../../src/db/database.js';

let proxyServer: net.Server | null = null;

export function getTestDatabaseUrl(): string {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) {
    throw new Error('TEST_DATABASE_URL environment variable is required');
  }
  if (process.env.DATABASE_URL && testUrl === process.env.DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL must not equal DATABASE_URL');
  }
  const dbMatch = /database=([^;]+)/i.exec(testUrl);
  const dbName = dbMatch?.[1];
  if (!dbName || !dbName.endsWith('_test')) {
    throw new Error('TEST_DATABASE_URL database name must end with _test');
  }
  return testUrl;
}

async function checkPort(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(500);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => {
      resolve(false);
    });
    socket.connect(port, host);
  });
}

export async function ensureLocalDbProxy(testUrl: string): Promise<void> {
  if (!testUrl.includes('14333')) return;
  const isOpen = await checkPort(14333, '127.0.0.1');
  if (isOpen) return;

  try {
    execSync('sqllocaldb start MSSQLLocalDB', { stdio: 'pipe' });
  } catch {
    // Already running or non-localdb
  }

  const info = execSync('sqllocaldb info MSSQLLocalDB').toString();
  const match = /Instance pipe name:\s*np:(.*)/i.exec(info);
  if (!match?.[1]) {
    throw new Error('Could not find LocalDB pipe');
  }
  const pipe = match[1].trim();

  await new Promise<void>((resolve, reject) => {
    const server = net.createServer((socket) => {
      const pipeSocket = net.connect(pipe);
      socket.pipe(pipeSocket);
      pipeSocket.pipe(socket);
      socket.on('error', () => {});
      pipeSocket.on('error', () => {});
    });
    server.on('error', reject);
    server.listen(14333, '127.0.0.1', () => {
      server.unref();
      proxyServer = server;
      resolve();
    });
  });
}

export async function withTestDatabase(run: (db: Database) => Promise<void>): Promise<void> {
  const url = getTestDatabaseUrl();
  await ensureLocalDbProxy(url);
  const db = await Database.connect(url);
  try {
    await run(db);
  } finally {
    await db.close();
  }
}

export async function cleanDatabase(db: Sql): Promise<void> {
  await db.exec(`
    DELETE FROM dbo.order_payment_refunds;
    DELETE FROM dbo.order_adjustments;
    DELETE FROM dbo.egp_allocations;
    DELETE FROM dbo.wallet_entries;
    DELETE FROM dbo.order_line_pins;
    DELETE FROM dbo.order_lines;
    DELETE FROM dbo.debt_payments;
    DELETE FROM dbo.debts;
    DELETE FROM dbo.order_payments;
    DELETE FROM dbo.pins;
    DELETE FROM dbo.purchase_batches;
    DELETE FROM dbo.attachments;
    DELETE FROM dbo.transactions;
    DELETE FROM dbo.orders;
    DELETE FROM dbo.game_images;
    DELETE FROM dbo.products;
    DELETE FROM dbo.subcategories;
    DELETE FROM dbo.games;
    DELETE FROM dbo.audit_logs;
    DELETE FROM dbo.contacts;
    DELETE FROM dbo.financial_operations;

    IF NOT EXISTS (SELECT 1 FROM dbo.users WHERE id = '00000000-0000-0000-0000-000000000001')
    BEGIN
      INSERT INTO dbo.users (id, singleton_key, password_hash, created_at, password_changed_at)
      VALUES ('00000000-0000-0000-0000-000000000001', 'owner_test', 'hash', SYSUTCDATETIME(), SYSUTCDATETIME());
    END;

    UPDATE dbo.wallets SET balance = 0, usd_per_unit = NULL, version = 1, updated_at = SYSUTCDATETIME();
    UPDATE dbo.exchange_settings SET egp_per_usd = NULL, version = 1, updated_at = SYSUTCDATETIME();
    UPDATE dbo.bookkeeping_state SET initialized_at = NULL;
  `);
}

export function closeTestProxy(): void {
  if (proxyServer) {
    proxyServer.close();
    proxyServer = null;
  }
}
