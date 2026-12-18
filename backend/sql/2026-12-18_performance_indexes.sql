-- =============================================================================
-- NovaLeadNexa / inkCRM Production Performance Indexes (Zero-Data-Loss)
-- Safe for live production PostgreSQL 18 (`appdb`) — uses CONCURRENTLY so reads
-- and writes are NEVER blocked.
--
-- Usage on VPS:
--   sudo -u postgres psql -d appdb -f /home/deploy/project-zaid-fmcg/backend/sql/2026-12-18_performance_indexes.sql
--
-- Note: CREATE INDEX CONCURRENTLY cannot run inside a transaction block.
-- =============================================================================

-- 1. HierarchyService & My Campaigns composite expression indexes
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_created_by
  ON custom_records (organization_id, module_id, created_by);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_telecaller_lower
  ON custom_records (organization_id, module_id, lower(trim(data->>'telecaller')));

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_creator_lower
  ON custom_records (organization_id, module_id, lower(trim(data->>'creatorName')));

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_createdbyname_lower
  ON custom_records (organization_id, module_id, lower(trim(data->>'createdByName')));

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_dialedby_lower
  ON custom_records (organization_id, module_id, lower(trim(data->>'dialedBy')));

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_camp_alt_lower
  ON custom_records (organization_id, module_id, lower(trim(data->>'campaign_name')));

-- 2. Partial index for comma-separated multi-assigned agents (replaces 500k-row regex full scan!)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_assigned_multi
  ON custom_records (organization_id, module_id)
  WHERE position(',' in COALESCE(data->>'assignedTo', '')) > 0;

-- 3. Leads Process & Dashboard status filtering (replaces 50-branch POSIX regex full scan!)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_lower_trim_status
  ON custom_records (organization_id, module_id, lower(trim(data->>'status')));

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_lower_trim_leadstatus
  ON custom_records (organization_id, module_id, lower(trim(data->>'leadStatus')))
  WHERE (data->>'leadStatus') IS NOT NULL AND (data->>'leadStatus') <> '';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_lower_trim_pipelinestage
  ON custom_records (organization_id, module_id, lower(trim(data->>'pipelineStage')))
  WHERE (data->>'pipelineStage') IS NOT NULL AND (data->>'pipelineStage') <> '';

-- 4. Partial index for active follow-ups (Dashboard Today's & Upcoming Follow-ups)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_followup_active
  ON custom_records (organization_id, module_id, (data->>'followUpDate'))
  WHERE (data->>'followUpDate') IS NOT NULL AND (data->>'followUpDate') <> '';

-- 5. Updated timestamp & dialed/active partial index for Campaign Matrix & Daily/Monthly Reports
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_updated
  ON custom_records (organization_id, module_id, updated_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_dialed_updated
  ON custom_records (organization_id, module_id, updated_at DESC)
  WHERE ((data->>'dialedAt') IS NOT NULL AND (data->>'dialedAt') <> '')
     OR ((data->>'hotDate') IS NOT NULL AND (data->>'hotDate') <> '')
     OR ((data->>'loginDate') IS NOT NULL AND (data->>'loginDate') <> '')
     OR ((data->>'approvalDate') IS NOT NULL AND (data->>'approvalDate') <> '')
     OR ((data->>'disbursalDate') IS NOT NULL AND (data->>'disbursalDate') <> '')
     OR lower(trim(COALESCE(data->>'dialStatus', ''))) NOT IN ('', 'new', 'yet to call', 'yet to dial', 'not called', 'not dialed', 'unassigned', 'null', 'undefined')
     OR lower(trim(COALESCE(data->>'status', ''))) NOT IN ('', 'new', 'yet to call', 'yet to dial', 'not called', 'not dialed', 'unassigned', 'null', 'undefined');

-- 6. Fast numeric Lead Number max lookup for Save & Create Lead (replaces 500k-row regexp_replace MAX scan!)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_leadno_num
  ON custom_records (organization_id, module_id, ((data->>'leadNo')::bigint) DESC)
  WHERE (data->>'leadNo') ~ '^[0-9]{1,18}$';

-- 7. Refresh planner statistics so PostgreSQL immediately chooses the new indexes
ANALYZE custom_records;
