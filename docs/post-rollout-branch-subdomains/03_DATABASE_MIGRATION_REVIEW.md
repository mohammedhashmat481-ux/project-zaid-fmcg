# 03 — DATABASE MIGRATION REVIEW
## Additive Branch Subdomain Migration (`2027-01-01_post_rollout_branch_subdomains.sql`)

**Migration File:** `backend/sql/2027-01-01_post_rollout_branch_subdomains.sql`  
**Rollback File:** `backend/sql/2027-01-01_post_rollout_branch_subdomains_rollback.sql`  
**Production Status:** **NOT EXECUTED** (tested strictly in isolated local PGlite database)

---

## 1. Exact SQL Statements

### Forward Migration
```sql
ALTER TABLE branches ADD COLUMN IF NOT EXISTS subdomain VARCHAR(63);

CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_subdomain
  ON branches (LOWER(TRIM(subdomain)))
  WHERE subdomain IS NOT NULL AND TRIM(subdomain) <> '';

CREATE INDEX IF NOT EXISTS idx_branches_org_subdomain
  ON branches (organization_id, LOWER(TRIM(subdomain)))
  WHERE subdomain IS NOT NULL AND TRIM(subdomain) <> '';
```

### Rollback Script
```sql
DROP INDEX IF EXISTS idx_branches_org_subdomain;
DROP INDEX IF EXISTS uq_branches_subdomain;
ALTER TABLE branches DROP COLUMN IF EXISTS subdomain;
```

---

## 2. Production Compatibility & Safety Assessment (PostgreSQL 18.7 `appdb`)

- **Table Size & Lock Impact:** `branches` currently has `0–10` rows (metadata-only `ADD COLUMN` + instant `<5 ms` index creation). Zero lock impact on `custom_records` (`441k`), `activities` (`860k`), `users`, or any other table.
- **Ownership Requirement:** Must run under **`SET ROLE appuser;`** so both new indexes on `public.branches` match `appuser` ownership.
- **Nullability & Legacy Safety:** `subdomain` is nullable; existing branches without a subdomain continue operating smoothly with zero disruption. Multiple branches with `subdomain IS NULL` are permitted because the unique index is partial (`WHERE subdomain IS NOT NULL AND TRIM(subdomain) <> ''`).
- **Global Subdomain Uniqueness + Org Scope:** Because all subdomains share `*.novaleadnexa.in`, `uq_branches_subdomain` prevents two branches (even across separate organizations) from claiming the same hostname, while `idx_branches_org_subdomain` accelerates org-scoped lookups.
- **Isolated Verification Proof (`postRolloutBranchSubdomains.test.ts` Test 8):**
  - Applied forward migration twice sequentially (idempotent: **PASS**).
  - Verified `uq_branches_subdomain` rejected `'BELLARY'` when `'bellary'` existed (**PASS**).
  - Applied rollback script and confirmed `0` branch rows lost (**PASS**).
  - Re-applied forward migration cleanly (**PASS**).
