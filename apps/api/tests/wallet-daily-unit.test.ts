import assert from 'node:assert/strict';
import test from 'node:test';

async function model() {
  const module = await import('../src/modules/wallets/wallet-daily').catch(() => ({}));
  assert.ok('walletDayTotals' in module, 'daily wallet calculation exists');
  return module as typeof import('../src/modules/wallets/wallet-daily');
}
test('daily wallet result follows owner USD13 rule and charges full cost once for partial payments', async () => {
  const { walletDayTotals } = await model();
  const rows = [
    { units: '100', kind: 'Purchase', usdEffect: '-5' },
    { units: '-40', kind: 'Spend', usdEffect: '-2' },
    {
      units: '0',
      kind: 'CustomerPayment',
      receivedAmount: '20',
      receivedCurrency: 'USD',
      receivedUsd: '20',
      usdEffect: '20',
    },
  ];
  assert.equal(walletDayTotals(rows).resultUsd, '13.0000');
  assert.equal(
    walletDayTotals([
      { units: '-40', kind: 'Spend', usdEffect: '-2' },
      {
        units: '0',
        kind: 'CustomerPayment',
        receivedAmount: '10',
        receivedCurrency: 'USD',
        receivedUsd: '10',
        usdEffect: '10',
      },
    ]).resultUsd,
    '8.0000',
  );
  assert.equal(
    walletDayTotals([
      {
        units: '0',
        kind: 'CustomerPayment',
        receivedAmount: '10',
        receivedCurrency: 'USD',
        receivedUsd: '10',
        usdEffect: '10',
      },
    ]).resultUsd,
    '10.0000',
  );
});
test('daily results separate native EGP and its saved-rate USD equivalent, refunds and movements', async () => {
  const { walletDayTotals } = await model();
  const total = walletDayTotals([
    { units: '1000', kind: 'SaleReceipt' },
    { units: '-200', kind: 'OrderRefund' },
    {
      units: '0',
      kind: 'CustomerPayment',
      receivedAmount: '1000',
      receivedCurrency: 'EGP',
      receivedUsd: '20',
      usdEffect: '20',
    },
    {
      units: '0',
      kind: 'CustomerRefund',
      receivedAmount: '-200',
      receivedCurrency: 'EGP',
      receivedUsd: '-4',
      usdEffect: '-4',
    },
    { units: '0', kind: 'OrderCost', usdEffect: '-2' },
  ]);
  assert.equal(total.receivedEgp, '800.0000');
  assert.equal(total.receivedEgpUsd, '16.0000');
  assert.equal(total.resultUsd, '14.0000');
  assert.equal(total.nativeMovement, '800.0000');
});
test('mixed-wallet receipts are allocated once with exact remainders and symmetric refunds', async () => {
  const { allocateWalletAmount } = await model();
  const weights = [
    { asset: 'CNY', weight: '1' },
    { asset: 'HUAWEI', weight: '1' },
    { asset: 'USD', weight: '1' },
  ];
  const a = allocateWalletAmount('1', weights),
    r = allocateWalletAmount('-1', weights);
  assert.deepEqual(a, { CNY: '0.3333', HUAWEI: '0.3333', USD: '0.3334' });
  assert.deepEqual(r, { CNY: '-0.3333', HUAWEI: '-0.3333', USD: '-0.3334' });
});
