import { Pool, PoolClient } from 'pg';
import { PGlite } from '@electric-sql/pglite';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config();
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'backend/.env') });

let pool: Pool | null = null;
let pgliteInstance: PGlite | null = null;
let pgliteTxQueue: Promise<any> = Promise.resolve();

const getConfiguredDataDir = (): string => {
  const envDir = process.env.PG_DATA_DIR;
  if (envDir) {
    return path.isAbsolute(envDir) ? envDir : path.resolve(process.cwd(), envDir);
  }
  return path.resolve(__dirname, '../../../pg-data');
};

const dbDataDir = getConfiguredDataDir();

export type DbEngineType = 'postgresql' | 'pglite' | 'disconnected';

export const getDbStatus = (): { engine: DbEngineType; connected: boolean } => {
  if (pool) return { engine: 'postgresql', connected: true };
  if (pgliteInstance) return { engine: 'pglite', connected: true };
  return { engine: 'disconnected', connected: false };
};

export const getPgDriver = (): { type: 'pool' | 'pglite'; client: Pool | PGlite } => {
  if (pool) return { type: 'pool', client: pool };
  if (pgliteInstance) return { type: 'pglite', client: pgliteInstance };
  throw new Error('PostgreSQL connection has not been initialized.');
};

export interface PgExecutor {
  query: (sql: string, params?: any[]) => Promise<any>;
  exec?: (sql: string) => Promise<any>;
}

/**
 * Execute a unit of work inside an isolated database transaction with guaranteed client checkout & release.
 * In a pooled environment, this ensures all queries run strictly on the SAME client and releases the client in finally.
 */
export const withTransaction = async <T>(
  callback: (executor: PgExecutor) => Promise<T>
): Promise<T> => {
  if (pool) {
    const client: PoolClient = await pool.connect();
    try {
      await client.query('BEGIN');
      const executor: PgExecutor = {
        query: async (sql: string, params: any[] = []) => {
          const res = await client.query(sql, params);
          return res.rows;
        },
        exec: async (sql: string) => {
          return client.query(sql);
        }
      };
      const result = await callback(executor);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr: any) {
        console.error('[PostgreSQL Transaction] Rollback error:', rollbackErr.message);
      }
      throw err;
    } finally {
      client.release();
    }
  } else if (pgliteInstance) {
    const pglite = pgliteInstance;
    // Serialize concurrent transactions on single-connection PGlite so BEGIN/COMMIT never interleave
    const runSerialized = async (): Promise<T> => {
      try {
        await pglite.exec('BEGIN');
        const executor: PgExecutor = {
          query: async (sql: string, params: any[] = []) => {
            const res = await pglite.query(sql, params);
            return res.rows;
          },
          exec: async (sql: string) => {
            return pglite.exec(sql);
          }
        };
        const result = await callback(executor);
        await pglite.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          await pglite.exec('ROLLBACK');
        } catch (rollbackErr: any) {
          console.error('[PGlite Transaction] Rollback error:', rollbackErr.message);
        }
        throw err;
      }
    };
    const nextPromise = pgliteTxQueue.then(runSerialized, runSerialized);
    pgliteTxQueue = nextPromise.catch(() => undefined);
    return nextPromise;
  } else {
    throw new Error('PostgreSQL database not initialized.');
  }
};

export const queryPg = async (sql: string, params: any[] = []): Promise<any> => {
  const start = Date.now();
  let rows: any;
  if (pool) {
    const res = await pool.query(sql, params);
    rows = res.rows;
  } else if (pgliteInstance) {
    const res = await pgliteInstance.query(sql, params);
    rows = res.rows;
  } else {
    throw new Error('PostgreSQL database not initialized.');
  }

  const duration = Date.now() - start;
  if (duration > 150) {
    const preview = sql.replace(/\s+/g, ' ').slice(0, 120);
    console.warn(`[SLOW DB QUERY >150ms] ${duration}ms: ${preview}...`);
  }
  return rows;
};

export const execPg = async (sql: string): Promise<any> => {
  const start = Date.now();
  let res: any;
  if (pool) {
    res = await pool.query(sql);
  } else if (pgliteInstance) {
    res = await pgliteInstance.exec(sql);
  } else {
    throw new Error('PostgreSQL database not initialized.');
  }

  const duration = Date.now() - start;
  if (duration > 150) {
    const preview = sql.replace(/\s+/g, ' ').slice(0, 120);
    console.warn(`[SLOW DB EXEC >150ms] ${duration}ms: ${preview}...`);
  }
  return res;
};

export const connectPostgres = async (): Promise<void> => {
  const isProduction = process.env.NODE_ENV === 'production';
  const allowPgliteFallback = !isProduction && process.env.DISABLE_PGLITE_FALLBACK !== 'true';
  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;

  if (isProduction && (!dbUrl || !dbUrl.startsWith('postgres'))) {
    throw new Error(
      '[PostgreSQL FATAL] DATABASE_URL (or POSTGRES_URL) must be configured in production. Refusing to fall back to local PGlite.'
    );
  }

  if (dbUrl && dbUrl.startsWith('postgres')) {
    const poolMax = Math.max(4, Math.min(30, parseInt(process.env.PG_POOL_MAX || '15', 10) || 15));
    const statementTimeoutMs = Math.max(5000, parseInt(process.env.PG_STATEMENT_TIMEOUT_MS || '25000', 10) || 25000);
    const queryTimeoutMs = Math.max(statementTimeoutMs + 3000, parseInt(process.env.PG_QUERY_TIMEOUT_MS || '28000', 10) || 28000);
    const maxParallelWorkersPerGather = Math.max(0, parseInt(process.env.PG_MAX_PARALLEL_WORKERS_PER_GATHER ?? '0', 10));

    console.log(
      `[PostgreSQL] Connecting via Pool to DATABASE_URL (max=${poolMax}, statement_timeout=${statementTimeoutMs}ms, max_parallel_workers_per_gather=${maxParallelWorkersPerGather})...`
    );
    pool = new Pool({
      connectionString: dbUrl,
      max: poolMax,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 8000,
      statement_timeout: statementTimeoutMs,
      query_timeout: queryTimeoutMs,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000
    });

    // Critical: prevent unhandled pool 'error' events on idle clients from crashing Node.js
    pool.on('error', (err: any) => {
      console.error('[PostgreSQL Pool Error] Idle client error (handled without crash):', err?.message || err);
    });

    // Prevent individual inkcrm-backend queries from spawning parallel workers that saturate a 2-vCPU VPS
    pool.on('connect', (client: PoolClient) => {
      client
        .query(`SET max_parallel_workers_per_gather = ${maxParallelWorkersPerGather}`)
        .catch(() => {});
    });

    try {
      const client = await pool.connect();
      console.log('[PostgreSQL] Pool connected successfully to PostgreSQL server.');
      client.release();
    } catch (err: any) {
      try {
        await pool.end();
      } catch (_) {}
      pool = null;

      if (!allowPgliteFallback) {
        const reason = err?.message || 'Unknown PostgreSQL connection error';
        console.error(
          `[PostgreSQL FATAL] Failed to connect to PostgreSQL (NODE_ENV=${process.env.NODE_ENV || 'unset'}): ${reason}. Silent PGlite fallback is disabled.`
        );
        throw new Error(`PostgreSQL connection failed and PGlite fallback is disabled: ${reason}`);
      }

      console.warn('[PostgreSQL] Connection Pool error in local development, falling back to local PGlite storage engine:', err.message);
    }
  }

  if (!pool) {
    if (!allowPgliteFallback) {
      throw new Error(
        '[PostgreSQL FATAL] No PostgreSQL connection established and local PGlite fallback is disabled.'
      );
    }
    const dataDir = getConfiguredDataDir();
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const stalePid = path.join(dataDir, 'postmaster.pid');
    if (fs.existsSync(stalePid)) {
      try {
        fs.unlinkSync(stalePid);
        console.log('[PostgreSQL] Stale postmaster.pid cleaned up successfully.');
      } catch (err: any) {
        console.warn('[PostgreSQL] Could not remove postmaster.pid:', err.message);
      }
    }
    console.log(`[PostgreSQL] Initializing local PostgreSQL storage engine at: ${dataDir}`);
    pgliteInstance = new PGlite(dataDir);
    await pgliteInstance.waitReady;
    console.log('[PostgreSQL] Local PGlite engine ready.');
  }

  await initPostgresSchema();
};

export const initPostgresSchema = async (): Promise<void> => {
  console.log('[PostgreSQL] Validating & Initializing Database Schema...');

  const schemaSql = `
    CREATE TABLE IF NOT EXISTS organizations (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      subdomain VARCHAR(255) NOT NULL UNIQUE,
      logo_url TEXT,
      favicon_url TEXT,
      login_bg_url TEXT,
      theme_settings JSONB DEFAULT '{}'::jsonb,
      enabled_modules JSONB DEFAULT '[]'::jsonb,
      company_code VARCHAR(255),
      registration_id VARCHAR(255),
      start_date VARCHAR(255),
      end_date VARCHAR(255),
      company_doc_url TEXT,
      phone_number VARCHAR(255),
      mobile VARCHAR(255),
      email VARCHAR(255),
      fax VARCHAR(255),
      website VARCHAR(255),
      currency VARCHAR(32) DEFAULT 'INR',
      address TEXT,
      city VARCHAR(255),
      state VARCHAR(255),
      country VARCHAR(255),
      postal_code VARCHAR(64),
      admin_details JSONB DEFAULT '{}'::jsonb,
      subscription JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_orgs_subdomain ON organizations(subdomain);

    CREATE TABLE IF NOT EXISTS roles (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      description TEXT,
      is_system BOOLEAN DEFAULT FALSE,
      permissions JSONB DEFAULT '{}'::jsonb,
      is_active BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_roles_org ON roles(organization_id);

    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      role_id VARCHAR(64),
      first_name VARCHAR(255) NOT NULL,
      last_name VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      plain_password TEXT,
      is_verified BOOLEAN DEFAULT FALSE,
      two_factor JSONB DEFAULT '{"enabled": false}'::jsonb,
      face_recognition JSONB DEFAULT '{"enabled": false}'::jsonb,
      registered_location JSONB,
      registration_location JSONB,
      current_location JSONB,
      location_verification_skipped BOOLEAN DEFAULT FALSE,
      login_history JSONB DEFAULT '[]'::jsonb,
      location_radius NUMERIC DEFAULT 100,
      avatar_url TEXT,
      refresh_tokens JSONB DEFAULT '[]'::jsonb,
      active_devices JSONB DEFAULT '[]'::jsonb,
      failed_login_attempts INT DEFAULT 0,
      last_failed_login_at TIMESTAMPTZ,
      user_code VARCHAR(255),
      skip_face BOOLEAN DEFAULT FALSE,
      skip_location BOOLEAN DEFAULT FALSE,
      is_active BOOLEAN DEFAULT TRUE,
      is_approved BOOLEAN DEFAULT FALSE,
      approval_status VARCHAR(64) DEFAULT 'pending',
      reporting_manager VARCHAR(64),
      department VARCHAR(255),
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_users_org ON users(organization_id);
    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_users_org_active ON users(organization_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_users_org_dept ON users(organization_id, department);

    CREATE TABLE IF NOT EXISTS module_definitions (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      singular_label VARCHAR(255) NOT NULL,
      plural_label VARCHAR(255) NOT NULL,
      api_path VARCHAR(255) NOT NULL,
      icon VARCHAR(255) DEFAULT 'FileText',
      description TEXT,
      is_system BOOLEAN DEFAULT FALSE,
      fields JSONB DEFAULT '[]'::jsonb,
      relationships JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_mod_org_api ON module_definitions(organization_id, api_path);

    CREATE TABLE IF NOT EXISTS custom_records (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      module_id VARCHAR(64) NOT NULL,
      data JSONB DEFAULT '{}'::jsonb,
      created_by VARCHAR(64),
      updated_by VARCHAR(64),
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_cr_org_mod ON custom_records(organization_id, module_id);
    CREATE INDEX IF NOT EXISTS idx_cr_org_mod_created ON custom_records(organization_id, module_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cr_org_created ON custom_records(organization_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cr_created_at ON custom_records(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cr_email ON custom_records((data->>'email'));
    CREATE INDEX IF NOT EXISTS idx_cr_phone ON custom_records((data->>'phone'));
    CREATE INDEX IF NOT EXISTS idx_cr_status ON custom_records((data->>'status'));
    CREATE INDEX IF NOT EXISTS idx_cr_source ON custom_records((data->>'source'));
    CREATE INDEX IF NOT EXISTS idx_cr_assigned ON custom_records((data->>'assignedTo'));
    CREATE INDEX IF NOT EXISTS idx_cr_followup ON custom_records((data->>'followUpDate'));
    CREATE INDEX IF NOT EXISTS idx_cr_org_followup ON custom_records(organization_id, (data->>'followUpDate'));
    CREATE INDEX IF NOT EXISTS idx_cr_campaign ON custom_records((data->>'campaign'));
    CREATE INDEX IF NOT EXISTS idx_cr_campaign_name ON custom_records((data->>'campaignName'));
    CREATE INDEX IF NOT EXISTS idx_cr_lower_campaign_name ON custom_records (lower(data->>'campaignName'));
    CREATE INDEX IF NOT EXISTS idx_cr_lower_campaign ON custom_records (lower(data->>'campaign'));
    CREATE INDEX IF NOT EXISTS idx_cr_lower_source ON custom_records (lower(data->>'source'));
    CREATE INDEX IF NOT EXISTS idx_cr_lower_assigned ON custom_records (lower(data->>'assignedTo'));
    CREATE INDEX IF NOT EXISTS idx_cr_lower_dial_status ON custom_records (lower(data->>'dialStatus'));
    CREATE INDEX IF NOT EXISTS idx_cr_lower_status ON custom_records (lower(data->>'status'));
    CREATE INDEX IF NOT EXISTS idx_cr_org_mod_lower_status ON custom_records (organization_id, module_id, lower(data->>'status'));
    CREATE INDEX IF NOT EXISTS idx_cr_org_mod_leadno ON custom_records (organization_id, module_id, (data->>'leadNo'));
    CREATE INDEX IF NOT EXISTS idx_cr_org_mod_datacode ON custom_records (organization_id, module_id, lower(data->>'dataCode'));
    CREATE INDEX IF NOT EXISTS idx_cr_org_mod_leadname ON custom_records (organization_id, module_id, lower(data->>'leadName'));
    CREATE INDEX IF NOT EXISTS idx_cr_created_asc ON custom_records (created_at ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_cr_org_mod_created_asc ON custom_records (organization_id, module_id, created_at ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_cr_org_mod_assigned_lower ON custom_records (organization_id, module_id, lower(trim(data->>'assignedTo')));
    CREATE INDEX IF NOT EXISTS idx_cr_org_mod_campname_lower ON custom_records (organization_id, module_id, lower(trim(data->>'campaignName')));
    CREATE INDEX IF NOT EXISTS idx_cr_org_mod_campaign_lower ON custom_records (organization_id, module_id, lower(trim(data->>'campaign')));
    CREATE INDEX IF NOT EXISTS idx_cr_org_mod_source_lower ON custom_records (organization_id, module_id, lower(trim(data->>'source')));
    CREATE INDEX IF NOT EXISTS idx_cr_lower_campaign_name_alt ON custom_records (lower(data->>'campaign_name'));
    CREATE INDEX IF NOT EXISTS idx_cr_lower_telecaller ON custom_records (lower(data->>'telecaller'));
    CREATE INDEX IF NOT EXISTS idx_cr_data_gin ON custom_records USING gin (data);

    CREATE TABLE IF NOT EXISTS activities (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      record_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(64) NOT NULL,
      type VARCHAR(64) NOT NULL,
      details JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_activities_org_rec ON activities(organization_id, record_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activities_org_user ON activities(organization_id, user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activities_created ON activities(created_at DESC);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(64) NOT NULL,
      action VARCHAR(255) NOT NULL,
      resource VARCHAR(255) NOT NULL,
      resource_id VARCHAR(255),
      old_value JSONB,
      new_value JSONB,
      ip_address VARCHAR(255),
      user_agent TEXT,
      browser VARCHAR(255),
      device VARCHAR(255),
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_audit_org_created ON audit_logs(organization_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_org_user ON audit_logs(organization_id, user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS documents (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      file_path TEXT NOT NULL,
      mime_type VARCHAR(255) NOT NULL,
      size BIGINT NOT NULL,
      version INT DEFAULT 1,
      uploaded_by VARCHAR(64) NOT NULL,
      record_id VARCHAR(64),
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_docs_org_rec ON documents(organization_id, record_id);

    CREATE TABLE IF NOT EXISTS notifications (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(64) NOT NULL,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      type VARCHAR(64) DEFAULT 'info',
      is_read BOOLEAN DEFAULT FALSE,
      link TEXT,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_usr ON notifications(organization_id, user_id, is_read);

    CREATE TABLE IF NOT EXISTS statuses (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      color VARCHAR(64) DEFAULT '#4F46E5',
      icon VARCHAR(64) DEFAULT 'Circle',
      pipeline_position INT DEFAULT 0,
      dashboard_visibility BOOLEAN DEFAULT TRUE,
      is_final BOOLEAN DEFAULT FALSE,
      is_success BOOLEAN DEFAULT FALSE,
      order_num INT DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_statuses_org_order ON statuses(organization_id, order_num);
    CREATE INDEX IF NOT EXISTS idx_statuses_org_vis ON statuses(organization_id, dashboard_visibility, order_num);

    CREATE TABLE IF NOT EXISTS workflows (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      module_id VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      trigger JSONB NOT NULL,
      conditions JSONB DEFAULT '[]'::jsonb,
      actions JSONB DEFAULT '[]'::jsonb,
      is_enabled BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_workflows_org_mod ON workflows(organization_id, module_id, is_enabled);

    CREATE TABLE IF NOT EXISTS report_definitions (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      module_id VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      description TEXT,
      chart_type VARCHAR(64) NOT NULL,
      group_by_field VARCHAR(255),
      metric_field VARCHAR(255),
      aggregation VARCHAR(64) DEFAULT 'count',
      filters JSONB DEFAULT '[]'::jsonb,
      columns JSONB DEFAULT '[]'::jsonb,
      created_by VARCHAR(64) NOT NULL,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_reports_org_mod ON report_definitions(organization_id, module_id);

    CREATE TABLE IF NOT EXISTS dashboard_layouts (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(64),
      name VARCHAR(255) DEFAULT 'My Dashboard',
      is_default BOOLEAN DEFAULT FALSE,
      widgets JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_dash_org_user ON dashboard_layouts(organization_id, user_id);

    -- Phase 2: Multi-Branch Foundation (100% additive, idempotent, preserves existing data)
    CREATE TABLE IF NOT EXISTS branches (
      id VARCHAR(64) PRIMARY KEY,
      organization_id VARCHAR(64) NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
      name VARCHAR(255) NOT NULL,
      code VARCHAR(64) NOT NULL,
      subdomain VARCHAR(63),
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

    CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_org_code ON branches (organization_id, LOWER(TRIM(code)));
    CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_org_name ON branches (organization_id, LOWER(TRIM(name)));
    CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_one_main_per_org ON branches (organization_id) WHERE is_main_branch = TRUE;
    CREATE INDEX IF NOT EXISTS idx_branches_org_active ON branches (organization_id, is_active);
    ALTER TABLE branches ADD COLUMN IF NOT EXISTS subdomain VARCHAR(63);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_subdomain ON branches (LOWER(TRIM(subdomain))) WHERE subdomain IS NOT NULL AND TRIM(subdomain) <> '';
    CREATE INDEX IF NOT EXISTS idx_branches_org_subdomain ON branches (organization_id, LOWER(TRIM(subdomain))) WHERE subdomain IS NOT NULL AND TRIM(subdomain) <> '';

    ALTER TABLE organizations ADD COLUMN IF NOT EXISTS max_branches INT NOT NULL DEFAULT 10;
    ALTER TABLE organizations ADD COLUMN IF NOT EXISTS main_admin_user_id VARCHAR(64);

    ALTER TABLE users ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS branch_role VARCHAR(32) NOT NULL DEFAULT 'EMPLOYEE';
    CREATE INDEX IF NOT EXISTS idx_users_org_branch ON users (organization_id, branch_id);
    CREATE INDEX IF NOT EXISTS idx_users_org_branch_role ON users (organization_id, branch_role);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_users_one_main_admin_per_org ON users (organization_id) WHERE branch_role = 'MAIN_ADMIN' AND is_active = TRUE;

    ALTER TABLE custom_records ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
    ALTER TABLE activities ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
    ALTER TABLE documents ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
    ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);

    CREATE INDEX IF NOT EXISTS idx_cr_org_branch_mod_created ON custom_records (organization_id, branch_id, module_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cr_org_branch_mod_status ON custom_records (organization_id, branch_id, module_id, LOWER(TRIM(data->>'status')), created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activities_org_branch_rec ON activities (organization_id, branch_id, record_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_docs_org_branch_rec ON documents (organization_id, branch_id, record_id);
    CREATE INDEX IF NOT EXISTS idx_audit_org_branch_created ON audit_logs (organization_id, branch_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_org_branch_usr ON notifications (organization_id, branch_id, user_id, is_read);
  `;

  await execPg(schemaSql);
  await ensurePerformanceIndexes();
};

const PERFORMANCE_INDEX_SPECS: Array<{ name: string; definition: string }> = [
  {
    name: 'idx_cr_org_mod_created_by',
    definition: `ON custom_records (organization_id, module_id, created_by)`
  },
  {
    name: 'idx_cr_org_mod_telecaller_lower',
    definition: `ON custom_records (organization_id, module_id, lower(trim(data->>'telecaller')))`
  },
  {
    name: 'idx_cr_org_mod_creator_lower',
    definition: `ON custom_records (organization_id, module_id, lower(trim(data->>'creatorName')))`
  },
  {
    name: 'idx_cr_org_mod_createdbyname_lower',
    definition: `ON custom_records (organization_id, module_id, lower(trim(data->>'createdByName')))`
  },
  {
    name: 'idx_cr_org_mod_dialedby_lower',
    definition: `ON custom_records (organization_id, module_id, lower(trim(data->>'dialedBy')))`
  },
  {
    name: 'idx_cr_org_mod_camp_alt_lower',
    definition: `ON custom_records (organization_id, module_id, lower(trim(data->>'campaign_name')))`
  },
  {
    name: 'idx_cr_org_mod_lower_trim_status',
    definition: `ON custom_records (organization_id, module_id, lower(trim(data->>'status')))`
  },
  {
    name: 'idx_cr_org_mod_lower_trim_leadstatus',
    definition: `ON custom_records (organization_id, module_id, lower(trim(data->>'leadStatus'))) WHERE (data->>'leadStatus') IS NOT NULL AND (data->>'leadStatus') <> ''`
  },
  {
    name: 'idx_cr_org_mod_lower_trim_pipelinestage',
    definition: `ON custom_records (organization_id, module_id, lower(trim(data->>'pipelineStage'))) WHERE (data->>'pipelineStage') IS NOT NULL AND (data->>'pipelineStage') <> ''`
  },
  {
    name: 'idx_cr_org_mod_followup_active',
    definition: `ON custom_records (organization_id, module_id, (data->>'followUpDate')) WHERE (data->>'followUpDate') IS NOT NULL AND (data->>'followUpDate') <> ''`
  },
  {
    name: 'idx_cr_org_mod_updated',
    definition: `ON custom_records (organization_id, module_id, updated_at DESC)`
  },
  {
    name: 'idx_cr_org_mod_dialed_updated',
    definition: `ON custom_records (organization_id, module_id, updated_at DESC) WHERE ((data->>'dialedAt') IS NOT NULL AND (data->>'dialedAt') <> '') OR ((data->>'hotDate') IS NOT NULL AND (data->>'hotDate') <> '') OR ((data->>'loginDate') IS NOT NULL AND (data->>'loginDate') <> '') OR ((data->>'approvalDate') IS NOT NULL AND (data->>'approvalDate') <> '') OR ((data->>'disbursalDate') IS NOT NULL AND (data->>'disbursalDate') <> '') OR lower(trim(COALESCE(data->>'dialStatus', ''))) NOT IN ('', 'new', 'yet to call', 'yet to dial', 'not called', 'not dialed', 'unassigned', 'null', 'undefined') OR lower(trim(COALESCE(data->>'status', ''))) NOT IN ('', 'new', 'yet to call', 'yet to dial', 'not called', 'not dialed', 'unassigned', 'null', 'undefined')`
  },
  {
    name: 'idx_cr_org_mod_assigned_multi',
    definition: `ON custom_records (organization_id, module_id) WHERE position(',' in COALESCE(data->>'assignedTo', '')) > 0`
  },
  {
    name: 'idx_cr_org_mod_leadno_num',
    definition: `ON custom_records (organization_id, module_id, ((data->>'leadNo')::bigint) DESC) WHERE (data->>'leadNo') ~ '^[0-9]{1,18}$'`
  },
  {
    name: 'idx_cr_org_mod_mycamp_cover',
    definition: `ON custom_records (organization_id, module_id, lower(trim(COALESCE(NULLIF(data->>'assignedTo', ''), NULLIF(data->>'telecaller', ''), ''))), lower(trim(COALESCE(NULLIF(data->>'campaignName', ''), NULLIF(data->>'campaign', ''), NULLIF(data->>'source', ''), NULLIF(data->>'campaign_name', ''), ''))), ((LOWER(COALESCE(data->>'dialStatus', '')) NOT IN ('', 'yet to call', 'not called', 'new', 'yet to dial')) OR (LOWER(COALESCE(data->>'status', '')) NOT IN ('', 'yet to call', 'not called', 'new', 'yet to dial')) OR ((CASE WHEN (data->>'callAttempts') ~ '^[0-9]+$' THEN (data->>'callAttempts')::int ELSE 0 END) > 0) OR (data->>'dialedAt' IS NOT NULL AND data->>'dialedAt' != ''))) INCLUDE (created_at)`
  },
  {
    name: 'idx_cr_org_mod_status_created',
    definition: `ON custom_records (organization_id, module_id, lower(trim(data->>'status')), created_at DESC)`
  }
];

/**
 * Ensures high-impact composite & partial indexes exist without blocking production writes.
 * On native PostgreSQL, checks pg_indexes first and builds missing indexes with CREATE INDEX CONCURRENTLY.
 * On local PGlite, creates missing indexes synchronously.
 */
export const ensurePerformanceIndexes = async (): Promise<void> => {
  if (pool) {
    // Run missing concurrent index builds non-blocking after checking pg_indexes so boot stays instant
    try {
      const existingRows = await pool.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'custom_records'`
      );
      const existingSet = new Set<string>((existingRows.rows || []).map((r: any) => String(r.indexname)));
      const missing = PERFORMANCE_INDEX_SPECS.filter((spec) => !existingSet.has(spec.name));

      if (missing.length === 0) {
        return;
      }

      console.log(`[PostgreSQL] Scheduling ${missing.length} non-blocking CONCURRENT index build(s) in background...`);
      // Build sequentially in background on a dedicated connection with statement_timeout=0 so large tables never block boot or writes
      void (async () => {
        if (!pool) return;
        let client: PoolClient | null = null;
        try {
          client = await pool.connect();
          await client.query('SET statement_timeout = 0');
          for (const spec of missing) {
            try {
              console.log(`[PostgreSQL] Building index CONCURRENTLY: ${spec.name}...`);
              await client.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${spec.name} ${spec.definition}`);
              console.log(`[PostgreSQL] Index ready: ${spec.name}`);
            } catch (idxErr: any) {
              console.warn(`[PostgreSQL] Index build warning (${spec.name}):`, idxErr?.message || idxErr);
            }
          }
          await client.query('ANALYZE custom_records').catch(() => {});
          console.log('[PostgreSQL] Background performance index build & ANALYZE completed.');
        } catch (bgErr: any) {
          console.warn('[PostgreSQL] Background index builder skipped:', bgErr?.message || bgErr);
        } finally {
          if (client) {
            client.query('RESET statement_timeout').catch(() => {});
            client.release();
          }
        }
      })();
    } catch (err: any) {
      console.warn('[PostgreSQL] Could not inspect pg_indexes:', err?.message || err);
    }
  } else if (pgliteInstance) {
    for (const spec of PERFORMANCE_INDEX_SPECS) {
      try {
        await pgliteInstance.exec(`CREATE INDEX IF NOT EXISTS ${spec.name} ${spec.definition}`);
      } catch (idxErr: any) {
        console.warn(`[PGlite] Index warning (${spec.name}):`, idxErr?.message || idxErr);
      }
    }
  }
};

export const disconnectPostgres = async (): Promise<void> => {
  if (pool) {
    await pool.end();
    pool = null;
    console.log('[PostgreSQL] Connection Pool closed.');
  }
  if (pgliteInstance) {
    await pgliteInstance.close();
    pgliteInstance = null;
    console.log('[PostgreSQL] Local PGlite closed.');
  }
};
