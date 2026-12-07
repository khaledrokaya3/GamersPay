import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type { Database, Sql, SqlValue } from '../../db/database';
import { parseBody } from '../../http/parse';
import { DomainError } from '../../shared-kernel/domain-error';
import { ErrorCode } from '../../shared/errors';
import type { Actor } from '../../shared/commerce';
import {
  investmentCreateSchema,
  investmentEditSchema,
  investmentSellSchema,
  investmentFundSchema,
  setGoldPriceSchema,
  updateEquityPriceSchema,
  updateCloudRateSchema,
  investmentScheduleSchema,
  type InvestmentCreateInput,
  type InvestmentEditInput,
  type InvestmentSellInput,
  type InvestmentFundInput,
  type SetGoldPriceInput,
  type UpdateEquityPriceInput,
  type UpdateCloudRateInput,
  type InvestmentDto,
  type InvestmentEventDto,
  type InvestmentDetailDto,
  type InvestmentSummaryDto,
  type InvestmentGoldPriceDto,
  type InvestmentPriceHistoryDto,
  type InvestmentRateHistoryDto,
  type GoldKarat,
} from '../../shared/investments';
import { appendAudit } from '../audit/infrastructure/append-audit';
import {
  ensureCashCategory,
  postCashEntry,
  runFinancialOperation,
} from '../finance/financial-postings';
import { fundInvestment, investmentCash, returnInvestment } from './investment-funding';
import { fetchIsaghaGoldPrices } from './isagha-scraper';
import {
  calculateInvestmentAccrual,
  calculateExpectedDailyReturn,
  isInvestmentHeldReleaseDay,
  isInvestmentPaymentDay,
  nextInvestmentDue,
} from './investment-schedule';

type InvestmentRow = Omit<
  InvestmentDto,
  'startAt' | 'nextDueAt' | 'schedule' | 'latestPriceId' | 'priceNotSet' | 'expectedDailyReturn'
> & {
  startAt: Date;
  nextDueAt: Date | null;
  scheduleJson: string | null;
};

const selectInvestment = `SELECT id,name,kind,type_mode AS typeMode,karat,CONVERT(varchar(40),weight_grams) AS weightGrams,
  CONVERT(varchar(40),making_charge) AS makingCharge,fund_kind AS fundKind,CONVERT(varchar(40),unit_price) AS unitPrice,
  CONVERT(varchar(40),units_count) AS unitsCount,CONVERT(varchar(40),management_fee_percentage) AS managementFeePercentage,
  rate_mode AS rateMode,CONVERT(varchar(40),cost_basis_egp) AS costBasisEgp,CONVERT(varchar(40),earning_cap) AS earningCap,
  CONVERT(varchar(40),lifetime_earned) AS lifetimeEarned,extra_params_json AS extraParamsJson,currency,status,
  CONVERT(varchar(40),principal) AS principal,CONVERT(varchar(40),balance) AS balance,CONVERT(varchar(40),pending_profit) AS pendingProfit,
  CONVERT(varchar(40),credited_profit) AS creditedProfit,CONVERT(varchar(40),realized_profit) AS realizedProfit,
  CONVERT(varchar(40),quantity) AS quantity,start_at AS startAt,next_due_at AS nextDueAt,version,
  schedule_json AS scheduleJson,processing_error AS processingError FROM dbo.investments`;

function toDto(
  row: InvestmentRow,
  options?: { latestPriceId?: string | null; priceNotSet?: boolean },
): InvestmentDto {
  const schedule = row.scheduleJson
    ? investmentScheduleSchema.parse(JSON.parse(row.scheduleJson))
    : null;
  const expectedDaily =
    row.status === 'Closed'
      ? '0.0000'
      : calculateExpectedDailyReturn(row.balance, schedule, row.earningCap, row.lifetimeEarned);

  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    typeMode: row.typeMode,
    karat: row.karat,
    weightGrams: row.weightGrams,
    makingCharge: row.makingCharge ?? '0.0000',
    fundKind: row.fundKind,
    unitPrice: row.unitPrice,
    unitsCount: row.unitsCount,
    managementFeePercentage: row.managementFeePercentage,
    rateMode: row.rateMode,
    costBasisEgp: row.costBasisEgp,
    earningCap: row.earningCap,
    lifetimeEarned: row.lifetimeEarned,
    extraParamsJson: row.extraParamsJson,
    currency: row.currency,
    status: row.status,
    principal: row.principal,
    balance: row.balance,
    pendingProfit: row.pendingProfit,
    creditedProfit: row.creditedProfit,
    realizedProfit: row.realizedProfit,
    quantity: row.quantity,
    version: row.version,
    processingError: row.processingError,
    startAt: row.startAt.toISOString(),
    nextDueAt: row.nextDueAt?.toISOString() ?? null,
    schedule,
    latestPriceId: options?.latestPriceId ?? null,
    priceNotSet: options?.priceNotSet ?? false,
    expectedDailyReturn: expectedDaily,
  };
}

async function lock(sql: Sql) {
  const row = await sql.one<{ result: number }>(`DECLARE @result int;
    EXEC @result=sp_getapplock @Resource=N'moneytracker:investments',@LockMode=N'Exclusive',@LockOwner=N'Transaction',@LockTimeout=15000;
    SELECT @result AS result`);
  if (!row || row.result < 0)
    throw new DomainError(
      ErrorCode.CONFLICT,
      'Investment processing is busy; retry the same operation',
      409,
    );
}

export class InvestmentsService {
  constructor(
    private readonly db: Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async requireSetup(sql: Sql) {
    const state = await sql.one<{ initializedAt: Date | null }>(
      `SELECT initialized_at AS initializedAt FROM dbo.bookkeeping_state WHERE singleton_key=N'singleton'`,
    );
    if (!state?.initializedAt)
      throw new DomainError(
        ErrorCode.BOOKKEEPING_SETUP_REQUIRED,
        'Set opening balances first',
        409,
      );
  }

  private async row(sql: Sql, id: string): Promise<InvestmentRow> {
    const row = await sql.one<InvestmentRow>(
      `${selectInvestment} WITH (UPDLOCK,HOLDLOCK) WHERE id=@id`,
      { id },
    );
    if (!row) throw new DomainError(ErrorCode.NOT_FOUND, 'Investment not found', 404);
    return row;
  }

  private async audit(sql: Sql, actor: Actor, action: string, id: string) {
    await appendAudit(sql, {
      action,
      userId: actor.userId,
      ipAddress: actor.ipAddress,
      metadata: { investmentId: id },
    });
  }

  private async event(
    sql: Sql,
    row: InvestmentRow,
    operationId: string,
    kind: string,
    amount: string,
    cash: string,
    now: Date,
  ) {
    await sql.exec(
      `INSERT INTO dbo.investment_events(id,investment_id,operation_id,kind,amount,cash_units,balance_after,pending_after,created_at)
      VALUES(@eventId,@id,@operationId,@kind,@amount,@cash,@balance,@pending,@now)`,
      {
        eventId: randomUUID(),
        id: row.id,
        operationId,
        kind,
        amount,
        cash,
        balance: row.balance,
        pending: row.pendingProfit,
        now,
      },
    );
  }

  async getLatestGoldPrice(sql: Sql, karat: GoldKarat): Promise<InvestmentGoldPriceDto | null> {
    const row = await sql.one<{
      id: string;
      karat: number;
      pricePerGram: string;
      effectiveAt: Date;
      createdAt: Date;
    }>(
      `SELECT TOP(1) id, karat, CONVERT(varchar(40), price_per_gram) AS pricePerGram, effective_at AS effectiveAt, created_at AS createdAt
       FROM dbo.investment_gold_prices
       WHERE karat = @karat
       ORDER BY effective_at DESC, created_at DESC`,
      { karat },
    );
    if (!row) return null;
    return {
      id: row.id,
      karat: row.karat as GoldKarat,
      pricePerGram: row.pricePerGram,
      effectiveAt: row.effectiveAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async getAllLatestGoldPrices(
    sql: Sql = this.db,
  ): Promise<Record<GoldKarat, InvestmentGoldPriceDto | null>> {
    const karats: GoldKarat[] = [18, 21, 24];
    const map: Record<GoldKarat, InvestmentGoldPriceDto | null> = { 18: null, 21: null, 24: null };
    for (const karat of karats) {
      map[karat] = await this.getLatestGoldPrice(sql, karat);
    }
    return map;
  }

  async setGoldPrice(input: SetGoldPriceInput, actor: Actor): Promise<InvestmentGoldPriceDto> {
    const body = parseBody(setGoldPriceSchema, input);
    return this.db.transaction(async (tx) => {
      await lock(tx);
      const now = body.effectiveAt ? new Date(body.effectiveAt) : this.now();
      const id = randomUUID();
      await tx.exec(
        `INSERT INTO dbo.investment_gold_prices (id, karat, price_per_gram, effective_at, created_at)
         VALUES (@id, @karat, @price, @now, SYSUTCDATETIME())`,
        { id, karat: body.karat, price: body.pricePerGram, now },
      );

      // Revalue all active digital gold positions with this karat
      const activeRows = await tx.query<{
        id: string;
        weightGrams: string;
        balance: string;
        pendingProfit: string;
      }>(
        `SELECT id, CONVERT(varchar(40), weight_grams) AS weightGrams, CONVERT(varchar(40), balance) AS balance, CONVERT(varchar(40), pending_profit) AS pendingProfit
         FROM dbo.investments
         WHERE kind = N'gold_funds' AND type_mode = N'digital' AND karat = @karat AND status = N'Active'`,
        { karat: body.karat },
      );

      for (const row of activeRows) {
        const newBalance = new Decimal(row.weightGrams)
          .times(body.pricePerGram)
          .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
          .toFixed(4);
        await tx.exec(
          `UPDATE dbo.investments SET balance=@newBalance, version=version+1, updated_at=@now WHERE id=@id`,
          { id: row.id, newBalance, now },
        );
        // operation_id is nvarchar(64) UNIQUE: a bare UUID per event. The old
        // 'gold-price:{priceId}:{investmentId}' template was 84 chars and its
        // insert truncated (500) whenever an active digital position existed.
        await tx.exec(
          `INSERT INTO dbo.investment_events(id,investment_id,operation_id,kind,amount,cash_units,balance_after,pending_after,created_at)
           VALUES(@eventId,@id,@opId,N'PriceUpdated',@price,0,@newBalance,@pending,@now)`,
          {
            eventId: randomUUID(),
            id: row.id,
            opId: randomUUID(),
            price: body.pricePerGram,
            newBalance,
            pending: row.pendingProfit,
            now,
          },
        );
      }

      await this.audit(tx, actor, 'investment.gold_price', id);
      return {
        id,
        karat: body.karat,
        pricePerGram: body.pricePerGram,
        effectiveAt: now.toISOString(),
        createdAt: now.toISOString(),
      };
    });
  }

  async syncGoldPricesFromIsagha(
    actor: Actor,
    scraper: () => Promise<Record<GoldKarat, string>> = fetchIsaghaGoldPrices,
  ): Promise<InvestmentGoldPriceDto[]> {
    const scrapedPrices = await scraper();
    const karats: GoldKarat[] = [18, 21, 24];

    return this.db.transaction(async (tx) => {
      await lock(tx);
      const now = this.now();
      const resultDtos: InvestmentGoldPriceDto[] = [];

      for (const karat of karats) {
        const scrapedPrice = scrapedPrices[karat];
        const latestPrice = await this.getLatestGoldPrice(tx, karat);

        if (latestPrice && new Decimal(latestPrice.pricePerGram).eq(new Decimal(scrapedPrice))) {
          resultDtos.push(latestPrice);
          continue;
        }

        const id = randomUUID();
        await tx.exec(
          `INSERT INTO dbo.investment_gold_prices (id, karat, price_per_gram, effective_at, created_at)
           VALUES (@id, @karat, @price, @now, SYSUTCDATETIME())`,
          { id, karat, price: scrapedPrice, now },
        );

        const activeRows = await tx.query<{
          id: string;
          weightGrams: string;
          balance: string;
          pendingProfit: string;
        }>(
          `SELECT id, CONVERT(varchar(40), weight_grams) AS weightGrams, CONVERT(varchar(40), balance) AS balance, CONVERT(varchar(40), pending_profit) AS pendingProfit
           FROM dbo.investments
           WHERE kind = N'gold_funds' AND type_mode = N'digital' AND karat = @karat AND status = N'Active'`,
          { karat },
        );

        for (const row of activeRows) {
          const newBalance = new Decimal(row.weightGrams)
            .times(scrapedPrice)
            .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
            .toFixed(4);
          await tx.exec(
            `UPDATE dbo.investments SET balance=@newBalance, version=version+1, updated_at=@now WHERE id=@id`,
            { id: row.id, newBalance, now },
          );
          await tx.exec(
            `INSERT INTO dbo.investment_events(id,investment_id,operation_id,kind,amount,cash_units,balance_after,pending_after,created_at)
             VALUES(@eventId,@id,@opId,N'PriceUpdated',@price,0,@newBalance,@pending,@now)`,
            {
              eventId: randomUUID(),
              id: row.id,
              opId: randomUUID(),
              price: scrapedPrice,
              newBalance,
              pending: row.pendingProfit,
              now,
            },
          );
        }

        await this.audit(tx, actor, 'investment.gold_price', id);

        resultDtos.push({
          id,
          karat,
          pricePerGram: scrapedPrice,
          effectiveAt: now.toISOString(),
          createdAt: now.toISOString(),
        });
      }

      return resultDtos;
    });
  }

  async updateEquityPrice(
    id: string,
    input: UpdateEquityPriceInput,
    actor: Actor,
  ): Promise<InvestmentPriceHistoryDto> {
    const body = parseBody(updateEquityPriceSchema, input);
    return this.db.transaction(async (tx) => {
      await lock(tx);
      const row = await this.row(tx, id);
      if (row.kind !== 'equity_funds') {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'Price history is only supported for equity funds',
          400,
        );
      }
      if (row.status === 'Closed') {
        throw new DomainError(ErrorCode.CONFLICT, 'Investment is closed', 409);
      }
      const now = body.effectiveAt ? new Date(body.effectiveAt) : this.now();
      const historyId = randomUUID();
      await tx.exec(
        `INSERT INTO dbo.investment_price_history (id, investment_id, unit_price, effective_at, note, created_at)
         VALUES (@id, @invId, @price, @now, @note, SYSUTCDATETIME())`,
        { id: historyId, invId: id, price: body.unitPrice, now, note: body.note ?? null },
      );

      const newBalance = new Decimal(row.unitsCount || '0')
        .times(body.unitPrice)
        .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
        .toFixed(4);

      await tx.exec(
        `UPDATE dbo.investments SET unit_price=@price, balance=@balance, version=version+1, updated_at=@now WHERE id=@id`,
        { id, price: body.unitPrice, balance: newBalance, now },
      );

      await tx.exec(
        `INSERT INTO dbo.investment_events(id,investment_id,operation_id,kind,amount,cash_units,balance_after,pending_after,created_at)
         VALUES(@eventId,@id,@opId,N'PriceUpdated',@price,0,@balance,@pending,@now)`,
        {
          eventId: randomUUID(),
          id,
          opId: `equity-price:${historyId.toLowerCase()}`,
          price: body.unitPrice,
          balance: newBalance,
          pending: row.pendingProfit,
          now,
        },
      );

      await this.audit(tx, actor, 'investment.equity_price', id);
      return {
        id: historyId,
        investmentId: id,
        unitPrice: body.unitPrice,
        effectiveAt: now.toISOString(),
        note: body.note ?? null,
        createdAt: now.toISOString(),
      };
    });
  }

  async updateCloudRate(
    id: string,
    input: UpdateCloudRateInput,
    actor: Actor,
  ): Promise<InvestmentRateHistoryDto> {
    const body = parseBody(updateCloudRateSchema, input);
    return this.db.transaction(async (tx) => {
      await lock(tx);
      const row = await this.row(tx, id);
      if (row.kind !== 'clouds') {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'Rate updates are only supported for clouds',
          400,
        );
      }
      if (row.status === 'Closed') {
        throw new DomainError(ErrorCode.CONFLICT, 'Investment is closed', 409);
      }
      const now = body.effectiveAt ? new Date(body.effectiveAt) : this.now();
      const historyId = randomUUID();
      await tx.exec(
        `INSERT INTO dbo.investment_rate_history (id, investment_id, percentage, effective_at, created_at)
         VALUES (@id, @invId, @pct, @now, SYSUTCDATETIME())`,
        { id: historyId, invId: id, pct: body.percentage, now },
      );

      const schedule = investmentScheduleSchema.parse(JSON.parse(row.scheduleJson!));
      schedule.percentage = body.percentage;
      await tx.exec(
        `UPDATE dbo.investments SET schedule_json=@schedule, version=version+1, updated_at=@now WHERE id=@id`,
        { id, schedule: JSON.stringify(schedule), now },
      );

      await tx.exec(
        `INSERT INTO dbo.investment_events(id,investment_id,operation_id,kind,amount,percentage,balance_after,pending_after,created_at)
         VALUES(@eventId,@id,@opId,N'RateUpdated',0,@pct,@balance,@pending,@now)`,
        {
          eventId: randomUUID(),
          id,
          opId: `cloud-rate:${historyId.toLowerCase()}`,
          pct: body.percentage,
          balance: row.balance,
          pending: row.pendingProfit,
          now,
        },
      );

      await this.audit(tx, actor, 'investment.rate_history', id);
      return {
        id: historyId,
        investmentId: id,
        percentage: body.percentage,
        effectiveAt: now.toISOString(),
        createdAt: now.toISOString(),
      };
    });
  }

  async create(input: InvestmentCreateInput, actor: Actor): Promise<InvestmentDto> {
    const body = parseBody(investmentCreateSchema, input);
    const now = this.now(),
      start = new Date(body.startAt);
    const earliest = new Date(now);
    earliest.setUTCFullYear(earliest.getUTCFullYear() - 10);
    if (start > now || start < earliest)
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Investment start must be within the previous ten years',
        400,
      );

    return this.db.transaction(async (tx) => {
      await lock(tx);
      await this.requireSetup(tx);
      return runFinancialOperation(
        tx,
        { operationId: body.operationId, kind: 'InvestmentCreate', canonicalPayload: body },
        async () => {
          let principal = '0.0000';
          let balance = '0.0000';
          let costBasisEgp = '0.0000';
          let typeMode: string | null = null;
          let karat: number | null = null;
          let weightGrams: string | null = null;
          let makingCharge = '0.0000';
          let fundKind: string | null = null;
          let unitPrice: string | null = null;
          let unitsCount: string | null = null;
          let managementFee: string | null = null;
          let rateMode = 'fixed';
          let earningCap: string | null = null;
          let scheduleJson: string | null = null;
          let nextDueAt: Date | null = null;

          if (body.kind === 'direct_stocks') {
            principal = body.amount;
            balance = body.amount;
            costBasisEgp = body.amount;
          } else if (body.kind === 'clouds') {
            principal = body.amount;
            balance = body.amount;
            costBasisEgp = body.amount;
            scheduleJson = JSON.stringify(body.schedule);
            rateMode = body.rateMode;
            earningCap = body.earningCap ?? null;

            // Historical catch-up validation
            let curBalance = body.amount,
              curPending = '0.0000',
              curLifetime = '0.0000',
              due = nextInvestmentDue(body.schedule, start);
            try {
              while (due <= now) {
                const accrued = calculateInvestmentAccrual(
                  curBalance,
                  curPending,
                  body.schedule.percentage,
                  isInvestmentPaymentDay(body.schedule, due),
                  earningCap,
                  curLifetime,
                  isInvestmentHeldReleaseDay(body.schedule, due),
                );
                curBalance = accrued.balance;
                curPending = accrued.pending;
                curLifetime = accrued.lifetimeEarned;
                due = nextInvestmentDue(body.schedule, due);
              }
            } catch (error) {
              if (!(error instanceof RangeError)) throw error;
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Historical returns exceed the supported range; correct the amount or return schedule',
                400,
              );
            }
            nextDueAt = nextInvestmentDue(body.schedule, start);
          } else if (body.kind === 'gold_funds') {
            typeMode = body.typeMode;
            karat = body.karat;
            weightGrams = body.weightGrams;
            if (body.typeMode === 'digital') {
              const latestPrice = await this.getLatestGoldPrice(tx, body.karat);
              if (!latestPrice) {
                throw new DomainError(
                  ErrorCode.CONFLICT,
                  'No gold price set for this karat. Set gold price first.',
                  400,
                );
              }
              if (latestPrice.id.toLowerCase() !== body.expectedPriceId?.toLowerCase()) {
                throw new DomainError(
                  ErrorCode.PRICE_CHANGED,
                  'The gold price has changed since you loaded this page',
                  409,
                );
              }
              const computedAmount = new Decimal(body.weightGrams)
                .times(latestPrice.pricePerGram)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4);
              principal = computedAmount;
              balance = computedAmount;
              costBasisEgp = computedAmount;
            } else {
              makingCharge = body.makingCharge ?? '0.0000';
              const computedAmount = new Decimal(body.weightGrams)
                .times(body.purchasePricePerGram!)
                .plus(makingCharge)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4);
              principal = computedAmount;
              balance = computedAmount;
              costBasisEgp = computedAmount;
            }
          } else if (body.kind === 'equity_funds') {
            fundKind = body.fundKind;
            unitsCount = body.unitsCount;
            unitPrice = body.unitPrice;
            managementFee = body.managementFeePercentage ?? null;
            const computedAmount = new Decimal(body.unitsCount)
              .times(body.unitPrice)
              .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
              .toFixed(4);
            principal = computedAmount;
            balance = computedAmount;
            costBasisEgp = computedAmount;
          }

          const id = randomUUID();
          await tx.exec(
            `INSERT INTO dbo.investments (
              id, name, kind, type_mode, karat, weight_grams, making_charge,
              fund_kind, unit_price, units_count, management_fee_percentage,
              rate_mode, cost_basis_egp, earning_cap, lifetime_earned, extra_params_json,
              currency, status, principal, balance, pending_profit, credited_profit, realized_profit,
              quantity, schedule_json, start_at, next_due_at, version, created_at, updated_at
            ) VALUES (
              @id, @name, @kind, @typeMode, @karat, @weightGrams, @makingCharge,
              @fundKind, @unitPrice, @unitsCount, @managementFee,
              @rateMode, @costBasisEgp, @earningCap, 0, NULL,
              @currency, N'Active', @principal, @balance, 0, 0, 0,
              @quantity, @scheduleJson, @start, @nextDueAt, 1, SYSUTCDATETIME(), SYSUTCDATETIME()
            )`,
            {
              id,
              name: body.name,
              kind: body.kind,
              typeMode,
              karat,
              weightGrams,
              makingCharge,
              fundKind,
              unitPrice,
              unitsCount,
              managementFee,
              rateMode,
              costBasisEgp,
              earningCap,
              currency: 'EGP',
              principal,
              balance,
              quantity: body.kind === 'direct_stocks' ? (body.quantity ?? null) : null,
              scheduleJson,
              start,
              nextDueAt,
            },
          );

          if (body.kind === 'equity_funds') {
            const priceHistoryId = randomUUID();
            await tx.exec(
              `INSERT INTO dbo.investment_price_history (id, investment_id, unit_price, effective_at, note, created_at)
               VALUES (@id, @invId, @price, @now, N'Initial price', SYSUTCDATETIME())`,
              { id: priceHistoryId, invId: id, price: body.unitPrice, now },
            );
          }

          await fundInvestment(tx, {
            id,
            amount: principal,
            operationId: body.operationId,
            now,
          });

          const row = await this.row(tx, id);
          await this.event(
            tx,
            row,
            body.operationId,
            'Funded',
            principal,
            new Decimal(principal).negated().toFixed(4),
            now,
          );
          await this.audit(tx, actor, 'investment.create', id);
          return toDto(row);
        },
      );
    });
  }

  async fund(id: string, input: InvestmentFundInput, actor: Actor): Promise<InvestmentDto> {
    const body = parseBody(investmentFundSchema, input);
    return this.db.transaction(async (tx) => {
      await lock(tx);
      await this.requireSetup(tx);
      const row = await this.row(tx, id);
      if (row.status !== 'Active') {
        throw new DomainError(
          ErrorCode.CONFLICT,
          'Can only add funds to an Active investment',
          409,
        );
      }

      return runFinancialOperation(
        tx,
        {
          operationId: body.operationId,
          kind: 'InvestmentFund',
          canonicalPayload: { ...body, id: id.toLowerCase() },
        },
        async () => {
          const now = this.now();
          let addAmount = '0.0000';

          if (body.kind === 'direct_stocks') {
            addAmount = body.amount;
            // Quantity is the only direct_stocks-only write in fund(). It must
            // never echo the stored value back: the stored quantity round-trips
            // through CONVERT(varchar) and an NVarChar parameter, and writing it
            // back re-validates it against CK_investments_quantity
            // (quantity IS NULL OR quantity > 0). Only a provided positive
            // quantity changes the column, incremented in SQL; an absent
            // quantity leaves the stored value untouched.
            if (body.quantity) {
              await tx.exec(
                `UPDATE dbo.investments
                 SET principal = principal + @addAmount, cost_basis_egp = cost_basis_egp + @addAmount,
                     balance = balance + @addAmount, quantity = COALESCE(quantity, 0) + @addQty, version = version + 1, updated_at = @now
                 WHERE id = @id`,
                { id, addAmount, addQty: body.quantity, now },
              );
            } else {
              await tx.exec(
                `UPDATE dbo.investments
                 SET principal = principal + @addAmount, cost_basis_egp = cost_basis_egp + @addAmount,
                     balance = balance + @addAmount, version = version + 1, updated_at = @now
                 WHERE id = @id`,
                { id, addAmount, now },
              );
            }
          } else if (body.kind === 'clouds') {
            addAmount = body.amount;
            await tx.exec(
              `UPDATE dbo.investments
               SET principal = principal + @addAmount, cost_basis_egp = cost_basis_egp + @addAmount,
                   balance = balance + @addAmount, version = version + 1, updated_at = @now
               WHERE id = @id`,
              { id, addAmount, now },
            );
          } else if (body.kind === 'gold_digital') {
            const latestPrice = await this.getLatestGoldPrice(tx, row.karat as GoldKarat);
            if (!latestPrice) {
              throw new DomainError(ErrorCode.CONFLICT, 'No gold price set for this karat', 400);
            }
            if (latestPrice.id.toLowerCase() !== body.expectedPriceId.toLowerCase()) {
              throw new DomainError(
                ErrorCode.PRICE_CHANGED,
                'The gold price has changed since you loaded this page',
                409,
              );
            }
            addAmount = new Decimal(body.weightGrams)
              .times(latestPrice.pricePerGram)
              .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
              .toFixed(4);
            const newWeightGrams = new Decimal(row.weightGrams || '0')
              .plus(body.weightGrams)
              .toFixed(8);
            await tx.exec(
              `UPDATE dbo.investments
               SET principal = principal + @addAmount, cost_basis_egp = cost_basis_egp + @addAmount,
                   balance = balance + @addAmount, weight_grams = @newWeightGrams, version = version + 1, updated_at = @now
               WHERE id = @id`,
              { id, addAmount, newWeightGrams, now },
            );
          } else if (body.kind === 'gold_physical') {
            const mc = body.makingCharge ?? '0';
            addAmount = new Decimal(body.weightGrams)
              .times(body.purchasePricePerGram)
              .plus(mc)
              .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
              .toFixed(4);
            const newWeightGrams = new Decimal(row.weightGrams || '0')
              .plus(body.weightGrams)
              .toFixed(8);
            const newMaking = new Decimal(row.makingCharge || '0').plus(mc).toFixed(4);
            await tx.exec(
              `UPDATE dbo.investments
               SET principal = principal + @addAmount, cost_basis_egp = cost_basis_egp + @addAmount,
                   balance = balance + @addAmount, weight_grams = @newWeightGrams, making_charge = @newMaking, version = version + 1, updated_at = @now
               WHERE id = @id`,
              { id, addAmount, newWeightGrams, newMaking, now },
            );
          } else if (body.kind === 'equity_funds') {
            addAmount = new Decimal(body.unitsCount)
              .times(body.unitPrice)
              .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
              .toFixed(4);
            const newUnitsCount = new Decimal(row.unitsCount || '0')
              .plus(body.unitsCount)
              .toFixed(8);
            const newUnitPrice = body.unitPrice;
            await tx.exec(
              `UPDATE dbo.investments
               SET principal = principal + @addAmount, cost_basis_egp = cost_basis_egp + @addAmount,
                   balance = balance + @addAmount, units_count = @newUnitsCount, unit_price = @newUnitPrice, version = version + 1, updated_at = @now
               WHERE id = @id`,
              { id, addAmount, newUnitsCount, newUnitPrice, now },
            );
          }

          await fundInvestment(tx, {
            id,
            amount: addAmount,
            operationId: body.operationId,
            now,
          });

          const updated = await this.row(tx, id);
          await this.event(
            tx,
            updated,
            body.operationId,
            'Funded',
            addAmount,
            new Decimal(addAmount).negated().toFixed(4),
            now,
          );
          await this.audit(tx, actor, 'investment.fund', id);
          return toDto(updated);
        },
      );
    });
  }

  private async settle(sql: Sql, row: InvestmentRow, now: Date) {
    if (
      row.status !== 'Active' ||
      !row.nextDueAt ||
      row.nextDueAt > now ||
      row.processingError ||
      row.kind !== 'clouds'
    )
      return;
    const schedule = investmentScheduleSchema.parse(JSON.parse(row.scheduleJson!));
    const events: Record<string, SqlValue>[] = [];
    let due = row.nextDueAt;
    let processingError: string | null = null;
    let curLifetime = row.lifetimeEarned;
    let reachedCap = false;

    while (due <= now && events.length < 3700) {
      const previous = row.balance;
      const credit = isInvestmentPaymentDay(schedule, due);
      const releaseHeld = isInvestmentHeldReleaseDay(schedule, due);
      let result: ReturnType<typeof calculateInvestmentAccrual>;
      try {
        result = calculateInvestmentAccrual(
          row.balance,
          row.pendingProfit,
          schedule.percentage,
          credit,
          row.earningCap,
          curLifetime,
          releaseHeld,
        );
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        processingError = error.message.slice(0, 1000);
        break;
      }
      row.balance = result.balance;
      row.pendingProfit = result.pending;
      row.creditedProfit = new Decimal(row.creditedProfit).plus(result.released).toFixed(4);
      curLifetime = result.lifetimeEarned;

      if (row.earningCap && new Decimal(curLifetime).gte(row.earningCap)) {
        reachedCap = true;
      }

      events.push({
        eventId: randomUUID(),
        id: row.id,
        operationId: `accrual:${row.id.toLowerCase()}:${due.getTime()}`,
        kind: credit ? 'ProfitCredited' : 'ProfitHeld',
        amount: credit ? result.released : result.earned,
        base: previous,
        percentage: schedule.percentage,
        balance: row.balance,
        pending: row.pendingProfit,
        due,
        now,
      });

      if (reachedCap && new Decimal(row.pendingProfit).isZero()) {
        events.push({
          eventId: randomUUID(),
          id: row.id,
          operationId: `cap-reached:${row.id.toLowerCase()}:${due.getTime()}`,
          kind: 'CapReached',
          amount: '0',
          base: row.balance,
          percentage: schedule.percentage,
          balance: row.balance,
          pending: '0',
          due: null,
          now,
        });
        row.status = 'Completed';
        due = null as unknown as Date;
        break;
      }

      due = nextInvestmentDue(schedule, due);
    }

    for (let offset = 0; offset < events.length; offset += 50) {
      const batch = events.slice(offset, offset + 50),
        params: Record<string, SqlValue> = {};
      const values = batch.map((entry, index) => {
        for (const [key, value] of Object.entries(entry)) params[`${key}${index}`] = value;
        return `(@eventId${index},@id${index},@operationId${index},@kind${index},@amount${index},@base${index},@percentage${index},@balance${index},@pending${index},@due${index},@now${index})`;
      });
      await sql.exec(
        `INSERT INTO dbo.investment_events(id,investment_id,operation_id,kind,amount,base_amount,percentage,balance_after,pending_after,scheduled_at,created_at) VALUES ${values.join(',')}`,
        params,
      );
    }

    row.nextDueAt = due;
    row.lifetimeEarned = curLifetime;
    row.version += events.length + (processingError ? 1 : 0);
    row.processingError = processingError;
    await sql.exec(
      `UPDATE dbo.investments
       SET balance=@balance,pending_profit=@pending,credited_profit=@credited,lifetime_earned=@lifetime,
           status=@status,next_due_at=@next,version=@version,processing_error=@error,updated_at=@now
       WHERE id=@id`,
      {
        id: row.id,
        balance: row.balance,
        pending: row.pendingProfit,
        credited: row.creditedProfit,
        lifetime: row.lifetimeEarned,
        status: row.status,
        next: due,
        version: row.version,
        error: processingError,
        now,
      },
    );
  }

  private async processOne(id: string) {
    return this.db.transaction(async (tx) => {
      await lock(tx);
      const row = await this.row(tx, id);
      await this.settle(tx, row, this.now());
    });
  }

  async processDue(): Promise<{ processed: number }> {
    const due = await this.db.query<{ id: string }>(
      `SELECT TOP(25) id FROM dbo.investments WHERE status=N'Active' AND processing_error IS NULL AND next_due_at<=@now ORDER BY next_due_at,id`,
      { now: this.now() },
    );
    let processed = 0;
    for (const row of due) {
      try {
        await this.processOne(row.id);
        processed++;
      } catch (error) {
        console.error(
          'Investment processing:',
          row.id,
          error instanceof Error ? error.message : 'processing failed',
        );
      }
    }
    return { processed };
  }

  async summary(): Promise<InvestmentSummaryDto> {
    await this.processDue();
    const rows = await this.db.query<InvestmentRow>(
      `${selectInvestment} ORDER BY created_at DESC,id`,
    );
    const goldPrices = await this.getAllLatestGoldPrices(this.db);

    const sum = (
      field: 'costBasisEgp' | 'balance' | 'creditedProfit' | 'pendingProfit' | 'realizedProfit',
      notClosed = false,
    ) =>
      rows
        .filter((row) => !notClosed || row.status !== 'Closed')
        .reduce((n, row) => n.plus(row[field] || '0'), new Decimal(0))
        .toFixed(4);

    const dtos = rows.map((row) => toDto(row));
    const totalDailyReturn = dtos
      .filter((d) => d.status !== 'Closed')
      .reduce((n, d) => n.plus(d.expectedDailyReturn || '0'), new Decimal(0))
      .toFixed(4);

    const totalBalance = sum('balance', true);

    const byType: InvestmentSummaryDto['byType'] = {
      direct_stocks: {
        count: 0,
        balance: '0.0000',
        costBasisEgp: '0.0000',
        expectedDailyReturn: '0.0000',
        percentageOfPortfolio: 0,
      },
      clouds: {
        count: 0,
        balance: '0.0000',
        costBasisEgp: '0.0000',
        expectedDailyReturn: '0.0000',
        percentageOfPortfolio: 0,
      },
      gold_funds: {
        count: 0,
        balance: '0.0000',
        costBasisEgp: '0.0000',
        expectedDailyReturn: '0.0000',
        percentageOfPortfolio: 0,
      },
      equity_funds: {
        count: 0,
        balance: '0.0000',
        costBasisEgp: '0.0000',
        expectedDailyReturn: '0.0000',
        percentageOfPortfolio: 0,
      },
    };

    for (const d of dtos) {
      if (d.status === 'Closed') continue;
      const t = byType[d.kind];
      t.count += 1;
      t.balance = new Decimal(t.balance).plus(d.balance).toFixed(4);
      t.costBasisEgp = new Decimal(t.costBasisEgp).plus(d.costBasisEgp).toFixed(4);
      t.expectedDailyReturn = new Decimal(t.expectedDailyReturn)
        .plus(d.expectedDailyReturn || '0')
        .toFixed(4);
    }

    const totalBalDec = new Decimal(totalBalance);
    for (const kind of ['direct_stocks', 'clouds', 'gold_funds', 'equity_funds'] as const) {
      if (totalBalDec.gt(0)) {
        byType[kind].percentageOfPortfolio = Math.round(
          new Decimal(byType[kind].balance).dividedBy(totalBalDec).times(100).toNumber(),
        );
      }
    }

    const totals: InvestmentSummaryDto['totals'] = {
      capital: sum('costBasisEgp', true),
      balance: totalBalance,
      creditedProfit: sum('creditedProfit'),
      heldProfit: sum('pendingProfit', true),
      realizedProfit: sum('realizedProfit'),
      expectedDailyReturn: totalDailyReturn,
    };

    return {
      ...(await investmentCash(this.db)),
      totals,
      byType,
      investments: dtos,
      goldPrices,
    };
  }

  async detail(id: string, page = 1): Promise<InvestmentDetailDto> {
    await this.processOne(id);
    const row = await this.db.one<InvestmentRow>(`${selectInvestment} WHERE id=@id`, { id });
    if (!row) throw new DomainError(ErrorCode.NOT_FOUND, 'Investment not found', 404);
    const pageSize = 20;
    const count = await this.db.one<{ count: number }>(
      `SELECT COUNT(*) AS count FROM dbo.investment_events WHERE investment_id=@id`,
      { id },
    );
    const events = await this.db.query<
      Omit<InvestmentEventDto, 'createdAt' | 'scheduledAt'> & {
        createdAt: Date;
        scheduledAt: Date | null;
      }
    >(
      `SELECT id,kind,CONVERT(varchar(40),amount) AS amount,CONVERT(varchar(40),cash_units) AS cashUnits,CONVERT(varchar(40),base_amount) AS baseAmount,
       CONVERT(varchar(40),percentage) AS percentage,CONVERT(varchar(40),balance_after) AS balanceAfter,
       CONVERT(varchar(40),pending_after) AS pendingAfter,scheduled_at AS scheduledAt,created_at AS createdAt
       FROM dbo.investment_events WHERE investment_id=@id ORDER BY created_at DESC,scheduled_at DESC,id DESC OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`,
      { id, offset: (page - 1) * pageSize, pageSize },
    );

    let priceHistory: InvestmentPriceHistoryDto[] | undefined;
    let rateHistory: InvestmentRateHistoryDto[] | undefined;
    let latestPriceId: string | null = null;
    let priceNotSet = false;

    if (row.kind === 'equity_funds') {
      const pRows = await this.db.query<{
        id: string;
        investmentId: string;
        unitPrice: string;
        effectiveAt: Date;
        note: string | null;
        createdAt: Date;
      }>(
        `SELECT id, investment_id AS investmentId, CONVERT(varchar(40), unit_price) AS unitPrice, effective_at AS effectiveAt, note, created_at AS createdAt
         FROM dbo.investment_price_history WHERE investment_id = @id ORDER BY effective_at DESC`,
        { id },
      );
      priceHistory = pRows.map((r) => ({
        ...r,
        effectiveAt: r.effectiveAt.toISOString(),
        createdAt: r.createdAt.toISOString(),
      }));
      latestPriceId = priceHistory[0]?.id ?? null;
      priceNotSet = !latestPriceId;
    } else if (row.kind === 'clouds') {
      const rRows = await this.db.query<{
        id: string;
        investmentId: string;
        percentage: string;
        effectiveAt: Date;
        createdAt: Date;
      }>(
        `SELECT id, investment_id AS investmentId, CONVERT(varchar(40), percentage) AS percentage, effective_at AS effectiveAt, created_at AS createdAt
         FROM dbo.investment_rate_history WHERE investment_id = @id ORDER BY effective_at DESC`,
        { id },
      );
      rateHistory = rRows.map((r) => ({
        ...r,
        effectiveAt: r.effectiveAt.toISOString(),
        createdAt: r.createdAt.toISOString(),
      }));
    } else if (row.kind === 'gold_funds' && row.typeMode === 'digital' && row.karat) {
      const goldPrice = await this.getLatestGoldPrice(this.db, row.karat as GoldKarat);
      latestPriceId = goldPrice?.id ?? null;
      priceNotSet = !latestPriceId;
    }

    return {
      investment: toDto(row, { latestPriceId, priceNotSet }),
      events: events.map((event) => ({
        ...event,
        createdAt: event.createdAt.toISOString(),
        scheduledAt: event.scheduledAt?.toISOString() ?? null,
      })),
      priceHistory,
      rateHistory,
      total: count?.count ?? 0,
      page,
      pageSize,
    };
  }

  async edit(id: string, input: InvestmentEditInput, actor: Actor): Promise<InvestmentDto> {
    const body = parseBody(investmentEditSchema, input);
    await this.processOne(id);
    return this.db.transaction(async (tx) => {
      await lock(tx);
      return runFinancialOperation(
        tx,
        {
          operationId: body.operationId,
          kind: 'InvestmentEdit',
          canonicalPayload: { ...body, id: id.toLowerCase() },
        },
        async () => {
          const now = this.now();
          const row = await this.row(tx, id);
          await this.settle(tx, row, now);

          if (row.status === 'Closed') {
            throw new DomainError(ErrorCode.CONFLICT, 'Investment is closed', 409);
          }
          if (row.version !== body.expectedVersion) {
            throw new DomainError(
              ErrorCode.CONFLICT,
              'Investment has been modified concurrently',
              409,
            );
          }
          if (body.schedule && row.kind !== 'clouds') {
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Only clouds can have a return schedule',
              400,
            );
          }

          let newStatus = row.status;
          let next = row.nextDueAt;
          const schedule =
            body.schedule ??
            (row.scheduleJson
              ? investmentScheduleSchema.parse(JSON.parse(row.scheduleJson))
              : null);

          // If raising or lowering earningCap on a Completed account
          const newCap = body.earningCap !== undefined ? body.earningCap : row.earningCap;
          if (row.kind === 'clouds') {
            if (row.status === 'Completed' && newCap) {
              if (new Decimal(row.lifetimeEarned).lt(newCap)) {
                // Reactivate and recalculate next_due_at
                newStatus = 'Active';
                next = schedule ? nextInvestmentDue(schedule, now) : null;
              }
            } else if (body.schedule && !row.processingError && newStatus === 'Active') {
              next = nextInvestmentDue(body.schedule, now);
            }
          }

          await tx.exec(
            `UPDATE dbo.investments
             SET name=@name,schedule_json=@schedule,earning_cap=@cap,status=@status,next_due_at=@next,
                 version=version+1,processing_error=@error,updated_at=@now
             WHERE id=@id`,
            {
              id,
              name: body.name ?? row.name,
              schedule: schedule ? JSON.stringify(schedule) : null,
              cap: newCap,
              status: newStatus,
              next,
              now,
              error: body.schedule ? null : row.processingError,
            },
          );
          const updated = await this.row(tx, id);
          await this.event(tx, updated, body.operationId, 'SettingsChanged', '0', '0', now);
          await this.audit(tx, actor, 'investment.edit', id);
          return toDto(updated);
        },
      );
    });
  }

  async sell(id: string, input: InvestmentSellInput, actor: Actor): Promise<InvestmentDto> {
    const body = parseBody(investmentSellSchema, input);
    await this.processOne(id);
    return this.db.transaction(async (tx) => {
      await lock(tx);
      return runFinancialOperation(
        tx,
        {
          operationId: body.operationId,
          kind: 'InvestmentSell',
          canonicalPayload: { ...body, id: id.toLowerCase() },
        },
        async () => {
          const now = this.now();
          const row = await this.row(tx, id);
          await this.settle(tx, row, now);

          if (row.status === 'Closed') {
            throw new DomainError(ErrorCode.CONFLICT, 'Investment is already closed', 409);
          }
          if (row.version !== body.expectedVersion) {
            throw new DomainError(
              ErrorCode.CONFLICT,
              'Investment has been modified concurrently',
              409,
            );
          }

          let saleAmount = '0.0000';
          let soldCostBasis = '0.0000';
          let isFinalSale = body.isFull;
          let eventKind = 'Sold';
          let newBalance = '0.0000';
          let newCostBasis = '0.0000';
          let newWeightGrams = row.weightGrams;
          let newUnitsCount = row.unitsCount;
          let newStatus = isFinalSale ? 'Closed' : row.status;
          let newNextDue = isFinalSale ? null : row.nextDueAt;

          if (body.kind === 'direct_stocks') {
            if (row.kind !== 'direct_stocks') {
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Kind mismatch for direct stocks sale',
                400,
              );
            }
            saleAmount = body.saleAmount;
            soldCostBasis = row.costBasisEgp;
            eventKind = 'Sold';
            newBalance = '0.0000';
            newCostBasis = '0.0000';
          } else if (body.kind === 'clouds') {
            if (row.kind !== 'clouds') {
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Kind mismatch for clouds withdrawal',
                400,
              );
            }
            if (body.isFull) {
              if (new Decimal(row.pendingProfit).gt(0)) {
                throw new DomainError(
                  ErrorCode.CONFLICT,
                  'Release held returns on the next selected payment day before closing',
                  409,
                );
              }
              saleAmount = row.balance;
              soldCostBasis = row.costBasisEgp;
              eventKind = 'Closed';
              newBalance = '0.0000';
              newCostBasis = '0.0000';
            } else {
              const withdraw = new Decimal(body.withdrawAmount!);
              if (withdraw.gte(row.balance)) {
                throw new DomainError(
                  ErrorCode.VALIDATION_ERROR,
                  'Partial withdrawal must be less than current balance; use full withdrawal to close',
                  400,
                );
              }
              saleAmount = withdraw.toFixed(4);
              const fromProfit = Decimal.min(withdraw, new Decimal(row.creditedProfit));
              const fromPrincipal = withdraw.minus(fromProfit);
              soldCostBasis = fromPrincipal.toFixed(4);

              newBalance = new Decimal(row.balance).minus(withdraw).toFixed(4);
              newCostBasis = new Decimal(row.costBasisEgp).minus(soldCostBasis).toFixed(4);
              row.creditedProfit = new Decimal(row.creditedProfit).minus(fromProfit).toFixed(4);
              eventKind = 'PartialSale';
              isFinalSale = false;
              newStatus = row.status;
              newNextDue = row.nextDueAt;
            }
          } else if (body.kind === 'gold_digital') {
            if (row.kind !== 'gold_funds' || row.typeMode !== 'digital') {
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Kind mismatch for digital gold sale',
                400,
              );
            }
            const latestPrice = await this.getLatestGoldPrice(tx, row.karat as GoldKarat);
            if (!latestPrice) {
              throw new DomainError(ErrorCode.CONFLICT, 'No gold price set for this karat', 400);
            }
            if (latestPrice.id.toLowerCase() !== body.expectedPriceId.toLowerCase()) {
              throw new DomainError(
                ErrorCode.PRICE_CHANGED,
                'The gold price has changed since you loaded this page',
                409,
              );
            }

            if (body.isFull) {
              saleAmount = new Decimal(row.weightGrams || '0')
                .times(latestPrice.pricePerGram)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4);
              soldCostBasis = row.costBasisEgp; // Exact remainder on full sale
              eventKind = 'GoldSold';
              newBalance = '0.0000';
              newCostBasis = '0.0000';
              newWeightGrams = '0.00000000';
            } else {
              const soldGrams = new Decimal(body.grams!);
              const curWeight = new Decimal(row.weightGrams || '0');
              if (soldGrams.gte(curWeight)) {
                throw new DomainError(
                  ErrorCode.VALIDATION_ERROR,
                  'Partial grams must be less than total grams; use full sale to sell all',
                  400,
                );
              }
              const fraction = soldGrams.dividedBy(curWeight);
              soldCostBasis = new Decimal(row.costBasisEgp)
                .times(fraction)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4);
              saleAmount = soldGrams
                .times(latestPrice.pricePerGram)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4);
              newCostBasis = new Decimal(row.costBasisEgp).minus(soldCostBasis).toFixed(4);
              newWeightGrams = curWeight.minus(soldGrams).toFixed(8);
              newBalance = new Decimal(newWeightGrams)
                .times(latestPrice.pricePerGram)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4);
              eventKind = 'GoldSold';
              isFinalSale = false;
              newStatus = row.status;
            }
          } else if (body.kind === 'gold_physical') {
            if (row.kind !== 'gold_funds' || row.typeMode !== 'physical') {
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Kind mismatch for physical gold sale',
                400,
              );
            }
            saleAmount = body.saleAmount;
            soldCostBasis = row.costBasisEgp;
            eventKind = 'GoldSold';
            newBalance = '0.0000';
            newCostBasis = '0.0000';
            newWeightGrams = '0.00000000';
          } else if (body.kind === 'equity_funds') {
            if (row.kind !== 'equity_funds') {
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Kind mismatch for equity funds sale',
                400,
              );
            }
            const latestPrice = await tx.one<{ id: string; unitPrice: string }>(
              `SELECT TOP(1) id, CONVERT(varchar(40), unit_price) AS unitPrice FROM dbo.investment_price_history WHERE investment_id=@id ORDER BY effective_at DESC`,
              { id },
            );
            if (!latestPrice) {
              throw new DomainError(ErrorCode.CONFLICT, 'No price history for this fund', 400);
            }
            if (latestPrice.id.toLowerCase() !== body.expectedPriceId.toLowerCase()) {
              throw new DomainError(
                ErrorCode.PRICE_CHANGED,
                'The equity price has changed since you loaded this page',
                409,
              );
            }

            if (body.isFull) {
              saleAmount = new Decimal(row.unitsCount || '0')
                .times(latestPrice.unitPrice)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4);
              soldCostBasis = row.costBasisEgp; // Exact remainder on full sale
              eventKind = 'UnitsSold';
              newBalance = '0.0000';
              newCostBasis = '0.0000';
              newUnitsCount = '0.00000000';
            } else {
              const soldUnits = new Decimal(body.units!);
              const curUnits = new Decimal(row.unitsCount || '0');
              if (soldUnits.gte(curUnits)) {
                throw new DomainError(
                  ErrorCode.VALIDATION_ERROR,
                  'Partial units must be less than total units; use full sale to sell all',
                  400,
                );
              }
              const fraction = soldUnits.dividedBy(curUnits);
              soldCostBasis = new Decimal(row.costBasisEgp)
                .times(fraction)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4);
              saleAmount = soldUnits
                .times(latestPrice.unitPrice)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4);
              newCostBasis = new Decimal(row.costBasisEgp).minus(soldCostBasis).toFixed(4);
              newUnitsCount = curUnits.minus(soldUnits).toFixed(8);
              newBalance = new Decimal(newUnitsCount)
                .times(latestPrice.unitPrice)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                .toFixed(4);
              eventKind = 'UnitsSold';
              isFinalSale = false;
              newStatus = row.status;
            }
          }

          const parts = await returnInvestment(tx, {
            id: row.id,
            soldCostBasis,
            saleAmount,
            isFinalSale,
            operationId: body.operationId,
            now,
          });

          for (const [type, value] of [
            ['income', parts.gain],
            ['expense', parts.loss],
          ] as const) {
            if (new Decimal(value).isZero()) continue;
            const categoryId = await ensureCashCategory(
              tx,
              type === 'income' ? 'income.investment' : 'expense.investment',
              type,
            );
            await postCashEntry(
              tx,
              {
                currency: row.currency,
                type,
                amount: value,
                date: now,
                categoryId,
                sourceKind: 'InvestmentRealization',
                sourceId: row.id,
                operationId: body.operationId,
                effectKey: 'investment_realization',
                profitEligible: false,
                note: row.name,
              },
              { skipWalletUpdate: true },
            );
          }

          const diffRealized = new Decimal(parts.gain).minus(parts.loss).toFixed(4);
          const cumulativeRealized = new Decimal(row.realizedProfit).plus(diffRealized).toFixed(4);

          await tx.exec(
            `UPDATE dbo.investments
             SET status=@status, balance=@balance, cost_basis_egp=@costBasis,
                 credited_profit=@credited, realized_profit=@realized, weight_grams=@weightGrams,
                 units_count=@unitsCount, next_due_at=@next, version=version+1,
                 processing_error=NULL, updated_at=@now
             WHERE id=@id`,
            {
              id,
              status: newStatus,
              balance: newBalance,
              costBasis: newCostBasis,
              credited: row.creditedProfit,
              realized: cumulativeRealized,
              weightGrams: newWeightGrams,
              unitsCount: newUnitsCount,
              next: newNextDue,
              now,
            },
          );

          const updated = await this.row(tx, id);
          await this.event(tx, updated, body.operationId, eventKind, saleAmount, saleAmount, now);
          await this.audit(tx, actor, 'investment.sell', id);
          return toDto(updated);
        },
      );
    });
  }
}
