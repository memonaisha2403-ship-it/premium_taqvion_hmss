import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { isPgQuotaError } from '../server/pgStore';
import { clearDbCache } from '../src/api/store';
import { useAuthStore } from '../src/store/useAuthStore';
import { AppShell } from '../src/components/layout/AppShell';
import { LoginPage } from '../src/modules/auth/LoginPage';
import { AiAssistantPage } from '../src/modules/ai/AiAssistantPage';
import { ComplianceHardeningPage } from '../src/modules/compliance/ComplianceHardeningPage';
import type { SessionContext } from '../src/types/auth';

async function startIsolatedServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-p0-recovery-'));
  const prevCwd = process.cwd();
  const prevFounderEmail = process.env.FOUNDER_EMAIL;
  const prevFounderPw = process.env.FOUNDER_INITIAL_PASSWORD;
  const prevJwt = process.env.JWT_SECRET;
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevDb = process.env.DATABASE_URL;
  const prevPg = process.env.POSTGRES_URL;
  const prevNeon = process.env.NEON_DATABASE_URL;
  const prevPrisma = process.env.POSTGRES_PRISMA_URL;

  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.NEON_DATABASE_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  process.env.FOUNDER_EMAIL = 'taqvion91@gmail.com';
  process.env.FOUNDER_INITIAL_PASSWORD = 'FounderRecoveryPassword@2026';
  process.env.JWT_SECRET = 'p0-recovery-test-jwt-secret-key-1234567890';
  process.env.GEMINI_API_KEY = 'AIzaSyFakeKeyForQuotaIsolationTest123456';
  process.chdir(tmpDir);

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
    const restore = (k: string, v: string | undefined) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    };
    restore('FOUNDER_EMAIL', prevFounderEmail);
    restore('FOUNDER_INITIAL_PASSWORD', prevFounderPw);
    restore('JWT_SECRET', prevJwt);
    restore('GEMINI_API_KEY', prevGemini);
    restore('DATABASE_URL', prevDb);
    restore('POSTGRES_URL', prevPg);
    restore('NEON_DATABASE_URL', prevNeon);
    restore('POSTGRES_PRISMA_URL', prevPrisma);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    clearDbCache();
  };

  return { baseUrl, cleanup };
}

async function reqJson(baseUrl: string, method: string, urlPath: string, opts?: { token?: string; body?: unknown }) {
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

function renderWithSession(session: SessionContext | null, node: React.ReactElement): string {
  const origUseSync = React.useSyncExternalStore;
  const prevAuthState = useAuthStore.getState();
  useAuthStore.setState({ session });
  (React as { useSyncExternalStore: typeof React.useSyncExternalStore }).useSyncExternalStore = (
    _subscribe,
    getSnapshot
  ) => getSnapshot();
  try {
    return renderToStaticMarkup(React.createElement(MemoryRouter, null, node));
  } finally {
    (React as { useSyncExternalStore: typeof React.useSyncExternalStore }).useSyncExternalStore = origUseSync;
    useAuthStore.setState(prevAuthState);
  }
}

test('P0 Recovery: PG quota classifier accurately detects Neon quota exhaustion only', () => {
  assert.equal(
    isPgQuotaError(new Error('Your account or project has exceeded the quota. Upgrade your plan to increase limits.')),
    true
  );
  assert.equal(isPgQuotaError(new Error('data transfer quota exceeded')), true);
  assert.equal(isPgQuotaError(new Error('Invalid email or password.')), false);
  assert.equal(isPgQuotaError(new Error('relation does not exist')), false);
});

test('P0 Recovery: Auth login is completely decoupled from Gemini quota exhaustion & core HMS works', async () => {
  const env = await startIsolatedServer();
  const origFetch = globalThis.fetch;
  let geminiFetchCalls = 0;
  let abdmFetchCalls = 0;

  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (/generativelanguage\.googleapis\.com/i.test(url)) {
      geminiFetchCalls += 1;
      return new Response(JSON.stringify({ error: { message: 'RESOURCE_EXHAUSTED: quota exceeded' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (/abdm\.gov\.in/i.test(url)) {
      abdmFetchCalls += 1;
      return new Response(JSON.stringify({ message: 'unreachable' }), { status: 503 });
    }
    return origFetch(input, init);
  };

  try {
    // 1. Health check & founder status succeed with zero external calls
    const health = await reqJson(env.baseUrl, 'GET', '/api/v1/health');
    assert.equal(health.status, 200);
    assert.equal(health.data?.status, 'ok');

    const status = await reqJson(env.baseUrl, 'GET', '/api/v1/auth/founder-status');
    assert.equal(status.status, 200);
    assert.equal(typeof status.data?.needsSetup, 'boolean');

    // 2. Invalid credentials return 401 securely
    const badLogin = await reqJson(env.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'taqvion91@gmail.com', password: 'WrongPassword123' },
    });
    assert.equal(badLogin.status, 401);

    // 3. Valid Founder login succeeds with ZERO Gemini/ABDM calls
    const login = await reqJson(env.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'taqvion91@gmail.com', password: 'FounderRecoveryPassword@2026' },
    });
    assert.equal(login.status, 200);
    const token = String(login.data?.accessToken || '');
    const session = { ...(login.data?.session as SessionContext), sessionToken: token };
    assert.ok(token.length > 20);
    assert.equal(geminiFetchCalls, 0, 'Login must NEVER call Gemini');
    assert.equal(abdmFetchCalls, 0, 'Login must NEVER call ABDM');

    // 4. Provision a real hospital & verify staff login also makes zero Gemini/ABDM calls
    const prov = await reqJson(env.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token,
      body: {
        idempotencyKey: 'p0-recovery-hosp-001',
        organizationName: 'Recovery Test Trust',
        legalName: 'Recovery Test Trust',
        edition: 'growth',
        subscriptionStatus: 'active',
        hospitalName: 'Recovery Test Hospital',
        hospitalCode: 'RTH',
        registrationNumber: 'GJ/RTH/2026/001',
        gstin: '24AAACR1111D1Z5',
        branchName: 'Main Branch',
        branchCode: 'RTH',
        city: 'Ahmedabad',
        state: 'Gujarat',
        pinCode: '380015',
        hospitalPhone: '0792221111',
        hospitalEmail: 'info@recoverytest.in',
        ownerName: 'Dr. Test Owner',
        ownerEmail: 'owner@recoverytest.in',
        ownerUsername: 'recovery.owner',
        ownerMobile: '9825011199',
        ownerPassword: 'OwnerRecoveryPassword@123',
        modules: {
          opd: true,
          emr: true,
          lab: true,
          pharmacy: true,
          store: true,
          billing: true,
          insurance: true,
          ipd: true,
          er_icu_ot: true,
          support: true,
          portal: true,
          ai_assistant: true,
        },
      },
    });
    assert.equal(prov.status, 201, JSON.stringify(prov.data));
    const hospId = (prov.data as { hospital: { id: string } }).hospital.id;

    const ownerLogin = await reqJson(env.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'owner@recoverytest.in', password: 'OwnerRecoveryPassword@123' },
    });
    assert.equal(ownerLogin.status, 200);
    const ownerToken = String(ownerLogin.data?.accessToken || '');
    const ownerSession = { ...(ownerLogin.data?.session as SessionContext), sessionToken: ownerToken };
    assert.equal(geminiFetchCalls, 0, 'Owner login must NEVER call Gemini');
    assert.equal(abdmFetchCalls, 0, 'Owner login must NEVER call ABDM');

    // 5. Gemini quota error in AI Workbench returns controlled 429/502 without crashing HMS
    const aiChatRes = await reqJson(env.baseUrl, 'POST', '/api/v1/ai/chat', {
      token: ownerToken,
      body: {
        hospitalId: hospId,
        panelContext: 'owner',
        mode: 'live',
        message: 'Check operational summary',
      },
    });
    assert.ok(aiChatRes.status === 429 || aiChatRes.status === 502, `Expected 429 or 502, got ${aiChatRes.status}`);
    assert.equal(aiChatRes.data?.status, 'AI UNAVAILABLE');
    assert.equal(aiChatRes.data?.ok, false);

    // Core HMS still healthy immediately after Gemini failure
    const healthAfter = await reqJson(env.baseUrl, 'GET', '/api/v1/health');
    assert.equal(healthAfter.status, 200);
    const abdmStatus = await reqJson(env.baseUrl, 'GET', `/api/v1/abdm/status?hospitalId=${hospId}`, {
      token: ownerToken,
    });
    assert.equal(abdmStatus.status, 200);
    assert.equal(abdmStatus.data?.overallStatus, 'NOT CONNECTED');

    // 6. SSR checks: Floating AI Assistant disabled by default; Workbench & ABDM preserved; Login renders cleanly
    const loginHtml = renderWithSession(null, React.createElement(LoginPage));
    assert.ok(loginHtml.includes('TAQVION HMS'));
    assert.ok(loginHtml.includes('Sign In'));

    const shellHtml = renderWithSession(
      ownerSession,
      React.createElement(AppShell, null, React.createElement('div', null, 'Dashboard Body'))
    );
    assert.ok(shellHtml.includes('Dashboard Body'));
    assert.equal(
      shellHtml.includes('Open AI Assistant'),
      false,
      'Floating AI Assistant button must be disabled by default in AppShell'
    );

    const wbHtml = renderWithSession(ownerSession, React.createElement(AiAssistantPage));
    assert.ok(wbHtml.includes('Assistive AI'));

    const compHtml = renderWithSession(ownerSession, React.createElement(ComplianceHardeningPage));
    assert.ok(compHtml.includes('Compliance Readiness'));

    void session;
  } finally {
    globalThis.fetch = origFetch;
    await env.cleanup();
  }
});
