# Trading follow-ups implementation plan

> **For agentic workers:** Use superpowers:executing-plans to implement these tasks with focused regression tests.

**Goal:** Reject unfunded native-wallet orders before checkout, make EGP conversions use the entered EGP amount and rate while updating the saved rate and cash profit, show external card codes, cache versioned game images, and remove obsolete/missing UI copy.

**Architecture:** Keep wallet spending and conversion posting in their existing SQL transactions. Add an aggregate balance check to server quotes; creation still re-quotes and spends under wallet locks. Extend conversion input compatibly with `egpSpent`, derive USD at four decimals, and post the full converted USD to cash profit. Display decrypted external order codes through the authenticated detail response. Use the existing image version URL as a private browser cache key.

**Tech Stack:** Fastify, SQL Server, Zod, React, TanStack Query, i18next, node:test.

**Spec:** User request of 2026-10-26 and follow-up choice to enter EGP and calculate USD.

## Constraints

- Preserve existing financial operation IDs and transaction rollback behavior.
- Keep API/web commerce schemas mirrored and old USD conversion payloads valid.
- Do not apply migrations or mutate hosted data.
- Preserve all unrelated working-tree changes.

## Tasks

- [x] Add quote regression for aggregate CNY/HUAWEI shortage and exact-balance success; enforce it after quote costs are known, then verify create still checks under lock.
- [x] Add conversion tests for EGP input, calculated USD, changed stored rate/version, and full eligible USD posting; change mirrored schema, wallet service, and exchange form.
- [x] Add detail regression for encrypted external codes and render them alongside stock codes without a false empty state.
- [x] Add route regression for private immutable caching on versioned game-image URLs, then update the image response header.
- [x] Remove the legacy dashboard card and explanatory sentence; translate generated category keys and fix missing UI translation keys in both languages.
- [x] Run focused/full DB-free tests, API/web builds, lint, bundle syntax, locale parity, then update AI index/architecture/changelog.

## Review focus

- Multiple lines consuming one native wallet must be checked together.
- A wallet change between quote and create must still reject creation atomically.
- Conversion rounding to zero or an unsupported USD range must fail before writing.
- Retried conversion commands must not update the rate or profit twice.
- A cancelled order's converted sale share must still reverse its eligible USD posting.

## Execution evidence

- API `test:unit`: 72 passed, 0 failed. Includes point/Yuan shortage, exact balance, EGP-to-USD posting/rate, same-rate and zero-rounding cases, encrypted external codes and image cache headers.
- API and web production builds passed. Generated Vercel bundle rebuilt and passed `node --check`.
- Root lint passed with the existing three Fast Refresh warnings; scoped Prettier and source whitespace checks passed. Mirrored commerce contracts have identical hashes.
- Static scan of 352 literal UI translation keys found no missing English or Arabic keys; locale parity tests passed.
- SQL integration tests were not run because `TEST_DATABASE_URL` is not configured. No hosted database or deployment was changed. Browser interaction was not run.
