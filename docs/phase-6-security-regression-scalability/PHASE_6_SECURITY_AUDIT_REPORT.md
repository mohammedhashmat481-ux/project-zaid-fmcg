# PHASE 6 — SECURITY AUDIT REPORT
## Authentication, Authorization, Session Revocation & Hardening Fixes

**Project:** Nova Lead Nexa / inkCRM (`https://novaleadnexa.in`)  
**Phase:** Phase 6 — Security, Regression & Scalability Testing  
**Git Branch & HEAD:** `main` @ `adcd67754c543a6e9cb0134f5cda786797b5575b` (local & uncommitted)  
**Environment:** Isolated local PGlite test databases only (zero production VPS/PostgreSQL changes)  
**Overall Verdict:** **PASS — 6 Confirmed Defects Discovered, Fixed & Re-Verified (`101 / 101` assertions passing)**

---

## 1. Pre-Fix Security Audit Findings (Empirical Baseline)

Before applying hardening fixes, the new Phase 6 security suite (`backend/src/tests/phase6SecurityGovernanceConcurrency.test.ts`) was executed directly against the Phase 5 codebase (`5/9 PASSED, 4 FAILED`), empirically confirming real defects:

| ID | Confirmed Defect | Pre-Fix Evidence | Root Cause | Fix Implemented | Post-Fix Verification |
|---|---|---|---|---|---|
| **P6-SEC-01** | **Deactivated users retained access on routes not calling `getBranchContext`** | Test 1 **FAILED**: Deactivated user with unexpired JWT got `200 OK` on `GET /api/v1/auth/me` | `authenticate` (`authMiddleware.ts`) validated only JWT signature and did not check `users.is_active` | Added short-cached `auth:active:<orgId>:<userId>` check in `authenticate`, rejecting deactivated/deleted users with `401 Unauthorized`; evicted immediately in `invalidateBranchContextCache` & `invalidateAuthRoleCache` | Test 1 **PASS**: Deactivated user immediately received `401` on `/auth/me`, `/statuses`, `/modules`, `/dashboard/metrics`, and `/records/leads` |
| **P6-SEC-02** | **Branch Admin with legacy `'Admin'` RBAC role name passed `requireAdmin` on 17 org-wide routes** | Test 4 **FAILED**: Branch Admin holding `'Admin'` role got `201 Created` on `POST /api/v1/auth/roles` | `requireAdmin` (`authorization.ts`) checked only `isAdminRoleName(role.name)` without enforcing multi-branch Main Admin governance | Hardened `requireAdmin`: when multi-branch governance is active (`mainAdminUserId` set or `branchCount > 0`), only the explicitly designated `MAIN_ADMIN` passes; single-branch legacy orgs preserve exact existing admin behavior | Test 4 **PASS**: Branch Admin got `403` on `/auth/roles` (POST/PUT), `/tenants/branding`, `/statuses`, `/workflows`, and `/branches/designate-main-admin`; designated Main Admin succeeded (`200`) |
| **P6-SEC-03** | **Cross-branch transfer accepted inactive destination branch, lacked transaction atomicity & orphaned pre-transfer history/documents** | Test 7 **FAILED**: Transfer to user in inactive branch returned `200 OK`; pre-transfer activities/documents kept old `branch_id` | `POST /api/v1/records/transfer/leads` (`recordRoutes.ts`) did not validate destination branch active state, did not wrap lead/activity/doc/audit updates in `withTransaction`, and did not scope source update by `fromBranchId` | Added active destination branch validation (`400`), wrapped lead update + `activities` & `documents` `branch_id` propagation + `audit_logs` insert inside `withTransaction` with org row lock (`FOR UPDATE`), and added `fromBranchId` scoping | Test 7 **PASS**: Inactive destination rejected (`400`), concurrent burst moved lead once (`1+0=1`), pre-transfer activities & documents accessible to Branch B and revoked from Branch A |
| **P6-SEC-04** | **TOCTOU race condition on concurrent branch creation, reactivation & limit updates** | Code audit confirmed `countDocuments` ran outside any locked transaction in `branchRoutes.ts` | Concurrent multi-connection PostgreSQL requests could simultaneously read `activeCount < maxBranches` and exceed the configured branch cap | Wrapped `POST /branches`, `PUT /branches/:id`, and `PUT /branches/settings/limit` in `withTransaction` with `SELECT id, max_branches FROM organizations WHERE id = $1 FOR UPDATE` | Test 5 **PASS**: 6 simultaneous `POST /branches` + 1 reactivation against cap=4 yielded exactly `2` successes, `5` `409 BRANCH_LIMIT_REACHED`, `0` 500s, DB `activeCount = 4` |
| **P6-SEC-05** | **TOCTOU race condition on concurrent Main Admin designation/transfer** | Code audit confirmed caller authority was verified outside `withTransaction` without locking `organizations` | Two simultaneous transfer calls could allow a freshly demoted caller to overwrite a newly promoted Main Admin | Locked `organizations` (`FOR UPDATE`) inside `POST /branches/designate-main-admin` and re-verified `currentMain === callerId` (or bootstrap `currentMain === null`) inside the lock | Test 6 **PASS**: Competing simultaneous transfers returned `[200, 403]` (unauthorized hijack `403`), DB maintained strictly `1` active `MAIN_ADMIN` matching `organizations.main_admin_user_id` |
| **P6-CON-06** | **Single-connection PGlite `withTransaction` interleaving under concurrent promises** | Code audit of `backend/src/config/postgres.ts` lines 78–96 | Concurrent promises on single-connection PGlite could interleave `BEGIN`/`COMMIT` | Added lightweight promise queue (`pgliteTxQueue`) for PGlite transactions while preserving pooled `pg.Pool` concurrent clients for production PostgreSQL 18 | Verified across Phase 6 Tests 5, 6, 7 and Performance suite (`30` concurrent transactions PASS) |

---

## 2. Authentication & Session Lifecycle Coverage (Part 5)

Verified in `phase6SecurityGovernanceConcurrency.test.ts` Test 1 & `phase1SecuritySafety.test.ts`:
- Missing `Authorization` header / cookie: **`401 Unauthorized`**
- Invalid / tampered JWT signature: **`401 Unauthorized`**
- Expired JWT (`expiresIn: '-10s'`): **`401 Unauthorized`**
- Incomplete / step-up MFA tokens (`faceAuth: true`, `onboarding: true`, `mfa: true`): **`401 Unauthorized`**
- Manipulated `x-tenant-id` header mismatch against JWT `organizationId`: **`403 Forbidden`**
- Deactivated user account with still-unexpired JWT: **`401 Unauthorized`** immediately across `/auth/me`, `/statuses`, `/modules`, `/dashboard/metrics`, and `/records/leads`
- Logout & branch state cleanup: `authStore.ts` resets `branchStore` (`reset()`) and clears `INKCRM_QUERY_OFFLINE_CACHE` so zero branch context leaks across sessions.

---

## 3. Phase 1 Security Baseline Preservation

All **13 / 13** Phase 1 security assertions (`phase1SecuritySafety.test.js`) continued to pass with zero regressions, confirming demo-seeding locks, zero plaintext password exposure, cross-tenant IDOR protection, production PGlite block, and `backup.sh` safeguards remain intact.
