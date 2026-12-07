import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../src/locales/en.json';

test('stock import result renders count-free imported row labels', async () => {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  });
  const { StockImportResult } = await import('../src/features/stock/StockImportResult');
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, initImmediate: false });
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <StockImportResult
        data={{
          valid: 1,
          duplicates: 0,
          invalid: 0,
          productId: '00000000-0000-4000-8000-000000000001',
          imported: [{ line: 1, code: 'CODE-1', cost: '2.0000' }],
        }}
        onClose={() => {}}
      />
    </I18nextProvider>,
  );
  assert.match(html, /Imported successfully/);
  assert.doesNotMatch(html, /\{\{count\}\}/);
});
