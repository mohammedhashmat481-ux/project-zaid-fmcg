# NovaLeadNexa — Calling System & Reporting Architecture Audit

**Audit Date:** 2027-01-01  
**Mode:** Strictly Read-Only Verification from Source (`main` @ `961d3dd`)

---

## 1. Existing Calling System — Exact Verified Implementation

### 1.1 How Calls Are Initiated
There is **NO external telephony provider, SIP/VoIP gateway, WebRTC dialer, or webhook receiver** in the repository (zero references to Twilio, Exotel, Ozonetel, Knowlarity, Kaleyra, Asterisk, or WebRTC).

Calls are initiated exclusively via **client-side `tel:` URI links** that hand off dialing to the user's device dialer (phone/softphone):
1. **`frontend/src/pages/MyCampaign.tsx:1049-1075` (`handleInitiateCall`)**:
   - Sanitizes the phone number, shows a toast, increments local UI state `callAttempts`, creates a temporary `<a href="tel:${cleanPhone}">`, and programmatically clicks it.
   - **Important verified behavior (line 1061)**: *"DO NOT save to backend here or mark as dialed! The user has just dialed and hasn't spoken, updated status, or saved yet."*
2. **`frontend/src/pages/Dashboard.tsx:1306`**: `window.location.href = 'tel:' + cleanPhone`.
3. **`frontend/src/pages/ModuleView.tsx:3624`**: `window.location.href = 'tel:' + cleanPhone`.

### 1.2 How Call Records & Call History Are Stored
- **No `calls` / `call_logs` table exists.**
- Call metadata is embedded as mutable JSONB keys on the lead row inside `custom_records.data`:
  - `data.dialedAt`: ISO timestamp of the latest call/update (overwritten on every status, follow-up, or remark edit in `backend/src/routes/recordRoutes.ts:4044-4057`).
  - `data.dialHistory`: JSON array of ISO timestamps, **capped at the last 30 entries** (`existingHistory.slice(-30)` at `recordRoutes.ts:4070`). Entries older than 30 calls are permanently lost; entries store **timestamp only** (no `userId`, no `branchId`, no disposition, no duration).
  - `data.callAttempts`: Integer counter.
  - `data.dialStatus` / `data.status`: Text status string (e.g., `HOT LEADS`, `WARM LEADS`, `CALL BACK`, `NOT PICKING`, `SWITCHED OFF`, `WRONG NUMBER`, `Yet To Call`).
  - `data.dialedBy` / `data.callerName` / `data.lastDialedBy`: Free-text caller name string (not a `users.id` foreign key; overwritten by whoever last updated the lead).
- **Attribution Weakness Under Multi-Branch**:
  - If a lead is created in Branch A, dialed by Employee 1 in Branch A, and later transferred to Branch B and dialed by Employee 2, mutating `custom_records.data` overwrites `dialedBy` and `branch_id` — making historical branch call attribution **unreliable without an immutable `call_logs` table**!

### 1.3 Call Duration & Connected vs. Missed Calls (Verified Reality)
- **Call Duration (`duration_seconds`)**: **DOES NOT EXIST** anywhere in the database, backend, or frontend. Because `tel:` hands off to the OS phone app, the browser cannot observe when the phone call connects or ends.
- **Connected Calls vs. Missed Calls**: **NOT ACCURATELY DISTINGUISHED TODAY.**
  - In `backend/src/routes/reportRoutes.ts:1933-1942` (`GET /api/v1/reports/telecaller-performance`), `isConnectedLead()` returns `true` for **any dialed lead** (including `Not Picking`, `Switched Off`, `Busy`, `Wrong Number`, `Not Reachable`, `Ringing`). Thus the label `"Calls Connected"` in `TelecallerReportsPage.tsx` actually counts **all dialed/worked leads**, NOT genuinely connected conversations!

---

## 2. Verification Matrix of Requested Multi-Branch Reporting Metrics

| Requested Metric | Exists Today? | Verified Current Source & Calculation | Gap for Multi-Branch Requirements |
|---|---|---|---|
| **Daily Calls** | **YES (Partial)** | `GET /api/v1/reports/campaign-matrix?period=daily` counts unique dialed leads per IST day/hour via `dialHistory` / `dialedAt` (1 per unique lead per period). | Needs `branch_id` filter & branch grouping; currently counts unique leads worked, not total individual call attempts; lacks `call_logs` immutability. |
| **Weekly Calls** | **PARTIAL (UI Missing)** | `/campaign-matrix?period=daily&fromDate=X&toDate=Y` supports up to 90-day ranges (so 7-day range works at API level). `/funnel-analytics` has `datePreset=this_week`, but `FunnelAnalyticsDashboard.tsx` does NOT call `/funnel-analytics`. | No `period=weekly` option in `CampaignReportPage.tsx` or `reportRoutes.ts` (e.g., Mon–Sun / ISO week columns + Weekly Report tab). |
| **Monthly Calls** | **YES** | `GET /api/v1/reports/campaign-matrix?period=monthly` (Day 01–31 columns in IST, 1:1 with Excel export). | Needs `branch_id` scoping + Branch-wise comparison view for Main Admin. |
| **Connected Calls** | **NO (Misleading Label)** | `GET /api/v1/reports/telecaller-performance` labels all dialed leads as `connected` — includes `Not Picking` / `Switched Off` / `Wrong Number`! | Requires explicit disposition classification (`connected` vs. `not_connected/missed`) AND `call_logs.call_status` recording. |
| **Missed Calls** | **NO** | Not tracked or aggregated anywhere. | Requires defining exact semantics with business: (a) outbound unanswered dispositions (`Not Picking`, `No Answer`, `Switched Off`, `Busy`, `Not Reachable`), and/or (b) inbound missed calls (which requires a telephony provider webhook!). |
| **Call Duration** | **NO** | Zero duration column, timer, or telephony webhook anywhere in codebase. | Cannot be fabricated. Requires **either**: (Option A) external cloud-telephony integration (Exotel/Twilio/Knowlarity/Ozonetel webhooks supplying real `duration_seconds`), **or** (Option B) explicit in-CRM call start/end timer or manual duration entry logged into `call_logs.duration_seconds` (with clear UI disclosure that `tel:` links cannot auto-capture OS dialer duration). |
| **Employee Performance** | **YES** | `GET /api/v1/reports/telecaller-performance`, `GET /api/v1/reports/campaign-matrix`, `TelecallerReportsPage.tsx`, `TelecallerMonthlyPage.tsx`. | Currently **unscoped for non-admins** (no `HierarchyService` or `branch_id` enforcement!); must be strictly scoped by `branch_id` for Branch Admin and `userId`/subordinates for Employees. |
| **Lead Statistics** | **YES** | `GET /api/v1/dashboard/metrics`, `GET /api/v1/dashboard/today-followups/export`, `GET /api/v1/reports/lead-reports` (17 KPI cards + 19-col IST Excel export). | Needs `branch_id` column filter + consolidated branch breakdown for Main Admin. |
| **Campaign Performance** | **YES** | `GET /api/v1/records/campaigns/my-campaigns`, `/my-campaigns/details/:campaignName`, `/campaigns/allocation-stats`, `/reports/campaign-matrix`. | Campaigns & allocations are currently org-wide; needs `branch_id` ownership so Branch B never sees Branch A's campaigns or leads. |

---

## 3. Existing Report Endpoints & Multi-Branch Isolation Gaps

1. **`GET /api/v1/reports/campaign-matrix` & `GET /api/v1/reports/campaign-matrix/export-leads`**:
   - Currently loads all org `users` and dialed `custom_records` without `HierarchyService` or `branch_id` filter.
   - **Multi-branch fix**: Accept `?branchId=ALL|<id>`; enforce `req.branchContext.effectiveBranchId`; restrict `users` query & `custom_records` query to `branch_id = $N` (or group by `branch_id` for consolidated Main Admin branch comparison); include `branchScope` in `CacheKeys.campaignMatrix`.
2. **`GET /api/v1/reports/lead-reports`**:
   - Uses `HierarchyService.getVisibilityScope`, which will automatically inherit `branch_id` once extended. Add explicit `branch_id` SQL predicate and cache key dimension.
3. **`GET /api/v1/reports/telecaller-performance`**:
   - Currently queries all org users and leads without non-admin scoping. Must enforce `branch_id` + `HierarchyService`.
4. **`GET /api/v1/reports/funnel-analytics`**:
   - Uses ad-hoc role name string check (`['super admin', 'admin', ...]`) instead of `HierarchyService` and lacks `branch_id`. Replace with unified `req.branchContext` + `HierarchyService`.
5. **`GET /api/v1/dashboard/metrics` & `GET /api/v1/dashboard/today-followups/export`**:
   - Uses `HierarchyService.buildSqlFilter`. Extending `HierarchyService` with `branch_id` automatically scopes Dashboard KPIs, Today's Follow-ups user-wise report, Recent Activities, and Deals to the active branch (and adds a `branchSummary` breakdown when Main Admin selects `All Branches`).

---

## 4. Recommended Branch-Level Calling Architecture

1. **Introduce `call_logs` Table (Phase 2/3)**:
   - Every time an agent saves a dial disposition (in `MyCampaign.tsx`, `RecordForm.tsx`, or `ModuleView.tsx`) — or when a telephony webhook fires in future — insert an **immutable row** into `call_logs` carrying `(organization_id, branch_id, lead_id, campaign_name, user_id, phone, direction, call_status, disposition, duration_seconds, started_at, ended_at)`.
   - Keep existing `custom_records.data.dialedAt` / `dialStatus` / `callAttempts` updated in sync for 100% backward compatibility with existing screens.
2. **Disposition-to-Call-Status Mapping (Configurable per Org, Sensible Defaults)**:
   - **Connected**: `HOT LEADS`, `WARM LEADS`, `COOL LEAD`, `FOLLOWUP`, `CALL BACK`, `GIVEN LOGIN`, `DOCUMENT PENDING`, `CIBIL PENDING`, `STATUS PENDING`, `APPROVED`, `DISBUSED`, `INTERESTED`, `NOT INTERESTED`, `REJECTED`, `DROPPED`, `DEMO LEADS`, `EXECUTIVE & BRANCH MEET`.
   - **Missed / Unanswered (Outbound)**: `NOT PICKING`, `NO ANSWER`, `RINGING`, `SWITCHED OFF`, `BUSY`, `NOT REACHABLE`, `WRONG NUMBER`, `INVALID NUMBER`, `CALL DISCONNECTED`.
   - *(Business confirmation required before Phase 3 to finalize exact list and decide whether VoIP/Cloud Telephony will be integrated for automatic Call Duration & Inbound Missed Calls.)*
3. **Immutable Historical Attribution**:
   - Because each `call_logs` row permanently stores `branch_id` and `user_id` at the moment the call occurred, transferring a lead later from Branch A to Branch B **never corrupts Branch A's historical calling reports**.
