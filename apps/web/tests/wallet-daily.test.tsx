import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { WalletDaySummary, WalletEntryDto } from '../src/contract/commerce';
import { localCalendarDate } from '../src/shared/lib/format';
import en from '../src/locales/en.json';
import ar from '../src/locales/ar.json';

const summary: WalletDaySummary = {
  resultUsd: '13.0000',
  receivedUsd: '20.0000',
  receivedEgp: '500.0000',
  receivedEgpUsd: '10.0000',
  unvaluedEgp: '0.0000',
  nativeMovement: '60.0000',
  procurementUsd: '5.0000',
  orderCostUsd: '2.0000',
};
async function render(locale: 'en' | 'ar', element: React.ReactNode) {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  const i18n = createInstance();
  await i18n.init({
    lng: locale,
    resources: { en: { translation: en }, ar: { translation: ar } },
    initImmediate: false,
  });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{element}</I18nextProvider>);
}
test('wallet cards show signed daily result, EGP receipts and separate saved USD equivalent in both languages', async () => {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  const { WalletDayCards } = await import('../src/features/wallets/WalletDayDetails');
  for (const locale of ['en', 'ar'] as const) {
    const html = await render(locale, <WalletDayCards summary={summary} asset="CNY" />);
    for (const value of ['+13 USD', '20 USD', '500 EGP', '10 USD', '5 USD', '2 USD'])
      assert.ok(html.includes(value), value);
    assert.doesNotMatch(html, /13\.0000|500\.0000|commerce\./);
    assert.ok(html.includes(locale === 'en' ? 'Yuan' : '\u064a\u0648\u0627\u0646'));
    assert.doesNotMatch(html, />CNY</);
  }
  const unknown = await render(
    'en',
    <WalletDayCards summary={{ ...summary, resultUsd: '-2', unvaluedEgp: '500' }} asset="EGP" />,
  );
  assert.match(unknown, /-2 USD/);
  assert.match(unknown, /role="status"/);
});
test('actual daily wallet ledger shows day navigation, full order details and received revenue', async () => {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  const { WalletLedger } = await import('../src/features/wallets/WalletPage');
  const client = new QueryClient();
  const row: WalletEntryDto = {
    id: 'spend',
    operationId: 'op',
    effectKey: 'spend',
    asset: 'CNY',
    units: '-40',
    kind: 'Spend',
    orderId: 'order',
    orderLineId: 'line',
    paymentId: null,
    allocationId: null,
    reversalOf: null,
    rateSnapshot: '0.050000000000',
    incomeEligible: false,
    createdAt: '2026-10-29T10:00:00Z',
    receivedAmount: '20.0000',
    receivedCurrency: 'USD',
    receivedUsd: '20',
    usdEffect: '18.0000',
    order: {
      id: 'order',
      number: 42,
      customerName: 'Alice',
      status: 'Completed',
      saleCurrency: 'USD',
      totalSellPrice: '20',
      paidAmount: '20',
      costUsdSnapshot: '2',
      profitUsd: '18',
      lines: [
        {
          id: 'line',
          gameName: 'Exact Game',
          subcategoryName: 'Global',
          productName: '100 Gems',
          quantity: 1,
          asset: 'CNY',
          nativeUnits: '40',
          costUsd: '2',
          sellTotal: '20',
        },
      ],
    },
  };
  client.setQueryData(['wallet-entries', 'CNY', 'all', localCalendarDate(), 1, 20], {
    rows: [row],
    summary,
    total: 1,
    page: 1,
    pageSize: 20,
  });
  try {
    const html = await render(
      'en',
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WalletLedger asset="CNY" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    for (const value of [
      'type="date"',
      'Alice',
      'Exact Game',
      '100 Gems',
      '20 USD',
      '2 USD',
      '+18 USD',
      '+13 USD',
      'href="/orders/order"',
      '0.05',
    ])
      assert.ok(html.includes(value), value);
    assert.doesNotMatch(html, /20\.0000|18\.0000|commerce\./);
  } finally {
    client.clear();
  }
});
