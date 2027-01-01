# NovaLeadNexa / inkCRM — Phase 1 Database & Production Safety Report

**Scope:** Issue 6 (Silent PGlite Fallback), Issue 7 (`backup.sh` Database Selection & Runbook), Database Migration Impact, and Production Configuration Requirements.  
**Production Database Touch Status:** **ZERO** (No connection, query, migration, backup, or restore was run against production `appdb`).

---

## 1. Issue 6 — Silent PGlite Fallback Remediation

### Verified Root Cause
In [`backend/src/config/postgres.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/config/postgres.ts), whenever `pool.connect()` threw an error (e.g., PostgreSQL restarting or temporarily unreachable), the `catch` block logged a warning, set `pool = null`, and unconditionally fell through to initializing an empty local PGlite database at `pg-data/`. In production, this could silently serve an empty local database while `/health` and `/ready` still reported `"connected"`.

### Implemented Safeguards
1. **Strict Production Fail-Fast (`connectPostgres`):**
   - Evaluates `isProduction = process.env.NODE_ENV === 'production'` and `allowPgliteFallback = !isProduction && process.env.DISABLE_PGLITE_FALLBACK !== 'true'`.
   - In production, if `DATABASE_URL`/`POSTGRES_URL` is missing/invalid OR if `pool.connect()` fails, `connectPostgres()` cleans up the pool and throws an explicit fatal error (`[PostgreSQL FATAL] ... Silent PGlite fallback is disabled.`).
   - Local development and automated tests (`NODE_ENV !== 'production'`) retain seamless PGlite fallback unless `DISABLE_PGLITE_FALLBACK=true`.
2. **Engine-Aware Health & Readiness Endpoints (`backend/src/app.ts`):**
   - Exported `getDbStatus()` returning `{ engine: 'postgresql' | 'pglite' | 'disconnected', connected: boolean }`.
   - `GET /health` and `GET /ready` now report `databaseEngine`.
   - In `NODE_ENV=production`, if `databaseEngine !== 'postgresql'` or `SELECT 1` fails, both `/ready` and `/health` return HTTP `503`.

### Verification Status
- **Local Automated Test #10 (Production fail-fast + `/ready` 503):** **PASS**
- **Local Automated Test #11 (Local dev/test PGlite fallback):** **PASS**
- **Live VPS Verification:** **NOT VERIFIED** (deferred until approved deployment; check `curl -fsS http://127.0.0.1:5000/ready` returns `"databaseEngine":"postgresql"`).

---

## 2. Issue 7 — Backup Script & Runbook

### Verified Root Cause
The previous [`backup.sh`](file:///d:/project%20zaid/inkcrm%20bank/backup.sh) had four critical defects:
1. Defaulted silently to `postgresql://postgres:postgres@127.0.0.1:5432/inkcrm` instead of failing when `DATABASE_URL` was unset — silently targeting the wrong database (`inkcrm` instead of production `appdb`).
2. Lacked `set -euo pipefail`, allowing a failed `pg_dump` piped to `gzip` to exit with code `0` and create an empty `.sql.gz` file marked "success".
3. Performed no integrity check (`gzip -t`) or dump header check.
4. Did not enforce `umask 077` / `chmod 600` on backup files.

### Implemented Safeguards
- Rewrote [`backup.sh`](file:///d:/project%20zaid/inkcrm%20bank/backup.sh):
  - `set -euo pipefail` + `umask 077`
  - Refuses to execute if both `DATABASE_URL` and `PGDATABASE` are unset
  - Blocks database name `inkcrm` unless `ALLOW_LEGACY_INKCRM_DB=true`
  - Supports `EXPECTED_PGDATABASE=appdb` assertion
  - Never prints `DATABASE_URL`, passwords, or connection URIs
  - Writes atomically via temp file + `mv`, verifies non-empty size, `gzip -t`, and `"PostgreSQL database dump"` header before publishing with `chmod 600`
- Created full operational runbook: [`docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md)

### Verification Status
- **Local Automated Test #12 (Bash execution against unset DB, `inkcrm`, mismatch, valid mocked `appdb`, secret-leak check):** **PASS**
- **Live VPS Backup Execution:** **NOT VERIFIED** (strictly prohibited during Phase 1; run after approval using the Runbook).

---

## 3. Database Migrations Required for Phase 1

| Migration | Required Before Deploy? | Description | Status |
| :--- | :---: | :--- | :--- |
| **Schema Changes** | **NO** | Zero schema migrations, zero new tables, zero `branch_id` columns introduced in Phase 1. | None required |
| **Optional Post-Deploy Data Cleanup (Plaintext Password Scrub)** | Optional (Separately Approved) | `UPDATE users SET plain_password = NULL WHERE plain_password IS NOT NULL;` to wipe legacy plaintext passwords stored before Phase 1. Does NOT affect login (`password_hash` is used for bcrypt auth). API already strips `plainPassword` on all endpoints. | **BLOCKED pending explicit approval** |

---

## 4. Required Production Configuration Checks (Before Deploying Phase 1)

Before deploying Phase 1 to `novaleadnexa.in`, verify these environment variables and Nginx settings on the VPS (do not change until approved):

1. **`backend/.env` / PM2 ecosystem:**
   - `NODE_ENV=production`
   - `DATABASE_URL` points explicitly to `appdb`
   - `JWT_SECRET` is explicitly set (strong random secret — hardcoded fallback removed!)
   - `JWT_REFRESH_SECRET` is explicitly set (strong random secret — hardcoded fallback removed!)
   - `ALLOW_DEMO_SEED` is **unset** (or `false`)
2. **Nginx `/uploads` routing:**
   - Verify Nginx proxies `/uploads/` to `http://127.0.0.1:5000` (not serving `/uploads/` directly from disk via `alias`/`root`), so the new Express `/uploads/*` authentication and tenant-ownership guard protects sensitive lead/KYC documents in production.
3. **PostgreSQL Backup Cron:**
   - After deployment, configure scheduled verified backups of `appdb` per [`docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md).
