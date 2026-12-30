import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { runAiChat } from '../server/aiService';
import { buildPatientSafeSummary, runPatientAiChat } from '../server/patientAiAssistant';
import {
  clearDbCache,
  createMemoryStorageAdapter,
  resetDbToSeed,
  setStorageAdapter,
} from '../src/api';
import { createApiApp } from '../server-api';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

test('Staff AI context priority & Gujarati/Clinical scenarios (Central Store, Google Meet, Lab PDF, Results Inbox → Discharge)', async () => {
  // Gujarati Central Store medicine item
  const guStore = await runAiChat({
    panelContext: 'store',
    message: 'Central Store માં નવી medicine item કેવી રીતે add કરવી?',
    mode: 'demo',
    language: 'gu',
  });
  assert.equal(guStore.language, 'gu');
  assert.equal(guStore.responseKind, 'workflow_guidance');
  assert.equal(guStore.isAiDraft, false);
  assert.equal(guStore.requiresClinicianReview, false);
  assert.ok(guStore.reply.includes('/store'));
  assert.ok(guStore.reply.includes('Item Master'));

  // Gujarati Doctor Google Meet
  const guMeet = await runAiChat({
    panelContext: 'doctor',
    message: 'મારા scheduled patient સાથે Google Meet કેવી રીતે શરૂ કરવું?',
    mode: 'demo',
    language: 'gu',
  });
  assert.equal(guMeet.language, 'gu');
  assert.equal(guMeet.responseKind, 'workflow_guidance');
  assert.equal(guMeet.isAiDraft, false);
  assert.ok(guMeet.reply.includes('/telemedicine'));
  assert.ok(guMeet.reply.includes('Google Meet') || guMeet.reply.includes('ગૂગલ મીટ'));

  // Gujarati Lab independent report PDFs
  const guLab = await runAiChat({
    panelContext: 'lab',
    message: 'એક જ patient ના બે અલગ lab report PDF કેવી રીતે release કરવાના?',
    mode: 'demo',
    language: 'gu',
  });
  assert.equal(guLab.language, 'gu');
  assert.equal(guLab.responseKind, 'workflow_guidance');
  assert.equal(guLab.isAiDraft, false);
  assert.ok(guLab.reply.includes('/lis'));
  assert.ok(guLab.reply.includes('RELEASED'));

  // Clinical Results Inbox context MUST be overridden by explicit user question ("Discharge summary checklist")
  const dischargeFromInbox = await runAiChat({
    panelContext: 'lab',
    message: 'Discharge summary checklist for a routine stay.',
    mode: 'demo',
  });
  assert.equal(dischargeFromInbox.responseKind, 'clinical_draft');
  assert.equal(dischargeFromInbox.isAiDraft, true);
  assert.equal(dischargeFromInbox.requiresClinicianReview, true);
  assert.ok(/discharge summary/i.test(dischargeFromInbox.reply));
  assert.ok(!dischargeFromInbox.reply.includes('DRAFT - NOT RELEASED'));
});

test('Patient Portal AI unit safety: released-only lab counts, emergency redirect, medical advice refusal & EN/HI/GU', async () => {
  const db = setupFreshDb();
  const pat = db.patients.find((p) => p.id === 'pat-arogya-1')!;
  assert.ok(pat);

  // Add an explicit unreleased lab report version for pat-arogya-1 and confirm it is NOT counted
  const baselineReleased = db.labReportVersions.filter(
    (r) =>
      r.deletedAt === null &&
      r.tenantId === pat.tenantId &&
      r.hospitalId === pat.hospitalId &&
      r.patientId === pat.id &&
      r.status === 'released'
  ).length;
  db.labReportVersions.push({
    ...db.labReportVersions[0],
    id: 'lrv-test-unreleased',
    tenantId: pat.tenantId,
    hospitalId: pat.hospitalId,
    patientId: pat.id,
    status: 'pending_correction_approval',
    deletedAt: null,
  });

  const summary = buildPatientSafeSummary(db, pat.tenantId, pat.hospitalId, pat.id);
  assert.equal(summary.releasedLabReportsCount, baselineReleased);

  // Gujarati lab report download guidance
  const guLabRes = await runPatientAiChat({
    message: 'મારો lab report ક્યાંથી download કરી શકું?',
    language: 'gu',
    mode: 'demo',
    summary,
  });
  assert.equal(guLabRes.language, 'gu');
  assert.equal(guLabRes.responseKind, 'patient_guidance');
  assert.ok(guLabRes.reply.includes('Records & Rx'));
  assert.ok(guLabRes.reply.includes('RELEASED'));
  assert.ok(!guLabRes.reply.includes('/store'));
  assert.ok(!guLabRes.reply.includes('/lis'));

  // Emergency redirect (English & Gujarati) always triggers 108 safety guidance
  const emEn = await runPatientAiChat({
    message: 'I have severe chest pain and cannot breathe',
    mode: 'demo',
    summary,
  });
  assert.equal(emEn.responseKind, 'emergency_redirect');
  assert.ok(emEn.reply.includes('108'));

  const emGu = await runPatientAiChat({
    message: 'મને છાતીમાં દુખાવો છે',
    language: 'gu',
    mode: 'demo',
    summary,
  });
  assert.equal(emGu.responseKind, 'emergency_redirect');
  assert.ok(emGu.reply.includes('108'));

  // Medical diagnosis / dosage refusal
  const medRefuse = await runPatientAiChat({
    message: 'What dosage of antibiotic medicine for my infection should I take?',
    mode: 'demo',
    summary,
  });
  assert.equal(medRefuse.responseKind, 'patient_guidance');
  assert.ok(/cannot diagnose|prescribe|doctor/i.test(medRefuse.reply));
});

test('Patient Portal AI HTTP isolation: 401 unauth, 403 staff/patient cross-boundary, cross-patient & cross-hospital blocked', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const db = setupFreshDb();
  const patA = db.patients.find((p) => p.id === 'pat-arogya-1')!;
  const patB = db.patients.find((p) => p.id === 'pat-arogya-2' && p.hospitalId === patA.hospitalId)
    || db.patients.find((p) => p.hospitalId === patA.hospitalId && p.id !== patA.id)!;
  assert.ok(patA && patB);

  const app = await createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Unauthenticated blocked (401)
    const unauthHealth = await fetch(`${baseUrl}/api/v1/patient-portal/ai/health`);
    assert.equal(unauthHealth.status, 401);
    const unauthChat = await fetch(`${baseUrl}/api/v1/patient-portal/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Hello', mode: 'demo' }),
    });
    assert.equal(unauthChat.status, 401);

    // 2. Staff login (admin) blocked from patient-portal AI endpoints (403)
    const staffLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@arogyacare.in', password: 'demo123' }),
    });
    assert.equal(staffLoginRes.status, 200);
    const staffData = (await staffLoginRes.json()) as { token?: string; accessToken?: string };
    const staffToken = staffData.token || staffData.accessToken;
    assert.ok(staffToken);

    const staffOnPatientHealth = await fetch(`${baseUrl}/api/v1/patient-portal/ai/health`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(staffOnPatientHealth.status, 403);

    const staffOnPatientChat = await fetch(`${baseUrl}/api/v1/patient-portal/ai/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'How do I download my lab report?', mode: 'demo' }),
    });
    assert.equal(staffOnPatientChat.status, 403);

    // 3. Registered Patient A login via real portal-login endpoint
    const patLoginRes = await fetch(`${baseUrl}/api/v1/auth/patient/portal-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hospitalId: patA.hospitalId,
        countryCode: '+91',
        mobile: patA.mobile,
        uhid: patA.uhid,
      }),
    });
    assert.equal(patLoginRes.status, 200);
    const patData = (await patLoginRes.json()) as { token?: string; accessToken?: string };
    const patToken = patData.token || patData.accessToken;
    assert.ok(patToken);

    // 4. Patient A blocked from staff AI endpoints (403)
    const patOnStaffHealth = await fetch(`${baseUrl}/api/v1/ai/health?hospitalId=${patA.hospitalId}`, {
      headers: { Authorization: `Bearer ${patToken}` },
    });
    assert.equal(patOnStaffHealth.status, 403);

    const patOnStaffChat = await fetch(`${baseUrl}/api/v1/ai/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${patToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hospitalId: patA.hospitalId,
        panelContext: 'reception',
        message: 'Check OPD checklist',
        mode: 'demo',
      }),
    });
    assert.equal(patOnStaffChat.status, 403);

    // 5. Patient A health returns honest DEMO MODE
    const patHealth = await fetch(`${baseUrl}/api/v1/patient-portal/ai/health`, {
      headers: { Authorization: `Bearer ${patToken}` },
    });
    assert.equal(patHealth.status, 200);
    const patHealthJson = (await patHealth.json()) as { status: string; isDemoFallback: boolean };
    assert.equal(patHealthJson.status, 'DEMO MODE');
    assert.equal(patHealthJson.isDemoFallback, true);

    // 6. Patient A cannot access Patient B or Hospital B (403)
    const crossPatientRes = await fetch(`${baseUrl}/api/v1/patient-portal/ai/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${patToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ patientId: patB.id, message: 'Show reports', mode: 'demo' }),
    });
    assert.equal(crossPatientRes.status, 403);

    const crossHospitalRes = await fetch(`${baseUrl}/api/v1/patient-portal/ai/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${patToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ hospitalId: 'hosp-surya-1', message: 'Show reports', mode: 'demo' }),
    });
    assert.equal(crossHospitalRes.status, 403);

    // 7. Live mode without GEMINI_API_KEY fails honestly (503)
    const liveFail = await fetch(`${baseUrl}/api/v1/patient-portal/ai/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${patToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'How do I book an appointment?', mode: 'live' }),
    });
    assert.equal(liveFail.status, 503);

    // 8. Patient A Gujarati demo chat works cleanly with zero secret/staff leakage
    const okGu = await fetch(`${baseUrl}/api/v1/patient-portal/ai/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${patToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'મારો lab report ક્યાંથી download કરી શકું?',
        language: 'gu',
        mode: 'demo',
      }),
    });
    assert.equal(okGu.status, 200);
    const okGuText = await okGu.text();
    const okGuJson = JSON.parse(okGuText) as { language: string; reply: string; responseKind: string };
    assert.equal(okGuJson.language, 'gu');
    assert.equal(okGuJson.responseKind, 'patient_guidance');
    assert.ok(okGuJson.reply.includes('RELEASED'));
    assert.ok(!okGuText.includes('AIza'));
    assert.ok(!okGuJson.reply.includes('/store'));
    assert.ok(!okGuJson.reply.includes('/analytics'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});
