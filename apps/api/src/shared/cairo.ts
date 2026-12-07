const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

const cairoFormatter = new Intl.DateTimeFormat('en-GB', {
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

function parts(date: Date) {
  const values = new Map(cairoFormatter.formatToParts(date).map((part) => [part.type, part.value]));
  return {
    year: Number(values.get('year')),
    month: Number(values.get('month')),
    day: Number(values.get('day')),
  };
}

function utcCalendar(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime();
}

function cairoWallEpoch(date: Date): number {
  const values = new Map(cairoFormatter.formatToParts(date).map((part) => [part.type, part.value]));
  return (
    utcCalendar(
      Number(values.get('year')),
      Number(values.get('month')),
      Number(values.get('day')),
    ) +
    Number(values.get('hour')) * HOUR +
    Number(values.get('minute')) * MINUTE +
    Number(values.get('second')) * 1000
  );
}

export function cairoDayKey(date: Date): string {
  const value = parts(date);
  return `${value.year}-${String(value.month).padStart(2, '0')}-${String(value.day).padStart(2, '0')}`;
}

export function cairoMonthStart(date: Date): Date {
  const value = parts(date);
  const wall = utcCalendar(value.year, value.month, 1);
  const offsets = new Set<number>();
  for (let hours = -36; hours <= 36; hours += 6) {
    const sample = wall + hours * HOUR;
    offsets.add(cairoWallEpoch(new Date(sample)) - sample);
  }
  for (const offset of offsets) {
    const instant = wall - offset;
    if (cairoWallEpoch(new Date(instant)) === wall) return new Date(instant);
  }
  return new Date(wall - 2 * HOUR);
}

export function cairoDayStart(date: Date): Date {
  const value = parts(date);
  const wall = utcCalendar(value.year, value.month, value.day);
  const offsets = new Set<number>();
  for (let hours = -36; hours <= 36; hours += 6) {
    const sample = wall + hours * HOUR;
    offsets.add(cairoWallEpoch(new Date(sample)) - sample);
  }
  for (const offset of offsets) {
    const instant = wall - offset;
    if (cairoWallEpoch(new Date(instant)) === wall) return new Date(instant);
  }
  return new Date(wall - 2 * HOUR);
}
