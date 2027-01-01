# NovaLeadNexa / inkCRM — Phase 1 Regression Test Report

**Purpose:** Confirm that Phase 1 security and production-safety fixes preserve all existing legitimate CRM workflows (workflows, performance/concurrency, Daily/Monthly/Annual reports, Today's Follow-ups report, My Campaigns Mine/Team/All views, and frontend/backend compilation) without weakening or removing any existing tests.

---

## 1. Regression Suite Summary

| Suite | Scope | Passed | Failed | Overall Status |
| :--- | :--- | :---: | :---: | :---: |
| [`backend/src/tests/phase1SecuritySafety.test.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/tests/phase1SecuritySafety.test.ts) | All 12 Phase 1 security & production-safety scenarios | 12 | 0 | **PASS** |
| [`backend/src/tests/workflowEngine.test.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/tests/workflowEngine.test.ts) | WorkflowEngine triggers, PgModel dotted-key queries, `$in`/`$nin`/`$exists` | 13 | 0 | **PASS** |
| [`backend/src/tests/performanceAndSafety.test.ts`](file:///d:/project%20zaid/inkcrm%20bank/backend/src/tests/performanceAndSafety.test.ts) | Transactions, pool integrity, bulk insert/updateMany, hierarchy isolation, My Campaigns SQL agg, LRU cache, 100 concurrent VUs | 21 | 0 | **PASS** |
| `verify_daily_monthly_annual.js` (scratch) | Daily, Monthly, Annual campaign matrix reports + Lead Reports + 20 `.xlsx` exports + cross-period reconciliation | All (Suites A, B, C) | 0 | **PASS** |
| `verify_followup_user_report.js` (scratch) | Dashboard Today's Follow-ups user-wise summary report (`User C: 80, User A: 40, User B: 5, Total: 125`) | All | 0 | **PASS** |
| `verify_mycamp_scope_status.js` (scratch) | My Campaigns Mine/Team/All counts, details, normalization, export (Cases 1–5); Case 6 called `POST /campaigns/bulk-assign` as non-admin `Team Lead` | 5 | 1 (Expected security block: `403`) | **PASS (Expected 403 on Case 6)** |

---

## 2. Explanation of `verify_mycamp_scope_status.js` Case 6 (`403`)

- Cases 1–5 verified all legitimate non-admin My Campaign workflows (`GET /campaigns/my-campaigns`, `GET /campaigns/my-campaigns/details/:campaign?ownerScope=mine|team|all`, status normalization `'New' -> 'Yet To Call'`, and scoped export) — **5/5 PASSED**.
- Case 6 intentionally invoked `POST /api/v1/records/campaigns/bulk-assign` using a non-admin `Team Lead` token (`menus: []`). Previously that succeeded only because `bulk-assign` lacked authorization. Under Phase 1 Issue 5, `POST /campaigns/bulk-assign` enforces `requireAdmin` and returned **`403 Forbidden`**, confirming the security fix works as intended.
- No existing test was modified or weakened.

---

## 3. Legitimate Workflows Preserved & Verified

1. **Login & Public Organization Branding:**
   - Unauthenticated access to organization `logo_url`, `favicon_url`, and `login_bg_url` via `/uploads/*` continues to return `200 OK` (verified in Test #5).
   - Authenticated users download lead/KYC attachments seamlessly via `GET /api/v1/documents/:id/download` using [`openAuthenticatedDocument`](file:///d:/project%20zaid/inkcrm%20bank/frontend/src/utils/documentDownload.ts) across `Dashboard.tsx`, `ModuleView.tsx`, `MyCampaign.tsx`, and `RecordForm.tsx`.
2. **User Management (`UsersManagement.tsx`):**
   - Admins create new users directly via `POST /api/v1/auth/users` (instead of `/auth/register`) and can reset passwords without ever seeing or storing `plainPassword`.
   - Non-admin users can still update their own `firstName`/`lastName`/`password` without modifying `roleId` or security flags.
3. **Lead Transfers:**
   - Organization Admins continue to view `/transfer/lead-counts` and execute same-organization lead transfers with full `AuditLog` tracking and cache invalidation.
4. **Reporting & Exports:**
   - Organization Admins and users with explicit report menu permissions retain full access to Daily, Monthly, Annual, Funnel, Telecaller Performance, and Lead Report exports with 100% numeric reconciliation (`Daily <= Monthly <= Annual <= All-Time`).
   - Non-admin users remain scoped strictly to themselves and their reporting subordinates.
5. **Local Development Workflow:**
   - Local `NODE_ENV=development` / `NODE_ENV=test` runs continue to use local PGlite seamlessly when `DATABASE_URL` is unset.
