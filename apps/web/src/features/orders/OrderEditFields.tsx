import { useTranslation } from 'react-i18next';
import { Decimal } from '../../contract/money';
import { formatAmount, currencyLabel } from '../../shared/lib/format';
import type { OrderEditPreview, OrderEditStateDto } from '../../contract/order-edit';
import type { OrderEditDraft } from './order-edit-form';

export function OrderEditFields({
  state,
  draft,
  onChange,
  preview,
  locked,
}: {
  state: OrderEditStateDto;
  draft: OrderEditDraft;
  onChange: (draft: OrderEditDraft) => void;
  preview?: OrderEditPreview;
  locked: boolean;
}) {
  const { t } = useTranslation();
  const needsName =
    !state.customerName &&
    !state.contactId &&
    (preview?.needsCustomer || Number(preview?.remaining ?? 0) > 0);
  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">
        {t('orderEdit.originalPaid')}: {formatAmount(state.paidAmount)} {state.saleCurrency}
      </p>
      <fieldset disabled={locked} className="grid gap-4">
        <label className="grid gap-1 text-sm">
          {t('orderEdit.customerTotal')} · {state.saleCurrency}
          <input
            className="field"
            name="totalSellPrice"
            inputMode="decimal"
            value={draft.totalSellPrice}
            onChange={(e) =>
              onChange({ ...draft, totalSellPrice: e.target.value, refundConfirmed: false })
            }
          />
        </label>
        {state.lines
          .filter((line) => line.source === 'TopUp')
          .map((line, index) => (
            <label key={line.id} className="grid gap-1 text-sm">
              {t('orderEdit.nativeCost')} · {line.productName ?? `#${index + 1}`} ·{' '}
              {line.purchaseAssetSnapshot === 'HUAWEI'
                ? t('commerce.points')
                : currencyLabel(line.purchaseAssetSnapshot, t)}
              <input
                className="field"
                name={`cost-${line.id}`}
                inputMode={line.purchaseAssetSnapshot === 'HUAWEI' ? 'numeric' : 'decimal'}
                value={draft.lineCosts[line.id] ?? line.nativeUnitsTotal}
                onChange={(e) =>
                  onChange({
                    ...draft,
                    lineCosts: { ...draft.lineCosts, [line.id]: e.target.value },
                  })
                }
              />
              <span className="text-xs text-muted-foreground">
                {t('orderEdit.fixedRates')}{' '}
                {t('orderEdit.costBasis', {
                  quantity: line.quantity,
                  rate:
                    line.purchaseAssetSnapshot === 'USD'
                      ? '1'
                      : formatAmount(line.usdPerUnitSnapshot, 'en', 12),
                })}
              </span>
            </label>
          ))}
        {state.lines
          .filter((line) => line.isOneOff)
          .map((line) => {
            const entry = draft.oneOffLines[line.id];
            if (!entry) return null;
            const egpEquivalent =
              state.sellingRateSnapshot && entry.sellUnitUsd && Number(entry.sellUnitUsd) > 0
                ? (Number(entry.sellUnitUsd) * Number(state.sellingRateSnapshot)).toFixed(2)
                : null;
            const patch = (next: Partial<typeof entry>) =>
              onChange({
                ...draft,
                oneOffLines: { ...draft.oneOffLines, [line.id]: { ...entry, ...next } },
              });
            return (
              <div key={line.id} className="grid gap-2 rounded-xl border border-slate-700 p-3">
                <p className="text-sm font-bold">
                  {t('commerce.otherGame')} · {line.productName ?? ''}
                </p>
                <label className="grid gap-1 text-sm">
                  {t('commerce.oneOffProductName')}
                  <input
                    className="field"
                    maxLength={200}
                    value={entry.name}
                    onChange={(e) => patch({ name: e.target.value })}
                  />
                </label>
                <label className="grid gap-1 text-sm">
                  {t('trade.quantity')}
                  <input
                    className="field"
                    type="number"
                    min={Math.max(1, line.returnedQuantity)}
                    max={5000}
                    step={1}
                    value={entry.quantity}
                    onChange={(e) => patch({ quantity: e.target.value })}
                  />
                </label>
                {line.source === 'External' ? (
                  <label className="grid gap-1 text-sm">
                    {t('commerce.oneOffPurchasePrice')} · USD
                    <input
                      className="field"
                      inputMode="decimal"
                      value={entry.nativeUnitCost}
                      onChange={(e) => patch({ nativeUnitCost: e.target.value })}
                    />
                  </label>
                ) : null}
                <label className="grid gap-1 text-sm">
                  {t('orderEdit.sellUnitUsd', { defaultValue: 'Unit sell price (USD)' })}
                  <input
                    className="field"
                    inputMode="decimal"
                    value={entry.sellUnitUsd}
                    onChange={(e) => patch({ sellUnitUsd: e.target.value })}
                  />
                  {egpEquivalent ? (
                    <span className="text-xs text-muted-foreground">
                      ≈ {formatAmount(egpEquivalent)} EGP
                    </span>
                  ) : null}
                </label>
                {line.source === 'External' && line.hasExternalCodes ? (
                  <>
                    <label className="grid gap-1 text-sm">
                      {t('orderEdit.codes', { defaultValue: 'Codes' })}
                      <textarea
                        className="field min-h-20"
                        value={entry.codes}
                        onChange={(e) => patch({ codes: e.target.value })}
                      />
                    </label>
                    <p className="text-xs text-amber-300">{t('orderEdit.codesRecallWarning')}</p>
                  </>
                ) : null}
              </div>
            );
          })}
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            name="paidDifference"
            disabled={state.status !== 'Completed' || !preview?.paidDifferenceAllowed}
            checked={draft.paidDifference}
            onChange={(e) => onChange({ ...draft, paidDifference: e.target.checked })}
          />
          <span>
            {t('orderEdit.paidDifference')}
            {state.status !== 'Completed' ? (
              <small className="block text-muted-foreground">{t('orderEdit.unpaidHint')}</small>
            ) : null}
          </span>
        </label>
        {needsName ? (
          <label className="grid gap-1 text-sm">
            {t('orderEdit.customerName')}
            <input
              name="customerName"
              className="field"
              required
              value={draft.customerName}
              maxLength={200}
              onChange={(e) => onChange({ ...draft, customerName: e.target.value })}
            />
          </label>
        ) : null}
        {preview && Number(preview.refund) > 0 ? (
          <label className="flex items-start gap-2 rounded-xl border border-amber-500/40 p-3 text-sm">
            <input
              type="checkbox"
              name="refundConfirmed"
              checked={draft.refundConfirmed}
              onChange={(e) => onChange({ ...draft, refundConfirmed: e.target.checked })}
            />
            <span>
              {t('orderEdit.confirmRefund', {
                amount: formatAmount(preview.refund),
                currency: state.saleCurrency,
              })}
            </span>
          </label>
        ) : null}
      </fieldset>
      {preview ? (
        <div
          className="grid gap-2 rounded-xl border border-slate-700 p-3 text-sm"
          aria-live="polite"
        >
          <h3 className="font-bold">{t('orderEdit.effects')}</h3>
          <dl className="grid grid-cols-2 gap-2 tabular-nums">
            <dt>{t('orderEdit.additionalPayment')}</dt>
            <dd>
              {formatAmount(preview.additionalPayment)} {state.saleCurrency}
            </dd>
            <dt>{t('orderEdit.refund')}</dt>
            <dd>
              {formatAmount(preview.refund)} {state.saleCurrency}
            </dd>
            <dt>{t('orderEdit.retained')}</dt>
            <dd>
              {formatAmount(preview.paidAmount)} {state.saleCurrency}
            </dd>
            <dt>{t('orderEdit.debt')}</dt>
            <dd>
              {formatAmount(preview.remaining)} {state.saleCurrency}
            </dd>
            <dt>{t('commerce.purchaseCost')}</dt>
            <dd>{formatAmount(preview.costUsdSnapshot)} USD</dd>
          </dl>
          {preview.lineChanges
            .filter((line) => Number(line.nativeDelta) !== 0)
            .map((line) => (
              <p key={line.lineId}>
                {t('orderEdit.costChange')}: {formatAmount(line.nativeDelta)}{' '}
                {line.asset === 'HUAWEI' ? t('commerce.points') : currencyLabel(line.asset, t)}
                {line.asset !== 'USD' ? (
                  <span className="block text-muted-foreground">
                    {t('orderEdit.walletChange')}:{' '}
                    {formatAmount(new Decimal(line.nativeDelta).negated().toFixed(4))}{' '}
                    {line.asset === 'HUAWEI' ? t('commerce.points') : line.asset}
                  </span>
                ) : null}
              </p>
            ))}
          {state.saleCurrency === 'EGP' && Number(preview.refund) > 0 ? (
            <p className="text-amber-300">{t('orderEdit.negativeEgp')}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
