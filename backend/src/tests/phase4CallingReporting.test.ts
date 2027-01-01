/**
 * Phase 4 — Branch-Aware Calling, Reporting & Analytics Automated Test Suite
 *
 * Verifies:
 *  1. Calling dispositions, calling activities & dashboard recentActivities branch isolation
 *  2. Today's Follow-ups export (/dashboard/today-followups/export) branch isolation & reconciliation
 *  3. Campaign Matrix reports (daily/monthly/annual) + export-leads branch isolation & campaign dropdown safety
 *  4. Funnel Analysis (daily/monthly/annual + export) branch isolation & pre-cache auth enforcement
 *  5. Telecaller Performance branch isolation, assignment scoping & pre-cache auth enforcement
 *  6. Lead Reports + export branch isolation, status distribution & date filtering
 *  7. Main Admin Branch Comparison report (/reports/branch-comparison) & truthful telephony capability flags
 *  8. Cross-organization isolation & default-deny across all calling/reporting/funnel endpoints
 *  9. Performance & cache isolation benchmark across 2,000 multi-branch leads / 5 branches
 *
 * Runs strictly in isolated local PGlite inside os.tmpdir(). NEVER connects to production DB.
 */

import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const TEST_PG_DIR = path.join(os.tmpdir(), `inkcrm_phase4_call_rep_test_${Date.now()}`);
process.env.NODE_ENV = 'test';
process.env.PG_DATA_DIR = TEST_PG_DIR;
process.env.JWT_SECRET = 'phase4_test_jwt_secret_key_for_local_suite_only';
process.env.JWT_REFRESH_SECRET = 'phase4_test_jwt_refresh_secret_key_only';
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.ALLOW_DEMO_SEED;

import app from '../app';
import { connectPostgres, disconnectPostgres, queryPg } from '../config/postgres';
import Organization from '../models/Organization';
import Role from '../models/Role';
import User from '../models/User';
import ModuleDefinition from '../models/ModuleDefinition';
import CustomRecord from '../models/CustomRecord';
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
  console.log('  PHASE 4 — CALLING, REPORTING & ANALYTICS TEST SUITE');
  console.log('================================================================');
  console.log(`  Isolated PGlite dir: ${TEST_PG_DIR}\n`);

  await connectPostgres();
  server = app.listen(0);
  const addr = server.address() as any;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const pwdHash = await bcrypt.hash('TestPass@123', 10);
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const todayStr = istNow.toISOString().slice(0, 10);
  const todayMonth = String(istNow.getUTCMonth() + 1).padStart(2, '0');
  const todayYear = String(istNow.getUTCFullYear());

  // Seed Org A and Org B
  const org = await Organization.create({ name: 'Nova Lead Nexa P4', subdomain: 'novap4', plan: 'enterprise', isActive: true });
  const orgB = await Organization.create({ name: 'Other Org P4', subdomain: 'otherp4', plan: 'enterprise', isActive: true });
  const orgId = String(org._id);
  const orgBId = String(orgB._id);

  // Roles
  const adminRole = await Role.create({
    organizationId: orgId,
    name: 'Super Admin',
    isSystem: true,
    permissions: {
      menus: ['dashboard', 'leads', 'campaigns', 'campaignassignments', 'my_campaign', 'lead_reports', 'campaign_daily', 'campaign_monthly', 'campaign_annual', 'telecaller_reports', 'funnel_daily', 'funnel_monthly', 'funnel_annual', 'users_management', 'branches'],
      modules: [
        { moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'campaigns', create: true, read: 'all', update: 'all', delete: 'all' }
      ]
    }
  });
  const branchMgrRole = await Role.create({
    organizationId: orgId,
    name: 'Branch Manager',
    isSystem: false,
    permissions: {
      menus: ['dashboard', 'leads', 'campaigns', 'campaignassignments', 'my_campaign', 'lead_reports', 'campaign_daily', 'campaign_monthly', 'campaign_annual', 'telecaller_reports', 'funnel_daily', 'funnel_monthly', 'funnel_annual', 'users_management', 'branches'],
      modules: [
        { moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'campaigns', create: true, read: 'all', update: 'all', delete: 'all' }
      ]
    }
  });
  const empRole = await Role.create({
    organizationId: orgId,
    name: 'Telecaller',
    isSystem: false,
    permissions: {
      menus: ['dashboard', 'leads', 'my_campaign'], // No report export permissions!
      modules: [{ moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'none' }]
    }
  });
  const orgBAdminRole = await Role.create({
    organizationId: orgBId,
    name: 'Super Admin',
    isSystem: true,
    permissions: { menus: ['dashboard', 'leads', 'lead_reports'], modules: [{ moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'all' }] }
  });

  // Modules & Statuses
  const [leadMod, campMod, assignMod] = await Promise.all([
    ModuleDefinition.create({
      organizationId: orgId,
      name: 'Leads',
      apiPath: 'leads',
      singularLabel: 'Lead',
      pluralLabel: 'Leads',
      fields: [
        { name: 'firstName', label: 'First Name', type: 'text', required: false },
        { name: 'phone', label: 'Phone', type: 'phone', required: false },
        { name: 'status', label: 'Status', type: 'select', required: false }
      ]
    }),
    ModuleDefinition.create({
      organizationId: orgId,
      name: 'Campaigns',
      apiPath: 'campaigns',
      singularLabel: 'Campaign',
      pluralLabel: 'Campaigns',
      fields: [{ name: 'campaignName', label: 'Campaign Name', type: 'text', required: false }]
    }),
    ModuleDefinition.create({
      organizationId: orgId,
      name: 'Campaign Assignments',
      apiPath: 'campaignassignments',
      singularLabel: 'Assignment',
      pluralLabel: 'Assignments',
      fields: [{ name: 'campaignName', label: 'Campaign Name', type: 'text', required: false }]
    })
  ]);
  await ModuleDefinition.create({ organizationId: orgBId, name: 'Leads', apiPath: 'leads', singularLabel: 'Lead', pluralLabel: 'Leads', fields: [] });

  await Promise.all([
    Status.create({ organizationId: orgId, name: 'HOT LEADS', color: '#EF4444', dashboardVisibility: true, isSuccess: false, isFinal: false, order: 1 }),
    Status.create({ organizationId: orgId, name: 'WARM LEADS', color: '#F59E0B', dashboardVisibility: true, isSuccess: false, isFinal: false, order: 2 }),
    Status.create({ organizationId: orgId, name: 'APPROVED', color: '#10B981', dashboardVisibility: true, isSuccess: true, isFinal: false, order: 3 }),
    Status.create({ organizationId: orgId, name: 'DISBUSED', color: '#059669', dashboardVisibility: true, isSuccess: true, isFinal: true, order: 4 }),
    Status.create({ organizationId: orgId, name: 'REJECTED', color: '#DC2626', dashboardVisibility: true, isSuccess: false, isFinal: true, order: 5 })
  ]);

  const mkUser = (organizationId: string, firstName: string, lastName: string, email: string, roleId: string) =>
    User.create({
      organizationId,
      firstName,
      lastName,
      email,
      passwordHash: pwdHash,
      roleId,
      isActive: true,
      isApproved: true,
      approvalStatus: 'approved',
      skipFace: true,
      skipLocation: true
    });

  const mainAdmin = await mkUser(orgId, 'Main', 'Owner', 'main@p4.test', String(adminRole._id));
  const baA = await mkUser(orgId, 'BranchA', 'Mgr', 'baa@p4.test', String(branchMgrRole._id));
  const baB = await mkUser(orgId, 'BranchB', 'Mgr', 'bab@p4.test', String(branchMgrRole._id));
  const empA = await mkUser(orgId, 'Caller', 'Alpha', 'empa@p4.test', String(empRole._id));
  const empB = await mkUser(orgId, 'Caller', 'Beta', 'empb@p4.test', String(empRole._id));
  const unassigned = await mkUser(orgId, 'NoBranch', 'User', 'nob@p4.test', String(empRole._id));
  const orgBAdmin = await mkUser(orgBId, 'OrgB', 'Admin', 'admin@orgb.test', String(orgBAdminRole._id));

  const tokMain = signToken(mainAdmin);
  const tokBAA = signToken(baA);
  const tokBAB = signToken(baB);
  const tokEmpA = signToken(empA);
  const tokEmpB = signToken(empB);
  const tokUnassigned = signToken(unassigned);
  const tokOrgB = signToken(orgBAdmin);

  // Setup Main Admin + Branch A (Main Branch) + Branch B
  await apiReq('POST', '/api/v1/branches/designate-main-admin', { token: tokMain, tenantId: orgId, body: { userId: String(mainAdmin._id) } });
  const bARes = await apiReq('POST', '/api/v1/branches', { token: tokMain, tenantId: orgId, body: { name: 'Main Branch', code: 'HQ-A', isMainBranch: true } });
  const bBRes = await apiReq('POST', '/api/v1/branches', { token: tokMain, tenantId: orgId, body: { name: 'Branch B - South', code: 'STH-B' } });
  const branchAId = String(bARes.data._id || bARes.data.id);
  const branchBId = String(bBRes.data._id || bBRes.data.id);

  await apiReq('PUT', `/api/v1/branches/${branchAId}/admin`, { token: tokMain, tenantId: orgId, body: { userId: String(baA._id) } });
  await apiReq('PUT', `/api/v1/branches/${branchBId}/admin`, { token: tokMain, tenantId: orgId, body: { userId: String(baB._id) } });
  await apiReq('PUT', `/api/v1/branches/${branchAId}/employees`, { token: tokMain, tenantId: orgId, body: { userIds: [String(empA._id)] } });
  await apiReq('PUT', `/api/v1/branches/${branchBId}/employees`, { token: tokMain, tenantId: orgId, body: { userIds: [String(empB._id)] } });

  // Create branch-private campaigns
  await apiReq('POST', '/api/v1/records/campaigns', { token: tokBAA, tenantId: orgId, body: { data: { campaignName: 'PRIV-CAMP-A', name: 'PRIV-CAMP-A' } } });
  await apiReq('POST', '/api/v1/records/campaigns', { token: tokBAB, tenantId: orgId, body: { data: { campaignName: 'PRIV-CAMP-B', name: 'PRIV-CAMP-B' } } });
  // Create branch-scoped campaign assignment records
  await CustomRecord.create({ organizationId: orgId, moduleId: String(assignMod._id), branchId: branchAId, data: { campaignName: 'PRIV-CAMP-A', assignedTo: 'Caller Alpha', telecaller: 'Caller Alpha' } });
  await CustomRecord.create({ organizationId: orgId, moduleId: String(assignMod._id), branchId: branchBId, data: { campaignName: 'PRIV-CAMP-B', assignedTo: 'Caller Beta', telecaller: 'Caller Beta' } });

  // Seed realistic dialed/calling leads across Branch A (2 leads) and Branch B (3 leads)
  // Branch A: 1 HOT LEADS (with today's followUpDate), 1 APPROVED -> total 2 leads, 1 hot, 1 approved, 1 converted, 1 today followup
  const leadA1 = await apiReq('POST', '/api/v1/records/leads', {
    token: tokEmpA,
    tenantId: orgId,
    body: {
      data: {
        firstName: 'CustA1',
        phone: '9100000001',
        status: 'HOT LEADS',
        dialStatus: 'Hot Leads',
        callAttempts: 1,
        campaignName: 'PRIV-CAMP-A',
        assignedTo: 'Caller Alpha',
        followUpDate: todayStr,
        amount: '500000'
      }
    }
  });
  const leadA2 = await apiReq('POST', '/api/v1/records/leads', {
    token: tokEmpA,
    tenantId: orgId,
    body: {
      data: {
        firstName: 'CustA2',
        phone: '9100000002',
        status: 'APPROVED',
        dialStatus: 'Approved',
        callAttempts: 2,
        campaignName: 'PRIV-CAMP-A',
        assignedTo: 'Caller Alpha',
        amount: '750000'
      }
    }
  });
  // Branch B: 2 DISBUSED, 1 REJECTED (and 1 DISBUSED won't count in today's followups, so put followUpDate on a HOT? Wait: keep 2 DISBUSED + 1 REJECTED, and test followUpDate on a WARM lead? Actually let's set leadB1=WARM LEADS with todayStr, leadB2=DISBUSED, leadB3=REJECTED -> Branch B: 3 leads, 1 warm+todayFollowup, 1 disbursed/converted, 1 rejected/lost!)
  const leadB1 = await apiReq('POST', '/api/v1/records/leads', {
    token: tokEmpB,
    tenantId: orgId,
    body: {
      data: {
        firstName: 'CustB1',
        phone: '9200000001',
        status: 'WARM LEADS',
        dialStatus: 'Warm Leads',
        callAttempts: 1,
        campaignName: 'PRIV-CAMP-B',
        assignedTo: 'Caller Beta',
        followUpDate: todayStr,
        amount: '300000'
      }
    }
  });
  const leadB2 = await apiReq('POST', '/api/v1/records/leads', {
    token: tokEmpB,
    tenantId: orgId,
    body: {
      data: {
        firstName: 'CustB2',
        phone: '9200000002',
        status: 'DISBUSED',
        dialStatus: 'Disbused',
        callAttempts: 3,
        campaignName: 'PRIV-CAMP-B',
        assignedTo: 'Caller Beta',
        amount: '900000'
      }
    }
  });
  const leadB3 = await apiReq('POST', '/api/v1/records/leads', {
    token: tokEmpB,
    tenantId: orgId,
    body: {
      data: {
        firstName: 'CustB3',
        phone: '9200000003',
        status: 'REJECTED',
        dialStatus: 'Rejected',
        callAttempts: 1,
        campaignName: 'PRIV-CAMP-B',
        assignedTo: 'Caller Beta',
        amount: '200000'
      }
    }
  });

  assert(leadA1.status === 201 && leadA2.status === 201 && leadB1.status === 201 && leadB2.status === 201 && leadB3.status === 201, 'Seed leads failed');
  const leadA1Id = String(leadA1.data._id || leadA1.data.id);
  const leadB1Id = String(leadB1.data._id || leadB1.data.id);

  // Trigger a calling disposition update on leadA1 & leadB1 to generate calling edit/status activities
  await apiReq('PUT', `/api/v1/records/leads/${leadA1Id}`, {
    token: tokEmpA,
    tenantId: orgId,
    body: { data: { notes: 'Called via tel: link - customer requested callback' } }
  });
  await apiReq('PUT', `/api/v1/records/leads/${leadB1Id}`, {
    token: tokEmpB,
    tenantId: orgId,
    body: { data: { notes: 'Called via tel: link - Branch B follow-up' } }
  });

  // ── TEST 1: Calling Dispositions, Activities & Dashboard recentActivities Branch Isolation ──
  await runCase(1, 'Calling activities & Dashboard recentActivities strictly branch-isolated (zero cross-branch leak)', async () => {
    serverCache.clear();
    const dashBAA = await apiReq('GET', '/api/v1/dashboard/metrics?refresh=true', { token: tokBAA, tenantId: orgId });
    assert(dashBAA.status === 200, `BA-A dashboard failed: ${dashBAA.status}`);
    assert(dashBAA.data.totalLeads === 2, `BA-A expected 2 leads, got ${dashBAA.data.totalLeads}`);
    assert(dashBAA.data.todayFollowupsCount === 1, `BA-A expected 1 today followup, got ${dashBAA.data.todayFollowupsCount}`);
    const actsBAA = dashBAA.data.recentActivities || [];
    assert(actsBAA.length > 0, 'BA-A should see own branch recent activities');
    assert(
      actsBAA.every((a: any) => String(a.branchId) === branchAId),
      `BA-A recentActivities leaked cross-branch activity: ${JSON.stringify(actsBAA.map((a: any) => a.branchId))}`
    );

    const dashMainB = await apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branchBId}&refresh=true`, { token: tokMain, tenantId: orgId });
    assert(dashMainB.status === 200 && dashMainB.data.totalLeads === 3, `Main Admin Branch B dashboard expected 3 leads, got ${dashMainB.data?.totalLeads}`);
    assert(
      (dashMainB.data.recentActivities || []).every((a: any) => String(a.branchId) === branchBId),
      'Main Admin ?branchId=B recentActivities must strictly match Branch B'
    );

    // Cross-branch lead calling activity access blocked (403)
    const crossAct = await apiReq('GET', `/api/v1/records/leads/${leadB1Id}/activities`, { token: tokBAA, tenantId: orgId });
    assert(crossAct.status === 403, `BA-A accessing Branch B lead activities must be 403, got ${crossAct.status}`);

    return `BA-A acts=${actsBAA.length} (all Branch A), MainAdmin?B acts=${dashMainB.data.recentActivities.length} (all Branch B)`;
  });

  // ── TEST 2: Today's Follow-ups Export Branch Isolation & 1:1 Reconciliation ──
  await runCase(2, "Today's Follow-ups export (/dashboard/today-followups/export) branch isolation & reconciliation", async () => {
    const expMainAll = await apiReq('GET', '/api/v1/dashboard/today-followups/export', { token: tokMain, tenantId: orgId });
    assert(expMainAll.status === 200 && expMainAll.data.total === 2, `Main Admin total expected 2, got ${expMainAll.data?.total}`);

    const expMainA = await apiReq('GET', `/api/v1/dashboard/today-followups/export?branchId=${branchAId}`, { token: tokMain, tenantId: orgId });
    assert(expMainA.status === 200 && expMainA.data.total === 1, `Main Admin ?branchId=A expected 1, got ${expMainA.data?.total}`);
    assert(expMainA.data.userSummary[0]?.userName === 'Caller Alpha', `Expected Caller Alpha, got ${JSON.stringify(expMainA.data.userSummary)}`);

    const expBAA = await apiReq('GET', '/api/v1/dashboard/today-followups/export', { token: tokBAA, tenantId: orgId });
    assert(expBAA.status === 200 && expBAA.data.total === 1 && expBAA.data.userSummary[0]?.userName === 'Caller Alpha', 'BA-A followup export mismatch');

    const expBAACross = await apiReq('GET', `/api/v1/dashboard/today-followups/export?branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(expBAACross.status === 403, `BA-A cross-branch followup export must be 403, got ${expBAACross.status}`);

    return 'Main=2, Main?A=1, BA-A=1, BA-A?B=403';
  });

  // ── TEST 3: Campaign Matrix (Daily / Monthly / Annual) + Export Leads Branch Isolation ──
  await runCase(3, 'Campaign Matrix (daily/monthly/annual) + export-leads branch isolation & private campaign safety', async () => {
    serverCache.clear();
    const qsDaily = `period=daily&date=${todayStr}&month=${todayMonth}&year=${todayYear}&refresh=true`;
    const qsMonthly = `period=monthly&month=${todayMonth}&year=${todayYear}&refresh=true`;
    const qsAnnual = `period=annually&year=${todayYear}&refresh=true`;

    for (const qs of [qsDaily, qsMonthly, qsAnnual]) {
      const mMain = await apiReq('GET', `/api/v1/reports/campaign-matrix?${qs}`, { token: tokMain, tenantId: orgId });
      assert(mMain.status === 200 && mMain.data.summary.callsMade === 5, `Main Admin (${qs}) expected 5 callsMade, got ${mMain.data?.summary?.callsMade}`);
      assert(mMain.data.summary.hotLeads === 1 && mMain.data.summary.approved === 1 && mMain.data.summary.disbursed === 1, `Main Admin stage totals mismatch (${qs}): ${JSON.stringify(mMain.data.summary)}`);

      const mBAA = await apiReq('GET', `/api/v1/reports/campaign-matrix?${qs}`, { token: tokBAA, tenantId: orgId });
      assert(mBAA.status === 200 && mBAA.data.summary.callsMade === 2, `BA-A (${qs}) expected 2 callsMade, got ${mBAA.data?.summary?.callsMade}`);
      assert(mBAA.data.campaignsList.includes('PRIV-CAMP-A') && !mBAA.data.campaignsList.includes('PRIV-CAMP-B'), `BA-A campaignsList leaked Branch B campaign: ${JSON.stringify(mBAA.data.campaignsList)}`);

      const mBAB = await apiReq('GET', `/api/v1/reports/campaign-matrix?${qs}`, { token: tokBAB, tenantId: orgId });
      assert(mBAB.status === 200 && mBAB.data.summary.callsMade === 3, `BA-B (${qs}) expected 3 callsMade, got ${mBAB.data?.summary?.callsMade}`);
      assert(mBAB.data.campaignsList.includes('PRIV-CAMP-B') && !mBAB.data.campaignsList.includes('PRIV-CAMP-A'), `BA-B campaignsList leaked Branch A campaign: ${JSON.stringify(mBAB.data.campaignsList)}`);
    }

    // Export leads: BA-A gets exact 2 Branch A leads; cross-branch ?branchId=B -> 403; Employee -> 403
    const expBAA = await apiReq('GET', `/api/v1/reports/campaign-matrix/export-leads?period=daily&date=${todayStr}&metric=callsMade&refresh=true`, { token: tokBAA, tenantId: orgId });
    assert(expBAA.status === 200 && expBAA.data.totalMatched === 2, `BA-A export-leads expected 2, got ${expBAA.data?.totalMatched}`);
    const expCross = await apiReq('GET', `/api/v1/reports/campaign-matrix/export-leads?period=daily&date=${todayStr}&metric=callsMade&branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(expCross.status === 403, `BA-A cross-branch export-leads must be 403, got ${expCross.status}`);
    const expEmp = await apiReq('GET', `/api/v1/reports/campaign-matrix/export-leads?period=daily&date=${todayStr}&metric=callsMade`, { token: tokEmpA, tenantId: orgId });
    assert(expEmp.status === 403, `Unauthorized Employee export-leads must be 403, got ${expEmp.status}`);

    return 'Daily/Monthly/Annual totals (Main=5, A=2, B=3), private campaigns hidden, export guards verified';
  });

  // ── TEST 4: Funnel Analysis (Daily / Monthly / Annual + Export) & Pre-Cache Authorization ──
  await runCase(4, 'Funnel Analysis branch isolation, pre-cache authorization, campaign safety & export guard', async () => {
    serverCache.clear();
    // Warm Main Admin funnel cache first
    const fMain = await apiReq('GET', `/api/v1/reports/funnel-analytics?period=daily&date=${todayStr}`, { token: tokMain, tenantId: orgId });
    assert(fMain.status === 200 && fMain.data.summary.totalLeads === 5, `Main funnel expected 5, got ${fMain.data?.summary?.totalLeads}`);
    assert(fMain.data.summary.convertedLeads === 2 && fMain.data.summary.lostLeads === 1, `Main funnel won/lost mismatch: ${JSON.stringify(fMain.data.summary)}`);

    // Main Admin per-branch funnel
    const fMainA = await apiReq('GET', `/api/v1/reports/funnel-analytics?period=daily&date=${todayStr}&branchId=${branchAId}`, { token: tokMain, tenantId: orgId });
    assert(fMainA.status === 200 && fMainA.data.summary.totalLeads === 2 && fMainA.data.summary.convertedLeads === 1, 'Main Admin ?branchId=A funnel mismatch');

    // BA-A & BA-B (no cache leak from Main Admin!)
    const fBAA = await apiReq('GET', `/api/v1/reports/funnel-analytics?period=daily&date=${todayStr}`, { token: tokBAA, tenantId: orgId });
    assert(fBAA.status === 200 && fBAA.data.summary.totalLeads === 2 && fBAA.data.summary.convertedLeads === 1, `BA-A funnel mismatch: ${JSON.stringify(fBAA.data?.summary)}`);
    assert(!fBAA.data.campaignsList.includes('PRIV-CAMP-B'), 'BA-A funnel leaked Branch B campaign name');

    const fBAB = await apiReq('GET', `/api/v1/reports/funnel-analytics?period=daily&date=${todayStr}`, { token: tokBAB, tenantId: orgId });
    assert(fBAB.status === 200 && fBAB.data.summary.totalLeads === 3 && fBAB.data.summary.convertedLeads === 1 && fBAB.data.summary.lostLeads === 1, `BA-B funnel mismatch: ${JSON.stringify(fBAB.data?.summary)}`);
    assert(!fBAB.data.campaignsList.includes('PRIV-CAMP-A'), 'BA-B funnel leaked Branch A campaign name');

    // Cross-branch ?branchId= rejected even when cache is warm (403); Employee export rejected (403)
    const fCross = await apiReq('GET', `/api/v1/reports/funnel-analytics?period=daily&date=${todayStr}&branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(fCross.status === 403, `BA-A cross-branch funnel must be 403, got ${fCross.status}`);
    const fEmpExp = await apiReq('GET', `/api/v1/reports/funnel-analytics?period=daily&date=${todayStr}&export=true`, { token: tokEmpA, tenantId: orgId });
    assert(fEmpExp.status === 403, `Employee funnel export must be 403, got ${fEmpExp.status}`);

    return 'Main=5(won=2,lost=1), A=2(won=1), B=3(won=1,lost=1); pre-cache auth & export guard verified';
  });

  // ── TEST 5: Telecaller Performance Branch Isolation, Assignment Scoping & Pre-Cache Auth ──
  await runCase(5, 'Telecaller Performance branch isolation, assignment scoping & pre-cache auth', async () => {
    serverCache.clear();
    const tpMain = await apiReq('GET', `/api/v1/reports/telecaller-performance?year=${todayYear}&month=ALL`, { token: tokMain, tenantId: orgId });
    assert(tpMain.status === 200 && tpMain.data.summary.totalCallsConnected === 5, `Main telecaller-perf expected 5, got ${tpMain.data?.summary?.totalCallsConnected}`);

    const tpBAA = await apiReq('GET', `/api/v1/reports/telecaller-performance?year=${todayYear}&month=ALL`, { token: tokBAA, tenantId: orgId });
    assert(tpBAA.status === 200 && tpBAA.data.summary.totalCallsConnected === 2, `BA-A telecaller-perf expected 2, got ${tpBAA.data?.summary?.totalCallsConnected}`);
    assert(!(tpBAA.data.agents || []).some((a: any) => a.name === 'Caller Beta'), 'BA-A telecaller-perf leaked Branch B agent');
    assert(!tpBAA.data.campaignsList.includes('PRIV-CAMP-B'), 'BA-A telecaller-perf leaked Branch B campaign');

    const tpBAB = await apiReq('GET', `/api/v1/reports/telecaller-performance?year=${todayYear}&month=ALL`, { token: tokBAB, tenantId: orgId });
    assert(tpBAB.status === 200 && tpBAB.data.summary.totalCallsConnected === 3, `BA-B telecaller-perf expected 3, got ${tpBAB.data?.summary?.totalCallsConnected}`);
    assert(!(tpBAB.data.agents || []).some((a: any) => a.name === 'Caller Alpha'), 'BA-B telecaller-perf leaked Branch A agent');

    const tpCross = await apiReq('GET', `/api/v1/reports/telecaller-performance?year=${todayYear}&branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(tpCross.status === 403, `BA-A cross-branch telecaller-perf must be 403, got ${tpCross.status}`);

    return 'Main=5, A=2 (Alpha only), B=3 (Beta only), cross-branch=403';
  });

  // ── TEST 6: Lead Reports + Export Branch Isolation & Date Filters ──
  await runCase(6, 'Lead Reports + export branch isolation, private campaign safety & date filters', async () => {
    serverCache.clear();
    const lrMain = await apiReq('GET', `/api/v1/reports/lead-reports?fromDate=${todayStr}&toDate=${todayStr}&refresh=true`, { token: tokMain, tenantId: orgId });
    assert(lrMain.status === 200 && lrMain.data.summary.totalLeads === 5, `Main lead-reports expected 5, got ${lrMain.data?.summary?.totalLeads}`);

    const lrBAA = await apiReq('GET', `/api/v1/reports/lead-reports?fromDate=${todayStr}&toDate=${todayStr}&refresh=true`, { token: tokBAA, tenantId: orgId });
    assert(lrBAA.status === 200 && lrBAA.data.summary.totalLeads === 2, `BA-A lead-reports expected 2, got ${lrBAA.data?.summary?.totalLeads}`);
    assert(!lrBAA.data.campaignsList.includes('PRIV-CAMP-B'), 'BA-A lead-reports leaked Branch B campaign');

    const lrBAB = await apiReq('GET', `/api/v1/reports/lead-reports?fromDate=${todayStr}&toDate=${todayStr}&refresh=true`, { token: tokBAB, tenantId: orgId });
    assert(lrBAB.status === 200 && lrBAB.data.summary.totalLeads === 3, `BA-B lead-reports expected 3, got ${lrBAB.data?.summary?.totalLeads}`);
    assert(!lrBAB.data.campaignsList.includes('PRIV-CAMP-A'), 'BA-B lead-reports leaked Branch A campaign');

    // Out-of-range date filter returns 0
    const lrPast = await apiReq('GET', '/api/v1/reports/lead-reports?fromDate=2020-01-01&toDate=2020-01-02&refresh=true', { token: tokBAA, tenantId: orgId });
    assert(lrPast.status === 200 && lrPast.data.summary.totalLeads === 0, 'Date filter out-of-range should return 0');

    // Export security
    const lrCrossExp = await apiReq('GET', `/api/v1/reports/lead-reports?export=true&branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(lrCrossExp.status === 403, `BA-A cross-branch lead-reports export must be 403, got ${lrCrossExp.status}`);
    const lrEmpExp = await apiReq('GET', '/api/v1/reports/lead-reports?export=true', { token: tokEmpA, tenantId: orgId });
    assert(lrEmpExp.status === 403, `Employee lead-reports export must be 403, got ${lrEmpExp.status}`);

    return 'Main=5, A=2, B=3, date filter=0 for 2020, export guards=403';
  });

  // ── TEST 7: Main Admin Branch Comparison Report & Truthful Telephony Capability Flags ──
  await runCase(7, 'Main Admin branch comparison report (/reports/branch-comparison) & truthful telephony metadata', async () => {
    const baBlocked = await apiReq('GET', '/api/v1/reports/branch-comparison', { token: tokBAA, tenantId: orgId });
    assert(baBlocked.status === 403, `Branch Admin must get 403 on branch-comparison, got ${baBlocked.status}`);
    const empBlocked = await apiReq('GET', '/api/v1/reports/branch-comparison', { token: tokEmpA, tenantId: orgId });
    assert(empBlocked.status === 403, `Employee must get 403 on branch-comparison, got ${empBlocked.status}`);

    const comp = await apiReq('GET', `/api/v1/reports/branch-comparison?fromDate=${todayStr}&toDate=${todayStr}&refresh=true`, { token: tokMain, tenantId: orgId });
    assert(comp.status === 200, `Main Admin branch-comparison failed: ${comp.status}: ${comp.raw}`);
    assert(comp.data.organizationTotals.totalPipelineLeads === 5, `Org total expected 5, got ${comp.data.organizationTotals.totalPipelineLeads}`);
    assert(comp.data.organizationTotals.todayFollowups === 2, `Org todayFollowups expected 2, got ${comp.data.organizationTotals.todayFollowups}`);

    const rowA = comp.data.branches.find((b: any) => b.branchId === branchAId);
    const rowB = comp.data.branches.find((b: any) => b.branchId === branchBId);
    assert(rowA && rowA.totalPipelineLeads === 2 && rowA.hotLeads === 1 && rowA.approved === 1 && rowA.todayFollowups === 1, `Branch A comparison mismatch: ${JSON.stringify(rowA)}`);
    assert(rowB && rowB.totalPipelineLeads === 3 && rowB.warmLeads === 1 && rowB.disbursed === 1 && rowB.rejected === 1 && rowB.todayFollowups === 1, `Branch B comparison mismatch: ${JSON.stringify(rowB)}`);

    // Truthful telephony flags: NEVER fabricate carrier metrics
    const tc = comp.data.telephonyCapabilities;
    assert(
      tc &&
        tc.dialingMethod === 'tel_link_only' &&
        tc.actualConnectedCallsAvailable === false &&
        tc.missedCallsAvailable === false &&
        tc.callDurationAvailable === false &&
        tc.callRecordingsAvailable === false,
      `Telephony capability truthfulness failed: ${JSON.stringify(tc)}`
    );

    return 'Main Admin 200 (Org=5, A=2, B=3, telephony=tel_link_only/unfabricated); BA/Emp=403';
  });

  // ── TEST 8: Cross-Organization Isolation & Default-Deny Across All Phase 4 Endpoints ──
  await runCase(8, 'Cross-organization isolation & unassigned-user default-deny across all Phase 4 endpoints', async () => {
    const phase4Endpoints = [
      '/api/v1/dashboard/metrics',
      '/api/v1/dashboard/today-followups/export',
      `/api/v1/reports/campaign-matrix?period=daily&date=${todayStr}`,
      `/api/v1/reports/funnel-analytics?period=daily&date=${todayStr}`,
      `/api/v1/reports/telecaller-performance?year=${todayYear}`,
      '/api/v1/reports/lead-reports',
      '/api/v1/reports/branch-comparison'
    ];
    for (const ep of phase4Endpoints) {
      const rUn = await apiReq('GET', ep, { token: tokUnassigned, tenantId: orgId });
      assert(rUn.status === 403, `Unassigned user must get 403 on ${ep}, got ${rUn.status}`);
    }

    // Org B Admin trying to query Org A's branchAId
    const crossOrgDash = await apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branchAId}`, { token: tokOrgB, tenantId: orgBId });
    assert(crossOrgDash.status === 404 || crossOrgDash.status === 403, `Org B querying Org A branch must fail, got ${crossOrgDash.status}`);
    const crossOrgRep = await apiReq('GET', `/api/v1/reports/lead-reports?branchId=${branchAId}`, { token: tokOrgB, tenantId: orgBId });
    assert(crossOrgRep.status === 404 || crossOrgRep.status === 403, `Org B lead-reports on Org A branch must fail, got ${crossOrgRep.status}`);

    return 'All 7 endpoints default-deny unassigned (403); cross-org branchId blocked (404)';
  });

  // ── TEST 9: Multi-Branch Reporting Performance & Cache Isolation Benchmark (2,000 Leads / 5 Branches) ──
  await runCase(9, 'Performance & cache isolation across 2,000 multi-branch leads / 5 branches', async () => {
    const bC = await apiReq('POST', '/api/v1/branches', { token: tokMain, tenantId: orgId, body: { name: 'Branch C', code: 'BR-C' } });
    const bD = await apiReq('POST', '/api/v1/branches', { token: tokMain, tenantId: orgId, body: { name: 'Branch D', code: 'BR-D' } });
    const bE = await apiReq('POST', '/api/v1/branches', { token: tokMain, tenantId: orgId, body: { name: 'Branch E', code: 'BR-E' } });
    const branches5 = [branchAId, branchBId, String(bC.data._id), String(bD.data._id), String(bE.data._id)];
    const bulk: any[] = [];
    const statuses5 = ['HOT LEADS', 'WARM LEADS', 'APPROVED', 'DISBUSED', 'REJECTED'];
    for (let i = 0; i < 2000; i++) {
      bulk.push({
        organizationId: orgId,
        moduleId: String(leadMod._id),
        branchId: branches5[i % 5],
        createdBy: String(empA._id),
        data: {
          firstName: `ScaleLead${i}`,
          status: statuses5[i % 5],
          dialStatus: statuses5[i % 5],
          dialedAt: new Date().toISOString(),
          callAttempts: 1,
          amount: '100000',
          assignedTo: i % 5 === 0 ? 'Caller Alpha' : 'Caller Beta'
        }
      });
    }
    await CustomRecord.insertMany(bulk);
    await queryPg('ANALYZE custom_records');
    serverCache.clear();

    // Cold vs Warm cache + strict branch isolation verification
    const t0 = Date.now();
    const coldA = await apiReq('GET', '/api/v1/dashboard/metrics', { token: tokBAA, tenantId: orgId });
    const coldAMs = Date.now() - t0;
    const t1 = Date.now();
    const warmA = await apiReq('GET', '/api/v1/dashboard/metrics', { token: tokBAA, tenantId: orgId });
    const warmAMs = Date.now() - t1;
    const coldB = await apiReq('GET', '/api/v1/dashboard/metrics', { token: tokBAB, tenantId: orgId });
    assert(coldA.headers['x-cache'] === 'MISS' && warmA.headers['x-cache'] === 'HIT', 'Dashboard cache MISS->HIT expected');
    assert(coldA.data.totalLeads === 402 && coldB.data.totalLeads === 403, `Expected exact isolated counts A=402, B=403, got A=${coldA.data.totalLeads}, B=${coldB.data.totalLeads}`);

    const tComp = Date.now();
    const compRes = await apiReq('GET', '/api/v1/reports/branch-comparison?refresh=true', { token: tokMain, tenantId: orgId });
    const compMs = Date.now() - tComp;
    assert(compRes.status === 200 && compRes.data.organizationTotals.totalPipelineLeads === 2005, `Expected 2005 total leads, got ${compRes.data?.organizationTotals?.totalPipelineLeads}`);

    const explainPlan = await queryPg(
      `EXPLAIN SELECT LOWER(TRIM(data->>'status')), COUNT(*) FROM custom_records
       WHERE organization_id = $1 AND branch_id = $2 AND module_id = $3
       GROUP BY 1`,
      [orgId, branchAId, String(leadMod._id)]
    );
    const planText = explainPlan.map((r: any) => r['QUERY PLAN']).join('\n');
    const indexed = planText.includes('Index') || planText.includes('Bitmap');
    assert(indexed, `Expected indexed branch report query plan, got:\n${planText}`);

    return `2,005 leads: dashA cold=${coldAMs}ms warm=${warmAMs}ms (A=402, B=403), branch-comp=${compMs}ms, indexed=true`;
  });

  // Cleanup
  server.close();
  await disconnectPostgres();
  try { fs.rmSync(TEST_PG_DIR, { recursive: true, force: true }); } catch {}

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log('\n================================================================');
  console.log(`  PHASE 4 RESULT: ${passed}/${results.length} PASSED, ${failed} FAILED`);
  console.log('================================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error('Fatal Phase 4 test error:', err);
  try { if (server) server.close(); } catch {}
  try { await disconnectPostgres(); } catch {}
  process.exit(1);
});
