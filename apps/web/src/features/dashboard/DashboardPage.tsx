import { currencyLabel } from '../../shared/lib/format';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { conversionInputSchema, type ConversionInput } from '../../contract';
import { Modal } from '../../shared/ui/modal';
import { useFinancialCommand } from '../wallets/WalletPage';
import {
  AlertTriangle,
  ArrowRightLeft,
  CircleDollarSign,
  Landmark,
  LayoutDashboard,
  RefreshCw,
  TrendingUp,
  Users,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Decimal, type WalletSummaryDto } from '../../contract';
import type { InvestmentSummaryDto } from '../../contract/investments';
import { api } from '../../shared/api/client';
import { cn } from '../../shared/lib/cn';
import { useUiStore, type Period } from '../../shared/state/ui-store';
import { Button } from '../../shared/ui/button';
import { errorText } from '../../shared/ui/notify';
import { ListSkeleton, PageHeader } from '../../shared/ui/states';
import { OpeningSetup, walletAmount } from '../wallets/WalletPage';
import {
  BotCyber3D,
  ConverterOrbit3D,
  DailyProfit3D,
  EgpPound3D,
  GearUpLogo3D,
  HeroWallet3D,
  HuaweiLogo3D,
  InventoryCrate3D,
  ProfitGrowth3D,
  TotalCapital3D,
  YuanExchange3D,
} from './DashboardIllustrations';

const periods: Period[] = ['today', 'week', 'month', 'year', 'custom'];

interface CashPeriod {
  netCashProfitUsd: string;
  usdIncome: string;
  usdExpenses: string;
  estimatedMarginUsd: string;
}

interface NetCashSummary {
  inflowsUsd: string;
  outflowsUsd: string;
  netUsd: string;
}

interface DashboardReport {
  accountingVersion: number;
  cutoverAt: string | null;
  previousAvailable: boolean;
  current: CashPeriod;
  previous: CashPeriod;
  today: Pick<CashPeriod, 'netCashProfitUsd' | 'usdIncome' | 'usdExpenses'>;
  netProfit: { current: NetCashSummary; today: NetCashSummary };
  debts: { byCurrency: Record<'USD' | 'CNY' | 'EGP', { lent: string; borrowed: string }> };
  inventory: { count: number; value: string };
}

function DashboardMetricCard({
  english,
  arabic,
  amount,
  currency,
  icon: Icon,
  illustration,
  tone,
  change,
  note,
}: {
  english: string;
  arabic: string;
  amount: string | undefined;
  currency: string;
  icon?: typeof TrendingUp;
  illustration?: React.ReactNode;
  tone: 'emerald' | 'rose' | 'sky' | 'amber';
  change?: string | null;
  note?: string;
  signed?: boolean;
}) {
  const tones = {
    emerald: {
      border: 'border-emerald-500/35 hover:border-emerald-400/70',
      glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(0,230,118,0.22)]',
      iconBg: 'bg-emerald-500/15 border border-emerald-500/30 text-[#00e676]',
      currency: 'text-emerald-400',
    },
    rose: {
      border: 'border-rose-500/35 hover:border-rose-400/70',
      glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(244,63,94,0.22)]',
      iconBg: 'bg-rose-500/15 border border-rose-500/30 text-rose-300',
      currency: 'text-rose-400',
    },
    sky: {
      border: 'border-cyan-500/35 hover:border-cyan-400/70',
      glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(0,210,255,0.22)]',
      iconBg: 'bg-cyan-500/15 border border-cyan-500/30 text-cyan-300',
      currency: 'text-cyan-400',
    },
    amber: {
      border: 'border-amber-500/35 hover:border-amber-400/70',
      glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_25px_rgba(245,158,11,0.22)]',
      iconBg: 'bg-amber-500/15 border border-amber-500/30 text-amber-300',
      currency: 'text-amber-400',
    },
  }[tone];

  return (
    <article
      className={cn(
        'relative flex min-h-[7.5rem] sm:min-h-44 flex-col justify-between overflow-hidden rounded-2xl sm:rounded-3xl border bg-gradient-to-br from-[#0c1833]/95 via-[#0a1329]/90 to-[#070e20]/95 p-3 sm:p-5 backdrop-blur-md transition-all duration-300',
        tones.border,
        tones.glow,
      )}
    >
      <div className="flex items-start justify-between gap-1.5 sm:gap-3">
        <div className="min-w-0 space-y-0.5 sm:space-y-1">
          <p className="text-[9px] sm:text-xs font-black uppercase tracking-wider text-slate-400 leading-tight truncate">
            {english}
          </p>
          <h2 className="text-xs sm:text-base font-black text-white tracking-wide leading-tight">
            {arabic}
          </h2>
        </div>
        {illustration ? (
          <div className="shrink-0 transition-transform duration-300 hover:scale-105">
            {illustration}
          </div>
        ) : Icon ? (
          <span
            className={cn(
              'grid h-8 w-8 sm:h-12 sm:w-12 shrink-0 place-items-center rounded-xl sm:rounded-2xl border shadow-inner',
              tones.iconBg,
            )}
          >
            <Icon className="h-4 w-4 sm:h-6 sm:w-6" aria-hidden="true" />
          </span>
        ) : null}
      </div>

      <div className="mt-2 sm:mt-4">
        <p
          className={cn(
            'text-base sm:text-2xl lg:text-3xl text-white font-black tracking-tight tabular-nums drop-shadow-[0_0_12px_rgba(255,255,255,0.2)]',
          )}
          dir="ltr"
        >
          {walletAmount(amount, 'en')}{' '}
          <span className={cn('text-xs sm:text-sm font-bold', tones.currency)}>{currency}</span>
        </p>
        {change != null ? (
          <div className="mt-1 sm:mt-2.5">
            <span
              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] sm:text-xs font-bold text-[#00e676] shadow-[0_0_10px_rgba(0,230,118,0.2)]"
              dir="ltr"
            >
              ▲ {change}% vs last period
            </span>
          </div>
        ) : note ? (
          <p className="mt-1 sm:mt-2 text-[10px] sm:text-xs font-medium text-slate-400 leading-snug line-clamp-2">
            {note}
          </p>
        ) : null}
      </div>
    </article>
  );
}

function BalanceCard({
  english,
  arabic,
  amount,
  unit,
  icon: Icon,
  illustration,
  tone,
}: {
  english: string;
  arabic: string;
  amount: string | undefined;
  unit: string;
  icon?: typeof TrendingUp;
  illustration?: React.ReactNode;
  tone: 'orange' | 'sky' | 'purple' | 'green';
}) {
  const tones = {
    orange: {
      border: 'border-rose-500/35 hover:border-rose-400/70',
      glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(244,63,94,0.22)]',
      iconBg: 'bg-rose-500/15 border border-rose-500/30 text-rose-300',
      unitColor: 'text-rose-400',
    },
    sky: {
      border: 'border-cyan-500/35 hover:border-cyan-400/70',
      glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(0,210,255,0.22)]',
      iconBg: 'bg-cyan-500/15 border border-cyan-500/30 text-cyan-300',
      unitColor: 'text-cyan-400',
    },
    purple: {
      border: 'border-purple-500/35 hover:border-purple-400/70',
      glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(139,92,246,0.22)]',
      iconBg: 'bg-purple-500/15 border border-purple-500/30 text-purple-300',
      unitColor: 'text-purple-400',
    },
    green: {
      border: 'border-emerald-500/35 hover:border-emerald-400/70',
      glow: 'shadow-[0_8px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_0_30px_rgba(16,185,129,0.22)]',
      iconBg: 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-300',
      unitColor: 'text-emerald-400',
    },
  }[tone];

  return (
    <article
      className={cn(
        'relative flex min-h-[7.5rem] sm:min-h-44 flex-col justify-between overflow-hidden rounded-2xl sm:rounded-3xl border bg-gradient-to-br from-[#0c1833]/95 via-[#0a1329]/90 to-[#070e20]/95 p-3 sm:p-5 backdrop-blur-md transition-all duration-300',
        tones.border,
        tones.glow,
      )}
    >
      <div className="flex items-start justify-between gap-1.5 sm:gap-3">
        <div className="min-w-0 space-y-0.5 sm:space-y-1">
          <p className="text-[9px] sm:text-xs font-black uppercase tracking-wider text-slate-400 leading-tight truncate">
            {english}
          </p>
          <h3 className="text-xs sm:text-base font-black text-white tracking-wide leading-tight">
            {arabic}
          </h3>
        </div>
        {illustration ? (
          <div className="shrink-0 transition-transform duration-300 hover:scale-105">
            {illustration}
          </div>
        ) : Icon ? (
          <span
            className={cn(
              'grid h-8 w-8 sm:h-12 sm:w-12 shrink-0 place-items-center rounded-xl sm:rounded-2xl border shadow-inner',
              tones.iconBg,
            )}
          >
            <Icon className="h-4 w-4 sm:h-6 sm:w-6" aria-hidden="true" />
          </span>
        ) : null}
      </div>

      <div className="mt-2 sm:mt-4">
        <p
          className="text-base sm:text-2xl lg:text-3xl font-black text-white tracking-tight tabular-nums drop-shadow-[0_0_12px_rgba(255,255,255,0.2)]"
          dir="ltr"
        >
          {walletAmount(amount, 'en')}{' '}
          <span className={cn('text-xs sm:text-sm font-bold', tones.unitColor)}>{unit}</span>
        </p>
      </div>
    </article>
  );
}

export function DashboardPage() {
  const { t, i18n } = useTranslation();
  const fixedEn = i18n.getFixedT('en');
  const fixedAr = i18n.getFixedT('ar');
  const period = useUiStore((state) => state.period);
  const setPeriod = useUiStore((state) => state.setPeriod);
  const customFrom = useUiStore((state) => state.customFrom);
  const customTo = useUiStore((state) => state.customTo);
  const setCustomRange = useUiStore((state) => state.setCustomRange);
  const range = periodBounds(period, customFrom, customTo);
  const today = periodBounds('today', '', '');
  const invalidRange = range.from > range.to;
  const report = useQuery({
    queryKey: ['dashboard', range.from, range.to, today.from, today.to],
    enabled: !invalidRange,
    queryFn: () =>
      api<DashboardReport>(
        `/reports/full?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}&todayFrom=${encodeURIComponent(today.from)}&todayTo=${encodeURIComponent(today.to)}`,
      ),
  });
  // Current wallet holdings are independent of the selected report period.
  const wallets = useQuery({
    queryKey: ['wallets'],
    queryFn: () => api<WalletSummaryDto>('/wallets'),
  });
  const investments = useQuery({
    queryKey: ['investments'],
    queryFn: () => api<InvestmentSummaryDto>('/investments'),
  });
  const botStatus = useQuery({
    queryKey: ['bot', 'status'],
    queryFn: () =>
      api<{
        unspentDepositsUsd?: string;
        unspentDepositsEgp?: string;
        gearupCodesProfitUsd?: string;
      }>('/bot/status'),
  });
  const capital = useQuery({
    queryKey: ['reports', 'capital'],
    queryFn: () => api<{ totalCapitalUsd: string }>('/reports/capital'),
  });
  const data = report.data;
  const egpBalance = wallets.data?.wallets.find((item) => item.asset === 'EGP')?.balance;
  const egpPerUsd = wallets.data?.exchange.egpPerUsd;
  const usdEstimate =
    egpBalance && egpPerUsd && !new Decimal(egpPerUsd).isZero()
      ? new Decimal(egpBalance).div(egpPerUsd).toFixed(2)
      : undefined;

  const [convertOpen, setConvertOpen] = useState(false);
  const [convertEgpSpent, setConvertEgpSpent] = useState('');
  const [convertActualRate, setConvertActualRate] = useState('');
  const [convertDate, setConvertDate] = useState('');
  const fastConversion = useFinancialCommand<Omit<ConversionInput, 'operationId'>>(
    '/exchange/conversions',
    'POST',
    () => {
      setConvertOpen(false);
      setConvertEgpSpent('');
      void wallets.refetch();
      void report.refetch();
    },
  );

  const openFastConvert = () => {
    if (!fastConversion.locked) {
      setConvertEgpSpent(egpBalance && Number(egpBalance) > 0 ? egpBalance : '');
      setConvertActualRate(egpPerUsd ?? '');
      const now = new Date();
      setConvertDate(
        new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16),
      );
      fastConversion.reset();
    }
    setConvertOpen(true);
  };

  const convertInput = {
    egpSpent: convertEgpSpent,
    egpPerUsd: convertActualRate,
    date:
      convertDate && !Number.isNaN(new Date(convertDate).getTime())
        ? new Date(convertDate).toISOString()
        : '',
  };
  const conversionValid = conversionInputSchema.safeParse({
    ...convertInput,
    operationId: 'validation',
  }).success;
  const convertDebit = conversionValid ? new Decimal(convertEgpSpent) : null;
  const convertUsdCalculated =
    convertDebit && convertActualRate && Number(convertActualRate) > 0
      ? convertDebit.div(convertActualRate).toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
      : null;
  const egpWallet = wallets.data?.wallets.find((item) => item.asset === 'EGP');
  const convertFunded =
    convertDebit && egpWallet && convertUsdCalculated
      ? convertDebit.isPositive() &&
        convertDebit.lte(egpWallet.balance) &&
        convertUsdCalculated.isPositive()
      : false;

  return (
    <section className="mx-auto max-w-7xl space-y-6" id="report">
      <PageHeader title={t('dashboard.title')} icon={LayoutDashboard}>
        <Button
          variant="secondary"
          disabled={report.isFetching || wallets.isFetching}
          onClick={() => {
            void report.refetch();
            void wallets.refetch();
          }}
          className="rounded-xl border border-slate-700 bg-slate-900/80 px-4 py-2 text-sm font-semibold text-slate-200 shadow-sm transition-all hover:border-cyan-400 hover:text-white"
        >
          <RefreshCw
            className={cn('h-4 w-4', (report.isFetching || wallets.isFetching) && 'animate-spin')}
            aria-hidden="true"
          />
          {t('common.refresh')}
        </Button>
      </PageHeader>

      {/* Period Filter Tabs with Glowing Gradient Capsule Look */}
      <div
        className="no-print flex gap-2 overflow-x-auto rounded-2xl border border-slate-800/90 bg-[#0b142c]/90 p-1.5 backdrop-blur-md shadow-sm"
        role="group"
      >
        {periods.map((item) => (
          <button
            type="button"
            key={item}
            aria-pressed={period === item}
            onClick={() => setPeriod(item)}
            className={cn(
              'h-10 shrink-0 rounded-xl px-5 text-sm font-bold transition-all duration-200 touch-manipulation',
              period === item
                ? 'bg-gradient-to-r from-violet-600 via-indigo-600 to-blue-600 text-white shadow-[0_4px_20px_rgba(99,102,241,0.4)] border border-indigo-400/40'
                : 'border border-transparent text-slate-400 hover:text-white hover:bg-slate-800/50',
            )}
          >
            {t(`dashboard.period.${item}`)}
          </button>
        ))}
      </div>

      {period === 'custom' ? (
        <div className="no-print grid grid-cols-2 gap-3 rounded-2xl border border-slate-800/80 bg-[#0c1833]/80 p-4">
          <label className="space-y-1 text-sm">
            <span className="font-semibold text-slate-300">{t('dashboard.from')}</span>
            <input
              type="date"
              className="field"
              value={customFrom}
              onChange={(event) => setCustomRange(event.target.value, customTo)}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-semibold text-slate-300">{t('dashboard.to')}</span>
            <input
              type="date"
              className="field"
              value={customTo}
              onChange={(event) => setCustomRange(customFrom, event.target.value)}
            />
          </label>
        </div>
      ) : null}

      {invalidRange ? (
        <p
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-sm font-semibold text-rose-300 shadow-[0_0_15px_rgba(244,63,94,0.15)]"
        >
          {t('commerce.dashboard.invalidRange', {
            defaultValue: 'The end date must be on or after the start date.',
          })}
        </p>
      ) : null}

      {wallets.data ? <OpeningSetup summary={wallets.data} /> : null}

      <div className="space-y-6">
        {/* Row 1: Primary Metrics Cards with 3D Transparent Vector SVGs */}
        {report.isLoading ? (
          <ListSkeleton rows={4} />
        ) : report.isError ? (
          <p
            role="alert"
            className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-sm font-semibold text-rose-300"
          >
            {errorText(report.error)}
          </p>
        ) : data && !invalidRange ? (
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            <DashboardMetricCard
              english={fixedEn('dashboard.netProfitLoss')}
              arabic={fixedAr('dashboard.netProfitLoss')}
              amount={data.netProfit.current.netUsd}
              currency="USD"
              illustration={<ProfitGrowth3D className="h-9 w-9 sm:h-16 sm:w-16" />}
              tone="emerald"
              signed
            />
            <DashboardMetricCard
              english={fixedEn('dashboard.netProfitLossToday')}
              arabic={fixedAr('dashboard.netProfitLossToday')}
              amount={data.netProfit.today.netUsd}
              currency="USD"
              illustration={<DailyProfit3D className="h-9 w-9 sm:h-16 sm:w-16" />}
              tone="rose"
              signed
            />
            <Link to="/capital" className="transition-transform hover:-translate-y-1">
              <DashboardMetricCard
                english="TOTAL CAPITAL"
                arabic="رأس المال الكلي"
                amount={capital.data?.totalCapitalUsd}
                currency="USD"
                illustration={<TotalCapital3D className="h-9 w-9 sm:h-16 sm:w-16" />}
                tone="sky"
                note="سجل التغيرات اليومية للأرباح"
              />
            </Link>
            <Link to="/investments" className="transition-transform hover:-translate-y-1">
              <DashboardMetricCard
                english="SAVINGS VAULT"
                arabic="صندوق الادخار"
                amount={investments.data?.totals.balance}
                currency="EGP"
                illustration={<HeroWallet3D className="h-9 w-9 sm:h-16 sm:w-16" />}
                tone="amber"
                note="المبلغ المقتطع للطوارئ والتطوير"
              />
            </Link>
          </div>
        ) : null}

        {/* Row 2: Multi-Currency Wallets with 3D Transparent Vector SVGs */}
        {wallets.isLoading ? (
          <ListSkeleton rows={3} />
        ) : wallets.isError ? (
          <p role="alert" className="text-destructive">
            {errorText(wallets.error)}
          </p>
        ) : wallets.data ? (
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            {[
              {
                asset: 'HUAWEI' as const,
                english: 'HUAWEI POINTS',
                arabic: 'نقاط هواوي',
                unit: 'Pts',
                illustration: <HuaweiLogo3D className="h-10 w-10 sm:h-18 sm:w-18" />,
                tone: 'orange' as const,
                href: '/wallets/huawei',
              },
              {
                asset: 'CNY' as const,
                english: 'CHINESE YUAN BALANCE',
                arabic: 'اليوان الصيني ¥',
                unit: '¥',
                illustration: <YuanExchange3D className="h-10 w-10 sm:h-18 sm:w-18" />,
                tone: 'sky' as const,
                href: '/wallets/yuan',
              },
              {
                asset: 'EGP' as const,
                english: 'ُEGP BALANCE',
                arabic: 'الرصيد المصري',
                unit: 'EGP',
                illustration: <EgpPound3D className="h-10 w-10 sm:h-18 sm:w-18" />,
                tone: 'purple' as const,
                href: '/exchange',
              },
              {
                asset: 'USD' as const,
                english: 'USD BALANCE',
                arabic: 'محفظة الدولار',
                unit: 'USD',
                illustration: (
                  <CircleDollarSign className="h-10 w-10 sm:h-18 sm:w-18 text-emerald-400" />
                ),
                tone: 'green' as const,
                href: null,
              },
            ].map((item) => {
              const wallet = wallets.data?.wallets.find((entry) => entry.asset === item.asset);
              const card = (
                <BalanceCard
                  english={item.english}
                  arabic={item.arabic}
                  amount={wallet?.balance}
                  unit={item.unit}
                  illustration={item.illustration}
                  tone={item.tone}
                />
              );
              return item.href ? (
                <Link
                  key={item.asset}
                  to={item.href}
                  className="transition-transform hover:-translate-y-1"
                >
                  {card}
                </Link>
              ) : (
                <div key={item.asset} aria-disabled="true" className="cursor-default">
                  {card}
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Row 3: Bot Integration Quick Cards with 3D Transparent Vector SVGs */}
        <div className="grid gap-3 grid-cols-2">
          <Link to="/bot" className="transition-transform hover:-translate-y-1">
            <DashboardMetricCard
              english="BOT DEPOSITS (UNSPENT)"
              arabic="إيداعات البوت (المتبقية)"
              amount={botStatus.data?.unspentDepositsUsd}
              currency="USD"
              illustration={<BotCyber3D className="h-10 w-10 sm:h-18 sm:w-18" />}
              tone="sky"
              note={
                botStatus.data?.unspentDepositsEgp
                  ? `+ ${botStatus.data.unspentDepositsEgp} EGP`
                  : undefined
              }
            />
          </Link>

          <Link to="/bot" className="transition-transform hover:-translate-y-1">
            <DashboardMetricCard
              english="GEARUP BOT PROFIT"
              arabic="أرباح أكواد جير أب"
              amount={botStatus.data?.gearupCodesProfitUsd}
              currency="USD"
              illustration={<GearUpLogo3D className="h-10 w-10 sm:h-18 sm:w-18" />}
              tone={Number(botStatus.data?.gearupCodesProfitUsd ?? '0') < 0 ? 'rose' : 'emerald'}
              note="المبيعات - تكلفة الأكواد"
            />
          </Link>
        </div>

        {/* Row 4: Debts & Receivables, Inventory, Currency Converter */}
        {data && !invalidRange ? (
          <>
            <section className="rounded-3xl border border-slate-800/90 bg-gradient-to-br from-[#0c1833]/95 via-[#0a1329]/90 to-[#070e20]/95 p-6 backdrop-blur-md shadow-[0_8px_30px_rgba(0,0,0,0.5)]">
              <div className="mb-5 flex items-center justify-between gap-3 border-b border-slate-800/70 pb-4">
                <h2 className="flex items-center gap-2.5 text-sm font-black text-white">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-500/15 text-cyan-300">
                    <CircleDollarSign className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className="uppercase tracking-wider">DEBTS &amp; RECEIVABLES</span>
                </h2>
                <span className="flex items-center gap-2 text-sm font-extrabold text-slate-300">
                  <Landmark className="h-5 w-5 text-cyan-400" aria-hidden="true" />
                  الديون والمديونين
                </span>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <article className="rounded-2xl border border-rose-500/30 bg-rose-950/20 p-5 shadow-inner">
                  <h3 className="flex items-center gap-2 font-black text-rose-200 text-base">
                    <AlertTriangle className="h-5 w-5 text-rose-400" aria-hidden="true" />
                    الديون المستحقة للموردين
                  </h3>
                  <div className="mt-4 space-y-2.5">
                    {(['USD', 'CNY', 'EGP'] as const).map((currency) => (
                      <p
                        key={currency}
                        className="flex items-center justify-between rounded-xl border border-slate-800/80 bg-[#081226]/80 p-3 text-sm text-slate-300"
                      >
                        <span className="font-semibold">{currencyLabel(currency, t)}</span>
                        <span dir="ltr" className="font-extrabold text-rose-300 text-base">
                          {walletAmount(data.debts.byCurrency[currency].borrowed, i18n.language)}
                        </span>
                      </p>
                    ))}
                  </div>
                </article>
                <article className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-5 shadow-inner">
                  <h3 className="flex items-center gap-2 font-black text-emerald-200 text-base">
                    <Users className="h-5 w-5 text-emerald-400" aria-hidden="true" />
                    المبالغ التي لك عند العملاء
                  </h3>
                  <div className="mt-4 space-y-2.5">
                    {(['USD', 'CNY', 'EGP'] as const).map((currency) => (
                      <p
                        key={currency}
                        className="flex items-center justify-between rounded-xl border border-slate-800/80 bg-[#081226]/80 p-3 text-sm text-slate-300"
                      >
                        <span className="font-semibold">{currencyLabel(currency, t)}</span>
                        <span dir="ltr" className="font-extrabold text-[#00e676] text-base">
                          {walletAmount(data.debts.byCurrency[currency].lent, i18n.language)}
                        </span>
                      </p>
                    ))}
                  </div>
                </article>
              </div>
            </section>

            <div className="grid gap-4 lg:grid-cols-2">
              <article className="relative flex flex-col justify-between overflow-hidden rounded-3xl border border-purple-500/35 bg-gradient-to-br from-[#0c1833]/95 via-[#0a1329]/90 to-[#070e20]/95 p-6 backdrop-blur-md shadow-[0_8px_30px_rgba(0,0,0,0.5)] transition-all duration-300 hover:border-purple-400/60">
                <div className="flex items-start justify-between gap-3">
                  <h2 className="flex items-center gap-2 text-sm font-black text-purple-200">
                    <span className="uppercase tracking-wider">INVENTORY VALUE</span>
                    <span className="ms-2 text-xs font-semibold text-slate-400">
                      رصيد المخزون الحالي
                    </span>
                  </h2>
                  <InventoryCrate3D className="h-20 w-20 sm:h-24 sm:w-24" />
                </div>
                <div className="mt-6">
                  <p
                    className="text-3xl sm:text-4xl font-black text-white tracking-tight tabular-nums drop-shadow-[0_0_12px_rgba(255,255,255,0.2)]"
                    dir="ltr"
                  >
                    {walletAmount(data.inventory.value, 'en')}{' '}
                    <span className="text-sm font-bold text-purple-300">USD</span>
                  </p>
                  <p className="mt-2 text-xs font-bold text-purple-300/80">
                    {t('commerce.dashboard.stockCount', {
                      defaultValue: '{{count}} available cards',
                      count: data.inventory.count,
                    })}
                  </p>
                </div>
              </article>

              <article className="relative flex flex-col justify-between overflow-hidden rounded-3xl border border-cyan-500/35 bg-gradient-to-br from-[#0c1833]/95 via-[#0a1329]/90 to-[#070e20]/95 p-6 backdrop-blur-md shadow-[0_8px_30px_rgba(0,0,0,0.5)] transition-all duration-300 hover:border-cyan-400/60">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h2 className="text-sm font-black text-cyan-200 uppercase tracking-wider">
                      EGP TO USD/USDT
                    </h2>
                    <span className="text-xs font-bold text-slate-400">حاسبة تحويل العملات</span>
                  </div>
                  <ConverterOrbit3D className="h-20 w-20 sm:h-24 sm:w-24" />
                </div>
                <div className="mt-6 grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
                  <div className="rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3.5">
                    <p className="text-xs font-semibold text-slate-400">EGP</p>
                    <p className="mt-1 text-xl font-black text-white tabular-nums" dir="ltr">
                      {walletAmount(egpBalance, 'en')}{' '}
                      <span className="text-xs text-indigo-300 font-bold">EGP</span>
                    </p>
                  </div>
                  <ArrowRightLeft className="mx-auto h-5 w-5 text-cyan-400" aria-hidden="true" />
                  <div className="rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3.5">
                    <p className="text-xs font-semibold text-slate-400">USD</p>
                    <p className="mt-1 text-xl font-black text-[#00e676] tabular-nums" dir="ltr">
                      {walletAmount(usdEstimate, 'en')}{' '}
                      <span className="text-xs text-emerald-400 font-bold">USD</span>
                    </p>
                  </div>
                </div>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/60 pt-3 text-xs text-slate-400">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">ℹ️ 1 USD ≈ {egpPerUsd ?? '—'} EGP</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-cyan-300 hover:bg-slate-800"
                      onClick={() => void wallets.refetch()}
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                  <Button
                    onClick={openFastConvert}
                    className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-[0_0_15px_rgba(0,210,255,0.3)] transition-all hover:brightness-110 active:scale-95"
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" />
                    {i18n.language === 'ar' ? 'تحويل سريع للجنيه' : 'Quick EGP Convert'}
                  </Button>
                </div>
              </article>
            </div>
          </>
        ) : null}
      </div>

      <Modal
        open={convertOpen}
        onOpenChange={(open) => !fastConversion.isPending && !open && setConvertOpen(false)}
        title={t('commerce.exchange.convert', { defaultValue: 'Record conversion' })}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (conversionValid && (convertFunded || fastConversion.locked))
              fastConversion.mutate(convertInput);
          }}
        >
          <label className="block space-y-1 text-sm">
            <span>{t('commerce.exchange.egpSpent', { defaultValue: 'EGP spent' })}</span>
            <input
              required
              className="field"
              inputMode="decimal"
              disabled={fastConversion.locked}
              value={convertEgpSpent}
              onChange={(event) => setConvertEgpSpent(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t('commerce.exchange.actualRate', { defaultValue: 'Actual EGP per USD' })}</span>
            <input
              required
              className="field"
              inputMode="decimal"
              disabled={fastConversion.locked}
              value={convertActualRate}
              onChange={(event) => setConvertActualRate(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t('commerce.date', { defaultValue: 'Date' })}</span>
            <input
              required
              className="field"
              type="datetime-local"
              disabled={fastConversion.locked}
              value={convertDate}
              onChange={(event) => setConvertDate(event.target.value)}
            />
          </label>
          <div className="rounded-xl border border-slate-800 bg-[#081226] p-3 text-sm">
            <span className="text-slate-400">
              {t('commerce.exchange.usdReceived', { defaultValue: 'USD received' })}:
            </span>{' '}
            <strong className="text-emerald-400 font-bold">
              {convertUsdCalculated ? `${convertUsdCalculated.toString()} USD` : '—'}
            </strong>
          </div>
          {fastConversion.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {errorText(fastConversion.error)}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={
                !conversionValid ||
                (!convertFunded && !fastConversion.locked) ||
                fastConversion.isPending
              }
            >
              {fastConversion.locked ? t('common.retry') : t('common.save')}
            </Button>
            <Button
              variant="secondary"
              disabled={fastConversion.isPending}
              onClick={() => setConvertOpen(false)}
            >
              {t('common.close')}
            </Button>
          </div>
        </form>
      </Modal>
    </section>
  );
}

function periodBounds(
  period: Period,
  customFrom: string,
  customTo: string,
): { from: string; to: string } {
  const now = new Date();
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  const to = end.toISOString();
  if (period === 'custom' && customFrom && customTo) {
    const start = new Date(`${customFrom}T00:00:00`);
    const finish = new Date(`${customTo}T23:59:59.999`);
    if (!Number.isNaN(start.getTime()) && !Number.isNaN(finish.getTime()))
      return { from: start.toISOString(), to: finish.toISOString() };
  }
  const start = new Date(now);
  if (period === 'week') start.setDate(start.getDate() - 6);
  else if (period === 'year') start.setMonth(0, 1);
  else if (period !== 'today') start.setDate(1);
  start.setHours(0, 0, 0, 0);
  return { from: start.toISOString(), to };
}
