import assert from 'node:assert/strict';
import test from 'node:test';
import { billDueDates as apiDates } from '../src/shared/finance';
import { billDueDates as webDates } from '../../web/src/contract/finance';

for (const [name, billDueDates] of [
  ['API', apiDates],
  ['web', webDates],
] as const) {
  test(`${name} monthly bills retain the original day after February clamps`, () => {
    assert.deepEqual(
      billDueDates({
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-01-31',
        throughDate: '2026-04-30',
      }),
      ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'],
    );
    assert.deepEqual(
      billDueDates({
        frequency: 'monthly',
        interval: 2,
        startDate: '2026-01-31',
        throughDate: '2026-07-31',
      }),
      ['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31'],
    );
  });
  test(`${name} yearly leap bills return to February 29 and honor interval/end date`, () => {
    assert.deepEqual(
      billDueDates({
        frequency: 'yearly',
        interval: 1,
        startDate: '2024-02-29',
        throughDate: '2028-02-29',
      }),
      ['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29'],
    );
    assert.deepEqual(
      billDueDates({
        frequency: 'yearly',
        interval: 2,
        startDate: '2024-02-29',
        throughDate: '2030-03-01',
        endDate: '2028-02-28',
      }),
      ['2024-02-29', '2026-02-28'],
    );
  });
}
