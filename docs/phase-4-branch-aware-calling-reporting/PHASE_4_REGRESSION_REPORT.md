# PHASE 4 — FULL REGRESSION REPORT

**Execution Date:** 2027-01-01  
**Final Exit Summary:** `SUMMARY_EXITS: BE=0 FE=0 P4=0 P3=0 P2=0 P1=0 WF=0 PERF=0`

---

## Complete Automated Regression Matrix

| # | Test Suite / Build | Baseline | Phase 4 Run | Failed | Exit Code | Status |
|---|---|---|---|---|---|---|
| 1 | Phase 4 Calling, Reporting & Analytics (`phase4CallingReporting.test.js`) | *New* | **9 / 9** | 0 | `0` | **PASS** |
| 2 | Phase 3 Branch-Aware Operations (`phase3BranchAwareOperations.test.js`) | 9 / 9 | **9 / 9** | 0 | `0` | **PASS** |
| 3 | Phase 2 Multi-Branch Foundation (`phase2MultiBranch.test.js`) | 11 / 11 | **11 / 11** | 0 | `0` | **PASS** |
| 4 | Phase 1 & 1.1 Security & Safety (`phase1SecuritySafety.test.js`) | 13 / 13 | **13 / 13** | 0 | `0` | **PASS** |
| 5 | Workflow Engine (`workflowEngine.test.js`) | 13 / 13 | **13 / 13** | 0 | `0` | **PASS** |
| 6 | Performance & Safety (`performanceAndSafety.test.js`) | 21 / 21 | **21 / 21** | 0 | `0` | **PASS** |
| 7 | Backend TypeScript Build (`cd backend; npm run build`) | Exit 0 | **Exit 0** | 0 | `0` | **PASS** |
| 8 | Frontend Production Build (`cd frontend; npm run build`) | Exit 0 | **Exit 0** | 0 | `0` | **PASS** |
| **Total** | **Combined Automated Assertions** | **67 / 67** | **76 / 76** | **0** | **`0`** | **PASS** |

---

## Notable Mid-Run Fix Verified by Full Re-Run

During the initial Phase 4 test run, Test 9 exposed that `/reports/branch-comparison` summed only registered `branches` rows + `__unassigned__`, potentially omitting records carrying any orphaned/non-matching `branch_id`. Fixed immediately in `backend/src/routes/reportRoutes.ts` so all non-matching branch keys fold into `unassigned` and `organizationTotals` reconciles 100%, then rebuilt and re-ran **all 6 test suites** (`76 / 76 PASSED`).
