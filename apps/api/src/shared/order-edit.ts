import { z } from 'zod';
import { moneyStringSchema } from './commerce';

export const orderEditInputSchema = z
  .object({
    operationId: z.string().min(1).max(64),
    expectedStateToken: z.string().regex(/^[a-f0-9]{64}$/),
    date: z.string().datetime(),
    totalSellPrice: moneyStringSchema.refine(
      (value) => /^\d+(\.\d{1,2})?$/.test(value),
      'Invoice must have at most two decimals',
    ),
    lineCosts: z
      .array(z.object({ lineId: z.string().uuid(), nativeTotal: moneyStringSchema }).strict())
      .max(50),
    // One-off ("Others") line edits (plan section 7.2): existing lines only --
    // there is deliberately no way to add a line of either type through edit.
    oneOffLines: z
      .array(
        z
          .object({
            lineId: z.string().uuid(),
            name: z.string().trim().min(1).max(200).optional(),
            quantity: z.number().int().min(1).max(5000).optional(),
            nativeUnitCost: moneyStringSchema.optional(),
            sellUnitUsd: moneyStringSchema
              .refine((value) => Number(value) > 0, 'Selling price must be positive')
              .optional(),
            codes: z.array(z.string().min(1).max(500)).max(5000).optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
    paidDifference: z.boolean(),
    refundConfirmed: z.boolean(),
    customerName: z.string().trim().max(200).nullable().optional(),
  })
  .strict();
export type OrderEditInput = z.infer<typeof orderEditInputSchema>;
export interface OrderEditStateDto {
  id: string;
  number: number;
  status: string;
  accountingVersion: number;
  ownerId: string;
  expectedStateToken: string;
  totalSellPrice: string;
  paidAmount: string;
  costUsdSnapshot: string;
  saleCurrency: 'USD' | 'EGP';
  customerName: string | null;
  contactId: string | null;
  sellingRateSnapshot: string | null;
  lines: {
    id: string;
    source: string;
    quantity: number;
    productName?: string | null;
    purchaseAssetSnapshot: string;
    nativeUnitsTotal: string;
    usdPerUnitSnapshot: string | null;
    productId: string | null;
    isOneOff: boolean;
    returnedQuantity: number;
    nativeUnitCostSnapshot: string | null;
    sellUnitUsdSnapshot: string | null;
    sellTotalUsdSnapshot: string | null;
    hasExternalCodes: boolean;
  }[];
}
export interface OrderEditPreview {
  expectedStateToken: string;
  totalSellPrice: string;
  paidAmount: string;
  remaining: string;
  additionalPayment: string;
  refund: string;
  costUsdSnapshot: string;
  usdListTotal: string;
  needsCustomer: boolean;
  needsRefundConfirmation: boolean;
  paidDifferenceAllowed: boolean;
  changed: boolean;
  lineChanges: {
    lineId: string;
    asset: string;
    nativeTotal: string;
    nativeDelta: string;
    costUsd: string;
    costUsdDelta: string;
  }[];
  oneOffChanges: {
    lineId: string;
    name: string | null;
    quantity: number;
    sellUnitUsd: string | null;
    sellTotalUsd: string | null;
    sellTotal: string | null;
    codes: string[] | null;
  }[];
}
export interface OrderEditHistory {
  id: string;
  date: string;
  beforeTotal: string;
  afterTotal: string;
  beforeCost: string;
  afterCost: string;
  additionalPayment: string;
  refund: string;
}
