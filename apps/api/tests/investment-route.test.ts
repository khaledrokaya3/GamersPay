import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { createApp } from '../src/create-app';
import type { AppContext } from '../src/context';
import { registerInvestmentRoutes } from '../src/routes/investments';

test('investment cron uses its own secret and leaves owner actions protected', async () => {
  let scans = 0;
  const token = 'investment-scheduler-token-32-characters';
  const ctx = {
    env: {
      config: {
        trustProxy: false,
        isProduction: false,
        cookieSecure: false,
        frontendOrigin: 'http://localhost:5173',
        investmentSyncToken: token,
      },
    },
    investments: {
      processDue: async () => {
        scans++;
        return { processed: 1 };
      },
    },
  } as unknown as AppContext;
  const app = await createApp(ctx);
  try {
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/investments/sync',
      headers: { 'x-investment-sync-token': token },
    });
    assert.equal(accepted.statusCode, 200);
    assert.equal(scans, 1);
    const denied = await app.inject({
      method: 'POST',
      url: '/api/investments/sync',
      headers: { 'x-investment-sync-token': 'wrong' },
    });
    assert.equal(denied.statusCode, 401);
    assert.equal(scans, 1);
    const owner = await app.inject({ method: 'POST', url: '/api/investments/process' });
    assert.equal(owner.statusCode, 403);
    assert.equal(scans, 1);
  } finally {
    await app.close();
  }
});

test('GET /investments/gold-prices is routed correctly and not captured by /:id', async () => {
  const app = Fastify();
  app.decorate('ctx', {
    investments: {
      getAllLatestGoldPrices: async () => [
        {
          id: 'price-1',
          karat: 21,
          pricePerGram: '3850.0000',
          effectiveAt: '2026-11-01T00:00:00Z',
          createdAt: '2026-11-01T00:00:00Z',
        },
      ],
    },
  } as unknown as AppContext);
  await registerInvestmentRoutes(app);
  try {
    const res = await app.inject({
      method: 'GET',
      url: '/investments/gold-prices',
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(Array.isArray(body), true);
    assert.equal(body[0].karat, 21);
    assert.equal(body[0].pricePerGram, '3850.0000');
  } finally {
    await app.close();
  }
});
