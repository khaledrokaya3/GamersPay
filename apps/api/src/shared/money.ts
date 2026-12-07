import Decimal from 'decimal.js';
import { MONEY_DISPLAY_SCALE, MONEY_STORAGE_SCALE } from './constants';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

const MONEY_PATTERN = /^-?\d+(\.\d+)?$/;

export class MoneyParseError extends Error {
  constructor() {
    super('INVALID_MONEY');
    this.name = 'MoneyParseError';
  }
}

/** Parse a decimal string. Numeric JS values are rejected so binary floats never enter the ledger. */
export function parseMoney(value: string): Decimal {
  const trimmed = value.trim();
  if (!MONEY_PATTERN.test(trimmed)) {
    throw new MoneyParseError();
  }
  return new Decimal(trimmed);
}

export function addMoney(left: Decimal, right: Decimal): Decimal {
  return left.plus(right);
}

export function subtractMoney(left: Decimal, right: Decimal): Decimal {
  return left.minus(right);
}

export function multiplyMoney(left: Decimal, right: Decimal): Decimal {
  return left.times(right);
}

export function divideMoney(left: Decimal, right: Decimal): Decimal {
  return left.div(right);
}

/** Persistence boundary for DECIMAL(18,4). Not for use in the middle of a calculation. */
export function toStorageString(value: Decimal): string {
  return value
    .toDecimalPlaces(MONEY_STORAGE_SCALE, Decimal.ROUND_HALF_UP)
    .toFixed(MONEY_STORAGE_SCALE);
}

/** Display boundary. Two fraction digits, half away from zero. */
export function toDisplayString(value: Decimal): string {
  return value
    .toDecimalPlaces(MONEY_DISPLAY_SCALE, Decimal.ROUND_HALF_UP)
    .toFixed(MONEY_DISPLAY_SCALE);
}

export function formatUsd(value: Decimal): string {
  return `$${toDisplayString(value)}`;
}

export { Decimal };
