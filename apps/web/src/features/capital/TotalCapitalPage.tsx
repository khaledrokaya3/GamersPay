import { useQuery } from '@tanstack/react-query';
import {
  Bot,
  Boxes,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Coins,
  CreditCard,
  HandCoins,
  Package,
  Receipt,
  TrendingUp,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Decimal } from '../../contract/money';
import { api } from '../../shared/api/client';
import { formatAmount, localCalendarDate } from '../../shared/lib/format';
import { CurrencyIcon } from '../../shared/ui/currency-icon';
import { Button } from '../../shared/ui/button';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';
import { orderDayBounds, shiftOrderDay } from '../orders/order-flow';
import { capitalDisplayAmount, type CapitalDisplayCurrency } from './capital-display';
import {
  HuaweiLogo3D,
  YuanExchange3D,
  EgpPound3D,
  InventoryCrate3D,
  HeroWallet3D,
  BotCyber3D,
  GearUpLogo3D,
  TotalCapital3D,
  DebtHand3D,
} from '../../shared/ui/illustrations';

type CapitalSummary = {
  totalCapitalUsd: string;
  stock: {
    count: number;
    valueUsd: string;
  };
  wallets: {
    huawei: { balance: string; usdPerUnit: string | null; valueUsd: string };
    cny: { balance: string; usdPerUnit: string | null; valueUsd: string };
    egp: { balance: string; egpPerUsd: string; valueUsd: string };
  };
  investments: {
    principalEgp: string;
    balanceEgp: string;
    valueUsd: string;
  };
  bot: {
    unspentDepositsUsd: string;
    unspentDepositsEgp: string;
    unspentDepositsTotalUsd: string;
    gearupCodesProfitUsd: string;
    purchasesTotalUsd?: string;
  };
  usdCash: {
    balanceUsd: string;
    balanceEgp?: string;
    valueUsd?: string;
  };
  personalUsdCash?: {
    balanceUsd: string;
    balanceEgp?: string;
    valueUsd?: string;
  };
  debts: {
    lentUsd: string;
    borrowedUsd: string;
    netUsd: string;
  };
  rates: {
    huaweiUsdPerUnit: string | null;
    cnyUsdPerUnit: string | null;
    egpPerUsd: string;
  };
};

type CapitalDayLedger = {
  from: string;
  to: string;
  netChangeUsd: string;
  positiveProfitUsd: string;
  negativeExpenseUsd: string;
  entries: {
    id: string;
    time: string;
    kind:
      | 'order_profit'
      | 'bot_profit'
      | 'expense'
      | 'income'
      | 'stock_purchase'
      | 'debt_movement'
      | 'other';
    stream: string;
    titleEn: string;
    titleAr: string;
    amountUsd: string;
    count?: number;
    isPositive: boolean;
    link?: string;
    reference?: string;
    items?: {
      id: string;
      title: string;
      amountUsd: string;
      isPositive: boolean;
      reference?: string;
    }[];
  }[];
};

export function TotalCapitalPage() {
  const { t, i18n } = useTranslation();
  const [day, setDay] = useState(localCalendarDate);
  const [displayCurrency, setDisplayCurrency] = useState<CapitalDisplayCurrency>('USD');
  const today = localCalendarDate();

  const capital = useQuery({
    queryKey: ['reports', 'capital'],
    queryFn: () => api<CapitalSummary>('/reports/capital'),
    refetchInterval: 60_000,
  });

  const bounds = orderDayBounds(day);
  const ledger = useQuery({
    queryKey: ['reports', 'capital', 'day', day],
    queryFn: () => {
      const params = new URLSearchParams({
        from: bounds.from,
        to: bounds.to,
      });
      return api<CapitalDayLedger>(`/reports/capital/day?${params}`);
    },
  });

  const dayTitle = new Intl.DateTimeFormat(i18n.language, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${day}T12:00:00`));

  const isArabic = i18n.language.startsWith('ar');
  const egpPerUsd = capital.data?.rates.egpPerUsd ?? '0';
  const canDisplayEgp = new Decimal(egpPerUsd || '0').gt(0);
  const activeCurrency = displayCurrency === 'EGP' && canDisplayEgp ? 'EGP' : 'USD';
  const displayAmount = (valueUsd: string) =>
    formatAmount(capitalDisplayAmount(valueUsd, activeCurrency, egpPerUsd), i18n.language);

  return (
    <section className="space-y-6">
      <PageHeader
        title={t('capital.title', { defaultValue: 'Total Capital & Profit Ledger' })}
        icon={Coins}
      >
        <div
          className="flex rounded-xl border border-slate-700/70 bg-[#0b1221] p-1"
          role="group"
          aria-label={t('capital.displayCurrency')}
        >
          {(['USD', 'EGP'] as const).map((currency) => (
            <Button
              key={currency}
              variant={activeCurrency === currency ? 'primary' : 'ghost'}
              className="min-h-9 px-3"
              aria-pressed={activeCurrency === currency}
              disabled={currency === 'EGP' && (!capital.data || !canDisplayEgp)}
              onClick={() => setDisplayCurrency(currency)}
            >
              {currency}
            </Button>
          ))}
        </div>
      </PageHeader>

      {capital.isLoading ? (
        <ListSkeleton rows={3} />
      ) : capital.isError ? (
        <EmptyState
          title={t('errors.generic')}
          body={t('errors.loadFailed', { defaultValue: 'Failed to load capital summary.' })}
        />
      ) : capital.data ? (
        <div className="space-y-4">
          {/* Main Giant Total Capital Card */}
          <div className="relative overflow-hidden rounded-3xl border border-purple-500/40 bg-gradient-to-br from-[#13112c] via-[#0d1527] to-[#090d16] p-6 text-center shadow-[0_0_35px_-5px_rgba(168,85,247,0.35)]">
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-purple-500/10 via-transparent to-transparent pointer-events-none" />
            <p className="text-sm font-black uppercase tracking-widest text-purple-300/80">
              {t('capital.netWorth', { defaultValue: 'TOTAL CAPITAL' })}
            </p>
            <h1 className="mt-2 text-4xl font-black tracking-tight text-white sm:text-6xl tabular-nums">
              {displayAmount(capital.data.totalCapitalUsd)}{' '}
              <span className="text-xl sm:text-3xl text-purple-400 font-extrabold">
                {activeCurrency}
              </span>
            </h1>
            <p className="mt-2 text-xs text-slate-400">
              {t('capital.allAssetsIncluded', {
                defaultValue:
                  'Includes Stock + Physical Wallets (USD, EGP, CNY, Huawei) + Investments + Net Debts',
              })}
            </p>

            {/* Direct Formula Reconciliation Strip */}
            <div className="mt-4 pt-3 border-t border-purple-500/20 flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5 text-[11px] sm:text-xs font-mono text-slate-300">
              <span className="flex items-center gap-1 bg-purple-950/40 border border-purple-800/40 rounded-md px-2 py-0.5">
                <span className="text-amber-400">
                  {t('stock.title', { defaultValue: 'Stock' })}:
                </span>
                <span className="text-white font-bold tabular-nums">
                  +{displayAmount(capital.data.stock.valueUsd)}
                </span>
              </span>
              <span>+</span>
              <span className="flex items-center gap-1 bg-purple-950/40 border border-purple-800/40 rounded-md px-2 py-0.5">
                <span className="text-rose-400">
                  {t('commerce.points', { defaultValue: 'Huawei' })}:
                </span>
                <span className="text-white font-bold tabular-nums">
                  +{displayAmount(capital.data.wallets.huawei.valueUsd)}
                </span>
              </span>
              <span>+</span>
              <span className="flex items-center gap-1 bg-purple-950/40 border border-purple-800/40 rounded-md px-2 py-0.5">
                <span className="text-sky-400">
                  {t('commerce.yuan', { defaultValue: 'Yuan' })}:
                </span>
                <span className="text-white font-bold tabular-nums">
                  +{displayAmount(capital.data.wallets.cny.valueUsd)}
                </span>
              </span>
              <span>+</span>
              <span className="flex items-center gap-1 bg-purple-950/40 border border-purple-800/40 rounded-md px-2 py-0.5">
                <span className="text-purple-400">
                  {t('capital.totalEgp', { defaultValue: 'EGP' })}:
                </span>
                <span className="text-white font-bold tabular-nums">
                  +{displayAmount(capital.data.wallets.egp.valueUsd)}
                </span>
              </span>
              <span>+</span>
              <span className="flex items-center gap-1 bg-purple-950/40 border border-purple-800/40 rounded-md px-2 py-0.5">
                <span className="text-emerald-400">
                  {t('capital.investments', { defaultValue: 'Investments' })}:
                </span>
                <span className="text-white font-bold tabular-nums">
                  +{displayAmount(capital.data.investments.valueUsd)}
                </span>
              </span>
              <span>+</span>
              <span className="flex items-center gap-1 bg-purple-950/40 border border-purple-800/40 rounded-md px-2 py-0.5">
                <span className="text-sky-300">
                  {t('capital.usdCashBalance', { defaultValue: 'USD Cash' })}:
                </span>
                <span className="text-white font-bold tabular-nums">
                  {new Decimal(
                    capital.data.usdCash.valueUsd ?? capital.data.usdCash.balanceUsd,
                  ).gte(0)
                    ? '+'
                    : ''}
                  {displayAmount(capital.data.usdCash.valueUsd ?? capital.data.usdCash.balanceUsd)}
                </span>
              </span>
              <span>+</span>
              <span className="flex items-center gap-1 bg-purple-950/40 border border-purple-800/40 rounded-md px-2 py-0.5">
                <span className="text-rose-300">
                  {t('capital.netDebts', { defaultValue: 'Debts' })}:
                </span>
                <span className="text-white font-bold tabular-nums">
                  {new Decimal(capital.data.debts.netUsd).gte(0) ? '+' : ''}
                  {displayAmount(capital.data.debts.netUsd)}
                </span>
              </span>
              <span className="font-bold text-purple-300">=</span>
              <span className="font-extrabold text-emerald-400 text-sm tabular-nums underline decoration-emerald-500/50 underline-offset-4">
                {displayAmount(capital.data.totalCapitalUsd)} {activeCurrency}
              </span>
            </div>
          </div>

          {/* Sub-cards Row with 3D Transparent Vector SVGs */}
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            {/* 1. Huawei Points */}
            <Link
              to="/wallets/huawei"
              className="stat-card stat-card-rose flex flex-col justify-between hover:opacity-95 transition-all"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-rose-300/90">
                    {t('commerce.points', { defaultValue: 'Huawei points' })}
                  </p>
                  <p className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black tabular-nums text-white">
                    {formatAmount(capital.data.wallets.huawei.balance, i18n.language)}{' '}
                    <span className="text-xs text-rose-400 font-bold">{t('commerce.points')}</span>
                  </p>
                  <p className="mt-1 text-xs sm:text-sm font-bold text-rose-300 tabular-nums">
                    ~ {displayAmount(capital.data.wallets.huawei.valueUsd)} {activeCurrency}
                  </p>
                </div>
                <HuaweiLogo3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </Link>

            {/* 2. Chinese Yuan */}
            <Link
              to="/wallets/yuan"
              className="stat-card stat-card-sky flex flex-col justify-between hover:opacity-95 transition-all"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-sky-300/90">
                    {t('commerce.yuan', { defaultValue: 'Chinese yuan' })}
                  </p>
                  <p className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black tabular-nums text-white">
                    {formatAmount(capital.data.wallets.cny.balance, i18n.language)}{' '}
                    <span className="text-xs text-sky-400 font-bold">¥</span>
                  </p>
                  <p className="mt-1 text-xs sm:text-sm font-bold text-sky-300 tabular-nums">
                    ~ {displayAmount(capital.data.wallets.cny.valueUsd)} {activeCurrency}
                  </p>
                </div>
                <YuanExchange3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </Link>

            {/* 3. Total EGP */}
            <Link
              to="/exchange"
              className="stat-card stat-card-purple flex flex-col justify-between hover:opacity-95 transition-all"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-purple-300/90">
                    {t('capital.totalEgp', { defaultValue: 'Total EGP cash' })}
                  </p>
                  <p className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black tabular-nums text-white">
                    {formatAmount(capital.data.wallets.egp.balance, i18n.language)}{' '}
                    <span className="text-xs text-purple-400 font-bold">EGP</span>
                  </p>
                  <p className="mt-1 text-xs sm:text-sm font-bold text-purple-300 tabular-nums">
                    ~ {displayAmount(capital.data.wallets.egp.valueUsd)} {activeCurrency}
                  </p>
                </div>
                <EgpPound3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </Link>

            {/* 4. Total Stock Value */}
            <Link
              to="/stock"
              className="stat-card stat-card-amber flex flex-col justify-between hover:opacity-95 transition-all"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-amber-300/90">
                    {t('capital.totalStockValue', { defaultValue: 'Total stock value' })}
                  </p>
                  <p className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black tabular-nums text-white">
                    {capital.data.stock.count}{' '}
                    <span className="text-xs text-amber-400 font-bold">
                      {t('stock.codes', { defaultValue: 'Codes' })}
                    </span>
                  </p>
                  <p className="mt-1 text-xs sm:text-sm font-bold text-amber-300 tabular-nums">
                    ~ {displayAmount(capital.data.stock.valueUsd)} {activeCurrency}
                  </p>
                </div>
                <InventoryCrate3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </Link>
          </div>

          {/* Secondary Capital Buckets with Cyber Glass & Vector Illustrations */}
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6">
            {/* Investments */}
            <Link
              to="/investments"
              className="group rounded-2xl border border-slate-800/90 bg-gradient-to-br from-[#0c1833]/90 via-[#0a1329]/80 to-[#070e20]/90 p-3.5 sm:p-4 hover:border-emerald-500/50 hover:shadow-[0_0_20px_rgba(0,230,118,0.15)] transition-all block"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-slate-300 group-hover:text-emerald-300 transition-colors">
                  {t('capital.investments', { defaultValue: 'Investments' })}
                </p>
                <HeroWallet3D className="h-8 w-8 sm:h-10 sm:w-10" />
              </div>
              <p className="mt-2 text-sm sm:text-base font-black text-white tabular-nums">
                {formatAmount(capital.data.investments.balanceEgp, i18n.language)} EGP
              </p>
              <div className="mt-0.5 flex flex-wrap items-center justify-between gap-1 text-xs text-slate-400 tabular-nums">
                <span>
                  ~ {displayAmount(capital.data.investments.valueUsd)} {activeCurrency}
                </span>
                {new Decimal(capital.data.investments.principalEgp ?? '0').gt(0) &&
                capital.data.investments.principalEgp !== capital.data.investments.balanceEgp ? (
                  <span className="text-[10px] text-emerald-400 font-medium">
                    ({formatAmount(capital.data.investments.principalEgp, i18n.language)} EGP{' '}
                    {t('capital.activePrincipal', { defaultValue: 'principal' })})
                  </span>
                ) : null}
              </div>
            </Link>

            {/* Bot Deposits */}
            <Link
              to="/bot"
              className="group rounded-2xl border border-slate-800/90 bg-gradient-to-br from-[#0c1833]/90 via-[#0a1329]/80 to-[#070e20]/90 p-3.5 sm:p-4 hover:border-cyan-500/50 hover:shadow-[0_0_20px_rgba(0,210,255,0.15)] transition-all block"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="inline-block text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-cyan-950/80 border border-cyan-800/60 text-cyan-400 mb-1">
                    {t('capital.analyticsOnly', { defaultValue: 'Analytics Only' })}
                  </span>
                  <p className="text-xs font-bold text-slate-300 group-hover:text-cyan-300 transition-colors">
                    {t('capital.botDeposits', { defaultValue: 'Bot unspent deposits' })}
                  </p>
                </div>
                <BotCyber3D className="h-8 w-8 sm:h-10 sm:w-10 shrink-0" />
              </div>
              <p className="mt-2 text-sm sm:text-base font-black text-cyan-300 tabular-nums">
                ~ {displayAmount(capital.data.bot.unspentDepositsTotalUsd)} {activeCurrency}
              </p>
              <div className="mt-0.5 space-y-0.5 text-xs text-slate-400 tabular-nums">
                <p>
                  {formatAmount(capital.data.bot.unspentDepositsUsd, i18n.language)} USD +{' '}
                  {formatAmount(capital.data.bot.unspentDepositsEgp, i18n.language)} EGP
                </p>
                {activeCurrency === 'USD' &&
                new Decimal(capital.data.bot.unspentDepositsEgp ?? '0').gt(0) &&
                new Decimal(capital.data.rates.egpPerUsd ?? '1').gt(0) ? (
                  <p className="text-[10px] text-cyan-400/90 font-medium">
                    (~{' '}
                    {formatAmount(
                      new Decimal(capital.data.bot.unspentDepositsEgp)
                        .div(capital.data.rates.egpPerUsd)
                        .toFixed(4),
                      i18n.language,
                    )}{' '}
                    USD @ {formatAmount(capital.data.rates.egpPerUsd, i18n.language)})
                  </p>
                ) : null}
              </div>
            </Link>

            {/* GearUp Bot Codes Profit (Option B) */}
            <Link
              to="/bot"
              className="group rounded-2xl border border-slate-800/90 bg-gradient-to-br from-[#0c1833]/90 via-[#0a1329]/80 to-[#070e20]/90 p-3.5 sm:p-4 hover:border-emerald-500/50 hover:shadow-[0_0_20px_rgba(0,230,118,0.15)] transition-all block"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="inline-block text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-emerald-950/80 border border-emerald-800/60 text-emerald-400 mb-1">
                    {t('capital.analyticsOnly', { defaultValue: 'Analytics Only' })}
                  </span>
                  <p className="text-xs font-bold text-slate-300 group-hover:text-emerald-300 transition-colors">
                    {t('bot.gearupProfitCard', { defaultValue: 'GearUp Bot Codes Profit' })}
                  </p>
                </div>
                <GearUpLogo3D className="h-8 w-8 sm:h-10 sm:w-10 shrink-0" />
              </div>
              <p
                className={`mt-2 text-sm sm:text-base font-black tabular-nums ${new Decimal(capital.data.bot.gearupCodesProfitUsd ?? '0').lt(0) ? 'text-rose-400' : 'text-[#00e676]'}`}
              >
                {new Decimal(capital.data.bot.gearupCodesProfitUsd ?? '0').gte(0) ? '+' : ''}
                {displayAmount(capital.data.bot.gearupCodesProfitUsd ?? '0')} {activeCurrency}
              </p>
              <p className="mt-0.5 text-xs text-slate-400 leading-tight">
                {t('bot.gearupFormula', { defaultValue: 'GearUp Sales - Codes Stock Expense' })}
              </p>
            </Link>

            {/* USD Cash in Hand (Work) */}
            <Link
              to="/finance"
              className="group rounded-2xl border border-slate-800/90 bg-gradient-to-br from-[#0c1833]/90 via-[#0a1329]/80 to-[#070e20]/90 p-3.5 sm:p-4 hover:border-sky-500/50 hover:shadow-[0_0_20px_rgba(14,165,233,0.15)] transition-all block"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-slate-300 group-hover:text-sky-300 transition-colors">
                  {t('capital.workUsdCash', { defaultValue: 'Work USD Cash' })}
                </p>
                <TotalCapital3D className="h-8 w-8 sm:h-10 sm:w-10" />
              </div>
              <p
                className={`mt-2 text-sm sm:text-base font-black tabular-nums ${new Decimal(capital.data.usdCash.valueUsd ?? capital.data.usdCash.balanceUsd).lt(0) ? 'text-rose-400' : 'text-white'}`}
              >
                {new Decimal(capital.data.usdCash.valueUsd ?? capital.data.usdCash.balanceUsd).lt(0)
                  ? '-'
                  : ''}
                {displayAmount(
                  new Decimal(capital.data.usdCash.valueUsd ?? capital.data.usdCash.balanceUsd)
                    .abs()
                    .toFixed(4),
                )}{' '}
                {activeCurrency}
              </p>
              <div className="text-xs text-slate-400 tabular-nums">
                <p>{t('capital.workUsdCashSub', { defaultValue: 'Work transactions cash' })}</p>
              </div>
            </Link>

            {/* Personal USD Cash */}
            <Link
              to="/finance"
              className="group rounded-2xl border border-purple-900/60 bg-gradient-to-br from-[#1a0f33]/90 via-[#140a2b]/80 to-[#0d061c]/90 p-3.5 sm:p-4 hover:border-purple-500/50 hover:shadow-[0_0_20px_rgba(168,85,247,0.2)] transition-all block"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-slate-300 group-hover:text-purple-300 transition-colors">
                  {t('capital.personalUsdCash', { defaultValue: 'Personal USD Cash' })}
                </p>
                <HeroWallet3D className="h-8 w-8 sm:h-10 sm:w-10" />
              </div>
              <p
                className={`mt-2 text-sm sm:text-base font-black tabular-nums ${new Decimal(capital.data.personalUsdCash?.valueUsd ?? capital.data.personalUsdCash?.balanceUsd ?? '0').lt(0) ? 'text-rose-400' : 'text-[#00e676]'}`}
              >
                {new Decimal(
                  capital.data.personalUsdCash?.valueUsd ??
                    capital.data.personalUsdCash?.balanceUsd ??
                    '0',
                ).gte(0)
                  ? '+'
                  : ''}
                {displayAmount(
                  new Decimal(
                    capital.data.personalUsdCash?.valueUsd ??
                      capital.data.personalUsdCash?.balanceUsd ??
                      '0',
                  ).toFixed(4),
                )}{' '}
                {activeCurrency}
              </p>
              <div className="text-xs text-purple-300/80 tabular-nums">
                {new Decimal(capital.data.personalUsdCash?.balanceEgp ?? '0').abs().gt(0) ? (
                  <p className="text-[11px] text-purple-400 font-medium">
                    {formatAmount(capital.data.personalUsdCash?.balanceUsd ?? '0', i18n.language)}{' '}
                    USD +{' '}
                    {formatAmount(capital.data.personalUsdCash?.balanceEgp ?? '0', i18n.language)}{' '}
                    EGP
                  </p>
                ) : (
                  <p>
                    {t('capital.personalUsdCashSub', { defaultValue: 'Personal profit / loss' })}
                  </p>
                )}
              </div>
            </Link>

            {/* Net Debts */}
            <Link
              to="/finance"
              className="group rounded-2xl border border-slate-800/90 bg-gradient-to-br from-[#0c1833]/90 via-[#0a1329]/80 to-[#070e20]/90 p-3.5 sm:p-4 hover:border-rose-500/50 hover:shadow-[0_0_20px_rgba(244,63,94,0.15)] transition-all block"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-slate-300 group-hover:text-rose-300 transition-colors">
                  {t('capital.netDebts', { defaultValue: 'Net debts' })}
                </p>
                <DebtHand3D className="h-8 w-8 sm:h-10 sm:w-10" />
              </div>
              <p className="mt-2 text-sm sm:text-base font-black text-white tabular-nums">
                {displayAmount(capital.data.debts.netUsd)} {activeCurrency}
              </p>
              <p className="text-xs text-slate-400 tabular-nums">
                +{displayAmount(capital.data.debts.lentUsd)} / -
                {displayAmount(capital.data.debts.borrowedUsd)} {activeCurrency}
              </p>
            </Link>
          </div>
        </div>
      ) : null}

      <hr className="border-slate-800 my-6" />

      {/* Date Navigation Bar (Matching Mockup) */}
      <div className="rounded-2xl border border-purple-500/30 bg-[#10172a] p-4 shadow-[0_0_18px_rgba(147,51,234,0.12)]">
        <p className="flex items-center justify-center gap-2 text-xs font-bold uppercase tracking-wider text-purple-300">
          <CalendarDays className="h-4 w-4" aria-hidden="true" />
          {t('capital.dailyLedgerTitle', { defaultValue: 'Daily Profit & Capital Change' })}
        </p>
        <h2 className="mt-1 text-center text-xl font-black text-white sm:text-2xl">{dayTitle}</h2>

        <div className="mt-4 grid gap-2 sm:grid-cols-3">
          <Button variant="secondary" onClick={() => setDay(shiftOrderDay(day, -1))}>
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
            {t('common.prev')}
          </Button>

          <label className="flex items-center justify-center gap-2 text-sm text-slate-300">
            {t('capital.chooseDay', { defaultValue: 'Date' })}:
            <input
              className="field w-fit"
              type="date"
              value={day}
              max={today}
              onChange={(event) => {
                if (event.target.value) setDay(event.target.value);
              }}
            />
          </label>

          <Button
            variant="secondary"
            disabled={day >= today}
            onClick={() => setDay(shiftOrderDay(day, 1))}
          >
            {t('common.next')}
            <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
          </Button>
        </div>

        {/* Day Net Change Banner */}
        {ledger.data ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
            <span className="text-sm font-semibold text-slate-300">
              {t('capital.netDayChange', { defaultValue: 'Total change in capital for this day' })}:
            </span>
            <div className="flex items-center gap-3">
              <span
                className={`text-xl font-black tabular-nums ${
                  Number(ledger.data.netChangeUsd) >= 0 ? 'text-emerald-300' : 'text-rose-400'
                }`}
              >
                {Number(ledger.data.netChangeUsd) >= 0 ? '+' : ''}
                {displayAmount(ledger.data.netChangeUsd)} {activeCurrency}
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {/* Ledger Entries List */}
      <div className="space-y-3">
        {ledger.isLoading ? (
          <ListSkeleton rows={4} />
        ) : ledger.isError ? (
          <EmptyState
            title={t('errors.generic')}
            body={t('errors.loadFailed', { defaultValue: 'Failed to load day entries.' })}
          />
        ) : ledger.data?.entries.length === 0 ? (
          <EmptyState
            title={t('capital.noActivity', {
              defaultValue: 'No profit or expenses recorded for this day',
            })}
            body={t('capital.tryAnotherDay', {
              defaultValue: 'Choose another date using the buttons above.',
            })}
          />
        ) : (
          ledger.data?.entries.map((entry) => {
            const isPositive = entry.isPositive;
            const targetLink = entry.link
              ? entry.link.replace(/day=[^&]*/, `day=${day}`)
              : `/cards?day=${day}`;

            const renderIcon = () => {
              if (entry.stream.includes('huawei'))
                return <CurrencyIcon currency="HUAWEI" className="h-5 w-5" />;
              if (entry.stream.includes('yuan'))
                return <CurrencyIcon currency="CNY" className="h-5 w-5" />;
              if (entry.stream.includes('visa'))
                return <CreditCard className="h-5 w-5" aria-hidden="true" />;
              if (entry.stream.includes('cards'))
                return <Package className="h-5 w-5" aria-hidden="true" />;
              if (entry.stream === 'bot') return <Bot className="h-5 w-5" aria-hidden="true" />;
              if (entry.stream === 'expense')
                return <Receipt className="h-5 w-5" aria-hidden="true" />;
              if (entry.stream === 'income')
                return <TrendingUp className="h-5 w-5" aria-hidden="true" />;
              if (entry.stream === 'stock_purchase')
                return <Boxes className="h-5 w-5" aria-hidden="true" />;
              if (entry.stream === 'debt_movement')
                return <HandCoins className="h-5 w-5" aria-hidden="true" />;
              return <Coins className="h-5 w-5" aria-hidden="true" />;
            };

            const isNeutral =
              entry.kind === 'stock_purchase' ||
              entry.kind === 'debt_movement' ||
              entry.stream === 'bot';
            const count = entry.count ?? 1;
            const countLabel = isArabic
              ? `${count} ${count === 1 ? 'سجل' : 'سجلات'}`
              : `${count} ${count === 1 ? 'record' : 'records'}`;

            return (
              <Link
                key={entry.id}
                to={targetLink}
                className="group flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0e1422] p-4 transition-all hover:border-purple-500/50 hover:bg-[#131b2e] hover:shadow-[0_0_15px_rgba(147,51,234,0.15)]"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                      isNeutral
                        ? 'border-cyan-500/30 bg-cyan-950/30 text-cyan-400 group-hover:border-cyan-400/50'
                        : isPositive
                          ? 'border-emerald-500/30 bg-emerald-950/30 text-emerald-400 group-hover:border-emerald-400/50'
                          : 'border-rose-500/30 bg-rose-950/30 text-rose-400 group-hover:border-rose-400/50'
                    }`}
                  >
                    {renderIcon()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm sm:text-base font-bold text-white group-hover:text-purple-300 transition-colors leading-snug break-words">
                      {isArabic ? entry.titleAr : entry.titleEn}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs text-slate-400">
                      <span className="rounded-full bg-slate-800/80 px-2 py-0.5 font-semibold text-slate-300">
                        {countLabel}
                      </span>
                      <span>•</span>
                      <span className="text-purple-400 group-hover:underline">
                        {isArabic ? 'انقر لعرض السجلات' : 'Click to view'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                  <div className="text-end">
                    <span
                      className={`text-base sm:text-lg font-black tabular-nums ${
                        isNeutral
                          ? 'text-cyan-300'
                          : isPositive
                            ? 'text-emerald-300'
                            : 'text-rose-400'
                      }`}
                    >
                      {isNeutral ? '' : isPositive ? '+' : ''}
                      {displayAmount(entry.amountUsd)} {activeCurrency}
                    </span>
                    {entry.stream === 'bot' ? (
                      <span className="block text-[10px] text-cyan-400 font-medium">
                        {isArabic ? 'معلوماتي فقط' : 'Info only'}
                      </span>
                    ) : (
                      isNeutral && (
                        <span className="block text-[10px] text-cyan-400/80 font-medium">
                          {isArabic ? 'محايد لرأس المال' : 'Capital neutral'}
                        </span>
                      )
                    )}
                  </div>
                  <ChevronRight className="h-5 w-5 text-slate-500 group-hover:text-purple-400 rtl:rotate-180 transition-transform group-hover:translate-x-1 rtl:group-hover:-translate-x-1" />
                </div>
              </Link>
            );
          })
        )}
      </div>
    </section>
  );
}
