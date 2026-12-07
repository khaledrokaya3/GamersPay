import test from 'node:test';
import assert from 'node:assert/strict';
import { financialDateForDay, localCalendarDate } from '../../web/src/shared/lib/format';

test('today payments use the current instant even before local noon', () => {
  const morning = new Date(2026, 9, 26, 8, 15);
  assert.equal(
    financialDateForDay(localCalendarDate(morning), undefined, morning),
    morning.toISOString(),
  );
});

test('past calendar days use local midnight rather than the next UTC calendar day', () => {
  const now = new Date(2026, 9, 26, 8);
  assert.equal(
    financialDateForDay('2026-10-25', undefined, now),
    new Date(2026, 9, 25).toISOString(),
  );
});

test('editing an unchanged financial day preserves its original timestamp', () => {
  const original = new Date(2026, 9, 26, 7, 30).toISOString();
  assert.equal(
    financialDateForDay(localCalendarDate(new Date(original)), original, new Date(2026, 9, 26, 8)),
    original,
  );
});
