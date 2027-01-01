# PHASE 4 — AUTOMATED TEST RESULTS

**Suite:** `backend/src/tests/phase4CallingReporting.test.ts` (`dist/tests/phase4CallingReporting.test.js`)  
**Environment:** Isolated local PGlite (`%TEMP%\inkcrm_phase4_call_rep_test_*`) — zero production DB access  
**Result:** **9 / 9 PASSED, 0 FAILED (`EXIT=0`)**

---

## Verbatim Case Results

| # | Test Case | Verified Result | Status |
|---|---|---|---|
| 1 | Calling activities & Dashboard `recentActivities` strictly branch-isolated (zero cross-branch leak) | `BA-A acts=5 (all Branch A), MainAdmin?B acts=6 (all Branch B)`, cross-branch `/activities` = `403` | **PASS** |
| 2 | Today's Follow-ups export (`/dashboard/today-followups/export`) branch isolation & reconciliation | `Main=2, Main?A=1, BA-A=1, BA-A?B=403` | **PASS** |
| 3 | Campaign Matrix (daily/monthly/annual) + `export-leads` branch isolation & private campaign safety | `Daily/Monthly/Annual totals (Main=5, A=2, B=3)`, private campaigns hidden, cross-branch/employee exports = `403` | **PASS** |
| 4 | Funnel Analysis branch isolation, pre-cache authorization, campaign safety & export guard | `Main=5(won=2,lost=1), A=2(won=1), B=3(won=1,lost=1); pre-cache auth & export guard verified` | **PASS** |
| 5 | Telecaller Performance branch isolation, assignment scoping & pre-cache auth | `Main=5, A=2 (Alpha only), B=3 (Beta only), cross-branch=403` | **PASS** |
| 6 | Lead Reports + export branch isolation, private campaign safety & date filters | `Main=5, A=2, B=3, date filter=0 for 2020, export guards=403` | **PASS** |
| 7 | Main Admin branch comparison report (`/reports/branch-comparison`) & truthful telephony metadata | `Main Admin 200 (Org=5, A=2, B=3, telephony=tel_link_only/unfabricated); BA/Emp=403` | **PASS** |
| 8 | Cross-organization isolation & unassigned-user default-deny across all Phase 4 endpoints | `All 7 endpoints default-deny unassigned (403); cross-org branchId blocked (404)` | **PASS** |
| 9 | Performance & cache isolation across 2,000 multi-branch leads / 5 branches | `2,005 leads: dashA cold=44ms warm=3ms (A=402, B=403), branch-comp=23ms, indexed=true` | **PASS** |
