# PHASE 2 — SECURITY & ISOLATION TEST REPORT

**Test Suite:** `backend/src/tests/phase2MultiBranch.test.ts` (compiled `dist/tests/phase2MultiBranch.test.js`)  
**Execution Environment:** Isolated local PGlite inside `%TEMP%\inkcrm_phase2_multibranch_test_*` (zero production DB connection)  
**Overall Result:** **11 / 11 PASSED, 0 FAILED (`EXIT=0`)**

---

## Automated Security & Isolation Matrix

| # | Test Scenario | Verified Assertions | Status |
|---|---|---|---|
| 1 | Explicit Main Admin designation & single active Main Admin invariant (API + DB) | `mainAdminUserId` starts `null`; explicit designation returns `200`; `POST /auth/users` with `branchRole: 'MAIN_ADMIN'` rejected (`403`); `PUT /auth/users/:id` elevating `branchRole: 'MAIN_ADMIN'` rejected (`403`); direct SQL `UPDATE` rejected by `uq_users_one_main_admin_per_org`; non-designated Super Admin hijack rejected (`403`); atomic transfer leaves `COUNT(*) = 1`; deleting Main Admin rejected (`400`) | **PASS** |
| 2 | Main Branch creation, unique Main Branch constraint & safe deactivation rules | Main Branch created (`201`, `isMainBranch=true`); second Main Branch rejected (`409`); deactivating Main Branch rejected (`400`); destructive `DELETE /branches/:id` rejected (`405`) | **PASS** |
| 3 | Configurable branch limit enforcement (server-side non-bypassable & scalable to 50+) | Default limit `10`; lowering to `3` blocks 4th branch (`409`); lowering below active count rejected (`400`); raising to `50` allows 4th branch (`201`); soft-deactivation works (`200`) | **PASS** |
| 4 | Branch Admin & employee assignment + unauthorized branch management blocked | BA1->Main, BA2->Branch 2, TL1+Emp1->Main, Emp2->Branch 2; BA1 & Emp1 creating branches rejected (`403`); BA1 changing limit rejected (`403`); BA1 `GET /branches` returns only Main Branch; BA1 `GET /branches/:branch2Id` rejected (`403`); `/auth/me` returns exact `branchContext` | **PASS** |
| 5 | Lead branch data isolation & spoofed client `branchId` blocking | Emp1 spoofed `branchId: branch2Id` on `POST /records/leads` rejected (`403`); leads stamped server-side; BA1 sees only Main Branch leads; BA1 `?branchId=branch2Id` rejected (`403`); BA1 `GET/PUT/DELETE` on Branch 2 lead rejected (`404`); BA1 moving lead `branchId` rejected (`403`); BA2 sees only Branch 2 leads; Main Admin sees all + filters accurately by `?branchId=` | **PASS** |
| 6 | User management branch containment & self-escalation blocking | BA1 `GET /auth/users` lists only Main Branch; `?branchId=branch2Id` rejected (`403`); BA1 `POST /auth/users` locked to own branch; cross-branch create (`403`), Super Admin role assignment (`403`), editing/deleting Branch 2 user (`403`), and employee self-changing `branchId`/`branchRole` (`403`) all blocked | **PASS** |
| 7 | Document API and `/uploads/*` branch isolation | Main Admin & BA2 download Branch 2 doc (`200`); BA1 & Emp1 blocked on `/api/v1/documents/:id/download` (`403`) and `/uploads/<file>` (`403`) | **PASS** |
| 8 | Dashboard & Reports branch isolation + Main Admin consolidated & per-branch views | Main Admin consolidated dashboard (`3` leads) & per-branch `?branchId=branch2Id` (`1` lead); BA1 (`1`), BA2 (`1`); BA1 cross-branch queries rejected (`403`) across `/dashboard/metrics`, `/reports/lead-reports`, `/reports/campaign-matrix`, `/reports/funnel-analytics`, `/reports/telecaller-performance` | **PASS** |
| 9 | Cross-branch transfer authorization & auditing + Team Lead bulk-assign | TL1 in-branch bulk-assign to Emp1 succeeds (`201`); TL1 cross-branch bulk-assign to Emp2 rejected (`403`); BA1 cross-branch transfer rejected (`403`); Main Admin cross-branch transfer succeeds (`200`), updates `branch_id`, and logs `leads.cross_branch_transfer` in `audit_logs` | **PASS** |
| 10 | Cross-organization branch isolation & explicit unassigned legacy assignment | Org B Admin blocked from Org A branches (`404`/`403`); legacy lead stays `branchId=null` until Main Admin runs `POST /branches/assign-existing-records` (`200`, `updatedRecords=2`) | **PASS** |
| 11 | SQL migration forward, rollback, data preservation & idempotent re-apply | Forward SQL applied twice cleanly (`idempotent`); existing org/user/lead preserved untouched; rollback removes Phase 2 objects with `0` data loss; re-apply succeeds cleanly | **PASS** |

---

## Phase 1 Security Baseline Suite (Re-Run After Phase 2)

- `node dist/tests/phase1SecuritySafety.test.js`: **13 / 13 PASSED, 0 FAILED (`EXIT=0`)**
  - Confirms all Phase 1 & Phase 1.1 security remediations (demo seeding, role management, user privilege escalation, cross-tenant IDOR, lead transfers, report exports, password sanitization, fail-closed identity, production PGlite guard, `backup.sh` safety, Team Lead granular bulk-assign) remain 100% intact.
