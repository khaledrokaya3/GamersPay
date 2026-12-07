import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Copy, CreditCard, Download } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { parseMoney } from '../../contract/money';
import { api, apiText } from '../../shared/api/client';
import { invalidateFinancialQueries } from '../../shared/api/invalidate-financial';
import {
  financialDateForDay,
  localCalendarDate,
  formatAmount,
  currencyLabel,
} from '../../shared/lib/format';
import { notifySuccess, startToast } from '../../shared/ui/notify';
import { Button } from '../../shared/ui/button';
import { ConfirmButton } from '../../shared/ui/confirm';
import { Pager } from '../../shared/ui/data-list';
import { Modal } from '../../shared/ui/modal';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';
import { StatusBadge } from '../../shared/ui/status';
import { catalogForOrderKind, orderDetailPath } from './order-flow';
import { OrderEditModal } from './OrderEditModal';
import { CatalogPicker } from '../catalog/CatalogPicker';
import type { CatalogTreeDto } from '../../contract/commerce';
import type { OrderEditHistory } from '../../contract/order-edit';

interface OrderPin {
  id: string;
  code: string;
  costSnapshot: string;
  wasReturned: boolean;
  returnedAt: string | null;
  status: string;
  // One-off ("Others") lines have no catalog product: their pins come from
  // typed codes, the subcategory snapshot is NULL and the catalog names are
  // NULL, so all three display names can genuinely be null.
  product: string | null;
  game: string | null;
  subcategory: string | null;
}

interface OrderDetail {
  id: string;
  number: number;
  date?: string;
  customerName: string | null;
  saleCurrency?: 'USD' | 'EGP';
  accountingVersion?: number;
  costUsdSnapshot?: string | null;
  downloadableCodeCount?: number;
  totalSellPrice: string;
  paidAmount: string;
  refundedAmount: string;
  status: string;
  profit: string;
  totalCost: string;
  pinPage: number;
  pinPageSize: number;
  pinTotal: number;
  payments?: {
    id: string;
    amount: string;
    refundedAmount: string;
    effectiveAmount: string;
    date: string;
    note: string | null;
  }[];
  editHistory?: OrderEditHistory[];
  lines: {
    id: string;
    productId: string | null;
    source: string;
    quantity: number;
    returnedQuantity: number;
    gameId: string | null;
    gameNameEn: string | null;
    gameNameAr: string | null;
    subcategoryNameEn: string | null;
    subcategoryNameAr: string | null;
    productNameEn: string | null;
    productNameAr: string | null;
    inAirCodeCount?: number;
    inAirCodes?: { codeHash: string; masked: string; unitCostUsd: string }[];
    codeExports?: {
      status: string;
      count: number;
      totalCostUsd: string;
      exportedAt: string | null;
      destinationLabel: string | null;
      exportBatchId: string | null;
      destinationOrderId: string | null;
    }[];
    gameNameSnapshot?: string | null;
    subcategoryNameSnapshot?: string | null;
    productNameSnapshot?: string | null;
    purchaseAssetSnapshot?: string | null;
    nativeUnitsTotal?: string | null;
    nativeUnitCostSnapshot?: string | null;
    lineCostUsdSnapshot?: string | null;
    externalCodes?: string[];
    pins: Omit<OrderPin, 'product' | 'game' | 'subcategory'>[];
  }[];
}

export function OrderDetailPage() {
  const { t, i18n } = useTranslation();
  const { orderId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [productFilter, setProductFilter] = useState('all');
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(localCalendarDate());
  const [paymentNote, setPaymentNote] = useState('');
  const cancellationId = useRef(crypto.randomUUID());
  const paymentSubmission = useRef<{
    key: string;
    body: { amount: string; date: string; note: string | null; operationId: string };
  } | null>(null);
  useEffect(() => {
    cancellationId.current = crypto.randomUUID();
  }, [orderId]);
  useEffect(() => {
    paymentSubmission.current = null;
  }, [orderId, paymentAmount, paymentDate, paymentNote]);
  const pageSize = 10;
  const order = useQuery({
    queryKey: ['order', orderId, page, pageSize, productFilter],
    queryFn: () =>
      api<OrderDetail>(
        `/orders/${orderId}?page=${page}${productFilter === 'all' ? '' : `&productId=${encodeURIComponent(productFilter)}`}`,
      ),
    enabled: Boolean(orderId),
  });
  const data = order.data;
  const pins = useMemo<OrderPin[]>(
    () =>
      (data?.lines ?? []).flatMap((line) =>
        line.pins.map((pin) => ({
          ...pin,
          game:
            line.gameNameSnapshot || (i18n.language === 'ar' ? line.gameNameAr : line.gameNameEn),
          subcategory:
            line.subcategoryNameSnapshot ||
            (i18n.language === 'ar' ? line.subcategoryNameAr : line.subcategoryNameEn),
          product:
            line.productNameSnapshot ||
            (i18n.language === 'ar' ? line.productNameAr : line.productNameEn),
        })),
      ),
    [data, i18n.language],
  );
  const productOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const line of data?.lines ?? []) {
      if (!line.productId) continue;
      const game =
        line.gameNameSnapshot || (i18n.language === 'ar' ? line.gameNameAr : line.gameNameEn);
      const subcategory =
        line.subcategoryNameSnapshot ||
        (i18n.language === 'ar' ? line.subcategoryNameAr : line.subcategoryNameEn);
      const product =
        line.productNameSnapshot ||
        (i18n.language === 'ar' ? line.productNameAr : line.productNameEn);
      options.set(line.productId, `${game} / ${subcategory} / ${product}`);
    }
    return [...options.entries()].map(([id, name]) => ({ id, name }));
  }, [data?.lines, i18n.language]);
  const totalPins = data?.pinTotal ?? 0;
  const externalCards = (data?.lines ?? [])
    .filter((line) => productFilter === 'all' || line.productId === productFilter)
    .flatMap((line) =>
      (line.externalCodes ?? []).map((code, index) => ({
        id: `${line.id}-${index}`,
        code,
        product: productOptions.find((product) => product.id === line.productId)?.name ?? '',
      })),
    );
  const downloadableCount = data?.downloadableCodeCount ?? totalPins;
  const pages = Math.max(1, Math.ceil(totalPins / pageSize));
  const currency = data?.saleCurrency ?? 'USD';
  const isTopUpOrder = (data?.lines ?? []).some((line) => line.source === 'TopUp');
  const balance = data ? parseMoney(data.totalSellPrice).minus(data.paidAmount).toFixed(2) : '0.00';
  const paymentValid =
    /^\d+(\.\d{1,2})?$/.test(paymentAmount) &&
    parseMoney(paymentAmount).greaterThan(0) &&
    parseMoney(paymentAmount).lessThanOrEqualTo(balance) &&
    Boolean(paymentDate);
  const cancel = useMutation({
    mutationFn: () =>
      api(`/orders/${orderId}/cancel`, {
        method: 'POST',
        body: { operationId: cancellationId.current },
      }),
    onMutate: () => startToast(t('toast.cancelling')),
    onSuccess: async (_data, _vars, note) => {
      note.succeed(t('toast.cancelled'));
      await invalidateFinancialQueries();
    },
    onError: (error, _vars, note) => note?.fail(error),
  });
  const payment = useMutation({
    mutationFn: () => {
      const key = JSON.stringify({
        orderId,
        amount: paymentAmount,
        date: paymentDate,
        note: paymentNote,
      });
      if (paymentSubmission.current?.key !== key)
        paymentSubmission.current = {
          key,
          body: {
            amount: paymentAmount,
            date: financialDateForDay(paymentDate),
            note: paymentNote.trim() || null,
            operationId: crypto.randomUUID(),
          },
        };
      return api(`/orders/${orderId}/payments`, {
        method: 'POST',
        body: paymentSubmission.current.body,
      });
    },
    onMutate: () => startToast(t('commerce.paymentSaving', { defaultValue: 'Recording payment…' })),
    onSuccess: async (_data, _vars, note) => {
      note.succeed(t('commerce.paymentSaved', { defaultValue: 'Payment recorded' }));
      setPaymentAmount('');
      setPaymentNote('');
      paymentSubmission.current = null;
      await invalidateFinancialQueries();
    },
    onError: (error, _vars, note) => note?.fail(error),
  });
  const download = useMutation({
    mutationFn: async () => {
      const text = await apiText(`/orders/${orderId}/download`, {
        productId: productFilter === 'all' ? null : productFilter,
      });
      if (text.trim() && data) downloadText(text, `order#${data.number}.txt`);
    },
    onMutate: () => startToast(t('commerce.downloading', { defaultValue: 'Preparing download…' })),
    onSuccess: (_data, _vars, note) => {
      setDownloadOpen(false);
      note.succeed(t('toast.downloaded'));
    },
    onError: (error, _vars, note) => note?.fail(error),
  });
  const copy = useMutation({
    mutationFn: (code: string) => navigator.clipboard.writeText(code),
    onSuccess: () => notifySuccess(t('commerce.codeCopied', { defaultValue: 'Code copied' })),
  });

  // Task 7 §17: cancelled one-off codes — export selection + stock target.
  const [poolDialog, setPoolDialog] = useState<{
    lineId: string;
    mode: 'stock' | 'order';
    selected: string[];
    step: 'select' | 'target';
    selection: { gameId: string; subcategoryId: string; productId: string };
    unitCostAll: string;
    operationId: string;
  } | null>(null);
  const poolLine = poolDialog
    ? (data?.lines ?? []).find((line) => line.id === poolDialog.lineId)
    : undefined;
  const catalogTree = useQuery({
    queryKey: ['catalog'],
    queryFn: () => api<CatalogTreeDto>('/catalog/tree'),
    enabled: poolDialog?.step === 'target',
  });
  const exportStock = useMutation({
    mutationFn: (body: {
      operationId: string;
      lineId: string;
      codeHashes: string[];
      productId: string;
      unitCost: string | null;
    }) => api(`/orders/${orderId}/export-codes-to-stock`, { method: 'POST', body }),
    onMutate: () => startToast(t('commerce.exporting', { defaultValue: 'Exporting codes…' })),
    onSuccess: async (_data, _vars, note) => {
      note.succeed(t('commerce.exported', { defaultValue: 'Codes exported to stock' }));
      setPoolDialog(null);
      await invalidateFinancialQueries();
    },
    onError: (error, _vars, note) => note?.fail(error),
  });

  function openPoolDialog(line: OrderDetail['lines'][number], mode: 'stock' | 'order') {
    setPoolDialog({
      lineId: line.id,
      mode,
      selected: (line.inAirCodes ?? []).map((code) => code.codeHash),
      step: 'select',
      selection: { gameId: '', subcategoryId: '', productId: '' },
      unitCostAll: '',
      operationId: crypto.randomUUID(),
    });
  }

  function confirmPoolSelection() {
    if (!poolDialog || !poolLine || !data) return;
    if (poolDialog.mode === 'order') {
      const chosen = (poolLine.inAirCodes ?? []).filter((code) =>
        poolDialog.selected.includes(code.codeHash),
      );
      const total = chosen.reduce((sum, code) => sum + Number(code.unitCostUsd), 0);
      sessionStorage.setItem(
        'oneoff-claim',
        JSON.stringify({
          sourceLineId: poolLine.id,
          codeHashes: poolDialog.selected,
          name: poolLine.productNameSnapshot || poolLine.productNameEn || '',
          unitCostUsd: chosen.length ? (total / chosen.length).toFixed(4) : '',
          sourceOrderNumber: data.number,
        }),
      );
      setPoolDialog(null);
      navigate('/cards/new?claim=1');
      return;
    }
    setPoolDialog({ ...poolDialog, step: 'target' });
  }

  const kind = data?.lines.some((line) => line.source === 'TopUp') ? 'TopUp' : 'Cards';
  const canonicalPath = data ? orderDetailPath(kind, data.id) : null;
  if (canonicalPath && location.pathname !== canonicalPath)
    return <Navigate to={canonicalPath} replace />;
  if (order.isLoading) return <ListSkeleton rows={5} />;
  if (order.isError || !data)
    return (
      <section className="mx-auto max-w-6xl">
        <PageHeader title={t('orders.title')} icon={ArrowLeft} />
        <p role="alert" className="text-sm text-destructive">
          {t('common.error')}
        </p>
      </section>
    );

  return (
    <section className="mx-auto max-w-6xl">
      <PageHeader title={`#${data.number}`} />
      <div className="mb-4 overflow-hidden rounded-2xl border border-slate-700/80 bg-[#0b1222]/95 p-5 shadow-[0_0_24px_rgba(15,23,42,0.42)]">
        <div className="mb-4 flex flex-col gap-2 border-b border-slate-800/90 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-xl font-black text-white">#{data.number}</p>
            <p className="mt-1 truncate text-sm font-semibold text-slate-300">
              {data.customerName || t('commerce.anonymous', { defaultValue: 'Anonymous customer' })}
            </p>
            <p className="text-xs text-slate-400 tabular-nums">{data.date?.slice(0, 10) ?? '—'}</p>
          </div>
          <StatusBadge status={data.status} />
        </div>
        <dl className="grid grid-cols-2 gap-3 border-t border-slate-800/80 pt-4 text-sm sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <dt className="text-xs text-slate-400">{t('trade.sellPrice')}</dt>
            <dd className="tabular-nums font-bold">
              {formatAmount(data.totalSellPrice)} {currency}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">{t('trade.paid')}</dt>
            <dd className="tabular-nums font-semibold text-emerald-400">
              {data.status === 'Cancelled'
                ? '—'
                : `${formatAmount(data.paidAmount)} ${currency}`}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">
              {t('commerce.purchaseCost', { defaultValue: 'Purchase cost' })}
            </dt>
            <dd className="tabular-nums text-rose-400">
              {formatAmount(data.costUsdSnapshot ?? data.totalCost)} USD
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">
              {t('commerce.tradingProfitLoss', { defaultValue: 'Trading profit / loss' })}
            </dt>
            <dd
              className={`tabular-nums font-bold ${
                parseMoney(data.profit).isNegative() ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {data.status === 'Cancelled' ? '—' : `${formatAmount(data.profit)} USD`}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">
              {t('commerce.remainder', { defaultValue: 'Remaining debt' })}
            </dt>
            <dd className="tabular-nums">
              {data.status === 'Cancelled' ? '0' : formatAmount(balance)} {currency}
            </dd>
          </div>
        </dl>
        {Number(data.refundedAmount) > 0 ? (
          <p className="mt-3 text-xs text-slate-400">
            {t('commerce.legacyRefund', { defaultValue: 'Historical refund' })}:{' '}
            {formatAmount(data.refundedAmount)} {currency}
          </p>
        ) : null}
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {data.lines.map((line) => (
            <div
              key={line.id}
              className="rounded-2xl border border-indigo-400/20 bg-gradient-to-br from-indigo-950/50 via-[#090e1c] to-purple-950/30 p-4 text-sm shadow-[0_0_18px_rgba(99,102,241,0.12)]"
            >
              <div className="mb-3 flex items-center justify-between gap-3">
                <span className="text-[10px] font-black uppercase tracking-[0.18em] text-indigo-300">
                  Product selection
                </span>
                <span className="rounded-full border border-purple-400/30 bg-purple-950/60 px-2.5 py-1 text-[11px] font-bold text-purple-200">
                  × {line.quantity}
                </span>
              </div>
              <dl className="grid gap-2">
                <div>
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Game
                  </dt>
                  <dd className="mt-0.5 truncate text-base font-black text-white">
                    {line.gameNameSnapshot || line.gameNameEn}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Subgame
                  </dt>
                  <dd className="mt-0.5 truncate font-semibold text-indigo-200">
                    {line.subcategoryNameSnapshot || line.subcategoryNameEn}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Product
                  </dt>
                  <dd className="mt-0.5 truncate font-semibold text-purple-200">
                    {line.productNameSnapshot || line.productNameEn}
                  </dd>
                </div>
              </dl>
              <p className="mt-3 border-t border-slate-800/80 pt-2 text-xs text-slate-400">
                {line.source === 'TopUp'
                  ? t('commerce.topUp', { defaultValue: 'Top up' })
                  : t(line.source === 'Stock' ? 'trade.sourceStock' : 'trade.sourceExternal')}
              </p>
              {line.nativeUnitsTotal != null && line.source !== 'Stock' ? (
                <p className="mt-1 text-xs text-slate-400">
                  {formatAmount(line.nativeUnitsTotal)}{' '}
                  {line.purchaseAssetSnapshot === 'HUAWEI'
                    ? t('commerce.points')
                    : currencyLabel(line.purchaseAssetSnapshot ?? 'USD', t)}{' '}
                  · {formatAmount(line.lineCostUsdSnapshot)} USD
                </p>
              ) : null}
              {line.returnedQuantity > 0 ? (
                <p className="mt-1 text-xs text-amber-400">
                  {t('commerce.legacyReturned', { defaultValue: 'Historically returned quantity' })}
                  : {line.returnedQuantity}
                </p>
              ) : null}
              {data.status === 'Cancelled' &&
              line.productId === null &&
              line.source === 'External' &&
              ((line.inAirCodeCount ?? 0) > 0 || (line.codeExports?.length ?? 0) > 0) ? (
                <div className="mt-3 border-t border-slate-800/80 pt-2">
                  {(line.inAirCodeCount ?? 0) > 0 ? (
                    <>
                      <p className="text-xs font-bold text-amber-300">
                        {t('commerce.awaitingExport')} · {line.inAirCodeCount}
                      </p>
                      <ul className="mt-1 grid gap-1">
                        {(line.inAirCodes ?? []).map((code) => (
                          <li key={code.codeHash} className="font-mono text-xs text-slate-300">
                            {code.masked} · {formatAmount(code.unitCostUsd)} USD
                          </li>
                        ))}
                      </ul>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Button
                          variant="secondary"
                          onClick={() => openPoolDialog(line, 'stock')}
                        >
                          {t('commerce.exportToStock')}
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() => openPoolDialog(line, 'order')}
                        >
                          {t('commerce.useInNewOrder')}
                        </Button>
                      </div>
                    </>
                  ) : null}
                  {(line.codeExports ?? []).map((entry, index) => (
                    <p key={index} className="mt-1 text-xs text-slate-400">
                      {entry.status === 'ExportedStock'
                        ? t('commerce.exportedToStock')
                        : t('commerce.exportedToOrder')}{' '}
                      · {entry.count} · {formatAmount(entry.totalCostUsd)} USD
                      {entry.destinationLabel ? ` · ${entry.destinationLabel}` : ''}
                      {entry.exportedAt ? ` · ${entry.exportedAt.slice(0, 10)}` : ''}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        {!isTopUpOrder ? (
          <div className="min-w-0">
            <div className="panel mb-3 flex flex-col gap-2 sm:flex-row">
              <select
                className="field min-w-0 flex-1"
                value={productFilter}
                onChange={(event) => {
                  setPage(1);
                  setProductFilter(event.target.value);
                }}
                aria-label={t('trade.productFilter')}
              >
                <option value="all">{t('trade.allProducts')}</option>
                {productOptions.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                  </option>
                ))}
              </select>
              <Button
                variant="secondary"
                onClick={() => setDownloadOpen(true)}
                disabled={
                  data.status === 'Cancelled' || downloadableCount === 0 || download.isPending
                }
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                {t('trade.download')}
              </Button>
            </div>
            {totalPins === 0 && externalCards.length === 0 ? (
              <EmptyState
                title={t('commerce.noCards', { defaultValue: 'No cards to display' })}
                body={
                  data.lines.some((line) => line.source === 'TopUp')
                    ? t('commerce.noCardsHint', {
                        defaultValue: 'Top-up orders have no card codes.',
                      })
                    : t('commerce.noExternalCardsHint', {
                        defaultValue: 'No card codes were saved with this sale.',
                      })
                }
                icon={CreditCard}
              />
            ) : totalPins > 0 ? (
              <ul className="grid gap-2 sm:grid-cols-2">
                {pins.map((pin) => (
                  <li key={pin.id} className="panel flex min-w-0 items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-all font-mono text-sm leading-5 text-slate-100">
                        {pin.code}
                      </p>
                      <p className="mt-1 text-xs text-slate-400">
                        {pin.product ?? '—'} · {formatAmount(pin.costSnapshot)} USD
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t('commerce.copyCode', { defaultValue: 'Copy code' })}
                      onClick={() => copy.mutate(pin.code)}
                    >
                      <Copy className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <StatusBadge status={pin.returnedAt ? 'Returned' : pin.status} />
                  </li>
                ))}
              </ul>
            ) : null}
            {externalCards.length > 0 ? (
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {externalCards.map((card) => (
                  <li key={card.id} className="panel flex min-w-0 items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-all font-mono text-sm leading-5 text-slate-100">
                        {card.code}
                      </p>
                      <p className="mt-1 text-xs text-slate-400">
                        {card.product} · {t('trade.sourceExternal')}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t('commerce.copyCode', { defaultValue: 'Copy code' })}
                      onClick={() => copy.mutate(card.code)}
                    >
                      <Copy className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            {copy.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {t('common.error')}
              </p>
            ) : null}
            {totalPins > 0 ? (
              <Pager
                page={Math.min(page, pages)}
                pages={pages}
                total={totalPins}
                onPage={setPage}
              />
            ) : null}
          </div>
        ) : null}
        <aside className="grid content-start gap-3">
          <div className="panel">
            {data.accountingVersion === 2 &&
            ['Completed', 'PartiallyPaid'].includes(data.status) ? (
              <Button
                className="mb-3"
                variant="secondary"
                disabled={cancel.isPending || payment.isPending}
                onClick={() => setEditOpen(true)}
              >
                {t('common.edit')}
              </Button>
            ) : null}
            <ConfirmButton
              label={t('trade.cancelOrder')}
              title={t('commerce.cancelTitle', { defaultValue: 'Confirm cancel' })}
              body={t('commerce.cancelEffects', {
                defaultValue:
                  'Cancel this order and correct its recorded payments, expenses and conversions automatically. Consumed wallet units and stock are restored; earlier wallet purchases and stock imports remain recorded.',
              })}
              disabled={
                cancel.isPending ||
                payment.isPending ||
                (data.status !== 'Completed' && data.status !== 'PartiallyPaid')
              }
              onConfirm={() => cancel.mutate()}
            />
          </div>
          {data.status === 'PartiallyPaid' ? (
            <fieldset
              disabled={payment.isPending || cancel.isPending}
              className="panel grid min-w-0 gap-3"
            >
              <p className="text-sm font-bold">
                {t('commerce.recordPayment', { defaultValue: 'Record payment' })} · {currency}
              </p>
              <label className="grid gap-1 text-sm">
                {t('trade.paid')}
                <input
                  className="field"
                  inputMode="decimal"
                  value={paymentAmount}
                  onChange={(event) => setPaymentAmount(event.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm">
                {t('ledger.date')}
                <input
                  className="field"
                  type="date"
                  value={paymentDate}
                  onChange={(event) => setPaymentDate(event.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm">
                {t('commerce.paymentNote', { defaultValue: 'Note (optional)' })}
                <input
                  className="field"
                  value={paymentNote}
                  maxLength={2000}
                  onChange={(event) => setPaymentNote(event.target.value)}
                />
              </label>
              <Button
                disabled={!paymentValid || payment.isPending}
                onClick={() => payment.mutate()}
              >
                {t('common.save')}
              </Button>
            </fieldset>
          ) : null}
          {data.payments?.length ? (
            <div className="panel grid gap-2">
              <p className="text-sm font-bold">
                {t('commerce.paymentHistory', { defaultValue: 'Payment history' })}
              </p>
              {data.payments.map((record) => (
                <div key={record.id} className="border-t border-slate-800 pt-2 text-sm">
                  <p>
                    {formatAmount(record.amount)} {currency} · {record.date.slice(0, 10)}
                  </p>
                  {record.note ? (
                    <p className="break-words text-xs text-slate-400">{record.note}</p>
                  ) : null}
                  {Number(record.refundedAmount) > 0 ? (
                    <p className="text-xs text-amber-300">
                      {t('orderEdit.paymentRefund', {
                        refunded: formatAmount(record.refundedAmount),
                        retained: formatAmount(record.effectiveAmount),
                        currency,
                      })}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
          {data.editHistory?.length ? (
            <div className="panel grid gap-2">
              <h2 className="text-sm font-bold">{t('orderEdit.history')}</h2>
              {data.editHistory.map((edit) => (
                <div key={edit.id} className="border-t border-slate-800 pt-2 text-sm">
                  <p>{new Date(edit.date).toLocaleString(i18n.language)}</p>
                  <p>
                    {t('orderEdit.customerTotal')}: {formatAmount(edit.beforeTotal)} →{' '}
                    {formatAmount(edit.afterTotal)} {currency}
                  </p>
                  <p>
                    {t('commerce.purchaseCost')}: {formatAmount(edit.beforeCost)} →{' '}
                    {formatAmount(edit.afterCost)} USD
                  </p>
                  {Number(edit.additionalPayment) > 0 ? (
                    <p>
                      {t('orderEdit.additionalPayment')}: {formatAmount(edit.additionalPayment)}{' '}
                      {currency}
                    </p>
                  ) : null}
                  {Number(edit.refund) > 0 ? (
                    <p>
                      {t('orderEdit.refund')}: {formatAmount(edit.refund)} {currency}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </aside>
      </div>
      <Modal open={downloadOpen} onOpenChange={setDownloadOpen} title={t('trade.download')}>
        <p className="text-sm">{t('trade.downloadAllConfirm', { count: downloadableCount })}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button disabled={download.isPending} onClick={() => download.mutate()}>
            <Download className="h-4 w-4" aria-hidden="true" />
            {t('common.confirm')}
          </Button>
          <Button variant="secondary" onClick={() => setDownloadOpen(false)}>
            {t('common.cancel')}
          </Button>
        </div>
      </Modal>
      <Modal
        open={poolDialog !== null && poolDialog.step === 'select'}
        onOpenChange={(open) => {
          if (!open) setPoolDialog(null);
        }}
        title={
          poolDialog?.mode === 'stock'
            ? t('commerce.exportToStock')
            : t('commerce.useInNewOrder')
        }
      >
        {poolDialog && poolLine ? (
          <div className="grid gap-3">
            <p className="text-sm text-slate-400">
              {poolDialog.mode === 'order'
                ? t('commerce.selectCodesForNewOrder', {
                    defaultValue: 'Select the codes to use in the new order.',
                  })
                : t('commerce.selectCodesToExport', {
                    defaultValue: 'Select the codes to export.',
                  })}
            </p>
            <ul className="grid gap-1">
              {(poolLine.inAirCodes ?? []).map((code) => (
                <li key={code.codeHash}>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={poolDialog.selected.includes(code.codeHash)}
                      onChange={(event) =>
                        setPoolDialog({
                          ...poolDialog,
                          selected: event.target.checked
                            ? [...poolDialog.selected, code.codeHash]
                            : poolDialog.selected.filter((hash) => hash !== code.codeHash),
                        })
                      }
                    />
                    <span className="font-mono">{code.masked}</span>
                    <span className="text-slate-400">{formatAmount(code.unitCostUsd)} USD</span>
                  </label>
                </li>
              ))}
            </ul>
            <p className="text-sm">
              {t('commerce.exportTotal', { defaultValue: 'Total' })}:{' '}
              {formatAmount(
                (poolLine.inAirCodes ?? [])
                  .filter((code) => poolDialog.selected.includes(code.codeHash))
                  .reduce((sum, code) => sum + Number(code.unitCostUsd), 0)
                  .toFixed(4),
              )}{' '}
              USD
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={
                  poolDialog.selected.length === 0 ||
                  (poolLine.inAirCodes ?? [])
                    .filter((code) => poolDialog.selected.includes(code.codeHash))
                    .reduce((sum, code) => sum + Number(code.unitCostUsd), 0) <= 0
                }
                onClick={confirmPoolSelection}
              >
                {t('common.confirm')}
              </Button>
              <Button variant="secondary" onClick={() => setPoolDialog(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
      <Modal
        open={poolDialog !== null && poolDialog.step === 'target'}
        onOpenChange={(open) => {
          if (!open) setPoolDialog(null);
        }}
        title={t('commerce.exportToStock')}
      >
        {poolDialog && poolLine ? (
          <div className="grid gap-3">
            {catalogTree.data ? (
              <CatalogPicker
                tree={catalogForOrderKind(catalogTree.data, 'Cards')}
                mode={
                  !poolDialog.selection.gameId
                    ? 'game'
                    : !poolDialog.selection.subcategoryId
                      ? 'subcategory'
                      : 'product'
                }
                selection={poolDialog.selection}
                onChange={(selection) => setPoolDialog({ ...poolDialog, selection })}
              />
            ) : (
              <ListSkeleton rows={2} />
            )}
            <label className="grid gap-1 text-sm">
              {t('commerce.exportUnitCostAll', {
                defaultValue: 'Unit cost for all (optional override)',
              })}
              <input
                className="field"
                inputMode="decimal"
                value={poolDialog.unitCostAll}
                onChange={(event) =>
                  setPoolDialog({ ...poolDialog, unitCostAll: event.target.value })
                }
              />
            </label>
            <p className="text-sm">
              {t('commerce.exportTotal', { defaultValue: 'Total' })}:{' '}
              {formatAmount(
                poolDialog.unitCostAll
                  ? (Number(poolDialog.unitCostAll) * poolDialog.selected.length).toFixed(4)
                  : (poolLine.inAirCodes ?? [])
                      .filter((code) => poolDialog.selected.includes(code.codeHash))
                      .reduce((sum, code) => sum + Number(code.unitCostUsd), 0)
                      .toFixed(4),
              )}{' '}
              USD
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={
                  !poolDialog.selection.productId ||
                  exportStock.isPending ||
                  (poolDialog.unitCostAll
                    ? Number(poolDialog.unitCostAll) * poolDialog.selected.length
                    : (poolLine.inAirCodes ?? [])
                        .filter((code) => poolDialog.selected.includes(code.codeHash))
                        .reduce((sum, code) => sum + Number(code.unitCostUsd), 0)) <= 0
                }
                onClick={() =>
                  exportStock.mutate({
                    operationId: poolDialog.operationId,
                    lineId: poolDialog.lineId,
                    codeHashes: poolDialog.selected,
                    productId: poolDialog.selection.productId,
                    unitCost: poolDialog.unitCostAll || null,
                  })
                }
              >
                {t('common.confirm')}
              </Button>
              <Button variant="secondary" onClick={() => setPoolDialog(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
      {orderId ? (
        <OrderEditModal orderId={orderId} open={editOpen} onOpenChange={setEditOpen} />
      ) : null}
    </section>
  );
}

function downloadText(text: string, filename: string) {
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
