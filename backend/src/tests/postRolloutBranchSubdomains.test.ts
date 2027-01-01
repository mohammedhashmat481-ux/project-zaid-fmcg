/**
 * Post-Rollout Enhancement — Branch Subdomain Routing, Security & Regression Test Suite
 * Runs strictly against isolated temporary PGlite databases (ZERO production DB access).
 */
import os from 'os';
import path from 'path';
import fs from 'fs';
import http from 'http';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const tempDbDir = path.join(os.tmpdir(), `inkcrm_branch_subdomains_${Date.now()}`);
process.env.PG_DATA_DIR = tempDbDir;
process.env.NODE_ENV = 'development';
process.env.DATABASE_URL = '';
process.env.POSTGRES_URL = '';
process.env.PRIMARY_APP_DOMAIN = 'novaleadnexa.in';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'subdomain_test_jwt_secret_64chars_abcdefghijklmnopqrstuvwxyz012345';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'subdomain_test_refresh_secret_64chars_0123456789abcdefghijkl';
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
import Status from '../models/Status';

let server: http.Server;
let port = 0;
let passed = 0;
let failed = 0;

function assert(cond: any, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function hostReq(
  method: string,
  reqPath: string,
  opts: { host?: string; xForwardedHost?: string; token?: string; tenantId?: string; body?: any } = {}
): Promise<{ status: number; data: any; raw: string }> {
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
  console.log('\n====================================================================');
  console.log('  POST-ROLLOUT ENHANCEMENT — BRANCH SUBDOMAINS & SECURITY TEST SUITE');
  console.log('====================================================================');
  console.log(`  Isolated PGlite dir: ${tempDbDir}\n`);

  await connectPostgres();
  server = app.listen(0);
  port = (server.address() as any).port;

  const pwd = 'BranchSubPass@123';
  const pwdHash = await bcrypt.hash(pwd, 10);

  // Org A & Org B
  const orgA = await Organization.create({ name: 'Nova Lead Nexa', subdomain: 'sales', isActive: true, maxBranches: 10 });
  const orgB = await Organization.create({ name: 'Other Org B', subdomain: 'otherorg', isActive: true, maxBranches: 10 });
  const orgAId = String(orgA._id);
  const orgBId = String(orgB._id);

  const [mainRoleA, empRoleA, mainRoleB] = await Promise.all([
    Role.create({
      organizationId: orgAId, name: 'Main Admin', isSystem: true,
      permissions: { menus: ['dashboard', 'leads', 'branches'], modules: [{ moduleName: 'Leads', create: true, read: 'all', update: true, delete: true }] }
    }),
    Role.create({
      organizationId: orgAId, name: 'Telecaller', isSystem: false,
      permissions: { menus: ['dashboard', 'leads'], modules: [{ moduleName: 'Leads', create: true, read: 'all', update: true, delete: false }] }
    }),
    Role.create({
      organizationId: orgBId, name: 'Main Admin', isSystem: true,
      permissions: { menus: ['dashboard', 'leads', 'branches'], modules: [{ moduleName: 'Leads', create: true, read: 'all', update: true, delete: true }] }
    })
  ]);

  const [leadModA] = await Promise.all([
    ModuleDefinition.create({ organizationId: orgAId, name: 'Leads', apiPath: 'leads', singularLabel: 'Lead', pluralLabel: 'Leads', fields: [{ name: 'firstName', label: 'First Name', type: 'text', required: false }, { name: 'status', label: 'Status', type: 'select', required: false }] }),
    Status.create({ organizationId: orgAId, name: 'HOT LEADS', color: '#EF4444', dashboardVisibility: true, order: 1 })
  ]);

  // Users (Main Admin A, Bellary BA, Bellary Emp, Bangalore BA, Bangalore Emp, Main Admin B)
  const mainAdminA = await User.create({
    organizationId: orgAId, firstName: 'Super', lastName: 'Admin', email: 'mainadmin@sub.test',
    passwordHash: pwdHash, roleId: String(mainRoleA._id), branchRole: 'MAIN_ADMIN',
    isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  await queryPg(`UPDATE organizations SET main_admin_user_id = $1 WHERE id = $2`, [String(mainAdminA._id), orgAId]);

  const mainAdminB = await User.create({
    organizationId: orgBId, firstName: 'OrgB', lastName: 'Main', email: 'mainb@sub.test',
    passwordHash: pwdHash, roleId: String(mainRoleB._id), branchRole: 'MAIN_ADMIN',
    isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true
  });
  await queryPg(`UPDATE organizations SET main_admin_user_id = $1 WHERE id = $2`, [String(mainAdminB._id), orgBId]);

  const tokMainA = signToken(mainAdminA);
  const tokMainB = signToken(mainAdminB);

  let bellaryId = '';
  let bangaloreId = '';
  let closedId = '';

  try {
    // ── TEST 1: Subdomain Format Validation, Reserved Names, Duplicate Guard & Availability API ──
    await runCase(1, 'Subdomain validation (format, reserved names www/api/admin/mail/ftp, uniqueness & check-subdomain API)', async () => {
      for (const bad of ['www', 'api', 'admin', 'mail', 'ftp', '-bad', 'bad-', 'a', 'has_underscore']) {
        const res = await hostReq('POST', '/api/v1/branches', {
          host: 'novaleadnexa.in', token: tokMainA, tenantId: orgAId,
          body: { name: `Bad ${bad}`, code: `BAD${Math.random().toString(36).slice(2, 6).toUpperCase()}`, subdomain: bad }
        });
        assert(res.status === 400, `Expected 400 for invalid/reserved subdomain '${bad}', got ${res.status}: ${res.raw}`);
      }

      // Check availability before creating Bellary
      const avail1 = await hostReq('GET', '/api/v1/branches/check-subdomain?subdomain=bellary', { host: 'novaleadnexa.in', token: tokMainA, tenantId: orgAId });
      assert(avail1.status === 200 && avail1.data.valid === true && avail1.data.available === true && avail1.data.branchUrl === 'https://bellary.novaleadnexa.in', `check-subdomain mismatch: ${avail1.raw}`);

      // Create Bellary (Main Branch), Bangalore, and Closed Branch
      const bBel = await hostReq('POST', '/api/v1/branches', {
        host: 'novaleadnexa.in', token: tokMainA, tenantId: orgAId,
        body: { name: 'Bellary Branch', code: 'BLR-HQ', subdomain: 'bellary', isMainBranch: true }
      });
      assert(bBel.status === 201 && bBel.data.subdomain === 'bellary' && bBel.data.branchUrl === 'https://bellary.novaleadnexa.in', `Create Bellary failed: ${bBel.raw}`);
      bellaryId = String(bBel.data._id);

      const bBlr = await hostReq('POST', '/api/v1/branches', {
        host: 'novaleadnexa.in', token: tokMainA, tenantId: orgAId,
        body: { name: 'Bangalore Branch', code: 'BNG-01', subdomain: 'bangalore' }
      });
      assert(bBlr.status === 201 && bBlr.data.subdomain === 'bangalore', `Create Bangalore failed: ${bBlr.raw}`);
      bangaloreId = String(bBlr.data._id);

      const bClosed = await hostReq('POST', '/api/v1/branches', {
        host: 'novaleadnexa.in', token: tokMainA, tenantId: orgAId,
        body: { name: 'Closed Branch', code: 'CLS-01', subdomain: 'closedbr' }
      });
      assert(bClosed.status === 201, `Create Closed failed: ${bClosed.raw}`);
      closedId = String(bClosed.data._id);
      const deact = await hostReq('PUT', `/api/v1/branches/${closedId}`, { host: 'novaleadnexa.in', token: tokMainA, tenantId: orgAId, body: { isActive: false } });
      assert(deact.status === 200 && deact.data.isActive === false, 'Deactivate Closed failed');

      // Duplicate subdomain MUST return 409 (even across Org B!)
      const dupOrgA = await hostReq('POST', '/api/v1/branches', {
        host: 'novaleadnexa.in', token: tokMainA, tenantId: orgAId,
        body: { name: 'Dup Bel', code: 'DUP-1', subdomain: 'bellary' }
      });
      assert(dupOrgA.status === 409, `Duplicate subdomain in Org A must be 409, got ${dupOrgA.status}`);

      const dupOrgB = await hostReq('POST', '/api/v1/branches', {
        host: 'novaleadnexa.in', token: tokMainB, tenantId: orgBId,
        body: { name: 'OrgB Steal Bel', code: 'ORGB-1', subdomain: 'bellary' }
      });
      assert(dupOrgB.status === 409, `Cross-org duplicate subdomain must be 409, got ${dupOrgB.status}`);

      const taken = await hostReq('GET', '/api/v1/branches/check-subdomain?subdomain=bellary', { host: 'novaleadnexa.in', token: tokMainA, tenantId: orgAId });
      assert(taken.status === 200 && taken.data.available === false, 'check-subdomain must report taken=false');

      return '9 invalid/reserved rejected (400), Bellary/Bangalore/Closed created, OrgA & Cross-Org duplicates blocked (409)';
    });

    // Seed Branch Admins, Employees & 1 Lead per branch
    const [baBel, empBel, baBng, empBng] = await Promise.all([
      User.create({ organizationId: orgAId, firstName: 'Bellary', lastName: 'Admin', email: 'ba.bellary@sub.test', passwordHash: pwdHash, roleId: String(empRoleA._id), branchId: bellaryId, branchRole: 'BRANCH_ADMIN', isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true }),
      User.create({ organizationId: orgAId, firstName: 'Bellary', lastName: 'Emp', email: 'emp.bellary@sub.test', passwordHash: pwdHash, roleId: String(empRoleA._id), branchId: bellaryId, branchRole: 'EMPLOYEE', isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true }),
      User.create({ organizationId: orgAId, firstName: 'Bangalore', lastName: 'Admin', email: 'ba.bangalore@sub.test', passwordHash: pwdHash, roleId: String(empRoleA._id), branchId: bangaloreId, branchRole: 'BRANCH_ADMIN', isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true }),
      User.create({ organizationId: orgAId, firstName: 'Bangalore', lastName: 'Emp', email: 'emp.bangalore@sub.test', passwordHash: pwdHash, roleId: String(empRoleA._id), branchId: bangaloreId, branchRole: 'EMPLOYEE', isActive: true, isApproved: true, approvalStatus: 'approved', skipFace: true, skipLocation: true })
    ]);
    await Promise.all([
      CustomRecord.create({ organizationId: orgAId, branchId: bellaryId, moduleId: String(leadModA._id), createdBy: String(empBel._id), data: { firstName: 'BellaryLead1', status: 'HOT LEADS', assignedTo: 'Bellary Emp' } }),
      CustomRecord.create({ organizationId: orgAId, branchId: bangaloreId, moduleId: String(leadModA._id), createdBy: String(empBng._id), data: { firstName: 'BangaloreLead1', status: 'HOT LEADS', assignedTo: 'Bangalore Emp' } })
    ]);

    const tokBABel = signToken(baBel);
    const tokEmpBel = signToken(empBel);
    const tokBABng = signToken(baBng);
    const tokEmpBng = signToken(empBng);

    // ── TEST 2: Public /branches/resolve-host (Safe Info Only — Zero Internal Leaks) ──
    await runCase(2, 'Public /branches/resolve-host returns safe branch metadata and rejects unknown/disabled/invalid hosts', async () => {
      const rMain = await hostReq('GET', '/api/v1/branches/resolve-host', { host: 'novaleadnexa.in' });
      assert(rMain.status === 200 && rMain.data.status === 'main_domain', `Main domain resolve failed: ${rMain.raw}`);

      const rBel = await hostReq('GET', '/api/v1/branches/resolve-host', { host: 'bellary.novaleadnexa.in' });
      assert(rBel.status === 200 && rBel.data.status === 'active_branch' && rBel.data.branchName === 'Bellary Branch', `Bellary resolve failed: ${rBel.raw}`);
      // Must NOT leak internal database IDs
      assert(rBel.data.id === undefined && rBel.data.organizationId === undefined && rBel.data.branchId === undefined, 'Public resolve-host must not expose internal DB IDs');

      const rDis = await hostReq('GET', '/api/v1/branches/resolve-host', { host: 'closedbr.novaleadnexa.in' });
      assert(rDis.status === 403 && rDis.data.status === 'disabled_branch', `Disabled host must be 403, got ${rDis.status}`);

      const rUnk = await hostReq('GET', '/api/v1/branches/resolve-host', { host: 'nonexistent99.novaleadnexa.in' });
      assert(rUnk.status === 404 && rUnk.data.status === 'unknown_subdomain', `Unknown host must be 404, got ${rUnk.status}`);

      const rInv = await hostReq('GET', '/api/v1/branches/resolve-host', { host: 'evil-attacker.com' });
      assert(rInv.status === 400 && rInv.data.status === 'invalid_host', `Invalid host must be 400, got ${rInv.status}`);

      return 'main=200, bellary=200 (zero ID leaks), disabled=403, unknown=404, invalid=400';
    });

    // ── TEST 3: Main Admin Login on Main Domain & Branch Subdomains + Branch Switching Intact ──
    await runCase(3, 'Main Admin login on novaleadnexa.in, bellary.novaleadnexa.in & bangalore.novaleadnexa.in + branch switching', async () => {
      for (const h of ['novaleadnexa.in', 'www.novaleadnexa.in', 'bellary.novaleadnexa.in', 'bangalore.novaleadnexa.in']) {
        const lg = await hostReq('POST', '/api/v1/auth/login', { host: h, body: { email: 'mainadmin@sub.test', password: pwd } });
        assert(lg.status === 200 && Boolean(lg.data.token), `Main Admin login failed on ${h}: ${lg.status} ${lg.raw}`);
      }

      // Main Admin retains full switching across All Branches (2), Bellary (1), Bangalore (1)
      const dAll = await hostReq('GET', '/api/v1/dashboard/metrics', { host: 'novaleadnexa.in', token: tokMainA, tenantId: orgAId });
      const dBel = await hostReq('GET', `/api/v1/dashboard/metrics?branchId=${bellaryId}`, { host: 'bellary.novaleadnexa.in', token: tokMainA, tenantId: orgAId });
      const dBng = await hostReq('GET', `/api/v1/dashboard/metrics?branchId=${bangaloreId}`, { host: 'bangalore.novaleadnexa.in', token: tokMainA, tenantId: orgAId });
      assert(dAll.status === 200 && dAll.data.totalLeads === 2, `Main Admin ALL expected 2, got ${dAll.data?.totalLeads}`);
      assert(dBel.status === 200 && dBel.data.totalLeads === 1, `Main Admin Bellary expected 1, got ${dBel.data?.totalLeads}`);
      assert(dBng.status === 200 && dBng.data.totalLeads === 1, `Main Admin Bangalore expected 1, got ${dBng.data?.totalLeads}`);

      return 'Main Admin login & dashboard switching passed across main domain + both branch subdomains';
    });

    // ── TEST 4: Branch Admin & Employee Login & API Access on Assigned Subdomain ──
    await runCase(4, 'Branch Admin & Employee login and API access on their assigned branch subdomain', async () => {
      const lgBABel = await hostReq('POST', '/api/v1/auth/login', { host: 'bellary.novaleadnexa.in', body: { email: 'ba.bellary@sub.test', password: pwd } });
      const lgEmpBel = await hostReq('POST', '/api/v1/auth/login', { host: 'bellary.novaleadnexa.in', body: { email: 'emp.bellary@sub.test', password: pwd } });
      const lgBABng = await hostReq('POST', '/api/v1/auth/login', { host: 'bangalore.novaleadnexa.in', body: { email: 'ba.bangalore@sub.test', password: pwd } });
      const lgEmpBng = await hostReq('POST', '/api/v1/auth/login', { host: 'bangalore.novaleadnexa.in', body: { email: 'emp.bangalore@sub.test', password: pwd } });

      assert(lgBABel.status === 200 && lgEmpBel.status === 200 && lgBABng.status === 200 && lgEmpBng.status === 200, 'Assigned subdomain logins must return 200');

      const dBel = await hostReq('GET', '/api/v1/dashboard/metrics', { host: 'bellary.novaleadnexa.in', token: lgBABel.data.token });
      const dBng = await hostReq('GET', '/api/v1/dashboard/metrics', { host: 'bangalore.novaleadnexa.in', token: lgBABng.data.token });
      assert(dBel.status === 200 && dBel.data.totalLeads === 1 && dBng.status === 200 && dBng.data.totalLeads === 1, 'Branch-scoped dashboards must each show 1 lead');

      return 'All 4 assigned-branch logins & branch-scoped API calls succeeded (200, 1 lead each)';
    });

    // ── TEST 5: Branch Admin & Employee Blocked on Other Branch URLs & Non-Main-Branch Blocked on Main Domain ──
    await runCase(5, 'Branch Admin & Employee blocked (403) on other branch URLs (both login & JWT API replay) and non-Main on root', async () => {
      // Bellary BA & Emp attempting bangalore.novaleadnexa.in (login + direct API replay)
      const lgCross1 = await hostReq('POST', '/api/v1/auth/login', { host: 'bangalore.novaleadnexa.in', body: { email: 'ba.bellary@sub.test', password: pwd } });
      const lgCross2 = await hostReq('POST', '/api/v1/auth/login', { host: 'bangalore.novaleadnexa.in', body: { email: 'emp.bellary@sub.test', password: pwd } });
      const apiCross1 = await hostReq('GET', '/api/v1/dashboard/metrics', { host: 'bangalore.novaleadnexa.in', token: tokBABel });
      const apiCross2 = await hostReq('GET', '/api/v1/records/leads', { host: 'bangalore.novaleadnexa.in', token: tokEmpBel });

      // Bangalore BA & Emp attempting bellary.novaleadnexa.in (login + direct API replay)
      const lgCross3 = await hostReq('POST', '/api/v1/auth/login', { host: 'bellary.novaleadnexa.in', body: { email: 'ba.bangalore@sub.test', password: pwd } });
      const apiCross3 = await hostReq('GET', '/api/v1/dashboard/metrics', { host: 'bellary.novaleadnexa.in', token: tokBABng });

      // Bangalore (non-Main Branch with dedicated subdomain) attempting novaleadnexa.in root domain
      const bngOnRootLogin = await hostReq('POST', '/api/v1/auth/login', { host: 'novaleadnexa.in', body: { email: 'ba.bangalore@sub.test', password: pwd } });
      const bngOnRootApi = await hostReq('GET', '/api/v1/dashboard/metrics', { host: 'novaleadnexa.in', token: tokEmpBng });

      // Bellary (Main Branch) IS allowed on novaleadnexa.in per policy ("novaleadnexa.in — Main Admin / Main Branch")
      const belOnRoot = await hostReq('POST', '/api/v1/auth/login', { host: 'novaleadnexa.in', body: { email: 'ba.bellary@sub.test', password: pwd } });

      assert(lgCross1.status === 403 && lgCross2.status === 403 && lgCross3.status === 403, `Cross-branch login must be 403`);
      assert(apiCross1.status === 403 && apiCross2.status === 403 && apiCross3.status === 403, `Cross-branch JWT replay must be 403`);
      assert(bngOnRootLogin.status === 403 && bngOnRootLogin.data.expectedUrl === 'https://bangalore.novaleadnexa.in', `Non-Main branch user on root login must get 403 + expectedUrl`);
      assert(bngOnRootApi.status === 403, `Non-Main branch user on root API must get 403`);
      assert(belOnRoot.status === 200, `Main Branch user on novaleadnexa.in must be allowed (200), got ${belOnRoot.status}`);

      return 'All 8 cross-branch/root-redirect blocks returned 403; Main Branch allowed on root (200)';
    });

    // ── TEST 6: Unknown, Disabled, Invalid Hostnames & Forged X-Forwarded-Host / Host Spoofing ──
    await runCase(6, 'Unknown subdomain (404), disabled branch (403), invalid hosts (400) & forged X-Forwarded-Host defense', async () => {
      // Unknown subdomain
      const unkLogin = await hostReq('POST', '/api/v1/auth/login', { host: 'unknown999.novaleadnexa.in', body: { email: 'mainadmin@sub.test', password: pwd } });
      const unkApi = await hostReq('GET', '/api/v1/dashboard/metrics', { host: 'unknown999.novaleadnexa.in', token: tokMainA });
      assert(unkLogin.status === 404 && unkApi.status === 404, `Unknown subdomain must return 404`);

      // Disabled branch subdomain
      const disLogin = await hostReq('POST', '/api/v1/auth/login', { host: 'closedbr.novaleadnexa.in', body: { email: 'mainadmin@sub.test', password: pwd } });
      const disApi = await hostReq('GET', '/api/v1/dashboard/metrics', { host: 'closedbr.novaleadnexa.in', token: tokMainA });
      assert(disLogin.status === 403 && disApi.status === 403, `Disabled branch must return 403`);

      // Invalid / malformed / nested / external hosts
      for (const badHost of ['evil.com', 'a.b.novaleadnexa.in', 'bellary@evil.com', 'a..b.novaleadnexa.in']) {
        const r = await hostReq('GET', '/api/v1/dashboard/metrics', { host: badHost, token: tokMainA });
        assert(r.status === 400, `Malformed/untrusted host '${badHost}' must return 400, got ${r.status}`);
      }

      // Forged X-Forwarded-Host spoofing: Bellary BA sends Host=bellary + forged X-Forwarded-Host=bangalore -> XFH MUST be ignored, data stays Bellary only!
      const spoof1 = await hostReq('GET', '/api/v1/records/leads', {
        host: 'bellary.novaleadnexa.in',
        xForwardedHost: 'bangalore.novaleadnexa.in',
        token: tokBABel
      });
      assert(
        spoof1.status === 200 &&
        (spoof1.data.records || []).length === 1 &&
        spoof1.data.records[0].data?.firstName === 'BellaryLead1',
        `Forged X-Forwarded-Host must never switch branch! Got: ${spoof1.raw}`
      );

      // Reverse spoof: Bellary BA sends Host=bangalore + forged X-Forwarded-Host=bellary -> MUST STILL BE BLOCKED (403)!
      const spoof2 = await hostReq('GET', '/api/v1/records/leads', {
        host: 'bangalore.novaleadnexa.in',
        xForwardedHost: 'bellary.novaleadnexa.in',
        token: tokBABel
      });
      assert(spoof2.status === 403, `Forged X-Forwarded-Host=bellary must not bypass Host=bangalore block (403), got ${spoof2.status}`);

      return 'Unknown=404, disabled=403, 4 invalid hosts=400, forged X-Forwarded-Host completely neutralized';
    });

    // ── TEST 7: Cross-Organization Access via Branch Subdomain Blocked ──
    await runCase(7, 'Cross-organization access blocked (403) when Org B Main Admin targets Org A branch subdomain', async () => {
      const orgBLogin = await hostReq('POST', '/api/v1/auth/login', { host: 'bellary.novaleadnexa.in', body: { email: 'mainb@sub.test', password: pwd } });
      const orgBApi = await hostReq('GET', '/api/v1/dashboard/metrics', { host: 'bellary.novaleadnexa.in', token: tokMainB });
      assert(orgBLogin.status === 403 && orgBLogin.data.code === 'CROSS_ORG_BRANCH_HOST', `Cross-org login must be 403 CROSS_ORG_BRANCH_HOST, got ${orgBLogin.status}: ${orgBLogin.raw}`);
      assert(orgBApi.status === 403, `Cross-org API on Org A subdomain must be 403, got ${orgBApi.status}`);
      return 'Org B Main Admin blocked (403) on Org A bellary.novaleadnexa.in (both login & API)';
    });

    // ── TEST 8: Isolated SQL Migration Forward (x2 Idempotent), Unique Index Proof & Zero-Loss Rollback ──
    await runCase(8, 'Isolated SQL migration (2027-01-01_post_rollout_branch_subdomains.sql) idempotent forward & zero-loss rollback', async () => {
      const migDir = path.join(os.tmpdir(), `inkcrm_sub_mig_${Date.now()}`);
      const pg = new PGlite(migDir);
      await pg.waitReady;
      const baseSql = fs.readFileSync(path.resolve(__dirname, '../../sql/2027-01-01_phase2_multi_branch_foundation.sql'), 'utf8');
      const fwdSql = fs.readFileSync(path.resolve(__dirname, '../../sql/2027-01-01_post_rollout_branch_subdomains.sql'), 'utf8');
      const rbSql = fs.readFileSync(path.resolve(__dirname, '../../sql/2027-01-01_post_rollout_branch_subdomains_rollback.sql'), 'utf8');
      try {
        await pg.exec(`
          CREATE TABLE organizations (id VARCHAR(64) PRIMARY KEY, name VARCHAR(255), subdomain VARCHAR(255));
          CREATE TABLE users (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), email VARCHAR(255), is_active BOOLEAN DEFAULT TRUE);
          CREATE TABLE custom_records (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), module_id VARCHAR(64), data JSONB DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
          CREATE TABLE activities (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), record_id VARCHAR(64), created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
          CREATE TABLE documents (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), record_id VARCHAR(64));
          CREATE TABLE audit_logs (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
          CREATE TABLE notifications (id VARCHAR(64) PRIMARY KEY, organization_id VARCHAR(64), user_id VARCHAR(64), is_read BOOLEAN DEFAULT FALSE);
          INSERT INTO organizations VALUES ('org1', 'Nova', 'sales');
        `);
        await pg.exec(baseSql);
        await pg.query(`INSERT INTO branches (id, organization_id, name, code, is_main_branch) VALUES ('b1', 'org1', 'Bellary', 'BLR', TRUE), ('b2', 'org1', 'Bangalore', 'BNG', FALSE)`);

        // Apply subdomain migration twice (idempotent)
        await pg.exec(fwdSql);
        await pg.exec(fwdSql);

        // Verify unique index uq_branches_subdomain rejects case-insensitive duplicate while allowing NULLs
        await pg.query(`UPDATE branches SET subdomain = 'bellary' WHERE id = 'b1'`);
        let dupBlocked = false;
        try {
          await pg.query(`UPDATE branches SET subdomain = 'BELLARY' WHERE id = 'b2'`);
        } catch { dupBlocked = true; }
        assert(dupBlocked, 'uq_branches_subdomain must reject case-insensitive duplicate');

        // Rollback preserves both branches untouched
        await pg.exec(rbSql);
        const cnt = await pg.query<any>(`SELECT COUNT(*)::int AS c FROM branches`);
        assert(cnt.rows[0].c === 2, 'Rollback must preserve all branch rows');

        // Re-apply cleanly
        await pg.exec(fwdSql);
        return 'Forward(x2 idempotent) + uq_branches_subdomain constraint + Rollback(0 branches lost) + Re-apply PASS';
      } finally {
        await pg.close();
        try { fs.rmSync(migDir, { recursive: true, force: true }); } catch {}
      }
    });

    // ── TEST 9: Frontend & App Proxy/CSP/CORS Contract Verification ──
    await runCase(9, 'Frontend UI & Express proxy/CSP/CORS contract verification (BranchManagement, Login, app.ts)', async () => {
      const appTxt = fs.readFileSync(path.resolve(__dirname, '../../src/app.ts'), 'utf8');
      const bmTxt = fs.readFileSync(path.resolve(__dirname, '../../../frontend/src/pages/BranchManagement.tsx'), 'utf8');
      const loginTxt = fs.readFileSync(path.resolve(__dirname, '../../../frontend/src/pages/Login.tsx'), 'utf8');

      assert(appTxt.includes("app.set('trust proxy', 'loopback')"), 'app.ts must set trust proxy to loopback');
      assert(appTxt.includes('https://*.novaleadnexa.in'), 'app.ts CSP connectSrc must include https://*.novaleadnexa.in');
      assert(bmTxt.includes('/branches/check-subdomain') && bmTxt.includes('Portal URL'), 'BranchManagement.tsx must include subdomain availability check & Portal URL column');
      assert(loginTxt.includes('/branches/resolve-host') && loginTxt.includes('hostPortal.branchName'), 'Login.tsx must call /branches/resolve-host and show branch name');
      return 'All 4 backend proxy/CSP & frontend UI contracts verified';
    });
  } finally {
    server.close();
    await disconnectPostgres();
    try { fs.rmSync(tempDbDir, { recursive: true, force: true }); } catch {}
  }

  console.log('\n====================================================================');
  console.log(`  BRANCH SUBDOMAINS TEST RESULT: ${passed}/${passed + failed} PASSED, ${failed} FAILED`);
  console.log('====================================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal Branch Subdomains test error:', err);
  process.exit(1);
});
