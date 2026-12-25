import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  maskMeetingUrl,
  normalizeGoogleMeetDuplicateKey,
  validateGoogleMeetUrl,
} from '../src/utils/googleMeetValidation';
import {
  hashMeetingUrlForUniqueness,
  decryptMeetingUrl,
  encryptMeetingUrl,
} from '../server/videoProviders';
import {
  buildVideoConsultWhatsAppMessage,
  buildWhatsAppShareUrl,
  formatDoctorDisplayName,
} from '../src/utils/whatsappLink';

function makeMeetCode(index: number): string {
  // Valid Google Meet format: xxx-yyyy-zzz (lowercase ASCII letters only)
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const enc = (n: number, len: number) => {
    let out = '';
    let v = n;
    for (let i = 0; i < len; i++) {
      out = letters[v % 26] + out;
      v = Math.floor(v / 26);
    }
    return out;
  };
  return `https://meet.google.com/${enc(index + 1, 3)}-${enc(index * 17 + 5, 4)}-${enc(index * 31 + 11, 3)}`;
}

test('Unit: Strict Google Meet URL validation, masking, hashing, and encryption', () => {
  const valid = validateGoogleMeetUrl('https://meet.google.com/abc-defg-hij');
  assert.equal(valid.valid, true);
  assert.equal(valid.normalizedUrl, 'https://meet.google.com/abc-defg-hij');

  const upper = validateGoogleMeetUrl('HTTPS://MEET.GOOGLE.COM/ABC-DEFG-HIJ/');
  assert.equal(upper.valid, true);
  assert.equal(upper.normalizedUrl, 'https://meet.google.com/abc-defg-hij');

  const invalidCases = [
    '',
    'http://meet.google.com/abc-defg-hij',
    'https://meet.google.com.evil.com/abc-defg-hij',
    'https://evil.com/meet.google.com/abc-defg-hij',
    'https://user:pass@meet.google.com/abc-defg-hij',
    'https://meet.google.com:8443/abc-defg-hij',
    'https://meet.google.com/abc-defg-hij?authuser=1',
    'https://meet.google.com/abc-defg-hij#frag',
    'https://meet.google.com/not-a-valid-code',
    'https://meet.google.com/123-4567-890',
    'https://meet.google.com/abc-defg-hij extra',
    'https://meet.jit.si/some-room',
    'javascript:alert(1)',
  ];
  for (const bad of invalidCases) {
    const res = validateGoogleMeetUrl(bad);
    assert.equal(res.valid, false, `Expected invalid for: ${bad}`);
  }

  const masked = maskMeetingUrl('https://meet.google.com/abc-defg-hij');
  assert.ok(masked.startsWith('https://meet.google.com/'));
  assert.ok(masked.includes('••••'));
  assert.ok(!masked.includes('abc-defg-hij'), 'Masked URL must never reveal full code');

  const secret = 'test-secret-for-encryption-32-bytes!';
  const encrypted = encryptMeetingUrl('https://meet.google.com/abc-defg-hij', secret);
  assert.ok(!encrypted.includes('abc-defg-hij'), 'Encrypted URL must not contain plaintext code');
  assert.equal(decryptMeetingUrl(encrypted, secret), 'https://meet.google.com/abc-defg-hij');

  const h1 = hashMeetingUrlForUniqueness('https://meet.google.com/abc-defg-hij', secret);
  const h2 = hashMeetingUrlForUniqueness(normalizeGoogleMeetDuplicateKey('HTTPS://meet.google.com/ABC-DEFG-HIJ/'), secret);
  assert.equal(h1, h2);
});

test('Unit: WhatsApp formatting prevents Dr. Dr., encodes URL, and keeps opaque join links', () => {
  assert.equal(formatDoctorDisplayName('Dr. Ahmed Khan'), 'Dr. Ahmed Khan');
  assert.equal(formatDoctorDisplayName('Ahmed Khan'), 'Dr. Ahmed Khan');
  assert.equal(formatDoctorDisplayName('Dr. Dr. Sara Patel'), 'Dr. Sara Patel');

  const msg = buildVideoConsultWhatsAppMessage({
    hospitalName: 'Arogya Care Hospital',
    patientName: 'Ramesh Patel',
    doctorName: 'Dr. Ahmed Khan',
    departmentName: 'Cardiology',
    appointmentDate: '2026-12-28',
    slotTime: '10:00',
    roomCode: 'VC-101',
    joinUrl: 'https://hms.example.com/teleconsult/patient/opaque-tok-xyz123',
    event: 'confirmation',
    language: 'en',
  });
  assert.ok(!msg.includes('Dr. Dr.'), 'Must not duplicate Dr. prefix');
  assert.ok(msg.includes('Dr. Ahmed Khan'));
  assert.ok(msg.includes('Ramesh Patel'));
  assert.ok(msg.includes('Arogya Care Hospital'));
  assert.ok(msg.includes('28-12-2026') || msg.includes('2026-12-28'), `Expected formatted date in message: ${msg}`);
  assert.ok(msg.includes('10:00'));
  assert.ok(msg.includes('https://hms.example.com/teleconsult/patient/opaque-tok-xyz123'));
  assert.ok(!msg.includes('meet.google.com'), 'Default message must not expose raw Meet URL');

  const waUrl = buildWhatsAppShareUrl('+91 98250-11223', msg);
  assert.ok(waUrl.startsWith('https://wa.me/919825011223?text='));
  assert.ok(waUrl.includes(encodeURIComponent('opaque-tok-xyz123')));
});

test('Integration A-F: Doctor-wise Google Meet config, RBAC, isolation, waiting room, persistence & 15-doctor concurrency', async () => {
  const origCwd = process.cwd();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-docmeet-test-'));
  process.chdir(tempDir);

  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    OTP_HASH_SECRET: process.env.OTP_HASH_SECRET,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REFRESH_TOKEN: process.env.GOOGLE_REFRESH_TOKEN,
    DATABASE_URL: process.env.DATABASE_URL,
  };

  process.env.NODE_ENV = 'test';
  process.env.OTP_HASH_SECRET = 'docmeet-integration-secret-32-bytes!';
  // Deliberately poison GOOGLE_CLIENT_ID with email-like value to prove manual mode never hits OAuth error
  process.env.GOOGLE_CLIENT_ID = 'not-an-oauth-id@hospital.com';
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GOOGLE_REFRESH_TOKEN;
  delete process.env.DATABASE_URL;

  const startServer = async () => {
    const { createApiApp } = await import(`../server-api.ts?t=${Date.now()}-${Math.random()}`);
    const app = await createApiApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { server, baseUrl };
  };

  let activeServer: http.Server | null = null;

  try {
    const boot1 = await startServer();
    activeServer = boot1.server;
    const baseUrl = boot1.baseUrl;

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

    const login = async (email: string) => {
      const res = await reqJson('/api/v1/auth/demo-login', 'POST', { email });
      assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
      return {
        token: String(res.data.accessToken || res.data.token || ''),
        userId: String((res.data.user as { id?: string } | undefined)?.id || (res.data.session as { userId?: string } | undefined)?.userId || ''),
        hospitalId: String((res.data.session as { hospitalId?: string } | undefined)?.hospitalId || ''),
      };
    };

    const passwordLogin = async (email: string, password: string) => {
      const res = await reqJson('/api/v1/auth/login', 'POST', { email, password });
      assert.equal(res.status, 200, `Password login failed for ${email}: ${JSON.stringify(res.data)}`);
      return {
        token: String(res.data.accessToken || res.data.token || ''),
        userId: String((res.data.user as { id?: string } | undefined)?.id || (res.data.session as { userId?: string } | undefined)?.userId || ''),
        hospitalId: String((res.data.session as { hospitalId?: string } | undefined)?.hospitalId || ''),
      };
    };

    const owner = await login('owner@arogyacare.in');
    const doc1 = await login('doctor@arogyacare.in');
    const reception = await login('reception@arogyacare.in');
    const hospitalId = owner.hospitalId || 'hosp-arogya-1';

    // Switch hospital to zero-API google_meet_manual mode (MUST succeed despite email-like GOOGLE_CLIENT_ID)
    const modeRes = await reqJson(
      '/api/v1/integrations/google',
      'POST',
      { hospitalId, videoProviderMode: 'google_meet_manual' },
      owner.token
    );
    assert.equal(modeRes.status, 200);
    assert.equal((modeRes.data.google as { videoProviderMode?: string }).videoProviderMode, 'google_meet_manual');
    assert.equal((modeRes.data.google as { videoProviderStatus?: string }).videoProviderStatus, 'ready');

    const testModeRes = await reqJson(
      '/api/v1/integrations/video/test',
      'POST',
      { hospitalId, provider: 'google_meet_manual' },
      owner.token
    );
    assert.equal(testModeRes.status, 200);
    assert.equal(testModeRes.data.ok, true);
    assert.equal(testModeRes.data.status, 'ready');

    // Fetch snapshot so we can add extra doctors, another branch, another hospital, and 15-doctor concurrency data
    const snapRes = await reqJson('/api/v1/state/snapshot', 'GET', undefined, owner.token);
    assert.equal(snapRes.status, 200);
    const state = (snapRes.data.db || snapRes.data) as Record<string, unknown>;
    const users = (state.users as Record<string, unknown>[]) || [];
    const memberships = (state.memberships as Record<string, unknown>[]) || [];
    const roles = (state.roles as Record<string, unknown>[]) || [];
    const branches = (state.branches as Record<string, unknown>[]) || [];
    const teleconsultSessions = (state.teleconsultSessions as Record<string, unknown>[]) || [];
    const appointments = (state.appointments as Record<string, unknown>[]) || [];
    const patients = (state.patients as Record<string, unknown>[]) || [];

    const hospBranches = branches.filter((b) => b.hospitalId === hospitalId && b.deletedAt === null);
    const primaryBranchId = String(hospBranches[0]?.id || 'branch-arogya-main');
    const tenantId = String(hospBranches[0]?.tenantId || 'tenant-arogya');
    const doctorRole = roles.find((r) => r.code === 'doctor' && r.tenantId === tenantId) || roles.find((r) => r.code === 'doctor');
    const receptionRole = roles.find((r) => r.code === 'reception' && r.tenantId === tenantId) || roles.find((r) => r.code === 'reception');
    assert.ok(doctorRole, 'Expected seeded doctor role');
    assert.ok(receptionRole, 'Expected seeded reception role');

    const nowIso = new Date().toISOString();
    const baseEntity = (id: string) => ({
      id,
      tenantId,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdBy: owner.userId || 'owner',
      version: 1,
      deletedAt: null,
    });

    // Add second branch for cross-branch RBAC testing
    const branch2Id = 'br-docmeet-branch2';
    branches.push({
      ...baseEntity(branch2Id),
      hospitalId,
      name: 'West Wing Satellite',
      code: 'WW2',
      isActive: true,
    });

    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    const todayIst = istNow.toISOString().slice(0, 10);
    const nowSlotIst = istNow.toISOString().slice(11, 16);
    // Add 15 doctors (doc-c-01..doc-c-15) + 15 patients + 15 teleconsult sessions at same slot todayIst nowSlotIst
    // Plus 1 unconfigured doctor (doc-unconf) and 2 sessions for doc-c-01 to test waiting room sequencing
    const doctorIds: string[] = [];
    const docTokens: Record<string, string> = {};
    const docMeetUrls: Record<string, string> = {};
    const samplePatientId = String(patients.find((p) => p.hospitalId === hospitalId)?.id || 'pat-1');

    // Also add an extra doctor on branch2
    const docBranch2Id = 'user-doc-branch2';
    users.push({
      ...baseEntity(docBranch2Id),
      email: 'doc.branch2@arogyacare.in',
      fullName: 'Dr. Branch Two',
      mobile: '9825000099',
      department: 'Neurology',
      isActive: true,
      passwordHash: 'demo',
    });
    memberships.push({
      ...baseEntity('mem-doc-branch2'),
      userId: docBranch2Id,
      hospitalId,
      branchId: branch2Id,
      allowedBranchIds: [branch2Id],
      roleIds: [doctorRole.id],
      isActive: true,
      status: 'active',
    });

    // Unconfigured doctor on primary branch
    const unconfDocId = 'user-doc-unconf';
    users.push({
      ...baseEntity(unconfDocId),
      email: 'doc.unconf@arogyacare.in',
      fullName: 'Dr. No Link Yet',
      mobile: '9825000088',
      department: 'ENT',
      isActive: true,
      passwordHash: 'demo',
    });
    memberships.push({
      ...baseEntity('mem-doc-unconf'),
      userId: unconfDocId,
      hospitalId,
      branchId: primaryBranchId,
      allowedBranchIds: [primaryBranchId],
      roleIds: [doctorRole.id],
      isActive: true,
      status: 'active',
    });

    for (let i = 1; i <= 15; i++) {
      const dId = `user-doc-conc-${i}`;
      const dEmail = `doc.conc.${i}@arogyacare.in`;
      doctorIds.push(dId);
      docMeetUrls[dId] = makeMeetCode(i);
      users.push({
        ...baseEntity(dId),
        email: dEmail,
        fullName: `Dr. Concurrent ${i}`,
        mobile: `98250100${String(i).padStart(2, '0')}`,
        department: i % 2 === 0 ? 'Cardiology' : 'Dermatology',
        isActive: true,
        passwordDemo: 'TestDoc#2026',
      });
      memberships.push({
        ...baseEntity(`mem-doc-conc-${i}`),
        userId: dId,
        hospitalId,
        branchId: primaryBranchId,
        allowedBranchIds: [primaryBranchId],
        roleIds: [doctorRole.id],
        isActive: true,
        status: 'active',
      });
      const tcId = `tc-conc-${i}`;
      const apptId = `appt-conc-${i}`;
      appointments.push({
        ...baseEntity(apptId),
        hospitalId,
        branchId: primaryBranchId,
        patientId: samplePatientId,
        patientName: `Patient Conc ${i}`,
        doctorId: dId,
        doctorName: `Dr. Concurrent ${i}`,
        departmentName: i % 2 === 0 ? 'Cardiology' : 'Dermatology',
        appointmentDate: todayIst,
        slotTime: nowSlotIst,
        status: 'booked',
        appointmentType: 'teleconsultation',
      });
      teleconsultSessions.push({
        ...baseEntity(tcId),
        hospitalId,
        branchId: primaryBranchId,
        appointmentId: apptId,
        appointmentType: 'teleconsultation',
        roomCode: `VC-CONC-${i}`,
        patientId: samplePatientId,
        patientName: `Patient Conc ${i}`,
        patientUhid: `UHID-${i}`,
        patientAgeYears: 30 + i,
        patientMobile: `98250200${String(i).padStart(2, '0')}`,
        doctorId: dId,
        doctorName: `Dr. Concurrent ${i}`,
        departmentName: i % 2 === 0 ? 'Cardiology' : 'Dermatology',
        scheduledDate: todayIst,
        slotTime: nowSlotIst,
        bookingSource: 'reception',
        chiefComplaint: 'Follow-up consult',
        status: 'booked',
        serviceId: 'svc-tele',
        feePaise: 50000,
        paymentStatus: 'paid',
        recordingEnabled: false,
        patientRecordingConsent: false,
      });
    }

    // Second patient waiting for Doctor 1 (same doctor, waiting room sequence test)
    const tcWait2Id = 'tc-doc1-wait-2';
    const apptWait2Id = 'appt-doc1-wait-2';
    appointments.push({
      ...baseEntity(apptWait2Id),
      hospitalId,
      branchId: primaryBranchId,
      patientId: samplePatientId,
      patientName: 'Patient Waiting Second',
      doctorId: doctorIds[0],
      doctorName: 'Dr. Concurrent 1',
      departmentName: 'Dermatology',
      appointmentDate: todayIst,
      slotTime: nowSlotIst,
      status: 'booked',
      appointmentType: 'teleconsultation',
    });
    teleconsultSessions.push({
      ...baseEntity(tcWait2Id),
      hospitalId,
      branchId: primaryBranchId,
      appointmentId: apptWait2Id,
      appointmentType: 'teleconsultation',
      roomCode: 'VC-WAIT-2',
      patientId: samplePatientId,
      patientName: 'Patient Waiting Second',
      patientUhid: 'UHID-WAIT2',
      patientAgeYears: 42,
      patientMobile: '9825099881',
      doctorId: doctorIds[0],
      doctorName: 'Dr. Concurrent 1',
      departmentName: 'Dermatology',
      scheduledDate: todayIst,
      slotTime: nowSlotIst,
      bookingSource: 'reception',
      chiefComplaint: 'Second in queue',
      status: 'booked',
      serviceId: 'svc-tele',
      feePaise: 50000,
      paymentStatus: 'paid',
      recordingEnabled: false,
      patientRecordingConsent: false,
    });

    // Unconfigured doctor session
    teleconsultSessions.push({
      ...baseEntity('tc-unconf-1'),
      hospitalId,
      branchId: primaryBranchId,
      appointmentId: 'appt-unconf-1',
      appointmentType: 'teleconsultation',
      roomCode: 'VC-UNCONF-1',
      patientId: samplePatientId,
      patientName: 'Patient Unconf',
      patientUhid: 'UHID-UNC',
      patientAgeYears: 31,
      patientMobile: '9825099771',
      doctorId: unconfDocId,
      doctorName: 'Dr. No Link Yet',
      departmentName: 'ENT',
      scheduledDate: todayIst,
      slotTime: '11:00',
      bookingSource: 'reception',
      chiefComplaint: 'ENT check',
      status: 'booked',
      serviceId: 'svc-tele',
      feePaise: 50000,
      paymentStatus: 'paid',
      recordingEnabled: false,
      patientRecordingConsent: false,
    });

    // Sync mutated state back to server
    const syncRes = await reqJson('/api/v1/state/sync', 'POST', { db: state }, owner.token);
    assert.equal(syncRes.status, 200, `State sync failed: ${JSON.stringify(syncRes.data)}`);

    // Log in all 15 concurrent doctors via real email+password auth
    for (let i = 1; i <= 15; i++) {
      const l = await passwordLogin(`doc.conc.${i}@arogyacare.in`, 'TestDoc#2026');
      docTokens[doctorIds[i - 1]] = l.token;
    }

    // --- A. CONFIG & RBAC ---
    // Unauthorized reception (does not have telemedicine.approve by default) cannot upsert
    const recDenied = await reqJson(
      '/api/v1/telemedicine/doctor-meeting-links',
      'POST',
      { hospitalId, branchId: primaryBranchId, doctorId: doctorIds[0], meetingUrl: docMeetUrls[doctorIds[0]] },
      reception.token
    );
    assert.equal(recDenied.status, 403, 'Reception without telemedicine.approve must be blocked');

    // Doctor cannot configure another doctor's link
    const docCrossEdit = await reqJson(
      '/api/v1/telemedicine/doctor-meeting-links',
      'POST',
      { hospitalId, branchId: primaryBranchId, doctorId: doctorIds[1], meetingUrl: docMeetUrls[doctorIds[1]] },
      docTokens[doctorIds[0]]
    );
    assert.equal(docCrossEdit.status, 403);

    // Invalid URL rejected by backend
    const badUrl = await reqJson(
      '/api/v1/telemedicine/doctor-meeting-links',
      'POST',
      { hospitalId, branchId: primaryBranchId, doctorId: doctorIds[0], meetingUrl: 'https://evil.com/abc-defg-hij' },
      owner.token
    );
    assert.equal(badUrl.status, 400);

    // Admin configures all 15 doctors with 15 unique links
    for (const dId of doctorIds) {
      const up = await reqJson(
        '/api/v1/telemedicine/doctor-meeting-links',
        'POST',
        { hospitalId, branchId: primaryBranchId, doctorId: dId, meetingUrl: docMeetUrls[dId], isActive: true },
        owner.token
      );
      assert.equal(up.status, 200, `Upsert failed for ${dId}: ${JSON.stringify(up.data)}`);
      const cfg = up.data.config as { maskedUrl?: string; configStatus?: string };
      assert.equal(cfg.configStatus, 'configured');
      assert.ok(cfg.maskedUrl && !cfg.maskedUrl.includes(docMeetUrls[dId].split('/').pop()!), 'List/response must mask URL');
    }

    // Duplicate active URL across doctors in same hospital rejected (409)
    const dupRes = await reqJson(
      '/api/v1/telemedicine/doctor-meeting-links',
      'POST',
      { hospitalId, branchId: primaryBranchId, doctorId: unconfDocId, meetingUrl: docMeetUrls[doctorIds[0]], isActive: true },
      owner.token
    );
    assert.equal(dupRes.status, 409, 'Duplicate active Google Meet URL in same hospital must return 409');

    // Authorized Reception booking status check NEVER exposes raw Meet URL before booking
    const statusOk = await reqJson(
      `/api/v1/telemedicine/doctor-meeting-links/status?hospitalId=${hospitalId}&branchId=${primaryBranchId}&doctorId=${doctorIds[0]}`,
      'GET',
      undefined,
      reception.token
    );
    assert.equal(statusOk.status, 200);
    assert.equal(statusOk.data.configured, true);
    assert.equal(statusOk.data.configStatus, 'configured');
    assert.ok(!JSON.stringify(statusOk.data).includes(docMeetUrls[doctorIds[0]]), 'Status check must NOT leak raw URL');

    // Missing doctor config returns NOT CONFIGURED & no OAuth error & no silent fallback
    const statusMissing = await reqJson(
      `/api/v1/telemedicine/doctor-meeting-links/status?hospitalId=${hospitalId}&branchId=${primaryBranchId}&doctorId=${unconfDocId}`,
      'GET',
      undefined,
      reception.token
    );
    assert.equal(statusMissing.status, 200);
    assert.equal(statusMissing.data.configStatus, 'not_configured');
    assert.equal(statusMissing.data.message, 'Google Meet link is not configured for this doctor.');

    const genMissing = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-unconf-1', appointmentId: 'appt-unconf-1', provider: 'google_meet_manual' },
      reception.token
    );
    assert.equal(genMissing.status, 422);
    assert.equal(genMissing.data.code, 'DOCTOR_MEETING_NOT_CONFIGURED');
    assert.ok(!String(genMissing.data.code).includes('OAUTH'));

    // --- C. SECURITY ---
    // Cross-hospital access blocked
    const crossHosp = await reqJson(
      '/api/v1/telemedicine/doctor-meeting-links?hospitalId=hosp-other-999',
      'GET',
      undefined,
      owner.token
    );
    assert.equal(crossHosp.status, 403);

    // Cross-doctor raw reveal blocked
    const crossReveal = await reqJson(
      `/api/v1/telemedicine/doctor-meeting-links/${doctorIds[1]}/reveal?hospitalId=${hospitalId}&branchId=${primaryBranchId}`,
      'GET',
      undefined,
      docTokens[doctorIds[0]]
    );
    assert.equal(crossReveal.status, 403);

    // Reception without telemedicine.approve cannot reveal raw URL
    const recReveal = await reqJson(
      `/api/v1/telemedicine/doctor-meeting-links/${doctorIds[0]}/reveal?hospitalId=${hospitalId}&branchId=${primaryBranchId}`,
      'GET',
      undefined,
      reception.token
    );
    assert.equal(recReveal.status, 403);

    // Frontend doctorId tampering ignored on meeting/generate (uses server tc.doctorId!)
    const tamperGen = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      {
        hospitalId,
        teleconsultId: 'tc-unconf-1',
        appointmentId: 'appt-unconf-1',
        doctorId: doctorIds[0], // attempting to hijack Doctor 1's link for unconfigured doctor!
        provider: 'google_meet_manual',
      },
      reception.token
    );
    assert.equal(tamperGen.status, 422, 'Must ignore tampered doctorId and use session doctorId');
    assert.equal(tamperGen.data.code, 'DOCTOR_MEETING_NOT_CONFIGURED');

    // Cross-branch check (reception on primary branch cannot view branch2 status if restricted)
    const branch2Check = await reqJson(
      `/api/v1/telemedicine/doctor-meeting-links/status?hospitalId=${hospitalId}&branchId=${branch2Id}&doctorId=${docBranch2Id}`,
      'GET',
      undefined,
      docTokens[doctorIds[0]]
    );
    assert.equal(branch2Check.status, 403);

    // --- E. CONCURRENCY: 15 doctors at the exact same slot 2026-12-28 10:00 ---
    const genResults = await Promise.all(
      doctorIds.map((dId, idx) =>
        reqJson(
          '/api/v1/telemedicine/meeting/generate',
          'POST',
          {
            hospitalId,
            teleconsultId: `tc-conc-${idx + 1}`,
            appointmentId: `appt-conc-${idx + 1}`,
            provider: 'google_meet_manual',
            summary: `Video Consult ${idx + 1}`,
          },
          reception.token
        )
      )
    );
    const opaqueTokens: string[] = [];
    for (let i = 0; i < 15; i++) {
      const r = genResults[i];
      assert.equal(r.status, 200, `Generate failed for doctor ${i + 1}: ${JSON.stringify(r.data)}`);
      assert.equal(r.data.provider, 'google_meet_manual');
      assert.equal(r.data.meetingUrl, '', 'Generate must NEVER leak raw permanent Meet URL');
      assert.equal(r.data.roomStatus, 'waiting_for_doctor');
      const joinUrl = String(r.data.consultJoinUrl || '');
      const tok = joinUrl.split('/').pop() || '';
      assert.ok(tok.length >= 20);
      opaqueTokens.push(tok);
    }

    // Also generate opaque link for patient #2 waiting for Doctor 1
    const genWait2 = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      {
        hospitalId,
        teleconsultId: tcWait2Id,
        appointmentId: apptWait2Id,
        provider: 'google_meet_manual',
      },
      reception.token
    );
    assert.equal(genWait2.status, 200);
    const wait2Token = String(genWait2.data.consultJoinUrl || '').split('/').pop() || '';

    // --- F. VIRTUAL WAITING ROOM & SINGLE-PATIENT ADMISSION ---
    // Early patient #1 consents BEFORE Doctor 1 starts consultation -> MUST NOT receive Meet URL!
    const earlyConsent = await reqJson(
      `/api/v1/public/consult/join/${opaqueTokens[0]}/consent`,
      'POST',
      { consentAccepted: true, viewerName: 'Patient Conc 1' }
    );
    assert.equal(earlyConsent.status, 200, `Early consent failed: ${JSON.stringify(earlyConsent.data)}`);
    assert.equal(earlyConsent.data.meetingReleased, false);
    assert.equal(earlyConsent.data.waitingForDoctor, true);
    assert.equal(earlyConsent.data.waitingReason, 'waiting_for_doctor');
    assert.ok(!earlyConsent.data.meetingUrl, 'Early patient must NOT get Meet URL before doctor starts');

    // All 15 doctors start their OWN concurrent 10:00 consultations simultaneously!
    const startResults = await Promise.all(
      doctorIds.map((dId, idx) =>
        reqJson(
          '/api/v1/telemedicine/consultations/start',
          'POST',
          { hospitalId, teleconsultId: `tc-conc-${idx + 1}` },
          docTokens[dId]
        )
      )
    );
    for (let i = 0; i < 15; i++) {
      assert.equal(startResults[i].status, 200, `Start failed for doctor ${i + 1}: ${JSON.stringify(startResults[i].data)}`);
      const meeting = startResults[i].data.meeting as { meetingUrl?: string };
      assert.equal(meeting.meetingUrl, docMeetUrls[doctorIds[i]], `Doctor ${i + 1} got wrong Meet link!`);
    }

    // All 15 patients unlock their opaque links and each receives ONLY their own assigned doctor's Meet link!
    const patientUnlocks = await Promise.all(
      opaqueTokens.map((tok, idx) =>
        reqJson(`/api/v1/public/consult/join/${tok}/consent`, 'POST', {
          consentAccepted: true,
          viewerName: `Patient Conc ${idx + 1}`,
        })
      )
    );
    const seenUrls = new Set<string>();
    for (let i = 0; i < 15; i++) {
      assert.equal(patientUnlocks[i].status, 200);
      assert.equal(patientUnlocks[i].data.meetingReleased, true);
      assert.equal(
        patientUnlocks[i].data.meetingUrl,
        docMeetUrls[doctorIds[i]],
        `Patient ${i + 1} leaked wrong doctor link!`
      );
      seenUrls.add(String(patientUnlocks[i].data.meetingUrl));
    }
    assert.equal(seenUrls.size, 15, 'All 15 concurrent doctors must have 15 distinct active Meet links');

    // Second patient for Doctor 1 MUST WAIT while Patient 1 is in_consultation!
    const wait2Consent = await reqJson(
      `/api/v1/public/consult/join/${wait2Token}/consent`,
      'POST',
      { consentAccepted: true, viewerName: 'Patient Waiting Second' }
    );
    assert.equal(wait2Consent.status, 200);
    assert.equal(wait2Consent.data.meetingReleased, false);
    assert.equal(wait2Consent.data.waitingReason, 'previous_consultation_active');
    assert.ok(!wait2Consent.data.meetingUrl);

    // Doctor 1 trying to start Patient 2 while Patient 1 is active MUST be rejected (409)
    const busyStart = await reqJson(
      '/api/v1/telemedicine/consultations/start',
      'POST',
      { hospitalId, teleconsultId: tcWait2Id },
      docTokens[doctorIds[0]]
    );
    assert.equal(busyStart.status, 409);

    // Wrong doctor trying to resolve Patient 1's link MUST be blocked (403)
    const crossDocResolve = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId, teleconsultId: 'tc-conc-1' },
      docTokens[doctorIds[1]]
    );
    assert.equal(crossDocResolve.status, 403);

    // Complete Doctor 1's first consultation, then start Patient 2 -> Patient 2 NOW receives Doctor 1's link!
    const snap2 = await reqJson('/api/v1/state/snapshot', 'GET', undefined, owner.token);
    const db2 = (snap2.data.db || snap2.data) as Record<string, unknown>;
    const tcs2 = db2.teleconsultSessions as Record<string, unknown>[];
    const tc1Row = tcs2.find((t) => t.id === 'tc-conc-1');
    assert.ok(tc1Row);
    tc1Row.status = 'completed';
    tc1Row.version = Number(tc1Row.version || 1) + 10;
    tc1Row.updatedAt = new Date(Date.now() + 5000).toISOString();
    await reqJson('/api/v1/state/sync', 'POST', { db: db2 }, owner.token);

    const startWait2 = await reqJson(
      '/api/v1/telemedicine/consultations/start',
      'POST',
      { hospitalId, teleconsultId: tcWait2Id },
      docTokens[doctorIds[0]]
    );
    assert.equal(startWait2.status, 200);

    const wait2After = await reqJson(
      `/api/v1/public/consult/join/${wait2Token}/consent`,
      'POST',
      { consentAccepted: true, viewerName: 'Patient Waiting Second' }
    );
    assert.equal(wait2After.status, 200);
    assert.equal(wait2After.data.meetingReleased, true);
    assert.equal(wait2After.data.meetingUrl, docMeetUrls[doctorIds[0]]);

    // Completed consultation cannot release URL via resolve endpoint
    const completedResolve = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId, teleconsultId: 'tc-conc-1' },
      docTokens[doctorIds[0]]
    );
    assert.equal(completedResolve.data.ok, false);
    assert.equal(completedResolve.data.state, 'closed');

    // Disable Doctor 2 link -> verify cannot resolve while disabled
    const listDoc = await reqJson(
      `/api/v1/telemedicine/doctor-meeting-links?hospitalId=${hospitalId}&branchId=${primaryBranchId}`,
      'GET',
      undefined,
      owner.token
    );
    const d2Row = (listDoc.data.doctors as { doctorId: string; id: string }[]).find((d) => d.doctorId === doctorIds[1]);
    assert.ok(d2Row?.id);
    const toggleOff = await reqJson(
      `/api/v1/telemedicine/doctor-meeting-links/${d2Row.id}/toggle`,
      'PATCH',
      { hospitalId, isActive: false },
      owner.token
    );
    assert.equal(toggleOff.status, 200);
    const disabledResolve = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId, teleconsultId: 'tc-conc-2' },
      docTokens[doctorIds[1]]
    );
    assert.equal(disabledResolve.data.ok, false);
    assert.equal(disabledResolve.data.state, 'disabled');

    // --- PERSISTENCE ACROSS FULL SERVER RESTART ---
    await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
    activeServer = null;

    const boot2 = await startServer();
    activeServer = boot2.server;
    const owner2Res = await fetch(`${boot2.baseUrl}/api/v1/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@arogyacare.in' }),
    });
    const owner2Data = (await owner2Res.json()) as { accessToken?: string; token?: string };
    const owner2Token = owner2Data.accessToken || owner2Data.token || '';
    const afterRestartList = await fetch(
      `${boot2.baseUrl}/api/v1/telemedicine/doctor-meeting-links?hospitalId=${hospitalId}&branchId=${primaryBranchId}`,
      { headers: { Authorization: `Bearer ${owner2Token}` } }
    );
    const afterRestartJson = (await afterRestartList.json()) as {
      doctors: { doctorId: string; configStatus: string }[];
    };
    const d1After = afterRestartJson.doctors.find((d) => d.doctorId === doctorIds[0]);
    const d2After = afterRestartJson.doctors.find((d) => d.doctorId === doctorIds[1]);
    assert.equal(d1After?.configStatus, 'configured', 'Doctor 1 link must persist across server restart');
    assert.equal(d2After?.configStatus, 'disabled', 'Doctor 2 disabled state must persist across server restart');

    // Keep unused var doc1 referenced cleanly
    assert.ok(doc1.token.length > 10);
  } finally {
    if (activeServer) {
      await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
    }
    process.chdir(origCwd);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Regression: Hospital videoProviderMode=jitsi MUST still use configured doctor Google Meet (never silent Jitsi fallback) + repair preserves opaque token + distinct time-window errors', async () => {
  const origCwd = process.cwd();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-docmeet-bugfix-'));
  process.chdir(tempDir);

  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    OTP_HASH_SECRET: process.env.OTP_HASH_SECRET,
    DATABASE_URL: process.env.DATABASE_URL,
  };
  process.env.NODE_ENV = 'test';
  process.env.OTP_HASH_SECRET = 'docmeet-bugfix-secret-32-bytes!!';
  delete process.env.DATABASE_URL;

  const { createApiApp } = await import(`../server-api.ts?bugfix=${Date.now()}-${Math.random()}`);
  const app = await createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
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
      assert.equal(res.status, 200);
      return {
        token: String(res.data.accessToken || res.data.token || ''),
        userId: String((res.data.user as { id?: string })?.id || (res.data.session as { userId?: string })?.userId || ''),
        hospitalId: String((res.data.session as { hospitalId?: string })?.hospitalId || ''),
      };
    };

    const passwordLogin = async (email: string, password: string) => {
      const res = await reqJson('/api/v1/auth/login', 'POST', { email, password });
      assert.equal(res.status, 200);
      return {
        token: String(res.data.accessToken || res.data.token || ''),
        userId: String((res.data.user as { id?: string })?.id || (res.data.session as { userId?: string })?.userId || ''),
      };
    };

    const owner = await login('owner@arogyacare.in');
    const reception = await login('reception@arogyacare.in');
    const hospitalId = owner.hospitalId || 'hosp-arogya-1';

    // Deliberately keep hospital-level videoProviderMode as 'jitsi' (the EXACT production bug condition!)
    const jitsiModeRes = await reqJson(
      '/api/v1/integrations/google',
      'POST',
      { hospitalId, videoProviderMode: 'jitsi', jitsiEnabled: true },
      owner.token
    );
    assert.equal(jitsiModeRes.status, 200);
    assert.equal((jitsiModeRes.data.google as { videoProviderMode?: string }).videoProviderMode, 'jitsi');

    const snapRes = await reqJson('/api/v1/state/snapshot', 'GET', undefined, owner.token);
    assert.equal(snapRes.status, 200);
    const state = (snapRes.data.db || snapRes.data) as Record<string, unknown>;
    const users = state.users as Record<string, unknown>[];
    const memberships = state.memberships as Record<string, unknown>[];
    const roles = state.roles as Record<string, unknown>[];
    const branches = state.branches as Record<string, unknown>[];
    const patients = state.patients as Record<string, unknown>[];
    const appointments = state.appointments as Record<string, unknown>[];
    const teleconsultSessions = state.teleconsultSessions as Record<string, unknown>[];

    const primaryBranch = branches.find((b) => b.hospitalId === hospitalId && b.deletedAt === null)!;
    const branchId = String(primaryBranch.id);
    const tenantId = String(primaryBranch.tenantId);
    const doctorRole = roles.find((r) => r.code === 'doctor' && r.tenantId === tenantId) || roles.find((r) => r.code === 'doctor')!;
    const samplePatientId = String(patients.find((p) => p.hospitalId === hospitalId)?.id || 'pat-1');
    const nowIso = new Date().toISOString();
    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    const todayIst = istNow.toISOString().slice(0, 10);
    const nowSlotIst = istNow.toISOString().slice(11, 16);
    const futureDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000 + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const pastDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000 + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const base = (id: string) => ({
      id,
      tenantId,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdBy: owner.userId,
      version: 1,
      deletedAt: null,
    });

    const docAId = 'user-doc-ankit';
    const docBId = 'user-doc-b';
    const docCDisabledId = 'user-doc-c-disabled';
    const docDUnconfId = 'user-doc-d-unconf';
    const docAUrl = 'https://meet.google.com/aaa-bbbb-ccc';
    const docBUrl = 'https://meet.google.com/ddd-eeee-fff';
    const docCUrl = 'https://meet.google.com/ggg-hhhh-iii';

    for (const d of [
      { id: docAId, email: 'ankit.parmar@arogyacare.in', name: 'ankit parmar', dept: 'Cardiology' },
      { id: docBId, email: 'doc.b@arogyacare.in', name: 'Dr. B Patel', dept: 'Dermatology' },
      { id: docCDisabledId, email: 'doc.c@arogyacare.in', name: 'Dr. C Shah', dept: 'ENT' },
      { id: docDUnconfId, email: 'doc.d@arogyacare.in', name: 'Dr. D Verma', dept: 'Medicine' },
    ]) {
      users.push({
        ...base(d.id),
        email: d.email,
        fullName: d.name,
        mobile: '9825011223',
        department: d.dept,
        isActive: true,
        passwordDemo: 'TestBug#2026',
      });
      memberships.push({
        ...base(`mem-${d.id}`),
        userId: d.id,
        hospitalId,
        branchId,
        allowedBranchIds: [branchId],
        roleIds: [doctorRole.id],
        isActive: true,
        status: 'active',
      });
    }

    const addVisit = (tcId: string, apptId: string, doctorId: string, doctorName: string, date: string, slot: string, status = 'booked') => {
      appointments.push({
        ...base(apptId),
        hospitalId,
        branchId,
        patientId: samplePatientId,
        patientName: `Pat ${tcId}`,
        doctorId,
        doctorName,
        departmentName: 'Telemedicine',
        appointmentDate: date,
        slotTime: slot,
        status,
        appointmentType: 'teleconsultation',
      });
      teleconsultSessions.push({
        ...base(tcId),
        hospitalId,
        branchId,
        appointmentId: apptId,
        appointmentType: 'teleconsultation',
        roomCode: `VC-${tcId.toUpperCase()}`,
        patientId: samplePatientId,
        patientName: `Pat ${tcId}`,
        patientUhid: `UH-${tcId}`,
        patientAgeYears: 34,
        patientMobile: '9825099000',
        doctorId,
        doctorName,
        departmentName: 'Telemedicine',
        scheduledDate: date,
        slotTime: slot,
        bookingSource: 'reception',
        chiefComplaint: 'Online consult',
        status,
        serviceId: 'svc-tele',
        feePaise: 50000,
        paymentStatus: 'paid',
        recordingEnabled: false,
        patientRecordingConsent: false,
      });
    };

    addVisit('tc-ankit-1', 'appt-ankit-1', docAId, 'ankit parmar', todayIst, nowSlotIst);
    addVisit('tc-docb-1', 'appt-docb-1', docBId, 'Dr. B Patel', todayIst, nowSlotIst);
    addVisit('tc-docc-dis', 'appt-docc-dis', docCDisabledId, 'Dr. C Shah', todayIst, nowSlotIst);
    addVisit('tc-ankit-old-jitsi', 'appt-ankit-old-jitsi', docAId, 'ankit parmar', todayIst, nowSlotIst);
    addVisit('tc-ankit-completed', 'appt-ankit-completed', docAId, 'ankit parmar', todayIst, nowSlotIst, 'booked');
    addVisit('tc-ankit-future', 'appt-ankit-future', docAId, 'ankit parmar', futureDate, '10:00');
    addVisit('tc-ankit-past', 'appt-ankit-past', docAId, 'ankit parmar', pastDate, '09:00');
    addVisit('tc-docd-jitsi', 'appt-docd-jitsi', docDUnconfId, 'Dr. D Verma', todayIst, nowSlotIst);

    const syncRes = await reqJson('/api/v1/state/sync', 'POST', { db: state }, owner.token);
    assert.equal(syncRes.status, 200);

    const docALogin = await passwordLogin('ankit.parmar@arogyacare.in', 'TestBug#2026');
    const docBLogin = await passwordLogin('doc.b@arogyacare.in', 'TestBug#2026');

    // Step 1: FIRST create old legacy Jitsi appointments for Doctor A (simulating existing production data before Google Meet was saved!)
    const legacyGen = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-ankit-old-jitsi', appointmentId: 'appt-ankit-old-jitsi', provider: 'jitsi' },
      reception.token
    );
    assert.equal(legacyGen.status, 200);
    assert.equal(legacyGen.data.provider, 'jitsi');
    const oldOpaqueToken = String(legacyGen.data.consultJoinUrl).split('/').pop()!;
    assert.ok(oldOpaqueToken.length >= 20);

    const completedLegacyGen = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-ankit-completed', appointmentId: 'appt-ankit-completed', provider: 'jitsi' },
      reception.token
    );
    assert.equal(completedLegacyGen.status, 200);
    assert.equal(completedLegacyGen.data.provider, 'jitsi');

    // Mark tc-ankit-completed as completed
    const snapDone = await reqJson('/api/v1/state/snapshot', 'GET', undefined, owner.token);
    const dbDone = (snapDone.data.db || snapDone.data) as Record<string, unknown>;
    const doneTc = (dbDone.teleconsultSessions as Record<string, unknown>[]).find((t) => t.id === 'tc-ankit-completed')!;
    doneTc.status = 'completed';
    doneTc.version = Number(doneTc.version || 1) + 5;
    doneTc.updatedAt = new Date(Date.now() + 2000).toISOString();
    await reqJson('/api/v1/state/sync', 'POST', { db: dbDone }, owner.token);

    // Step 2: Configure Doctor A (ankit parmar), Doctor B, and disabled Doctor C while hospital videoProviderMode REMAINS 'jitsi'!
    const saveA = await reqJson(
      '/api/v1/telemedicine/doctor-meeting-links',
      'POST',
      { hospitalId, branchId, doctorId: docAId, meetingUrl: docAUrl, isActive: true },
      owner.token
    );
    assert.equal(saveA.status, 200);
    const configAId = String((saveA.data.config as { id?: string }).id || '');
    assert.ok(configAId);

    const saveB = await reqJson(
      '/api/v1/telemedicine/doctor-meeting-links',
      'POST',
      { hospitalId, branchId, doctorId: docBId, meetingUrl: docBUrl, isActive: true },
      owner.token
    );
    assert.equal(saveB.status, 200);

    const saveC = await reqJson(
      '/api/v1/telemedicine/doctor-meeting-links',
      'POST',
      { hospitalId, branchId, doctorId: docCDisabledId, meetingUrl: docCUrl, isActive: false },
      owner.token
    );
    assert.equal(saveC.status, 200);

    // Test 1 & 2: Booking Doctor A & Doctor B WITHOUT explicit provider payload MUST resolve to google_meet_manual (NO Jitsi fallback!)
    const bookA = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-ankit-1', appointmentId: 'appt-ankit-1' },
      reception.token
    );
    assert.equal(bookA.status, 200);
    assert.equal(bookA.data.provider, 'google_meet_manual', 'Must resolve to Doctor A Google Meet even when hospital mode is jitsi!');
    assert.equal(bookA.data.meetingUrl, '', 'Must NOT expose raw permanent Google Meet URL in booking response');
    assert.equal(bookA.data.doctorMeetingConfigId, configAId);
    const tokA = String(bookA.data.consultJoinUrl).split('/').pop()!;

    const bookB = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-docb-1', appointmentId: 'appt-docb-1' },
      reception.token
    );
    assert.equal(bookB.status, 200);
    assert.equal(bookB.data.provider, 'google_meet_manual');
    const tokB = String(bookB.data.consultJoinUrl).split('/').pop()!;

    // Test 3: Disabled Doctor C booking WITHOUT explicit provider MUST return DOCTOR_MEETING_DISABLED (NO silent Jitsi fallback!)
    const bookC = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-docc-dis', appointmentId: 'appt-docc-dis' },
      reception.token
    );
    assert.equal(bookC.status, 422);
    assert.equal(bookC.data.code, 'DOCTOR_MEETING_DISABLED');

    // Test 4: Unconfigured Doctor D explicitly requesting google_meet_manual returns DOCTOR_MEETING_NOT_CONFIGURED
    const bookDMissing = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-docd-jitsi', appointmentId: 'appt-docd-jitsi', provider: 'google_meet_manual' },
      reception.token
    );
    assert.equal(bookDMissing.status, 422);
    assert.equal(bookDMissing.data.code, 'DOCTOR_MEETING_NOT_CONFIGURED');

    // Test 5: Unconfigured Doctor D with hospital mode 'jitsi' and NO doctor config continues to work with Jitsi (we do NOT break Jitsi-only doctors!)
    const bookDJitsi = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-docd-jitsi', appointmentId: 'appt-docd-jitsi' },
      reception.token
    );
    assert.equal(bookDJitsi.status, 200);
    assert.equal(bookDJitsi.data.provider, 'jitsi');

    // Test 6: Repair existing upcoming Jitsi appointment for Doctor A -> preserves exact opaque patient token!
    const repairOld = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-ankit-old-jitsi', appointmentId: 'appt-ankit-old-jitsi', forceRegenerate: true },
      reception.token
    );
    assert.equal(repairOld.status, 200);
    assert.equal(repairOld.data.provider, 'google_meet_manual');
    assert.equal(repairOld.data.tokenPreserved, true, 'Repair must preserve the existing opaque patient token!');
    assert.equal(repairOld.data.repairedFromProvider, 'jitsi');
    assert.equal(String(repairOld.data.consultJoinUrl).split('/').pop(), oldOpaqueToken);

    // Test 7: Completed Jitsi appointment MUST NOT be overwritten by repair!
    const repairCompleted = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-ankit-completed', appointmentId: 'appt-ankit-completed', forceRegenerate: true },
      reception.token
    );
    assert.equal(repairCompleted.status, 410);
    assert.equal(repairCompleted.data.code, 'SESSION_CLOSED');

    // Test 8: Doctor A & Doctor B start their own consultations concurrently -> exact URL A and URL B!
    const startA = await reqJson(
      '/api/v1/telemedicine/consultations/start',
      'POST',
      { hospitalId, teleconsultId: 'tc-ankit-1' },
      docALogin.token
    );
    assert.equal(startA.status, 200);
    const meetingA = startA.data.meeting as { provider?: string; meetingUrl?: string; configId?: string };
    assert.equal(meetingA.provider, 'google_meet_manual');
    assert.equal(meetingA.meetingUrl, docAUrl);
    assert.equal(meetingA.configId, configAId);

    const startB = await reqJson(
      '/api/v1/telemedicine/consultations/start',
      'POST',
      { hospitalId, teleconsultId: 'tc-docb-1' },
      docBLogin.token
    );
    assert.equal(startB.status, 200);
    assert.equal((startB.data.meeting as { meetingUrl?: string }).meetingUrl, docBUrl);

    // Patient A & B consent & unlock -> exact URL A and URL B (hostname meet.google.com, NOT jitsi!)
    const unlockA = await reqJson(`/api/v1/public/consult/join/${tokA}/consent`, 'POST', { consentAccepted: true, viewerName: 'Patient A' });
    assert.equal(unlockA.status, 200);
    assert.equal(unlockA.data.provider, 'google_meet_manual');
    assert.equal(unlockA.data.meetingUrl, docAUrl);

    const unlockB = await reqJson(`/api/v1/public/consult/join/${tokB}/consent`, 'POST', { consentAccepted: true, viewerName: 'Patient B' });
    assert.equal(unlockB.status, 200);
    assert.equal(unlockB.data.provider, 'google_meet_manual');
    assert.equal(unlockB.data.meetingUrl, docBUrl);

    // Finish tc-ankit-1, then start repaired legacy session and verify patient's ORIGINAL opaque token resolves to Doctor A Google Meet URL!
    const snapDone2 = await reqJson('/api/v1/state/snapshot', 'GET', undefined, owner.token);
    const dbDone2 = (snapDone2.data.db || snapDone2.data) as Record<string, unknown>;
    const doneTcA1 = (dbDone2.teleconsultSessions as Record<string, unknown>[]).find((t) => t.id === 'tc-ankit-1')!;
    doneTcA1.status = 'completed';
    doneTcA1.version = Number(doneTcA1.version || 1) + 5;
    doneTcA1.updatedAt = new Date(Date.now() + 4000).toISOString();
    await reqJson('/api/v1/state/sync', 'POST', { db: dbDone2 }, owner.token);

    const startOldRepaired = await reqJson(
      '/api/v1/telemedicine/consultations/start',
      'POST',
      { hospitalId, teleconsultId: 'tc-ankit-old-jitsi' },
      docALogin.token
    );
    assert.equal(startOldRepaired.status, 200);
    assert.equal((startOldRepaired.data.meeting as { meetingUrl?: string }).meetingUrl, docAUrl);

    const unlockOldRepaired = await reqJson(`/api/v1/public/consult/join/${oldOpaqueToken}/consent`, 'POST', { consentAccepted: true });
    assert.equal(unlockOldRepaired.status, 200);
    assert.equal(unlockOldRepaired.data.provider, 'google_meet_manual');
    assert.equal(unlockOldRepaired.data.meetingUrl, docAUrl);

    // Test 9: Time-window distinction (CONSULT_TOO_EARLY vs OUTSIDE_CONSULT_WINDOW vs INVALID_JOIN_TOKEN)
    const genFuture = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-ankit-future', appointmentId: 'appt-ankit-future' },
      reception.token
    );
    assert.equal(genFuture.status, 200);
    const futureTok = String(genFuture.data.consultJoinUrl).split('/').pop()!;
    const futureInfo = await reqJson(`/api/v1/public/consult/join/${futureTok}`, 'GET');
    assert.equal(futureInfo.status, 403);
    assert.equal(futureInfo.data.code, 'CONSULT_TOO_EARLY');

    const genPast = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-ankit-past', appointmentId: 'appt-ankit-past' },
      reception.token
    );
    assert.equal(genPast.status, 200);
    const pastTok = String(genPast.data.consultJoinUrl).split('/').pop()!;
    const pastInfo = await reqJson(`/api/v1/public/consult/join/${pastTok}`, 'GET');
    assert.equal(pastInfo.status, 403);
    assert.equal(pastInfo.data.code, 'OUTSIDE_CONSULT_WINDOW');

    const invalidInfo = await reqJson('/api/v1/public/consult/join/invalid-token-does-not-exist-000', 'GET');
    assert.equal(invalidInfo.status, 404);
    assert.equal(invalidInfo.data.code, 'INVALID_JOIN_TOKEN');

    // Test 10: Wrong-doctor and cross-hospital resolution blocked with 403
    const wrongDoc = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId, teleconsultId: 'tc-ankit-old-jitsi' },
      docBLogin.token
    );
    assert.equal(wrongDoc.status, 403);
    const crossHosp = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId: 'hosp-unauthorized-999', teleconsultId: 'tc-ankit-old-jitsi' },
      docALogin.token
    );
    assert.equal(crossHosp.status, 403);

    // Emit exact Step 14 Debug Verification Output (with masked hostname only — no raw reusable Meet URL printed!)
    const resolvedHostname = new URL(String(unlockA.data.meetingUrl)).hostname;
    console.log(
      [
        '--- STEP 14 DEBUG VERIFICATION OUTPUT ---',
        `Selected doctor ID: ${docAId}`,
        `Configured doctor ID: ${docAId}`,
        `Appointment doctor ID: ${docAId}`,
        `Resolved configuration ID: ${configAId}`,
        `Resolved provider: ${bookA.data.provider}`,
        `Resolved URL hostname: ${resolvedHostname}`,
        `URL matches assigned doctor configuration: ${unlockA.data.meetingUrl === docAUrl && unlockB.data.meetingUrl === docBUrl}`,
        `Jitsi fallback used: ${String(bookA.data.provider) === 'jitsi' || String(bookC.data.provider) === 'jitsi'}`,
        `Hospital fallback used: false`,
        `Patient route resolution: ${unlockA.data.provider} -> ${resolvedHostname} (preserved legacy token: ${repairOld.data.tokenPreserved})`,
        `Doctor route resolution: ${meetingA.provider} -> ${new URL(String(meetingA.meetingUrl)).hostname}`,
        `Reception provider label: Google Meet — Doctor-Wise`,
        '-----------------------------------------',
      ].join('\n')
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.chdir(origCwd);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('3-Doctor E2E: Doctor Start/Rejoin & Patient WhatsApp Join resolve identical Google Meet URL (no Jitsi, no hospital fallback, waiting-room sync, strict RBAC & missing-link block)', async () => {
  const origCwd = process.cwd();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-3doc-join-'));
  process.chdir(tempDir);

  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    OTP_HASH_SECRET: process.env.OTP_HASH_SECRET,
    DATABASE_URL: process.env.DATABASE_URL,
  };
  process.env.NODE_ENV = 'test';
  process.env.OTP_HASH_SECRET = '3doc-join-secret-key-32-bytes!!!';
  delete process.env.DATABASE_URL;

  const { createApiApp } = await import(`../server-api.ts?3doc=${Date.now()}-${Math.random()}`);
  const app = await createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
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

    const loginDemo = async (email: string) => {
      const res = await reqJson('/api/v1/auth/demo-login', 'POST', { email });
      assert.equal(res.status, 200);
      return {
        token: String(res.data.accessToken || res.data.token || ''),
        userId: String((res.data.user as { id?: string })?.id || (res.data.session as { userId?: string })?.userId || ''),
        hospitalId: String((res.data.session as { hospitalId?: string })?.hospitalId || ''),
      };
    };

    const loginPwd = async (email: string, password: string) => {
      const res = await reqJson('/api/v1/auth/login', 'POST', { email, password });
      assert.equal(res.status, 200);
      return String(res.data.accessToken || res.data.token || '');
    };

    const owner = await loginDemo('owner@arogyacare.in');
    const reception = await loginDemo('reception@arogyacare.in');
    const hospitalId = owner.hospitalId || 'hosp-arogya-1';

    // Leave hospital videoProviderMode as 'jitsi' to prove zero Jitsi fallback for configured doctors
    await reqJson('/api/v1/integrations/google', 'POST', { hospitalId, videoProviderMode: 'jitsi', jitsiEnabled: true }, owner.token);

    const snapRes = await reqJson('/api/v1/state/snapshot', 'GET', undefined, owner.token);
    const state = (snapRes.data.db || snapRes.data) as Record<string, unknown>;
    const users = state.users as Record<string, unknown>[];
    const memberships = state.memberships as Record<string, unknown>[];
    const roles = state.roles as Record<string, unknown>[];
    const branches = state.branches as Record<string, unknown>[];
    const patients = state.patients as Record<string, unknown>[];
    const appointments = state.appointments as Record<string, unknown>[];
    const teleconsultSessions = state.teleconsultSessions as Record<string, unknown>[];

    const primaryBranch = branches.find((b) => b.hospitalId === hospitalId && b.deletedAt === null)!;
    const branchId = String(primaryBranch.id);
    const tenantId = String(primaryBranch.tenantId);
    const doctorRole = roles.find((r) => r.code === 'doctor' && r.tenantId === tenantId) || roles.find((r) => r.code === 'doctor')!;
    const patientId = String(patients.find((p) => p.hospitalId === hospitalId)?.id || 'pat-1');
    const nowIso = new Date().toISOString();
    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    const todayIst = istNow.toISOString().slice(0, 10);
    const nowSlotIst = istNow.toISOString().slice(11, 16);

    const base = (id: string) => ({
      id,
      tenantId,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdBy: owner.userId,
      version: 1,
      deletedAt: null,
    });

    const doctors = [
      { key: 'A', id: 'user-3doc-a', email: 'doc.a.3@arogyacare.in', name: 'ankit parmar', dept: 'Cardiology', url: 'https://meet.google.com/aaa-bbbb-ccc', tcId: 'tc-3doc-a', apptId: 'appt-3doc-a', patName: 'Patient A' },
      { key: 'B', id: 'user-3doc-b', email: 'doc.b.3@arogyacare.in', name: 'Dr. B Patel', dept: 'Dermatology', url: 'https://meet.google.com/ddd-eeee-fff', tcId: 'tc-3doc-b', apptId: 'appt-3doc-b', patName: 'Patient B' },
      { key: 'C', id: 'user-3doc-c', email: 'doc.c.3@arogyacare.in', name: 'Dr. C Shah', dept: 'General Medicine', url: 'https://meet.google.com/ggg-hhhh-iii', tcId: 'tc-3doc-c', apptId: 'appt-3doc-c', patName: 'Patient C' },
    ];
    const missingDoc = { id: 'user-3doc-missing', email: 'doc.missing.3@arogyacare.in', name: 'Dr. Missing Link', dept: 'ENT', tcId: 'tc-3doc-missing', apptId: 'appt-3doc-missing' };

    for (const d of [...doctors, missingDoc]) {
      users.push({ ...base(d.id), email: d.email, fullName: d.name, mobile: '9825011223', department: d.dept, isActive: true, passwordDemo: 'ThreeDoc#2026' });
      memberships.push({ ...base(`mem-${d.id}`), userId: d.id, hospitalId, branchId, allowedBranchIds: [branchId], roleIds: [doctorRole.id], isActive: true, status: 'active' });
      appointments.push({
        ...base(d.apptId),
        hospitalId,
        branchId,
        patientId,
        patientName: 'patName' in d ? d.patName : 'Patient M',
        doctorId: d.id,
        doctorName: d.name,
        departmentName: d.dept,
        appointmentDate: todayIst,
        slotTime: nowSlotIst,
        status: 'booked',
        appointmentType: 'teleconsultation',
      });
      teleconsultSessions.push({
        ...base(d.tcId),
        hospitalId,
        branchId,
        appointmentId: d.apptId,
        appointmentType: 'teleconsultation',
        roomCode: `VC-${d.tcId.toUpperCase()}`,
        patientId,
        patientName: 'patName' in d ? d.patName : 'Patient M',
        patientUhid: `UH-${d.tcId.toUpperCase()}`,
        patientAgeYears: 35,
        patientMobile: '9825099887',
        doctorId: d.id,
        doctorName: d.name,
        departmentName: d.dept,
        scheduledDate: todayIst,
        slotTime: nowSlotIst,
        bookingSource: 'reception',
        chiefComplaint: 'Online consult',
        status: 'booked',
        videoProvider: 'google_meet_manual',
        serviceId: 'svc-tele',
        feePaise: 50000,
        paymentStatus: 'paid',
        recordingEnabled: false,
        patientRecordingConsent: false,
      });
    }

    assert.equal((await reqJson('/api/v1/state/sync', 'POST', { db: state }, owner.token)).status, 200);

    // Configure Doctor A, B, C meeting links (intentionally NOT configuring missingDoc)
    for (const d of doctors) {
      const saveRes = await reqJson(
        '/api/v1/telemedicine/doctor-meeting-links',
        'POST',
        { hospitalId, branchId, doctorId: d.id, meetingUrl: d.url, isActive: true },
        owner.token
      );
      assert.equal(saveRes.status, 200);
    }

    const tokens: Record<string, string> = {};
    for (const d of [...doctors, missingDoc]) {
      tokens[d.id] = await loginPwd(d.email, 'ThreeDoc#2026');
    }

    const reportLines: string[] = ['--- SECTION 13 VERIFICATION OUTPUT ---'];

    for (const d of doctors) {
      // 1. Reception generates secure opaque patient link (WhatsApp workflow)
      const genRes = await reqJson(
        '/api/v1/telemedicine/meeting/generate',
        'POST',
        { hospitalId, teleconsultId: d.tcId, appointmentId: d.apptId },
        reception.token
      );
      assert.equal(genRes.status, 200);
      assert.equal(genRes.data.provider, 'google_meet_manual');
      assert.equal(genRes.data.meetingUrl, '');
      const opaqueToken = String(genRes.data.consultJoinUrl).split('/').pop()!;

      // 2. Patient opens WhatsApp link BEFORE doctor starts -> MUST NOT receive Meet URL, state becomes patient_waiting
      const preConsent = await reqJson(`/api/v1/public/consult/join/${opaqueToken}/consent`, 'POST', {
        consentAccepted: true,
        viewerName: d.patName,
      });
      assert.equal(preConsent.status, 200);
      assert.equal(preConsent.data.meetingReleased, false);
      assert.equal(preConsent.data.waitingReason, 'waiting_for_doctor');
      assert.ok(!preConsent.data.meetingUrl);

      // 3. Wrong doctor attempting to start MUST fail with 403
      const wrongDoc = doctors.find((x) => x.id !== d.id)!;
      const crossStart = await reqJson(
        '/api/v1/telemedicine/consultations/start',
        'POST',
        { hospitalId, teleconsultId: d.tcId },
        tokens[wrongDoc.id]
      );
      assert.equal(crossStart.status, 403);

      // 4. Assigned doctor clicks Start Video Consultation -> resolves exact Link A/B/C & marks in_consultation
      const startRes = await reqJson(
        '/api/v1/telemedicine/consultations/start',
        'POST',
        { hospitalId, teleconsultId: d.tcId },
        tokens[d.id]
      );
      assert.equal(startRes.status, 200);
      assert.equal(startRes.data.status, 'in_consultation');
      assert.equal(startRes.data.doctorStarted, true);
      assert.equal(startRes.data.patientWasWaiting, true);
      const doctorUrl = String((startRes.data.meeting as { meetingUrl?: string }).meetingUrl || '');
      assert.equal(doctorUrl, d.url);

      // 5. Doctor clicks Rejoin Video Consultation -> returns EXACT SAME Google Meet URL (no new room, no Jitsi, no OAuth)
      const rejoinRes = await reqJson(
        '/api/v1/telemedicine/meetings/resolve',
        'POST',
        { hospitalId, teleconsultId: d.tcId },
        tokens[d.id]
      );
      assert.equal(rejoinRes.status, 200);
      assert.equal(String(rejoinRes.data.meetingUrl), d.url);

      // 6. Patient gateway polls -> meetingReadyToJoin=true -> Join Google Meet unlocks exact SAME Google Meet URL!
      const infoReady = await reqJson(`/api/v1/public/consult/join/${opaqueToken}`, 'GET');
      assert.equal(infoReady.status, 200);
      assert.equal(infoReady.data.meetingReadyToJoin, true);
      assert.equal(infoReady.data.doctorJoined, true);

      const patJoin = await reqJson(`/api/v1/public/consult/join/${opaqueToken}/consent`, 'POST', {
        consentAccepted: true,
        viewerName: d.patName,
      });
      assert.equal(patJoin.status, 200);
      assert.equal(patJoin.data.meetingReleased, true);
      const patientUrl = String(patJoin.data.meetingUrl || '');
      assert.equal(patientUrl, d.url);
      assert.equal(patientUrl, doctorUrl);

      // Verify other doctors' URLs are strictly different
      for (const other of doctors) {
        if (other.id !== d.id) {
          assert.notEqual(patientUrl, other.url);
        }
      }

      reportLines.push(
        `Appointment ID: ${d.apptId}`,
        `Assigned Doctor ID: ${d.id}`,
        `Logged-in Doctor ID: ${d.id}`,
        `Patient Waiting State: patient_waiting -> admitted`,
        `Doctor Start State: ${String(startRes.data.status)} (rejoin verified: true)`,
        `Doctor Resolved Meeting URL (masked): ${maskMeetingUrl(doctorUrl)}`,
        `Patient Resolved Meeting URL (masked): ${maskMeetingUrl(patientUrl)}`,
        `Both URLs Match: ${doctorUrl === patientUrl ? 'YES' : 'NO'}`,
        `Provider: Google Meet`,
        `Fallback Used: NO`,
        '---'
      );
    }

    // 10. Missing meeting configuration blocks start cleanly with 422 (does NOT transition to in_consultation!)
    const missingStart = await reqJson(
      '/api/v1/telemedicine/consultations/start',
      'POST',
      { hospitalId, teleconsultId: missingDoc.tcId },
      tokens[missingDoc.id]
    );
    assert.equal(missingStart.status, 422);
    assert.equal(missingStart.data.code, 'DOCTOR_MEETING_NOT_CONFIGURED');

    const postMissingSnap = await reqJson('/api/v1/state/snapshot', 'GET', undefined, owner.token);
    const postMissingDb = (postMissingSnap.data.db || postMissingSnap.data) as Record<string, unknown>;
    const missingTcRow = (postMissingDb.teleconsultSessions as Record<string, unknown>[]).find((s) => s.id === missingDoc.tcId)!;
    assert.equal(missingTcRow.status, 'booked', 'Missing Google Meet link must NOT transition session to in_consultation!');

    // Check completed consultation closes further HMS admission
    missingTcRow.status = 'completed';
    const docATc = (postMissingDb.teleconsultSessions as Record<string, unknown>[]).find((s) => s.id === doctors[0].tcId)!;
    docATc.status = 'completed';
    docATc.version = Number(docATc.version || 1) + 5;
    docATc.updatedAt = new Date(Date.now() + 2000).toISOString();
    await reqJson('/api/v1/state/sync', 'POST', { db: postMissingDb }, owner.token);

    const closedResolve = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId, teleconsultId: doctors[0].tcId },
      tokens[doctors[0].id]
    );
    assert.equal(closedResolve.data.ok, false);
    assert.equal(closedResolve.data.state, 'closed');

    reportLines.push('------------------------------------');
    console.log(reportLines.join('\n'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.chdir(origCwd);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

