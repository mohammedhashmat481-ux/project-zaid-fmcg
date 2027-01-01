# PHASE 6 — ROLE & PERMISSION TEST REPORT
## Main Admin, Branch Admin, Team Lead & Employee Enforcement Matrix

**Test Suites:** `phase6SecurityGovernanceConcurrency.test.ts` (Tests 1, 4, 7, 8), `phase5UiBranchIntegration.test.ts` (Tests 1–6), `phase3BranchAwareOperations.test.ts` (Tests 1, 5), `phase1SecuritySafety.test.ts` (Tests 2, 3, 4, 13)  
**Status:** **PASS — ZERO PRIVILEGE ESCALATION PATHS REMAIN**

---

## 1. Role Tier Authorization Matrix (Multi-Branch Mode Active)

| Capability / Endpoint | Designated Main Admin | Branch Admin (even w/ `'Admin'` role name) | Team Lead | Telecaller / Employee | Unassigned User (Multi-Branch Active) |
|---|---|---|---|---|---|
| **Designate / Transfer Main Admin** | Allowed (200, atomic) | **403 Blocked** | **403 Blocked** | **403 Blocked** | **403 Blocked** |
| **Create / Edit / Deactivate / Limit Branches** | Allowed (200/201) | **403 Blocked** | **403 Blocked** | **403 Blocked** | **403 Blocked** |
| **Org-Wide Roles (`POST/PUT/DELETE /auth/roles`)** | Allowed (200/201) | **403 Blocked** *(Hardened in Phase 6)* | **403 Blocked** | **403 Blocked** | **403 Blocked** |
| **Org Branding / Statuses / Modules / Workflows (`requireAdmin`)** | Allowed (200/201) | **403 Blocked** *(Hardened in Phase 6)* | **403 Blocked** | **403 Blocked** | **403 Blocked** |
| **View All Branches / Branch Comparison Report** | Allowed (200) | **403 Blocked** | **403 Blocked** | **403 Blocked** | **403 Blocked** |
| **Switch Header Branch Selector (`?branchId=`)** | Allowed for active org branches | **403 Blocked** (locked to own branch) | **403 Blocked** | **403 Blocked** | **403 Blocked** |
| **Cross-Branch Lead Transfer (`POST /records/transfer/leads`)** | Allowed (200, atomic + audited) | **403 Blocked** (own-branch transfers only) | **403 Blocked** | **403 Blocked** | **403 Blocked** |
| **Own-Branch CRM Operations (Dashboard, Leads, Campaigns, Reports)** | Allowed org-wide or per-branch | Allowed strictly within own branch | Allowed for self + in-branch subordinates | Allowed per existing RBAC within own branch | **403 Default-Deny** |
| **Team Lead Campaign Bulk-Assign** | Allowed org-wide | Allowed within own branch | Allowed for in-branch subordinates only | **403 Blocked** | **403 Blocked** |
| **Self-Escalation (`roleId`, `branchRole`, `branchId`, `skipLocation`, `isActive`)** | N/A | **403 Blocked** | **403 Blocked** | **403 Blocked** | **403 Blocked** |

---

## 2. Phase 6 Hardening Detail (`backend/src/middleware/authorization.ts`)

Prior to Phase 6, `requireAdmin` checked only `isAdminRoleName(role.name)`. Phase 6 Test 4 deliberately assigned a Branch Admin a legacy RBAC role named `'Admin'` and proved they could call `POST /api/v1/auth/roles` (`201 Created`).
- **Hardening Applied:** `requireAdmin` now inspects `users.branch_role`, `organizations.main_admin_user_id`, and `Branch.countDocuments({ organizationId })`. Whenever multi-branch governance is active (`mainAdminUserId` set or `branchCount > 0`), ONLY the explicitly designated `MAIN_ADMIN` passes `requireAdmin`.
- **Single-Branch Backward Compatibility:** When an organization has `0` branches and `main_admin_user_id IS NULL` (pre-multi-branch organizations and Phase 1 tests), `requireAdmin` preserves exact existing `isRequesterAdmin` behavior — verified by **13 / 13 PASS** in `phase1SecuritySafety.test.js`.

---

## 3. Team Lead Hierarchy & Branch Reassignment Verification

- **Cross-Branch Team Lead Guard (Phase 3 Test 5):** Assigning a reporting manager from another branch is blocked (`403`/`400`), while in-branch Team Lead visibility (Phase 5 Test 5) and in-branch campaign bulk assignment (Phase 2 Test 9, Phase 1 Test 13) remain 100% functional.
- **Immediate Permission/Branch Cache Eviction (Phase 6 Test 8):** Reassigning `empB` from Branch B to Branch A via `PUT /api/v1/branches/:branchAId/employees` immediately updated `/branches/context` to Branch A and immediately blocked `empB` (`403`) from querying their former Branch B.
