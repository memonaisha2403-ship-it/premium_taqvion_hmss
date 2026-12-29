import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createDemoAccessController } from '../server/demoAccess';
import { demoAccessClient } from '../src/api/demoAccessClient';
import { DemoAccessManagementPage } from '../src/modules/platform/DemoAccessManagementPage';
import { buildSeedDatabase } from '../src/api/seed';
import {
  ALL_DEMO_PANEL_IDS,
  DEMO_HOSPITAL_ID,
  DEMO_TENANT_ID,
  isRouteAllowedForDemoPanels,
  validateDemoPasswordStrength,
} from '../src/data/demoPanels';

function setupTestHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-demo-test-'));
  const secret = crypto.randomBytes(32).toString('hex');
  const revoked = new Set<string>();
  const db = buildSeedDatabase();

  const hashPasswordScrypt = (password: string, salt?: string) => {
    const usedSalt = salt || crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, usedSalt, 64).toString('hex');
    return { salt: usedSalt, hash };
  };

  const verifyPasswordScrypt = (password: string, salt: string, storedHash: string) => {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  };

  const signToken = (payload: Record<string, unknown>, ttlSeconds = 3600) => {
    const jti = crypto.randomUUID();
    const exp = Math.floor(Date.now() / 1000) + Math.max(60, Math.floor(ttlSeconds));
    const body = Buffer.from(JSON.stringify({ ...payload, jti, exp })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    return { token: `${body}.${sig}`, jti, exp };
  };

  const verifyToken = (token: string): Record<string, unknown> | null => {
    const [body, sig] = token.split('.');
    if (!body || !sig) return null;
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    if (sig !== expected) return null;
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (typeof parsed.jti === 'string' && revoked.has(parsed.jti)) return null;
    return parsed;
  };

  const app = express();
  app.use(express.json());

  const adminToken = signToken({
    sub: 'usr-founder-super',
    email: 'founder@taqvion.test',
    isSuperAdmin: true,
  }).token;

  const nonAdminToken = signToken({
    sub: 'usr-arogya-rec',
    email: 'rec@arogyacare.in',
    isSuperAdmin: false,
  }).token;

  const controller = createDemoAccessController({
    dataDir: tmpDir,
    getServerDb: () => db,
    hashPasswordScrypt,
    verifyPasswordScrypt,
    signToken,
    verifyToken,
    revokeJti: (jti) => revoked.add(jti),
    requireSuperAdmin: (req, res) => {
      const auth = String(req.headers.authorization || '');
      if (!auth.startsWith('Bearer ')) {
        res.status(401).json({ code: 'UNAUTHORIZED', message: 'Valid session token required.' });
        return null;
      }
      const parsed = verifyToken(auth.slice(7).trim());
      if (!parsed || !parsed.isSuperAdmin || parsed.isDemoAccess) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Founder / Platform Super Admin access required.' });
        return null;
      }
      return {
        sub: String(parsed.sub),
        email: String(parsed.email),
        userName: 'Platform Super Admin',
      };
    },
    writeFileAtomic: (fp, content) => {
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, content, 'utf8');
    },
  });

  controller.registerRoutes(app);

  return {
    app,
    tmpDir,
    adminToken,
    nonAdminToken,
    controller,
    verifyToken,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

async function startServer(app: express.Express) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function jsonReq(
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

test('Demo Access password policy enforces complexity', () => {
  assert.equal(validateDemoPasswordStrength('short1!').valid, false);
  assert.equal(validateDemoPasswordStrength('alllowercase1!').valid, false);
  assert.equal(validateDemoPasswordStrength('ALLUPPERCASE1!').valid, false);
  assert.equal(validateDemoPasswordStrength('NoDigitsHere!').valid, false);
  assert.equal(validateDemoPasswordStrength('NoSymbolHere12').valid, false);
  assert.equal(validateDemoPasswordStrength('StrongPass@2026').valid, true);
});

test('Demo route guards block Platform Admin and unauthorized panels', () => {
  assert.equal(isRouteAllowedForDemoPanels('/platform/tenants', ALL_DEMO_PANEL_IDS, 'hospital_owner'), false);
  assert.equal(isRouteAllowedForDemoPanels('/platform/demo-access', ALL_DEMO_PANEL_IDS, 'hospital_admin'), false);
  assert.equal(isRouteAllowedForDemoPanels('/pharmacy', ['doctor', 'reception'], 'doctor'), false);
  assert.equal(isRouteAllowedForDemoPanels('/lis', ['lab_tech'], 'lab_tech'), true);
  assert.equal(isRouteAllowedForDemoPanels('/demo/panels', ['lab_tech'], 'lab_tech'), true);
  assert.equal(isRouteAllowedForDemoPanels('/billing', ['lab_tech'], 'lab_tech'), false);
});

test('Full credential-based Demo Access lifecycle, isolation, revocation, and brute-force lockout', async () => {
  const h = setupTestHarness();
  const srv = await startServer(h.app);
  try {
    // 1. Unauthorized & non-super-admin access to admin endpoints is rejected
    assert.equal((await jsonReq(srv.baseUrl, 'GET', '/api/admin/demo-accounts')).status, 401);
    assert.equal(
      (await jsonReq(srv.baseUrl, 'GET', '/api/admin/demo-accounts', { token: h.nonAdminToken })).status,
      403
    );

    // 2. Weak password rejected
    const weakRes = await jsonReq(srv.baseUrl, 'POST', '/api/admin/demo-accounts', {
      token: h.adminToken,
      body: {
        clientName: 'Weak Test',
        email: 'weak@example.com',
        autoGeneratePassword: false,
        password: 'weak',
        validityPreset: '7d',
        allowedPanels: ['doctor'],
      },
    });
    assert.equal(weakRes.status, 400);

    // 3. Create valid demo account with auto-generated password and restricted panels
    const createRes = await jsonReq(srv.baseUrl, 'POST', '/api/admin/demo-accounts', {
      token: h.adminToken,
      body: {
        clientName: 'Dr. Rajesh Patel',
        organizationName: 'Sunrise Care',
        email: 'rajesh@sunrisecare.in',
        autoGeneratePassword: true,
        validityPreset: '7d',
        allowedPanels: ['doctor', 'reception'],
        status: 'active',
        notes: 'VIP prospect',
      },
    });
    assert.equal(createRes.status, 201);
    const createdAccount = createRes.data?.account as { id: string; email: string; allowedPanels: string[] };
    const plainPassword = String(createRes.data?.password || '');
    assert.ok(plainPassword.length >= 12);
    assert.deepEqual(createdAccount.allowedPanels, ['doctor', 'reception']);

    // 4. Plaintext password is NEVER persisted in the demo JSON store
    const storedRaw = fs.readFileSync(path.join(h.tmpDir, 'taqvion_demo_access.json'), 'utf8');
    assert.equal(storedRaw.includes(plainPassword), false);

    // 5. Duplicate email rejected
    const dupRes = await jsonReq(srv.baseUrl, 'POST', '/api/admin/demo-accounts', {
      token: h.adminToken,
      body: {
        clientName: 'Duplicate',
        email: 'rajesh@sunrisecare.in',
        autoGeneratePassword: true,
        validityPreset: '7d',
        allowedPanels: ['doctor'],
      },
    });
    assert.equal(dupRes.status, 409);

    // 6. Generic error for unknown email & wrong password (no account enumeration)
    const unknownRes = await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/login', {
      body: { email: 'doesnotexist@example.com', password: 'WrongPassword@1' },
    });
    assert.equal(unknownRes.status, 401);
    assert.equal(unknownRes.data?.message, 'Invalid email or password.');

    const wrongRes = await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/login', {
      body: { email: 'rajesh@sunrisecare.in', password: 'WrongPassword@1' },
    });
    assert.equal(wrongRes.status, 401);
    assert.equal(wrongRes.data?.message, 'Invalid email or password.');

    // 7. Valid login succeeds and pins session to isolated demo tenant (never super_admin)
    const loginRes = await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/login', {
      body: { email: 'rajesh@sunrisecare.in', password: plainPassword },
    });
    assert.equal(loginRes.status, 200);
    const demoToken = String(loginRes.data?.accessToken || '');
    const demoSession = loginRes.data?.session as Record<string, unknown>;
    assert.equal(demoSession.tenantId, DEMO_TENANT_ID);
    assert.equal(demoSession.hospitalId, DEMO_HOSPITAL_ID);
    assert.equal(demoSession.isSuperAdmin, false);
    assert.equal(demoSession.isDemoAccess, true);
    assert.equal(loginRes.data?.landingRoute, '/demo/panels');

    // 8. Demo user cannot access Founder admin endpoints
    assert.equal(
      (await jsonReq(srv.baseUrl, 'GET', '/api/admin/demo-accounts', { token: demoToken })).status,
      403
    );

    // 8b. Verify exact admin list/audit/detail response contracts expected by frontend
    const listAdminRes = await jsonReq(srv.baseUrl, 'GET', '/api/admin/demo-accounts', {
      token: h.adminToken,
    });
    assert.equal(listAdminRes.status, 200);
    assert.ok(Array.isArray(listAdminRes.data?.accounts));
    assert.equal(typeof (listAdminRes.data?.stats as { totalAccounts?: number })?.totalAccounts, 'number');

    const auditAdminRes = await jsonReq(srv.baseUrl, 'GET', '/api/admin/demo-accounts-audit', {
      token: h.adminToken,
    });
    assert.equal(auditAdminRes.status, 200);
    assert.ok(Array.isArray(auditAdminRes.data?.auditLogs), 'auditLogs must be an array');
    assert.ok((auditAdminRes.data?.auditLogs as unknown[]).length >= 1);

    const detailAdminRes = await jsonReq(
      srv.baseUrl,
      'GET',
      `/api/admin/demo-accounts/${createdAccount.id}`,
      { token: h.adminToken }
    );
    assert.equal(detailAdminRes.status, 200);
    assert.ok(Array.isArray(detailAdminRes.data?.auditLogs), 'detail auditLogs must be an array');
    assert.ok(Array.isArray(detailAdminRes.data?.activeSessions), 'detail activeSessions must be an array');
    assert.equal((detailAdminRes.data?.activeSessions as unknown[]).length, 1);

    const authPanelsRes = await jsonReq(srv.baseUrl, 'GET', '/api/demo/authorized-panels', {
      token: demoToken,
    });
    assert.equal(authPanelsRes.status, 200);
    assert.ok('expiresAt' in (authPanelsRes.data || {}), 'authorized-panels must include expiresAt');
    assert.ok(Array.isArray(authPanelsRes.data?.panels));

    // 9. Unauthorized panel switch is blocked; authorized switch succeeds and returns panel.defaultRoute
    assert.equal(
      (await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/switch-panel', {
        token: demoToken,
        body: { panelId: 'pharmacy' },
      })).status,
      403
    );
    const switchOkRes = await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/switch-panel', {
      token: demoToken,
      body: { panelId: 'reception' },
    });
    assert.equal(switchOkRes.status, 200);
    assert.equal(
      typeof (switchOkRes.data?.panel as { defaultRoute?: string })?.defaultRoute,
      'string',
      'switch-panel must return panel.defaultRoute'
    );

    // 10. Updating authorized panels takes effect on the existing session immediately
    const patchPanels = await jsonReq(srv.baseUrl, 'PATCH', `/api/admin/demo-accounts/${createdAccount.id}`, {
      token: h.adminToken,
      body: { allowedPanels: ['doctor'] },
    });
    assert.equal(patchPanels.status, 200);
    const meAfterPatch = await jsonReq(srv.baseUrl, 'GET', '/api/demo/auth/me', { token: demoToken });
    assert.equal(meAfterPatch.status, 200);
    assert.deepEqual((meAfterPatch.data?.session as { demoAllowedPanels: string[] }).demoAllowedPanels, ['doctor']);
    assert.equal(
      (await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/switch-panel', {
        token: demoToken,
        body: { panelId: 'reception' },
      })).status,
      403
    );

    // 11. Disable account immediately blocks existing session AND login
    assert.equal(
      (await jsonReq(srv.baseUrl, 'POST', `/api/admin/demo-accounts/${createdAccount.id}/disable`, {
        token: h.adminToken,
      })).status,
      200
    );
    assert.equal((await jsonReq(srv.baseUrl, 'GET', '/api/demo/auth/me', { token: demoToken })).status, 401);
    const disabledLogin = await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/login', {
      body: { email: 'rajesh@sunrisecare.in', password: plainPassword },
    });
    assert.equal(disabledLogin.status, 403);
    assert.equal(
      disabledLogin.data?.message,
      'Your demo access is currently unavailable. Please contact TAQVION.'
    );

    // 12. Re-enable & login again, then password reset invalidates old session immediately
    assert.equal(
      (await jsonReq(srv.baseUrl, 'POST', `/api/admin/demo-accounts/${createdAccount.id}/enable`, {
        token: h.adminToken,
      })).status,
      200
    );
    const login2 = await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/login', {
      body: { email: 'rajesh@sunrisecare.in', password: plainPassword },
    });
    assert.equal(login2.status, 200);
    const token2 = String(login2.data?.accessToken || '');

    const resetRes = await jsonReq(
      srv.baseUrl,
      'POST',
      `/api/admin/demo-accounts/${createdAccount.id}/reset-password`,
      { token: h.adminToken, body: { autoGeneratePassword: true } }
    );
    assert.equal(resetRes.status, 200);
    const newPassword = String(resetRes.data?.password || '');
    assert.equal((await jsonReq(srv.baseUrl, 'GET', '/api/demo/auth/me', { token: token2 })).status, 401);

    // 13. Login with new password then revoke account immediately blocks access
    const login3 = await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/login', {
      body: { email: 'rajesh@sunrisecare.in', password: newPassword },
    });
    assert.equal(login3.status, 200);
    const token3 = String(login3.data?.accessToken || '');

    assert.equal(
      (await jsonReq(srv.baseUrl, 'POST', `/api/admin/demo-accounts/${createdAccount.id}/revoke`, {
        token: h.adminToken,
      })).status,
      200
    );
    assert.equal((await jsonReq(srv.baseUrl, 'GET', '/api/demo/auth/me', { token: token3 })).status, 401);

    // 14. Logout invalidates token
    const logoutAccount = await jsonReq(srv.baseUrl, 'POST', '/api/admin/demo-accounts', {
      token: h.adminToken,
      body: {
        clientName: 'Logout Test',
        email: 'logout@example.com',
        autoGeneratePassword: true,
        validityPreset: '3d',
        allowedPanels: ['billing'],
      },
    });
    const loLogin = await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/login', {
      body: { email: 'logout@example.com', password: String(logoutAccount.data?.password || '') },
    });
    const loToken = String(loLogin.data?.accessToken || '');
    assert.equal(loLogin.data?.landingRoute, '/billing');
    assert.equal((await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/logout', { token: loToken })).status, 200);
    assert.equal((await jsonReq(srv.baseUrl, 'GET', '/api/demo/auth/me', { token: loToken })).status, 401);

    // 15. Brute-force lockout after 5 consecutive failed logins
    for (let i = 0; i < 5; i += 1) {
      await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/login', {
        body: { email: 'logout@example.com', password: 'WrongPassword@1' },
      });
    }
    const lockedRes = await jsonReq(srv.baseUrl, 'POST', '/api/demo/auth/login', {
      body: { email: 'logout@example.com', password: String(logoutAccount.data?.password || '') },
    });
    assert.equal(lockedRes.status, 429);

    // 16. exportState / hydrateState round-trip preserves demo accounts & logs (PostgreSQL sync contract)
    const exported = h.controller.exportState();
    assert.ok(exported.accounts.length >= 2);
    const h2 = setupTestHarness();
    try {
      h2.controller.hydrateState(exported);
      assert.equal(h2.controller.getAccountCount(), exported.accounts.length);
      assert.equal(h2.controller.computeStats().totalAccounts, exported.accounts.length);
    } finally {
      h2.cleanup();
    }
  } finally {
    await srv.close();
    h.cleanup();
  }
});

test('DemoAccessManagementPage renders safely on initial load with zero exceptions', () => {
  const html = renderToStaticMarkup(React.createElement(DemoAccessManagementPage));
  assert.ok(html.includes('Demo Access Management'));
  assert.ok(html.includes('Demo Accounts (0)'));
  assert.ok(html.includes('Demo Activity &amp; Audit Log (0)'));
});

test('demoAccessClient normalizes legacy response shapes and rejects non-JSON HTML responses', async () => {
  const origFetch = globalThis.fetch;
  try {
    // Non-JSON 200 (e.g. SPA HTML fallback) must throw DemoApiError
    globalThis.fetch = (async () =>
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as typeof fetch;
    await assert.rejects(() => demoAccessClient.listAccounts(), /invalid response/i);

    // Legacy { logs } shape still normalizes cleanly to { auditLogs }
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ logs: [{ id: 'a1', action: 'login_success', clientEmail: 'a@b.com', actorName: 'A', details: 'ok', timestamp: new Date().toISOString(), demoAccountId: null }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    const audit = await demoAccessClient.listAuditLogs();
    assert.equal(audit.auditLogs.length, 1);

    // Partial list response defaults stats & arrays safely
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    const list = await demoAccessClient.listAccounts();
    assert.deepEqual(list.accounts, []);
    assert.equal(list.stats.totalAccounts, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

