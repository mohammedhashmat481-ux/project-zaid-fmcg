# 02 — LOCAL IMPLEMENTATION SUMMARY
## Branch Subdomain Mapping, Security Enforcement & Frontend Integration

**Baseline Commit:** `1836197b42074a804a3f2d1480f98751130c2de0` (local uncommitted changes only; zero Git commits/pushes)

---

## 1. Backend Changes Implemented Locally

| File | Type | Purpose |
|---|---|---|
| `backend/sql/2027-01-01_post_rollout_branch_subdomains.sql` | **NEW** | Additive nullable `branches.subdomain VARCHAR(63)` + unique partial index `uq_branches_subdomain` + org lookup index `idx_branches_org_subdomain` |
| `backend/sql/2027-01-01_post_rollout_branch_subdomains_rollback.sql` | **NEW** | Safe rollback removing only `subdomain` column and its two indexes (0 data loss) |
| `backend/src/utils/branchHost.ts` | **NEW** | Reserved subdomain blocklist (38 names including `www`, `api`, `admin`, `mail`, `ftp`), RFC 1123 subdomain & hostname validation, trusted `Host`-only extraction (never trusts forged `X-Forwarded-Host`), cached DB lookup (`branch:host:<sub`), and `enforceHostBranchAccess()` policy engine |
| `backend/src/models/Branch.ts` | **MODIFIED** | Added `subdomain?: string | null` field & `PgModel` column mapping |
| `backend/src/config/postgres.ts` | **MODIFIED** | Added idempotent `branches.subdomain` column & unique indexes to `initPostgresSchema()` |
| `backend/src/app.ts` | **MODIFIED** | Added `app.set('trust proxy', 'loopback')`, Helmet CSP `connectSrc` `https://*.novaleadnexa.in`, and strict CORS regex `/^https?:\/\/([a-z0-9-]+\.)?novaleadnexa\.in(:\d+)?$/i` |
| `backend/src/middleware/tenantMiddleware.ts` | **MODIFIED** | Resolves `req.organizationId` cleanly from validated active branch subdomain on `Host` when `x-tenant-id` is absent |
| `backend/src/middleware/authMiddleware.ts` | **MODIFIED** | Enforces `resolveRequestBranchHost(req)` + `enforceHostBranchAccess()` on **every** protected API request (rejects invalid `400`, unknown `404`, disabled `403`, cross-branch JWT replay `403`, cross-org `403`, and non-Main-Branch root-domain access `403`) |
| `backend/src/middleware/branchScope.ts` | **MODIFIED** | Invalidates `branch:host:` cache automatically inside `invalidateBranchContextCache()` |
| `backend/src/routes/authRoutes.ts` | **MODIFIED** | Enforces host validation at top of `POST /api/v1/auth/login` (rejecting invalid/unknown/disabled hosts immediately) and `enforceHostBranchAccess()` after password verification (before issuing any onboarding/MFA/JWT tokens) |
| `backend/src/routes/branchRoutes.ts` | **MODIFIED** | Added public `GET /api/v1/branches/resolve-host` (safe non-sensitive fields only), Main-Admin `GET /api/v1/branches/check-subdomain`, `subdomain` persistence + atomic uniqueness guard inside `POST /` and `PUT /:id`, `branchUrl`/`employeeCount`/`branchAdmin` enrichment on `GET /`, and host metadata on `GET /context` |
| `backend/src/tests/postRolloutBranchSubdomains.test.ts` | **NEW** | 9-case end-to-end automated security, spoofing, migration, and UI contract test suite |

---

## 2. Frontend Changes Implemented Locally (Zero Dashboard Redesign)

| File | Type | Purpose |
|---|---|---|
| `frontend/src/pages/BranchManagement.tsx` | **MODIFIED** | Added optional **Branch Subdomain** field (`<slug>.novaleadnexa.in`) with live debounced availability validation (`/branches/check-subdomain`), live URL preview, and clickable **Portal URL** column in the branches table |
| `frontend/src/pages/Login.tsx` | **MODIFIED** | Calls public `GET /api/v1/branches/resolve-host` on load; displays clean branch portal badge (`<Branch Name> Portal`) under the logo when resolved, or clear error banner on unknown/disabled branch subdomains |
| `frontend/src/store/branchStore.ts` | **MODIFIED** | Tracks `subdomain`, `branchUrl`, `primaryDomain`, and `hostBranchId` (when Main Admin opens a branch subdomain directly without a prior session selection, defaults initial view to that host branch while keeping full switching intact) |
