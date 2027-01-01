-- ==============================================================================
-- NovaLeadNexa / inkCRM — Post-Rollout Branch Subdomain Support ROLLBACK
-- ==============================================================================
-- WARNING: Execute ONLY with explicit owner authorization.
-- Preserves all branches, organizations, users, and CRM records (removes only
-- the nullable branches.subdomain column and its two indexes).
-- ==============================================================================

DROP INDEX IF EXISTS idx_branches_org_subdomain;
DROP INDEX IF EXISTS uq_branches_subdomain;
ALTER TABLE branches DROP COLUMN IF EXISTS subdomain;
