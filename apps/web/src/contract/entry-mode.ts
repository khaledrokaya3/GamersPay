import { z } from 'zod';
import { moneyStringSchema, rateStringSchema } from './commerce';

export const entryModeSectionSchema = z.enum([
  'balances',
  'stock',
  'debts',
  'bills',
  'investments',
  'bot',
]);
export type EntryModeSection = z.infer<typeof entryModeSectionSchema>;

export const entryModeSectionConfirmationSchema = z.object({
  section: entryModeSectionSchema,
  confirmed: z.boolean(),
});
export type EntryModeSectionConfirmation = z.infer<typeof entryModeSectionConfirmationSchema>;

export const entryModeBalancesDraftSchema = z.object({
  usdCash: moneyStringSchema.nullable().optional(),
  huaweiUnits: moneyStringSchema.nullable().optional(),
  huaweiUsdPerUnit: rateStringSchema.nullable().optional(),
  cnyUnits: moneyStringSchema.nullable().optional(),
  cnyUsdPerUnit: rateStringSchema.nullable().optional(),
  egpPerUsd: rateStringSchema.nullable().optional(),
  botUnspentUsd: moneyStringSchema.nullable().optional(),
  botUnspentEgp: moneyStringSchema.nullable().optional(),
  startWithoutBot: z.boolean().default(false),
});
export type EntryModeBalancesDraft = z.infer<typeof entryModeBalancesDraftSchema>;

export const entryModeEgpLotDraftSchema = z.object({
  id: z.string().uuid().optional(),
  amount: moneyStringSchema,
  rateSnapshot: rateStringSchema.nullable().optional(),
  incomeEligible: z.boolean().default(false),
  note: z.string().max(200).nullable().optional(),
});
export type EntryModeEgpLotDraft = z.infer<typeof entryModeEgpLotDraftSchema>;

export const entryModeStockDraftInputSchema = z.object({
  productId: z.string().uuid(),
  costPrice: moneyStringSchema,
  expiryDate: z.string().nullable().optional(),
  vendorId: z.string().uuid().nullable().optional(),
  codes: z.array(z.string().min(1)).min(1).max(5000),
  operationId: z.string().min(1).max(64).optional(),
});
export type EntryModeStockDraftInput = z.infer<typeof entryModeStockDraftInputSchema>;

export const entryModeStockItemViewSchema = z.object({
  id: z.string().uuid(),
  productId: z.string().uuid(),
  costPrice: z.string(),
  expiryDate: z.string().nullable(),
  vendorId: z.string().uuid().nullable(),
  maskedCode: z.string(),
  batchOperationId: z.string(),
  createdAt: z.string(),
});
export type EntryModeStockItemView = z.infer<typeof entryModeStockItemViewSchema>;

export const entryModeDebtDraftSchema = z.object({
  id: z.string().uuid().optional(),
  direction: z.enum(['Lent', 'Borrowed']),
  personName: z.string().min(1).max(200),
  contactId: z.string().uuid().nullable().optional(),
  principal: moneyStringSchema,
  paidAmount: moneyStringSchema,
  currency: z.enum(['USD', 'EGP', 'CNY']),
  dueDate: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});
export type EntryModeDebtDraft = z.infer<typeof entryModeDebtDraftSchema>;

export const entryModeBillDraftSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1).max(200),
  amount: moneyStringSchema,
  frequency: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
  interval: z.number().int().min(1).default(1),
  anchorDate: z.string(),
  nextDueDate: z.string(),
  categoryId: z.string().uuid().nullable().optional(),
});
export type EntryModeBillDraft = z.infer<typeof entryModeBillDraftSchema>;

export const entryModeInvestmentDraftSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1).max(200),
  kind: z.enum(['direct_stocks', 'clouds', 'gold_funds', 'equity_funds']),
  amountEgp: moneyStringSchema,
  startDate: z.string(),
  detailsJson: z.string().nullable().optional(),
});
export type EntryModeInvestmentDraft = z.infer<typeof entryModeInvestmentDraftSchema>;

export const entryModeStatusDtoSchema = z.object({
  entryModeActive: z.boolean(),
  isLive: z.boolean(),
  cutoverAt: z.string().nullable(),
  initializedAt: z.string().nullable(),
  balancesConfirmed: z.boolean(),
  stockConfirmed: z.boolean(),
  debtsConfirmed: z.boolean(),
  billsConfirmed: z.boolean(),
  investmentsConfirmed: z.boolean(),
  botConfirmed: z.boolean(),
  backupAcknowledged: z.boolean().optional().default(true),
});
export type EntryModeStatusDto = z.infer<typeof entryModeStatusDtoSchema>;

export const entryModeValidationIssueSchema = z.object({
  path: z.string(),
  messageEn: z.string(),
  messageAr: z.string(),
});
export type EntryModeValidationIssue = z.infer<typeof entryModeValidationIssueSchema>;

export const entryModePreviewDtoSchema = z.object({
  totalCapitalUsd: z.string(),
  openingProfitUsd: z.string(),
  breakdown: z.object({
    usdCashBalance: z.string(),
    stockCount: z.number(),
    stockValueUsd: z.string(),
    egpBalance: z.string(),
    egpValueUsd: z.string(),
    huaweiUnits: z.string(),
    huaweiValueUsd: z.string(),
    cnyUnits: z.string(),
    cnyValueUsd: z.string(),
    investmentsPrincipalEgp: z.string(),
    investmentsValueUsd: z.string(),
    botUnspentUsd: z.string(),
    botUnspentEgp: z.string(),
    botUnspentTotalUsd: z.string(),
    debtsLentUsd: z.string(),
    debtsBorrowedUsd: z.string(),
    debtsNetUsd: z.string(),
  }),
  rates: z.object({
    egpPerUsd: z.string().nullable(),
    huaweiUsdPerUnit: z.string().nullable(),
    cnyUsdPerUnit: z.string().nullable(),
  }),
  sections: z.object({
    balances: z.object({ confirmed: z.boolean(), count: z.number() }),
    stock: z.object({ confirmed: z.boolean(), count: z.number() }),
    debts: z.object({ confirmed: z.boolean(), count: z.number() }),
    bills: z.object({ confirmed: z.boolean(), count: z.number() }),
    investments: z.object({ confirmed: z.boolean(), count: z.number() }),
    bot: z.object({ confirmed: z.boolean(), count: z.number() }),
  }),
  errors: z.array(entryModeValidationIssueSchema),
  warnings: z.array(entryModeValidationIssueSchema),
  previewToken: z.string(),
  canGoLive: z.boolean(),
});
export type EntryModePreviewDto = z.infer<typeof entryModePreviewDtoSchema>;

export const goLiveInputSchema = z.object({
  operationId: z.string().min(1).max(64),
  previewToken: z.string().min(1),
  confirmation: z.literal('GO LIVE'),
  backupAcknowledged: z.boolean().optional().default(true),
});
export type GoLiveInput = z.infer<typeof goLiveInputSchema>;
export const entryModePackageCostInputSchema = z.object({
  costUsd: moneyStringSchema,
  confirmOverwrite: z.boolean().optional(),
});
export type EntryModePackageCostInput = z.infer<typeof entryModePackageCostInputSchema>;

export const entryModeStockPackageDtoSchema = z.object({
  packageId: z.string(),
  packageName: z.string(),
  priceUsd: z.string(),
  priceEgp: z.string(),
  availableCount: z.number().int().nonnegative(),
  soldCount: z.number().int().nonnegative(),
  removedCount: z.number().int().nonnegative(),
  costUsdPerCard: z.string().nullable(),
  totalValueUsd: z.string(),
});
export type EntryModeStockPackageDto = z.infer<typeof entryModeStockPackageDtoSchema>;
