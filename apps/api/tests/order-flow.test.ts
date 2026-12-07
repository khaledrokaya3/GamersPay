import test from 'node:test';
import assert from 'node:assert/strict';
import {
  catalogForOrderKind,
  legacyOrdersPath,
  orderDayBounds,
  orderCreatePath,
  orderDetailPath,
  orderSectionPath,
  shiftOrderDay,
} from '../../web/src/features/orders/order-flow';
import type { CatalogTreeDto } from '../../web/src/contract/commerce';

test('each order flow exposes only matching subcategories and games without mutating shared catalog', () => {
  const tree: CatalogTreeDto = {
    games: [
      {
        id: 'mixed',
        name: 'Mixed',
        imageUrl: '/image',
        imageVersion: 1,
        subcategories: [
          {
            id: 'cards',
            name: 'Cards',
            fulfillmentKind: 'Cards',
            purchaseAsset: 'USD',
            products: [],
          },
          {
            id: 'topup',
            name: 'Top up',
            fulfillmentKind: 'TopUp',
            purchaseAsset: 'HUAWEI',
            products: [],
          },
        ],
      },
      {
        id: 'cards-only',
        name: 'Cards only',
        imageUrl: null,
        imageVersion: null,
        subcategories: [
          {
            id: 'cards2',
            name: 'Cards',
            fulfillmentKind: 'Cards',
            purchaseAsset: 'CNY',
            products: [],
          },
        ],
      },
    ],
  };
  const original = JSON.stringify(tree);
  const cards = catalogForOrderKind(tree, 'Cards');
  const topups = catalogForOrderKind(tree, 'TopUp');
  assert.deepEqual(
    cards.games.map((game) => game.id),
    ['mixed', 'cards-only'],
  );
  assert.deepEqual(
    cards.games[0]!.subcategories.map((sub) => sub.id),
    ['cards'],
  );
  assert.deepEqual(
    topups.games.map((game) => game.id),
    ['mixed'],
  );
  assert.deepEqual(
    topups.games[0]!.subcategories.map((sub) => sub.id),
    ['topup'],
  );
  assert.equal(topups.games[0]!.imageUrl, '/image');
  assert.equal(JSON.stringify(tree), original);
});

test('daily order bounds follow Cairo midnight and day navigation crosses month boundaries', () => {
  const { from, to } = orderDayBounds('2026-10-26');
  assert.equal(from, '2026-10-25T21:00:00.000Z');
  assert.equal(to, '2026-10-26T21:00:00.000Z');
  assert.equal(shiftOrderDay('2026-11-01', -1), '2026-10-31');
  assert.equal(shiftOrderDay('2026-12-31', 1), '2027-01-01');
});

test('Cards and Top-up have distinct canonical history, creation and detail paths', () => {
  assert.equal(orderSectionPath('Cards'), '/cards');
  assert.equal(orderSectionPath('TopUp'), '/topups');
  assert.equal(orderCreatePath('Cards'), '/cards/new');
  assert.equal(orderCreatePath('Cards', true), '/cards/new?instant=1');
  assert.equal(orderCreatePath('TopUp'), '/topups/new');
  assert.equal(orderDetailPath('Cards', 'card-id'), '/cards/card-id');
  assert.equal(orderDetailPath('TopUp', 'topup-id'), '/topups/topup-id');
});

test('old order URLs keep their order type and Cards instant purchase option', () => {
  assert.equal(legacyOrdersPath(''), '/cards');
  assert.equal(legacyOrdersPath('?kind=TopUp'), '/topups');
  assert.equal(legacyOrdersPath('?kind=TopUp&create=1'), '/topups/new');
  assert.equal(legacyOrdersPath('?kind=Cards&create=1&instant=1'), '/cards/new?instant=1');
});
