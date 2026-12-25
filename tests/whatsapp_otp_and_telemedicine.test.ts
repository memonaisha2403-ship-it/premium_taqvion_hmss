import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DevelopmentMockWhatsAppProvider,
  MSG91WhatsAppProvider,
  MetaCloudAPIProvider,
  WHATSAPP_OTP_MESSAGES,
  createWhatsAppOtpProvider,
  loadWhatsAppOtpConfig,
  setTestWhatsAppOtpProvider,
  verifyMetaWebhookSignature,
} from '../server/whatsappOtp';
import { setOtpLogSink, type SafeOtpLogEntry } from '../server/smsOtp';
import {
  createJitsiMeeting,
  decryptMeetingUrl,
  encryptMeetingUrl,
  generateOpaqueConsultToken,
  isAllowedManualMeetingUrl,
} from '../server/videoProviders';
import {
  buildVideoConsultWhatsAppMessage,
  buildWhatsAppShareUrl,
  normalizeWhatsAppDigits,
  normalizeWhatsAppNumber,
} from '../src/utils/whatsappLink';
import {
  CANONICAL_TELEMEDICINE_LABEL,
  isTelemedicineDepartment,
  normalizeDepartmentLabel,
} from '../src/api/doctorDirectory';

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> | T {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const res = fn();
    if (res && typeof (res as Promise<T>).then === 'function') {
      return (res as Promise<T>).finally(restore);
    }
    restore();
    return res;
  } catch (err) {
    restore();
    throw err;
  }
}

function signMetaWebhook(rawBody: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

test('Unit: MetaCloudAPIProvider handles accepted, rejected, and timeout responses', async () => {
  const realFetch = globalThis.fetch;
  try {
    // Accepted
    globalThis.fetch = async (url, init) => {
      assert.match(String(url), /graph\.facebook\.com\/v21\.0\/phone-123\/messages/);
      assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer meta-token-xyz');
      const body = JSON.parse(String(init?.body)) as {
        messaging_product: string;
        type: string;
        template: { name: string };
      };
      assert.equal(body.messaging_product, 'whatsapp');
      assert.equal(body.type, 'template');
      assert.equal(body.template.name, 'taqvion_patient_otp');
      return new Response(
        JSON.stringify({ messages: [{ id: 'wamid.TEST123', message_status: 'accepted' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };
    const meta = new MetaCloudAPIProvider({
      accessToken: 'meta-token-xyz',
      phoneNumberId: 'phone-123',
      templateName: 'taqvion_patient_otp',
    });
    assert.equal(meta.isConfigured(), true);
    const ok = await meta.sendOtp({
      mobileE164: '+919825099001',
      mobileDigits: '919825099001',
      otpCode: '123456',
      expirySeconds: 300,
    });
    assert.equal(ok.accepted, true);
    assert.equal(ok.provider, 'meta');
    assert.equal(ok.providerRequestId, 'wamid.TEST123');
    assert.equal(ok.deliveryStatus, 'accepted_by_provider');

    // Rejected
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'Template not approved' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    const rej = await meta.sendOtp({
      mobileE164: '+919825099001',
      mobileDigits: '919825099001',
      otpCode: '123456',
      expirySeconds: 300,
    });
    assert.equal(rej.accepted, false);
    assert.equal(rej.errorCode, 'PROVIDER_REJECTED');

    // Timeout
    globalThis.fetch = async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    };
    const timedOut = await meta.sendOtp({
      mobileE164: '+919825099001',
      mobileDigits: '919825099001',
      otpCode: '123456',
      expirySeconds: 300,
    });
    assert.equal(timedOut.accepted, false);
    assert.equal(timedOut.errorCode, 'PROVIDER_TIMEOUT');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Unit: MSG91WhatsAppProvider handles accepted and rejected responses', async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      assert.match(String(url), /api\.msg91\.com\/api\/v5\/whatsapp\/whatsapp-outbound-message\/bulk/);
      assert.equal((init?.headers as Record<string, string>).authkey, 'msg91-wa-key');
      return new Response(JSON.stringify({ status: 'success', data: { request_id: 'msg91wa-001' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const msg91Wa = new MSG91WhatsAppProvider({
      authKey: 'msg91-wa-key',
      integratedNumber: '919876543210',
      templateName: 'taqvion_otp_wa',
    });
    assert.equal(msg91Wa.isConfigured(), true);
    const ok = await msg91Wa.sendOtp({
      mobileE164: '+919825099001',
      mobileDigits: '919825099001',
      otpCode: '654321',
      expirySeconds: 300,
    });
    assert.equal(ok.accepted, true);
    assert.equal(ok.provider, 'msg91_whatsapp');
    assert.equal(ok.providerRequestId, 'msg91wa-001');

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ status: 'fail', hasError: true }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    const rej = await msg91Wa.sendOtp({
      mobileE164: '+919825099001',
      mobileDigits: '919825099001',
      otpCode: '654321',
      expirySeconds: 300,
    });
    assert.equal(rej.accepted, false);
    assert.equal(rej.errorCode, 'PROVIDER_REJECTED');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Unit: DevelopmentMockWhatsAppProvider is strictly disabled in production', () => {
  withEnv({ NODE_ENV: 'production', WHATSAPP_OTP_PROVIDER: 'mock' }, () => {
    const cfg = loadWhatsAppOtpConfig();
    assert.equal(cfg.isProduction, true);
    assert.equal(cfg.allowMockInDev, false);
    assert.equal(createWhatsAppOtpProvider(cfg), null);
    assert.throws(() => setTestWhatsAppOtpProvider(new DevelopmentMockWhatsAppProvider()), /disabled in production/i);
  });

  withEnv({ VERCEL_ENV: 'production', NODE_ENV: 'development', WHATSAPP_OTP_PROVIDER: 'mock' }, () => {
    const cfg = loadWhatsAppOtpConfig();
    assert.equal(cfg.isProduction, true);
    assert.equal(createWhatsAppOtpProvider(cfg), null);
  });
});

test('Unit: Meta webhook HMAC signature verification uses X-Hub-Signature-256 securely', () => {
  const rawBody = JSON.stringify({ entry: [] });
  const secret = 'meta-app-secret-123';
  const validSig = signMetaWebhook(rawBody, secret);
  assert.equal(verifyMetaWebhookSignature(rawBody, validSig, secret), true);
  assert.equal(verifyMetaWebhookSignature(rawBody, 'sha256=deadbeef', secret), false);
  assert.equal(verifyMetaWebhookSignature(rawBody, undefined, secret), false);
  assert.equal(verifyMetaWebhookSignature(rawBody, validSig, ''), false);
});

test('Unit: VideoProvider Jitsi rooms, manual URL allowlist, and AES-256-GCM encryption', () => {
  const jitsi1 = createJitsiMeeting({
    hospitalId: 'hosp-arogya-1',
    teleconsultId: 'tc-1',
    appointmentId: 'apt-1',
    summary: 'Consult',
    description: 'Online',
    startIso: new Date().toISOString(),
    durationMinutes: 20,
  });
  const jitsi2 = createJitsiMeeting({
    hospitalId: 'hosp-arogya-1',
    teleconsultId: 'tc-1',
    appointmentId: 'apt-1',
    summary: 'Consult',
    description: 'Online',
    startIso: new Date().toISOString(),
    durationMinutes: 20,
  });
  assert.equal(jitsi1.ok, true);
  assert.equal(jitsi1.provider, 'jitsi');
  assert.notEqual(jitsi1.meetingId, jitsi2.meetingId, 'Room IDs must be unpredictable and unique');
  assert.match(String(jitsi1.meetingUrl), /localRecording\.disable=true/);
  assert.match(String(jitsi1.meetingUrl), /fileRecordingsEnabled=false/);
  assert.match(String(jitsi1.meetingUrl), /liveStreamingEnabled=false/);

  // Manual URL allowlist checks
  assert.equal(isAllowedManualMeetingUrl('https://meet.google.com/abc-defg-hij').valid, true);
  assert.equal(isAllowedManualMeetingUrl('https://meet.jit.si/custom-room-123').valid, true);
  assert.equal(isAllowedManualMeetingUrl('https://us02web.zoom.us/j/123456789').valid, true);
  assert.equal(isAllowedManualMeetingUrl('https://taqvion.daily.co/room-1').valid, true);
  assert.equal(isAllowedManualMeetingUrl('http://meet.google.com/abc-defg-hij').valid, false);
  assert.equal(isAllowedManualMeetingUrl('javascript:alert(1)').valid, false);
  assert.equal(isAllowedManualMeetingUrl('https://evil-phishing.example.com/meet').valid, false);

  // AES-256-GCM encryption round-trip & tamper rejection
  const plain = 'https://meet.google.com/xyz-uvwx-rst';
  const enc = encryptMeetingUrl(plain, 'server-secret-value');
  assert.notEqual(enc, plain);
  assert.equal(enc.includes('meet.google.com'), false);
  assert.equal(decryptMeetingUrl(enc, 'server-secret-value'), plain);
  assert.equal(decryptMeetingUrl(enc, 'wrong-secret'), null);
  const tampered = enc.slice(0, 2) + (enc[2] === 'A' ? 'B' : 'A') + enc.slice(3);
  assert.equal(decryptMeetingUrl(tampered, 'server-secret-value'), null);

  // Opaque token format
  const tokA = generateOpaqueConsultToken();
  const tokB = generateOpaqueConsultToken();
  assert.ok(tokA.length >= 30);
  assert.notEqual(tokA, tokB);
});

test('Unit: Canonical telemedicine department normalization handles aliases', () => {
  assert.equal(CANONICAL_TELEMEDICINE_LABEL, 'Telemedicine / Video Consultation');
  assert.equal(isTelemedicineDepartment('Teleconsult'), true);
  assert.equal(isTelemedicineDepartment('Tele-Consultation'), true);
  assert.equal(isTelemedicineDepartment('Video Consult'), true);
  assert.equal(isTelemedicineDepartment('Online Consultation'), true);
  assert.equal(isTelemedicineDepartment('Cardiology'), false);
  assert.equal(normalizeDepartmentLabel('teleconsult'), 'Telemedicine / Video Consultation');
  assert.equal(normalizeDepartmentLabel('Video Consultation'), 'Telemedicine / Video Consultation');
  assert.equal(normalizeDepartmentLabel('Cardiology'), 'Cardiology');
});

test('Integration: Full Patient WhatsApp OTP flow, Meta webhook HMAC, video meeting generate/cancel, teleconsult directory, and staff regression', async () => {
  const origCwd = process.cwd();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-wa-test-'));
  process.chdir(tempDir);

  const capturedLogs: SafeOtpLogEntry[] = [];
  const sentOtps: Array<{ mobileE164: string; otpCode: string; requestId: string }> = [];
  const mockProvider = new DevelopmentMockWhatsAppProvider((msg) => sentOtps.push(msg));

  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    WHATSAPP_OTP_PROVIDER: process.env.WHATSAPP_OTP_PROVIDER,
    WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
    WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
    WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
    MSG91_AUTH_KEY: process.env.MSG91_AUTH_KEY,
    MSG91_WHATSAPP_INTEGRATED_NUMBER: process.env.MSG91_WHATSAPP_INTEGRATED_NUMBER,
    MSG91_WHATSAPP_OTP_TEMPLATE: process.env.MSG91_WHATSAPP_OTP_TEMPLATE,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REFRESH_TOKEN: process.env.GOOGLE_REFRESH_TOKEN,
    OTP_HASH_SECRET: process.env.OTP_HASH_SECRET,
    OTP_RESEND_COOLDOWN_SECONDS: process.env.OTP_RESEND_COOLDOWN_SECONDS,
    OTP_EXPIRY_SECONDS: process.env.OTP_EXPIRY_SECONDS,
    OTP_MAX_ATTEMPTS: process.env.OTP_MAX_ATTEMPTS,
    OTP_LOCKOUT_MINUTES: process.env.OTP_LOCKOUT_MINUTES,
    OTP_DAILY_LIMIT: process.env.OTP_DAILY_LIMIT,
    DATABASE_URL: process.env.DATABASE_URL,
  };

  process.env.NODE_ENV = 'test';
  process.env.WHATSAPP_OTP_PROVIDER = 'mock';
  process.env.WHATSAPP_APP_SECRET = 'test-meta-app-secret';
  process.env.OTP_HASH_SECRET = 'test-wa-otp-hash-secret-32-bytes!!';
  process.env.OTP_RESEND_COOLDOWN_SECONDS = '60';
  process.env.OTP_EXPIRY_SECONDS = '300';
  process.env.OTP_MAX_ATTEMPTS = '5';
  process.env.OTP_LOCKOUT_MINUTES = '15';
  process.env.OTP_DAILY_LIMIT = '25';
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  delete process.env.MSG91_AUTH_KEY;
  delete process.env.MSG91_WHATSAPP_INTEGRATED_NUMBER;
  delete process.env.MSG91_WHATSAPP_OTP_TEMPLATE;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GOOGLE_REFRESH_TOKEN;
  delete process.env.DATABASE_URL;

  setOtpLogSink((entry) => capturedLogs.push(entry));
  setTestWhatsAppOtpProvider(mockProvider);

  let server: http.Server | null = null;
  try {
    const { createApiApp } = await import('../server-api');
    const app = await createApiApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const jsonPost = async (urlPath: string, body: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: res.status, data };
    };

    const jsonGet = async (urlPath: string, headers: Record<string, string> = {}) => {
      const res = await fetch(`${baseUrl}${urlPath}`, { headers });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: res.status, data };
    };

    // 1. Invalid mobile returns exact WhatsApp validation message
    const invalidRes = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '12345' });
    assert.equal(invalidRes.status, 400);
    assert.equal(invalidRes.data.message, WHATSAPP_OTP_MESSAGES.invalidMobile);

    // 2. Unregistered mobile: anti-enumeration response, zero WhatsApp messages dispatched
    const beforeUnreg = sentOtps.length;
    const unregRes = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '9999988888' });
    assert.equal(unregRes.status, 200);
    assert.equal(unregRes.data.message, WHATSAPP_OTP_MESSAGES.sent);
    assert.equal(sentOtps.length, beforeUnreg);
    assert.equal('otp' in unregRes.data, false);
    assert.equal('patientName' in unregRes.data, false);

    // 3. Unconfigured WhatsApp provider returns exact 503 message
    setTestWhatsAppOtpProvider(null);
    process.env.WHATSAPP_OTP_PROVIDER = 'meta';
    const unconfRes = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '9825099001' });
    assert.equal(unconfRes.status, 503);
    assert.equal(unconfRes.data.message, WHATSAPP_OTP_MESSAGES.unavailable);

    // Restore mock WhatsApp provider
    process.env.WHATSAPP_OTP_PROVIDER = 'mock';
    setTestWhatsAppOtpProvider(mockProvider);

    // 4. Send OTP on WhatsApp for registered mobile
    const send1 = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '9825099001' });
    assert.equal(send1.status, 200);
    assert.equal(send1.data.message, WHATSAPP_OTP_MESSAGES.sent);
    assert.equal(send1.data.channel, 'whatsapp');
    assert.equal(send1.data.deliveryStatus, 'accepted_by_provider');
    assert.equal('otp' in send1.data, false);
    assert.equal('patientName' in send1.data, false);
    const ch1Id = String(send1.data.challengeId);
    const lastSent = sentOtps[sentOtps.length - 1];
    assert.ok(lastSent && /^\d{6}$/.test(lastSent.otpCode));

    // Never persisted plaintext or logged
    const otpFilePath = path.resolve(tempDir, '.data', 'taqvion_server_otp_state.json');
    const otpFileRaw = fs.readFileSync(otpFilePath, 'utf8');
    assert.equal(otpFileRaw.includes(lastSent.otpCode), false);
    assert.equal(capturedLogs.some((l) => JSON.stringify(l).includes(lastSent.otpCode)), false);

    // 5. Meta webhook HMAC rejection + valid delivery status update on otp_state
    const whPayload = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [{ id: lastSent.requestId, status: 'delivered' }],
              },
            },
          ],
        },
      ],
    });
    const badWh = await fetch(`${baseUrl}/api/v1/webhooks/whatsapp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-hub-signature-256': 'sha256=deadbeef',
      },
      body: whPayload,
    });
    assert.equal(badWh.status, 401);

    const goodWh = await fetch(`${baseUrl}/api/v1/webhooks/whatsapp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-hub-signature-256': signMetaWebhook(whPayload, 'test-meta-app-secret'),
      },
      body: whPayload,
    });
    assert.equal(goodWh.status, 200);
    const otpStateAfterWh = JSON.parse(fs.readFileSync(otpFilePath, 'utf8')) as {
      challenges: Array<{ providerRequestId?: string; deliveryStatus: string }>;
    };
    assert.equal(
      otpStateAfterWh.challenges.find((c) => c.providerRequestId === lastSent.requestId)?.deliveryStatus,
      'delivered'
    );

    // 6. Wrong OTP returns exact WhatsApp error
    const wrongOtp = await jsonPost('/api/v1/auth/patient/verify-otp', {
      mobile: '9825099001',
      otp: lastSent.otpCode === '000000' ? '111111' : '000000',
      challengeId: ch1Id,
    });
    assert.equal(wrongOtp.status, 401);
    assert.equal(wrongOtp.data.message, WHATSAPP_OTP_MESSAGES.incorrect);

    // 7. Concurrent verify: only 1 succeeds
    const [rA, rB] = await Promise.all([
      jsonPost('/api/v1/auth/patient/verify-otp', { mobile: '9825099001', otp: lastSent.otpCode, challengeId: ch1Id }),
      jsonPost('/api/v1/auth/patient/verify-otp', { mobile: '9825099001', otp: lastSent.otpCode, challengeId: ch1Id }),
    ]);
    const winners = [rA, rB].filter((r) => r.status === 200);
    assert.equal(winners.length, 1);
    const win = winners[0];

    // 8. Complete multi-profile selection if required
    let patientToken: string;
    if (win.data.requiresSelection) {
      const selToken = String(win.data.selectionToken);
      const profiles = win.data.profiles as Array<{ patientId: string }>;
      assert.ok(profiles.length >= 2);
      const badPick = await jsonPost('/api/v1/auth/patient/verify-otp', {
        selectionToken: selToken,
        patientId: 'pat-unauthorized',
      });
      assert.equal(badPick.status, 403);
      const goodPick = await jsonPost('/api/v1/auth/patient/verify-otp', {
        selectionToken: selToken,
        patientId: profiles[0].patientId,
      });
      assert.equal(goodPick.status, 200);
      assert.equal(goodPick.data.message, WHATSAPP_OTP_MESSAGES.verified);
      patientToken = String(goodPick.data.accessToken);
    } else {
      patientToken = String(win.data.accessToken);
    }

    // 9. Patient snapshot isolation & read-only sync guard
    const snapRes = await jsonGet('/api/v1/state/snapshot', { Authorization: `Bearer ${patientToken}` });
    assert.equal(snapRes.status, 200);
    const snapDb = snapRes.data.db as { patients: Array<{ mobile: string }>; otpChallenges: unknown[] };
    assert.equal(snapDb.otpChallenges.length, 0);
    assert.ok(snapDb.patients.every((p) => p.mobile.replace(/\D/g, '').slice(-10) === '9825099001'));
    const syncBlocked = await jsonPost(
      '/api/v1/state/sync',
      { clientMutationId: 'mut-wa-block', baseRevision: 0, db: snapDb },
      { Authorization: `Bearer ${patientToken}` }
    );
    assert.equal(syncBlocked.status, 403);

    // 10. Logout revokes token
    const logoutRes = await jsonPost('/api/v1/auth/patient/logout', {}, { Authorization: `Bearer ${patientToken}` });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await jsonGet('/api/v1/auth/patient/session', { Authorization: `Bearer ${patientToken}` });
    assert.equal(afterLogout.status, 401);

    // 11. Lockout test: first verify public self-registration is blocked, then register test patient via authorized Hospital Admin
    const regBlocked = await jsonPost('/api/v1/auth/patient-register', {
      hospitalId: 'hosp-arogya-1',
      fullName: 'WA Lockout Test',
      mobile: '9825022334',
      email: 'wa.lockout@example.com',
      password: 'Password#1234',
      ageYears: 29,
      gender: 'female',
    });
    assert.equal(regBlocked.status, 403);
    assert.equal(regBlocked.data.code, 'SELF_REGISTRATION_DISABLED');

    const adminLoginRes = await jsonPost('/api/v1/auth/demo-login', { email: 'admin@arogyacare.in' });
    assert.equal(adminLoginRes.status, 200);
    const adminToken = String(adminLoginRes.data.accessToken || adminLoginRes.data.token || '');
    const adminSnap = await jsonGet('/api/v1/state/snapshot', { Authorization: `Bearer ${adminToken}` });
    assert.equal(adminSnap.status, 200);
    const adminDb = adminSnap.data.db as { patients: Array<Record<string, unknown>> };
    const tsLock = new Date().toISOString();
    adminDb.patients.unshift({
      id: 'pat-wa-lockout-test',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/2026-27/99901',
      fullName: 'WA Lockout Test',
      sex: 'F',
      dob: '1997-01-01',
      ageYears: 29,
      mobile: '9825022334',
      city: 'Ahmedabad',
      pinCode: '380009',
      allergies: [],
      alerts: [],
      payerClass: 'cash',
      mergedIntoPatientId: null,
      createdAt: tsLock,
      createdBy: 'usr-arogya-admin',
      updatedAt: tsLock,
      updatedBy: 'usr-arogya-admin',
      version: 1,
      deletedAt: null,
    });
    const syncLockRes = await jsonPost(
      '/api/v1/state/sync',
      {
        clientMutationId: 'mut-wa-lockout-pat',
        baseRevision: Number(adminSnap.data.revision || 0),
        db: adminDb,
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.equal(syncLockRes.status, 200);
    const lockSend = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '9825022334' });
    assert.equal(lockSend.status, 200);
    const lockOtp = sentOtps[sentOtps.length - 1].otpCode;
    const badCode = lockOtp === '444444' ? '555555' : '444444';
    for (let i = 0; i < 4; i += 1) {
      const r = await jsonPost('/api/v1/auth/patient/verify-otp', {
        mobile: '9825022334',
        otp: badCode,
        challengeId: String(lockSend.data.challengeId),
      });
      assert.equal(r.status, 401);
      assert.equal(r.data.message, WHATSAPP_OTP_MESSAGES.incorrect);
    }
    const lockRes = await jsonPost('/api/v1/auth/patient/verify-otp', {
      mobile: '9825022334',
      otp: badCode,
      challengeId: String(lockSend.data.challengeId),
    });
    assert.equal(lockRes.status, 429);
    assert.equal(lockRes.data.message, WHATSAPP_OTP_MESSAGES.tooManyAttempts);

    // 11b. Admin Video Provider settings: email-as-OAuth-Client-ID rejected, non-HTTPS Jitsi rejected, Jitsi settings persist & test endpoint works
    const ownerLogin = await jsonPost('/api/v1/auth/demo-login', { email: 'owner@arogyacare.in' });
    assert.equal(ownerLogin.status, 200);
    const ownerToken = String(ownerLogin.data.accessToken);

    const emailAsClientId = await jsonPost(
      '/api/v1/integrations/google',
      { hospitalId: 'hosp-arogya-1', clientId: 'taqvion91@gmail.com', videoProviderMode: 'google_meet' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(emailAsClientId.status, 400);
    assert.equal(emailAsClientId.data.code, 'INVALID_OAUTH_CLIENT_ID');

    const badJitsiUrl = await jsonPost(
      '/api/v1/integrations/google',
      { hospitalId: 'hosp-arogya-1', jitsiBaseUrl: 'http://meet.jit.si', videoProviderMode: 'jitsi' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(badJitsiUrl.status, 400);
    assert.equal(badJitsiUrl.data.code, 'INVALID_JITSI_URL');

    const saveJitsi = await jsonPost(
      '/api/v1/integrations/google',
      {
        hospitalId: 'hosp-arogya-1',
        videoProviderMode: 'jitsi',
        jitsiEnabled: true,
        jitsiBaseUrl: 'https://meet.jit.si',
        jitsiRecordingDisabled: true,
        jitsiLiveStreamingDisabled: true,
      },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(saveJitsi.status, 200);
    const cfgAfterSave = await jsonGet('/api/v1/integrations/config?hospitalId=hosp-arogya-1', {
      Authorization: `Bearer ${ownerToken}`,
    });
    assert.equal(cfgAfterSave.status, 200);
    const gCfg = cfgAfterSave.data.google as {
      videoProviderMode: string;
      videoProviderStatus: string;
      jitsiEnabled: boolean;
      jitsiBaseUrl: string;
      jitsiRecordingDisabled: boolean;
      jitsiLiveStreamingDisabled: boolean;
    };
    assert.equal(gCfg.videoProviderMode, 'jitsi');
    assert.equal(gCfg.videoProviderStatus, 'ready');
    assert.equal(gCfg.jitsiEnabled, true);
    assert.equal(gCfg.jitsiBaseUrl, 'https://meet.jit.si');
    assert.equal(gCfg.jitsiRecordingDisabled, true);
    assert.equal(gCfg.jitsiLiveStreamingDisabled, true);

    const testJitsi = await jsonPost(
      '/api/v1/integrations/video/test',
      { hospitalId: 'hosp-arogya-1', provider: 'jitsi', jitsiBaseUrl: 'https://meet.jit.si' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(testJitsi.status, 200);
    assert.equal(testJitsi.data.status, 'ready');

    const testGoogle = await jsonPost(
      '/api/v1/integrations/video/test',
      { hospitalId: 'hosp-arogya-1', provider: 'google_meet' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(testGoogle.status, 200);
    assert.equal(testGoogle.data.status, 'not_configured');

    // 12. Staff demo login + Telemedicine Video Meeting Generate, Secure Join Gateway & Cancel
    const docLogin = await jsonPost('/api/v1/auth/demo-login', { email: 'doctor@arogyacare.in' });
    assert.equal(docLogin.status, 200);
    const docToken = String(docLogin.data.accessToken);
    const docSnap = await jsonGet('/api/v1/state/snapshot', { Authorization: `Bearer ${docToken}` });
    const tcList = (docSnap.data.db as { teleconsultSessions?: Array<{ id: string }> }).teleconsultSessions || [];
    const tcId = tcList[0]?.id || 'tc-demo-1';

    // Jitsi generation returns READY, opaque /consult/join/:token URL, and recordingDisabledByDefault
    const jitsiRes = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      {
        hospitalId: 'hosp-arogya-1',
        teleconsultId: tcId,
        provider: 'jitsi',
        startIso: new Date().toISOString(),
      },
      { Authorization: `Bearer ${docToken}` }
    );
    assert.equal(jitsiRes.status, 200);
    assert.equal(jitsiRes.data.status, 'READY');
    assert.equal(jitsiRes.data.provider, 'jitsi');
    assert.match(String(jitsiRes.data.consultJoinUrl), /\/consult\/join\/[A-Za-z0-9_-]{20,}$/);
    assert.equal(jitsiRes.data.recordingDisabledByDefault, true);
    const jitsiRawUrl = String(jitsiRes.data.meetingUrl);
    const jitsiToken = String(jitsiRes.data.consultJoinUrl).split('/consult/join/')[1];

    // Cross-hospital generation denied
    const crossHospRes = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      { hospitalId: 'hosp-other-999', teleconsultId: tcId, provider: 'jitsi' },
      { Authorization: `Bearer ${docToken}` }
    );
    assert.equal(crossHospRes.status, 403);

    // Secure Join Gateway: metadata does NOT expose meetingUrl before consent
    const joinInfo = await jsonGet(`/api/v1/public/consult/join/${jitsiToken}`);
    if (joinInfo.status === 200) {
      assert.equal('meetingUrl' in joinInfo.data, false, 'Meeting URL must not leak before consent');
      assert.equal(joinInfo.data.requiresConsent, true);

      // Consent required check
      const noConsent = await jsonPost(`/api/v1/public/consult/join/${jitsiToken}/consent`, {
        consentAccepted: false,
      });
      assert.equal(noConsent.status, 400);
      assert.equal(noConsent.data.code, 'CONSENT_REQUIRED');

      // With consent accepted, patient receives exact SAME room URL as doctor
      const withConsent = await jsonPost(`/api/v1/public/consult/join/${jitsiToken}/consent`, {
        consentAccepted: true,
        viewerName: 'Test Patient',
      });
      assert.equal(withConsent.status, 200);
      assert.equal(withConsent.data.meetingUrl, jitsiRawUrl);
      assert.equal(withConsent.data.recordingDisabledByDefault, true);
    }

    // Manual invalid link blocked
    const badManual = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      { hospitalId: 'hosp-arogya-1', teleconsultId: tcId, provider: 'manual', manualUrl: 'https://phish.example.com/x' },
      { Authorization: `Bearer ${docToken}` }
    );
    assert.equal(badManual.status, 400);

    // Manual valid HTTPS Google Meet link accepted (revokes previous Jitsi token!)
    const goodManual = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      { hospitalId: 'hosp-arogya-1', teleconsultId: tcId, provider: 'manual', manualUrl: 'https://meet.google.com/abc-defg-hij' },
      { Authorization: `Bearer ${docToken}` }
    );
    assert.equal(goodManual.status, 200);
    assert.equal(goodManual.data.provider, 'manual');
    const revokedOld = await jsonGet(`/api/v1/public/consult/join/${jitsiToken}`);
    assert.equal(revokedOld.status, 410);
    const manualToken = String(goodManual.data.consultJoinUrl).split('/consult/join/')[1];

    // Google Meet unconfigured returns honest 422 (no fake link)
    const gUnconf = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      { hospitalId: 'hosp-arogya-1', teleconsultId: tcId, provider: 'google_meet' },
      { Authorization: `Bearer ${docToken}` }
    );
    assert.equal(gUnconf.status, 422);
    assert.equal(gUnconf.data.code, 'GOOGLE_NOT_CONNECTED');

    // Cancel clears meeting state & revokes active join token
    if (tcList[0]?.id) {
      const cancelRes = await jsonPost(
        '/api/v1/telemedicine/meeting/cancel',
        { hospitalId: 'hosp-arogya-1', teleconsultId: tcList[0].id },
        { Authorization: `Bearer ${docToken}` }
      );
      assert.equal(cancelRes.status, 200);
      assert.equal(cancelRes.data.status, 'cancelled');
      const afterCancel = await jsonGet(`/api/v1/public/consult/join/${manualToken}`);
      assert.equal(afterCancel.status, 410);
    }

    // 13. Public hospital doctors endpoint returns normalized telemedicine label & schedule flags
    const pubDocs = await jsonGet('/api/v1/public/hospitals/hosp-arogya-1/doctors');
    assert.equal(pubDocs.status, 200);
    const docsArr = pubDocs.data.doctors as Array<{
      canonicalServiceLabel?: string;
      hasVideoSchedule?: boolean;
      supportsOnline?: boolean;
    }>;
    assert.ok(docsArr.length >= 1);
    assert.equal(docsArr[0].canonicalServiceLabel, 'Telemedicine / Video Consultation');
    assert.equal(typeof docsArr[0].hasVideoSchedule, 'boolean');
    assert.equal(typeof docsArr[0].supportsOnline, 'boolean');

    // 13b. Reception-to-Patient WhatsApp Appointment Notification & Owner Controls
    const receptionLogin = await jsonPost('/api/v1/auth/demo-login', { email: 'reception@arogyacare.in' });
    assert.equal(receptionLogin.status, 200);
    const receptionToken = String(receptionLogin.data.accessToken);

    // Non-admin cannot test WhatsApp config
    const recTestDenied = await jsonPost(
      '/api/v1/integrations/whatsapp/test',
      { hospitalId: 'hosp-arogya-1' },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(recTestDenied.status, 403);

    // Unconfigured test returns exact message
    const waTestUnconf = await jsonPost(
      '/api/v1/integrations/whatsapp/test',
      { hospitalId: 'hosp-arogya-1' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(waTestUnconf.status, 200);
    assert.equal(waTestUnconf.data.ok, false);
    assert.equal(waTestUnconf.data.status, 'not_configured');
    assert.equal(
      waTestUnconf.data.message,
      'WhatsApp Business API is not configured. Please contact Hospital Administration.'
    );

    // Unconfigured send returns exact message
    const sendUnconf = await jsonPost(
      '/api/v1/integrations/whatsapp/send',
      {
        hospitalId: 'hosp-arogya-1',
        templateKey: 'video_consultation_confirmation',
        recipientRole: 'patient',
        recipientName: 'Riya Shah',
        recipientPhone: '+919825099001',
        consentConfirmed: true,
        appointmentId: 'apt-unconf-1',
        variables: { patientName: 'Riya Shah' },
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(sendUnconf.status, 200);
    assert.equal(sendUnconf.data.accepted, false);
    assert.equal(sendUnconf.data.delivered, false);
    assert.equal(
      sendUnconf.data.message,
      'WhatsApp Business API is not configured. Please contact Hospital Administration.'
    );

    // Consent required (400)
    const noWaConsent = await jsonPost(
      '/api/v1/integrations/whatsapp/send',
      {
        hospitalId: 'hosp-arogya-1',
        templateKey: 'video_consultation_confirmation',
        recipientRole: 'patient',
        recipientName: 'Riya Shah',
        recipientPhone: '+919825099001',
        consentConfirmed: false,
        appointmentId: 'apt-consent-1',
        variables: {},
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(noWaConsent.status, 400);
    assert.equal(noWaConsent.data.code, 'CONSENT_REQUIRED');

    // Invalid E.164 phone (400)
    const badWaPhone = await jsonPost(
      '/api/v1/integrations/whatsapp/send',
      {
        hospitalId: 'hosp-arogya-1',
        templateKey: 'video_consultation_confirmation',
        recipientRole: 'patient',
        recipientName: 'Riya Shah',
        recipientPhone: '12345',
        consentConfirmed: true,
        appointmentId: 'apt-badphone-1',
        variables: {},
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(badWaPhone.status, 400);
    assert.equal(badWaPhone.data.code, 'INVALID_WHATSAPP_NUMBER');

    // Cross-hospital send forbidden (403)
    const crossWaSend = await jsonPost(
      '/api/v1/integrations/whatsapp/send',
      {
        hospitalId: 'hosp-other-999',
        templateKey: 'video_consultation_confirmation',
        recipientRole: 'patient',
        recipientName: 'Riya Shah',
        recipientPhone: '+919825099001',
        consentConfirmed: true,
        appointmentId: 'apt-cross-1',
        variables: {},
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(crossWaSend.status, 403);

    // Owner saves WhatsApp Cloud API config with new fields (never leaks raw token)
    const saveWaCfg = await jsonPost(
      '/api/v1/integrations/whatsapp',
      {
        hospitalId: 'hosp-arogya-1',
        enabled: true,
        phoneNumberId: '102938475612345',
        businessAccountId: '192837465019283',
        apiVersion: 'v21.0',
        senderName: 'ArogyaCare HMS',
        accessToken: 'EAAG_SECRET_TOKEN_9876',
        webhookVerifyToken: 'verify-tok-123',
        templateLanguage: 'hi',
        consultLinkExpiryHours: 48,
        enableReminders: true,
        enableCancellationAlerts: true,
        enableRescheduleAlerts: false,
        allowManualResend: true,
      },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(saveWaCfg.status, 200);
    assert.equal(JSON.stringify(saveWaCfg.data).includes('EAAG_SECRET_TOKEN_9876'), false);
    const waPub = saveWaCfg.data.whatsapp as {
      hasAccessToken: boolean;
      tokenLast4: string;
      templateLanguage: string;
      consultLinkExpiryHours: number;
      enableRescheduleAlerts: boolean;
      allowManualResend: boolean;
    };
    assert.equal(waPub.hasAccessToken, true);
    assert.equal(waPub.tokenLast4, '9876');
    assert.equal(waPub.templateLanguage, 'hi');
    assert.equal(waPub.consultLinkExpiryHours, 48);
    assert.equal(waPub.enableRescheduleAlerts, false);
    assert.equal(waPub.allowManualResend, true);

    const waTestConf = await jsonPost(
      '/api/v1/integrations/whatsapp/test',
      { hospitalId: 'hosp-arogya-1' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(waTestConf.status, 200);
    assert.equal(waTestConf.data.ok, true);
    assert.equal(waTestConf.data.status, 'configured');
    assert.match(String(waTestConf.data.message), /9876/);
    assert.match(String(waTestConf.data.message), /hi/);

    // Stub Meta Graph API fetch: verify 8 non-truncated params, templateLanguage='hi', accepted=true, delivered=false
    const realFetchFn = globalThis.fetch;
    const capturedWaPayloads: Array<{
      template?: {
        name?: string;
        language?: { code?: string };
        components?: Array<{ parameters?: Array<{ text?: string }> }>;
      };
    }> = [];
    try {
      globalThis.fetch = async (url, init) => {
        if (String(url).includes('graph.facebook.com')) {
          capturedWaPayloads.push(JSON.parse(String(init?.body || '{}')));
          return new Response(JSON.stringify({ messages: [{ id: 'wamid.APPT_CONF_001' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return realFetchFn(url, init);
      };

      const longJoinUrl = `${baseUrl}/consultation/join?token=${'A'.repeat(48)}`;
      const sendOk = await jsonPost(
        '/api/v1/integrations/whatsapp/send',
        {
          hospitalId: 'hosp-arogya-1',
          templateKey: 'video_consultation_confirmation',
          recipientRole: 'patient',
          recipientName: 'Riya Shah',
          recipientPhone: '+919825099001',
          consentConfirmed: true,
          appointmentId: 'apt-live-001',
          teleconsultId: 'tc-live-001',
          variables: {
            patientName: 'Riya Shah',
            doctorName: 'Dr. Aarav Mehta',
            date: '2026-12-26',
            time: '10:30',
            type: 'Online Video Consultation',
            appointmentId: 'TC-LIVE01',
            meetingUrl: longJoinUrl,
            hospitalName: 'ArogyaCare Hospital',
          },
        },
        { Authorization: `Bearer ${receptionToken}` }
      );
      assert.equal(sendOk.status, 200);
      assert.equal(sendOk.data.accepted, true);
      assert.equal(sendOk.data.delivered, false, 'Must NOT mark delivered before webhook confirmation');
      assert.equal(sendOk.data.message, 'Appointment message successfully submitted to WhatsApp.');
      const capturedWaPayload = capturedWaPayloads[0];
      assert.equal(capturedWaPayload?.template?.language?.code, 'hi');
      const sentParams = capturedWaPayload?.template?.components?.[0]?.parameters ?? [];
      assert.equal(sentParams.length, 8, 'All 8 template parameters including join URL and hospital name must be sent');
      assert.equal(sentParams[6]?.text, longJoinUrl, 'Join URL must not be truncated at 120 chars');
      assert.equal(sentParams[7]?.text, 'Arogya Multispecialty Hospital');

      // Idempotency: repeat send deduplicates without extra Meta API call
      const sendDup = await jsonPost(
        '/api/v1/integrations/whatsapp/send',
        {
          hospitalId: 'hosp-arogya-1',
          templateKey: 'video_consultation_confirmation',
          recipientRole: 'patient',
          recipientName: 'Riya Shah',
          recipientPhone: '+919825099001',
          consentConfirmed: true,
          appointmentId: 'apt-live-001',
          teleconsultId: 'tc-live-001',
          variables: { patientName: 'Riya Shah' },
        },
        { Authorization: `Bearer ${receptionToken}` }
      );
      assert.equal(sendDup.status, 200);
      assert.equal(sendDup.data.deduplicated, true);
      assert.equal(sendDup.data.accepted, true);
      assert.equal(sendDup.data.delivered, false);
    } finally {
      globalThis.fetch = realFetchFn;
    }

    // Webhook transitions appointment log from sent -> delivered
    const apptWhBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [{ id: 'wamid.APPT_CONF_001', status: 'delivered' }],
              },
            },
          ],
        },
      ],
    });
    const apptWhRes = await fetch(`${baseUrl}/api/v1/webhooks/whatsapp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-hub-signature-256': signMetaWebhook(apptWhBody, 'test-meta-app-secret'),
      },
      body: apptWhBody,
    });
    assert.equal(apptWhRes.status, 200);

    // Status endpoint returns masked phone, delivered status, timestamp, and isolates tenants
    const statusRes = await jsonGet(
      '/api/v1/telemedicine/whatsapp-status?hospitalId=hosp-arogya-1&appointmentId=apt-live-001',
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(statusRes.status, 200);
    const statusLogs = statusRes.data.logs as Array<{
      maskedPhone: string;
      status: string;
      providerMessageId: string;
      deliveredAt?: string;
    }>;
    assert.equal(statusLogs.length, 1);
    assert.equal(statusLogs[0].maskedPhone.includes('9825099001'), false, 'Phone must be masked');
    assert.equal(statusLogs[0].status, 'delivered');
    assert.equal(statusLogs[0].providerMessageId, 'wamid.APPT_CONF_001');
    assert.ok(statusLogs[0].deliveredAt);

    const statusCross = await jsonGet(
      '/api/v1/telemedicine/whatsapp-status?hospitalId=hosp-other-999&appointmentId=apt-live-001',
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(statusCross.status, 403);

    // 13c. Reception Least-Privilege RBAC, Operational Config Projection, Duplicate Room Prevention & Failed Room Retry
    const recRole = receptionLogin.data.role as { permissions?: string[] } | undefined;
    assert.equal(
      Boolean(recRole?.permissions?.includes('hospitals.view')),
      false,
      'Reception must NOT be granted hospitals.view'
    );

    // Reception gets operational config without admin secrets/identifiers
    const recCfgRes = await jsonGet('/api/v1/integrations/config?hospitalId=hosp-arogya-1', {
      Authorization: `Bearer ${receptionToken}`,
    });
    assert.equal(recCfgRes.status, 200);
    const recWa = recCfgRes.data.whatsapp as Record<string, unknown>;
    const recGoogle = recCfgRes.data.google as Record<string, unknown>;
    assert.equal(recWa.configured, true);
    assert.equal(recWa.phoneNumberId, '');
    assert.equal(recWa.businessAccountId, '');
    assert.equal(recWa.tokenLast4, '');
    assert.equal(recWa.hasAccessToken, false);
    assert.equal(recWa.webhookVerifyTokenSet, false);
    assert.equal(recWa.hasAppSecret, false);
    assert.equal(recGoogle.accountEmail, '');
    assert.equal(recGoogle.videoProviderMode, 'jitsi');

    // Reception CANNOT call admin-only /api/v1/migration/import (root cause of pending cloud sync)
    const recMigration = await jsonPost(
      '/api/v1/migration/import',
      { db: docSnap.data.db },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(recMigration.status, 403);

    // Reception syncs a newly booked teleconsult session via staff-scoped /api/v1/state/sync
    const recSnap = await jsonGet('/api/v1/state/snapshot', { Authorization: `Bearer ${receptionToken}` });
    assert.equal(recSnap.status, 200);
    const recDbPayload = recSnap.data.db as {
      teleconsultSessions: Array<Record<string, unknown>>;
    };
    const baseTc = recDbPayload.teleconsultSessions[0];
    const newTcId = 'tc-rec-test-001';
    if (baseTc) {
      recDbPayload.teleconsultSessions.push({
        ...baseTc,
        id: newTcId,
        roomCode: 'TC-REC01',
        meetingUrl: undefined,
        meetingUrlEncrypted: undefined,
        consultJoinUrl: undefined,
        meetingProviderStatus: undefined,
        updatedAt: new Date().toISOString(),
        version: 1,
      });
    }
    const recSyncRes = await jsonPost(
      '/api/v1/state/sync',
      { clientMutationId: 'mut-rec-sync-001', baseRevision: Number(recSnap.data.revision) || 0, db: recDbPayload },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(recSyncRes.status, 200);

    // Reception generates room (READY)
    const recRoom1 = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      {
        hospitalId: 'hosp-arogya-1',
        teleconsultId: newTcId,
        appointmentId: 'apt-rec-001',
        summary: 'Reception Video Consult',
        startIso: new Date().toISOString(),
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(recRoom1.status, 200);
    assert.equal(recRoom1.data.status, 'READY');
    assert.equal(recRoom1.data.provider, 'jitsi');
    assert.match(String(recRoom1.data.consultJoinUrl), /\/consult\/join\/[A-Za-z0-9_-]{20,}$/);

    // Duplicate room prevention: second call returns exact same active room & link
    const recRoom2 = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      {
        hospitalId: 'hosp-arogya-1',
        teleconsultId: newTcId,
        appointmentId: 'apt-rec-001',
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(recRoom2.status, 200);
    assert.equal(recRoom2.data.reused, true);
    assert.equal(recRoom2.data.consultJoinUrl, recRoom1.data.consultJoinUrl);
    assert.equal(recRoom2.data.meetingUrl, recRoom1.data.meetingUrl);

    // Failed room creation & retry: Owner disables Jitsi -> 422 -> re-enables -> READY
    const disableJitsi = await jsonPost(
      '/api/v1/integrations/google',
      { hospitalId: 'hosp-arogya-1', videoProviderMode: 'jitsi', jitsiEnabled: false },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(disableJitsi.status, 200);
    const failedRoom = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      {
        hospitalId: 'hosp-arogya-1',
        teleconsultId: 'tc-rec-retry-002',
        appointmentId: 'apt-rec-002',
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(failedRoom.status, 422);
    assert.equal(failedRoom.data.code, 'JITSI_DISABLED');

    const reenableJitsi = await jsonPost(
      '/api/v1/integrations/google',
      { hospitalId: 'hosp-arogya-1', videoProviderMode: 'jitsi', jitsiEnabled: true },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(reenableJitsi.status, 200);
    const retriedRoom = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      {
        hospitalId: 'hosp-arogya-1',
        teleconsultId: 'tc-rec-retry-002',
        appointmentId: 'apt-rec-002',
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(retriedRoom.status, 200);
    assert.equal(retriedRoom.data.status, 'READY');

    // Reception sends WhatsApp WITHOUT passing hospitalName -> backend resolves it from serverDb.hospitals
    const realFetchFn2 = globalThis.fetch;
    const recWaPayloads: Array<{ template?: { components?: Array<{ parameters?: Array<{ text?: string }> }> } }> = [];
    try {
      globalThis.fetch = async (url, init) => {
        if (String(url).includes('graph.facebook.com')) {
          recWaPayloads.push(JSON.parse(String(init?.body || '{}')));
          return new Response(JSON.stringify({ messages: [{ id: 'wamid.REC_NO_HOSP_VIEW' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return realFetchFn2(url, init);
      };
      const recSendNoHosp = await jsonPost(
        '/api/v1/integrations/whatsapp/send',
        {
          hospitalId: 'hosp-arogya-1',
          templateKey: 'video_consultation_confirmation',
          recipientRole: 'patient',
          recipientName: 'Riya Shah',
          recipientPhone: '+919825099001',
          consentConfirmed: true,
          appointmentId: 'apt-rec-001',
          teleconsultId: newTcId,
          variables: {
            patientName: 'Riya Shah',
            doctorName: 'Dr. Aarav Mehta',
            date: '2026-12-26',
            time: '11:00',
            type: 'Online Video Consultation',
            appointmentId: 'TC-REC01',
          },
        },
        { Authorization: `Bearer ${receptionToken}` }
      );
      assert.equal(recSendNoHosp.status, 200);
      assert.equal(recSendNoHosp.data.accepted, true);
      assert.equal(recSendNoHosp.data.delivered, false);
      const p8 = recWaPayloads[0]?.template?.components?.[0]?.parameters ?? [];
      assert.ok(p8[6]?.text?.includes('/consult/join/'), 'Backend must attach active consultation link when omitted');
      assert.ok(p8[7]?.text && p8[7].text !== 'Hospital', 'Backend must resolve real hospitalName without hospitals.view');
    } finally {
      globalThis.fetch = realFetchFn2;
    }

    // Reception cannot modify WhatsApp config or bypass resend disabled policy
    const recModifyWa = await jsonPost(
      '/api/v1/integrations/whatsapp',
      { hospitalId: 'hosp-arogya-1', enabled: false },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(recModifyWa.status, 403);

    const disableResend = await jsonPost(
      '/api/v1/integrations/whatsapp',
      { hospitalId: 'hosp-arogya-1', enabled: true, allowManualResend: false },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(disableResend.status, 200);
    const blockedResend = await jsonPost(
      '/api/v1/integrations/whatsapp/send',
      {
        hospitalId: 'hosp-arogya-1',
        templateKey: 'video_consultation_confirmation',
        recipientRole: 'patient',
        recipientName: 'Riya Shah',
        recipientPhone: '+919825099001',
        consentConfirmed: true,
        isResend: true,
        appointmentId: 'apt-rec-001',
        variables: { patientName: 'Riya Shah' },
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(blockedResend.status, 403);
    assert.equal(blockedResend.data.code, 'RESEND_DISABLED');

    // Cross-hospital room generation denied for Reception; unauthenticated rejected with 401
    const recCrossRoom = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      { hospitalId: 'hosp-other-999', teleconsultId: newTcId },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(recCrossRoom.status, 403);
    const unauthRoom = await jsonPost('/api/v1/telemedicine/meeting/generate', {
      hospitalId: 'hosp-arogya-1',
      teleconsultId: newTcId,
    });
    assert.equal(unauthRoom.status, 401);
    const unauthWa = await jsonPost('/api/v1/integrations/whatsapp/send', {
      hospitalId: 'hosp-arogya-1',
      recipientPhone: '+919825099001',
    });
    assert.equal(unauthWa.status, 401);

    // 14. Zero-API Click-to-WhatsApp utilities & template validation (EN/HI/GU)
    assert.equal(normalizeWhatsAppNumber('+91 98765 43210'), '919876543210');
    assert.equal(normalizeWhatsAppNumber('09876543210'), '919876543210');
    assert.equal(normalizeWhatsAppNumber('9876543210'), '919876543210');
    assert.throws(() => normalizeWhatsAppNumber('123'));
    assert.equal(normalizeWhatsAppDigits('123'), null);
    assert.equal(normalizeWhatsAppDigits('not-a-number'), null);
    assert.equal(normalizeWhatsAppDigits('98765 43210'), '919876543210');

    const waShareUrl = buildWhatsAppShareUrl('+91 98765 43210', 'Hello Doctor & Patient\nhttps://example.com/teleconsult/patient/abc');
    assert.ok(waShareUrl.startsWith('https://wa.me/919876543210?text='));
    assert.ok(waShareUrl.includes(encodeURIComponent('https://example.com/teleconsult/patient/abc')));

    for (const language of ['en', 'hi', 'gu'] as const) {
      for (const event of ['confirmation', 'rescheduled', 'cancelled'] as const) {
        const rendered = buildVideoConsultWhatsAppMessage({
          hospitalName: 'ArogyaCare Hospital',
          patientName: 'Rajesh Patel',
          patientUhid: 'UHID-1001',
          doctorName: 'Dr. Mehta',
          departmentName: 'General Medicine',
          appointmentDate: '2026-12-25',
          slotTime: '11:30',
          roomCode: 'TC-1001',
          joinUrl: 'https://hospital.example/teleconsult/patient/tok123',
          language,
          event,
        });
        assert.ok(!rendered.includes('undefined'), `No undefined token in ${language}/${event}`);
        assert.ok(!rendered.includes('null'), `No null token in ${language}/${event}`);
        assert.ok(rendered.includes('Rajesh Patel'));
        assert.ok(rendered.includes('Dr. Mehta'));
        if (event !== 'cancelled') {
          assert.ok(rendered.includes('https://hospital.example/teleconsult/patient/tok123'));
        }
      }
    }

    // 15. webrtc_ready mode falls back to genuine Jitsi Meet opaque room (never Google Calendar API)
    const setWebrtcMode = await jsonPost(
      '/api/v1/integrations/google',
      {
        hospitalId: 'hosp-arogya-1',
        videoProviderMode: 'webrtc_ready',
        jitsiEnabled: true,
        jitsiBaseUrl: 'https://meet.jit.si',
      },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.equal(setWebrtcMode.status, 200);

    // Create a teleconsult session scheduled 1 hour from now in IST so consult window is active
    const istSoon = new Date(Date.now() + 60 * 60 * 1000 + 5.5 * 60 * 60 * 1000);
    const todayIso = istSoon.toISOString().slice(0, 10);
    const slotTimeIst = istSoon.toISOString().slice(11, 16);
    const liveTcId = 'tc-zero-api-001';
    const recSnapLive = await jsonGet('/api/v1/state/snapshot', { Authorization: `Bearer ${receptionToken}` });
    assert.equal(recSnapLive.status, 200);
    const liveDb = recSnapLive.data.db as { teleconsultSessions: Array<Record<string, unknown>> };
    const templateTc = liveDb.teleconsultSessions[0];
    liveDb.teleconsultSessions.push({
      ...templateTc,
      id: liveTcId,
      roomCode: 'TC-ZERO1',
      scheduledDate: todayIso,
      slotTime: slotTimeIst,
      status: 'booked',
      meetingUrl: undefined,
      meetingUrlEncrypted: undefined,
      consultJoinUrl: undefined,
      meetingProviderStatus: undefined,
      updatedAt: new Date().toISOString(),
      version: 1,
    });
    const liveSyncRes = await jsonPost(
      '/api/v1/state/sync',
      { db: liveDb, force: true },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(liveSyncRes.status, 200);

    const zeroApiRoom = await jsonPost(
      '/api/v1/telemedicine/meeting/generate',
      {
        hospitalId: 'hosp-arogya-1',
        teleconsultId: liveTcId,
        appointmentId: 'apt-zero-api-001',
        forceRegenerate: true,
        summary: 'Zero-API Video Room Check',
        startIso: new Date().toISOString(),
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(zeroApiRoom.status, 200);
    assert.equal(zeroApiRoom.data.provider, 'jitsi');
    assert.equal(zeroApiRoom.data.status, 'READY');
    assert.ok(String(zeroApiRoom.data.patientJoinUrl || '').includes('/teleconsult/patient/'));
    assert.equal(zeroApiRoom.data.doctorJoinPath, `/teleconsult/doctor/${liveTcId}`);

    const patTokenMatch = String(zeroApiRoom.data.patientJoinUrl).match(/\/teleconsult\/patient\/([A-Za-z0-9_-]+)/);
    assert.ok(patTokenMatch?.[1]);
    const publicInfoRes = await jsonGet(`/api/v1/public/consult/join/${patTokenMatch![1]}`);
    assert.equal(publicInfoRes.status, 200);
    assert.equal(publicInfoRes.data.meetingUrl, undefined, 'Never leak raw meetingUrl before consent');
    assert.ok('patientName' in publicInfoRes.data);
    assert.ok('doctorJoined' in publicInfoRes.data);
    assert.ok('consultationEnded' in publicInfoRes.data);

    // 16. WhatsApp click-to-chat share event tracking (honest statuses + cross-hospital block)
    const shareEventOk = await jsonPost(
      '/api/v1/telemedicine/whatsapp-share-event',
      {
        hospitalId: 'hosp-arogya-1',
        teleconsultId: liveTcId,
        status: 'whatsapp_opened',
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(shareEventOk.status, 200);
    assert.equal(shareEventOk.data.whatsappShareStatus, 'whatsapp_opened');

    const shareEventManual = await jsonPost(
      '/api/v1/telemedicine/whatsapp-share-event',
      {
        hospitalId: 'hosp-arogya-1',
        teleconsultId: liveTcId,
        status: 'manually_confirmed_sent',
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(shareEventManual.status, 200);
    assert.equal(shareEventManual.data.whatsappShareStatus, 'manually_confirmed_sent');

    const shareEventCrossHosp = await jsonPost(
      '/api/v1/telemedicine/whatsapp-share-event',
      {
        hospitalId: 'hosp-other-999',
        teleconsultId: liveTcId,
        status: 'whatsapp_opened',
      },
      { Authorization: `Bearer ${receptionToken}` }
    );
    assert.equal(shareEventCrossHosp.status, 403);

    // 17. Staff regression & Founder demo-login lock
    for (const email of ['owner@arogyacare.in', 'reception@arogyacare.in', 'nurse@arogyacare.in']) {
      const sr = await jsonPost('/api/v1/auth/demo-login', { email });
      assert.equal(sr.status, 200);
      assert.ok(sr.data.accessToken);
    }
    const founderDemo = await jsonPost('/api/v1/auth/demo-login', { email: 'taqvion91@gmail.com' });
    assert.ok(founderDemo.status === 403 || founderDemo.status === 404);
  } finally {
    setOtpLogSink(null);
    setTestWhatsAppOtpProvider(null);
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    process.chdir(origCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
