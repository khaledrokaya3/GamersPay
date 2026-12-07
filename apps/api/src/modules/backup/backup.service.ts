import { createWriteStream, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AuditAction, ErrorCode } from '../../shared';
import archiver from 'archiver';
import archiverZipEncrypted from 'archiver-zip-encrypted';
import type { Archiver } from 'archiver';
import { appendAudit } from '../audit/infrastructure/append-audit';
import { PasswordHasher } from '../auth/domain/password-hasher';
import { PinCipher } from '../inventory/infrastructure/pin-cipher';
import type { Database } from '../../db/database';
import { DomainError } from '../../shared-kernel/domain-error';

const TABLES = {
  user: 'users',
  session: 'sessions',
  lockoutCounter: 'lockout_counters',
  auditLog: 'audit_logs',
  appSetting: 'app_settings',
  game: 'games',
  subcategory: 'subcategories',
  product: 'products',
  contact: 'contacts',
  purchaseBatch: 'purchase_batches',
  pin: 'pins',
  order: 'orders',
  orderLine: 'order_lines',
  orderLinePin: 'order_line_pins',
  orderPayment: 'order_payments',
  orderAdjustment: 'order_adjustments',
  orderPaymentRefund: 'order_payment_refunds',
  category: 'categories',
  transaction: 'transactions',
  attachment: 'attachments',
  debt: 'debts',
  debtPayment: 'debt_payments',
  billRule: 'bill_rules',
  billOccurrence: 'bill_occurrences',
  bookkeepingState: 'bookkeeping_state',
  wallet: 'wallets',
  exchangeSetting: 'exchange_settings',
  financialOperation: 'financial_operations',
  walletEntry: 'wallet_entries',
  egpAllocation: 'egp_allocations',
  gameImage: 'game_images',
  botIntegrationState: 'bot_integration_state',
  botEvent: 'bot_events',
  botAdminSyncState: 'bot_admin_sync_state',
  botAdminEvent: 'bot_admin_events',
  botProductLink: 'bot_product_links',
  botInventoryBatch: 'bot_inventory_batches',
  botStockOperation: 'bot_stock_operations',
  botOrderPin: 'bot_order_pins',
  botImportWindow: 'bot_import_windows',
  botCorrection: 'bot_sync_corrections',
  botPinSnapshot: 'bot_pin_snapshots',
  investmentGoldPrice: 'investment_gold_prices',
  investment: 'investments',
  investmentPriceHistory: 'investment_price_history',
  investmentRateHistory: 'investment_rate_history',
  investmentEvent: 'investment_events',
  investmentEgpReservation: 'investment_egp_reservations',
  entryModeStatus: 'entry_mode_status',
  entryModeBalances: 'entry_mode_balances',
  entryModeEgpLots: 'entry_mode_egp_lots',
  entryModeStock: 'entry_mode_stock',
  entryModeDebts: 'entry_mode_debts',
  entryModeBills: 'entry_mode_bills',
  entryModeInvestments: 'entry_mode_investments',
  entryModeAuditSnapshots: 'entry_mode_audit_snapshots',
} as const;

export class BackupService {
  constructor(
    private readonly db: Database,
    private readonly hasher: PasswordHasher,
    private readonly cipher: PinCipher,
  ) {}

  async createZip(input: {
    password: string;
    zipPassword: string;
    includeAttachments: boolean;
    userId: string;
    ipAddress: string | null;
  }): Promise<{ filePath: string; fileName: string }> {
    const owner = await this.db.one<{ passwordHash: string }>(
      `SELECT password_hash AS passwordHash FROM users WHERE singleton_key = N'owner'`,
    );
    if (!owner) throw new DomainError(ErrorCode.AUTH_SETUP_REQUIRED, 'Setup required', 409);
    const valid = await this.hasher.verify(owner.passwordHash, input.password);
    if (!valid)
      throw new DomainError(
        ErrorCode.AUTH_CURRENT_PASSWORD_INVALID,
        'Current password is incorrect',
        401,
      );

    const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
    const fileName = `finance-backup-${stamp}.zip`;
    const dir = path.join(tmpdir(), `mt-backup-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, fileName);
    const counts: Record<string, number> = {};
    const archive = createEncryptedArchive(input.zipPassword);
    const output = createWriteStream(filePath);
    const finished = new Promise<void>((resolve, reject) => {
      output.on('close', () => resolve());
      archive.on('error', reject);
      output.on('error', reject);
    });
    archive.pipe(output);

    for (const [name, table] of Object.entries(TABLES)) {
      const rows = await this.readTable(name as keyof typeof TABLES, table);
      counts[name] = rows.length;
      archive.append(toCsv(rows), { name: `${name}.csv` });
    }
    if (input.includeAttachments) {
      const attachments = await this.db.query<{ storedName: string }>(
        `SELECT stored_name AS storedName FROM attachments`,
      );
      for (const attachment of attachments) {
        const source = path.resolve(process.cwd(), 'data/uploads', attachment.storedName);
        try {
          archive.file(source, { name: `attachments/${attachment.storedName}` });
        } catch {
          // Missing files are skipped; the CSV still lists the row.
        }
      }
    }
    archive.append(
      JSON.stringify(
        {
          schemaVersion: 3,
          createdAt: new Date().toISOString(),
          rowCounts: counts,
          externalBotDatabaseBackupRequired: true,
        },
        null,
        2,
      ),
      { name: 'manifest.json' },
    );
    await archive.finalize();
    await finished;
    await appendAudit(this.db, {
      action: AuditAction.BackupDownload,
      userId: input.userId,
      ipAddress: input.ipAddress,
      metadata: { tables: Object.keys(TABLES).length, attachments: input.includeAttachments },
    });
    return { filePath, fileName };
  }

  removeTemp(filePath: string): void {
    rmSync(path.dirname(filePath), { recursive: true, force: true });
  }

  private async readTable(
    name: keyof typeof TABLES,
    table: string,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      name.startsWith('investment') || name.startsWith('entryMode')
        ? `IF OBJECT_ID(N'dbo.${table}',N'U') IS NOT NULL EXEC(N'SELECT * FROM dbo.${table}')`
        : `SELECT * FROM ${table}`,
    );
    if (name === 'financialOperation')
      return rows.map((row) => {
        const copy = plain(row);
        if (typeof copy.resultJson === 'string') {
          try {
            copy.resultJson = JSON.stringify(removeCachedCodes(JSON.parse(copy.resultJson)));
          } catch {
            // An unreadable replay cache must not leak possible plaintext codes.
            copy.resultJson = null;
          }
        }
        return copy;
      });
    if (name !== 'pin' && name !== 'entryModeStock') return rows.map(plain);
    return rows.map((row) => {
      const copy = plain(row);
      try {
        copy.code = this.cipher.decrypt(String(row.codeCipher), String(row.codeIv));
      } catch {
        copy.code = '';
      }
      delete copy.codeCipher;
      delete copy.codeIv;
      return copy;
    });
  }
}

function removeCachedCodes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(removeCachedCodes);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/code|plain|pin/i.test(key))
      .map(([key, item]) => [key, removeCachedCodes(item)]),
  );
}

function createEncryptedArchive(password: string): Archiver {
  const factory = archiver as unknown as {
    registerFormat: (name: string, module: unknown) => void;
    isRegisteredFormat?: (name: string) => boolean;
  };
  if (!factory.isRegisteredFormat?.('zip-encrypted')) {
    factory.registerFormat('zip-encrypted', archiverZipEncrypted);
  }
  const create = archiver as unknown as (format: string, options: unknown) => Archiver;
  return create('zip-encrypted', {
    zlib: { level: 8 },
    encryptionMethod: 'aes256',
    password,
  });
}

function plain(row: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date) copy[key] = value.toISOString();
    else if (value && typeof value === 'object' && 'toFixed' in value) copy[key] = String(value);
    else copy[key] = value;
  }
  return copy;
}

function toCsv(rows: Record<string, unknown>[]): string {
  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((header) => csvCell(row[header])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function csvCell(value: unknown): string {
  if (value == null) return '';
  let text = String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function readBackup(filePath: string): Buffer {
  return readFileSync(filePath);
}
