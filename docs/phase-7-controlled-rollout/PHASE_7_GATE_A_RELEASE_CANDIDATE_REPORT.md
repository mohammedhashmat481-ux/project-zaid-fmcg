# PHASE 7 — MANDATORY STOP GATE A: RELEASE CANDIDATE REPORT
## Consolidated Pre-Release Verification (Parts 1–5 Complete)

**Project:** Nova Lead Nexa / inkCRM (`https://novaleadnexa.in`)  
**Current Production Baseline:** `adcd67754c543a6e9cb0134f5cda786797b5575b` (Phase 1 & 1.1 security release — live & verified)  
**Local Branch & HEAD:** `main` @ `adcd67754c543a6e9cb0134f5cda786797b5575b` (all Phase 2–6 work local & uncommitted)  
**Gate A Status:** **READY FOR OWNER APPROVAL TO EXECUTE PART 6 (CONSOLIDATED GIT COMMIT & PUSH)**

---

## 1. Release Candidate Evidence Summary

| Check | Status | Verified Evidence |
|---|---|---|
| **Part 1 — Complete Local Source & Secret Audit** | **PASS** | `38` modified source files + `13` new source/SQL/test files + `58` doc reports = `109` approved files; `31` generated `backend/dist/*.js` files excluded; `0` secrets found ([PHASE_7_FINAL_SOURCE_REVIEW.md](PHASE_7_FINAL_SOURCE_REVIEW.md)) |
| **Part 2 — Full Local Builds & All 9 Test Suites** | **PASS** | `BE=0`, `FE=0` (`3055` modules, `21.55s`), **`101 / 101` assertions passed (`0` failures)** across P1 (`13`), P2 (`11`), P3 (`9`), P4 (`9`), P5 (`7`), P6-Sec (`9`), P6-Scale (`9`), Workflow (`13`), Performance (`21`) ([PHASE_7_COMPLETE_TEST_RESULTS.md](PHASE_7_COMPLETE_TEST_RESULTS.md)) |
| **Part 3 — PostgreSQL 18 Migration Readiness** | **PASS** | 100% additive & idempotent; `SET ROLE appuser` ownership rule and zero-write-blocking `CONCURRENTLY` index procedure prepared for `441k`/`860k` tables; zero disruption to single-branch legacy users before Main Branch setup ([PHASE_7_DATABASE_MIGRATION_READINESS.md](PHASE_7_DATABASE_MIGRATION_READINESS.md)) |
| **Part 4 — Backup & Rollback Readiness** | **PASS** | Gate 3 backup (`83M`, `SHA-256 OK`) & Gate 4 restore drill (`93s`, `exit 0`) verified; fresh pre-Phase-7 backup & 3-level rollback procedure ready ([PHASE_7_BACKUP_AND_ROLLBACK_REPORT.md](PHASE_7_BACKUP_AND_ROLLBACK_REPORT.md)) |
| **Security Findings Summary** | **PASS** | All Phase 1 fixes preserved + all 6 Phase 6 defects fixed (deactivated-user JWT revocation, multi-branch `requireAdmin`, `FOR UPDATE` branch-cap & Main-Admin-transfer locks, atomic cross-branch transfer with history/document propagation, 34× Leads pagination index upgrade) |

---

## 2. Deployment Risks & Mitigations

1. **Table Ownership Mismatch (`appuser` vs `postgres`):** Mitigated by executing the migration with `SET ROLE appuser;` (and verifying `pg_tables.tableowner = 'appuser'` for `branches`).
2. **Write Locks on `custom_records` (`441k`) and `activities` (`860k`) During Index Creation:** Mitigated by creating the 5 large-table indexes via `CREATE INDEX CONCURRENTLY IF NOT EXISTS` before running the idempotent migration check.
3. **Unintended Immediate Lockout of Existing Users:** Mitigated architecturally — because `branches` starts with `0` rows and `organizations.main_admin_user_id` starts `NULL`, existing admins, Team Leads, and telecallers continue working identically until the owner explicitly designates the Main Admin, creates the Main Branch, and assigns existing users/records.
4. **VPS Dirty Tracked Build Artifacts (`frontend/dist/index.html`, legacy `backend/dist/utils/*.js`):** None of the `109` approved release files touch `backend/dist/` or `frontend/dist/`, guaranteeing a clean non-destructive `git pull --ff-only origin main` while preserving `backend/.env.backup` and `backend/src/app.ts.backup`.
5. **Production Load Profile Above 10 Branches:** Local benchmarks verified up to `100` branches / `50,000` leads on PGlite; native PostgreSQL 18 query plans will be monitored post-deployment, and initial branch limit remains `10` (configurable).

---

## 3. Exact Proposed Git Operations (Part 6 — Pending Explicit Gate A Approval)

1. Stage **only** the exact `109` approved files (25 modified backend `src`, 11 new backend `src`/`sql`/`tests`, 13 modified frontend `src`, 2 new frontend `src`, and the 58 Phase 1.4–7 docs — strictly **excluding** all `31` `backend/dist/**/*.js` files).
2. Inspect `git diff --cached --stat` and run a final staged secret scan.
3. Create **one consolidated release commit** on `main`:
   - Proposed commit message:
     `Phase 2-6: Multi-branch CRM architecture, branch isolation, calling/reporting, UI integration, security & scalability hardening`
4. Push via standard fast-forward `git push origin main` (no force push) and verify `origin/main` SHA matches local `HEAD`.
5. **STOP AT MANDATORY STOP GATE B** — do NOT deploy to VPS until separate explicit Gate B production deployment approval is given.

---

## 4. Exact Proposed Production Operations (Part 7 — Pending Separate Gate B Approval)

*(Listed for full transparency; will NOT execute during Part 6)*:
1. Verify VPS health (`pm2 list`, `pg_isready`, `/ready`, `/health`, `df -h /`, unrelated apps healthy).
2. Create and verify a fresh timestamped `appdb` backup (`pg_dump -Fc -Z 6`, `chmod 600`, `pg_restore --list`, `sha256sum -c`).
3. Non-destructive `git pull --ff-only origin main` on `/home/deploy/project-zaid-fmcg` verifying exact release commit SHA and preservation of `backend/.env.backup` & `backend/src/app.ts.backup`.
4. Run PostgreSQL migration as `appuser` (`SET ROLE appuser`) with `CREATE INDEX CONCURRENTLY IF NOT EXISTS` for large tables + idempotent verification of `2027-01-01_phase2_multi_branch_foundation.sql` + verify `0` invalid indexes and `tableowner = 'appuser'`.
5. Build backend (`cd backend && npm run build`) and frontend (`cd frontend && npm run build`).
6. Restart **only** `inkcrm-backend` (`pm2 restart inkcrm-backend`; zero restarts of PostgreSQL, Nginx, or other PM2/Docker apps).
7. Verify `/ready`, `/health`, `https://novaleadnexa.in`, backend logs, security smoke tests, and proceed to Part 8 Browser UAT & Part 9 Post-Deployment Verification.

---

## 5. Mandatory Stop Gate A

- **Git Commit / Push:** NOT EXECUTED.
- **Production VPS / Database / PM2 / Nginx:** UNTOUCHED.
- **Awaiting explicit owner approval** to execute **Part 6 (Consolidated Git Commit & Push)** only (after which we will STOP again at **Mandatory Stop Gate B** before any production deployment).
