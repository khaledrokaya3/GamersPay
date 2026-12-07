# Investment website implementation report

Date: 2026-10-28

## Implemented

- Added `/investments` and `/investments/:investmentId`, desktop Finance navigation, and mobile More navigation.
- The overview keeps USD and EGP available cash and totals separate, with Stocks and Percentage tabs, active/closed position cards, loading/error/empty states, processing-error explanations, and a manual processing refresh.
- Added the one-time actual USD cash form, funding forms, schedule/name editing, complete stock sale, and complete percentage withdrawal. Stock quantities remain optional informational metadata. Sale proceeds accept zero.
- Schedule controls cover daily release weekdays, weekly weekdays, anchored monthly days, and valid yearly month/day combinations including February 29. All daily weekdays default selected; payment time defaults to 20:00 Africa/Cairo. Help text explains per-occurrence percentages, held returns, clamping, cash-profit recognition, and the absence of broker operations.
- Funding validates the mirrored investment/money schemas, device-local start time converted to ISO, no future dates, and a ten-year start limit. Decimal comparisons check funding cash and held-return restrictions.
- The detail view displays Cairo timestamps and immutable paged events with translated kinds, calculation base, percentage, amount, balance, and held returns. Daily cards also show the selected release weekdays.
- Existing `useFinancialCommand` retains the exact operation ID and payload after uncertain network/server failures. Fields and modal dismissal remain locked until that attempt succeeds or receives a definite client rejection. Edit/close 409 responses refresh the position and require explicitly loading the latest version before a fresh submission; changed bodies never reuse the rejected operation ID.
- Investment mutations invalidate investment summaries/details and the existing financial query family. Other financial mutations also invalidate investment views.
- Added Arabic/English investment copy plus Finance `InvestmentRealization` and wallet `InvestmentFunding`, `InvestmentReturn`, and `InvestmentProfit` labels. The optional Finance source link was omitted because the current transaction view contract does not expose `sourceId`.
- Decimal strings go directly to `Intl.NumberFormat` so values near the four-decimal storage bound are not rounded through a JavaScript number.

## Files

- New: `apps/web/src/features/investments/{investment-form.ts,InvestmentCard.tsx,InvestmentForms.tsx,InvestmentsPage.tsx,InvestmentDetailPage.tsx}`.
- New: `apps/web/tests/investments.test.tsx`.
- Updated: `apps/web/src/app/router.tsx`, `apps/web/src/app/shell/nav.ts`, `apps/web/src/shared/api/invalidate-financial.ts`, `apps/web/src/locales/{en,ar}.json`.
- Updated only the required label entries in `apps/web/src/features/finance/FinancePage.tsx` and `apps/web/src/features/wallets/WalletPage.tsx`.
- This report. The coordinating agent owns shared documentation/index updates and registration of the new test file in the API test script. Unrelated owner edits were preserved.

## Verification

- `cd apps/api; node --import tsx --test ../web/tests/investments.test.tsx`: 10 passed, zero failures/skips. The initial five behaviors failed against export stubs before implementation. Exact decimal display and cross-feature movement labels each received an additional observed failing test before their changes.
- `cd apps/api; npm.cmd run test:unit`: the existing 114 tests passed, zero failures/skips. This run preceded the final additional Finance/wallet labels and still used the original explicit suite list. The new focused file ran separately after those final changes.
- Scoped ESLint over all changed TypeScript files: exit 0, zero errors. It reports the two existing `react-refresh/only-export-components` warnings on the existing `walletAmount` and `useFinancialCommand` exports in `WalletPage.tsx` (lines 24 and 35).
- `cd apps/web; $env:NODE_OPTIONS='--max-old-space-size=384'; $env:GOMAXPROCS='1'; npm.cmd run build`: exit 0 after final changes, including TypeScript, Vite, and PWA generation. Vite retains the bundle-size warning for the main application chunk.
- Targeted Prettier formatting and `git diff --check` passed.

The rendering tests use real components and cached Query data without network or database mocks. They do not exercise a browser DOM, interactive submissions, actual API round trips, SQL, or deployment; those checks are not claimed here.

## Suggested manual checks

1. Open More → Investment Money in Arabic and English at phone and desktop widths. Set actual USD opening cash, including the zero case.
2. Create USD/EGP stock and daily/weekly/monthly/yearly percentage positions; check insufficient funding, invalid dates, empty release-day selection, monthly day 31, and yearly February 29.
3. Inspect details/history, sell a complete stock position with zero or nonzero proceeds, and confirm percentage withdrawals wait for held returns.
4. Simulate an interrupted mutation: fields remain locked and retry submits the same body/ID. Trigger a stale-version response: the page refreshes and explicitly loading the latest version starts a fresh command.
5. Confirm funding/return/profit movements are translated in Finance and the EGP wallet, and that investment/cash totals refresh after other financial changes.
