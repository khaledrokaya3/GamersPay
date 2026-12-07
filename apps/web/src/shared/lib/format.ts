import { Decimal } from '../../contract/money';

/** Display labels only; request and stored currency codes remain unchanged. */
export function currencyLabel(currency: string, t: (key: string) => string): string {
  return currency === 'CNY' ? t('commerce.yuan') : currency;
}

/** Display only: storage and arithmetic retain their original precision. */
export function formatAmount(
  value: string | number | null | undefined,
  _locale = 'en',
  maxFractionDigits = 4,
): string {
  if (value == null || value === '') return '—';
  try {
    const amount = new Decimal(value).toDecimalPlaces(maxFractionDigits, Decimal.ROUND_HALF_UP);
    if (!amount.isFinite()) return '—';
    if (amount.isZero()) return '0';
    return amount.toFixed(maxFractionDigits).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1');
  } catch {
    return '—';
  }
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatDateTime(value: string, locale: string, timeZone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-US', {
    numberingSystem: 'latn',
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  }).format(date);
}

export function localCalendarDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function financialDateForDay(day: string, originalDate?: string, now = new Date()): string {
  if (originalDate && localCalendarDate(new Date(originalDate)) === day) return originalDate;
  return day === localCalendarDate(now)
    ? now.toISOString()
    : new Date(`${day}T00:00:00`).toISOString();
}

export function listTimeZones(): string[] {
  const supported =
    typeof Intl.supportedValuesOf === 'function'
      ? Intl.supportedValuesOf('timeZone')
      : ['Africa/Cairo', 'UTC'];
  return ['Africa/Cairo', ...supported.filter((zone) => zone !== 'Africa/Cairo')];
}
