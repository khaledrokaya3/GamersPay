# Order money editing — approved design

Owner approved implementation on2026-10-29 after reviewing the full design in this conversation. This file restores that decision record after the workspace changed during an interruption. Preserve the current checkout and do not resume the stopped broad audit.

- Top-ups edit native procurement totals and invoice; cards edit invoice only. Preserve quantities, products, codes, currencies, original valuation and selling rates.
- Fully paid orders increasing price can collect the difference or create a named linked debt. Already unpaid orders disable the paid-difference checkbox and retain existing payments. Reducing invoice to paid settles the debt.
- Below-paid invoice requires separate refund confirmation; record the excess as a new expense in sale currency and reduce effective retained payment. Do not create customer credit.
- EGP refunds debit EGP even below zero. Preserve earlier conversions and investment positions/reservations. Future conversion/funding remains limited by actual cash and refund-aware receipt lots. Points/yuan remain nonnegative.
- Append corrections today, preserving original payments/journals. Keep current order/line projections, effective payments, Finance, Contacts, Reports and debt principal/status consistent. Cancellation after edits must reverse the effective order once without duplicate refunds or native restoration.
- Use the same order identity, an atomic SQL transaction, stable operation IDs, a state token for stale edits, durable before/after history and positive refund allocations against original payment IDs (latest first). No journal rewrites or cancel/recreate.
- Add Edit to history/detail and reuse one modal, server preview, frozen uncertain commands, translated labels and cache invalidation. Show exact payment/debt/refund/wallet effects before Save.
- Allow zero invoice/cost; require refund confirmation when reducing retained cash to zero. Reject negative/invalid values, unavailable native funding, card cost changes, cancelled/returned/unsupported legacy states. Native costs are line totals, Huawei whole points, CNY/USD four decimals, customer money two decimals.
- Keep existing cancellation restrictions around invested receipts. Editing a refund is the explicit negative-EGP exception; edit never rewrites old FX or investments.

Proposed storage: `order_adjustments` (order/operation/actor/date and before/after snapshots), `order_payment_refunds` (adjustment/payment/positive amount). Change wallet balance check to `asset=N'EGP' OR balance>=0`. Include fresh schema, idempotent upgrade, encrypted backup and test cleanup.

Effective payment is original payment minus allocated refunds. Debt principal is invoice minus effective payments not linked to debt payments; effective linked payments then determine the remaining debt. Keep edit refunds separate from legacy item-return `refunded_amount` so discounts are not counted twice. EGP lot availability subtracts refunds while committed FX/reservations remain unchanged.

Implementation files: order service/settlement/routes; new order-adjustments helper; mirrored commerce contracts; wallet service/investment funding; Finance/Reports/Contacts; backup; fresh schema and new migration; shared OrderEditModal/history/detail/wallet labels/locales; targeted tests and AI docs. Existing frameworks and financial operation patterns remain.

Required cases: paid100→120 checked/unchecked; invoice100 paid40→120/60/40/30; paid100→80 refund; cost200→250/150 points; USD cost4→6/3; saved rates; several debt payments/refunds; zero/no-op; replay/changed payload/stale preview; simultaneous edit/payment/cancel; converted/invested EGP refunds with cash0→−200 then new300→100; investment return after refund; edit-then-cancel; schema/backup parity. Run focused feature checks only, not the earlier broad audit.
