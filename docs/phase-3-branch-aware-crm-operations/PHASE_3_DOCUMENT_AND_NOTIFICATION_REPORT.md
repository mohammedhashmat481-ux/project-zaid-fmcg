# PHASE 3 — DOCUMENT, UPLOAD, ACTIVITY & NOTIFICATION REPORT

**Primary Files:**
- `backend/src/routes/documentRoutes.ts`
- `backend/src/app.ts` (`/uploads/*` guard)
- `backend/src/utils/notificationHelper.ts`
- `backend/src/routes/notificationRoutes.ts`
- `backend/src/routes/auditRoutes.ts`

---

## 1. Documents & `/uploads/*` Branch Isolation

| Endpoint | Security & Branch Enforcement | Test Verification |
|---|---|---|
| `POST /api/v1/documents/upload` | Validates `req.body.branchId` via `resolveAuthorizedBranchFilter` (`403` + temp file deletion on spoofed branch); verifies `HierarchyService.checkRecordAccess` on target `recordId`; stamps `branchId` from record/caller; logs `document.upload` in `audit_logs` | Test 6 (`spoofUp=403`, `upA=201` with `branchId=branchAId`) |
| `GET /api/v1/documents` | Validates `?branchId=` (`403` cross-branch); enforces `HierarchyService.modifyDocumentQuery` (`branchId` + uploader/hierarchy) or `checkRecordAccess` when `?recordId=` is passed | Test 6 (`listCross=403`, `listOwnB` excludes Branch A doc) |
| `GET /api/v1/documents/:id/download` | `canAccessDocument` enforces tenant + strict `scope.branchId === doc.branchId` check (`403` cross-branch) | Phase 2 Test 7 & Phase 3 Test 6 (`dlCross=403`, `dlOk=200`) |
| `PUT /api/v1/documents/:id` | Enforces `canAccessDocument` (`403` cross-branch); logs `document.update` in `audit_logs` with `branchId` | Test 6 (`putCross=403`, `putOk=200`) |
| `DELETE /api/v1/documents/:id` | Enforces `canAccessDocument` (`403` cross-branch); removes stored file and logs `document.delete` with `branchId` | Test 6 (`delCross=403`, `delOk=200`) |
| `GET /uploads/*` (`app.ts`) | Allows public org branding assets only; all other files require valid JWT + `documents` DB match + strict `scope.branchId === doc.branch_id` check; fails closed (`403`) for unregistered files | Phase 2 Test 7 & Phase 3 Test 6 (`staticCross=403`) |

---

## 2. Branch-Aware Notifications & Collision Prevention

- **`createNotification` (`notificationHelper.ts`):**
  - Accepts `branchId` and resolves name/email recipients strictly within `branchId` first (falling back only to the org's designated `MAIN_ADMIN`), eliminating cross-branch recipient collisions when two branches have employees sharing a first name (verified in Test 7 with `"Alex BranchA"` vs `"Alex BranchB"`).
  - Stamps `branchId` on every `Notification.create(...)` call across leads, bulk campaign assignment, lead transfers, and workflows.
- **`notificationRoutes.ts`:**
  - Enforces `organizationId + userId + branchId` boundary across `GET /`, `GET /unread-count`, `POST /test`, `PUT /:id/read`, `PUT /read-all`, and `DELETE /clear-all`.
  - Rejects cross-branch `?branchId=` with `403`.
  - Filters branch-scoped users with `$or: [{ branchId: branchCtx.branchId }, { branchId: null }]` so notifications originating from a prior or other branch can never leak even if a user was reassigned.

---

## 3. Activities & Audit Logs

- `Activity` rows created on lead/record creation and edits inherit `branchId`, and `GET /api/v1/records/:apiPath/:id/activities` enforces record branch access (`403` cross-branch) and `record.branchId` scoping.
- Cross-branch lead transfers preserve 100% of existing lead `Activity` history (verified in Test 8: `postActCount === preActCount`).
- `GET /api/v1/audit` validates `?branchId=` (`403` cross-branch) and restricts Branch Admins and Employees strictly to their own branch's audit logs while preserving org-wide visibility for the Main Admin.
