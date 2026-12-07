# Order money editing implementation plan

> For agentic workers: execute inline using Superpowers executing-plans and TDD. The owner approved the design and explicitly requested implementation; no repeated approval is required.

**Goal:** Edit money with atomic wallet/payment/debt corrections, confirmed refunds and negative EGP support.

**Architecture:** Existing transactions/idempotent operations, append-only financial entries, persisted edit/refund history and one shared modal.

**Tech Stack:** TypeScript, Fastify, SQL Server, Decimal.js, React Query.

**Spec:** `docs/superpowers/specs/2026-10-29-order-editing-design.md`.

**Owner follow-up (2026-10-29):** Remove the uncertain-save banner and persistent lock; the owner wants to change money and use normal Save. This supersedes the original visible recovery flow below. Keep duplicate protection in the helper: reuse an operation only when values and state token match, otherwise submit the new amounts with a fresh ID. Do not prefill stale local drafts on reopen. No API, schema or accounting calculation change is needed.

Follow-up verified: three regressions were observed failing for replaced amounts, refreshed state and the actual locked/banner form, then passed after the fix. The focused suite passes 23/23, changed-source lint and formatting pass, and the web TypeScript/Vite/PWA build passes. The form now loads server values and uses normal Save without persistent recovery locks. Browser interaction was not run.

## Constraints

Do not resume the stopped audit, reset/deploy/commit or overwrite newer mobile-navigation work. The earlier audit changes disappeared during interruption; use the current checkout. Limit checks to this feature and necessary compilation/lint. Preserve original currencies/rates/journals, stock and quantities. Only confirmed edit refunds permit negative EGP; native spending/funding guards remain.

## Review focus

Multi-payment refunds must agree in debts/contacts/reports. Native corrections must not expense prepaid units twice. Cancel after edits must reverse the net order once. Stale/concurrent commands and uncertain retries must never duplicate money. Receipt lot capacity must not revive refunded funds, even with existing investments/conversions.

## Task1 — contract and calculation

- [x] Add failing feature-entry and table-driven calculation tests in `tests/order-edit-unit.test.ts`.
- [x] Add mirrored `orderEditInputSchema`, `OrderEditInput`, preview/result/history DTOs in commerce contracts. Input: operationId, expectedStateToken, date, totalSellPrice, lineCosts[{lineId,nativeTotal}], paidDifference, refundConfirmed, customerName.
- [x] New API `modules/orders/order-adjustments.ts`: pure calculation/state token, validation and delegated preview/save helpers. Verify all paid/debt/zero/cost precision cases red→green.

## Task2 — schema and edit transaction

- [x] New `sql/20261029-order-adjustments.sql` and fresh schema: adjustment/refund tables, FKs/indexes, EGP-only negative balance. Backup/fixture cleanup include both tables.
- [x] Failing disposable feature SQL tests in `tests/order-edit.test.ts`.
- [x] Implement `previewOrderEdit(db,id,input)` and `editOrder(db,wallets,id,input,actor)`; replay before stale-state rejection, row/wallet locks, immutable history, saved-rate cost/price updates, delta cash/native entries, newest-first refund allocations and debt reconciliation.
- [x] Add owner/CSRF routes `/orders/:id/edit-preview` and `/orders/:id/edit`; detail exposes edit token/history and effective payment history. Test atomic rollback, replay and races.

## Task3 — projections and cancellation

- [x] Use refund-aware effective payments in order-settlement, FinanceService, ReportsService and ContactsService. Keep gross/refunded/effective history available.
- [x] WalletService/investment-funding: net receipt capacity, signed cost usage, negative EGP refund, preserved FX/investments and existing affordability guards.
- [x] Extend order cash contribution/cancellation to correction kinds and signed native movements; no duplicate refund or restoration. Focused SQL tests cover multiple payments, negative cash, investment return and edit/cancel.

## Task4 — UI

- [x] New shared `OrderEditModal.tsx`, entry buttons in order history/detail, translated before/after/refund history and wallet movement labels.
- [x] Server preview, readonly asset/rates/quantity, disabled unpaid checkbox, required name/refund confirmation, exact effects and owner/order-bound durable uncertain command.
- [x] Focused real-component/form tests; financial query invalidation after confirmed Save.

## Task5 — verification/docs

- [x] Complete the approved feature matrix using targeted unit/SQL/UI checks. API/web builds, root lint, changed-source formatting, API bundle/syntax check.
- [x] Independent review if available; fix concrete findings. Update FILE_INDEX/ARCHITECTURE/CONVENTIONS/PROJECT_MAP/CHANGELOG_AI and record actual evidence/limits.

## Ledger

- 2026-10-29: Design and implementation approved. Native execution in the current checkout; preserve newer committed mobile navigation. No broad audit restart or deployment/reset.
- Task 1: complete. Calculation entry tests observed RED before implementation, then GREEN; expanded input/status/currency/precision cases included. Contracts mirror API/web and preserve native assets and rates.
- Tasks 2–3: complete. Real disposable SQL first failed on missing history tables, then exercised atomic edits, effective debts, confirmed refunds, FX/investments, signed cancellation and replay. An EGP receipt-statistics regression was observed (5000 gross versus 4800 net), corrected and passed.
- Task 4: complete. Durable-command/form tests observed RED before helpers/components, then GREEN. Actual fields render in both languages, unpaid collection is disabled, card costs stay hidden, exact wallet effects appear once and saved rates/quantities are visible. History/detail share one modal. Financial views invalidate on success.
- Ruling: use this approved workspace and inline ledger without commits or branch integration — preserve the owner's current checkout and mobile work; do not recreate vanished audit changes. Focused regressions replace the stopped broad audit.
- Final review: one independent read-only reviewer inspected the feature. Four important findings were reproduced and fixed: net wallet affordability across lines, exact large-quantity product USD totals, today's Cairo date, and USD invoice-cent margin. Date/margin unit regressions and all three SQL review cases were observed RED→GREEN. No deferred review findings.
- Ruling: add an exact nullable `sell_total_usd_snapshot` to order lines, populate new orders and corrections, and use compatible fallbacks for older rows — rounded unit prices cannot reconstruct arbitrary corrected totals. Fresh schema, additive migration and backup preserve this field.
- Ruling: independently priced EGP cards have no FX snapshot; retain their original persisted EGP/USD quote ratio as an immutable history basis — this preserves existing valuation through zero-price edits without changing currencies or using a new rate. New unit and SQL zero/replay regressions pass.
- Task 5: complete. `test:order-edit`: 20/20; selected order/cancellation/wallet/reporting/funding/locale regressions: 44/44. Expanded encrypted archive test: 10/10 reporting tests, including adjustment/refund CSV rows and exact line USD snapshot. SQL: all 17 scenario groups passed without skips, plus the additional independent-pricing scenario passed separately (18 groups verified total). SQL tests create/drop randomized local `_test` databases and never read hosted credentials.
- API TypeScript build, Vercel bundle regeneration/syntax check and web TypeScript/Vite/PWA build passed. Changed-source lint passed with two existing WalletPage Fast Refresh warnings; root lint passed when excluding the pre-existing `.mobile-nav-check.cjs` script, which has 11 unrelated lint errors. Default root lint remains blocked by that script. Changed-file formatting and `git diff --check` passed. Vite reports the existing large-chunk warning.
- Limits: no interactive browser or hosted deployment smoke run; website database was not migrated/reset. The old whole-website audit remains stopped. Tests cover the feature matrix rather than every possible website scenario.

## How to test after resetting

1. Rebuild the empty database using the latest `docs/DATABASE_SCHEMA.sql`, start the updated API/web, then complete opening wallet setup and selling-rate setup. For an existing database, stop API workers and apply `apps/api/sql/20261029-order-adjustments.sql` instead of rebuilding.
2. Create a paid top-up for 100. Edit to 120: checked collects 20; unchecked requires a name for anonymous orders and creates a 20 debt. Check detail history, Finance and Contacts.
3. Create an invoice of 100 paid 40. Edit to 60 (20 debt), then 40 (settled), then 30 (confirm refund 10). The paid-difference checkbox stays disabled while unpaid. No extra receipt should be created by these reductions.
4. Change points cost 200→250→150 and check net units and saved-rate cost. Repeat with CNY/USD; prepaid spending adds no second USD expense. Cards expose only the invoice total.
5. Refund an EGP invoice after converting/investing its receipt. Confirm the negative EGP balance/expense while earlier FX/investments remain intact. Check return/new receipt covers the shortfall, then cancel an edited order and verify one net restoration.
6. After a failed Save, change an amount and press normal Save. Reopening loads current server amounts with editable fields and no recovery banner. An unchanged save quietly reuses its command; changed values or a refreshed state use a fresh operation guarded by the state token. Check both languages and narrow/mobile layout; this interactive browser check is still a release step.

Focused commands: `npm.cmd --prefix apps/api run test:order-edit`; on Windows with SQL LocalDB, set `RUN_LOCALDB_BOT_TESTS=1` then run `npm.cmd --prefix apps/api run test:order-edit:localdb`. `ORDER_EDIT_CASE` is an optional diagnostic regex; leave it unset for the complete SQL suite.
