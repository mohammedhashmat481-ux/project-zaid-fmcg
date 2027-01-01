# NovaLeadNexa / inkCRM — Phase 1.2 Local Release Audit

**Audit Date:** 2027-01-01  
**Workspace:** `d:\project zaid\inkcrm bank`  
**Git Branch:** `main`  
**Baseline Commit:** `961d3dd` (*Fix Daily/Monthly/Annual reports IST dates & 1:1 Excel exports, Today's Follow-ups user-wise report, global search lead view, and remove My Campaign export buttons*)  
**Overall Local Release Audit Status:** **PASS** (All Phase 1 + 1.1 local source, build, test, and script artifacts verified consistent; zero production systems touched; zero commits/pushes made)

---

## 1. Local Git State & Preservation Audit

| Check | Result | Status |
| :--- | :--- | :---: |
| Git branch is `main` on baseline `961d3dd` | Confirmed (`git branch --show-current` -> `main`, `git log -1 --oneline` -> `961d3dd`) | **PASS** |
| All Phase 0 audit reports preserved | 8 files intact under `docs/phase-0-multi-branch-audit/` | **PASS** |
| All Phase 1 remediation reports & runbook preserved | 5 files under `docs/phase-1-security-remediation/` + `docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md` | **PASS** |
| All Phase 1.1 verification reports preserved | 6 files under `docs/phase-1.1-verification/` | **PASS** |
| Zero unintended resets, commits, or pushes | Confirmed (`HEAD` remains `961d3dd`; all changes strictly local) | **PASS** |
| Zero multi-branch schema or Phase 2 code introduced | Confirmed (no `branches` table, no `branch_id` columns, no SQL migrations) | **PASS** |

---

## 2. Modified & Created Release Files Inventory

### Backend TypeScript Source (16 modified, 2 created)
- **Created:**
  - [`backend/src/middleware/authorization.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/middleware/authorization.ts) — Authoritative org-scoped role/admin/menu authorization + `sanitizeUserOutput` + role cache invalidation.
  - [`backend/src/tests/phase1SecuritySafety.test.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/tests/phase1SecuritySafety.test.ts) — 13-suite automated security & safety regression test harness.
- **Modified:**
  - [`backend/src/app.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/app.ts)
  - [`backend/src/config/postgres.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/config/postgres.ts)
  - [`backend/src/middleware/authMiddleware.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/middleware/authMiddleware.ts)
  - [`backend/src/middleware/rbacMiddleware.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/middleware/rbacMiddleware.ts)
  - [`backend/src/routes/authRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/authRoutes.ts)
  - [`backend/src/routes/documentRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/documentRoutes.ts)
  - [`backend/src/routes/moduleRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/moduleRoutes.ts)
  - [`backend/src/routes/recordRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/recordRoutes.ts)
  - [`backend/src/routes/reportRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/reportRoutes.ts)
  - [`backend/src/routes/statusRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/statusRoutes.ts)
  - [`backend/src/routes/tenantRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/tenantRoutes.ts)
  - [`backend/src/routes/workflowRoutes.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/routes/workflowRoutes.ts)
  - [`backend/src/utils/cache.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/utils/cache.ts)
  - [`backend/src/utils/hierarchy.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/utils/hierarchy.ts)
  - [`backend/src/utils/seedDemoData.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/utils/seedDemoData.ts)
  - [`backend/src/utils/seeder.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/utils/seeder.ts)

### Frontend Source (5 modified, 1 created)
- **Created:** [`frontend/src/utils/documentDownload.ts`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/utils/documentDownload.ts)
- **Modified:**
  - [`frontend/src/pages/Dashboard.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/Dashboard.tsx)
  - [`frontend/src/pages/ModuleView.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/ModuleView.tsx)
  - [`frontend/src/pages/MyCampaign.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/MyCampaign.tsx)
  - [`frontend/src/pages/RecordForm.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/RecordForm.tsx)
  - [`frontend/src/pages/UsersManagement.tsx`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/pages/UsersManagement.tsx)

### Operations & Backup Script (1 modified)
- [`backup.sh`](file:///d:/project%20zaid/inkcrm%20bank/backup.sh)

---

## 3. TypeScript vs. Compiled JavaScript (`backend/dist`) Consistency Audit

All 16 modified `.ts` source files and the newly created `backend/src/middleware/authorization.ts` were verified against `backend/dist/`:

| Verification Check | Observed Result | Status |
| :--- | :--- | :---: |
| All 16 modified `backend/src/*.ts` -> `backend/dist/*.js` timestamps | `exists=True`, `distNewerOrEqual=True` for 16/16 files | **PASS** |
| `backend/src/middleware/authorization.ts` -> `backend/dist/middleware/authorization.js` | Exists locally (`fresh=True`), compiled by `tsc` (`outDir: "./dist"`, `rootDir: "./src"`) | **PASS** |
| Git tracking of `backend/dist/middleware/authorization.js` | **`gitTracked=False`** because root [`.gitignore`](file:///d:/project%20zaid/inkcrm%20bank/.gitignore) contains `dist/` while 58 older `backend/dist/*.js` files were previously force-tracked | **PASS (Risk Identified & Mitigated in Deployment Plan)** |
| Stale compiled JS files with no `.ts` source | 2 harmless legacy files (`backend/dist/utils/migrateMongoToPostgres.js`, `backend/dist/utils/test_metrics.js`) | **PASS** (noted) |
| Dependencies changed in `backend/package.json` or `frontend/package.json` | **Zero new npm dependencies added** (`package.json` unmodified) | **PASS** |

### Exact Production Build Procedure to Generate `backend/dist/middleware/authorization.js`
Because `dist/` is in `.gitignore`, committing normally will **NOT** commit `backend/dist/middleware/authorization.js`. Therefore, on the VPS during an approved deployment:
1. Run `cd /home/deploy/project-zaid-fmcg/backend && npm run build` (which executes `tsc` using [`backend/tsconfig.json`](file:///d:/project%20zaid/inkcrm%20bank/backend/tsconfig.json) and emits `dist/middleware/authorization.js` and all updated `dist/**/*.js` files directly from `src/`).
2. Verify `test -f /home/deploy/project-zaid-fmcg/backend/dist/middleware/authorization.js` **before** restarting `inkcrm-backend` in PM2.
3. Also rebuild frontend (`cd /home/deploy/project-zaid-fmcg/frontend && npm run build`) so `frontend/dist` includes `documentDownload` and the updated `UsersManagement`, `Dashboard`, `ModuleView`, `MyCampaign`, and `RecordForm` bundles.

---

## 4. Environment Variable Contract Audit

Inspected every `process.env.*` reference in `backend/src/` and [`ecosystem.config.cjs`](file:///d:/project%20zaid/inkcrm%20bank/ecosystem.config.cjs):

| Environment Variable | Required in Production? | Phase 1 / 1.1 Behavior | Local Audit Status |
| :--- | :---: | :--- | :---: |
| `NODE_ENV` | **MANDATORY (`production`)** | Disables silent PGlite fallback, blocks demo seeding, hides stack traces, enables secure cookies | **PASS** (code verified; VPS **NOT VERIFIED**) |
| `DATABASE_URL` (or `POSTGRES_URL`) | **MANDATORY (must target `appdb`)** | Missing or unreachable triggers fatal startup error in production (never activates PGlite) | **PASS** (code verified; VPS **NOT VERIFIED**) |
| `JWT_SECRET` | **MANDATORY (strong random, NOT `.env.example` default)** | Hardcoded fallback removed; missing causes `500` on auth; must NOT equal `super_secret_jwt_access_token_key_12345` | **PASS** (code verified; VPS **NOT VERIFIED**) |
| `JWT_REFRESH_SECRET` | **MANDATORY (strong random, NOT `.env.example` default)** | Hardcoded fallback removed; must NOT equal `super_secret_jwt_refresh_token_key_54321` | **PASS** (code verified; VPS **NOT VERIFIED**) |
| `ALLOW_DEMO_SEED` | **MUST BE UNSET / `false`** | Even if `true`, `NODE_ENV=production` still blocks `/seed-demo` (`403`) | **PASS** (code verified; VPS **NOT VERIFIED**) |
| `ENCRYPTION_KEY` | Recommended (32-char secret for Face MFA AES encryption) | Existing Face MFA decryption depends on preserving current production value — **DO NOT ROTATE** without re-enrolling faces | **PASS** (noted) |
| `PG_POOL_MAX`, `PG_STATEMENT_TIMEOUT_MS`, `PG_QUERY_TIMEOUT_MS`, `PG_MAX_PARALLEL_WORKERS_PER_GATHER` | Optional (safe defaults: `15`, `25000`, `28000`, `0`) | Preserves Round 3 2-vCPU protection | **PASS** |
