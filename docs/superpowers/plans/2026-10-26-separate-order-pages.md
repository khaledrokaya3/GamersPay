# Separate Cards and Top-up pages implementation plan

> **For agentic workers:** Use superpowers:executing-plans to implement these tasks in order with focused regression checks.

**Goal:** Give Cards and Top-up orders distinct pages, creation flows and detail URLs on desktop and mobile.

**Architecture:** Keep the existing API order kind filter and shared pricing/checkout components. Route Cards to `/cards` and Top-up to `/topups`, with `/new` and `/:orderId` beneath each. Redirect old `/orders` URLs and existing generic detail links to their matching section.

**Tech Stack:** React Router, React, TypeScript, i18next, node:test.

**Spec:** Owner request of 2026-10-26 to totally separate Cards orders from Top-up orders into two pages.

## Constraints

- Preserve the existing Cards/TopUp catalog filters and API kind checks.
- Preserve old `/orders` bookmarks and contact/wallet order links.
- Keep type-specific order creation and detail navigation within the correct section.
- Use both English and Arabic navigation labels.

## Tasks

- [x] Test canonical section/create/detail paths and legacy URL mapping, then implement route helpers.
- [x] Replace the query-switched Orders page with separate Cards and Top-up page components and separate creation routes.
- [x] Add two desktop/mobile navigation items and two quick-add actions; update detail/form links and legacy redirects.
- [x] Update architecture/index/changelog, then run API unit tests, web build, lint and whitespace verification.

## Review focus

- Old `?kind=TopUp&create=1` and Cards `?instant=1` deep links still reach the correct form.
- Contact/wallet links to `/orders/:id` resolve to the canonical type-specific detail URL.
- A Top-up never appears in Cards history, or vice versa.
- Switching sections never changes a partially entered form to another order type.

## Execution evidence

- Focused route tests failed before the path helpers existed, then passed with separate Cards/Top-up and legacy URL mappings.
- API DB-free unit suite: 74 passed, 0 failed. Web production build passed.
- Root lint passed with three existing Fast Refresh warnings in CatalogPicker and WalletPage; no new warnings remain. Scoped Prettier and whitespace checks passed.
- Browser and SQL integration checks were not run; this change adds no API or database behavior.
