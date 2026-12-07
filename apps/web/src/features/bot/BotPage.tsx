import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bot,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Info,
  Power,
  PowerOff,
  ShoppingCart,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../shared/api/client';
import { Button } from '../../shared/ui/button';
import { Pager } from '../../shared/ui/data-list';
import { Modal } from '../../shared/ui/modal';
import { notifyError, notifySuccess } from '../../shared/ui/notify';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';
import { formatAmount, localCalendarDate } from '../../shared/lib/format';
import { parseMoney } from '../../contract/money';
import { BotActivityDetails, type BotActivityItem } from './BotActivityDetails';
import {
  BotCyber3D,
  GearUpLogo3D,
  InventoryCrate3D,
  OrdersBox3D,
} from '../../shared/ui/illustrations';

type BotStatus = {
  active: boolean;
  configured: boolean;
  epoch: number;
  activeFrom: string | null;
  stoppedAt: string | null;
  lastScanAt: string | null;
  lastError: string | null;
  adminSync: {
    cursorId: number;
    bootstrapped: boolean;
    lastScanAt: string | null;
    lastError: string | null;
  } | null;
  inventoryExpenseUsd: string;
  totals: { eventKind: string; currency: string; total: string; count: number }[];
  unspentDepositsUsd?: string;
  unspentDepositsEgp?: string;
  gearupCodesProfitUsd?: string;
  totalDepositsUsd?: string;
  totalDepositsEgp?: string;
  linksProfitUsd?: string;
  stockValueUsd?: string;
  netProfitUsd?: string;
  openingUsdDeposit?: string;
  openingEgpDeposit?: string;
};
type BotActivity = {
  items: BotActivityItem[];
  total: number;
  page: number;
  pageSize: number;
  stats: { eventKind: string; currency: string; total: string; count: number }[];
  netProfitUsd: string;
  unspentDepositsUsd?: string;
  unspentDepositsEgp?: string;
  gearupCodesProfitUsd?: string;
  totalDepositsUsd?: string;
  totalDepositsEgp?: string;
  linksProfitUsd?: string;
  stockValueUsd?: string;
  daily?: {
    depositsUsd: string;
    depositsUsdCount: number;
    depositsEgp: string;
    depositsEgpCount: number;
    unspentDepositsUsd: string;
    unspentDepositsEgp: string;
    gearupSalesUsd: string;
    gearupSalesUsdCount: number;
    gearupSalesEgp: string;
    gearupSalesEgpCount: number;
    linksSalesUsd: string;
    linksSalesUsdCount: number;
    linksSalesEgp: string;
    linksSalesEgpCount: number;
    linksProfitUsd: string;
    gearupSoldCostUsd: string;
    withdrawnFromOldUsd: string;
    withdrawnFromOldEgp: string;
    inventoryExpenseUsd: string;
    inventoryExpenseCount: number;
    gearupProfitUsd: string;
    netProfitTodayUsd: string;
    incomplete: boolean;
  } | null;
};

function localDayBound(day: string, nextDay = false): string {
  const date = new Date(`${day}T00:00:00`);
  if (nextDay) date.setDate(date.getDate() + 1);
  return date.toISOString();
}

function shiftDay(day: string, amount: number): string {
  const [year, month, date] = day.split('-').map(Number);
  const shifted = new Date(Date.UTC(year!, month! - 1, date! + amount));
  return shifted.toISOString().slice(0, 10);
}

export function BotPage() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState<
    'all' | 'DepositCredited' | 'GearUpPurchased' | 'LinkPurchased' | 'PinImportAccepted'
  >('all');
  const dayParam =
    typeof window !== 'undefined' && window.location?.search
      ? new URLSearchParams(window.location.search).get('day')
      : null;
  const [userDay, setUserDay] = useState<string | null>(null);
  const day = userDay ?? dayParam ?? localCalendarDate();
  const setDay = setUserDay;
  const [confirm, setConfirm] = useState<'start' | 'stop' | null>(null);
  const status = useQuery({
    queryKey: ['bot', 'status'],
    queryFn: () => api<BotStatus>('/bot/status'),
    refetchInterval: 30_000,
  });
  const activity = useQuery({
    queryKey: ['bot', 'activity', page, kind, day],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), kind });
      params.set('from', localDayBound(day));
      params.set('to', localDayBound(day, true));
      return api<BotActivity>(`/bot/activity?${params}`);
    },
  });
  const control = useMutation({
    mutationFn: (action: 'start' | 'stop') => api(`/bot/${action}`, { method: 'POST' }),
    onSuccess: () => {
      notifySuccess(t('toast.saved'));
      void client.invalidateQueries({ queryKey: ['bot'] });
    },
    onError: notifyError,
  });
  const reconcile = useMutation({
    mutationFn: () => api('/bot/reconcile', { method: 'POST' }),
    onSuccess: () => {
      notifySuccess(t('toast.saved'));
      void client.invalidateQueries({ queryKey: ['bot'] });
      void client.invalidateQueries({ queryKey: ['finance'] });
    },
    onError: notifyError,
  });
  const date = (value: string | null) =>
    value ? new Date(value).toLocaleString(i18n.language) : t('bot.never');
  const dayTitle = new Intl.DateTimeFormat(i18n.language, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${day}T12:00:00`));
  const today = localCalendarDate();
  const totalFor = (eventKind: string, currency: string) =>
    activity.data?.stats.find((row) => row.eventKind === eventKind && row.currency === currency);
  const daily = activity.data?.daily;
  const gearupProfit = parseMoney(
    daily?.gearupProfitUsd ?? activity.data?.gearupCodesProfitUsd ?? '0',
  );
  return (
    <section className="space-y-4">
      <PageHeader title={t('bot.title')} icon={Bot} />
      {status.isLoading ? (
        <ListSkeleton rows={2} />
      ) : status.isError ? (
        <EmptyState
          title={t('errors.generic')}
          body={
            status.error instanceof Error && status.error.message
              ? status.error.message
              : t('bot.statusUnavailable')
          }
        />
      ) : status.data ? (
        <div className="panel space-y-3 border border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-lg font-bold text-white">
                {status.data.active ? t('bot.on') : t('bot.off')}
              </p>
              <p className="text-sm text-slate-400">{t('bot.importOnly')}</p>
            </div>
            <Button
              variant={status.data.active ? 'danger' : 'success'}
              disabled={control.isPending || (!status.data.configured && !status.data.active)}
              onClick={() => setConfirm(status.data?.active ? 'stop' : 'start')}
            >
              {status.data.active ? (
                <PowerOff className="h-4 w-4" />
              ) : (
                <Power className="h-4 w-4" />
              )}
              {status.data.active ? t('bot.stop') : t('bot.start')}
            </Button>
          </div>
          {!status.data.configured && <p className="text-amber-300">{t('bot.notConfigured')}</p>}
          <dl className="grid gap-2 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-slate-400">{t('bot.activeFrom')}</dt>
              <dd>{date(status.data.activeFrom)}</dd>
            </div>
            <div>
              <dt className="text-slate-400">{t('bot.lastScan')}</dt>
              <dd>{date(status.data.lastScanAt)}</dd>
            </div>
            <div>
              <dt className="text-slate-400">{t('bot.stoppedAt')}</dt>
              <dd>{date(status.data.stoppedAt)}</dd>
            </div>
          </dl>
          {status.data.lastError && (
            <p role="alert" className="text-rose-300">
              {status.data.lastError}
            </p>
          )}
          <div className="rounded-xl border border-slate-700/80 bg-slate-900/60 p-3 text-sm">
            <p className="font-semibold text-white">{t('bot.adminSync')}</p>
            <p className="text-slate-400">
              {t('bot.lastScan')}: {date(status.data.adminSync?.lastScanAt ?? null)}
            </p>
            {status.data.adminSync?.lastError && (
              <p role="alert" className="text-rose-300">
                {status.data.adminSync.lastError}
              </p>
            )}
          </div>

          {/* Bot Total Lifetime Statistics Cards with 3D Cyber Illustrations */}
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            {/* Total Unspent Deposits (USD & EGP) */}
            <div className="stat-card stat-card-purple flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-purple-200/90">
                    {t('bot.totalUnspentDeposits', {
                      defaultValue: 'Total Bot Deposits (Unspent)',
                    })}
                  </p>
                  <p className="mt-2 text-base sm:text-2xl lg:text-3xl font-black tabular-nums text-white">
                    {formatAmount(status.data.unspentDepositsUsd ?? '0', i18n.language)}{' '}
                    <span className="text-xs text-purple-400 font-bold">USD</span>
                  </p>
                  <p className="mt-1 text-xs text-slate-300 tabular-nums">
                    + {formatAmount(status.data.unspentDepositsEgp ?? '0', i18n.language)} EGP
                  </p>
                </div>
                <BotCyber3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </div>

            {/* Total Deposits (gross, since launch) */}
            <div className="stat-card stat-card-purple flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-purple-200/90">
                    {t('bot.totalDeposits')}
                  </p>
                  <p className="mt-2 text-base sm:text-2xl lg:text-3xl font-black tabular-nums text-white">
                    {formatAmount(status.data.totalDepositsUsd ?? '0', i18n.language)}{' '}
                    <span className="text-xs text-purple-400 font-bold">USD</span>
                  </p>
                  <p className="mt-1 text-xs text-slate-300 tabular-nums">
                    + {formatAmount(status.data.totalDepositsEgp ?? '0', i18n.language)} EGP
                  </p>
                  <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                    {t('bot.totalDepositsNote')}
                  </p>
                </div>
                <BotCyber3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </div>

            {/* Total Links Sales */}
            <div className="stat-card stat-card-sky flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-sky-200/90">
                    {t('bot.totalLinksSales')}
                  </p>
                  <p className="mt-2 text-2xl sm:text-3xl font-black tabular-nums text-white">
                    {formatAmount(
                      status.data.totals.find(
                        (r) => r.eventKind === 'LinkPurchased' && r.currency === 'USD',
                      )?.total ?? '0',
                      i18n.language,
                    )}{' '}
                    <span className="text-xs text-cyan-400 font-bold">USD</span>
                  </p>
                  <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                    {formatAmount(
                      status.data.totals.find(
                        (r) => r.eventKind === 'LinkPurchased' && r.currency === 'EGP',
                      )?.total ?? '0',
                      i18n.language,
                    )}{' '}
                    EGP
                  </p>
                </div>
                <OrdersBox3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </div>

            {/* Links Profit (full purchase amount — virtual product, no cost) */}
            <div className="stat-card stat-card-emerald flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-slate-200/90">
                    {t('bot.linksProfit')}
                  </p>
                  <p className="mt-2 text-2xl sm:text-3xl font-black tabular-nums text-[#00e676]">
                    {formatAmount(status.data.linksProfitUsd ?? '0', i18n.language)}{' '}
                    <span className="text-xs font-bold text-slate-400">USD</span>
                  </p>
                  <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                    {t('bot.linksProfitNote')}
                  </p>
                </div>
                <CircleDollarSign className="h-9 w-9 sm:h-16 sm:w-16 shrink-0 text-emerald-300" />
              </div>
            </div>

            {/* GearUp Bot Codes Profit */}
            <div
              className={
                'stat-card flex flex-col justify-between ' +
                (Number(status.data.gearupCodesProfitUsd ?? '0') < 0
                  ? 'stat-card-rose'
                  : 'stat-card-emerald')
              }
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-slate-200/90">
                    {t('bot.gearupProfitCard', { defaultValue: 'GearUp Bot Codes Profit' })}
                  </p>
                  <p
                    className={
                      'mt-2 text-2xl sm:text-3xl font-black tabular-nums ' +
                      (Number(status.data.gearupCodesProfitUsd ?? '0') < 0
                        ? 'text-rose-400'
                        : 'text-[#00e676]')
                    }
                  >
                    {Number(status.data.gearupCodesProfitUsd ?? '0') >= 0 ? '+' : ''}
                    {formatAmount(status.data.gearupCodesProfitUsd ?? '0', i18n.language)}{' '}
                    <span className="text-xs font-bold text-slate-400">USD</span>
                  </p>
                  <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                    {t('bot.gearupFormula', { defaultValue: 'GearUp Sales - Codes Stock Expense' })}
                  </p>
                </div>
                <GearUpLogo3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </div>

            {/* Total GearUp Stock Expense */}
            <div className="stat-card stat-card-amber flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-amber-200/90">
                    {t('bot.stockExpense', { defaultValue: 'Bot Codes Cost Added' })}
                  </p>
                  <p className="mt-2 text-2xl sm:text-3xl font-black tabular-nums text-white">
                    {formatAmount(status.data.inventoryExpenseUsd ?? '0', i18n.language)}{' '}
                    <span className="text-xs text-amber-400 font-bold">USD</span>
                  </p>
                  <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                    {t('bot.totalCodesImported', {
                      defaultValue: 'Total cost of pins added to bot',
                    })}
                  </p>
                </div>
                <InventoryCrate3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </div>

            {/* Total Bot Purchases (Sales) */}
            <div className="stat-card stat-card-sky flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-sky-200/90">
                    {t('bot.totalPurchases', { defaultValue: 'Total GearUp Sales' })}
                  </p>
                  <p className="mt-2 text-2xl sm:text-3xl font-black tabular-nums text-white">
                    {formatAmount(
                      status.data.totals.find(
                        (r) => r.eventKind === 'GearUpPurchased' && r.currency === 'USD',
                      )?.total ?? '0',
                      i18n.language,
                    )}{' '}
                    <span className="text-xs text-cyan-400 font-bold">USD</span>
                  </p>
                  <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                    {formatAmount(
                      status.data.totals.find(
                        (r) => r.eventKind === 'GearUpPurchased' && r.currency === 'EGP',
                      )?.total ?? '0',
                      i18n.language,
                    )}{' '}
                    EGP
                  </p>
                </div>
                <OrdersBox3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </div>

            {/* Stock Value (unsold) — display only */}
            <div className="stat-card stat-card-amber flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-amber-200/90">
                    {t('bot.stockValue')}
                  </p>
                  <p className="mt-2 text-2xl sm:text-3xl font-black tabular-nums text-white">
                    {formatAmount(status.data.stockValueUsd ?? '0', i18n.language)}{' '}
                    <span className="text-xs text-amber-400 font-bold">USD</span>
                  </p>
                </div>
                <InventoryCrate3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </div>

            {/* Net Profit/Loss (P1 cash view) */}
            <div
              className={
                'stat-card flex flex-col justify-between ' +
                (Number(status.data.netProfitUsd ?? '0') < 0
                  ? 'stat-card-rose'
                  : 'stat-card-emerald')
              }
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-slate-200/90">
                    {t('bot.netProfitLoss')}
                  </p>
                  <p
                    className={
                      'mt-2 text-2xl sm:text-3xl font-black tabular-nums ' +
                      (Number(status.data.netProfitUsd ?? '0') < 0
                        ? 'text-rose-400'
                        : 'text-[#00e676]')
                    }
                  >
                    {Number(status.data.netProfitUsd ?? '0') >= 0 ? '+' : ''}
                    {formatAmount(status.data.netProfitUsd ?? '0', i18n.language)}{' '}
                    <span className="text-xs font-bold text-slate-400">USD</span>
                  </p>
                  <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                    {t('bot.netProfitLossNote')}
                  </p>
                </div>
                <GearUpLogo3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </div>
          </div>

          <div className="mb-5 text-center rounded-2xl border border-purple-500/30 bg-[#10172a] p-4 shadow-[0_0_18px_rgba(147,51,234,0.12)]">
            <p className="flex items-center justify-center gap-2 text-sm font-semibold text-purple-300">
              <CalendarDays className="h-4 w-4" aria-hidden="true" />
              {t('bot.activityForDay', { defaultValue: 'Bot activity for this day' })}
            </p>
            <h2 className="mt-1 text-xl font-extrabold text-white sm:text-2xl">{dayTitle}</h2>
            <div className="mt-4 grid gap-2 sm:grid-cols-3">
              <Button
                variant="secondary"
                onClick={() => {
                  setDay(shiftDay(day, -1));
                  setPage(1);
                }}
              >
                <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
                {t('common.prev')}
              </Button>
              <label className="flex items-center justify-center gap-2 text-sm text-slate-300">
                {t('bot.chooseDay', { defaultValue: 'Choose day' })}
                <input
                  className="field w-fit"
                  type="date"
                  value={day}
                  max={today}
                  onChange={(event) => {
                    if (event.target.value) {
                      setDay(event.target.value);
                      setPage(1);
                    }
                  }}
                />
              </label>
              <Button
                variant="secondary"
                disabled={day >= today}
                onClick={() => {
                  setDay(shiftDay(day, 1));
                  setPage(1);
                }}
              >
                {t('common.next')}
                <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              </Button>
            </div>
          </div>
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            {(['USD', 'EGP'] as const).map((currency) => {
              const total =
                currency === 'USD'
                  ? {
                      total: daily?.depositsUsd ?? totalFor('DepositCredited', currency)?.total,
                      count:
                        daily?.depositsUsdCount ?? totalFor('DepositCredited', currency)?.count,
                    }
                  : {
                      total: daily?.depositsEgp ?? totalFor('DepositCredited', currency)?.total,
                      count:
                        daily?.depositsEgpCount ?? totalFor('DepositCredited', currency)?.count,
                    };
              const withdrawn =
                currency === 'USD' ? daily?.withdrawnFromOldUsd : daily?.withdrawnFromOldEgp;
              return (
                <div key={currency} className="stat-card stat-card-purple">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-purple-200/80 leading-tight">
                      {t('bot.deposits')} {currency}
                    </p>
                    <CircleDollarSign
                      className="stat-card-icon text-purple-300"
                      aria-hidden="true"
                    />
                  </div>
                  <p className="mt-2 sm:mt-3 text-base sm:text-2xl font-black tabular-nums text-purple-300">
                    {formatAmount(total?.total ?? '0', i18n.language)}{' '}
                    <span className="text-sm">{currency}</span>
                  </p>
                  <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                    {t('bot.records', { count: total?.count ?? 0 })}
                  </p>
                  {withdrawn && Number(withdrawn) > 0 ? (
                    <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                      {t('bot.withdrawnFromOldDeposits')}:{' '}
                      {formatAmount(withdrawn, i18n.language)} {currency}
                    </p>
                  ) : null}
                </div>
              );
            })}
            {(['USD', 'EGP'] as const).map((currency) => {
              const total =
                currency === 'USD'
                  ? {
                      total: daily?.gearupSalesUsd ?? totalFor('GearUpPurchased', currency)?.total,
                      count:
                        daily?.gearupSalesUsdCount ?? totalFor('GearUpPurchased', currency)?.count,
                    }
                  : {
                      total: daily?.gearupSalesEgp ?? totalFor('GearUpPurchased', currency)?.total,
                      count:
                        daily?.gearupSalesEgpCount ?? totalFor('GearUpPurchased', currency)?.count,
                    };
              return (
                <div key={`purchase-${currency}`} className="stat-card stat-card-purple">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-purple-200/80 leading-tight">
                      {t('bot.gearupSales')} {currency}
                    </p>
                    <ShoppingCart className="stat-card-icon text-purple-300" aria-hidden="true" />
                  </div>
                  <p className="mt-2 sm:mt-3 text-base sm:text-2xl font-black tabular-nums text-purple-300">
                    {formatAmount(total?.total ?? '0', i18n.language)}{' '}
                    <span className="text-sm">{currency}</span>
                  </p>
                  <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                    {t('bot.records', { count: total?.count ?? 0 })}
                  </p>
                </div>
              );
            })}
            {(['USD', 'EGP'] as const).map((currency) => {
              const total =
                currency === 'USD'
                  ? {
                      total: daily?.linksSalesUsd ?? totalFor('LinkPurchased', currency)?.total,
                      count:
                        daily?.linksSalesUsdCount ?? totalFor('LinkPurchased', currency)?.count,
                    }
                  : {
                      total: daily?.linksSalesEgp ?? totalFor('LinkPurchased', currency)?.total,
                      count:
                        daily?.linksSalesEgpCount ?? totalFor('LinkPurchased', currency)?.count,
                    };
              return (
                <div key={`links-${currency}`} className="stat-card stat-card-purple">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-purple-200/80 leading-tight">
                      {t('bot.linksSales')} {currency}
                    </p>
                    <ShoppingCart className="stat-card-icon text-purple-300" aria-hidden="true" />
                  </div>
                  <p className="mt-2 sm:mt-3 text-base sm:text-2xl font-black tabular-nums text-purple-300">
                    {formatAmount(total?.total ?? '0', i18n.language)}{' '}
                    <span className="text-sm">{currency}</span>
                  </p>
                  <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                    {t('bot.records', { count: total?.count ?? 0 })}
                  </p>
                </div>
              );
            })}
            <div
              className={`stat-card ${gearupProfit.isNegative() ? 'stat-card-rose' : 'stat-card-emerald'}`}
            >
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-slate-200/80 leading-tight">
                {t('bot.dailyGearupProfit')}
              </p>
              <p
                className={`mt-2 sm:mt-3 text-base sm:text-2xl font-black tabular-nums ${gearupProfit.isNegative() ? 'text-rose-300' : 'text-emerald-300'}`}
              >
                {formatAmount(
                  daily?.gearupProfitUsd ?? activity.data?.gearupCodesProfitUsd ?? '0',
                  i18n.language,
                )}{' '}
                <span className="text-sm">USD</span>
              </p>
            </div>
            <div className="stat-card stat-card-emerald">
              <div className="flex items-start justify-between gap-3">
                <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-emerald-200/80 leading-tight">
                  {t('bot.dailyLinksProfit')}
                </p>
                <CircleDollarSign className="stat-card-icon text-emerald-300" aria-hidden="true" />
              </div>
              <p className="mt-2 sm:mt-3 text-base sm:text-2xl font-black tabular-nums text-emerald-300">
                {formatAmount(daily?.linksProfitUsd ?? '0', i18n.language)}{' '}
                <span className="text-sm">USD</span>
              </p>
              <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                {t('bot.linksProfitNote')}
              </p>
            </div>
            <div
              className={`stat-card ${parseMoney(daily?.netProfitTodayUsd ?? '0').isNegative() ? 'stat-card-rose' : 'stat-card-emerald'}`}
            >
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wide text-slate-200/80 leading-tight">
                {t('bot.netProfitLossToday')}
              </p>
              <p
                className={`mt-2 sm:mt-3 text-base sm:text-2xl font-black tabular-nums ${parseMoney(daily?.netProfitTodayUsd ?? '0').isNegative() ? 'text-rose-300' : 'text-emerald-300'}`}
              >
                {formatAmount(daily?.netProfitTodayUsd ?? '0', i18n.language)}{' '}
                <span className="text-sm">USD</span>
              </p>
              <p className="mt-1 text-[10px] sm:text-xs text-slate-400 leading-tight">
                {t('bot.netProfitLossTodayNote')}
              </p>
            </div>
          </div>
          {daily?.incomplete ? (
            <p role="status" className="mt-3 text-xs text-amber-300">
              {t('bot.dailyStatisticsIncomplete')}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold">{t('bot.activity')}</h2>
          <Button
            variant="secondary"
            disabled={reconcile.isPending}
            onClick={() => reconcile.mutate()}
          >
            {t('bot.reconcile')}
          </Button>
        </div>
        <select
          className="field max-w-52"
          value={kind}
          aria-label={t('bot.filter')}
          onChange={(event) => {
            setKind(event.target.value as typeof kind);
            setPage(1);
          }}
        >
          <option value="all">{t('common.all')}</option>
          <option value="DepositCredited">{t('bot.deposits')}</option>
          <option value="GearUpPurchased">{t('bot.purchasesInfo')}</option>
          <option value="LinkPurchased">{t('bot.linksPurchases')}</option>
          <option value="PinImportAccepted">{t('bot.codeImports')}</option>
        </select>
      </div>
      <div className="flex flex-wrap gap-2"></div>
      {activity.isLoading ? (
        <ListSkeleton rows={3} />
      ) : activity.isError ? (
        <EmptyState title={t('errors.generic')} body={t('bot.statusUnavailable')} />
      ) : activity.data?.items.length ? (
        <div className="space-y-2">
          {activity.data.items.map((item) => (
            <article
              key={item.id}
              className={
                item.eventKind === 'DepositCredited'
                  ? 'card-neon-emerald rounded-2xl p-4'
                  : item.eventKind === 'PinImportAccepted'
                    ? 'card-neon-rose rounded-2xl p-4'
                    : 'card-neon-sky rounded-2xl p-4'
              }
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  {item.eventKind === 'DepositCredited' ? (
                    <ArrowDownLeft className="h-5 w-5 text-emerald-300" aria-hidden="true" />
                  ) : item.eventKind === 'PinImportAccepted' ? (
                    <ArrowUpRight className="h-5 w-5 text-rose-300" aria-hidden="true" />
                  ) : (
                    <Info className="h-5 w-5 text-sky-300" aria-hidden="true" />
                  )}
                  <strong className="text-base text-white">
                    {item.eventKind === 'DepositCredited'
                      ? t('bot.deposit')
                      : item.eventKind === 'GearUpPurchased'
                        ? t('bot.purchase')
                        : item.eventKind === 'LinkPurchased'
                          ? t('bot.linksPurchases')
                          : t('bot.codeImport')}
                  </strong>
                </div>
                <span
                  className={
                    item.eventKind === 'DepositCredited'
                      ? 'rounded-full border border-emerald-400/30 bg-emerald-950/40 px-3 py-1 text-sm font-bold text-emerald-200'
                      : item.eventKind === 'PinImportAccepted'
                        ? 'rounded-full border border-rose-400/30 bg-rose-950/40 px-3 py-1 text-sm font-bold text-rose-200'
                        : 'rounded-full border border-sky-400/30 bg-sky-950/40 px-3 py-1 text-sm font-bold text-sky-200'
                  }
                >
                  {item.eventKind === 'DepositCredited'
                    ? '+'
                    : item.eventKind === 'PinImportAccepted'
                      ? '-'
                      : '•'}{' '}
                  {formatAmount(item.amount, i18n.language)} {item.currency}
                </span>
              </div>
              <BotActivityDetails item={item} />
            </article>
          ))}
          <Pager
            page={page}
            pages={Math.max(1, Math.ceil(activity.data.total / activity.data.pageSize))}
            total={activity.data.total}
            onPage={setPage}
          />
        </div>
      ) : (
        <EmptyState title={t('bot.empty')} body={t('bot.emptyHint')} />
      )}
      <Modal
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={confirm === 'start' ? t('bot.start') : t('bot.stop')}
      >
        <p className="text-sm text-slate-300">
          {confirm === 'start' ? t('bot.startConfirm') : t('bot.stopConfirm')}
        </p>
        <div className="mt-4 flex gap-2">
          <Button
            disabled={control.isPending}
            onClick={() => {
              if (confirm) control.mutate(confirm);
              setConfirm(null);
            }}
          >
            {t('common.confirm')}
          </Button>
          <Button variant="secondary" onClick={() => setConfirm(null)}>
            {t('common.cancel')}
          </Button>
        </div>
      </Modal>
    </section>
  );
}
