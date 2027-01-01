# 04 — SECURITY & AUTHORIZATION TEST REPORT
## Hostname-to-Branch Access Policy, Header Spoofing Defense & Full Regression

**New Automated Suite:** `backend/src/tests/postRolloutBranchSubdomains.test.ts` (`9 / 9 PASSED, 0 FAILED`)  
**Existing Regression Suites Re-Executed:** `8` full suites (`92 / 92 PASSED, 0 FAILED`)  
**Combined Score:** **`101 / 101 PASSED, 0 FAILED`** (isolated local PGlite databases only)

---

## 1. Branch Subdomain Security Test Matrix (`postRolloutBranchSubdomains.test.js`)

| # | Scenario Tested | Expected | Verified Result |
|---:|---|---|---|
| **1** | Subdomain format validation, 9 reserved/invalid names (`www`, `api`, `admin`, `mail`, `ftp`, `-bad`, `bad-`, `a`, `has_underscore`), Org A & cross-org duplicate guard, `/branches/check-subdomain` | Invalid/reserved=`400`, duplicates=`409`, availability API accurate | **PASS** |
| **2** | Public `GET /api/v1/branches/resolve-host` on main domain, `bellary.novaleadnexa.in`, disabled branch, unknown subdomain, invalid host | `main=200`, `bellary=200` (zero internal DB IDs leaked), `disabled=403`, `unknown=404`, `invalid=400` | **PASS** |
| **3** | Main Admin login on `novaleadnexa.in`, `www.novaleadnexa.in`, `bellary.novaleadnexa.in`, `bangalore.novaleadnexa.in` + branch switching (`All=2`, `Bellary=1`, `Bangalore=1`) | All logins `200`; org-wide & per-branch metrics reconciled | **PASS** |
| **4** | Branch Admin & Employee login + API access on their assigned subdomain (`bellary` & `bangalore`) | All 4 logins `200`; each sees strictly own branch (`1` lead) | **PASS** |
| **5** | Branch Admin & Employee attempting another branch URL (both login & valid JWT API replay) + non-Main-Branch user attempting `novaleadnexa.in` | All 8 cross-branch & non-Main root attempts blocked **`403`** (`expectedUrl` returned for root redirect); Main Branch user allowed on `novaleadnexa.in` (`200`) | **PASS** |
| **6** | Unknown subdomain (`unknown999.novaleadnexa.in`), disabled branch (`closedbr.novaleadnexa.in`), 4 invalid/nested/external hosts (`evil.com`, `a.b.novaleadnexa.in`, `bellary@evil.com`, `a..b.novaleadnexa.in`), and **forged `X-Forwarded-Host` spoofing** | Unknown=`404`, disabled=`403`, invalid=`400`; Bellary user sending `Host=bellary` + forged `X-Forwarded-Host=bangalore` saw ONLY Bellary lead; sending `Host=bangalore` + forged `X-Forwarded-Host=bellary` got **`403`** | **PASS** |
| **7** | Cross-organization access: Org B Main Admin attempting Org A's `bellary.novaleadnexa.in` (login + direct API) | Blocked **`403 CROSS_ORG_BRANCH_HOST`** on both login & API | **PASS** |
| **8** | Isolated SQL migration (`2027-01-01_post_rollout_branch_subdomains.sql`) forward (×2 idempotent), unique index constraint & zero-loss rollback | Forward×2 + unique constraint + Rollback (0 rows lost) + Re-apply | **PASS** |
| **9** | Proxy trust (`loopback`), Helmet CSP (`https://*.novaleadnexa.in`), strict CORS & Frontend UI integration contracts | All 4 contracts verified | **PASS** |

---

## 2. Existing CRM Regression Verification (`92 / 92 PASSED`)

| Existing Suite | Result |
|---|---|
| `phase1SecuritySafety.test.js` | **13 / 13 PASSED** |
| `phase2MultiBranch.test.js` | **11 / 11 PASSED** |
| `phase3BranchAwareOperations.test.js` | **9 / 9 PASSED** |
| `phase4CallingReporting.test.js` | **9 / 9 PASSED** |
| `phase5UiBranchIntegration.test.js` | **7 / 7 PASSED** |
| `phase6SecurityGovernanceConcurrency.test.js` | **9 / 9 PASSED** |
| `workflowEngine.test.js` | **13 / 13 PASSED** |
| `performanceAndSafety.test.js` | **21 / 21 PASSED** |
| **Total Combined Assertions (Including New Subdomain Suite)** | **101 / 101 PASSED, 0 FAILED** |
