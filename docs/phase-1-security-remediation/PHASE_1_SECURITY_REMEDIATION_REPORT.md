# NovaLeadNexa / inkCRM — Phase 1 Security Remediation & Production Safety Report

**Phase:** Phase 1 — Critical Security Remediation & Production Safety (Pre-Multi-Branch)  
**Production Target (Not Modified):** `https://novaleadnexa.in` (`inkcrm-backend` / PostgreSQL 18 `appdb`)  
**Local Workspace:** `d:\project zaid\inkcrm bank` (Branch: `main`, HEAD: `961d3dd` — **uncommitted local changes only**)  
**Overall Phase 1 Local Verdict:** **PASS** (All 7 issues remediated and verified locally; zero production modifications; 2 low/operational follow-ups documented clearly as post-deployment / separately approved actions)

---

## 1. Executive Summary

Before beginning multi-branch CRM implementation (Phase 2+), Phase 1 remediated all **five critical security vulnerabilities** identified in Phase 0 and the **two production-safety defects** identified in Pre-Phase 1.

| Issue # | Title | Local Status | Production Status |
| :--- | :--- | :--- | :--- |
| **Issue 1** | Unauthenticated Demo Seeding (`POST /api/v1/tenants/seed-demo`) | **PASS** | Pending approved deployment |
| **Issue 2** | Unauthorized Role Management (`POST/PUT/DELETE /api/v1/auth/roles`) | **PASS** | Pending approved deployment |
| **Issue 3** | User Management Privilege Escalation & Plaintext Password Exposure | **PASS** | Pending approved deployment (+ optional DB cleanup of legacy `users.plain_password` column values) |
| **Issue 4** | Unauthorized Lead Transfers (`/transfer/lead-counts`, `/transfer/leads`) | **PASS** | Pending approved deployment |
| **Issue 5** | Cross-Tenant Access, IDOR, Missing Authorization, `/uploads/*`, Fail-Open Hierarchy | **PASS** | Pending approved deployment |
| **Issue 6** | Silent PGlite Fallback on Production PostgreSQL Failure | **PASS** | Pending approved deployment |
| **Issue 7** | Backup Script Wrong Database Default (`inkcrm` vs `appdb`) + Runbook | **PASS** | Pending approved deployment & VPS cron configuration |

---

## 2. Detailed Issue-by-Issue Remediation Summary

### Issue 1 — Unauthenticated Demo Seeding
- **Original Vulnerability:** `POST /api/v1/tenants/seed-demo` was mounted before authentication and accepted unauthenticated requests to seed demo organizations/users into the live database.
- **Verified Root Cause:** [`backend/src/routes/tenantRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/tenantRoutes.ts) exposed `/seed-demo` without `authenticate`, `requireTenant`, `requireAdmin`, environment gating, or existing-organization checks.
- **Files Modified:** [`backend/src/routes/tenantRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/tenantRoutes.ts)
- **Fix Implemented:**
  - Enforced `authenticate`, `requireTenant`, and `requireAdmin`.
  - Blocked unconditionally with `403` whenever `NODE_ENV === 'production'` OR `ALLOW_DEMO_SEED !== 'true'`.
  - Added `409 Conflict` guard refusing to seed whenever `Organization.countDocuments() > 0` so existing organizations can never be modified.
- **Tests Performed & Result:** Automated Test #1 — unauthenticated (`401`), employee (`403`), admin without flag (`403`), production env (`403`), existing org (`409`) — **PASS**.
- **Remaining Risks:** None locally. Ensure `ALLOW_DEMO_SEED` is never set in production `.env`.
- **Production Deployment Requirements:** Deploy compiled backend; verify `NODE_ENV=production` and `ALLOW_DEMO_SEED` is unset in production `.env`.

### Issue 2 — Unauthorized Role Management
- **Original Vulnerability:** `POST /api/v1/auth/roles`, `PUT /api/v1/auth/roles/:id`, and `DELETE /api/v1/auth/roles/:id` lacked backend administrative role checks and allowed any authenticated employee to create, elevate, or delete roles.
- **Verified Root Cause:** [`backend/src/routes/authRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/authRoutes.ts) applied only `authenticate`, with no `requireTenant`, no `requireAdmin`, no protection against reserved admin names, and permissive defaults on custom roles.
- **Files Modified:**
  - [`backend/src/middleware/authorization.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/middleware/authorization.ts) (new centralized authorization module)
  - [`backend/src/routes/authRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/authRoutes.ts)
- **Fix Implemented:**
  - Applied `authenticate, requireTenant, requireAdmin` on `POST/PUT/DELETE /api/v1/auth/roles(/:id)` and `requireTenant` on `GET /roles`.
  - Protected system/default administrative roles from rename, disable, or deletion (`400`).
  - Blocked creating or renaming custom roles to reserved admin role names (`Main Admin`, `Super Admin`, `Admin`, etc.).
  - Blocked deleting roles that still have assigned users.
  - Changed new custom role defaults to least privilege (`read: 'own'`, `update: 'own'`, `delete: 'none'`).
  - Added immediate role/auth cache invalidation via `invalidateAuthRoleCache`.
- **Tests Performed & Result:** Automated Test #2 — employee create/update/delete (`403`), manager create (`403`), system role delete (`400`), reserved name create (`400`) — **PASS**.
- **Remaining Risks:** Role changes are cached up to 60s across multi-instance deployments (single PM2 fork today; cache is invalidated immediately in-process on mutation).
- **Production Deployment Requirements:** Deploy compiled backend.

### Issue 3 — User Management Privilege Escalation & Plaintext Passwords
- **Original Vulnerability:**
  1. `POST/PUT/DELETE /api/v1/auth/users` used weak `isAdmin` checks allowing `TELI CALLER`, `SALES MANAGER`, and any user whose email contained `'ink'` to create/edit/delete users and assign arbitrary roles.
  2. Non-admin users could modify their own `roleId`, `skipLocation`, `isActive`, and other security fields.
  3. Passwords were stored in `users.plain_password` and returned in API responses (`GET /users`, `GET /me`, `POST /users`, `PUT /users/:id`).
  4. Hardcoded fallback JWT secrets (`super_secret_jwt_access_token_key_12345`) existed in `authMiddleware.ts` and `authRoutes.ts`.
- **Verified Root Cause:** [`backend/src/routes/authRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/authRoutes.ts), [`backend/src/middleware/authMiddleware.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/middleware/authMiddleware.ts), [`backend/src/utils/seeder.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/utils/seeder.ts), [`backend/src/utils/seedDemoData.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/utils/seedDemoData.ts), [`frontend/src/pages/UsersManagement.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/UsersManagement.tsx).
- **Files Modified:**
  - [`backend/src/middleware/authorization.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/middleware/authorization.ts)
  - [`backend/src/middleware/authMiddleware.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/middleware/authMiddleware.ts)
  - [`backend/src/routes/authRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/authRoutes.ts)
  - [`backend/src/utils/seeder.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/utils/seeder.ts)
  - [`backend/src/utils/seedDemoData.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/utils/seedDemoData.ts)
  - [`frontend/src/pages/UsersManagement.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/UsersManagement.tsx)
- **Fix Implemented:**
  - Replaced all email-substring and job-title `isAdmin` checks with `requireAdmin` / `isRequesterAdmin` backed by authoritative org-scoped `User` + `Role` lookup.
  - Restricted `POST /users`, `GET /users/:id/lead-count`, and `DELETE /users/:id` strictly to organization Admins; validated `roleId` and `reportingManager` belong to `req.organizationId`; blocked self-deletion.
  - Restricted non-admin `PUT /users/:id` strictly to self-edit of `firstName`, `lastName`, and `password`, rejecting 15 protected security fields (`roleId`, `email`, `skipFace`, `skipLocation`, `locationVerificationSkipped`, `registeredLocation`, `registrationLocation`, `locationRadius`, `isActive`, `isApproved`, `approvalStatus`, `reportingManager`, `department`, `organizationId`, `userCode`) with `403`.
  - Upgraded password hashing to bcrypt cost `12`, stopped writing `plainPassword` (`null`), and applied `sanitizeUserOutput` across `/me`, `/users`, `POST /users`, and `PUT /users/:id`.
  - Removed hardcoded fallback JWT secrets; backend now fails closed if `JWT_SECRET` / `JWT_REFRESH_SECRET` are unset.
  - Updated [`UsersManagement.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/UsersManagement.tsx) to create users via `POST /auth/users` and stop pre-filling `plainPassword`.
- **Tests Performed & Result:** Automated Tests #3, #4, #8 — **PASS**.
- **Remaining Risks:** Existing rows in production PostgreSQL `users.plain_password` still hold historical values until a separately approved `UPDATE users SET plain_password = NULL` cleanup is executed. API responses never expose them.
- **Production Deployment Requirements:** Confirm `JWT_SECRET` and `JWT_REFRESH_SECRET` are explicitly set in production `backend/.env` before restarting PM2.

### Issue 4 — Unauthorized Lead Transfers
- **Original Vulnerability:** `GET /api/v1/records/transfer/lead-counts` and `POST /api/v1/records/transfer/leads` allowed any authenticated user (including telecallers) to view org-wide agent lead counts and mass-reassign leads without administrative checks or target/source org ownership validation.
- **Verified Root Cause:** [`backend/src/routes/recordRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/recordRoutes.ts) lacked `requireAdmin`, cross-org agent validation, and full audit payload (`oldValue`/`newValue`/`ipAddress`/`userAgent`).
- **Files Modified:** [`backend/src/routes/recordRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/recordRoutes.ts)
- **Fix Implemented:**
  - Enforced `requireAdmin` on both `/transfer/lead-counts` and `/transfer/leads`.
  - Validated both `fromAgentId` and `toAgentId` belong to `req.organizationId` (returning `403` on cross-org IDs, `400` on disabled target user or identical source/target).
  - Updated `updated_by` on transferred records and recorded full `AuditLog` (`oldValue`, `newValue`, `transferredIdsSample`, `ipAddress`, `userAgent`).
- **Tests Performed & Result:** Automated Test #6 — employee counts (`403`), employee transfer (`403`), cross-org transfer (`403`), legitimate Admin same-org transfer (`200`, audited) — **PASS**.
- **Remaining Risks:** Branch-level transfers are intentionally deferred to Phase 2+.
- **Production Deployment Requirements:** Deploy compiled backend.

### Issue 5 — Cross-Tenant Access, IDOR, Missing Authorization, `/uploads/*`, and Fail-Open Hierarchy
- **Original Vulnerabilities:**
  1. `PUT/DELETE /api/v1/statuses/:id` fell back to `Status.findById(statusId)` without `organizationId` (direct cross-tenant IDOR) and had no Admin check.
  2. Bulk import, bulk assign, delete preview, recover-deleted, campaign allocation stats, campaign status config, branding, modules, workflows, and saved report creation lacked Admin enforcement.
  3. Individual record endpoints (`GET/PUT/DELETE /:apiPath/:id` and `/:apiPath/:id/activities`) omitted `moduleId` filter.
  4. `GET /auth/users?purpose=dropdown`, `GET /reports/campaign-matrix`, `GET /reports/telecaller-performance`, and `GET /leads/filters-meta` bypassed hierarchy isolation for non-admins.
  5. Report exports (`/campaign-matrix/export-leads`, `/lead-reports?export=true`, `/funnel-analytics?export=true`) had no backend permission enforcement.
  6. `documentRoutes.ts` lacked ownership checks on `POST /upload` (`recordId`), `PUT /:id`, and `DELETE /:id`; `/uploads/*` exposed all uploaded customer KYC/lead documents publicly without authentication.
  7. `HierarchyService.getVisibilityScope` returned `{ isSuper: true }` when `reqUser.id` was missing (fail-open).
- **Files Modified:**
  - [`backend/src/utils/hierarchy.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/utils/hierarchy.ts)
  - [`backend/src/middleware/rbacMiddleware.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/middleware/rbacMiddleware.ts)
  - [`backend/src/routes/statusRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/statusRoutes.ts)
  - [`backend/src/routes/moduleRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/moduleRoutes.ts)
  - [`backend/src/routes/workflowRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/workflowRoutes.ts)
  - [`backend/src/routes/tenantRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/tenantRoutes.ts)
  - [`backend/src/routes/recordRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/recordRoutes.ts)
  - [`backend/src/routes/reportRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/reportRoutes.ts)
  - [`backend/src/routes/documentRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/documentRoutes.ts)
  - [`backend/src/app.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/app.ts)
  - [`backend/src/utils/cache.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/utils/cache.ts)
  - [`frontend/src/utils/documentDownload.ts`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/utils/documentDownload.ts)
  - [`frontend/src/pages/Dashboard.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/Dashboard.tsx)
  - [`frontend/src/pages/ModuleView.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/ModuleView.tsx)
  - [`frontend/src/pages/MyCampaign.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/MyCampaign.tsx)
  - [`frontend/src/pages/RecordForm.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/RecordForm.tsx)
- **Fix Implemented:** Closed every single authorization, cross-tenant IDOR, fail-open hierarchy, report export, and `/uploads/*` static exposure path while keeping public org branding images (`logo_url`, `favicon_url`, `login_bg_url`) accessible on the Login screen and routing authenticated CRM document downloads through `GET /api/v1/documents/:id/download`.
- **Tests Performed & Result:** Automated Tests #3, #5, #7, #9 — **PASS**.
- **Remaining Risks:** If Nginx on the VPS directly aliases `/uploads/` to the filesystem ahead of Node.js (`proxy_pass`), Nginx would bypass the Express `/uploads` guard. Must verify Nginx routes `/uploads/` to `http://127.0.0.1:5000` (not `alias`/`root`) during deployment!
- **Production Deployment Requirements:** Deploy compiled backend + frontend; verify Nginx `/uploads` config proxies to Express (do not modify Nginx until approved).

### Issue 6 — Silent PGlite Fallback
- **Original Vulnerability:** `connectPostgres()` caught PostgreSQL connection failures and silently opened a local empty PGlite database even in `NODE_ENV=production`.
- **Verified Root Cause:** [`backend/src/config/postgres.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/config/postgres.ts) lacked a `NODE_ENV === 'production'` gate around PGlite fallback, and `/health` / `/ready` in [`backend/src/app.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/app.ts) did not report or validate the active DB engine.
- **Files Modified:** [`backend/src/config/postgres.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/config/postgres.ts), [`backend/src/app.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/app.ts)
- **Fix Implemented:**
  - In `NODE_ENV === 'production'` (or when `DISABLE_PGLITE_FALLBACK=true`), missing `DATABASE_URL` or failed `pool.connect()` throws a fatal startup error instead of activating PGlite.
  - Exported `getDbStatus()` (`postgresql` | `pglite` | `disconnected`) and exposed `databaseEngine` in `/health` and `/ready`; both return HTTP `503` if disconnected or if production is not using `postgresql`.
  - Preserved local dev/test PGlite fallback cleanly when `NODE_ENV !== 'production'`.
- **Tests Performed & Result:** Automated Tests #10 & #11 — **PASS**.
- **Remaining Risks:** None locally.
- **Production Deployment Requirements:** Confirm `NODE_ENV=production` and valid `DATABASE_URL` (pointing to `appdb`) in PM2/env before restarting.

### Issue 7 — Backup Script Wrong Database Default & Runbook
- **Original Vulnerability:** [`backup.sh`](file:///d:/project%20zaid/inkcrm%20bank/backup.sh) defaulted to `postgresql://postgres:postgres@127.0.0.1:5432/inkcrm` when `DATABASE_URL` was unset, did not use `set -euo pipefail` (so `pg_dump` failures piped into `gzip` could exit `0`!), and did not verify archive integrity.
- **Verified Root Cause:** Unsafe default fallback and missing `pipefail` + verification in [`backup.sh`](file:///d:/project%20zaid/inkcrm%20bank/backup.sh).
- **Files Modified / Created:**
  - [`backup.sh`](file:///d:/project%20zaid/inkcrm%20bank/backup.sh)
  - [`docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md)
- **Fix Implemented:**
  - Added `set -euo pipefail` and `umask 077`.
  - Removed hardcoded `inkcrm` default; fails immediately with exit `1` if neither `DATABASE_URL` nor `PGDATABASE` is set.
  - Explicitly blocks `inkcrm` unless `ALLOW_LEGACY_INKCRM_DB=true` and supports `EXPECTED_PGDATABASE=appdb`.
  - Never prints connection strings or passwords.
  - Atomic temp-file write + non-empty check + `gzip -t` + PostgreSQL dump header verification before replacing target archive.
- **Tests Performed & Result:** Automated Test #12 (executed directly via Bash with unset DB, `inkcrm` DB, mismatched `EXPECTED_PGDATABASE`, and valid mocked `appdb` dump + secret-leak assertion) — **PASS**.
- **Remaining Risks:** Production VPS cron job has not been enabled yet (strictly deferred until approved).
- **Production Deployment Requirements:** After deployment approval, configure cron per [`docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md) and run one non-destructive scratch-DB restore drill.
