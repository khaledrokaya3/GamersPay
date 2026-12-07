import { createApp } from './create-app';
import { createContext } from './context';

if (process.env.NODE_ENV !== 'production') {
  try {
    process.loadEnvFile();
  } catch {
    // A missing .env is fine when the variables are already set.
  }
}

async function main(): Promise<void> {
  const ctx = await createContext();
  await ctx.hasher.onModuleInit();
  ctx.finance.onModuleInit();
  ctx.bot.onModuleInit();
  ctx.investmentWorker.onModuleInit();
  const app = await createApp(ctx);

  const shutdown = async (): Promise<void> => {
    ctx.finance.onModuleDestroy();
    ctx.bot.onModuleDestroy();
    await ctx.investmentWorker.onModuleDestroy();
    await app.close();
    await ctx.db.close();
  };
  process.once('SIGINT', () => {
    void shutdown().then(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void shutdown().then(() => process.exit(0));
  });

  await app.listen({ port: ctx.env.config.port, host: '0.0.0.0' });
  app.log.info(`Swagger UI at http://127.0.0.1:${ctx.env.config.port}/api/docs`);
}

void main();
