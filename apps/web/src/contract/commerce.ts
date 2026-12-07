import { z } from 'zod';
import { selectionStrategySchema, type StockSelectionStrategy } from './schemas.js';
import { parseMoney } from './money.js';

export const stockSelectionStrategySchema = selectionStrategySchema;
export type { StockSelectionStrategy };

export const PurchaseAsset = {
  USD: 'USD',
  HUAWEI: 'HUAWEI',
  CNY: 'CNY',
} as const;
export type PurchaseAsset = (typeof PurchaseAsset)[keyof typeof PurchaseAsset];
export const purchaseAssetSchema = z.enum(['USD', 'HUAWEI', 'CNY']);
export const walletAssetSchema = z.enum(['USD', 'HUAWEI', 'CNY', 'EGP']);
export type WalletAsset = z.infer<typeof walletAssetSchema>;

export const SaleCurrency = {
  USD: 'USD',
  EGP: 'EGP',
} as const;
export type SaleCurrency = (typeof SaleCurrency)[keyof typeof SaleCurrency];
export const saleCurrencySchema = z.enum(['USD', 'EGP']);

export const DebtCurrency = {
  USD: 'USD',
  CNY: 'CNY',
  EGP: 'EGP',
} as const;
export type DebtCurrency = (typeof DebtCurrency)[keyof typeof DebtCurrency];
export const debtCurrencySchema = z.enum(['USD', 'CNY', 'EGP']);

export const FulfillmentKind = {
  Cards: 'Cards',
  TopUp: 'TopUp',
} as const;
export type FulfillmentKind = (typeof FulfillmentKind)[keyof typeof FulfillmentKind];
export const fulfillmentKindSchema = z.enum(['Cards', 'TopUp']);

export interface Actor {
  userId: string;
  ipAddress: string | null;
}

export const actorSchema = z.object({
  userId: z.string().uuid(),
  ipAddress: z.string().nullable(),
});

export const decimalStringSchema = z
  .string()
  .regex(/^-?\d+(\.\d+)?$/, 'Invalid decimal string format');

export const moneyStringSchema = z
  .string()
  .max(40)
  .regex(/^\d+(\.\d{1,4})?$/, 'Must be a valid nonnegative decimal with at most 4 places')
  .refine(
    (value) => /^\d+(\.\d+)?$/.test(value) && parseMoney(value).lt('100000000000000'),
    'Amount exceeds supported range',
  );

export const rateStringSchema = z
  .string()
  .max(40)
  .regex(/^\d+(\.\d{1,12})?$/, 'Rate must have at most 12 decimal places')
  .refine(
    (value) =>
      /^\d+(\.\d+)?$/.test(value) &&
      parseMoney(value).gt(0) &&
      parseMoney(value).lt('10000000000000000'),
    'Rate must be positive and within range',
  );

export const orderLineDraftSchema = z.discriminatedUnion('source', [
  z
    .object({
      source: z.literal('Stock'),
      productId: z.string().uuid(),
      quantity: z.number().int().min(1).max(5000),
      strategy: stockSelectionStrategySchema,
    })
    .strict(),
  z
    .object({
      source: z.literal('External'),
      productId: z.string().uuid(),
      quantity: z.number().int().min(1).max(5000),
      nativeUnitCost: moneyStringSchema.optional(),
      sellUnitUsd: moneyStringSchema
        .refine((value) => Number(value) > 0, 'Selling price must be positive')
        .optional(),
      codes: z.array(z.string().min(1).max(500)).max(5000).optional(),
    })
    .strict(),
  z
    .object({
      source: z.literal('TopUp'),
      productId: z.string().uuid(),
      quantity: z.number().int().min(1).max(5000),
      nativeTotalCost: moneyStringSchema
        .refine((value) => parseMoney(value).gt(0), 'Cost must be positive')
        .optional(),
    })
    .strict(),
  // One-off ("Others") line: no catalog product. Draft-only variant; it is
  // normalised at quote time to the stored source External (Cards) / TopUp.
  z
    .object({
      source: z.literal('OneOff'),
      fulfillmentKind: fulfillmentKindSchema,
      name: z.string().trim().min(1).max(200),
      quantity: z.number().int().min(1).max(5000),
      purchaseAsset: purchaseAssetSchema,
      nativeUnitCost: moneyStringSchema,
      nativeTotalCost: moneyStringSchema
        .refine((value) => parseMoney(value).gt(0), 'Cost must be positive')
        .optional(),
      sellUnit: moneyStringSchema.refine(
        (value) => Number(value) > 0,
        'Selling price must be positive',
      ),
      sellCurrency: saleCurrencySchema,
      codes: z.array(z.string().min(1).max(500)).max(5000).optional(),
      // Codes claimed from a cancelled one-off line's in-the-air pool (plan
      // section 17): the server takes the plaintext from the source line's
      // encrypted blob; the draft carries hashes only.
      claim: z
        .object({
          sourceLineId: z.string().uuid(),
          codeHashes: z.array(z.string().min(1).max(256)).min(1).max(5000),
        })
        .strict()
        .optional(),
    })
    .strict(),
]);
export type OrderLineDraft = z.infer<typeof orderLineDraftSchema>;

export const orderDraftV2Schema = z
  .object({
    operationId: z.string().min(1).max(64),
    date: z.string().datetime(),
    saleCurrency: saleCurrencySchema,
    fullyPaid: z.boolean(),
    paidAmount: moneyStringSchema.optional(),
    contactId: z.string().uuid().nullable().optional(),
    customerName: z.string().max(200).nullable().optional(),
    saveContact: z.boolean().optional(),
    notes: z.string().max(2000).nullable().optional(),
    warningDays: z.number().int().min(1).max(365).default(3),
    lines: z.array(orderLineDraftSchema).min(1).max(50),
    totalSellPriceOverride: z
      .string()
      .regex(/^\d+(\.\d{1,2})?$/, 'Invoice total must have at most two decimal places')
      .refine(
        (value) => moneyStringSchema.safeParse(value).success && parseMoney(value).gt(0),
        'Invoice total must be positive and within range',
      )
      .optional(),
    expectedPricingToken: z.string().max(128).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    // No mixing (plan section 4.2): an order is all-catalog or all-Others.
    const hasCatalog = data.lines.some((line) => line.source !== 'OneOff');
    const hasOneOff = data.lines.some((line) => line.source === 'OneOff');
    if (hasCatalog && hasOneOff) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Catalog products and Others products cannot be mixed in one order',
        path: ['lines'],
      });
    }
    // Duplicate product lines check (catalog lines only; one-off lines have no
    // productId and may repeat, even with the same typed name).
    const productIds = new Set<string>();
    for (const line of data.lines) {
      if (line.source === 'OneOff') continue;
      const pid = String(line.productId);
      if (productIds.has(pid)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Duplicate product in order lines is not allowed',
          path: ['lines'],
        });
        break;
      }
      productIds.add(pid);
    }
    if (
      data.totalSellPriceOverride &&
      data.lines.some(
        (line) =>
          line.source !== 'TopUp' &&
          !(line.source === 'OneOff' && line.fulfillmentKind === 'TopUp'),
      )
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Invoice total override is only supported for TopUp orders',
        path: ['totalSellPriceOverride'],
      });
    }

    // External codes length validation (catalog External and one-off Cards).
    for (let i = 0; i < data.lines.length; i++) {
      const line = data.lines[i]!;
      const isCardsExternal =
        line.source === 'External' ||
        (line.source === 'OneOff' && line.fulfillmentKind === 'Cards');
      if (isCardsExternal && line.codes && line.codes.length > 0) {
        if (line.codes.length !== line.quantity) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `External line codes count (${line.codes.length}) must match quantity (${line.quantity})`,
            path: ['lines', i, 'codes'],
          });
        }
      }
    }

    // One-off line rules (plan section 4.2).
    for (let i = 0; i < data.lines.length; i++) {
      const line = data.lines[i]!;
      if (line.source !== 'OneOff') continue;
      if (line.fulfillmentKind === 'Cards' && line.purchaseAsset !== 'USD') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Others card orders can only be purchased in USD',
          path: ['lines', i, 'purchaseAsset'],
        });
      }
      if (line.fulfillmentKind === 'TopUp' && line.codes && line.codes.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'TopUp lines cannot carry codes',
          path: ['lines', i, 'codes'],
        });
      }
      if (line.fulfillmentKind === 'Cards' && line.nativeTotalCost !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Total cost override is only supported for TopUp lines',
          path: ['lines', i, 'nativeTotalCost'],
        });
      }
      if (line.claim) {
        if (line.fulfillmentKind !== 'Cards') {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Code claims are only supported for card orders',
            path: ['lines', i, 'claim'],
          });
        }
        if (line.codes && line.codes.length > 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'A claimed line cannot also carry typed codes',
            path: ['lines', i, 'codes'],
          });
        }
        if (line.claim.codeHashes.length !== line.quantity) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Claimed codes count must match quantity',
            path: ['lines', i, 'claim'],
          });
        }
      }
    }
  });

export type OrderDraftV2 = z.infer<typeof orderDraftV2Schema>;

export interface OrderQuoteLineDto {
  productId: string | null;
  name: string | null;
  oneOff: boolean;
  source: 'Stock' | 'External' | 'TopUp';
  quantity: number;
  purchaseAsset: PurchaseAsset;
  nativeUnitsTotal: string;
  usdPerUnitSnapshot: string | null;
  lineCostUsd: string;
  sellUnitUsd: string;
  sellTotalUsd: string;
  sellTotal: string;
  pins?: string[];
}

export interface OrderQuoteDto {
  saleCurrency: SaleCurrency;
  totalSellPrice: string;
  paidAmount: string;
  debtAmount: string;
  usdListTotal: string;
  costUsdSnapshot: string;
  estimatedMarginUsd: string;
  pricingToken: string;
  lines: OrderQuoteLineDto[];
  needsReturnedConfirm: boolean;
  needsExpiredConfirm: boolean;
}

export interface OrderCreateResultDto {
  id: string;
  number: number;
  quote: OrderQuoteDto;
  downloadableCodeCount: number;
}

export interface WalletStateDto {
  asset: WalletAsset;
  balance: string;
  usdPerUnit: string | null;
  valuationUsd: string | null;
  version: number;
  stats: {
    purchasedUnits: string;
    spentUnits: string;
    receivedUnits: string;
    convertedUnits: string;
    purchaseCostUsd: string;
  };
}

export interface WalletSummaryDto {
  initializationRequired: boolean;
  cutoverAt: string;
  wallets: WalletStateDto[];
  exchange: {
    egpPerUsd: string | null;
    version: number;
  };
}

export interface WalletEntryDto {
  order?: WalletOrderDetails;
  receivedAmount?: string;
  receivedCurrency?: string;
  receivedUsd?: string;
  usdEffect?: string;
  id: string;
  operationId: string;
  effectKey: string;
  asset: WalletAsset;
  units: string;
  kind: string;
  orderId: string | null;
  orderLineId: string | null;
  paymentId: string | null;
  allocationId: string | null;
  reversalOf: string | null;
  rateSnapshot: string | null;
  incomeEligible: boolean;
  createdAt: string;
  originalUsdAmount?: string;
  correctedUsdAmount?: string;
  effectiveUsdAmount?: string;
}

export interface WalletEntryPageDto {
  summary?: WalletDaySummary;
  rows: WalletEntryDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface WalletDaySummary {
  resultUsd: string;
  receivedUsd: string;
  receivedEgp: string;
  receivedEgpUsd: string;
  unvaluedEgp: string;
  nativeMovement: string;
  procurementUsd: string;
  orderCostUsd: string;
}
export interface WalletOrderDetails {
  profitUsd?: string | null;
  id: string;
  number: number;
  customerName: string | null;
  status: string;
  saleCurrency: 'USD' | 'EGP';
  totalSellPrice: string;
  paidAmount: string;
  costUsdSnapshot: string;
  lines: {
    id: string;
    gameName: string;
    subcategoryName: string;
    productName: string;
    gameImageUrl?: string | null;
    quantity: number;
    asset: string;
    costUsd: string;
    sellTotal: string;
    nativeUnits: string;
    profitUsd?: string | null;
  }[];
}

export const openingNativeWalletSchema = z
  .object({
    asset: z.enum(['HUAWEI', 'CNY']),
    units: moneyStringSchema,
    usdPerUnit: rateStringSchema.nullable(),
  })
  .strict();

export const openingEgpLotSchema = z
  .object({
    amount: moneyStringSchema,
    incomeEligible: z.boolean(),
  })
  .strict();

export const openingInputSchema = z
  .object({
    operationId: z.string().min(1).max(64),
    nativeWallets: z.array(openingNativeWalletSchema).length(2),
    egpLots: z.array(openingEgpLotSchema).max(2),
  })
  .strict()
  .superRefine((data, ctx) => {
    const assets = new Set(data.nativeWallets.map((w) => w.asset));
    if (!assets.has('HUAWEI') || !assets.has('CNY')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'nativeWallets must contain exactly HUAWEI and CNY entries',
        path: ['nativeWallets'],
      });
    }

    for (const nw of data.nativeWallets) {
      if (nw.asset === 'HUAWEI' && !parseMoney(nw.units).isInteger()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Huawei points must be whole numbers',
          path: ['nativeWallets'],
        });
      }
      const units = Number(nw.units);
      if (units > 0 && (!nw.usdPerUnit || Number(nw.usdPerUnit) <= 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `usdPerUnit is required and must be positive when units > 0 for ${nw.asset}`,
          path: ['nativeWallets'],
        });
      }
    }

    if (
      data.egpLots.length === 2 &&
      data.egpLots[0]!.incomeEligible === data.egpLots[1]!.incomeEligible
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'egpLots must have distinct incomeEligible classifications',
        path: ['egpLots'],
      });
    }
  });

export type OpeningInput = z.infer<typeof openingInputSchema>;

export const purchaseInputSchema = z
  .object({
    operationId: z.string().min(1).max(64),
    unitsReceived: moneyStringSchema.refine((v) => Number(v) > 0, 'unitsReceived must be positive'),
    usdPaid: moneyStringSchema.refine((v) => Number(v) > 0, 'usdPaid must be positive'),
    date: z.string().datetime(),
    note: z.string().max(2000).nullable().optional(),
  })
  .strict();
export type PurchaseInput = z.infer<typeof purchaseInputSchema>;

export const sellingRateInputSchema = z
  .object({
    operationId: z.string().min(1).max(64),
    egpPerUsd: rateStringSchema,
    expectedVersion: z.number().int().min(1),
  })
  .strict();
export type SellingRateInput = z.infer<typeof sellingRateInputSchema>;

export const conversionInputSchema = z
  .object({
    operationId: z.string().min(1).max(64),
    usdReceived: moneyStringSchema
      .refine((v) => Number(v) > 0, 'usdReceived must be positive')
      .optional(),
    egpSpent: moneyStringSchema
      .refine((v) => Number(v) > 0, 'egpSpent must be positive')
      .optional(),
    egpPerUsd: rateStringSchema,
    date: z.string().datetime(),
  })
  .strict()
  .refine((input) => Boolean(input.usdReceived) !== Boolean(input.egpSpent), {
    message: 'Enter exactly one conversion amount',
  });
export type ConversionInput = z.infer<typeof conversionInputSchema>;

export const equityCorrectionCurrencySchema = z.enum(['USD', 'EGP', 'HUAWEI', 'CNY']);
export type EquityCorrectionCurrency = z.infer<typeof equityCorrectionCurrencySchema>;

export const equityCorrectionInputSchema = z
  .object({
    operationId: z.string().min(1).max(64),
    currency: equityCorrectionCurrencySchema,
    amount: moneyStringSchema.refine((v) => Number(v) > 0, 'amount must be positive'),
    direction: z.enum(['Increase', 'Decrease']),
    reason: z.string().min(10, 'reason must be at least 10 characters').max(500),
    confirmation: z.literal('CONFIRM'),
    date: z.string().datetime().optional(),
  })
  .strict();
export type EquityCorrectionInput = z.infer<typeof equityCorrectionInputSchema>;

export interface OperationResultDto<T = unknown> {
  operationId: string;
  success: boolean;
  data?: T;
}

export interface CatalogProductDto {
  id: string;
  name: string;
  purchasePrice: string | null;
  defaultSellPrice: string | null;
  pricingVersion: number;
  pricingReady: {
    stock: boolean;
    procurement: boolean;
  };
  stockCount: number;
  stockValue: string;
  active?: boolean;
  archivedAt?: string | null;
}

export interface CatalogSubcategoryDto {
  id: string;
  name: string;
  fulfillmentKind: FulfillmentKind;
  purchaseAsset: PurchaseAsset;
  stockOwner: 'website' | 'bot';
  products: CatalogProductDto[];
  archivedAt?: string | null;
}

export interface CatalogGameDto {
  id: string;
  name: string;
  imageUrl: string | null;
  imageVersion: number | null;
  subcategories: CatalogSubcategoryDto[];
  archivedAt?: string | null;
}

export interface CatalogTreeDto {
  games: CatalogGameDto[];
}
