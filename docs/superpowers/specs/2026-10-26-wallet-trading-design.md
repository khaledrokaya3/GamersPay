# Wallet-funded trading and cash profit design

Date: 2026-10-26. Status: proposed technical design for review; this document does not authorize implementation.

Source: [prompt.md](../../../prompt.md), followed by the owner's accounting and cancellation clarifications in this conversation. Those clarifications override the prompt's earlier sale-minus-cost net profit language.

## 1. Requested behavior and confirmed decisions

- Games have one name and optional image. Subcategories determine Cards versus TopUp and purchase method: USD, Huawei points, or Chinese Yuan. Products store a native purchase price and USD selling price. EGP selling prices derive from an owner-configured EGP-per-USD rate.
- Huawei/Yuan pages record purchases, balances, spending, and latest USD-per-unit price. Each purchase reprices all remaining units at the new rate. Completed orders retain historical cost information.
- Orders follow game -> subcategory -> product quantities -> checkout. Cards come from stock or external purchase; TopUp is another fulfillment source. Fully paid is checked by default and allows anonymous customers. Partial payment requires a named customer and creates debt in the sale currency.
- Actual EGP receipts enter the EGP wallet; converting them deducts EGP and adds USD income. Changing the selling rate changes future quotes only. Actual conversion rate may differ from selling rate.
- Debts support USD/CNY/EGP. An order-linked EGP debt receipt credits the EGP wallet exactly once and waits for conversion.
- Details lose selection, partial returns, and refunds. Keep cancellation, card viewing/download, and applicable payment recording. Stock uses three horizontal selectors and retains count-removal TXT export.

**Confirmed accounting:** the owner clarified that buying points/Yuan is already an expense. At sale, calculate cost for information only and add the customer's full payment without deducting that cost again. This is a cash-based management measure; distinguish it from informational trading margin.

**Confirmed cancellation:** cancellation corrects a recorded order that might never have been fulfilled. Undo its recorded expense/income effects without requiring supplier/customer reversal confirmation. Restore its consumed units/stock. An unrelated earlier wallet purchase or stock import remains recorded.

**Confirmed migration direction:** keep old reports and start new rules at rollout. Existing stock remains usable; existing points/Yuan/EGP can be entered as opening balances without charging their purchases again. The detailed legacy compatibility and opening classification below are technical proposals implementing that direction.

## 2. Existing implementation, verified in the working tree

| Area         | Existing behavior and source anchors                                                                         | Implication                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog      | `routes/catalog.ts`; `CatalogService.tree/createGame/createSubcategory/createProduct`; web `CatalogPage.tsx` | Name-only games/subcategories, nullable `defaultSellPrice`, no purchase metadata/image flow. DB `games.icon_key` is not an implemented photo feature.                                                    |
| Orders       | `routes/orders.ts` schemas; `OrdersService.prepare/quote/create`                                             | Stock/External only; caller supplies total/paid amount; customer always required; `calculateProfit` subtracts stock/external costs.                                                                      |
| Payment      | `OrdersService.addPayment`; `FinanceService.addDebtPayment`                                                  | Separate paths mirror order/debt balances, without wallet postings/shared payment identity. Checks often happen before transactions.                                                                     |
| Cancellation | `OrdersService.cancel`                                                                                       | Returns stock and deletes linked debts/payments; old order payments remain; no Finance reversal.                                                                                                         |
| Pin history  | `docs/DATABASE_SCHEMA.sql`, `UQ_order_line_pins_pin`                                                         | One lifetime order link per pin. Cancelled links prevent resale. Stock restoration also needs a current-order ownership predicate.                                                                       |
| Inventory    | `InventoryService.importPins/importFile/removeByCount`; inventory routes                                     | Stores per-pin USD costs, but no Finance purchase expense. Batched import and duplicate classification exist. Count removal locks oldest InStock pins.                                                   |
| Finance      | `FinanceService.createDebt/insertDebtTransaction/listDebts`; finance routes                                  | Currency-free amounts. Manual debts create transactions; linked debt payments create order payments instead.                                                                                             |
| Reports      | `ReportsService.totals/series/cashflow/full`                                                                 | Profit = invoiced revenue minus order costs plus income minus expenses. Cashflow independently counts payments, transactions and pin purchases. New duplicate postings must replace these paths.         |
| Dashboard    | `DashboardPage.tsx` Huawei/Yuan cards/converter                                                              | Huawei uses `otherIncome`/`50000`; Yuan uses `tradingProfit`/`12800`; converter uses net profit/`18500`, hardcoded `0.01896`, USDT labels. Several USD values are labeled EGP. No wallet backend exists. |
| Contacts     | `ContactsService.detail`; web `ContactDetailPage`                                                            | Sums orders/debts as if all USD; must become currency-aware.                                                                                                                                             |
| Contracts    | API `shared/*`, web `contract/*`, local page DTOs                                                            | Mirrored helpers/schemas plus duplicated local DTOs. Introduce mirrored feature contracts for new shared shapes.                                                                                         |
| Infra        | `db/database.ts`, `context.ts`, `create-app.ts`, backup, Vercel build                                        | Sql values exclude Buffer; local attachments are not a durable new image strategy. Tracked `vercel-runtime.cjs` is generated from `dist/boot.js`.                                                        |

`PROJECT_MAP.md` and `FILE_INDEX.md` guided inspection; only relevant files/dependencies were opened. Existing local edits are the baseline and must be preserved.

Docs discrepancies: `ARCHITECTURE.md` describes a live converter although its rate is hardcoded. `CONVENTIONS.md` says schema source is undocumented although `FILE_INDEX.md` identifies `docs/DATABASE_SCHEMA.sql`. Correct these with implementation; no running architecture changed during this planning task.

## 3. Approaches

1. Balance columns plus more report formulas: fewer initial tables, but unreliable reconstruction of payment/cancellation/conversion history.
2. **Recommended: small wallet ledger plus source-linked Finance cash entries.** Keep existing services and SQL transactions, store immutable movements/cost snapshots, and give each cash effect one reporting source. Supports tracing and automatic rollback.
3. Full double-entry/general currency platform: unnecessary account configuration and migration for this private ledger.

The recommendation is an agent proposal. The owner confirmed accounting/cancellation behavior, not this technical architecture. No implementation or commit is included.

## 4. Accounting contract

### Cash profit and informational margin

For new events:

`netCashProfitUsd = USD customer receipts + USD realized from EGP sales receipts + other USD operating income - USD wallet purchases - USD stock imports - direct USD purchases - other USD operating expenses + signed cancellation corrections`.

Wallet spending/stock delivery creates no additional USD expense. EGP receipts are not USD income until conversion. Never silently add CNY/EGP to USD totals.

`estimatedMarginUsd = catalog sellUsdTotal - costUsdSnapshot` is informational. An order's cash contribution is its actual USD receipts/conversion proceeds minus only direct USD expenses created by that order. Neither field includes an allocated share of a separate earlier wallet purchase expense.

| Event                                        | Wallet/inventory                 | Finance                              | USD cash profit           |
| -------------------------------------------- | -------------------------------- | ------------------------------------ | ------------------------- |
| Buy 5,000 points for $100                    | +5,000; rate .02 USD/point       | USD expense 100                      | -100                      |
| Sell a 200-point top-up for $5 USD           | -200; informational cost $4      | USD income 5                         | +5, no $4 expense         |
| Cancel that sale                             | +200 at current global valuation | Reverse income 5                     | -5; $100 purchase remains |
| Import 10 accepted cards at $4/card          | +10 pins                         | USD expense 40                       | -40                       |
| Sell one imported card for $5                | Sell pin; informational cost $4  | USD income 5                         | +5                        |
| Direct USD external/top-up: cost $4, paid $5 | No prepaid unit spending         | Expense 4, income 5                  | +1                        |
| EGP sale using prepaid points                | -points; +actual EGP paid        | EGP receipt                          | 0 until conversion        |
| EGP sale purchased directly for $4           | +actual EGP paid                 | USD expense 4; EGP receipt           | -4 until conversion       |
| Convert 10,640 EGP at 53.2 EGP/USD           | -10,640 EGP                      | USD income 200                       | +200                      |
| Sell for 5,000 EGP, receive 2,500            | +2,500 EGP; debt 2,500 EGP       | Receipt only for paid amount         | 0 until conversion        |
| Collect remaining linked debt                | +2,500 EGP; settle debt/order    | One receipt, shared payment identity | 0 until conversion        |

### Rates and precision

- Decimal.js strings throughout. Existing money/native quantity storage remains `decimal(18,4)`. Huawei units/prices are whole points; CNY can be fractional.
- Rates use `decimal(28,12)` and a separate twelve-place serializer. `usdPerUnit = usdPaid / unitsReceived`; replace the global rate for remaining units, never FIFO/weighted average. Reject a rounded zero/out-of-range rate.
- New invoice totals/actual receipts round half-up to two currency decimals. Sum product USD price times quantity first; USD total = round2(sum), EGP total = round2(sum * selling rate). Allocate line rounding remainder to the last line.
- USD costs retain four decimals; calculate complete line cost before rounding, preserving exact stock snapshot sums. Do not use rounded average cost as the total.
- Both selling/conversion rates are EGP per 1 USD. They are independent; conversion does not implicitly change selling rate.
- Latest committed wallet purchase sets the current rate even if its display date is backdated. Saved order costs never change. Restored units use the current global valuation and do not reset rates.

## 5. Proposed schema

Create non-destructive versioned `apps/api/sql/20261026-wallet-trading.sql`; separately update the empty-database rebuild script. Existing `IF OBJECT_ID` rebuild statements cannot upgrade existing tables.

### New tables

UUID IDs, UTC timestamps, decimal DTO selections via `CONVERT(varchar(...), ...)`.

| Table                  | Fields/constraints                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bookkeeping_state`    | Singleton; `schema_version`, `cutover_at`, `initialized_at`. No guessed financial openings.                                                                                                                                                                                                                                                                                                                  |
| `wallets`              | `asset` PK HUAWEI/CNY/EGP; nonnegative `balance decimal(18,4)`; nullable positive `usd_per_unit decimal(28,12)` for procurement wallets; integer `version`, `updated_at`.                                                                                                                                                                                                                                    |
| `exchange_settings`    | Singleton; nullable positive `egp_per_usd decimal(28,12)`, `version`, `updated_at`. Initially unconfigured.                                                                                                                                                                                                                                                                                                  |
| `financial_operations` | `id` PK = caller operationId; `kind`, `request_hash`, `result_json`, `created_at`. Same ID/different canonical payload ->409. Results contain identities, never plaintext codes.                                                                                                                                                                                                                             |
| `wallet_entries`       | `id`, `operation_id`, `effect_key`, `asset`, signed `units`, `kind`, nullable order/line/payment IDs, nullable `allocation_id`, nullable `reversal_of`, `rate_snapshot`, `income_eligible`, `created_at`. Unique operation/effect; filtered unique reversal_of. Immutable. Split conversion corrections reference allocation_id, not a whole debit's reversal_of. New EGP sale receipts are income eligible. |
| `egp_allocations`      | `id`, `debit_entry_id`, `receipt_entry_id`, positive `egp_amount`, `usd_amount`, nullable `reversal_of`, `operation_id`, `created_at`. FIFO receipt allocation in `(created_at,id)` order; reversal rows restore availability. Filtered unique reversal_of prevents repeating one allocation correction.                                                                                                     |
| `game_images`          | `game_id` PK/FK, `mime_type`, `data_base64 nvarchar(max)`, `size_bytes`, `version`, `updated_at`. Durable DB storage suits a small private catalog and avoids adding a service or Buffer SQL binding.                                                                                                                                                                                                        |

Indexes: movement `(asset,created_at,id)` and order history; allocation receipt/debit; transaction operation/effect; one active linked debt per order. Cached balances and movement rows commit together; reconcile balances to signed entries.

### Existing tables

- `subcategories`: `fulfillment_kind` Cards/TopUp default Cards; `purchase_asset` USD/HUAWEI/CNY default USD. Follow the prompt's final, more specific subcategory hierarchy rather than conflicting game-level settings.
- `products`: nullable `purchase_price decimal(18,4)` in subcategory units; retain `default_sell_price` as USD selling price; integer `pricing_version`. Missing old costs stay unconfigured.
- `orders`: `sale_currency` USD/EGP default USD; `accounting_version` old=1/new=2; nullable `selling_rate_snapshot`, `usd_list_total`, `cost_usd_snapshot`, `cancel_operation_id`. Existing total/paid amounts are in sale_currency.
- `order_lines`: source Stock/External/TopUp; add purchase asset/native price/native units/rate/line USD cost/USD unit sell/sale-currency line-total snapshots; game/subcategory/product name and fulfillment snapshots. Keep legacy `unit_cost` as a USD compatibility field; full line total is authoritative.
- `order_payments`: currency default USD, nullable unique operation_id; preserve historical rows.
- `debts`: currency USD/CNY/EGP default USD; nullable `cancelled_at`; one active order-linked debt via filtered unique index. Linked currency matches order.
- `debt_payments`: nullable filtered unique `order_payment_id`; currency inherits locked debt.
- `transactions`: currency default USD, source_kind default Manual, nullable source_id/operation_id/effect_key/reversal_of; accounting_version old=1/new=2; profit_eligible bit. Keep positive amounts and income/expense types. Reversal = opposite type plus original reference. Unique operation/effect and filtered unique reversal_of.
- `purchase_batches`: nullable unique operation_id and transaction_id for accepted-pin expense. New stock imports are USD purchases, without native wallet consumption.
- `order_line_pins`: nullable released_at; replace lifetime unique pin constraint with filtered unique pin index where released_at IS NULL. Backfill cancelled/returned links as released without deleting history; preflight contradictory active ownership.

Reject subcategory asset/kind changes incompatible with existing stock or active V2 orders. Use separate subcategories for a new method. Historical orders use snapshots.

## 6. Contracts and services

Keep Fastify/manual DI/SQL Server/Zod/Decimal.js/PinCipher. No ORM, bank/supplier integration, live FX feed, new design system, or general accounting framework.

Create mirrored API/web `commerce.ts` schemas/DTOs and `pricing.ts` pure decimal helpers, exported through both existing barrels.

```ts
type OrderLineDraft =
  | { source: 'Stock'; productId: string; quantity: number; strategy: StockSelectionStrategy }
  | {
      source: 'External';
      productId: string;
      quantity: number;
      nativeUnitCost?: string;
      codes?: string[];
    }
  | { source: 'TopUp'; productId: string; quantity: number };
type OrderDraftV2 = {
  operationId: string;
  date: string;
  saleCurrency: 'USD' | 'EGP';
  fullyPaid: boolean;
  paidAmount?: string;
  contactId?: string | null;
  customerName?: string | null;
  saveContact?: boolean;
  notes?: string | null;
  warningDays: number;
  lines: OrderLineDraft[];
  expectedPricingToken?: string;
};
```

Server computes paid=total when fullyPaid; otherwise `0 <= paid < total` with a named customer. Preview may omit customer; create cannot when partial. Server, not browser, owns totals/costs/rates. External native per-unit cost defaults to catalog but can be overridden. TopUp is automatic. Stock uses historical pin cost and consumes no points/Yuan. Reject duplicate product lines and orders crossing game/subcategory; allow multiple products within the selected subcategory. External codes: absent or exactly quantity; TopUp has no codes.

| HTTP endpoint beneath `/api`                       | Contract                                                                                                                                                                                   |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Existing catalog CRUD/tree                         | Extend kind/asset/prices; tree includes image URL/version, pricingVersion/pricingReady, stock counts. Never image bytes in tree.                                                           |
| `POST /catalog/games/:id/image`                    | One multipart JPEG/PNG/WebP <=2,000,000 bytes; magic/type and header dimensions <=4096 each; no SVG or remote URL fetching. Atomic replace/version.                                        |
| `GET /catalog/games/:id/image`, `DELETE .../image` | Authenticated image read/remove; private no-store and nosniff. Web builds src with apiUrl, uses icon on error.                                                                             |
| `GET /wallets`                                     | Current balances/rates/versions and selling-rate/version; independent of report period.                                                                                                    |
| `POST /wallets/opening`                            | One-time opening quantities/rates and EGP lot classifications, including explicit zero balances; creates no purchase expense. Requires initialization before ordinary V2 financial writes. |
| `GET /wallets/:asset/entries?page=&pageSize=`      | Enum asset; bounded <=100 DB-pagination; signed units, rate/cost info and related order.                                                                                                   |
| `POST /wallets/:asset/purchases`                   | HUAWEI/CNY; operationId, unitsReceived, usdPaid, date, note?; positive inputs; units+rate+one USD expense atomically.                                                                      |
| `PATCH /exchange/rate`                             | operationId, egpPerUsd, expectedVersion; optimistic conflict check, audit, no money movement.                                                                                              |
| `POST /exchange/conversions`                       | operationId, usdReceived, egpPerUsd, date; EGP debit=round2(USD*actual rate); sufficient balance, receipt allocation, one USD income.                                                      |
| Existing `/orders/preview`                         | V2 draft -> native/USD costs, estimatedMarginUsd, selling/paid/debt totals, stock warnings, pricingToken; no writes/reservations.                                                          |
| Existing `POST /orders`                            | Draft plus required expectedPricingToken; transactional repricing;409 PRICE_CHANGED/new quote if stale; returns id/number/quote/downloadableCodeCount.                                     |
| Existing order list/detail/download                | Currency/snapshots/cash contribution/native quantities; preserve 10-card DB pagination/product filter/grouped TXT filename. No TopUp codes, no delivery export from cancelled order.       |
| Existing order/debt payment POST                   | operationId, amount, date, note?; inherit parent currency, same linked-settlement implementation.                                                                                          |
| Existing cancel POST                               | operationId; automatically reverse order effects and allocated conversion portions. Already cancelled is a harmless replay.                                                                |
| Existing debt create/patch/list                    | Currency create/read; immutable currency. Linked principal/direction immutable; metadata editable. Manual principal/direction edits only before payments and with cash correction.         |
| Existing transaction endpoints                     | Include currency/source/reversal/editable flags. Generated entries reject generic patch/void.                                                                                              |
| Existing report endpoints                          | Cash-profit fields, informational margin, currency-grouped debt totals, actual wallets, labeled legacy segment; no duplicate reporting sources.                                            |

`WalletService` provides transaction-aware movement methods. `financial-postings.ts` handles Finance entries/idempotency/reversals. `order-settlement.ts` handles shared order-linked receipt posting. Helpers accept caller `Sql` and never start nested transactions; OrdersService and FinanceService do not depend on each other.

Every money mutation claims financial_operations with an UPDLOCK/HOLDLOCK PK key-range lock, comparing kind/request hash. Same ID+payload returns existing identity; mismatch409. Claim, business writes, result, ledger and audit commit together. Failure rolls everything back. No plaintext codes in operation results.

Existing manual transaction creation and bill payment must explicitly write accounting_version2/USD/profit_eligible=true after rollout so ordinary expenses/income do not disappear from V2 reports. Keep bills USD-only and recurrence unchanged. Add operationId to money-mutating Finance create/payment/edit/void commands and their callers; category/rule scheduling commands need no money operation claim. Bill occurrence payment uses the same transaction for its one expense and Paid status. Legacy manual transaction edits remain in the legacy segment; new manual entries keep their edit/void behavior, while generated entries reject generic mutation.

Lock order: operation -> bookkeeping singleton initialization check -> existing order (resolve linked order ID without first locking debt) -> debt -> wallets in fixed CNY,EGP,HUAWEI order -> receipt allocations -> pins in stable product/ID order. After initialization, use a shared/read initialization check, not a global exclusive lock on every order. Read/check balances/status under lock; verify conditional write counts. Preview does not reserve funds. Avoid SQL >2,100 parameters.

pricingToken hashes canonical server pricing inputs, catalog/pricing versions, rate/settings versions, selected pin IDs/costs and effective totals; exclude customer/operation ID. Create reloads inside transaction and either matches or returns updated quote with zero writes. Returned/expired pin warnings remain informational.

## 7. Cancellation algorithm

Cancellation is internal bookkeeping, with no external supplier action. This algorithm applies to V2 orders. Preserve all movement/payment/debt/pin history.

1. Lock order, debt, affected wallets and EGP allocations. Normal V2 Completed/PartiallyPaid orders remain cancellable; unsupported legacy partially returned states stay read-only.
2. For each converted receipt belonging to this order, append a proportional conversion correction: restore its allocated EGP and reverse exactly its saved allocated USD income. Leave other orders' portions intact. Then reverse this order's original EGP receipts. Restoring converted EGP first avoids negative balance.
3. Reverse direct USD receipts and only direct USD purchase expenses owned by this order. Keep unrelated wallet/stock purchase expenses.
4. Restore exact consumed Huawei/CNY units without changing latest global rates. Restore pins only if currently sold to this order and linked actively; release links, retain snapshots.
5. Mark debt cancelled and order Cancelled; backend blocks further payments. Corrections affect cancellation date, preserving earlier periods.

Example: conversion consumes A=5,320 and B=5,320 EGP for $200. Cancel A: +5,320 EGP conversion correction, -$100 USD income, then -5,320 EGP receipt reversal. Wallet net change0; B's $100 income survives. Show original200/corrected100/effective100 USD. This is correction of recorded bookkeeping, not a claim physical exchange was reversed.

Save four-place USD allocation shares with last-allocation remainder equal to conversion total. Reverse saved amounts, never today's rate. Reversal uniqueness prevents double corrections.

## 8. Frontend flows

```mermaid
flowchart LR
  A[Game image and name] --> B[Subcategory: Cards or TopUp]
  B --> C[Product quantities]
  C --> D[USD or EGP checkout]
  D --> E{Fully paid?}
  E -->|Default yes| F[Anonymous allowed]
  E -->|No| G[Paid amount and customer]
  F --> H[Server quote and save]
  G --> H
  H --> I[Stock or native unit spending]
  H --> J[USD receipt or EGP wallet]
  J --> K[Convert EGP to USD income]
```

- Reuse OrderForm and retain `?create=1`/`?instant=1`; instant preselects External for Cards, without separate accounting logic.
- Shared CatalogPicker: image/name game selection, subcategory/product modes, horizontal overflow, accessible buttons, dependent resets. Stock filters Cards both server/client.
- Checkout shows native/total USD cost, suggested sell total/currency, default fully paid/anonymous; partial mode shows customer/paid/debt. No arbitrary selling-total override requested.
- `/wallets/huawei` and `/wallets/yuan`: shared component, current units/rate/valuation, purchase modal, paginated signed history/order links. Valuation is informational.
- `/exchange`: actual EGP wallet, selling rate, two top actions (change rate/convert), history including automatic cancellation corrections. Convert asks actual USD received/rate and previews EGP deduction.
- Details remove select/refund/return/selected-download branches; keep filtered whole download confirmation and applicable payment entry. Auto-download only if codes exist. Legacy returned/refunded data remains read-only.
- Routes stay in authenticated shell. Add links from real dashboard cards and More, preserving mobile navigation.
- Dashboard replaces placeholders with wallet API, USD profit labels, EGP->USD only. Today's profit must use today's cash events independently of selected period. No fabricated fallback balances/percentages. Do not invent Savings/Visa account features; unsupported labels must not masquerade as balances.
- Debts, contacts and order summaries group/filter by currency. Never rank mixed amounts as if comparable. Use decimal computation for financial summaries.
- Query keys: existing catalog/orders/order/debts/transactions/dashboard/contact/pins/in-stock-count plus wallets, wallet-entries(asset,page,pageSize), exchange. Central invalidation after mutations. Balances never live in localStorage/Zustand; preserve 401 private-cache clearing.
- Retain dark cyber styling, Arabic/English single-language headers, RTL and shared Button/Modal/ConfirmButton/Pager/toast patterns.

## 9. Migration, legacy and rollout

Use one coordinated maintenance cutover; stale clients must refresh for V2 write contracts. Existing records backfill USD/Cards/accounting_version1; new writes use2. No fabricated wallet history, no deletion of historical records.

- Preserve historical report formulas in a labeled legacy segment. New cash-profit reporting starts at cutover_at. Ranges crossing cutover return separate segments, not a combined lifetime net mixing recognition methods.
- Legacy order and order-linked debt collections enter cashflow with profit_eligible=false: legacy sale income was already accrued. V2 sale receipts are profit eligible. Manual USD debt payments retain their existing income/expense treatment even when the debt originated before cutover; they are not prior-accrued sales. Keep legacy return history readable.
- Unsold legacy stock remains available with stored USD costs, treated as opening prepaid assets; no new purchase expense. New sale receipt adds cash income and displays margin from historical cost. This explicitly measures cash movements after cutover, not retrospective accrual profitability.
- New manual USD debts preserve existing principal/payment income/expense and profit behavior. The requested currency expansion does not silently change the existing USD loan reporting policy. Non-USD manual debts remain original-currency Finance records excluded from USD profit.
- **Scope assumption:** manual EGP/CNY debts create original-currency Finance entries, profit_eligible=false, outside managed trading wallets. Only order-linked EGP collections enter the EGP sales wallet. Confirm before execution; adding manual loans to managed wallets needs additional provenance rules.
- Wallet balances initially0, rates unconfigured. If actual opening balances are needed, obtain reconciled quantities/rates and create explicit opening entries; never use dashboard placeholders or expense already-owned funds again.
- Legacy null product prices require setup before new orders. Stock needs a selling price but not a native purchase price; External/TopUp require both. UI exposes this via pricingReady.

Legacy normal Completed/PartiallyPaid orders retain cancellation with existing retrospective legacy-report semantics: mark Cancelled, release/restore eligible pins, mark linked debt cancelled and preserve records. Pre-cutover effects remain governed by the legacy report path, which already omits cancelled orders. Reverse any post-cutover generated legacy receipt entries for cashflow only (profit_eligible=false); do not invent refunds for historical costs lacking generated cash entries. Thus only V2 cancellation guarantees corrections on cancellation date without changing earlier profit periods. Legacy partially returned/returned orders remain read-only. This compatibility exception avoids pretending legacy records have V2 provenance.

Reject V2 financial dates before cutover_at and future dates. Legacy invoice dates may precede cutover, but a new payment/cancellation uses its actual post-cutover date. Otherwise a new backdated expense could disappear into the legacy-only report interval. Historical pre-cutover corrections require a separate reviewed reconciliation/import procedure.

Opening setup is required even if all amounts are zero: authenticated one-time `POST /wallets/opening` takes operationId, HUAWEI/CNY opening quantities and USD/unit rates, plus up to two EGP lots classified as previously recognized capital or unrecognized sales. It locks bookkeeping_state and wallets, writes opening movements and initialized_at atomically, and creates no purchase expense. Replay is idempotent; a second distinct setup rejects. Ordinary V2 financial writes require initialized_at. Catalog/rate configuration can occur before setup. EGP capital conversion produces USD cashflow but profit_eligible=false; EGP unrecognized-sales conversion is eligible. Allocate mixed conversions into eligible/ineligible USD portions; correction uses the saved lot classification. Never guess this classification from a dashboard value.

Preflight counts/constraints, duplicate active order debts, inconsistent pin ownership, return states, incomplete catalog pricing and unpaid legacy orders. Fail diagnostically on conflicts. Prove migration idempotency and rebuild parity in a disposable DB. Add all new tables to encrypted backups; bump manifest schemaVersion to3; images are always included as DB data independently of includeAttachments.

Rollback before V2 writes can restore the consistent pre-cutover checkpoint. After V2 writes, use a forward fix or consistent data restore; never deploy the old writer over V2 data. Preserve PIN keys and encrypted export handling. Build API, then generate tracked vercel-runtime.cjs through the existing bundler; never hand-edit it.

## 10. Validation, security and regression concerns

- Strict decimal strings with bounded precision/range; reject exponents/NaN, negative/zero purchases, invalid/future dates, overpayments, cross-currency payments, duplicate lines, incompatible/archived hierarchy, missing rates and partial anonymous orders. Historical display dates never rewrite rate history.
- Existing auth/CSRF on mutations; authenticated images. No plaintext codes/image payloads in logs, audits or operation results. Audit purchase/rate/conversion/receipt/cancel/import using IDs and decimal strings.
- Mirrored errors: INSUFFICIENT_BALANCE, RATE_NOT_CONFIGURED, PRICE_CHANGED, IDEMPOTENCY_CONFLICT, CURRENCY_MISMATCH, GENERATED_TRANSACTION_IMMUTABLE. State conflicts409; bad fields400.
- Import expenses use accepted pins only; duplicate/invalid/zero-accepted rows incur no charge. Preserve batching, encryption and HMAC. Cost entry is explicitly USD per card. Removal is not a supplier refund and creates no cash entry.
- Test timeout-after-commit retry, competing payments through both routes, concurrent wallet spend/purchase/cancel, exact depletion, rate and rounding dust, multi-order conversion cancellation, cancelled pin resale, read-only generated entries, no-data dashboard, session expiry, RTL and narrow screens.

## 11. Proposed assumptions for review

1. Method/kind belong to subcategory; one new order stays within one subcategory.
2. Whole Huawei points; fractional CNY; two-decimal selling/receipt totals, four-decimal costs, twelve-decimal rates.
3. Manual non-USD debts stay outside trading wallets; manual USD debts retain existing income/expense reporting behavior.
4. One-time reconciled openings (explicit zero permitted); legacy/V2 report segments stay separate, implementing the owner's confirmed rollout direction.
5. External cost override uses native per-unit price; stock import is USD-funded.
6. Cancellation automatically corrects attributable conversion portions even if a physical conversion happened. Show corrected/effective amounts plainly.

These are proposals, not previously confirmed requirements. The owner's confirmed purchase-expense/receipt-income rule and unrestricted bookkeeping cancellation supersede the earlier agent suggestions about sale-time cost deductions and supplier-confirmed cancellation.

Builder review identified legacy-report policy, ordinary legacy cancellation, manual-debt scope, opening holdings and pre-cutover backdating. Rollout direction was subsequently confirmed by the owner. Legacy cancellation/openings/backdating now have explicit technical rules; manual non-USD wallet scope remains an owner-review assumption.
