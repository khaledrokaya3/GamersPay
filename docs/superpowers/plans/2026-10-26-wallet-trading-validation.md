# Wallet trading validation and release checklist

Companion to [implementation plan](2026-10-26-wallet-trading.md) and [design](../specs/2026-10-26-wallet-trading-design.md). This is a future executor checklist; no implementation tests have been run in the planning session.

## Numerical acceptance cases

All cases use clean test fixtures unless a sequence is specified. Compare persisted decimal strings, not rounded browser text.

| ID  | Inputs/actions                                             | Expected                                                                                                              |
| --- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| A1  | Buy5,000 Huawei for100USD                                  | balance5000; rate.020000000000; one expense100; cash profit-100                                                       |
| A2  | After A1, sell200 points for5USD                           | balance4800; cost4; margin1; income5; cash profit-95, no expense4                                                     |
| A3  | Cancel A2                                                  | balance5000; purchase expense100 retained; income5 reversed once; cash profit-100                                     |
| A4  | Hold1000 points at.01, buy1000 for20USD                    | balance2000; all remaining valued40 at.02; past order costs unchanged                                                 |
| A5  | Buy700CNY for100USD, consume28CNY, paid5USD                | rate.142857142857; balance672; informational cost4; full receipt5; no sale cost expense                               |
| A6  | External USD card cost4, sale5USD fully paid               | expense4/income5, cash profit1; optional codes absent allowed                                                         |
| A7  | Import10 pins at4USD; sell one for5USD                     | import expense40 once; sale income5; cash profit-35; cost/margin info4/1                                              |
| A8  | Import2 valid + duplicate/invalid rows at4USD              | exactly2 pins, expense8; identical operation retry has no additional charge                                           |
| A9  | EGP sale total5000, paid2500                               | EGP balance2500; debt2500EGP; no USD receipt income                                                                   |
| A10 | Collect A9 debt from Debts page                            | EGP balance5000; exactly one extra receipt/payment pair; orderCompleted; no USD income                                |
| A11 | EGP balance10640, convert200USD at53.2                     | EGP0; USD income200 once; selling rate unchanged                                                                      |
| A12 | Conversion contains A5320/B5320 EGP ->200USD; cancelA      | correction EGP+5320 then receipt-5320; USD income correction-100; B effective income100; final EGP0                   |
| A13 | Sell/cancel/resell same stock pin; replay old cancel       | one active link owned by new order; new order pin staysSold; historical links preserved                               |
| A14 | Change sell/native/global rate between preview/save        | 409 PRICE_CHANGED/new quote; no order, unit or cash mutation                                                          |
| A15 | Fully paid anonymous versus partial anonymous              | first succeeds without contact; second rejects before writes                                                          |
| A16 | Two receipt commands exceed same debt remainder            | one consistent committed payment sequence; no overpayment, no duplicate income, all rows reconcile                    |
| A17 | USD receipts arrive after invoice date                     | profit belongs to receipt date; direct USD purchase expense belongs to actual recorded purchase event                 |
| A18 | Convert fraction spanning3 lots                            | saved EGP shares sum to debit, USD shares sum to receipt; reversing any lot uses saved shares with no new FX rounding |
| A19 | Wallet purchase/spend rolled back by simulated SQL failure | no partial operation/entry/transaction/balance change                                                                 |
| A20 | Legacy partly paid invoice collected after cutover         | one cashflow receipt, profit_eligible=false; legacy accrued revenue not recognized twice                              |
| A21 | Open existing5000 points at.02 and capital10640EGP         | no expense; units usable; converting capital EGP to200USD adds cashflow200, no new profit                             |
| A22 | V2 purchase/payment date before cutover                    | validation error; no new event silently omitted from new reports                                                      |
| A23 | Manual USD expense7 + paid bill3 after cutover             | USD expenses10 in new report; retrying bill payment adds no duplicate expense                                         |

## Backend and data checks

- [ ] Empty rebuild and upgrade yield matching tables, indexes, checks, foreign keys and defaults. Applying migration twice changes nothing on second run.
- [ ] Legacy names, amounts, encrypted codes, order numbers/payment records survive. No fabricated wallet balance/rate/history from dashboard placeholders.
- [ ] One-time openings support explicit zero or reconciled existing quantities/rates. EGP capital/sales classification persists through mixed conversions; setup retry is safe and second distinct setup rejects.
- [ ] Legacy normal cancellation retains explicitly documented retrospective legacy-report behavior, preserves payment/debt history, and reverses post-cutover receipt entries only for cashflow. V2 cancellations alone guarantee date-local profit corrections.
- [ ] Conflicting legacy pin ownership/active debts fail preflight, without partial DDL/backfill. Returned/cancelled historical pin links release safely.
- [ ] For each wallet: cached balance equals sum of signed entries; no negative balance; current rate matches latest committed procurement purchase, unaffected by spending/cancellation.
- [ ] For each order: paid_amount equals net effective receipts; linked debt remaining/status agrees with later effective payments; cancelled orders/debts cannot receive new payments.
- [ ] For each conversion: original EGP/allocated EGP equal; allocation USD shares sum exactly to original USD amount; net corrections leave unrelated orders untouched.
- [ ] Every generated cash entry has operation/effect/source identity; every reversal identifies one original or one saved split allocation; no duplicate active reversal. Native consumption never has a second USD expense.
- [ ] Finance generic patch/void rejects generated transactions; linked debt financial fields reject patch; all route variants enforce currency/source/customer validation.
- [ ] Concurrent same-operation replay returns one identity. Same ID/changed payload409. HTTP timeout after commit can retry unchanged operation/payload safely.
- [ ] Cancel/payment/conversion races serialize in documented lock order. Injected failures at each effect boundary roll the whole command back.
- [ ] Large imports and detail/report operations stay under SQL parameter limits and preserve DB pagination; reports do not decrypt inventory codes.
- [ ] New images survive API restart/build, are absent from tree payload, require auth, reject spoofed/oversized/unsafe formats, and preserve old image on failed replacement.
- [ ] Backups include every new table, images and manifest version3; PIN secrecy/encrypted archive behavior stays intact. Manual test restore preserves links/costs/balances.

## Browser regression checks

- [ ] Catalog: game-only photo, subcategory kind/asset, native/USD prices, missing configuration, active/archive guards.
- [ ] Orders: staged selectors, quantity/source, automatic quote, paid default/anonymous, partial named customer, USD/EGP debts, optional external codes, TopUp without download.
- [ ] Instant order links still work. Empty download/fetch failure never repeats the saved order. Stale quote requires deliberate review/save.
- [ ] Details: no selection/refund/partial return controls; filtered whole TXT download/pagination/payment/cancel work; legacy refund history is readable.
- [ ] Stock: game image/name slider, Cards-only subcategory slider, product slider, correct reset/deep links, text/TXT import/cost, count-removal modal and export.
- [ ] Huawei/Yuan: actual zero/unconfigured/loading/error states, purchase rate replacement, signed paginated history, spend/cancel order links.
- [ ] EGP: selling rate change has no balance effect; conversion uses actual rate/amount, insufficient funds reject; automatic cancellation correction shows original/effective conversion amounts.
- [ ] Finance/contacts/order list: explicit currencies, currency-grouped/filterable totals, native debt receipt amounts, immutable generated entries, no cross-currency sorting illusion.
- [ ] Dashboard: zero remains zero, no fake50000/12800/18500 or fallback percentage; USD profit labels, actual wallets, USD-only converter, true daily cash profit, no invented Savings/Visa balances.
- [ ] Change period: current wallet does not become historical period income. Cross-cutover range labels legacy/new report segments separately.
- [ ] Arabic RTL/English, narrow phone widths, horizontal keyboard navigation, accessible image fallbacks and confirmation labels.
- [ ] Logout/session expiry clears wallet/order/report state; image routes never expose unauthenticated content. No localStorage balances.

## Commands and evidence

Run from repo root after the executor adds the planned scripts. Integration tests require an explicitly isolated TEST_DATABASE_URL; never print it or reuse the production DB.

```powershell
npm.cmd --prefix apps/api run test:unit
npm.cmd --prefix apps/api run test:integration
npm.cmd --prefix apps/api run build
npm.cmd --prefix apps/web run build
npm.cmd run lint
```

Then from `apps/api`, run `node scripts/bundle-vercel.cjs` and smoke-test deployment entry against test configuration. Use scoped local Prettier checks on changed files. Record command/exit result and unresolved baseline failures; skipped DB/browser checks are not passes.

## Production cutover checklist

- [ ] Owner confirmed keeping old reports/new rules at rollout. Review remaining manual non-USD debt wallet scope, exact opening classifications and hierarchy/rounding assumptions.
- [ ] Reconciled catalog prices, legacy ownership/debts and required opening balances; zero/unconfigured initial values intentional.
- [ ] Consistent encrypted backup and tested manual restore; maintenance window, migration version and rollback checkpoint recorded.
- [ ] Apply reviewed migration, verify reconciliation, release API/generated bundle and web together, refresh stale PWA clients; confirm old API writers are inactive.
- [ ] Test a small reviewed transaction/cancellation only if authorized for production; reconcile all effects afterward.
- [ ] Once V2 writes exist, use forward fixes/consistent restore; do not downgrade old writers or delete financial rows to hide a mismatch.
