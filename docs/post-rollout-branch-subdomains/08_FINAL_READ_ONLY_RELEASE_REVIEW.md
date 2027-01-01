# 08 — FINAL READ-ONLY RELEASE REVIEW REPORT
## Step 1: Pre-Release Audit for Nova Lead Nexa Branch Subdomains + Free Wildcard SSL

**Project:** Nova Lead Nexa Multi-Branch CRM (`https://novaleadnexa.in`)  
**Audited Git Baseline:** `main` @ `1836197b42074a804a3f2d1480f98751130c2de0`  
**Review Mode:** **STRICTLY READ-ONLY** (zero code edits, zero new backups, zero Git commits/pushes, zero VPS/DB/Nginx/SSL/PM2 changes)  
**Final Recommendation:** **GO (WITH 2 PROCEDURAL NOTES APPLIED AT DEPLOY TIME — ZERO CODE BLOCKERS)**

---

## 1. Git Diff, Staging Scope & Secret Hygiene Audit

| Audit Check | Verified Result |
|---|---|
| Local Git Branch & HEAD | `main` @ `1836197b42074a804a3f2d1480f98751130c2de0` (unchanged) |
| Modified Source Files (`git diff --stat`) | **`11` files (`+518 / -43` lines):** `app.ts`, `postgres.ts`, `authMiddleware.ts`, `branchScope.ts`, `tenantMiddleware.ts`, `Branch.ts`, `authRoutes.ts`, `branchRoutes.ts`, `BranchManagement.tsx`, `Login.tsx`, `branchStore.ts` |
| New Enhancement Source / SQL / Test Files | **`4` files:** `2027-01-01_post_rollout_branch_subdomains.sql`, `2027-01-01_post_rollout_branch_subdomains_rollback.sql`, `backend/src/utils/branchHost.ts`, `backend/src/tests/postRolloutBranchSubdomains.test.ts` |
| Documentation Files Ready | `7` enhancement deliverables in `docs/post-rollout-branch-subdomains/` (+ this review report) and `5` Phase 7 completion reports in `docs/phase-7-controlled-rollout/` |
| Excluded Generated Files | **`32` modified `backend/dist/**/*.js` files** — MUST be explicitly excluded when staging (never use `git add .`) |
| Secret & Credential Scan | **PASS (`0` secrets found)** across full source diff, new `.ts`/`.sql` files, and all 7 docs (only file path `/etc/lego/certificates/novaleadnexa.in.key` mentioned in runbook; zero tokens, passwords, or DB URIs) |
| Production-Specific Hardcoding Check | `PRIMARY_APP_DOMAIN` is env-configurable (defaults cleanly to `novaleadnexa.in`); `NODE_ENV !== 'production'` gates local `.localhost`/`.lvh.me` convenience only |

---

## 2. Verification of All 11 Review Areas

| # | Area Reviewed | Status | Findings |
|---:|---|---|---|
| 1 | **Database Migration & Rollback** | **PASS (with command correction below)** | `branches.subdomain VARCHAR(63)` is nullable, additive, idempotent; `uq_branches_subdomain` partial unique index prevents cross-branch/cross-org collisions while allowing multiple `NULL`s; rollback drops only `subdomain` + 2 indexes with `0` data loss. Zero lock impact on `custom_records`/`activities`. |
| 2 | **Hostname Validation & Trusted Proxy** | **PASS** | `app.set('trust proxy', 'loopback')` trusts local Nginx only; `parseTrustedRequestHost()` validates strict RFC 1123 syntax, rejects `@`/`..`/whitespace/multi-level/external hosts (`400`), and **never** allows client `X-Forwarded-Host` to override `Host`. |
| 3 | **Main Admin Access Policy** | **PASS** | Designated Main Admin is allowed on `novaleadnexa.in`, `www.novaleadnexa.in`, and all active org branch subdomains; retains full switching (`All Branches` & individual branches); blocked (`403`) on other organizations' subdomains and disabled/unknown portals. |
| 4 | **Branch Admin & Employee Restrictions** | **PASS** | Strictly locked to assigned branch subdomain on both login & API; blocked (`403`) on other branch URLs and blocked (`403` with `expectedUrl`) on `novaleadnexa.in` for non-Main-Branch users with a configured subdomain; Main Branch users remain allowed on `novaleadnexa.in`. |
| 5 | **Login & JWT Hostname Enforcement** | **PASS** | Enforced in `POST /api/v1/auth/login` (pre-auth for unknown/disabled/invalid host; post-password for branch/org match) AND in `authenticate` middleware on **every** protected API route. *(See Low-Severity Observations #2–#3 below.)* |
| 6 | **CORS & CSP** | **PASS** | Helmet `connectSrc` includes `https://*.novaleadnexa.in`; CORS tightened from loose `.includes('novaleadnexa.in')` to strict regex `/^https?:\/\/([a-z0-9-]+\.)?novaleadnexa\.in(:\d+)?$/i`. |
| 7 | **Branch Management & Login UI** | **PASS** | `BranchManagement.tsx` adds optional Subdomain field, live debounced `/branches/check-subdomain` validation, URL preview, and clickable **Portal URL** column; `Login.tsx` calls public `/branches/resolve-host` (zero internal ID leaks) and shows branch portal badge; Dashboard & sidebar untouched. |
| 8 | **Existing CRM Regression & Builds** | **PASS (Previously Executed Results Confirmed)** | Confirmed from earlier local execution log (NOT newly re-run in this read-only review): `BE=0`, `FE=0` (`3055` modules, `21.77s`), `postRolloutBranchSubdomains.test.js` (`9/9`) + 8 existing suites (`92/92`) = **`101 / 101` passed, `0` failures**. |
| 9 | **Hostinger API Token Security** | **PASS** | Runbook stores `HOSTINGER_API_TOKEN` via hidden `read -rsp` into root-only `/etc/lego/hostinger.env` (`chmod 600 root:root`), never printed, never passed on CLI args, never committed. |
| 10 | **Lego Wildcard SSL & Renewal** | **PASS** | Verified `go-acme/lego >= v4.27.0` supports `--dns hostinger` with `HOSTINGER_API_TOKEN`; apex `novaleadnexa.in` listed first so cert outputs are `novaleadnexa.in.{crt,key}`; staging dry-run included; systemd timer runs twice daily with pre-reload `openssl x509 -checkend` + `nginx -t` validation so renewal failure never disrupts the live cert. |
| 11 | **Nginx Deployment & Rollback** | **PASS** | Touches only `/etc/nginx/sites-available/zaid` (backed up to `/root/zaid.nginx.bak.<ts>` first); passes `Host $host` and overwrites `X-Forwarded-Host $host`; preserves all 8 other VPS sites; rollback is `<5s` copy + `nginx -t && systemctl reload nginx`. |

---

## 3. Defects & Observations Discovered During Review

### Defect #1 (Medium — Deployment Command in Doc 07 Step 4 — MUST Apply Corrected Syntax at Deploy Time)
- **Finding:** `07_PRODUCTION_DEPLOYMENT_AND_ROLLBACK_PLAN.md` Step 4 listed:
  `sudo -u postgres psql -v ON_ERROR_STOP=1 -d appdb -c "SET ROLE appuser;" < .../2027-01-01_post_rollout_branch_subdomains.sql`
- **Root Cause:** In PostgreSQL `psql`, passing `-c "..."` executes ONLY the `-c` string and **ignores stdin (`< file.sql`)**, which would exit `0` without applying the migration!
- **Required Corrected Command for Production Execution:**
  ```bash
  (echo "SET ROLE appuser;"; cat /home/deploy/project-zaid-fmcg/backend/sql/2027-01-01_post_rollout_branch_subdomains.sql) | sudo -u postgres psql -v ON_ERROR_STOP=1 -d appdb
  ```
- *(Impact: Documentation/command fix only — the SQL migration file itself is 100% valid and tested.)*

### Procedural Alignment #2 (Backup Policy Override for Doc 07 Step 1)
- **Owner Policy:** Do **NOT** create another production backup during rollout (the existing production backup was taken ~2 hours ago with zero CRM activity since).
- **Required Action at Deploy Time:** Skip Step 1 ("Fresh Pre-Deployment Backup") in `07_PRODUCTION_DEPLOYMENT_AND_ROLLBACK_PLAN.md`, and perform **read-only verification only** (`ls -lh` + `sha256sum -c`) on the existing backup if desired, without creating, duplicating, modifying, or deleting any backup file.

### Low-Severity Defense-in-Depth Observations (Non-Blocking)
- **Obs A (`/uploads/*` inline JWT check in `backend/src/app.ts`):** Enforces full org + `doc.branch_id === scope.branchId` isolation (zero cross-branch leak possible), though it does not check `Host` against user branch (meaning a Bellary user could fetch their *own* Bellary file via `Host: bangalore.novaleadnexa.in/uploads/<bellaryDoc>`). Non-blocking; can be tightened in a future pass if desired.
- **Obs B (`POST /api/v1/auth/refresh-token` in `backend/src/routes/authRoutes.ts`):** Does not run `enforceHostBranchAccess()`, though any refreshed access token is immediately rejected (`403`) on all protected routes by `authenticate` when used on a mismatched branch host. Non-blocking.

---

## 4. Existing Production Backup Verification Status

- **Remote VPS Read Access from This Workstation:** Direct SSH is unavailable (`Permission denied (publickey,password)`), so live VPS `/var/backups/inkcrm/` was not newly queried in this turn.
- **Last Verified Backup Evidence on Record (Phase 7 Step 7A, `2027-01-01 10:58:21 UTC`):**
  - `/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_10-58-21_UTC_pre_phase7.dump` (`83M`, `600 root:root`, `158` TOC entries, `SHA-256 OK`)
  - Plus Gate 3 backup `/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_06-51-40_UTC.dump` (`83M`, Gate 4 isolated restore verified `exit 0` in `93s`).
- **Policy Honored:** Zero new backups created, duplicated, modified, or deleted.

---

## 5. Final Recommendation: **GO**

- **Code, Migration, Security & Build Readiness:** **GO** (zero security or functional blockers; `101 / 101` local automated assertions and both production builds passed; zero secrets; zero regression).
- **Apply During Deployment Only (After Owner Authorization):**
  1. Stage ONLY the approved source/SQL/test/doc files (strictly excluding all `32` `backend/dist/**/*.js` files).
  2. Skip creating any new backup (read-only check of existing backup only, per owner policy).
  3. Execute the SQL migration using the corrected pipe syntax `(echo "SET ROLE appuser;"; cat ...sql) | sudo -u postgres psql -v ON_ERROR_STOP=1 -d appdb`.

**STOPPED HERE.** Awaiting explicit owner authorization before any Git commit/push or production operation.
