import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { withDisposableLocalDb } from './helpers/localdb';

// Never reads .env or connects to a configured application/bot database.
async function main() {
  await withDisposableLocalDb(async (app) => {
    const schema = await readFile(resolve(__dirname, '../../../docs/DATABASE_SCHEMA.sql'), 'utf8');
    for (const batch of schema.replace(/^\uFEFF/, '').split(/^\s*GO\s*$/im)) {
      if (batch.trim()) await app.exec(batch);
    }
    const row = await app.one<{ name: string }>('SELECT DB_NAME() AS name');
    if (!row || !/^MoneyTracker_gearup_[a-f0-9]{16}_app_test$/.test(row.name)) {
      throw new Error('Disposable database identity check failed');
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      AUDIT_LOCALDB_NAME: row.name,
      TEST_DATABASE_URL: `sqlserver://audit-local-only;database=${row.name}`,
    };
    delete env.DATABASE_URL;
    delete env.BOT_DATABASE_URL;
    const requested = process.argv.slice(2);
    const allowed = new Set(['audit-commerce-20261028.test.ts']);
    if (requested.some((file) => !allowed.has(file))) throw new Error('Unknown audit suite');
    const files = requested.length
      ? requested.map((file) => `tests/${file}`)
      : [
          'tests/catalog.test.ts',
          'tests/orders.test.ts',
          'tests/settlement.test.ts',
          'tests/wallets.test.ts',
          'tests/cancellation.test.ts',
        ];
    const code = await new Promise<number>((resolveCode, reject) => {
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          '--require',
          resolve(__dirname, 'helpers/audit-localdb-preload.cjs'),
          '--test',
          '--test-concurrency=1',
          ...files,
        ],
        { cwd: resolve(__dirname, '..'), env, windowsHide: true, stdio: 'inherit' },
      );
      child.once('error', reject);
      child.once('exit', (exitCode) => resolveCode(exitCode ?? 1));
    });
    process.exitCode = code;
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
