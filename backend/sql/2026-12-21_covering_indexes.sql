-- =============================================================================
-- NovaLeadNexa / inkCRM Round 2/3 Performance Indexes (Zero-Data-Loss)
-- Safe for live production PostgreSQL 18 (`appdb`) — uses CONCURRENTLY so reads
-- and writes are NEVER blocked.
--
-- Usage on VPS:
--   sudo -u postgres psql -v ON_ERROR_STOP=1 -d appdb -f /home/deploy/project-zaid-fmcg/backend/sql/2026-12-21_covering_indexes.sql
--
-- Note: CREATE INDEX CONCURRENTLY and VACUUM cannot run inside a transaction block.
-- =============================================================================

-- 1. Composite campaign/assignee expression index for /api/v1/records/campaigns/my-campaigns
--    Supports fast Bitmap Index Scan lookup on normalized assignee/telecaller tokens
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_mycamp_cover
  ON custom_records (
    organization_id,
    module_id,
    lower(trim(COALESCE(NULLIF(data->>'assignedTo', ''), NULLIF(data->>'telecaller', ''), ''))),
    lower(trim(COALESCE(NULLIF(data->>'campaignName', ''), NULLIF(data->>'campaign', ''), NULLIF(data->>'source', ''), NULLIF(data->>'campaign_name', ''), ''))),
    (
      (LOWER(COALESCE(data->>'dialStatus', '')) NOT IN ('', 'yet to call', 'not called', 'new', 'yet to dial')) OR
      (LOWER(COALESCE(data->>'status', '')) NOT IN ('', 'yet to call', 'not called', 'new', 'yet to dial')) OR
      ((CASE WHEN (data->>'callAttempts') ~ '^[0-9]+$' THEN (data->>'callAttempts')::int ELSE 0 END) > 0) OR
      (data->>'dialedAt' IS NOT NULL AND data->>'dialedAt' != '')
    )
  )
  INCLUDE (created_at);

-- 2. Sorted status index for /api/v1/records/leads status queries ordered by created_at DESC
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cr_org_mod_status_created
  ON custom_records (organization_id, module_id, lower(trim(data->>'status')), created_at DESC);

-- 3. Update visibility map + planner stats (non-blocking)
VACUUM (ANALYZE) custom_records;
