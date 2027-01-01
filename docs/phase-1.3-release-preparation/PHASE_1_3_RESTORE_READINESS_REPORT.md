# NovaLeadNexa / inkCRM — Phase 1.3 Isolated Restore Readiness Report

**Current Restore Readiness Status:** **NOT VERIFIED** (Isolated restore drill has **not** yet been executed on the VPS; procedure is prepared below for safe manual execution prior to deployment approval)

> [!CAUTION]
> **NEVER restore over production `appdb`.** The procedure below creates a separately named temporary database (`appdb_restore_verify_*`), restores into it with `--exit-on-error`, checks tables/counts/extensions, and documents cleanup separately.

---

## 1. Pre-Restore Read-Only Inspection of Production `appdb` Metadata (Owner & Extensions)

Before running an isolated restore drill, inspect the owner and installed extensions on `appdb` (strictly read-only):

```bash
sudo -u postgres psql -d appdb -c "
SELECT d.datname AS database, pg_catalog.pg_get_userbyid(d.datdba) AS owner
FROM pg_catalog.pg_database d
WHERE d.datname = 'appdb';
" && \
sudo -u postgres psql -d appdb -c "
SELECT extname, extversion FROM pg_extension ORDER BY extname;
"
```

---

## 2. Isolated Restore Verification Procedure (Owner Manual Execution — Separate Temporary Database Only)

```bash
sudo bash -c '
set -euo pipefail

LATEST_DUMP="$(ls -t /var/backups/inkcrm/novaleadnexa_appdb_*.dump | head -n 1)"
if [ -z "${LATEST_DUMP}" ] || [ ! -f "${LATEST_DUMP}" ]; then
  echo "ERROR: No appdb .dump backup found in /var/backups/inkcrm" >&2
  exit 1
fi

# Verify checksum first
sha256sum -c "${LATEST_DUMP}.sha256"

# Verify >= 10 GB free before restoring ~2 GB temporary DB
AVAIL_GB="$(df -BG --output=avail / | tail -1 | tr -dc "0-9")"
if [ "${AVAIL_GB}" -lt 10 ]; then
  echo "ERROR: Insufficient free disk space (${AVAIL_GB} GB) for isolated restore drill." >&2
  exit 1
fi

TEST_DB="appdb_restore_verify_$(date -u +%Y%m%d_%H%M%S)"
echo "Creating isolated temporary database: ${TEST_DB} (owner: appuser)..."
sudo -u postgres createdb -O appuser "${TEST_DB}"

echo "Restoring ${LATEST_DUMP} into ${TEST_DB} with --exit-on-error..."
sudo -u postgres pg_restore --exit-on-error --no-owner --no-privileges --role=appuser -d "${TEST_DB}" "${LATEST_DUMP}"

echo "=== VERIFYING EXTENSIONS IN ${TEST_DB} ==="
sudo -u postgres psql -d "${TEST_DB}" -c "SELECT extname, extversion FROM pg_extension ORDER BY extname;"

echo "=== VERIFYING CORE TABLES & RECORD COUNTS IN ${TEST_DB} ==="
sudo -u postgres psql -d "${TEST_DB}" -c "
SELECT '\''organizations'\'' AS table_name, COUNT(*) AS rows FROM organizations
UNION ALL SELECT '\''roles'\'', COUNT(*) FROM roles
UNION ALL SELECT '\''users'\'', COUNT(*) FROM users
UNION ALL SELECT '\''module_definitions'\'', COUNT(*) FROM module_definitions
UNION ALL SELECT '\''custom_records'\'', COUNT(*) FROM custom_records
UNION ALL SELECT '\''statuses'\'', COUNT(*) FROM statuses
UNION ALL SELECT '\''activities'\'', COUNT(*) FROM activities
UNION ALL SELECT '\''audit_logs'\'', COUNT(*) FROM audit_logs
UNION ALL SELECT '\''documents'\'', COUNT(*) FROM documents
UNION ALL SELECT '\''notifications'\'', COUNT(*) FROM notifications;
"

echo "=== VERIFYING INDEX VALIDITY IN ${TEST_DB} ==="
sudo -u postgres psql -d "${TEST_DB}" -c "
SELECT COUNT(*) AS total_indexes,
       COUNT(*) FILTER (WHERE NOT indisvalid) AS invalid_indexes
FROM pg_index;
"

echo "ISOLATED RESTORE DRILL PASSED ON ${TEST_DB}."
echo "Run the separate cleanup command when ready to drop ${TEST_DB} and free ~2 GB."
'
```

---

## 3. Pass Criteria for Isolated Restore Drill

Mark Restore Readiness **PASS** only when ALL of the following are observed:
1. `sha256sum -c` returns `OK`.
2. `pg_restore --exit-on-error` exits with code **`0`** (zero restore errors).
3. All 10 core CRM tables exist with non-zero expected row counts matching production `appdb`.
4. `invalid_indexes = 0`.
5. Production `appdb` was never modified or interrupted.

---

## 4. Separate Temporary Database Cleanup Procedure (Run After Reviewing Counts)

Once you have verified the row counts and confirmed the restore drill passed, drop ONLY the temporary `appdb_restore_verify_*` database to immediately reclaim ~2 GB of VPS disk space:

```bash
# List temporary verification databases first (read-only check)
sudo -u postgres psql -d postgres -c "SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database WHERE datname LIKE 'appdb_restore_verify_%';"

# Drop the specific temporary database (replace <TEST_DB_NAME> with exact name printed above — NEVER 'appdb')
sudo -u postgres dropdb "<TEST_DB_NAME>" && df -h /
```
