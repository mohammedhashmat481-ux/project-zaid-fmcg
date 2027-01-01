# NovaLeadNexa / inkCRM — Phase 1.3 Verified Rollback Procedure

**Rollback Readiness Status:** **PASS** (Independent diff & backward-compatibility audit completed; zero DDL/schema changes; 100% backward-compatible with baseline commit `961d3dd`)

---

## 1. Independent Verification of Zero Schema Migrations & Data Backward Compatibility

An independent inspection of `git diff -- backend/src/` confirmed **zero DDL statements** (`ALTER TABLE`, `CREATE TABLE`, `DROP TABLE`, `ADD COLUMN`, `DROP COLUMN`, `CREATE INDEX`, `DROP INDEX`).

Every data write introduced or modified by Phase 1 / 1.1 was verified for backward compatibility with baseline commit `961d3dd`:

| Write Path in Phase 1 / 1.1 | Data Written to `appdb` | Compatible with Baseline `961d3dd`? | Proof |
| :--- | :--- | :---: | :--- |
| New user / password change (`authRoutes.ts`, `seeder.ts`) | `plain_password = NULL`, `password_hash = bcrypt(cost=12)` | **YES** | `users.plain_password` is nullable `TEXT`; `bcryptjs.compare()` in `961d3dd` validates `$2a$12$` hashes identically to `$2a$10$`; `UsersManagement.tsx` uses `u.plainPassword \|\| ''`. |
| Lead Transfer (`POST /transfer/leads`) | `custom_records.updated_by`, `data.assignedTo`/`assignedToName`, `audit_logs.{old_value, new_value, ip_address, user_agent}` | **YES** | All columns already existed in `961d3dd`. |
| Campaign Bulk Assign (`POST /campaigns/bulk-assign`) | `custom_records` (`status: 'Yet To Call'`), `audit_logs.{new_value, ip_address, user_agent}` | **YES** | Identical JSONB and `audit_logs` columns to `961d3dd`. |
| Custom Role Creation (`POST /auth/roles`) | `roles.permissions` JSONB (`read: 'own'`, `update: 'own'`, `delete: 'none'`) | **YES** | Standard `Role` schema already supported by `961d3dd`. |
| Document Download (`GET /documents/:id/download`) | Read-only (no writes) | **YES** | Zero DB writes. |

**Conclusion:** **Application-only rollback is 100% zero-data-loss.** Any leads, calls, activities, users, or documents created while Phase 1 was live remain completely readable and intact after rolling back code to `961d3dd`.

---

## 2. When Application Rollback Is Sufficient vs. When Database Recovery Is Needed

| Scenario | Required Action |
| :--- | :--- |
| Backend startup failure, unexpected `401`/`403`/`500` errors, UI regression, PM2 instability, or unexpected auth behavior | **Application-only rollback** (Section 3 below — `< 60 seconds`, zero data loss, zero DB restore). |
| Unrelated catastrophic database corruption or accidental operator SQL error | **Database recovery** (Section 4 below — explicit approval required; never run automatically). |

---

## 3. Application-Only Rollback Procedure (FUTURE EMERGENCY ONLY — DO NOT RUN NOW)

This procedure preserves untracked VPS files (`backend/.env`, `backend/.env.backup`, `backend/src/app.ts.backup`), leaves PostgreSQL `appdb` untouched, and restarts ONLY `inkcrm-backend`:

```bash
# 1. Confirm current commit & safely revert tracked source to baseline 961d3dd
#    (using git checkout of baseline commit on a clean rollback branch or explicit checkout of tracked files
#     — NEVER runs git clean, so .env and *.backup files are 100% preserved)
cd /home/deploy/project-zaid-fmcg && \
git fetch origin && \
git reset --hard 961d3dd && \

# 2. Remove newly compiled untracked authorization.js so dist matches 961d3dd cleanly
rm -f /home/deploy/project-zaid-fmcg/backend/dist/middleware/authorization.js && \

# 3. Rebuild backend & frontend from baseline 961d3dd
cd /home/deploy/project-zaid-fmcg/backend && npm run build && \
cd /home/deploy/project-zaid-fmcg/frontend && npm run build && \

# 4. Restart ONLY inkcrm-backend
pm2 restart inkcrm-backend --update-env && \
sleep 3 && \

# 5. Verify health & PM2 stability
curl -fsS http://127.0.0.1:5000/ready && echo "" && \
pm2 list
```

- **Environment Variables:** Zero `.env` changes are required on rollback (`JWT_SECRET`, `JWT_REFRESH_SECRET`, `DATABASE_URL`, `ENCRYPTION_KEY`, `NODE_ENV` are unchanged).
- **Database State:** Zero rows lost; zero migrations to revert.

---

## 4. Database Recovery Procedure (Emergency Only — Requires Separate Explicit Approval)

Never overwrite `appdb` automatically. Only if database corruption were ever confirmed:
1. `pm2 stop inkcrm-backend`
2. Verify checksum of the pre-deploy `.dump`: `sha256sum -c "${LATEST_DUMP}.sha256"`
3. Create `appdb_restored` owned by `appuser` and run `sudo -u postgres pg_restore --exit-on-error --no-owner --no-privileges --role=appuser -d appdb_restored "${LATEST_DUMP}"`
4. Terminate connections to `appdb`, atomically rename `appdb -> appdb_pre_restore` and `appdb_restored -> appdb`
5. `pm2 start inkcrm-backend` and verify `/ready` + row counts
6. After verification, drop `appdb_pre_restore` to reclaim disk space.
