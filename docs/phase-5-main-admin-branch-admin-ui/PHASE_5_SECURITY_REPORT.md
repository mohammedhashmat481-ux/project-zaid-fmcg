# PHASE 5 — SECURITY REPORT
## Frontend/Backend Branch Authorization, Spoofing Resistance & Isolation

**Scope:** Phase 5 UI controls, API interceptor, store isolation, and backend enforcement  
**Status:** **VERIFIED PASS — ZERO BYPASSES FOUND**

---

## 1. Core Security Principle: Backend Authority Over UI Controls

Frontend branch controls (`Layout.tsx`, `branchStore.ts`, `api.ts`, `BranchManagement.tsx`) provide usability and clean UX, **never** the security boundary. Every security invariant is independently enforced on the Node.js/Express backend (`branchScope.ts`, `branchRoutes.ts`, `dashboardRoutes.ts`, `recordRoutes.ts`, `reportRoutes.ts`, `authRoutes.ts`, `searchRoutes.ts`, `documentRoutes.ts`, `auditRoutes.ts`, `notificationRoutes.ts`).

---

## 2. Attack Surface & Verified Mitigations

| Attack Vector / Threat | Mitigation Verified | Automated Test Coverage |
|---|---|---|
| **Branch Admin crafts `?branchId=<otherBranchId>` in browser DevTools or curl** | Backend `resolveAuthorizedBranchFilter` validates `ctx.canAccessAllBranches` from PostgreSQL and rejects cross-branch parameter with `403 Forbidden` | Phase 5 Test 4 (8 cross-branch/Main-Admin endpoints all returned `403`) |
| **Employee crafts `?branchId=<otherBranchId>` or calls `/reports/branch-comparison`** | Backend rejects with `403 Forbidden`; frontend hides selector & `branchStore.setSelectedBranchId` is a no-op | Phase 5 Test 5 (`403` verified) |
| **Employee attempts self-escalation (`PUT /auth/users/:self` with `branchRole: 'MAIN_ADMIN'`)** | Blocked with `403 Forbidden` in `authRoutes.ts` + DB partial unique index `uq_users_one_main_admin_per_org` | Phase 5 Test 5 & Phase 2 Test 1 |
| **Main Admin bypasses `maxBranches` via deactivate → lower limit → reactivate** | `PUT /api/v1/branches/:id` now checks `activeCount >= maxBranches` on reactivation (`409 BRANCH_LIMIT_REACHED`); `POST /branches` enforces `activeCount >= maxBranches` | Phase 5 Test 6 & Phase 2 Test 3 |
| **Assigning a new user into a deactivated branch** | `POST /api/v1/auth/users` rejects inactive `branchId` with `400 Bad Request` | Phase 5 Test 3 |
| **Stale branch selection leaking across logout / user switch on shared browser** | `authStore.logout()` calls `useBranchStore.getState().reset()`, clears `INKCRM_QUERY_OFFLINE_CACHE`, and keys `sessionStorage` per organization ID (`inkcrm_selected_branch_<orgId>`) | Phase 5 Test 7 contract check & code review |
| **Stale branch selection pointing to a deactivated branch after reload** | `branchStore.loadBranchContext()` validates restored `sessionStorage` ID against `activeBranches` and falls back safely to `'ALL'` | Phase 5 Test 3 & Test 7 |
| **Cross-organization `branchId` injection** | Backend queries branches with `{ _id: requestedBranchId, organizationId: orgId }`, returning `404`/`403` across tenant boundaries | Phase 4 Test 8 & Phase 2 Test 10 |
| **Unassigned user accessing CRM when multi-branch mode is active** | Fail-closed default-deny (`403`) across all CRM & reporting routes + `HierarchyService` | Phase 3 Test 1 & Phase 4 Test 8 |
| **Client-side tampering with `api.ts` interceptor on org-wide master routes** | `isBranchScopedUrl()` excludes `/branches`, `/reports/branch-comparison`, `/auth/me`, `/auth/roles`, `/modules`, `/statuses`, `/tenants`, `/workflows`, and org-wide master records (`/records/departments`, `/records/products`, etc.) | Phase 5 Test 7 & Phase 3 Test 4 |

---

## 3. Secrets & Production Safety Confirmation

- Zero credentials, JWT secrets, or production database URLs touched or exposed.
- Zero Phase 1 security controls weakened (`phase1SecuritySafety.test.js`: **13 / 13 PASSED**).
- All tests ran strictly against isolated temporary local PGlite directories.
