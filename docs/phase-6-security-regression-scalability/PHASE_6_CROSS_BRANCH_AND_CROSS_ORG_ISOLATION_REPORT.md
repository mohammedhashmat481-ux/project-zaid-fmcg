# PHASE 6 — CROSS-BRANCH & CROSS-ORGANIZATION ISOLATION REPORT
## Bidirectional Module Isolation Verification Matrix

**Test Suites:** `phase6SecurityGovernanceConcurrency.test.ts` (Tests 2, 3, 7, 8), `phase4CallingReporting.test.ts` (Tests 1–8), `phase3BranchAwareOperations.test.ts` (Tests 1–8), `phase2MultiBranch.test.ts` (Tests 5–10)  
**Status:** **PASS — ZERO CROSS-BRANCH OR CROSS-ORGANIZATION LEAKS**

---

## 1. Bidirectional Cross-Branch Isolation Matrix (Org A: Branch A ↔ Branch B)

All 20 bidirectional probes in Phase 6 Test 2 passed strictly in both directions (`Branch A → Branch B` and `Branch B → Branch A`):

| CRM Module / Endpoint | Branch A → Branch B Probe | Branch B → Branch A Probe | Enforced Result |
|---|---|---|---|
| **Leads (GET by ID)** | `GET /api/v1/records/leads/:leadBId` | `GET /api/v1/records/leads/:leadAId` | **403 / 404 Blocked** |
| **Leads (PUT by ID)** | `PUT /api/v1/records/leads/:leadBId` | `PUT /api/v1/records/leads/:leadAId` | **403 / 404 Blocked** |
| **Leads (DELETE by ID)** | `DELETE /api/v1/records/leads/:leadBId` | — (also covered in Phase 2 Test 5) | **403 / 404 Blocked** |
| **Lead Activities** | `GET /api/v1/records/leads/:leadBId/activities` | Covered in Phase 4 Test 1 | **403 / 404 Blocked** |
| **Custom Module (`deals`)** | `GET /api/v1/records/deals/:dealBId` | `GET /api/v1/records/deals/:dealAId` | **403 / 404 Blocked** |
| **Campaigns** | `GET /api/v1/records/campaigns/:campBId` | Covered in Phase 3 Test 3 | **403 / 404 Blocked** |
| **Documents Download** | `GET /api/v1/documents/:docBId/download` | Covered in Phase 3 Test 6 | **403 / 404 Blocked** |
| **Direct `/uploads/*`** | `GET /uploads/<docBFile>` | `GET /uploads/<docAFile>` | **403 Forbidden** |
| **Users Management** | `PUT /api/v1/auth/users/:empBId` | Covered in Phase 2 Test 6 | **403 Forbidden** |
| **Global Search** | `GET /api/v1/search?q=LeadBetaSecret` | `GET /api/v1/search?q=LeadAlphaSecret` | **200 with 0 cross-branch rows** |
| **Notifications** | `PUT /api/v1/notifications/:notifBId/read` | Covered in Phase 3 Test 7 | **403 / 404 Blocked** |
| **Dashboard Metrics (`?branchId=`)** | Covered in Phase 5 Test 4 | `GET /api/v1/dashboard/metrics?branchId=A` | **403 Forbidden** |
| **Today's Follow-ups Export** | Covered in Phase 4 Test 2 | `GET /api/v1/dashboard/today-followups/export?branchId=A` | **403 Forbidden** |
| **Audit Logs (`?branchId=`)** | Covered in Phase 3 Test 8 | `GET /api/v1/audit?branchId=A` | **403 Forbidden** |
| **Saved Report Execution** | `GET /api/v1/reports/:repId/run?branchId=B` | Covered in Phase 3 Test 8 | **403 Forbidden** |
| **Branch Comparison** | `GET /api/v1/reports/branch-comparison` | Covered in Phase 4 Test 7 | **403 Forbidden** |

---

## 2. Cross-Organization Isolation Matrix (Org A Main Admin → Org B)

Tested using **Org A's highest-privileged account (Designated Main Admin)** targeting Org B resources (Phase 6 Test 3 — all 10 probes blocked):

| # | Cross-Organization Probe (Org A Main Admin → Org B) | Result |
|---|---|---|
| 1 | `GET /api/v1/records/leads/:leadOrgBId` | **404 / 403 Blocked** |
| 2 | `GET /api/v1/branches/:branchOrgBId` | **404 / 403 Blocked** |
| 3 | `GET /api/v1/dashboard/metrics?branchId=:branchOrgBId` | **404 / 403 Blocked** |
| 4 | `PUT /api/v1/auth/users/:mainAdminBId` | **404 / 403 Blocked** |
| 5 | `GET /api/v1/documents/:docOrgBId/download` | **404 / 403 Blocked** |
| 6 | `GET /uploads/<docOrgBFile>` | **404 / 403 Blocked** |
| 7 | `PUT /api/v1/notifications/:notifOrgBId/read` | **404 / 403 Blocked** |
| 8 | `GET /api/v1/reports/:savedRepBId/run` | **404 / 403 Blocked** |
| 9 | `PUT /api/v1/tenants/branding` with `x-tenant-id: orgBId` | **403 Forbidden** |
| 10 | `POST /api/v1/records/transfer/leads` (`empA → mainAdminB`) | **403 Forbidden** |

---

## 3. Org-Wide Master Tables vs. Branch-Owned Tables (No Blind `branch_id` Assumption)

Verified across Phase 3 Test 4 & Phase 6 Tests 2–3:
- **Branch-owned tables:** `custom_records` (Leads, Campaigns, Deals, Campaign Assignments), `activities`, `documents`, `audit_logs`, `notifications`, `users` (`branch_id` + `branch_role`).
- **Organization-wide configuration & master tables (tenant-scoped by `organization_id`, not branch-partitioned):** `organizations`, `roles`, `module_definitions`, `statuses`, `workflows`, `report_definitions`, and org-wide master records (`departments`, `products`, `bankmasters`, `bankingpartners`).
- All org-wide master modules remain accessible across branches within the same organization while remaining strictly isolated across organizations.
