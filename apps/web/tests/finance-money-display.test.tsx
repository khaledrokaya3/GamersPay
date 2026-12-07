import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import en from '../src/locales/en.json';
import ar from '../src/locales/ar.json';

async function renderPage(page: 'finance' | 'contact' | 'stock', locale: 'en' | 'ar') {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  const client = new QueryClient();
  let element: React.ReactNode;
  let path = '/finance';
  let entry = path;
  if (page === 'finance') {
    const { FinancePage } = await import('../src/features/finance/FinancePage');
    client.setQueryData(['categories'], []);
    client.setQueryData(
      ['transactions'],
      [
        {
          id: 'tx',
          type: 'income',
          amount: '13.5000',
          date: '2026-10-29T12:00:00Z',
          currency: 'USD',
          note: null,
          categoryId: 'category',
          category: { nameEn: 'Income', nameAr: 'دخل' },
        },
      ],
    );
    element = <FinancePage />;
  } else if (page === 'contact') {
    const { ContactDetailPage } = await import('../src/features/contacts/ContactsPage');
    client.setQueryData(['contact', 'contact'], {
      id: 'contact',
      name: 'Customer',
      type: 'Customer',
      phone: null,
      boughtTotal: '2.5000',
      soldTotal: '10.0000',
      outstanding: '1.5000',
      orders: [
        { id: 'order', number: 1, totalSellPrice: '10.0000', status: 'Completed', currency: 'USD' },
      ],
    });
    path = '/contacts/:contactId';
    entry = '/contacts/contact';
    element = <ContactDetailPage />;
  } else {
    const { StockPage } = await import('../src/features/stock/StockPage');
    client.setQueryData(['catalog'], {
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
                  stockCount: 1,
                  stockValue: '1.5000',
                },
              ],
            },
          ],
        },
      ],
    });
    client.setQueryData(['pins', 'product', '', 1], {
      rows: [
        {
          id: 'pin',
          code: 'CODE',
          masked: 'CODE',
          costPrice: '1.5000',
          status: 'InStock',
          wasReturned: false,
          expiryDate: null,
          addedAt: '2026-10-29T12:00:00Z',
          expiryState: 'ok',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 10,
    });
    client.setQueryData(['in-stock-count', 'product'], { rows: [], total: 1 });
    path = '/stock';
    entry = '/stock?product=product';
    element = <StockPage />;
  }
  const i18n = createInstance();
  await i18n.init({
    lng: locale,
    resources: { en: { translation: en }, ar: { translation: ar } },
    initImmediate: false,
  });
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route path={path} element={element} />
            </Routes>
          </MemoryRouter>
        </I18nextProvider>
      </QueryClientProvider>,
    )
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ');
  } finally {
    client.clear();
  }
}

test('Finance transactions show significant decimal digits in both languages', async () => {
  for (const locale of ['en', 'ar'] as const) {
    const text = await renderPage('finance', locale);
    assert.ok(text.includes('13.5 USD'));
    assert.ok(!text.includes('13.5000'));
  }
});

test('contact totals and order invoices hide stored decimal padding', async () => {
  const text = await renderPage('contact', 'en');
  assert.ok(text.includes('2.5 USD'));
  assert.ok(text.includes('10 USD'));
  assert.ok(text.includes('1.5 USD'));
  assert.ok(!text.includes('.0000') && !text.includes('.5000'));
});

test('stock valuation and individual card costs use the same trimmed precision', async () => {
  const text = await renderPage('stock', 'en');
  assert.ok(text.includes('$1.5'));
  assert.ok(!text.includes('$1.50'));
});
