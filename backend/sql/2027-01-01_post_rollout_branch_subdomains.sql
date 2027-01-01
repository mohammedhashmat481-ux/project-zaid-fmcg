-- ==============================================================================
-- NovaLeadNexa / inkCRM — Post-Rollout Enhancement: Branch Subdomain Support
-- ==============================================================================
-- SAFETY GUARANTEES:
--   - 100% additive & idempotent (ADD COLUMN IF NOT EXISTS, CREATE INDEX IF NOT EXISTS).
--   - Zero destructive operations; preserves all existing organizations, users,
--     branches, custom_records, activities, documents, audit_logs, notifications.
--   - Does NOT create branches, assign users, or modify existing Main Admin.
--   - Execute on production ONLY under SET ROLE appuser; after explicit approval.
-- ==============================================================================

ALTER TABLE branches ADD COLUMN IF NOT EXISTS subdomain VARCHAR(63);

-- Enforce case-insensitive global uniqueness for non-empty branch subdomains
-- so every <subdomain>.novaleadnexa.in maps unambiguously to at most one branch.
CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_subdomain
  ON branches (LOWER(TRIM(subdomain)))
  WHERE subdomain IS NOT NULL AND TRIM(subdomain) <> '';

-- Organization-scoped lookup index for branch subdomain management
CREATE INDEX IF NOT EXISTS idx_branches_org_subdomain
  ON branches (organization_id, LOWER(TRIM(subdomain)))
  WHERE subdomain IS NOT NULL AND TRIM(subdomain) <> '';
