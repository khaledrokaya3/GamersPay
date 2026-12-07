# RUNBOOK_STARTUP: MonsterASP.NET + Vercel Production Runbook (Round 6)

This runbook provides the exact, safe procedure for owner Khaled to deploy, initialize, verify, backup, and cut over MoneyTracker (FlowFi) to production.

---

## 0. Production Architecture & Environment Invariants

- **Frontend**: Hosted on **Vercel** (`apps/web`). Vercel proxies all `/api/*` traffic to the MonsterASP.NET backend via [`apps/web/vercel.json`](apps/web/vercel.json).
- **Backend API**: Hosted on **MonsterASP.NET** (Windows hosting, URL e.g. `https://moneytracker-api.runasp.net`).
- **Databases**: Both the **Website DB** (`MoneyTracker`) and the **Bot DB** run on remote Microsoft SQL Server instances provisioned through MonsterASP.NET.
- **No LocalDB, No localhost, No pm2**: Production runs exclusively on cloud infrastructure.
- **Bot Decoupling**: Khaled stops and starts the Telegram bot manually. The website backend never depends on the bot process being active.

---

## Phase 1: Local Code & Artifact Verification `[EXECUTED]`

Every code change and test suite has been built and executed locally against disposable SQL Server databases before any deployment step.

```bash
# 1. API Build & Vercel Bundle
npm --prefix apps/api run build
cd apps/api && node scripts/bundle-vercel.cjs && cd ../..

# 2. Web Frontend Build
npm --prefix apps/web run build

# 3. Lint & Typecheck
npm run lint
```

**Status**: `[EXECUTED]` - All builds and lint pass with 0 errors.

---

## Phase 2: Remote Database Rebuild on MonsterASP.NET `[NOT EXECUTED]`

> [!IMPORTANT]
> MonsterASP.NET manages database creation through its control panel. Do NOT use `CREATE DATABASE [MoneyTracker]` in scripts. Instead, use the panel-assigned database.

### 2.1 Wipe Existing Test Data `[NOT EXECUTED]`

1. Log in to the **MonsterASP.NET Control Panel** -> **Databases** -> **MS SQL**.
2. Select your website database (e.g. `db_aXXXX_money`).
3. Either:
   - Click **Wipe / Empty Database** if provided in your MonsterASP.NET panel, OR
   - Connect via **SQL Server Management Studio (SSMS)** using your MonsterASP.NET remote host (e.g. `sqlXXXX.site4now.net` or `sql.runasp.net`), username, and password, and execute:
     ```sql
     -- Drop all foreign keys and tables in website database
     EXEC sp_MSforeachtable 'ALTER TABLE ? NOCHECK CONSTRAINT ALL';
     EXEC sp_MSforeachtable 'DROP TABLE ?';
     ```

### 2.2 Deploy Authoritative Schema `[NOT EXECUTED]`

Run [`docs/DATABASE_SCHEMA.sql`](docs/DATABASE_SCHEMA.sql) on the empty database using one of the following concrete methods:

#### Method A: Via SSMS (Recommended)

1. Open SSMS and connect to your MonsterASP.NET SQL server:
   - **Server name**: `sqlXXXX.site4now.net` (from MonsterASP.NET database details)
   - **Authentication**: SQL Server Authentication
   - **Login**: `db_aXXXX_money_admin`
   - **Password**: Your database password
   - **Options**: In Connection Properties, select `Encrypt connection = True` and check `Trust server certificate = True`.
2. Open [`docs/DATABASE_SCHEMA.sql`](docs/DATABASE_SCHEMA.sql).
3. Ensure the active database dropdown is set to your assigned database (e.g. `db_aXXXX_money`).
4. Click **Execute** (or press F5).

#### Method B: Via `sqlcmd` Command-Line

From your local terminal, run:

```bash
sqlcmd -S "sqlXXXX.site4now.net" -U "db_aXXXX_money_admin" -P "YourPassword" -d "db_aXXXX_money" -N -C -i docs/DATABASE_SCHEMA.sql
```

#### Method C: Via MonsterASP.NET Web SQL Query Panel

1. In MonsterASP.NET Control Panel, navigate to **Databases** -> **MS SQL** -> Click **Manage / Web Admin** (myLittleAdmin / web query tool).
2. Open a new query window, paste the contents of [`docs/DATABASE_SCHEMA.sql`](docs/DATABASE_SCHEMA.sql), and execute.

### 2.3 Verify Initial Database State `[NOT EXECUTED]`

Run the following verification query:

```sql
SELECT singleton_key, initialized_at FROM dbo.bookkeeping_state;
-- Must return exactly 1 row with singleton_key = N'singleton' and initialized_at IS NULL

SELECT COUNT(*) AS history_count FROM dbo.exchange_rate_history;
-- Must return 0 rows (rate history will be seeded during Entry Mode Go Live)

SELECT COUNT(*) AS pending_count FROM dbo.bot_pending_events;
-- Must return 0 rows (table exists and is empty)
```

---

## Phase 3: MonsterASP.NET Environment Variables `[NOT EXECUTED]`

Configure the following environment variables in the MonsterASP.NET management panel for your Node.js application (under **Web Sites** -> your site -> **Configuration** -> **Application Settings**).

Exact variable definitions in [`apps/api/src/config/env.ts`](apps/api/src/config/env.ts):

| Variable Name                   | `env.ts` Reference | Description & Production Value                                                          |
| :------------------------------ | :----------------- | :-------------------------------------------------------------------------------------- |
| `NODE_ENV`                      | line 5             | Set to `production`                                                                     |
| `PORT`                          | line 6             | Assigned by MonsterASP.NET or default port (e.g. `3000` / `80`)                         |
| `DATABASE_URL`                  | line 7             | Remote SQL connection string to MonsterASP.NET website DB with `encrypt=true`           |
| `BOT_DATABASE_URL`              | line 8             | Remote SQL connection string to MonsterASP.NET bot DB with `encrypt=true`               |
| `JWT_SECRET`                    | line 12            | Random 32+ character string for secure user session cookies                             |
| `AUTH_PEPPER`                   | line 13            | Random 32+ character string for Argon2 password hashing                                 |
| `FRONTEND_ORIGIN`               | line 14            | Production Vercel URL starting with `https://` (e.g. `https://moneytracker.vercel.app`) |
| `COOKIE_SECURE`                 | line 15            | Set to `true` (enforced when `NODE_ENV=production`)                                     |
| `TRUST_PROXY`                   | line 16            | Set to `true` (for reverse proxy behind IIS/Vercel)                                     |
| `PIN_ENCRYPTION_KEY`            | line 20            | Exactly 64 hex characters (32 bytes) for AES-256-GCM code encryption                    |
| `PIN_HMAC_KEY`                  | line 21            | Exactly 64 hex characters (32 bytes) for blind search & preview HMAC                    |
| `BOT_SYNC_TOKEN`                | line 9             | (Optional) 32+ character token for bot webhooks                                         |
| `INVESTMENT_SYNC_TOKEN`         | line 10            | (Optional) 32+ character token for investment jobs                                      |
| `BOT_GEARUP_PIN_ENCRYPTION_KEY` | line 11            | (Optional) Key used by bot for pin encryption                                           |

---

## Phase 4: Vercel Frontend Configuration `[NOT EXECUTED]`

In [`apps/web/vercel.json`](apps/web/vercel.json):

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": "vite",
  "installCommand": "npm install --include=dev",
  "buildCommand": "npx tsc -p tsconfig.json --noEmit && npx vite build",
  "rewrites": [
    {
      "source": "/api/:path*",
      "destination": "https://moneytracker-api.runasp.net/api/:path*"
    }
  ]
}
```

Deploy the frontend repository to Vercel. Ensure Vercel environment variables include `VITE_API_URL=/api` (or empty string, defaulting to relative `/api`).

---

## Phase 5: Mandatory Throwaway Rehearsal Script `[VERIFIED ON DISPOSABLE DB]`

> [!TIP]
> Before entering real production financial figures, Khaled should perform a 15-minute throwaway rehearsal on a disposable test database to verify every screen and formula by hand.
> This rehearsal scenario has been verified and executed in real SQL Server LocalDB in test suite [`apps/api/tests/audit-owner-rehearsal.test.ts`](apps/api/tests/audit-owner-rehearsal.test.ts).

### 5.1 Rehearsal Opening Numbers & Entry Mode Walkthrough `[NOT EXECUTED ON PROD]`

1. **Create disposable rehearsal database**: In MonsterASP.NET Control Panel, create a temporary database `MoneyTracker_Rehearsal` (or run locally using LocalDB).
2. **Deploy schema**: Execute [`docs/DATABASE_SCHEMA.sql`](docs/DATABASE_SCHEMA.sql).
3. **Point API to rehearsal DB**: Temporarily set `DATABASE_URL` to point to `MoneyTracker_Rehearsal`.
4. **Enter Rehearsal Figures via Entry Mode**:
   - **Section 1: Balances & Currencies**:
     - USD Physical Cash: `$1,000.0000` USD
     - Baseline Rate: `50.0000` EGP per USD
     - EGP Opening Cash Lot: `50,000.0000` EGP @ `50.0000` (valued at today's rate: `$1,000.0000` USD)
   - **Section 2: Opening Stock**:
     - 10 pre-owned game cards/codes @ `$20.0000` unit cost (valued at `$200.0000` USD stock)
   - **Section 3: Existing Debts**:
     - 1 receivable (lent): `$200.0000` USD lent to Customer Bob (net debts: `+$200.0000` USD)
   - **Section 4: Recurring Bills**:
     - 0 opening bills
   - **Section 5: Active Investments**:
     - 1 Egyptian equity investment: `15,000.0000` EGP (valued at today's rate: `$300.0000` USD)
   - **Section 6: Bot Integration**:
     - Bot integration watermark: `1`
     - Bot opening unspent deposit: `$50.0000` USD (Analytics block only; excluded from Total Capital)

### 5.2 Pre-Flight Preview Verification Invariants

On the Entry Mode Preview screen, verify the exact hand-calculated figures:

- **Total Capital**:
  $$\text{Total Capital} = \text{Stock } (\$200) + \text{USD Cash } (\$1,000) + \text{EGP Cash } (\$1,000) + \text{Investments } (\$300) + \text{Net Debts } (\$200) = \mathbf{\$2,700.0000\text{ USD}}$$
- **Opening Profit**: Identically $\mathbf{\$0.0000}$
- **Bot Analytics**: Shows unspent deposit of `50.0000` USD in analytics block, but **$0.0000** in Total Capital.
- Type `"GO LIVE"` and execute cutover.

---

### 5.3 5 Post-Go-Live Operational Checks (Hand-Computed & SQL Verified) `[EXECUTED ON LOCALDB]`

Khaled executes 5 standard operations on the rehearsal database to verify that every balance updates cleanly without money leaks or phantom profits:

#### CHECK 1: Sell 1 Stock Code for $25.0000 USD Cash (Paid in Full)

- **Action**: Create order for 1 card from Stock @ $25.0000 USD sale price.
- **Hand-Computed Impact**:
  - Stock decreases by $20.0000 (10 -> 9 codes = $180.0000 USD).
  - USD Cash increases by $25.0000 ($1,000 -> $1,025.0000 USD).
  - Realized Profit = +$5.0000 USD ($25 revenue - $20 cost).
  - **Total Capital**: $\$180 + \$1,025 + \$1,000 + \$300 + \$200 = \mathbf{\$2,705.0000\text{ USD}}$ (+ $5.0000 profit).
- **Status**: `[EXECUTED ON LOCALDB]` - Verified in `audit-owner-rehearsal.test.ts`.

#### CHECK 2: Customer Repays $100.0000 USD of Pre-Existing Debt

- **Action**: Add $100.0000 USD payment to Customer Bob's lent debt.
- **Hand-Computed Impact**:
  - USD Cash increases by $100.0000 ($1,025 -> $1,125.0000 USD).
  - Net Debts decreases by $100.0000 ($200 -> $100.0000 USD).
  - **Capital-Neutral Transfer**: Asset swap between receivables and cash. $0 profit leak.
  - **Total Capital**: $\$180 + \$1,125 + \$1,000 + \$300 + \$100 = \mathbf{\$2,705.0000\text{ USD}}$ (Identically unchanged).
- **Status**: `[EXECUTED ON LOCALDB]` - Verified in `audit-owner-rehearsal.test.ts`.

#### CHECK 3: Sell / Exit the 15,000 EGP Investment for 16,000 EGP Cash

- **Action**: Execute full exit (`isFull: true`) of direct stocks position for 16,000.0000 EGP cash.
- **Hand-Computed Impact**:
  - EGP Cash increases by 16,000.0000 EGP (50,000 -> 66,000.0000 EGP = $1,320.0000 USD @ 50).
  - Investment balance decreases by 15,000.0000 EGP (15,000 -> 0 EGP = $0 USD).
  - Realized Capital Gain = 1,000.0000 EGP = +$20.0000 USD.
  - **Total Capital**: $\$180 + \$1,125 + \$1,320 + \$0 + \$100 = \mathbf{\$2,725.0000\text{ USD}}$ (+ $20.0000 capital gain).
- **Status**: `[EXECUTED ON LOCALDB]` - Verified in `audit-owner-rehearsal.test.ts`.

#### CHECK 4: Bot Sale of 1 Package for $50.0000 USD

- **Action**: Telegram bot processes purchase of Package 201 using user's $50.0000 unspent deposit.
- **Hand-Computed Impact**:
  - Bot unspent deposits decreases from $50.0000 -> $0.0000.
  - Bot purchases increases from $0.0000 -> $50.0000.
  - **Total Capital**: Remains identically $\mathbf{\$2,725.0000\text{ USD}}$ (Bot deposits excluded from capital).
- **Status**: `[EXECUTED ON LOCALDB]` - Verified in `audit-owner-rehearsal.test.ts`.

#### CHECK 5: Currency Conversion: 10,000 EGP to USD at 50 EGP/USD

- **Action**: Convert 10,000.0000 EGP to USD at current market rate 50.0000 EGP/USD.
- **Hand-Computed Impact**:
  - EGP Cash decreases by 10,000.0000 EGP (66,000 -> 56,000.0000 EGP = $1,120.0000 USD @ 50).
  - USD Cash increases by $200.0000 USD ($1,125 -> $1,325.0000 USD).
  - **Zero Profit Leak**: FIFO lot cleanly consumed at 50.0 rate.
  - **Total Capital**: $\$180 + \$1,325 + \$1,120 + \$0 + \$100 = \mathbf{\$2,725.0000\text{ USD}}$ (Identically unchanged).
- **Status**: `[EXECUTED ON LOCALDB]` - Verified in `audit-owner-rehearsal.test.ts`.

5. **Wipe or discard rehearsal database**: Rehearsal complete. Switch `DATABASE_URL` back to the real production database.

---

## Phase 6: Manual Bot Stop Protocol `[TO CONFIRM BY KHALED]`

1. **Khaled stops the bot service manually** on his bot host server before entering opening bot deposit balances in Entry Mode.
2. **Why**: Stopping the bot ensures no customer purchases codes or deposits cash while opening balances are recorded and reconciled.
3. Verify bot database state via SSMS:
   ```sql
   -- Check bot integration watermark
   SELECT ISNULL(MAX(id), 0) AS watermark, COUNT(*) AS total_events FROM dbo.integration_events;

   -- Check customer balances in bot DB
   SELECT SUM(ISNULL(balance_usd, 0)) AS total_usd, SUM(ISNULL(balance_egp, 0)) AS total_egp FROM dbo.users;
   ```
4. Keep the bot stopped until Go Live cutover succeeds.

---

## Phase 7: Entering Real Opening Data in Entry Mode `[NOT EXECUTED]`

Navigate to `https://moneytracker.vercel.app/entry-mode`. Confirm each of the 6 sections:

1. **Balances & Currencies**:
   - USD physical cash (e.g. `1000.0000`).
   - Baseline EGP per USD rate (e.g. `50.0000`).
   - Opening EGP Lots (e.g. Lot 1: `50000.0000` @ rate `50.0000`).
   - Huawei Points: units & cost per unit.
   - CNY Balance: units & cost per unit.
   - Click **Confirm Balances**.
2. **Opening Stock**:
   - Upload pre-owned game cards/codes with unit cost in USD.
   - Injected with **NO expense transaction** and zero initial profit.
   - Click **Confirm Stock**.
3. **Existing Debts**:
   - Enter pre-existing Lent (receivables) or Borrowed (payables) balances.
   - Repayments post-cutover are capital-neutral balance sheet transfers.
   - Click **Confirm Debts**.
4. **Recurring Bills**:
   - Enter active bills (rent, salaries, subscriptions). Next due date is scheduled strictly after Go Live.
   - Click **Confirm Bills**.
5. **Active Investments**:
   - Enter EGP investments (e.g. stocks, gold, certificates).
   - Opening investments are entered net of cash held; Go Live does NOT deduct cash for them.
   - Click **Confirm Investments**.
6. **Bot Integration**:
   - Enter unspent USD and EGP balances matching the bot's authoritative user table (e.g. USD: `$38.0000`, EGP: `49900.0000`).
   - Click **Confirm Bot**.

---

## Phase 8: Remote Database Backup & Restore on MonsterASP.NET `[NOT EXECUTED]`

> [!WARNING]
> Because MonsterASP.NET is shared hosting, raw SQL `BACKUP DATABASE TO DISK = 'C:\...'` is not permitted by user permissions.
> You must take an external backup before clicking Go Live using the MonsterASP.NET Control Panel.
>
> **Official MonsterASP.NET Documentation References**:
>
> - [MSSQL backup](https://help.monsterasp.net/databases/mssql/backup)
> - [MSSQL restore](https://help.monsterasp.net/databases/mssql/restore)
> - [Database web interfaces](https://help.monsterasp.net/databases/tools/web-interfaces)

### Method A: MonsterASP.NET Control Panel Backup (Recommended)

1. Log in to the **MonsterASP.NET Control Panel** -> **Databases** and open the database.
2. Open the **Backups** management icon/page.
3. Click **Create Backup** and wait for the backup job to finish.
4. Download the generated `.bak` file and store it securely.

### Method B: Control Panel Restore Procedure (Emergency Rollback)

1. For a backup larger than 100 MB, upload the `.bak` file through **WebFTP** first, then use the database **Backups** page to upload/import it. `[TO CONFIRM]`
2. On the database **Backups** page, choose **Upload Backup (.bak)** for a local file, or select an earlier backup already listed.
3. Click **Restore** for the selected backup and confirm the replacement.
4. Before relying on the backup, restore it into a **new throwaway database** and run the schema, smoke queries, and application checks there.
5. Only after the throwaway restore succeeds, restore the backup into the intended database.
6. **Important Constraints**:
   - MonsterASP.NET Control Panel **ONLY supports `.bak` format** for restore. `.bacpac` files are **NOT supported** for control panel restore.
   - **SQL Server Version Compatibility**: A `.bak` file created on a newer SQL Server version (e.g. SQL Server 2022) cannot be restored onto an older SQL Server version (e.g. SQL Server 2019).

### Method C: SSMS Export Data-Tier Application (.bacpac) `[FOR LOCAL ARCHIVE ONLY]`

1. Open SSMS and connect to your MonsterASP.NET SQL server.
2. Right-click the `db_aXXXX_money` database -> **Tasks** -> **Export Data-tier Application...**.
3. Save the `.bacpac` file locally (e.g. `C:\Backups\MoneyTracker_PreGoLive.bacpac`).
4. Note: Use this for offsite archiving or local inspection. Do NOT rely on `.bacpac` for quick restore via the MonsterASP control panel.

---

## Phase 9: Pre-Flight Preview & Go Live Cutover `[NOT EXECUTED]`

1. On the **Preview & Go Live** tab, verify:
   - **Total Capital Formula**:
     $$\text{Total Capital} = \text{Stock} + \text{Physical Wallets} + \text{Investments} + \text{Net Debts}$$
   - **EGP Valuation**: Valued at TODAY'S rate ($\text{EGP Balance} / \text{egpPerUsd}$).
   - **EGP Guard (Wide Check)**: If ANY EGP exposure exists (physical EGP balance, EGP lots, EGP debts, EGP investments, or bot EGP deposits), an authoritative `egp_per_usd > 0` is strictly required. Otherwise preview and Go Live are blocked with `EGP_RATE_REQUIRED`.
   - **Bot Terms**: Bot unspent deposits and bot purchases are **$0** in Total Capital (shown as separate Analytics blocks).
   - **Opening Profit**: Identically **$0.0000**.
   - All 6 section confirmation badges are green.
   - Validation errors: **0**.
2. Type **"GO LIVE"** in the confirmation input box.
3. Click **Execute Go Live Cutover**.
4. The cutover executes in a single atomic SQL transaction:
   - Validates preview HMAC token.
   - Verifies bot watermark matches integration outbox.
   - Reconciles bot balances against live bot database.
   - Enforces encrypted PIN uniqueness.
   - Seeds baseline rate into `dbo.exchange_rate_history` with `source = N'go_live'`.
   - Initializes wallets and FIFO lot tracking.
   - Sets `bookkeeping_state.initialized_at = SYSUTCDATETIME()`.
   - Stores immutable audit snapshot in `dbo.entry_mode_audit_snapshots`.
   - Purges draft tables and redirects to dashboard.
5. **Khaled manually restarts the bot service** on his host. The bot resumes processing new sales where `id > watermark`.

---

## Phase 10: Worked Example & Accounting Reconciliation

### 10.1 Opening Numbers

- **Physical USD Wallet**: $1,000.0000 USD
- **Physical EGP Wallet**: 50,000.0000 EGP (1 lot @ 50.0) -> valued at today's rate 50.0 = $1,000.0000 USD
- **Huawei Points**: 500 units @ $0.80 = $400.0000 USD
- **Chinese Yuan**: 1,000 CNY @ $0.14 = $140.0000 USD
- **Opening Stock**: 10 codes @ $10.00 = $100.0000 USD
- **Active Investment**: 10,000.0000 EGP / 50.0 = $200.0000 USD
- **Net Debts**: $200 Lent - $150 Borrowed = +$50.0000 USD
- **Bot Customer Balance in Bot DB**: $38.0000 USD + 49,900.0000 EGP (Analytics only, $0 in Total Capital)

$$\text{Total Capital} = 1000 + 1000 + 400 + 140 + 100 + 200 + 50 = \mathbf{\$2,890.0000\text{ USD}}$$
$$\text{Opening Profit} = \mathbf{\$0.0000}$$

### 10.2 Rate Fluctuation Rule

If the owner later updates the EGP market rate from 50.0 to 55.0:

- EGP physical cash becomes: $50,000 / 55.0 = \$909.0909$ USD.
- Total Capital automatically revalues to \$2,799.0909 USD.
- **Zero Profit Leak**: Changing the rate writes 0 transactions to `dbo.transactions`, generating $0 in the daily ledger. Historical lots keep their acquisition rate (50.0) for conversion FIFO.

---

## Phase 11: Disaster Recovery & Rollback Plan

### Rollback Scenario A: Error during Go Live execution

- The operation runs inside a single SQL transaction.
- If anything fails, the entire transaction rolls back.
- `bookkeeping_state.initialized_at` remains `NULL`.
- All draft records in `dbo.entry_mode_*` remain intact.
- Fix the issue and click Go Live again.

### Rollback Scenario B: Emergency Reversion Post-Go-Live

Once Go Live completes, the database is in live production mode. **Never run `UPDATE dbo.bookkeeping_state SET initialized_at = NULL` on a live database.**

If an unrecoverable mistake occurred during opening data entry:

1. Khaled stops the bot service immediately.
2. In the MonsterASP.NET Control Panel -> **Databases** -> **MS SQL** -> **Backups**, upload and restore the pre-go-live `.bak` file taken in Phase 8 (or restore `.bacpac` via SSMS).
3. The restored database returns cleanly to Entry Mode with drafts preserved.
4. Correct the opening draft data and re-run Go Live.

---

## Phase 12: Production Invariants & Operations `[PROVEN IN AUDIT]`

### 12.1 Exchange Rate History (Option C) & Bot Sync

- The website database maintains an append-only audit trail in `dbo.exchange_rate_history`:
  - `(id, egp_per_usd decimal(28,12), effective_from datetime2 UTC, source)`.
  - Written atomically whenever the selling exchange rate is changed via `setSellingRate` or initialized via Entry Mode / Go Live seed.
- When `botSync.sync()` processes `GearUpPurchased` events:
  - Finds the latest rate row with `effective_from <= completed_at` (strict check: rate changed 1s after completed_at is rejected; rate changed at exact millisecond or before is accepted).
  - Stores this rate permanently in `dbo.bot_events.exchange_rate` and uses it for the transaction card.
  - Subsequent rate or package price changes never alter historical sale figures.
  - **Stuck Event Queue (`dbo.bot_pending_events`)**: If a sale occurs before any rate exists, it is isolated into `dbo.bot_pending_events` with `error_message`. It does **NOT** crash the sync run or block subsequent sales/deposits. On the next sync run, pending events are automatically retried. An error banner remains visible on the Bot page until resolved.

### 12.2 Multi-Asset Wallet Ledger & 1:1 Double-Post Invariant

- **Non-USD Wallets (EGP, CNY, Huawei)**:
  $$\text{dbo.wallets.balance} = \sum \text{units from dbo.wallet\_entries WHERE asset = @asset}$$
- **USD Wallet**:
  $$\text{dbo.wallets.balance} = \text{opening\_usd\_balance} + \sum (\text{income} - \text{expense})\text{ from non-Opening transactions}$$
- Every call to `postCashEntry` and `reverseCashEntry` has been audited across all 19 call sites:
  - If a caller updates wallet units directly (e.g. `receiveEgp`, `returnInvestment`, `convert`, Go Live initialization), `{ skipWalletUpdate: true }` is enforced so that physical cash is credited/debited **strictly once**.

### 12.3 Investment Lifecycle Rules

- Opening investments entered in Entry Mode are entered net of opening cash; Go Live does **NOT** deduct cash for them.
- Investments are EGP-only; investment redemptions (`returnInvestment`) credit the EGP wallet (never USD).
- Cash entries for redemption realization gains/losses pass `{ skipWalletUpdate: true }`, ensuring zero double-crediting.
