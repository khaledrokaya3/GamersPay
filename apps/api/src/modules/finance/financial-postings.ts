import { createHash, randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type { Sql } from '../../db/database.js';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';

export async function updateWalletBalance(
  tx: Sql,
  asset: string,
  delta: Decimal | string,
): Promise<void> {
  const d = new Decimal(delta);
  if (d.isZero()) return;
  const precision = asset === 'HUAWEI' ? 0 : 4;
  await tx.exec(
    `UPDATE dbo.wallets
     SET balance = balance + @delta, version = version + 1, updated_at = SYSUTCDATETIME()
     WHERE asset = @asset`,
    {
      delta: d.toFixed(precision),
      asset,
    },
  );
}

export interface CashEntryInput {
  currency: 'USD' | 'CNY' | 'EGP';
  type: 'income' | 'expense';
  amount: string;
  date: Date;
  categoryId: string;
  sourceKind: string;
  sourceId?: string | null;
  operationId: string;
  effectKey: string;
  profitEligible: boolean;
  accountingVersion?: number;
  contactId?: string | null;
  contactName?: string | null;
  note?: string | null;
}

export function canonicalJson(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return '[' + obj.map(canonicalJson).join(',') + ']';
  }
  const keys = Object.keys(obj as Record<string, unknown>).sort();
  return (
    '{' +
    keys
      .map((k) => JSON.stringify(k) + ':' + canonicalJson((obj as Record<string, unknown>)[k]))
      .join(',') +
    '}'
  );
}

export function computeRequestHash(payload: object): string {
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

export async function runFinancialOperation<T extends object>(
  tx: Sql,
  input: {
    operationId: string;
    kind: string;
    canonicalPayload: object;
  },
  execute: () => Promise<T>,
): Promise<T> {
  const requestHash = computeRequestHash(input.canonicalPayload);

  const existing = await tx.one<{
    id: string;
    kind: string;
    requestHash: string;
    resultJson: string | null;
  }>(
    `SELECT id, kind, request_hash AS requestHash, result_json AS resultJson
     FROM dbo.financial_operations WITH (UPDLOCK, HOLDLOCK)
     WHERE id = @operationId`,
    { operationId: input.operationId },
  );

  if (existing) {
    if (existing.kind === input.kind && existing.requestHash === requestHash) {
      if (!existing.resultJson) {
        return {} as T;
      }
      return JSON.parse(existing.resultJson) as T;
    }
    throw new DomainError(
      ErrorCode.IDEMPOTENCY_CONFLICT,
      'Operation ID already claimed with different payload or kind',
      409,
    );
  }

  const result = await execute();

  // Strip plaintext card/pin codes from result before persisting
  const sanitizedResult = sanitizeOperationResult(result);
  const resultJson = JSON.stringify(sanitizedResult);

  await tx.exec(
    `INSERT INTO dbo.financial_operations (id, kind, request_hash, result_json, created_at)
     VALUES (@operationId, @kind, @requestHash, @resultJson, SYSUTCDATETIME())`,
    {
      operationId: input.operationId,
      kind: input.kind,
      requestHash,
      resultJson,
    },
  );

  return result;
}

function sanitizeOperationResult<T>(result: T): unknown {
  if (result === null || typeof result !== 'object') return result;
  if (Array.isArray(result)) return result.map(sanitizeOperationResult);
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(result)) {
    if (/codes|plain|codeCipher|pin/i.test(key)) continue;
    clean[key] = sanitizeOperationResult(value);
  }
  return clean;
}

export async function ensureCashCategory(
  tx: Sql,
  seedKey: string,
  type: 'income' | 'expense',
): Promise<string> {
  const existing = await tx.one<{ id: string }>(
    `SELECT id FROM dbo.categories WITH (UPDLOCK, HOLDLOCK) WHERE seed_key = @seedKey`,
    { seedKey },
  );
  if (existing) {
    return existing.id;
  }

  const generatedNames: Record<string, { en: string; ar: string }> = {
    'expense.wallet.huawei': { en: 'Huawei points purchase', ar: 'شراء نقاط هواوي' },
    'expense.wallet.cny': { en: 'Yuan purchase', ar: 'شراء يوان' },
    'expense.order.purchase': { en: 'Order purchase', ar: 'شراء للطلب' },
    'expense.stock': { en: 'Stock purchase', ar: 'شراء بطاقات للمخزون' },
    'expense.exchange': { en: 'EGP converted', ar: 'جنيه محوّل' },
    'income.exchange': { en: 'USD from EGP conversion', ar: 'دولار من تحويل الجنيه' },
    'income.trading': { en: 'Customer payment', ar: 'دفعة عميل' },
    'income.order.adjustment': { en: 'Order procurement correction', ar: 'تصحيح تكلفة طلب' },
    'expense.order.refund': { en: 'Order price refund', ar: 'رد فرق سعر طلب' },
    'income.investment': { en: 'Realized investment gain', ar: 'ربح استثمار محقق' },
    'expense.investment': { en: 'Realized investment loss', ar: 'خسارة استثمار محققة' },
    'income.bot.purchase': { en: 'Bot GearUp purchase', ar: 'شراء جير أب من البوت' },
  };
  generatedNames['income.bot.deposit'] = { en: 'Bot customer deposit', ar: 'إيداع عميل البوت' };
  const name = generatedNames[seedKey] ?? { en: seedKey, ar: seedKey };
  const id = randomUUID();
  await tx.exec(
    `INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
     VALUES (@id, @seedKey, @type, 'tag', '#888888', @nameEn, @nameAr, 999)`,
    { id, seedKey, type, nameEn: name.en, nameAr: name.ar },
  );
  return id;
}

export async function postCashEntry(
  tx: Sql,
  input: CashEntryInput,
  options?: { skipWalletUpdate?: boolean },
): Promise<string> {
  const id = randomUUID();
  await tx.exec(
    `INSERT INTO dbo.transactions (
       id, currency, type, amount, date, category_id,
       source_kind, source_id, operation_id, effect_key,
       accounting_version, profit_eligible, note, contact_id, contact_name, voided_at
     ) VALUES (
       @id, @currency, @type, @amount, @date, @categoryId,
       @sourceKind, @sourceId, @operationId, @effectKey,
       @accountingVersion, @profitEligible, @note, @contactId, @contactName, NULL
     )`,
    {
      id,
      currency: input.currency,
      type: input.type,
      amount: input.amount,
      date: input.date,
      categoryId: input.categoryId,
      sourceKind: input.sourceKind,
      sourceId: input.sourceId ?? null,
      operationId: input.operationId,
      effectKey: input.effectKey,
      accountingVersion: input.accountingVersion ?? 2,
      profitEligible: input.profitEligible,
      note: input.note ?? null,
      contactId: input.contactId ?? null,
      contactName: input.contactName ?? null,
    },
  );

  if (!options?.skipWalletUpdate && (input.currency === 'USD' || input.currency === 'EGP')) {
    const delta =
      input.type === 'income' ? new Decimal(input.amount) : new Decimal(input.amount).negated();
    await updateWalletBalance(tx, input.currency, delta);
  }

  return id;
}

export async function reverseCashEntry(
  tx: Sql,
  originalId: string,
  operationId: string,
  effectKey: string,
  date: Date,
  options?: { skipWalletUpdate?: boolean },
): Promise<string> {
  const original = await tx.one<{
    id: string;
    currency: string;
    type: 'income' | 'expense';
    amount: string;
    categoryId: string;
    profitEligible: boolean;
    contactId: string | null;
    contactName: string | null;
  }>(
    `SELECT id, currency, type, CONVERT(varchar(30), amount) AS amount,
            category_id AS categoryId, profit_eligible AS profitEligible,
            contact_id AS contactId, contact_name AS contactName
     FROM dbo.transactions WITH (UPDLOCK, HOLDLOCK)
     WHERE id = @originalId`,
    { originalId },
  );

  if (!original) {
    throw new DomainError(ErrorCode.NOT_FOUND, 'Original cash entry not found', 404);
  }

  const existingReversal = await tx.one<{ id: string }>(
    `SELECT id FROM dbo.transactions WHERE reversal_of = @originalId`,
    { originalId },
  );
  if (existingReversal) {
    throw new DomainError(
      ErrorCode.IDEMPOTENCY_CONFLICT,
      'Cash entry has already been reversed',
      409,
    );
  }

  const reversalId = randomUUID();
  const reversalType = original.type === 'income' ? 'expense' : 'income';

  await tx.exec(
    `INSERT INTO dbo.transactions (
       id, currency, type, amount, date, category_id,
       source_kind, source_id, operation_id, effect_key,
       reversal_of, accounting_version, profit_eligible, note, contact_id, contact_name, voided_at
     ) VALUES (
       @reversalId, @currency, @reversalType, @amount, @date, @categoryId,
       'Reversal', @originalId, @operationId, @effectKey,
       @originalId, 2, @profitEligible, @note, @contactId, @contactName, NULL
     )`,
    {
      reversalId,
      currency: original.currency,
      reversalType,
      amount: original.amount,
      date,
      categoryId: original.categoryId,
      originalId,
      operationId,
      effectKey,
      profitEligible: original.profitEligible,
      note: `Reversal of transaction ${originalId}`,
      contactId: original.contactId,
      contactName: original.contactName,
    },
  );

  if (!options?.skipWalletUpdate && (original.currency === 'USD' || original.currency === 'EGP')) {
    const delta =
      original.type === 'income'
        ? new Decimal(original.amount).negated()
        : new Decimal(original.amount);
    await updateWalletBalance(tx, original.currency, delta);
  }

  return reversalId;
}
