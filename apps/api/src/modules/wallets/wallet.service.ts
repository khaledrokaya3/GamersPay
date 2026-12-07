import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { availableEgpLotsNewestFirstQuery } from '../investments/investment-funding';
import { walletDailyEntries } from './wallet-daily';
import { z } from 'zod';
import { parseBody } from '../../http/parse.js';
import {
  openingInputSchema,
  purchaseInputSchema,
  sellingRateInputSchema,
  conversionInputSchema,
  equityCorrectionInputSchema,
  moneyStringSchema,
  rateStringSchema,
} from '../../shared/commerce.js';
import type { Database, Sql } from '../../db/database.js';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';
import { AuditAction } from '../../shared/audit.js';
import { appendAudit } from '../audit/infrastructure/append-audit.js';
import { purchaseRate, conversionDebit, allocateConversionLots } from '../../shared/pricing.js';
import type {
  WalletAsset,
  Actor,
  WalletSummaryDto,
  WalletEntryPageDto,
  OpeningInput,
  PurchaseInput,
  SellingRateInput,
  ConversionInput,
  EquityCorrectionInput,
  OperationResultDto,
} from '../../shared/commerce.js';
import {
  runFinancialOperation,
  postCashEntry,
  ensureCashCategory,
} from '../finance/financial-postings.js';

export class WalletService {
  constructor(private readonly db: Database) {}

  async summary(): Promise<WalletSummaryDto> {
    const state = await this.db.one<{
      schemaVersion: number;
      cutoverAt: Date;
      initializedAt: Date | null;
    }>(
      `SELECT schema_version AS schemaVersion, cutover_at AS cutoverAt, initialized_at AS initializedAt
       FROM dbo.bookkeeping_state
       WHERE singleton_key = 'singleton'`,
    );

    const initializationRequired = !state || state.initializedAt === null;
    const cutoverAt = state ? state.cutoverAt.toISOString() : new Date().toISOString();

    const walletRows = await this.db.query<{
      asset: WalletAsset;
      balance: string;
      usdPerUnit: string | null;
      version: number;
    }>(
      `SELECT asset,
              CONVERT(varchar(30), balance) AS balance,
              CONVERT(varchar(40), usd_per_unit) AS usdPerUnit,
              version
       FROM dbo.wallets
       ORDER BY asset ASC`,
    );

    const exchangeRow = await this.db.one<{
      egpPerUsd: string | null;
      version: number;
    }>(
      `SELECT CONVERT(varchar(40), egp_per_usd) AS egpPerUsd, version
       FROM dbo.exchange_settings
       WHERE singleton_key = 'singleton'`,
    );
    const walletStats = await this.db.query<{
      asset: WalletAsset;
      purchasedUnits: string;
      spentUnits: string;
      receivedUnits: string;
      convertedUnits: string;
    }>(
      `SELECT asset,
              CONVERT(varchar(40), COALESCE(SUM(CASE WHEN kind = N'Purchase' THEN units ELSE 0 END), 0)) AS purchasedUnits,
              CONVERT(varchar(40), COALESCE(SUM(CASE WHEN kind IN (N'Spend',N'OrderCostAdjustment') THEN -units ELSE 0 END), 0)) AS spentUnits,
              CONVERT(varchar(40), COALESCE(SUM(CASE WHEN kind IN (N'SaleReceipt', N'BotDeposit', N'OrderRefund') THEN units ELSE 0 END), 0)) AS receivedUnits,
              CONVERT(varchar(40), COALESCE(SUM(CASE WHEN kind = N'ConversionDebit' THEN -units ELSE 0 END), 0)) AS convertedUnits
       FROM dbo.wallet_entries
       GROUP BY asset`,
    );
    const purchaseCosts = await this.db.query<{ asset: WalletAsset; amount: string }>(
      `SELECT CASE c.seed_key
                WHEN N'expense.wallet.huawei' THEN N'HUAWEI'
                WHEN N'expense.wallet.cny' THEN N'CNY'
              END AS asset,
              CONVERT(varchar(40), COALESCE(SUM(t.amount), 0)) AS amount
       FROM dbo.transactions t
       JOIN dbo.categories c ON c.id = t.category_id
       WHERE t.currency = N'USD'
         AND t.type = N'expense'
         AND t.accounting_version = 2
         AND t.voided_at IS NULL
         AND c.seed_key IN (N'expense.wallet.huawei', N'expense.wallet.cny')
       GROUP BY c.seed_key`,
    );
    const statsByAsset = new Map(
      walletStats.map((stats) => [
        stats.asset,
        {
          purchasedUnits: stats.purchasedUnits,
          spentUnits: stats.spentUnits,
          receivedUnits: stats.receivedUnits,
          convertedUnits: stats.convertedUnits,
        },
      ]),
    );
    const purchaseCostByAsset = new Map(purchaseCosts.map((row) => [row.asset, row.amount]));

    const wallets = walletRows.map((w) => {
      let valuationUsd: string | null = null;
      let usdPerUnit = w.usdPerUnit ? new Decimal(w.usdPerUnit).toFixed(12) : null;
      if (w.asset === 'USD') {
        usdPerUnit = '1.000000000000';
        valuationUsd = new Decimal(w.balance).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
      } else if (w.asset === 'EGP') {
        if (exchangeRow?.egpPerUsd && new Decimal(exchangeRow.egpPerUsd).gt(0)) {
          valuationUsd = new Decimal(w.balance)
            .dividedBy(exchangeRow.egpPerUsd)
            .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
            .toFixed(4);
        }
      } else if (w.usdPerUnit !== null && (w.asset === 'HUAWEI' || w.asset === 'CNY')) {
        valuationUsd = new Decimal(w.balance)
          .times(w.usdPerUnit)
          .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
          .toFixed(4);
      }
      return {
        asset: w.asset,
        balance: new Decimal(w.balance).toFixed(w.asset === 'HUAWEI' ? 0 : 4),
        usdPerUnit,
        valuationUsd,
        version: w.version,
        stats: {
          ...(statsByAsset.get(w.asset) ?? {
            purchasedUnits: '0',
            spentUnits: '0',
            receivedUnits: '0',
            convertedUnits: '0',
          }),
          purchaseCostUsd: purchaseCostByAsset.get(w.asset) ?? '0',
        },
      };
    });

    return {
      initializationRequired,
      cutoverAt,
      wallets,
      exchange: {
        egpPerUsd: exchangeRow?.egpPerUsd ? new Decimal(exchangeRow.egpPerUsd).toFixed(12) : null,
        version: exchangeRow?.version ?? 1,
      },
    };
  }

  async entries(
    asset: WalletAsset,
    page: number,
    pageSize: number,
    sign: 'all' | 'positive' | 'negative' = 'all',
    range?: { from: Date; to: Date },
  ): Promise<WalletEntryPageDto> {
    if (range) return walletDailyEntries(this.db, asset, page, pageSize, sign, range);
    const validPage = Math.max(1, page || 1);
    const validPageSize = Math.min(100, Math.max(1, pageSize || 20));
    const offset = (validPage - 1) * validPageSize;
    const signFilter =
      sign === 'positive' ? ' AND units > 0' : sign === 'negative' ? ' AND units < 0' : '';

    const totalRow = await this.db.one<{ count: number }>(
      `SELECT COUNT(*) AS count FROM dbo.wallet_entries WHERE asset = @asset${signFilter}`,
      { asset },
    );
    const total = totalRow?.count ?? 0;

    const rows = await this.db.query<{
      id: string;
      operationId: string;
      effectKey: string;
      asset: WalletAsset;
      units: string;
      kind: string;
      orderId: string | null;
      orderLineId: string | null;
      paymentId: string | null;
      allocationId: string | null;
      reversalOf: string | null;
      rateSnapshot: string | null;
      incomeEligible: boolean;
      createdAt: string;
      originalUsdAmount: string | null;
      correctedUsdAmount: string | null;
      effectiveUsdAmount: string | null;
    }>(
      `SELECT id,
              operation_id AS operationId,
              effect_key AS effectKey,
              asset,
              CONVERT(varchar(30), units) AS units,
              kind,
              order_id AS orderId,
              order_line_id AS orderLineId,
              payment_id AS paymentId,
              allocation_id AS allocationId,
              reversal_of AS reversalOf,
              CONVERT(varchar(40), rate_snapshot) AS rateSnapshot,
              income_eligible AS incomeEligible,
              CONVERT(varchar(35), created_at, 127) + 'Z' AS createdAt,
              CASE WHEN kind = 'ConversionDebit' THEN CONVERT(varchar(40),
                (SELECT COALESCE(SUM(a.usd_amount),0) FROM dbo.egp_allocations a WHERE a.debit_entry_id = wallet_entries.id AND a.reversal_of IS NULL)) END AS originalUsdAmount,
              CASE WHEN kind = 'ConversionDebit' THEN CONVERT(varchar(40),
                (SELECT COALESCE(SUM(a.usd_amount),0) FROM dbo.egp_allocations a WHERE a.debit_entry_id = wallet_entries.id AND a.reversal_of IS NOT NULL)) END AS correctedUsdAmount,
              CASE WHEN kind = 'ConversionDebit' THEN CONVERT(varchar(40),
                (SELECT COALESCE(SUM(CASE WHEN a.reversal_of IS NULL THEN a.usd_amount ELSE -a.usd_amount END),0) FROM dbo.egp_allocations a WHERE a.debit_entry_id = wallet_entries.id)) END AS effectiveUsdAmount
       FROM dbo.wallet_entries
       WHERE asset = @asset${signFilter}
       ORDER BY created_at DESC, id DESC
       OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`,
      { asset, offset, pageSize: validPageSize },
    );

    return {
      rows: rows.map(({ originalUsdAmount, correctedUsdAmount, effectiveUsdAmount, ...row }) => ({
        ...row,
        units: new Decimal(row.units).toFixed(asset === 'HUAWEI' ? 0 : 4),
        rateSnapshot: row.rateSnapshot ? new Decimal(row.rateSnapshot).toFixed(12) : null,
        ...(originalUsdAmount !== null ? { originalUsdAmount } : {}),
        ...(correctedUsdAmount !== null ? { correctedUsdAmount } : {}),
        ...(effectiveUsdAmount !== null ? { effectiveUsdAmount } : {}),
      })),
      total,
      page: validPage,
      pageSize: validPageSize,
    };
  }

  async initializeOpening(input: OpeningInput, actor: Actor): Promise<OperationResultDto> {
    input = parseBody(openingInputSchema, input);
    return this.db.transaction(async (tx) => {
      return runFinancialOperation(
        tx,
        {
          operationId: input.operationId,
          kind: 'wallet.opening',
          canonicalPayload: input,
        },
        async () => {
          const state = await tx.one<{ initializedAt: Date | null }>(
            `SELECT initialized_at AS initializedAt
             FROM dbo.bookkeeping_state WITH (UPDLOCK, HOLDLOCK)
             WHERE singleton_key = 'singleton'`,
          );

          if (state?.initializedAt !== null) {
            throw new DomainError(
              ErrorCode.BOOKKEEPING_ALREADY_INITIALIZED,
              'Bookkeeping opening balances already initialized',
              409,
            );
          }

          // Lock wallets in fixed CNY, EGP, HUAWEI order
          await tx.query(
            `SELECT asset FROM dbo.wallets WITH (UPDLOCK, HOLDLOCK)
             WHERE asset IN ('CNY', 'EGP', 'HUAWEI')
             ORDER BY asset ASC`,
          );

          await tx.exec(
            `UPDATE dbo.bookkeeping_state
             SET initialized_at = SYSUTCDATETIME()
             WHERE singleton_key = 'singleton'`,
          );

          for (const nw of input.nativeWallets) {
            const unitsNum = Number(nw.units);
            const rateVal = nw.usdPerUnit !== null ? new Decimal(nw.usdPerUnit).toFixed(12) : null;
            await tx.exec(
              `UPDATE dbo.wallets
               SET balance = @balance, usd_per_unit = @rate, updated_at = SYSUTCDATETIME()
               WHERE asset = @asset`,
              {
                balance: nw.units,
                rate: rateVal,
                asset: nw.asset,
              },
            );

            if (unitsNum > 0) {
              await tx.exec(
                `INSERT INTO dbo.wallet_entries (
                   id, operation_id, effect_key, asset, units, kind,
                   rate_snapshot, income_eligible, created_at
                 ) VALUES (
                   @id, @operationId, @effectKey, @asset, @units, 'Opening',
                   @rate, 0, SYSUTCDATETIME()
                 )`,
                {
                  id: randomUUID(),
                  operationId: input.operationId,
                  effectKey: `opening_${nw.asset}`,
                  asset: nw.asset,
                  units: nw.units,
                  rate: rateVal,
                },
              );
            }
          }

          let totalEgp = new Decimal(0);
          for (let i = 0; i < input.egpLots.length; i++) {
            const lot = input.egpLots[i]!;
            const lotAmount = new Decimal(lot.amount);
            totalEgp = totalEgp.plus(lotAmount);

            if (lotAmount.gt(0)) {
              await tx.exec(
                `INSERT INTO dbo.wallet_entries (
                   id, operation_id, effect_key, asset, units, kind,
                   rate_snapshot, income_eligible, created_at
                 ) VALUES (
                   @id, @operationId, @effectKey, 'EGP', @units, 'Opening',
                   NULL, @incomeEligible, SYSUTCDATETIME()
                 )`,
                {
                  id: randomUUID(),
                  operationId: input.operationId,
                  effectKey: `opening_egp_${i}`,
                  units: lot.amount,
                  incomeEligible: lot.incomeEligible,
                },
              );
            }
          }

          await tx.exec(
            `UPDATE dbo.wallets
             SET balance = @totalEgp, updated_at = SYSUTCDATETIME()
             WHERE asset = 'EGP'`,
            { totalEgp: parseBody(moneyStringSchema, totalEgp.toFixed(4)) },
          );

          await appendAudit(tx, {
            action: AuditAction.WalletOpening,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: { operationId: input.operationId },
          });

          return { operationId: input.operationId, success: true };
        },
      );
    });
  }

  async purchase(
    input: PurchaseInput & { asset: 'HUAWEI' | 'CNY' },
    actor: Actor,
  ): Promise<OperationResultDto> {
    input = parseBody(purchaseInputSchema.extend({ asset: z.enum(['HUAWEI', 'CNY']) }), input);
    return this.db.transaction(async (tx) => {
      return runFinancialOperation(
        tx,
        {
          operationId: input.operationId,
          kind: 'wallet.purchase',
          canonicalPayload: input,
        },
        async () => {
          const state = await tx.one<{ initializedAt: Date | null; cutoverAt: Date }>(
            `SELECT initialized_at AS initializedAt, cutover_at AS cutoverAt
             FROM dbo.bookkeeping_state
             WHERE singleton_key = 'singleton'`,
          );

          if (!state || state.initializedAt === null) {
            throw new DomainError(
              ErrorCode.BOOKKEEPING_SETUP_REQUIRED,
              'Bookkeeping setup required before financial operations',
              400,
            );
          }

          const purchaseDate = new Date(input.date);
          if (purchaseDate < state.cutoverAt) {
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Financial operation date cannot precede cutover_at',
              400,
            );
          }
          if (purchaseDate > new Date()) {
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Financial operation date cannot be in the future',
              400,
            );
          }

          let calculatedRate: string;
          try {
            calculatedRate = purchaseRate(input.usdPaid, input.unitsReceived);
          } catch {
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Purchase rate must be positive at twelve-decimal precision',
              400,
            );
          }
          const newRate = parseBody(rateStringSchema, calculatedRate);
          if (input.asset === 'HUAWEI' && !new Decimal(input.unitsReceived).isInteger()) {
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Huawei points must be whole numbers',
              400,
            );
          }

          const wallet = await tx.one<{ balance: string; version: number }>(
            `SELECT CONVERT(varchar(30), balance) AS balance, version
             FROM dbo.wallets WITH (UPDLOCK, HOLDLOCK)
             WHERE asset = @asset`,
            { asset: input.asset },
          );

          if (!wallet) {
            throw new DomainError(ErrorCode.NOT_FOUND, `Unknown wallet asset ${input.asset}`, 404);
          }

          const newBalance = parseBody(
            moneyStringSchema,
            new Decimal(wallet.balance).plus(input.unitsReceived).toFixed(4),
          );

          await tx.exec(
            `UPDATE dbo.wallets
             SET balance = @balance, usd_per_unit = @rate, version = version + 1, updated_at = SYSUTCDATETIME()
             WHERE asset = @asset`,
            {
              balance: newBalance,
              rate: newRate,
              asset: input.asset,
            },
          );

          const entryId = randomUUID();
          await tx.exec(
            `INSERT INTO dbo.wallet_entries (
               id, operation_id, effect_key, asset, units, kind,
               rate_snapshot, income_eligible, created_at
             ) VALUES (
               @id, @operationId, @effectKey, @asset, @units, 'Purchase',
               @rate, 0, @createdAt
             )`,
            {
              id: entryId,
              operationId: input.operationId,
              effectKey: 'wallet_purchase_entry',
              asset: input.asset,
              units: input.unitsReceived,
              rate: newRate,
              createdAt: purchaseDate,
            },
          );

          const categorySeed =
            input.asset === 'HUAWEI' ? 'expense.wallet.huawei' : 'expense.wallet.cny';
          const categoryId = await ensureCashCategory(tx, categorySeed, 'expense');

          await postCashEntry(tx, {
            currency: 'USD',
            type: 'expense',
            amount: input.usdPaid,
            date: purchaseDate,
            categoryId,
            sourceKind: 'WalletPurchase',
            sourceId: entryId,
            operationId: input.operationId,
            effectKey: 'wallet_purchase_cash',
            profitEligible: true,
            note: input.note,
          });

          await appendAudit(tx, {
            action: AuditAction.WalletPurchase,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: {
              asset: input.asset,
              units: input.unitsReceived,
              usdPaid: input.usdPaid,
              rate: newRate,
            },
          });

          return { operationId: input.operationId, success: true };
        },
      );
    });
  }

  async setSellingRate(input: SellingRateInput, actor: Actor): Promise<OperationResultDto> {
    input = parseBody(sellingRateInputSchema, input);
    return this.db.transaction(async (tx) => {
      return runFinancialOperation(
        tx,
        {
          operationId: input.operationId,
          kind: 'exchange.rate.change',
          canonicalPayload: input,
        },
        async () => {
          const current = await tx.one<{ version: number }>(
            `SELECT version
             FROM dbo.exchange_settings WITH (UPDLOCK, HOLDLOCK)
             WHERE singleton_key = 'singleton'`,
          );

          if (!current || current.version !== input.expectedVersion) {
            throw new DomainError(
              ErrorCode.IDEMPOTENCY_CONFLICT,
              'Exchange rate version mismatch',
              409,
            );
          }

          await tx.exec(
            `UPDATE dbo.exchange_settings
             SET egp_per_usd = @rate, version = version + 1, updated_at = SYSUTCDATETIME()
             WHERE singleton_key = 'singleton';
             INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
             VALUES (NEWID(), @rate, SYSUTCDATETIME(), N'set_selling_rate');`,
            { rate: input.egpPerUsd },
          );

          await appendAudit(tx, {
            action: AuditAction.ExchangeRateChange,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: { egpPerUsd: input.egpPerUsd, version: input.expectedVersion },
          });

          return { operationId: input.operationId, success: true };
        },
      );
    });
  }

  async convert(input: ConversionInput, actor: Actor): Promise<OperationResultDto> {
    input = parseBody(conversionInputSchema, input);
    return this.db.transaction(async (tx) => {
      return runFinancialOperation(
        tx,
        {
          operationId: input.operationId,
          kind: 'exchange.convert',
          canonicalPayload: input,
        },
        async () => {
          const state = await tx.one<{ initializedAt: Date | null; cutoverAt: Date }>(
            `SELECT initialized_at AS initializedAt, cutover_at AS cutoverAt
             FROM dbo.bookkeeping_state
             WHERE singleton_key = 'singleton'`,
          );

          if (!state || state.initializedAt === null) {
            throw new DomainError(
              ErrorCode.BOOKKEEPING_SETUP_REQUIRED,
              'Bookkeeping setup required before financial operations',
              400,
            );
          }

          const conversionDate = new Date(input.date);
          if (conversionDate < state.cutoverAt) {
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Financial operation date cannot precede cutover_at',
              400,
            );
          }
          if (conversionDate > new Date()) {
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Financial operation date cannot be in the future',
              400,
            );
          }

          const usdReceived = input.egpSpent
            ? new Decimal(input.egpSpent)
                .div(input.egpPerUsd)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4)
            : input.usdReceived!;
          parseBody(
            moneyStringSchema.refine(
              (value) => new Decimal(value).gt(0),
              'Converted USD must be positive',
            ),
            usdReceived,
          );
          const egpDebit = parseBody(
            moneyStringSchema.refine(
              (value) => new Decimal(value).gt(0),
              'Conversion debit must be positive',
            ),
            input.egpSpent ?? conversionDebit(usdReceived, input.egpPerUsd),
          );

          const wallet = await tx.one<{ balance: string }>(
            `SELECT CONVERT(varchar(30), balance) AS balance
             FROM dbo.wallets WITH (UPDLOCK, HOLDLOCK)
             WHERE asset = 'EGP'`,
          );

          if (!wallet || new Decimal(wallet.balance).lt(egpDebit)) {
            throw new DomainError(
              ErrorCode.INSUFFICIENT_BALANCE,
              `Insufficient EGP balance (${wallet?.balance ?? '0'}) for conversion debit (${egpDebit})`,
              400,
            );
          }

          const newBalance = new Decimal(wallet.balance).minus(egpDebit).toFixed(4);
          await tx.exec(
            `UPDATE dbo.wallets
             SET balance = @balance, version = version + 1, updated_at = SYSUTCDATETIME()
             WHERE asset = 'EGP'`,
            { balance: newBalance },
          );

          const debitEntryId = randomUUID();
          await tx.exec(
            `INSERT INTO dbo.wallet_entries (
               id, operation_id, effect_key, asset, units, kind,
               rate_snapshot, income_eligible, created_at
             ) VALUES (
               @id, @operationId, @effectKey, 'EGP', @units, 'ConversionDebit',
               @rate, 0, @createdAt
             )`,
            {
              id: debitEntryId,
              operationId: input.operationId,
              effectKey: 'conversion_debit_entry',
              units: new Decimal(egpDebit).negated().toFixed(4),
              rate: input.egpPerUsd,
              createdAt: conversionDate,
            },
          );

          const availableLotsQuery = await tx.query<{
            id: string;
            units: string;
            incomeEligible: boolean;
            allocatedEgp: string;
          }>(availableEgpLotsNewestFirstQuery);

          const lotsForAllocation = availableLotsQuery.map((row) => ({
            id: row.id,
            availableEgp: new Decimal(row.units).minus(row.allocatedEgp).toFixed(4),
            incomeEligible: row.incomeEligible,
          }));

          const allocations = allocateConversionLots(lotsForAllocation, egpDebit, usdReceived);

          for (const alloc of allocations) {
            const allocId = randomUUID();
            await tx.exec(
              `INSERT INTO dbo.egp_allocations (
                 id, debit_entry_id, receipt_entry_id, egp_amount, usd_amount,
                 operation_id, created_at
               ) VALUES (
                 @id, @debitEntryId, @receiptEntryId, @egpAmount, @usdAmount,
                 @operationId, SYSUTCDATETIME()
               )`,
              {
                id: allocId,
                debitEntryId,
                receiptEntryId: alloc.receiptEntryId,
                egpAmount: alloc.egpAmount,
                usdAmount: alloc.usdAmount,
                operationId: input.operationId,
              },
            );
          }

          let eligibleUsd = new Decimal(0);
          let nonEligibleUsd = new Decimal(0);
          for (const alloc of allocations) {
            const usd = new Decimal(alloc.usdAmount);
            if (alloc.incomeEligible) {
              eligibleUsd = eligibleUsd.plus(usd);
            } else {
              nonEligibleUsd = nonEligibleUsd.plus(usd);
            }
          }

          const categoryId = await ensureCashCategory(tx, 'income.exchange', 'income');
          if (eligibleUsd.gt(0)) {
            await postCashEntry(tx, {
              currency: 'USD',
              type: 'income',
              amount: eligibleUsd.toFixed(4),
              date: conversionDate,
              categoryId,
              sourceKind: 'FxConversion',
              sourceId: debitEntryId,
              operationId: input.operationId,
              effectKey: 'fx_income',
              profitEligible: true,
            });
          }
          if (nonEligibleUsd.gt(0)) {
            await postCashEntry(tx, {
              currency: 'USD',
              type: 'income',
              amount: nonEligibleUsd.toFixed(4),
              date: conversionDate,
              categoryId,
              sourceKind: 'FxConversion',
              sourceId: debitEntryId,
              operationId: input.operationId,
              effectKey: eligibleUsd.gt(0) ? 'fx_income_non_eligible' : 'fx_income',
              profitEligible: false,
            });
          }

          const egpCategory = await ensureCashCategory(tx, 'expense.exchange', 'expense');
          await postCashEntry(
            tx,
            {
              currency: 'EGP',
              type: 'expense',
              amount: egpDebit,
              date: conversionDate,
              categoryId: egpCategory,
              sourceKind: 'FxConversionEGP',
              sourceId: debitEntryId,
              operationId: input.operationId,
              effectKey: 'fx_egp_debit',
              profitEligible: false,
            },
            { skipWalletUpdate: true },
          );

          const currentRate = await tx.one<{ egpPerUsd: string | null }>(
            `SELECT CONVERT(varchar(40), egp_per_usd) AS egpPerUsd
             FROM dbo.exchange_settings WITH (UPDLOCK, HOLDLOCK)
             WHERE singleton_key = 'singleton'`,
          );
          if (!currentRate) {
            throw new DomainError(
              ErrorCode.RATE_NOT_CONFIGURED,
              'Exchange rate record is missing',
              409,
            );
          }
          if (!currentRate.egpPerUsd || !new Decimal(currentRate.egpPerUsd).eq(input.egpPerUsd)) {
            await tx.exec(
              `UPDATE dbo.exchange_settings
               SET egp_per_usd = @rate, version = version + 1, updated_at = SYSUTCDATETIME()
               WHERE singleton_key = 'singleton';
               INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source)
               VALUES (NEWID(), @rate, SYSUTCDATETIME(), N'convert');`,
              { rate: input.egpPerUsd },
            );
          }

          await appendAudit(tx, {
            action: AuditAction.ExchangeConvert,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: {
              usdReceived,
              egpPerUsd: input.egpPerUsd,
              egpDebit,
            },
          });

          return { operationId: input.operationId, success: true };
        },
      );
    });
  }

  async consume(
    tx: Sql,
    input: {
      asset: 'HUAWEI' | 'CNY';
      units: string;
      operationId: string;
      effectKey: string;
      orderId: string;
      lineId: string;
      date: Date;
    },
  ): Promise<string> {
    const wallet = await tx.one<{ balance: string; usdPerUnit: string | null }>(
      `SELECT CONVERT(varchar(30), balance) AS balance,
              CONVERT(varchar(40), usd_per_unit) AS usdPerUnit
       FROM dbo.wallets WITH (UPDLOCK, HOLDLOCK)
       WHERE asset = @asset`,
      { asset: input.asset },
    );

    if (!wallet) {
      throw new DomainError(ErrorCode.NOT_FOUND, `Wallet asset ${input.asset} not found`, 404);
    }
    if (!wallet.usdPerUnit) {
      throw new DomainError(
        ErrorCode.RATE_NOT_CONFIGURED,
        `Wallet rate not configured for ${input.asset}`,
        400,
      );
    }
    if (new Decimal(wallet.balance).lt(input.units)) {
      throw new DomainError(
        ErrorCode.INSUFFICIENT_BALANCE,
        `Insufficient balance in ${input.asset} wallet`,
        400,
      );
    }

    const newBalance = new Decimal(wallet.balance).minus(input.units).toFixed(4);
    await tx.exec(
      `UPDATE dbo.wallets
       SET balance = @balance, version = version + 1, updated_at = SYSUTCDATETIME()
       WHERE asset = @asset`,
      { balance: newBalance, asset: input.asset },
    );

    const entryId = randomUUID();
    await tx.exec(
      `INSERT INTO dbo.wallet_entries (
         id, operation_id, effect_key, asset, units, kind,
         order_id, order_line_id, rate_snapshot, income_eligible, created_at
       ) VALUES (
         @id, @operationId, @effectKey, @asset, @units, 'Spend',
         @orderId, @lineId, @rate, 0, @createdAt
       )`,
      {
        id: entryId,
        operationId: input.operationId,
        effectKey: input.effectKey,
        asset: input.asset,
        units: new Decimal(input.units).negated().toFixed(4),
        orderId: input.orderId,
        lineId: input.lineId,
        rate: wallet.usdPerUnit,
        createdAt: input.date,
      },
    );

    return entryId;
  }

  async receiveEgp(
    tx: Sql,
    input: {
      amount: string;
      operationId: string;
      effectKey: string;
      orderId: string;
      paymentId: string;
      date: Date;
    },
  ): Promise<string> {
    const wallet = await tx.one<{ balance: string }>(
      `SELECT CONVERT(varchar(30), balance) AS balance
       FROM dbo.wallets WITH (UPDLOCK, HOLDLOCK)
       WHERE asset = 'EGP'`,
    );

    const currentBalance = wallet ? new Decimal(wallet.balance) : new Decimal(0);
    const newBalance = currentBalance.plus(input.amount).toFixed(4);

    await tx.exec(
      `UPDATE dbo.wallets
       SET balance = @balance, version = version + 1, updated_at = SYSUTCDATETIME()
       WHERE asset = 'EGP'`,
      { balance: newBalance },
    );

    const entryId = randomUUID();
    await tx.exec(
      `INSERT INTO dbo.wallet_entries (
         id, operation_id, effect_key, asset, units, kind,
         order_id, payment_id, income_eligible, created_at
       ) VALUES (
         @id, @operationId, @effectKey, 'EGP', @units, 'SaleReceipt',
         @orderId, @paymentId, 1, @createdAt
       )`,
      {
        id: entryId,
        operationId: input.operationId,
        effectKey: input.effectKey,
        units: new Decimal(input.amount).toFixed(4),
        orderId: input.orderId,
        paymentId: input.paymentId,
        createdAt: input.date,
      },
    );

    return entryId;
  }

  async reverseOrderMovements(
    tx: Sql,
    orderId: string,
    operationId: string,
    date: Date,
    retainedLineIds: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    // 1. Restore native spend entries
    const spendEntries = await tx.query<{
      id: string;
      asset: 'HUAWEI' | 'CNY';
      units: string;
      orderLineId: string | null;
    }>(
      `SELECT id, asset, CONVERT(varchar(30), units) AS units, order_line_id AS orderLineId
       FROM dbo.wallet_entries WITH (UPDLOCK, HOLDLOCK)
       WHERE order_id = @orderId AND kind IN (N'Spend',N'OrderCostAdjustment')
         AND id NOT IN (SELECT reversal_of FROM dbo.wallet_entries WHERE reversal_of IS NOT NULL)`,
      { orderId },
    );

    // Restore debits before reversing positive cost corrections, avoiding a temporary
    // negative points/yuan balance when the restored units have since been spent.
    spendEntries.sort((a, b) => new Decimal(a.units).cmp(b.units));
    for (const entry of spendEntries) {
      if (entry.orderLineId && retainedLineIds.has(entry.orderLineId)) continue;
      const wallet = await tx.one<{ balance: string; usdPerUnit: string | null }>(
        `SELECT CONVERT(varchar(30), balance) AS balance,
                CONVERT(varchar(40), usd_per_unit) AS usdPerUnit
         FROM dbo.wallets WITH (UPDLOCK, HOLDLOCK)
         WHERE asset = @asset`,
        { asset: entry.asset },
      );

      const restoreUnits = new Decimal(entry.units).negated().toFixed(4);
      const newBalance = new Decimal(wallet?.balance ?? '0').plus(restoreUnits).toFixed(4);

      await tx.exec(
        `UPDATE dbo.wallets
         SET balance = @balance, version = version + 1, updated_at = SYSUTCDATETIME()
         WHERE asset = @asset`,
        { balance: newBalance, asset: entry.asset },
      );

      await tx.exec(
        `INSERT INTO dbo.wallet_entries (
           id, operation_id, effect_key, asset, units, kind,
           order_id, reversal_of, rate_snapshot, income_eligible, created_at
         ) VALUES (
           @id, @operationId, @effectKey, @asset, @units, 'OrderReversal',
           @orderId, @reversalOf, @rate, 0, @createdAt
         )`,
        {
          id: randomUUID(),
          operationId,
          effectKey: `restore_spend_${entry.id}`,
          asset: entry.asset,
          units: restoreUnits,
          orderId,
          reversalOf: entry.id,
          rate: wallet?.usdPerUnit ?? null,
          createdAt: date,
        },
      );
    }

    // 2. Reverse EGP receipts and their allocated conversions
    const egpReceipts = await tx.query<{
      id: string;
      units: string;
      incomeEligible: boolean;
    }>(
      `SELECT id,
              CONVERT(varchar(30), units) AS units,
              income_eligible AS incomeEligible
       FROM dbo.wallet_entries WITH (UPDLOCK, HOLDLOCK)
       WHERE order_id = @orderId AND kind = 'SaleReceipt'
         AND id NOT IN (SELECT reversal_of FROM dbo.wallet_entries WHERE reversal_of IS NOT NULL)`,
      { orderId },
    );

    for (const receipt of egpReceipts) {
      const reservation = await tx.one<{ count: number }>(
        `IF OBJECT_ID(N'dbo.investment_egp_reservations',N'U') IS NULL SELECT 0 AS count;
         ELSE EXEC sp_executesql N'SELECT COUNT(*) AS count FROM dbo.investment_egp_reservations WHERE receipt_entry_id=@id AND reserved_egp>0',N'@id uniqueidentifier',@id=@receiptId`,
        { receiptId: receipt.id },
      );
      if ((reservation?.count ?? 0) > 0)
        throw new DomainError(
          ErrorCode.CONFLICT,
          'This payment funds an investment; return or reconcile its invested principal before cancelling the order',
          409,
        );
      const allocations = await tx.query<{
        id: string;
        debitEntryId: string;
        egpAmount: string;
        usdAmount: string;
      }>(
        `SELECT id,
                debit_entry_id AS debitEntryId,
                CONVERT(varchar(30), egp_amount) AS egpAmount,
                CONVERT(varchar(30), usd_amount) AS usdAmount
         FROM dbo.egp_allocations WITH (UPDLOCK, HOLDLOCK)
         WHERE receipt_entry_id = @receiptId
           AND reversal_of IS NULL
           AND id NOT IN (SELECT reversal_of FROM dbo.egp_allocations WHERE reversal_of IS NOT NULL)`,
        { receiptId: receipt.id },
      );

      for (const alloc of allocations) {
        // Restore allocated EGP to wallet first
        await tx.exec(
          `UPDATE dbo.wallets
           SET balance = balance + @egpAmount, version = version + 1, updated_at = SYSUTCDATETIME()
           WHERE asset = 'EGP'`,
          { egpAmount: alloc.egpAmount },
        );

        // Record allocation reversal
        const reversalAllocId = randomUUID();
        await tx.exec(
          `INSERT INTO dbo.egp_allocations (
             id, debit_entry_id, receipt_entry_id, egp_amount, usd_amount,
             reversal_of, operation_id, created_at
           ) VALUES (
             @id, @debitEntryId, @receiptEntryId, @egpAmount, @usdAmount,
             @reversalOf, @operationId, @createdAt
           )`,
          {
            id: reversalAllocId,
            debitEntryId: alloc.debitEntryId,
            receiptEntryId: receipt.id,
            egpAmount: alloc.egpAmount,
            usdAmount: alloc.usdAmount,
            reversalOf: alloc.id,
            operationId,
            createdAt: date,
          },
        );

        // Conversion correction entry in wallet ledger
        await tx.exec(
          `INSERT INTO dbo.wallet_entries (
             id, operation_id, effect_key, asset, units, kind,
             allocation_id, rate_snapshot, income_eligible, created_at
           ) VALUES (
             @id, @operationId, @effectKey, 'EGP', @units, 'ConversionCorrection',
             @allocationId, NULL, 0, @createdAt
           )`,
          {
            id: randomUUID(),
            operationId,
            effectKey: `fx_correct_${alloc.id}`,
            units: alloc.egpAmount,
            allocationId: alloc.id,
            createdAt: date,
          },
        );

        // Reverse the USD income created by this conversion portion
        const categoryId = await ensureCashCategory(tx, 'income.exchange', 'income');
        if (new Decimal(alloc.usdAmount).gt(0))
          await postCashEntry(tx, {
            currency: 'USD',
            type: 'expense',
            amount: new Decimal(alloc.usdAmount).toFixed(4),
            date,
            categoryId,
            sourceKind: 'FxCorrection',
            sourceId: alloc.id,
            operationId,
            effectKey: `fx_correction_${alloc.id}`,
            profitEligible: receipt.incomeEligible,
            note: `Conversion correction for cancelled order ${orderId}`,
          });
        await postCashEntry(
          tx,
          {
            currency: 'EGP',
            type: 'income',
            amount: alloc.egpAmount,
            date,
            categoryId,
            sourceKind: 'FxCorrectionEGP',
            sourceId: alloc.id,
            operationId,
            effectKey: `fx_egp_correct_${alloc.id}`,
            profitEligible: false,
          },
          { skipWalletUpdate: true },
        );
      }

      // Now reverse the original EGP receipt
      const receiptUnits = new Decimal(receipt.units).toFixed(4);
      await tx.exec(
        `UPDATE dbo.wallets
         SET balance = balance - @receiptUnits, version = version + 1, updated_at = SYSUTCDATETIME()
         WHERE asset = 'EGP'`,
        { receiptUnits },
      );

      await tx.exec(
        `INSERT INTO dbo.wallet_entries (
           id, operation_id, effect_key, asset, units, kind,
           order_id, reversal_of, income_eligible, created_at
         ) VALUES (
           @id, @operationId, @effectKey, 'EGP', @units, 'OrderReversal',
           @orderId, @reversalOf, 0, @createdAt
         )`,
        {
          id: randomUUID(),
          operationId,
          effectKey: `reversal_egp_receipt_${receipt.id}`,
          units: new Decimal(receiptUnits).negated().toFixed(4),
          orderId,
          reversalOf: receipt.id,
          createdAt: date,
        },
      );
    }
    // A confirmed edit refund already returned part of the receipt. Reverse its
    // signed debit as part of the full cancellation so only retained cash is refunded.
    const refunds = await tx.query<{ id: string; units: string }>(
      `SELECT id,CONVERT(varchar(40),units) units
      FROM dbo.wallet_entries WITH (UPDLOCK,HOLDLOCK) WHERE order_id=@orderId AND kind=N'OrderRefund'
      AND NOT EXISTS(SELECT 1 FROM dbo.wallet_entries r WHERE r.reversal_of=wallet_entries.id)`,
      { orderId },
    );
    for (const refund of refunds) {
      await tx.exec(
        `UPDATE dbo.wallets SET balance=balance-@units,version=version+1,updated_at=SYSUTCDATETIME() WHERE asset=N'EGP';
        INSERT INTO dbo.wallet_entries(id,operation_id,effect_key,asset,units,kind,order_id,reversal_of,income_eligible,created_at)
        VALUES(NEWID(),@op,@effect,N'EGP',-CAST(@units AS decimal(18,4)),N'OrderReversal',@orderId,@original,0,@date)`,
        {
          units: refund.units,
          op: operationId,
          effect: `edit-refund-${refund.id}`,
          orderId,
          original: refund.id,
          date,
        },
      );
    }
  }
  async equityCorrection(input: EquityCorrectionInput, actor: Actor): Promise<OperationResultDto> {
    input = parseBody(equityCorrectionInputSchema, input);
    return this.db.transaction(async (tx) => {
      return runFinancialOperation(
        tx,
        {
          operationId: input.operationId,
          kind: 'wallets.equity_correction',
          canonicalPayload: input,
        },
        async () => {
          const state = await tx.one<{ initializedAt: Date | null }>(
            `SELECT initialized_at AS initializedAt FROM dbo.bookkeeping_state WHERE singleton_key = 'singleton'`,
          );
          if (!state?.initializedAt) {
            throw new DomainError(
              ErrorCode.CONFLICT,
              'Equity correction is only allowed when application is LIVE',
              409,
            );
          }

          const now = input.date ? new Date(input.date) : new Date();
          const amountDec = new Decimal(input.amount);
          const signedAmount = input.direction === 'Increase' ? amountDec : amountDec.negated();

          if (input.currency === 'USD') {
            const seedKey =
              input.direction === 'Increase'
                ? 'equity.correction.increase'
                : 'equity.correction.decrease';
            const catType = input.direction === 'Increase' ? 'income' : 'expense';
            const categoryId = await ensureCashCategory(tx, seedKey, catType);
            await postCashEntry(tx, {
              operationId: input.operationId,
              effectKey: `equity_correction_${input.operationId}`,
              categoryId,
              type: catType,
              currency: 'USD',
              amount: amountDec.toFixed(4),
              profitEligible: false,
              sourceKind: 'EquityCorrection',
              sourceId: input.operationId,
              note: input.reason,
              date: now,
            });
          } else {
            // EGP, HUAWEI, CNY
            const asset = input.currency as WalletAsset;
            const wallet = await tx.one<{ balance: string; version: number }>(
              `SELECT CONVERT(varchar(40), balance) AS balance, version
               FROM dbo.wallets WITH (UPDLOCK, HOLDLOCK)
               WHERE asset = @asset`,
              { asset },
            );
            if (!wallet) {
              throw new DomainError(ErrorCode.NOT_FOUND, `Wallet ${asset} not found`, 404);
            }

            const currentBalance = new Decimal(wallet.balance);
            const newBalance = currentBalance.plus(signedAmount);
            if (newBalance.lt(0)) {
              throw new DomainError(
                ErrorCode.INSUFFICIENT_BALANCE,
                `Equity correction would make ${asset} balance negative (${newBalance.toFixed(4)})`,
                400,
              );
            }

            await tx.exec(
              `UPDATE dbo.wallets
               SET balance = @balance, version = version + 1
               WHERE asset = @asset`,
              { balance: newBalance.toFixed(4), asset },
            );

            await tx.exec(
              `INSERT INTO dbo.wallet_entries (
                id, operation_id, effect_key, asset, units, kind,
                income_eligible, rate_snapshot, created_at
              ) VALUES (
                @id, @operationId, @effectKey, @asset, @units, N'EquityCorrection',
                0, NULL, @createdAt
              )`,
              {
                id: randomUUID(),
                operationId: input.operationId,
                effectKey: `equity_correction_${input.operationId}`,
                asset,
                units: signedAmount.toFixed(4),
                createdAt: now,
              },
            );
          }

          await appendAudit(tx, {
            action: AuditAction.WalletEquityCorrection,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: {
              currency: input.currency,
              amount: amountDec.toFixed(4),
              direction: input.direction,
              reason: input.reason,
            },
          });

          return { operationId: input.operationId, success: true };
        },
      );
    });
  }
}
