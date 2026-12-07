# Advanced Financial Calculation & Ledger Integrity Audit Report

**MoneyTracker Core, Web & Multi-Currency Ledger Audit**  
**Date:** 2026-11-03  
**Status:** Comprehensive End-to-End Audit Completed — Critical, High & Architectural Gaps Identified  
**Target:** Fastify API Services, Database Transactions, React UI Pages & Financial Contract Schemas

---

## Executive Summary

An advanced, end-to-end financial calculation audit was conducted across the entire MoneyTracker platform. The inspection thoroughly audited every money movement scenario across the system, including:

1. **Entry Point & Go Live Logic** (Entry Mode drafts, balance cutovers, pre-owned inventory, opening debts, bot watermark reconciliation, zero-profit invariant).
2. **Debts Lifecycle** (Manual USD/EGP/CNY debt creation, debt payments, order-linked debts, cancellations, archiving, and write-offs).
3. **Order Money Adjustments** (Price increases, price decreases, excess refunds, top-up cost adjustments, and proportional line splits).
4. **Order Cancellations** (Stock pin restoration, native wallet reversals, EGP receipt reversals, FX conversion correction rollbacks, and investment reservation guards).
5. **Inventory / Stock Management** (Batch imports, pin encryption/hashing, batch reversion, manual and count-based removals, and stock restorations).
6. **Currency Conversions** (FIFO lot allocation, remainder conservation, and income-eligibility USD splitting).
7. **Investments Lifecycle** (Funding reservations, daily yield accruals, earning cap cutoffs, partial and full sales, gold price synchronization, and loss handling).
8. **Bot Integration** (Watermark event sync, unspent customer deposit liabilities, and codes sales revenue vs cost).

### Key Audit Verdict

The core arithmetic primitives (`Decimal.js` with 40-digit precision) completely eliminate binary floating-point drift. However, the audit identified **12 distinct accounting defects, code crashes, cross-currency omissions, and metric divergences**, ranging from a SQL runtime crash in `revertBatch` to critical profit distortions where loans are counted as losses and borrowings are counted as pure profit.

---

## Part 1: Core Architectural & Accounting Models

MoneyTracker operates across three currencies (**USD**, **EGP**, and **CNY**) plus one virtual unit asset (**HUAWEI** Points).

### 1. Arithmetic Primitives (`apps/api/src/shared/money.ts`)

- **Precision:** `Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP })`
- **Storage boundary:** `MONEY_STORAGE_SCALE` = 4 decimal places (`toStorageString` via `.toFixed(4)`)
- **Display boundary:** `MONEY_DISPLAY_SCALE` = 2 or 4 decimal places with trailing zero trimming (`formatAmount`)
- **Validation:** String-only inputs parsed via regex `/^-?\d+(\.\d+)?$/`; binary floating-point numbers are rejected.

### 2. Multi-Currency Conventions

| Asset / Currency | Storage Type           | Rate Convention                     | Conversion Rule to USD                                                         |
| :--------------- | :--------------------- | :---------------------------------- | :----------------------------------------------------------------------------- |
| **USD**          | DECIMAL(18, 4)         | Base reporting currency             | 1.0000                                                                         |
| **EGP**          | DECIMAL(18, 4)         | `egp_per_usd` (Exchange rate)       | Divide EGP by rate: $\text{USD} = \frac{\text{EGP}}{\text{egpPerUsd}}$         |
| **CNY**          | DECIMAL(18, 4)         | `usd_per_unit` (USD cost per Yuan)  | Multiply CNY by rate: $\text{USD} = \text{CNY} \times \text{usdPerUnit}$       |
| **HUAWEI**       | DECIMAL(18, 4) (Whole) | `usd_per_unit` (USD cost per Point) | Multiply Points by rate: $\text{USD} = \text{Points} \times \text{usdPerUnit}$ |

---

## Part 2: Detailed Lifecycle Scenarios Audit

### Section A: Entry Mode & Go Live Logic

| Scenario                                 | Mechanism                                                                                                                                                                                                          | Verification Finding                                                   | Accuracy Status |
| :--------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------- | :-------------- |
| **A1. Zero-Profit Invariant at Cutover** | Hardcoded `openingProfitUsd = '0.0000'` in preview and audit snapshot; opening USD cash inserted with `profitEligible = false`.                                                                                    | Pre-go-live assets do not create profit.                               | ✅ **ACCURATE** |
| **A2. Pre-owned Stock Cost Basis**       | Draft pins inserted into `dbo.pins` with `cost_price` preserved and `purchase_batch_id = NULL`. No purchase cash entry is created.                                                                                 | Opening stock does not penalize go-live profit.                        | ✅ **ACCURATE** |
| **A3. Opening Debts Conservation**       | Debts inserted with `is_opening = 1`. If `paidAmount > 0`, inserted into `debt_payments` with note `'Opening partial repayment'` with no wallet/cash movement.                                                     | Opening debts conserve net worth without artificial cash creation.     | ✅ **ACCURATE** |
| **A4. Opening Investments Net-Zero**     | For each draft investment, two wallet entries are inserted: `Opening` (+amount) and `InvestmentFunding` (-amount), resulting in net 0 wallet impact. Lot reservation created in `dbo.investment_egp_reservations`. | Liquid EGP wallet balance is not falsely inflated.                     | ✅ **ACCURATE** |
| **A5. Bot Watermark & Balance Match**    | Strict Decimal equality check between entered bot deposits and live bot user balances or event sums: `!actualUsd.equals(enteredBotUsd) \|\| !actualEgp.equals(enteredBotEgp)`.                                     | Prevents unbacked balance entry or lost funds across the bot boundary. | ✅ **ACCURATE** |
| **A6. Pre-Cutover Date Protection**      | All post-go-live financial endpoints reject dates preceding `bookkeeping_state.cutover_at`.                                                                                                                        | Historical ledger timeline is immutable.                               | ✅ **ACCURATE** |

---

### Section B: Debts Scenarios (Add, Cancel, Archive, Write Off, Pay, Edit)

| Scenario                                  | Mechanism                                                                                                                             | Verification Finding                                                                                                                                                                 | Accuracy Status   |
| :---------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------- |
| **B1. Manual USD Debt (Lent)**            | `createDebt` calls `insertDebtTransaction` with `type = 'expense'`, `currency = 'USD'`, and `profitEligible = true`.                  | **CRITICAL GAP 1**: Lending $500 shows as a **$500 loss** on the dashboard. Principal lending is an asset swap, not an expense.                                                      | 🔴 **DEFECTIVE**  |
| **B2. Manual USD Debt (Borrowed)**        | `createDebt` calls `insertDebtTransaction` with `type = 'income'`, `currency = 'USD'`, and `profitEligible = true`.                   | **CRITICAL GAP 1**: Borrowing $1,000 shows as a **$1,000 profit** on the dashboard. Borrowing is a liability, not income.                                                            | 🔴 **DEFECTIVE**  |
| **B3. Manual Non-USD Debt (EGP / CNY)**   | `createDebt` inserts into `debts` and `transactions` (`profitEligible = false`), but **never calls `dbo.wallets`**.                   | **CRITICAL GAP 10**: Lending 10,000 EGP or 1,000 CNY does not deduct the wallet! Money is duplicated in wallet and debt. Repayments do not credit wallet.                            | 🔴 **DEFECTIVE**  |
| **B4. Total Capital Net Worth Formula**   | `capitalSummary` reads debts using `this.debtReport(debts)` and sums `byCurrency.USD.lent` and `borrowed`.                            | **HIGH GAP 3**: EGP and CNY debts are completely excluded from Total Capital. Lending 100,000 EGP drops Total Capital by ~$2,000 USD.                                                | 🔴 **DEFECTIVE**  |
| **B5. Order-Linked Debt Creation**        | In `orders.service.ts`, if `debtAmount > 0`, inserts debt row with `direction = 'Lent'`, `status = 'Open'`, and `order_id = orderId`. | Receivables for unpaid customer orders correctly tracked.                                                                                                                            | ✅ **ACCURATE**   |
| **B6. Order-Linked Debt Repayment**       | When payment is received on an order-linked debt, `finance.service.ts` delegates to `recordOrderReceipt(tx, wallets, ...)`.           | Correctly reduces debt, updates order `paid_amount`, and posts receipt to cash/wallet.                                                                                               | ✅ **ACCURATE**   |
| **B7. Debt Status on Order Edit**         | `reconcileDebt` recalculates `principal = max(0, totalSellPrice - unlinked_payments)` and `remaining = principal - debt_payments`.    | Accurately adjusts debt principal when order price is modified.                                                                                                                      | ✅ **ACCURATE**   |
| **B8. Linked Debt on Order Cancellation** | When an order is cancelled, executes `UPDATE debts SET status = 'Cancelled', cancelled_at = @now WHERE order_id = @id`.               | Linked debt is cancelled automatically when order is cancelled.                                                                                                                      | ✅ **ACCURATE**   |
| **B9. Manual Debt Write-Off**             | `writeOff()` sets `status = 'WrittenOff'`.                                                                                            | Removes debt from active open list, but records no bad-debt P&L loss entry.                                                                                                          | 🟡 **INCOMPLETE** |
| **B10. Edit Debt with Recorded Payments** | `updateDebt` blocks changes to `principal`, `direction`, `currency`, or `date` if `paymentCount > 0`.                                 | Protects payment audit trail from retroactive tampering.                                                                                                                             | ✅ **ACCURATE**   |
| **B11. Manual Debt Deletion / Archive**   | FinancePage.tsx 'Remove' calls rchiveDebt(id) which executes UPDATE debts SET archived_at = SYSUTCDATETIME().                         | **CRITICAL GAP 13**: Leaves original principal transaction and ALL payment transactions active in dbo.transactions! Expense and income persist forever with no ability to void them. | 🔴 **DEFECTIVE**  |

---

### Section C: Order Money Adjustments & Refunds

| Scenario                                  | Mechanism                                                                                                                                                               | Verification Finding                                                 | Accuracy Status |
| :---------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------- | :-------------- |
| **C1. Price Increase (Completed Order)**  | `calculateOrderEdit` allows payment of difference if `paidDifference = true`. Calls `recordOrderReceipt` to collect funds.                                              | Collects additional cash and records receipt in cash/wallet.         | ✅ **ACCURATE** |
| **C2. Price Increase (Unpaid / Partial)** | If not collecting difference, `reconcileDebt` creates or expands customer debt for the difference.                                                                      | Debt receivable expanded without cash entry.                         | ✅ **ACCURATE** |
| **C3. Price Decrease (Excess Refunded)**  | `calculateOrderEdit` computes `refund = max(0, paid - total)`. Inserts into `dbo.order_payment_refunds`, posts cash expense (USD) or debits EGP wallet (`OrderRefund`). | Deducts wallet/cash and records refund against original payment IDs. | ✅ **ACCURATE** |
| **C4. Top-up Line Cost Correction**       | Cost deltas calculated per line. For USD, cash entry posted (`OrderCostAdjustment`). For HUAWEI/CNY, native units debited/credited in `dbo.wallets`.                    | Adjusts native wallets or USD cash to match corrected cost.          | ✅ **ACCURATE** |
| **C5. Proportional Order Line Split**     | Line selling prices and USD list prices redistributed using `proportional()` with exact remainder absorption.                                                           | Sum of line selling prices exactly matches order total sell price.   | ✅ **ACCURATE** |
| **C6. Cairo Day Guard on Edits**          | `orderAdjustmentDate` enforces that order edits must be timestamped on the current Cairo calendar day.                                                                  | Prevents retroactive distortion of closed accounting periods.        | ✅ **ACCURATE** |

---

### Section D: Order Cancellation Scenarios

| Scenario                                                   | Mechanism                                                                                                                                                                                      | Verification Finding                                               | Accuracy Status |
| :--------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------- | :-------------- |
| **D1. Physical Pin Restoration**                           | Sets `status = (was_returned ? 'Returned' : 'InStock')`, `sold_at = NULL`, `sold_order_id = NULL`.                                                                                             | Cards immediately returned to active stock inventory.              | ✅ **ACCURATE** |
| **D2. Native Wallet Spends Restoration**                   | `reverseOrderMovements` restores HUAWEI and CNY debits to wallet balance; inserts `OrderReversal` wallet entries.                                                                              | Points and yuan spent are credited back to wallet.                 | ✅ **ACCURATE** |
| **D3. Cash Entries Reversal**                              | `orders.service.ts` finds all cash entries (`OrderReceipt`, `OrderPurchase`, `OrderCostAdjustment`, `OrderRefund`) and calls `reverseCashEntry`.                                               | Correctly reverses all USD cash entries associated with the order. | ✅ **ACCURATE** |
| **D4. EGP Receipt & Allocated Conversion Reversal**        | `reverseOrderMovements` detects if EGP receipt was converted to USD. Unwinds `egp_allocations`, adds EGP back to wallet, posts USD expense to reverse converted income, then reverses receipt. | Multi-tier conversion reversal preserves exact lot integrity.      | ✅ **ACCURATE** |
| **D5. Cancellation of Orders with Confirmed Edit Refunds** | `reverseOrderMovements` checks `dbo.wallet_entries WHERE kind = 'OrderRefund'`. Reverses only the net retained payment ($p_{\text{net}} = p_{\text{orig}} - r$).                               | Prevents double-debiting refunded amounts.                         | ✅ **ACCURATE** |
| **D6. Guard Against Cancelling Invested Receipts**         | Checks `dbo.investment_egp_reservations` for `receipt_entry_id = @id AND reserved_egp > 0`. Throws 409 conflict if found.                                                                      | Blocks order cancellation if receipt funds active investments.     | ✅ **ACCURATE** |

---

### Section E: Add Stock & Remove Stock Scenarios

| Scenario                                              | Mechanism                                                                                                    | Verification Finding                                                                                                   | Accuracy Status        |
| :---------------------------------------------------- | :----------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------- | :--------------------- |
| **E1. Card Import & Cash Expensing**                  | `importPins` inserts pins into `dbo.pins` and posts `expense.stock` cash entry with `profitEligible = true`. | Cash basis expense recorded immediately upon purchase.                                                                 | ⚠️ **TIMING CONFLICT** |
| **E2. Revert Stock Batch (`revertBatch`)**            | `revertBatch()` attempts to execute: `DELETE FROM cash_journal WHERE id = @transactionId`.                   | **CRITICAL BUG 11**: Crashes with SQL error `Invalid object name 'cash_journal'`. Table name is `dbo.transactions`.    | 💥 **RUNTIME CRASH**   |
| **E3. Stock Card Removal (Manual or by Count)**       | Sets `status = 'Removed'`, `removed_at = SYSUTCDATETIME()`.                                                  | **GAP 12**: Stock valuation drops in `capitalSummary`, but **no inventory write-off transaction or loss** is recorded. | 🟡 **UNTRACKED LOSS**  |
| **E4. Restoring Removed Cards (`restoreRemoved`)**    | Hashes codes, updates `status = 'InStock'`, `removed_at = NULL`, and optionally updates `cost_price`.        | Cards restored to inventory; updated cost price used in future sales.                                                  | ✅ **ACCURATE**        |
| **E5. Bot Stock Ingestion (`bot_inventory_batches`)** | Inserts batch with `accepted_count` and `unit_cost_usd`.                                                     | Tracks bot pin inventory cost basis.                                                                                   | ✅ **ACCURATE**        |

---

### Section F: Currency Conversions (EGP -> USD)

| Scenario                                 | Mechanism                                                                                                                                                       | Verification Finding                                                    | Accuracy Status |
| :--------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------- | :-------------- |
| **F1. FIFO Lot Allocation**              | `allocateConversionLots` consumes lots in FIFO order by `created_at`.                                                                                           | Strictly follows First-In, First-Out lot queue.                         | ✅ **ACCURATE** |
| **F2. Remainder Conservation**           | In `allocateConversionLots`, USD credited is rounded to 4dp per lot, with remainder assigned to the final lot: $u_{\text{last}} = u_{\text{total}} - \sum u_i$. | Zero fractional penny leakage during conversions.                       | ✅ **ACCURATE** |
| **F3. Income-Eligible vs Capital Split** | Splits converted USD into profit-eligible cash entry (from customer receipts & investment profits) and non-eligible cash entry (from opening capital).          | Only genuine trading/investment profits flow into dashboard net profit. | ✅ **ACCURATE** |

---

### Section G: Investments Money Lifecycle

| Scenario                                           | Mechanism                                                                                                                                                           | Verification Finding                                                                                          | Accuracy Status      |
| :------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------ | :------------------- |
| **G1. Investment Funding & Lot Reservation**       | `fundInvestment` reserves unallocated EGP lots via `dbo.investment_egp_reservations` and debits EGP wallet.                                                         | Locks source lots from being converted while invested.                                                        | ✅ **ACCURATE**      |
| **G2. Daily Yield Accrual & Earning Cap**          | `calculateInvestmentAccrual` credits returns and clips at `earningCap`. Flips status to `'Completed'` when cap reached.                                             | Prevents over-accruing beyond agreed cap.                                                                     | ✅ **ACCURATE**      |
| **G3. Investment Sale at a Gain**                  | Returned principal unreserves lots; net gain creates new lot in `dbo.wallet_entries` with `kind = 'InvestmentProfit'` and `income_eligible = 1`.                    | Gain becomes eligible for cash profit upon USD conversion.                                                    | ✅ **ACCURATE**      |
| **G4. Investment Sale at a Loss**                  | `returnInvestment` only unreserves `returnedPrincipal = min(soldCostBasis, saleAmount)`.                                                                            | **GAP 7**: The lost fraction remains permanently locked in `dbo.investment_egp_reservations` with no cleanup. | 🟡 **ORPHANED LOTS** |
| **G5. Gold Price Sync & Digital Gold Revaluation** | Scrapes iSagha for 18k/21k/24k gold, updates `investment_gold_prices`, revalues active digital gold positions: $\text{balance} = \text{grams} \times \text{price}$. | Positions revalued in real time to authoritative gold market rates.                                           | ✅ **ACCURATE**      |

---

### Section H: Bot Integration Scenarios

| Scenario                                  | Mechanism                                                                                                                             | Verification Finding                                                                                                                                                       | Accuracy Status  |
| :---------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------- |
| **H1. Outbox Event Deduplication**        | Enforces unique constraint on `(event_kind, external_id)` and watermark range checks.                                                 | Prevents duplicate event ingestion across polls.                                                                                                                           | ✅ **ACCURATE**  |
| **H2. Daily Bot Sales Profit**            | `capitalDailyLedger` adds 100% of `GearUpPurchased.amount` to `positiveTotal` with zero pin cost deducted.                            | **CRITICAL GAP 2**: Severely overstates daily profit whenever bot sales occur.                                                                                             | 🔴 **DEFECTIVE** |
| **H3. Bot Activity Endpoint Profit**      | `activity()` calculates `netProfitUsd = usdDeposits - usdExpense`.                                                                    | **HIGH GAP 4**: Customer deposits (unspent liabilities) reported as profit.                                                                                                | 🔴 **DEFECTIVE** |
| **H4. Bot EGP Purchases**                 | `status()` and `activity()` calculate `gearupCodesProfitUsd = usdPurchases - expenseUsd`.                                             | **HIGH GAP 5**: EGP bot sales are excluded, showing artificial losses when codes are bought in EGP.                                                                        | 🔴 **DEFECTIVE** |
| **H5. Bot Entry-Level GearUp Codes Cost** | `status()` and `capitalSummary()` calculate `expenseUsd = SELECT SUM(accepted_count * unit_cost_usd) FROM dbo.bot_inventory_batches`. | **CRITICAL GAP 14**: Sums ALL historical imports ($810 USD), including cards already sold and removed prior to cutover. Creates a false -$810 USD loss against live sales. | 🔴 **DEFECTIVE** |

---

## Part 3: Complete Inventory of Identified Gaps & Deficiencies

### 🔴 GAP 1: Manual Debt Lending & Borrowing Distorts Cash Profit

- **File:** `apps/api/src/modules/finance/finance.service.ts` (`insertDebtTransaction`, line 1337)
- **Root Cause:** When creating a USD debt, `insertDebtTransaction` sets `profitEligible = true`. Lent debt is inserted as `type = 'expense'`; borrowed debt is inserted as `type = 'income'`.
- **Consequence:** Lending $500 shows as a **$500 loss** on the dashboard; borrowing $1,000 shows as a **$1,000 profit**. Repaying debts creates phantom profit/loss.
- **Fix:** Set `profitEligible = false` unconditionally for all manual debt principal disbursements and repayments.

---

### 🔴 GAP 2: Daily Capital Ledger Treats Bot Sales as 100% Pure Profit

- **File:** `apps/api/src/modules/reports/reports.service.ts` (`capitalDailyLedger`, lines 962–985)
- **Root Cause:** In `capitalDailyLedger`, `GearUpPurchased` events add `b.amount` (retail sale price) directly to `positiveTotal` with $0 acquisition cost deducted.
- **Consequence:** Daily profit on `TotalCapitalPage.tsx` is heavily inflated whenever bot codes are sold.
- **Fix:** Deduct the package inventory acquisition cost (`bot_inventory_batches.unit_cost_usd`) from each bot sale before adding to daily profit.

---

### 🔴 GAP 3: Total Capital Net Worth Formula Excludes EGP and CNY Debts

- **File:** `apps/api/src/modules/reports/reports.service.ts` (`capitalSummary`, lines 650–664)
- **Root Cause:** `capitalSummary` reads `debtRep.lent` and `borrowed`, which only takes `byCurrency.USD`. EGP and CNY debts are ignored.
- **Consequence:** If you lend 100,000 EGP, your EGP wallet drops by 100,000 EGP (~$2,000 USD), but the debt asset is omitted. Total Capital drops by $2,000 USD!
- **Fix:** Convert non-USD net debts to USD in `capitalSummary`:
  $$\text{NetDebts}_{\text{total}} = \text{NetDebts}_{\text{USD}} + \frac{\text{NetDebts}_{\text{EGP}}}{\text{egpPerUsd}} + (\text{NetDebts}_{\text{CNY}} \times \text{cnyUsdPerUnit})$$

---

### 🔴 GAP 4: Bot Service Activity Endpoint Reports Customer Deposits as "Net Profit"

- **File:** `apps/api/src/modules/bot/bot-sync.service.ts` (`activity()`, line 721)
- **Root Cause:** `netProfitUsd = new Decimal(usdDeposits).minus(usdExpense).toFixed(4)`.
- **Consequence:** Customer deposits are liabilities (unearned customer funds). If users deposit $1,000 without buying anything, the bot reports $1,000 net profit.
- **Fix:** Calculate bot net profit based on sales minus stock cost: `usdPurchases - usdExpense`.

---

### 🔴 GAP 5: Bot Sync Excludes EGP Purchases from GearUp Profit

- **File:** `apps/api/src/modules/bot/bot-sync.service.ts` (lines 236, 730)
- **Root Cause:** `gearupCodesProfitUsd = new Decimal(usdPurchases).minus(expenseUsd)`, where `usdPurchases` only filters for `currency === 'USD'`.
- **Consequence:** If bot users buy codes paying in EGP, sales revenue is ignored while 100% of the pin costs are deducted, showing an artificial loss.
- **Fix:** Convert EGP bot purchases to USD at the exchange rate and add to total bot purchases.

---

### 🔴 GAP 10: Manual EGP and CNY Debts Never Update Wallet Balances

- **File:** `apps/api/src/modules/finance/finance.service.ts` (`createDebt`, `addDebtPayment`, lines 514–750)
- **Root Cause:** `createDebt` and `addDebtPayment` insert rows into `debts` and `transactions`, but **never touch `dbo.wallets`**.
- **Consequence:** For USD, `transactions` is the authoritative cash ledger, so cash is updated. But for EGP and CNY, `dbo.wallets` is the authoritative balance. Lending 10,000 EGP does NOT reduce the EGP wallet! The money is duplicated.
- **Fix:** `createDebt` and `addDebtPayment` must debit/credit `dbo.wallets` when currency is EGP or CNY.

---

### 💥 GAP 11: Stock Batch Reversion SQL Crash (`cash_journal` Missing Table)

- **File:** `apps/api/src/modules/inventory/inventory.service.ts` (`revertBatch`, line 314)
- **Root Cause:** Line 314 attempts: `DELETE FROM cash_journal WHERE id = @transactionId`.
- **Consequence:** There is **no table named `cash_journal`** in the database (the table is `dbo.transactions`). Calling `revertBatch` crashes with SQL error `Invalid object name 'cash_journal'`.
- **Fix:** Change to `reverseCashEntry(tx, batch.transactionId, ...)` or void the transaction in `dbo.transactions`.

---

### 🟠 GAP 6: Profit Definition Disconnect: Dashboard vs Total Capital Page

- **Files:** `DashboardPage.tsx` vs `TotalCapitalPage.tsx`
- **Root Cause:**
  - **Dashboard:** Operates on a **USD Cash Basis** (excludes all EGP orders until converted via exchange, counts raw wallet purchases as expenses).
  - **Total Capital Page:** Operates on an **Accrual Trading Basis** (calculates order sell price minus pin cost for all orders including EGP converted at snapshot rate).
- **Consequence:** "Today's Profit" displays two completely different numbers on the two pages on the exact same day.
- **Fix:** Add descriptive subtitles: "Realized Cash Profit" on Dashboard vs "Accrual Trading Performance" on Total Capital.

---

### 🟡 GAP 7: Investment Losses Leave Orphaned Lot Reservations

- **File:** `apps/api/src/modules/investments/investment-funding.ts` (`returnInvestment`, lines 125–150)
- **Root Cause:** `returnInvestment` only unreserves `returnedPrincipal = min(soldCostBasis, saleAmount)`.
- **Consequence:** If an investment loses 20,000 EGP, 20,000 EGP remains permanently locked in `dbo.investment_egp_reservations` for a `Closed` investment.
- **Fix:** When `isFinalSale = true`, delete or zero out all remaining reservation rows for that investment.

---

### 🟡 GAP 8: Multi-line Order UI Duplicates Order Paid Amount Per Line

- **File:** `apps/web/src/features/orders/OrderSummary.tsx`
- **Root Cause:** Inside the lines loop, it renders `<span className="text-slate-400">Paid:</span> {formatAmount(order.paidAmount)}`.
- **Consequence:** In a 3-line order where $10 was paid in total, all three line cards display "Paid: $10", misleading users into thinking $30 was paid.
- **Fix:** Move the `paidAmount` display out of the line item loop and display it once at the order summary level.

---

### 🟡 GAP 9: Inverted Rate Conventions Between EGP and CNY

- **Files:** `entry-mode.service.ts`, `reports.service.ts`
- **Root Cause:** EGP rate is "EGP per USD" (divide), while CNY rate is "USD per CNY" (multiply).
- **Consequence:** Inconsistent math throughout the codebase increases the risk of inverted calculations during feature additions.
- **Fix:** Standardize rate conversion helpers across all modules.

---

### 🟡 GAP 12: Stock Removals Drop Capital Without a P&L Write-Off Entry

- **File:** `apps/api/src/modules/inventory/inventory.service.ts` (`remove`, `removeByCount`, lines 473–545)
- **Root Cause:** When stock pins are marked `Removed`, stock valuation drops in `capitalSummary`, but **no cash or P&L loss entry** is recorded in `dbo.transactions`.
- **Consequence:** Pre-owned opening stock can be removed without any audit trail in the daily profit ledger, creating unexplained drops in Total Capital.
- **Fix:** Record an `inventory.loss` expense transaction when pins are removed without an order.

---

### 🔴 GAP 13: Deleting a Manual Debt Leaves Principal and Payment Transactions Active in the Ledger

- **Files:**
  - `apps/api/src/modules/finance/finance.service.ts` (`archiveDebt`, `changeManualDebtState`, lines 897–925)
  - `apps/web/src/features/finance/FinancePage.tsx` (Manual Debt "Remove" button, lines 1264–1278)
- **Root Cause:**
  When a user creates a manual debt (e.g. $100 USD lent to someone), `createDebt` calls `insertDebtTransaction`, which inserts an `expense` row into `dbo.transactions` with `profitEligible = true`. If payments are recorded, `addDebtPayment` inserts `income` rows into `dbo.transactions`.
  When the user later deletes the debt by clicking the "Remove" button in `FinancePage.tsx`, it calls `/finance/debts/:id/archive`.
  `changeManualDebtState` in `finance.service.ts` only executes:
  ```sql
  UPDATE debts SET archived_at = SYSUTCDATETIME() WHERE id = @id
  ```
  It **completely ignores** `dbo.transactions`!
  The original principal transaction (`source_kind = 'ManualDebtPrincipal'`, `source_id = @id`) remains in `dbo.transactions` with `voided_at IS NULL` and `profit_eligible = 1`.
  Furthermore, all payment transactions (`source_kind = 'ManualDebtPayment'`) also remain active in `dbo.transactions`.
  If the user navigates to the Transactions tab to delete the leftover expense, `voidTransaction` explicitly throws:
  `ErrorCode.GENERATED_TRANSACTION_IMMUTABLE` ("Generated transactions cannot be voided directly. Use the related order or wallet to correct this automatic entry").
- **Consequence:**
  The user deleted the debt, but the $100 expense is permanently trapped in their transactions ledger, reducing their daily and monthly profits forever! Even if the debt was partially paid, those partial repayment transactions also persist.
- **Remediation:**
  In `finance.service.ts` (`changeManualDebtState` / `archiveDebt`):
  Atomically perform a complete cascade void within the transaction:
  1. Set `debts.status = 'Cancelled'`, `debts.archived_at = SYSUTCDATETIME()`.
  2. Void the principal transaction:
     ```sql
     UPDATE dbo.transactions
     SET voided_at = SYSUTCDATETIME(), profit_eligible = 0
     WHERE source_kind = 'ManualDebtPrincipal' AND source_id = @id AND voided_at IS NULL
     ```
  3. Void all payment transactions associated with this debt:
     ```sql
     UPDATE dbo.transactions
     SET voided_at = SYSUTCDATETIME(), profit_eligible = 0
     WHERE source_kind = 'ManualDebtPayment'
       AND source_id IN (SELECT id FROM dbo.debt_payments WHERE debt_id = @id)
       AND voided_at IS NULL
     ```
  4. Void the payments in `debt_payments`:
     Add `voided_at datetime2(7) NULL` or mark them voided.
  5. If multi-currency wallet integration is implemented (GAP 10), reverse the wallet balance deductions/additions corresponding to the voided principal and payments.

---

### 🔴 GAP 14: Bot Entry-Level Stock Expense Includes Sold and Removed Cards, Generating False -$810 USD Loss

- **Files:**
  - `apps/api/src/modules/bot/bot-sync.service.ts` (`status()` lines 204–236, `activity()` lines 712–730)
  - `apps/api/src/modules/reports/reports.service.ts` (`capitalSummary()` lines 570–645)
  - `apps/api/src/modules/bot/bot-admin-sync.service.ts` (`postEvent()` lines 248–285)
  - `apps/api/src/modules/entry-mode/entry-mode.service.ts` (`goLive()` lines 1845–1865)
- **Root Cause:**
  When `bot-admin-sync` bootstraps or scans the bot's `dbo.gearup_admin_events`, it scanned historical `PinImportAccepted` events from the beginning of time.
  In `BotSyncService.status()` and `ReportsService.capitalSummary()`:
  ```sql
  SELECT CONVERT(varchar(40), COALESCE(SUM(accepted_count * unit_cost_usd), 0)) AS expenseUsd
  FROM dbo.bot_inventory_batches
  ```
  And then calculates:
  ```typescript
  gearupCodesProfitUsd = usdPurchases - expenseUsd; // 0 - 810 = -810 USD
  ```
  This sums $810 USD across all cards ever imported historically.
  However, at Entry Level / Cutover:
  1. Cards that were **sold** in the past already had their customer revenue collected. That money is ALREADY included in the user's opening USD cash (`usdCash`) and EGP cash (`egpCash`) entered during Entry Mode!
  2. Cards that were **removed** in the past (expired/invalid) were already absorbed as historical losses prior to cutover.
  3. **Only cards that are `available` at cutover** constitute active opening inventory whose cost belongs in the new ledger!
- **Consequence:**
  The Bot Dashboard displays:
  `أرباح أكواد جير أب: -810 USD (مبيعات جير أب - تكلفة الأكواد)`
  The user is penalized with an artificial -$810 USD deficit on day 1 of going live, because pre-cutover sold and removed cards are counted as expenses against zero initial live sales, even though their cash is already sitting in the bank/wallet!
- **Remediation:**
  1. **Entry-Level Cost Scoping:**
     At Entry Level / Cutover, the opening GearUp stock valuation must be calculated **exclusively for available cards**:
     ```sql
     SELECT COALESCE(SUM(pins.acquisition_cost_usd), 0) AS openingGearupStockUsd
     FROM dbo.gearup_pins pins
     WHERE pins.status = N'available'
     ```
     Pins with `status = 'sold'` or `status = 'removed'` prior to cutover must be strictly excluded.
  2. **Admin Sync Cutover Isolation:**
     In `EntryModeService.goLive()`, initialize `dbo.bot_admin_sync_state.cursor_id` to the latest `gearup_admin_events.id` at cutover time so historical `PinImportAccepted` events are never imported as live batches or cash expenses in `dbo.transactions`.
  3. **Live Profit Formula:**
     For post-cutover operations, live GearUp profit is:
     $\text{Live Bot Sales} - \text{Cost of PINs Sold Post-Cutover}$
     Historical imports of already sold/removed pins are never subtracted en masse.

---

## Part 4: Summary Matrix of All Audit Findings

| Gap #      | Area            | Severity        | Type                    | Description                                                                                                 |
| :--------- | :-------------- | :-------------- | :---------------------- | :---------------------------------------------------------------------------------------------------------- |
| **GAP 1**  | Debts           | **CRITICAL**    | Accounting Defect       | Manual debts marked `profitEligible = true`. Loans show as losses; borrowings show as profits.              |
| **GAP 2**  | Bot Reporting   | **CRITICAL**    | Calculation Defect      | `capitalDailyLedger` omits pin cost, adding 100% of bot sales as pure profit.                               |
| **GAP 3**  | Total Capital   | **HIGH**        | Valuation Defect        | `capitalSummary` ignores EGP and CNY debts, causing net worth distortion when lending/borrowing non-USD.    |
| **GAP 4**  | Bot Sync        | **HIGH**        | Semantic Error          | Bot `activity()` calculates profit as `Deposits - Expenses` instead of `Sales - Cost`.                      |
| **GAP 5**  | Bot Sync        | **HIGH**        | Revenue Omission        | Bot GearUp profit formula ignores EGP purchases, causing artificial losses.                                 |
| **GAP 10** | Debts & Wallets | **CRITICAL**    | Balance Disconnect      | Manual EGP/CNY debts do not touch `dbo.wallets`, duplicating money.                                         |
| **GAP 11** | Inventory       | **CRITICAL**    | Runtime Crash           | `revertBatch` queries non-existent table `cash_journal`, causing SQL crash.                                 |
| **GAP 6**  | Reports & Web   | **MEDIUM-HIGH** | Metric Divergence       | Cash-basis Dashboard vs Accrual-basis Capital Ledger show conflicting daily profits.                        |
| **GAP 7**  | Investments     | **MEDIUM**      | Ledger Hygiene          | Investment loss leaves unreleased reservation rows for closed investments.                                  |
| **GAP 8**  | Orders UI       | **LOW-MEDIUM**  | Display Artifact        | Order-level `paidAmount` rendered inside each line card loop in multi-line orders.                          |
| **GAP 9**  | Multi-Currency  | **LOW**         | Architectural Inversion | EGP divides, CNY multiplies; risk of inversion errors in future queries.                                    |
| **GAP 12** | Inventory       | **LOW-MEDIUM**  | P&L Omission            | Stock removal drops capital without recording an inventory write-off expense.                               |
| **GAP 13** | Debts & Ledger  | **CRITICAL**    | Orphaned Transactions   | Deleting a manual debt leaves principal and payment transactions active in `dbo.transactions`.              |
| **GAP 14** | Bot Entry Level | **CRITICAL**    | Cost Basis Double-Count | Entry-level bot stock expense includes sold & removed cards ($810), causing false -$810 USD profit deficit. |

---

## Part 5: Step-by-Step Remediation Roadmap

For the coding agent implementing these fixes:

1. **Step 1 (Debt Profit Isolation):** In `apps/api/src/modules/finance/finance.service.ts` line 1337, change `profitEligible` in `insertDebtTransaction` to `false` for all debt principal transactions and repayments.
2. **Step 2 (Revert Batch SQL Fix):** In `apps/api/src/modules/inventory/inventory.service.ts` line 314, replace `DELETE FROM cash_journal` with `reverseCashEntry(tx, batch.transactionId, ...)`.
3. **Step 3 (Bot Daily Cost Attribution):** In `apps/api/src/modules/reports/reports.service.ts` lines 962–985, query package unit acquisition cost and deduct it from `b.amount` before adding to `positiveTotal`.
4. **Step 4 (Multi-Currency Total Capital Debts):** In `apps/api/src/modules/reports/reports.service.ts` lines 650–664, convert EGP and CNY net debts to USD using `egpPerUsd` and `cnyUsdPerUnit`.
5. **Step 5 (Bot Profit Formula Parity):** In `apps/api/src/modules/bot/bot-sync.service.ts`, convert EGP purchases to USD and define net profit as `(usdPurchases + egpPurchasesUsd) - pinExpense`.
6. **Step 6 (Manual Non-USD Debt Wallets Integration):** In `apps/api/src/modules/finance/finance.service.ts`, integrate `dbo.wallets` updates for EGP and CNY in `createDebt` and `addDebtPayment`.
7. **Step 7 (Investment Loss Reservation Cleanup):** In `apps/api/src/modules/investments/investment-funding.ts`, delete or zero out reservation rows in `dbo.investment_egp_reservations` when an investment is fully closed.
8. **Step 8 (Order Summary UI Formatting):** In `apps/web/src/features/orders/OrderSummary.tsx`, lift `order.paidAmount` outside the line items loop.
9. **Step 9 (Manual Debt Deletion Cascade - GAP 13):** In `apps/api/src/modules/finance/finance.service.ts` (`changeManualDebtState`), when a debt is deleted/archived, atomically void the linked principal transaction and all associated payment transactions in `dbo.transactions` (set `voided_at = SYSUTCDATETIME()`, `profit_eligible = 0`), and mark `debts.status = 'Cancelled'`.
10. **Step 10 (Bot Entry-Level Stock Scoping - GAP 14):** In `apps/api/src/modules/bot/bot-sync.service.ts` and `apps/api/src/modules/entry-mode/entry-mode.service.ts`, restrict entry-level GearUp stock cost strictly to `status = 'available'` pins, and initialize `bot_admin_sync_state.cursor_id` at cutover so historical pre-cutover batches of sold/removed cards are never counted as live expenses.

---

_Report prepared by Antigravity Financial Auditor. Ready for implementation planning upon user instruction._
