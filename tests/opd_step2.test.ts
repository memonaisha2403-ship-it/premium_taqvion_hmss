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
import { ForbiddenError, StateTransitionError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

test('Step 2 Registration validation: future DOB, mobile, minor guardian, ABHA format, masked ID proof', () => {
  setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');

  // Future DOB rejected
  assert.throws(
    () =>
      api.patients.create(reception, {
        fullName: 'Rohan Sharma',
        sex: 'M',
        dob: '2099-01-01',
        mobile: '9825011122',
        city: 'Ahmedabad',
        pinCode: '380015',
        payerClass: 'cash',
        consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
      }),
    ValidationError
  );

  // Invalid 9-digit mobile rejected
  assert.throws(
    () =>
      api.patients.create(reception, {
        fullName: 'Rohan Sharma',
        sex: 'M',
        dob: '1992-05-10',
        mobile: '982501112',
        city: 'Ahmedabad',
        pinCode: '380015',
        payerClass: 'cash',
        consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
      }),
    ValidationError
  );

  // Under 18 without guardian rejected
  assert.throws(
    () =>
      api.patients.create(reception, {
        fullName: 'Ananya Verma',
        sex: 'F',
        estimatedAge: 10,
        mobile: '9825022233',
        city: 'Ahmedabad',
        pinCode: '380015',
        payerClass: 'cash',
        consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
      }),
    ValidationError
  );

  // Invalid ABHA format rejected
  assert.throws(
    () =>
      api.patients.create(reception, {
        fullName: 'Rohan Sharma',
        sex: 'M',
        dob: '1992-05-10',
        mobile: '9825011122',
        abhaNumber: '12345',
        city: 'Ahmedabad',
        pinCode: '380015',
        payerClass: 'cash',
        consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
      }),
    ValidationError
  );

  // Valid minor registration with guardian + Aadhaar masking
  const created = api.patients.create(reception, {
    fullName: 'Ananya Verma',
    sex: 'F',
    estimatedAge: 10,
    mobile: '9825022233',
    city: 'Ahmedabad',
    pinCode: '380015',
    guardianName: 'Suresh Verma',
    guardianRelation: 'Father',
    idProofType: 'aadhaar',
    idProofNumber: '451288991234',
    abhaNumber: '91-4512-8899-1234',
    abhaAddress: 'ananya.verma@abdm',
    payerClass: 'cash',
    consents: { treatment: true, data_sharing: true, communication: false, language: 'hi' },
  });
  assert.ok(created.uhid.startsWith('AHM/2026-27/'));
  assert.equal(created.idProofNumberMasked, 'XXXXXXXX1234');
  assert.equal(created.isEstimatedAge, true);
});

test('Phonetic duplicate detection blocks high-risk duplicate unless operator supplies override reason', () => {
  setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const existing = api.patients.search(reception, 'Aarav Vyas')[0];
  assert.ok(existing, 'Seeded patient Aarav Vyas must exist');

  // Phonetic variant + matching mobile triggers DUPLICATE_REVIEW_REQUIRED
  assert.throws(
    () =>
      api.patients.create(reception, {
        fullName: 'Aarav Vyaas',
        sex: 'M',
        dob: existing.dob,
        mobile: existing.mobile,
        city: 'Ahmedabad',
        pinCode: '380015',
        payerClass: 'cash',
        consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
      }),
    /DUPLICATE_REVIEW_REQUIRED/
  );

  // Override reason permits creation when confirmed distinct person
  const twin = api.patients.create(reception, {
    fullName: 'Aarav Vyaas',
    sex: 'M',
    dob: existing.dob,
    mobile: existing.mobile,
    city: 'Ahmedabad',
    pinCode: '380015',
    payerClass: 'cash',
    consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
    duplicateOverrideReason: 'Confirmed twin sibling sharing parent mobile number',
  });
  assert.notEqual(twin.id, existing.id);
});

test('Patient merge enforces maker-checker, repoints child records, and supports 30-day undo', () => {
  const db = setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');

  const source = api.patients.create(reception, {
    fullName: 'Kiranbhai Shah',
    sex: 'M',
    estimatedAge: 45,
    mobile: '9825099881',
    city: 'Ahmedabad',
    pinCode: '380009',
    payerClass: 'cash',
    consents: { treatment: true, data_sharing: true, communication: true, language: 'gu' },
  });
  const target = api.patients.create(reception, {
    fullName: 'Kiran Shah',
    sex: 'M',
    estimatedAge: 45,
    mobile: '9825099882',
    city: 'Ahmedabad',
    pinCode: '380009',
    payerClass: 'corporate',
    consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
    duplicateOverrideReason: 'Intentional test record for merge workflow',
  });

  // Create an appointment on source patient
  const sch = api.opd.getSchedules(reception)[0];
  const today = new Date().toISOString().slice(0, 10);
  const apt = api.opd.bookAppointment(reception, {
    patientId: source.id,
    doctorId: sch.doctorId,
    appointmentDate: today,
    slotTime: '18:00',
    source: 'reception',
    visitType: 'new',
  });

  const req = api.patients.requestMerge(
    reception,
    source.id,
    target.id,
    'Duplicate registration from walk-in desk'
  );

  // Same-user approval blocked even if granted approve permission; admin is a different user
  assert.throws(() => api.patients.approveMerge(reception, req.id), ForbiddenError);

  const merged = api.patients.approveMerge(admin, req.id);
  assert.equal(merged.status, 'merged');
  const repointedApt = db.appointments.find((a) => a.id === apt.id)!;
  assert.equal(repointedApt.patientId, target.id);

  // Undo within 30 days restores source patient & repointed appointment
  const undone = api.patients.undoMerge(admin, req.id, 'Verified two distinct patients');
  assert.equal(undone.status, 'undone');
  assert.equal(db.appointments.find((a) => a.id === apt.id)!.patientId, source.id);
  assert.equal(db.patients.find((p) => p.id === source.id)!.deletedAt, null);
});

test('Revoked consent blocks treatment arrival and external data-sharing export', () => {
  setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');

  const pat = api.patients.create(reception, {
    fullName: 'Meera Joshi',
    sex: 'F',
    estimatedAge: 33,
    mobile: '9825077665',
    city: 'Ahmedabad',
    pinCode: '380015',
    payerClass: 'cash',
    consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
  });

  const consents = api.patients.listConsents(reception, pat.id);
  const treatmentCon = consents.find((c) => c.consentType === 'treatment')!;
  const shareCon = consents.find((c) => c.consentType === 'data_sharing')!;

  const sch = api.opd.getSchedules(reception)[0];
  const today = new Date().toISOString().slice(0, 10);
  const apt = api.opd.bookAppointment(reception, {
    patientId: pat.id,
    doctorId: sch.doctorId,
    appointmentDate: today,
    slotTime: '18:15',
    source: 'phone',
    visitType: 'new',
  });

  // Revoke treatment consent -> arrival blocked
  api.patients.revokeConsent(reception, treatmentCon.id, 'Patient wants to review consent form');
  assert.throws(() => api.opd.transitionAppointment(reception, apt.id, 'arrived'), ForbiddenError);

  // Revoke data_sharing -> export blocked
  api.patients.revokeConsent(reception, shareCon.id, 'Opted out of external sharing');
  assert.throws(() => api.patients.exportPatientSummary(doctor, pat.id), ForbiddenError);
});

test('Double booking prevented, waitlist promotes cleanly, arrival creates one payer-class charge + follow-up waiver', () => {
  const db = setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');

  const sch = api.opd.getSchedules(reception)[0];
  // Restrict overbookLimit to 0 so slot capacity is strictly 1
  api.opd.saveSchedule(reception, sch.id, { overbookLimit: 0, followUpFreeDays: 7 });

  const patA = api.patients.create(reception, {
    fullName: 'Harshvardhan Desai',
    sex: 'M',
    estimatedAge: 66, // senior citizen >= 60 -> rank 2
    mobile: '9825044551',
    city: 'Ahmedabad',
    pinCode: '380015',
    payerClass: 'tpa',
    consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
  });
  const patB = api.patients.create(reception, {
    fullName: 'Nisha Parmar',
    sex: 'F',
    estimatedAge: 29,
    mobile: '9825044552',
    city: 'Ahmedabad',
    pinCode: '380015',
    payerClass: 'cash',
    consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
  });

  const today = new Date().toISOString().slice(0, 10);
  const aptA = api.opd.bookAppointment(reception, {
    patientId: patA.id,
    doctorId: sch.doctorId,
    appointmentDate: today,
    slotTime: '18:30',
    source: 'reception',
    visitType: 'new',
  });

  // Rapid duplicate / second patient on full slot blocked
  assert.throws(
    () =>
      api.opd.bookAppointment(reception, {
        patientId: patB.id,
        doctorId: sch.doctorId,
        appointmentDate: today,
        slotTime: '18:30',
        source: 'walk_in',
        visitType: 'new',
      }),
    ValidationError
  );

  // Add patB to waitlist and promote to next open slot
  const wl = api.opd.addToWaitlist(reception, {
    patientId: patB.id,
    doctorId: sch.doctorId,
    preferredDate: today,
  });
  const aptB = api.opd.promoteWaitlist(reception, wl.id, '18:45');
  assert.equal(aptB.status, 'booked');

  // Invalid jump booked -> completed blocked
  assert.throws(() => api.opd.transitionAppointment(doctor, aptA.id, 'completed'), StateTransitionError);

  // Arrive patA -> creates exactly 1 charge (TPA rate) and Senior Citizen priority token
  api.opd.transitionAppointment(reception, aptA.id, 'arrived');
  const chargesAfterArrive = db.charges.filter((c) => c.appointmentId === aptA.id);
  assert.equal(chargesAfterArrive.length, 1);
  assert.equal(chargesAfterArrive[0].priceList, 'tpa');

  // Record vitals auto-transitions arrived -> triaged and computes BMI
  const vit = api.opd.recordVitals(nurse, {
    appointmentId: aptA.id,
    bpSystolic: 132,
    bpDiastolic: 84,
    pulseBpm: 76,
    temperatureF: 98.4,
    spo2Percent: 98,
    weightKg: 70,
    heightCm: 175,
    painScore: 2,
  });
  assert.equal(vit.bmi, 22.9);

  // Complete consultation for patA, then book a follow-up today -> ₹0 waived fee!
  api.opd.transitionAppointment(doctor, aptA.id, 'in_consultation');
  api.opd.transitionAppointment(doctor, aptA.id, 'completed');

  // Charge count still exactly 1 for aptA
  assert.equal(db.charges.filter((c) => c.appointmentId === aptA.id).length, 1);

  const followUp = api.opd.bookAppointment(reception, {
    patientId: patA.id,
    doctorId: sch.doctorId,
    appointmentDate: today,
    slotTime: '19:00',
    source: 'reception',
    visitType: 'follow_up',
    arriveImmediately: true,
  });
  const followUpCharge = db.charges.find((c) => c.appointmentId === followUp.id)!;
  assert.equal(followUpCharge.totalPaise, 0);
  assert.equal(followUpCharge.status, 'waived');

  // Check priority queue ordering (emergency < senior_citizen < follow_up < routine)
  api.opd.transitionAppointment(reception, aptB.id, 'arrived');
  const patEmg = api.patients.create(reception, {
    fullName: 'Vikram Solanki',
    sex: 'M',
    estimatedAge: 38,
    mobile: '9825044599',
    city: 'Ahmedabad',
    pinCode: '380015',
    payerClass: 'cash',
    consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
  });
  api.opd.bookAppointment(reception, {
    patientId: patEmg.id,
    doctorId: sch.doctorId,
    appointmentDate: today,
    slotTime: '19:15',
    source: 'walk_in',
    visitType: 'emergency',
    arriveImmediately: true,
  });

  const board = api.opd.getQueueBoard(reception, today).filter((q) => q.doctorId === sch.doctorId && q.status !== 'completed');
  assert.equal(board[0].priority, 'emergency');
});
