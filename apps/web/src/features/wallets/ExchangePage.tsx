import { formatAmount } from '../../shared/lib/format';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  conversionInputSchema,
  Decimal,
  sellingRateInputSchema,
  type ConversionInput,
  type SellingRateInput,
  type WalletSummaryDto,
} from '../../contract';
import { api, ApiClientError } from '../../shared/api/client';
import { Button } from '../../shared/ui/button';
import { Modal } from '../../shared/ui/modal';
import { errorText } from '../../shared/ui/notify';
import { ListSkeleton, PageHeader } from '../../shared/ui/states';
import { OpeningSetup, useFinancialCommand, walletAmount, WalletLedger } from './WalletPage';
import {
  EgpPound3D,
  ConverterOrbit3D,
  ProfitGrowth3D,
  YieldPercent3D,
} from '../../shared/ui/illustrations';

export function ExchangePage() {
  const { t, i18n } = useTranslation();
  const summary = useQuery({
    queryKey: ['wallets'],
    queryFn: () => api<WalletSummaryDto>('/wallets'),
  });
  const data = summary.data;
  const egp = data?.wallets.find((item) => item.asset === 'EGP');
  const [modal, setModal] = useState<'rate' | 'convert' | null>(null);
  const [sellingRate, setSellingRate] = useState('');
  const [version, setVersion] = useState(1);
  const [egpSpent, setEgpSpent] = useState('');
  const [actualRate, setActualRate] = useState('');
  const [date, setDate] = useState('');
  const rate = useFinancialCommand<Omit<SellingRateInput, 'operationId'>>(
    '/exchange/rate',
    'PATCH',
    () => setModal(null),
  );
  const conversion = useFinancialCommand<Omit<ConversionInput, 'operationId'>>(
    '/exchange/conversions',
    'POST',
    () => {
      setModal(null);
      setEgpSpent('');
    },
  );
  const rateInput = { egpPerUsd: sellingRate, expectedVersion: version };
  const rateValid = sellingRateInputSchema.safeParse({
    ...rateInput,
    operationId: 'validation',
  }).success;
  const input = {
    egpSpent,
    egpPerUsd: actualRate,
    date: date && !Number.isNaN(new Date(date).getTime()) ? new Date(date).toISOString() : '',
  };
  const conversionValid = conversionInputSchema.safeParse({
    ...input,
    operationId: 'validation',
  }).success;
  const debit = conversionValid ? new Decimal(egpSpent) : null;
  const usdCalculated = debit
    ? debit.div(actualRate).toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
    : null;
  const funded =
    debit && egp && usdCalculated
      ? debit.isPositive() && debit.lte(egp.balance) && usdCalculated.isPositive()
      : false;
  const staleRate = rate.error instanceof ApiClientError && rate.error.status === 409;
  return (
    <section className="mx-auto max-w-4xl">
      <PageHeader
        title={t('commerce.exchange.title', { defaultValue: 'EGP exchange' })}
        icon={ArrowLeftRight}
      >
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={!data || rate.isPending}
            onClick={() => {
              if (!rate.locked) {
                setSellingRate(
                  data?.exchange.egpPerUsd == null
                    ? ''
                    : formatAmount(data.exchange.egpPerUsd, 'en', 12),
                );
                setVersion(data?.exchange.version ?? 1);
                rate.reset();
              }
              setModal('rate');
            }}
          >
            <Settings2 className="h-4 w-4" />
            {t('commerce.exchange.changeRate', { defaultValue: 'Change selling rate' })}
          </Button>
          <Button
            disabled={
              !conversion.locked &&
              (!egp ||
                !new Decimal(egp.balance).isPositive() ||
                !data ||
                data.initializationRequired)
            }
            onClick={() => {
              if (!conversion.locked) {
                setActualRate(data?.exchange.egpPerUsd ?? '');
                const now = new Date();
                setDate(
                  new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
                    .toISOString()
                    .slice(0, 16),
                );
                conversion.reset();
              }
              setModal('convert');
            }}
          >
            <ArrowLeftRight className="h-4 w-4" />
            {t('commerce.exchange.convert', { defaultValue: 'Record conversion' })}
          </Button>
        </div>
      </PageHeader>
      {summary.isLoading ? (
        <ListSkeleton rows={2} />
      ) : summary.isError ? (
        <p role="alert" className="text-destructive">
          {errorText(summary.error)}{' '}
          <Button onClick={() => void summary.refetch()}>{t('common.retry')}</Button>
        </p>
      ) : data ? (
        <>
          <OpeningSetup summary={data} />
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            <article className="stat-card stat-card-purple flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-purple-300/90">
                    {t('commerce.exchange.balance', { defaultValue: 'Available EGP' })}
                  </h2>
                  <p
                    className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black text-white tabular-nums"
                    dir="auto"
                  >
                    {walletAmount(egp?.balance, i18n.language)}{' '}
                    <span className="text-xs text-purple-400 font-bold">EGP</span>
                  </p>
                </div>
                <EgpPound3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </article>

            <article className="stat-card stat-card-sky flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-sky-300/90">
                    {t('commerce.exchange.sellingRate', {
                      defaultValue: 'Selling rate (EGP per USD)',
                    })}
                  </h2>
                  <p
                    className="mt-2 text-xl sm:text-2xl font-black text-cyan-300 tabular-nums"
                    dir="auto"
                  >
                    {data.exchange.egpPerUsd
                      ? formatAmount(data.exchange.egpPerUsd, i18n.language, 12)
                      : t('commerce.unconfigured', { defaultValue: 'Not configured' })}
                  </p>
                </div>
                <ConverterOrbit3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </article>

            <article className="stat-card stat-card-emerald flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-emerald-300/90">
                    {t('commerce.exchange.receipts', { defaultValue: 'EGP received' })}
                  </h2>
                  <p
                    className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black text-[#00e676] tabular-nums"
                    dir="auto"
                  >
                    {walletAmount(egp?.stats.receivedUnits, i18n.language)}{' '}
                    <span className="text-xs text-emerald-400 font-bold">EGP</span>
                  </p>
                </div>
                <ProfitGrowth3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </article>

            <article className="stat-card stat-card-amber flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-[10px] sm:text-xs font-black uppercase tracking-wider text-amber-300/90">
                    {t('commerce.exchange.converted', { defaultValue: 'Converted to USD' })}
                  </h2>
                  <p
                    className="mt-1.5 sm:mt-2 text-base sm:text-2xl lg:text-3xl font-black text-amber-300 tabular-nums"
                    dir="auto"
                  >
                    {walletAmount(egp?.stats.convertedUnits, i18n.language)}{' '}
                    <span className="text-xs text-amber-400 font-bold">EGP</span>
                  </p>
                </div>
                <YieldPercent3D className="h-9 w-9 sm:h-16 sm:w-16 shrink-0" />
              </div>
            </article>
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            {t('commerce.exchange.explanation', {
              defaultValue:
                'Enter the EGP spent and the exchange rate. The app calculates USD received, adds it to cash profit and saves the rate for future EGP orders.',
            })}
          </p>
          <WalletLedger asset="EGP" />
          {Number(egp?.balance) < 0 ? (
            <p role="status" className="mt-3 text-sm text-amber-300">
              {t('orderEdit.negativeEgp')}
            </p>
          ) : null}
        </>
      ) : null}
      <Modal
        open={modal === 'rate'}
        onOpenChange={(open) => !rate.isPending && !open && setModal(null)}
        title={t('commerce.exchange.changeRate', { defaultValue: 'Change selling rate' })}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (rateValid && !staleRate) rate.mutate(rateInput);
          }}
        >
          <label className="block space-y-1 text-sm">
            <span>
              {t('commerce.exchange.sellingRate', { defaultValue: 'Selling rate (EGP per USD)' })}
            </span>
            <input
              required
              className="field"
              inputMode="decimal"
              disabled={rate.locked}
              value={sellingRate}
              onChange={(event) => setSellingRate(event.target.value)}
            />
          </label>
          <p className="text-sm text-muted-foreground">
            {t('commerce.exchange.rateHelp', {
              defaultValue:
                'Changes future EGP quotes only. Existing orders, receipts and actual conversions keep their saved rates.',
            })}
          </p>
          {rate.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {staleRate
                ? t('commerce.exchange.rateConflict', {
                    defaultValue:
                      'The selling rate changed elsewhere. Reload it, review the current value, then enter your change again.',
                  })
                : errorText(rate.error)}
            </p>
          ) : null}
          {staleRate ? (
            <Button
              variant="secondary"
              onClick={async () => {
                const fresh = await summary.refetch();
                if (fresh.data) {
                  setVersion(fresh.data.exchange.version);
                  setSellingRate(
                    fresh.data.exchange.egpPerUsd == null
                      ? ''
                      : formatAmount(fresh.data.exchange.egpPerUsd, 'en', 12),
                  );
                  rate.reset();
                }
              }}
            >
              {t('commerce.exchange.reloadRate', { defaultValue: 'Reload current rate' })}
            </Button>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!rateValid || rate.isPending || staleRate}>
              {rate.locked ? t('common.retry') : t('common.save')}
            </Button>
            <Button variant="secondary" disabled={rate.isPending} onClick={() => setModal(null)}>
              {t('common.close')}
            </Button>
          </div>
        </form>
      </Modal>
      <Modal
        open={modal === 'convert'}
        onOpenChange={(open) => !conversion.isPending && !open && setModal(null)}
        title={t('commerce.exchange.convert', { defaultValue: 'Record conversion' })}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (conversionValid && (funded || conversion.locked)) conversion.mutate(input);
          }}
        >
          <label className="block space-y-1 text-sm">
            <span>{t('commerce.exchange.egpSpent', { defaultValue: 'EGP spent' })}</span>
            <input
              required
              className="field"
              inputMode="decimal"
              disabled={conversion.locked}
              value={egpSpent}
              onChange={(event) => setEgpSpent(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t('commerce.exchange.actualRate', { defaultValue: 'Actual EGP per USD' })}</span>
            <input
              required
              className="field"
              inputMode="decimal"
              disabled={conversion.locked}
              value={actualRate}
              onChange={(event) => setActualRate(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t('commerce.date', { defaultValue: 'Date' })}</span>
            <input
              required
              className="field"
              type="datetime-local"
              disabled={conversion.locked}
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          {debit ? (
            <p className="rounded-xl border border-indigo-500/30 p-3 text-sm">
              {t('commerce.exchange.usdCalculated', { defaultValue: 'USD received' })}:{' '}
              <span dir="ltr">{formatAmount(usdCalculated?.toString())} USD</span>
              {!funded && !conversion.locked ? (
                <span className="block text-destructive">
                  {t('commerce.exchange.insufficient', {
                    defaultValue: 'This exceeds the available EGP balance.',
                  })}
                </span>
              ) : null}
            </p>
          ) : null}
          {conversion.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {errorText(conversion.error)}{' '}
              {conversion.locked
                ? t('commerce.retryExact', {
                    defaultValue: 'Retry to check the same operation safely.',
                  })
                : null}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={!conversionValid || (!funded && !conversion.locked) || conversion.isPending}
            >
              {conversion.locked ? t('common.retry') : t('common.confirm')}
            </Button>
            <Button
              variant="secondary"
              disabled={conversion.isPending}
              onClick={() => setModal(null)}
            >
              {t('common.close')}
            </Button>
          </div>
        </form>
      </Modal>
    </section>
  );
}
