import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../src/locales/en.json';

test('compact order summary shows full product details, trimmed cost/sale and signed loss', async () => {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  const module = await import('../src/features/orders/OrderSummary').catch(() => ({}));
  assert.ok('OrderSummary' in module, 'readable shared order summary exists');
  const { OrderSummary } = module as typeof import('../src/features/orders/OrderSummary');
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, initImmediate: false });
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <OrderSummary
        order={{
          number: 12,
          customerName: 'Alice',
          status: 'Completed',
          saleCurrency: 'USD',
          totalSellPrice: '2.1000',
          paidAmount: '2.1000',
          costUsdSnapshot: '3.0000',
          profitUsd: '-0.9000',
          lines: [
            {
              gameName: 'Long game title',
              gameImageUrl: '/api/catalog/games/game-1/image?v=1-20261029',
              subcategoryName: 'Region',
              productName: 'Exact product name',
              quantity: 2,
              costUsd: '3',
              sellTotal: '2.1',
              purchaseAsset: 'USD',
              profitUsd: '-0.9000',
            },
          ],
        }}
      />
    </I18nextProvider>,
  );
  for (const text of [
    'Alice',
    'Long game title',
    'alt="Long game title"',
    'Region',
    'Exact product name',
    '2.1 USD',
    'USD 3',
    '-0.9 USD',
  ])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /2\.1000|3\.0000|text-\[10px\]|hidden.*lg:block/);
});
