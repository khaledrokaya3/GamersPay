import assert from 'node:assert/strict';
import { localCalendarDate } from '../src/shared/lib/format';
import test from 'node:test';
import * as React from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InvestmentDto } from '../src/contract/investments';
import en from '../src/locales/en.json';
import ar from '../src/locales/ar.json';

const investment: InvestmentDto = {
  id: 'position',
  name: 'Savings',
  kind: 'Yield',
  currency: 'EGP',
  status: 'Active',
  principal: '100.0000',
  balance: '105.0000',
  pendingProfit: '1.0000',
  creditedProfit: '5.0000',
  realizedProfit: '0.0000',
  quantity: null,
  startAt: '2026-10-01T10:00:00Z',
  nextDueAt: '2026-10-29T18:00:00Z',
  version: 3,
  schedule: {
    frequency: 'daily',
    percentage: '5',
    paymentTime: '20:00',
    timeZone: 'Africa/Cairo',
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    weekDay: 0,
    monthDay: 1,
    yearMonth: 1,
    yearDay: 1,
  },
  processingError: null,
};

test('investment funding validates dates and decimals and normalizes the start timestamp', async () => {
  const { createInvestmentInput } = await import('../src/features/investments/investment-form');
  const now = new Date('2026-10-28T12:00:00Z');
  const draft = {
    name: 'Savings',
    kind: 'Yield' as const,
    currency: 'EGP' as const,
    amount: '100',
    startAt: '2026-10-28T10:00:00Z',
    quantity: '',
    schedule: investment.schedule!,
  };
  const result = createInvestmentInput(draft, 'operation-1', now);
  assert.equal(result.operationId, 'operation-1');
  assert.equal(result.startAt, '2026-10-28T10:00:00.000Z');
  assert.equal(result.amount, '100');
  assert.throws(() =>
    createInvestmentInput({ ...draft, startAt: '2026-10-29T10:00:00Z' }, 'op', now),
  );
  assert.throws(() =>
    createInvestmentInput({ ...draft, startAt: '2016-10-27T10:00:00Z' }, 'op', now),
  );
  assert.throws(() => createInvestmentInput({ ...draft, amount: '1e3' }, 'op', now));
  assert.throws(() =>
    createInvestmentInput({ ...draft, schedule: { ...draft.schedule, weekdays: [] } }, 'op', now),
  );
  assert.throws(() =>
    createInvestmentInput(
      { ...draft, schedule: { ...draft.schedule, weekdays: [0, 4] } },
      'op',
      now,
    ),
  );
  const selective = createInvestmentInput(
    {
      ...draft,
      schedule: { ...draft.schedule, weekdays: [0, 4], heldReleaseWeekday: 4 },
    },
    'op-selective',
    now,
  );
  assert.equal(selective.kind === 'clouds' ? selective.schedule.heldReleaseWeekday : null, 4);
});

test('stocks send optional quantity without a yield schedule', async () => {
  const { createInvestmentInput } = await import('../src/features/investments/investment-form');
  const result = createInvestmentInput(
    {
      name: 'Shares',
      kind: 'Stock',
      currency: 'EGP',
      amount: '100',
      startAt: '2026-10-28T10:00:00Z',
      quantity: '2.5',
      schedule: investment.schedule!,
    },
    'stock-op',
    new Date('2026-10-28T12:00:00Z'),
  );
  assert.equal(result.quantity, '2.5');
  assert.equal(result.schedule, null);
});

test('withdrawal waits for held earnings and respects closed positions', async () => {
  const { canCloseInvestment } = await import('../src/features/investments/investment-form');
  assert.equal(canCloseInvestment(investment), false);
  assert.equal(canCloseInvestment({ ...investment, pendingProfit: '0' }), true);
  assert.equal(canCloseInvestment({ ...investment, pendingProfit: '0', status: 'Closed' }), false);
  assert.equal(canCloseInvestment({ ...investment, kind: 'Stock', pendingProfit: '0' }), true);
});

test('investment display preserves four-decimal amounts at the storage boundary', async () => {
  const { investmentAmount } = await import('../src/features/investments/investment-form');
  assert.equal(investmentAmount('99999999999999.9999', 'en'), '99999999999999.9999');
  assert.equal(investmentAmount('-1.2345', 'en'), '-1.2345');
  assert.equal(investmentAmount('105.0000', 'ar'), '105');
  assert.equal(investmentAmount('1.5000', 'ar'), '1.5');
});

async function card(locale: 'en' | 'ar') {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  const { InvestmentCard } = await import('../src/features/investments/InvestmentCard');
  const i18n = createInstance();
  await i18n.init({
    lng: locale,
    resources: { en: { translation: en }, ar: { translation: ar } },
    initImmediate: false,
  });
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <InvestmentCard investment={investment} />
      </MemoryRouter>
    </I18nextProvider>,
  );
}

test('investment cards show native currency, held returns, Cairo due time and detail links', async () => {
  const html = await card('en');
  assert.match(html, /EGP/);
  assert.doesNotMatch(html, /USD/);
  assert.match(html, /Held returns/);
  assert.match(html, /Credited returns/);
  assert.match(html, /Cairo/);
  assert.match(html, /href="\/investments\/position"/);
});

test('Arabic investment cards translate financial labels without exposing translation keys', async () => {
  const html = await card('ar');
  assert.match(html, /عوائد معلقة/);
  assert.doesNotMatch(html, /investments\.|Held returns|Credited returns/);
});

test('new daily schedules select every release day and disclose non-compounding held returns', async () => {
  await card('en');
  const { ScheduleFields } = await import('../src/features/investments/InvestmentForms');
  const { newInvestmentDraft } = await import('../src/features/investments/investment-form');
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, initImmediate: false });
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ScheduleFields value={newInvestmentDraft('Yield').schedule} onChange={() => {}} />
    </I18nextProvider>,
  );
  assert.equal((html.match(/type="checkbox" checked=""/g) ?? []).length, 7);
  assert.match(html, /held without compounding/);
  assert.match(html, /not an annualized rate/);
  assert.match(html, /value="20:00"/);
});

test('partial daily schedules require one active day to receive held returns', async () => {
  const { ScheduleFields } = await import('../src/features/investments/InvestmentForms');
  const { hasHeldReleaseWeekday, newInvestmentDraft } =
    await import('../src/features/investments/investment-form');
  const base = newInvestmentDraft('Yield').schedule!;
  const schedule = { ...base, weekdays: [0, 4], heldReleaseWeekday: 4 };
  assert.equal(hasHeldReleaseWeekday(schedule), true);
  assert.equal(hasHeldReleaseWeekday({ ...schedule, heldReleaseWeekday: undefined }), false);

  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, initImmediate: false });
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ScheduleFields value={schedule} onChange={() => {}} />
    </I18nextProvider>,
  );
  assert.match(html, /Active day that receives held returns/);
  assert.match(html, /<option value="0">Sunday<\/option>/);
  assert.match(html, /<option value="4" selected="">Thursday<\/option>/);
  assert.match(html, /accumulated held returns wait for the selected payout day/);
});

test('investment overview displays only EGP cash and totals', async () => {
  await card('en');
  const { InvestmentsPage } = await import('../src/features/investments/InvestmentsPage');
  const client = new QueryClient();
  const totals = {
    capital: '0',
    balance: '0',
    creditedProfit: '0',
    heldProfit: '0',
    realizedProfit: '0',
  };
  client.setQueryData(['investments'], {
    cash: { EGP: '25' },
    totals,
    investments: [],
  });
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, initImmediate: false });
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <InvestmentsPage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  assert.doesNotMatch(html, /USD/);
  assert.match(html, /25 EGP/);
  assert.match(html, /No investments in this tab/);
  client.clear();
});

test('investment detail blocks withdrawal while earnings are held and renders immutable history', async () => {
  await card('en');
  const { InvestmentDetailPage } = await import('../src/features/investments/InvestmentDetailPage');
  const client = new QueryClient();
  client.setQueryData(['investment', investment.id, 1], {
    investment,
    events: [
      {
        id: 'event',
        kind: 'ProfitHeld',
        amount: '1.0000',
        baseAmount: '100.0000',
        percentage: '1',
        balanceAfter: '100.0000',
        pendingAfter: '1.0000',
        scheduledAt: '2026-10-28T18:00:00Z',
        createdAt: '2026-10-28T18:00:00Z',
      },
    ],
    total: 1,
    page: 1,
    pageSize: 20,
  });
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, initImmediate: false });
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/investments/position']}>
          <Routes>
            <Route path="/investments/:investmentId" element={<InvestmentDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  assert.match(html, /disabled=""[^>]*>Withdraw all funds/);
  assert.match(html, /Held returns cannot be discarded or paid early/);
  assert.match(html, /Return held/);
  assert.match(html, /Balance used for calculation/);
  assert.match(html, /Scheduled time/);
  assert.doesNotMatch(html, /investments\./);
  client.clear();
});

test('wallet and finance histories translate investment movements instead of showing internal names', async () => {
  await card('en');
  const { WalletLedger } = await import('../src/features/wallets/WalletPage');
  const { FinancePage } = await import('../src/features/finance/FinancePage');
  const client = new QueryClient();
  client.setQueryData(['wallet-entries', 'EGP', 'all', localCalendarDate(), 1, 20], {
    rows: ['InvestmentFunding', 'InvestmentReturn', 'InvestmentProfit'].map((kind, index) => ({
      id: String(index),
      operationId: 'op',
      effectKey: String(index),
      asset: 'EGP',
      units: '1.0000',
      kind,
      orderId: null,
      orderLineId: null,
      paymentId: null,
      allocationId: null,
      reversalOf: null,
      rateSnapshot: null,
      incomeEligible: false,
      createdAt: '2026-10-28T10:00:00Z',
    })),
    total: 3,
    page: 1,
    pageSize: 20,
  });
  const category = { id: 'category', nameAr: 'استثمار', nameEn: 'Investment', type: 'income' };
  client.setQueryData(['categories'], [category]);
  client.setQueryData(
    ['transactions'],
    [
      {
        id: 'gain',
        type: 'income',
        amount: '5',
        date: '2026-10-28',
        note: null,
        categoryId: category.id,
        category,
        currency: 'EGP',
        sourceKind: 'InvestmentRealization',
        editable: false,
      },
    ],
  );
  const i18n = createInstance();
  await i18n.init({ lng: 'ar', resources: { ar: { translation: ar } }, initImmediate: false });
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WalletLedger asset="EGP" />
          <FinancePage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  assert.match(html, /تمويل استثمار/);
  assert.match(html, /استرداد رأس مال الاستثمار/);
  assert.match(html, /ربح استثمار/);
  assert.match(html, /ربح أو خسارة استثمار محققة/);
  assert.doesNotMatch(
    html,
    /InvestmentFunding|InvestmentReturn|InvestmentProfit|InvestmentRealization/,
  );
  client.clear();
});

test('investment cards render kind-specific metadata for all 4 investment types', async () => {
  await card('ar');
  const { InvestmentCard } = await import('../src/features/investments/InvestmentCard');
  const i18n = createInstance();
  await i18n.init({
    lng: 'ar',
    resources: { ar: { translation: ar } },
    initImmediate: false,
  });

  const goldInv: InvestmentDto = {
    ...investment,
    id: 'gold-pos',
    name: 'سبيكة ذهب 21',
    kind: 'gold_funds',
    karat: 21,
    typeMode: 'physical',
    weightGrams: '10.5000',
    purchasePricePerGram: '3850.0000',
    makingCharge: '65.0000',
  };

  const equityInv: InvestmentDto = {
    ...investment,
    id: 'equity-pos',
    name: 'صندوق أسهم النمو',
    kind: 'equity_funds',
    fundKind: 'growth',
    unitsCount: '25.0000',
    unitPrice: '120.5000',
  };

  const cloudsInv: InvestmentDto = {
    ...investment,
    id: 'clouds-pos',
    name: 'حساب كلاودز اليومي',
    kind: 'clouds',
    status: 'Completed',
    earningCap: '5000.0000',
    lifetimeEarned: '5000.0000',
  };

  const htmlGold = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <InvestmentCard investment={goldInv} />
      </MemoryRouter>
    </I18nextProvider>,
  );
  assert.match(htmlGold, /عيار 21/);
  assert.match(htmlGold, /10\.5 g/);

  const htmlEquity = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <InvestmentCard investment={equityInv} />
      </MemoryRouter>
    </I18nextProvider>,
  );
  assert.match(htmlEquity, /نمو/);
  assert.match(htmlEquity, /120\.5 EGP/);
  assert.match(htmlEquity, /25/);

  const htmlClouds = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <InvestmentCard investment={cloudsInv} />
      </MemoryRouter>
    </I18nextProvider>,
  );
  assert.match(htmlClouds, /مكتمل/);
  assert.match(htmlClouds, /5000 EGP/);
});

test('InvestmentTypePage renders filtered positions and custom headers per kind', async () => {
  await card('ar');
  const { InvestmentTypePage } = await import('../src/features/investments/InvestmentTypePage');
  const client = new QueryClient();
  client.setQueryData(['investments'], {
    cash: { EGP: '1000' },
    totals: {
      capital: '500',
      balance: '500',
      creditedProfit: '0',
      heldProfit: '0',
      realizedProfit: '0',
    },
    investments: [
      {
        ...investment,
        id: 'gold-item',
        name: 'ذهب عيار 24',
        kind: 'gold_funds',
        karat: 24,
        typeMode: 'digital',
        weightGrams: '5.0000',
      },
    ],
  });
  client.setQueryData(
    ['investments', 'gold-prices'],
    [
      {
        id: 'price-24',
        karat: 24,
        pricePerGram: '4500.0000',
        effectiveAt: '2026-11-01T00:00:00Z',
        createdAt: '2026-11-01T00:00:00Z',
      },
    ],
  );

  const i18n = createInstance();
  await i18n.init({ lng: 'ar', resources: { ar: { translation: ar } }, initImmediate: false });

  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/investments/type/gold_funds']}>
          <Routes>
            <Route path="/investments/type/:type" element={<InvestmentTypePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );

  assert.match(html, /صناديق الذهب/);
  assert.match(html, /ذهب عيار 24/);
  assert.match(html, /4500 EGP/);
  client.clear();
});
