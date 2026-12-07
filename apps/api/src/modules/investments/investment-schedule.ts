import Decimal from 'decimal.js';
import { moneyStringSchema } from '../../shared/commerce.js';
import { investmentScheduleSchema, type InvestmentSchedule } from '../../shared/investments.js';

const InvestmentDecimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const MAX_AMOUNT = '100000000000000';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const cairo = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo',
  calendar: 'gregory',
  numberingSystem: 'latn',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

function validDate(date: Date): void {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new RangeError('Invalid investment occurrence date');
  }
}

function localParts(date: Date): CalendarDate & { hour: number; minute: number; second: number } {
  validDate(date);
  const parts = new Map(cairo.formatToParts(date).map((part) => [part.type, part.value]));
  return {
    year: Number(parts.get('year')),
    month: Number(parts.get('month')),
    day: Number(parts.get('day')),
    hour: Number(parts.get('hour')),
    minute: Number(parts.get('minute')),
    second: Number(parts.get('second')),
  };
}

function calendarUtc(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  validDate(date);
  return date;
}

function calendarParts(date: Date): CalendarDate {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function localEpoch(date: Date): number {
  const parts = localParts(date);
  return (
    calendarUtc(parts.year, parts.month, parts.day).getTime() +
    parts.hour * HOUR +
    parts.minute * MINUTE +
    parts.second * 1_000
  );
}

function clampedDate(year: number, month: number, day: number): CalendarDate {
  const lastDay = calendarUtc(year, month + 1, 0).getUTCDate();
  return calendarParts(calendarUtc(year, month, Math.min(day, lastDay)));
}

/** Resolve wall time with Intl offsets, choosing the earlier instant during a DST fold. */
function paymentInstant(date: CalendarDate, paymentTime: string): Date {
  const hour = Number(paymentTime.slice(0, 2));
  const minute = Number(paymentTime.slice(3, 5));
  const wall =
    calendarUtc(date.year, date.month, date.day).getTime() + hour * HOUR + minute * MINUTE;
  const offsets = new Set<number>();
  for (let hours = -36; hours <= 36; hours += 6) {
    const sample = wall + hours * HOUR;
    offsets.add(localEpoch(new Date(sample)) - sample);
  }
  for (let minutes = 0; minutes <= 180; minutes++) {
    const target = wall + minutes * MINUTE;
    let earliest = Infinity;
    for (const offset of offsets) {
      const instant = target - offset;
      if (localEpoch(new Date(instant)) === target) earliest = Math.min(earliest, instant);
    }
    if (Number.isFinite(earliest)) return new Date(earliest);
  }
  throw new RangeError('Cannot resolve investment payment time in Africa/Cairo');
}

/** Return one calendar occurrence strictly after the supplied instant, including closed days. */
export function nextInvestmentDue(schedule: InvestmentSchedule, after: Date): Date {
  const rule = investmentScheduleSchema.parse(schedule);
  validDate(after);
  const local = localParts(after);
  let date: CalendarDate = local;
  if (rule.frequency === 'weekly') {
    const day = calendarUtc(local.year, local.month, local.day);
    date = calendarParts(
      calendarUtc(local.year, local.month, local.day + ((rule.weekDay - day.getUTCDay() + 7) % 7)),
    );
  } else if (rule.frequency === 'monthly') {
    date = clampedDate(local.year, local.month, rule.monthDay);
  } else if (rule.frequency === 'yearly') {
    date = clampedDate(local.year, rule.yearMonth, rule.yearDay);
  }

  for (;;) {
    const due = paymentInstant(date, rule.paymentTime);
    if (due.getTime() > after.getTime()) return due;
    switch (rule.frequency) {
      case 'daily':
      case 'weekly':
        date = calendarParts(
          calendarUtc(date.year, date.month, date.day + (rule.frequency === 'weekly' ? 7 : 1)),
        );
        break;
      case 'monthly':
        date = clampedDate(date.year, date.month + 1, rule.monthDay);
        break;
      case 'yearly':
        date = clampedDate(date.year + 1, rule.yearMonth, rule.yearDay);
        break;
    }
  }
}

export function isInvestmentPaymentDay(schedule: InvestmentSchedule, due: Date): boolean {
  const rule = investmentScheduleSchema.parse(schedule);
  validDate(due);
  if (rule.frequency !== 'daily') return true;
  const date = localParts(due);
  return rule.weekdays.includes(calendarUtc(date.year, date.month, date.day).getUTCDay());
}

export function isInvestmentHeldReleaseDay(schedule: InvestmentSchedule, due: Date): boolean {
  const rule = investmentScheduleSchema.parse(schedule);
  validDate(due);
  if (rule.frequency !== 'daily') return true;
  const date = localParts(due);
  const weekday = calendarUtc(date.year, date.month, date.day).getUTCDay();
  if (!rule.weekdays.includes(weekday)) return false;
  return rule.heldReleaseWeekday === undefined || rule.heldReleaseWeekday === weekday;
}

export function calculateInvestmentAccrual(
  balance: string,
  pending: string,
  percentage: string,
  credit: boolean,
  earningCap: string | null = null,
  lifetimeEarned: string = '0',
  releaseHeld: boolean = credit,
): { earned: string; balance: string; pending: string; released: string; lifetimeEarned: string } {
  const base = new InvestmentDecimal(moneyStringSchema.parse(balance));
  const held = new InvestmentDecimal(moneyStringSchema.parse(pending));
  const currentEarned = new InvestmentDecimal(lifetimeEarned || '0');
  if (typeof percentage !== 'string' || !/^\d+(\.\d{1,6})?$/.test(percentage)) {
    throw new RangeError('Invalid investment percentage');
  }
  const rate = new InvestmentDecimal(percentage);
  if (rate.lt(0) || rate.gt(100))
    throw new RangeError('Investment percentage must be >= 0 and <= 100');
  if (typeof credit !== 'boolean') throw new TypeError('Investment credit flag must be boolean');
  if (typeof releaseHeld !== 'boolean')
    throw new TypeError('Investment held-release flag must be boolean');

  // Held returns never participate in today's base; round each earned occurrence once.
  let earned = base.times(rate).dividedBy(100).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  if (earningCap !== null && earningCap !== undefined) {
    const cap = new InvestmentDecimal(moneyStringSchema.parse(earningCap));
    const remainingCap = InvestmentDecimal.max(0, cap.minus(currentEarned));
    earned = InvestmentDecimal.min(earned, remainingCap);
  }

  const nextLifetimeEarned = currentEarned.plus(earned);
  const released = (credit ? earned : new InvestmentDecimal(0)).plus(
    releaseHeld ? held : new InvestmentDecimal(0),
  );
  const nextBalance = base.plus(released);
  const nextPending = (releaseHeld ? new InvestmentDecimal(0) : held).plus(
    credit ? new InvestmentDecimal(0) : earned,
  );
  const storage = (amount: Decimal): string => {
    if (!amount.isFinite() || amount.lt(0) || amount.gte(MAX_AMOUNT)) {
      throw new RangeError('Investment amount exceeds supported range');
    }
    return amount.toFixed(4, Decimal.ROUND_HALF_UP);
  };
  storage(nextBalance.plus(nextPending));
  return {
    earned: storage(earned),
    balance: storage(nextBalance),
    pending: storage(nextPending),
    released: storage(released),
    lifetimeEarned: storage(nextLifetimeEarned),
  };
}

export function calculateExpectedDailyReturn(
  balance: string,
  schedule: InvestmentSchedule | null,
  earningCap: string | null = null,
  lifetimeEarned: string = '0',
): string {
  if (!schedule) return '0.0000';
  const b = new InvestmentDecimal(balance || '0');
  if (b.lte(0)) return '0.0000';
  const r = new InvestmentDecimal(schedule.percentage || '0').dividedBy(100);
  let dailyMultiplier = new InvestmentDecimal(0);
  switch (schedule.frequency) {
    case 'daily':
      // Inactive weekdays still earn into pending profit; weekday selection only controls credit/release.
      dailyMultiplier = new InvestmentDecimal(1);
      break;
    case 'weekly':
      dailyMultiplier = new InvestmentDecimal(1).dividedBy(7);
      break;
    case 'monthly':
      dailyMultiplier = new InvestmentDecimal(12).dividedBy(365);
      break;
    case 'yearly':
      dailyMultiplier = new InvestmentDecimal(1).dividedBy(365);
      break;
  }
  let daily = b.times(r).times(dailyMultiplier);
  if (earningCap) {
    const remaining = InvestmentDecimal.max(
      0,
      new InvestmentDecimal(earningCap).minus(lifetimeEarned || '0'),
    );
    daily = InvestmentDecimal.min(daily, remaining);
  }
  return daily.toFixed(4, Decimal.ROUND_HALF_UP);
}
