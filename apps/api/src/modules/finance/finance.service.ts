import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  billDueDates,
  debtBalance,
  parseMoney,
  toStorageString,
  type BillFrequency,
  ErrorCode,
} from '../../shared';
import { Database, inList, type Sql } from '../../db/database';
import type { Actor } from '../../shared';
import type { WalletService } from '../wallets/wallet.service';
import { recordOrderReceipt } from '../orders/order-settlement';
import Decimal from 'decimal.js';
import { orderPaymentRefundsSql } from '../orders/order-payment-balances';
import { runFinancialOperation, updateWalletBalance } from './financial-postings';
import { DomainError } from '../../shared-kernel/domain-error';

const UPLOAD_DIR = path.resolve(process.cwd(), 'data/uploads');
const MAX_ATTACHMENT = 5_000_000;

function positiveAmount(value: string): string {
  if (!/^\d+(\.\d{1,4})?$/.test(value)) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Invalid amount precision', 400);
  }
  const amount = parseMoney(value);
  if (amount.lte(0) || amount.gte('100000000000000')) {
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      'Amount must be positive and fit ledger storage',
      400,
    );
  }
  return toStorageString(amount);
}

function entryDate(value: string, allowFuture = false): Date {
  const date = new Date(value);
  const calendarDate = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  const validCalendar =
    Number.isFinite(calendarDate.getTime()) &&
    calendarDate.toISOString().slice(0, 10) === value.slice(0, 10);
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value) ||
    !Number.isFinite(date.getTime()) ||
    !validCalendar ||
    (!allowFuture && date.getTime() > Date.now() + 60_000)
  ) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Invalid or future date', 400);
  }
  return date;
}

async function syncManualEgpIncomeLot(
  tx: Sql,
  input: {
    transactionId: string;
    eligible: boolean;
    amount: string;
    operationId: string;
    date: Date;
    incomeEligible: boolean;
  },
): Promise<void> {
  const lot = await tx.one<{
    id: string;
    units: string;
    allocatedEgp: string;
    incomeEligible: boolean;
  }>(
    `SELECT TOP 1 e.id, CONVERT(varchar(40), e.units) AS units,
            e.income_eligible AS incomeEligible,
            CONVERT(varchar(40), COALESCE((
              SELECT SUM(a.egp_amount) FROM dbo.egp_allocations a
              WHERE a.receipt_entry_id = e.id AND a.reversal_of IS NULL
            ), 0)) AS allocatedEgp
     FROM dbo.wallet_entries e WITH (UPDLOCK, HOLDLOCK)
     WHERE e.transaction_id = @transactionId AND e.kind = N'ManualIncome'
       AND NOT EXISTS (
         SELECT 1 FROM dbo.wallet_entries reversed WHERE reversed.reversal_of = e.id
       )
     ORDER BY e.created_at DESC, e.id DESC`,
    { transactionId: input.transactionId },
  );
  const reservation = lot
    ? await tx.one<{ reservedEgp: string }>(
        `IF OBJECT_ID(N'dbo.investment_egp_reservations', N'U') IS NULL
           SELECT N'0' AS reservedEgp;
         ELSE
           SELECT CONVERT(varchar(40), COALESCE(SUM(reserved_egp), 0)) AS reservedEgp
           FROM dbo.investment_egp_reservations WITH (UPDLOCK, HOLDLOCK)
           WHERE receipt_entry_id = @receiptId`,
        { receiptId: lot.id },
      )
    : null;
  const used = new Decimal(lot?.allocatedEgp ?? 0).plus(reservation?.reservedEgp ?? 0);

  if (
    lot &&
    input.eligible &&
    new Decimal(lot.units).eq(input.amount) &&
    Boolean(lot.incomeEligible) === input.incomeEligible
  ) {
    return;
  }

  if (lot && input.eligible && used.gt(0)) {
    if (
      Boolean(lot.incomeEligible) !== input.incomeEligible ||
      new Decimal(input.amount).lt(used)
    ) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Manual EGP income cannot change eligibility or fall below its allocated amount',
        409,
      );
    }
    await tx.exec(`UPDATE dbo.wallet_entries SET units = @units WHERE id = @id`, {
      id: lot.id,
      units: input.amount,
    });
    return;
  }

  if (lot) {
    if (used.gt(0)) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Manual EGP income cannot be changed after conversion or investment allocation',
        409,
      );
    }
    await tx.exec(
      `INSERT INTO dbo.wallet_entries (
         id, operation_id, effect_key, asset, units, kind,
         transaction_id, reversal_of, income_eligible, created_at
       ) VALUES (
         @id, @operationId, @effectKey, N'EGP', @units, @kind,
         @transactionId, @reversalOf, 0, @createdAt
       )`,
      {
        id: randomUUID(),
        operationId: input.operationId,
        effectKey: 'manual-egp-lot-reversal',
        units: new Decimal(lot.units).negated().toFixed(4),
        kind: 'ManualIncomeReversal',
        transactionId: input.transactionId,
        reversalOf: lot.id,
        createdAt: input.date,
      },
    );
  }

  if (input.eligible) {
    await tx.exec(
      `INSERT INTO dbo.wallet_entries (
         id, operation_id, effect_key, asset, units, kind,
         transaction_id, income_eligible, created_at
       ) VALUES (
         @id, @operationId, @effectKey, N'EGP', @units, @kind,
         @transactionId, @incomeEligible, @createdAt
       )`,
      {
        id: randomUUID(),
        operationId: input.operationId,
        effectKey: 'manual-egp-income-lot',
        units: input.amount,
        kind: 'ManualIncome',
        transactionId: input.transactionId,
        incomeEligible: input.incomeEligible,
        createdAt: input.date,
      },
    );
  }
}

/**
 * Writes the wallet_entries row for a plain (non-lot) EGP wallet movement —
 * manual EGP expenses and manual EGP debt/bill flows. updateWalletBalance
 * alone only moves dbo.wallets, which left wallets.EGP irreconcilable with
 * SUM(wallet_entries.units): every EGP balance change must have its row in
 * the same transaction, mirroring the manual-egp-income-lot insert shape.
 */
async function recordSimpleEgpWalletEntry(
  tx: Sql,
  input: {
    operationId: string;
    effectKey: string;
    kind: string;
    units: Decimal;
    transactionId?: string | null;
    // wallet_entries.created_at is NOT NULL with no default; callers pass
    // the flow's own entry date where the flow has one (mirroring the
    // manual-egp-income-lot insert), otherwise the transaction's now.
    createdAt: Date;
  },
): Promise<void> {
  await tx.exec(
    `INSERT INTO dbo.wallet_entries (
       id, operation_id, effect_key, asset, units, kind,
       transaction_id, income_eligible, created_at
     ) VALUES (
       @id, @operationId, @effectKey, N'EGP', @units, @kind,
       @transactionId, 0, @createdAt
     )`,
    {
      id: randomUUID(),
      operationId: input.operationId,
      effectKey: input.effectKey,
      units: input.units.toFixed(4),
      kind: input.kind,
      transactionId: input.transactionId ?? null,
      createdAt: input.createdAt,
    },
  );
}

export class FinanceService {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Database,
    private readonly wallets: WalletService,
  ) {}

  private async requireFinancialSetup(tx: Sql, date: Date): Promise<void> {
    const state = await tx.one<{ initializedAt: Date | null; cutoverAt: Date }>(
      `SELECT initialized_at AS initializedAt, cutover_at AS cutoverAt FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'`,
    );
    if (!state?.initializedAt)
      throw new DomainError(
        ErrorCode.BOOKKEEPING_SETUP_REQUIRED,
        'Set opening balances before recording money movements',
        409,
      );
    if (date < state.cutoverAt)
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Date cannot precede bookkeeping rollout',
        400,
      );
  }

  onModuleInit(): void {
    void this.ensureBills();
    this.timer = setInterval(() => void this.ensureBills(), 60 * 60 * 1000);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async ensureOther(type: 'income' | 'expense', db: Sql = this.db): Promise<string> {
    const seedKey = `${type}.other`;
    const existing = await db.one<{ id: string; archivedAt: Date | null }>(
      `SELECT id, archived_at AS archivedAt FROM categories WHERE seed_key = @seedKey`,
      { seedKey },
    );
    if (existing) {
      if (existing.archivedAt) {
        await db.exec(
          `UPDATE categories SET archived_at = NULL, name_en = N'Other', name_ar = N'أخرى' WHERE id = @id`,
          { id: existing.id },
        );
      }
      return existing.id;
    }
    const id = randomUUID();
    await db.exec(
      `INSERT INTO categories (id, seed_key, name_ar, name_en, type, color, icon, sort_order)
       VALUES (@id, @seedKey, N'أخرى', N'Other', @type, N'#66756d', N'circle', 90)`,
      { id, seedKey, type },
    );
    return id;
  }

  private async relinkArchivedCategories(): Promise<void> {
    const archived = await this.db.query<{ id: string; type: string }>(
      `SELECT id, type FROM categories
       WHERE archived_at IS NOT NULL AND (seed_key IS NULL OR seed_key NOT IN (N'expense.other', N'income.other'))`,
    );
    for (const category of archived) {
      const otherId = await this.ensureOther(category.type === 'income' ? 'income' : 'expense');
      await this.db.exec(`UPDATE transactions SET category_id = @otherId WHERE category_id = @id`, {
        otherId,
        id: category.id,
      });
      await this.db.exec(`UPDATE bill_rules SET category_id = @otherId WHERE category_id = @id`, {
        otherId,
        id: category.id,
      });
    }
  }

  async listCategories() {
    await this.ensureOther('expense');
    await this.ensureOther('income');
    await this.relinkArchivedCategories();
    const categories = await this.db.query<{
      id: string;
      nameAr: string;
      nameEn: string;
      icon: string;
      color: string;
      type: string;
      sortOrder: number;
      seedKey: string | null;
    }>(
      `SELECT c.id, c.seed_key AS seedKey, c.name_ar AS nameAr, c.name_en AS nameEn, c.icon, c.color, c.type, c.sort_order AS sortOrder
       FROM categories c
       WHERE c.archived_at IS NULL
       ORDER BY c.type, c.sort_order`,
    );
    return categories;
  }

  async createCategory(input: {
    nameAr: string;
    nameEn: string;
    type: 'income' | 'expense';
    color: string;
    icon: string;
  }) {
    const id = randomUUID();
    await this.db.exec(
      `INSERT INTO categories (id, seed_key, name_ar, name_en, type, color, icon)
       VALUES (@id, @seedKey, @nameAr, @nameEn, @type, @color, @icon)`,
      {
        id,
        seedKey: `custom.${id}`,
        nameAr: input.nameAr.trim() || input.nameEn.trim(),
        nameEn: input.nameEn.trim() || input.nameAr.trim(),
        type: input.type,
        color: input.color,
        icon: input.icon,
      },
    );
    return { id };
  }

  async updateCategory(
    id: string,
    input: { nameAr?: string; nameEn?: string; color?: string; icon?: string },
  ) {
    const current = await this.db.one<{
      nameAr: string;
      nameEn: string;
      color: string;
      icon: string;
      seedKey: string | null;
      archivedAt: Date | null;
    }>(
      `SELECT name_ar AS nameAr, name_en AS nameEn, color, icon, seed_key AS seedKey, archived_at AS archivedAt FROM categories WHERE id = @id`,
      { id },
    );
    if (!current || current.archivedAt)
      throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
    if (current.seedKey === 'expense.other' || current.seedKey === 'income.other') {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400);
    }
    await this.db.exec(
      `UPDATE categories SET name_ar = @nameAr, name_en = @nameEn, color = @color, icon = @icon WHERE id = @id`,
      {
        id,
        nameAr: input.nameAr?.trim() || current.nameAr,
        nameEn: input.nameEn?.trim() || current.nameEn,
        color: input.color ?? current.color,
        icon: input.icon ?? current.icon,
      },
    );
    return { id };
  }

  async archiveCategory(id: string) {
    const category = await this.db.one<{ type: string; seedKey: string | null }>(
      `SELECT type, seed_key AS seedKey FROM categories WHERE id = @id AND archived_at IS NULL`,
      { id },
    );
    if (!category) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
    if (category.seedKey === 'expense.other' || category.seedKey === 'income.other') {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400);
    }
    const otherId = await this.ensureOther(category.type === 'income' ? 'income' : 'expense');
    if (otherId) {
      await this.db.exec(`UPDATE transactions SET category_id = @otherId WHERE category_id = @id`, {
        otherId,
        id,
      });
      await this.db.exec(`UPDATE bill_rules SET category_id = @otherId WHERE category_id = @id`, {
        otherId,
        id,
      });
    }
    await this.db.exec(`UPDATE categories SET archived_at = SYSUTCDATETIME() WHERE id = @id`, {
      id,
    });
  }

  listTransactions() {
    return this.transactions(`WHERE t.voided_at IS NULL`);
  }

  async createTransaction(
    input: {
      type: 'income' | 'expense';
      amount: string;
      currency?: 'USD' | 'EGP';
      date?: string;
      categoryId: string;
      note?: string | null;
      contactId?: string | null;
      contactName?: string | null;
      isPersonal?: boolean;
      operationId?: string;
    },
    _actor?: Actor,
  ) {
    const operationId = input.operationId || randomUUID();
    const amount = positiveAmount(input.amount);
    const currency = input.currency ?? 'USD';
    const date = entryDate(input.date || new Date().toISOString());
    const isPersonal = input.isPersonal ? 1 : 0;
    const profitEligible = isPersonal ? 0 : 1;
    const result = await this.db.transaction((tx) =>
      runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'ManualTransactionCreate',
          canonicalPayload: input,
        },
        async () => {
          await this.requireFinancialSetup(tx, date);
          const id = randomUUID();
          await tx.exec(
            `INSERT INTO transactions (
         id, currency, type, amount, date, category_id,
         note, contact_id, contact_name, source_kind,
         accounting_version, profit_eligible, operation_id, effect_key, is_personal
       ) VALUES (
         @id, @currency, @type, @amount, @date, @categoryId,
         @note, @contactId, @contactName, N'Manual',
         2, @profitEligible, @operationId, @effectKey, @isPersonal
       )`,
            {
              id,
              currency,
              type: input.type,
              amount,
              date,
              categoryId: input.categoryId,
              note: input.note?.trim() || null,
              contactId: input.contactId ?? null,
              contactName: input.contactName?.trim() || null,
              operationId,
              effectKey: `manual-${id}`,
              isPersonal,
              profitEligible,
            },
          );
          const delta =
            input.type === 'income' ? new Decimal(amount) : new Decimal(amount).negated();
          await updateWalletBalance(tx, currency, delta);
          if (currency === 'EGP' && input.type === 'income') {
            await syncManualEgpIncomeLot(tx, {
              transactionId: id,
              eligible: true,
              amount,
              operationId,
              date,
              incomeEligible: Boolean(profitEligible),
            });
          }
          if (currency === 'EGP' && input.type === 'expense') {
            await recordSimpleEgpWalletEntry(tx, {
              operationId,
              effectKey: 'manual-egp-expense',
              kind: 'ManualExpense',
              units: new Decimal(amount).negated(),
              transactionId: id,
              createdAt: date,
            });
          }
          return { id };
        },
      ),
    );
    const rows = await this.transactions(`WHERE t.id = @id`, { id: result.id });
    return rows[0];
  }

  async updateTransaction(
    id: string,
    input: {
      type?: 'income' | 'expense';
      amount?: string;
      currency?: 'USD' | 'EGP';
      date?: string;
      categoryId?: string;
      note?: string | null;
      isPersonal?: boolean;
      operationId?: string;
    },
  ) {
    const operationId = input.operationId || randomUUID();
    const result = await this.db.transaction((tx) =>
      runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'ManualTransactionUpdate',
          canonicalPayload: { id, ...input },
        },
        async () => {
          const current = await tx.one<{
            type: string;
            amount: string;
            currency: 'USD' | 'CNY' | 'EGP';
            date: Date;
            categoryId: string;
            note: string | null;
            voidedAt: Date | null;
            sourceKind: string;
            accountingVersion: number;
            debtLinked: boolean;
            isPersonal: boolean | number;
          }>(
            `SELECT type, CONVERT(varchar(40), amount) AS amount, ISNULL(currency, N'USD') AS currency, date, category_id AS categoryId,
              note, voided_at AS voidedAt, ISNULL(source_kind, N'Manual') AS sourceKind,
              accounting_version AS accountingVersion,
              CASE WHEN t.source_id IS NOT NULL THEN 1 ELSE 0 END AS debtLinked,
              ISNULL(t.is_personal, 0) AS isPersonal
       FROM transactions t WITH (UPDLOCK, ROWLOCK) WHERE id = @id`,
            { id },
          );
          if (!current || current.voidedAt)
            throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);

          if (current.sourceKind !== 'Manual' || current.debtLinked) {
            throw new DomainError(
              ErrorCode.GENERATED_TRANSACTION_IMMUTABLE,
              'Generated transactions cannot be edited directly',
              403,
            );
          }

          if (input.date && new Date(input.date).getTime() !== new Date(current.date).getTime()) {
            if (current.accountingVersion !== 2) {
              const state = await tx.one<{ cutoverAt: Date }>(
                `SELECT cutover_at AS cutoverAt FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'`,
              );
              if (state && new Date(input.date) >= state.cutoverAt) {
                throw new DomainError(
                  ErrorCode.VALIDATION_ERROR,
                  'Legacy transaction dates must remain before bookkeeping rollout',
                  400,
                );
              }
            }
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Transaction date is immutable and cannot be edited',
              400,
            );
          }

          // Transaction date is immutable per user specification
          const date = current.date;
          if (current.accountingVersion === 2) await this.requireFinancialSetup(tx, date);

          const isPersonal =
            input.isPersonal !== undefined
              ? input.isPersonal
                ? 1
                : 0
              : current.isPersonal
                ? 1
                : 0;
          const profitEligible = isPersonal ? 0 : 1;

          const nextType = input.type ?? current.type;
          const nextAmount =
            input.amount !== undefined ? positiveAmount(input.amount) : current.amount;
          const nextCurrency = input.currency ?? current.currency;

          if (
            (current.currency === 'EGP' && current.type === 'income') ||
            (nextCurrency === 'EGP' && nextType === 'income')
          ) {
            await syncManualEgpIncomeLot(tx, {
              transactionId: id,
              eligible: nextCurrency === 'EGP' && nextType === 'income',
              amount: nextAmount,
              operationId,
              date: current.date,
              incomeEligible: Boolean(profitEligible),
            });
          }

          // Plain EGP expenses carry their own wallet_entries row (income is
          // lot-tracked above and never double-posted): reverse the old
          // expense effect, then post the new one, in step with the balance
          // revert/apply below.
          if (current.currency === 'EGP' && current.type === 'expense') {
            await recordSimpleEgpWalletEntry(tx, {
              operationId,
              effectKey: 'manual-egp-expense-reversal',
              kind: 'ManualExpenseReversal',
              units: new Decimal(current.amount),
              transactionId: id,
              createdAt: date,
            });
          }
          if (nextCurrency === 'EGP' && nextType === 'expense') {
            await recordSimpleEgpWalletEntry(tx, {
              operationId,
              effectKey: 'manual-egp-expense',
              kind: 'ManualExpense',
              units: new Decimal(nextAmount).negated(),
              transactionId: id,
              createdAt: date,
            });
          }

          await tx.exec(
            `UPDATE transactions SET type = @type, amount = @amount, currency = @currency, category_id = @categoryId, note = @note, is_personal = @isPersonal, profit_eligible = @profitEligible WHERE id = @id`,
            {
              id,
              type: nextType,
              amount: nextAmount,
              currency: nextCurrency,
              categoryId: input.categoryId ?? current.categoryId,
              note: input.note === undefined ? current.note : input.note?.trim() || null,
              isPersonal,
              profitEligible,
            },
          );
          // Revert old delta from current.currency
          const oldDelta =
            current.type === 'income'
              ? new Decimal(current.amount).negated()
              : new Decimal(current.amount);
          await updateWalletBalance(tx, current.currency, oldDelta);

          // Apply new delta to nextCurrency
          const newDelta =
            nextType === 'income' ? new Decimal(nextAmount) : new Decimal(nextAmount).negated();
          await updateWalletBalance(tx, nextCurrency, newDelta);

          return { id };
        },
      ),
    );
    return (await this.transactions(`WHERE t.id = @id`, { id: result.id }))[0];
  }

  async voidTransaction(id: string, operationId: string = randomUUID()) {
    return this.db.transaction((tx) =>
      runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'ManualTransactionVoid',
          canonicalPayload: { id },
        },
        async () => {
          const current = await tx.one<{
            voidedAt: Date | null;
            type: 'income' | 'expense';
            amount: string;
            currency: 'USD' | 'CNY' | 'EGP';
            sourceKind: string;
            debtLinked: boolean;
          }>(
            `SELECT voided_at AS voidedAt, type, CONVERT(varchar(40), amount) AS amount,
              ISNULL(currency, N'USD') AS currency, ISNULL(source_kind, N'Manual') AS sourceKind,
              CASE WHEN t.source_id IS NOT NULL THEN 1 ELSE 0 END AS debtLinked
       FROM transactions t WITH (UPDLOCK, ROWLOCK) WHERE id = @id`,
            { id },
          );
          if (!current) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);

          if (current.sourceKind !== 'Manual' || current.debtLinked) {
            throw new DomainError(
              ErrorCode.GENERATED_TRANSACTION_IMMUTABLE,
              'Generated transactions cannot be voided directly',
              403,
            );
          }

          if (!current.voidedAt) {
            if (current.currency === 'EGP' && current.type === 'income') {
              await syncManualEgpIncomeLot(tx, {
                transactionId: id,
                eligible: false,
                amount: current.amount,
                operationId,
                date: new Date(),
                incomeEligible: false,
              });
            }
            if (current.currency === 'EGP' && current.type === 'expense') {
              await recordSimpleEgpWalletEntry(tx, {
                operationId,
                effectKey: 'manual-egp-expense-reversal',
                kind: 'ManualExpenseReversal',
                units: new Decimal(current.amount),
                transactionId: id,
                createdAt: new Date(),
              });
            }
            await tx.exec(`UPDATE transactions SET voided_at = SYSUTCDATETIME() WHERE id = @id`, {
              id,
            });
            const revDelta =
              current.type === 'income'
                ? new Decimal(current.amount).negated()
                : new Decimal(current.amount);
            await updateWalletBalance(tx, current.currency, revDelta);
          }
          return { id };
        },
      ),
    );
  }

  async addAttachment(
    transactionId: string,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
  ) {
    if (file.size > MAX_ATTACHMENT) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
        { path: 'file', code: 'too_large' },
      ]);
    }
    const mime = sniff(file.buffer);
    if (!mime) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
        { path: 'file', code: 'type' },
      ]);
    }
    mkdirSync(UPLOAD_DIR, { recursive: true });
    const storedName = `${randomUUID()}${extension(mime)}`;
    writeFileSync(path.join(UPLOAD_DIR, storedName), file.buffer);
    const id = randomUUID();
    await this.db.exec(
      `INSERT INTO attachments (id, transaction_id, file_name, stored_name, mime_type, size_bytes)
       VALUES (@id, @transactionId, @fileName, @storedName, @mimeType, @sizeBytes)`,
      {
        id,
        transactionId,
        fileName: file.originalname.slice(0, 255),
        storedName,
        mimeType: mime,
        sizeBytes: file.size,
      },
    );
    return { id, storedName };
  }

  async openAttachment(id: string) {
    const row = await this.db.one<{ mimeType: string; fileName: string; storedName: string }>(
      `SELECT mime_type AS mimeType, file_name AS fileName, stored_name AS storedName FROM attachments WHERE id = @id`,
      { id },
    );
    if (!row) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
    return {
      mimeType: row.mimeType,
      fileName: row.fileName,
      stream: createReadStream(path.join(UPLOAD_DIR, row.storedName)),
    };
  }

  async listDebts() {
    const debts = await this.db.query<{
      id: string;
      direction: string;
      personName: string;
      contactId: string | null;
      principal: string;
      currency: 'USD' | 'CNY' | 'EGP';
      date: Date;
      dueDate: Date | null;
      notes: string | null;
      orderId: string | null;
      orderNumber: number | null;
      status: string;
      isPersonal: boolean | number;
    }>(
      `SELECT d.id, d.direction, d.person_name AS personName, d.contact_id AS contactId,
              CONVERT(varchar(40), d.principal) AS principal,
              ISNULL(d.currency, N'USD') AS currency,
              d.date, d.due_date AS dueDate, d.notes,
              d.order_id AS orderId, o.number AS orderNumber, d.status,
              ISNULL(d.is_personal, 0) AS isPersonal
       FROM debts d LEFT JOIN orders o ON o.id = d.order_id
       WHERE d.archived_at IS NULL ORDER BY d.date DESC`,
    );
    const payments = await this.paymentsFor(debts.map((debt) => debt.id));
    return debts.map((debt) => {
      const own = payments.filter((payment) => payment.debtId === debt.id);
      const balance = debtBalance(
        debt.principal,
        own.map((payment) => payment.amount),
      );
      return {
        ...debt,
        currency: debt.currency,
        date: debt.date.toISOString(),
        dueDate: debt.dueDate?.toISOString() ?? null,
        isPersonal: Boolean(debt.isPersonal),
        status:
          debt.status === 'Cancelled'
            ? 'Cancelled'
            : debt.status === 'WrittenOff'
              ? 'WrittenOff'
              : balance.status,
        paid: balance.paid,
        remaining: balance.remaining,
        payments: own.map((payment) => ({ ...payment, date: payment.date.toISOString() })),
      };
    });
  }

  async createDebt(
    input: {
      direction: 'Lent' | 'Borrowed';
      personName?: string | null;
      contactId?: string | null;
      saveContact?: boolean;
      principal: string;
      currency?: 'USD' | 'CNY' | 'EGP';
      date?: string;
      dueDate?: string | null;
      notes?: string | null;
      isPersonal?: boolean;
      operationId?: string;
    },
    _actor?: Actor,
  ) {
    const id = randomUUID();
    const principal = positiveAmount(input.principal);
    const date = entryDate(input.date || new Date().toISOString());
    const dueDate = input.dueDate ? entryDate(input.dueDate, true) : null;
    const currency = input.currency ?? 'USD';
    const isPersonal = input.isPersonal ? 1 : 0;
    const operationId = input.operationId || randomUUID();

    return this.db.transaction((tx) =>
      runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'ManualDebtCreate',
          canonicalPayload: input,
        },
        async () => {
          await this.requireFinancialSetup(tx, date);
          let contactId = input.contactId ?? null;
          let personName = input.personName?.trim() || null;
          if (contactId) {
            const contact = await tx.one<{ name: string }>(
              `SELECT name FROM contacts WHERE id = @id AND archived_at IS NULL`,
              { id: contactId },
            );
            if (!contact) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
            personName = contact.name;
          } else if (personName && input.saveContact) {
            contactId = randomUUID();
            await tx.exec(
              `INSERT INTO contacts (id, type, name, updated_at) VALUES (@id, N'Person', @name, SYSUTCDATETIME())`,
              { id: contactId, name: personName },
            );
          }
          if (!personName) {
            throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
              { path: 'personName', code: 'required' },
            ]);
          }
          await tx.exec(
            `INSERT INTO debts (id, direction, person_name, contact_id, principal, currency, date, due_date, notes, status, is_personal)
         VALUES (@id, @direction, @personName, @contactId, @principal, @currency, @date, @dueDate, @notes, N'Open', @isPersonal)`,
            {
              id,
              direction: input.direction,
              personName,
              contactId,
              principal,
              currency,
              date,
              dueDate,
              notes: input.notes?.trim() || null,
              isPersonal,
            },
          );

          await this.insertDebtTransaction(tx, {
            direction: input.direction,
            amount: principal,
            date,
            note: input.notes?.trim() || `Debt ${input.direction}`,
            contactId,
            contactName: personName,
            phase: 'principal',
            debtId: id,
            operationId,
            currency,
            isPersonal: Boolean(input.isPersonal),
          });
          return { id };
        },
      ),
    );
  }

  async addDebtPayment(
    debtId: string,
    input: { amount: string; date?: string; note?: string | null; operationId?: string },
    actor: Actor,
  ) {
    const parsedAmount = parseMoney(positiveAmount(input.amount));
    const paymentDate = entryDate(input.date || new Date().toISOString());
    const debt = await this.db.one<{
      id: string;
      orderId: string | null;
      principal: string;
      status: string;
      direction: 'Lent' | 'Borrowed';
      currency: 'USD' | 'CNY' | 'EGP';
      contactId: string | null;
      personName: string;
    }>(
      `SELECT id, order_id AS orderId, CONVERT(varchar(40), principal) AS principal,
              status, direction, ISNULL(currency, N'USD') AS currency,
              contact_id AS contactId, person_name AS personName
       FROM debts WHERE id = @id`,
      { id: debtId },
    );
    if (!debt) throw new DomainError(ErrorCode.NOT_FOUND, 'Debt not found', 404);

    const operationId = input.operationId || randomUUID();

    // If order-linked, delegate to recordOrderReceipt
    if (debt.orderId) {
      return this.db.transaction(async (tx) => {
        return runFinancialOperation(
          tx,
          {
            operationId,
            kind: 'OrderPayment',
            canonicalPayload: {
              orderId: debt.orderId!,
              amount: input.amount,
              date: input.date,
              note: input.note ?? null,
            },
          },
          async () => {
            return recordOrderReceipt(tx, this.wallets, {
              operationId,
              orderId: debt.orderId!,
              amount: input.amount,
              date: paymentDate,
              note: input.note,
              initial: false,
              actor,
            });
          },
        );
      });
    }

    return this.db.transaction(async (tx) => {
      return runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'DebtPayment',
          canonicalPayload: {
            debtId,
            amount: input.amount,
            date: input.date,
            note: input.note ?? null,
          },
        },
        async () => {
          await this.requireFinancialSetup(tx, paymentDate);
          const locked = await tx.one<{
            principal: string;
            status: string;
            archivedAt: Date | null;
            direction: 'Lent' | 'Borrowed';
            currency: 'USD' | 'CNY' | 'EGP';
            contactId: string | null;
            personName: string;
            isPersonal: boolean | number;
          }>(
            `SELECT CONVERT(varchar(40), principal) AS principal, status, archived_at AS archivedAt, direction,
                    ISNULL(currency, N'USD') AS currency, contact_id AS contactId, person_name AS personName,
                    ISNULL(is_personal, 0) AS isPersonal
             FROM debts WITH (UPDLOCK, ROWLOCK) WHERE id = @id`,
            { id: debtId },
          );
          if (!locked || locked.archivedAt)
            throw new DomainError(ErrorCode.NOT_FOUND, 'Debt not found', 404);
          if (['Cancelled', 'WrittenOff', 'Settled'].includes(locked.status))
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Debt cannot accept payments in its current status',
              400,
            );
          const previous = await this.paymentsFor([debtId], tx);
          const currentRemaining = debtBalance(
            locked?.principal ?? debt.principal,
            previous.map((payment) => payment.amount),
          ).remaining;

          if (parsedAmount.greaterThan(parseMoney(currentRemaining))) {
            throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
              { path: 'amount', code: 'too_large' },
            ]);
          }

          const paymentId = randomUUID();
          const amount = toStorageString(parsedAmount);

          await tx.exec(
            `INSERT INTO debt_payments (id, debt_id, amount, date, note) VALUES (@id, @debtId, @amount, @date, @note)`,
            {
              id: paymentId,
              debtId,
              amount,
              date: paymentDate,
              note: input.note?.trim() || null,
            },
          );

          const balance = debtBalance(locked?.principal ?? debt.principal, [
            ...previous.map((p) => p.amount),
            amount,
          ]);

          await tx.exec(`UPDATE debts SET status = @status WHERE id = @id`, {
            id: debtId,
            status: balance.status,
          });

          await this.insertDebtTransaction(tx, {
            direction: locked.direction,
            amount,
            date: paymentDate,
            note: input.note?.trim() || 'Debt payment',
            contactId: locked.contactId,
            contactName: locked.personName,
            phase: 'payment',
            debtId,
            sourceId: paymentId,
            operationId,
            currency: locked.currency,
            isPersonal: Boolean(locked.isPersonal),
          });

          return balance;
        },
      );
    });
  }

  async updateDebt(
    id: string,
    input: {
      direction?: 'Lent' | 'Borrowed';
      personName?: string;
      principal?: string;
      currency?: 'USD' | 'CNY' | 'EGP';
      date?: string;
      dueDate?: string | null;
      notes?: string | null;
      isPersonal?: boolean;
      operationId?: string;
    },
  ) {
    const operationId = input.operationId || randomUUID();
    return this.db.transaction((tx) =>
      runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'DebtUpdate',
          canonicalPayload: { id, ...input },
        },
        async () => {
          const link = await tx.one<{ orderId: string | null }>(
            `SELECT order_id AS orderId FROM debts WHERE id = @id`,
            { id },
          );
          if (link?.orderId)
            await tx.one(`SELECT id FROM orders WITH (UPDLOCK, ROWLOCK) WHERE id = @id`, {
              id: link.orderId,
            });
          const current = await tx.one<{
            direction: string;
            personName: string;
            principal: string;
            currency: string;
            date: Date;
            dueDate: Date | null;
            notes: string | null;
            archivedAt: Date | null;
            orderId: string | null;
            status: string;
            isPersonal: boolean | number;
          }>(
            `SELECT direction, person_name AS personName, CONVERT(varchar(40), principal) AS principal,
              ISNULL(currency, N'USD') AS currency,
              date, due_date AS dueDate, notes, archived_at AS archivedAt, order_id AS orderId, status,
              ISNULL(is_personal, 0) AS isPersonal
       FROM debts WITH (UPDLOCK, ROWLOCK) WHERE id = @id`,
            { id },
          );
          if (!current || current.archivedAt) {
            throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
          }
          if (current.status === 'Cancelled')
            throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Cancelled debt is read-only', 400);
          if (input.currency !== undefined && input.currency !== current.currency)
            throw new DomainError(ErrorCode.CURRENCY_MISMATCH, 'Debt currency is immutable', 400);

          if (current.orderId) {
            if (
              input.principal !== undefined ||
              input.direction !== undefined ||
              input.currency !== undefined ||
              input.date !== undefined
            ) {
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Cannot edit principal, direction, or currency of an order-linked debt',
                400,
              );
            }
          }

          const paymentCount = await tx.one<{ count: number }>(
            `SELECT COUNT(*) AS count FROM debt_payments WHERE debt_id = @id`,
            { id },
          );
          if ((paymentCount?.count ?? 0) > 0) {
            if (
              (input.principal !== undefined &&
                positiveAmount(input.principal) !== current.principal) ||
              (input.direction !== undefined && input.direction !== current.direction) ||
              (input.currency !== undefined && input.currency !== current.currency)
            ) {
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Cannot edit principal, direction, or currency of a debt with recorded payments',
                400,
              );
            }
          }

          const newPrincipal =
            input.principal !== undefined ? positiveAmount(input.principal) : current.principal;
          const newDirection = input.direction ?? current.direction;
          const newCurrency = input.currency ?? current.currency;
          // Debt date is immutable per user specification
          const newDate = current.date;
          if (input.principal || input.direction) await this.requireFinancialSetup(tx, newDate);

          const isPersonal =
            input.isPersonal !== undefined
              ? input.isPersonal
                ? 1
                : 0
              : current.isPersonal
                ? 1
                : 0;

          await tx.exec(
            `UPDATE debts
         SET direction = @direction, person_name = @personName, principal = @principal,
             currency = @currency, date = @date, due_date = @dueDate, notes = @notes,
             is_personal = @isPersonal
         WHERE id = @id`,
            {
              id,
              direction: newDirection,
              personName: input.personName?.trim() || current.personName,
              principal: newPrincipal,
              currency: newCurrency,
              date: newDate,
              dueDate:
                input.dueDate === undefined
                  ? current.dueDate
                  : input.dueDate
                    ? entryDate(input.dueDate, true)
                    : null,
              notes: input.notes === undefined ? current.notes : input.notes?.trim() || null,
              isPersonal,
            },
          );

          // Update linked transaction if manual debt has no payments or isPersonal changed
          if (!current.orderId && (paymentCount?.count ?? 0) === 0) {
            const type = newDirection === 'Lent' ? 'expense' : 'income';
            const categoryId = await this.ensureOther(type, tx);
            await tx.exec(
              `UPDATE transactions
           SET type = @type, amount = @amount, category_id = @categoryId,
               contact_name = @contactName, is_personal = @isPersonal
           WHERE source_id = @id AND source_kind IN (N'Manual', N'ManualDebtPrincipal') AND voided_at IS NULL`,
              {
                id,
                type,
                amount: newPrincipal,
                categoryId,
                contactName: input.personName?.trim() || current.personName,
                isPersonal,
              },
            );
            const oldType = current.direction === 'Lent' ? 'expense' : 'income';
            const oldDelta =
              oldType === 'income'
                ? new Decimal(current.principal)
                : new Decimal(current.principal).negated();
            const newDelta =
              type === 'income' ? new Decimal(newPrincipal) : new Decimal(newPrincipal).negated();
            const netDelta = newDelta.minus(oldDelta);
            if (!netDelta.isZero()) {
              await updateWalletBalance(
                tx,
                current.currency as 'USD' | 'EGP' | 'CNY' | 'HUAWEI',
                netDelta,
              );
              if (current.currency === 'EGP') {
                const principalTx = await tx.one<{ id: string }>(
                  `SELECT TOP 1 id FROM transactions
                   WHERE source_id = @id AND source_kind IN (N'Manual', N'ManualDebtPrincipal') AND voided_at IS NULL
                   ORDER BY id`,
                  { id },
                );
                await recordSimpleEgpWalletEntry(tx, {
                  operationId,
                  effectKey: `debt-principal-edit-${id}`,
                  kind: 'ManualDebtPrincipal',
                  units: netDelta,
                  transactionId: principalTx?.id ?? null,
                  createdAt: newDate,
                });
              }
            }
          } else if (input.isPersonal !== undefined) {
            await tx.exec(
              `UPDATE transactions
               SET is_personal = @isPersonal
               WHERE source_id = @id AND source_kind IN (N'Manual', N'ManualDebtPrincipal') AND voided_at IS NULL`,
              { id, isPersonal },
            );
          }
          return { id };
        },
      ),
    );
  }

  async archiveDebt(id: string) {
    return this.changeManualDebtState(id, true);
  }

  async writeOff(debtId: string) {
    return this.changeManualDebtState(debtId, false);
  }

  private async changeManualDebtState(id: string, archive: boolean) {
    return this.db.transaction(async (tx) => {
      const debt = await tx.one<{ orderId: string | null; status: string }>(
        `SELECT order_id AS orderId, status FROM debts WITH (UPDLOCK, ROWLOCK) WHERE id = @id`,
        { id },
      );
      if (!debt) throw new DomainError(ErrorCode.NOT_FOUND, 'Debt not found', 404);
      if (debt.orderId || debt.status === 'Cancelled')
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'Use the linked order to change this debt',
          400,
        );
      if (archive) {
        const rows = await tx.query<{
          id: string;
          type: string;
          amount: string;
          currency: 'USD' | 'CNY' | 'EGP';
          sourceKind: string;
        }>(
          `SELECT id, type, CONVERT(varchar(40), amount) AS amount, ISNULL(currency, N'USD') AS currency,
                  source_kind AS sourceKind
           FROM transactions
           WHERE voided_at IS NULL AND (
             (source_kind = N'ManualDebtPrincipal' AND source_id = @id) OR
             (source_kind = N'ManualDebtPayment' AND source_id IN (SELECT id FROM debt_payments WHERE debt_id = @id))
           )`,
          { id },
        );
        await tx.exec(
          `UPDATE debts SET status = N'Cancelled', archived_at = SYSUTCDATETIME() WHERE id = @id`,
          { id },
        );
        await tx.exec(
          `UPDATE transactions
           SET voided_at = SYSUTCDATETIME(), profit_eligible = 0
           WHERE source_kind = N'ManualDebtPrincipal' AND source_id = @id AND voided_at IS NULL`,
          { id },
        );
        await tx.exec(
          `UPDATE transactions
           SET voided_at = SYSUTCDATETIME(), profit_eligible = 0
           WHERE source_kind = N'ManualDebtPayment'
             AND source_id IN (SELECT id FROM debt_payments WHERE debt_id = @id)
             AND voided_at IS NULL`,
          { id },
        );
        const cancelOperationId = randomUUID();
        for (const row of rows) {
          const revDelta =
            row.type === 'income' ? new Decimal(row.amount).negated() : new Decimal(row.amount);
          await updateWalletBalance(tx, row.currency, revDelta);
          if (row.currency === 'EGP') {
            await recordSimpleEgpWalletEntry(tx, {
              operationId: cancelOperationId,
              effectKey: `debt-cancel-${row.id}`,
              kind: row.sourceKind,
              units: revDelta,
              transactionId: row.id,
              createdAt: new Date(),
            });
          }
        }
      } else {
        await tx.exec(`UPDATE debts SET status = N'WrittenOff' WHERE id = @id`, { id });
      }
      return { id };
    });
  }

  async listBills() {
    await this.ensureBills();
    const rows = await this.db.query<{
      id: string;
      dueDate: Date;
      amount: string;
      currency: 'USD' | 'EGP';
      status: string;
      ruleName: string;
      categoryName: string;
      isPersonal: boolean | number;
    }>(
      `SELECT o.id, o.due_date AS dueDate, CONVERT(varchar(40), o.amount) AS amount,
              ISNULL(o.currency, N'USD') AS currency, o.status,
              r.name AS ruleName, c.name_en AS categoryName,
              ISNULL(o.is_personal, 0) AS isPersonal
       FROM bill_occurrences o
       JOIN bill_rules r ON r.id = o.rule_id
       JOIN categories c ON c.id = r.category_id
       WHERE o.status IN (N'Pending', N'Overdue') OR o.id IN (
         SELECT TOP 200 id FROM bill_occurrences WHERE status IN (N'Paid', N'Skipped')
         ORDER BY due_date DESC, id DESC
       )
       ORDER BY CASE WHEN o.status IN (N'Pending', N'Overdue') THEN 0 ELSE 1 END,
         o.due_date, o.id`,
    );
    return rows.map((r) => ({
      ...r,
      isPersonal: Boolean(r.isPersonal),
    }));
  }

  async listRules() {
    const rows = await this.db.query<{
      id: string;
      name: string;
      amount: string;
      currency: 'USD' | 'EGP';
      amountIsEstimate: boolean;
      categoryId: string;
      frequency: string;
      interval: number;
      startDate: Date;
      endDate: Date | null;
      reminderDaysBefore: number;
      autoCreate: boolean;
      isPersonal: boolean | number;
    }>(
      `SELECT id, name, CONVERT(varchar(40), amount) AS amount,
              ISNULL(currency, N'USD') AS currency,
              amount_is_estimate AS amountIsEstimate, category_id AS categoryId,
              frequency, interval, start_date AS startDate, end_date AS endDate, reminder_days_before AS reminderDaysBefore, auto_create AS autoCreate,
              ISNULL(is_personal, 0) AS isPersonal
       FROM bill_rules WHERE active = 1 ORDER BY name`,
    );
    return rows.map((r) => ({
      ...r,
      isPersonal: Boolean(r.isPersonal),
    }));
  }

  async createRule(input: {
    name: string;
    amount: string;
    currency?: 'USD' | 'EGP';
    amountIsEstimate: boolean;
    categoryId: string;
    frequency: BillFrequency;
    interval: number;
    startDate: string;
    endDate?: string | null;
    reminderDaysBefore: number;
    autoCreate: boolean;
    isPersonal?: boolean;
  }) {
    const id = randomUUID();
    const isPersonal = input.isPersonal ? 1 : 0;
    const currency = input.currency ?? 'USD';
    await this.db.exec(
      `INSERT INTO bill_rules (id, name, amount, currency, amount_is_estimate, category_id, frequency, interval, start_date, end_date, reminder_days_before, auto_create, is_personal)
       VALUES (@id, @name, @amount, @currency, @amountIsEstimate, @categoryId, @frequency, @interval, @startDate, @endDate, @reminderDaysBefore, @autoCreate, @isPersonal)`,
      {
        id,
        name: input.name.trim(),
        amount: toStorageString(parseMoney(input.amount)),
        currency,
        amountIsEstimate: input.amountIsEstimate,
        categoryId: input.categoryId,
        frequency: input.frequency,
        interval: input.interval,
        startDate: new Date(`${input.startDate}T00:00:00.000Z`),
        endDate: input.endDate ? new Date(`${input.endDate}T00:00:00.000Z`) : null,
        reminderDaysBefore: input.reminderDaysBefore,
        autoCreate: input.autoCreate,
        isPersonal,
      },
    );
    await this.ensureBills();
    return { id };
  }

  async updateRule(
    id: string,
    input: {
      name?: string;
      amount?: string;
      currency?: 'USD' | 'EGP';
      frequency?: BillFrequency;
      categoryId?: string;
      startDate?: string;
      isPersonal?: boolean;
    },
  ) {
    return this.db.transaction(async (tx) => {
      const current = await tx.one<{
        name: string;
        amount: string;
        currency: 'USD' | 'EGP';
        frequency: string;
        categoryId: string;
        startDate: Date;
        active: boolean;
        isPersonal: boolean | number;
      }>(
        `SELECT name, CONVERT(varchar(40), amount) AS amount, ISNULL(currency, N'USD') AS currency, frequency, category_id AS categoryId, start_date AS startDate, active,
                ISNULL(is_personal, 0) AS isPersonal
       FROM bill_rules WITH (UPDLOCK, HOLDLOCK) WHERE id = @id`,
        { id },
      );
      if (!current || !current.active) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
      const amount = input.amount ? toStorageString(parseMoney(input.amount)) : current.amount;
      const currency = input.currency ?? current.currency;
      const isPersonal =
        input.isPersonal !== undefined ? (input.isPersonal ? 1 : 0) : current.isPersonal ? 1 : 0;
      await tx.exec(
        `UPDATE bill_rules
         SET name = @name, amount = @amount, currency = @currency, frequency = @frequency, category_id = @categoryId,
             start_date = @startDate, is_personal = @isPersonal
         WHERE id = @id`,
        {
          id,
          name: input.name?.trim() || current.name,
          amount,
          currency,
          frequency: input.frequency ?? current.frequency,
          categoryId: input.categoryId ?? current.categoryId,
          startDate: input.startDate
            ? new Date(`${input.startDate}T00:00:00.000Z`)
            : current.startDate,
          isPersonal,
        },
      );
      if (input.amount || input.currency || input.isPersonal !== undefined) {
        await tx.exec(
          `UPDATE bill_occurrences
           SET amount = @amount, currency = @currency, is_personal = @isPersonal
           WHERE rule_id = @id
             AND status IN (N'Pending', N'Overdue') AND due_date >= @today`,
          {
            id,
            amount,
            currency,
            isPersonal,
            today: new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`),
          },
        );
      }
      await this.generateBills(tx, id, true);
      return { id };
    });
  }

  archiveRule(id: string) {
    return this.db.exec(`UPDATE bill_rules SET active = 0 WHERE id = @id`, { id });
  }

  async payOccurrence(id: string, amount: string, date: string, inputOperationId?: string) {
    const operationId = inputOperationId || `bill-${id}`;
    const occurrenceDate = entryDate(date);
    const parsedAmount = positiveAmount(amount);
    // Read the rule identity without holding an occurrence lock. All writers then
    // acquire the rule before its occurrences, matching generation and rule edits.
    const rule = await this.db.one<{ ruleId: string }>(
      `SELECT rule_id AS ruleId FROM bill_occurrences WHERE id = @id`,
      { id },
    );
    return this.db.transaction((tx: Sql) =>
      runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'BillPayment',
          canonicalPayload: { id, amount, date },
        },
        async () => {
          await this.requireFinancialSetup(tx, occurrenceDate);
          if (rule?.ruleId) {
            await tx.one(`SELECT id FROM bill_rules WITH (UPDLOCK, HOLDLOCK) WHERE id = @id`, {
              id: rule.ruleId,
            });
          }
          const occurrence = await tx.one<{
            ruleId: string;
            status: string;
            amount: string;
            currency: 'USD' | 'EGP';
            categoryId: string;
            name: string;
            isPersonal: boolean | number;
          }>(
            `SELECT o.rule_id AS ruleId, o.status, CONVERT(varchar(40), o.amount) AS amount,
                ISNULL(o.currency, ISNULL(r.currency, N'USD')) AS currency,
                r.category_id AS categoryId, r.name,
                ISNULL(o.is_personal, 0) AS isPersonal
         FROM bill_occurrences o WITH (UPDLOCK, ROWLOCK)
         JOIN bill_rules r ON r.id = o.rule_id
         WHERE o.id = @id`,
            { id },
          );
          if (!occurrence) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);

          if (occurrence.status === 'Paid') {
            throw new DomainError(ErrorCode.CONFLICT, 'This bill is already paid', 409);
          }
          if (occurrence.status !== 'Pending' && occurrence.status !== 'Overdue')
            throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Bill is not awaiting payment', 400);

          const transactionId = randomUUID();
          const isPersonal = occurrence.isPersonal ? 1 : 0;
          const profitEligible = isPersonal ? 0 : 1;
          const currency = occurrence.currency ?? 'USD';

          await tx.exec(
            `INSERT INTO transactions (
           id, currency, type, amount, date, category_id,
           note, bill_occurrence_id, source_kind, source_id,
           accounting_version, profit_eligible, operation_id, effect_key, is_personal
         ) VALUES (
           @id, @currency, N'expense', @amount, @date, @categoryId,
           @note, @billId, N'BillOccurrence', @billId,
           2, @profitEligible, @operationId, @effectKey, @isPersonal
         )`,
            {
              id: transactionId,
              currency,
              amount: parsedAmount,
              date: occurrenceDate,
              categoryId: occurrence.categoryId,
              note: occurrence.name,
              billId: id,
              operationId,
              effectKey: `bill-occ-${id}`,
              isPersonal,
              profitEligible,
            },
          );

          const delta = new Decimal(parsedAmount).negated();
          await updateWalletBalance(tx, currency, delta);
          if (currency === 'EGP') {
            await recordSimpleEgpWalletEntry(tx, {
              operationId,
              effectKey: `bill-occ-${id}`,
              kind: 'BillPayment',
              units: delta,
              transactionId,
              createdAt: occurrenceDate,
            });
          }

          await tx.exec(`UPDATE bill_occurrences SET status = N'Paid' WHERE id = @id`, { id });
          return { id: transactionId };
        },
      ),
    );
  }

  async skipOccurrence(id: string) {
    return this.db.transaction(async (tx) => {
      const occurrence = await tx.one<{ status: string }>(
        `SELECT status FROM bill_occurrences WITH (UPDLOCK, HOLDLOCK) WHERE id = @id`,
        { id },
      );
      if (!occurrence) throw new DomainError(ErrorCode.NOT_FOUND, 'Bill occurrence not found', 404);
      if (occurrence.status === 'Skipped') return { id };
      if (occurrence.status !== 'Pending' && occurrence.status !== 'Overdue')
        throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Bill is already final', 409);
      await tx.exec(
        `UPDATE bill_occurrences SET status = N'Skipped' WHERE id = @id AND status IN (N'Pending', N'Overdue')`,
        { id },
      );
      return { id };
    });
  }

  async ensureBills(): Promise<void> {
    await this.db.transaction((tx) => this.generateBills(tx));
  }

  private async generateBills(
    tx: Sql,
    ruleId: string | null = null,
    preserveHistory = false,
  ): Promise<void> {
    const rules = await tx.query<{
      id: string;
      frequency: string;
      interval: number;
      startDate: Date;
      endDate: Date | null;
      amount: string;
      currency: 'USD' | 'EGP';
      isPersonal: boolean | number;
    }>(
      `SELECT id, frequency, interval, start_date AS startDate, end_date AS endDate,
              CONVERT(varchar(40), amount) AS amount, ISNULL(currency, N'USD') AS currency,
              ISNULL(is_personal, 0) AS isPersonal
       FROM bill_rules WITH (UPDLOCK, HOLDLOCK) WHERE active = 1 AND (@ruleId IS NULL OR id = @ruleId) ORDER BY id`,
      { ruleId },
    );
    const today = new Date();
    const startOfToday = today.toISOString().slice(0, 10);
    for (const rule of rules) {
      const isPersonal = rule.isPersonal ? 1 : 0;
      const dueThroughToday = billDueDates({
        frequency: rule.frequency as BillFrequency,
        interval: rule.interval,
        startDate: rule.startDate.toISOString().slice(0, 10),
        endDate: rule.endDate ? rule.endDate.toISOString().slice(0, 10) : null,
        throughDate: startOfToday,
      });
      const next = nextBillDate({
        frequency: rule.frequency as BillFrequency,
        interval: rule.interval,
        startDate: rule.startDate.toISOString().slice(0, 10),
        endDate: rule.endDate ? rule.endDate.toISOString().slice(0, 10) : null,
        afterDate: startOfToday,
      });
      const dates = next ? [...dueThroughToday, next] : dueThroughToday;
      const latest = await tx.one<{ dueDate: Date | null; status: string | null }>(
        `SELECT TOP 1 due_date AS dueDate, status FROM bill_occurrences
         WHERE rule_id = @ruleId ORDER BY due_date DESC, id DESC`,
        { ruleId: rule.id },
      );
      // Chaining: `next` is anchored to today, so once the upcoming occurrence
      // is Paid or Skipped it stays the generation target and the following
      // period is never created. When the newest persisted occurrence is
      // already final, also ensure the occurrence after it — paying early
      // chains forward one period at a time, and exactly one upcoming
      // Pending occurrence exists at any time.
      if (latest?.dueDate && (latest.status === 'Paid' || latest.status === 'Skipped')) {
        const afterLatest = nextBillDate({
          frequency: rule.frequency as BillFrequency,
          interval: rule.interval,
          startDate: rule.startDate.toISOString().slice(0, 10),
          endDate: rule.endDate ? rule.endDate.toISOString().slice(0, 10) : null,
          afterDate: latest.dueDate.toISOString().slice(0, 10),
        });
        if (afterLatest && !dates.includes(afterLatest)) dates.push(afterLatest);
      }
      // Check each persisted date directly, beyond the bounded history enumeration.
      const future = await tx.query<{ id: string; dueDate: Date }>(
        `SELECT id, due_date AS dueDate FROM bill_occurrences WITH (UPDLOCK, HOLDLOCK)
         WHERE rule_id = @ruleId AND due_date >= @today AND status IN (N'Pending', N'Overdue')`,
        { ruleId: rule.id, today: new Date(`${startOfToday}T00:00:00.000Z`) },
      );
      const obsolete = future.filter(
        (row) =>
          !matchesBillDate({
            frequency: rule.frequency as BillFrequency,
            interval: rule.interval,
            startDate: rule.startDate.toISOString().slice(0, 10),
            endDate: rule.endDate ? rule.endDate.toISOString().slice(0, 10) : null,
            dueDate: row.dueDate.toISOString().slice(0, 10),
          }),
      );
      for (let offset = 0; offset < obsolete.length; offset += 500) {
        const ids = inList(
          'obsolete',
          obsolete.slice(offset, offset + 500).map((row) => row.id),
        );
        await tx.exec(
          `DELETE FROM bill_occurrences WHERE id IN (${ids.clause}) AND status IN (N'Pending', N'Overdue')`,
          ids.params,
        );
      }
      for (const due of dates) {
        const status = due < startOfToday ? 'Overdue' : 'Pending';
        const dueDate = new Date(`${due}T00:00:00.000Z`);
        const existing = await tx.one<{ id: string; status: string }>(
          `SELECT id, status FROM bill_occurrences WITH (UPDLOCK, HOLDLOCK) WHERE rule_id = @ruleId AND due_date = @dueDate`,
          { ruleId: rule.id, dueDate },
        );
        if (!existing) {
          // Schedule edits must not create fresh debts in already generated history.
          if (
            due < startOfToday &&
            (preserveHistory || (latest?.dueDate && dueDate <= latest.dueDate))
          )
            continue;
          await tx.exec(
            `INSERT INTO bill_occurrences (id, rule_id, due_date, amount, currency, status, is_personal)
             VALUES (@id, @ruleId, @dueDate, @amount, @currency, @status, @isPersonal)`,
            {
              id: randomUUID(),
              ruleId: rule.id,
              dueDate,
              amount: rule.amount,
              currency: rule.currency ?? 'USD',
              status,
              isPersonal,
            },
          );
        } else if (
          (existing.status === 'Pending' || existing.status === 'Overdue') &&
          existing.status !== status
        ) {
          await tx.exec(`UPDATE bill_occurrences SET status = @status WHERE id = @id`, {
            id: existing.id,
            status,
          });
        }
      }
    }
  }

  private async transactions(
    where: string,
    params: Record<string, string | number | boolean | Date | null> = {},
  ) {
    const rows = await this.db.query<{
      id: string;
      type: string;
      amount: string;
      date: Date;
      categoryId: string;
      note: string | null;
      currency: 'USD' | 'CNY' | 'EGP';
      sourceKind: string;
      reversalOf: string | null;
      editable: number;
      categoryName: string;
      categoryNameAr: string;
      isPersonal: boolean | number;
    }>(
      `SELECT TOP 500 t.id, t.type, CONVERT(varchar(40), t.amount) AS amount, t.date, t.category_id AS categoryId, t.note,
              ISNULL(t.currency, N'USD') AS currency,
              ISNULL(t.source_kind, N'Manual') AS sourceKind,
              t.reversal_of AS reversalOf,
              CASE WHEN ISNULL(t.source_kind, N'Manual') = N'Manual'
                AND t.source_id IS NULL
                THEN 1 ELSE 0 END AS editable,
              c.name_en AS categoryName, c.name_ar AS categoryNameAr,
              ISNULL(t.is_personal, 0) AS isPersonal
       FROM transactions t JOIN categories c ON c.id = t.category_id
       ${where}
       ORDER BY t.date DESC`,
      params,
    );
    if (rows.length === 0) return [];
    const attachments = await this.db.query<{
      id: string;
      transactionId: string;
      fileName: string;
    }>(
      `SELECT id, transaction_id AS transactionId, file_name AS fileName FROM attachments WHERE transaction_id IN (${rows.map((_, index) => `@tx${index}`).join(', ')})`,
      Object.fromEntries(rows.map((row, index) => [`tx${index}`, row.id])),
    );
    return rows.map((row) => ({
      ...row,
      currency: row.currency,
      sourceKind: row.sourceKind,
      reversalOf: row.reversalOf,
      editable: Boolean(row.editable),
      isPersonal: Boolean(row.isPersonal),
      category: { nameEn: row.categoryName, nameAr: row.categoryNameAr },
      attachments: attachments.filter((file) => file.transactionId === row.id),
    }));
  }

  private paymentsFor(ids: string[], db: Sql = this.db) {
    if (ids.length === 0) return Promise.resolve([]);
    return db.query<{
      id: string;
      debtId: string;
      amount: string;
      date: Date;
      note: string | null;
    }>(
      `SELECT p.id, p.debt_id AS debtId, CONVERT(varchar(40),p.amount-COALESCE(r.refundAmount,0)) AS amount,
         CONVERT(varchar(40),p.amount) grossAmount,CONVERT(varchar(40),COALESCE(r.refundAmount,0)) refundedAmount,p.date,p.note
       FROM debt_payments p LEFT JOIN ${orderPaymentRefundsSql} r ON r.payment_id=p.order_payment_id
       WHERE p.debt_id IN (${ids.map((_, index) => `@d${index}`).join(', ')})`,
      Object.fromEntries(ids.map((id, index) => [`d${index}`, id])),
    );
  }

  private async insertDebtTransaction(
    db: Sql,
    input: {
      direction: 'Lent' | 'Borrowed';
      amount: string;
      date: Date;
      note: string;
      contactId: string | null;
      contactName: string;
      phase: 'principal' | 'payment';
      debtId: string;
      sourceId?: string;
      operationId?: string;
      currency: 'USD' | 'CNY' | 'EGP';
      isPersonal?: boolean;
    },
  ) {
    const type =
      input.direction === 'Lent'
        ? input.phase === 'principal'
          ? 'expense'
          : 'income'
        : input.phase === 'principal'
          ? 'income'
          : 'expense';
    const categoryId = await this.ensureOther(type, db);
    const id = randomUUID();
    const opId = input.operationId || `debt-${input.phase}-${input.debtId}`;
    const sourceId = input.sourceId ?? input.debtId;
    const profitEligible = false;
    const isPersonal = input.isPersonal ? 1 : 0;
    await db.exec(
      `INSERT INTO transactions (
         id, currency, type, amount, date, category_id,
         note, contact_id, contact_name, source_kind, source_id,
         accounting_version, profit_eligible, operation_id, effect_key, is_personal
       ) VALUES (
         @id, @currency, @type, @amount, @date, @categoryId,
         @note, @contactId, @contactName, @sourceKind, @sourceId,
         2, @profitEligible, @opId, @effectKey, @isPersonal
       )`,
      {
        id,
        currency: input.currency,
        sourceKind: input.phase === 'principal' ? 'ManualDebtPrincipal' : 'ManualDebtPayment',
        profitEligible,
        type,
        amount: input.amount,
        date: input.date,
        categoryId,
        note: input.note,
        contactId: input.contactId,
        contactName: input.contactName,
        sourceId,
        opId,
        effectKey: `debt-${input.phase}-${id}`,
        isPersonal,
      },
    );
    const delta =
      type === 'income' ? new Decimal(input.amount) : new Decimal(input.amount).negated();
    await updateWalletBalance(db, input.currency, delta);
    if (input.currency === 'EGP') {
      await recordSimpleEgpWalletEntry(db, {
        operationId: opId,
        effectKey: `debt-${input.phase}-${id}`,
        kind: input.phase === 'principal' ? 'ManualDebtPrincipal' : 'ManualDebtPayment',
        units: delta,
        transactionId: id,
        createdAt: input.date,
      });
    }
  }
}

function matchesBillDate(input: {
  frequency: BillFrequency;
  interval: number;
  startDate: string;
  endDate: string | null;
  dueDate: string;
}): boolean {
  const anchor = new Date(`${input.startDate}T00:00:00.000Z`);
  const due = new Date(`${input.dueDate}T00:00:00.000Z`);
  const months =
    (due.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
    due.getUTCMonth() -
    anchor.getUTCMonth();
  const elapsed =
    input.frequency === 'monthly' || input.frequency === 'yearly'
      ? months
      : (due.getTime() - anchor.getTime()) / 86400000;
  const period =
    input.interval * (input.frequency === 'yearly' ? 12 : input.frequency === 'weekly' ? 7 : 1);
  const index = elapsed / period;
  if (!Number.isInteger(index) || index < 0) return false;
  // Jump from the original anchor to this index in one step: at most two dates,
  // with the same month/leap clamping and end-date behavior as normal generation.
  return billDueDates({
    ...input,
    interval: input.interval * Math.max(1, index),
    throughDate: input.dueDate,
  }).includes(input.dueDate);
}

function nextBillDate(input: {
  frequency: BillFrequency;
  interval: number;
  startDate: string;
  endDate?: string | null;
  afterDate: string;
}): string | null {
  const after = new Date(`${input.afterDate}T00:00:00.000Z`);
  const through = new Date(after.getTime());
  through.setUTCFullYear(through.getUTCFullYear() + 5);
  const dates = billDueDates({
    frequency: input.frequency,
    interval: input.interval,
    startDate: input.startDate,
    endDate: input.endDate,
    throughDate: through.toISOString().slice(0, 10),
  });
  return dates.find((date) => date > input.afterDate) ?? null;
}

function sniff(buffer: Buffer): string | null {
  const hex = buffer.subarray(0, 12).toString('hex');
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex.startsWith('89504e47')) return 'image/png';
  if (hex.startsWith('25504446')) return 'application/pdf';
  if (hex.startsWith('52494646') && buffer.subarray(8, 12).toString('ascii') === 'WEBP')
    return 'image/webp';
  return null;
}

function extension(mime: string): string {
  if (mime === 'image/jpeg') return '.jpg';
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  return '.pdf';
}
