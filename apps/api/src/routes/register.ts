import type { FastifyInstance } from 'fastify';
import { registerAuditRoutes } from './audit';
import { registerAuthRoutes } from './auth';
import { registerBackupRoutes } from './backup';
import { registerCatalogRoutes } from './catalog';
import { registerContactRoutes } from './contacts';
import { registerFinanceRoutes } from './finance';
import { registerHealthRoutes } from './health';
import { registerInventoryRoutes } from './inventory';
import { registerOrderRoutes } from './orders';
import { registerReportRoutes } from './reports';
import { registerSettingsRoutes } from './settings';
import { registerWalletRoutes } from './wallets';
import { registerInvestmentRoutes } from './investments';
import { registerBotRoutes } from './bot';
import { registerEntryModeRoutes } from './entry-mode';
import { registerManagedAccountsRoutes } from './managed-accounts';

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  await registerHealthRoutes(app);
  await registerAuthRoutes(app);
  await registerSettingsRoutes(app);
  await registerAuditRoutes(app);
  await registerCatalogRoutes(app);
  await registerContactRoutes(app);
  await registerInventoryRoutes(app);
  await registerOrderRoutes(app);
  await registerFinanceRoutes(app);
  await registerReportRoutes(app);
  await registerBackupRoutes(app);
  await registerWalletRoutes(app);
  await registerInvestmentRoutes(app);
  await registerBotRoutes(app);
  await registerEntryModeRoutes(app);
  await registerManagedAccountsRoutes(app);
}
