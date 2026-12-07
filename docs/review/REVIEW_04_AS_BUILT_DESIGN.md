# REVIEW_04_AS_BUILT_DESIGN: Technical Architecture & Security Model (Review Round 3 Regenerated)

This document specifies the as-built architecture, state machine, single source of truth, isolation mechanisms, and security safeguards of the Entry Mode → Go Live subsystem.

---

## 1. Single Source of Truth & System State Machine

The application state (ENTRY vs LIVE) is governed by **exactly one source of truth**:

- **`dbo.bookkeeping_state.initialized_at`**:
  - When `initialized_at IS NULL`: The system is in **ENTRY MODE**.
  - When `initialized_at IS NOT NULL`: The system is **LIVE**.

```mermaid
stateDiagram-v2
    [*] --> FreshDatabase
    FreshDatabase --> EntryModeActive: Initial Migration Applied (bookkeeping_state.initialized_at IS NULL)

    state EntryModeActive {
        [*] --> Drafting
        Drafting --> DraftValidation: View Preview
        DraftValidation --> ReadyForGoLive: All Sections Confirmed & 0 Errors
        ReadyForGoLive --> Drafting: Any Draft Edit (Invalidates Preview Token)
    }

    EntryModeActive --> LiveOperations: Atomic Go Live Transaction (Sets initialized_at = cutover_at = NOW)

    state LiveOperations {
        [*] --> StandardCommerce
        StandardCommerce --> EquityCorrection: Owner Capital Adjustment
        EquityCorrection --> StandardCommerce: Audit Logged & Non-Profit Credited
    }
```

### State Definitions

1. **ENTRY State**:
   - `dbo.bookkeeping_state.initialized_at IS NULL`.
   - `dbo.entry_mode_status` tracks section confirmations:
     - `balances_confirmed`, `stock_confirmed`, `debts_confirmed`, `bills_confirmed`, `investments_confirmed`, `bot_confirmed`.
   - **Behavior**: Fastify route gate hook intercepts incoming requests. Operational endpoints return HTTP 409 `ENTRY_MODE_ACTIVE`. The frontend `SessionGate` allows access to `/catalog*`, `/contacts*`, `/settings*`, and `/entry-mode`, while suppressing operational sales/orders routes.
2. **LIVE State**:
   - `dbo.bookkeeping_state.initialized_at IS NOT NULL`.
   - **Behavior**: Full commerce, sales, orders, and expenses operate normally. Calling `/api/entry-mode/*` mutating endpoints returns HTTP 409 `BOOKKEEPING_ALREADY_INITIALIZED`.

---

## 2. Fastify Route Gate Hook (Backend Isolation)

Backend isolation is enforced at the network transport layer via a global Fastify `preHandler` hook in `apps/api/src/create-app.ts`.

### Hook Execution Order

The Entry Mode gate hook is registered **before** the session authentication hook. This guarantees that requests to operational endpoints receive an immediate HTTP 409 `ENTRY_MODE_ACTIVE` without executing redundant session verification or leaking HTTP 401s.

- **Path Whitelist**:
  - `/api/entry-mode/*` (Entry Mode drafting, preview, go-live)
  - `/api/catalog*` (Games, categories, products setup)
  - `/api/contacts*` (Customer and vendor setup)
  - `/api/settings*` (Currency and application preferences)
  - `/api/auth/*` (Login, logout, session verification, CSRF token)
  - `/api/health*` & `/api/system*` (System liveness and readiness probes)
- **Blocked Operations**:
  - `/api/orders/*`, `/api/inventory/*`, `/api/finance/*`, `/api/wallets/*`, `/api/investments/*`, `/api/bot/*`, `/api/reports/*` (operational commerce endpoints)
- **Response**: Any request to a blocked endpoint immediately halts with:
  ```json
  {
    "statusCode": 409,
    "error": "Conflict",
    "code": "ENTRY_MODE_ACTIVE",
    "message": "Application is in Entry Mode. Complete Go Live setup to unlock operational endpoints."
  }
  ```
- **Performance & Fail-Closed**: State is cached in memory via `EntryModeService.isEntryModeActiveCached()` with a 5-second TTL. On Go Live, `entryMode.invalidateCache()` purges the cache immediately. If the database lookup encounters an error, the gate fails closed by returning HTTP 503 `STATE_LOOKUP_FAILED`.

---

## 3. Opening Debts Architecture (`is_opening` on `dbo.debts`)

To ensure capital neutrality and prevent cash distortion at cutover:

1. **Schema Extension**:
   `dbo.debts` has an explicit discriminator column:
   ```sql
   ALTER TABLE dbo.debts ADD is_opening bit NOT NULL CONSTRAINT DF_debts_is_opening DEFAULT 0;
   ```
2. **Go Live Behavior**:
   Opening debts are written directly into `dbo.debts` with `is_opening = 1`. **No cash transactions are posted** (`Lent = expense`, `Borrowed = income` removed). This ensures physical cash is not altered and total business capital matches the exact sum of assets and receivables.
3. **Repayment Rule**:
   In `finance.service.ts` (`addDebtPayment`), when a payment is made on a debt:
   - If `debt.is_opening === true`: transaction is recorded with `profitEligible = false` (pure balance-sheet asset swap).
   - If `debt.is_opening === false`: for manual debts, `profitEligible = (currency === 'USD')`. For order-linked debts, payment delegates to `recordOrderReceipt`.

---

## 4. Bot Opening Deposits Architecture

1. **Schema Extension**:
   `dbo.bot_integration_state` stores:
   - `opening_usd_deposit decimal(18, 4) NOT NULL DEFAULT 0`
   - `opening_egp_deposit decimal(18, 4) NOT NULL DEFAULT 0`
   - `opening_egp_rate decimal(28, 12) NULL`
2. **Capital Valuation (`reports.service.ts`)**:
   `reports.capitalSummary` incorporates unspent opening bot deposits into `botUnspentTotalUsd`.
3. **Bot Sync Status (`bot-sync.service.ts`)**:
   `botSync.status` factors `opening_usd_deposit` into unspent balance, which depletes automatically as `GearUpPurchased` events occur.
4. **Profit Suppression**:
   Opening bot EGP deposits carry `opening_egp_rate` and `income_eligible = 0`, guaranteeing strictly zero profit upon spending or conversion.

---

## 5. Investment Scheduling Architecture

To ensure opening investments do not immediately generate retroactive overdue accruals upon Go Live:

- Inside the Go Live transaction, `entryMode.service.ts` calls `nextInvestmentDue(schedule, now)` to initialize `next_due_at`.
- The first accrual occurs strictly after Go Live on its natural scheduled recurrence.
- Calling `investments.processDue()` immediately after Go Live processes 0 records.

---

## 6. Frontend SessionGate Routing (Client Isolation)

In `apps/web/src/app/gate.tsx`:

- The `SessionGate` checks the current system state via `GET /entry-mode/status`.
- If `status.entryModeActive === true`:
  - Operational routes (`/orders`, `/cards`, `/topups`, `/inventory`, `/finance`, `/wallets`, `/investments`, `/bot`, `/reports`) are blocked.
  - Setup routes (`/catalog`, `/contacts`, `/settings`, `/entry-mode`) remain directly accessible so the owner can configure the catalog and contacts before going live.
  - The main navigation sidebar suppresses operational commerce links and renders a prominent **"Setup Mode (Draft)"** badge.
- Once Go Live succeeds, the state switches to `entryModeActive = false`, triggering TanStack Query cache invalidation and redirecting to the main dashboard `/`.

---

## 7. Two-Tab Concurrency & Stale Preview Protection

To prevent race conditions where an operator edits draft numbers in one browser tab while pressing "Go Live" in another:

1. **Preview Token Computation**:
   When `GET /entry-mode/preview` is called, the server computes a cryptographic digest of the entire draft state:
   $$\text{DraftHash} = \text{SHA-256}(\text{CanonicalJSON}(\text{Balances}, \text{Lots}, \text{Stock}, \text{Debts}, \text{Bills}, \text{Investments}, \text{Status}))$$
   $$\text{PreviewToken} = \text{Timestamp} + '.' + \text{HMAC-SHA256}(\text{DraftHash} + '|' + \text{Timestamp}, \text{PIN\_HMAC\_KEY})$$
2. **HMAC Secret Key**: Derived directly from `PIN_HMAC_KEY` (configured in `apps/api/src/config/env.ts`), guaranteeing that tokens cannot be forged by clients.
3. **Token Lifetime**: Valid for exactly 10 minutes (`TOKEN_EXPIRY_MS = 600,000`).
4. **Go Live Validation**: On `POST /entry-mode/go-live`, the server recomputes the draft hash. If any section was modified in another tab, the preview token is invalid and returns HTTP 409 Conflict.

---

## 8. Trigger-Enforced Snapshot Immutability

The final preview snapshot stored in `dbo.entry_mode_audit_snapshots` is protected at the SQL Server engine level:

```sql
CREATE TRIGGER dbo.TR_entry_mode_audit_snapshots_immutable
ON dbo.entry_mode_audit_snapshots
FOR UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    RAISERROR('entry_mode_audit_snapshots rows are permanently immutable and cannot be updated or deleted.', 16, 1);
    ROLLBACK TRANSACTION;
END;
```

Any direct `UPDATE` or `DELETE` statement executed by an admin or application script is rejected by SQL Server.
