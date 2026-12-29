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
import { persistDb } from '../src/api/store';
import { ForbiddenError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

function nextWeekdayDate(targetDayNum: number): string {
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

/**
 * Simulates the server-sanitized database snapshot returned by filterDbForPatientSession()
 * in server-api.ts, where staff users/memberships/roles are stripped and only the patient's
 * own user, membership, role, and server-pre-filtered active schedules remain.
 */
function simulateServerSanitizedPatientDb(patientUserId: string, tenantId: string, hospitalId: string) {
  const db = getDb();
  const activeScheduleDoctorIds = new Set(
    db.teleconsultSchedules
      .filter((s) => {
        if (s.deletedAt !== null || !s.isActive || s.tenantId !== tenantId) return false;
        if (hospitalId && s.hospitalId && s.hospitalId !== hospitalId) return false;
        const m = db.memberships.find(
          (mem) =>
            mem.userId === s.doctorId &&
            mem.tenantId === tenantId &&
            mem.deletedAt === null &&
            mem.isActive &&
            mem.status !== 'revoked' &&
            mem.status !== 'inactive'
        );
        const u = db.users.find((usr) => usr.id === s.doctorId && usr.deletedAt === null && usr.isActive);
        if (!m || !u) return false;
        const roleIds = new Set(m.roleIds || []);
        return db.roles.some(
          (r) =>
            r.tenantId === tenantId &&
            r.deletedAt === null &&
            roleIds.has(r.id) &&
            (r.code === 'doctor' || r.code === 'resident')
        );
      })
      .map((s) => s.doctorId)
  );

  db.teleconsultSchedules = db.teleconsultSchedules.filter(
    (s) =>
      s.tenantId === tenantId &&
      s.deletedAt === null &&
      s.isActive &&
      (!hospitalId || !s.hospitalId || s.hospitalId === hospitalId) &&
      activeScheduleDoctorIds.has(s.doctorId)
  );
  // Strip staff directory exactly as filterDbForPatientSession() does
  db.users = db.users.filter((u) => u.id === patientUserId);
  db.memberships = db.memberships.filter((m) => m.userId === patientUserId && m.tenantId === tenantId);
  db.roles = db.roles.filter((r) => r.tenantId === tenantId && r.code === 'patient_portal');
  persistDb(db);
}

test('Patient Portal Teleconsult 1: Reception and Patient Portal return identical eligible doctors for AHM - Ahmedabad', () => {
  setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const patient = loginPortalPatient('9825099001');

  assert.equal(reception.hospitalId, 'hosp-arogya-1');
  assert.equal(patient.hospitalId, 'hosp-arogya-1');

  const recDoctors = api.telemedicine.getHospitalTeleconsultDoctors(reception, {
    hospitalId: reception.hospitalId,
  });
  const patDoctors = api.telemedicine.getHospitalTeleconsultDoctors(patient, {
    hospitalId: patient.hospitalId,
  });

  const recIds = recDoctors.map((d) => d.doctorId).sort();
  const patIds = patDoctors.map((d) => d.doctorId).sort();
  assert.deepEqual(patIds, recIds);
  assert.ok(patIds.includes('usr-arogya-doc1'), 'Expected Dr. Kavita Deshmukh');
  assert.ok(patIds.includes('usr-arogya-doc3'), 'Expected Dr. Siddharth Nair');

  const kavita = patDoctors.find((d) => d.doctorId === 'usr-arogya-doc1')!;
  const siddharth = patDoctors.find((d) => d.doctorId === 'usr-arogya-doc3')!;
  assert.equal(kavita.feePaise, 50000);
  assert.equal(siddharth.feePaise, 100000);
});

test('Patient Portal Teleconsult 2: Sensitive doctor fields are never exposed in patient-safe doctor projection', () => {
  setupFreshDb();
  const patient = loginPortalPatient('9825099001');
  const doctors = api.telemedicine.getHospitalTeleconsultDoctors(patient, {
    hospitalId: patient.hospitalId,
  });
  assert.ok(doctors.length >= 2);

  const forbiddenKeys = [
    'email',
    'mobile',
    'meetingUrl',
    'googleMeetUrl',
    'organizerEmail',
    'meetingOrganizerEmail',
    'doctorGoogleEmail',
    'passwordDemo',
    'credentials',
    'notes',
    'internalNotes',
  ];
  for (const doc of doctors) {
    const rec = doc as unknown as Record<string, unknown>;
    for (const key of forbiddenKeys) {
      assert.equal(key in rec, false, `Unexpected sensitive key "${key}" in patient doctor projection`);
    }
  }
});

test('Patient Portal Teleconsult 3: Regression - server-sanitized snapshot without staff directory still returns active doctors & slots', () => {
  setupFreshDb();
  const patient = loginPortalPatient('9825099001');
  const monday = nextWeekdayDate(1);

  simulateServerSanitizedPatientDb(patient.userId, patient.tenantId, patient.hospitalId);

  const doctors = api.telemedicine.getHospitalTeleconsultDoctors(patient, {
    hospitalId: patient.hospitalId,
  });
  assert.deepEqual(
    doctors.map((d) => d.doctorId).sort(),
    ['usr-arogya-doc1', 'usr-arogya-doc3']
  );

  const ws = api.telemedicine.getWorkspaceData(patient);
  assert.ok(ws.schedules.length >= 2, 'Workspace schedules must remain visible in sanitized patient snapshot');
  assert.equal(ws.scheduleLocations[ws.schedules[0].id]?.isDoctorActive, true);

  const kavitaSlots = api.telemedicine.getAvailableSlots(patient, 'usr-arogya-doc1', monday);
  assert.ok(kavitaSlots.length > 0, 'Dr. Kavita slots must be available on Monday in sanitized patient snapshot');
});

test('Patient Portal Teleconsult 4: Strict hospital and tenant isolation', () => {
  setupFreshDb();
  const patient = loginPortalPatient('9825099001');
  const suryaOwner = api.auth.login('owner@suryahealth.in', 'demo123');

  // Arogya patient cannot request Surya hospital doctors
  assert.throws(
    () =>
      api.telemedicine.getHospitalTeleconsultDoctors(patient, {
        hospitalId: 'hosp-surya-1',
      }),
    ForbiddenError
  );

  // Surya tenant only sees Surya doctors (not Arogya doctors)
  const suryaDocs = api.telemedicine.getHospitalTeleconsultDoctors(suryaOwner, {
    hospitalId: suryaOwner.hospitalId,
  });
  assert.ok(suryaDocs.every((d) => d.hospitalId === suryaOwner.hospitalId));
  assert.ok(suryaDocs.every((d) => !d.doctorId.startsWith('usr-arogya-')));
});

test('Patient Portal Teleconsult 5: Inactive doctor is excluded from both Reception and Patient Portal', () => {
  setupFreshDb();
  const db = getDb();
  const kavita = db.users.find((u) => u.id === 'usr-arogya-doc1')!;
  kavita.isActive = false;
  persistDb(db);

  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const patient = loginPortalPatient('9825099001');

  const recDoctors = api.telemedicine.getHospitalTeleconsultDoctors(reception, { hospitalId: reception.hospitalId });
  const patDoctors = api.telemedicine.getHospitalTeleconsultDoctors(patient, { hospitalId: patient.hospitalId });

  assert.equal(recDoctors.some((d) => d.doctorId === 'usr-arogya-doc1'), false);
  assert.equal(patDoctors.some((d) => d.doctorId === 'usr-arogya-doc1'), false);
  assert.equal(patDoctors.some((d) => d.doctorId === 'usr-arogya-doc3'), true);
});

test('Patient Portal Teleconsult 6: Disabled teleconsult schedule (isActive=false) is excluded', () => {
  setupFreshDb();
  const db = getDb();
  const sch = db.teleconsultSchedules.find((s) => s.doctorId === 'usr-arogya-doc3' && s.deletedAt === null)!;
  sch.isActive = false;
  persistDb(db);

  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const patient = loginPortalPatient('9825099001');

  const recDoctors = api.telemedicine.getHospitalTeleconsultDoctors(reception, { hospitalId: reception.hospitalId });
  const patDoctors = api.telemedicine.getHospitalTeleconsultDoctors(patient, { hospitalId: patient.hospitalId });

  assert.equal(recDoctors.some((d) => d.doctorId === 'usr-arogya-doc3'), false);
  assert.equal(patDoctors.some((d) => d.doctorId === 'usr-arogya-doc3'), false);
  assert.equal(patDoctors.some((d) => d.doctorId === 'usr-arogya-doc1'), true);
});

test('Patient Portal Teleconsult 7: Newly activated teleconsult schedule appears automatically', () => {
  setupFreshDb();
  const db = getDb();
  const sch = db.teleconsultSchedules.find((s) => s.doctorId === 'usr-arogya-doc3' && s.deletedAt === null)!;
  sch.isActive = false;
  persistDb(db);

  const patient = loginPortalPatient('9825099001');
  assert.equal(
    api.telemedicine.getHospitalTeleconsultDoctors(patient, { hospitalId: patient.hospitalId }).some((d) => d.doctorId === 'usr-arogya-doc3'),
    false
  );

  sch.isActive = true;
  persistDb(db);

  const after = api.telemedicine.getHospitalTeleconsultDoctors(patient, { hospitalId: patient.hospitalId });
  assert.equal(after.some((d) => d.doctorId === 'usr-arogya-doc3'), true);
});

test('Patient Portal Teleconsult 8: Department filter narrows hospital doctor list accurately', () => {
  setupFreshDb();
  const patient = loginPortalPatient('9825099001');

  const genMed = api.telemedicine.getHospitalTeleconsultDoctors(patient, {
    hospitalId: patient.hospitalId,
    department: 'General Medicine',
  });
  assert.equal(genMed.length, 1);
  assert.equal(genMed[0].doctorId, 'usr-arogya-doc1');

  const cardio = api.telemedicine.getHospitalTeleconsultDoctors(patient, {
    hospitalId: patient.hospitalId,
    department: 'Cardiology',
  });
  assert.equal(cardio.length, 1);
  assert.equal(cardio[0].doctorId, 'usr-arogya-doc3');

  const emptyDept = api.telemedicine.getHospitalTeleconsultDoctors(patient, {
    hospitalId: patient.hospitalId,
    department: 'Neurosurgery',
  });
  assert.equal(emptyDept.length, 0);
});

test('Patient Portal Teleconsult 9: Doctor-specific slots, booked slot conflict, and double-booking prevention', () => {
  setupFreshDb();
  const patient = loginPortalPatient('9825099001');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const monday = nextWeekdayDate(1);
  const tuesday = nextWeekdayDate(2);
  const wednesday = nextWeekdayDate(3);

  const kavitaSlots = api.telemedicine.getAvailableSlots(patient, 'usr-arogya-doc1', monday);
  assert.ok(kavitaSlots.length > 0);
  // Dr. Siddharth works Mon/Wed/Fri/Sat (not Tue)
  assert.equal(api.telemedicine.getAvailableSlots(patient, 'usr-arogya-doc3', tuesday).length, 0);
  const siddharthSlots = api.telemedicine.getAvailableSlots(patient, 'usr-arogya-doc3', wednesday);
  assert.ok(siddharthSlots.length > 0);
  assert.ok(siddharthSlots.some((s) => s.time === '15:00'));

  const chosen = kavitaSlots.find((s) => s.available)!;
  assert.ok(chosen);

  const booking = api.telemedicine.bookTeleconsultation(patient, {
    patientId: 'pat-arogya-1',
    doctorId: 'usr-arogya-doc1',
    scheduledDate: monday,
    slotTime: chosen.time,
    chiefComplaint: 'Fever follow-up',
  });
  assert.equal(booking.doctorId, 'usr-arogya-doc1');
  assert.equal(booking.slotTime, chosen.time);

  // Slot is now marked unavailable for both Patient Portal and Reception
  const patSlotsAfter = api.telemedicine.getAvailableSlots(patient, 'usr-arogya-doc1', monday);
  const recSlotsAfter = api.telemedicine.getAvailableSlots(reception, 'usr-arogya-doc1', monday);
  assert.equal(patSlotsAfter.find((s) => s.time === chosen.time)?.available, false);
  assert.equal(recSlotsAfter.find((s) => s.time === chosen.time)?.available, false);

  // Double-booking fails with ValidationError
  assert.throws(
    () =>
      api.telemedicine.bookTeleconsultation(patient, {
        patientId: 'pat-arogya-1',
        doctorId: 'usr-arogya-doc1',
        scheduledDate: monday,
        slotTime: chosen.time,
        chiefComplaint: 'Duplicate booking attempt',
      }),
    ValidationError
  );
});

test('Patient Portal Teleconsult 10: Patient cannot book for an unrelated patient profile', () => {
  setupFreshDb();
  const patient = loginPortalPatient('9825099001');
  const monday = nextWeekdayDate(1);
  const slot = api.telemedicine.getAvailableSlots(patient, 'usr-arogya-doc1', monday).find((s) => s.available)!;

  assert.throws(
    () =>
      api.telemedicine.bookTeleconsultation(patient, {
        patientId: 'pat-arogya-2',
        doctorId: 'usr-arogya-doc1',
        scheduledDate: monday,
        slotTime: slot.time,
        chiefComplaint: 'Unauthorized booking attempt',
      }),
    ForbiddenError
  );
});

test('Patient Portal Teleconsult 11: Reception eligible doctors and booking remain unaffected', () => {
  setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const eligible = api.telemedicine.getEligibleDoctors(reception, 'br-ahm');
  assert.ok(eligible.some((d) => d.doctorId === 'usr-arogya-doc1' && d.hasSchedule && d.scheduleActive));
  assert.ok(eligible.some((d) => d.doctorId === 'usr-arogya-doc3' && d.hasSchedule && d.scheduleActive));

  const monday = nextWeekdayDate(1);
  const slot = api.telemedicine.getAvailableSlots(reception, 'usr-arogya-doc1', monday, 'br-ahm').find((s) => s.available)!;
  const tc = api.telemedicine.bookTeleconsultation(reception, {
    patientId: 'pat-arogya-2',
    doctorId: 'usr-arogya-doc1',
    scheduledDate: monday,
    slotTime: slot.time,
    chiefComplaint: 'Reception booking regression check',
  });
  assert.equal(tc.bookingSource, 'reception');
});
