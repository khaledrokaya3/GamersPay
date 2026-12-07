import { useMutation, useQuery } from '@tanstack/react-query';
import { Plus, ShieldCheck, Sparkles, TrendingUp, Briefcase, Coins, Calendar } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type {
  InvestmentDto,
  InvestmentKind,
  InvestmentSummaryDto,
} from '../../contract/investments';
import { Decimal } from '../../contract/money';
import { api } from '../../shared/api/client';
import { invalidateFinancial } from '../../shared/api/invalidate-financial';
import { Button } from '../../shared/ui/button';
import { errorText } from '../../shared/ui/notify';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';
import { INVESTMENT_ASSETS } from './investment-assets';
import { NeonSparkline, PortfolioDonut } from './InvestmentCharts';
import { CreateInvestment } from './InvestmentForms';
import { investmentAmount } from './investment-form';

export function InvestmentsPage() {
  const { t, i18n } = useTranslation();
  const [creatingKind, setCreatingKind] = useState<InvestmentKind | null>(null);

  const summary = useQuery({
    queryKey: ['investments'],
    queryFn: () => api<InvestmentSummaryDto>('/investments'),
  });

  const refresh = useMutation({
    mutationFn: () =>
      api<{ processed: number }>('/investments/process', { method: 'POST', body: {} }),
    onSuccess: () => invalidateFinancial(),
  });

  const data = summary.data;
  const investments = data?.investments ?? [];

  // Filter positions per type
  const stocksPositions = investments.filter(
    (i) => i.kind === 'direct_stocks' || (i.kind as string) === 'Stock',
  );
  const fundsPositions = investments.filter((i) => i.kind === 'equity_funds');
  const goldPositions = investments.filter((i) => i.kind === 'gold_funds');
  const cloudsPositions = investments.filter(
    (i) => i.kind === 'clouds' || (i.kind as string) === 'Yield',
  );

  // Calculate sum of balances per type
  const sumBalance = (list: InvestmentDto[]) =>
    list.reduce((acc, inv) => acc.add(inv.balance || '0'), new Decimal(0));

  const stocksBal = sumBalance(stocksPositions);
  const fundsBal = sumBalance(fundsPositions);
  const goldBal = sumBalance(goldPositions);
  const cloudsBal = sumBalance(cloudsPositions);

  const totalBal = stocksBal.add(fundsBal).add(goldBal).add(cloudsBal);

  // Calculate Cairo-based expected daily return
  const cairoDayOfWeek = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'Africa/Cairo' }),
  ).getDay();
  const cairoToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(
    new Date(),
  );

  const calculateDaily = (list: InvestmentDto[], includeHeldDaily = false) =>
    list.reduce((acc, inv) => {
      if (inv.status !== 'Active') return acc;
      if (inv.schedule) {
        const rate = new Decimal(inv.schedule.percentage).div(100);
        const bal = new Decimal(inv.balance);
        if (bal.lte(0) || rate.lte(0)) return acc;

        if (inv.schedule.frequency === 'daily') {
          if (includeHeldDaily || inv.schedule.weekdays.includes(cairoDayOfWeek)) {
            return acc.add(bal.mul(rate));
          }
        } else if (inv.nextDueAt) {
          const dueDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(
            new Date(inv.nextDueAt),
          );
          if (dueDay === cairoToday) {
            return acc.add(bal.mul(rate));
          }
        }
      }
      return acc;
    }, new Decimal(0));

  const stocksDaily = calculateDaily(stocksPositions);
  const fundsDaily = calculateDaily(fundsPositions);
  const goldDaily = calculateDaily(goldPositions);
  const cloudsDaily = calculateDaily(cloudsPositions);
  const totalDaily = stocksDaily.add(fundsDaily).add(goldDaily).add(cloudsDaily);
  const totalEarnedDaily = calculateDaily(investments, true);

  const todayProfitValue = totalDaily.toFixed(4);

  const activeMoney =
    data && new Decimal(data.totals.balance).gt(0)
      ? data.totals.balance
      : (data?.totals.capital ?? '0.0000');

  // Compute percentages for donut chart
  const computePct = (val: Decimal) =>
    totalBal.gt(0) ? Number(val.div(totalBal).mul(100).toFixed(0)) : 0;

  const donutClouds = totalBal.gt(0) ? computePct(cloudsBal) : 25;
  const donutGold = totalBal.gt(0) ? computePct(goldBal) : 25;
  const donutFunds = totalBal.gt(0) ? computePct(fundsBal) : 25;
  const donutStocks = totalBal.gt(0) ? computePct(stocksBal) : 25;

  // Monthly expected return (approx 30 days of daily)
  const monthlyExpected = totalEarnedDaily.gt(0) ? totalEarnedDaily.mul(30).toFixed(2) : '0.00';

  const typeDetailsRows = [
    {
      kind: 'clouds' as const,
      balance: cloudsBal.toFixed(4),
      daily: cloudsDaily.toFixed(4),
      pct: donutClouds,
      barColor: 'bg-[#8b5cf6] shadow-[0_0_8px_rgba(139,92,246,0.8)]',
    },
    {
      kind: 'gold_funds' as const,
      balance: goldBal.toFixed(4),
      daily: goldDaily.toFixed(4),
      pct: donutGold,
      barColor: 'bg-[#f59e0b] shadow-[0_0_8px_rgba(245,158,11,0.8)]',
    },
    {
      kind: 'equity_funds' as const,
      balance: fundsBal.toFixed(4),
      daily: fundsDaily.toFixed(4),
      pct: donutFunds,
      barColor: 'bg-[#22c55e] shadow-[0_0_8px_rgba(34,197,94,0.8)]',
    },
    {
      kind: 'direct_stocks' as const,
      balance: stocksBal.toFixed(4),
      daily: stocksDaily.toFixed(4),
      pct: donutStocks,
      barColor: 'bg-[#38bdf8] shadow-[0_0_8px_rgba(56,189,248,0.8)]',
    },
  ];

  return (
    <section className="mx-auto max-w-5xl space-y-6">
      {/* Top Page Header */}
      <PageHeader title={t('investments.title')} icon={TrendingUp}>
        <div className="flex flex-wrap items-center gap-2.5">
          {data ? (
            <div className="flex items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-3.5 py-2 text-xs text-slate-300 shadow-inner">
              <span className="text-slate-400">{t('investments.availableCash')}:</span>
              <strong className="font-extrabold text-emerald-400 tabular-nums" dir="auto">
                {investmentAmount(data.cash.EGP, i18n.language)} EGP
              </strong>
            </div>
          ) : null}
          <Button
            variant="secondary"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
            className="rounded-xl border border-slate-700 bg-slate-900/80 px-4 py-2 text-xs sm:text-sm font-semibold text-slate-200 shadow-sm transition-all hover:border-cyan-400 hover:text-white"
          >
            {refresh.isPending ? t('common.loading') : t('common.refresh')}
          </Button>
          <Button
            disabled={!data}
            onClick={() => setCreatingKind('direct_stocks')}
            className="flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 via-indigo-600 to-blue-600 px-5 py-2 text-xs sm:text-sm font-bold text-white shadow-[0_4px_20px_rgba(99,102,241,0.4)] transition-all hover:brightness-110 active:scale-[0.98]"
          >
            <Plus className="h-4 w-4" />
            {t('investments.add')}
          </Button>
        </div>
      </PageHeader>

      {refresh.isError ? (
        <p
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm font-semibold text-rose-300 shadow-[0_0_15px_rgba(244,63,94,0.15)]"
        >
          {errorText(refresh.error)}
        </p>
      ) : null}

      {summary.isLoading ? (
        <ListSkeleton rows={4} />
      ) : summary.isError ? (
        <div
          role="alert"
          className="panel space-y-3 rounded-2xl border border-slate-800 bg-[#0c162d]/90 p-6"
        >
          <p className="text-rose-300">{errorText(summary.error)}</p>
          <Button onClick={() => void summary.refetch()}>{t('common.retry')}</Button>
        </div>
      ) : data ? (
        <>
          {/* Top Hero Portfolio Card matching reference style */}
          <article
            className="relative overflow-hidden rounded-3xl border border-indigo-500/30 bg-gradient-to-r from-[#04081c] via-[#070d28] to-[#091032] p-5 sm:p-6 lg:p-7 shadow-[0_0_35px_rgba(79,70,229,0.18)]"
            dir="ltr"
          >
            {/* Glowing Neon Sparkline Wave anchored safely to the bottom right */}
            <div className="pointer-events-none absolute bottom-0 end-0 w-3/5 sm:w-1/2 h-[70%] sm:h-[75%] flex items-end justify-end overflow-hidden">
              <NeonSparkline className="h-full w-full max-w-[480px]" />
            </div>

            <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
              {/* Left Side: 3D Wallet + Info */}
              <div className="flex items-center gap-4 sm:gap-6">
                {/* 3D Purple Glowing Wallet Image */}
                <img
                  src={INVESTMENT_ASSETS.hero_wallet.img}
                  alt={INVESTMENT_ASSETS.hero_wallet.nameAr}
                  className="h-20 w-20 sm:h-24 sm:w-24 shrink-0 object-contain drop-shadow-[0_10px_25px_rgba(139,92,246,0.6)] transition-transform duration-300 hover:scale-105"
                />

                <div className="space-y-1.5" dir="auto">
                  <dt className="text-xs sm:text-sm font-bold text-slate-300">
                    {t('investments.dashboard.portfolioTotal')}
                  </dt>
                  <dd className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-white tracking-tight tabular-nums flex items-baseline gap-1.5">
                    <span>{investmentAmount(activeMoney, i18n.language)}</span>
                    <span className="text-lg sm:text-xl font-bold text-[#8b5cf6]">EGP</span>
                  </dd>

                  {/* Expected Daily Return Capsule Pill */}
                  <div className="pt-1">
                    <div className="inline-flex items-center gap-2.5 rounded-full border border-emerald-500/50 bg-[#042817]/90 px-4 py-1.5 shadow-[0_0_15px_rgba(16,185,129,0.3)]">
                      <TrendingUp className="h-4 w-4 text-[#00e676] shrink-0" />
                      <div className="flex flex-col text-start">
                        <span className="text-[10px] sm:text-[11px] font-bold text-emerald-300/90 leading-tight">
                          {t('investments.dashboard.expectedDaily')}
                        </span>
                        <span className="text-xs sm:text-sm font-black text-[#00e676] tabular-nums leading-tight">
                          +{investmentAmount(todayProfitValue, i18n.language)} EGP
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Top-Right: Last Updated Date + Calendar Icon positioned safely above diagram */}
              <div
                className="relative z-20 self-end sm:self-start flex flex-col items-end text-end shrink-0"
                dir="auto"
              >
                <span className="text-[11px] font-semibold text-slate-400">
                  {t('investments.dashboard.lastUpdated')}
                </span>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs sm:text-sm font-bold text-slate-200">
                  <span>{cairoToday}</span>
                  <Calendar className="h-4 w-4 text-purple-400 shrink-0" />
                </div>
              </div>
            </div>
          </article>

          {/* 4 Investment Types Section with 2-in-grid on mobile */}
          <div className="space-y-3 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base sm:text-lg font-black text-white tracking-wide">
                  {t('investments.dashboard.investmentTypes')}
                </h3>
                <p className="text-xs text-slate-400">{t('investments.dashboard.typesSubtitle')}</p>
              </div>
            </div>

            {/* Grid system: 2 cols on mobile, 4 cols on lg */}
            <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
              {(
                [
                  {
                    kind: 'direct_stocks' as const,
                    count: stocksPositions.length,
                    asset: INVESTMENT_ASSETS.direct_stocks,
                    glowClass: 'investment-glow-stocks',
                    btnColor: 'hover:border-cyan-400 text-cyan-300',
                  },
                  {
                    kind: 'equity_funds' as const,
                    count: fundsPositions.length,
                    asset: INVESTMENT_ASSETS.equity_funds,
                    glowClass: 'investment-glow-funds',
                    btnColor: 'hover:border-emerald-400 text-emerald-300',
                  },
                  {
                    kind: 'gold_funds' as const,
                    count: goldPositions.length,
                    asset: INVESTMENT_ASSETS.gold_funds,
                    glowClass: 'investment-glow-gold',
                    btnColor: 'hover:border-amber-400 text-amber-300',
                  },
                  {
                    kind: 'clouds' as const,
                    count: cloudsPositions.length,
                    asset: INVESTMENT_ASSETS.clouds,
                    glowClass: 'investment-glow-clouds',
                    btnColor: 'hover:border-purple-400 text-purple-300',
                  },
                ] as const
              ).map(({ kind, count, asset, glowClass, btnColor }) => (
                <article
                  key={kind}
                  className={`group relative flex flex-col justify-between overflow-hidden rounded-2xl sm:rounded-3xl border border-slate-800/80 bg-gradient-to-br from-[#0c1833]/90 via-[#0a1329]/85 to-[#070e20]/90 p-3 sm:p-5 backdrop-blur-md transition-all duration-300 ${glowClass}`}
                >
                  <div className="space-y-2 sm:space-y-3 text-center sm:text-start">
                    {/* Centered 3D Image */}
                    <div className="flex justify-center">
                      <img
                        src={asset.img}
                        alt={asset.nameAr}
                        className="h-16 w-16 sm:h-20 sm:w-20 rounded-2xl object-cover shadow-[0_6px_20px_rgba(0,0,0,0.5)] transition-transform duration-300 group-hover:scale-105"
                        loading="lazy"
                      />
                    </div>

                    <div>
                      <h4 className="text-sm sm:text-base font-black text-white group-hover:text-cyan-300 transition-colors">
                        {i18n.language === 'ar' ? asset.nameAr : asset.nameEn}
                      </h4>
                      <p className="mt-1 line-clamp-2 text-[10px] sm:text-xs text-slate-300 leading-relaxed">
                        {t(`investments.typeDescriptions.${kind}`)}
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 sm:mt-4 flex items-center justify-between border-t border-slate-800/70 pt-2 sm:pt-3">
                    <span className="text-[10px] sm:text-xs font-semibold text-slate-400">
                      {count} {t('investments.dashboard.positions')}
                    </span>
                    <Link
                      to={`/investments/type/${kind}`}
                      className={`inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/90 px-2 sm:px-3 py-1 text-[10px] sm:text-xs font-bold transition-all ${btnColor}`}
                    >
                      <span>{t('investments.dashboard.details')}</span>
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          </div>

          {/* 2-Column Section: Donut Portfolio Allocation + Quick Summary */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Left: Portfolio Donut Allocation */}
            <article className="rounded-3xl border border-slate-800/80 bg-gradient-to-br from-[#0c1833]/90 via-[#0a1329]/85 to-[#070e20]/90 p-5 sm:p-6 backdrop-blur-md">
              <h3 className="mb-4 text-sm sm:text-base font-black text-white flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-purple-400" />
                <span>{t('investments.dashboard.portfolioDistribution')}</span>
              </h3>
              <PortfolioDonut
                totalAmount={investmentAmount(activeMoney, i18n.language)}
                cloudsPct={donutClouds}
                goldPct={donutGold}
                fundsPct={donutFunds}
                stocksPct={donutStocks}
              />
            </article>

            {/* Right: Quick Summary Card */}
            <article className="rounded-3xl border border-slate-800/80 bg-gradient-to-br from-[#0c1833]/90 via-[#0a1329]/85 to-[#070e20]/90 p-5 sm:p-6 backdrop-blur-md">
              <h3 className="mb-4 text-sm sm:text-base font-black text-white flex items-center gap-2">
                <Briefcase className="h-4 w-4 text-cyan-400" />
                <span>{t('investments.dashboard.quickSummary')}</span>
              </h3>

              <div className="space-y-3">
                {/* Row 1: Expected Daily Return */}
                <div className="flex items-center justify-between rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3 sm:p-3.5">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400 shadow-[0_0_10px_rgba(34,197,94,0.3)]">
                      <TrendingUp className="h-4 w-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-bold text-slate-300">
                      {t('investments.dashboard.expectedDaily')}
                    </span>
                  </div>
                  <span className="text-sm sm:text-base font-black text-[#00e676] tabular-nums">
                    +{investmentAmount(todayProfitValue, i18n.language)} EGP
                  </span>
                </div>

                {/* Row 2: Total Invested Capital */}
                <div className="flex items-center justify-between rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3 sm:p-3.5">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-purple-500/30 bg-purple-500/15 text-purple-400 shadow-[0_0_10px_rgba(139,92,246,0.3)]">
                      <Coins className="h-4 w-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-bold text-slate-300">
                      {t('investments.dashboard.investedCapital')}
                    </span>
                  </div>
                  <span className="text-sm sm:text-base font-black text-white tabular-nums">
                    {investmentAmount(activeMoney, i18n.language)} EGP
                  </span>
                </div>

                {/* Row 3: Active Investments Count */}
                <div className="flex items-center justify-between rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3 sm:p-3.5">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-blue-500/30 bg-blue-500/15 text-blue-400 shadow-[0_0_10px_rgba(59,130,246,0.3)]">
                      <Briefcase className="h-4 w-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-bold text-slate-300">
                      {t('investments.dashboard.activeCount')}
                    </span>
                  </div>
                  <span className="text-sm sm:text-base font-black text-cyan-300 tabular-nums">
                    {investments.length}
                  </span>
                </div>

                {/* Row 4: Estimated Monthly Return */}
                <div className="flex items-center justify-between rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3 sm:p-3.5">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400 shadow-[0_0_10px_rgba(34,197,94,0.3)]">
                      <TrendingUp className="h-4 w-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-bold text-slate-300">
                      {t('investments.dashboard.monthlyExpected')}
                    </span>
                  </div>
                  <span className="text-sm sm:text-base font-black text-emerald-400 tabular-nums">
                    +{investmentAmount(monthlyExpected, i18n.language)} EGP
                  </span>
                </div>
              </div>
            </article>
          </div>

          {/* Bottom Table: Investment Details per Type */}
          <article className="rounded-3xl border border-slate-800/80 bg-gradient-to-br from-[#0c1833]/90 via-[#0a1329]/85 to-[#070e20]/90 p-5 sm:p-6 backdrop-blur-md">
            <h3 className="mb-4 text-sm sm:text-base font-black text-white">
              {t('investments.dashboard.tableTitle')}
            </h3>

            <div className="overflow-x-auto">
              <table className="w-full text-xs sm:text-sm text-start">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 text-[11px] sm:text-xs">
                    <th className="pb-3 text-start">{t('investments.dashboard.typeCol')}</th>
                    <th className="pb-3 text-start">{t('investments.dashboard.investedCol')}</th>
                    <th className="pb-3 text-start">{t('investments.dashboard.dailyCol')}</th>
                    <th className="pb-3 text-start">{t('investments.dashboard.shareCol')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {typeDetailsRows.map((row) => {
                    const asset = INVESTMENT_ASSETS[row.kind];
                    return (
                      <tr key={row.kind} className="hover:bg-slate-800/30 transition-colors">
                        <td className="py-3">
                          <Link
                            to={`/investments/type/${row.kind}`}
                            className="flex items-center gap-2 font-bold text-white hover:text-cyan-300"
                          >
                            <img
                              src={asset.img}
                              alt={asset.nameAr}
                              className="h-7 w-7 rounded-lg object-cover"
                            />
                            <span>{i18n.language === 'ar' ? asset.nameAr : asset.nameEn}</span>
                          </Link>
                        </td>
                        <td className="py-3 font-semibold text-slate-200 tabular-nums">
                          {investmentAmount(row.balance, i18n.language)} EGP
                        </td>
                        <td className="py-3 font-bold text-[#00e676] tabular-nums">
                          +{investmentAmount(row.daily, i18n.language)} EGP
                        </td>
                        <td className="py-3">
                          <div className="flex items-center gap-2">
                            <span className="w-8 font-bold text-slate-300 tabular-nums">
                              {row.pct}%
                            </span>
                            <div className="h-2 w-20 sm:w-28 rounded-full bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${row.barColor}`}
                                style={{ width: `${Math.min(100, Math.max(5, row.pct))}%` }}
                              />
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </article>

          {/* Security and Reassurance Banner with CTA */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 rounded-3xl border border-indigo-500/25 bg-gradient-to-r from-[#0c1833]/90 via-[#0e1b3d]/85 to-[#0c1833]/90 p-5 sm:p-6 text-slate-300 shadow-sm backdrop-blur-md">
            <div className="flex items-center gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-indigo-400/40 bg-indigo-500/15 text-indigo-300 shadow-[0_0_15px_rgba(99,102,241,0.3)]">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <div className="space-y-0.5">
                <h4 className="text-sm sm:text-base font-bold text-white">
                  {t('investments.dashboard.securityTitle')}
                </h4>
                <p className="text-xs text-slate-400">
                  {t('investments.dashboard.securitySubtitle')}
                </p>
              </div>
            </div>

            <Button
              onClick={() => setCreatingKind('direct_stocks')}
              className="w-full sm:w-auto rounded-xl bg-gradient-to-r from-violet-600 via-indigo-600 to-blue-600 px-6 py-3 text-xs sm:text-sm font-bold text-white shadow-[0_4px_20px_rgba(99,102,241,0.4)] transition-all hover:brightness-110 active:scale-[0.98]"
            >
              {t('investments.dashboard.startNow')}
            </Button>
          </div>

          {/* Empty state when no investments exist in the portfolio */}
          {investments.length === 0 ? (
            <div className="pt-2">
              <EmptyState
                title={t('investments.emptyTitle')}
                body={t('investments.emptyHelp')}
                icon={TrendingUp}
              />
            </div>
          ) : null}

          {creatingKind ? (
            <CreateInvestment
              summary={data}
              initialKind={creatingKind}
              onClose={() => setCreatingKind(null)}
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}
