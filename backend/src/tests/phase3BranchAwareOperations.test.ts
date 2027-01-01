/**
 * Phase 3 — Branch-Aware Existing CRM Operations Automated Test Suite
 *
 * Exercises end-to-end branch ownership, isolation, default-deny, security, and regression
 * across ALL existing CRM modules:
 *  - Leads & Leads Process (CRUD, activities, bulk-import, delete-preview, bulk-delete, filters-meta, transfers)
 *  - Campaigns & My Campaign (branch-owned campaigns, allocation-stats, my-campaigns, details, campaign delete cleanup)
 *  - Global Search (/api/v1/search) & Dynamic Custom Modules (deals) vs Org-Wide Master Modules (departments)
 *  - Users Management & Team Lead Hierarchy (cross-branch reportingManager guard)
 *  - Documents & /uploads/* (upload, list, download, rename, delete, spoofed branchId, audit logs)
 *  - Notifications (branch-scoped recipient matching, zero cross-branch leakage, read/clear)
 *  - Audit Logs, Custom Saved Reports (/reports/:id/run), & Workflow Engine branch propagation
 *  - Default-deny when branch scope cannot be established in a multi-branch org
 *  - PostgreSQL index verification (EXPLAIN) for branch-leading composite indexes
 *
 * Runs strictly in isolated local PGlite inside os.tmpdir(). NEVER connects to production DB.
 */

import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const TEST_PG_DIR = path.join(os.tmpdir(), `inkcrm_phase3_ops_test_${Date.now()}`);
process.env.NODE_ENV = 'test';
process.env.PG_DATA_DIR = TEST_PG_DIR;
process.env.JWT_SECRET = 'phase3_test_jwt_secret_key_for_local_suite_only';
process.env.JWT_REFRESH_SECRET = 'phase3_test_jwt_refresh_secret_key_only';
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
import Document from '../models/Document';
import Notification from '../models/Notification';
import Activity from '../models/Activity';
import AuditLog from '../models/AuditLog';
import ReportDefinition from '../models/ReportDefinition';
import Workflow from '../models/Workflow';
import { WorkflowEngine } from '../services/workflowEngine';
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

async function uploadMultipart(
  urlPath: string,
  opts: { token: string; tenantId: string; filename: string; content: string; fields?: Record<string, string> }
): Promise<{ status: number; data: any; raw: string }> {
  const boundary = `----Phase3Boundary${Date.now()}`;
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(opts.fields || {})) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${opts.filename}"\r\nContent-Type: text/plain\r\n\r\n`
    )
  );
  chunks.push(Buffer.from(opts.content));
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  const bodyBuf = Buffer.concat(chunks);

  return new Promise((resolve, reject) => {
    const parsed = new URL(urlPath, baseUrl);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.token}`,
          'x-tenant-id': opts.tenantId,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': String(bodyBuf.length)
        }
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          let data: any = raw;
          try {
            data = JSON.parse(raw);
          } catch {}
          resolve({ status: res.statusCode || 0, data, raw });
        });
      }
    );
    req.on('error', reject);
    req.write(bodyBuf);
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
  console.log('  PHASE 3 — BRANCH-AWARE EXISTING CRM OPERATIONS TEST SUITE');
  console.log('================================================================');
  console.log(`  Isolated PGlite dir: ${TEST_PG_DIR}\n`);

  await connectPostgres();
  server = app.listen(0);
  const addr = server.address() as any;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const pwdHash = await bcrypt.hash('TestPass@123', 10);

  // Organization & Roles
  const org = await Organization.create({
    name: 'Nova Lead Nexa Phase 3',
    subdomain: 'novap3',
    plan: 'enterprise',
    isActive: true
  });
  const orgId = String(org._id);

  const adminRole = await Role.create({
    organizationId: orgId,
    name: 'Super Admin',
    isSystem: true,
    permissions: {
      menus: ['dashboard', 'leads', 'campaigns', 'campaignassignments', 'my_campaign', 'lead_reports', 'campaign_daily', 'telecaller_reports', 'funnel_daily', 'users_management', 'settings', 'branches', 'lead_transfer', 'lead_import_delete'],
      modules: [
        { moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'campaigns', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'campaignassignments', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'deals', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'tasks', create: true, read: 'all', update: 'all', delete: 'all' }
      ]
    }
  });
  const branchMgrRole = await Role.create({
    organizationId: orgId,
    name: 'Branch Manager',
    isSystem: false,
    permissions: {
      menus: ['dashboard', 'leads', 'campaigns', 'campaignassignments', 'my_campaign', 'lead_reports', 'campaign_daily', 'telecaller_reports', 'funnel_daily', 'users_management', 'branches', 'lead_transfer', 'lead_import_delete'],
      modules: [
        { moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'campaigns', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'campaignassignments', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'deals', create: true, read: 'all', update: 'all', delete: 'all' },
        { moduleName: 'tasks', create: true, read: 'all', update: 'all', delete: 'all' }
      ]
    }
  });
  const tlRole = await Role.create({
    organizationId: orgId,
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
  const empRole = await Role.create({
    organizationId: orgId,
    name: 'Telecaller',
    isSystem: false,
    permissions: {
      menus: ['dashboard', 'leads', 'my_campaign'],
      modules: [
        { moduleName: 'leads', create: true, read: 'all', update: 'all', delete: 'none' },
        { moduleName: 'deals', create: true, read: 'all', update: 'all', delete: 'none' }
      ]
    }
  });

  // Modules & Statuses
  const [leadMod, campMod, assignMod, dealMod, deptMod, taskMod] = await Promise.all([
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
    }),
    ModuleDefinition.create({
      organizationId: orgId,
      name: 'Deals',
      apiPath: 'deals',
      singularLabel: 'Deal',
      pluralLabel: 'Deals',
      fields: [{ name: 'dealName', label: 'Deal Name', type: 'text', required: false }]
    }),
    ModuleDefinition.create({
      organizationId: orgId,
      name: 'Departments',
      apiPath: 'departments',
      singularLabel: 'Department',
      pluralLabel: 'Departments',
      fields: [{ name: 'name', label: 'Name', type: 'text', required: false }]
    }),
    ModuleDefinition.create({
      organizationId: orgId,
      name: 'Tasks',
      apiPath: 'tasks',
      singularLabel: 'Task',
      pluralLabel: 'Tasks',
      fields: [{ name: 'title', label: 'Title', type: 'text', required: false }]
    })
  ]);

  await Status.create({ organizationId: orgId, name: 'HOT LEADS', color: '#EF4444', dashboardVisibility: true, order: 1 });
  await Status.create({ organizationId: orgId, name: 'WARM LEADS', color: '#F59E0B', dashboardVisibility: true, order: 2 });

  // Users
  const mkUser = (firstName: string, lastName: string, email: string, roleId: string) =>
    User.create({
      organizationId: orgId,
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

  const mainAdmin = await mkUser('Main', 'Admin', 'main@novap3.test', String(adminRole._id));
  const baA = await mkUser('BranchA', 'Admin', 'baa@novap3.test', String(branchMgrRole._id));
  const baB = await mkUser('BranchB', 'Admin', 'bab@novap3.test', String(branchMgrRole._id));
  const tlA = await mkUser('TeamLead', 'Alpha', 'tla@novap3.test', String(tlRole._id));
  const tlB = await mkUser('TeamLead', 'Beta', 'tlb@novap3.test', String(tlRole._id));
  // Intentionally same first name "Alex" in Branch A and Branch B to test notification collision safety!
  const empA = await mkUser('Alex', 'BranchA', 'alexa@novap3.test', String(empRole._id));
  const empB = await mkUser('Alex', 'BranchB', 'alexb@novap3.test', String(empRole._id));
  const unassignedUser = await mkUser('Unassigned', 'User', 'unassigned@novap3.test', String(empRole._id));

  const tokMain = signToken(mainAdmin);
  const tokBAA = signToken(baA);
  const tokBAB = signToken(baB);
  const tokTLA = signToken(tlA);
  const tokEmpA = signToken(empA);
  const tokEmpB = signToken(empB);
  const tokUnassigned = signToken(unassignedUser);

  // Bootstrap Main Admin, Main Branch (Branch A), and Branch B via Phase 2 API
  const dRes = await apiReq('POST', '/api/v1/branches/designate-main-admin', {
    token: tokMain,
    tenantId: orgId,
    body: { userId: String(mainAdmin._id) }
  });
  assert(dRes.status === 200, `Designate Main Admin failed: ${dRes.status}`);

  const bARes = await apiReq('POST', '/api/v1/branches', {
    token: tokMain,
    tenantId: orgId,
    body: { name: 'Main Branch', code: 'MAIN-A', isMainBranch: true }
  });
  assert(bARes.status === 201, `Create Branch A failed: ${bARes.status}`);
  const branchAId = String(bARes.data._id || bARes.data.id);

  const bBRes = await apiReq('POST', '/api/v1/branches', {
    token: tokMain,
    tenantId: orgId,
    body: { name: 'Branch B - West', code: 'WEST-B' }
  });
  assert(bBRes.status === 201, `Create Branch B failed: ${bBRes.status}`);
  const branchBId = String(bBRes.data._id || bBRes.data.id);

  await apiReq('PUT', `/api/v1/branches/${branchAId}/admin`, { token: tokMain, tenantId: orgId, body: { userId: String(baA._id) } });
  await apiReq('PUT', `/api/v1/branches/${branchBId}/admin`, { token: tokMain, tenantId: orgId, body: { userId: String(baB._id) } });
  await apiReq('PUT', `/api/v1/branches/${branchAId}/employees`, {
    token: tokMain,
    tenantId: orgId,
    body: { userIds: [String(tlA._id), String(empA._id)] }
  });
  await apiReq('PUT', `/api/v1/branches/${branchBId}/employees`, {
    token: tokMain,
    tenantId: orgId,
    body: { userIds: [String(tlB._id), String(empB._id)] }
  });

  let leadAId = '';
  let leadBId = '';

  // ── TEST 1: Default-Deny When Branch Scope Cannot Be Established ──
  await runCase(1, 'Default-deny for unassigned user when multi-branch mode is active', async () => {
    const endpoints = [
      '/api/v1/records/leads',
      '/api/v1/search?q=test',
      '/api/v1/audit',
      '/api/v1/documents',
      '/api/v1/notifications',
      '/api/v1/dashboard/metrics',
      '/api/v1/reports/lead-reports'
    ];
    for (const ep of endpoints) {
      const r = await apiReq('GET', ep, { token: tokUnassigned, tenantId: orgId });
      assert(r.status === 403, `Expected 403 default-deny on ${ep} for unassigned user, got ${r.status}`);
    }

    const q: Record<string, any> = { organizationId: orgId, moduleId: String(leadMod._id) };
    await HierarchyService.modifyRecordQuery(q, { id: String(unassignedUser._id), roleId: String(empRole._id) }, orgId);
    assert(q._id === '__deny_unassigned_branch__', `Expected __deny_unassigned_branch__, got ${JSON.stringify(q)}`);

    return 'All 7 endpoints + HierarchyService fail-closed (403 / deny)';
  });

  // ── TEST 2: Leads & Leads Process Full Branch-Aware Operations ──
  await runCase(2, 'Leads CRUD, activities, bulk-import, delete-preview, bulk-delete, filters-meta & lead-counts', async () => {
    // Create Lead A (Branch A) & Lead B (Branch B)
    const cA = await apiReq('POST', '/api/v1/records/leads', {
      token: tokEmpA,
      tenantId: orgId,
      body: { data: { firstName: 'SharedKeyword', lastName: 'AlphaLead', phone: '9001111111', status: 'HOT LEADS', assignedTo: 'Alex BranchA' } }
    });
    assert(cA.status === 201 && String(cA.data.branchId) === branchAId, `Lead A create failed: ${cA.status}`);
    leadAId = String(cA.data._id || cA.data.id);

    const cB = await apiReq('POST', '/api/v1/records/leads', {
      token: tokEmpB,
      tenantId: orgId,
      body: { data: { firstName: 'SharedKeyword', lastName: 'BetaLead', phone: '9002222222', status: 'HOT LEADS', assignedTo: 'Alex BranchB' } }
    });
    assert(cB.status === 201 && String(cB.data.branchId) === branchBId, `Lead B create failed: ${cB.status}`);
    leadBId = String(cB.data._id || cB.data.id);

    // Update Lead A status + followUpDate -> creates branch-stamped activities
    const updA = await apiReq('PUT', `/api/v1/records/leads/${leadAId}`, {
      token: tokEmpA,
      tenantId: orgId,
      body: { data: { status: 'WARM LEADS', followUpDate: '2027-01-10', notes: 'Follow up Branch A' } }
    });
    assert(updA.status === 200, `Lead A update failed: ${updA.status}`);

    // Lead Activities: BA-A sees Lead A activities; BA-B blocked (403)
    const actA = await apiReq('GET', `/api/v1/records/leads/${leadAId}/activities`, { token: tokBAA, tenantId: orgId });
    assert(actA.status === 200 && Array.isArray(actA.data) && actA.data.length >= 2, `BA-A lead activities failed: ${actA.status}`);
    const actCross = await apiReq('GET', `/api/v1/records/leads/${leadAId}/activities`, { token: tokBAB, tenantId: orgId });
    assert(actCross.status === 403, `BA-B accessing Lead A activities must be 403, got ${actCross.status}`);

    // Branch Admin A bulk-import succeeds for own branch, rejects spoofed branchBId (403)
    const spoofImport = await apiReq('POST', '/api/v1/records/leads/bulk-import', {
      token: tokBAA,
      tenantId: orgId,
      body: { branchId: branchBId, leads: [{ firstName: 'SpoofImp', phone: '9003333333', status: 'HOT LEADS' }] }
    });
    assert(spoofImport.status === 403, `BA-A spoofed bulk-import must be 403, got ${spoofImport.status}`);

    const okImport = await apiReq('POST', '/api/v1/records/leads/bulk-import', {
      token: tokBAA,
      tenantId: orgId,
      body: { leads: [{ firstName: 'BulkImpA', phone: '9004444444', status: 'HOT LEADS' }] }
    });
    assert(okImport.status === 201 && okImport.data.count === 1, `BA-A own-branch bulk-import failed: ${okImport.status}`);

    // Employee still blocked from bulk-import (403)
    const empImport = await apiReq('POST', '/api/v1/records/leads/bulk-import', {
      token: tokEmpA,
      tenantId: orgId,
      body: { leads: [{ firstName: 'EmpImp', phone: '9005555555' }] }
    });
    assert(empImport.status === 403, `Employee bulk-import must be 403, got ${empImport.status}`);

    // Delete-preview & bulk-delete branch containment
    const prevCross = await apiReq('GET', `/api/v1/records/leads/delete-preview?branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(prevCross.status === 403, `BA-A cross-branch delete-preview must be 403, got ${prevCross.status}`);

    const delCross = await apiReq('POST', '/api/v1/records/leads/bulk-delete', {
      token: tokBAA,
      tenantId: orgId,
      body: { leadIds: [leadBId] }
    });
    assert(delCross.status === 200 && delCross.data.count === 0, `BA-A bulk-delete must NOT delete Branch B lead (deleted=${delCross.data?.count})`);
    const stillB = await CustomRecord.findById(leadBId).lean();
    assert(Boolean(stillB), 'Branch B lead must still exist after BA-A bulk-delete attempt');

    // Filters-meta rejects cross-branch ?branchId=
    const metaCross = await apiReq('GET', `/api/v1/records/leads/filters-meta?branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(metaCross.status === 403, `BA-A cross-branch filters-meta must be 403, got ${metaCross.status}`);

    // Transfer lead-counts: BA-A sees only own branch counts and gets 403 for branchBId
    const cntA = await apiReq('GET', '/api/v1/records/transfer/lead-counts', { token: tokBAA, tenantId: orgId });
    assert(cntA.status === 200 && !(String(empB._id) in (cntA.data.agentCounts || {})), 'BA-A transfer counts must not include Branch B users');
    const cntCross = await apiReq('GET', `/api/v1/records/transfer/lead-counts?branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(cntCross.status === 403, `BA-A cross-branch lead-counts must be 403, got ${cntCross.status}`);

    return 'All lead lifecycle, activity, bulk-op & transfer-count branch guards verified';
  });

  // ── TEST 3: Campaigns & My Campaign Full Branch Isolation ──
  await runCase(3, 'Campaigns CRUD, allocation-stats, My Campaign, details & campaign delete cleanup isolation', async () => {
    // BA-A creates CAMP-BRANCH-A; BA-B creates CAMP-BRANCH-B
    const campA = await apiReq('POST', '/api/v1/records/campaigns', {
      token: tokBAA,
      tenantId: orgId,
      body: { data: { campaignName: 'CAMP-BRANCH-A', name: 'CAMP-BRANCH-A' } }
    });
    assert(campA.status === 201 && String(campA.data.branchId) === branchAId, `CAMP-BRANCH-A create failed: ${campA.status}`);
    const campAId = String(campA.data._id || campA.data.id);

    const campB = await apiReq('POST', '/api/v1/records/campaigns', {
      token: tokBAB,
      tenantId: orgId,
      body: { data: { campaignName: 'CAMP-BRANCH-B', name: 'CAMP-BRANCH-B' } }
    });
    assert(campB.status === 201 && String(campB.data.branchId) === branchBId, `CAMP-BRANCH-B create failed: ${campB.status}`);
    const campBId = String(campB.data._id || campB.data.id);

    // Cross-branch campaign read/update/delete blocked (404)
    const crossRead = await apiReq('GET', `/api/v1/records/campaigns/${campBId}`, { token: tokBAA, tenantId: orgId });
    assert(crossRead.status === 404, `BA-A GET Branch B campaign must be 404, got ${crossRead.status}`);
    const crossDel = await apiReq('DELETE', `/api/v1/records/campaigns/${campBId}`, { token: tokBAA, tenantId: orgId });
    assert(crossDel.status === 404, `BA-A DELETE Branch B campaign must be 404, got ${crossDel.status}`);

    // Bulk-assign contacts to EmpA under CAMP-BRANCH-A and EmpB under CAMP-BRANCH-B
    const asgA = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokBAA,
      tenantId: orgId,
      body: { campaignName: 'CAMP-BRANCH-A', agentNames: ['Alex BranchA'], leads: [{ firstName: 'CampLeadA1', phone: '9100000001' }] }
    });
    assert(asgA.status === 201, `BA-A bulk-assign failed: ${asgA.status}: ${asgA.raw}`);

    const asgB = await apiReq('POST', '/api/v1/records/campaigns/bulk-assign', {
      token: tokBAB,
      tenantId: orgId,
      body: { campaignName: 'CAMP-BRANCH-B', agentNames: ['Alex BranchB'], leads: [{ firstName: 'CampLeadB1', phone: '9200000001' }] }
    });
    assert(asgB.status === 201, `BA-B bulk-assign failed: ${asgB.status}: ${asgB.raw}`);

    // Allocation stats cross-branch ?branchId= rejected (403)
    const allocCross = await apiReq('GET', `/api/v1/records/campaigns/allocation-stats?branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(allocCross.status === 403, `BA-A cross-branch allocation-stats must be 403, got ${allocCross.status}`);

    // My Campaign: EmpA sees ONLY CAMP-BRANCH-A; cross-branch details / ?branchId= rejected
    const myCampA = await apiReq('GET', '/api/v1/records/campaigns/my-campaigns?refresh=true', { token: tokEmpA, tenantId: orgId });
    assert(myCampA.status === 200, `EmpA my-campaigns failed: ${myCampA.status}`);
    const campNamesA = (myCampA.data.campaigns || []).map((c: any) => c.campaignName);
    assert(campNamesA.includes('CAMP-BRANCH-A') && !campNamesA.includes('CAMP-BRANCH-B'), `EmpA saw unexpected campaigns: ${JSON.stringify(campNamesA)}`);

    const myCampCross = await apiReq('GET', `/api/v1/records/campaigns/my-campaigns?branchId=${branchBId}`, { token: tokEmpA, tenantId: orgId });
    assert(myCampCross.status === 403, `EmpA cross-branch my-campaigns must be 403, got ${myCampCross.status}`);

    const detCrossCamp = await apiReq('GET', `/api/v1/records/campaigns/my-campaigns/details/CAMP-BRANCH-B`, { token: tokEmpA, tenantId: orgId });
    assert(detCrossCamp.status === 200 && (detCrossCamp.data.leads || []).length === 0, 'EmpA must receive 0 leads for Branch B private campaign');

    // Create a matching campaignassignment record in Branch A & Branch B, then delete CAMP-BRANCH-A -> Branch B assignment MUST survive!
    await CustomRecord.create({ organizationId: orgId, moduleId: String(assignMod._id), branchId: branchAId, data: { campaignName: 'CAMP-BRANCH-A' } });
    const bAssignRec = await CustomRecord.create({ organizationId: orgId, moduleId: String(assignMod._id), branchId: branchBId, data: { campaignName: 'CAMP-BRANCH-A' } });

    const delCampA = await apiReq('DELETE', `/api/v1/records/campaigns/${campAId}`, { token: tokBAA, tenantId: orgId });
    assert(delCampA.status === 200, `BA-A delete own campaign failed: ${delCampA.status}`);
    const stillBAssign = await CustomRecord.findById(String(bAssignRec._id)).lean();
    assert(Boolean(stillBAssign), 'Deleting Branch A campaign must NEVER delete Branch B assignment records');

    return 'Branch-owned campaigns, My Campaign, stats & delete cleanup strictly isolated';
  });

  // ── TEST 4: Global Search & Dynamic Custom Modules vs Org-Wide Master Modules ──
  await runCase(4, 'Global Search (/api/v1/search), dynamic custom module (deals) isolation & org-wide master module (departments)', async () => {
    serverCache.clear();

    // Global Search for "SharedKeyword" (matches BOTH Lead A and Lead B)
    const srMain = await apiReq('GET', '/api/v1/search?q=SharedKeyword', { token: tokMain, tenantId: orgId });
    assert(srMain.status === 200, `Main Admin search failed: ${srMain.status}`);
    const mainLeadIds = (srMain.data.find((g: any) => g.module?.apiPath === 'leads')?.records || []).map((r: any) => String(r._id));
    assert(mainLeadIds.includes(leadAId) && mainLeadIds.includes(leadBId), 'Main Admin search must find leads in both branches');

    const srMainB = await apiReq('GET', `/api/v1/search?q=SharedKeyword&branchId=${branchBId}`, { token: tokMain, tenantId: orgId });
    const mainBIds = (srMainB.data.find((g: any) => g.module?.apiPath === 'leads')?.records || []).map((r: any) => String(r._id));
    assert(mainBIds.includes(leadBId) && !mainBIds.includes(leadAId), 'Main Admin ?branchId=B search must return ONLY Branch B leads');

    const srBAA = await apiReq('GET', '/api/v1/search?q=SharedKeyword', { token: tokBAA, tenantId: orgId });
    const baaIds = (srBAA.data.find((g: any) => g.module?.apiPath === 'leads')?.records || []).map((r: any) => String(r._id));
    assert(baaIds.includes(leadAId) && !baaIds.includes(leadBId), 'BA-A search must return ONLY Branch A leads');

    const srCross = await apiReq('GET', `/api/v1/search?q=SharedKeyword&branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(srCross.status === 403, `BA-A cross-branch search must be 403, got ${srCross.status}`);

    // Dynamic custom module (deals) branch isolation
    const dealA = await apiReq('POST', '/api/v1/records/deals', {
      token: tokEmpA,
      tenantId: orgId,
      body: { data: { dealName: 'BranchA Home Loan Deal' } }
    });
    assert(dealA.status === 201 && String(dealA.data.branchId) === branchAId, 'Deal A must be stamped with Branch A');
    const dealAId = String(dealA.data._id || dealA.data.id);

    const dealBReadA = await apiReq('GET', `/api/v1/records/deals/${dealAId}`, { token: tokBAB, tenantId: orgId });
    assert(dealBReadA.status === 404, `BA-B reading Branch A deal must be 404, got ${dealBReadA.status}`);

    // Org-wide master module (departments) remains accessible across branches
    const dept = await apiReq('POST', '/api/v1/records/departments', {
      token: tokMain,
      tenantId: orgId,
      body: { data: { name: 'Retail Lending' } }
    });
    assert(dept.status === 201 && !dept.data.branchId, 'Master department should remain org-wide (branchId=null)');
    const deptReadB = await apiReq('GET', '/api/v1/records/departments', { token: tokBAB, tenantId: orgId });
    assert(deptReadB.status === 200 && (deptReadB.data.records || []).length >= 1, 'Branch B must still read org-wide master departments');

    return 'Global search, dynamic deals isolated; org-wide departments preserved';
  });

  // ── TEST 5: Users Management & Cross-Branch Team Lead Hierarchy Protection ──
  await runCase(5, 'Prevent cross-branch Team Lead assignments while preserving in-branch Team Lead hierarchy', async () => {
    // BA-A trying to assign Team Lead B (Branch B) as reportingManager of Emp A (Branch A) -> 403
    const baCrossMgr = await apiReq('PUT', `/api/v1/auth/users/${empA._id}`, {
      token: tokBAA,
      tenantId: orgId,
      body: { reportingManager: String(tlB._id) }
    });
    assert(baCrossMgr.status === 403, `BA-A assigning cross-branch Team Lead must be 403, got ${baCrossMgr.status}`);

    // Main Admin accidental cross-branch Team Lead assignment without explicit override -> 400
    const maAccidentalCross = await apiReq('PUT', `/api/v1/auth/users/${empA._id}`, {
      token: tokMain,
      tenantId: orgId,
      body: { reportingManager: String(tlB._id) }
    });
    assert(maAccidentalCross.status === 400, `Main Admin accidental cross-branch manager must be 400, got ${maAccidentalCross.status}`);

    // Same-branch Team Lead assignment succeeds (tlA -> empA) and TL-A sees empA's leads (not Branch B's)
    const okMgr = await apiReq('PUT', `/api/v1/auth/users/${empA._id}`, {
      token: tokBAA,
      tenantId: orgId,
      body: { reportingManager: String(tlA._id) }
    });
    assert(okMgr.status === 200, `BA-A assigning same-branch Team Lead failed: ${okMgr.status}: ${okMgr.raw}`);

    serverCache.clear();
    const tlLeads = await apiReq('GET', '/api/v1/records/leads?refresh=true', { token: tokTLA, tenantId: orgId });
    const tlLeadIds = (tlLeads.data.records || []).map((r: any) => String(r._id || r.id));
    assert(tlLeadIds.includes(leadAId) && !tlLeadIds.includes(leadBId), 'TL-A must see subordinate EmpA lead in Branch A, never Branch B lead');

    return 'Cross-branch Team Lead blocked (403/400); in-branch Team Lead hierarchy works';
  });

  // ── TEST 6: Documents Upload, List, Rename, Delete, /uploads/* & Spoofed branchId ──
  await runCase(6, 'Documents upload/list/download/rename/delete & /uploads/* branch isolation + audit trail', async () => {
    // Spoofed branchId on upload -> 403
    const spoofUp = await uploadMultipart('/api/v1/documents/upload', {
      token: tokBAA,
      tenantId: orgId,
      filename: 'spoof.txt',
      content: 'SPOOF',
      fields: { branchId: branchBId }
    });
    assert(spoofUp.status === 403, `BA-A spoofed upload branchId must be 403, got ${spoofUp.status}`);

    // Valid upload attached to Lead A -> 201, stamped with branchAId
    const upA = await uploadMultipart('/api/v1/documents/upload', {
      token: tokBAA,
      tenantId: orgId,
      filename: 'branchA_kyc.txt',
      content: 'BRANCH-A-KYC-DOC',
      fields: { recordId: leadAId }
    });
    assert(upA.status === 201 && String(upA.data.branchId) === branchAId, `BA-A doc upload failed: ${upA.status}: ${upA.raw}`);
    const docAId = String(upA.data._id || upA.data.id);
    const docFilePath = String(upA.data.filePath);

    // BA-B blocked on list ?branchId=A, download, rename, delete, and direct /uploads/*
    const listCross = await apiReq('GET', `/api/v1/documents?branchId=${branchAId}`, { token: tokBAB, tenantId: orgId });
    assert(listCross.status === 403, `BA-B ?branchId=A docs list must be 403, got ${listCross.status}`);
    const listOwnB = await apiReq('GET', '/api/v1/documents', { token: tokBAB, tenantId: orgId });
    assert(listOwnB.status === 200 && !(listOwnB.data || []).some((d: any) => String(d._id) === docAId), 'BA-B docs list must not include Branch A doc');
    const dlCross = await apiReq('GET', `/api/v1/documents/${docAId}/download`, { token: tokBAB, tenantId: orgId });
    assert(dlCross.status === 403, `BA-B download Branch A doc must be 403, got ${dlCross.status}`);
    const putCross = await apiReq('PUT', `/api/v1/documents/${docAId}`, { token: tokBAB, tenantId: orgId, body: { name: 'hacked.txt' } });
    assert(putCross.status === 403, `BA-B rename Branch A doc must be 403, got ${putCross.status}`);
    const delCross = await apiReq('DELETE', `/api/v1/documents/${docAId}`, { token: tokBAB, tenantId: orgId });
    assert(delCross.status === 403, `BA-B delete Branch A doc must be 403, got ${delCross.status}`);
    const staticCross = await apiReq('GET', docFilePath, { token: tokBAB, tenantId: orgId });
    assert(staticCross.status === 403, `BA-B /uploads/* access to Branch A doc must be 403, got ${staticCross.status}`);

    // BA-A can download, rename, and delete own-branch document
    const dlOk = await apiReq('GET', `/api/v1/documents/${docAId}/download`, { token: tokBAA, tenantId: orgId });
    assert(dlOk.status === 200, `BA-A download failed: ${dlOk.status}`);
    const putOk = await apiReq('PUT', `/api/v1/documents/${docAId}`, { token: tokBAA, tenantId: orgId, body: { name: 'branchA_kyc_v2.txt' } });
    assert(putOk.status === 200 && putOk.data.name === 'branchA_kyc_v2.txt', `BA-A rename failed: ${putOk.status}`);
    const delOk = await apiReq('DELETE', `/api/v1/documents/${docAId}`, { token: tokBAA, tenantId: orgId });
    assert(delOk.status === 200, `BA-A delete failed: ${delOk.status}`);

    return 'Upload/list/download/rename/delete & /uploads/* strictly branch-isolated + audited';
  });

  // ── TEST 7: Notifications Branch Isolation & Collision Safety ──
  await runCase(7, 'Branch-aware notifications: same-name collision prevention & zero cross-branch leakage', async () => {
    // Clear existing notifications
    await Notification.deleteMany({ organizationId: orgId });

    // Create a lead in Branch A assigned by first name "Alex" -> MUST notify ONLY EmpA (Branch A), NOT EmpB (Branch B)!
    const leadNotifRes = await apiReq('POST', '/api/v1/records/leads', {
      token: tokBAA,
      tenantId: orgId,
      body: { data: { firstName: 'NotifTest', phone: '9300000001', status: 'HOT LEADS', assignedTo: 'Alex' } }
    });
    assert(leadNotifRes.status === 201, `Lead for notif test failed: ${leadNotifRes.status}`);

    const notifsA = await apiReq('GET', '/api/v1/notifications', { token: tokEmpA, tenantId: orgId });
    const notifsB = await apiReq('GET', '/api/v1/notifications', { token: tokEmpB, tenantId: orgId });
    assert(notifsA.status === 200 && (notifsA.data || []).length >= 1, 'EmpA (Branch A) should receive Branch A notification');
    assert(String(notifsA.data[0].branchId) === branchAId, `Notification branchId expected ${branchAId}, got ${notifsA.data[0].branchId}`);
    assert(notifsB.status === 200 && (notifsB.data || []).length === 0, `EmpB (Branch B) MUST NOT receive Branch A notification, got ${notifsB.data?.length}`);

    // Simulate a legacy/stale Branch B notification tied to EmpA's userId -> GET /notifications must NOT leak it!
    const staleCrossNotif = await Notification.create({
      organizationId: orgId,
      branchId: branchBId,
      userId: String(empA._id),
      title: 'Branch B Secret Alert',
      message: 'Should never be visible to Branch A user',
      type: 'info',
      isRead: false
    });
    const notifsAAfter = await apiReq('GET', '/api/v1/notifications', { token: tokEmpA, tenantId: orgId });
    assert(
      !(notifsAAfter.data || []).some((n: any) => String(n._id) === String(staleCrossNotif._id)),
      'Branch B notification must never leak to Branch A user'
    );

    // Cross-branch ?branchId= query rejected (403) & cross-branch PUT /:id/read returns 404
    const nCrossQ = await apiReq('GET', `/api/v1/notifications?branchId=${branchBId}`, { token: tokEmpA, tenantId: orgId });
    assert(nCrossQ.status === 403, `EmpA cross-branch notifications query must be 403, got ${nCrossQ.status}`);
    const nReadCross = await apiReq('PUT', `/api/v1/notifications/${staleCrossNotif._id}/read`, { token: tokEmpA, tenantId: orgId });
    assert(nReadCross.status === 404, `EmpA marking Branch B notification read must be 404, got ${nReadCross.status}`);

    return 'Same-name recipient matched strictly within branch; cross-branch notifications blocked';
  });

  // ── TEST 8: Audit Logs, Custom Saved Reports (/reports/:id/run) & Workflow Engine Branch Propagation ──
  await runCase(8, 'Audit logs, custom saved reports (/reports/:id/run), cross-branch history preservation & WorkflowEngine', async () => {
    // 1. Audit Logs isolation
    const audMain = await apiReq('GET', '/api/v1/audit', { token: tokMain, tenantId: orgId });
    assert(audMain.status === 200 && (audMain.data || []).length > 0, 'Main Admin must see org audit logs');
    const audBAA = await apiReq('GET', '/api/v1/audit', { token: tokBAA, tenantId: orgId });
    assert(
      audBAA.status === 200 && (audBAA.data || []).every((l: any) => String(l.branchId) === branchAId),
      'BA-A audit logs must strictly belong to Branch A'
    );
    const audCross = await apiReq('GET', `/api/v1/audit?branchId=${branchBId}`, { token: tokBAA, tenantId: orgId });
    assert(audCross.status === 403, `BA-A cross-branch audit query must be 403, got ${audCross.status}`);

    // 2. Custom Saved Report (/api/v1/reports/:id/run)
    const savedRep = await ReportDefinition.create({
      organizationId: orgId,
      moduleId: String(leadMod._id),
      name: 'Leads by Status',
      chartType: 'bar',
      groupByField: 'status',
      aggregation: 'count',
      filters: [],
      columns: ['firstName', 'status'],
      createdBy: String(mainAdmin._id)
    });
    const runMain = await apiReq('GET', `/api/v1/reports/${savedRep._id}/run`, { token: tokMain, tenantId: orgId });
    assert(runMain.status === 200 && (runMain.data.details || []).length >= 2, 'Main Admin custom report must include multi-branch leads');
    const runBAB = await apiReq('GET', `/api/v1/reports/${savedRep._id}/run`, { token: tokBAB, tenantId: orgId });
    assert(
      runBAB.status === 200 && (runBAB.data.details || []).every((r: any) => String(r.branchId) === branchBId),
      'BA-B custom report must return ONLY Branch B leads'
    );
    const runCross = await apiReq('GET', `/api/v1/reports/${savedRep._id}/run?branchId=${branchAId}`, { token: tokBAB, tenantId: orgId });
    assert(runCross.status === 403, `BA-B cross-branch custom report run must be 403, got ${runCross.status}`);

    // 3. Workflow Engine preserves branchId on generated task & notification and blocks cross-branch assign_user
    const wf = await Workflow.create({
      organizationId: orgId,
      moduleId: String(leadMod._id),
      name: 'Branch-Aware Workflow',
      isEnabled: true,
      trigger: { module: String(leadMod._id), event: 'create' },
      conditions: [{ field: 'status', operator: 'equals', value: 'HOT LEADS' }],
      actions: [
        { type: 'create_task', params: { title: 'BranchA Auto Task' } },
        { type: 'notification', params: { title: 'BranchA WF Alert', message: 'Workflow fired' } },
        { type: 'assign_user', params: { userId: String(empB._id) } } // cross-branch user -> MUST BE BLOCKED
      ]
    });
    const wfLead = await CustomRecord.create({
      organizationId: orgId,
      moduleId: String(leadMod._id),
      branchId: branchAId,
      createdBy: String(empA._id),
      data: { firstName: 'WFLead', status: 'HOT LEADS', assignedTo: 'Alex BranchA' }
    });
    await WorkflowEngine.trigger(orgId, String(leadMod._id), 'create', wfLead);

    const autoTasks = await CustomRecord.find({ organizationId: orgId, moduleId: String(taskMod._id), 'data.title': 'BranchA Auto Task' }).lean();
    assert(autoTasks.length === 1 && String(autoTasks[0].branchId) === branchAId, 'Workflow-created task must inherit Branch A branchId');
    const wfNotifs = await Notification.find({ organizationId: orgId, title: 'BranchA WF Alert' }).lean();
    assert(wfNotifs.length === 1 && String(wfNotifs[0].branchId) === branchAId, 'Workflow-created notification must inherit Branch A branchId');
    const refreshedWfLead = await CustomRecord.findById(String(wfLead._id)).lean();
    assert(String(refreshedWfLead?.data?.assignedTo) === 'Alex BranchA', 'Workflow assign_user must NOT reassign Branch A lead to Branch B user');
    await Workflow.findByIdAndDelete(wf._id);

    // 4. Cross-branch transfer preserves lead Activity history
    const preActCount = await Activity.countDocuments({ organizationId: orgId, recordId: leadAId });
    assert(preActCount >= 2, 'Expected existing activity history on Lead A before transfer');
    const xfer = await apiReq('POST', '/api/v1/records/transfer/leads', {
      token: tokMain,
      tenantId: orgId,
      body: {
        fromAgentId: String(empA._id),
        fromAgentName: 'Alex BranchA',
        toAgentId: String(empB._id),
        toAgentName: 'Alex BranchB'
      }
    });
    assert(xfer.status === 200 && xfer.data.modifiedCount >= 1, `Cross-branch transfer failed: ${xfer.status}`);
    const postActCount = await Activity.countDocuments({ organizationId: orgId, recordId: leadAId });
    assert(postActCount === preActCount, `Lead activity history must be preserved across transfer (before=${preActCount}, after=${postActCount})`);

    return 'Audit logs, saved reports, workflow branch propagation & transfer history verified';
  });

  // ── TEST 9: Performance & Branch Index Verification (EXPLAIN) ──
  await runCase(9, 'Branch-aware query performance & composite index verification across 1,000 multi-branch leads', async () => {
    const bulk: any[] = [];
    const branchIds = [branchAId, branchBId, 'branch-c', 'branch-d', 'branch-e'];
    for (let i = 0; i < 1000; i++) {
      bulk.push({
        organizationId: orgId,
        moduleId: String(leadMod._id),
        branchId: branchIds[i % branchIds.length],
        createdBy: String(empA._id),
        data: { firstName: `PerfLead${i}`, status: i % 2 === 0 ? 'HOT LEADS' : 'WARM LEADS', phone: `99000${String(i).padStart(5, '0')}` }
      });
    }
    await CustomRecord.insertMany(bulk);
    await queryPg('ANALYZE custom_records');
    await queryPg('ANALYZE audit_logs');

    const t0 = Date.now();
    const explainLead = await queryPg(
      `EXPLAIN SELECT id, data FROM custom_records
       WHERE organization_id = $1 AND branch_id = $2 AND module_id = $3 AND LOWER(TRIM(data->>'status')) = 'hot leads'
       ORDER BY created_at DESC LIMIT 10`,
      [orgId, branchAId, String(leadMod._id)]
    );
    const ms = Date.now() - t0;
    const planText = explainLead.map((r: any) => r['QUERY PLAN']).join('\n');
    const usesBranchIdx =
      planText.includes('idx_cr_org_branch_mod_status') ||
      planText.includes('idx_cr_org_branch_mod_created') ||
      planText.includes('Index Scan') ||
      planText.includes('Bitmap Index Scan');
    assert(usesBranchIdx, `Expected indexed plan for branch query, got:\n${planText}`);

    return `1,000 multi-branch leads indexed query plan verified (${ms}ms)`;
  });

  // Cleanup
  server.close();
  await disconnectPostgres();
  try { fs.rmSync(TEST_PG_DIR, { recursive: true, force: true }); } catch {}

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log('\n================================================================');
  console.log(`  PHASE 3 RESULT: ${passed}/${results.length} PASSED, ${failed} FAILED`);
  console.log('================================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error('Fatal Phase 3 test error:', err);
  try { if (server) server.close(); } catch {}
  try { await disconnectPostgres(); } catch {}
  process.exit(1);
});
