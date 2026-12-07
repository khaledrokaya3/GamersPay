# Project Map

Money Tracker is a private single-owner ledger for personal finance and game-pin trading: a Fastify API stores catalog, encrypted pin inventory, orders, multi-asset wallets (USD, EGP, CNY, HUAWEI), debts, bills, investments (stocks, yield clouds, gold with live iSagha sync, mutual funds), managed account credentials vault, bot synchronization, reports, audit logs, settings, backups, and auth sessions in SQL Server; a Vite React PWA consumes the API for dashboard, stock, orders, finance, capital net worth, investments, managed accounts, bot synchronization, contacts, settings, entry mode setup, and auth screens.

## Tech Stack

- Runtime: Node.js >=22 (`package.json`, `.nvmrc` = 22).
- Language: TypeScript 5.9.3, strict mode.
- API: Fastify ^5.6.1, `mssql` ^12.7.4, `zod` 3.25.76, `jose` 4.15.9, `hash-wasm`, `@simplewebauthn/server`, `archiver`, `decimal.js`.
- Web: React `*`, Vite `*`, React Router `*`, TanStack Query `*`, Zustand `*`, i18next, Tailwind CSS v4 plugin, ECharts, Lucide React, `@simplewebauthn/browser`.
- Tooling: ESLint flat config, Prettier, Husky/lint-staged, Vercel configs for separate API/web projects.

## Install / Run / Build / Test

- Root install: `npm install` (root has lint/format tooling only).
- API install/run: `cd apps/api`; copy `apps/api/.env.example` to `.env`; `npm install`; `npm run db:seed`; `npm run dev`.
- Web install/run: `cd apps/web`; copy `apps/web/.env.example` to `.env`; `npm install`; `npm run dev`; open `http://localhost:5173`.
- API build/start: `cd apps/api`; `npm run build`; `npm start`.
- Web build/preview: `cd apps/web`; `npm run build`; `npm run preview`.
- Lint: `npm run lint` from repo root.
- Unit/service/UI regressions: `npm.cmd --prefix apps/api run test:unit` (no DB required; runs 228+ unit tests including real-component rendering).
- Focused order-money edits: `npm.cmd --prefix apps/api run test:order-edit`; disposable Windows SQL scenarios: set `RUN_LOCALDB_BOT_TESTS=1`, then `npm.cmd --prefix apps/api run test:order-edit:localdb`.
- Focused display/wallet rules: `npm.cmd --prefix apps/api run test:commerce-display`; opt-in disposable daily wallet SQL: `npm.cmd --prefix apps/api run test:wallet-daily:localdb` with `RUN_LOCALDB_BOT_TESTS=1`.
- Recovered bill/stock audit SQL: `test:audit-repairs:localdb`; clean-schema/margin SQL: `test:audit-schema:localdb` (API package; same explicit LocalDB opt-in).
- SQL integration tests: `npm.cmd --prefix apps/api run test:integration`; requires explicit disposable `TEST_DATABASE_URL` with database name ending `_test`, different from `DATABASE_URL`. Apply the rebuild schema to that isolated DB first; never use production.
- API deployment bundle: after API build, run `node scripts/bundle-vercel.cjs` from `apps/api`.

## Folder Tree

- `.husky/` - Git hook setup.
- `apps/` - monorepo app packages.
- `apps/api/` - standalone Fastify API package.
- `apps/api/data/` - runtime local data; verified `uploads/` contains stored attachment/PDF data.
- `apps/api/scripts/` - seed and Vercel bundling scripts.
- `apps/api/sql/` - additive historical migrations for upgrades without clean DB rebuild.
- `apps/api/tests/` - unit, pricing, service, route, backup, oracle stress, and guarded SQL integration suites.
- `apps/api/src/` - API source.
- `apps/api/src/common/` - HTTP cookie/origin/client metadata helpers.
- `apps/api/src/config/` - env parsing/service.
- `apps/api/src/db/` - SQL Server connection/query wrapper.
- `apps/api/src/http/` - body parsing, upload parsing, route helpers.
- `apps/api/src/modules/` - auth, audit, backup, bot event import/sync, catalog/media, contacts, entry-mode, finance/cash journal, inventory, investments (with iSagha scraper), managed-accounts, orders/settlement, wallets, reports, settings services/use-cases.
- `apps/api/src/routes/` - Fastify route registration by feature.
- `apps/api/src/shared/` - mirrored contract/domain helpers used by API.
- `apps/api/src/shared-kernel/` - clock/id/domain error utilities.
- `apps/api/src/types/` - Fastify and package declaration extensions.
- `apps/web/` - standalone Vite React PWA package.
- `apps/web/public/` - PWA manifest, boot script, 3D icons, illustrations.
- `apps/web/src/` - web source.
- `apps/web/src/app/` - router, providers, auth gate, shell/nav, desktop viewport mode.
- `apps/web/src/contract/` - mirrored DTO schemas/domain helpers used by web.
- `apps/web/src/features/` - page-level feature components (auth, dashboard, stock, cards, topups, finance, capital, wallets, investments, bot, managed-accounts, contacts, settings, entry-mode).
- `apps/web/src/locales/` - bilingual translations (`ar.json`, `en.json`).
- `apps/web/src/shared/` - API client, UI state, UI components, Cyber Glass cards, formatting/theme helpers.
- `docs/` - project docs, including authoritative SQL Server schema rebuild script (`docs/DATABASE_SCHEMA.sql`).
- `docs/ai/` - compact AI context docs (ARCHITECTURE, CONVENTIONS, FILE_INDEX, PROJECT_MAP, CHANGELOG_AI).

## Entry Points

- API local/serverless switch: `apps/api/src/server.ts`.
- API local boot: `apps/api/src/boot.ts`.
- API app factory/plugins/hooks: `apps/api/src/create-app.ts`.
- API dependency composition: `apps/api/src/context.ts`.
- API route mount: `apps/api/src/routes/register.ts`.
- API Vercel bundle entry/runtime: `apps/api/src/vercel-entry.cjs`, `apps/api/src/vercel-runtime.cjs`.
- API seed: `apps/api/scripts/seed.ts`.
- Web HTML/root: `apps/web/index.html`, `apps/web/src/main.tsx`.
- Web providers/router: `apps/web/src/app/providers.tsx`, `apps/web/src/app/router.tsx`.
- Web auth gate/shell: `apps/web/src/app/gate.tsx`, `apps/web/src/app/shell/AppShell.tsx`.
- Web API helper: `apps/web/src/shared/api/client.ts`.
