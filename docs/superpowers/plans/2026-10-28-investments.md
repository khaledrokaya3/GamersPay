# Investment Money Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Add wallet-funded stocks and compounding scheduled investments with correct deferred daily returns.

**Architecture:** Dedicated investment ledger and schedule engine, SQL transactions and idempotent commands. USD availability is a separate opening-adjusted cash ledger; EGP investment reservations preserve original convertible receipt lots.

**Tech Stack:** Existing Fastify, SQL Server, Decimal.js, React, TanStack Query and i18next.

**Spec:** docs/superpowers/specs/2026-10-28-investments-design.md

## Global constraints

- No hosted database access or automatic migrations; additive MoneyTracker migration and clean schema.
- Native USD/EGP totals, four-decimal stored money, bounded values, no floating-point money.
- Africa/Cairo payment times; held earnings do not compound before release.
- Funding/principal transfers never create profit. USD realization only on close; existing EGP conversion semantics retained.
- Work in the authorized checkout; preserve unrelated dirty files. No commits/deployment requested.

## Review focus

- Overlapping scheduler/API requests and lost-response retries must not duplicate funding, returns or realization.
- Backlog across weekends, DST, short months and changed rates must not skip or compound held profits.
- EGP conversion/order cancellation must not spend invested or duplicate returned source lots.
- USD opening snapshot, cash edits/voids and investment realization must not double count available cash.
- A closed position must never accrue again; held returns and stale version edits must be visible/rejected.

### Task 1: contracts and schedule engine

- [x] Add mirrored `shared/investments.ts` / web `contract/investments.ts` schemas and DTOs.
- [x] Create `modules/investments/investment-schedule.ts`: next due time, selected-day release and decimal accrual.
- [x] Tests: exact10=>12 and10=>13 weekend examples, normal compound105=>110.25, weekly/yearly, month31/leap anchor, Cairo DST, no all-unselected/invalid rate.

### Task 2: persistence and funding

- [x] Add `sql/20261028-investments.sql` and mirror tables in `docs/DATABASE_SCHEMA.sql`: investments, events, USD cash state, EGP reservations.
- [x] Implement `investment-funding.ts` with USD opening offset/current journal balance, atomic funds checks, EGP reserve/release/profit receipts.
- [x] Amend wallet conversion availability and cancellation guard; preserve the existing tests when the optional migration is absent.
- [x] Tests: USD funding does not reduce profit, gains/losses counted once on close, opening replay, EGP reserves prevent conversion and duplicate principal return.

### Task 3: services, routes and worker

- [x] `investments.service.ts`, `investment-worker.ts`, `routes/investments.ts`; wire context/register/boot/serverless lifecycle and scheduler secret config.
- [x] Create/list/detail/edit/full-sale/full-withdraw endpoints, page history, version checks, immutable operation replay and audit.
- [x] Catch up chronological occurrences transactionally, unique due records; worker failures visible without duplicate processing.
- [x] Include tables in encrypted backups and categories/source labels for investment realization.
- [x] Add disposable SQL tests for migration replay, actual funding/close, reserves, duplicate/concurrent workers and financial history.

### Task 4: website

- [x] `features/investments/InvestmentsPage.tsx` and form/detail components: tabs, native summaries, opening USD, create, stock sale, yield withdrawal/schedule edit and paginated history.
- [x] Navigation/router, EN/AR copy and shared financial query invalidation. Use existing styles/primitives, display meaningful API errors.
- [x] Validate frequency-specific inputs; daily all selected by default, time20:00; explain held balance and per-period rates.

### Task 5: verify and review

- [x] Full units, disposable SQL, API/web builds, root lint, regenerate API runtime; independent code review and fix material findings with regressions.
- [x] Update AI map/index/architecture/changelog and deployment instructions for migration and cron.

## Execution ledger

- Start: authorized current checkout; base3a1d31e. User's start instruction accepts the prior recommended profit treatment. No further permission gate is needed for these reversible workspace edits.
- Tasks1-4: implemented mirrored contracts, Cairo/Decimal engine, accounts/events/USD cash calibration/EGP reservations, authenticated routes/cron, startup worker, native-currency investment UI and Finance/wallet labels. Existing owner changes were preserved.
- Final review: independent read-only reviewer found uneditable overflow, queue starvation, a clock-boundary edit and optional-backup compatibility. Reproducing service/schedule/backup regressions failed first (five failures), then passed after fixes. Expanded SQL verifies 25 failed accounts do not starve a healthy account, overflow repair/withdrawal, manual journal edits/voids and actual EGP conversion.
- Ruling: 0% is allowed as a recovery/pause rate. Held returns remain releasable; completed occurrences never change. Recovery settings apply from the failed uncredited occurrence, rather than skipping it. Both language help texts explain this exception.
- Minor deferred: the API accepts up to3660 days of history while the form uses ten calendar years; only the boundary grace differs. Normal forms enforce the stricter rule. No historical money is created by this grace; actual accrued amounts are preflighted before funding.
- Verification: full unit/UI command **147 passed**, no failures/skips; disposable investment SQL command **8 passed** (seven behavior checks plus parent), no failures/skips; API/web production builds and rebuilt Vercel runtime passed. Root lint zero errors, three existing Fast Refresh warnings. Vite retains its bundle-size advisory. The successful SQL suite removed both generated databases. No hosted credentials or database access.

## Deployment and smoke checks

1. Back up MoneyTracker, stop API workers, and apply `apps/api/sql/20261028-investments.sql` to the **MoneyTracker** database after the wallet-trading schema. Existing bot upgrades remain independent. Do not run the clean rebuild against an existing database. The new migration is additive and replay-safe.
2. Deploy rebuilt API/runtime and web. Long-lived API workers process investments at startup and every minute. On serverless hosting, configure API-only `INVESTMENT_SYNC_TOKEN` (random32+ characters) and an external scheduler calling `POST /api/investments/sync` with `X-Investment-Sync-Token` every minute. This token is independent of the bot token; never put it in frontend config. Due times are recorded in Cairo time even if a scheduler callback is delayed.
3. Complete existing wallet opening setup, then enter actual available USD once on Investment Money. This calibrates against existing posted cash history without changing profit. Future USD journal changes automatically affect available cash. EGP uses the existing wallet.
4. Smoke check USD/EGP stock funding/sale and profit; daily Friday-held/Saturday-release10=>12; Friday/Saturday-held/Sunday13; weekly/monthly/yearly settings; changed-rate history; withdrawal; lost-response retry; EGP conversion and cancellation protection; desktop/mobile Arabic/English navigation.
5. Full sale/withdrawal closes the position; partial sales/withdrawals, additions to an existing position, live market feeds and broker/bank actions are outside this release. Create a separate position for another purchase. Held returns must release before full withdrawal. EGP source amounts lost in a stock sale remain consumed and block cancellation of their original receipt until reconciled.

Rerun verification with `npm.cmd --prefix apps/api run test:unit`, `npm.cmd --prefix apps/api run build`, `npm.cmd --prefix apps/web run build`, and root `npm.cmd run lint`. On Windows with LocalDB, explicitly set `RUN_LOCALDB_BOT_TESTS=1` and run `npm.cmd --prefix apps/api run test:investments:localdb`. Browser interaction and hosted smoke checks remain unexecuted release steps.
