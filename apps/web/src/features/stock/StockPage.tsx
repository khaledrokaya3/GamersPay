import { useMutation, useQuery } from '@tanstack/react-query';
import { Minus, Package, Plus, Upload } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiClientError, api, apiText, apiUpload } from '../../shared/api/client';
import { ActionLabel, Button } from '../../shared/ui/button';
import { Pager } from '../../shared/ui/data-list';
import { FileField } from '../../shared/ui/file-field';
import { Modal } from '../../shared/ui/modal';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';
import { StatusBadge } from '../../shared/ui/status';
import { startToast, toastTask } from '../../shared/ui/notify';
import { type CatalogTreeDto, moneyStringSchema, parseMoney } from '../../contract';
import { CatalogPicker, type CatalogSelection } from '../catalog/CatalogPicker';
import { invalidateFinancialQueries } from '../../shared/api/invalidate-financial';
import { formatAmount } from '../../shared/lib/format';
import {
  InventoryCrate3D,
  OrdersBox3D,
  TotalCapital3D,
  StockChart3D,
} from '../../shared/ui/illustrations';
import { StockImportResult, type StockImportResultData } from './StockImportResult';

type Tree = CatalogTreeDto;
interface ImportResult {
  valid: number;
  duplicates: number;
  invalid: number;
  pendingSync?: boolean;
}

interface PinRow {
  id: string;
  masked: string;
  code: string;
  costPrice: string;
  status: string;
  wasReturned: boolean;
  expiryState: 'ok' | 'expiring' | 'expired';
  addedAt: string;
}
interface PinPage {
  rows: PinRow[];
  total: number;
  page: number;
  pageSize: number;
}
interface BotPackageStock {
  id: number;
  productId: string | null;
  name: string;
  priceUsd: string;
  priceEgp: string;
  active: boolean;
  packageVersion?: number;
  archivedAt: string | null;
  available: number;
  sold: number;
  removed: number;
  stockValueUsd: string | null;
}
interface BotPinPage {
  rows: Array<{
    id: string;
    code: string;
    status: 'available' | 'sold' | 'removed';
    costUsd: string | null;
    createdAt: string;
    soldAt: string | null;
    removedAt: string | null;
  }>;
  total: number;
  page: number;
  pageSize: number;
}
export function StockPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const tree = useQuery({ queryKey: ['catalog'], queryFn: () => api<Tree>('/catalog/tree') });
  const hasBotSub = useMemo(
    () => tree.data?.games.some((g) => g.subcategories.some((s) => s.stockOwner === 'bot')),
    [tree.data],
  );
  const botPackages = useQuery({
    queryKey: ['bot', 'packages'],
    queryFn: () => api<BotPackageStock[]>('/bot/packages'),
    enabled: Boolean(hasBotSub),
  });

  const pickerTree = useMemo(() => {
    if (!tree.data) return tree.data;
    const packagesByProduct = new Map(
      (botPackages.data ?? [])
        .filter((pkg) => pkg.productId)
        .map((pkg) => [pkg.productId!.toLowerCase(), pkg]),
    );
    return {
      ...tree.data,
      games: tree.data.games.map((game) => ({
        ...game,
        subcategories: game.subcategories.map((sub) => {
          if (sub.stockOwner === 'bot' && botPackages.data) {
            const activeBotPackages = botPackages.data.filter(
              (pkg) => pkg.active && !pkg.archivedAt,
            );
            return {
              ...sub,
              products: activeBotPackages.map((pkg) => {
                const existing = sub.products.find(
                  (p) => p.id.toLowerCase() === pkg.productId?.toLowerCase(),
                );
                return {
                  id: pkg.productId || existing?.id || String(pkg.id),
                  name: pkg.name,
                  purchasePrice: pkg.priceUsd,
                  defaultSellPrice: pkg.priceUsd,
                  pricingVersion: pkg.packageVersion ?? 1,
                  pricingReady: { stock: true, procurement: true },
                  stockCount: pkg.available,
                  stockValue: pkg.stockValueUsd ?? '0.0000',
                  active: true,
                };
              }),
            };
          }
          return {
            ...sub,
            products: sub.products
              .filter((p) => p.active !== false)
              .map((product) => {
                const pkg = packagesByProduct.get(product.id.toLowerCase());
                return pkg === undefined ? product : { ...product, stockCount: pkg.available };
              }),
          };
        }),
      })),
    };
  }, [botPackages.data, tree.data]);

  const products = useMemo(
    () =>
      (pickerTree?.games ?? []).flatMap((game) =>
        game.subcategories
          .filter((sub) => sub.fulfillmentKind === 'Cards')
          .flatMap((sub) =>
            sub.products.map((product) => ({
              ...product,
              label: `${game.name} / ${sub.name} / ${product.name}`,
            })),
          ),
      ),
    [pickerTree],
  );
  const [productId, setProductId] = useState(params.get('product') ?? '');
  const [selection, setSelection] = useState<CatalogSelection>({
    gameId: '',
    subcategoryId: '',
    productId: '',
  });
  const importCommands = useRef(new Map<string, string>());
  const removeCommands = useRef(new Map<string, string>());
  const lastImport = useRef('');
  const [removing, setRemoving] = useState(false);
  const [codes, setCodes] = useState('');
  const [costOverride, setCostOverride] = useState<string | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removeCount, setRemoveCount] = useState('');
  const [importOpen, setImportOpen] = useState(params.get('import') === '1');
  const [importMode, setImportMode] = useState<'text' | 'file'>('text');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const [_importResult, setImportResult] = useState<ImportResult | null>(null);
  const [importResultData, setImportResultData] = useState<StockImportResultData | null>(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const games = useMemo(
    () =>
      (pickerTree?.games ?? []).filter((game) =>
        game.subcategories.some((sub) => sub.fulfillmentKind === 'Cards'),
      ),
    [pickerTree],
  );
  const deepGame = games.find((game) =>
    game.subcategories.some((sub) => sub.products.some((product) => product.id === productId)),
  );
  const activeGame = games.find((game) => game.id === selection.gameId) ?? deepGame ?? games[0];
  const cardSubs = (activeGame?.subcategories ?? []).filter(
    (sub) => sub.fulfillmentKind === 'Cards',
  );
  const activeSub =
    cardSubs.find((sub) => sub.id === selection.subcategoryId) ??
    cardSubs.find((sub) => sub.products.some((product) => product.id === productId)) ??
    cardSubs[0];
  const activeProduct =
    activeSub?.products.find((product) => product.id === (selection.productId || productId))?.id ??
    activeSub?.products[0]?.id ??
    '';
  const selectedProduct = activeSub?.products.find((product) => product.id === activeProduct);
  const defaultCost =
    costOverride ??
    (selectedProduct?.purchasePrice == null ? '' : formatAmount(selectedProduct.purchasePrice));
  const pickerSelection = {
    gameId: activeGame?.id ?? '',
    subcategoryId: activeSub?.id ?? '',
    productId: activeProduct,
  };
  const isGearUp = activeSub?.stockOwner === 'bot';
  const selectedBotPackage = botPackages.data?.find(
    (pkg) =>
      pkg.productId?.toLowerCase() === activeProduct.toLowerCase() ||
      String(pkg.id) === activeProduct,
  );
  const botPins = useQuery({
    queryKey: ['bot-pins', selectedBotPackage?.id, query, page],
    queryFn: () =>
      api<BotPinPage>(
        `/bot/packages/${selectedBotPackage!.id}/pins?${new URLSearchParams({
          status: 'all',
          search: query,
          page: String(page),
          pageSize: String(pageSize),
        })}`,
      ),
    enabled: isGearUp && Boolean(selectedBotPackage),
  });
  const pins = useQuery({
    queryKey: ['pins', activeProduct, query, page],
    queryFn: () => {
      const params = new URLSearchParams({
        productId: activeProduct,
        warningDays: '3',
        status: 'all',
        search: query,
        sort: 'newest',
        page: String(page),
        pageSize: String(pageSize),
      });
      return api<PinPage>(`/inventory/pins?${params.toString()}`);
    },
    enabled: Boolean(activeProduct) && !isGearUp,
  });
  const inStock = useQuery({
    queryKey: ['in-stock-count', activeProduct],
    queryFn: () =>
      api<PinPage>(
        `/inventory/pins?${new URLSearchParams({
          productId: activeProduct,
          status: 'InStock',
          page: '1',
          pageSize: '1',
        }).toString()}`,
      ),
    enabled: Boolean(activeProduct) && !isGearUp,
  });
  const rows = pins.data?.rows ?? [];
  const total = pins.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const inStockCount = isGearUp ? (selectedBotPackage?.available ?? 0) : (inStock.data?.total ?? 0);
  const requestedRemoval = Number(removeCount);
  const canRemove =
    Number.isInteger(requestedRemoval) &&
    requestedRemoval > 0 &&
    requestedRemoval <= Math.min(500, inStockCount);

  function rowsFromText(): { line: number; code: string }[] {
    return codes
      .split(/\r?\n/)
      .map((code) => code.trim())
      .filter(Boolean)
      .map((code, index) => ({ line: index + 1, code }));
  }

  const runImport = useMutation({
    mutationFn: async () => {
      const sharedCodes = isGearUp
        ? importMode === 'file' && file
          ? (await readGearUpFile(file))
              .split(/\r?\n/)
              .map((code) => code.trim())
              .filter(Boolean)
          : rowsFromText().map((row) => row.code)
        : null;
      const fingerprint = JSON.stringify(
        isGearUp
          ? {
              packageId: selectedBotPackage?.id,
              codes: sharedCodes,
              unitCostUsd: defaultCost,
            }
          : {
              productId: activeProduct,
              codes,
              defaultCost,
              mode: importMode,
              file: file ? [file.name, file.size, file.lastModified] : null,
            },
      );
      const operationId = importCommands.current.get(fingerprint) ?? crypto.randomUUID();
      importCommands.current.set(fingerprint, operationId);
      lastImport.current = fingerprint;
      if (isGearUp) {
        if (!selectedBotPackage) throw new ApiClientError(409, 'CONFLICT');
        return api<ImportResult>(`/bot/packages/${selectedBotPackage.id}/pins/import`, {
          method: 'POST',
          body: { codes: sharedCodes, unitCostUsd: defaultCost, operationId },
        });
      }
      if (importMode === 'file' && file) {
        const form = new FormData();
        form.set('file', file);
        form.set('productId', activeProduct);
        form.set('operationId', operationId);
        if (defaultCost) form.set('defaultCost', defaultCost);
        return apiUpload<ImportResult>('/inventory/import-file', form);
      }
      return api<ImportResult>('/inventory/import', {
        method: 'POST',
        body: {
          productId: activeProduct,
          operationId,
          defaultCost: defaultCost || null,
          rows: rowsFromText(),
        },
      });
    },
    onMutate: () => {
      setError(null);
      setSetupRequired(false);
      setImportResult(null);
      return startToast(t('toast.importing'));
    },
    onSuccess: (result, _vars, note) => {
      if (result.valid === 0) note.warn(t('toast.importEmpty'));
      else if (result.pendingSync) note.warn(t('toast.importPendingSync', { count: result.valid }));
      else note.succeed(t('toast.imported', { count: result.valid }));
      setImportResult(result);
      if (!isGearUp) {
        setImportResultData(result as StockImportResultData);
        setImportOpen(false);
      }
      setCodes('');
      setFile(null);
      importCommands.current.delete(lastImport.current);
      void invalidateFinancialQueries();
      void botPackages.refetch();
    },
    onError: (cause, _vars, note) => {
      note?.fail(cause);
      setSetupRequired(
        cause instanceof ApiClientError && cause.code === 'BOOKKEEPING_SETUP_REQUIRED',
      );
      setError(
        cause instanceof ApiClientError
          ? t(`errors.${cause.code}`, { defaultValue: t('errors.generic') })
          : t('errors.generic'),
      );
    },
  });

  async function readGearUpFile(upload: File): Promise<string> {
    if (!/\.txt$/i.test(upload.name)) throw new ApiClientError(400, 'VALIDATION_ERROR');
    return upload.text();
  }

  async function removePins(): Promise<void> {
    setRemoving(true);
    setError(null);
    try {
      let text: string;
      if (isGearUp) {
        if (!selectedBotPackage) throw new ApiClientError(409, 'CONFLICT');
        const body = { count: requestedRemoval };
        const fingerprint = JSON.stringify([selectedBotPackage.id, body]);
        const operationId = removeCommands.current.get(fingerprint) ?? crypto.randomUUID();
        removeCommands.current.set(fingerprint, operationId);
        const result = await api<{ codes: string[]; removed: number }>(
          `/bot/packages/${selectedBotPackage.id}/pins/remove`,
          {
            method: 'POST',
            body: { ...body, operationId },
          },
        );
        text = result.codes.join('\n');
        removeCommands.current.delete(fingerprint);
      } else {
        const body = { productId: activeProduct, count: requestedRemoval };
        const fingerprint = JSON.stringify(['inventory', body]);
        const operationId = removeCommands.current.get(fingerprint) ?? crypto.randomUUID();
        removeCommands.current.set(fingerprint, operationId);
        text = await apiText('/inventory/remove-count', {
          ...body,
          operationId,
        });
        removeCommands.current.delete(fingerprint);
      }
      saveText(text, 'removed-pins.txt');
      setRemoveOpen(false);
      setRemoveCount('');
      await invalidateFinancialQueries();
      if (isGearUp) await botPackages.refetch();
    } catch (cause) {
      setError(
        cause instanceof ApiClientError
          ? t(`errors.${cause.code}`, { defaultValue: t('errors.generic') })
          : t('errors.generic'),
      );
      throw cause;
    } finally {
      setRemoving(false);
    }
  }

  const totalPins = products.reduce((sum, p) => sum + (p.stockCount || 0), 0);
  const totalValue = products.reduce((sum, p) => sum.plus(p.stockValue || '0'), parseMoney('0'));
  const displayedTotalPins = isGearUp
    ? (botPackages.data?.reduce((sum, pkg) => sum + pkg.available, 0) ?? 0)
    : totalPins;
  const displayedTotalValue = isGearUp
    ? botPackages.data?.some((pkg) => pkg.stockValueUsd == null)
      ? null
      : (botPackages.data?.reduce(
          (sum, pkg) => sum.plus(pkg.stockValueUsd ?? '0'),
          parseMoney('0'),
        ) ?? parseMoney('0'))
    : totalValue;

  const outOfStockCount = isGearUp
    ? (botPackages.data?.filter((pkg) => pkg.active && !pkg.archivedAt && pkg.available === 0)
        .length ?? 0)
    : products.filter((p) => (p.stockCount || 0) === 0).length;

  return (
    <section className="mx-auto max-w-6xl">
      <PageHeader title={t('stock.title')} icon={Package} />

      {/* 4 Summary Cards with 3D Cyber Illustrations */}
      <div className="mb-6 grid gap-3 grid-cols-2 lg:grid-cols-4">
        {/* Card 1: Total Active Codes */}
        <div className="stat-card stat-card-purple flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-purple-200/90">
                {t('stock.totalActive')}
              </p>
              <p className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black text-white tabular-nums">
                {displayedTotalPins.toLocaleString()}
              </p>
              <span className="text-[10px] sm:text-xs font-semibold text-purple-300/80">
                {t('stock.codes', { defaultValue: 'Codes' })}
              </span>
            </div>
            <InventoryCrate3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
          </div>
        </div>

        {/* Card 2: Selected Product Stock */}
        <div className="stat-card stat-card-emerald flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-emerald-200/90">
                {t('stock.selectedStock')}
              </p>
              <p className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black text-[#00e676] tabular-nums">
                {inStockCount.toLocaleString()}
              </p>
              <span className="text-[10px] sm:text-xs font-semibold text-emerald-300/80 truncate block max-w-[120px]">
                {selectedProduct?.name || selectedBotPackage?.name || t('stock.selectAProduct')}
              </span>
            </div>
            <OrdersBox3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
          </div>
        </div>

        {/* Card 3: Total Inventory Valuation */}
        <div className="stat-card stat-card-amber flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-amber-200/90">
                {t('stock.totalStockValuation')}
              </p>
              <p className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black text-amber-300 tabular-nums">
                {displayedTotalValue
                  ? formatAmount(displayedTotalValue.toString())
                  : t('bot.unknownStockCost')}
              </p>
              <span className="text-[10px] sm:text-xs font-semibold text-amber-300/80">USD</span>
            </div>
            <TotalCapital3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
          </div>
        </div>

        {/* Card 4: Out of Stock Alert */}
        <div
          className={`stat-card flex flex-col justify-between ${outOfStockCount > 0 ? 'stat-card-rose' : 'stat-card-sky'}`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p
                className={`text-[10px] sm:text-xs font-black uppercase tracking-wider ${outOfStockCount > 0 ? 'text-rose-200/90' : 'text-sky-200/90'}`}
              >
                {t('stock.outOfStockAlert')}
              </p>
              <p
                className={`mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black tabular-nums ${outOfStockCount > 0 ? 'text-rose-400' : 'text-cyan-300'}`}
              >
                {outOfStockCount}
              </p>
              <span
                className={`text-[10px] sm:text-xs font-semibold ${outOfStockCount > 0 ? 'text-rose-300' : 'text-cyan-300/80'}`}
              >
                {outOfStockCount > 0 ? t('stock.needsRestock') : t('stock.allStocked')}
              </span>
            </div>
            <StockChart3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
          </div>
        </div>
      </div>

      {importResultData ? (
        <StockImportResult
          data={importResultData}
          productName={
            selectedProduct
              ? `${activeGame?.name ?? ''} / ${activeSub?.name ?? ''} / ${selectedProduct.name}`
              : undefined
          }
          onClose={() => setImportResultData(null)}
          onRefreshStock={() => {
            void pins.refetch();
            void inStock.refetch();
          }}
        />
      ) : (
        <>
          <div className="mb-4 grid min-w-0 gap-3 rounded-2xl bg-[#0c1222]/90 border border-slate-800/80 p-4 shadow-lg backdrop-blur-sm">
            <CatalogPicker
              tree={pickerTree ?? { games: [] }}
              mode="all"
              cardsOnly
              selection={pickerSelection}
              onChange={(next) => {
                setSelection(next);
                setProductId(next.productId);
                setCostOverride(null);
                setPage(1);
                setImportOpen(false);
                setRemoveOpen(false);
                setCodes('');
                setFile(null);
              }}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={isGearUp ? !selectedBotPackage : !activeProduct}
                onClick={() => {
                  setError(null);
                  setImportResult(null);
                  setCostOverride(null);
                  setImportOpen(true);
                }}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('trade.addCodes')}
              </Button>
              <Button
                variant="danger"
                disabled={inStockCount === 0 || removing}
                onClick={() => {
                  setRemoveCount('');
                  setError(null);
                  setRemoveOpen(true);
                }}
              >
                <Minus className="h-4 w-4" aria-hidden="true" />
                {t('trade.remove')}
              </Button>
            </div>
          </div>
          <Modal
            open={importOpen}
            onOpenChange={(open) => {
              if (open) setCostOverride(null);
              setImportOpen(open);
              if (!open) {
                setError(null);
                setImportResult(null);
              }
            }}
            title={t('trade.importCodes')}
          >
            <div className="mb-3 flex gap-2">
              <Button
                type="button"
                variant={importMode === 'text' ? 'primary' : 'secondary'}
                onClick={() => {
                  setImportMode('text');
                  setFile(null);
                }}
              >
                {t('trade.pasteCodes')}
              </Button>
              <Button
                type="button"
                variant={importMode === 'file' ? 'primary' : 'secondary'}
                onClick={() => {
                  setImportMode('file');
                  setCodes('');
                }}
              >
                {t('trade.chooseFile')}
              </Button>
            </div>
            {importMode === 'text' ? (
              <textarea
                className="min-h-28 w-full rounded-xl border border-border bg-background p-3"
                placeholder={t('trade.codes')}
                value={codes}
                onChange={(event) => setCodes(event.target.value)}
              />
            ) : (
              <FileField
                label={t('trade.file')}
                accept={isGearUp ? '.txt' : '.txt,.csv,.xlsx'}
                required
                file={file}
                onChange={(upload) => {
                  if (isGearUp && upload && !/\.txt$/i.test(upload.name)) {
                    setFile(null);
                    setError(t('bot.txtOnly'));
                    return;
                  }
                  setError(null);
                  setFile(upload);
                }}
              />
            )}
            <input
              className="field mt-3"
              placeholder={t('commerce.stockUnitCost', {
                defaultValue: 'USD purchase cost per card',
              })}
              aria-label={t('commerce.stockUnitCost', {
                defaultValue: 'USD purchase cost per card',
              })}
              value={defaultCost}
              onChange={(event) => setCostOverride(event.target.value)}
              inputMode="decimal"
            />
            {isGearUp ? (
              <p className="mt-2 text-xs text-slate-400">{t('bot.sharedImportHint')}</p>
            ) : null}
            {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
            {setupRequired ? (
              <Link className="text-sm underline" to="/wallets/huawei">
                {t('commerce.opening.title', { defaultValue: 'Set opening balances' })}
              </Link>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                onClick={() => runImport.mutate()}
                disabled={
                  (isGearUp ? !selectedBotPackage : !activeProduct) ||
                  runImport.isPending ||
                  !moneyStringSchema.safeParse(defaultCost).success ||
                  Number(defaultCost) < 0 ||
                  (importMode === 'file' ? !file : !codes.trim())
                }
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                {runImport.isPending ? t('common.loading') : t('trade.importCodes')}
              </Button>
              <Button variant="secondary" onClick={() => setImportOpen(false)}>
                <ActionLabel kind="cancel" />
              </Button>
            </div>
          </Modal>
          <Modal open={removeOpen} onOpenChange={setRemoveOpen} title={t('trade.remove')}>
            <div className="grid gap-3">
              <p className="text-sm text-muted-foreground">
                {t('trade.removeInStockHint', { count: inStockCount })}
              </p>
              <label className="grid gap-1 text-sm font-medium">
                {t('trade.removeInStockCount')}
                <input
                  className="field"
                  value={removeCount}
                  onChange={(event) => setRemoveCount(event.target.value)}
                  inputMode="numeric"
                  min="1"
                  max={Math.min(500, inStockCount)}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="danger"
                  disabled={!canRemove || removing}
                  onClick={() =>
                    toastTask(removePins(), {
                      loading: t('toast.removing'),
                      success: t('toast.removed'),
                    })
                  }
                >
                  <Minus className="h-4 w-4" aria-hidden="true" />
                  {t('common.confirm')}
                </Button>
                <Button variant="secondary" onClick={() => setRemoveOpen(false)}>
                  <ActionLabel kind="cancel" />
                </Button>
              </div>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
          </Modal>
          {tree.isLoading || pins.isLoading || botPackages.isLoading || botPins.isLoading ? (
            <ListSkeleton />
          ) : isGearUp && botPackages.isError ? (
            <p role="alert" className="text-destructive">
              {t('common.error')}
            </p>
          ) : isGearUp ? (
            <div className="grid gap-3">
              <div className="rounded-2xl border border-purple-500/30 bg-[#0c1222]/90 p-4">
                <p className="font-semibold">
                  {selectedBotPackage?.name ?? t('catalog.noProducts')}
                </p>
                <p className="mt-2 text-sm text-slate-300">
                  {t('bot.available')}: {selectedBotPackage?.available ?? 0} · {t('bot.sold')}:{' '}
                  {selectedBotPackage?.sold ?? 0} · {t('bot.removed')}:{' '}
                  {selectedBotPackage?.removed ?? 0}
                </p>
                <p className="mt-1 text-xs text-slate-400">{t('bot.sharedStock')}</p>
              </div>
              <BotPinList
                pins={botPins.data?.rows ?? []}
                total={botPins.data?.total ?? 0}
                page={page}
                pages={Math.max(1, Math.ceil((botPins.data?.total ?? 0) / pageSize))}
                query={query}
                setQuery={(value) => {
                  setQuery(value);
                  setPage(1);
                }}
                setPage={setPage}
              />
            </div>
          ) : (
            <PinList
              pins={rows}
              total={total}
              page={page}
              pages={pages}
              query={query}
              setQuery={(value) => {
                setQuery(value);
                setPage(1);
              }}
              setPage={setPage}
            />
          )}
        </>
      )}
    </section>
  );
}

function BotPinList({
  pins,
  total,
  page,
  pages,
  query,
  setQuery,
  setPage,
}: {
  pins: BotPinPage['rows'];
  total: number;
  page: number;
  pages: number;
  query: string;
  setQuery: (value: string) => void;
  setPage: (value: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <input
          className="field min-w-0 flex-1"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('common.search')}
          aria-label={t('common.search')}
        />
      </div>
      {total === 0 ? (
        <EmptyState title={t('stock.empty')} body={t('stock.emptyHint')} icon={Package} />
      ) : (
        <ul className="grid gap-2">
          {pins.map((pin) => (
            <li
              key={pin.id}
              className="flex min-w-0 flex-col gap-2 rounded-xl bg-card p-3 ring-1 ring-border sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1">
                <p className="font-mono text-sm break-all">{pin.code}</p>
                <p className="text-xs text-muted-foreground">
                  {pin.costUsd ? `$${formatAmount(pin.costUsd)}` : t('bot.unknownStockCost')}
                </p>
              </div>
              <StatusBadge status={pin.status} />
            </li>
          ))}
        </ul>
      )}
      <Pager page={page} pages={pages} total={total} onPage={setPage} />
    </div>
  );
}

function PinList({
  pins,
  total,
  page,
  pages,
  query,
  setQuery,
  setPage,
}: {
  pins: PinRow[];
  total: number;
  page: number;
  pages: number;
  query: string;
  setQuery: (value: string) => void;
  setPage: (value: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <input
          className="field min-w-0 flex-1"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('common.search')}
          aria-label={t('common.search')}
        />
      </div>
      {total === 0 ? (
        <EmptyState title={t('stock.empty')} body={t('stock.emptyHint')} icon={Package} />
      ) : (
        <ul className="grid gap-2">
          {pins.map((pin) => (
            <li
              key={pin.id}
              className="flex min-w-0 flex-col gap-2 rounded-xl bg-card p-3 ring-1 ring-border sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1">
                <p className="font-mono text-sm break-all">{pin.code}</p>
                <p className="text-xs text-muted-foreground">${formatAmount(pin.costPrice)}</p>
              </div>
              <StatusBadge status={pin.status} />
            </li>
          ))}
        </ul>
      )}
      <Pager
        page={page}
        pages={pages}
        total={total}
        onPage={(value) => {
          setPage(value);
        }}
      />
    </div>
  );
}

function saveText(text: string, filename: string): void {
  const blob = new Blob([text.endsWith('\n') ? text : `${text}\n`], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
