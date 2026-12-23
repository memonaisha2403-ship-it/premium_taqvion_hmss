import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  clearDbCache,
  createMemoryStorageAdapter,
  getDb,
  resetDbToSeed,
  setStorageAdapter,
} from '../src/api';
import { createTelemedicineVideoProvider } from '../src/telemedicine';
import { ForbiddenError, StateTransitionError, TenantIsolationError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  const db = resetDbToSeed();
  const founder = db.users.find((u) => u.id === 'usr-founder-super');
  if (founder) founder.passwordDemo = 'TestFounder#2026!';
  return db;
}

function nextWeekdayDate(targetDayNum: number): string {
  // targetDayNum: 1=Mon..6=Sat
  const d = new Date();
  d.setDate(d.getDate() + 1);
  while (d.getDay() !== targetDayNum) {
    d.setDate(d.getDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

function loginPortalPatient(mobile = '9825099001') {
  const req = api.patientPortal.requestDemoOtp(mobile);
  return api.patientPortal.verifyDemoOtpLogin(mobile, req.demoOtpCode);
}

test('Step 9B.1: Booking from Portal & Reception, single idempotent Charge, pre-visit payment & consent gates', () => {
  setupFreshDb();
  const portalSession = loginPortalPatient('9825099001');
  const recSession = api.auth.login('reception@arogyacare.in', 'demo123');
  const monday = nextWeekdayDate(1); // Dr. Kavita works Mon-Sat 12:00..13:30

  const slots = api.telemedicine.getAvailableSlots(portalSession, 'usr-arogya-doc1', monday);
  assert.ok(slots.length >= 4);
  const firstSlot = slots.find((s) => s.available)!;

  // Book from Patient Portal
  const tcPortal = api.telemedicine.bookTeleconsultation(portalSession, {
    patientId: 'pat-arogya-1',
    doctorId: 'usr-arogya-doc1',
    scheduledDate: monday,
    slotTime: firstSlot.time,
    chiefComplaint: 'Video BP & glucose follow-up',
  });
  assert.equal(tcPortal.appointmentType, 'teleconsultation');
  assert.equal(tcPortal.status, 'booked');
  assert.equal(tcPortal.paymentStatus, 'pending');
  assert.equal(tcPortal.recordingEnabled, false);

  const db = getDb();
  const matchingCharges = db.charges.filter(
    (c) => c.sourceRef === `teleconsult:${tcPortal.id}:fee` && c.deletedAt === null
  );
  assert.equal(matchingCharges.length, 1);

  // Double-booking same slot fails
  assert.throws(
    () =>
      api.telemedicine.bookTeleconsultation(recSession, {
        patientId: 'pat-arogya-2',
        doctorId: 'usr-arogya-doc1',
        scheduledDate: monday,
        slotTime: firstSlot.time,
        chiefComplaint: 'Double book test',
      }),
    ValidationError
  );

  // Reception books second slot for another patient
  const secondSlot = api.telemedicine.getAvailableSlots(recSession, 'usr-arogya-doc1', monday).find((s) => s.available)!;
  const tcRec = api.telemedicine.bookTeleconsultation(recSession, {
    patientId: 'pat-arogya-2',
    doctorId: 'usr-arogya-doc1',
    scheduledDate: monday,
    slotTime: secondSlot.time,
    chiefComplaint: 'Routine tele-review',
  });
  assert.equal(tcRec.bookingSource, 'reception');

  // Cannot join waiting room before paying pre-visit fee
  api.telemedicine.capturePreConsultConsent(portalSession, tcPortal.id, {
    language: 'hi',
    accepted: true,
  });
  assert.throws(() => api.telemedicine.joinWaitingRoom(portalSession, tcPortal.id), ValidationError);

  // Collect pre-visit UPI payment, then waiting room join succeeds
  const paid = api.telemedicine.collectPreVisitPayment(portalSession, tcPortal.id, {
    mode: 'upi',
    reference: 'UPI-TEST-9901',
  });
  assert.equal(paid.paymentStatus, 'paid');

  const waiting = api.telemedicine.joinWaitingRoom(portalSession, tcPortal.id);
  assert.equal(waiting.status, 'patient_waiting');
  assert.equal(waiting.preConsultConsent?.language, 'hi');
  assert.ok(waiting.preConsultConsent?.version);
});

test('Step 9B.2: Strict participant isolation, identity check, status transitions & Doctor Ready alert', () => {
  setupFreshDb();
  const portalSession = loginPortalPatient('9825099001');
  const doc1 = api.auth.login('doctor@arogyacare.in', 'demo123');
  const doc2 = api.auth.login('rohan.mehta@arogyacare.in', 'demo123');
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const suryaOwner = api.auth.login('owner@suryahealth.in', 'demo123');

  // Seeded paid session 'tele-seed-1' belongs to pat-arogya-1 & usr-arogya-doc1
  assert.throws(() => api.telemedicine.getRoomContext(doc2, 'tele-seed-1'), ForbiddenError);
  assert.throws(() => api.telemedicine.getRoomContext(nurse, 'tele-seed-1'), ForbiddenError);
  assert.throws(() => api.telemedicine.getRoomContext(suryaOwner, 'tele-seed-1'), TenantIsolationError);

  // Assigned doctor sends Doctor is Ready alert
  const readyNotif = api.telemedicine.sendDoctorReadyAlert(doc1, 'tele-seed-1');
  assert.equal(readyNotif.kind, 'doctor_ready');

  // Patient signs consent & enters waiting room
  api.telemedicine.capturePreConsultConsent(portalSession, 'tele-seed-1', {
    language: 'gu',
    accepted: true,
  });
  api.telemedicine.joinWaitingRoom(portalSession, 'tele-seed-1');

  // Wrong identity fails
  assert.throws(
    () =>
      api.telemedicine.confirmPatientIdentityAndStart(doc1, 'tele-seed-1', {
        confirmedName: 'Wrong Name',
        confirmedAgeYears: 99,
        confirmedUhid: 'BAD-UHID',
      }),
    ValidationError
  );

  // Correct identity transitions patient_waiting -> in_consultation
  const started = api.telemedicine.confirmPatientIdentityAndStart(doc1, 'tele-seed-1', {
    confirmedName: 'Aarav Vyas',
    confirmedAgeYears: 61,
    confirmedUhid: 'AHM/2026-27/00001',
  });
  assert.equal(started.status, 'in_consultation');
  assert.equal(started.identityCheck?.confirmedUhid, 'AHM/2026-27/00001');

  // Complete session and verify terminal transition blocks re-start
  const done = api.telemedicine.completeOrCloseSession(doc1, 'tele-seed-1', {
    outcome: 'completed',
    reasonOrNotes: 'Completed video review cleanly',
    overrideDurationMinutes: 14,
  });
  assert.equal(done.status, 'completed');
  assert.equal(done.durationMinutes, 14);
  assert.throws(
    () =>
      api.telemedicine.completeOrCloseSession(doc1, 'tele-seed-1', {
        outcome: 'no_show',
      }),
    StateTransitionError
  );
});

test('Step 9B.3: Recording OFF by default, dual-consent gate (tenant + patient), zero video media in DB', async () => {
  setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const doc1 = api.auth.login('doctor@arogyacare.in', 'demo123');
  const portalSession = loginPortalPatient('9825099001');

  // 1. Both tenant setting and patient consent are OFF by default
  assert.throws(() => api.telemedicine.toggleRecording(doc1, 'tele-seed-1', true), ForbiddenError);

  // 2. Grant patient recording consent ONLY -> still blocked because tenant setting is OFF
  api.telemedicine.setPatientRecordingConsent(portalSession, 'tele-seed-1', true);
  assert.throws(() => api.telemedicine.toggleRecording(doc1, 'tele-seed-1', true), ForbiddenError);

  // 3. Enable tenant policy setting, but revoke patient consent -> still blocked
  api.telemedicine.updatePolicySettings(admin, { recordingAllowedByTenant: true });
  api.telemedicine.setPatientRecordingConsent(portalSession, 'tele-seed-1', false);
  assert.throws(() => api.telemedicine.toggleRecording(doc1, 'tele-seed-1', true), ForbiddenError);

  // 4. Both tenant setting ON + patient consent GRANTED -> recording starts
  api.telemedicine.setPatientRecordingConsent(portalSession, 'tele-seed-1', true);
  const recOn = api.telemedicine.toggleRecording(doc1, 'tele-seed-1', true);
  assert.equal(recOn.recordingEnabled, true);

  // 5. Patient revokes consent -> recording turns OFF automatically
  const revoked = api.telemedicine.setPatientRecordingConsent(portalSession, 'tele-seed-1', false);
  assert.equal(revoked.recordingEnabled, false);

  // 6. Reject any video/audio mime type from being saved in HMS database
  assert.throws(
    () =>
      api.telemedicine.shareFileMetadata(portalSession, 'tele-seed-1', {
        kind: 'document',
        title: 'call_recording.webm',
        mimeType: 'video/webm',
        summary: 'Should fail',
      }),
    ValidationError
  );

  // 7. Verify MockWebRtcVideoProvider stays cleanly abstracted & labels mock room
  const provider = createTelemedicineVideoProvider();
  assert.equal(provider.getProviderInfo().isMockRoom, true);
  const st = await provider.connectRoom({
    roomCode: 'TELE-TEST',
    teleconsultId: 'tele-seed-1',
    participantRole: 'doctor',
    participantName: 'Dr. Kavita Deshmukh',
  });
  assert.equal(st.connected, true);
  assert.equal(provider.setAudioMuted(true).audioMuted, true);
  assert.equal(provider.setCameraOff(true).cameraOff, true);
  assert.equal((await provider.disconnectRoom()).connected, false);
});

test('Step 9B.4: Chat, report share, post-call SOAP & immutable Rx in Portal, UNVERIFIED policy, no-show & reports', () => {
  setupFreshDb();
  const doc1 = api.auth.login('doctor@arogyacare.in', 'demo123');
  const portalSession = loginPortalPatient('9825099001');

  // Chat + Image Share
  const chat = api.telemedicine.sendChatMessage(portalSession, 'tele-seed-1', 'Sharing my latest glucometer reading 118 mg/dL');
  assert.equal(chat.senderRole, 'patient');
  const shared = api.telemedicine.shareFileMetadata(portalSession, 'tele-seed-1', {
    kind: 'image',
    title: 'Glucometer_display.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 180220,
    summary: 'Fasting reading 118 mg/dL',
  });
  assert.equal(shared.kind, 'image');

  // Clinical encounter & signed Rx from Telemedicine room (reusing Step 3 emrApi + rxApi)
  const enc = api.telemedicine.ensureTeleconsultEncounter(doc1, 'tele-seed-1');
  api.emr.saveEncounter(doc1, enc.id, {
    specialtyCode: enc.specialtyCode,
    subjective: 'Video teleconsultation for fasting sugar check',
    historyOfPresentIllness: 'No hypoglycaemia episodes.',
    pastMedicalHistory: 'Type 2 DM',
    objective: 'Alert, conversational over video.',
    examinationFindings: 'No distress visible on video.',
    specialtyFields: {},
    assessment: 'Well-controlled Type 2 DM',
    plan: 'Continue Metformin 500 BD',
    icd10Diagnoses: [{ code: 'E11.9', title: 'Type 2 diabetes mellitus without complications', isPrimary: true }],
    proceduresPerformed: [],
  });

  // Check UNVERIFIED policy rules & restricted drug schedule detection
  const ws = api.telemedicine.getWorkspaceData(doc1);
  assert.ok(ws.policy.legalDisclaimer.includes('NMC Telemedicine Practice Guidelines'));
  assert.ok(ws.policy.rules.every((r) => r.isUnverified === true));

  const restrictedCheck = api.telemedicine.evaluateTeleconsultRxPolicy(doc1, [
    { drugId: 'x1', genericName: 'Morphine Sulfate', brandName: 'Morphitrol', drugClass: 'Opioid Narcotic' },
  ]);
  assert.equal(restrictedCheck.restrictedMatches.length, 1);
  assert.equal(restrictedCheck.restrictedMatches[0].scheduleClass, 'X_Narcotic');

  const draftRx = api.rx.saveDraft(doc1, {
    encounterId: enc.id,
    generalAdvice: 'Monitor fasting sugar weekly.',
    printLanguage: 'en',
    items: [
      {
        id: 'tele-rx-1',
        drugId: 'drg-29',
        genericName: 'Metformin',
        brandName: 'Glycomet SR 500',
        drugClass: 'Biguanide Antidiabetic',
        allergyGroup: 'biguanide',
        dose: '1 tab',
        frequency: 'BD',
        durationDays: 30,
        route: 'Oral',
        timingInstruction: 'After meals',
      },
    ],
  });
  const signedRx = api.rx.signPrescription(doc1, draftRx.id, {});
  api.telemedicine.linkSignedPrescription(doc1, 'tele-seed-1', signedRx.id);

  // Confirm signed Rx is immutable and visible in Patient Portal
  assert.throws(
    () =>
      api.rx.saveDraft(doc1, {
        rxId: signedRx.id,
        encounterId: enc.id,
        generalAdvice: 'Tamper attempt',
        printLanguage: 'en',
        items: signedRx.items,
      }),
    ForbiddenError
  );
  const portalDash = api.patientPortal.getPortalDashboard(portalSession, 'pat-arogya-1');
  assert.ok(portalDash.signedPrescriptions.some((p) => p.id === signedRx.id));

  // Book a fresh session & mark no_show -> creates missed_call notification & updates report metrics
  const tuesday = nextWeekdayDate(2);
  const slotTue = api.telemedicine.getAvailableSlots(portalSession, 'usr-arogya-doc1', tuesday)[0];
  const tcNoShow = api.telemedicine.bookTeleconsultation(portalSession, {
    patientId: 'pat-arogya-1',
    doctorId: 'usr-arogya-doc1',
    scheduledDate: tuesday,
    slotTime: slotTue.time,
    chiefComplaint: 'No show test visit',
  });
  api.telemedicine.completeOrCloseSession(doc1, tcNoShow.id, {
    outcome: 'no_show',
    reasonOrNotes: 'Patient did not join within 15 minutes',
  });

  const postWs = api.telemedicine.getWorkspaceData(doc1);
  assert.ok(postWs.notifications.some((n) => n.teleconsultId === tcNoShow.id && n.kind === 'missed_call'));
  assert.ok(postWs.reports.noShowCount >= 1);
  assert.ok(postWs.reports.noShowRatePercent > 0);
  assert.ok(postWs.reports.avgDurationMinutes > 0);

  // Verify audit trail recorded telemedicine actions
  const db = getDb();
  const teleAudits = db.auditEvents.filter((a) => a.resource === 'telemedicine');
  assert.ok(teleAudits.length >= 4);
});

test('Step 9B.5: New Doctor -> Add Teleconsult Schedule -> Reception book -> Consult -> Edit/Pause/Activate/Delete & isolation', () => {
  setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const rec = api.auth.login('reception@arogyacare.in', 'demo123');
  const superAdmin = api.auth.login('taqvion91@gmail.com', 'TestFounder#2026!');
  const suryaOwner = api.auth.login('owner@suryahealth.in', 'demo123');
  const portalSession = loginPortalPatient('9825099001');

  const initialWs = api.telemedicine.getWorkspaceData(admin);
  const initialCount = initialWs.allSchedules.length;

  // Create a brand new Doctor account via Users & Role Matrix API
  const newDoctor = api.admin.createUser(admin, {
    fullName: 'Dr. Meera Joshi',
    email: 'meera.joshi@arogyacare.in',
    mobile: '9825088776',
    designation: 'Consultant Dermatologist',
    departmentName: 'General Medicine',
    hospitalId: 'hosp-arogya-1',
    branchId: 'br-ahm',
    allowedBranchIds: ['br-ahm'],
    roleIds: ['role-ten-arogya-doctor'],
    initialPassword: 'DocPass2026!',
  });

  // 1. Newly created Doctor AND existing Resident Doctor appear in eligible doctors; Nurse does not
  const eligible = api.telemedicine.getEligibleDoctors(admin);
  const newDocOption = eligible.find((d) => d.doctorId === newDoctor.id);
  assert.ok(newDocOption, 'New doctor must appear in getEligibleDoctors');
  assert.equal(newDocOption.roleLabel, 'Doctor');
  assert.equal(newDocOption.hasSchedule, false);
  assert.equal(newDocOption.branchId, 'br-ahm');
  assert.equal(newDocOption.hospitalId, 'hosp-arogya-1');
  assert.ok(eligible.some((d) => d.roleCodes.includes('resident')), 'Resident doctor must appear in getEligibleDoctors');
  assert.ok(!eligible.some((d) => d.email === 'nurse@arogyacare.in'), 'Nurse must not appear in getEligibleDoctors');

  // Non-doctor cannot be scheduled; Reception cannot create schedules
  assert.throws(
    () =>
      api.telemedicine.upsertSchedule(admin, {
        doctorId: 'usr-arogya-nurse',
        workingDays: ['Mon'],
        sessions: [{ label: 'Invalid', startTime: '10:00', endTime: '11:00' }],
        slotLengthMinutes: 15,
        maxSlotsPerSession: 4,
        feePaise: 50000,
        isActive: true,
      }),
    ValidationError
  );
  assert.throws(
    () =>
      api.telemedicine.upsertSchedule(rec, {
        doctorId: newDoctor.id,
        workingDays: ['Mon'],
        sessions: [{ label: 'Unauthorized', startTime: '10:00', endTime: '11:00' }],
        slotLengthMinutes: 15,
        maxSlotsPerSession: 4,
        feePaise: 50000,
        isActive: true,
      }),
    ForbiddenError
  );

  // 2. Add Teleconsult Schedule for the newly created Doctor with custom fee ₹850
  const monday = nextWeekdayDate(1);
  const createdSch = api.telemedicine.upsertSchedule(admin, {
    doctorId: newDoctor.id,
    branchId: 'br-ahm',
    workingDays: ['Mon', 'Wed', 'Fri'],
    sessions: [{ label: 'Derm Video Clinic', startTime: '10:00', endTime: '12:00' }],
    slotLengthMinutes: 20,
    maxSlotsPerSession: 4,
    feePaise: 85000, // ₹850 custom fee
    isActive: true,
  });
  assert.equal(createdSch.doctorName, 'Dr. Meera Joshi');
  assert.equal(createdSch.feePaise, 85000);
  assert.equal(createdSch.branchId, 'br-ahm');

  // Duplicate schedule in same branch is blocked
  assert.throws(
    () =>
      api.telemedicine.upsertSchedule(admin, {
        doctorId: newDoctor.id,
        branchId: 'br-ahm',
        workingDays: ['Tue'],
        sessions: [{ label: 'Dup Clinic', startTime: '11:00', endTime: '12:00' }],
        slotLengthMinutes: 15,
        maxSlotsPerSession: 4,
        feePaise: 60000,
        isActive: true,
      }),
    ValidationError
  );

  // 3. Verify schedule count increased & Reception sees the new doctor
  const afterAddWs = api.telemedicine.getWorkspaceData(rec);
  assert.equal(afterAddWs.allSchedules.length, initialCount + 1);
  assert.ok(afterAddWs.schedules.some((s) => s.doctorId === newDoctor.id));

  // Tenant isolation: Surya Health cannot see ArogyaCare's new doctor or schedule
  assert.ok(!api.telemedicine.getEligibleDoctors(suryaOwner).some((d) => d.doctorId === newDoctor.id));
  assert.throws(() => api.telemedicine.setScheduleActive(suryaOwner, createdSch.id, false), TenantIsolationError);
  assert.throws(() => api.telemedicine.deleteSchedule(suryaOwner, createdSch.id), TenantIsolationError);

  // Super Admin scoped to ArogyaCare (even with telemedicine.view) only sees ArogyaCare schedules (no Surya leak)
  const superScopedArogya = {
    ...superAdmin,
    tenantId: 'ten-arogya',
    hospitalId: 'hosp-arogya-1',
    branchId: 'br-ahm',
    permissions: [...superAdmin.permissions, 'telemedicine.view' as const],
  };
  const superWs = api.telemedicine.getWorkspaceData(superScopedArogya);
  assert.ok(superWs.allSchedules.every((s) => s.tenantId === 'ten-arogya'));

  // 4. Reception selects date -> slots generated (max 4, 20m each) -> book patient -> custom fee preserved
  const availSlots = api.telemedicine.getAvailableSlots(rec, newDoctor.id, monday);
  assert.equal(availSlots.length, 4);
  assert.equal(availSlots[0].time, '10:00');
  assert.equal(availSlots[1].time, '10:20');

  const booked = api.telemedicine.bookTeleconsultation(rec, {
    patientId: 'pat-arogya-1',
    doctorId: newDoctor.id,
    scheduledDate: monday,
    slotTime: availSlots[0].time,
    chiefComplaint: 'Video skin rash consultation',
  });
  assert.equal(booked.doctorId, newDoctor.id);
  assert.equal(booked.feePaise, 85000, 'Custom schedule fee must not be overridden by default tariff');

  // Double-booking the same slot is prevented
  assert.throws(
    () =>
      api.telemedicine.bookTeleconsultation(rec, {
        patientId: 'pat-arogya-2',
        doctorId: newDoctor.id,
        scheduledDate: monday,
        slotTime: availSlots[0].time,
        chiefComplaint: 'Double book attempt',
      }),
    ValidationError
  );

  // Delete is blocked while upcoming booking is active
  assert.throws(() => api.telemedicine.deleteSchedule(admin, createdSch.id), ValidationError);

  // 5. Payment & consent -> Patient joins waiting room -> New doctor confirms identity & enters consultation
  api.telemedicine.collectPreVisitPayment(rec, booked.id, { mode: 'upi', reference: 'UPI-NEWDOC-1' });
  api.telemedicine.capturePreConsultConsent(portalSession, booked.id, { language: 'en', accepted: true });
  const waiting = api.telemedicine.joinWaitingRoom(portalSession, booked.id);
  assert.equal(waiting.status, 'patient_waiting');

  const newDocSession = api.auth.login('meera.joshi@arogyacare.in', 'DocPass2026!');
  const started = api.telemedicine.confirmPatientIdentityAndStart(newDocSession, booked.id, {
    confirmedName: 'Aarav Vyas',
    confirmedAgeYears: 61,
    confirmedUhid: 'AHM/2026-27/00001',
  });
  assert.equal(started.status, 'in_consultation');
  api.telemedicine.sendChatMessage(newDocSession, booked.id, 'Hello Aarav, please show the rash area.');
  api.telemedicine.sendChatMessage(portalSession, booked.id, 'Sharing details now doctor.');
  const completed = api.telemedicine.completeOrCloseSession(newDocSession, booked.id, {
    outcome: 'completed',
    overrideDurationMinutes: 12,
  });
  assert.equal(completed.status, 'completed');

  // 6. Edit, Pause, Activate, and Delete lifecycle with audit trail
  const edited = api.telemedicine.upsertSchedule(admin, {
    scheduleId: createdSch.id,
    doctorId: newDoctor.id,
    workingDays: ['Mon', 'Tue', 'Wed', 'Thu'],
    sessions: [{ label: 'Morning Video', startTime: '09:30', endTime: '11:30' }],
    slotLengthMinutes: 30,
    maxSlotsPerSession: 4,
    feePaise: 90000,
    isActive: true,
  });
  assert.equal(edited.feePaise, 90000);
  assert.equal(edited.slotLengthMinutes, 30);

  const paused = api.telemedicine.setScheduleActive(admin, createdSch.id, false, 'Temporary leave');
  assert.equal(paused.isActive, false);
  const pausedWs = api.telemedicine.getWorkspaceData(admin);
  assert.ok(!pausedWs.schedules.some((s) => s.id === createdSch.id), 'Paused schedule hidden from booking dropdown');
  assert.ok(pausedWs.allSchedules.some((s) => s.id === createdSch.id), 'Paused schedule still visible in management list');
  assert.equal(api.telemedicine.getAvailableSlots(rec, newDoctor.id, monday).length, 0);

  const reactivated = api.telemedicine.setScheduleActive(admin, createdSch.id, true, 'Returned from leave');
  assert.equal(reactivated.isActive, true);
  assert.ok(api.telemedicine.getWorkspaceData(rec).schedules.some((s) => s.id === createdSch.id));

  api.telemedicine.deleteSchedule(admin, createdSch.id, 'Moved to in-person OPD');
  const postDeleteWs = api.telemedicine.getWorkspaceData(admin);
  assert.equal(postDeleteWs.allSchedules.length, initialCount);

  const db = getDb();
  const schAudits = db.auditEvents.filter((a) => a.resource === 'telemedicine' && a.recordId === createdSch.id);
  assert.ok(schAudits.some((a) => a.action === 'create'));
  assert.ok(schAudits.some((a) => a.action === 'update' && a.summary.includes('Paused')));
  assert.ok(schAudits.some((a) => a.action === 'update' && a.summary.includes('Activated')));
  assert.ok(schAudits.some((a) => a.action === 'update' && a.summary.includes('Deleted')));

  // 7. Policy rules remain intact and UNVERIFIED
  assert.ok(postDeleteWs.policy.rules.every((r) => r.isUnverified === true));
  assert.ok(postDeleteWs.policy.legalDisclaimer.includes('UNVERIFIED'));
});
