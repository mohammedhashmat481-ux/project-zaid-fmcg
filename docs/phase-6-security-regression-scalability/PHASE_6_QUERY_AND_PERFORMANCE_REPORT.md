# PHASE 6 — QUERY & PERFORMANCE REPORT
## Branch-Aware Query Audit, Before/After Optimization & PostgreSQL EXPLAIN Plans

**Benchmark Dataset for EXPLAIN Plans:** 100 active branches × 500 leads/branch = **50,000 leads** (plus 100 campaigns)  
**Database Engine:** Isolated local PGlite (`ANALYZE custom_records` run prior to EXPLAIN)  
**Status:** **PASS — COMPOSITE INDEXES VERIFIED ACTIVE; 34× LEADS PAGINATION SPEEDUP CONFIRMED**

---

## 1. Confirmed Performance Defect Found & Fixed in Phase 6

### Before Fix (`5br_x_10k` — 50,000 total leads, 10,000 in target branch)
- `GET /api/v1/records/leads?branchId=<target>&page=1&limit=10`: **`2,591.5 ms`** (`[WARN] [SLOW REQUEST >300ms]`)
- **Root Cause:** `recordRoutes.ts` executes a `CROSS JOIN LATERAL` per status synonym ordered by `created_at DESC LIMIT 10`. The Phase 2 composite index `idx_cr_org_branch_mod_status` covered `(organization_id, branch_id, module_id, LOWER(TRIM(data->>'status')))` without a trailing `created_at DESC`, forcing an in-memory sort across matching rows per synonym. Additionally, the fast-path `SELECT` projection omitted `r.branch_id`.

### After Fix
- Added trailing `created_at DESC` to `idx_cr_org_branch_mod_status` in `backend/sql/2027-01-01_phase2_multi_branch_foundation.sql` and `backend/src/config/postgres.ts`.
- Added `r.branch_id` -> `branchId` to the fast-path `GET /api/v1/records/leads` projection in `backend/src/routes/recordRoutes.ts`.
- **Measured After Fix (`5br_x_10k`):** **`76.1 ms`** (**34.0× faster**).
- **Measured After Fix (`100br_x_500`):** **`28.1 ms`**.

---

## 2. Actual PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` Execution Plans (100 Branches / 50,000 Leads)

### Plan 1 — Branch-Scoped Leads Pagination (`idx_cr_org_branch_mod_created`)
- **Index Used:** `Index Scan using idx_cr_org_branch_mod_created on custom_records`
- **Planning Time:** `1.624 ms` | **Execution Time:** **`0.465 ms`** | **Shared Buffers:** `hit=5` (0 disk reads)
```text
Limit  (cost=0.41..19.29 rows=10 width=213) (actual time=0.098..0.281 rows=10.00 loops=1)
  Buffers: shared hit=5
  ->  Index Scan using idx_cr_org_branch_mod_created on custom_records  (cost=0.41..919.43 rows=487 width=213) (actual time=0.086..0.229 rows=10.00 loops=1)
        Index Cond: ((organization_id = '<orgId>') AND (branch_id = '<branchId>') AND (module_id = '<leadModId>'))
        Index Searches: 1
        Buffers: shared hit=5
```

### Plan 2 — Branch-Scoped Status Filter (`idx_cr_org_branch_mod_status`)
- **Index Used:** `Index Scan using idx_cr_org_branch_mod_status on custom_records`
- **Planning Time:** `1.639 ms` | **Execution Time:** **`0.341 ms`** | **Shared Buffers:** `hit=30` (0 disk reads)
```text
GroupAggregate  (cost=0.41..123.64 rows=1 width=36) (actual time=0.286..0.290 rows=1.00 loops=1)
  Buffers: shared hit=30
  ->  Index Scan using idx_cr_org_branch_mod_status on custom_records  (cost=0.41..123.47 rows=62 width=180) (actual time=0.056..0.198 rows=64.00 loops=1)
        Index Cond: ((organization_id = '<orgId>') AND (branch_id = '<branchId>') AND (module_id = '<leadModId>') AND (lower(TRIM(BOTH FROM (data ->> 'status'))) = 'hot leads'))
        Index Searches: 1
        Buffers: shared hit=30
```

### Plan 3 — Org-Wide 100-Branch Comparison Single-Pass `GROUP BY`
- **Plan:** `HashAggregate` (1 batch, `32 kB` memory) over single-pass scan of the organization's `50,001` rows (returning all 100 branch buckets in one query — zero N+1).
- **Planning Time:** `1.389 ms` | **Execution Time:** **`184.064 ms`**
- **Note:** Because 99.8% of the table in this isolated DB belonged to the single tested organization, PostgreSQL's planner appropriately chose a single sequential scan over index-plus-heap random I/O. In a multi-tenant DB with multiple orgs, `(organization_id, module_id)` scopes to the single org, and the 30s single-flight `serverCache` absorbs repeated Main Admin refreshes in `<10 ms`.

---

## 3. Query & Cache Hygiene Checklist (Part 13)

1. Branch + organization filters verified on every branch-owned query: **PASS**
2. Composite indexes used (`idx_cr_org_branch_mod_created`, `idx_cr_org_branch_mod_status`, `idx_activities_org_branch_rec`, `idx_docs_org_branch_rec`, `idx_audit_org_branch_created`, `idx_notifications_org_branch_usr`): **PASS**
3. No N+1 queries introduced in `/branches`, `/dashboard/metrics`, `/reports/branch-comparison`, or `/records/leads`: **PASS**
4. Cache keys scoped by `organizationId` AND effective `branchId` across backend (`cache.ts`, `dashboardRoutes.ts`, `reportRoutes.ts`, `recordRoutes.ts`) and frontend (`branchStore.ts` + React Query keys): **PASS**
5. Watchlist for future scale (>100k leads/branch): `funnel-analytics` (`729.1 ms` at 10,000 leads/branch) and `branch-comparison` (`896.2 ms` at 50,000 org leads) both scan matching rows for JSONB status bucketing; keep 30s single-flight caching enabled and monitor slow-query logs on production PostgreSQL 18 after rollout.
