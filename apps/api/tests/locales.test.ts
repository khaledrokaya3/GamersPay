import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

type Messages = { [key: string]: string | Messages };
function flatten(messages: Messages, prefix = ''): Record<string, string> {
  return Object.fromEntries(
    Object.entries(messages).flatMap(([key, value]) =>
      typeof value === 'string'
        ? [[prefix + key, value]]
        : Object.entries(flatten(value, prefix + key + '.')),
    ),
  );
}
const en = JSON.parse(
  readFileSync(new URL('../../web/src/locales/en.json', import.meta.url), 'utf8'),
);
const ar = JSON.parse(
  readFileSync(new URL('../../web/src/locales/ar.json', import.meta.url), 'utf8'),
);

test('commerce translations preserve every key, interpolation and Arabic characters', () => {
  const english = flatten(en.commerce);
  const arabic = flatten(ar.commerce);
  assert.deepEqual(Object.keys(arabic).sort(), Object.keys(english).sort());
  for (const [key, value] of Object.entries(arabic)) {
    assert.match(value, /[\u0600-\u06ff]/, key);
    assert.doesNotMatch(value, /\?{2,}/, key);
    assert.deepEqual(
      (value.match(/\{\{[^}]+\}\}/g) ?? []).sort(),
      (english[key]!.match(/\{\{[^}]+\}\}/g) ?? []).sort(),
      key,
    );
  }
});

test('new financial error translations survive Windows encoding', () => {
  for (const key of [
    'INSUFFICIENT_BALANCE',
    'RATE_NOT_CONFIGURED',
    'PRICE_CHANGED',
    'IDEMPOTENCY_CONFLICT',
    'CURRENCY_MISMATCH',
    'GENERATED_TRANSACTION_IMMUTABLE',
    'BOOKKEEPING_SETUP_REQUIRED',
    'BOOKKEEPING_ALREADY_INITIALIZED',
    'CONFLICT',
  ]) {
    assert.match(ar.errors[key], /[\u0600-\u06ff]/, key);
    assert.doesNotMatch(ar.errors[key], /\?{2,}/, key);
  }
});
