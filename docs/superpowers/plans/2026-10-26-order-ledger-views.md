# Order, stock and ledger views implementation plan

> **For agentic workers:** Use superpowers:executing-plans and test each server behavior before implementation.

**Goal:** Restore cancelled external card codes to stock, simplify stock browsing, show clear finance details and order links, filter wallet movements by sign, and browse complete Cards/Top-up orders one calendar day at a time.

**Architecture:** Keep existing orders, wallets and journals. Cancellation inserts encrypted external codes as returned stock in the same transaction and avoids a second purchase expense; existing stock links still release. Orders use a bounded UTC interval calculated from the browser's local calendar day, with no SQL TOP limit for that day. Wallet sign filters are applied in SQL before pagination. Web changes use existing pages and components.

**Tech Stack:** Fastify, SQL Server, React, React Query, TypeScript, i18next, node:test.

**Spec:** Owner's 2026-10-26 follow-up request. Owner confirmed that saved external codes return to stock while their purchase expense remains recorded once.

## Tasks

- [x] Add tests for date-bounded complete order list and validated route query; implement API and daily Cards/Top-up history with previous/next/date picker, daily stats and status/currency filters.
- [x] Add tests for wallet sign filtering at SQL count/page level; add All/+/- controls to Huawei, Yuan and EGP history.
- [x] Remove Stock sort selector and editable page-size control; use fixed ten cards per page.
- [x] Add cancellation tests for encrypted external codes/replay and selective native-wallet restoration; implement stock restoration in the existing cancel transaction and preserve once-only purchase accounting. SQL stock visibility remains for integration verification.
- [x] Add linked-order navigation in Debts and redesign Finance transaction cards with readable amount, date, category, source and note fields.
- [x] Update AI file index/architecture/changelog; API unit suite (79), API/web builds and lint passed. Disposable SQL integration and browser smoke require a configured environment.

## Review focus

- A day with more than 100 orders returns every order of that day; adjacent days do not mix at UTC/local boundaries.
- Status and currency filters only affect selected day's data, and stats remain consistent with the visible set.
- Wallet + and - filters count all matching records before pagination, including reversal entries.
- Cancelling twice cannot insert duplicate returned pins; encrypted codes and unique hashes remain safe.
- Returned external codes are usable as stock for a later sale without charging the purchase twice.
