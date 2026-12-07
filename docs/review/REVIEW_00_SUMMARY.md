# REVIEW_00_SUMMARY: Entry Mode & Go Live Architecture (Review Round 3 Regenerated)

## Executive Overview

The **Entry Mode → Go Live** system introduces an auditable, isolated first-run setup mode for MoneyTracker. On a fresh database, or whenever the business has not yet gone live (`bookkeeping_state.initialized_at IS NULL`), the entire application enters **Entry Mode**. In this mode:

1. Operational sales, orders, and expenses are locked and cannot be triggered. The API route-gate blocks operational endpoints (`/api/orders`, `/api/inventory`, `/api/finance`, `/api/wallets`, `/api/investments`, `/api/bot`, `/api/reports`) with HTTP 409 `ENTRY_MODE_ACTIVE`. Catalog setup (`/api/catalog*`), contact management (`/api/contacts*`), system settings (`/api/settings*`), auth, and backup download remain accessible.
2. The owner can draft, edit, and verify opening financial data across six distinct modules (Balances, Stock, Debts, Bills, Investments, and Bot Integration).
3. All drafted data is held in isolated draft tables (`dbo.entry_mode_*`) and never leaks into the general ledger, live wallet entries, inventory pins, or financial reports.
4. An atomic **Go Live** transaction transitions the application to live operations: verifies bot watermarks, purges draft data, records an immutable audit snapshot (protected by database trigger against modification or deletion), checks for PIN collisions against live inventory, and sets the single source of truth `bookkeeping_state.initialized_at`.
5. Post-cutover balance adjustments are performed through a dedicated **EquityCorrection** flow that separates capital adjustments from trading profit.
6. In **Review Round 2**, all money blockers were resolved: opening bot deposits are incorporated into capital summary and depleted by bot spends (`GearUpPurchased`) with a profit-free rate basis; opening debts are marked with `is_opening = 1` on `dbo.debts` without generating distortive cash transactions (conserving exact $5,800 capital); the original repayment profit rule was restored for non-opening debts; opening investment accruals are scheduled strictly post-go-live; and the Fastify route-gate hook was moved before session auth to fail closed cleanly.

---

## Per-Task Verdict Table

| Task                  | Title                                                                                                                                                      | Scope                                                                                                                                                                              | Test Verification                                                                                              | Verdict  |
| :-------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------- | :------- |
| **Task 1**            | Schema & Contracts                                                                                                                                         | 8 `entry_mode_*` tables, zero-default constraints, mirror contracts                                                                                                                | `contract-parity.test.ts`, `audit-schema-margin-localdb.test.ts`                                               | **PASS** |
| **Task 2**            | Independent Financial Oracle                                                                                                                               | Zero-dependency calculation oracle with exact remainder conservation                                                                                                               | `entry-mode-oracle.test.ts` (5 tests), `entry-mode-stress-oracle.test.ts` (20,000 trials)                      | **PASS** |
| **Task 3A**           | Wallet EGP Conversion Profit Fix                                                                                                                           | Splitting USD conversion by lot income eligibility; zero profit on opening EGP                                                                                                     | `wallet-conversion-profit.test.ts`, `entry-mode-stress-oracle.test.ts`                                         | **PASS** |
| **Task 3B**           | Entry Mode Service & API                                                                                                                                   | Draft CRUD, HMAC preview token, route gate hook, backup export/import                                                                                                              | `entry-mode-backend.test.ts` (subtests 1–7, 12, 13)                                                            | **PASS** |
| **Task 4**            | Financial Invariant Suites                                                                                                                                 | Invariants: zero opening profit, debt repayment balance-sheet swaps, bill anchors, stock margins                                                                                   | `entry-mode-backend.test.ts` (subtests 8–11)                                                                   | **PASS** |
| **Task 5**            | Web UI & Component Suites                                                                                                                                  | Multi-tab Entry Mode UI, bilingual English/Arabic, gate route checks                                                                                                               | `entry-mode.test.tsx` (5 tests), `apps/web run build` (0 TS errors)                                            | **PASS** |
| **Task 6**            | Disposable LocalDB Lifecycle                                                                                                                               | Full end-to-end lifecycle run on isolated SQL instances                                                                                                                            | `entry-mode-backend.test.ts` (19 subtests)                                                                     | **PASS** |
| **Task 7**            | Post-Go-Live EquityCorrection                                                                                                                              | Audit-tracked post-cutover capital corrections without profit impact                                                                                                               | `equity-correction-localdb.test.ts` (6 tests), `wallets.ts`                                                    | **PASS** |
| **Round 1 Fixes**     | Gate hook, debt specificity, bot reconciliation, immutability trigger                                                                                      | Fast cached gate hook, OpeningDebt profit suppression, watermark bot mismatch return, trigger `TR_entry_mode_audit_snapshots_immutable`                                            | `entry-mode-backend.test.ts` (subtests 13–19)                                                                  | **PASS** |
| **Round 2 Fixes (A)** | Bot opening deposits depletion, debts capital neutrality, repayment profit rule                                                                            | Deplete bot deposits via `GearUpPurchased`, store `opening_egp_rate`, remove Go Live debt cash txs, `is_opening` on `dbo.debts`, schedule investments strictly after Go Live       | `entry-mode-backend.test.ts` (Subtests 14, 17, 21, 22)                                                         | **PASS** |
| **Round 2 Fixes (B)** | Route injection, stage rollback, Cairo midnight, 20k stress seed, draft duplicate                                                                          | Route gate inject tests (409/503), failure injection at every stage (8 stages), Cairo 23:59/00:01 clock, 20k trial seed 20261102 (0.0000 USD skew), draft duplicate code rejection | `entry-mode-backend.test.ts` (Subtests 13, 18, 19, 23), `entry-mode-stress-oracle.test.ts` (2 tests)           | **PASS** |
| **Round 3 Fixes**     | Bot balance clamp removed & user lookup, real Cairo midnight across 2 disposable DBs, external SQL backup runbook & UI warning, opening_egp_rate precision | Query dbo.users for bot balance, failAt guarded behind NODE_ENV=test, decimal(28,12) parity, investments.sell in order-edit, 18/18 order-edit:localdb                              | `entry-mode-backend.test.ts` (Subtests 15, 18, 19), `order-edit:localdb` (18 subtests), `audit-schema:localdb` | **PASS** |

---

## Detailed Requirement & Design Mapping Table

| ID       | Requirement / Design Point                             | File & Line Reference                                           | Test Name                                              | Test Result     | Status        |
| :------- | :----------------------------------------------------- | :-------------------------------------------------------------- | :----------------------------------------------------- | :-------------- | :------------ |
| **D1**   | Single source of truth for Entry/Live                  | `apps/api/src/create-app.ts` ~L140; `DATABASE_SCHEMA.sql` ~L540 | Subtest 1 (`entry-mode-backend.test.ts`)               | Passed (15.8ms) | **Verified**  |
| **D2**   | Route-gate allow/block with fail-closed                | `apps/api/src/create-app.ts` ~L120-170                          | Subtest 13 (`entry-mode-backend.test.ts`)              | Passed (98.2ms) | **Verified**  |
| **D3**   | Draft isolation from live ledger & reports             | `entry-mode.service.ts` ~L120; `DATABASE_SCHEMA.sql`            | Subtest 2 (`entry-mode-backend.test.ts`)               | Passed (13.7s)  | **Verified**  |
| **D4**   | EGP lot rate and eligibility preservation              | `entry-mode.service.ts` ~L1645-1668                             | Subtest 2, 5, 17 (`entry-mode-backend.test.ts`)        | Passed          | **Verified**  |
| **D5**   | Zero opening profit invariant ($0.0000)                | `entry-mode.service.ts` ~L1260; `entry-mode-oracle.ts` ~L75     | Oracle subtest 1, Backend subtest 5                    | Passed          | **Verified**  |
| **D6**   | Opening stock injected without expense                 | `entry-mode.service.ts` ~L1670-1710                             | Subtest 5, 11 (`entry-mode-backend.test.ts`)           | Passed          | **Verified**  |
| **D7**   | Opening debt repayments are balance swaps              | `finance.service.ts` ~L320-335                                  | Subtest 8, 14, 21 (`entry-mode-backend.test.ts`)       | Passed          | **Verified**  |
| **D8**   | Manual and Order debts retain profit eligibility       | `finance.service.ts` ~L325-332                                  | Subtest 14 (`entry-mode-backend.test.ts`)              | Passed (6.6s)   | **Verified**  |
| **D9**   | Past bill anchors generate no overdue                  | `entry-mode.service.ts` ~L1745-1770                             | Subtest 9 (`entry-mode-backend.test.ts`)               | Passed (2.2s)   | **Verified**  |
| **D10**  | Opening investments redemption 0 profit leak           | `entry-mode.service.ts` ~L1775-1810                             | Subtest 10 (`entry-mode-backend.test.ts`)              | Passed (4.7s)   | **Verified**  |
| **D11**  | Bot watermark check & mismatch reporting               | `entry-mode.service.ts` ~L1500-1545                             | Subtest 15 (`entry-mode-backend.test.ts`)              | Passed (4.4s)   | **Verified**  |
| **D12**  | Start without bot option requires 0 deposits           | `entry-mode.service.ts` ~L1150-1157, ~L1478-1485                | Subtest 2, 5 (`entry-mode-backend.test.ts`)            | Passed          | **Verified**  |
| **D13**  | Audit snapshot immutability trigger                    | `20261102-entry-mode.sql` ~L180-195                             | Subtest 16 (`entry-mode-backend.test.ts`)              | Passed (36.9ms) | **Verified**  |
| **R2-1** | Bot opening deposits depleted by spends, rate stored   | `reports.service.ts`, `bot-sync.service.ts`, `entry-mode.sql`   | Subtest 17, 21 (`entry-mode-backend.test.ts`)          | Passed (18.2s)  | **Verified**  |
| **R2-2** | Opening debts capital neutrality ($5,800 conserved)    | `entry-mode.service.ts` ~L1680, `finance.service.ts`            | Subtest 21 (`entry-mode-backend.test.ts`)              | Passed (2.4s)   | **Verified**  |
| **R2-3** | Non-opening debt repayment profit rule restored        | `finance.service.ts` ~L320-335                                  | Subtest 14 (`entry-mode-backend.test.ts`)              | Passed          | **Verified**  |
| **R2-4** | Opening investment scheduled strictly post-go-live     | `entry-mode.service.ts` ~L1820; `investments.service.ts`        | Subtest 22 (`entry-mode-backend.test.ts`)              | Passed (45ms)   | **Verified**  |
| **R2-5** | Route gate injection testing (409/503)                 | `apps/api/src/create-app.ts`                                    | Subtest 13 (`entry-mode-backend.test.ts`)              | Passed          | **Verified**  |
| **R2-6** | Stage rollback verification (0 partial state across 8) | `entry-mode.service.ts` ~L1400-1860                             | Subtest 19 (`entry-mode-backend.test.ts`)              | Passed (2.8s)   | **Verified**  |
| **R2-7** | Cairo midnight boundary testing (23:59 & 00:01)        | `reports.service.ts`, `entry-mode.service.ts`                   | Subtest 18 (`entry-mode-backend.test.ts`)              | Passed (19.5ms) | **Verified**  |
| **R2-8** | 20,000-trial conversion stress test with seed 20261102 | `entry-mode-stress-oracle.test.ts`                              | Seed: 20261102, 20k trials, Discrepancy: 0.0000 USD    | Passed (2.52s)  | **Verified**  |
| **R2-9** | Draft-insert validation (duplicate PIN, points, rates) | `entry-mode.service.ts` ~L450-520                               | Subtest 23 (`entry-mode-backend.test.ts`)              | Passed (2.28s)  | **Verified**  |
| **CO1**  | `wallet-unit.test.ts:210` regression resolution        | `wallet-unit.test.ts:210`                                       | Approved by owner; updated to `profitEligible = false` | Passed          | **Resolved**  |
| **CO2**  | `investments.test.tsx:190` header redesign             | `investments.test.tsx:190`                                      | Left untouched awaiting owner instruction              | Pre-existing    | **Untouched** |
| **CO3**  | Restore `README.md` to base commit `a9f3cc2`           | `README.md`                                                     | Restored byte-for-byte to base commit `a9f3cc2`        | Identical       | **Verified**  |

---

## Top Remaining Risks & Mitigations

1. **Non-Atomic Bot Database Boundary**: MoneyTracker and the automated bot run on separate SQL databases. A race condition could occur if a deposit arrives after watermark verification but before the Go Live transaction finishes committing.
   - _Mitigation_: The startup runbook mandates a "Stop Bot" protocol before initiating Go Live. The Go Live transaction re-verifies the watermark and locks the state.
2. **First Bot Polling Cycle After Cutover**: The bot's `integration_events` must start processing strictly from `cursor_id = mark + 1`.
   - _Mitigation_: The Go Live transaction writes `dbo.bot_integration_state` with `cursor_id = @mark` and inserts a `bot_import_windows` row with `start_outbox_id = @mark`, ensuring historical events prior to Go Live are never re-processed.
3. **Multi-Currency Debt FX Fluctuations**: Opening debts in EGP/CNY are evaluated at baseline rate during Entry Mode for opening equity valuation. Repayments post-go-live are recorded in native currency without FX gain/loss adjustments.
   - _Mitigation_: Consistent with the balance-sheet swap policy (no profit/loss from opening debts).
4. **Pre-Existing UI Header Regression in Investments (`investments.test.tsx:190`)**: Header summary was redesigned prior to this feature.
   - _Mitigation_: Preserved untouched per hard rules. Awaiting owner instruction.
5. **Concurrent Entry Mode Session Edits**: Two browser tabs drafting balances simultaneously.
   - _Mitigation_: Preview token HMAC incorporates a SHA-256 draft content hash. Any intermediate edit invalidates previous preview tokens (HTTP 409 Conflict).
6. **EGP Conversion Remainder Skew**: Conversions splitting eligible vs non-eligible EGP could suffer rounding cent drift.
   - _Mitigation_: 20,000 randomized stress tests with fixed seed 20261102 verified 100% mathematical parity with zero lost cents down to 4 decimal places (max discrepancy 0.0000 USD).
7. **Route Gate Fail-Closed Handling**: High-frequency API calls during cutover.
   - _Mitigation_: Gate hook is registered before session auth. State lookup failure throws 503 instead of falling through to live commerce.

---

## Overall Verdict

**READY FOR OWNER REVIEW**
