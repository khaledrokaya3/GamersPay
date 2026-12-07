# Commerce displays and daily wallet records

Owner requests implementation of trimmed money, TopUp-only native purchases, Visa purchase labels, Codes wording, detailed daily wallet records/results, bot customer metadata and clearer compact order cards. Preserve the existing order-edit feature and current uncommitted work. No deployment, database reset or unrelated audit.

Confirmed daily rule: a wallet purchase of USD5 plus an order sold for USD20 costing USD2 gives USD13. This is a dedicated sales-result calculation (receipts minus full order costs minus wallet purchases), not the existing cash-profit metric. Recognize full order cost once at purchase/spend date; subsequent partial payments add receipts without charging the cost again. EGP shows native receipts and a separate USD equivalent using saved order rates. Conversion/investment transfers are displayed as movements, not another customer sale.

Later owner steering: preserve the manually changed styles in OrdersPage/OrderSummary; only currency labels may change there. Display CNY as Yuan/يوان while retaining CNY in contracts. Owner supplied the missing original audit text and explicitly requested checking/restoring F01–F12; follow `docs/ai/AUDIT_2026-10-28.md` for the recovered checklist. No new full-site audit, reset or deployment is implied.

## Work

- [x] Shared exact-decimal `formatAmount` in web `shared/lib/format.ts`, up to four decimal places with no trailing zeros; twelve for rates. Apply to monetary displays and initial numeric form values in mapped feature pages. Keep stored money/contracts/calculations unchanged. Update numeric display tests.
- [x] Catalog service/order quote/inventory import reject native-funded Codes. Catalog UI only offers points/CNY for TopUp; label USD purchase method Visa/فيزا. Preserve historic snapshots and require explicit corrections for invalid legacy categories. Tests cover create/patch/forged requests.
- [x] Change user-facing English Cards to Codes and Arabic بطاقات to أكواد, including navigation, stock actions and GearUp labels. Preserve internal enum/IDs/URLs.
- [x] Wallet entries accept bounded half-open day filters; include order/product/game/customer/payment/selling/cost details with bounded batch reads. Native wallet records also include payment/refund events with zero native units so collections on later days are visible. Daily summary reads every row for the day, independently of pagination/sign filter. Allocate mixed-asset order receipts exactly once by immutable original selling weights; never duplicate an order's receipt across its native wallets. Derive native cost changes from signed movements and original saved rates; procurement purchases from source-linked USD entries. EGP equivalents use each order's original rate or original paired-price basis. Existing accounting tables remain authoritative.
- [x] Wallet pages and EGP page gain day navigation, daily result/receipts/EGP equivalent cards and clear linked order summaries. Extract focused components where needed. Order cards show game/product, quantities, purchase cost, selling amount, received/debt and signed profit/loss in readable colored chips.
- [x] Bot ingestion/activity use normalized safe user/package metadata from verified source relationships, persist a bounded JSON snapshot and enrich legacy pages when optional bot DB is available. Never expose PINs or raw payloads. Add local additive metadata column to upgrade/fresh schema and backup coverage.
- [x] Focused red→green tests for displays, restrictions, metadata, date bounds, receipt allocation, partial payments, refunds/corrections/cancellation and actual UI components. Run API/web builds, bundle/syntax and related regression suites. Update AI docs and record limits.

## Ownership

Parent: shared formatter, global display integration/locales, wallet read model/routes/DTOs/UI, order-card component/list metadata, schema, docs and integrated verification. Agent `topup_purchase_rules`: catalog/order quote/inventory purchase restrictions + CatalogPage and tests. Agent `bot_activity_details`: bot helper/service/UI/tests, with migration/locale definitions supplied to parent. Agents do not edit the parent's shared files or each other's scope.

## Ledger

- 2026-10-29: User explicitly requested these changes. Asked and confirmed USD13 result, full cost first for partial payments (USD10 received minus USD2 cost = USD8), native EGP plus saved-rate USD equivalent. Implementation uses existing React/Fastify/SQL patterns. Preserve stored precision and all historical financial writes.

- 2026-10-29: Owner supplied original F01-F12 audit. Restored missing auth, bill, stock replay, investment retry/calendar cutoff and returned-cost fixes; retained existing invoice-cent margin repair. Added fresh EGP-only schema parity SQL and regression report. Owner order layouts retained; only visible CNY labels changed there.
- Verification so far: full unit 195/195, focused order-edit 23/23, bill/stock SQL 11/11, fresh-schema/margin SQL 3/3; API/web builds and API runtime bundle syntax passed. This earlier checkpoint is superseded by the final SQL result below.

- Final SQL: combined order/wallet31/31, recovered bill/stock11/11 and schema+conversion4/4 (46 tests including suite parents), all unskipped. Original correction revision regressions observed RED then GREEN. Preserved EGP conversion USD details with a dedicated RED/GREEN SQL regression.
- Final limits: no live migration/reset/deployment/commit or interactive browser certification. Full root lint still sees11 existing errors in the owner browser harness; app lint excluding that file is clean apart from3 existing warnings.
