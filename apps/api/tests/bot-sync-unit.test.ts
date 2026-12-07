import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Database, Sql, SqlValue } from '../src/db/database.js';
import {
  calculateBotDailyStatistics,
  type BotDailyEvent,
} from '../src/modules/bot/bot-daily-statistics.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';

const actor = { userId: '00000000-0000-0000-0000-000000000001', ipAddress: null };
const begunAt = new Date('2026-10-26T12:00:00Z');

function harness(
  options: {
    depositStatus?: string;
    adminFailure?: boolean;
    linkStatus?: string;
    rateMissing?: boolean;
    depositsTotalUsd?: string;
    depositsQueryFailure?: boolean;
  } = {},
) {
  const state = {
    active: false,
    epoch: 0,
    cursorId: 0,
    activeFrom: null as Date | null,
    stoppedAt: null as Date | null,
    lastScanAt: null as Date | null,
    lastError: null as string | null,
    openingStockCostUsd: '0.0000',
  };
  const writes: { sql: string; params: Record<string, SqlValue> }[] = [];
  const windows: {
    epoch: number;
    cursorId: number;
    endOutboxId: number | null;
    activeFrom: Date;
    stoppedAt: Date | null;
  }[] = [];
  const imported = new Set<string>();
  const events = [
    {
      id: 1,
      eventKind: 'DepositCredited',
      sourceId: '1',
      currency: 'USD',
      amount: '100.0000',
      packageId: null,
      quantity: null,
      completedAt: new Date('2026-10-26T11:00:00Z'),
    },
    {
      id: 2,
      eventKind: 'GearUpPurchased',
      sourceId: '2',
      currency: 'USD',
      amount: '10.0000',
      packageId: 7,
      quantity: 1,
      completedAt: new Date('2026-10-26T11:30:00Z'),
    },
  ];
  const local: Sql = {
    async one(statement, params = {}) {
      if (statement.includes('OBJECT_ID')) return { needsBootstrap: 0 } as never;
      if (statement.includes('bot_import_windows')) {
        if (params.mark === undefined)
          return (windows.find(
            (window) => window.endOutboxId === null || window.cursorId < window.endOutboxId,
          ) ?? null) as never;
        return (
          (windows.find(
            (window) =>
              window.cursorId <
              Math.min(Number(params.mark), window.endOutboxId ?? Number(params.mark)),
          ) as never) ?? null
        );
      }
      if (statement.includes('bot_integration_state')) return { ...state } as never;
      if (statement.includes('bot_admin_sync_state'))
        return { cursorId: 0, bootstrapped: true } as never;
      if (statement.includes('bookkeeping_state'))
        return { initializedAt: new Date('2026-10-26T10:00:00Z') } as never;
      if (statement.includes('bot_inventory_batches')) return { expenseUsd: '0.0000' } as never;
      if (statement.includes('categories')) return { id: 'category' } as never;
      if (statement.includes('bot_pending_events')) return { count: 0, errorMsg: null } as never;
      if (statement.includes('OUTER APPLY') && statement.includes('DepositCredited')) {
        if (options.depositsQueryFailure) throw new Error('Deposits total query failed');
        return { totalUsd: options.depositsTotalUsd ?? '0.0000' } as never;
      }
      if (statement.includes('exchange_settings')) return { egpPerUsd: '50.0000' } as never;
      if (statement.includes('exchange_rate_history'))
        return (options.rateMissing ? null : { egpPerUsd: '50.0000' }) as never;
      if (statement.includes('exchange_rates')) return { egpPerUsd: '50.0000' } as never;
      if (statement.includes('wallets')) return { balance: '0.0000' } as never;
      if (statement.includes('FROM dbo.bot_events'))
        return imported.has(String(params.sourceId)) ? ({ id: 'event' } as never) : null;
      throw new Error(`Unexpected local one: ${statement}`);
    },
    async query() {
      return [] as never;
    },
    async exec(statement, params = {}) {
      writes.push({ sql: statement, params });
      if (statement.includes('INSERT INTO dbo.bot_import_windows')) {
        windows.push({
          epoch: Number(params.epoch),
          cursorId: Number(params.mark),
          endOutboxId: null,
          activeFrom: params.now as Date,
          stoppedAt: null,
        });
      } else if (statement.includes('UPDATE dbo.bot_import_windows SET end_outbox_id')) {
        const window = windows.find((row) => row.epoch === Number(params.epoch))!;
        window.endOutboxId = Number(params.mark);
        window.stoppedAt = params.now as Date;
      } else if (statement.includes('UPDATE dbo.bot_import_windows SET cursor_id')) {
        windows.find((row) => row.epoch === Number(params.epoch))!.cursorId = Number(params.cursor);
      } else if (statement.includes('INSERT INTO dbo.bot_events'))
        imported.add(String(params.sourceId));
      if (statement.includes('UPDATE dbo.bot_integration_state SET active = 1')) {
        state.active = true;
        state.epoch += 1;
        state.cursorId = Number(params.mark);
        state.activeFrom = params.now as Date;
        state.stoppedAt = null;
      } else if (statement.includes('UPDATE dbo.bot_integration_state SET active = 0')) {
        state.active = false;
        state.stoppedAt = begunAt;
      } else if (statement.includes('SET cursor_id') && Number(params.epoch) === state.epoch) {
        state.cursorId = Number(params.cursor);
      }
      return 1;
    },
  };
  const db = {
    ...local,
    transaction: async <T>(run: (tx: Sql) => Promise<T>) => run(local),
  } as Database;
  const bot = {
    async one(statement: string) {
      if (statement.includes('OBJECT_ID')) return { ready: 1 };
      if (statement.includes('integration_contract')) return { ready: true };
      if (statement.includes('MAX(id)'))
        return { now: begunAt, mark: Math.max(...events.map((event) => event.id)) };
      if (statement.includes('dbo.deposits'))
        return { status: options.depositStatus ?? 'confirmed', botUserId: '10' };
      if (statement.includes('dbo.gearup_purchases'))
        return { status: 'completed', botUserId: '10' };
      if (statement.includes('dbo.purchase_records'))
        return { status: options.linkStatus ?? 'completed', botUserId: '10' };
      if (statement.includes('gearup_pins'))
        return { soldCostUsd: '2.0000', pinCount: 1, missingCostCount: 0 };
      throw new Error(`Unexpected bot one: ${statement}`);
    },
    async query(_statement: string, params: Record<string, SqlValue>) {
      if (_statement.includes('gearup_admin_events')) {
        if (options.adminFailure) throw new Error('Admin event unavailable');
        return [];
      }
      return events
        .filter(
          (event) =>
            event.id > Number(params.cursor) &&
            (params.mark === undefined || event.id <= Number(params.mark)),
        )
        .slice(0, 50);
    },
    async close() {},
  } as Database;
  return {
    service: new BotSyncService(db, async () => bot),
    db,
    bot,
    state,
    writes,
    events,
    windows,
  };
}

test('bot starts at current high-water mark; purchases are informational and deposits post once', async () => {
  const { service, state, writes, events } = harness();
  await service.start(actor);
  assert.equal(state.cursorId, 2);
  events.push(
    {
      id: 3,
      eventKind: 'DepositCredited',
      sourceId: '3',
      currency: 'USDT',
      amount: '10.0000',
      packageId: null,
      quantity: null,
      completedAt: new Date('2026-10-26T12:01:00Z'),
    },
    {
      id: 4,
      eventKind: 'GearUpPurchased',
      sourceId: '4',
      currency: 'USD',
      amount: '10.0000',
      packageId: 7,
      quantity: 1,
      completedAt: new Date('2026-10-26T12:02:00Z'),
    },
    {
      id: 5,
      eventKind: 'DepositCredited',
      sourceId: '5',
      currency: 'EGP',
      amount: '50.0000',
      packageId: null,
      quantity: null,
      completedAt: new Date('2026-10-26T12:03:00Z'),
    },
  );
  assert.equal((await service.sync()).processed, 3);
  assert.equal(state.cursorId, 5);
  assert.equal(writes.filter((row) => row.sql.includes('INSERT INTO dbo.transactions')).length, 2);
  assert.equal(writes.filter((row) => row.sql.includes('INSERT INTO dbo.bot_events')).length, 3);
  assert.equal(
    writes.some((row) => row.params.sourceKind === 'BotPurchase'),
    false,
  );
  assert.equal(
    writes.filter((row) => row.sql.includes('INSERT INTO dbo.wallet_entries')).length,
    1,
  );
  assert.equal(
    writes.find(
      (row) =>
        row.params.operationId === 'bot-3' && row.sql.includes('INSERT INTO dbo.transactions'),
    )?.params.currency,
    'USD',
  );
  assert.equal((await service.sync()).processed, 0);
  assert.equal(writes.filter((row) => row.sql.includes('INSERT INTO dbo.transactions')).length, 2);
  const purchase = writes.find(
    (row) => row.sql.includes('INSERT INTO dbo.bot_events') && row.params.sourceId === '4',
  );
  assert.equal(purchase?.params.botUserId, '10');
  assert.equal(purchase?.params.soldCostUsd, '2.0000');
});

test('links purchases post as activity only; EGP deposits snapshot their rate', async () => {
  const { service, state, writes, events } = harness();
  await service.start(actor);
  events.push(
    {
      id: 3,
      eventKind: 'LinkPurchased',
      sourceId: '31',
      currency: 'USD',
      amount: '25.0000',
      packageId: 9,
      quantity: 0, // timed-infinity pack: quantity 0 is valid for links
      completedAt: new Date('2026-10-26T12:01:00Z'),
    },
    {
      id: 4,
      eventKind: 'DepositCredited',
      sourceId: '4',
      currency: 'EGP',
      amount: '500.0000',
      packageId: null,
      quantity: null,
      completedAt: new Date('2026-10-26T12:02:00Z'),
    },
  );
  assert.equal((await service.sync()).processed, 2);
  assert.equal(state.cursorId, 4);
  const linkInsert = writes.find(
    (row) => row.sql.includes('INSERT INTO dbo.bot_events') && row.params.sourceId === '31',
  );
  assert.equal(linkInsert?.params.botUserId, '10');
  assert.equal(linkInsert?.params.soldCostUsd, null);
  assert.equal(linkInsert?.params.quantity, 0);
  // Purchases never post Finance income; only the deposit does (2 writes: the
  // cash entry's transaction plus its EGP wallet receipt is a wallet entry).
  assert.equal(writes.filter((row) => row.sql.includes('INSERT INTO dbo.transactions')).length, 1);
  assert.equal(writes.filter((row) => row.sql.includes('INSERT INTO dbo.wallet_entries')).length, 1);
  // The EGP deposit carries the deposit-day snapshot rate from history (50).
  const depositInsert = writes.find(
    (row) => row.sql.includes('INSERT INTO dbo.bot_events') && row.params.sourceId === '4',
  );
  assert.equal(depositInsert?.params.exchangeRate, '50.000000000000');
});

test('links purchases from non-completed purchase records are rejected', async () => {
  const { service, events, writes } = harness({ linkStatus: 'refunded' });
  await service.start(actor);
  events.push({
    id: 3,
    eventKind: 'LinkPurchased',
    sourceId: '31',
    currency: 'USD',
    amount: '25.0000',
    packageId: 9,
    quantity: 10,
    completedAt: new Date('2026-10-26T12:01:00Z'),
  });
  await assert.rejects(service.sync(), /links purchase is incomplete/);
  assert.equal(
    writes.some((row) => row.sql.includes('INSERT INTO dbo.bot_events')),
    false,
  );
});

test('EGP links purchase without a history rate parks as pending instead of blocking the scan', async () => {
  const { service, state, events, writes } = harness({ rateMissing: true });
  await service.start(actor);
  events.push(
    {
      id: 3,
      eventKind: 'LinkPurchased',
      sourceId: '31',
      currency: 'EGP',
      amount: '500.0000',
      packageId: 9,
      quantity: 10,
      completedAt: new Date('2026-10-26T12:01:00Z'),
    },
    {
      id: 4,
      eventKind: 'DepositCredited',
      sourceId: '4',
      currency: 'USD',
      amount: '5.0000',
      packageId: null,
      quantity: null,
      completedAt: new Date('2026-10-26T12:02:00Z'),
    },
  );
  const result = await service.sync();
  assert.equal(result.processed, 1); // only the USD deposit posted
  assert.equal(state.cursorId, 4); // the scan was not blocked by the parked event
  assert.equal(
    writes.some(
      (row) =>
        row.sql.includes('INSERT INTO dbo.bot_pending_events') && row.params.outboxId === '3',
    ),
    true,
  );
  assert.equal(
    writes.some(
      (row) => row.sql.includes('INSERT INTO dbo.bot_events') && row.params.sourceId === '31',
    ),
    false,
  );
});

test('daily bot statistics match full and partially covered deposit examples', () => {
  const event = (
    eventKind: BotDailyEvent['eventKind'],
    amount: string,
    outboxId: string,
    soldCostUsd: string | null = null,
  ): BotDailyEvent => ({
    eventKind,
    botUserId: '10',
    currency: 'USD',
    amount,
    exchangeRate: null,
    soldCostUsd,
    completedAt: new Date(`2026-11-24T10:0${outboxId}:00Z`),
    outboxId,
  });

  // Design v3: GearUp profit is sale value minus the sold codes' cost (the
  // window's import expense no longer enters it); pools drain in full, so a
  // purchase larger than the window's deposits drives the residual negative.
  const fullyCovered = calculateBotDailyStatistics(
    [event('DepositCredited', '5', '1'), event('GearUpPurchased', '3', '2', '2')],
    '4',
    1,
  );
  assert.equal(fullyCovered.unspentDepositsUsd, '2.0000');
  assert.equal(fullyCovered.gearupProfitUsd, '1.0000');
  // P1 Today Net: the day's deposits (USD terms) minus the day's code imports.
  assert.equal(fullyCovered.netProfitTodayUsd, '1.0000');

  const oneDollarCovered = calculateBotDailyStatistics(
    [event('DepositCredited', '1', '1'), event('GearUpPurchased', '3', '2', '2')],
    '0',
    0,
  );
  assert.equal(oneDollarCovered.unspentDepositsUsd, '-2.0000');
  assert.equal(oneDollarCovered.gearupProfitUsd, '1.0000');

  const cappedAtMargin = calculateBotDailyStatistics(
    [event('DepositCredited', '2', '1'), event('GearUpPurchased', '3', '2', '2')],
    '0',
    0,
  );
  assert.equal(cappedAtMargin.unspentDepositsUsd, '-1.0000');
  assert.equal(cappedAtMargin.gearupProfitUsd, '1.0000');
});

test('daily bot statistics split links purchases out of the same pools', () => {
  const event = (
    eventKind: BotDailyEvent['eventKind'],
    amount: string,
    outboxId: string,
    extra: Partial<BotDailyEvent> = {},
  ): BotDailyEvent => ({
    eventKind,
    botUserId: '10',
    currency: 'USD',
    amount,
    exchangeRate: null,
    soldCostUsd: null,
    completedAt: new Date(`2026-11-24T10:0${outboxId}:00Z`),
    outboxId,
    ...extra,
  });

  // Deposit -> GearUp buy -> links buy drain one pool chronologically.
  const mixed = calculateBotDailyStatistics(
    [
      event('DepositCredited', '100', '1'),
      event('GearUpPurchased', '30', '2', { soldCostUsd: '20' }),
      event('LinkPurchased', '50', '3'),
    ],
    '0',
    0,
  );
  assert.equal(mixed.unspentDepositsUsd, '20.0000');
  assert.equal(mixed.gearupProfitUsd, '10.0000');
  assert.equal(mixed.linksSalesUsd, '50.0000');
  assert.equal(mixed.linksProfitUsd, '50.0000');
  assert.equal(mixed.gearupSoldCostUsd, '20.0000');
  // A links event's NULL sold_cost_usd must not flag the day incomplete.
  assert.equal(mixed.incomplete, false);

  // Links partially covered by the window's deposits: profit is still the
  // full amount (revenue = profit) and the residual goes negative.
  const partial = calculateBotDailyStatistics(
    [event('DepositCredited', '10', '1'), event('LinkPurchased', '25', '2')],
    '0',
    0,
  );
  assert.equal(partial.unspentDepositsUsd, '-15.0000');
  assert.equal(partial.linksProfitUsd, '25.0000');
  assert.equal(partial.incomplete, false);

  // EGP links convert at the event's snapshot rate; the withdrawn-from-old
  // sub-line is the FIFO share of today's purchases charged to earlier days.
  const egp = calculateBotDailyStatistics(
    [
      event('DepositCredited', '1000', '1', { currency: 'EGP', exchangeRate: '50' }),
      event('LinkPurchased', '500', '2', { currency: 'EGP', exchangeRate: '50' }),
    ],
    '0',
    0,
    '0',
    '2000',
  );
  assert.equal(egp.linksSalesEgp, '500.0000');
  assert.equal(egp.linksProfitUsd, '10.0000');
  assert.equal(egp.unspentDepositsEgp, '500.0000');
  assert.equal(egp.withdrawnFromOldEgp, '500.0000');
  assert.equal(egp.netProfitTodayUsd, '20.0000');
  assert.equal(egp.incomplete, false);

  // An EGP links purchase without a snapshot rate is incomplete, never guessed.
  const noRate = calculateBotDailyStatistics(
    [event('LinkPurchased', '500', '1', { currency: 'EGP' })],
    '0',
    0,
  );
  assert.equal(noRate.incomplete, true);
  assert.equal(noRate.linksProfitUsd, '0.0000');
  assert.equal(noRate.linksSalesEgp, '500.0000');
});

test('daily bot deposit pools stay isolated by customer and currency', () => {
  const at = new Date('2026-11-24T10:00:00Z');
  const daily = calculateBotDailyStatistics(
    [
      {
        eventKind: 'DepositCredited',
        botUserId: '10',
        currency: 'USD',
        amount: '5',
        exchangeRate: null,
        soldCostUsd: null,
        completedAt: at,
        outboxId: '1',
      },
      {
        eventKind: 'DepositCredited',
        botUserId: '20',
        currency: 'EGP',
        amount: '100',
        exchangeRate: null,
        soldCostUsd: null,
        completedAt: at,
        outboxId: '2',
      },
      {
        eventKind: 'GearUpPurchased',
        botUserId: '20',
        currency: 'USD',
        amount: '3',
        exchangeRate: null,
        soldCostUsd: '2',
        completedAt: at,
        outboxId: '3',
      },
      {
        eventKind: 'GearUpPurchased',
        botUserId: '20',
        currency: 'EGP',
        amount: '150',
        exchangeRate: '50',
        soldCostUsd: '1',
        completedAt: at,
        outboxId: '4',
      },
    ],
    '0',
    0,
  );
  // Design v3 full-drain pools: user 20's USD purchase has no USD deposit, so
  // the USD residual is 5 - 3 across customers; the EGP pool over-drains to
  // -50. GearUp profit is sale value in USD terms (3 + 150/50) minus sold
  // costs (2 + 1).
  assert.equal(daily.unspentDepositsUsd, '2.0000');
  assert.equal(daily.unspentDepositsEgp, '-50.0000');
  assert.equal(daily.gearupProfitUsd, '3.0000');
  assert.equal(daily.incomplete, false);
});

test('stop and restart skip events completed while import is off', async () => {
  const { service, state, events, writes } = harness();
  await service.start(actor);
  await service.stop(actor);
  events.push({
    id: 3,
    eventKind: 'DepositCredited',
    sourceId: '3',
    currency: 'USD',
    amount: '9.0000',
    packageId: null,
    quantity: null,
    completedAt: new Date('2026-10-26T12:01:00Z'),
  });
  assert.equal((await service.sync()).processed, 0);
  await service.start(actor);
  assert.equal(state.cursorId, 3);
  events.push({
    id: 4,
    eventKind: 'DepositCredited',
    sourceId: '4',
    currency: 'USD',
    amount: '4.0000',
    packageId: null,
    quantity: null,
    completedAt: new Date('2026-10-26T12:02:00Z'),
  });
  assert.equal((await service.sync()).processed, 1);
  assert.equal(writes.filter((row) => row.sql.includes('INSERT INTO dbo.transactions')).length, 1);
});

test('pending bot deposits do not advance the cursor or create Finance income', async () => {
  const { service, state, events, writes } = harness({ depositStatus: 'pending' });
  await service.start(actor);
  events.push({
    id: 3,
    eventKind: 'DepositCredited',
    sourceId: '3',
    currency: 'USD',
    amount: '8.0000',
    packageId: null,
    quantity: null,
    completedAt: new Date('2026-10-26T12:01:00Z'),
  });
  await assert.rejects(service.sync(), /not credited/);
  assert.equal(state.cursorId, 2);
  assert.equal(
    writes.some((row) => row.sql.includes('INSERT INTO dbo.transactions')),
    false,
  );
});

test('stopped windows survive restart and reconcile drains more than fifty eligible events only', async () => {
  const { service, db, bot, events, writes, windows } = harness();
  await service.start(actor);
  for (let id = 3; id <= 64; id += 1)
    events.push({
      id,
      eventKind: 'DepositCredited',
      sourceId: String(id),
      currency: 'USD',
      amount: '1.0000',
      packageId: null,
      quantity: null,
      completedAt: begunAt,
    });
  await service.stop(actor);
  events.push({ ...events[0], id: 65, sourceId: '65', completedAt: begunAt });
  await service.start(actor);
  events.push({ ...events[0], id: 66, sourceId: '66', completedAt: begunAt });
  const restarted = new BotSyncService(db, async () => bot);
  assert.equal((await restarted.reconcile()).processed, 63);
  assert.equal(windows[0].cursorId, 64);
  assert.equal(windows[1].cursorId, 66);
  const posted = writes
    .filter((row) => row.sql.includes('INSERT INTO dbo.bot_events'))
    .map((row) => row.params.sourceId);
  assert.equal(posted.includes('1'), false);
  assert.equal(posted.includes('65'), false);
  assert.equal(posted.includes('66'), true);
  assert.equal((await restarted.reconcile()).processed, 0);
});

test('Stop drains already eligible events without requiring another Start', async () => {
  const { service, events } = harness();
  await service.start(actor);
  events.push({ ...events[0], id: 3, sourceId: '3', completedAt: begunAt });
  await service.stop(actor);
  assert.equal((await service.sync()).processed, 1);
});

test('overlapping scheduled and owner scans share one in-flight scan', async () => {
  const { db, bot } = harness();
  let opened = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const service = new BotSyncService(db, async () => {
    opened += 1;
    await gate;
    return bot;
  });
  const first = service.sync();
  const second = service.reconcile();
  release();
  await Promise.all([first, second]);
  assert.equal(opened, 1);
});

test('scheduler still connects to the bot when customer import is stopped', async () => {
  const { db, bot } = harness();
  let opened = 0;
  const offline = new BotSyncService(db, async () => {
    opened += 1;
    return bot;
  });
  await offline.sync();
  assert.equal(opened, 1);
});

test('startup and five-minute timer scan admin events and recover stock while Off', async (t) => {
  const { db, bot } = harness();
  let tick!: () => void;
  let recovered = 0;
  let adminScans = 0;
  t.mock.method(globalThis, 'setInterval', (callback: () => void, delay: number) => {
    assert.equal(delay, 5 * 60 * 1000);
    tick = callback;
    return { unref() {} } as NodeJS.Timeout;
  });
  t.mock.method(globalThis, 'clearInterval', () => undefined);
  const originalQuery = bot.query.bind(bot);
  t.mock.method(bot, 'query', async (statement: string, params: Record<string, SqlValue>) => {
    if (statement.includes('gearup_admin_events')) adminScans += 1;
    return originalQuery(statement, params);
  });
  const service = new BotSyncService(
    db,
    async () => bot,
    async () => {
      recovered += 1;
    },
  );
  service.onModuleInit();
  await service.sync();
  tick();
  await service.sync();
  service.onModuleDestroy();
  assert.equal(adminScans, 2);
  assert.equal(recovered, 2);
});

test('stock recovery runs despite admin failure and failed scans remain observable', async () => {
  const { db, bot, writes } = harness({ adminFailure: true });
  let recovered = 0;
  const service = new BotSyncService(
    db,
    async () => bot,
    async () => {
      recovered += 1;
    },
  );
  await assert.rejects(service.sync(), /Admin event unavailable/);
  assert.equal(recovered, 1);
  assert.equal(
    writes.some((row) => row.params.message === 'Admin event unavailable'),
    true,
  );
});

test('admin-event failure does not discard a completed customer deposit', async () => {
  const { service, events, writes } = harness({ adminFailure: true });
  await service.start(actor);
  events.push({
    id: 3,
    eventKind: 'DepositCredited',
    sourceId: '3',
    currency: 'USD',
    amount: '5.0000',
    packageId: null,
    quantity: null,
    completedAt: new Date('2026-10-26T12:01:00Z'),
  });
  assert.equal((await service.sync()).processed, 1);
  assert.equal(writes.filter((row) => row.sql.includes('INSERT INTO dbo.transactions')).length, 1);
});

test('bot status reports admin sync progress separately from customer import', async () => {
  const { service } = harness();
  const status = await service.status();
  assert.equal((status as { adminSync?: { cursorId: number } }).adminSync?.cursorId, 0);
});

test('frequent external scheduler callbacks respect the five-minute interval', async () => {
  const { service, state, writes } = harness();
  state.lastScanAt = new Date();
  const before = writes.length;
  assert.equal((await service.sync(true)).processed, 0);
  assert.equal(writes.length, before);
  state.lastScanAt = new Date(Date.now() - 301_000);
  await service.sync(true);
  assert.ok(writes.length > before);
});

test('admin synchronization while Off does not require customer activation readiness', async () => {
  const { db, bot } = harness();
  const noCustomerReads = {
    ...bot,
    one: async () => {
      throw new Error('Customer watermark must not be read');
    },
  } as Database;
  const service = new BotSyncService(db, async () => noCustomerReads);
  assert.equal((await service.sync()).processed, 0);
});

test('a nonzero scan duration does not make the next five-minute tick skip', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { db, bot, state } = harness();
  let scans = 0;
  const query = bot.query.bind(bot),
    exec = db.exec.bind(db);
  t.mock.method(bot, 'query', async (statement: string, params: Record<string, SqlValue>) => {
    if (statement.includes('gearup_admin_events')) {
      scans++;
      t.mock.timers.tick(2000);
    }
    return query(statement, params);
  });
  t.mock.method(db, 'exec', async (statement: string, params: Record<string, SqlValue> = {}) => {
    if (statement.includes('bot_integration_state SET last_scan_at'))
      state.lastScanAt = (params.scanStartedAt as Date | undefined) ?? new Date();
    return exec(statement, params);
  });
  const service = new BotSyncService(db, async () => bot);
  await service.sync(true);
  t.mock.timers.tick(298000);
  await service.sync(true);
  assert.equal(scans, 2);
});

test('bot status puts the entry-mode opening stock cost on the P1 Net card only (-40 USD)', async () => {
  const { db, bot, state } = harness();
  state.openingStockCostUsd = '40.0000';
  const service = new BotSyncService(db, async () => bot);
  const status = await service.status();
  assert.equal(status.inventoryExpenseUsd, '40.0000');
  // Design v3: GearUp profit is sales minus sold costs — with no sales it is
  // zero; the -40 opening stock cost lands on the Net (P1) card instead.
  assert.equal(status.gearupCodesProfitUsd, '0.0000');
  assert.equal(status.netProfitUsd, '-40.0000');
});

test('bot status takes totalDepositsUsd from the lifetime deposits query (EGP included)', async () => {
  // The mocked GROUP BY totals are empty, so a USD-only fallback would read
  // 0 — the status must use the deposits query result itself (100 USD +
  // 1000 EGP at snapshot 50 = 120 on a real database; the real-SQL-Server
  // proof lives in bot-lifetime-deposits-localdb.test.ts).
  const { db, bot } = harness({ depositsTotalUsd: '120.0000' });
  const service = new BotSyncService(db, async () => bot);
  const status = await service.status();
  assert.equal(status.totalDepositsUsd, '120.0000');
  assert.equal(status.netProfitUsd, '120.0000');
});

test('bot status surfaces a deposits-query failure instead of falling back silently', async () => {
  // Regression: the old query put a scalar subquery inside SUM (SQL Server
  // error 130) and a silent catch swapped in USD-only deposits. A failure
  // must now reject visibly.
  const { db, bot } = harness({ depositsQueryFailure: true });
  const service = new BotSyncService(db, async () => bot);
  await assert.rejects(service.status(), /Deposits total query failed/);
});

test('bot status does not fall back to dynamic pins cost if openingStockCostUsd is uninitialized (BUG-06)', async () => {
  const { db, bot, state } = harness();
  state.openingStockCostUsd = '0.0000';
  const service = new BotSyncService(db, async () => bot);
  const status = await service.status();
  assert.equal(status.inventoryExpenseUsd, '0.0000');
  assert.equal(status.gearupCodesProfitUsd, '0.0000');
  assert.equal(status.netProfitUsd, '0.0000');
});
