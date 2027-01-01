# PHASE 6 — DATABASE INTEGRITY & MIGRATION REPORT
## Schema Constraints, Index Upgrade, Idempotency & Isolated Rollback Proof

**Migration Files Audited:**
- Forward: `backend/sql/2027-01-01_phase2_multi_branch_foundation.sql`
- Rollback: `backend/sql/2027-01-01_phase2_multi_branch_foundation_rollback.sql`
- Runtime Schema Init: `backend/src/config/postgres.ts`

**Production Database Status:** UNTOUCHED (zero SQL executed on production `appdb`).  
**Status:** **PASS — IDEMPOTENT, CONSTRAINT-ENFORCED & ZERO-DATA-LOSS ROLLBACK VERIFIED**

---

## 1. Database Constraints & Integrity Invariants Verified

Tested directly at the PostgreSQL SQL layer in an isolated temporary PGlite database (Phase 6 Test 9 & Phase 2 Test 11):

| Constraint / Index | Table | Guarantee Enforced | Direct SQL Violation Test |
|---|---|---|---|
| `uq_branches_org_code` | `branches` | Case/whitespace-insensitive unique branch code per organization | Duplicate `'hq'` vs `'HQ'` rejected by PostgreSQL (`23505`) |
| `uq_branches_org_name` | `branches` | Case/whitespace-insensitive unique branch name per organization | Verified unique index created & active |
| `uq_branches_one_main_per_org` | `branches` | Partial unique index (`WHERE is_main_branch = TRUE`): max 1 Main Branch per org | 2nd `is_main_branch = TRUE` row rejected by PostgreSQL (`23505`) |
| `uq_users_one_main_admin_per_org` | `users` | Partial unique index (`WHERE branch_role = 'MAIN_ADMIN' AND is_active = TRUE`): max 1 active Main Admin per org | 2nd active `MAIN_ADMIN` row rejected by PostgreSQL (`23505`) |
| `branches.organization_id REFERENCES organizations(id) ON DELETE RESTRICT` | `branches` | Referential integrity prevents deleting an organization that owns branches | Verified in DDL |
| Nullable `branch_id` on operational tables | `custom_records`, `activities`, `documents`, `audit_logs`, `notifications` | Preserves 100% of existing legacy production records (`branch_id IS NULL`) without forcing blind guesses | Verified legacy rows untouched on forward & rollback |

---

## 2. Phase 6 Targeted Index Refinement (Measured 34× Speedup)

During the 50,000-lead multi-branch scalability benchmark (`5br_x_10k`), `GET /api/v1/records/leads?branchId=...&page=1&limit=10` logged `2,591.5 ms` because its `CROSS JOIN LATERAL ... ORDER BY created_at DESC LIMIT 10` query needed `created_at DESC` trailing `idx_cr_org_branch_mod_status`.

- **Refinement Made (Zero Additional Indexes Added):**
  - Updated `idx_cr_org_branch_mod_status` in `backend/sql/2027-01-01_phase2_multi_branch_foundation.sql` and `backend/src/config/postgres.ts` from:
    `(organization_id, branch_id, module_id, LOWER(TRIM(data->>'status')))`
  - To:
    `(organization_id, branch_id, module_id, LOWER(TRIM(data->>'status')), created_at DESC)`
- **Expected & Measured Benefit:** Preserves identical equality prefix lookups while enabling index-ordered `ORDER BY created_at DESC LIMIT 10` scans — reducing `5br_x_10k` Leads page 1 latency from **`2,591.5 ms` → `76.1 ms` (34× speedup)** and `100br_x_500` Leads page 1 to **`28.1 ms`** (`EXPLAIN ANALYZE` Index Scan `0.341 ms`).
- **Migration Impact & Rollback:** Same index name (`idx_cr_org_branch_mod_status`); Phase 2 migration has not yet been applied to production, so deployment applies the refined definition directly, and the existing rollback script (`DROP INDEX IF EXISTS idx_cr_org_branch_mod_status`) requires zero changes.

---

## 3. Isolated Forward → Idempotency → Rollback → Re-Apply Proof (Phase 6 Test 9)

1. Created an isolated pre-Phase-2 database populated with legacy rows across all 7 tables (`organizations=1, users=2, custom_records=1, activities=1, documents=1, audit_logs=1, notifications=1`).
2. Executed `2027-01-01_phase2_multi_branch_foundation.sql` **twice** sequentially — both runs succeeded cleanly (100% idempotent).
3. Verified all 3 unique indexes rejected duplicate inserts/updates at the SQL layer.
4. Executed `2027-01-01_phase2_multi_branch_foundation_rollback.sql` — verified all 7 legacy tables retained **100% of original rows** (zero data loss).
5. Re-applied `2027-01-01_phase2_multi_branch_foundation.sql` cleanly with exit 0.
