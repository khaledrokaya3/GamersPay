import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, Plus, Wallet } from 'lucide-react';
import {
  HuaweiLogo3D,
  YuanExchange3D,
  ConverterOrbit3D,
  ProfitGrowth3D,
  OrdersBox3D,
  TotalCapital3D,
} from '../../shared/ui/illustrations';
import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  Decimal,
  openingInputSchema,
  purchaseInputSchema,
  type OpeningInput,
  type PurchaseInput,
  type WalletEntryDto,
  type WalletEntryPageDto,
  type WalletSummaryDto,
} from '../../contract';
import { api, ApiClientError } from '../../shared/api/client';
import { invalidateFinancial } from '../../shared/api/invalidate-financial';
import { Button } from '../../shared/ui/button';
import { Pager } from '../../shared/ui/data-list';
import { Modal } from '../../shared/ui/modal';
import { errorText, notifySuccess } from '../../shared/ui/notify';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';
import { formatAmount, localCalendarDate, currencyLabel } from '../../shared/lib/format';
import { orderDayBounds, shiftOrderDay } from '../orders/order-flow';
import { WalletDayCards, WalletOrderDetails } from './WalletDayDetails';

export function walletAmount(value: string | null | undefined, locale: string): string {
  return formatAmount(value, locale);
}

function localDateTime(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

// Keep the exact command across an uncertain network result; editing becomes safe after rejection.
export function useFinancialCommand<T>(path: string, method = 'POST', onSuccess?: () => void) {
  const { t } = useTranslation();
  const attempt = useRef<{ operationId: string; payload: T } | null>(null);
  const [locked, setLocked] = useState(false);
  const mutation = useMutation({
    mutationFn: (payload: T) => {
      attempt.current ??= { operationId: crypto.randomUUID(), payload };
      setLocked(true);
      return api(path, {
        method,
        body: { ...attempt.current.payload, operationId: attempt.current.operationId },
      });
    },
    onSuccess: () => {
      attempt.current = null;
      setLocked(false);
      notifySuccess(t('toast.saved'));
      onSuccess?.();
      void invalidateFinancial();
    },
    onError: (error) => {
      if (error instanceof ApiClientError && error.status >= 400 && error.status < 500) {
        attempt.current = null;
        setLocked(false);
      }
    },
  });
  return { ...mutation, locked };
}

export function OpeningSetup({ summary }: { summary: WalletSummaryDto }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [huawei, setHuawei] = useState('0');
  const [huaweiRate, setHuaweiRate] = useState('');
  const [yuan, setYuan] = useState('0');
  const [yuanRate, setYuanRate] = useState('');
  const [egpOpening, setEgpOpening] = useState('0');
  const [confirmed, setConfirmed] = useState(false);
  const command = useFinancialCommand<Omit<OpeningInput, 'operationId'>>(
    '/wallets/opening',
    'POST',
    () => setOpen(false),
  );
  if (!summary.initializationRequired) return null;
  const input = {
    nativeWallets: [
      { asset: 'HUAWEI' as const, units: huawei, usdPerUnit: huaweiRate || null },
      { asset: 'CNY' as const, units: yuan, usdPerUnit: yuanRate || null },
    ],
    egpLots: [{ amount: egpOpening, incomeEligible: true }],
  };
  const valid = openingInputSchema.safeParse({ ...input, operationId: 'validation' }).success;
  const fields = [
    [t('commerce.opening.huawei', { defaultValue: 'Existing Huawei points' }), huawei, setHuawei],
    [
      t('commerce.opening.huaweiRate', { defaultValue: 'Huawei USD per point' }),
      huaweiRate,
      setHuaweiRate,
    ],
    [t('commerce.opening.yuan', { defaultValue: 'Existing Yuan' }), yuan, setYuan],
    [t('commerce.opening.yuanRate', { defaultValue: 'USD per Yuan' }), yuanRate, setYuanRate],
    [t('commerce.opening.egp', { defaultValue: 'Existing EGP' }), egpOpening, setEgpOpening],
  ] as const;
  return (
    <>
      <div className="panel mb-5 border-amber-500/40 space-y-3">
        <h2 className="font-bold text-amber-300">
          {t('commerce.opening.title', { defaultValue: 'Set up opening balances' })}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('commerce.opening.explanation', {
            defaultValue:
              'Enter holdings you already own once, even if all balances are zero. This creates no new purchase expense. Complete setup before recording purchases or payments.',
          })}
        </p>
        <Button onClick={() => setOpen(true)}>
          {t('commerce.opening.start', { defaultValue: 'Enter opening balances' })}
        </Button>
      </div>
      <Modal
        open={open}
        onOpenChange={(value) => !command.isPending && setOpen(value)}
        title={t('commerce.opening.title', { defaultValue: 'Set up opening balances' })}
      >
        <form
          className="space-y-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            if (valid && confirmed) command.mutate(input);
          }}
        >
          {fields.map(([label, value, setter]) => (
            <label key={label} className="block space-y-1 text-sm">
              <span>{label}</span>
              <input
                className="field"
                inputMode="decimal"
                value={value}
                disabled={command.locked}
                onChange={(event) => setter(event.target.value)}
                required={
                  label === fields[0][0] || label === fields[2][0] || label === fields[4][0]
                }
              />
            </label>
          ))}
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={command.locked}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>
              {t('commerce.opening.confirm', {
                defaultValue: 'I have checked these opening balances, including zero balances.',
              })}
            </span>
          </label>
          {command.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {errorText(command.error)}{' '}
              {command.locked
                ? t('commerce.retryExact', {
                    defaultValue: 'Retry to check the same operation safely.',
                  })
                : null}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!valid || !confirmed || command.isPending}>
              {command.locked ? t('common.retry') : t('common.save')}
            </Button>
            <Button variant="secondary" disabled={command.isPending} onClick={() => setOpen(false)}>
              {t('common.close')}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

export function WalletLedger({ asset }: { asset: 'HUAWEI' | 'CNY' | 'EGP' }) {
  const { t, i18n } = useTranslation();
  const [page, setPage] = useState(1);
  const [sign, setSign] = useState<'all' | 'positive' | 'negative'>('all');
  const [day, setDay] = useState(localCalendarDate),
    today = localCalendarDate(),
    bounds = orderDayBounds(day);
  const entries = useQuery({
    queryKey: ['wallet-entries', asset, sign, day, page, 20],
    queryFn: () =>
      api<WalletEntryPageDto>(
        `/wallets/${asset}/entries?${new URLSearchParams({ page: String(page), pageSize: '20', sign, from: bounds.from, to: bounds.to })}`,
      ),
  });
  const data = entries.data;
  const kindLabels: Record<string, string> = {
    CustomerPayment: t('commerce.CustomerPayment'),
    CustomerPaymentReversal: t('commerce.CustomerPaymentReversal'),
    CustomerRefund: t('commerce.CustomerRefund'),
    CustomerRefundReversal: t('commerce.CustomerRefundReversal'),
    OrderCost: t('commerce.OrderCost'),
    OrderCostAdjustment: t('orderEdit.costMovement'),
    OrderRefund: t('orderEdit.refundMovement'),
    InvestmentFunding: t('commerce.wallet.kind.InvestmentFunding'),
    InvestmentReturn: t('commerce.wallet.kind.InvestmentReturn'),
    InvestmentProfit: t('commerce.wallet.kind.InvestmentProfit'),
    Opening: t('commerce.wallet.kind.Opening', { defaultValue: 'Opening balance' }),
    Purchase: t('commerce.wallet.kind.Purchase', { defaultValue: 'Wallet purchase' }),
    Spend: t('commerce.wallet.kind.Spend', { defaultValue: 'Order spending' }),
    SaleReceipt: t('commerce.wallet.kind.SaleReceipt', { defaultValue: 'Customer EGP receipt' }),
    BotDeposit: t('commerce.wallet.kind.BotDeposit', { defaultValue: 'Bot EGP deposit' }),
    ManualIncome: t('commerce.wallet.kind.ManualIncome'),
    ManualIncomeReversal: t('commerce.wallet.kind.ManualIncomeReversal'),
    ConversionDebit: t('commerce.wallet.kind.ConversionDebit', { defaultValue: 'EGP conversion' }),
    ConversionCorrection: t('commerce.wallet.kind.ConversionCorrection', {
      defaultValue: 'Cancellation conversion correction',
    }),
    OrderReversal: t('commerce.wallet.kind.OrderReversal', { defaultValue: 'Order cancellation' }),
  };
  const movementType = (entry: WalletEntryDto): 'income' | 'expense' | 'info' => {
    if (entry.kind === 'Opening') return 'info';
    if (entry.usdEffect != null) {
      if (new Decimal(entry.usdEffect).gt(0)) return 'income';
      if (new Decimal(entry.usdEffect).lt(0)) return 'expense';
    }
    if (entry.units != null && !new Decimal(entry.units).isZero()) {
      if (new Decimal(entry.units).gt(0)) return 'income';
      if (new Decimal(entry.units).lt(0)) return 'expense';
    }
    if (
      [
        'SaleReceipt',
        'BotDeposit',
        'InvestmentProfit',
        'ManualIncome',
        'CustomerPayment',
        'CustomerRefundReversal',
      ].includes(entry.kind)
    )
      return 'income';
    if (
      [
        'Purchase',
        'Spend',
        'ConversionDebit',
        'InvestmentFunding',
        'OrderRefund',
        'OrderCost',
        'CustomerRefund',
        'CustomerPaymentReversal',
        'ManualIncomeReversal',
      ].includes(entry.kind)
    )
      return 'expense';
    return 'info';
  };
  const movementTypeLabels = {
    income: t('commerce.wallet.movementType.income', { defaultValue: 'Income' }),
    expense: t('commerce.wallet.movementType.expense', { defaultValue: 'Expense' }),
    info: t('commerce.wallet.movementType.info', { defaultValue: 'Info' }),
  };
  const movementTypeClasses = {
    income: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    expense: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
    info: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  };
  return (
    <section className="mt-6 space-y-3">
      <h2 className="text-lg font-bold">
        {t('commerce.wallet.history', { defaultValue: 'Wallet history' })}
      </h2>
      <div className="rounded-2xl border border-purple-400/30 bg-slate-900/70 p-4">
        <p className="mb-3 flex items-center gap-2 text-base font-bold">
          <CalendarDays className="h-5 w-5" />
          {new Intl.DateTimeFormat(i18n.language, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          }).format(new Date(`${day}T12:00:00`))}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setDay(shiftOrderDay(day, -1));
              setPage(1);
            }}
          >
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
            {t('common.prev')}
          </Button>
          <Button
            variant="secondary"
            disabled={day >= today}
            onClick={() => {
              setDay(shiftOrderDay(day, 1));
              setPage(1);
            }}
          >
            {t('common.next')}
            <ChevronRight className="h-4 w-4 rtl:rotate-180" />
          </Button>
          <input
            type="date"
            className="field ms-auto w-auto"
            aria-label={t('commerce.chooseDay')}
            value={day}
            max={today}
            onChange={(event) => {
              if (event.target.value) {
                setDay(event.target.value);
                setPage(1);
              }
            }}
          />
        </div>
      </div>
      {data?.summary ? <WalletDayCards summary={data.summary} asset={asset} /> : null}
      <div
        className="flex flex-wrap gap-2"
        role="group"
        aria-label={t('commerce.wallet.movementFilter')}
      >
        {(['all', 'positive', 'negative'] as const).map((value) => (
          <Button
            key={value}
            variant={sign === value ? 'primary' : 'secondary'}
            aria-pressed={sign === value}
            onClick={() => {
              setSign(value);
              setPage(1);
            }}
          >
            {t(`commerce.wallet.movement.${value}`)}
          </Button>
        ))}
      </div>
      {entries.isLoading ? (
        <ListSkeleton rows={3} />
      ) : entries.isError ? (
        <p role="alert" className="text-destructive">
          {errorText(entries.error)}{' '}
          <Button variant="ghost" onClick={() => void entries.refetch()}>
            {t('common.retry')}
          </Button>
        </p>
      ) : data?.rows.length === 0 ? (
        <EmptyState
          title={t('commerce.wallet.empty', { defaultValue: 'No wallet movements yet' })}
          body={t('commerce.wallet.historyHelp', {
            defaultValue:
              'Purchases, receipts, spending and automatic cancellation corrections appear here.',
          })}
        />
      ) : (
        <div className="space-y-2">
          {data?.rows.map((entry) => (
            <article key={entry.id} className="panel space-y-2">
              <div className="flex flex-wrap justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">
                    {entry.order
                      ? t('commerce.orderNumber', {
                          number: entry.order.number,
                          defaultValue: `Order #${entry.order.number}`,
                        })
                      : (kindLabels[entry.kind] ?? entry.kind)}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-sm font-bold uppercase tracking-wide ${movementTypeClasses[movementType(entry)]}`}
                  >
                    {movementTypeLabels[movementType(entry)]}
                  </span>
                </div>
                <div className="flex flex-col items-end gap-0.5 text-end" dir="ltr">
                  {!new Decimal(entry.units).isZero() ? (
                    <span
                      className={
                        new Decimal(entry.units).lt(0)
                          ? 'font-bold text-rose-400'
                          : 'font-bold text-emerald-400'
                      }
                    >
                      {new Decimal(entry.units).isPositive() ? '+' : ''}
                      {walletAmount(entry.units, i18n.language)}{' '}
                      {asset === 'HUAWEI' ? t('commerce.points') : currencyLabel(asset, t)}
                    </span>
                  ) : null}
                  {entry.usdEffect != null ? (
                    <span
                      className={`text-sm font-bold ${new Decimal(entry.usdEffect).lt(0) ? 'text-rose-400' : 'text-emerald-400'}`}
                    >
                      {new Decimal(entry.usdEffect).gt(0) ? '+' : ''}
                      {formatAmount(entry.usdEffect)} USD
                    </span>
                  ) : new Decimal(entry.units).isZero() && entry.receivedAmount != null ? (
                    <span className="font-bold text-emerald-400">
                      +{formatAmount(entry.receivedAmount)} {entry.receivedCurrency}
                    </span>
                  ) : null}
                </div>
              </div>
              <WalletOrderDetails entry={entry} />
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                <time dateTime={entry.createdAt}>
                  {new Date(entry.createdAt).toLocaleString(i18n.language)}
                </time>
                {entry.orderId ? (
                  <Button asChild variant="secondary" className="h-8 min-h-0 px-3 text-xs">
                    <Link to={`/orders/${entry.orderId}`}>
                      {t('commerce.wallet.order', { defaultValue: 'View order' })}
                    </Link>
                  </Button>
                ) : null}
              </div>
              {entry.kind === 'ConversionCorrection' ? (
                <p className="text-xs text-amber-300">
                  {t('commerce.exchange.correction', {
                    defaultValue:
                      'Automatic bookkeeping correction after cancellation. No physical exchange is performed.',
                  })}
                </p>
              ) : null}
              {entry.originalUsdAmount != null ? (
                <dl className="grid gap-2 rounded-xl border border-slate-800 p-3 text-xs sm:grid-cols-3">
                  <div>
                    <dt className="text-muted-foreground">
                      {t('commerce.exchange.original', { defaultValue: 'Original USD' })}
                    </dt>
                    <dd className="mt-1 font-bold">
                      {walletAmount(entry.originalUsdAmount, i18n.language)} USD
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">
                      {t('commerce.exchange.corrected', { defaultValue: 'Corrected USD' })}
                    </dt>
                    <dd className="mt-1 font-bold text-amber-300">
                      {walletAmount(entry.correctedUsdAmount, i18n.language)} USD
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">
                      {t('commerce.exchange.effective', { defaultValue: 'Effective USD' })}
                    </dt>
                    <dd className="mt-1 font-bold">
                      {walletAmount(entry.effectiveUsdAmount, i18n.language)} USD
                    </dd>
                  </div>
                </dl>
              ) : null}
              {entry.rateSnapshot ? (
                <p className="text-xs text-muted-foreground">
                  {t(
                    asset === 'EGP' ? 'commerce.exchange.actualRate' : 'commerce.wallet.unitRate',
                    { defaultValue: asset === 'EGP' ? 'Actual EGP per USD' : 'USD per unit' },
                  )}
                  : <span dir="ltr">{formatAmount(entry.rateSnapshot, i18n.language, 12)}</span>
                </p>
              ) : null}
            </article>
          ))}
        </div>
      )}
      {data && data.total > 0 ? (
        <Pager
          page={page}
          pages={Math.max(1, Math.ceil(data.total / data.pageSize))}
          total={data.total}
          onPage={setPage}
        />
      ) : null}
    </section>
  );
}

export function WalletPage({ asset }: { asset: 'HUAWEI' | 'CNY' }) {
  const { t, i18n } = useTranslation();
  const summary = useQuery({
    queryKey: ['wallets'],
    queryFn: () => api<WalletSummaryDto>('/wallets'),
  });
  const wallet = summary.data?.wallets.find((item) => item.asset === asset);
  const [open, setOpen] = useState(false);
  const [units, setUnits] = useState('');
  const [paid, setPaid] = useState('');
  const [date, setDate] = useState(localDateTime);
  const [note, setNote] = useState('');
  const command = useFinancialCommand<Omit<PurchaseInput, 'operationId'>>(
    `/wallets/${asset}/purchases`,
    'POST',
    () => {
      setOpen(false);
      setUnits('');
      setPaid('');
      setNote('');
      setDate(localDateTime());
    },
  );
  const input = {
    unitsReceived: units,
    usdPaid: paid,
    date: date && !Number.isNaN(new Date(date).getTime()) ? new Date(date).toISOString() : '',
    note: note || null,
  };
  const valid =
    purchaseInputSchema.safeParse({ ...input, operationId: 'validation' }).success &&
    (asset !== 'HUAWEI' || new Decimal(units).isInteger());
  const preview = valid ? new Decimal(paid).div(units).toFixed(12) : null;
  const title =
    asset === 'HUAWEI'
      ? t('commerce.wallet.huawei', { defaultValue: 'Huawei points wallet' })
      : t('commerce.wallet.yuan', { defaultValue: 'Chinese Yuan wallet' });
  return (
    <section className="mx-auto max-w-4xl">
      <PageHeader title={title} icon={Wallet}>
        <Button
          disabled={!wallet || summary.data?.initializationRequired}
          onClick={() => setOpen(true)}
        >
          <Plus className="h-4 w-4" />
          {t('commerce.wallet.purchase', { defaultValue: 'Record purchase' })}
        </Button>
      </PageHeader>
      {summary.isLoading ? (
        <ListSkeleton rows={2} />
      ) : summary.isError ? (
        <p role="alert" className="text-destructive">
          {errorText(summary.error)}{' '}
          <Button onClick={() => void summary.refetch()}>{t('common.retry')}</Button>
        </p>
      ) : summary.data ? (
        <>
          <OpeningSetup summary={summary.data} />
          {/* 1. Available units */}
          <article
            className={
              'stat-card flex flex-col justify-between mb-5 ' +
              (asset === 'HUAWEI' ? 'stat-card-rose' : 'stat-card-sky')
            }
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-slate-300">
                  {t('commerce.wallet.balance', { defaultValue: 'Available units' })}
                </h2>
                <p
                  className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black text-white tabular-nums"
                  dir="auto"
                >
                  {walletAmount(wallet?.balance, i18n.language)}{' '}
                  <span className="text-xs font-bold text-slate-400">
                    {asset === 'HUAWEI'
                      ? t('commerce.points', { defaultValue: 'points' })
                      : t('commerce.yuan')}
                  </span>
                </p>
              </div>
              {asset === 'HUAWEI' ? (
                <HuaweiLogo3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              ) : (
                <YuanExchange3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              )}
            </div>
          </article>
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            {/* 2. USD per unit */}
            <article className="stat-card stat-card-purple flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-purple-300/90">
                    {t('commerce.wallet.unitRate', { defaultValue: 'USD per unit' })}
                  </h2>
                  <p
                    className="mt-2 text-xl sm:text-2xl font-black text-purple-300 tabular-nums"
                    dir="auto"
                  >
                    {wallet?.usdPerUnit
                      ? formatAmount(wallet.usdPerUnit, i18n.language, 12)
                      : t('commerce.unconfigured', { defaultValue: 'Not configured' })}
                  </p>
                </div>
                <ConverterOrbit3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </article>

            {/* 3. Purchased units */}
            <article className="stat-card stat-card-emerald flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-emerald-300/90">
                    {t('commerce.wallet.purchased', { defaultValue: 'Purchased units' })}
                  </h2>
                  <p
                    className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black text-[#00e676] tabular-nums"
                    dir="auto"
                  >
                    {walletAmount(wallet?.stats.purchasedUnits, i18n.language)}{' '}
                    <span className="text-xs font-bold text-emerald-400">
                      {asset === 'HUAWEI'
                        ? t('commerce.points', { defaultValue: 'points' })
                        : t('commerce.yuan')}
                    </span>
                  </p>
                </div>
                <ProfitGrowth3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </article>

            {/* 4. Used in orders */}
            <article className="stat-card stat-card-amber flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-amber-300/90">
                    {t('commerce.wallet.spent', { defaultValue: 'Used in orders' })}
                  </h2>
                  <p
                    className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black text-amber-400 tabular-nums"
                    dir="auto"
                  >
                    {walletAmount(wallet?.stats.spentUnits, i18n.language)}{' '}
                    <span className="text-xs font-bold text-amber-300">
                      {asset === 'HUAWEI'
                        ? t('commerce.points', { defaultValue: 'points' })
                        : t('commerce.yuan')}
                    </span>
                  </p>
                </div>
                <OrdersBox3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </article>

            {/* 5. Purchase cost (USD) */}
            <article className="stat-card stat-card-sky flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-sky-300/90">
                    {t('commerce.wallet.purchaseCost', { defaultValue: 'Purchase cost (USD)' })}
                  </h2>
                  <p
                    className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black text-cyan-300 tabular-nums"
                    dir="auto"
                  >
                    {walletAmount(wallet?.stats.purchaseCostUsd, i18n.language)}{' '}
                    <span className="text-xs font-bold text-slate-400">USD</span>
                  </p>
                </div>
                <TotalCapital3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </article>
          </div>
          <WalletLedger key={asset} asset={asset} />
        </>
      ) : null}
      <Modal
        open={open}
        onOpenChange={(value) => !command.isPending && setOpen(value)}
        title={t('commerce.wallet.purchase', { defaultValue: 'Record purchase' })}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) command.mutate(input);
          }}
        >
          <label className="block space-y-1 text-sm">
            <span>{t('commerce.wallet.unitsReceived', { defaultValue: 'Units received' })}</span>
            <input
              className="field"
              inputMode="decimal"
              required
              disabled={command.locked}
              value={units}
              onChange={(event) => setUnits(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t('commerce.wallet.usdPaid', { defaultValue: 'USD paid' })}</span>
            <input
              className="field"
              inputMode="decimal"
              required
              disabled={command.locked}
              value={paid}
              onChange={(event) => setPaid(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t('commerce.date', { defaultValue: 'Date' })}</span>
            <input
              className="field"
              type="datetime-local"
              required
              disabled={command.locked}
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t('commerce.note', { defaultValue: 'Note (optional)' })}</span>
            <textarea
              className="field"
              maxLength={2000}
              disabled={command.locked}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          {preview ? (
            <p className="rounded-xl border border-indigo-500/30 p-3 text-sm">
              {t('commerce.wallet.newRate', { defaultValue: 'New USD per unit' })}:{' '}
              <span dir="ltr">{formatAmount(preview, i18n.language, 12)}</span>.{' '}
              {t('commerce.wallet.rateReplacement', {
                defaultValue:
                  'This latest purchase rate replaces the valuation rate for all remaining units.',
              })}
            </p>
          ) : null}
          {command.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {errorText(command.error)}{' '}
              {command.locked
                ? t('commerce.retryExact', {
                    defaultValue: 'Retry to check the same operation safely.',
                  })
                : null}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!valid || command.isPending}>
              {command.locked ? t('common.retry') : t('common.save')}
            </Button>
            <Button variant="secondary" disabled={command.isPending} onClick={() => setOpen(false)}>
              {t('common.close')}
            </Button>
          </div>
        </form>
      </Modal>
    </section>
  );
}
