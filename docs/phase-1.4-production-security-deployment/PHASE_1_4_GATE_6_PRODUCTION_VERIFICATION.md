# PHASE 1.4 — GATE 6: CONTROLLED PRODUCTION RESTART & VERIFICATION

**Project:** Nova Lead Nexa / inkCRM (`https://novaleadnexa.in`)  
**VPS Host:** `srv2076187`  
**PM2 Process:** `inkcrm-backend` (PM2 ID `6`, port `5000`)  
**Deployed Commit:** `adcd67754c543a6e9cb0134f5cda786797b5575b` *(Phase 1 & 1.1 security remediation ONLY; local Phase 2–6 multi-branch code NOT deployed)*  
**Explicit Owner Authorization:** Received (`APPROVE GATE 6`) prior to restart  
**Gate 6 Status:** **PASS**

---

## 1. Pre-Restart Verification (Part 6.1)

| Precondition | Observed Evidence on `srv2076187` | Result |
|---|---|---|
| PostgreSQL available (`pg_isready`) | `/var/run/postgresql:5432 - accepting connections` | **PASS** |
| Gate 3 backup intact | `/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_06-51-40_UTC.dump` present | **PASS** |
| Gate 4 isolated restore drill | **PASS** (`exit 0` in `93s`, 10 tables, 115 valid indexes, cleaned up) | **PASS** |
| Gate 5 VPS sync & build | **PASS** (`adcd67754c543a6e9cb0134f5cda786797b5575b`, backend & frontend builds clean) | **PASS** |
| PM2 process identity | `name: 'inkcrm-backend'`, `status: 'online'`, `restarts: 0`, `cwd: '/home/deploy/project-zaid-fmcg/backend'`, `script: '/home/deploy/project-zaid-fmcg/backend/dist/server.js'`, `uptimeStart: '2026-12-30T13:49:53.603Z'` | **PASS** |
| Pre-restart `/ready` | `{"status":"READY","database":"connected"}` | **PASS** |

---

## 2. Controlled PM2 Restart Execution (Part 6.2)

- **Command Executed:** `pm2 restart inkcrm-backend`
- **PM2 Action:** `[PM2] Applying action restartProcessId on app [inkcrm-backend](ids: [ 6 ])` → `[PM2] [inkcrm-backend](6) ✓`
- **Graceful Shutdown & Startup Log Verification (PII Redacted):**
  - `2027-01-01 09:21:58` — `Received SIGINT. Starting graceful shutdown...` → `Express server closed.` → `Connection Pool closed.` → `Database connection closed cleanly.`
  - `2027-01-01 09:21:59` — `Connecting via Pool to DATABASE_URL (max=15, statement_timeout=25000ms, max_parallel_workers_per_gather=0)...` → `Pool connected successfully to PostgreSQL server.` → `Validating & Initializing Database Schema...`
  - `2027-01-01 09:21:59` — `inkCRM Backend API Server Running | Port: 5000 | Mode: production`
  - **Zero critical startup errors.**

---

## 3. Post-Restart Production Health & Non-Disruption Verification (Part 6.3)

| Check | Actual Observed Output | Result |
|---|---|---|
| PM2 `inkcrm-backend` status | `online`, PID `1712487`, `restarts: 1`, `cpu: 0%`, `mem: 75.8mb` | **PASS** |
| Backend port `5000` listening (`ss -tlnp`) | `LISTEN 0 511 *:5000 ... pid=1712487` | **PASS** |
| `GET http://127.0.0.1:5000/ready` | `{"status":"READY","database":"connected","databaseEngine":"postgresql"}` *(confirms Phase 1 fail-fast build is live)* | **PASS** |
| `GET http://127.0.0.1:5000/health` | `{"status":"UP","uptimeSeconds":4,"database":"connected","databaseEngine":"postgresql","memory":{"rssMb":76,"heapUsedMb":17,"heapTotalMb":32},"totalSlowRequests":0,"averageDurationMS":3}` | **PASS** |
| `GET https://novaleadnexa.in/` | `HTTP 200` | **PASS** |
| Host VPS metrics | `cpu: 13.7%`, `ram usage: 34.6%` | **PASS** |
| Unrelated PM2 applications (`asif-petrol-pump-api` ×2, `bellaryonline-api`, `qelvora-voice-api`, `school-erp-backend`, `school-erp-db`) | All `6` remained `online`, `uptime: 2D`, `restarts: 0` (100% undisturbed) | **PASS** |

---

## 4. Non-Destructive Production Security Smoke Tests (Part 6.4)

Executed against live `127.0.0.1:5000` and `https://novaleadnexa.in` without creating, modifying, or exposing any customer data:

| # | Security Smoke Probe | Expected | Actual | Result |
|---:|---|---:|---:|---|
| 1 | Unauthenticated `GET /api/v1/dashboard/metrics` | `401` | **`401`** | **PASS** |
| 2 | Unauthenticated `GET /api/v1/auth/users` | `401` | **`401`** | **PASS** |
| 3 | Unauthenticated `POST /api/v1/tenants/seed-demo` *(Issue 1)* | `401` | **`401`** | **PASS** |
| 4 | Unauthenticated `POST /api/v1/auth/roles` *(Issue 2)* | `401` | **`401`** | **PASS** |
| 5 | Unauthenticated `POST /api/v1/records/transfer/leads` *(Issue 4)* | `401` | **`401`** | **PASS** |
| 6 | Invalid JWT `GET /api/v1/records/leads` | `401` | **`401`** | **PASS** |
| 7 | Unauthenticated `GET /uploads/smoke_private.pdf` *(Issue 5)* | `401` | **`401`** | **PASS** |
| 8 | HTTPS Unauthenticated `GET https://novaleadnexa.in/api/v1/dashboard/metrics` | `401` | **`401`** | **PASS** |

---

## 5. Remaining Limitations & Recommended Owner Spot-Check

- **Authenticated Multi-Role Live Browser Check:** To avoid storing or handling real customer credentials or writing test rows into live `appdb`, authenticated RBAC/Team Lead/MFA/cross-org checks were exhaustively verified in isolated local tests (`phase1SecuritySafety.test.js`: `13/13 PASS`), while live production smoke testing covered all 8 unauthenticated/invalid-token/upload/HTTPS guards cleanly. A quick read-only browser login on `https://novaleadnexa.in` by the owner is recommended to visually confirm Dashboard, Leads, Campaigns, and Reports.
- **Historical `users.plain_password` Cleanup:** Remains separately deferred/blocked pending explicit approval (zero live DB rows modified in Phase 1.4).
- **Gate 6 Verdict:** **PASS**.
