# PHASE 6 — SCALABILITY TEST REPORT
## Multi-Branch Scaling Across 5, 10, 25, 50 & 100 Branches (Up to 50,000 Leads)

**Benchmark Suite:** `backend/src/tests/phase6ScalabilityBenchmark.test.ts`  
**Command:** `node dist/tests/phase6ScalabilityBenchmark.test.js`  
**Engine Tested:** Isolated local PGlite (PostgreSQL-compatible single-process WASM engine — **local synthetic benchmark only; NOT a substitute for production PostgreSQL 18 multi-user VPS load testing**)  
**Status:** **6 / 6 SCALE SCENARIOS + 3 / 3 EXPLAIN (ANALYZE, BUFFERS) PASSED**

---

## 1. Exact Measured Latency Across All 6 Branch & Volume Scenarios (ms)

All scenarios tested real HTTP requests through the full Express middleware + auth + branchScope + PostgreSQL stack (`Connection: close`, cold cache except `Dash (Warm)`):

| Metric / Endpoint | 5 br × 10,000 (50k) | 10 br × 2,000 (20k) | 10 br × 5,000 (50k) | 25 br × 1,000 (25k) | 50 br × 500 (25k) | 100 br × 500 (50k) |
|---|---:|---:|---:|---:|---:|---:|
| **GET `/branches` (List All)** | 174.6 ms | 132.6 ms | 170.4 ms | 123.8 ms | 162.4 ms | 221.6 ms |
| **Dashboard (Single Branch, Cold)** | 111.1 ms | 47.5 ms | 60.7 ms | 38.9 ms | 32.7 ms | 37.0 ms |
| **Dashboard (Single Branch, Warm HIT)** | 9.4 ms | 6.2 ms | 6.8 ms | 6.2 ms | 6.5 ms | 7.4 ms |
| **Dashboard (All Branches, Cold)** | 220.6 ms | 99.1 ms | 218.5 ms | 152.1 ms | 139.1 ms | 296.1 ms |
| **Leads List (`limit=10`, Single Branch)** | 76.1 ms | 36.9 ms | 50.3 ms | 35.5 ms | 29.4 ms | 28.1 ms |
| **Lead Search (Single Branch)** | 222.2 ms | 62.4 ms | 124.8 ms | 49.4 ms | 33.3 ms | 32.1 ms |
| **Create Lead (`POST /records/leads`)** | 81.5 ms | 34.2 ms | 35.0 ms | 32.9 ms | 37.3 ms | 39.4 ms |
| **Assign Lead (`PUT /records/leads/:id`)** | 30.0 ms | 27.4 ms | 21.9 ms | 21.2 ms | 23.6 ms | 20.6 ms |
| **Campaigns List (Single Branch)** | 20.8 ms | 17.8 ms | 18.3 ms | 17.8 ms | 17.2 ms | 34.3 ms |
| **Lead Reports (`limit=20`, Single Branch)** | 195.8 ms | 54.0 ms | 137.6 ms | 39.4 ms | 37.4 ms | 54.5 ms |
| **Funnel Analytics (Daily, Single Branch)** | 729.1 ms | 148.9 ms | 331.5 ms | 81.5 ms | 53.4 ms | 57.5 ms |
| **Users List (Single Branch)** | 19.8 ms | 12.3 ms | 10.3 ms | 10.9 ms | 10.5 ms | 9.2 ms |
| **Branch Comparison (`All Branches`)** | 806.2 ms | 340.5 ms | 865.2 ms | 422.7 ms | 450.3 ms | 896.2 ms |
| **Today's Follow-ups Export** | 38.2 ms | 20.4 ms | 21.4 ms | 19.5 ms | 17.6 ms | 14.8 ms |
| **Notifications (Branch Admin)** | 15.2 ms | 14.3 ms | 12.2 ms | 14.2 ms | 14.2 ms | 12.3 ms |
| **Branch Switching (3 Sequential Switches)** | 233.3 ms | 113.9 ms | 151.9 ms | 85.3 ms | 77.6 ms | 72.7 ms |
| **Process RSS Memory After Scenario** | 330.9 MB | 332.2 MB | 336.3 MB | 336.9 MB | 337.1 MB | 319.0 MB |

---

## 2. Scaling Observations & High-Concurrency Endurance

1. **Branch Partitioning Scales Favorably as Branch Count Grows:**
   - Single-branch operations (`Dashboard`, `Leads`, `Search`, `Lead Report`, `Funnel`, `Export`) scale with **per-branch row count**, NOT total organization row count! At `100 branches × 500 leads = 50,000 total leads`, single-branch Leads listing took `28.1 ms`, Dashboard cold took `37.0 ms` (`7.4 ms` warm), and Funnel Analytics took `57.5 ms`.
2. **Organization-Wide Aggregations Scale Linearly with Total Org Rows (Zero N+1):**
   - `GET /api/v1/reports/branch-comparison` executes ONE grouped query over `custom_records` (`GROUP BY COALESCE(branch_id, '__unassigned__')`) and ONE grouped query over `users`, regardless of whether the org has 5 or 100 branches (`806.2 ms` for 50k leads across 5 branches vs `896.2 ms` for 50k leads across 100 branches — only `+11%` overhead for 20× more branches) and is protected by a 30s single-flight cache.
3. **Memory Stability:**
   - Node.js RSS remained flat between `319.0 MB` and `337.1 MB` across all 6 scenarios (start RSS `51.3 MB`, end RSS `319.2 MB`, well below the 1 GB PM2 restart threshold).
4. **Concurrent Virtual Users (`performanceAndSafety.test.js`):**
   - 40 VUs: `147 ms` (`3.67 ms/req`) | 75 VUs: `239 ms` (`3.19 ms/req`) | 100 VUs: `307 ms` (`3.07 ms/req`).

---

## 3. Honest Limitations & Production Capacity Disclaimer

- **Local PGlite vs. Production PostgreSQL 18 (2-vCPU / 8 GB VPS):** These timings come from local single-process WASM PGlite with synthetic rows. Native PostgreSQL 18 is typically faster on single-query CPU execution, **but** shared 2-vCPU VPS contention, concurrent multi-user sessions, real network latency, and full multi-hundred-thousand-row production datasets (`appdb` is ~1.97 GB) behave differently.
- **Not Verified at 100 Branches × 10,000 Leads = 1,000,000 Rows Locally:** Local testing verified up to **100 branches (50,000 total leads)** and **10,000 leads/branch (5 branches = 50,000 total leads)** safely without destabilizing the workstation.
- **Before Operating 50–100 Branches in Production:** Run an isolated staging load test on native PostgreSQL 18 matching target concurrent users; at >200,000 org rows, consider materialized/scheduled branch summary rollups for `branch-comparison` and `funnel-analytics` and upgrading VPS CPU beyond 2 vCPUs.
