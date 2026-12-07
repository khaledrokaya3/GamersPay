# Separate Card Sales and Top-up Flows Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement the tasks below in the existing checkout. The owner explicitly requested implementation; preserve earlier work and do not deploy, migrate the database or commit.

**Goal:** Separate card sales from direct top-ups, allow external card selling prices, and expose More on desktop.

**Architecture:** Keep the current order/receipt/wallet accounting services. Filter catalog selection and order history by Cards/TopUp, and add an optional external-only USD unit selling price to the mirrored strict request contract. Existing snapshot columns store that price, so no schema change is needed.

**Tech Stack:** Existing Fastify, SQL Server, Zod, Decimal.js, React, TanStack Query and bilingual UI.

## Design and constraints

- Existing behavior: a shared catalog wizard mixes fulfillment kinds, lists all products with quantity inputs, and uses catalog selling prices even for external purchases. Desktop has no More item or wallet/exchange shortcuts.
- Requested behavior: distinct card and top-up flows; stock cost automatic; external card purchase cost and selling price entered by the admin; paid orders anonymous, partial orders require a contact/name; top-ups use automatic saved cost/selling price without card inputs. More must be available in the desktop sidebar.
- Implementation choice: retain one Orders route with Cards/TopUp tabs and type-specific create links, keeping existing detail/payment/cancellation behavior. Duplicating entire services/pages would duplicate accounting logic and permit divergent behavior.
- Card flow: game -> card subcategory -> product -> quantity/source -> payment. External cost is entered per card in the configured purchase asset, and selling price per card in USD; EGP uses the existing selling FX rate. Display cost, invoice total and informational margin from the server quote.
- Top-up flow: game -> top-up subcategory -> product -> payment. One selected product means one top-up; no stock/source/code/manual-price controls. Saved native cost, global wallet rate and saved USD selling price determine quote and receipt.
- Keep full USD receipts and once-only purchase expenses; margin is informational. Preserve exact retry payloads, server quote tokens and linked native-currency debts.
- Desktop renders existing More destinations plus a More link. Mobile navigation retains its current layout.

## Review focus

1. Opposite-type games/subcategories and stale selections cannot enter a flow; switching type resets form state.
2. External price overrides affect server totals, margin, token and persisted snapshots; Stock/TopUp reject such overrides.
3. Missing/invalid external inputs cannot submit; catalog defaults still serve existing API clients.
4. Order history filters before TOP100, so numerous card orders cannot hide top-ups.
5. Partial payments, EGP quotes, retry safety and automatic top-up behavior remain intact.

## Tasks

- [x] Add failing tests for external USD/EGP pricing overrides, positive/precision bounds, restricted source fields, quote token changes, and separated catalog selection.
- [x] Extend `apps/api/src/shared/commerce.ts` and mirrored web contract with optional External `sellUnitUsd`; resolve/validate it in `apps/api/src/modules/orders/orders.service.ts`. Add typed kind filtering to list and `apps/api/src/routes/orders.ts`. Preserve existing snapshot/payment/expense logic.
- [x] Add `apps/web/src/features/orders/order-flow.ts` for immutable kind-specific catalog filtering. Update OrderForm for explicit kind, single product selection, card quantity/source/external inputs and automatic one-product top-ups. Preserve customer/payment logic and retry identity. Show line cost including Stock.
- [x] Update OrdersPage for separated history/create links, preserve legacy instant-card deep links, and return details to the correct tab.
- [x] Update AppShell to consume `moreLinks` on desktop and include `/more`; avoid altering auth/session behavior. Add matching English/Arabic translations with UTF-8-safe edits.
- [x] Run API tests, API/web builds, lint and scoped formatting; regenerate API deployment bundle. Update FILE_INDEX, ARCHITECTURE and CHANGELOG_AI with actual changes/results. No production deployment or database mutation.

## Execution evidence

- Continued in the existing checkout to preserve the authorized in-place implementation and unrelated dirty work; no worktree move or commit.
- New external USD/EGP price tests failed first on rejected `sellUnitUsd`, then passed after the contract/service extension. Added invalid/source-specific price checks, token-change assertions, catalog-separation and list-route validation tests.
- One product is selected per UI order. Top-up quantity is fixed at one; card quantity remains editable. External selling price is per card in USD, with catalog price prefilled for review; native purchase cost must be entered explicitly. These implementation choices were stated before editing.
- Final verification:64 DB-free tests passed (0 failed/0 skipped); API and web production builds passed; root lint exit0 with three existing Fast Refresh warnings. Scoped formatting, source whitespace and contract-mirror checks passed. API deployment bundle regenerated from the successful build.
- No schema change, production database mutation or deployment. Live SQL integration/browser smoke checks remain distinct from the automated service/build checks.

- Fresh read-only review found no critical/important defects in the focused flow, price, retry or navigation changes. Browser interaction and live SQL history-query execution remain unverified; automated service tests are not substitutes for those checks.
