import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Calendar,
  CircleMinus,
  CirclePlus,
  Filter,
  HandCoins,
  Plus,
  Receipt,
  SkipForward,
  StickyNote,
  Tags,
  Wallet,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { api, queryClient } from '../../shared/api/client';
import { invalidateFinancialQueries } from '../../shared/api/invalidate-financial';
import { parseMoney } from '../../contract/money';
import type { DebtCurrency, WalletSummaryDto } from '../../contract/commerce';
import { cn } from '../../shared/lib/cn';
import { financialDateForDay, formatAmount, currencyLabel } from '../../shared/lib/format';
import { ActionLabel, Button } from '../../shared/ui/button';
import {
  DebtHand3D,
  ProfitGrowth3D,
  YieldPercent3D,
  TotalCapital3D,
} from '../../shared/ui/illustrations';
import { ConfirmButton } from '../../shared/ui/confirm';
import { ListToolbar, Pager } from '../../shared/ui/data-list';
import { startToast, toastTask } from '../../shared/ui/notify';
import { Modal } from '../../shared/ui/modal';
import { CurrencyIcon } from '../../shared/ui/currency-icon';
import { useClientList } from '../../shared/ui/use-client-list';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';
import { StatusBadge } from '../../shared/ui/status';

const tabs = [
  { id: 'transactions', icon: Receipt, label: 'finance.transactions' },
  { id: 'debts', icon: HandCoins, label: 'finance.debts' },
  { id: 'bills', icon: Wallet, label: 'finance.bills' },
  { id: 'categories', icon: Tags, label: 'ledger.categories' },
] as const;

interface Category {
  id: string;
  seedKey?: string | null;
  nameAr: string;
  nameEn: string;
  type: string;
}
interface Tx {
  id: string;
  type: string;
  amount: string;
  date: string;
  note: string | null;
  categoryId: string;
  category: { nameAr: string; nameEn: string };
  currency?: DebtCurrency;
  sourceKind?: string;
  reversalOf?: string | null;
  editable?: boolean;
  isPersonal?: boolean;
}
interface Debt {
  id: string;
  direction: string;
  personName: string;
  principal: string;
  remaining: string;
  status: string;
  dueDate: string | null;
  notes: string | null;
  date: string;
  orderNumber: number | null;
  orderId?: string | null;
  currency?: DebtCurrency;
  payments?: { id: string }[];
  isPersonal?: boolean;
}
interface Contact {
  id: string;
  name: string;
  type: string;
}
interface Bill {
  id: string;
  dueDate: string;
  amount: string;
  currency?: DebtCurrency;
  status: string;
  ruleName: string;
  isPersonal?: boolean;
}
interface Rule {
  id: string;
  name: string;
  amount: string;
  currency?: DebtCurrency;
  frequency: string;
  categoryId: string;
  startDate: string;
  isPersonal?: boolean;
}

const generatedCategoryKeys = new Set([
  'expense.wallet.huawei',
  'expense.wallet.cny',
  'expense.order.purchase',
  'expense.stock',
  'expense.exchange',
  'income.exchange',
  'income.trading',
  'income.bot.deposit',
]);

function label(item: { nameAr?: string; nameEn: string }, language: string, t: TFunction): string {
  if (generatedCategoryKeys.has(item.nameEn) && (!item.nameAr || item.nameAr === item.nameEn)) {
    return t(`commerce.generatedCategories.${item.nameEn}`, { lng: language });
  }
  return language === 'ar' ? item.nameAr || item.nameEn : item.nameEn;
}

// Keep the exact command, including its date, when retrying after a lost response.
function useFinancialCommand() {
  const attempts = useRef(new Map<string, { key: string; body: Record<string, unknown> }>());
  const [pending, setPending] = useState(false);
  const reset = useCallback((path: string) => {
    attempts.current.delete(path);
  }, []);
  return {
    pending,
    reset,
    send: async <T,>(
      path: string,
      body: Record<string, unknown>,
      options: {
        method?: string;
        autoDate?: boolean;
        calendarDate?: string;
        originalDate?: string;
      } = {},
    ): Promise<T> => {
      const key = JSON.stringify({ body, ...options });
      let attempt = attempts.current.get(path);
      if (!attempt || attempt.key !== key) {
        attempt = {
          key,
          body: {
            ...body,
            operationId: crypto.randomUUID(),
            ...(options.autoDate ? { date: new Date().toISOString() } : {}),
            ...(options.calendarDate
              ? { date: financialDateForDay(options.calendarDate, options.originalDate) }
              : {}),
          },
        };
        attempts.current.set(path, attempt);
      }
      setPending(true);
      try {
        return await api<T>(path, { method: options.method ?? 'POST', body: attempt.body });
      } finally {
        setPending(false);
      }
    },
  };
}

function debtActive(debt: Debt): boolean {
  return !['Settled', 'WrittenOff', 'Cancelled'].includes(debt.status);
}

const sourceLabels: Record<string, string> = {
  InvestmentRealization: 'Realized investment profit or loss',
  WalletPurchase: 'Wallet purchase',
  StockImport: 'Stock purchase',
  StockPurchase: 'Stock purchase',
  OrderPurchase: 'Order purchase',
  OrderDirectPurchase: 'Order purchase',
  OrderPayment: 'Customer payment',
  OrderReceipt: 'Customer payment',
  OrderCostAdjustment: 'Order cost correction',
  OrderRefund: 'Order price refund',
  EgpConversion: 'EGP conversion',
  EGPConversion: 'EGP conversion',
  BillPayment: 'Bill payment',
  BillOccurrence: 'Bill payment',
  FxConversion: 'EGP conversion',
  FxConversionEGP: 'EGP exchanged',
  FxCorrection: 'Conversion correction',
  FxCorrectionEGP: 'EGP conversion correction',
  Reversal: 'Bookkeeping correction',
  ManualDebtPrincipal: 'Manual debt',
  ManualDebtPayment: 'Debt payment',
  Cancellation: 'Order cancellation',
  BotDeposit: 'Bot customer deposit',
};

type BillFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

const frequencies: BillFrequency[] = ['daily', 'weekly', 'monthly', 'yearly'];

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function dateFromParts(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month, day));
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function clampedDate(year: number, month: number, day: number): Date {
  return dateFromParts(year, month, Math.min(day, daysInMonth(year, month)));
}

function nextBillStartDate(
  frequency: string,
  input: { weekday: number; monthDay: number; yearMonth: number; yearDay: number },
): string {
  const today = new Date();
  const base = dateFromParts(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  if (frequency === 'weekly') {
    const offset = (input.weekday - base.getUTCDay() + 7) % 7;
    return dateKey(
      dateFromParts(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + offset),
    );
  }
  if (frequency === 'monthly') {
    let candidate = clampedDate(base.getUTCFullYear(), base.getUTCMonth(), input.monthDay);
    if (candidate.getTime() < base.getTime()) {
      candidate = clampedDate(base.getUTCFullYear(), base.getUTCMonth() + 1, input.monthDay);
    }
    return dateKey(candidate);
  }
  if (frequency === 'yearly') {
    let candidate = clampedDate(base.getUTCFullYear(), input.yearMonth, input.yearDay);
    if (candidate.getTime() < base.getTime()) {
      candidate = clampedDate(base.getUTCFullYear() + 1, input.yearMonth, input.yearDay);
    }
    return dateKey(candidate);
  }
  return dateKey(base);
}

function dateParts(value: string) {
  const [year, month, day] = String(value).slice(0, 10).split('-').map(Number);
  const date = clampedDate(year || 1970, (month || 1) - 1, day || 1);
  return {
    weekday: date.getUTCDay(),
    monthDay: date.getUTCDate(),
    yearMonth: date.getUTCMonth(),
    yearDay: date.getUTCDate(),
  };
}

function weekdayNames(locale: string): string[] {
  const formatter = new Intl.DateTimeFormat(locale, { weekday: 'long' });
  return Array.from({ length: 7 }, (_, day) =>
    formatter.format(new Date(Date.UTC(2026, 9, 11 + day))),
  );
}

function monthNames(locale: string): string[] {
  const formatter = new Intl.DateTimeFormat(locale, { month: 'long' });
  return Array.from({ length: 12 }, (_, month) =>
    formatter.format(new Date(Date.UTC(2026, month, 1))),
  );
}

function daysUntil(date: string): number {
  const today = new Date();
  const start = dateFromParts(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const due = new Date(`${String(date).slice(0, 10)}T00:00:00.000Z`);
  return Math.ceil((due.getTime() - start.getTime()) / 86_400_000);
}

function isProtectedCategory(category: {
  seedKey?: string | null;
  nameEn?: string;
  nameAr?: string;
}): boolean {
  return (
    category.seedKey === 'expense.other' ||
    category.seedKey === 'income.other' ||
    category.nameEn === 'Other' ||
    category.nameAr === 'أخرى'
  );
}

function otherCategoryId(categories: Category[], type: string): string {
  return (
    categories.find((category) => category.type === type && category.seedKey === `${type}.other`)
      ?.id ??
    categories.find((category) => category.type === type && isProtectedCategory(category))?.id ??
    ''
  );
}

export function FinancePage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const tabParam = params.get('tab');
  const initial =
    tabParam === 'debts' ||
    tabParam === 'bills' ||
    tabParam === 'categories' ||
    tabParam === 'transactions'
      ? tabParam
      : 'transactions';
  const [tab, setTab] = useState<(typeof tabs)[number]['id']>(initial);
  const createParam = params.get('create');
  const create = createParam === 'income' || createParam === 'expense' ? createParam : null;
  return (
    <section className="mx-auto w-full min-w-0 max-w-6xl">
      <PageHeader title={t('finance.title')} icon={Wallet} />
      <div className="mb-6 grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap" role="tablist">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={cn(
              'inline-flex h-11 w-full min-w-0 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition-all duration-200 sm:w-auto touch-manipulation',
              tab === item.id
                ? 'bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-700 text-white shadow-[0_0_15px_rgba(147,51,234,0.45)] border border-purple-400/40'
                : 'bg-[#0d1424] border border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-[#131d33]',
            )}
            onClick={() => setTab(item.id)}
          >
            <item.icon className="h-4 w-4" aria-hidden="true" />
            {t(item.label)}
          </button>
        ))}
      </div>
      {tab === 'transactions' ? <Transactions create={create} /> : null}
      {tab === 'debts' ? <Debts /> : null}
      {tab === 'bills' ? <Bills /> : null}
      {tab === 'categories' ? <Categories /> : null}
    </section>
  );
}

function PersonalToggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <label className="flex items-center justify-between gap-3 p-2.5 rounded-xl border border-white/10 bg-slate-900/60 cursor-pointer select-none transition-colors hover:border-purple-500/40">
      <div className="flex flex-col">
        <span className="text-sm font-semibold text-white">{t('finance.isPersonal')}</span>
        <span className="text-xs text-slate-400">
          {checked ? t('finance.personal') : t('finance.work')}
        </span>
      </div>
      <div className="relative inline-flex items-center">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="sr-only peer"
        />
        <div className="w-11 h-6 bg-slate-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-purple-600 peer-checked:shadow-[0_0_12px_rgba(168,85,247,0.5)]"></div>
      </div>
    </label>
  );
}

function Transactions({ create }: { create: 'income' | 'expense' | null }) {
  const { t, i18n } = useTranslation();
  const command = useFinancialCommand();
  const resetAttempt = command.reset;
  const categories = useQuery({
    queryKey: ['categories'],
    queryFn: () => api<Category[]>('/finance/categories'),
  });
  const rows = useQuery({
    queryKey: ['transactions'],
    queryFn: () => api<Tx[]>('/finance/transactions'),
  });
  const [filter, setFilter] = useState<'income' | 'expense' | 'all'>('all');
  const [currencyFilter, setCurrencyFilter] = useState('all');
  const [composer, setComposer] = useState<'income' | 'expense' | null>(create);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>('USD');
  const [isPersonal, setIsPersonal] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState<Tx | null>(null);
  const choices = (categories.data ?? []).filter(
    (category) => category.type === (composer ?? 'expense'),
  );
  const selectedCategory = choices.some((category) => category.id === categoryId)
    ? categoryId
    : otherCategoryId(categories.data ?? [], composer ?? 'expense');
  useEffect(() => {
    resetAttempt('/finance/transactions');
  }, [amount, currency, isPersonal, selectedCategory, note, composer, resetAttempt]);
  const textOf = useMemo(
    () => (row: Tx) =>
      `${row.note ?? ''} ${row.category.nameEn} ${row.category.nameAr ?? ''} ${row.amount} ${row.type}`,
    [],
  );
  const sortFns = useMemo(
    () => ({
      newest: (a: Tx, b: Tx) => b.date.localeCompare(a.date),
      oldest: (a: Tx, b: Tx) => a.date.localeCompare(b.date),
      amountHigh: (a: Tx, b: Tx) =>
        (a.currency ?? 'USD').localeCompare(b.currency ?? 'USD') ||
        parseMoney(b.amount).comparedTo(a.amount),
      amountLow: (a: Tx, b: Tx) =>
        (a.currency ?? 'USD').localeCompare(b.currency ?? 'USD') ||
        parseMoney(a.amount).comparedTo(b.amount),
    }),
    [],
  );
  const typed = (rows.data ?? []).filter(
    (row) =>
      (filter === 'all' || row.type === filter) &&
      (currencyFilter === 'all' || (row.currency ?? 'USD') === currencyFilter),
  );
  const list = useClientList(typed, textOf, sortFns, 'newest');
  const refresh = invalidateFinancialQueries;
  const save = useMutation({
    mutationFn: async () => {
      await command.send<{ id: string }>(
        '/finance/transactions',
        {
          type: composer ?? 'expense',
          amount,
          currency,
          categoryId: selectedCategory || choices[0]?.id,
          note,
          isPersonal,
        },
        { autoDate: true },
      );
    },
    onMutate: () => startToast(t('toast.saving')),
    onSuccess: (_data, _vars, note) => {
      note.succeed(t('toast.saved'));
      setAmount('');
      setCurrency('USD');
      setNote('');
      setIsPersonal(false);
      setComposer(null);
      command.reset('/finance/transactions');
      void refresh();
    },
    onError: (error, _vars, note) => note?.fail(error),
  });
  return (
    <div>
      <div className="mb-4 grid gap-2 sm:grid-cols-2">
        <Button
          type="button"
          className="w-full"
          variant="secondary"
          onClick={() => {
            setComposer('expense');
            setCategoryId(otherCategoryId(categories.data ?? [], 'expense'));
          }}
        >
          <CircleMinus className="h-4 w-4" aria-hidden="true" />
          {t('ledger.addExpense')}
        </Button>
        <Button
          type="button"
          className="w-full"
          variant="secondary"
          onClick={() => {
            setComposer('income');
            setCategoryId(otherCategoryId(categories.data ?? [], 'income'));
          }}
        >
          <CirclePlus className="h-4 w-4" aria-hidden="true" />
          {t('ledger.addIncome')}
        </Button>
      </div>
      <Modal
        open={composer !== null}
        onOpenChange={(open) => {
          if (!open) {
            setComposer(null);
            setCurrency('USD');
            setIsPersonal(false);
          }
        }}
        title={composer === 'income' ? t('ledger.addIncome') : t('ledger.addExpense')}
      >
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <label className="mb-2 grid gap-1 text-sm">
            {t('commerce.currency', { defaultValue: 'Currency' })}
            <div className="flex items-center gap-2">
              <CurrencyIcon currency={currency} className="h-5 w-5 shrink-0" />
              <select
                className="field min-w-0 flex-1"
                value={currency}
                onChange={(event) => setCurrency(event.target.value as 'USD' | 'EGP')}
              >
                {['USD', 'EGP'].map((unit) => (
                  <option key={unit} value={unit}>
                    {currencyLabel(unit, t)}
                  </option>
                ))}
              </select>
            </div>
          </label>
          <input
            className="field"
            placeholder={t('ledger.amount')}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            inputMode="decimal"
            required
          />
          <select
            className="field"
            value={selectedCategory}
            onChange={(event) => setCategoryId(event.target.value)}
            aria-label={t('ledger.category')}
          >
            {choices.map((category) => (
              <option key={category.id} value={category.id}>
                {label(category, i18n.language, t)}
              </option>
            ))}
          </select>
          <input
            className="field"
            placeholder={t('ledger.note')}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <PersonalToggle checked={isPersonal} onChange={setIsPersonal} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={save.isPending || command.pending}>
              <ActionLabel kind="save" />
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setComposer(null);
                setIsPersonal(false);
              }}
            >
              <ActionLabel kind="cancel" />
            </Button>
          </div>
        </form>
      </Modal>
      <ListToolbar
        query={list.query}
        onQuery={list.setQuery}
        sort={list.sort}
        onSort={list.setSort}
        sorts={[
          { id: 'newest', label: t('ledger.newest') },
          { id: 'oldest', label: t('ledger.oldest') },
          { id: 'amountHigh', label: t('ledger.amountHigh') },
          { id: 'amountLow', label: t('ledger.amountLow') },
        ]}
        extra={
          <div className="flex flex-wrap gap-2">
            <select
              className="field sm:w-36"
              aria-label={t('commerce.currency', { defaultValue: 'Currency' })}
              value={currencyFilter}
              onChange={(event) => setCurrencyFilter(event.target.value)}
            >
              <option value="all">
                {t('commerce.allCurrencies', { defaultValue: 'All currencies' })}
              </option>
              {['USD', 'CNY', 'EGP'].map((currency) => (
                <option key={currency} value={currency}>
                  {currencyLabel(currency, t)}
                </option>
              ))}
            </select>
            <div className="relative min-w-0">
              <Filter
                className="pointer-events-none absolute start-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <select
                className="field ps-9 sm:w-40"
                value={filter}
                onChange={(event) => setFilter(event.target.value as 'all' | 'income' | 'expense')}
                aria-label={t('trade.status')}
              >
                <option value="all">{t('common.all')}</option>
                <option value="expense">{t('dashboard.kpi.expenses')}</option>
                <option value="income">{t('ledger.income')}</option>
              </select>
            </div>
          </div>
        }
      />
      {rows.isLoading ? (
        <ListSkeleton />
      ) : list.total === 0 ? (
        <EmptyState title={t('finance.empty')} body={t('finance.emptyHint')} icon={Receipt} />
      ) : (
        <ul className="grid gap-2">
          {list.rows.map((row) => (
            <li key={row.id} className="panel min-w-0 border border-white/10 p-3">
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-[11px] font-bold',
                        row.type === 'income'
                          ? 'border-emerald-500/50 text-emerald-300'
                          : 'border-rose-500/50 text-rose-300',
                      )}
                    >
                      {row.type === 'income' ? t('ledger.income') : t('dashboard.kpi.expenses')}
                    </span>
                    {row.isPersonal ? (
                      <span className="rounded-full border border-purple-500/50 bg-purple-950/60 px-2 py-0.5 text-[11px] font-bold text-purple-300 shadow-[0_0_10px_rgba(168,85,247,0.25)]">
                        {t('finance.personal')}
                      </span>
                    ) : null}
                    {row.reversalOf ? (
                      <span className="text-xs text-amber-400">{t('commerce.reversalEntry')}</span>
                    ) : null}
                  </div>
                  <p
                    className={cn(
                      'mt-2 break-words text-xl font-bold tabular-nums',
                      row.type === 'income' ? 'text-emerald-300' : 'text-rose-300',
                    )}
                  >
                    {row.type === 'income' ? '+' : '-'}
                    {formatAmount(row.amount, i18n.language)}{' '}
                    <span className="text-base">{currencyLabel(row.currency ?? 'USD', t)}</span>
                  </p>
                  <dl className="mt-3 grid gap-2 border-t border-white/10 pt-3 text-xs sm:grid-cols-2">
                    <div className="min-w-0">
                      <dt className="flex items-center gap-1 text-muted-foreground">
                        <Tags className="h-4 w-4" aria-hidden="true" />
                        {t('ledger.category')}
                      </dt>
                      <dd className="mt-0.5 break-words font-medium">
                        {label(row.category, i18n.language, t)}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="flex items-center gap-1 text-muted-foreground">
                        <Calendar className="h-4 w-4" aria-hidden="true" />
                        {t('ledger.date')}
                      </dt>
                      <dd className="mt-0.5 font-medium tabular-nums">{row.date.slice(0, 10)}</dd>
                    </div>
                    {row.sourceKind && row.sourceKind !== 'Manual' ? (
                      <div className="min-w-0">
                        <dt className="text-muted-foreground">
                          {t('commerce.entrySource', { defaultValue: 'Source' })}
                        </dt>
                        <dd className="mt-1 break-words font-medium">
                          {sourceLabels[row.sourceKind]
                            ? t(`commerce.source.${row.sourceKind}`, {
                                defaultValue: sourceLabels[row.sourceKind],
                              })
                            : t('commerce.generatedEntry')}
                        </dd>
                      </div>
                    ) : null}
                    {row.note ? (
                      <div className="min-w-0 sm:col-span-2">
                        <dt className="flex items-center gap-1 text-muted-foreground">
                          <StickyNote className="h-4 w-4" aria-hidden="true" />
                          {t('ledger.note')}
                        </dt>
                        <dd className="mt-1 whitespace-pre-wrap break-words font-medium">
                          {row.note}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                </div>
                {row.editable === false ||
                (row.sourceKind && row.sourceKind !== 'Manual') ? null : (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" onClick={() => setEditing(row)}>
                      <ActionLabel kind="edit" />
                    </Button>
                    <ConfirmButton
                      label={t('common.remove')}
                      title={t('confirm.title')}
                      body={t('confirm.body')}
                      onConfirm={() =>
                        toastTask(
                          command.send(`/finance/transactions/${row.id}/void`, {}).then(refresh),
                          { loading: t('toast.removing'), success: t('toast.removed') },
                        )
                      }
                    />
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pager page={list.page} pages={list.pages} total={list.total} onPage={list.setPage} />
      <Modal
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        title={t('common.edit')}
      >
        {editing ? (
          <EditTransaction
            key={editing.id}
            row={editing}
            categories={categories.data ?? []}
            onClose={() => setEditing(null)}
          />
        ) : null}
      </Modal>
    </div>
  );
}

function EditTransaction({
  row,
  categories,
  onClose,
}: {
  row: Tx;
  categories: Category[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const command = useFinancialCommand();
  const [amount, setAmount] = useState(formatAmount(row.amount));
  const [currency, setCurrency] = useState<'USD' | 'EGP'>((row.currency as 'USD' | 'EGP') ?? 'USD');
  const resetAttempt = command.reset;
  const [note, setNote] = useState(row.note ?? '');
  const [isPersonal, setIsPersonal] = useState(Boolean(row.isPersonal));
  const choices = categories.filter((category) => category.type === row.type);
  const fallback = otherCategoryId(categories, row.type);
  const [categoryId, setCategoryId] = useState(
    choices.some((category) => category.id === row.categoryId) ? row.categoryId : fallback,
  );
  useEffect(() => {
    resetAttempt(`/finance/transactions/${row.id}`);
  }, [row.id, amount, currency, note, categoryId, isPersonal, resetAttempt]);
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        toastTask(
          command
            .send(
              `/finance/transactions/${row.id}`,
              { amount, currency, note, categoryId, isPersonal },
              { method: 'PATCH' },
            )
            .then(() => {
              onClose();
              void invalidateFinancialQueries();
            }),
          { loading: t('toast.saving'), success: t('toast.saved') },
        );
      }}
    >
      <label className="mb-2 grid gap-1 text-sm">
        {t('commerce.currency', { defaultValue: 'Currency' })}
        <div className="flex items-center gap-2">
          <CurrencyIcon currency={currency} className="h-5 w-5 shrink-0" />
          <select
            className="field min-w-0 flex-1"
            value={currency}
            onChange={(event) => setCurrency(event.target.value as 'USD' | 'EGP')}
          >
            {['USD', 'EGP'].map((unit) => (
              <option key={unit} value={unit}>
                {currencyLabel(unit, t)}
              </option>
            ))}
          </select>
        </div>
      </label>
      <input
        className="field"
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
        required
      />
      <select
        className="field"
        value={categoryId}
        onChange={(event) => setCategoryId(event.target.value)}
      >
        {choices.map((category) => (
          <option key={category.id} value={category.id}>
            {label(category, i18n.language, t)}
          </option>
        ))}
      </select>
      <input
        className="field"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        placeholder={t('ledger.note')}
      />
      <PersonalToggle checked={isPersonal} onChange={setIsPersonal} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={command.pending}>
          <ActionLabel kind="save" />
        </Button>
        <Button variant="secondary" onClick={onClose}>
          <ActionLabel kind="cancel" />
        </Button>
      </div>
    </form>
  );
}

function EditDebtModal({
  debt,
  onClose,
  onSaved,
}: {
  debt: Debt;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const command = useFinancialCommand();
  const [personName, setPersonName] = useState(debt.personName);
  const [principal, setPrincipal] = useState(formatAmount(debt.principal));
  const [notes, setNotes] = useState(debt.notes ?? '');
  const [isPersonal, setIsPersonal] = useState(Boolean(debt.isPersonal));

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('common.edit')}
    >
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          toastTask(
            command
              .send(
                `/finance/debts/${debt.id}`,
                {
                  personName,
                  ...(!debt.orderId && !debt.orderNumber && !debt.payments?.length
                    ? { principal }
                    : {}),
                  notes,
                  isPersonal,
                },
                { method: 'PATCH' },
              )
              .then(onSaved),
            { loading: t('toast.saving'), success: t('toast.saved') },
          );
        }}
      >
        <input
          className="field"
          value={personName}
          onChange={(event) => setPersonName(event.target.value)}
          required
        />
        <p className="flex items-center gap-2 text-sm text-slate-400">
          <CurrencyIcon currency={debt.currency ?? 'USD'} className="h-5 w-5 shrink-0" />
          {currencyLabel(debt.currency ?? 'USD', t)}
        </p>
        <input
          className="field"
          value={principal}
          onChange={(event) => setPrincipal(event.target.value)}
          disabled={Boolean(debt.orderId || debt.orderNumber || debt.payments?.length)}
          required
        />
        <input
          className="field"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder={t('ledger.note')}
        />
        <PersonalToggle checked={isPersonal} onChange={setIsPersonal} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={command.pending}>
            <ActionLabel kind="save" />
          </Button>
          <Button variant="secondary" onClick={onClose}>
            <ActionLabel kind="cancel" />
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Debts() {
  const { t } = useTranslation();
  const command = useFinancialCommand();
  const resetAttempt = command.reset;
  const debts = useQuery({ queryKey: ['debts'], queryFn: () => api<Debt[]>('/finance/debts') });
  const contacts = useQuery({
    queryKey: ['contacts'],
    queryFn: () => api<Contact[]>('/contacts'),
  });
  const [direction, setDirection] = useState<'Lent' | 'Borrowed'>('Lent');
  const [listDirection, setListDirection] = useState<'all' | 'Lent' | 'Borrowed'>('all');
  const [adding, setAdding] = useState(false);
  const [contactId, setContactId] = useState('');
  const [personName, setPersonName] = useState('');
  const [saveContact, setSaveContact] = useState(false);
  const [principal, setPrincipal] = useState('');
  const [currency, setCurrency] = useState<DebtCurrency>('USD');
  const [currencyFilter, setCurrencyFilter] = useState('all');
  const [isPersonal, setIsPersonal] = useState(false);
  const [payAmount, setPayAmount] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Debt | null>(null);
  useEffect(() => {
    resetAttempt('/finance/debts');
  }, [
    principal,
    currency,
    direction,
    personName,
    contactId,
    saveContact,
    isPersonal,
    resetAttempt,
  ]);
  const textOf = useMemo(
    () => (debt: Debt) => `${debt.personName} ${debt.status} ${debt.notes ?? ''}`,
    [],
  );
  const sortFns = useMemo(
    () => ({
      newest: (a: Debt, b: Debt) => b.date.localeCompare(a.date),
      oldest: (a: Debt, b: Debt) => a.date.localeCompare(b.date),
      name: (a: Debt, b: Debt) => a.personName.localeCompare(b.personName),
      remaining: (a: Debt, b: Debt) =>
        (a.currency ?? 'USD').localeCompare(b.currency ?? 'USD') ||
        parseMoney(b.remaining).comparedTo(a.remaining),
    }),
    [],
  );
  const filtered = (debts.data ?? []).filter(
    (debt) =>
      (listDirection === 'all' || debt.direction === listDirection) &&
      (currencyFilter === 'all' || (debt.currency ?? 'USD') === currencyFilter),
  );
  const list = useClientList(filtered, textOf, sortFns, 'newest');
  const refresh = invalidateFinancialQueries;
  const create = useMutation({
    mutationFn: () =>
      command.send(
        '/finance/debts',
        {
          direction,
          personName: contactId ? null : personName,
          contactId: contactId || null,
          saveContact,
          principal,
          currency,
          dueDate: null,
          isPersonal,
        },
        { autoDate: true },
      ),
    onMutate: () => startToast(t('toast.saving')),
    onSuccess: (_data, _vars, note) => {
      note.succeed(t('toast.saved'));
      setContactId('');
      setPersonName('');
      setSaveContact(false);
      setPrincipal('');
      setIsPersonal(false);
      setAdding(false);
      command.reset('/finance/debts');
      void refresh();
      if (saveContact) void queryClient.invalidateQueries({ queryKey: ['contacts'] });
    },
    onError: (error, _vars, note) => note?.fail(error),
  });
  const totals = (['USD', 'CNY', 'EGP'] as const).map((unit) => {
    const active = (debts.data ?? []).filter(
      (debt) => debtActive(debt) && (debt.currency ?? 'USD') === unit,
    );
    const borrowed = active
      .filter((debt) => debt.direction === 'Borrowed')
      .reduce((sum, debt) => sum.plus(debt.remaining), parseMoney('0'));
    const lent = active
      .filter((debt) => debt.direction === 'Lent')
      .reduce((sum, debt) => sum.plus(debt.remaining), parseMoney('0'));
    return {
      currency: unit,
      borrowed: borrowed.toString(),
      lent: lent.toString(),
      net: lent.minus(borrowed).toString(),
    };
  });

  return (
    <div>
      <div className="mb-6 grid gap-3 grid-cols-2 lg:grid-cols-4">
        <div className="stat-card stat-card-rose flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-rose-300/90">
                {t('ledger.borrowed')}
              </p>
              {totals.map((total) => (
                <p
                  key={total.currency}
                  className="mt-1.5 text-base sm:text-lg font-black text-rose-400 tabular-nums"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <CurrencyIcon currency={total.currency} className="h-4 w-4" />
                    {formatAmount(total.borrowed)}{' '}
                    <span className="text-xs font-bold text-slate-400">
                      {currencyLabel(total.currency, t)}
                    </span>
                  </span>
                </p>
              ))}
            </div>
            <DebtHand3D className="h-14 w-14 sm:h-16 sm:w-16" />
          </div>
        </div>

        <div className="stat-card stat-card-emerald flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-emerald-300/90">
                {t('ledger.lent')}
              </p>
              {totals.map((total) => (
                <p
                  key={total.currency}
                  className="mt-1.5 text-base sm:text-lg font-black text-[#00e676] tabular-nums"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <CurrencyIcon currency={total.currency} className="h-4 w-4" />
                    {formatAmount(total.lent)}{' '}
                    <span className="text-xs font-bold text-slate-400">
                      {currencyLabel(total.currency, t)}
                    </span>
                  </span>
                </p>
              ))}
            </div>
            <ProfitGrowth3D className="h-14 w-14 sm:h-16 sm:w-16" />
          </div>
        </div>

        <div className="stat-card stat-card-amber flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-amber-300/90">
                {t('finance.debts')}
              </p>
              <p className="mt-2 text-2xl sm:text-3xl font-black text-amber-400 tabular-nums">
                {(debts.data ?? []).length}
              </p>
            </div>
            <YieldPercent3D className="h-14 w-14 sm:h-16 sm:w-16" />
          </div>
        </div>

        <div className="stat-card stat-card-sky flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-sky-300/90">
                {t('commerce.netByCurrency', { defaultValue: 'Net by currency' })}
              </p>
              {totals.map((total) => (
                <p
                  key={total.currency}
                  className={cn(
                    'mt-1.5 text-base sm:text-lg font-black tabular-nums',
                    parseMoney(total.net).isNegative() ? 'text-rose-400' : 'text-cyan-300',
                  )}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <CurrencyIcon currency={total.currency} className="h-4 w-4" />
                    {formatAmount(total.net)}{' '}
                    <span className="text-xs font-bold text-slate-400">
                      {currencyLabel(total.currency, t)}
                    </span>
                  </span>
                </p>
              ))}
            </div>
            <TotalCapital3D className="h-14 w-14 sm:h-16 sm:w-16" />
          </div>
        </div>
      </div>

      <div className="mb-4 flex justify-between items-center">
        <Button
          type="button"
          onClick={() => {
            setDirection('Lent');
            setAdding(true);
          }}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('ledger.addDebt')}
        </Button>
      </div>
      <Modal
        open={adding}
        onOpenChange={(open) => {
          setAdding(open);
          if (!open) setIsPersonal(false);
        }}
        title={t('finance.debts')}
      >
        <label className="mb-2 grid gap-1 text-sm">
          {t('commerce.currency', { defaultValue: 'Currency' })}
          <div className="flex items-center gap-2">
            <CurrencyIcon currency={currency} className="h-5 w-5 shrink-0" />
            <select
              className="field min-w-0 flex-1"
              value={currency}
              onChange={(event) => setCurrency(event.target.value as DebtCurrency)}
            >
              {['USD', 'CNY', 'EGP'].map((unit) => (
                <option key={unit} value={unit}>
                  {currencyLabel(unit, t)}
                </option>
              ))}
            </select>
          </div>
        </label>
        {currency !== 'USD' ? (
          <p className="mb-3 text-sm text-slate-400">
            {t('commerce.nativeDebtHint', {
              defaultValue:
                'This manual debt is recorded in its own currency and does not change the trading wallets or USD cash profit.',
            })}
          </p>
        ) : null}
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('finance.debts')}>
            <Button
              type="button"
              className="flex-1"
              variant={direction === 'Lent' ? 'primary' : 'secondary'}
              aria-pressed={direction === 'Lent'}
              onClick={() => setDirection('Lent')}
            >
              {t('ledger.lent')}
            </Button>
            <Button
              type="button"
              className="flex-1"
              variant={direction === 'Borrowed' ? 'primary' : 'secondary'}
              aria-pressed={direction === 'Borrowed'}
              onClick={() => setDirection('Borrowed')}
            >
              {t('ledger.borrowed')}
            </Button>
          </div>
          <select
            className="field"
            value={contactId}
            onChange={(event) => setContactId(event.target.value)}
            aria-label={t('ledger.person')}
          >
            <option value="">{t('trade.customer')}</option>
            {(contacts.data ?? []).map((contact) => (
              <option key={contact.id} value={contact.id}>
                {contact.name}
              </option>
            ))}
          </select>
          {!contactId ? (
            <>
              <input
                className="field"
                placeholder={t('ledger.person')}
                value={personName}
                onChange={(event) => setPersonName(event.target.value)}
                required
              />
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={saveContact}
                  onChange={(event) => setSaveContact(event.target.checked)}
                />
                {t('trade.saveContact')}
              </label>
            </>
          ) : null}
          <input
            className="field"
            placeholder={t('ledger.amount')}
            value={principal}
            onChange={(event) => setPrincipal(event.target.value)}
            inputMode="decimal"
            required
          />
          <PersonalToggle checked={isPersonal} onChange={setIsPersonal} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={create.isPending || command.pending}>
              <ActionLabel kind="save" />
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setAdding(false);
                setIsPersonal(false);
              }}
            >
              <ActionLabel kind="cancel" />
            </Button>
          </div>
        </form>
      </Modal>
      <ListToolbar
        query={list.query}
        onQuery={list.setQuery}
        sort={list.sort}
        onSort={list.setSort}
        sorts={[
          { id: 'newest', label: t('ledger.newest') },
          { id: 'oldest', label: t('ledger.oldest') },
          { id: 'name', label: t('ledger.nameAsc') },
          { id: 'remaining', label: t('ledger.amountHigh') },
        ]}
        extra={
          <div className="flex flex-wrap gap-2">
            <select
              className="field sm:w-36"
              value={currencyFilter}
              onChange={(event) => setCurrencyFilter(event.target.value)}
              aria-label={t('commerce.currency', { defaultValue: 'Currency' })}
            >
              <option value="all">
                {t('commerce.allCurrencies', { defaultValue: 'All currencies' })}
              </option>
              {['USD', 'CNY', 'EGP'].map((unit) => (
                <option key={unit} value={unit}>
                  {currencyLabel(unit, t)}
                </option>
              ))}
            </select>
            <div className="relative min-w-0">
              <Filter
                className="pointer-events-none absolute start-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <select
                className="field ps-9 sm:w-40"
                value={listDirection}
                onChange={(event) =>
                  setListDirection(event.target.value as 'all' | 'Lent' | 'Borrowed')
                }
                aria-label={t('finance.debts')}
              >
                <option value="all">{t('common.all')}</option>
                <option value="Lent">{t('ledger.lent')}</option>
                <option value="Borrowed">{t('ledger.borrowed')}</option>
              </select>
            </div>
          </div>
        }
      />
      {debts.isLoading ? (
        <ListSkeleton />
      ) : list.total === 0 ? (
        <EmptyState
          title={listDirection === 'Borrowed' ? t('ledger.borrowed') : t('ledger.lent')}
          body={t('finance.emptyHint')}
          icon={HandCoins}
        />
      ) : null}
      <ul className={debts.isLoading || list.total === 0 ? 'hidden' : 'grid gap-2'}>
        {list.rows.map((debt) => (
          <li key={debt.id} className="panel min-w-0 border border-white/10 p-3">
            {editing?.id === debt.id ? (
              <EditDebtModal
                debt={debt}
                onClose={() => setEditing(null)}
                onSaved={() => {
                  setEditing(null);
                  void refresh();
                }}
              />
            ) : (
              <>
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold">{debt.personName}</p>
                    <p className="mt-1 text-xs">
                      <span
                        className={cn(
                          'me-2 rounded-full border px-2 py-0.5 text-[11px] font-semibold',
                          debt.direction === 'Lent'
                            ? 'bg-emerald-950/70 text-emerald-400 border-emerald-500/50 shadow-[0_0_10px_rgba(16,185,129,0.2)]'
                            : 'bg-rose-950/70 text-rose-400 border-rose-500/50 shadow-[0_0_10px_rgba(244,63,94,0.2)]',
                        )}
                      >
                        {debt.direction === 'Borrowed' ? t('ledger.borrowed') : t('ledger.lent')}
                      </span>
                      {debt.isPersonal ? (
                        <span className="me-2 rounded-full border border-purple-500/50 bg-purple-950/70 px-2 py-0.5 text-[11px] font-semibold text-purple-300 shadow-[0_0_10px_rgba(168,85,247,0.25)]">
                          {t('finance.personal')}
                        </span>
                      ) : null}
                      {t('ledger.remaining', {
                        amount: `${formatAmount(debt.remaining)} ${currencyLabel(debt.currency ?? 'USD', t)}`,
                      })}{' '}
                      · {debt.status}
                    </p>
                    {debt.orderNumber ? (
                      debt.orderId ? (
                        <Button
                          asChild
                          variant="secondary"
                          className="mt-2 h-8 min-h-0 px-3 text-xs"
                        >
                          <Link to={`/orders/${debt.orderId}`}>
                            {t('ledger.fromOrder', { number: debt.orderNumber })}
                          </Link>
                        </Button>
                      ) : (
                        <p className="text-sm text-primary">
                          {t('ledger.fromOrder', { number: debt.orderNumber })}
                        </p>
                      )
                    ) : null}
                    {debt.dueDate ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {debt.dueDate.slice(0, 10)}
                      </p>
                    ) : null}
                  </div>
                  {!debtActive(debt) ? null : (
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => setEditing(debt)}>
                        <ActionLabel kind="edit" />
                      </Button>
                      {debt.orderId || debt.orderNumber ? null : (
                        <ConfirmButton
                          label={t('common.remove')}
                          title={t('confirm.title')}
                          body={t('confirm.body')}
                          onConfirm={() =>
                            toastTask(
                              api(`/finance/debts/${debt.id}/archive`, {
                                method: 'POST',
                                body: {},
                              }).then(refresh),
                              { loading: t('toast.removing'), success: t('toast.removed') },
                            )
                          }
                        />
                      )}
                    </div>
                  )}
                </div>
                {!debtActive(debt) ? null : (
                  <div className="mt-3 flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                    <input
                      className="field min-w-0 sm:flex-1"
                      value={payAmount[debt.id] ?? ''}
                      onChange={(event) => {
                        command.reset(`/finance/debts/${debt.id}/payments`);
                        setPayAmount((current) => ({ ...current, [debt.id]: event.target.value }));
                      }}
                      placeholder={t('ledger.amount')}
                      aria-label={t('ledger.pay')}
                      inputMode="decimal"
                    />
                    <span className="inline-flex items-center gap-2 text-sm text-slate-400">
                      <CurrencyIcon
                        currency={debt.currency ?? 'USD'}
                        className="h-5 w-5 shrink-0"
                      />
                      {currencyLabel(debt.currency ?? 'USD', t)}
                    </span>
                    <Button
                      className="w-full shrink-0 sm:w-auto"
                      disabled={
                        command.pending ||
                        !/^\d+(\.\d{1,4})?$/.test(payAmount[debt.id] ?? '') ||
                        !parseMoney(payAmount[debt.id] || '0').greaterThan(0) ||
                        parseMoney(payAmount[debt.id] || '0').greaterThan(debt.remaining)
                      }
                      onClick={() =>
                        toastTask(
                          command
                            .send(
                              `/finance/debts/${debt.id}/payments`,
                              { amount: payAmount[debt.id] },
                              { autoDate: true },
                            )
                            .then(async () => {
                              setPayAmount((current) => ({ ...current, [debt.id]: '' }));
                              command.reset(`/finance/debts/${debt.id}/payments`);
                              await refresh();
                            }),
                          { loading: t('toast.paying'), success: t('toast.paid') },
                        )
                      }
                    >
                      <HandCoins className="h-4 w-4" aria-hidden="true" />
                      {t('ledger.pay')}
                    </Button>
                  </div>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      <Pager page={list.page} pages={list.pages} total={list.total} onPage={list.setPage} />
    </div>
  );
}

function Bills() {
  const { t, i18n } = useTranslation();
  const command = useFinancialCommand();
  const bills = useQuery({ queryKey: ['bills'], queryFn: () => api<Bill[]>('/finance/bills') });
  const wallets = useQuery({
    queryKey: ['wallets'],
    queryFn: () => api<WalletSummaryDto>('/wallets'),
  });
  const rules = useQuery({
    queryKey: ['bill-rules'],
    queryFn: () => api<Rule[]>('/finance/bill-rules'),
  });
  const categories = useQuery({
    queryKey: ['categories'],
    queryFn: () => api<Category[]>('/finance/categories'),
  });
  const expenses = (categories.data ?? []).filter((category) => category.type === 'expense');
  const [name, setName] = useState('');
  const [addingBill, setAddingBill] = useState(false);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>('USD');
  const [categoryId, setCategoryId] = useState('');
  const [isPersonal, setIsPersonal] = useState(false);
  const [frequency, setFrequency] = useState<BillFrequency>('monthly');
  const [weekday, setWeekday] = useState(new Date().getUTCDay());
  const [monthDay, setMonthDay] = useState(new Date().getUTCDate());
  const [yearMonth, setYearMonth] = useState(new Date().getUTCMonth());
  const [yearDay, setYearDay] = useState(new Date().getUTCDate());
  const [status, setStatus] = useState('all');
  const [editing, setEditing] = useState<Rule | null>(null);
  const textOf = useMemo(
    () => (bill: Bill) => `${bill.ruleName} ${bill.status} ${bill.dueDate}`,
    [],
  );
  const sortFns = useMemo(
    () => ({
      due: (a: Bill, b: Bill) => a.dueDate.localeCompare(b.dueDate),
      dueDesc: (a: Bill, b: Bill) => b.dueDate.localeCompare(a.dueDate),
      amount: (a: Bill, b: Bill) => Number(b.amount) - Number(a.amount),
      priority: (a: Bill, b: Bill) => {
        const rank = (bill: Bill) =>
          bill.status === 'Overdue' ? 0 : bill.status === 'Pending' ? 1 : 2;
        return rank(a) - rank(b) || a.dueDate.localeCompare(b.dueDate);
      },
    }),
    [],
  );
  const filtered = (bills.data ?? []).filter((bill) => status === 'all' || bill.status === status);
  const list = useClientList(filtered, textOf, sortFns, 'priority');
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['bills'] });
    void queryClient.invalidateQueries({ queryKey: ['bill-rules'] });
    void invalidateFinancialQueries();
  };
  const create = useMutation({
    mutationFn: () =>
      api('/finance/bill-rules', {
        method: 'POST',
        body: {
          name,
          amount,
          currency,
          categoryId: categoryId || expenses[0]?.id,
          frequency,
          interval: 1,
          startDate: nextBillStartDate(frequency, { weekday, monthDay, yearMonth, yearDay }),
          reminderDaysBefore: 2,
          autoCreate: true,
          amountIsEstimate: false,
          isPersonal,
        },
      }),
    onMutate: () => startToast(t('toast.saving')),
    onSuccess: (_data, _vars, note) => {
      note.succeed(t('toast.saved'));
      setName('');
      setAmount('');
      setCurrency('USD');
      setIsPersonal(false);
      setAddingBill(false);
      refresh();
    },
    onError: (error, _vars, note) => note?.fail(error),
  });
  return (
    <div>
      <div className="mb-4 grid gap-2 sm:grid-cols-2">
        <Button className="w-full" variant="secondary" onClick={() => setAddingBill(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('ledger.rules')}
        </Button>
      </div>
      <Modal
        open={addingBill}
        onOpenChange={(open) => {
          setAddingBill(open);
          if (!open) {
            setCurrency('USD');
            setIsPersonal(false);
          }
        }}
        title={t('ledger.rules')}
      >
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <input
            className="field"
            placeholder={t('ledger.billName')}
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
          <label className="grid gap-1 text-sm">
            {t('commerce.currency', { defaultValue: 'Currency' })}
            <div className="flex items-center gap-2">
              <CurrencyIcon currency={currency} className="h-5 w-5 shrink-0" />
              <select
                className="field min-w-0 flex-1"
                value={currency}
                onChange={(event) => setCurrency(event.target.value as 'USD' | 'EGP')}
              >
                {['USD', 'EGP'].map((unit) => (
                  <option key={unit} value={unit}>
                    {currencyLabel(unit, t)}
                  </option>
                ))}
              </select>
            </div>
          </label>
          <input
            className="field"
            placeholder={t('ledger.amount')}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            required
          />
          <select
            className="field"
            value={categoryId}
            onChange={(event) => setCategoryId(event.target.value)}
          >
            {expenses.map((category) => (
              <option key={category.id} value={category.id}>
                {label(category, i18n.language, t)}
              </option>
            ))}
          </select>
          <select
            className="field"
            value={frequency}
            onChange={(event) => setFrequency(event.target.value as BillFrequency)}
            aria-label={t('ledger.frequency')}
          >
            {frequencies.map((item) => (
              <option key={item} value={item}>
                {t(`ledger.${item}`)}
              </option>
            ))}
          </select>
          <BillAnchorFields
            frequency={frequency}
            weekday={weekday}
            onWeekday={setWeekday}
            monthDay={monthDay}
            onMonthDay={setMonthDay}
            yearMonth={yearMonth}
            onYearMonth={setYearMonth}
            yearDay={yearDay}
            onYearDay={setYearDay}
            locale={i18n.language}
          />
          <PersonalToggle checked={isPersonal} onChange={setIsPersonal} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit">
              <ActionLabel kind="save" />
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setAddingBill(false);
                setIsPersonal(false);
              }}
            >
              <ActionLabel kind="cancel" />
            </Button>
          </div>
        </form>
      </Modal>
      <h2 className="mb-2 font-semibold">{t('ledger.rules')}</h2>
      <ul className="mb-4 grid gap-2">
        {(rules.data ?? []).map((rule) => (
          <li key={rule.id} className="panel min-w-0">
            {editing?.id === rule.id ? (
              <Modal
                open
                onOpenChange={(open) => {
                  if (!open) setEditing(null);
                }}
                title={t('common.edit')}
              >
                <EditRuleForm
                  rule={rule}
                  locale={i18n.language}
                  onClose={() => setEditing(null)}
                  onSaved={() => {
                    setEditing(null);
                    refresh();
                  }}
                />
              </Modal>
            ) : (
              <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="min-w-0 break-words flex flex-wrap items-center gap-1.5">
                  <span>
                    {rule.name} · {formatAmount(rule.amount, i18n.language)}{' '}
                    {currencyLabel(rule.currency ?? 'USD', t)} · {t(`ledger.${rule.frequency}`)}
                  </span>
                  {rule.isPersonal ? (
                    <span className="rounded-full border border-purple-500/50 bg-purple-950/70 px-2 py-0.5 text-[11px] font-semibold text-purple-300">
                      {t('finance.personal')}
                    </span>
                  ) : null}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setEditing(rule)}>
                    <ActionLabel kind="edit" />
                  </Button>
                  <ConfirmButton
                    label={t('common.remove')}
                    title={t('confirm.title')}
                    body={t('confirm.body')}
                    onConfirm={() =>
                      toastTask(
                        api(`/finance/bill-rules/${rule.id}/archive`, {
                          method: 'POST',
                          body: {},
                        }).then(refresh),
                        { loading: t('toast.removing'), success: t('toast.removed') },
                      )
                    }
                  />
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="mb-3 text-sm text-muted-foreground">{t('ledger.billHistoryScope')}</p>
      <ListToolbar
        query={list.query}
        onQuery={list.setQuery}
        sort={list.sort}
        onSort={list.setSort}
        sorts={[
          { id: 'priority', label: t('ledger.priority') },
          { id: 'due', label: t('ledger.oldest') },
          { id: 'dueDesc', label: t('ledger.newest') },
          { id: 'amount', label: t('ledger.amountHigh') },
        ]}
        extra={
          <select
            className="field sm:w-36"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            aria-label={t('trade.status')}
          >
            <option value="all">{t('common.all')}</option>
            {['Pending', 'Overdue', 'Paid', 'Skipped'].map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        }
      />
      {bills.isPending && bills.data === undefined ? (
        <ListSkeleton rows={2} />
      ) : list.total === 0 ? (
        <EmptyState title={t('finance.empty')} body={t('finance.emptyHint')} icon={Wallet} />
      ) : (
        <ul className="grid gap-2">
          {list.rows.map((bill) => (
            <li key={bill.id} className="panel min-w-0">
              <p className="break-words font-semibold">{bill.ruleName}</p>
              <p className="mt-1 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <Calendar className="h-4 w-4 text-primary" aria-hidden="true" />
                  {String(bill.dueDate).slice(0, 10)}
                </span>
                <span className="tabular-nums">
                  {formatAmount(bill.amount, i18n.language)}{' '}
                  {currencyLabel(bill.currency ?? 'USD', t)}
                </span>
                <StatusBadge status={bill.status} />
                {bill.isPersonal ? (
                  <span className="rounded-full border border-purple-500/50 bg-purple-950/70 px-2 py-0.5 text-[11px] font-semibold text-purple-300 shadow-[0_0_10px_rgba(168,85,247,0.25)]">
                    {t('finance.personal')}
                  </span>
                ) : null}
              </p>
              {(bill.status === 'Pending' || bill.status === 'Overdue') &&
              daysUntil(bill.dueDate) <= 3 ? (
                <p className="mt-2 rounded-xl bg-amber-500/10 px-3 py-2 text-sm font-medium text-amber-700 dark:text-amber-300">
                  {t('ledger.billDueSoon')}
                </p>
              ) : null}
              {bill.status === 'Pending' || bill.status === 'Overdue' ? (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {(() => {
                    const currency = bill.currency ?? 'USD';
                    const wallet = wallets.data?.wallets.find((item) => item.asset === currency);
                    const wouldOverdraw =
                      wallet &&
                      (currency === 'EGP' || currency === 'USD') &&
                      parseMoney(wallet.balance).minus(parseMoney(bill.amount)).isNegative();
                    const pay = () =>
                      toastTask(
                        command
                          .send(
                            `/finance/bills/${bill.id}/pay`,
                            { amount: bill.amount },
                            { autoDate: true },
                          )
                          .finally(refresh),
                        { loading: t('toast.paying'), success: t('toast.paid') },
                      );
                    return wouldOverdraw ? (
                      <ConfirmButton
                        label={t('ledger.markPaid')}
                        title={t('finance.overdrawConfirmTitle', {
                          defaultValue: 'The wallet will be negative',
                        })}
                        body={t('finance.overdrawConfirmBody', {
                          defaultValue: `The ${currency} wallet will be negative. Continue?`,
                        })}
                        iconOnly={false}
                        onConfirm={pay}
                        disabled={command.pending}
                      />
                    ) : (
                      <Button className="w-full" onClick={pay} disabled={command.pending}>
                        <CirclePlus className="h-4 w-4" aria-hidden="true" />
                        {t('ledger.markPaid')}
                      </Button>
                    );
                  })()}
                  <Button
                    className="w-full"
                    variant="secondary"
                    onClick={() =>
                      toastTask(
                        api(`/finance/bills/${bill.id}/skip`, { method: 'POST', body: {} }).finally(
                          refresh,
                        ),
                        { loading: t('toast.skipping'), success: t('toast.skipped') },
                      )
                    }
                  >
                    <SkipForward className="h-4 w-4" aria-hidden="true" />
                    {t('ledger.skip')}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <Pager page={list.page} pages={list.pages} total={list.total} onPage={list.setPage} />
    </div>
  );
}

function BillAnchorFields({
  frequency,
  weekday,
  onWeekday,
  monthDay,
  onMonthDay,
  yearMonth,
  onYearMonth,
  yearDay,
  onYearDay,
  locale,
}: {
  frequency: string;
  weekday: number;
  onWeekday: (value: number) => void;
  monthDay: number;
  onMonthDay: (value: number) => void;
  yearMonth: number;
  onYearMonth: (value: number) => void;
  yearDay: number;
  onYearDay: (value: number) => void;
  locale: string;
}) {
  const { t } = useTranslation();
  if (frequency === 'weekly') {
    return (
      <select
        className="field"
        value={weekday}
        onChange={(event) => onWeekday(Number(event.target.value))}
        aria-label={t('ledger.weekday')}
      >
        {weekdayNames(locale).map((name, index) => (
          <option key={name} value={index}>
            {name}
          </option>
        ))}
      </select>
    );
  }
  if (frequency === 'monthly') {
    return (
      <select
        className="field"
        value={monthDay}
        onChange={(event) => onMonthDay(Number(event.target.value))}
        aria-label={t('ledger.monthDay')}
      >
        {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
          <option key={day} value={day}>
            {t('ledger.dayNumber', { day })}
          </option>
        ))}
      </select>
    );
  }
  if (frequency === 'yearly') {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <select
          className="field"
          value={yearMonth}
          onChange={(event) => onYearMonth(Number(event.target.value))}
          aria-label={t('ledger.month')}
        >
          {monthNames(locale).map((name, index) => (
            <option key={name} value={index}>
              {name}
            </option>
          ))}
        </select>
        <select
          className="field"
          value={yearDay}
          onChange={(event) => onYearDay(Number(event.target.value))}
          aria-label={t('ledger.monthDay')}
        >
          {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
            <option key={day} value={day}>
              {t('ledger.dayNumber', { day })}
            </option>
          ))}
        </select>
      </div>
    );
  }
  return null;
}

function EditRuleForm({
  rule,
  locale,
  onClose,
  onSaved,
}: {
  rule: Rule;
  locale: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const parts = dateParts(rule.startDate);
  const [currency, setCurrency] = useState<'USD' | 'EGP'>(
    (rule.currency as 'USD' | 'EGP') ?? 'USD',
  );
  const [frequency, setFrequency] = useState<BillFrequency>(rule.frequency as BillFrequency);
  const [weekday, setWeekday] = useState(parts.weekday);
  const [monthDay, setMonthDay] = useState(parts.monthDay);
  const [yearMonth, setYearMonth] = useState(parts.yearMonth);
  const [yearDay, setYearDay] = useState(parts.yearDay);
  const [isPersonal, setIsPersonal] = useState(Boolean(rule.isPersonal));
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        toastTask(
          api(`/finance/bill-rules/${rule.id}`, {
            method: 'PATCH',
            body: {
              name: String(form.get('name')),
              amount: String(form.get('amount')),
              currency,
              frequency,
              startDate: nextBillStartDate(frequency, { weekday, monthDay, yearMonth, yearDay }),
              isPersonal,
            },
          }).then(onSaved),
          { loading: t('toast.saving'), success: t('toast.saved') },
        );
      }}
    >
      <input className="field" name="name" defaultValue={rule.name} required />
      <label className="grid gap-1 text-sm">
        {t('commerce.currency', { defaultValue: 'Currency' })}
        <div className="flex items-center gap-2">
          <CurrencyIcon currency={currency} className="h-5 w-5 shrink-0" />
          <select
            className="field min-w-0 flex-1"
            value={currency}
            onChange={(event) => setCurrency(event.target.value as 'USD' | 'EGP')}
          >
            {['USD', 'EGP'].map((unit) => (
              <option key={unit} value={unit}>
                {currencyLabel(unit, t)}
              </option>
            ))}
          </select>
        </div>
      </label>
      <input className="field" name="amount" defaultValue={formatAmount(rule.amount)} required />
      <select
        className="field"
        value={frequency}
        onChange={(event) => setFrequency(event.target.value as BillFrequency)}
      >
        {frequencies.map((item) => (
          <option key={item} value={item}>
            {t(`ledger.${item}`)}
          </option>
        ))}
      </select>
      <BillAnchorFields
        frequency={frequency}
        weekday={weekday}
        onWeekday={setWeekday}
        monthDay={monthDay}
        onMonthDay={setMonthDay}
        yearMonth={yearMonth}
        onYearMonth={setYearMonth}
        yearDay={yearDay}
        onYearDay={setYearDay}
        locale={locale}
      />
      <PersonalToggle checked={isPersonal} onChange={setIsPersonal} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit">
          <ActionLabel kind="save" />
        </Button>
        <Button variant="secondary" onClick={onClose}>
          <ActionLabel kind="cancel" />
        </Button>
      </div>
    </form>
  );
}

function Categories() {
  const { t, i18n } = useTranslation();
  const categories = useQuery({
    queryKey: ['categories'],
    queryFn: () => api<Category[]>('/finance/categories'),
  });
  const [nameEn, setNameEn] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const [draftType, setDraftType] = useState<'income' | 'expense'>('expense');
  const [nameAr, setNameAr] = useState('');
  const [type, setType] = useState<'income' | 'expense' | 'all'>('all');
  const [editing, setEditing] = useState<Category | null>(null);
  const textOf = useMemo(
    () => (category: Category) => `${category.nameEn} ${category.nameAr} ${category.type}`,
    [],
  );
  const sortFns = useMemo(
    () => ({
      name: (a: Category, b: Category) => a.nameEn.localeCompare(b.nameEn),
      type: (a: Category, b: Category) => a.type.localeCompare(b.type),
    }),
    [],
  );
  const filtered = (categories.data ?? []).filter(
    (category) => type === 'all' || category.type === type,
  );
  const list = useClientList(filtered, textOf, sortFns, 'name');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['categories'] });
  const create = useMutation({
    mutationFn: () =>
      api('/finance/categories', {
        method: 'POST',
        body: {
          nameEn,
          nameAr,
          type: draftType,
          color: '#0c6b4d',
          icon: 'circle',
        },
      }),
    onMutate: () => startToast(t('toast.saving')),
    onSuccess: (_data, _vars, note) => {
      note.succeed(t('toast.saved'));
      setNameEn('');
      setNameAr('');
      setAddingCategory(false);
      void refresh();
    },
    onError: (error, _vars, note) => note?.fail(error),
  });
  return (
    <div>
      <div className="mb-4 grid gap-2 sm:grid-cols-2">
        <Button className="w-full" variant="secondary" onClick={() => setAddingCategory(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('ledger.categories')}
        </Button>
      </div>
      <Modal open={addingCategory} onOpenChange={setAddingCategory} title={t('ledger.categories')}>
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <input
            className="field"
            placeholder={t('trade.nameEn')}
            value={nameEn}
            onChange={(event) => setNameEn(event.target.value)}
          />
          <input
            className="field"
            placeholder={t('trade.nameAr')}
            value={nameAr}
            onChange={(event) => setNameAr(event.target.value)}
          />
          <select
            className="field"
            value={draftType}
            onChange={(event) => setDraftType(event.target.value as 'income' | 'expense')}
          >
            <option value="expense">{t('ledger.addExpense')}</option>
            <option value="income">{t('ledger.addIncome')}</option>
          </select>
          <div className="flex flex-wrap gap-2">
            <Button type="submit">
              <ActionLabel kind="save" />
            </Button>
            <Button type="button" variant="secondary" onClick={() => setAddingCategory(false)}>
              <ActionLabel kind="cancel" />
            </Button>
          </div>
        </form>
      </Modal>
      <ListToolbar
        query={list.query}
        onQuery={list.setQuery}
        sort={list.sort}
        onSort={list.setSort}
        sorts={[
          { id: 'name', label: t('ledger.nameAsc') },
          { id: 'type', label: t('trade.status') },
        ]}
        extra={
          <select
            className="field sm:w-36"
            value={type}
            onChange={(event) => setType(event.target.value as typeof type)}
          >
            <option value="all">{t('common.all')}</option>
            <option value="expense">{t('ledger.addExpense')}</option>
            <option value="income">{t('ledger.addIncome')}</option>
          </select>
        }
      />
      {categories.isLoading ? (
        <ListSkeleton />
      ) : list.total === 0 ? (
        <EmptyState title={t('finance.empty')} body={t('finance.emptyHint')} icon={Tags} />
      ) : null}
      <ul className={categories.isLoading || list.total === 0 ? 'hidden' : 'grid gap-2'}>
        {list.rows.map((category) => (
          <li key={category.id} className="panel min-w-0">
            {editing?.id === category.id ? (
              <Modal
                open
                onOpenChange={(open) => {
                  if (!open) setEditing(null);
                }}
                title={t('common.edit')}
              >
                <form
                  className="grid gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = new FormData(event.currentTarget);
                    toastTask(
                      api(`/finance/categories/${category.id}`, {
                        method: 'PATCH',
                        body: { nameEn: String(form.get('en')), nameAr: String(form.get('ar')) },
                      }).then(() => {
                        setEditing(null);
                        void refresh();
                      }),
                      { loading: t('toast.saving'), success: t('toast.saved') },
                    );
                  }}
                >
                  <input className="field" name="en" defaultValue={label(category, 'en', t)} />
                  <input className="field" name="ar" defaultValue={label(category, 'ar', t)} />
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit">
                      <ActionLabel kind="save" />
                    </Button>
                    <Button variant="secondary" onClick={() => setEditing(null)}>
                      <ActionLabel kind="cancel" />
                    </Button>
                  </div>
                </form>
              </Modal>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-words">
                  {label(category, i18n.language, t)} · {category.type}
                </span>
                {isProtectedCategory(category) ? null : (
                  <>
                    <Button variant="secondary" onClick={() => setEditing(category)}>
                      <ActionLabel kind="edit" />
                    </Button>
                    <ConfirmButton
                      label={t('common.remove')}
                      title={t('confirm.title')}
                      body={t('confirm.body')}
                      onConfirm={() =>
                        toastTask(
                          api(`/finance/categories/${category.id}/archive`, {
                            method: 'POST',
                            body: {},
                          }).then(refresh),
                          { loading: t('toast.removing'), success: t('toast.removed') },
                        )
                      }
                    />
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <Pager page={list.page} pages={list.pages} total={list.total} onPage={list.setPage} />
    </div>
  );
}
