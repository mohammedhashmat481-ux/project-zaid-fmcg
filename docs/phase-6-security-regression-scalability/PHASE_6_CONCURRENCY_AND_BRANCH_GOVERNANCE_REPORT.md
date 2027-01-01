# PHASE 6 — CONCURRENCY & BRANCH GOVERNANCE REPORT
## Row-Level Locking, Branch Limit Enforcement, Main Admin Transfer & Lead Transfer Atomicity

**Modified Files:** `backend/src/routes/branchRoutes.ts`, `backend/src/routes/recordRoutes.ts`, `backend/src/config/postgres.ts`  
**Test Suite:** `backend/src/tests/phase6SecurityGovernanceConcurrency.test.ts` (Tests 5, 6, 7)  
**Status:** **PASS — ALL CONCURRENCY & ATOMICITY TESTS VERIFIED**

---

## 1. Concurrency Hardening Architecture

To prevent Time-of-Check-to-Time-of-Use (TOCTOU) race conditions under multi-connection production PostgreSQL 18 (`pg.Pool`, `max=15`) AND single-connection local PGlite:

1. **PostgreSQL Row Locking (`SELECT ... FOR UPDATE` inside `withTransaction`):**
   - `POST /api/v1/branches`: Locks `organizations` row (`FOR UPDATE`), counts active branches (`is_active = TRUE`), validates duplicate name/code and single Main Branch, and inserts the new branch atomically inside one transaction.
   - `PUT /api/v1/branches/:id`: Locks `organizations` + target `branches` row (`FOR UPDATE`), validates reactivation against `max_branches` (`409 BRANCH_LIMIT_REACHED`), validates deactivation against active users/records (`400`), and updates atomically inside one transaction.
   - `PUT /api/v1/branches/settings/limit`: Locks `organizations` row (`FOR UPDATE`), verifies `newLimit >= activeBranchCount`, and updates `organizations.max_branches` atomically.
   - `POST /api/v1/branches/designate-main-admin`: Locks `organizations` row (`FOR UPDATE`), **re-verifies caller authorization inside the lock** (`currentMain === callerId` or bootstrap `currentMain === null`), demotes previous `MAIN_ADMIN`, clears any stale `branch_admin_id`, promotes target user, and updates `organizations.main_admin_user_id` atomically.
   - `POST /api/v1/records/transfer/leads`: Locks `organizations` row (`FOR UPDATE`), updates matched `custom_records` (scoped by `fromBranchId` when set), propagates `toBranchId` to all transferred leads' `activities` and `documents`, and inserts the `audit_logs` record inside one atomic transaction.
2. **Local PGlite Serialization (`backend/src/config/postgres.ts`):**
   - Added `pgliteTxQueue` serialization for `withTransaction` on local single-connection PGlite so concurrent transactions never interleave `BEGIN`/`COMMIT`, while production `pg.Pool` uses real concurrent client checkouts + PostgreSQL `FOR UPDATE` row locks.

---

## 2. Measured Concurrency Test Results

### A. Simultaneous Branch Creation + Reactivation Burst (Phase 6 Test 5)
- **Setup:** Organization with `2` active branches (`Main Branch`, `Branch B`), `1` deactivated branch (`Branch Inactive`), and configurable cap lowered to `maxBranches = 4` (exactly `2` free slots).
- **Concurrent Burst (`Promise.all`):** `6` simultaneous `POST /api/v1/branches` requests + `1` simultaneous `PUT /api/v1/branches/:inactiveId` (`{ isActive: true }`) = **7 concurrent mutating requests**.
- **Measured Result:**
  - Succeeded (`201`/`200`): **2**
  - Rejected cleanly at cap (`409 BRANCH_LIMIT_REACHED`): **5**
  - Server errors (`500`): **0**
  - Final PostgreSQL `COUNT(*) WHERE is_active = TRUE`: **`4`** (exact cap enforced, zero overflow).

### B. Simultaneous Main Admin Transfer Race (Phase 6 Test 6)
- **Setup:** Current Main Admin fires `2` competing transfers simultaneously (to `tlA` and `empA`) while `baA` simultaneously attempts an unauthorized hijack.
- **Measured Result:**
  - Unauthorized hijack (`baA`): **`403 Forbidden`**
  - Competing Main Admin transfers: **Exactly one `200 OK` and one `403 Forbidden`** (the second transaction re-checked `main_admin_user_id` after acquiring `FOR UPDATE` and rejected the now-demoted caller).
  - Final PostgreSQL invariant: **Exactly `1` active `MAIN_ADMIN`** matching `organizations.main_admin_user_id` cleanly.

### C. Cross-Branch Lead Transfer Authorization, History Sync & Duplicate Burst (Phase 6 Test 7)
- **Branch Admin & Employee cross-branch transfer attempts:** **`403 Forbidden`**
- **Transfer into inactive destination branch:** **`400 Bad Request`** (zero partial modification)
- **Simultaneous duplicate Main Admin transfer burst (`Promise.all` of 2 identical requests):**
  - Both returned `200 OK`; combined `modifiedCount = 1 + 0 = 1` (zero double-transfer or ownership corruption).
  - Pre-transfer `Activity` (`Pre-transfer Branch A call note`) and `Document` (`alpha.txt`) moved atomically to Branch B: Branch B Admin retrieved both (`200 OK`), while Branch A Admin lost access to both (`403`/`404`).
  - `leads.cross_branch_transfer` audit record verified in `audit_logs`.
