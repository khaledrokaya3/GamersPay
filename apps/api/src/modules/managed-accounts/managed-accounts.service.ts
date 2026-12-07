import { randomUUID } from 'node:crypto';
import type { Database } from '../../db/database.js';
import type { PinCipher } from '../inventory/infrastructure/pin-cipher.js';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';
import type { ManagedAccountDto, ManagedAccountInput } from '../../shared/managed-accounts.js';

interface ManagedAccountRow {
  id: string;
  platformType: string;
  email: string;
  passwordCiphertext: string;
  passwordIv: string;
  balance: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class ManagedAccountsService {
  constructor(
    private readonly db: Database,
    private readonly cipher: PinCipher,
  ) {}

  async ensureTable(): Promise<void> {
    await this.db
      .exec(
        `
      IF OBJECT_ID(N'dbo.managed_accounts', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.managed_accounts (
          id uniqueidentifier NOT NULL CONSTRAINT PK_managed_accounts PRIMARY KEY,
          platform_type nvarchar(50) NOT NULL,
          email nvarchar(255) NOT NULL,
          password_ciphertext nvarchar(500) NOT NULL,
          password_iv nvarchar(64) NOT NULL,
          balance nvarchar(100) NULL,
          notes nvarchar(1000) NULL,
          created_at datetime2(3) NOT NULL CONSTRAINT DF_managed_accounts_created DEFAULT SYSUTCDATETIME(),
          updated_at datetime2(3) NOT NULL CONSTRAINT DF_managed_accounts_updated DEFAULT SYSUTCDATETIME()
        );
        CREATE INDEX IX_managed_accounts_platform ON dbo.managed_accounts (platform_type);
        CREATE INDEX IX_managed_accounts_email ON dbo.managed_accounts (email);
      END
    `,
      )
      .catch(() => {});
  }

  async list(): Promise<ManagedAccountDto[]> {
    await this.ensureTable();
    const rows = await this.db.query<ManagedAccountRow>(
      `SELECT id, platform_type AS platformType, email,
              password_ciphertext AS passwordCiphertext, password_iv AS passwordIv,
              balance, notes, created_at AS createdAt, updated_at AS updatedAt
       FROM dbo.managed_accounts
       ORDER BY platform_type ASC, email ASC`,
    );

    return rows.map((r) => {
      let decryptedPassword: string;
      try {
        decryptedPassword = this.cipher.decrypt(r.passwordCiphertext, r.passwordIv);
      } catch {
        decryptedPassword = '***';
      }

      return {
        id: r.id,
        platformType: r.platformType,
        email: r.email,
        password: decryptedPassword,
        balance: r.balance,
        notes: r.notes,
        createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
        updatedAt: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : String(r.updatedAt),
      };
    });
  }

  async create(input: ManagedAccountInput): Promise<ManagedAccountDto> {
    await this.ensureTable();
    const id = randomUUID();
    const encrypted = this.cipher.encrypt(input.password);
    const now = new Date();

    await this.db.exec(
      `INSERT INTO dbo.managed_accounts
         (id, platform_type, email, password_ciphertext, password_iv, balance, notes, created_at, updated_at)
       VALUES
         (@id, @platformType, @email, @cipher, @iv, @balance, @notes, @now, @now)`,
      {
        id,
        platformType: input.platformType.trim(),
        email: input.email.trim(),
        cipher: encrypted.cipher,
        iv: encrypted.iv,
        balance: input.balance?.trim() || null,
        notes: input.notes?.trim() || null,
        now,
      },
    );

    return {
      id,
      platformType: input.platformType.trim(),
      email: input.email.trim(),
      password: input.password,
      balance: input.balance?.trim() || null,
      notes: input.notes?.trim() || null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
  }

  async update(id: string, input: ManagedAccountInput): Promise<ManagedAccountDto> {
    await this.ensureTable();
    const existing = await this.db.one<{ id: string }>(
      `SELECT id FROM dbo.managed_accounts WHERE id = @id`,
      { id },
    );
    if (!existing) {
      throw new DomainError(ErrorCode.NOT_FOUND, 'Managed account not found', 404);
    }

    const encrypted = this.cipher.encrypt(input.password);
    const now = new Date();

    await this.db.exec(
      `UPDATE dbo.managed_accounts
       SET platform_type = @platformType,
           email = @email,
           password_ciphertext = @cipher,
           password_iv = @iv,
           balance = @balance,
           notes = @notes,
           updated_at = @now
       WHERE id = @id`,
      {
        id,
        platformType: input.platformType.trim(),
        email: input.email.trim(),
        cipher: encrypted.cipher,
        iv: encrypted.iv,
        balance: input.balance?.trim() || null,
        notes: input.notes?.trim() || null,
        now,
      },
    );

    return {
      id,
      platformType: input.platformType.trim(),
      email: input.email.trim(),
      password: input.password,
      balance: input.balance?.trim() || null,
      notes: input.notes?.trim() || null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
  }

  async remove(id: string): Promise<void> {
    await this.ensureTable();
    const deleted = await this.db.exec(`DELETE FROM dbo.managed_accounts WHERE id = @id`, { id });
    if (!deleted) {
      throw new DomainError(ErrorCode.NOT_FOUND, 'Managed account not found', 404);
    }
  }
}
