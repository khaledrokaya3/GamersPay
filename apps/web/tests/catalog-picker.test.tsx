import assert from 'node:assert/strict';
import test from 'node:test';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { renderToStaticMarkup } from 'react-dom/server';
import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { CatalogTreeDto, FulfillmentKind } from '../src/contract/commerce';
import { catalogForOrderKind } from '../src/features/orders/order-flow';
import ar from '../src/locales/ar.json';

const tree = (kind: FulfillmentKind): CatalogTreeDto => ({
  games: [
    {
      id: 'game',
      name: 'Game',
      imageUrl: null,
      imageVersion: null,
      subcategories: [
        {
          id: 'sub',
          name: 'Sub',
          fulfillmentKind: kind,
          purchaseAsset: 'CNY',
          stockOwner: 'website',
          products: [
            {
              id: 'product',
              name: 'Product',
              purchasePrice: '20.0000',
              defaultSellPrice: '5.0000',
              pricingVersion: 1,
              pricingReady: { stock: true, procurement: true },
              stockCount: 3,
              stockValue: '6.0000',
            },
          ],
        },
      ],
    },
  ],
});

async function picker(kind: FulfillmentKind, cardsOnly = false) {
  // The API's test runner uses the classic JSX transform, unlike Vite.
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  // The application store reads its persisted preference during module loading.
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  const { CatalogPicker } = await import('../src/features/catalog/CatalogPicker');
  const i18n = createInstance();
  await i18n.init({ lng: 'ar', resources: { ar: { translation: ar } }, initImmediate: false });
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <CatalogPicker
        tree={tree(kind)}
        mode="product"
        cardsOnly={cardsOnly}
        selection={{ gameId: 'game', subcategoryId: 'sub', productId: '' }}
        onChange={() => {}}
        walletBalances={{ CNY: '0.0000' }}
      />
    </I18nextProvider>,
  );
}

test('cards bought earlier remain selectable when the native wallet is empty', async () => {
  assert.doesNotMatch(await picker('Cards'), /disabled=""/);
});

test('unfunded direct top-ups remain disabled', async () => {
  assert.match(await picker('TopUp'), /disabled=""/);
});

test('stock picker preserves available counts with Arabic stock status', async () => {
  const html = await picker('Cards', true);
  assert.match(html, /مخزون منخفض/);
  assert.match(html, /3/);
  assert.doesNotMatch(html, /Low stock|stock\.status/);
});

test('order product selection uses bot stock counts without mutating the shared catalog', () => {
  const input = tree('Cards');
  const catalog = catalogForOrderKind(input, 'Cards', [{ productId: 'PRODUCT', available: 12 }]);
  assert.equal(catalog.games[0]!.subcategories[0]!.products[0]!.stockCount, 12);
  assert.equal(input.games[0]!.subcategories[0]!.products[0]!.stockCount, 3);
});

test('dashboard wallets remain visible when the selected report dates are invalid', async () => {
  // Initialize the same browser globals used for the picker rendering above.
  await picker('Cards');
  const { DashboardPage } = await import('../src/features/dashboard/DashboardPage');
  const { useUiStore } = await import('../src/shared/state/ui-store');
  const initialState = useUiStore.getInitialState();
  const previous = { ...initialState };
  const client = new QueryClient();
  client.setQueryData(['wallets'], {
    initializationRequired: false,
    cutoverAt: '2026-10-26T00:00:00Z',
    wallets: [
      {
        asset: 'CNY',
        balance: '123.4500',
        usdPerUnit: '0.14',
        valuationUsd: '17.2830',
        version: 1,
      },
    ],
    exchange: { egpPerUsd: null, version: 1 },
  });
  Object.assign(initialState, {
    period: 'custom',
    customFrom: '2026-10-28',
    customTo: '2026-10-27',
  });
  try {
    const i18n = createInstance();
    await i18n.init({ lng: 'ar', resources: { ar: { translation: ar } }, initImmediate: false });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <MemoryRouter>
            <DashboardPage />
          </MemoryRouter>
        </I18nextProvider>
      </QueryClientProvider>,
    );
    assert.match(html, /href="\/wallets\/yuan"/);
    assert.match(html, /123\.45/);
    assert.match(html, /role="alert"/);
  } finally {
    Object.assign(initialState, previous);
    client.clear();
  }
});
