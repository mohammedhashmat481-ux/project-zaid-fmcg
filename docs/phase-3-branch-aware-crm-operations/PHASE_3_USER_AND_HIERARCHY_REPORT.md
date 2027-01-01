# PHASE 3 — USER MANAGEMENT & TEAM LEAD HIERARCHY REPORT

**Primary Files:**
- `backend/src/routes/authRoutes.ts`
- `backend/src/utils/hierarchy.ts`
- `backend/src/middleware/branchScope.ts`
- `frontend/src/pages/UsersManagement.tsx`

---

## 1. Multi-Branch User Governance Matrix

| Capability | Main Admin | Branch Admin | Employee / Team Lead |
|---|---|---|---|
| List Users (`GET /auth/users`) | Org-wide or filtered by `?branchId=` | Strictly own branch (`403` on cross-branch `?branchId=`) | Own hierarchy within own branch |
| Create User (`POST /auth/users`) | Any valid active branch or unassigned | Strictly own branch (`403` on cross-branch `branchId`, `403` on org-admin role) | Blocked (`403`) |
| Edit User (`PUT /auth/users/:id`) | Org-wide; can update `branchId` (except moving active Branch Admin before unassigning) | Own branch employees only (`403` on other branches, Main Admin, or changing `branchId`/`branchRole`) | Self `firstName`/`lastName`/`password` only (`403` on any `SENSITIVE_FIELDS` including `roleId`, `branchId`, `branchRole`) |
| Delete User (`DELETE /auth/users/:id`) | Org-wide non-Main-Admin with 0 leads (`400` on Main Admin) | Own branch non-admin employees with 0 leads (`403` cross-branch or another Branch Admin) | Blocked (`403`) |
| Designate / Transfer Main Admin | Exclusive via `POST /branches/designate-main-admin` | Blocked (`403`) | Blocked (`403`) |

---

## 2. Cross-Branch Team Lead / Reporting Manager Prevention

In both `POST /api/v1/auth/users` and `PUT /api/v1/auth/users/:id`:
1. The target `reportingManager` is fetched with `select('_id branchId branchRole')` within `req.organizationId`.
2. When both the employee and the selected reporting manager have assigned branches and `mgr.branchId !== user.branchId` (and the manager is not the designated `MAIN_ADMIN`):
   - **Branch Admin:** Rejected with **`403 Forbidden`**.
   - **Main Admin:** Rejected by default with **`400 Bad Request`** to prevent accidental cross-branch hierarchy leaks, unless explicitly authorized via `allowCrossBranchManager: true`.
3. `HierarchyService.getSubordinateUserIds(userId, orgId, branchId)` traverses reporting managers strictly within `branchId`, ensuring Team Leads operate smoothly over their same-branch subordinates without crossing branch boundaries.

---

## 3. Minimal Frontend Integration (`UsersManagement.tsx`)

- Displays each user's assigned branch badge (`u.branchId.name`) beneath their Department column when present.
- Exposes an optional **Assigned Branch** `<select>` inside the existing Add/Edit User modal strictly when `user.canAccessAllBranches && branchesList.length > 0`.
- Preserves all existing user management filters, approval toggles, role ranking badges, face/location toggles, and safe delete workflows.
