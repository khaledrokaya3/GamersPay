import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import type { CatalogTreeDto } from '../src/contract/commerce';

async function renderCatalog(locale: 'en' | 'ar') {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  const { CatalogPage } = await import('../src/features/catalog/CatalogPage');
  const i18n = createInstance();
  await i18n.init({
    lng: locale,
    initImmediate: false,
    resources: {
      en: { translation: { commerce: { Cards: 'Codes', visa: 'Visa' } } },
      ar: { translation: { commerce: { Cards: 'أكواد', visa: 'فيزا' } } },
    },
  });
  const tree: CatalogTreeDto = {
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
            fulfillmentKind: 'Cards',
            purchaseAsset: 'USD',
            stockOwner: 'website',
            products: [
              {
                id: 'product',
                name: 'Product',
                purchasePrice: '1.5000',
                defaultSellPrice: '5.0000',
                pricingVersion: 1,
                pricingReady: { stock: true, procurement: true },
                stockCount: 2,
                stockValue: '3.0000',
              },
            ],
          },
        ],
      },
    ],
  };
  const client = new QueryClient();
  client.setQueryData(['catalog'], tree);
  client.setQueryData(['bot', 'packages'], []);
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <CatalogPage />
        </I18nextProvider>
      </QueryClientProvider>,
    );
  } finally {
    client.clear();
  }
}

test('catalog identifies Codes and Visa in both languages while amounts stay USD', async () => {
  for (const locale of ['en', 'ar'] as const) {
    const html = await renderCatalog(locale);
    assert.match(html, locale === 'en' ? />Codes</ : />أكواد</);
    assert.match(html, locale === 'en' ? />Visa</ : />فيزا</);
    assert.match(html, /USD/);
    assert.doesNotMatch(html, />Cards</);
  }
});

test('catalog stock, purchase and selling values hide insignificant zeroes', async () => {
  const html = await renderCatalog('en');
  assert.match(html, /\$3</);
  assert.match(html, /1\.5 USD/);
  assert.match(html, /\$5</);
  assert.doesNotMatch(html, /(?:1\.5000|5\.0000|3\.0000)/);
});
