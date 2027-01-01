# PHASE 4 — CALLING BRANCH ISOLATION REPORT

## 1. Audited Existing Calling Mechanism (Verified Truthfully)

Inspection of `frontend/src/pages/Dashboard.tsx`, `frontend/src/pages/MyCampaign.tsx`, `frontend/src/pages/ModuleView.tsx`, `frontend/src/pages/RecordForm.tsx`, and `backend/src/routes/recordRoutes.ts` confirms:

1. **Outbound Dialing:** Uses browser/OS `tel:` links (`window.location.href = 'tel:...'` in `Dashboard.tsx:1307` and `ModuleView.tsx:3625`; temporary `<a>` with `tel:${cleanPhone}` in `MyCampaign.tsx:1074`).
2. **No Telephony Carrier Integration:** The CRM does **not** integrate a VoIP/cloud telephony webhook provider.
3. **Click-Safe Honesty Preserved:** Clicking `Call` in `MyCampaign.tsx` does **not** write a fake connected call to the backend. Calling fields (`dialStatus`, `dialedAt`, `callAttempts`, `dialHistory`, `status`, `followUpDate`, `notes`) are persisted ONLY when an authorized user explicitly saves a disposition via `PUT /api/v1/records/leads/:id`.
4. **Calling Activities Storage:** Stored in `activities` (`organization_id`, `branch_id`, `record_id`, `user_id`, `type`, `details`, `created_at`) — no extra redundant call tables were needed.

---

## 2. Branch-Aware Calling Access Enforcement

| Calling Operation / Endpoint | Branch Enforcement | Verified In |
|---|---|---|
| Lead calling disposition save (`PUT /records/leads/:id`) | Enforces `HierarchyService.modifyRecordQuery` (`branchId` + RBAC); stamps `record.branchId` on `activities` and `audit_logs` | Phase 2 Test 5, Phase 3 Test 2, Phase 4 Test 1 |
| Lead calling activity history (`GET /records/leads/:id/activities`) | Rejects cross-branch access (`403`) and scopes `Activity.find` by `record.branchId` | Phase 3 Test 2, Phase 4 Test 1 |
| Dashboard Recent Activities (`GET /dashboard/metrics`) | Fixed in Phase 4: filters `activities` strictly by `a.branch_id = $N` (Branch Admins never see another branch's activities; Main Admin sees org-wide or `?branchId=`) | Phase 4 Test 1 |
| My Campaign calling queue (`GET /records/campaigns/my-campaigns` & `/details/:name`) | Validates `?branchId=` (`403` cross-branch), filters campaigns & leads to caller's branch | Phase 3 Test 3 |
| Today's Follow-ups list & export (`GET /dashboard/metrics` & `GET /dashboard/today-followups/export`) | Fixed in Phase 4: validates `?branchId=` (`403` cross-branch) and reconciles 1:1 per branch and organization-wide | Phase 4 Test 2 |
| Calling reports (`/reports/campaign-matrix`, `/reports/telecaller-performance`) | Strictly scoped by `branch_id` across leads, assignments, users, and campaign dropdowns | Phase 4 Tests 3 & 5 |
