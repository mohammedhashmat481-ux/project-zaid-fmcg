# PHASE 4 — FUNNEL ANALYSIS REPORT

**Endpoint:** `GET /api/v1/reports/funnel-analytics` (Daily, Monthly, Annual, Custom Date Range, Drill-down & Export)  
**Primary File:** `backend/src/routes/reportRoutes.ts` (lines 1310–1820)

---

## 1. Phase 4 Funnel Analysis Verification & Fixes

1. **Pre-Cache Authorization Ordering Fixed:**
   - Moved `resolveAuthorizedBranchFilter(req, req.query.branchId)` **above** the `serverCache.get(funnelCacheKey)` lookup so no cached payload can ever bypass branch validation or default-deny enforcement.
2. **Branch-Partitioned Cache Keys:**
   - Updated `funnelCacheKey` to `funnel:${orgId}:b:${funnelBranchFilter.branchId || 'all'}:${req.user?.id}:${req.user?.roleId}:${JSON.stringify(req.query)}`.
3. **Current & Comparison Period Branch Parity:**
   - Both the active period query (`whereClause`) and the historical comparison period query (`prevWhereClause`) enforce `AND branch_id = $N` alongside `HierarchyService.buildSqlFilter(funnelVisibility, params)`.
4. **Private Campaign Dropdown Isolation:**
   - `registeredCampaigns` now filters `WHERE organization_id = $1 AND module_id = $2 AND (branch_id IS NULL OR branch_id = $3)` when branch-scoped.
5. **Existing Funnel Stages & Calculations Preserved:**
   - All existing `Status` stages, `isLeadWon`, `isLeadLost`, `progressionRate`, `dropOffRate`, `trends` (hourly / daily / monthly), and paginated `drilldown` logic remain untouched.

---

## 2. Automated Verification Results (Phase 4 Test 4)

| Actor / Request | Expected | Measured Result | Status |
|---|---|---|---|
| Main Admin (Consolidated Daily Funnel) | `totalLeads=5, converted=2, lost=1` | `totalLeads=5, converted=2, lost=1` | **PASS** |
| Main Admin (`?branchId=branchA`) | `totalLeads=2, converted=1` | `totalLeads=2, converted=1` | **PASS** |
| Branch Admin A (Warm Cache Present) | `totalLeads=2, converted=1`, no `PRIV-CAMP-B` | `totalLeads=2, converted=1`, `PRIV-CAMP-B` absent | **PASS** |
| Branch Admin B | `totalLeads=3, converted=1, lost=1`, no `PRIV-CAMP-A` | `totalLeads=3, converted=1, lost=1`, `PRIV-CAMP-A` absent | **PASS** |
| Branch Admin A (`?branchId=branchB`) | `403 Forbidden` | `403 Forbidden` | **PASS** |
| Unauthorized Employee (`?export=true`) | `403 Forbidden` | `403 Forbidden` | **PASS** |
