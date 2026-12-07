# Conventions

## Naming / Structure

- API feature route files live in `apps/api/src/routes/<feature>.ts` and export `register<Feature>Routes`.
- API services live in `apps/api/src/modules/<feature>/...` and are wired manually in `context.ts`.
- Use `app.ctx.<service/useCase>` from Fastify routes; `create-app.ts` decorates `ctx`.
- Web page components live in `apps/web/src/features/<feature>/*Page.tsx`.
- Shared UI primitives live in `apps/web/src/shared/ui`; shared web app services in `apps/web/src/shared`.
- Shared contract/domain helpers are duplicated: API uses `apps/api/src/shared`, web uses `apps/web/src/contract`. Keep behavior in sync when changing contracts.
- Bill recurrence still stores `frequency + interval + startDate`; web controls compute `startDate` anchors, while shared finance helpers generate missed overdue dates plus one next pending occurrence.
- `Prisma*Repository` names are legacy; verified data access is raw SQL Server through `mssql` and `Database`.

## Code Style

- TypeScript strict mode; avoid `any` (`@typescript-eslint/no-explicit-any` is error).
- Unused variables are errors unless prefixed with `_`.
- Prefer named exports for app code.
- API modules use explicit interfaces/types near the file that consumes them.
- Web components use function components and hooks.
- Formatting is Prettier-managed; root `npm run format` writes all supported files.

## API Patterns

- Validate request bodies/query with `zod`; call `parseBody(schema, value)` to get consistent `VALIDATION_ERROR` details.
- Add route metadata/rate limits with `routeSpec`.
- Use `requireUser(request)` for authenticated route handlers that need the current session.
- Throw `DomainError(ErrorCode.X, message, status, details?)`; `create-app.ts` serializes it.
- Use `Database` parameter binding (`@param`) and transactions (`db.transaction`) for multi-step writes.
- Use `inList(prefix, ids)` for SQL `IN (...)` lists.
- Write audit entries for sensitive mutations/exports via `appendAudit` or `writeAudit`.
- Money values are strings; convert with `parseMoney` and persist with `toStorageString`.
- Pin codes must be encrypted/hashed only through `PinCipher`.
- Order detail/download/cancel paths should use DB pagination, aggregate queries, or set-based updates for pins; detail filters use `productId` for game/subcategory/product matching; avoid loading all order pins just to slice or update.
- Large pin imports should batch SQL duplicate lookups/inserts to stay under SQL Server parameter limits and avoid per-pin roundtrips.

## Web Patterns

- Use `api`, `apiText`, or `apiUpload` from `shared/api/client.ts`; do not call `fetch` directly for API endpoints.
- Server state belongs in TanStack Query. Use stable query keys (`['session']`, `['catalog']`, etc.) and invalidate after mutations.
- UI-only state belongs in `useUiStore` (locked dark theme, period, quick-add, lock reason). The app uses a dark-only cyber gaming aesthetic (`card-neon-*` styles, dark glass panels); light theme is not supported.
- Dashboard KPI cards display single language-aware headers (either Arabic or English depending on active locale, not both) in bold neon typography.
- API 401 handling is centralized in `api`; it calls `dropPrivateCache('expired')` unless `auth: false`.
- Use existing UI primitives (`Button`, `Modal`, `ConfirmButton`, `PageHeader`, list helpers) before adding new components.
- Use i18n keys from `locales/*.json`; visible text should not be hardcoded unless already following a local pattern.
- Display money through `formatAmount` (up to four decimals, no unnecessary zeros); retain up to twelve for exchange/unit rates. Do not change persisted precision or typed input while editing. Display CNY as Yuan/يوان and the USD purchase method as Visa/فيزا; currency codes in requests/storage remain CNY/USD. Codes/أكواد is the visible name for internal Cards.
- Top-level Catalog, Settings, and Contacts keep Back to More as a standalone top-left control above `PageHeader`.
- Catalog edit/delete controls are compact icon-only buttons with accessible labels.

## Auth / Security

- Sessions are JWT cookies (`mt_session`) backed by DB sessions; auth hook verifies both.
- CSRF is enforced for non-safe methods using `csrf_token` cookie and `X-CSRF-Token` header.
- Public routes must set `routeSpec({ isPublic: true })`.
- Passwords are numeric per `passwordSchema`; note API and web constants differ on recommended length (`UNVERIFIED` intent).
- Never log or document secret values; only env variable names.
- Backup export decrypts pin codes into CSV; treat backup paths/streams as sensitive.

## Files / Storage

- Finance attachments are stored under `data/uploads` from API process cwd.
- Backup zips are written under OS temp dir and removed after stream close.
- `docs/DATABASE_SCHEMA.sql` rebuilds an empty database. `apps/api/sql/20261026-wallet-trading.sql` upgrades existing data to schema3; deployment/migration is a separate release step. Game images live in SQL `game_images` and are included in encrypted backups.

## Common Pitfalls

- Production web `apiUrl` returns relative `/api/...`; Vercel rewrite decides the API target.
- `apps/web/vercel.json` rewrites `/api/*` to a fixed external API URL; update deploy config with care.
- `WebauthnService` can create its own WebAuthn tables if missing; other tables are assumed to exist.
- Some Arabic strings in verified source appeared mojibake in PowerShell output; inspect encoding carefully before editing locale/seed text.
- `FinanceService.onModuleInit` starts an hourly timer; call `onModuleDestroy` during shutdown.
- `InventoryService.listPins` decrypts codes for UI/search; avoid broadening exposure.
- `OrdersService.create` creates a debt automatically for unpaid order balance.
- Order TXT downloads use `order#<number>.txt` filenames, not order UUIDs.
- Manual debt principal/payments create source-linked native-currency journals. USD retains existing cash-profit semantics; manual CNY/EGP debt entries do not move trading wallets. Linked order debts use shared order settlement and cannot be edited independently. Cancellation marks debts Cancelled and preserves payment history.
- Fully paid orders default to anonymous. Partial orders require a customer and create a remainder debt in sale currency. Invoice/payment values have two decimals; costs/native quantities have four; rates have twelve; Huawei units are whole points.
- Only TopUp categories/orders may purchase with Huawei/CNY. Codes imports/external procurement require USD. Keep historical native-funded Codes snapshots readable/cancellable; never coerce old financial data to USD.
- Wallet daily result is a separate owner-requested metric: customer receipts at saved USD values minus the full order cost once on spend date minus wallet procurement USD. Full cost precedes later partial collections. Do not replace existing cash-profit accounting with this metric or aggregate overlapping wallet channels as a global profit total.
- Order money edits append today's Cairo corrections; never rewrite receipts, FX or investment reservations. Top-ups allow cost/invoice corrections, cards invoice only. Refunds require confirmation and may overdraw EGP; points/yuan stay nonnegative. Effective payment equals gross receipt minus allocated refunds. Exact line USD total snapshots are authoritative for product revenue; rounded unit values are informational. Keep edit refunds separate from legacy item-return `refunded_amount`.
- New financial writes require one-time opening setup, immutable operation IDs and server pricing tokens. Retrying an unchanged command must reuse its exact body and timestamp.
- Wallet/stock purchases are USD expenses once. Order margin is informational; full USD receipts are income. EGP receipts wait for conversion; conversion consumes convertible receipt lots newest-first (LIFO), and every converted USD amount counts toward cash profit. Investment funding retains oldest-first lot reservations. A conversion entered as EGP spent calculates USD received and saves its rate for future EGP quotes in the same transaction.
- Cancellation appends reversals, restores only owned units/pins, releases active pin links for resale, and corrects only the cancelled order's converted EGP share. It never deletes payment history or reverses unrelated wallet/import purchases. Refund/partial-return routes are retired (HTTP410); retain historical data.
- Legacy manual transaction dates cannot cross rollout; V2 writes cannot precede rollout. Generated Finance journals cannot be edited/voided through generic transaction endpoints.
- Invalidate wallets, reports, orders, debts, contacts and stock after financial changes with `invalidateFinancialQueries`. Current wallet balances remain independent of dashboard period filters.
- All day buckets and calendar-day order/report ranges use Africa/Cairo with DST-aware instant resolution; do not use UTC `slice(0,10)` or server-local month start for grouped financial dates.
- Archived catalog games, subcategories, and products support explicit restore; restore clears `archived_at` and re-enables the item without changing prices or historical orders.
- Category budgets were removed from app/API/report/backup surfaces; do not re-add budget UI without a new product decision.
- Notification UI/routes were removed; bill urgency belongs on the Bills tab, not a separate notifications page.
- Run API `test:unit` and API/web builds plus root lint. `test:integration` requires an explicit disposable `_test` database. A skipped/unconfigured SQL or browser check is not a pass. Generated `vercel-runtime.cjs` is excluded from lint and regenerated after API build.
