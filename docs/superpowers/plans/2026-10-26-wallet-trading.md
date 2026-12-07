# Wallet-funded Trading Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Execution belongs to another coding agent after owner review; do not implement during this planning session.

**Goal:** Support wallet-funded Cards/TopUp orders, USD/EGP receipts, currency-aware debts, traceable EGP conversion and reversible cash bookkeeping.

**Architecture:** Extend existing Fastify services and mirrored contracts with a small wallet ledger and source-linked Finance cash entries. One SQL transaction owns each financial command; order and debt payment routes share settlement logic. Cash profit deducts procurement expense once and adds actual USD receipts, while product cost/margin remains informational.

**Tech Stack:** Node.js >=22, existing TypeScript/Fastify/mssql/Zod/Decimal.js, React/TanStack Query/i18next, SQL Server; built-in node:test through existing tsx for new tests.

**Spec:** [Wallet trading design](../specs/2026-10-26-wallet-trading-design.md). Read it and [prompt.md](../../../prompt.md) before executing.

> Execution update: implementation is now authorized and present in this checkout. See [progress and verification](2026-10-26-wallet-trading-progress.md) for current status. Original task checkboxes are planning/executor notes, not proof of executed SQL or browser tests.

## Global Constraints

- Planning only in this session; no production code, schema execution, dependencies, commits or deployment.
- Buying points/Yuan is the USD expense. At sale, calculate cost for information only and add the customer's full payment without deducting that cost again.
- EGP receipts are not USD income until conversion; actual conversion and selling rates are independent, both EGP per 1 USD.
- Cancellation corrects recorded bookkeeping without supplier confirmation; restore only this order's effects and proportionally correct its converted receipts.
- Keep existing Fastify/manual DI/SQL Server/Zod/Decimal.js/PinCipher architecture and mirrored API/web contracts.
- Preserve current local changes. No unrelated refactors, bulk formatting, new ORM, supplier/bank integration or live FX service.
- Keep dark cyber styling, Arabic/English single-language headings, RTL and existing UI primitives.
- Decimal strings: four-place costs/native quantities, twelve-place rates, new two-place invoice/payment values; whole Huawei points.
- The owner confirmed keeping old reports and starting new rules at rollout, with existing holdings entered without a new expense. Review the design's remaining technical proposals before implementation, especially manual non-USD debt wallet scope and exact opening classifications. Do not silently substitute the agent's earlier COGS model.

## Review Focus

1. Lost HTTP response after commit: retry returns original result without a second receipt/debit (Tasks 2, 5, 6).
2. Cancellation after a conversion mixes several orders: only cancelled-order USD/EGP shares reverse (Tasks 3, 7).
3. Concurrent payments from Order and Debts pages: one locked balance and no duplicate wallet income (Task 6).
4. Legacy partially paid orders and unsold inventory: no repeated historic revenue or invented purchase expense (Tasks 1, 8).
5. Zero data, stale pricing and removed catalog selections: no invented balances, stale save or invisible invalid selection (Tasks 4, 5, 9-11).

## Existing behavior versus target

Existing profit is `invoice revenue - order cost + income - expenses`; orders always require a customer and accept caller-supplied totals. No real wallets or currency fields exist. Target cash profit counts paid USD/conversion proceeds, wallet/stock purchases and direct USD expenses, with cost shown separately. Fully paid orders allow anonymity; partial debts inherit sale currency. Do not preserve the old profit formula for V2 reports.

Concrete acceptance sequence: buy 5,000 points/$100 -> net cash profit -100; sell 200 points for $5 USD -> balance4,800, cost info4, margin info1, cash profit -95; cancel -> balance5,000, cash profit -100. A sale-time $4 expense is a defect.

## File map

Paths in tasks below are exact. Existing files are modified only in the named feature sections. Do not create repository-wide abstractions or split unrelated pages.

| Responsibility           | Create                                                                                                                                                                                                                                                                                                                            | Modify                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Schema                   | `apps/api/sql/20261026-wallet-trading.sql`                                                                                                                                                                                                                                                                                        | `docs/DATABASE_SCHEMA.sql`                                                                                 |
| Contracts/math           | `apps/api/src/shared/commerce.ts`, `apps/api/src/shared/pricing.ts`, mirrored `apps/web/src/contract/commerce.ts`, `apps/web/src/contract/pricing.ts`                                                                                                                                                                             | Both `index.ts`, `errors.ts`, `audit.ts` barrels/contracts                                                 |
| Cash posting/idempotency | `apps/api/src/modules/finance/financial-postings.ts`                                                                                                                                                                                                                                                                              | Existing finance service delegates generated writes                                                        |
| Wallets/FX               | `apps/api/src/modules/wallets/wallet.service.ts`, `apps/api/src/routes/wallets.ts`                                                                                                                                                                                                                                                | `context.ts`, `routes/register.ts`                                                                         |
| Images                   | `apps/api/src/modules/catalog/game-image.ts`                                                                                                                                                                                                                                                                                      | Catalog routes/service, existing web API helper exports reused                                             |
| Orders/payment           | `apps/api/src/modules/orders/order-settlement.ts`                                                                                                                                                                                                                                                                                 | Orders routes/service, Finance routes/service                                                              |
| Reporting/backup         | No new framework                                                                                                                                                                                                                                                                                                                  | Reports/contacts/backup services, reports routes if daily query contract needs it                          |
| Picker/invalidation      | `apps/web/src/features/catalog/CatalogPicker.tsx`, `apps/web/src/shared/api/invalidate-financial.ts`                                                                                                                                                                                                                              | Existing feature pages consume these                                                                       |
| Wallet/FX screens        | `apps/web/src/features/wallets/WalletPage.tsx`, `apps/web/src/features/wallets/ExchangePage.tsx`                                                                                                                                                                                                                                  | Router, nav, dashboard, locale JSON                                                                        |
| Tests                    | `apps/api/tests/helpers/database.ts`, `apps/api/tests/helpers/fixtures.ts`, `apps/api/tests/pricing.test.ts`, `apps/api/tests/wallets.test.ts`, `apps/api/tests/orders.test.ts`, `apps/api/tests/settlement.test.ts`, `apps/api/tests/cancellation.test.ts`, `apps/api/tests/reporting.test.ts`, `apps/api/tests/catalog.test.ts` | `apps/api/package.json` test scripts; no new runtime test framework                                        |
| Handoff/operations       | `docs/superpowers/plans/2026-10-26-wallet-trading-validation.md`                                                                                                                                                                                                                                                                  | AI FILE_INDEX/ARCHITECTURE/CONVENTIONS/PROJECT_MAP/CHANGELOG after implementation, generated Vercel bundle |

This plan intentionally treats wallets/orders/debts/reports as one coordinated release: they share financial effects and cannot safely ship as independent new behavior. Tasks produce testable increments; expose the V2 write UI only when the entire release passes.

Execute tasks in numeric order. Task5 tests seed order/debt rows directly through fixtures so the shared receipt helper is verified before Task6's create API consumes it. No task requires concurrent implementation with another task.

Exact paths for existing files referenced by short feature names in the task bodies:

| Label                         | Existing file paths                                                                                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API catalog                   | `apps/api/src/routes/catalog.ts`; `apps/api/src/modules/catalog/catalog.service.ts`                                                                                                                    |
| API inventory                 | `apps/api/src/routes/inventory.ts`; `apps/api/src/modules/inventory/inventory.service.ts`                                                                                                              |
| API orders                    | `apps/api/src/routes/orders.ts`; `apps/api/src/modules/orders/orders.service.ts`                                                                                                                       |
| API Finance                   | `apps/api/src/routes/finance.ts`; `apps/api/src/modules/finance/finance.service.ts`                                                                                                                    |
| API reports                   | `apps/api/src/routes/reports.ts`; `apps/api/src/modules/reports/reports.service.ts`                                                                                                                    |
| API contacts/backup           | `apps/api/src/modules/contacts/contacts.service.ts`; `apps/api/src/modules/backup/backup.service.ts`                                                                                                   |
| API composition               | `apps/api/src/context.ts`; `apps/api/src/routes/register.ts`                                                                                                                                           |
| Contract exports/errors/audit | `apps/api/src/shared/index.ts`; `apps/api/src/shared/errors.ts`; `apps/api/src/shared/audit.ts`; `apps/web/src/contract/index.ts`; `apps/web/src/contract/errors.ts`; `apps/web/src/contract/audit.ts` |
| Catalog/Stock UI              | `apps/web/src/features/catalog/CatalogPage.tsx`; `apps/web/src/features/stock/StockPage.tsx`                                                                                                           |
| Order UI                      | `apps/web/src/features/orders/OrderForm.tsx`; `apps/web/src/features/orders/OrdersPage.tsx`; `apps/web/src/features/orders/OrderDetailPage.tsx`                                                        |
| Finance/Contacts/Dashboard UI | `apps/web/src/features/finance/FinancePage.tsx`; `apps/web/src/features/contacts/ContactsPage.tsx`; `apps/web/src/features/dashboard/DashboardPage.tsx`                                                |
| Routes/navigation             | `apps/web/src/app/router.tsx`; `apps/web/src/app/shell/nav.ts`                                                                                                                                         |
| Locales                       | `apps/web/src/locales/en.json`; `apps/web/src/locales/ar.json`                                                                                                                                         |
| Ops/docs                      | `apps/api/package.json`; `apps/api/src/vercel-runtime.cjs`; `docs/ai/FILE_INDEX.md`; `docs/ai/ARCHITECTURE.md`; `docs/ai/CONVENTIONS.md`; `docs/ai/PROJECT_MAP.md`; `docs/ai/CHANGELOG_AI.md`          |

No AppShell, MorePage, SQL wrapper, image dependency or package-lock modification is expected: existing navigation consumes moreLinks, existing media helper is reused, and node:test/tsx are already available. New test commands run from apps/api as `node --import tsx --test tests/<named-suite>.test.ts` using the exact suite filenames in the file map; use the full integration npm script after every listed file exists.

## Task 1: Versioned schema and test database foundation

**Files:** create migration and the two test helpers above; modify rebuild SQL and API package scripts. Read `docs/DATABASE_SCHEMA.sql` table/constraint sections and `db/database.ts`; do not run a schema file against the owner's database.

**Interfaces:** produce schema version3 with design section5 tables/columns; `withTestDatabase(run: (db: Database) => Promise<void>): Promise<void>` and `seedCommerceFixture(db: Database): Promise<CommerceFixture>`. Fixture returns deterministic game/subcategory/product/customer IDs and test PIN encryption inputs; never reads production environment keys.

- [ ] Obtain the design assumptions review before implementing. Snapshot working-tree status; isolate only if needed without moving or resetting existing work. Record baseline lint/build failures separately from new ones.
- [ ] Add node:test unit script `test:unit = node --import tsx --test tests/pricing.test.ts` and integration script `test:integration = node --import tsx --test --test-concurrency=1 tests/wallets.test.ts tests/orders.test.ts tests/settlement.test.ts tests/cancellation.test.ts tests/reporting.test.ts tests/catalog.test.ts`. Add script entries when their files exist; no placeholder tests.
- [ ] Test helpers require `TEST_DATABASE_URL`, reject equality with DATABASE_URL, and require a database name ending `_test`. Use only that explicit disposable DB; no fallback. Each test fixture cleans its own generated rows in FK order or recreates its owned disposable database, never touches another DB. Serialize integration suites; always close pools.
- [ ] Implement migration in one XACT_ABORT transaction with an explicit version marker and conflict preflights. Use additive nullable/backfilled columns, then check constraints/indexes. Never substitute `CREATE TABLE IF MISSING` for ALTERs of existing tables.
- [ ] Use exact snapshot names: order lines `purchase_asset_snapshot`, `native_unit_cost_snapshot`, `native_units_total`, `usd_per_unit_snapshot`, `line_cost_usd_snapshot`, `sell_unit_usd_snapshot`, `sell_total_snapshot`, `game_name_snapshot`, `subcategory_name_snapshot`, `product_name_snapshot`, `fulfillment_kind_snapshot`. Wallet entry parent fields are `order_id`, `order_line_id`, `payment_id`.
- [ ] Seed zero wallets/unconfigured exchange settings, with initialization pending. Set old records accounting_version1/USD/Cards; new services explicitly write2. Preserve legacy transaction reporting; new manual USD debts retain existing income/expense profit eligibility, while manual non-USD entries are not USD profit. Set `cutover_at` once, never reset on migration rerun.
- [ ] Replace `UQ_order_line_pins_pin` with filtered active-link uniqueness; release historical returned/cancelled links. Add `cancelled_at` to debt; add its DTO Cancelled status without deleting legacy statuses. Validate one active linked debt per order before adding its filtered index.
- [ ] Update rebuild SQL to yield the same schema for an empty DB. Test upgrade on a populated legacy fixture, run migration twice, compare table/index/constraint metadata with fresh rebuild, and verify existing amounts/encrypted codes/counts survived. A deliberately inconsistent pin/debt fixture must fail diagnostically with no partial schema application.
- [ ] Review this task's schema diff; checkpoint only its explicit files in an isolated implementation branch if commits are part of execution.

## Task 2: Decimal pricing, cash posting and idempotency primitives

**Files:** create mirrored commerce/pricing files and `financial-postings.ts`, `pricing.test.ts`; modify mirrored barrels/errors/audit and API scripts.

**Interfaces:** export `PurchaseAsset = 'USD'|'HUAWEI'|'CNY'`, `SaleCurrency = 'USD'|'EGP'`, `DebtCurrency = 'USD'|'CNY'|'EGP'`, `FulfillmentKind = 'Cards'|'TopUp'`, `OrderDraftV2` from the design; also `Actor {userId:string;ipAddress:string|null}` and DTOs used below.

Pure math signatures:

```ts
purchaseRate(usdPaid: string, unitsReceived: string): string; // 12 places
nativeCostUsd(nativeUnitPrice: string, quantity: number, usdPerUnit: string): string; // 4 places
saleTotal(lines: { unitSellUsd: string; quantity: number }[], currency: SaleCurrency, egpPerUsd?: string): string; // 2 places
conversionDebit(usdReceived: string, egpPerUsd: string): string; // 2 places
```

Transaction primitives in `financial-postings.ts`:

```ts
runFinancialOperation<T extends object>(tx: Sql, input: {
  operationId: string; kind: string; canonicalPayload: object;
}, execute: () => Promise<T>): Promise<T>;
postCashEntry(tx: Sql, input: CashEntryInput): Promise<string>;
reverseCashEntry(tx: Sql, originalId: string, operationId: string, effectKey: string, date: Date): Promise<string>;
ensureCashCategory(tx: Sql, seedKey: string, type: 'income' | 'expense'): Promise<string>;
```

`CashEntryInput` specifies currency/type/amount/date/categoryId/sourceKind/sourceId/operationId/effectKey/profitEligible and optional order/contact IDs. Generated categories are resolved transactionally by stable seed keys, not translated names. Reversal is opposite type with original linkage. No helper starts another transaction.

Source kinds/IDs: WalletPurchase/wallet-entry ID, StockPurchase/batch ID, OrderDirectPurchase/line ID, OrderReceipt/order-payment ID, FxConversion/debit-entry ID, FxCorrection/allocation ID, ManualDebtPrincipal/debt ID, ManualDebtPayment/debt-payment ID, Reversal/original transaction ID, Manual/manual transaction ID. Optional order identity is resolved through those joins; persist contact_id/contact_name using existing columns. Category seed keys: expense.wallet.huawei, expense.wallet.cny, expense.stock, expense.order.purchase, income.order, income.exchange; reversal retains the original category and identity. Original source entries get an appropriate unique source/effect identity; split conversion uses eligible/capital effect keys.

- [ ] Write failing math/schema tests with exact assertions:

```ts
assert.equal(purchaseRate('100', '5000'), '0.020000000000');
assert.equal(nativeCostUsd('200', 1, '0.020000000000'), '4.0000');
assert.equal(saleTotal([{ unitSellUsd: '5', quantity: 1 }], 'EGP', '53.2'), '266.00');
assert.equal(conversionDebit('200', '53.2'), '10640.00');
```

- [ ] Assert zero divisor, negative/exponent/overflow decimals, fractional Huawei, zero-after-rounding rates, invalid/future/pre-cutover financial dates, duplicate product lines and invalid source-specific fields reject. Schema bounds: quantities1..5000, lines1..50, existing code/name lengths retained. A fully paid draft may omit name; final partial validation requires one; preview does not.
- [ ] Run `npm.cmd --prefix apps/api run test:unit`; confirm failures before adding helpers. Implement pure functions using existing parseMoney/Decimal, separate rate serializer, invoice rounding once, final-line remainder.
- [ ] Implement operation claim under PK key-range lock with canonical stable payload hashing, kind check and identity-only result. Exact replay returns cached identity; ID reuse with changed payload throws IDEMPOTENCY_CONFLICT. Result excludes codes/image bytes. Expensive encryption need not enter a cached result.
- [ ] Implement cash posting/category identity/reversal and mirrored errors/audit actions `wallet.opening`, `wallet.purchase`, `wallet.consume`, `exchange.rate.change`, `exchange.convert`, `order.payment`, existing order cancel/import. Do not include secrets in metadata.
- [ ] Add integration assertions in wallets suite: same operation twice gives one entry; mismatch gives409; thrown callback leaves no operation/entry; concurrent equal IDs commit once; source-linked generated entry rejects generic edit/void once Task5 wires it.
- [ ] Run unit tests; review the contract mirrors for exact equality. Add API integration script once its suite files are present.

## Task 3: Procurement wallets, EGP exchange and receipt allocations

**Files:** wallet service/routes, `context.ts`, `routes/register.ts`, `wallets.test.ts`. Depends on Tasks1-2.

**Interfaces:** `WalletService(db)` with `summary():Promise<WalletSummaryDto>`, `entries(asset,page,pageSize):Promise<WalletEntryPageDto>`, `purchase(input,actor):Promise<OperationResultDto>`, `setSellingRate(input,actor):Promise<OperationResultDto>`, `convert(input,actor):Promise<OperationResultDto>` as design endpoint inputs. Transaction methods used later:

```ts
consume(tx: Sql, input: {asset:'HUAWEI'|'CNY';units:string;operationId:string;effectKey:string;orderId:string;lineId:string;date:Date}): Promise<string>;
receiveEgp(tx: Sql, input: {amount:string;operationId:string;effectKey:string;orderId:string;paymentId:string;date:Date}): Promise<string>;
reverseOrderMovements(tx: Sql, orderId: string, operationId: string, date: Date): Promise<void>;
```

`WalletSummaryDto` has `initializationRequired:boolean`, `cutoverAt:string`, `wallets: {asset,balance,usdPerUnit,valuationUsd,version}[]`, `exchange:{egpPerUsd,version}`. `WalletEntryPageDto` uses `{rows,total,page,pageSize}`. Valuation is null while rate unconfigured.

`initializeOpening(input: OpeningInput,actor:Actor):Promise<OperationResultDto>` handles POST /wallets/opening. OpeningInput has operationId, nativeWallets containing exactly HUAWEI/CNY `{asset,units,usdPerUnit:string|null}`, and egpLots containing at most two `{amount,incomeEligible:boolean}` with distinct classifications. Zero native units allow null rate; positive units require positive rate. Explicit all-zero input is valid. Set initialized_at once; reject another distinct setup and ordinary financial commands before setup. Add mirrored BOOKKEEPING_SETUP_REQUIRED/BOOKKEEPING_ALREADY_INITIALIZED errors. Each integration fixture initializes an explicit zero baseline unless testing setup.

- [ ] Failing integration cases: buy5000/$100 gives balance5000/rate.02/one expense100; spend200 gives4800 and no new USD expense; buy1000/$20 keeps current rate.02; begin with1000 at.01 then buy1000 at.02 -> all2000 valued40; old order cost snapshot unchanged.
- [ ] Implement one-time opening setup under singleton/wallet locks, before ordinary V2 money operations. Test positive native openings with rates and EGP capital/sales lots, explicit zero, setup replay, conflicting second setup, and no purchase expense. Existing units can then be spent. Keep the singleton check shared after initialization, not a global exclusive lock for every operation.
- [ ] Implement purchase as operation + wallet lock + current rate replacement + entry + one USD expense + audit. Reject unknown asset, EGP purchase, zero inputs and overspend; reject uninitialized native rate on spending. Dates do not change committed-rate ordering.
- [ ] Implement selling-rate version changes and paginated histories. No money movement from rate changes. Add auth/CSRF/rate-limit route tests through `createApp`/Fastify inject, with explicit test session setup.
- [ ] Seed EGP receipt lots through receiveEgp. Test USD200 at53.2 consumes10640 EGP and posts one USD income200. Insufficient funds leaves balances/history/operations unchanged. Sale rate50 remains50 after actual conversion53.2.
- [ ] Allocate conversion debit across available receipt entries under lock. Allocate saved USD shares to four places, assigning final remainder to the last lot. Persist allocation and resulting receipt availability through summed net allocations, not mutable history deletion. New sale receipts income_eligible=true; opening capital false. Post separate eligible/capital USD portions so converting previously recognized openings is cashflow only. Test a mixed opening conversion without inventing new profit.
- [ ] Implement reverseOrderMovements to restore native consumption and reverse EGP receipts, including saved conversion shares. Use distinct cash effect keys for split conversion corrections; do not set a whole conversion receipt/debit's reversal_of for a partial correction. Set wallet allocation_id and allocation reversal identity instead; source-link its cash correction to that allocation, preserving income eligibility.
- [ ] Tests: mixed conversion A5320+B5320 ->200; reverse A -> effective conversion100, EGP balance0, B untouched; replay -> unchanged. Test a receipt consumed by multiple conversions, partially converted receipt, three-way USD remainder, concurrent last-unit spending and rollback on simulated posting failure.
- [ ] Run wallets tests and unit tests. Review immutable movement reconciliation and lock order before building order callers.

## Task 4: Catalog purchase metadata and durable game images

**Files:** catalog service/routes, `game-image.ts`, `catalog.test.ts`, mirrored commerce DTOs. Depends on Tasks1-2.

**Interfaces:** extend existing create/update input schemas for subcategory kind/asset and product purchase price/USD selling price. `CatalogTreeDto` contains game `{id,name,imageUrl,imageVersion,subcategories}`, subcategory `{id,name,fulfillmentKind,purchaseAsset,products}`, product `{id,name,purchasePrice,defaultSellPrice,pricingVersion,pricingReady,stockCount,stockValue}`. `pricingReady` must distinguish stock eligibility from procurement eligibility: `{stock:boolean,procurement:boolean}`.

`validateGameImage(file: UploadedFile): {mimeType:'image/png'|'image/jpeg'|'image/webp';base64:string;sizeBytes:number}` lives in game-image.ts; `CatalogService.putImage/getImage/deleteImage` use DB rows, never local data/uploads or a remote URL fetch.

- [x] Tests: default legacy subcategories Cards/USD; native200 and sell5 survive string DTOs; game bytes absent from tree; a stock-only product can be quoted without purchasePrice while External/TopUp cannot; active/archived parent checks are server-enforced.
- [x] Extend existing localized name synchronization, strict bodies, parent checks/tree selects. Active mutation bumps pricing versions. Prevent incompatible asset/kind changes around stock/active orders; historical snapshots are immutable.
- [x] Add authenticated multipart image replace/read/delete. Validate <=2,000,000 bytes, signature/declared MIME consistency, header dimensions1..4096, JPEG/PNG/WebP only. Test spoofed type, SVG, empty/oversized/bad headers. Header parsing must be bounded; do not decompress uploaded images to determine dimensions.
- [x] Serve decoded bytes with exact MIME/no-store/nosniff; version query may bust browser images but does not bypass auth. Failed replacement preserves old image. Catalog archive preserves image/history.
- [x] Run catalog suite; verify no change to global multipart limit, SqlValue or storage env config is needed.

## Task 5: One payment pathway and currency-aware Finance/debts

**Files:** `order-settlement.ts`, orders/finance service/routes, finance transaction mutability checks, `settlement.test.ts`, context wiring. Depends on Tasks2-3; execute before Task6 and seed its order fixtures directly.

**Interfaces:**

```ts
recordOrderReceipt(tx: Sql, wallets: WalletService, input: {
  operationId:string; orderId:string; amount:string; date:Date;
  note?:string|null; initial:boolean; actor:Actor;
}): Promise<{orderPaymentId:string;paidAmount:string;remaining:string;status:string}>;
```

Caller owns operation claim/transaction. Initial=true posts receipt only and does not reduce newly created remainder debt; later payments create one debt_payment referencing order_payment_id. Both HTTP payment routes delegate to this function. For legacy order receipts, currencyUSD/profitEligible=false; V2 USD receipts true; EGP receipt creates native wallet entry with no USD income.

- [x] Tests: EGP2500 paid through linked debt route produces one order payment, one linked debt payment, wallet+2500, zero USD income; order paid5000/statusCompleted. Repeat operation returns same result. Distinct concurrent payments cannot exceed remaining.
- [x] Lock order then debt; recompute paid/remaining inside transaction. Reject zero/negative payment, amount with more than2 decimals, invalid/future date, cancelled/settled/written-off debt, cancelled order and mismatching requested currency. Inherit currency rather than accepting arbitrary conversion.
- [x] Add debt currency create/list DTOs and Cancelled status. Linked principal/direction/currency edits reject. Manual USD debts retain existing principal/payment income/expense profit behavior; manual EGP/CNY entries remain in their own currency, excluded from USD profit and outside trading wallets. Enforce reviewed policy from design section11.
- [x] Guard generated Finance entries from generic patch/void at backend; UI editable=false is only presentation. Manual financial edits before payment reverse/repost source entries; reject principal/direction changes after payments. Archive/write-off changes visibility/status, not prior cash events.
- [x] Extend existing manual createTransaction and bill payOccurrence writes to accountingVersion2/USD/profitEligible=true. Add operationId to Finance money create/edit/void/payment inputs and all existing callers, forwarding actor from requireUser/clientIp for audit. Category/rule/recurrence edits remain existing behavior. Bill payment locks occurrence, writes one expense and marks Paid in the same transaction; a retry cannot create two expenses. Existing manual edits/void retain their behavior within their own accounting segment; generated entries remain protected.
- [x] Tests: USD/CNY/EGP debts retain original units; mixed totals never sum; manual USD100 Lent principal creates existing expense100/payment income100 without new trading-wallet effects; manual CNY/EGP never becomes USD income. Order/debt routes in a race produce consistent remaining without overcollection; simulated failure rolls back both mirrored payment records.
- [x] Regression tests: manual USD expense7 and bill expense3 after cutover both appear in new USD expenses10; bill retry remains one expense and Paid status. Legacy manual transaction edit does not silently become a new cash entry. A generated order receipt cannot be voided through the manual endpoint.
- [x] Run settlement/wallets suites with fixture-seeded orders. Confirm initial payment and remainder debt tests cover the distinct initial=true path; the full orders suite runs after Task6 implements create.

## Task 6: Automatic order quoting and atomic create

**Files:** orders routes/service, commerce/pricing contracts as necessary, `orders.test.ts`; wire wallet dependency in context. Depends on Tasks1-5.

**Interfaces:** preserve public preview/create names but consume `OrderDraftV2`; `OrderQuoteDto` contains `{saleCurrency,totalSellPrice,paidAmount,debtAmount,usdListTotal,costUsdSnapshot,estimatedMarginUsd,pricingToken,lines,needsReturnedConfirm,needsExpiredConfirm}`. Each quote line has `{productId,source,quantity,purchaseAsset,nativeUnitsTotal,usdPerUnitSnapshot,lineCostUsd,sellUnitUsd,sellTotal,pins}`. Create produces `{id,number,quote,downloadableCodeCount}`.

- [ ] Failing tests: fully paid anonymous succeeds; partial anonymous fails; partial named USD5/paid2 creates debt3USD; EGP5000/paid2500 creates debt2500EGP and wallet receipt2500 only. Fully paid browser paidAmount cannot lower server-computed payment.
- [ ] Replace caller-authoritative total/cost with active catalog reads. Validate single selected subcategory and source compatibility; External override is native per-unit. Stock uses selected pins' exact USD snapshots; TopUp never selects pins/codes. Reject repeated products rather than independently selecting overlapping pins.
- [ ] Preview is read-only. Compose pricingToken from the inputs specified in the design. Inside create, lock/reload price inputs, wallets, pins and compute again using caller Sql. Never call existing prepare through this.db from inside a transaction when it must use locked tx data.
- [ ] Test rate/product/stock changes between preview and save ->409/new quote and no mutation. Same unchanged quote remains usable with a new customer name. Missing/invalid expected token fails save. Tampered totals/unsupported fields fail strict validation.
- [ ] Persist names/kind/cost/selling/native-rate snapshots. Native External/TopUp consumes quantity*price and creates no sale-time USD purchase expense. Direct USD External/TopUp creates one expense. Stock consumes no native wallet and creates no new expense. Preserve encryption for optional external codes.
- [ ] For Stock snapshots use purchaseAssetUSD, USD/unit rate1, nativeUnitsTotal0 (no wallet units consumed), informational native unit price from pin average, and authoritative lineCostUsd from exact pin costs. For direct USD lines nativeUnitsTotal is their USD cost and rate1; for HUAWEI/CNY it is quantity*resolved native unit price. Never infer consumption from informational average cost.
- [ ] Initial payment uses the already-completed Task5 settlement core. Initial partial debt principal is total minus initial payment; initial payment must not be inserted as a repayment against that already-reduced principal.
- [ ] Test informational cost4/margin1 with USD receipt5, without expense4 for prepaid200-point product; direct USD4 external yields one expense4+receipt5; stock import expense survives sale without another cost posting. Cards without optional codes save and never trigger empty download.
- [ ] Test rollback when a pin becomes unavailable/expense insertion fails; concurrent last-card buyers allow one; max quantity/duplicate codes remain within parameter batches. Test current warnings stay informational.
- [ ] Run unit/orders/wallet suites and API build. Do not expose partially upgraded forms.

## Task 7: Cancellation corrections and safe pin reuse

**Files:** orders service/routes, wallet reversal helper, `cancellation.test.ts`; remove/deprecate partial-return write route. Depends on Tasks3,5,6.

**Interfaces:** `OrdersService.cancel(id,{operationId},actor):Promise<{id,status:'Cancelled'}>`; order read DTO keeps legacy returned/refunded fields but new UI offers no such writes. POST return endpoint should return410 for all writes with clear error; retain read support and historical calculation for legacy data, rather than leaving a hidden V2 mutation path.

- [ ] Failing acceptance test: buy5000/$100, sell200 for5, cancel -> points5000, wallet purchase expense100 intact, receipt5 reversed, global profit-100. No additional restoration/reversal on replay, including a new operationId against already-cancelled order.
- [ ] Cancel direct USD cost4/sale5 -> reverse expense4/income5. Cancel stock sale -> restore only its pin, keep import expense, release active link, preserve order snapshots. Cancel partial sale -> reverse only actually paid receipts and cancel outstanding debt without deleting payments.
- [ ] Integrate design section7 algorithm, correction date=now, immutable cash/movement/debt history. Restore native units at current valuation without changing current rate. Use saved conversion allocation shares, not estimated cost or today's FX.
- [ ] Test mixed conversion example A/B exactly; A has two payments across two conversions; A partly unconverted; cancellation after newer rate change; different-order allocation unchanged; no negative EGP or repeated corrections.
- [ ] Release pin links and filtered ownership atomically. Test sell -> cancel -> sell same pin -> replay old cancel does not restore the second order's pin. Download from cancelled order rejects; legacy read remains intact. Old fully returned links must not block a new sale.
- [ ] Race cancellation versus payment/conversion: exactly one consistent ordering wins; after cancellation no new receipt or allocation may attach. Test rollback after an injected correction failure leaves order/allocations/balances unchanged.
- [ ] Preserve normal legacy Completed/PartiallyPaid cancellation using the design's explicit legacy path: restore/release pins, mark debts cancelled without deleting history, keep retrospective exclusion in the legacy reporting segment. Reverse only generated post-cutover legacy receipt entries for cashflow, profitEligible=false; no invented historical expense refund. Legacy partial-return states remain read-only. Test both a fully pre-cutover legacy order and one with a new post-cutover collection.
- [ ] Run cancellation + settlement + orders suites. Review that only this order's source-linked expense/proceeds reversed.

## Task 8: Cash reports, legacy boundary, contacts and backups

**Files:** reports service/routes, contacts service, backup service, `reporting.test.ts`. Depends on Tasks1-7. Seed source-linked purchase/receipt fixtures directly; Task9 subsequently verifies the inventory import endpoint writes those entries.

**Interfaces:** report DTO adds `accountingVersion`, `cutoverAt`, `current.netCashProfitUsd`, `current.usdIncome`, `current.usdExpenses`, matching `previous` cash fields, `today.netCashProfitUsd`, `estimatedMarginUsd`, `wallets`, `debts.byCurrency`, and separate `legacy` segment for pre-cutover ranges. Income/expense profit fields use eligible USD entries; cashflow separately includes capital/ineligible movements. `current` always describes V2 cash events; do not silently reuse old netProfit with mixed meanings. Contacts return `soldTotalsByCurrency` and `outstandingByCurrency`, per-order currency and boughtTotalUsd.

- [ ] Tests: purchase100 + prepaid sale5 -> USD expense100/income5/net-95, not-99; stock import40 + sale5 ->-35; direct purchase4+sale5 ->1; unpaid USD/EGP invoices alone produce no receipt income. Test payment date, not invoice date, controls cash period.
- [ ] Make V2 transaction rows the sole cashflow/profit source. Include USD rows with profitEligible in profit, all currency-grouped cash rows in their own cashflow views. EGP receipt native entry and later USD conversion must not both become USD income. Do not add new raw order payments/pin costs on top of generated transactions.
- [ ] Preserve legacy-only report formulas for events before cutover; split ranges crossing boundary. New collection of legacy USD receivable appears once in cashflow, never in V2 profit; old recorded revenue stays legacy. Unsold legacy stock sale needs no fabricated purchase expense. Test both and ensure report totals never combine recognition systems.
- [ ] Correct product informational margin to include TopUp/new snapshot totals. Preserve bounded parameter batching or aggregate SQL; do not load/decrypt all pins for reports. Existing trading revenue placeholder0 must be replaced with actual snapshot line revenues on affected V2 path.
- [ ] Debt/contact aggregates group by currency, exclude cancelled/written-off debt from open balance, and calculate totals over eligible data rather than summing the display's TOP30 order list. Do not convert native debt totals automatically. Query actual current wallets independently of selected period.
- [ ] Daily profit has independent day bounds from the existing web periodBounds('today',...) browser-local convention; pass explicit todayFrom/todayTo with the report request and validate both rather than using API-host local time. Existing main range semantics remain unchanged. Previous-period percentage compares V2 cash segments only; a pre-cutover/missing prior segment yields unavailable, never a fabricated percentage.
- [ ] Extend backup TABLES with bookkeeping_state/wallets/exchange_settings/financial_operations/wallet_entries/egp_allocations/game_images, include new columns, schemaVersion3. Test counts/new tables/images and no plaintext cached card codes. Run export only against test data, with test passwords/keys.
- [ ] Run reporting plus all backend suites and API build. Review sample report payloads against mirrored web DTOs before UI work.

## Task 9: Catalog editing, shared picker and stock workflow

**Files:** CatalogPage, new CatalogPicker, StockPage, mirrored DTO consumers, locales; new invalidation helper; API inventory routes/service for source-linked import expenses. Depends on Tasks3-6 contracts.

**Interfaces:** `CatalogPicker({tree,mode,selection,onChange,cardsOnly?})` where selection `{gameId:string;subcategoryId:string;productId:string}`; modes game/subcategory/product. It resets descendant selection whenever an ancestor changes and resolves existing stock `?product=` deep links. `invalidateFinancialQueries():Promise<void>` invalidates all financial/catalog/stock/contact prefixes documented in the design after mutations.

- [ ] Catalog forms add game-only image upload/remove/preview; subcategory kind/asset; native purchase/USD selling prices with correct units and unconfigured indicators. Preserve legacy bilingual DB naming synchronization and compact controls. Image-save failure shows retry while name edit remains understandable.
- [ ] Use apiUrl for authenticated image src, existing apiUpload for multipart; image failure falls back to game icon. No image-generation or external asset service required.
- [ ] Stock uses three horizontal selectors, filters to Cards; selected product controls existing list/import/remove flow. Disable actions for empty/archived selection; reset page/import state when product changes. Preserve `?import=1` and `?product=` behavior.
- [ ] Import labels cost as USD per accepted card; text/TXT requirement is primary, preserve working CSV/XLSX support. Include stable operationId in text/multipart import, validate file fields with same strict schema as text, preserve existing duplicate preview/classification. Update InventoryService import transaction to post exactly one accepted-pin expense through financial-postings; zero accepted ->no batch/no expense. This inventory API/backend work is owned here and must pass integration tests before UI acceptance.
- [ ] Every accepted card must have a validated nonnegative row cost or explicit default USD cost. Never silently fall back to0 when cost is missing; an intentionally free card requires explicit0. Show per-card versus accepted-total cost before import; only accepted row costs sum into the purchase expense.
- [ ] Extend orders test fixture or wallets suite to assert accepted2 at4 ->expense8 even with additional duplicate/invalid rows; identical import retry does not charge again. Preserve import batching/cipher/HMAC and count-removal locks/limit500/TXT export. Removal creates no purchase reversal.
- [ ] Use shared financial invalidation after import/remove/catalog mutations; no stale in-stock-count. Manual checks: keyboard/RTL/horizontal scroll/narrow phone; TopUp never selectable in stock; selecting another game cannot retain previous product invisibly.
- [ ] Run relevant backend tests and web build; use the validation companion for browser steps. Avoid introducing a UI test framework solely for selector markup.

## Task 10: Guided orders, currency display and simplified details

**Files:** OrderForm, OrdersPage, OrderDetailPage, CatalogPicker, invalidate helper, FinancePage debt/transaction sections, ContactsPage detail, locales. Depends on Tasks5-9.

- [ ] Replace flat product dropdown/manual total with staged game/subcategory/product-quantity flow, source-specific Cards inputs, TopUp lines and shared quote contract. Keep instant links as External preselection. Default USD/fully-paid/anonymous; expose customer/paid fields only for partial mode.
- [ ] Obtain a server quote after valid inputs/debounced changes or explicit preview; cancel/discard stale responses. Save uses the quote token from the same current draft. Changed inputs clear token, and PRICE_CHANGED refreshes summary and requires another deliberate save, never silent price acceptance.
- [ ] Preserve operationId across a failed network retry of unchanged submitted payload. Freeze the submitted payload/date and result identity while retrying. Changing any submitted field creates a new operationId. Never make a second order merely because automatic card download failed.
- [ ] Show informational native cost, USD total cost, estimated margin, sell currency total, paid/remainder. Fully paid name is nullable, not a fake Anonymous contact. Partial mode can choose existing contact or save typed name using existing patterns.
- [ ] Detail removes selectedIds/select controls/refund/return mutations/modal branches and selected-download helper. Preserve whole filtered TXT download, pagination, copy/view, cancel and applicable payment entry. Pure TopUp/no-code order shows summary and no empty auto-download.
- [ ] Cancellation presents automatic bookkeeping effects, including conversion correction when applicable; no supplier-confirmation gate. Use existing confirmation primitive. Refresh all affected query prefixes, not merely order/pins.
- [ ] Orders list, debts and contact detail render per-record currency; summaries/filter/sort do not mix USD/EGP/CNY. Debt payment form inherits immutable currency; linked debt metadata edits cannot submit principal. Generated Finance entries show source/reversal and omit edit/void; manual loan records show native amounts without USD profit claims.
- [ ] Add stable operationId to existing manual transaction, debt principal/edit/payment and bill-payment UI commands as required by Task5; preserve an unchanged submitted payload/date across network retries. Native manual debt amounts remain labeled CNY/EGP; manual USD debts keep the app's previous Finance behavior. Do not change recurrence scheduling UI.
- [ ] Manual regression matrix: paid anonymous Stock/External/TopUp; named partial USD/EGP; linked debt collection; repeat save/download failure; cancel after mixed conversion; legacy returned record read; all in English/Arabic and mobile width. Run web build and backend suites for changed contracts.

## Task 11: Wallet/EGP screens and truthful dashboard

**Files:** WalletPage, ExchangePage, router, shell/nav, DashboardPage, locales, invalidation helper. Depends on Tasks3,8,10.

- [ ] Add authenticated routes `/wallets/huawei`, `/wallets/yuan`, `/exchange` and More/dashboard links. Reuse WalletPage with explicit HUAWEI/CNY asset; invalid route asset cannot issue a purchase.
- [ ] Wallet screen shows actual units/USD rate/informational valuation, empty/unconfigured/loading/error states, purchase modal and DB-paginated signed history/order links. Modal clearly labels USD paid and units received; previews latest-rate replacement for all remaining units.
- [ ] Wallet initialization presents a one-time opening modal with current HUAWEI/CNY quantities/rates and EGP capital versus unrecognized-sales amounts, including explicit all-zero confirmation. No expense for holdings already owned. Order/import/purchase/payment writes blocked by setup point to it; no hidden automatic zero initialization. Explain classifications in ordinary owner-facing language and require explicit selection for positive EGP. Existing stock becomes usable immediately after setup.
- [ ] EGP screen shows actual received balance and configured selling rate, change-rate and convert buttons. Convert asks actual USD received/EGP-per-USD, previews exact EGP deduction and preserves operation identity on retry. Selling-rate update uses expectedVersion and handles409 without silently overwriting newer value.
- [ ] History shows original/corrected/effective conversions after order cancellation. Show that it is a bookkeeping correction; never claim the app executed a physical FX trade. No manual conversion reversal action required by this scope.
- [ ] Dashboard replaces hardcoded Huawei/Yuan/EGP converter sources and fabricated fallback changes with server values. Use USD labels for cash profit, real EGP wallet for converter and USD naming throughout affected controls. A display estimate cannot create a transaction. Daily card consumes today.netCashProfitUsd rather than current.revenue.
- [ ] Existing Savings/Visa cards have no backing accounts: remove their fabricated balances or show localized unavailable state, without inventing account features. Total capital label must use an actual defined report measure or rename to its existing inventory/cash meaning; do not label cost as account capital.
- [ ] Verify current wallets remain current when report period changes. On logout/401, all private query values disappear. Manual no-data assertions: balance0, unconfigured rates, no fake percentages, no conversion until configured/funded, no TopUp card export.
- [ ] Run web build, lint and final browser validation companion. Review localized text for unit/currency clarity and single-language headers.

## Task 12: Release verification, AI docs and deploy artifact

**Files:** AI docs, generated `apps/api/src/vercel-runtime.cjs`; source fixes only if validation reveals defects. No deployment without a separate implementation authorization/workflow.

- [ ] Execute every case in [validation companion](2026-10-26-wallet-trading-validation.md), including SQL reconciliation and concurrency/failure injection. Record actual evidence; do not count skipped DB tests as passed. Fix only relevant failures.
- [ ] Commands from repo root: `npm.cmd --prefix apps/api run test:unit`, `npm.cmd --prefix apps/api run test:integration`, `npm.cmd --prefix apps/api run build`, `npm.cmd --prefix apps/web run build`, `npm.cmd run lint`. Set TEST_DATABASE_URL explicitly for the isolated database; keep it out of logs. Node/test scripts do not exist yet in the planning baseline.
- [ ] After source API build succeeds, run `node scripts/bundle-vercel.cjs` from apps/api. Verify tracked bundle regenerated from dist/boot.js, no hand edits. Smoke test the deployment entry with test configuration and a test database; do not start against production credentials.
- [ ] Format/check only changed source/docs using local Prettier. Do not run repository-wide `format` over the user's working changes. Record unrelated pre-existing lint failures separately.
- [ ] Update FILE_INDEX for new files/exports; ARCHITECTURE for purchase->wallet->order->receipt->conversion->cancellation flows; CONVENTIONS for currency/profit/locking/idempotency/storage; PROJECT_MAP for test commands/schema migration; append dated CHANGELOG_AI entry. Correct the two documentation discrepancies listed in the design.
- [ ] Reconcile backup manifest/new tables/images and test restore mapping in a disposable DB; document manual restore procedure because an in-app restore endpoint does not currently exist.
- [ ] Produce release notes: cash-profit definition, legacy boundary, required catalog setup, opening balance decision, maintenance deployment order, stale-client refresh, rollback checkpoint. Request final owner review of the concrete implementation if release approval is needed. Planning documents alone are not permission to publish.

## Completion criteria

Every prompt requirement maps to the design, task, and validation companion. Purchases are expensed once, receipts recognized once, native balances reconcile, EGP conversion/cancellation portions reconcile, anonymous/partial customer rules hold, cancelled pins can resell, and historical data remains readable. All required checks have recorded evidence; unresolved policy choices are resolved before coding, not guessed silently.
