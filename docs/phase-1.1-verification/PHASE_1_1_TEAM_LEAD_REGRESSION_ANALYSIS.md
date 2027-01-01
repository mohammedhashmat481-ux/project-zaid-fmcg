# NovaLeadNexa / inkCRM — Phase 1.1 Team Lead Regression Analysis (`POST /campaigns/bulk-assign`)

**Investigation Target:** `verify_mycamp_scope_status.js` Case 6 (`403 Forbidden` on `POST /api/v1/records/campaigns/bulk-assign`)  
**Verdict:** **PASS** (Genuine over-restriction + missing target-agent validation identified, fixed via granular RBAC + strict team/org boundary validation, and verified across all positive and negative test cases)

---

## 1. Step A — Existing Functionality Investigation

1. **Backend Route (`backend/src/routes/recordRoutes.ts`):**
   - `POST /api/v1/records/campaigns/bulk-assign` parses uploaded campaign contact batches and distributes them round-robin across `agentNames`, creating `CustomRecord` entries with `status: 'Yet To Call'`, `dialStatus: 'Yet To Call'`, `isLeadCreated: false`, invalidating caches, creating notifications, and logging to `AuditLog`.
   - `GET /api/v1/records/campaigns/allocation-stats` returns campaign allocation & dialed counts used by `/modules/campaigns` and `/modules/campaignassignments`.
   - Prior to Phase 1, neither route enforced any role or menu authorization check, nor validated that `agentNames` belonged to the caller's organization.
2. **Existing RBAC & Menu Model (`frontend/src/pages/AccessPrivilege.tsx`, `frontend/src/components/Layout.tsx`, `backend/src/utils/seeder.ts`):**
   - The CRM ALREADY has first-class granular permissions managed in **Access Privilege**:
     - Menu key `campaignassignments` (*"Assign Campaign — Batch lead assignment to telecallers and telemarketing agents."*)
     - Menu key `campaigns` (*"Campaign List — Campaign tracking, lead allocation metrics, and progress summaries."*)
     - Module permission `campaignassignments` (`create`, `read`, `update`, `delete`).
3. **Frontend Bulk Assignment Flow (`frontend/src/pages/ModuleView.tsx`):**
   - `/modules/campaignassignments` loads `GET /auth/users?purpose=dropdown` (already hierarchy-scoped in Phase 1 so Team Leads ONLY see themselves and their direct subordinates), calls `GET /records/campaigns/allocation-stats`, and submits batches to `POST /records/campaigns/bulk-assign`.
4. **Why `verify_mycamp_scope_status.js` Case 6 Returned `403`:**
   - Two overlapping causes:
     1. Phase 1 placed blanket `requireAdmin` on `POST /records/campaigns/bulk-assign` and `GET /records/campaigns/allocation-stats`, blocking even Team Leads who were legitimately granted `campaignassignments` in Access Privilege.
     2. Additionally, the legacy test fixture created `mgrRole` (`Team Lead`) with `menus: []` (zero campaign assignment permission), so it had relied on the old missing authorization check.

---

## 2. Step B — Business Authorization Analysis

| Question | Answer | Evidence |
| :--- | :---: | :--- |
| 1. Was Team Lead previously allowed to bulk-assign? | **Yes (unrestricted)** | Route had no authorization check; UI gated solely by `canAccessMenu('campaignassignments')`. |
| 2. Does Team Lead have a legitimate business responsibility for assigning leads to their team? | **Yes, when explicitly granted `campaignassignments` by Admin** | `AccessPrivilege.tsx` explicitly provides a toggleable `Assign Campaign` (`campaignassignments`) menu/module permission for non-admin roles such as Team Leads / Sales Managers. |
| 3. Can Team Lead access only users within their organization? | **Yes (enforced on backend)** | `User.find({ organizationId: orgId, isActive: { $ne: false } })` + `HierarchyService.getVisibilityScope(req.user, orgId)`. |
| 4. Can Team Lead access only authorized records? | **Yes (enforced on backend)** | `HierarchyService` restricts both `allocation-stats` reads and `bulk-assign` target agents strictly to `allowedUserIds` (self + direct/indirect reporting subordinates). |
| 5. Does the existing RBAC model support granular permissions? | **Yes** | `role.permissions.menus` (`'campaignassignments'`, `'campaigns'`) and `role.permissions.modules` (`campaignassignments` create/read). |
| 6. Did blanket `requireAdmin` unnecessarily block legitimate workflows? | **Yes** | An Admin granting `Assign Campaign` to a Team Lead in Access Privilege would see the UI page load but fail with `403` on backend stats & bulk assignment. |

---

## 3. Step C — Implemented Granular Solution (No Global Admin Bypass)

Team Lead was **NOT** added to `ADMIN_ROLE_NAMES`. Instead, [`backend/src/routes/recordRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/recordRoutes.ts) now enforces:

1. **Permission Gate (`POST /campaigns/bulk-assign`):**
   - Allowed **ONLY** if `isRequesterAdmin(req)` **OR** `hasMenuPermissionOrAdmin(req, ['campaignassignments'])` **OR** `authorizeModuleAction(req, res, 'campaignassignments', 'create').allowed`.
   - Any Telecaller or Team Lead **without** `campaignassignments` permission is rejected with **`403 Forbidden`**.
2. **Organization & Active Employee Validation (All Callers, Including Admins):**
   - Every submitted entry in `agentNames` must match an **active** user inside `req.organizationId` (matched by `_id`, full name, email, or `userCode`).
   - Nonexistent names, disabled users, or users from another organization are rejected with **`403 Forbidden`**.
3. **Reporting Hierarchy Containment (Non-Admin Authorized Team Leads):**
   - Every resolved target user `_id` MUST exist in `HierarchyService.getVisibilityScope(req.user, orgId).allowedUserIds` (self or subordinates).
   - Attempting to assign to an outside peer or Admin returns **`403 Forbidden`**.
4. **Allocation Stats Scoping (`GET /campaigns/allocation-stats`):**
   - Requires Admin OR `campaigns` / `campaignassignments` menu/module read access (`403` otherwise).
   - Non-admin authorized Team Leads receive SQL-filtered stats via `HierarchyService.buildSqlFilter` with user-scoped cache keys.
5. **Audit Trail Fix:**
   - Replaced dropped `details` key with `newValue`, `ipAddress`, `userAgent` on `AuditLog.create`.

---

## 4. Step D — Verification Results

| Test Case | Expected | Observed | Status |
| :--- | :---: | :---: | :---: |
| Plain Telecaller without `campaignassignments` (`bulk-assign` & `allocation-stats`) | `403` | `403` | **PASS** |
| Team Lead / Manager without `campaignassignments` permission | `403` | `403` | **PASS** |
| Authorized Team Lead (with `campaignassignments`) assigning to self / subordinate (`Emp One`, `Sangeeta V`, `Eramma A`) | `201` (`status="Yet To Call"`, audited) | `201` (`status="Yet To Call"`, `AuditLog.newValue` verified) | **PASS** |
| Authorized Team Lead assigning to outside peer (`Emp Two`, `Outside Peer`) | `403` | `403` | **PASS** |
| Authorized Team Lead assigning to cross-organization user (`Beta Admin`) | `403` | `403` | **PASS** |
| Authorized Team Lead assigning to nonexistent employee (`Nonexistent Ghost`) | `403` | `403` | **PASS** |
| Authorized Team Lead `GET /allocation-stats` | `200` (team-scoped, 0 peer leakage) | `200` (no `Emp Two` data) | **PASS** |
| Organization Admin assigning to valid org employee (`Emp Two`, `Outside Peer`) | `201` | `201` | **PASS** |
| Organization Admin assigning to cross-organization user (`Beta Admin`) | `403` | `403` | **PASS** |
