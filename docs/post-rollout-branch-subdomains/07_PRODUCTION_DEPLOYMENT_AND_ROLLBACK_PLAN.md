# 07 — PRODUCTION DEPLOYMENT & ROLLBACK PLAN
## Branch Subdomains + Nginx Wildcard Routing + Free Wildcard SSL

**Target VPS:** `srv2076187` (`187.126.116.49`)  
**Target Domain:** `novaleadnexa.in`, `www.novaleadnexa.in`, `*.novaleadnexa.in`  
**PM2 Process:** `inkcrm-backend` (port `5000`)  
**Database:** PostgreSQL 18.7 (`appdb`, owned by `appuser`)  
**Nginx File:** `/etc/nginx/sites-available/zaid`  
**Execution Status:** **HELD AT MANDATORY STOP GATE — ZERO PRODUCTION OPERATIONS EXECUTED**

---

## 1. Prepared Nginx Configuration (`/etc/nginx/sites-available/zaid`)

**Important Safety Notes:**
- Touches **only** `/etc/nginx/sites-available/zaid` (always backed up first to `/etc/nginx/sites-available/zaid.bak.<timestamp>` outside `/etc/nginx/sites-enabled/`).
- Preserves all 8 unrelated enabled sites (`asif.qelvora.in`, `bellarynow.com`, `deliverycaptain-bellarynow`, `frontlinebazaar.com`, `nalanda.qelvora.in`, `qelvora-staging.conf`, `school-erp.conf`, `voicecall.qelvora.in.conf`).
- Overwrites any client-forged `X-Forwarded-Host` at Nginx and passes canonical `$host` via `proxy_set_header Host $host;` to `127.0.0.1:5000` (where Express trusts `loopback` only and validates `Host` strictly).

```nginx
server {
    listen 443 ssl;
    server_name novaleadnexa.in www.novaleadnexa.in *.novaleadnexa.in;

    ssl_certificate /etc/lego/certificates/novaleadnexa.in.crt;
    ssl_certificate_key /etc/lego/certificates/novaleadnexa.in.key;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;

    client_max_body_size 200M;
    proxy_read_timeout 300s;
    proxy_send_timeout 300s;

    location / {
        proxy_pass http://127.0.0.1:5000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}

server {
    listen 80;
    server_name novaleadnexa.in www.novaleadnexa.in *.novaleadnexa.in;
    return 301 https://$host$request_uri;
}
```

---

## 2. Controlled Production Rollout Sequence (ONLY After Explicit Approval)

### Gate 1 — Consolidated Git Release (Local)
1. Stage ONLY the approved enhancement source, SQL migration, test, and doc files (excluding all `backend/dist/**/*.js` generated files and zero secrets).
2. Commit on `main` and fast-forward push via `git push origin main`.

### Gate 2 — Production Deployment (VPS `srv2076187`)
1. **Fresh Pre-Deployment Backup:** Create & SHA-256 verify a fresh `appdb` backup (`-Fc -Z 6`, `chmod 600`, `pg_restore --list`), preserving existing Gate 3 and Pre-Phase-7 backups.
2. **Issue Free Wildcard SSL via Lego + Hostinger DNS-01** (per `06_FREE_WILDCARD_SSL_LEGO_HOSTINGER_RUNBOOK.md`) and verify `/etc/lego/certificates/novaleadnexa.in.{crt,key}` SANs contain `novaleadnexa.in` + `*.novaleadnexa.in`.
3. **Sync Approved Release Commit:** `cd /home/deploy/project-zaid-fmcg && git pull --ff-only origin main` (preserving `backend/.env.backup` and `backend/src/app.ts.backup`).
4. **Apply Additive Subdomain Migration under `SET ROLE appuser`:**
   ```bash
   sudo -u postgres psql -v ON_ERROR_STOP=1 -d appdb -c "SET ROLE appuser;" < /home/deploy/project-zaid-fmcg/backend/sql/2027-01-01_post_rollout_branch_subdomains.sql
   ```
   Verify `branches.subdomain` exists, `uq_branches_subdomain` & `idx_branches_org_subdomain` are valid (`0` invalid indexes), and `tableowner = 'appuser'`. *(Zero automatic branches, user assignments, or record updates.)*
5. **Build Backend & Frontend:**
   - `cd /home/deploy/project-zaid-fmcg/backend && npm run build`
   - `cd /home/deploy/project-zaid-fmcg/frontend && npm run build`
6. **Restart ONLY `inkcrm-backend`:** `pm2 restart inkcrm-backend` (verify `/ready`, `/health`, zero startup errors, other 6 PM2 apps untouched).
7. **Update `/etc/nginx/sites-available/zaid`:**
   - Back up existing file: `cp -a /etc/nginx/sites-available/zaid /root/zaid.nginx.bak.$(date -u +%Y%m%d_%H%M%S)`
   - Write prepared config above.
   - Validate with `nginx -t` (abort immediately if non-zero!).
   - Graceful reload only: `systemctl reload nginx` (zero downtime for all other sites).
8. **Enable Lego Renewal Systemd Timer** (`lego-novaleadnexa-renew.timer`) and run dry-run verification.
9. **Post-Deployment Verification:**
   - Verify HTTPS `200` on `https://novaleadnexa.in` and TLS SAN check on `bellary.novaleadnexa.in` & `bangalore.novaleadnexa.in`.
   - Verify `GET https://novaleadnexa.in/api/v1/branches/resolve-host` returns `main_domain` (`200`), and `GET https://unknown999.novaleadnexa.in/api/v1/branches/resolve-host` returns `unknown_subdomain` (`404`).
   - Verify owner can assign subdomains (`bellary`, `bangalore`) in Branch Management UI and complete live browser UAT across Main Admin, Branch Admin, and Employee logins.

---

## 3. Complete Rollback Procedure (Zero Data Loss)

1. **Nginx + SSL Instant Rollback (<5s):**
   ```bash
   cp -a /root/zaid.nginx.bak.<TIMESTAMP> /etc/nginx/sites-available/zaid
   nginx -t && systemctl reload nginx
   ```
   *(Restores exact previous `/etc/letsencrypt/live/novaleadnexa.in/` cert and `novaleadnexa.in www.novaleadnexa.in` routing immediately.)*
2. **Application Rollback (~30s, Zero DB Loss):**
   - Check out `1836197b42074a804a3f2d1480f98751130c2de0`, rebuild `backend` & `frontend`, run `pm2 restart inkcrm-backend`. Because `branches.subdomain` is nullable, commit `1836197` runs cleanly without touching the database.
3. **Optional Schema Rollback (ONLY With Explicit Owner Approval):**
   - Run `backend/sql/2027-01-01_post_rollout_branch_subdomains_rollback.sql` (drops only `subdomain` column and its 2 indexes; 0 rows lost).
   - Never automatically restore over live `appdb`.
