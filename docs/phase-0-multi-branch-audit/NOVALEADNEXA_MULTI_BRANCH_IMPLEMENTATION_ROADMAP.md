# NovaLeadNexa — Multi-Branch Implementation Roadmap (Zero-Data-Loss, Phased Plan)

**Audit Date:** 2027-01-01  
**Design Principle:** Extend the existing production CRM incrementally with **zero rebuild of working modules**, **zero customer data loss**, **configurable branch limit (`organizations.max_branches`, initial default `10`, scalable to `50/100+`)**, and **strict backend-first branch isolation**.

> **STOP GATE:** Phase 0 is strictly read-only. Do **not** begin Phase 1 until the customer approves this roadmap and completes the pre-Phase-1 read-only VPS data verification checks in Section 1.

---

## 1. Pre-Phase-1 Prerequisites (Read-Only VPS Verification & Business Sign-Off)

Before writing any Phase 1 code or DDL:
1. **Verify Live Production `appdb` State (Read-Only SQL on VPS)**:
   - Count existing organizations, active admin accounts (to designate the **exact single `MAIN_ADMIN`** per org), `custom_records` row counts per `module_id`, and `pg_stat_user_indexes` (`idx_scan = 0`) to check index bloat.
2. **Verify Live Nginx & Backup State**:
   - Inspect `/etc/nginx/sites-enabled/*` for `novaleadnexa.in` (`proxy_read_timeout`, `client_max_body_size`, upload paths).
   - Verify `backup.sh` targets `appdb` (not fallback `inkcrm`) and confirm a tested `pg_dump` restore procedure on a scratch DB before running Phase 1 DDL.
3. **Confirm 2 Business Decisions**:
   - **Call Duration & Missed Calls**: Confirm whether the customer wants (A) in-CRM disposition + manual/timer duration logging into `call_logs` initially, or (B) immediate cloud telephony integration (Exotel/Twilio/Knowlarity).
   - **Cross-Branch Lead Transfer Policy**: Confirm that only `MAIN_ADMIN` may transfer leads across branches (default recommendation) and whether a transfer reason is mandatory.

---

## 2. Phase-by-Phase Implementation Order

### Phase 1 — Database Foundation & Non-Destructive Main Branch Backfill (Zero Downtime)
**Goal:** Add `branches`, `call_logs`, `lead_transfer_logs`, `organizations.max_branches`, `roles.role_tier`, and `branch_id` columns + backfill all existing production data to **Main Branch** without breaking existing code.

- **Exact Files to Create / Modify**:
  - Create: `backend/sql/phase1_multi_branch_schema.sql` (additive DDL: `branches`, `call_logs`, `lead_transfer_logs`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS branch_id`, `organizations.max_branches DEFAULT 10`, `roles.role_tier DEFAULT 'EMPLOYEE'`).
  - Create: `backend/sql/phase1_multi_branch_indexes.sql` (`CREATE INDEX CONCURRENTLY` branch-leading composite indexes — run outside transactions).
  - Create: `backend/sql/phase1_main_branch_backfill.sql` (idempotent batched backfill creating 1 `Main Branch` per org and assigning existing users/records/activities/documents/audit_logs to it).
  - Create: `backend/src/models/Branch.ts`, `backend/src/models/CallLog.ts`, `backend/src/models/LeadTransferLog.ts`.
  - Modify: `backend/src/config/postgres.ts`, `backend/src/models/Organization.ts`, `backend/src/models/Role.ts`, `backend/src/models/User.ts`, `backend/src/models/CustomRecord.ts`, `backend/src/models/Activity.ts`, `backend/src/models/AuditLog.ts`, `backend/src/models/Document.ts`, `backend/src/models/ReportDefinition.ts`, `backend/src/models/Workflow.ts`.
- **Dependencies:** Pre-Phase-1 VPS read-only check + full verified `pg_dump` backup.
- **Production Risks & Rollback:** Additive nullable columns + `CREATE INDEX CONCURRENTLY` have zero breaking impact on currently running code. Rollback = revert code release; additive columns/tables remain harmlessly unused without data loss.
- **Testing Requirements:** Backfill idempotency test (run twice, verify 0 duplicates, 100% row count preserved, 1 `is_main = TRUE` branch per org, org-wide master modules keep `branch_id IS NULL`).

---

### Phase 2 — Security Hardening, Three-Tier Auth & Branch Isolation Middleware
**Goal:** Close every Critical/High pre-existing security gap and enforce strict `MAIN_ADMIN` / `BRANCH_ADMIN` / `EMPLOYEE` + `branch_id` isolation across **all** backend routes.

- **Exact Files to Create / Modify**:
  - Create: `backend/src/middleware/branchMiddleware.ts` (`resolveBranchScope`, `requireRoleTier`, `assertBranchAccess`).
  - Create: `backend/src/routes/branchRoutes.ts` (`GET/POST/PUT/PATCH /api/v1/branches`, branch stats, configurable `max_branches` enforcement — never hardcoded — and atomic Main Admin handover guard).
  - Modify: `backend/src/app.ts` (mount `/api/v1/branches`, register `resolveBranchScope` cleanly).
  - Modify: `backend/src/middleware/authMiddleware.ts` (remove hardcoded JWT fallback secret, include `branchId`/`roleTier` on `req.user`).
  - Modify: `backend/src/utils/hierarchy.ts` (fix fail-open bug; inject `branch_id` into `VisibilityScope`, `buildSqlFilter`, `modifyRecordQuery`, `modifyUserQuery`, `modifyAuditLogQuery`, `modifyDocumentQuery`, `checkRecordAccess`).
  - Modify: `backend/src/routes/authRoutes.ts` (lock `POST/PUT/DELETE /roles` to `MAIN_ADMIN`; remove `'TELI CALLER'` and `email.includes('ink')` backdoors; block self-escalation on `PUT /users/:id`; enforce single active `MAIN_ADMIN` per org; scope `GET /users` and `?purpose=dropdown` by branch; restrict `BRANCH_ADMIN` to `EMPLOYEE` CRUD inside own branch; stop storing/returning `plainPassword`).
  - Modify: `backend/src/routes/tenantRoutes.ts` (lock `PUT /branding` to `MAIN_ADMIN`; disable/lock `POST /seed-demo` in production).
  - Modify: `backend/src/routes/statusRoutes.ts` (fix cross-tenant `findById` IDOR; lock mutations to `MAIN_ADMIN`).
  - Modify: `backend/src/routes/moduleRoutes.ts`, `backend/src/routes/workflowRoutes.ts` (lock mutations to `MAIN_ADMIN`).
  - Modify: `backend/src/routes/documentRoutes.ts` (store `branchId`, enforce branch + ownership check on `PUT/DELETE`).
  - Modify: `backend/src/routes/auditRoutes.ts`, `backend/src/routes/searchRoutes.ts` (enforce branch scope + include `branchId` in search cache keys).
  - Modify: `backend/src/utils/cache.ts` (include `branchScopeKey` across all cache keys & add branch-aware invalidators).
- **Dependencies:** Phase 1 completed.
- **Production Risks:** Tightening role checks may block a user whose legacy role name was misconfigured. **Mitigation:** Audit every active user's role in `appdb` before deploy and map legacy roles explicitly to `MAIN_ADMIN` / `BRANCH_ADMIN` / `EMPLOYEE` in `roles.role_tier`.
- **Testing Requirements:** Automated IDOR & privilege-escalation regression test matrix (Branch A Admin trying to read/edit/delete Branch B leads/users/docs/reports → `403/404`; Telecaller trying to edit roles/users/branding/transfer leads → `403`; attempting to create 2nd active `MAIN_ADMIN` → `409`; attempting to create 11th branch when `max_branches = 10` → `400`, then updating `max_branches = 50` and succeeding!).

---

### Phase 3 — Branch-Isolated Leads, Campaigns, Transfers & Immutable Calling (`call_logs`)
**Goal:** Enforce `branch_id` on every lead, campaign, assignment, and call event; implement authorized & audited cross-branch lead transfers; record every call immutably in `call_logs`.

- **Exact Files to Create / Modify**:
  - Create: `backend/src/routes/callRoutes.ts` (`POST /api/v1/calls`, `GET /api/v1/calls`, `GET /api/v1/calls/summary`, optional provider webhook stub `/api/v1/calls/webhook`).
  - Modify: `backend/src/routes/recordRoutes.ts`:
    - Stamp `branchId = req.branchContext.effectiveBranchId` automatically on create (`POST /:apiPath`, `POST /leads/bulk-import`, `POST /campaigns/bulk-assign`) for branch-owned modules (`leads`, `campaigns`, `campaignassignments`, `deals`, `contacts`).
    - Enforce `moduleId` + `branch_id` on `GET/PUT/DELETE /:apiPath/:id` and `/:apiPath/:id/activities`.
    - Lock `bulk-import`, `bulk-delete`, `delete-preview`, `recover-deleted`, `bulk-assign`, `allocation-stats` to `MAIN_ADMIN` / `BRANCH_ADMIN` scoped to their branch.
    - Scope `my-campaigns` & `my-campaigns/details/:campaignName` strictly by `branch_id`.
    - Upgrade `GET /transfer/lead-counts` & `POST /transfer/leads`:
      - `BRANCH_ADMIN`: intra-branch transfer only (both source & target agents must belong to `userBranchId`).
      - `MAIN_ADMIN`: intra-branch OR explicit cross-branch transfer (updates `custom_records.branch_id = toAgent.branchId`, `documents.branch_id`, writes `lead_transfer_logs` + `audit_logs`, preserves historical `call_logs.branch_id` untouched!).
    - On lead dial/status save (`POST/PUT /records/leads`), write an immutable `call_logs` record with `branch_id`, `user_id`, `call_status` (classified `connected` vs. `missed`/`unanswered`), `disposition`, and optional `duration_seconds`.
- **Dependencies:** Phase 2 completed.
- **Testing Requirements:** Cross-branch lead isolation test, intra-branch vs. cross-branch transfer audit test, campaign isolation test, `call_logs` immutability test (transferring lead to Branch B does NOT alter Branch A's historical call count!).

---

### Phase 4 — Consolidated & Branch-Wise Reporting (Daily, Weekly, Monthly, Annual, Calling Metrics)
**Goal:** Deliver consolidated and branch-wise reporting for Main Admin and strictly branch-scoped reporting for Branch Admin, backed by SQL aggregations & `call_logs`.

- **Exact Files to Modify / Create**:
  - Modify: `backend/src/routes/reportRoutes.ts`:
    - Enforce `req.branchContext` + `?branchId=` across `/campaign-matrix`, `/campaign-matrix/export-leads`, `/lead-reports`, `/telecaller-performance`, `/funnel-analytics`.
    - Add `period=weekly` support to `/campaign-matrix` & `/export-leads`.
    - Add `GET /api/v1/reports/branch-summary` (`MAIN_ADMIN` consolidated branch-by-branch comparison: Daily/Weekly/Monthly calls, Connected calls, Missed calls, Total/Avg Call Duration, Lead counts by stage, Campaign progress, Employee performance).
    - Fix `/telecaller-performance` `connected` vs. `missed` separation using `call_logs` + disposition map.
    - Enforce export safety cap / pagination guard to protect PM2 1 GB RAM.
  - Modify: `backend/src/routes/dashboardRoutes.ts`:
    - Scope `/metrics` and `/today-followups/export` by `req.branchContext.effectiveBranchId`; include `branchBreakdown` when `MAIN_ADMIN` views `All Branches`.
  - Optional (for 50–100+ branch readiness): Create `branch_daily_metrics` rollup table + refresh trigger/cron job.
- **Dependencies:** Phase 3 completed.
- **Testing Requirements:** Verify 1:1 numerical reconciliation across Main Admin Consolidated (`SUM(Branch 1..N) === Consolidated Total`), single-branch drilldown, Branch Admin view, and exported `.xlsx` workbooks across Daily, Weekly, Monthly, and Annual periods.

---

### Phase 5 — Frontend Multi-Branch UI Integration (Non-Destructive Extension)
**Goal:** Integrate Main Admin & Branch Admin dashboards, Branch Management, Branch Details, Branch Reports, and branch-aware User/Transfer workflows without rewriting existing screens.

- **Exact Files to Create / Modify**:
  - Modify: `frontend/src/store/authStore.ts` (store `branchId`, `branchName`, `roleTier`, `activeBranchId` for Main Admin switcher; expose `isMainAdmin`, `isBranchAdmin`).
  - Modify: `frontend/src/services/api.ts` (attach `x-branch-id` header when `MAIN_ADMIN` selects a specific branch).
  - Modify: `frontend/src/components/Layout.tsx` (add Main Admin top-bar Branch Switcher, read-only branch badge for Branch Admin/Employee, and `Branches` + `Branch Reports` sidebar links).
  - Modify: `frontend/src/App.tsx` (add lazy routes `/branches`, `/branches/:id`, `/reports/branch-reports`).
  - Create: `frontend/src/pages/BranchesManagement.tsx` (list/create/edit/deactivate branches, display `X / maxBranches` dynamically from org config, assign Branch Admin & branch GPS coordinates).
  - Create: `frontend/src/pages/BranchDetails.tsx` (branch overview, branch staff, branch campaigns, branch lead & call KPIs).
  - Create: `frontend/src/pages/BranchReportsPage.tsx` (Main Admin consolidated & branch-comparison calling + lead + campaign report with Excel export).
  - Modify: `frontend/src/pages/Dashboard.tsx` (add Main Admin Branch Comparison strip when `All Branches` is selected; keep existing dashboard intact for single-branch / Branch Admin / Employee).
  - Modify: `frontend/src/pages/UsersManagement.tsx` (add Branch column + Branch dropdown + `BRANCH_ADMIN` scoping).
  - Modify: `frontend/src/pages/LeadTransfer.tsx` (intra-branch transfer for Branch Admin; cross-branch transfer with reason field for Main Admin).
  - Modify: `frontend/src/pages/CampaignReportPage.tsx`, `LeadReportsPage.tsx`, `TelecallerReportsPage.tsx`, `TelecallerMonthlyPage.tsx`, `FunnelAnalyticsDashboard.tsx` (add `Branch` filter for Main Admin, add `Weekly` period option in `CampaignReportPage`, display Connected/Missed/Duration where recorded).
  - Modify: `frontend/src/pages/MyCampaign.tsx` (capture call disposition + optional call timer/duration into `POST /api/v1/calls`).
- **Dependencies:** Phases 2–4 completed.
- **Testing Requirements:** Full TypeScript + Vite production build; end-to-end tests as `MAIN_ADMIN`, `BRANCH_ADMIN` (Branch A & Branch B), and `EMPLOYEE` verifying UI gating matches backend enforcement 100%.

---

### Phase 6 — Staging / Load Testing & Controlled Production Cutover
**Goal:** Validate 10-branch production readiness and measure actual headroom toward 50–100 branches before live rollout.

- **Activities**:
  1. Run automated security + multi-branch isolation regression suite + synthetic load test (10 branches / 200k leads / 50 concurrent users, plus 50-branch stress benchmark to measure p50/p95/p99 latency and RAM).
  2. Take verified `pg_dump` backup of production `appdb` and test restore on isolated DB.
  3. Apply Phase 1 SQL schema + `CONCURRENTLY` indexes + batched Main Branch backfill on `appdb`.
  4. Verify zero invalid indexes (`pg_index.indisvalid = false`), zero null `branch_id` on branch-owned records, and exact single active `MAIN_ADMIN`.
  5. Deploy backend + frontend during low-traffic window, verify `/ready`, run read-only smoke checks on Main Branch (existing customer sees 100% of their historical data untouched!), then enable creating Branch #2..#10.
