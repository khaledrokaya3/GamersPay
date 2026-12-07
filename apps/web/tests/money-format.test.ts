import assert from 'node:assert/strict';
import test from 'node:test';

test('money display trims only unnecessary zeros and preserves four decimal places', async () => {
  const module = await import('../src/shared/lib/format');
  assert.ok('formatAmount' in module, 'shared money display formatter exists');
  const format = module.formatAmount as (
    value: string | number | null | undefined,
    locale?: string,
    maxDigits?: number,
  ) => string;
  for (const [value, expected] of [
    ['2.0000', '2'],
    ['2.1000', '2.1'],
    ['2.1230', '2.123'],
    ['2.1234', '2.1234'],
    ['0.0001', '0.0001'],
    ['-0.0000', '0'],
    ['-2.1000', '-2.1'],
    ['99999999999999.1234', '99999999999999.1234'],
  ]) {
    assert.equal(format(value, 'en'), expected);
    assert.equal(format(value, 'ar'), expected);
  }
  assert.equal(format('0.000001234500', 'en', 12), '0.0000012345');
  assert.equal(format(null), '—');
  assert.equal(format(undefined), '—');
  assert.equal(format('2.12345'), '2.1235');
});
