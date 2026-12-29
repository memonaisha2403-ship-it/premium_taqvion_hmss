import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

test('Registered-Patient-Only Limited Patient Portal Access (Tests 1-18)', async () => {
  const origCwd = process.cwd();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-portal-only-test-'));
  process.chdir(tempDir);

  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    OTP_HASH_SECRET: process.env.OTP_HASH_SECRET,
    DATABASE_URL: process.env.DATABASE_URL,
    WHATSAPP_CLOUD_API_TOKEN: process.env.WHATSAPP_CLOUD_API_TOKEN,
    WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
    PATIENT_PORTAL_LOOKUP_IP_MAX: process.env.PATIENT_PORTAL_LOOKUP_IP_MAX,
    PATIENT_PORTAL_LOOKUP_MOBILE_MAX: process.env.PATIENT_PORTAL_LOOKUP_MOBILE_MAX,
  };

  // Deliberately ensure NO WhatsApp / OTP provider is configured (Tests 11 & 12)
  process.env.NODE_ENV = 'test';
  process.env.OTP_HASH_SECRET = 'portal-only-test-secret-32-bytes!';
  process.env.PATIENT_PORTAL_LOOKUP_IP_MAX = '100';
  process.env.PATIENT_PORTAL_LOOKUP_MOBILE_MAX = '50';
  delete process.env.DATABASE_URL;
  delete process.env.WHATSAPP_CLOUD_API_TOKEN;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;

  let server: http.Server | null = null;

  try {
    const { createApiApp } = await import(`../server-api.ts?t=${Date.now()}-${Math.random()}`);
    const app = await createApiApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const reqJson = async (
      urlPath: string,
      method: string,
      body?: unknown,
      token?: string
    ) => {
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

    const demoLogin = async (email: string) => {
      const res = await reqJson('/api/v1/auth/demo-login', 'POST', { email });
      assert.equal(res.status, 200, `Expected demo login success for ${email}: ${JSON.stringify(res.data)}`);
      return {
        token: String(res.data.accessToken || res.data.token || ''),
        userId: String((res.data.session as { userId?: string } | undefined)?.userId || ''),
        hospitalId: String((res.data.session as { hospitalId?: string } | undefined)?.hospitalId || ''),
      };
    };

    const registerPatientViaStaff = async (
      staff: { token: string; userId: string },
      input: {
        id: string;
        tenantId: string;
        hospitalId: string;
        branchId: string;
        uhid: string;
        fullName: string;
        mobile: string;
        deletedAt?: string | null;
        mergedIntoPatientId?: string | null;
        extra?: Record<string, unknown>;
      }
    ) => {
      const snap = await reqJson('/api/v1/state/snapshot', 'GET', undefined, staff.token);
      assert.equal(snap.status, 200);
      const db = snap.data.db as { patients: Array<Record<string, unknown>> };
      const ts = new Date().toISOString();
      db.patients.unshift({
        id: input.id,
        tenantId: input.tenantId,
        hospitalId: input.hospitalId,
        branchId: input.branchId,
        uhid: input.uhid,
        fullName: input.fullName,
        sex: 'M',
        dob: '1990-05-10',
        ageYears: 36,
        mobile: input.mobile,
        city: 'Ahmedabad',
        pinCode: '380009',
        allergies: ['Penicillin'],
        alerts: ['Private clinical alert'],
        payerClass: 'cash',
        deletedAt: input.deletedAt ?? null,
        mergedIntoPatientId: input.mergedIntoPatientId ?? null,
        createdAt: ts,
        createdBy: staff.userId,
        updatedAt: ts,
        updatedBy: staff.userId,
        version: 1,
        ...(input.extra || {}),
      });
      const pushRes = await reqJson(
        '/api/v1/state/sync',
        'POST',
        {
          clientMutationId: `mut-${input.id}-${Date.now()}`,
          baseRevision: Number(snap.data.revision || 0),
          db,
        },
        staff.token
      );
      assert.equal(pushRes.status, 200, `Staff sync failed for ${input.id}: ${JSON.stringify(pushRes.data)}`);
    };

    const assertLimitedNonSensitiveResponse = (
      data: Record<string, unknown>,
      forbiddenValues: string[]
    ) => {
      assert.equal(data.eligible, true);
      assert.equal(data.accessLevel, 'limited');
      assert.equal(data.verifiedIdentity, false);
      assert.equal(data.mobileVerified, false);
      assert.equal(data.accessToken, undefined);
      assert.equal(data.token, undefined);
      assert.equal(data.session, undefined);
      assert.equal(data.patientId, undefined);
      assert.equal(data.patient, undefined);
      assert.equal(data.uhid, undefined);
      assert.equal(data.fullName, undefined);
      assert.equal(data.patients, undefined);
      assert.equal(data.prescriptions, undefined);
      assert.equal(data.labReports, undefined);
      assert.equal(data.diagnoses, undefined);

      const serialized = JSON.stringify(data);
      for (const forbidden of forbiddenValues) {
        assert.ok(
          !serialized.includes(forbidden),
          `Limited portal response leaked confidential value: ${forbidden}`
        );
      }
      assert.ok((data.hospital as { name?: string })?.name, 'Expected hospital info in limited response');
    };

    // Verify demo patient account is excluded from demo-accounts & demo-login (Test 5 / No demo patient login)
    const demoAccountsRes = await reqJson('/api/v1/auth/demo-accounts', 'GET');
    assert.equal(demoAccountsRes.status, 200);
    const demoList = (demoAccountsRes.data.accounts as Array<{ email: string }>) || [];
    assert.ok(
      !demoList.some((a) => a.email === 'patient@arogyacare.in'),
      'Demo patient account must NOT appear in /api/v1/auth/demo-accounts'
    );
    const demoPatLogin = await reqJson('/api/v1/auth/demo-login', 'POST', { email: 'patient@arogyacare.in' });
    assert.equal(demoPatLogin.status, 403, 'Demo patient login must be blocked');

    // Authorized staff logins (Test 17: Doctor & Reception auth still work)
    const reception = await demoLogin('reception@arogyacare.in');
    const doctor = await demoLogin('doctor@arogyacare.in');
    const admin = await demoLogin('admin@arogyacare.in');
    const hospBOwner = await demoLogin('owner@suryahealth.in');

    // Test 1: Reception registers Patient A -> Mobile lookup grants LIMITED access without OTP
    await registerPatientViaStaff(reception, {
      id: 'pat-portal-a',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/2026-27/80001',
      fullName: 'Secret Patient Alpha',
      mobile: '9825011101',
    });
    const test1 = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825011101',
      patientId: 'pat-portal-a', // Frontend-supplied patientId ignored
    });
    assert.equal(test1.status, 200);
    assertLimitedNonSensitiveResponse(test1.data, [
      'pat-portal-a',
      'AHM/2026-27/80001',
      'Secret Patient Alpha',
      'Penicillin',
      'Private clinical alert',
    ]);

    // Test 2: Doctor registers Patient B -> Mobile lookup grants LIMITED access without OTP
    await registerPatientViaStaff(doctor, {
      id: 'pat-portal-b',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/2026-27/80002',
      fullName: 'Secret Patient Beta',
      mobile: '+919825011102',
    });
    const test2 = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '98250 11102',
    });
    assert.equal(test2.status, 200);
    assertLimitedNonSensitiveResponse(test2.data, ['pat-portal-b', 'AHM/2026-27/80002', 'Secret Patient Beta']);

    // Test 3: Hospital Admin registers Patient C -> Mobile lookup grants LIMITED access without OTP
    await registerPatientViaStaff(admin, {
      id: 'pat-portal-c',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/2026-27/80003',
      fullName: 'Secret Patient Gamma',
      mobile: '9825011103',
    });
    const test3 = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825011103',
    });
    assert.equal(test3.status, 200);
    assertLimitedNonSensitiveResponse(test3.data, ['pat-portal-c', 'AHM/2026-27/80003', 'Secret Patient Gamma']);

    // Test 4: Unregistered mobile -> Denied & NO patient created
    const snapBeforeUnreg = await reqJson('/api/v1/state/snapshot', 'GET', undefined, admin.token);
    const countBefore = ((snapBeforeUnreg.data.db as { patients: unknown[] }).patients || []).length;
    const test4 = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9999988877',
    });
    assert.equal(test4.status, 403);
    assert.equal(test4.data.eligible, false);
    assert.equal(test4.data.code, 'PATIENT_NOT_REGISTERED');
    assert.equal(test4.data.message, 'Patient not registered with this hospital. Please contact hospital reception.');
    const snapAfterUnreg = await reqJson('/api/v1/state/snapshot', 'GET', undefined, admin.token);
    const countAfter = ((snapAfterUnreg.data.db as { patients: unknown[] }).patients || []).length;
    assert.equal(countAfter, countBefore, 'Denied lookup must NOT create any patient record');

    // Test 5: Guest without registered mobile -> Denied
    const test5 = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '',
    });
    assert.equal(test5.status, 400);
    assert.equal(test5.data.eligible, false);

    // Test 6: Direct self-registration API call -> Blocked (403) & NO user/patient created
    const test6 = await reqJson('/api/v1/auth/patient-register', 'POST', {
      hospitalId: 'hosp-arogya-1',
      fullName: 'Unauthorized Self Reg',
      mobile: '9825077777',
      email: 'selfreg@example.com',
      password: 'Password#1234',
      ageYears: 30,
      gender: 'male',
    });
    assert.equal(test6.status, 403);
    assert.equal(test6.data.code, 'SELF_REGISTRATION_DISABLED');
    const lookupSelfReg = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825077777',
    });
    assert.equal(lookupSelfReg.status, 403);

    // Test 7: Inactive / merged / blocked patient -> Denied
    await registerPatientViaStaff(admin, {
      id: 'pat-portal-merged',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/2026-27/80004',
      fullName: 'Merged Patient',
      mobile: '9825011104',
      mergedIntoPatientId: 'pat-portal-a',
    });
    const test7Merged = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825011104',
    });
    assert.equal(test7Merged.status, 403);
    assert.equal(test7Merged.data.code, 'PATIENT_NOT_REGISTERED');

    await registerPatientViaStaff(admin, {
      id: 'pat-portal-inactive',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/2026-27/80005',
      fullName: 'Inactive Patient',
      mobile: '9825011105',
      extra: { isActive: false },
    });
    const test7Inactive = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825011105',
    });
    assert.equal(test7Inactive.status, 403);
    assert.equal(test7Inactive.data.code, 'PATIENT_NOT_REGISTERED');

    await registerPatientViaStaff(admin, {
      id: 'pat-portal-blocked',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/2026-27/80006',
      fullName: 'Blocked Patient',
      mobile: '9825011106',
      extra: { status: 'blocked' },
    });
    const test7Blocked = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825011106',
    });
    assert.equal(test7Blocked.status, 403);
    assert.equal(test7Blocked.data.code, 'PATIENT_NOT_REGISTERED');

    // Test 8: Deleted patient -> Denied
    await registerPatientViaStaff(admin, {
      id: 'pat-portal-deleted',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/2026-27/80007',
      fullName: 'Deleted Patient',
      mobile: '9825011107',
      deletedAt: new Date().toISOString(),
    });
    const test8 = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825011107',
    });
    assert.equal(test8.status, 403);
    assert.equal(test8.data.code, 'PATIENT_NOT_REGISTERED');

    // Test 9: Cross-hospital mobile (registered in Hospital A trying Hospital B) -> Denied
    await registerPatientViaStaff(hospBOwner, {
      id: 'pat-portal-hospb',
      tenantId: 'ten-surya',
      hospitalId: 'hosp-surya-1',
      branchId: 'br-pun',
      uhid: 'PUN/2026-27/80001',
      fullName: 'Hospital B Patient',
      mobile: '9822011199',
    });
    const test9CrossAB = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-surya-1',
      countryCode: '+91',
      mobile: '9825011101', // Registered ONLY in Hospital A
    });
    assert.equal(test9CrossAB.status, 403);
    assert.equal(test9CrossAB.data.code, 'PATIENT_NOT_REGISTERED');

    const test9CrossBA = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9822011199', // Registered ONLY in Hospital B
    });
    assert.equal(test9CrossBA.status, 403);
    assert.equal(test9CrossBA.data.code, 'PATIENT_NOT_REGISTERED');

    // Test 10: Invalid / partial mobile numbers -> Validation error (400)
    for (const badMobile of ['12345', '982501', '98250abc12', '1234567890', '9825011101999']) {
      const badRes = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
        hospitalId: 'hosp-arogya-1',
        countryCode: '+91',
        mobile: badMobile,
      });
      assert.equal(badRes.status, 400, `Expected 400 for invalid/partial mobile: ${badMobile}`);
      assert.equal(badRes.data.code, 'INVALID_MOBILE');
    }

    // Tests 11 & 12: Already verified above with NO WhatsApp/SMS OTP configured!
    assert.ok(!JSON.stringify(test1.data).toLowerCase().includes('unavailable'));
    assert.ok(!JSON.stringify(test4.data).toLowerCase().includes('unavailable'));
    assert.ok(!JSON.stringify(test4.data).toLowerCase().includes('whatsapp verification'));

    // Test 13: Confidential records remain inaccessible without authenticated session
    const snapNoAuth = await reqJson('/api/v1/state/snapshot', 'GET');
    assert.equal(snapNoAuth.status, 401);
    const patSessionNoAuth = await reqJson('/api/v1/auth/patient/session', 'GET');
    assert.equal(patSessionNoAuth.status, 401);

    // Test 14 & 15 & 16: Guest booking does NOT grant Patient Portal access;
    // Doctor-wise Google Meet config & opaque patient consultation join link work without WhatsApp OTP
    await registerPatientViaStaff(admin, {
      id: 'pat-gst-test1234',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/GST/00999',
      fullName: 'Guest Booking Only',
      mobile: '9825066600',
      extra: { createdBy: 'public-guest' },
    });
    const guestPortalAttempt = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825066600',
    });
    assert.equal(guestPortalAttempt.status, 403, 'Guest booking record must NOT open Patient Portal');
    assert.equal(guestPortalAttempt.data.code, 'PATIENT_NOT_REGISTERED');

    const saveMeet = await reqJson(
      '/api/v1/telemedicine/doctor-meeting-links',
      'POST',
      {
        hospitalId: 'hosp-arogya-1',
        doctorId: doctor.userId,
        branchId: 'br-ahm',
        meetingUrl: 'https://meet.google.com/pqa-rstu-vwx',
        isEnabled: true,
      },
      admin.token
    );
    assert.equal(saveMeet.status, 200, `Doctor Meet config failed: ${JSON.stringify(saveMeet.data)}`);

    // Seed appointment + teleconsult session via authorized Reception sync
    const snapForTc = await reqJson('/api/v1/state/snapshot', 'GET', undefined, reception.token);
    const dbForTc = snapForTc.data.db as {
      appointments: Array<Record<string, unknown>>;
      teleconsultSessions: Array<Record<string, unknown>>;
    };
    const tsTc = new Date().toISOString();
    const today = tsTc.slice(0, 10);
    const slotTime = new Date(Date.now() + 2 * 60_000).toTimeString().slice(0, 5);
    dbForTc.appointments.unshift({
      id: 'appt-portal-tc-1',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      patientId: 'pat-portal-a',
      patientName: 'Secret Patient Alpha',
      patientUhid: 'AHM/2026-27/80001',
      doctorId: doctor.userId,
      doctorName: 'Dr. Kavita Deshmukh',
      departmentName: 'General Medicine',
      appointmentDate: today,
      slotTime,
      source: 'reception',
      visitType: 'follow_up',
      appointmentType: 'teleconsultation',
      status: 'booked',
      chiefComplaint: 'Follow-up video consult',
      bookedAt: tsTc,
      createdAt: tsTc,
      createdBy: reception.userId,
      updatedAt: tsTc,
      updatedBy: reception.userId,
      version: 1,
      deletedAt: null,
    });
    dbForTc.teleconsultSessions.unshift({
      id: 'tc-portal-1',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      appointmentId: 'appt-portal-tc-1',
      patientId: 'pat-portal-a',
      patientName: 'Secret Patient Alpha',
      patientUhid: 'AHM/2026-27/80001',
      doctorId: doctor.userId,
      doctorName: 'Dr. Kavita Deshmukh',
      departmentName: 'General Medicine',
      appointmentDate: today,
      slotTime,
      durationMinutes: 15,
      status: 'scheduled',
      roomCode: 'VC-PRT1',
      providerMode: 'google_meet_manual',
      paymentStatus: 'paid',
      feePaise: 50000,
      consentCaptured: false,
      createdAt: tsTc,
      createdBy: reception.userId,
      updatedAt: tsTc,
      updatedBy: reception.userId,
      version: 1,
      deletedAt: null,
    });
    const syncTcRes = await reqJson(
      '/api/v1/state/sync',
      'POST',
      {
        clientMutationId: `mut-tc-portal-${Date.now()}`,
        baseRevision: Number(snapForTc.data.revision || 0),
        db: dbForTc,
      },
      reception.token
    );
    assert.equal(syncTcRes.status, 200);

    const genRes = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      {
        hospitalId: 'hosp-arogya-1',
        teleconsultId: 'tc-portal-1',
        appointmentId: 'appt-portal-tc-1',
        provider: 'google_meet_manual',
      },
      reception.token
    );
    assert.equal(genRes.status, 200, `Meeting generate failed: ${JSON.stringify(genRes.data)}`);
    const expectedMeetUrl = 'https://meet.google.com/pqa-rstu-vwx';
    assert.equal(genRes.data.provider, 'google_meet_manual');
    assert.equal(genRes.data.meetingUrl, expectedMeetUrl, 'Generate must return exact doctor Google Meet URL');
    assert.equal(genRes.data.consultJoinUrl, expectedMeetUrl, 'consultJoinUrl must equal exact doctor Google Meet URL');
    assert.equal(genRes.data.patientJoinUrl, expectedMeetUrl, 'patientJoinUrl must equal exact doctor Google Meet URL');
    assert.ok(!String(genRes.data.patientJoinUrl || '').includes('/teleconsult/patient/'), 'Must NOT return internal waiting room URL');
    assert.ok(!String(genRes.data.consultJoinUrl || '').includes('/consult/join/'), 'Must NOT return internal consult join URL');
    assert.equal(genRes.data.roomStatus, 'ready');

    // Test 18: Duplicate active mobile numbers in same hospital -> Limited access, NO private record picked or leaked
    await registerPatientViaStaff(admin, {
      id: 'pat-portal-dup-1',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/2026-27/80010',
      fullName: 'Duplicate Family Parent',
      mobile: '9825055511',
    });
    await registerPatientViaStaff(admin, {
      id: 'pat-portal-dup-2',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      uhid: 'AHM/2026-27/80011',
      fullName: 'Duplicate Family Child',
      mobile: '9825055511',
    });
    const test18 = await reqJson('/api/v1/auth/patient/portal-access', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825055511',
    });
    assert.equal(test18.status, 200);
    assertLimitedNonSensitiveResponse(test18.data, [
      'pat-portal-dup-1',
      'pat-portal-dup-2',
      'AHM/2026-27/80010',
      'AHM/2026-27/80011',
      'Duplicate Family Parent',
      'Duplicate Family Child',
    ]);

    // Test 19: Secure non-OTP registered patient login (/api/v1/auth/patient/portal-login)
    // 19a. Bare mobile without UHID/DOB must be rejected (400 VERIFICATION_REQUIRED)
    const loginBareMobile = await reqJson('/api/v1/auth/patient/portal-login', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825011101',
    });
    assert.equal(loginBareMobile.status, 400);
    assert.equal(loginBareMobile.data.code, 'VERIFICATION_REQUIRED');
    assert.equal(loginBareMobile.data.accessToken, undefined);

    // 19b. Unregistered mobile returns exact hospital message
    const loginUnreg = await reqJson('/api/v1/auth/patient/portal-login', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9999988877',
      uhid: 'AHM/2026-27/99999',
    });
    assert.equal(loginUnreg.status, 403);
    assert.equal(loginUnreg.data.code, 'PATIENT_NOT_REGISTERED');
    assert.equal(
      loginUnreg.data.message,
      'Patient not registered with this hospital. Please contact hospital reception.'
    );

    // 19c. Registered mobile with wrong UHID fails (401) without leaking PII
    const loginWrongUhid = await reqJson('/api/v1/auth/patient/portal-login', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825011101',
      uhid: 'AHM/2026-27/00000',
    });
    assert.equal(loginWrongUhid.status, 401);
    assert.equal(loginWrongUhid.data.code, 'VERIFICATION_FAILED');
    assert.ok(!JSON.stringify(loginWrongUhid.data).includes('Secret Patient Alpha'));
    assert.ok(!JSON.stringify(loginWrongUhid.data).includes('AHM/2026-27/80001'));
    assert.ok(!JSON.stringify(loginWrongUhid.data).includes('Penicillin'));

    // 19d. Valid mobile + UHID signs into full original Patient Portal session without OTP
    const loginOkUhid = await reqJson('/api/v1/auth/patient/portal-login', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825011101',
      uhid: 'ahm/2026-27/80001',
    });
    assert.equal(loginOkUhid.status, 200, `portal-login failed: ${JSON.stringify(loginOkUhid.data)}`);
    const patToken = String(loginOkUhid.data.accessToken || '');
    assert.ok(patToken.length > 20);
    const patSessionCheck = await reqJson('/api/v1/auth/patient/session', 'GET', undefined, patToken);
    assert.equal(patSessionCheck.status, 200);
    // Patient sessions must never push raw DB sync mutations
    const patSyncBlocked = await reqJson(
      '/api/v1/state/sync',
      'POST',
      { clientMutationId: 'mut-pat-blocked', baseRevision: 1, db: {} },
      patToken
    );
    assert.equal(patSyncBlocked.status, 403);

    // 19e. Valid mobile + DOB works for unique match
    const loginOkDob = await reqJson('/api/v1/auth/patient/portal-login', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825011101',
      dob: '1990-05-10',
    });
    assert.equal(loginOkDob.status, 200);

    // 19f. Shared family mobile + shared DOB requires UHID (409) without leaking names
    const loginDupDob = await reqJson('/api/v1/auth/patient/portal-login', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825055511',
      dob: '1990-05-10',
    });
    assert.equal(loginDupDob.status, 409);
    assert.equal(loginDupDob.data.code, 'UHID_REQUIRED');
    assert.ok(!JSON.stringify(loginDupDob.data).includes('Duplicate Family Parent'));
    assert.ok(!JSON.stringify(loginDupDob.data).includes('Duplicate Family Child'));

    // 19g. Shared family mobile + specific UHID signs into exact child profile
    const loginDupUhid = await reqJson('/api/v1/auth/patient/portal-login', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825055511',
      uhid: 'AHM/2026-27/80011',
    });
    assert.equal(loginDupUhid.status, 200);
    assert.equal((loginDupUhid.data.session as { userId?: string })?.userId, 'pat-portal-dup-2');

    // 19h. Cross-hospital login with valid Hospital A credentials against Hospital B must fail
    const loginCrossHosp = await reqJson('/api/v1/auth/patient/portal-login', 'POST', {
      hospitalId: 'hosp-surya-1',
      countryCode: '+91',
      mobile: '9825011101',
      uhid: 'AHM/2026-27/80001',
    });
    assert.equal(loginCrossHosp.status, 403);
    assert.equal(loginCrossHosp.data.code, 'PATIENT_NOT_REGISTERED');

    // 19i. Guest booking record & deleted/blocked/inactive records cannot sign in
    const loginGuest = await reqJson('/api/v1/auth/patient/portal-login', 'POST', {
      hospitalId: 'hosp-arogya-1',
      countryCode: '+91',
      mobile: '9825066600',
      uhid: 'AHM/GST/00999',
    });
    assert.equal(loginGuest.status, 403);
    assert.equal(loginGuest.data.code, 'PATIENT_NOT_REGISTERED');

    // Test 20: Reception-booked teleconsult appears identically in Patient Portal snapshot with exact doctor Google Meet URL
    const patSnap = await reqJson('/api/v1/state/snapshot', 'GET', undefined, patToken);
    assert.equal(patSnap.status, 200);
    const patTcList = ((patSnap.data.db as { teleconsultSessions?: Array<Record<string, unknown>> }).teleconsultSessions) || [];
    const receptionTcInPortal = patTcList.find((s) => s.id === 'tc-portal-1');
    assert.ok(receptionTcInPortal, 'Reception-booked teleconsult must appear in Patient Portal snapshot');
    assert.equal(receptionTcInPortal!.doctorId, doctor.userId);
    assert.equal(
      receptionTcInPortal!.meetingUrl,
      'https://meet.google.com/pqa-rstu-vwx',
      'Patient Portal must receive the exact doctor Google Meet URL'
    );
    assert.equal(
      receptionTcInPortal!.consultJoinUrl,
      'https://meet.google.com/pqa-rstu-vwx',
      'Patient Portal consultJoinUrl must equal exact doctor Google Meet URL'
    );
    assert.ok(!String(receptionTcInPortal!.consultJoinUrl || '').includes('/teleconsult/patient/'));
    assert.ok(!String(receptionTcInPortal!.consultJoinUrl || '').includes('/consult/join/'));

    // Test 21: Patient-booked teleconsultation provisions ONE opaque Google Meet link & deduplicates repeat calls
    const snapForSch = await reqJson('/api/v1/state/snapshot', 'GET', undefined, admin.token);
    const dbForSch = snapForSch.data.db as { teleconsultSchedules?: Array<Record<string, unknown>> };
    const activeSch = (dbForSch.teleconsultSchedules || []).find(
      (s) => s.tenantId === 'ten-arogya' && s.doctorId === doctor.userId && s.isActive && s.deletedAt === null
    );
    if (activeSch) {
      let bookDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      let chosenSlot = '';
      for (let i = 1; i <= 7; i++) {
        const candidateDate = new Date(Date.now() + i * 86_400_000).toISOString().slice(0, 10);
        const slotsRes = await reqJson(
          `/api/v1/patient/telemedicine/slots?doctorId=${encodeURIComponent(doctor.userId)}&date=${encodeURIComponent(candidateDate)}`,
          'GET',
          undefined,
          patToken
        );
        const offered = Array.isArray(slotsRes.data.slots)
          ? (slotsRes.data.slots as Array<{ time: string; available: boolean }>).find((s) => s.available)
          : undefined;
        if (slotsRes.status === 200 && offered) {
          bookDate = candidateDate;
          chosenSlot = offered.time;
          break;
        }
      }
      assert.ok(chosenSlot, 'Expected at least one available teleconsult slot from /api/v1/patient/telemedicine/slots');
      const bookRes1 = await reqJson(
        '/api/v1/patient/teleconsultations/book',
        'POST',
        {
          patientId: 'pat-portal-a',
          doctorId: doctor.userId,
          scheduledDate: bookDate,
          slotTime: chosenSlot,
          chiefComplaint: 'Portal Google Meet test',
        },
        patToken
      );
      assert.equal(bookRes1.status, 201, `Patient booking failed: ${JSON.stringify(bookRes1.data)}`);
      const tc1 = bookRes1.data.teleconsult as Record<string, unknown>;
      assert.equal(tc1.videoProvider, 'google_meet_manual');
      assert.equal(tc1.meetingUrl, 'https://meet.google.com/pqa-rstu-vwx', 'Expected exact doctor Google Meet URL in session object');
      assert.equal(tc1.consultJoinUrl, 'https://meet.google.com/pqa-rstu-vwx', 'Expected exact doctor Google Meet URL in consultJoinUrl');
      assert.ok(!String(tc1.consultJoinUrl || '').includes('/consult/join/'), 'Must NOT store internal consult join URL');
      assert.ok(!String(tc1.consultJoinUrl || '').includes('/teleconsult/patient/'), 'Must NOT store internal patient waiting room URL');

      const bookRes2 = await reqJson(
        '/api/v1/patient/teleconsultations/book',
        'POST',
        {
          patientId: 'pat-portal-a',
          doctorId: doctor.userId,
          scheduledDate: bookDate,
          slotTime: chosenSlot,
          chiefComplaint: 'Portal Google Meet duplicate test',
        },
        patToken
      );
      assert.equal(bookRes2.status, 200);
      assert.equal(bookRes2.data.reused, true);
      const tc2 = bookRes2.data.teleconsult as Record<string, unknown>;
      assert.equal(tc2.id, tc1.id, 'Duplicate booking must reuse the same appointment');
      assert.equal(tc2.meetingUrl, tc1.meetingUrl, 'Duplicate booking must reuse the exact same Google Meet URL');
      assert.equal(tc2.consultJoinUrl, tc1.consultJoinUrl, 'Duplicate booking must reuse the exact same consultJoinUrl');
    }

    // Logout closes cleanly
    const patLogout = await reqJson('/api/v1/auth/patient/logout', 'POST', {}, patToken);
    assert.equal(patLogout.status, 200);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    process.chdir(origCwd);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
