# PHASE 2 — BRANCH OWNERSHIP & DATA ISOLATION DESIGN

**Enforcement Modules:**
- `backend/src/middleware/branchScope.ts`
- `backend/src/utils/hierarchy.ts`
- `backend/src/routes/branchRoutes.ts`
- `backend/src/routes/authRoutes.ts`
- `backend/src/routes/recordRoutes.ts`
- `backend/src/routes/dashboardRoutes.ts`
- `backend/src/routes/reportRoutes.ts`
- `backend/src/routes/documentRoutes.ts`
- `backend/src/app.ts` (`/uploads/*` guard)

---

## 1. Zero-Trust Branch Ownership Rules

1. **Server-Derived `branchId`:** Non-Main-Admin callers NEVER control `branchId`.
   - `resolveAuthorizedBranchFilter(req, requestedBranchId)` inspects the caller's authoritative database `branchContext`.
   - If a `BRANCH_ADMIN` or `EMPLOYEE` submits a query parameter or request body with a `branchId` different from their own assigned branch, the server immediately returns **`403 Forbidden`**.
   - On creation (`POST /records/:apiPath`, `POST /records/leads/bulk-import`, `POST /documents/upload`, `POST /auth/users`), `branchId` is stamped authoritatively on the server.
2. **Main Admin Consolidated & Filtered Access:**
   - The designated `MAIN_ADMIN` (`canAccessAllBranches = true`) can view consolidated organization-wide data (`branchId = null`) OR filter any supported endpoint by a validated organization branch (`?branchId=<id>`).
   - Passing a `branchId` belonging to another organization returns **`403 Forbidden`**.
3. **Branch Admin Containment:**
   - Sees and manages ONLY users, leads, campaign contacts, activities, documents, dashboard metrics, and reports belonging to `user.branchId`.
   - Direct IDOR requests (`GET/PUT/DELETE /records/leads/:otherBranchLeadId`, `GET /documents/:otherBranchDocId/download`, `GET /uploads/<otherBranchFile>`, `PUT/DELETE /auth/users/:otherBranchUserId`) are blocked with **`403`** or **`404`**.
4. **Employee & Team Lead Isolation:**
   - Existing reporting-manager hierarchy (`HierarchyService.getSubordinateUserIds`) is constrained to the caller's own `branch_id`, so a Team Lead's reporting visibility and granular `POST /records/campaigns/bulk-assign` permission work within their branch while strictly rejecting cross-branch assignments (`403`).

---

## 2. Cross-Branch Lead Transfers

- Endpoint: `POST /api/v1/records/transfer/leads`
- Same-branch transfer (`fromUser.branchId === toUser.branchId`): allowed for Main Admin or that branch's Branch Admin (strictly guarded by `AND branch_id = $N`).
- Cross-branch transfer (`fromUser.branchId !== toUser.branchId`):
  - **Main Admin ONLY** — Branch Admins and Employees receive **`403 Forbidden`**.
  - Updates `branch_id = COALESCE($7, branch_id)` atomically on transferred leads.
  - Writes a full `audit_logs` record with `action = 'leads.cross_branch_transfer'`, `oldValue = { fromAgentId, fromAgentName, fromBranchId }`, `newValue = { toAgentId, toAgentName, toBranchId, isCrossBranch: true, modifiedCount }`, `ipAddress`, and `userAgent`.

---

## 3. Handling Existing Legacy Production Records (`branch_id IS NULL`)

- Existing production records are **NEVER** mutated automatically during schema migration or server boot.
- After the owner designates the Main Admin and creates the Main Branch, the Main Admin explicitly triggers `POST /api/v1/branches/assign-existing-records` with `{ branchId: <mainBranchId> }` inside a single transaction (`withTransaction`) to bind unassigned `custom_records`, `activities`, and `documents` (`WHERE organization_id = $1 AND branch_id IS NULL`) to the chosen branch with full audit logging.
