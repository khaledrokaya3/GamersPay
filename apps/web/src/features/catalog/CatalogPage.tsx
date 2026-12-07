import {
  type CatalogTreeDto,
  type CatalogGameDto,
  type CatalogSubcategoryDto,
  type CatalogProductDto,
  type FulfillmentKind,
  type PurchaseAsset,
} from '../../contract';
import { useQuery } from '@tanstack/react-query';
import { Gamepad2, Layers3, Package, Pencil, Plus, RotateCcw, Tags } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiClientError, api, apiUpload } from '../../shared/api/client';
import { invalidateFinancialQueries } from '../../shared/api/invalidate-financial';
import { GameImage } from './CatalogPicker';
import { FileField } from '../../shared/ui/file-field';
import { cn } from '../../shared/lib/cn';
import { formatAmount, currencyLabel } from '../../shared/lib/format';
import { ActionLabel, Button } from '../../shared/ui/button';
import { ConfirmButton } from '../../shared/ui/confirm';
import { Modal } from '../../shared/ui/modal';
import { toastTask } from '../../shared/ui/notify';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';

type ProductNode = CatalogProductDto;
const gearUpGameId = '70aa0000-0000-4000-8000-000000000001';
const gearUpSubcategoryId = '70aa0000-0000-4000-8000-000000000002';
type SubNode = CatalogSubcategoryDto;
type GameNode = CatalogGameDto;
type Tree = CatalogTreeDto;
type BotPackage = {
  id: number;
  productId: string | null;
  name: string;
  priceUsd: string;
  priceEgp: string;
  active: boolean;
  packageVersion: number;
  archivedAt: string | null;
  available: number;
  sold: number;
  removed: number;
};

type Editing =
  | { type: 'game'; game: GameNode }
  | { type: 'sub'; sub: SubNode }
  | { type: 'product'; product: ProductNode }
  | null;

function usd(value: string, locale: string): string {
  return `$${formatAmount(value, locale)}`;
}

export function CatalogPage() {
  const { t, i18n } = useTranslation();
  const [includeArchived, setIncludeArchived] = useState(false);
  const tree = useQuery({
    queryKey: includeArchived ? ['catalog', 'archived'] : ['catalog'],
    queryFn: () => api<Tree>(includeArchived ? '/catalog/tree?archived=1' : '/catalog/tree'),
  });
  const botPackages = useQuery({
    queryKey: ['bot', 'packages'],
    queryFn: () => api<BotPackage[]>('/bot/packages'),
  });
  const [selectedGameId, setSelectedGameId] = useState('');
  const [selectedSubId, setSelectedSubId] = useState('');
  const [adding, setAdding] = useState<'game' | 'sub' | 'product' | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const games = useMemo(() => tree.data?.games ?? [], [tree.data?.games]);
  const selectedGame = games.find((game) => game.id === selectedGameId) ?? games[0] ?? null;
  const selectedSub =
    selectedGame?.subcategories.find((sub) => sub.id === selectedSubId) ??
    selectedGame?.subcategories[0] ??
    null;
  const totals = useMemo(
    () => ({
      games: games.length,
      subs: games.reduce((sum, game) => sum + game.subcategories.length, 0),
      products: games.reduce(
        (sum, game) =>
          sum + game.subcategories.reduce((subSum, sub) => subSum + sub.products.length, 0),
        0,
      ),
    }),
    [games],
  );
  const refresh = invalidateFinancialQueries;

  return (
    <section className="mx-auto max-w-6xl">
      <PageHeader title={t('catalog.title')} icon={Gamepad2}>
        <label className="inline-flex items-center gap-2 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(event) => setIncludeArchived(event.target.checked)}
          />
          {t('catalog.showArchived', { defaultValue: 'Show archived' })}
        </label>
        <Button onClick={() => setAdding('game')}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('trade.addGame')}
        </Button>
      </PageHeader>

      {tree.isLoading ? (
        <ListSkeleton />
      ) : games.length === 0 ? (
        <EmptyState title={t('catalog.empty')} body={t('catalog.emptyHint')} icon={Gamepad2} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <aside className="grid content-start gap-3">
            <div className="grid grid-cols-3 gap-2">
              <Metric icon={Gamepad2} value={totals.games} label={t('catalog.games')} />
              <Metric icon={Layers3} value={totals.subs} label={t('catalog.subcategories')} />
              <Metric icon={Package} value={totals.products} label={t('catalog.products')} />
            </div>
            <div className="rounded-2xl border border-slate-800/80 bg-[#0c1222]/90 p-2.5 shadow-lg backdrop-blur-sm">
              {games.map((game) => (
                <button
                  key={game.id}
                  type="button"
                  className={cn(
                    'flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-start text-sm font-semibold transition-all duration-200',
                    selectedGame?.id === game.id
                      ? 'bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-700 text-white shadow-[0_0_12px_rgba(147,51,234,0.4)]'
                      : 'text-slate-300 hover:bg-[#121c33]',
                  )}
                  onClick={() => {
                    setSelectedGameId(game.id);
                    setSelectedSubId(game.subcategories[0]?.id ?? '');
                  }}
                >
                  <GameImage url={game.imageUrl} name={game.name} />
                  <span className="min-w-0 flex-1 truncate">{game.name}</span>
                  <span className="shrink-0 tabular-nums text-xs opacity-75">
                    {game.subcategories.length}
                  </span>
                </button>
              ))}
            </div>
          </aside>

          {selectedGame ? (
            <div className="grid gap-4 lg:grid-cols-[minmax(14rem,0.45fr)_minmax(0,0.55fr)]">
              <section className="rounded-2xl border border-slate-800/80 bg-[#0c1222]/90 p-4 shadow-lg backdrop-blur-sm">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-400">{t('catalog.game')}</p>
                    <h2 className="truncate text-xl font-bold text-white">{selectedGame.name}</h2>
                  </div>
                  {selectedGame.archivedAt ? (
                    <Button
                      variant="secondary"
                      size="icon"
                      aria-label={t('catalog.restore', { defaultValue: 'Restore' })}
                      title={t('catalog.restore', { defaultValue: 'Restore' })}
                      onClick={() =>
                        toastTask(
                          api(`/catalog/games/${selectedGame.id}/restore`, {
                            method: 'POST',
                            body: {},
                          }).then(refresh),
                          { loading: t('toast.restoring'), success: t('toast.restored') },
                        )
                      }
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  ) : null}
                  {selectedGame.id.toLowerCase() !== gearUpGameId && (
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        size="icon"
                        aria-label={t('common.edit')}
                        title={t('common.edit')}
                        onClick={() => setEditing({ type: 'game', game: selectedGame })}
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <ConfirmButton
                        label={t('common.remove')}
                        title={t('confirm.title')}
                        body={t('confirm.body')}
                        iconOnly
                        onConfirm={() =>
                          toastTask(
                            api(`/catalog/games/${selectedGame.id}/archive`, {
                              method: 'POST',
                              body: {},
                            }).then(refresh),
                            { loading: t('toast.removing'), success: t('toast.removed') },
                          )
                        }
                      />
                    </div>
                  )}
                </div>
                <Button
                  className="mb-3 w-full"
                  variant="secondary"
                  onClick={() => setAdding('sub')}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {t('trade.addSub')}
                </Button>
                <div className="grid gap-2">
                  {selectedGame.subcategories.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      className={cn(
                        'rounded-xl p-3 text-start ring-1 ring-border',
                        selectedSub?.id === sub.id ? 'bg-secondary' : 'bg-background',
                      )}
                      onClick={() => setSelectedSubId(sub.id)}
                    >
                      <span className="block truncate font-medium">{sub.name}</span>
                      <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span>{t(`commerce.${sub.fulfillmentKind}`)}</span>
                        <span>
                          {sub.purchaseAsset === 'USD'
                            ? t('commerce.visa')
                            : sub.purchaseAsset === 'HUAWEI'
                              ? t('commerce.huaweiPoints')
                              : currencyLabel(sub.purchaseAsset, t)}
                        </span>
                        <span>{t('catalog.productCount', { count: sub.products.length })}</span>
                        {sub.stockOwner === 'bot' ? (
                          <span>
                            {t('bot.packageCount', {
                              defaultValue: '{{count}} packages',
                              count: botPackages.data?.length ?? 0,
                            })}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="rounded-xl bg-card p-4 ring-1 ring-border">
                {selectedSub ? (
                  <>
                    <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-muted-foreground">
                          {t('catalog.subcategory')}
                        </p>
                        <h2 className="truncate text-xl font-semibold">{selectedSub.name}</h2>
                      </div>
                      {selectedSub.archivedAt ? (
                        <Button
                          variant="secondary"
                          size="icon"
                          aria-label={t('catalog.restore', { defaultValue: 'Restore' })}
                          title={t('catalog.restore', { defaultValue: 'Restore' })}
                          onClick={() =>
                            toastTask(
                              api(`/catalog/subcategories/${selectedSub.id}/restore`, {
                                method: 'POST',
                                body: {},
                              }).then(refresh),
                              { loading: t('toast.restoring'), success: t('toast.restored') },
                            )
                          }
                        >
                          <RotateCcw className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      ) : null}
                      {selectedSub.id.toLowerCase() !== gearUpSubcategoryId && (
                        <div className="flex gap-2">
                          <Button
                            variant="secondary"
                            size="icon"
                            aria-label={t('common.edit')}
                            title={t('common.edit')}
                            onClick={() => setEditing({ type: 'sub', sub: selectedSub })}
                          >
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </Button>
                          <ConfirmButton
                            label={t('common.remove')}
                            title={t('confirm.title')}
                            body={t('confirm.body')}
                            iconOnly
                            onConfirm={() =>
                              toastTask(
                                api(`/catalog/subcategories/${selectedSub.id}/archive`, {
                                  method: 'POST',
                                  body: {},
                                }).then(refresh),
                                { loading: t('toast.removing'), success: t('toast.removed') },
                              )
                            }
                          />
                        </div>
                      )}
                    </div>
                    {selectedSub.stockOwner === 'bot' ? (
                      <GearPackageManager
                        packages={botPackages.data ?? []}
                        loading={botPackages.isLoading}
                        failed={botPackages.isError}
                        refresh={async () => {
                          await botPackages.refetch();
                          await refresh();
                        }}
                      />
                    ) : (
                      <>
                        <Button
                          className="mb-3 w-full"
                          variant="secondary"
                          onClick={() => setAdding('product')}
                        >
                          <Plus className="h-4 w-4" aria-hidden="true" />
                          {t('trade.addProduct')}
                        </Button>
                        {selectedSub.products.length === 0 ? (
                          <EmptyState
                            title={t('catalog.noProducts')}
                            body={t('catalog.noProductsHint')}
                            icon={Package}
                          />
                        ) : (
                          <ul className="grid gap-2">
                            {selectedSub.products.map((product) => (
                              <li
                                key={product.id}
                                className="flex flex-col gap-3 rounded-xl bg-background p-3 ring-1 ring-border sm:flex-row sm:items-center sm:justify-between"
                              >
                                <div className="min-w-0">
                                  <p className="break-words font-medium">{product.name}</p>
                                  <p className="mt-1 flex flex-wrap gap-3 text-sm text-muted-foreground">
                                    <span>
                                      {t('trade.stockCount', {
                                        count: product.stockCount,
                                      })}
                                    </span>
                                    <span>{usd(product.stockValue, i18n.language)}</span>
                                    <span>
                                      {t('commerce.buyUnitPrice', {
                                        defaultValue: 'Purchase price per product',
                                      })}
                                      :{' '}
                                      {product.purchasePrice == null
                                        ? '—'
                                        : formatAmount(product.purchasePrice, i18n.language)}{' '}
                                      {selectedSub.purchaseAsset}
                                    </span>
                                    {product.defaultSellPrice ? (
                                      <span>{usd(product.defaultSellPrice, i18n.language)}</span>
                                    ) : null}
                                  </p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                  {product.archivedAt ? (
                                    <Button
                                      variant="secondary"
                                      size="icon"
                                      aria-label={t('catalog.restore', { defaultValue: 'Restore' })}
                                      title={t('catalog.restore', { defaultValue: 'Restore' })}
                                      onClick={() =>
                                        toastTask(
                                          api(`/catalog/products/${product.id}/restore`, {
                                            method: 'POST',
                                            body: {},
                                          }).then(refresh),
                                          {
                                            loading: t('toast.restoring'),
                                            success: t('toast.restored'),
                                          },
                                        )
                                      }
                                    >
                                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                                    </Button>
                                  ) : null}
                                  <Button
                                    variant="secondary"
                                    size="icon"
                                    aria-label={t('common.edit')}
                                    title={t('common.edit')}
                                    onClick={() => setEditing({ type: 'product', product })}
                                  >
                                    <Pencil className="h-4 w-4" aria-hidden="true" />
                                  </Button>
                                  <ConfirmButton
                                    label={t('common.remove')}
                                    title={t('confirm.title')}
                                    body={t('confirm.body')}
                                    iconOnly
                                    onConfirm={() =>
                                      toastTask(
                                        api(`/catalog/products/${product.id}/archive`, {
                                          method: 'POST',
                                          body: {},
                                        }).then(refresh),
                                        {
                                          loading: t('toast.removing'),
                                          success: t('toast.removed'),
                                        },
                                      )
                                    }
                                  />
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                  </>
                ) : (
                  <EmptyState
                    title={t('catalog.noSubcategories')}
                    body={t('catalog.noSubcategoriesHint')}
                    icon={Tags}
                  />
                )}
              </section>
            </div>
          ) : null}
        </div>
      )}

      <Modal
        open={adding === 'game'}
        onOpenChange={(open) => setAdding(open ? 'game' : null)}
        title={t('trade.addGame')}
      >
        <GameForm
          onSaved={() => {
            setAdding(null);
            void refresh();
          }}
          onCancel={() => setAdding(null)}
        />
      </Modal>
      <Modal
        open={adding === 'sub'}
        onOpenChange={(open) => setAdding(open ? 'sub' : null)}
        title={t('trade.addSub')}
      >
        {selectedGame ? (
          <SubForm
            onSubmit={(body) =>
              toastTask(
                api('/catalog/subcategories', {
                  method: 'POST',
                  body: { ...body, gameId: selectedGame.id },
                }).then(() => {
                  setAdding(null);
                  return refresh();
                }),
                { loading: t('toast.saving'), success: t('toast.saved') },
              )
            }
            onCancel={() => setAdding(null)}
          />
        ) : null}
      </Modal>
      <Modal
        open={adding === 'product'}
        onOpenChange={(open) => setAdding(open ? 'product' : null)}
        title={t('trade.addProduct')}
      >
        {selectedSub ? (
          <ProductForm
            purchaseAsset={selectedSub.purchaseAsset}
            onSubmit={(body) =>
              toastTask(
                api('/catalog/products', {
                  method: 'POST',
                  body: { ...body, subcategoryId: selectedSub.id },
                }).then(() => {
                  setAdding(null);
                  return refresh();
                }),
                { loading: t('toast.saving'), success: t('toast.saved') },
              )
            }
            onCancel={() => setAdding(null)}
          />
        ) : null}
      </Modal>
      <Modal
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={t('common.edit')}
      >
        {editing?.type === 'game' ? (
          <GameForm
            initial={editing.game}
            onSaved={() => {
              setEditing(null);
              void refresh();
            }}
            onCancel={() => setEditing(null)}
          />
        ) : null}
        {editing?.type === 'sub' ? (
          <SubForm
            initial={editing.sub}
            onSubmit={(body) =>
              toastTask(
                api(`/catalog/subcategories/${editing.sub.id}`, { method: 'PATCH', body }).then(
                  () => {
                    setEditing(null);
                    return refresh();
                  },
                ),
                { loading: t('toast.saving'), success: t('toast.saved') },
              )
            }
            onCancel={() => setEditing(null)}
          />
        ) : null}
        {editing?.type === 'product' ? (
          <ProductForm
            initial={editing.product}
            purchaseAsset={selectedSub?.purchaseAsset ?? 'USD'}
            onSubmit={(body) =>
              toastTask(
                api(`/catalog/products/${editing.product.id}`, { method: 'PATCH', body }).then(
                  () => {
                    setEditing(null);
                    return refresh();
                  },
                ),
                { loading: t('toast.saving'), success: t('toast.saved') },
              )
            }
            onCancel={() => setEditing(null)}
          />
        ) : null}
      </Modal>
    </section>
  );
}

function GearPackageManager({
  packages,
  loading,
  failed,
  refresh,
}: {
  packages: BotPackage[];
  loading: boolean;
  failed: boolean;
  refresh: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [editingId, setEditingId] = useState<number | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [pendingSync, setPendingSync] = useState(false);
  const commands = useRef(new Map<string, string>());
  const editing = packages.find((pkg) => pkg.id === editingId);
  async function save(
    pkg: BotPackage | undefined,
    body: { name: string; priceUsd: string; priceEgp: string; active: boolean; archived?: boolean },
  ) {
    const payload = { ...body, ...(pkg ? { expectedVersion: pkg.packageVersion } : {}) };
    const path = pkg ? `/bot/packages/${pkg.id}` : '/bot/packages';
    const fingerprint = JSON.stringify([path, payload]);
    const operationId = commands.current.get(fingerprint) ?? crypto.randomUUID();
    commands.current.set(fingerprint, operationId);
    setBusy(true);
    setStale(false);
    try {
      const result = await api<{ pendingSync?: boolean }>(path, {
        method: pkg ? 'PATCH' : 'POST',
        body: { ...payload, operationId },
      });
      setPendingSync(Boolean(result.pendingSync));
      commands.current.delete(fingerprint);
      setEditingId(null);
      await refresh();
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === 'PRICE_CHANGED') {
        setStale(true);
        await refresh();
      }
      throw cause;
    } finally {
      setBusy(false);
    }
  }
  const run = (pkg: BotPackage, patch: { active?: boolean; archived?: boolean }) =>
    toastTask(
      save(pkg, {
        name: pkg.name,
        priceUsd: pkg.priceUsd,
        priceEgp: pkg.priceEgp,
        active: pkg.active,
        ...patch,
      }),
      { loading: t('toast.saving'), success: t('toast.saved') },
    );
  return (
    <div className="grid gap-3">
      <Button
        variant="secondary"
        disabled={busy}
        onClick={() => {
          setStale(false);
          setEditingId('new');
        }}
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        {t('bot.createPackage')}
      </Button>
      {stale ? (
        <p role="alert" className="text-sm text-amber-300">
          {t('bot.packageChanged')}
        </p>
      ) : null}
      {pendingSync ? (
        <p role="status" className="text-sm text-amber-300">
          {t('bot.packagePending')}
        </p>
      ) : null}
      {loading ? (
        <ListSkeleton />
      ) : failed ? (
        <p role="alert" className="text-destructive">
          {t('common.error')}
        </p>
      ) : packages.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('bot.emptyPackages')}</p>
      ) : (
        <ul className="grid gap-2">
          {packages.map((pkg) => (
            <li key={pkg.id} className="rounded-xl bg-background p-3 ring-1 ring-border">
              <p className="font-medium">{pkg.name}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {t('commerce.buyUnitPrice', { defaultValue: 'Buy' })}:{' '}
                {formatAmount(pkg.priceUsd, i18n.language)} USD ·{' '}
                {t('trade.sellPrice', { defaultValue: 'Sell' })}:{' '}
                {formatAmount(pkg.priceEgp, i18n.language)} EGP ·{' '}
                {pkg.available > 0
                  ? `${t('bot.available')}: ${pkg.available}`
                  : t('trade.outOfStock', { defaultValue: 'Out of stock' })}
              </p>
              <p
                className={cn(
                  'mt-1 inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold',
                  pkg.active && !pkg.archivedAt
                    ? 'border-emerald-500/50 bg-emerald-950/50 text-emerald-300'
                    : 'border-slate-600 bg-slate-900 text-slate-400',
                )}
              >
                {pkg.archivedAt
                  ? t('bot.archived')
                  : pkg.active
                    ? t('bot.packageActive')
                    : t('bot.packageInactive')}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  size="icon"
                  disabled={busy}
                  aria-label={t('common.edit')}
                  title={t('common.edit')}
                  onClick={() => {
                    setStale(false);
                    setEditingId(pkg.id);
                  }}
                >
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => run(pkg, { active: !pkg.active })}
                >
                  {t(pkg.active ? 'bot.disablePackage' : 'bot.enablePackage')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={editingId !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setEditingId(null);
        }}
        title={t(editingId === 'new' ? 'bot.createPackage' : 'bot.editPackage')}
      >
        {stale ? (
          <p role="alert" className="mb-3 text-sm text-amber-300">
            {t('bot.packageChanged')}
          </p>
        ) : null}
        {editingId === 'new' || editing ? (
          <GearPackageForm
            key={editing ? `${editing.id}:${editing.packageVersion}` : 'new'}
            initial={editing}
            disabled={busy}
            onCancel={() => setEditingId(null)}
            onSave={(body) =>
              toastTask(save(editing, body), {
                loading: t('toast.saving'),
                success: t('toast.saved'),
              })
            }
          />
        ) : null}
      </Modal>
    </div>
  );
}

function GearPackageForm({
  initial,
  disabled,
  onSave,
  onCancel,
}: {
  initial?: BotPackage;
  disabled: boolean;
  onSave: (body: { name: string; priceUsd: string; priceEgp: string; active: boolean }) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? '');
  const [priceUsd, setUsd] = useState(initial ? formatAmount(initial.priceUsd) : '');
  const [priceEgp, setEgp] = useState(initial ? formatAmount(initial.priceEgp) : '');
  const [active, setActive] = useState(initial?.active ?? true);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) onSave({ name: name.trim(), priceUsd, priceEgp, active });
      }}
    >
      <fieldset disabled={disabled} className="grid gap-3">
        <label className="grid gap-1 text-sm">
          {t('trade.name')}
          <input
            className="field"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={200}
          />
        </label>
        <label className="grid gap-1 text-sm">
          {t('commerce.sellUsd')}
          <input
            className="field"
            type="number"
            min="0.0001"
            step="0.0001"
            value={priceUsd}
            onChange={(event) => setUsd(event.target.value)}
            required
          />
        </label>
        <label className="grid gap-1 text-sm">
          {t('commerce.sellEgp')}
          <input
            className="field"
            type="number"
            min="0.0001"
            step="0.0001"
            value={priceEgp}
            onChange={(event) => setEgp(event.target.value)}
            required
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={active}
            onChange={(event) => setActive(event.target.checked)}
          />
          {t('bot.packageActive')}
        </label>
        <FormActions onCancel={onCancel} disabled={disabled} />
      </fieldset>
    </form>
  );
}

function Metric({
  icon: Icon,
  value,
  label: text,
}: {
  icon: LucideIcon;
  value: number;
  label: string;
}) {
  return (
    <div className="stat-card stat-card-purple flex flex-col items-center justify-center p-0">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-purple-500/30 bg-purple-500/15 text-purple-300 shadow-inner">
        <Icon className="h-5 w-5" aria-hidden="true" />
      </span>
      <div className="space-y-0.5 text-center">
        <p className="text-xl sm:text-2xl font-black tabular-nums text-white">{value}</p>
        <p className="truncate text-xs font-semibold text-slate-400">{text}</p>
      </div>
    </div>
  );
}

function GameForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial?: Pick<GameNode, 'id' | 'name' | 'imageUrl'>;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [savedId, setSavedId] = useState(initial?.id ?? '');
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try {
      const result = await api<{ id: string }>(
        savedId ? `/catalog/games/${savedId}` : '/catalog/games',
        { method: savedId ? 'PATCH' : 'POST', body: { name } },
      );
      const id = savedId || result.id;
      setSavedId(id);
      if (file) {
        const form = new FormData();
        form.set('file', file);
        await apiUpload(`/catalog/games/${id}/image`, form);
      } else if (removeImage) await api(`/catalog/games/${id}/image`, { method: 'DELETE' });
      onSaved();
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving)
          void toastTask(save(), { loading: t('toast.saving'), success: t('toast.saved') });
      }}
    >
      <input
        className="field"
        placeholder={t('trade.name')}
        value={name}
        onChange={(event) => setName(event.target.value)}
        required
      />
      <GameImage url={removeImage ? null : (initial?.imageUrl ?? null)} name={name} />
      <FileField
        label={t('commerce.gameImage', { defaultValue: 'Game image' })}
        accept="image/png,image/jpeg,image/webp"
        file={file}
        onChange={setFile}
      />
      {initial?.imageUrl ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={removeImage}
            onChange={(event) => setRemoveImage(event.target.checked)}
          />
          {t('commerce.removeImage', { defaultValue: 'Remove current image' })}
        </label>
      ) : null}
      <FormActions onCancel={onCancel} disabled={saving} />
    </form>
  );
}

function SubForm({
  initial,
  onSubmit,
  onCancel,
}: {
  initial?: Pick<SubNode, 'name' | 'fulfillmentKind' | 'purchaseAsset' | 'stockOwner'>;
  onSubmit: (body: {
    name: string;
    fulfillmentKind: FulfillmentKind;
    purchaseAsset: PurchaseAsset;
    stockOwner: 'website' | 'bot';
  }) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? '');
  const [kind, setKind] = useState<FulfillmentKind>(initial?.fulfillmentKind ?? 'Cards');
  const [asset, setAsset] = useState<PurchaseAsset>(initial?.purchaseAsset ?? 'USD');
  const stockOwner = initial?.stockOwner ?? 'website';
  const invalidCardsAsset = kind === 'Cards' && asset !== 'USD';
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalidCardsAsset)
          onSubmit({ name, fulfillmentKind: kind, purchaseAsset: asset, stockOwner });
      }}
    >
      <input
        className="field"
        placeholder={t('trade.name')}
        value={name}
        onChange={(event) => setName(event.target.value)}
        required
      />
      <label className="grid gap-1 text-sm">
        {t('commerce.fulfillment', { defaultValue: 'Order type' })}
        <select
          className="field"
          value={kind}
          onChange={(event) => {
            const nextKind = event.target.value as FulfillmentKind;
            setKind(nextKind);
            if (nextKind === 'Cards') setAsset('USD');
          }}
        >
          <option value="Cards">{t('commerce.Cards', { defaultValue: 'Codes' })}</option>
          <option value="TopUp">{t('commerce.TopUp', { defaultValue: 'Direct top-up' })}</option>
        </select>
      </label>
      <label className="grid gap-1 text-sm">
        {t('commerce.purchaseAsset', { defaultValue: 'Purchase using' })}
        <select
          className="field"
          value={asset}
          onChange={(event) => setAsset(event.target.value as PurchaseAsset)}
        >
          {invalidCardsAsset ? (
            <option value={asset} disabled>
              {asset === 'HUAWEI' ? t('commerce.huaweiPoints') : currencyLabel(asset, t)}
            </option>
          ) : null}
          <option value="USD">{t('commerce.visa')}</option>
          {kind === 'TopUp' ? (
            <>
              <option value="HUAWEI">
                {t('commerce.huaweiPoints', { defaultValue: 'Huawei points' })}
              </option>
              <option value="CNY">{t('commerce.yuan')}</option>
            </>
          ) : null}
        </select>
      </label>
      {invalidCardsAsset ? (
        <p role="alert" className="text-sm text-amber-300">
          {t('commerce.invalidCardsPurchaseAsset')}
        </p>
      ) : null}
      <FormActions onCancel={onCancel} disabled={invalidCardsAsset} />
    </form>
  );
}

function ProductForm({
  initial,
  purchaseAsset,
  onSubmit,
  onCancel,
}: {
  initial?: Pick<ProductNode, 'name' | 'defaultSellPrice' | 'purchasePrice'>;
  purchaseAsset: PurchaseAsset;
  onSubmit: (body: {
    name: string;
    defaultSellPrice: string | null;
    purchasePrice: string | null;
  }) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? '');
  const [price, setPrice] = useState(
    initial?.defaultSellPrice == null ? '' : formatAmount(initial.defaultSellPrice),
  );
  const [cost, setCost] = useState(
    initial?.purchasePrice == null ? '' : formatAmount(initial.purchasePrice),
  );
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ name, defaultSellPrice: price || null, purchasePrice: cost || null });
      }}
    >
      <input
        className="field"
        placeholder={t('trade.name')}
        value={name}
        onChange={(event) => setName(event.target.value)}
        required
      />
      <label className="grid gap-1 text-sm">
        {t('commerce.buyUnitPrice', { defaultValue: 'Purchase price per product' })} (
        {purchaseAsset})
        <input
          className="field"
          inputMode="decimal"
          value={cost}
          onChange={(event) => setCost(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm">
        {t('commerce.sellUsd', { defaultValue: 'Selling price (USD)' })}
        <input
          className="field"
          placeholder={t('commerce.sellUsd', { defaultValue: 'Selling price (USD)' })}
          value={price}
          onChange={(event) => setPrice(event.target.value)}
          inputMode="decimal"
        />
      </label>
      <p className="text-xs text-slate-400">
        {t('commerce.egpAutomatic', {
          defaultValue: 'EGP selling price uses the rate configured on the exchange page.',
        })}
      </p>
      <FormActions onCancel={onCancel} />
    </form>
  );
}

function FormActions({ onCancel, disabled = false }: { onCancel: () => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={disabled}>
        <ActionLabel kind="save" />
      </Button>
      <Button type="button" variant="secondary" onClick={onCancel}>
        <ActionLabel kind="cancel" />
      </Button>
    </div>
  );
}
