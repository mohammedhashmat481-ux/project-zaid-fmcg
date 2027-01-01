# PHASE 5 — MAIN ADMIN EXPERIENCE REPORT
## Organization-Wide Control, Branch Switching & Consolidated Views

**Scope:** Verified Main Admin UI & API workflows in Nova Lead Nexa CRM  
**Status:** **VERIFIED PASS**

---

## 1. Main Admin Branch Selector (`Layout.tsx` + `branchStore.ts`)

- **Placement:** Compact `<select aria-label="Select Branch">` integrated directly into the existing 64px header bar (`frontend/src/components/Layout.tsx`), preserving logo, global search, notification bell, and user profile menu.
- **Visibility Rule:** Rendered **only** when `branchContext?.canAccessAllBranches === true && activeBranches.length > 0`.
- **Dynamic Options (Zero Hardcoding):** Loaded live from `GET /api/v1/branches`:
  - `All Branches (<activeCount>)` (`value="ALL"`)
  - `Main Branch (Main)` (flagged via `isMainBranch === true`)
  - Each additional active organization branch (`b.isActive !== false`)
- **Inactive Branch Protection:** Deactivated branches are excluded from the active selector list. If a previously stored `sessionStorage` selection references a now-deactivated or deleted branch, `branchStore.ts` automatically falls back to `'ALL'`.

---

## 2. All Branches vs. Individual Branch Behavior

| Module / Screen | `All Branches` Selected | Individual Branch Selected (e.g., `Branch B`) | Verified In |
|---|---|---|---|
| **Dashboard (`Dashboard.tsx`)** | Consolidated org totals across all branches (no double counting) | Exact metrics & today's follow-ups for `Branch B` only | Phase 5 Test 1 (`ALL=5 === Main(2) + B(3)`) |
| **Leads Process (`ModuleView.tsx`)** | Org-wide leads; resets to page 1 on switch | Only `Branch B` leads; creating a lead stamps `branchId = Branch B` | Phase 5 Tests 1 & 2 |
| **My Campaign (`MyCampaign.tsx`)** | Org-wide campaigns + branch-scoped dropdown users | Only `Branch B` campaigns & `Branch B` users | Phase 5 Test 1, Phase 3 Test 3 |
| **Lead Reports (`LeadReportsPage.tsx`)** | Org-wide lead report; resets pagination & campaign filter on switch | Only `Branch B` lead report | Phase 5 Test 1, Phase 4 Test 6 |
| **Campaign Matrix (`CampaignReportPage.tsx`)** | Org-wide daily/monthly/annual matrix | Only `Branch B` campaign matrix | Phase 4 Test 3 |
| **Funnel Analysis (`FunnelAnalyticsDashboard.tsx`)** | Org-wide funnel metrics | Only `Branch B` funnel metrics | Phase 5 Test 1, Phase 4 Test 4 |
| **Telecaller Reports (`TelecallerReportsPage.tsx`)** | Org-wide telecaller metrics; resets selected campaigns/agents | Only `Branch B` telecallers & metrics | Phase 4 Test 5 |
| **Users Management (`UsersManagement.tsx`)** | All organization users | Filtered to users belonging to `Branch B` | Phase 5 Test 1 |
| **Branch Management (`BranchManagement.tsx`)** | Full management + **Organization Branch Performance Comparison** table | Full management (assign modals explicitly query `/auth/users?branchId=ALL` so cross-branch assignments always have full roster) | Phase 5 Test 1 & Test 7 |

---

## 3. Stale Data & Cache Safety During Branch Switching

1. Switching branches in `Layout.tsx`:
   - Calls `setSelectedBranchId(val)` (which removes `INKCRM_QUERY_OFFLINE_CACHE` from `localStorage`).
   - Immediately invalidates all branch-scoped React Query caches (`dashboard-metrics`, `dashboard-campaigns-list`, `records`, `my-campaigns-list`, `campaign-allocation-stats`, `lead-reports-dataset`, `campaign-matrix-report`, `telecaller-performance`, `user-notifications`, `unread-notifications-count`, `moduleview-users-dropdown`, `campaign-users-dropdown`, `users-dropdown`).
2. `Dashboard.tsx` no longer retains `placeholderData: keepPreviousData` on branch-scoped queries, preventing Branch A's KPI counts from visually persisting while Branch B loads.
3. On logout (`authStore.ts`), `useBranchStore.getState().reset()` clears in-memory branch state so subsequent logins start cleanly from `/branches/context`.

---

## 4. Exact Verification Evidence

- **Phase 5 Test 1:** `ALL(5) === Main(2) + BranchB(3)` verified across Dashboard, Leads, Lead Reports, Funnel Analysis, and Branch Comparison; Main Branch user dropdown excludes Branch B users and vice versa.
- **Phase 5 Test 2:** Main Admin creating a lead with `branchId = branchBId` stamped `Branch B`, raised `Branch B` dashboard total from `3 → 4`, and left `Main Branch` untouched at `2`.
- **Phase 5 Test 6:** Main Admin lowered branch limit to `2` (after deactivating temporary Branch C), confirmed `409 BRANCH_LIMIT_REACHED` on creation, and raised limit to `25` cleanly.
