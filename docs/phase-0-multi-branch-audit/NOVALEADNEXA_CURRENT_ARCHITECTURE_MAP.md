# NovaLeadNexa — Current Architecture Map (Frontend & Backend)

**Audit Date:** 2027-01-01  
**Mode:** Read-Only Verification from Source (`main` @ `961d3dd`)

---

## 1. High-Level System Architecture

```text
Browser (React 18 SPA + Zustand + TanStack Query + Axios)
   │  Headers: Authorization: Bearer <JWT>, x-tenant-id: <orgId>
   ▼
Nginx Reverse Proxy (https://novaleadnexa.in)
   ├── Static SPA assets (frontend/dist)
   └── /api/v1/* & /uploads/* ──► Express.js (127.0.0.1:5000, PM2 fork mode, 1 instance)
                                     ├── Middleware: compression → slowRequestLogger → helmet → cors → json(200mb) → sanitizeObject → resolveTenant
                                     ├── In-Memory Cache: serverCache (MemoryCache, LRU max 2500, single-flight getOrSet)
                                     ├── 12 Express Routers (/api/v1/*)
                                     ├── Services: WorkflowEngine, ReportBuilderService, FormulaEvaluator, HierarchyService
                                     └── Data Layer: PgModel (Mongoose-like wrapper) + raw queryPg()
                                            │
                                            ▼
                                     PostgreSQL 18 (`appdb`, pg Pool max=15)
                                     13 Tables (EAV/JSONB core in `custom_records`)
```

---

## 2. Frontend Architecture Inventory

### 2.1 Folder Structure (`frontend/src/`)
- **Entry & Router**: `main.tsx`, `App.tsx` (all pages lazy-loaded with `React.lazy` + `Suspense`, guarded by `ProtectedRoute` + `DashboardGuard` + `InactivityLogoutHandler` 15-min idle logout).
- **State Management (`frontend/src/store/`)**:
  - `authStore.ts` (Zustand): `user`, `role`, `token`, `isAuthenticated`, `canAccessMenu()`, `canAccessModule()`, profile sync every 30s on tab visibility change. Persists `token`, `refreshToken`, `tenantId`, `user`, `role`, `lastActivityAt` in `localStorage`.
  - `moduleStore.ts` (Zustand): Dynamic tenant module definitions (`leads`, `campaigns`, etc.).
  - `themeStore.ts` (Zustand): Tenant branding, logo/favicon, theme colors.
  - `toastStore.ts` (Zustand): Toasts and global confirm/alert modals.
- **API & Caching (`frontend/src/services/`)**:
  - `api.ts`: Axios instance with automatic `Authorization: Bearer` + `x-tenant-id` header injection, single-flight refresh-token mutex on `401`, and relative `/api/v1` production origin handling.
  - `queryClient.ts`: TanStack Query client + `localStorage` offline persistence (`INKCRM_QUERY_OFFLINE_CACHE`) + `prefetchMasterData()`.
- **Layout & Navigation (`frontend/src/components/`)**:
  - `Layout.tsx` + `layout/SidebarComponents.tsx`: Fixed top bar (Global Search `Cmd/Ctrl+K`, Notifications, Theme Toggle, Profile dropdown) + Left Sidebar with 3 sections:
    1. `QUICK ACTIONS`: Create Lead, My Campaign
    2. `MAIN MENU`: Dashboard, Leads Process (All Leads, Today's Followup, dynamic statuses), Campaigns (Campaign List, Assign Campaign), Reports & Analytics (Live Caller Status, Lead Reports, Daily/Monthly/Annual Report), Funnel Analysis (Daily/Monthly/Annual Funnel)
    3. `ADMINISTRATION`: Settings, Security & Data (Access Privilege, Lead Transfer, Lead Import & Delete), Users Management
  - Biometric/Auth components: `FaceEnrollment.tsx`, `FaceVerificationModal.tsx`, `LocationVerificationStep.tsx`.
  - Analytics components: `FunnelAnalyticsDashboard.tsx`, `SalesCallingVisualIntelligence.tsx`, `SalesFunnel3D.tsx`.
- **Pages (`frontend/src/pages/` — 21 files)**:
  - Auth: `Login.tsx`, `Register.tsx`
  - Core CRM: `Dashboard.tsx`, `ModuleView.tsx` (4,076 lines — dynamic list/cards/filters for Leads, Campaigns, Assignments, etc.), `RecordForm.tsx` (2,773 lines — Create/Edit lead & multi-bank split), `MyCampaign.tsx` (3,181 lines — telecaller dialing workspace)
  - Reports: `CampaignReportPage.tsx` (Daily/Monthly/Annual matrix), `LeadReportsPage.tsx`, `TelecallerReportsPage.tsx`, `TelecallerMonthlyPage.tsx`, `DailyFunnelPage.tsx`, `MonthlyFunnelPage.tsx`, `AnnualFunnelPage.tsx`, `ReportsList.tsx`, `ReportDetails.tsx`
  - Admin & Config: `UsersManagement.tsx`, `AccessPrivilege.tsx`, `LeadTransfer.tsx`, `LeadImportDelete.tsx`, `Settings.tsx`, `Status.tsx`, `WorkflowsList.tsx`
- **Export & Utility Modules (`frontend/src/utils/`)**:
  - `exportLeadReportXLSX.ts`, `exportCampaignMatrixXLSX.ts`, `exportCampaignCSV.ts`, `exportFunnelAnalyticsXLSX.ts`, `dateFormatter.ts`, `statusTokenMapper.ts`, `faceModelLoader.ts`, `faceSpoofing.ts`, `themeGenerator.ts`, `favicon.ts`.

### 2.2 Existing Frontend Routes (`frontend/src/App.tsx`)

| Route | Component | Menu Guard (`menuKey`) |
|---|---|---|
| `/login`, `/register` | `Login`, `Register` | Public |
| `/` | `DashboardGuard` → `Dashboard` | `dashboard` |
| `/my-campaign` | `MyCampaign` | `my_campaign` |
| `/modules/:apiPath` | `ModuleView` | Dynamic (no explicit `ProtectedRoute` `menuKey`) |
| `/modules/:apiPath/new`, `/modules/:apiPath/:id` | `RecordForm` | Dynamic |
| `/reports` | `ReportsList` | None |
| `/reports/:id` | `ReportDetails` | None |
| `/reports/lead-reports` | `LeadReportsPage` | `lead_reports` |
| `/reports/telecaller-reports` | `TelecallerReportsPage` | `telecaller_reports` |
| `/reports/telecaller-monthly` | `TelecallerMonthlyPage` | `telecaller_monthly` |
| `/reports/campaign-daily` (and `/campaign-report`) | `CampaignReportPage (daily)` | `campaign_daily` |
| `/reports/campaign-monthly` | `CampaignReportPage (monthly)` | `campaign_monthly` |
| `/reports/campaign-annual` | `CampaignReportPage (annually)` | `campaign_annual` |
| `/reports/funnel-daily`, `-monthly`, `-annual` | `Daily/Monthly/AnnualFunnelPage` | `funnel_daily/monthly/annual` |
| `/settings`, `/status`, `/workflows` | `Settings`, `Status`, `WorkflowsList` | `settings` (on `/settings`) |
| `/users-management` | `UsersManagement` | `users_management` |
| `/access-privilege` | `AccessPrivilege` | `access_privilege` |
| `/lead-transfer` | `LeadTransfer` | `lead_transfer` |
| `/lead-import-delete` | `LeadImportDelete` | `lead_import_delete` |

### 2.3 Recommended Multi-Branch Frontend Integration Points (Minimal Disruption)

Without restructuring existing pages:
1. **Top Header Branch Context Switcher (`frontend/src/components/Layout.tsx`)**:
   - Visible **only to `MAIN_ADMIN`**: dropdown `All Branches (Consolidated)` or specific branch (`Main Branch`, `Branch 2`, ...), stored in `authStore` (`activeBranchId`) and sent automatically as `x-branch-id` header / query param by `frontend/src/services/api.ts`.
   - For `BRANCH_ADMIN` and `EMPLOYEE`: display a read-only branch badge (e.g., `Branch: Bengaluru North`) — never editable client-side, always enforced server-side from JWT/DB.
2. **Main Admin Dashboard & Branch Admin Dashboard (`frontend/src/pages/Dashboard.tsx`)**:
   - Reuse `Dashboard.tsx` rather than duplicating the entire page:
     - When `MAIN_ADMIN` selects `All Branches`: add a top **Branch Comparison Summary Strip** (active branches count vs. configured limit, branch-wise Leads / Today's Follow-ups / Calls table with click-through to Branch Details).
     - When `MAIN_ADMIN` selects a specific branch OR when `BRANCH_ADMIN` logs in: render the exact existing Dashboard scoped to that `branchId`.
3. **Branch Management & Branch Details (New Pages under `ADMINISTRATION` in `Layout.tsx` & `App.tsx`)**:
   - `/branches` → `BranchesManagement.tsx` (`MAIN_ADMIN` only): list branches, create branch (respecting configurable `maxBranches` from org settings, default 10), edit/deactivate branch, assign Branch Admin, configure branch GPS location/radius.
   - `/branches/:id` → `BranchDetails.tsx` (`MAIN_ADMIN` + assigned `BRANCH_ADMIN` read-only for own branch): branch overview, branch employees, branch campaigns, branch lead/call KPIs, branch audit events.
4. **Branch Reports (Extend Existing Report Pages + Consolidated Branch Comparison)**:
   - Add an optional **Branch Filter dropdown** (visible to `MAIN_ADMIN` only; locked to own branch for `BRANCH_ADMIN`) in `CampaignReportPage.tsx`, `LeadReportsPage.tsx`, `TelecallerReportsPage.tsx`, `TelecallerMonthlyPage.tsx`, and `FunnelAnalyticsDashboard.tsx`.
   - Add `/reports/branch-reports` → `BranchReportsPage.tsx` (`MAIN_ADMIN` consolidated branch-vs-branch comparison table & charts with Excel export).
5. **User Management & Lead Transfer (`UsersManagement.tsx`, `LeadTransfer.tsx`)**:
   - `UsersManagement.tsx`: Add `Branch` column + branch assignment selector (`MAIN_ADMIN` can assign any branch and create `BRANCH_ADMIN`; `BRANCH_ADMIN` can create/manage only `EMPLOYEE` users inside their own branch).
   - `LeadTransfer.tsx`: Keep intra-branch agent transfer for `BRANCH_ADMIN`; enable explicit cross-branch lead transfer (with reason + audit log) exclusively for `MAIN_ADMIN`.

---

## 3. Backend Architecture & Complete API Endpoint Inventory

All API routers are mounted in `backend/src/app.ts` after `resolveTenant` middleware.

| Router File | Base Path | Endpoints (Verified) | Branch Ownership Classification |
|---|---|---|---|
| `authRoutes.ts` | `/api/v1/auth` | `POST /register`, `/login`, `/onboarding`, `/verify-mfa`, `/setup-2fa`, `/refresh`, `/logout`, `/face/verify`, `/face/password-fallback`, `/location/check`, `/face/enroll`, `/face/disable`; `GET /sessions`, `/me`, `/face/status`, `/roles`, `/users`, `/users/:id/lead-count`; `POST/PUT/DELETE /roles(/:id)`, `POST/PUT/DELETE /users(/:id)`, `DELETE /sessions/:deviceId` | **Mixed**: Roles are org-wide; Users are **branch-owned** (except single `MAIN_ADMIN` who has org-wide scope + Main Branch home). |
| `tenantRoutes.ts` | `/api/v1/tenants` | `GET /branding`, `PUT /branding`, `POST /seed-demo` | **Organization-wide** (Main Admin only for mutations; remove/lock `seed-demo`). |
| `moduleRoutes.ts` | `/api/v1/modules` | `GET /`, `POST /`, `PUT /:id`, `DELETE /:id` | **Organization-wide** (shared schema definitions across branches). |
| `statusRoutes.ts` | `/api/v1/statuses` | `GET /`, `POST /`, `PUT /:id`, `DELETE /:id` | **Organization-wide** (shared pipeline stages across branches). |
| `recordRoutes.ts` | `/api/v1/records` | `GET /campaigns/allocation-stats`, `/leads/delete-preview`, `/leads/filters-meta`, `/campaigns/statuses`, `/campaigns/my-campaigns`, `/campaigns/my-campaigns/details/:campaignName`, `/transfer/lead-counts`, `/:apiPath`, `/:apiPath/:id`, `/:apiPath/:id/activities`; `POST /leads/recover-deleted`, `/leads/bulk-import`, `/leads/bulk-delete`, `/campaigns/bulk-assign`, `/transfer/leads`, `/:apiPath`; `PUT /campaigns/statuses`, `/:apiPath/:id`; `DELETE /:apiPath/:id` | **Branch-owned** for `leads`, `campaigns`, `campaignassignments`, `deals`, `contacts`; **Org-wide** for master/settings modules (`bankmasters`, `bankingpartners`, `products`, `departments`) and `/campaigns/statuses`. |
| `dashboardRoutes.ts` | `/api/v1/dashboard` | `GET/PUT /layout`, `GET /metrics`, `GET /today-followups/export` | **Branch-scoped** for metrics & follow-ups (consolidated or branch-filtered for Main Admin; locked to own branch for Branch Admin & Employees). |
| `reportRoutes.ts` | `/api/v1/reports` | `GET /campaign-matrix`, `/campaign-matrix/export-leads`, `/funnel-analytics`, `/telecaller-performance`, `/lead-reports`, `/`, `/:id/run`; `POST /`, `DELETE /:id` | **Branch-scoped** (all analytics endpoints MUST enforce branch scope server-side). |
| `documentRoutes.ts` | `/api/v1/documents` | `POST /upload`, `GET /`, `PUT /:id`, `DELETE /:id` | **Branch-owned** (inherits parent lead/record's `branchId` + uploader's `branchId`). |
| `auditRoutes.ts` | `/api/v1/audit` | `GET /` | **Branch-scoped** (`branchId` recorded on every log; Main Admin sees all, Branch Admin sees own branch). |
| `searchRoutes.ts` | `/api/v1/search` | `GET /` | **Branch-scoped** (searches `leads`, `deals`, `campaigns` strictly inside caller's branch scope). |
| `notificationRoutes.ts` | `/api/v1/notifications` | `GET /`, `/unread-count`, `POST /test`, `PUT /:id/read`, `/read-all`, `DELETE /clear-all` | **User-owned** (already scoped by `organizationId` + `userId`). |
| `workflowRoutes.ts` | `/api/v1/workflows` | `GET /`, `POST /`, `PUT /:id`, `DELETE /:id` | **Org-wide** (with optional future `branchId` nullable filter for branch-specific automation). |

---

## 4. Backend Services & Utilities Map

- `backend/src/config/postgres.ts` + `db.ts`: Connection pool (`max=15`, `statement_timeout=25s`, `max_parallel_workers_per_gather=0`), schema bootstrap (`initPostgresSchema`), background concurrent index builder (`ensurePerformanceIndexes`).
- `backend/src/models/PgModel.ts`: Translates Mongoose-like filter objects (`$or`, `$and`, `$in`, `$nin`, `$regex`, `$commaRegex`, `$nonEmpty`, dotted JSONB paths like `data.status` and `lower(trim(data.assignedTo))`) into parameterized PostgreSQL queries.
- `backend/src/utils/hierarchy.ts`: `HierarchyService` resolves reporting-manager trees (`users.reporting_manager`) into `VisibilityScope { isSuper, allowedUserIds, tokenArray }` and builds SQL / `PgModel` predicates. **Key architecture fit**: `HierarchyService` is the exact central choke point to extend with `branchId` and role-tier (`MAIN_ADMIN` / `BRANCH_ADMIN` / `EMPLOYEE`) scoping!
- `backend/src/utils/cache.ts`: `serverCache` (in-memory LRU, 2500 max keys, single-flight `getOrSet`, 15s report invalidation throttle). All report/dashboard/campaign/lead cache keys **must** include `branchScopeKey` in multi-branch mode to prevent cross-branch cache poisoning.
- `backend/src/services/workflowEngine.ts`, `reportBuilder.ts`, `formulaEvaluator.ts`: Dynamic automation, custom report builder, and formula calculations.
- `backend/src/utils/leadStatusHelper.ts`: `getRealLeadStatuses`, `getRealLeadStatusesLower`, `RAW_CAMPAIGN_DISPOSITIONS`.
