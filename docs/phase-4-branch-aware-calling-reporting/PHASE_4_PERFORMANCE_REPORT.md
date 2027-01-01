# PHASE 4 — PERFORMANCE & INDEX VERIFICATION REPORT

**Environment:** Local Node.js + isolated PGlite (measured directly during Phase 4 Test 9 and `performanceAndSafety.test.js`)

---

## 1. Actual Measured Phase 4 Results (2,005 Leads Across 5 Real Branches)

| Operation | Dataset | Cold Latency | Warm Cache Latency | Cache Header | Index Usage (`EXPLAIN`) |
|---|---|---|---|---|---|
| `GET /api/v1/dashboard/metrics` (Branch Admin A) | 2,005 org leads / 402 in Branch A | **`44 ms`** | **`3 ms`** | `MISS` -> `HIT` | Indexed branch scan (`indexed=true`) |
| `GET /api/v1/reports/branch-comparison` (Main Admin, 5 branches) | 2,005 org leads across 5 branches | **`23 ms`** (single-pass `GROUP BY branch_id`) | Cached 30s (`reports:branch-comp`) | `MISS` | Single SQL pass, zero N+1 |
| `performanceAndSafety.test.js` Endurance (100 concurrent virtual users) | Synthetic multi-tenant workload | **`406 ms` total** (**`4.06 ms/req`** avg) | — | — | Heap Delta: `9.02 MB` |

---

## 2. Query & Cache Efficiency Checks

- **Zero N+1 Queries:** `/reports/branch-comparison` executes one aggregated `GROUP BY branch_id` SQL query over `custom_records` and one `GROUP BY branch_id` over `users` in parallel (`Promise.all`), regardless of whether an organization has 2, 10, or 100 branches.
- **Branch-Isolated Cache Invalidation:** `CacheInvalidators` in `backend/src/utils/cache.ts` now purges `reports:(matrix|matrix-totals|regcamps|lead|branch-comp)`, `funnel`, `teleperf`, and `gsearch` keys cleanly upon data mutations while keeping single-flight protection active.
- **Honest Scalability Caveat:** Live 50–100 branch concurrent load testing on the 2-vCPU production VPS against PostgreSQL 18 (`appdb`) has **NOT** been executed yet; these measurements reflect isolated local PGlite verification only.
