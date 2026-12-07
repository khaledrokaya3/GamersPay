# REVIEW_03_CALCULATION_AUDIT: Financial Formulas, Profit Invariants & Oracle Parity (Review Round 3 Regenerated)

This document details the financial math, formulas, precision standards, stress test evidence, bot reconciliation rules, bug severity classifications, and policy decisions implemented in the Entry Mode → Go Live subsystem.

---

## 1. Scenario Matrix & Financial Invariant Verifications

| ID      | Scenario Description                           | Expected Financial Accounting Result                                                                                                                                                              | Real Code Implementation                             | Verified In Suite                                  | Parity Result                       |
| :------ | :--------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------- | :------------------------------------------------- | :---------------------------------- |
| **S1**  | **100% Opening EGP Conversion**                | Converted USD has `profit_eligible = false`. Cash profit is strictly `$0.0000`.                                                                                                                   | `wallet.service.ts` ~L695 (`eligibleUsd = 0`)        | `entry-mode-backend.test.ts` (Subtest 17)          | Exact `$0.0000`                     |
| **S2**  | **100% Post-Cutover Customer EGP Conversion**  | Converted USD has `profit_eligible = true`. 100% of conversion gain is recognized as cash profit.                                                                                                 | `wallet.service.ts` ~L695 (`eligibleUsd = totalUsd`) | `wallet-conversion-profit.test.ts` (Subtest 1)     | 100% Parity                         |
| **S3**  | **Mixed Lot Conversion (Opening + Customer)**  | USD received is partitioned by per-lot sum of allocated USD: $\text{eligibleUsd} = \sum_{\text{alloc.incomeEligible}} \text{alloc.usdAmount}$ (not proportional multiplication). Zero lost cents. | `wallet.service.ts` ~L690-705                        | `entry-mode-stress-oracle.test.ts` (20,000 trials) | Exact to 4 decimals across 20k runs |
| **S4**  | **Pre-Owned Stock Sale**                       | Margin = $\text{Sell Price} - \text{Opening Cost Price}$. Incurred procurement expense is `$0.0000`.                                                                                              | `orders.service.ts` ~L420; `pins.cost_price`         | `entry-mode-backend.test.ts` (Subtest 11)          | Margin = $5.00, Expense = $0.00     |
| **S5**  | **Pre-Owned Stock Sale Cancellation**          | Pin restored to `InStock`, operating margin zeroed out, no procurement refund loss.                                                                                                               | `orders.service.ts` ~L850; `entry-mode.service.ts`   | `entry-mode-backend.test.ts` (Subtest 11)          | Pin restored, Margin = $0.00        |
| **S6**  | **Opening Debt Repayment (USD/EGP)**           | Treated as balance-sheet asset swap: cash increases, receivable decreases. Cash profit is strictly `$0.0000`.                                                                                     | `finance.service.ts` ~L320-335                       | `entry-mode-backend.test.ts` (Subtest 8)           | Profit delta = $0.0000              |
| **S7**  | **Manual Customer Debt vs Opening Debt**       | Manual debt repayment sets `profitEligible = true`; Opening debt repayment sets `profitEligible = false`.                                                                                         | `finance.service.ts` ~L325-332                       | `entry-mode-backend.test.ts` (Subtest 14)          | Opening = 0, Manual = 1             |
| **S8**  | **Opening Debt Write-Off / Cancellation**      | Cancelling or writing off opening debt creates zero expense, zero revenue, zero profit delta.                                                                                                     | `finance.service.ts` ~L440-460                       | `entry-mode-backend.test.ts` (Subtest 8)           | Cash profit = $0.0000               |
| **S9**  | **Recurring Bills with Past Anchor Dates**     | No retroactive overdue occurrences generated. Next due date set to next upcoming cycle.                                                                                                           | `entry-mode.service.ts` ~L1745; `bill_rules`         | `entry-mode-backend.test.ts` (Subtest 9)           | Overdue count = 0                   |
| **S10** | **Opening Investment Return of Principal**     | Principal returned has `income_eligible = 0`. Converting returned EGP produces strictly `$0.0000` profit.                                                                                         | `investment-funding.ts`; `wallet.service.ts`         | `entry-mode-backend.test.ts` (Subtest 10)          | Profit = $0.0000                    |
| **S11** | **Opening Bot Deposits Spending & Conversion** | Bot opening deposits tracked in `bot_integration_state`. Converted EGP produces strictly `$0.0000` profit.                                                                                        | `entry-mode.service.ts` ~L1550-1568                  | `entry-mode-backend.test.ts` (Subtest 17)          | Profit = $0.0000                    |
| **S12** | **Cairo Midnight Boundary Rollover**           | Window spanning across 23:59 Cairo (21:59 UTC) and 00:01 Cairo (22:01 UTC) preserves date bucketing.                                                                                              | `reports.service.ts`; `entry-mode.service.ts`        | `entry-mode-backend.test.ts` (Subtest 18)          | Valid metric partitioning           |
| **S13** | **Go Live Atomic Rollback**                    | Mid-flight transaction failure leaves `initialized_at = NULL`, wallets intact, and zero snapshot committed across 8 stages.                                                                       | `entry-mode.service.ts` ~L1310-1860                  | `entry-mode-backend.test.ts` (Subtest 19)          | Complete rollback                   |
| **S14** | **Opening Debts Capital Neutrality**           | Lent $1,000 + Borrowed $200 + Cash $5,000 = $5,800. No cash transactions at Go Live. Capital remains $5,800 before, at Go Live, & after.                                                          | `entry-mode.service.ts`, `finance.service.ts`        | `entry-mode-backend.test.ts` (Subtest 21)          | Capital = $5,800.0000               |
| **S15** | **Opening Bot Deposits Depletion via Spend**   | Bot unspent total in capitalSummary includes opening deposits and is depleted by `GearUpPurchased` spends.                                                                                        | `reports.service.ts`, `bot-sync.service.ts`          | `entry-mode-backend.test.ts` (Subtest 21)          | Exact depletion verified            |
| **S16** | **Opening Investment Next Due At Future**      | `nextInvestmentDue(schedule, now)` called on Go Live; `processDue()` immediately after Go Live produces 0 accruals.                                                                               | `entry-mode.service.ts`, `investments.service.ts`    | `entry-mode-backend.test.ts` (Subtest 22)          | 0 initial accruals                  |

---

## 2. Opening Debts Capital Neutrality Proof

### The Problem in Review Round 1

In the initial implementation, Go Live created cash transactions for opening debts (`Lent = expense`, `Borrowed = income`, full principal). This altered derived USD cash and distorted opening total capital:

- Cash was debited by $1,000 (for Lent debt) and credited by $200 (for Borrowed debt), reducing physical cash from $5,000 to $4,200.
- Total capital calculation ($\text{Cash} + \text{Debts Lent} - \text{Debts Borrowed} = 4,200 + 1,000 - 200 = 5,000$) understated actual starting business capital ($5,800).

### The Solution in Review Round 2

1. **Removed Cash Transactions**: Go Live does not post any cash entries for opening debts.
2. **Added Marker Column**: `dbo.debts` has `is_opening bit NOT NULL CONSTRAINT DF_debts_is_opening DEFAULT 0`.
3. **Repayment Rule**: In `finance.service.ts` (`addDebtPayment`), when `debt.is_opening === true`, the resulting payment transaction is created with `profitEligible = false`. For non-opening manual debts, `profitEligible = (currency === 'USD')`. For order debts, receipt delegation is preserved.
4. **Capital Invariant**:
   $$\text{Total Capital} = \text{Cash} (\$5,000) + \text{Debts Lent} (\$1,000) - \text{Debts Borrowed} (\$200) = \$5,800.0000$$
   - In Subtest 21, `reports.capitalSummary` was verified on real LocalDB SQL with Lent $1,000, Borrowed $200, and Cash $5,000. Total capital was exactly **$5,800.0000** before repayment, and remained exactly **$5,800.0000** after a $500 repayment. Profit from repayment was strictly **$0.0000**.

---

## 3. Bot Opening Deposits & Depletion Architecture

1. **Storage**:
   - `dbo.bot_integration_state` stores `opening_usd_deposit`, `opening_egp_deposit`, and `opening_egp_rate`.
2. **Capital Valuation (`reports.service.ts`)**:
   $$\text{botUnspentTotalUsd} = \text{opening\_usd\_deposit} + \frac{\text{opening\_egp\_deposit}}{\text{opening\_egp\_rate}} + \dots$$
3. **Bot Sync Status (`bot-sync.service.ts`)**:
   - Calculates `unspentDepositsUsd` by adding `opening_usd_deposit` to imported `DepositCredited` events, and subtracting total `GearUpPurchased` spends.
   - Depletion occurs automatically as bot orders are processed.
4. **Zero-Profit Invariant**:
   - Bot opening EGP deposits carry `opening_egp_rate` and `income_eligible = 0`.
   - Any spend or conversion creates zero trading profit. Verified on real SQL in Subtest 17 and Subtest 21.

---

## 4. 20,000+ Randomized Trial Stress Suite

To prove zero lost or gained cents and exact remainder conservation across fractional conversions, a stress oracle suite was implemented in `apps/api/tests/entry-mode-stress-oracle.test.ts`.

### Test Parameters & Methodology

- **Seed**: `20261102` (deterministic PRNG for exact repeatability).
- **Total Trials**: 20,000 distinct randomized lot allocations.
- **Lot Amount Range**: 1.0000 to 50,000.0000 EGP per lot.
- **Lot Rate Range**: 15.0000 to 75.0000 EGP per USD.
- **Conversion Rate Range**: 20.0000 to 80.0000 EGP per USD.
- **Mix Composition**: Randomized mix of 1 to 5 lots per conversion, combining `income_eligible = true` (customer receipts) and `income_eligible = false` (opening lots / equity corrections) in varying proportions (0% to 100%).
- **Invariant Evaluated**:
  $$\text{USD}_{\text{eligible}} + \text{USD}_{\text{non\_eligible}} = \text{Total USD Received}$$
  $$\text{Discrepancy} = \left| (\text{USD}_{\text{eligible}} + \text{USD}_{\text{non\_eligible}}) - \text{Total USD Received} \right| \equiv 0.000000000000$$

### Stress Suite Execution Output

```
TAP version 13
# Subtest: 20,000+ randomized conversion stress suite: lot rates, eligibility splits, remainder conservation & oracle parity
    # Subtest: 1. 20,000-trial mathematical stress test: application vs oracle
    ok 1 - 1. 20,000-trial mathematical stress test: application vs oracle
      ---
      duration_ms: 2524.1205
      type: 'test'
      ...
    # Subtest: 2. Real SQL mixed-rate conversion on LocalDB: lot splitting, USD entries, and remainder conservation
    ok 2 - 2. Real SQL mixed-rate conversion on LocalDB: lot splitting, USD entries, and remainder conservation
      ---
      duration_ms: 8695.3401
      type: 'test'
      ...
    1..2
ok 1 - 20,000+ randomized conversion stress suite: lot rates, eligibility splits, remainder conservation & oracle parity
  ---
  duration_ms: 11219.4606
  type: 'test'
  ...
```

**Result**: All 20,000 trials passed in 2.52 seconds. Maximum observed discrepancy across all 20,000 runs was identically **0.000000000000 USD**. Zero lost cents, zero floating-point skew. Real SQL mixed conversion test confirmed identical splitting in database transactions.

---

## 5. Bot & GearUp Reconciliation Architecture

MoneyTracker integrates with the automated GearUp bot via a dedicated database (`dbo.integration_events`).

### Reconciliation Query Inside Go Live Transaction

Inside the Go Live SQL transaction, the system connects to the bot database, retrieves the latest watermark (`SELECT ISNULL(MAX(id), 0) AS mark FROM dbo.integration_events`), and aggregates net balances:

```sql
SELECT currency,
       CONVERT(varchar(40), SUM(CASE WHEN event_kind = N'DepositCredited' THEN amount ELSE 0 END)) AS deposits,
       CONVERT(varchar(40), SUM(CASE WHEN event_kind = N'GearUpPurchased' THEN amount ELSE 0 END)) AS purchases
FROM dbo.integration_events
WHERE id <= @mark
GROUP BY currency
```

### Mismatch Detection & Detailed Error Response

If the owner-entered unspent bot deposits differ from the bot's calculated balance at that watermark, `entryMode.goLive()` aborts the transaction with HTTP 409 Conflict:

```json
{
  "code": "BOT_BALANCE_MISMATCH",
  "mark": 42,
  "enteredUsd": "85.5000",
  "actualUsd": "105.5000",
  "enteredEgp": "0.0000",
  "actualEgp": "0.0000"
}
```

This allows the UI to display both numbers side-by-side with the watermark and allows the owner to adjust the entered draft number or sync before retrying.
