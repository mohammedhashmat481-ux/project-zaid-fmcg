# NovaLeadNexa — Pre-Phase 1 Production Readiness & Data Verification Report

**Report Date:** 2027-01-01  
**Target Production System:** `https://novaleadnexa.in` (`inkcrm-backend`, PM2 port `5000`, PostgreSQL 18 `appdb`, 2-vCPU / 8 GB RAM Ubuntu VPS)  
**Repository Baseline:** `d:\project zaid\inkcrm bank` (`main` @ `961d3dd`)  
**Audit Mode:** Strictly Read-Only (zero source edits, zero SQL execution on production, zero VPS/PM2/Nginx changes, zero Git commits)

> **Access Boundary & Evidence Transparency:**  
> This audit was executed from the local development workspace (`d:\project zaid\inkcrm bank`), which has **no direct SSH or PostgreSQL network connection to the live production VPS (`appdb`)**. In strict accordance with Section 8 (*"If production access is unavailable, clearly report what could not be verified rather than guessing"*), every item requiring live `appdb` or VPS filesystem access is explicitly marked **`NOT VERIFIED — REQUIRES LIVE VPS READ-ONLY CHECK`**, and exact zero-PII, read-only VPS verification commands are provided in **Appendix A** so the operator can capture live numbers in seconds before approving Phase 1.

---

## 1. Production Database Summary

### 1.1 Verified Facts (Codebase Schema & Previously Shared VPS Console Evidence)
- **Database Engine:** PostgreSQL 18 (`appdb`, user `appuser`) on host VPS (observed in user-provided VPS console screenshots from 2026-12-18 / 2026-12-30).
- **Schema Architecture (Verified in `backend/src/config/postgres.ts`):** 13 relational tables (`organizations`, `roles`, `users`, `module_definitions`, `custom_records`, `activities`, `audit_logs`, `documents`, `notifications`, `statuses`, `workflows`, `report_definitions`, `dashboard_layouts`). No Prisma ORM exists; no SQL `FOREIGN KEY` constraints exist.
- **Indexes on `custom_records`:** ~33 indexes present with 0 invalid/not-ready indexes (observed in user-provided VPS snapshot on 2026-12-18; two additional Round 3 covering/sorted indexes from `backend/sql/2026-12-21_covering_indexes.sql` were later deployed).

### 1.2 Live `appdb` Counts — **NOT VERIFIED (No Live Production DB Access from Local Workspace)**
The following live production metrics **could not be queried directly** and must be verified on the VPS via Appendix A Command 1 before Phase 1 DDL/backfill:

| Metric | Status | Required Pre-Phase-1 Verification |
|---|---|---|
| Total `organizations` | **NOT VERIFIED** | Confirm exact count (expected 1 active customer org, or more) |
| Total `users` (total / active / inactive) | **NOT VERIFIED** | Confirm active vs. inactive / pending / rejected users |
| Existing `roles` (names, `is_system`, counts) | **NOT VERIFIED** | Verify exact role names to map cleanly to `role_tier` (`MAIN_ADMIN` / `BRANCH_ADMIN` / `EMPLOYEE`) |
| Users with Main Admin / Super Admin / Admin roles | **NOT VERIFIED** | **Critical gate** for enforcing 1 active `MAIN_ADMIN` per org |
| Total `custom_records` & breakdown by `module_id` (`api_path`) | **NOT VERIFIED** | Needed to size batched Main Branch backfill (`leads`, `campaigns`, `campaignassignments`, `deals` vs. org-wide masters) |
| Existing `activities`, `audit_logs`, `documents`, `notifications` counts | **NOT VERIFIED** | Needed to estimate backfill runtime and disk/WAL impact |
| Records with missing/ambiguous ownership (`created_by IS NULL`, `created_by` not in `users`, `data->>'assignedTo'` unmatched or comma-separated) | **NOT VERIFIED** | Quantify ambiguous user ownership before backfill |

### 1.3 Main Branch Ownership Mapping Assessment (Code-Verified Logic)
- **Deterministic Org-to-Main-Branch Assignment:** Because NovaLeadNexa currently operates as a single-branch deployment per organization, **100% of existing branch-owned records in an organization belong to that organization's new `Main Branch`**, even when individual user ownership (`created_by` or `data->>'assignedTo'`) is missing, free-text, or points to a deleted user.
- **Branch-Owned vs. Org-Wide Record Split:**
  - **Assign `branch_id = <main_branch_id>`:** All `users`, all `custom_records` belonging to operational modules (`leads`, `campaigns`, `campaignassignments`, `deals`, `contacts`, plus any custom non-settings modules), all `activities`, all `documents`, and all `audit_logs`.
  - **Keep `branch_id IS NULL` (Org-Wide Shared):** `module_definitions`, `statuses`, `roles`, and `custom_records` belonging to settings/master modules (`bankmasters`, `bankingpartners`, `products`, `departments`).

---

## 2. Existing Admin Account Summary

### 2.1 Verified Codebase Behavior
- **Multiple Admin Roles Currently Recognized as Org-Wide Super Users:**
  - `HierarchyService.isSuperAdmin()` (`backend/src/utils/hierarchy.ts:25-32`) grants org-wide unrestricted access to **six** role name strings: `'main admin'`, `'super admin'`, `'admin'`, `'administrator'`, `'org admin'`, `'organization admin'`.
  - `authRoutes.ts:1226,1308,1444` (`POST/PUT/DELETE /users`) additionally treats `'Sales Admin'`, `'SALES MANAGER'`, **`'TELI CALLER'`**, and **any email containing `'ink'`** as user-management admins — a confirmed privilege-escalation defect.
- **No Uniqueness Enforcement Today:** PostgreSQL currently allows **unlimited** active `Main Admin` / `Super Admin` users per organization.

### 2.2 Live Production Admin Accounts — **NOT VERIFIED**
- **Cannot determine from local repo** how many active production users currently hold `Main Admin`, `Super Admin`, `Admin`, or `Sales Admin` roles in `appdb`.
- **Mandatory Human Decision (Never Auto-Selected):**
  - After running Appendix A Command 2 (which lists only non-PII `user_id`, `user_code`, `role_name`, `is_active`, `is_approved`, `created_at` — no emails/passwords/names printed if desired, or masked), the customer must **explicitly designate the single active `MAIN_ADMIN` account**.
  - Any secondary existing admin accounts must be explicitly mapped by the customer to either:
    - **`BRANCH_ADMIN`** (assigned to Main Branch, preserving all existing lead/campaign/report/employee permissions inside Main Branch while removing org-wide branch/role/branding control), **or**
    - **Deactivated**, before applying the partial unique DB index `UNIQUE (organization_id) WHERE role_tier = 'MAIN_ADMIN' AND is_active = TRUE`.
  - **Permission Preservation:** Existing `roles.permissions` JSON (`modules`, `menus`, `fields`) can be preserved 100% untouched during role conversion by adding an orthogonal `roles.role_tier` column (`MAIN_ADMIN` | `BRANCH_ADMIN` | `EMPLOYEE`) rather than deleting or overwriting existing role definitions.
  - **Main Branch Assignment:** All existing users (including `MAIN_ADMIN` as home branch and all existing `EMPLOYEE` / converted `BRANCH_ADMIN` users) will be assigned `users.branch_id = main_branch.id`.

---

## 3. Database Performance Findings

### 3.1 Verified from Codebase (`backend/src/config/postgres.ts` & `backend/sql/*.sql`)
- **Connection Pool Configuration (`postgres.ts:138-174`):**
  - `max`: `PG_POOL_MAX` default **`15`** (clamped 4–30).
  - `idleTimeoutMillis`: `30000`, `connectionTimeoutMillis`: `8000`.
  - `statement_timeout`: `PG_STATEMENT_TIMEOUT_MS` default **`25000ms`**.
  - `query_timeout`: default **`28000ms`**.
  - `max_parallel_workers_per_gather`: default **`0`** (prevents 2-vCPU saturation from parallel scans).
  - **Confirmed Production Safeguard Gap (`postgres.ts:169-196`):** Despite `performanceAndSafety.test.ts` testing a simulated throw, `connectPostgres()` actually catches pool connection failure and **silently falls back to embedded PGlite** (`if (!pool)`). In `NODE_ENV=production`, a failed PostgreSQL connection should fail fast instead of silently booting on local PGlite!
- **Existing Indexes (Verified in Code):**
  - `custom_records` has **17 base indexes** in `initPostgresSchema` + **16 performance/covering indexes** in `PERFORMANCE_INDEX_SPECS` / `backend/sql/*.sql` = **33 indexes total**.
  - **Redundant Index Candidates (Code-Verified Overlap; Usage Must Be Verified via `pg_stat_user_indexes` on VPS before ANY drop):**
    - Single-column legacy indexes `idx_cr_status`, `idx_cr_lower_status`, `idx_cr_assigned`, `idx_cr_lower_assigned`, `idx_cr_source`, `idx_cr_lower_source`, `idx_cr_campaign`, `idx_cr_campaign_name`, `idx_cr_lower_campaign`, `idx_cr_lower_campaign_name`, `idx_cr_lower_campaign_name_alt`, `idx_cr_lower_telecaller`, `idx_cr_followup`, `idx_cr_created_at`, `idx_cr_created_asc` are largely superseded by composite `(organization_id, module_id, ...)` indexes.
    - **Do NOT drop any index without checking `pg_stat_user_indexes.idx_scan` on live `appdb`.**
- **Existing Database Constraints:**
  - `PRIMARY KEY (id)` on all 13 tables.
  - `UNIQUE (subdomain)` on `organizations`, `UNIQUE (email)` on `users`.
  - **ZERO `FOREIGN KEY` constraints** and **ZERO `CHECK` constraints**.
- **Existing JSONB Query Patterns:**
  - Heavy use of `LOWER(TRIM(data->>'status'))`, `LOWER(TRIM(data->>'assignedTo'))`, `COALESCE(NULLIF(data->>'campaignName',''), ...)`, `data->>'followUpDate'`, and `data->'dialHistory'` array parsing in Node.js (`reportRoutes.ts`).

### 3.2 Live Table Sizes, Index Sizes & Slow-Query Stats — **NOT VERIFIED**
- Live `pg_total_relation_size`, per-index size, `pg_stat_user_indexes` (`idx_scan`), `pg_stat_statements` availability, and `SHOW max_connections` / `shared_buffers` / `work_mem` on `appdb` **could not be queried locally** (capture via Appendix A Command 3).

### 3.3 Evaluation: Are Branch-Leading Composite Indexes Necessary?
- **Recommendation: YES — Strongly Necessary.**
- **Reasoning:** Once an organization has 10–100 branches, Branch Admins and Employees only query `WHERE organization_id = $1 AND branch_id = $2 AND module_id = $3 ...`.
  - Without `branch_id` in the index prefix, PostgreSQL must scan **all branches'** index entries for `(organization_id, module_id, status/created_at)` and heap-filter `branch_id`, wasting ~90% of I/O at 10 branches and ~99% at 100 branches!
  - **Recommended Branch-Leading Composite Indexes (`CREATE INDEX CONCURRENTLY` in Phase 1):**
    1. `idx_cr_org_branch_mod_created ON custom_records (organization_id, branch_id, module_id, created_at DESC, id DESC)`
    2. `idx_cr_org_branch_mod_status_created ON custom_records (organization_id, branch_id, module_id, lower(trim(data->>'status')), created_at DESC)`
    3. `idx_cr_org_branch_mod_followup_active ON custom_records (organization_id, branch_id, module_id, (data->>'followUpDate')) WHERE (data->>'followUpDate') IS NOT NULL AND (data->>'followUpDate') <> ''`
    4. `idx_cr_org_branch_mod_dialed_updated ON custom_records (organization_id, branch_id, module_id, updated_at DESC) WHERE <existing dialed partial predicate>`
    5. `idx_cr_org_branch_mod_assigned_lower ON custom_records (organization_id, branch_id, module_id, lower(trim(data->>'assignedTo')))`
    6. `idx_users_org_branch_active ON users (organization_id, branch_id, is_active)`
  - **Write-Amplification Guard:** Audit `pg_stat_user_indexes` first so adding 5 branch indexes does not leave 15+ unused legacy single-column indexes slowing down bulk imports.

---

## 4. Backup & Restore Readiness

### 4.1 Verified from Repository
- **Backup Script Present (`backup.sh`):** Executes `pg_dump "$DB_URL" | gzip > /var/backups/inkcrm/inkcrm_pg_backup_<timestamp>.sql.gz` with 14-day retention (`find ... -mtime +14 -delete`).
- **CRITICAL DEFECT IN `backup.sh` (Line 5):**
  - Default fallback is `DB_URL=${DATABASE_URL:-"postgresql://postgres:postgres@127.0.0.1:5432/inkcrm"}` — whereas production VPS runs database **`appdb`** as user **`appuser`** (or `sudo -u postgres pg_dump appdb`). If `backup.sh` is run by cron without sourcing `backend/.env`, it will fail or dump the wrong database!
- **Documented Restore Procedure:** Only an outdated MongoDB `mongorestore` guide exists in `production_deployment_guide.md`; **no verified PostgreSQL restore runbook exists** in the repo.
- **Isolated Staging / Restore Test Environment:** **None verified for NovaLeadNexa on VPS** (local `docker-compose.yml` exists for local dev only; VPS disk currently has ~76 GB free out of 96 GB per 2026-12-30 console screenshot, which is ample space to create a temporary scratch PostgreSQL DB `appdb_restore_test` for non-destructive restore verification if desired).

### 4.2 Live Backup Status — **NOT VERIFIED**
- Whether `/var/backups/inkcrm/` exists, whether a cron job (`crontab -l`) is active, latest backup file timestamp/size, and `gzip -t` integrity **could not be verified locally** (capture via Appendix A Command 4).

---

## 5. Main Branch Migration Readiness

| Readiness Dimension | Status | Notes |
|---|---|---|
| Additive schema compatibility (`branches`, `call_logs`, nullable `branch_id`) | **READY (Design Verified)** | Zero breaking changes to existing queries during Phase 1 rollout. |
| Batched zero-lock backfill strategy (10,000-row chunks) | **READY (Design Verified)** | Avoids full-table lock and WAL burst on `custom_records`. |
| Org-wide vs. Branch-owned module separation | **READY (Code Verified)** | Operational modules (`leads`, `campaigns`, `campaignassignments`, `deals`, `contacts`) get `Main Branch`; shared masters (`bankmasters`, `bankingpartners`, `products`, `departments`) keep `branch_id IS NULL`. |
| Single `MAIN_ADMIN` designation | **BLOCKED — PENDING VPS CHECK & CUSTOMER DECISION** | Must inspect existing admin accounts on `appdb` first. |
| Verified pre-migration backup & tested restore | **BLOCKED — PENDING VPS CHECK** | Must verify a fresh `pg_dump` of `appdb` and test integrity before Phase 1 DDL. |
| Silent PGlite fallback in production (`postgres.ts`) | **RISK IDENTIFIED** | Must disable PGlite fallback when `NODE_ENV === 'production'` in Phase 1/2. |

---

## 6. Calling Architecture Decision Analysis (Options A vs. B vs. C)

Phase 0 confirmed that existing calling uses client-side **`tel:<phone>` links** with **zero external telephony provider**, **no `call_logs` table**, **no call duration**, and **no accurate Connected vs. Missed Call split**.

### Technical Comparison Matrix

| Evaluation Criteria | Option A: Manual Outcome Logging After `tel:` Dialer | Option B: CRM-Managed Call Timer + Manual Outcome Recording | Option C: Cloud Telephony Integration (Exotel / Twilio / Knowlarity / Ozonetel Webhooks) |
|---|---|---|---|
| **How It Works** | Agent clicks `tel:` Call button → completes call on phone → selects disposition (`Connected` / `Not Picking` / `Switched Off` / `Hot Lead` etc.) → backend writes immutable `call_logs` row. | Agent clicks Call → CRM starts an on-screen call timer modal (`Start` → `End Call` + outcome dropdown + notes) → backend writes `call_logs` with `duration_seconds` = elapsed timer. | Agent clicks Call → CRM calls provider API (Click-to-Call / WebRTC) → provider bridges agent & customer → provider posts real-time CDR webhook (`status`, `duration`, `recording_url`, `direction`) to `/api/v1/calls/webhook`. |
| **Connected Call Accuracy** | **Medium (Self-Reported)** — accurate if agents log honestly; mapped strictly from standardized dispositions (fixing current bug where `Not Picking` counts as connected). | **Medium (Self-Reported)** — same disposition accuracy as Option A, plus presence of non-zero timer reduces accidental logs. | **Very High (Carrier-Verified)** — telecom leg `answered` / `completed` status from PSTN/SIP carrier. |
| **Missed Call Accuracy** | **Outbound Unanswered Only (Self-Reported)** — tracks `Not Picking`, `Busy`, `Switched Off`, `No Answer`; **cannot track inbound missed calls**. | **Outbound Unanswered Only (Self-Reported)** — same as Option A; **cannot track inbound missed calls**. | **Very High (Outbound + Inbound)** — accurately records carrier `no-answer`/`busy`/`failed` outbound calls **and** missed inbound customer callbacks. |
| **Call Duration Accuracy** | **None (`NULL`)** unless manually typed (unreliable). **Cannot claim automatic duration.** | **Approximate (Estimated)** — measures time between click and pressing "End Call" (includes ringing time + human delay forgetting to stop timer; must be labeled *"Logged Duration"*). | **Exact (Second-Level Carrier CDR)** — exact talk time vs. ring time from telecom provider. |
| **Implementation Complexity** | **Low** (1–2 days): `call_logs` table + write on status save + disposition classifier. | **Low–Medium** (3–4 days): Option A + non-blocking call timer modal/bar in `MyCampaign` / `ModuleView` / `Dashboard` + auto-cap/idle guard. | **High** (2–4 weeks + ongoing vendor cost): provider account/KYC/DLT/TRAI compliance (India), webhook signature verification, retry/idempotency queue, agent phone mapping, per-minute telecom billing. |
| **Database Requirements** | `call_logs` table (`duration_seconds` nullable, `provider = 'manual_tel'`). | **Identical `call_logs` table** (`duration_seconds` populated from timer, `provider = 'crm_timer'`). | **Identical `call_logs` table** (`provider = 'exotel'\|'twilio'\|...`, `provider_call_id` unique index for webhook idempotency, optional `recording_url`). |
| **Future Scalability** | Scales cleanly to 100+ branches with indexed/partitioned `call_logs`. | Scales cleanly to 100+ branches; zero third-party rate limits. | Scales to 100+ branches, but requires async webhook queue (Redis/BullMQ) + per-branch caller IDs/DID numbers + telecom concurrency limits. |
| **Integration Risks** | Agents may forget to log unanswered dials (undercounting missed calls); cannot verify duration. | Agents may leave timer running (inflated duration — mitigate with soft cap/confirmation prompt); still no carrier proof. | Vendor downtime, webhook delivery retries/out-of-order events, Indian telecom DLT/caller-ID compliance delays, recurring per-branch telecom cost. |

### Recommended Phased Calling Strategy (Zero Throwaway Work)
- **Design the `call_logs` schema once for Option C from Day 1** (including `provider`, `provider_call_id`, `direction`, `call_status`, `disposition`, `duration_seconds`, `started_at`, `ended_at`).
- **Immediate Go-Live (Phase 3): Implement Option B (CRM-Managed Call Timer + Standardized Connected/Missed Disposition Modal)** with an optional quick-log fallback (Option A), clearly labeling duration as *"Logged Call Duration"* until a telephony provider is connected.
- **Future Upgrade (Phase 7 / Optional):** Plug in an Indian cloud telephony provider (Exotel / Knowlarity / Ozonetel / Twilio) via `/api/v1/calls/webhook` writing into the **exact same `call_logs` table** with zero report or schema rewrites!

---

## 7. Scalability Assessment (10 vs. 50 vs. 100 Branches)

> **Verification Disclaimer:** No multi-branch load test has been executed. Local tests only verified 1,500–100,000 synthetic single-branch records (`performanceAndSafety.test.ts` + Phase 0/Round 3 tests). **50-branch and 100-branch capacity are NOT verified without dedicated load testing.**

| Dimension | 10 Branches (Initial Target) | 50 Branches (Mid-Scale) | 100+ Branches (Enterprise Scale) |
|---|---|---|---|
| **Est. Employees / Concurrent Users** | 50–150 users / 25–60 concurrent | 250–750 users / 120–300 concurrent | 500–2,000+ users / 250–800 concurrent |
| **Est. Concurrent API Requests** | 10–30 req/s | 50–150 req/s | 120–400+ req/s |
| **Est. Daily Call Volume (`call_logs`)** | 5k–25k calls/day (~5M/yr) | 25k–125k calls/day (~30M/yr) | 50k–300k+ calls/day (~75M+/yr) |
| **JSONB (`custom_records`) Performance** | Fast with `branch_id`-leading composite indexes (each branch scans ~10% of org rows). | Index bloat + autovacuum contention if `custom_records` exceeds 3M–5M rows with 35+ indexes. Must retire unused legacy indexes & separate `call_logs`. | Requires archiving/partitioning uncalled campaign rows + separating `call_logs` by monthly range partition. |
| **Report Aggregation** | Current `campaign-matrix` + SQL `lead-reports` works with `branch_id` filter + 30s single-flight cache. **Risk:** Main Admin `All Branches` export >25k rows can spike RAM. | **Main Admin JS-side bucketing in `/campaign-matrix` WILL bottleneck CPU/RAM.** Must migrate to SQL `GROUP BY` + `branch_daily_metrics` rollup table. | Mandatory pre-aggregated rollup tables (`branch_daily_metrics`, `user_daily_metrics`) + optional PostgreSQL read replica for analytics. |
| **DB Connection Pooling (`pg.Pool`)** | `max=15` adequate for 1 PM2 worker. | `max=15` tight under 50–150 req/s; moving to multi-worker PM2 requires **PgBouncer** (transaction pooling). | **PgBouncer required** + dedicated PostgreSQL server (decoupled from co-hosted apps). |
| **PM2 Memory Limit (`1G`) & Process Model** | 1 fork instance OK **only if** synchronous exports are capped/streamed and `bulk-import` (`200mb` JSON limit) is chunked. | 1 fork instance saturates 1 CPU core. Requires PM2 cluster (2–4 workers) on dedicated 4–8 vCPU / 16 GB RAM VPS. | Multiple stateless app instances behind Nginx/LB (8+ vCPU, 16–32 GB RAM). |
| **Cache Consistency (`MemoryCache`, max 2500)** | Increase `CACHE_MAX_ENTRIES` to 5,000–10,000 + include `branchId` in all cache keys. | Process-local `MemoryCache` **breaks consistency under PM2 cluster** → requires **Redis** (only when scaling to multi-worker). | **Redis required** for shared cache + session/rate-limit coordination. |
| **Background Processing** | Synchronous OK with chunked imports + capped exports. | Heavy Excel imports (`200mb`), bulk deletes, and multi-branch exports need **async background worker queue** (e.g., BullMQ). | Mandatory async worker tier + object storage (S3/MinIO) for generated reports. |
| **Current Shared 2-vCPU VPS Verdict** | **Viable with Phase 1–4 indexing & export caps** (current VPS is at ~12% CPU, 28.5% RAM after removing duplicate `zaid-app`). | **NOT viable on current shared 2-vCPU VPS** (shared with 6 other PM2 apps + 22 Docker containers). | **NOT viable without dedicated multi-core app + DB infrastructure.** |

---

## 8. Identified Production Risks

1. **Pre-Existing Critical Security Vulnerabilities (Immediate Risk):** Unauthenticated `POST /api/v1/tenants/seed-demo`, unprotected `POST/PUT/DELETE /auth/roles`, `'TELI CALLER'` / `email.includes('ink')` backdoor & self-escalation on `PUT /auth/users/:id`, plaintext `users.plain_password` exposure, unrestricted `POST /records/transfer/leads`, cross-tenant `Status.findById` IDOR, and unscoped `/reports/campaign-matrix/export-leads`. **Multi-branch isolation is unsafe until all of these are fixed in Phase 2.**
2. **Silent PGlite Fallback on Boot (`backend/src/config/postgres.ts:169-196`):** If PostgreSQL `appdb` is temporarily unavailable during a PM2 restart, `inkcrm-backend` could fall back to a local PGlite folder instead of failing fast.
3. **`backup.sh` Wrong Default DB Name (`inkcrm` vs. `appdb`):** Running `backup.sh` without `DATABASE_URL` pointing to `appdb` fails to back up production data.
4. **No Dedicated Staging Environment for `novaleadnexa.in`:** Schema/backfill migrations must be rehearsal-tested on a local or scratch cloned copy of `appdb` before touching live `appdb`.
5. **Unbounded Synchronous Exports (`export=true`) & 200 MB JSON Body Limit:** A Main Admin exporting all 10 branches' leads at once can push PM2 past `1G` RSS and trigger OOM restarts.
6. **Index Write Amplification on `custom_records`:** Already ~33 indexes; adding 5 branch indexes without verifying unused legacy indexes via `pg_stat_user_indexes` will slow bulk lead imports.
7. **Ambiguous Legacy Admin Accounts:** Enforcing a partial unique `MAIN_ADMIN` constraint without first auditing active admin accounts in `appdb` would fail migration or lock out an active manager.
8. **Cross-Branch Cache Poisoning:** Failing to add `branchScopeKey` to every `CacheKeys.*` entry in `cache.ts` would leak Branch A's cached Dashboard/Report/Leads response to Branch B!

---

## 9. Remaining Business Decisions Required Before Phase 1

1. **Designate the Single Active `MAIN_ADMIN` Account:** Confirm which existing user account becomes the organization's sole active `MAIN_ADMIN`, and what role (`BRANCH_ADMIN` on Main Branch vs. deactivated) any other existing admin accounts should receive.
2. **Choose Calling Implementation Phase:** Confirm whether to launch Phase 3 with **Option B (CRM Call Timer + Standardized Connected/Missed Dispositions)** on the future-ready `call_logs` schema, or defer until a specific **Option C (Cloud Telephony provider)** is selected and procured.
3. **Finalize Connected vs. Missed Disposition Mapping:** Approve the exact list of existing CRM dispositions that count as **Connected** vs. **Missed / Unanswered**.
4. **Confirm Initial Branch Limit & Main Branch Metadata:** Confirm `max_branches = 10` (configurable) and the display name/code for the existing operation's **Main Branch** (e.g., `Main Branch`, code `MAIN`).
5. **Confirm Cross-Branch Lead Transfer Rules:** Confirm that only `MAIN_ADMIN` can execute cross-branch transfers, whether a transfer reason is mandatory, and whether transferred leads move documents along with the lead (while keeping historical `call_logs` under the original branch).

---

## 10. Recommended Phase 1 Execution Checklist (Do NOT Execute Until Approved)

- [ ] **Step 0.1:** Operator runs **Appendix A** read-only commands on VPS Web Console and shares outputs (zero PII) to close all `NOT VERIFIED` items.
- [ ] **Step 0.2:** Customer signs off on all 5 Business Decisions (Section 9).
- [ ] **Step 0.3:** Verify fresh `pg_dump` backup of `appdb` (`gzip -t` + test restore into isolated scratch DB `appdb_restore_test`, then drop scratch DB to keep disk clean).
- [ ] **Step 1.1:** Apply additive non-destructive DDL (`branches`, `call_logs`, `lead_transfer_logs`, `organizations.max_branches`, `roles.role_tier`, nullable `branch_id` columns on `users`, `custom_records`, `activities`, `documents`, `audit_logs`, `report_definitions`, `workflows`).
- [ ] **Step 1.2:** Run idempotent Main Branch creation + batched (10,000-row) backfill assigning all existing operational records and users to `Main Branch` (leaving org-wide master modules `branch_id IS NULL`).
- [ ] **Step 1.3:** Verify 0 null `branch_id` on operational modules (`leads`, `campaigns`, `campaignassignments`, `deals`, `users`, `activities`, `documents`) and 100% preserved row counts.
- [ ] **Step 1.4:** Build branch-leading composite indexes via `CREATE INDEX CONCURRENTLY` and verify `pg_index.indisvalid = true` for every index.
- [ ] **Step 1.5:** Only after Phase 1 verification passes, proceed to **Phase 2** (security hardening + 3-tier auth + `branchMiddleware` + `Branch` API).

---

## Appendix A — Strictly Read-Only, Zero-PII VPS Verification Commands (For Operator Execution)

These commands are **100% read-only** (`SELECT` / `ls` / `crontab -l` / `nginx -T` only), print **no customer PII, passwords, or secrets**, and modify nothing:

### Command 1 — Production `appdb` Table & Module Counts + Ownership Hygiene
```bash
sudo -u postgres psql -d appdb -c "
SELECT 'organizations' AS tbl, COUNT(*) FROM organizations
UNION ALL SELECT 'roles', COUNT(*) FROM roles
UNION ALL SELECT 'users_total', COUNT(*) FROM users
UNION ALL SELECT 'users_active', COUNT(*) FROM users WHERE is_active IS DISTINCT FROM FALSE
UNION ALL SELECT 'users_inactive', COUNT(*) FROM users WHERE is_active = FALSE
UNION ALL SELECT 'custom_records', COUNT(*) FROM custom_records
UNION ALL SELECT 'activities', COUNT(*) FROM activities
UNION ALL SELECT 'audit_logs', COUNT(*) FROM audit_logs
UNION ALL SELECT 'documents', COUNT(*) FROM documents
UNION ALL SELECT 'notifications', COUNT(*) FROM notifications;
" && sudo -u postgres psql -d appdb -c "
SELECT m.organization_id, m.api_path, m.name, COUNT(r.id) AS record_count,
       COUNT(*) FILTER (WHERE r.created_by IS NULL OR r.created_by = '') AS missing_created_by,
       COUNT(*) FILTER (WHERE r.created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = r.created_by)) AS orphan_created_by
FROM module_definitions m
LEFT JOIN custom_records r ON r.module_id = m.id AND r.organization_id = m.organization_id
GROUP BY m.organization_id, m.api_path, m.name
ORDER BY record_count DESC;
"
```

### Command 2 — Existing Roles & Admin Account Counts (Zero PII)
```bash
sudo -u postgres psql -d appdb -c "
SELECT r.organization_id, r.id AS role_id, r.name AS role_name, r.is_system,
       COUNT(u.id) AS total_users,
       COUNT(u.id) FILTER (WHERE u.is_active IS DISTINCT FROM FALSE) AS active_users
FROM roles r
LEFT JOIN users u ON u.role_id = r.id
GROUP BY r.organization_id, r.id, r.name, r.is_system
ORDER BY r.organization_id, r.is_system DESC, active_users DESC;
"
```

### Command 3 — Table Sizes, Index Sizes, Unused Indexes & PG Config
```bash
sudo -u postgres psql -d appdb -c "
SELECT relname AS table_name,
       pg_size_pretty(pg_relation_size(relid)) AS table_size,
       pg_size_pretty(pg_indexes_size(relid)) AS index_size,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
       n_live_tup AS est_rows
FROM pg_stat_user_tables
ORDER BY pg_total_relation_size(relid) DESC;
" && sudo -u postgres psql -d appdb -c "
SELECT indexrelname AS index_name, idx_scan, pg_size_pretty(pg_relation_size(indexrelid)) AS idx_size
FROM pg_stat_user_indexes
WHERE relname = 'custom_records'
ORDER BY idx_scan ASC, pg_relation_size(indexrelid) DESC;
" && sudo -u postgres psql -d appdb -c "
SHOW max_connections; SHOW shared_buffers; SHOW work_mem;
SELECT extname FROM pg_extension WHERE extname = 'pg_stat_statements';
"
```

### Command 4 — Backup, Cron, Env Key Names (No Values!) & Nginx Proxy Check
```bash
echo "=== BACKUPS ===" && ls -lh /var/backups/inkcrm 2>/dev/null || echo "No /var/backups/inkcrm directory"
echo "=== CRONTAB ===" && crontab -l 2>/dev/null || echo "No root crontab"
echo "=== ENV KEYS ONLY (NO VALUES) ===" && grep -E '^[A-Za-z_][A-Za-z0-9_]*=' /home/deploy/project-zaid-fmcg/backend/.env 2>/dev/null | cut -d= -f1
echo "=== NGINX NOVALEADNEXA ===" && grep -rn "novaleadnexa" /etc/nginx/sites-enabled/ 2>/dev/null | head -n 20
```
