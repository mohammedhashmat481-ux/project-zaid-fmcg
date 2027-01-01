# PHASE 7 — PRODUCTION DEPLOYMENT REPORT
## Part 7: Controlled Multi-Branch Rollout on `srv2076187` (`https://novaleadnexa.in`)

**Project:** Nova Lead Nexa / inkCRM (`https://novaleadnexa.in`)  
**VPS Host:** `srv2076187` (`187.126.116.49`)  
**Deployed Commit SHA:** `1836197b42074a804a3f2d1480f98751130c2de0` *(fast-forward from `adcd67754c543a6e9cb0134f5cda786797b5575b`)*  
**Explicit Owner Authorization:** Received (`APPROVE GATE B`) prior to any production action  
**Part 7 Status:** **PASS — LIVE IN PRODUCTION WITH ZERO ERRORS & ZERO UNRELATED SERVICE DISRUPTION**

---

## 1. Pre-Deployment Health & Fresh Backup Verification

| Check | Observed Production Output | Result |
|---|---|---|
| PostgreSQL accepting connections (`pg_isready`) | `/var/run/postgresql:5432 - accepting connections` | **PASS** |
| Free disk space on `/` | `74 GB` available (minimum `10 GB`) | **PASS** |
| Target DB identity | `appdb` | **PASS** |
| Pre-deploy `/ready` | `{"status":"READY","database":"connected","databaseEngine":"postgresql"}` | **PASS** |
| Fresh Pre-Phase-7 Backup | `/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_10-58-21_UTC_pre_phase7.dump` (`83M`, `-rw------- 1 root root`) | **PASS** |
| Fresh Backup Integrity | `sha256sum -c`: `OK` \| `pg_restore --list`: `158` TOC entries | **PASS** |
| Gate 3 Backup Preservation | `/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_06-51-40_UTC.dump` preserved untouched | **PASS** |

---

## 2. Non-Destructive VPS Git Synchronization

- **Command:** `git fetch origin && git pull --ff-only origin main`
- **Observed Output:** `Updating adcd677..1836197` (`Fast-forward`, `109 files changed, 11485 insertions(+), 329 deletions(-)`)
- **Verified Live HEAD:** `1836197b42074a804a3f2d1480f98751130c2de0`
- **VPS-Only Files Confirmed Preserved:**
  - `backend/.env.backup` (`457` bytes, Oct 20)
  - `backend/src/app.ts.backup` (`5419` bytes, Oct 20)

---

## 3. PostgreSQL 18 Additive Migration (`appdb`, `SET ROLE appuser`)

- Executed all **23** additive DDL + `CREATE INDEX CONCURRENTLY IF NOT EXISTS` statements (outside transaction blocks) under `SET ROLE appuser` with **zero errors**.
- **Ownership Verification (`pg_tables`):**
  - `branches` → **`appuser`**
  - `organizations` → **`appuser`**
  - `users` → **`appuser`**
  - `custom_records` → **`appuser`**
- **Index Validity (`pg_index`):**
  - `total_public_indexes`: **`129`** *(up from `115` → all `14` new Phase 2 PK + unique + composite branch indexes present)*
  - `invalid_indexes`: **`0`**
  - Confirmed indexes: `branches_pkey`, `idx_activities_org_branch_rec`, `idx_audit_org_branch_created`, `idx_branches_org_active`, `idx_cr_org_branch_mod_created`, `idx_cr_org_branch_mod_status`, `idx_docs_org_branch_rec`, `idx_notifications_org_branch_usr`, `idx_users_org_branch`, `idx_users_org_branch_role`, `uq_branches_one_main_per_org`, `uq_branches_org_code`, `uq_branches_org_name`, `uq_users_one_main_admin_per_org`.
- **Zero Data Loss Confirmed Live:**
  - `organizations`: `1` | `users`: `25` | `branches`: `0` | `custom_records`: `441,378` | `activities`: `860,158`.

---

## 4. Production Builds & Controlled PM2 Restart (`inkcrm-backend` ONLY)

- **Backend Build (`cd backend && npm run build`):** **PASS** (`tsc` exited `0`; generated `dist/middleware/branchScope.js` `7.2K`, `dist/models/Branch.js` `1.2K`, `dist/routes/branchRoutes.js` `38K`, `dist/server.js` `13K`).
- **Frontend Build (`cd frontend && npm run build`):** **PASS** (`✓ 3055 modules transformed`, `✓ built in 18.00s`; generated `dist/assets/BranchManagement-p36QlBck-1798801678569.js` `27K` / `5.46 kB` gz and `dist/index.html` `2.4K`).
- **PM2 Restart:** `pm2 restart inkcrm-backend` → `[PM2] [inkcrm-backend](6) ✓` (PID `2006058`, `online`, `cpu: 0%`, `mem: 77.4mb`).
- **Startup Log (`11:08:17`):** Graceful shutdown → `Pool connected successfully to PostgreSQL server.` → `Validating & Initializing Database Schema...` → `inkCRM Backend API Server Running | Port: 5000 | Mode: production` (**zero startup or permission errors**).

---

## 5. Post-Deployment Health & Unrelated Service Verification

- `ss -tlnp | grep :5000`: `LISTEN 0 511 *:5000 ... pid=2006058`
- `GET http://127.0.0.1:5000/ready`: `{"status":"READY","database":"connected","databaseEngine":"postgresql"}`
- `GET http://127.0.0.1:5000/health`: `{"status":"UP","uptimeSeconds":4,"database":"connected","databaseEngine":"postgresql","memory":{"rssMb":78,"heapUsedMb":16,"heapTotalMb":33},"totalSlowRequests":0,"averageDurationMS":4}`
- `GET https://novaleadnexa.in/`: **`HTTP 200`**
- **Unrelated PM2 Applications:** All `6` other apps (`asif-petrol-pump-api` ×2, `bellaryonline-api`, `qelvora-voice-api`, `school-erp-backend`, `school-erp-db`) remained `online`, `uptime: 2D`, `restarts: 0`. PostgreSQL, Nginx, and Docker containers were NOT restarted or modified.

---

## 6. Pending Verification Steps

- **Part 8 — Interactive Browser UAT:** Ready to execute on `https://novaleadnexa.in` (not yet marked complete until owner confirms live browser walkthrough).
