# Architecture

## Main Modules

- Web boot: `main.tsx` registers PWA service worker, renders `Providers`, then `RouterProvider`.
- Web app shell: `gate.tsx` checks `/auth/status` and `/auth/session`; `AppShell.tsx` renders navigation, quick-add, session countdown/lock. Desktop includes shared `moreLinks` destinations (including wallets/exchange) and an explicit More link; Cards and Top-up have separate desktop and mobile navigation entries.
- Web API layer: `shared/api/client.ts` builds `/api` URLs, sends cookies/CSRF header, converts API errors to `ApiClientError`, clears private React Query cache on 401.
- Web state: TanStack Query owns server data; `shared/state/ui-store.ts` stores locked dark cyber theme, period filters, quick-add state, lock reason.
- API boot: `boot.ts` loads env in non-production, builds `AppContext`, initializes hasher/finance timers, creates Fastify app, listens on env port.
- API app: `create-app.ts` registers helmet/CORS/cookie/multipart/rate-limit/swagger, issues CSRF cookie/header, verifies CSRF/session, maps `DomainError` to JSON errors.
- API context: `context.ts` wires `EnvService`, `Database`, auth use-cases, services, repositories, `PinCipher`, `ReportsService`, `BackupService`.
- API routes: `routes/*.ts` parse input with `zod`/`parseBody`, require current user where needed, delegate to `app.ctx`.
- Database: `db/database.ts` wraps `mssql`, parameter binding, row camel-casing, transactions, `inList`.
- Shared contracts: `apps/api/src/shared/*` and `apps/web/src/contract/*` mirror constants, schemas, money/trading/finance helpers.

## Key Data Flows

### 1. Auth Setup/Login/Session

1. `main.tsx` -> `Providers` -> `Root` in `app/gate.tsx`.
2. `Root` calls `api<AuthStatusDto>('/auth/status')`; route `routes/auth.ts/registerAuthRoutes` calls `authStatus.execute()` and `webauthn.enabled()`.
3. If setup needed, `SetupScreen` posts `/auth/setup`; route parses `setupSchema`, calls `SetupOwnerUseCase.execute`.
4. `SetupOwnerUseCase` validates `isValidPassword`, hashes with `Argon2PasswordHasher.hash`, creates owner/session via `PrismaAuthRepository.createOwnerAndSession`.
5. If login, `LoginScreen` posts `/auth/login`; `LoginUseCase.execute` evaluates lockouts, verifies hash, records session/audit.
6. `attachSession` signs JWT with `JwtSessionTokenizer.sign` and sets `mt_session` cookie with `setSessionCookie`.
7. Later requests pass through `create-app.ts` session preHandler: verify JWT, load session with `ctx.auth.findSession`, check `isSessionUsable`, set `request.currentUser`.

### 2. Catalog / Stock

Commerce terminology uses Codes/أكواد for the internal Cards kind. The USD purchase method is displayed as Visa/فيزا, CNY as Yuan/يوان; request/storage currency codes are unchanged. New Codes categories/imports/external sales require USD. Native Huawei/CNY purchases are restricted to TopUp, while historic native-funded Codes remain readable and cancellable.

1. Catalog stores one game name and optional SQL-backed JPEG/PNG/WebP image (2MB maximum), subcategory Cards/TopUp and USD/HUAWEI/CNY purchase asset, and product native purchase/USD selling prices. Media routes require authentication; tree returns image URLs keyed by version and full SQL update timestamp. Matching image URLs allow private immutable browser caching; stale/unversioned URLs are not cached. Catalog mutations preserve legacy bilingual names.
2. `CatalogPicker` renders game images, subcategories and products horizontally. Stock filters to Cards and resets dependent selection/input state on parent changes.
3. Text/file import validates active parents and accepted pin codes, requires explicit per-card USD cost, and performs encrypted bulk inserts plus one source-linked USD expense atomically under `runFinancialOperation`. Duplicate/invalid rows do not incur expense; unchanged retries return the original import summary.
4. Existing paginated list/reveal/TXT and count-removal paths remain. The stock list uses a fixed ten-row page and search only, with adjacent Add (+) and Remove (-) actions. Count removal does not invent a financial refund. Subcategory kind/asset changes lock the subcategory and reject incompatible stock or cancellable orders, including Completed orders whose pins could return.

### 3. Orders / Payments / Cancellation

1. Cards history/new/detail use `/cards`, `/cards/new`, `/cards/:orderId`; Top-up uses corresponding `/topups` routes. Each history page filters its own kind and offers only its own create action. Old `/orders` URLs redirect by `kind`/`create`/Cards `instant` query, while generic `/orders/:orderId` and wrong-section detail URLs resolve to the matching canonical detail after loading. Desktop/mobile navigation and quick-add expose both types separately. The API classifies saved lines and filters before TOP100. `OrderForm` filters games/subcategories by kind and selects one product; Cards asks quantity/source. Top-up checkout can opt into aggregate invoice and per-line native-cost overrides equivalent to the applicable pre-create subset of order editing. Server quote validates hierarchy, fulfillment source, quantity, stock, native/global purchase rate, aggregate available Huawei/CNY balance and configured selling FX. It computes native units, USD cost snapshots and USD/EGP invoice totals; override allocation is exact and remainder-safe, and `pricingToken` binds the resulting amounts. Creation re-quotes under wallet locks, so later spending cannot create an unfunded order.
2. Fully paid is default and can remain anonymous. Partial payment requires a customer, is strictly below invoice total, and creates a linked Lent debt for the remainder in sale currency. Cards use Stock or External. Stock cost and selling price are automatic. External UI requires native per-card purchase cost and an editable USD per-card selling price; the server validates optional External-only `sellUnitUsd`, uses it in quote/token/invoice/margin and saves it in existing price snapshots. EGP uses the configured selling FX rate. Existing API callers may still omit the override and use catalog pricing. External codes are optional and quantity checked; TopUp never requires pin codes.
3. One create transaction claims `operationId`, locks required resources, inserts order/name/pricing snapshots, debits Huawei/CNY or records direct USD procurement expense, claims stock pins and records initial receipt/debt. Stock and prepaid-wallet cost snapshots never create a second expense.
4. `order-settlement.ts/recordOrderReceipt` is shared by Order and linked Debt payment routes. Order/debt balances are locked together; payments cannot exceed the balance, change currency or target cancelled orders. USD receipts create full eligible USD income; EGP receipts create native Finance income and eligible EGP ledger lots, with no USD income yet. Legacy collections remain non-profit-eligible.
5. Order detail retains product-filtered ten-stock-pin pagination, payment history, informational cost/margin and grouped `order#<number>.txt` download. Encrypted external card codes are decrypted only for authenticated order detail/download and shown in the detail page alongside stock cards. Selection/refund/partial-return actions are removed; return endpoint responds410 and old return data remains readable.
6. Cancellation locks order/debts/wallets, appends cash/native reversals, restores owned stock or wallet units, releases active pin links, marks linked debts Cancelled and preserves payments. External card lines with saved codes re-encrypt those codes into Returned stock and retain their original direct purchase expense or native-wallet spend; external lines without saved codes retain the earlier reversal behavior. It corrects only that order's EGP allocation shares, including mixed conversions, retaining original wallet/stock purchase expenses and other orders' shares. Replays have no additional effect.
7. Cards and Top-up history query the server by browser-local day bounds, returning all orders for that selected day. Previous/next/date navigation and status/currency filters drive the daily order list and statistics.
8. The daily list batches compact line summaries (game image/name, subcategory/product, quantity/source/cost) in one follow-up SQL query. Cards expose a direct confirmed Cancel action. GearUp game/subcategory use fixed IDs and cannot be modified or archived through ordinary catalog APIs; its products use the shared bot package endpoints.
9. Financial forms freeze command IDs, payload and timestamp after lost responses. Date-only forms use the current instant for today and preserve unchanged edited timestamps, avoiding future-noon and rollout-midnight failures.

### 4. Wallets / Finance / Reports

Daily wallet reads accept paired ISO `[from,to)` bounds (at most27hours for DST calendar days). `wallet-daily.ts` joins movements to safe order/product/customer projections in batches, combines matching receipt/spend display rows and returns a summary calculated before sign filtering/pagination. Huawei/CNY receipts are allocated by original selling weights across purchase assets with exact remainder allocation. Full cost is recognized once on spend date; later collections add receipts only. EGP orders show native receipts and USD equivalents from saved rates or original paired-price basis; unknown historical rates remain disclosed. Purchases reduce the new daily result by their source-linked USD expense. Conversions/investment transfers are movements, not new sales. This owner-requested result intentionally differs from cash profit: purchase5 + receipt20 − cost2 gives13. Wallet channels can overlap; do not sum these page metrics into global profit.

Financial display uses exact decimal `formatAmount` and trims insignificant zeros (four places, twelve for rates), without changing stored precision. `OrderSummary` is shared by wallet record details; the owner maintains its styling and the OrdersPage desktop/mobile layouts.

Ordinary stock removal requires an immutable operation ID. Its financial-operation result holds only removed encrypted-row IDs; replay decrypts those same rows for the authenticated download and never removes another batch. Returning saved external codes divides the authoritative USD line cost at four decimals and assigns the remainder to the final code, retaining original native spending and posting no second expense.

Bill dates retain the original UTC calendar anchor through month/year clamping. Generation includes today and one next due date, reconciles invalid future unpaid placeholders under rule/range locks, and preserves paid/past history. Schedule edits and payments acquire rule locks before occurrence locks; stale Skip cannot change Paid. Listing includes all unpaid bills and only the latest200 paid/skipped records, disclosed in the UI.

1. `WalletService` owns Huawei/CNY/EGP balances and append-only ledger entries. One-time opening setup records existing holdings, including one EGP balance, without a new expense. Schema migration seeds zero wallets and unconfigured rates, with opening pending and an immutable rollout timestamp.
2. Huawei/CNY purchases add units, record one USD expense and replace the global USD-per-unit rate for all remaining units. Historical order snapshots remain unchanged. Wallet summaries also return lifetime purchased/spent/received/converted units and USD procurement cost, while screens expose paginated additions, spends and reversals with an All/incoming/outgoing sign filter applied before pagination.
3. The exchange form accepts EGP spent and the actual EGP/USD rate, then calculates USD received to four decimals. Conversion debits the entered EGP, allocates convertible EGP receipt lots newest-first (LIFO), posts all converted USD as eligible cash income, and saves the entered rate for future EGP quotes in the same transaction. Investment funding keeps its established oldest-first reservation order. Manual EGP income creates a `ManualIncome` wallet receipt lot in the same transaction; edits/voids synchronize that lot and reject reductions below converted or investment-reserved amounts. Older USD-input API commands remain valid. EGP history shows original/corrected/effective converted USD, and cancellation corrects the cancelled order's share.
4. `financial-postings.ts` provides deterministic command hashing/replay, source/effect identities, journal posting and linked reversal helpers within SQL transactions. Decimal math uses Decimal.js and bounded mirrored schemas. Generated journals reject generic edit/void; manual V2 entries cannot predate rollout and legacy entries cannot move across it.
5. Finance groups native USD/CNY/EGP records without summing unlike currencies and shows category/date/source/note in labeled transaction cards. Linked debts link to their order detail. Manual non-USD debts remain native Finance records outside trading wallets; linked EGP debt collections enter the EGP wallet exactly once. Manual USD debt cash semantics remain compatible. Bills still use anchor recurrence, missed overdue occurrences plus one next pending occurrence, and idempotent source-linked USD payment expenses.
6. Reports sum eligible V2 USD cash entries once. Informational trading margin is separate; pre-rollout reports retain their legacy calculation in the API but the dashboard no longer shows its card. Current wallet valuations are independent of period filters; local today bounds are supplied explicitly. Contacts aggregate all orders/debts by currency.
7. Dashboard uses actual wallet balances, USD income/expenses/net cash profit, native debts and inventory. Orders history and detail show gross sales, actual purchase cost, and USD trading profit/loss (including negative loss values); EGP sales retain separate native totals and use saved USD equivalents for the trading result. Wallet/exchange routes show lifetime ledger statistics without mixing currencies. Wallet/exchange routes are available through navigation and dashboard links. Financial mutations invalidate dependent Query caches; logout/session expiry clears private caches.

### 5. MidasBuy integration (bot-owned GearUp catalog/stock with active customer polling)

Bot events persist a bounded normalized `activity_details_json` snapshot of allowlisted Telegram/package/source fields. Telegram identity comes from `users.telegram_id`, not the internal user key. Imported profiles/package details reflect what was available at import, not guaranteed immutable event-time metadata. Legacy activity performs bounded best-effort enrichment from the optional bot DB and local package mirror; missing fields remain unavailable. No raw event payload, PINs or credentials enter these DTOs. Apply the explicit commerce-details upgrade before deploying to an existing database.

1. An optional `BOT_DATABASE_URL` opens a separate SQL Server connection only for bot commands. MoneyTracker's additive bot migration stores one integration state row, imported event journal, and reserved product/stock/order ownership tables. The static GearUp game and Cards subcategory are seeded by fixed IDs; GearUp package metadata and aggregate stock remain authoritative in the bot database.
2. Start locks the singleton and opens a durable `bot_import_windows` epoch at the bot outbox watermark. Stop records its closing watermark; pending events in that enabled interval continue importing while Off, and later stopped-period activity is excluded. Restart opens a separate window. Reconcile drains these same eligible windows in batches, never arbitrary history. Event, Finance/EGP receipt lot and cursor commit together. Concurrent scans share process single-flight and SQL singleton/window locks.
3. USD/USDT deposits post one eligible USD income; EGP deposits add native income and an eligible wallet lot for later USD conversion. GearUp purchases are informational only. Accepted imports from either admin produce one USD expense before PIN activation. `20261027-bot-import-windows.sql` appends once-only reversals for the former generated purchase-income bug. Legacy stopped windows with no saved boundaries cannot be reconstructed automatically. Separate bot database backup remains required. Only the permanent GearUp Cards subcategory can have `stock_owner=bot`; catalog guards and a SQL constraint enforce the mapped scope. Other subcategories, including additional GearUp subcategories, use normal MoneyTracker stock.
4. A startup scan and five-minute timer run admin sync and stock recovery regardless of customer Start/Stop. External schedulers call token-protected `POST /bot/sync`; successful scheduled scans are throttled to five minutes, while owner Reconcile retries immediately. Serverless deployments still require an external scheduler. Games supports create/edit/toggle/soft archive with version checks, caller operation hashes, the bot's `midasbuy:gearup-admin-events` application lock, and its durable admin outbox. Soft deletion disables the bot package and archives the local mirror; enabling in either admin restores it. Independent USD/EGP selling prices remain authoritative in the bot.
5. `BotStockService` imports/removes/claims the actual bot PIN rows through conditional transactional operations under the same bot admin lock. The API-only `BOT_GEARUP_PIN_ENCRYPTION_KEY` must match the bot key. PINs are globally deduplicated with the existing bot HMAC/AES format; operation results hold IDs and request hashes only. Manual sales read live bot prices, costs and availability. Durable local claim intents serialize create/recovery; failed saves release only their own claims. Cancellation atomically queues a retryable restore and never exposes local delivery snapshots as available stock. `bot_pin_snapshots` reuses encrypted delivered-code records for order history. Old independent GearUp stock is quarantined by the shared-stock migration for reconciliation, without another expense. Unknown historical acquisition costs remain unknown. Imported customer events snapshot `bot_user_id` and sold PIN cost. Date-bounded activity returns seven filter-independent cards: gross USD/EGP deposits, same-day per-customer/currency unspent deposits, import expense, USD/EGP GearUp sales and daily GearUp result. Full sale coverage transfers sale value; partial coverage is capped by immutable card margin. Lifetime formulas remain unchanged.

### 6. Backup Export

1. `routes/backup.ts` accepts password, zip password, and attachment flag at `POST /backup`.
2. `BackupService.createZip` verifies owner password with configured `PasswordHasher`.
3. It reads fixed `TABLES`, including wallet/FX/bookkeeping/media and MoneyTracker bot-integration metadata, converts rows to CSV, decrypts local `pin` codes into a `code` column, optionally includes `data/uploads` files, and strips plaintext replay caches from financial operation results; category budgets remain excluded. The bot's separate database is not included.
4. It creates an AES-256 encrypted zip via `archiver-zip-encrypted`, adds schemaVersion3 `manifest.json`, appends `AuditAction.BackupDownload`.
5. Route streams the zip and calls `removeTemp` when the stream closes.

### 7. Investment Money

1. /investments and /investments/:id expose four investment types funded exclusively from the native EGP wallet:
   - **Direct Stocks (direct_stocks)**: Manual equity positions with optional informational quantity. Sold in full via /investments/:id/sell.
   - **Clouds (clouds)**: Daily/scheduled yield accounts with optional earning_cap. Accruals clip to cap (earning_cap - lifetime_earned); once cap is reached, new accruals pause while existing held returns release on release days, transitioning status to Completed when zero held returns remain. Supports full/partial withdrawals via /sell and rate updates via POST /investments/:id/rate.
   - **Gold Funds (gold_funds)**: digital (unallocated grams valued against live authoritative investment_gold_prices per 18k/21k/24k) and physical (bullion with per-gram purchase price and optional making charge). Digital sells/funds require expectedPriceId matching latest price; physical gold sales require user-entered proceeds.
   - **Equity Funds (equity_funds)**: Categorized mutual fund positions (growth, alanced, sector, index) tracking units count, NAV unit price, and optional management fee %. NAV updates recorded in investment_price_history via POST /investments/:id/price; sales require expectedPriceId.
2. Funding/returning principal is a transfer; realized EGP gain/loss is recorded in Finance upon sale/redemption. EGP funding debits the wallet and reserves original convertible receipt lots. On partial or full sales, released principal lots are apportioned across reservation lots with exact F09 remainder allocation (final lot takes remainder, conserving total principal). On loss, released lots equal min(sale_amount, sold_cost_basis) and unreturned loss stays consumed in reservations (no false capacity restored). On gain, full sold_cost_basis is released and the gain is minted as an InvestmentProfit lot.
3. Startup/minute processing in a long-lived process and independent POST /api/investments/sync cron catch up due returns on status = 'Active' accounts. Daily inactive weekdays accrue on credited balance; held returns do not compound. Partial daily schedules store `heldReleaseWeekday` in `schedule_json`: ordinary active days credit only their own return, while the selected active day calculates today's return before releasing all held profit. New/edited partial schedules require the field; persisted legacy schedules may omit it and retain release-on-any-active-day behavior. Dashboard daily values mean credited today, while monthly estimates include earnings held on inactive days. Cairo local times, month-end/leap anchors, snapshots, and unique account/due records survive retries and downtime.
4. Monetary overflow preserves the successful prefix, stores the first failed occurrence and keeps the account readable/withdrawable. Failed accounts are excluded from automatic scans until a schedule repair resumes from the uncredited occurrence; completed history is unchanged. Zero percent pauses new earnings and allows held returns to release.
5. All legacy /close calls are replaced by discriminated union /sell requests. Legacy Stock and Yield database constraints are replaced by CK_investments_kind for the 4 types. History tables investment_gold_prices, investment_price_history, and investment_rate_history track live price and yield audits. Database schema is unified in docs/DATABASE_SCHEMA.sql and pps/api/sql/20261101-investment-types.sql. Backup service includes all new tables with foreign-key safe restoration ordering.

### 8. Order money corrections

1. Cards/Top-up history and detail open one `OrderEditModal`. `GET /orders/:id/edit-state` reads a coherent locked snapshot plus authenticated owner ID and SHA-256 state token. POST `edit-preview` returns receipt, debt, refund and original-rate cost effects; POST `edit` repeats validation under order/debt/wallet locks. Currencies, rates, quantities and delivered codes remain fixed. Only active accounting-v2 orders are editable.
2. `order-adjustments.ts` uses existing `runFinancialOperation` replay before stale-state checks. New corrections require today's Cairo date. It stores immutable before/after snapshots in `order_adjustments`, applies net native cost changes per wallet, posts direct-USD cost differences once, and updates current invoice/cost/line projections. Exact `sell_total_usd_snapshot` avoids multiplying rounded unit prices in product reports. USD order margins use invoice cents; EGP retains saved USD valuation. Independently priced GearUp orders without an FX snapshot retain the original EGP/USD quote ratio, stored in history as an immutable pricing basis so zero-price edits cannot lose it.
3. Fully paid increases either collect the difference or create/reopen a named debt. Existing unpaid orders adjust debt without collecting through Edit. Discounts down to retained payment settle debt. Below-paid totals require explicit refund confirmation, append a native-currency expense and allocate positive `order_payment_refunds` to newest effective payments. Debt principal is invoice minus effective unlinked receipts; effective linked debt payments then determine remaining debt. Finance, Contacts, Reports and receipt-lot allocation all subtract refunds once.
4. EGP refunds debit the wallet even below zero while preserving earlier conversions and invested funds. Receipt capacity subtracts refunds; future funding/conversion still requires actual available cash. Cancellation reverses signed cost corrections, refund entries and original cash movements once, restoring net native units and retained receipts. Existing invested-receipt cancellation restrictions remain.
5. Order edits use a normal Save button and load current server amounts. A failed save leaves the fields editable without an uncertain-result banner. Browser session storage protects replay in the background: unchanged values against the same state reuse the exact command; changed amounts or a refreshed order state start a new operation. State-token checks prevent late older requests from applying over newer changes. Fields disable only during the active request or for an ineligible order. Confirmed saves invalidate financial views. Encrypted backups include both history tables and line snapshots. Apply `20261029-order-adjustments.sql` to an existing database before this API, or rebuild from updated `DATABASE_SCHEMA.sql`; no migration runs at boot.

### 9. Unified Multi-Asset Physical Wallet Ledger & Currency Exchange

1. `dbo.wallets` tracks four physical assets: `USD`, `EGP`, `CNY`, and `HUAWEI`. Physical wallet balances represent real-world liquid and electronic asset holdings.
2. Atomic wallet balance adjustments use `updateWalletBalance(tx, asset, delta)`. All financial movements (manual cash transactions, debt principal/repayment, recurring bill payments, and order receipt settlement) update their respective native wallet atomically.
3. Order settlement (`order-settlement.ts`) passes `{ skipWalletUpdate: true }` when calling `postCashEntry` to prevent duplicate EGP crediting alongside `wallets.receiveEgp`.
4. Valuation rules: USD is valued at 1:1; EGP is converted to USD via the authoritative `egp_per_usd` rate from `dbo.exchange_settings`; CNY and HUAWEI are valued by their stored `usd_per_unit` weighted procurement costs.
5. Currency exchange debits EGP, consumes convertible receipt lots newest-first (LIFO), mints full converted USD as eligible cash profit, updates the USD physical wallet, and stores the transaction rate as the authoritative baseline for future order quotes.
6. Zero double-counting invariant: physical wallets directly represent capital. Reports evaluate net worth directly from `dbo.wallets` without adding cash journal totals on top of wallet balances.
7. Concurrency lock ordering: multi-wallet operations lock assets in strict alphabetical order (`'CNY', 'EGP', 'HUAWEI', 'USD'`) under `WITH (UPDLOCK, HOLDLOCK)` to eliminate transaction deadlocks.

### 10. Total Capital & Daily Profit Ledger

Daily report buckets and date links use the `Africa/Cairo` calendar (DST-aware); month starts and one-day bounds are resolved to Cairo wall-clock midnight rather than UTC or host-local time. Investment gains/returns created as EGP wallet lots are not profit-eligible conversion sources. Closed equity/gold positions allow zero units/weight only with `status = Closed`; active positions remain positive. Dashboard cash flow and sales margin are separate metrics, while the daily capital ledger remains unchanged.

1. Total Capital formula evaluates true net worth across all asset classes with zero double-counting:
   `TotalCapitalUsd = TotalStockValueUsd + PhysicalWalletsUsd + ActiveInvestmentsUsd + NetDebtsUsd`
   - **PhysicalWalletsUsd** consists of:
     - USD physical cash (1:1).
     - EGP physical cash valued at TODAY'S market rate: `egpBalance / egp_per_usd` (from `dbo.exchange_settings`). EGP rate fluctuations revalue total equity without posting artificial profit to the daily trading ledger. Receipt timestamps are preserved for newest-first conversion allocation and exact reversal tracking.
     - Chinese Yuan (CNY) valued at weighted average procurement cost (`cnyUnits * usd_per_unit`).
     - Huawei points valued at weighted average procurement cost (`huaweiPoints * usd_per_unit`).
   - **Bot Isolation Invariant (BUG-01 & BUG-05)**: Bot customer deposits are already physically present in the owner's physical wallets. Therefore, bot unspent deposits and bot sales/revenue are strictly excluded from Total Capital. They are surfaced as separate "Analytics Only" blocks on the `/bot` and `/capital` pages. Bot GearUp margin is displayed as "Info only" in the daily ledger and counts as $0 in capital totals.
2. Formula ribbon on `/capital` reconciles every single asset card against the grand total header with live status badges:
   `Stock + Huawei + Yuan + EGP + Investments + USD Cash + Debts = Total Capital`.
3. Daily profit stream (`capitalDailyLedger`) calculates date-bounded cash-realized profit with daily navigation. Capital-neutral asset movements (codes stock procurement, debt principal lending, debt repayment, bot sales info) are recorded as $0.00 net impact ledger events with dedicated neutral visual indicators.
4. `/capital` has a display-only USD/EGP switch. Every normalized total, formula component, analytics amount and daily-ledger value uses the current report rate in EGP mode; native Huawei/CNY/EGP/USD composition remains unchanged and no value is persisted.

### 11. Cash-Realized Order Profit

1. Orders track both expected profit (`sell - cost`) and cash-realized profit (`paid - cost`).
2. Order summary and history lines display cash-realized profit/loss in green/red when partially paid, with expected profit subtitle. When fully paid, full margin is realized.
3. Partial payments record cash collected minus cost on Day 1 in the daily ledger. The unpaid balance creates a linked Lent debt.
4. When the customer repays the debt on Day 2, the repayment realizes the remaining profit in the daily profit ledger on that day.
5. Uncollected linked-order receivables in `dbo.debts` are included exactly once in `NetDebtsUsd`, alongside manual work debts, because they are an accounts-receivable asset. They do not enter cash-realized profit until collected.

### 12. Dual Currency (USD & EGP) & Personal Finance Classification

1. Transactions, recurring bills, and bill occurrences natively support both `USD` and `EGP` currencies.
2. Recurring bill rules store native currency, auto-generate occurrences in that currency, and execute payments in the native asset.
3. Personal vs Work categorization: transactions, debts, and bills can be marked with `is_personal = 1`. Personal transactions are assigned `profit_eligible = 0` so personal living expenses never distort commercial trading margins.
4. Personal USD Cash analytical card: displayed beside Work USD Cash on the Total Capital page, isolating personal net cash flow while keeping the real money unified in physical wallets.
5. Immutable dates: transaction and debt creation timestamps use the current instant and cannot be modified on subsequent edits.
6. Active manual EGP income rows are convertible receipt provenance. Upgrade backfill creates missing `ManualIncome` wallet entries; future create/update/void operations keep provenance and physical balances atomic.

### 13. Managed Accounts & Credentials Vault (/accounts)

1. Dedicated credential vault in `dbo.managed_accounts` storing third-party platforms (Bybit, Razer, Huawei, Google, Steam, Binance, etc.).
2. Account passwords are encrypted at rest using AES-256-GCM via `PinCipher`.
3. Vault UI features: platform filter chips with nested dynamic count pills, full-text search, sorting (Recently Added, Platform, Email), grid/list switcher, masked passwords with toggle and one-click copy, and manual balance tracking.

### 14. iSagha Gold Price Scraper & Automated Synchronization

1. Real-time scraping of authoritative Egyptian gold prices from `isagha.com` for 18k, 21k, and 24k karats via `fetchIsaghaGoldPrices`.
2. Fallback regex parsers support both desktop HTML table rows and mobile card tiles.
3. Synchronizations atomically update `dbo.investment_gold_prices`, revalue active digital gold positions, increment versioning, and log `PriceUpdated` audit events.

### 15. Stock Batch Operations & Duplicate Reason Disambiguation

1. Instant batch stock code imports bypass preview and insert encrypted pins with immediate source-linked USD procurement expenses.
2. Duplicate code detection distinguishes three explicit states: `duplicate_in_stock`, `already_sold`, and `already_removed`.
3. Atomic, replay-safe batch rollback (`revertBatch`) deletes an untouched imported batch and posts a linked cash reversal that refunds its USD wallet debit; generic count removal still creates no refund. The dated repair migration restores old batches that were previously voided without a wallet refund. Card restoration (`restoreRemoved`) re-activates erroneously removed cards.

### 16. Entry Mode -> Go Live Flow

1. Fresh database or uninitialized state (`bookkeeping_state.initialized_at IS NULL`) activates Entry Mode.
2. Fastify preHandler gate hook in `create-app.ts` blocks operational routes (`/orders`, `/sales`, `/expenses`, etc.) with `409 ENTRY_MODE_ACTIVE`.
3. Web SessionGate in `gate.tsx` redirects all traffic to `/entry-mode`.
4. Draft tables (`entry_mode_*`) store Balances, EGP Lots, Stock, Debts, Bills, Investments, and Bot parameters in total isolation from the live ledger.
5. Preview calculates Total Opening Capital and enforces the zero opening profit invariant ($0.0000 opening profit), returning an HMAC-SHA256 signed preview token tied to the draft content hash.
6. Safety backup can be exported and acknowledged before Go Live.
7. Go Live transaction executes atomically:
   - Locks physical wallets in deterministic ascending order (`'CNY', 'EGP', 'HUAWEI', 'USD'`).
   - Clears stale `dbo.bot_import_windows` and initializes epoch 1 at the bot outbox watermark with `opening_egp_rate`.
   - Posts opening USD cash with `{ skipWalletUpdate: true }`, updates `dbo.wallets` USD balance, and records an `Opening` audit entry in `dbo.wallet_entries`.
   - Sets Huawei and CNY balances, updates baseline EGP exchange rate, and inserts initial EGP ledger lots.
   - Migrates encrypted draft stock into `dbo.pins` without duplicate expense.
   - Creates opening debts, bill rules, initial occurrences, and EGP-funded investment positions with reservations.
   - Sets cutover timestamp (`bookkeeping_state.initialized_at`), records immutable JSON audit snapshot (no plaintext PINs), and purges draft tables.
8. Post-go-live balance corrections use `POST /wallets/equity-correction` (`income_eligible = 0`, `profit_eligible = 0`, fully audited).

### 17. Append-Only Exchange Rate History (Option C), Pending Bot Queue & Multi-Asset Invariants

1. Whenever the selling exchange rate is modified (via `setSellingRate` or Entry Mode / Go Live seed), an immutable record is appended to `dbo.exchange_rate_history` with `egp_per_usd decimal(28,12)`, `effective_from datetime2 UTC`, and `source`.
2. Bot sync for `GearUpPurchased` events locates the latest rate history row where `effective_from <= completed_at` (strict check: future rates are rejected; rates with `effective_from <= completed_at` are matched). This rate is permanently recorded on `dbo.bot_events.exchange_rate` and used for the card transaction.
3. **Stuck Event Queue (`dbo.bot_pending_events`)**: If a bot sale occurs before any rate exists (`BOT_RATE_MISSING`), it is isolated into `dbo.bot_pending_events` with full payload and error reason. The watermark cursor advances past the event so subsequent bot deposits and sales with a valid rate continue syncing unblocked. On every sync cycle, `drain()` attempts to replay pending events first. A persistent error notification is surfaced on the Bot page until resolved.
4. **Wide EGP Exposure Guard**: Entry Mode Preview and Go Live enforce an authoritative `egp_per_usd > 0` whenever ANY EGP asset exists (physical EGP wallet balance, EGP lots, EGP debts, EGP investments, or bot customer deposits), blocking cutover with `EGP_RATE_REQUIRED` otherwise.
5. Investment redemptions credit the physical EGP wallet in full (`parts.saleAmount`) and emit realization cash entries with `{ skipWalletUpdate: true }`, maintaining strict 1:1 physical ledger balance consistency.
6. Multi-asset wallet ledger invariants are maintained across all 19 cash entry call sites, guaranteeing that physical wallet balances equal opening balances plus journal ledger movements.

## External Services / APIs / Env Names

- SQL Server via `mssql`; env: `DATABASE_URL`. Optional MidasBuy connection: `BOT_DATABASE_URL`; scheduler authentication: `BOT_SYNC_TOKEN`; shared-code crypto: `BOT_GEARUP_PIN_ENCRYPTION_KEY`.
- WebAuthn via browser credentials and `@simplewebauthn/*`; origin/RP derived from request origin and `FRONTEND_ORIGIN`.
- IP geolocation lookup in `WebauthnService.placeOf`: `https://ipwho.is/{ip}`.
- Vercel/serverless behavior via `VERCEL`; configs in `apps/api/vercel.json`, `apps/web/vercel.json`.
- Browser/PWA APIs: service worker registration, manifest, WebAuthn, `fetch`, Blob/download.
- Local file storage: `apps/api/data/uploads` for attachments; OS temp dir for backup zips.
- API env names: `NODE_ENV`, `PORT`, `DATABASE_URL`, `BOT_DATABASE_URL`, `BOT_SYNC_TOKEN`, `BOT_GEARUP_PIN_ENCRYPTION_KEY`, `JWT_SECRET`, `AUTH_PEPPER`, `FRONTEND_ORIGIN`, `COOKIE_SECURE`, `TRUST_PROXY`, `ARGON2_MEMORY_COST`, `ARGON2_TIME_COST`, `ARGON2_PARALLELISM`, `PIN_ENCRYPTION_KEY`, `PIN_HMAC_KEY`, `VERCEL`.
- Web env names: `VITE_API_BASE`.

## Schema and Verification

- Recovered F01–F12 audit fix tracking and actual rerun evidence: `docs/ai/AUDIT_2026-10-28.md`. Auth compares UUID identity without case sensitivity while retaining signature, expiry and revocation checks. Transient investment transaction/lock failures stay retryable; only deterministic account arithmetic failures pause processing. API/browser investment start validation uses the same inclusive ten UTC calendar years, retaining milliseconds (February29 rolls toMarch1 when needed). Fresh rebuild has EGP-only investments and no obsolete USD investment cash table.
- Upgrades: wallet-trading, midasbuy-gearup, `20261027-bot-import-windows.sql`, `20261027-gearup-shared-stock.sql`, `20261028-gearup-subcategory-ownership.sql`, then the dated additive scripts `20261124-bot-daily-statistics.sql`, `20261124-manual-egp-income-lots.sql`, and `20261124-inventory-revert-repair.sql`; clean rebuild: `docs/DATABASE_SCHEMA.sql`. Stop API workers while applying upgrades. Bot schema requires the previously supplied bot-agent integration migration; these new scripts apply only to MoneyTracker. Package mirrors reject older bot package versions under local link locks; failed-order recovery normalizes SQL UUID casing before matching ownership.
- API `test:unit` covers decimal, service/route, reporting and encrypted-backup behavior without SQL. `test:integration` covers real SQL catalog/orders/settlement/wallets/cancellation and requires an isolated `_test` DB. Apply schema to that disposable DB before testing.
- SQL migration execution/concurrency and browser smoke checks remain separate release checks; see the dated progress/validation handoff.
