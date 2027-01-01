# NovaLeadNexa / inkCRM — Phase 1.3 Production Database Backup Preparation

**Target Database:** `appdb` (PostgreSQL 18.7 on VPS host)  
**Observed Database Size:** `1,966 MB` (~2.0 GB uncompressed)  
**Observed Free VPS Disk Space:** `75 GB` free on `/` (`22 GB / 96 GB`, 23% used — verified after Docker build cache cleanup)  
**Backup Readiness Status:** **PASS (Procedure Prepared & Space Verified)** | **Live Production Backup Execution: NOT VERIFIED (Pending Manual Owner Execution)**

---

## 1. Disk Space & Compression Estimate

| Metric | Verified Value | Assessment |
| :--- | :--- | :---: |
| Live `appdb` size | `1,966 MB` (~2.0 GB) | Verified via `pg_database_size('appdb')` |
| Estimated custom-format compressed dump (`-Fc -Z 6`) | `~250 MB – 450 MB` | Typical JSONB/text compression ratio 4–8x |
| Required safety disk threshold before backup | `>= 10 GB` free (covers dump + temporary restore drill + headroom) | **75 GB free** — **PASS** |
| Post-deployment disk conservation | Owner can safely remove temporary pre-deploy backup after release & restore verification (while keeping/scheduling ongoing backup per retention preference) | Supported |

---

## 2. Exact Manual Pre-Deployment Backup Command (Owner Execution Only — DO NOT RUN AUTOMATICALLY)

This command:
- Checks that `/` has **at least 10 GB free** before writing a single byte.
- Explicitly selects **`appdb`** via peer auth (`sudo -u postgres`, **zero passwords or `DATABASE_URL` exposed**).
- Creates a **custom-format compressed backup** (`-Fc -Z 6`, `.dump`) with **`umask 077` / `chmod 600`**.
- Writes atomically via a `.tmp` file and removes the `.tmp` file if anything fails (`set -euo pipefail`).
- Verifies archive structure with **`pg_restore --list`**.
- Records exact byte size and **SHA-256 checksum** into a companion `.sha256` file.
- Does **NOT** delete any existing backup or modify `appdb`.

```bash
sudo bash -c '
set -euo pipefail
umask 077

BACKUP_DIR="/var/backups/inkcrm"
TARGET_DB="appdb"
MIN_FREE_GB=10
TS="$(date -u +%Y-%m-%d_%H-%M-%S_UTC)"
DUMP_FILE="${BACKUP_DIR}/novaleadnexa_${TARGET_DB}_${TS}.dump"
TMP_FILE="${DUMP_FILE}.tmp.$$"

# 1. Verify sufficient free disk space (>= 10 GB)
AVAIL_GB="$(df -BG --output=avail / | tail -1 | tr -dc "0-9")"
echo "Available disk space on /: ${AVAIL_GB} GB (minimum required: ${MIN_FREE_GB} GB)"
if [ "${AVAIL_GB}" -lt "${MIN_FREE_GB}" ]; then
  echo "ERROR: Insufficient disk space to safely back up ${TARGET_DB}." >&2
  exit 1
fi

# 2. Verify target database identity explicitly
ACTUAL_DB="$(sudo -u postgres psql -tAc "SELECT current_database();" -d "${TARGET_DB}")"
if [ "${ACTUAL_DB}" != "appdb" ]; then
  echo "ERROR: Expected database appdb, got ${ACTUAL_DB}." >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"
trap "rm -f \"${TMP_FILE}\"" EXIT

echo "Starting custom-format compressed pg_dump of ${TARGET_DB}..."
sudo -u postgres pg_dump -Fc -Z 6 --no-owner --no-privileges -d "${TARGET_DB}" > "${TMP_FILE}"

# 3. Verify non-empty archive & valid pg_restore table of contents
if [ ! -s "${TMP_FILE}" ]; then
  echo "ERROR: Dump file is empty!" >&2
  exit 1
fi

TOC_LINES="$(pg_restore --list "${TMP_FILE}" | wc -l | tr -d " ")"
if [ "${TOC_LINES}" -lt 20 ]; then
  echo "ERROR: pg_restore --list returned unexpectedly few entries (${TOC_LINES})." >&2
  exit 1
fi

mv "${TMP_FILE}" "${DUMP_FILE}"
chmod 600 "${DUMP_FILE}"

sha256sum "${DUMP_FILE}" > "${DUMP_FILE}.sha256"
chmod 600 "${DUMP_FILE}.sha256"

echo "=== BACKUP VERIFIED ==="
ls -lh "${DUMP_FILE}" "${DUMP_FILE}.sha256"
echo "TOC entries: ${TOC_LINES}"
cat "${DUMP_FILE}.sha256"
'
```

---

## 3. Backup Integrity Re-Verification Command (Read-Only)

Before starting deployment (Step 3 of Deployment Sequence), verify the dump checksum and table of contents:

```bash
LATEST_DUMP="$(ls -t /var/backups/inkcrm/novaleadnexa_appdb_*.dump | head -n 1)" && \
sha256sum -c "${LATEST_DUMP}.sha256" && \
pg_restore --list "${LATEST_DUMP}" | grep -E "TABLE DATA public (organizations|users|roles|module_definitions|custom_records|statuses|activities|audit_logs|documents)"
```

---

## 4. Compatibility with [`backup.sh`](file:///d:/project%20zaid/inkcrm%20bank/backup.sh)

- Once Phase 1 is deployed to `/home/deploy/project-zaid-fmcg/backup.sh`, ongoing scheduled `.sql.gz` backups remain available via [`docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md).
- For the Phase 1 release snapshot specifically, the custom-format `.dump` command above provides faster `pg_restore --list` verification, SHA-256 checksum pinning, and safer isolated restore testing.
