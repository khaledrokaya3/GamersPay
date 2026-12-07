const esbuild = require('esbuild');
const fs = require('node:fs');

esbuild.buildSync({
  entryPoints: ['dist/boot.js'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: 'src/vercel-runtime.cjs',
  external: ['mssql'],
  logLevel: 'info',
});

const bundled = fs.readFileSync('src/vercel-runtime.cjs', 'utf8');
if (bundled.includes('require("@fastify/') || bundled.includes("require('@fastify/")) {
  throw new Error('The Vercel bundle still loads @fastify from node_modules.');
}
