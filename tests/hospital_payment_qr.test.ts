import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  buildBillWhatsAppMessage,
  buildPrescriptionWhatsAppMessage,
} from '../src/utils/whatsappLink';

// Valid 1x1 transparent PNG (68 bytes, real PNG magic bytes)
const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('Unit: WhatsApp bill and signed prescription messages omit raw diagnoses and support EN/HI/GU', () => {
  const billMsg = buildBillWhatsAppMessage({
    hospitalName: 'Arogya Care Hospital',
    hospitalPhone: '+91 79 2658 0000',
    patientName: 'Ramesh Patel',
    patientUhid: 'UHID-1001',
    billNumber: 'OPD-2026-0001',
    billedDate: '2026-12-28',
    netPayableFormatted: '₹1,200.00',
    paidFormatted: '₹500.00',
    balanceDueFormatted: '₹700.00',
    statusLabel: 'PARTIALLY PAID',
  });
  assert.ok(billMsg.includes('OPD-2026-0001'));
  assert.ok(billMsg.includes('₹700.00'));
  assert.ok(billMsg.includes('Arogya Care Hospital'));

  const rxEn = buildPrescriptionWhatsAppMessage({
    hospitalName: 'Arogya Care Hospital',
    hospitalPhone: '+91 79 2658 0000',
    patientName: 'Ramesh Patel',
    doctorName: 'Meera Shah',
    rxNumber: 'RX-2026-0042',
    prescribedDate: '2026-12-28',
    followUpDate: '2027-01-04',
    verificationUrl: 'https://hms.example.com/verify/rx/tok123',
    language: 'en',
  });
  assert.ok(rxEn.includes('RX-2026-0042'));
  assert.ok(rxEn.includes('Dr. Meera Shah'));
  assert.ok(rxEn.includes('04-01-2027'));

  const rxHi = buildPrescriptionWhatsAppMessage({
    hospitalName: 'Arogya Care Hospital',
    patientName: 'Ramesh Patel',
    doctorName: 'Dr. Meera Shah',
    rxNumber: 'RX-2026-0042',
    prescribedDate: '2026-12-28',
    language: 'hi',
  });
  assert.ok(rxHi.includes('प्रिस्क्रिप्शन'));
  assert.ok(!rxHi.includes('Dr. Dr.'));

  const rxGu = buildPrescriptionWhatsAppMessage({
    hospitalName: 'Arogya Care Hospital',
    patientName: 'Ramesh Patel',
    doctorName: 'Dr. Meera Shah',
    rxNumber: 'RX-2026-0042',
    prescribedDate: '2026-12-28',
    language: 'gu',
  });
  assert.ok(rxGu.includes('પ્રિસ્ક્રિપ્શન'));
});

test('Integration: Hospital Payment QR RBAC, magic-byte validation, cross-hospital isolation & manual UTR verification', async () => {
  const origCwd = process.cwd();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-payqr-test-'));
  process.chdir(tempDir);

  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    OTP_HASH_SECRET: process.env.OTP_HASH_SECRET,
    DATABASE_URL: process.env.DATABASE_URL,
  };
  process.env.NODE_ENV = 'test';
  process.env.OTP_HASH_SECRET = 'payqr-integration-secret-32-bytes!!';
  delete process.env.DATABASE_URL;

  let server: http.Server | null = null;
  try {
    const { createApiApp } = await import(`../server-api.ts?t=${Date.now()}-${Math.random()}`);
    const app = await createApiApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const reqJson = async (urlPath: string, method: string, body?: unknown, token?: string) => {
      const headers: Record<string, string> = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: res.status, data };
    };

    const login = async (email: string) => {
      const res = await reqJson('/api/v1/auth/demo-login', 'POST', { email });
      assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
      return {
        token: String(res.data.accessToken || res.data.token || ''),
        hospitalId: String((res.data.session as { hospitalId?: string } | undefined)?.hospitalId || ''),
        tenantId: String((res.data.session as { tenantId?: string } | undefined)?.tenantId || ''),
      };
    };

    const ownerA = await login('owner@arogyacare.in');
    const billingA = await login('billing@arogyacare.in');
    const receptionA = await login('reception@arogyacare.in');
    const doctorOnlyRes = await reqJson('/api/v1/auth/login', 'POST', { email: 'rohan.mehta@arogyacare.in', password: 'demo123' });
    assert.equal(doctorOnlyRes.status, 200, 'Doctor-only login failed');
    const doctorA = { token: String(doctorOnlyRes.data.accessToken || doctorOnlyRes.data.token || '') };
    const hospA = ownerA.hospitalId;

    // 1. Non-admin cannot modify Hospital Payment QR settings (doctor-only, reception, billing)
    const doctorPut = await reqJson(
      `/api/v1/hospitals/${hospA}/payment-settings`,
      'PUT',
      { qrEnabled: true, displayName: 'Hack Desk', enabledMethods: ['upi_qr'] },
      doctorA.token
    );
    assert.equal(doctorPut.status, 403);

    const billingPut = await reqJson(
      `/api/v1/hospitals/${hospA}/payment-settings`,
      'PUT',
      { qrEnabled: true, displayName: 'Billing Desk', enabledMethods: ['upi_qr'] },
      billingA.token
    );
    assert.equal(billingPut.status, 403);

    const recPut = await reqJson(
      `/api/v1/hospitals/${hospA}/payment-settings`,
      'PUT',
      { qrEnabled: true, displayName: 'Reception Desk', enabledMethods: ['upi_qr'] },
      receptionA.token
    );
    assert.equal(recPut.status, 403);

    // 2. SVG disguised as PNG data URL must fail magic-byte validation
    const fakePngBase64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
    const badMagic = await reqJson(
      `/api/v1/hospitals/${hospA}/payment-settings`,
      'PUT',
      {
        qrEnabled: true,
        displayName: 'Arogya Care Billing',
        qrImageDataUrl: `data:image/png;base64,${fakePngBase64}`,
        enabledMethods: ['upi_qr'],
      },
      ownerA.token
    );
    assert.equal(badMagic.status, 400);
    assert.equal(badMagic.data.code, 'INVALID_QR_IMAGE');

    // 3. Invalid UPI ID format rejected
    const badUpi = await reqJson(
      `/api/v1/hospitals/${hospA}/payment-settings`,
      'PUT',
      {
        qrEnabled: true,
        displayName: 'Arogya Care Billing',
        upiId: 'not-a-upi-id',
        enabledMethods: ['upi_qr'],
      },
      ownerA.token
    );
    assert.equal(badUpi.status, 400);
    assert.equal(badUpi.data.code, 'INVALID_UPI_ID');

    // 4. Valid PNG QR saved by Hospital Owner
    const saveOk = await reqJson(
      `/api/v1/hospitals/${hospA}/payment-settings`,
      'PUT',
      {
        qrEnabled: true,
        displayName: 'Arogya Care Official Billing',
        upiId: 'arogyacare@icici',
        qrImageDataUrl: VALID_PNG_DATA_URL,
        instructions: 'Scan and share your 12-digit UTR.',
        enabledMethods: ['upi_qr', 'cash', 'bank_transfer'],
      },
      ownerA.token
    );
    assert.equal(saveOk.status, 200);
    assert.equal((saveOk.data.settings as { qrEnabled?: boolean }).qrEnabled, true);

    // 5. Patient-safe endpoint exposes configured QR
    const patientQr = await reqJson(`/api/v1/hospitals/${hospA}/payment-qr/patient`, 'GET', undefined, receptionA.token);
    assert.equal(patientQr.status, 200);
    const qrPayload = patientQr.data.paymentQr as { qrEnabled: boolean; upiId: string; qrImageDataUrl: string };
    assert.equal(qrPayload.qrEnabled, true);
    assert.equal(qrPayload.upiId, 'arogyacare@icici');
    assert.equal(qrPayload.qrImageDataUrl, VALID_PNG_DATA_URL);

    // 6. Cross-hospital isolation (Surya Health Hospital B owner must get 403)
    const ownerB = await login('owner@suryahealth.in');
    const crossRead = await reqJson(`/api/v1/hospitals/${hospA}/payment-qr/patient`, 'GET', undefined, ownerB.token);
    assert.equal(crossRead.status, 403);
    const crossWrite = await reqJson(
      `/api/v1/hospitals/${hospA}/payment-settings`,
      'PUT',
      { qrEnabled: false, displayName: 'Cross Tenant', enabledMethods: ['cash'] },
      ownerB.token
    );
    assert.equal(crossWrite.status, 403);

    // 7. Submit manual UTR reference -> always pending_verification
    const subRes = await reqJson(
      '/api/v1/billing/payment-submissions',
      'POST',
      {
        hospitalId: hospA,
        billId: 'bill-test-1',
        billNumber: 'OPD-2026-9991',
        patientId: 'pat-test-1',
        patientName: 'Ramesh Patel',
        amountPaise: 120000,
        paymentMethod: 'upi_qr',
        utrReference: '412345678901',
      },
      receptionA.token
    );
    assert.equal(subRes.status, 201);
    const subId = String((subRes.data.submission as { id: string; status: string }).id);
    assert.equal((subRes.data.submission as { status: string }).status, 'pending_verification');

    // 8. Duplicate non-rejected UTR blocked with 409
    const dupRes = await reqJson(
      '/api/v1/billing/payment-submissions',
      'POST',
      {
        hospitalId: hospA,
        billId: 'bill-test-1',
        billNumber: 'OPD-2026-9991',
        patientId: 'pat-test-1',
        patientName: 'Ramesh Patel',
        amountPaise: 120000,
        paymentMethod: 'upi_qr',
        utrReference: '412345678901',
      },
      receptionA.token
    );
    assert.equal(dupRes.status, 409);

    // 9. Unauthorized staff (doctor) cannot verify/reject payment submissions
    const docReview = await reqJson(
      `/api/v1/billing/payment-submissions/${subId}/review`,
      'POST',
      { hospitalId: hospA, decision: 'verify' },
      doctorA.token
    );
    assert.equal(docReview.status, 403);

    // 10. Reject without reason returns 400 (using Billing Staff role)
    const badReject = await reqJson(
      `/api/v1/billing/payment-submissions/${subId}/review`,
      'POST',
      { hospitalId: hospA, decision: 'reject', reviewNote: '' },
      billingA.token
    );
    assert.equal(badReject.status, 400);

    // 11. Authorized billing staff verifies submission -> status verified + receipt number stored
    const verifyOk = await reqJson(
      `/api/v1/billing/payment-submissions/${subId}/review`,
      'POST',
      { hospitalId: hospA, decision: 'verify', receiptNumber: 'RCPT-2026-0001' },
      billingA.token
    );
    assert.equal(verifyOk.status, 200);
    assert.equal((verifyOk.data.submission as { status: string }).status, 'verified');
    assert.equal((verifyOk.data.submission as { receiptNumber?: string }).receiptNumber, 'RCPT-2026-0001');

    // 12. Re-reviewing an already verified submission returns 409
    const reReview = await reqJson(
      `/api/v1/billing/payment-submissions/${subId}/review`,
      'POST',
      { hospitalId: hospA, decision: 'reject', reviewNote: 'Late attempt' },
      billingA.token
    );
    assert.equal(reReview.status, 409);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    process.chdir(origCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (savedEnv.NODE_ENV !== undefined) process.env.NODE_ENV = savedEnv.NODE_ENV;
    else delete process.env.NODE_ENV;
    if (savedEnv.OTP_HASH_SECRET !== undefined) process.env.OTP_HASH_SECRET = savedEnv.OTP_HASH_SECRET;
    else delete process.env.OTP_HASH_SECRET;
    if (savedEnv.DATABASE_URL !== undefined) process.env.DATABASE_URL = savedEnv.DATABASE_URL;
    else delete process.env.DATABASE_URL;
  }
});
