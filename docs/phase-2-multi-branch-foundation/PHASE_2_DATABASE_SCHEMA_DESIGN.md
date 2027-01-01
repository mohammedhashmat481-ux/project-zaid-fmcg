# PHASE 2 — DATABASE SCHEMA DESIGN

**Forward Migration:** `backend/sql/2027-01-01_phase2_multi_branch_foundation.sql`  
**Rollback Migration:** `backend/sql/2027-01-01_phase2_multi_branch_foundation_rollback.sql`  
**Runtime Schema Sync:** `backend/src/config/postgres.ts` (`initPostgresSchema`)  
**ORM / Adapter:** Existing `PgModel.ts` + `queryPg` (PostgreSQL 15–18 & local PGlite compatible)

---

## 1. New Table: `branches`

| Column | Type | Constraints / Default | Purpose |
|---|---|---|---|
| `id` | `VARCHAR(64)` | `PRIMARY KEY` | 24-hex ID matching existing CRM ID format |
| `organization_id` | `VARCHAR(64)` | `NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT` | Tenant ownership |
| `name` | `VARCHAR(255)` | `NOT NULL` | Display name (unique per org, case-insensitive) |
| `code` | `VARCHAR(64)` | `NOT NULL` | Short branch code (unique per org, case-insensitive) |
| `is_main_branch` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Primary organization branch flag |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | Soft active/inactive lifecycle state |
| `branch_admin_id` | `VARCHAR(64)` | `NULL` | Assigned Branch Admin user ID |
| `address`, `city`, `state`, `country`, `postal_code` | `TEXT` / `VARCHAR` | `NULL` | Branch contact/location metadata |
| `phone`, `email` | `VARCHAR` | `NULL` | Branch contact details |
| `metadata` | `JSONB` | `DEFAULT '{}'::jsonb` | Extensible future settings |
| `created_by`, `updated_by` | `VARCHAR(64)` | `NULL` | Audit user references |
| `created_at`, `updated_at` | `TIMESTAMPTZ` | `DEFAULT CURRENT_TIMESTAMP` | Standard timestamps |

### Indexes & Uniqueness Guarantees on `branches`
- `uq_branches_org_code`: `UNIQUE (organization_id, LOWER(TRIM(code)))`
- `uq_branches_org_name`: `UNIQUE (organization_id, LOWER(TRIM(name)))`
- `uq_branches_one_main_per_org`: `UNIQUE (organization_id) WHERE is_main_branch = TRUE` — **database-level guarantee of at most one Main Branch per organization**.
- `idx_branches_org_active`: `(organization_id, is_active)`

---

## 2. Additive Columns on Existing Tables

### `organizations`
- `max_branches INT NOT NULL DEFAULT 10` — configurable branch cap including Main Branch.
- `main_admin_user_id VARCHAR(64)` — explicitly designated single Organization Main Admin.

### `users`
- `branch_id VARCHAR(64)` — nullable branch membership (`NULL` permitted for org-wide Main Admin or legacy users prior to explicit assignment).
- `branch_role VARCHAR(32) NOT NULL DEFAULT 'EMPLOYEE'` — explicit branch tier: `'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'EMPLOYEE'`.
- `idx_users_org_branch`: `(organization_id, branch_id)`
- `idx_users_org_branch_role`: `(organization_id, branch_role)`
- `uq_users_one_main_admin_per_org`: `UNIQUE (organization_id) WHERE branch_role = 'MAIN_ADMIN' AND is_active = TRUE` — **database-level guarantee of at most one active Main Admin per organization**.

### Branch-Owned Operational Tables (Nullable `branch_id`)
| Table | Column Added | Composite Index Added |
|---|---|---|
| `custom_records` | `branch_id VARCHAR(64)` | `idx_cr_org_branch_mod_created (organization_id, branch_id, module_id, created_at DESC)` & `idx_cr_org_branch_mod_status (organization_id, branch_id, module_id, LOWER(TRIM(data->>'status')))` |
| `activities` | `branch_id VARCHAR(64)` | `idx_activities_org_branch_rec (organization_id, branch_id, record_id, created_at DESC)` |
| `documents` | `branch_id VARCHAR(64)` | `idx_docs_org_branch_rec (organization_id, branch_id, record_id)` |
| `audit_logs` | `branch_id VARCHAR(64)` | `idx_audit_org_branch_created (organization_id, branch_id, created_at DESC)` |
| `notifications` | `branch_id VARCHAR(64)` | `idx_notifications_org_branch_usr (organization_id, branch_id, user_id, is_read)` |

---

## 3. Tables Intentionally Kept Organization-Wide (NO `branch_id`)

- `roles`, `module_definitions`, `statuses`, `workflows`, `report_definitions` — shared organization configuration so every branch runs the exact same CRM pipeline, modules, and RBAC templates.
- Master modules inside `custom_records` (`bankmasters`, `bankingpartners`, `departments`, `products`) — read/managed org-wide (`branch_id = NULL`).
