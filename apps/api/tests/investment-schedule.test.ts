import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateInvestmentAccrual,
  calculateExpectedDailyReturn,
  isInvestmentHeldReleaseDay,
  isInvestmentPaymentDay,
  nextInvestmentDue,
} from '../src/modules/investments/investment-schedule.js';
import {
  investmentCreateSchema,
  investmentEditSchema,
  investmentScheduleSchema,
} from '../src/shared/investments.js';

const schedule = (overrides: Record<string, unknown> = {}) =>
  investmentScheduleSchema.parse({ frequency: 'daily', percentage: '10', ...overrides });

describe('investment occurrence calendar', () => {
  it('accrues on closed weekdays and uses Cairo time rather than the host time zone', () => {
    const daily = schedule({ weekdays: [6] });
    const friday = nextInvestmentDue(daily, new Date('2026-01-01T18:00:00Z'));
    assert.equal(friday.toISOString(), '2026-01-02T18:00:00.000Z');
    assert.equal(isInvestmentPaymentDay(daily, friday), false);
    const saturday = nextInvestmentDue(daily, friday);
    assert.equal(saturday.toISOString(), '2026-01-03T18:00:00.000Z');
    assert.equal(isInvestmentPaymentDay(daily, saturday), true);
    assert.equal(isInvestmentPaymentDay(daily, new Date('2026-01-02T22:00:00Z')), true);
  });

  it('returns today before payment time and requires a strictly later weekly occurrence', () => {
    const weekly = schedule({ frequency: 'weekly', weekDay: 5, weekdays: [0] });
    assert.equal(
      nextInvestmentDue(weekly, new Date('2026-01-02T17:59:59Z')).toISOString(),
      '2026-01-02T18:00:00.000Z',
    );
    assert.equal(
      nextInvestmentDue(weekly, new Date('2026-01-02T18:00:00Z')).toISOString(),
      '2026-01-09T18:00:00.000Z',
    );
    assert.equal(isInvestmentPaymentDay(weekly, new Date('2026-01-02T18:00:00Z')), true);
  });

  it('preserves a monthly 31st anchor after February clamps it', () => {
    const monthly = schedule({ frequency: 'monthly', monthDay: 31 });
    const february = nextInvestmentDue(monthly, new Date('2026-01-31T18:00:00Z'));
    assert.equal(february.toISOString(), '2026-02-28T18:00:00.000Z');
    assert.equal(nextInvestmentDue(monthly, february).toISOString(), '2026-03-31T18:00:00.000Z');
    assert.equal(
      nextInvestmentDue(monthly, new Date('2026-12-31T18:00:00Z')).toISOString(),
      '2027-01-31T18:00:00.000Z',
    );
  });

  it('clamps February 29 in ordinary years and restores it in leap years', () => {
    const yearly = schedule({ frequency: 'yearly', yearMonth: 2, yearDay: 29 });
    assert.equal(
      nextInvestmentDue(yearly, new Date('2026-02-28T18:00:00Z')).toISOString(),
      '2027-02-28T18:00:00.000Z',
    );
    assert.equal(
      nextInvestmentDue(yearly, new Date('2027-02-28T18:00:00Z')).toISOString(),
      '2028-02-29T18:00:00.000Z',
    );
  });

  it('keeps local payment time when Cairo enters and leaves DST', () => {
    const daily = schedule();
    assert.equal(
      nextInvestmentDue(daily, new Date('2026-04-23T18:00:00Z')).toISOString(),
      '2026-04-24T17:00:00.000Z',
    );
    assert.equal(
      nextInvestmentDue(daily, new Date('2026-10-29T17:00:00Z')).toISOString(),
      '2026-10-30T18:00:00.000Z',
    );
  });

  it('moves a nonexistent local payment time to the first valid minute after the gap', () => {
    const daily = schedule({ paymentTime: '00:30' });
    const gap = nextInvestmentDue(daily, new Date('2026-04-22T22:30:00Z'));
    assert.equal(gap.toISOString(), '2026-04-23T22:00:00.000Z');
    assert.equal(nextInvestmentDue(daily, gap).toISOString(), '2026-04-24T21:30:00.000Z');
  });

  it('chooses the first repeated local time once, then advances to the next date', () => {
    const daily = schedule({ paymentTime: '23:30' });
    const first = nextInvestmentDue(daily, new Date('2026-10-28T20:30:00Z'));
    assert.equal(first.toISOString(), '2026-10-29T20:30:00.000Z');
    assert.equal(nextInvestmentDue(daily, first).toISOString(), '2026-10-30T21:30:00.000Z');
  });

  it('rejects invalid schedules and invalid dates', () => {
    assert.throws(() => nextInvestmentDue(schedule(), new Date('invalid')));
    assert.throws(() => isInvestmentPaymentDay(schedule(), new Date('invalid')));
    assert.throws(() => nextInvestmentDue({ ...schedule(), weekdays: [] }, new Date()));
    assert.throws(() => nextInvestmentDue({ ...schedule(), paymentTime: '25:00' }, new Date()));
    assert.throws(() =>
      nextInvestmentDue(
        { ...schedule(), yearMonth: 4, yearDay: 31, frequency: 'yearly' },
        new Date(),
      ),
    );
  });

  it('releases held returns only on the selected active Cairo weekday', () => {
    const selective = schedule({
      weekdays: [0, 1, 2, 3, 4],
      heldReleaseWeekday: 4,
    });
    const friday = new Date('2026-01-02T18:00:00Z');
    const sunday = new Date('2026-01-04T18:00:00Z');
    const thursday = new Date('2026-01-08T18:00:00Z');
    assert.equal(isInvestmentPaymentDay(selective, friday), false);
    assert.equal(isInvestmentHeldReleaseDay(selective, friday), false);
    assert.equal(isInvestmentPaymentDay(selective, sunday), true);
    assert.equal(isInvestmentHeldReleaseDay(selective, sunday), false);
    assert.equal(isInvestmentHeldReleaseDay(selective, thursday), true);

    const legacy = schedule({ weekdays: [0, 4] });
    assert.equal(isInvestmentHeldReleaseDay(legacy, sunday), true);
  });

  it('validates an explicit held-return release weekday without breaking legacy schedules', () => {
    assert.equal(
      investmentScheduleSchema.safeParse({
        frequency: 'daily',
        percentage: '1',
        weekdays: [0, 1],
      }).success,
      true,
    );
    assert.equal(
      investmentScheduleSchema.safeParse({
        frequency: 'daily',
        percentage: '1',
        weekdays: [0, 1],
        heldReleaseWeekday: 2,
      }).success,
      false,
    );
    assert.equal(
      investmentScheduleSchema.safeParse({
        frequency: 'weekly',
        percentage: '1',
        heldReleaseWeekday: 0,
      }).success,
      false,
    );
    assert.equal(
      investmentScheduleSchema.safeParse({
        frequency: 'daily',
        percentage: '1',
        heldReleaseWeekday: 0,
      }).success,
      false,
    );
    const partialSchedule = {
      frequency: 'daily',
      percentage: '1',
      weekdays: [0, 1],
    };
    assert.equal(
      investmentCreateSchema.safeParse({
        kind: 'clouds',
        name: 'Partial cloud',
        amount: '100',
        schedule: partialSchedule,
        startAt: '2026-01-01T00:00:00.000Z',
        operationId: 'partial-create',
      }).success,
      false,
    );
    assert.equal(
      investmentEditSchema.safeParse({
        operationId: 'partial-edit',
        expectedVersion: 1,
        schedule: partialSchedule,
      }).success,
      false,
    );
  });
});

describe('investment occurrence accrual', () => {
  it('calculates today before releasing held returns, then compounds the credited balance', () => {
    const friday = calculateInvestmentAccrual('10', '0', '10', false);
    assert.deepEqual(friday, {
      earned: '1.0000',
      balance: '10.0000',
      pending: '1.0000',
      released: '0.0000',
      lifetimeEarned: '1.0000',
    });
    const saturday = calculateInvestmentAccrual(
      friday.balance,
      friday.pending,
      '10',
      true,
      null,
      friday.lifetimeEarned,
    );
    assert.deepEqual(saturday, {
      earned: '1.0000',
      balance: '12.0000',
      pending: '0.0000',
      released: '2.0000',
      lifetimeEarned: '2.0000',
    });
    assert.deepEqual(
      calculateInvestmentAccrual(
        saturday.balance,
        saturday.pending,
        '10',
        true,
        null,
        saturday.lifetimeEarned,
      ),
      {
        earned: '1.2000',
        balance: '13.2000',
        pending: '0.0000',
        released: '1.2000',
        lifetimeEarned: '3.2000',
      },
    );
  });

  it('holds Friday and Saturday earnings without compounding them before Sunday', () => {
    const friday = calculateInvestmentAccrual('10', '0', '10', false);
    const saturday = calculateInvestmentAccrual(
      friday.balance,
      friday.pending,
      '10',
      false,
      null,
      friday.lifetimeEarned,
    );
    assert.equal(saturday.pending, '2.0000');
    assert.deepEqual(
      calculateInvestmentAccrual(
        saturday.balance,
        saturday.pending,
        '10',
        true,
        null,
        saturday.lifetimeEarned,
      ),
      {
        earned: '1.0000',
        balance: '13.0000',
        pending: '0.0000',
        released: '3.0000',
        lifetimeEarned: '3.0000',
      },
    );
  });

  it('credits active-day earnings while retaining held returns until the payout day', () => {
    const ordinaryActiveDay = calculateInvestmentAccrual('10', '2', '10', true, null, '2', false);
    assert.deepEqual(ordinaryActiveDay, {
      earned: '1.0000',
      balance: '11.0000',
      pending: '2.0000',
      released: '1.0000',
      lifetimeEarned: '3.0000',
    });

    const payoutDay = calculateInvestmentAccrual(
      ordinaryActiveDay.balance,
      ordinaryActiveDay.pending,
      '10',
      true,
      null,
      ordinaryActiveDay.lifetimeEarned,
      true,
    );
    assert.deepEqual(payoutDay, {
      earned: '1.1000',
      balance: '14.1000',
      pending: '0.0000',
      released: '3.1000',
      lifetimeEarned: '4.1000',
    });
  });

  it('compounds a five percent monthly occurrence using exact decimal arithmetic', () => {
    const first = calculateInvestmentAccrual('100', '0', '5', true);
    assert.equal(first.balance, '105.0000');
    assert.equal(
      calculateInvestmentAccrual(first.balance, first.pending, '5', true).balance,
      '110.2500',
    );
  });

  it('rounds earned returns once to four decimals with HALF_UP', () => {
    assert.deepEqual(calculateInvestmentAccrual('0.0005', '0', '10', true), {
      earned: '0.0001',
      balance: '0.0006',
      pending: '0.0000',
      released: '0.0001',
      lifetimeEarned: '0.0001',
    });
    assert.equal(calculateInvestmentAccrual('1', '0', '0.000001', false).earned, '0.0000');
    assert.equal(calculateInvestmentAccrual('0', '1.2345', '100', true).balance, '1.2345');
  });

  it('clips earned returns at earning cap and stops new accruals when cap is reached', () => {
    // balance 100, rate 10% -> 10.0000 earned normally. But cap is 15.0000 and lifetimeEarned is 8.0000 -> remaining cap 7.0000
    const step1 = calculateInvestmentAccrual('100', '0', '10', false, '15.0000', '8.0000');
    assert.equal(step1.earned, '7.0000');
    assert.equal(step1.lifetimeEarned, '15.0000');
    assert.equal(step1.pending, '7.0000');

    // Next step: cap already reached (15.0000 >= 15.0000), new accrual is 0, but held returns keep releasing on credit day
    const step2 = calculateInvestmentAccrual(
      step1.balance,
      step1.pending,
      '10',
      true,
      '15.0000',
      step1.lifetimeEarned,
    );
    assert.equal(step2.earned, '0.0000');
    assert.equal(step2.released, '7.0000');
    assert.equal(step2.pending, '0.0000');
    assert.equal(step2.balance, '107.0000');
    assert.equal(step2.lifetimeEarned, '15.0000');
  });

  it('rejects malformed, negative, excessive precision, and out-of-range inputs', () => {
    for (const value of ['NaN', 'Infinity', '1e3', '', '-1', '1.00001', '100000000000000']) {
      assert.throws(() => calculateInvestmentAccrual(value, '0', '10', true), value);
      assert.throws(() => calculateInvestmentAccrual('1', value, '10', true), value);
    }
    for (const rate of ['-1', '100.000001', 'NaN', '1e1', '0.0000001']) {
      assert.throws(() => calculateInvestmentAccrual('1', '0', rate, true), rate);
    }
  });

  it('rejects overflow in credited balances, held earnings, and released amounts', () => {
    assert.throws(() => calculateInvestmentAccrual('99999999999999.9999', '0', '10', true));
    assert.throws(() => calculateInvestmentAccrual('10', '99999999999999.9999', '10', false));
    assert.throws(() => calculateInvestmentAccrual('10', '99999999999999.9999', '10', true));
    assert.throws(() => calculateInvestmentAccrual('99999999999999.9999', '0', '0.000001', false));
  });

  it('a zero earning rate safely releases already-held returns without inventing another return', () => {
    assert.deepEqual(calculateInvestmentAccrual('10', '1', '0', true), {
      earned: '0.0000',
      balance: '11.0000',
      pending: '0.0000',
      released: '1.0000',
      lifetimeEarned: '0.0000',
    });
  });

  it('computes expected earned daily return independently of held-release weekdays', () => {
    // 7 active days: 100 * 10% = 10.0000
    const daily7 = schedule({
      frequency: 'daily',
      percentage: '10',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
    });
    assert.equal(calculateExpectedDailyReturn('100', daily7), '10.0000');

    // Inactive days still earn into pending profit, so the estimate remains 10.0000.
    const daily5 = schedule({ frequency: 'daily', percentage: '10', weekdays: [0, 1, 2, 3, 4] });
    assert.equal(calculateExpectedDailyReturn('100', daily5), '10.0000');

    // weekly: 70 * 10% * (1/7) = 1.0000
    const weekly = schedule({ frequency: 'weekly', percentage: '10' });
    assert.equal(calculateExpectedDailyReturn('70', weekly), '1.0000');

    // monthly: 100 * 10% * (12/365) = 0.3288
    const monthly = schedule({ frequency: 'monthly', percentage: '10' });
    assert.equal(calculateExpectedDailyReturn('100', monthly), '0.3288');

    // yearly: 365 * 10% * (1/365) = 0.1000
    const yearly = schedule({ frequency: 'yearly', percentage: '10' });
    assert.equal(calculateExpectedDailyReturn('365', yearly), '0.1000');

    // cap remaining clipping
    assert.equal(calculateExpectedDailyReturn('100', daily7, '12.0000', '10.0000'), '2.0000');
    assert.equal(calculateExpectedDailyReturn('100', daily7, '12.0000', '12.0000'), '0.0000');
  });
});
