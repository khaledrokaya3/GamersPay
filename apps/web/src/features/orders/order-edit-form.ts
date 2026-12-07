import {
  orderEditInputSchema,
  type OrderEditInput,
  type OrderEditStateDto,
} from '../../contract/order-edit';
import { Decimal } from '../../contract/money';
import { formatAmount } from '../../shared/lib/format';

export interface OrderEditDraft {
  totalSellPrice: string;
  lineCosts: Record<string, string>;
  // Task 7 §7: per-line editors for one-off ("Others") lines. `codes` is the
  // textarea text; empty means "keep the current codes".
  oneOffLines: Record<
    string,
    { name: string; quantity: string; nativeUnitCost: string; sellUnitUsd: string; codes: string }
  >;
  paidDifference: boolean;
  refundConfirmed: boolean;
  customerName: string;
}
type EditStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
function key(ownerId: string, orderId: string) {
  if (!ownerId || !orderId) throw Error('Authenticated owner and order required');
  return `moneytracker:order-edit:${ownerId.toLowerCase()}:${orderId.toLowerCase()}`;
}
export function readPendingEdit(
  storage: EditStorage,
  ownerId: string,
  orderId: string,
): OrderEditInput | null {
  const value = storage.getItem(key(ownerId, orderId));
  return value === null ? null : orderEditInputSchema.parse(JSON.parse(value));
}
export function createEditDraft(
  state: OrderEditStateDto,
  pending: OrderEditInput | null,
): OrderEditDraft {
  return {
    totalSellPrice: pending?.totalSellPrice ?? formatAmount(state.totalSellPrice),
    lineCosts: Object.fromEntries(
      state.lines
        .filter((line) => line.source === 'TopUp')
        .map((line) => [
          line.id,
          pending?.lineCosts.find((cost) => cost.lineId.toLowerCase() === line.id.toLowerCase())
            ?.nativeTotal ?? formatAmount(line.nativeUnitsTotal),
        ]),
    ),
    oneOffLines: Object.fromEntries(
      state.lines
        .filter((line) => line.isOneOff)
        .map((line) => {
          const pendingLine = pending?.oneOffLines?.find(
            (entry) => entry.lineId.toLowerCase() === line.id.toLowerCase(),
          );
          return [
            line.id,
            {
              name: pendingLine?.name ?? line.productName ?? '',
              quantity: String(pendingLine?.quantity ?? line.quantity),
              nativeUnitCost:
                pendingLine?.nativeUnitCost ??
                (line.nativeUnitCostSnapshot ? formatAmount(line.nativeUnitCostSnapshot) : ''),
              sellUnitUsd:
                pendingLine?.sellUnitUsd ??
                (line.sellUnitUsdSnapshot ? formatAmount(line.sellUnitUsdSnapshot) : ''),
              codes: pendingLine?.codes?.join('\n') ?? '',
            },
          ];
        }),
    ),
    paidDifference: pending?.paidDifference ?? false,
    refundConfirmed: pending?.refundConfirmed ?? false,
    customerName: pending?.customerName ?? state.customerName ?? '',
  };
}
export async function submitOrderEdit<T>(
  storage: EditStorage,
  ownerId: string,
  orderId: string,
  input: OrderEditInput,
  send: (input: OrderEditInput) => Promise<T>,
): Promise<T> {
  const previous = readPendingEdit(storage, ownerId, orderId),
    command = previous && editIntent(previous) === editIntent(input) ? previous : input;
  const storageKey = key(ownerId, orderId);
  storage.setItem(storageKey, JSON.stringify(command));
  let received = false;
  try {
    const result = await send(command);
    received = true;
    storage.removeItem(storageKey);
    return result;
  } catch (error) {
    const status =
      error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
    const details = error && typeof error === 'object' && 'details' in error ? error.details : null;
    const rolledBack =
      details &&
      typeof details === 'object' &&
      'orderEditNotCommitted' in details &&
      details.orderEditNotCommitted === true;
    if (!received && (rolledBack || (!previous && [400, 403, 404, 409, 422].includes(status)))) {
      storage.removeItem(storageKey);
    }
    throw error;
  }
}

// A normal Save may replace an older failed draft. Only an unchanged command
// against the same order state reuses its operation identity for safe replay.
function editIntent(input: OrderEditInput): string {
  return JSON.stringify({
    expectedStateToken: input.expectedStateToken,
    totalSellPrice: new Decimal(input.totalSellPrice).toFixed(2),
    lineCosts: input.lineCosts
      .map((line) => ({
        lineId: line.lineId.toLowerCase(),
        nativeTotal: new Decimal(line.nativeTotal).toFixed(4),
      }))
      .sort((a, b) => a.lineId.localeCompare(b.lineId)),
    oneOffLines: (input.oneOffLines ?? [])
      .map((line) => ({
        lineId: line.lineId.toLowerCase(),
        name: line.name ?? null,
        quantity: line.quantity ?? null,
        nativeUnitCost: line.nativeUnitCost ?? null,
        sellUnitUsd: line.sellUnitUsd ?? null,
        codes: line.codes ?? null,
      }))
      .sort((a, b) => a.lineId.localeCompare(b.lineId)),
    paidDifference: input.paidDifference,
    refundConfirmed: input.refundConfirmed,
    customerName: input.customerName?.trim() || null,
  });
}
