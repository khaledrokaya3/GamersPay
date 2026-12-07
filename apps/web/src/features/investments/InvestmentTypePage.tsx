import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Plus, RefreshCw, Sparkles, TrendingUp } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import type {
  InvestmentGoldPriceDto,
  InvestmentKind,
  InvestmentSummaryDto,
} from '../../contract/investments';
import { Decimal } from '../../contract/money';
import { api } from '../../shared/api/client';
import { Button } from '../../shared/ui/button';
import { EmptyState, ListSkeleton } from '../../shared/ui/states';
import { INVESTMENT_ASSETS } from './investment-assets';
import { InvestmentCard } from './InvestmentCard';
import { CreateInvestment, SetGoldPriceModal, findGoldPrice } from './InvestmentForms';
import { investmentAmount } from './investment-form';

export function InvestmentTypePage() {
  const { t, i18n } = useTranslation();
  const { type = 'direct_stocks' } = useParams<{ type: string }>();
  const [creating, setCreating] = useState(false);
  const [showGoldModal, setShowGoldModal] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const queryClient = useQueryClient();

  const syncMutation = useMutation({
    mutationFn: () =>
      api<InvestmentGoldPriceDto[]>('/investments/gold-prices/sync-isagha', { method: 'POST' }),
    onSuccess: () => {
      setSyncFeedback({ type: 'success', message: t('investments.gold.syncSuccess') });
      void queryClient.invalidateQueries({ queryKey: ['investments'] });
      void queryClient.invalidateQueries({ queryKey: ['investments', 'gold-prices'] });
      void goldPrices.refetch();
    },
    onError: (err: unknown) => {
      setSyncFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : t('investments.gold.syncError'),
      });
    },
  });

  // Validate kind
  const validKinds: InvestmentKind[] = ['direct_stocks', 'clouds', 'gold_funds', 'equity_funds'];
  const kind: InvestmentKind = validKinds.includes(type as InvestmentKind)
    ? (type as InvestmentKind)
    : 'direct_stocks';

  const asset = INVESTMENT_ASSETS[kind];

  const summary = useQuery({
    queryKey: ['investments'],
    queryFn: () => api<InvestmentSummaryDto>('/investments'),
  });

  const goldPrices = useQuery({
    queryKey: ['investments', 'gold-prices'],
    queryFn: () => api<InvestmentGoldPriceDto[]>('/investments/gold-prices'),
    enabled: kind === 'gold_funds',
  });

  const data = summary.data;
  const positions = (data?.investments ?? []).filter((item) => {
    if (kind === 'direct_stocks')
      return item.kind === 'direct_stocks' || (item.kind as string) === 'Stock';
    if (kind === 'clouds') return item.kind === 'clouds' || (item.kind as string) === 'Yield';
    return item.kind === kind;
  });

  // Calculate totals for this type
  const typeBalance = positions.reduce((acc, inv) => acc.add(inv.balance || '0'), new Decimal(0));

  return (
    <section className="mx-auto max-w-5xl space-y-6">
      {/* Top Header with Back to Investments */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/investments"
          className="inline-flex items-center gap-2 rounded-xl border border-slate-800 bg-[#0a1329]/90 px-4 py-2 text-xs font-bold text-slate-300 transition-all hover:border-cyan-400 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{t('investments.back')}</span>
        </Link>

        <div className="flex items-center gap-2">
          {kind === 'gold_funds' ? (
            <>
              <Button
                variant="secondary"
                disabled={syncMutation.isPending}
                onClick={() => {
                  setSyncFeedback(null);
                  syncMutation.mutate();
                }}
                className="flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs font-bold text-amber-300 shadow-sm transition-all hover:border-amber-400 hover:bg-amber-500/20 hover:text-white disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncMutation.isPending ? 'animate-spin' : ''}`}
                />
                <span>
                  {syncMutation.isPending
                    ? t('investments.gold.syncing')
                    : t('investments.gold.syncIsagha')}
                </span>
              </Button>
              <Button
                variant="secondary"
                onClick={() => setShowGoldModal(true)}
                className="rounded-xl border border-amber-500/40 bg-amber-950/40 px-4 py-2 text-xs font-bold text-amber-300 shadow-sm transition-all hover:border-amber-400 hover:text-white"
              >
                {t('investments.gold.updatePrice')}
              </Button>
            </>
          ) : null}

          <Button
            disabled={!data}
            onClick={() => setCreating(true)}
            className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 via-indigo-600 to-blue-600 px-5 py-2 text-xs sm:text-sm font-bold text-white shadow-[0_4px_20px_rgba(99,102,241,0.4)] transition-all hover:brightness-110 active:scale-[0.98]"
          >
            <Plus className="h-4 w-4" />
            {t('investments.add')}
          </Button>
        </div>
      </div>

      {/* Hero Banner for this specific type */}
      <article className="relative overflow-hidden rounded-3xl border border-slate-800/80 bg-gradient-to-br from-[#0c1833]/95 via-[#0a142c]/90 to-[#070e20]/95 p-6 backdrop-blur-xl shadow-xl">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-5">
          <div className="flex items-center gap-4">
            <img
              src={asset.img}
              alt={asset.nameAr}
              className="h-20 w-20 rounded-2xl object-cover shadow-[0_6px_24px_rgba(0,0,0,0.5)]"
            />
            <div className="space-y-1">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-purple-400/30 bg-purple-500/15 px-3 py-0.5 text-xs font-bold text-purple-300">
                <Sparkles className="h-3 w-3" />
                {t(`investments.types.${kind}`)}
              </span>
              <h1 className="text-2xl font-black text-white">
                {i18n.language === 'ar' ? asset.nameAr : asset.nameEn}
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 max-w-md">
                {t(`investments.typeDescriptions.${kind}`)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-4 rounded-2xl border border-slate-800/90 bg-[#081226]/80 p-4">
            <div>
              <dt className="text-xs font-semibold text-slate-400">{t('investments.balance')}</dt>
              <dd className="mt-1 text-xl sm:text-2xl font-black text-white tabular-nums">
                {investmentAmount(typeBalance.toFixed(4), i18n.language)} EGP
              </dd>
            </div>
            <div className="border-s border-slate-800 ps-4">
              <dt className="text-xs font-semibold text-slate-400">
                {t('investments.dashboard.activeCount')}
              </dt>
              <dd className="mt-1 text-xl sm:text-2xl font-black text-emerald-400 tabular-nums">
                {positions.length}
              </dd>
            </div>
          </div>
        </div>

        {/* Live Gold Prices Sub-Section */}
        {kind === 'gold_funds' && goldPrices.data ? (
          <div className="mt-6 border-t border-slate-800/80 pt-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-amber-300">
                {t('investments.gold.livePrices')}
              </h3>
              {syncFeedback ? (
                <span
                  className={`text-xs font-semibold ${
                    syncFeedback.type === 'success' ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {syncFeedback.message}
                </span>
              ) : null}
            </div>
            <div className="grid grid-cols-3 gap-2.5 sm:gap-4">
              {([18, 21, 24] as const).map((karat) => {
                const price = findGoldPrice(goldPrices.data, karat);
                return (
                  <div
                    key={karat}
                    className="rounded-xl border border-amber-500/20 bg-amber-950/20 p-2.5 text-center"
                  >
                    <span className="block text-[11px] font-bold text-amber-300">
                      {t('investments.gold.karatUnit', { karat })}
                    </span>
                    <span className="mt-1 block text-sm sm:text-base font-black text-white tabular-nums">
                      {price ? `${investmentAmount(price.pricePerGram, i18n.language)} EGP` : '—'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </article>

      {/* Positions list */}
      <section className="space-y-4">
        <h2 className="text-lg font-black text-white">
          {t(`investments.types.${kind}`)} ({positions.length})
        </h2>

        {summary.isLoading ? (
          <ListSkeleton rows={3} />
        ) : positions.length ? (
          <div className="grid gap-4 md:grid-cols-2">
            {positions.map((investment) => (
              <InvestmentCard key={investment.id} investment={investment} />
            ))}
          </div>
        ) : (
          <EmptyState
            title={t('investments.emptyTitle')}
            body={t('investments.emptyHelp')}
            icon={TrendingUp}
          />
        )}
      </section>

      {creating && data ? (
        <CreateInvestment summary={data} initialKind={kind} onClose={() => setCreating(false)} />
      ) : null}

      {showGoldModal ? (
        <SetGoldPriceModal
          onClose={() => {
            setShowGoldModal(false);
            void goldPrices.refetch();
          }}
        />
      ) : null}
    </section>
  );
}
