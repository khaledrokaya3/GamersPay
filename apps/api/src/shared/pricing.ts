import Decimal from 'decimal.js';
import type { SaleCurrency } from './commerce.js';

const DECIMAL_REGEX = /^-?\d+(\.\d+)?$/;

export function purchaseRate(usdPaid: string, unitsReceived: string): string {
  if (!DECIMAL_REGEX.test(usdPaid) || !DECIMAL_REGEX.test(unitsReceived)) {
    throw new Error('Invalid decimal string for purchaseRate');
  }

  const paid = new Decimal(usdPaid);
  const units = new Decimal(unitsReceived);

  if (paid.lte(0) || units.lte(0)) {
    throw new Error('usdPaid and unitsReceived must be strictly positive');
  }

  const rate = paid.dividedBy(units).toDecimalPlaces(12, Decimal.ROUND_HALF_UP);
  if (rate.lte(0)) {
    throw new Error('Calculated rate rounded to zero or negative');
  }
  return rate.toFixed(12);
}

export function nativeCostUsd(
  nativeUnitPrice: string,
  quantity: number,
  usdPerUnit: string,
): string {
  if (!DECIMAL_REGEX.test(nativeUnitPrice) || !DECIMAL_REGEX.test(usdPerUnit)) {
    throw new Error('Invalid decimal string for nativeCostUsd');
  }

  const price = new Decimal(nativeUnitPrice);
  const rate = new Decimal(usdPerUnit);

  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new Error('Invalid inputs for nativeCostUsd');
  }
  if (price.lt(0) || rate.lt(0)) {
    throw new Error('nativeUnitPrice and usdPerUnit must be nonnegative');
  }

  return price.times(quantity).times(rate).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

export function saleTotal(
  lines: { unitSellUsd: string; quantity: number }[],
  currency: SaleCurrency,
  egpPerUsd?: string,
): string {
  if (lines.length === 0) return '0.00';

  let usdSum = new Decimal(0);
  for (const line of lines) {
    if (!DECIMAL_REGEX.test(line.unitSellUsd)) {
      throw new Error('Invalid decimal string for unitSellUsd');
    }
    const unitSell = new Decimal(line.unitSellUsd);
    if (unitSell.lt(0) || line.quantity <= 0) {
      throw new Error('Invalid order line pricing input');
    }
    usdSum = usdSum.plus(unitSell.times(line.quantity));
  }

  if (currency === 'USD') {
    return usdSum.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
  }

  if (!egpPerUsd) {
    throw new Error('egpPerUsd is required for EGP sale total');
  }
  if (!DECIMAL_REGEX.test(egpPerUsd)) {
    throw new Error('Invalid decimal string for egpPerUsd');
  }
  const rate = new Decimal(egpPerUsd);
  if (rate.lte(0)) {
    throw new Error('egpPerUsd must be positive');
  }

  return usdSum.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

export function conversionDebit(usdReceived: string, egpPerUsd: string): string {
  if (!DECIMAL_REGEX.test(usdReceived) || !DECIMAL_REGEX.test(egpPerUsd)) {
    throw new Error('Invalid decimal string for conversionDebit');
  }

  const usd = new Decimal(usdReceived);
  const rate = new Decimal(egpPerUsd);

  if (usd.lte(0) || rate.lte(0)) {
    throw new Error('usdReceived and egpPerUsd must be strictly positive');
  }

  return usd.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

export function allocateLineTotals(
  lines: { unitSellUsd: string; quantity: number }[],
  currency: SaleCurrency,
  egpPerUsd?: string,
): string[] {
  if (lines.length === 0) return [];
  const overallTotal = new Decimal(saleTotal(lines, currency, egpPerUsd));
  const rate = currency === 'EGP' ? new Decimal(egpPerUsd!) : new Decimal(1);

  let allocatedSum = new Decimal(0);
  const result: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (i === lines.length - 1) {
      const lastLineTotal = overallTotal.minus(allocatedSum);
      result.push(lastLineTotal.toFixed(2));
    } else {
      const lineUsd = new Decimal(line.unitSellUsd).times(line.quantity);
      const lineTotal = Decimal.min(
        overallTotal.minus(allocatedSum),
        lineUsd.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      );
      allocatedSum = allocatedSum.plus(lineTotal);
      result.push(lineTotal.toFixed(2));
    }
  }

  return result;
}

export interface LotAllocationResult {
  receiptEntryId: string;
  egpAmount: string;
  usdAmount: string;
  incomeEligible: boolean;
}

export function allocateConversionLots(
  availableLots: { id: string; availableEgp: string; incomeEligible: boolean }[],
  totalEgpDebit: string,
  totalUsdReceived: string,
): LotAllocationResult[] {
  const targetEgp = new Decimal(totalEgpDebit);
  const targetUsd = new Decimal(totalUsdReceived);

  let remainingEgp = targetEgp;
  let allocatedUsdSum = new Decimal(0);
  const allocations: LotAllocationResult[] = [];

  const eligibleLots = availableLots.filter((lot) => new Decimal(lot.availableEgp).gt(0));

  for (let i = 0; i < eligibleLots.length; i++) {
    if (remainingEgp.lte(0)) break;

    const lot = eligibleLots[i]!;
    const lotAvail = new Decimal(lot.availableEgp);
    const egpForThisLot = Decimal.min(remainingEgp, lotAvail);

    remainingEgp = remainingEgp.minus(egpForThisLot);
    const isLast = remainingEgp.lte(0) || i === eligibleLots.length - 1;

    let usdForThisLot: Decimal;
    if (isLast) {
      usdForThisLot = targetUsd.minus(allocatedUsdSum);
    } else {
      usdForThisLot = Decimal.min(
        targetUsd.minus(allocatedUsdSum),
        targetUsd
          .times(egpForThisLot)
          .dividedBy(targetEgp)
          .toDecimalPlaces(4, Decimal.ROUND_HALF_UP),
      );
      allocatedUsdSum = allocatedUsdSum.plus(usdForThisLot);
    }

    allocations.push({
      receiptEntryId: lot.id,
      egpAmount: egpForThisLot.toFixed(4),
      usdAmount: usdForThisLot.toFixed(4),
      incomeEligible: lot.incomeEligible,
    });
  }

  if (remainingEgp.gt(0)) {
    throw new Error('Insufficient EGP receipts available to allocate conversion debit');
  }

  return allocations;
}
