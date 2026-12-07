import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type { Database, Sql } from '../../db/database.js';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';
import { ensureCashCategory, postCashEntry } from '../finance/financial-postings.js';
import { appendAudit } from '../audit/infrastructure/append-audit.js';
import { BotAdminSyncService } from './bot-admin-sync.service.js';
import { botActivityDetails, readBotActivityDetails } from './bot-activity-details.js';
import {
  calculateBotDailyStatistics,
  type BotDailyEvent,
  type BotDailyStatistics,
} from './bot-daily-statistics.js';

type Actor = { userId: string; ipAddress: string | null };

type State = {
  active: boolean;
  epoch: number;
  cursorId: number;
  activeFrom: Date | null;
  stoppedAt: Date | null;
  lastScanAt: Date | null;
  lastError: string | null;
  openingUsdDeposit?: string;
  openingEgpDeposit?: string;
  openingEgpRate?: string | null;
  openingStockCostUsd?: string;
};

type BotEvent = {
  id: number;
  eventKind: string;
  sourceId: string;
  currency: string;
  amount: string;
  packageId: number | null;
  quantity: number | null;
  completedAt: Date;
};
type ImportWindow = {
  epoch: number;
  cursorId: number;
  endOutboxId: number | null;
  activeFrom: Date;
  stoppedAt: Date | null;
};
type SyncResult = {
  processed: number;
  adminProcessed: number;
  adminError: boolean;
  active: boolean;
};

function safeId(value: number): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 0) {
    throw new DomainError(ErrorCode.CONFLICT, 'Bot outbox identity is outside safe range', 409);
  }
  return id;
}

function validAmount(value: string): string {
  const amount = new Decimal(String(value));
  if (!amount.isFinite() || amount.lte(0) || amount.decimalPlaces() > 4) {
    throw new DomainError(ErrorCode.CONFLICT, 'Invalid bot event amount', 409);
  }
  return amount.toFixed(4);
}

export class BotSyncService {
  private readonly adminSync: BotAdminSyncService;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<SyncResult> | null = null;

  constructor(
    private readonly db: Database,
    private readonly openBot: (() => Promise<Database>) | null,
    private readonly recoverStock: (() => Promise<void>) | null = null,
  ) {
    this.adminSync = new BotAdminSyncService(db);
  }

  public async ensureBotState(): Promise<void> {
    const exists = await this.db.one<{ needsBootstrap: number }>(
      `SELECT CASE WHEN OBJECT_ID(N'dbo.bot_integration_state', N'U') IS NULL
                     OR OBJECT_ID(N'dbo.bot_events', N'U') IS NULL
                     OR OBJECT_ID(N'dbo.bot_inventory_batches', N'U') IS NULL
                     OR COL_LENGTH(N'dbo.bot_integration_state', N'opening_stock_cost_usd') IS NULL
                     OR COL_LENGTH(N'dbo.bot_events', N'bot_user_id') IS NULL
                     OR COL_LENGTH(N'dbo.bot_events', N'sold_cost_usd') IS NULL
                   THEN 1 ELSE 0 END AS needsBootstrap`,
    );
    if (!exists || exists.needsBootstrap === 0) {
      const row = await this.db.one<{ id: number }>(
        `SELECT id FROM dbo.bot_integration_state WHERE id = 1`,
      );
      if (row) return;
    }
    await this.db.exec(`
      IF OBJECT_ID(N'dbo.bot_integration_state', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.bot_integration_state (
          id tinyint NOT NULL CONSTRAINT PK_bot_integration_state PRIMARY KEY,
          active bit NOT NULL CONSTRAINT DF_bot_integration_state_active DEFAULT 0,
          epoch int NOT NULL CONSTRAINT DF_bot_integration_state_epoch DEFAULT 0,
          cursor_id bigint NOT NULL CONSTRAINT DF_bot_integration_state_cursor DEFAULT 0,
          active_from datetime2(7) NULL,
          stopped_at datetime2(7) NULL,
          last_scan_at datetime2(7) NULL,
          last_error nvarchar(2000) NULL,
          CONSTRAINT CK_bot_integration_state_singleton CHECK (id = 1)
        );
      END;
      IF NOT EXISTS (SELECT 1 FROM dbo.bot_integration_state WHERE id = 1)
        INSERT INTO dbo.bot_integration_state (id) VALUES (1);
      IF COL_LENGTH(N'dbo.bot_integration_state', N'opening_stock_cost_usd') IS NULL
        ALTER TABLE dbo.bot_integration_state ADD opening_stock_cost_usd decimal(18,4) NOT NULL CONSTRAINT DF_bot_integration_state_opening_stock_cost DEFAULT 0;

      IF OBJECT_ID(N'dbo.bot_events', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.bot_events (
          id uniqueidentifier NOT NULL CONSTRAINT PK_bot_events PRIMARY KEY,
          epoch int NOT NULL,
          outbox_id bigint NOT NULL,
          event_kind nvarchar(40) NOT NULL,
          external_id nvarchar(128) NOT NULL,
          currency nvarchar(8) NOT NULL,
          amount decimal(18,4) NOT NULL,
          package_id bigint NULL,
          quantity int NULL,
          completed_at datetime2(7) NOT NULL,
          exchange_rate decimal(28,12) NULL,
          imported_at datetime2(7) NOT NULL CONSTRAINT DF_bot_events_imported DEFAULT SYSUTCDATETIME(),
          activity_details_json nvarchar(2000) NULL,
          CONSTRAINT UQ_bot_events_outbox UNIQUE (outbox_id),
          CONSTRAINT UQ_bot_events_source UNIQUE (event_kind, external_id),
          CONSTRAINT CK_bot_events_kind CHECK (event_kind IN (N'DepositCredited', N'GearUpPurchased', N'LinkPurchased')),
          CONSTRAINT CK_bot_events_currency CHECK (currency IN (N'USD', N'EGP')),
          CONSTRAINT CK_bot_events_amount CHECK (amount > 0)
        );
      END;

      IF COL_LENGTH(N'dbo.bot_events', N'exchange_rate') IS NULL
      BEGIN
        ALTER TABLE dbo.bot_events ADD exchange_rate decimal(28,12) NULL;
      END;

      IF COL_LENGTH(N'dbo.bot_events', N'bot_user_id') IS NULL
        ALTER TABLE dbo.bot_events ADD bot_user_id nvarchar(40) NULL;

      IF COL_LENGTH(N'dbo.bot_events', N'sold_cost_usd') IS NULL
        ALTER TABLE dbo.bot_events ADD sold_cost_usd decimal(18,4) NULL;

      EXEC(N'
        UPDATE dbo.bot_events
        SET bot_user_id = JSON_VALUE(activity_details_json, ''$.botUserId'')
        WHERE bot_user_id IS NULL
          AND ISJSON(activity_details_json) = 1
          AND JSON_VALUE(activity_details_json, ''$.botUserId'') <> N''''
          AND JSON_VALUE(activity_details_json, ''$.botUserId'') NOT LIKE N''%[^0-9]%'';
      ');

      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = N'IX_bot_events_daily_customer'
          AND object_id = OBJECT_ID(N'dbo.bot_events')
      )
        EXEC(N'
          CREATE INDEX IX_bot_events_daily_customer
            ON dbo.bot_events(completed_at, bot_user_id, currency, event_kind, outbox_id)
            INCLUDE (amount, exchange_rate, sold_cost_usd);
        ');

      IF OBJECT_ID(N'dbo.bot_inventory_batches', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.bot_inventory_batches (
          id uniqueidentifier NOT NULL CONSTRAINT PK_bot_inventory_batches PRIMARY KEY,
          operation_id nvarchar(128) NOT NULL CONSTRAINT UQ_bot_inventory_batches_operation UNIQUE,
          product_id uniqueidentifier NOT NULL,
          accepted_count int NOT NULL,
          unit_cost_usd decimal(18,4) NOT NULL,
          activated_at datetime2(7) NULL,
          created_at datetime2(7) NOT NULL CONSTRAINT DF_bot_inventory_batches_created DEFAULT SYSUTCDATETIME(),
          CONSTRAINT CK_bot_inventory_batches_count CHECK (accepted_count > 0),
          CONSTRAINT CK_bot_inventory_batches_cost CHECK (unit_cost_usd >= 0)
        );
      END;

      IF OBJECT_ID(N'dbo.bot_pending_events', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.bot_pending_events (
          outbox_id bigint NOT NULL CONSTRAINT PK_bot_pending_events PRIMARY KEY,
          event_kind nvarchar(40) NOT NULL,
          source_id nvarchar(128) NOT NULL,
          currency nvarchar(8) NOT NULL,
          amount decimal(18,4) NOT NULL,
          package_id bigint NULL,
          quantity int NULL,
          completed_at datetime2(7) NOT NULL,
          epoch int NOT NULL,
          error_message nvarchar(2000) NOT NULL,
          created_at datetime2(7) NOT NULL CONSTRAINT DF_bot_pending_events_created DEFAULT SYSUTCDATETIME()
        );
      END;
    `);
  }

  private requireBot(): () => Promise<Database> {
    if (!this.openBot) {
      throw new DomainError(ErrorCode.CONFLICT, 'Bot database is not configured', 409);
    }
    return this.openBot;
  }

  private async withBot<T>(use: (bot: Database) => Promise<T>): Promise<T> {
    const bot = await this.requireBot()();
    try {
      return await use(bot);
    } finally {
      await bot.close();
    }
  }

  private async state(sql: Sql, lock = false): Promise<State> {
    await this.ensureBotState();
    const row = await sql.one<State>(
      `SELECT active, epoch, cursor_id AS cursorId, active_from AS activeFrom,
              stopped_at AS stoppedAt, last_scan_at AS lastScanAt, last_error AS lastError,
              CONVERT(varchar(40), COALESCE(opening_usd_deposit, 0)) AS openingUsdDeposit,
              CONVERT(varchar(40), COALESCE(opening_egp_deposit, 0)) AS openingEgpDeposit,
              CONVERT(varchar(40), opening_egp_rate) AS openingEgpRate,
              CONVERT(varchar(40), COALESCE(opening_stock_cost_usd, 0)) AS openingStockCostUsd
       FROM dbo.bot_integration_state ${lock ? 'WITH (UPDLOCK, HOLDLOCK)' : ''} WHERE id = 1`,
    );
    if (!row)
      throw new DomainError(ErrorCode.CONFLICT, 'Bot integration migration is missing', 409);
    return row;
  }

  async status() {
    await this.ensureBotState();
    await this.adminSync.ensureAdminState();
    const state = await this.state(this.db);
    const adminSync = await this.db.one<{
      cursorId: number;
      bootstrapped: boolean;
      lastScanAt: Date | null;
      lastError: string | null;
    }>(
      `SELECT cursor_id AS cursorId, bootstrapped,
              last_scan_at AS lastScanAt, last_error AS lastError
       FROM dbo.bot_admin_sync_state WHERE id = 1`,
    );
    const lifetime = await this.lifetimeBotFigures({
      openingUsd: state.openingUsdDeposit || '0',
      openingEgp: state.openingEgpDeposit || '0',
      openingStockCostUsd: state.openingStockCostUsd || '0',
    });
    const pendingRow = await this.db
      .one<{ count: number }>(`SELECT COUNT(*) AS count FROM dbo.bot_pending_events`)
      .catch(() => null);

    return {
      ...state,
      adminSync,
      configured: Boolean(this.openBot),
      totals: lifetime.totals,
      pendingEventsCount: pendingRow?.count ?? 0,
      openingStockCostUsd: lifetime.openingStockCostUsd,
      inventoryExpenseUsd: lifetime.inventoryExpenseUsd,
      unspentDepositsUsd: lifetime.unspentDepositsUsd,
      unspentDepositsEgp: lifetime.unspentDepositsEgp,
      gearupCodesProfitUsd: lifetime.gearupCodesProfitUsd,
      totalDepositsUsd: lifetime.totalDepositsUsd,
      totalDepositsEgp: lifetime.totalDepositsEgp,
      linksProfitUsd: lifetime.linksProfitUsd,
      stockValueUsd: lifetime.stockValueUsd,
      netProfitUsd: lifetime.netProfitUsd,
    };
  }

  /**
   * Lifetime bot figures, design v3 (bot statistics plan §5.4/§5.5/§5.8):
   * Remaining is the per-currency native balance (opening + deposits − GearUp
   * sales − links sales) and is never converted; GearUp profit recognises cost
   * at sale from the sold_cost_usd snapshots; the Net figure is the P1 cash
   * view — real deposits in USD terms minus every GearUp code purchase,
   * opening entry-mode stock included. EGP amounts convert at each event's
   * stored snapshot rate; the current rate is only a fallback for legacy
   * purchase rows whose snapshot is missing.
   */
  private async lifetimeBotFigures(opening: {
    openingUsd: string;
    openingEgp: string;
    openingStockCostUsd: string;
  }) {
    const totals = await this.db.query<{
      eventKind: string;
      currency: string;
      total: string;
      count: number;
    }>(
      `SELECT event_kind AS eventKind, currency, CONVERT(varchar(40), SUM(amount)) AS total, COUNT(*) AS count
       FROM dbo.bot_events GROUP BY event_kind, currency`,
    );
    const totalOf = (kind: string, currency: string) =>
      totals.find((row) => row.eventKind === kind && row.currency === currency)?.total ?? '0';
    const inventory = await this.db.one<{ expenseUsd: string }>(
      `SELECT CONVERT(varchar(40), COALESCE(SUM(b.accepted_count * b.unit_cost_usd), 0)) AS expenseUsd
       FROM dbo.bot_inventory_batches b
       WHERE b.created_at >= (
         SELECT COALESCE(cutover_at, '1970-01-01') FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton'
       )`,
    );
    const openingStockCostUsd = new Decimal(opening.openingStockCostUsd || '0');
    const totalExpenseUsd = new Decimal(inventory?.expenseUsd ?? '0').plus(openingStockCostUsd);
    // Money figures must never degrade silently: a failed read is logged and
    // surfaces so the statistics call fails visibly instead of returning a
    // wrong, plausible-looking number.
    const rateRow = await this.db
      .one<{ egpPerUsd: string | null }>(
        `SELECT CONVERT(varchar(40), egp_per_usd) AS egpPerUsd FROM dbo.exchange_settings WHERE singleton_key = 'singleton'`,
      )
      .catch((error: unknown) => {
        console.error(
          'lifetimeBotFigures exchange-rate query failed:',
          error instanceof Error ? error.message : error,
        );
        throw error;
      });
    const egpPerUsd =
      rateRow?.egpPerUsd && Number(rateRow.egpPerUsd) > 0
        ? new Decimal(rateRow.egpPerUsd)
        : new Decimal(50);
    const inUsdTerms = (
      rows: { currency: string; amount: string; exchangeRate: string | null }[],
    ) => {
      let total = new Decimal(0);
      for (const row of rows) {
        if (row.currency === 'USD') {
          total = total.plus(row.amount);
        } else {
          const rate =
            row.exchangeRate && Number(row.exchangeRate) > 0
              ? new Decimal(row.exchangeRate)
              : egpPerUsd;
          total = total.plus(new Decimal(row.amount).div(rate));
        }
      }
      return total;
    };
    const purchaseRows = await this.db
      .query<{ currency: string; amount: string; exchangeRate: string | null }>(
        `SELECT currency, CONVERT(varchar(40), amount) AS amount,
                CONVERT(varchar(40), exchange_rate) AS exchangeRate
         FROM dbo.bot_events
         WHERE event_kind = 'GearUpPurchased'`,
      )
      .catch((error: unknown) => {
        console.error(
          'lifetimeBotFigures GearUp purchases query failed:',
          error instanceof Error ? error.message : error,
        );
        throw error;
      });
    const linksRows = await this.db
      .query<{ currency: string; amount: string; exchangeRate: string | null }>(
        `SELECT currency, CONVERT(varchar(40), amount) AS amount,
                CONVERT(varchar(40), exchange_rate) AS exchangeRate
         FROM dbo.bot_events
         WHERE event_kind = 'LinkPurchased'`,
      )
      .catch((error: unknown) => {
        console.error(
          'lifetimeBotFigures link purchases query failed:',
          error instanceof Error ? error.message : error,
        );
        throw error;
      });
    const soldCostRow = await this.db
      .one<{ soldCostUsd: string }>(
        `SELECT CONVERT(varchar(40), COALESCE(SUM(sold_cost_usd), 0)) AS soldCostUsd
         FROM dbo.bot_events WHERE event_kind = 'GearUpPurchased'`,
      )
      .catch((error: unknown) => {
        console.error(
          'lifetimeBotFigures sold-cost query failed:',
          error instanceof Error ? error.message : error,
        );
        throw error;
      });
    const gearupSoldCostUsd = new Decimal(soldCostRow?.soldCostUsd ?? '0');
    // EGP deposits convert at the rate snapshotted at ingestion (v3.4); legacy
    // rows without a snapshot reconstruct the same deposit-day rate from
    // exchange_rate_history at read time (plan §19) — never the current rate.
    // The fallback rate is resolved per row with OUTER APPLY BEFORE the SUM:
    // a scalar subquery inside an aggregate is invalid on SQL Server
    // (error 130), which previously made this query fail on every call; the
    // old silent catch then fell back to USD-only deposits and the all-time
    // Net card ignored every EGP deposit. A failure here now logs and
    // surfaces instead of returning a wrong number.
    const depositUsdRow = await this.db
      .one<{ totalUsd: string }>(
        `SELECT CONVERT(varchar(40), COALESCE(SUM(CASE
                  WHEN be.currency = 'USD' THEN be.amount
                  ELSE be.amount / COALESCE(be.exchange_rate, r.egp_per_usd)
                END), 0)) AS totalUsd
         FROM dbo.bot_events be
         OUTER APPLY (
           SELECT TOP 1 h.egp_per_usd AS egp_per_usd
           FROM dbo.exchange_rate_history h
           WHERE h.effective_from <= be.completed_at
           ORDER BY h.effective_from DESC, h.id DESC
         ) r
         WHERE be.event_kind = 'DepositCredited'`,
      )
      .catch((error: unknown) => {
        console.error(
          'lifetimeBotFigures deposits total query failed:',
          error instanceof Error ? error.message : error,
        );
        throw error;
      });
    const totalDepositsUsd = new Decimal(depositUsdRow?.totalUsd ?? '0');
    const stockValueUsd = await this.readStockValueUsd();
    return {
      totals,
      openingStockCostUsd: openingStockCostUsd.toFixed(4),
      inventoryExpenseUsd: totalExpenseUsd.toFixed(4),
      unspentDepositsUsd: new Decimal(opening.openingUsd || '0')
        .plus(totalOf('DepositCredited', 'USD'))
        .minus(totalOf('GearUpPurchased', 'USD'))
        .minus(totalOf('LinkPurchased', 'USD'))
        .toFixed(4),
      unspentDepositsEgp: new Decimal(opening.openingEgp || '0')
        .plus(totalOf('DepositCredited', 'EGP'))
        .minus(totalOf('GearUpPurchased', 'EGP'))
        .minus(totalOf('LinkPurchased', 'EGP'))
        .toFixed(4),
      gearupCodesProfitUsd: inUsdTerms(purchaseRows).minus(gearupSoldCostUsd).toFixed(4),
      totalDepositsUsd: totalDepositsUsd.toFixed(4),
      totalDepositsEgp: new Decimal(totalOf('DepositCredited', 'EGP')).toFixed(4),
      linksProfitUsd: inUsdTerms(linksRows).toFixed(4),
      stockValueUsd,
      netProfitUsd: totalDepositsUsd.minus(totalExpenseUsd).toFixed(4),
    };
  }

  /**
   * Stock Value (unsold) card (plan §21): Σ acquisition_cost_usd of the bot's
   * available PINs. Display-only; degrades to zero when the bot database is
   * unreachable, like the optional activity enrichment.
   */
  private async readStockValueUsd(): Promise<string> {
    if (!this.openBot) return '0.0000';
    try {
      return await this.withBot(async (bot) => {
        const rows = await bot.query<{ stockValueUsd: string | null }>(
          `SELECT CONVERT(varchar(40), COALESCE(SUM(acquisition_cost_usd), 0)) AS stockValueUsd
           FROM dbo.gearup_pins WHERE status = 'available'`,
        );
        return new Decimal(rows[0]?.stockValueUsd ?? '0').toFixed(4);
      });
    } catch {
      return '0.0000';
    }
  }

  private async watermark(bot: Database): Promise<{ now: Date; mark: number }> {
    const contract = await bot.one<{ ready: number }>(
      `SELECT CASE WHEN OBJECT_ID(N'dbo.integration_events', N'U') IS NULL
                     OR OBJECT_ID(N'dbo.integration_contract', N'U') IS NULL
                   THEN 0 ELSE 1 END AS ready`,
    );
    if (!contract?.ready) {
      throw new DomainError(ErrorCode.CONFLICT, 'Bot integration contract is not installed', 409);
    }
    const activation = await bot.one<{ ready: boolean }>(
      `SELECT ready FROM dbo.integration_contract
       WHERE component = N'MoneyTrackerGearUp' AND version = 1`,
    );
    if (!activation?.ready) {
      throw new DomainError(ErrorCode.CONFLICT, 'Bot integration is not ready for activation', 409);
    }
    const row = await bot.one<{ now: Date; mark: number }>(
      `SELECT SYSUTCDATETIME() AS now, ISNULL(MAX(id), 0) AS mark FROM dbo.integration_events`,
    );
    if (!row) throw new DomainError(ErrorCode.CONFLICT, 'Bot outbox is unavailable', 409);
    return { now: row.now, mark: safeId(row.mark) };
  }

  async start(actor: Actor) {
    return this.withBot((bot) =>
      this.db.transaction(async (tx) => {
        const state = await this.state(tx, true);
        if (state.active)
          throw new DomainError(ErrorCode.CONFLICT, 'Bot integration is already on', 409);
        const bookkeeping = await tx.one<{ initializedAt: Date | null }>(
          `SELECT initialized_at AS initializedAt FROM dbo.bookkeeping_state WHERE singleton_key = 'singleton'`,
        );
        if (!bookkeeping?.initializedAt) {
          throw new DomainError(
            ErrorCode.CONFLICT,
            'Initialize MoneyTracker wallets before starting bot sync',
            409,
          );
        }
        const { now, mark } = await this.watermark(bot);
        await tx.exec(
          `INSERT INTO dbo.bot_import_windows
             (epoch, start_outbox_id, cursor_id, active_from)
           VALUES (@epoch, @mark, @mark, @now)`,
          { epoch: state.epoch + 1, mark: String(mark), now },
        );
        await tx.exec(
          `UPDATE dbo.bot_integration_state SET active = 1, epoch = epoch + 1,
             cursor_id = @mark, active_from = @now, stopped_at = NULL,
             last_scan_at = NULL, last_error = NULL WHERE id = 1`,
          { mark: String(mark), now },
        );
        await appendAudit(tx, {
          action: 'bot.integration.start',
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { epoch: state.epoch + 1, cursorId: mark },
        });
        return { active: true, epoch: state.epoch + 1, activeFrom: now, cursorId: mark };
      }),
    );
  }

  async stop(actor: Actor) {
    return this.withBot((bot) =>
      this.db.transaction(async (tx) => {
        const state = await this.state(tx, true);
        if (!state.active) return { active: false, epoch: state.epoch };
        const { now, mark } = await this.watermark(bot);
        await tx.exec(
          `UPDATE dbo.bot_import_windows SET end_outbox_id = @mark, stopped_at = @now
         WHERE epoch = @epoch AND end_outbox_id IS NULL`,
          { epoch: state.epoch, mark: String(mark), now },
        );
        await tx.exec(
          `UPDATE dbo.bot_integration_state SET active = 0, stopped_at = @now WHERE id = 1`,
          { now },
        );
        await appendAudit(tx, {
          action: 'bot.integration.stop',
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          metadata: { epoch: state.epoch, endOutboxId: mark },
        });
        return { active: false, epoch: state.epoch };
      }),
    );
  }

  sync(scheduled = false): Promise<SyncResult> {
    if (this.inFlight) return this.inFlight;
    const scanStartedAt = new Date();
    this.inFlight = (async () => {
      if (scheduled) {
        const state = await this.state(this.db);
        if (
          !state.lastError &&
          state.lastScanAt &&
          Date.now() - state.lastScanAt.getTime() < 5 * 60 * 1000
        )
          return { processed: 0, adminProcessed: 0, adminError: false, active: state.active };
      }
      return this.scan(scanStartedAt);
    })().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async drain(bot: Database): Promise<number> {
    await this.ensureBotState();
    let processed = 0;

    // 1. Retry any pending events that previously failed with BOT_RATE_MISSING
    const pendingEvents = await this.db.query<{
      outboxId: number | string;
      eventKind: string;
      sourceId: string;
      currency: string;
      amount: string;
      packageId: number | null;
      quantity: number | null;
      completedAt: Date;
      epoch: number;
    }>(
      `SELECT outbox_id AS outboxId, event_kind AS eventKind, source_id AS sourceId,
              currency, CONVERT(varchar(40), amount) AS amount,
              package_id AS packageId, quantity, completed_at AS completedAt, epoch
       FROM dbo.bot_pending_events
       ORDER BY outbox_id ASC`,
    );

    for (const pending of pendingEvents) {
      try {
        await this.db.transaction(async (tx) => {
          const event: BotEvent = {
            id: safeId(Number(pending.outboxId)),
            eventKind: pending.eventKind,
            sourceId: pending.sourceId,
            currency: pending.currency,
            amount: pending.amount,
            packageId: pending.packageId,
            quantity: pending.quantity,
            completedAt: new Date(pending.completedAt),
          };
          await this.postEvent(tx, bot, event, pending.epoch);
          await tx.exec(`DELETE FROM dbo.bot_pending_events WHERE outbox_id = @outboxId`, {
            outboxId: String(pending.outboxId),
          });
        });
        processed += 1;
      } catch (err) {
        if (err instanceof DomainError && err.errorCode === ErrorCode.BOT_RATE_MISSING) {
          // Still waiting for exchange rate, leave in pending queue
        } else {
          throw err;
        }
      }
    }

    const pending = await this.db.one<{
      epoch: number;
    }>(`SELECT TOP (1) epoch FROM dbo.bot_import_windows
      WHERE end_outbox_id IS NULL OR cursor_id<end_outbox_id ORDER BY epoch`);
    if (!pending) return processed;
    // Bound this scan even if the customer keeps producing new events.
    const { mark } = await this.watermark(bot);
    while (true) {
      const batch = await this.db.transaction(async (tx) => {
        // Start, Stop and every instance's scan take this same lock before a window lock.
        await this.state(tx, true);
        const window = await tx.one<ImportWindow>(
          `SELECT TOP (1) epoch, cursor_id AS cursorId, end_outbox_id AS endOutboxId,
                  active_from AS activeFrom, stopped_at AS stoppedAt
           FROM dbo.bot_import_windows WITH (UPDLOCK, HOLDLOCK)
           WHERE cursor_id < CASE WHEN end_outbox_id IS NULL OR end_outbox_id > @mark
                                  THEN @mark ELSE end_outbox_id END
           ORDER BY epoch`,
          { mark: String(mark) },
        );
        if (!window) return null;
        const end = window.endOutboxId === null ? mark : Math.min(mark, safeId(window.endOutboxId));
        const events = await bot.query<BotEvent>(
          `SELECT TOP (50) id, event_kind AS eventKind, source_id AS sourceId,
                  currency, CONVERT(varchar(40), amount) AS amount,
                  package_id AS packageId, quantity, completed_at AS completedAt
           FROM dbo.integration_events WHERE id > @cursor AND id <= @mark ORDER BY id ASC`,
          { cursor: String(safeId(window.cursorId)), mark: String(end) },
        );
        let count = 0;
        for (const event of events) {
          if (
            event.completedAt >= window.activeFrom &&
            (!window.stoppedAt || event.completedAt <= window.stoppedAt)
          ) {
            try {
              await this.postEvent(tx, bot, event, window.epoch);
              count += 1;
            } catch (err) {
              if (err instanceof DomainError && err.errorCode === ErrorCode.BOT_RATE_MISSING) {
                await tx.exec(
                  `IF NOT EXISTS (SELECT 1 FROM dbo.bot_pending_events WHERE outbox_id = @outboxId)
                   BEGIN
                     INSERT INTO dbo.bot_pending_events
                       (outbox_id, event_kind, source_id, currency, amount, package_id, quantity, completed_at, epoch, error_message)
                     VALUES
                       (@outboxId, @eventKind, @sourceId, @currency, @amount, @packageId, @quantity, @completedAt, @epoch, @errorMessage);
                   END`,
                  {
                    outboxId: String(event.id),
                    eventKind: event.eventKind,
                    sourceId: String(event.sourceId),
                    currency: event.currency,
                    amount: event.amount,
                    packageId: event.packageId ?? null,
                    quantity: event.quantity ?? null,
                    completedAt: event.completedAt,
                    epoch: window.epoch,
                    errorMessage: err.message,
                  },
                );
              } else {
                throw err;
              }
            }
          }
        }
        const cursor = events.length === 50 ? safeId(events[events.length - 1]!.id) : end;
        await tx.exec(
          `UPDATE dbo.bot_import_windows SET cursor_id = @cursor WHERE epoch = @epoch`,
          { cursor: String(cursor), epoch: window.epoch },
        );
        await tx.exec(
          `UPDATE dbo.bot_integration_state SET cursor_id = @cursor WHERE id = 1 AND epoch = @epoch`,
          { cursor: String(cursor), epoch: window.epoch },
        );
        return count;
      });
      if (batch === null) return processed;
      processed += batch;
    }
  }

  private async scan(scanStartedAt: Date): Promise<SyncResult> {
    try {
      // Recovery is local and must still run when the bot connection/admin scan fails.
      let recoveryError: unknown = null;
      try {
        await this.recoverStock?.();
      } catch (error) {
        recoveryError = error;
      }
      return await this.withBot(async (bot) => {
        let adminProcessed = 0;
        let adminError: unknown = null;
        try {
          adminProcessed = await this.adminSync.sync(bot);
        } catch (error) {
          adminError = error;
        }
        const processed = await this.drain(bot);
        if (recoveryError) throw recoveryError;
        const pendingStatus = await this.db.one<{ count: number; errorMsg: string | null }>(
          `SELECT COUNT(*) AS count, MAX(error_message) AS errorMsg FROM dbo.bot_pending_events`,
        );
        if (pendingStatus && pendingStatus.count > 0) {
          const pendingError =
            pendingStatus.errorMsg ||
            `Pending bot events: ${pendingStatus.count} event(s) missing exchange rate`;
          await this.db.exec(
            `UPDATE dbo.bot_integration_state SET last_scan_at = @scanStartedAt, last_error = @pendingError WHERE id = 1`,
            { scanStartedAt, pendingError },
          );
        } else {
          await this.db.exec(
            `UPDATE dbo.bot_integration_state SET last_scan_at = @scanStartedAt, last_error = NULL WHERE id = 1`,
            { scanStartedAt },
          );
        }
        const current = await this.state(this.db);
        if (adminError && !current.active && !processed) throw adminError;
        return {
          processed,
          adminProcessed,
          adminError: Boolean(adminError),
          active: current.active,
        };
      });
    } catch (error) {
      try {
        await this.db.exec(
          `UPDATE dbo.bot_integration_state SET last_error = @message WHERE id = 1`,
          {
            message: error instanceof Error ? error.message.slice(0, 2000) : 'Bot sync failed',
          },
        );
      } catch {
        // Preserve the original posting error if the local database is unavailable.
      }

      throw error;
    }
  }

  async reconcile() {
    return this.sync();
  }

  onModuleInit(): void {
    if (this.timer || !this.openBot) return;
    const tick = () => {
      void this.sync(true).catch(() => undefined);
    }; // scan persists errors for status.
    this.timer = setInterval(tick, 5 * 60 * 1000);
    this.timer.unref?.();
    tick();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async postEvent(tx: Sql, bot: Database, event: BotEvent, epoch: number): Promise<void> {
    const kind = event.eventKind;
    const sourceId = String(event.sourceId);
    const currency = event.currency.toUpperCase() === 'USDT' ? 'USD' : event.currency.toUpperCase();
    const amount = validAmount(event.amount);
    if (
      !['USD', 'EGP'].includes(currency) ||
      !['DepositCredited', 'GearUpPurchased', 'LinkPurchased'].includes(kind)
    ) {
      throw new DomainError(ErrorCode.CONFLICT, 'Unsupported bot event', 409);
    }
    if (!/^\d+$/.test(sourceId)) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Bot event source must be a numeric receipt ID',
        409,
      );
    }
    const existing = await tx.one<{ id: string }>(
      `SELECT id FROM dbo.bot_events
       WHERE event_kind = @kind AND external_id = @sourceId`,
      { kind, sourceId },
    );
    if (existing) return;
    let botUserId: string | null;
    let soldCostUsd: string | null = null;
    if (kind === 'DepositCredited') {
      const source = await bot.one<{ status: string; botUserId: string | null }>(
        `SELECT status, CONVERT(varchar(40), user_id) AS botUserId
         FROM dbo.deposits WHERE id = TRY_CONVERT(bigint, @sourceId)`,
        { sourceId },
      );
      if (!source || !['confirmed', 'paid'].includes(source.status.toLowerCase())) {
        throw new DomainError(ErrorCode.CONFLICT, 'Bot deposit is not credited', 409);
      }
      botUserId = source.botUserId ?? null;
    } else if (kind === 'LinkPurchased') {
      const source = await bot.one<{ status: string; botUserId: string | null }>(
        `SELECT status, CONVERT(varchar(40), user_id) AS botUserId
         FROM dbo.purchase_records WHERE id = TRY_CONVERT(bigint, @sourceId)`,
        { sourceId },
      );
      if (
        !source ||
        source.status.toLowerCase() !== 'completed' ||
        !event.packageId ||
        event.quantity === null ||
        event.quantity === undefined ||
        event.quantity < 0
      ) {
        throw new DomainError(ErrorCode.CONFLICT, 'Bot links purchase is incomplete', 409);
      }
      botUserId = source.botUserId ?? null;
      // sold_cost_usd stays NULL: no per-sale cost record exists for links (plan §5.3).
    } else {
      const source = await bot.one<{ status: string; botUserId: string | null }>(
        `SELECT status, CONVERT(varchar(40), user_id) AS botUserId
         FROM dbo.gearup_purchases WHERE id = TRY_CONVERT(bigint, @sourceId)`,
        { sourceId },
      );
      if (
        !source ||
        source.status.toLowerCase() !== 'completed' ||
        !event.packageId ||
        !event.quantity ||
        event.quantity < 1
      ) {
        throw new DomainError(ErrorCode.CONFLICT, 'Bot GearUp purchase is incomplete', 409);
      }
      botUserId = source.botUserId ?? null;
      const sold = await bot.one<{
        soldCostUsd: string | null;
        pinCount: number;
        missingCostCount: number;
      }>(
        `SELECT CONVERT(varchar(40), SUM(acquisition_cost_usd)) AS soldCostUsd,
                COUNT(*) AS pinCount,
                SUM(CASE WHEN acquisition_cost_usd IS NULL THEN 1 ELSE 0 END) AS missingCostCount
         FROM dbo.gearup_pins
         WHERE purchase_id = TRY_CONVERT(bigint, @sourceId)`,
        { sourceId },
      );
      if (sold?.soldCostUsd && sold.pinCount === event.quantity && sold.missingCostCount === 0) {
        soldCostUsd = new Decimal(sold.soldCostUsd).toFixed(4);
      }
    }
    const details = await readBotActivityDetails(bot, kind, sourceId);
    if (!botUserId) botUserId = details.botUserId;
    if (!botUserId || !/^\d{1,40}$/.test(botUserId)) botUserId = null;
    // Every EGP event snapshots the rate effective at its own completed_at —
    // purchases always did; deposits gain the same snapshot in v3.4 (plan §5.3/§19)
    // so their USD value is fixed at the deposit-day rate and never revalued.
    let exchangeRate: string | null = null;
    if (currency === 'EGP') {
      const rateRow = await tx
        .one<{ egpPerUsd: string | null }>(
          `SELECT TOP 1 CONVERT(varchar(40), egp_per_usd) AS egpPerUsd
           FROM dbo.exchange_rate_history
           WHERE effective_from <= @completedAt
           ORDER BY effective_from DESC, id DESC`,
          { completedAt: event.completedAt },
        )
        .catch(() => null);
      if (rateRow?.egpPerUsd) {
        exchangeRate = new Decimal(rateRow.egpPerUsd).toFixed(12);
      } else {
        throw new DomainError(
          ErrorCode.BOT_RATE_MISSING,
          `No exchange rate found in history for bot event at ${event.completedAt.toISOString()}`,
          409,
        );
      }
    }
    const id = randomUUID();
    await tx.exec(
      `INSERT INTO dbo.bot_events (id, epoch, outbox_id, event_kind, external_id,
         currency, amount, package_id, quantity, completed_at, activity_details_json, exchange_rate,
         bot_user_id, sold_cost_usd)
       VALUES (@id, @epoch, @outboxId, @kind, @sourceId,
         @currency, @amount, @packageId, @quantity, @completedAt, @detailsJson, @exchangeRate,
         @botUserId, @soldCostUsd)`,
      {
        id,
        epoch,
        outboxId: String(safeId(event.id)),
        kind,
        sourceId,
        currency,
        amount,
        packageId: event.packageId,
        quantity: event.quantity,
        completedAt: event.completedAt,
        detailsJson: JSON.stringify(details),
        exchangeRate,
        botUserId,
        soldCostUsd,
      },
    );
    // Purchases spend a balance already funded by deposits; retain activity only.
    if (kind !== 'DepositCredited') return;
    const operationId = `bot-${event.id}`;
    const categoryId = await ensureCashCategory(tx, 'income.bot.deposit', 'income');
    await postCashEntry(tx, {
      currency: currency as 'USD' | 'EGP',
      type: 'income',
      amount,
      date: event.completedAt,
      categoryId,
      sourceKind: 'BotDeposit',
      sourceId: id,
      operationId,
      effectKey: 'deposit',
      profitEligible: currency === 'USD',
    });
    if (kind === 'DepositCredited' && currency === 'EGP') {
      await tx.exec(
        `INSERT INTO dbo.wallet_entries (id, operation_id, effect_key, asset,
           units, kind, income_eligible, created_at)
         VALUES (@id, @operationId, 'egp_receipt', 'EGP', @amount, 'BotDeposit', 1, @date)`,
        { id: randomUUID(), operationId, amount, date: event.completedAt },
      );
    }
  }

  async activity(
    page: number,
    kind: 'all' | 'DepositCredited' | 'GearUpPurchased' | 'LinkPurchased' | 'PinImportAccepted',
    from?: Date,
    to?: Date,
  ) {
    const conditions = [
      ...(kind === 'all' ? [] : ['event_kind = @kind']),
      ...(from ? ['completed_at >= @from'] : []),
      ...(to ? ['completed_at < @to'] : []),
    ];
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const activitySource = `WITH activity AS (
      SELECT id, event_kind, external_id AS source_id, currency, amount,
             package_id, quantity, completed_at, outbox_id, imported_at, activity_details_json,
             bot_user_id, sold_cost_usd, exchange_rate
      FROM dbo.bot_events
      UNION ALL
      SELECT admin.id, admin.event_kind, admin.operation_id, N'USD',
             CAST(batch.accepted_count * batch.unit_cost_usd AS decimal(18,4)),
             admin.package_id, batch.accepted_count, admin.created_at,
             admin.outbox_id, admin.imported_at, CAST(NULL AS nvarchar(2000)),
             CAST(NULL AS nvarchar(40)), CAST(NULL AS decimal(18,4)),
             CAST(NULL AS decimal(28,12))
      FROM dbo.bot_admin_events AS admin
      INNER JOIN dbo.bot_inventory_batches AS batch
        ON batch.operation_id = admin.operation_id
      WHERE admin.event_kind = N'PinImportAccepted'
    )`;
    const params = { kind, from: from ?? null, to: to ?? null };
    const count = await this.db.one<{ count: number }>(
      `${activitySource} SELECT COUNT(*) AS count FROM activity ${where}`,
      params,
    );
    const rows = await this.db.query<
      Omit<BotEvent, 'id'> & {
        id: string;
        outboxId: string | null;
        importedAt: Date | null;
        detailsJson: string | null;
        packageName: string | null;
      }
    >(
      `${activitySource} SELECT activity.id, event_kind AS eventKind, source_id AS sourceId, currency,
              CONVERT(varchar(40), amount) AS amount, package_id AS packageId,
              quantity, completed_at AS completedAt, CONVERT(varchar(40), outbox_id) AS outboxId,
              imported_at AS importedAt, activity_details_json AS detailsJson,
              product.name_en AS packageName
       FROM activity
       LEFT JOIN dbo.bot_product_links link ON link.bot_package_id = activity.package_id
         AND activity.event_kind = N'GearUpPurchased'
       LEFT JOIN dbo.products product ON product.id = link.product_id ${where}
       ORDER BY completed_at DESC, activity.id DESC
       OFFSET @offset ROWS FETCH NEXT 20 ROWS ONLY`,
      { ...params, offset: (page - 1) * 20 },
    );
    const stats = await this.db.query<{
      eventKind: string;
      currency: string;
      total: string;
      count: number;
    }>(
      `${activitySource} SELECT event_kind AS eventKind, currency,
              CONVERT(varchar(40), SUM(amount)) AS total, COUNT(*) AS count
       FROM activity ${where}
       GROUP BY event_kind, currency`,
      params,
    );
    const items = rows.map((row) => {
      const saved = botActivityDetails(row.detailsJson);
      return {
        id: row.id,
        eventKind: row.eventKind,
        sourceId: row.sourceId,
        currency: row.currency,
        amount: row.amount,
        packageId: row.packageId,
        quantity: row.quantity,
        completedAt: row.completedAt,
        outboxId: row.outboxId ?? null,
        importedAt: row.importedAt ?? null,
        details: {
          ...saved,
          packageName:
            saved.packageName ?? botActivityDetails({ packageName: row.packageName }).packageName,
        },
        detailsSource: Object.values(saved).some((value) => value !== null)
          ? 'saved'
          : 'unavailable',
      };
    });
    // Old events can be enriched while the optional source is available. No live connection
    // is needed for saved details, local package mirrors, totals, or ledger history.
    const needsDetails = (item: (typeof items)[number]) =>
      item.eventKind !== 'PinImportAccepted' &&
      (!item.details.telegramId || !item.details.username);
    if (this.openBot && items.some(needsDetails)) {
      try {
        await this.withBot(async (bot) => {
          for (const item of items) {
            if (!needsDetails(item)) continue;
            const live = await readBotActivityDetails(bot, item.eventKind, item.sourceId);
            if (Object.values(live).some((value) => value !== null)) {
              const saved = botActivityDetails(rows.find((row) => row.id === item.id)?.detailsJson);
              item.details = botActivityDetails({
                ...live,
                ...Object.fromEntries(Object.entries(saved).filter(([, value]) => value !== null)),
              });
              item.details.packageName ??= botActivityDetails({
                packageName: rows.find((row) => row.id === item.id)?.packageName,
              }).packageName;
              item.detailsSource = 'live';
            }
          }
        });
      } catch {
        /* Optional source availability does not affect local activity. */
      }
    }
    const openingRow = await this.db
      .one<{ openingUsd: string; openingEgp: string; openingStockCostUsd: string }>(
        `SELECT CONVERT(varchar(40), COALESCE(opening_usd_deposit, 0)) AS openingUsd,
                CONVERT(varchar(40), COALESCE(opening_egp_deposit, 0)) AS openingEgp,
                CONVERT(varchar(40), COALESCE(opening_stock_cost_usd, 0)) AS openingStockCostUsd
         FROM dbo.bot_integration_state WHERE id = 1`,
      )
      .catch(() => null);
    let daily: BotDailyStatistics | null = null;
    if (from || to) {
      const dailyConditions = [
        ...(from ? ['completed_at >= @from'] : []),
        ...(to ? ['completed_at < @to'] : []),
      ];
      const dailyWhere = dailyConditions.length ? `WHERE ${dailyConditions.join(' AND ')}` : '';
      const dailyEvents = await this.db.query<BotDailyEvent>(
        `SELECT event_kind AS eventKind, bot_user_id AS botUserId, currency,
                CONVERT(varchar(40), amount) AS amount,
                CONVERT(varchar(40), exchange_rate) AS exchangeRate,
                CONVERT(varchar(40), sold_cost_usd) AS soldCostUsd,
                completed_at AS completedAt, CONVERT(varchar(40), outbox_id) AS outboxId
         FROM dbo.bot_events ${dailyWhere}
         ORDER BY completed_at, outbox_id`,
        { from: from ?? null, to: to ?? null },
      );
      const dailyExpense = await this.db.one<{ expenseUsd: string; count: number }>(
        `SELECT CONVERT(varchar(40), COALESCE(SUM(batch.accepted_count * batch.unit_cost_usd), 0)) AS expenseUsd,
                COUNT(*) AS count
         FROM dbo.bot_admin_events AS admin
         INNER JOIN dbo.bot_inventory_batches AS batch ON batch.operation_id = admin.operation_id
         WHERE admin.event_kind = N'PinImportAccepted'
           ${from ? 'AND admin.created_at >= @from' : ''}
           ${to ? 'AND admin.created_at < @to' : ''}`,
        { from: from ?? null, to: to ?? null },
      );
      // Remaining per currency at the window start (opening snapshot plus every
      // event before `from`) — the FIFO attribution behind the day cards'
      // "withdrawn from old deposits" sub-line (plan §5.5).
      let remainingStartUsd = new Decimal(openingRow?.openingUsd || '0');
      let remainingStartEgp = new Decimal(openingRow?.openingEgp || '0');
      if (from) {
        const prior = await this.db.query<{
          eventKind: string;
          currency: string;
          total: string;
        }>(
          `SELECT event_kind AS eventKind, currency,
                  CONVERT(varchar(40), SUM(amount)) AS total
           FROM dbo.bot_events WHERE completed_at < @from
           GROUP BY event_kind, currency`,
          { from },
        );
        for (const row of prior) {
          const value = new Decimal(row.total);
          const signed = row.eventKind === 'DepositCredited' ? value : value.negated();
          if (row.currency === 'USD') remainingStartUsd = remainingStartUsd.plus(signed);
          else remainingStartEgp = remainingStartEgp.plus(signed);
        }
      }
      daily = calculateBotDailyStatistics(
        dailyEvents,
        dailyExpense?.expenseUsd ?? '0',
        dailyExpense?.count ?? 0,
        remainingStartUsd.toFixed(4),
        remainingStartEgp.toFixed(4),
      );
    }

    // Lifetime figures always use snapshot rates (plan §19) — the previous
    // current-rate fallback for EGP purchases is gone. The unfiltered view
    // retains the lifetime rule; date-bounded views use the per-customer
    // daily metric calculated independently of feed filters.
    const lifetime = await this.lifetimeBotFigures({
      openingUsd: openingRow?.openingUsd || '0',
      openingEgp: openingRow?.openingEgp || '0',
      openingStockCostUsd: openingRow?.openingStockCostUsd || '0',
    });
    const profitUsd = daily?.gearupProfitUsd ?? lifetime.gearupCodesProfitUsd;

    return {
      items,
      total: count?.count ?? 0,
      page,
      pageSize: 20,
      stats,
      netProfitUsd: lifetime.netProfitUsd,
      totalDepositsUsd: lifetime.totalDepositsUsd,
      totalDepositsEgp: lifetime.totalDepositsEgp,
      linksProfitUsd: lifetime.linksProfitUsd,
      stockValueUsd: lifetime.stockValueUsd,
      unspentDepositsUsd: daily?.unspentDepositsUsd ?? lifetime.unspentDepositsUsd,
      unspentDepositsEgp: daily?.unspentDepositsEgp ?? lifetime.unspentDepositsEgp,
      gearupCodesProfitUsd: profitUsd,
      daily,
    };
  }
}
