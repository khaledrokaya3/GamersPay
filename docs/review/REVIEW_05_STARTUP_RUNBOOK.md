# RUNBOOK_STARTUP: Production Deployment & Go Live Runbook (Round 3)

This runbook guides system administrators, DevOps engineers, and the business owner through fresh database setup, catalog prerequisites, the rebuild procedure, the Stop-Bot protocol, data entry, external T-SQL database backup, live preview verification, atomic Go Live cutover, bot balance reconciliation, post-cutover equity corrections, and disaster recovery rollback.

---

## Phase 1: Application Rebuild & Service Verification

Before initiating Entry Mode or running Go Live cutover, perform a clean build of all services:

```bash
# 1. API Build & Vercel Bundle
npm --prefix apps/api run build
cd apps/api && node scripts/bundle-vercel.cjs && cd ../..

# 2. Web Frontend Build
npm --prefix apps/web run build

# 3. Code Verification
npm run lint
```

---

## Phase 2: Database Initialization (Fresh Rebuild Authority)

MoneyTracker enforces authority exclusively through the unified clean rebuild schema:

1. Create an empty SQL Server database named `MoneyTracker`:
   ```sql
   CREATE DATABASE [MoneyTracker]
   COLLATE Latin1_General_100_CI_AI_SC_UTF8;
   GO
   ```
2. Execute [`docs/DATABASE_SCHEMA.sql`](docs/DATABASE_SCHEMA.sql) against `MoneyTracker`.
3. This creates all core commerce, ledger, and `entry_mode_*` draft tables, triggers, and seeds `dbo.bookkeeping_state` with `initialized_at = NULL` and `singleton_key = N'singleton'`.
4. Configure API environment variables (`apps/api/.env`):
   - `DATABASE_URL`: SQL Server connection string with `encrypt=true`.
   - `BOT_DATABASE_URL`: Connection string to the GearUp/bot database (optional if running without bot).
   - `PIN_ENCRYPTION_KEY`: 32-byte hex key for AES-256-GCM stock PIN encryption.
   - `PIN_HMAC_KEY`: Minimum 32-byte high-entropy key used for blind PIN search and HMAC-SHA256 preview tokens.
   - `JWT_SECRET`: Minimum 32-byte secret for session cookies.
   - `AUTH_PEPPER`: Secret pepper for Argon2 password hashing.
   - `FRONTEND_ORIGIN`: Canonical HTTPS URL of the web application.

---

## Phase 3: Owner & Catalog Setup (During Entry Mode)

In Entry Mode, catalog and contact management endpoints are accessible while operational commerce (sales, orders, expenses) is locked.

1. **Owner Setup**: Log in to the web interface. On first run, create the single owner account with a secure password.
2. **Setup Games & Subcategories**:
   - Navigate to `/catalog`.
   - Add your games (e.g. "PUBG Mobile", "Free Fire").
   - Create subcategories under each game:
     - `Cards` (for stock codes/pins).
     - `TopUp` (for direct user ID recharge).
   - Create products with appropriate default sell prices.
3. **Setup Contacts (Optional)**:
   - Navigate to `/contacts`.
   - Add initial customer or supplier records if you want opening debts explicitly mapped to contacts.

---

## Phase 4: Bot Database Reset, Migration Order & Stop-Bot Protocol

To ensure seamless synchronization and prevent race conditions across the non-atomic database boundary:

### 4.1 Order of Execution

1. **MoneyTracker DB Initialization**: Deploy `MoneyTracker` database from `docs/DATABASE_SCHEMA.sql` as detailed in Phase 2.
2. **Bot DB Initialization & Migration**: Ensure the separate bot database schema is deployed with:
   - `dbo.users` table containing `balance_usd` and `balance_egp`.
   - `dbo.integration_events` table for event streaming.
3. **STOP THE BOT PROCESS**:
   - Stop the automated Telegram bot background process (systemd, Docker container, or pm2).
   - **When to stop**: Stop the bot worker BEFORE entering opening bot deposit balances in Entry Mode.
   - **Why**: Stopping the bot ensures zero incoming customer deposits or purchases occur while the operator inspects balances, drafts opening data, and prepares for cutover.

### 4.2 Bot State Verification

Inspect the bot database state:

```sql
-- 1. Check outbox watermark
SELECT ISNULL(MAX(id), 0) AS watermark, COUNT(*) AS total_events FROM dbo.integration_events;

-- 2. Check authoritative customer balances
SELECT SUM(ISNULL(balance_usd, 0)) AS total_usd, SUM(ISNULL(balance_egp, 0)) AS total_egp FROM dbo.users;
```

The bot must remain completely stopped until Go Live cutover succeeds.

---

## Phase 5: Entering Opening Draft Data

Navigate to `/entry-mode`. The screen presents 6 structured tabs. All sections must be explicitly confirmed:

### 5.1 Balances & Currencies Tab

- **USD Cash**: Physical and bank USD cash (e.g. `5000.0000`).
- **Baseline EGP per USD Rate**: Official conversion rate (e.g. `50.0000`).
- **Opening EGP Lots**:
  - Add each lot with amount and rate (e.g. Lot 1: `100000.0000` @ `50.0000`, Lot 2: `50000.0000` @ `50.0000`).
  - Flagged with `income_eligible = 0` (zero profit leak on future conversion).
- **Huawei Points**: Units (e.g. `1000.0000`) and USD cost per point (e.g. `0.9000`).
- **CNY Balance**: Units (e.g. `2000.0000`) and USD cost per CNY (e.g. `0.1400`).
- Click **"Confirm Balances Section"**.

### 5.2 Opening Stock Tab

- Select product, enter unit cost in USD (e.g. `$10.0000`), and upload/paste pre-owned codes.
- Codes are encrypted immediately via AES-256-GCM.
- Injected with **NO procurement expense row**.
- Click **"Confirm Stock Section"**.

### 5.3 Existing Debts Tab

- Enter outstanding balances:
  - **Lent (Receivables)**: e.g. Customer owes `$1000.0000` USD.
  - **Borrowed (Payables)**: e.g. Supplier owed `$200.0000` USD.
- Opening debt repayments will be recorded as neutral balance-sheet swaps (`profit_eligible = false`).
- Click **"Confirm Debts Section"**.

### 5.4 Recurring Bills Tab

- Enter active recurring commitments (salaries, subscriptions, rent).
- Set recurrence anchor date. If anchored in the past, next occurrence schedules in the future (no historical backlog).
- Click **"Confirm Bills Section"**.

### 5.5 Active Investments Tab

- Enter external certificates/deposits (principal in EGP, monthly return rate, start date, maturity date).
- Schedule rule: `next_due_at` will be scheduled strictly after the cutover instant.
- Click **"Confirm Investments Section"**.

### 5.6 Bot Integration Tab

- Enter unspent USD and EGP balances currently held in the bot account (e.g. USD: `$38.0000`, EGP: `49900.0000`).
- Or toggle "Start Without Bot" if launching independently.
- Click **"Confirm Bot Section"**.

---

## Phase 6: External Database Backup Commands (Mandatory Pre-Cutover)

> [!WARNING]
> The MoneyTracker application does NOT take an automatic in-app backup. After Go Live cutover, the only rollback mechanism is a database backup you took yourself.
> The Go Live dialog displays this warning: _"This app does not take a backup. After Go Live the only rollback is a database backup you took yourself."_

Execute this T-SQL command directly in SQL Server Management Studio (SSMS) or `sqlcmd` immediately before clicking Go Live:

```sql
-- Take external backup before Go Live cutover
BACKUP DATABASE [MoneyTracker]
TO DISK = N'C:\Backups\MoneyTracker_PreGoLive.bak'
WITH FORMAT, INIT, COMPRESSION, STATS = 10;
GO
```

---

## Phase 7: Pre-Flight Preview Verification & Go Live Execution

### 7.1 Pre-Flight Preview Verification

Navigate to `/entry-mode` -> **"Preview & Go Live"** tab:

1. Verify **Total Capital** equals the exact algebraic sum of all opening assets.
2. Confirm **Opening Profit** is identically `$0.0000`.
3. Verify that all 6 sections display confirmed badges.
4. Verify 0 validation errors.

### 7.2 Execute Cutover

1. Read the warning banner: _"This app does not take a backup. After Go Live the only rollback is a database backup you took yourself."_
2. Type **"GO LIVE"** in the confirmation input.
3. Click **"Execute Go Live Cutover"**.
4. The transaction executes atomically:
   - Validates preview HMAC token.
   - Verifies bot watermark matches integration outbox.
   - Reconciles bot balances against live bot database.
   - Enforces encrypted PIN uniqueness.
   - Writes opening lots and initial balances.
   - Sets `bookkeeping_state.initialized_at = cutover_at = SYSUTCDATETIME()`.
   - Stores the immutable audit snapshot in `dbo.entry_mode_audit_snapshots`.
   - Purges draft tables.
   - Unlocks operational commerce and redirects to `/`.
5. **Restart Bot Worker**: Restart the automated bot background service. It resumes processing new integration events strictly where `id > watermark`.

---

## Phase 8: Bot Balance Reconciliation & Worked Example

### 8.1 The Worked Example

Consider a production deployment where the Telegram bot management screen reports:

```
👥 Users Management
✅ Active: 2
🛑 Blocked: 1
🇺🇸 Total USD: 38.00
🇪🇬 Total EGP: 49900.00
🔗 Total remaining links: 0
♾️ Infinity users: 1
```

### 8.2 Why Discrepancies Occurred in Legacy Outbox Aggregation

- In older setups, calculating bot balance solely via `integration_events` outbox (`SUM(deposits) - SUM(purchases)`) produced negative numbers (`$0.00 - $300.00 = -$300.00 USD`) when users deposited before the integration event log was active.
- Clamping to zero caused silent coercion and obscured the true state.

### 8.3 The Round 3 Reconciliation Solution

1. **Authoritative User Table Lookup**: If `dbo.users` has `balance_usd` and `balance_egp`, MoneyTracker queries:
   ```sql
   SELECT SUM(ISNULL(balance_usd, 0)) AS total_usd, SUM(ISNULL(balance_egp, 0)) AS total_egp FROM dbo.users;
   ```
   This matches the bot management interface exactly: **$38.00 USD** and **49,900.00 EGP**.
2. **Zero Clamp Removed**: If the outbox is used or a genuine mismatch exists, raw signed values are preserved. If actual deposits minus purchases differs from entered amounts (or is negative), Go Live aborts with `BOT_BALANCE_MISMATCH` showing BOTH entered and actual numbers as they are:
   ```json
   {
     "code": "BOT_BALANCE_MISMATCH",
     "message": "عدم تطابق رصيد البوت: المدخل دولار=38.0000, جنيه=49900.0000 مقابل البوت دولار=38.0000, جنيه=49900.0000"
   }
   ```
3. When entered values match ($38.00 USD, 49,900.00 EGP), Go Live succeeds smoothly without errors.

---

## Phase 9: Post-Go-Live Adjustments (`EquityCorrection`)

If you discover an error in your opening balances after Go Live (such as physical cash counted incorrectly):

- **Do not** fabricate fake orders or expenses.
- Use the **Equity Correction** endpoint (`POST /api/wallets/equity-correction`) or the admin balance adjustment dialog.
- Parameters:
  ```json
  {
    "operationId": "d3b07384-d113-4ec6-89b2-3c8ec5bb9fb9",
    "asset": "USD",
    "amount": "50.0000",
    "reason": "Physical vault count discrepancy correction",
    "confirm": true
  }
  ```
- Equity corrections are recorded with `profit_eligible = 0` and audited, ensuring your trading profits remain 100% accurate.

---

## Phase 10: Disaster Recovery & Rollback Plan

### Rollback Scenario A: Error during Go Live execution

If Go Live fails (e.g. bot balance mismatch, network glitch, PIN collision):

- The entire operation executes inside a single SQL transaction.
- The transaction automatically rolls back.
- `bookkeeping_state.initialized_at` remains `NULL`.
- All draft records in `dbo.entry_mode_*` remain 100% intact.
- Correct the reported discrepancy and re-preview.

### Rollback Scenario B: Emergency Reversion Post-Go-Live

Once Go Live cutover succeeds, the database is in live production mode. **Never attempt to reset Entry Mode by executing `UPDATE dbo.bookkeeping_state SET initialized_at = NULL`.** Setting `initialized_at = NULL` on a database with live transactions, orders, and ledger entries corrupts financial invariants and is strictly prohibited. Once live, always live.

If an unrecoverable operational mistake occurred during opening data entry that was discovered immediately after cutover:

1. Stop API and automated bot background processes immediately.
2. Execute the T-SQL restore script to restore the pre-go-live database backup:
   ```sql
   USE [master];
   ALTER DATABASE [MoneyTracker] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
   RESTORE DATABASE [MoneyTracker]
   FROM DISK = N'C:\Backups\MoneyTracker_PreGoLive.bak'
   WITH REPLACE;
   ALTER DATABASE [MoneyTracker] SET MULTI_USER;
   GO
   ```
3. Restart the API workers. The restored database will cleanly resume in Entry Mode with all pre-cutover drafts and state preserved.
4. Correct the opening draft data and repeat the verification and Go Live procedure.
