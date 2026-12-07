import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  classifyImportRows,
  maskPinCode,
  normalizePinCode,
  pinExpiryState,
  toStorageString,
  parseMoney,
  moneyStringSchema,
  type ImportRowInput,
} from '../../shared';
import { Database, inList, type Sql } from '../../db/database';
import {
  runFinancialOperation,
  ensureCashCategory,
  postCashEntry,
  reverseCashEntry,
} from '../finance/financial-postings';
import { appendAudit } from '../audit/infrastructure/append-audit';
import { DomainError } from '../../shared-kernel/domain-error';
import { PinCipher } from './infrastructure/pin-cipher';
import { assertImportFile, rowsFromText, rowsFromXlsx } from './infrastructure/pin-files';

type PinRow = {
  id: string;
  codeCipher: string;
  codeIv: string;
  codeHash: string;
  costPrice: string;
  status: string;
  wasReturned: boolean;
  expiryDate: Date | null;
  addedAt: Date;
  vendorId: string | null;
  removedAt: Date | null;
};

type PinListRow = {
  id: string;
  masked: string;
  code: string;
  costPrice: string;
  status: string;
  wasReturned: boolean;
  expiryDate: string | null;
  expiryState: 'ok' | 'expiring' | 'expired';
  addedAt: string;
  vendorId: string | null;
};

const PIN_COLUMNS = `id, code_cipher AS codeCipher, code_iv AS codeIv, code_hash AS codeHash,
  CONVERT(varchar(40), cost_price) AS costPrice, status, was_returned AS wasReturned,
  expiry_date AS expiryDate, added_at AS addedAt, vendor_id AS vendorId, removed_at AS removedAt`;
const IMPORT_CHUNK_SIZE = 150;
const LOOKUP_CHUNK_SIZE = 1000;

export class InventoryService {
  constructor(
    private readonly db: Database,
    private readonly cipher: PinCipher,
  ) {}

  async preview(input: {
    rows: ImportRowInput[];
    defaultCost?: string | null;
    caseSensitive?: boolean;
  }) {
    const classified = await this.classify(input.rows, input.caseSensitive !== false);
    return { summary: classified.summary, rows: classified.rows };
  }

  async previewFile(file: { size: number; originalname: string; buffer: Buffer } | undefined) {
    const parsed = assertImportFile(file);
    const rows =
      parsed.kind === 'xlsx'
        ? await rowsFromXlsx(parsed.buffer)
        : rowsFromText(parsed.buffer.toString('utf8'), parsed.kind);
    const classified = await this.classify(rows, true);
    return { summary: classified.summary, rows: classified.rows };
  }

  async importFile(
    file: { size: number; originalname: string; buffer: Buffer } | undefined,
    input: { productId: string; defaultCost?: string | null; operationId?: string },
    actor: { userId: string; ipAddress: string | null },
  ) {
    const parsed = assertImportFile(file);
    const rows =
      parsed.kind === 'xlsx'
        ? await rowsFromXlsx(parsed.buffer)
        : rowsFromText(parsed.buffer.toString('utf8'), parsed.kind);
    return this.importPins({ ...input, rows }, actor);
  }

  async importPins(
    input: {
      productId: string;
      operationId?: string;
      vendorId?: string | null;
      defaultCost?: string | null;
      defaultExpiry?: string | null;
      rows: ImportRowInput[];
    },
    actor: { userId: string; ipAddress: string | null },
  ) {
    const operationId = input.operationId ?? randomUUID();
    const now = new Date();
    return this.db.transaction(async (tx) =>
      runFinancialOperation(
        tx,
        { operationId, kind: 'InventoryImport', canonicalPayload: input },
        async () => {
          const state = await tx.one<{ initializedAt: Date | null }>(
            `SELECT initialized_at AS initializedAt FROM bookkeeping_state WHERE singleton_key=N'singleton'`,
          );
          if (!state?.initializedAt)
            throw new DomainError(
              ErrorCode.BOOKKEEPING_SETUP_REQUIRED,
              'Set opening balances before importing stock',
              409,
            );
          return this.importWithin(tx, input, actor, operationId, now);
        },
      ),
    );
  }

  /**
   * The transactional body of an import, callable inside an EXISTING
   * transaction (Task 7 §17: export-to-stock runs the import inside the
   * export transaction). The caller owns runFinancialOperation and the
   * bookkeeping-state check. `poolExemptHashes` are cancelled-pool hashes
   * this import is allowed to claim (its own export selection).
   */
  async importWithin(
    tx: Sql,
    input: {
      productId: string;
      vendorId?: string | null;
      defaultCost?: string | null;
      defaultExpiry?: string | null;
      rows: ImportRowInput[];
      note?: string;
    },
    actor: { userId: string; ipAddress: string | null },
    operationId: string,
    now: Date,
    poolExemptHashes?: Set<string>,
  ) {
          const product = await tx.one<{
            archivedAt: Date | null;
            fulfillmentKind: string;
            purchaseAsset: string;
            subcategoryId: string;
          }>(
            `SELECT p.archived_at AS archivedAt,s.fulfillment_kind AS fulfillmentKind,
                    ISNULL(s.purchase_asset, N'USD') AS purchaseAsset,p.subcategory_id AS subcategoryId FROM products p
         JOIN subcategories s WITH (HOLDLOCK) ON s.id=p.subcategory_id JOIN games g ON g.id=s.game_id
         WHERE p.id=@id AND p.active=1 AND s.active=1 AND g.active=1 AND s.archived_at IS NULL AND g.archived_at IS NULL`,
            { id: input.productId },
          );
          if (!product || product.archivedAt)
            throw new DomainError(ErrorCode.NOT_FOUND, 'Product not found', 404);
          if (product.subcategoryId?.toLowerCase() === '70aa0000-0000-4000-8000-000000000002')
            throw new DomainError(
              ErrorCode.CONFLICT,
              'GearUp cards must use shared bot stock import',
              409,
            );
          if (product.fulfillmentKind !== 'Cards')
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Only card products support stock',
              400,
            );
          if (product.purchaseAsset !== 'USD')
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Codes must use USD (Visa); Huawei points and CNY are only available for TopUp. Correct the subcategory before importing stock.',
              400,
            );
          const classified = await this.classify(input.rows, true, tx, poolExemptHashes);
          const valid = classified.full.filter((row) => row.state === 'valid');
          const rejectedPins = classified.rows
            .filter((r) => r.state !== 'valid')
            .map((r) => {
              const raw = input.rows.find((x) => x.line === r.line);
              return {
                line: r.line,
                code: raw ? raw.code : r.masked,
                masked: r.masked,
                state: r.state,
                reason: r.reason,
                canRestore: r.reason === 'already_removed',
              };
            });
          if (valid.length === 0) {
            return {
              ...classified.summary,
              batchId: null,
              productId: input.productId,
              defaultCost: input.defaultCost ?? null,
              imported: [],
              rejected: rejectedPins,
              removedDuplicatesCount: rejectedPins.filter((r) => r.canRestore).length,
              totalCostUsd: '0.0000',
            };
          }
          let totalCost = parseMoney('0');
          for (const row of valid) {
            const cost = row.cost ?? input.defaultCost;
            if (cost == null || !moneyStringSchema.safeParse(cost).success)
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Every accepted card requires an explicit nonnegative USD cost',
                400,
                [{ path: 'defaultCost', code: 'required' }],
              );
            row.cost = toStorageString(parseMoney(cost));
            totalCost = totalCost.plus(row.cost);
          }
          if (!moneyStringSchema.safeParse(toStorageString(totalCost)).success) {
            throw new DomainError(
              ErrorCode.VALIDATION_ERROR,
              'Import cost exceeds supported precision',
              400,
            );
          }
          const batchId = randomUUID();
          const insertedPins: Array<{ id: string; line: number; masked: string; cost: string }> =
            [];
          await tx.exec(
            `INSERT INTO purchase_batches (id, vendor_id, note, operation_id) VALUES (@id, @vendorId, @note, @operationId)`,
            {
              id: batchId,
              vendorId: input.vendorId ?? null,
              note: input.note ?? `import ${valid.length}`,
              operationId,
            },
          );
          for (const chunk of chunks(valid, IMPORT_CHUNK_SIZE)) {
            const params: Record<string, string | number | boolean | Date | null> = {};
            const values = chunk.map((row, index) => {
              const cost =
                row.cost ??
                (input.defaultCost ? toStorageString(parseMoney(input.defaultCost)) : '0.0000');
              const expiry = row.expiry ?? input.defaultExpiry ?? null;
              const encrypted = this.cipher.encrypt(row.normalized);
              const pinId = randomUUID();
              params[`id${index}`] = pinId;
              insertedPins.push({
                id: pinId,
                line: row.line,
                masked: maskPinCode(row.normalized),
                cost,
              });
              params[`productId${index}`] = input.productId;
              params[`codeCipher${index}`] = encrypted.cipher;
              params[`codeIv${index}`] = encrypted.iv;
              params[`codeHash${index}`] = this.cipher.hash(row.normalized);
              params[`keyVersion${index}`] = encrypted.keyVersion;
              params[`costPrice${index}`] = cost;
              params[`expiryDate${index}`] = expiry ? new Date(`${expiry}T00:00:00.000Z`) : null;
              params[`vendorId${index}`] = input.vendorId ?? null;
              params[`batchId${index}`] = batchId;
              params[`addedAt${index}`] = now;
              params[`importLine${index}`] = row.line;
              return `(@id${index}, @productId${index}, @codeCipher${index}, @codeIv${index}, @codeHash${index}, @keyVersion${index}, @costPrice${index}, @expiryDate${index}, @vendorId${index}, @batchId${index}, N'InStock', @addedAt${index}, @importLine${index})`;
            });
            await tx.exec(
              `INSERT INTO pins (id, product_id, code_cipher, code_iv, code_hash, key_version, cost_price, expiry_date, vendor_id, purchase_batch_id, status, added_at, import_line_number)
           VALUES ${values.join(', ')}`,
              params,
            );
          }
          const categoryId = await ensureCashCategory(tx, 'expense.stock', 'expense');
          const transactionId = await postCashEntry(tx, {
            currency: 'USD',
            type: 'expense',
            amount: toStorageString(totalCost),
            date: now,
            categoryId,
            sourceKind: 'StockPurchase',
            sourceId: batchId,
            operationId,
            effectKey: 'stock-purchase',
            profitEligible: true,
          });
          await tx.exec(`UPDATE purchase_batches SET transaction_id=@transactionId WHERE id=@id`, {
            transactionId,
            id: batchId,
          });
          await appendAudit(tx, {
            action: AuditAction.PinImport,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: { count: valid.length, duplicates: classified.summary.duplicates },
            createdAt: now,
          });
          return {
            ...classified.summary,
            batchId,
            productId: input.productId,
            defaultCost: input.defaultCost ?? null,
            imported: insertedPins,
            rejected: rejectedPins,
            removedDuplicatesCount: rejectedPins.filter((r) => r.canRestore).length,
            totalCostUsd: toStorageString(totalCost),
          };
  }

  async revertBatch(
    input: { batchId: string; productId: string },
    actor: { userId: string; ipAddress: string | null },
  ) {
    const operationId = `stock-revert-${input.batchId}`;
    return this.db.transaction((tx) =>
      runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'InventoryBatchRevert',
          canonicalPayload: input,
        },
        async () => {
          const batch = await tx.one<{ id: string; transactionId: string | null }>(
            `SELECT batch.id, batch.transaction_id AS transactionId
             FROM purchase_batches batch WITH (UPDLOCK, HOLDLOCK)
             WHERE batch.id = @batchId
               AND EXISTS (
                 SELECT 1 FROM pins matching WITH (UPDLOCK, HOLDLOCK)
                 WHERE matching.purchase_batch_id = batch.id AND matching.product_id = @productId
               )
               AND NOT EXISTS (
                 SELECT 1 FROM pins mismatched WITH (UPDLOCK, HOLDLOCK)
                 WHERE mismatched.purchase_batch_id = batch.id AND mismatched.product_id <> @productId
               )`,
            { batchId: input.batchId, productId: input.productId },
          );
          if (!batch) throw new DomainError(ErrorCode.NOT_FOUND, 'Batch not found', 404);

          const soldPins = await tx.query<{ id: string }>(
            `SELECT id FROM pins
             WHERE purchase_batch_id = @batchId AND product_id = @productId
               AND (sold_at IS NOT NULL OR sold_order_id IS NOT NULL OR status = N'Sold')`,
            { batchId: input.batchId, productId: input.productId },
          );
          if (soldPins.length > 0) {
            throw new DomainError(
              ErrorCode.CONFLICT,
              'Cannot revert batch because some cards have already been sold',
              409,
            );
          }

          const deleted = await tx.exec(
            `DELETE FROM pins
             WHERE purchase_batch_id = @batchId AND product_id = @productId AND status = N'InStock'`,
            { batchId: input.batchId, productId: input.productId },
          );

          if (batch.transactionId) {
            await reverseCashEntry(
              tx,
              batch.transactionId,
              operationId,
              'stock-purchase-reversal',
              new Date(),
            );
          }

          await tx.exec(`DELETE FROM purchase_batches WHERE id = @batchId`, {
            batchId: input.batchId,
          });

          await appendAudit(tx, {
            action: AuditAction.PinRemove,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: { batchId: input.batchId, revertedCount: deleted },
          });

          return { revertedCount: deleted };
        },
      ),
    );
  }

  async restoreRemoved(
    input: { productId: string; codes: string[]; costPrice?: string | null },
    actor: { userId: string; ipAddress: string | null },
  ) {
    if (!input.codes.length) return { restoredCount: 0 };
    return this.db.transaction(async (tx) => {
      const hashes = input.codes.map((c) => this.cipher.hash(normalizePinCode(c, true)));
      let restoredCount = 0;
      for (const hashChunk of chunks(hashes, LOOKUP_CHUNK_SIZE)) {
        const list = inList('hash', hashChunk);
        const updateParams: Record<string, string | null> = {
          ...list.params,
          productId: input.productId,
          costPrice: input.costPrice ? toStorageString(parseMoney(input.costPrice)) : null,
        };
        const res = await tx.exec(
          `UPDATE pins
           SET status = N'InStock', removed_at = NULL,
               cost_price = COALESCE(@costPrice, cost_price)
           WHERE code_hash IN (${list.clause}) AND status = N'Removed' AND product_id = @productId`,
          updateParams,
        );
        restoredCount += res;
      }

      await appendAudit(tx, {
        action: AuditAction.PinImport,
        userId: actor.userId,
        ipAddress: actor.ipAddress,
        metadata: { restoredCount, productId: input.productId },
      });

      return { restoredCount };
    });
  }

  async stockTree() {
    return this.db
      .query<{ productId: string; status: string; count: number; value: string | null }>(
        `SELECT product_id AS productId, status, COUNT(*) AS count, CONVERT(varchar(40), SUM(cost_price)) AS value
       FROM pins
       WHERE removed_at IS NULL AND status IN (N'InStock', N'Returned')
       GROUP BY product_id, status`,
      )
      .then((rows) => rows.map((row) => ({ ...row, value: row.value ?? '0.0000' })));
  }

  async listPins(query: {
    productId: string;
    status?: string;
    search?: string;
    warningDays: number;
    page: number;
    pageSize: number;
    sort?: string;
  }) {
    const page = Math.max(1, Math.floor(query.page));
    const pageSize = Math.min(100, Math.max(1, Math.floor(query.pageSize)));
    const offset = (page - 1) * pageSize;
    const sort = orderBy(query.sort);
    const search = query.search?.trim();
    // 'InStock' is the available-stock filter: returned codes are back in
    // stock and sellable, so they count and list as available — the same
    // status set the catalog tree and stock summary use. (The Stock page
    // tile count reads this filter; it used to miss every Returned pin
    // the list below showed.)
    const statusFilter =
      query.status === 'InStock'
        ? `status IN (N'InStock', N'Returned')`
        : query.status
          ? `status = @status`
          : `1 = 1`;

    if (!search) {
      const [total, pins] = await Promise.all([
        this.db.one<{ total: number }>(
          `SELECT COUNT(*) AS total
           FROM pins
           WHERE product_id = @productId AND (${statusFilter})`,
          { productId: query.productId, status: query.status ?? null },
        ),
        this.db.query<PinRow>(
          `SELECT ${PIN_COLUMNS}
           FROM pins
           WHERE product_id = @productId AND (${statusFilter})
           ORDER BY ${sort}
           OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`,
          { productId: query.productId, status: query.status ?? null, offset, pageSize },
        ),
      ]);
      return {
        rows: this.mapPins(pins, query.warningDays),
        total: total?.total ?? 0,
        page,
        pageSize,
      };
    }

    const pins = await this.db.query<PinRow>(
      `SELECT ${PIN_COLUMNS}
       FROM pins
       WHERE product_id = @productId AND (${statusFilter})
       ORDER BY ${sort}`,
      { productId: query.productId, status: query.status ?? null },
    );
    const mapped = this.mapPins(pins, query.warningDays);
    const exact = this.cipher.hash(normalizePinCode(search));
    const needle = search.toLowerCase();
    const filtered = mapped.filter(
      (pin) =>
        this.cipher.hash(normalizePinCode(pin.code)) === exact ||
        pin.code.toLowerCase().includes(needle) ||
        pin.masked.toLowerCase().includes(needle),
    );
    return {
      rows: filtered.slice(offset, offset + pageSize),
      total: filtered.length,
      page,
      pageSize,
    };
  }

  async reveal(ids: string[], actor: { userId: string; ipAddress: string | null }) {
    const pins = await this.pinsByIds(ids, true);
    await appendAudit(this.db, {
      action: AuditAction.PinReveal,
      userId: actor.userId,
      ipAddress: actor.ipAddress,
      metadata: { count: pins.length },
    });
    return pins.map((pin) => ({
      id: pin.id,
      code: this.cipher.decrypt(pin.codeCipher, pin.codeIv),
    }));
  }

  async download(
    ids: string[],
    actor: { userId: string; ipAddress: string | null },
  ): Promise<string> {
    const pins = await this.pinsByIds(ids, true);
    await appendAudit(this.db, {
      action: AuditAction.PinExport,
      userId: actor.userId,
      ipAddress: actor.ipAddress,
      metadata: { count: pins.length },
    });
    return pins.map((pin) => this.cipher.decrypt(pin.codeCipher, pin.codeIv)).join('\n');
  }

  async remove(ids: string[], actor: { userId: string; ipAddress: string | null }) {
    const pins = await this.pinsByIds(ids, false);
    const blocked = pins.some((pin) => pin.status !== 'InStock' && pin.status !== 'Returned');
    if (blocked) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
        { path: 'ids', code: 'not_removable' },
      ]);
    }
    const list = inList('id', ids);
    await this.db.exec(
      `UPDATE pins SET status = N'Removed', removed_at = SYSUTCDATETIME()
       WHERE id IN (${list.clause}) AND status IN (N'InStock', N'Returned')`,
      list.params,
    );
    await appendAudit(this.db, {
      action: AuditAction.PinRemove,
      userId: actor.userId,
      ipAddress: actor.ipAddress,
      metadata: { count: ids.length },
    });
  }

  async removeByCount(
    input: { productId: string; count: number; operationId: string },
    actor: { userId: string; ipAddress: string | null },
  ): Promise<string> {
    return this.db.transaction(async (tx) => {
      const result = await runFinancialOperation(
        tx,
        {
          operationId: input.operationId,
          kind: 'StockRemove',
          canonicalPayload: { productId: input.productId, count: input.count },
        },
        async () => {
          const pins = await tx.query<PinRow>(
            `SELECT TOP (@count) ${PIN_COLUMNS}
         FROM pins WITH (UPDLOCK, ROWLOCK)
         WHERE product_id = @productId AND status = N'InStock' AND removed_at IS NULL
         ORDER BY added_at ASC, id ASC`,
            { productId: input.productId, count: input.count },
          );
          if (pins.length !== input.count) {
            throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
              { path: 'count', code: 'exceeds_available' },
            ]);
          }
          const list = inList(
            'id',
            pins.map((pin) => pin.id),
          );
          await tx.exec(
            `UPDATE pins SET status = N'Removed', removed_at = SYSUTCDATETIME()
         WHERE id IN (${list.clause}) AND status = N'InStock' AND removed_at IS NULL`,
            list.params,
          );
          await appendAudit(tx, {
            action: AuditAction.PinRemove,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: { count: pins.length },
          });
          await appendAudit(tx, {
            action: AuditAction.PinExport,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: { count: pins.length },
          });
          // Persist only identifiers; codes stay encrypted in the stock rows on retries.
          return { ids: pins.map((pin) => pin.id) };
        },
      );
      const list = inList('id', result.ids);
      const pins = await tx.query<PinRow>(
        `SELECT ${PIN_COLUMNS} FROM pins WHERE id IN (${list.clause})`,
        list.params,
      );
      const byId = new Map(pins.map((pin) => [pin.id.toLowerCase(), pin]));
      return result.ids
        .map((id) => {
          const pin = byId.get(id.toLowerCase());
          if (!pin) throw new DomainError(ErrorCode.NOT_FOUND, 'Removed card not found', 404);
          return this.cipher.decrypt(pin.codeCipher, pin.codeIv);
        })
        .join('\n');
    });
  }

  private async pinsByIds(ids: string[], onlyActive: boolean): Promise<PinRow[]> {
    if (ids.length === 0) return [];
    const list = inList('id', ids);
    return this.db.query<PinRow>(
      `SELECT ${PIN_COLUMNS} FROM pins WHERE id IN (${list.clause}) ${onlyActive ? 'AND removed_at IS NULL' : ''}`,
      list.params,
    );
  }

  private mapPins(pins: PinRow[], warningDays: number): PinListRow[] {
    const now = new Date();
    return pins.map((pin) => {
      const code = this.cipher.decrypt(pin.codeCipher, pin.codeIv);
      const expiry = pin.expiryDate ? pin.expiryDate.toISOString().slice(0, 10) : null;
      return {
        id: pin.id,
        masked: maskPinCode(code),
        code,
        costPrice: pin.costPrice,
        status: pin.status,
        wasReturned: pin.wasReturned,
        expiryDate: expiry,
        expiryState: pinExpiryState(expiry, now, warningDays),
        addedAt: pin.addedAt.toISOString(),
        vendorId: pin.vendorId,
      };
    });
  }

  private async classify(
    rows: ImportRowInput[],
    caseSensitive: boolean,
    db: Sql = this.db,
    poolExemptHashes?: Set<string>,
  ) {
    const keys = rows
      .map((row) => normalizePinCode(row.code, caseSensitive))
      .filter((code) => code.length > 0)
      .map((code) => this.cipher.hash(code));
    const existing: { codeHash: string; status: string }[] = [];
    for (const keyChunk of chunks(keys, LOOKUP_CHUNK_SIZE)) {
      const list = inList('hash', keyChunk);
      existing.push(
        ...(await db.query<{ codeHash: string; status: string }>(
          `SELECT code_hash AS codeHash, status FROM pins WHERE code_hash IN (${list.clause})`,
          list.params,
        )),
      );
    }
    // Task 7 §17.5: codes sitting in the cancelled-order pool (InAir) count
    // as duplicates with reason 'awaiting_export' — unless this import IS
    // the export claiming them (its own selection is exempt).
    const poolHashes = new Set<string>();
    for (const keyChunk of chunks(keys, LOOKUP_CHUNK_SIZE)) {
      const list = inList('hash', keyChunk);
      const found = await db.query<{ codeHash: string }>(
        `SELECT code_hash AS codeHash FROM cancelled_order_codes WHERE status = N'InAir' AND code_hash IN (${list.clause})`,
        list.params,
      );
      for (const row of found) {
        if (!poolExemptHashes?.has(row.codeHash.toLowerCase())) poolHashes.add(row.codeHash);
      }
    }
    const existingStatusMap = new Map(existing.map((pin) => [pin.codeHash, pin.status]));
    const classified = classifyImportRows(rows, {
      caseSensitive,
      existingKeys: new Set([...existing.map((pin) => pin.codeHash), ...poolHashes]),
      keyOf: (normalized) => this.cipher.hash(normalized),
    });
    for (const row of classified) {
      if (row.state === 'duplicate' && row.normalized) {
        const h = this.cipher.hash(row.normalized);
        const st = existingStatusMap.get(h);
        if (poolHashes.has(h)) {
          row.reason = 'awaiting_export';
        } else if (st === 'Removed') {
          row.reason = 'already_removed';
        } else if (st === 'Sold') {
          row.reason = 'already_sold';
        } else if (st === 'InStock') {
          row.reason = 'duplicate_in_stock';
        } else {
          row.reason = 'batch_duplicate';
        }
      }
    }
    const summary = {
      valid: classified.filter((row) => row.state === 'valid').length,
      duplicates: classified.filter((row) => row.state === 'duplicate').length,
      invalid: classified.filter((row) => row.state === 'invalid').length,
    };
    return {
      summary,
      full: classified,
      rows: classified.map((row) => ({
        line: row.line,
        masked: row.normalized ? maskPinCode(row.normalized) : '',
        cost: row.cost,
        expiry: row.expiry,
        state: row.state,
        reason: row.reason,
      })),
    };
  }
}

function orderBy(sort: string | undefined): string {
  if (sort === 'cost') return 'cost_price ASC, added_at DESC, id DESC';
  if (sort === 'costDesc') return 'cost_price DESC, added_at DESC, id DESC';
  if (sort === 'status') return 'status ASC, added_at DESC, id DESC';
  if (sort === 'oldest') return 'added_at ASC, id ASC';
  return 'added_at DESC, id DESC';
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}
