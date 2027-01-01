# PHASE 2 — DATABASE MIGRATION REPORT

**Forward Migration File:** `backend/sql/2027-01-01_phase2_multi_branch_foundation.sql`  
**Rollback Migration File:** `backend/sql/2027-01-01_phase2_multi_branch_foundation_rollback.sql`  
**Production Execution Status:** **NOT EXECUTED ON PRODUCTION** (local isolated verification ONLY)

---

## 1. Migration Safety Classification

| Check | Result | Evidence |
|---|---|---|
| 100% Additive Forward DDL | **PASS** | Uses only `CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, and `CREATE [UNIQUE] INDEX IF NOT EXISTS` |
| Zero Destructive Operations in Forward SQL | **PASS** | Zero `DROP`, `TRUNCATE`, `DELETE`, or `UPDATE` statements |
| Idempotent Re-Execution | **PASS** | Verified by executing forward SQL twice consecutively on isolated PGlite with zero errors |
| Clean Reversibility (Rollback) | **PASS** | Verified forward -> rollback -> re-apply cycle on isolated PGlite |
| Existing Data Preservation | **PASS** | Pre-existing `organizations`, `users`, and `custom_records` rows verified 100% intact before migration, after forward migration, after rollback, and after re-apply |
| No Heuristic Data Guessing | **PASS** | Existing rows keep `branch_id = NULL`, `organizations.main_admin_user_id = NULL`, `users.branch_role = 'EMPLOYEE'`; assignment occurs only via explicit Main Admin API calls |

---

## 2. Objects Created by Forward Migration

1. **Table:** `branches` (with `FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT`).
2. **Branch Indexes (4):**
   - `uq_branches_org_code`
   - `uq_branches_org_name`
   - `uq_branches_one_main_per_org` (`WHERE is_main_branch = TRUE`)
   - `idx_branches_org_active`
3. **Columns Added (9):**
   - `organizations.max_branches` (`INT NOT NULL DEFAULT 10`)
   - `organizations.main_admin_user_id` (`VARCHAR(64)`)
   - `users.branch_id` (`VARCHAR(64)`)
   - `users.branch_role` (`VARCHAR(32) NOT NULL DEFAULT 'EMPLOYEE'`)
   - `custom_records.branch_id` (`VARCHAR(64)`)
   - `activities.branch_id` (`VARCHAR(64)`)
   - `documents.branch_id` (`VARCHAR(64)`)
   - `audit_logs.branch_id` (`VARCHAR(64)`)
   - `notifications.branch_id` (`VARCHAR(64)`)
4. **Operational & Governance Indexes (9):**
   - `idx_users_org_branch`, `idx_users_org_branch_role`, `uq_users_one_main_admin_per_org` (`WHERE branch_role = 'MAIN_ADMIN' AND is_active = TRUE`)
   - `idx_cr_org_branch_mod_created`, `idx_cr_org_branch_mod_status`
   - `idx_activities_org_branch_rec`, `idx_docs_org_branch_rec`, `idx_audit_org_branch_created`, `idx_notifications_org_branch_usr`

---

## 3. Production Execution Caveat (For Future Approved Deployment)

- On the live ~2 GB `appdb` database (`custom_records`), creating `idx_cr_org_branch_mod_created` and `idx_cr_org_branch_mod_status` during a live production window should be executed with `CREATE INDEX CONCURRENTLY IF NOT EXISTS` outside a transaction block (after taking a fresh verified backup and verifying `pg_index.indisvalid = true`) to prevent table-write locking on `custom_records`.
- **No migration has been executed against production `appdb`.**
