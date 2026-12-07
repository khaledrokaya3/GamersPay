import { currencyLabel } from '../../shared/lib/format';
import { Gamepad2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CatalogTreeDto, PurchaseAsset } from '../../contract';
import { apiUrl } from '../../shared/api/client';
import { cn } from '../../shared/lib/cn';

export interface CatalogSelection {
  gameId: string;
  subcategoryId: string;
  productId: string;
}

export function gameImageUrl(url: string): string {
  return apiUrl(url.replace(/^\/api(?=\/)/, ''));
}

export function GameImage({
  url,
  name,
  compact = false,
}: {
  url: string | null;
  name: string;
  compact?: boolean;
}) {
  return (
    <span
      className={`relative grid shrink-0 place-items-center overflow-hidden rounded-lg bg-purple-500/10 text-purple-300 ${
        compact ? 'h-8 w-8' : 'h-12 w-12 rounded-xl'
      }`}
    >
      <Gamepad2 aria-hidden="true" className={compact ? 'h-4 w-4' : 'h-6 w-6'} />
      {url ? (
        <img
          src={gameImageUrl(url)}
          alt={name}
          loading="lazy"
          className="absolute inset-0 h-full w-full object-cover"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      ) : null}
    </span>
  );
}

export function CatalogPicker({
  tree,
  mode = 'all',
  selection,
  onChange,
  cardsOnly = false,
  showStock = false,
  walletBalances,
}: {
  tree: CatalogTreeDto;
  mode?: 'game' | 'subcategory' | 'product' | 'all';
  selection: CatalogSelection;
  onChange: (selection: CatalogSelection) => void;
  cardsOnly?: boolean;
  showStock?: boolean;
  walletBalances?: Partial<Record<PurchaseAsset, string>>;
}) {
  const { t } = useTranslation();
  const games = tree.games.filter(
    (game) => !cardsOnly || game.subcategories.some((sub) => sub.fulfillmentKind === 'Cards'),
  );
  const game = games.find((item) => item.id === selection.gameId);
  const subs = (game?.subcategories ?? []).filter(
    (sub) => !cardsOnly || sub.fulfillmentKind === 'Cards',
  );
  const sub = subs.find((item) => item.id === selection.subcategoryId);
  const stockStatus = (count: number): 'out' | 'low' | 'good' =>
    count === 0 ? 'out' : count <= 5 ? 'low' : 'good';
  const stockStatusClass = {
    out: 'border-rose-500/60 bg-rose-500/10 text-rose-200',
    low: 'border-amber-500/60 bg-amber-500/10 text-amber-200',
    good: 'border-emerald-500/60 bg-emerald-500/10 text-emerald-200',
  } as const;
  const affordability = (asset: PurchaseAsset, cost: string | null) => {
    if (asset !== 'HUAWEI' && asset !== 'CNY') return null;
    const balance = walletBalances?.[asset];
    if (balance == null || cost == null) return null;
    return Number(cost) <= Number(balance);
  };
  const buttonClass = (selected: boolean) =>
    cn(
      'flex shrink-0 items-center gap-3 rounded-xl border px-4 py-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400',
      selected
        ? 'border-purple-400 bg-purple-500/15 text-white'
        : 'border-slate-800 bg-[#0c1222] text-slate-300 hover:border-purple-500/50',
    );
  return (
    <div className="grid min-w-0 gap-3">
      {mode === 'all' || mode === 'game' ? (
        <div
          className="flex gap-3 overflow-x-auto pb-2"
          role="group"
          aria-label={t('commerce.selectGame', { defaultValue: 'Select game' })}
        >
          {games.map((item) => (
            <button
              key={item.id}
              type="button"
              className={buttonClass(item.id === selection.gameId)}
              aria-pressed={item.id === selection.gameId}
              onClick={() => onChange({ gameId: item.id, subcategoryId: '', productId: '' })}
            >
              <GameImage url={item.imageUrl} name={item.name} />
              <span className="max-w-40 truncate font-bold">{item.name}</span>
            </button>
          ))}
        </div>
      ) : null}
      {mode === 'all' || mode === 'subcategory' ? (
        <div
          className="flex gap-3 overflow-x-auto pb-2"
          role="group"
          aria-label={t('commerce.selectSubcategory', { defaultValue: 'Select subgame' })}
        >
          {subs.map((item) => (
            <button
              key={item.id}
              type="button"
              className={buttonClass(item.id === selection.subcategoryId)}
              aria-pressed={item.id === selection.subcategoryId}
              onClick={() => onChange({ ...selection, subcategoryId: item.id, productId: '' })}
            >
              <span className="grid gap-1">
                <strong>{item.name}</strong>
                <span className="text-xs text-slate-400">
                  {t(`commerce.${item.fulfillmentKind}`, { defaultValue: item.fulfillmentKind })} ·{' '}
                  {item.purchaseAsset === 'USD'
                    ? t('commerce.visa')
                    : item.purchaseAsset === 'HUAWEI'
                      ? t('commerce.points')
                      : currencyLabel(item.purchaseAsset, t)}
                </span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
      {mode === 'all' || mode === 'product' ? (
        <div
          className="flex gap-3 overflow-x-auto pb-2"
          role="group"
          aria-label={t('commerce.selectProduct', { defaultValue: 'Select product' })}
        >
          {(sub?.products ?? []).map((item) => {
            const isCardStock = (showStock || cardsOnly) && sub?.fulfillmentKind === 'Cards';
            const canAfford =
              sub?.fulfillmentKind === 'TopUp'
                ? affordability(sub.purchaseAsset, item.purchasePrice)
                : null;
            const disabled = canAfford === false;
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                className={cn(
                  buttonClass(item.id === selection.productId),
                  isCardStock && stockStatusClass[stockStatus(item.stockCount)],
                  disabled && 'cursor-not-allowed border-rose-500/60 opacity-70',
                )}
                aria-pressed={item.id === selection.productId}
                onClick={() => {
                  if (!disabled) onChange({ ...selection, productId: item.id });
                }}
              >
                <span className="grid gap-1">
                  <strong>{item.name}</strong>
                  {isCardStock ? (
                    <span
                      className={cn(
                        'w-fit rounded-full border px-2 py-0.5 text-xs font-semibold',
                        stockStatusClass[stockStatus(item.stockCount)],
                      )}
                    >
                      {t(`commerce.status.${stockStatus(item.stockCount)}`, {
                        defaultValue:
                          stockStatus(item.stockCount) === 'out'
                            ? 'Out of stock · {{count}}'
                            : stockStatus(item.stockCount) === 'low'
                              ? 'Low stock · {{count}}'
                              : 'Good stock · {{count}}',
                        count: item.stockCount,
                      })}
                    </span>
                  ) : null}
                  {disabled ? (
                    <span className="w-fit rounded-full border border-rose-500/60 bg-rose-500/10 px-2 py-0.5 text-xs font-semibold text-rose-200">
                      {t('commerce.insufficientNativeBalance', {
                        defaultValue: 'Cannot purchase · insufficient {{asset}}',
                        asset:
                          sub?.purchaseAsset === 'HUAWEI' ? 'Huawei points' : t('commerce.yuan'),
                      })}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
