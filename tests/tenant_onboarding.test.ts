import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { CreateTenantWizard } from '../src/modules/platform/CreateTenantWizard';
import { useAuthStore } from '../src/store/useAuthStore';
import { ROLE_TEMPLATES } from '../src/api/permissions';

async function startIsolatedServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-onboard-test-'));
  const prevCwd = process.cwd();
  const prevFounderEmail = process.env.FOUNDER_EMAIL;
  const prevFounderPw = process.env.FOUNDER_INITIAL_PASSWORD;
  const prevJwt = process.env.JWT_SECRET;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevPgUrl = process.env.POSTGRES_URL;
  const prevNeon = process.env.NEON_DATABASE_URL;
  const prevPrisma = process.env.POSTGRES_PRISMA_URL;

  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.NEON_DATABASE_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  process.env.FOUNDER_EMAIL = 'taqvion91@gmail.com';
  process.env.FOUNDER_INITIAL_PASSWORD = 'FounderTestPassword@2026';
  process.env.JWT_SECRET = 'test-secret-key-for-onboarding-suite-123456';
  process.chdir(tmpDir);

  // Fresh dynamic import after chdir so server-api reads DATA_DIR from tmpDir
  const mod = await import(`../server-api.ts?t=${Date.now()}-${Math.random()}`);
  const app = await mod.createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const cleanup = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.chdir(prevCwd);
    if (prevFounderEmail === undefined) delete process.env.FOUNDER_EMAIL;
    else process.env.FOUNDER_EMAIL = prevFounderEmail;
    if (prevFounderPw === undefined) delete process.env.FOUNDER_INITIAL_PASSWORD;
    else process.env.FOUNDER_INITIAL_PASSWORD = prevFounderPw;
    if (prevJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwt;
    if (prevDbUrl !== undefined) process.env.DATABASE_URL = prevDbUrl;
    if (prevPgUrl !== undefined) process.env.POSTGRES_URL = prevPgUrl;
    if (prevNeon !== undefined) process.env.NEON_DATABASE_URL = prevNeon;
    if (prevPrisma !== undefined) process.env.POSTGRES_PRISMA_URL = prevPrisma;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  return { baseUrl, tmpDir, cleanup };
}

async function reqJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  opts?: { token?: string; body?: unknown }
) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts?.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, data };
}

const VALID_PAYLOAD = {
  idempotencyKey: 'prov-test-unique-001',
  organizationName: 'Sahyadri Care Network',
  legalName: 'Sahyadri Medical Trust',
  edition: 'growth',
  subscriptionStatus: 'active',
  hospitalName: 'Sahyadri Multispecialty Hospital',
  hospitalCode: 'SMH',
  registrationNumber: 'GJ/VAD/HOSP/2026/0991',
  gstin: '24AABCS1234D1Z5',
  branchName: 'Vadodara Alkapuri',
  branchCode: 'VDR',
  city: 'Vadodara',
  state: 'Gujarat',
  pinCode: '390007',
  hospitalPhone: '02652341100',
  hospitalEmail: 'info@sahyadricare.in',
  ownerName: 'Dr. Nirav Parikh',
  ownerEmail: 'nirav.owner@sahyadricare.in',
  ownerUsername: 'sahyadri.owner',
  ownerMobile: '9825077889',
  ownerPassword: 'OwnerSecure@2026',
  requirePasswordChange: true,
  modules: {
    opd: true,
    emr: true,
    lab: true,
    pharmacy: true,
    store: false,
    billing: true,
    insurance: true,
    ipd: true,
    er_icu_ot: false,
    support: false,
    portal: true,
    ai_assistant: false,
  },
};

test('Founder atomic tenant onboarding: auth, validation, owner login, isolation, idempotency, demo protection, and founder linking', async () => {
  const srv = await startIsolatedServer();
  try {
    // 1. Unauthenticated request blocked
    assert.equal(
      (await reqJson(srv.baseUrl, 'POST', '/api/v1/platform/tenants/provision', { body: VALID_PAYLOAD })).status,
      401
    );

    // 2. Founder login
    const founderLogin = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'taqvion91@gmail.com', password: 'FounderTestPassword@2026' },
    });
    assert.equal(founderLogin.status, 200);
    const founderToken = String(founderLogin.data?.accessToken || '');
    assert.ok(founderToken.length > 20);

    // 3. Create a demo credential and ensure demo session CANNOT provision tenants
    const createDemo = await reqJson(srv.baseUrl, 'POST', '/api/admin/demo-accounts', {
      token: founderToken,
      body: {
        clientName: 'Demo Prospect',
        email: 'prospect@demo-client.in',
        autoGeneratePassword: true,
        validityPreset: '7d',
        allowedPanels: ['hospital_owner', 'doctor'],
      },
    });
    assert.equal(createDemo.status, 201);
    const demoLogin = await reqJson(srv.baseUrl, 'POST', '/api/demo/auth/login', {
      body: {
        email: 'prospect@demo-client.in',
        password: String(createDemo.data?.password || ''),
      },
    });
    assert.equal(demoLogin.status, 200);
    const demoToken = String(demoLogin.data?.accessToken || '');

    assert.equal(
      (await reqJson(srv.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
        token: demoToken,
        body: VALID_PAYLOAD,
      })).status,
      403
    );

    // 4. Validation error returns clear 400 (no partial record created)
    const badRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token: founderToken,
      body: { ...VALID_PAYLOAD, gstin: 'SHORT' },
    });
    assert.equal(badRes.status, 400);
    assert.match(String(badRes.data?.message || ''), /GSTIN/i);

    // 5. Missing user on admin-reset-password returns clear contextual message for Founder
    const missingUserRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/admin-reset-password', {
      token: founderToken,
      body: {
        email: 'not-on-server@example.com',
        newPassword: 'ValidPassword@123',
      },
    });
    assert.equal(missingUserRes.status, 404);
    assert.match(String(missingUserRes.data?.message || ''), /not-on-server@example\.com/);

    // 6. Demo user email cannot own a real hospital tenant
    const demoOwnerAttempt = await reqJson(srv.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token: founderToken,
      body: {
        ...VALID_PAYLOAD,
        idempotencyKey: 'prov-demo-owner-attempt',
        ownerEmail: 'owner@arogyacare.in',
      },
    });
    assert.equal(demoOwnerAttempt.status, 409);
    assert.equal(demoOwnerAttempt.data?.code, 'OWNER_IS_DEMO');

    // 7. Provision real hospital tenant atomically
    const provRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token: founderToken,
      body: VALID_PAYLOAD,
    });
    assert.equal(provRes.status, 201);
    assert.equal(provRes.data?.ok, true);
    assert.equal(provRes.data?.deduplicated, false);
    const createdTenant = provRes.data?.tenant as { id: string; name: string; modules: Record<string, boolean> };
    const createdHospital = provRes.data?.hospital as { id: string; tenantId: string; code: string };
    const createdOwner = provRes.data?.owner as { id: string; email: string; founderPasswordPreserved: boolean };
    assert.equal(createdTenant.name, 'Sahyadri Care Network');
    assert.equal(createdHospital.code, 'SMH');
    assert.equal(createdTenant.modules.store, false);
    assert.equal(createdTenant.modules.opd, true);
    assert.equal(createdOwner.founderPasswordPreserved, false);

    // Plaintext password MUST never appear in response or server DB JSON
    assert.equal(JSON.stringify(provRes.data).includes('OwnerSecure@2026'), false);
    const serverDbRaw = fs.readFileSync(path.join(srv.tmpDir, '.data', 'taqvion_server_db.json'), 'utf8');
    assert.equal(serverDbRaw.includes('OwnerSecure@2026'), false);

    // 8. Idempotent retry returns 200 deduplicated without creating a duplicate tenant
    const retryRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token: founderToken,
      body: VALID_PAYLOAD,
    });
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.data?.deduplicated, true);
    assert.equal((retryRes.data?.tenant as { id: string }).id, createdTenant.id);

    // 9. Duplicate org / hospital code with new idempotencyKey rejected with 409
    const dupRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token: founderToken,
      body: {
        ...VALID_PAYLOAD,
        idempotencyKey: 'prov-test-dup-002',
      },
    });
    assert.equal(dupRes.status, 409);

    // 10. New owner login succeeds with provisioned credentials
    const ownerLogin = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'nirav.owner@sahyadricare.in', password: 'OwnerSecure@2026' },
    });
    assert.equal(ownerLogin.status, 200);
    const ownerToken = String(ownerLogin.data?.accessToken || '');
    const ownerSession = ownerLogin.data?.session as {
      tenantId: string;
      hospitalId: string;
      isSuperAdmin: boolean;
      passwordResetRequired: boolean;
    };
    assert.equal(ownerSession.tenantId, createdTenant.id);
    assert.equal(ownerSession.hospitalId, createdHospital.id);
    assert.equal(ownerSession.isSuperAdmin, false);
    assert.equal(ownerSession.passwordResetRequired, true);

    // 11. New owner cannot provision tenants
    assert.equal(
      (await reqJson(srv.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
        token: ownerToken,
        body: { ...VALID_PAYLOAD, idempotencyKey: 'owner-esc', organizationName: 'Illegal Org', hospitalCode: 'ILL', registrationNumber: 'REG/99999' },
      })).status,
      403
    );

    // 12. Strict tenant isolation: owner only sees own tenant; demo session sees ZERO records from real tenant
    const ownerSnap = await reqJson(srv.baseUrl, 'GET', '/api/v1/state/snapshot', { token: ownerToken });
    assert.equal(ownerSnap.status, 200);
    const ownerTenants = ((ownerSnap.data?.db as { tenants: { id: string }[] })?.tenants || []).map((t) => t.id);
    assert.deepEqual(ownerTenants, [createdTenant.id]);

    const demoSnap = await reqJson(srv.baseUrl, 'GET', '/api/v1/state/snapshot', { token: demoToken });
    assert.equal(demoSnap.status, 200);
    const demoTenantIds = ((demoSnap.data?.db as { tenants: { id: string }[] })?.tenants || []).map((t) => t.id);
    assert.equal(demoTenantIds.includes(createdTenant.id), false);

    // 13. Linking Founder email preserves Founder password unchanged
    const founderLinkRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token: founderToken,
      body: {
        ...VALID_PAYLOAD,
        idempotencyKey: 'prov-founder-link-003',
        organizationName: 'TAQVION Flagship Clinic',
        legalName: 'TAQVION Healthcare LLP',
        hospitalName: 'TAQVION Flagship Hospital',
        hospitalCode: 'TFH',
        registrationNumber: 'GJ/AHM/HOSP/2026/1002',
        gstin: '24AABCT5678E1Z2',
        branchName: 'Ahmedabad SG',
        branchCode: 'SGV',
        ownerEmail: 'taqvion91@gmail.com',
        ownerUsername: 'taqvion.founder',
        ownerPassword: 'IgnoredPassword@999',
      },
    });
    assert.equal(founderLinkRes.status, 201);
    assert.equal((founderLinkRes.data?.owner as { founderPasswordPreserved: boolean }).founderPasswordPreserved, true);
    const founderLoginAfter = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'taqvion91@gmail.com', password: 'FounderTestPassword@2026' },
    });
    assert.equal(founderLoginAfter.status, 200);
  } finally {
    await srv.cleanup();
  }
});

test('CreateTenantWizard renders cleanly for Founder session', () => {
  useAuthStore.setState({
    session: {
      userId: 'usr-founder-super',
      userName: 'TAQVION Founder',
      userEmail: 'taqvion91@gmail.com',
      tenantId: 'platform',
      hospitalId: 'platform',
      branchId: 'platform',
      allowedBranchIds: ['platform'],
      activeRoleId: 'role-platform-super',
      activeRoleCode: 'super_admin',
      activeRoleName: 'Platform Super Admin',
      availableRoleIds: ['role-platform-super'],
      permissions: [...ROLE_TEMPLATES.super_admin.permissions],
      isSuperAdmin: true,
      loginAt: new Date().toISOString(),
      sessionToken: 'tok-test',
    },
  });
  const html = renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(CreateTenantWizard))
  );
  assert.ok(html.includes('Onboard Hospital Tenant'));
  assert.ok(html.includes('Organisation Display Name'));
});
