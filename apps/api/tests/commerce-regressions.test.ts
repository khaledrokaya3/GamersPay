import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  openingInputSchema,
  sellingRateInputSchema,
  moneyStringSchema,
  orderLineDraftSchema,
  stockSelectionStrategySchema,
} from '../src/shared/commerce';
import { allocateLineTotals, allocateConversionLots } from '../src/shared/pricing';
import { selectPins, type SelectablePin } from '../src/shared/trading';
import { PrismaSettingsRepository } from '../src/modules/settings/infrastructure/prisma-settings.repository';
import type { Database } from '../src/db/database';
import type { StockSelectionStrategy } from '../src/shared/schemas';

test('rates accept twelve decimal places without accepting overflowing monetary values', () => {
  assert.equal(
    sellingRateInputSchema.safeParse({
      operationId: 'rate',
      egpPerUsd: '53.123456789012',
      expectedVersion: 1,
    }).success,
    true,
  );
  assert.equal(moneyStringSchema.safeParse('100000000000000').success, false);
});

test('opening Huawei units are whole points and rate precision is independent of money precision', () => {
  const input = {
    operationId: 'opening',
    nativeWallets: [
      { asset: 'HUAWEI', units: '1.5', usdPerUnit: '0.000000123456' },
      { asset: 'CNY', units: '0', usdPerUnit: null },
    ],
    egpLots: [],
  };
  assert.equal(openingInputSchema.safeParse(input).success, false);
  input.nativeWallets[0]!.units = '1';
  assert.equal(openingInputSchema.safeParse(input).success, true);
});

test('source-specific order input rejects unsupported fields', () => {
  assert.equal(
    orderLineDraftSchema.safeParse({
      source: 'TopUp',
      productId: '00000000-0000-4000-8000-000000000001',
      quantity: 1,
      codes: ['secret'],
    }).success,
    false,
  );
});

test('many small invoice lines never produce a negative final allocation', () => {
  const lines = Array.from({ length: 4 }, () => ({ unitSellUsd: '0.005', quantity: 1 }));
  const totals = allocateLineTotals(lines, 'USD');
  assert.equal(
    totals.some((v) => Number(v) < 0),
    false,
  );
  assert.equal(
    totals.reduce((sum, v) => sum + Math.round(Number(v) * 100), 0),
    2,
  );
});

test('tiny conversion allocations never overassign or create negative USD shares', () => {
  const result = allocateConversionLots(
    Array.from({ length: 4 }, (_, i) => ({
      id: String(i),
      availableEgp: '1',
      incomeEligible: true,
    })),
    '4',
    '0.0002',
  );
  assert.equal(
    result.some((v) => Number(v.usdAmount) < 0),
    false,
  );
  assert.equal(
    result.reduce((sum, v) => sum + Math.round(Number(v.usdAmount) * 10000), 0),
    2,
  );
});

// --- nearestExpiry removal (bot-net-egp plan, fix 4) -------------------------
test('stock strategy contract rejects nearestExpiry and keeps the rest', () => {
  assert.equal(stockSelectionStrategySchema.safeParse('nearestExpiry').success, false);
  for (const value of ['fifo', 'lifo', 'lowestCost', 'highestCost', 'manual'])
    assert.equal(stockSelectionStrategySchema.safeParse(value).success, true, value);
  // The mirrored web contract and both locale files dropped it too (the
  // order form renders its picker straight from the schema options).
  const webSchemas = readFileSync(
    resolve(__dirname, '../../web/src/contract/schemas.ts'),
    'utf8',
  );
  assert.equal(webSchemas.includes('nearestExpiry'), false);
  for (const locale of ['en', 'ar']) {
    const messages = readFileSync(
      resolve(__dirname, `../../web/src/locales/${locale}.json`),
      'utf8',
    );
    assert.equal(messages.includes('nearestExpiry'), false, locale);
  }
});

test('selectPins treats a legacy nearestExpiry value exactly like fifo', () => {
  const pins: SelectablePin[] = [
    { id: 'b', cost: '5.0000', addedAt: '2026-01-02', expiryDate: null, wasReturned: false },
    { id: 'a', cost: '9.0000', addedAt: '2026-01-01', expiryDate: null, wasReturned: false },
    { id: 'c', cost: '1.0000', addedAt: '2026-01-03', expiryDate: null, wasReturned: false },
  ];
  const legacy = selectPins(pins, 2, 'nearestExpiry' as StockSelectionStrategy);
  assert.deepEqual(
    legacy.map((pin) => pin.id),
    ['a', 'b'],
  );
  assert.deepEqual(
    selectPins(pins, 2, 'fifo').map((pin) => pin.id),
    legacy.map((pin) => pin.id),
  );
  // Remaining strategies keep their ordering.
  assert.deepEqual(
    selectPins(pins, 2, 'lifo').map((pin) => pin.id),
    ['c', 'b'],
  );
  assert.deepEqual(
    selectPins(pins, 2, 'lowestCost').map((pin) => pin.id),
    ['c', 'b'],
  );
});

test('a settings row still holding nearestExpiry reads back as fifo', async () => {
  const row = {
    language: 'en',
    theme: 'dark',
    timeZone: 'Africa/Cairo',
    stockSelectionStrategy: 'nearestExpiry',
    expiryWarningDays: 3,
    scrambleKeypad: false,
    webPushEnabled: false,
  };
  const db = {
    one: async () => row,
    exec: async () => 0,
  } as unknown as Database;
  const settings = await new PrismaSettingsRepository(db).get();
  assert.equal(settings.stockSelectionStrategy, 'fifo');
});
