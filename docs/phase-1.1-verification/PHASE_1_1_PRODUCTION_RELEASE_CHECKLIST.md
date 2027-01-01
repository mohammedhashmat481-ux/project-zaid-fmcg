# NovaLeadNexa / inkCRM — Phase 1.1 Production Release & Verification Checklist

> [!IMPORTANT]
> **DO NOT EXECUTE** any production commands until explicit release approval is given. Every VPS/production check below is currently **NOT VERIFIED** because Phase 1 & 1.1 remained strictly local.

---

## 1. CRITICAL Compiled `backend/dist` Deployment Finding (Priority 7)

Local Git inspection revealed:
- Root [`.gitignore`](file:///d:/project%20zaid/inkcrm%20bank/.gitignore) contains `dist/`.
- Historically, **58 files** inside `backend/dist/` were force-tracked by Git and appear as modified (`M backend/dist/...`).
- **5 newly compiled files** inside `backend/dist/` are currently **untracked/gitignored**:
  - `backend/dist/middleware/authorization.js` (**CRITICAL** — imported by `app.js`, `authRoutes.js`, `recordRoutes.js`, `reportRoutes.js`, `statusRoutes.js`, `moduleRoutes.js`, `workflowRoutes.js`, `tenantRoutes.js`, `documentRoutes.js`, `rbacMiddleware.js`, `hierarchy.js`)
  - `backend/dist/middleware/slowRequestLogger.js`
  - `backend/dist/tests/performanceAndSafety.test.js`
  - `backend/dist/tests/phase1SecuritySafety.test.js`
  - `backend/dist/utils/cleanDuplicateLeads.js`
- **2 stale compiled files** remain in `backend/dist/utils/` with no `.ts` source (`migrateMongoToPostgres.js`, `test_metrics.js`).

> [!CAUTION]
> **Mandatory Deployment Rule:** When deploying Phase 1 to the VPS, you **MUST** run `cd /home/deploy/project-zaid-fmcg/backend && npm run build` (and `cd /home/deploy/project-zaid-fmcg/frontend && npm run build`) **before** restarting PM2. Restarting PM2 after `git pull` without running `npm run build` would fail with `Cannot find module '../middleware/authorization'`.

---

## 2. Pre-Deployment Production Environment Checklist (Owner Verification on VPS — NEVER Paste Secrets)

Run read-only presence checks on the VPS (outputs `SET` / `MISSING`, never prints secret values):

```bash
# 1. Verify required env vars exist in backend/.env WITHOUT printing secret values
node -e '
const fs = require("fs");
const env = fs.readFileSync("/home/deploy/project-zaid-fmcg/backend/.env", "utf8");
const has = (k) => new RegExp("^" + k + "=.+", "m").test(env);
const getSafe = (k) => { const m = env.match(new RegExp("^" + k + "=(.*)$", "m")); return m ? m[1].trim() : ""; };
console.log({
  NODE_ENV: getSafe("NODE_ENV") || "MISSING (verify PM2 env)",
  DATABASE_URL_SET: has("DATABASE_URL"),
  DATABASE_TARGET_IS_APPDB: /\/appdb(\?|$)/.test(getSafe("DATABASE_URL")),
  JWT_SECRET_SET: has("JWT_SECRET") && getSafe("JWT_SECRET").length >= 32,
  JWT_REFRESH_SECRET_SET: has("JWT_REFRESH_SECRET") && getSafe("JWT_REFRESH_SECRET").length >= 32,
  ALLOW_DEMO_SEED_UNSET: !has("ALLOW_DEMO_SEED") || getSafe("ALLOW_DEMO_SEED") !== "true"
});
'
```

| Check | Required Value | Current Status |
| :--- | :--- | :---: |
| `NODE_ENV` | `production` | **NOT VERIFIED** |
| `DATABASE_URL` | Present and targets `appdb` | **NOT VERIFIED** |
| `JWT_SECRET` | Present and `>= 32` characters (hardcoded fallback removed!) | **NOT VERIFIED** |
| `JWT_REFRESH_SECRET` | Present and `>= 32` characters (hardcoded fallback removed!) | **NOT VERIFIED** |
| `ALLOW_DEMO_SEED` | Unset (or `false`) | **NOT VERIFIED** |

---

## 3. Nginx `/uploads/` Verification Checklist (Owner Read-Only Check)

Verify that Nginx proxies `/uploads/` to Express (`http://127.0.0.1:5000`) and does **NOT** directly serve `/uploads/` from the filesystem via `alias` or `root` (which would bypass the new Express authentication guard):

```bash
grep -rn "uploads" /etc/nginx/sites-enabled/ /etc/nginx/conf.d/ 2>/dev/null || echo "No direct uploads block found (falls through to proxy_pass)"
```

- **Expected:** Either no direct filesystem `location /uploads` `alias`/`root` block (so `/uploads/` hits `proxy_pass http://127.0.0.1:5000`) OR an explicit `location /uploads { proxy_pass http://127.0.0.1:5000; }`.
- **Status:** **NOT VERIFIED** (do not modify Nginx until approved).

---

## 4. Backup Configuration & Post-Deploy Health Verification

1. **Health & Readiness Checks (after approved deploy & PM2 restart):**
   ```bash
   curl -fsS http://127.0.0.1:5000/ready
   curl -fsS http://127.0.0.1:5000/health
   ```
   Confirm `"status":"READY"`, `"database":"connected"`, and `"databaseEngine":"postgresql"`.
2. **Unauthenticated Security Spot-Checks (read-only):**
   - `POST https://novaleadnexa.in/api/v1/tenants/seed-demo` without token -> `401`
   - `GET https://novaleadnexa.in/uploads/<known-lead-doc>` without token -> `401`
   - Login page organization logo -> `200`
3. **Backup Script & Scheduling:**
   - Follow [`docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md) with `PGDATABASE=appdb EXPECTED_PGDATABASE=appdb` and perform one isolated scratch-DB restore drill before relying on backups.

---

## 5. Historical Plaintext Password Cleanup (**BLOCKED Pending Explicit Approval**)

- **Risk:** Prior to Phase 1, user creation/updates wrote plaintext passwords into `users.plain_password` in production `appdb`.
- **Current Protection:** Phase 1 ensures API endpoints (`/auth/me`, `/auth/users`, `POST/PUT /auth/users`) NEVER return `plainPassword`, and all new/updated users store `plain_password = NULL` with bcrypt cost `12` in `password_hash`.
- **Deferred Cleanup Procedure (Execute ONLY after a verified `appdb` backup & explicit owner approval):**
  1. Take and verify a fresh `appdb` backup using `backup.sh`.
  2. Confirm every user has a valid bcrypt `password_hash` (`SELECT COUNT(*) FROM users WHERE password_hash IS NULL OR password_hash = '';` must return `0`).
  3. Run:
     ```sql
     UPDATE users SET plain_password = NULL WHERE plain_password IS NOT NULL;
     ```
  4. Verify `SELECT COUNT(*) FROM users WHERE plain_password IS NOT NULL;` returns `0`.
- **Status:** **BLOCKED pending explicit approval**.
