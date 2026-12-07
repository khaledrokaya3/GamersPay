# Bot Integration, Static Game, and Order/Stock UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Execution belongs to another coding agent after owner review and approval; do NOT implement during this planning session.

**Goal:**

1. Create a protected static game and subgame in the catalog that cannot be removed/archived, allowing products to be added, edited, removed, with configurable purchase cost and USD + EGP selling prices.
2. Synchronize stock cards (import and removal) between MoneyTracker and the external Telegram bot database (`MidasBuyInvitationBot` / `dbo.gearup_pins`) using the bot's AES-256-GCM encryption and HMAC-SHA256 pin hashing.
3. Build a dedicated Bot page in MoneyTracker web with a **Start / Stop Trigger System**:
   - When **Start** is activated: ignores all historical transactions and begins collecting new completed deposits (Binance USDT $\rightarrow$ USD funds, Vodafone Cash $\rightarrow$ EGP funds) and GearUp purchases into MoneyTracker.
   - When **Stop** is activated: halts collection and keeps the trigger system offline.
4. Update the Stock page UI: move the Remove button beside the Import button, restyle them as Add (`+` icon) and Remove (`-` icon), and remove the status filter dropdown, keeping only the search input.
5. Redesign Order cards on both Cards and Top-up pages to show: game photo & name, subgame name, product name, quantity, purchase cost paid by owner, user selling price, amount paid so far, status badge, code source (`Stock` vs `External`), customer name, order number, and an action button to **Cancel order**.

**Architecture:**

- **Bot Bridge (`BotDatabase` & `BotCrypto`):** Direct SQL Server connection to the bot's database (`dbo.deposits`, `dbo.gearup_packages`, `dbo.gearup_pins`, `dbo.gearup_purchases`) with encryption compatibility matching `MidasBuyInvitationBot.md`.
- **Watermarked Trigger Engine (`BotSyncService`):** Persistent singleton state in `dbo.bot_sync_state` storing `is_running`, `started_at`, `last_deposit_id`, `last_purchase_id`.
- **Catalog Protection:** `is_static` flag on `dbo.games` and `dbo.subcategories` preventing deletion/archival via domain errors and UI controls.
- **Contracts & DTOs:** Mirrored between API and Web with decimal pricing and strict Zod validation.

---

## Global Constraints & Guidelines

- **Planning only in this session:** No edits to production code or schema execution until the owner approves this plan and resolves clarifications.
- **Preserve confirmed accounting rules:**
  - Expense points/currency purchases once upon acquisition; order costs are informational.
  - EGP receipts are recognized as USD income only after conversion.
  - Cancellation reverses recorded order effects and restores active pin links.
- **Zero plain PIN logging:** Never log plaintext card codes or encryption keys.
- **Isolated Database:** All backend tests must use an isolated test database ending in `_test`.
- **Preserve existing local edits:** Do not revert or overwrite unrelated uncommitted changes in the repository.

---

## Confirmed Decisions

1. **Order Actions:** Omit the "Edit Order" button for now. Only provide the **Cancel Order** button (with confirmation modal) on the order cards.
2. **Bot Database Hosting:** The bot database is hosted on a separate external SQL Server. Credentials will be provided via `BOT_DATABASE_URL` and `GEARUP_PIN_ENCRYPTION_KEY` in `apps/api/.env`. The backend must handle network latency, reconnects, and connection timeouts gracefully without crashing MoneyTracker.
3. **Static Game Naming:**
   - Game: `GearUp` (`name_en = 'GearUp'`, `name_ar = N'جير اب'`)
   - Subgame: `Bot Cards` (`name_en = 'Bot Cards'`, `name_ar = N'بطاقات البوت'`)

---

## Task Breakdown

### Task 1: Static Game Schema, Catalog Protection & Multi-Currency Product Pricing

**Files:**

- Modify: `apps/api/src/modules/catalog/catalog.service.ts`
- Modify: `apps/api/src/routes/catalog.ts`
- Modify: `apps/api/src/shared/commerce.ts` & `apps/web/src/contract/commerce.ts`
- Modify: `docs/DATABASE_SCHEMA.sql`
- Create migration: `apps/api/sql/20261027-static-game-and-bot-sync.sql`
- Tests: `apps/api/tests/catalog-static.test.ts`

**Details:**

1. Schema additions:
   - `ALTER TABLE dbo.games ADD is_static BIT NOT NULL CONSTRAINT DF_games_is_static DEFAULT 0;`
   - `ALTER TABLE dbo.subcategories ADD is_static BIT NOT NULL CONSTRAINT DF_subcategories_is_static DEFAULT 0;`
   - `ALTER TABLE dbo.products ADD default_sell_price_egp DECIMAL(18, 4) NULL;`
2. Seed / ensure static game and subgame:
   - Static game: `name_en = 'GearUp'`, `name_ar = N'جير اب'`, `is_static = 1`.
   - Static subcategory: `name_en = 'Bot Cards'`, `name_ar = N'بطاقات البوت'`, `fulfillment_kind = 'Cards'`, `purchase_asset = 'USD'`, `is_static = 1`.
3. Guard deletion in `CatalogService`:
   - `archiveGame(id)`: If `game.is_static === true`, throw `DomainError(ErrorCode.VALIDATION_ERROR, 'Static game cannot be removed', 400)`.
   - `archiveSubcategory(id)`: If `subcategory.is_static === true`, throw `DomainError(ErrorCode.VALIDATION_ERROR, 'Static subcategory cannot be removed', 400)`.
4. Allow products in this static subcategory to be added, edited, and removed with:
   - `purchasePrice` (purchase cost)
   - `defaultSellPrice` (USD sell price)
   - `defaultSellPriceEgp` (EGP sell price)
5. Update `CatalogPage.tsx`:
   - Display a "Static / Bot Linked" badge on the static game/subgame.
   - Hide the delete/archive button for static game and subgame.
   - Product edit modal includes USD cost, USD sell price, and EGP sell price inputs.

---

### Task 2: Bot Database Connection & Cryptography Bridge

**Files:**

- Create: `apps/api/src/db/bot-database.ts`
- Create: `apps/api/src/modules/bot/bot-crypto.ts`
- Modify: `apps/api/src/config/env.ts`
- Tests: `apps/api/tests/bot-crypto.test.ts`

**Details:**

1. Config:
   - Add optional `BOT_DATABASE_URL` (SQL Server connection string) and `GEARUP_PIN_ENCRYPTION_KEY` (string min 16 chars) to `env.ts`.
   - If not set, bot services gracefully flag status as `unconfigured`.
2. Crypto Bridge (`bot-crypto.ts`):
   - Implement exact bot crypto algorithms specified in `MidasBuyInvitationBot.md`:
     - `normalizePin(pin: string): string` (whitespace trimmed).
     - `hashPin(pin: string, key: string): string` (HMAC-SHA256).
     - `encryptPin(pin: string, key: string): string` (AES-256-GCM, 12-byte IV, returning `base64(iv):base64(authTag):base64(ciphertext)`).
     - `decryptPin(payload: string, key: string): string` (AES-256-GCM verification and decryption).
3. Bot Database Client (`bot-database.ts`):
   - Dedicated connection pool to query `dbo.deposits`, `dbo.gearup_packages`, `dbo.gearup_pins`, `dbo.gearup_purchases`.

---

### Task 3: Bidirectional Stock Card Sync (Add & Remove)

**Files:**

- Modify: `apps/api/src/modules/inventory/inventory.service.ts`
- Modify: `apps/api/src/routes/inventory.ts`
- Create: `apps/api/src/modules/bot/bot-stock-sync.service.ts`
- Tests: `apps/api/tests/bot-stock-sync.test.ts`

**Details:**

1. Package matching:
   - Match MoneyTracker product to bot `dbo.gearup_packages` by name or package mapping.
2. Adding cards (Import):
   - When cards are imported into MoneyTracker for a product under the static GearUp subcategory:
     - In addition to standard MoneyTracker pin import, encrypt each card with `bot-crypto.encryptPin` and hash with `bot-crypto.hashPin`.
     - Insert into bot's `dbo.gearup_pins` with `package_id`, `pin_encrypted`, `pin_hash`, `status = 'available'`, `created_at = SYSUTCDATETIME()`.
     - Handle duplicate hash errors gracefully and reconcile counts.
3. Removing cards:
   - When `/inventory/remove-count` is executed in MoneyTracker for the static product:
     - Also execute conditional removal in bot database:
       ```sql
       UPDATE dbo.gearup_pins
       SET status = 'removed', removed_at = SYSUTCDATETIME()
       WHERE id IN (
         SELECT TOP (@count) id FROM dbo.gearup_pins
         WHERE package_id = @packageId AND status = 'available'
         ORDER BY id ASC
       ) AND status = 'available';
       ```

---

### Task 4: Bot Trigger Engine & Transaction Collection Service (Start / Stop)

**Files:**

- Create: `apps/api/src/modules/bot/bot-sync.service.ts`
- Create: `apps/api/src/routes/bot.ts`
- Create table in MoneyTracker: `dbo.bot_sync_state`
- Tests: `apps/api/tests/bot-sync.test.ts`

**Details:**

1. State management table in MoneyTracker:
   ```sql
   CREATE TABLE dbo.bot_sync_state (
     singleton_key NVARCHAR(32) NOT NULL PRIMARY KEY CONSTRAINT DF_bot_sync_singleton DEFAULT N'singleton',
     is_running BIT NOT NULL CONSTRAINT DF_bot_sync_running DEFAULT 0,
     started_at DATETIME2 NULL,
     last_deposit_id BIGINT NULL,
     last_purchase_id BIGINT NULL,
     last_polled_at DATETIME2 NULL,
     updated_at DATETIME2 NOT NULL CONSTRAINT DF_bot_sync_updated DEFAULT SYSUTCDATETIME()
   );
   ```
2. API endpoints:
   - `GET /api/bot/status`: Returns current state (`isRunning`, `startedAt`, `lastPolledAt`, connection health, summary counts).
   - `POST /api/bot/trigger/start`:
     - Sets `is_running = 1`, `started_at = SYSUTCDATETIME()`.
     - Queries current `MAX(id)` from bot `deposits` and `gearup_purchases` so **all historical transactions are ignored**.
   - `POST /api/bot/trigger/stop`:
     - Sets `is_running = 0`. Stops collection immediately.
   - `GET /api/bot/transactions`:
     - Returns paginated list of collected deposits and purchases since `started_at`.
3. Background polling / trigger execution:
   - While `is_running === 1`:
     - **Deposits:** Poll bot `dbo.deposits` where `id > last_deposit_id AND created_at >= started_at AND status IN ('confirmed', 'paid')`.
       - Binance deposit (`currency = 'usd'`) $\rightarrow$ post USD cash entry in MoneyTracker (`type = 'income'`, `source_kind = 'BotDeposit'`, amount).
       - Vodafone Cash deposit (`currency = 'egp'`) $\rightarrow$ credit EGP wallet in MoneyTracker (`WalletService.receiveEgp`).
     - **Purchases:** Poll bot `dbo.gearup_purchases` where `id > last_purchase_id AND created_at >= started_at AND status = 'completed'`.
       - Record sale order in MoneyTracker and decrement stock.
     - Advance watermarks `last_deposit_id` and `last_purchase_id`.

---

### Task 5: Stock Page UI Polish

**Files:**

- Modify: `apps/web/src/features/stock/StockPage.tsx`
- Modify: `apps/web/src/locales/en.json` & `apps/web/src/locales/ar.json`

**Details:**

1. Button repositioning:
   - Move the Remove button directly beside the Import button in the main card.
   - Style them consistently:
     - **Add Codes:** `<Button ...><Plus className="h-4 w-4" /> {t('stock.addCodes', 'Add Codes')}</Button>`
     - **Remove Codes:** `<Button variant="danger" ...><Minus className="h-4 w-4" /> {t('stock.removeCodes', 'Remove Codes')}</Button>`
2. Filter simplification:
   - In `PinList`: remove the `<select>` status filter dropdown (`all`, `InStock`, `Sold`, `Returned`, `Removed`).
   - Expand the search input to occupy the full toolbar width.

---

### Task 6: Order Cards UI Redesign (Cards & Top-Up Pages)

**Files:**

- Modify: `apps/web/src/features/orders/OrdersPage.tsx`
- Modify: `apps/api/src/modules/orders/orders.service.ts` (include line game image/details in `list` response)
- Modify: `apps/web/src/locales/en.json` & `apps/web/src/locales/ar.json`

**Details:**

1. Enhance API `GET /orders` list query:
   - Include primary line's game name, game image URL/version, subcategory name, product name, quantity, line cost snapshot, and source (`Stock` vs `External`).
2. Order card presentation:
   - **Header:**
     - Game image thumbnail (or fallback icon) + Game name, Subgame name, Product name.
     - Order number badge (`#1042`).
     - Customer name (or "Anonymous").
     - Status badge (`Completed`, `PartiallyPaid`, `Cancelled`, etc.).
   - **Details Grid:**
     - Quantity (`Qty: 2`).
     - Source (`Stock` or `External` for Cards; hidden for TopUp).
     - Purchase cost paid by owner (`Cost: $X.XX USD`).
     - Price to be paid by user (`Total: $Y.YY USD` or `EGP`).
     - Amount paid until now (`Paid: $Z.ZZ`).
     - Remaining balance / debt if partial.
   - **Action Buttons:**
     - **Cancel Order:** Calls `/orders/:id/cancel` with confirmation modal. Disabled if already Cancelled. (Edit button omitted per confirmation).

---

### Task 7: Dedicated Bot Page (`/bot`) in Web Application

**Files:**

- Create: `apps/web/src/features/bot/BotPage.tsx`
- Modify: `apps/web/src/app/router.tsx`
- Modify: `apps/web/src/app/shell/AppShell.tsx` (add navigation entry)
- Modify: `apps/web/src/locales/en.json` & `apps/web/src/locales/ar.json`

**Details:**

1. Navigation:
   - Add "Bot" / "بوت الموزع" route `/bot` in desktop sidebar and mobile navigation drawer.
2. Status & Controls Banner:
   - Large status indicator: "ONLINE (Collecting)" vs "OFFLINE (Stopped)".
   - Primary action button:
     - When offline: **"Start Trigger System"** (green / glow).
     - When online: **"Stop Trigger System"** (red / danger).
   - Shows active session start timestamp (`started_at`).
3. KPI Summary:
   - USD Deposits Added, EGP Deposits Added, GearUp Purchases Count, Stock Available in Bot.
4. Data Tabs:
   - **Deposits Tab:** Binance USDT & Vodafone Cash completed deposits.
   - **Purchases Tab:** GearUp packages sold, buyers, currencies, prices.
   - **Stock Tab:** Packages with available/sold/removed counts.

---

### Task 8: Verification, AI Documentation & Build Checks

**Files:**

- Modify: `docs/ai/FILE_INDEX.md`
- Modify: `docs/ai/ARCHITECTURE.md`
- Modify: `docs/ai/CHANGELOG_AI.md`
- Verification suite:
  - Run API unit tests: `npm.cmd --prefix apps/api run test:unit`
  - Run API integration tests: `npm.cmd --prefix apps/api run test:integration` (against isolated test DB)
  - Run Web production build: `npm.cmd --prefix apps/web run build`
  - Run Root lint: `npm.cmd run lint`
  - Regenerate Vercel bundle: `node apps/api/scripts/bundle-vercel.cjs`
