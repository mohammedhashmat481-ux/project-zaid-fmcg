# PHASE 3 — LEAD, CAMPAIGN & DYNAMIC MODULE REPORT

**Primary Files:**
- `backend/src/routes/recordRoutes.ts`
- `backend/src/routes/searchRoutes.ts`
- `backend/src/services/workflowEngine.ts`
- `backend/src/utils/hierarchy.ts`

---

## 1. Leads & Leads Process (`apiPath = 'leads'`)

| Operation | Route | Branch-Aware Behavior Verified |
|---|---|---|
| Create Lead | `POST /api/v1/records/leads` | Server stamps authoritative `branchId`; spoofed cross-branch `branchId` rejected (`403`); multi-partner lead creation stamps `branchId` on all records, activities, audit logs, and notifications |
| List Leads & Filters | `GET /api/v1/records/leads`, `GET /records/leads/filters-meta` | Main Admin sees org-wide or `?branchId=`; Branch Admin sees own branch only; Employees follow RBAC + in-branch hierarchy; cross-branch `?branchId=` rejected (`403`); cache keys partition by `branchId` |
| Single Read / Update / Delete | `GET/PUT/DELETE /api/v1/records/leads/:id` | Enforced via `HierarchyService.modifyRecordQuery` (`404` on cross-branch IDOR); non-Main-Admin attempting to alter `branchId` on `PUT` rejected (`403`) |
| Lead Activities | `GET /api/v1/records/leads/:id/activities` | Verifies branch-scoped record access (`403` cross-branch) and filters `Activity` records by `record.branchId` |
| Bulk Import | `POST /api/v1/records/leads/bulk-import` | Main Admin or Branch Admin (own branch only); employees rejected (`403`); spoofed `branchId` rejected (`403`); stamps `branchId` on all imported rows & audit log |
| Delete Preview & Bulk Delete | `GET /leads/delete-preview`, `POST /leads/bulk-delete` | Strictly branch-scoped; BA-A passing Branch B `leadIds` deletes `0` rows (verified in Test 2) |
| Lead Transfer & Counts | `GET /transfer/lead-counts`, `POST /transfer/leads` | Branch Admin sees/transfers strictly within own branch; cross-branch transfer requires Main Admin (`403` otherwise), updates `branch_id`, preserves existing `activities` history, and writes `leads.cross_branch_transfer` audit log |
| Global Search | `GET /api/v1/search` | Validates `?branchId=` (`403` cross-branch), partitions `gsearch:` cache by branch, isolates both exact `leadNo`/`dataCode` lookups and multi-module searches |

---

## 2. Campaigns & My Campaign

| Operation | Route | Branch-Aware Behavior Verified |
|---|---|---|
| Campaign CRUD | `GET/POST/PUT/DELETE /api/v1/records/campaigns` | Branch-created campaigns stamped with creator's `branchId`; cross-branch GET/PUT/DELETE returns `404`; deleting a branch campaign cleans up ONLY `campaignassignments` within that same `branchId` (never touches leads or other branches' assignments) |
| Registered Campaign Filtering | `getCachedRegisteredCampaigns` | Includes `branchId`; branch-scoped callers see own-branch campaigns + org-wide (`branchId = null`) shared campaigns, never another branch's private campaigns |
| Allocation Stats | `GET /api/v1/records/campaigns/allocation-stats` | Validates `?branchId=` (`403` cross-branch), partitions cache by branch, applies `AND branch_id = $N` |
| Bulk Campaign Assign | `POST /api/v1/records/campaigns/bulk-assign` | Preserves Team Lead granular RBAC strictly within own branch; cross-branch target agent rejected (`403`); stamps target agent's `branchId` on assigned records and notifications |
| My Campaign & Details | `GET /campaigns/my-campaigns`, `GET /campaigns/my-campaigns/details/:campaignName` | Validates `?branchId=` (`403` cross-branch), restricts registered campaigns and SQL aggregation/details to caller's branch |

---

## 3. Dynamic Custom Modules vs Organization-Wide Master Modules

- **Dynamic Branch-Owned Modules** (e.g., `deals`, `tasks`, and any tenant-defined operational module): Automatically inherit full branch ownership and isolation via `recordRoutes.ts` and `HierarchyService.modifyRecordQuery` (verified with `deals` in Test 4 and workflow-generated `tasks` in Test 8).
- **Organization-Wide Master Modules** (`bankmasters`, `bankingpartners`, `departments`, `products`): Intentionally preserved as organization-wide (`branchId = null`) so every branch shares standard loan products, bank partners, and departments (verified with `departments` in Test 4).
