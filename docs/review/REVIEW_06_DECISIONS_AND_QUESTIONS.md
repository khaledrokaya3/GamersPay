# REVIEW_06_DECISIONS_AND_QUESTIONS: Architectural Decisions, Rationale & Owner Questions (Review Round 3 Regenerated)

This document records the architectural decisions made during the design and implementation of the Entry Mode → Go Live subsystem, along with owner decisions and open questions.

---

## 1. Architectural Decisions & Technical Rationale

### Decision 1: Single Source of Truth for System State (`bookkeeping_state.initialized_at`)

- **Decision**: Implemented `dbo.bookkeeping_state.initialized_at` as the **sole authoritative source of truth**. When `initialized_at IS NULL`, the system is in Entry Mode; when non-NULL, the system is Live. `dbo.entry_mode_status` contains only section confirmation flags and backup acknowledgment.
- **Rationale**: Completely eliminates drift risk between multiple flags in disparate tables.

### Decision 2: Removal of Silent Defaults on Amounts, Rates, and Debt `paidAmount`

- **Decision**: Removed all silent defaults from `dbo.entry_mode_balances`, `dbo.entry_mode_egp_lots`, and debt draft schemas. Every section requires explicit numeric input, followed by an explicit confirmation action (`confirmSection`).
- **Rationale**: Guarantees that opening data reflects deliberate owner entry rather than accidental system defaults.

### Decision 3: Lot-Specific Rate Preservation and Per-Lot Allocated USD Sum on Conversion

- **Decision**: Opening EGP supports multiple lots, each recording its distinct acquisition rate (`rate_snapshot`) and `income_eligible = 0`. In `wallet.service.ts` (~L690-705), conversions sum allocated USD per lot (`eligibleUsd = sum alloc.usdAmount for incomeEligible lots`) rather than proportional multiplication.
- **Rationale**: Opening EGP conversions produce strictly `$0.0000` profit, while genuine customer receipts converted post-go-live recognize 100% of their conversion profit. Per-lot summation eliminates rounding skew across fractional lots. Verified across 20,000 randomized permutations.

### Decision 4: Non-Atomic Bot Watermark Re-Verification Inside Go Live Transaction

- **Decision**: Inside the Go Live SQL transaction, the system connects to the bot database, inspects the outbox watermark (`MAX(id)` from `dbo.integration_events`), and aggregates net balance. On mismatch, the transaction rolls back and returns both entered and actual numbers and watermark (`BOT_BALANCE_MISMATCH`, HTTP 409).
- **Rationale**: Prevents phantom deposits and ensures the opening bot window begins strictly after all pre-go-live bot activity.

### Decision 5: Opening Debts Capital Neutrality (`is_opening` on `dbo.debts`)

- **Decision**: Opening debts are created directly in `dbo.debts` with `is_opening = 1`. No cash transactions (`Lent = expense`, `Borrowed = income`) are posted at Go Live. On repayment, `debt.is_opening` determines `profitEligible = false`. For non-opening manual debts, original profit eligibility is restored (`profitEligible = (currency === 'USD')`). Order debts delegate to `recordOrderReceipt`.
- **Rationale**: Prevents distortion of starting cash and guarantees that starting capital exactly equals assets plus net receivables ($5,800 conserved).

### Decision 6: Bot Opening Deposits Depletion via `GearUpPurchased`

- **Decision**: Opening bot deposits are stored in `bot_integration_state` (`opening_usd_deposit`, `opening_egp_deposit`, `opening_egp_rate`). `reports.service.ts` incorporates them into `botUnspentTotalUsd`, and `bot-sync.service.ts` factors them into status, depleting them automatically as bot spends occur.
- **Rationale**: Reflects realistic bot operating lifecycle without artificial profit inflation.

### Decision 7: Investment Scheduling on Go Live (`nextInvestmentDue`)

- **Decision**: Opening investments call `nextInvestmentDue(schedule, now)` on Go Live so the first accrual is scheduled strictly in the future.
- **Rationale**: Prevents immediate retroactive overdue accruals upon cutover.

### Decision 8: Route Gate Hook Registration Order & Fail-Closed Cache

- **Decision**: The Entry Mode gate hook is registered **before** the session authentication hook in `create-app.ts`. Operational routes return HTTP 409 `ENTRY_MODE_ACTIVE` without executing auth checks or leaking 401. If state lookup fails, the gate fails closed by returning HTTP 503.
- **Rationale**: Clean network boundary and fail-safe security.

### Decision 9: Trigger-Enforced Audit Snapshot Immutability

- **Decision**: Created SQL trigger `TR_entry_mode_audit_snapshots_immutable` which rolls back any `UPDATE` or `DELETE` statement on `dbo.entry_mode_audit_snapshots`.
- **Rationale**: Provides tamper-proof audit retention at the SQL Server engine level.

### Decision 10: Blind Duplicate PIN Hash Detection & Privacy Safeguards

- **Decision**: PINs are encrypted via `AES-256-GCM` and hashed via `HMAC-SHA256` in `code_hash`. Duplicate checks query indexed `code_hash` columns. The audit snapshot JSON omits plaintext codes and ciphertexts.
- **Rationale**: Defense in depth against database dump leaks and log exposure.

### Decision 11: External Database Backup Only (Owner Mandate: No Mandatory In-App Backup)

- **Decision**: The mandatory in-app encrypted backup download requirement was completely removed from the `canGoLive` gating check, schemas, and UI. The Go Live confirmation modal displays a single prominent warning banner: _"This app does not take a backup. After Go Live the only rollback is a database backup you took yourself."_ The runbook provides exact T-SQL `BACKUP DATABASE` and `RESTORE DATABASE` commands to execute externally prior to cutover.
- **Instruction & Rationale**: Explicitly mandated by the owner in Review Round 2 and confirmed in Review Round 3. Any rollback following Go Live is achieved strictly via restoring the external SQL Server backup.

### Decision 12: Independent Section Updates & Bot Balance Clamp Removed (Raw Signed Balance Reconciliation)

- **Decision**: In Review Round 3, clamping of bot outbox balances to non-negative zero was removed per owner instruction. If bot deposits minus purchases is negative, or differs from entered deposits, Go Live aborts with `BOT_BALANCE_MISMATCH` showing BOTH entered and actual numbers (with negative values displayed as-is). Furthermore, the reconciliation engine queries the authoritative `dbo.users` table (`SUM(balance_usd)`, `SUM(balance_egp)`) when present, matching the Telegram bot management interface exactly ($38.00 USD, 49,900.00 EGP), preventing false discrepancies from pre-existing customer balances.
- **Rationale**: Strict financial auditability. Negative balances are never masked or silently coerced, and authoritative user balances in the bot database are accurately matched.

---

## 2. Owner Decisions & Open Questions

### Item 1: `wallet-unit.test.ts:210` (RESOLVED BY OWNER)

- **Review Round 2 Owner Decision**:
  > "wallet-unit.test.ts:210: APPROVED to update to profitEligible=false, because the lot is an opening lot (incomeEligible:false). Update only that assertion and say so."
- **Status**: Updated assertion to `assert.equal(tx?.profitEligible, false)` in commit `e1d0926`. Test passes.

### Item 2: `investments.test.tsx:190` Header Redesign (PENDING OWNER DECISION)

- **Status**: Left UNTOUCHED per project hard rules; reported as FAIL in `test:unit`.
- **Context**: In Review Round 3, the owner prompt included:
  `OWNER DECISION: investments.test.tsx:190 header removal was [INTENTIONAL -> update the test to the new header / NOT INTENTIONAL -> restore the "Available to invest" line]. (OWNER: delete one)`
  The owner prompt retained the unselected placeholder.
- **Action**: Per strict instructions, the test remains untouched until the owner decides between updating the test or restoring the line. Reported as FAIL in `test:unit` and documented accordingly.

### Item 3: Post-Go-Live Database Resets

- **Decision**: In `RUNBOOK_STARTUP.md` and `REVIEW_05_STARTUP_RUNBOOK.md`, the instruction to run `UPDATE dbo.bookkeeping_state SET initialized_at = NULL` has been removed. Once live, the database is always live; if a rollback is needed, the operator must restore a pre-go-live database backup.
