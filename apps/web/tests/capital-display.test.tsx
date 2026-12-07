import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { localCalendarDate } from '../src/shared/lib/format';
import en from '../src/locales/en.json';
import ar from '../src/locales/ar.json';

function setupEnvironment() {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  });
}

async function createI18n(locale: 'en' | 'ar' = 'en') {
  const i18n = createInstance();
  await i18n.init({
    lng: locale,
    resources: { en: { translation: en }, ar: { translation: ar } },
    initImmediate: false,
  });
  return i18n;
}

test('Total Capital page renders formula with stock, wallets, investments, debts; excludes bot deposits and purchases from grand total', async () => {
  setupEnvironment();
  const { TotalCapitalPage } = await import('../src/features/capital/TotalCapitalPage');
  const { capitalDisplayAmount } = await import('../src/features/capital/capital-display');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const today = localCalendarDate();

  // Mock data: Stock 100, EGP 500 @ 50 = 10 USD, USD 50, Investments 20, net debts 0 => 180 USD Total Capital
  client.setQueryData(['reports', 'capital'], {
    totalCapitalUsd: '180.0000',
    stock: {
      count: 5,
      valueUsd: '100.0000',
    },
    wallets: {
      huawei: { balance: '0.0000', usdPerUnit: null, valueUsd: '0.0000' },
      cny: { balance: '0.0000', usdPerUnit: null, valueUsd: '0.0000' },
      egp: { balance: '500.0000', egpPerUsd: '50.000000000000', valueUsd: '10.0000' },
    },
    investments: {
      principalEgp: '1000.0000',
      balanceEgp: '1000.0000',
      valueUsd: '20.0000',
    },
    bot: {
      unspentDepositsUsd: '45.0000',
      unspentDepositsEgp: '0.0000',
      unspentDepositsTotalUsd: '45.0000',
      gearupCodesProfitUsd: '15.0000',
      purchasesTotalUsd: '30.0000',
    },
    usdCash: {
      balanceUsd: '50.0000',
      valueUsd: '50.0000',
    },
    debts: {
      lentUsd: '0.0000',
      borrowedUsd: '0.0000',
      netUsd: '0.0000',
    },
    rates: {
      huaweiUsdPerUnit: null,
      cnyUsdPerUnit: null,
      egpPerUsd: '50.000000000000',
    },
  });

  client.setQueryData(['reports', 'capital', 'day', today], {
    from: `${today}T00:00:00.000Z`,
    to: `${today}T23:59:59.999Z`,
    netChangeUsd: '25.0000',
    positiveProfitUsd: '25.0000',
    negativeExpenseUsd: '0.0000',
    entries: [
      {
        id: 'trade-entry-1',
        time: `${today}T10:00:00.000Z`,
        kind: 'order_profit',
        stream: 'cards',
        titleEn: 'Card Orders Profit',
        titleAr: 'أرباح طلبات البطاقات',
        amountUsd: '25.0000',
        isPositive: true,
        count: 2,
      },
      {
        id: 'bot-entry-1',
        time: `${today}T11:00:00.000Z`,
        kind: 'bot_profit',
        stream: 'bot',
        titleEn: 'GearUp Bot Margin',
        titleAr: 'هامش مبيعات البوت جير اب',
        amountUsd: '0.0000',
        isPositive: true,
        count: 1,
      },
    ],
  });

  const i18n = await createI18n('en');
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TotalCapitalPage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  client.clear();

  // 1. Shows 180 USD grand total
  assert.match(html, />180(\.00)?\s*<span[^>]*>USD<\/span>/i);

  // 2. Values EGP at today's rate: 500 EGP is ~ 10 USD
  assert.match(html, /500(\.00)?\s*<span[^>]*>EGP<\/span>/);
  assert.match(html, /~\s*10(\.00)?\s*USD/);

  // 3. Formula strip reconciles exactly 100 + 0 + 0 + 10 + 20 + 50 + 0 = 180 USD
  assert.match(html, /\+100(\.00)?/); // stock
  assert.match(html, /\+10(\.00)?/); // EGP
  assert.match(html, /\+20(\.00)?/); // investments
  assert.match(html, /\+50(\.00)?/); // USD cash
  assert.match(html, />180(\.00)?\s*USD<\/span>/);

  // 4. Bot tracker is marked "Analytics Only" and NOT part of the grand total formula
  assert.match(html, /Analytics Only/);
  assert.match(html, /Bot Unspent Deposits/i);

  // 5. Daily ledger shows bot entry as "(Info only)" and net day change is exactly 25 USD (excludes bot margin)
  assert.match(html, />\+?25(\.00)?\s*USD<\/span>/); // Net day change is 25 USD
  assert.match(html, /Info only/);

  // 6. Display-only conversion uses the current EGP/USD rate and preserves signs.
  assert.equal(capitalDisplayAmount('180.0000', 'EGP', '50.0000'), '9000.0000');
  assert.equal(capitalDisplayAmount('-25.0000', 'EGP', '50.0000'), '-1250.0000');
  assert.equal(capitalDisplayAmount('180.0000', 'USD', '50.0000'), '180.0000');
  assert.match(html, /aria-label="Capital display currency"/);
  assert.match(html, /aria-pressed="true"[^>]*>USD<\/button>/);
});

test('Bot page renders virtual tracker with unspent deposits and displays overdrawn badge when net profit is negative', async () => {
  setupEnvironment();
  const { BotPage } = await import('../src/features/bot/BotPage');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const today = localCalendarDate();

  client.setQueryData(['bot', 'status'], {
    active: true,
    configured: true,
    epoch: 1,
    activeFrom: '2026-11-01T00:00:00Z',
    stoppedAt: null,
    lastScanAt: '2026-11-08T12:00:00Z',
    lastError: null,
    adminSync: null,
    inventoryExpenseUsd: '20.0000',
    unspentDepositsUsd: '150.0000',
    unspentDepositsEgp: '500.0000',
    gearupCodesProfitUsd: '-10.0000',
    totals: [
      { eventKind: 'DepositCredited', currency: 'USD', total: '150.0000', count: 3 },
      { eventKind: 'DepositCredited', currency: 'EGP', total: '500.0000', count: 1 },
      { eventKind: 'GearUpPurchased', currency: 'USD', total: '10.0000', count: 1 },
    ],
  });

  client.setQueryData(['bot', 'activity', 1, 'all', today], {
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    stats: [
      { eventKind: 'DepositCredited', currency: 'USD', total: '150.0000', count: 3 },
      { eventKind: 'DepositCredited', currency: 'EGP', total: '500.0000', count: 1 },
      { eventKind: 'GearUpPurchased', currency: 'USD', total: '10.0000', count: 1 },
      { eventKind: 'PinImportAccepted', currency: 'USD', total: '20.0000', count: 2 },
    ],
    netProfitUsd: '-10.0000',
    unspentDepositsUsd: '150.0000',
    unspentDepositsEgp: '500.0000',
    gearupCodesProfitUsd: '-10.0000',
    daily: {
      depositsUsd: '5.0000',
      depositsUsdCount: 1,
      depositsEgp: '100.0000',
      depositsEgpCount: 1,
      unspentDepositsUsd: '2.0000',
      unspentDepositsEgp: '50.0000',
      gearupSalesUsd: '3.0000',
      gearupSalesUsdCount: 1,
      gearupSalesEgp: '50.0000',
      gearupSalesEgpCount: 1,
      linksSalesUsd: '7.0000',
      linksSalesUsdCount: 1,
      linksSalesEgp: '0.0000',
      linksSalesEgpCount: 0,
      linksProfitUsd: '7.0000',
      gearupSoldCostUsd: '4.0000',
      withdrawnFromOldUsd: '0.0000',
      withdrawnFromOldEgp: '0.0000',
      inventoryExpenseUsd: '4.0000',
      inventoryExpenseCount: 1,
      gearupProfitUsd: '-1.0000',
      netProfitTodayUsd: '1.0000',
      incomplete: false,
    },
  });

  const i18n = await createI18n('en');
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <BotPage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  client.clear();

  // 1. Virtual tracker renders unspent deposits (150 USD + 500 EGP)
  assert.match(html, /Total Bot Deposits \(Unspent\)/);
  assert.match(html, /150(\.00)?\s*<span[^>]*>USD<\/span>/);
  assert.match(html, /\+\s*500(\.00)?\s*EGP/);

  // 2. GearUp Bot Codes Profit shows negative with stat-card-rose styling
  assert.match(html, /GearUp Bot Codes Profit/);
  assert.match(html, /stat-card-rose/);
  assert.match(html, /-10(\.00)?/);

  // 3. Daily cards split gross flows per stream (design v3): deposits, GearUp
  // and links sales/profit, and the P1 Net card. The old same-day unspent card
  // is gone — Remaining lives only in the lifetime card above.
  assert.doesNotMatch(html, /Bot deposits unspent today/);
  assert.match(html, /GearUp sold[^<]*USD/);
  assert.match(html, /GearUp sold[^<]*EGP/);
  assert.match(html, /Links sold[^<]*USD/);
  assert.match(html, /Links profit today/);
  assert.match(html, /Net Profit\/Loss Today/);
  assert.match(html, /GearUp profit \/ loss today/);
  assert.match(html, /text-rose-300[^>]*>-1(\.00)?/);
});
