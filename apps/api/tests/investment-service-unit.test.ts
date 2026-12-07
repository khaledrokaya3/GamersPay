import assert from 'node:assert/strict';
import test from 'node:test';
import type { Database, Sql, SqlValue } from '../src/db/database';
import { InvestmentsService } from '../src/modules/investments/investments.service';
import { investmentScheduleSchema } from '../src/shared/investments';
import { DomainError } from '../src/shared-kernel/domain-error';
import { ErrorCode } from '../src/shared/errors';
import { createInvestmentInput } from '../../web/src/features/investments/investment-form';
const actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };

for (const scenario of [
  {
    name: 'accepts the exact ten-year cutoff including milliseconds',
    now: '2026-10-29T15:22:33.456Z',
    start: '2016-10-29T15:22:33.456Z',
    valid: true,
  },
  {
    name: 'rejects one millisecond before the ten-year cutoff',
    now: '2026-10-29T15:22:33.456Z',
    start: '2016-10-29T15:22:33.455Z',
    valid: false,
  },
  {
    name: 'rolls a February 29 cutoff forward to March 1 in the nonleap target year',
    now: '2028-02-29T00:22:33.456Z',
    start: '2018-03-01T00:22:33.456Z',
    valid: true,
  },
  {
    name: 'rejects one millisecond before the March 1 leap-day cutoff',
    now: '2028-02-29T00:22:33.456Z',
    start: '2018-03-01T00:22:33.455Z',
    valid: false,
  },
  {
    name: 'accepts the exact current timestamp',
    now: '2026-10-29T15:22:33.456Z',
    start: '2026-10-29T15:22:33.456Z',
    valid: true,
  },
  {
    name: 'rejects one millisecond in the future',
    now: '2026-10-29T15:22:33.456Z',
    start: '2026-10-29T15:22:33.457Z',
    valid: false,
  },
]) {
  test(`investment UTC start validation ${scenario.name} in API and browser`, async () => {
    let transactions = 0;
    const tx: Sql = {
      one: async (statement) =>
        statement.includes('sp_getapplock') ? ({ result: 0 } as never) : null,
      query: async () => [],
      exec: async () => {
        assert.fail('date validation must not fund an investment without bookkeeping setup');
      },
    };
    const db = {
      transaction: async <T>(run: (sql: Sql) => Promise<T>) => {
        transactions++;
        return run(tx);
      },
    } as unknown as Database;
    const input = {
      operationId: 'start-boundary',
      name: 'Start boundary',
      kind: 'direct_stocks' as const,
      currency: 'EGP' as const,
      amount: '100',
      startAt: scenario.start,
    };
    const service = new InvestmentsService(db, () => new Date(scenario.now));
    await assert.rejects(
      service.create(input, actor),
      (error: unknown) =>
        error instanceof DomainError &&
        error.errorCode ===
          (scenario.valid ? ErrorCode.BOOKKEEPING_SETUP_REQUIRED : ErrorCode.VALIDATION_ERROR),
    );
    assert.equal(transactions, scenario.valid ? 1 : 0);
    const browserInput = () =>
      createInvestmentInput(
        {
          ...input,
          quantity: '',
          schedule: investmentScheduleSchema.parse({ frequency: 'daily', percentage: '1' }),
        },
        input.operationId,
        new Date(scenario.now),
      );
    if (scenario.valid) assert.equal(browserInput().startAt, scenario.start);
    else assert.throws(browserInput, RangeError);
  });
}

test('an already overflowing historical investment is rejected before funding any cash', async () => {
  let writes = 0;
  const tx = {
    one: async (statement: string) =>
      statement.includes('sp_getapplock')
        ? { result: 0 }
        : statement.includes('bookkeeping_state')
          ? { initializedAt: new Date() }
          : null,
    exec: async () => {
      writes++;
      return 1;
    },
  };
  const service = new InvestmentsService(
    {
      transaction: async (run: (sql: unknown) => Promise<unknown>) => run(tx),
    } as unknown as Database,
    () => new Date('2026-11-01T19:00:00Z'),
  );
  await assert.rejects(
    service.create(
      {
        operationId: 'overflow',
        name: 'Overflow',
        kind: 'clouds',
        currency: 'EGP',
        amount: '100',
        startAt: '2026-09-01T00:00:00Z',
        schedule: investmentScheduleSchema.parse({ frequency: 'daily', percentage: '100' }),
      },
      actor,
    ),
    /supported range|return schedule/i,
  );
  assert.equal(writes, 0);
});

test('a schedule edit straddling payment time retains the due occurrence instead of skipping it', async () => {
  const due = new Date('2026-11-01T18:00:00Z'),
    before = new Date(due.getTime() - 1000),
    after = new Date(due.getTime() + 1000);
  const schedule = investmentScheduleSchema.parse({ frequency: 'daily', percentage: '1' });
  const row = {
    id: '00000000-0000-4000-8000-000000000003',
    name: 'Savings',
    kind: 'clouds',
    typeMode: null,
    karat: null,
    weightGrams: null,
    makingCharge: '0.0000',
    fundKind: null,
    unitPrice: null,
    unitsCount: null,
    managementFeePercentage: null,
    rateMode: 'fixed',
    costBasisEgp: '100.0000',
    earningCap: null,
    lifetimeEarned: '0.0000',
    extraParamsJson: null,
    currency: 'EGP',
    status: 'Active',
    principal: '100.0000',
    balance: '100.0000',
    pendingProfit: '0.0000',
    creditedProfit: '0.0000',
    realizedProfit: '0.0000',
    quantity: null,
    startAt: new Date('2026-10-31'),
    nextDueAt: due,
    version: 1,
    scheduleJson: JSON.stringify(schedule),
    processingError: null,
  };
  const tx: Sql = {
    one: async (statement) =>
      statement.includes('sp_getapplock')
        ? ({ result: 0 } as never)
        : statement.includes('financial_operations')
          ? null
          : ({ ...row } as never),
    query: async () => [],
    exec: async (statement, params: Record<string, SqlValue> = {}) => {
      if (statement.includes('SET name=')) {
        row.nextDueAt = params.next as Date;
        row.version++;
      }
      return 1;
    },
  };
  let calls = 0;
  const db = {
    ...tx,
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as Database;
  const service = new InvestmentsService(db, () => (calls++ < 2 ? before : after));
  const result = await service.edit(
    row.id,
    { operationId: 'edit-boundary', expectedVersion: 1, schedule },
    actor,
  );
  assert.equal(result.nextDueAt, due.toISOString());
});

for (const failure of [-1, -2, -3, new Error('SQL request timed out')]) {
  test(`a temporary investment failure (${String(failure)}) retries the due accrual on the next scan`, async (t) => {
    t.mock.method(console, 'error', () => {});
    const row = {
      id: '00000000-0000-4000-8000-000000000003',
      status: 'Active',
      kind: 'clouds',
      balance: '100.0000',
      pendingProfit: '0.0000',
      creditedProfit: '0.0000',
      lifetimeEarned: '0.0000',
      earningCap: null,
      nextDueAt: new Date('2026-11-01T18:00:00Z'),
      version: 1,
      scheduleJson: JSON.stringify({ frequency: 'daily', percentage: '1' }),
      processingError: null as string | null,
    };
    let scans = 0;
    const events: string[] = [];
    const tx: Sql = {
      one: async (statement) => {
        if (!statement.includes('sp_getapplock')) return { ...row } as never;
        if (scans === 1 && failure instanceof Error) throw failure;
        return { result: scans === 1 ? failure : 0 } as never;
      },
      query: async () => [],
      exec: async (statement, params = {}) => {
        if (statement.includes('INSERT INTO dbo.investment_events')) {
          events.push(String(params.operationId0));
        }
        if (statement.includes('SET balance=')) {
          row.balance = String(params.balance);
          row.nextDueAt = params.next as Date;
          row.processingError = params.error as string | null;
        }
        return 1;
      },
    };
    const db = {
      query: async () => {
        scans++;
        return row.processingError || row.nextDueAt > new Date('2026-11-01T18:00:01Z')
          ? []
          : [{ id: row.id }];
      },
      exec: async (_statement: string, params: Record<string, SqlValue>) => {
        row.processingError = params.error as string;
        return 1;
      },
      transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
    } as unknown as Database;
    const service = new InvestmentsService(db, () => new Date('2026-11-01T18:00:01Z'));

    assert.deepEqual(await service.processDue(), { processed: 0 });
    assert.equal(row.processingError, null, 'lock contention must not disable accrual');
    assert.deepEqual(await service.processDue(), { processed: 1 });
    assert.equal(row.balance, '101.0000');
    assert.equal(events.length, 1);
    assert.deepEqual(await service.processDue(), { processed: 0 });
    assert.equal(events.length, 1, 'recovery credits the due occurrence only once');
  });
}

test('deterministic investment overflow still pauses the failing occurrence for schedule repair', async () => {
  const due = new Date('2026-11-01T18:00:00Z');
  let processingError: string | null = null;
  let accrualEvents = 0;
  const tx: Sql = {
    one: async (statement) =>
      statement.includes('sp_getapplock')
        ? ({ result: 0 } as never)
        : ({
            id: 'overflow-account',
            kind: 'clouds',
            status: 'Active',
            balance: '99999999999999.0000',
            pendingProfit: '0.0000',
            creditedProfit: '0.0000',
            lifetimeEarned: '0.0000',
            earningCap: null,
            nextDueAt: due,
            version: 1,
            processingError,
            scheduleJson: JSON.stringify({ frequency: 'daily', percentage: '100' }),
          } as never),
    query: async () => [],
    exec: async (statement, params = {}) => {
      if (statement.includes('INSERT INTO dbo.investment_events')) accrualEvents++;
      if (statement.includes('SET balance=')) {
        processingError = params.error as string;
        assert.equal(params.next, due);
        assert.equal(params.balance, '99999999999999.0000');
      }
      return 1;
    },
  };
  const db = {
    ...tx,
    query: async () => (processingError ? [] : [{ id: 'overflow-account' }]),
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as unknown as Database;
  const service = new InvestmentsService(db, () => new Date('2026-11-01T18:00:01Z'));

  assert.deepEqual(await service.processDue(), { processed: 1 });
  assert.match(processingError ?? '', /supported range/i);
  assert.equal(accrualEvents, 0);
  assert.deepEqual(await service.processDue(), { processed: 0 });
});

test('price GUID matching: driver uppercase GUID matches lowercase expectedPriceId', async () => {
  const priceUpper = '12345678-ABCD-4000-8000-000000000001';
  const expectedLower = priceUpper.toLowerCase();

  const row = {
    id: '00000000-0000-4000-8000-000000000005',
    name: 'Gold',
    currency: 'EGP',
    kind: 'gold_funds',
    typeMode: 'digital',
    karat: 24,
    weightGrams: '10.00000000',
    costBasisEgp: '30000.0000',
    balance: '30000.0000',
    pendingProfit: '0.0000',
    creditedProfit: '0.0000',
    realizedProfit: '0.0000',
    version: 1,
    status: 'Active',
    startAt: new Date(),
    nextDueAt: null,
    scheduleJson: null,
  };

  const tx: Sql = {
    one: async (stmt) => {
      if (stmt.includes('sp_getapplock')) return { result: 0 } as never;
      if (stmt.includes('dbo.investments')) return { ...row } as never;
      if (stmt.includes('dbo.investment_gold_prices')) {
        return {
          id: priceUpper,
          karat: 24,
          pricePerGram: '3500.0000',
          effectiveAt: new Date(),
          createdAt: new Date(),
        } as never;
      }
      if (stmt.includes('dbo.wallets')) return { balance: '50000.0000' } as never;
      if (stmt.includes('categories'))
        return { id: '00000000-0000-4000-8000-000000000010' } as never;
      return null;
    },
    query: async () =>
      [{ receiptId: '00000000-0000-4000-8000-000000000001', amount: '30000.0000' }] as never,
    exec: async (stmt, params = {}) => {
      if (stmt.includes('UPDATE dbo.investments')) {
        row.status = String(params.status);
      }
      return 1;
    },
  };

  const db = {
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as unknown as Database;

  const service = new InvestmentsService(db, () => new Date());

  // Pass lowercase expectedPriceId while driver returns uppercase GUID: must succeed!
  const res = await service.sell(
    row.id,
    {
      kind: 'gold_digital',
      isFull: true,
      expectedPriceId: expectedLower,
      expectedVersion: 1,
      operationId: 'sell-case-check',
    },
    actor,
  );
  assert.equal(res.status, 'Closed');

  row.status = 'Active';
  // Passing wrong price GUID throws PRICE_CHANGED
  await assert.rejects(
    service.sell(
      row.id,
      {
        kind: 'gold_digital',
        isFull: true,
        expectedPriceId: '00000000-0000-4000-8000-000000000099',
        expectedVersion: 1,
        operationId: 'sell-case-wrong',
      },
      actor,
    ),
    (err: unknown) => err instanceof DomainError && err.errorCode === ErrorCode.PRICE_CHANGED,
  );
});

test('version mismatch throws CONFLICT while price mismatch throws PRICE_CHANGED', async () => {
  const row = {
    id: '00000000-0000-4000-8000-000000000006',
    kind: 'direct_stocks',
    typeMode: null,
    karat: null,
    weightGrams: null,
    costBasisEgp: '100.0000',
    balance: '100.0000',
    pendingProfit: '0.0000',
    creditedProfit: '0.0000',
    realizedProfit: '0.0000',
    version: 2, // version in DB is 2
    status: 'Active',
    nextDueAt: null,
    scheduleJson: null,
  };

  const tx: Sql = {
    one: async (stmt) => {
      if (stmt.includes('sp_getapplock')) return { result: 0 } as never;
      if (stmt.includes('dbo.investments')) return { ...row } as never;
      return null;
    },
    query: async () => [],
    exec: async (stmt, params = {}) => {
      if (stmt.includes('UPDATE dbo.investments')) {
        row.status = String(params.status);
      }
      return 1;
    },
  };

  const db = {
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as unknown as Database;

  const service = new InvestmentsService(db, () => new Date());

  // Pass expectedVersion: 1 (version mismatch) -> must throw CONFLICT
  await assert.rejects(
    service.sell(
      row.id,
      {
        kind: 'direct_stocks',
        isFull: true,
        saleAmount: '120.0000',
        expectedVersion: 1,
        operationId: 'version-mismatch',
      },
      actor,
    ),
    (err: unknown) => err instanceof DomainError && err.errorCode === ErrorCode.CONFLICT,
  );
});

test('Clouds cap reaches earningCap, releases pending held returns, then transitions to Completed', async () => {
  const due = new Date('2026-11-01T18:00:00Z');
  const schedule = investmentScheduleSchema.parse({
    frequency: 'daily',
    percentage: '10',
    weekdays: [0, 1, 2, 3, 4, 5, 6],
  });

  const row = {
    id: '00000000-0000-4000-8000-000000000007',
    kind: 'clouds',
    status: 'Active',
    balance: '100.0000',
    pendingProfit: '5.0000', // has held returns
    creditedProfit: '0.0000',
    lifetimeEarned: '9.0000',
    earningCap: '10.0000', // cap is 10.0000, 1.0000 left
    nextDueAt: due,
    version: 1,
    scheduleJson: JSON.stringify(schedule),
    processingError: null,
  };

  const events: string[] = [];
  const tx: Sql = {
    one: async (stmt) => {
      if (stmt.includes('sp_getapplock')) return { result: 0 } as never;
      if (stmt.includes('dbo.investments')) return { ...row } as never;
      return null;
    },
    query: async () => [],
    exec: async (stmt, params = {}) => {
      if (stmt.includes('INSERT INTO dbo.investment_events')) {
        for (const [k, v] of Object.entries(params)) {
          if (k.startsWith('kind')) events.push(String(v));
        }
      }
      if (stmt.includes('UPDATE dbo.investments')) {
        row.status = String(params.status);
        row.lifetimeEarned = String(params.lifetime);
        row.balance = String(params.balance);
        row.pendingProfit = String(params.pending);
        row.nextDueAt = params.next as Date;
      }
      return 1;
    },
  };

  const db = {
    query: async () => [{ id: row.id }],
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as unknown as Database;

  const service = new InvestmentsService(db, () => new Date('2026-11-01T18:00:01Z'));

  await service.processDue();

  // Accrual ran: earned was clipped to 1.0000 (reaching 10.0000 cap).
  // Released: since Sunday is in weekdays [0..6], it released all pending (5.0000 + 1.0000 = 6.0000)
  assert.equal(row.lifetimeEarned, '10.0000');
  assert.equal(row.pendingProfit, '0.0000');
  assert.equal(row.status, 'Completed');
  assert.equal(row.nextDueAt, null);
  assert.ok(events.includes('CapReached'));
});

test('Clouds full withdrawal with pending_profit > 0 rejects with CONFLICT (409)', async () => {
  const row = {
    id: '00000000-0000-4000-8000-000000000008',
    kind: 'clouds',
    status: 'Active',
    balance: '100.0000',
    pendingProfit: '10.0000', // non-zero held returns!
    creditedProfit: '5.0000',
    costBasisEgp: '95.0000',
    version: 1,
    nextDueAt: null,
    scheduleJson: JSON.stringify({ frequency: 'daily', percentage: '1' }),
  };

  const tx: Sql = {
    one: async (stmt) => {
      if (stmt.includes('sp_getapplock')) return { result: 0 } as never;
      if (stmt.includes('dbo.investments')) return { ...row } as never;
      return null;
    },
    query: async () => [],
    exec: async (stmt, params = {}) => {
      if (stmt.includes('UPDATE dbo.investments')) {
        row.status = String(params.status);
      }
      return 1;
    },
  };

  const db = {
    transaction: async <T>(run: (sql: Sql) => Promise<T>) => run(tx),
  } as unknown as Database;

  const service = new InvestmentsService(db, () => new Date());

  await assert.rejects(
    service.sell(
      row.id,
      {
        kind: 'clouds',
        isFull: true,
        expectedVersion: 1,
        operationId: 'cloud-withdraw-with-held',
      },
      actor,
    ),
    (err: unknown) =>
      err instanceof DomainError &&
      err.errorCode === ErrorCode.CONFLICT &&
      /held returns/i.test(err.message),
  );
});
