# PHASE 3 — AUTOMATED TEST RESULTS

**Suite File:** `backend/src/tests/phase3BranchAwareOperations.test.ts` (`dist/tests/phase3BranchAwareOperations.test.js`)  
**Execution Environment:** Isolated local PGlite (`%TEMP%\inkcrm_phase3_ops_test_*`) — zero production DB access  
**Result:** **9 / 9 PASSED, 0 FAILED (`EXIT=0`)**

---

## Detailed Phase 3 Case Results

| # | Test Case | Evidence / Verified Outcome | Status |
|---|---|---|---|
| 1 | Default-deny for unassigned user when multi-branch mode is active | All 7 operational endpoints (`/records/leads`, `/search`, `/audit`, `/documents`, `/notifications`, `/dashboard/metrics`, `/reports/lead-reports`) returned `403`; `HierarchyService.modifyRecordQuery` returned `__deny_unassigned_branch__` | **PASS** |
| 2 | Leads CRUD, activities, bulk-import, delete-preview, bulk-delete, filters-meta & lead-counts | Lead create/update/activities isolated (`403` cross-branch); BA-A spoofed bulk-import blocked (`403`); employee bulk-import blocked (`403`); BA-A cross-branch delete-preview/filters-meta/lead-counts blocked (`403`); BA-A bulk-delete targeting Branch B ID deleted `0` rows | **PASS** |
| 3 | Campaigns CRUD, allocation-stats, My Campaign, details & campaign delete cleanup isolation | Branch-owned campaigns isolated (`404` cross-branch read/delete); allocation-stats & my-campaigns cross-branch `?branchId=` blocked (`403`); Branch B private campaign returns `0` leads to Branch A; deleting Branch A campaign preserved Branch B assignment records | **PASS** |
| 4 | Global Search (`/api/v1/search`), dynamic custom module (`deals`) isolation & org-wide master module (`departments`) | Main Admin search finds both branches & filters by `?branchId=`; BA-A finds only Branch A & gets `403` on `?branchId=B`; Branch A `deals` invisible to Branch B (`404`); org-wide `departments` readable across both branches | **PASS** |
| 5 | Prevent cross-branch Team Lead assignments while preserving in-branch Team Lead hierarchy | BA-A assigning Branch B Team Lead blocked (`403`); Main Admin accidental cross-branch Team Lead blocked (`400`); same-branch Team Lead assignment succeeded (`200`) and TL-A sees subordinate's Branch A leads only | **PASS** |
| 6 | Documents upload/list/download/rename/delete & `/uploads/*` branch isolation + audit trail | Spoofed upload `branchId` blocked (`403`); valid upload stamped `branchAId`; BA-B blocked (`403`) on `?branchId=A`, download, rename, delete, and direct `/uploads/*`; BA-A download/rename/delete succeeded (`200`) with audit logs | **PASS** |
| 7 | Branch-aware notifications: same-name collision prevention & zero cross-branch leakage | Assigning Branch A lead to `"Alex"` notified ONLY Branch A's `Alex BranchA` (`branchId=branchAId`) and `0` to Branch B's `Alex BranchB`; stale Branch B notification did not leak on `GET /notifications`; cross-branch `?branchId=` returned `403` and cross-branch `PUT /:id/read` returned `404` | **PASS** |
| 8 | Audit logs, custom saved reports (`/reports/:id/run`), cross-branch transfer history preservation & WorkflowEngine | Audit logs & custom saved reports strictly branch-isolated (`403` cross-branch); WorkflowEngine stamped `branchAId` on auto-created task & notification and blocked cross-branch `assign_user`; cross-branch lead transfer preserved 100% of prior `Activity` rows | **PASS** |
| 9 | Branch-aware query performance & composite index verification across 1,000 multi-branch leads | `EXPLAIN` verified indexed execution on `custom_records` across 1,000 leads / 5 branches (`26ms`) | **PASS** |
