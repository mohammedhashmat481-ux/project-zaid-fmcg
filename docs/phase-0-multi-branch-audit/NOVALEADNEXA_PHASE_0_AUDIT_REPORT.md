# NovaLeadNexa — Phase 0 Multi-Branch Architecture Audit Report (Executive Master Report)

**Audit Date:** 2027-01-01  
**Domain:** `https://novaleadnexa.in`  
**Repository Inspected:** `d:\project zaid\inkcrm bank` (Git branch `main`, HEAD `961d3dd`, clean working tree before report generation)  
**Audit Mode:** Strictly Read-Only (zero source edits, zero schema/migration execution, zero VPS/PM2/Nginx modifications, zero Git commits)

---

## 1. Executive Summary

NovaLeadNexa (`inkCRM`) is an active production multi-tenant CRM deployed on a 2-vCPU / 8 GB RAM Ubuntu VPS behind Nginx and PM2 (`inkcrm-backend`, port `5000`), backed by PostgreSQL (`appdb`). This Phase 0 audit evaluated the full codebase, database schema, authentication/RBAC layer, calling workflow, reporting engine, scalability profile, and deployment topology to prepare a safe, zero-data-loss multi-branch extension supporting an initial configurable limit of **10 branches (including Main Branch)** and scalable to **50–100+ branches**.

### Top Verified Findings (Critical Corrections to Assumptions)

1. **No Prisma ORM Exists in the Codebase (Verified Fact):**
   - Contrary to initial assumptions, the backend does **not** use Prisma ORM (`schema.prisma` does not exist; no `@prisma/*` dependencies in `backend/package.json`).
   - Instead, the backend uses **`pg` (`^8.23.1`)** (with **`@electric-sql/pglite` (`^0.5.8`)** fallback for local/test runs), a custom Mongoose-style adapter (**`backend/src/models/PgModel.ts`**), and raw SQL DDL in **`backend/src/config/postgres.ts`** + manual SQL index scripts in `backend/sql/`.
2. **Dynamic EAV/JSONB Data Model (`custom_records`) — Zero SQL Foreign Keys (Verified Fact):**
   - All core business entities (`leads`, `campaigns`, `campaignassignments`, `deals`, `products`, `bankmasters`, `bankingpartners`, `departments`) live inside a **single `custom_records` table** with a `data JSONB` column, discriminated by `(organization_id, module_id)`.
   - Across all **13 PostgreSQL tables**, there are **zero `FOREIGN KEY` constraints**; relationships and ownership (e.g., `data->>'assignedTo'`, `data->>'source'`, `data->>'dialedBy'`) are stored largely as **free-text user names, emails, or string IDs** inside JSONB.
3. **No Dedicated Calling / Telephony Engine Exists (Verified Fact):**
   - Calls are initiated purely via client-side **`tel:<phone>` links** (`Dashboard.tsx`, `ModuleView.tsx`, `MyCampaign.tsx`).
   - There is **no VoIP/SIP/WebRTC provider** (no Twilio, Exotel, Ozonetel, Knowlarity, etc.) and **no `call_logs` table**.
   - Call history is stored inside `custom_records.data.dialHistory` (capped at the **last 30 timestamps only**, without caller ID, branch ID, disposition, or duration).
   - **Call Duration**, **true Connected vs. Missed Call separation**, and **dedicated Weekly Calls reporting** do **not** exist today and require explicit schema + UI/telephony design before claiming them in branch reports.
4. **High-Severity Pre-Existing Authorization & Security Gaps (Verified Fact):**
   - `rbacMiddleware.ts` (`checkPermission`) is **unused across all 12 route files**.
   - Critical administrative & bulk-mutation endpoints lack backend role/scope enforcement:
     - `POST /api/v1/tenants/seed-demo` is **completely unauthenticated**.
     - `POST/PUT/DELETE /api/v1/auth/roles`, `PUT /api/v1/tenants/branding`, `POST/PUT/DELETE /api/v1/modules`, `POST/PUT/DELETE /api/v1/statuses`, `POST/PUT/DELETE /api/v1/workflows`, `POST /api/v1/records/leads/bulk-import`, `POST /api/v1/records/campaigns/bulk-assign`, and `POST /api/v1/records/transfer/leads` lack strict Main Admin / role authorization.
     - `POST/PUT/DELETE /api/v1/auth/users` includes `'TELI CALLER'` and `email.includes('ink')` inside `isAdmin`, allows self-escalation via `PUT /users/:id` (`roleId`, `isActive`, `isApproved`, `skipLocation`, `skipFace`), and stores/exposes `plainPassword`.
     - `PUT/DELETE /api/v1/statuses/:id` falls back to `Status.findById(id)` without `organizationId` (cross-tenant IDOR).
     - `GET /api/v1/reports/campaign-matrix`, `/export-leads`, and `/telecaller-performance` do not enforce non-admin visibility scoping.
   - **Multi-branch isolation MUST NOT rely on frontend menu hiding (`authStore.canAccessMenu`).** These backend authorization gaps must be closed in Phase 1–2 as part of the multi-branch security foundation.
5. **Scalability Verdict (Verified Fact + Engineering Assessment):**
   - Current single-process PM2 + in-memory `MemoryCache` + single `custom_records` JSONB table (already carrying ~33 indexes) can support **10 branches** after adding a dedicated `branch_id` column and branch-leading composite indexes — **provided** report queries and caches are scoped by `branch_id`.
   - Supporting **50–100+ branches** safely without CPU saturation or RAM blowup on a 2-vCPU VPS will require: dedicated `call_logs` table, pre-aggregated daily/branch rollups (or materialized summaries), distributed/bounded cache (Redis if multi-instance PM2 is adopted), DB pool tuning, and horizontal/vertical VPS scaling beyond 2 vCPUs. **100-branch capacity is NOT currently verified by load testing.**

---

## 2. Verified Actual Technology Stack

| Layer | Assumed in Prompt | Verified Actual Implementation | Evidence |
|---|---|---|---|
| **Frontend Framework** | React + Vite | **React `18.2.0` + Vite `5.2.8` + TypeScript `5.2.2`** | `frontend/package.json` |
| **Frontend Routing / State** | React Router / State | **React Router `6.22.3`**, **Zustand `4.5.2`** (auth/theme/module/toast), **TanStack React Query `5.29.2`** (with localStorage persistence) | `frontend/package.json`, `frontend/src/store/*` |
| **UI / Charts / Export / Biometrics** | — | **TailwindCSS `3.4.3`**, **Lucide React `0.368.0`**, **Recharts `2.12.5`**, **SheetJS (`xlsx` `0.18.5`)**, **`face-api.js` `0.22.2`**, **React Hook Form `7.51.3` + Zod `3.22.4`** | `frontend/package.json` |
| **Backend Runtime / Framework** | Node.js + Express | **Node.js + Express `4.19.2` + TypeScript `5.4.5`** | `backend/package.json` |
| **Database Engine** | PostgreSQL | **PostgreSQL** (`pg` `8.23.1`; production observed earlier as **PostgreSQL 18 `appdb`**) + **`@electric-sql/pglite` `0.5.8`** local fallback | `backend/package.json`, `backend/src/config/postgres.ts` |
| **ORM / Data Layer** | Prisma ORM | **NO Prisma ORM.** Custom **`PgModel`** Mongoose-compatible query builder (`backend/src/models/PgModel.ts`) + direct parameterized SQL via `queryPg()` | `backend/src/models/PgModel.ts`, `backend/src/config/postgres.ts` |
| **Process Manager** | PM2 | **PM2** (`ecosystem.config.cjs`, process `inkcrm-backend`, `exec_mode: 'fork'`, `instances: 1`, `max_memory_restart: '1G'`, port `5000`) | `ecosystem.config.cjs` |
| **Reverse Proxy** | Nginx | **Nginx** (documented in `DEPLOYMENT.md` & `production_deployment_guide.md`; live `/etc/nginx/sites-enabled/*` on VPS is **NOT VERIFIED** from local repo) | `DEPLOYMENT.md`, `deploy.sh` |
| **Caching / Rate / Security** | — | Custom in-memory LRU TTL cache (`backend/src/utils/cache.ts`, max 2500 entries, single-flight `getOrSet`), `helmet`, `cors`, `compression`, `bcryptjs`, `jsonwebtoken`, `multer` | `backend/src/app.ts`, `backend/src/utils/cache.ts` |

---

## 3. Audit Report Index

All 7 Phase 0 audit deliverables are generated in `docs/phase-0-multi-branch-audit/`:

1. **`NOVALEADNEXA_PHASE_0_AUDIT_REPORT.md`** — Executive master summary, verified vs. assumed stack, critical gaps, and unverified production items (this document).
2. **`NOVALEADNEXA_CURRENT_ARCHITECTURE_MAP.md`** — Complete frontend + backend architecture map, all routes, components, state stores, API endpoints, and exact multi-branch integration points.
3. **`NOVALEADNEXA_DATABASE_BRANCH_IMPACT_ANALYSIS.md`** — Full audit of all 13 PostgreSQL tables, indexes, zero-FK reality, org-wide vs. branch-owned classification, `branches` & `call_logs` schema design, and zero-data-loss Main Branch backfill strategy.
4. **`NOVALEADNEXA_AUTHORIZATION_AND_SECURITY_AUDIT.md`** — Auth/JWT/GPS/Face MFA audit, RBAC vs. `HierarchyService` audit, complete inventory of IDOR / privilege escalation / frontend-only gaps, and `MAIN_ADMIN` / `BRANCH_ADMIN` / `EMPLOYEE` enforcement design.
5. **`NOVALEADNEXA_CALLING_AND_REPORTING_AUDIT.md`** — Exact calling implementation (`tel:` links + JSONB fields), gap matrix for all 9 requested reporting metrics (Daily/Weekly/Monthly/Connected/Missed/Duration/Employee/Leads/Campaigns), and branch-level calling/reporting plan.
6. **`NOVALEADNEXA_SCALABILITY_ASSESSMENT.md`** — Evidence-based scalability evaluation for 10, 50, and 100+ branches across DB indexes, JSONB volume, connection pooling, caching, background jobs, and VPS sizing.
7. **`NOVALEADNEXA_MULTI_BRANCH_IMPLEMENTATION_ROADMAP.md`** — Phase-by-phase, zero-downtime, zero-data-loss implementation plan with exact file lists, dependency graph, rollback strategy, and testing checklist.

---

## 4. Production & Deployment Environment Audit (Read-Only)

### Verified from Repository
- **Git status**: Branch `main`, HEAD `961d3dd`, clean working tree (prior to creating audit docs).
- **PM2 (`ecosystem.config.cjs`)**: Runs `backend/dist/server.js` in `fork` mode (`instances: 1`), `max_memory_restart: '1G'`, `PORT=5000`, logs in `../logs/err.log` and `../logs/out.log`.
- **Environment Variable Names (Values Redacted)**:
  - Backend (`backend/.env.example`, `backend/.env`, `backend/src/config/postgres.ts`, `backend/src/server.ts`, `backend/src/utils/cache.ts`): `PORT`, `NODE_ENV`, `ALLOWED_ORIGINS`, `DATABASE_URL`, `POSTGRES_URL`, `PG_DATA_DIR`, `PG_POOL_MAX`, `PG_STATEMENT_TIMEOUT_MS`, `PG_QUERY_TIMEOUT_MS`, `PG_MAX_PARALLEL_WORKERS_PER_GATHER`, `CACHE_MAX_ENTRIES`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ORG_NAME`, `ORG_SUBDOMAIN`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`, `ENCRYPTION_KEY`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM`, `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET_NAME`, `UPLOAD_DIR`.
  - Frontend (`frontend/.env.example`): `VITE_API_URL`, `VITE_FILE_BASE_URL`.
- **Backup Script (`backup.sh`)**: Runs `pg_dump "$DB_URL" | gzip > /var/backups/inkcrm/inkcrm_pg_backup_<ts>.sql.gz` with 14-day retention — **note**: default fallback DB URL in `backup.sh` is `inkcrm` while production VPS uses `appdb` (`DATABASE_URL` must be exported when running).
- **Deployment Script (`deploy.sh`)**: Performs `git reset --hard origin/main`, rebuilds backend & frontend, runs `predeploy.js`, runs `syncCampaignModules.js` & `approveExistingUsers.js`, restarts PM2, reloads Nginx.
- **Staging Environment**: No dedicated staging configuration exists for NovaLeadNexa (`novaleadnexa.in`) in this repository (`docker-compose.yml` is local dev/Docker only).

### Items That Could NOT Be Verified Locally (Require Read-Only VPS Inspection Before Phase 1)
1. **Live Nginx server block** (`/etc/nginx/sites-enabled/*` for `novaleadnexa.in`) — exact `proxy_read_timeout`, `client_max_body_size`, static root path, and TLS config.
2. **Live production PostgreSQL `appdb` row counts, table/index sizes, and data hygiene** — exact count of organizations, users, roles, `custom_records` per `module_id`, orphaned `created_by` values, unattributed `assignedTo` strings, and whether `pg_stat_statements` is enabled.
3. **Live production `backend/.env` variable presence** (whether `PG_POOL_MAX`, `PG_MAX_PARALLEL_WORKERS_PER_GATHER`, `DATABASE_URL` are explicitly configured on VPS).
4. **Whether `backup.sh` cron job is actively scheduled on VPS** (`crontab -l`) and whether restore testing has been performed.
5. **External telephony requirement confirmation** — whether the customer intends to integrate a real VoIP/cloud-telephony provider (e.g., Exotel/Twilio/Knowlarity) for **Call Duration** & **Missed/Connected Calls**, or prefers manual/mobile-app call logging.
