#!/usr/bin/env bash
# ==============================================================================
# NovaLeadNexa / inkCRM PostgreSQL Safe Backup Script
# ==============================================================================
# REQUIRED ENVIRONMENT VARIABLES (provide ONE of the following):
#   1. DATABASE_URL  (recommended, e.g. loaded from backend/.env or environment)
#   2. PGDATABASE    (with optional PGHOST, PGPORT, PGUSER, PGPASSWORD/.pgpass)
#
# OPTIONAL ENVIRONMENT VARIABLES:
#   BACKUP_DIR             Backup directory (default: /var/backups/inkcrm)
#   RETENTION_DAYS         Days to retain old backups (default: 14)
#   EXPECTED_PGDATABASE    Optional strict database-name assertion (e.g. appdb)
#   ALLOW_LEGACY_INKCRM_DB Set to "true" ONLY if intentionally backing up "inkcrm"
#
# SECURITY:
#   - Never defaults silently to "inkcrm".
#   - Fails immediately if database selection is missing or ambiguous.
#   - Never prints DATABASE_URL, passwords, or connection strings.
#   - Verifies gzip archive integrity and SQL dump header before publishing.
# ==============================================================================

set -euo pipefail
umask 077

BACKUP_DIR="${BACKUP_DIR:-/var/backups/inkcrm}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +"%Y-%m-%d_%H-%M-%S_UTC")"

# Require explicit database selection — NEVER fall back to a hardcoded default DB name
if [[ -z "${DATABASE_URL:-}" && -z "${PGDATABASE:-}" ]]; then
  echo "ERROR: Neither DATABASE_URL nor PGDATABASE is set." >&2
  echo "Refusing to guess a default database name (such as 'inkcrm')." >&2
  echo "Export DATABASE_URL (or PGDATABASE/PGUSER/PGHOST) explicitly before running backup.sh." >&2
  exit 1
fi

# Extract database name safely WITHOUT printing credentials or URL
extract_db_name() {
  if [[ -n "${DATABASE_URL:-}" ]]; then
    local without_query="${DATABASE_URL%%\?*}"
    printf '%s' "${without_query##*/}"
  else
    printf '%s' "${PGDATABASE}"
  fi
}

TARGET_DB="$(extract_db_name)"

if [[ -z "$TARGET_DB" ]]; then
  echo "ERROR: Could not determine target database name from configuration." >&2
  exit 1
fi

# Guard against accidentally selecting the legacy/wrong "inkcrm" database
if [[ "$TARGET_DB" == "inkcrm" && "${ALLOW_LEGACY_INKCRM_DB:-false}" != "true" ]]; then
  echo "ERROR: Target database resolved to 'inkcrm', which is blocked by default to prevent backing up the wrong database." >&2
  echo "For production NovaLeadNexa, target database should be 'appdb'." >&2
  echo "If you truly intend to back up 'inkcrm', export ALLOW_LEGACY_INKCRM_DB=true." >&2
  exit 1
fi

# Optional strict assertion (e.g. EXPECTED_PGDATABASE=appdb in production cron)
if [[ -n "${EXPECTED_PGDATABASE:-}" && "$TARGET_DB" != "$EXPECTED_PGDATABASE" ]]; then
  echo "ERROR: Target database '$TARGET_DB' does not match EXPECTED_PGDATABASE='$EXPECTED_PGDATABASE'." >&2
  exit 1
fi

if ! command -v pg_dump >/dev/null 2>&1; then
  echo "ERROR: pg_dump command not found in PATH." >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

SAFE_DB_LABEL="$(printf '%s' "$TARGET_DB" | tr -cd 'A-Za-z0-9_-')"
BACKUP_FILE="${BACKUP_DIR}/novaleadnexa_${SAFE_DB_LABEL}_${TIMESTAMP}.sql.gz"
TMP_FILE="${BACKUP_FILE}.tmp.$$"

cleanup() {
  rm -f "$TMP_FILE"
}
trap cleanup EXIT

echo "========================================================="
echo " Starting NovaLeadNexa PostgreSQL Backup"
echo " Database : ${SAFE_DB_LABEL}"
echo " Timestamp: ${TIMESTAMP}"
echo "========================================================="

# Perform pg_dump cleanly without echoing connection strings or credentials
if [[ -n "${DATABASE_URL:-}" ]]; then
  pg_dump --no-owner --no-privileges --dbname="$DATABASE_URL" | gzip -c > "$TMP_FILE"
else
  pg_dump --no-owner --no-privileges | gzip -c > "$TMP_FILE"
fi

# Verify archive integrity and non-empty SQL dump content
if [[ ! -s "$TMP_FILE" ]]; then
  echo "ERROR: Backup archive is empty!" >&2
  exit 1
fi

if ! gzip -t "$TMP_FILE"; then
  echo "ERROR: Backup archive failed gzip integrity verification!" >&2
  exit 1
fi

if ! gzip -dc "$TMP_FILE" | head -n 25 | grep -q "PostgreSQL database dump"; then
  echo "ERROR: Backup archive does not contain a valid PostgreSQL dump header!" >&2
  exit 1
fi

mv "$TMP_FILE" "$BACKUP_FILE"
chmod 600 "$BACKUP_FILE"

FILE_SIZE_BYTES="$(wc -c < "$BACKUP_FILE" | tr -d ' ')"
echo "Backup verified and saved: ${BACKUP_FILE} (${FILE_SIZE_BYTES} bytes)"

# Retention policy: delete verified backups older than RETENTION_DAYS
if [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] && [[ "$RETENTION_DAYS" -gt 0 ]]; then
  find "$BACKUP_DIR" -maxdepth 1 -type f -name "novaleadnexa_${SAFE_DB_LABEL}_*.sql.gz" -mtime +"$RETENTION_DAYS" -delete
  echo "Retention policy applied (${RETENTION_DAYS} days)."
fi

echo "========================================================="
echo " Backup Completed Successfully"
echo "========================================================="
