# NovaLeadNexa / inkCRM — PostgreSQL Backup & Restore Runbook

**Application:** NovaLeadNexa (`https://novaleadnexa.in`)  
**Production Database:** `appdb` (PostgreSQL 18 on VPS host)  
**Backup Script:** [`backup.sh`](file:///d:/project%20zaid/inkcrm%20bank/backup.sh)

> [!CAUTION]
> Never run a restore directly against the live `appdb` without first stopping `inkcrm-backend` (or restoring to an isolated scratch database first to validate the dump). Never print or log `DATABASE_URL` or database passwords.

---

## 1. Required Environment Variables

`backup.sh` **refuses to run** unless database selection is explicitly configured. It **never** falls back to `inkcrm`.

| Variable | Required | Purpose |
| :--- | :--- | :--- |
| `DATABASE_URL` | One of `DATABASE_URL` or `PGDATABASE` | Full PostgreSQL URI pointing to `appdb` (e.g., sourced from `/home/deploy/project-zaid-fmcg/backend/.env`) |
| `PGDATABASE` | Alternative to `DATABASE_URL` | Explicit database name (`appdb`), paired with `PGHOST`, `PGPORT`, `PGUSER`, and `.pgpass` / peer auth |
| `EXPECTED_PGDATABASE` | Recommended (`appdb`) | Strict assertion — aborts immediately if the resolved database name does not match `appdb` |
| `BACKUP_DIR` | Optional (default `/var/backups/inkcrm`) | Destination directory with `0700` / `0600` permissions |
| `RETENTION_DAYS` | Optional (default `14`) | Automatically removes older `novaleadnexa_<db>_*.sql.gz` files after a verified backup succeeds |
| `ALLOW_LEGACY_INKCRM_DB` | Optional (default `false`) | Safety lock: blocks `inkcrm` unless explicitly set to `true` |

---

## 2. Creating a Verified Backup

### Option A — Using `backup.sh` with `sudo -u postgres` (Peer Auth, Zero Password Exposure)

```bash
sudo -u postgres \
  PGDATABASE=appdb \
  EXPECTED_PGDATABASE=appdb \
  BACKUP_DIR=/var/backups/inkcrm \
  RETENTION_DAYS=14 \
  /home/deploy/project-zaid-fmcg/backup.sh
```

### Option B — Using `backup.sh` with `DATABASE_URL` from `.env`

```bash
set -a
source /home/deploy/project-zaid-fmcg/backend/.env
set +a
EXPECTED_PGDATABASE=appdb \
BACKUP_DIR=/var/backups/inkcrm \
  /home/deploy/project-zaid-fmcg/backup.sh
```

### What `backup.sh` Automatically Verifies Before Marking Success
1. Target database is explicitly set and is **not** accidentally `inkcrm`.
2. Target database matches `EXPECTED_PGDATABASE` (when provided).
3. `pg_dump --no-owner --no-privileges` exits `0` (`set -euo pipefail`).
4. Archive file is non-empty (`-s`).
5. Archive passes `gzip -t` checksum verification.
6. Archive header contains `"PostgreSQL database dump"`.
7. File is written atomically via temp file + `mv` with `chmod 600`.

---

## 3. Verifying an Existing Backup Archive (Read-Only)

Run these checks without touching live `appdb`:

```bash
BACKUP_FILE="/var/backups/inkcrm/novaleadnexa_appdb_<TIMESTAMP>.sql.gz"

# 1. File permissions and size
ls -lh "$BACKUP_FILE"

# 2. Gzip CRC / integrity test
gzip -t "$BACKUP_FILE" && echo "GZIP_OK"

# 3. Verify PostgreSQL header & critical tables exist inside the dump
gzip -dc "$BACKUP_FILE" | head -n 25
gzip -dc "$BACKUP_FILE" | grep -E "^CREATE TABLE public\.(organizations|users|roles|module_definitions|custom_records|statuses|activities|audit_logs|documents)"
```

---

## 4. Non-Destructive Restore Drill (Isolated Scratch Database)

Always verify restorability into a separate temporary database **before** relying on a backup for disaster recovery or schema migrations:

```bash
BACKUP_FILE="/var/backups/inkcrm/novaleadnexa_appdb_<TIMESTAMP>.sql.gz"
SCRATCH_DB="appdb_restore_test"

# 1. Create clean scratch database
sudo -u postgres createdb "$SCRATCH_DB"

# 2. Restore dump into scratch database (stop on first error)
gzip -dc "$BACKUP_FILE" | sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$SCRATCH_DB" > /dev/null

# 3. Run recovery verification queries on scratch database
sudo -u postgres psql -d "$SCRATCH_DB" -c "
SELECT 'organizations' AS tbl, COUNT(*) FROM organizations
UNION ALL SELECT 'users', COUNT(*) FROM users
UNION ALL SELECT 'roles', COUNT(*) FROM roles
UNION ALL SELECT 'custom_records', COUNT(*) FROM custom_records
UNION ALL SELECT 'statuses', COUNT(*) FROM statuses
UNION ALL SELECT 'activities', COUNT(*) FROM activities
UNION ALL SELECT 'documents', COUNT(*) FROM documents;
"

# 4. Drop scratch database after verification so VPS disk space is freed immediately
sudo -u postgres dropdb "$SCRATCH_DB"
```

---

## 5. Production Recovery Procedure (Emergency Only)

> [!WARNING]
> Only perform a live production restore after taking a safety snapshot of the current state (if possible) and receiving explicit maintenance approval.

1. **Stop backend traffic** (keeps Nginx & other VPS projects completely unaffected):
   ```bash
   pm2 stop inkcrm-backend
   ```
2. **Terminate active connections to `appdb`** (strictly scoped to `appdb`):
   ```bash
   sudo -u postgres psql -d postgres -c "
   SELECT pg_terminate_backend(pid)
   FROM pg_stat_activity
   WHERE datname = 'appdb' AND pid <> pg_backend_pid();
   "
   ```
3. **Restore into a newly prepared database and swap (safest zero-partial-state method)**:
   ```bash
   BACKUP_FILE="/var/backups/inkcrm/novaleadnexa_appdb_<TIMESTAMP>.sql.gz"

   sudo -u postgres createdb appdb_restored -O appuser
   gzip -dc "$BACKUP_FILE" | sudo -u postgres psql -v ON_ERROR_STOP=1 -d appdb_restored > /dev/null
   sudo -u postgres psql -d appdb_restored -c "REASSIGN OWNED BY postgres TO appuser;"

   # Swap databases atomically
   sudo -u postgres psql -d postgres -c "ALTER DATABASE appdb RENAME TO appdb_pre_restore;"
   sudo -u postgres psql -d postgres -c "ALTER DATABASE appdb_restored RENAME TO appdb;"
   ```
4. **Restart backend and verify health**:
   ```bash
   pm2 start inkcrm-backend
   sleep 3
   curl -fsS http://127.0.0.1:5000/ready
   curl -fsS http://127.0.0.1:5000/health
   ```
   Confirm `databaseEngine` is `"postgresql"` and `status` is `"READY"` / `"UP"`.
5. **Post-Recovery Validation Checks**:
   - Confirm row counts in `organizations`, `users`, `roles`, `custom_records`, `statuses`, `documents`, and `activities`.
   - Confirm `pg_indexes` on `custom_records` shows all expected performance indexes and `0` invalid indexes (`indisvalid = false`).
   - Log in to `https://novaleadnexa.in` as Main Admin and verify Dashboard, Leads, Campaigns, Reports, and Document downloads.
   - Once verified, drop `appdb_pre_restore` to reclaim VPS disk space:
     ```bash
     sudo -u postgres dropdb appdb_pre_restore
     ```

---

## 6. Recommended Cron Schedule (When Approved for VPS)

```cron
# Daily 02:30 UTC verified backup of appdb (14-day retention)
30 2 * * * postgres PGDATABASE=appdb EXPECTED_PGDATABASE=appdb BACKUP_DIR=/var/backups/inkcrm RETENTION_DAYS=14 /home/deploy/project-zaid-fmcg/backup.sh >> /var/log/inkcrm-backup.log 2>&1
```
