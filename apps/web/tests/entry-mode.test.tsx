import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import en from '../src/locales/en.json';
import ar from '../src/locales/ar.json';
import type { EntryModePreviewDto, EntryModeStatusDto } from '../src/contract/entry-mode';

async function renderEntryMode(
  locale: 'en' | 'ar' = 'en',
  previewOverrides?: Partial<EntryModePreviewDto>,
) {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem: () => null, removeItem: () => null },
  });

  const { EntryModePage } = await import('../src/features/entry-mode/EntryModePage');

  const i18n = createInstance({
    lng: locale,
    fallbackLng: 'en',
    resources: {
      en: { translation: en },
      ar: { translation: ar },
    },
    interpolation: { escapeValue: false },
  });
  await i18n.init();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const mockStatus: EntryModeStatusDto = {
    entryModeActive: true,
    isLive: false,
    cutoverAt: null,
    initializedAt: null,
    balancesConfirmed: true,
    stockConfirmed: false,
    debtsConfirmed: false,
    billsConfirmed: false,
    investmentsConfirmed: false,
    botConfirmed: false,
    backupAcknowledged: false,
  };

  const mockPreview: EntryModePreviewDto = {
    totalCapitalUsd: '1500.0000',
    openingProfitUsd: '0.0000',
    breakdown: {
      usdCashBalance: '500.0000',
      stockCount: 10,
      stockValueUsd: '100.0000',
      egpBalance: '10000.0000',
      egpValueUsd: '200.0000',
      huaweiUnits: '100.0000',
      huaweiValueUsd: '90.0000',
      cnyUnits: '200.0000',
      cnyValueUsd: '28.0000',
      investmentsPrincipalEgp: '5000.0000',
      investmentsValueUsd: '100.0000',
      botUnspentUsd: '500.0000',
      botUnspentEgp: '0.0000',
      botUnspentTotalUsd: '500.0000',
      debtsLentUsd: '150.0000',
      debtsBorrowedUsd: '50.0000',
      debtsNetUsd: '100.0000',
    },
    rates: {
      egpPerUsd: '50.0000',
      huaweiUsdPerUnit: '0.9000',
      cnyUsdPerUnit: '0.1400',
    },
    sections: {
      balances: { confirmed: true, count: 1 },
      stock: { confirmed: false, count: 10 },
      debts: { confirmed: false, count: 2 },
      bills: { confirmed: false, count: 1 },
      investments: { confirmed: false, count: 1 },
      bot: { confirmed: false, count: 1 },
    },
    errors: [],
    warnings: [
      {
        path: 'stock',
        messageEn: 'Section stock has unconfirmed items',
        messageAr: 'قسم مخزون الأكواد به عناصر غير مؤكدة',
      },
    ],
    previewToken: 'test-preview-token-123456',
    canGoLive: true,
    ...previewOverrides,
  };

  queryClient.setQueryData(['entry-mode-status'], mockStatus);
  queryClient.setQueryData(['entry-mode-preview'], mockPreview);
  queryClient.setQueryData(['entry-mode-balances'], {
    balances: {
      usdCash: '500.0000',
      huaweiUnits: '100.0000',
      huaweiUsdPerUnit: '0.9000',
      cnyUnits: '200.0000',
      cnyUsdPerUnit: '0.1400',
      egpPerUsd: '50.0000',
      botUnspentUsd: '500.0000',
      botUnspentEgp: '0.0000',
      startWithoutBot: false,
    },
    egpLots: [],
  });
  queryClient.setQueryData(['entry-mode-stock'], { items: [] });
  queryClient.setQueryData(['entry-mode-debts'], { debts: [] });
  queryClient.setQueryData(['entry-mode-bills'], { bills: [] });
  queryClient.setQueryData(['entry-mode-investments'], { investments: [] });
  queryClient.setQueryData(['catalog'], { games: [] });

  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/entry-mode']}>
          <EntryModePage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );

  return html;
}

test('EntryMode UI Component Suite', async (t) => {
  await t.test('1. Renders EntryModePage header and navigation tabs in English', async () => {
    const html = await renderEntryMode('en');
    assert.ok(html.includes('Entry Mode &amp; First Run Setup') || html.includes('Entry Mode'));
    assert.ok(html.includes('Setup Mode (Draft)') || html.includes('Draft'));
    assert.ok(html.includes('Opening Balances'));
    assert.ok(html.includes('Opening Stock'));
    assert.ok(html.includes('Existing Debts'));
    assert.ok(html.includes('Existing Bills'));
    assert.ok(html.includes('Investments'));
    assert.ok(html.includes('Bot Integration'));
    assert.ok(html.includes('Summary &amp; Go Live') || html.includes('Go Live'));
  });

  await t.test('2. Renders Opening Capital and Opening Profit invariant ($0.00)', async () => {
    const html = await renderEntryMode('en');
    assert.ok(html.includes('1500') || html.includes('1,500'));
    assert.ok(html.includes('Opening Profit'));
    assert.ok(html.includes('$0'));
  });

  await t.test('3. Renders in Arabic with proper translations', async () => {
    const html = await renderEntryMode('ar');
    assert.ok(html.includes('وضع الإدخال والإعداد لأول مرة'));
    assert.ok(html.includes('وضع الإعداد (مسودة)'));
    assert.ok(html.includes('الأرصدة الافتتاحية'));
    assert.ok(html.includes('مخزون الأكواد'));
    assert.ok(html.includes('الديون القائمة'));
    assert.ok(html.includes('الفواتير الدورية'));
    assert.ok(html.includes('الاستثمارات'));
    assert.ok(html.includes('ربط البوت'));
  });

  await t.test('4. Balances tab renders cash and native wallet fields', async () => {
    const html = await renderEntryMode('en');
    assert.ok(html.includes('USD Cash Balance'));
    assert.ok(html.includes('Huawei Points'));
    assert.ok(html.includes('CNY Units (Yuan)'));
    assert.ok(html.includes('Baseline EGP per USD Rate'));
    assert.ok(html.includes('Opening EGP Lots'));
  });
});
