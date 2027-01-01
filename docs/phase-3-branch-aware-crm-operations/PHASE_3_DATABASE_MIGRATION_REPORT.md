# PHASE 3 — DATABASE & MIGRATION SAFETY REPORT

**Production Database Status:** **UNTOUCHED** (zero migrations executed against live `appdb`).

---

## 1. Schema Assessment for Phase 3

Phase 3 was audited against the Phase 2 schema foundation (`backend/sql/2027-01-01_phase2_multi_branch_foundation.sql` and `backend/src/config/postgres.ts`):

- **Additional Schema Migrations Needed in Phase 3:** **NONE (0 new DDL changes required).**
- The Phase 2 schema foundation already provides every required table, column, and composite index for all Phase 3 branch-aware operations:
  - `branches` (`uq_branches_org_code`, `uq_branches_org_name`, `uq_branches_one_main_per_org`, `idx_branches_org_active`)
  - `organizations.{max_branches, main_admin_user_id}`
  - `users.{branch_id, branch_role}` (`idx_users_org_branch`, `idx_users_org_branch_role`, `uq_users_one_main_admin_per_org`)
  - `custom_records.branch_id` (`idx_cr_org_branch_mod_created`, `idx_cr_org_branch_mod_status`)
  - `activities.branch_id` (`idx_activities_org_branch_rec`)
  - `documents.branch_id` (`idx_docs_org_branch_rec`)
  - `audit_logs.branch_id` (`idx_audit_org_branch_created`)
  - `notifications.branch_id` (`idx_notifications_org_branch_usr`)

---

## 2. Organization-Wide vs Branch-Owned Data Classification

| Table / Module | Ownership Scope | Rationale |
|---|---|---|
| `organizations`, `roles`, `module_definitions`, `statuses`, `workflows`, `report_definitions` | **Organization-Wide** (`no branch_id`) | Shared CRM configuration so every branch runs the exact same modules, pipeline stages, RBAC templates, and report definitions |
| Master Modules (`bankmasters`, `bankingpartners`, `departments`, `products`) inside `custom_records` | **Organization-Wide** (`branch_id = NULL`) | Shared reference masters readable across all branches |
| Operational Modules (`leads`, `campaigns`, `campaignassignments`, `deals`, `tasks`, custom operational modules) inside `custom_records` | **Branch-Owned** (`branch_id = <branch>`) | Strictly isolated per branch (except Main Admin org-wide shared campaigns with `branch_id = NULL`) |
| `activities`, `documents`, `audit_logs`, `notifications` | **Branch-Owned** (`branch_id = <branch>`) | Strictly isolated per branch; preserves full org-wide visibility for designated Main Admin |

---

## 3. Query Plan & Migration Reversibility Evidence

- **Forward + Rollback + Re-Apply Verification:** Re-verified via Phase 2 Test 11 (`PASS` — idempotent forward execution, zero-data-loss rollback, clean re-apply on isolated PGlite).
- **Index Verification Across Multi-Branch Dataset:** Verified in Phase 3 Test 9 (`PASS` — 1,000 synthetic leads across 5 branches; `EXPLAIN` confirmed indexed scan via Phase 2 composite branch indexes in `26ms`).
- **Existing Adapter Preserved:** Zero Prisma dependencies introduced; `PgModel.ts` + `queryPg` preserved intact.
