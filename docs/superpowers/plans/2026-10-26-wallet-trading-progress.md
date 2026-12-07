# Implementation progress — 2026-10-26-wallet-trading.md

- Takeover baseline: existing agent added schema, pricing, wallets, catalog media, order quoting/create and settlement. API build passes; pricing suite 9/9 passes. Most web flows and reporting remain legacy.
- Scope: finish API and web in the existing checkout as requested, preserving unrelated user edits. No production migration, deployment or commit is authorized/attempted.
- Ruling: continue the existing in-place work rather than move incomplete changes to another checkout; the user explicitly requested takeover of these changes.
- Ruling: execute independent remaining frontend/report tasks with Superpowers subagents; root owns catalog/stock, contracts, financial integration and review. No overlapping ownership.
- Delegated: wallet_web owns wallet/exchange screens, dashboard, router/nav, financial invalidation. order_web owns the three order pages. backend_report owns reports/routes, contacts service, backup and reporting tests.
- Validation limitation: TEST_DATABASE_URL is not configured. No production credentials/database will be used for tests. Continue unit/service validation and builds; SQL integration must be reported separately.
- Takeover checklist (subsequently implemented): stricter decimal/wallet contracts; EGP history; cancellation + historical pin reuse; import cash expense; catalog/stock UI; Finance/contact web currencies; localization; schema review; tests/build/lint; AI docs and generated deployment artifact.

- Implemented: stricter mirrored decimal/rate/wallet contracts, safe tiny allocations, EGP history/cash journal, automatic order rollback with pin-link release, source-linked idempotent import expenses, catalog media/kind/asset/pricing UI, three-level stock picker.
- Implemented by agents: guided order/details/list, Finance/contact currencies, real wallet/FX/dashboard screens, cash/legacy reports, media-complete schema3 backup, reviewed wallet/Finance API corrections and migration preflights.
- Verification so far: API/web builds pass; pricing and root regression suites18/18; reports9/9; wallet-unit8/8; Finance-unit14/14. Agent scoped lint passes. SQL integration suites require TEST_DATABASE_URL and were not executed against a database.
- Localization: added148 commerce strings and9 financial errors in English and Arabic; source labels retain native units.
- Ruling: EGP allocation shares retain4decimal storage precision, including zero USD shares when necessary, so small lots cannot disappear or produce a negative final allocation.
- Ruling: source kinds OrderPurchase and OrderReceipt retain existing partial implementation's order-ID linkage for compatibility; cancellation reverses those exact source-linked entries and leaves wallet/stock purchases intact.
- Fresh independent review completed and findings resolved: same-day financial timestamps, locked category changes with cancellable Completed orders, and legacy dates crossing the reporting boundary. Added regression coverage; the legacy-date regression was observed failing before its fix and passing afterward.
- Final integration: native unit-cost snapshots persist resolved purchase prices; linked payment retry identities include notes; stock preview shows accepted cards and estimated USD expense before import. Catalog changes invalidate all affected financial views.
- Localization correction: Windows stdin encoding damaged newly inserted Arabic strings. Replaced the affected strings from a UTF-8 patch and added locale key/interpolation/Arabic-character regressions. The final commerce dictionary has151 entries per locale.
- Tooling: API package now exposes test/test:unit/test:integration; ESLint excludes the generated server bundle and understands Node CommonJS source helpers. No dependencies added.

## Coverage of the requested change

| Area             | Implemented behavior                                                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog          | Main game name/image; Cards or TopUp subcategory; USD/Huawei/CNY procurement; native purchase price and USD selling price; EGP quoted from configured selling rate.                                   |
| Wallet purchases | Dedicated Huawei/CNY screens; latest global valuation rate; native additions/spends/cancellation history; one USD purchase expense.                                                                   |
| Exchange         | Real EGP receipt balance; independent selling rate and actual conversion rate; actual USD recognition; attributed mixed-conversion corrections.                                                       |
| Checkout         | Guided game/subcategory/product flow; quantities and automatic server quote; Stock/External/TopUp; optional external codes; fully paid anonymous default; native remainder debt for partial payments. |
| Details          | Removed selection, refund and partial-return writes; retained cancellation, payment history, applicable payment entry and grouped download.                                                           |
| Stock            | Horizontal game/image, Cards subcategory and product selectors; text/TXT/CSV/XLSX imports with per-card USD cost/accepted-total preview; duplicate-safe expense; count removal/TXT and500 limit.      |
| Debts/Finance    | USD/CNY/EGP records; linked EGP collections enter EGP wallet once; currency-aware totals; generated journals protected.                                                                               |
| Reports/history  | USD cash profit without duplicate costs; cost/margin informational; real current wallets; old reports remain separate; schema3 encrypted backup includes new tables/media.                            |

The approved default for manual non-USD debts remains as documented in the design: native Finance records outside trading wallets. No automatic conversion or native-wallet mutation is implied by a manual debt.

## Release procedure and outstanding evidence

Implementation and release are separate. No production migration, deployment, commit or production data mutation was performed.

1. Prepare an isolated disposable SQL Server database with a name ending `_test`; set TEST_DATABASE_URL explicitly, different from DATABASE_URL. Run the clean rebuild, integration suites, populated-legacy upgrade, migration rerun, reconciliation/concurrency/failure-injection checks and metadata comparison. These require real SQL and are not covered by the service fakes.
2. Review the validation companion's Arabic/English, RTL/mobile, session-expiry, image and lost-response browser checks against a test instance. Browser smoke testing has not been performed in this environment.
3. Before release, stop old financial writers and obtain a consistent database backup/restore checkpoint. Apply `apps/api/sql/20261026-wallet-trading.sql` once in maintenance; do not run the empty-database rebuild against existing data. Publish API/generated bundle and web together, then refresh stale PWA clients.
4. Reconcile catalog native prices/selling prices and complete one-time opening holdings/EGP classifications without charging already-owned holdings again. Set the selling FX rate. New financial writes are intentionally blocked until opening setup.
5. After V2 financial writes, rollback requires a consistent database/application restore checkpoint or a forward fix; do not resume old writers against V2 data or delete journal rows.

Manual backup restore notes (no restore API exists): decrypt the export only in a controlled disposable environment; verify manifest schemaVersion3 and all rowCounts. Map logical CSV names using BackupService.TABLES and camelCase headers to SQL columns. Preserve IDs, operation hashes/results, timestamps, native decimals, source links, released pin links and reversal relationships. Pin CSV intentionally contains plaintext code instead of codeCipher/codeIv: re-encrypt and re-hash through PinCipher; do not insert plaintext into SQL pin fields. Preserve existing cipher settings for encrypted external-order codes. CSV spreadsheet escaping prefixes values beginning with `=`, `+`, `-` or `@`; a restore mapper must undo that export protection only when it was added. Restore seeded singleton/category records by replacement/merge, not duplicate insertion; honor FK dependency order and identity order numbers, load parent entries before their reversals, then validate all constraints. Restore attachment files and SQL game-image data, reconcile wallet caches to ledger sums, and verify order/debt/payment/cash relationships before switching any application to the restored DB. This procedure still requires a practiced disposable-DB restore before release.

## Final verification - 2026-10-26

| Check                           | Result                                                                                                                                                                 |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API `npm.cmd run test:unit`     | Exit0;58 tests passed,0 failed,0 skipped. Includes service/route/backup tests and Arabic encoding/placeholder checks.                                                  |
| API `npm.cmd run build`         | Exit0.                                                                                                                                                                 |
| Web `npm.cmd run build`         | Exit0; Vite/PWA output generated. Existing large-bundle warning remains.                                                                                               |
| Root `npm.cmd run lint`         | Exit0;0 errors,3 Fast Refresh warnings for shared exports in CatalogPicker/WalletPage.                                                                                 |
| Mirrored commerce/pricing files | Exact API/web content equality verified.                                                                                                                               |
| English/Arabic commerce         | 151 matching leaf keys; Arabic characters and interpolation regression tests pass.                                                                                     |
| Fresh independent code review   | Findings fixed and follow-up verified; no further important defect identified.                                                                                         |
| Generated API deployment bundle | Regenerated from successful API build with bundle-vercel.cjs; syntax check recorded after generation.                                                                  |
| SQL suites / migration          | Not executed against a DB: TEST_DATABASE_URL is absent. Earlier all-suite attempt failed at the explicit configuration guard; these are not passing integration tests. |
| Browser / disposable restore    | Not performed; validation companion remains the release checklist.                                                                                                     |

The source implementation covers the requested API/web behaviors. Financial SQL concurrency, populated upgrade/rerun/rollback, disposable backup restore and browser workflows still require release validation. No production state was changed.

- Final bundle regeneration and `node --check src/vercel-runtime.cjs`: both exit0.
- Scoped Prettier check: exit0. Source diff whitespace check excludes the generated bundle; the generated third-party comments contain trailing spaces and are retained as emitted by esbuild.
