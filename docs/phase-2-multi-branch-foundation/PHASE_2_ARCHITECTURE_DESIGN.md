# PHASE 2 — MULTI-BRANCH ARCHITECTURE DESIGN

**Project:** NovaLeadNexa / inkCRM (`https://novaleadnexa.in`)  
**Repository:** `project-zaid-fmcg` (local workspace `d:\project zaid\inkcrm bank`)  
**Git Baseline:** `main` @ `adcd67754c543a6e9cb0134f5cda786797b5575b`  
**Phase Status:** Local Development Complete — Pending Owner Review & Approval  

---

## 1. Architectural Principle: Extend, Never Rebuild

Phase 2 extends the **existing** NovaLeadNexa CRM in-place so all branches share:
- The same React + Vite + TypeScript frontend (`frontend/`).
- The same Node.js + Express + TypeScript backend (`backend/`).
- The same PostgreSQL 18 database (`appdb` in production; isolated PGlite in local dev/tests) via the existing `PgModel.ts` + `queryPg` data layer (**zero Prisma introduced**, zero database rewrite).
- The same Dashboard (`frontend/src/pages/Dashboard.tsx`), Sidebar shell, Modules, Workflows, and Reporting engine.

No separate branch applications, duplicate modules, or Dashboard redesigns were introduced.

---

## 2. Multi-Branch Domain Model

```
Organization (1)
 ├── max_branches (INT, default 10, configurable up to 1000 via API — never hardcoded)
 ├── main_admin_user_id (VARCHAR(64), explicitly designated single active MAIN_ADMIN)
 ├── Organization-Wide Metadata (shared across branches)
 │    ├── roles, module_definitions, statuses, workflows, report_definitions
 │    └── master modules (bankmasters, bankingpartners, departments, products)
 └── Branches (1..N; exactly 1 Main Branch enforced by DB partial unique index)
      ├── Main Branch (is_main_branch = TRUE, cannot be deactivated/deleted)
      ├── Branch 2 .. Branch N (is_main_branch = FALSE, soft-deactivatable when empty)
      ├── Branch Admin (users.branch_role = 'BRANCH_ADMIN', users.branch_id = <branch>)
      ├── Employees / Team Leads (users.branch_role = 'EMPLOYEE', users.branch_id = <branch>)
      └── Branch-Owned Operational Records (branch_id VARCHAR(64) NULL)
           ├── custom_records (leads, campaign contacts, assignments)
           ├── activities (record timeline)
           ├── documents (attachments + /uploads/* files)
           ├── audit_logs (branch-attributed security & transfer trail)
           └── notifications
```

---

## 3. Backward Compatibility for Existing Single-Branch Organizations

Existing organizations with `0` rows in `branches` and `organizations.main_admin_user_id IS NULL` continue operating seamlessly:
- Existing organization administrators retain org-wide access (`canAccessAllBranches = true`) until the owner explicitly designates a Main Admin and creates the Main Branch.
- Once `main_admin_user_id` is explicitly designated (or branches are enabled), strict multi-branch governance takes effect automatically.
- Existing `custom_records`, `activities`, `documents`, `audit_logs`, and `notifications` keep `branch_id = NULL` until the Main Admin explicitly runs `POST /api/v1/branches/assign-existing-records`. No heuristic guessing or automatic bulk mutation occurs on startup.

---

## 4. Scalability Toward 50–100+ Branches

| Dimension | Design Mechanism | Notes |
|---|---|---|
| Branch Limit | `organizations.max_branches` column (default `10`, API-configurable `1..1000`) | Zero hardcoded limits in backend or frontend |
| Query Indexing | Composite `(organization_id, branch_id, ...)` indexes on all 5 operational tables + `users` | Supports indexed lookups across 10–100+ branches |
| Cache Isolation | Branch ID embedded in cache keys (`dashboard`, `leads`, `campaign-matrix`, `lead-reports`, `branch:ctx`) | Prevents cross-branch cache poisoning |
| Single-Node Caution | Verified locally against isolated PGlite; production 50–100 branch load testing is **NOT YET VERIFIED** | Dedicated load testing and production PgBouncer/Redis evaluation belong to a later scale phase |
