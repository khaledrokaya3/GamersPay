import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import * as reporting from '../src/modules/reports/reports.service.js';
import { registerReportRoutes } from '../src/routes/reports.js';
import { ContactsService } from '../src/modules/contacts/contacts.service.js';
import type { Database } from '../src/db/database.js';
import { BackupService } from '../src/modules/backup/backup.service.js';
import { readFileSync } from 'node:fs';
import { createCipheriv, createHmac, pbkdf2Sync } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

type CashEntry = {
  type: string;
  amount: string;
  currency: string;
  accountingVersion: number;
  profitEligible: boolean;
  date: Date;
};
const cash = (type: string, amount: string, extra: Partial<CashEntry> = {}): CashEntry => ({
  type,
  amount,
  currency: 'USD',
  accountingVersion: 2,
  profitEligible: true,
  date: new Date('2026-10-26T10:00:00Z'),
  ...extra,
});
const math = reporting as unknown as {
  summarizeCashEntries?: (entries: CashEntry[]) => {
    usdIncome: string;
    usdExpenses: string;
    netCashProfitUsd: string;
  };
};

for (const [name, purchase, want] of [
  ['prepaid wallet', '100', '-95.0000'],
  ['stock import', '40', '-35.0000'],
  ['direct purchase', '4', '1.0000'],
] as const) {
  test(`${name} expense is counted once and full USD receipt is income`, () => {
    assert.equal(
      typeof math.summarizeCashEntries,
      'function',
      'cash report summary is implemented',
    );
    const result = math.summarizeCashEntries!([cash('expense', purchase), cash('income', '5')]);
    assert.equal(result.usdIncome, '5.0000');
    assert.equal(result.usdExpenses, `${purchase}.0000`);
    assert.equal(result.netCashProfitUsd, want);
  });
}

test('native receipts and noneligible or legacy entries do not inflate USD cash profit', () => {
  assert.equal(typeof math.summarizeCashEntries, 'function', 'cash report summary is implemented');
  const result = math.summarizeCashEntries!([
    cash('income', '5000', { currency: 'EGP', profitEligible: false }),
    cash('income', '200', { profitEligible: false }),
    cash('income', '50', { accountingVersion: 1, profitEligible: false }),
    cash('income', '100', { currency: 'CNY' }),
    cash('income', '5'),
    cash('expense', '5'),
  ]);
  assert.equal(result.netCashProfitUsd, '0.0000');
  assert.equal(result.usdIncome, '5.0000');
  assert.equal(result.usdExpenses, '5.0000');
  assert.equal(math.summarizeCashEntries!([]).netCashProfitUsd, '0.0000');
});

test('report routes reject invalid/reversed periods and require both local today bounds', async () => {
  const app = Fastify();
  const seen: unknown[][] = [];
  app.decorate('ctx', {
    reports: {
      full: (...args: unknown[]) => {
        seen.push(args);
        return {};
      },
    },
  });
  await registerReportRoutes(app);
  try {
    for (const query of [
      'from=invalid',
      'from=2026-10-27T00:00:00Z&to=2026-10-26T00:00:00Z',
      'todayFrom=2026-10-25T21:00:00Z',
      'todayFrom=invalid&todayTo=2026-10-26T20:59:59Z',
    ]) {
      assert.equal((await app.inject(`/reports/full?${query}`)).statusCode, 400);
    }
    const response = await app.inject(
      '/reports/full?from=2026-10-01T00:00:00Z&to=2026-10-31T23:59:59Z&todayFrom=2026-10-25T21:00:00Z&todayTo=2026-10-26T20:59:59.999Z',
    );
    assert.equal(response.statusCode, 200);
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0]?.slice(2), [
      new Date('2026-10-25T21:00:00Z'),
      new Date('2026-10-26T20:59:59.999Z'),
    ]);
  } finally {
    await app.close();
  }
});

test('contact totals aggregate all orders and keep native debt balances separate', async () => {
  const db = {
    one: async (sql: string) =>
      sql.includes('FROM contacts')
        ? { id: 'contact', type: 'Both', name: 'Customer', phone: null, notes: null }
        : { count: 2, total: '8.0000' },
    query: async (sql: string) => {
      if (sql.includes('TOP 30'))
        return [
          {
            id: 'last',
            number: 31,
            date: new Date(),
            totalSellPrice: '1',
            paidAmount: '1',
            status: 'Completed',
            currency: 'USD',
          },
        ];
      if (sql.includes('FROM orders'))
        return [
          { currency: 'USD', total: '40.0000' },
          { currency: 'EGP', total: '5000.0000' },
        ];
      if (sql.includes('FROM debts'))
        return [
          { direction: 'Lent', principal: '100', paid: '40', status: 'Open', currency: 'USD' },
          {
            direction: 'Borrowed',
            principal: '5000',
            paid: '1000',
            status: 'Open',
            currency: 'EGP',
          },
          { direction: 'Lent', principal: '900', paid: '0', status: 'Cancelled', currency: 'CNY' },
        ];
      throw new Error('Unexpected query');
    },
  } as unknown as Database;
  const result = (await new ContactsService(db).detail('contact')) as unknown as Record<
    string,
    unknown
  >;
  assert.deepEqual(result.soldTotalsByCurrency, {
    USD: '40.0000',
    CNY: '0.0000',
    EGP: '5000.0000',
  });
  assert.deepEqual(result.outstandingByCurrency, {
    USD: '60.0000',
    CNY: '0.0000',
    EGP: '-4000.0000',
  });
  assert.equal(result.boughtTotalUsd, '8.0000');
});

test('backup can read optional investment history before its migration is installed', async () => {
  const db = {
    query: async (statement: string) => {
      if (statement.startsWith('SELECT * FROM investment')) throw new Error('Invalid object name');
      return [];
    },
  } as unknown as Database;
  const backup = new BackupService(db, {} as never, {} as never);
  const reader = backup as unknown as {
    readTable: (name: string, table: string) => Promise<unknown[]>;
  };
  assert.deepEqual(await reader.readTable('investment', 'investments'), []);
});

test('backup removes plaintext card caches while retaining replay identities', async () => {
  const db = {
    query: async () => [
      {
        id: 'operation',
        resultJson: JSON.stringify({
          id: 'order',
          number: 10,
          codes: ['SECRET'],
          lines: [
            { productId: 'product', externalCodes: ['SECRET'], nested: { plainCode: 'SECRET' } },
          ],
        }),
      },
    ],
  } as unknown as Database;
  const backup = new BackupService(db, {} as never, {} as never);
  const rows = await (
    backup as unknown as {
      readTable: (name: string, table: string) => Promise<Record<string, unknown>[]>;
    }
  ).readTable('financialOperation', 'financial_operations');
  assert.equal(String(rows[0]?.resultJson).includes('SECRET'), false);
  assert.deepEqual(JSON.parse(String(rows[0]?.resultJson)), {
    id: 'order',
    number: 10,
    lines: [{ productId: 'product', nested: {} }],
  });
});

test('full report separates cutover legacy profit, receipt-date cash profit and native cashflow', async () => {
  const entries = [
    cash('expense', '100', { date: new Date('2026-10-25T10:00:00Z') }),
    cash('income', '5'),
    cash('income', '50', { accountingVersion: 1, profitEligible: false }),
    cash('income', '5000', { currency: 'EGP', profitEligible: false }),
  ].map((row) => ({ ...row, categoryId: 'category', categoryName: 'Trading' }));
  const db = {
    one: async (sql: string) => {
      if (sql.includes('bookkeeping_state')) return { cutoverAt: new Date('2026-10-20T00:00:00Z') };
      if (sql.includes('AS margin')) return { margin: '1.0000' };
      throw new Error('Unexpected scalar query');
    },
    query: async (sql: string, params: Record<string, Date> = {}) => {
      if (sql.includes('FROM transactions'))
        return entries.filter((row) => row.date >= params.from! && row.date <= params.to!);
      if (sql.includes('FROM orders'))
        return params.from! <= new Date('2026-10-10T00:00:00Z') &&
          params.to! >= new Date('2026-10-10T00:00:00Z')
          ? [
              {
                id: 'legacy',
                date: new Date('2026-10-10T00:00:00Z'),
                totalSellPrice: '20',
                refundedAmount: '0',
              },
            ]
          : [];
      if (sql.includes('FROM order_lines')) return [];
      if (sql.includes('FROM order_payments'))
        return [{ date: new Date('2026-10-10T00:00:00Z'), amount: '20' }];
      if (sql.includes('added_at AS addedAt'))
        return [{ addedAt: new Date('2026-10-01T00:00:00Z'), costPrice: '4' }];
      if (sql.includes('FROM pins')) return [{ costPrice: '4' }];
      if (sql.includes('FROM debts')) return [];
      if (sql.includes('FROM wallets'))
        return [{ asset: 'HUAWEI', balance: '4800', usdPerUnit: '0.02', version: 2 }];
      throw new Error('Unexpected list query');
    },
  } as unknown as Database;
  const report = await new reporting.ReportsService(db).full(
    new Date('2026-10-01T00:00:00Z'),
    new Date('2026-10-31T23:59:59.999Z'),
    new Date('2026-10-25T21:00:00Z'),
    new Date('2026-10-26T20:59:59.999Z'),
  );
  assert.equal(report.current.netCashProfitUsd, '-95.0000');
  assert.equal(report.today?.netCashProfitUsd, '5.0000');
  assert.equal(report.legacy?.current.netProfit, '20.0000');
  assert.equal(
    (report.legacy as unknown as { cashflow: { balance: string }[] }).cashflow.at(-1)?.balance,
    '16.0000',
  );
  assert.equal(report.previousAvailable, false);
  assert.equal(report.cashflow.byCurrency.USD?.at(-1)?.balance, '-45.0000');
  assert.equal(report.cashflow.byCurrency.EGP?.at(-1)?.balance, '5000.0000');
  assert.equal(report.wallets[0]?.valuationUsd, '96.0000');
  assert.equal(report.inventory.value, '4.0000');
  const invoiceOnlyDay = await new reporting.ReportsService(db).dashboard(
    new Date('2026-10-21'),
    new Date('2026-10-22'),
  );
  assert.equal(invoiceOnlyDay.current.netCashProfitUsd, '0.0000');
});

test('full report combines website stock and bot available pins into inventory count and value', async () => {
  const db = {
    one: async (sql: string) => {
      if (sql.includes('bookkeeping_state')) return { cutoverAt: new Date('2026-10-20T00:00:00Z') };
      if (sql.includes('AS margin')) return { margin: '0.0000' };
      throw new Error(`Unexpected one: ${sql}`);
    },
    query: async (sql: string) => {
      if (sql.includes('FROM transactions')) return [];
      if (sql.includes('FROM orders')) return [];
      if (sql.includes('FROM order_lines')) return [];
      if (sql.includes('FROM order_payments')) return [];
      if (sql.includes('FROM pins')) return [{ costPrice: '4.0000' }];
      if (sql.includes('FROM debts')) return [];
      if (sql.includes('FROM wallets')) return [];
      throw new Error(`Unexpected query: ${sql}`);
    },
  } as unknown as Database;
  const botDb = {
    one: async (sql: string) => {
      if (sql.includes('gearup_pins')) return { count: 5, valueUsd: '50.0000' };
      throw new Error(`Unexpected bot one: ${sql}`);
    },
    close: async () => {},
  } as unknown as Database;
  const reports = new reporting.ReportsService(db, async () => botDb);
  const report = await reports.full(
    new Date('2026-10-25T00:00:00Z'),
    new Date('2026-10-26T00:00:00Z'),
  );
  assert.equal(report.inventory.count, 6);
  assert.equal(report.inventory.value, '54.0000');
});

// Read the actual AES-256 ZIP output without adding a ZIP dependency to the app.
function encryptedZipEntries(zip: Buffer, password: string): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let cursor = zip.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  while (zip.readUInt32LE(cursor) === 0x02014b50) {
    const size = zip.readUInt32LE(cursor + 20);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const local = zip.readUInt32LE(cursor + 42);
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString();
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const bytes = zip.subarray(start, start + size);
    const keys = pbkdf2Sync(password, bytes.subarray(0, 16), 1000, 66, 'sha1');
    assert.deepEqual(bytes.subarray(16, 18), keys.subarray(64, 66));
    const encrypted = bytes.subarray(18, -10);
    assert.deepEqual(
      bytes.subarray(-10),
      createHmac('sha1', keys.subarray(32, 64)).update(encrypted).digest().subarray(0, 10),
    );
    const blocks = Buffer.alloc(Math.ceil(encrypted.length / 16) * 16);
    for (let offset = 0; offset < blocks.length; offset += 16)
      blocks.writeUInt32LE(offset / 16 + 1, offset);
    const cipher = createCipheriv('aes-256-ecb', keys.subarray(0, 32), null).setAutoPadding(false);
    const stream = Buffer.concat([cipher.update(blocks), cipher.final()]);
    const compressed = Buffer.from(encrypted.map((byte, index) => byte ^ stream[index]!));
    files.set(name, inflateRawSync(compressed));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

test('encrypted backup exports schema 3 wallet tables, image data and safe operation identities', async () => {
  const db = {
    one: async () => ({ passwordHash: 'test-hash' }),
    exec: async () => 1,
    query: async (sql: string) => {
      if (sql.endsWith('game_images'))
        return [{ gameId: 'game', dataBase64: 'TEST_IMAGE_BASE64', mimeType: 'image/png' }];
      if (sql.endsWith('financial_operations'))
        return [{ id: 'op', resultJson: '{"id":"order","codes":["SECRET_CARD"]}' }];
      if (sql.endsWith('order_adjustments'))
        return [
          {
            id: 'sample-edit',
            beforeJson: '{"totalSellPrice":"100"}',
            afterJson: '{"totalSellPrice":"80"}',
          },
        ];
      if (sql.endsWith('order_payment_refunds'))
        return [{ id: 'sample-refund', paymentId: 'payment', amount: '20.0000' }];
      if (sql.endsWith('order_lines')) return [{ id: 'line', sellTotalUsdSnapshot: '125.0000' }];
      return [];
    },
  } as unknown as Database;
  const backup = new BackupService(db, { verify: async () => true } as never, {} as never);
  const result = await backup.createZip({
    password: '123456',
    zipPassword: 'test-zip-password',
    includeAttachments: false,
    userId: 'test-owner',
    ipAddress: null,
  });
  try {
    const entries = encryptedZipEntries(readFileSync(result.filePath), 'test-zip-password');
    const manifest = JSON.parse(entries.get('manifest.json')!.toString());
    assert.equal(manifest.schemaVersion, 3);
    for (const name of [
      'bookkeepingState',
      'wallet',
      'exchangeSetting',
      'financialOperation',
      'walletEntry',
      'egpAllocation',
      'gameImage',
      'botIntegrationState',
      'botEvent',
      'botProductLink',
      'botInventoryBatch',
      'botStockOperation',
      'botOrderPin',
      'orderAdjustment',
      'orderPaymentRefund',
    ]) {
      assert.equal(entries.has(`${name}.csv`), true, `${name} is included`);
      assert.equal(typeof manifest.rowCounts[name], 'number');
    }
    assert.equal(manifest.rowCounts.gameImage, 1);
    assert.equal(manifest.rowCounts.orderAdjustment, 1);
    assert.equal(manifest.rowCounts.orderPaymentRefund, 1);
    assert.ok(entries.get('orderAdjustment.csv')!.toString().includes('sample-edit'));
    assert.ok(entries.get('orderPaymentRefund.csv')!.toString().includes('20.0000'));
    assert.ok(entries.get('orderLine.csv')!.toString().includes('125.0000'));
    assert.equal(manifest.externalBotDatabaseBackupRequired, true);
    assert.equal(entries.get('gameImage.csv')!.toString().includes('TEST_IMAGE_BASE64'), true);
    assert.equal(entries.get('financialOperation.csv')!.toString().includes('SECRET_CARD'), false);
    assert.equal(entries.get('financialOperation.csv')!.toString().includes('order'), true);
  } finally {
    backup.removeTemp(result.filePath);
  }
});

test('capitalDailyLedger includes manual incomes, stock additions with 0 net change, and debt movements with 0 net change', async () => {
  const db = {
    one: async () => ({ egpPerUsd: '50' }),
    query: async (sql: string) => {
      if (sql.includes('FROM dbo.orders o')) {
        return [];
      }
      if (sql.includes('FROM dbo.bot_events e')) {
        return [];
      }
      if (
        sql.includes("t.type = N'expense'") &&
        sql.includes("t.source_kind IN (N'BillPayment', N'BillOccurrence')")
      ) {
        return [
          {
            id: 'exp-1',
            date: new Date('2026-11-05T12:00:00Z'),
            currency: 'USD',
            amount: '25.0000',
            categoryNameEn: 'Office',
            categoryNameAr: 'مكتب',
            note: 'Coffee',
          },
        ];
      }
      if (sql.includes("t.type = N'income'") && sql.includes("t.source_kind = N'Manual'")) {
        return [
          {
            id: 'inc-1',
            date: new Date('2026-11-05T14:00:00Z'),
            currency: 'USD',
            amount: '100.0000',
            categoryNameEn: 'Consulting',
            categoryNameAr: 'استشارات',
            note: 'Project fee',
          },
        ];
      }
      if (sql.includes("t.source_kind = N'StockPurchase'")) {
        assert.match(sql, /rev\.reversal_of\s*=\s*t\.id/);
        return [
          {
            id: 'sp-1',
            date: new Date('2026-11-05T10:00:00Z'),
            currency: 'USD',
            amount: '50.0000',
            note: null,
            productName: 'GearUp 100 Diamonds',
            pinCount: 5,
          },
        ];
      }
      if (sql.includes("t.source_kind IN (N'ManualDebtPrincipal', N'ManualDebtPayment')")) {
        return [
          {
            id: 'debt-1',
            date: new Date('2026-11-05T11:00:00Z'),
            currency: 'USD',
            amount: '100.0000',
            type: 'expense',
            sourceKind: 'ManualDebtPrincipal',
            contactName: 'Ahmed',
            note: 'Lent cash',
            direction: 'Lent',
            debtPersonName: 'Ahmed',
          },
        ];
      }
      if (sql.includes('dbo.exchange_settings')) {
        return [{ egpPerUsd: '50' }];
      }
      return [];
    },
  } as unknown as Database;

  const service = new reporting.ReportsService(db, undefined, undefined);
  const ledger = await service.capitalDailyLedger(
    new Date('2026-11-05T00:00:00Z'),
    new Date('2026-11-05T23:59:59.999Z'),
  );

  assert.equal(ledger.positiveProfitUsd, '100.0000');
  assert.equal(ledger.negativeExpenseUsd, '25.0000');
  assert.equal(ledger.netChangeUsd, '75.0000');

  const incomeEntry = ledger.entries.find((e) => e.stream === 'income');
  assert.ok(incomeEntry, 'income stream present');
  assert.equal(incomeEntry.amountUsd, '100.0000');
  assert.equal(incomeEntry.count, 1);
  assert.equal(incomeEntry.isPositive, true);

  const stockEntry = ledger.entries.find((e) => e.stream === 'stock_purchase');
  assert.ok(stockEntry, 'stock_purchase stream present');
  assert.equal(stockEntry.amountUsd, '0.0000');
  assert.equal(stockEntry.count, 1);
  assert.equal(stockEntry.items?.[0].title, 'GearUp 100 Diamonds (5 codes)');

  const debtEntry = ledger.entries.find((e) => e.stream === 'debt_movement');
  assert.ok(debtEntry, 'debt_movement stream present');
  assert.equal(debtEntry.amountUsd, '0.0000');
  assert.equal(debtEntry.count, 1);
  assert.equal(debtEntry.items?.[0].title, 'Lent to Ahmed');
});

test('capitalSummary retains bot realized sales so gearup profit does not drop capital by purchase amount', async () => {
  const db = {
    one: async (sql: string) => {
      if (sql.includes('dbo.exchange_settings')) {
        return { egpPerUsd: '50' };
      }
      if (sql.includes('dbo.investments')) {
        return { principal: '0', balance: '0' };
      }
      if (sql.includes('dbo.bot_inventory_batches')) {
        return { expenseUsd: '10.0000' };
      }
      if (sql.includes('dbo.transactions')) {
        if (sql.includes("currency = N'EGP'") || sql.includes('is_personal = 1')) {
          return { balance: '0.0000' };
        }
        return { balance: '500.0000' };
      }
      if (sql.includes('dbo.bot_integration_state')) {
        return {
          openingUsd: '500.0000',
          openingEgp: '0.0000',
          openingEgpRate: null,
          openingStockCostUsd: '0.0000',
        };
      }
      return null;
    },
    query: async (sql: string) => {
      if (sql.includes('FROM pins')) {
        return [];
      }
      if (sql.includes('FROM wallets')) {
        return [{ asset: 'USD', balance: '500.0000', usd_per_unit: '1.000000000000', version: 1 }];
      }
      if (sql.includes('FROM debts')) {
        return [];
      }
      if (sql.includes('FROM dbo.bot_events')) {
        return [{ eventKind: 'GearUpPurchased', currency: 'USD', total: '50.0000' }];
      }
      return [];
    },
  } as unknown as Database;

  const service = new reporting.ReportsService(db, undefined, undefined);
  const summary = await service.capitalSummary();

  assert.equal(summary.stock.valueUsd, '0.0000');
  assert.equal(summary.usdCash.balanceUsd, '500.0000');
  assert.equal(summary.bot.unspentDepositsUsd, '450.0000');
  assert.equal(summary.bot.purchasesTotalUsd, '50.0000');
  assert.equal(summary.bot.gearupCodesProfitUsd, '40.0000');
  // Under BUG-01: bot unspent deposits and purchases are virtual analytics tracking only
  // and are NOT summed into Total Capital. Total capital = Wallets (500) + Stock (0) = 500 USD.
  assert.equal(summary.totalCapitalUsd, '500.0000');
});

test('Option B: capitalSummary includes personal USD and EGP cash in total capital via physical wallets', async () => {
  const db = {
    one: async (sql: string) => {
      if (sql.includes('dbo.exchange_settings')) return { egpPerUsd: '50' };
      if (sql.includes('dbo.investments')) return { principal: '0', balance: '0' };
      if (sql.includes('dbo.bot_inventory_batches')) return { expenseUsd: '0.0000' };
      if (sql.includes('dbo.transactions')) {
        if (sql.includes('is_personal = 1')) {
          if (sql.includes("currency = N'EGP'")) return { balance: '500.0000' }; // 500 EGP / 50 = +10 USD
          return { balance: '490.0000' }; // +490 USD personal
        }
        return { balance: '0.0000' }; // 0 work cash
      }
      if (sql.includes('dbo.bot_integration_state')) {
        return {
          openingUsd: '0.0000',
          openingEgp: '0.0000',
          openingEgpRate: null,
          openingStockCostUsd: '0.0000',
        };
      }
      return null;
    },
    query: async (sql: string) => {
      if (sql.includes('FROM wallets')) {
        return [
          { asset: 'USD', balance: '490.0000', usd_per_unit: '1.000000000000', version: 1 },
          { asset: 'EGP', balance: '500.0000', usd_per_unit: null, version: 1 },
        ];
      }
      return [];
    },
  } as unknown as Database;

  const service = new reporting.ReportsService(db, undefined, undefined);
  const summary = await service.capitalSummary();

  assert.equal(summary.usdCash.balanceUsd, '490.0000');
  assert.equal(summary.personalUsdCash?.balanceUsd, '490.0000');
  assert.equal(summary.personalUsdCash?.balanceEgp, '500.0000');
  assert.equal(summary.personalUsdCash?.valueUsd, '500.0000'); // 490 + 500/50 = 500 USD
  // Grand total includes 490 USD wallet + 10 USD (500 EGP wallet / 50) = 500 USD
  assert.equal(summary.totalCapitalUsd, '500.0000');
});

test('capitalSummary includes outstanding partial-order receivables with manual debts exactly once', async () => {
  let debtQuery = '';
  const db = {
    one: async (sql: string) => {
      if (sql.includes('dbo.exchange_settings')) return { egpPerUsd: '50' };
      if (sql.includes('dbo.investments')) return { principal: '0', balance: '0' };
      if (sql.includes('dbo.bot_inventory_batches')) return { expenseUsd: '0.0000' };
      if (sql.includes('dbo.transactions')) return { balance: '0.0000' };
      if (sql.includes('dbo.bot_integration_state')) {
        return {
          openingUsd: '0.0000',
          openingEgp: '0.0000',
          openingEgpRate: null,
          openingStockCostUsd: '0.0000',
        };
      }
      return null;
    },
    query: async (sql: string) => {
      if (sql.includes('FROM debt_payments')) return [];
      if (sql.includes('FROM debts')) {
        debtQuery = sql;
        return [
          {
            id: 'manual-debt',
            direction: 'Lent',
            personName: 'Old customer',
            principal: '25.0000',
            status: 'Open',
            dueDate: null,
            orderId: null,
            currency: 'USD',
            date: new Date('2026-11-01T00:00:00Z'),
          },
          {
            id: 'partial-order-debt',
            direction: 'Lent',
            personName: 'Order customer',
            principal: '2.0000',
            status: 'Open',
            dueDate: null,
            orderId: 'order-7',
            currency: 'USD',
            date: new Date('2026-11-24T00:00:00Z'),
          },
        ];
      }
      if (sql.includes('FROM wallets')) {
        return [{ asset: 'USD', balance: '0.0000', usd_per_unit: '1.000000000000', version: 1 }];
      }
      return [];
    },
  } as unknown as Database;

  const service = new reporting.ReportsService(db, undefined, undefined);
  const summary = await service.capitalSummary();

  assert.doesNotMatch(debtQuery, /order_id IS NULL/);
  assert.equal(summary.debts.lentUsd, '27.0000');
  assert.equal(summary.debts.netUsd, '27.0000');
  assert.equal(summary.totalCapitalUsd, '27.0000');
});
