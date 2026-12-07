import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

// Defect 2: investment_events.operation_id is nvarchar(64) UNIQUE, but both
// gold repricing paths (setGoldPrice and syncGoldPricesFromIsagha) wrote
// 'gold-price:{priceId}:{investmentId}' — 84 chars — so setting a price 500'd
// whenever an active digital position existed for the karat. The behavioural
// regression lives in tests/test-round-6-localdb.test.ts; this pins the
// generated id source so the over-length template cannot come back.
test('gold repricing events use a fresh UUID operation id, never the 84-char template', () => {
  const source = readFileSync(
    resolve(__dirname, '../src/modules/investments/investments.service.ts'),
    'utf8',
  );
  assert.ok(
    !source.includes('`gold-price:${'),
    "the 'gold-price:{uuid}:{uuid}' operation id template (84 chars) must not be used",
  );
  const eventInserts = source.match(/opId: randomUUID\(\)/g) ?? [];
  assert.ok(
    eventInserts.length >= 2,
    'both gold repricing paths must insert their event with opId: randomUUID() (36 chars)',
  );
});
