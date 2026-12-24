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
import { ROLE_TEMPLATES } from '../src/api/permissions';
import { normalizeDbShape } from '../src/api/store';
import type { SessionContext } from '../src/types/auth';
import { ForbiddenError, TenantIsolationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

function makeSessionForUser(userId: string): SessionContext {
  const db = getDb();
  const user = db.users.find((u) => u.id === userId && u.deletedAt === null)!;
  const mem = db.memberships.find((m) => m.userId === user.id && m.deletedAt === null && m.isActive)!;
  const role = db.roles.find((r) => r.id === mem.roleIds[0])!;
  const hosp = db.hospitals.find((h) => h.id === mem.hospitalId)!;
  const branchId = mem.branchId || mem.allowedBranchIds?.[0] || db.branches.find((b) => b.hospitalId === hosp.id)!.id;
  return {
    userId: user.id,
    userName: user.fullName,
    userEmail: user.email,
    isSuperAdmin: user.isSuperAdmin,
    tenantId: mem.tenantId,
    hospitalId: hosp.id,
    branchId,
    allowedBranchIds: mem.allowedBranchIds?.length ? mem.allowedBranchIds : [branchId],
    activeRoleId: role.id,
    activeRoleCode: role.code,
    activeRoleName: role.name,
    availableRoleIds: mem.roleIds,
    permissions: role.permissions,
    sessionToken: 'test-token',
    loginAt: new Date().toISOString(),
  };
}

function makeSessionForRole(roleCode: 'lab_tech' | 'pathologist' | 'pharmacist' | 'billing' | 'tpa_desk' | 'nurse' | 'doctor' | 'reception' | 'hospital_admin'): SessionContext {
  const db = getDb();
  const role = db.roles.find((r) => r.code === roleCode && r.deletedAt === null);
  assert.ok(role, `Seed role ${roleCode} should exist`);
  const mem = db.memberships.find((m) => m.deletedAt === null && m.isActive && m.roleIds.includes(role.id));
  if (mem) {
    return makeSessionForUser(mem.userId);
  }
  const hosp = db.hospitals.find((h) => h.tenantId === role.tenantId && h.deletedAt === null)!;
  const branch = db.branches.find((b) => b.hospitalId === hosp.id && b.deletedAt === null)!;
  return {
    userId: `usr-test-${roleCode}`,
    userName: `Test ${roleCode}`,
    userEmail: `${roleCode}@test.local`,
    isSuperAdmin: false,
    tenantId: role.tenantId,
    hospitalId: hosp.id,
    branchId: branch.id,
    allowedBranchIds: [branch.id],
    activeRoleId: role.id,
    activeRoleCode: role.code,
    activeRoleName: role.name,
    availableRoleIds: [role.id],
    permissions: role.permissions,
    sessionToken: 'test-token',
    loginAt: new Date().toISOString(),
  };
}

test('IPM Nursing blank page fix: lab_tech, pathologist, pharmacist, billing, tpa_desk have beds.view and load ward dashboard without ForbiddenError', () => {
  setupFreshDb();
  const roles = ['lab_tech', 'pathologist', 'pharmacist', 'billing', 'tpa_desk'] as const;
  for (const r of roles) {
    assert.ok(
      ROLE_TEMPLATES[r].permissions.includes('beds.view'),
      `Role ${r} template must include beds.view to prevent blank IPD/Nursing page`
    );
    const session = makeSessionForRole(r);
    // Ensure role permissions reflect template on fresh seed
    assert.doesNotThrow(() => {
      const dash = api.nursing.getWardDashboard(session);
      assert.ok(Array.isArray(dash.wardCensus));
      assert.ok(Array.isArray(dash.nursingStaff));
      assert.ok(Array.isArray(dash.nursingNotes));
      assert.ok(Array.isArray(dash.nursingTasks));
      assert.ok(Array.isArray(dash.recentVitals));
    }, `getWardDashboard must not throw for ${r}`);
  }
});

test('Nursing notes & tasks CRUD work with hospital/tenant isolation', () => {
  const db = setupFreshDb();
  const nurse = makeSessionForRole('nurse');
  const adm = db.ipdAdmissions.find((a) => a.tenantId === nurse.tenantId && a.deletedAt === null && a.status === 'admitted');
  assert.ok(adm, 'Seed DB should have an active IPD admission');

  const note = api.nursing.addNursingNote(nurse, {
    admissionId: adm.id,
    category: 'assessment',
    note: 'BP stabilized at 120/80 mmHg after rest.',
  });
  assert.equal(note.admissionId, adm.id);
  assert.equal(note.tenantId, nurse.tenantId);

  const task = api.nursing.createNursingTask(nurse, {
    admissionId: adm.id,
    title: 'Re-check SpO2 and urine output',
    priority: 'high',
    assignedToUserId: nurse.userId,
  });
  assert.equal(task.status, 'pending');

  const done = api.nursing.updateNursingTaskStatus(nurse, task.id, 'completed');
  assert.equal(done.status, 'completed');
  assert.ok(done.completedAt);

  const dash = api.nursing.getWardDashboard(nurse);
  assert.ok(dash.nursingNotes.some((n) => n.id === note.id));
  assert.ok(dash.nursingTasks.some((t) => t.id === task.id && t.status === 'completed'));

  // Cross-tenant isolation: another tenant cannot add notes/tasks to this admission
  const foreignSession: SessionContext = {
    ...nurse,
    tenantId: 'ten-foreign-isolation-test',
    hospitalId: 'hosp-foreign',
    branchId: 'br-foreign',
  };
  assert.throws(
    () => api.nursing.addNursingNote(foreignSession, { admissionId: adm.id, category: 'shift_note', note: 'Unauthorized' }),
    (err: unknown) => err instanceof TenantIsolationError || err instanceof ForbiddenError
  );
});

test('Digital Waiting Room: receptionist adds patient, toggles availability, doctor calls next, completes linked teleconsult', () => {
  const db = setupFreshDb();
  const reception = makeSessionForRole('reception');
  const doctor = makeSessionForRole('doctor');
  const today = new Date().toISOString().slice(0, 10);
  const queuedToday = new Set(
    db.appointments
      .filter((a) => a.tenantId === reception.tenantId && a.doctorId === doctor.userId && a.appointmentDate === today && a.deletedAt === null)
      .map((a) => a.patientId)
  );
  const patient = db.patients.find((p) => p.tenantId === reception.tenantId && p.deletedAt === null && !queuedToday.has(p.id))!;
  assert.ok(patient, 'Need an unqueued patient for today');

  // Set doctor availability
  const avail = api.waitingRoom.setDoctorAvailability(doctor, doctor.userId, 'available');
  assert.equal(avail.status, 'available');
  assert.equal(api.waitingRoom.getDoctorAvailabilityMap(reception)[doctor.userId], 'available');

  // Add patient to queue (teleconsultation, auto check-in)
  const { appointment } = api.waitingRoom.addPatientToQueue(reception, {
    patientId: patient.id,
    doctorId: doctor.userId,
    appointmentDate: today,
    slotTime: '11:30',
    appointmentType: 'teleconsultation',
    visitType: 'new',
    chiefComplaint: 'Fever follow-up',
    autoCheckIn: true,
  });
  assert.equal(appointment.status, 'arrived');

  // Attach a linked teleconsultation session to verify auto-sync
  const tcId = `tc-wr-sync-${Date.now()}`;
  db.teleconsultSessions.push({
    id: tcId,
    tenantId: reception.tenantId,
    hospitalId: reception.hospitalId,
    branchId: reception.branchId,
    appointmentId: appointment.id,
    appointmentType: 'teleconsultation',
    roomCode: 'RM-TEST-01',
    patientId: patient.id,
    patientName: patient.fullName,
    patientUhid: patient.uhid,
    patientAgeYears: 32,
    patientMobile: patient.mobile,
    doctorId: doctor.userId,
    doctorName: doctor.userName,
    departmentName: 'General Medicine',
    scheduledDate: today,
    slotTime: '11:30',
    bookingSource: 'reception',
    chiefComplaint: 'Fever follow-up',
    status: 'patient_waiting',
    serviceId: 'svc-tele',
    feePaise: 50000,
    paymentStatus: 'paid',
    recordingEnabled: false,
    patientRecordingConsent: false,
    createdAt: new Date().toISOString(),
    createdBy: reception.userId,
    updatedAt: new Date().toISOString(),
    updatedBy: reception.userId,
    version: 1,
    deletedAt: null,
  });

  const overview = api.waitingRoom.getOverview(reception, today);
  const found = overview.entries.find((e) => e.appointmentId === appointment.id);
  assert.ok(found, 'Added patient should appear in waiting room overview');
  assert.equal(found.displayStatus, 'checked_in');
  assert.equal(found.appointmentType, 'teleconsultation');

  // Complete any pre-seeded in_consultation appointment so callNextPatient runs cleanly
  for (const existing of overview.entries.filter((e) => e.doctorId === doctor.userId && e.displayStatus === 'in_consultation')) {
    api.waitingRoom.updateQueueStatus(doctor, existing.appointmentId, 'completed');
  }
  // Keep our queued teleconsultation patient first by cancelling/completing any earlier checked_in entries
  for (const existing of overview.entries.filter((e) => e.doctorId === doctor.userId && e.appointmentId !== appointment.id && e.displayStatus === 'checked_in')) {
    api.waitingRoom.updateQueueStatus(doctor, existing.appointmentId, 'completed');
  }

  // Doctor calls next patient
  const called = api.waitingRoom.callNextPatient(doctor, doctor.userId, today);
  assert.ok(called);
  assert.equal(called.appointmentId, appointment.id);
  assert.equal(called.displayStatus, 'in_consultation');
  assert.equal(db.teleconsultSessions.find((t) => t.id === tcId)?.status, 'in_consultation');
  assert.equal(api.waitingRoom.getDoctorAvailabilityMap(reception)[doctor.userId], 'in_consultation');

  // Complete appointment -> auto-completes teleconsult & sets doctor back to available
  const completed = api.waitingRoom.updateQueueStatus(doctor, appointment.id, 'completed');
  assert.equal(completed.status, 'completed');
  const tcAfter = db.teleconsultSessions.find((t) => t.id === tcId)!;
  assert.equal(tcAfter.status, 'completed');
  assert.ok(tcAfter.endedAt);
  assert.equal(api.waitingRoom.getDoctorAvailabilityMap(reception)[doctor.userId], 'available');
});

test('Hospital branding isolation: updating Hospital A logo & website never affects Hospital B', () => {
  const db = setupFreshDb();
  const founder = db.users.find((u) => u.id === 'usr-founder-super')!;
  founder.passwordDemo = 'FounderBrandTest#99!';
  const founderSession = api.auth.login('taqvion91@gmail.com', 'FounderBrandTest#99!');

  // Create a second hospital tenant
  const hospBCreated = api.tenants.createFromWizard(founderSession, {
    organizationName: 'CarePlus Hospitals',
    legalName: 'CarePlus Health Pvt Ltd',
    edition: 'growth',
    subscriptionStatus: 'active',
    hospitalName: 'CarePlus Hospital',
    hospitalCode: 'CPH',
    registrationNumber: 'GJ/SUR/HOSP/2026/0042',
    gstin: '24AABCC1234E1Z5',
    branchName: 'Surat Main',
    branchCode: 'CPHS',
    city: 'Surat',
    state: 'Gujarat',
    pinCode: '395007',
    hospitalPhone: '02612223344',
    hospitalEmail: 'desk@careplushospital.in',
    ownerName: 'Dr. Mehta',
    ownerEmail: 'owner@careplushospital.in',
    ownerUsername: 'careplus.owner',
    ownerMobile: '9825099887',
    ownerPassword: 'CarePlusOwner#2026!',
    requirePasswordChange: false,
    modules: {
      opd: true,
      emr: true,
      lab: true,
      pharmacy: true,
      store: false,
      billing: true,
      insurance: false,
      ipd: true,
      er_icu_ot: false,
      support: false,
      portal: true,
      ai_assistant: false,
    },
  });

  const adminA = makeSessionForRole('hospital_admin');
  const hospAId = adminA.hospitalId;
  const hospBId = getDb().hospitals.find((h) => h.tenantId === hospBCreated.id)!.id;
  assert.notEqual(hospAId, hospBId);

  const logoA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const updatedA = api.admin.updateHospital(adminA, hospAId, {
    website: 'https://hospital-a.example.com',
  });
  const updatedALetterhead = api.admin.updateLetterhead(adminA, hospAId, {
    ...updatedA.letterhead,
    logoDataUrl: logoA,
    website: 'https://hospital-a.example.com',
  });
  assert.equal(updatedA.website, 'https://hospital-a.example.com');
  assert.equal(updatedALetterhead.letterhead?.website, 'https://hospital-a.example.com');
  assert.equal(updatedALetterhead.letterhead?.logoDataUrl, logoA);

  const freshB = getDb().hospitals.find((h) => h.id === hospBId)!;
  assert.notEqual(freshB.letterhead?.logoDataUrl, logoA);
  assert.notEqual(freshB.website, 'https://hospital-a.example.com');
});

test('normalizeDbShape safely initializes missing optional arrays on legacy DB payloads', () => {
  const db = setupFreshDb();
  const legacy = JSON.parse(JSON.stringify(db)) as Record<string, unknown>;
  delete legacy.nursingNotes;
  delete legacy.nursingTasks;
  delete legacy.whatsappLogs;
  delete legacy.doctorAvailability;

  const normalized = normalizeDbShape(legacy as never);
  assert.ok(Array.isArray(normalized.nursingNotes));
  assert.ok(Array.isArray(normalized.nursingTasks));
  assert.ok(Array.isArray(normalized.whatsappLogs));
  assert.ok(Array.isArray(normalized.doctorAvailability));
});
