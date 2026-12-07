import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, TrendingUp } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import {
  investmentEditSchema,
  type InvestmentCloseInput,
  type InvestmentDetailDto,
  type InvestmentDto,
  type InvestmentEditInput,
  type InvestmentSchedule,
  type InvestmentSummaryDto,
} from '../../contract/investments';
import { api, ApiClientError } from '../../shared/api/client';
import { Button } from '../../shared/ui/button';
import { Pager } from '../../shared/ui/data-list';
import { Modal } from '../../shared/ui/modal';
import { errorText } from '../../shared/ui/notify';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';
import { useFinancialCommand } from '../wallets/WalletPage';
import { InvestmentCard } from './InvestmentCard';
import {
  FundInvestmentModal,
  InvestmentCommandError,
  ScheduleFields,
  SetGoldPriceModal,
  UpdateCloudRateModal,
  UpdateEquityPriceModal,
} from './InvestmentForms';
import {
  canCloseInvestment,
  hasHeldReleaseWeekday,
  investmentAmount,
  investmentDate,
} from './investment-form';
import { formatAmount } from '../../shared/lib/format';

function scheduleDraft(schedule: InvestmentSchedule | null): InvestmentSchedule | null {
  return schedule ? { ...schedule, percentage: formatAmount(schedule.percentage, 'en', 12) } : null;
}

function PositionActions({
  investment,
  onRefresh,
  summary,
}: {
  investment: InvestmentDto;
  onRefresh: () => Promise<InvestmentDto>;
  summary?: InvestmentSummaryDto;
}) {
  const { t } = useTranslation();
  const [modal, setModal] = useState<'edit' | 'close' | 'fund' | 'rate' | 'price' | 'gold' | null>(
    null,
  );
  const [name, setName] = useState(investment.name);
  const [schedule, setSchedule] = useState<InvestmentSchedule | null>(
    scheduleDraft(investment.schedule),
  );
  const [version, setVersion] = useState(investment.version);
  const [saleAmount, setSaleAmount] = useState('');
  const [confirmed, setConfirmed] = useState(false);

  const isStock = investment.kind === 'direct_stocks';
  const isClouds = investment.kind === 'clouds';
  const isGold = investment.kind === 'gold_funds';
  const isEquity = investment.kind === 'equity_funds';

  const edit = useFinancialCommand<Omit<InvestmentEditInput, 'operationId'>>(
    `/investments/${investment.id}`,
    'PATCH',
    () => setModal(null),
  );

  const close = useFinancialCommand<Omit<InvestmentCloseInput, 'operationId'>>(
    `/investments/${investment.id}/sell`,
    'POST',
    () => setModal(null),
  );

  const editInput = { name, expectedVersion: version, ...(schedule ? { schedule } : {}) };

  let closeInput: Omit<InvestmentCloseInput, 'operationId'> | null = null;
  if (isStock) {
    closeInput = {
      kind: 'direct_stocks',
      isFull: true,
      saleAmount: saleAmount || '0',
      expectedVersion: version,
    } as unknown as Omit<InvestmentCloseInput, 'operationId'>;
  } else if (isClouds) {
    closeInput = {
      kind: 'clouds',
      isFull: true,
      expectedVersion: version,
    } as unknown as Omit<InvestmentCloseInput, 'operationId'>;
  } else if (isGold) {
    if (investment.typeMode === 'physical') {
      closeInput = {
        kind: 'gold_physical',
        isFull: true,
        saleAmount: saleAmount || '0',
        expectedVersion: version,
      } as unknown as Omit<InvestmentCloseInput, 'operationId'>;
    } else {
      closeInput = {
        kind: 'gold_digital',
        isFull: true,
        expectedPriceId: investment.latestPriceId || '00000000-0000-0000-0000-000000000000',
        expectedVersion: version,
      } as unknown as Omit<InvestmentCloseInput, 'operationId'>;
    }
  } else if (isEquity) {
    closeInput = {
      kind: 'equity_funds',
      isFull: true,
      expectedPriceId: investment.latestPriceId || '00000000-0000-0000-0000-000000000000',
      expectedVersion: version,
    } as unknown as Omit<InvestmentCloseInput, 'operationId'>;
  }

  const editValid =
    investmentEditSchema.safeParse({
      ...editInput,
      operationId: 'validation',
    }).success && hasHeldReleaseWeekday(schedule);
  const closeValid =
    closeInput !== null &&
    (isStock || investment.typeMode === 'physical' ? Number(saleAmount) >= 0 : true);

  const editConflict = edit.error instanceof ApiClientError && edit.error.status === 409;
  const closeConflict = close.error instanceof ApiClientError && close.error.status === 409;
  const stale = (modal === 'edit' && editConflict) || (modal === 'close' && closeConflict);

  useEffect(() => {
    if (editConflict || closeConflict) void onRefresh().catch(() => undefined);
  }, [editConflict, closeConflict, onRefresh]);

  const resetFields = (latest = investment) => {
    setName(latest.name);
    setSchedule(scheduleDraft(latest.schedule));
    setVersion(latest.version);
    setSaleAmount('');
    setConfirmed(false);
    edit.reset();
    close.reset();
  };

  const canClose = canCloseInvestment(investment);
  if (investment.status !== 'Active') return null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          onClick={() => {
            resetFields();
            setModal('edit');
          }}
          className="rounded-xl border border-slate-700 bg-slate-900/85 px-5 py-2.5 text-sm font-semibold text-slate-200 shadow-sm transition-all hover:border-cyan-400 hover:text-white"
        >
          {t('common.edit')}
        </Button>

        {summary ? (
          <Button
            variant="secondary"
            onClick={() => setModal('fund')}
            className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-5 py-2.5 text-sm font-semibold text-emerald-300 shadow-sm transition-all hover:border-emerald-400 hover:text-white"
          >
            {t('investments.fund')}
          </Button>
        ) : null}

        {isClouds ? (
          <Button
            variant="secondary"
            onClick={() => setModal('rate')}
            className="rounded-xl border border-purple-500/40 bg-purple-950/40 px-5 py-2.5 text-sm font-semibold text-purple-300 shadow-sm transition-all hover:border-purple-400 hover:text-white"
          >
            {t('investments.clouds.updateRate')}
          </Button>
        ) : null}

        {isEquity ? (
          <Button
            variant="secondary"
            onClick={() => setModal('price')}
            className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-5 py-2.5 text-sm font-semibold text-emerald-300 shadow-sm transition-all hover:border-emerald-400 hover:text-white"
          >
            {t('investments.equity.updatePrice')}
          </Button>
        ) : null}

        {isGold && investment.typeMode === 'digital' ? (
          <Button
            variant="secondary"
            onClick={() => setModal('gold')}
            className="rounded-xl border border-amber-500/40 bg-amber-950/40 px-5 py-2.5 text-sm font-semibold text-amber-300 shadow-sm transition-all hover:border-amber-400 hover:text-white"
          >
            {t('investments.gold.updatePrice')}
          </Button>
        ) : null}

        <Button
          disabled={!canClose}
          onClick={() => {
            resetFields();
            setModal('close');
          }}
          className="rounded-xl bg-gradient-to-r from-violet-600 via-indigo-600 to-blue-600 px-6 py-2.5 text-sm font-bold text-white shadow-[0_4px_20px_rgba(99,102,241,0.4)] transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-40"
        >
          {isStock ? t('investments.sell') : t('investments.withdraw')}
        </Button>
      </div>

      {!canClose ? (
        <p className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs sm:text-sm font-semibold text-amber-200 shadow-[0_0_15px_rgba(245,158,11,0.15)]">
          {t('investments.closeHeld')}
        </p>
      ) : null}

      <Modal
        open={modal === 'edit'}
        onOpenChange={(open) => !open && !edit.locked && setModal(null)}
        title={t('investments.editTitle')}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (editValid && !stale) edit.mutate(editInput);
          }}
        >
          <fieldset disabled={edit.locked || stale} className="space-y-4">
            <label className="block space-y-1 text-sm">
              <span>{t('investments.name')}</span>
              <input
                className="field"
                value={name}
                maxLength={200}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </label>
            {schedule ? <ScheduleFields value={schedule} onChange={setSchedule} /> : null}
            <p className="text-xs text-muted-foreground">{t('investments.editHelp')}</p>
          </fieldset>
          {edit.isError ? (
            <InvestmentCommandError error={edit.error} locked={edit.locked} stale={stale} />
          ) : null}
          {stale ? (
            <Button
              variant="secondary"
              onClick={() =>
                void onRefresh()
                  .then(resetFields)
                  .catch(() => undefined)
              }
            >
              {t('investments.loadLatest')}
            </Button>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={edit.isPending || !editValid || stale}>
              {edit.locked ? t('common.retry') : t('common.save')}
            </Button>
            <Button variant="secondary" disabled={edit.locked} onClick={() => setModal(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={modal === 'close'}
        onOpenChange={(open) => !open && !close.locked && setModal(null)}
        title={isStock ? t('investments.sell') : t('investments.withdraw')}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (closeValid && confirmed && !stale && (close.locked || canClose) && closeInput)
              close.mutate(closeInput);
          }}
        >
          <fieldset disabled={close.locked || stale} className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('investments.fullCloseHelp')}</p>
            {isStock || (isGold && investment.typeMode === 'physical') ? (
              <label className="block space-y-1 text-sm">
                <span>
                  {t('investments.saleAmount')} · {investment.currency}
                </span>
                <input
                  className="field"
                  inputMode="decimal"
                  value={saleAmount}
                  onChange={(event) => setSaleAmount(event.target.value)}
                  required
                />
              </label>
            ) : (
              <p className="font-bold" dir="auto">
                {t('investments.withdrawAmount')}: {formatAmount(investment.balance)}{' '}
                {investment.currency}
              </p>
            )}
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              {t('investments.closeConfirm')}
            </label>
          </fieldset>
          {close.isError ? (
            <InvestmentCommandError error={close.error} locked={close.locked} stale={stale} />
          ) : null}
          {stale ? (
            <Button
              variant="secondary"
              onClick={() =>
                void onRefresh()
                  .then(resetFields)
                  .catch(() => undefined)
              }
            >
              {t('investments.loadLatest')}
            </Button>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={close.isPending || !closeValid || !confirmed || stale}>
              {close.locked
                ? t('common.retry')
                : isStock
                  ? t('investments.sell')
                  : t('investments.withdraw')}
            </Button>
            <Button variant="secondary" disabled={close.locked} onClick={() => setModal(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      </Modal>

      {modal === 'fund' && summary ? (
        <FundInvestmentModal
          investment={investment}
          summary={summary}
          onClose={() => {
            setModal(null);
            void onRefresh();
          }}
        />
      ) : null}

      {modal === 'rate' ? (
        <UpdateCloudRateModal
          investmentId={investment.id}
          currentRate={investment.schedule?.percentage || '0'}
          onClose={() => {
            setModal(null);
            void onRefresh();
          }}
        />
      ) : null}

      {modal === 'price' ? (
        <UpdateEquityPriceModal
          investmentId={investment.id}
          currentPrice={investment.unitPrice}
          onClose={() => {
            setModal(null);
            void onRefresh();
          }}
        />
      ) : null}

      {modal === 'gold' ? (
        <SetGoldPriceModal
          initialKarat={investment.karat || 21}
          onClose={() => {
            setModal(null);
            void onRefresh();
          }}
        />
      ) : null}
    </>
  );
}

export function InvestmentDetailPage() {
  const { t, i18n } = useTranslation();
  const { investmentId = '' } = useParams<{ investmentId: string }>();
  const [page, setPage] = useState(1);

  const detail = useQuery({
    queryKey: ['investment', investmentId, page],
    queryFn: () => api<InvestmentDetailDto>(`/investments/${investmentId}?page=${page}`),
    enabled: Boolean(investmentId),
  });

  const summary = useQuery({
    queryKey: ['investments'],
    queryFn: () => api<InvestmentSummaryDto>('/investments'),
  });

  const onRefresh = useCallback(async () => {
    const result = await detail.refetch();
    if (!result.data) throw new Error('Refresh failed');
    return result.data.investment;
  }, [detail]);

  const investment = detail.data?.investment;
  const events = detail.data?.events ?? [];

  return (
    <section className="space-y-6">
      <div className="mb-2">
        <Link
          to="/investments"
          className="inline-flex items-center gap-2 rounded-xl border border-slate-800 bg-[#0a1329]/90 px-3.5 py-1.5 text-xs font-bold text-slate-300 transition-all hover:border-cyan-400 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{t('investments.back')}</span>
        </Link>
      </div>

      <PageHeader title={investment?.name ?? t('investments.title')} icon={TrendingUp}>
        {investment ? (
          <PositionActions investment={investment} onRefresh={onRefresh} summary={summary.data} />
        ) : null}
      </PageHeader>

      {detail.isLoading ? (
        <ListSkeleton rows={3} />
      ) : detail.isError ? (
        <div role="alert" className="panel space-y-3">
          <p className="text-destructive">{errorText(detail.error)}</p>
          <Button onClick={() => void detail.refetch()}>{t('common.retry')}</Button>
        </div>
      ) : investment ? (
        <>
          <InvestmentCard investment={investment} detail />

          <section className="space-y-4">
            <div>
              <h2 className="text-lg font-bold">{t('investments.history')}</h2>
              <p className="text-xs text-muted-foreground">{t('investments.historyHelp')}</p>
            </div>

            {events.length === 0 ? (
              <EmptyState
                title={t('investments.emptyHistory')}
                body={t('investments.historyHelp')}
                icon={TrendingUp}
              />
            ) : (
              <div className="space-y-3">
                {events.map((event) => (
                  <article
                    key={event.id}
                    className="flex flex-col gap-2 rounded-2xl border border-slate-800 bg-[#081226]/80 p-4 text-sm sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="space-y-1">
                      <p className="font-bold text-white">
                        {t(`investments.events.${event.kind}`, {
                          defaultValue: t('investments.eventFallback'),
                        })}
                      </p>
                      <p className="text-xs text-slate-400">
                        {t('investments.eventAmount')}:{' '}
                        <strong className="text-white">
                          {investmentAmount(event.amount, i18n.language)} EGP
                        </strong>
                        {event.baseAmount ? (
                          <>
                            {' '}
                            · {t('investments.baseAmount')}:{' '}
                            {investmentAmount(event.baseAmount, i18n.language)} EGP
                          </>
                        ) : null}
                        {event.percentage ? (
                          <>
                            {' '}
                            · {t('investments.eventRate')}: {event.percentage}%
                          </>
                        ) : null}
                      </p>
                    </div>

                    <div className="text-xs text-slate-400 sm:text-end">
                      <p>
                        {t('investments.scheduledAt')}:{' '}
                        <span className="text-slate-200">
                          {investmentDate(event.scheduledAt, i18n.language)}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {investmentDate(event.createdAt, i18n.language)}
                      </p>
                    </div>
                  </article>
                ))}

                <Pager
                  page={detail.data?.page ?? 1}
                  pages={Math.ceil((detail.data?.total ?? 0) / 20) || 1}
                  total={detail.data?.total ?? 0}
                  pageSize={detail.data?.pageSize ?? 20}
                  onPage={setPage}
                />
              </div>
            )}
          </section>
        </>
      ) : null}
    </section>
  );
}
