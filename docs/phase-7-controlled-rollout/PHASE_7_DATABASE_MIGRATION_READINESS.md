# PHASE 7 — DATABASE MIGRATION READINESS REPORT
## Part 3: PostgreSQL 18 Production `appdb` Compatibility, Ownership & Lock Assessment

**Target Production Database:** PostgreSQL 18.7 (`appdb` on `srv2076187`, `1966 MB`, owner `appuser`)  
**Migration File:** `backend/sql/2027-01-01_phase2_multi_branch_foundation.sql`  
**Rollback File:** `backend/sql/2027-01-01_phase2_multi_branch_foundation_rollback.sql`  
**Execution Status:** **NOT EXECUTED ON PRODUCTION** (readiness audit only; requires explicit Gate B approval)

---

## 1. Live Production `appdb` Baseline Facts (Verified in Phase 1.4 Gate 4)

| Table | Verified Row Count | Migration Operation | Lock & Safety Profile |
|---|---:|---|---|
| `branches` *(NEW)* | `0` | `CREATE TABLE IF NOT EXISTS` + 4 indexes | Instant (`<10 ms`), zero lock on existing tables |
| `organizations` | `1` | `ADD COLUMN IF NOT EXISTS max_branches INT NOT NULL DEFAULT 10`, `main_admin_user_id VARCHAR(64)` | Instant metadata-only in PG 18 (`<5 ms`), zero table rewrite |
| `users` | `25` | `ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64)`, `branch_role VARCHAR(32) NOT NULL DEFAULT 'EMPLOYEE'` + 3 indexes | Instant (`<10 ms`) |
| `documents` | `4` | `ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64)` + 1 index | Instant (`<10 ms`) |
| `notifications` | `65,873` | `ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64)` + 1 index | Metadata `ADD COLUMN` instant; index build `<1s` |
| `audit_logs` | `88,792` | `ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64)` + 1 index | Metadata `ADD COLUMN` instant; index build `~1s` |
| `custom_records` | `441,378` | `ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64)` + 2 indexes (`idx_cr_org_branch_mod_created`, `idx_cr_org_branch_mod_status`) | Metadata `ADD COLUMN` instant; index builds `~2–6s` |
| `activities` | `860,158` | `ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64)` + 1 index (`idx_activities_org_branch_rec`) | Metadata `ADD COLUMN` instant; index build `~2–5s` |

---

## 2. Critical Pre-Deployment Ownership & Lock Findings

### A. CRITICAL CATCH — Table & Index Ownership (`appuser` vs `postgres`)
- Phase 1.4 Gate 3 (`pg_restore --list`) proved that **all 10 existing production tables in `appdb` are owned by `appuser`**.
- Running the migration as OS user `postgres` without `SET ROLE appuser` would create `public.branches` owned by `postgres`, causing `inkcrm-backend` (which connects as `appuser`) to fail with `permission denied for table branches`!
- **Mandatory Production Execution Rule:** Execute the migration via `sudo -u postgres psql` with explicit **`SET ROLE appuser;`** (or verify/transfer `ALTER TABLE public.branches OWNER TO appuser; GRANT ALL ON TABLE public.branches TO appuser;`) so `branches` and every new index are owned by `appuser` with zero password exposure.

### B. Zero-Write-Blocking Strategy for Large-Table Indexes (`custom_records` 441k / `activities` 860k)
- `2027-01-01_phase2_multi_branch_foundation.sql` uses standard `CREATE INDEX IF NOT EXISTS` (to remain compatible with single-script transactional runners like PGlite), which takes a brief `SHARE` lock (`~2–6s` per index on `custom_records` and `activities`, blocking concurrent writes while reads continue).
- **Recommended Production Execution Procedure (Zero Write Downtime):**
  1. Execute the instant schema/DDL statements first (creating `branches` + adding nullable `branch_id` / `max_branches` / `main_admin_user_id` / `branch_role` columns + small-table indexes on `branches`, `users`, `documents`).
  2. Build the 5 large-table indexes on `custom_records`, `activities`, `audit_logs`, and `notifications` using **`CREATE INDEX CONCURRENTLY IF NOT EXISTS`** (zero write blocking on live `appdb`).
  3. Run `2027-01-01_phase2_multi_branch_foundation.sql` end-to-end as a final idempotency pass (all `IF NOT EXISTS` checks become `<5ms` no-ops) and verify `0` invalid indexes (`NOT indisvalid OR NOT indisready`).
  4. Because all tables/columns/indexes already exist before `pm2 restart inkcrm-backend`, `initPostgresSchema()` on backend startup also becomes an instant no-op.

---

## 3. Non-Destructive & Legacy Data Preservation Guarantees

Verified in isolated local tests (`phase2MultiBranch.test.js` Test 11 & `phase6SecurityGovernanceConcurrency.test.js` Test 9):
- **Zero deletes, drops, truncates, or data overwrites.**
- **Existing Users & Passwords:** 100% untouched; existing users default to `branch_role = 'EMPLOYEE'` and `branch_id = NULL`.
- **Backward Compatibility Before Main Branch Setup:** Until the owner explicitly designates the single Main Admin and creates the Main Branch via `/branches`, `organizations.main_admin_user_id` stays `NULL` and `branches` has `0` rows — so `getBranchContext()` and `requireAdmin` automatically preserve **100% legacy single-branch behavior** immediately after deployment! Existing admins, Team Leads, and telecallers experience **zero disruption** on cutover.
- **Explicit Post-Rollout Activation (Controlled by Owner in Browser UAT):**
  1. Existing organization admin opens **Branch Management** (`/branches`) and explicitly designates the single **Main Admin**.
  2. Main Admin creates the **Main Branch** (`isMainBranch: true`) and optionally additional branches (default cap `10`, configurable).
  3. Main Admin assigns existing users to the **Main Branch** (or new branches) and explicitly assigns existing legacy records (`branch_id IS NULL`) to the **Main Branch** via `POST /api/v1/branches/assign-existing-records`.

---

## 4. Rollback Feasibility Assessment

- **Code-Only Rollback (Fastest, Zero Schema Change Required):** Because all Phase 2 schema additions are 100% additive nullable columns and a separate `branches` table, rolling back `inkcrm-backend` and `frontend` to commit `adcd67754c543a6e9cb0134f5cda786797b5575b` works **immediately** without dropping any column or restoring the database!
- **Schema Rollback (`2027-01-01_phase2_multi_branch_foundation_rollback.sql`):** Tested in isolation (`phase6SecurityGovernanceConcurrency.test.js` Test 9) with `0` legacy rows lost; only execute if explicitly authorized after code rollback and never automatically.
