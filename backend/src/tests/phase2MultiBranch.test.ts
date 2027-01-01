/**
 * Phase 2 — Multi-Branch Database Foundation, Authorization, Isolation & Migration Test Suite
 *
 * Runs strictly against isolated local PGlite storage inside os.tmpdir().
 * NEVER connects to live production PostgreSQL.
 */

import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';

const TEST_PG_DIR = path.join(os.tmpdir(), `inkcrm_phase2_multibranch_test_${Date.now()}`);
process.env.NODE_ENV = 'test';
process.env.PG_DATA_DIR = TEST_PG_DIR;
process.env.JWT_SECRET = 'phase2_test_jwt_secret_key_for_local_suite_only';
process.env.JWT_REFRESH_SECRET = 'phase2_test_jwt_refresh_secret_key_only';
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.ALLOW_DEMO_SEED;

import app from '../app';
import { connectPostgres, disconnectPostgres, queryPg } from '../config/postgres';
import Organization from '../models/Organization';
import Role from '../models/Role';
import User from '../models/User';
import Branch from '../models/Branch';
import ModuleDefinition from '../models/ModuleDefinition';
import CustomRecord from '../models/CustomRecord';
import Status from '../models/Status';
import Document from '../models/Document';
import AuditLog from '../models/AuditLog';
import { getUploadDir } from '../utils/uploadPaths';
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
  console.log('  PHASE 2 — MULTI-BRANCH FOUNDATION & ISOLATION TEST SUITE');
  console.log('================================================================');
  console.log(`  Isolated PGlite dir: ${TEST_PG_DIR}\n`);

  await connectPostgres();
  server = app.listen(0);
  const addr = server.address() as any;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const pwdHash = await bcrypt.hash('TestPass@123', 10);

  // Seed Org A and Org B
  const orgA = await Organization.create({
    name: 'Nova Lead Nexa Org A',
    subdomain: 'novaa',
    plan: 'enterprise',
    isActive: true
  });
  const orgB = await Organization.create({
    name: 'Other Tenant Org B',
    subdomain: 'novab',
    plan: 'enterprise',
    isActive: true
  });
  const orgAId = String(orgA._id);
  const orgBId = String(orgB._id);

  // Roles in Org A
  const adminRoleA = await Role.create({
    organizationId: orgAId,
    name: 'Super Admin',
    isSystem: true,
    permissions: {
      menus: ['dashboard', 'leads', 'campaigns', 'campaignassignments', 'lead_reports', 'campaign_daily', 'telecaller_reports', 'funnel_daily', 'users_management', 'settings', 'branches', 'lead_transfer'],
      modules: [
        { moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'campaigns', create: true, read: 'all', update: 'all', delete: 'all' }
      ]
    }
  });
  const branchMgrRoleA = await Role.create({
    organizationId: orgAId,
    name: 'Branch Manager',
    isSystem: false,
    permissions: {
      menus: ['dashboard', 'leads', 'campaigns', 'campaignassignments', 'lead_reports', 'campaign_daily', 'telecaller_reports', 'funnel_daily', 'users_management', 'branches', 'lead_transfer'],
      modules: [
        { moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'campaigns', create: true, read: 'all', update: 'all', delete: 'all' }
      ]
    }
  });
  const teamLeadRoleA = await Role.create({
    organizationId: orgAId,
    name: 'Team Lead',
    isSystem: false,
    permissions: {
      menus: ['dashboard', 'leads', 'my_campaign', 'campaignassignments'],
      modules: [
        { moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'none' },
        { moduleName: 'campaignassignments', create: true, read: 'all', update: 'none', delete: 'none' }
      ]
    }
  });
  const empRoleA = await Role.create({
    organizationId: orgAId,
    name: 'Telecaller',
    isSystem: false,
    permissions: {
      menus: ['dashboard', 'leads', 'my_campaign'],
      modules: [{ moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'none' }]
    }
  });

  // Role in Org B
  const adminRoleB = await Role.create({
    organizationId: orgBId,
    name: 'Super Admin',
    isSystem: true,
    permissions: { menus: ['dashboard', 'leads', 'branches'], modules: [{ moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'all' }] }
  });

  // Users in Org A
  const mainAdminUser = await User.create({
    organizationId: orgAId,
    firstName: 'Main',
    lastName: 'Owner',
    email: 'mainowner@novaa.test',
    passwordHash: pwdHash,
    roleId: String(adminRoleA._id),
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });
  const secondAdminCandidate = await User.create({
    organizationId: orgAId,
    firstName: 'Co',
    lastName: 'Owner',
    email: 'coowner@novaa.test',
    passwordHash: pwdHash,
    roleId: String(adminRoleA._id),
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });
  const branchAdmin1 = await User.create({
    organizationId: orgAId,
    firstName: 'Branch1',
    lastName: 'Admin',
    email: 'ba1@novaa.test',
    passwordHash: pwdHash,
    roleId: String(branchMgrRoleA._id),
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });
  const branchAdmin2 = await User.create({
    organizationId: orgAId,
    firstName: 'Branch2',
    lastName: 'Admin',
    email: 'ba2@novaa.test',
    passwordHash: pwdHash,
    roleId: String(branchMgrRoleA._id),
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });
  const teamLead1 = await User.create({
    organizationId: orgAId,
    firstName: 'TeamLead',
    lastName: 'One',
    email: 'tl1@novaa.test',
    passwordHash: pwdHash,
    roleId: String(teamLeadRoleA._id),
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });
  const emp1 = await User.create({
    organizationId: orgAId,
    firstName: 'Emp',
    lastName: 'MainBranch',
    email: 'emp1@novaa.test',
    passwordHash: pwdHash,
    roleId: String(empRoleA._id),
    reportingManager: String(teamLead1._id),
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });
  const emp2 = await User.create({
    organizationId: orgAId,
    firstName: 'Emp',
    lastName: 'BranchTwo',
    email: 'emp2@novaa.test',
    passwordHash: pwdHash,
    roleId: String(empRoleA._id),
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });
  const orgBAdmin = await User.create({
    organizationId: orgBId,
    firstName: 'OrgB',
    lastName: 'Admin',
    email: 'admin@novab.test',
    passwordHash: pwdHash,
    roleId: String(adminRoleB._id),
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });

  // Leads module + statuses in Org A
  const leadModA = await ModuleDefinition.create({
    organizationId: orgAId,
    name: 'Leads',
    apiPath: 'leads',
    singularLabel: 'Lead',
    pluralLabel: 'Leads',
    fields: [
      { name: 'firstName', label: 'First Name', type: 'text', required: false },
      { name: 'phone', label: 'Phone', type: 'phone', required: false },
      { name: 'status', label: 'Status', type: 'select', required: false }
    ]
  });
  const campModA = await ModuleDefinition.create({
    organizationId: orgAId,
    name: 'Campaigns',
    apiPath: 'campaigns',
    singularLabel: 'Campaign',
    pluralLabel: 'Campaigns',
    fields: [{ name: 'campaignName', label: 'Campaign Name', type: 'text', required: false }]
  });
  await Status.create({ organizationId: orgAId, name: 'HOT LEADS', color: '#EF4444', dashboardVisibility: true, order: 1 });
  await Status.create({ organizationId: orgAId, name: 'WARM LEADS', color: '#F59E0B', dashboardVisibility: true, order: 2 });
  await CustomRecord.create({
    organizationId: orgAId,
    moduleId: String(campModA._id),
    createdBy: String(mainAdminUser._id),
    data: { campaignName: 'CAMP-MB-2027', name: 'CAMP-MB-2027' }
  });

  // Create one legacy unassigned lead before multi-branch setup
  const legacyLead = await CustomRecord.create({
    organizationId: orgAId,
    moduleId: String(leadModA._id),
    createdBy: String(mainAdminUser._id),
    data: { firstName: 'Legacy', lastName: 'Customer', phone: '9000000001', status: 'HOT LEADS', assignedTo: 'Main Owner' }
  });

  const tokMain = signToken(mainAdminUser);
  const tokCo = signToken(secondAdminCandidate);
  const tokBA1 = signToken(branchAdmin1);
  const tokBA2 = signToken(branchAdmin2);
  const tokTL1 = signToken(teamLead1);
  const tokEmp1 = signToken(emp1);
  const tokEmp2 = signToken(emp2);
  const tokOrgB = signToken(orgBAdmin);

  let mainBranchId = '';
  let branch2Id = '';
  let branch3Id = '';
  let branch4Id = '';
  let lead1Id = '';
  let lead2Id = '';

  // ── TEST 1: Explicit Main Admin Designation (Never Auto-Guessed) & Single Main Admin Invariant ──
  await runCase(1, 'Explicit Main Admin designation & single active Main Admin invariant (API + DB)', async () => {
    // Before explicit designation, mainAdminUserId must be null (not guessed from role name)
    const preCtx = await apiReq('GET', '/api/v1/branches/context', { token: tokMain, tenantId: orgAId });
    assert(preCtx.status === 200, `Expected 200, got ${preCtx.status}`);
    assert(preCtx.data.mainAdminUserId === null, 'mainAdminUserId should be null before explicit designation');
    assert(preCtx.data.maxBranches === 10, `Default maxBranches should be 10, got ${preCtx.data.maxBranches}`);

    // Designate Main Admin explicitly
    const desRes = await apiReq('POST', '/api/v1/branches/designate-main-admin', {
      token: tokMain,
      tenantId: orgAId,
      body: { userId: String(mainAdminUser._id) }
    });
    assert(desRes.status === 200, `Expected 200 designating Main Admin, got ${desRes.status}: ${desRes.raw}`);
    assert(desRes.data.mainAdminUserId === String(mainAdminUser._id), 'Designated Main Admin ID mismatch');

    // Attempt to create a second MAIN_ADMIN via POST /auth/users -> MUST FAIL (403)
    const dupCreate = await apiReq('POST', '/api/v1/auth/users', {
      token: tokMain,
      tenantId: orgAId,
      body: {
        firstName: 'Second',
        lastName: 'Main',
        email: 'secondmain@novaa.test',
        password: 'Password@123',
        roleId: String(adminRoleA._id),
        branchRole: 'MAIN_ADMIN'
      }
    });
    assert(dupCreate.status === 403, `Expected 403 creating second MAIN_ADMIN, got ${dupCreate.status}`);

    // Attempt to elevate another user to MAIN_ADMIN via PUT /auth/users/:id -> MUST FAIL (403)
    const dupElev = await apiReq('PUT', `/api/v1/auth/users/${secondAdminCandidate._id}`, {
      token: tokMain,
      tenantId: orgAId,
      body: { branchRole: 'MAIN_ADMIN' }
    });
    assert(dupElev.status === 403, `Expected 403 elevating second MAIN_ADMIN, got ${dupElev.status}`);

    // DB-level partial unique index MUST reject direct SQL attempt to set second active MAIN_ADMIN
    let dbBlocked = false;
    try {
      await queryPg(`UPDATE users SET branch_role = 'MAIN_ADMIN' WHERE id = $1`, [String(secondAdminCandidate._id)]);
    } catch (e: any) {
      dbBlocked = true;
    }
    assert(dbBlocked, 'DB partial unique index uq_users_one_main_admin_per_org must reject 2nd active MAIN_ADMIN');

    // Non-Main-Admin (even with Super Admin role name!) cannot transfer Main Admin away
    const hijackRes = await apiReq('POST', '/api/v1/branches/designate-main-admin', {
      token: tokCo,
      tenantId: orgAId,
      body: { userId: String(secondAdminCandidate._id) }
    });
    assert(hijackRes.status === 403, `Non-designated Super Admin must get 403, got ${hijackRes.status}`);

    // Atomic Main Admin transfer by designated Main Admin works and leaves exactly 1 MAIN_ADMIN
    const xferRes = await apiReq('POST', '/api/v1/branches/designate-main-admin', {
      token: tokMain,
      tenantId: orgAId,
      body: { userId: String(secondAdminCandidate._id) }
    });
    assert(xferRes.status === 200, `Atomic transfer failed: ${xferRes.status}`);
    const maCountRows = await queryPg(`SELECT COUNT(*)::int AS cnt FROM users WHERE organization_id = $1 AND branch_role = 'MAIN_ADMIN'`, [orgAId]);
    assert(Number(maCountRows[0].cnt) === 1, `Expected exactly 1 MAIN_ADMIN, found ${maCountRows[0].cnt}`);

    // Transfer back to mainAdminUser
    const xferBack = await apiReq('POST', '/api/v1/branches/designate-main-admin', {
      token: tokCo,
      tenantId: orgAId,
      body: { userId: String(mainAdminUser._id) }
    });
    assert(xferBack.status === 200, `Transfer back failed: ${xferBack.status}`);

    // Cannot delete designated Main Admin
    const delMain = await apiReq('DELETE', `/api/v1/auth/users/${mainAdminUser._id}`, { token: tokMain, tenantId: orgAId });
    assert(delMain.status === 400, `Deleting Main Admin must fail with 400, got ${delMain.status}`);

    return '1 active MAIN_ADMIN enforced at API + DB index';
  });

  // ── TEST 2: Main Branch Creation, Single Main Branch Invariant & Safe Non-Destructive Rules ──
  await runCase(2, 'Main Branch creation, unique Main Branch constraint & safe deactivation rules', async () => {
    const createMain = await apiReq('POST', '/api/v1/branches', {
      token: tokMain,
      tenantId: orgAId,
      body: { name: 'Main Branch', code: 'HQ-MAIN', city: 'Bengaluru', state: 'KA', isMainBranch: true }
    });
    assert(createMain.status === 201, `Expected 201 creating Main Branch, got ${createMain.status}: ${createMain.raw}`);
    mainBranchId = String(createMain.data._id || createMain.data.id);
    assert(createMain.data.isMainBranch === true, 'Expected isMainBranch=true');

    // Attempt second Main Branch -> 409
    const dupMain = await apiReq('POST', '/api/v1/branches', {
      token: tokMain,
      tenantId: orgAId,
      body: { name: 'Second Main', code: 'HQ-2', isMainBranch: true }
    });
    assert(dupMain.status === 409, `Expected 409 for duplicate Main Branch, got ${dupMain.status}`);

    // Attempt deactivating Main Branch -> 400
    const deactMain = await apiReq('PUT', `/api/v1/branches/${mainBranchId}`, {
      token: tokMain,
      tenantId: orgAId,
      body: { isActive: false }
    });
    assert(deactMain.status === 400, `Expected 400 deactivating Main Branch, got ${deactMain.status}`);

    // Destructive delete blocked with 405
    const delBranch = await apiReq('DELETE', `/api/v1/branches/${mainBranchId}`, { token: tokMain, tenantId: orgAId });
    assert(delBranch.status === 405, `Expected 405 on DELETE /branches/:id, got ${delBranch.status}`);

    return `mainBranchId=${mainBranchId}`;
  });

  // ── TEST 3: Configurable Branch Limit Enforcement (Cannot Bypass) & Scalability Beyond 10 ──
  await runCase(3, 'Configurable branch limit enforcement (server-side non-bypassable & scalable to 50+)', async () => {
    // Configure limit to 3
    const setLim3 = await apiReq('PUT', '/api/v1/branches/settings/limit', {
      token: tokMain,
      tenantId: orgAId,
      body: { maxBranches: 3 }
    });
    assert(setLim3.status === 200 && setLim3.data.maxBranches === 3, `Expected limit 3, got ${setLim3.status}`);

    const b2 = await apiReq('POST', '/api/v1/branches', {
      token: tokMain,
      tenantId: orgAId,
      body: { name: 'Branch 2 - Mysuru', code: 'BR-02', city: 'Mysuru' }
    });
    assert(b2.status === 201, `Branch 2 create failed: ${b2.status}`);
    branch2Id = String(b2.data._id || b2.data.id);

    const b3 = await apiReq('POST', '/api/v1/branches', {
      token: tokMain,
      tenantId: orgAId,
      body: { name: 'Branch 3 - Hubballi', code: 'BR-03', city: 'Hubballi' }
    });
    assert(b3.status === 201, `Branch 3 create failed: ${b3.status}`);
    branch3Id = String(b3.data._id || b3.data.id);

    // 4th branch MUST fail with 409 because active count (3) === maxBranches (3)
    const b4Blocked = await apiReq('POST', '/api/v1/branches', {
      token: tokMain,
      tenantId: orgAId,
      body: { name: 'Branch 4 - Blocked', code: 'BR-04' }
    });
    assert(b4Blocked.status === 409, `Expected 409 exceeding branch limit, got ${b4Blocked.status}`);

    // Lowering limit below active count (3 -> 2) MUST fail with 400
    const badLower = await apiReq('PUT', '/api/v1/branches/settings/limit', {
      token: tokMain,
      tenantId: orgAId,
      body: { maxBranches: 2 }
    });
    assert(badLower.status === 400, `Expected 400 lowering below active count, got ${badLower.status}`);

    // Raise limit to 50 -> Branch 4 now succeeds (proves non-hardcoded scalability)
    const setLim50 = await apiReq('PUT', '/api/v1/branches/settings/limit', {
      token: tokMain,
      tenantId: orgAId,
      body: { maxBranches: 50 }
    });
    assert(setLim50.status === 200 && setLim50.data.maxBranches === 50, 'Raising limit to 50 failed');

    const b4Ok = await apiReq('POST', '/api/v1/branches', {
      token: tokMain,
      tenantId: orgAId,
      body: { name: 'Branch 4 - Mangalore', code: 'BR-04', city: 'Mangalore' }
    });
    assert(b4Ok.status === 201, `Branch 4 after limit raise failed: ${b4Ok.status}`);
    branch4Id = String(b4Ok.data._id || b4Ok.data.id);

    // Soft-deactivate Branch 4
    const deactB4 = await apiReq('PUT', `/api/v1/branches/${branch4Id}`, {
      token: tokMain,
      tenantId: orgAId,
      body: { isActive: false }
    });
    assert(deactB4.status === 200 && deactB4.data.isActive === false, 'Deactivating Branch 4 failed');

    // Reset limit to default 10
    await apiReq('PUT', '/api/v1/branches/settings/limit', { token: tokMain, tenantId: orgAId, body: { maxBranches: 10 } });
    return 'Limit=3 blocked 4th branch (409); Limit=50 allowed 4th branch (201)';
  });

  // ── TEST 4: Branch Admin & Employee Assignments + Unauthorized Branch Creation Blocked ──
  await runCase(4, 'Branch Admin assignment, Employee branch assignment & unauthorized branch management blocked', async () => {
    const asgBA1 = await apiReq('PUT', `/api/v1/branches/${mainBranchId}/admin`, {
      token: tokMain,
      tenantId: orgAId,
      body: { userId: String(branchAdmin1._id) }
    });
    assert(asgBA1.status === 200, `Assign BA1 failed: ${asgBA1.status}: ${asgBA1.raw}`);

    const asgBA2 = await apiReq('PUT', `/api/v1/branches/${branch2Id}/admin`, {
      token: tokMain,
      tenantId: orgAId,
      body: { userId: String(branchAdmin2._id) }
    });
    assert(asgBA2.status === 200, `Assign BA2 failed: ${asgBA2.status}: ${asgBA2.raw}`);

    // Assign TL1 & Emp1 to Main Branch, Emp2 to Branch 2
    const asgEmpsMain = await apiReq('PUT', `/api/v1/branches/${mainBranchId}/employees`, {
      token: tokMain,
      tenantId: orgAId,
      body: { userIds: [String(teamLead1._id), String(emp1._id)] }
    });
    assert(asgEmpsMain.status === 200, `Assign employees to Main Branch failed: ${asgEmpsMain.status}`);

    const asgEmpsB2 = await apiReq('PUT', `/api/v1/branches/${branch2Id}/employees`, {
      token: tokMain,
      tenantId: orgAId,
      body: { userIds: [String(emp2._id)] }
    });
    assert(asgEmpsB2.status === 200, `Assign employees to Branch 2 failed: ${asgEmpsB2.status}`);

    // Unauthorized users (Branch Admin & Employee) CANNOT create branches or change branch limit
    const baCreate = await apiReq('POST', '/api/v1/branches', {
      token: tokBA1,
      tenantId: orgAId,
      body: { name: 'Rogue Branch', code: 'ROGUE' }
    });
    assert(baCreate.status === 403, `Branch Admin create branch must be 403, got ${baCreate.status}`);

    const empCreate = await apiReq('POST', '/api/v1/branches', {
      token: tokEmp1,
      tenantId: orgAId,
      body: { name: 'Emp Branch', code: 'EMPB' }
    });
    assert(empCreate.status === 403, `Employee create branch must be 403, got ${empCreate.status}`);

    const baLimit = await apiReq('PUT', '/api/v1/branches/settings/limit', {
      token: tokBA1,
      tenantId: orgAId,
      body: { maxBranches: 99 }
    });
    assert(baLimit.status === 403, `Branch Admin changing limit must be 403, got ${baLimit.status}`);

    // Branch Admin can ONLY see their own branch via GET /branches and GET /branches/:id
    const ba1List = await apiReq('GET', '/api/v1/branches', { token: tokBA1, tenantId: orgAId });
    assert(ba1List.status === 200 && ba1List.data.branches.length === 1 && String(ba1List.data.branches[0]._id) === mainBranchId, 'BA1 should only see Main Branch');

    const ba1ReadB2 = await apiReq('GET', `/api/v1/branches/${branch2Id}`, { token: tokBA1, tenantId: orgAId });
    assert(ba1ReadB2.status === 403, `BA1 reading Branch 2 details must be 403, got ${ba1ReadB2.status}`);

    // /auth/me includes authoritative branchContext
    const meBA1 = await apiReq('GET', '/api/v1/auth/me', { token: tokBA1, tenantId: orgAId });
    assert(meBA1.status === 200 && meBA1.data.branchContext?.branchRole === 'BRANCH_ADMIN' && meBA1.data.branchContext?.branchId === mainBranchId, '/auth/me branchContext mismatch for BA1');

    return 'BA1->Main, BA2->B2, TL1+Emp1->Main, Emp2->B2; unauthorized branch ops blocked (403)';
  });

  // ── TEST 5: Strict Lead Branch Data Isolation + Spoofed Client branchId Blocking ──
  await runCase(5, 'Lead branch data isolation (create, list, single-read, update, delete, spoofed branchId)', async () => {
    // Emp1 (Main Branch) attempts to spoof branchId=branch2Id on lead creation -> MUST FAIL 403
    const spoofCreate = await apiReq('POST', '/api/v1/records/leads', {
      token: tokEmp1,
      tenantId: orgAId,
      body: { branchId: branch2Id, data: { firstName: 'Spoofed', phone: '9111111111', status: 'HOT LEADS' } }
    });
    assert(spoofCreate.status === 403, `Spoofed cross-branch lead create must be 403, got ${spoofCreate.status}`);

    // Emp1 creates Lead 1 (automatically stamped with Main Branch)
    const c1 = await apiReq('POST', '/api/v1/records/leads', {
      token: tokEmp1,
      tenantId: orgAId,
      body: { data: { firstName: 'MainBranchLead', phone: '9111111112', status: 'HOT LEADS', assignedTo: 'Emp MainBranch' } }
    });
    assert(c1.status === 201, `Lead 1 creation failed: ${c1.status}: ${c1.raw}`);
    assert(String(c1.data.branchId) === mainBranchId, `Lead 1 branchId mismatch: ${c1.data.branchId}`);
    lead1Id = String(c1.data._id || c1.data.id);

    // Emp2 creates Lead 2 (automatically stamped with Branch 2)
    const c2 = await apiReq('POST', '/api/v1/records/leads', {
      token: tokEmp2,
      tenantId: orgAId,
      body: { data: { firstName: 'BranchTwoLead', phone: '9222222222', status: 'HOT LEADS', assignedTo: 'Emp BranchTwo' } }
    });
    assert(c2.status === 201, `Lead 2 creation failed: ${c2.status}: ${c2.raw}`);
    assert(String(c2.data.branchId) === branch2Id, `Lead 2 branchId mismatch: ${c2.data.branchId}`);
    lead2Id = String(c2.data._id || c2.data.id);

    serverCache.clear();

    // BA1 (Main Branch Admin) lists leads -> ONLY sees Lead 1 (not Lead 2, not unassigned legacyLead)
    const ba1Leads = await apiReq('GET', '/api/v1/records/leads?refresh=true', { token: tokBA1, tenantId: orgAId });
    assert(ba1Leads.status === 200, `BA1 leads list failed: ${ba1Leads.status}`);
    const ba1Ids = (ba1Leads.data.records || []).map((r: any) => String(r._id || r.id));
    assert(ba1Ids.includes(lead1Id), 'BA1 must see Lead 1');
    assert(!ba1Ids.includes(lead2Id), 'BA1 MUST NOT see Branch 2 Lead 2');

    // BA1 passing ?branchId=branch2Id -> MUST FAIL 403
    const ba1CrossQuery = await apiReq('GET', `/api/v1/records/leads?branchId=${branch2Id}`, { token: tokBA1, tenantId: orgAId });
    assert(ba1CrossQuery.status === 403, `BA1 cross-branch ?branchId query must be 403, got ${ba1CrossQuery.status}`);

    // BA1 direct IDOR read/update/delete on Lead 2 -> 404
    const ba1IdorGet = await apiReq('GET', `/api/v1/records/leads/${lead2Id}`, { token: tokBA1, tenantId: orgAId });
    assert(ba1IdorGet.status === 404, `BA1 GET Branch 2 lead must be 404, got ${ba1IdorGet.status}`);
    const ba1IdorPut = await apiReq('PUT', `/api/v1/records/leads/${lead2Id}`, { token: tokBA1, tenantId: orgAId, body: { data: { firstName: 'Hacked' } } });
    assert(ba1IdorPut.status === 404, `BA1 PUT Branch 2 lead must be 404, got ${ba1IdorPut.status}`);
    const ba1IdorDel = await apiReq('DELETE', `/api/v1/records/leads/${lead2Id}`, { token: tokBA1, tenantId: orgAId });
    assert(ba1IdorDel.status === 404, `BA1 DELETE Branch 2 lead must be 404, got ${ba1IdorDel.status}`);

    // BA1 cannot reassign Lead 1's branchId to Branch 2 via PUT -> 403
    const ba1MoveBranch = await apiReq('PUT', `/api/v1/records/leads/${lead1Id}`, {
      token: tokBA1,
      tenantId: orgAId,
      body: { branchId: branch2Id, data: { firstName: 'MainBranchLead' } }
    });
    assert(ba1MoveBranch.status === 403, `BA1 moving lead branchId must be 403, got ${ba1MoveBranch.status}`);

    // BA2 sees ONLY Lead 2 (never Lead 1)
    const ba2Leads = await apiReq('GET', '/api/v1/records/leads?refresh=true', { token: tokBA2, tenantId: orgAId });
    const ba2Ids = (ba2Leads.data.records || []).map((r: any) => String(r._id || r.id));
    assert(ba2Ids.includes(lead2Id) && !ba2Ids.includes(lead1Id), 'BA2 must see ONLY Branch 2 leads');

    // Main Admin sees ALL leads (Lead 1, Lead 2, Legacy Lead) and can filter by ?branchId=branch2Id
    const maAll = await apiReq('GET', '/api/v1/records/leads?refresh=true', { token: tokMain, tenantId: orgAId });
    const maAllIds = (maAll.data.records || []).map((r: any) => String(r._id || r.id));
    assert(maAllIds.includes(lead1Id) && maAllIds.includes(lead2Id), 'Main Admin must see leads across all branches');

    const maB2 = await apiReq('GET', `/api/v1/records/leads?branchId=${branch2Id}&refresh=true`, { token: tokMain, tenantId: orgAId });
    const maB2Ids = (maB2.data.records || []).map((r: any) => String(r._id || r.id));
    assert(maB2Ids.length === 1 && maB2Ids[0] === lead2Id, 'Main Admin ?branchId filter must return exact branch records');

    return 'Strict isolation verified across Main Admin, BA1, BA2, Emp1, Emp2';
  });

  // ── TEST 6: User Management Branch Containment & Self-Escalation Blocking ──
  await runCase(6, 'User management branch containment & self-branch/role escalation blocked', async () => {
    // BA1 GET /auth/users returns only Main Branch users
    const ba1Users = await apiReq('GET', '/api/v1/auth/users', { token: tokBA1, tenantId: orgAId });
    assert(ba1Users.status === 200, `BA1 GET /auth/users failed: ${ba1Users.status}`);
    const ba1UserIds = (ba1Users.data || []).map((u: any) => String(u._id || u.id));
    assert(ba1UserIds.includes(String(emp1._id)), 'BA1 should see own-branch Emp1');
    assert(!ba1UserIds.includes(String(emp2._id)), 'BA1 MUST NOT see Branch 2 Emp2');

    // BA1 trying to list Branch 2 users -> 403
    const ba1CrossUsers = await apiReq('GET', `/api/v1/auth/users?branchId=${branch2Id}`, { token: tokBA1, tenantId: orgAId });
    assert(ba1CrossUsers.status === 403, `BA1 ?branchId=b2 users query must be 403, got ${ba1CrossUsers.status}`);

    // BA1 creating user in own branch succeeds and locks branchId=mainBranchId
    const ba1CreateOwn = await apiReq('POST', '/api/v1/auth/users', {
      token: tokBA1,
      tenantId: orgAId,
      body: { firstName: 'New', lastName: 'MainEmp', email: 'newmainemp@novaa.test', password: 'Password@123', roleId: String(empRoleA._id) }
    });
    assert(ba1CreateOwn.status === 201 && String(ba1CreateOwn.data.branchId) === mainBranchId, `BA1 own-branch user create failed: ${ba1CreateOwn.status}`);
    const createdOwnId = String(ba1CreateOwn.data._id || ba1CreateOwn.data.id);

    // BA1 trying to create user in Branch 2 -> 403
    const ba1CreateCross = await apiReq('POST', '/api/v1/auth/users', {
      token: tokBA1,
      tenantId: orgAId,
      body: { firstName: 'Cross', lastName: 'Emp', email: 'crossemp@novaa.test', password: 'Password@123', roleId: String(empRoleA._id), branchId: branch2Id }
    });
    assert(ba1CreateCross.status === 403, `BA1 creating user in Branch 2 must be 403, got ${ba1CreateCross.status}`);

    // BA1 trying to assign Super Admin role -> 403
    const ba1CreateAdmin = await apiReq('POST', '/api/v1/auth/users', {
      token: tokBA1,
      tenantId: orgAId,
      body: { firstName: 'Fake', lastName: 'Admin', email: 'fakeadmin@novaa.test', password: 'Password@123', roleId: String(adminRoleA._id) }
    });
    assert(ba1CreateAdmin.status === 403, `BA1 assigning Super Admin role must be 403, got ${ba1CreateAdmin.status}`);

    // BA1 trying to edit or delete Emp2 (Branch 2) -> 403
    const ba1EditE2 = await apiReq('PUT', `/api/v1/auth/users/${emp2._id}`, {
      token: tokBA1,
      tenantId: orgAId,
      body: { firstName: 'Tampered' }
    });
    assert(ba1EditE2.status === 403, `BA1 editing Branch 2 user must be 403, got ${ba1EditE2.status}`);

    const ba1DelE2 = await apiReq('DELETE', `/api/v1/auth/users/${emp2._id}`, { token: tokBA1, tenantId: orgAId });
    assert(ba1DelE2.status === 403, `BA1 deleting Branch 2 user must be 403, got ${ba1DelE2.status}`);

    // Employee self-escalation (changing own branchId or branchRole) -> 403
    const empSelfBranch = await apiReq('PUT', `/api/v1/auth/users/${emp1._id}`, {
      token: tokEmp1,
      tenantId: orgAId,
      body: { branchId: branch2Id, branchRole: 'BRANCH_ADMIN' }
    });
    assert(empSelfBranch.status === 403, `Employee self-changing branchId/branchRole must be 403, got ${empSelfBranch.status}`);

    // Clean up createdOwnId via BA1 (own branch employee with 0 leads)
    const ba1DelOwn = await apiReq('DELETE', `/api/v1/auth/users/${createdOwnId}`, { token: tokBA1, tenantId: orgAId });
    assert(ba1DelOwn.status === 200, `BA1 deleting own-branch employee failed: ${ba1DelOwn.status}`);

    return 'Branch Admin strictly contained to own branch; self-escalation blocked';
  });

  // ── TEST 7: Documents & /uploads/* Branch Isolation ──
  await runCase(7, 'Document API and /uploads/* branch isolation', async () => {
    const uploadDir = getUploadDir();
    fs.mkdirSync(uploadDir, { recursive: true });
    const fileName = `phase2_b2_secret_${Date.now()}.txt`;
    const filePath = path.join(uploadDir, fileName);
    fs.writeFileSync(filePath, 'BRANCH-2-CONFIDENTIAL-KYC');

    const b2Doc = await Document.create({
      organizationId: orgAId,
      branchId: branch2Id,
      recordId: lead2Id,
      name: 'b2_kyc.txt',
      mimeType: 'text/plain',
      size: 25,
      filePath: `/uploads/${fileName}`,
      uploadedBy: String(emp2._id)
    });

    try {
      // Main Admin & BA2 can download
      const maDl = await apiReq('GET', `/api/v1/documents/${b2Doc._id}/download`, { token: tokMain, tenantId: orgAId });
      assert(maDl.status === 200, `Main Admin doc download failed: ${maDl.status}`);
      const ba2Dl = await apiReq('GET', `/api/v1/documents/${b2Doc._id}/download`, { token: tokBA2, tenantId: orgAId });
      assert(ba2Dl.status === 200, `BA2 doc download failed: ${ba2Dl.status}`);

      // BA1 & Emp1 (Main Branch) MUST get 403 on document download AND /uploads/<fileName>
      const ba1Dl = await apiReq('GET', `/api/v1/documents/${b2Doc._id}/download`, { token: tokBA1, tenantId: orgAId });
      assert(ba1Dl.status === 403, `BA1 cross-branch doc download must be 403, got ${ba1Dl.status}`);
      const ba1Up = await apiReq('GET', `/uploads/${fileName}`, { token: tokBA1, tenantId: orgAId });
      assert(ba1Up.status === 403, `BA1 cross-branch /uploads/* must be 403, got ${ba1Up.status}`);
      const emp1Up = await apiReq('GET', `/uploads/${fileName}`, { token: tokEmp1, tenantId: orgAId });
      assert(emp1Up.status === 403, `Emp1 cross-branch /uploads/* must be 403, got ${emp1Up.status}`);
    } finally {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }

    return 'Cross-branch document & /uploads/* access blocked (403)';
  });

  // ── TEST 8: Dashboard & Reports Branch Isolation + Main Admin Branch Filtering ──
  await runCase(8, 'Dashboard and Reports branch isolation + Main Admin consolidated & per-branch views', async () => {
    serverCache.clear();

    // Dashboard metrics
    const dashMainAll = await apiReq('GET', '/api/v1/dashboard/metrics?refresh=true', { token: tokMain, tenantId: orgAId });
    assert(dashMainAll.status === 200 && dashMainAll.data.totalLeads === 3, `Main Admin consolidated dashboard expected 3 leads, got ${dashMainAll.data?.totalLeads}`);

    const dashMainB2 = await apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branch2Id}&refresh=true`, { token: tokMain, tenantId: orgAId });
    assert(dashMainB2.status === 200 && dashMainB2.data.totalLeads === 1, `Main Admin Branch 2 dashboard expected 1 lead, got ${dashMainB2.data?.totalLeads}`);

    const dashBA1 = await apiReq('GET', '/api/v1/dashboard/metrics?refresh=true', { token: tokBA1, tenantId: orgAId });
    assert(dashBA1.status === 200 && dashBA1.data.totalLeads === 1, `BA1 dashboard expected 1 lead, got ${dashBA1.data?.totalLeads}`);

    const dashBA1Cross = await apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branch2Id}`, { token: tokBA1, tenantId: orgAId });
    assert(dashBA1Cross.status === 403, `BA1 cross-branch dashboard query must be 403, got ${dashBA1Cross.status}`);

    // Reports: lead-reports, campaign-matrix, funnel-analytics, telecaller-performance
    for (const reportPath of [
      `/api/v1/reports/lead-reports?branchId=${branch2Id}`,
      `/api/v1/reports/campaign-matrix?period=daily&branchId=${branch2Id}`,
      `/api/v1/reports/funnel-analytics?period=daily&branchId=${branch2Id}`,
      `/api/v1/reports/telecaller-performance?branchId=${branch2Id}`
    ]) {
      const rCross = await apiReq('GET', reportPath, { token: tokBA1, tenantId: orgAId });
      assert(rCross.status === 403, `BA1 cross-branch report ${reportPath} must be 403, got ${rCross.status}`);
    }

    const lrBA1 = await apiReq('GET', '/api/v1/reports/lead-reports?refresh=true', { token: tokBA1, tenantId: orgAId });
    assert(lrBA1.status === 200 && lrBA1.data.summary?.totalLeads === 1, `BA1 lead-reports expected 1, got ${lrBA1.data?.summary?.totalLeads}`);

    const lrBA2 = await apiReq('GET', '/api/v1/reports/lead-reports?refresh=true', { token: tokBA2, tenantId: orgAId });
    assert(lrBA2.status === 200 && lrBA2.data.summary?.totalLeads === 1, `BA2 lead-reports expected 1, got ${lrBA2.data?.summary?.totalLeads}`);

    return 'Dashboard + all 4 report endpoints strictly branch-isolated';
  });

  // ── TEST 9: Cross-Branch Transfer Authorization & Auditing + Team Lead In-Branch Bulk Assign ──
  await runCase(9, 'Cross-branch transfer Main-Admin-only + audited; Team Lead bulk-assign branch-contained', async () => {
    // Team Lead TL1 (Main Branch) bulk-assigns to subordinate Emp1 (Main Branch) -> 201
    const tlOk = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokTL1,
      tenantId: orgAId,
      body: {
        campaignName: 'CAMP-MB-2027',
        agentNames: ['Emp MainBranch'],
        leads: [{ firstName: 'AssignedContact', phone: '9888888881' }]
      }
    });
    assert(tlOk.status === 201, `TL1 in-branch bulk-assign should succeed (201), got ${tlOk.status}: ${tlOk.raw}`);

    // Team Lead TL1 trying to bulk-assign to Emp2 (Branch 2) -> 403
    const tlCross = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokTL1,
      tenantId: orgAId,
      body: {
        campaignName: 'CAMP-MB-2027',
        agentNames: ['Emp BranchTwo'],
        leads: [{ firstName: 'BlockedContact', phone: '9888888882' }]
      }
    });
    assert(tlCross.status === 403, `TL1 cross-branch bulk-assign must be 403, got ${tlCross.status}`);

    // BA1 trying cross-branch transfer (Emp1 -> Emp2) -> 403
    const ba1Xfer = await apiReq('POST', '/api/v1/records/transfer/leads', {
      token: tokBA1,
      tenantId: orgAId,
      body: {
        fromAgentId: String(emp1._id),
        fromAgentName: 'Emp MainBranch',
        toAgentId: String(emp2._id),
        toAgentName: 'Emp BranchTwo'
      }
    });
    assert(ba1Xfer.status === 403, `BA1 cross-branch transfer must be 403, got ${ba1Xfer.status}`);

    // Main Admin executing cross-branch transfer (Emp1 -> Emp2) -> 200 + updates branch_id + audited
    const maXfer = await apiReq('POST', '/api/v1/records/transfer/leads', {
      token: tokMain,
      tenantId: orgAId,
      body: {
        fromAgentId: String(emp1._id),
        fromAgentName: 'Emp MainBranch',
        toAgentId: String(emp2._id),
        toAgentName: 'Emp BranchTwo'
      }
    });
    assert(maXfer.status === 200 && maXfer.data.modifiedCount >= 1, `Main Admin cross-branch transfer failed: ${maXfer.status}: ${maXfer.raw}`);

    // Verify lead1 now belongs to Branch 2 and audit log exists
    const movedLead = await CustomRecord.findById(lead1Id).lean();
    assert(String(movedLead?.branchId) === branch2Id, `Transferred lead branchId expected ${branch2Id}, got ${movedLead?.branchId}`);
    const xferAudits = await AuditLog.find({ organizationId: orgAId, action: 'leads.cross_branch_transfer' }).lean();
    assert(xferAudits.length >= 1, 'Expected leads.cross_branch_transfer audit log entry');

    return `transferred=${maXfer.data.modifiedCount}, audit_action=leads.cross_branch_transfer`;
  });

  // ── TEST 10: Cross-Organization Branch Isolation & Explicit Legacy Record Assignment ──
  await runCase(10, 'Cross-organization branch isolation & explicit unassigned legacy record assignment', async () => {
    // Org B Admin cannot access Org A branch endpoints
    const crossGet = await apiReq('GET', `/api/v1/branches/${mainBranchId}`, { token: tokOrgB, tenantId: orgBId });
    assert(crossGet.status === 404 || crossGet.status === 403, `Org B GET Org A branch must fail, got ${crossGet.status}`);
    const crossPut = await apiReq('PUT', `/api/v1/branches/${mainBranchId}`, {
      token: tokOrgB,
      tenantId: orgBId,
      body: { name: 'Hijacked' }
    });
    assert(crossPut.status === 404 || crossPut.status === 403, `Org B PUT Org A branch must fail, got ${crossPut.status}`);

    // Verify legacyLead is STILL branchId=null (never silently reassigned!)
    const preLegacy = await CustomRecord.findById(String(legacyLead._id)).lean();
    assert(!preLegacy?.branchId, 'Legacy record must remain unassigned until explicit Main Admin action');

    // Main Admin explicitly assigns unassigned legacy records to Main Branch
    const assignRes = await apiReq('POST', '/api/v1/branches/assign-existing-records', {
      token: tokMain,
      tenantId: orgAId,
      body: { branchId: mainBranchId }
    });
    assert(assignRes.status === 200 && assignRes.data.updatedRecords >= 1, `Explicit legacy assignment failed: ${assignRes.status}: ${assignRes.raw}`);

    const postLegacy = await CustomRecord.findById(String(legacyLead._id)).lean();
    assert(String(postLegacy?.branchId) === mainBranchId, 'Legacy lead should now belong to Main Branch');

    return `assignedRecords=${assignRes.data.updatedRecords}`;
  });

  // ── TEST 11: Standalone SQL Migration Forward + Rollback + Re-Apply Verification ──
  await runCase(11, 'SQL migration forward, rollback, data preservation & idempotent re-apply test', async () => {
    const migDir = path.join(os.tmpdir(), `inkcrm_phase2_mig_test_${Date.now()}`);
    const pgMig = new PGlite(migDir);
    await pgMig.waitReady;

    try {
      // 1. Seed baseline pre-Phase-2 schema (exact production baseline tables without Phase 2 columns)
      await pgMig.exec(`
        CREATE TABLE organizations (
          id VARCHAR(64) PRIMARY KEY, name VARCHAR(255) NOT NULL, subdomain VARCHAR(100) UNIQUE NOT NULL,
          is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE users (
          id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64) NOT NULL, first_name VARCHAR(100), last_name VARCHAR(100),
          email VARCHAR(255) NOT NULL, password_hash VARCHAR(255) NOT NULL, role_id VARCHAR(64) NOT NULL, is_active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE custom_records (
          id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64) NOT NULL, module_id VARCHAR(64) NOT NULL,
          data JSONB DEFAULT '{}'::jsonb, created_by VARCHAR(64), updated_by VARCHAR(64),
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE activities (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64) NOT NULL, record_id VARCHAR(64) NOT NULL, user_id VARCHAR(64) NOT NULL, type VARCHAR(64) NOT NULL, created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE documents (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64) NOT NULL, name VARCHAR(255) NOT NULL, file_path TEXT NOT NULL, mime_type VARCHAR(255) NOT NULL, size BIGINT NOT NULL, uploaded_by VARCHAR(64) NOT NULL, record_id VARCHAR(64), created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE audit_logs (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64) NOT NULL, user_id VARCHAR(64) NOT NULL, action VARCHAR(255) NOT NULL, resource VARCHAR(255) NOT NULL, resource_id VARCHAR(255), created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE notifications (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64) NOT NULL, user_id VARCHAR(64) NOT NULL, title VARCHAR(255) NOT NULL, message TEXT NOT NULL, type VARCHAR(64) DEFAULT 'info', is_read BOOLEAN DEFAULT FALSE, created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);

        INSERT INTO organizations (id, name, subdomain) VALUES ('org-1', 'Existing Customer', 'cust1');
        INSERT INTO users (id, organization_id, first_name, last_name, email, password_hash, role_id) VALUES ('usr-1', 'org-1', 'Admin', 'One', 'a@c.test', 'hash', 'role-1');
        INSERT INTO custom_records (id, organization_id, module_id, data, created_by) VALUES ('rec-1', 'org-1', 'mod-1', '{"firstName":"VIP"}'::jsonb, 'usr-1');
      `);

      const forwardSqlPath = path.resolve(__dirname, '../../sql/2027-01-01_phase2_multi_branch_foundation.sql');
      const rollbackSqlPath = path.resolve(__dirname, '../../sql/2027-01-01_phase2_multi_branch_foundation_rollback.sql');
      const forwardSql = fs.readFileSync(forwardSqlPath, 'utf8');
      const rollbackSql = fs.readFileSync(rollbackSqlPath, 'utf8');

      // 2. Apply Forward Migration (twice to confirm idempotency)
      await pgMig.exec(forwardSql);
      await pgMig.exec(forwardSql);

      // Verify new objects + preserved existing rows
      const orgRow: any = await pgMig.query(`SELECT id, max_branches, main_admin_user_id FROM organizations WHERE id = 'org-1'`);
      assert(orgRow.rows.length === 1 && Number(orgRow.rows[0].max_branches) === 10 && orgRow.rows[0].main_admin_user_id === null, 'Organization columns mismatch after forward migration');
      const recRow: any = await pgMig.query(`SELECT id, branch_id, data->>'firstName' AS fname FROM custom_records WHERE id = 'rec-1'`);
      assert(recRow.rows.length === 1 && recRow.rows[0].fname === 'VIP' && recRow.rows[0].branch_id === null, 'Existing custom_records row must survive untouched');

      // 3. Apply Rollback Migration
      await pgMig.exec(rollbackSql);

      // Verify branches table removed & existing customer rows 100% intact
      const branchesExists: any = await pgMig.query(`SELECT to_regclass('public.branches') AS tbl`);
      assert(branchesExists.rows[0].tbl === null, 'branches table should be removed after rollback');
      const recAfterRollback: any = await pgMig.query(`SELECT id, data->>'firstName' AS fname FROM custom_records WHERE id = 'rec-1'`);
      assert(recAfterRollback.rows.length === 1 && recAfterRollback.rows[0].fname === 'VIP', 'Existing data must survive rollback intact');

      // 4. Re-apply Forward Migration cleanly
      await pgMig.exec(forwardSql);
      const branchesReapplied: any = await pgMig.query(`SELECT to_regclass('public.branches') AS tbl`);
      assert(branchesReapplied.rows[0].tbl !== null, 'branches table should exist after re-apply');

      return 'Forward(x2 idempotent) -> Rollback (0 data loss) -> Re-apply PASS';
    } finally {
      await pgMig.close();
      try { fs.rmSync(migDir, { recursive: true, force: true }); } catch {}
    }
  });

  // Cleanup
  server.close();
  await disconnectPostgres();
  try { fs.rmSync(TEST_PG_DIR, { recursive: true, force: true }); } catch {}

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log('\n================================================================');
  console.log(`  RESULT: ${passed}/${results.length} PASSED, ${failed} FAILED`);
  console.log('================================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error('Fatal test suite error:', err);
  try { if (server) server.close(); } catch {}
  try { await disconnectPostgres(); } catch {}
  process.exit(1);
});
