import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { registerWalletRoutes } from '../src/routes/wallets';

test('wallet day route forwards exact half-open bounds and rejects incomplete or excessive ranges', async () => {
  const calls: unknown[][] = [],
    app = Fastify();
  app.decorate('ctx', {
    wallets: {
      entries: async (...args: unknown[]) => {
        calls.push(args);
        return { rows: [], total: 0 };
      },
    },
  });
  // The application error handler serializes DomainError.statusCode; retain that behavior here.
  app.setErrorHandler((error, _request, reply) =>
    reply.code((error as { statusCode?: number }).statusCode ?? 500).send(error),
  );
  await registerWalletRoutes(app);
  try {
    const from = '2026-10-28T21:00:00.000Z',
      to = '2026-10-29T22:00:00.000Z';
    const valid = await app.inject(
      `/wallets/CNY/entries?${new URLSearchParams({ from, to, sign: 'negative', page: '2' })}`,
    );
    assert.equal(valid.statusCode, 200);
    assert.deepEqual(calls[0], [
      'CNY',
      2,
      20,
      'negative',
      { from: new Date(from), to: new Date(to) },
    ]);
    for (const query of [
      { from },
      { to },
      { from, to: from },
      { from, to: '2026-11-01T00:00:00.000Z' },
      { from: 'invalid', to },
    ]) {
      const result = await app.inject(`/wallets/CNY/entries?${new URLSearchParams(query)}`);
      assert.equal(result.statusCode, 400, result.body);
    }
    assert.equal(calls.length, 1);
  } finally {
    await app.close();
  }
});
