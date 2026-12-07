import { createHash, randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import {
  AuditAction,
  ErrorCode,
  calculateProfit,
  maskPinCode,
  normalizePinCode,
  parseMoney,
  pinExpiryState,
  selectPins,
  toStorageString,
  type SelectablePin,
  type OrderDraftV2,
  type OrderQuoteDto,
  type OrderQuoteLineDto,
  type OrderCreateResultDto,
  type Actor,
  type FulfillmentKind,
  nativeCostUsd,
  saleTotal,
  allocateLineTotals,
  moneyStringSchema,
} from '../../shared';
import { Database, inList, isUniqueViolation, type Sql, type SqlValue } from '../../db/database';
import { appendAudit } from '../audit/infrastructure/append-audit';
import { PinCipher } from '../inventory/infrastructure/pin-cipher';
import { DomainError } from '../../shared-kernel/domain-error';
import type { WalletService } from '../wallets/wallet.service';
import { recordOrderReceipt } from './order-settlement';
import {
  editOrder,
  previewOrderEdit,
  loadOrderEditState,
  orderEditToken,
} from './order-adjustments';
import type { OrderEditInput } from '../../shared/order-edit';
import { orderPaymentRefundsSql } from './order-payment-balances';
import {
  gearUpSubcategoryId,
  type BotStockService,
  type SharedStockQuote,
} from '../bot/bot-stock.service';
import type { InventoryService } from '../inventory/inventory.service';
import {
  runFinancialOperation,
  postCashEntry,
  ensureCashCategory,
  reverseCashEntry,
} from '../finance/financial-postings';

type OrderRow = {
  id: string;
  number: number;
  date: Date;
  contactId: string | null;
  customerName: string | null;
  saleCurrency: 'USD' | 'EGP';
  accountingVersion: number;
  sellingRateSnapshot: string | null;
  usdListTotal: string | null;
  costUsdSnapshot: string | null;
  totalSellPrice: string;
  paidAmount: string;
  refundedAmount: string;
  status: string;
  notes: string | null;
};

type LineRow = {
  id: string;
  productId: string | null;
  gameId: string | null;
  gameNameAr: string | null;
  gameNameEn: string | null;
  subcategoryNameAr: string | null;
  subcategoryNameEn: string | null;
  productNameAr: string | null;
  productNameEn: string | null;
  source: string;
  quantity: number;
  returnedQuantity: number;
  unitCost: string;
  vendorName: string | null;
  externalCodesCipher: string | null;
  externalCodesIv: string | null;
  sortOrder: number;
  purchaseAssetSnapshot: string;
  nativeUnitCostSnapshot: string | null;
  nativeUnitsTotal: string;
  usdPerUnitSnapshot: string | null;
  lineCostUsdSnapshot: string | null;
  sellUnitUsdSnapshot: string | null;
  sellTotalSnapshot: string | null;
  gameNameSnapshot: string | null;
  subcategoryNameSnapshot: string | null;
  productNameSnapshot: string | null;
  fulfillmentKindSnapshot: string;
};

type LinkRow = {
  id: string;
  orderLineId: string;
  pinId: string;
  costSnapshot: string;
  returnedAt: Date | null;
  codeCipher: string;
  codeIv: string;
  wasReturned: boolean;
  status: string;
};

type PagedPinRow = LinkRow & {
  productId: string;
  gameId: string;
  gameNameAr: string;
  gameNameEn: string;
  subcategoryNameAr: string;
  subcategoryNameEn: string;
  productNameAr: string;
  productNameEn: string;
};

function allocateProportionalTotal(
  total: string,
  lines: { unitSellUsd: string; quantity: number }[],
  decimalPlaces: number,
): string[] {
  const weights = lines.map((line) => new Decimal(line.unitSellUsd).times(line.quantity));
  const basis = weights.reduce((sum, value) => sum.plus(value), new Decimal(0));
  let remaining = new Decimal(total);
  return lines.map((_, index) => {
    const value =
      index === lines.length - 1
        ? remaining
        : Decimal.min(
            remaining,
            new Decimal(total)
              .times(weights[index]!)
              .div(basis)
              .toDecimalPlaces(decimalPlaces, Decimal.ROUND_HALF_UP),
          );
    remaining = remaining.minus(value);
    return value.toFixed(decimalPlaces);
  });
}

export class OrdersService {
  constructor(
    private readonly db: Database,
    private readonly cipher: PinCipher,
    private readonly wallets: WalletService,
    private readonly stock: BotStockService | null = null,
    private readonly inventory: InventoryService | null = null,
  ) {}

  async preview(draft: OrderDraftV2): Promise<OrderQuoteDto> {
    const { sharedStock: _sharedStock, ...quote } = await this.quote(draft);
    return quote;
  }

  previewEdit(id: string, input: OrderEditInput) {
    return previewOrderEdit(this.db, id, input);
  }
  edit(id: string, input: OrderEditInput, actor: Actor) {
    return editOrder(this.db, this.wallets, this.cipher, id, input, actor);
  }
  editing(id: string) {
    return this.db.transaction(async (tx) => {
      const state = await loadOrderEditState(tx, id, true);
      return { ...state, expectedStateToken: orderEditToken(state) };
    });
  }

  async quote(
    draft: OrderDraftV2,
    sql?: Sql,
  ): Promise<
    OrderQuoteDto & {
      sellingRateSnapshot: string | null;
      sharedStock: Record<string, SharedStockQuote>;
    }
  > {
    const db = sql ?? this.db;
    const now = new Date();

    if (!draft.lines || draft.lines.length === 0) {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Order must contain at least one line',
        400,
      );
    }

    // Task 7: an order is either all-catalog or all-"Others" (one-off) —
    // never mixed. The web/API contracts reject mixed drafts too; this is
    // the service-level enforcement for every quote/create path.
    const hasOneOffLines = draft.lines.some((line) => line.source === 'OneOff');
    const hasCatalogLines = draft.lines.some((line) => line.source !== 'OneOff');
    if (hasOneOffLines && hasCatalogLines) {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Catalog products and Others products cannot be mixed in one order',
        400,
      );
    }
    const catalogDraftLines = draft.lines.filter((line) => line.source !== 'OneOff');

    // 1. Fetch all products and their subcategories and games
    const productIds = catalogDraftLines.map((l) => l.productId);
    if (new Set(productIds.map((id) => id.toLowerCase())).size !== productIds.length)
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Duplicate product lines are not allowed',
        400,
      );
    const idParams = inList('pid', productIds);
    const products = await db.query<{
      productId: string;
      productNameAr: string;
      productNameEn: string;
      subcategoryId: string;
      defaultSellPrice: string | null;
      purchasePrice: string | null;
      pricingVersion: number;
      productActive: boolean;
      productArchivedAt: Date | null;
      gameId: string;
      gameNameAr: string;
      gameNameEn: string;
      gameActive: boolean;
      gameArchivedAt: Date | null;
      subcategoryNameAr: string;
      subcategoryNameEn: string;
      fulfillmentKind: 'Cards' | 'TopUp';
      purchaseAsset: 'USD' | 'HUAWEI' | 'CNY';
      subcategoryActive: boolean;
      subcategoryArchivedAt: Date | null;
    }>(
      `SELECT CONVERT(varchar(40), p.id) AS productId, p.name_ar AS productNameAr, p.name_en AS productNameEn,
              CONVERT(varchar(40), p.subcategory_id) AS subcategoryId,
              CONVERT(varchar(40), p.default_sell_price) AS defaultSellPrice,
              CONVERT(varchar(40), p.purchase_price) AS purchasePrice,
              p.pricing_version AS pricingVersion,
              p.active AS productActive, p.archived_at AS productArchivedAt,
              CONVERT(varchar(40), s.game_id) AS gameId, s.name_ar AS subcategoryNameAr, s.name_en AS subcategoryNameEn,
              s.fulfillment_kind AS fulfillmentKind, s.purchase_asset AS purchaseAsset,
              s.active AS subcategoryActive, s.archived_at AS subcategoryArchivedAt,
              g.name_ar AS gameNameAr, g.name_en AS gameNameEn,
              g.active AS gameActive, g.archived_at AS gameArchivedAt
       FROM products p ${sql ? 'WITH (HOLDLOCK)' : ''}
       JOIN subcategories s ${sql ? 'WITH (HOLDLOCK)' : ''} ON s.id = p.subcategory_id
       JOIN games g ${sql ? 'WITH (HOLDLOCK)' : ''} ON g.id = s.game_id
       WHERE p.id IN (${idParams.clause})`,
      idParams.params,
    );

    const productMap = new Map<string, (typeof products)[0]>();
    const sharedStock: Record<string, SharedStockQuote> = {};
    for (const p of products) {
      productMap.set(String(p.productId).toLowerCase(), p);
    }

    for (const line of catalogDraftLines) {
      const p = productMap.get(String(line.productId).toLowerCase());
      if (!p) {
        throw new DomainError(ErrorCode.NOT_FOUND, `Product not found: ${line.productId}`, 404);
      }
      if (p.fulfillmentKind === 'Cards' && p.purchaseAsset !== 'USD') {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'Codes must use USD (Visa); Huawei points and CNY are only available for TopUp. Correct the subcategory before creating a new order.',
          400,
        );
      }
      if (p.subcategoryId.toLowerCase() === gearUpSubcategoryId) {
        if (line.source !== 'Stock')
          throw new DomainError(
            ErrorCode.VALIDATION_ERROR,
            'GearUp manual sales must use shared bot stock',
            400,
          );
        if (!this.stock)
          throw new DomainError(ErrorCode.CONFLICT, 'Shared bot stock is not configured', 409);
        const live = await this.stock.quote(line.productId, line.quantity, line.strategy);
        sharedStock[line.productId.toLowerCase()] = live;
        p.defaultSellPrice = live.priceUsd;
        p.pricingVersion = live.packageVersion;
        p.productActive = live.active;
        p.productArchivedAt = null;
      }
      if (!p.productActive || p.productArchivedAt !== null) {
        throw new DomainError(ErrorCode.VALIDATION_ERROR, `Product is archived or inactive`, 400);
      }
      if (!p.subcategoryActive || p.subcategoryArchivedAt !== null) {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          `Subcategory is archived or inactive`,
          400,
        );
      }
      if (!p.gameActive || p.gameArchivedAt !== null) {
        throw new DomainError(ErrorCode.VALIDATION_ERROR, `Game is archived or inactive`, 400);
      }
    }

    const subcategoryIds = new Set(products.map((p) => String(p.subcategoryId).toLowerCase()));
    if (products.length > 0 && subcategoryIds.size !== 1) {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'All products in an order must belong to the same subcategory',
        400,
      );
    }

    const subcategory = products[0]!;

    // 2. Resolve selling rate if EGP
    let sellingRateSnapshot: string | null = null;
    const isGearUp =
      products.length > 0 && subcategory.subcategoryId.toLowerCase() === gearUpSubcategoryId;
    // A one-off line sold in EGP also needs the selling rate, even when the
    // order itself is priced in USD (mixed sale currencies per line).
    const anyOneOffEgpSale = draft.lines.some(
      (line) => line.source === 'OneOff' && line.sellCurrency === 'EGP',
    );
    if ((draft.saleCurrency === 'EGP' && !isGearUp) || anyOneOffEgpSale) {
      const exchangeRow = await db.one<{ egpPerUsd: string | null }>(
        `SELECT CONVERT(varchar(40), egp_per_usd) AS egpPerUsd FROM exchange_settings WHERE singleton_key = N'singleton'`,
      );
      if (!exchangeRow || !exchangeRow.egpPerUsd) {
        throw new DomainError(
          ErrorCode.RATE_NOT_CONFIGURED,
          'EGP selling rate not configured',
          409,
        );
      }
      sellingRateSnapshot = exchangeRow.egpPerUsd;
    }

    // 3. Resolve wallet rates for HUAWEI/CNY if needed
    const walletRates = new Map<string, { rate: string; balance: string }>();
    const assetsNeeded = new Set<string>();
    for (const line of draft.lines) {
      if (line.source === 'OneOff') {
        // One-off lines carry their own purchase asset (no subcategory).
        if (line.purchaseAsset === 'HUAWEI' || line.purchaseAsset === 'CNY') {
          assetsNeeded.add(line.purchaseAsset);
        }
      } else if (line.source === 'TopUp' || line.source === 'External') {
        if (subcategory.purchaseAsset === 'HUAWEI' || subcategory.purchaseAsset === 'CNY') {
          assetsNeeded.add(subcategory.purchaseAsset);
        }
      }
    }

    for (const asset of assetsNeeded) {
      const walletRow = await db.one<{ usdPerUnit: string | null; balance: string }>(
        `SELECT CONVERT(varchar(40), usd_per_unit) AS usdPerUnit,
                CONVERT(varchar(40), balance) AS balance FROM wallets WHERE asset = @asset`,
        { asset },
      );
      if (!walletRow || !walletRow.usdPerUnit) {
        throw new DomainError(
          ErrorCode.RATE_NOT_CONFIGURED,
          `Wallet rate for ${asset} is not configured`,
          409,
        );
      }
      walletRates.set(asset, { rate: walletRow.usdPerUnit, balance: walletRow.balance });
    }

    // 4. Line-by-line processing
    let needsReturnedConfirm = false;
    let needsExpiredConfirm = false;
    const quoteLines: OrderQuoteLineDto[] = [];
    const sellLines: { unitSellUsd: string; quantity: number }[] = [];

    for (const line of draft.lines) {
      if (line.source === 'OneOff') {
        // Task 7 one-off ("Others") line: no catalog product, no subcategory.
        // Cards one-offs are stored as External, TopUp one-offs as TopUp.
        const storedSource = line.fulfillmentKind === 'Cards' ? 'External' : 'TopUp';
        if (line.fulfillmentKind === 'Cards' && line.purchaseAsset !== 'USD') {
          throw new DomainError(
            ErrorCode.VALIDATION_ERROR,
            'Others card orders can only be purchased in USD',
            400,
          );
        }
        let sellUnitUsd: string;
        if (line.sellCurrency === 'USD') {
          sellUnitUsd = new Decimal(line.sellUnit).toFixed(4);
        } else {
          if (!sellingRateSnapshot) {
            throw new DomainError(
              ErrorCode.RATE_NOT_CONFIGURED,
              'EGP selling rate not configured',
              409,
            );
          }
          sellUnitUsd = new Decimal(line.sellUnit).div(sellingRateSnapshot).toFixed(4);
        }
        sellLines.push({ unitSellUsd: sellUnitUsd, quantity: line.quantity });
        const nativeUnitsTotal =
          line.nativeTotalCost !== undefined
            ? new Decimal(line.nativeTotalCost).toFixed(4)
            : new Decimal(line.nativeUnitCost).times(line.quantity).toFixed(4);
        let usdPerUnitSnapshot: string;
        let lineCostUsd: string;
        if (line.purchaseAsset === 'USD') {
          usdPerUnitSnapshot = '1.000000000000';
          lineCostUsd = nativeUnitsTotal;
        } else {
          usdPerUnitSnapshot = walletRates.get(line.purchaseAsset)!.rate;
          lineCostUsd =
            storedSource === 'TopUp'
              ? new Decimal(nativeUnitsTotal)
                  .times(usdPerUnitSnapshot)
                  .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
                  .toFixed(4)
              : nativeCostUsd(line.nativeUnitCost, line.quantity, usdPerUnitSnapshot);
        }
        quoteLines.push({
          productId: null,
          name: line.name,
          oneOff: true,
          source: storedSource,
          quantity: line.quantity,
          purchaseAsset: line.purchaseAsset,
          nativeUnitsTotal,
          usdPerUnitSnapshot,
          lineCostUsd,
          sellUnitUsd,
          sellTotalUsd: '0.0000',
          sellTotal: '0.00',
        });
        continue;
      }
      const p = productMap.get(line.productId.toLowerCase())!;
      const sellingPrice =
        line.source === 'External' ? (line.sellUnitUsd ?? p.defaultSellPrice) : p.defaultSellPrice;
      if (
        !sellingPrice ||
        !moneyStringSchema.safeParse(sellingPrice).success ||
        new Decimal(sellingPrice).lte(0)
      ) {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          `Product selling price not configured for ${p.productNameEn}`,
          400,
        );
      }
      const sellUnitUsd = new Decimal(sellingPrice).toFixed(4);
      sellLines.push({ unitSellUsd: sellUnitUsd, quantity: line.quantity });

      if (line.source === 'TopUp') {
        if (subcategory.fulfillmentKind !== 'TopUp') {
          throw new DomainError(
            ErrorCode.VALIDATION_ERROR,
            'TopUp source requires TopUp subcategory',
            400,
          );
        }
        if (!p.purchasePrice) {
          throw new DomainError(
            ErrorCode.VALIDATION_ERROR,
            `Purchase price required for TopUp product ${p.productNameEn}`,
            400,
          );
        }
        const nativeUnitPrice = p.purchasePrice;
        const nativeUnitsTotal =
          line.nativeTotalCost !== undefined
            ? new Decimal(line.nativeTotalCost).toFixed(4)
            : new Decimal(nativeUnitPrice).times(line.quantity).toFixed(4);

        let usdPerUnitSnapshot: string;
        let lineCostUsd: string;
        if (subcategory.purchaseAsset === 'USD') {
          usdPerUnitSnapshot = '1.000000000000';
          lineCostUsd = nativeUnitsTotal;
        } else {
          usdPerUnitSnapshot = walletRates.get(subcategory.purchaseAsset)!.rate;
          lineCostUsd = new Decimal(nativeUnitsTotal)
            .times(usdPerUnitSnapshot)
            .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
            .toFixed(4);
        }

        quoteLines.push({
          productId: line.productId,
          name: null,
          oneOff: false,
          source: 'TopUp',
          quantity: line.quantity,
          purchaseAsset: subcategory.purchaseAsset,
          nativeUnitsTotal,
          usdPerUnitSnapshot,
          lineCostUsd,
          sellUnitUsd,
          sellTotalUsd: '0.0000',
          sellTotal: '0.00',
        });
      } else if (line.source === 'External') {
        if (subcategory.fulfillmentKind !== 'Cards') {
          throw new DomainError(
            ErrorCode.VALIDATION_ERROR,
            'External source requires Cards subcategory',
            400,
          );
        }
        const nativeUnitPrice = line.nativeUnitCost ?? p.purchasePrice;
        if (!nativeUnitPrice) {
          throw new DomainError(
            ErrorCode.VALIDATION_ERROR,
            `Native unit cost is required for External product ${p.productNameEn}`,
            400,
          );
        }
        const nativeUnitsTotal = new Decimal(nativeUnitPrice).times(line.quantity).toFixed(4);

        let usdPerUnitSnapshot: string;
        let lineCostUsd: string;
        if (subcategory.purchaseAsset === 'USD') {
          usdPerUnitSnapshot = '1.000000000000';
          lineCostUsd = nativeUnitsTotal;
        } else {
          usdPerUnitSnapshot = walletRates.get(subcategory.purchaseAsset)!.rate;
          lineCostUsd = nativeCostUsd(nativeUnitPrice, line.quantity, usdPerUnitSnapshot);
        }

        quoteLines.push({
          productId: line.productId,
          name: null,
          oneOff: false,
          source: 'External',
          quantity: line.quantity,
          purchaseAsset: subcategory.purchaseAsset,
          nativeUnitsTotal,
          usdPerUnitSnapshot,
          lineCostUsd,
          sellUnitUsd,
          sellTotalUsd: '0.0000',
          sellTotal: '0.00',
        });
      } else if (line.source === 'Stock') {
        const live = sharedStock[line.productId.toLowerCase()];
        if (live) {
          quoteLines.push({
            productId: line.productId,
            name: null,
            oneOff: false,
            source: 'Stock',
            quantity: line.quantity,
            purchaseAsset: 'USD',
            nativeUnitsTotal: '0.0000',
            usdPerUnitSnapshot: '1.000000000000',
            lineCostUsd: live.costUsd,
            sellUnitUsd,
            sellTotalUsd: '0.0000',
            sellTotal: '0.00',
            pins: live.pinIds,
          });
          continue;
        }
        if (subcategory.fulfillmentKind !== 'Cards') {
          throw new DomainError(
            ErrorCode.VALIDATION_ERROR,
            'Stock source requires Cards subcategory',
            400,
          );
        }

        const availablePins = await db.query<{
          id: string;
          cost: string;
          addedAt: Date;
          expiryDate: Date | null;
          wasReturned: boolean;
          importLine: number | null;
        }>(
          `SELECT id, CONVERT(varchar(40), cost_price) AS cost, added_at AS addedAt,
                  expiry_date AS expiryDate, was_returned AS wasReturned, import_line_number AS importLine
           FROM pins ${sql ? 'WITH (UPDLOCK, ROWLOCK)' : ''}
           WHERE product_id = @productId AND removed_at IS NULL AND status IN (N'InStock', N'Returned')
           ORDER BY id`,
          { productId: line.productId },
        );

        const selectable: SelectablePin[] = availablePins.map((pin) => ({
          id: pin.id.toLowerCase(),
          cost: pin.cost,
          addedAt: pin.addedAt.toISOString(),
          expiryDate: pin.expiryDate ? pin.expiryDate.toISOString().slice(0, 10) : null,
          wasReturned: Boolean(pin.wasReturned),
          importLine: pin.importLine ?? undefined,
        }));

        let chosen: SelectablePin[];
        try {
          chosen = selectPins(selectable, line.quantity, line.strategy, []);
        } catch (error) {
          const message = error instanceof Error ? error.message : '';
          if (message === 'INSUFFICIENT_STOCK' || message === 'INVALID_QUANTITY') {
            throw new DomainError(ErrorCode.INSUFFICIENT_STOCK, 'Not enough stock', 409);
          }
          throw new DomainError(ErrorCode.PIN_NOT_AVAILABLE, 'Pin is not available', 409);
        }

        for (const pin of chosen) {
          if (pin.wasReturned) needsReturnedConfirm = true;
          const expiryState = pinExpiryState(pin.expiryDate, now, draft.warningDays);
          if (expiryState === 'expired') needsExpiredConfirm = true;
        }

        const lineCostUsd = chosen
          .reduce((sum, pin) => sum.plus(new Decimal(pin.cost)), new Decimal(0))
          .toFixed(4);

        quoteLines.push({
          productId: line.productId,
          name: null,
          oneOff: false,
          source: 'Stock',
          quantity: line.quantity,
          purchaseAsset: 'USD',
          nativeUnitsTotal: '0.0000',
          usdPerUnitSnapshot: '1.000000000000',
          lineCostUsd,
          sellUnitUsd,
          sellTotalUsd: '0.0000',
          sellTotal: '0.00',
          pins: chosen.map((p) => p.id),
        });
      }
    }

    // 5. Compute totals and line allocations
    for (const line of quoteLines) {
      if (line.purchaseAsset === 'HUAWEI' && !new Decimal(line.nativeUnitsTotal).isInteger())
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'Huawei prices must consume whole points',
          400,
        );
      if (
        !moneyStringSchema.safeParse(line.nativeUnitsTotal).success ||
        !moneyStringSchema.safeParse(line.lineCostUsd).success
      )
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'Order cost exceeds supported range',
          400,
        );
    }
    for (const [asset, wallet] of walletRates) {
      const required = quoteLines
        .filter((line) => line.purchaseAsset === asset)
        .reduce((sum, line) => sum.plus(line.nativeUnitsTotal), new Decimal(0));
      if (required.gt(wallet.balance))
        throw new DomainError(
          ErrorCode.INSUFFICIENT_BALANCE,
          `Insufficient balance in ${asset} wallet`,
          409,
        );
    }
    const catalogTotalSellPrice =
      isGearUp && draft.saleCurrency === 'EGP'
        ? catalogDraftLines
            .reduce(
              (sum, line) =>
                sum.plus(
                  new Decimal(sharedStock[line.productId.toLowerCase()]!.priceEgp).mul(
                    line.quantity,
                  ),
                ),
              new Decimal(0),
            )
            .toFixed(2)
        : saleTotal(sellLines, draft.saleCurrency, sellingRateSnapshot ?? undefined);
    const totalSellPrice = draft.totalSellPriceOverride
      ? new Decimal(draft.totalSellPriceOverride).toFixed(2)
      : catalogTotalSellPrice;
    if (!moneyStringSchema.safeParse(totalSellPrice).success || new Decimal(totalSellPrice).lte(0))
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Selling total must be positive and within supported range',
        400,
      );
    const allocatedTotals = draft.totalSellPriceOverride
      ? allocateProportionalTotal(totalSellPrice, sellLines, 2)
      : isGearUp && draft.saleCurrency === 'EGP'
        ? catalogDraftLines.map((line) =>
            new Decimal(sharedStock[line.productId.toLowerCase()]!.priceEgp)
              .mul(line.quantity)
              .toFixed(2),
          )
        : allocateLineTotals(sellLines, draft.saleCurrency, sellingRateSnapshot ?? undefined);
    for (let i = 0; i < quoteLines.length; i++) {
      quoteLines[i]!.sellTotal = allocatedTotals[i]!;
      quoteLines[i]!.sellTotalUsd = new Decimal(sellLines[i]!.unitSellUsd)
        .times(sellLines[i]!.quantity)
        .toFixed(4);
    }

    const catalogUsdListTotal = sellLines
      .reduce((sum, l) => sum.plus(new Decimal(l.unitSellUsd).times(l.quantity)), new Decimal(0))
      .toFixed(4);
    const usdListTotal = draft.totalSellPriceOverride
      ? draft.saleCurrency === 'USD'
        ? new Decimal(totalSellPrice).toFixed(4)
        : sellingRateSnapshot
          ? new Decimal(totalSellPrice).div(sellingRateSnapshot).toFixed(4)
          : new Decimal(totalSellPrice)
              .times(catalogUsdListTotal)
              .div(catalogTotalSellPrice)
              .toFixed(4)
      : catalogUsdListTotal;
    if (draft.totalSellPriceOverride) {
      const allocatedUsdTotals =
        draft.saleCurrency === 'USD'
          ? allocatedTotals.map((value) => new Decimal(value).toFixed(4))
          : allocateProportionalTotal(usdListTotal, sellLines, 4);
      for (let i = 0; i < quoteLines.length; i++) {
        quoteLines[i]!.sellTotalUsd = allocatedUsdTotals[i]!;
      }
    }

    const costUsdSnapshot = quoteLines
      .reduce((sum, l) => sum.plus(new Decimal(l.lineCostUsd)), new Decimal(0))
      .toFixed(4);

    if (
      !moneyStringSchema.safeParse(usdListTotal).success ||
      !moneyStringSchema.safeParse(costUsdSnapshot).success
    ) {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Order totals exceed supported precision',
        400,
      );
    }

    const estimatedMarginUsd = new Decimal(
      draft.saleCurrency === 'USD' ? totalSellPrice : usdListTotal,
    )
      .minus(new Decimal(costUsdSnapshot))
      .toFixed(4);

    // 6. Compute paidAmount and debtAmount
    let paidAmount: string;
    let debtAmount: string;
    if (draft.fullyPaid) {
      paidAmount = totalSellPrice;
      debtAmount = '0.00';
    } else {
      if (!draft.paidAmount) {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'paidAmount is required when fullyPaid is false',
          400,
          [{ path: 'paidAmount', code: 'required' }],
        );
      }
      const paid = new Decimal(draft.paidAmount);
      const totalSell = new Decimal(totalSellPrice);
      if (!/^\d+(\.\d{1,2})?$/.test(draft.paidAmount) || paid.lt(0) || paid.gte(totalSell)) {
        throw new DomainError(
          ErrorCode.VALIDATION_ERROR,
          'paidAmount must be between 0 and totalSellPrice',
          400,
          [{ path: 'paidAmount', code: 'invalid' }],
        );
      }
      paidAmount = paid.toFixed(2);
      debtAmount = totalSell.minus(paid).toFixed(2);
    }

    // 7. Compose pricingToken
    const pricingVersionMap = new Map(
      products.map((p) => [p.productId.toLowerCase(), p.pricingVersion]),
    );
    const canonicalPricing = JSON.stringify({
      saleCurrency: draft.saleCurrency,
      usdListTotal,
      costUsdSnapshot,
      totalSellPrice,
      sellingRateSnapshot: sellingRateSnapshot ?? null,
      lines: quoteLines.map((l) =>
        l.oneOff
          ? {
              productId: null,
              name: l.name,
              purchaseAsset: l.purchaseAsset,
              nativeUnitsTotal: l.nativeUnitsTotal,
              sellUnitUsd: l.sellUnitUsd,
              quantity: l.quantity,
              pricingVersion: 0,
            }
          : {
              productId: l.productId,
              source: l.source,
              quantity: l.quantity,
              purchaseAsset: l.purchaseAsset,
              nativeUnitsTotal: l.nativeUnitsTotal,
              usdPerUnitSnapshot: l.usdPerUnitSnapshot ?? null,
              lineCostUsd: l.lineCostUsd,
              sellUnitUsd: l.sellUnitUsd,
              sellTotal: l.sellTotal,
              pricingVersion: pricingVersionMap.get(l.productId!.toLowerCase()) ?? 1,
              pinIds: (l.pins ?? []).slice().sort(),
            },
      ),
    });
    const pricingToken = createHash('sha256').update(canonicalPricing).digest('hex');

    return {
      sharedStock,
      saleCurrency: draft.saleCurrency,
      totalSellPrice,
      paidAmount,
      debtAmount,
      usdListTotal,
      costUsdSnapshot,
      estimatedMarginUsd,
      pricingToken,
      lines: quoteLines,
      needsReturnedConfirm,
      needsExpiredConfirm,
      sellingRateSnapshot,
    };
  }

  async create(draft: OrderDraftV2, actor: Actor): Promise<OrderCreateResultDto> {
    const now = new Date();
    const date = new Date(draft.date);
    if (!Number.isFinite(date.getTime()) || date.getTime() > Date.now() + 60_000) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Order date cannot be in the future', 400, [
        { path: 'date', code: 'future_date' },
      ]);
    }

    const intent = (await this.stock?.prepare(draft)) ?? null;
    try {
      return await this.db.transaction(async (tx) => {
        if (intent) await this.stock!.begin(tx, intent);
        return runFinancialOperation(
          tx,
          {
            operationId: draft.operationId,
            kind: 'OrderCreate',
            canonicalPayload: draft,
          },
          async () => {
            // 1. Bookkeeping singleton initialization check
            const state = await tx.one<{ initializedAt: Date | null; cutoverAt: Date }>(
              `SELECT initialized_at, cutover_at FROM bookkeeping_state WHERE singleton_key = N'singleton'`,
            );
            if (!state || !state.initializedAt) {
              throw new DomainError(
                ErrorCode.BOOKKEEPING_SETUP_REQUIRED,
                'Bookkeeping setup required before creating orders',
                409,
              );
            }
            if (date < state.cutoverAt)
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Order date cannot precede bookkeeping rollout',
                400,
              );

            // 2. Lock wallets in fixed CNY, EGP, HUAWEI order
            const productIds = draft.lines
              .filter((l) => l.source !== 'OneOff')
              .map((l) => l.productId);
            const idParams = inList('pid', productIds);
            const subcatAssets = await tx.query<{ purchaseAsset: string }>(
              `SELECT DISTINCT s.purchase_asset AS purchaseAsset
             FROM products p
             JOIN subcategories s ON s.id = p.subcategory_id
             WHERE p.id IN (${idParams.clause})`,
              idParams.params,
            );

            const affectedAssets = new Set<string>();
            if (draft.saleCurrency === 'EGP') affectedAssets.add('EGP');
            for (const row of subcatAssets) {
              if (row.purchaseAsset === 'CNY' || row.purchaseAsset === 'HUAWEI') {
                affectedAssets.add(row.purchaseAsset);
              }
            }

            // Lock the affected wallets in the fixed CNY, EGP, HUAWEI order.
            // One-off purchase assets are only known once the quote exists
            // (step 3), so those wallets are locked right after it — still
            // before any money moves, and still in the same fixed order.
            const lockedAssets = new Set<string>();
            const lockWallets = async () => {
              for (const asset of ['CNY', 'EGP', 'HUAWEI']) {
                if (affectedAssets.has(asset) && !lockedAssets.has(asset)) {
                  lockedAssets.add(asset);
                  await tx.query(
                    `SELECT asset, balance, usd_per_unit, version FROM wallets WITH (UPDLOCK, ROWLOCK) WHERE asset = @asset`,
                    { asset },
                  );
                }
              }
            };
            await lockWallets();

            // 3. Re-run quote under lock
            const quote = await this.quote(draft, tx);

            // One-off lines lock their own purchase asset's wallet too
            // (their quote lines carry the asset; the subcategory query
            // above returns nothing for a pure one-off order).
            for (const line of quote.lines) {
              if (line.purchaseAsset === 'CNY' || line.purchaseAsset === 'HUAWEI') {
                affectedAssets.add(line.purchaseAsset);
              }
            }
            await lockWallets();

            // 4. Validate expectedPricingToken
            if (!draft.expectedPricingToken) {
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'expectedPricingToken is required to save an order',
                400,
              );
            }
            if (quote.pricingToken !== draft.expectedPricingToken) {
              throw new DomainError(ErrorCode.PRICE_CHANGED, 'Pricing or stock has changed', 409, {
                quote,
              });
            }

            // 5. Customer validation
            let contactId = draft.contactId ?? null;
            let customerName = draft.customerName?.trim() || null;
            if (new Decimal(quote.debtAmount).gt(0) && !contactId && !customerName) {
              throw new DomainError(
                ErrorCode.VALIDATION_ERROR,
                'Customer is required for partial payment orders',
                400,
                [{ path: 'customerName', code: 'required' }],
              );
            }

            if (!contactId && customerName && draft.saveContact) {
              contactId = randomUUID();
              await tx.exec(
                `INSERT INTO contacts (id, type, name, updated_at) VALUES (@id, N'Customer', @name, SYSUTCDATETIME())`,
                { id: contactId, name: customerName },
              );
            }
            if (contactId) {
              const contact = await tx.one<{ name: string }>(
                `SELECT name FROM contacts WHERE id = @id AND archived_at IS NULL`,
                {
                  id: contactId,
                },
              );
              if (!contact) throw new DomainError(ErrorCode.NOT_FOUND, 'Customer not found', 404);
              customerName = contact.name;
            }

            // 6. Insert order with paid_amount = 0 and status = PartiallyPaid
            const orderId = intent?.orderId ?? randomUUID();
            await tx.exec(
              `INSERT INTO orders (
               id, date, contact_id, customer_name, sale_currency, accounting_version,
               selling_rate_snapshot, usd_list_total, cost_usd_snapshot,
               total_sell_price, paid_amount, refunded_amount, status, notes
             ) VALUES (
               @id, @date, @contactId, @customerName, @saleCurrency, 2,
               @sellingRateSnapshot, @usdListTotal, @costUsdSnapshot,
               @totalSellPrice, 0, 0, N'PartiallyPaid', @notes
             )`,
              {
                id: orderId,
                date,
                contactId,
                customerName,
                saleCurrency: quote.saleCurrency,
                sellingRateSnapshot: quote.sellingRateSnapshot,
                usdListTotal: quote.usdListTotal,
                costUsdSnapshot: quote.costUsdSnapshot,
                totalSellPrice: quote.totalSellPrice,
                notes: draft.notes?.trim() || null,
              },
            );

            const savedOrder = await tx.one<{ number: number }>(
              `SELECT number FROM orders WHERE id = @id`,
              { id: orderId },
            );
            const orderNumber = savedOrder?.number ?? 0;

            // 7. Get line metadata for names and insert lines
            const metaProducts = await tx.query<{
              productId: string;
              gameNameEn: string;
              subcategoryNameEn: string;
              productNameEn: string;
              fulfillmentKind: string;
            }>(
              `SELECT CONVERT(varchar(40), p.id) AS productId, g.name_en AS gameNameEn,
                    s.name_en AS subcategoryNameEn, p.name_en AS productNameEn,
                    s.fulfillment_kind AS fulfillmentKind
             FROM products p
             JOIN subcategories s ON s.id = p.subcategory_id
             JOIN games g ON g.id = s.game_id
             WHERE p.id IN (${idParams.clause})`,
              idParams.params,
            );
            const metaMap = new Map(
              metaProducts.map((m) => [String(m.productId).toLowerCase(), m]),
            );

            let downloadableCodeCount = 0;

            // Task 7 §17: hashes claimed by this draft's one-off claim lines
            // are exempt from the manual-paste pool guard below.
            const claimedHashes = new Set<string>();
            for (const line of draft.lines) {
              if (line.source === 'OneOff' && line.claim) {
                for (const hash of line.claim.codeHashes) claimedHashes.add(hash.toLowerCase());
              }
            }

            for (const [index, draftLine] of draft.lines.entries()) {
              const quoteLine = quote.lines[index]!;
              const meta =
                draftLine.source === 'OneOff'
                  ? {
                      gameNameEn: 'Others',
                      subcategoryNameEn: null as string | null,
                      productNameEn: draftLine.name as string,
                      fulfillmentKind: draftLine.fulfillmentKind as string,
                    }
                  : metaMap.get(draftLine.productId.toLowerCase())!;
              const lineId = randomUUID();

              // Typed codes for this line: catalog External codes, one-off
              // typed codes, or codes claimed from a cancelled order's pool
              // (§17). Typed codes are checked against the in-air pool so a
              // code awaiting export cannot be pasted in by hand.
              let lineCodes: string[] | null = null;
              if (
                draftLine.source === 'External' &&
                draftLine.codes &&
                draftLine.codes.length > 0
              ) {
                await this.assertCodesNotInAir(tx, draftLine.codes, claimedHashes);
                lineCodes = draftLine.codes;
              } else if (draftLine.source === 'OneOff' && draftLine.fulfillmentKind === 'Cards') {
                if (draftLine.claim) {
                  lineCodes = await this.resolveClaimCodes(
                    tx,
                    draftLine.claim,
                    orderId,
                    lineId,
                    actor,
                  );
                } else if (draftLine.codes && draftLine.codes.length > 0) {
                  await this.assertCodesNotInAir(tx, draftLine.codes, claimedHashes);
                  lineCodes = draftLine.codes;
                }
              }
              const externalCodes = lineCodes
                ? this.cipher.encrypt(JSON.stringify(lineCodes))
                : null;

              // 7a. Insert order line first (so FK constraints for order_line_pins are satisfied)
              await tx.exec(
                `INSERT INTO order_lines (
                 id, order_id, product_id, source, fulfillment_kind_snapshot, purchase_asset_snapshot,
                 native_unit_cost_snapshot, native_units_total, usd_per_unit_snapshot, line_cost_usd_snapshot,
                 sell_unit_usd_snapshot, sell_total_usd_snapshot, sell_total_snapshot, game_name_snapshot, subcategory_name_snapshot,
                 product_name_snapshot, quantity, unit_cost, vendor_name,
                 external_codes_cipher, external_codes_iv, external_codes_key_version, sort_order
               ) VALUES (
                 @id, @orderId, @productId, @source, @fulfillmentKind, @purchaseAsset,
                 @nativeUnitCost, @nativeUnitsTotal, @usdPerUnitSnapshot, @lineCostUsd,
                 @sellUnitUsd, @sellTotalUsd, @sellTotal, @gameName, @subcategoryName,
                 @productName, @quantity, @unitCost, @vendorName,
                 @cipher, @iv, @keyVersion, @sortOrder
               )`,
                {
                  id: lineId,
                  orderId,
                  productId: draftLine.source === 'OneOff' ? null : draftLine.productId,
                  source: quoteLine.source,
                  fulfillmentKind: meta.fulfillmentKind,
                  purchaseAsset: quoteLine.purchaseAsset,
                  nativeUnitCost:
                    draftLine.source === 'Stock'
                      ? null
                      : new Decimal(quoteLine.nativeUnitsTotal).div(draftLine.quantity).toFixed(4),
                  nativeUnitsTotal: quoteLine.nativeUnitsTotal,
                  usdPerUnitSnapshot: quoteLine.usdPerUnitSnapshot,
                  lineCostUsd: quoteLine.lineCostUsd,
                  sellUnitUsd: quoteLine.sellUnitUsd,
                  sellTotalUsd: quoteLine.sellTotalUsd,
                  sellTotal: quoteLine.sellTotal,
                  gameName: meta.gameNameEn,
                  subcategoryName: meta.subcategoryNameEn,
                  productName: meta.productNameEn,
                  quantity: draftLine.quantity,
                  unitCost: new Decimal(quoteLine.lineCostUsd)
                    .dividedBy(draftLine.quantity)
                    .toFixed(4),
                  vendorName: null,
                  cipher: externalCodes?.cipher ?? null,
                  iv: externalCodes?.iv ?? null,
                  keyVersion: externalCodes?.keyVersion ?? null,
                  sortOrder: index,
                },
              );

              // 7b. Fulfill line based on source and asset (the STORED
              // source: one-off lines were normalised in quote()).
              if (quoteLine.source === 'TopUp') {
                if (quoteLine.purchaseAsset === 'HUAWEI' || quoteLine.purchaseAsset === 'CNY') {
                  await this.wallets.consume(tx, {
                    asset: quoteLine.purchaseAsset,
                    units: quoteLine.nativeUnitsTotal,
                    operationId: draft.operationId,
                    effectKey: `consume-${lineId}`,
                    orderId,
                    lineId,
                    date,
                  });
                } else if (quoteLine.purchaseAsset === 'USD') {
                  const categoryId = await ensureCashCategory(
                    tx,
                    'expense.order.purchase',
                    'expense',
                  );
                  await postCashEntry(tx, {
                    currency: 'USD',
                    type: 'expense',
                    amount: quoteLine.lineCostUsd,
                    date,
                    categoryId,
                    sourceKind: 'OrderPurchase',
                    sourceId: orderId,
                    operationId: draft.operationId,
                    effectKey: `exp-${lineId}`,
                    profitEligible: true,
                    accountingVersion: 2,
                    note: `Direct purchase for order line`,
                  });
                }
              } else if (quoteLine.source === 'External') {
                if (quoteLine.purchaseAsset === 'HUAWEI' || quoteLine.purchaseAsset === 'CNY') {
                  await this.wallets.consume(tx, {
                    asset: quoteLine.purchaseAsset,
                    units: quoteLine.nativeUnitsTotal,
                    operationId: draft.operationId,
                    effectKey: `consume-${lineId}`,
                    orderId,
                    lineId,
                    date,
                  });
                } else if (quoteLine.purchaseAsset === 'USD') {
                  const categoryId = await ensureCashCategory(
                    tx,
                    'expense.order.purchase',
                    'expense',
                  );
                  await postCashEntry(tx, {
                    currency: 'USD',
                    type: 'expense',
                    amount: quoteLine.lineCostUsd,
                    date,
                    categoryId,
                    sourceKind: 'OrderPurchase',
                    sourceId: orderId,
                    operationId: draft.operationId,
                    effectKey: `exp-${lineId}`,
                    profitEligible: true,
                    accountingVersion: 2,
                    note: `Direct purchase for order line`,
                  });
                }

                if (lineCodes && lineCodes.length > 0) {
                  downloadableCodeCount += lineCodes.length;
                }
              } else if (draftLine.source === 'Stock') {
                const live = quote.sharedStock[draftLine.productId.toLowerCase()];
                if (live) {
                  if (!intent || !this.stock)
                    throw new DomainError(ErrorCode.CONFLICT, 'Missing shared stock intent', 409);
                  await this.stock.claim(tx, intent, lineId, draftLine.productId, live, index);
                  downloadableCodeCount += live.pinIds.length;
                  continue;
                }
                const selectedPinIds = quoteLine.pins ?? [];
                downloadableCodeCount += selectedPinIds.length;

                for (const pinId of selectedPinIds) {
                  const pinRow = await tx.one<{ cost: string }>(
                    `SELECT CONVERT(varchar(40), cost_price) AS cost FROM pins WHERE id = @pinId`,
                    { pinId },
                  );
                  await tx.exec(
                    `INSERT INTO order_line_pins (id, order_line_id, pin_id, cost_snapshot) VALUES (@id, @lineId, @pinId, @cost)`,
                    { id: randomUUID(), lineId, pinId, cost: pinRow?.cost ?? '0.0000' },
                  );
                  const updated = await tx.exec(
                    `UPDATE pins SET status = N'Sold', sold_at = @now, sold_order_id = @orderId
                   WHERE id = @pinId AND status IN (N'InStock', N'Returned') AND removed_at IS NULL`,
                    { now, orderId, pinId },
                  );
                  if (updated !== 1) {
                    throw new DomainError(ErrorCode.PIN_NOT_AVAILABLE, 'Pin is not available', 409);
                  }
                }
              }
            }

            // 8. If remainder debt exists, create debt row
            if (new Decimal(quote.debtAmount).gt(0)) {
              await tx.exec(
                `INSERT INTO debts (id, direction, contact_id, person_name, principal, currency, date, status, order_id, notes)
               VALUES (@id, N'Lent', @contactId, @personName, @principal, @currency, @date, N'Open', @orderId, @notes)`,
                {
                  id: randomUUID(),
                  contactId,
                  personName: customerName || 'Customer',
                  principal: quote.debtAmount,
                  currency: quote.saleCurrency,
                  date,
                  orderId,
                  notes: `from order #${orderNumber}`,
                },
              );
            }

            // 9. Initial payment via recordOrderReceipt
            if (new Decimal(quote.paidAmount).gt(0)) {
              await recordOrderReceipt(tx, this.wallets, {
                operationId: draft.operationId,
                orderId,
                amount: quote.paidAmount,
                date,
                note: 'initial',
                initial: true,
                actor,
              });
            }

            // 10. Append audit log
            await appendAudit(tx, {
              action: AuditAction.OrderCreate,
              userId: actor.userId,
              ipAddress: actor.ipAddress,
              metadata: {
                orderId,
                number: orderNumber,
                totalSellPrice: quote.totalSellPrice,
                saleCurrency: quote.saleCurrency,
              },
              createdAt: now,
            });

            if (intent) await this.stock!.committed(tx, intent);
            const { sharedStock: _sharedStock, ...publicQuote } = quote;
            return {
              id: orderId,
              number: orderNumber,
              quote: publicQuote,
              downloadableCodeCount,
            };
          },
        );
      });
    } catch (error) {
      if (intent) {
        try {
          await this.stock!.recover(intent.operationId, intent.orderId);
        } catch {
          /* Durable intent is retried by the scheduler. */
        }
      }
      throw error;
    }
  }

  async list(kind?: FulfillmentKind, range?: { from: Date; to: Date }) {
    const orders = await this.db.query<OrderRow & { fulfillmentKind: FulfillmentKind }>(
      `WITH classified AS (
         SELECT o.*, CASE WHEN EXISTS (
           SELECT 1 FROM order_lines ol WHERE ol.order_id=o.id
             AND (ol.fulfillment_kind_snapshot=N'TopUp' OR ol.source=N'TopUp')
         ) THEN N'TopUp' ELSE N'Cards' END AS fulfillment_kind
         FROM orders o
       )
       SELECT ${range ? '' : 'TOP 100'} id, number, date, contact_id AS contactId, customer_name AS customerName,
              fulfillment_kind AS fulfillmentKind,
              ISNULL(sale_currency, N'USD') AS saleCurrency,
              ISNULL(accounting_version, 1) AS accountingVersion,
              CONVERT(varchar(40), selling_rate_snapshot) AS sellingRateSnapshot,
              CONVERT(varchar(40), usd_list_total) AS usdListTotal,
              CONVERT(varchar(40), cost_usd_snapshot) AS costUsdSnapshot,
              CONVERT(varchar(40), total_sell_price) AS totalSellPrice, CONVERT(varchar(40), paid_amount) AS paidAmount,
              CONVERT(varchar(40), refunded_amount) AS refundedAmount, status, notes
       FROM classified WHERE (@kind IS NULL OR fulfillment_kind=@kind)
         ${range ? 'AND date >= @from AND date < @to' : ''}
       ORDER BY date DESC, number DESC`,
      { kind: kind ?? null, ...(range ? { from: range.from, to: range.to } : {}) },
    );
    type HistoryLine = {
      purchaseAsset: string;
      nativeUnits: string;
      profitUsd: string | null;
      orderId: string;
      gameId: string | null;
      gameName: string | null;
      subcategoryName: string | null;
      productName: string | null;
      source: string;
      quantity: number;
      costUsd: string | null;
      sellTotal: string | null;
      imageVersion: number | null;
      imageUpdatedAt: string | null;
    };
    const lineRows: HistoryLine[] = [];
    for (let offset = 0; offset < orders.length; offset += 300) {
      const ids = inList(
        'order',
        orders.slice(offset, offset + 300).map((order) => order.id),
      );
      lineRows.push(
        ...(await this.db.query<HistoryLine>(
          `SELECT l.order_id AS orderId, g.id AS gameId,
                COALESCE(l.game_name_snapshot, g.name_en) AS gameName,
                COALESCE(l.subcategory_name_snapshot, s.name_en) AS subcategoryName,
                COALESCE(l.product_name_snapshot, p.name_en) AS productName,
                l.source, l.quantity,
                l.purchase_asset_snapshot AS purchaseAsset,CONVERT(varchar(40),l.native_units_total) AS nativeUnits,
                CONVERT(varchar(40),COALESCE(l.sell_total_usd_snapshot,CASE WHEN o.sale_currency=N'USD' THEN l.sell_total_snapshot ELSE l.sell_unit_usd_snapshot*l.quantity END)-l.line_cost_usd_snapshot) AS profitUsd,
                CONVERT(varchar(40), l.line_cost_usd_snapshot) AS costUsd,
                CONVERT(varchar(40), l.sell_total_snapshot) AS sellTotal,
                gi.version AS imageVersion,
                CONVERT(varchar(33), gi.updated_at, 126) AS imageUpdatedAt
         FROM order_lines l
         JOIN orders o ON o.id=l.order_id
         LEFT JOIN products p ON p.id=l.product_id
         LEFT JOIN subcategories s ON s.id=p.subcategory_id
         LEFT JOIN games g ON g.id=s.game_id
         LEFT JOIN game_images gi ON gi.game_id=g.id
         WHERE l.order_id IN (${ids.clause})
         ORDER BY l.order_id, l.sort_order`,
          ids.params,
        )),
      );
    }
    const linesByOrder = new Map<string, HistoryLine[]>();
    for (const line of lineRows) {
      const lines = linesByOrder.get(line.orderId.toLowerCase()) ?? [];
      lines.push(line);
      linesByOrder.set(line.orderId.toLowerCase(), lines);
    }
    // Task 7 §17: flag orders that still hold codes awaiting export.
    const inAirOrderIds = new Set<string>();
    for (let offset = 0; offset < orders.length; offset += 300) {
      const chunk = inList(
        'oia',
        orders.slice(offset, offset + 300).map((o) => o.id),
      );
      const rows = await this.db.query<{ orderId: string }>(
        `SELECT DISTINCT order_id AS orderId FROM cancelled_order_codes
         WHERE status = N'InAir' AND order_id IN (${chunk.clause})`,
        chunk.params,
      );
      for (const row of rows) inAirOrderIds.add(row.orderId.toLowerCase());
    }
    return orders.map((order) => {
      const summary = this.summary(order);
      const totalSell = new Decimal(order.totalSellPrice);
      const netPaid = new Decimal(order.paidAmount).minus(order.refundedAmount || '0');
      const paidRatio =
        totalSell.gt(0) && summary.expectedProfitUsd != null
          ? Decimal.min(1, Decimal.max(0, netPaid.div(totalSell)))
          : new Decimal(1);

      return {
        ...summary,
        fulfillmentKind: order.fulfillmentKind,
        costUsdSnapshot: order.costUsdSnapshot,
        hasInAirCodes: inAirOrderIds.has(order.id.toLowerCase()),
        lineSummaries: (linesByOrder.get(order.id.toLowerCase()) ?? []).map((line) => {
          const costUsd = line.costUsd ? new Decimal(line.costUsd) : new Decimal(0);
          const lineExpectedProfit = line.profitUsd ? new Decimal(line.profitUsd) : null;
          const lineSellUsd = lineExpectedProfit != null ? lineExpectedProfit.plus(costUsd) : null;
          const linePaidUsd = lineSellUsd != null ? lineSellUsd.times(paidRatio) : null;
          const lineRealizedProfit =
            linePaidUsd != null ? linePaidUsd.minus(costUsd).toFixed(4) : null;
          const profitUsd =
            order.status === 'Completed'
              ? (line.profitUsd ?? null)
              : (lineRealizedProfit ?? line.profitUsd ?? null);

          return {
            gameName: line.gameName,
            subcategoryName: line.subcategoryName,
            productName: line.productName,
            source: line.source,
            quantity: line.quantity,
            costUsd: line.costUsd,
            purchaseAsset: line.purchaseAsset,
            nativeUnits: line.nativeUnits,
            profitUsd,
            expectedProfitUsd: line.profitUsd ?? null,
            realizedProfitUsd: lineRealizedProfit,
            sellTotal: line.sellTotal,
            gameImageUrl:
              line.imageVersion && line.imageUpdatedAt
                ? `/api/catalog/games/${line.gameId}/image?v=${line.imageVersion}-${line.imageUpdatedAt.replace(/\D/g, '')}`
                : null,
          };
        }),
      };
    });
  }

  async detail(id: string, paging: { page: number; pageSize: number; productId?: string | null }) {
    const order = await this.orderBase(id);
    const page = Math.max(1, Math.floor(paging.page));
    const pageSize = Math.min(100, Math.max(1, Math.floor(paging.pageSize)));
    const productId = paging.productId?.trim() || null;
    const [lines, pinTotal, pagePins, profit, payments] = await Promise.all([
      this.linesForOrder(id),
      this.pinTotalForOrder(id, productId),
      this.pagedPinsForOrder(id, page, pageSize, productId),
      this.profitForOrder(id, order),
      this.paymentsForOrder(id),
    ]);
    const pagePinsByLine = new Map<string, PagedPinRow[]>();
    for (const item of pagePins) {
      const items = pagePinsByLine.get(item.orderLineId) ?? [];
      items.push(item);
      pagePinsByLine.set(item.orderLineId, items);
    }
    const externalCodesByLine = new Map<string, string[]>();
    for (const line of lines) {
      if (!line.externalCodesCipher || !line.externalCodesIv) continue;
      const parsed: unknown = JSON.parse(
        this.cipher.decrypt(line.externalCodesCipher, line.externalCodesIv),
      );
      const codes = Array.isArray(parsed)
        ? parsed.filter((code): code is string => typeof code === 'string' && Boolean(code.trim()))
        : [];
      externalCodesByLine.set(
        line.id,
        codes.slice(0, Math.max(0, codes.length - line.returnedQuantity)),
      );
    }
    // Task 7 §17: cancelled-code pool rows for this order (hashes + state
    // only — never plaintext). InAir rows are matched to the line's live
    // codes by hash so the UI can offer per-code export selection.
    type PoolRow = {
      lineId: string;
      codeHash: string;
      unitCostUsd: string;
      status: string;
      destinationPinId: string | null;
      exportBatchId: string | null;
      destinationOrderId: string | null;
      exportedAt: Date | null;
    };
    const poolRows = await this.db.query<PoolRow>(
      `SELECT order_line_id AS lineId, code_hash AS codeHash,
              CONVERT(varchar(40), unit_cost_usd) AS unitCostUsd, status,
              destination_pin_id AS destinationPinId, export_batch_id AS exportBatchId,
              destination_order_id AS destinationOrderId, exported_at AS exportedAt
       FROM cancelled_order_codes WHERE order_id = @id ORDER BY created_at, id`,
      { id },
    );
    const pinProductNames = new Map<string, string>();
    const poolPinIds = [
      ...new Set(poolRows.map((r) => r.destinationPinId).filter((v): v is string => Boolean(v))),
    ];
    if (poolPinIds.length > 0) {
      const pinParams = inList('pp', poolPinIds);
      const pinRows = await this.db.query<{ pinId: string; productName: string }>(
        `SELECT pin.id AS pinId, p.name_en AS productName FROM pins pin
         JOIN products p ON p.id = pin.product_id WHERE pin.id IN (${pinParams.clause})`,
        pinParams.params,
      );
      for (const row of pinRows) pinProductNames.set(row.pinId.toLowerCase(), row.productName);
    }
    const poolOrderNumbers = new Map<string, number>();
    const poolOrderIds = [
      ...new Set(
        poolRows.map((r) => r.destinationOrderId).filter((v): v is string => Boolean(v)),
      ),
    ];
    if (poolOrderIds.length > 0) {
      const orderParams = inList('po', poolOrderIds);
      const orderRows = await this.db.query<{ orderId: string; number: number }>(
        `SELECT id AS orderId, number FROM orders WHERE id IN (${orderParams.clause})`,
        orderParams.params,
      );
      for (const row of orderRows) poolOrderNumbers.set(row.orderId.toLowerCase(), row.number);
    }
    type PoolLineInfo = {
      inAir: { codeHash: string; masked: string; unitCostUsd: string }[];
      exports: {
        status: string;
        count: number;
        totalCostUsd: string;
        exportedAt: string | null;
        destinationLabel: string | null;
        exportBatchId: string | null;
        destinationOrderId: string | null;
      }[];
    };
    const poolByLine = new Map<string, PoolLineInfo>();
    for (const line of lines) {
      const rows = poolRows.filter((r) => r.lineId.toLowerCase() === line.id.toLowerCase());
      if (rows.length === 0) continue;
      const liveCodes = externalCodesByLine.get(line.id) ?? [];
      const maskedByHash = new Map<string, string>();
      for (const code of liveCodes) {
        maskedByHash.set(this.cipher.hash(normalizePinCode(code)), maskPinCode(code));
      }
      const inAir = rows
        .filter((r) => r.status === 'InAir')
        .map((r) => ({
          codeHash: r.codeHash,
          masked: maskedByHash.get(r.codeHash.toLowerCase()) ?? '••••',
          unitCostUsd: r.unitCostUsd,
        }));
      const exportGroups = new Map<string, PoolLineInfo['exports'][number]>();
      for (const row of rows) {
        if (row.status === 'InAir') continue;
        const key = `${row.status}|${row.exportBatchId ?? row.destinationOrderId ?? ''}|${row.exportedAt?.toISOString() ?? ''}`;
        const group = exportGroups.get(key) ?? {
          status: row.status,
          count: 0,
          totalCostUsd: '0.0000',
          exportedAt: row.exportedAt?.toISOString() ?? null,
          destinationLabel:
            row.status === 'ExportedStock'
              ? row.destinationPinId
                ? (pinProductNames.get(row.destinationPinId.toLowerCase()) ?? null)
                : null
              : row.destinationOrderId
                ? `Order #${poolOrderNumbers.get(row.destinationOrderId.toLowerCase()) ?? ''}`
                : null,
          exportBatchId: row.exportBatchId,
          destinationOrderId: row.destinationOrderId,
        };
        group.count += 1;
        group.totalCostUsd = new Decimal(group.totalCostUsd).plus(row.unitCostUsd).toFixed(4);
        exportGroups.set(key, group);
      }
      poolByLine.set(line.id, { inAir, exports: [...exportGroups.values()] });
    }
    return {
      ...this.summary(order),
      editStateToken: orderEditToken(await loadOrderEditState(this.db, id)),
      editHistory: await this.db.query<{
        id: string;
        date: Date;
        beforeTotal: string;
        afterTotal: string;
        beforeCost: string;
        afterCost: string;
        additionalPayment: string;
        refund: string;
      }>(
        `SELECT id,created_at date,JSON_VALUE(before_json,'$.totalSellPrice') beforeTotal,JSON_VALUE(after_json,'$.totalSellPrice') afterTotal,
         JSON_VALUE(before_json,'$.costUsdSnapshot') beforeCost,JSON_VALUE(after_json,'$.costUsdSnapshot') afterCost,
         CONVERT(varchar(40),additional_payment) additionalPayment,CONVERT(varchar(40),refund) refund
         FROM dbo.order_adjustments WHERE order_id=@id ORDER BY created_at DESC,id DESC`,
        { id },
      ),
      notes: order.notes,
      contactId: order.contactId,
      ...profit,
      pinPage: page,
      pinPageSize: pageSize,
      pinTotal,
      downloadableCodeCount:
        order.status === 'Cancelled'
          ? 0
          : pinTotal +
            lines
              .filter(
                (line) =>
                  (!productId || line.productId?.toLowerCase() === productId.toLowerCase()) &&
                  line.source === 'External',
              )
              .reduce((sum, line) => sum + (externalCodesByLine.get(line.id)?.length ?? 0), 0),
      lines: lines.map((line) => ({
        id: line.id,
        productId: line.productId,
        gameId: line.gameId,
        gameNameAr: line.gameNameSnapshot ?? line.gameNameAr,
        gameNameEn: line.gameNameSnapshot ?? line.gameNameEn,
        subcategoryNameAr: line.subcategoryNameSnapshot ?? line.subcategoryNameAr,
        subcategoryNameEn: line.subcategoryNameSnapshot ?? line.subcategoryNameEn,
        productNameAr: line.productNameSnapshot ?? line.productNameAr,
        productNameEn: line.productNameSnapshot ?? line.productNameEn,
        source: line.source,
        quantity: line.quantity,
        returnedQuantity: line.returnedQuantity,
        unitCost: line.unitCost,
        vendorName: line.vendorName,
        purchaseAssetSnapshot: line.purchaseAssetSnapshot,
        nativeUnitCostSnapshot: line.nativeUnitCostSnapshot,
        nativeUnitsTotal: line.nativeUnitsTotal,
        usdPerUnitSnapshot: line.usdPerUnitSnapshot,
        lineCostUsdSnapshot: line.lineCostUsdSnapshot,
        sellUnitUsdSnapshot: line.sellUnitUsdSnapshot,
        sellTotalSnapshot: line.sellTotalSnapshot,
        fulfillmentKindSnapshot: line.fulfillmentKindSnapshot,
        inAirCodeCount: poolByLine.get(line.id)?.inAir.length ?? 0,
        inAirCodes: poolByLine.get(line.id)?.inAir ?? [],
        codeExports: poolByLine.get(line.id)?.exports ?? [],
        externalCodes: externalCodesByLine.get(line.id) ?? [],
        pins: (pagePinsByLine.get(line.id) ?? []).map((item) => {
          const code = this.cipher.decrypt(item.codeCipher, item.codeIv);
          return {
            id: item.pinId,
            linkId: item.id,
            code,
            masked: maskPinCode(code),
            costSnapshot: item.costSnapshot,
            wasReturned: item.wasReturned,
            returnedAt: item.returnedAt?.toISOString() ?? null,
            status: item.status,
          };
        }),
      })),
      payments,
    };
  }

  async download(
    id: string,
    actor: { userId: string; ipAddress: string | null },
    input: { productId?: string | null } = {},
  ) {
    const order = await this.orderBase(id);
    if (order.status === 'Cancelled') {
      throw new DomainError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot download codes for a cancelled order',
        400,
      );
    }
    const productId = input.productId?.trim() || null;
    const lines = await this.linesForOrder(id);
    const pins = await this.allPinsForOrder(id, productId);
    const pinsByLine = new Map<string, PagedPinRow[]>();
    for (const pin of pins) {
      const items = pinsByLine.get(pin.orderLineId) ?? [];
      items.push(pin);
      pinsByLine.set(pin.orderLineId, items);
    }
    const sections: string[] = [];
    let count = 0;
    for (const line of lines.filter((item) => !productId || item.productId === productId)) {
      const codes = (pinsByLine.get(line.id) ?? []).map((link) =>
        this.cipher.decrypt(link.codeCipher, link.codeIv),
      );
      if (line.externalCodesCipher && line.externalCodesIv) {
        const parsed: unknown = JSON.parse(
          this.cipher.decrypt(line.externalCodesCipher, line.externalCodesIv),
        );
        if (Array.isArray(parsed)) {
          for (const code of parsed)
            if (typeof code === 'string' && code.trim()) codes.push(code.trim());
        }
      }
      if (codes.length === 0) continue;
      count += codes.length;
      sections.push(
        [
          `# ${line.gameNameSnapshot ?? line.gameNameEn} / ${line.subcategoryNameSnapshot ?? line.subcategoryNameEn ?? ''} / ${line.productNameSnapshot ?? line.productNameEn} (${codes.length})`,
          ...codes,
        ].join('\n'),
      );
    }
    await appendAudit(this.db, {
      action: AuditAction.PinExport,
      userId: actor.userId,
      ipAddress: actor.ipAddress,
      metadata: { count, orderId: id },
    });
    return { text: sections.join('\n\n'), number: order.number };
  }

  async cancel(id: string, actor: Actor, operationId = `cancel-${id}`) {
    const result = await this.db.transaction(async (tx) =>
      runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'OrderCancel',
          canonicalPayload: { id },
        },
        async () => {
          const order = await tx.one<{ id: string; status: string; accountingVersion: number }>(
            `SELECT id, status, ISNULL(accounting_version,1) AS accountingVersion FROM orders WITH (UPDLOCK,HOLDLOCK) WHERE id=@id`,
            { id },
          );
          if (!order) throw new DomainError(ErrorCode.NOT_FOUND, 'Order not found', 404);
          if (order.status === 'Cancelled') return { id, status: 'Cancelled' as const };
          if (!['Completed', 'PartiallyPaid'].includes(order.status))
            throw new DomainError(
              ErrorCode.ORDER_NOT_CANCELLABLE,
              'Order cannot be cancelled',
              409,
            );
          const now = new Date();
          await tx.query(`SELECT id FROM debts WITH (UPDLOCK,HOLDLOCK) WHERE order_id=@id`, { id });
          await tx.query(
            `SELECT asset FROM wallets WITH (UPDLOCK,HOLDLOCK) WHERE asset IN ('CNY','EGP','HUAWEI') ORDER BY asset`,
          );
          const retainedLineIds = await this.restoreExternalCodes(tx, id, now);
          // Task 7 §17: one-off lines are NOT retained — their live codes
          // are registered in the cancelled-code pool for later export.
          await this.registerInAirPool(tx, id, now);
          if (order.accountingVersion >= 2)
            await this.wallets.reverseOrderMovements(tx, id, operationId, now, retainedLineIds);
          const cashEntries = await tx.query<{
            id: string;
            currency: string;
            sourceKind: string;
            sourceId: string | null;
            effectKey: string | null;
          }>(
            `SELECT t.id, t.currency, t.source_kind AS sourceKind, t.source_id AS sourceId, t.effect_key AS effectKey FROM transactions t WITH (UPDLOCK,HOLDLOCK)
         WHERE t.reversal_of IS NULL AND t.voided_at IS NULL
           AND ((t.source_kind IN (N'OrderReceipt',N'OrderPurchase',N'OrderDirectPurchase',N'OrderCostAdjustment',N'OrderRefund') AND t.source_id=@id)
             OR (t.source_kind=N'OrderReceipt' AND t.source_id IN (SELECT id FROM order_payments WHERE order_id=@id))
             OR (t.source_kind=N'OrderDirectPurchase' AND t.source_id IN (SELECT id FROM order_lines WHERE order_id=@id)))
           AND NOT EXISTS (SELECT 1 FROM transactions r WHERE r.reversal_of=t.id)`,
            { id },
          );
          // Retained lines (catalog external codes that returned to stock)
          // keep their purchase cost: the money was spent and the returned
          // stock stands in for it. Skip every purchase-cost entry that
          // belongs to a retained line — the modern OrderPurchase entry
          // (effect key `exp-<lineId>`) and legacy OrderDirectPurchase
          // entries, which may carry the line id as their source id
          // instead of an effect key.
          const retainedKeys = new Set(
            [...retainedLineIds].map((lineId) => lineId.toLowerCase()),
          );
          for (const entry of cashEntries) {
            if (
              (entry.sourceKind === 'OrderPurchase' ||
                entry.sourceKind === 'OrderDirectPurchase') &&
              ((entry.effectKey?.startsWith('exp-') &&
                retainedKeys.has(entry.effectKey.slice(4).toLowerCase())) ||
                (entry.sourceId != null && retainedKeys.has(entry.sourceId.toLowerCase())))
            )
              continue;
            const skipWalletUpdate = order.accountingVersion >= 2 && entry.currency === 'EGP';
            await reverseCashEntry(tx, entry.id, operationId, `cash-${entry.id}`, now, {
              skipWalletUpdate,
            });
          }
          await tx.exec(
            `UPDATE pin SET status=CASE WHEN pin.was_returned=1 THEN N'Returned' ELSE N'InStock' END,
        sold_at=NULL,sold_order_id=NULL
        FROM pins pin JOIN order_line_pins lp ON lp.pin_id=pin.id JOIN order_lines line ON line.id=lp.order_line_id
        WHERE line.order_id=@id AND pin.sold_order_id=@id AND lp.released_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM dbo.products p WHERE p.id=pin.product_id
            AND p.subcategory_id='70AA0000-0000-4000-8000-000000000002')`,
            { id },
          );
          if (this.stock) await this.stock.queueRestore(tx, id);
          await tx.exec(
            `UPDATE lp SET released_at=@now FROM order_line_pins lp JOIN order_lines line ON line.id=lp.order_line_id
        WHERE line.order_id=@id AND lp.released_at IS NULL`,
            { id, now },
          );
          await tx.exec(
            `UPDATE debts SET status=N'Cancelled',cancelled_at=@now WHERE order_id=@id AND cancelled_at IS NULL`,
            { id, now },
          );
          await tx.exec(
            `UPDATE orders SET status=N'Cancelled',cancelled_at=@now,cancel_operation_id=@operationId WHERE id=@id`,
            { id, now, operationId },
          );
          await tx.exec(
            `UPDATE orders SET refunded_amount=COALESCE((
              SELECT SUM(CAST(amount AS decimal(18,4))) FROM order_payments WHERE order_id=@id
            ),0) WHERE id=@id`,
            { id },
          );
          await appendAudit(tx, {
            action: AuditAction.OrderCancel,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: { orderId: id },
            createdAt: now,
          });
          return { id, status: 'Cancelled' as const };
        },
      ),
    );
    if (this.stock) {
      try {
        await this.stock.recover(`mt:restore:${id}`);
      } catch {
        /* Cancellation committed; remote restoration remains pending. */
      }
    }
    return result;
  }

  private async restoreExternalCodes(tx: Sql, orderId: string, now: Date): Promise<Set<string>> {
    const lines = await tx.query<{
      id: string;
      productId: string;
      externalCodesCipher: string | null;
      externalCodesIv: string | null;
      unitCost: string;
      lineCostUsd: string | null;
    }>(
      `SELECT id, product_id AS productId, external_codes_cipher AS externalCodesCipher,
              external_codes_iv AS externalCodesIv, CONVERT(varchar(30), unit_cost) AS unitCost,
              CONVERT(varchar(40),line_cost_usd_snapshot) AS lineCostUsd
       FROM order_lines WITH (UPDLOCK,HOLDLOCK)
       WHERE order_id=@orderId AND source=N'External' AND product_id IS NOT NULL AND external_codes_cipher IS NOT NULL`,
      { orderId },
    );
    const retained = new Set<string>();
    const cards: { productId: string; code: string; hash: string; cost: string }[] = [];
    for (const line of lines) {
      if (!line.externalCodesCipher || !line.externalCodesIv) continue;
      const codes: unknown = JSON.parse(
        this.cipher.decrypt(line.externalCodesCipher, line.externalCodesIv),
      );
      if (!Array.isArray(codes) || !codes.every((code) => typeof code === 'string'))
        throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Invalid external cards', 409);
      if (codes.length === 0) continue;
      retained.add(line.id);
      // The rounded unit cost cannot reconstruct every four-decimal line total.
      // Preserve its exact USD value when the delivered codes return to stock.
      const totalCost = new Decimal(
        line.lineCostUsd ?? new Decimal(line.unitCost).times(codes.length),
      );
      const unitCost = totalCost.div(codes.length).toDecimalPlaces(4, Decimal.ROUND_DOWN);
      let remainingCost = totalCost;
      for (const [index, raw] of codes.entries()) {
        const code = normalizePinCode(raw);
        if (!code) throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Invalid external card', 409);
        cards.push({
          productId: line.productId,
          code,
          hash: this.cipher.hash(code),
          cost: (index === codes.length - 1 ? remainingCost : unitCost).toFixed(4),
        });
        remainingCost = remainingCost.minus(unitCost);
      }
    }
    if (cards.length === 0) return retained;
    if (new Set(cards.map((card) => card.hash)).size !== cards.length)
      throw new DomainError(ErrorCode.PIN_NOT_AVAILABLE, 'Duplicate external cards', 409);
    for (let offset = 0; offset < cards.length; offset += 100) {
      const chunk = cards.slice(offset, offset + 100);
      const hashes = inList(
        'hash',
        chunk.map((card) => card.hash),
      );
      const existing = await tx.query<{ codeHash: string }>(
        `SELECT code_hash AS codeHash FROM pins WITH (UPDLOCK,HOLDLOCK) WHERE code_hash IN (${hashes.clause})`,
        hashes.params,
      );
      if (existing.length > 0)
        throw new DomainError(
          ErrorCode.PIN_NOT_AVAILABLE,
          'External card already exists in stock',
          409,
        );
      const params: Record<string, string | number | Date> = { now };
      const values = chunk.map((card, index) => {
        const encrypted = this.cipher.encrypt(card.code);
        params[`id${index}`] = randomUUID();
        params[`productId${index}`] = card.productId;
        params[`codeCipher${index}`] = encrypted.cipher;
        params[`codeIv${index}`] = encrypted.iv;
        params[`codeHash${index}`] = card.hash;
        params[`keyVersion${index}`] = encrypted.keyVersion;
        params[`costPrice${index}`] = card.cost;
        return `(@id${index}, @productId${index}, @codeCipher${index}, @codeIv${index}, @codeHash${index}, @keyVersion${index}, @costPrice${index}, N'Returned', @now, 1, @now)`;
      });
      try {
        await tx.exec(
          `INSERT INTO pins (id, product_id, code_cipher, code_iv, code_hash, key_version,
                           cost_price, status, added_at, was_returned, returned_at)
         VALUES ${values.join(', ')}`,
          params,
        );
      } catch (error) {
        if (isUniqueViolation(error))
          throw new DomainError(
            ErrorCode.PIN_NOT_AVAILABLE,
            'External card already exists in stock',
            409,
          );
        throw error;
      }
    }
    return retained;
  }

  // ── Task 7 §17: cancelled one-off codes pool ─────────────────────────────

  /** Rewrite a line's encrypted code blob (NULL columns when empty). */
  private async rewriteLineCodes(tx: Sql, lineId: string, codes: string[]) {
    if (codes.length === 0) {
      await tx.exec(
        `UPDATE order_lines SET external_codes_cipher = NULL, external_codes_iv = NULL,
                external_codes_key_version = NULL WHERE id = @id`,
        { id: lineId },
      );
      return;
    }
    const encrypted = this.cipher.encrypt(JSON.stringify(codes));
    await tx.exec(
      `UPDATE order_lines SET external_codes_cipher = @cipher, external_codes_iv = @iv,
              external_codes_key_version = @keyVersion WHERE id = @id`,
      {
        id: lineId,
        cipher: encrypted.cipher,
        iv: encrypted.iv,
        keyVersion: encrypted.keyVersion,
      },
    );
  }

  /**
   * On cancel of an "Others" Cards order: register each one-off line's live
   * codes (blob minus the returned tail) in dbo.cancelled_order_codes as
   * InAir, with the same per-code cost split restoreExternalCodes uses.
   * Hashes + state only — the plaintext stays in the line's blob.
   */
  private async registerInAirPool(tx: Sql, orderId: string, now: Date) {
    const lines = await tx.query<{
      id: string;
      cipher: string;
      iv: string;
      lineCostUsdSnapshot: string;
      returnedQuantity: number;
    }>(
      `SELECT id, external_codes_cipher AS cipher, external_codes_iv AS iv,
              CONVERT(varchar(40), line_cost_usd_snapshot) AS lineCostUsdSnapshot,
              returned_quantity AS returnedQuantity
       FROM order_lines
       WHERE order_id = @orderId AND source = N'External' AND product_id IS NULL
         AND external_codes_cipher IS NOT NULL`,
      { orderId },
    );
    for (const line of lines) {
      const parsed: unknown = JSON.parse(this.cipher.decrypt(line.cipher, line.iv));
      if (!Array.isArray(parsed)) continue;
      const codes = parsed.filter(
        (code): code is string => typeof code === 'string' && Boolean(code.trim()),
      );
      const live = codes.slice(0, Math.max(0, codes.length - line.returnedQuantity));
      if (live.length === 0) continue;
      // Cost split identical to restoreExternalCodes: line cost divided by
      // the FULL blob count (ROUND_DOWN, 4dp), last code takes the remainder.
      const lineCost = new Decimal(line.lineCostUsdSnapshot);
      const perCode = codes.length
        ? lineCost.div(codes.length).toDecimalPlaces(4, Decimal.ROUND_DOWN)
        : new Decimal(0);
      const rows: { hash: string; cost: string }[] = [];
      let assigned = new Decimal(0);
      live.forEach((code, index) => {
        const isLast = index === codes.length - 1;
        const cost = isLast ? lineCost.minus(assigned) : perCode;
        if (!isLast) assigned = assigned.plus(perCode);
        rows.push({ hash: this.cipher.hash(normalizePinCode(code)), cost: cost.toFixed(4) });
      });
      for (let offset = 0; offset < rows.length; offset += 100) {
        const chunk = rows.slice(offset, offset + 100);
        const params: Record<string, SqlValue> = { orderId, lineId: line.id, now };
        const values = chunk.map((row, index) => {
          params[`hash${index}`] = row.hash;
          params[`cost${index}`] = row.cost;
          return `(NEWID(), @orderId, @lineId, @hash${index}, @cost${index}, N'InAir', @now)`;
        });
        try {
          await tx.exec(
            `INSERT INTO cancelled_order_codes
               (id, order_id, order_line_id, code_hash, unit_cost_usd, status, created_at)
             VALUES ${values.join(', ')}`,
            params,
          );
        } catch (error) {
          // Same code text on two different cancelled orders: the unique
          // hash index aborts the cancel — an admin data decision (§17.6).
          if (isUniqueViolation(error)) {
            throw new DomainError(
              ErrorCode.CONFLICT,
              'A code on this order already awaits export from another cancelled order',
              409,
            );
          }
          throw error;
        }
      }
    }
  }

  /**
   * §17.5 manual-paste guard: a typed code whose hash matches an unclaimed
   * InAir pool row is rejected and pointed at the export flow. Hashes the
   * same draft claims are exempt (the claim path validates them itself).
   */
  private async assertCodesNotInAir(tx: Sql, codes: string[], exempt: Set<string>) {
    const hashes = [
      ...new Set(codes.map((code) => this.cipher.hash(normalizePinCode(code)))),
    ].filter((hash) => !exempt.has(hash.toLowerCase()));
    for (let offset = 0; offset < hashes.length; offset += 100) {
      const chunk = inList('hash', hashes.slice(offset, offset + 100));
      const rows = await tx.query<{ codeHash: string }>(
        `SELECT code_hash AS codeHash FROM cancelled_order_codes
         WHERE status = N'InAir' AND code_hash IN (${chunk.clause})`,
        chunk.params,
      );
      if (rows.length > 0) {
        throw new DomainError(
          ErrorCode.CONFLICT,
          'One of these codes is awaiting export from a cancelled order. Use the export actions on the cancelled order instead of typing the code here.',
          409,
        );
      }
    }
  }

  /**
   * §17.3 claim consumption inside create(): lock the cancelled source line
   * and its InAir pool rows, verify the claimed hashes are exactly pool rows
   * AND in the source blob's live prefix, take the plaintext from the blob,
   * flip the pool rows to ExportedOrder and rewrite the source blob to the
   * unexported remainder. Returns the claimed plaintext codes.
   */
  private async resolveClaimCodes(
    tx: Sql,
    claim: { sourceLineId: string; codeHashes: string[] },
    destOrderId: string,
    destLineId: string,
    actor: Actor,
  ): Promise<string[]> {
    const source = await tx.one<{
      orderId: string;
      orderStatus: string;
      cipher: string | null;
      iv: string | null;
      returnedQuantity: number;
    }>(
      `SELECT l.order_id AS orderId, o.status AS orderStatus,
              l.external_codes_cipher AS cipher, l.external_codes_iv AS iv,
              l.returned_quantity AS returnedQuantity
       FROM order_lines l WITH (UPDLOCK, HOLDLOCK)
       JOIN orders o ON o.id = l.order_id
       WHERE l.id = @id AND l.product_id IS NULL AND l.source = N'External'`,
      { id: claim.sourceLineId },
    );
    if (!source || source.orderStatus !== 'Cancelled' || !source.cipher || !source.iv) {
      throw new DomainError(ErrorCode.CONFLICT, 'Claimed codes are no longer available', 409);
    }
    const parsed: unknown = JSON.parse(this.cipher.decrypt(source.cipher, source.iv));
    if (!Array.isArray(parsed) || !parsed.every((code) => typeof code === 'string')) {
      throw new DomainError(ErrorCode.CONFLICT, 'Claimed codes are no longer available', 409);
    }
    const live = parsed.slice(0, Math.max(0, parsed.length - source.returnedQuantity));
    const wanted = new Set(claim.codeHashes.map((hash) => hash.toLowerCase()));
    const pool = await tx.query<{ id: string; codeHash: string }>(
      `SELECT id, code_hash AS codeHash FROM cancelled_order_codes WITH (UPDLOCK, HOLDLOCK)
       WHERE order_line_id = @lineId AND status = N'InAir'`,
      { lineId: claim.sourceLineId },
    );
    const poolByHash = new Map(pool.map((row) => [row.codeHash.toLowerCase(), row.id]));
    const claimed: string[] = [];
    const claimedPoolIds: string[] = [];
    for (const code of live) {
      const hash = this.cipher.hash(normalizePinCode(code));
      if (wanted.has(hash)) {
        claimed.push(code);
        const poolId = poolByHash.get(hash);
        if (poolId) claimedPoolIds.push(poolId);
      }
    }
    if (claimed.length !== wanted.size || claimedPoolIds.length !== wanted.size) {
      throw new DomainError(ErrorCode.CONFLICT, 'Claimed codes are no longer available', 409);
    }
    const ids = inList('pool', claimedPoolIds);
    const now = new Date();
    await tx.exec(
      `UPDATE cancelled_order_codes
       SET status = N'ExportedOrder', destination_order_id = @orderId,
           destination_line_id = @lineId, exported_by = @by, exported_at = @now
       WHERE id IN (${ids.clause})`,
      { ...ids.params, orderId: destOrderId, lineId: destLineId, by: actor.userId, now },
    );
    const remainingLive = live.filter(
      (code) => !wanted.has(this.cipher.hash(normalizePinCode(code))),
    );
    const tail = parsed.slice(Math.max(0, parsed.length - source.returnedQuantity));
    await this.rewriteLineCodes(tx, claim.sourceLineId, [...remainingLive, ...tail]);
    await appendAudit(tx, {
      action: AuditAction.OrderCodesExportOrder,
      userId: actor.userId,
      ipAddress: actor.ipAddress,
      metadata: {
        orderId: source.orderId,
        lineId: claim.sourceLineId,
        count: claimed.length,
        destinationOrderId: destOrderId,
      },
      createdAt: now,
    });
    return claimed;
  }

  /**
   * §17.2 export-to-stock: import the selected in-air codes into a catalog
   * product through the inventory import pipeline (which posts the new
   * StockPurchase expense at export time), flip the pool rows and rewrite
   * the source blob — all in ONE transaction.
   */
  async exportCodesToStock(
    orderId: string,
    input: {
      operationId: string;
      lineId: string;
      codeHashes: string[];
      productId: string;
      vendorId?: string | null;
      unitCost?: string | null;
    },
    actor: Actor,
  ) {
    if (!this.inventory) {
      throw new DomainError(ErrorCode.CONFLICT, 'Stock export is not configured', 409);
    }
    const inventory = this.inventory;
    return this.db.transaction(async (tx) =>
      runFinancialOperation(
        tx,
        {
          operationId: input.operationId,
          kind: 'OrderCodesExportStock',
          canonicalPayload: {
            orderId,
            lineId: input.lineId,
            codeHashes: input.codeHashes,
            productId: input.productId,
          },
        },
        async () => {
          const order = await tx.one<{ id: string; status: string; number: number }>(
            `SELECT id, status, number FROM orders WITH (UPDLOCK, HOLDLOCK) WHERE id = @id`,
            { id: orderId },
          );
          if (!order) throw new DomainError(ErrorCode.NOT_FOUND, 'Order not found', 404);
          if (order.status !== 'Cancelled') {
            throw new DomainError(
              ErrorCode.CONFLICT,
              'Codes can only be exported from a cancelled order',
              409,
            );
          }
          const line = await tx.one<{
            cipher: string | null;
            iv: string | null;
            returnedQuantity: number;
          }>(
            `SELECT external_codes_cipher AS cipher, external_codes_iv AS iv,
                    returned_quantity AS returnedQuantity
             FROM order_lines WITH (UPDLOCK, HOLDLOCK)
             WHERE id = @lineId AND order_id = @orderId AND product_id IS NULL
               AND source = N'External'`,
            { lineId: input.lineId, orderId },
          );
          if (!line || !line.cipher || !line.iv) {
            throw new DomainError(ErrorCode.NOT_FOUND, 'Line not found', 404);
          }
          const wanted = [...new Set(input.codeHashes.map((hash) => hash.toLowerCase()))];
          const hashParams = inList('hash', wanted);
          const pool = await tx.query<{ id: string; codeHash: string; unitCostUsd: string }>(
            `SELECT id, code_hash AS codeHash, CONVERT(varchar(40), unit_cost_usd) AS unitCostUsd
             FROM cancelled_order_codes WITH (UPDLOCK, HOLDLOCK)
             WHERE order_line_id = @lineId AND status = N'InAir'
               AND code_hash IN (${hashParams.clause})`,
            { lineId: input.lineId, ...hashParams.params },
          );
          if (pool.length !== wanted.length) {
            throw new DomainError(
              ErrorCode.CONFLICT,
              'Some selected codes are no longer awaiting export',
              409,
            );
          }
          const parsed: unknown = JSON.parse(this.cipher.decrypt(line.cipher, line.iv));
          if (!Array.isArray(parsed) || !parsed.every((code) => typeof code === 'string')) {
            throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Invalid external cards', 409);
          }
          const live = parsed.slice(0, Math.max(0, parsed.length - line.returnedQuantity));
          const plaintextByHash = new Map<string, string>();
          for (const code of live) {
            plaintextByHash.set(this.cipher.hash(normalizePinCode(code)), code);
          }
          const rows = wanted.map((hash, index) => {
            const code = plaintextByHash.get(hash);
            const poolRow = pool.find((row) => row.codeHash.toLowerCase() === hash);
            if (!code || !poolRow) {
              throw new DomainError(
                ErrorCode.CONFLICT,
                'A selected code is no longer on the cancelled order',
                409,
              );
            }
            return {
              line: index + 1,
              code,
              cost: input.unitCost ?? poolRow.unitCostUsd,
              poolId: poolRow.id,
            };
          });
          const now = new Date();
          const result = await inventory.importWithin(
            tx,
            {
              productId: input.productId,
              vendorId: input.vendorId ?? null,
              rows: rows.map(({ line: rowLine, code, cost }) => ({ line: rowLine, code, cost })),
              note: `export from cancelled order #${order.number}`,
            },
            actor,
            input.operationId,
            now,
            new Set(wanted),
          );
          if (result.rejected.length > 0 || result.imported.length !== rows.length) {
            throw new DomainError(
              ErrorCode.CONFLICT,
              'A selected code already exists in stock; resolve the duplication before exporting',
              409,
            );
          }
          const pinByLine = new Map(result.imported.map((pin) => [pin.line, pin.id]));
          for (const row of rows) {
            await tx.exec(
              `UPDATE cancelled_order_codes
               SET status = N'ExportedStock', destination_pin_id = @pinId,
                   export_batch_id = @batchId, exported_by = @by, exported_at = @now
               WHERE id = @id`,
              {
                pinId: pinByLine.get(row.line)!,
                batchId: result.batchId,
                by: actor.userId,
                now,
                id: row.poolId,
              },
            );
          }
          const remainingLive = live.filter(
            (code) => !wanted.includes(this.cipher.hash(normalizePinCode(code))),
          );
          const tail = parsed.slice(Math.max(0, parsed.length - line.returnedQuantity));
          await this.rewriteLineCodes(tx, input.lineId, [...remainingLive, ...tail]);
          await appendAudit(tx, {
            action: AuditAction.OrderCodesExportStock,
            userId: actor.userId,
            ipAddress: actor.ipAddress,
            metadata: { orderId, lineId: input.lineId, count: rows.length, batchId: result.batchId },
            createdAt: now,
          });
          return { batchId: result.batchId, exported: rows.length, totalCostUsd: result.totalCostUsd };
        },
      ),
    );
  }

  async returnItems(
    id: string,
    input: {
      pinIds: string[];
      external: { lineId: string; quantity: number }[];
      refundAmount: string;
    },
    actor: { userId: string; ipAddress: string | null },
  ) {
    const order = await this.orderBase(id);
    if (order.status === 'Cancelled' || order.status === 'Returned') {
      throw new DomainError(ErrorCode.ORDER_NOT_RETURNABLE, 'Order cannot be returned', 409);
    }
    const refund = parseMoney(input.refundAmount);
    const returning = input.pinIds.length > 0 || input.external.some((item) => item.quantity > 0);
    if (!returning && refund.isZero()) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400);
    }
    const now = new Date();
    await this.db.transaction(async (tx) => {
      if (input.pinIds.length > 0) {
        const ids = inList('pin', input.pinIds);
        const links = await tx.query<{ id: string; pinId: string }>(
          `SELECT lp.id, lp.pin_id AS pinId
           FROM order_line_pins lp
           JOIN order_lines line ON line.id = lp.order_line_id
           JOIN pins pin ON pin.id = lp.pin_id
           WHERE line.order_id = @id
             AND lp.pin_id IN (${ids.clause})
             AND lp.returned_at IS NULL
             AND pin.status = N'Sold'`,
          { id, ...ids.params },
        );
        if (links.length !== new Set(input.pinIds).size) {
          throw new DomainError(ErrorCode.PIN_NOT_AVAILABLE, 'Pin cannot be returned', 409);
        }
        await tx.exec(
          `UPDATE order_line_pins SET returned_at = @now WHERE id IN (${
            inList(
              'link',
              links.map((link) => link.id),
            ).clause
          })`,
          {
            now,
            ...inList(
              'link',
              links.map((link) => link.id),
            ).params,
          },
        );
        await tx.exec(
          `UPDATE pins SET status = N'Returned', was_returned = 1, returned_at = @now WHERE id IN (${ids.clause})`,
          { now, ...ids.params },
        );
      }
      const lines = await this.linesForOrder(id);
      for (const item of input.external) {
        const line = lines.find((entry) => entry.id === item.lineId && entry.source === 'External');
        if (!line) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
        const next = line.returnedQuantity + item.quantity;
        if (next > line.quantity) {
          throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
            { path: 'quantity', code: 'too_large' },
          ]);
        }
        await tx.exec(`UPDATE order_lines SET returned_quantity = @next WHERE id = @id`, {
          id: line.id,
          next,
        });
      }
      const refunded = parseMoney(order.refundedAmount).plus(refund);
      const counts = await tx.one<{ total: number; returned: number }>(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN lp.returned_at IS NULL THEN 0 ELSE 1 END), 0) AS returned
         FROM order_line_pins lp
         JOIN order_lines line ON line.id = lp.order_line_id
         WHERE line.order_id = @id`,
        { id },
      );
      const externalOpen = lines
        .filter((line) => line.source === 'External')
        .some((line) => {
          const extra = input.external.find((item) => item.lineId === line.id)?.quantity ?? 0;
          return line.returnedQuantity + extra < line.quantity;
        });
      await tx.exec(
        `UPDATE orders SET refunded_amount = @refunded, status = @status WHERE id = @id`,
        {
          id,
          refunded: toStorageString(refunded),
          status: returning
            ? (counts?.total ?? 0) === (counts?.returned ?? 0) && !externalOpen
              ? 'Returned'
              : 'PartiallyReturned'
            : order.status,
        },
      );
      await appendAudit(tx, {
        action: AuditAction.OrderReturn,
        userId: actor.userId,
        ipAddress: actor.ipAddress,
        metadata: { orderId: id, pins: input.pinIds.length },
        createdAt: now,
      });
    });
  }

  async addPayment(
    id: string,
    input: { amount: string; date: string; note?: string | null; operationId?: string },
    actor: { userId: string; ipAddress: string | null },
  ) {
    const operationId = input.operationId || randomUUID();
    return this.db.transaction(async (tx) => {
      return runFinancialOperation(
        tx,
        {
          operationId,
          kind: 'OrderPayment',
          canonicalPayload: {
            orderId: id,
            amount: input.amount,
            date: input.date,
            note: input.note ?? null,
          },
        },
        async () => {
          return recordOrderReceipt(tx, this.wallets, {
            operationId,
            orderId: id,
            amount: input.amount,
            date: new Date(input.date),
            note: input.note,
            initial: false,
            actor,
          });
        },
      );
    });
  }

  private async orderBase(id: string): Promise<OrderRow> {
    const order = await this.db.one<OrderRow>(
      `SELECT id, number, date, contact_id AS contactId, customer_name AS customerName,
              ISNULL(sale_currency, N'USD') AS saleCurrency,
              ISNULL(accounting_version, 1) AS accountingVersion,
              CONVERT(varchar(40), selling_rate_snapshot) AS sellingRateSnapshot,
              CONVERT(varchar(40), usd_list_total) AS usdListTotal,
              CONVERT(varchar(40), cost_usd_snapshot) AS costUsdSnapshot,
              CONVERT(varchar(40), total_sell_price) AS totalSellPrice,
              CONVERT(varchar(40), paid_amount) AS paidAmount,
              CONVERT(varchar(40), refunded_amount) AS refundedAmount,
              status, notes
       FROM orders WHERE id = @id`,
      { id },
    );
    if (!order) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
    return order;
  }

  private linesForOrder(id: string): Promise<LineRow[]> {
    return this.db.query<LineRow>(
      `SELECT l.id, l.product_id AS productId,
              g.id AS gameId, g.name_ar AS gameNameAr, g.name_en AS gameNameEn,
              s.name_ar AS subcategoryNameAr, s.name_en AS subcategoryNameEn,
              p.name_ar AS productNameAr, p.name_en AS productNameEn, l.source,
              l.quantity, l.returned_quantity AS returnedQuantity, CONVERT(varchar(40), l.unit_cost) AS unitCost,
              l.vendor_name AS vendorName, l.external_codes_cipher AS externalCodesCipher, l.external_codes_iv AS externalCodesIv,
              l.sort_order AS sortOrder,
              l.purchase_asset_snapshot AS purchaseAssetSnapshot,
              CONVERT(varchar(40), l.native_unit_cost_snapshot) AS nativeUnitCostSnapshot,
              CONVERT(varchar(40), l.native_units_total) AS nativeUnitsTotal,
              CONVERT(varchar(40), l.usd_per_unit_snapshot) AS usdPerUnitSnapshot,
              CONVERT(varchar(40), l.line_cost_usd_snapshot) AS lineCostUsdSnapshot,
              CONVERT(varchar(40), l.sell_unit_usd_snapshot) AS sellUnitUsdSnapshot,
              CONVERT(varchar(40), l.sell_total_snapshot) AS sellTotalSnapshot,
              l.game_name_snapshot AS gameNameSnapshot,
              l.subcategory_name_snapshot AS subcategoryNameSnapshot,
              l.product_name_snapshot AS productNameSnapshot,
              l.fulfillment_kind_snapshot AS fulfillmentKindSnapshot
       FROM order_lines l
       LEFT JOIN products p ON p.id = l.product_id
       LEFT JOIN subcategories s ON s.id = p.subcategory_id
       LEFT JOIN games g ON g.id = s.game_id
       WHERE l.order_id = @id ORDER BY l.sort_order`,
      { id },
    );
  }

  private async pinTotalForOrder(id: string, productId: string | null): Promise<number> {
    const row = await this.db.one<{ total: number }>(
      `SELECT COUNT(*) AS total
       FROM order_line_pins lp
       JOIN order_lines line ON line.id = lp.order_line_id
       WHERE line.order_id = @id AND (@productId IS NULL OR line.product_id = @productId)`,
      { id, productId },
    );
    return row?.total ?? 0;
  }

  private pagedPinsForOrder(
    id: string,
    page: number,
    pageSize: number,
    productId: string | null,
  ): Promise<PagedPinRow[]> {
    return this.db.query<PagedPinRow>(
      `SELECT lp.id, lp.order_line_id AS orderLineId, lp.pin_id AS pinId,
              CONVERT(varchar(40), lp.cost_snapshot) AS costSnapshot, lp.returned_at AS returnedAt,
              pin.code_cipher AS codeCipher, pin.code_iv AS codeIv, pin.was_returned AS wasReturned,
              pin.status, l.product_id AS productId,
              g.id AS gameId, g.name_ar AS gameNameAr, g.name_en AS gameNameEn,
              s.name_ar AS subcategoryNameAr, s.name_en AS subcategoryNameEn,
              p.name_ar AS productNameAr, p.name_en AS productNameEn
       FROM order_line_pins lp
       JOIN order_lines l ON l.id = lp.order_line_id
       JOIN products p ON p.id = l.product_id
       JOIN subcategories s ON s.id = p.subcategory_id
       JOIN games g ON g.id = s.game_id
       JOIN pins pin ON pin.id = lp.pin_id
       WHERE l.order_id = @id AND (@productId IS NULL OR l.product_id = @productId)
       ORDER BY l.sort_order, lp.id
       OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`,
      { id, productId, offset: (page - 1) * pageSize, pageSize },
    );
  }

  private allPinsForOrder(id: string, productId: string | null): Promise<PagedPinRow[]> {
    return this.db.query<PagedPinRow>(
      `SELECT lp.id, lp.order_line_id AS orderLineId, lp.pin_id AS pinId,
              CONVERT(varchar(40), lp.cost_snapshot) AS costSnapshot, lp.returned_at AS returnedAt,
              pin.code_cipher AS codeCipher, pin.code_iv AS codeIv, pin.was_returned AS wasReturned,
              pin.status, l.product_id AS productId,
              g.id AS gameId, g.name_ar AS gameNameAr, g.name_en AS gameNameEn,
              s.name_ar AS subcategoryNameAr, s.name_en AS subcategoryNameEn,
              p.name_ar AS productNameAr, p.name_en AS productNameEn
       FROM order_line_pins lp
       JOIN order_lines l ON l.id = lp.order_line_id
       JOIN products p ON p.id = l.product_id
       JOIN subcategories s ON s.id = p.subcategory_id
       JOIN games g ON g.id = s.game_id
       JOIN pins pin ON pin.id = lp.pin_id
       WHERE l.order_id = @id AND (@productId IS NULL OR l.product_id = @productId)
       ORDER BY l.sort_order, lp.id`,
      { id, productId },
    );
  }

  private async paymentsForOrder(id: string) {
    const payments = await this.db.query<{
      id: string;
      amount: string;
      refundedAmount: string;
      effectiveAmount: string;
      date: Date;
      note: string | null;
    }>(
      `SELECT p.id, CONVERT(varchar(40),p.amount) AS amount,p.date,p.note,
        CONVERT(varchar(40),COALESCE(r.refundAmount,0)) refundedAmount,
        CONVERT(varchar(40),p.amount-COALESCE(r.refundAmount,0)) effectiveAmount
        FROM order_payments p LEFT JOIN ${orderPaymentRefundsSql} r ON r.payment_id=p.id
        WHERE p.order_id = @id ORDER BY p.date,p.id`,
      { id },
    );
    return payments.map((payment) => ({ ...payment, date: payment.date.toISOString() }));
  }

  private async profitForOrder(id: string, order: OrderRow) {
    if (order.accountingVersion >= 2) {
      const cash = await this.db.one<{ amount: string }>(
        `SELECT CONVERT(varchar(40),COALESCE(SUM(CASE WHEN t.type=N'income' THEN t.amount ELSE -t.amount END),0)) AS amount
        FROM transactions t LEFT JOIN transactions original ON original.id=t.reversal_of
        WHERE t.currency=N'USD' AND t.voided_at IS NULL AND
        ((t.source_kind IN (N'OrderReceipt',N'OrderPurchase',N'OrderCostAdjustment',N'OrderRefund') AND t.source_id=@id) OR
         (original.source_kind IN (N'OrderReceipt',N'OrderPurchase',N'OrderCostAdjustment',N'OrderRefund') AND original.source_id=@id))`,
        { id },
      );
      const conversions = await this.db.one<{ amount: string }>(
        `SELECT CONVERT(varchar(40),COALESCE(SUM(CASE WHEN a.reversal_of IS NULL THEN a.usd_amount ELSE -a.usd_amount END),0)) AS amount
        FROM egp_allocations a JOIN wallet_entries e ON e.id=a.receipt_entry_id WHERE e.order_id=@id`,
        { id },
      );
      const sellTotalUsd = new Decimal(
        order.saleCurrency === 'USD' ? order.totalSellPrice : (order.usdListTotal ?? '0'),
      );
      const costUsd = new Decimal(order.costUsdSnapshot ?? '0');
      const totalSell = new Decimal(order.totalSellPrice);
      const netPaid = new Decimal(order.paidAmount).minus(order.refundedAmount || '0');
      const paidRatio =
        totalSell.gt(0) && sellTotalUsd.gt(0)
          ? Decimal.min(1, Decimal.max(0, netPaid.div(totalSell)))
          : new Decimal(0);
      const effectivePaidUsd =
        order.saleCurrency === 'USD' ? Decimal.max(0, netPaid) : sellTotalUsd.times(paidRatio);

      const expectedProfit = sellTotalUsd.minus(costUsd).toFixed(4);
      const realizedProfit = effectivePaidUsd.minus(costUsd).toFixed(4);
      const orderProfit = order.status === 'Completed' ? expectedProfit : realizedProfit;
      // Cancelled: every money movement is reversed, so profit is 0 — not
      // -cost (see summary()). Cost/revenue fields stay as recorded.
      const cancelled = order.status === 'Cancelled';

      return {
        totalCost: order.costUsdSnapshot ?? '0.0000',
        costUsdSnapshot: order.costUsdSnapshot ?? '0.0000',
        cashContributionUsd: new Decimal(cash?.amount ?? '0')
          .plus(conversions?.amount ?? '0')
          .toFixed(4),
        estimatedMarginUsd: cancelled ? '0.0000' : expectedProfit,
        expectedProfitUsd: cancelled ? '0.0000' : expectedProfit,
        realizedProfitUsd: cancelled ? '0.0000' : realizedProfit,
        profit: cancelled ? '0.0000' : orderProfit,
        netSellPrice: order.totalSellPrice,
      };
    }
    const [stockCosts, externalLines] = await Promise.all([
      this.db.query<{ costSnapshot: string }>(
        `SELECT CONVERT(varchar(40), lp.cost_snapshot) AS costSnapshot
         FROM order_line_pins lp
         JOIN order_lines line ON line.id = lp.order_line_id
         WHERE line.order_id = @id AND lp.returned_at IS NULL`,
        { id },
      ),
      this.db.query<{ quantity: number; returnedQuantity: number; unitCost: string }>(
        `SELECT quantity, returned_quantity AS returnedQuantity, CONVERT(varchar(40), unit_cost) AS unitCost
         FROM order_lines WHERE order_id = @id AND source = N'External'`,
        { id },
      ),
    ]);
    const result = calculateProfit({
      stockCosts: stockCosts.map((row) => row.costSnapshot),
      externalLines: externalLines.map((line) => ({
        quantity: line.quantity - line.returnedQuantity,
        unitCost: line.unitCost,
      })),
      totalSellPrice: order.totalSellPrice,
      refundedAmount: order.refundedAmount,
    });
    // Cancelled: profit is 0, not -cost (see summary()); cost and net sell
    // price stay as recorded.
    if (order.status === 'Cancelled') {
      return {
        ...result,
        profit: '0.0000',
        margin: new Decimal(result.netSellPrice).isZero() ? null : '0.000000',
      };
    }
    return result;
  }

  private summary(order: OrderRow) {
    const profit = calculateProfit({
      stockCosts: [],
      externalLines: [],
      totalSellPrice: order.totalSellPrice,
      refundedAmount: order.refundedAmount,
    });
    // v2 orders mirror profitForOrder (order detail): a missing cost snapshot
    // counts as zero cost there, so the list must do the same — otherwise the
    // list reports null profit (rendered as 0) for an order whose detail page
    // shows the paid-portion profit. One-off ("Others") orders are always v2.
    const v2 = order.accountingVersion >= 2;
    const sellTotalUsd =
      order.costUsdSnapshot != null || v2
        ? new Decimal(
            order.saleCurrency === 'USD'
              ? order.totalSellPrice
              : (order.usdListTotal ??
                  (order.sellingRateSnapshot
                    ? new Decimal(order.totalSellPrice).div(order.sellingRateSnapshot).toFixed(4)
                    : new Decimal(order.totalSellPrice).div(50).toFixed(4))),
          )
        : null;
    const costUsd = order.costUsdSnapshot
      ? new Decimal(order.costUsdSnapshot)
      : v2
        ? new Decimal(0)
        : null;
    const totalSell = new Decimal(order.totalSellPrice);
    const netPaid = new Decimal(order.paidAmount).minus(order.refundedAmount || '0');
    const paidRatio =
      totalSell.gt(0) && sellTotalUsd != null
        ? Decimal.min(1, Decimal.max(0, netPaid.div(totalSell)))
        : new Decimal(1);
    const effectivePaidUsd =
      sellTotalUsd != null
        ? order.saleCurrency === 'USD'
          ? Decimal.max(0, netPaid)
          : sellTotalUsd.times(paidRatio)
        : null;

    // A cancelled order's money is fully reversed, so its API profit is 0 —
    // never -cost. Otherwise any consumer summing API profit counts every
    // cancelled order as a loss (the cards already render "—" for it).
    const cancelled = order.status === 'Cancelled';
    const expectedProfitUsd = cancelled
      ? '0.0000'
      : sellTotalUsd && costUsd
        ? sellTotalUsd.minus(costUsd).toFixed(4)
        : null;
    const realizedProfitUsd = cancelled
      ? '0.0000'
      : effectivePaidUsd && costUsd
        ? effectivePaidUsd.minus(costUsd).toFixed(4)
        : null;

    const tradingProfitUsd = cancelled
      ? '0.0000'
      : order.status === 'Completed'
        ? expectedProfitUsd
        : (realizedProfitUsd ?? expectedProfitUsd);

    return {
      id: order.id,
      number: order.number,
      date: order.date.toISOString(),
      customerName: order.customerName,
      saleCurrency: order.saleCurrency,
      accountingVersion: order.accountingVersion,
      totalSellPrice: order.totalSellPrice,
      paidAmount: order.paidAmount,
      refundedAmount: order.refundedAmount,
      status: order.status,
      netSellPrice: profit.netSellPrice,
      tradingProfitUsd,
      expectedProfitUsd,
      realizedProfitUsd,
    };
  }
}
