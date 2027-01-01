# NovaLeadNexa — Multi-Branch Scalability & Performance Assessment

**Audit Date:** 2027-01-01  
**Target Scale Evaluated:** 10 Branches (initial configurable limit) → 50 Branches → 100+ Branches  
**Current Verified Production Hardware:** 2-vCPU / 8 GB RAM Ubuntu VPS (`appdb` PostgreSQL 18 + PM2 `inkcrm-backend` 1 fork instance, co-hosted with 6 other PM2 apps and 22 Docker containers)

> **Evidence Discipline:** No 100-branch load test has been executed against production or staging. Capacity assessments below are derived from verified source code, query patterns, index definitions, connection-pool settings, and prior 10k–100k synthetic benchmarks in `backend/src/tests/performanceAndSafety.test.ts`. **100-branch capacity MUST NOT be claimed in production without dedicated load testing on target hardware.**

---

## 1. Verified Current Performance Architecture

| Component | Verified Setting / Pattern | Evidence |
|---|---|---|
| **DB Connection Pool** | `pg.Pool`: `max = 15` (env `PG_POOL_MAX`, clamped 4..30), `statement_timeout = 25s`, `query_timeout = 28s`, `max_parallel_workers_per_gather = 0` (to prevent 2-vCPU saturation) | `backend/src/config/postgres.ts:138-174` |
| **Process Model** | PM2 `fork` mode, `instances: 1`, `max_memory_restart: '1G'`, single Node.js event loop | `ecosystem.config.cjs` |
| **Caching Layer** | In-process `MemoryCache` (LRU max 2,500 keys, single-flight `getOrSet`, 15s report invalidation cooldown) | `backend/src/utils/cache.ts` |
| **Core Table (`custom_records`)** | Single JSONB table holding ALL modules + ~33 indexes (including GIN on `data` and 16 composite/partial expression indexes) | `backend/src/config/postgres.ts`, `backend/sql/*.sql` |
| **Background Jobs** | None (no BullMQ/Agenda/cron worker). Only startup one-time migration & background `CREATE INDEX CONCURRENTLY` on boot. | `backend/src/server.ts`, `postgres.ts` |
| **Pagination & Fast Paths** | `/records/leads` uses `LATERAL + UNION` fast-path on default sort; `/my-campaigns/details` uses `MATERIALIZED` CTE; `/lead-reports` uses SQL `GROUP BY` + `LIMIT/OFFSET` (except `export=true` which fetches all matching rows into Node RAM). | `recordRoutes.ts`, `reportRoutes.ts` |

---

## 2. Scale Tier Assessment (10 vs. 50 vs. 100+ Branches)

### Tier 1: Up to 10 Branches (Estimated: ~50–150 Users, ~500k–2M `custom_records`, ~10k–30k Calls/Day)
- **Verdict: VIABLE on current architecture with targeted Phase 1–3 indexing & scoping changes.**
- **Why it works**:
  - Adding `branch_id` column + branch-leading composite indexes actually **improves** query latency for Branch Admins and Employees compared to today, because every branch query scans ~1/10th of the rows instead of the full organization!
  - Single-flight `serverCache` with `branchId`-scoped keys prevents cache stampedes across 10 branches.
- **Risks even at 10 branches (Must Address)**:
  1. **Unbounded `export=true` in `/lead-reports` and `/campaign-matrix/export-leads`**: If Main Admin exports 100,000+ rows across all 10 branches at once, Node.js RSS can spike past PM2's `1G` limit and trigger an OOM restart. **Mitigation**: Stream/cap synchronous exports or require date/branch narrowing above a configurable row threshold (e.g., 25,000 rows).
  2. **`MemoryCache` `maxSize = 2500` key pressure**: Multiplying filter combinations (`period × metric × campaign × user × role`) by 10 branches increases cache churn. **Mitigation**: Raise `CACHE_MAX_ENTRIES` to `5000–10000` (monitor heap) and keep TTLs short (30–60s).
  3. **Write amplification on `custom_records` (33+ indexes)**: Adding 5 branch indexes brings total indexes near ~38, slowing bulk Excel imports (`POST /leads/bulk-import`). **Mitigation**: Audit `pg_stat_user_indexes` on production to retire truly unused legacy single-column indexes, and batch bulk imports in chunks of 500–1,000 rows.

### Tier 2: 50 Branches (Estimated: ~250–750 Users, ~2M–10M `custom_records`, ~50k–150k Calls/Day)
- **Verdict: REQUIRES ARCHITECTURAL OPTIMIZATIONS + DEDICATED VPS RESOURCES (Not viable on shared 2-vCPU VPS).**
- **Bottlenecks identified from verified code**:
  1. **Main Admin Consolidated Reports (`/campaign-matrix` with `branchId=ALL`, `period=monthly|annually`)**:
     - Currently pulls all matching dialed rows from PostgreSQL into Node.js memory and buckets them in JavaScript loops (`reportRoutes.ts:250-950`). At 50 branches × 100k calls/month = 500k–1M rows, pulling rows into Node.js will exceed `statement_timeout = 25s` and crash the 1 GB PM2 heap!
     - **Required fix**: Move consolidated Daily/Weekly/Monthly/Annual branch aggregations into **PostgreSQL `GROUP BY` SQL queries** backed by **`call_logs`** + a **daily pre-aggregated summary table (`branch_daily_metrics`)** updated incrementally or via scheduled rollup job.
  2. **Shared VPS CPU/RAM Contention**:
     - Current VPS has 2 vCPUs shared with 6 other PM2 apps and 22 Docker containers. 50 branches of concurrent telecallers + Main Admin reporting requires a dedicated 4–8 vCPU / 16 GB RAM server (or separate DB host).
  3. **Single PM2 Fork + In-Memory Cache**:
     - Single Node process saturates 1 CPU core under high concurrent JWT/bcrypt/JSON serialization load. Moving to PM2 cluster mode (`instances: 2–4`) requires replacing process-local `MemoryCache` with **Redis** so cache invalidations remain coherent across workers!
  4. **JSONB Expression Indexes & Table Bloat**:
     - `custom_records` with `idx_cr_data_gin` + 35+ indexes on 5M+ rows causes heavy autovacuum pressure and disk I/O. **Mitigation**: Keep high-velocity calling events strictly in normalized **`call_logs`** (small fixed columns, zero JSONB GIN overhead!), NOT inside `custom_records`.

### Tier 3: 100+ Branches (Estimated: ~500–2,000+ Users, 10M–50M+ Records, 150k–500k+ Calls/Day)
- **Verdict: REQUIRES TABLE PARTITIONING, ROLLUP TABLES, REDIS, CONNECTION POOLER (PgBouncer), AND ASYNC EXPORTS.**
- **Required Architectural Additions (Designed for Clean Future Activation without Schema Redesign)**:
  1. **Range Partitioning on `call_logs` (by `started_at` month)** — keeps active-month indexes hot in RAM and makes historical retention/archiving instant.
  2. **List/Hash Partitioning or Archival Policy on `custom_records`** — separate raw uncalled campaign rows (`Yet To Call`) or archive completed old campaigns so active pipeline queries stay fast.
  3. **Pre-Aggregated Rollup Tables (`branch_daily_metrics`, `user_daily_metrics`)** — Main Admin 100-branch consolidated Annual/Monthly/Weekly/Daily dashboards read <10,000 rollup rows in <15ms instead of scanning millions of raw rows.
  4. **PgBouncer (Transaction Pooling)** — prevents connection exhaustion when scaling backend to multiple Node workers (`4 workers × 15 pool = 60` connections without PgBouncer).
  5. **Redis Cache + BullMQ Async Job Queue** — moves heavy bulk imports (`200mb` JSON payloads!), bulk deletes, and large Excel exports off the synchronous HTTP request thread.
  6. **Read Replica** (optional at 100+ branches) — routes heavy Main Admin analytical reports & exports to a PostgreSQL read replica so telecaller writes never slow down.

---

## 3. Summary Bottleneck Matrix

| Area | Current State | 10 Branches | 50 Branches | 100+ Branches |
|---|---|---|---|---|
| **Branch Filtering (`branch_id`)** | Missing | Add `branch_id` column + composite indexes | Same + SQL `GROUP BY` | Same + partitioning |
| **Calling Volume** | JSONB `dialHistory[<=30]` | Move to normalized `call_logs` table | `call_logs` + daily rollups | Monthly-partitioned `call_logs` + rollups |
| **Consolidated Reports** | JS-side aggregation in Node | Acceptable with `branch_id` & 30s cache | **Bottleneck** → move to SQL / rollup table | Rollup table + read replica |
| **Caching** | Single-process `MemoryCache` (2500 keys) | Increase limit to 5000–10000 + branch key | **Must move to Redis** for PM2 cluster | Redis + structured invalidation |
| **DB Pool** | `pg.Pool` max=15 | Sufficient (15–20) | Increase + PgBouncer | PgBouncer + separate DB server |
| **Exports & Bulk Import** | Synchronous in HTTP handler (`200mb` body) | Add row caps + chunked SQL inserts | **Must become async queue (BullMQ)** | Async queue + object storage download |
| **Load Test Verification** | 100k single-branch synthetic test only | **Required before Phase 5 go-live** | **Not Verified — Load test required** | **Not Verified — Load test required** |
