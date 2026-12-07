import {
  investmentCreateSchema,
  investmentScheduleSchema,
  type InvestmentCreateInput,
  type InvestmentDto,
  type InvestmentSchedule,
  type InvestmentKind,
  type GoldTypeMode,
  type GoldKarat,
  type EquityFundKind,
} from '../../contract/investments';
import { Decimal } from '../../contract/money';
import { formatAmount } from '../../shared/lib/format';

export interface InvestmentDraft {
  name: string;
  kind: InvestmentKind | 'Stock' | 'Yield';
  currency: 'EGP';
  amount: string;
  startAt: string;
  quantity?: string;
  schedule?: InvestmentSchedule | null;
  rateMode?: 'fixed' | 'variable';
  earningCap?: string | null;
  typeMode?: GoldTypeMode;
  karat?: GoldKarat;
  weightGrams?: string;
  expectedPriceId?: string;
  purchasePricePerGram?: string;
  makingCharge?: string;
  fundKind?: EquityFundKind;
  unitsCount?: string;
  unitPrice?: string;
  managementFeePercentage?: string;
}

export function hasHeldReleaseWeekday(schedule: InvestmentSchedule | null | undefined): boolean {
  if (!schedule || schedule.frequency !== 'daily' || schedule.weekdays.length === 7) return true;
  return (
    schedule.heldReleaseWeekday !== undefined &&
    schedule.weekdays.includes(schedule.heldReleaseWeekday)
  );
}

export function createInvestmentInput(
  draft: InvestmentDraft,
  operationId: string,
  now = new Date(),
): InvestmentCreateInput {
  const start = new Date(draft.startAt);
  const earliest = new Date(now);
  earliest.setUTCFullYear(earliest.getUTCFullYear() - 10);
  if (!Number.isFinite(start.getTime()) || start > now || start < earliest) {
    throw new RangeError('Invalid investment start date');
  }

  // Normalize legacy kinds if encountered
  const kind: InvestmentKind =
    draft.kind === 'Stock' ? 'direct_stocks' : draft.kind === 'Yield' ? 'clouds' : draft.kind;

  if (kind === 'direct_stocks') {
    const parsed = investmentCreateSchema.parse({
      operationId,
      name: draft.name,
      kind: 'direct_stocks',
      currency: draft.currency || 'EGP',
      amount: draft.amount,
      quantity: draft.quantity ? draft.quantity : null,
      startAt: start.toISOString(),
    });
    return Object.assign(parsed, { schedule: null });
  }

  if (kind === 'clouds') {
    if (!hasHeldReleaseWeekday(draft.schedule)) {
      throw new RangeError('Select an active weekday for releasing held returns');
    }
    return investmentCreateSchema.parse({
      operationId,
      name: draft.name,
      kind: 'clouds',
      currency: draft.currency || 'EGP',
      amount: draft.amount,
      schedule: draft.schedule!,
      rateMode: draft.rateMode || 'fixed',
      earningCap: draft.earningCap ? draft.earningCap : null,
      startAt: start.toISOString(),
    });
  }

  if (kind === 'gold_funds') {
    return investmentCreateSchema.parse({
      operationId,
      name: draft.name,
      kind: 'gold_funds',
      currency: draft.currency || 'EGP',
      typeMode: draft.typeMode!,
      karat: draft.karat!,
      weightGrams: draft.weightGrams!,
      expectedPriceId: draft.expectedPriceId,
      purchasePricePerGram: draft.purchasePricePerGram,
      makingCharge: draft.makingCharge || '0',
      startAt: start.toISOString(),
    });
  }

  return investmentCreateSchema.parse({
    operationId,
    name: draft.name,
    kind: 'equity_funds',
    currency: draft.currency || 'EGP',
    fundKind: draft.fundKind!,
    unitsCount: draft.unitsCount!,
    unitPrice: draft.unitPrice!,
    managementFeePercentage: draft.managementFeePercentage || undefined,
    startAt: start.toISOString(),
  });
}

export function canCloseInvestment(investment: InvestmentDto): boolean {
  return investment.status !== 'Closed' && new Decimal(investment.pendingProfit).isZero();
}

export function localInvestmentStart(date = new Date()): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function newInvestmentDraft(kind: InvestmentKind | 'Stock' | 'Yield'): InvestmentDraft {
  const normKind: InvestmentKind =
    kind === 'Stock' ? 'direct_stocks' : kind === 'Yield' ? 'clouds' : kind;
  return {
    name: '',
    kind: normKind,
    currency: 'EGP',
    amount: '',
    quantity: '',
    startAt: localInvestmentStart(),
    schedule: investmentScheduleSchema.parse({ frequency: 'daily', percentage: '1' }),
    typeMode: 'digital',
    karat: 21,
    fundKind: 'growth',
  };
}

export function investmentDate(value: string | null, locale: string): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'Africa/Cairo',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

export function investmentAmount(value: string | null, locale: string): string {
  return formatAmount(value, locale);
}
