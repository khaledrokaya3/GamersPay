# REVIEW_07_FILE_MANIFEST: File Manifest, Export Surface & Cryptographic Hashes (Review Round 3 Regenerated)

This manifest records all new, modified, and test files introduced on branch `entry-mode-golive`, along with their SHA-256 cryptographic hashes and exported surfaces.

---

## 1. Cryptographic Hashes of Shared Contracts & Schemas

| File Path                                               | Description                            | SHA-256 Hash                                                       | Parity Status |
| :------------------------------------------------------ | :------------------------------------- | :----------------------------------------------------------------- | :-----------: |
| `apps/api/src/shared/entry-mode.ts`                     | API Entry Mode Contracts & Zod Schemas | `F624B0BBA25F2CF3DCB64329DE272DA5AA11A30328D1D4949E01B11C547CBA78` |   **MATCH**   |
| `apps/web/src/contract/entry-mode.ts`                   | Web Entry Mode Contracts & Types       | `F624B0BBA25F2CF3DCB64329DE272DA5AA11A30328D1D4949E01B11C547CBA78` |   **MATCH**   |
| `apps/api/src/shared/commerce.ts`                       | Shared Commerce Types & Schemas        | `FE1B7F09AA3FB33D2216E290AEA54C487CBDE31C9470D7F4E12E2A90F07DECC5` |   **MATCH**   |
| `apps/web/src/contract/commerce.ts`                     | Web Commerce Types & Schemas           | `FE1B7F09AA3FB33D2216E290AEA54C487CBDE31C9470D7F4E12E2A90F07DECC5` |   **MATCH**   |
| `apps/api/src/shared/errors.ts`                         | API Error Codes                        | `1F05F05A52FE0B24990B762CBC5EBB634A38E7E47E75B0DCF59D49BB5D9CF2A2` |   **MATCH**   |
| `apps/web/src/contract/errors.ts`                       | Web Error Codes                        | `1F05F05A52FE0B24990B762CBC5EBB634A38E7E47E75B0DCF59D49BB5D9CF2A2` |   **MATCH**   |
| `apps/api/sql/20261102-entry-mode.sql`                  | Production Migration Upgrade Script    | `6E0C2431D7054EB130879AA51852A357A3C266624B606A0A88B3D800A8131BAE` |       -       |
| `docs/DATABASE_SCHEMA.sql`                              | Authoritative Fresh Schema Authority   | `20B57E779E312A152EEFD7040DBB1842A2CD958C971833F81505C3B80064D7D3` |       -       |
| `apps/api/src/modules/entry-mode/entry-mode.service.ts` | Entry Mode Backend Domain Service      | `D389E6F2BBB4F6EFB9376043133D74B330F056C18AF87172D2F6C8220DB58A02` |       -       |
| `apps/web/src/features/entry-mode/EntryModePage.tsx`    | Web Multi-Tab Entry Mode Page          | `C3B3CF7871853CEEB58F3042AD3B808D76E4EAE61EE847F79D196DAC2C23AB6C` |       -       |

---

## 2. Exhaustive File List by Category

### Database & Migrations

1. `apps/api/sql/20261102-entry-mode.sql` (created):
   - Upgrade script creating 8 `entry_mode_*` draft and audit tables, adding `dbo.debts.is_opening`, adding bot opening deposit tracking (`opening_usd_deposit`, `opening_egp_deposit`, `opening_egp_rate decimal(28,12)`), and trigger `TR_entry_mode_audit_snapshots_immutable`.
2. `docs/DATABASE_SCHEMA.sql` (modified):
   - Authoritative rebuild schema updated with identical table structures, CHECK constraints, and triggers.

### Backend Application & Shared Kernel

3. `apps/api/src/shared/entry-mode.ts` (created):
   - Exported schemas: `entryModeSectionSchema`, `entryModeBalancesDraftSchema`, `entryModeEgpLotDraftSchema`, `entryModeStockDraftInputSchema`, `entryModeStockItemViewSchema`, `entryModeDebtDraftSchema`, `entryModeBillDraftSchema`, `entryModeInvestmentDraftSchema`, `entryModeStatusDtoSchema`, `entryModeValidationIssueSchema`, `entryModePreviewDtoSchema`, `goLiveInputSchema`.
4. `apps/api/src/shared/errors.ts` (modified):
   - Exported: `ErrorCode.ENTRY_MODE_ACTIVE`.
5. `apps/api/src/shared/audit.ts` (modified):
   - Exported: `AuditAction.EntryModeDraftUpdate`, `AuditAction.EntryModeGoLive`, `AuditAction.WalletEquityCorrection`.
6. `apps/api/src/shared/commerce.ts` (modified):
   - Exported: `equityCorrectionInputSchema`, `EquityCorrectionInput`.
7. `apps/api/src/shared/index.ts` (modified):
   - Re-exports `./entry-mode`.
8. `apps/api/src/modules/entry-mode/entry-mode.service.ts` (created):
   - Exported class: `EntryModeService`.
   - Key methods: `getStatus`, `isEntryModeActiveCached`, `invalidateCache`, `assertEntryModeActive`, `updateDraftBalances`, `addEgpLot`, `deleteEgpLot`, `addStockDraft`, `deleteStockDraft`, `listStockDraft`, `addDebtDraft`, `deleteDebtDraft`, `listDebtDraft`, `addBillDraft`, `deleteBillDraft`, `listBillDraft`, `addInvestmentDraft`, `deleteInvestmentDraft`, `listInvestmentDraft`, `confirmSection`, `preview`, `goLive`.
9. `apps/api/src/modules/entry-mode/entry-mode-oracle.ts` (created):
   - Independent zero-dependency calculation oracle: `calculateOpeningCapital`, `simulateConversion`, `simulateStockSale`, `simulateDebtRepayment`.
10. `apps/api/src/routes/entry-mode.ts` (created):
    - Exported Fastify plugin: `entryModeRoutes`.
11. `apps/api/src/create-app.ts` (modified):
    - Global route-gate hook enforcing Entry Mode isolation with cached check and fail-closed handling, registered before session auth hook.
12. `apps/api/src/context.ts` (modified):
    - Composes `EntryModeService` into application context.
13. `apps/api/src/modules/wallets/wallet.service.ts` (modified):
    - Task 3A conversion profit leak fix (splitting USD by lot income eligibility).
    - Task 7 `equityCorrection` method.
14. `apps/api/src/modules/finance/finance.service.ts` (modified):
    - Opening debt repayment specificity (`debt.is_opening` determines `profitEligible = false`; restored manual debt profit eligibility `profitEligible = (currency === 'USD')`).
15. `apps/api/src/modules/reports/reports.service.ts` (modified):
    - Factored `opening_usd_deposit` and converted `opening_egp_deposit` into `botUnspentTotalUsd`.
16. `apps/api/src/modules/bot/bot-sync.service.ts` (modified):
    - Factored `opening_usd_deposit` into unspent balance and depleted it via `GearUpPurchased`.
17. `apps/api/src/modules/investments/investment-funding.ts` (modified):
    - Added `N'EquityCorrection'` to `availableEgpLotsQuery`.
18. `apps/api/src/modules/backup/backup.service.ts` (modified):
    - Backs up and restores draft tables during Entry Mode.

### Web Frontend & UI

19. `apps/web/src/contract/entry-mode.ts` (created):
    - Byte-for-byte mirror of API shared entry-mode contracts.
20. `apps/web/src/contract/commerce.ts` (modified):
    - EquityCorrection schemas and types.
21. `apps/web/src/contract/audit.ts` (modified):
    - Audit actions for entry mode and equity correction.
22. `apps/web/src/contract/errors.ts` (modified):
    - `ErrorCode.ENTRY_MODE_ACTIVE`.
23. `apps/web/src/features/entry-mode/EntryModePage.tsx` (created):
    - Full-featured React component for 6-tab Entry Mode data management.
24. `apps/web/src/app/gate.tsx` (modified):
    - Client-side navigation gate permitting setup routes and blocking operational routes.
25. `apps/web/src/app/router.tsx` (modified):
    - Mounts `/entry-mode` route.
26. `apps/web/src/locales/en.json` & `apps/web/src/locales/ar.json` (modified):
    - Bilingual translations for Entry Mode tabs, badges, validation issues, and buttons.

### Automated Tests

27. `apps/api/tests/entry-mode-oracle.test.ts` (created):
    - Unit tests verifying the independent financial oracle.
28. `apps/api/tests/entry-mode-stress-oracle.test.ts` (created):
    - 20,000 randomized trial stress test verifying conversion lot splits and zero lost cents, plus real SQL mixed-rate conversion.
29. `apps/api/tests/wallet-conversion-profit.test.ts` (created):
    - Verifies Task 3A conversion profit fix.
30. `apps/api/tests/contract-parity.test.ts` (created):
    - Verifies SHA-256 byte-for-byte parity between API and Web contracts.
31. `apps/api/tests/entry-mode-backend.test.ts` (created):
    - 23 subtests on disposable LocalDB covering isolation, validation, concurrency, Go Live, stock lifecycles, route gate injection, debt capital neutrality, bot deposit depletion, Cairo midnight rollover across two disposable DBs, stage rollback across 8 stages, and draft validation.
32. `apps/api/tests/entry-mode-lifecycle-localdb.test.ts` (created):
    - Full end-to-end lifecycle test on disposable LocalDB.
33. `apps/api/tests/equity-correction-localdb.test.ts` (created):
    - Full test suite for post-go-live EquityCorrection flow.
34. `apps/api/tests/wallet-unit.test.ts` (modified):
    - Line 210 updated to `profitEligible: false` per owner decision.
35. `apps/web/tests/entry-mode.test.tsx` (created):
    - React component test suite for Entry Mode page.

### Documentation & Runbooks

36. `RUNBOOK_STARTUP.md` (modified):
    - Primary operator runbook with fresh rebuild as authority, real env vars, pre-go-live external backup instructions, bot reconciliation worked example, and removal of post-cutover resets ("once live, always live").
37. `docs/review/REVIEW_00_SUMMARY.md` through `REVIEW_07_FILE_MANIFEST.md`:
    - Full Review Pack documents regenerated for Review Round 3.
38. `README.md` (restored):
    - Restored byte-for-byte to base commit `a9f3cc2`.
