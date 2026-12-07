import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type EquityFundKind,
  type GoldKarat,
  type GoldTypeMode,
  type InvestmentCreateInput,
  type InvestmentDto,
  type InvestmentFundInput,
  type InvestmentGoldPriceDto,
  type InvestmentKind,
  type InvestmentSchedule,
  type InvestmentSellInput,
  type InvestmentSummaryDto,
  type SetGoldPriceInput,
  type UpdateCloudRateInput,
  type UpdateEquityPriceInput,
} from '../../contract/investments';
import { Decimal } from '../../contract/money';
import { api } from '../../shared/api/client';
import { Button } from '../../shared/ui/button';
import { Modal } from '../../shared/ui/modal';
import { errorText } from '../../shared/ui/notify';
import { useFinancialCommand } from '../wallets/WalletPage';
import {
  createInvestmentInput,
  localInvestmentStart,
  newInvestmentDraft,
  type InvestmentDraft,
} from './investment-form';

export function findGoldPrice(
  data: unknown,
  karat: number | null | undefined,
): InvestmentGoldPriceDto | null {
  if (!data || karat == null) return null;
  if (Array.isArray(data)) {
    return (
      (data as Array<InvestmentGoldPriceDto | null | undefined>).find((p) => p?.karat === karat) ??
      null
    );
  }
  const map = data as Record<number, InvestmentGoldPriceDto | null | undefined>;
  return map[karat] ?? null;
}

export function ScheduleFields({
  value,
  onChange,
}: {
  value: InvestmentSchedule;
  onChange: (value: InvestmentSchedule) => void;
}) {
  const { t, i18n } = useTranslation();
  const patch = (updates: Partial<InvestmentSchedule>) => onChange({ ...value, ...updates });
  const weekdays = Array.from({ length: 7 }, (_, day) =>
    new Intl.DateTimeFormat(i18n.language, { weekday: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2026, 0, 4 + day)),
    ),
  );
  const days = (count: number) =>
    Array.from({ length: count }, (_, index) => (
      <option key={index + 1} value={index + 1}>
        {index + 1}
      </option>
    ));
  const yearDays = new Date(Date.UTC(2000, value.yearMonth, 0)).getUTCDate();
  return (
    <div className="space-y-4">
      <label className="block space-y-1 text-sm">
        <span>{t('investments.schedule')}</span>
        <select
          className="field"
          value={value.frequency}
          onChange={(event) => {
            const frequency = event.target.value as InvestmentSchedule['frequency'];
            patch({
              frequency,
              ...(frequency === 'daily' ? {} : { heldReleaseWeekday: undefined }),
            });
          }}
        >
          {(['daily', 'weekly', 'monthly', 'yearly'] as const).map((frequency) => (
            <option key={frequency} value={frequency}>
              {t(`investments.frequency.${frequency}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="block space-y-1 text-sm">
        <span>
          {t('investments.percentage', { period: t(`investments.frequency.${value.frequency}`) })}
        </span>
        <input
          className="field"
          inputMode="decimal"
          value={value.percentage}
          onChange={(event) => patch({ percentage: event.target.value })}
          required
        />
      </label>
      <p className="text-xs text-muted-foreground">{t('investments.percentageHelp')}</p>
      <label className="block space-y-1 text-sm">
        <span>{t('investments.paymentTime')}</span>
        <input
          className="field"
          type="time"
          value={value.paymentTime}
          onChange={(event) => patch({ paymentTime: event.target.value })}
          required
        />
      </label>
      {value.frequency === 'daily' ? (
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm">{t('investments.releaseDays')}</legend>
          <div className="grid grid-cols-2 gap-2">
            {weekdays.map((label, day) => {
              const checked = value.weekdays.includes(day);
              return (
                <label key={day} className="flex min-h-10 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(event) => {
                      const nextWeekdays = event.target.checked
                        ? [...value.weekdays, day].sort()
                        : value.weekdays.filter((item) => item !== day);
                      patch({
                        weekdays: nextWeekdays,
                        ...(nextWeekdays.length === 7 ||
                        (value.heldReleaseWeekday !== undefined &&
                          !nextWeekdays.includes(value.heldReleaseWeekday))
                          ? { heldReleaseWeekday: undefined }
                          : {}),
                      });
                    }}
                  />
                  {label}
                </label>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">{t('investments.heldHelp')}</p>
          {value.weekdays.length === 0 ? (
            <p role="alert" className="text-sm text-destructive">
              {t('investments.chooseDay')}
            </p>
          ) : null}
          {value.weekdays.length > 0 && value.weekdays.length < 7 ? (
            <label className="block space-y-1 text-sm">
              <span>{t('investments.heldReleaseDay')}</span>
              <select
                className="field"
                value={value.heldReleaseWeekday ?? ''}
                onChange={(event) =>
                  patch({
                    heldReleaseWeekday:
                      event.target.value === '' ? undefined : Number(event.target.value),
                  })
                }
                required
              >
                <option value="">{t('investments.chooseHeldReleaseDay')}</option>
                {value.weekdays.map((day) => (
                  <option key={day} value={day}>
                    {weekdays[day]}
                  </option>
                ))}
              </select>
              {value.heldReleaseWeekday === undefined ? (
                <span role="alert" className="block text-sm text-destructive">
                  {t('investments.chooseHeldReleaseDay')}
                </span>
              ) : null}
            </label>
          ) : null}
        </fieldset>
      ) : null}
      {value.frequency === 'weekly' ? (
        <label className="block space-y-1 text-sm">
          <span>{t('investments.weekDay')}</span>
          <select
            className="field"
            value={value.weekDay}
            onChange={(event) => patch({ weekDay: Number(event.target.value) })}
          >
            {weekdays.map((label, day) => (
              <option key={day} value={day}>
                {label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {value.frequency === 'monthly' ? (
        <label className="block space-y-1 text-sm">
          <span>{t('investments.monthDay')}</span>
          <select
            className="field"
            value={value.monthDay}
            onChange={(event) => patch({ monthDay: Number(event.target.value) })}
          >
            {days(31)}
          </select>
          <span className="block text-xs text-muted-foreground">{t('investments.clampHelp')}</span>
        </label>
      ) : null}
      {value.frequency === 'yearly' ? (
        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1 text-sm">
            <span>{t('investments.yearMonth')}</span>
            <select
              className="field"
              value={value.yearMonth}
              onChange={(event) => {
                const month = Number(event.target.value);
                patch({
                  yearMonth: month,
                  yearDay: Math.min(value.yearDay, new Date(Date.UTC(2000, month, 0)).getUTCDate()),
                });
              }}
            >
              {Array.from({ length: 12 }, (_, index) => (
                <option key={index + 1} value={index + 1}>
                  {new Intl.DateTimeFormat(i18n.language, {
                    month: 'long',
                    timeZone: 'UTC',
                  }).format(new Date(Date.UTC(2000, index, 1)))}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t('investments.yearDay')}</span>
            <select
              className="field"
              value={value.yearDay}
              onChange={(event) => patch({ yearDay: Number(event.target.value) })}
            >
              {days(yearDays)}
            </select>
          </label>
          <p className="col-span-2 text-xs text-muted-foreground">{t('investments.leapHelp')}</p>
        </div>
      ) : null}
    </div>
  );
}

export function InvestmentCommandError({
  error,
  locked,
  stale = false,
}: {
  error: unknown;
  locked: boolean;
  stale?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <p role="alert" className="text-sm text-destructive">
      {stale ? t('investments.stale') : errorText(error)}{' '}
      {locked ? t('investments.retryExact') : null}
    </p>
  );
}

export function CreateInvestment({
  summary,
  initialKind = 'direct_stocks',
  onClose,
}: {
  summary: InvestmentSummaryDto;
  initialKind?: InvestmentKind;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<InvestmentDraft>(() => newInvestmentDraft(initialKind));
  const [showSetGoldPrice, setShowSetGoldPrice] = useState(false);

  const goldPricesQuery = useQuery({
    queryKey: ['investments', 'gold-prices'],
    queryFn: () => api<InvestmentGoldPriceDto[]>('/investments/gold-prices'),
  });

  const command = useFinancialCommand<Omit<InvestmentCreateInput, 'operationId'>>(
    '/investments',
    'POST',
    onClose,
  );

  const patch = (value: Partial<InvestmentDraft>) =>
    setDraft((current) => ({ ...current, ...value }));

  // Auto-fill price ID and calculate amount for digital gold
  const latestGoldPrice =
    draft.kind === 'gold_funds' && draft.typeMode === 'digital'
      ? findGoldPrice(goldPricesQuery.data, draft.karat)
      : null;

  const currentPriceId = latestGoldPrice?.id;

  // Compute calculated funding amount if gold or equity
  let calculatedAmount = draft.amount;
  if (draft.kind === 'gold_funds') {
    if (draft.typeMode === 'digital' && latestGoldPrice && draft.weightGrams) {
      try {
        calculatedAmount = new Decimal(draft.weightGrams)
          .mul(latestGoldPrice.pricePerGram)
          .toFixed(4);
      } catch {
        calculatedAmount = '0.0000';
      }
    } else if (draft.typeMode === 'physical' && draft.weightGrams && draft.purchasePricePerGram) {
      try {
        const gramsCost = new Decimal(draft.weightGrams).mul(draft.purchasePricePerGram);
        const making = new Decimal(draft.makingCharge || '0');
        calculatedAmount = gramsCost.add(making).toFixed(4);
      } catch {
        calculatedAmount = '0.0000';
      }
    }
  } else if (draft.kind === 'equity_funds' && draft.unitsCount && draft.unitPrice) {
    try {
      calculatedAmount = new Decimal(draft.unitsCount).mul(draft.unitPrice).toFixed(4);
    } catch {
      calculatedAmount = '0.0000';
    }
  }

  let input: Omit<InvestmentCreateInput, 'operationId'> | null = null;
  try {
    const draftToValidate = {
      ...draft,
      amount: calculatedAmount,
      expectedPriceId: draft.typeMode === 'digital' ? currentPriceId : undefined,
    };
    const { operationId: _operationId, ...payload } = createInvestmentInput(
      draftToValidate,
      'validation',
    );
    input = payload;
  } catch {
    /* Invalid drafts remain editable; nothing is submitted. */
  }

  const cash = summary.cash.EGP;
  const fundingCost =
    draft.kind === 'gold_funds' || draft.kind === 'equity_funds' ? calculatedAmount : draft.amount;
  const funded =
    input !== null &&
    cash !== null &&
    Number(fundingCost) > 0 &&
    new Decimal(fundingCost).lte(cash);

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !command.locked && onClose()}
      title={t('investments.add')}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (input && (command.locked || funded)) command.mutate(input);
        }}
      >
        <fieldset disabled={command.locked} className="space-y-4">
          <label className="block space-y-1 text-sm">
            <span>{t('investments.name')}</span>
            <input
              className="field"
              value={draft.name}
              maxLength={200}
              onChange={(event) => patch({ name: event.target.value })}
              required
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1 text-sm">
              <span>{t('investments.type')}</span>
              <select
                className="field"
                value={draft.kind}
                onChange={(event) => {
                  const newKind = event.target.value as InvestmentKind;
                  patch({ kind: newKind });
                }}
              >
                {(['direct_stocks', 'clouds', 'gold_funds', 'equity_funds'] as const).map(
                  (kind) => (
                    <option key={kind} value={kind}>
                      {t(`investments.kind.${kind}`)}
                    </option>
                  ),
                )}
              </select>
            </label>
            <p className="self-end pb-2 text-sm font-bold text-emerald-200">
              {t('investments.currency')}: EGP
            </p>
          </div>

          {/* Direct Stocks Form Fields */}
          {draft.kind === 'direct_stocks' ? (
            <>
              <label className="block space-y-1 text-sm">
                <span>{t('investments.fundAmount')}</span>
                <input
                  className="field"
                  inputMode="decimal"
                  value={draft.amount}
                  onChange={(event) => patch({ amount: event.target.value })}
                  required
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span>
                  {t('investments.quantity')} · {t('common.optional')}
                </span>
                <input
                  className="field"
                  inputMode="decimal"
                  value={draft.quantity || ''}
                  onChange={(event) => patch({ quantity: event.target.value })}
                />
                <span className="block text-xs text-muted-foreground">
                  {t('investments.stockHelp')}
                </span>
              </label>
            </>
          ) : null}

          {/* Clouds Form Fields */}
          {draft.kind === 'clouds' ? (
            <>
              <label className="block space-y-1 text-sm">
                <span>{t('investments.fundAmount')}</span>
                <input
                  className="field"
                  inputMode="decimal"
                  value={draft.amount}
                  onChange={(event) => patch({ amount: event.target.value })}
                  required
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1 text-sm">
                  <span>{t('investments.clouds.rateMode')}</span>
                  <select
                    className="field"
                    value={draft.rateMode || 'fixed'}
                    onChange={(e) => patch({ rateMode: e.target.value as 'fixed' | 'variable' })}
                  >
                    <option value="fixed">{t('investments.frequency.daily')} (Fixed)</option>
                    <option value="variable">Variable</option>
                  </select>
                </label>

                <label className="block space-y-1 text-sm">
                  <span>
                    {t('investments.clouds.earningCap')} · {t('common.optional')}
                  </span>
                  <input
                    className="field"
                    inputMode="decimal"
                    placeholder={t('investments.clouds.unlimitedCap')}
                    value={draft.earningCap || ''}
                    onChange={(e) => patch({ earningCap: e.target.value || null })}
                  />
                </label>
              </div>

              {draft.schedule ? (
                <ScheduleFields
                  value={draft.schedule}
                  onChange={(schedule) => patch({ schedule })}
                />
              ) : null}
            </>
          ) : null}

          {/* Gold Funds Form Fields */}
          {draft.kind === 'gold_funds' ? (
            <div className="space-y-4 rounded-2xl border border-amber-500/30 bg-amber-950/20 p-4">
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1 text-sm">
                  <span>{t('investments.gold.typeMode')}</span>
                  <select
                    className="field"
                    value={draft.typeMode || 'digital'}
                    onChange={(e) => patch({ typeMode: e.target.value as GoldTypeMode })}
                  >
                    <option value="digital">{t('investments.gold.digital')}</option>
                    <option value="physical">{t('investments.gold.physical')}</option>
                  </select>
                </label>

                <label className="block space-y-1 text-sm">
                  <span>{t('investments.gold.karat')}</span>
                  <select
                    className="field"
                    value={draft.karat || 21}
                    onChange={(e) => patch({ karat: Number(e.target.value) as GoldKarat })}
                  >
                    <option value={18}>18K</option>
                    <option value={21}>21K</option>
                    <option value={24}>24K</option>
                  </select>
                </label>
              </div>

              <label className="block space-y-1 text-sm">
                <span>{t('investments.gold.weightGrams')}</span>
                <input
                  className="field"
                  inputMode="decimal"
                  value={draft.weightGrams || ''}
                  onChange={(e) => patch({ weightGrams: e.target.value })}
                  required
                />
              </label>

              {draft.typeMode === 'digital' ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">
                      {t('investments.gold.pricePerGram')}:{' '}
                      {latestGoldPrice ? (
                        <strong className="text-amber-300">
                          {latestGoldPrice.pricePerGram} EGP
                        </strong>
                      ) : (
                        <span className="text-rose-400">{t('investments.gold.noPriceYet')}</span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowSetGoldPrice(true)}
                      className="text-xs text-amber-400 underline hover:text-amber-300"
                    >
                      {t('investments.gold.updatePrice')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1 text-sm">
                    <span>{t('investments.gold.purchasePrice')}</span>
                    <input
                      className="field"
                      inputMode="decimal"
                      value={draft.purchasePricePerGram || ''}
                      onChange={(e) => patch({ purchasePricePerGram: e.target.value })}
                      required
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>{t('investments.gold.makingCharge')}</span>
                    <input
                      className="field"
                      inputMode="decimal"
                      value={draft.makingCharge || '0'}
                      onChange={(e) => patch({ makingCharge: e.target.value })}
                    />
                  </label>
                </div>
              )}

              <div className="flex items-center justify-between border-t border-amber-500/20 pt-2 text-sm font-bold">
                <span className="text-slate-300">{t('investments.fundAmount')}:</span>
                <span className="text-lg text-amber-300 tabular-nums">{calculatedAmount} EGP</span>
              </div>
            </div>
          ) : null}

          {/* Equity Funds Form Fields */}
          {draft.kind === 'equity_funds' ? (
            <div className="space-y-4 rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-4">
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1 text-sm">
                  <span>{t('investments.equity.fundKind')}</span>
                  <select
                    className="field"
                    value={draft.fundKind || 'growth'}
                    onChange={(e) => patch({ fundKind: e.target.value as EquityFundKind })}
                  >
                    <option value="growth">{t('investments.equity.growth')}</option>
                    <option value="balanced">{t('investments.equity.balanced')}</option>
                    <option value="sector">{t('investments.equity.sector')}</option>
                    <option value="index">{t('investments.equity.index')}</option>
                  </select>
                </label>

                <label className="block space-y-1 text-sm">
                  <span>
                    {t('investments.equity.managementFee')} · {t('common.optional')}
                  </span>
                  <input
                    className="field"
                    inputMode="decimal"
                    placeholder="0"
                    value={draft.managementFeePercentage || ''}
                    onChange={(e) => patch({ managementFeePercentage: e.target.value })}
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1 text-sm">
                  <span>{t('investments.equity.unitsCount')}</span>
                  <input
                    className="field"
                    inputMode="decimal"
                    value={draft.unitsCount || ''}
                    onChange={(e) => patch({ unitsCount: e.target.value })}
                    required
                  />
                </label>

                <label className="block space-y-1 text-sm">
                  <span>{t('investments.equity.unitPrice')}</span>
                  <input
                    className="field"
                    inputMode="decimal"
                    value={draft.unitPrice || ''}
                    onChange={(e) => patch({ unitPrice: e.target.value })}
                    required
                  />
                </label>
              </div>

              <div className="flex items-center justify-between border-t border-emerald-500/20 pt-2 text-sm font-bold">
                <span className="text-slate-300">{t('investments.fundAmount')}:</span>
                <span className="text-lg text-emerald-300 tabular-nums">
                  {calculatedAmount} EGP
                </span>
              </div>
            </div>
          ) : null}

          <label className="block space-y-1 text-sm">
            <span>{t('investments.startAt')}</span>
            <input
              className="field"
              type="datetime-local"
              max={localInvestmentStart()}
              value={draft.startAt}
              onChange={(event) => patch({ startAt: event.target.value })}
              required
            />
            <span className="block text-xs text-muted-foreground">
              {t('investments.startHelp')}
            </span>
          </label>
        </fieldset>

        {!funded ? (
          <p className="text-sm text-amber-200">{t('investments.insufficientCash')}</p>
        ) : null}
        {draft.name && !input ? (
          <p className="text-sm text-amber-200">{t('investments.invalidInput')}</p>
        ) : null}
        {command.isError ? (
          <InvestmentCommandError error={command.error} locked={command.locked} />
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            disabled={command.isPending || (!command.locked && (!input || !funded))}
          >
            {command.locked ? t('common.retry') : t('investments.fund')}
          </Button>
          <Button variant="secondary" disabled={command.locked} onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>

      {showSetGoldPrice ? (
        <SetGoldPriceModal
          initialKarat={draft.karat || 21}
          onClose={() => {
            setShowSetGoldPrice(false);
            void goldPricesQuery.refetch();
          }}
        />
      ) : null}
    </Modal>
  );
}

export function SetGoldPriceModal({
  initialKarat = 21,
  onClose,
}: {
  initialKarat?: GoldKarat;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [karat, setKarat] = useState<GoldKarat>(initialKarat);
  const [pricePerGram, setPricePerGram] = useState('');

  const command = useFinancialCommand<SetGoldPriceInput>(
    '/investments/gold-prices',
    'POST',
    onClose,
  );

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !command.locked && onClose()}
      title={t('investments.gold.updatePrice')}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          command.mutate({ karat, pricePerGram });
        }}
      >
        <fieldset disabled={command.locked} className="space-y-4">
          <label className="block space-y-1 text-sm">
            <span>{t('investments.gold.karat')}</span>
            <select
              className="field"
              value={karat}
              onChange={(e) => setKarat(Number(e.target.value) as GoldKarat)}
            >
              <option value={18}>18K</option>
              <option value={21}>21K</option>
              <option value={24}>24K</option>
            </select>
          </label>

          <label className="block space-y-1 text-sm">
            <span>{t('investments.gold.enterPrice')}</span>
            <input
              className="field"
              inputMode="decimal"
              value={pricePerGram}
              onChange={(e) => setPricePerGram(e.target.value)}
              required
            />
          </label>
        </fieldset>

        {command.isError ? (
          <InvestmentCommandError error={command.error} locked={command.locked} />
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={command.isPending || !pricePerGram}>
            {command.locked ? t('common.retry') : t('common.save')}
          </Button>
          <Button variant="secondary" disabled={command.locked} onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function UpdateEquityPriceModal({
  investmentId,
  currentPrice,
  onClose,
}: {
  investmentId: string;
  currentPrice?: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [unitPrice, setUnitPrice] = useState(currentPrice || '');
  const [note, setNote] = useState('');

  const command = useFinancialCommand<UpdateEquityPriceInput>(
    `/investments/${investmentId}/price`,
    'POST',
    onClose,
  );

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !command.locked && onClose()}
      title={t('investments.equity.updatePrice')}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          command.mutate({ unitPrice, note: note || undefined });
        }}
      >
        <fieldset disabled={command.locked} className="space-y-4">
          <label className="block space-y-1 text-sm">
            <span>{t('investments.equity.unitPrice')} (EGP)</span>
            <input
              className="field"
              inputMode="decimal"
              value={unitPrice}
              onChange={(e) => setUnitPrice(e.target.value)}
              required
            />
          </label>

          <label className="block space-y-1 text-sm">
            <span>{t('investments.equity.priceNote')}</span>
            <input
              className="field"
              value={note}
              maxLength={200}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        </fieldset>

        {command.isError ? (
          <InvestmentCommandError error={command.error} locked={command.locked} />
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={command.isPending || !unitPrice}>
            {command.locked ? t('common.retry') : t('common.save')}
          </Button>
          <Button variant="secondary" disabled={command.locked} onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function UpdateCloudRateModal({
  investmentId,
  currentRate,
  onClose,
}: {
  investmentId: string;
  currentRate: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [percentage, setPercentage] = useState(currentRate);

  const command = useFinancialCommand<UpdateCloudRateInput>(
    `/investments/${investmentId}/rate`,
    'POST',
    onClose,
  );

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !command.locked && onClose()}
      title={t('investments.clouds.updateRate')}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          command.mutate({ percentage });
        }}
      >
        <fieldset disabled={command.locked} className="space-y-4">
          <label className="block space-y-1 text-sm">
            <span>{t('investments.clouds.newRate')}</span>
            <input
              className="field"
              inputMode="decimal"
              value={percentage}
              onChange={(e) => setPercentage(e.target.value)}
              required
            />
          </label>
        </fieldset>

        {command.isError ? (
          <InvestmentCommandError error={command.error} locked={command.locked} />
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={command.isPending || !percentage}>
            {command.locked ? t('common.retry') : t('common.save')}
          </Button>
          <Button variant="secondary" disabled={command.locked} onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function SellInvestmentModal({
  investment,
  onClose,
}: {
  investment: InvestmentDto;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [isFull, setIsFull] = useState(true);
  const [saleAmount, setSaleAmount] = useState(investment.balance);
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [grams, setGrams] = useState(investment.weightGrams || '');
  const [units, setUnits] = useState(investment.unitsCount || '');
  const [confirmed, setConfirmed] = useState(false);

  const isStock = investment.kind === 'direct_stocks';
  const isClouds = investment.kind === 'clouds';
  const isGold = investment.kind === 'gold_funds';
  const isEquity = investment.kind === 'equity_funds';
  const isPhysical = isGold && investment.typeMode === 'physical';

  const goldPricesQuery = useQuery({
    queryKey: ['investments', 'gold-prices'],
    queryFn: () => api<InvestmentGoldPriceDto[]>('/investments/gold-prices'),
    enabled: isGold && !isPhysical,
  });

  const latestGoldPrice =
    isGold && !isPhysical ? findGoldPrice(goldPricesQuery.data, investment.karat) : null;

  const command = useFinancialCommand<Omit<InvestmentSellInput, 'operationId'>>(
    `/investments/${investment.id}/sell`,
    'POST',
    onClose,
  );

  let sellInput: Omit<InvestmentSellInput, 'operationId'> | null = null;
  if (isStock) {
    sellInput = {
      kind: 'direct_stocks',
      isFull: true,
      saleAmount,
      expectedVersion: investment.version,
    } as unknown as Omit<InvestmentSellInput, 'operationId'>;
  } else if (isClouds) {
    sellInput = {
      kind: 'clouds',
      isFull,
      withdrawAmount: isFull ? undefined : withdrawAmount,
      expectedVersion: investment.version,
    } as unknown as Omit<InvestmentSellInput, 'operationId'>;
  } else if (isGold && isPhysical) {
    sellInput = {
      kind: 'gold_physical',
      isFull: true,
      saleAmount,
      expectedVersion: investment.version,
    } as unknown as Omit<InvestmentSellInput, 'operationId'>;
  } else if (isGold && !isPhysical && latestGoldPrice) {
    sellInput = {
      kind: 'gold_digital',
      isFull,
      grams: isFull ? undefined : grams,
      expectedPriceId: latestGoldPrice.id,
      expectedVersion: investment.version,
    } as unknown as Omit<InvestmentSellInput, 'operationId'>;
  } else if (isEquity && investment.latestPriceId) {
    sellInput = {
      kind: 'equity_funds',
      isFull,
      units: isFull ? undefined : units,
      expectedPriceId: investment.latestPriceId,
      expectedVersion: investment.version,
    } as unknown as Omit<InvestmentSellInput, 'operationId'>;
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !command.locked && onClose()}
      title={t('investments.sellModal.title')}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (sellInput && confirmed) command.mutate(sellInput);
        }}
      >
        <fieldset disabled={command.locked} className="space-y-4">
          {/* Allow partial toggle for Clouds and Digital Gold only. Equity positions close in full. */}
          {isClouds || (isGold && !isPhysical) ? (
            <div className="flex items-center gap-4 border-b border-slate-800 pb-3">
              <label className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                <input
                  type="radio"
                  name="saleMode"
                  checked={isFull}
                  onChange={() => setIsFull(true)}
                />
                {isClouds
                  ? t('investments.sellModal.withdrawFull')
                  : t('investments.sellModal.fullSale')}
              </label>
              <label className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                <input
                  type="radio"
                  name="saleMode"
                  checked={!isFull}
                  onChange={() => setIsFull(false)}
                />
                {isClouds
                  ? t('investments.sellModal.withdrawPartial')
                  : t('investments.sellModal.partialSale')}
              </label>
            </div>
          ) : null}

          {/* Direct Stocks / Physical Gold: input saleAmount */}
          {isStock || isPhysical ? (
            <label className="block space-y-1 text-sm">
              <span>{t('investments.sellModal.saleAmount')}</span>
              <input
                className="field"
                inputMode="decimal"
                value={saleAmount}
                onChange={(e) => setSaleAmount(e.target.value)}
                required
              />
            </label>
          ) : null}

          {/* Partial Clouds */}
          {isClouds && !isFull ? (
            <label className="block space-y-1 text-sm">
              <span>{t('investments.sellModal.withdrawAmount')}</span>
              <input
                className="field"
                inputMode="decimal"
                value={withdrawAmount}
                onChange={(e) => setWithdrawAmount(e.target.value)}
                required
              />
            </label>
          ) : null}

          {/* Partial Digital Gold */}
          {isGold && !isPhysical && !isFull ? (
            <label className="block space-y-1 text-sm">
              <span>{t('investments.sellModal.gramsToSell')}</span>
              <input
                className="field"
                inputMode="decimal"
                value={grams}
                onChange={(e) => setGrams(e.target.value)}
                required
              />
            </label>
          ) : null}

          {/* Partial Equity */}
          {isEquity && !isFull ? (
            <label className="block space-y-1 text-sm">
              <span>{t('investments.sellModal.unitsToSell')}</span>
              <input
                className="field"
                inputMode="decimal"
                value={units}
                onChange={(e) => setUnits(e.target.value)}
                required
              />
            </label>
          ) : null}

          {/* Confirmation Checkbox */}
          <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-300">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              required
            />
            <span>{t('investments.sellModal.confirmSale')}</span>
          </label>
        </fieldset>

        {command.isError ? (
          <InvestmentCommandError error={command.error} locked={command.locked} />
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            disabled={command.isPending || !sellInput || !confirmed}
            className="bg-rose-600 hover:bg-rose-500 text-white"
          >
            {command.locked ? t('common.retry') : t('investments.sellModal.action')}
          </Button>
          <Button variant="secondary" disabled={command.locked} onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function FundInvestmentModal({
  investment,
  summary,
  onClose,
}: {
  investment: InvestmentDto;
  summary: InvestmentSummaryDto;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [amount, setAmount] = useState('');
  const [quantity, setQuantity] = useState('');
  const [weightGrams, setWeightGrams] = useState('');
  const [purchasePricePerGram, setPurchasePricePerGram] = useState('');
  const [makingCharge, setMakingCharge] = useState('0');
  const [unitsCount, setUnitsCount] = useState('');
  const [unitPrice, setUnitPrice] = useState(investment.unitPrice || '');

  const isStock = investment.kind === 'direct_stocks';
  const isClouds = investment.kind === 'clouds';
  const isGold = investment.kind === 'gold_funds';
  const isEquity = investment.kind === 'equity_funds';
  const isPhysical = isGold && investment.typeMode === 'physical';

  const goldPricesQuery = useQuery({
    queryKey: ['investments', 'gold-prices'],
    queryFn: () => api<InvestmentGoldPriceDto[]>('/investments/gold-prices'),
    enabled: isGold && !isPhysical,
  });

  const latestGoldPrice =
    isGold && !isPhysical ? findGoldPrice(goldPricesQuery.data, investment.karat) : null;

  const command = useFinancialCommand<Omit<InvestmentFundInput, 'operationId'>>(
    `/investments/${investment.id}/fund`,
    'POST',
    onClose,
  );

  let fundInput: Omit<InvestmentFundInput, 'operationId'> | null = null;
  if (isStock) {
    fundInput = {
      kind: 'direct_stocks',
      amount,
      quantity: quantity || null,
    } as unknown as Omit<InvestmentFundInput, 'operationId'>;
  } else if (isClouds) {
    fundInput = {
      kind: 'clouds',
      amount,
    } as unknown as Omit<InvestmentFundInput, 'operationId'>;
  } else if (isGold && isPhysical) {
    fundInput = {
      kind: 'gold_physical',
      weightGrams,
      purchasePricePerGram,
      makingCharge,
    } as unknown as Omit<InvestmentFundInput, 'operationId'>;
  } else if (isGold && !isPhysical && latestGoldPrice) {
    fundInput = {
      kind: 'gold_digital',
      weightGrams,
      expectedPriceId: latestGoldPrice.id,
    } as unknown as Omit<InvestmentFundInput, 'operationId'>;
  } else if (isEquity) {
    fundInput = {
      kind: 'equity_funds',
      unitsCount,
      unitPrice,
      expectedPriceId: investment.latestPriceId || undefined,
    } as unknown as Omit<InvestmentFundInput, 'operationId'>;
  }

  const cash = summary.cash.EGP;
  const funded = cash !== null && new Decimal(cash).gt(0);

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !command.locked && onClose()}
      title={t('investments.fund')}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (fundInput) command.mutate(fundInput);
        }}
      >
        <fieldset disabled={command.locked} className="space-y-4">
          {isStock || isClouds ? (
            <label className="block space-y-1 text-sm">
              <span>{t('investments.fundAmount')}</span>
              <input
                className="field"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
            </label>
          ) : null}

          {isStock ? (
            <label className="block space-y-1 text-sm">
              <span>
                {t('investments.quantity')} · {t('common.optional')}
              </span>
              <input
                className="field"
                inputMode="decimal"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </label>
          ) : null}

          {isGold ? (
            <label className="block space-y-1 text-sm">
              <span>{t('investments.gold.weightGrams')}</span>
              <input
                className="field"
                inputMode="decimal"
                value={weightGrams}
                onChange={(e) => setWeightGrams(e.target.value)}
                required
              />
            </label>
          ) : null}

          {isGold && isPhysical ? (
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1 text-sm">
                <span>{t('investments.gold.purchasePrice')}</span>
                <input
                  className="field"
                  inputMode="decimal"
                  value={purchasePricePerGram}
                  onChange={(e) => setPurchasePricePerGram(e.target.value)}
                  required
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span>{t('investments.gold.makingCharge')}</span>
                <input
                  className="field"
                  inputMode="decimal"
                  value={makingCharge}
                  onChange={(e) => setMakingCharge(e.target.value)}
                />
              </label>
            </div>
          ) : null}

          {isEquity ? (
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1 text-sm">
                <span>{t('investments.equity.unitsCount')}</span>
                <input
                  className="field"
                  inputMode="decimal"
                  value={unitsCount}
                  onChange={(e) => setUnitsCount(e.target.value)}
                  required
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span>{t('investments.equity.unitPrice')}</span>
                <input
                  className="field"
                  inputMode="decimal"
                  value={unitPrice}
                  onChange={(e) => setUnitPrice(e.target.value)}
                  required
                />
              </label>
            </div>
          ) : null}
        </fieldset>

        {command.isError ? (
          <InvestmentCommandError error={command.error} locked={command.locked} />
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={command.isPending || !fundInput || !funded}>
            {command.locked ? t('common.retry') : t('investments.fund')}
          </Button>
          <Button variant="secondary" disabled={command.locked} onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
