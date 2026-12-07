import { useTranslation } from 'react-i18next';
import { formatAmount } from '../../shared/lib/format';

export type BotActivityItem = {
  id: string;
  eventKind: 'DepositCredited' | 'GearUpPurchased' | 'LinkPurchased' | 'PinImportAccepted';
  sourceId: string;
  outboxId?: string | null;
  importedAt?: string | null;
  currency: 'USD' | 'EGP';
  amount: string;
  packageId: number | null;
  quantity: number | null;
  completedAt: string;
  detailsSource?: 'saved' | 'live' | 'unavailable';
  details?: {
    telegramId: string | null;
    username: string | null;
    firstName: string | null;
    lastName: string | null;
    language: string | null;
    botUserId: string | null;
    packageName: string | null;
    unitPrice: string | null;
    depositMethod: string | null;
    sourceStatus: string | null;
    sourceCreatedAt: string | null;
  } | null;
};

export function BotActivityDetails({ item }: { item: BotActivityItem }) {
  const { t, i18n } = useTranslation();
  const details = item.details;
  const unknown = t('bot.detailsUnavailable');
  const date = (value: string | null | undefined) =>
    value ? new Date(value).toLocaleString(i18n.language) : unknown;
  const userName = [details?.firstName, details?.lastName].filter(Boolean).join(' ');
  const fields: [string, string][] = [
    ['recordId', item.id],
    ['sourceId', `#${item.sourceId}`],
    ['sourceEventId', item.outboxId ?? unknown],
    ['completedAt', date(item.completedAt)],
    ['sourceCreatedAt', date(details?.sourceCreatedAt)],
    ['importedAt', date(item.importedAt)],
  ];
  if (item.eventKind !== 'PinImportAccepted') {
    fields.push(
      ['username', details?.username ? `@${details.username}` : unknown],
      ['telegramId', details?.telegramId ?? unknown],
      ['userName', userName || unknown],
      ['botUserId', details?.botUserId ?? unknown],
      ['language', details?.language ?? unknown],
      ['sourceStatus', details?.sourceStatus ?? unknown],
    );
  }
  if (item.eventKind === 'DepositCredited') {
    fields.push(['depositMethod', details?.depositMethod ?? unknown]);
  } else {
    fields.push(
      [
        'package',
        `${details?.packageName ?? unknown}${item.packageId !== null ? ` (#${item.packageId})` : ''}`,
      ],
      [
        'quantity',
        item.quantity !== null ? formatAmount(item.quantity, i18n.language, 0) : unknown,
      ],
    );
    if (item.eventKind === 'GearUpPurchased')
      fields.push([
        'unitPrice',
        details?.unitPrice != null
          ? `${formatAmount(details.unitPrice, i18n.language)} ${item.currency}`
          : unknown,
      ]);
  }
  return (
    <>
      <dl className="mt-4 grid gap-3 border-t border-slate-800/80 pt-3 sm:grid-cols-3">
        {fields.map(([key, value]) => (
          <div key={key}>
            <dt className="text-[11px] uppercase tracking-wide text-slate-500">
              {t(`bot.${key}`)}
            </dt>
            <dd className="mt-1 break-words text-sm text-slate-200" dir="auto">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {item.eventKind !== 'PinImportAccepted' && (
        <p className="mt-3 text-xs text-slate-400">
          {t(item.detailsSource === 'live' ? 'bot.liveDetailsNote' : 'bot.profileSnapshotNote')}
        </p>
      )}
      <p className="mt-2 text-sm text-slate-400">
        {item.eventKind === 'GearUpPurchased' || item.eventKind === 'LinkPurchased'
          ? t('bot.informational')
          : item.eventKind === 'PinImportAccepted'
            ? t('bot.stockExpense')
            : null}
      </p>
    </>
  );
}
