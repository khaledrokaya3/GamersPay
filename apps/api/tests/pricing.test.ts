import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  purchaseRate,
  nativeCostUsd,
  saleTotal,
  conversionDebit,
  allocateLineTotals,
  allocateConversionLots,
} from '../src/shared/pricing.js';
import { canonicalJson, computeRequestHash } from '../src/modules/finance/financial-postings.js';
import {
  orderLineDraftSchema,
  orderDraftV2Schema,
  openingInputSchema,
} from '../src/shared/commerce.js';

describe('Pricing and Math Primitives', () => {
  it('computes purchaseRate with 12 decimal places', () => {
    assert.equal(purchaseRate('100', '5000'), '0.020000000000');
    assert.equal(purchaseRate('100', '700'), '0.142857142857');
    assert.equal(purchaseRate('20', '1000'), '0.020000000000');

    // Reject non-positive or invalid
    assert.throws(() => purchaseRate('0', '5000'), /positive/);
    assert.throws(() => purchaseRate('100', '0'), /positive/);
    assert.throws(() => purchaseRate('-50', '5000'), /positive/);
    assert.throws(() => purchaseRate('100', '-5000'), /positive/);
    assert.throws(() => purchaseRate('abc', '5000'), /Invalid decimal/);
  });

  it('computes nativeCostUsd with 4 decimal places', () => {
    assert.equal(nativeCostUsd('200', 1, '0.020000000000'), '4.0000');
    assert.equal(nativeCostUsd('28', 1, '0.142857142857'), '4.0000');
    assert.equal(nativeCostUsd('100', 3, '0.020000000000'), '6.0000');

    assert.throws(() => nativeCostUsd('-200', 1, '0.02'), /nonnegative/);
    assert.throws(() => nativeCostUsd('200', 0, '0.02'), /Invalid inputs/);
    assert.throws(() => nativeCostUsd('200', 1.5, '0.02'), /Invalid inputs/);
  });

  it('computes saleTotal for USD and EGP with 2 decimal places', () => {
    assert.equal(saleTotal([{ unitSellUsd: '5', quantity: 1 }], 'EGP', '53.2'), '266.00');
    assert.equal(
      saleTotal(
        [
          { unitSellUsd: '5', quantity: 2 },
          { unitSellUsd: '2.5', quantity: 1 },
        ],
        'USD',
      ),
      '12.50',
    );
    assert.equal(
      saleTotal(
        [
          { unitSellUsd: '5', quantity: 2 },
          { unitSellUsd: '2.5', quantity: 1 },
        ],
        'EGP',
        '50',
      ),
      '625.00',
    );

    assert.throws(
      () => saleTotal([{ unitSellUsd: '5', quantity: 1 }], 'EGP'),
      /egpPerUsd is required/,
    );
    assert.throws(
      () => saleTotal([{ unitSellUsd: '5', quantity: 1 }], 'EGP', '0'),
      /egpPerUsd must be positive/,
    );
  });

  it('computes conversionDebit for EGP with 2 decimal places', () => {
    assert.equal(conversionDebit('200', '53.2'), '10640.00');
    assert.throws(() => conversionDebit('0', '53.2'), /positive/);
    assert.throws(() => conversionDebit('200', '-53.2'), /positive/);
  });

  it('allocates line totals with last-line remainder', () => {
    const lines = [
      { unitSellUsd: '3.3333', quantity: 1 },
      { unitSellUsd: '3.3333', quantity: 1 },
      { unitSellUsd: '3.3333', quantity: 1 },
    ];
    const allocated = allocateLineTotals(lines, 'USD');
    assert.equal(allocated.length, 3);
    const sum = allocated.reduce((acc, v) => acc + Number(v), 0);
    assert.equal(sum.toFixed(2), '10.00');
  });

  it('allocates conversion lots across multiple receipts with 4-decimal USD shares', () => {
    const lots = [
      { id: 'lot-1', availableEgp: '5320.00', incomeEligible: true },
      { id: 'lot-2', availableEgp: '5320.00', incomeEligible: true },
    ];
    const allocations = allocateConversionLots(lots, '10640.00', '200.00');
    assert.equal(allocations.length, 2);
    assert.equal(allocations[0]!.egpAmount, '5320.0000');
    assert.equal(allocations[0]!.usdAmount, '100.0000');
    assert.equal(allocations[1]!.egpAmount, '5320.0000');
    assert.equal(allocations[1]!.usdAmount, '100.0000');
  });

  it('canonicalJson produces identical strings regardless of key order', () => {
    const objA = { b: 2, a: 1, c: { z: 9, y: 8 } };
    const objB = { a: 1, c: { y: 8, z: 9 }, b: 2 };
    assert.equal(canonicalJson(objA), canonicalJson(objB));
    assert.equal(computeRequestHash(objA), computeRequestHash(objB));
  });

  it('validates orderLineDraftSchema and orderDraftV2Schema', () => {
    const validStock = {
      source: 'Stock',
      productId: 'a0000000-0000-0000-0000-000000000001',
      quantity: 5,
      strategy: 'fifo',
    };
    assert.ok(orderLineDraftSchema.parse(validStock));

    const validDraft = {
      operationId: 'op-123',
      date: '2026-10-26T10:00:00.000Z',
      saleCurrency: 'USD',
      fullyPaid: true,
      lines: [validStock],
    };
    assert.ok(orderDraftV2Schema.parse(validDraft));

    // Duplicate products should fail
    const duplicateDraft = {
      ...validDraft,
      lines: [validStock, validStock],
    };
    assert.throws(() => orderDraftV2Schema.parse(duplicateDraft), /Duplicate product/);
  });

  it('validates openingInputSchema', () => {
    const validOpening = {
      operationId: 'op-setup',
      nativeWallets: [
        { asset: 'HUAWEI', units: '5000.00', usdPerUnit: '0.02' },
        { asset: 'CNY', units: '0.00', usdPerUnit: null },
      ],
      egpLots: [
        { amount: '5000.00', incomeEligible: true },
        { amount: '5640.00', incomeEligible: false },
      ],
    };
    assert.ok(openingInputSchema.parse(validOpening));

    // Units > 0 requires positive usdPerUnit
    const invalidOpening = {
      operationId: 'op-setup',
      nativeWallets: [
        { asset: 'HUAWEI', units: '5000.00', usdPerUnit: null },
        { asset: 'CNY', units: '0.00', usdPerUnit: null },
      ],
      egpLots: [],
    };
    assert.throws(() => openingInputSchema.parse(invalidOpening), /usdPerUnit is required/);
  });
});
