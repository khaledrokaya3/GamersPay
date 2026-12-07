import { useTranslation } from 'react-i18next';
import { Decimal } from '../../contract/money';
import type { WalletDaySummary, WalletEntryDto } from '../../contract/commerce';
import { formatAmount, currencyLabel } from '../../shared/lib/format';
import { OrderSummary } from '../orders/OrderSummary';

export function WalletDayCards({ summary, asset }: { summary: WalletDaySummary; asset: string }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        {[
          {
            label: t('commerce.dailyResult'),
            value: summary.resultUsd,
            currency: 'USD',
            tone: new Decimal(summary.resultUsd).lt(0) ? 'rose' : 'emerald',
          },
          {
            label: t('commerce.receivedUsd'),
            value: summary.receivedUsd,
            currency: 'USD',
            tone: 'emerald',
          },
          {
            label: t('commerce.receivedEgp'),
            value: summary.receivedEgp,
            currency: 'EGP',
            tone: 'purple',
          },
          {
            label: t('commerce.egpEquivalent'),
            value: summary.receivedEgpUsd,
            currency: 'USD',
            tone: 'sky',
          },
        ].map(({ label, value, currency, tone }, i) => (
          <article
            key={label}
            className={'stat-card stat-card-' + tone + ' flex flex-col justify-between'}
          >
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-300">{label}</h3>
            <p
              dir="ltr"
              className={
                'mt-2 text-2xl font-black tabular-nums ' +
                (tone === 'rose'
                  ? 'text-rose-400'
                  : tone === 'emerald'
                    ? 'text-[#00e676]'
                    : tone === 'purple'
                      ? 'text-purple-300'
                      : 'text-cyan-300')
              }
            >
              {i === 0 && new Decimal(value!).gt(0) ? '+' : ''}
              {formatAmount(value)} {currency}
            </p>
          </article>
        ))}
      </div>
      <div className="flex flex-wrap gap-2 text-sm">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/15 px-3 py-1 text-xs font-bold text-indigo-300 shadow-sm">
          {t('commerce.nativeMovement')}:{' '}
          <b className="text-white">
            {formatAmount(summary.nativeMovement)}{' '}
            {asset === 'HUAWEI' ? t('commerce.points') : currencyLabel(asset, t)}
          </b>
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/15 px-3 py-1 text-xs font-bold text-amber-300 shadow-sm">
          {t('commerce.walletPurchaseCost')}:{' '}
          <b className="text-white">{formatAmount(summary.procurementUsd)} USD</b>
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/15 px-3 py-1 text-xs font-bold text-cyan-300 shadow-sm">
          {t('commerce.dailyOrderCost')}:{' '}
          <b className="text-white">{formatAmount(summary.orderCostUsd)} USD</b>
        </span>
      </div>
      {new Decimal(summary.unvaluedEgp).isZero() ? null : (
        <p
          role="status"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm font-semibold text-amber-300"
        >
          {t('commerce.unknownEgpRate', { amount: formatAmount(summary.unvaluedEgp) })}
        </p>
      )}
    </div>
  );
}
export function WalletOrderDetails({ entry }: { entry: WalletEntryDto }) {
  const { t } = useTranslation(),
    order = entry.order;
  return (
    <div className="grid gap-3">
      {entry.receivedAmount != null ? (
        <p className="rounded-xl border border-emerald-400/20 bg-emerald-500/5 p-3 text-base font-bold text-emerald-200">
          {t('commerce.paidSoFar')}: {formatAmount(entry.receivedAmount)} {entry.receivedCurrency}
          {entry.receivedCurrency === 'EGP' && entry.receivedUsd != null
            ? ` · ${formatAmount(entry.receivedUsd)} USD`
            : ''}
        </p>
      ) : null}
      {order ? (
        <OrderSummary
          order={{
            ...order,
            profitUsd: order.profitUsd ?? null,
            lines: order.lines.map((line) => ({ ...line, purchaseAsset: line.asset })),
          }}
        />
      ) : null}
    </div>
  );
}
