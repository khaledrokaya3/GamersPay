import { GetAuthStatusUseCase } from './modules/auth/application/get-auth-status.use-case';
import { ChangePasswordUseCase } from './modules/auth/application/change-password.use-case';
import { GetSessionUseCase } from './modules/auth/application/get-session.use-case';
import { LoginUseCase } from './modules/auth/application/login.use-case';
import { RevokeSessionUseCase } from './modules/auth/application/revoke-session.use-case';
import { SetupOwnerUseCase } from './modules/auth/application/setup-owner.use-case';
import { PrismaAuthRepository } from './modules/auth/infrastructure/prisma-auth.repository';
import { WebauthnService } from './modules/auth/webauthn.service';
import { Argon2PasswordHasher } from './modules/auth/infrastructure/argon2-password.hasher';
import { JwtSessionTokenizer } from './modules/auth/infrastructure/jwt-session.tokenizer';
import { ListAuditUseCase } from './modules/audit/application/list-audit.use-case';
import { PrismaAuditRepository } from './modules/audit/infrastructure/prisma-audit.repository';
import { BackupService } from './modules/backup/backup.service';
import { CatalogService } from './modules/catalog/catalog.service';
import { ContactsService } from './modules/contacts/contacts.service';
import { FinanceService } from './modules/finance/finance.service';
import { InventoryService } from './modules/inventory/inventory.service';
import { PinCipher } from './modules/inventory/infrastructure/pin-cipher';
import { OrdersService } from './modules/orders/orders.service';
import { Database } from './db/database';
import { ReportsService } from './modules/reports/reports.service';
import { GetSettingsUseCase } from './modules/settings/application/get-settings.use-case';
import { UpdateSettingsUseCase } from './modules/settings/application/update-settings.use-case';
import { ResetDatabaseUseCase } from './modules/settings/application/reset-database.use-case';
import { DatabaseResetService } from './modules/settings/database-reset.service';
import { PrismaSettingsRepository } from './modules/settings/infrastructure/prisma-settings.repository';
import { EnvService } from './config/env.service';
import { SystemClock } from './shared-kernel/clock';
import { CryptoIdGenerator } from './shared-kernel/id-generator';
import { WalletService } from './modules/wallets/wallet.service';
import { InvestmentsService } from './modules/investments/investments.service';
import { InvestmentWorker } from './modules/investments/investment-worker';
import { BotSyncService } from './modules/bot/bot-sync.service';
import { BotAdminSyncService } from './modules/bot/bot-admin-sync.service';
import { BotCatalogService } from './modules/bot/bot-catalog.service';
import { BotStockService } from './modules/bot/bot-stock.service';
import { BotPinCipher } from './modules/bot/bot-pin-cipher';
import { EntryModeService } from './modules/entry-mode/entry-mode.service';
import { ManagedAccountsService } from './modules/managed-accounts/managed-accounts.service';

export interface AppContext {
  env: EnvService;
  db: Database;
  clock: SystemClock;
  auth: PrismaAuthRepository;
  hasher: Argon2PasswordHasher;
  tokens: JwtSessionTokenizer;
  authStatus: GetAuthStatusUseCase;
  setupOwner: SetupOwnerUseCase;
  login: LoginUseCase;
  session: GetSessionUseCase;
  revoke: RevokeSessionUseCase;
  changePassword: ChangePasswordUseCase;
  webauthn: WebauthnService;
  settingsGet: GetSettingsUseCase;
  settingsUpdate: UpdateSettingsUseCase;
  resetDatabase: ResetDatabaseUseCase;
  audit: ListAuditUseCase;
  catalog: CatalogService;
  contacts: ContactsService;
  inventory: InventoryService;
  orders: OrdersService;
  finance: FinanceService;
  reports: ReportsService;
  backup: BackupService;
  wallets: WalletService;
  investments: InvestmentsService;
  investmentWorker: InvestmentWorker;
  bot: BotSyncService;
  botCatalog: BotCatalogService;
  botStock: BotStockService;
  entryMode: EntryModeService;
  managedAccounts: ManagedAccountsService;
}

export async function createContext(): Promise<AppContext> {
  const env = new EnvService();
  const db = await Database.connect(env.config.databaseUrl);
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const hasher = new Argon2PasswordHasher(env);
  const tokens = new JwtSessionTokenizer(env);
  const auth = new PrismaAuthRepository(db);
  const cipher = new PinCipher(env);
  const settings = new PrismaSettingsRepository(db);
  const wallets = new WalletService(db);
  const inventory = new InventoryService(db, cipher);
  const investments = new InvestmentsService(db);
  const openBot = env.config.botDatabaseUrl
    ? () => Database.connect(env.config.botDatabaseUrl!)
    : null;
  const adminSync = new BotAdminSyncService(db);
  const stock = new BotStockService(
    db,
    openBot,
    env.config.botGearupPinEncryptionKey
      ? new BotPinCipher(env.config.botGearupPinEncryptionKey)
      : null,
    cipher,
    (bot) => adminSync.sync(bot),
  );
  return {
    env,
    db,
    clock,
    auth,
    hasher,
    tokens,
    authStatus: new GetAuthStatusUseCase(auth),
    setupOwner: new SetupOwnerUseCase(auth, hasher, clock, ids),
    login: new LoginUseCase(auth, hasher, clock, ids),
    session: new GetSessionUseCase(auth, clock),
    revoke: new RevokeSessionUseCase(auth, clock),
    changePassword: new ChangePasswordUseCase(auth, hasher, clock),
    webauthn: new WebauthnService(db, auth, clock),
    settingsGet: new GetSettingsUseCase(settings),
    settingsUpdate: new UpdateSettingsUseCase(settings),
    resetDatabase: new ResetDatabaseUseCase(
      auth,
      hasher,
      new DatabaseResetService(db, { openBot }),
    ),
    audit: new ListAuditUseCase(new PrismaAuditRepository(db)),
    catalog: new CatalogService(db),
    contacts: new ContactsService(db),
    inventory,
    orders: new OrdersService(db, cipher, wallets, stock, inventory),
    finance: new FinanceService(db, wallets),
    reports: new ReportsService(db, openBot),
    backup: new BackupService(db, hasher, cipher),
    wallets,
    investments,
    investmentWorker: new InvestmentWorker(investments),
    bot: new BotSyncService(db, openBot, () => stock.recover()),
    botCatalog: new BotCatalogService(
      db,
      openBot,
      (bot, id, archived) => adminSync.refreshPackage(bot, id, archived),
      (bot) => adminSync.syncPackages(bot),
    ),
    botStock: stock,
    entryMode: new EntryModeService(db, cipher, clock, env, openBot),
    managedAccounts: new ManagedAccountsService(db, cipher),
  };
}
