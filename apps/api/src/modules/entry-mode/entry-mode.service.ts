import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import Decimal from 'decimal.js';
import type { Database, Sql, SqlValue } from '../../db/database';
import { DomainError } from '../../shared-kernel/domain-error';
import type { SystemClock } from '../../shared-kernel/clock';
import type { EnvService } from '../../config/env.service';
import type { PinCipher } from '../inventory/infrastructure/pin-cipher';
import {
  AuditAction,
  ErrorCode,
  maskPinCode,
  normalizePinCode,
  parseMoney,
  toStorageString,
  type Actor,
} from '../../shared';
import { appendAudit } from '../audit/infrastructure/append-audit';
import { nextInvestmentDue } from '../investments/investment-schedule.js';
import { investmentScheduleSchema, type InvestmentSchedule } from '../../shared/investments.js';
import {
  canonicalJson,
  ensureCashCategory,
  postCashEntry,
  runFinancialOperation,
} from '../finance/financial-postings';
import { parseBody } from '../../http/parse';
import {
  entryModeBalancesDraftSchema,
  entryModeEgpLotDraftSchema,
  entryModeStockDraftInputSchema,
  entryModeDebtDraftSchema,
  entryModeBillDraftSchema,
  entryModeInvestmentDraftSchema,
  entryModePackageCostInputSchema,
  goLiveInputSchema,
  type EntryModeBalancesDraft,
  type EntryModeEgpLotDraft,
  type EntryModeStockDraftInput,
  type EntryModeDebtDraft,
  type EntryModeBillDraft,
  type EntryModeInvestmentDraft,
  type EntryModePackageCostInput,
  type EntryModeStockPackageDto,
  type EntryModeSection,
  type EntryModeStatusDto,
  type EntryModePreviewDto,
  type EntryModeValidationIssue,
  type GoLiveInput,
} from '../../shared/entry-mode';

const TOKEN_EXPIRY_MS = 15 * 60 * 1000; // 15 minutes

export class EntryModeService {
  constructor(
    private readonly db: Database,
    private readonly cipher: PinCipher,
    private readonly clock: SystemClock,
    private readonly env: EnvService,
    private readonly openBot: (() => Promise<Database>) | null = null,
  ) {}

  private cachedActive: { value: boolean; expiresAt: number } | null = null;

  public invalidateCache(): void {
    this.cachedActive = null;
  }

  public async isEntryModeActiveCached(ttlMs = 5000): Promise<boolean> {
    const now = this.clock.now().getTime();
    if (this.cachedActive && now < this.cachedActive.expiresAt) {
      return this.cachedActive.value;
    }
    try {
      const state = await this.db.one<{ initializedAt: Date | null }>(
        `SELECT initialized_at AS initializedAt FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'`,
      );
      const active = !state || state.initializedAt === null;
      this.cachedActive = { value: active, expiresAt: now + ttlMs };
      return active;
    } catch {
      this.cachedActive = null;
      throw new DomainError(
        ErrorCode.EXTERNAL_SERVICE_UNAVAILABLE,
        'Unable to verify bookkeeping status; operational routes are temporarily locked.',
        503,
      );
    }
  }

  public async assertEntryModeActive(tx?: Sql): Promise<void> {
    const db = tx ?? this.db;
    const state = await db.one<{ initializedAt: Date | null }>(
      `SELECT initialized_at AS initializedAt FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'`,
    );
    if (state?.initializedAt !== null) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Application is LIVE. Entry Mode operations are permanently locked.',
        409,
      );
    }
  }

  public async getStatus(tx?: Sql): Promise<EntryModeStatusDto> {
    const db = tx ?? this.db;
    const bookkeeping = await db.one<{ initializedAt: Date | null; cutoverAt: Date | null }>(
      `SELECT initialized_at AS initializedAt, cutover_at AS cutoverAt
       FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'`,
    );
    const statusRow = await db.one<{
      balancesConfirmed: boolean;
      stockConfirmed: boolean;
      debtsConfirmed: boolean;
      billsConfirmed: boolean;
      investmentsConfirmed: boolean;
      botConfirmed: boolean;
      backupAcknowledged: boolean;
    }>(
      `SELECT balances_confirmed AS balancesConfirmed, stock_confirmed AS stockConfirmed,
              debts_confirmed AS debtsConfirmed, bills_confirmed AS billsConfirmed,
              investments_confirmed AS investmentsConfirmed, bot_confirmed AS botConfirmed,
              backup_acknowledged AS backupAcknowledged
       FROM dbo.entry_mode_status WHERE singleton_key = N'singleton'`,
    );

    const isLive = Boolean(bookkeeping?.initializedAt);
    return {
      entryModeActive: !isLive,
      isLive,
      cutoverAt: bookkeeping?.cutoverAt ? bookkeeping.cutoverAt.toISOString() : null,
      initializedAt: bookkeeping?.initializedAt ? bookkeeping.initializedAt.toISOString() : null,
      balancesConfirmed: Boolean(statusRow?.balancesConfirmed),
      stockConfirmed: Boolean(statusRow?.stockConfirmed),
      debtsConfirmed: Boolean(statusRow?.debtsConfirmed),
      billsConfirmed: Boolean(statusRow?.billsConfirmed),
      investmentsConfirmed: Boolean(statusRow?.investmentsConfirmed),
      botConfirmed: Boolean(statusRow?.botConfirmed),
      backupAcknowledged: Boolean(statusRow?.backupAcknowledged),
    };
  }

  public async getDraft() {
    await this.assertEntryModeActive();
    const [balances, egpLots, stock, debts, bills, investments] = await Promise.all([
      this.db.one<{
        usdCash: string | null;
        huaweiUnits: string | null;
        huaweiUsdPerUnit: string | null;
        cnyUnits: string | null;
        cnyUsdPerUnit: string | null;
        egpPerUsd: string | null;
        botUnspentUsd: string | null;
        botUnspentEgp: string | null;
        startWithoutBot: boolean;
      }>(
        `SELECT CONVERT(varchar(40), usd_cash) AS usdCash,
                CONVERT(varchar(40), huawei_units) AS huaweiUnits,
                CONVERT(varchar(40), huawei_usd_per_unit) AS huaweiUsdPerUnit,
                CONVERT(varchar(40), cny_units) AS cnyUnits,
                CONVERT(varchar(40), cny_usd_per_unit) AS cnyUsdPerUnit,
                CONVERT(varchar(40), egp_per_usd) AS egpPerUsd,
                CONVERT(varchar(40), bot_unspent_usd) AS botUnspentUsd,
                CONVERT(varchar(40), bot_unspent_egp) AS botUnspentEgp,
                start_without_bot AS startWithoutBot
         FROM dbo.entry_mode_balances WHERE singleton_key = N'singleton'`,
      ),
      this.db.query<{
        id: string;
        amount: string;
        rateSnapshot: string | null;
        incomeEligible: boolean;
        note: string | null;
        createdAt: Date;
      }>(
        `SELECT id, CONVERT(varchar(40), amount) AS amount,
                CONVERT(varchar(40), rate_snapshot) AS rateSnapshot,
                income_eligible AS incomeEligible, note, created_at AS createdAt
         FROM dbo.entry_mode_egp_lots ORDER BY created_at ASC`,
      ),
      this.db.query<{
        id: string;
        productId: string;
        productName: string;
        costPrice: string;
        expiryDate: Date | null;
        vendorId: string | null;
        maskedCode: string;
        batchOperationId: string;
        createdAt: Date;
      }>(
        `SELECT s.id, s.product_id AS productId, COALESCE(p.name_en, p.name_ar) AS productName,
                CONVERT(varchar(40), s.cost_price) AS costPrice,
                s.expiry_date AS expiryDate, s.vendor_id AS vendorId,
                s.masked_code AS maskedCode, s.batch_operation_id AS batchOperationId,
                s.created_at AS createdAt
         FROM dbo.entry_mode_stock s
         JOIN dbo.products p ON p.id = s.product_id
         ORDER BY s.created_at DESC`,
      ),
      this.db.query<{
        id: string;
        direction: string;
        personName: string;
        contactId: string | null;
        principal: string;
        paidAmount: string;
        currency: string;
        dueDate: Date | null;
        notes: string | null;
        createdAt: Date;
      }>(
        `SELECT id, direction, person_name AS personName, contact_id AS contactId,
                CONVERT(varchar(40), principal) AS principal,
                CONVERT(varchar(40), paid_amount) AS paidAmount,
                currency, due_date AS dueDate, notes, created_at AS createdAt
         FROM dbo.entry_mode_debts ORDER BY created_at ASC`,
      ),
      this.db.query<{
        id: string;
        name: string;
        amount: string;
        frequency: string;
        interval: number;
        anchorDate: Date;
        nextDueDate: Date;
        categoryId: string | null;
        createdAt: Date;
      }>(
        `SELECT id, name, CONVERT(varchar(40), amount) AS amount,
                frequency, interval, anchor_date AS anchorDate,
                next_due_date AS nextDueDate, category_id AS categoryId,
                created_at AS createdAt
         FROM dbo.entry_mode_bills ORDER BY created_at ASC`,
      ),
      this.db.query<{
        id: string;
        name: string;
        kind: string;
        amountEgp: string;
        startDate: Date;
        detailsJson: string | null;
        createdAt: Date;
      }>(
        `SELECT id, name, kind, CONVERT(varchar(40), amount_egp) AS amountEgp,
                start_date AS startDate, details_json AS detailsJson,
                created_at AS createdAt
         FROM dbo.entry_mode_investments ORDER BY created_at ASC`,
      ),
    ]);

    return {
      balances: balances
        ? {
            usdCash: balances.usdCash,
            huaweiUnits: balances.huaweiUnits,
            huaweiUsdPerUnit: balances.huaweiUsdPerUnit,
            cnyUnits: balances.cnyUnits,
            cnyUsdPerUnit: balances.cnyUsdPerUnit,
            egpPerUsd: balances.egpPerUsd,
            botUnspentUsd: balances.botUnspentUsd,
            botUnspentEgp: balances.botUnspentEgp,
            startWithoutBot: Boolean(balances.startWithoutBot),
          }
        : null,
      egpLots: egpLots.map((lot) => ({
        id: lot.id,
        amount: lot.amount,
        rateSnapshot: lot.rateSnapshot,
        incomeEligible: false,
        note: lot.note,
      })),
      stock: stock.map((s) => ({
        id: s.id,
        productId: s.productId,
        productName: s.productName,
        costPrice: s.costPrice,
        expiryDate: s.expiryDate ? s.expiryDate.toISOString() : null,
        vendorId: s.vendorId,
        maskedCode: s.maskedCode,
        batchOperationId: s.batchOperationId,
        createdAt: s.createdAt.toISOString(),
      })),
      debts: debts.map((d) => ({
        id: d.id,
        direction: d.direction as 'Lent' | 'Borrowed',
        personName: d.personName,
        contactId: d.contactId,
        principal: d.principal,
        paidAmount: d.paidAmount,
        currency: d.currency as 'USD' | 'EGP' | 'CNY',
        dueDate: d.dueDate ? d.dueDate.toISOString() : null,
        notes: d.notes,
      })),
      bills: bills.map((b) => ({
        id: b.id,
        name: b.name,
        amount: b.amount,
        frequency: b.frequency as 'daily' | 'weekly' | 'monthly' | 'yearly',
        interval: b.interval,
        anchorDate: b.anchorDate.toISOString(),
        nextDueDate: b.nextDueDate.toISOString(),
        categoryId: b.categoryId,
      })),
      investments: investments.map((inv) => ({
        id: inv.id,
        name: inv.name,
        kind: inv.kind as 'direct_stocks' | 'clouds' | 'gold_funds' | 'equity_funds',
        amountEgp: inv.amountEgp,
        startDate: inv.startDate.toISOString(),
        detailsJson: inv.detailsJson,
      })),
    };
  }

  public async updateDraftBalances(
    input: EntryModeBalancesDraft,
    actor?: Actor,
    rawInput?: Record<string, unknown>,
  ): Promise<{ success: boolean }> {
    const raw = (rawInput ?? input) as Record<string, unknown>;
    input = parseBody(entryModeBalancesDraftSchema, input);
    await this.assertEntryModeActive();

    const hasUsdCash = 'usdCash' in raw;
    const hasHuaweiUnits = 'huaweiUnits' in raw;
    const hasHuaweiUsdPerUnit = 'huaweiUsdPerUnit' in raw;
    const hasCnyUnits = 'cnyUnits' in raw;
    const hasCnyUsdPerUnit = 'cnyUsdPerUnit' in raw;
    const hasEgpPerUsd = 'egpPerUsd' in raw;

    const hasBotUnspentUsd = 'botUnspentUsd' in raw;
    const hasBotUnspentEgp = 'botUnspentEgp' in raw;
    const hasStartWithoutBot = 'startWithoutBot' in raw;

    const hasBaseBalances =
      hasUsdCash ||
      hasHuaweiUnits ||
      hasHuaweiUsdPerUnit ||
      hasCnyUnits ||
      hasCnyUsdPerUnit ||
      hasEgpPerUsd;

    const hasBot = hasBotUnspentUsd || hasBotUnspentEgp || hasStartWithoutBot;

    // Whole Huawei units validation
    if (hasHuaweiUnits && input.huaweiUnits !== undefined && input.huaweiUnits !== null) {
      const dec = new Decimal(input.huaweiUnits);
      if (!dec.isInteger()) {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'Huawei points balance must be a whole integer',
          400,
        );
      }
      if (dec.gt(0) && (!input.huaweiUsdPerUnit || new Decimal(input.huaweiUsdPerUnit).lte(0))) {
        throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Rate required for Huawei units', 400);
      }
    }

    if (hasCnyUnits && input.cnyUnits !== undefined && input.cnyUnits !== null) {
      const cnyDec = new Decimal(input.cnyUnits);
      if (cnyDec.gt(0) && (!input.cnyUsdPerUnit || new Decimal(input.cnyUsdPerUnit).lte(0))) {
        throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Rate required for CNY units', 400);
      }
    }

    if (hasBot && input.startWithoutBot) {
      const usdNum = Number(input.botUnspentUsd ?? 0);
      const egpNum = Number(input.botUnspentEgp ?? 0);
      if (usdNum > 0 || egpNum > 0) {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'Bot deposits must be 0 when starting without bot',
          400,
        );
      }
    }

    return this.db.transaction(async (tx) => {
      await tx.exec(
        `UPDATE dbo.entry_mode_balances
         SET usd_cash = CASE WHEN @hasUsdCash = 1 THEN @usdCash ELSE usd_cash END,
             huawei_units = CASE WHEN @hasHuaweiUnits = 1 THEN @huaweiUnits ELSE huawei_units END,
             huawei_usd_per_unit = CASE WHEN @hasHuaweiUsdPerUnit = 1 THEN @huaweiUsdPerUnit ELSE huawei_usd_per_unit END,
             cny_units = CASE WHEN @hasCnyUnits = 1 THEN @cnyUnits ELSE cny_units END,
             cny_usd_per_unit = CASE WHEN @hasCnyUsdPerUnit = 1 THEN @cnyUsdPerUnit ELSE cny_usd_per_unit END,
             egp_per_usd = CASE WHEN @hasEgpPerUsd = 1 THEN @egpPerUsd ELSE egp_per_usd END,
             bot_unspent_usd = CASE WHEN @hasBotUnspentUsd = 1 THEN @botUnspentUsd ELSE bot_unspent_usd END,
             bot_unspent_egp = CASE WHEN @hasBotUnspentEgp = 1 THEN @botUnspentEgp ELSE bot_unspent_egp END,
             start_without_bot = CASE WHEN @hasStartWithoutBot = 1 THEN @startWithoutBot ELSE start_without_bot END,
             updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
        {
          hasUsdCash: hasUsdCash ? 1 : 0,
          usdCash: input.usdCash ?? null,
          hasHuaweiUnits: hasHuaweiUnits ? 1 : 0,
          huaweiUnits: input.huaweiUnits ?? null,
          hasHuaweiUsdPerUnit: hasHuaweiUsdPerUnit ? 1 : 0,
          huaweiUsdPerUnit: input.huaweiUsdPerUnit ?? null,
          hasCnyUnits: hasCnyUnits ? 1 : 0,
          cnyUnits: input.cnyUnits ?? null,
          hasCnyUsdPerUnit: hasCnyUsdPerUnit ? 1 : 0,
          cnyUsdPerUnit: input.cnyUsdPerUnit ?? null,
          hasEgpPerUsd: hasEgpPerUsd ? 1 : 0,
          egpPerUsd: input.egpPerUsd ?? null,
          hasBotUnspentUsd: hasBotUnspentUsd ? 1 : 0,
          botUnspentUsd: input.botUnspentUsd ?? null,
          hasBotUnspentEgp: hasBotUnspentEgp ? 1 : 0,
          botUnspentEgp: input.botUnspentEgp ?? null,
          hasStartWithoutBot: hasStartWithoutBot ? 1 : 0,
          startWithoutBot: input.startWithoutBot ? 1 : 0,
        },
      );

      // Invalidate section confirmations
      if (hasBaseBalances && hasBot) {
        await tx.exec(
          `UPDATE dbo.entry_mode_status
           SET balances_confirmed = 0, bot_confirmed = 0, updated_at = SYSUTCDATETIME()
           WHERE singleton_key = N'singleton'`,
        );
      } else if (hasBaseBalances) {
        await tx.exec(
          `UPDATE dbo.entry_mode_status
           SET balances_confirmed = 0, updated_at = SYSUTCDATETIME()
           WHERE singleton_key = N'singleton'`,
        );
      } else if (hasBot) {
        await tx.exec(
          `UPDATE dbo.entry_mode_status
           SET bot_confirmed = 0, updated_at = SYSUTCDATETIME()
           WHERE singleton_key = N'singleton'`,
        );
      }

      if (actor) {
        const section =
          hasBaseBalances && !hasBot ? 'balances' : !hasBaseBalances && hasBot ? 'bot' : 'balances';
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section },
        });
      }

      return { success: true };
    });
  }

  public async addEgpLot(input: EntryModeEgpLotDraft, actor?: Actor): Promise<{ id: string }> {
    input = parseBody(entryModeEgpLotDraftSchema, input);
    await this.assertEntryModeActive();

    const amount = parseMoney(input.amount);
    if (amount.lte(0)) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Lot amount must be positive', 400);
    }
    if (!input.rateSnapshot || parseMoney(input.rateSnapshot).lte(0)) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Lot exchange rate must be positive', 400);
    }

    const id = input.id ?? randomUUID();
    return this.db.transaction(async (tx) => {
      await tx.exec(
        `INSERT INTO dbo.entry_mode_egp_lots (id, amount, rate_snapshot, income_eligible, note)
         VALUES (@id, @amount, @rateSnapshot, 0, @note)`,
        {
          id,
          amount: toStorageString(amount),
          rateSnapshot: input.rateSnapshot ?? null,
          note: input.note ?? null,
        },
      );
      await tx.exec(
        `UPDATE dbo.entry_mode_status SET balances_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'egpLots', id },
        });
      }
      return { id };
    });
  }

  public async deleteEgpLot(id: string, actor?: Actor): Promise<{ success: boolean }> {
    await this.assertEntryModeActive();
    return this.db.transaction(async (tx) => {
      await tx.exec(`DELETE FROM dbo.entry_mode_egp_lots WHERE id = @id`, { id });
      await tx.exec(
        `UPDATE dbo.entry_mode_status SET balances_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'egpLots', action: 'delete', id },
        });
      }
      return { success: true };
    });
  }

  public async addStockDraft(
    input: EntryModeStockDraftInput,
    actor?: Actor,
  ): Promise<{ count: number; batchOperationId: string }> {
    input = parseBody(entryModeStockDraftInputSchema, input);
    await this.assertEntryModeActive();

    const product = await this.db.one<{ id: string }>(
      `SELECT id FROM dbo.products WHERE id = @productId AND archived_at IS NULL`,
      { productId: input.productId },
    );
    if (!product) {
      throw new DomainError(ErrorCode.NOT_FOUND, 'Product not found', 404);
    }

    const costPrice = parseMoney(input.costPrice);
    if (costPrice.lt(0)) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Cost price cannot be negative', 400);
    }

    const batchOperationId = input.operationId ?? randomUUID();
    const expiryDate = input.expiryDate ? new Date(input.expiryDate) : null;
    const vendorId = input.vendorId ?? null;

    // Normalize and check duplicate codes within batch
    const processedCodes: {
      raw: string;
      normalized: string;
      hash: string;
      cipher: string;
      iv: string;
      masked: string;
    }[] = [];

    const seenInBatch = new Set<string>();

    for (const raw of input.codes) {
      const normalized = normalizePinCode(raw);
      if (!normalized) continue;
      const hash = this.cipher.hash(normalized);
      if (seenInBatch.has(hash)) {
        throw new DomainError(
          ErrorCode.CONFLICT,
          `Duplicate code detected in batch: ${maskPinCode(raw)}`,
          409,
        );
      }
      seenInBatch.add(hash);

      const encrypted = this.cipher.encrypt(raw);
      processedCodes.push({
        raw,
        normalized,
        hash,
        cipher: encrypted.cipher,
        iv: encrypted.iv,
        masked: maskPinCode(raw),
      });
    }

    if (processedCodes.length === 0) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'No valid codes provided', 400);
    }

    return this.db.transaction(async (tx) => {
      // Check duplicate hashes against draft table entry_mode_stock
      const allHashes = processedCodes.map((c) => c.hash);
      for (let offset = 0; offset < allHashes.length; offset += 500) {
        const chunk = allHashes.slice(offset, offset + 500);
        const params: Record<string, string> = {};
        const placeholders = chunk.map((h, i) => {
          params[`h${i}`] = h;
          return `@h${i}`;
        });
        const existingDraft = await tx.one<{ maskedCode: string }>(
          `SELECT TOP 1 masked_code AS maskedCode FROM dbo.entry_mode_stock
           WHERE code_hash IN (${placeholders.join(', ')})`,
          params,
        );
        if (existingDraft) {
          throw new DomainError(
            ErrorCode.CONFLICT,
            `Code already exists in draft stock: ${existingDraft.maskedCode}`,
            409,
          );
        }

        // Check duplicate hashes against live pins
        const existingPin = await tx.one<{ id: string }>(
          `SELECT TOP 1 id FROM dbo.pins WHERE code_hash IN (${placeholders.join(', ')})`,
          params,
        );
        if (existingPin) {
          throw new DomainError(
            ErrorCode.CONFLICT,
            'Code already exists in live inventory pins',
            409,
          );
        }
      }

      // Insert chunked into entry_mode_stock
      for (let offset = 0; offset < processedCodes.length; offset += 100) {
        const chunk = processedCodes.slice(offset, offset + 100);
        const params: Record<string, SqlValue> = {
          productId: input.productId,
          costPrice: toStorageString(costPrice),
          expiryDate,
          vendorId,
          batchOperationId,
        };
        const values = chunk.map((item, i) => {
          params[`id${i}`] = randomUUID();
          params[`cipher${i}`] = item.cipher;
          params[`iv${i}`] = item.iv;
          params[`hash${i}`] = item.hash;
          params[`masked${i}`] = item.masked;
          return `(@id${i}, @productId, @cipher${i}, @iv${i}, @hash${i}, 1, @costPrice, @expiryDate, @vendorId, @masked${i}, @batchOperationId)`;
        });

        await tx.exec(
          `INSERT INTO dbo.entry_mode_stock
             (id, product_id, code_cipher, code_iv, code_hash, key_version,
              cost_price, expiry_date, vendor_id, masked_code, batch_operation_id)
           VALUES ${values.join(', ')}`,
          params,
        );
      }

      await tx.exec(
        `UPDATE dbo.entry_mode_status SET stock_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );

      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'stock', count: processedCodes.length, batchOperationId },
        });
      }

      return { count: processedCodes.length, batchOperationId };
    });
  }

  public async deleteStockDraft(id: string, actor?: Actor): Promise<{ success: boolean }> {
    await this.assertEntryModeActive();
    return this.db.transaction(async (tx) => {
      await tx.exec(`DELETE FROM dbo.entry_mode_stock WHERE id = @id`, { id });
      await tx.exec(
        `UPDATE dbo.entry_mode_status SET stock_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'stock', action: 'delete', id },
        });
      }
      return { success: true };
    });
  }

  public async deleteStockDraftBatch(
    batchOperationId: string,
    actor?: Actor,
  ): Promise<{ success: boolean }> {
    await this.assertEntryModeActive();
    return this.db.transaction(async (tx) => {
      await tx.exec(
        `DELETE FROM dbo.entry_mode_stock WHERE batch_operation_id = @batchOperationId`,
        {
          batchOperationId,
        },
      );
      await tx.exec(
        `UPDATE dbo.entry_mode_status SET stock_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'stock', action: 'deleteBatch', batchOperationId },
        });
      }
      return { success: true };
    });
  }

  public async getStockPackages(): Promise<EntryModeStockPackageDto[]> {
    await this.assertEntryModeActive();
    if (!this.openBot) {
      return [];
    }
    const bot = await this.openBot();
    try {
      const rows = await bot.query<{
        packageId: number | string;
        packageName: string;
        priceUsd: string;
        priceEgp: string;
        availableCount: number;
        soldCount: number;
        removedCount: number;
        costUsdPerCard: string | null;
        totalValueUsd: string;
      }>(
        `SELECT p.id AS packageId, p.name AS packageName,
                CONVERT(varchar(40), CAST(p.price_usd AS decimal(18,4))) AS priceUsd,
                CONVERT(varchar(40), CAST(p.price_egp AS decimal(18,4))) AS priceEgp,
                COALESCE(SUM(CASE WHEN pins.status = N'available' THEN 1 ELSE 0 END), 0) AS availableCount,
                COALESCE(SUM(CASE WHEN pins.status = N'sold' THEN 1 ELSE 0 END), 0) AS soldCount,
                COALESCE(SUM(CASE WHEN pins.status = N'removed' THEN 1 ELSE 0 END), 0) AS removedCount,
                MAX(CASE WHEN pins.status = N'available' THEN CONVERT(varchar(40), pins.acquisition_cost_usd) ELSE NULL END) AS costUsdPerCard,
                CONVERT(varchar(40), COALESCE(SUM(CASE WHEN pins.status = N'available' THEN pins.acquisition_cost_usd ELSE 0 END), 0)) AS totalValueUsd
         FROM dbo.gearup_packages p
         LEFT JOIN dbo.gearup_pins pins ON pins.package_id = p.id
         WHERE p.active = 1
         GROUP BY p.id, p.name, p.price_usd, p.price_egp
         ORDER BY p.id ASC`,
      );
      return rows.map((r) => ({
        packageId: String(r.packageId),
        packageName: r.packageName,
        priceUsd: r.priceUsd,
        priceEgp: r.priceEgp,
        availableCount: Number(r.availableCount),
        soldCount: Number(r.soldCount),
        removedCount: Number(r.removedCount),
        costUsdPerCard: r.costUsdPerCard,
        totalValueUsd: r.totalValueUsd,
      }));
    } finally {
      await bot.close().catch(() => {});
    }
  }

  public async updatePackageCost(
    packageId: string,
    input: EntryModePackageCostInput,
    actor?: Actor,
  ): Promise<{
    success: boolean;
    updatedCount: number;
    packageId: string;
    costUsd: string;
    oldTotalStockValueUsd?: string;
    newTotalStockValueUsd?: string;
  }> {
    await this.assertEntryModeActive();
    input = parseBody(entryModePackageCostInputSchema, input);

    if (!this.openBot) {
      throw new DomainError(
        ErrorCode.EXTERNAL_SERVICE_UNAVAILABLE,
        'Bot database connection is not configured',
        503,
      );
    }

    const costNum = parseMoney(input.costUsd);
    if (costNum.lt(0)) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Cost price cannot be negative', 400);
    }

    const bot = await this.openBot();
    let updatedCount: number | undefined;
    let oldTotalStockValueUsd: string | undefined;
    let newTotalStockValueUsd: string | undefined;
    try {
      const oldStockRow = await bot.one<{ total: string | null }>(
        `SELECT CONVERT(varchar(40), COALESCE(SUM(acquisition_cost_usd), 0)) AS total
         FROM dbo.gearup_pins WHERE status = N'available'`,
      );
      oldTotalStockValueUsd = toStorageString(parseMoney(oldStockRow?.total ?? '0'));

      // If confirmOverwrite is true: update ALL available pins for this package
      // If confirmOverwrite is not true: ONLY update available pins that have NO cost yet (acquisition_cost_usd IS NULL)
      const whereClause = input.confirmOverwrite
        ? `package_id = @packageId AND status = N'available'`
        : `package_id = @packageId AND status = N'available' AND acquisition_cost_usd IS NULL`;

      updatedCount = await bot.exec(
        `UPDATE dbo.gearup_pins
         SET acquisition_cost_usd = @costUsd
         WHERE ${whereClause}`,
        {
          packageId,
          costUsd: toStorageString(costNum),
        },
      );

      const newStockRow = await bot.one<{ total: string | null }>(
        `SELECT CONVERT(varchar(40), COALESCE(SUM(acquisition_cost_usd), 0)) AS total
         FROM dbo.gearup_pins WHERE status = N'available'`,
      );
      newTotalStockValueUsd = toStorageString(parseMoney(newStockRow?.total ?? '0'));
    } finally {
      await bot.close().catch(() => {});
    }

    await this.db.exec(
      `UPDATE dbo.entry_mode_status SET stock_confirmed = 0, updated_at = SYSUTCDATETIME()
       WHERE singleton_key = N'singleton'`,
    );

    if (actor) {
      await appendAudit(this.db, {
        action: AuditAction.EntryModeDraftUpdate,
        userId: actor.userId,
        ipAddress: actor.ipAddress,
        metadata: {
          section: 'stock',
          action: 'updatePackageCost',
          packageId,
          costUsd: toStorageString(costNum),
          confirmOverwrite: Boolean(input.confirmOverwrite),
          updatedCount: updatedCount ?? 0,
          oldTotalStockValueUsd,
          newTotalStockValueUsd,
        },
      });
    }

    return {
      success: true,
      updatedCount: updatedCount ?? 0,
      packageId,
      costUsd: toStorageString(costNum),
      oldTotalStockValueUsd: oldTotalStockValueUsd ?? '0.0000',
      newTotalStockValueUsd: newTotalStockValueUsd ?? '0.0000',
    };
  }

  public async addDebtDraft(input: EntryModeDebtDraft, actor?: Actor): Promise<{ id: string }> {
    input = parseBody(entryModeDebtDraftSchema, input);
    await this.assertEntryModeActive();

    const principal = parseMoney(input.principal);
    const paidAmount = parseMoney(input.paidAmount);
    if (principal.lte(0)) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Principal must be positive', 400);
    }
    if (paidAmount.lt(0) || paidAmount.gt(principal)) {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Paid amount must be between 0 and principal',
        400,
      );
    }

    const id = input.id ?? randomUUID();
    const dueDate = input.dueDate ? new Date(input.dueDate) : null;

    return this.db.transaction(async (tx) => {
      await tx.exec(
        `INSERT INTO dbo.entry_mode_debts
           (id, direction, person_name, contact_id, principal, paid_amount, currency, due_date, notes)
         VALUES
           (@id, @direction, @personName, @contactId, @principal, @paidAmount, @currency, @dueDate, @notes)`,
        {
          id,
          direction: input.direction,
          personName: input.personName.trim(),
          contactId: input.contactId ?? null,
          principal: toStorageString(principal),
          paidAmount: toStorageString(paidAmount),
          currency: input.currency,
          dueDate,
          notes: input.notes?.trim() || null,
        },
      );
      await tx.exec(
        `UPDATE dbo.entry_mode_status SET debts_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'debts', id },
        });
      }
      return { id };
    });
  }

  public async deleteDebtDraft(id: string, actor?: Actor): Promise<{ success: boolean }> {
    await this.assertEntryModeActive();
    return this.db.transaction(async (tx) => {
      await tx.exec(`DELETE FROM dbo.entry_mode_debts WHERE id = @id`, { id });
      await tx.exec(
        `UPDATE dbo.entry_mode_status SET debts_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'debts', action: 'delete', id },
        });
      }
      return { success: true };
    });
  }

  public async addBillDraft(input: EntryModeBillDraft, actor?: Actor): Promise<{ id: string }> {
    input = parseBody(entryModeBillDraftSchema, input);
    await this.assertEntryModeActive();

    const amount = parseMoney(input.amount);
    if (amount.lte(0)) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Amount must be positive', 400);
    }

    const id = input.id ?? randomUUID();
    const anchorDate = new Date(input.anchorDate);
    const nextDueDate = new Date(input.nextDueDate);

    return this.db.transaction(async (tx) => {
      await tx.exec(
        `INSERT INTO dbo.entry_mode_bills
           (id, name, amount, frequency, interval, anchor_date, next_due_date, category_id)
         VALUES
           (@id, @name, @amount, @frequency, @interval, @anchorDate, @nextDueDate, @categoryId)`,
        {
          id,
          name: input.name.trim(),
          amount: toStorageString(amount),
          frequency: input.frequency,
          interval: input.interval,
          anchorDate,
          nextDueDate,
          categoryId: input.categoryId ?? null,
        },
      );
      await tx.exec(
        `UPDATE dbo.entry_mode_status SET bills_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'bills', id },
        });
      }
      return { id };
    });
  }

  public async deleteBillDraft(id: string, actor?: Actor): Promise<{ success: boolean }> {
    await this.assertEntryModeActive();
    return this.db.transaction(async (tx) => {
      await tx.exec(`DELETE FROM dbo.entry_mode_bills WHERE id = @id`, { id });
      await tx.exec(
        `UPDATE dbo.entry_mode_status SET bills_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'bills', action: 'delete', id },
        });
      }
      return { success: true };
    });
  }

  public async addInvestmentDraft(
    input: EntryModeInvestmentDraft,
    actor?: Actor,
  ): Promise<{ id: string }> {
    input = parseBody(entryModeInvestmentDraftSchema, input);
    await this.assertEntryModeActive();

    const amountEgp = parseMoney(input.amountEgp);
    if (amountEgp.lte(0)) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Amount EGP must be positive', 400);
    }

    const id = input.id ?? randomUUID();
    const startDate = new Date(input.startDate);

    return this.db.transaction(async (tx) => {
      await tx.exec(
        `INSERT INTO dbo.entry_mode_investments
           (id, name, kind, amount_egp, start_date, details_json)
         VALUES
           (@id, @name, @kind, @amountEgp, @startDate, @detailsJson)`,
        {
          id,
          name: input.name.trim(),
          kind: input.kind,
          amountEgp: toStorageString(amountEgp),
          startDate,
          detailsJson: input.detailsJson ?? null,
        },
      );
      await tx.exec(
        `UPDATE dbo.entry_mode_status SET investments_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'investments', id },
        });
      }
      return { id };
    });
  }

  public async deleteInvestmentDraft(id: string, actor?: Actor): Promise<{ success: boolean }> {
    await this.assertEntryModeActive();
    return this.db.transaction(async (tx) => {
      await tx.exec(`DELETE FROM dbo.entry_mode_investments WHERE id = @id`, { id });
      await tx.exec(
        `UPDATE dbo.entry_mode_status SET investments_confirmed = 0, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section: 'investments', action: 'delete', id },
        });
      }
      return { success: true };
    });
  }

  public async confirmSection(
    section: EntryModeSection,
    confirmed: boolean,
    actor?: Actor,
  ): Promise<{ success: boolean }> {
    await this.assertEntryModeActive();
    const colName = `${section}_confirmed`;
    const allowed = [
      'balances_confirmed',
      'stock_confirmed',
      'debts_confirmed',
      'bills_confirmed',
      'investments_confirmed',
      'bot_confirmed',
    ];
    if (!allowed.includes(colName)) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Invalid section', 400);
    }

    return this.db.transaction(async (tx) => {
      await tx.exec(
        `UPDATE dbo.entry_mode_status
         SET ${colName} = @confirmed, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
        { confirmed: confirmed ? 1 : 0 },
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { section, confirmed },
        });
      }
      return { success: true };
    });
  }

  public async acknowledgeBackup(actor?: Actor): Promise<{ success: boolean }> {
    await this.assertEntryModeActive();
    return this.db.transaction(async (tx) => {
      await tx.exec(
        `UPDATE dbo.entry_mode_status
         SET backup_acknowledged = 1, updated_at = SYSUTCDATETIME()
         WHERE singleton_key = N'singleton'`,
      );
      if (actor) {
        await appendAudit(tx, {
          action: AuditAction.EntryModeDraftUpdate,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { action: 'acknowledgeBackup' },
        });
      }
      return { success: true };
    });
  }

  private async computeDraftContentHash(tx?: Sql): Promise<string> {
    const db = tx ?? this.db;
    const b = await db.one(
      `SELECT * FROM dbo.entry_mode_balances WHERE singleton_key = N'singleton'`,
    );
    const l = await db.query(
      `SELECT id, amount, rate_snapshot FROM dbo.entry_mode_egp_lots ORDER BY id`,
    );
    const s = await db.query(
      `SELECT id, product_id, code_hash, cost_price FROM dbo.entry_mode_stock ORDER BY id`,
    );
    const d = await db.query(
      `SELECT id, direction, principal, paid_amount, currency FROM dbo.entry_mode_debts ORDER BY id`,
    );
    const bi = await db.query(
      `SELECT id, amount, frequency, interval, anchor_date, next_due_date FROM dbo.entry_mode_bills ORDER BY id`,
    );
    const inv = await db.query(
      `SELECT id, kind, amount_egp, start_date FROM dbo.entry_mode_investments ORDER BY id`,
    );
    const conf = await db.one(
      `SELECT balances_confirmed, stock_confirmed, debts_confirmed, bills_confirmed, investments_confirmed, bot_confirmed, backup_acknowledged FROM dbo.entry_mode_status WHERE singleton_key = N'singleton'`,
    );

    let botStockFingerprint = '';
    if (this.openBot) {
      try {
        const bot = await this.openBot();
        try {
          const rows = await bot.query<{ id: number | string; cost: string | null; avail: number }>(
            `SELECT p.id,
                    COALESCE(SUM(CASE WHEN pins.status = N'available' THEN 1 ELSE 0 END), 0) AS avail,
                    MAX(CASE WHEN pins.status = N'available' THEN CONVERT(varchar(40), pins.acquisition_cost_usd) ELSE NULL END) AS cost
             FROM dbo.gearup_packages p
             LEFT JOIN dbo.gearup_pins pins ON pins.package_id = p.id
             WHERE p.active = 1
             GROUP BY p.id ORDER BY p.id`,
          );
          botStockFingerprint = JSON.stringify(rows);
        } finally {
          await bot.close().catch(() => {});
        }
      } catch {
        // Ignore bot unreachable during content hash calculation
      }
    }

    return createHash('sha256')
      .update(canonicalJson({ b, l, s, d, bi, inv, conf, botStockFingerprint }))
      .digest('hex');
  }

  private generateHmacToken(contentHash: string, timestamp: number): string {
    if (!this.env.config.pinHmacKey || this.env.config.pinHmacKey.length < 32) {
      throw new DomainError(
        ErrorCode.INTERNAL,
        'PIN_HMAC_KEY is missing or invalid in environment. Cannot generate secure preview token.',
        500,
      );
    }
    const payload = `${contentHash}|${timestamp}`;
    const hmac = createHmac('sha256', this.env.config.pinHmacKey).update(payload).digest('hex');
    return `${timestamp}.${hmac}`;
  }

  private verifyHmacToken(token: string, currentContentHash: string, nowMs: number): boolean {
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const timestamp = Number(parts[0]);
    const signature = parts[1]!;
    if (
      !Number.isFinite(timestamp) ||
      nowMs - timestamp > TOKEN_EXPIRY_MS ||
      timestamp > nowMs + 60_000
    ) {
      return false;
    }
    const expected = createHmac('sha256', this.env.config.pinHmacKey)
      .update(`${currentContentHash}|${timestamp}`)
      .digest('hex');

    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    if (left.length === 0 || left.length !== right.length) return false;
    return timingSafeEqual(left, right);
  }

  public async preview(tx?: Sql): Promise<EntryModePreviewDto> {
    await this.assertEntryModeActive(tx);
    const db = tx ?? this.db;

    const statusRow = await db.one<{
      balancesConfirmed: boolean;
      stockConfirmed: boolean;
      debtsConfirmed: boolean;
      billsConfirmed: boolean;
      investmentsConfirmed: boolean;
      botConfirmed: boolean;
      backupAcknowledged: boolean;
    }>(
      `SELECT balances_confirmed AS balancesConfirmed, stock_confirmed AS stockConfirmed,
              debts_confirmed AS debtsConfirmed, bills_confirmed AS billsConfirmed,
              investments_confirmed AS investmentsConfirmed, bot_confirmed AS botConfirmed,
              backup_acknowledged AS backupAcknowledged
       FROM dbo.entry_mode_status WHERE singleton_key = N'singleton'`,
    );
    const balancesRow = await db.one<{
      usdCash: string | null;
      huaweiUnits: string | null;
      huaweiUsdPerUnit: string | null;
      cnyUnits: string | null;
      cnyUsdPerUnit: string | null;
      egpPerUsd: string | null;
      botUnspentUsd: string | null;
      botUnspentEgp: string | null;
      startWithoutBot: boolean;
    }>(
      `SELECT CONVERT(varchar(40), usd_cash) AS usdCash,
              CONVERT(varchar(40), huawei_units) AS huaweiUnits,
              CONVERT(varchar(40), huawei_usd_per_unit) AS huaweiUsdPerUnit,
              CONVERT(varchar(40), cny_units) AS cnyUnits,
              CONVERT(varchar(40), cny_usd_per_unit) AS cnyUsdPerUnit,
              CONVERT(varchar(40), egp_per_usd) AS egpPerUsd,
              CONVERT(varchar(40), bot_unspent_usd) AS botUnspentUsd,
              CONVERT(varchar(40), bot_unspent_egp) AS botUnspentEgp,
              start_without_bot AS startWithoutBot
       FROM dbo.entry_mode_balances WHERE singleton_key = N'singleton'`,
    );
    const egpLots = await db.query<{ amount: string; rateSnapshot: string | null }>(
      `SELECT CONVERT(varchar(40), amount) AS amount,
              CONVERT(varchar(40), rate_snapshot) AS rateSnapshot
       FROM dbo.entry_mode_egp_lots`,
    );
    const stockRows = await db.query<{ costPrice: string }>(
      `SELECT CONVERT(varchar(40), cost_price) AS costPrice FROM dbo.entry_mode_stock`,
    );
    const debts = await db.query<{
      direction: string;
      principal: string;
      paidAmount: string;
      currency: string;
    }>(
      `SELECT direction, CONVERT(varchar(40), principal) AS principal,
              CONVERT(varchar(40), paid_amount) AS paidAmount, currency
       FROM dbo.entry_mode_debts`,
    );
    const bills = await db.query<{ amount: string }>(
      `SELECT CONVERT(varchar(40), amount) AS amount FROM dbo.entry_mode_bills`,
    );
    const investments = await db.query<{ amountEgp: string }>(
      `SELECT CONVERT(varchar(40), amount_egp) AS amountEgp FROM dbo.entry_mode_investments`,
    );
    const egpWallet = await db
      .one<{ balance: string }>(
        `SELECT CONVERT(varchar(40), balance) AS balance FROM dbo.wallets WHERE asset = N'EGP'`,
      )
      .catch(() => null);
    const egpWalletBalance = new Decimal(egpWallet?.balance ?? '0');

    const errors: EntryModeValidationIssue[] = [];
    const warnings: EntryModeValidationIssue[] = [];

    const egpPerUsdStr = balancesRow?.egpPerUsd ?? null;
    const egpPerUsd = egpPerUsdStr ? new Decimal(egpPerUsdStr) : null;
    const huaweiRate = balancesRow?.huaweiUsdPerUnit
      ? new Decimal(balancesRow.huaweiUsdPerUnit)
      : null;
    const cnyRate = balancesRow?.cnyUsdPerUnit ? new Decimal(balancesRow.cnyUsdPerUnit) : null;

    // 1. Balances validation
    const usdCash = new Decimal(balancesRow?.usdCash ?? '0');
    const huaweiUnits = new Decimal(balancesRow?.huaweiUnits ?? '0');
    const cnyUnits = new Decimal(balancesRow?.cnyUnits ?? '0');
    const botUnspentUsd = new Decimal(balancesRow?.botUnspentUsd ?? '0');
    const botUnspentEgp = new Decimal(balancesRow?.botUnspentEgp ?? '0');
    const startWithoutBot = Boolean(balancesRow?.startWithoutBot);

    if (huaweiUnits.gt(0) && (!huaweiRate || huaweiRate.lte(0))) {
      errors.push({
        path: 'balances.huaweiUsdPerUnit',
        messageEn: 'Huawei USD cost per unit is required when points balance > 0',
        messageAr: 'سعر تكلفة نقطة هواوي بالدولار مطلوب عند وجود رصيد',
      });
    }
    if (!huaweiUnits.isInteger()) {
      errors.push({
        path: 'balances.huaweiUnits',
        messageEn: 'Huawei points must be a whole number',
        messageAr: 'نقاط هواوي يجب أن تكون رقماً صحيحاً',
      });
    }
    if (cnyUnits.gt(0) && (!cnyRate || cnyRate.lte(0))) {
      errors.push({
        path: 'balances.cnyUsdPerUnit',
        messageEn: 'CNY USD cost per unit is required when CNY balance > 0',
        messageAr: 'سعر تكلفة اليوان بالدولار مطلوب عند وجود رصيد',
      });
    }

    // Baseline EGP rate required if EGP exists anywhere
    const hasEgp =
      egpWalletBalance.gt(0) ||
      egpLots.length > 0 ||
      investments.length > 0 ||
      botUnspentEgp.gt(0) ||
      debts.some((d) => d.currency === 'EGP');

    if (hasEgp && (!egpPerUsd || egpPerUsd.lte(0))) {
      errors.push({
        path: 'balances.egpPerUsd',
        messageEn: 'EGP exchange rate is missing',
        messageAr: 'سعر صرف الجنيه مفقود',
      });
    }

    // EGP lots rate check
    let totalEgpBalance = new Decimal(0);
    egpLots.forEach((lot, i) => {
      const lotAmt = new Decimal(lot.amount);
      totalEgpBalance = totalEgpBalance.plus(lotAmt);
      const lotRate = lot.rateSnapshot ? new Decimal(lot.rateSnapshot) : egpPerUsd;
      if (!lotRate || lotRate.lte(0)) {
        errors.push({
          path: `egpLots[${i}].rateSnapshot`,
          messageEn: `Exchange rate is required for EGP lot ${i + 1}`,
          messageAr: `سعر الصرف مطلوب لدفعة الجنيه رقم ${i + 1}`,
        });
      }
    });
    // Total Capital values EGP at TODAY'S rate (egpPerUsd), not historical lot acquisition rates.
    const totalEgpValueUsd =
      egpPerUsd && egpPerUsd.gt(0) ? totalEgpBalance.div(egpPerUsd) : new Decimal(0);

    // Stock value
    let totalStockValueUsd = new Decimal(0);
    let totalStockCount = stockRows.length;
    for (const s of stockRows) {
      totalStockValueUsd = totalStockValueUsd.plus(s.costPrice);
    }

    if (this.openBot) {
      try {
        const bot = await this.openBot();
        try {
          const botPackages = await bot.query<{
            packageId: number | string;
            packageName: string;
            availableCount: number;
            unpricedCount: number;
            packageStockValueUsd: string;
          }>(
            `SELECT p.id AS packageId, p.name AS packageName,
                    COALESCE(SUM(CASE WHEN pins.status = N'available' THEN 1 ELSE 0 END), 0) AS availableCount,
                    COALESCE(SUM(CASE WHEN pins.status = N'available' AND pins.acquisition_cost_usd IS NULL THEN 1 ELSE 0 END), 0) AS unpricedCount,
                    COALESCE(SUM(CASE WHEN pins.status = N'available' THEN pins.acquisition_cost_usd ELSE 0 END), 0) AS packageStockValueUsd
             FROM dbo.gearup_packages p
             LEFT JOIN dbo.gearup_pins pins ON pins.package_id = p.id
             WHERE p.active = 1
             GROUP BY p.id, p.name`,
          );

          for (const pkg of botPackages) {
            const avail = Number(pkg.availableCount);
            const unpriced = Number(pkg.unpricedCount);
            if (avail > 0) {
              totalStockCount += avail;
              totalStockValueUsd = totalStockValueUsd.plus(pkg.packageStockValueUsd);
              if (unpriced > 0) {
                errors.push({
                  path: `stock.package.${pkg.packageId}`,
                  messageEn: `Package "${pkg.packageName}" has ${unpriced} available codes without acquisition cost`,
                  messageAr: `الباقة "${pkg.packageName}" تحتوي على ${unpriced} كود متاح بدون تحديد تكلفة الشراء`,
                });
              }
            }
          }
        } finally {
          await bot.close().catch(() => {});
        }
      } catch {
        // If bot db temporarily unreachable, handled by bot connection check
      }
    }

    // Huawei & CNY values
    const huaweiValueUsd = huaweiRate ? huaweiUnits.times(huaweiRate) : new Decimal(0);
    const cnyValueUsd = cnyRate ? cnyUnits.times(cnyRate) : new Decimal(0);

    // Investments
    let totalInvestmentsEgp = new Decimal(0);
    for (const inv of investments) {
      totalInvestmentsEgp = totalInvestmentsEgp.plus(inv.amountEgp);
    }
    const investmentsValueUsd =
      egpPerUsd && egpPerUsd.gt(0) ? totalInvestmentsEgp.div(egpPerUsd) : new Decimal(0);

    // Debts
    let debtsLentUsd = new Decimal(0);
    let debtsBorrowedUsd = new Decimal(0);
    for (const d of debts) {
      const remaining = new Decimal(d.principal).minus(d.paidAmount);
      let valUsd = new Decimal(0);
      if (d.currency === 'USD') {
        valUsd = remaining;
      } else if (d.currency === 'EGP') {
        if (egpPerUsd && egpPerUsd.gt(0)) valUsd = remaining.div(egpPerUsd);
      } else if (d.currency === 'CNY') {
        if (cnyRate && cnyRate.gt(0)) valUsd = remaining.times(cnyRate);
      }
      if (d.direction === 'Lent') debtsLentUsd = debtsLentUsd.plus(valUsd);
      else debtsBorrowedUsd = debtsBorrowedUsd.plus(valUsd);
    }
    const debtsNetUsd = debtsLentUsd.minus(debtsBorrowedUsd);

    // Bot check
    let botUnspentTotalUsd = botUnspentUsd;
    if (botUnspentEgp.gt(0) && egpPerUsd && egpPerUsd.gt(0)) {
      botUnspentTotalUsd = botUnspentTotalUsd.plus(botUnspentEgp.div(egpPerUsd));
    }

    if (startWithoutBot) {
      if (botUnspentUsd.gt(0) || botUnspentEgp.gt(0)) {
        errors.push({
          path: 'bot.startWithoutBot',
          messageEn: 'Bot opening deposits must be 0 when starting without bot',
          messageAr: 'إيداعات البوت يجب أن تكون صفراً عند البدء بدون بوت',
        });
      }
    } else {
      if (!this.openBot) {
        errors.push({
          path: 'bot.connection',
          messageEn: 'Bot database connection is not configured in environment',
          messageAr: 'اتصال قاعدة بيانات البوت غير مهيأ في بيئة التشغيل',
        });
      } else {
        try {
          const botDb = await this.openBot();
          const markRow = await botDb.one<{ mark: number }>(
            `SELECT ISNULL(MAX(id), 0) AS mark FROM dbo.integration_events`,
          );
          const mark = markRow?.mark ?? 0;

          let actualUsd = new Decimal(0);
          let actualEgp = new Decimal(0);

          const hasUserBalances = await botDb.one<{ hasCols: number }>(
            `SELECT CASE WHEN COL_LENGTH(N'dbo.users', N'balance_usd') IS NOT NULL
                         THEN 1 ELSE 0 END AS hasCols`,
          );

          if (hasUserBalances?.hasCols === 1) {
            const userBal = await botDb.one<{ totalUsd: string | null; totalEgp: string | null }>(
              `SELECT CONVERT(varchar(40), SUM(ISNULL(balance_usd, 0))) AS totalUsd,
                      CONVERT(varchar(40), SUM(ISNULL(balance_egp, 0))) AS totalEgp
               FROM dbo.users`,
            );
            actualUsd = new Decimal(userBal?.totalUsd ?? '0');
            actualEgp = new Decimal(userBal?.totalEgp ?? '0');
          } else if (mark > 0) {
            const botBalances = await botDb.query<{
              currency: string;
              deposits: string;
              purchases: string;
            }>(
              `SELECT currency,
                      CONVERT(varchar(40), SUM(CASE WHEN event_kind = N'DepositCredited' THEN amount ELSE 0 END)) AS deposits,
                      CONVERT(varchar(40), SUM(CASE WHEN event_kind = N'GearUpPurchased' THEN amount ELSE 0 END)) AS purchases
               FROM dbo.integration_events
               WHERE id <= @mark
               GROUP BY currency`,
              { mark: String(mark) },
            );
            actualUsd = new Decimal(
              botBalances.find((r) => r.currency.toUpperCase() === 'USD')?.deposits ?? '0',
            ).minus(botBalances.find((r) => r.currency.toUpperCase() === 'USD')?.purchases ?? '0');
            actualEgp = new Decimal(
              botBalances.find((r) => r.currency.toUpperCase() === 'EGP')?.deposits ?? '0',
            ).minus(botBalances.find((r) => r.currency.toUpperCase() === 'EGP')?.purchases ?? '0');
          }

          if (!actualUsd.equals(botUnspentUsd) || !actualEgp.equals(botUnspentEgp)) {
            errors.push({
              path: 'bot.balance',
              messageEn: `Bot balance mismatch: entered USD=${botUnspentUsd.toFixed(4)}, EGP=${botUnspentEgp.toFixed(4)} vs bot USD=${actualUsd.toFixed(4)}, EGP=${actualEgp.toFixed(4)}`,
              messageAr: `عدم تطابق رصيد البوت: المدخل دولار=${botUnspentUsd.toFixed(4)}, جنيه=${botUnspentEgp.toFixed(4)} مقابل البوت دولار=${actualUsd.toFixed(4)}, جنيه=${actualEgp.toFixed(4)}`,
            });
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push({
            path: 'bot.connection',
            messageEn: `Cannot connect to bot database: ${msg}`,
            messageAr: `تعذر الاتصال بقاعدة بيانات البوت: ${msg}`,
          });
        }
      }
    }

    // Section confirmations check
    const secStatus = {
      balances: Boolean(statusRow?.balancesConfirmed),
      stock: Boolean(statusRow?.stockConfirmed),
      debts: Boolean(statusRow?.debtsConfirmed),
      bills: Boolean(statusRow?.billsConfirmed),
      investments: Boolean(statusRow?.investmentsConfirmed),
      bot: Boolean(statusRow?.botConfirmed),
    };

    for (const [sec, ok] of Object.entries(secStatus)) {
      if (!ok) {
        warnings.push({
          path: `sections.${sec}`,
          messageEn: `Section "${sec}" is not confirmed`,
          messageAr: `القسم "${sec}" لم يتم تأكيده بعد`,
        });
      }
    }

    // Total opening capital (Stock + Physical Wallets + Investments + Net Debts)
    // Bot unspent deposits are tracked as virtual analytics and are already inside real opening wallets.
    const totalCapitalUsd = usdCash
      .plus(totalStockValueUsd)
      .plus(totalEgpValueUsd)
      .plus(huaweiValueUsd)
      .plus(cnyValueUsd)
      .plus(investmentsValueUsd)
      .plus(debtsNetUsd);

    const allConfirmed = Object.values(secStatus).every(Boolean);
    const canGoLive = errors.length === 0 && allConfirmed;

    const draftHash = await this.computeDraftContentHash(db);
    const nowMs = this.clock.now().getTime();
    const previewToken = this.generateHmacToken(draftHash, nowMs);

    return {
      totalCapitalUsd: toStorageString(totalCapitalUsd),
      openingProfitUsd: '0.0000',
      breakdown: {
        usdCashBalance: toStorageString(usdCash),
        stockCount: totalStockCount,
        stockValueUsd: toStorageString(totalStockValueUsd),
        egpBalance: toStorageString(totalEgpBalance),
        egpValueUsd: toStorageString(totalEgpValueUsd),
        huaweiUnits: toStorageString(huaweiUnits),
        huaweiValueUsd: toStorageString(huaweiValueUsd),
        cnyUnits: toStorageString(cnyUnits),
        cnyValueUsd: toStorageString(cnyValueUsd),
        investmentsPrincipalEgp: toStorageString(totalInvestmentsEgp),
        investmentsValueUsd: toStorageString(investmentsValueUsd),
        botUnspentUsd: toStorageString(botUnspentUsd),
        botUnspentEgp: toStorageString(botUnspentEgp),
        botUnspentTotalUsd: toStorageString(botUnspentTotalUsd),
        debtsLentUsd: toStorageString(debtsLentUsd),
        debtsBorrowedUsd: toStorageString(debtsBorrowedUsd),
        debtsNetUsd: toStorageString(debtsNetUsd),
      },
      rates: {
        egpPerUsd: egpPerUsdStr,
        huaweiUsdPerUnit: balancesRow?.huaweiUsdPerUnit ?? null,
        cnyUsdPerUnit: balancesRow?.cnyUsdPerUnit ?? null,
      },
      sections: {
        balances: { confirmed: secStatus.balances, count: 1 },
        stock: { confirmed: secStatus.stock, count: totalStockCount },
        debts: { confirmed: secStatus.debts, count: debts.length },
        bills: { confirmed: secStatus.bills, count: bills.length },
        investments: { confirmed: secStatus.investments, count: investments.length },
        bot: { confirmed: secStatus.bot, count: 1 },
      },
      errors,
      warnings,
      previewToken,
      canGoLive,
    };
  }

  public async goLive(
    input: GoLiveInput,
    actor: Actor,
    options?: {
      failAt?:
        | 'balances'
        | 'stock'
        | 'debts'
        | 'bills'
        | 'investments'
        | 'snapshot'
        | 'bot_window'
        | 'commit';
    },
  ): Promise<{ success: boolean; liveAt: string; operationId: string }> {
    if (options?.failAt && process.env.NODE_ENV !== 'test') {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Failure injection only permitted in test environment',
        403,
      );
    }
    input = parseBody(goLiveInputSchema, input);

    const now = this.clock.now();
    const operationId = input.operationId;

    return this.db.transaction(async (tx) => {
      return runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'entry_mode.go_live',
          canonicalPayload: {
            previewToken: input.previewToken,
            confirmation: input.confirmation,
            backupAcknowledged: input.backupAcknowledged,
          },
        },
        async () => {
          // Lock bookkeeping_state and entry_mode_status
          const bookkeeping = await tx.one<{ initializedAt: Date | null }>(
            `SELECT initialized_at AS initializedAt
             FROM dbo.bookkeeping_state WITH (UPDLOCK, HOLDLOCK)
             WHERE singleton_key = N'singleton'`,
          );
          if (bookkeeping?.initializedAt !== null) {
            throw new DomainError(
              ErrorCode.BOOKKEEPING_ALREADY_INITIALIZED,
              'Application is already LIVE',
              409,
            );
          }

          // Lock wallets
          await tx.query(
            `SELECT asset FROM dbo.wallets WITH (UPDLOCK, HOLDLOCK)
             WHERE asset IN ('CNY', 'EGP', 'HUAWEI', 'USD') ORDER BY asset ASC`,
          );

          // Recompute preview inside transaction
          const currentDraftHash = await this.computeDraftContentHash(tx);
          const isTokenValid = this.verifyHmacToken(
            input.previewToken,
            currentDraftHash,
            now.getTime(),
          );
          if (!isTokenValid) {
            throw new DomainError(
              ErrorCode.CONFLICT,
              'Preview token is invalid, expired, or draft content has changed. Please re-preview and confirm.',
              409,
            );
          }

          const previewResult = await this.preview(tx);
          const rateError = previewResult.errors.find((e) => e.path === 'balances.egpPerUsd');
          if (rateError) {
            throw new DomainError(ErrorCode.RATE_NOT_CONFIGURED, rateError.messageEn, 400);
          }
          const nonBotErrors = previewResult.errors.filter((e) => e.path !== 'bot.balance');
          const allConfirmed = Object.values(previewResult.sections).every((s) => s.confirmed);
          if (nonBotErrors.length > 0 || !allConfirmed) {
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              `Go Live blocked: ${previewResult.errors.map((e) => e.messageEn).join('; ')}`,
              400,
            );
          }

          // Fetch all draft records
          const balances = await tx.one<{
            usdCash: string | null;
            huaweiUnits: string | null;
            huaweiUsdPerUnit: string | null;
            cnyUnits: string | null;
            cnyUsdPerUnit: string | null;
            egpPerUsd: string | null;
            botUnspentUsd: string | null;
            botUnspentEgp: string | null;
            startWithoutBot: boolean;
          }>(
            `SELECT CONVERT(varchar(40), usd_cash) AS usdCash,
                    CONVERT(varchar(40), huawei_units) AS huaweiUnits,
                    CONVERT(varchar(40), huawei_usd_per_unit) AS huaweiUsdPerUnit,
                    CONVERT(varchar(40), cny_units) AS cnyUnits,
                    CONVERT(varchar(40), cny_usd_per_unit) AS cnyUsdPerUnit,
                    CONVERT(varchar(40), egp_per_usd) AS egpPerUsd,
                    CONVERT(varchar(40), bot_unspent_usd) AS botUnspentUsd,
                    CONVERT(varchar(40), bot_unspent_egp) AS botUnspentEgp,
                    start_without_bot AS startWithoutBot
             FROM dbo.entry_mode_balances WITH (UPDLOCK, HOLDLOCK) WHERE singleton_key = N'singleton'`,
          );
          const egpLots = await tx.query<{
            id: string;
            amount: string;
            rateSnapshot: string | null;
          }>(
            `SELECT id, CONVERT(varchar(40), amount) AS amount,
                    CONVERT(varchar(40), rate_snapshot) AS rateSnapshot
             FROM dbo.entry_mode_egp_lots WITH (UPDLOCK, HOLDLOCK) ORDER BY created_at ASC`,
          );
          const stock = await tx.query<{
            id: string;
            productId: string;
            codeCipher: string;
            codeIv: string;
            codeHash: string;
            keyVersion: number;
            costPrice: string;
            expiryDate: Date | null;
            vendorId: string | null;
          }>(
            `SELECT id, product_id AS productId, code_cipher AS codeCipher,
                    code_iv AS codeIv, code_hash AS codeHash, key_version AS keyVersion,
                    CONVERT(varchar(40), cost_price) AS costPrice,
                    expiry_date AS expiryDate, vendor_id AS vendorId
             FROM dbo.entry_mode_stock WITH (UPDLOCK, HOLDLOCK)`,
          );
          const debts = await tx.query<{
            id: string;
            direction: string;
            personName: string;
            contactId: string | null;
            principal: string;
            paidAmount: string;
            currency: string;
            dueDate: Date | null;
            notes: string | null;
          }>(
            `SELECT id, direction, person_name AS personName, contact_id AS contactId,
                    CONVERT(varchar(40), principal) AS principal,
                    CONVERT(varchar(40), paid_amount) AS paidAmount,
                    currency, due_date AS dueDate, notes
             FROM dbo.entry_mode_debts WITH (UPDLOCK, HOLDLOCK)`,
          );
          const bills = await tx.query<{
            id: string;
            name: string;
            amount: string;
            frequency: string;
            interval: number;
            anchorDate: Date;
            nextDueDate: Date;
            categoryId: string | null;
          }>(
            `SELECT id, name, CONVERT(varchar(40), amount) AS amount,
                    frequency, interval, anchor_date AS anchorDate,
                    next_due_date AS nextDueDate, category_id AS categoryId
             FROM dbo.entry_mode_bills WITH (UPDLOCK, HOLDLOCK)`,
          );
          const investments = await tx.query<{
            id: string;
            name: string;
            kind: string;
            amountEgp: string;
            startDate: Date;
            detailsJson: string | null;
          }>(
            `SELECT id, name, kind, CONVERT(varchar(40), amount_egp) AS amountEgp,
                    start_date AS startDate, details_json AS detailsJson
             FROM dbo.entry_mode_investments WITH (UPDLOCK, HOLDLOCK)`,
          );

          // Re-verify duplicate pin hashes against live pins
          for (const s of stock) {
            const collision = await tx.one<{ id: string }>(
              `SELECT id FROM dbo.pins WHERE code_hash = @hash`,
              { hash: s.codeHash },
            );
            if (collision) {
              throw new DomainError(
                ErrorCode.CONFLICT,
                'Stock code collision detected against live inventory',
                409,
              );
            }
          }

          // 1. Bot handling
          const startWithoutBot = Boolean(balances?.startWithoutBot);
          const enteredBotUsd = new Decimal(balances?.botUnspentUsd ?? '0');
          const enteredBotEgp = new Decimal(balances?.botUnspentEgp ?? '0');

          if (startWithoutBot) {
            if (enteredBotUsd.gt(0) || enteredBotEgp.gt(0)) {
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Bot deposits must be 0 when starting without bot',
                400,
              );
            }
            await tx.exec(
              `UPDATE dbo.bot_integration_state
               SET opening_usd_deposit = 0, opening_egp_deposit = 0, opening_egp_rate = NULL WHERE id = 1`,
            );
          } else {
            if (!this.openBot) {
              throw new DomainError(
                ErrorCode.CONFLICT,
                'Bot database connection is not configured',
                409,
              );
            }
            const botDb = await this.openBot();
            const markRow = await botDb.one<{ mark: number }>(
              `SELECT ISNULL(MAX(id), 0) AS mark FROM dbo.integration_events`,
            );
            const mark = markRow?.mark ?? 0;
            if (mark === 0) {
              throw new DomainError(
                ErrorCode.CONFLICT,
                'Bot outbox watermark cannot be 0. Complete bot setup or choose start without bot.',
                409,
              );
            }

            let actualUsd: Decimal;
            let actualEgp: Decimal;

            const hasUserBalances = await botDb.one<{ hasCols: number }>(
              `SELECT CASE WHEN COL_LENGTH(N'dbo.users', N'balance_usd') IS NOT NULL
                           THEN 1 ELSE 0 END AS hasCols`,
            );

            if (hasUserBalances?.hasCols === 1) {
              const userBal = await botDb.one<{ totalUsd: string | null; totalEgp: string | null }>(
                `SELECT CONVERT(varchar(40), SUM(ISNULL(balance_usd, 0))) AS totalUsd,
                        CONVERT(varchar(40), SUM(ISNULL(balance_egp, 0))) AS totalEgp
                 FROM dbo.users`,
              );
              actualUsd = new Decimal(userBal?.totalUsd ?? '0');
              actualEgp = new Decimal(userBal?.totalEgp ?? '0');
            } else {
              const botBalances = await botDb.query<{
                currency: string;
                deposits: string;
                purchases: string;
              }>(
                `SELECT currency,
                        CONVERT(varchar(40), SUM(CASE WHEN event_kind = N'DepositCredited' THEN amount ELSE 0 END)) AS deposits,
                        CONVERT(varchar(40), SUM(CASE WHEN event_kind = N'GearUpPurchased' THEN amount ELSE 0 END)) AS purchases
                 FROM dbo.integration_events
                 WHERE id <= @mark
                 GROUP BY currency`,
                { mark: String(mark) },
              );
              actualUsd = new Decimal(
                botBalances.find((r) => r.currency.toUpperCase() === 'USD')?.deposits ?? '0',
              ).minus(
                botBalances.find((r) => r.currency.toUpperCase() === 'USD')?.purchases ?? '0',
              );
              actualEgp = new Decimal(
                botBalances.find((r) => r.currency.toUpperCase() === 'EGP')?.deposits ?? '0',
              ).minus(
                botBalances.find((r) => r.currency.toUpperCase() === 'EGP')?.purchases ?? '0',
              );
            }

            if (!actualUsd.equals(enteredBotUsd) || !actualEgp.equals(enteredBotEgp)) {
              throw new DomainError(
                ErrorCode.CONFLICT,
                `Bot deposit mismatch at watermark ${mark}: entered USD=${enteredBotUsd.toFixed(4)}, EGP=${enteredBotEgp.toFixed(4)} vs bot USD=${actualUsd.toFixed(4)}, EGP=${actualEgp.toFixed(4)}`,
                409,
                {
                  code: 'BOT_BALANCE_MISMATCH',
                  mark,
                  enteredUsd: enteredBotUsd.toFixed(4),
                  actualUsd: actualUsd.toFixed(4),
                  enteredEgp: enteredBotEgp.toFixed(4),
                  actualEgp: actualEgp.toFixed(4),
                },
              );
            }

            const botStockVal = await botDb.one<{ totalVal: string }>(
              `SELECT CONVERT(varchar(40), COALESCE(SUM(pins.acquisition_cost_usd), 0)) AS totalVal
               FROM dbo.gearup_pins pins
               WHERE pins.status = N'available'`,
            );
            const botOpeningStockCostUsd = new Decimal(botStockVal?.totalVal ?? '0');

            // Update bot integration state & import window at watermark
            await tx.exec(
              `UPDATE dbo.bot_integration_state
               SET epoch = 1, cursor_id = @mark, active = 1, active_from = @now, opening_stock_cost_usd = @openingStockCostUsd,
                   opening_usd_deposit = @usdDeposit, opening_egp_deposit = @egpDeposit, opening_egp_rate = @egpRate
               WHERE id = 1`,
              {
                mark: String(mark),
                now,
                usdDeposit: actualUsd.toFixed(4),
                egpDeposit: actualEgp.toFixed(4),
                openingStockCostUsd: botOpeningStockCostUsd.toFixed(4),
                egpRate: balances?.egpPerUsd ?? null,
              },
            );

            await tx.exec(`DELETE FROM dbo.bot_import_windows`);
            await tx.exec(
              `INSERT INTO dbo.bot_import_windows (epoch, start_outbox_id, cursor_id, active_from)
               VALUES (1, @mark, @mark, @now)`,
              { mark: String(mark), now },
            );

            // Isolate bot admin events prior to cutover so historical batches are not imported
            const adminEventRow = await botDb
              .one<{ maxId: string | number }>(
                `SELECT COALESCE(MAX(id), 0) AS maxId FROM dbo.gearup_admin_events`,
              )
              .catch(() => null);
            const maxAdminId = Number(adminEventRow?.maxId ?? 0);

            await tx.exec(
              `UPDATE dbo.bot_admin_sync_state
               SET cursor_id = @maxAdminId, bootstrapped = 1, last_scan_at = @now
               WHERE id = 1`,
              { maxAdminId: String(maxAdminId), now },
            );
          }

          if (options?.failAt === 'bot_window') throw new Error('INJECTED_FAILURE_BOT_WINDOW');
          if (options?.failAt === 'balances') throw new Error('INJECTED_FAILURE_BALANCES');
          // 2. Balances: USD Cash in transactions & wallet
          const usdCash = new Decimal(balances?.usdCash ?? '0');
          if (usdCash.gt(0)) {
            const categoryId = await ensureCashCategory(tx, 'income.opening.capital', 'income');
            await postCashEntry(
              tx,
              {
                currency: 'USD',
                type: 'income',
                amount: toStorageString(usdCash),
                date: now,
                categoryId,
                sourceKind: 'OpeningCapital',
                sourceId: null,
                operationId,
                effectKey: 'opening_usd_cash',
                profitEligible: false,
                accountingVersion: 2,
                note: 'Opening USD cash balance',
              },
              { skipWalletUpdate: true },
            );
          }

          await tx.exec(
            `UPDATE dbo.wallets SET balance = @balance, usd_per_unit = 1.000000000000, version = version + 1, updated_at = SYSUTCDATETIME()
             WHERE asset = N'USD'`,
            { balance: toStorageString(usdCash) },
          );
          if (usdCash.gt(0)) {
            await tx.exec(
              `INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset, units, kind, rate_snapshot, income_eligible, created_at)
               VALUES (@id, @operationId, N'opening_USD', N'USD', @units, N'Opening', 1.000000000000, 0, @now)`,
              {
                id: randomUUID(),
                operationId,
                units: toStorageString(usdCash),
                now,
              },
            );
          }

          // 3. Wallets & Exchange Settings
          const huaweiUnits = balances?.huaweiUnits ?? '0';
          const huaweiRate = balances?.huaweiUsdPerUnit ?? null;
          const cnyUnits = balances?.cnyUnits ?? '0';
          const cnyRate = balances?.cnyUsdPerUnit ?? null;
          const egpPerUsd = balances?.egpPerUsd ?? null;

          if (egpPerUsd) {
            await tx.exec(
              `UPDATE dbo.exchange_settings SET egp_per_usd = @rate, updated_at = SYSUTCDATETIME()
               WHERE singleton_key = N'singleton'`,
              { rate: egpPerUsd },
            );
            await tx.exec(
              `INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
               VALUES (NEWID(), @rate, @now, N'go_live')`,
              { rate: egpPerUsd, now },
            );
          }

          await tx.exec(
            `UPDATE dbo.wallets SET balance = @balance, usd_per_unit = @rate, version = version + 1, updated_at = SYSUTCDATETIME()
             WHERE asset = N'HUAWEI'`,
            { balance: huaweiUnits, rate: huaweiRate },
          );
          if (new Decimal(huaweiUnits).gt(0)) {
            await tx.exec(
              `INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset, units, kind, rate_snapshot, income_eligible, created_at)
               VALUES (@id, @operationId, N'opening_HUAWEI', N'HUAWEI', @units, N'Opening', @rate, 0, @now)`,
              {
                id: randomUUID(),
                operationId,
                units: huaweiUnits,
                rate: huaweiRate,
                now,
              },
            );
          }

          await tx.exec(
            `UPDATE dbo.wallets SET balance = @balance, usd_per_unit = @rate, version = version + 1, updated_at = SYSUTCDATETIME()
             WHERE asset = N'CNY'`,
            { balance: cnyUnits, rate: cnyRate },
          );
          if (new Decimal(cnyUnits).gt(0)) {
            await tx.exec(
              `INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset, units, kind, rate_snapshot, income_eligible, created_at)
               VALUES (@id, @operationId, N'opening_CNY', N'CNY', @units, N'Opening', @rate, 0, @now)`,
              {
                id: randomUUID(),
                operationId,
                units: cnyUnits,
                rate: cnyRate,
                now,
              },
            );
          }

          // EGP Wallet & EGP Lots
          let totalEgpLots = new Decimal(0);
          for (let i = 0; i < egpLots.length; i++) {
            const lot = egpLots[i]!;
            const lotAmt = new Decimal(lot.amount);
            totalEgpLots = totalEgpLots.plus(lotAmt);
            await tx.exec(
              `INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset, units, kind, rate_snapshot, income_eligible, created_at)
               VALUES (@id, @operationId, @effectKey, N'EGP', @units, N'Opening', @rate, 0, @now)`,
              {
                id: randomUUID(),
                operationId,
                effectKey: `opening_egp_${lot.id}`,
                units: lot.amount,
                rate: lot.rateSnapshot,
                now,
              },
            );
          }

          await tx.exec(
            `UPDATE dbo.wallets SET balance = @balance, version = version + 1, updated_at = SYSUTCDATETIME()
             WHERE asset = N'EGP'`,
            { balance: toStorageString(totalEgpLots) },
          );

          if (options?.failAt === 'stock') throw new Error('INJECTED_FAILURE_STOCK');
          // 4. Stock: Verify no duplicate hashes in live pins, then insert into dbo.pins with NO expense
          for (let offset = 0; offset < stock.length; offset += 500) {
            const chunk = stock.slice(offset, offset + 500);
            const params: Record<string, string> = {};
            const placeholders = chunk.map((c, i) => {
              params[`h${i}`] = c.codeHash;
              return `@h${i}`;
            });
            const existingLivePin = await tx.one<{ id: string }>(
              `SELECT TOP 1 id FROM dbo.pins WHERE code_hash IN (${placeholders.join(', ')})`,
              params,
            );
            if (existingLivePin) {
              throw new DomainError(
                ErrorCode.CONFLICT,
                'One or more draft stock codes already exist in live inventory pins',
                409,
              );
            }
          }

          for (const s of stock) {
            await tx.exec(
              `INSERT INTO dbo.pins
                 (id, product_id, code_cipher, code_iv, code_hash, key_version,
                  cost_price, expiry_date, vendor_id, purchase_batch_id, status, added_at)
               VALUES
                 (@id, @productId, @codeCipher, @codeIv, @codeHash, @keyVersion,
                  @costPrice, @expiryDate, @vendorId, NULL, N'InStock', @addedAt)`,
              {
                id: s.id,
                productId: s.productId,
                codeCipher: s.codeCipher,
                codeIv: s.codeIv,
                codeHash: s.codeHash,
                keyVersion: s.keyVersion,
                costPrice: s.costPrice,
                expiryDate: s.expiryDate,
                vendorId: s.vendorId,
                addedAt: now,
              },
            );
          }

          if (options?.failAt === 'debts') throw new Error('INJECTED_FAILURE_DEBTS');
          // 5. Debts
          for (const d of debts) {
            const paid = new Decimal(d.paidAmount);
            const principal = new Decimal(d.principal);
            const status = paid.gte(principal) ? 'Settled' : paid.gt(0) ? 'PartiallyPaid' : 'Open';

            await tx.exec(
              `INSERT INTO dbo.debts (id, direction, person_name, contact_id, principal, currency, date, due_date, notes, status, is_opening)
               VALUES (@id, @direction, @personName, @contactId, @principal, @currency, @date, @dueDate, @notes, @status, 1)`,
              {
                id: d.id,
                direction: d.direction,
                personName: d.personName,
                contactId: d.contactId,
                principal: d.principal,
                currency: d.currency,
                date: now,
                dueDate: d.dueDate,
                notes: d.notes,
                status,
              },
            );

            if (paid.gt(0)) {
              const paymentId = randomUUID();
              await tx.exec(
                `INSERT INTO dbo.debt_payments (id, debt_id, amount, date, note)
                 VALUES (@id, @debtId, @amount, @date, N'Opening partial repayment')`,
                {
                  id: paymentId,
                  debtId: d.id,
                  amount: d.paidAmount,
                  date: now,
                },
              );
            }
          }

          if (options?.failAt === 'bills') throw new Error('INJECTED_FAILURE_BILLS');
          // 6. Bills
          for (const b of bills) {
            const billCatId =
              b.categoryId ?? (await ensureCashCategory(tx, 'expense.bills', 'expense'));
            await tx.exec(
              `INSERT INTO dbo.bill_rules (id, name, amount, amount_is_estimate, category_id, frequency, interval, start_date, reminder_days_before, auto_create, active)
               VALUES (@id, @name, @amount, 0, @categoryId, @frequency, @interval, @startDate, 1, 1, 1)`,
              {
                id: b.id,
                name: b.name,
                amount: b.amount,
                categoryId: billCatId,
                frequency: b.frequency,
                interval: b.interval,
                startDate: b.nextDueDate,
              },
            );
            await tx.exec(
              `INSERT INTO dbo.bill_occurrences (id, rule_id, due_date, amount, status)
               VALUES (@id, @ruleId, @dueDate, @amount, N'Pending')`,
              {
                id: randomUUID(),
                ruleId: b.id,
                dueDate: b.nextDueDate,
                amount: b.amount,
              },
            );
          }

          if (options?.failAt === 'investments') throw new Error('INJECTED_FAILURE_INVESTMENTS');
          // 7. Investments
          for (const inv of investments) {
            const isCloud = inv.kind === 'clouds';
            let schedule: InvestmentSchedule | null = null;
            if (isCloud) {
              try {
                schedule = inv.detailsJson
                  ? investmentScheduleSchema.parse(JSON.parse(inv.detailsJson))
                  : investmentScheduleSchema.parse({ percentage: '1.0', frequency: 'daily' });
              } catch {
                schedule = investmentScheduleSchema.parse({
                  percentage: '1.0',
                  frequency: 'daily',
                });
              }
            }
            const scheduleJson = schedule ? JSON.stringify(schedule) : null;
            const nextDueAt = isCloud && schedule ? nextInvestmentDue(schedule, now) : null;

            await tx.exec(
              `INSERT INTO dbo.investments
                 (id, name, kind, cost_basis_egp, principal, balance, currency,
                  schedule_json, status, start_at, next_due_at, version)
               VALUES
                 (@id, @name, @kind, @amountEgp, @amountEgp, @amountEgp, N'EGP',
                  @scheduleJson, N'Active', @startAt, @nextDueAt, 1)`,
              {
                id: inv.id,
                name: inv.name,
                kind: inv.kind,
                amountEgp: inv.amountEgp,
                scheduleJson,
                startAt: inv.startDate,
                nextDueAt,
              },
            );

            // Create opening receipt entry in wallet_entries
            const receiptEntryId = randomUUID();
            await tx.exec(
              `INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset, units, kind, rate_snapshot, income_eligible, created_at)
               VALUES (@id, @operationId, @effectKey, N'EGP', @units, N'Opening', @rate, 0, @now)`,
              {
                id: receiptEntryId,
                operationId,
                effectKey: `opening_inv_receipt_${inv.id}`,
                units: inv.amountEgp,
                rate: egpPerUsd,
                now,
              },
            );

            // Reserve against opening receipt
            await tx.exec(
              `INSERT INTO dbo.investment_egp_reservations (investment_id, receipt_entry_id, reserved_egp)
               VALUES (@invId, @receiptEntryId, @reservedEgp)`,
              {
                invId: inv.id,
                receiptEntryId,
                reservedEgp: inv.amountEgp,
              },
            );

            // Debit funding from wallet_entries so net balance isn't inflated
            await tx.exec(
              `INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset, units, kind, income_eligible, created_at)
               VALUES (@id, @operationId, @effectKey, N'EGP', @units, N'InvestmentFunding', 0, @now)`,
              {
                id: randomUUID(),
                operationId,
                effectKey: `opening_inv_fund_${inv.id}`,
                units: new Decimal(inv.amountEgp).negated().toFixed(4),
                now,
              },
            );
          }

          // 8. Cutover timestamp and Bookkeeping state -> LIVE
          await tx.exec(
            `UPDATE dbo.bookkeeping_state
             SET initialized_at = @now, cutover_at = @now
             WHERE singleton_key = N'singleton'`,
            { now },
          );

          if (options?.failAt === 'snapshot') throw new Error('INJECTED_FAILURE_SNAPSHOT');
          // 9. Store Immutable Audit Snapshot (NO plaintext PIN codes)
          const cleanPreviewSnapshot = {
            totalCapitalUsd: previewResult.totalCapitalUsd,
            openingProfitUsd: '0.0000',
            breakdown: previewResult.breakdown,
            rates: previewResult.rates,
            sections: previewResult.sections,
            timestamp: now.toISOString(),
          };

          await tx.exec(
            `INSERT INTO dbo.entry_mode_audit_snapshots (id, operation_id, preview_token, snapshot_json, created_at)
             VALUES (@id, @operationId, @previewToken, @snapshotJson, @now)`,
            {
              id: randomUUID(),
              operationId,
              previewToken: input.previewToken,
              snapshotJson: canonicalJson(cleanPreviewSnapshot),
              now,
            },
          );

          // 10. Purge draft tables
          await tx.exec(`DELETE FROM dbo.entry_mode_stock`);
          await tx.exec(`DELETE FROM dbo.entry_mode_debts`);
          await tx.exec(`DELETE FROM dbo.entry_mode_bills`);
          await tx.exec(`DELETE FROM dbo.entry_mode_investments`);
          await tx.exec(`DELETE FROM dbo.entry_mode_egp_lots`);
          await tx.exec(
            `UPDATE dbo.entry_mode_balances
             SET usd_cash = NULL, huawei_units = NULL, huawei_usd_per_unit = NULL,
                 cny_units = NULL, cny_usd_per_unit = NULL, egp_per_usd = NULL,
                 bot_unspent_usd = NULL, bot_unspent_egp = NULL, start_without_bot = 0,
                 updated_at = SYSUTCDATETIME()
             WHERE singleton_key = N'singleton'`,
          );

          await appendAudit(tx, {
            action: AuditAction.EntryModeGoLive,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: {
              totalCapitalUsd: previewResult.totalCapitalUsd,
              stockCount: previewResult.breakdown.stockCount,
              debtsCount: debts.length,
              billsCount: bills.length,
              investmentsCount: investments.length,
            },
          });

          if (options?.failAt === 'commit') throw new Error('INJECTED_FAILURE_COMMIT');
          return {
            success: true,
            liveAt: now.toISOString(),
            operationId,
          };
        },
      );
    });
  }
}
