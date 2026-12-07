import { addMoney, parseMoney, subtractMoney, toDisplayString, toStorageString } from './money';
import type { StockSelectionStrategy } from './schemas';

const INVISIBLE = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}\u200B-\u200D\uFEFF\u00A0\u2060]`,
  'g',
);

export function normalizePinCode(raw: string, caseSensitive = true): string {
  const stripped = raw.normalize('NFKC').replace(INVISIBLE, '').replace(/\s+/g, '').trim();
  return caseSensitive ? stripped : stripped.toLowerCase();
}

export function maskPinCode(code: string): string {
  if (code.length <= 2) return '•'.repeat(Math.max(code.length, 1));
  if (code.length <= 8) {
    return `${code.slice(0, 1)}${'•'.repeat(code.length - 2)}${code.slice(-1)}`;
  }
  const hidden = Math.max(4, code.length - 8);
  return `${code.slice(0, 4)}${'•'.repeat(hidden)}${code.slice(-4)}`;
}

export interface ImportRowInput {
  line: number;
  code: string;
  cost?: string | null;
  expiry?: string | null;
}

export interface ClassifiedImportRow {
  line: number;
  code: string;
  normalized: string;
  cost: string | null;
  expiry: string | null;
  state: 'valid' | 'duplicate' | 'invalid';
  reason:
    | 'empty'
    | 'cost'
    | 'expiry'
    | 'duplicate'
    | 'already_removed'
    | 'already_sold'
    | 'duplicate_in_stock'
    | 'batch_duplicate'
    | 'awaiting_export'
    | null;
}

export function classifyImportRows(
  rows: ImportRowInput[],
  options: {
    caseSensitive: boolean;
    existingKeys: Set<string>;
    keyOf: (normalized: string) => string;
  },
): ClassifiedImportRow[] {
  const seen = new Set<string>();
  return rows.map((row) => {
    const normalized = normalizePinCode(row.code, options.caseSensitive);
    if (!normalized) {
      return {
        line: row.line,
        code: row.code,
        normalized,
        cost: null,
        expiry: null,
        state: 'invalid',
        reason: 'empty',
      };
    }
    let cost: string | null = null;
    if (row.cost != null && row.cost.trim() !== '') {
      try {
        cost = toStorageString(parseMoney(row.cost.trim()));
      } catch {
        return {
          line: row.line,
          code: row.code,
          normalized,
          cost: null,
          expiry: null,
          state: 'invalid',
          reason: 'cost',
        };
      }
    }
    let expiry: string | null = null;
    if (row.expiry != null && row.expiry.trim() !== '') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.expiry.trim())) {
        return {
          line: row.line,
          code: row.code,
          normalized,
          cost,
          expiry: null,
          state: 'invalid',
          reason: 'expiry',
        };
      }
      expiry = row.expiry.trim();
    }
    const key = options.keyOf(normalized);
    if (options.existingKeys.has(key) || seen.has(key)) {
      return {
        line: row.line,
        code: row.code,
        normalized,
        cost,
        expiry,
        state: 'duplicate',
        reason: 'duplicate',
      };
    }
    seen.add(key);
    return {
      line: row.line,
      code: row.code,
      normalized,
      cost,
      expiry,
      state: 'valid',
      reason: null,
    };
  });
}

export interface ProfitInput {
  stockCosts: string[];
  externalLines: { quantity: number; unitCost: string }[];
  totalSellPrice: string;
  refundedAmount?: string;
}

export interface ProfitResult {
  stockCost: string;
  externalCost: string;
  totalCost: string;
  netSellPrice: string;
  profit: string;
  margin: string | null;
}

export function calculateProfit(input: ProfitInput): ProfitResult {
  const stockCost = input.stockCosts.reduce(
    (sum, cost) => addMoney(sum, parseMoney(cost)),
    parseMoney('0'),
  );
  const externalCost = input.externalLines.reduce(
    (sum, line) => addMoney(sum, parseMoney(line.unitCost).times(line.quantity)),
    parseMoney('0'),
  );
  const totalCost = addMoney(stockCost, externalCost);
  const refunded = parseMoney(input.refundedAmount ?? '0');
  const netSellPrice = subtractMoney(parseMoney(input.totalSellPrice), refunded);
  const profit = subtractMoney(netSellPrice, totalCost);
  const margin = netSellPrice.isZero() ? null : profit.div(netSellPrice).toFixed(6);
  return {
    stockCost: toStorageString(stockCost),
    externalCost: toStorageString(externalCost),
    totalCost: toStorageString(totalCost),
    netSellPrice: toStorageString(netSellPrice),
    profit: toStorageString(profit),
    margin,
  };
}

export function formatProfitUsd(result: ProfitResult): string {
  const value = parseMoney(result.profit);
  const sign = value.isNegative() ? '-' : '';
  return `${sign}$${toDisplayString(value.abs())}`;
}

export interface AllocationLine {
  id: string;
  cost: string;
  quantity: number;
}

export function allocateRevenue(
  lines: AllocationLine[],
  totalSellPrice: string,
): { id: string; revenue: string }[] {
  if (lines.length === 0) return [];
  const sell = parseMoney(totalSellPrice);
  const costs = lines.map((line) => parseMoney(line.cost));
  const totalCost = costs.reduce((sum, cost) => addMoney(sum, cost), parseMoney('0'));
  const totalQty = lines.reduce((sum, line) => sum + line.quantity, 0);
  const shares = totalCost.isZero()
    ? lines.map((line) =>
        totalQty === 0 ? parseMoney('0') : parseMoney(String(line.quantity)).div(totalQty),
      )
    : costs.map((cost) => cost.div(totalCost));
  const revenues: ReturnType<typeof parseMoney>[] = [];
  let assigned = parseMoney('0');
  shares.forEach((share, index) => {
    if (index === shares.length - 1) {
      revenues.push(subtractMoney(sell, assigned));
      return;
    }
    const revenue = sell.times(share);
    const stored = parseMoney(toStorageString(revenue));
    revenues.push(stored);
    assigned = addMoney(assigned, stored);
  });
  return lines.map((line, index) => ({
    id: line.id,
    revenue: toStorageString(revenues[index] ?? parseMoney('0')),
  }));
}

export interface SelectablePin {
  id: string;
  cost: string;
  addedAt: string;
  expiryDate: string | null;
  wasReturned: boolean;
  importLine?: number;
}

function byAdded(direction: 'asc' | 'desc') {
  return (left: SelectablePin, right: SelectablePin) => {
    const delta =
      direction === 'asc'
        ? left.addedAt.localeCompare(right.addedAt)
        : right.addedAt.localeCompare(left.addedAt);
    if (delta !== 0) return delta;
    const lineDelta =
      (left.importLine ?? Number.MAX_SAFE_INTEGER) - (right.importLine ?? Number.MAX_SAFE_INTEGER);
    return lineDelta !== 0 ? lineDelta : left.id.localeCompare(right.id);
  };
}

export function selectPins(
  pins: SelectablePin[],
  quantity: number,
  strategy: StockSelectionStrategy,
  manualIds: string[] = [],
): SelectablePin[] {
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new Error('INVALID_QUANTITY');
  }
  const pool = [...pins];
  let ordered: SelectablePin[];
  if (strategy === 'manual') {
    const byId = new Map(pool.map((pin) => [pin.id, pin]));
    ordered = manualIds.map((id) => {
      const pin = byId.get(id);
      if (!pin) throw new Error('PIN_NOT_AVAILABLE');
      return pin;
    });
    if (ordered.length !== quantity) throw new Error('INVALID_QUANTITY');
  } else if (strategy === 'fifo') {
    ordered = pool.sort(byAdded('asc'));
  } else if (strategy === 'lifo') {
    ordered = pool.sort(byAdded('desc'));
  } else if (strategy === 'lowestCost') {
    ordered = pool.sort((left, right) => {
      const cost = parseMoney(left.cost).comparedTo(parseMoney(right.cost));
      return cost === 0 ? byAdded('asc')(left, right) : cost;
    });
  } else if (strategy === 'highestCost') {
    ordered = pool.sort((left, right) => {
      const cost = parseMoney(right.cost).comparedTo(parseMoney(left.cost));
      return cost === 0 ? byAdded('asc')(left, right) : cost;
    });
  } else {
    // 'nearestExpiry' was removed from the strategy enum: pins carry no
    // expiry dates, so it always behaved like fifo. Any legacy value that
    // still reaches this helper falls back to fifo ordering.
    ordered = pool.sort(byAdded('asc'));
  }
  if (ordered.length < quantity) throw new Error('INSUFFICIENT_STOCK');
  return ordered.slice(0, quantity);
}

export function pinExpiryState(
  expiryDate: string | null,
  now: Date,
  warningDays: number,
): 'ok' | 'expiring' | 'expired' {
  if (!expiryDate) return 'ok';
  const expiry = new Date(`${expiryDate}T00:00:00.000Z`);
  if (now.getTime() >= expiry.getTime()) return 'expired';
  const warning = new Date(expiry.getTime() - warningDays * 24 * 60 * 60 * 1000);
  if (now.getTime() >= warning.getTime()) return 'expiring';
  return 'ok';
}
