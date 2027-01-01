# NovaLeadNexa — Authorization & Security Audit (Multi-Branch Readiness)

**Audit Date:** 2027-01-01  
**Scope:** Authentication, JWT lifecycle, GPS/Face MFA, RBAC, `HierarchyService`, IDOR, Cross-Tenant/Cross-Branch Enforcement

---

## 1. Current Authentication Architecture (Verified Facts)

- **Login Flow (`POST /api/v1/auth/login`, `backend/src/routes/authRoutes.ts:239`)**:
  1. Email lookup (note: includes regex prefix fallback `^<email>` if exact email fails — risky if two users share a prefix like `raj@...` and `raju@...`).
  2. Approval & active check (`isApproved`, `approvalStatus`, `isActive` — bypassed for `Main Admin` / `Super Admin`).
  3. Password check via `bcryptjs` (`bcrypt.compare`).
  4. First-time onboarding check (requires registered GPS location + enrolled face embedding unless `skipLocation` / `skipFace` is true).
  5. GPS Haversine distance validation (`allowedRadius = user.locationRadius || 100` meters; failed `LOCATION_MISMATCH` does **not** overwrite `currentLocation` since Round 3 fix).
  6. Face MFA (`POST /api/v1/auth/face/verify` using encrypted 128-d face embeddings via `utils/encryption.ts`).
  7. Issues JWT Access Token (`JWT_SECRET`) + Refresh Token (`JWT_REFRESH_SECRET`, stored in `users.refresh_tokens` JSONB) + device session (`users.active_devices`).
- **JWT Payload (`backend/src/middleware/authMiddleware.ts:4-9`)**:
  - `{ id, email, roleId, organizationId }` — **currently has NO `branchId` and NO `roleTier`**.
- **Tenant Resolution (`backend/src/middleware/tenantMiddleware.ts`)**:
  - Resolves `req.organizationId` from `x-tenant-id` header, subdomain, or `?tenantId=`, cached 10 minutes.
  - `authenticate` verifies `req.organizationId === decoded.organizationId` and binds `req.organizationId = decoded.organizationId` if absent.

---

## 2. Critical Existing Security & Authorization Gaps (Verified with Exact File & Line Numbers)

**These vulnerabilities exist in the current production codebase and MUST be remediated before or during Phase 1–2 of multi-branch rollout:**

| Severity | Finding | Exact Location | Exploit / Multi-Branch Impact |
|---|---|---|---|
| **CRITICAL** | **Unauthenticated Database Reseed Endpoint** | `backend/src/routes/tenantRoutes.ts:159` (`POST /api/v1/tenants/seed-demo`) | Zero `authenticate`, zero `requireTenant`, zero admin check. Anyone on the internet can invoke `seedDemoData()`. |
| **CRITICAL** | **Role CRUD Has Zero Admin Check** | `backend/src/routes/authRoutes.ts:767,807,853` (`PUT/POST/DELETE /api/v1/auth/roles`) | Any authenticated Telecaller can call `PUT /api/v1/auth/roles/:ownRoleId` and rename their role to `'Super Admin'` or grant full permissions across the entire org! |
| **CRITICAL** | **Self Privilege Escalation & Broken `isAdmin` Check on Users API** | `backend/src/routes/authRoutes.ts:1226,1308,1444` (`POST/PUT/DELETE /api/v1/auth/users`) | (1) `isAdmin` explicitly includes **`'TELI CALLER'`** and **`email.includes('ink')`**! (2) `PUT /users/:id` allows `(req.user.id === req.params.id)` to modify **`roleId`, `isActive`, `isApproved`, `skipLocation`, `skipFace`** — any employee can promote themselves to Main Admin! |
| **CRITICAL** | **Plaintext Password Storage & Exposure** | `backend/src/routes/authRoutes.ts:1197,1270,1345` (`users.plain_password`) | Passwords are stored in plaintext in `users.plain_password` AND returned in `GET /api/v1/auth/users` (`select('-passwordHash -refreshTokens')` omits `-plainPassword`)! |
| **CRITICAL** | **Unrestricted Lead Transfer (Zero Auth/Role/Scope Check)** | `backend/src/routes/recordRoutes.ts:2731,2799` (`GET /transfer/lead-counts`, `POST /transfer/leads`) | Any authenticated employee can query every user's lead count and mass-transfer all leads in the organization (and across branches!) to themselves. |
| **HIGH** | **Cross-Tenant IDOR on Status Update/Delete** | `backend/src/routes/statusRoutes.ts:189-191,247-249` (`PUT/DELETE /api/v1/statuses/:id`) | Falls back to `Status.findById(statusId)` without `organizationId` if tenant-scoped lookup misses; also lacks admin role check on `POST/PUT/DELETE`. |
| **HIGH** | **Bulk Import, Bulk Assign, Delete Preview, Recover Deleted Have No Role Check** | `backend/src/routes/recordRoutes.ts:160,382,483,602,1044,1577` | Only `bulk-delete` checks role; `bulk-import`, `bulk-assign`, `delete-preview`, `recover-deleted`, `allocation-stats`, and `PUT /campaigns/statuses` have zero role checks (frontend-only menu hiding!). |
| **HIGH** | **Org-Wide Config Mutations Lack Admin Check** | `tenantRoutes.ts:70` (`PUT /branding`), `moduleRoutes.ts:35,76,106`, `workflowRoutes.ts:22,48,76`, `reportRoutes.ts:2563,2635` | Any employee can alter branding, create/delete custom modules (wiping their `custom_records`), modify workflows, or delete saved reports. |
| **HIGH** | **Document Update/Delete Missing Ownership Check + Unauthenticated `/uploads`** | `documentRoutes.ts:83-133`, `app.ts:154` | `PUT/DELETE /api/v1/documents/:id` checks only `organizationId` (any user can delete another branch's KYC/loan docs). `/uploads/*` is served publicly via `express.static` without JWT validation. |
| **HIGH** | **Reports Endpoints Missing Non-Admin Visibility Scoping** | `reportRoutes.ts:23,1081,1769` (`/campaign-matrix`, `/campaign-matrix/export-leads`, `/telecaller-performance`) | Any Telecaller can pass `userId=ALL` and export **all organization/all-branch leads** (including customer phone numbers) via `/campaign-matrix/export-leads`! |
| **MEDIUM** | **`rbacMiddleware.ts` (`checkPermission`) Is Dead Code** | `backend/src/middleware/rbacMiddleware.ts` | Defined cleanly, never imported anywhere. Frontend `authStore.canAccessMenu` is currently the **only** guard for many screens. |
| **MEDIUM** | **`HierarchyService.getVisibilityScope` Fails Open** | `backend/src/utils/hierarchy.ts:77-79` | Returns `{ isSuper: true }` if `!reqUser \|\| !reqUser.id` instead of throwing / failing closed (`isSuper: false, allowedUserIds: []`). |
| **MEDIUM** | **Hardcoded Fallback JWT Secret & `GET /users?purpose=dropdown` Unscoped** | `authMiddleware.ts:38`, `authRoutes.ts:1187` | Fallback secret string should be removed (`process.env.JWT_SECRET` is already required by `server.ts`); `purpose=dropdown` bypasses `HierarchyService.modifyUserQuery`, leaking users across all branches once multi-branch is enabled. |
| **MEDIUM** | **Single-Record `GET/PUT/DELETE /:apiPath/:id` Does Not Check `moduleId`** | `recordRoutes.ts:3878,3949,4251` | Query checks `{ _id, organizationId }` + hierarchy, not `moduleId` — a user with permission on `leads` could target a record ID belonging to `campaigns` or `bankmasters`. |

---

## 3. Target Multi-Branch Role & Authorization Model

### 3.1 Three-Tier Role Hierarchy (Stored Explicitly on `roles.role_tier` — Never String-Matched!)

| Tier (`role_tier`) | Scope | Capabilities | Strict Restrictions |
|---|---|---|---|
| **`MAIN_ADMIN`** | Entire Organization (`ALL` branches + single branch drilldown via validated `branchId` filter) | Full control over Branches (up to `org.max_branches`), Branch Admins, Employees, Org Branding/Settings/Statuses/Modules, Cross-Branch Lead Transfers (audited), Consolidated & Branch-Wise Reports. | **Exactly ONE active `MAIN_ADMIN` account per organization** (enforced by DB partial unique index + API guard). Cannot deactivate or demote self without atomic handover workflow. |
| **`BRANCH_ADMIN`** | Strictly **own assigned `branch_id`** (locked server-side from DB/JWT — client `branchId` parameter ignored or rejected with `403` if different) | Manage `EMPLOYEE` users inside own branch; full access to own branch's Leads, Campaigns, Call Logs, Documents, Audit Logs, Intra-branch Lead Transfers, and Branch Reports. | Cannot view/mutate other branches; cannot create/edit/delete Branches; cannot create/promote `MAIN_ADMIN` or other `BRANCH_ADMIN`; cannot modify org-wide `branding`, `statuses`, `modules`, `roles`, or `max_branches`; cannot perform cross-branch transfers. |
| **`EMPLOYEE`** | Strictly **own assigned `branch_id`** + existing `HierarchyService` (own + reporting subordinates within the same branch) + existing `Role.permissions.modules` | Existing CRM workflows (My Campaign, Leads Process, Create/Edit Lead, Dashboard, allowed Reports) strictly bounded to own `branch_id` and permissions. | Cannot access any other branch's users, leads, campaigns, calls, documents, or reports; cannot manage users, roles, or org settings. |

### 3.2 Request Context & Enforcement Architecture (Backend-First, Zero Trust in Frontend)

1. **Extend `authenticate` + Add `resolveBranchScope` Middleware (`backend/src/middleware/branchMiddleware.ts`)**:
   - Load user's authoritative `{ roleTier, branchId, isActive }` (cached 30–60s with immediate invalidation on user/branch/role change — never trust stale JWT alone after a branch reassignment or deactivation!).
   - Attach `req.branchContext`:
     ```ts
     export interface BranchContext {
       roleTier: 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'EMPLOYEE';
       userBranchId: string;            // User's home branch_id
       effectiveBranchId: string | null; // null ONLY for MAIN_ADMIN viewing "All Branches"; ALWAYS userBranchId for BRANCH_ADMIN & EMPLOYEE
       isAllBranches: boolean;          // true ONLY when roleTier === 'MAIN_ADMIN' && no specific branch filter selected
     }
     ```
   - If a `BRANCH_ADMIN` or `EMPLOYEE` passes `?branchId=<other>` or `x-branch-id: <other>` or `req.body.branchId = <other>`, **reject with `403 Forbidden`** (never silently accept client-supplied cross-branch IDs).
2. **Extend `HierarchyService` (`backend/src/utils/hierarchy.ts`)**:
   - Fix fail-open bug (fail closed if `!reqUser?.id`).
   - Return `VisibilityScope` containing `{ roleTier, effectiveBranchId, isOrgSuper, isBranchSuper, allowedUserIds, tokenArray }`.
   - `buildSqlFilter()` and `modifyRecordQuery()` automatically inject **`branch_id = $N`** whenever `effectiveBranchId !== null`:
     - `MAIN_ADMIN` (All Branches): `organization_id = $1`
     - `MAIN_ADMIN` (Selected Branch B): `organization_id = $1 AND branch_id = $B`
     - `BRANCH_ADMIN` (Branch B): `organization_id = $1 AND branch_id = $B` (all users inside Branch B)
     - `EMPLOYEE` (Branch B): `organization_id = $1 AND branch_id = $B AND (<own + same-branch subordinates>)`
3. **Add `requireRoleTier(...tiers)` Middleware**:
   - Enforce `requireRoleTier('MAIN_ADMIN')` on: Branches CRUD, Roles CRUD, Org Branding, Statuses/Modules/Workflows mutations, Cross-Branch Lead Transfers.
   - Enforce `requireRoleTier('MAIN_ADMIN', 'BRANCH_ADMIN')` on: User CRUD (with `BRANCH_ADMIN` restricted to `EMPLOYEE` roles inside own branch), Bulk Import/Delete/Assign, Intra-branch Lead Transfer.
   - Remove `POST /api/v1/tenants/seed-demo` in production (`NODE_ENV === 'production'` → `404`/`403`) or gate behind `MAIN_ADMIN` + non-production flag.
   - Remove `'TELI CALLER'` and `email.includes('ink')` backdoors immediately; disallow self-modifying `roleId`, `branchId`, `isActive`, `isApproved`, `skipLocation`, `skipFace` on `PUT /users/:id`.
   - Stop storing/returning `plainPassword` on new/updated users and omit `plainPassword` from `GET /api/v1/auth/users`.
