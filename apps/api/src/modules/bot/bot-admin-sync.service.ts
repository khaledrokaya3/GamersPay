import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type { Database, Sql } from '../../db/database.js';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';
import { ensureCashCategory, postCashEntry } from '../finance/financial-postings.js';

type AdminState = { cursorId: number; bootstrapped: boolean };
type AdminEvent = {
  id: number;
  operationId: string;
  eventKind: string;
  sourceId: string;
  packageId: number;
  acceptedPinIdsJson: string | null;
  acceptedQuantity: number | null;
  acquisitionCostUsd: string | null;
  acceptedTotalUsd: string | null;
  createdAt: Date;
};
type BotPackage = {
  id: number;
  name: string;
  priceUsd: string;
  priceEgp: string;
  active: number;
  packageVersion: number;
};
type PendingBatch = { operationId: string; acceptedCount: number; activatedAt: Date | null };

function safeId(value: number): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 0)
    throw new DomainError(ErrorCode.CONFLICT, 'Bot admin event ID is outside safe range', 409);
  return id;
}

function positiveMoney(value: string | number | null, label: string): Decimal {
  const amount = new Decimal(String(value));
  if (!amount.isFinite() || amount.lte(0) || amount.decimalPlaces() > 4)
    throw new DomainError(ErrorCode.CONFLICT, `Invalid bot ${label}`, 409);
  return amount;
}

export class BotAdminSyncService {
  constructor(private readonly db: Database) {}

  public async ensureAdminState(): Promise<void> {
    const exists = await this.db.one<{ needsBootstrap: number }>(
      `SELECT CASE WHEN OBJECT_ID(N'dbo.bot_admin_sync_state', N'U') IS NULL THEN 1 ELSE 0 END AS needsBootstrap`,
    );
    if (!exists || exists.needsBootstrap === 0) {
      const row = await this.db.one<{ id: number }>(
        `SELECT id FROM dbo.bot_admin_sync_state WHERE id = 1`,
      );
      if (row) return;
    }
    await this.db.exec(`
      IF OBJECT_ID(N'dbo.bot_admin_sync_state', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.bot_admin_sync_state (
          id tinyint NOT NULL CONSTRAINT PK_bot_admin_sync_state PRIMARY KEY,
          cursor_id bigint NOT NULL CONSTRAINT DF_bot_admin_sync_cursor DEFAULT 0,
          bootstrapped bit NOT NULL CONSTRAINT DF_bot_admin_sync_bootstrapped DEFAULT 0,
          last_scan_at datetime2(7) NULL,
          last_error nvarchar(2000) NULL,
          CONSTRAINT CK_bot_admin_sync_singleton CHECK (id = 1)
        );
      END;
      IF NOT EXISTS (SELECT 1 FROM dbo.bot_admin_sync_state WHERE id = 1)
        INSERT INTO dbo.bot_admin_sync_state (id) VALUES (1);
    `);
  }

  private async state(sql: Sql, lock = false): Promise<AdminState> {
    await this.ensureAdminState();
    const row = await sql.one<AdminState>(
      `SELECT cursor_id AS cursorId, bootstrapped FROM dbo.bot_admin_sync_state
       ${lock ? 'WITH (UPDLOCK, HOLDLOCK)' : ''} WHERE id = 1`,
    );
    if (!row) throw new DomainError(ErrorCode.CONFLICT, 'Bot admin sync migration is missing', 409);
    return row;
  }

  private async botPackage(bot: Database, packageId: number): Promise<BotPackage> {
    const pkg = await bot.one<BotPackage>(
      `SELECT id, name,
              CONVERT(varchar(40), CAST(price_usd AS decimal(18,4))) AS priceUsd,
              CONVERT(varchar(40), CAST(price_egp AS decimal(18,4))) AS priceEgp,
              active,package_version AS packageVersion FROM dbo.gearup_packages WHERE id = @packageId`,
      { packageId: safeId(packageId) },
    );
    if (!pkg) throw new DomainError(ErrorCode.CONFLICT, 'Bot package is missing', 409);
    positiveMoney(pkg.priceUsd, 'USD package price');
    positiveMoney(pkg.priceEgp, 'EGP package price');
    return pkg;
  }

  private async mirrorPackage(tx: Sql, pkg: BotPackage, archived = false): Promise<string> {
    const link = await tx.one<{ productId: string; botPackageVersion: number }>(
      `SELECT product_id AS productId,bot_package_version AS botPackageVersion FROM dbo.bot_product_links WITH (UPDLOCK, HOLDLOCK)
       WHERE bot_package_id = @packageId`,
      { packageId: safeId(pkg.id) },
    );
    const version = Number(pkg.packageVersion ?? 1);
    if (link && (link.botPackageVersion ?? 0) > version) return link.productId;
    const name = String(pkg.name).trim();
    if (!name) throw new DomainError(ErrorCode.CONFLICT, 'Bot package has no name', 409);
    const params = {
      name,
      priceUsd: positiveMoney(pkg.priceUsd, 'USD package price').toFixed(4),
      priceEgp: positiveMoney(pkg.priceEgp, 'EGP package price').toFixed(4),
      active: Boolean(pkg.active),
      archived: archived && !pkg.active,
    };
    if (link) {
      await tx.exec(
        `UPDATE dbo.products SET name_ar = @name, name_en = @name,
           default_sell_price = @priceUsd, sell_price_egp = @priceEgp,
           active = @active, pricing_version = pricing_version + 1,
           archived_at = CASE WHEN @archived=1 THEN COALESCE(archived_at,SYSUTCDATETIME()) ELSE NULL END,
           updated_at = SYSUTCDATETIME() WHERE id = @productId`,
        { ...params, productId: link.productId },
      );
      await tx.exec(
        `UPDATE dbo.bot_product_links SET bot_package_version=@version WHERE product_id=@productId`,
        { version, productId: link.productId },
      );
      return link.productId;
    }
    const productId = randomUUID();
    await tx.exec(
      `INSERT INTO dbo.products (id, subcategory_id, name_ar, name_en,
         purchase_price, default_sell_price, sell_price_egp, pricing_version,
         sort_order, active, updated_at, archived_at)
       VALUES (@productId, '70AA0000-0000-4000-8000-000000000002', @name, @name,
         NULL, @priceUsd, @priceEgp, 1, 0, @active, SYSUTCDATETIME(), CASE WHEN @archived=1 THEN SYSUTCDATETIME() ELSE NULL END)`,
      { ...params, productId },
    );
    await tx.exec(
      `INSERT INTO dbo.bot_product_links (product_id, bot_package_id,bot_package_version)
       VALUES (@productId, @packageId,@version)`,
      { productId, packageId: safeId(pkg.id), version },
    );
    return productId;
  }

  private async archiveState(bot: Database, pkg: BotPackage): Promise<boolean> {
    if (pkg.active) return false;
    const operation = await bot.one<{ resultJson: string }>(
      `SELECT TOP (1) operation.result_json AS resultJson FROM dbo.gearup_admin_events event
       JOIN dbo.gearup_operation_results operation ON operation.operation_id=event.operation_id
       WHERE event.package_id=@packageId AND event.event_kind IN (N'PackageCreated',N'PackageUpdated',N'PackageActiveChanged')
         AND (JSON_VALUE(operation.result_json,'$.archived')=N'true' OR JSON_VALUE(operation.result_json,'$.active')=N'true')
       ORDER BY event.id DESC`,
      { packageId: Number(pkg.id) },
    );
    return operation
      ? Boolean((JSON.parse(operation.resultJson) as { archived?: boolean }).archived)
      : false;
  }

  async refreshPackage(bot: Database, packageId: number, _archived = false): Promise<string> {
    const pkg = await this.botPackage(bot, packageId);
    const archived = await this.archiveState(bot, pkg);
    return this.db.transaction((tx) => this.mirrorPackage(tx, pkg, archived));
  }

  async syncPackages(bot: Database): Promise<void> {
    const packages = await bot.query<BotPackage>(
      `SELECT id, name,
              CONVERT(varchar(40), CAST(price_usd AS decimal(18,4))) AS priceUsd,
              CONVERT(varchar(40), CAST(price_egp AS decimal(18,4))) AS priceEgp,
              active,package_version AS packageVersion FROM dbo.gearup_packages ORDER BY id`,
    );
    const links = await this.db.query<{
      botPackageId: string;
      botPackageVersion: number;
      productActive: boolean;
      productArchivedAt: Date | null;
    }>(
      `SELECT l.bot_package_id AS botPackageId, l.bot_package_version AS botPackageVersion,
              p.active AS productActive, p.archived_at AS productArchivedAt
       FROM dbo.bot_product_links l
       JOIN dbo.products p ON p.id = l.product_id`,
    );
    const linkMap = new Map(links.map((l) => [String(l.botPackageId), l]));

    for (const pkg of packages) {
      const link = linkMap.get(String(pkg.id));
      const archived = await this.archiveState(bot, pkg);
      if (
        !link ||
        link.botPackageVersion < Number(pkg.packageVersion ?? 1) ||
        link.productActive !== Boolean(pkg.active) ||
        Boolean(link.productArchivedAt) !== (archived && !pkg.active)
      ) {
        await this.db.transaction((tx) => this.mirrorPackage(tx, pkg, archived));
      }
    }
  }

  private async bootstrap(bot: Database): Promise<void> {
    const state = await this.state(this.db);
    if (state.bootstrapped) return;
    const packages = await bot.query<BotPackage>(
      `SELECT id, name,
              CONVERT(varchar(40), CAST(price_usd AS decimal(18,4))) AS priceUsd,
              CONVERT(varchar(40), CAST(price_egp AS decimal(18,4))) AS priceEgp,
              active,package_version AS packageVersion FROM dbo.gearup_packages ORDER BY id`,
    );
    await this.db.transaction(async (tx) => {
      const current = await this.state(tx, true);
      if (current.bootstrapped) return;
      for (const pkg of packages)
        await this.mirrorPackage(tx, pkg, await this.archiveState(bot, pkg));
      await tx.exec(`UPDATE dbo.bot_admin_sync_state SET bootstrapped = 1 WHERE id = 1`);
    });
  }

  private async checkImport(
    bot: Database,
    event: AdminEvent,
  ): Promise<{
    count: number;
    unitCost: string;
    total: string;
  }> {
    const count = Number(event.acceptedQuantity);
    const cost = positiveMoney(event.acquisitionCostUsd, 'PIN acquisition cost');
    const total = positiveMoney(event.acceptedTotalUsd, 'accepted PIN total');
    let ids: unknown;
    try {
      ids = JSON.parse(event.acceptedPinIdsJson ?? '');
    } catch {
      throw new DomainError(ErrorCode.CONFLICT, 'Invalid bot import PIN IDs', 409);
    }
    if (
      !Number.isSafeInteger(count) ||
      count < 1 ||
      !Array.isArray(ids) ||
      ids.length !== count ||
      ids.some((id) => !Number.isSafeInteger(id) || id < 1) ||
      new Set(ids).size !== count ||
      !cost.mul(count).eq(total)
    ) {
      throw new DomainError(ErrorCode.CONFLICT, 'Bot import count or total mismatch', 409);
    }
    const operation = await bot.one<{ operationKind: string; resultJson: string }>(
      `SELECT operation_kind AS operationKind, result_json AS resultJson
       FROM dbo.gearup_operation_results WHERE operation_id = @operationId`,
      { operationId: event.operationId },
    );
    if (operation?.operationKind !== 'pin_import')
      throw new DomainError(ErrorCode.CONFLICT, 'Bot PIN import operation is missing', 409);
    const result = JSON.parse(operation.resultJson) as {
      added?: number;
      acceptedPinIds?: number[];
    };
    if (result.added !== count || JSON.stringify(result.acceptedPinIds) !== JSON.stringify(ids)) {
      throw new DomainError(ErrorCode.CONFLICT, 'Bot PIN import result mismatch', 409);
    }
    return { count, unitCost: cost.toFixed(4), total: total.toFixed(4) };
  }

  private async postEvent(bot: Database, event: AdminEvent): Promise<boolean> {
    const known = [
      'PackageCreated',
      'PackageUpdated',
      'PackageActiveChanged',
      'PinImportAccepted',
      'PinRemoval',
    ];
    if (!known.includes(event.eventKind) || !event.operationId || event.operationId.length > 128) {
      throw new DomainError(ErrorCode.CONFLICT, 'Unsupported bot admin event', 409);
    }
    const pkg = await this.botPackage(bot, event.packageId);
    const importData =
      event.eventKind === 'PinImportAccepted' ? await this.checkImport(bot, event) : null;
    const archived = await this.archiveState(bot, pkg);
    return this.db.transaction(async (tx) => {
      const current = await this.state(tx, true);
      const eventId = safeId(event.id);
      if (eventId <= safeId(current.cursorId)) return false;
      const productId = await this.mirrorPackage(tx, pkg, archived);
      if (importData) {
        const batchId = randomUUID();
        await tx.exec(
          `INSERT INTO dbo.bot_inventory_batches
             (id, operation_id, product_id, accepted_count, unit_cost_usd)
           VALUES (@id, @operationId, @productId, @acceptedCount, @unitCost)`,
          {
            id: batchId,
            operationId: event.operationId,
            productId,
            acceptedCount: importData.count,
            unitCost: importData.unitCost,
          },
        );
        const categoryId = await ensureCashCategory(tx, 'expense.stock', 'expense');
        await postCashEntry(tx, {
          currency: 'USD',
          type: 'expense',
          amount: importData.total,
          date: event.createdAt,
          categoryId,
          sourceKind: 'StockPurchase',
          sourceId: batchId,
          operationId: `bot-import-${eventId}`,
          effectKey: 'bot-stock-purchase',
          profitEligible: true,
        });
        await tx.exec(
          `UPDATE dbo.products SET purchase_price = @unitCost,
             pricing_version = pricing_version + 1, updated_at = SYSUTCDATETIME()
           WHERE id = @productId`,
          { productId, unitCost: importData.unitCost },
        );
      }
      await tx.exec(
        `INSERT INTO dbo.bot_admin_events
           (id, outbox_id, operation_id, event_kind, package_id, created_at)
         VALUES (@id, @outboxId, @operationId, @eventKind, @packageId, @createdAt)`,
        {
          id: randomUUID(),
          outboxId: String(eventId),
          operationId: event.operationId,
          eventKind: event.eventKind,
          packageId: safeId(event.packageId),
          createdAt: event.createdAt,
        },
      );
      await tx.exec(
        `UPDATE dbo.bot_admin_sync_state SET cursor_id = @cursorId,
           last_scan_at = SYSUTCDATETIME(), last_error = NULL WHERE id = 1`,
        { cursorId: String(eventId) },
      );
      return true;
    });
  }

  private async acknowledge(bot: Database, batch: PendingBatch): Promise<void> {
    await bot.transaction(async (tx) => {
      const lock = await tx.one<{ result: number }>(
        `DECLARE @result int;
         EXEC @result = sp_getapplock @Resource = N'midasbuy:gearup-admin-events',
           @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000;
         SELECT @result AS result`,
      );
      if (!lock || lock.result < 0)
        throw new DomainError(ErrorCode.CONFLICT, 'Could not lock bot PIN import', 409);
      const operation = await tx.one<{ operationKind: string; resultJson: string }>(
        `SELECT operation_kind AS operationKind, result_json AS resultJson
         FROM dbo.gearup_operation_results WITH (UPDLOCK, HOLDLOCK)
         WHERE operation_id = @operationId`,
        { operationId: batch.operationId },
      );
      if (operation?.operationKind !== 'pin_import')
        throw new DomainError(ErrorCode.CONFLICT, 'Bot PIN import operation is missing', 409);
      const result = JSON.parse(operation.resultJson) as {
        importBatchId: string;
        added: number;
        pendingExpense: boolean;
        activated?: number;
      };
      if (result.added !== Number(batch.acceptedCount))
        throw new DomainError(ErrorCode.CONFLICT, 'Bot PIN import count mismatch', 409);
      await tx.exec(
        `UPDATE dbo.gearup_pins SET import_status = 'active'
         WHERE import_batch_id = @importBatchId AND import_status = 'pending_expense'`,
        { importBatchId: result.importBatchId },
      );
      const pins = await tx.one<{ count: number; activeCount: number }>(
        `SELECT COUNT(*) AS count,
                SUM(CASE WHEN import_status = 'active' THEN 1 ELSE 0 END) AS activeCount
         FROM dbo.gearup_pins WHERE import_batch_id = @importBatchId`,
        { importBatchId: result.importBatchId },
      );
      if (pins?.count !== batch.acceptedCount || pins.activeCount !== batch.acceptedCount)
        throw new DomainError(ErrorCode.CONFLICT, 'Bot PIN import activation mismatch', 409);
      if (result.pendingExpense) {
        result.pendingExpense = false;
        result.activated = batch.acceptedCount;
        await tx.exec(
          `UPDATE dbo.gearup_operation_results SET result_json = @resultJson
           WHERE operation_id = @operationId`,
          { operationId: batch.operationId, resultJson: JSON.stringify(result) },
        );
      }
    });
    await this.db.exec(
      `UPDATE dbo.bot_inventory_batches SET activated_at = SYSUTCDATETIME()
       WHERE operation_id = @operationId AND activated_at IS NULL`,
      { operationId: batch.operationId },
    );
  }

  private async acknowledgePending(bot: Database): Promise<void> {
    const pending = await this.db.query<PendingBatch>(
      `SELECT TOP (50) operation_id AS operationId, accepted_count AS acceptedCount,
              activated_at AS activatedAt
       FROM dbo.bot_inventory_batches WHERE activated_at IS NULL ORDER BY created_at, id`,
    );
    // Isolate failures per batch: one batch whose bot-side pins no longer
    // reconcile must not stop the other batches from activating. The first
    // error is rethrown once every batch has been attempted; the failed
    // batch stays unactivated and is retried on the next scan.
    let firstError: unknown = null;
    for (const batch of pending) {
      try {
        await this.acknowledge(bot, batch);
      } catch (error) {
        firstError ??= error;
      }
    }
    if (firstError) throw firstError;
  }

  async sync(bot: Database): Promise<number> {
    try {
      await this.bootstrap(bot);
      // A stuck activation batch must not freeze the whole admin sync: its
      // expense entry is already posted, so new admin events (including new
      // PIN imports and their StockPurchase entries) still process below.
      // The acknowledgement error is rethrown after the event pass so it is
      // recorded in last_error and retried on the next scan.
      let ackError: unknown = null;
      try {
        await this.acknowledgePending(bot);
      } catch (error) {
        ackError = error;
      }
      const initial = await this.state(this.db);
      const events = await bot.query<AdminEvent>(
        `SELECT TOP (50) id, operation_id AS operationId, event_kind AS eventKind,
                source_id AS sourceId, package_id AS packageId,
                accepted_pin_ids_json AS acceptedPinIdsJson,
                accepted_quantity AS acceptedQuantity,
                CONVERT(varchar(40), acquisition_cost_usd) AS acquisitionCostUsd,
                CONVERT(varchar(40), accepted_total_usd) AS acceptedTotalUsd,
                created_at AS createdAt
         FROM dbo.gearup_admin_events WHERE id > @cursorId ORDER BY id ASC`,
        { cursorId: String(safeId(initial.cursorId)) },
      );
      let processed = 0;
      for (const event of events) {
        if (await this.postEvent(bot, event)) processed += 1;
        if (event.eventKind === 'PinImportAccepted') {
          try {
            await this.acknowledgePending(bot);
          } catch (error) {
            ackError ??= error;
          }
        }
      }
      if (ackError) throw ackError;
      if (events.length === 0) {
        await this.db.exec(
          `UPDATE dbo.bot_admin_sync_state SET last_scan_at = SYSUTCDATETIME(),
             last_error = NULL WHERE id = 1`,
        );
      }
      return processed;
    } catch (error) {
      try {
        await this.db.exec(
          `UPDATE dbo.bot_admin_sync_state SET last_error = @message WHERE id = 1`,
          { message: error instanceof Error ? error.message.slice(0, 2000) : 'Admin sync failed' },
        );
      } catch {
        // Preserve the original error if the local database is unavailable.
      }
      throw error;
    }
  }
}
