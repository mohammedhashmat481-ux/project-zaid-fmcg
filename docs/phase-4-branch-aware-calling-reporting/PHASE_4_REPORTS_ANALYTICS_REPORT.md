# PHASE 4 — REPORTS & ANALYTICS BRANCH-AWARENESS REPORT

**Primary Files:** `backend/src/routes/reportRoutes.ts`, `backend/src/routes/dashboardRoutes.ts`, `backend/src/services/reportBuilder.ts`, `backend/src/utils/cache.ts`

---

## 1. Existing Reports & Analytics Coverage Matrix

| Report / Analytics Endpoint | Main Admin Scope | Branch Admin Scope | Employee Scope | Cache Key Branch-Isolated | Export / Cross-Branch Guard |
|---|---|---|---|---|---|
| `GET /api/v1/dashboard/metrics` (Lead Status Distribution, KPI Totals, Deals, Follow-ups, Recent Activities) | Org-wide or `?branchId=` | Own branch only | Own hierarchy in own branch | Yes (`dash:metrics:{org}:...:b:{branch}`) | `403` cross-branch / unassigned |
| `GET /api/v1/dashboard/today-followups/export` (User-wise Today's Follow-up Report) | Org-wide or `?branchId=` | Own branch only | Own hierarchy in own branch | Uncached live SQL | `403` cross-branch / unassigned |
| `GET /api/v1/reports/campaign-matrix` (Daily / Monthly / Annual Calling & Conversion Matrix) | Org-wide or `?branchId=` | Own branch only | Own hierarchy in own branch | Yes (`reports:matrix:{org}:...:b:{branch}` + `regcamps` + `matrix-totals`) | `403` cross-branch / unassigned |
| `GET /api/v1/reports/campaign-matrix/export-leads` | Org-wide or `?branchId=` | Own branch only (if permitted) | Blocked (`403`) unless granted report menu | Shares branch-scoped matrix cache | `403` cross-branch / unauthorized |
| `GET /api/v1/reports/lead-reports` (+ `?export=true`) | Org-wide or `?branchId=` | Own branch only | Own hierarchy in own branch (export `403` unless permitted) | Yes (`reports:lead:{org}:{...userScopeKey:b:branch...}`) | `403` cross-branch / unauthorized |
| `GET /api/v1/reports/telecaller-performance` (Executive / Telecaller Performance) | Org-wide or `?branchId=` | Own branch only | Own hierarchy in own branch | Yes (`teleperf:{org}:b:{branch}:...`, checked **after** auth) | `403` cross-branch / unassigned |
| `GET /api/v1/reports/branch-comparison` (**NEW** Main Admin Branch Comparison) | Org-wide per-branch + consolidated totals + date filters | Blocked (`403`) | Blocked (`403`) | Yes (`reports:branch-comp:{org}:{from}:{to}`) | Main Admin ONLY (`403` others) |
| `GET /api/v1/reports/:id/run` (Saved Custom Report Definitions) | Org-wide or `?branchId=` | Own branch only | Own hierarchy in own branch | Uncached live aggregation | `403` cross-branch / unassigned |

---

## 2. Campaign Dropdown & Assignment Isolation Fixed in Phase 4

Prior to Phase 4, private branch campaign names could appear in `campaignsList` dropdowns across `/campaign-matrix`, `/funnel-analytics`, `/telecaller-performance`, and `/lead-reports`, and `campaignassignments` counts were not filtered by `branch_id`. Phase 4 scoped all four campaign list queries (`branch_id IS NULL OR branch_id = $N`) and both assignment queries (`AND branch_id = $N`), verified in Phase 4 Tests 3, 4, 5, and 6.
