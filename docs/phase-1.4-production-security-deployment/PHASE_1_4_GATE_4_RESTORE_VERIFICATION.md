# PHASE 1.4 — GATE 4: ISOLATED PRODUCTION BACKUP RESTORE VERIFICATION

**Project:** Nova Lead Nexa / inkCRM (`https://novaleadnexa.in`)  
**VPS Host:** `srv2076187`  
**PostgreSQL Version:** `PostgreSQL 18.7 (Ubuntu 18.7-0ubuntu0.26.04.1) on x86_64-pc-linux-gnu, 64-bit`  
**Production Database:** `appdb` (`1966 MB`, untouched throughout drill)  
**Verified Backup File:** `/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_06-51-40_UTC.dump` (`83M`, `-rw------- 1 root root`)  
**SHA-256 Checksum:** `5ca50a4f270d57e05852b64a2ac9d5a8e1424f2c11817d87fbeece0866e43a99`  
**Isolated Temporary Restore DB:** `appdb_restore_verify_20270101` (created, verified, and dropped cleanly)  
**Gate 4 Status:** **PASS**

---

## 1. Pre-Restore Safety Checks

| Check | Actual Observed Output on `srv2076187` | Result |
|---|---|---|
| PostgreSQL accepting connections (`pg_isready`) | `/var/run/postgresql:5432 - accepting connections` | **PASS** |
| Backup & checksum files exist | `novaleadnexa_appdb_2027-01-01_06-51-40_UTC.dump` (`83M`, `600 root:root`), `.sha256` (`134` bytes, `600 root:root`) | **PASS** |
| SHA-256 verification (`sha256sum -c`) | `/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_06-51-40_UTC.dump: OK` | **PASS** |
| Available VPS disk space (`df -h /`) | `75G` available (`22G` used of `96G`, `23%`) — exceeds 10 GB requirement | **PASS** |
| PostgreSQL version | `PostgreSQL 18.7 (Ubuntu 18.7-0ubuntu0.26.04.1)` | **PASS** |
| Production database identity | `appdb` (`1966 MB`) | **PASS** |
| Target temporary DB pre-existence check | `0` rows — `appdb_restore_verify_20270101` did not exist | **PASS** |

---

## 2. Isolated Restore Execution

- **Permission Handling Note:** On the initial attempt, `sudo -u postgres pg_restore ... "${DUMP_FILE}"` returned `Permission denied` because the Gate 3 backup is intentionally restricted to `600 root:root`. Rather than loosening backup permissions, the dump was streamed read-only from `root` over stdin (`< "${DUMP_FILE}"`), keeping `600 root:root` permissions untouched:
  ```bash
  sudo -u postgres createdb "appdb_restore_verify_20270101"
  sudo -u postgres pg_restore --no-owner --no-privileges --exit-on-error -d "appdb_restore_verify_20270101" < "/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_06-51-40_UTC.dump"
  ```
- **Restore Exit Code & Duration:** **`exit 0` in `93s`** (zero errors).

---

## 3. Restored Database Verification (`appdb_restore_verify_20270101`)

### A. Extensions
- `plpgsql | 1.0`

### B. All 10 Core CRM Tables Restored & Verified (Aggregate Counts Only — Zero Customer PII)

| Core CRM Table | Restored Row Count |
|---|---:|
| `organizations` | `1` |
| `documents` | `4` |
| `module_definitions` | `9` |
| `statuses` | `15` |
| `roles` | `9` |
| `users` | `25` |
| `notifications` | `65,873` |
| `audit_logs` | `88,792` |
| `activities` | `860,158` |
| `custom_records` | `441,378` |

### C. Index & Constraint Integrity
- **Total Indexes in `public`:** `115`
- **Invalid or Unready Indexes (`NOT indisvalid OR NOT indisready`):** **`0`**
- **Constraints in `public`:** `62` NOT NULL (`n`), `14` PRIMARY KEY (`p`), `2` UNIQUE (`u`) — total `78` constraints restored intact.

---

## 4. Safe Cleanup & Post-Cleanup Verification

- An `EXIT` trap guarded strictly to `appdb_restore_verify_*` terminated sessions on `appdb_restore_verify_20270101` and dropped only `appdb_restore_verify_20270101`.
- **Post-Cleanup Verification Output:**
  - `Temporary restore DB remaining (must be 0): 0`
  - Live `appdb` confirmed intact and untouched: `appdb | 1966 MB`
  - Original Gate 3 backup re-verified intact: `/var/backups/inkcrm/novaleadnexa_appdb_2027-01-01_06-51-40_UTC.dump: OK`

---

## 5. Gate 4 Verdict

All Gate 4 PASS conditions are verified with direct VPS execution output: **PASS**.
