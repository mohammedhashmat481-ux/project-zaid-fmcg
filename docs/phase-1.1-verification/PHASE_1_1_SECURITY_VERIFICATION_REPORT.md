# NovaLeadNexa / inkCRM — Phase 1.1 Independent Security Verification Report

**Audit Date:** 2027-01-01  
**Workspace:** `d:\project zaid\inkcrm bank` (Branch: `main`, Baseline HEAD: `961d3dd`, uncommitted local changes preserved)  
**Scope:** Independent source-code review and automated verification of all seven Phase 1 security & production-safety fixes, plus remediation of two additional defects discovered during Phase 1.1.

---

## 1. Independent Verification Summary (All 7 Issues)

| Issue # | Security / Safety Area | Verification Basis | Local Status | Production Status |
| :--- | :--- | :--- | :---: | :---: |
| **Issue 1** | Demo Seeding (`POST /api/v1/tenants/seed-demo`) | Source-code reviewed + Test verified (#1) | **PASS** | **NOT VERIFIED** (pending deploy & env check) |
| **Issue 2** | Role Management (`POST/PUT/DELETE /api/v1/auth/roles`) | Source-code reviewed + Test verified (#2) | **PASS** | **NOT VERIFIED** (pending deploy) |
| **Issue 3** | User Management, Privilege Escalation, Plaintext Passwords & JWT/MFA Tokens | Source-code reviewed + Defect #2 fixed in Phase 1.1 + Test verified (#3, #4, #8, #9) | **PASS** | **NOT VERIFIED** (env & historical DB cleanup **BLOCKED** pending approval) |
| **Issue 4** | Lead Transfers (`/transfer/lead-counts`, `/transfer/leads`) | Source-code reviewed + Test verified (#6) | **PASS** | **NOT VERIFIED** (pending deploy) |
| **Issue 5** | Cross-Tenant Security, IDOR, Granular Bulk-Assign, Exports, `/uploads/*`, Fail-Open Hierarchy | Source-code reviewed + Defect #1 fixed in Phase 1.1 + Test verified (#3, #5, #7, #9, #13) | **PASS** | **NOT VERIFIED** (Nginx `/uploads/` proxy check required) |
| **Issue 6** | Database Connection Safety (`postgres.ts` & `/health`, `/ready`) | Source-code reviewed + Test verified (#10, #11 — Scenarios B, C, E, F, G; Scenarios A & D source-code reviewed only — no dedicated disposable local PG test DB credentials configured) | **PASS** (Scenarios B, C, E, F, G); **NOT VERIFIED** for live PG connect (A, D) | **NOT VERIFIED** (pending deploy) |
| **Issue 7** | Backup Script Safety (`backup.sh`) & Runbook | Source-code reviewed + Live Bash test verified (#12) | **PASS** | **NOT VERIFIED** (no production backup/restore run) |

---

## 2. Two Genuine Defects Discovered & Remediated in Phase 1.1

Independent source inspection uncovered two genuine defects that Phase 1 missed:

### Defect 1 — Over-Broad `requireAdmin` & Missing Target-Agent Validation on Campaign Bulk Assignment
- **Files:** [`backend/src/routes/recordRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/recordRoutes.ts)
- **Root Cause:**
  1. Phase 1 applied blanket `requireAdmin` to `POST /records/campaigns/bulk-assign` and `GET /records/campaigns/allocation-stats`, blocking legitimate Team Leads / Sales Managers who are explicitly granted the granular `campaignassignments` / `campaigns` permission via Access Privilege (`role.permissions.menus` / `role.permissions.modules`).
  2. `POST /records/campaigns/bulk-assign` did not validate that submitted `agentNames` exist as active users in `req.organizationId`, nor restrict non-admin Team Leads to assigning solely within their reporting hierarchy (`HierarchyService.getVisibilityScope`).
  3. `AuditLog.create` passed `details` instead of the `audit_logs` schema columns (`newValue`, `ipAddress`, `userAgent`), dropping audit details.
- **Minimal Phase 1.1 Fix:**
  - Enforced granular RBAC (`isRequesterAdmin` OR `hasMenuPermissionOrAdmin(['campaignassignments'])` OR `authorizeModuleAction(..., 'campaignassignments', 'create')`).
  - Validated every submitted target employee against active users in `req.organizationId` (`403` on nonexistent/inactive/cross-org targets).
  - Restricted non-admin authorized Team Leads strictly to assigning to themselves and their reporting subordinates (`403` for outside peers).
  - Scoped `GET /campaigns/allocation-stats` by `HierarchyService.buildSqlFilter` + user-scoped cache key for non-admin authorized managers.
  - Persisted complete `AuditLog` (`newValue`, `ipAddress`, `userAgent`).
- **Verification:** Test #13 in [`phase1SecuritySafety.test.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/tests/phase1SecuritySafety.test.ts) & Cases 6–9 in `verify_mycamp_scope_status.js` — **PASS**.

### Defect 2 — Step-Up Temporary Tokens (`faceAuth` / `onboarding` / `mfa`) Accepted by `authenticate` Middleware
- **Files:** [`backend/src/middleware/authMiddleware.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/middleware/authMiddleware.ts), [`backend/src/app.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/app.ts)
- **Root Cause:** Temporary step-up tokens issued during password step 1 (`{ id, faceAuth: true }`, `{ id, onboarding: true }`, `{ id, mfa: true }`) are signed with `JWT_SECRET`. Because `authenticate` did not reject step-up tokens or tokens missing `id`/`organizationId`, a user who had not yet passed Face MFA could present their `faceAuth` tempToken to `POST /api/v1/auth/face/disable` or `GET /api/v1/auth/me` (routes that use `authenticate` without `requireTenant`) and bypass Face MFA.
- **Minimal Phase 1.1 Fix:** `authenticate` (and `/uploads/*` JWT check in `app.ts`) now immediately reject any token missing `id` or `organizationId`, or carrying `faceAuth`, `onboarding`, or `mfa` flags, with **`401 Unauthorized`**.
- **Verification:** Test #9 in [`phase1SecuritySafety.test.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/tests/phase1SecuritySafety.test.ts) — **PASS** (`faceAuth` on `/face/disable` = `401`, `onboarding` on `/me` = `401`, missing-`id` JWT = `401`, mismatched `x-tenant-id` = `403`).

---

## 3. Issue-by-Issue Verification Details

### Issue 1 — Demo Seeding (`backend/src/routes/tenantRoutes.ts`)
- **Source-code reviewed:** Confirmed `authenticate`, `requireTenant`, `requireAdmin` middleware applied; `if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true')` returns `403`; `Organization.countDocuments() > 0` returns `409`. `ALLOW_DEMO_SEED=true` CANNOT override `NODE_ENV === 'production'`.
- **Test verified:** Test #1 (`unauth=401, emp=403, noFlag=403, prod=403, existingOrg=409`) — **PASS**.

### Issue 2 — Role Management (`backend/src/routes/authRoutes.ts`)
- **Source-code reviewed:** Confirmed `authenticate, requireTenant, requireAdmin` on `POST/PUT/DELETE /auth/roles(/:id)`; strict `organizationId` filter; system & admin role rename/disable/delete protection (`400`); reserved admin role name creation/rename blocked (`400`); in-use role deletion blocked (`400`); custom roles default to least-privilege `own`/`none`; cache invalidated immediately.
- **Test verified:** Test #2 — **PASS**.

### Issue 3 — User Management & Secrets (`authRoutes.ts`, `authMiddleware.ts`, `authorization.ts`, `seeder.ts`, `seedDemoData.ts`, `UsersManagement.tsx`)
- **Source-code reviewed:** Confirmed zero email-substring (`'ink'`) or job-title (`TELI CALLER`, `SALES MANAGER`) admin checks remain; non-admin self-edit strictly allowlists `firstName`/`lastName`/`password` and blocks 15 protected security fields (`403`); cross-org user edits/deletes return `404`/`403`; bcrypt cost `12`; `plainPassword` set to `null` on all write paths; `sanitizeUserOutput` strips `passwordHash`, `plainPassword`, `refreshTokens`, `twoFactor.secret`, `faceRecognition.encryptedEmbedding`; hardcoded JWT fallbacks removed; step-up temp tokens rejected by `authenticate`.
- **Test verified:** Tests #3, #4, #8, #9 — **PASS**.
- **Historical Production Data Risk:** Existing rows in production `appdb.users.plain_password` are **BLOCKED** pending separate post-backup approval (never exposed by API).

### Issue 4 — Lead Transfers (`backend/src/routes/recordRoutes.ts`)
- **Source-code reviewed:** Confirmed `requireAdmin` on `GET /transfer/lead-counts` and `POST /transfer/leads`; source & target agent org ownership verified (`403` on cross-org); disabled target blocked (`400`); full `AuditLog` persisted with `oldValue`, `newValue`, `transferredIdsSample`, `ipAddress`, `userAgent`.
- **Test verified:** Test #6 — **PASS**.

### Issue 5 — Cross-Tenant Security & Authorization
- **Source-code reviewed:** Verified every listed surface: status PUT/DELETE IDOR removed + `requireAdmin`; bulk import, delete preview, bulk delete, recover-deleted, branding, modules, workflows, campaign statuses all `requireAdmin`; bulk assign & allocation-stats use granular `campaignassignments`/`campaigns` RBAC with strict org + hierarchy target validation; individual records & activities enforce `moduleId` + `organizationId` + `HierarchyService`; dropdown users, `filters-meta`, `campaign-matrix`, `telecaller-performance`, `funnel-analytics` enforce `HierarchyService`; report exports enforce `hasMenuPermissionOrAdmin`; `/documents/*` and `/uploads/*` enforce JWT + org + uploader/record access while keeping public org logo/favicon/login_bg working; `HierarchyService` fails closed on missing identity.
- **Test verified:** Tests #3, #5, #7, #9, #13 — **PASS**.

### Issue 6 — Database Connection Safety (`backend/src/config/postgres.ts`, `backend/src/app.ts`)
| Scenario | Method | Observed Result | Status |
| :--- | :--- | :--- | :---: |
| A. Dev with valid PostgreSQL | Source-code review (no dedicated disposable local PG test DB credentials configured; existing local `postgresql-x64-17` service left untouched) | `pool.connect()` succeeds, `engine='postgresql'`, skips PGlite | **NOT VERIFIED** (source-code reviewed) |
| B. Dev with unavailable PostgreSQL | Live test (#10d) (`NODE_ENV=development`, `127.0.0.1:1`) | Logs warning, cleanly falls back to local PGlite (`engine='pglite'`) | **PASS** |
| C. Test environment | Live test (#11) (`NODE_ENV=test`, unset URL) | Cleanly initializes local PGlite (`engine='pglite'`) | **PASS** |
| D. Prod with valid PostgreSQL | Source-code review (production DB intentionally untouched) | `pool.connect()` succeeds, `/ready` returns `200` + `databaseEngine='postgresql'` | **NOT VERIFIED** (source-code reviewed) |
| E. Prod with missing `DATABASE_URL` | Live test (#10a) (`NODE_ENV=production`, unset URL) | Throws fatal error immediately; `engine='disconnected'` | **PASS** |
| F. Prod with invalid PG credentials | Live test (#10c) (`NODE_ENV=production`, mock PG wire `28P01` error) | Throws fatal error (`password authentication failed`); `engine='disconnected'` (never PGlite) | **PASS** |
| G. Prod with PG unavailable | Live test (#10b) (`NODE_ENV=production`, `127.0.0.1:1` ECONNREFUSED) | Throws fatal error; `engine='disconnected'` (never PGlite); `/ready` returns `503` if non-PG | **PASS** |

### Issue 7 — Backup Script Safety (`backup.sh` & Runbook)
- **Source-code reviewed:** Confirmed `set -euo pipefail`, `umask 077`, no hardcoded `inkcrm` default, mandatory `DATABASE_URL` or `PGDATABASE`, `inkcrm` blocked unless `ALLOW_LEGACY_INKCRM_DB=true`, `EXPECTED_PGDATABASE` assertion, atomic temp file + `chmod 600`, non-empty + `gzip -t` + `"PostgreSQL database dump"` header verification, zero credential printing. Confirmed [`docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md) accurately matches `backup.sh`.
- **Test verified:** Live Git Bash execution in Test #12 — **PASS**.
