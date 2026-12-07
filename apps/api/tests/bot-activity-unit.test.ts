import assert from 'node:assert/strict';
import test from 'node:test';
import type { Database } from '../src/db/database.js';
import { BotSyncService } from '../src/modules/bot/bot-sync.service.js';

function activityService(
  detailsJson: string | null,
  openBot: (() => Promise<Database>) | null = null,
) {
  const db = {
    async one() {
      return { count: 1 };
    },
    async query(statement: string) {
      if (statement.includes('GROUP BY')) return [];
      return [
        {
          id: 'event-1',
          eventKind: 'GearUpPurchased',
          sourceId: '27',
          currency: 'USD',
          amount: '12.5000',
          packageId: 7,
          quantity: 2,
          completedAt: new Date('2026-10-29T10:00:00Z'),
          outboxId: '81',
          importedAt: new Date('2026-10-29T10:01:00Z'),
          detailsJson,
          packageName: 'Current package',
          secret: 'must not escape',
        },
      ];
    },
  } as unknown as Database;
  return new BotSyncService(db, openBot);
}

test('activity projects saved Telegram identity and receipt metadata without a bot connection', async () => {
  const service = activityService(
    JSON.stringify({
      telegramId: '9007199254740993123',
      username: '@real_user',
      firstName: 'Aya',
      lastName: 'Ali',
      language: 'ar',
      botUserId: '12',
      packageName: 'Original package',
      unitPrice: '6.25',
      sourceStatus: 'completed',
      sourceCreatedAt: '2026-10-29T09:59:00Z',
      pin: 'secret-code',
      token: 'secret-token',
      payload: { private: true },
    }),
  );
  const { items } = await service.activity(1, 'all');
  const row = items[0] as unknown as Record<string, unknown>;
  assert.equal((row.details as Record<string, unknown>)?.telegramId, '9007199254740993123');
  assert.equal((row.details as Record<string, unknown>)?.username, 'real_user');
  assert.equal((row.details as Record<string, unknown>)?.packageName, 'Original package');
  assert.equal((row.details as Record<string, unknown>)?.unitPrice, '6.25');
  assert.equal(row.outboxId, '81');
  assert.equal(row.detailsSource, 'saved');
  assert.equal(JSON.stringify(row).includes('secret'), false);
  assert.equal('detailsJson' in row, false);
});

test('legacy or malformed metadata stays explicitly unknown when optional bot is unavailable', async () => {
  const { items } = await activityService('{invalid', async () => {
    throw new Error('Optional connection unavailable');
  }).activity(1, 'all');
  const row = items[0] as unknown as Record<string, unknown>;
  const details = row.details as Record<string, unknown>;
  assert.equal(details.telegramId, null);
  assert.equal(details.username, null);
  assert.equal(details.packageName, 'Current package');
  assert.equal(row.detailsSource, 'unavailable');
});

test('activity rejects unsafe IDs and unknown private payload fields instead of guessing user identity', async () => {
  const { items } = await activityService(
    JSON.stringify({
      telegramId: 9007199254740992,
      username: 'not a valid username',
      botUserId: '44',
      firstName: { nested: 'private' },
      unitPrice: '-1',
      phone: 'private phone',
      rawPayload: { telegramId: '123' },
      sourceCreatedAt: 'not a date',
    }),
  ).activity(1, 'all');
  const details = (items[0] as unknown as { details: Record<string, unknown> }).details;
  assert.equal(details?.telegramId, null);
  assert.equal(details?.username, null);
  assert.equal(details?.botUserId, '44');
  assert.equal(details?.firstName, null);
  assert.equal(details?.unitPrice, null);
  assert.equal(details?.sourceCreatedAt, null);
  assert.equal(JSON.stringify(details).includes('private'), false);
});

test('live enrichment fills missing Telegram details while preserving saved receipt and package snapshots', async () => {
  const reads: string[] = [];
  const bot = {
    async query() {
      return [
        ['users', 'id'],
        ['users', 'telegram_id'],
        ['users', 'username'],
        ['gearup_purchases', 'id'],
        ['gearup_purchases', 'user_id'],
        ['gearup_purchases', 'status'],
        ['gearup_purchases', 'unit_price'],
        ['gearup_purchases', 'package_id'],
        ['gearup_packages', 'id'],
        ['gearup_packages', 'name'],
      ].map(([tableName, columnName]) => ({ tableName, columnName }));
    },
    async one(statement: string) {
      reads.push(statement);
      return {
        telegramId: '123456789',
        username: 'real_user',
        botUserId: '12',
        packageName: 'Renamed package',
        unitPrice: '9.0000',
        pin: 'private-code',
      };
    },
    async close() {},
  } as unknown as Database;
  const { items } = await activityService(
    JSON.stringify({
      packageName: 'Original package',
      unitPrice: '6.2500',
      botUserId: '12',
    }),
    async () => bot,
  ).activity(1, 'all');
  const row = items[0] as unknown as { details: Record<string, unknown>; detailsSource: string };
  assert.equal(row.details.telegramId, '123456789');
  assert.equal(row.details.username, 'real_user');
  assert.equal(row.details.packageName, 'Original package');
  assert.equal(row.details.unitPrice, '6.2500');
  assert.equal(row.detailsSource, 'live');
  assert.equal(reads.length, 1);
  assert.match(reads[0]!, /CAST\(source\.unit_price AS decimal\(18,4\)\)/);
  assert.doesNotMatch(reads[0]!, /SELECT\s+\*|pin|password|token/i);
  assert.equal(JSON.stringify(row).includes('private-code'), false);
});
