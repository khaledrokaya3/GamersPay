import fastify from 'fastify';

declare function require(id: string): unknown;

// Vercel only accepts this file when it imports Fastify. The build writes
// vercel-runtime.cjs beside this file, and that bundle serves requests there.
void fastify;

if (process.env.VERCEL === '1') {
  require('./vercel-runtime.cjs');
} else {
  void import('./boot');
}
