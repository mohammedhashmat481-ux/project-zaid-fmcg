# 06 — FREE WILDCARD SSL SETUP & RENEWAL RUNBOOK
## Let's Encrypt + Lego (`>= v4.27.0`) + Hostinger DNS-01 (100% Free & Open-Source)

**Target Domains:** `novaleadnexa.in` and `*.novaleadnexa.in`  
**VPS Host:** `srv2076187` (Ubuntu 26.04 x86_64)  
**ACME Client:** `go-acme/lego` (MIT-licensed free open-source Go binary; Hostinger DNS provider added in **`v4.27.0`**)  
**DNS Provider:** `--dns hostinger` (uses `HOSTINGER_API_TOKEN` via Let's Encrypt DNS-01 challenge)  
**Execution Status:** **PREPARED ONLY — NOT EXECUTED ON PRODUCTION** (awaits explicit owner approval)

---

## 1. Security & Zero-Disruption Guarantees

1. **Zero Paid Services:** Uses free Let's Encrypt production CA + free MIT-licensed `lego` binary + your existing Hostinger DNS.
2. **Existing Certbot Certificate Untouched During Issuance:** Your current live certificate at `/etc/letsencrypt/live/novaleadnexa.in/` (valid until `2027-03-19`) remains live and serving traffic while Lego issues the wildcard certificate into `/etc/lego/certificates/`. Nginx is switched ONLY after the new wildcard cert is verified on disk!
3. **Root-Only Credential Protection:** The Hostinger API token is stored strictly in `/etc/lego/hostinger.env` (`chmod 600`, `root:root`), never committed to Git, never passed on a process command line (`ps`), and never printed in logs.
4. **Failure-Safe Renewal:** The renewal hook validates the certificate file (`openssl x509 -noout -checkend`) AND validates Nginx syntax (`nginx -t`) before running `systemctl reload nginx`. If renewal fails, Nginx keeps serving the existing valid certificate untouched and logs a clear error.

---

## 2. Step 1 — Install Lego (`>= v4.27.0`) & Verify Hostinger Provider Support (VPS)

```bash
# 1. Fetch latest Lego Linux amd64 release (>= v4.27.0) from official GitHub releases
LEGO_TAG="$(curl -fsSL https://api.github.com/repos/go-acme/lego/releases/latest | grep -oE '"tag_name":\s*"v[^"]+"' | cut -d'"' -f4)"
echo "Latest Lego release: ${LEGO_TAG}"

# Verify minimum version >= v4.27.0 before installing
dpkg --compare-versions "${LEGO_TAG#v}" ge "4.27.0" || { echo "ERROR: Lego ${LEGO_TAG} is older than v4.27.0"; exit 1; }

TMP_DIR="$(mktemp -d)"
curl -fsSL "https://github.com/go-acme/lego/releases/download/${LEGO_TAG}/lego_${LEGO_TAG}_linux_amd64.tar.gz" -o "${TMP_DIR}/lego.tar.gz"
tar -xzf "${TMP_DIR}/lego.tar.gz" -C "${TMP_DIR}" lego
install -m 0755 -o root -g root "${TMP_DIR}/lego" /usr/local/bin/lego
rm -rf "${TMP_DIR}"

# 2. Verify installed version and Hostinger DNS provider support
/usr/local/bin/lego --version
/usr/local/bin/lego dnshelp -c hostinger
```

---

## 3. Step 2 — Store Hostinger API Token Securely (Root-Only, Never Printed)

Create your API token in **Hostinger hPanel → Account → API** (DNS management scope), then write it strictly into `/etc/lego/hostinger.env` without echoing it to terminal history:

```bash
install -d -m 0700 -o root -g root /etc/lego
umask 077
read -rsp "Paste HOSTINGER_API_TOKEN (hidden): " H_TOKEN
echo ""
cat > /etc/lego/hostinger.env <<EOF
HOSTINGER_API_TOKEN=${H_TOKEN}
HOSTINGER_PROPAGATION_TIMEOUT=180
HOSTINGER_POLLING_INTERVAL=5
HOSTINGER_TTL=120
EOF
unset H_TOKEN
chmod 600 /etc/lego/hostinger.env
chown root:root /etc/lego/hostinger.env
ls -la /etc/lego/hostinger.env
```

---

## 4. Step 3 — Issue Initial Wildcard Certificate (Staging Dry-Run First, Then Production)

```bash
# A. Optional staging dry-run first (verifies Hostinger API + DNS-01 without touching rate limits)
bash -euo pipefail -c '
set -a; source /etc/lego/hostinger.env; set +a
/usr/local/bin/lego \
  --server https://acme-staging-v02.api.letsencrypt.org/directory \
  --accept-tos \
  --email "admin@novaleadnexa.in" \
  --dns hostinger \
  --dns.resolvers 1.1.1.1:53 \
  --dns.resolvers 8.8.8.8:53 \
  --domains "novaleadnexa.in" \
  --domains "*.novaleadnexa.in" \
  --path /tmp/lego-staging-test \
  run
rm -rf /tmp/lego-staging-test
echo "STAGING DNS-01 DRY-RUN PASSED"
'

# B. Issue real production Let's Encrypt wildcard certificate into /etc/lego
bash -euo pipefail -c '
set -a; source /etc/lego/hostinger.env; set +a
/usr/local/bin/lego \
  --accept-tos \
  --email "admin@novaleadnexa.in" \
  --dns hostinger \
  --dns.resolvers 1.1.1.1:53 \
  --dns.resolvers 8.8.8.8:53 \
  --key-type ec256 \
  --domains "novaleadnexa.in" \
  --domains "*.novaleadnexa.in" \
  --path /etc/lego \
  run
chmod 600 /etc/lego/certificates/novaleadnexa.in.key
chmod 644 /etc/lego/certificates/novaleadnexa.in.crt
openssl x509 -in /etc/lego/certificates/novaleadnexa.in.crt -noout -subject -issuer -dates -ext subjectAltName
'
```

Expected output paths:
- Fullchain certificate: `/etc/lego/certificates/novaleadnexa.in.crt`
- Private key: `/etc/lego/certificates/novaleadnexa.in.key`
- SANs verified: `DNS:novaleadnexa.in, DNS:*.novaleadnexa.in`

---

## 5. Step 4 — Automated Renewal Script, Validation Hook & Systemd Timer

### A. Safe Post-Renewal Hook (`/usr/local/sbin/lego-novaleadnexa-reload.sh`)
Validates the renewed cert AND Nginx config before reloading (zero risk of reloading a broken cert/config):

```bash
cat > /usr/local/sbin/lego-novaleadnexa-reload.sh <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
CERT="/etc/lego/certificates/novaleadnexa.in.crt"
KEY="/etc/lego/certificates/novaleadnexa.in.key"

test -s "${CERT}" && test -s "${KEY}"
chmod 600 "${KEY}"
chmod 644 "${CERT}"
# Verify certificate is valid for at least the next 24 hours
openssl x509 -in "${CERT}" -noout -checkend 86400
# Verify Nginx syntax before reloading (never disrupts live traffic on failure)
nginx -t
systemctl reload nginx
logger -t lego-renew "Validated and reloaded Nginx with renewed wildcard certificate for novaleadnexa.in"
EOF
chmod 700 /usr/local/sbin/lego-novaleadnexa-reload.sh
```

### B. Systemd Service & Twice-Daily Timer (`/etc/systemd/system/lego-novaleadnexa-renew.{service,timer}`)

```bash
cat > /etc/systemd/system/lego-novaleadnexa-renew.service <<'EOF'
[Unit]
Description=Renew Let's Encrypt Wildcard SSL for novaleadnexa.in via Lego + Hostinger DNS-01
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/lego/hostinger.env
ExecStart=/usr/local/bin/lego --accept-tos --email admin@novaleadnexa.in --dns hostinger --dns.resolvers 1.1.1.1:53 --dns.resolvers 8.8.8.8:53 --key-type ec256 --domains novaleadnexa.in --domains *.novaleadnexa.in --path /etc/lego renew --days 30 --renew-hook /usr/local/sbin/lego-novaleadnexa-reload.sh
EOF

cat > /etc/systemd/system/lego-novaleadnexa-renew.timer <<'EOF'
[Unit]
Description=Twice-daily renewal check for novaleadnexa.in wildcard SSL

[Timer]
OnCalendar=*-*-* 03,15:17:00
RandomizedDelaySec=1800
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now lego-novaleadnexa-renew.timer
systemctl list-timers lego-novaleadnexa-renew.timer
```

---

## 6. Step 5 — Renewal Verification & Certificate Expiry Monitoring

```bash
# 1. Test renewal service dry-run (when >30 days remaining, exits 0 without re-issuing)
systemctl start lego-novaleadnexa-renew.service
journalctl -u lego-novaleadnexa-renew.service -n 20 --no-pager

# 2. Verify live TLS certificate expiry & SANs over HTTPS
echo | openssl s_client -servername bellary.novaleadnexa.in -connect 127.0.0.1:443 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates -ext subjectAltName

# 3. Alerting check (returns non-zero if cert expires within 14 days — can be wired into cron/monitoring)
openssl x509 -in /etc/lego/certificates/novaleadnexa.in.crt -noout -checkend $((14 * 86400)) \
  && echo "SSL_OK (>14 days remaining)" || echo "SSL_EXPIRING_SOON"
```

*(Note: Once the Lego wildcard cert is live and verified in `/etc/nginx/sites-available/zaid`, optionally remove/disable only `/etc/letsencrypt/renewal/novaleadnexa.in.conf` so Certbot does not conflict with Lego while leaving all other 9 Certbot certificates on the VPS 100% untouched.)*
