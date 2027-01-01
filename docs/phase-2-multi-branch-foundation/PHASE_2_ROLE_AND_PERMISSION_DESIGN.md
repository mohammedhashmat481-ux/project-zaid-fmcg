# PHASE 2 — ROLE & PERMISSION DESIGN

## 1. Preserving Existing RBAC While Adding Branch Governance

Phase 2 does **not** replace or delete any existing `roles` (`Super Admin`, `Team Lead`, `Telecaller`, etc.) or module/menu permissions. Instead, it introduces an explicit, orthogonal **Branch Authorization Tier** (`users.branch_role`) paired with organization-level governance (`organizations.main_admin_user_id`):

| Branch Tier (`users.branch_role`) | Scope | Designation Mechanism | Key Capabilities | Explicit Restrictions |
|---|---|---|---|---|
| `MAIN_ADMIN` | Organization-wide (all branches) | Explicit `POST /api/v1/branches/designate-main-admin` + `organizations.main_admin_user_id` | Create/edit/deactivate branches, update `max_branches`, assign Branch Admins & employees, transfer Main Admin atomically, authorize cross-branch transfers, view consolidated & per-branch data | At most **1 active `MAIN_ADMIN` per org** (enforced by API + DB partial unique index `uq_users_one_main_admin_per_org`); cannot be deleted without transferring Main Admin first |
| `BRANCH_ADMIN` | Single assigned branch (`users.branch_id`) | Assigned by Main Admin via `PUT /api/v1/branches/:id/admin` | Manage employees inside own branch (`GET/POST/PUT/DELETE /auth/users`), manage own-branch leads/campaigns/reports/dashboard/same-branch transfers | Cannot create/edit/deactivate branches, change `max_branches`, assign org-admin roles, access/modify other branches' users/leads/documents/reports, or execute cross-branch transfers |
| `EMPLOYEE` | Single assigned branch + existing RBAC + reporting hierarchy | Default tier; assigned to branch via `PUT /api/v1/branches/:id/employees` or `POST/PUT /auth/users` | Full existing CRM workflows (Leads, My Campaign, Team Lead bulk-assign within branch, Dashboard, Reports) per existing `Role.permissions` | Cannot self-escalate `roleId`, `branchId`, or `branchRole`; cannot spoof `branchId`; cannot access other branches |

---

## 2. Explicit Main Admin Designation (Never Role-Name Guessing)

- `organizations.main_admin_user_id` starts as `NULL`.
- The backend **never** guesses a Main Admin by matching role strings (`"Main Admin"`, `"Super Admin"`, email substrings, etc.).
- Initial designation requires an authenticated existing organization Admin calling `POST /api/v1/branches/designate-main-admin` with an explicit active `userId`.
- Once designated, **only** the designated Main Admin can transfer Main Admin status to another active user in the same organization (atomically inside `withTransaction`, demoting the prior Main Admin to `EMPLOYEE` and promoting the target user to `MAIN_ADMIN`).
- Any attempt to create a second `MAIN_ADMIN` via `POST /api/v1/auth/users` or elevate a user via `PUT /api/v1/auth/users/:id` returns **`403 Forbidden`**, backed by PostgreSQL unique index `uq_users_one_main_admin_per_org`.

---

## 3. Sensitive Field Protection

`SENSITIVE_FIELDS` in `backend/src/routes/authRoutes.ts` (`PUT /api/v1/auth/users/:id`) now includes:
- `roleId`, `isActive`, `isApproved`, `approvalStatus`, `skipFace`, `skipLocation`, `locationVerificationSkipped`, `registeredLocation`, `registrationLocation`, `reportingManager`, `department`, **`branchId`**, **`branchRole`**.

Non-privileged users attempting to modify any of these fields receive **`403 Forbidden`**. Branch Admins attempting to modify `branchId` or `branchRole` receive **`403 Forbidden`**.
