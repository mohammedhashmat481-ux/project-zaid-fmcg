-- ==============================================================================
-- NovaLeadNexa / inkCRM — Phase 2 Multi-Branch Foundation ROLLBACK Migration
-- ==============================================================================
-- WARNING: Execute ONLY in an isolated/approved rollback window.
-- Preserves all existing organizations, users, roles, custom_records, activities,
-- documents, audit_logs, and notifications rows (removes only Phase 2 branch metadata).
-- ==============================================================================

DROP INDEX IF EXISTS idx_notifications_org_branch_usr;
DROP INDEX IF EXISTS idx_audit_org_branch_created;
DROP INDEX IF EXISTS idx_docs_org_branch_rec;
DROP INDEX IF EXISTS idx_activities_org_branch_rec;
DROP INDEX IF EXISTS idx_cr_org_branch_mod_status;
DROP INDEX IF EXISTS idx_cr_org_branch_mod_created;
DROP INDEX IF EXISTS uq_users_one_main_admin_per_org;
DROP INDEX IF EXISTS idx_users_org_branch_role;
DROP INDEX IF EXISTS idx_users_org_branch;

ALTER TABLE notifications DROP COLUMN IF EXISTS branch_id;
ALTER TABLE audit_logs DROP COLUMN IF EXISTS branch_id;
ALTER TABLE documents DROP COLUMN IF EXISTS branch_id;
ALTER TABLE activities DROP COLUMN IF EXISTS branch_id;
ALTER TABLE custom_records DROP COLUMN IF EXISTS branch_id;

ALTER TABLE users DROP COLUMN IF EXISTS branch_role;
ALTER TABLE users DROP COLUMN IF EXISTS branch_id;

ALTER TABLE organizations DROP COLUMN IF EXISTS main_admin_user_id;
ALTER TABLE organizations DROP COLUMN IF EXISTS max_branches;

DROP INDEX IF EXISTS idx_branches_org_active;
DROP INDEX IF EXISTS uq_branches_one_main_per_org;
DROP INDEX IF EXISTS uq_branches_org_name;
DROP INDEX IF EXISTS uq_branches_org_code;
DROP TABLE IF EXISTS branches;
