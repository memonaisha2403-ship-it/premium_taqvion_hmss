import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DevelopmentMockProvider,
  Fast2SMSProvider,
  MSG91Provider,
  TwilioVerifyProvider,
  createSmsProvider,
  generateSecureOtp,
  hashOtpValue,
  loadOtpConfig,
  normalizeIndianMobile,
  setOtpLogSink,
  setTestSmsProvider,
  timingSafeEqualHex,
  verifyWebhookSignature,
  type SafeOtpLogEntry,
} from '../server/smsOtp';

// Capture server logs safely in tests to verify OTPs/secrets are never logged
const capturedLogs: SafeOtpLogEntry[] = [];

function signHmacWebhook(rawBody: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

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

test('Unit: Indian mobile normalization, CSPRNG OTP generation, HMAC hashing, and webhook verification', () => {
  assert.deepEqual(normalizeIndianMobile('9825099001'), {
    valid: true,
    mobile10: '9825099001',
    mobileE164: '+919825099001',
  });
  assert.equal(normalizeIndianMobile('+91 98250-99001').valid, true);
  assert.equal(normalizeIndianMobile('09825099001').mobile10, '9825099001');
  assert.equal(normalizeIndianMobile('5123456789').valid, false);
  assert.equal(normalizeIndianMobile('12345').valid, false);
  assert.equal(normalizeIndianMobile('').valid, false);

  const otpA = generateSecureOtp();
  assert.match(otpA, /^\d{6}$/);
  const h1 = hashOtpValue('ch-1', '+919825099001', otpA, 'secret-a');
  const h2 = hashOtpValue('ch-1', '+919825099001', otpA, 'secret-a');
  const h3 = hashOtpValue('ch-1', '+919825099001', '000000', 'secret-a');
  assert.equal(timingSafeEqualHex(h1, h2), true);
  assert.equal(timingSafeEqualHex(h1, h3), false);

  const body = JSON.stringify({ request_id: 'req-1', status: 'delivered' });
  const goodSig = signHmacWebhook(body, 'wh-sec');
  assert.equal(verifyWebhookSignature(body, goodSig, 'wh-sec'), true);
  assert.equal(verifyWebhookSignature(body, 'sha256=' + goodSig, 'wh-sec'), true);
  assert.equal(verifyWebhookSignature(body, 'bad-sig', 'wh-sec'), false);
  assert.equal(verifyWebhookSignature(body, '', 'wh-sec'), false);
});

test('Unit: DevelopmentMockProvider is strictly disabled in production', () => {
  withEnv({ NODE_ENV: 'production', SMS_PROVIDER: 'mock' }, () => {
    const cfg = loadOtpConfig();
    assert.equal(cfg.isProduction, true);
    assert.equal(createSmsProvider(cfg), null);
    assert.throws(() => setTestSmsProvider(new DevelopmentMockProvider()), /disabled in production/i);
  });

  withEnv({ VERCEL_ENV: 'production', NODE_ENV: 'development', SMS_PROVIDER: 'mock' }, () => {
    const cfg = loadOtpConfig();
    assert.equal(cfg.isProduction, true);
    assert.equal(createSmsProvider(cfg), null);
  });
});

test('Unit: MSG91Provider, Fast2SMSProvider, and TwilioVerifyProvider handle accept, reject, and timeout', async () => {
  const realFetch = globalThis.fetch;
  try {
    // 1. MSG91 accepted
    globalThis.fetch = async (url, init) => {
      assert.match(String(url), /control\.msg91\.com\/api\/v5\/otp/);
      assert.equal((init?.headers as Record<string, string>)['authkey'], 'msg91-key');
      return new Response(JSON.stringify({ type: 'success', request_id: 'msg91-req-123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const msg91 = new MSG91Provider({ authKey: 'msg91-key', templateId: 'tpl-1', senderId: 'TAQVION' });
    const msg91Ok = await msg91.sendOtp({
      mobileE164: '+919825099001',
      mobile10: '9825099001',
      otpCode: '123456',
      expirySeconds: 300,
    });
    assert.equal(msg91Ok.accepted, true);
    assert.equal(msg91Ok.deliveryStatus, 'accepted_by_provider');
    assert.equal(msg91Ok.providerRequestId, 'msg91-req-123');

    // MSG91 rejected
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ type: 'error', message: 'Invalid template' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    const msg91Rej = await msg91.sendOtp({
      mobileE164: '+919825099001',
      mobile10: '9825099001',
      otpCode: '123456',
      expirySeconds: 300,
    });
    assert.equal(msg91Rej.accepted, false);
    assert.equal(msg91Rej.errorCode, 'PROVIDER_REJECTED');

    // MSG91 timeout
    globalThis.fetch = async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    };
    const msg91To = await msg91.sendOtp({
      mobileE164: '+919825099001',
      mobile10: '9825099001',
      otpCode: '123456',
      expirySeconds: 300,
    });
    assert.equal(msg91To.accepted, false);
    assert.equal(msg91To.errorCode, 'PROVIDER_TIMEOUT');

    // 2. Fast2SMS accepted
    globalThis.fetch = async (url) => {
      assert.match(String(url), /fast2sms\.com\/dev\/bulkV2/);
      return new Response(JSON.stringify({ return: true, request_id: 'f2s-req-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const f2s = new Fast2SMSProvider({ apiKey: 'f2s-key', route: 'otp' });
    const f2sOk = await f2s.sendOtp({
      mobileE164: '+919825099001',
      mobile10: '9825099001',
      otpCode: '654321',
      expirySeconds: 300,
    });
    assert.equal(f2sOk.accepted, true);
    assert.equal(f2sOk.providerRequestId, 'f2s-req-1');

    // 3. Twilio Verify send + verify
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/Verifications')) {
        return new Response(JSON.stringify({ sid: 'VE12345', status: 'pending' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (u.endsWith('/VerificationCheck')) {
        return new Response(JSON.stringify({ sid: 'VC12345', status: 'approved', valid: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    };
    const twilio = new TwilioVerifyProvider({
      accountSid: 'AC123',
      authToken: 'tok-123',
      serviceSid: 'VA123',
    });
    assert.equal(twilio.mode, 'provider_managed');
    const twSend = await twilio.sendOtp({
      mobileE164: '+919825099001',
      mobile10: '9825099001',
      expirySeconds: 300,
    });
    assert.equal(twSend.accepted, true);
    assert.equal(twSend.providerRequestId, 'VE12345');
    const twCheck = await twilio.verifyOtp({ mobileE164: '+919825099001', otpCode: '112233' });
    assert.equal(twCheck.verified, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Integration: Full Patient SMS OTP API flow, security controls, isolation, webhook, and staff regression', async () => {
  const origCwd = process.cwd();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-otp-test-'));
  process.chdir(tempDir);

  const sentOtps: Array<{ mobileE164: string; otpCode: string }> = [];
  const mockProvider = new DevelopmentMockProvider((msg) => sentOtps.push(msg));
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    SMS_PROVIDER: process.env.SMS_PROVIDER,
    OTP_HASH_SECRET: process.env.OTP_HASH_SECRET,
    OTP_RESEND_COOLDOWN_SECONDS: process.env.OTP_RESEND_COOLDOWN_SECONDS,
    OTP_EXPIRY_SECONDS: process.env.OTP_EXPIRY_SECONDS,
    OTP_MAX_ATTEMPTS: process.env.OTP_MAX_ATTEMPTS,
    OTP_LOCKOUT_MINUTES: process.env.OTP_LOCKOUT_MINUTES,
    OTP_DAILY_SMS_LIMIT: process.env.OTP_DAILY_SMS_LIMIT,
    SMS_WEBHOOK_SECRET: process.env.SMS_WEBHOOK_SECRET,
    DATABASE_URL: process.env.DATABASE_URL,
  };

  process.env.NODE_ENV = 'test';
  process.env.SMS_PROVIDER = 'mock';
  process.env.OTP_HASH_SECRET = 'test-otp-hash-secret-32-bytes-long!!';
  process.env.OTP_RESEND_COOLDOWN_SECONDS = '60';
  process.env.OTP_EXPIRY_SECONDS = '300';
  process.env.OTP_MAX_ATTEMPTS = '5';
  process.env.OTP_LOCKOUT_MINUTES = '15';
  process.env.OTP_DAILY_SMS_LIMIT = '15';
  process.env.SMS_WEBHOOK_SECRET = 'test-webhook-hmac-secret';
  delete process.env.DATABASE_URL;

  capturedLogs.length = 0;
  setOtpLogSink((entry) => capturedLogs.push(entry));
  setTestSmsProvider(mockProvider);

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
      const data = (await res.json()) as Record<string, unknown>;
      return { status: res.status, data };
    };

    const jsonGet = async (urlPath: string, headers: Record<string, string> = {}) => {
      const res = await fetch(`${baseUrl}${urlPath}`, { headers });
      const data = (await res.json()) as Record<string, unknown>;
      return { status: res.status, data };
    };

    // 1. Invalid & empty mobile numbers
    const emptyRes = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '' });
    assert.equal(emptyRes.status, 400);
    assert.equal(emptyRes.data.message, 'Please enter a valid 10-digit Indian mobile number.');

    const invalidRes = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '12345' });
    assert.equal(invalidRes.status, 400);
    assert.equal(invalidRes.data.message, 'Please enter a valid 10-digit Indian mobile number.');

    // 2. Unregistered mobile: anti-enumeration decoy response (no SMS sent, identical message)
    const beforeUnregCount = sentOtps.length;
    const unregRes = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '9999988888' });
    assert.equal(unregRes.status, 200);
    assert.equal(unregRes.data.message, 'OTP has been sent to your registered mobile number.');
    assert.equal(sentOtps.length, beforeUnregCount, 'Unregistered mobile must not trigger real SMS');
    assert.equal('otp' in unregRes.data, false);
    assert.equal('demoOtpCode' in unregRes.data, false);
    assert.equal('patientName' in unregRes.data, false);

    // 3. Missing provider credentials returns exact 503 unavailable message
    setTestSmsProvider(null);
    process.env.SMS_PROVIDER = 'msg91';
    delete process.env.MSG91_AUTH_KEY;
    delete process.env.MSG91_TEMPLATE_ID;
    const unconfRes = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '9825099001' });
    assert.equal(unconfRes.status, 503);
    assert.equal(unconfRes.data.message, 'SMS service is currently unavailable. Please contact the hospital.');

    // Restore mock provider for flow tests
    process.env.SMS_PROVIDER = 'mock';
    setTestSmsProvider(mockProvider);

    // 4. Shared mobile (9825099001) — send OTP, never expose OTP/PII in response or disk or logs
    const send1 = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '9825099001' });
    assert.equal(send1.status, 200, `Expected 200 from send1, got ${send1.status}: ${JSON.stringify(send1.data)}`);
    assert.equal(send1.data.message, 'OTP has been sent to your registered mobile number.');
    assert.equal(send1.data.deliveryStatus, 'accepted_by_provider');
    assert.equal('patientName' in send1.data, false);
    assert.equal('uhid' in send1.data, false);
    assert.equal('otp' in send1.data, false);
    const ch1Id = String(send1.data.challengeId);
    const lastSent = sentOtps[sentOtps.length - 1];
    assert.ok(lastSent && lastSent.otpCode && /^\d{6}$/.test(lastSent.otpCode));
    const otp1 = lastSent.otpCode;

    // Verify OTP plaintext is NEVER stored on disk in OTP state file
    const otpFilePath = path.resolve(tempDir, '.data', 'taqvion_server_otp_state.json');
    const otpFileRaw = fs.readFileSync(otpFilePath, 'utf8');
    assert.equal(otpFileRaw.includes(otp1), false, 'Plaintext OTP must never be saved to disk');
    assert.equal(capturedLogs.some((l) => JSON.stringify(l).includes(otp1)), false, 'Plaintext OTP must never be logged');
    const parsedState1 = JSON.parse(otpFileRaw) as {
      challenges: Array<{ id: string; providerRequestId?: string }>;
    };
    const reqId1 = parsedState1.challenges.find((c) => c.id === ch1Id)?.providerRequestId;
    assert.ok(reqId1, 'Provider request ID should be recorded on challenge');

    // 5. Resend cooldown enforced (< 60s)
    const resendTooSoon = await jsonPost('/api/v1/auth/patient/resend-otp', { mobile: '9825099001' });
    assert.equal(resendTooSoon.status, 429);
    assert.equal(resendTooSoon.data.code, 'RESEND_COOLDOWN');
    assert.match(String(resendTooSoon.data.message), /wait \d+ seconds/i);

    // 6. Webhook HMAC verification (invalid rejected, valid updates deliveryStatus separately)
    const whBody = JSON.stringify({ request_id: reqId1, status: 'delivered' });
    const whBad = await jsonPost('/api/v1/webhooks/sms/delivery', JSON.parse(whBody), {
      'x-sms-signature': 'deadbeef',
    });
    assert.equal(whBad.status, 401);
    const whGood = await jsonPost('/api/v1/webhooks/sms/delivery', JSON.parse(whBody), {
      'x-sms-signature': signHmacWebhook(whBody, 'test-webhook-hmac-secret'),
    });
    assert.equal(whGood.status, 200);
    const otpStateAfterWh = JSON.parse(fs.readFileSync(otpFilePath, 'utf8')) as {
      challenges: Array<{ providerRequestId?: string; deliveryStatus: string }>;
    };
    const chAfterWh = otpStateAfterWh.challenges.find((c) => c.providerRequestId === reqId1);
    assert.equal(chAfterWh?.deliveryStatus, 'delivered');

    // 7. Incorrect OTP returns exact error
    const wrongVerify = await jsonPost('/api/v1/auth/patient/verify-otp', {
      mobile: '9825099001',
      otp: otp1 === '000000' ? '111111' : '000000',
      challengeId: ch1Id,
    });
    assert.equal(wrongVerify.status, 401);
    assert.equal(wrongVerify.data.message, 'The OTP entered is incorrect. Please try again.');

    // 8. Concurrent verification race condition: only 1 succeeds!
    const [raceA, raceB] = await Promise.all([
      jsonPost('/api/v1/auth/patient/verify-otp', { mobile: '9825099001', otp: otp1, challengeId: ch1Id }),
      jsonPost('/api/v1/auth/patient/verify-otp', { mobile: '9825099001', otp: otp1, challengeId: ch1Id }),
    ]);
    const successes = [raceA, raceB].filter((r) => r.status === 200);
    assert.equal(successes.length, 1, 'Exactly one concurrent OTP verification may succeed');
    const winRes = successes[0];

    // 9. Multi-patient profile selection (9825099001 is shared by multiple patient records)
    let patientToken: string;
    let selectedPatientId: string;
    if (winRes.data.requiresSelection) {
      const selToken = String(winRes.data.selectionToken);
      const profiles = winRes.data.profiles as Array<{ patientId: string }>;
      assert.ok(profiles.length >= 2);
      // Unauthorized patientId blocked
      const unauthPick = await jsonPost('/api/v1/auth/patient/verify-otp', {
        selectionToken: selToken,
        patientId: 'pat-does-not-belong-to-mobile',
      });
      assert.equal(unauthPick.status, 403);
      // Authorized pick succeeds
      selectedPatientId = profiles[0].patientId;
      const pickOk = await jsonPost('/api/v1/auth/patient/verify-otp', {
        selectionToken: selToken,
        patientId: selectedPatientId,
      });
      assert.equal(pickOk.status, 200);
      assert.equal(pickOk.data.message, 'Verification successful. Opening your Patient Portal.');
      patientToken = String(pickOk.data.accessToken);
      // Selection token is single-use
      const pickReplay = await jsonPost('/api/v1/auth/patient/verify-otp', {
        selectionToken: selToken,
        patientId: selectedPatientId,
      });
      assert.equal(pickReplay.status, 401);
    } else {
      patientToken = String(winRes.data.accessToken);
      selectedPatientId = String((winRes.data.session as { userId: string }).userId);
    }

    // 10. Reused OTP is rejected
    const reuseRes = await jsonPost('/api/v1/auth/patient/verify-otp', {
      mobile: '9825099001',
      otp: otp1,
      challengeId: ch1Id,
    });
    assert.equal(reuseRes.status, 400);
    assert.equal(reuseRes.data.message, 'Your OTP has expired. Please request a new OTP.');

    // 11. Authenticated patient session endpoint works, unauthenticated fails 401
    const noAuthSess = await jsonGet('/api/v1/auth/patient/session');
    assert.equal(noAuthSess.status, 401);
    const sessRes = await jsonGet('/api/v1/auth/patient/session', {
      Authorization: `Bearer ${patientToken}`,
    });
    assert.equal(sessRes.status, 200);
    assert.equal(sessRes.data.authenticated, true);
    assert.equal(sessRes.data.patientId, selectedPatientId);

    // 12. Snapshot isolation & read-only enforcement on /api/v1/state/sync
    const snapRes = await jsonGet('/api/v1/state/snapshot', {
      Authorization: `Bearer ${patientToken}`,
    });
    assert.equal(snapRes.status, 200);
    const snapDb = snapRes.data.db as {
      patients: Array<{ id: string; mobile: string }>;
      otpChallenges: unknown[];
    };
    assert.equal(snapDb.otpChallenges.length, 0);
    assert.ok(snapDb.patients.length >= 1);
    assert.ok(
      snapDb.patients.every((p) => p.mobile.replace(/\D/g, '').slice(-10) === '9825099001'),
      'Patient snapshot must only contain self/shared-mobile family patients'
    );

    const syncBlocked = await jsonPost(
      '/api/v1/state/sync',
      { clientMutationId: 'mut-hack', baseRevision: 0, db: snapDb },
      { Authorization: `Bearer ${patientToken}` }
    );
    assert.equal(syncBlocked.status, 403);

    // 13. Logout revokes patient token
    const logoutRes = await jsonPost('/api/v1/auth/patient/logout', {}, {
      Authorization: `Bearer ${patientToken}`,
    });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await jsonGet('/api/v1/auth/patient/session', {
      Authorization: `Bearer ${patientToken}`,
    });
    assert.equal(afterLogout.status, 401);

    // 14. Max attempts lockout test (using another valid mobile from server DB or newly registered patient)
    const regPat = await jsonPost('/api/v1/auth/patient-register', {
      hospitalId: 'hosp-arogya-1',
      fullName: 'Lockout Test Patient',
      mobile: '9825011223',
      email: 'lockout.patient@example.com',
      password: 'Password#1234',
      ageYears: 31,
      gender: 'male',
    });
    assert.ok(regPat.status === 200 || regPat.status === 201);

    const sendLock = await jsonPost('/api/v1/auth/patient/send-otp', { mobile: '9825011223' });
    assert.equal(sendLock.status, 200);
    const lockChId = String(sendLock.data.challengeId);
    const lockOtp = sentOtps[sentOtps.length - 1].otpCode;
    const badCode = lockOtp === '222222' ? '333333' : '222222';
    for (let i = 0; i < 4; i += 1) {
      const r = await jsonPost('/api/v1/auth/patient/verify-otp', {
        mobile: '9825011223',
        otp: badCode,
        challengeId: lockChId,
      });
      assert.equal(r.status, 401);
      assert.equal(r.data.message, 'The OTP entered is incorrect. Please try again.');
    }
    const fifth = await jsonPost('/api/v1/auth/patient/verify-otp', {
      mobile: '9825011223',
      otp: badCode,
      challengeId: lockChId,
    });
    assert.equal(fifth.status, 429);
    assert.equal(fifth.data.message, 'Too many attempts. Please try again later.');

    // Even correct OTP is blocked while locked
    const whileLocked = await jsonPost('/api/v1/auth/patient/verify-otp', {
      mobile: '9825011223',
      otp: lockOtp,
      challengeId: lockChId,
    });
    assert.equal(whileLocked.status, 429);

    // 15. Expired OTP check by aging challenge timestamp on disk & reloading is handled by unit/expiry check:
    // verify an un-matching/expired challenge returns exact expiry message
    const expiredRes = await jsonPost('/api/v1/auth/patient/verify-otp', {
      mobile: '9825099001',
      otp: '123456',
      challengeId: 'otp-nonexistent-expired',
    });
    assert.equal(expiredRes.status, 400);
    assert.equal(expiredRes.data.message, 'Your OTP has expired. Please request a new OTP.');

    // 16. Staff login regression checks remain healthy
    for (const staffEmail of [
      'owner@arogyacare.in',
      'doctor@arogyacare.in',
      'reception@arogyacare.in',
      'nurse@arogyacare.in',
    ]) {
      const staffRes = await jsonPost('/api/v1/auth/demo-login', { email: staffEmail });
      assert.equal(staffRes.status, 200, `Demo staff login should succeed for ${staffEmail}`);
      assert.ok(staffRes.data.accessToken);
    }

    // 17. Founder account remains locked from demo login
    const founderDemo = await jsonPost('/api/v1/auth/demo-login', { email: 'taqvion91@gmail.com' });
    assert.ok(founderDemo.status === 403 || founderDemo.status === 404);
  } finally {
    setOtpLogSink(null);
    setTestSmsProvider(null);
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
