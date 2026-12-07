import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/create-app.js';
import type { AppContext } from '../src/context.js';
import { activityQuery } from '../src/routes/bot.js';

test('bot daily activity requires a paired bounded range', () => {
  assert.equal(activityQuery.safeParse({}).success, true);
  assert.equal(activityQuery.safeParse({ from: '2026-11-24T00:00:00.000Z' }).success, false);
  assert.equal(
    activityQuery.safeParse({
      from: '2026-11-24T00:00:00.000Z',
      to: '2026-11-25T00:00:00.000Z',
    }).success,
    true,
  );
  assert.equal(
    activityQuery.safeParse({
      from: '2026-11-24T00:00:00.000Z',
      to: '2026-11-25T04:00:00.000Z',
    }).success,
    false,
  );
});

test('scheduler token authenticates POST sync without browser CSRF cookies', async () => {
  const token = 'test-scheduler-token-at-least-32-chars';
  let scans = 0;
  const context = {
    env: {
      config: {
        trustProxy: false,
        isProduction: false,
        cookieSecure: false,
        frontendOrigin: 'http://localhost:5173',
        botSyncToken: token,
      },
    },
    bot: {
      sync: async () => {
        scans += 1;
        return { processed: 0, active: false };
      },
    },
  } as unknown as AppContext;
  const app = await createApp(context);
  try {
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/bot/sync',
      headers: { 'x-bot-sync-token': token },
    });
    assert.equal(accepted.statusCode, 200);
    assert.equal(scans, 1);

    const rejected = await app.inject({ method: 'POST', url: '/api/bot/sync' });
    assert.equal(rejected.statusCode, 401);
    assert.equal(scans, 1);

    const browserAction = await app.inject({ method: 'POST', url: '/api/bot/start' });
    assert.equal(browserAction.statusCode, 403);
  } finally {
    await app.close();
  }
});
