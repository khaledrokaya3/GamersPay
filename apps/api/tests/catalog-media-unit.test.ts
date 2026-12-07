import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { registerCatalogRoutes } from '../src/routes/catalog';

test('versioned game images allow private immutable browser caching', async () => {
  const app = Fastify();
  app.addHook('onRequest', (_request, reply, done) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('Pragma', 'no-cache');
    done();
  });
  app.decorate('ctx', {
    catalog: {
      getImage: async () => ({
        mimeType: 'image/png',
        data: Buffer.from('test-image'),
        version: 3,
        updatedAt: '2026-10-26T12:00:00.1234567',
      }),
    },
  });
  await registerCatalogRoutes(app);
  try {
    const response = await app.inject(
      '/catalog/games/00000000-0000-4000-8000-000000000001/image?v=3-202610261200001234567',
    );
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'private, max-age=31536000, immutable');
    assert.equal(response.headers.pragma, undefined);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    const stale = await app.inject(
      '/catalog/games/00000000-0000-4000-8000-000000000001/image?v=2-202610261200001234567',
    );
    assert.equal(stale.headers['cache-control'], 'private, no-store');
    assert.equal(stale.headers.pragma, 'no-cache');
  } finally {
    await app.close();
  }
});
