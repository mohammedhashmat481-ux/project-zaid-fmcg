-- ==============================================================================
-- NovaLeadNexa / inkCRM — Phase 2 Multi-Branch Database Foundation Migration
-- ==============================================================================
-- SAFETY GUARANTEES:
--   - 100% additive & idempotent (CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS).
--   - Zero destructive operations (no DROP, no TRUNCATE, no data overwrite).
--   - Preserves all existing organizations, users, roles, leads, activities, documents.
--   - Does NOT guess Main Admin or blindly reassign existing users/records.
--   - Compatible with PostgreSQL 15–18 and local PGlite.
-- ==============================================================================

-- 1. Create branches table
CREATE TABLE IF NOT EXISTS branches (
  id VARCHAR(64) PRIMARY KEY,
  organization_id VARCHAR(64) NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name VARCHAR(255) NOT NULL,
  code VARCHAR(64) NOT NULL,
  is_main_branch BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  branch_admin_id VARCHAR(64),
  address TEXT,
  city VARCHAR(255),
  state VARCHAR(255),
  country VARCHAR(255),
  postal_code VARCHAR(64),
  phone VARCHAR(64),
  email VARCHAR(255),
  metadata JSONB DEFAULT '{}'::jsonb,
  created_by VARCHAR(64),
  updated_by VARCHAR(64),
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Uniqueness & query indexes on branches
CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_org_code
  ON branches (organization_id, LOWER(TRIM(code)));
CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_org_name
  ON branches (organization_id, LOWER(TRIM(name)));
CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_one_main_per_org
  ON branches (organization_id)
  WHERE is_main_branch = TRUE;
CREATE INDEX IF NOT EXISTS idx_branches_org_active
  ON branches (organization_id, is_active);

-- 2. Organizations: configurable branch limit (default 10, including Main Branch) & explicit Main Admin designation
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS max_branches INT NOT NULL DEFAULT 10;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS main_admin_user_id VARCHAR(64);

-- 3. Users: explicit branch membership & branch authorization tier ('MAIN_ADMIN' | 'BRANCH_ADMIN' | 'EMPLOYEE')
ALTER TABLE users ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS branch_role VARCHAR(32) NOT NULL DEFAULT 'EMPLOYEE';

CREATE INDEX IF NOT EXISTS idx_users_org_branch
  ON users (organization_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_users_org_branch_role
  ON users (organization_id, branch_role);
-- Database-level guarantee: at most ONE active MAIN_ADMIN user per organization
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_one_main_admin_per_org
  ON users (organization_id)
  WHERE branch_role = 'MAIN_ADMIN' AND is_active = TRUE;

-- 4. Branch-owned operational tables: nullable branch_id (preserves all existing records untouched)
ALTER TABLE custom_records ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
ALTER TABLE activities ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
ALTER TABLE documents ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);

-- 5. Branch-aware composite indexes (for 10 to 100+ branch scalability)
CREATE INDEX IF NOT EXISTS idx_cr_org_branch_mod_created
  ON custom_records (organization_id, branch_id, module_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cr_org_branch_mod_status
  ON custom_records (organization_id, branch_id, module_id, LOWER(TRIM(data->>'status')), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activities_org_branch_rec
  ON activities (organization_id, branch_id, record_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_docs_org_branch_rec
  ON documents (organization_id, branch_id, record_id);
CREATE INDEX IF NOT EXISTS idx_audit_org_branch_created
  ON audit_logs (organization_id, branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_org_branch_usr
  ON notifications (organization_id, branch_id, user_id, is_read);
