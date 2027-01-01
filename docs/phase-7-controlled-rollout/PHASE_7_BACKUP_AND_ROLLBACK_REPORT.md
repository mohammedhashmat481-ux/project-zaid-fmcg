# PHASE 7 — BACKUP & ROLLBACK READINESS REPORT
## Part 4: Verified Baseline Backup, Pre-Deployment Backup Plan & Controlled Rollback Procedure

**Production Database:** `appdb` (PostgreSQL 18.7 on `srv2076187`, `1966 MB`, `75G` free disk)  
**Runbook Reference:** `docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md`  
**Status:** **PREPARED — NO PRODUCTION OPERATIONS EXECUTED**

---

## 1. Existing Verified Baseline Backup (Phase 1.4 Gates 3 & 4)

- **Backup File:** `/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_06-51-40_UTC.dump` (`83M`, `-rw------- 1 root root`)
- **Checksum File:** `/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_06-51-40_UTC.dump.sha256`
- **SHA-256:** `5ca50a4f270d57e05852b64a2ac9d5a8e1424f2c11817d87fbeece0866e43a99` (`OK`)
- **Isolated Restore Drill (Gate 4):** Restored cleanly via stdin into `appdb_restore_verify_20270101` (`exit 0` in `93s`, all 10 tables, `115` valid indexes, `78` constraints, temp DB dropped cleanly).
- **Preservation Policy:** This Gate 3 backup MUST NOT be deleted or overwritten before or during Phase 7 deployment.

---

## 2. Fresh Pre-Deployment Backup Procedure (To Execute ONLY After Gate B Approval)

Immediately before running the Phase 2–6 PostgreSQL migration in Part 7:
1. Confirm `pg_isready` (`accepting connections`) and `>= 10 GB` free disk space on `/`.
2. Confirm target database is explicitly `appdb`.
3. Create a fresh timestamped custom-format compressed backup (`-Fc -Z 6`, `umask 077`, `chmod 600`, peer auth, zero password exposure) under `/var/backups/inkcrm/novaleadnexa_appdb_<UTC_TIMESTAMP>_pre_phase7.dump`.
4. Verify non-empty archive, `pg_restore --list` TOC integrity (all 10 core tables present), and generate + verify `.sha256` checksum.
5. Keep BOTH the Gate 3 backup and the fresh pre-Phase-7 backup intact throughout deployment and UAT.

---

## 3. Controlled Rollback Sequence (Zero Automatic DB Overwrite)

If any critical issue occurs during or after Part 7 deployment:

### Level 1 — Immediate Application Rollback (Zero Data Loss, ~30s Downtime)
Because the multi-branch SQL migration is strictly additive (nullable `branch_id` columns + separate `branches` table), Phase 1 commit `adcd67754c543a6e9cb0134f5cda786797b5575b` runs cleanly even if the new columns/table exist:
1. Capture `pm2 logs inkcrm-backend --lines 100 --nostream` and `/var/log/nginx/error.log` for root-cause analysis.
2. On VPS (`/home/deploy/project-zaid-fmcg`), check out the previously verified commit `adcd67754c543a6e9cb0134f5cda786797b5575b` (ONLY with explicit owner authorization; preserve `backend/.env.backup` and `backend/src/app.ts.backup`).
3. Rebuild backend & frontend (`cd backend && npm run build && cd ../frontend && npm run build`).
4. Restart ONLY `inkcrm-backend` (`pm2 restart inkcrm-backend`).
5. Verify `/ready`, `/health`, `https://novaleadnexa.in`, and unrelated PM2 processes.

### Level 2 — Additive Schema Rollback (ONLY With Separate Explicit Owner Approval)
- Only if the owner explicitly chooses to remove the empty/unused multi-branch schema objects after Level 1 app rollback:
  - Execute `sudo -u postgres psql -v ON_ERROR_STOP=1 -d appdb -f /home/deploy/project-zaid-fmcg/backend/sql/2027-01-01_phase2_multi_branch_foundation_rollback.sql`.
  - Preserves 100% of existing organizations, users, roles, leads, activities, audit_logs, documents, and notifications.

### Level 3 — Disaster Recovery Restore (NEVER Automatic)
- Never automatically restore over live `appdb`.
- If ever required, request explicit maintenance approval and follow Section 5 of `docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md` (stop `inkcrm-backend`, restore into `appdb_restored` owned by `appuser` from the verified `.dump` via stdin, atomic database rename swap, start `inkcrm-backend`, verify counts & health).
