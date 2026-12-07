import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { localCalendarDate } from '../src/shared/lib/format';
import en from '../src/locales/en.json';
import ar from '../src/locales/ar.json';

async function renderActivity(details: Record<string, unknown> | null, locale: 'en' | 'ar' = 'en') {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  const { BotPage } = await import('../src/features/bot/BotPage');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['bot', 'status'], {
    active: false,
    configured: false,
    epoch: 1,
    totals: [],
  });
  client.setQueryData(['bot', 'activity', 1, 'all', localCalendarDate()], {
    items: [
      {
        id: 'activity-123',
        sourceId: '27',
        outboxId: '81',
        eventKind: 'GearUpPurchased',
        amount: '12.5000',
        currency: 'USD',
        packageId: 7,
        quantity: 2,
        completedAt: '2026-10-29T10:00:00Z',
        importedAt: '2026-10-29T10:01:00Z',
        details,
        detailsSource: details ? 'saved' : 'unavailable',
      },
    ],
    total: 1,
    page: 1,
    pageSize: 20,
    stats: [],
    netProfitUsd: '0.0000',
  });
  const i18n = createInstance();
  await i18n.init({
    lng: locale,
    resources: { en: { translation: en }, ar: { translation: ar } },
    initImmediate: false,
  });
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <BotPage />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  client.clear();
  return html;
}

test('Bot activity shows actual Telegram identity, named package and exact receipt details while disconnected', async () => {
  const html = await renderActivity({
    telegramId: '9007199254740993123',
    username: 'real_user',
    firstName: 'Aya',
    lastName: 'Ali',
    language: 'ar',
    botUserId: '12',
    packageName: 'GearUp 100 Diamonds',
    unitPrice: '6.2500',
    sourceCreatedAt: '2026-10-29T09:59:00Z',
    sourceStatus: 'completed',
  });
  assert.match(html, /@real_user/);
  assert.match(html, /9007199254740993123/);
  assert.match(html, /Aya Ali/);
  assert.match(html, /GearUp 100 Diamonds/);
  assert.match(html, /6\.25/);
  assert.match(html, /12\.5/);
  assert.doesNotMatch(html, /12\.5000|6\.2500/);
  assert.doesNotMatch(html, />— /);
  assert.match(html, /activity-123/);
  assert.match(html, />81</);
});

test('legacy activity keeps its known value and IDs without rendering fake missing user or package values', async () => {
  const html = await renderActivity(null);
  assert.match(html, /12\.5/);
  assert.match(html, /#27/);
  assert.doesNotMatch(html, /@null|@undefined|Package #null|undefined/);
  assert.match(html, /Not available in saved bot data/);
  assert.doesNotMatch(html, /bot\.[a-zA-Z]+/);
});

test('Bot page renders links purchases, links profit, stock value and Net cards', async () => {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  const { BotPage } = await import('../src/features/bot/BotPage');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['bot', 'status'], {
    active: false,
    configured: false,
    epoch: 1,
    totals: [{ eventKind: 'LinkPurchased', currency: 'USD', total: '50.0000', count: 1 }],
    unspentDepositsUsd: '20.0000',
    unspentDepositsEgp: '0.0000',
    gearupCodesProfitUsd: '10.0000',
    totalDepositsUsd: '100.0000',
    totalDepositsEgp: '0.0000',
    linksProfitUsd: '50.0000',
    stockValueUsd: '40.0000',
    netProfitUsd: '-40.0000',
    inventoryExpenseUsd: '140.0000',
  });
  client.setQueryData(['bot', 'activity', 1, 'all', localCalendarDate()], {
    items: [
      {
        id: 'activity-links-1',
        sourceId: '31',
        outboxId: '91',
        eventKind: 'LinkPurchased',
        amount: '50.0000',
        currency: 'USD',
        packageId: 9,
        quantity: 100,
        completedAt: '2026-10-29T10:00:00Z',
        importedAt: '2026-10-29T10:01:00Z',
        details: {
          telegramId: '123456',
          username: 'link_buyer',
          firstName: 'Mona',
          lastName: null,
          language: 'en',
          botUserId: '10',
          packageName: 'Links 100',
          unitPrice: null,
          depositMethod: null,
          sourceStatus: 'completed',
          sourceCreatedAt: '2026-10-29T09:59:00Z',
        },
        detailsSource: 'saved',
      },
    ],
    total: 1,
    page: 1,
    pageSize: 20,
    stats: [],
    netProfitUsd: '-40.0000',
  });
  const i18n = createInstance();
  await i18n.init({
    lng: 'en',
    resources: { en: { translation: en }, ar: { translation: ar } },
    initImmediate: false,
  });
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <BotPage />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  client.clear();
  assert.match(html, /Links purchases/);
  assert.match(html, /Links 100/);
  assert.match(html, /Total Links Sales/);
  assert.match(html, /Links Profit/);
  assert.match(html, /Stock Value \(unsold\)/);
  assert.match(html, /Net Profit\/Loss/);
  assert.match(html, /Total Deposits/);
  assert.doesNotMatch(html, /bot\.[a-zA-Z]+/);
});

test('Arabic bot activity translates the new receipt and unknown-profile labels', async () => {
  const html = await renderActivity(null, 'ar');
  assert.match(html, /12\.5/);
  assert.doesNotMatch(
    html,
    /bot\.[a-zA-Z]+|Not available in saved bot data|Telegram username|Record ID/,
  );
  assert.match(html, /[\u0600-\u06ff]/);
});
