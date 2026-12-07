import { useTranslation } from 'react-i18next';
import { Decimal } from '../../contract/money';
import { formatAmount, currencyLabel } from '../../shared/lib/format';
import { StatusBadge } from '../../shared/ui/status';

export interface OrderSummaryData {
  number: number;
  customerName: string | null;
  status: string;
  saleCurrency: string;
  totalSellPrice: string;
  paidAmount: string;
  costUsdSnapshot: string | null;
  profitUsd: string | null;
  expectedProfitUsd?: string | null;
  realizedProfitUsd?: string | null;
  lines: {
    gameName: string;
    subcategoryName: string;
    productName: string;
    gameImageUrl?: string | null;
    quantity: number;
    costUsd: string | null;
    sellTotal: string | null;
    purchaseAsset?: string;
    nativeUnits?: string;
    profitUsd?: string | null;
    expectedProfitUsd?: string | null;
    realizedProfitUsd?: string | null;
  }[];
}
function signed(value: string | null) {
  if (value == null) return '—';
  return `${new Decimal(value).gt(0) ? '+' : ''}${formatAmount(value)}`;
}
export function OrderSummary({ order }: { order: OrderSummaryData }) {
  const { t } = useTranslation(),
    remaining = Decimal.max(0, new Decimal(order.totalSellPrice).minus(order.paidAmount));
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="break-words text-base font-bold text-white">
          #{order.number}{' '}
          <span className="font-medium text-slate-300">
            {order.customerName || t('commerce.anonymous')}
          </span>
        </p>
        <StatusBadge status={order.status} />
      </div>
      <div className="flex flex-wrap gap-2 text-sm">
        {order.status === 'Cancelled' ? null : (
          <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-emerald-200">
            {t('commerce.paidSoFar')}:{' '}
            <b>
              {formatAmount(order.paidAmount)} {order.saleCurrency}
            </b>
          </span>
        )}
        {remaining.gt(0) ? (
          <span className="rounded-full bg-amber-500/10 px-3 py-1 text-amber-200">
            {t('commerce.debtRemaining')}:{' '}
            <b>
              {formatAmount(remaining.toFixed(4))} {order.saleCurrency}
            </b>
          </span>
        ) : null}
      </div>
      <div className="grid gap-2">
        {order.lines.map((line, i) => (
          <div key={i} className="rounded-xl border border-indigo-400/20 bg-indigo-500/5 px-3 py-2">
            <div className="flex min-w-0 items-center gap-3">
              <span className="relative grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-lg bg-purple-500/10">
                {line.gameImageUrl ? (
                  <img
                    src={line.gameImageUrl}
                    alt={line.gameName}
                    loading="lazy"
                    className="absolute inset-0 h-full w-full object-cover"
                    onError={(event) => {
                      event.currentTarget.hidden = true;
                    }}
                  />
                ) : null}
              </span>
              <p className="break-words text-base font-bold text-white">
                {line.gameName}{' '}
                <span className="font-medium text-indigo-200">
                  / {line.subcategoryName} / {line.productName}
                </span>
                <span className="ms-2 inline-block rounded-full bg-indigo-400/15 px-2 text-sm">
                  ×{line.quantity}
                </span>
              </p>
            </div>
            <div className="mt-1 flex flex-wrap gap-2 text-sm">
              <span className="rounded-full bg-amber-400/10 px-3 py-1 text-amber-200">
                {t('commerce.purchaseCost')}: <b>USD {formatAmount(line.costUsd)}</b>
                <b>
                  {line.purchaseAsset && line.purchaseAsset !== 'USD'
                    ? ` ~ ${formatAmount(line.nativeUnits)} ${line.purchaseAsset === 'HUAWEI' ? t('commerce.points') : currencyLabel(line.purchaseAsset, t)}`
                    : ''}
                </b>
              </span>
              <span className="rounded-full bg-sky-400/10 px-3 py-1 text-sky-200">
                {t('trade.sellPrice')}:{' '}
                <b>
                  {formatAmount(line.sellTotal)} {order.saleCurrency}
                </b>
              </span>
              {line.profitUsd != null && order.status !== 'Cancelled' ? (
                <span
                  className={`rounded-full px-3 py-1 ${new Decimal(line.profitUsd).lt(0) ? 'bg-rose-400/10 text-rose-300' : 'bg-emerald-400/10 text-emerald-300'}`}
                >
                  {t('commerce.profitLoss')}: <b>{signed(line.profitUsd)} USD</b>
                  {order.status === 'PartiallyPaid' &&
                  line.expectedProfitUsd &&
                  line.expectedProfitUsd !== line.profitUsd ? (
                    <small className="ms-1 opacity-80">
                      ({t('commerce.whenPaid', { defaultValue: 'عند السداد' })}:{' '}
                      {signed(line.expectedProfitUsd)} USD)
                    </small>
                  ) : null}
                </span>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
