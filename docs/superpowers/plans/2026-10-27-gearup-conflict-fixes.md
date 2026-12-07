# GearUp conflict fixes

Authorized by the owner: fix all findings from the 2026-10-27 review.

## Binding behavior

- Only customer deposits create bot income; purchases remain informational.
- Preserve every enabled import interval through its closing outbox watermark. Stop prevents collecting later activity, not finishing already eligible activity. Reconcile only drains eligible intervals, never history.
- Admin synchronization and recovery run independently of customer Start/Stop, every five minutes. Serialize scans and keep retries idempotent.
- The bot database owns package names, independent USD/EGP prices and PIN availability. Website writes use the bot's transaction-owned application lock and operation/outbox contracts. Version-check package updates.
- Website soft deletion deactivates the bot package and archives its MoneyTracker mirror, retaining all references. Explicit re-enabling through either admin restores the mirror.
- Shared manual sales claim bot PINs, preserve encrypted delivery snapshots locally, and restore only the same MoneyTracker-owned claims on cancellation. Local snapshot PINs can never become independent sellable inventory.
- Two databases cannot share a transaction. Persist claim/restore intents, serialize order creation/recovery, and retry compensation without making uncertain stock available.
- Server-only `BOT_GEARUP_PIN_ENCRYPTION_KEY` must equal the bot's `GEARUP_PIN_ENCRYPTION_KEY` for compatible PIN encryption, hashing and delivery. Never place it in the browser or operation results. No hosted database deployment is part of this task.

## Tasks

1. Correct financial posting, durable import windows, safe reconciliation and always-on single-flight scheduling. Add migration and regressions, including existing erroneous purchase journals.
2. Add shared package create/edit/active/archive operations with request hashes, version checks, bot application lock and admin events. Mirror immediately and on replay. Correct ADO boolean parsing.
3. Add bot-compatible server cipher, shared import/removal/claim/restore operations and durable manual-order recovery; wire order quotes, creation, cancellation and block independent GearUp inventory.
4. Expose package lifecycle and shared stock controls in the website; preserve operation IDs on retries and display stale-version errors. Use independent EGP prices for GearUp manual orders.
5. Run focused regressions, full API units, builds, lint, disposable SQL migration/concurrency checks; regenerate runtime and review the combined implementation. Update AI architecture/index/changelog with deployment/configuration steps.

## Execution record

- Existing working tree contains the owner's in-progress implementation. Preserve it and edit the authorized workspace; no reset, unrelated refactor, commit or deployment.
- Review already established the root causes. Existing approved integration requirements and the explicit fix instruction authorize implementing these corrections without another design approval cycle.
- Implemented deposit-only postings, durable import windows, shared package lifecycle/version checks, stock operations and manual order compensation. Independent review prompted regressions for stale recovery identities, large claim SQL parameter batches, historical archive replay, cancellation with missing bot configuration and scan-duration throttling.
- Final review also found stale catalog snapshots and SQL UUID casing during failed-order compensation. Mirror links now persist the last bot package version and reject older snapshots while locked; recovery compares normalized order UUIDs. Both have focused service regressions.
- Owner edits made during verification were retained. Their new generic bot ownership toggle conflicted with the fixed GearUp package mapping; ownership is now limited to that permanent Cards/USD section in the API, migration and schema. Other sections retain their website stock. Corrected native-wallet checks to keep already-purchased stock selectable, restored Arabic stock labels/counts, overlaid live bot counts in order selection, and kept current wallet loading/errors/balances independent of report dates without changing the new layout.

## Deployment and validation

1. Stop MoneyTracker API workers. Back up both databases separately.
2. In the **MoneyTracker database**, apply missing existing migrations, then `apps/api/sql/20261027-bot-import-windows.sql`, `apps/api/sql/20261027-gearup-shared-stock.sql`, and `apps/api/sql/20261028-gearup-subcategory-ownership.sql`, in that order. Reapply the shared-stock/ownership migrations if an earlier development copy was used: their additive version/scope checks are idempotent. Clean installs use `docs/DATABASE_SCHEMA.sql`. The correction script appends reversals for the known erroneous generated purchase income only; it preserves deposits and manual journals.
3. Keep the existing bot-agent schema/atomic services installed. These new migrations do not run against the bot database and require no further bot code edits. Package/stock website operations use the same SQL transaction application lock and durable operation/outbox contracts as the bot.
4. Configure API-only `BOT_DATABASE_URL`, `BOT_SYNC_TOKEN`, and `BOT_GEARUP_PIN_ENCRYPTION_KEY` (the exact value already used by the bot's `GEARUP_PIN_ENCRYPTION_KEY`). The key is required for manual card delivery/import/removal, never for browser configuration. Missing connectivity leaves cancellation restores durably queued; it must not create local available stock.
5. Deploy the rebuilt API/runtime and web. Long-lived API processes scan at startup and every five minutes; serverless hosting needs an external scheduler calling `/api/bot/sync` with `X-Bot-Sync-Token`. More frequent external callbacks are safely throttled. Check admin sync health before enabling customer importing; the bot ready marker is an operator deployment step.
6. Smoke check create/edit/disable/archive/restore from Games, shared TXT import/removal, manual USD/EGP sale and cancellation, bot customer purchase and deposit activity, and Stop/restart around unprocessed events.

Previously stopped intervals from the broken implementation have no reliable end watermarks. The migration preserves known cursors; it does not guess which historical deposits were intentionally excluded. Legacy independent GearUp stock is retained as removed stock for reconciliation, not repurchased or uploaded automatically. Unknown historical acquisition costs remain unknown.

The optional Windows SQL suite runs only with `RUN_LOCALDB_BOT_TESTS=1 npm run test:bot:localdb` from `apps/api`. It creates guarded disposable LocalDB databases using integrated authentication, then removes them; it never reads hosted connection strings.

## Final verification, 2026-10-27

- Full `apps/api` unit command: **114 passed**, including real-component server rendering of the stock picker and independent dashboard wallets. Both API and web dependencies are required. The new selection/ownership regressions were observed failing before their fixes; the dashboard period regression also failed when the faulty period guard was temporarily restored, then passed with the correction.
- Disposable LocalDB suite: **8 passed** (seven behavior checks plus the parent). Verified migration replay and purchase-income correction, package retry/version/archive behavior, once-only import expense/activation, manual EGP sales/cancellation/resale, failed-save compensation, competing customer/manual claims, and closed enabled import windows. The bridge now returns uppercase SQL UUIDs, matching the production driver's behavior. Both generated test databases were removed by the suite.
- API and web production builds passed; API `vercel-runtime.cjs` regenerated successfully.
- Root lint: **zero errors**, three existing Fast Refresh warnings. Web build retains its bundle-size advisory. `git diff --check` passed.
- Independent review of the current source found no remaining Important/Critical issues in scope. Initial verification attempts ran out of local memory; the final reruns above passed after memory was freed and checks were constrained.
- No hosted database was accessed or changed. Browser interaction and deployed bot/database smoke checks remain release steps; server rendering and disposable SQL checks do not replace them.
