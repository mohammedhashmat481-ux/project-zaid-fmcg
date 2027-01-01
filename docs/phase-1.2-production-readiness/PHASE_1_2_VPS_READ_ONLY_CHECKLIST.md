# NovaLeadNexa / inkCRM — Phase 1.2 Production Pre-Deployment & VPS Read-Only Checklist

> [!IMPORTANT]
> **STRICTLY READ-ONLY.** None of the commands below modify services, databases, Nginx, PM2, `.env` files, or customer data. None of the commands print passwords, JWT secrets, or connection strings. **Do NOT paste secrets into chat.**

---

## 1. Complete 14-Point Pre-Deployment Checklist

| # | Checklist Item | Required Pass Condition | Current Status |
| :---: | :--- | :--- | :---: |
| 1 | Production backup exists | Verified recent `novaleadnexa_appdb_*.sql.gz` archive in `/var/backups/inkcrm` | **NOT VERIFIED** |
| 2 | Backup integrity verified | `gzip -t` passes + non-empty + `"PostgreSQL database dump"` header present | **NOT VERIFIED** |
| 3 | Restore readiness | Isolated scratch-DB restore drill (`appdb_restore_test`) succeeds and is dropped afterward | **NOT VERIFIED** |
| 4 | Production database identity | Confirmed target DB is `appdb` on PostgreSQL 18 (not `inkcrm`) | **NOT VERIFIED** |
| 5 | `NODE_ENV` verification | `NODE_ENV=production` in PM2 (`inkcrm-backend`) and/or `backend/.env` | **NOT VERIFIED** |
| 6 | `DATABASE_URL` verification | Set in `backend/.env` and targets `/appdb` (verified without printing credentials) | **NOT VERIFIED** |
| 7 | `JWT_SECRET` verification | Set, `>= 32` chars, and **NOT** the `.env.example` placeholder (verified without printing value) | **NOT VERIFIED** |
| 8 | `JWT_REFRESH_SECRET` verification | Set, `>= 32` chars, and **NOT** the `.env.example` placeholder (verified without printing value) | **NOT VERIFIED** |
| 9 | `ALLOW_DEMO_SEED` verification | Unset or not `'true'` | **NOT VERIFIED** |
| 10 | Nginx `/uploads/` routing | Proxied to `http://127.0.0.1:5000` (NOT served directly from disk via `alias` or `root`) | **NOT VERIFIED** |
| 11 | PM2 current configuration | `inkcrm-backend` online, single fork instance, no duplicate `deploy` PM2 daemon on `:5000` | **NOT VERIFIED** |
| 12 | Existing application health | `http://127.0.0.1:5000/ready` and `/health` return `200` | **NOT VERIFIED** |
| 13 | Available disk space | Sufficient free space (`>= 5 GB` free on `/`) for build + temporary backup | **NOT VERIFIED** |
| 14 | Rollback readiness | Current VPS Git commit hash recorded (`git rev-parse HEAD`) + clean rollback path confirmed | **NOT VERIFIED** |

---

## 2. Exact Read-Only Commands for Owner Execution on VPS Web Console

Run these **read-only** commands in the VPS Web Console and share only the safe summary outputs (they never output passwords or secrets).

### Check A — Git Baseline, PM2 Status, Port 5000 & Disk Space
```bash
echo "=== 1. GIT STATE ===" && \
cd /home/deploy/project-zaid-fmcg && \
git branch --show-current && git rev-parse --short HEAD && git status -s && \
echo "=== 2. PM2 STATUS ===" && \
pm2 list && \
pm2 jlist | node -e "const p=JSON.parse(require('fs').readFileSync(0,'utf8')).find(x=>x.name==='inkcrm-backend'); console.log(p ? {name:p.name,status:p.pm2_env.status,nodeEnv:p.pm2_env.NODE_ENV,restarts:p.pm2_env.restart_time,cwd:p.pm2_env.pm_cwd,script:p.pm2_env.pm_exec_path,memMB:Math.round(p.monit.memory/1048576)} : 'NOT_FOUND');" && \
echo "=== 3. PORT 5000 LISTENER ===" && \
ss -tlnp | grep :5000 && \
echo "=== 4. DISK SPACE ===" && \
df -h /
```

### Check B — Safe Environment Variable Presence Check (Zero Secret Exposure)
```bash
node -e '
const fs = require("fs");
const p = "/home/deploy/project-zaid-fmcg/backend/.env";
if (!fs.existsSync(p)) { console.log({ envFileExists: false }); process.exit(0); }
const txt = fs.readFileSync(p, "utf8");
const get = (k) => {
  const m = txt.match(new RegExp("^\\s*" + k + "\\s*=\\s*(.*?)\\s*$", "m"));
  return m ? m[1].replace(/^["'\'']|["'\'']$/g, "").trim() : "";
};
const dbUrl = get("DATABASE_URL") || get("POSTGRES_URL");
const jwtS = get("JWT_SECRET");
const jwtR = get("JWT_REFRESH_SECRET");
console.log({
  envFileExists: true,
  NODE_ENV: get("NODE_ENV") || "(unset in .env; check PM2)",
  DATABASE_URL_SET: Boolean(dbUrl),
  DATABASE_IS_APPDB: /\/appdb(\?|$)/.test(dbUrl),
  JWT_SECRET_SET: Boolean(jwtS),
  JWT_SECRET_LEN: jwtS.length,
  JWT_SECRET_IS_EXAMPLE_DEFAULT: jwtS === "super_secret_jwt_access_token_key_12345",
  JWT_REFRESH_SECRET_SET: Boolean(jwtR),
  JWT_REFRESH_SECRET_LEN: jwtR.length,
  JWT_REFRESH_SECRET_IS_EXAMPLE_DEFAULT: jwtR === "super_secret_jwt_refresh_token_key_54321",
  ALLOW_DEMO_SEED_SAFE: get("ALLOW_DEMO_SEED").toLowerCase() !== "true",
  ENCRYPTION_KEY_SET: Boolean(get("ENCRYPTION_KEY"))
});
'
```
> [!WARNING]
> If `JWT_SECRET_SET` or `JWT_REFRESH_SECRET_SET` is `false`, Phase 1 **will fail to authenticate requests** until both variables are configured in `backend/.env`. Note: rotating an existing `JWT_SECRET` signs out active sessions cleanly (users simply log in again); rotating `ENCRYPTION_KEY` would invalidate enrolled Face MFA embeddings, so **do NOT change `ENCRYPTION_KEY`**.

### Check C — Nginx `/uploads/` Routing Inspection (Read-Only)
```bash
echo "=== NGINX SITES REFERENCING NOVALEADNEXA ===" && \
grep -rn "novaleadnexa" /etc/nginx/sites-enabled/ /etc/nginx/conf.d/ 2>/dev/null && \
echo "=== FULL NOVALEADNEXA NGINX CONFIG ===" && \
for f in $(grep -rl "novaleadnexa" /etc/nginx/sites-enabled/ /etc/nginx/conf.d/ 2>/dev/null); do
  echo "--- FILE: $f ---"
  cat "$f"
done
```
**How to interpret Check C:**
- **SAFE (PASS):** `/uploads/` is proxied via `proxy_pass http://127.0.0.1:5000` (either explicitly in `location /uploads` or inherited by `location /`), with **no** `alias` or `root` serving `/uploads/` directly from disk.
- **UNSAFE (REQUIRES APPROVED NGINX FIX BEFORE RELYING ON `/uploads/*` AUTH):** A `location /uploads` block uses `alias /home/deploy/.../uploads;` or `root ...;`, which serves sensitive customer KYC files directly from disk and bypasses Express authentication.

### Check D — PostgreSQL Database Identity, Backup Directory, Cron & App Health (Read-Only)
```bash
echo "=== 1. POSTGRESQL DATABASES & APPDB SIZE ===" && \
sudo -u postgres psql -d appdb -c "SELECT current_database() AS db, version(), pg_size_pretty(pg_database_size('appdb')) AS size;" && \
echo "=== 2. BACKUP DIRECTORY ===" && \
ls -lah /var/backups/inkcrm 2>/dev/null || echo "Directory /var/backups/inkcrm does not exist yet" && \
echo "=== 3. BACKUP CRON JOBS ===" && \
(crontab -l 2>/dev/null || true; sudo -u postgres crontab -l 2>/dev/null || true; grep -rn "backup\|pg_dump\|appdb" /etc/cron* 2>/dev/null || true) && \
echo "=== 4. LIVE APPLICATION HEALTH ===" && \
curl -sS http://127.0.0.1:5000/ready && echo "" && \
curl -sS http://127.0.0.1:5000/health | head -c 400 && echo ""
```
