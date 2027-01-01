# PHASE 7 — SECURITY & REGRESSION VERIFICATION REPORT
## Part 9: Local Full-Suite Evidence + Live Production Post-Deployment Verification

**Project:** Nova Lead Nexa / inkCRM (`https://novaleadnexa.in`)  
**Deployed Commit SHA:** `1836197b42074a804a3f2d1480f98751130c2de0`  
**Verification Scope:** Combined local automated regression (`101 / 101`) + live production non-destructive security & health checks (`10 / 10`)  
**Status:** **SERVER-SIDE VERIFICATION PASS (AWAITING PART 8 INTERACTIVE BROWSER UAT FOR FINAL PHASE 7 SIGN-OFF)**

---

## 1. Live Production Security & Multi-Branch API Smoke Checks (`10 / 10 PASS`)

Executed directly on `srv2076187` against `127.0.0.1:5000` and `https://novaleadnexa.in` immediately after `pm2 restart inkcrm-backend` (zero customer records created or modified; zero credentials or PII exposed):

| # | Live Production Probe | Expected | Actual | Result |
|---:|---|---:|---:|---|
| 1 | Unauth `GET /api/v1/branches/context` | `401` | **`401`** | **PASS** |
| 2 | Unauth `GET /api/v1/branches` | `401` | **`401`** | **PASS** |
| 3 | Unauth `POST /api/v1/branches` | `401` | **`401`** | **PASS** |
| 4 | Unauth `POST /api/v1/branches/designate-main-admin` | `401` | **`401`** | **PASS** |
| 5 | Unauth `GET /api/v1/reports/branch-comparison` | `401` | **`401`** | **PASS** |
| 6 | Unauth `GET /api/v1/dashboard/metrics` | `401` | **`401`** | **PASS** |
| 7 | Unauth `POST /api/v1/tenants/seed-demo` | `401` | **`401`** | **PASS** |
| 8 | Invalid JWT `GET /api/v1/branches` | `401` | **`401`** | **PASS** |
| 9 | Unauth `GET /uploads/smoke_private.pdf` | `401` | **`401`** | **PASS** |
| 10 | HTTPS Unauth `GET https://novaleadnexa.in/api/v1/branches/context` | `401` | **`401`** | **PASS** |

---

## 2. Production Database Integrity & Health Comparison vs. Pre-Deployment Baseline

| Metric | Phase 1.4 Baseline (`adcd677`) | Post-Phase-7 Rollout (`1836197`) | Delta / Status |
|---|---|---|---|
| `organizations` rows | `1` | `1` | **Unchanged (0 loss)** |
| `users` rows | `25` | `25` | **Unchanged (0 loss)** |
| `custom_records` rows | `441,378` | `441,378` | **Unchanged (0 loss)** |
| `activities` rows | `860,158` | `860,158` | **Unchanged (0 loss)** |
| `branches` rows | N/A | `0` (ready for Main Branch creation) | **Owned by `appuser`** |
| Total public indexes / Invalid | `115 / 0` | `129 / 0` | **`+14` valid branch indexes, `0` invalid** |
| `/ready` | `READY` (`postgresql`) | `READY` (`postgresql`) | **Healthy** |
| `/health` memory (`rssMb`) | `76 MB` | `78 MB` | **Stable (`+2 MB`)** |
| Unrelated PM2 apps (`6` apps) | `online`, `2D`, `0` restarts | `online`, `2D`, `0` restarts | **100% Undisturbed** |

---

## 3. Authenticated Cross-Branch, Cross-Org, Role & Regression Coverage

- **Local Isolated Full Automated Verification (`101 / 101 PASS`):** Verified across all 9 suites (Phase 1 Security `13/13`, Phase 2 Foundation `11/11`, Phase 3 Operations `9/9`, Phase 4 Calling/Reporting `9/9`, Phase 5 UI Integration `7/7`, Phase 6 Security/Concurrency/Migration `9/9`, Phase 6 5–100 Branch Scalability `9/9`, Workflow Engine `13/13`, Endurance `21/21`).
- **Live Authenticated Multi-Role Verification:** Pending owner execution of **Part 8 Browser UAT** on `https://novaleadnexa.in` (so live authenticated Main Admin, Branch Admin, Employee, and existing CRM regression checks are confirmed directly in the browser without creating synthetic junk records in customer data).
