import Decimal from 'decimal.js';

export type CapitalDisplayCurrency = 'USD' | 'EGP';

export function capitalDisplayAmount(
  valueUsd: string,
  currency: CapitalDisplayCurrency,
  egpPerUsd: string,
): string {
  if (currency === 'USD') return new Decimal(valueUsd).toFixed(4);
  const rate = new Decimal(egpPerUsd);
  return rate.isFinite() && rate.gt(0)
    ? new Decimal(valueUsd).times(rate).toFixed(4)
    : new Decimal(valueUsd).toFixed(4);
}
