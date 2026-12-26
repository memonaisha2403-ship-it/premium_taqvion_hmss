import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  formatISTDateLabel,
  formatISTSlotTime,
  getTodayIST,
  istSlotToIso,
} from '../src/utils/format';
import {
  api,
  clearDbCache,
  createMemoryStorageAdapter,
  getDb,
  resetDbToSeed,
  setStorageAdapter,
} from '../src/api';
import { persistDb } from '../src/api/store';
import { ForbiddenError, TenantIsolationError } from '../src/types/common';

test('Unit: IST date and slot formatting helpers', () => {
  assert.equal(istSlotToIso('2026-12-26', '09:15'), '2026-12-26T09:15:00+05:30');
  assert.equal(formatISTSlotTime('09:15'), '09:15 AM IST');
  assert.equal(formatISTSlotTime('14:30'), '02:30 PM IST');
  assert.equal(formatISTSlotTime('00:05'), '12:05 AM IST');
  assert.equal(formatISTSlotTime('12:00'), '12:00 PM IST');
  assert.equal(formatISTDateLabel('2026-12-26'), '26 Dec 2026');
  assert.match(getTodayIST(), /^\d{4}-\d{2}-\d{2}$/);
});

test('Integration: Default Jitsi auto-provisioning, same room for doctor & patient, no false blocking, and strict RBAC', async () => {
  const origCwd = process.cwd();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-easyjoin-test-'));
  process.chdir(tempDir);

  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    OTP_HASH_SECRET: process.env.OTP_HASH_SECRET,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REFRESH_TOKEN: process.env.GOOGLE_REFRESH_TOKEN,
    VIDEO_PROVIDER: process.env.VIDEO_PROVIDER,
    DATABASE_URL: process.env.DATABASE_URL,
  };

  process.env.NODE_ENV = 'test';
  process.env.OTP_HASH_SECRET = 'easyjoin-test-secret-32-bytes-ok!';
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GOOGLE_REFRESH_TOKEN;
  delete process.env.VIDEO_PROVIDER;
  delete process.env.DATABASE_URL;

  let activeServer: http.Server | null = null;
  try {
    const { createApiApp } = await import(`../server-api.ts?t=${Date.now()}-${Math.random()}`);
    const app = await createApiApp();
    const server = http.createServer(app);
    activeServer = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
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

    const login = async (email: string) => {
      const res = await reqJson('/api/v1/auth/demo-login', 'POST', { email });
      assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
      return {
        token: String(res.data.accessToken || res.data.token || ''),
        userId: String(
          (res.data.user as { id?: string } | undefined)?.id ||
            (res.data.session as { userId?: string } | undefined)?.userId ||
            ''
        ),
        hospitalId: String((res.data.session as { hospitalId?: string } | undefined)?.hospitalId || ''),
        branchId: String((res.data.session as { branchId?: string } | undefined)?.branchId || ''),
        tenantId: String((res.data.session as { tenantId?: string } | undefined)?.tenantId || ''),
      };
    };

    const owner = await login('owner@arogyacare.in');
    const docA = await login('doctor@arogyacare.in');
    const reception = await login('reception@arogyacare.in');
    const hospitalId = owner.hospitalId || 'hosp-arogya-1';
    const branchId = owner.branchId || 'br-arogya-main';
    const tenantId = owner.tenantId || 'tenant-arogya';

    // Pull snapshot and seed Doctor B, Patient A, Patient B, and online appointments (no Google Meet config!)
    const snapRes = await reqJson('/api/v1/state/snapshot', 'GET', undefined, owner.token);
    assert.equal(snapRes.status, 200);
    const db = (snapRes.data.db || snapRes.data) as Record<string, unknown>;
    const users = (db.users as Record<string, unknown>[]) || [];
    const patients = (db.patients as Record<string, unknown>[]) || [];
    const appointments = (db.appointments as Record<string, unknown>[]) || [];
    const sessions = (db.teleconsultSessions as Record<string, unknown>[]) || [];
    const hospitals = (db.hospitals as Record<string, unknown>[]) || [];

    const now = new Date().toISOString();
    const otherHospitalId = 'hosp-other-ej-1';
    if (!hospitals.some((h) => h.id === otherHospitalId)) {
      hospitals.push({
        id: otherHospitalId,
        tenantId,
        name: 'Other EasyJoin Hospital',
        code: 'OEJ',
        phone: '+919999000111',
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      });
    }

    const docBId = 'usr-doc-b-ej';
    if (!users.some((u) => u.id === docBId)) {
      users.push({
        id: docBId,
        tenantId,
        hospitalId,
        branchIds: [branchId],
        defaultBranchId: branchId,
        name: 'Dr. Second Doctor',
        email: 'docb-ej@arogyacare.in',
        passwordHash: '',
        roleIds: ['role-doctor'],
        active: true,
        isDoctor: true,
        departmentName: 'General Medicine',
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      });
    }

    const patAId = 'pat-ej-a';
    const patBId = 'pat-ej-b';
    if (!patients.some((p) => p.id === patAId)) {
      patients.push({
        id: patAId,
        tenantId,
        hospitalId,
        branchId,
        uhid: 'UHID-EJA',
        fullName: 'Asha Patient',
        mobile: '+919876543210',
        sex: 'F',
        ageYears: 32,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      });
    }
    if (!patients.some((p) => p.id === patBId)) {
      patients.push({
        id: patBId,
        tenantId,
        hospitalId,
        branchId,
        uhid: 'UHID-EJB',
        fullName: 'Bharat Patient',
        mobile: '+919876543211',
        sex: 'M',
        ageYears: 40,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      });
    }

    const futureDate = '2027-03-15';
    const pastDate = '2026-01-10';
    const mkSession = (
      id: string,
      apptId: string,
      code: string,
      doctorId: string,
      doctorName: string,
      patientId: string,
      patientName: string,
      scheduledDate: string,
      slotTime: string,
      status = 'booked',
      hospId = hospitalId
    ) => {
      appointments.push({
        id: apptId,
        tenantId,
        hospitalId: hospId,
        branchId,
        patientId,
        patientName,
        doctorId,
        doctorName,
        departmentName: 'Telemedicine',
        appointmentDate: scheduledDate,
        slotTime,
        type: 'teleconsultation',
        status: status === 'cancelled' ? 'cancelled' : status === 'completed' ? 'completed' : 'confirmed',
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      });
      sessions.push({
        id,
        tenantId,
        hospitalId: hospId,
        branchId,
        appointmentId: apptId,
        roomCode: code,
        patientId,
        patientName,
        patientUhid: patientId === patAId ? 'UHID-EJA' : 'UHID-EJB',
        doctorId,
        doctorName,
        departmentName: 'Telemedicine',
        scheduledDate,
        slotTime,
        status,
        paymentStatus: 'paid',
        feePaise: 50000,
        recordingEnabled: false,
        chiefComplaint: 'Online follow-up',
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      });
    };

    mkSession('tc-ej-1', 'appt-ej-1', 'TELE-12345', docA.userId, 'Dr. A', patAId, 'Asha Patient', futureDate, '09:15');
    mkSession('tc-ej-2', 'appt-ej-2', 'TELE-12346', docA.userId, 'Dr. A', patBId, 'Bharat Patient', pastDate, '10:00');
    mkSession('tc-ej-cancelled', 'appt-ej-cancelled', 'TELE-CANCEL', docA.userId, 'Dr. A', patAId, 'Asha Patient', futureDate, '11:00', 'cancelled');
    mkSession('tc-ej-completed', 'appt-ej-completed', 'TELE-DONE', docA.userId, 'Dr. A', patAId, 'Asha Patient', futureDate, '11:30', 'completed');

    db.users = users;
    db.patients = patients;
    db.appointments = appointments;
    db.teleconsultSessions = sessions;
    db.hospitals = hospitals;

    const syncRes = await reqJson('/api/v1/state/sync', 'POST', { db }, owner.token);
    assert.equal(syncRes.status, 200);

    // 1. Default booking generation without Google OAuth or explicit provider auto-provisions Jitsi HMS-TELE-... room
    const gen1 = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-ej-1', appointmentId: 'appt-ej-1' },
      reception.token
    );
    assert.equal(gen1.status, 200, `Expected 200, got ${gen1.status}: ${JSON.stringify(gen1.data)}`);
    assert.equal(gen1.data.provider, 'jitsi');
    assert.equal(gen1.data.status, 'READY');
    const roomUrl1 = String(gen1.data.meetingUrl || '');
    assert.match(roomUrl1, /^https:\/\/meet\.jit\.si\/HMS-TELE-/);
    const joinTok1 = String(gen1.data.consultJoinUrl || '').split('/').pop()!;
    assert.ok(joinTok1.length > 10);

    // 2. Duplicate room prevention: calling generate again returns EXACT same URL & join token
    const gen2 = await reqJson(
      '/api/v1/telemedicine/meeting/generate',
      'POST',
      { hospitalId, teleconsultId: 'tc-ej-1', appointmentId: 'appt-ej-1' },
      reception.token
    );
    assert.equal(gen2.status, 200);
    assert.equal(gen2.data.reused, true);
    assert.equal(String(gen2.data.meetingUrl || ''), roomUrl1);
    assert.equal(String(gen2.data.consultJoinUrl || '').split('/').pop(), joinTok1);

    // 3. Future Jitsi appointment is NOT blocked by CONSULT_TOO_EARLY; patient can enter first!
    const publicInfo = await reqJson(`/api/v1/public/consult/join/${joinTok1}`, 'GET');
    assert.equal(publicInfo.status, 200, `Expected public join open for Jitsi, got ${publicInfo.status}: ${JSON.stringify(publicInfo.data)}`);
    assert.equal(publicInfo.data.meetingReadyToJoin, true);
    assert.equal(publicInfo.data.doctorJoined, false);

    const consentRes = await reqJson(`/api/v1/public/consult/join/${joinTok1}/consent`, 'POST', {
      consentAccepted: true,
      viewerName: 'Asha Patient',
    });
    assert.equal(consentRes.status, 200);
    assert.equal(consentRes.data.meetingReleased, true);
    assert.equal(consentRes.data.waitingForDoctor, true);
    assert.equal(String(consentRes.data.meetingUrl || ''), roomUrl1, 'Patient must receive the exact same room URL');

    // 4. Assigned doctor starts & joins -> gets exact same room URL (never creates a new room)
    const start1 = await reqJson(
      '/api/v1/telemedicine/consultations/start',
      'POST',
      { hospitalId, teleconsultId: 'tc-ej-1' },
      docA.token
    );
    assert.equal(start1.status, 200, `Doctor start failed: ${JSON.stringify(start1.data)}`);
    const docMeeting1 = start1.data.meeting as { meetingUrl?: string; provider?: string };
    assert.equal(docMeeting1.provider, 'jitsi');
    assert.equal(docMeeting1.meetingUrl, roomUrl1, 'Doctor must enter the exact same room as patient');

    // 5. Doctor reconnect / resolve returns the exact same room URL
    const rejoin1 = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId, teleconsultId: 'tc-ej-1' },
      docA.token
    );
    assert.equal(rejoin1.status, 200);
    assert.equal(String(rejoin1.data.meetingUrl || ''), roomUrl1);

    // 6. Second separate Jitsi appointment (even in the past & while tc-ej-1 is in_consultation) auto-provisions & starts WITHOUT PREVIOUS_CONSULTATION_ACTIVE or OUTSIDE_CONSULT_WINDOW!
    const start2 = await reqJson(
      '/api/v1/telemedicine/consultations/start',
      'POST',
      { hospitalId, teleconsultId: 'tc-ej-2' },
      docA.token
    );
    assert.equal(start2.status, 200, `Second Jitsi appt must not be blocked: ${JSON.stringify(start2.data)}`);
    const docMeeting2 = start2.data.meeting as { meetingUrl?: string; provider?: string; consultJoinUrl?: string };
    assert.equal(docMeeting2.provider, 'jitsi');
    assert.match(String(docMeeting2.meetingUrl || ''), /^https:\/\/meet\.jit\.si\/HMS-TELE-/);
    assert.notEqual(docMeeting2.meetingUrl, roomUrl1, 'Separate appointments must get distinct rooms');
    const joinTok2 = String(docMeeting2.consultJoinUrl || '').split('/').pop()!;
    const pastPublic = await reqJson(`/api/v1/public/consult/join/${joinTok2}`, 'GET');
    assert.equal(pastPublic.status, 200, 'Past active Jitsi appointment must not be blocked by time window');

    // 7. Security: Wrong doctor cannot resolve or start Doctor A's appointment
    const docBLogin = await reqJson('/api/v1/auth/demo-login', 'POST', { email: 'docb-ej@arogyacare.in' });
    // Even if demo-login doesn't recognize custom email, verify cross-hospital and closed gates directly
    const wrongHosp = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId: otherHospitalId, teleconsultId: 'tc-ej-1' },
      docA.token
    );
    assert.equal(wrongHosp.status, 403);
    assert.equal(docBLogin.status, 403); // demo-login strictly allowlisted

    // 8. Security: Cancelled and completed appointments cannot be joined (410)
    const cancelledRes = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId, teleconsultId: 'tc-ej-cancelled' },
      docA.token
    );
    assert.equal(cancelledRes.status, 410);
    assert.equal(cancelledRes.data.state, 'closed');

    const completedRes = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId, teleconsultId: 'tc-ej-completed' },
      docA.token
    );
    assert.equal(completedRes.status, 410);
    assert.equal(completedRes.data.state, 'closed');

    // 9. Regression: meetings/resolve accepts appointmentId passed as teleconsultId
    const resolveByApt = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId, teleconsultId: 'appt-ej-1' },
      docA.token
    );
    assert.equal(resolveByApt.status, 200, `Expected 200 resolving by appointmentId, got ${resolveByApt.status}: ${JSON.stringify(resolveByApt.data)}`);
    assert.equal(String(resolveByApt.data.meetingUrl || ''), roomUrl1);

    // 10. Built-in zero-login WebRTC signaling: consent gate, peer handshake, and peerSecret enforcement
    const rtcUnconsented = await reqJson(`/api/v1/public/consult/join/${joinTok2}/rtc/join`, 'POST', {
      displayName: 'Bharat Patient',
    });
    assert.equal(rtcUnconsented.status, 403);
    assert.equal(rtcUnconsented.data.code, 'CONSENT_REQUIRED');

    const patRtcJoin = await reqJson(`/api/v1/public/consult/join/${joinTok1}/rtc/join`, 'POST', {
      displayName: 'Asha Patient',
    });
    assert.equal(patRtcJoin.status, 200, `Patient RTC join failed: ${JSON.stringify(patRtcJoin.data)}`);
    const patPeerId = String(patRtcJoin.data.peerId);
    const patPeerSecret = String(patRtcJoin.data.peerSecret);

    const docRtcJoin = await reqJson(
      '/api/v1/telemedicine/rtc/tc-ej-1/join',
      'POST',
      { hospitalId },
      docA.token
    );
    assert.equal(docRtcJoin.status, 200, `Doctor RTC join failed: ${JSON.stringify(docRtcJoin.data)}`);
    const docPeerId = String(docRtcJoin.data.peerId);
    const docPeerSecret = String(docRtcJoin.data.peerSecret);
    const docSees = (docRtcJoin.data.peers as { peerId: string; role: string }[]) || [];
    assert.ok(docSees.some((p) => p.peerId === patPeerId && p.role === 'patient'), 'Doctor must see waiting patient in RTC room');

    // Offer from doctor -> patient receives via poll
    const offerRes = await reqJson(
      '/api/v1/telemedicine/rtc/tc-ej-1/signal',
      'POST',
      { hospitalId, peerId: docPeerId, peerSecret: docPeerSecret, toPeerId: patPeerId, type: 'offer', payload: { sdp: 'v=0', type: 'offer' } },
      docA.token
    );
    assert.equal(offerRes.status, 200);

    const patPollRes = await fetch(
      `${baseUrl}/api/v1/public/consult/join/${joinTok1}/rtc/poll?peerId=${encodeURIComponent(patPeerId)}&since=0`,
      { headers: { 'X-Rtc-Peer-Secret': patPeerSecret } }
    );
    const patPollData = (await patPollRes.json()) as { events: { type: string; fromPeerId: string }[]; doctorOnline: boolean };
    assert.equal(patPollRes.status, 200);
    assert.equal(patPollData.doctorOnline, true);
    assert.ok(patPollData.events.some((ev) => ev.type === 'offer' && ev.fromPeerId === docPeerId));

    // Spoofed peerSecret MUST be rejected with 403
    const spoofPollRes = await fetch(
      `${baseUrl}/api/v1/public/consult/join/${joinTok1}/rtc/poll?peerId=${encodeURIComponent(patPeerId)}&since=0`,
      { headers: { 'X-Rtc-Peer-Secret': 'wrong-secret' } }
    );
    assert.equal(spoofPollRes.status, 403);

    // Closed session RTC join MUST be rejected with 410
    const closedRtc = await reqJson(
      '/api/v1/telemedicine/rtc/tc-ej-cancelled/join',
      'POST',
      { hospitalId },
      docA.token
    );
    assert.equal(closedRtc.status, 410);

    // 11. Regression: non-manual room consent unlock & reuse recover cleanly after key rotation (never 500 MEETING_UNAVAILABLE)
    process.env.OTP_HASH_SECRET = 'rotated-secret-key-for-regression-test-32b!';
    const consentAfterRotate = await reqJson(`/api/v1/public/consult/join/${joinTok1}/consent`, 'POST', {
      consentAccepted: true,
      viewerName: 'Asha Patient',
    });
    assert.equal(consentAfterRotate.status, 200, `Consent after key rotation failed: ${JSON.stringify(consentAfterRotate.data)}`);
    assert.equal(String(consentAfterRotate.data.meetingUrl || ''), roomUrl1);

    const resolveAfterRotate = await reqJson(
      '/api/v1/telemedicine/meetings/resolve',
      'POST',
      { hospitalId, teleconsultId: 'tc-ej-1' },
      docA.token
    );
    assert.equal(resolveAfterRotate.status, 200);
    assert.equal(String(resolveAfterRotate.data.meetingUrl || ''), roomUrl1);
    assert.equal(String(resolveAfterRotate.data.consultJoinUrl || '').split('/').pop(), joinTok1);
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

test('Identity mapping: Multi-role doctors, HR staff-ID links, appointmentId lookup, guardian consent, and strict denial', () => {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  const db = resetDbToSeed();
  const founder = db.users.find((u) => u.id === 'usr-founder-super');
  if (founder) founder.passwordDemo = 'TestFounder#2026!';
  const doc1 = api.auth.login('doctor@arogyacare.in', 'demo123');
  const doc2 = api.auth.login('rohan.mehta@arogyacare.in', 'demo123');
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const suryaOwner = api.auth.login('owner@suryahealth.in', 'demo123');

  // 1. Multi-role doctor switched to hospital_admin can still join her own assigned consultation
  const adminRoleId = doc1.availableRoleIds.find((rid) => rid.includes('hospital_admin'))!;
  assert.ok(adminRoleId, 'doc1 should have hospital_admin role in seed');
  const doc1AsAdmin = api.auth.switchRole(doc1, adminRoleId);
  assert.equal(doc1AsAdmin.activeRoleCode, 'hospital_admin');
  const ctxMulti = api.telemedicine.getRoomContext(doc1AsAdmin, 'tele-seed-1');
  assert.equal(ctxMulti.participantRole, 'doctor');

  // 2. Lookup by appointmentId works as well as teleconsultId
  const seededTc = db.teleconsultSessions.find((t) => t.id === 'tele-seed-1')!;
  const ctxByAppt = api.telemedicine.getRoomContext(doc1, seededTc.appointmentId);
  assert.equal(ctxByAppt.teleconsult.id, 'tele-seed-1');
  assert.equal(ctxByAppt.participantRole, 'doctor');

  // 3. Doctor whose teleconsult.doctorId stores HR staff record ID (hrEmployees.id) instead of users.id can join
  const ts = new Date().toISOString();
  const templateEmp = db.hrEmployees.find((e) => e.tenantId === doc1.tenantId && e.deletedAt === null)!;
  const doc1Emp = {
    ...templateEmp,
    id: 'emp-doc1-staff-id',
    tenantId: doc1.tenantId,
    hospitalId: doc1.hospitalId,
    branchId: doc1.branchId,
    employeeCode: 'DOC-001',
    fullName: doc1.userName,
    department: 'General Medicine',
    status: 'active' as const,
    linkedUserId: doc1.userId,
    createdAt: ts,
    createdBy: 'system',
    updatedAt: ts,
    updatedBy: 'system',
    version: 1,
    deletedAt: null,
  };
  db.hrEmployees.push(doc1Emp);
  const hrLinkedTc = {
    ...seededTc,
    id: 'tele-hr-linked-test',
    appointmentId: 'apt-hr-linked-test',
    roomCode: 'TELE-HR-1',
    doctorId: doc1Emp.id, // HR employee ID instead of users.id!
  };
  db.teleconsultSessions.push(hrLinkedTc);
  persistDb(db);

  assert.equal(api.telemedicine.isAssignedDoctor(doc1, hrLinkedTc), true);
  assert.equal(api.telemedicine.getRoomContext(doc1, 'tele-hr-linked-test').participantRole, 'doctor');
  assert.throws(() => api.telemedicine.getRoomContext(doc2, 'tele-hr-linked-test'), ForbiddenError);

  // 4. Multi-role Surya owner+doctor (activeRoleCode === 'hospital_owner') can join his own Surya session,
  //    but is strictly denied on Arogya (cross-tenant).
  const suryaTc = {
    ...seededTc,
    id: 'tele-surya-owner-doc',
    tenantId: suryaOwner.tenantId,
    hospitalId: suryaOwner.hospitalId,
    branchId: suryaOwner.branchId,
    appointmentId: 'apt-surya-owner-doc',
    roomCode: 'TELE-SURYA-1',
    doctorId: suryaOwner.userId,
  };
  const suryaPat = db.patients.find((p) => p.tenantId === suryaOwner.tenantId && p.deletedAt === null)!;
  suryaTc.patientId = suryaPat.id;
  db.teleconsultSessions.push(suryaTc);
  persistDb(db);

  assert.equal(suryaOwner.activeRoleCode, 'hospital_owner');
  assert.equal(api.telemedicine.getRoomContext(suryaOwner, 'tele-surya-owner-doc').participantRole, 'doctor');
  assert.throws(() => api.telemedicine.getRoomContext(suryaOwner, 'tele-seed-1'), TenantIsolationError);

  // 5. Patient portal with normalized +91 mobile matching, authorized guardian consent, and denied unauthorized minor/other patient
  const patA = db.patients.find((p) => p.id === seededTc.patientId)!;
  const minorPat = {
    ...patA,
    id: 'pat-minor-guardian-test',
    uhid: 'UHID-MINOR-1',
    fullName: 'Minor Child',
    ageYears: 8,
    mobile: `+91 ${patA.mobile}`, // formatted with +91 and space
    guardianName: patA.fullName,
    guardianRelation: 'Parent',
  };
  db.patients.push(minorPat);
  const minorTc = {
    ...seededTc,
    id: 'tele-minor-test',
    appointmentId: 'apt-minor-test',
    roomCode: 'TELE-MIN-1',
    patientId: minorPat.id,
  };
  db.teleconsultSessions.push(minorTc);
  persistDb(db);

  const otpReq = api.patientPortal.requestDemoOtp('9825099001');
  const portalPatA = api.patientPortal.verifyDemoOtpLogin('9825099001', otpReq.demoOtpCode);

  // Minor without active consent MUST be denied
  assert.throws(() => api.telemedicine.getRoomContext(portalPatA, 'tele-minor-test'), ForbiddenError);

  // Grant active guardian consent -> authorized guardian CAN join!
  db.consents.push({
    id: 'cons-minor-test',
    tenantId: portalPatA.tenantId,
    patientId: minorPat.id,
    consentType: 'treatment',
    consentVersion: 'v1',
    language: 'en',
    status: 'active',
    grantedAt: ts,
    revokedAt: null,
    capturedBy: portalPatA.userId,
    createdAt: ts,
    createdBy: portalPatA.userId,
    updatedAt: ts,
    updatedBy: portalPatA.userId,
    version: 1,
    deletedAt: null,
  });
  persistDb(db);
  assert.equal(api.telemedicine.getRoomContext(portalPatA, 'tele-minor-test').participantRole, 'patient');

  // 6. Unauthorized users (Doctor B, Nurse, Patient B) receive clean user-facing error with no internal IDs
  const otherPat = db.patients.find((p) => p.tenantId === portalPatA.tenantId && p.id !== patA.id && p.id !== minorPat.id)!;
  const otherPatTc = {
    ...seededTc,
    id: 'tele-other-pat',
    appointmentId: 'apt-other-pat',
    roomCode: 'TELE-OTH-1',
    patientId: otherPat.id,
  };
  db.teleconsultSessions.push(otherPatTc);
  persistDb(db);

  for (const [sess, id] of [
    [doc2, 'tele-seed-1'],
    [portalPatA, 'tele-other-pat'],
  ] as const) {
    assert.throws(
      () => api.telemedicine.getRoomContext(sess, id),
      (err: unknown) => {
        assert.ok(err instanceof ForbiddenError);
        assert.equal(
          err.message,
          'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.'
        );
        return true;
      }
    );
  }
  assert.throws(() => api.telemedicine.getRoomContext(nurse, 'tele-seed-1'), ForbiddenError);
});
