/**
 * Phase 6 — Security, Isolation, Governance, Concurrency & Migration Integrity Suite
 * Runs strictly against isolated temporary PGlite directories (ZERO production DB access).
 */
import os from 'os';
import path from 'path';
import fs from 'fs';
import http from 'http';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const tempDbDir = path.join(os.tmpdir(), `inkcrm_phase6_sec_gov_${Date.now()}`);
process.env.PG_DATA_DIR = tempDbDir;
process.env.NODE_ENV = 'development';
process.env.DATABASE_URL = '';
process.env.POSTGRES_URL = '';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase6_sec_test_jwt_secret_key_64chars_abcdefghijklmnopqrstuvwxyz';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'phase6_sec_test_refresh_secret_64chars_0123456789abcdefghijk';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '12345678901234567890123456789012';

import { PGlite } from '@electric-sql/pglite';
import app from '../app';
import { connectPostgres, disconnectPostgres, queryPg } from '../config/postgres';
import Organization from '../models/Organization';
import Role from '../models/Role';
import User from '../models/User';
import Branch from '../models/Branch';
import ModuleDefinition from '../models/ModuleDefinition';
import CustomRecord from '../models/CustomRecord';
import Activity from '../models/Activity';
import Document from '../models/Document';
import Notification from '../models/Notification';
import Status from '../models/Status';
import AuditLog from '../models/AuditLog';
import ReportDefinition from '../models/ReportDefinition';
import { serverCache } from '../utils/cache';

let server: http.Server;
let baseUrl = '';
let passed = 0;
let failed = 0;
const results: Array<{ id: number; name: string; status: 'PASS' | 'FAIL'; detail: string }> = [];

function assert(cond: any, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function apiReq(
  method: string,
  reqPath: string,
  opts: { token?: string; tenantId?: string; body?: any } = {}
): Promise<{ status: number; data: any; raw: string }> {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(reqPath, baseUrl);
    const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const headers: Record<string, string> = {};
    if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
    if (opts.tenantId) headers['x-tenant-id'] = opts.tenantId;
    if (bodyStr !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr).toString();
    }
    const req = http.request(
      { hostname: urlObj.hostname, port: urlObj.port, path: urlObj.pathname + urlObj.search, method, headers },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          let data: any = raw;
          try { data = raw ? JSON.parse(raw) : {}; } catch {}
          resolve({ status: res.statusCode || 0, data, raw });
        });
      }
    );
    req.on('error', reject);
    if (bodyStr !== undefined) req.write(bodyStr);
    req.end();
  });
}

function signToken(user: any, extra: Record<string, any> = {}, expiresIn: any = '1h'): string {
  return jwt.sign(
    {
      id: String(user._id || user.id),
      email: user.email,
      roleId: String(user.roleId),
      organizationId: String(user.organizationId),
      ...extra
    },
    process.env.JWT_SECRET!,
    { expiresIn }
  );
}

async function runCase(id: number, name: string, fn: () => Promise<string>) {
  try {
    const detail = await fn();
    passed++;
    results.push({ id, name, status: 'PASS', detail });
    console.log(`  ✅ [${id}] PASS — ${name} (${detail})`);
  } catch (err: any) {
    failed++;
    const detail = err?.message || String(err);
    results.push({ id, name, status: 'FAIL', detail });
    console.error(`  ❌ [${id}] FAIL — ${name}: ${detail}`);
  }
}

async function main() {
  console.log('\n================================================================');
  console.log('  PHASE 6 — SECURITY, ISOLATION, GOVERNANCE & CONCURRENCY SUITE');
  console.log('================================================================');
  console.log(`  Isolated PGlite dir: ${tempDbDir}\n`);

  await connectPostgres();
  server = app.listen(0);
  const addr = server.address() as any;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const pwdHash = await bcrypt.hash('Phase6Pass@123', 10);

  // ── Seed Org A & Org B ──
  const orgA = await Organization.create({ name: 'Nova Lead Nexa Org A', subdomain: 'p6-orga', isActive: true, maxBranches: 10 });
  const orgB = await Organization.create({ name: 'Peer Tenant Org B', subdomain: 'p6-orgb', isActive: true, maxBranches: 10 });
  const orgAId = String(orgA._id);
  const orgBId = String(orgB._id);

  const [adminRoleA, baAdminRoleA, tlRoleA, empRoleA, adminRoleB] = await Promise.all([
    Role.create({
      organizationId: orgAId,
      name: 'Main Admin',
      isSystem: true,
      permissions: {
        menus: ['dashboard', 'leads', 'campaigns', 'reports', 'users', 'branches', 'settings'],
        modules: [
          { moduleName: 'Leads', create: true, read: 'all', update: true, delete: true },
          { moduleName: 'Campaigns', create: true, read: 'all', update: true, delete: true },
          { moduleName: 'Deals', create: true, read: 'all', update: true, delete: true }
        ]
      }
    }),
    // Intentionally give Branch Admin an 'Admin' RBAC role name to test multi-branch requireAdmin hardening!
    Role.create({
      organizationId: orgAId,
      name: 'Admin',
      isSystem: false,
      permissions: {
        menus: ['dashboard', 'leads', 'campaigns', 'reports', 'users'],
        modules: [
          { moduleName: 'Leads', create: true, read: 'all', update: true, delete: true },
          { moduleName: 'Campaigns', create: true, read: 'all', update: true, delete: true },
          { moduleName: 'Deals', create: true, read: 'all', update: true, delete: true }
        ]
      }
    }),
    Role.create({
      organizationId: orgAId,
      name: 'Team Lead',
      isSystem: false,
      permissions: {
        menus: ['dashboard', 'leads', 'campaigns', 'mycampaign', 'campaignassignments'],
        modules: [
          { moduleName: 'Leads', create: true, read: 'all', update: true, delete: false },
          { moduleName: 'Campaigns', create: false, read: 'all', update: true, delete: false },
          { moduleName: 'Deals', create: true, read: 'all', update: true, delete: false }
        ]
      }
    }),
    Role.create({
      organizationId: orgAId,
      name: 'Telecaller',
      isSystem: false,
      permissions: {
        menus: ['dashboard', 'leads', 'mycampaign'],
        modules: [
          { moduleName: 'Leads', create: true, read: 'all', update: true, delete: false },
          { moduleName: 'Deals', create: true, read: 'all', update: true, delete: false }
        ]
      }
    }),
    Role.create({
      organizationId: orgBId,
      name: 'Main Admin',
      isSystem: true,
      permissions: {
        menus: ['dashboard', 'leads', 'campaigns', 'reports', 'users', 'branches', 'settings'],
        modules: [
          { moduleName: 'Leads', create: true, read: 'all', update: true, delete: true },
          { moduleName: 'Campaigns', create: true, read: 'all', update: true, delete: true }
        ]
      }
    })
  ]);

  // Branches in Org A & Org B
  const [branchA, branchB, branchInactive, branchOrgB] = await Promise.all([
    Branch.create({ organizationId: orgAId, name: 'Main Branch', code: 'HQ-A', isMainBranch: true, isActive: true }),
    Branch.create({ organizationId: orgAId, name: 'Branch B South', code: 'BR-B', isMainBranch: false, isActive: true }),
    Branch.create({ organizationId: orgAId, name: 'Branch Inactive', code: 'BR-OFF', isMainBranch: false, isActive: false }),
    Branch.create({ organizationId: orgBId, name: 'OrgB Main Branch', code: 'HQ-ORGB', isMainBranch: true, isActive: true })
  ]);
  const branchAId = String(branchA._id);
  const branchBId = String(branchB._id);
  const branchInactiveId = String(branchInactive._id);
  const branchOrgBId = String(branchOrgB._id);

  // Users in Org A & Org B
  const mainAdminA = await User.create({
    organizationId: orgAId, firstName: 'Main', lastName: 'AdminA', email: 'maina@p6.test',
    passwordHash: pwdHash, roleId: String(adminRoleA._id), branchId: branchAId, branchRole: 'MAIN_ADMIN',
    isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  await queryPg(`UPDATE organizations SET main_admin_user_id = $1 WHERE id = $2`, [String(mainAdminA._id), orgAId]);

  const baA = await User.create({
    organizationId: orgAId, firstName: 'BranchAdmin', lastName: 'A', email: 'baa@p6.test',
    passwordHash: pwdHash, roleId: String(baAdminRoleA._id), branchId: branchAId, branchRole: 'BRANCH_ADMIN',
    isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  const baB = await User.create({
    organizationId: orgAId, firstName: 'BranchAdmin', lastName: 'B', email: 'bab@p6.test',
    passwordHash: pwdHash, roleId: String(baAdminRoleA._id), branchId: branchBId, branchRole: 'BRANCH_ADMIN',
    isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  await queryPg(`UPDATE branches SET branch_admin_id = $1 WHERE id = $2`, [String(baA._id), branchAId]);
  await queryPg(`UPDATE branches SET branch_admin_id = $1 WHERE id = $2`, [String(baB._id), branchBId]);

  const tlA = await User.create({
    organizationId: orgAId, firstName: 'TeamLead', lastName: 'A', email: 'tla@p6.test',
    passwordHash: pwdHash, roleId: String(tlRoleA._id), branchId: branchAId, branchRole: 'EMPLOYEE',
    isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  const empA = await User.create({
    organizationId: orgAId, firstName: 'Emp', lastName: 'Alpha', email: 'empa@p6.test',
    passwordHash: pwdHash, roleId: String(empRoleA._id), branchId: branchAId, branchRole: 'EMPLOYEE',
    reportingManager: String(tlA._id), isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  const empB = await User.create({
    organizationId: orgAId, firstName: 'Emp', lastName: 'Beta', email: 'empb@p6.test',
    passwordHash: pwdHash, roleId: String(empRoleA._id), branchId: branchBId, branchRole: 'EMPLOYEE',
    isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  const empDeact = await User.create({
    organizationId: orgAId, firstName: 'Temp', lastName: 'ToDisable', email: 'disableme@p6.test',
    passwordHash: pwdHash, roleId: String(empRoleA._id), branchId: branchAId, branchRole: 'EMPLOYEE',
    isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  const empInactiveBranch = await User.create({
    organizationId: orgAId, firstName: 'Ghost', lastName: 'InactiveBr', email: 'ghost@p6.test',
    passwordHash: pwdHash, roleId: String(empRoleA._id), branchId: branchInactiveId, branchRole: 'EMPLOYEE',
    isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  const mainAdminB = await User.create({
    organizationId: orgBId, firstName: 'Main', lastName: 'AdminB', email: 'mainb@p6.test',
    passwordHash: pwdHash, roleId: String(adminRoleB._id), branchId: branchOrgBId, branchRole: 'MAIN_ADMIN',
    isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  await queryPg(`UPDATE organizations SET main_admin_user_id = $1 WHERE id = $2`, [String(mainAdminB._id), orgBId]);

  // Modules & Statuses
  const [leadModA, campModA, dealModA, leadModB] = await Promise.all([
    ModuleDefinition.create({ organizationId: orgAId, name: 'Leads', apiPath: 'leads', singularLabel: 'Lead', pluralLabel: 'Leads', fields: [{ name: 'firstName', label: 'First Name', type: 'text', required: false }, { name: 'status', label: 'Status', type: 'select', required: false }] }),
    ModuleDefinition.create({ organizationId: orgAId, name: 'Campaigns', apiPath: 'campaigns', singularLabel: 'Campaign', pluralLabel: 'Campaigns', fields: [{ name: 'campaignName', label: 'Campaign Name', type: 'text', required: false }] }),
    ModuleDefinition.create({ organizationId: orgAId, name: 'Deals', apiPath: 'deals', singularLabel: 'Deal', pluralLabel: 'Deals', fields: [{ name: 'title', label: 'Title', type: 'text', required: false }] }),
    ModuleDefinition.create({ organizationId: orgBId, name: 'Leads', apiPath: 'leads', singularLabel: 'Lead', pluralLabel: 'Leads', fields: [{ name: 'firstName', label: 'First Name', type: 'text', required: false }, { name: 'status', label: 'Status', type: 'select', required: false }] })
  ]);
  await Promise.all([
    Status.create({ organizationId: orgAId, name: 'HOT LEADS', color: '#EF4444', dashboardVisibility: true, order: 1 }),
    Status.create({ organizationId: orgAId, name: 'APPROVED', color: '#10B981', dashboardVisibility: true, isSuccess: true, order: 2 }),
    Status.create({ organizationId: orgBId, name: 'HOT LEADS', color: '#EF4444', dashboardVisibility: true, order: 1 })
  ]);

  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const todayStr = `${istNow.getUTCFullYear()}-${String(istNow.getUTCMonth() + 1).padStart(2, '0')}-${String(istNow.getUTCDate()).padStart(2, '0')}`;

  // Records, Campaigns, Deals, Activities, Documents, Notifications, Saved Report
  const [leadA, leadB, leadOrgB, campA, campB, dealA, dealB] = await Promise.all([
    CustomRecord.create({ organizationId: orgAId, branchId: branchAId, moduleId: String(leadModA._id), createdBy: String(empA._id), data: { firstName: 'LeadAlphaSecret', phone: '9000000101', status: 'HOT LEADS', campaignName: 'CAMP-ALPHA', assignedTo: 'Emp Alpha', followUpDate: todayStr } }),
    CustomRecord.create({ organizationId: orgAId, branchId: branchBId, moduleId: String(leadModA._id), createdBy: String(empB._id), data: { firstName: 'LeadBetaSecret', phone: '9000000202', status: 'APPROVED', campaignName: 'CAMP-BETA', assignedTo: 'Emp Beta', followUpDate: todayStr } }),
    CustomRecord.create({ organizationId: orgBId, branchId: branchOrgBId, moduleId: String(leadModB._id), createdBy: String(mainAdminB._id), data: { firstName: 'OrgBTopSecret', phone: '9000000999', status: 'HOT LEADS', assignedTo: 'Main AdminB' } }),
    CustomRecord.create({ organizationId: orgAId, branchId: branchAId, moduleId: String(campModA._id), createdBy: String(baA._id), data: { campaignName: 'CAMP-ALPHA', name: 'CAMP-ALPHA' } }),
    CustomRecord.create({ organizationId: orgAId, branchId: branchBId, moduleId: String(campModA._id), createdBy: String(baB._id), data: { campaignName: 'CAMP-BETA', name: 'CAMP-BETA' } }),
    CustomRecord.create({ organizationId: orgAId, branchId: branchAId, moduleId: String(dealModA._id), createdBy: String(empA._id), data: { title: 'DealAlpha100' } }),
    CustomRecord.create({ organizationId: orgAId, branchId: branchBId, moduleId: String(dealModA._id), createdBy: String(empB._id), data: { title: 'DealBeta200' } })
  ]);

  // Seed activities, documents, notifications, audit logs, saved report
  const uploadsDir = path.join(process.cwd(), 'uploads');
  if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
  const docAFile = `p6_docA_${Date.now()}.txt`;
  const docBFile = `p6_docB_${Date.now()}.txt`;
  const docOrgBFile = `p6_docOrgB_${Date.now()}.txt`;
  fs.writeFileSync(path.join(uploadsDir, docAFile), 'Branch A Secret Doc');
  fs.writeFileSync(path.join(uploadsDir, docBFile), 'Branch B Secret Doc');
  fs.writeFileSync(path.join(uploadsDir, docOrgBFile), 'Org B Secret Doc');

  const [actA, actB, docA, docB, docOrgB, notifA, notifB, notifOrgB, savedRepA, savedRepB] = await Promise.all([
    Activity.create({ organizationId: orgAId, branchId: branchAId, recordId: String(leadA._id), userId: String(empA._id), type: 'call', details: { note: 'Pre-transfer Branch A call note' } }),
    Activity.create({ organizationId: orgAId, branchId: branchBId, recordId: String(leadB._id), userId: String(empB._id), type: 'call', details: { note: 'Branch B call note' } }),
    Document.create({ organizationId: orgAId, branchId: branchAId, recordId: String(leadA._id), name: 'alpha.txt', filePath: `/uploads/${docAFile}`, mimeType: 'text/plain', size: 19, uploadedBy: String(empA._id) }),
    Document.create({ organizationId: orgAId, branchId: branchBId, recordId: String(leadB._id), name: 'beta.txt', filePath: `/uploads/${docBFile}`, mimeType: 'text/plain', size: 19, uploadedBy: String(empB._id) }),
    Document.create({ organizationId: orgBId, branchId: branchOrgBId, recordId: String(leadOrgB._id), name: 'orgb.txt', filePath: `/uploads/${docOrgBFile}`, mimeType: 'text/plain', size: 16, uploadedBy: String(mainAdminB._id) }),
    Notification.create({ organizationId: orgAId, branchId: branchAId, userId: String(baA._id), title: 'BranchA Alert', message: 'A only' }),
    Notification.create({ organizationId: orgAId, branchId: branchBId, userId: String(baB._id), title: 'BranchB Alert', message: 'B only' }),
    Notification.create({ organizationId: orgBId, branchId: branchOrgBId, userId: String(mainAdminB._id), title: 'OrgB Alert', message: 'OrgB only' }),
    ReportDefinition.create({ organizationId: orgAId, moduleId: String(leadModA._id), name: 'OrgA Status Report', chartType: 'bar', groupByField: 'status', aggregation: 'count', createdBy: String(mainAdminA._id) }),
    ReportDefinition.create({ organizationId: orgBId, moduleId: String(leadModB._id), name: 'OrgB Status Report', chartType: 'bar', groupByField: 'status', aggregation: 'count', createdBy: String(mainAdminB._id) })
  ]);

  const tokMainA = signToken(mainAdminA);
  const tokBAA = signToken(baA);
  const tokBAB = signToken(baB);
  const tokTLA = signToken(tlA);
  const tokEmpA = signToken(empA);
  const tokEmpB = signToken(empB);
  const tokDeact = signToken(empDeact);
  const tokMainB = signToken(mainAdminB);

  try {
    // ── TEST 1: Authentication, Token Integrity & Immediate Deactivated User Revocation ──
    await runCase(1, 'Auth token validation (missing, invalid, expired, MFA-step-up, tenant-mismatch) & immediate deactivated-user revocation', async () => {
      const noTok = await apiReq('GET', '/api/v1/dashboard/metrics', { tenantId: orgAId });
      assert(noTok.status === 401, `No token must be 401, got ${noTok.status}`);

      const badTok = await apiReq('GET', '/api/v1/dashboard/metrics', { token: 'invalid.jwt.token', tenantId: orgAId });
      assert(badTok.status === 401, `Invalid token must be 401, got ${badTok.status}`);

      const expiredTok = signToken(empA, {}, '-10s');
      const expRes = await apiReq('GET', '/api/v1/dashboard/metrics', { token: expiredTok, tenantId: orgAId });
      assert(expRes.status === 401, `Expired token must be 401, got ${expRes.status}`);

      const stepUpTok = signToken(empA, { faceAuth: true }, '5m');
      const stepRes = await apiReq('GET', '/api/v1/dashboard/metrics', { token: stepUpTok, tenantId: orgAId });
      assert(stepRes.status === 401, `Step-up token must be 401, got ${stepRes.status}`);

      const tenantSpoof = await apiReq('GET', '/api/v1/dashboard/metrics', { token: tokMainA, tenantId: orgBId });
      assert(tenantSpoof.status === 403, `Tenant mismatch must be 403, got ${tenantSpoof.status}`);

      // Verify temp user works BEFORE deactivation
      const beforeMe = await apiReq('GET', '/api/v1/auth/me', { token: tokDeact, tenantId: orgAId });
      assert(beforeMe.status === 200, `Active user /me must be 200, got ${beforeMe.status}`);

      // Main Admin deactivates empDeact
      const deactRes = await apiReq('PUT', `/api/v1/auth/users/${empDeact._id}`, {
        token: tokMainA,
        tenantId: orgAId,
        body: { isActive: false }
      });
      assert(deactRes.status === 200, `Deactivate user failed: ${deactRes.status}`);

      // Unexpired JWT of deactivated user MUST be rejected immediately across ALL protected endpoints
      for (const ep of ['/api/v1/auth/me', '/api/v1/statuses', '/api/v1/modules', '/api/v1/dashboard/metrics', '/api/v1/records/leads']) {
        const r = await apiReq('GET', ep, { token: tokDeact, tenantId: orgAId });
        assert(r.status === 401, `Deactivated user MUST get 401 on ${ep}, got ${r.status}`);
      }
      return 'Missing/invalid/expired/step-up=401, tenant-spoof=403, deactivated user immediately blocked (401) on all 5 endpoints';
    });

    // ── TEST 2: Bidirectional Cross-Branch Isolation Across Every Module (A <-> B) ──
    await runCase(2, 'Bidirectional cross-branch IDOR & data isolation (Branch A <-> Branch B across all CRM modules)', async () => {
      // Branch A -> Branch B checks
      const aGetLeadB = await apiReq('GET', `/api/v1/records/leads/${leadB._id}`, { token: tokBAA, tenantId: orgAId });
      const aPutLeadB = await apiReq('PUT', `/api/v1/records/leads/${leadB._id}`, { token: tokBAA, tenantId: orgAId, body: { data: { firstName: 'Hacked' } } });
      const aDelLeadB = await apiReq('DELETE', `/api/v1/records/leads/${leadB._id}`, { token: tokBAA, tenantId: orgAId });
      const aActLeadB = await apiReq('GET', `/api/v1/records/leads/${leadB._id}/activities`, { token: tokBAA, tenantId: orgAId });
      const aDealB = await apiReq('GET', `/api/v1/records/deals/${dealB._id}`, { token: tokBAA, tenantId: orgAId });
      const aCampB = await apiReq('GET', `/api/v1/records/campaigns/${campB._id}`, { token: tokBAA, tenantId: orgAId });
      const aDocB = await apiReq('GET', `/api/v1/documents/${docB._id}/download`, { token: tokBAA, tenantId: orgAId });
      const aUpB = await apiReq('GET', `/uploads/${docBFile}`, { token: tokBAA, tenantId: orgAId });
      const aUserB = await apiReq('PUT', `/api/v1/auth/users/${empB._id}`, { token: tokBAA, tenantId: orgAId, body: { firstName: 'Hacked' } });
      const aSearchB = await apiReq('GET', '/api/v1/search?q=LeadBetaSecret', { token: tokBAA, tenantId: orgAId });
      const aNotifB = await apiReq('PUT', `/api/v1/notifications/${notifB._id}/read`, { token: tokBAA, tenantId: orgAId });
      const aRepB = await apiReq('GET', `/api/v1/reports/${savedRepA._id}/run?branchId=${branchBId}`, { token: tokBAA, tenantId: orgAId });

      assert([403, 404].includes(aGetLeadB.status), `BA-A GET leadB: ${aGetLeadB.status}`);
      assert([403, 404].includes(aPutLeadB.status), `BA-A PUT leadB: ${aPutLeadB.status}`);
      assert([403, 404].includes(aDelLeadB.status), `BA-A DEL leadB: ${aDelLeadB.status}`);
      assert([403, 404].includes(aActLeadB.status), `BA-A activities leadB: ${aActLeadB.status}`);
      assert([403, 404].includes(aDealB.status), `BA-A GET dealB: ${aDealB.status}`);
      assert([403, 404].includes(aCampB.status), `BA-A GET campB: ${aCampB.status}`);
      assert([403, 404].includes(aDocB.status), `BA-A docB: ${aDocB.status}`);
      assert(aUpB.status === 403, `BA-A /uploads/docB must be 403, got ${aUpB.status}`);
      assert(aUserB.status === 403, `BA-A PUT empB must be 403, got ${aUserB.status}`);
      assert(aSearchB.status === 200 && (aSearchB.data.results || []).length === 0, `BA-A search leaked Branch B: ${aSearchB.raw}`);
      assert([403, 404].includes(aNotifB.status), `BA-A notifB: ${aNotifB.status}`);
      assert(aRepB.status === 403, `BA-A saved report?branchId=B must be 403, got ${aRepB.status}`);

      // Opposite direction: Branch B -> Branch A checks
      const bGetLeadA = await apiReq('GET', `/api/v1/records/leads/${leadA._id}`, { token: tokBAB, tenantId: orgAId });
      const bPutLeadA = await apiReq('PUT', `/api/v1/records/leads/${leadA._id}`, { token: tokBAB, tenantId: orgAId, body: { data: { firstName: 'Hacked' } } });
      const bDealA = await apiReq('GET', `/api/v1/records/deals/${dealA._id}`, { token: tokBAB, tenantId: orgAId });
      const bUpA = await apiReq('GET', `/uploads/${docAFile}`, { token: tokBAB, tenantId: orgAId });
      const bSearchA = await apiReq('GET', '/api/v1/search?q=LeadAlphaSecret', { token: tokBAB, tenantId: orgAId });
      const bDashA = await apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branchAId}`, { token: tokBAB, tenantId: orgAId });
      const bExpA = await apiReq('GET', `/api/v1/dashboard/today-followups/export?branchId=${branchAId}`, { token: tokBAB, tenantId: orgAId });
      const bAuditA = await apiReq('GET', `/api/v1/audit?branchId=${branchAId}`, { token: tokBAB, tenantId: orgAId });

      assert([403, 404].includes(bGetLeadA.status), `BA-B GET leadA: ${bGetLeadA.status}`);
      assert([403, 404].includes(bPutLeadA.status), `BA-B PUT leadA: ${bPutLeadA.status}`);
      assert([403, 404].includes(bDealA.status), `BA-B GET dealA: ${bDealA.status}`);
      assert(bUpA.status === 403, `BA-B /uploads/docA must be 403, got ${bUpA.status}`);
      assert(bSearchA.status === 200 && (bSearchA.data.results || []).length === 0, `BA-B search leaked Branch A`);
      assert(bDashA.status === 403, `BA-B dash?branchId=A must be 403, got ${bDashA.status}`);
      assert(bExpA.status === 403, `BA-B export?branchId=A must be 403, got ${bExpA.status}`);
      assert(bAuditA.status === 403, `BA-B audit?branchId=A must be 403, got ${bAuditA.status}`);

      return 'All 20 bidirectional cross-branch checks (A->B and B->A) strictly enforced';
    });

    // ── TEST 3: Complete Cross-Organization Isolation (Org A Main Admin -> Org B) ──
    await runCase(3, 'Cross-organization isolation (Org A Main Admin blocked from all Org B resources, branches, transfers & settings)', async () => {
      const rLead = await apiReq('GET', `/api/v1/records/leads/${leadOrgB._id}`, { token: tokMainA, tenantId: orgAId });
      const rBranch = await apiReq('GET', `/api/v1/branches/${branchOrgBId}`, { token: tokMainA, tenantId: orgAId });
      const rUseBr = await apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branchOrgBId}`, { token: tokMainA, tenantId: orgAId });
      const rUser = await apiReq('PUT', `/api/v1/auth/users/${mainAdminB._id}`, { token: tokMainA, tenantId: orgAId, body: { firstName: 'Hijack' } });
      const rDoc = await apiReq('GET', `/api/v1/documents/${docOrgB._id}/download`, { token: tokMainA, tenantId: orgAId });
      const rUp = await apiReq('GET', `/uploads/${docOrgBFile}`, { token: tokMainA, tenantId: orgAId });
      const rNotif = await apiReq('PUT', `/api/v1/notifications/${notifOrgB._id}/read`, { token: tokMainA, tenantId: orgAId });
      const rRep = await apiReq('GET', `/api/v1/reports/${savedRepB._id}/run`, { token: tokMainA, tenantId: orgAId });
      const rBrand = await apiReq('PUT', '/api/v1/tenants/branding', { token: tokMainA, tenantId: orgBId, body: { name: 'Hacked OrgB' } });
      const rXfer = await apiReq('POST', '/api/v1/records/transfer/leads', {
        token: tokMainA,
        tenantId: orgAId,
        body: { fromAgentId: String(empA._id), fromAgentName: 'Emp Alpha', toAgentId: String(mainAdminB._id), toAgentName: 'Main AdminB' }
      });

      assert([403, 404].includes(rLead.status), `OrgA->OrgB lead: ${rLead.status}`);
      assert([403, 404].includes(rBranch.status), `OrgA->OrgB branch: ${rBranch.status}`);
      assert([403, 404].includes(rUseBr.status), `OrgA->OrgB branchId param: ${rUseBr.status}`);
      assert([403, 404].includes(rUser.status), `OrgA->OrgB user: ${rUser.status}`);
      assert([403, 404].includes(rDoc.status), `OrgA->OrgB doc: ${rDoc.status}`);
      assert([403, 404].includes(rUp.status), `OrgA->OrgB /uploads: ${rUp.status}`);
      assert([403, 404].includes(rNotif.status), `OrgA->OrgB notif: ${rNotif.status}`);
      assert([403, 404].includes(rRep.status), `OrgA->OrgB report: ${rRep.status}`);
      assert(rBrand.status === 403, `OrgA->OrgB branding: ${rBrand.status}`);
      assert(rXfer.status === 403, `OrgA->OrgB lead transfer: ${rXfer.status}`);

      return 'All 10 cross-organization boundaries strictly blocked (403/404)';
    });

    // ── TEST 4: Role & Privilege Escalation Guard (Branch Admin with 'Admin' Role Blocked from Org-Wide Settings) ──
    await runCase(4, 'Role & privilege escalation guard: Branch Admin (even with Admin role name) blocked on org-wide requireAdmin routes', async () => {
      // Branch Admin A holds RBAC role named 'Admin', yet MUST be blocked from org-wide governance routes in multi-branch mode!
      const baCreateRole = await apiReq('POST', '/api/v1/auth/roles', { token: tokBAA, tenantId: orgAId, body: { name: 'RogueRole', permissions: {} } });
      const baEditRole = await apiReq('PUT', `/api/v1/auth/roles/${empRoleA._id}`, { token: tokBAA, tenantId: orgAId, body: { name: 'HackedRole' } });
      const baBranding = await apiReq('PUT', '/api/v1/tenants/branding', { token: tokBAA, tenantId: orgAId, body: { name: 'Hijacked' } });
      const baStatus = await apiReq('POST', '/api/v1/statuses', { token: tokBAA, tenantId: orgAId, body: { name: 'ROGUE STATUS' } });
      const baWorkflow = await apiReq('POST', '/api/v1/workflows', { token: tokBAA, tenantId: orgAId, body: { name: 'Rogue WF', trigger: { module: 'leads', event: 'create' }, actions: [] } });
      const baDesig = await apiReq('POST', '/api/v1/branches/designate-main-admin', { token: tokBAA, tenantId: orgAId, body: { userId: String(baA._id) } });

      assert(baCreateRole.status === 403, `BA POST /roles must be 403, got ${baCreateRole.status}`);
      assert(baEditRole.status === 403, `BA PUT /roles must be 403, got ${baEditRole.status}`);
      assert(baBranding.status === 403, `BA PUT /branding must be 403, got ${baBranding.status}`);
      assert(baStatus.status === 403, `BA POST /statuses must be 403, got ${baStatus.status}`);
      assert(baWorkflow.status === 403, `BA POST /workflows must be 403, got ${baWorkflow.status}`);
      assert(baDesig.status === 403, `BA designate-main-admin must be 403, got ${baDesig.status}`);

      // Employee self-escalation blocked
      const empSelfEsc = await apiReq('PUT', `/api/v1/auth/users/${empA._id}`, {
        token: tokEmpA,
        tenantId: orgAId,
        body: { roleId: String(adminRoleA._id), branchId: branchBId, skipLocation: true }
      });
      assert(empSelfEsc.status === 403, `Employee self-escalation must be 403, got ${empSelfEsc.status}`);

      // Designated Main Admin STILL succeeds on org-wide settings
      const mainBranding = await apiReq('PUT', '/api/v1/tenants/branding', { token: tokMainA, tenantId: orgAId, body: { name: 'Nova Lead Nexa Org A' } });
      assert(mainBranding.status === 200, `Main Admin PUT /branding must succeed (200), got ${mainBranding.status}`);

      return 'Branch Admin (Admin role name) blocked (403) on all 6 org-wide routes; Employee blocked (403); Main Admin succeeded (200)';
    });

    // ── TEST 5: Concurrency — Simultaneous Branch Creation + Reactivation Against maxBranches Limit ──
    await runCase(5, 'Concurrency: 6 simultaneous POST /branches + 1 reactivation cannot bypass active maxBranches=4 cap', async () => {
      // Currently 2 active branches (Main Branch, Branch B) + 1 inactive branch (Branch Inactive). Set limit = 4 (only 2 slots free!)
      const set4 = await apiReq('PUT', '/api/v1/branches/settings/limit', { token: tokMainA, tenantId: orgAId, body: { maxBranches: 4 } });
      assert(set4.status === 200, `Set limit=4 failed: ${set4.status}`);

      const burst = await Promise.all([
        apiReq('POST', '/api/v1/branches', { token: tokMainA, tenantId: orgAId, body: { name: 'Race Branch 1', code: 'RACE-1' } }),
        apiReq('POST', '/api/v1/branches', { token: tokMainA, tenantId: orgAId, body: { name: 'Race Branch 2', code: 'RACE-2' } }),
        apiReq('POST', '/api/v1/branches', { token: tokMainA, tenantId: orgAId, body: { name: 'Race Branch 3', code: 'RACE-3' } }),
        apiReq('POST', '/api/v1/branches', { token: tokMainA, tenantId: orgAId, body: { name: 'Race Branch 4', code: 'RACE-4' } }),
        apiReq('POST', '/api/v1/branches', { token: tokMainA, tenantId: orgAId, body: { name: 'Race Branch 5', code: 'RACE-5' } }),
        apiReq('POST', '/api/v1/branches', { token: tokMainA, tenantId: orgAId, body: { name: 'Race Branch 6', code: 'RACE-6' } }),
        apiReq('PUT', `/api/v1/branches/${branchInactiveId}`, { token: tokMainA, tenantId: orgAId, body: { isActive: true } })
      ]);

      const okCount = burst.filter((r) => r.status === 200 || r.status === 201).length;
      const capCount = burst.filter((r) => r.status === 409).length;
      const err500Count = burst.filter((r) => r.status >= 500).length;

      const activeRows = await queryPg(`SELECT COUNT(*)::int AS cnt FROM branches WHERE organization_id = $1 AND is_active = TRUE`, [orgAId]);
      const actualActive = Number(activeRows[0].cnt);

      assert(err500Count === 0, `Unexpected 500 errors in concurrent burst: ${JSON.stringify(burst.map((b) => b.status))}`);
      assert(actualActive === 4, `Active branch count exceeded cap! Expected 4, got ${actualActive}`);
      assert(okCount === 2 && capCount === 5, `Expected 2 successes + 5 409s, got ok=${okCount}, cap=${capCount}, statuses=${JSON.stringify(burst.map((b) => b.status))}`);

      // Restore branchInactive to inactive and raise limit back to 10 for subsequent tests
      await queryPg(`UPDATE branches SET is_active = FALSE WHERE id = $1`, [branchInactiveId]);
      await apiReq('PUT', '/api/v1/branches/settings/limit', { token: tokMainA, tenantId: orgAId, body: { maxBranches: 10 } });

      return `Burst(7): 2 succeeded, 5 returned 409 BRANCH_LIMIT_REACHED, 0 500s, DB activeCount=${actualActive} (strict cap=4)`;
    });

    // ── TEST 6: Concurrency — Simultaneous Main Admin Transfer Race Safety ──
    await runCase(6, 'Concurrency: simultaneous Main Admin transfer burst maintains exactly 1 active MAIN_ADMIN & blocks stale caller', async () => {
      // Main Admin fires 2 competing transfers simultaneously (to tlA and empA) while baA tries an unauthorized hijack
      const [t1, t2, hijack] = await Promise.all([
        apiReq('POST', '/api/v1/branches/designate-main-admin', { token: tokMainA, tenantId: orgAId, body: { userId: String(tlA._id) } }),
        apiReq('POST', '/api/v1/branches/designate-main-admin', { token: tokMainA, tenantId: orgAId, body: { userId: String(empA._id) } }),
        apiReq('POST', '/api/v1/branches/designate-main-admin', { token: tokBAA, tenantId: orgAId, body: { userId: String(baA._id) } })
      ]);

      assert(hijack.status === 403, `Unauthorized hijack must be 403, got ${hijack.status}`);
      const statuses = [t1.status, t2.status].sort();
      assert(statuses[0] === 200 && statuses[1] === 403, `Expected exactly one 200 and one 403 in concurrent transfer race, got [${t1.status}, ${t2.status}]`);

      const dbMains = await queryPg(`SELECT id FROM users WHERE organization_id = $1 AND branch_role = 'MAIN_ADMIN' AND is_active = TRUE`, [orgAId]);
      const orgRows = await queryPg(`SELECT main_admin_user_id FROM organizations WHERE id = $1`, [orgAId]);
      assert(dbMains.length === 1, `Expected exactly 1 active MAIN_ADMIN, got ${dbMains.length}`);
      assert(String(dbMains[0].id) === String(orgRows[0].main_admin_user_id), 'users.branch_role and organizations.main_admin_user_id diverged!');

      // Transfer Main Admin cleanly back to mainAdminA
      const winnerTok = String(dbMains[0].id) === String(tlA._id) ? tokTLA : tokEmpA;
      const restore = await apiReq('POST', '/api/v1/branches/designate-main-admin', {
        token: winnerTok,
        tenantId: orgAId,
        body: { userId: String(mainAdminA._id) }
      });
      assert(restore.status === 200, `Restore Main Admin failed: ${restore.status}`);
      return `Concurrent race resolved cleanly ([200, 403, hijack=403]), DB active MAIN_ADMIN=1 & synced with org`;
    });

    // ── TEST 7: Cross-Branch Lead Transfers (Auth, Inactive-Branch Guard, History/Document Sync & Concurrent Safety) ──
    await runCase(7, 'Cross-branch lead transfer: Main-Admin-only, inactive branch blocked, activities/docs preserved & concurrent-safe', async () => {
      // Branch Admin & Employee blocked
      const baXfer = await apiReq('POST', '/api/v1/records/transfer/leads', {
        token: tokBAA, tenantId: orgAId,
        body: { fromAgentId: String(empA._id), fromAgentName: 'Emp Alpha', toAgentId: String(empB._id), toAgentName: 'Emp Beta' }
      });
      assert(baXfer.status === 403, `BA cross-branch transfer must be 403, got ${baXfer.status}`);

      const empXfer = await apiReq('POST', '/api/v1/records/transfer/leads', {
        token: tokEmpA, tenantId: orgAId,
        body: { fromAgentId: String(empA._id), fromAgentName: 'Emp Alpha', toAgentId: String(empB._id), toAgentName: 'Emp Beta' }
      });
      assert(empXfer.status === 403, `Employee transfer must be 403, got ${empXfer.status}`);

      // Transferring to a user in an INACTIVE branch must fail cleanly (400) without modifying leadA
      const inactiveXfer = await apiReq('POST', '/api/v1/records/transfer/leads', {
        token: tokMainA, tenantId: orgAId,
        body: { fromAgentId: String(empA._id), fromAgentName: 'Emp Alpha', toAgentId: String(empInactiveBranch._id), toAgentName: 'Ghost InactiveBr' }
      });
      assert(inactiveXfer.status === 400, `Transfer to inactive branch must be 400, got ${inactiveXfer.status}`);

      // Concurrent Main Admin cross-branch transfer burst (both transferring empA -> empB simultaneously)
      const [x1, x2] = await Promise.all([
        apiReq('POST', '/api/v1/records/transfer/leads', {
          token: tokMainA, tenantId: orgAId,
          body: { fromAgentId: String(empA._id), fromAgentName: 'Emp Alpha', toAgentId: String(empB._id), toAgentName: 'Emp Beta' }
        }),
        apiReq('POST', '/api/v1/records/transfer/leads', {
          token: tokMainA, tenantId: orgAId,
          body: { fromAgentId: String(empA._id), fromAgentName: 'Emp Alpha', toAgentId: String(empB._id), toAgentName: 'Emp Beta' }
        })
      ]);
      assert(x1.status === 200 && x2.status === 200, `Transfer burst returned non-200: ${x1.status}, ${x2.status}`);
      const totalMoved = (x1.data.modifiedCount || 0) + (x2.data.modifiedCount || 0);
      assert(totalMoved === 1, `Concurrent duplicate transfer must move leadA exactly once, moved=${totalMoved}`);

      // Verify Branch B Admin CAN now read leadA, its pre-transfer Activity, AND its Document!
      const bLead = await apiReq('GET', `/api/v1/records/leads/${leadA._id}`, { token: tokBAB, tenantId: orgAId });
      assert(bLead.status === 200 && String(bLead.data.branchId) === branchBId, `BA-B should see transferred leadA in Branch B`);

      const bActs = await apiReq('GET', `/api/v1/records/leads/${leadA._id}/activities`, { token: tokBAB, tenantId: orgAId });
      assert(
        bActs.status === 200 && (bActs.data || []).some((a: any) => a.details?.note === 'Pre-transfer Branch A call note'),
        `Transferred lead's pre-transfer activity history must be preserved for Branch B! Got: ${bActs.raw}`
      );

      const bDoc = await apiReq('GET', `/api/v1/documents/${docA._id}/download`, { token: tokBAB, tenantId: orgAId });
      assert(bDoc.status === 200, `Transferred lead's document must be accessible to Branch B Admin, got ${bDoc.status}`);

      // Verify Branch A Admin can NO LONGER see transferred leadA or its document
      const aLeadAfter = await apiReq('GET', `/api/v1/records/leads/${leadA._id}`, { token: tokBAA, tenantId: orgAId });
      const aDocAfter = await apiReq('GET', `/api/v1/documents/${docA._id}/download`, { token: tokBAA, tenantId: orgAId });
      assert([403, 404].includes(aLeadAfter.status) && [403, 404].includes(aDocAfter.status), 'Branch A must lose access after cross-branch transfer');

      // Audit log verified
      const audits = await queryPg(`SELECT action FROM audit_logs WHERE organization_id = $1 AND action = 'leads.cross_branch_transfer'`, [orgAId]);
      assert(audits.length >= 1, 'Expected leads.cross_branch_transfer audit log');

      return `Moved once (1+0=1), pre-transfer activities & docs synced to Branch B, Branch A revoked, audited`;
    });

    // ── TEST 8: Cache Isolation on Branch Reassignment & Switching ──
    await runCase(8, 'Cache isolation: immediate invalidation on branch reassignment, permission update & branch switching', async () => {
      // Prime empB context + dashboard cache in Branch B
      const preCtx = await apiReq('GET', '/api/v1/branches/context', { token: tokEmpB, tenantId: orgAId });
      assert(preCtx.status === 200 && preCtx.data.branchId === branchBId, 'Pre-move empB must be in Branch B');

      // Main Admin reassigns empB to Branch A
      const moveRes = await apiReq('PUT', `/api/v1/branches/${branchAId}/employees`, {
        token: tokMainA,
        tenantId: orgAId,
        body: { userIds: [String(empB._id)] }
      });
      assert(moveRes.status === 200, `Reassign empB failed: ${moveRes.status}`);

      // Immediately check empB's branch context & cross-branch attempt to old Branch B -> MUST NOT be stale!
      const postCtx = await apiReq('GET', '/api/v1/branches/context', { token: tokEmpB, tenantId: orgAId });
      assert(postCtx.status === 200 && postCtx.data.branchId === branchAId, `Stale branch cache! Expected ${branchAId}, got ${postCtx.data?.branchId}`);

      const oldBrBlocked = await apiReq('GET', `/api/v1/dashboard/metrics?branchId=${branchBId}`, { token: tokEmpB, tenantId: orgAId });
      assert(oldBrBlocked.status === 403, `Reassigned user must be immediately blocked (403) from old branch, got ${oldBrBlocked.status}`);

      // Verify frontend logout/store/cache-isolation contracts exist
      const feRoot = path.resolve(__dirname, '../../../frontend/src');
      const authStoreTxt = fs.readFileSync(path.join(feRoot, 'store/authStore.ts'), 'utf8');
      const branchStoreTxt = fs.readFileSync(path.join(feRoot, 'store/branchStore.ts'), 'utf8');
      assert(authStoreTxt.includes('reset()'), 'authStore must reset branchStore on logout');
      assert(branchStoreTxt.includes('INKCRM_QUERY_OFFLINE_CACHE'), 'branchStore must clear offline query cache on switch');
      assert(branchStoreTxt.includes('!state.context?.canAccessAllBranches'), 'branchStore must block non-Main-Admin branch switching');

      return 'Immediate cache invalidation verified on reassignment (old branch -> 403) + frontend store contracts intact';
    });

    // ── TEST 9: Isolated SQL Migration Forward (x2 Idempotent), Constraint Proof, Rollback (0 Data Loss) & Re-Apply ──
    await runCase(9, 'Isolated SQL migration integrity: idempotent forward, DB constraints, zero-loss rollback & re-apply', async () => {
      const migDir = path.join(os.tmpdir(), `inkcrm_phase6_mig_${Date.now()}`);
      const pg = new PGlite(migDir);
      await pg.waitReady;

      const fwdSql = fs.readFileSync(path.resolve(__dirname, '../../sql/2027-01-01_phase2_multi_branch_foundation.sql'), 'utf8');
      const rbSql = fs.readFileSync(path.resolve(__dirname, '../../sql/2027-01-01_phase2_multi_branch_foundation_rollback.sql'), 'utf8');

      try {
        // Create pre-Phase-2 legacy tables & insert legacy production-like rows
        await pg.exec(`
          CREATE TABLE organizations (id VARCHAR(64) PRIMARY KEY, name VARCHAR(255), subdomain VARCHAR(255));
          CREATE TABLE users (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), email VARCHAR(255), is_active BOOLEAN DEFAULT TRUE);
          CREATE TABLE custom_records (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), module_id VARCHAR(64), data JSONB DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
          CREATE TABLE activities (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), record_id VARCHAR(64), created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
          CREATE TABLE documents (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), record_id VARCHAR(64));
          CREATE TABLE audit_logs (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
          CREATE TABLE notifications (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), user_id VARCHAR(64), is_read BOOLEAN DEFAULT FALSE);

          INSERT INTO organizations VALUES ('org1', 'Legacy Org', 'legacy');
          INSERT INTO users VALUES ('u1', 'org1', 'a@legacy.test', TRUE), ('u2', 'org1', 'b@legacy.test', TRUE);
          INSERT INTO custom_records (id, organization_id, module_id, data) VALUES ('rec1', 'org1', 'mod1', '{"status":"HOT LEADS"}');
          INSERT INTO activities (id, organization_id, record_id) VALUES ('act1', 'org1', 'rec1');
          INSERT INTO documents (id, organization_id, record_id) VALUES ('doc1', 'org1', 'rec1');
          INSERT INTO audit_logs (id, organization_id) VALUES ('aud1', 'org1');
          INSERT INTO notifications (id, organization_id, user_id) VALUES ('not1', 'org1', 'u1');
        `);

        // Apply forward migration TWICE (idempotent)
        await pg.exec(fwdSql);
        await pg.exec(fwdSql);

        // Verify DB unique constraints actively reject duplicates
        await pg.query(`INSERT INTO branches (id, organization_id, name, code, is_main_branch) VALUES ('b1', 'org1', 'Main', 'HQ', TRUE)`);
        let dupMainBlocked = false;
        try {
          await pg.query(`INSERT INTO branches (id, organization_id, name, code, is_main_branch) VALUES ('b2', 'org1', 'Main2', 'HQ2', TRUE)`);
        } catch { dupMainBlocked = true; }
        assert(dupMainBlocked, 'uq_branches_one_main_per_org must reject 2nd Main Branch');

        let dupCodeBlocked = false;
        try {
          await pg.query(`INSERT INTO branches (id, organization_id, name, code, is_main_branch) VALUES ('b3', 'org1', 'Other', 'hq', FALSE)`);
        } catch { dupCodeBlocked = true; }
        assert(dupCodeBlocked, 'uq_branches_org_code must reject case-insensitive duplicate code');

        await pg.query(`UPDATE users SET branch_role = 'MAIN_ADMIN' WHERE id = 'u1'`);
        let dupAdminBlocked = false;
        try {
          await pg.query(`UPDATE users SET branch_role = 'MAIN_ADMIN' WHERE id = 'u2'`);
        } catch { dupAdminBlocked = true; }
        assert(dupAdminBlocked, 'uq_users_one_main_admin_per_org must reject 2nd active MAIN_ADMIN');

        // Rollback & confirm ZERO legacy rows lost
        await pg.exec(rbSql);
        const [rOrg, rUsr, rRec, rAct, rDoc, rAud, rNot] = await Promise.all([
          pg.query<any>(`SELECT COUNT(*)::int AS c FROM organizations`),
          pg.query<any>(`SELECT COUNT(*)::int AS c FROM users`),
          pg.query<any>(`SELECT COUNT(*)::int AS c FROM custom_records`),
          pg.query<any>(`SELECT COUNT(*)::int AS c FROM activities`),
          pg.query<any>(`SELECT COUNT(*)::int AS c FROM documents`),
          pg.query<any>(`SELECT COUNT(*)::int AS c FROM audit_logs`),
          pg.query<any>(`SELECT COUNT(*)::int AS c FROM notifications`)
        ]);
        assert(rOrg.rows[0].c === 1 && rUsr.rows[0].c === 2 && rRec.rows[0].c === 1 && rAct.rows[0].c === 1 && rDoc.rows[0].c === 1 && rAud.rows[0].c === 1 && rNot.rows[0].c === 1, 'Rollback must preserve 100% of legacy data');

        // Re-apply forward cleanly
        await pg.exec(fwdSql);
        return 'Forward(x2 idempotent) + 3 DB unique constraints verified + Rollback(0 legacy rows lost) + Re-apply PASS';
      } finally {
        await pg.close();
        try { fs.rmSync(migDir, { recursive: true, force: true }); } catch {}
      }
    });
  } finally {
    for (const f of [docAFile, docBFile, docOrgBFile]) {
      try { fs.unlinkSync(path.join(uploadsDir, f)); } catch {}
    }
    server.close();
    await disconnectPostgres();
    try { fs.rmSync(tempDbDir, { recursive: true, force: true }); } catch {}
  }

  console.log('\n================================================================');
  console.log(`  PHASE 6 SECURITY & CONCURRENCY RESULT: ${passed}/${passed + failed} PASSED, ${failed} FAILED`);
  console.log('================================================================\n');

  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal Phase 6 test error:', err);
  process.exit(1);
});
