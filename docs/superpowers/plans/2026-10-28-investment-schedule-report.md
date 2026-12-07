# Investment schedule and accrual implementation report

Date: 2026-10-28

## Changed files

- `apps/api/src/modules/investments/investment-schedule.ts`: exports `nextInvestmentDue`, `isInvestmentPaymentDay`, and `calculateInvestmentAccrual`.
- `apps/api/tests/investment-schedule.test.ts`: 14 behavior tests covering the approved numerical cases, recurrence anchors, Cairo DST, strict occurrence ordering, validation, rounding, and overflow.
- This report. Shared indexes, architecture, changelog, and package test script registration are handled by the coordinating implementation agent.

## Decisions

- Every recurrence is calculated as a Cairo calendar date and wall time using `Intl.DateTimeFormat`, independently of the host process time zone. No dependencies were installed.
- Daily dates include closed weekdays. `isInvestmentPaymentDay` selects the Cairo weekday for daily schedules; other frequencies always credit on their occurrence.
- Occurrences strictly follow the supplied instant. Monthly short-month clamping preserves the configured anchor. Yearly February 29 uses February 28 in ordinary years and February 29 again in leap years.
- A nonexistent local time during the Cairo spring DST gap resolves to the first valid local minute after the gap: April 24, 2026 at 00:30 becomes 01:00. An ambiguous repeated local time uses its earliest instant once; subsequent queries advance to the next calendar occurrence rather than crediting twice.
- Monetary inputs use the existing nonnegative money schema: at most four fractional digits and less than `100000000000000`. Percentage inputs allow at most six fractional digits and must be greater than zero and at most 100.
- An isolated Decimal constructor uses precision 40 and HALF_UP. Today's earned amount is rounded once to four decimals using the credited balance before releasing pending returns. Held earnings never compound.
- Return values use fixed four-decimal strings. `released` means the total credited during this occurrence, including today's earned amount and any held earnings; it is zero when crediting is disabled. Every result must remain below the monetary bound.
- Invalid schedule/money inputs throw the existing Zod validation errors. Invalid dates, percentages, unsupported local-time resolution, and monetary result overflow throw range errors. The surrounding service translates failures to its API/processing-error behavior.

## TDD and verification evidence

- Initial missing-module run failed before implementation. After adding minimal export stubs, all 14 tests failed with assertion failures demonstrating the missing behaviors. The implementation then passed all 14 cases.
- `cd apps/api; node --import tsx --test tests/investment-schedule.test.ts`: 14 passed, zero failures or skips after formatting.
- `cd apps/api; npm.cmd run test:unit`: 114 passed, zero failures or skips. This invocation used the original explicit suite list; the new focused test ran separately. An existing MockTimers experimental warning was emitted.
- `cd apps/api; npm.cmd run build`: exit 0.
- `.\node_modules\.bin\eslint.cmd apps/api/src/modules/investments/investment-schedule.ts apps/api/tests/investment-schedule.test.ts`: exit 0.
- Targeted Prettier formatting and `git diff --check` completed without errors.

No SQL/database, browser, or deployment checks are claimed by this isolated engine task.
