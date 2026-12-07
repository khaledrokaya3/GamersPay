import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { inList, type Database, type Sql } from '../../db/database.js';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';
import type { OrderDraftV2, StockSelectionStrategy } from '../../shared/commerce.js';
import { computeRequestHash } from '../finance/financial-postings.js';
import type { PinCipher } from '../inventory/infrastructure/pin-cipher.js';
import { botLock, botOperation, botOperationId, withBot, type OpenBot } from './bot-database.js';
import type { BotPinCipher } from './bot-pin-cipher.js';

export const gearUpSubcategoryId = '70aa0000-0000-4000-8000-000000000002';
export type SharedStockQuote = {
  packageId: number;
  packageVersion: number;
  name: string;
  active: boolean;
  priceUsd: string;
  priceEgp: string;
  costUsd: string;
  pinIds: string[];
};
export type ClaimIntent = {
  operationId: string;
  orderId: string;
  botOperationId: string;
  state: string;
  requestHash: string;
};
type BotPin = { id: number; encrypted: string; cost: string | null };
export type BotStockPage = {
  rows: Array<{
    id: string;
    code: string;
    status: 'available' | 'sold' | 'removed';
    costUsd: string | null;
    origin: string | null;
    createdAt: string;
    soldAt: string | null;
    removedAt: string | null;
  }>;
  total: number;
  page: number;
  pageSize: number;
};

export class BotStockService {
  constructor(
    private readonly db: Database,
    private readonly openBot: OpenBot,
    private readonly botCipher: BotPinCipher | null,
    private readonly cipher: PinCipher,
    private readonly synchronize: (bot: Database) => Promise<unknown>,
  ) {}

  private requireCipher(): BotPinCipher {
    if (!this.botCipher)
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Configure the server bot PIN encryption key before managing or selling GearUp codes',
        409,
      );
    return this.botCipher;
  }

  private async packageId(productId: string): Promise<number> {
    const row = await this.db.one<{ packageId: number }>(
      `SELECT bot_package_id AS packageId FROM dbo.bot_product_links WHERE product_id=@productId`,
      { productId },
    );
    if (!row)
      throw new DomainError(
        ErrorCode.CONFLICT,
        'GearUp package mapping is missing; synchronize first',
        409,
      );
    return Number(row.packageId);
  }

  async list(
    packageId: number,
    input: {
      page: number;
      pageSize: number;
      status: 'all' | 'available' | 'sold' | 'removed';
      search?: string;
    },
  ): Promise<BotStockPage> {
    const cipher = this.requireCipher();
    return withBot(this.openBot, async (bot) => {
      const statusClause = input.status === 'all' ? '' : ' AND p.status=@status';
      const searchClause = input.search ? ' AND CONVERT(varchar(32),p.id) LIKE @search' : '';
      const params = {
        packageId,
        status: input.status,
        search: `%${input.search ?? ''}%`,
        offset: (input.page - 1) * input.pageSize,
        pageSize: input.pageSize,
      };
      const count = await bot.one<{ total: number }>(
        `SELECT COUNT(*) AS total FROM dbo.gearup_pins p
         WHERE p.package_id=@packageId${statusClause}${searchClause}`,
        params,
      );
      const rows = await bot.query<{
        id: number;
        encrypted: string;
        status: 'available' | 'sold' | 'removed';
        costUsd: string | null;
        origin: string | null;
        createdAt: Date;
        soldAt: Date | null;
        removedAt: Date | null;
      }>(
        `SELECT p.id,p.pin_encrypted AS encrypted,p.status,
                CONVERT(varchar(40),p.acquisition_cost_usd) AS costUsd,p.origin,
                p.created_at AS createdAt,p.sold_at AS soldAt,p.removed_at AS removedAt
         FROM dbo.gearup_pins p
         WHERE p.package_id=@packageId${statusClause}${searchClause}
         ORDER BY p.id DESC OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`,
        params,
      );
      return {
        rows: rows.map((row) => ({
          id: String(row.id),
          code: cipher.decrypt(row.encrypted),
          status: row.status,
          costUsd: row.costUsd,
          origin: row.origin,
          createdAt: new Date(row.createdAt).toISOString(),
          soldAt: row.soldAt ? new Date(row.soldAt).toISOString() : null,
          removedAt: row.removedAt ? new Date(row.removedAt).toISOString() : null,
        })),
        total: Number(count?.total ?? 0),
        page: input.page,
        pageSize: input.pageSize,
      };
    });
  }

  async quote(
    productId: string,
    quantity: number,
    strategy: StockSelectionStrategy,
  ): Promise<SharedStockQuote> {
    this.requireCipher();
    const packageId = await this.packageId(productId);
    return withBot(this.openBot, async (bot) => {
      const pkg = await bot.one<{
        id: number;
        name: string;
        active: number;
        priceUsd: string;
        priceEgp: string;
        packageVersion: number;
      }>(
        `SELECT id,name,active,package_version AS packageVersion,
         CONVERT(varchar(40),CAST(price_usd AS decimal(18,4))) AS priceUsd,
         CONVERT(varchar(40),CAST(price_egp AS decimal(18,4))) AS priceEgp FROM dbo.gearup_packages WHERE id=@packageId`,
        { packageId },
      );
      if (!pkg || !pkg.active)
        throw new DomainError(ErrorCode.CONFLICT, 'GearUp package is disabled or deleted', 409);
      const sorts: Record<StockSelectionStrategy, string> = {
        fifo: 'id ASC',
        lifo: 'id DESC',
        lowestCost: 'acquisition_cost_usd ASC,id ASC',
        highestCost: 'acquisition_cost_usd DESC,id ASC',
        manual: 'id ASC',
      };
      const pins = await bot.query<{ id: number; cost: string | null }>(
        `SELECT TOP (@quantity) id,CONVERT(varchar(40),acquisition_cost_usd) AS cost
         FROM dbo.gearup_pins WHERE package_id=@packageId AND status=N'available' AND (import_status=N'active' OR import_status IS NULL) ORDER BY ${sorts[strategy]}`,
        { packageId, quantity },
      );
      if (pins.length !== quantity)
        throw new DomainError(ErrorCode.INSUFFICIENT_STOCK, 'Not enough shared bot stock', 409);
      if (pins.some((pin) => pin.cost === null || new Decimal(pin.cost).lte(0)))
        throw new DomainError(
          ErrorCode.CONFLICT,
          'Existing bot cards need their actual USD acquisition cost before manual sale',
          409,
        );
      return {
        ...pkg,
        packageId,
        active: true,
        costUsd: pins.reduce((sum, pin) => sum.plus(pin.cost!), new Decimal(0)).toFixed(4),
        pinIds: pins.map((pin) => String(pin.id)),
      };
    });
  }

  async import(
    packageId: number,
    input: { codes: string[]; unitCostUsd: string; operationId: string },
  ) {
    const cipher = this.requireCipher();
    const setup = await this.db.one<{ initializedAt: Date | null }>(
      `SELECT initialized_at AS initializedAt FROM dbo.bookkeeping_state WHERE singleton_key=N'singleton'`,
    );
    if (!setup?.initializedAt)
      throw new DomainError(
        ErrorCode.BOOKKEEPING_SETUP_REQUIRED,
        'Initialize wallets before importing stock',
        409,
      );
    const cost = new Decimal(input.unitCostUsd);
    if (
      !cost.isFinite() ||
      cost.lte(0) ||
      cost.decimalPlaces() > 4 ||
      cost.mul(input.codes.length).gte('100000000000000')
    )
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Positive USD acquisition cost is required',
        400,
      );
    const operationId = botOperationId('import', input.operationId);
    return withBot(this.openBot, async (bot) => {
      const result = await botOperation(
        bot,
        operationId,
        'pin_import',
        { packageId, ...input },
        async (tx) => {
          const pkg = await tx.one<{ id: number }>(
            `SELECT id FROM dbo.gearup_packages WITH (UPDLOCK,HOLDLOCK) WHERE id=@packageId`,
            { packageId },
          );
          if (!pkg) throw new DomainError(ErrorCode.NOT_FOUND, 'Package not found', 404);
          const acceptedPinIds: number[] = [];
          let duplicates = 0,
            invalid = 0;
          for (const raw of input.codes) {
            const code = raw.trim();
            if (!code || code.length > 512) {
              invalid++;
              continue;
            }
            const hash = cipher.hash(code);
            const exists = await tx.one<{ id: number }>(
              `SELECT id FROM dbo.gearup_pins WITH (UPDLOCK,HOLDLOCK) WHERE pin_hash=@hash`,
              { hash },
            );
            if (exists) {
              duplicates++;
              continue;
            }
            const pin = await tx.one<{ id: number }>(
              `INSERT INTO dbo.gearup_pins (package_id,pin_encrypted,pin_hash,status,acquisition_cost_usd,import_batch_id,origin,import_status)
             OUTPUT inserted.id VALUES (@packageId,@encrypted,@hash,N'available',@cost,@operationId,N'MoneyTracker',N'pending_expense')`,
              {
                packageId,
                encrypted: cipher.encrypt(code),
                hash,
                cost: cost.toFixed(4),
                operationId,
              },
            );
            if (!pin) throw new Error('Bot card import failed');
            acceptedPinIds.push(Number(pin.id));
          }
          const total = cost.mul(acceptedPinIds.length).toFixed(4);
          if (acceptedPinIds.length)
            await tx.exec(
              `INSERT INTO dbo.gearup_admin_events (operation_id,event_kind,source_id,package_id,accepted_pin_ids_json,accepted_quantity,acquisition_cost_usd,accepted_total_usd,created_at)
           VALUES (@operationId,N'PinImportAccepted',@operationId,@packageId,@ids,@count,@cost,@total,SYSUTCDATETIME())`,
              {
                operationId,
                packageId,
                ids: JSON.stringify(acceptedPinIds),
                count: acceptedPinIds.length,
                cost: cost.toFixed(4),
                total,
              },
            );
          return {
            operationId,
            importBatchId: operationId,
            added: acceptedPinIds.length,
            acceptedPinIds,
            duplicates,
            invalid,
            acquisitionCostUsd: cost.toFixed(4),
            acceptedTotalUsd: total,
            pendingExpense: acceptedPinIds.length > 0,
          };
        },
      );
      let pendingSync = false;
      try {
        await this.synchronize(bot);
      } catch {
        pendingSync = true;
      }
      return {
        valid: result.added,
        duplicates: result.duplicates,
        invalid: result.invalid,
        pendingSync,
      };
    });
  }

  async remove(packageId: number, input: { count: number; operationId: string }) {
    const cipher = this.requireCipher();
    const operationId = botOperationId('remove', input.operationId);
    return withBot(this.openBot, async (bot) => {
      const result = await botOperation(
        bot,
        operationId,
        'pin_remove',
        { packageId, ...input },
        async (tx) => {
          const pins = await tx.query<{ id: number }>(
            `SELECT TOP (@count) id FROM dbo.gearup_pins WITH (UPDLOCK,HOLDLOCK) WHERE package_id=@packageId AND status=N'available' AND (import_status=N'active' OR import_status IS NULL) ORDER BY id`,
            { packageId, count: input.count },
          );
          if (pins.length !== input.count)
            throw new DomainError(ErrorCode.INSUFFICIENT_STOCK, 'Not enough shared stock', 409);
          const ids = inList(
            'pin',
            pins.map((pin) => String(pin.id)),
          );
          const updated = await tx.exec(
            `UPDATE dbo.gearup_pins SET status=N'removed',removed_at=SYSUTCDATETIME() WHERE id IN (${ids.clause}) AND status=N'available'`,
            ids.params,
          );
          if (updated !== pins.length)
            throw new DomainError(ErrorCode.CONFLICT, 'Stock changed; retry', 409);
          await tx.exec(
            `INSERT INTO dbo.gearup_admin_events (operation_id,event_kind,source_id,package_id,accepted_pin_ids_json,accepted_quantity,created_at) VALUES (@operationId,N'PinRemoval',@operationId,@packageId,@ids,@count,SYSUTCDATETIME())`,
            {
              operationId,
              packageId,
              ids: JSON.stringify(pins.map((pin) => pin.id)),
              count: pins.length,
            },
          );
          return { pinIds: pins.map((pin) => pin.id), removed: pins.length };
        },
      );
      const ids = inList('pin', result.pinIds.map(String));
      const pins = await bot.query<{ encrypted: string }>(
        `SELECT pin_encrypted AS encrypted FROM dbo.gearup_pins WHERE id IN (${ids.clause}) ORDER BY id`,
        ids.params,
      );
      return { removed: result.removed, codes: pins.map((pin) => cipher.decrypt(pin.encrypted)) };
    });
  }

  async prepare(draft: OrderDraftV2): Promise<ClaimIntent | null> {
    // One-off ("Others") lines have no catalog product (no productId) and can
    // never be bot-linked; only catalog lines take part in the lookup below.
    const catalogProductIds: string[] = [];
    for (const line of draft.lines) {
      if (line.source !== 'OneOff') catalogProductIds.push(line.productId);
    }
    const ids = inList('product', catalogProductIds);
    const links = await this.db.query<{ productId: string }>(
      `SELECT product_id AS productId FROM dbo.bot_product_links WHERE product_id IN (${ids.clause})`,
      ids.params,
    );
    if (!links.length) return null;
    this.requireCipher();
    for (const line of draft.lines)
      if (
        line.source !== 'OneOff' &&
        links.some((link) => link.productId.toLowerCase() === line.productId.toLowerCase()) &&
        line.source !== 'Stock'
      )
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'GearUp manual sales must use shared bot stock',
          400,
        );
    const operationId = botOperationId('create', draft.operationId),
      requestHash = computeRequestHash(draft);
    return this.db.transaction(async (tx) => {
      await this.localLock(tx, operationId);
      const existing = await tx.one<ClaimIntent>(
        `SELECT operation_id AS operationId,order_id AS orderId,bot_operation_id AS botOperationId,state,request_hash AS requestHash FROM dbo.bot_stock_operations WITH (UPDLOCK,HOLDLOCK) WHERE operation_id=@operationId`,
        { operationId },
      );
      if (existing) {
        existing.orderId = existing.orderId.toLowerCase();
        if (existing.requestHash !== requestHash)
          throw new DomainError(
            ErrorCode.IDEMPOTENCY_CONFLICT,
            'Order operation reused with different request',
            409,
          );
        if (existing.state === 'Released') {
          existing.orderId = randomUUID();
          existing.botOperationId = `${botOperationId('claim', draft.operationId)}:${randomUUID().slice(0, 8)}`;
          existing.state = 'Pending';
          await tx.exec(
            `UPDATE dbo.bot_stock_operations SET order_id=@orderId,bot_operation_id=@botOperationId,state=N'Pending',error=NULL,created_at=SYSUTCDATETIME(),updated_at=SYSUTCDATETIME() WHERE operation_id=@operationId`,
            { operationId, orderId: existing.orderId, botOperationId: existing.botOperationId },
          );
        }
        return existing;
      }
      const intent = {
        operationId,
        orderId: randomUUID(),
        botOperationId: botOperationId('claim', draft.operationId),
        state: 'Pending',
        requestHash,
      };
      await tx.exec(
        `INSERT INTO dbo.bot_stock_operations (operation_id,kind,state,bot_operation_id,order_id,request_hash) VALUES (@operationId,N'claim',N'Pending',@botOperationId,@orderId,@requestHash)`,
        intent,
      );
      return intent;
    });
  }

  async localLock(tx: Sql, operationId: string): Promise<void> {
    const lock = await tx.one<{ result: number }>(
      `DECLARE @result int; EXEC @result=sp_getapplock @Resource=@resource,@LockMode=N'Exclusive',@LockOwner=N'Transaction',@LockTimeout=30000; SELECT @result AS result`,
      { resource: `mt:gearup:${operationId}` },
    );
    if (!lock || lock.result < 0)
      throw new DomainError(ErrorCode.CONFLICT, 'Order is busy; retry the same operation', 409);
  }

  async begin(tx: Sql, intent: ClaimIntent): Promise<void> {
    await this.localLock(tx, intent.operationId);
    const row = await tx.one<{ state: string; orderId: string; botOperationId: string }>(
      `SELECT state,order_id AS orderId,bot_operation_id AS botOperationId FROM dbo.bot_stock_operations WITH (UPDLOCK,HOLDLOCK) WHERE operation_id=@operationId`,
      { operationId: intent.operationId },
    );
    if (
      !row ||
      row.state === 'Released' ||
      row.orderId.toLowerCase() !== intent.orderId.toLowerCase() ||
      row.botOperationId !== intent.botOperationId
    )
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Previous order attempt was released; refresh the quote and start a new order attempt',
        409,
      );
  }

  async claim(
    tx: Sql,
    intent: ClaimIntent,
    lineId: string,
    productId: string,
    quote: SharedStockQuote,
    index: number,
  ): Promise<void> {
    const cipher = this.requireCipher(),
      operationId = `${intent.botOperationId}:${index}`;
    const pins = await withBot(this.openBot, async (bot) => {
      await botOperation(
        bot,
        operationId,
        'manual_pin_claim',
        {
          orderId: intent.orderId,
          packageId: quote.packageId,
          pinIds: quote.pinIds,
          packageVersion: quote.packageVersion,
        },
        async (remote) => {
          const pkg = await remote.one<{ active: number; version: number }>(
            `SELECT active,package_version AS version FROM dbo.gearup_packages WITH (UPDLOCK,HOLDLOCK) WHERE id=@packageId`,
            { packageId: quote.packageId },
          );
          if (!pkg?.active || pkg.version !== quote.packageVersion)
            throw new DomainError(
              ErrorCode.PRICE_CHANGED,
              'Package changed; refresh the order quote',
              409,
            );
          let changed = 0;
          for (let offset = 0; offset < quote.pinIds.length; offset += 500) {
            const ids = inList('pin', quote.pinIds.slice(offset, offset + 500));
            changed += await remote.exec(
              `UPDATE dbo.gearup_pins SET status=N'sold',sold_at=SYSUTCDATETIME(),manual_claim_operation_id=@operationId,manual_claim_order_id=@orderId,restored_at=NULL
          WHERE id IN (${ids.clause}) AND package_id=@packageId AND status=N'available' AND (import_status=N'active' OR import_status IS NULL)`,
              { ...ids.params, packageId: quote.packageId, operationId, orderId: intent.orderId },
            );
          }
          if (changed !== quote.pinIds.length)
            throw new DomainError(
              ErrorCode.INSUFFICIENT_STOCK,
              'Shared stock was sold by another order; refresh the quote',
              409,
            );
          return {
            operationId,
            orderId: intent.orderId,
            packageId: quote.packageId,
            pinIds: quote.pinIds.map(Number),
          };
        },
      );
      const rows: BotPin[] = [];
      for (let offset = 0; offset < quote.pinIds.length; offset += 500) {
        const ids = inList('pin', quote.pinIds.slice(offset, offset + 500));
        rows.push(
          ...(await bot.query<BotPin>(
            `SELECT id,pin_encrypted AS encrypted,CONVERT(varchar(40),acquisition_cost_usd) AS cost FROM dbo.gearup_pins WHERE id IN (${ids.clause}) AND manual_claim_operation_id=@operationId AND manual_claim_order_id=@orderId AND status=N'sold' ORDER BY id`,
            { ...ids.params, operationId, orderId: intent.orderId },
          )),
        );
      }
      if (rows.length !== quote.pinIds.length)
        throw new DomainError(ErrorCode.CONFLICT, 'Claimed cards have already been restored', 409);
      return rows;
    });
    for (const pin of pins) {
      const code = cipher.decrypt(pin.encrypted);
      let existing = await tx.one<{ pinId: string }>(
        `SELECT pin_id AS pinId FROM dbo.bot_pin_snapshots WITH (UPDLOCK,HOLDLOCK) WHERE bot_pin_id=@botPinId`,
        { botPinId: String(pin.id) },
      );
      if (!existing) {
        const legacy = await tx.one<{
          pinId: string;
          productId: string;
          status: string;
          soldOrderId: string | null;
        }>(
          `SELECT id AS pinId,product_id AS productId,status,sold_order_id AS soldOrderId FROM dbo.pins WITH (UPDLOCK,HOLDLOCK) WHERE code_hash=@hash`,
          { hash: this.cipher.hash(code) },
        );
        if (legacy) {
          if (
            legacy.status !== 'Removed' ||
            legacy.soldOrderId ||
            legacy.productId.toLowerCase() !== productId.toLowerCase()
          )
            throw new DomainError(
              ErrorCode.CONFLICT,
              'Existing local card needs reconciliation before shared sale',
              409,
            );
          existing = { pinId: legacy.pinId };
          await tx.exec(
            `INSERT INTO dbo.bot_pin_snapshots (bot_pin_id,pin_id) VALUES (@botPinId,@pinId)`,
            { botPinId: String(pin.id), pinId: legacy.pinId },
          );
        }
      }
      const pinId = existing?.pinId ?? randomUUID();
      if (existing) {
        const updated = await tx.exec(
          `UPDATE dbo.pins SET status=N'Sold',sold_at=SYSUTCDATETIME(),sold_order_id=@orderId,cost_price=@cost,removed_at=NULL WHERE id=@pinId AND status=N'Removed'`,
          { orderId: intent.orderId, pinId, cost: pin.cost },
        );
        if (updated !== 1)
          throw new DomainError(
            ErrorCode.CONFLICT,
            'Local bot card snapshot is still owned by another order',
            409,
          );
      } else {
        const encrypted = this.cipher.encrypt(code);
        await tx.exec(
          `INSERT INTO dbo.pins (id,product_id,code_cipher,code_iv,code_hash,key_version,cost_price,status,added_at,sold_at,sold_order_id) VALUES (@pinId,@productId,@cipher,@iv,@hash,@keyVersion,@cost,N'Sold',SYSUTCDATETIME(),SYSUTCDATETIME(),@orderId)`,
          {
            pinId,
            productId,
            cipher: encrypted.cipher,
            iv: encrypted.iv,
            hash: this.cipher.hash(code),
            keyVersion: encrypted.keyVersion,
            cost: pin.cost,
            orderId: intent.orderId,
          },
        );
        await tx.exec(
          `INSERT INTO dbo.bot_pin_snapshots (bot_pin_id,pin_id) VALUES (@botPinId,@pinId)`,
          { botPinId: String(pin.id), pinId },
        );
      }
      await tx.exec(
        `INSERT INTO dbo.order_line_pins (id,order_line_id,pin_id,cost_snapshot) VALUES (@id,@lineId,@pinId,@cost)`,
        { id: randomUUID(), lineId, pinId, cost: pin.cost },
      );
      await tx.exec(
        `INSERT INTO dbo.bot_order_pins (order_id,line_id,bot_pin_id,claim_operation_id,local_pin_id) VALUES (@orderId,@lineId,@botPinId,@operationId,@pinId)`,
        { orderId: intent.orderId, lineId, botPinId: String(pin.id), operationId, pinId },
      );
    }
  }

  async committed(tx: Sql, intent: ClaimIntent): Promise<void> {
    await tx.exec(
      `UPDATE dbo.bot_stock_operations SET state=N'Committed',updated_at=SYSUTCDATETIME() WHERE operation_id=@operationId`,
      { operationId: intent.operationId },
    );
  }

  async queueRestore(tx: Sql, orderId: string): Promise<void> {
    const row = await tx.one<{ count: number }>(
      `SELECT COUNT(*) AS count FROM dbo.bot_order_pins WHERE order_id=@orderId AND restored_at IS NULL`,
      { orderId },
    );
    if (!row?.count) return;
    const operationId = botOperationId('restore', orderId);
    await tx.exec(
      `IF NOT EXISTS (SELECT 1 FROM dbo.bot_stock_operations WITH (UPDLOCK,HOLDLOCK) WHERE operation_id=@operationId)
      INSERT INTO dbo.bot_stock_operations (operation_id,kind,state,bot_operation_id,order_id) VALUES (@operationId,N'restore',N'Pending',@operationId,@orderId)`,
      { operationId, orderId },
    );
    await tx.exec(
      `UPDATE p SET status=N'Removed',removed_at=SYSUTCDATETIME(),sold_order_id=NULL,sold_at=NULL FROM dbo.pins p JOIN dbo.bot_order_pins b ON b.local_pin_id=p.id WHERE b.order_id=@orderId`,
      { orderId },
    );
  }

  private async restoreBot(orderId: string, prefix: string | null): Promise<void> {
    await withBot(this.openBot, async (bot) =>
      bot.transaction(async (tx) => {
        await botLock(tx);
        // Each restore has its own durable result: replay cannot restore a subsequent sale.
        const operationId = botOperationId('release', orderId);
        const done = await tx.one<{ id: string }>(
          `SELECT operation_id AS id FROM dbo.gearup_operation_results WHERE operation_id=@operationId`,
          { operationId },
        );
        if (done) return;
        await tx.exec(
          `UPDATE dbo.gearup_pins SET status=N'available',sold_at=NULL,manual_claim_operation_id=NULL,manual_claim_order_id=NULL,restored_at=SYSUTCDATETIME()
        WHERE manual_claim_order_id=@orderId AND manual_claim_operation_id IS NOT NULL AND status=N'sold' AND purchase_id IS NULL
          AND (@prefix IS NULL OR LEFT(manual_claim_operation_id,LEN(@prefix))=@prefix)`,
          { orderId, prefix },
        );
        await tx.exec(
          `INSERT INTO dbo.gearup_operation_results (operation_id,operation_kind,result_json) VALUES (@operationId,N'manual_pin_restore',@resultJson)`,
          { operationId, resultJson: JSON.stringify({ orderId, restored: true }) },
        );
      }),
    );
  }

  async recover(intentId?: string, expectedOrderId?: string): Promise<void> {
    const rows = await this.db.query<ClaimIntent & { kind: string }>(
      `SELECT TOP (50) operation_id AS operationId,order_id AS orderId,bot_operation_id AS botOperationId,request_hash AS requestHash,state,kind
      FROM dbo.bot_stock_operations WHERE state=N'Pending' AND ((@intentId IS NOT NULL AND operation_id=@intentId) OR (@intentId IS NULL AND (kind=N'restore' OR created_at<DATEADD(minute,-10,SYSUTCDATETIME())))) ORDER BY created_at`,
      { intentId: intentId ?? null },
    );
    let failure: unknown = null;
    for (const intent of rows) {
      intent.orderId = intent.orderId.toLowerCase();
      if (expectedOrderId && intent.orderId !== expectedOrderId.toLowerCase()) continue;
      try {
        await this.db.transaction(async (tx) => {
          await this.localLock(tx, intent.operationId);
          const current = await tx.one<{ state: string; orderId: string; botOperationId: string }>(
            `SELECT state,order_id AS orderId,bot_operation_id AS botOperationId FROM dbo.bot_stock_operations WITH (UPDLOCK,HOLDLOCK) WHERE operation_id=@operationId`,
            { operationId: intent.operationId },
          );
          if (
            current?.state !== 'Pending' ||
            current.orderId.toLowerCase() !== intent.orderId.toLowerCase() ||
            current.botOperationId !== intent.botOperationId
          )
            return;
          const order = await tx.one<{ status: string }>(
            `SELECT status FROM dbo.orders WHERE id=@orderId`,
            { orderId: intent.orderId },
          );
          if (intent.kind === 'claim' && order) {
            await this.committed(tx, intent);
            return;
          }
          if (intent.kind === 'restore' && order?.status !== 'Cancelled')
            throw new DomainError(
              ErrorCode.CONFLICT,
              'Cannot restore codes for an active order',
              409,
            );
          await this.restoreBot(
            intent.orderId,
            intent.kind === 'claim' ? `${intent.botOperationId}:` : null,
          );
          await tx.exec(
            `UPDATE dbo.bot_stock_operations SET state=@state,error=NULL,updated_at=SYSUTCDATETIME() WHERE operation_id=@operationId`,
            {
              operationId: intent.operationId,
              state: intent.kind === 'claim' ? 'Released' : 'Completed',
            },
          );
          await tx.exec(
            `UPDATE dbo.bot_order_pins SET restored_at=SYSUTCDATETIME() WHERE order_id=@orderId AND restored_at IS NULL`,
            { orderId: intent.orderId },
          );
        });
      } catch (error) {
        failure ??= error;
        try {
          await this.db.exec(
            `UPDATE dbo.bot_stock_operations SET error=@error,updated_at=SYSUTCDATETIME() WHERE operation_id=@operationId AND order_id=@orderId AND state=N'Pending'`,
            {
              operationId: intent.operationId,
              orderId: intent.orderId,
              error:
                error instanceof Error ? error.message.slice(0, 2000) : 'Stock recovery failed',
            },
          );
        } catch {
          /* Preserve the original recovery error. */
        }
      }
    }
    if (failure) throw failure;
  }
}
