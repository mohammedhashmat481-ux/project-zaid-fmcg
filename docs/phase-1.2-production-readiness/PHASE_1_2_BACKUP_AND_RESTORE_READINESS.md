# NovaLeadNexa / inkCRM — Phase 1.2 Backup, Restore & Historical Password Cleanup Readiness

**Runbook Reviewed:** [`docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md)  
**Backup Script Reviewed:** [`backup.sh`](file:///d:/project%20zaid/inkcrm%20bank/backup.sh)  
**Production Database Touch Status:** **ZERO** (No backup, restore, or SQL query executed against production `appdb`).

---

## 1. Runbook & Backup Script Coverage Audit

| Requirement (Part 5) | Covered in `backup.sh` & Runbook? | Exact Implementation Verified | Status |
| :--- | :---: | :--- | :---: |
| Explicit `appdb` backup (never silent `inkcrm`) | Yes | Requires `DATABASE_URL` or `PGDATABASE`; blocks `inkcrm` unless `ALLOW_LEGACY_INKCRM_DB=true`; supports `EXPECTED_PGDATABASE=appdb` | **PASS** (Locally verified) |
| Deterministic backup filename | Yes | `${BACKUP_DIR}/novaleadnexa_${SAFE_DB_LABEL}_${TIMESTAMP}.sql.gz` (UTC timestamp) | **PASS** (Locally verified) |
| Secure file permissions | Yes | `umask 077` + `chmod 600 "$BACKUP_FILE"` + atomic `mv` from `$TMP_FILE` | **PASS** (Locally verified) |
| Backup integrity check | Yes | `set -euo pipefail`, `[[ -s "$TMP_FILE" ]]`, `gzip -t "$TMP_FILE"`, and `head -n 25 \| grep -q "PostgreSQL database dump"` | **PASS** (Locally verified) |
| Backup size reporting | Yes | Logs byte size via `wc -c` (`${FILE_SIZE_BYTES} bytes`) and runbook checks `ls -lh` | **PASS** (Locally verified) |
| Restore into separate scratch test DB | Yes | Runbook Section 4 creates `appdb_restore_test`, runs `psql -v ON_ERROR_STOP=1`, validates counts, and runs `dropdb appdb_restore_test` to reclaim disk space | **PASS** (Runbook reviewed; VPS execution **NOT VERIFIED**) |
| Recovery validation queries | Yes | Row-count verification across `organizations`, `users`, `roles`, `custom_records`, `statuses`, `activities`, `documents` + `pg_indexes` validity check | **PASS** (Runbook reviewed) |
| Rollback & atomic swap considerations | Yes | Runbook Section 5 restores into `appdb_restored`, reassigns ownership to `appuser`, swaps `appdb -> appdb_pre_restore` and `appdb_restored -> appdb`, verifies `/ready`, and drops `appdb_pre_restore` once confirmed | **PASS** (Runbook reviewed) |

---

## 2. Mandatory Pre-Deployment Backup Gate (Before Deployment Approval)

Because Phase 1 makes **zero database schema changes**, application rollback is code-only, **HOWEVER** production release governance still requires the following before deployment approval:

1. **Create one fresh verified backup of `appdb`** (on VPS, using the updated `backup.sh` or `pg_dump --no-owner --no-privileges` with `gzip -t` verification) -> currently **NOT VERIFIED**.
2. **Run one isolated restore drill** into `appdb_restore_test` (and immediately `dropdb appdb_restore_test` afterward so VPS disk space is not consumed) -> currently **NOT VERIFIED**.
3. **Storage discipline (per owner preference):** Once the Phase 1 release is deployed and verified healthy in production, old pre-deploy rollback backups can be deleted cleanly (while retaining scheduled/current verified backup per your storage budget).

---

## 3. Historical Plaintext Password Cleanup Procedure (**BLOCKED Pending Explicit Approval**)

### Background & Risk
- Prior to Phase 1, user creation/updates wrote plaintext passwords into `users.plain_password` in PostgreSQL `appdb`.
- **Current Phase 1 Mitigation (Ready in Code):**
  - Every API response (`/auth/me`, `/auth/users`, `POST /auth/users`, `PUT /auth/users/:id`) strips `plainPassword` via `sanitizeUserOutput`.
  - All new users and password updates write `plain_password = NULL` and store a bcrypt cost-12 hash in `password_hash`.
- **Residual Risk Until Scrubbed:** Historical rows in `appdb.users` still contain old plaintext strings at rest inside PostgreSQL until scrubbed.

### Controlled Cleanup Procedure (FUTURE APPROVED MAINTENANCE ONLY — DO NOT RUN NOW)

1. **Verify a current, integrity-tested `appdb` backup exists** (and confirm `gzip -t` passes).
2. **Verify target database is strictly `appdb`:**
   ```bash
   sudo -u postgres psql -d appdb -c "SELECT current_database();"
   ```
3. **Count affected rows & verify every user has a valid `password_hash` (NEVER print password values):**
   ```bash
   sudo -u postgres psql -d appdb -c "
   SELECT
     COUNT(*) AS total_users,
     COUNT(*) FILTER (WHERE plain_password IS NOT NULL AND plain_password <> '') AS users_with_plain_password,
     COUNT(*) FILTER (WHERE password_hash IS NULL OR password_hash = '') AS users_missing_bcrypt_hash
   FROM users;
   "
   ```
   > [!CAUTION]
   > **ABORT IMMEDIATELY** if `users_missing_bcrypt_hash > 0`! Every user MUST have a valid bcrypt `password_hash` before clearing `plain_password`.
4. **Execute controlled non-destructive scrub (ONLY after explicit owner approval and `users_missing_bcrypt_hash = 0`):**
   ```bash
   sudo -u postgres psql -v ON_ERROR_STOP=1 -d appdb -c "
   BEGIN;
   UPDATE users SET plain_password = NULL WHERE plain_password IS NOT NULL;
   SELECT COUNT(*) AS remaining_plain_passwords FROM users WHERE plain_password IS NOT NULL;
   COMMIT;
   "
   ```
5. **Post-Cleanup Verification:**
   - Confirm `remaining_plain_passwords = 0`.
   - Confirm existing Admin and Telecaller logins still succeed normally (`bcrypt.compare` uses `password_hash`, never `plain_password`).
6. **Rollback Limitations:**
   - `UPDATE users SET plain_password = NULL` is intentionally irreversible in live `appdb` without restoring from the pre-cleanup backup (which is desirable from a security standpoint — plaintext passwords should never be restored). Because authentication uses `password_hash` exclusively, zero login impact occurs when `users_missing_bcrypt_hash = 0`.

**Current Status:** **BLOCKED pending explicit approval.**
