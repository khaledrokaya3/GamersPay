import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import en from '../src/locales/en.json';
import ar from '../src/locales/ar.json';
import type { OrderEditStateDto, OrderEditPreview } from '../src/contract/order-edit';

async function helpers() {
  const module = await import('../src/features/orders/order-edit-form').catch(() => ({}));
  assert.ok('submitOrderEdit' in module, 'durable order-edit submission must exist');
  return module as typeof import('../src/features/orders/order-edit-form');
}
const owner = 'abcdef01-1234-4000-8000-123456789abc',
  order = 'abcdef02-1234-4000-8000-123456789abc';
const command = {
  operationId: 'edit-operation',
  expectedStateToken: 'a'.repeat(64),
  date: new Date().toISOString(),
  totalSellPrice: '120',
  lineCosts: [],
  paidDifference: false,
  refundConfirmed: false,
  customerName: 'Alice',
};
function storage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}
test('order edit retries original immutable command after response loss and reload', async () => {
  const { submitOrderEdit, readPendingEdit } = await helpers(),
    store = storage();
  await assert.rejects(
    submitOrderEdit(store, owner, order, command, async (body) => {
      assert.deepEqual(readPendingEdit(store, owner, order), body);
      throw new TypeError('response lost');
    }),
  );
  let sent: unknown;
  await submitOrderEdit(
    store,
    owner.toUpperCase(),
    order,
    {
      ...command,
      operationId: 'retry-operation',
      date: new Date().toISOString(),
      totalSellPrice: '120.00',
    },
    async (body) => {
      sent = body;
      return {};
    },
  );
  assert.deepEqual(sent, command);
  assert.equal(readPendingEdit(store, owner, order), null);
});

test('changing money after a failed save submits the latest amounts instead of the stored draft', async () => {
  const { submitOrderEdit, readPendingEdit } = await helpers(),
    store = storage();
  await assert.rejects(
    submitOrderEdit(store, owner, order, command, async () => {
      throw new TypeError('connection lost');
    }),
  );
  const latest = { ...command, operationId: 'new-money-edit', totalSellPrice: '200' };
  let sent: unknown;
  await submitOrderEdit(store, owner, order, latest, async (body) => {
    sent = body;
    return {};
  });
  assert.deepEqual(sent, latest);
  assert.equal(readPendingEdit(store, owner, order), null);
});

test('a refreshed order starts a new save even when the desired money matches an older operation', async () => {
  const { submitOrderEdit } = await helpers(),
    store = storage();
  await assert.rejects(
    submitOrderEdit(store, owner, order, command, async () => {
      throw new TypeError('response lost');
    }),
  );
  const latest = {
    ...command,
    operationId: 'current-order-edit',
    expectedStateToken: 'b'.repeat(64),
  };
  let sent: unknown;
  await submitOrderEdit(store, owner, order, latest, async (body) => {
    sent = body;
    return {};
  });
  assert.deepEqual(sent, latest, 'a cached response must not pretend to edit a newer order state');
});
test('order edit retains uncertain commands until success or server rollback proof', async () => {
  const { submitOrderEdit, readPendingEdit } = await helpers(),
    store = storage();
  await assert.rejects(
    submitOrderEdit(store, owner, order, command, async () => {
      throw { status: 503 };
    }),
  );
  await assert.rejects(
    submitOrderEdit(store, owner, order, command, async () => {
      throw { status: 401 };
    }),
  );
  assert.ok(readPendingEdit(store, owner, order));
  await assert.rejects(
    submitOrderEdit(store, owner, order, command, async () => {
      throw { status: 409, details: { orderEditNotCommitted: true } };
    }),
  );
  assert.equal(readPendingEdit(store, owner, order), null);
});
test('order edit cannot send without durable storage and isolates owners and orders', async () => {
  const { submitOrderEdit, readPendingEdit } = await helpers();
  let sent = 0;
  const store = {
    ...storage(),
    setItem: () => {
      throw Error('blocked');
    },
  };
  await assert.rejects(
    submitOrderEdit(store, owner, order, command, async () => {
      sent++;
      return {};
    }),
  );
  assert.equal(sent, 0);
  const good = storage();
  await assert.rejects(
    submitOrderEdit(good, owner, order, command, async () => {
      throw Error('lost');
    }),
  );
  assert.equal(readPendingEdit(good, owner, 'different-order'), null);
  assert.equal(readPendingEdit(good, 'different-owner', order), null);
});

test('opening an order with an old failed save shows current editable amounts and a normal Save button', async () => {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  const store = storage(),
    { submitOrderEdit } = await helpers();
  await assert.rejects(
    submitOrderEdit(store, owner, order, command, async () => {
      throw new TypeError('connection lost');
    }),
  );
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
  const state: OrderEditStateDto = {
    id: order,
    number: 1,
    ownerId: owner,
    expectedStateToken: 'b'.repeat(64),
    accountingVersion: 2,
    status: 'Completed',
    saleCurrency: 'USD',
    totalSellPrice: '100.0000',
    paidAmount: '100',
    costUsdSnapshot: '4',
    customerName: 'Alice',
    contactId: null,
    sellingRateSnapshot: null,
    lines: [],
  };
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, initImmediate: false });
  const client = new QueryClient();
  try {
    const { OrderEditForm } = await import('../src/features/orders/OrderEditModal');
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { sessionStorage: store },
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <OrderEditForm
            state={state}
            refreshing={false}
            refresh={async () => {}}
            close={() => {}}
          />
        </I18nextProvider>
      </QueryClientProvider>,
    );
    assert.doesNotMatch(html, /uncertain result|locked until resolved|>Retry</i);
    assert.doesNotMatch(html, /<fieldset[^>]*disabled/);
    assert.match(
      html,
      /value="100"/,
      'load the saved order amount rather than a stale local draft',
    );
    assert.match(html, />Save</);
  } finally {
    client.clear();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('actual edit fields disable payment on unpaid orders and keep card costs hidden', async () => {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  const module = await import('../src/features/orders/OrderEditFields').catch(() => ({}));
  assert.ok('OrderEditFields' in module, 'shared edit fields must exist');
  const { OrderEditFields } = module as typeof import('../src/features/orders/OrderEditFields');
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, initImmediate: false });
  const state = {
    id: order,
    number: 1,
    status: 'PartiallyPaid',
    accountingVersion: 2,
    ownerId: owner,
    expectedStateToken: 'a'.repeat(64),
    totalSellPrice: '100.0000',
    paidAmount: '40.0000',
    costUsdSnapshot: '4',
    saleCurrency: 'USD' as const,
    customerName: null,
    contactId: null,
    sellingRateSnapshot: null,
    lines: [
      {
        id: order,
        source: 'Stock',
        quantity: 1,
        purchaseAssetSnapshot: 'USD',
        nativeUnitsTotal: '4',
        usdPerUnitSnapshot: null,
      },
    ],
  };
  const { createEditDraft } = await helpers();
  const preview = {
    expectedStateToken: 'a'.repeat(64),
    totalSellPrice: '30',
    paidAmount: '30',
    remaining: '0',
    additionalPayment: '0',
    refund: '10',
    costUsdSnapshot: '4',
    usdListTotal: '30',
    needsCustomer: true,
    needsRefundConfirmation: true,
    paidDifferenceAllowed: false,
    changed: true,
    lineChanges: [],
  };
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <OrderEditFields
        state={state}
        draft={createEditDraft(state, null)}
        onChange={() => {}}
        preview={preview}
        locked={false}
      />
    </I18nextProvider>,
  );
  assert.match(html, /<input(?=[^>]*name="paidDifference")(?=[^>]*disabled)[^>]*>/);
  assert.doesNotMatch(html, /name="cost-/);
  assert.match(html, /name="refundConfirmed"/);
  assert.match(html, /name="customerName"/);
});

test('top-up fields show saved costs and exact wallet effects in both languages', async () => {
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  const { OrderEditFields } = await import('../src/features/orders/OrderEditFields');
  const { createEditDraft } = await helpers();
  const state: OrderEditStateDto = {
    id: order,
    number: 1,
    ownerId: owner,
    expectedStateToken: 'a'.repeat(64),
    accountingVersion: 2,
    status: 'Completed',
    saleCurrency: 'USD',
    totalSellPrice: '100.0000',
    paidAmount: '100',
    costUsdSnapshot: '4',
    customerName: 'Alice',
    contactId: null,
    sellingRateSnapshot: null,
    lines: [
      {
        id: order,
        source: 'TopUp',
        quantity: 1,
        purchaseAssetSnapshot: 'HUAWEI',
        nativeUnitsTotal: '200',
        usdPerUnitSnapshot: '0.02',
      },
    ],
  };
  const preview: OrderEditPreview = {
    expectedStateToken: 'a'.repeat(64),
    totalSellPrice: '120',
    paidAmount: '120',
    remaining: '0',
    additionalPayment: '20',
    refund: '0',
    costUsdSnapshot: '5',
    usdListTotal: '120',
    needsCustomer: false,
    needsRefundConfirmation: false,
    paidDifferenceAllowed: true,
    changed: true,
    lineChanges: [
      {
        lineId: order,
        asset: 'HUAWEI',
        nativeTotal: '250',
        nativeDelta: '50',
        costUsd: '5',
        costUsdDelta: '1',
      },
    ],
  };
  const draft = createEditDraft(state, null);
  assert.equal(draft.totalSellPrice, '100');
  for (const language of ['en', 'ar']) {
    const i18n = createInstance();
    await i18n.init({
      lng: language,
      resources: { en: { translation: en }, ar: { translation: ar } },
      initImmediate: false,
    });
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <OrderEditFields
          state={state}
          draft={draft}
          preview={preview}
          locked={false}
          onChange={() => {}}
        />
      </I18nextProvider>,
    );
    assert.match(html, /name="cost-/);
    assert.equal(html.match(/-50(?=\s|<)/g)?.length, 1, 'wallet correction is displayed once');
    assert.match(html, /0.02/);
    assert.doesNotMatch(html, /orderEdit\./);
    assert.doesNotMatch(html, /<input(?=[^>]*name="paidDifference")(?=[^>]*disabled)[^>]*>/);
  }
});
