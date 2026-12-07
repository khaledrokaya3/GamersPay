import { addMoney, parseMoney, subtractMoney, toStorageString } from './money';

export type BillFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

export function debtBalance(
  principal: string,
  payments: string[],
): { paid: string; remaining: string; status: 'Open' | 'PartiallyPaid' | 'Settled' } {
  const paid = payments.reduce(
    (sum, payment) => addMoney(sum, parseMoney(payment)),
    parseMoney('0'),
  );
  const raw = subtractMoney(parseMoney(principal), paid);
  const remaining = raw.isNegative() ? parseMoney('0') : raw;
  const status = remaining.isZero() ? 'Settled' : paid.isZero() ? 'Open' : 'PartiallyPaid';
  return { paid: toStorageString(paid), remaining: toStorageString(remaining), status };
}

function utcDate(value: string): Date {
  const [year, month, day] = value.split('-').map((part) => Number(part));
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1));
}

function formatUtc(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function daysInUtcMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function addMonthsClamped(date: Date, months: number): Date {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  target.setUTCDate(
    Math.min(date.getUTCDate(), daysInUtcMonth(target.getUTCFullYear(), target.getUTCMonth())),
  );
  return target;
}

function addFrequency(date: Date, frequency: BillFrequency, interval: number): Date {
  const next = new Date(date.getTime());
  if (frequency === 'daily') next.setUTCDate(next.getUTCDate() + interval);
  else if (frequency === 'weekly') next.setUTCDate(next.getUTCDate() + interval * 7);
  else if (frequency === 'monthly') return addMonthsClamped(date, interval);
  else return addMonthsClamped(date, interval * 12);
  return next;
}

export function billDueDates(input: {
  frequency: BillFrequency;
  interval: number;
  startDate: string;
  endDate?: string | null;
  throughDate: string;
}): string[] {
  const interval = Math.max(1, input.interval);
  const endLimit = input.endDate ? utcDate(input.endDate) : null;
  const through = utcDate(input.throughDate);
  const limit = endLimit && endLimit.getTime() < through.getTime() ? endLimit : through;
  const dates: string[] = [];
  const anchor = utcDate(input.startDate);
  let cursor = anchor;
  let guard = 0;
  while (cursor.getTime() <= limit.getTime() && guard < 4000) {
    dates.push(formatUtc(cursor));
    const next = addFrequency(anchor, input.frequency, interval * (guard + 1));
    if (next.getTime() <= cursor.getTime()) break;
    cursor = next;
    guard += 1;
  }
  return dates;
}
