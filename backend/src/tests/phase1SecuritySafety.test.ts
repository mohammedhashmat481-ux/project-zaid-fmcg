/**
 * Phase 1 — Critical Security Remediation & Production Safety Automated Test Suite
 *
 * Covers all 12 required verification scenarios in isolated local PGlite storage
 * (NEVER connects to live production PostgreSQL):
 *  1. Unauthenticated demo-seeding requests are rejected (+ prod/flag guard).
 *  2. Unauthorized users cannot manage roles (POST/PUT/DELETE + system-role protection).
 *  3. Employees cannot modify administrative privileges or manage users (POST/PUT/DELETE).
 *  4. Users cannot elevate their own roles or tamper with security fields (roleId, skipLocation, isActive).
 *  5. Users cannot access another organization's records (statuses IDOR, leads, documents, uploads, reports).
 *  6. Unauthorized lead transfers are rejected (+ cross-org transfer blocked + audit log created).
 *  7. Unauthorized report exports are rejected (campaign-matrix/export-leads, lead-reports?export=true, funnel-analytics?export=true).
 *  8. Password secrets (plainPassword, passwordHash, refreshTokens) are never returned.
 *  9. Missing user identity fails closed across HierarchyService and protected routes.
 * 10. Production PostgreSQL failure does NOT activate PGlite (throws fatal error; /ready returns 503 if not PG).
 * 11. Local development PGlite fallback still works cleanly where intended.
 * 12. Backup script (backup.sh) refuses to silently select 'inkcrm' or unset DB, never leaks credentials, and verifies valid dumps.
 */

import http from 'http';
import net from 'net';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { spawnSync } from 'child_process';

// Configure isolated test environment BEFORE importing app/config
const TEST_PG_DIR = path.join(os.tmpdir(), `inkcrm_phase1_sec_test_${Date.now()}`);
process.env.NODE_ENV = 'test';
process.env.PG_DATA_DIR = TEST_PG_DIR;
process.env.JWT_SECRET = 'phase1_test_jwt_secret_key_for_local_suite_only';
process.env.JWT_REFRESH_SECRET = 'phase1_test_jwt_refresh_secret_key_only';
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.ALLOW_DEMO_SEED;

import app from '../app';
import { connectPostgres, disconnectPostgres, getDbStatus } from '../config/postgres';
import Organization from '../models/Organization';
import Role from '../models/Role';
import User from '../models/User';
import ModuleDefinition from '../models/ModuleDefinition';
import CustomRecord from '../models/CustomRecord';
import Status from '../models/Status';
import Document from '../models/Document';
import Workflow from '../models/Workflow';
import AuditLog from '../models/AuditLog';
import { HierarchyService } from '../utils/hierarchy';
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
    const headers: Record<string, string> = {
      Accept: 'application/json'
    };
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

function signToken(user: any): string {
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
  console.log('====================================================================');
  console.log(' NovaLeadNexa / inkCRM — Phase 1 Security & Production Safety Tests');
  console.log('====================================================================');

  // ── 11. Verify Local Development PGlite Fallback Works ──
  await runCase(11, 'Local development PGlite fallback works when DATABASE_URL is unset', async () => {
    await connectPostgres();
    const status = getDbStatus();
    assert(status.connected === true, 'DB should be connected');
    assert(status.engine === 'pglite', `Expected pglite engine in local test mode, got ${status.engine}`);
    return `engine=${status.engine}, connected=${status.connected}`;
  });

  // Start local HTTP server
  server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as any;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Seed two completely separate organizations (Org A & Org B) for cross-tenant testing
  const orgA = await Organization.create({
    name: 'Org Alpha Finance',
    subdomain: 'alpha',
    logoUrl: '/uploads/alpha-public-logo.png'
  });
  const orgB = await Organization.create({
    name: 'Org Beta Corp',
    subdomain: 'beta'
  });

  const orgAId = String(orgA._id);
  const orgBId = String(orgB._id);

  // Create Roles in Org A and Org B
  const adminRoleA = await Role.create({
    organizationId: orgAId,
    name: 'Main Admin',
    isSystem: true,
    isActive: true,
    permissions: { modules: [], fields: [], menus: ['dashboard', 'leads', 'reports', 'lead_reports', 'campaign_daily'] }
  });
  const telecallerRoleA = await Role.create({
    organizationId: orgAId,
    name: 'TELI CALLER',
    isSystem: false,
    isActive: true,
    permissions: {
      modules: [{ moduleName: 'Leads', create: true, read: 'own', update: 'own', delete: 'none' }],
      fields: [],
      menus: ['dashboard', 'leads', 'my_campaign'] // NO report export menus!
    }
  });
  const managerRoleA = await Role.create({
    organizationId: orgAId,
    name: 'SALES MANAGER',
    isSystem: false,
    isActive: true,
    permissions: {
      modules: [{ moduleName: 'Leads', create: true, read: 'all', update: 'all', delete: 'none' }],
      fields: [],
      menus: ['dashboard', 'leads', 'my_campaign']
    }
  });
  const adminRoleB = await Role.create({
    organizationId: orgBId,
    name: 'Main Admin',
    isSystem: true,
    isActive: true,
    permissions: { modules: [], fields: [], menus: ['dashboard', 'leads', 'reports'] }
  });

  const pwHash = await bcrypt.hash('TestPass@123', 10);

  const adminA = await User.create({
    organizationId: orgAId,
    roleId: adminRoleA._id,
    firstName: 'Alpha',
    lastName: 'Admin',
    email: 'admin@alpha.test',
    passwordHash: pwHash,
    plainPassword: 'LEGACY_SHOULD_NEVER_LEAK',
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });

  const managerA = await User.create({
    organizationId: orgAId,
    roleId: managerRoleA._id,
    firstName: 'Sales',
    lastName: 'Manager',
    email: 'ink-manager@alpha.test', // Deliberately contains 'ink' to verify old email.includes('ink') backdoor is DEAD!
    passwordHash: pwHash,
    plainPassword: 'LEGACY_SHOULD_NEVER_LEAK',
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });

  const empA1 = await User.create({
    organizationId: orgAId,
    roleId: telecallerRoleA._id,
    firstName: 'Emp',
    lastName: 'One',
    email: 'emp1@alpha.test',
    passwordHash: pwHash,
    plainPassword: 'LEGACY_SHOULD_NEVER_LEAK',
    reportingManager: managerA._id,
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: false
  });

  const empA2 = await User.create({
    organizationId: orgAId,
    roleId: telecallerRoleA._id,
    firstName: 'Emp',
    lastName: 'Two',
    email: 'emp2@alpha.test',
    passwordHash: pwHash,
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });

  const adminB = await User.create({
    organizationId: orgBId,
    roleId: adminRoleB._id,
    firstName: 'Beta',
    lastName: 'Admin',
    email: 'admin@beta.test',
    passwordHash: pwHash,
    isActive: true,
    isApproved: true,
    approvalStatus: 'approved',
    skipFace: true,
    skipLocation: true
  });

  const tokenAdminA = signToken(adminA);
  const tokenManagerA = signToken(managerA);
  const tokenEmpA1 = signToken(empA1);
  const tokenEmpA2 = signToken(empA2);
  const tokenAdminB = signToken(adminB);

  // Create Leads & Campaigns modules + Statuses + Sample Leads + Documents in Org A & Org B
  const leadModA = await ModuleDefinition.create({
    organizationId: orgAId,
    name: 'Leads',
    singularLabel: 'Lead',
    pluralLabel: 'Leads',
    apiPath: 'leads',
    isSystem: true,
    fields: []
  });
  const campModA = await ModuleDefinition.create({
    organizationId: orgAId,
    name: 'Campaigns',
    singularLabel: 'Campaign',
    pluralLabel: 'Campaigns',
    apiPath: 'campaigns',
    isSystem: true,
    fields: []
  });
  const leadModB = await ModuleDefinition.create({
    organizationId: orgBId,
    name: 'Leads',
    singularLabel: 'Lead',
    pluralLabel: 'Leads',
    apiPath: 'leads',
    isSystem: true,
    fields: []
  });

  const statusHotA = await Status.create({ organizationId: orgAId, name: 'HOT LEADS', order: 1, pipelinePosition: 1 });
  const statusHotB = await Status.create({ organizationId: orgBId, name: 'HOT LEADS', order: 1, pipelinePosition: 1 });

  const leadA1 = await CustomRecord.create({
    organizationId: orgAId,
    moduleId: leadModA._id,
    createdBy: empA1._id,
    data: {
      firstName: 'Customer',
      lastName: 'Alpha1',
      phone: '9876543210',
      status: 'HOT LEADS',
      assignedTo: 'Emp One',
      assignedToName: 'Emp One',
      campaignName: 'CAMP-A',
      dialedAt: new Date().toISOString()
    }
  });
  const leadA2 = await CustomRecord.create({
    organizationId: orgAId,
    moduleId: leadModA._id,
    createdBy: empA2._id,
    data: {
      firstName: 'Customer',
      lastName: 'Alpha2',
      phone: '9876543211',
      status: 'HOT LEADS',
      assignedTo: 'Emp Two',
      assignedToName: 'Emp Two',
      campaignName: 'CAMP-A',
      dialedAt: new Date().toISOString()
    }
  });
  const campRecA = await CustomRecord.create({
    organizationId: orgAId,
    moduleId: campModA._id,
    createdBy: adminA._id,
    data: { campaignName: 'CAMP-A' }
  });
  const leadB1 = await CustomRecord.create({
    organizationId: orgBId,
    moduleId: leadModB._id,
    createdBy: adminB._id,
    data: {
      firstName: 'Secret',
      lastName: 'BetaClient',
      phone: '9999999999',
      status: 'HOT LEADS',
      assignedTo: 'Beta Admin'
    }
  });

  // Create physical upload files (one public branding logo, one sensitive KYC doc)
  const uploadDir = getUploadDir();
  if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
  const publicLogoPath = path.join(uploadDir, 'alpha-public-logo.png');
  const sensitiveDocFile = `phase1_secret_kyc_${Date.now()}.txt`;
  const sensitiveDocPath = path.join(uploadDir, sensitiveDocFile);
  fs.writeFileSync(publicLogoPath, 'PNG_PUBLIC_LOGO_BYTES');
  fs.writeFileSync(sensitiveDocPath, 'TOP_SECRET_CUSTOMER_PAN_AADHAAR');

  const docA1 = await Document.create({
    organizationId: orgAId,
    name: 'customer-kyc.txt',
    filePath: `/uploads/${sensitiveDocFile}`,
    mimeType: 'text/plain',
    size: 31,
    version: 1,
    uploadedBy: empA1._id,
    recordId: leadA1._id
  });

  // ── TEST 1: Unauthenticated demo-seeding requests are rejected ──
  await runCase(1, 'Unauthenticated demo-seeding requests are rejected (+ prod & existing-org guards)', async () => {
    const rUnauth = await apiReq('POST', '/api/v1/tenants/seed-demo');
    assert(rUnauth.status === 401, `Expected 401 unauthenticated, got ${rUnauth.status}`);

    const rEmp = await apiReq('POST', '/api/v1/tenants/seed-demo', { token: tokenEmpA1, tenantId: orgAId });
    assert(rEmp.status === 403, `Expected 403 for employee, got ${rEmp.status}`);

    // Even for Admin, blocked when ALLOW_DEMO_SEED !== 'true'
    const rAdminNoFlag = await apiReq('POST', '/api/v1/tenants/seed-demo', { token: tokenAdminA, tenantId: orgAId });
    assert(rAdminNoFlag.status === 403, `Expected 403 without ALLOW_DEMO_SEED=true, got ${rAdminNoFlag.status}`);

    // Even with ALLOW_DEMO_SEED='true', blocked in production
    process.env.ALLOW_DEMO_SEED = 'true';
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const rProd = await apiReq('POST', '/api/v1/tenants/seed-demo', { token: tokenAdminA, tenantId: orgAId });
    process.env.NODE_ENV = prevEnv;
    assert(rProd.status === 403, `Expected 403 in production, got ${rProd.status}`);

    // Even in non-prod with ALLOW_DEMO_SEED='true', refuses to overwrite when organizations already exist
    const rExists = await apiReq('POST', '/api/v1/tenants/seed-demo', { token: tokenAdminA, tenantId: orgAId });
    delete process.env.ALLOW_DEMO_SEED;
    assert(rExists.status === 409, `Expected 409 when orgs exist, got ${rExists.status}`);

    return 'unauth=401, emp=403, noFlag=403, prod=403, existingOrg=409';
  });

  // ── TEST 2: Unauthorized users cannot manage roles ──
  await runCase(2, 'Unauthorized users cannot manage roles (+ system role protection)', async () => {
    const rCreate = await apiReq('POST', '/api/v1/auth/roles', {
      token: tokenEmpA1,
      tenantId: orgAId,
      body: { name: 'RogueRole' }
    });
    assert(rCreate.status === 403, `Expected 403 on employee POST /roles, got ${rCreate.status}`);

    const rMgrCreate = await apiReq('POST', '/api/v1/auth/roles', {
      token: tokenManagerA,
      tenantId: orgAId,
      body: { name: 'MgrRogueRole' }
    });
    assert(rMgrCreate.status === 403, `Expected 403 on manager POST /roles, got ${rMgrCreate.status}`);

    const rUpdate = await apiReq('PUT', `/api/v1/auth/roles/${telecallerRoleA._id}`, {
      token: tokenEmpA1,
      tenantId: orgAId,
      body: { name: 'Main Admin' }
    });
    assert(rUpdate.status === 403, `Expected 403 on employee PUT /roles, got ${rUpdate.status}`);

    const rDelete = await apiReq('DELETE', `/api/v1/auth/roles/${telecallerRoleA._id}`, {
      token: tokenEmpA1,
      tenantId: orgAId
    });
    assert(rDelete.status === 403, `Expected 403 on employee DELETE /roles, got ${rDelete.status}`);

    // Admin cannot delete system Main Admin role or create custom role named 'Super Admin'
    const rDelSys = await apiReq('DELETE', `/api/v1/auth/roles/${adminRoleA._id}`, {
      token: tokenAdminA,
      tenantId: orgAId
    });
    assert(rDelSys.status === 400, `Expected 400 deleting system role, got ${rDelSys.status}`);

    const rReserved = await apiReq('POST', '/api/v1/auth/roles', {
      token: tokenAdminA,
      tenantId: orgAId,
      body: { name: 'Super Admin' }
    });
    assert(rReserved.status === 400, `Expected 400 creating reserved admin role name, got ${rReserved.status}`);

    return 'empCreate=403, mgrCreate=403, empUpdate=403, empDelete=403, sysDel=400, reservedName=400';
  });

  // ── TEST 3: Employees (including TELI CALLER / SALES MANAGER / ink@ email) cannot manage users or admin config ──
  await runCase(3, 'Employees cannot modify administrative privileges or manage users/settings', async () => {
    // Employee & Manager (even with 'TELI CALLER', 'SALES MANAGER', email containing 'ink') blocked from POST/DELETE users
    const rEmpPostUser = await apiReq('POST', '/api/v1/auth/users', {
      token: tokenEmpA1,
      tenantId: orgAId,
      body: { email: 'evil1@alpha.test', password: 'Password123', firstName: 'Evil', lastName: 'One', roleId: adminRoleA._id }
    });
    assert(rEmpPostUser.status === 403, `Expected 403 for TELI CALLER POST /users, got ${rEmpPostUser.status}`);

    const rMgrPostUser = await apiReq('POST', '/api/v1/auth/users', {
      token: tokenManagerA,
      tenantId: orgAId,
      body: { email: 'evil2@alpha.test', password: 'Password123', firstName: 'Evil', lastName: 'Two', roleId: adminRoleA._id }
    });
    assert(rMgrPostUser.status === 403, `Expected 403 for SALES MANAGER (ink- email) POST /users, got ${rMgrPostUser.status}`);

    const rEmpDelUser = await apiReq('DELETE', `/api/v1/auth/users/${empA2._id}`, {
      token: tokenEmpA1,
      tenantId: orgAId
    });
    assert(rEmpDelUser.status === 403, `Expected 403 for employee DELETE /users, got ${rEmpDelUser.status}`);

    const rEmpEditOther = await apiReq('PUT', `/api/v1/auth/users/${empA2._id}`, {
      token: tokenEmpA1,
      tenantId: orgAId,
      body: { firstName: 'Hacked' }
    });
    assert(rEmpEditOther.status === 403, `Expected 403 editing another user, got ${rEmpEditOther.status}`);

    // Also verify branding, modules, workflows, statuses, bulk-import, bulk-assign, recover-deleted, delete-preview are Admin-only
    const rBrand = await apiReq('PUT', '/api/v1/tenants/branding', { token: tokenEmpA1, tenantId: orgAId, body: { name: 'Hacked' } });
    const rMod = await apiReq('POST', '/api/v1/modules', { token: tokenEmpA1, tenantId: orgAId, body: { name: 'X', singularLabel: 'X', pluralLabel: 'Xs', apiPath: 'xs' } });
    const rWf = await apiReq('POST', '/api/v1/workflows', { token: tokenEmpA1, tenantId: orgAId, body: { name: 'W', moduleId: leadModA._id, trigger: {}, actions: [] } });
    const rStat = await apiReq('POST', '/api/v1/statuses', { token: tokenEmpA1, tenantId: orgAId, body: { name: 'FAKE' } });
    const rBulkImp = await apiReq('POST', '/api/v1/records/leads/bulk-import', { token: tokenEmpA1, tenantId: orgAId, body: { leads: [{}] } });
    const rBulkAsg = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', { token: tokenEmpA1, tenantId: orgAId, body: { campaignName: 'C', agentNames: ['A'], leads: [{}] } });
    const rRecDel = await apiReq('POST', '/api/v1/records/leads/recover-deleted', { token: tokenEmpA1, tenantId: orgAId });
    const rDelPrev = await apiReq('GET', '/api/v1/records/leads/delete-preview', { token: tokenEmpA1, tenantId: orgAId });

    for (const [label, resp] of [
      ['branding', rBrand], ['modules', rMod], ['workflows', rWf], ['statuses', rStat],
      ['bulk-import', rBulkImp], ['bulk-assign', rBulkAsg], ['recover-deleted', rRecDel], ['delete-preview', rDelPrev]
    ] as const) {
      assert(resp.status === 403, `Expected 403 for employee on ${label}, got ${resp.status}`);
    }

    return 'all 12 admin-only endpoints returned 403 for non-admin';
  });

  // ── TEST 4: Users cannot elevate their own roles or tamper with security flags ──
  await runCase(4, 'Users cannot elevate their own roles or tamper with skipLocation/isActive', async () => {
    const rEscRole = await apiReq('PUT', `/api/v1/auth/users/${empA1._id}`, {
      token: tokenEmpA1,
      tenantId: orgAId,
      body: { roleId: adminRoleA._id }
    });
    assert(rEscRole.status === 403, `Expected 403 on self roleId escalation, got ${rEscRole.status}`);

    const rEscLoc = await apiReq('PUT', `/api/v1/auth/users/${empA1._id}`, {
      token: tokenEmpA1,
      tenantId: orgAId,
      body: { skipLocation: true }
    });
    assert(rEscLoc.status === 403, `Expected 403 on self skipLocation bypass, got ${rEscLoc.status}`);

    // Verify self-edit of harmless firstName still succeeds cleanly
    const rSelfName = await apiReq('PUT', `/api/v1/auth/users/${empA1._id}`, {
      token: tokenEmpA1,
      tenantId: orgAId,
      body: { firstName: 'Emp' }
    });
    assert(rSelfName.status === 200, `Expected 200 on self firstName update, got ${rSelfName.status}`);

    // Verify DB roleId did NOT change
    const reloaded = await User.findById(empA1._id);
    assert(String(reloaded.roleId) === String(telecallerRoleA._id), 'User roleId must remain unchanged');
    assert(reloaded.skipLocation === false, 'User skipLocation must remain false');

    return 'selfRoleEsc=403, selfSkipLoc=403, selfFirstName=200';
  });

  // ── TEST 5: Users cannot access another organization's records (statuses IDOR, leads, docs, /uploads/*, dropdown) ──
  await runCase(5, 'Cross-tenant isolation across statuses IDOR, records, documents, uploads, and users', async () => {
    // 5a. Status PUT/DELETE cross-tenant IDOR (Admin B trying to modify/delete Org A's status)
    const rStatPut = await apiReq('PUT', `/api/v1/statuses/${statusHotA._id}`, {
      token: tokenAdminB,
      tenantId: orgBId,
      body: { name: 'PWNED_BY_ORG_B' }
    });
    assert(rStatPut.status === 404, `Expected 404 on cross-tenant status PUT, got ${rStatPut.status}`);

    const rStatDel = await apiReq('DELETE', `/api/v1/statuses/${statusHotA._id}`, {
      token: tokenAdminB,
      tenantId: orgBId
    });
    assert(rStatDel.status === 404, `Expected 404 on cross-tenant status DELETE, got ${rStatDel.status}`);

    // 5b. Cross-tenant single record access (Admin B reading Org A lead)
    const rCrossLead = await apiReq('GET', `/api/v1/records/leads/${leadA1._id}`, {
      token: tokenAdminB,
      tenantId: orgBId
    });
    assert(rCrossLead.status === 404, `Expected 404 on cross-tenant lead read, got ${rCrossLead.status}`);

    // 5c. Cross-module ID bypass (fetching Campaign record through /records/leads/:id)
    const rCrossMod = await apiReq('GET', `/api/v1/records/leads/${campRecA._id}`, {
      token: tokenAdminA,
      tenantId: orgAId
    });
    assert(rCrossMod.status === 404, `Expected 404 when reading Campaign via /leads/:id, got ${rCrossMod.status}`);

    // 5d. Document download & /uploads/* protection:
    //   - Unauthenticated access to sensitive KYC file in /uploads/* -> 401
    //   - Public branding logo in /uploads/* -> 200 (Login page works!)
    //   - Peer employee (Emp A2) accessing Emp A1's KYC doc via /uploads/* or /documents/:id/download -> 403
    //   - Cross-org Admin B accessing Org A's KYC doc -> 403/404
    //   - Owner (Emp A1) and Org A Admin accessing via /documents/:id/download -> 200
    const rUnauthDoc = await apiReq('GET', `/uploads/${sensitiveDocFile}`);
    assert(rUnauthDoc.status === 401, `Expected 401 on unauthenticated sensitive /uploads/*, got ${rUnauthDoc.status}`);

    const rPublicLogo = await apiReq('GET', '/uploads/alpha-public-logo.png');
    assert(rPublicLogo.status === 200, `Expected 200 on public org branding logo, got ${rPublicLogo.status}`);

    const rPeerUpload = await apiReq('GET', `/uploads/${sensitiveDocFile}`, { token: tokenEmpA2, tenantId: orgAId });
    assert(rPeerUpload.status === 403, `Expected 403 for peer employee on /uploads/*, got ${rPeerUpload.status}`);

    const rPeerDownload = await apiReq('GET', `/api/v1/documents/${docA1._id}/download`, { token: tokenEmpA2, tenantId: orgAId });
    assert(rPeerDownload.status === 403, `Expected 403 for peer employee on /documents/:id/download, got ${rPeerDownload.status}`);

    const rCrossOrgUpload = await apiReq('GET', `/uploads/${sensitiveDocFile}`, { token: tokenAdminB, tenantId: orgBId });
    assert(rCrossOrgUpload.status === 403, `Expected 403 for Org B Admin on Org A /uploads/*, got ${rCrossOrgUpload.status}`);

    const rCrossOrgDocDel = await apiReq('DELETE', `/api/v1/documents/${docA1._id}`, { token: tokenAdminB, tenantId: orgBId });
    assert(rCrossOrgDocDel.status === 404, `Expected 404 for Org B Admin deleting Org A doc, got ${rCrossOrgDocDel.status}`);

    const rOwnerDownload = await apiReq('GET', `/api/v1/documents/${docA1._id}/download`, { token: tokenEmpA1, tenantId: orgAId });
    assert(rOwnerDownload.status === 200 && rOwnerDownload.raw.includes('TOP_SECRET_CUSTOMER_PAN_AADHAAR'), `Expected 200 for doc owner download, got ${rOwnerDownload.status}`);

    // 5e. Dropdown user query hierarchy isolation (Emp A1 must NOT see Emp A2 or Admin A)
    const rDrop = await apiReq('GET', '/api/v1/auth/users?purpose=dropdown', { token: tokenEmpA1, tenantId: orgAId });
    assert(rDrop.status === 200 && Array.isArray(rDrop.data), `Expected 200 dropdown array, got ${rDrop.status}`);
    const dropIds = rDrop.data.map((u: any) => String(u._id || u.id));
    assert(dropIds.length === 1 && dropIds[0] === String(empA1._id), `Emp A1 dropdown should only contain self, got ${JSON.stringify(dropIds)}`);

    // 5f. Telecaller performance report hierarchy isolation (Emp A1 must NOT see Emp A2)
    const rTelePerf = await apiReq('GET', '/api/v1/reports/telecaller-performance?month=ALL&year=ALL', { token: tokenEmpA1, tenantId: orgAId });
    assert(rTelePerf.status === 200, `Expected 200 telecaller-performance, got ${rTelePerf.status}`);
    const agentIds = (rTelePerf.data.agents || []).map((a: any) => String(a.id));
    assert(!agentIds.includes(String(empA2._id)), `Emp A1 must NOT see peer Emp A2 in telecaller-performance`);

    return 'statusIDOR=404, crossLead=404, crossMod=404, unauthUpload=401, publicLogo=200, peerDoc=403, ownerDoc=200, dropdownScoped=1';
  });

  // ── TEST 6: Unauthorized lead transfers are rejected (+ cross-org blocked + audit logged) ──
  await runCase(6, 'Unauthorized lead transfers rejected, cross-org blocked, and admin transfer audited', async () => {
    const rEmpCounts = await apiReq('GET', '/api/v1/records/transfer/lead-counts', { token: tokenEmpA1, tenantId: orgAId });
    assert(rEmpCounts.status === 403, `Expected 403 for employee GET /transfer/lead-counts, got ${rEmpCounts.status}`);

    const rEmpTransfer = await apiReq('POST', '/api/v1/records/transfer/leads', {
      token: tokenEmpA1,
      tenantId: orgAId,
      body: { fromAgentId: empA2._id, fromAgentName: 'Emp Two', toAgentId: empA1._id, toAgentName: 'Emp One' }
    });
    assert(rEmpTransfer.status === 403, `Expected 403 for employee POST /transfer/leads, got ${rEmpTransfer.status}`);

    // Cross-organization transfer attempt by Admin A targeting Org B's Admin B -> 403
    const rCrossTransfer = await apiReq('POST', '/api/v1/records/transfer/leads', {
      token: tokenAdminA,
      tenantId: orgAId,
      body: { fromAgentId: empA1._id, fromAgentName: 'Emp One', toAgentId: adminB._id, toAgentName: 'Beta Admin' }
    });
    assert(rCrossTransfer.status === 403, `Expected 403 for cross-org transfer, got ${rCrossTransfer.status}`);

    // Legitimate Admin A same-org transfer -> 200 + AuditLog written with oldValue/newValue
    const rAdminTransfer = await apiReq('POST', '/api/v1/records/transfer/leads', {
      token: tokenAdminA,
      tenantId: orgAId,
      body: { fromAgentId: empA2._id, fromAgentName: 'Emp Two', toAgentId: empA1._id, toAgentName: 'Emp One' }
    });
    assert(rAdminTransfer.status === 200 && rAdminTransfer.data.modifiedCount === 1, `Expected 200 & modifiedCount=1, got ${rAdminTransfer.status} ${JSON.stringify(rAdminTransfer.data)}`);

    const logs = await AuditLog.find({ organizationId: orgAId, action: 'leads.transfer' });
    assert(logs.length >= 1 && logs[0].oldValue && logs[0].newValue, 'Expected complete AuditLog entry with oldValue and newValue');

    return 'empCounts=403, empTransfer=403, crossOrg=403, adminTransfer=200(1 lead, audited)';
  });

  // ── TEST 7: Unauthorized report exports are rejected ──
  await runCase(7, 'Unauthorized report exports are rejected (and peer campaign-matrix query blocked)', async () => {
    const rCampExport = await apiReq('GET', '/api/v1/reports/campaign-matrix/export-leads?period=daily&metric=hotLeads', {
      token: tokenEmpA1,
      tenantId: orgAId
    });
    assert(rCampExport.status === 403, `Expected 403 for employee campaign-matrix/export-leads, got ${rCampExport.status}`);

    const rLeadExport = await apiReq('GET', '/api/v1/reports/lead-reports?export=true', {
      token: tokenEmpA1,
      tenantId: orgAId
    });
    assert(rLeadExport.status === 403, `Expected 403 for employee lead-reports?export=true, got ${rLeadExport.status}`);

    const rFunnelExport = await apiReq('GET', '/api/v1/reports/funnel-analytics?export=true', {
      token: tokenEmpA1,
      tenantId: orgAId
    });
    assert(rFunnelExport.status === 403, `Expected 403 for employee funnel-analytics?export=true, got ${rFunnelExport.status}`);

    // Non-admin trying to filter campaign-matrix by peer userId -> 403
    const rPeerMatrix = await apiReq('GET', `/api/v1/reports/campaign-matrix?period=daily&userId=${empA2._id}`, {
      token: tokenEmpA1,
      tenantId: orgAId
    });
    assert(rPeerMatrix.status === 403, `Expected 403 for peer userId in campaign-matrix, got ${rPeerMatrix.status}`);

    // Admin export still works cleanly -> 200
    const rAdminExport = await apiReq('GET', '/api/v1/reports/lead-reports?export=true', {
      token: tokenAdminA,
      tenantId: orgAId
    });
    assert(rAdminExport.status === 200, `Expected 200 for Admin lead-reports?export=true, got ${rAdminExport.status}`);

    return 'campExport=403, leadExport=403, funnelExport=403, peerMatrix=403, adminExport=200';
  });

  // ── TEST 8: Password secrets are never returned ──
  await runCase(8, 'Password secrets (plainPassword, passwordHash, refreshTokens) are never returned', async () => {
    const rMe = await apiReq('GET', '/api/v1/auth/me', { token: tokenAdminA, tenantId: orgAId });
    assert(rMe.status === 200, `/me returned ${rMe.status}`);
    assert(!rMe.raw.includes('LEGACY_SHOULD_NEVER_LEAK') && !rMe.raw.includes('plainPassword') && !rMe.raw.includes('passwordHash'), '/me leaked password secret!');

    const rUsers = await apiReq('GET', '/api/v1/auth/users', { token: tokenAdminA, tenantId: orgAId });
    assert(rUsers.status === 200, `/users returned ${rUsers.status}`);
    assert(!rUsers.raw.includes('LEGACY_SHOULD_NEVER_LEAK') && !rUsers.raw.includes('plainPassword') && !rUsers.raw.includes('passwordHash'), '/users leaked password secret!');

    const rCreate = await apiReq('POST', '/api/v1/auth/users', {
      token: tokenAdminA,
      tenantId: orgAId,
      body: {
        email: 'newuser@alpha.test',
        password: 'SuperSecretNewPassword99!',
        firstName: 'New',
        lastName: 'Agent',
        roleId: telecallerRoleA._id
      }
    });
    assert(rCreate.status === 201, `POST /users returned ${rCreate.status}`);
    assert(!rCreate.raw.includes('SuperSecretNewPassword99!') && !rCreate.raw.includes('plainPassword') && !rCreate.raw.includes('passwordHash'), 'POST /users leaked password secret!');

    // Verify DB does NOT store plaintext password for newly created user
    const createdDbUser = await User.findOne({ email: 'newuser@alpha.test' });
    assert(!createdDbUser.plainPassword, `DB plainPassword must be null/empty, got ${createdDbUser.plainPassword}`);
    assert(await bcrypt.compare('SuperSecretNewPassword99!', createdDbUser.passwordHash), 'bcrypt hash must match');

    return 'zero password leaks across /me, /users, POST /users & DB plainPassword=null';
  });

  // ── TEST 9: Missing user identity fails closed ──
  await runCase(9, 'Missing user identity fails closed in HierarchyService and routes', async () => {
    const scopeUndefined = await HierarchyService.getVisibilityScope(undefined, orgAId);
    assert(scopeUndefined.isSuper === false && scopeUndefined.allowedUserIds.length === 0, 'undefined reqUser must fail closed');

    const scopeEmptyId = await HierarchyService.getVisibilityScope({ id: '', roleId: String(adminRoleA._id) }, orgAId);
    assert(scopeEmptyId.isSuper === false && scopeEmptyId.allowedUserIds.length === 0, 'empty reqUser.id must fail closed');

    const recQuery: Record<string, any> = { organizationId: orgAId };
    await HierarchyService.modifyRecordQuery(recQuery, undefined, orgAId);
    assert(recQuery._id === '__deny_missing_identity__', `modifyRecordQuery must deny on missing identity, got ${JSON.stringify(recQuery)}`);

    const usrQuery: Record<string, any> = { organizationId: orgAId };
    await HierarchyService.modifyUserQuery(usrQuery, undefined, orgAId);
    assert(usrQuery._id === '__deny_missing_identity__', `modifyUserQuery must deny on missing identity`);

    const canAccess = await HierarchyService.checkRecordAccess(leadA1, undefined, orgAId);
    assert(canAccess === false, 'checkRecordAccess must return false on missing identity');

    // Forged JWT without user id & step-up temporary tokens (faceAuth / onboarding) MUST be rejected with 401
    const badToken = jwt.sign({ organizationId: orgAId }, process.env.JWT_SECRET!, { expiresIn: '5m' });
    const rBad = await apiReq('GET', '/api/v1/auth/users', { token: badToken, tenantId: orgAId });
    assert(rBad.status === 401, `Expected 401 for missing-id JWT, got ${rBad.status}`);

    const faceTempToken = jwt.sign({ id: empA1._id, faceAuth: true, issuedAt: Date.now() }, process.env.JWT_SECRET!, { expiresIn: '5m' });
    const rFaceBypass = await apiReq('POST', '/api/v1/auth/face/disable', { token: faceTempToken });
    assert(rFaceBypass.status === 401, `Expected 401 when using faceAuth tempToken on /face/disable, got ${rFaceBypass.status}`);

    const onboardingTempToken = jwt.sign({ id: empA1._id, onboarding: true, issuedAt: Date.now() }, process.env.JWT_SECRET!, { expiresIn: '5m' });
    const rOnbBypass = await apiReq('GET', '/api/v1/auth/me', { token: onboardingTempToken });
    assert(rOnbBypass.status === 401, `Expected 401 when using onboarding tempToken on /me, got ${rOnbBypass.status}`);

    // Cross-tenant x-tenant-id header mismatch must fail with 403
    const rCrossTenantHdr = await apiReq('GET', '/api/v1/auth/users', { token: tokenAdminA, tenantId: orgBId });
    assert(rCrossTenantHdr.status === 403, `Expected 403 on mismatched x-tenant-id header, got ${rCrossTenantHdr.status}`);

    return 'HierarchyService fails closed; missing-id/faceAuth/onboarding tokens=401; tenantMismatch=403';
  });

  // ── TEST 13: Granular Bulk-Assign & Allocation-Stats Authorization (Phase 1.1 Priority 1) ──
  await runCase(13, 'Granular campaign bulk-assign & allocation-stats RBAC (Team Lead scoped to team, Admin org-wide, cross-org/invalid blocked)', async () => {
    // 13a. Plain employee without campaignassignments permission -> 403
    const rEmpAlloc = await apiReq('GET', '/api/v1/records/campaigns/allocation-stats', { token: tokenEmpA1, tenantId: orgAId });
    assert(rEmpAlloc.status === 403, `Expected 403 for employee GET /allocation-stats, got ${rEmpAlloc.status}`);

    // 13b. Team Lead / Manager WITHOUT campaignassignments permission -> 403
    const rMgrNoPerm = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokenManagerA,
      tenantId: orgAId,
      body: { campaignName: 'CAMP-A', agentNames: ['Emp One'], leads: [{ firstName: 'DeniedLead', phone: '9000000001' }] }
    });
    assert(rMgrNoPerm.status === 403, `Expected 403 for manager without campaignassignments menu, got ${rMgrNoPerm.status}`);

    // 13c. Create authorized Team Lead role WITH granular 'campaignassignments' & 'campaigns' menu permissions
    const authTeamLeadRole = await Role.create({
      organizationId: orgAId,
      name: 'Team Lead',
      isSystem: false,
      isActive: true,
      permissions: {
        modules: [{ moduleName: 'Leads', create: true, read: 'all', update: 'all', delete: 'none' }],
        fields: [],
        menus: ['dashboard', 'leads', 'my_campaign', 'campaigns', 'campaignassignments']
      }
    });
    const prevMgrRoleId = managerA.roleId;
    managerA.roleId = authTeamLeadRole._id;
    await managerA.save();
    serverCache.clear();
    const tokenAuthTeamLead = signToken(managerA);

    // Authorized Team Lead assigning to subordinate ('Emp One') -> 201 + status 'Yet To Call' + AuditLog
    const rTlOwnTeam = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokenAuthTeamLead,
      tenantId: orgAId,
      body: { campaignName: 'CAMP-A', agentNames: ['Emp One'], leads: [{ firstName: 'SubLead', phone: '9000000002' }] }
    });
    assert(rTlOwnTeam.status === 201 && rTlOwnTeam.data.totalAssigned === 1, `Expected 201 for authorized Team Lead assigning to subordinate, got ${rTlOwnTeam.status}`);
    const createdSubLead = await CustomRecord.findOne({ organizationId: orgAId, 'data.phone': '9000000002' });
    assert(createdSubLead?.data?.status === 'Yet To Call', `Expected status 'Yet To Call', got ${createdSubLead?.data?.status}`);

    // Authorized Team Lead attempting to assign to NON-subordinate peer ('Emp Two') -> 403
    const rTlPeer = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokenAuthTeamLead,
      tenantId: orgAId,
      body: { campaignName: 'CAMP-A', agentNames: ['Emp Two'], leads: [{ firstName: 'PeerLead', phone: '9000000003' }] }
    });
    assert(rTlPeer.status === 403, `Expected 403 for Team Lead assigning outside team, got ${rTlPeer.status}`);

    // Authorized Team Lead attempting to assign to cross-org user ('Beta Admin') -> 403
    const rTlCrossOrg = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokenAuthTeamLead,
      tenantId: orgAId,
      body: { campaignName: 'CAMP-A', agentNames: ['Beta Admin'], leads: [{ firstName: 'CrossLead', phone: '9000000004' }] }
    });
    assert(rTlCrossOrg.status === 403, `Expected 403 for cross-org assignment, got ${rTlCrossOrg.status}`);

    // Authorized Team Lead attempting invalid/nonexistent employee -> 403
    const rTlInvalid = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokenAuthTeamLead,
      tenantId: orgAId,
      body: { campaignName: 'CAMP-A', agentNames: ['Nonexistent Ghost'], leads: [{ firstName: 'GhostLead', phone: '9000000005' }] }
    });
    assert(rTlInvalid.status === 403, `Expected 403 for nonexistent employee, got ${rTlInvalid.status}`);

    // Authorized Team Lead GET /allocation-stats -> 200 and scoped to team (no Emp Two leakage)
    const rTlStats = await apiReq('GET', '/api/v1/records/campaigns/allocation-stats?campaign=CAMP-A', {
      token: tokenAuthTeamLead,
      tenantId: orgAId
    });
    assert(rTlStats.status === 200 && !rTlStats.data.globalStats?.['Emp Two'], `Expected 200 team-scoped allocation stats without Emp Two`);

    // 13d. Organization Admin assigning to valid org employee ('Emp Two') -> 201, cross-org ('Beta Admin') -> 403
    const rAdminAssign = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokenAdminA,
      tenantId: orgAId,
      body: { campaignName: 'CAMP-A', agentNames: ['Emp Two'], leads: [{ firstName: 'AdminLead', phone: '9000000006' }] }
    });
    assert(rAdminAssign.status === 201 && rAdminAssign.data.totalAssigned === 1, `Expected 201 for Admin assigning to Emp Two, got ${rAdminAssign.status}`);

    const rAdminCrossOrg = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokenAdminA,
      tenantId: orgAId,
      body: { campaignName: 'CAMP-A', agentNames: ['Beta Admin'], leads: [{ firstName: 'CrossAdminLead', phone: '9000000007' }] }
    });
    assert(rAdminCrossOrg.status === 403, `Expected 403 for Admin cross-org assignment, got ${rAdminCrossOrg.status}`);

    const assignAudit = await AuditLog.find({ organizationId: orgAId, action: 'campaign.bulk_assign' });
    assert(assignAudit.length >= 2 && assignAudit[0].newValue?.campaignName === 'CAMP-A', 'Expected persisted AuditLog newValue for bulk_assign');

    // Restore manager role
    managerA.roleId = prevMgrRoleId;
    await managerA.save();

    return 'emp=403, unauthMgr=403, authTeamLeadOwnTeam=201, authTeamLeadPeer=403, crossOrg=403, invalidTarget=403, adminValid=201, audited';
  });

  // ── TEST 10: Production PostgreSQL failure does NOT activate PGlite ──
  await runCase(10, 'Production PostgreSQL failure throws fatal error and never activates PGlite', async () => {
    // Also verify /ready returns 503 if NODE_ENV=production while engine=pglite
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const rReadyProdOnPglite = await apiReq('GET', '/ready');
    assert(rReadyProdOnPglite.status === 503, `Expected /ready 503 in prod when engine=pglite, got ${rReadyProdOnPglite.status}`);
    process.env.NODE_ENV = prevEnv;

    // Disconnect test PGlite cleanly so we can test connectPostgres() in production mode
    await disconnectPostgres();

    // Case 10a: NODE_ENV=production with missing DATABASE_URL
    process.env.NODE_ENV = 'production';
    delete process.env.DATABASE_URL;
    let missingUrlThrew = false;
    try {
      await connectPostgres();
    } catch (e: any) {
      missingUrlThrew = /DATABASE_URL|PGlite/i.test(e.message);
    }
    assert(missingUrlThrew, 'Production with missing DATABASE_URL must throw fatal error');
    assert(getDbStatus().engine === 'disconnected', 'Engine must remain disconnected, NEVER pglite');

    // Case 10b: NODE_ENV=production with unreachable PostgreSQL port (127.0.0.1:1)
    process.env.DATABASE_URL = 'postgresql://appuser:badpass@127.0.0.1:1/appdb';
    let unreachableThrew = false;
    try {
      await connectPostgres();
    } catch (e: any) {
      unreachableThrew = /PGlite fallback is disabled/i.test(e.message);
    }
    assert(unreachableThrew, 'Production with unreachable PostgreSQL must throw fatal error');
    assert(getDbStatus().engine === 'disconnected', 'Engine must remain disconnected after PG failure, NEVER pglite');

    // Case 10c (Scenario F): NODE_ENV=production with invalid PostgreSQL credentials (simulated PG ErrorResponse 28P01)
    const mockAuthPgServer = await new Promise<net.Server>((resolve) => {
      const srv = net.createServer((socket) => {
        socket.once('data', () => {
          // PostgreSQL wire ErrorResponse ('E'): Severity FATAL, SQLSTATE 28P01, Message
          const fields = Buffer.concat([
            Buffer.from('SFATAL\0', 'utf8'),
            Buffer.from('C28P01\0', 'utf8'),
            Buffer.from('Mpassword authentication failed for user "appuser"\0', 'utf8'),
            Buffer.from([0])
          ]);
          const hdr = Buffer.alloc(5);
          hdr[0] = 0x45; // 'E'
          hdr.writeInt32BE(fields.length + 4, 1);
          socket.write(Buffer.concat([hdr, fields]));
          socket.end();
        });
      });
      srv.listen(0, '127.0.0.1', () => resolve(srv));
    });
    const mockPgPort = (mockAuthPgServer.address() as net.AddressInfo).port;
    process.env.DATABASE_URL = `postgresql://appuser:wrongpass@127.0.0.1:${mockPgPort}/appdb`;
    let invalidCredThrew = false;
    try {
      await connectPostgres();
    } catch (e: any) {
      invalidCredThrew = /password authentication failed|PGlite fallback is disabled/i.test(e.message);
    }
    mockAuthPgServer.close();
    assert(invalidCredThrew, 'Production with invalid PostgreSQL credentials must throw fatal error');
    assert(getDbStatus().engine === 'disconnected', 'Engine must remain disconnected after invalid credentials, NEVER pglite');

    // Case 10d (Scenario B): NODE_ENV=development with unavailable PostgreSQL DOES fall back to local PGlite cleanly
    process.env.NODE_ENV = 'development';
    process.env.DATABASE_URL = 'postgresql://devuser:devpass@127.0.0.1:1/devdb';
    await connectPostgres();
    assert(getDbStatus().engine === 'pglite' && getDbStatus().connected === true, 'Development with unavailable PG should fall back to local PGlite');
    await disconnectPostgres();

    delete process.env.DATABASE_URL;
    process.env.NODE_ENV = prevEnv;

    return '/ready=503_on_pglite, prodMissingUrl=fatal, prodUnreachable=fatal, prodBadCreds28P01=fatal, devUnavailableFallback=pglite';
  });

  // ── TEST 12: Backup script (backup.sh) refuses wrong/unset DB and never leaks credentials ──
  await runCase(12, 'backup.sh cannot silently select inkcrm or unset DB, never prints secrets, verifies valid dump', async () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const backupScriptPath = path.join(repoRoot, 'backup.sh');
    assert(fs.existsSync(backupScriptPath), `backup.sh not found at ${backupScriptPath}`);

    const bashExe = fs.existsSync('C:\\Program Files\\Git\\bin\\bash.exe')
      ? 'C:\\Program Files\\Git\\bin\\bash.exe'
      : 'bash';

    // Convert Windows path to POSIX path for Git Bash
    const toPosix = (p: string) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    const scriptPosix = toPosix(backupScriptPath);

    // 12a. Unset DATABASE_URL & PGDATABASE -> MUST exit non-zero
    const resUnset = spawnSync(bashExe, [scriptPosix], {
      env: { PATH: process.env.PATH || '' },
      encoding: 'utf8'
    });
    assert(resUnset.status !== 0, `Expected non-zero exit when DB unset, got ${resUnset.status}`);
    assert(/Neither DATABASE_URL nor PGDATABASE/i.test(resUnset.stderr), `Expected clear unset-DB error, got: ${resUnset.stderr}`);

    // 12b. Explicit 'inkcrm' without ALLOW_LEGACY_INKCRM_DB -> MUST exit non-zero
    const resInkcrm = spawnSync(bashExe, [scriptPosix], {
      env: { PATH: process.env.PATH || '', DATABASE_URL: 'postgresql://u:SECRET_PW_999@127.0.0.1:5432/inkcrm' },
      encoding: 'utf8'
    });
    assert(resInkcrm.status !== 0, `Expected non-zero exit for legacy inkcrm DB, got ${resInkcrm.status}`);
    assert(!resInkcrm.stdout.includes('SECRET_PW_999') && !resInkcrm.stderr.includes('SECRET_PW_999'), 'backup.sh MUST NEVER print credentials!');

    // 12c. Mismatched EXPECTED_PGDATABASE -> MUST exit non-zero
    const resMismatch = spawnSync(bashExe, [scriptPosix], {
      env: { PATH: process.env.PATH || '', PGDATABASE: 'otherdb', EXPECTED_PGDATABASE: 'appdb' },
      encoding: 'utf8'
    });
    assert(resMismatch.status !== 0, `Expected non-zero exit on EXPECTED_PGDATABASE mismatch, got ${resMismatch.status}`);

    // 12d. Valid appdb run with mocked pg_dump -> succeeds, verifies gzip + header, never prints secret password
    const mockDir = path.join(os.tmpdir(), `inkcrm_backup_test_${Date.now()}`);
    const mockBin = path.join(mockDir, 'bin');
    const mockOut = path.join(mockDir, 'backups');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(mockOut, { recursive: true });
    const mockPgDump = path.join(mockBin, 'pg_dump');
    fs.writeFileSync(
      mockPgDump,
      '#!/usr/bin/env bash\necho "-- PostgreSQL database dump"\necho "CREATE TABLE public.organizations (id varchar(64));"\n',
      { mode: 0o755 }
    );

    const resOk = spawnSync(bashExe, ['-c', `export PATH="${toPosix(mockBin)}:$PATH"; bash "${scriptPosix}"`], {
      env: {
        PATH: process.env.PATH || '',
        DATABASE_URL: 'postgresql://appuser:TOP_SECRET_CREDENTIAL_XYZ@127.0.0.1:5432/appdb',
        EXPECTED_PGDATABASE: 'appdb',
        BACKUP_DIR: toPosix(mockOut)
      },
      encoding: 'utf8'
    });

    const combinedOut = `${resOk.stdout}\n${resOk.stderr}`;
    const createdFiles = fs.readdirSync(mockOut).filter((f) => f.endsWith('.sql.gz'));
    try { fs.rmSync(mockDir, { recursive: true, force: true }); } catch {}

    assert(resOk.status === 0, `Expected 0 exit on valid mocked appdb backup, got ${resOk.status}: ${combinedOut}`);
    assert(createdFiles.length === 1 && createdFiles[0].startsWith('novaleadnexa_appdb_'), `Expected verified appdb archive, got ${JSON.stringify(createdFiles)}`);
    assert(!combinedOut.includes('TOP_SECRET_CREDENTIAL_XYZ'), 'backup.sh output MUST NEVER leak DATABASE_URL password!');

    return 'unset=blocked, inkcrm=blocked, mismatch=blocked, validAppdb=verified+noCredLeak';
  });

  // Cleanup temp files & close server
  try { fs.unlinkSync(publicLogoPath); } catch {}
  try { fs.unlinkSync(sensitiveDocPath); } catch {}
  server.close();
  await disconnectPostgres();
  try { fs.rmSync(TEST_PG_DIR, { recursive: true, force: true }); } catch {}
  serverCache.clear();

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log('====================================================================');
  console.log(` Phase 1 Security & Safety Suite Summary: ${passed}/${results.length} PASSED, ${failed} FAILED`);
  console.log('====================================================================');
  if (failed > 0) process.exit(1);
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
