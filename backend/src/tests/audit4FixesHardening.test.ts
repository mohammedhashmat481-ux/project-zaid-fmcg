/**
 * Nova Lead Nexa — Post-Audit 4-Fix Hardening, Isolation, Security & Cache Benchmark Suite
 * Runs strictly against isolated temporary PGlite databases (ZERO production DB access).
 *
 * Covers:
 *  - Fix 1: Main Admin NULL branch_id defaulting (lead, bulk-import, campaign, user) & strict campaign-name isolation
 *  - Fix 2: Refresh-token rotation/revocation/active-user/host-lock & direct /uploads/* active/host/branch/path security
 *  - Fix 3: Zero pg@9 concurrent client.query deprecation warning on sequential branch deactivation transaction
 *  - Fix 4: Branch Management & Branch Comparison single-flight caching, permission separation, invalidation & latency measurements
 */
import os from 'os';
import path from 'path';
import fs from 'fs';
import http from 'http';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const tempDbDir = path.join(os.tmpdir(), `inkcrm_audit4_hardening_${Date.now()}`);
const tempUploadDir = path.join(os.tmpdir(), `inkcrm_audit4_uploads_${Date.now()}`);
fs.mkdirSync(tempUploadDir, { recursive: true });

process.env.PG_DATA_DIR = tempDbDir;
process.env.UPLOADS_DIR = tempUploadDir;
process.env.NODE_ENV = 'development';
process.env.DATABASE_URL = '';
process.env.POSTGRES_URL = '';
process.env.PRIMARY_APP_DOMAIN = 'novaleadnexa.in';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'audit4_test_jwt_secret_64chars_abcdefghijklmnopqrstuvwxyz0123456';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'audit4_test_refresh_secret_64chars_0123456789abcdefghijk';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '12345678901234567890123456789012';

import app from '../app';
import { connectPostgres, disconnectPostgres } from '../config/postgres';
import Organization from '../models/Organization';
import Role from '../models/Role';
import User from '../models/User';
import Branch from '../models/Branch';
import ModuleDefinition from '../models/ModuleDefinition';
import CustomRecord from '../models/CustomRecord';
import Document from '../models/Document';
import Notification from '../models/Notification';
import AuditLog from '../models/AuditLog';
import Status from '../models/Status';
import ReportDefinition from '../models/ReportDefinition';
import { serverCache } from '../utils/cache';

let server: http.Server;
let port = 0;
let passed = 0;
let failed = 0;
const capturedWarnings: string[] = [];

process.on('warning', (w) => {
  capturedWarnings.push(`${w.name}: ${w.message}`);
});

function assert(cond: any, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function hostReq(
  method: string,
  reqPath: string,
  opts: { host?: string; xForwardedHost?: string; token?: string; tenantId?: string; body?: any } = {}
): Promise<{ status: number; data: any; raw: string; headers: http.IncomingHttpHeaders; elapsedMs: number }> {
  const start = process.hrtime.bigint();
  return new Promise((resolve, reject) => {
    const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const headers: Record<string, string> = { Connection: 'close' };
    if (opts.host !== undefined) headers['Host'] = opts.host;
    if (opts.xForwardedHost !== undefined) headers['X-Forwarded-Host'] = opts.xForwardedHost;
    if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
    if (opts.tenantId) headers['x-tenant-id'] = opts.tenantId;
    if (bodyStr !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr).toString();
    }
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers, agent: false },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
          let data: any = raw;
          try { data = raw ? JSON.parse(raw) : {}; } catch {}
          resolve({ status: res.statusCode || 0, data, raw, headers: res.headers, elapsedMs });
        });
      }
    );
    req.on('error', reject);
    if (bodyStr !== undefined) req.write(bodyStr);
    req.end();
  });
}

function signToken(user: any): string {
  return jwt.sign(
    { id: String(user._id || user.id), email: user.email, roleId: String(user.roleId), organizationId: String(user.organizationId) },
    process.env.JWT_SECRET!,
    { expiresIn: '1h' }
  );
}

async function runCase(id: number, name: string, fn: () => Promise<string>) {
  try {
    const detail = await fn();
    passed++;
    console.log(`  ✅ [${id}] PASS — ${name} (${detail})`);
  } catch (err: any) {
    failed++;
    console.error(`  ❌ [${id}] FAIL — ${name}: ${err?.message || err}`);
  }
}

async function main() {
  console.log('\n======================================================================');
  console.log('  NOVA LEAD NEXA — AUDIT 4-FIX HARDENING, ISOLATION & CACHE TEST SUITE');
  console.log('======================================================================');
  console.log(`  Isolated PGlite dir: ${tempDbDir}\n`);

  await connectPostgres();
  server = app.listen(0);
  const addr = server.address() as any;
  port = addr.port;

  // Seed realistic multi-branch organization: Main Branch (novaleadnexa.in) + Bellary (bellary.novaleadnexa.in) + Bangalore (bangalore.novaleadnexa.in)
  const org = await Organization.create({
    name: 'Nova Lead Nexa',
    subdomain: 'novaleadnexa',
    maxBranches: 10
  });
  const orgId = String(org._id || org.id);

  const superAdminRole = await Role.create({
    organizationId: orgId,
    name: 'Super Admin',
    permissions: {
      modules: [
        { moduleName: 'Leads', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'Campaigns', create: true, read: 'all', update: 'all', delete: 'all' }
      ],
      menus: ['dashboard', 'leads', 'campaigns', 'my_campaign', 'reports', 'users', 'branches', 'lead_transfer', 'settings']
    }
  });
  const branchAdminRole = await Role.create({
    organizationId: orgId,
    name: 'Branch Manager',
    permissions: {
      modules: [
        { moduleName: 'Leads', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'Campaigns', create: true, read: 'all', update: 'all', delete: 'all' }
      ],
      menus: ['dashboard', 'leads', 'campaigns', 'my_campaign', 'reports', 'users', 'branches']
    }
  });
  const telecallerRole = await Role.create({
    organizationId: orgId,
    name: 'Telecaller',
    permissions: {
      modules: [
        { moduleName: 'Leads', create: true, read: 'all', update: 'all', delete: 'none' },
        { moduleName: 'Campaigns', create: false, read: 'all', update: 'none', delete: 'none' }
      ],
      menus: ['dashboard', 'leads', 'my_campaign', 'reports']
    }
  });

  const leadMod = await ModuleDefinition.create({
    organizationId: orgId,
    name: 'Leads',
    apiPath: 'leads',
    singularLabel: 'Lead',
    pluralLabel: 'Leads',
    fields: []
  });
  const campMod = await ModuleDefinition.create({
    organizationId: orgId,
    name: 'Campaigns',
    apiPath: 'campaigns',
    singularLabel: 'Campaign',
    pluralLabel: 'Campaigns',
    fields: []
  });

  await Status.create({ organizationId: orgId, name: 'HOT LEADS', isActive: true });
  await Status.create({ organizationId: orgId, name: 'WARM LEADS', isActive: true });
  await Status.create({ organizationId: orgId, name: 'FOLLOWUP', isActive: true });

  const mainBranch = await Branch.create({
    organizationId: orgId,
    name: 'Main Branch',
    code: 'MAIN',
    subdomain: null,
    isMainBranch: true,
    isActive: true
  });
  const mainBranchId = String(mainBranch._id || mainBranch.id);

  const bellaryBranch = await Branch.create({
    organizationId: orgId,
    name: 'Bellary Branch',
    code: 'BLY',
    subdomain: 'bellary',
    isMainBranch: false,
    isActive: true
  });
  const bellaryBranchId = String(bellaryBranch._id || bellaryBranch.id);

  const bangaloreBranch = await Branch.create({
    organizationId: orgId,
    name: 'Bangalore Branch',
    code: 'BLR',
    subdomain: 'bangalore',
    isMainBranch: false,
    isActive: true
  });
  const bangaloreBranchId = String(bangaloreBranch._id || bangaloreBranch.id);

  const pwdHash = await bcrypt.hash('Pass@1234', 10);

  const mainAdmin = await User.create({
    organizationId: orgId,
    firstName: 'Super',
    lastName: 'Admin',
    email: 'super@novaleadnexa.in',
    passwordHash: pwdHash,
    roleId: superAdminRole._id,
    branchId: null,
    branchRole: 'MAIN_ADMIN',
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });
  await Organization.findByIdAndUpdate(orgId, { mainAdminUserId: String(mainAdmin._id || mainAdmin.id) });

  const mainEmp = await User.create({
    organizationId: orgId,
    firstName: 'Sangeeta',
    lastName: 'Main',
    email: 'sangeeta@novaleadnexa.in',
    passwordHash: pwdHash,
    roleId: telecallerRole._id,
    branchId: mainBranchId,
    branchRole: 'EMPLOYEE',
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });

  const bellaryAdmin = await User.create({
    organizationId: orgId,
    firstName: 'Bellary',
    lastName: 'Admin',
    email: 'badmin@bellary.novaleadnexa.in',
    passwordHash: pwdHash,
    roleId: branchAdminRole._id,
    branchId: bellaryBranchId,
    branchRole: 'BRANCH_ADMIN',
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });
  await Branch.findByIdAndUpdate(bellaryBranchId, { branchAdminId: String(bellaryAdmin._id || bellaryAdmin.id) });

  const bellaryEmp = await User.create({
    organizationId: orgId,
    firstName: 'Ravi',
    lastName: 'Bellary',
    email: 'ravi@bellary.novaleadnexa.in',
    passwordHash: pwdHash,
    roleId: telecallerRole._id,
    branchId: bellaryBranchId,
    branchRole: 'EMPLOYEE',
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });

  const mainAdminTok = signToken(mainAdmin);
  const mainEmpTok = signToken(mainEmp);
  const bellaryAdminTok = signToken(bellaryAdmin);
  const bellaryEmpTok = signToken(bellaryEmp);

  const customReport = await ReportDefinition.create({
    organizationId: orgId,
    moduleId: String(leadMod._id || leadMod.id),
    name: 'Leads By Status Report',
    chartType: 'bar',
    groupByField: 'status',
    aggregation: 'count',
    createdBy: String(mainAdmin._id || mainAdmin.id)
  });

  let createdMainLeadId = '';
  let createdBellaryLeadId = '';
  let createdMainUserEmail = 'newmainemp@novaleadnexa.in';

  // =========================================================================
  // FIX 1 TESTS: MAIN ADMIN NULL BRANCH_ID & CAMPAIGN ISOLATION
  // =========================================================================
  await runCase(1, 'Main Admin lead creation without branchId defaults to Main Branch (never NULL)', async () => {
    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const res = await hostReq('POST', '/api/v1/records/leads', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: {
        firstName: 'AlphaMainLead',
        phone: '9800000001',
        status: 'HOT LEADS',
        assignedTo: 'Sangeeta Main',
        campaignName: 'MainCampQ1',
        followUpDate: todayStr
      }
    });
    assert(res.status === 201, `Expected 201, got ${res.status}: ${res.raw}`);
    createdMainLeadId = String(res.data._id || res.data.id);
    assert(String(res.data.branchId) === mainBranchId, `Expected Main Branch ${mainBranchId}, got ${res.data.branchId}`);

    // Main Branch telecaller MUST see it; Bellary Admin MUST NOT see it
    const mainList = await hostReq('GET', '/api/v1/records/leads?limit=50', {
      host: 'novaleadnexa.in',
      token: mainEmpTok,
      tenantId: orgId
    });
    assert(mainList.status === 200, `Main emp leads status ${mainList.status}`);
    assert(
      (mainList.data.records || []).some((r: any) => String(r._id || r.id) === createdMainLeadId),
      'Main Branch telecaller should see lead created by Main Admin on novaleadnexa.in'
    );

    const blyList = await hostReq('GET', '/api/v1/records/leads?limit=50', {
      host: 'bellary.novaleadnexa.in',
      token: bellaryAdminTok,
      tenantId: orgId
    });
    assert(blyList.status === 200, `Bellary admin leads status ${blyList.status}`);
    assert(
      !(blyList.data.records || []).some((r: any) => String(r._id || r.id) === createdMainLeadId),
      'Bellary Admin MUST NOT see Main Branch lead'
    );
    return `branchId=${res.data.branchId}, visible to Main emp, hidden from Bellary`;
  });

  await runCase(2, 'Main Admin lead creation with explicit sub-branch preserves Bellary; Branch Admin cannot override', async () => {
    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const res = await hostReq('POST', '/api/v1/records/leads', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: {
        branchId: bellaryBranchId,
        firstName: 'BetaBellaryLead',
        phone: '9800000002',
        status: 'HOT LEADS',
        assignedTo: 'Ravi Bellary',
        campaignName: 'BellaryCampQ1',
        followUpDate: todayStr
      }
    });
    assert(res.status === 201, `Expected 201, got ${res.status}: ${res.raw}`);
    createdBellaryLeadId = String(res.data._id || res.data.id);
    assert(String(res.data.branchId) === bellaryBranchId, `Expected Bellary ${bellaryBranchId}, got ${res.data.branchId}`);

    // Bellary Admin trying to override branchId to Main Branch -> MUST be 403
    const forged = await hostReq('POST', '/api/v1/records/leads', {
      host: 'bellary.novaleadnexa.in',
      token: bellaryAdminTok,
      tenantId: orgId,
      body: {
        branchId: mainBranchId,
        firstName: 'ForgedCrossBranch',
        phone: '9800000099',
        status: 'HOT LEADS'
      }
    });
    assert(forged.status === 403, `Expected 403 for forged Branch Admin create, got ${forged.status}`);
    return `explicit Bellary branchId preserved; Branch Admin override blocked (403)`;
  });

  await runCase(3, 'Main Admin bulk-import without branchId defaults to Main Branch; explicit sub-branch preserved', async () => {
    const impMain = await hostReq('POST', '/api/v1/records/leads/bulk-import', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: {
        campaignName: 'MainCampQ1',
        assignedTo: ['Sangeeta Main'],
        leads: [{ firstName: 'BulkMain1', phone: '9811111111', status: 'Yet To Call' }]
      }
    });
    assert(impMain.status === 201 && impMain.data.count === 1, `Main bulk import failed: ${impMain.status} ${impMain.raw}`);

    const impBly = await hostReq('POST', '/api/v1/records/leads/bulk-import', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: {
        branchId: bellaryBranchId,
        campaignName: 'BellaryCampQ1',
        assignedTo: ['Ravi Bellary'],
        leads: [{ firstName: 'BulkBellary1', phone: '9822222222', status: 'Yet To Call' }]
      }
    });
    assert(impBly.status === 201 && impBly.data.count === 1, `Bellary bulk import failed: ${impBly.status} ${impBly.raw}`);

    const mainRec = await CustomRecord.findOne({ organizationId: orgId, 'data.phone': '9811111111' }).lean();
    const blyRec = await CustomRecord.findOne({ organizationId: orgId, 'data.phone': '9822222222' }).lean();
    assert(String(mainRec?.branchId) === mainBranchId, `Expected Main Branch for BulkMain1, got ${mainRec?.branchId}`);
    assert(String(blyRec?.branchId) === bellaryBranchId, `Expected Bellary for BulkBellary1, got ${blyRec?.branchId}`);

    // Invalid branchId rejected cleanly
    const badImp = await hostReq('POST', '/api/v1/records/leads/bulk-import', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { branchId: 'nonexistent-branch-id', campaignName: 'Bad', leads: [{ firstName: 'X', phone: '9800000100' }] }
    });
    assert(badImp.status === 400, `Expected 400 for invalid branchId bulk import, got ${badImp.status}`);
    return `default Main Branch + explicit Bellary + invalid branch rejected (400)`;
  });

  await runCase(4, 'Campaign creation defaults to Main Branch & campaign dropdowns strictly isolate branches', async () => {
    const cMain = await hostReq('POST', '/api/v1/records/campaigns', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { campaignName: 'MainCampQ1', name: 'MainCampQ1' }
    });
    assert(cMain.status === 201 && String(cMain.data.branchId) === mainBranchId, `Main campaign branchId mismatch: ${cMain.raw}`);

    const cBly = await hostReq('POST', '/api/v1/records/campaigns', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { branchId: bellaryBranchId, campaignName: 'BellaryCampQ1', name: 'BellaryCampQ1' }
    });
    assert(cBly.status === 201 && String(cBly.data.branchId) === bellaryBranchId, `Bellary campaign branchId mismatch: ${cBly.raw}`);

    // Also insert an artificial legacy branchId=null campaign to prove strict branch_id = $3 never leaks NULL campaigns to Bellary!
    await CustomRecord.create({
      organizationId: orgId,
      moduleId: campMod._id,
      branchId: null,
      data: { campaignName: 'LegacyNullCamp', name: 'LegacyNullCamp' },
      createdBy: String(mainAdmin._id)
    });

    // Bellary Admin checks campaign-matrix, funnel-analytics, telecaller-performance, lead-reports, my-campaigns
    const [matBly, funBly, telBly, lrepBly, myCampBly, matSuper] = await Promise.all([
      hostReq('GET', '/api/v1/reports/campaign-matrix?period=daily', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId }),
      hostReq('GET', '/api/v1/reports/funnel-analytics?period=daily', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId }),
      hostReq('GET', '/api/v1/reports/telecaller-performance?period=daily', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId }),
      hostReq('GET', '/api/v1/reports/lead-reports?period=daily', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId }),
      hostReq('GET', '/api/v1/records/campaigns/my-campaigns', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId }),
      hostReq('GET', '/api/v1/reports/campaign-matrix?period=daily', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId })
    ]);

    const checkNoMainOrNull = (list: any[], label: string) => {
      const names = (list || []).map((x: any) => String(typeof x === 'string' ? x : (x?.campaignName || x?.name || '')).toLowerCase());
      assert(!names.includes('maincampq1'), `${label} leaked MainCampQ1 into Bellary: ${JSON.stringify(names)}`);
      assert(!names.includes('legacynullcamp'), `${label} leaked LegacyNullCamp into Bellary: ${JSON.stringify(names)}`);
    };

    assert(matBly.status === 200, `matBly ${matBly.status}`);
    checkNoMainOrNull(matBly.data.campaignsList || matBly.data.campaigns || [], 'campaign-matrix');
    assert(funBly.status === 200, `funBly ${funBly.status}`);
    checkNoMainOrNull(funBly.data.campaignsList || funBly.data.registeredCampaigns || [], 'funnel-analytics');
    assert(telBly.status === 200, `telBly ${telBly.status}`);
    checkNoMainOrNull(telBly.data.campaignsList || [], 'telecaller-performance');
    assert(lrepBly.status === 200, `lrepBly ${lrepBly.status}`);
    checkNoMainOrNull(lrepBly.data.campaigns || lrepBly.data.campaignsList || [], 'lead-reports');
    assert(myCampBly.status === 200, `myCampBly ${myCampBly.status}`);
    checkNoMainOrNull(Array.isArray(myCampBly.data) ? myCampBly.data : (myCampBly.data.campaigns || []), 'my-campaigns');

    // Super Admin all-branch reporting MUST still see both MainCampQ1 and BellaryCampQ1
    assert(matSuper.status === 200, `matSuper ${matSuper.status}`);
    const superCamps = (matSuper.data.campaignsList || matSuper.data.campaigns || []).map((x: any) => String(typeof x === 'string' ? x : (x?.campaignName || x?.name || '')).toLowerCase());
    assert(superCamps.includes('maincampq1') && superCamps.includes('bellarycampq1'), `Super Admin should see both branches: ${JSON.stringify(superCamps)}`);
    return `Bellary isolated from Main/NULL across all 5 campaign surfaces; Super Admin sees all`;
  });

  await runCase(5, 'Main Admin user creation without branchId defaults to Main Branch & user can log in immediately', async () => {
    const createRes = await hostReq('POST', '/api/v1/auth/users', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: {
        firstName: 'Fresh',
        lastName: 'Telecaller',
        email: createdMainUserEmail,
        password: 'User@1234',
        roleId: String(telecallerRole._id || telecallerRole.id)
      }
    });
    assert(createRes.status === 201, `User create failed: ${createRes.status} ${createRes.raw}`);
    const createdUser = await User.findOne({ email: createdMainUserEmail }).lean();
    assert(String(createdUser?.branchId) === mainBranchId, `Expected Main Branch ${mainBranchId}, got ${createdUser?.branchId}`);
    await User.findByIdAndUpdate(createdUser._id, { skipFace: true, skipLocation: true, isApproved: true, approvalStatus: 'approved' });

    const loginRes = await hostReq('POST', '/api/v1/auth/login', {
      host: 'novaleadnexa.in',
      body: { email: createdMainUserEmail, password: 'User@1234' }
    });
    assert(loginRes.status === 200 && loginRes.data.token, `New user login failed: ${loginRes.status} ${loginRes.raw}`);

    const dashRes = await hostReq('GET', '/api/v1/dashboard/metrics', {
      host: 'novaleadnexa.in',
      token: loginRes.data.token,
      tenantId: orgId
    });
    assert(dashRes.status === 200, `New user dashboard should be 200 (zero 403!), got ${dashRes.status}: ${dashRes.raw}`);
    return `branchId=${createdUser?.branchId}, login=200, dashboard=200`;
  });

  // =========================================================================
  // COMPREHENSIVE BRANCH ISOLATION MATRIX (MAIN BRANCH vs BELLARY)
  // =========================================================================
  const mainDocFile = `main_kyc_${Date.now()}.txt`;
  const blyDocFile = `bellary_kyc_${Date.now()}.txt`;
  fs.writeFileSync(path.join(tempUploadDir, mainDocFile), 'CONFIDENTIAL_MAIN_KYC');
  fs.writeFileSync(path.join(tempUploadDir, blyDocFile), 'CONFIDENTIAL_BELLARY_KYC');

  const mainDoc = await Document.create({
    organizationId: orgId,
    branchId: mainBranchId,
    name: mainDocFile,
    filePath: `/uploads/${mainDocFile}`,
    mimeType: 'text/plain',
    size: 21,
    uploadedBy: String(mainEmp._id || mainEmp.id),
    recordId: createdMainLeadId
  });
  const blyDoc = await Document.create({
    organizationId: orgId,
    branchId: bellaryBranchId,
    name: blyDocFile,
    filePath: `/uploads/${blyDocFile}`,
    mimeType: 'text/plain',
    size: 24,
    uploadedBy: String(bellaryEmp._id || bellaryEmp.id),
    recordId: createdBellaryLeadId
  });
  await Notification.create({
    organizationId: orgId,
    branchId: mainBranchId,
    userId: String(mainEmp._id || mainEmp.id),
    title: 'MainNotifOnly',
    message: 'Main secret',
    type: 'info',
    isRead: false
  });
  await Notification.create({
    organizationId: orgId,
    branchId: bellaryBranchId,
    userId: String(bellaryAdmin._id || bellaryAdmin.id),
    title: 'BellaryNotifOnly',
    message: 'Bellary secret',
    type: 'info',
    isRead: false
  });
  await AuditLog.create({
    organizationId: orgId,
    branchId: mainBranchId,
    userId: String(mainEmp._id || mainEmp.id),
    action: 'main.secret.action',
    resource: 'Leads',
    resourceId: createdMainLeadId
  });
  await AuditLog.create({
    organizationId: orgId,
    branchId: bellaryBranchId,
    userId: String(bellaryAdmin._id || bellaryAdmin.id),
    action: 'bellary.secret.action',
    resource: 'Leads',
    resourceId: createdBellaryLeadId
  });

  await runCase(6, 'Complete branch isolation across details, edit/delete, search, exports, docs, notifications, audit & custom reports', async () => {
    // 1. Cross-branch single lead detail / edit / delete blocked
    const blyGetMain = await hostReq('GET', `/api/v1/records/leads/${createdMainLeadId}`, { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blyGetMain.status === 404 || blyGetMain.status === 403, `Bellary read Main lead should fail, got ${blyGetMain.status}`);

    const blyEditMain = await hostReq('PUT', `/api/v1/records/leads/${createdMainLeadId}`, {
      host: 'bellary.novaleadnexa.in',
      token: bellaryAdminTok,
      tenantId: orgId,
      body: { firstName: 'HackedMain' }
    });
    assert(blyEditMain.status === 404 || blyEditMain.status === 403, `Bellary edit Main lead should fail, got ${blyEditMain.status}`);

    const blyDelMain = await hostReq('DELETE', `/api/v1/records/leads/${createdMainLeadId}`, { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blyDelMain.status === 404 || blyDelMain.status === 403, `Bellary delete Main lead should fail, got ${blyDelMain.status}`);

    // 2. Global search (Cmd+K) isolated
    const blySearchMain = await hostReq('GET', '/api/v1/search?q=AlphaMainLead', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blySearchMain.status === 200 && JSON.stringify(blySearchMain.data).indexOf('AlphaMainLead') === -1, `Search leaked AlphaMainLead to Bellary`);
    const blySearchOwn = await hostReq('GET', '/api/v1/search?q=BetaBellaryLead', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blySearchOwn.status === 200 && JSON.stringify(blySearchOwn.data).includes('BetaBellaryLead'), `Search missed own Bellary lead`);

    // 3. Today's Followups Export isolated
    const blyExp = await hostReq('GET', '/api/v1/dashboard/today-followups/export', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blyExp.status === 200 && !JSON.stringify(blyExp.data).includes('Sangeeta Main'), `Export leaked Main user to Bellary: ${blyExp.raw}`);

    // 4. Documents list & download isolated
    const blyDocs = await hostReq('GET', '/api/v1/documents', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blyDocs.status === 200 && !JSON.stringify(blyDocs.data).includes(mainDocFile), `Documents list leaked Main doc to Bellary`);
    const blyDlMain = await hostReq('GET', `/api/v1/documents/${mainDoc._id}/download`, { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blyDlMain.status === 403, `Bellary download Main doc expected 403, got ${blyDlMain.status}`);

    // 5. Notifications isolated
    const blyNotifs = await hostReq('GET', '/api/v1/notifications', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blyNotifs.status === 200 && !JSON.stringify(blyNotifs.data).includes('MainNotifOnly'), `Notifications leaked Main notif`);

    // 6. Audit logs isolated
    const blyAudit = await hostReq('GET', '/api/v1/audit', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blyAudit.status === 200 && !JSON.stringify(blyAudit.data).includes('main.secret.action'), `Audit logs leaked Main audit to Bellary`);

    // 7. Custom report execution isolated
    const blyCustRep = await hostReq('GET', `/api/v1/reports/${customReport._id}/run`, { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blyCustRep.status === 200 && !JSON.stringify(blyCustRep.data).includes('AlphaMainLead'), `Custom report leaked Main lead to Bellary`);

    // 8. Forged ?branchId= parameter rejected with 403
    const blyForgedParam = await hostReq('GET', `/api/v1/dashboard/metrics?branchId=${mainBranchId}`, { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(blyForgedParam.status === 403, `Forged branchId param expected 403, got ${blyForgedParam.status}`);
    return 'all 8 branch isolation surfaces verified with 0 leaks';
  });

  // =========================================================================
  // FIX 2 TESTS: REFRESH TOKEN & DIRECT UPLOAD SECURITY
  // =========================================================================
  await runCase(7, 'Refresh token enforces subdomain lock, rotation, revocation, expiry & rejects deactivated users', async () => {
    // Login Bellary user on bellary.novaleadnexa.in to get real refresh token
    const blyLogin = await hostReq('POST', '/api/v1/auth/login', {
      host: 'bellary.novaleadnexa.in',
      body: { email: 'ravi@bellary.novaleadnexa.in', password: 'Pass@1234' }
    });
    assert(blyLogin.status === 200 && blyLogin.data.refreshToken, `Bellary login failed: ${blyLogin.status} ${blyLogin.raw}`);
    const rt1 = blyLogin.data.refreshToken;

    // Wrong subdomain (bangalore.novaleadnexa.in) -> 403
    const wrongSub = await hostReq('POST', '/api/v1/auth/refresh', {
      host: 'bangalore.novaleadnexa.in',
      body: { refreshToken: rt1 }
    });
    assert(wrongSub.status === 403, `Wrong subdomain refresh expected 403, got ${wrongSub.status}`);

    // Wrong main domain (novaleadnexa.in for dedicated-subdomain Bellary user) -> 403
    const wrongMain = await hostReq('POST', '/api/v1/auth/refresh', {
      host: 'novaleadnexa.in',
      body: { refreshToken: rt1 }
    });
    assert(wrongMain.status === 403, `Main domain refresh for Bellary user expected 403, got ${wrongMain.status}`);

    // Correct subdomain (bellary.novaleadnexa.in) -> 200 + rotated refreshToken
    const okRef = await hostReq('POST', '/api/v1/auth/refresh', {
      host: 'bellary.novaleadnexa.in',
      body: { refreshToken: rt1 }
    });
    assert(okRef.status === 200 && okRef.data.token && okRef.data.refreshToken && okRef.data.refreshToken !== rt1, `Expected rotated refresh token, got ${okRef.status}: ${okRef.raw}`);
    const rt2 = okRef.data.refreshToken;

    // Replay of consumed old refresh token rt1 -> 401
    const replayOld = await hostReq('POST', '/api/v1/auth/refresh', {
      host: 'bellary.novaleadnexa.in',
      body: { refreshToken: rt1 }
    });
    assert(replayOld.status === 401, `Replayed old refresh token expected 401, got ${replayOld.status}`);

    // Expired refresh token -> 401
    const expiredRt = jwt.sign({ id: String(bellaryEmp._id), email: bellaryEmp.email }, process.env.JWT_REFRESH_SECRET!, { expiresIn: -10 });
    const expRes = await hostReq('POST', '/api/v1/auth/refresh', {
      host: 'bellary.novaleadnexa.in',
      body: { refreshToken: expiredRt }
    });
    assert(expRes.status === 401, `Expired refresh token expected 401, got ${expRes.status}`);

    // Deactivate Bellary employee -> refresh with live rt2 MUST return 401!
    const deactRes = await hostReq('PUT', `/api/v1/auth/users/${bellaryEmp._id}`, {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { isActive: false }
    });
    assert(deactRes.status === 200, `Deactivate failed: ${deactRes.status}`);

    const deactRef = await hostReq('POST', '/api/v1/auth/refresh', {
      host: 'bellary.novaleadnexa.in',
      body: { refreshToken: rt2 }
    });
    assert(deactRef.status === 401, `Deactivated user refresh expected 401, got ${deactRef.status}`);

    // Re-activate Bellary employee for subsequent tests
    await hostReq('PUT', `/api/v1/auth/users/${bellaryEmp._id}`, {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { isActive: true }
    });
    return 'correct subdomain rotated (200), wrong subdomain blocked (403), replay/expired/deactivated blocked (401)';
  });

  await runCase(8, 'Direct /uploads/* enforces active-user, host-lock, cross-branch & path-traversal security', async () => {
    // 1. Legitimate Main Branch employee reads own Main document on novaleadnexa.in -> 200
    const legitMain = await hostReq('GET', `/uploads/${mainDocFile}`, {
      host: 'novaleadnexa.in',
      token: mainEmpTok
    });
    assert(legitMain.status === 200 && legitMain.raw.includes('CONFIDENTIAL_MAIN_KYC'), `Legitimate /uploads access expected 200, got ${legitMain.status}`);

    // 2. Legitimate Bellary employee reads own Bellary document on bellary.novaleadnexa.in -> 200
    const legitBly = await hostReq('GET', `/uploads/${blyDocFile}`, {
      host: 'bellary.novaleadnexa.in',
      token: bellaryEmpTok
    });
    assert(legitBly.status === 200 && legitBly.raw.includes('CONFIDENTIAL_BELLARY_KYC'), `Legitimate Bellary /uploads expected 200, got ${legitBly.status}`);

    // 3. Cross-branch: Bellary Admin trying Main Branch document via /uploads -> 403
    const crossDoc = await hostReq('GET', `/uploads/${mainDocFile}`, {
      host: 'bellary.novaleadnexa.in',
      token: bellaryAdminTok
    });
    assert(crossDoc.status === 403, `Cross-branch /uploads expected 403, got ${crossDoc.status}`);

    // 4. Host mismatch: Bellary employee trying Bellary doc via novaleadnexa.in -> 403
    const wrongHostDoc = await hostReq('GET', `/uploads/${blyDocFile}`, {
      host: 'novaleadnexa.in',
      token: bellaryEmpTok
    });
    assert(wrongHostDoc.status === 403, `Wrong-host /uploads expected 403, got ${wrongHostDoc.status}`);

    // 5. Forged X-Forwarded-Host header ignored (Host remains authoritative)
    const forgedXfh = await hostReq('GET', `/uploads/${blyDocFile}`, {
      host: 'novaleadnexa.in',
      xForwardedHost: 'bellary.novaleadnexa.in',
      token: bellaryEmpTok
    });
    assert(forgedXfh.status === 403, `Forged X-Forwarded-Host on /uploads expected 403, got ${forgedXfh.status}`);

    // 6. Path traversal blocked -> 400
    const trav = await hostReq('GET', '/uploads/..%2Fpackage.json', {
      host: 'novaleadnexa.in',
      token: mainAdminTok
    });
    assert(trav.status === 400, `Path traversal expected 400, got ${trav.status}`);

    // 7. Deactivated user with still-unexpired JWT attempting direct /uploads/* -> 401
    await hostReq('PUT', `/api/v1/auth/users/${bellaryEmp._id}`, {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { isActive: false }
    });
    const deactUpload = await hostReq('GET', `/uploads/${blyDocFile}`, {
      host: 'bellary.novaleadnexa.in',
      token: bellaryEmpTok
    });
    assert(deactUpload.status === 401, `Deactivated user /uploads expected 401, got ${deactUpload.status}`);

    // Re-activate
    await hostReq('PUT', `/api/v1/auth/users/${bellaryEmp._id}`, {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { isActive: true }
    });
    return 'legit=200, cross-branch=403, wrong-host=403, forged-XFH=403, traversal=400, deactivated=401';
  });

  // =========================================================================
  // FIX 3 TEST: SEQUENTIAL TRANSACTION QUERIES (ZERO pg@9 DEPRECATION WARNING)
  // =========================================================================
  let tempBranchId = '';
  await runCase(9, 'Branch deactivation transaction runs sequentially with ZERO pg@9 deprecation warnings', async () => {
    const cr = await hostReq('POST', '/api/v1/branches', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { name: 'Mysore Temp', code: 'MYS', subdomain: 'mysore' }
    });
    assert(cr.status === 201, `Create temp branch failed: ${cr.status} ${cr.raw}`);
    tempBranchId = String(cr.data._id || cr.data.id || cr.data.branch?._id || '');
    assert(Boolean(tempBranchId), `Expected created branch id: ${cr.raw}`);

    const beforeWarnCount = capturedWarnings.length;
    const deact = await hostReq('PUT', `/api/v1/branches/${tempBranchId}`, {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { isActive: false }
    });
    const deactBranch = deact.data.branch || deact.data;
    assert(deact.status === 200 && deactBranch.isActive === false, `Deactivate failed: ${deact.status} ${deact.raw}`);

    const react = await hostReq('PUT', `/api/v1/branches/${tempBranchId}`, {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { isActive: true }
    });
    const reactBranch = react.data.branch || react.data;
    assert(react.status === 200 && reactBranch.isActive === true, `Reactivate failed: ${react.status} ${react.raw}`);

    const pgDepWarns = capturedWarnings.slice(beforeWarnCount).filter((w) => /client\.query|DeprecationWarning/i.test(w));
    assert(pgDepWarns.length === 0, `Unexpected pg deprecation warning: ${pgDepWarns.join('; ')}`);
    return `deactivated & reactivated cleanly, pg deprecation warnings=0`;
  });

  // =========================================================================
  // FIX 4 TESTS: BRANCH MANAGEMENT & COMPARISON CACHING, SINGLE-FLIGHT & INVALIDATION
  // =========================================================================
  let branchesColdMs = 0;
  let branchesWarmMs = 0;
  let compColdMs = 0;
  let compWarmMs = 0;

  await runCase(10, 'Branch Management & Branch Comparison caching (cold MISS -> warm HIT, single-flight & permission separation)', async () => {
    serverCache.clear();

    // Cold GET /api/v1/branches (Main Admin)
    const bCold = await hostReq('GET', '/api/v1/branches', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(bCold.status === 200 && bCold.headers['x-cache'] === 'MISS', `Expected cold MISS, got ${bCold.status} x-cache=${bCold.headers['x-cache']}`);
    branchesColdMs = bCold.elapsedMs;

    // Warm GET /api/v1/branches (Main Admin)
    const bWarm = await hostReq('GET', '/api/v1/branches', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(bWarm.status === 200 && bWarm.headers['x-cache'] === 'HIT', `Expected warm HIT, got ${bWarm.status} x-cache=${bWarm.headers['x-cache']}`);
    branchesWarmMs = bWarm.elapsedMs;

    // Permission-sensitive cache separation: Bellary Branch Admin MUST NOT get Super Admin's cached list
    const bBly = await hostReq('GET', '/api/v1/branches', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(bBly.status === 200 && bBly.headers['x-cache'] === 'MISS', `Bellary admin should have separate cache bucket, got ${bBly.headers['x-cache']}`);
    assert(bBly.data.branches.length === 1 && String(bBly.data.branches[0]._id) === bellaryBranchId, `Bellary admin should see ONLY Bellary branch`);
    assert(bBly.data.canManageBranches === false, `Bellary admin must have canManageBranches=false`);

    // Cold + Warm GET /api/v1/reports/branch-comparison
    const cCold = await hostReq('GET', '/api/v1/reports/branch-comparison', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(cCold.status === 200 && cCold.headers['x-cache'] === 'MISS', `Expected comp cold MISS, got ${cCold.status} x-cache=${cCold.headers['x-cache']}`);
    compColdMs = cCold.elapsedMs;

    const cWarm = await hostReq('GET', '/api/v1/reports/branch-comparison', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(cWarm.status === 200 && cWarm.headers['x-cache'] === 'HIT', `Expected comp warm HIT, got ${cWarm.status} x-cache=${cWarm.headers['x-cache']}`);
    compWarmMs = cWarm.elapsedMs;

    // Bellary Admin MUST be rejected 403 on branch-comparison
    const cBly = await hostReq('GET', '/api/v1/reports/branch-comparison', { host: 'bellary.novaleadnexa.in', token: bellaryAdminTok, tenantId: orgId });
    assert(cBly.status === 403, `Bellary admin on branch-comparison expected 403, got ${cBly.status}`);

    // Single-flight deduplication: 8 concurrent requests on fresh cache -> exactly 1 MISS + 7 coalesced HITs
    serverCache.clear();
    const burst = await Promise.all(
      Array.from({ length: 8 }, () =>
        hostReq('GET', '/api/v1/branches', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId })
      )
    );
    assert(burst.every((r) => r.status === 200), 'All concurrent requests must succeed');
    const missCount = burst.filter((r) => r.headers['x-cache'] === 'MISS').length;
    assert(missCount === 1, `Single-flight expected exactly 1 MISS across 8 concurrent calls, got ${missCount}`);

    // TTL expiration verification
    serverCache.set(`ttl:test:${orgId}`, { ok: true }, 0.05);
    assert(serverCache.get(`ttl:test:${orgId}`) !== null, 'Entry should exist before TTL');
    await new Promise((r) => setTimeout(r, 80));
    assert(serverCache.get(`ttl:test:${orgId}`) === null, 'Entry should expire after TTL');

    return `/branches cold=${branchesColdMs.toFixed(2)}ms warm=${branchesWarmMs.toFixed(2)}ms | /branch-comparison cold=${compColdMs.toFixed(2)}ms warm=${compWarmMs.toFixed(2)}ms | 8-way single-flight MISS=1`;
  });

  await runCase(11, 'Immediate cache invalidation on lead creation, lead reassignment, branch update & deactivation', async () => {
    // Prime both caches
    const b1 = await hostReq('GET', '/api/v1/branches', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    const c1 = await hostReq('GET', '/api/v1/reports/branch-comparison', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    const mainBeforeRecs = (b1.data.branches.find((b: any) => String(b._id) === mainBranchId) || {}).recordCount;
    const compBeforeTotal = c1.data.organizationTotals.totalRecords;

    // 1. Lead creation -> MUST immediately invalidate BOTH caches (even within <1s!)
    const lc = await hostReq('POST', '/api/v1/records/leads', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { firstName: 'CacheInvLead', phone: '9899999901', status: 'HOT LEADS', assignedTo: 'Sangeeta Main' }
    });
    assert(lc.status === 201, `Lead create failed: ${lc.status}`);

    const b2 = await hostReq('GET', '/api/v1/branches', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    const c2 = await hostReq('GET', '/api/v1/reports/branch-comparison', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(b2.headers['x-cache'] === 'MISS', `Expected /branches MISS after lead create, got ${b2.headers['x-cache']}`);
    assert(c2.headers['x-cache'] === 'MISS', `Expected /branch-comparison MISS after lead create, got ${c2.headers['x-cache']}`);
    const mainAfterRecs = (b2.data.branches.find((b: any) => String(b._id) === mainBranchId) || {}).recordCount;
    assert(mainAfterRecs === mainBeforeRecs + 1, `Expected recordCount ${mainBeforeRecs + 1}, got ${mainAfterRecs}`);
    assert(c2.data.organizationTotals.totalRecords === compBeforeTotal + 1, `Expected comp total ${compBeforeTotal + 1}, got ${c2.data.organizationTotals.totalRecords}`);

    // 2. Cross-branch lead transfer/reassignment -> MUST immediately invalidate BOTH caches
    const tr = await hostReq('POST', '/api/v1/records/transfer/leads', {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: {
        fromAgentId: String(mainEmp._id || mainEmp.id),
        fromAgentName: 'Sangeeta Main',
        toAgentId: String(bellaryEmp._id || bellaryEmp.id),
        toAgentName: 'Ravi Bellary',
        count: 1,
        allowCrossBranchTransfer: true
      }
    });
    assert(tr.status === 200, `Transfer failed: ${tr.status} ${tr.raw}`);
    const b3 = await hostReq('GET', '/api/v1/branches', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    const c3 = await hostReq('GET', '/api/v1/reports/branch-comparison', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(b3.headers['x-cache'] === 'MISS' && c3.headers['x-cache'] === 'MISS', 'Transfer must invalidate both branch caches');

    // 3. Branch update -> MUST immediately invalidate BOTH caches
    const bu = await hostReq('PUT', `/api/v1/branches/${tempBranchId}`, {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { name: 'Mysore Updated' }
    });
    assert(bu.status === 200, `Branch update failed: ${bu.status}`);
    const b4 = await hostReq('GET', '/api/v1/branches', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(b4.headers['x-cache'] === 'MISS', 'Branch update must invalidate /branches');
    assert(b4.data.branches.some((b: any) => b.name === 'Mysore Updated'), 'Updated branch name must appear immediately');

    // 4. Branch deactivation -> MUST immediately invalidate BOTH caches
    const bd = await hostReq('PUT', `/api/v1/branches/${tempBranchId}`, {
      host: 'novaleadnexa.in',
      token: mainAdminTok,
      tenantId: orgId,
      body: { isActive: false }
    });
    assert(bd.status === 200, `Branch deactivate failed: ${bd.status}`);
    const b5 = await hostReq('GET', '/api/v1/branches', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    const c5 = await hostReq('GET', '/api/v1/reports/branch-comparison', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(b5.headers['x-cache'] === 'MISS' && c5.headers['x-cache'] === 'MISS', 'Deactivation must invalidate both caches');
    const tempRow = b5.data.branches.find((b: any) => String(b._id) === tempBranchId);
    assert(tempRow && tempRow.isActive === false, 'Deactivated branch status must reflect immediately');

    return 'lead create + transfer + branch update + deactivation all invalidated immediately';
  });

  // Synthetic 2,000-lead multi-branch scale benchmark (local PGlite — measures real cold vs warm speedup)
  let scaleBranchesColdMs = 0;
  let scaleBranchesWarmMs = 0;
  let scaleCompColdMs = 0;
  let scaleCompWarmMs = 0;

  await runCase(12, '2,000-lead synthetic scale benchmark: Cold vs Warm cache latency (<15ms warm target)', async () => {
    const bulkRows: any[] = [];
    const statuses = ['HOT LEADS', 'WARM LEADS', 'FOLLOWUP', 'Yet To Call'];
    for (let i = 0; i < 2000; i++) {
      const bId = i % 3 === 0 ? bellaryBranchId : (i % 3 === 1 ? bangaloreBranchId : mainBranchId);
      bulkRows.push({
        organizationId: orgId,
        moduleId: leadMod._id,
        branchId: bId,
        createdBy: String(mainAdmin._id),
        data: {
          firstName: `BenchLead${i}`,
          phone: `97${String(10000000 + i)}`,
          status: statuses[i % statuses.length],
          assignedTo: bId === bellaryBranchId ? 'Ravi Bellary' : 'Sangeeta Main',
          campaignName: bId === bellaryBranchId ? 'BellaryCampQ1' : 'MainCampQ1'
        }
      });
    }
    for (let start = 0; start < bulkRows.length; start += 500) {
      await CustomRecord.insertMany(bulkRows.slice(start, start + 500));
    }

    serverCache.clear();
    const bCold = await hostReq('GET', '/api/v1/branches', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(bCold.status === 200 && bCold.headers['x-cache'] === 'MISS', `Scale /branches cold failed`);
    scaleBranchesColdMs = bCold.elapsedMs;

    const bWarm = await hostReq('GET', '/api/v1/branches', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(bWarm.status === 200 && bWarm.headers['x-cache'] === 'HIT', `Scale /branches warm failed`);
    scaleBranchesWarmMs = bWarm.elapsedMs;

    const cCold = await hostReq('GET', '/api/v1/reports/branch-comparison', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(cCold.status === 200 && cCold.headers['x-cache'] === 'MISS', `Scale /branch-comparison cold failed`);
    scaleCompColdMs = cCold.elapsedMs;

    const cWarm = await hostReq('GET', '/api/v1/reports/branch-comparison', { host: 'novaleadnexa.in', token: mainAdminTok, tenantId: orgId });
    assert(cWarm.status === 200 && cWarm.headers['x-cache'] === 'HIT', `Scale /branch-comparison warm failed`);
    scaleCompWarmMs = cWarm.elapsedMs;

    assert(scaleBranchesWarmMs < 15, `Warm /branches expected <15ms, got ${scaleBranchesWarmMs.toFixed(2)}ms`);
    assert(scaleCompWarmMs < 15, `Warm /branch-comparison expected <15ms, got ${scaleCompWarmMs.toFixed(2)}ms`);

    return `2,000 leads: /branches cold=${scaleBranchesColdMs.toFixed(2)}ms -> warm=${scaleBranchesWarmMs.toFixed(2)}ms | /branch-comparison cold=${scaleCompColdMs.toFixed(2)}ms -> warm=${scaleCompWarmMs.toFixed(2)}ms`;
  });

  console.log('\n----------------------------------------------------------------------');
  console.log(`  CACHE BENCHMARK SUMMARY (Local PGlite — 2,000 Synthetic Leads):`);
  console.log(`    GET /api/v1/branches                  : cold=${scaleBranchesColdMs.toFixed(2)}ms | warm=${scaleBranchesWarmMs.toFixed(2)}ms`);
  console.log(`    GET /api/v1/reports/branch-comparison : cold=${scaleCompColdMs.toFixed(2)}ms | warm=${scaleCompWarmMs.toFixed(2)}ms`);
  console.log(`  AUDIT 4-FIX TEST SUMMARY: ${passed}/${passed + failed} PASSED (${failed} FAILED)`);
  console.log('----------------------------------------------------------------------\n');

  server.close();
  await disconnectPostgres();
  try { fs.rmSync(tempDbDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(tempUploadDir, { recursive: true, force: true }); } catch {}

  if (failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error('Fatal test runner error:', err);
  try { server?.close(); } catch {}
  try { await disconnectPostgres(); } catch {}
  try { fs.rmSync(tempDbDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(tempUploadDir, { recursive: true, force: true }); } catch {}
  process.exit(1);
});
