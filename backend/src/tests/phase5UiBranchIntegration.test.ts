/**
 * Phase 5 — Main Admin, Branch Admin & Existing Dashboard/UI Integration Test Suite
 *
 * Verifies:
 *  1. Main Admin branch selection flow (All Branches -> Main Branch -> Branch B -> All Branches)
 *     with full dashboard/leads/reports/funnel/users reconciliation & zero stale cross-branch data
 *  2. Main Admin lead creation under active selected branch context (matches api.ts interceptor)
 *  3. Inactive / deactivated branch safe handling (excluded from active branches, blocked on user assign)
 *  4. Branch Admin experience (locked to own branch, no switching, no All Branches, own-branch CRM access)
 *  5. Employee & Team Lead experience (branch identity, zero Main Admin access, hierarchy preserved)
 *  6. Configurable branch limit enforcement & clear validation errors
 *  7. Frontend UI preservation & integration contract verification (Dashboard 4x4 cards, Sidebar,
 *     Layout header branch selector/pill, branchStore, api.ts interceptor, BranchManagement comparison)
 *
 * Runs strictly in isolated local PGlite inside os.tmpdir(). NEVER connects to production DB.
 */

import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const TEST_PG_DIR = path.join(os.tmpdir(), `inkcrm_phase5_ui_int_test_${Date.now()}`);
process.env.NODE_ENV = 'test';
process.env.PG_DATA_DIR = TEST_PG_DIR;
process.env.JWT_SECRET = 'phase5_test_jwt_secret_key_for_local_suite_only';
process.env.JWT_REFRESH_SECRET = 'phase5_test_jwt_refresh_secret_key_only';
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.ALLOW_DEMO_SEED;

import app from '../app';
import { connectPostgres, disconnectPostgres } from '../config/postgres';
import Organization from '../models/Organization';
import Role from '../models/Role';
import User from '../models/User';
import ModuleDefinition from '../models/ModuleDefinition';
import Status from '../models/Status';
import { serverCache } from '../utils/cache';

interface TestResult {
  id: number;
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];
let server: http.Server;
let baseUrl = '';

const assert = (condition: any, message: string) => {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
};

async function runCase(id: number, name: string, fn: () => Promise<string | void>) {
  try {
    const info = await fn();
    results.push({ id, name, passed: true, details: info || 'OK' });
    console.log(`  ✅ [${id}] PASS — ${name}${info ? ` (${info})` : ''}`);
  } catch (err: any) {
    results.push({ id, name, passed: false, details: err?.message || String(err) });
    console.error(`  ❌ [${id}] FAIL — ${name}: ${err?.message || err}`);
  }
}

async function apiReq(
  method: string,
  urlPath: string,
  opts?: { token?: string; tenantId?: string; body?: any }
): Promise<{ status: number; data: any; raw: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlPath, baseUrl);
    const payload = opts?.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    if (opts?.token) headers['Authorization'] = `Bearer ${opts.token}`;
    if (opts?.tenantId) headers['x-tenant-id'] = opts.tenantId;

    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          let data: any = raw;
          try {
            data = JSON.parse(raw);
          } catch {}
          resolve({ status: res.statusCode || 0, data, raw, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function signToken(user: any) {
  return jwt.sign(
    {
      id: String(user._id || user.id),
      organizationId: String(user.organizationId),
      roleId: String(user.roleId)
    },
    process.env.JWT_SECRET!,
    { expiresIn: '1h' }
  );
}

async function main() {
  console.log('\n================================================================');
  console.log('  PHASE 5 — MAIN ADMIN, BRANCH ADMIN & UI INTEGRATION SUITE');
  console.log('================================================================');
  console.log(`  Isolated PGlite dir: ${TEST_PG_DIR}\n`);

  await connectPostgres();
  server = app.listen(0);
  const addr = server.address() as any;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const pwdHash = await bcrypt.hash('TestPass@123', 10);
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const todayStr = istNow.toISOString().slice(0, 10);

  const org = await Organization.create({ name: 'Nova Lead Nexa P5', subdomain: 'novap5', plan: 'enterprise', isActive: true });
  const orgId = String(org._id);

  const [adminRole, branchMgrRole, tlRole, empRole] = await Promise.all([
    Role.create({
      organizationId: orgId,
      name: 'Super Admin',
      isSystem: true,
      permissions: {
        menus: ['dashboard', 'leads', 'campaigns', 'campaignassignments', 'my_campaign', 'lead_reports', 'campaign_daily', 'telecaller_reports', 'funnel_daily', 'users_management', 'branches', 'settings'],
        modules: [{ moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'all' }, { moduleName: 'campaigns', create: true, read: 'all', update: 'all', delete: 'all' }]
      }
    }),
    Role.create({
      organizationId: orgId,
      name: 'Branch Manager',
      isSystem: false,
      permissions: {
        menus: ['dashboard', 'leads', 'campaigns', 'campaignassignments', 'my_campaign', 'lead_reports', 'campaign_daily', 'telecaller_reports', 'funnel_daily', 'users_management', 'branches'],
        modules: [{ moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'all' }, { moduleName: 'campaigns', create: true, read: 'all', update: 'all', delete: 'all' }]
      }
    }),
    Role.create({
      organizationId: orgId,
      name: 'Team Lead',
      isSystem: false,
      permissions: {
        menus: ['dashboard', 'leads', 'my_campaign', 'campaignassignments'],
        modules: [{ moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'none' }, { moduleName: 'campaignassignments', create: true, read: 'all', update: 'none', delete: 'none' }]
      }
    }),
    Role.create({
      organizationId: orgId,
      name: 'Telecaller',
      isSystem: false,
      permissions: {
        menus: ['dashboard', 'leads', 'my_campaign'],
        modules: [{ moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'none' }]
      }
    })
  ]);

  await Promise.all([
    ModuleDefinition.create({
      organizationId: orgId,
      name: 'Leads',
      apiPath: 'leads',
      singularLabel: 'Lead',
      pluralLabel: 'Leads',
      fields: [{ name: 'firstName', label: 'First Name', type: 'text', required: false }, { name: 'status', label: 'Status', type: 'select', required: false }]
    }),
    ModuleDefinition.create({
      organizationId: orgId,
      name: 'Campaigns',
      apiPath: 'campaigns',
      singularLabel: 'Campaign',
      pluralLabel: 'Campaigns',
      fields: [{ name: 'campaignName', label: 'Campaign Name', type: 'text', required: false }]
    }),
    Status.create({ organizationId: orgId, name: 'HOT LEADS', color: '#EF4444', dashboardVisibility: true, order: 1 }),
    Status.create({ organizationId: orgId, name: 'APPROVED', color: '#10B981', dashboardVisibility: true, isSuccess: true, order: 2 }),
    Status.create({ organizationId: orgId, name: 'DISBUSED', color: '#059669', dashboardVisibility: true, isSuccess: true, isFinal: true, order: 3 })
  ]);

  const mkUser = (firstName: string, lastName: string, email: string, roleId: string, reportingManager?: string) =>
    User.create({
      organizationId: orgId,
      firstName,
      lastName,
      email,
      passwordHash: pwdHash,
      roleId,
      reportingManager: reportingManager || null,
      isActive: true,
      isApproved: true,
      approvalStatus: 'approved',
      skipFace: true,
      skipLocation: true
    });

  const mainAdmin = await mkUser('Main', 'Admin', 'main@p5.test', String(adminRole._id));
  const baA = await mkUser('BranchA', 'Admin', 'baa@p5.test', String(branchMgrRole._id));
  const baB = await mkUser('BranchB', 'Admin', 'bab@p5.test', String(branchMgrRole._id));
  const tlA = await mkUser('TeamLead', 'Main', 'tla@p5.test', String(tlRole._id));
  const empA = await mkUser('Emp', 'Main', 'empa@p5.test', String(empRole._id), String(tlA._id));
  const empB = await mkUser('Emp', 'BranchB', 'empb@p5.test', String(empRole._id));

  const tokMain = signToken(mainAdmin);
  const tokBAA = signToken(baA);
  const tokBAB = signToken(baB);
  const tokTLA = signToken(tlA);
  const tokEmpA = signToken(empA);
  const tokEmpB = signToken(empB);

  // Setup Main Admin, Main Branch (Branch A), and Branch B
  await apiReq('POST', '/api/v1/branches/designate-main-admin', { token: tokMain, tenantId: orgId, body: { userId: String(mainAdmin._id) } });
  const bARes = await apiReq('POST', '/api/v1/branches', { token: tokMain, tenantId: orgId, body: { name: 'Main Branch', code: 'MAIN', isMainBranch: true } });
  const bBRes = await apiReq('POST', '/api/v1/branches', { token: tokMain, tenantId: orgId, body: { name: 'Branch B - North', code: 'NORTH' } });
  const branchAId = String(bARes.data._id || bARes.data.id);
  const branchBId = String(bBRes.data._id || bBRes.data.id);

  await apiReq('PUT', `/api/v1/branches/${branchAId}/admin`, { token: tokMain, tenantId: orgId, body: { userId: String(baA._id) } });
  await apiReq('PUT', `/api/v1/branches/${branchBId}/admin`, { token: tokMain, tenantId: orgId, body: { userId: String(baB._id) } });
  await apiReq('PUT', `/api/v1/branches/${branchAId}/employees`, { token: tokMain, tenantId: orgId, body: { userIds: [String(tlA._id), String(empA._id)] } });
  await apiReq('PUT', `/api/v1/branches/${branchBId}/employees`, { token: tokMain, tenantId: orgId, body: { userIds: [String(empB._id)] } });

  // Seed 2 leads in Branch A, 3 leads in Branch B
  await apiReq('POST', '/api/v1/records/leads', { token: tokEmpA, tenantId: orgId, body: { data: { firstName: 'A1', status: 'HOT LEADS', followUpDate: todayStr, assignedTo: 'Emp Main' } } });
  await apiReq('POST', '/api/v1/records/leads', { token: tokEmpA, tenantId: orgId, body: { data: { firstName: 'A2', status: 'APPROVED', assignedTo: 'Emp Main' } } });
  await apiReq('POST', '/api/v1/records/leads', { token: tokEmpB, tenantId: orgId, body: { data: { firstName: 'B1', status: 'HOT LEADS', followUpDate: todayStr, assignedTo: 'Emp BranchB' } } });
  await apiReq('POST', '/api/v1/records/leads', { token: tokEmpB, tenantId: orgId, body: { data: { firstName: 'B2', status: 'DISBUSED', assignedTo: 'Emp BranchB' } } });
  await apiReq('POST', '/api/v1/records/leads', { token: tokEmpB, tenantId: orgId, body: { data: { firstName: 'B3', status: 'DISBUSED', assignedTo: 'Emp BranchB' } } });

  // ── TEST 1: Main Admin Branch Switching (All Branches -> Main Branch -> Branch B) & Full Reconciliation ──
  await runCase(1, 'Main Admin branch selector flow (All -> Main -> Branch B) & exact dashboard/report/comparison reconciliation', async () => {
    serverCache.clear();
    const ctx = await apiReq('GET', '/api/v1/branches/context', { token: tokMain, tenantId: orgId });
    assert(ctx.status === 200 && ctx.data.canAccessAllBranches === true && ctx.data.isMainAdmin === true, 'Main Admin context mismatch');

    const list = await apiReq('GET', '/api/v1/branches', { token: tokMain, tenantId: orgId });
    assert(list.status === 200 && list.data.branches.length === 2, 'Main Admin should receive both org branches');

    // 1) All Branches
    const [dAll, lAll, rAll, fAll, comp] = await Promise.all([
      apiReq('GET', '/api/v1/dashboard/metrics', { token: tokMain, tenantId: orgId }),
      apiReq('GET', '/api/v1/records/leads', { token: tokMain, tenantId: orgId }),
      apiReq('GET', '/api/v1/reports/lead-reports', { token: tokMain, tenantId: orgId }),
      apiReq('GET', `/api/v1/reports/funnel-analytics?period=daily&date=${todayStr}`, { token: tokMain, tenantId: orgId }),
      apiReq('GET', '/api/v1/reports/branch-comparison', { token: tokMain, tenantId: orgId })
    ]);
    assert(dAll.data.totalLeads === 5 && dAll.data.todayFollowupsCount === 2, `All Branches dashboard mismatch: ${JSON.stringify(dAll.data)}`);
    assert(lAll.data.pagination.total === 5 && rAll.data.summary.totalLeads === 5 && fAll.data.summary.totalLeads === 5, 'All Branches modules must reconcile to 5');
    assert(comp.data.organizationTotals.totalPipelineLeads === 5, 'Branch comparison org total must equal 5');

    // 2) Switch to Main Branch
    const [dA, lA, rA, uA] = await Promise.all([
      apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branchAId}`, { token: tokMain, tenantId: orgId }),
      apiReq('GET', `/api/v1/records/leads?branchId=${branchAId}`, { token: tokMain, tenantId: orgId }),
      apiReq('GET', `/api/v1/reports/lead-reports?branchId=${branchAId}`, { token: tokMain, tenantId: orgId }),
      apiReq('GET', `/api/v1/auth/users?branchId=${branchAId}`, { token: tokMain, tenantId: orgId })
    ]);
    assert(dA.data.totalLeads === 2 && lA.data.pagination.total === 2 && rA.data.summary.totalLeads === 2, 'Main Branch selected metrics must equal 2');
    assert(!(uA.data || []).some((u: any) => String(u._id) === String(empB._id)), 'Main Branch user list must not contain Branch B users');

    // 3) Switch to Branch B (zero stale Branch A data!)
    const [dB, lB, rB, uB] = await Promise.all([
      apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branchBId}`, { token: tokMain, tenantId: orgId }),
      apiReq('GET', `/api/v1/records/leads?branchId=${branchBId}`, { token: tokMain, tenantId: orgId }),
      apiReq('GET', `/api/v1/reports/lead-reports?branchId=${branchBId}`, { token: tokMain, tenantId: orgId }),
      apiReq('GET', `/api/v1/auth/users?branchId=${branchBId}`, { token: tokMain, tenantId: orgId })
    ]);
    assert(dB.data.totalLeads === 3 && lB.data.pagination.total === 3 && rB.data.summary.totalLeads === 3, 'Branch B selected metrics must equal 3');
    assert(!(uB.data || []).some((u: any) => String(u._id) === String(empA._id)), 'Branch B user list must not contain Branch A users');

    // Strict reconciliation: A(2) + B(3) === ALL(5)
    assert(dA.data.totalLeads + dB.data.totalLeads === dAll.data.totalLeads, 'Branch totals must sum cleanly to All Branches total');
    return 'ALL(5) === Main(2) + BranchB(3) across Dashboard, Leads, Lead Reports, Funnel & Comparison';
  });

  // ── TEST 2: Main Admin Create Lead Under Selected Branch Context ──
  await runCase(2, 'Main Admin creating lead under selected Branch B stamps Branch B without leaking to Main Branch', async () => {
    const created = await apiReq('POST', '/api/v1/records/leads', {
      token: tokMain,
      tenantId: orgId,
      body: { branchId: branchBId, data: { firstName: 'MainAdminForB', status: 'HOT LEADS', assignedTo: 'Emp BranchB' } }
    });
    assert(created.status === 201 && String(created.data.branchId) === branchBId, `Expected branchBId, got ${created.data?.branchId}`);

    const dA = await apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branchAId}&refresh=true`, { token: tokMain, tenantId: orgId });
    const dB = await apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branchBId}&refresh=true`, { token: tokMain, tenantId: orgId });
    assert(dA.data.totalLeads === 2 && dB.data.totalLeads === 4, `Expected A=2, B=4, got A=${dA.data.totalLeads}, B=${dB.data.totalLeads}`);

    // Clean up created lead so later tests see clean baseline
    await apiReq('DELETE', `/api/v1/records/leads/${created.data._id}`, { token: tokMain, tenantId: orgId });
    return 'Lead created under Branch B (A=2, B=4), then cleaned up';
  });

  // ── TEST 3: Inactive / Deactivated Branch Safe Handling ──
  await runCase(3, 'Inactive/deactivated branch handling & safe rejection on user assignment', async () => {
    const bC = await apiReq('POST', '/api/v1/branches', { token: tokMain, tenantId: orgId, body: { name: 'Branch C Temp', code: 'TEMP-C' } });
    assert(bC.status === 201, `Create Branch C failed: ${bC.status}`);
    const branchCId = String(bC.data._id);

    const deact = await apiReq('PUT', `/api/v1/branches/${branchCId}`, { token: tokMain, tenantId: orgId, body: { isActive: false } });
    assert(deact.status === 200 && deact.data.isActive === false, 'Deactivate Branch C failed');

    // Creating a user inside an inactive branch MUST fail (400)
    const badUser = await apiReq('POST', '/api/v1/auth/users', {
      token: tokMain,
      tenantId: orgId,
      body: { firstName: 'Bad', lastName: 'User', email: 'badinactive@p5.test', password: 'Password@123', roleId: String(empRole._id), branchId: branchCId }
    });
    assert(badUser.status === 400, `Assigning new user to inactive branch must fail with 400, got ${badUser.status}`);

    // /branches/context activeBranchCount remains 2 (excludes inactive Branch C)
    const ctx = await apiReq('GET', '/api/v1/branches/context', { token: tokMain, tenantId: orgId });
    assert(ctx.data.activeBranchCount === 2, `Expected 2 active branches, got ${ctx.data.activeBranchCount}`);
    return 'Inactive branch excluded from active count & blocked on user provisioning (400)';
  });

  // ── TEST 4: Branch Admin Experience (Locked Context, Zero Switching, Own-Branch Access) ──
  await runCase(4, 'Branch Admin experience: locked branch identity, no switching, no All Branches, own-branch CRM operational', async () => {
    const me = await apiReq('GET', '/api/v1/auth/me', { token: tokBAA, tenantId: orgId });
    assert(me.status === 200 && me.data.branchContext?.isBranchAdmin === true && me.data.branchContext?.canAccessAllBranches === false && me.data.branchContext?.branchId === branchAId, 'BA-A /auth/me branchContext mismatch');

    const bList = await apiReq('GET', '/api/v1/branches', { token: tokBAA, tenantId: orgId });
    assert(bList.status === 200 && bList.data.branches.length === 1 && String(bList.data.branches[0]._id) === branchAId, 'BA-A must only see own branch');

    // Cannot switch to Branch B or view All Branches comparison or create branches
    for (const ep of [
      `/api/v1/dashboard/metrics?branchId=${branchBId}`,
      `/api/v1/records/leads?branchId=${branchBId}`,
      `/api/v1/reports/lead-reports?branchId=${branchBId}`,
      `/api/v1/reports/funnel-analytics?period=daily&date=${todayStr}&branchId=${branchBId}`,
      `/api/v1/auth/users?branchId=${branchBId}`,
      `/api/v1/search?q=B1&branchId=${branchBId}`,
      '/api/v1/reports/branch-comparison'
    ]) {
      const r = await apiReq('GET', ep, { token: tokBAA, tenantId: orgId });
      assert(r.status === 403, `BA-A must get 403 on ${ep}, got ${r.status}`);
    }

    const createBlocked = await apiReq('POST', '/api/v1/branches', { token: tokBAA, tenantId: orgId, body: { name: 'Rogue', code: 'ROG' } });
    assert(createBlocked.status === 403, `BA-A POST /branches must be 403, got ${createBlocked.status}`);

    // Own-branch dashboard & leads work cleanly
    const ownDash = await apiReq('GET', '/api/v1/dashboard/metrics?refresh=true', { token: tokBAA, tenantId: orgId });
    assert(ownDash.status === 200 && ownDash.data.totalLeads === 2, `BA-A own dashboard expected 2, got ${ownDash.data?.totalLeads}`);
    return 'BA-A locked to Main Branch (2 leads); all 8 cross-branch/Main-Admin actions blocked (403)';
  });

  // ── TEST 5: Employee & Team Lead Experience ──
  await runCase(5, 'Employee & Team Lead experience: branch identity, no selector privilege, Team Lead hierarchy intact', async () => {
    const meEmp = await apiReq('GET', '/api/v1/auth/me', { token: tokEmpA, tenantId: orgId });
    assert(meEmp.status === 200 && meEmp.data.branchContext?.branchRole === 'EMPLOYEE' && meEmp.data.branchContext?.canAccessAllBranches === false && meEmp.data.branchContext?.branchId === branchAId, 'EmpA /auth/me branchContext mismatch');

    // Employee blocked from Main Admin & cross-branch APIs + self-escalation
    const rComp = await apiReq('GET', '/api/v1/reports/branch-comparison', { token: tokEmpA, tenantId: orgId });
    assert(rComp.status === 403, 'Employee branch-comparison must be 403');
    const rSwitch = await apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branchBId}`, { token: tokEmpA, tenantId: orgId });
    assert(rSwitch.status === 403, 'Employee cross-branch switch must be 403');
    const rEsc = await apiReq('PUT', `/api/v1/auth/users/${empA._id}`, { token: tokEmpA, tenantId: orgId, body: { branchRole: 'MAIN_ADMIN' } });
    assert(rEsc.status === 403, 'Employee self-escalation must be 403');

    // Team Lead sees subordinate EmpA's 2 leads in Main Branch, 0 from Branch B
    const tlDash = await apiReq('GET', '/api/v1/dashboard/metrics?refresh=true', { token: tokTLA, tenantId: orgId });
    assert(tlDash.status === 200 && tlDash.data.totalLeads === 2, `Team Lead Main Branch expected 2 subordinate leads, got ${tlDash.data?.totalLeads}`);
    return 'Employee restricted (403 on selector/escalation); Team Lead sees 2 in-branch subordinate leads';
  });

  // ── TEST 6: Configurable Branch Limit Validation ──
  await runCase(6, 'Configurable branch limit validation (default 10, clear 409 at cap, configurable above 10)', async () => {
    const set2 = await apiReq('PUT', '/api/v1/branches/settings/limit', { token: tokMain, tenantId: orgId, body: { maxBranches: 2 } });
    assert(set2.status === 200 && set2.data.maxBranches === 2, 'Setting limit to 2 failed');

    const capped = await apiReq('POST', '/api/v1/branches', { token: tokMain, tenantId: orgId, body: { name: 'Over Limit Branch', code: 'OVER' } });
    assert(capped.status === 409 && typeof capped.data.error === 'string' && capped.data.error.toLowerCase().includes('limit'), `Expected 409 limit error, got ${capped.status}: ${capped.raw}`);

    const set25 = await apiReq('PUT', '/api/v1/branches/settings/limit', { token: tokMain, tenantId: orgId, body: { maxBranches: 25 } });
    assert(set25.status === 200 && set25.data.maxBranches === 25, 'Raising limit to 25 failed');
    return 'Cap=2 returned clear 409; raised cleanly to 25';
  });

  // ── TEST 7: Frontend UI Preservation & Integration Contract Verification ──
  await runCase(7, 'Frontend UI preservation & integration contract check (Dashboard, Layout, branchStore, api.ts, BranchManagement)', async () => {
    const feRoot = path.resolve(__dirname, '../../../frontend/src');
    const dashboardSrc = fs.readFileSync(path.join(feRoot, 'pages/Dashboard.tsx'), 'utf8');
    const layoutSrc = fs.readFileSync(path.join(feRoot, 'components/Layout.tsx'), 'utf8');
    const branchStoreSrc = fs.readFileSync(path.join(feRoot, 'store/branchStore.ts'), 'utf8');
    const apiSrc = fs.readFileSync(path.join(feRoot, 'services/api.ts'), 'utf8');
    const branchMgmtSrc = fs.readFileSync(path.join(feRoot, 'pages/BranchManagement.tsx'), 'utf8');

    // Dashboard preserves existing cards, visual intelligence & branch-keyed queries
    assert(dashboardSrc.includes('SalesCallingVisualIntelligence'), 'Dashboard must preserve SalesCallingVisualIntelligence');
    assert(dashboardSrc.includes('SalesFunnel3D'), 'Dashboard must preserve SalesFunnel3D');
    assert(dashboardSrc.includes("queryKey: ['dashboard-metrics', selectedBranchId]"), 'Dashboard metrics must key on selectedBranchId');
    assert(dashboardSrc.includes('HOT LEADS') && dashboardSrc.includes('WARM LEADS') && dashboardSrc.includes('DISBUSED') && dashboardSrc.includes('GIVEN LOGIN'), 'Dashboard must preserve existing status cards');

    // Layout preserves sidebar + Branches link + read-only Branch Identity pill (top-bar switcher intentionally removed in f09660b)
    assert(!layoutSrc.includes('aria-label="Select Branch"'), 'Layout header must not render the removed All Branches dropdown switcher');
    assert(layoutSrc.includes('to="/branches"'), 'Layout sidebar must preserve Branch Management navigation link');
    assert(layoutSrc.includes('!branchContext.canAccessAllBranches && branchContext.branchId'), 'Layout must display read-only branch identity pill for Branch Admin/Employee');
    assert(layoutSrc.includes('Create Lead') && layoutSrc.includes('My Campaign') && layoutSrc.includes('Leads Process') && layoutSrc.includes('Reports & Analytics') && layoutSrc.includes('Funnel Analysis') && layoutSrc.includes('Users Management'), 'Layout must preserve all existing sidebar sections');

    // Store & API security guards (Main Admin scoped automatically by portal hostname)
    assert(branchStoreSrc.includes('ctx.hostBranchId'), 'branchStore must scope Main Admin automatically by portal hostname');
    assert(branchStoreSrc.includes('if (!state.context?.canAccessAllBranches)'), 'branchStore must guard setSelectedBranchId');
    assert(apiSrc.includes('branchCtx?.canAccessAllBranches && selectedBranchId && selectedBranchId !== \'ALL\''), 'api.ts must only inject branchId for Main Admin');
    assert(branchMgmtSrc.includes('/reports/branch-comparison'), 'BranchManagement must integrate real Phase 4 branch comparison');

    return 'All 5 frontend integration & UI preservation contracts verified';
  });

  // Cleanup
  server.close();
  await disconnectPostgres();
  try { fs.rmSync(TEST_PG_DIR, { recursive: true, force: true }); } catch {}

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log('\n================================================================');
  console.log(`  PHASE 5 RESULT: ${passed}/${results.length} PASSED, ${failed} FAILED`);
  console.log('================================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error('Fatal Phase 5 test error:', err);
  try { if (server) server.close(); } catch {}
  try { await disconnectPostgres(); } catch {}
  process.exit(1);
});
