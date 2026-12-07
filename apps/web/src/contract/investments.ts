import { z } from 'zod';
import { moneyStringSchema } from './commerce';

export const investmentCurrencySchema = z.literal('EGP');
const positiveAmount = moneyStringSchema.refine((value) => Number(value) > 0, 'Must be positive');

export const investmentKinds = ['direct_stocks', 'clouds', 'gold_funds', 'equity_funds'] as const;
export type InvestmentKind = (typeof investmentKinds)[number];

export const goldTypeModes = ['digital', 'physical'] as const;
export type GoldTypeMode = (typeof goldTypeModes)[number];

export const goldKarats = [18, 21, 24] as const;
export type GoldKarat = (typeof goldKarats)[number];

export const equityFundKinds = ['growth', 'balanced', 'sector', 'index'] as const;
export type EquityFundKind = (typeof equityFundKinds)[number];

export const investmentRateModes = ['fixed', 'variable'] as const;
export type InvestmentRateMode = (typeof investmentRateModes)[number];

export const investmentStatuses = ['Active', 'Completed', 'Closed'] as const;
export type InvestmentStatus = (typeof investmentStatuses)[number];

export const investmentScheduleSchema = z
  .object({
    frequency: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
    percentage: z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/)
      .refine((value) => Number(value) >= 0 && Number(value) <= 100),
    paymentTime: z
      .string()
      .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
      .default('20:00'),
    timeZone: z.literal('Africa/Cairo').default('Africa/Cairo'),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).default([0, 1, 2, 3, 4, 5, 6]),
    heldReleaseWeekday: z.number().int().min(0).max(6).optional(),
    weekDay: z.number().int().min(0).max(6).default(0),
    monthDay: z.number().int().min(1).max(31).default(1),
    yearMonth: z.number().int().min(1).max(12).default(1),
    yearDay: z.number().int().min(1).max(31).default(1),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (new Set(value.weekdays).size !== value.weekdays.length)
      ctx.addIssue({ code: 'custom', path: ['weekdays'], message: 'Duplicate weekdays' });
    if (value.heldReleaseWeekday !== undefined) {
      if (value.frequency !== 'daily' || value.weekdays.length === 7) {
        ctx.addIssue({
          code: 'custom',
          path: ['heldReleaseWeekday'],
          message: 'Held return release day only applies to partial daily schedules',
        });
      } else if (!value.weekdays.includes(value.heldReleaseWeekday)) {
        ctx.addIssue({
          code: 'custom',
          path: ['heldReleaseWeekday'],
          message: 'Held return release day must be an active weekday',
        });
      }
    }
    if (
      value.frequency === 'yearly' &&
      value.yearDay > new Date(Date.UTC(2000, value.yearMonth, 0)).getUTCDate()
    )
      ctx.addIssue({ code: 'custom', path: ['yearDay'], message: 'Invalid month/day' });
  });
export type InvestmentSchedule = z.infer<typeof investmentScheduleSchema>;

function requireHeldReleaseWeekday(
  schedule: InvestmentSchedule,
  ctx: z.RefinementCtx,
  path: (string | number)[],
) {
  if (
    schedule.frequency === 'daily' &&
    schedule.weekdays.length < 7 &&
    schedule.heldReleaseWeekday === undefined
  ) {
    ctx.addIssue({
      code: 'custom',
      path,
      message: 'Held return release day is required for a partial daily schedule',
    });
  }
}

const createDirectStocksSchema = z.object({
  kind: z.literal('direct_stocks'),
  name: z.string().trim().min(1).max(200),
  currency: investmentCurrencySchema.default('EGP'),
  amount: positiveAmount,
  quantity: positiveAmount.nullable().optional(),
  startAt: z.string().datetime({ offset: true }),
  operationId: z.string().min(1).max(64),
});

const createCloudsSchema = z.object({
  kind: z.literal('clouds'),
  name: z.string().trim().min(1).max(200),
  currency: investmentCurrencySchema.default('EGP'),
  amount: positiveAmount,
  schedule: investmentScheduleSchema,
  rateMode: z.enum(investmentRateModes).default('fixed'),
  earningCap: positiveAmount.nullable().optional(),
  startAt: z.string().datetime({ offset: true }),
  operationId: z.string().min(1).max(64),
});

const createGoldFundsSchema = z.object({
  kind: z.literal('gold_funds'),
  name: z.string().trim().min(1).max(200),
  currency: investmentCurrencySchema.default('EGP'),
  typeMode: z.enum(goldTypeModes),
  karat: z.union([z.literal(18), z.literal(21), z.literal(24)]),
  weightGrams: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .refine((v) => Number(v) > 0, 'Weight must be positive'),
  expectedPriceId: z.string().uuid().optional(),
  purchasePricePerGram: positiveAmount.optional(),
  makingCharge: moneyStringSchema.optional().default('0'),
  startAt: z.string().datetime({ offset: true }),
  operationId: z.string().min(1).max(64),
});

const createEquityFundsSchema = z.object({
  kind: z.literal('equity_funds'),
  name: z.string().trim().min(1).max(200),
  currency: investmentCurrencySchema.default('EGP'),
  fundKind: z.enum(equityFundKinds),
  unitsCount: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .refine((v) => Number(v) > 0, 'Units must be positive'),
  unitPrice: positiveAmount,
  managementFeePercentage: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/)
    .optional(),
  startAt: z.string().datetime({ offset: true }),
  operationId: z.string().min(1).max(64),
});

export const investmentCreateSchema = z
  .discriminatedUnion('kind', [
    createDirectStocksSchema,
    createCloudsSchema,
    createGoldFundsSchema,
    createEquityFundsSchema,
  ])
  .superRefine((data, ctx) => {
    if (data.kind === 'clouds') {
      requireHeldReleaseWeekday(data.schedule, ctx, ['schedule', 'heldReleaseWeekday']);
    }
    if (data.kind === 'gold_funds') {
      if (data.typeMode === 'digital' && !data.expectedPriceId) {
        ctx.addIssue({
          code: 'custom',
          path: ['expectedPriceId'],
          message: 'Expected price ID is required for digital gold funding',
        });
      }
      if (data.typeMode === 'physical' && !data.purchasePricePerGram) {
        ctx.addIssue({
          code: 'custom',
          path: ['purchasePricePerGram'],
          message: 'Purchase price per gram is required for physical gold',
        });
      }
    }
  });
export type InvestmentCreateInput = z.infer<typeof investmentCreateSchema>;

export const investmentEditSchema = z
  .object({
    operationId: z.string().min(1).max(64),
    expectedVersion: z.number().int().positive(),
    name: z.string().trim().min(1).max(200).optional(),
    schedule: investmentScheduleSchema.optional(),
    earningCap: positiveAmount.nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.schedule) {
      requireHeldReleaseWeekday(data.schedule, ctx, ['schedule', 'heldReleaseWeekday']);
    }
  });
export type InvestmentEditInput = z.infer<typeof investmentEditSchema>;

const sellDirectStocksSchema = z.object({
  kind: z.literal('direct_stocks'),
  isFull: z.literal(true),
  saleAmount: positiveAmount,
  expectedVersion: z.number().int().positive(),
  operationId: z.string().min(1).max(64),
});

const sellCloudsSchema = z.object({
  kind: z.literal('clouds'),
  isFull: z.boolean(),
  withdrawAmount: positiveAmount.optional(),
  expectedVersion: z.number().int().positive(),
  operationId: z.string().min(1).max(64),
});

const sellGoldDigitalSchema = z.object({
  kind: z.literal('gold_digital'),
  isFull: z.boolean(),
  grams: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .optional(),
  expectedPriceId: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  operationId: z.string().min(1).max(64),
});

const sellGoldPhysicalSchema = z.object({
  kind: z.literal('gold_physical'),
  isFull: z.literal(true),
  saleAmount: positiveAmount,
  expectedVersion: z.number().int().positive(),
  operationId: z.string().min(1).max(64),
});

const sellEquityFundsSchema = z.object({
  kind: z.literal('equity_funds'),
  isFull: z.boolean(),
  units: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .optional(),
  expectedPriceId: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  operationId: z.string().min(1).max(64),
});

export const investmentSellSchema = z
  .discriminatedUnion('kind', [
    sellDirectStocksSchema,
    sellCloudsSchema,
    sellGoldDigitalSchema,
    sellGoldPhysicalSchema,
    sellEquityFundsSchema,
  ])
  .superRefine((data, ctx) => {
    if (!data.isFull) {
      if (data.kind === 'clouds' && !data.withdrawAmount) {
        ctx.addIssue({
          code: 'custom',
          path: ['withdrawAmount'],
          message: 'Withdraw amount is required for partial clouds withdrawal',
        });
      }
      if (data.kind === 'gold_digital' && !data.grams) {
        ctx.addIssue({
          code: 'custom',
          path: ['grams'],
          message: 'Grams amount is required for partial gold sale',
        });
      }
      if (data.kind === 'equity_funds' && !data.units) {
        ctx.addIssue({
          code: 'custom',
          path: ['units'],
          message: 'Units count is required for partial equity fund sale',
        });
      }
    }
  });
export type InvestmentSellInput = z.infer<typeof investmentSellSchema>;
export const investmentCloseSchema = investmentSellSchema;
export type InvestmentCloseInput = InvestmentSellInput;

const fundDirectStocksSchema = z.object({
  kind: z.literal('direct_stocks'),
  amount: positiveAmount,
  quantity: positiveAmount.nullable().optional(),
  operationId: z.string().min(1).max(64),
});

const fundCloudsSchema = z.object({
  kind: z.literal('clouds'),
  amount: positiveAmount,
  operationId: z.string().min(1).max(64),
});

const fundGoldDigitalSchema = z.object({
  kind: z.literal('gold_digital'),
  weightGrams: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .refine((v) => Number(v) > 0, 'Weight must be positive'),
  expectedPriceId: z.string().uuid(),
  operationId: z.string().min(1).max(64),
});

const fundGoldPhysicalSchema = z.object({
  kind: z.literal('gold_physical'),
  weightGrams: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .refine((v) => Number(v) > 0, 'Weight must be positive'),
  purchasePricePerGram: positiveAmount,
  makingCharge: moneyStringSchema.default('0'),
  operationId: z.string().min(1).max(64),
});

const fundEquityFundsSchema = z.object({
  kind: z.literal('equity_funds'),
  unitsCount: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .refine((v) => Number(v) > 0, 'Units must be positive'),
  unitPrice: positiveAmount,
  expectedPriceId: z.string().uuid().optional(),
  operationId: z.string().min(1).max(64),
});

export const investmentFundSchema = z.discriminatedUnion('kind', [
  fundDirectStocksSchema,
  fundCloudsSchema,
  fundGoldDigitalSchema,
  fundGoldPhysicalSchema,
  fundEquityFundsSchema,
]);
export type InvestmentFundInput = z.infer<typeof investmentFundSchema>;

export const setGoldPriceSchema = z.object({
  karat: z.union([z.literal(18), z.literal(21), z.literal(24)]),
  pricePerGram: positiveAmount,
  effectiveAt: z.string().datetime({ offset: true }).optional(),
});
export type SetGoldPriceInput = z.infer<typeof setGoldPriceSchema>;

export const updateEquityPriceSchema = z.object({
  unitPrice: positiveAmount,
  effectiveAt: z.string().datetime({ offset: true }).optional(),
  note: z.string().max(200).optional(),
});
export type UpdateEquityPriceInput = z.infer<typeof updateEquityPriceSchema>;

export const updateCloudRateSchema = z.object({
  percentage: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/)
    .refine((value) => Number(value) >= 0 && Number(value) <= 100),
  effectiveAt: z.string().datetime({ offset: true }).optional(),
});
export type UpdateCloudRateInput = z.infer<typeof updateCloudRateSchema>;

export interface InvestmentGoldPriceDto {
  id: string;
  karat: GoldKarat;
  pricePerGram: string;
  effectiveAt: string;
  createdAt: string;
}

export interface InvestmentPriceHistoryDto {
  id: string;
  investmentId: string;
  unitPrice: string;
  effectiveAt: string;
  note: string | null;
  createdAt: string;
}

export interface InvestmentRateHistoryDto {
  id: string;
  investmentId: string;
  percentage: string;
  effectiveAt: string;
  createdAt: string;
}

export interface InvestmentDto {
  id: string;
  name: string;
  kind: InvestmentKind;
  typeMode: GoldTypeMode | null;
  karat: GoldKarat | null;
  weightGrams: string | null;
  makingCharge: string;
  fundKind: EquityFundKind | null;
  unitPrice: string | null;
  unitsCount: string | null;
  managementFeePercentage: string | null;
  rateMode: InvestmentRateMode;
  costBasisEgp: string;
  earningCap: string | null;
  lifetimeEarned: string;
  extraParamsJson: string | null;
  currency: 'EGP';
  status: InvestmentStatus;
  principal: string;
  balance: string;
  pendingProfit: string;
  creditedProfit: string;
  realizedProfit: string;
  quantity: string | null;
  startAt: string;
  nextDueAt: string | null;
  version: number;
  schedule: InvestmentSchedule | null;
  processingError: string | null;
  latestPriceId?: string | null;
  priceNotSet?: boolean;
  expectedDailyReturn?: string | null;
}

export interface InvestmentEventDto {
  id: string;
  kind: string;
  amount: string;
  cashUnits: string;
  baseAmount: string | null;
  percentage: string | null;
  balanceAfter: string;
  pendingAfter: string;
  scheduledAt: string | null;
  createdAt: string;
}

export interface InvestmentSummaryDto {
  cash: { EGP: string };
  totals: {
    capital: string;
    balance: string;
    creditedProfit: string;
    heldProfit: string;
    realizedProfit: string;
    expectedDailyReturn: string;
  };
  byType: Record<
    InvestmentKind,
    {
      count: number;
      balance: string;
      costBasisEgp: string;
      expectedDailyReturn: string;
      percentageOfPortfolio: number;
    }
  >;
  investments: InvestmentDto[];
  goldPrices: Record<GoldKarat, InvestmentGoldPriceDto | null>;
}

export interface InvestmentDetailDto {
  investment: InvestmentDto;
  events: InvestmentEventDto[];
  priceHistory?: InvestmentPriceHistoryDto[];
  rateHistory?: InvestmentRateHistoryDto[];
  total: number;
  page: number;
  pageSize: number;
}
