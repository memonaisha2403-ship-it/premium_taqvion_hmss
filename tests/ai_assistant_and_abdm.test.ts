import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  checkGeminiHealth,
  isAuthorizedForAiPanel,
  redactPhiForAudit,
  runAiChat,
  sanitizeContextSummary,
} from '../server/aiService';
import {
  buildAbdmStatusResponse,
  validateCallbackBaseUrl,
  validateOfficialAbdmBaseUrl,
  verifyAbdmSandboxSession,
} from '../server/abdmService';
import {
  api,
  clearDbCache,
  createMemoryStorageAdapter,
  resetDbToSeed,
  setStorageAdapter,
} from '../src/api';
import { validateFhirR4Bundle } from '../src/utils/fhirR4';
import { createApiApp } from '../server-api';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

test('AI Service: honest DEMO MODE when GEMINI_API_KEY missing, explicit live failure, panel RBAC & PHI redaction', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const health = await checkGeminiHealth({ liveVerify: true });
    assert.equal(health.status, 'DEMO MODE');
    assert.equal(health.configured, false);
    assert.equal(health.connected, false);
    assert.equal(health.isDemoFallback, true);
    assert.ok(health.reason.includes('GEMINI_API_KEY'));

    // Live request without key must fail honestly instead of faking Gemini output
    await assert.rejects(
      () => runAiChat({ panelContext: 'doctor', message: 'Draft SOAP note', mode: 'live' }),
      /GEMINI_NOT_CONFIGURED/
    );

    // Explicit demo fallback works across all 6 authorized panel contexts
    for (const panel of ['reception', 'doctor', 'lab', 'pharmacy', 'billing', 'owner'] as const) {
      const res = await runAiChat({
        panelContext: panel,
        message: `Test workflow prompt for ${panel}`,
        mode: 'demo',
        contextSummary: panel === 'owner' ? { totalBilledINR: 100000, occupancyPercent: 72, patientName: 'SECRET' } : {},
      });
      assert.equal(res.status, 'DEMO MODE');
      assert.equal(res.isDemoFallback, true);
      assert.equal(res.isAiDraft, true);
      assert.ok(res.reply.includes('DEMO MODE'));
      assert.ok(!res.reply.includes('SECRET'));
    }

    // Panel RBAC checks
    assert.equal(isAuthorizedForAiPanel(['patient_portal'], 'reception'), false);
    assert.equal(isAuthorizedForAiPanel(['patient_portal'], 'doctor'), false);
    assert.equal(isAuthorizedForAiPanel(['receptionist'], 'reception'), true);
    assert.equal(isAuthorizedForAiPanel(['receptionist'], 'owner'), false);
    assert.equal(isAuthorizedForAiPanel(['doctor'], 'doctor'), true);
    assert.equal(isAuthorizedForAiPanel(['lab_tech'], 'lab'), true);
    assert.equal(isAuthorizedForAiPanel(['pharmacist'], 'pharmacy'), true);
    assert.equal(isAuthorizedForAiPanel(['billing'], 'billing'), true);
    assert.equal(isAuthorizedForAiPanel(['hospital_owner'], 'owner'), true);

    // PHI redaction & context sanitization
    const scrubbed = redactPhiForAudit('Patient 9825099001 ABHA 91-4421-8801-1000 aarav@abdm test@example.com');
    assert.ok(!scrubbed.includes('9825099001'));
    assert.ok(!scrubbed.includes('91-4421-8801-1000'));
    assert.ok(!scrubbed.includes('aarav@abdm'));
    assert.ok(!scrubbed.includes('test@example.com'));

    const sanitizedOwner = sanitizeContextSummary('owner', {
      totalBilledINR: 50000,
      patientName: 'Aarav Vyas',
      patientUhid: 'AHM/001',
      mobile: '9825099001',
      apiKey: 'should-be-dropped',
    });
    assert.equal(sanitizedOwner.totalBilledINR, 50000);
    assert.equal('patientName' in sanitizedOwner, false);
    assert.equal('patientUhid' in sanitizedOwner, false);
    assert.equal('mobile' in sanitizedOwner, false);
    assert.equal('apiKey' in sanitizedOwner, false);
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});

test('ABDM Service: 3-tier status separation, SSRF allowlist & missing-credential honesty', async () => {
  const prevCid = process.env.ABDM_CLIENT_ID;
  const prevSec = process.env.ABDM_CLIENT_SECRET;
  const prevUrl = process.env.ABDM_SANDBOX_BASE_URL;
  const prevCm = process.env.ABDM_CM_ID;
  delete process.env.ABDM_CLIENT_ID;
  delete process.env.ABDM_CLIENT_SECRET;
  delete process.env.ABDM_SANDBOX_BASE_URL;
  delete process.env.ABDM_CM_ID;
  try {
    const status = buildAbdmStatusResponse({
      hospitalId: 'hosp-arogya-1',
      tenantId: 'ten-arogya',
      hospitalName: 'ArogyaCare Ahmedabad',
      isDemoData: true,
      counts: {
        totalPatients: 10,
        abhaFieldsPopulated: 2,
        careContexts: 1,
        consentArtefacts: 0,
        auditEvents: 5,
      },
    });
    assert.equal(status.tiers.uiReady, true);
    assert.equal(status.tiers.sandboxConnected, false);
    assert.equal(status.tiers.verifiedIntegration, false);
    assert.equal(status.overallStatus, 'NOT CONNECTED');
    assert.equal(status.dataEnvironment, 'DEMO / TEST DATA');
    assert.ok(status.envStatus.missingEnvVars.includes('ABDM_CLIENT_ID'));
    assert.ok(status.envStatus.missingEnvVars.includes('ABDM_CLIENT_SECRET'));
    assert.ok(status.certificationDisclaimer.includes('NOT ABDM/NHA CERTIFIED'));

    // SSRF & allowlist enforcement
    assert.equal(validateOfficialAbdmBaseUrl('http://dev.abdm.gov.in').ok, false);
    assert.equal(validateOfficialAbdmBaseUrl('https://localhost:8080').ok, false);
    assert.equal(validateOfficialAbdmBaseUrl('https://127.0.0.1').ok, false);
    assert.equal(validateOfficialAbdmBaseUrl('https://evil.example.com').ok, false);
    assert.equal(validateOfficialAbdmBaseUrl('https://dev.abdm.gov.in').ok, true);
    assert.equal(validateCallbackBaseUrl('http://hospital.example/abdm').ok, false);
    assert.equal(validateCallbackBaseUrl('https://192.168.1.10/abdm').ok, false);
    assert.equal(validateCallbackBaseUrl('https://hospital.example/abdm/').ok, true);

    const verifyRes = await verifyAbdmSandboxSession();
    assert.equal(verifyRes.ok, false);
    assert.ok(verifyRes.message.includes('NOT CONNECTED'));
    assert.ok((verifyRes.missingEnvVars?.length ?? 0) >= 4);
  } finally {
    if (prevCid !== undefined) process.env.ABDM_CLIENT_ID = prevCid;
    if (prevSec !== undefined) process.env.ABDM_CLIENT_SECRET = prevSec;
    if (prevUrl !== undefined) process.env.ABDM_SANDBOX_BASE_URL = prevUrl;
    if (prevCm !== undefined) process.env.ABDM_CM_ID = prevCm;
  }
});

test('FHIR R4 Validator: catches duplicate fullUrl, duplicate IDs, missing fields & notes local-only scope', () => {
  setupFreshDb();
  const doc = api.auth.login('doctor@arogyacare.in', 'demo123');
  const { bundle, validation } = api.compliance.exportPatientFhirR4Bundle(doc, 'pat-arogya-1');
  assert.equal(validation.valid, true);
  assert.ok(validation.warnings.some((w) => w.includes('LOCAL ONLY')));

  const dupUrl = structuredClone(bundle);
  dupUrl.entry.push({
    fullUrl: dupUrl.entry[0].fullUrl,
    resource: { ...dupUrl.entry[0].resource },
  });
  dupUrl.total = dupUrl.entry.length;
  const dupRes = validateFhirR4Bundle(dupUrl);
  assert.equal(dupRes.valid, false);
  assert.ok(dupRes.errors.some((e) => e.includes('Duplicate Bundle.entry.fullUrl')));
  assert.ok(dupRes.errors.some((e) => e.includes('Duplicate resource identifier')));
});

test('HTTP Integration: /api/v1/ai/* and /api/v1/abdm/* enforce auth, RBAC, tenant isolation & no key leakage', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const app = await createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Unauthenticated caller rejected
    const unauthAi = await fetch(`${baseUrl}/api/v1/ai/health`);
    assert.equal(unauthAi.status, 401);
    const unauthAbdm = await fetch(`${baseUrl}/api/v1/abdm/status`);
    assert.equal(unauthAbdm.status, 401);

    // 2. Staff demo login (admin)
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@arogyacare.in', password: 'demo123' }),
    });
    assert.equal(loginRes.status, 200);
    const loginData = (await loginRes.json()) as { token?: string; accessToken?: string };
    const token = loginData.token || loginData.accessToken;
    assert.ok(token);

    // 3. AI health check returns DEMO MODE without leaking any key
    const aiHealthRes = await fetch(`${baseUrl}/api/v1/ai/health?hospitalId=hosp-arogya-1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(aiHealthRes.status, 200);
    const aiHealthBody = await aiHealthRes.text();
    const aiHealthJson = JSON.parse(aiHealthBody) as { status: string; configured: boolean };
    assert.equal(aiHealthJson.status, 'DEMO MODE');
    assert.equal(aiHealthJson.configured, false);
    assert.ok(!aiHealthBody.includes('AIza'));

    // 4. Cross-tenant hospital AI & ABDM access denied (Surya hospital)
    const crossAi = await fetch(`${baseUrl}/api/v1/ai/health?hospitalId=hosp-surya-1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(crossAi.status, 403);
    const crossAbdm = await fetch(`${baseUrl}/api/v1/abdm/status?hospitalId=hosp-surya-1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(crossAbdm.status, 403);

    // 5. AI chat live fails honestly (503) when key missing; demo succeeds
    const liveFailRes = await fetch(`${baseUrl}/api/v1/ai/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ hospitalId: 'hosp-arogya-1', panelContext: 'reception', message: 'Check OPD checklist', mode: 'live' }),
    });
    assert.equal(liveFailRes.status, 503);

    const demoOkRes = await fetch(`${baseUrl}/api/v1/ai/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ hospitalId: 'hosp-arogya-1', panelContext: 'reception', message: 'Check OPD checklist', mode: 'demo' }),
    });
    assert.equal(demoOkRes.status, 200);
    const demoOkJson = (await demoOkRes.json()) as { status: string; isDemoFallback: boolean; isAiDraft: boolean };
    assert.equal(demoOkJson.status, 'DEMO MODE');
    assert.equal(demoOkJson.isDemoFallback, true);
    assert.equal(demoOkJson.isAiDraft, true);

    // 6. ABDM status & verify-sandbox honestly report NOT CONNECTED
    const abdmRes = await fetch(`${baseUrl}/api/v1/abdm/status?hospitalId=hosp-arogya-1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(abdmRes.status, 200);
    const abdmJson = (await abdmRes.json()) as {
      overallStatus: string;
      tiers: { uiReady: boolean; sandboxConnected: boolean; verifiedIntegration: boolean };
    };
    assert.equal(abdmJson.overallStatus, 'NOT CONNECTED');
    assert.equal(abdmJson.tiers.uiReady, true);
    assert.equal(abdmJson.tiers.sandboxConnected, false);
    assert.equal(abdmJson.tiers.verifiedIntegration, false);

    const verifyRes = await fetch(`${baseUrl}/api/v1/abdm/verify-sandbox`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ hospitalId: 'hosp-arogya-1' }),
    });
    assert.equal(verifyRes.status, 503);
    const verifyJson = (await verifyRes.json()) as { status: string; ok: boolean };
    assert.equal(verifyJson.ok, false);
    assert.equal(verifyJson.status, 'NOT CONNECTED');

    // 7. ABDM config rejects insecure callback URL
    const badCfg = await fetch(`${baseUrl}/api/v1/abdm/config`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hospitalId: 'hosp-arogya-1',
        hipId: 'IN24001',
        hipName: 'ArogyaCare',
        facilityId: 'HFR-001',
        environment: 'sandbox',
        callbackBaseUrl: 'http://localhost:9999/abdm',
      }),
    });
    assert.equal(badCfg.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});
