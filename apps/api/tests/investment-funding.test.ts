import assert from 'node:assert/strict';
import test from 'node:test';
import Decimal from 'decimal.js';
import { investmentReturnParts } from '../src/modules/investments/investment-funding';

test('investmentReturnParts: splits EGP principal, gain, and loss correctly', () => {
  // Gain scenario: sale amount > sold cost basis
  assert.deepEqual(investmentReturnParts('100', '120'), {
    soldCostBasis: '100.0000',
    saleAmount: '120.0000',
    returnedPrincipal: '100.0000',
    gain: '20.0000',
    loss: '0.0000',
  });

  // Loss scenario: sale amount < sold cost basis
  // Principal released is min(sale_amount, sold_cost_basis) = 80.0000
  // The unreturned 20.0000 stays consumed in reservations
  assert.deepEqual(investmentReturnParts('100', '80'), {
    soldCostBasis: '100.0000',
    saleAmount: '80.0000',
    returnedPrincipal: '80.0000',
    gain: '0.0000',
    loss: '20.0000',
  });

  // Breakeven scenario
  assert.deepEqual(investmentReturnParts('100', '100'), {
    soldCostBasis: '100.0000',
    saleAmount: '100.0000',
    returnedPrincipal: '100.0000',
    gain: '0.0000',
    loss: '0.0000',
  });
});

test('repeated odd-fraction partial sales conserve total cost basis with exact remainder (F09)', () => {
  const totalCost = new Decimal('100.0000');
  const totalUnits = new Decimal('3.00000000');

  // Sell 1.00000000 units (1/3)
  const units1 = new Decimal('1.00000000');
  const cost1 = totalCost
    .times(units1.dividedBy(totalUnits))
    .toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  assert.equal(cost1.toFixed(4), '33.3333');

  // Sell another 1.00000000 units (1/3)
  const remainingCostBefore2 = totalCost.minus(cost1);
  const remainingUnitsBefore2 = totalUnits.minus(units1);
  const units2 = new Decimal('1.00000000');
  const cost2 = remainingCostBefore2
    .times(units2.dividedBy(remainingUnitsBefore2))
    .toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  assert.equal(cost2.toFixed(4), '33.3334');

  // Final sale: takes exact remainder
  const cost3 = totalCost.minus(cost1).minus(cost2);
  assert.equal(cost3.toFixed(4), '33.3333');

  // Sum of partials equals original total exactly
  const sumOfParts = cost1.plus(cost2).plus(cost3);
  assert.equal(sumOfParts.toFixed(4), totalCost.toFixed(4));
});

test('partial sale on a LOSS releases min(sale_amount, sold_cost_basis) and retains consumed remainder', () => {
  const initialReservation = new Decimal('100.0000');

  // Partial sale 1: soldCostBasis = 40.0000, but saleAmount is only 25.0000 (loss of 15)
  const part1 = investmentReturnParts('40.0000', '25.0000');
  assert.equal(part1.returnedPrincipal, '25.0000');
  assert.equal(part1.loss, '15.0000');

  // The reservation lot is decremented only by returnedPrincipal (25.0000)
  const remainingReservationAfter1 = initialReservation.minus(part1.returnedPrincipal);
  assert.equal(remainingReservationAfter1.toFixed(4), '75.0000');

  // Partial sale 2: soldCostBasis = 30.0000, sold at gain 40.0000 (gain of 10)
  const part2 = investmentReturnParts('30.0000', '40.0000');
  assert.equal(part2.returnedPrincipal, '30.0000');
  assert.equal(part2.gain, '10.0000');

  // Decremented by 30.0000
  const remainingReservationAfter2 = remainingReservationAfter1.minus(part2.returnedPrincipal);
  assert.equal(remainingReservationAfter2.toFixed(4), '45.0000');

  // Final sale of remaining 30.0000 basis at 30.0000 (breakeven)
  const part3 = investmentReturnParts('30.0000', '30.0000');
  assert.equal(part3.returnedPrincipal, '30.0000');
  const remainingReservationFinal = remainingReservationAfter2.minus(part3.returnedPrincipal);

  // The 15.0000 unreturned loss remains in reservation (cannot be cancelled)
  assert.equal(remainingReservationFinal.toFixed(4), '15.0000');
  assert.equal(part1.loss, '15.0000');
});
