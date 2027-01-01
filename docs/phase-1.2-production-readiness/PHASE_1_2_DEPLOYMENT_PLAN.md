# NovaLeadNexa / inkCRM — Phase 1.2 Future Controlled Production Deployment Plan

> [!CAUTION]
> **FUTURE APPROVED DEPLOYMENT ONLY — DO NOT EXECUTE NOW.**  
> Every command in this document is strictly for a future deployment window **after** all VPS read-only checks pass and you grant explicit approval to commit, push, and deploy.

**Target Application:** `https://novaleadnexa.in` (`inkcrm-backend`, `/home/deploy/project-zaid-fmcg`, PostgreSQL `appdb`)  
**Expected Downtime:** `< 5 seconds` (during `pm2 restart inkcrm-backend` only; zero DB migrations; zero impact on any other VPS project).

---

## Step 1 — Pre-Deployment Checks (Owner VPS Verification)
- Complete Checks A, B, C, and D in [`PHASE_1_2_VPS_READ_ONLY_CHECKLIST.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/phase-1.2-production-readiness/PHASE_1_2_VPS_READ_ONLY_CHECKLIST.md).
- Confirm:
  - `NODE_ENV=production`
  - `DATABASE_URL` points to `appdb`
  - `JWT_SECRET` and `JWT_REFRESH_SECRET` are set, strong (`>= 32` chars), and NOT the `.env.example` placeholders
  - `ALLOW_DEMO_SEED` is unset / not `true`
  - Nginx proxies `/uploads/` to `http://127.0.0.1:5000` (if Nginx currently serves `/uploads/` directly from disk, schedule an approved Nginx snippet change before relying on `/uploads/*` protection)
  - `df -h /` has `>= 5 GB` free

## Step 2 — Pre-Deployment Backup Verification (FUTURE APPROVED DEPLOYMENT ONLY)
```bash
# Record current backup in /var/backups/inkcrm (peer auth, zero password printing)
sudo -u postgres \
  PGDATABASE=appdb \
  EXPECTED_PGDATABASE=appdb \
  BACKUP_DIR=/var/backups/inkcrm \
  /home/deploy/project-zaid-fmcg/backup.sh
```
*(Or before pulling the updated `backup.sh`, run `pg_dump --no-owner --no-privileges appdb | gzip > /var/backups/inkcrm/pre_phase1_appdb.sql.gz && gzip -t /var/backups/inkcrm/pre_phase1_appdb.sql.gz`.)*

## Step 3 — Local Git Release Preparation (FUTURE APPROVED DEPLOYMENT ONLY)
Only after your explicit approval to commit and push:
1. Review `git status -s` and `git diff --stat`.
2. Stage ONLY the intended Phase 1 / 1.1 source files, `backup.sh`, and documentation (keeping `frontend/dist/index.html` clean; VPS will compile `backend/dist` and `frontend/dist` directly from TypeScript).
3. Commit with a clear release message and push `git push origin main`.
4. Record the exact release commit SHA (`RELEASE_SHA`) and baseline rollback SHA (`961d3dd`).

## Step 4 — VPS Code Pull & Dependency Verification (FUTURE APPROVED DEPLOYMENT ONLY)
```bash
cd /home/deploy/project-zaid-fmcg && \
git rev-parse HEAD > /tmp/inkcrm_pre_phase1_sha.txt && \
git fetch origin && \
git status -s && \
git pull --ff-only origin main
```
- Verify zero new npm packages were added (`git diff 961d3dd..HEAD -- backend/package.json frontend/package.json` is empty). If `node_modules` is intact, `npm install` is not required; otherwise run `npm ci` inside `backend/` and `frontend/`.

## Step 5 — Backend Build on VPS (MANDATORY — Generates `authorization.js`) (FUTURE APPROVED DEPLOYMENT ONLY)
```bash
cd /home/deploy/project-zaid-fmcg/backend && \
npm run build && \
test -f dist/middleware/authorization.js && echo "AUTHORIZATION_JS_OK" && \
test -f dist/server.js && echo "SERVER_JS_OK"
```
> [!IMPORTANT]
> Do **NOT** proceed to Step 7 if `AUTHORIZATION_JS_OK` does not print.

## Step 6 — Frontend Build & Deployment on VPS (FUTURE APPROVED DEPLOYMENT ONLY)
```bash
cd /home/deploy/project-zaid-fmcg/frontend && \
npm run build && \
test -f dist/index.html && echo "FRONTEND_DIST_OK"
```
*(Express serves `frontend/dist` directly from `/home/deploy/project-zaid-fmcg/frontend/dist`, or Nginx serves that same `dist/` directory — no extra copy step needed unless Nginx points elsewhere, which Check C reveals.)*

## Step 7 — Safe PM2 Restart Procedure (FUTURE APPROVED DEPLOYMENT ONLY)
```bash
pm2 restart inkcrm-backend --update-env && \
sleep 3 && \
pm2 list && \
pm2 logs inkcrm-backend --lines 30 --nostream
```
- Confirm `inkcrm-backend` is `online`, PID is stable, and logs show `[PostgreSQL] Pool connected successfully to PostgreSQL server.` (NOT PGlite!).

## Step 8 — Health & Readiness Verification (FUTURE APPROVED DEPLOYMENT ONLY)
```bash
curl -fsS http://127.0.0.1:5000/ready && echo "" && \
curl -fsS http://127.0.0.1:5000/health && echo ""
```
- **Pass Criteria:** HTTP `200`, `"status":"READY"`, `"database":"connected"`, `"databaseEngine":"postgresql"`.

## Step 9 — Authentication & Demo-Seeding Verification (FUTURE APPROVED DEPLOYMENT ONLY)
1. Unauthenticated demo-seed check (expect `401`):
   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" -X POST https://novaleadnexa.in/api/v1/tenants/seed-demo
   ```
2. Log in via browser to `https://novaleadnexa.in` as Main Admin and as a Telecaller:
   - Verify Login page logo renders (`200`).
   - Verify password + GPS location + Face MFA flow completes normally.
   - Verify `GET /api/v1/auth/me` returns zero `plainPassword` or `passwordHash` fields.

## Step 10 — User Management Verification (FUTURE APPROVED DEPLOYMENT ONLY)
- As Main Admin: open Users Management -> verify user list loads without any `plainPassword` field, create/edit a test user (or inspect existing user edit modal has blank password field), verify roles list works.
- As Telecaller: verify role management and user creation/deletion return `403`.

## Step 11 — Lead Assignment & My Campaign Verification (FUTURE APPROVED DEPLOYMENT ONLY)
- As Main Admin: verify Campaign List, Assign Campaign allocation stats, and Lead Transfer counts load cleanly.
- As an authorized Team Lead (with `campaignassignments` permission): verify Assign Campaign shows only their team and allows assigning to subordinates while blocking non-team agents (`403`).
- As Telecaller: verify `My Campaign` Mine/Team/All views load normally and unauthorized `POST /campaigns/bulk-assign` or `POST /transfer/leads` returns `403`.

## Step 12 — Reports & Exports Verification (FUTURE APPROVED DEPLOYMENT ONLY)
- As Main Admin: verify Daily, Monthly, Annual, Funnel, Telecaller Performance, Lead Reports, and Today's Follow-ups Download all return `200` with accurate counts.
- As Telecaller (without report export menu permissions): verify `/api/v1/reports/lead-reports?export=true` and `/campaign-matrix/export-leads` return `403`.

## Step 13 — Upload & Document Download Verification (FUTURE APPROVED DEPLOYMENT ONLY)
- Verify an unauthenticated `GET https://novaleadnexa.in/uploads/<existing-lead-doc>` returns **`401`** (proves Nginx proxies `/uploads/` to Express and the guard is active!).
- Verify clicking Download on an attached document inside Dashboard, Leads, My Campaign, or RecordForm opens the file seamlessly via authenticated `GET /api/v1/documents/:id/download`.

## Step 14 — Post-Deployment Cleanup & Rollback Readiness
- Monitor `pm2 list` and `tail -50 /home/deploy/project-zaid-fmcg/logs/err*.log` for 15 minutes to confirm zero unexpected restarts or `500` errors.
- If any issue occurs, follow [`PHASE_1_2_ROLLBACK_PLAN.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/phase-1.2-production-readiness/PHASE_1_2_ROLLBACK_PLAN.md) immediately.
- Once confirmed healthy, optionally remove temporary one-off pre-deploy backup snapshots to preserve VPS disk space (per owner preference).
