import { useMutation, useQuery } from '@tanstack/react-query';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Plus,
  ShoppingBag,
  Zap,
} from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { api } from '../../shared/api/client';
import { invalidateFinancialQueries } from '../../shared/api/invalidate-financial';
import { Decimal, parseMoney } from '../../contract/money';
import { Button } from '../../shared/ui/button';
import { ConfirmButton } from '../../shared/ui/confirm';
import { startToast } from '../../shared/ui/notify';
import { localCalendarDate, formatAmount, currencyLabel } from '../../shared/lib/format';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';
import { statusLabel } from '../../shared/ui/status-label';
import { CurrencyIcon } from '../../shared/ui/currency-icon';
import type { FulfillmentKind } from '../../contract/commerce';
import {
  OrdersBox3D,
  YieldPercent3D,
  TotalCapital3D,
  InventoryCrate3D,
  ProfitGrowth3D,
  DailyProfit3D,
} from '../../shared/ui/illustrations';
import { OrderEditModal } from './OrderEditModal';
import {
  legacyOrdersPath,
  orderCreatePath,
  orderDayBounds,
  orderDetailPath,
  shiftOrderDay,
} from './order-flow';

interface OrderRow {
  id: string;
  number: number;
  date?: string;
  customerName: string | null;
  saleCurrency?: 'USD' | 'EGP';
  totalSellPrice: string;
  paidAmount: string;
  costUsdSnapshot: string | null;
  tradingProfitUsd: string | null;
  expectedProfitUsd?: string | null;
  realizedProfitUsd?: string | null;
  status: string;
  hasInAirCodes?: boolean;
  lineSummaries: {
    gameName: string | null;
    subcategoryName: string | null;
    gameImage?: string | null;
    productName: string | null;
    source: string;
    quantity: number;
    costUsd: string | null;
    sellTotal: string | null;
    gameImageUrl: string | null;
    purchaseAsset?: string;
    nativeUnits?: string;
    profitUsd?: string | null;
  }[];
}

function LtrMoney({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <span dir="ltr" className={`whitespace-nowrap tabular-nums ${className}`}>
      {children}
    </span>
  );
}

function OrderStatus({ status }: { status: string }) {
  const { t } = useTranslation();
  const tone =
    status === 'Completed'
      ? 'bg-[rgba(16,185,129,0.12)] text-[#34D399]'
      : status === 'PartiallyPaid'
        ? 'bg-[rgba(245,158,11,0.12)] text-[#FBBF24]'
        : 'bg-slate-800 text-slate-300';
  return (
    <span
      className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${tone}`}
    >
      {statusLabel(t, status)}
    </span>
  );
}

function OrderLines({ order, compact = false }: { order: OrderRow; compact?: boolean }) {
  return (
    <div className={`grid ${compact ? 'gap-1' : 'gap-2'}`}>
      {(order.lineSummaries ?? []).map((line, index) => (
        <div key={`${line.productName}-${index}`} className="flex min-w-0 items-center gap-2">
          {compact ? (
            <span className="relative grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-purple-500/10">
              {line.gameImageUrl ? (
                <img
                  src={line.gameImageUrl}
                  alt=""
                  loading="lazy"
                  className="absolute inset-0 h-full w-full object-cover"
                />
              ) : null}
            </span>
          ) : null}
          <span className="min-w-0 whitespace-normal break-words">
            {line.gameName} / {line.subcategoryName} / {line.productName}{' '}
            <b className="rounded-full bg-slate-700/70 px-1.5 py-0.5 text-xs text-slate-300">
              {line.quantity}x
            </b>
          </span>
        </div>
      ))}
    </div>
  );
}

function OrdersTable({
  orders,
  kind,
  onEdit,
  onCancel,
  cancelPending,
}: {
  orders: OrderRow[];
  kind: FulfillmentKind;
  onEdit: (id: string) => void;
  onCancel: (id: string) => Promise<unknown>;
  cancelPending: boolean;
}) {
  const { t, i18n } = useTranslation();
  return (
    <div
      dir={i18n.dir()}
      className="hidden max-h-[min(70vh,760px)] overflow-auto rounded-2xl border border-[#1E293B] bg-[#0F111A] lg:block"
    >
      <table className="w-full min-w-[1120px] border-collapse text-sm">
        <thead className="sticky top-0 z-10 bg-[#0F111A] shadow-md">
          <tr className="border-b border-[#1E293B] text-start text-xs font-bold text-slate-400">
            {[
              { key: 'commerce.orderCustomer', fallback: 'رقم / العميل' },
              { key: 'commerce.item', fallback: 'العنصر' },
              { key: 'commerce.purchaseCost', fallback: 'تكلفة الشراء' },
              { key: 'trade.sellPrice', fallback: 'سعر البيع الإجمالي' },
              { key: 'commerce.paidSoFar', fallback: 'المدفوع حتى الآن' },
              { key: 'commerce.debtRemaining', fallback: 'الدين المتبقي' },
              { key: 'commerce.profitLoss', fallback: 'الربح / الخسارة' },
              { key: 'trade.status', fallback: 'الحالة' },
              { key: 'common.actions', fallback: 'إجراءات' },
            ].map(({ key, fallback }) => (
              <th key={key} scope="col" className="whitespace-nowrap px-4 py-4 text-start">
                {t(key, { defaultValue: fallback })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => {
            const saleCurrency = order.saleCurrency ?? 'USD';
            const debt = Decimal.max(0, new Decimal(order.totalSellPrice).minus(order.paidAmount));
            const profit = new Decimal(order.tradingProfitUsd ?? '0');
            const canModify = order.status === 'Completed' || order.status === 'PartiallyPaid';
            return (
              <tr
                key={order.id}
                className="border-b border-[#1E293B] last:border-b-0 odd:bg-[#0F111A] even:bg-[#121722] hover:bg-[#161D2B]"
              >
                <td className="px-4 py-4 align-middle">
                  <Link
                    to={orderDetailPath(kind, order.id)}
                    className="flex min-w-44 items-center gap-2 rounded-lg text-start hover:text-purple-200 focus-visible:outline focus-visible:outline-purple-400"
                  >
                    <span className="relative grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-full bg-purple-500/10">
                      {order.lineSummaries?.[0]?.gameImageUrl ? (
                        <img
                          src={order.lineSummaries[0].gameImageUrl}
                          alt=""
                          loading="lazy"
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                      ) : null}
                    </span>
                    <span className="min-w-0">
                      <span className="block font-bold text-white">#{order.number}</span>
                      <span className="block max-w-36 truncate text-xs leading-7 text-slate-400">
                        {order.customerName || t('commerce.anonymous')}
                      </span>
                    </span>
                  </Link>
                </td>
                <td className="min-w-80 px-4 py-4 align-middle text-slate-200">
                  <OrderLines order={order} />
                </td>
                <td className="px-4 py-4 align-middle text-white">
                  <span className="mb-1 block text-xs text-slate-400">
                    {t('commerce.purchaseCost')}
                  </span>
                  <LtrMoney>
                    {formatAmount(order.costUsdSnapshot)} USD
                    {order.lineSummaries?.[0]?.purchaseAsset &&
                    order.lineSummaries[0].purchaseAsset !== 'USD' ? (
                      <small className="ms-1 text-slate-500">
                        (~ {formatAmount(order.lineSummaries[0].nativeUnits)}{' '}
                        {order.lineSummaries[0].purchaseAsset})
                      </small>
                    ) : null}
                  </LtrMoney>
                </td>
                <td className="px-4 py-4 align-middle font-bold text-white">
                  <LtrMoney>
                    {formatAmount(order.totalSellPrice)} {saleCurrency}
                  </LtrMoney>
                </td>
                <td className="px-4 py-4 align-middle text-white">
                  <LtrMoney>
                    {order.status === 'Cancelled'
                      ? '—'
                      : `${formatAmount(order.paidAmount)} ${saleCurrency}`}
                  </LtrMoney>
                </td>
                <td
                  className={`px-4 py-4 align-middle font-bold ${debt.gt(0) ? 'text-[#FBBF24]' : 'text-[#64748B]'}`}
                >
                  <LtrMoney>
                    {formatAmount(debt.toFixed(4))} {saleCurrency}
                  </LtrMoney>
                </td>
                <td
                  className={`px-4 py-4 align-middle font-bold ${profit.lt(0) ? 'text-rose-400' : 'text-[#10B981]'}`}
                >
                  <LtrMoney>
                    {order.status === 'Cancelled'
                      ? '—'
                      : `${profit.gt(0) ? '+' : ''}${formatAmount(order.tradingProfitUsd)} USD`}
                  </LtrMoney>
                  {order.status === 'PartiallyPaid' &&
                  order.expectedProfitUsd &&
                  order.expectedProfitUsd !== order.tradingProfitUsd ? (
                    <span className="block text-xs font-normal text-slate-400">
                      ({t('commerce.whenPaid', { defaultValue: 'عند السداد' })}: +
                      {formatAmount(order.expectedProfitUsd)} USD)
                    </span>
                  ) : null}
                </td>
                <td className="px-4 py-4 align-middle">
                  <OrderStatus status={order.status} />
                  {order.hasInAirCodes ? (
                    <span className="ml-2 inline-flex whitespace-nowrap rounded-full bg-[rgba(245,158,11,0.12)] px-2.5 py-1 text-xs font-bold text-[#FBBF24]">
                      {t('commerce.awaitingExport')}
                    </span>
                  ) : null}
                </td>
                <td className="px-4 py-4 align-middle">
                  {canModify ? (
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 rounded-lg text-slate-400 hover:bg-slate-800 hover:text-blue-300"
                        aria-label={t('common.edit')}
                        title={t('common.edit')}
                        disabled={cancelPending}
                        onClick={() => onEdit(order.id)}
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <ConfirmButton
                        label={t('trade.cancelOrder')}
                        title={t('commerce.cancelTitle', { defaultValue: 'Confirm cancel' })}
                        body={t('commerce.cancelOrderConfirm')}
                        disabled={cancelPending}
                        compact
                        iconOnly
                        onConfirm={() => onCancel(order.id)}
                      />
                    </div>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MobileOrderCards({
  orders,
  kind,
  onEdit,
  onCancel,
  cancelPending,
}: {
  orders: OrderRow[];
  kind: FulfillmentKind;
  onEdit: (id: string) => void;
  onCancel: (id: string) => Promise<unknown>;
  cancelPending: boolean;
}) {
  const { t, i18n } = useTranslation();
  return (
    <div dir={i18n.dir()} className="grid gap-3 lg:hidden">
      {orders.map((order) => {
        const saleCurrency = order.saleCurrency ?? 'USD';
        const debt = Decimal.max(0, new Decimal(order.totalSellPrice).minus(order.paidAmount));
        const profit = new Decimal(order.tradingProfitUsd ?? '0');
        const canModify = order.status === 'Completed' || order.status === 'PartiallyPaid';
        const border =
          order.status === 'Completed'
            ? 'border-2 border-[#10B981] shadow-[0_0_14px_rgba(16,185,129,0.1)]'
            : order.status === 'PartiallyPaid'
              ? 'border-2 border-[#F59E0B] shadow-[0_0_14px_rgba(245,158,11,0.1)]'
              : 'border border-[#1D2336]';
        return (
          <article
            key={order.id}
            className={`relative rounded-2xl bg-[#181B2B] p-4 leading-7 ${border}`}
          >
            <header className="flex items-start justify-between gap-3">
              <Link
                to={orderDetailPath(kind, order.id)}
                className="min-w-0 text-base font-bold text-white hover:text-purple-200"
              >
                #{order.number} {order.customerName || t('commerce.anonymous')}
              </Link>
              <div className="grid justify-items-end gap-1">
                <OrderStatus status={order.status} />
                {order.hasInAirCodes ? (
                  <span className="inline-flex whitespace-nowrap rounded-full bg-[rgba(245,158,11,0.12)] px-2.5 py-1 text-xs font-bold text-[#FBBF24]">
                    {t('commerce.awaitingExport')}
                  </span>
                ) : null}
              </div>
            </header>
            <Link
              to={orderDetailPath(kind, order.id)}
              className="mt-3 block rounded-xl bg-[#0D0F16] p-3 text-white hover:bg-[#111522]"
            >
              <OrderLines order={order} compact />
            </Link>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <span className="block text-xs text-slate-400">{t('commerce.purchaseCost')}</span>
                <LtrMoney className="font-semibold text-white">
                  {formatAmount(order.costUsdSnapshot)} USD
                  {order.lineSummaries?.[0]?.purchaseAsset &&
                  order.lineSummaries[0].purchaseAsset !== 'USD' ? (
                    <small className="ms-1 text-slate-500">
                      (~ {formatAmount(order.lineSummaries[0].nativeUnits)}{' '}
                      {order.lineSummaries[0].purchaseAsset})
                    </small>
                  ) : null}
                </LtrMoney>
              </div>
              <div>
                <span className="block text-xs text-slate-400">{t('trade.sellPrice')}</span>
                <LtrMoney className="font-bold text-blue-400">
                  {formatAmount(order.totalSellPrice)} {saleCurrency}
                </LtrMoney>
              </div>
              <div>
                <span className="block text-xs text-slate-400">{t('commerce.paidSoFar')}</span>
                <LtrMoney className="font-semibold text-white">
                  {order.status === 'Cancelled'
                    ? '—'
                    : `${formatAmount(order.paidAmount)} ${saleCurrency}`}
                </LtrMoney>
              </div>
              <div>
                <span className="block text-xs text-slate-400">{t('commerce.debtRemaining')}</span>
                <LtrMoney
                  className={`font-bold ${debt.gt(0) ? 'text-[#F59E0B]' : 'text-[#64748B]'}`}
                >
                  {formatAmount(debt.toFixed(4))} {saleCurrency}
                </LtrMoney>
              </div>
            </div>
            <div className="flex gap-1 w-full items-center justify-center">
              {order.status === 'Cancelled' ? null : (
              <div
                dir="rtl"
                className={`w-full rounded-xl px-3 py-2 text-sm ${profit.lt(0) ? 'bg-rose-500/10 text-rose-300' : 'bg-emerald-500/10 text-emerald-300'}`}
              >
                <div className="flex items-center justify-between">
                  <span className={profit.lt(0) ? 'text-rose-300/70' : 'text-emerald-300/70'}>
                    {t('commerce.profitLoss')}:
                  </span>
                  <LtrMoney
                    className={`font-extrabold ${profit.lt(0) ? 'text-rose-400' : 'text-[#10B981]'}`}
                  >
                    {profit.gt(0) ? '+' : ''}
                    {formatAmount(order.tradingProfitUsd)} USD
                  </LtrMoney>
                </div>
              </div>
              )}
              {canModify ? (
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-12 w-12 rounded-lg bg-slate-800/80 text-blue-300 hover:bg-slate-700"
                    aria-label={t('common.edit')}
                    title={t('common.edit')}
                    disabled={cancelPending}
                    onClick={() => onEdit(order.id)}
                  >
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  <ConfirmButton
                    label={t('trade.cancelOrder')}
                    title={t('commerce.cancelTitle', { defaultValue: 'Confirm cancel' })}
                    body={t('commerce.cancelOrderConfirm')}
                    disabled={cancelPending}
                    iconOnly
                    onConfirm={() => onCancel(order.id)}
                  />
                </div>
              ) : null}
            </div>
          </article>
        );
      })}
    </div>
  );
}

export function CardsOrdersPage() {
  return <OrdersPage kind="Cards" />;
}

export function TopUpOrdersPage() {
  return <OrdersPage kind="TopUp" />;
}

export function LegacyOrdersRedirect() {
  const { search } = useLocation();
  return <Navigate to={legacyOrdersPath(search)} replace />;
}

function OrdersPage({ kind }: { kind: FulfillmentKind }) {
  const { t, i18n } = useTranslation();
  const dayParam =
    typeof window !== 'undefined' && window.location?.search
      ? new URLSearchParams(window.location.search).get('day')
      : null;
  const assetParam =
    typeof window !== 'undefined' && window.location?.search
      ? new URLSearchParams(window.location.search).get('purchaseAsset')
      : null;
  const currencyParam =
    typeof window !== 'undefined' && window.location?.search
      ? new URLSearchParams(window.location.search).get('currency')
      : null;
  const [userDay, setUserDay] = useState<string | null>(null);
  const day = userDay ?? dayParam ?? localCalendarDate();
  const setDay = setUserDay;
  const [userAsset, setUserAsset] = useState<string | null>(null);
  const purchaseAsset = userAsset ?? assetParam ?? 'all';
  const setPurchaseAsset = setUserAsset;
  const [status, setStatus] = useState('all');
  const [awaitingExport, setAwaitingExport] = useState(false);
  const [userCurrency, setUserCurrency] = useState<string | null>(null);
  const currency = userCurrency ?? currencyParam ?? 'all';
  const setCurrency = setUserCurrency;
  // purchaseAsset handled above
  const [editingId, setEditingId] = useState<string | null>(null);
  const cancellationIds = useRef(new Map<string, string>());
  const cancel = useMutation({
    mutationFn: (id: string) => {
      const operationId = cancellationIds.current.get(id) ?? crypto.randomUUID();
      cancellationIds.current.set(id, operationId);
      return api(`/orders/${id}/cancel`, { method: 'POST', body: { operationId } });
    },
    onMutate: () => startToast(t('toast.cancelling')),
    onSuccess: async (_result, id, note) => {
      cancellationIds.current.delete(id);
      note.succeed(t('toast.cancelled'));
      await invalidateFinancialQueries();
    },
    onError: (error, _id, note) => note?.fail(error),
  });
  const orders = useQuery({
    queryKey: ['orders', kind, day],
    queryFn: () => {
      const bounds = orderDayBounds(day);
      return api<OrderRow[]>(
        `/orders?${new URLSearchParams({ kind, from: bounds.from, to: bounds.to })}`,
      );
    },
  });
  const filtered = (orders.data ?? []).filter(
    (order) =>
      (!awaitingExport || order.hasInAirCodes) &&
      (status === 'all' || order.status === status) &&
      (currency === 'all' || (order.saleCurrency ?? 'USD') === currency) &&
      (purchaseAsset === 'all' ||
        order.lineSummaries?.some((line) => (line.purchaseAsset ?? 'USD') === purchaseAsset)),
  );
  const completedCount = filtered.filter((o) => o.status === 'Completed').length;
  const pendingCount = filtered.filter(
    (o) => o.status !== 'Completed' && o.status !== 'Cancelled',
  ).length;
  const totalSales = (['USD', 'EGP'] as const).map((unit) => ({
    currency: unit,
    total: filtered
      .filter((order) => order.status !== 'Cancelled' && (order.saleCurrency ?? 'USD') === unit)
      .reduce((sum, order) => sum.plus(order.totalSellPrice), parseMoney('0'))
      .toFixed(2),
  }));
  const activeOrders = filtered.filter((order) => order.status !== 'Cancelled');
  const totalCostUsd = activeOrders.reduce(
    (sum, order) => sum.plus(order.costUsdSnapshot ?? '0'),
    parseMoney('0'),
  );
  const totalProfitUsd = activeOrders.reduce(
    (sum, order) => sum.plus(order.tradingProfitUsd ?? '0'),
    parseMoney('0'),
  );
  const today = localCalendarDate();
  const dayTitle = new Intl.DateTimeFormat(i18n.language, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${day}T12:00:00`));

  return (
    <section className="mx-auto max-w-6xl">
      <PageHeader
        title={t(kind === 'TopUp' ? 'commerce.topUpOrders' : 'commerce.cardSales')}
        icon={kind === 'TopUp' ? Zap : ShoppingBag}
      />
      <div className="flex justify-center w-full my-6">
        <Button asChild className="mx-auto w-full max-w-sm">
          <Link to={orderCreatePath(kind)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t(kind === 'TopUp' ? 'commerce.newTopUp' : 'commerce.newCardSale')}
          </Link>
        </Button>
      </div>
      <div className="mb-5 text-center rounded-2xl border border-purple-500/30 bg-[#10172a] p-4 shadow-[0_0_18px_rgba(147,51,234,0.12)]">
        <p className="flex items-center justify-center gap-2 text-sm font-semibold text-purple-300">
          <CalendarDays className="h-4 w-4" aria-hidden="true" />
          {t('commerce.ordersForDay')}
        </p>
        <h2 className="mt-1 text-xl w-full font-extrabold text-white sm:text-2xl">{dayTitle}</h2>
        <div className="mt-4 w-full flex flex-wrap items-center gap-2">
          <div className="flex w-full gap-4">
            <Button
              variant="secondary"
              className="w-full"
              onClick={() => setDay(shiftOrderDay(day, -1))}
            >
              <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              {t('common.prev')}
            </Button>
            <Button
              variant="secondary"
              className="w-full"
              disabled={day >= today}
              onClick={() => setDay(shiftOrderDay(day, 1))}
            >
              {t('common.next')}
              <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
            </Button>
          </div>
          <label className="ms-auto w-full text-nowrap flex items-center gap-2 text-sm text-slate-300">
            {t('commerce.chooseDay')}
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
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
        <div className="stat-card stat-card-emerald flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-emerald-300/90">
                {t('commerce.completedOrders')}
              </p>
              <p className="mt-1.5 sm:mt-2 text-xl sm:text-3xl font-black text-[#00e676] tabular-nums">
                {completedCount}
              </p>
            </div>
            <OrdersBox3D className="h-10 w-10 sm:h-16 sm:w-16 shrink-0" />
          </div>
        </div>

        <div className="stat-card stat-card-amber flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-amber-300/90">
                {t('commerce.pendingOrders')}
              </p>
              <p className="mt-1.5 sm:mt-2 text-xl sm:text-3xl font-black text-amber-400 tabular-nums">
                {pendingCount}
              </p>
            </div>
            <YieldPercent3D className="h-10 w-10 sm:h-16 sm:w-16 shrink-0" />
          </div>
        </div>

        <div className="stat-card stat-card-purple flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-purple-300/90">
                {t('commerce.grossSales', { defaultValue: 'Gross sales' })}
              </p>
              {totalSales.map((amount) => (
                <p
                  key={amount.currency}
                  className="mt-1 text-sm sm:text-xl font-black text-white tabular-nums"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <CurrencyIcon
                      currency={amount.currency}
                      className="h-3.5 w-3.5 sm:h-4 sm:w-4"
                    />
                    {formatAmount(amount.total)}{' '}
                    <span className="text-[10px] sm:text-xs text-purple-400 font-bold">
                      {amount.currency}
                    </span>
                  </span>
                </p>
              ))}
            </div>
            <TotalCapital3D className="h-10 w-10 sm:h-16 sm:w-16 shrink-0" />
          </div>
        </div>

        <div className="stat-card stat-card-sky flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-sky-300/90">
                {t('commerce.purchaseCost', { defaultValue: 'Purchase cost' })}
              </p>
              <p className="mt-1.5 sm:mt-2 text-base sm:text-2xl font-black text-cyan-300 tabular-nums">
                {formatAmount(totalCostUsd.toFixed(4))}{' '}
                <span className="text-[10px] sm:text-xs font-bold text-slate-400">USD</span>
              </p>
            </div>
            <InventoryCrate3D className="h-10 w-10 sm:h-16 sm:w-16 shrink-0" />
          </div>
        </div>

        <div
          className={
            'stat-card flex flex-col justify-between col-span-2 lg:col-span-1 ' +
            (totalProfitUsd.isNegative() ? 'stat-card-rose' : 'stat-card-emerald')
          }
        >
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-slate-300/90">
                {t('commerce.tradingProfitLoss', { defaultValue: 'Trading profit / loss' })}
              </p>
              <p
                className={
                  'mt-1.5 sm:mt-2 text-base sm:text-2xl font-black tabular-nums ' +
                  (totalProfitUsd.isNegative() ? 'text-rose-400' : 'text-[#00e676]')
                }
              >
                {formatAmount(totalProfitUsd.toFixed(4))}{' '}
                <span className="text-[10px] sm:text-xs font-bold text-slate-400">USD</span>
              </p>
            </div>
            {totalProfitUsd.isNegative() ? (
              <DailyProfit3D className="h-10 w-10 sm:h-16 sm:w-16 shrink-0" />
            ) : (
              <ProfitGrowth3D className="h-10 w-10 sm:h-16 sm:w-16 shrink-0" />
            )}
          </div>
        </div>
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="flex shrink-0 w-full items-center gap-2">
          <select
            className="field w-36"
            aria-label={t('commerce.saleCurrency', { defaultValue: 'Sale currency' })}
            value={currency}
            onChange={(event) => setCurrency(event.target.value)}
          >
            <option value="all">
              {t('commerce.saleCurrency', { defaultValue: 'All currencies' })}
            </option>
            <option value="USD">USD</option>
            <option value="EGP">EGP</option>
          </select>
          <select
            className="field w-44"
            aria-label={t('commerce.purchaseCurrency', { defaultValue: 'Purchase currency' })}
            value={purchaseAsset}
            onChange={(event) => setPurchaseAsset(event.target.value)}
          >
            <option value="all">
              {t('commerce.purchaseCurrency', { defaultValue: 'All purchase currencies' })}
            </option>
            <option value="CNY">{currencyLabel('CNY', t)}</option>
            <option value="HUAWEI">
              {t('commerce.points', { defaultValue: 'Huawei points' })}
            </option>
            <option value="USD">{t('commerce.visa', { defaultValue: 'Visa' })}</option>
          </select>
        </div>
        <select
          className="field sm:w-44"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          aria-label={t('trade.status')}
        >
          <option value="all">{t('common.all')}</option>
          {['Completed', 'PartiallyPaid', 'PartiallyReturned', 'Returned', 'Cancelled'].map(
            (item) => (
              <option key={item} value={item}>
                {statusLabel(t, item)}
              </option>
            ),
          )}
        </select>
        <button
          type="button"
          aria-pressed={awaitingExport}
          onClick={() => setAwaitingExport((value) => !value)}
          className={`rounded-full px-3 py-2 text-sm font-bold ${
            awaitingExport
              ? 'bg-[rgba(245,158,11,0.2)] text-[#FBBF24]'
              : 'bg-slate-800 text-slate-300'
          }`}
        >
          {t('commerce.awaitingExportFilter')}
        </button>
      </div>
      {orders.isLoading ? (
        <ListSkeleton />
      ) : orders.isError ? (
        <p role="alert" className="text-destructive">
          {t('common.error')}
        </p>
      ) : filtered.length === 0 ? (
        <EmptyState title={t('orders.empty')} body={t('orders.emptyHint')} icon={ShoppingBag} />
      ) : (
        <>
          <OrdersTable
            orders={filtered}
            kind={kind}
            onEdit={setEditingId}
            onCancel={(id) => cancel.mutateAsync(id)}
            cancelPending={cancel.isPending}
          />
          <MobileOrderCards
            orders={filtered}
            kind={kind}
            onEdit={setEditingId}
            onCancel={(id) => cancel.mutateAsync(id)}
            cancelPending={cancel.isPending}
          />
        </>
      )}
      {editingId ? (
        <OrderEditModal
          orderId={editingId}
          open
          onOpenChange={(open) => {
            if (!open) setEditingId(null);
          }}
        />
      ) : null}
    </section>
  );
}
