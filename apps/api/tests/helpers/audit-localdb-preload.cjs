// Test-only bridge: reuse the existing SQL suites with Windows-integrated LocalDB.
require('tsx/cjs');
const { Database } = require('../../src/db/database.ts');
const { LocalDb } = require('./localdb.ts');

const name = process.env.AUDIT_LOCALDB_NAME;
if (
  process.env.RUN_LOCALDB_BOT_TESTS !== '1' ||
  !/^MoneyTracker_gearup_[a-f0-9]{16}_app_test$/.test(name || '')
) {
  throw new Error('Explicit disposable LocalDB audit configuration required');
}
const expected = `sqlserver://audit-local-only;database=${name}`;
if (process.env.TEST_DATABASE_URL !== expected) throw new Error('Unexpected test database URL');
Database.connect = async (url) => {
  if (url !== expected) throw new Error('Audit bridge refuses non-disposable connections');
  return new LocalDb(name).asDatabase();
};
