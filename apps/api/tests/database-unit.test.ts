import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDatabaseUrl } from '../src/db/database.js';

test('parses sqlserver URI connection strings', () => {
  const config = parseDatabaseUrl(
    'sqlserver://db.example.test:1444;database=moneytracker;user=owner;password={secret};encrypt=true;trustServerCertificate=true',
  );

  assert.equal(config.server, 'db.example.test');
  assert.equal(config.port, 1444);
  assert.equal(config.database, 'moneytracker');
  assert.equal(config.user, 'owner');
  assert.equal(config.password, 'secret');
  assert.equal(config.options?.encrypt, true);
  assert.equal(config.options?.trustServerCertificate, true);
});

test('parses ADO SQL Server connection strings', () => {
  const config = parseDatabaseUrl(
    'Server=db.example.test,1445; Database=moneytracker; User Id=owner; Password="secret"; Encrypt=True; TrustServerCertificate=True;',
  );

  assert.equal(config.server, 'db.example.test');
  assert.equal(config.port, 1445);
  assert.equal(config.database, 'moneytracker');
  assert.equal(config.user, 'owner');
  assert.equal(config.password, 'secret');
  assert.equal(config.options?.encrypt, true);
  assert.equal(config.options?.trustServerCertificate, true);
});
