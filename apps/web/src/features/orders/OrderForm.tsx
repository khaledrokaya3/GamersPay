import { Check, Pencil, RotateCcw, ShoppingBag, Zap } from 'lucide-react';
import {
  moneyStringSchema,
  selectionStrategySchema,
  type StockSelectionStrategy,
} from '../../contract';
import type {
  CatalogTreeDto,
  OrderCreateResultDto,
  OrderDraftV2,
  OrderQuoteDto,
  SaleCurrency,
  FulfillmentKind,
  WalletSummaryDto,
} from '../../contract/commerce';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiClientError, api, apiText } from '../../shared/api/client';
import { invalidateFinancialQueries } from '../../shared/api/invalidate-financial';
import { formatAmount, currencyLabel } from '../../shared/lib/format';
import { cn } from '../../shared/lib/cn';
import { Button } from '../../shared/ui/button';
import { notifyError, startToast } from '../../shared/ui/notify';
import { ListSkeleton, PageHeader } from '../../shared/ui/states';
import { CatalogPicker } from '../catalog/CatalogPicker';
import { catalogForOrderKind, orderDetailPath } from './order-flow';

interface Contact {
  id: string;
  name: string;
  type: string;
}
interface LineDraft {
  source: 'Stock' | 'External' | 'TopUp';
  productId: string;
  quantity: string;
  strategy: StockSelectionStrategy;
  unitCost: string;
  sellUnitUsd: string;
  codes: string;
  // Task 7: one-off ("Others") lines carry their own name/prices instead of
  // a catalog product. `claim` marks codes taken from a cancelled order.
  oneOff?: boolean;
  name?: string;
  purchaseAsset?: 'USD' | 'CNY' | 'HUAWEI';
  sellUnit?: string;
  sellCurrency?: 'USD' | 'EGP';
  nativeTotalCost?: string;
  claim?: { sourceLineId: string; codeHashes: string[]; sourceOrderNumber: number };
}

const emptyLine = (source: LineDraft['source'], productId: string): LineDraft => ({
  source,
  productId,
  quantity: '0',
  strategy: 'fifo',
  unitCost: '',
  sellUnitUsd: '',
  codes: '',
});

export function CardOrderFormPage() {
  const [params] = useSearchParams();
  return <OrderForm kind="Cards" instant={params.get('instant') === '1'} />;
}

export function OrderForm({
  kind = 'Cards',
  instant = false,
}: {
  kind?: FulfillmentKind;
  instant?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const tree = useQuery({
    queryKey: ['catalog'],
    queryFn: () => api<CatalogTreeDto>('/catalog/tree'),
  });
  const contacts = useQuery({ queryKey: ['contacts'], queryFn: () => api<Contact[]>('/contacts') });
  const wallets = useQuery({
    queryKey: ['wallets'],
    queryFn: () => api<WalletSummaryDto>('/wallets'),
  });
  const catalog = useMemo(
    () => catalogForOrderKind(tree.data ?? { games: [] }, kind),
    [tree.data, kind],
  );
  const [selection, setSelection] = useState({ gameId: '', subcategoryId: '', productId: '' });
  const [step, setStep] = useState<'game' | 'subcategory' | 'products' | 'checkout'>('game');
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [oneOffMode, setOneOffMode] = useState(false);
  const [blockedMsg, setBlockedMsg] = useState<string | null>(null);
  const [searchParams] = useSearchParams();

  function emptyOneOffLine(): LineDraft {
    return {
      source: kind === 'Cards' ? 'External' : 'TopUp',
      productId: '',
      quantity: '1',
      strategy: 'fifo',
      unitCost: '',
      sellUnitUsd: '',
      codes: '',
      oneOff: true,
      name: '',
      purchaseAsset: 'USD',
      sellUnit: '',
      sellCurrency: 'USD',
      nativeTotalCost: '',
    };
  }

  // Task 7 §17.3: claim draft prefilled from the cancelled order's detail
  // page ("Use in new order") via sessionStorage.
  useEffect(() => {
    if (kind !== 'Cards' || searchParams.get('claim') !== '1') return;
    try {
      const raw = sessionStorage.getItem('oneoff-claim');
      if (!raw) return;
      const claim = JSON.parse(raw) as {
        sourceLineId: string;
        codeHashes: string[];
        name: string;
        unitCostUsd: string;
        sourceOrderNumber: number;
      };
      if (!claim.codeHashes?.length) return;
      setOneOffMode(true);
      setLines([
        {
          ...emptyOneOffLine(),
          name: claim.name ?? '',
          quantity: String(claim.codeHashes.length),
          unitCost: claim.unitCostUsd ?? '',
          claim: {
            sourceLineId: claim.sourceLineId,
            codeHashes: claim.codeHashes,
            sourceOrderNumber: claim.sourceOrderNumber,
          },
        },
      ]);
      setStep('products');
    } catch {
      // A malformed claim payload just leaves the normal form.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const stepOrder = ['game', 'subcategory', 'products', 'checkout'] as const;
  const stepMeta = [
    { key: 'game', label: t('commerce.chooseGame', { defaultValue: 'Game' }) },
    { key: 'subcategory', label: t('commerce.chooseSubcategory', { defaultValue: 'Category' }) },
    { key: 'products', label: t('commerce.chooseProduct', { defaultValue: 'Products' }) },
    { key: 'checkout', label: t('commerce.checkout', { defaultValue: 'Checkout' }) },
  ] as const;
  const [customerName, setCustomerName] = useState('');
  const [contactId, setContactId] = useState('');
  const [saveContact, setSaveContact] = useState(false);
  const [saleCurrency, setSaleCurrency] = useState<SaleCurrency>('USD');
  const [fullyPaid, setFullyPaid] = useState(true);
  const [paid, setPaid] = useState('0');
  const [editingQuote, setEditingQuote] = useState(false);
  const [invoiceOverride, setInvoiceOverride] = useState('');
  const [costOverrides, setCostOverrides] = useState<Record<string, string>>({});
  const [quoted, setQuoted] = useState<{ key: string; result: OrderQuoteDto } | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteVersion, setQuoteVersion] = useState(0);
  const [priceChangedKey, setPriceChangedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const [saved, setSaved] = useState(false);
  const submission = useRef<{ key: string; body: OrderDraftV2 } | null>(null);
  const subcategory = catalog.games
    .find((game) => game.id === selection.gameId)
    ?.subcategories.find((sub) => sub.id === selection.subcategoryId);
  const isGearUp = subcategory?.id.toLowerCase() === '70aa0000-0000-4000-8000-000000000002';
  const botPackages = useQuery({
    queryKey: ['bot', 'packages'],
    queryFn: () =>
      api<
        {
          id: number;
          productId: string | null;
          priceUsd: string;
          priceEgp: string;
          available: number;
        }[]
      >('/bot/packages'),
    enabled: isGearUp,
  });
  const pickerCatalog = useMemo(
    () => catalogForOrderKind(tree.data ?? { games: [] }, kind, botPackages.data),
    [tree.data, kind, botPackages.data],
  );
  const activeLines = lines.filter((line) => line.quantity !== '' && Number(line.quantity) > 0);
  const configured =
    lines.every((line) => /^\d+$/.test(line.quantity) && Number(line.quantity) <= 5000) &&
    activeLines.length > 0 &&
    activeLines.length <= 50 &&
    activeLines.every((line) => {
      const product = subcategory?.products.find((item) => item.id === line.productId);
      return (
        Number.isInteger(Number(line.quantity)) &&
        Number(line.quantity) <= 5000 &&
        Boolean(
          product &&
          (line.source === 'Stock'
            ? isGearUp || product.pricingReady.stock
            : line.source === 'External'
              ? moneyStringSchema.safeParse(line.unitCost).success &&
                moneyStringSchema.safeParse(line.sellUnitUsd).success &&
                Number(line.sellUnitUsd) > 0
              : product.pricingReady.procurement),
        )
      );
    });
  const invoiceOverrideValid =
    !editingQuote ||
    (/^\d+(\.\d{1,2})?$/.test(invoiceOverride) &&
      moneyStringSchema.safeParse(invoiceOverride).success &&
      Number(invoiceOverride) > 0);
  const costOverridesValid =
    !editingQuote ||
    activeLines.every((line, index) => {
      const isTopUpLine = line.oneOff ? kind === 'TopUp' : line.source === 'TopUp';
      if (!isTopUpLine) return true;
      const value = costOverrides[line.oneOff ? `oneoff-${index}` : line.productId] ?? '';
      const asset = line.oneOff ? line.purchaseAsset : subcategory?.purchaseAsset;
      return (
        moneyStringSchema.safeParse(value).success &&
        Number(value) > 0 &&
        (asset !== 'HUAWEI' || Number.isInteger(Number(value)))
      );
    });
  // Task 7: one-off ("Others") lines are configured on their own fields.
  const oneOffConfigured =
    oneOffMode &&
    lines.length > 0 &&
    lines.length <= 50 &&
    lines.every((line) => {
      const codes = line.codes
        .split(/\r?\n/)
        .map((code) => code.trim())
        .filter(Boolean);
      return (
        (line.name ?? '').trim().length > 0 &&
        /^\d+$/.test(line.quantity) &&
        Number(line.quantity) >= 1 &&
        Number(line.quantity) <= 5000 &&
        moneyStringSchema.safeParse(line.unitCost).success &&
        moneyStringSchema.safeParse(line.sellUnit ?? '').success &&
        Number(line.sellUnit ?? 0) > 0 &&
        (kind !== 'TopUp' ||
          !line.nativeTotalCost ||
          (moneyStringSchema.safeParse(line.nativeTotalCost).success &&
            (line.purchaseAsset !== 'HUAWEI' || Number.isInteger(Number(line.nativeTotalCost))))) &&
        (kind !== 'Cards' || Boolean(line.claim) || codes.length === 0 || codes.length === Number(line.quantity))
      );
    });
  const effectiveConfigured = oneOffMode ? oneOffConfigured : configured;
  const inputs = useMemo(
    () => ({
      saleCurrency,
      fullyPaid,
      ...(editingQuote ? { totalSellPriceOverride: invoiceOverride } : {}),
      ...(fullyPaid ? {} : { paidAmount: paid || '0' }),
      contactId: fullyPaid ? null : contactId || null,
      customerName: fullyPaid || contactId ? null : customerName.trim() || null,
      saveContact: !fullyPaid && !contactId && saveContact,
      warningDays: 3,
      lines: lines
        .filter((line) => Number(line.quantity) > 0)
        .map((line, lineIndex) =>
          line.oneOff
            ? {
                source: 'OneOff' as const,
                fulfillmentKind: kind,
                name: (line.name ?? '').trim(),
                purchaseAsset: (kind === 'Cards' ? 'USD' : (line.purchaseAsset ?? 'USD')) as
                  | 'USD'
                  | 'CNY'
                  | 'HUAWEI',
                quantity: Number(line.quantity),
                nativeUnitCost: line.unitCost,
                ...(kind === 'TopUp'
                  ? editingQuote
                    ? { nativeTotalCost: costOverrides[`oneoff-${lineIndex}`] ?? '' }
                    : line.nativeTotalCost
                      ? { nativeTotalCost: line.nativeTotalCost }
                      : {}
                  : {}),
                sellUnit: line.sellUnit ?? '',
                sellCurrency: (line.sellCurrency ?? 'USD') as 'USD' | 'EGP',
                ...(kind === 'Cards' && !line.claim
                  ? {
                      codes: line.codes
                        .split(/\r?\n/)
                        .map((code) => code.trim())
                        .filter(Boolean),
                    }
                  : {}),
                ...(line.claim
                  ? {
                      claim: {
                        sourceLineId: line.claim.sourceLineId,
                        codeHashes: line.claim.codeHashes,
                      },
                    }
                  : {}),
              }
            : line.source === 'Stock'
            ? {
                source: 'Stock' as const,
                productId: line.productId,
                quantity: Number(line.quantity),
                strategy: line.strategy,
              }
            : line.source === 'TopUp'
              ? {
                  source: 'TopUp' as const,
                  productId: line.productId,
                  quantity: Number(line.quantity),
                  ...(editingQuote ? { nativeTotalCost: costOverrides[line.productId] ?? '' } : {}),
                }
              : {
                  source: 'External' as const,
                  productId: line.productId,
                  quantity: Number(line.quantity),
                  nativeUnitCost: line.unitCost,
                  sellUnitUsd: line.sellUnitUsd,
                  codes: line.codes
                    .split(/\r?\n/)
                    .map((code) => code.trim())
                    .filter(Boolean),
                },
        ),
    }),
    [
      saleCurrency,
      fullyPaid,
      editingQuote,
      invoiceOverride,
      paid,
      contactId,
      customerName,
      saveContact,
      lines,
      costOverrides,
    ],
  );
  const inputKey = JSON.stringify(inputs);
  const customerValid = fullyPaid || Boolean(contactId || customerName.trim());
  const valid =
    effectiveConfigured &&
    activeLines.length <= 50 &&
    customerValid &&
    invoiceOverrideValid &&
    costOverridesValid;
  const quote = quoted?.key === inputKey ? quoted.result : null;

  useEffect(() => {
    submission.current = null;
  }, [inputKey]);

  useEffect(() => {
    if (step !== 'checkout' || !valid) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      setQuoting(true);
      setError(null);
      void api<OrderQuoteDto>('/orders/preview', {
        method: 'POST',
        body: {
          ...inputs,
          operationId: crypto.randomUUID(),
          date: new Date().toISOString(),
        },
      })
        .then((result) => {
          if (!stale) {
            setQuoted({ key: inputKey, result });
            setSetupRequired(false);
          }
        })
        .catch((cause: unknown) => {
          if (!stale) {
            setQuoted(null);
            setSetupRequired(
              cause instanceof ApiClientError && cause.code === 'BOOKKEEPING_SETUP_REQUIRED',
            );
            setError(textOf(cause, t));
          }
        })
        .finally(() => {
          if (!stale) setQuoting(false);
        });
    }, 350);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [inputs, inputKey, step, valid, quoteVersion, t]);

  const create = useMutation({
    mutationFn: async () => {
      if (!quote || saved) throw new Error('Order is not ready to save');
      const key = JSON.stringify({ ...inputs, expectedPricingToken: quote.pricingToken });
      if (submission.current?.key !== key) {
        submission.current = {
          key,
          body: {
            ...inputs,
            operationId: crypto.randomUUID(),
            date: new Date().toISOString(),
            expectedPricingToken: quote.pricingToken,
          },
        };
      }
      return api<OrderCreateResultDto>('/orders', {
        method: 'POST',
        body: submission.current.body,
      });
    },
    onMutate: () => {
      setPriceChangedKey(null);
      return startToast(t('toast.orderSaving'));
    },
    onSuccess: async (order, _vars, note) => {
      setSaved(true);
      note.succeed(t('toast.orderSaved'));
      await invalidateFinancialQueries();
      if (order.downloadableCodeCount > 0) {
        try {
          const text = await apiText(`/orders/${order.id}/download`, {});
          if (text.trim()) downloadText(text, `order#${order.number}.txt`);
        } catch (cause) {
          notifyError(cause);
        }
      }
      navigate(orderDetailPath(kind, order.id));
    },
    onError: (cause, _vars, note) => {
      note?.fail(cause);
      setSetupRequired(
        cause instanceof ApiClientError && cause.code === 'BOOKKEEPING_SETUP_REQUIRED',
      );
      if (cause instanceof ApiClientError && cause.code === 'PRICE_CHANGED') {
        setQuoted(null);
        setPriceChangedKey(inputKey);
        submission.current = null;
        setQuoteVersion((value) => value + 1);
        void tree.refetch();
        if (isGearUp) void botPackages.refetch();
      } else setError(textOf(cause, t));
    },
  });

  function chooseOthers() {
    // Task 7 §3.2: entering Others mode with catalog lines present is
    // blocked with a message — nothing is silently discarded.
    if (lines.length > 0) {
      setBlockedMsg(t('commerce.mixedOrderBlockedCatalog'));
      return;
    }
    setBlockedMsg(null);
    setOneOffMode(true);
    setLines([emptyOneOffLine()]);
    setStep('products');
  }

  function removeOneOffLine(index: number) {
    setBlockedMsg(null);
    if (lines.length <= 1) {
      // Removing the last one-off line exits Others mode.
      setOneOffMode(false);
      setLines([]);
      setStep('game');
      return;
    }
    setLines((current) => current.filter((_, lineIndex) => lineIndex !== index));
  }

  function choose(next: typeof selection) {
    if (oneOffMode) {
      setBlockedMsg(t('commerce.mixedOrderBlockedOthers'));
      return;
    }
    setBlockedMsg(null);
    setSelection(next);
    setQuoted(null);
    if (
      next.gameId !== selection.gameId ||
      next.subcategoryId !== selection.subcategoryId ||
      !next.productId
    )
      setLines([]);
    else if (next.productId !== selection.productId) {
      const product = subcategory?.products.find((item) => item.id === next.productId);
      if (!product) {
        setLines([]);
        return;
      }
      const source =
        kind === 'TopUp'
          ? 'TopUp'
          : isGearUp
            ? 'Stock'
            : instant || product.stockCount === 0
              ? 'External'
              : 'Stock';
      setLines([
        {
          ...emptyLine(source, product.id),
          quantity: '1',
          sellUnitUsd:
            product.defaultSellPrice == null ? '' : formatAmount(product.defaultSellPrice),
        },
      ]);
    }
  }

  function showProducts() {
    if (!subcategory) return;
    setStep('products');
  }

  function resetQuoteOverrides() {
    setEditingQuote(false);
    setInvoiceOverride('');
    setCostOverrides({});
  }

  function startQuoteEdit() {
    if (!quote) return;
    setInvoiceOverride(quote.totalSellPrice);
    setCostOverrides(
      Object.fromEntries(
        quote.lines.flatMap((line, index) =>
          line.source === 'TopUp'
            ? [[line.oneOff ? `oneoff-${index}` : (line.productId ?? ''), line.nativeUnitsTotal]]
            : [],
        ),
      ),
    );
    setEditingQuote(true);
  }

  return (
    <section className="mx-auto max-w-3xl">
      <PageHeader
        title={t(kind === 'TopUp' ? 'commerce.newTopUp' : 'commerce.newCardSale')}
        icon={kind === 'TopUp' ? Zap : ShoppingBag}
      />
      {tree.isLoading || contacts.isLoading ? (
        <ListSkeleton rows={3} />
      ) : tree.isError || contacts.isError ? (
        <p role="alert" className="text-destructive">
          {t('common.error')}
        </p>
      ) : (
        <fieldset disabled={create.isPending || saved} className="grid min-w-0 gap-4">
          <nav
            className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4"
            aria-label={t('commerce.orderSteps', { defaultValue: 'Order steps' })}
          >
            {stepMeta.map(({ key, label }, index) => {
              const current = stepOrder.indexOf(step);
              const isComplete = current > index;
              const isActive = step === key;
              const disabled =
                (key === 'subcategory' && (!selection.gameId || oneOffMode)) ||
                (key === 'products' && !subcategory && !oneOffMode) ||
                (key === 'checkout' && !effectiveConfigured);
              const handleClick = () => {
                if (disabled) return;
                if (key === 'products' && !lines.length) {
                  showProducts();
                  return;
                }
                setStep(key);
              };
              return (
                <button
                  key={key}
                  type="button"
                  aria-current={isActive ? 'step' : undefined}
                  disabled={disabled}
                  onClick={handleClick}
                  className={cn(
                    'rounded-2xl border p-3 text-left transition-all duration-200 touch-manipulation',
                    isActive
                      ? 'border-purple-400/60 bg-purple-600/20 text-white shadow-[0_0_18px_rgba(168,85,247,0.25)]'
                      : isComplete
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
                        : 'border-slate-800 bg-[#0d1424] text-slate-400',
                    disabled && 'cursor-not-allowed opacity-50',
                  )}
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        'grid h-7 w-7 place-items-center rounded-full text-[11px] font-black',
                        isActive
                          ? 'bg-white text-purple-700'
                          : isComplete
                            ? 'bg-emerald-500 text-slate-950'
                            : 'bg-slate-800 text-slate-300',
                      )}
                    >
                      {index + 1}
                    </span>
                    {isComplete ? (
                      <Check className="h-4 w-4 text-emerald-300" aria-hidden="true" />
                    ) : null}
                  </div>
                  <span className="block text-[11px] font-semibold leading-snug sm:text-sm">
                    {label}
                  </span>
                </button>
              );
            })}
          </nav>
          {blockedMsg ? (
            <p role="alert" className="text-sm text-amber-400">
              {blockedMsg}
            </p>
          ) : null}
          {tree.data && (step === 'game' || step === 'subcategory') ? (
            <>
              <CatalogPicker tree={catalog} mode={step} selection={selection} onChange={choose} />
              {step === 'game' ? (
                <button
                  type="button"
                  onClick={chooseOthers}
                  className="panel grid gap-1 text-left transition-all hover:border-purple-400/60"
                >
                  <span className="font-bold">{t('commerce.otherGame')}</span>
                  <span className="text-sm text-slate-400">
                    {t('commerce.oneOffHint', {
                      defaultValue: 'A one-off product that is not in the catalog.',
                    })}
                  </span>
                </button>
              ) : null}
              <Button
                disabled={step === 'game' ? !selection.gameId : !subcategory}
                onClick={() =>
                  step === 'game'
                    ? setStep('subcategory')
                    : lines.length
                      ? setStep('products')
                      : showProducts()
                }
              >
                {t('commerce.continue', { defaultValue: 'Continue' })}
              </Button>
            </>
          ) : null}
          {step === 'products' ? (
            oneOffMode ? (
              <>
                <p className="text-sm text-slate-400">
                  {t('commerce.oneOffHint', {
                    defaultValue: 'A one-off product that is not in the catalog.',
                  })}
                </p>
                {lines.map((line, index) => {
                  const codes = line.codes
                    .split(/\r?\n/)
                    .map((code) => code.trim())
                    .filter(Boolean);
                  const egpPerUsd = wallets.data?.exchange.egpPerUsd
                    ? Number(wallets.data.exchange.egpPerUsd)
                    : null;
                  const derived =
                    egpPerUsd && line.sellUnit && Number(line.sellUnit) > 0
                      ? line.sellCurrency === 'USD'
                        ? Number(line.sellUnit) * egpPerUsd
                        : Number(line.sellUnit) / egpPerUsd
                      : null;
                  return (
                    <div key={index} className="panel grid gap-3">
                      <div className="flex items-center justify-between gap-3">
                        <p className="font-bold">
                          {t('commerce.otherGame')} #{index + 1}
                        </p>
                        <button
                          type="button"
                          className="text-sm text-slate-400 underline"
                          onClick={() => removeOneOffLine(index)}
                        >
                          {t('common.remove', { defaultValue: 'Remove' })}
                        </button>
                      </div>
                      {line.claim ? (
                        <p className="text-sm text-emerald-300">
                          {t('commerce.claimCodes', {
                            count: line.claim.codeHashes.length,
                            number: line.claim.sourceOrderNumber,
                            defaultValue: '{{count}} codes from cancelled order #{{number}}',
                          })}
                        </p>
                      ) : null}
                      <label className="grid gap-1 text-sm">
                        {t('commerce.oneOffProductName')}
                        <input
                          className="field"
                          maxLength={200}
                          value={line.name ?? ''}
                          onChange={(event) =>
                            updateLine(setLines, index, { name: event.target.value })
                          }
                        />
                      </label>
                      <label className="grid gap-1 text-sm">
                        {t('trade.quantity')}
                        <input
                          className="field"
                          type="number"
                          min="1"
                          max="5000"
                          step="1"
                          disabled={
                            Boolean(line.claim) || (kind === 'Cards' && codes.length > 0)
                          }
                          value={line.quantity}
                          onChange={(event) =>
                            updateLine(setLines, index, { quantity: event.target.value })
                          }
                        />
                      </label>
                      {kind === 'TopUp' ? (
                        <label className="grid gap-1 text-sm">
                          {t('commerce.purchaseAsset', { defaultValue: 'Purchase asset' })}
                          <select
                            className="field"
                            value={line.purchaseAsset ?? 'USD'}
                            onChange={(event) =>
                              updateLine(setLines, index, {
                                purchaseAsset: event.target.value as LineDraft['purchaseAsset'],
                              })
                            }
                          >
                            <option value="USD">USD</option>
                            <option value="CNY">CNY</option>
                            <option value="HUAWEI">{t('commerce.points')}</option>
                          </select>
                        </label>
                      ) : null}
                      <label className="grid gap-1 text-sm">
                        {t('commerce.oneOffPurchasePrice')} ·{' '}
                        {kind === 'Cards'
                          ? 'USD'
                          : line.purchaseAsset === 'HUAWEI'
                            ? t('commerce.points')
                            : (line.purchaseAsset ?? 'USD')}
                        <input
                          className="field"
                          inputMode="decimal"
                          value={line.unitCost}
                          onChange={(event) =>
                            updateLine(setLines, index, { unitCost: event.target.value })
                          }
                        />
                      </label>
                      {kind === 'TopUp' ? (
                        <label className="grid gap-1 text-sm">
                          {t('orderEdit.nativeCost')} (
                          {t('common.optional', { defaultValue: 'optional' })})
                          <input
                            className="field"
                            inputMode="decimal"
                            value={line.nativeTotalCost ?? ''}
                            onChange={(event) =>
                              updateLine(setLines, index, { nativeTotalCost: event.target.value })
                            }
                          />
                        </label>
                      ) : null}
                      <label className="grid gap-1 text-sm">
                        {t('commerce.oneOffSellPrice')}
                        <div className="flex gap-2">
                          <input
                            className="field"
                            inputMode="decimal"
                            value={line.sellUnit ?? ''}
                            onChange={(event) =>
                              updateLine(setLines, index, { sellUnit: event.target.value })
                            }
                          />
                          <select
                            className="field"
                            value={line.sellCurrency ?? 'USD'}
                            onChange={(event) =>
                              updateLine(setLines, index, {
                                sellCurrency: event.target.value as 'USD' | 'EGP',
                              })
                            }
                          >
                            <option value="USD">USD</option>
                            <option value="EGP">EGP</option>
                          </select>
                        </div>
                        {derived !== null ? (
                          <span className="text-xs text-slate-400">
                            ≈ {formatAmount(derived.toFixed(2))}{' '}
                            {line.sellCurrency === 'USD' ? 'EGP' : 'USD'}
                          </span>
                        ) : null}
                      </label>
                      {kind === 'Cards' && !line.claim ? (
                        <label className="grid gap-1 text-sm">
                          {t('commerce.optionalCodes', {
                            defaultValue: 'Codes (optional, one per card)',
                          })}{' '}
                          ({codes.length}/{line.quantity || 0})
                          <textarea
                            className="field min-h-20"
                            value={line.codes}
                            onChange={(event) => {
                              const value = event.target.value;
                              const count = value
                                .split(/\r?\n/)
                                .map((code) => code.trim())
                                .filter(Boolean).length;
                              // The quantity follows the number of codes
                              // entered: the contract requires the codes
                              // count to equal the quantity whenever codes
                              // are present, so keep them in sync instead of
                              // asking for the quantity separately. Clearing
                              // the codes returns the quantity to manual
                              // entry.
                              updateLine(
                                setLines,
                                index,
                                count > 0
                                  ? { codes: value, quantity: String(count) }
                                  : { codes: value },
                              );
                            }}
                          />
                        </label>
                      ) : null}
                    </div>
                  );
                })}
                <Button
                  variant="secondary"
                  disabled={lines.length >= 50}
                  onClick={() => setLines((current) => [...current, emptyOneOffLine()])}
                >
                  {t('commerce.addAnotherOneOff')}
                </Button>
                <Button disabled={!effectiveConfigured} onClick={() => setStep('checkout')}>
                  {t('commerce.checkout', { defaultValue: '4. Checkout' })}
                </Button>
              </>
            ) : (
              <>
              <CatalogPicker
                tree={pickerCatalog}
                mode="product"
                selection={selection}
                onChange={choose}
                showStock
                walletBalances={Object.fromEntries(
                  (wallets.data?.wallets ?? []).map((wallet) => [wallet.asset, wallet.balance]),
                )}
              />
              <p className="text-sm text-slate-400">
                {t(kind === 'TopUp' ? 'commerce.topUpFlowHint' : 'commerce.cardFlowHint')}
              </p>
              {lines.map((line, index) => {
                const product = subcategory?.products.find((item) => item.id === line.productId);
                const botPackage = isGearUp
                  ? botPackages.data?.find(
                      (pkg) => pkg.productId?.toLowerCase() === line.productId.toLowerCase(),
                    )
                  : null;
                if (!product) return null;
                const selected = Number(line.quantity) > 0;
                return (
                  <div key={line.productId} className="panel grid gap-3">
                    <div className="flex items-center justify-between gap-3">
                      <p className="font-bold">{product.name}</p>
                      <span className="text-sm text-slate-400">
                        {botPackage ? (
                          `${formatAmount(botPackage.priceUsd)} USD · ${formatAmount(botPackage.priceEgp)} EGP`
                        ) : (
                          <>
                            {line.source === 'External'
                              ? formatAmount(line.sellUnitUsd)
                              : formatAmount(product.defaultSellPrice)}{' '}
                            USD
                          </>
                        )}
                      </span>
                    </div>
                    <label className="grid gap-1 text-sm">
                      <div className="flex items-center justify-between">
                        <span>{t('trade.quantity')}</span>
                        {kind === 'TopUp' ? (
                          <div className="flex items-center gap-1.5">
                            {[1, 2, 3, 5].map((multiplier) => (
                              <button
                                key={multiplier}
                                type="button"
                                onClick={() =>
                                  updateLine(setLines, index, { quantity: String(multiplier) })
                                }
                                className={cn(
                                  'rounded-lg px-2 py-0.5 text-xs font-bold transition-all',
                                  line.quantity === String(multiplier)
                                    ? 'bg-purple-600 text-white shadow-sm'
                                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white',
                                )}
                              >
                                {multiplier}X
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                      <input
                        className="field"
                        type="number"
                        min="0"
                        max="5000"
                        step="1"
                        value={line.quantity}
                        onChange={(event) =>
                          updateLine(setLines, index, { quantity: event.target.value })
                        }
                      />
                    </label>
                    {subcategory?.fulfillmentKind === 'Cards' && selected ? (
                      <label className="grid gap-1 text-sm">
                        {t('commerce.fulfillment', { defaultValue: 'Fulfillment' })}
                        <select
                          className="field"
                          value={line.source}
                          onChange={(event) =>
                            updateLine(setLines, index, {
                              source: event.target.value as LineDraft['source'],
                              unitCost: '',
                              sellUnitUsd:
                                product.defaultSellPrice == null
                                  ? ''
                                  : formatAmount(product.defaultSellPrice),
                              codes: '',
                            })
                          }
                        >
                          <option value="Stock">
                            {t('trade.sourceStock')} ({botPackage?.available ?? product.stockCount})
                          </option>
                          {!isGearUp ? (
                            <option value="External">{t('trade.sourceExternal')}</option>
                          ) : null}
                        </select>
                      </label>
                    ) : null}
                    {line.source === 'Stock' && selected && !isGearUp ? (
                      <select
                        className="field"
                        aria-label={t('commerce.stockStrategy', {
                          defaultValue: 'Stock selection',
                        })}
                        value={line.strategy}
                        onChange={(event) =>
                          updateLine(setLines, index, {
                            strategy: event.target.value as StockSelectionStrategy,
                          })
                        }
                      >
                        {selectionStrategySchema.options
                          .filter((item) => item !== 'manual')
                          .map((item) => (
                            <option key={item} value={item}>
                              {t(`strategy.${item}`)}
                            </option>
                          ))}
                      </select>
                    ) : null}
                    {selected && line.source === 'TopUp' ? (
                      <p className="text-sm text-slate-400">
                        {t('commerce.nativeUnitCost', { defaultValue: 'Purchase cost per unit' })}:{' '}
                        {formatAmount(product.purchasePrice)}{' '}
                        {subcategory?.purchaseAsset === 'HUAWEI'
                          ? t('commerce.points')
                          : currencyLabel(subcategory?.purchaseAsset ?? 'USD', t)}
                      </p>
                    ) : null}
                    {line.source === 'External' && selected ? (
                      <>
                        <label className="grid gap-1 text-sm">
                          {t('commerce.externalUnitCost')} ·{' '}
                          {subcategory?.purchaseAsset === 'HUAWEI'
                            ? t('commerce.points')
                            : currencyLabel(subcategory?.purchaseAsset ?? 'USD', t)}
                          <input
                            className="field"
                            inputMode="decimal"
                            value={line.unitCost}
                            required
                            onChange={(event) =>
                              updateLine(setLines, index, { unitCost: event.target.value })
                            }
                          />
                        </label>
                        <label className="grid gap-1 text-sm">
                          {t('commerce.externalSellUnitUsd')}
                          <input
                            className="field"
                            inputMode="decimal"
                            required
                            value={line.sellUnitUsd}
                            onChange={(event) =>
                              updateLine(setLines, index, { sellUnitUsd: event.target.value })
                            }
                          />
                        </label>
                        <label className="grid gap-1 text-sm">
                          {t('commerce.optionalCodes', {
                            defaultValue: 'Codes (optional, one per card)',
                          })}
                          <textarea
                            className="field min-h-20"
                            value={line.codes}
                            onChange={(event) =>
                              updateLine(setLines, index, { codes: event.target.value })
                            }
                          />
                        </label>
                      </>
                    ) : null}
                  </div>
                );
              })}
              {isGearUp ? (
                <p className="text-sm text-slate-400">{t('bot.manualOrderHint')}</p>
              ) : null}
              {activeLines.length > 0 && !configured ? (
                <p role="alert" className="text-sm text-amber-400">
                  {t('commerce.checkProducts', {
                    defaultValue: 'Check quantities and product pricing before checkout.',
                  })}{' '}
                  <Link className="underline" to="/catalog">
                    {t('catalog.title')}
                  </Link>
                </p>
              ) : null}
              <Button disabled={!configured} onClick={() => setStep('checkout')}>
                {t('commerce.checkout', { defaultValue: '4. Checkout' })}
              </Button>
              </>
            )
          ) : null}
          {step === 'checkout' ? (
            <>
              {priceChangedKey === inputKey ? (
                <p role="alert" className="text-sm text-amber-400">
                  {t('commerce.priceChanged', {
                    defaultValue: 'Prices changed. Review the updated quote and save again.',
                  })}
                </p>
              ) : null}
              <label className="grid gap-1 text-sm">
                {t('commerce.saleCurrency', { defaultValue: 'Sale currency' })}
                <select
                  className="field"
                  value={saleCurrency}
                  onChange={(event) => {
                    setSaleCurrency(event.target.value as SaleCurrency);
                    resetQuoteOverrides();
                  }}
                >
                  <option value="USD">USD</option>
                  <option value="EGP">EGP</option>
                </select>
              </label>
              {kind === 'TopUp' ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      disabled={!quote || quoting || editingQuote}
                      onClick={startQuoteEdit}
                    >
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                      {t('commerce.editCheckoutOrder')}
                    </Button>
                    {editingQuote ? (
                      <Button variant="ghost" onClick={resetQuoteOverrides}>
                        <RotateCcw className="h-4 w-4" aria-hidden="true" />
                        {t('commerce.resetCheckoutPrices')}
                      </Button>
                    ) : null}
                  </div>
                  {editingQuote ? (
                    <div className="grid gap-3 rounded-2xl border border-purple-500/30 bg-purple-950/15 p-4">
                      <label className="grid gap-1 text-sm">
                        {t('orderEdit.customerTotal')} · {saleCurrency}
                        <input
                          className="field"
                          inputMode="decimal"
                          value={invoiceOverride}
                          onChange={(event) => setInvoiceOverride(event.target.value)}
                        />
                      </label>
                      {activeLines.map((line, index) => {
                        const isTopUpLine = line.oneOff
                          ? kind === 'TopUp'
                          : line.source === 'TopUp';
                        if (!isTopUpLine) return null;
                        const overrideKey = line.oneOff ? `oneoff-${index}` : line.productId;
                        const asset = line.oneOff
                          ? line.purchaseAsset
                          : subcategory?.purchaseAsset;
                        return (
                          <label key={overrideKey} className="grid gap-1 text-sm">
                            {t('orderEdit.nativeCost')} ·{' '}
                            {line.oneOff
                              ? (line.name ?? `#${index + 1}`)
                              : (subcategory?.products.find(
                                  (product) => product.id === line.productId,
                                )?.name ?? `#${index + 1}`)}{' '}
                            ·{' '}
                            {asset === 'HUAWEI'
                              ? t('commerce.points')
                              : currencyLabel(asset ?? 'USD', t)}
                            <input
                              className="field"
                              inputMode={asset === 'HUAWEI' ? 'numeric' : 'decimal'}
                              value={costOverrides[overrideKey] ?? ''}
                              onChange={(event) =>
                                setCostOverrides((current) => ({
                                  ...current,
                                  [overrideKey]: event.target.value,
                                }))
                              }
                            />
                          </label>
                        );
                      })}
                      {!invoiceOverrideValid || !costOverridesValid ? (
                        <p role="alert" className="text-sm text-destructive">
                          {t('commerce.editCheckoutInvalid')}
                        </p>
                      ) : (
                        <p className="text-xs text-slate-400">{t('commerce.editCheckoutHelp')}</p>
                      )}
                    </div>
                  ) : null}
                </>
              ) : null}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={fullyPaid}
                  onChange={(event) => setFullyPaid(event.target.checked)}
                />
                {t('commerce.fullyPaid', { defaultValue: 'Fully paid' })}
              </label>
              {!fullyPaid ? (
                <>
                  <p className="text-sm text-slate-400">
                    {t('commerce.partialCustomer', {
                      defaultValue:
                        'Partial payment requires a customer. The remaining balance becomes a debt in the sale currency.',
                    })}
                  </p>
                  <select
                    className="field"
                    aria-label={t('trade.customer')}
                    value={contactId}
                    onChange={(event) => setContactId(event.target.value)}
                  >
                    <option value="">{t('trade.customer')}</option>
                    {contacts.data?.map((contact) => (
                      <option key={contact.id} value={contact.id}>
                        {contact.name}
                      </option>
                    ))}
                  </select>
                  {!contactId ? (
                    <>
                      <input
                        className="field"
                        aria-label={t('trade.customer')}
                        placeholder={t('trade.customer')}
                        maxLength={200}
                        value={customerName}
                        onChange={(event) => setCustomerName(event.target.value)}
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
                  <label className="grid gap-1 text-sm">
                    {t('trade.paid')} · {saleCurrency}
                    <input
                      className="field"
                      inputMode="decimal"
                      value={paid}
                      onChange={(event) => setPaid(event.target.value)}
                    />
                  </label>
                </>
              ) : null}
              {quoting ? (
                <p role="status" className="text-sm text-slate-400">
                  {t('commerce.quoting', { defaultValue: 'Updating quote…' })}
                </p>
              ) : null}
              {quote ? (
                <div className="grid gap-2 rounded-2xl card-neon-purple p-4" aria-live="polite">
                  <p className="text-lg font-bold">
                    {t('trade.sellPrice')}: {formatAmount(quote.totalSellPrice)}{' '}
                    {quote.saleCurrency}
                  </p>
                  <p>
                    {t('trade.paid')}: {formatAmount(quote.paidAmount)} {quote.saleCurrency}
                  </p>
                  <p>
                    {t('commerce.remainder', { defaultValue: 'Remaining debt' })}:{' '}
                    {formatAmount(quote.debtAmount)} {quote.saleCurrency}
                  </p>
                  <p className="text-sm text-slate-400">
                    {t('commerce.actualCost', { defaultValue: 'Actual cost (information only)' })}:{' '}
                    {formatAmount(quote.costUsdSnapshot)} USD
                  </p>
                  <p className="text-sm text-slate-400">
                    {t('commerce.estimatedMargin', {
                      defaultValue: 'Estimated trading margin (information only)',
                    })}
                    : {formatAmount(quote.estimatedMarginUsd)} USD
                  </p>
                  {quote.lines.map((line, lineIndex) => (
                    <p
                      key={line.productId ?? `oneoff-${lineIndex}`}
                      className="text-sm text-slate-400"
                    >
                      {line.name ??
                        subcategory?.products.find((product) => product.id === line.productId)
                          ?.name}
                      :{' '}
                      {line.source === 'Stock'
                        ? t('trade.sourceStock')
                        : `${formatAmount(line.nativeUnitsTotal)} ${line.purchaseAsset === 'HUAWEI' ? t('commerce.points') : currencyLabel(line.purchaseAsset, t)}`}{' '}
                      · {formatAmount(line.lineCostUsd)} USD
                    </p>
                  ))}
                  {quote.needsReturnedConfirm ? (
                    <p className="text-sm text-amber-400">{t('trade.returned')}</p>
                  ) : null}
                  {quote.needsExpiredConfirm ? (
                    <p className="text-sm text-amber-400">
                      {t('commerce.expiryWarning', {
                        defaultValue: 'Some selected cards are expired or close to expiry.',
                      })}
                    </p>
                  ) : null}
                </div>
              ) : null}
              <Button
                className="sticky bottom-2 z-20"
                onClick={() => create.mutate()}
                disabled={!valid || !quote || quoting || create.isPending || saved}
              >
                <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                {t('trade.createOrder')}
              </Button>
            </>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {setupRequired ? (
            <Button variant="secondary" asChild>
              <Link to="/wallets/huawei">
                {t('commerce.openWalletSetup', { defaultValue: 'Set up opening balances' })}
              </Link>
            </Button>
          ) : null}
        </fieldset>
      )}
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

function updateLine(
  setLines: React.Dispatch<React.SetStateAction<LineDraft[]>>,
  index: number,
  patch: Partial<LineDraft>,
) {
  setLines((current) =>
    current.map((line, lineIndex) => (lineIndex === index ? { ...line, ...patch } : line)),
  );
}

function textOf(
  error: unknown,
  t: (key: string, options?: { defaultValue?: string }) => string,
): string {
  if (error instanceof ApiClientError) {
    return t(`errors.${error.code}`, { defaultValue: t('errors.generic') });
  }
  return t('errors.generic');
}
