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

test('Unit: loadOtpConfig does not treat empty env strings as zero', () => {
  withEnv(
    {
      NODE_ENV: 'test',
      OTP_EXPIRY_SECONDS: '',
      OTP_RESEND_COOLDOWN_SECONDS: '',
      OTP_MAX_ATTEMPTS: '',
      OTP_LOCKOUT_MINUTES: '',
      OTP_DAILY_SMS_LIMIT: '',
    },
    () => {
      const cfg = loadOtpConfig();
      assert.equal(cfg.expirySeconds, 300);
      assert.equal(cfg.resendCooldownSeconds, 60);
      assert.equal(cfg.maxAttempts, 5);
      assert.equal(cfg.lockoutSeconds, 15 * 60);
      assert.equal(cfg.dailySmsLimit, 200);
    }
  );
});

// Note: End-to-end HTTP integration tests for /api/v1/auth/patient/* now run
// through the WhatsApp OTP backend in tests/whatsapp_otp_and_telemedicine.test.ts.

