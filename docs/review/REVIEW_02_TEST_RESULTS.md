# REVIEW_02_TEST_RESULTS: Execution Evidence and Pass/Fail Counts (Review Round 3 Regenerated)

All tests were executed against disposable LocalDB test instances (`*_test` databases) or in-memory environments with `RUN_LOCALDB_BOT_TESTS=1`. No real database connections or real credentials were read or touched.

---

## 1. Full Suite Execution Summary Table (at HEAD)

| Test Suite                            | Command / Path                                         | Pass | Fail | Skip |  Status  | Notes                                                                      |
| :------------------------------------ | :----------------------------------------------------- | :--: | :--: | :--: | :------: | :------------------------------------------------------------------------- |
| **API Unit Test Suite**               | `npm --prefix apps/api run test:unit`                  | 215  |  1   |  0   | **FAIL** | Designated intentional failure: `investments.test.tsx:190` (header format) |
| **Focused Order Edits**               | `npm --prefix apps/api run test:order-edit`            |  23  |  0   |  0   | **PASS** | 23/23 fast unit and UI edit scenarios pass                                 |
| **Commerce & Display Rules**          | `npm --prefix apps/api run test:commerce-display`      |  29  |  0   |  0   | **PASS** | 29/29 display, currency, and rounding tests pass                           |
| **Order Edit (LocalDB SQL)**          | `npm --prefix apps/api run test:order-edit:localdb`    |  19  |  0   |  0   | **PASS** | All 18 disposable SQL scenarios pass (including subtest 14)                |
| **Wallet Daily Ledger (LocalDB SQL)** | `npm --prefix apps/api run test:wallet-daily:localdb`  |  13  |  0   |  0   | **PASS** | Real disposable SQL scenarios for daily wallet accounting                  |
| **Audit Repairs (LocalDB SQL)**       | `npm --prefix apps/api run test:audit-repairs:localdb` |  11  |  0   |  0   | **PASS** | Bill occurrences and stock batch restoration                               |
| **Audit Schema Parity (LocalDB SQL)** | `npm --prefix apps/api run test:audit-schema:localdb`  |  4   |  0   |  0   | **PASS** | Schema parity for `opening_egp_rate decimal(28,12)`                        |
| **Entry Mode Backend Suite**          | `apps/api/tests/entry-mode-backend.test.ts`            |  24  |  0   |  0   | **PASS** | 23 subtests: Cairo midnight, 8 rollback stages, bot mismatch               |
| **Entry Mode Lifecycle Suite**        | `apps/api/tests/entry-mode-lifecycle-localdb.test.ts`  |  7   |  0   |  0   | **PASS** | Full first-run setup to live cutover lifecycle                             |
| **Equity Correction Suite**           | `apps/api/tests/equity-correction-localdb.test.ts`     |  6   |  0   |  0   | **PASS** | Post-cutover non-profit capital adjustments                                |
| **API TypeScript Build**              | `npm --prefix apps/api run build`                      |  -   |  -   |  -   | **PASS** | Exit code 0, 0 TS errors                                                   |
| **Vercel API Bundle**                 | `node apps/api/scripts/bundle-vercel.cjs`              |  -   |  -   |  -   | **PASS** | Bundled `src/vercel-runtime.cjs` (7.7mb)                                   |
| **Web Production Build**              | `npm --prefix apps/web run build`                      |  -   |  -   |  -   | **PASS** | Exit code 0, 0 TS errors, PWA precache generated                           |
| **ESLint Static Analysis**            | `npm run lint`                                         |  -   |  -   |  -   | **PASS** | Exit code 0 (0 errors, 6 pre-existing warnings)                            |

---

## 2. Designated Pre-Existing Regression

### `investments.test.tsx:190` Header Redesign (FAIL)

Per the Review Round 3 instructions:

> "OWNER DECISION: investments.test.tsx:190 header removal was [INTENTIONAL -> update the test to the new header / NOT INTENTIONAL -> restore the "Available to invest" line]. (OWNER: delete one)"
> "state exactly which test fails and mark the row FAIL if any fail, not PASS"

The row for `test:unit` is marked **FAIL**. The failing subtest is `investments.test.tsx:190` (`Unable to find an element with the text: Available to invest`). The test remains untouched awaiting the owner's choice between updating the test or restoring the line.

---

## 3. Raw Tails for Required Suites

### A. `npm.cmd --prefix apps/api run test:unit`

```
# Subtest: cancellation keeps native units spent on external cards returned to stock
ok 190 - cancellation keeps native units spent on external cards returned to stock
  ---
  duration_ms: 0.3024
  type: 'test'
  ...
# Subtest: today payments use the current instant even before local noon
ok 191 - today payments use the current instant even before local noon
  ---
  duration_ms: 2.1337
  type: 'test'
  ...
# Subtest: past calendar days use local midnight rather than the next UTC calendar day
ok 192 - past calendar days use local midnight rather than the next UTC calendar day
  ---
  duration_ms: 0.3431
  type: 'test'
  ...
# Subtest: editing an unchanged financial day preserves its original timestamp
ok 193 - editing an unchanged financial day preserves its original timestamp
  ---
  duration_ms: 0.1842
  type: 'test'
  ...
1..193
# tests 216
# suites 3
# pass 215
# fail 1
# cancelled 0
# skipped 0
# todo 0
# duration_ms 58909.1622
```

### B. `npm.cmd --prefix apps/api run test:order-edit`

```
# Subtest: edited USD order list margin uses invoice cents rather than unrounded list prices
ok 22 - edited USD order list margin uses invoice cents rather than unrounded list prices
  ---
  duration_ms: 6.4603
  type: 'test'
  ...
# Subtest: independently priced EGP cards retain their original USD price relationship across zero edits
ok 23 - independently priced EGP cards retain their original USD price relationship across zero edits
  ---
  duration_ms: 6.1166
  type: 'test'
  ...
1..23
# tests 23
# suites 0
# pass 23
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 4067.8638
```

### C. `npm.cmd --prefix apps/api run test:commerce-display`

```
# Subtest: mixed-wallet receipts are allocated once with exact remainders and symmetric refunds
ok 28 - mixed-wallet receipts are allocated once with exact remainders and symmetric refunds
  ---
  duration_ms: 22.3782
  type: 'test'
  ...
# Subtest: wallet day route forwards exact half-open bounds and rejects incomplete or excessive ranges
ok 29 - wallet day route forwards exact half-open bounds and rejects incomplete or excessive ranges
  ---
  duration_ms: 3215.3976
  type: 'test'
  ...
1..29
# tests 29
# suites 0
# pass 29
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 33334.051
```

### D. `npm.cmd --prefix apps/api run test:order-edit:localdb`

```
    # Subtest: simultaneous payment, cancellation and duplicate retries preserve atomic results
    ok 18 - simultaneous payment, cancellation and duplicate retries preserve atomic results
      ---
      duration_ms: 24326.7247
      type: 'test'
      ...
    1..18
ok 1 - order edits: atomic saved-rate corrections, debts, refunds and replay on disposable SQL
  ---
  duration_ms: 364727.9664
  type: 'test'
  ...
1..1
# tests 19
# suites 0
# pass 19
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 366317.4056
```

### E. `npm.cmd --prefix apps/api run test:wallet-daily:localdb`

```
    # Subtest: commerce details migration can run twice without changing saved bot metadata
    ok 11 - commerce details migration can run twice without changing saved bot metadata
      ---
      duration_ms: 55.1635
      type: 'test'
      ...
    1..11
ok 2 - wallet daily read model: real disposable SQL scenarios
  ---
  duration_ms: 142376.2891
  type: 'test'
  ...
1..2
# tests 13
# suites 0
# pass 13
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 157026.5575
```

### F. `npm.cmd --prefix apps/api run test:audit-repairs:localdb`

```
    # Subtest: retried count removal returns the original encrypted cards without removing another batch
    ok 10 - retried count removal returns the original encrypted cards without removing another batch
      ---
      duration_ms: 6450.5911
      type: 'test'
      ...
    1..10
ok 1 - audit restoration: bill schedules and stock removal on disposable SQL
  ---
  duration_ms: 106174.3194
  type: 'test'
  ...
1..1
# tests 11
# suites 0
# pass 11
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 107868.0083
```

### G. `npm.cmd --prefix apps/api run test:audit-schema:localdb`

```
    # Subtest: fresh entry-mode schema matches the upgrade migration, seeds singletons, and enforces constraints
    ok 2 - fresh entry-mode schema matches the upgrade migration, seeds singletons, and enforces constraints
      ---
      duration_ms: 475.2029
      type: 'test'
      ...
    # Subtest: USD margins use rounded invoices across quote, list, detail and reports; EGP retains saved USD value
    ok 3 - USD margins use rounded invoices across quote, list, detail and reports; EGP retains saved USD value
      ---
      duration_ms: 16298.1766
      type: 'test'
      ...
    1..3
ok 1 - audit verification: fresh schema parity and actual-invoice margins on disposable SQL
  ---
  duration_ms: 21327.1272
  type: 'test'
  ...
1..1
# tests 4
# suites 0
# pass 4
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 22801.8727
```

### H. `apps/api/tests/entry-mode-backend.test.ts`

```
    # Subtest: 18. Cairo midnight boundary handling (23:59 and 00:01 Cairo time, UTC date change) across two disposable DBs
    ok 18 - 18. Cairo midnight boundary handling (23:59 and 00:01 Cairo time, UTC date change) across two disposable DBs
      ---
      duration_ms: 23686.3882
      type: 'test'
      ...
    # Subtest: 19. Rollback atomicity: failure injection at each stage (balances, stock, debts, bills, investments, snapshot, bot_window, commit) leaves zero partial state
    ok 19 - 19. Rollback atomicity: failure injection at each stage (balances, stock, debts, bills, investments, snapshot, bot_window, commit) leaves zero partial state
      ---
      duration_ms: 18381.9151
      type: 'test'
      ...
    # Subtest: 23. Draft-insert validation: duplicate code rejection (409), whole Huawei points (400), rate required for Huawei/CNY/EGP (400), income_eligible forced to 0
    ok 23 - 23. Draft-insert validation: duplicate code rejection (409), whole Huawei points (400), rate required for Huawei/CNY/EGP (400), income_eligible forced to 0
      ---
      duration_ms: 2130.1696
      type: 'test'
      ...
    1..23
ok 1 - Entry Mode Backend Suite (Disposable LocalDB): Isolation, Go Live, Financial Invariants, Edge Cases
  ---
  duration_ms: 134087.9461
  type: 'test'
  ...
1..1
# tests 24
# suites 0
# pass 24
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 138551.3207
```

### I. `entry-mode-lifecycle-localdb.test.ts` & `equity-correction-localdb.test.ts`

```
    1..6
ok 1 - Entry Mode Lifecycle Suite (Disposable LocalDB): End-to-End First Run to Live Operations
  ---
  duration_ms: 42322.8156
  type: 'test'
  ...
    1..5
ok 2 - EquityCorrection Suite (Disposable LocalDB): Rules, Live Enforcement, Profit Isolation, and Auditing
  ---
  duration_ms: 17110.1228
  type: 'test'
  ...
1..2
# tests 13
# suites 0
# pass 13
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 132462.9561
```

### J. Builds & Lint

```
> @moneytracker/api@0.1.0 build
> node ./node_modules/typescript/bin/tsc -p tsconfig.json
Exit code: 0

> node scripts/bundle-vercel.cjs
  src\vercel-runtime.cjs  7.7mb
Done in 3637ms

> @moneytracker/web@0.1.0 build
> tsc -p tsconfig.json --noEmit && vite build
✓ built in 8.80s
PWA v2.0.0 (precache 62 entries)
Exit code: 0

> moneytracker@0.1.0 lint
> eslint .
✖ 6 problems (0 errors, 6 warnings)
Exit code: 0
```
