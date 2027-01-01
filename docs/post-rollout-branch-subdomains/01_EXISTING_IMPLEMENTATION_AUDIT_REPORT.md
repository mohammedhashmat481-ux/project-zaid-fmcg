# 01 — EXISTING IMPLEMENTATION AUDIT REPORT
## Post-Rollout Enhancement: Branch Subdomains + Free Wildcard SSL

**Project:** Nova Lead Nexa Multi-Branch CRM (`https://novaleadnexa.in`)  
**Audited Baseline Commit:** `1836197b42074a804a3f2d1480f98751130c2de0`  
**VPS Host:** `srv2076187` (`187.126.116.49`)  
**Audit Scope:** Read-only code inspection + previously verified VPS Nginx/Certbot audit (zero production changes made)

---

## 1. Codebase Audit Findings (Before Implementation)

| Area Inspected | File(s) | Pre-Enhancement State | Gap Identified |
|---|---|---|---|
| **Branch Database Schema & Model** | `backend/sql/2027-01-01_phase2_multi_branch_foundation.sql`, `backend/src/models/Branch.ts` | `branches` table has `id`, `organization_id`, `name`, `code`, `is_main_branch`, `is_active`, `branch_admin_id`, address/contact fields | **Missing** nullable `subdomain VARCHAR(63)` column and uniqueness index |
| **Express Reverse-Proxy Trust, CSP & CORS** | `backend/src/app.ts` | No `app.set('trust proxy', ...)` configured; Helmet `connectSrc` listed only `novaleadnexa.in` and `www.novaleadnexa.in`; CORS used loose `origin.includes('novaleadnexa.in')` | Needed `app.set('trust proxy', 'loopback')`, CSP `https://*.novaleadnexa.in`, and strict domain-suffix CORS regex |
| **Tenant & Hostname Resolution** | `backend/src/middleware/tenantMiddleware.ts` | Split `Host` header to look up `organizations.subdomain` only; no hostname validation or branch lookup | **Missing** RFC 1123 hostname validator, reserved-name blocklist, and branch-subdomain resolver |
| **Authentication & Per-Request Branch Authorization** | `backend/src/middleware/authMiddleware.ts`, `backend/src/middleware/branchScope.ts`, `backend/src/routes/authRoutes.ts` | Enforced JWT, active status, organization isolation, and user-to-branch ownership — **not** hostname-to-branch matching | **Missing** login-time and per-request enforcement comparing trusted `Host` against caller's `organizationId`, `branchId`, and `isMainAdmin` |
| **Branch Management Frontend** | `frontend/src/pages/BranchManagement.tsx`, `frontend/src/store/branchStore.ts` | Supported creating/editing branches, assigning admins/employees, configurable branch limit, and comparison table | **Missing** Subdomain field, live availability check, and Portal URL column/links |
| **Login Page Frontend** | `frontend/src/pages/Login.tsx` | Loaded organization branding via `fetchBranding`; no branch portal indicator | **Missing** public hostname resolution call (`GET /api/v1/branches/resolve-host`) and branch portal badge/error banner |
| **Production Nginx & SSL (`srv2076187`)** | `/etc/nginx/sites-available/zaid`, `certbot 4.0.0` | Nginx listens only for `novaleadnexa.in www.novaleadnexa.in` (proxying `/` to `127.0.0.1:5000` with `Host $host`); existing Let's Encrypt cert covers only apex + `www`; no DNS-01 plugin installed | Requires Lego (`>= v4.27.0`) + Hostinger DNS-01 wildcard cert (`novaleadnexa.in` + `*.novaleadnexa.in`) and prepared `/etc/nginx/sites-available/zaid` update (held for approval) |

---

## 2. Production Data Safety Confirmation

- Production database `appdb` was **not** queried or modified during this enhancement task.
- No automatic branch creation, user assignment, legacy record bulk-assignment, or Main Admin changes were added to startup or migration scripts.
