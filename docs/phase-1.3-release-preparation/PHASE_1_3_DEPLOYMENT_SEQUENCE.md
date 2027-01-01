# NovaLeadNexa / inkCRM — Phase 1.3 Exact Future Deployment Sequence

> [!CAUTION]
> **DO NOT EXECUTE DURING PHASE 1.3.**  
> Execute ONLY after: (a) explicit user approval to commit & push, (b) verified production `appdb` backup & SHA-256 checksum, and (c) explicit user approval to deploy on the VPS.

**Target:** `https://novaleadnexa.in` | `/home/deploy/project-zaid-fmcg` | PM2 `inkcrm-backend` | PostgreSQL `appdb` | Port `5000`  
**Other VPS Projects:** Untouched (only `inkcrm-backend` and `/home/deploy/project-zaid-fmcg` are operated on).

---

## Complete 20-Step Controlled Deployment Sequence

### Step 1 — Confirm Approved Git Commit (Local -> GitHub `origin/main`)
*(Executed locally only after explicit owner approval)*
- Stage ONLY the exact 31 file/folder paths listed in [`PHASE_1_3_GIT_SYNCHRONIZATION_AUDIT.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/phase-1.3-release-preparation/PHASE_1_3_GIT_SYNCHRONIZATION_AUDIT.md) (never `git add .`, never `backend/dist/*`, never `.env`).
- Commit and push `git push origin main`.
- Record exact `RELEASE_SHA` (`git rev-parse --short HEAD`).

### Step 2 — Verify Production Backup Exists on VPS
- Execute the manual backup command in [`PHASE_1_3_DATABASE_BACKUP_PREPARATION.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/phase-1.3-release-preparation/PHASE_1_3_DATABASE_BACKUP_PREPARATION.md) (and optionally run the isolated restore drill in [`PHASE_1_3_RESTORE_READINESS_REPORT.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/phase-1.3-release-preparation/PHASE_1_3_RESTORE_READINESS_REPORT.md)).

### Step 3 — Verify Backup Checksum & Contents
```bash
LATEST_DUMP="$(ls -t /var/backups/inkcrm/novaleadnexa_appdb_*.dump | head -n 1)" && \
sha256sum -c "${LATEST_DUMP}.sha256" && \
pg_restore --list "${LATEST_DUMP}" | head -n 20
```

### Step 4 — Verify VPS Working Tree Before Pull
```bash
cd /home/deploy/project-zaid-fmcg && \
git branch --show-current && \
git rev-parse --short HEAD && \
git status -s
```
- Confirm `main` at `961d3dd` and ONLY the previously analyzed `dist/` entries + untracked `.backup` files appear.

### Step 5 — Synchronize Approved Source Code (`--ff-only`, Zero Destructive Commands)
```bash
cd /home/deploy/project-zaid-fmcg && \
git fetch origin && \
git pull --ff-only origin main && \
git rev-parse --short HEAD
```
- Confirm VPS `HEAD` matches `RELEASE_SHA` from Step 1 and untracked `backend/.env.backup` / `backend/src/app.ts.backup` remain untouched.

### Step 6 — Install Dependencies Only If Required
```bash
cd /home/deploy/project-zaid-fmcg && \
git diff 961d3dd..HEAD -- backend/package.json frontend/package.json
```
- Expected output: **empty** (zero dependency changes in Phase 1 / 1.1). Skip `npm install` when empty; only run `npm ci` if `node_modules` is missing.

### Step 7 — Build Backend on VPS (Compiles All TypeScript to `backend/dist/`)
```bash
cd /home/deploy/project-zaid-fmcg/backend && npm run build
```

### Step 8 — Verify `backend/dist/middleware/authorization.js` Exists & Is Fresh
```bash
ls -lh /home/deploy/project-zaid-fmcg/backend/dist/middleware/authorization.js \
       /home/deploy/project-zaid-fmcg/backend/dist/server.js \
       /home/deploy/project-zaid-fmcg/backend/dist/app.js
```
- **ABORT** if `authorization.js` is missing!

### Step 9 — Build Frontend on VPS
```bash
cd /home/deploy/project-zaid-fmcg/frontend && npm run build
```

### Step 10 — Verify Generated Frontend Assets
```bash
ls -lh /home/deploy/project-zaid-fmcg/frontend/dist/index.html && \
ls -lh /home/deploy/project-zaid-fmcg/frontend/dist/assets/documentDownload*.js
```

### Step 11 — Verify Required Environment Variables Without Printing Secrets
```bash
node -e '
const fs = require("fs");
const txt = fs.readFileSync("/home/deploy/project-zaid-fmcg/backend/.env", "utf8");
const get = (k) => { const m = txt.match(new RegExp("^\\s*" + k + "\\s*=\\s*(.*?)\\s*$", "m")); return m ? m[1].replace(/^["'\'']|["'\'']$/g, "").trim() : ""; };
console.log({
  NODE_ENV: get("NODE_ENV"),
  DB_APPDB: /\/appdb(\?|$)/.test(get("DATABASE_URL") || get("POSTGRES_URL")),
  JWT_OK: get("JWT_SECRET").length >= 32,
  JWT_REFRESH_OK: get("JWT_REFRESH_SECRET").length >= 32,
  DEMO_SEED_DISABLED: get("ALLOW_DEMO_SEED").toLowerCase() !== "true"
});
'
```
- Every boolean must be `true` and `NODE_ENV` must be `'production'`.

### Step 12 — Restart ONLY `inkcrm-backend` (After Explicit Approval)
```bash
pm2 restart inkcrm-backend --update-env && sleep 3
```

### Step 13 — Verify PM2 Status & Startup Logs
```bash
pm2 list && pm2 logs inkcrm-backend --lines 30 --nostream
```
- Confirm `inkcrm-backend` is `online`, PID stable, `0` crash loops, and `[PostgreSQL] Pool connected successfully to PostgreSQL server.` appears in logs (NEVER PGlite!).

### Step 14 — Verify `/ready`
```bash
curl -fsS http://127.0.0.1:5000/ready && echo ""
```
- Expected: `{"status":"READY","database":"connected","databaseEngine":"postgresql"}` (HTTP `200`).

### Step 15 — Verify `/health`
```bash
curl -fsS http://127.0.0.1:5000/health | head -c 500 && echo ""
```
- Expected: `"status":"UP"`, `"database":"connected"`, `"databaseEngine":"postgresql"` (HTTP `200`).

### Step 16 — Verify Login, Authentication & Demo-Seed Protection
- Confirm unauthenticated demo-seed returns `401`:
  ```bash
  curl -s -o /dev/null -w "seed-demo=%{http_code}\n" -X POST https://novaleadnexa.in/api/v1/tenants/seed-demo
  ```
- Log in to `https://novaleadnexa.in` via browser as Main Admin and as a Telecaller:
  - Confirm Login page organization logo loads (`200`).
  - Confirm password + GPS + Face MFA flow succeeds.
  - Confirm `GET /api/v1/auth/me` contains zero `plainPassword` or `passwordHash` fields.

### Step 17 — Verify Role & User Management
- As Main Admin: open Access Privilege and Users Management; confirm roles list, user list (zero `plainPassword`), and user edit modal (blank password input) work normally.
- As Telecaller: confirm creating/editing/deleting roles or users returns `403`.

### Step 18 — Verify Team Lead & Admin Lead Assignment
- As Main Admin: open Assign Campaign & Lead Transfer; confirm counts load and assignments succeed.
- As an authorized Team Lead (granted `campaignassignments` in Access Privilege): confirm Assign Campaign shows only their team and allows assigning to subordinates while blocking non-team employees (`403`).
- As a plain Telecaller: confirm `My Campaign` works normally and `POST /campaigns/bulk-assign` / `POST /transfer/leads` return `403`.

### Step 19 — Verify Reports & Exports
- As Main Admin: verify Daily, Monthly, Annual, Funnel, Telecaller Performance, Lead Reports, and Dashboard Today's Follow-ups Download return accurate data.
- As a Telecaller without report export menu permissions: confirm `lead-reports?export=true` and `campaign-matrix/export-leads` return `403`.

### Step 20 — Verify Authenticated Document Downloads & `/uploads/*` Guard
- Confirm unauthenticated `GET https://novaleadnexa.in/uploads/<known-lead-doc>` returns **`401`**.
- Confirm clicking Download on an attached document inside Dashboard, Leads, My Campaign, or RecordForm opens the file seamlessly via authenticated `GET /api/v1/documents/:id/download`.
