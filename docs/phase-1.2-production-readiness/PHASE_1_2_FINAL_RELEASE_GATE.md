# NovaLeadNexa / inkCRM — Phase 1.2 Final Release Gate

**Release Candidate:** Phase 1 + Phase 1.1 Critical Security Remediation & Production Safety (Pre-Multi-Branch)  
**Target Domain:** `https://novaleadnexa.in` (`inkcrm-backend` / PostgreSQL 18 `appdb`)  
**Baseline Commit:** `961d3dd` (`main`)

---

## 1. Release Gate Scorecard

| Gate Area | Status | Summary |
| :--- | :---: | :--- |
| **Local Security Remediation (Issues 1–7)** | **PASS** | All 7 issues implemented and verified locally (`13/13` security tests, `13/13` workflow tests, `21/21` perf/safety tests, `9/9` My Campaign + Team Lead granular bulk-assign tests, `3/3` Daily/Monthly/Annual + 20 `.xlsx` tests, Today's Follow-ups test). |
| **Local Builds (`tsc` + `vite build`)** | **PASS** | Backend `tsc` exit `0`; Frontend `tsc && vite build` exit `0`; all 16 modified `backend/dist/*.js` and `backend/dist/middleware/authorization.js` fresh locally. |
| **Backup Script & Runbook Readiness** | **PASS (Local)** / **NOT VERIFIED (VPS)** | `backup.sh` live-tested via Bash; Runbook complete. Live VPS `appdb` backup + scratch restore drill still required before deploy. |
| **VPS Environment Variables (`NODE_ENV`, `DATABASE_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `ALLOW_DEMO_SEED`)** | **NOT VERIFIED** | Read-only secret-free check script ready in [`PHASE_1_2_VPS_READ_ONLY_CHECKLIST.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/phase-1.2-production-readiness/PHASE_1_2_VPS_READ_ONLY_CHECKLIST.md). |
| **Nginx `/uploads/` Routing Verification** | **NOT VERIFIED** | Read-only check command ready; must confirm `/uploads/` proxies to `127.0.0.1:5000` (not filesystem `alias`/`root`). |
| **Historical `users.plain_password` Production Cleanup** | **BLOCKED** | Separately documented controlled scrub procedure in [`PHASE_1_2_BACKUP_AND_RESTORE_READINESS.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/phase-1.2-production-readiness/PHASE_1_2_BACKUP_AND_RESTORE_READINESS.md); **BLOCKED** pending explicit approval & verified `appdb` backup. |
| **Production Safety (Zero Live Changes)** | **PASS** | Zero connections to production DB, zero VPS/Nginx/PM2 changes, zero Git commits or pushes, zero Phase 2 changes. |

---

## 2. Deployment Go / No-Go Verdict

- **Local Release Preparation:** **PASS**
- **Production Deployment Approval:** **BLOCKED PENDING OWNER VERIFICATION & EXPLICIT APPROVAL**
  1. Owner runs the 4 read-only VPS checks (Checks A–D in [`PHASE_1_2_VPS_READ_ONLY_CHECKLIST.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/phase-1.2-production-readiness/PHASE_1_2_VPS_READ_ONLY_CHECKLIST.md)) without pasting secrets.
  2. Confirm `JWT_SECRET` & `JWT_REFRESH_SECRET` are set (and non-default), `DATABASE_URL` targets `appdb`, `NODE_ENV=production`, and Nginx proxies `/uploads/` to `127.0.0.1:5000`.
  3. Confirm a verified pre-deploy `appdb` backup is ready.
  4. Owner explicitly approves: (a) Git commit & push, and (b) VPS deployment (which MUST run `cd backend && npm run build` so gitignored `dist/middleware/authorization.js` is compiled cleanly before `pm2 restart inkcrm-backend`).

---

## 3. Stop Condition

Phase 1.2 is complete. **STOPPED** with zero Git commits, zero pushes, zero production changes, and zero Phase 2 work. Waiting for your explicit approval.
