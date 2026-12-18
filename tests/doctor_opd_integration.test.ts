import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  clearDbCache,
  createMemoryStorageAdapter,
  resetDbToSeed,
  setStorageAdapter,
} from '../src/api';
import { ForbiddenError, TenantIsolationError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

function nextWeekdayISO(weekday: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() !== weekday) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

test('HR doctor registration links canonical User, Membership, and HrEmployee and blocks duplicates', () => {
  const db = setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const seededDocCount = api.opd.getRegisteredDoctors(admin).length;
  assert.ok(seededDocCount >= 5, 'Seeded Arogya doctors should be preserved');

  // Register a brand-new doctor from HR Payroll
  const emp = api.hrPayroll.addEmployee(admin, {
    fullName: 'Dr. Anjali Kapoor',
    roleTitle: 'Consultant Cardiologist',
    department: 'Cardiology',
    mobile: '9825011901',
    email: 'anjali.kapoor@arogyacare.in',
    branchId: 'br-ahm',
    registerAsDoctor: true,
    basicSalaryPaise: 14000000,
    hraPaise: 4900000,
    allowancesPaise: 300000,
    pfApplicable: true,
    esicApplicable: false,
    professionalTaxPaise: 20000,
    revenueSharePercent: 20,
    licenceType: 'NMC / Gujarat Medical Council',
    licenceNumber: 'GMC-99102',
    licenceExpiryDate: '2028-12-31',
  });

  assert.ok(emp.linkedUserId, 'HR doctor must link to a canonical User ID');
  const linkedUser = db.users.find((u) => u.id === emp.linkedUserId)!;
  assert.equal(linkedUser.departmentName, 'Cardiology');
  assert.equal(linkedUser.isActive, true);

  const mem = db.memberships.find((m) => m.userId === linkedUser.id)!;
  assert.equal(mem.branchId, 'br-ahm');
  assert.ok(mem.allowedBranchIds.includes('br-ahm'));

  // Doctor is registered in directory (without OPD schedule yet) -> NOT in bookable OPD dropdown until scheduled
  const regDocs = api.opd.getRegisteredDoctors(admin, { branchId: 'br-ahm' });
  const regEntry = regDocs.find((d) => d.doctorId === linkedUser.id);
  assert.ok(regEntry, 'Registered doctor must appear in registered doctors directory & leave dropdown');
  assert.equal(regEntry.hasSchedule, false);
  assert.equal(
    api.opd.getBookableSchedules(admin, 'br-ahm').some((s) => s.doctorId === linkedUser.id),
    false,
    'Unscheduled doctor must not appear in bookable OPD dropdown'
  );

  // Duplicate email, duplicate linkedUserId, and duplicate mobile are blocked
  assert.throws(
    () =>
      api.hrPayroll.addEmployee(admin, {
        fullName: 'Dr. Duplicate Email',
        roleTitle: 'Consultant',
        department: 'Cardiology',
        mobile: '9825011999',
        email: 'anjali.kapoor@arogyacare.in',
        registerAsDoctor: true,
        basicSalaryPaise: 10000000,
        hraPaise: 0,
        allowancesPaise: 0,
        pfApplicable: true,
        esicApplicable: false,
        professionalTaxPaise: 20000,
        revenueSharePercent: 10,
      }),
    ValidationError
  );

  assert.throws(
    () =>
      api.hrPayroll.addEmployee(admin, {
        fullName: 'Dr. Duplicate Link',
        roleTitle: 'Consultant',
        department: 'Cardiology',
        mobile: '9825011998',
        email: 'dup.link@arogyacare.in',
        linkedUserId: linkedUser.id,
        registerAsDoctor: true,
        basicSalaryPaise: 10000000,
        hraPaise: 0,
        allowancesPaise: 0,
        pfApplicable: true,
        esicApplicable: false,
        professionalTaxPaise: 20000,
        revenueSharePercent: 10,
      }),
    ValidationError
  );

  assert.throws(
    () =>
      api.admin.registerDoctor(admin, {
        fullName: 'Dr. Duplicate Mobile',
        email: 'dup.mobile@arogyacare.in',
        mobile: '9825011901',
        designation: 'Consultant',
        departmentName: 'Cardiology',
        branchId: 'br-ahm',
      }),
    ValidationError
  );
});

test('Linking an existing staff user as Doctor updates existing record without duplicating User or HrEmployee', () => {
  const db = setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');

  // Create a normal non-doctor staff user first
  const staff = api.admin.createUser(admin, {
    fullName: 'Dr. Mehul Shah',
    email: 'mehul.shah@arogyacare.in',
    mobile: '9825011905',
    designation: 'Resident Physician',
    departmentName: 'General Medicine',
    hospitalId: 'hosp-arogya-1',
    branchId: 'br-ahm',
    allowedBranchIds: ['br-ahm'],
    roleIds: ['role-ten-arogya-resident'],
  });

  const userCountBefore = db.users.length;
  const linked = api.admin.registerDoctor(admin, {
    existingUserId: staff.id,
    departmentName: 'General Medicine',
    branchId: 'br-ahm',
    designation: 'Consultant Physician',
    licenceNumber: 'GMC-77889',
  });

  assert.equal(linked.user.id, staff.id);
  assert.equal(db.users.length, userCountBefore, 'Must not create a duplicate User row');
  assert.ok(linked.hrEmployee, 'Must create or link HrEmployee');
  assert.equal(
    db.hrEmployees.filter((e) => e.linkedUserId === staff.id).length,
    1,
    'Exactly one HrEmployee linked to canonical user'
  );
});

test('Create Doctor OPD Schedule integrates with OPD booking, arrival charges, leave management, and enforces duplicates/branch/department', () => {
  const db = setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');

  const reg = api.admin.registerDoctor(admin, {
    fullName: 'Dr. Harshita Desai',
    email: 'harshita.desai@arogyacare.in',
    mobile: '9825011912',
    designation: 'Senior Cardiologist',
    departmentName: 'Cardiology',
    branchId: 'br-ahm',
    allowedBranchIds: ['br-ahm'],
    licenceNumber: 'GMC-88112',
  });

  const cardService = db.services.find(
    (s) => s.tenantId === 'ten-arogya' && s.category === 'consultation' && s.departmentName === 'Cardiology'
  )!;

  // Invalid department for branch rejected
  assert.throws(
    () =>
      api.opd.createSchedule(admin, {
        doctorId: reg.user.id,
        branchId: 'br-ahm',
        departmentName: 'Nonexistent Specialty',
        roomNumber: 'OPD-9',
        workingDays: ['Mon', 'Wed', 'Fri'],
        sessions: [{ label: 'Morning', startTime: '09:00', endTime: '12:00' }],
        slotLengthMinutes: 15,
        overbookLimit: 1,
        followUpFreeDays: 10,
        consultationServiceId: cardService.id,
      }),
    ValidationError
  );

  // Branch outside doctor allowedBranchIds rejected
  assert.throws(
    () =>
      api.opd.createSchedule(admin, {
        doctorId: reg.user.id,
        branchId: 'br-srt',
        departmentName: 'Cardiology',
        roomNumber: 'SRT-9',
        workingDays: ['Mon'],
        sessions: [{ label: 'Morning', startTime: '09:00', endTime: '12:00' }],
        slotLengthMinutes: 15,
        overbookLimit: 1,
        followUpFreeDays: 7,
        consultationServiceId: cardService.id,
      }),
    ValidationError
  );

  // Create valid schedule
  const sch = api.opd.createSchedule(admin, {
    doctorId: reg.user.id,
    branchId: 'br-ahm',
    departmentName: 'Cardiology',
    roomNumber: 'OPD-9',
    workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
    sessions: [{ label: 'Morning Cardiac Clinic', startTime: '10:00', endTime: '12:00' }],
    slotLengthMinutes: 20,
    overbookLimit: 1,
    followUpFreeDays: 10,
    consultationServiceId: cardService.id,
  });

  // Duplicate schedule for same doctor + branch blocked
  assert.throws(
    () =>
      api.opd.createSchedule(admin, {
        doctorId: reg.user.id,
        branchId: 'br-ahm',
        departmentName: 'Cardiology',
        roomNumber: 'OPD-10',
        workingDays: ['Sat'],
        sessions: [{ label: 'Evening', startTime: '16:00', endTime: '18:00' }],
        slotLengthMinutes: 15,
        overbookLimit: 0,
        followUpFreeDays: 7,
        consultationServiceId: cardService.id,
      }),
    ValidationError
  );

  // Newly scheduled doctor appears in OPD bookable dropdown and generates 20m slots
  const bookable = api.opd.getBookableSchedules(reception, 'br-ahm');
  assert.ok(bookable.some((s) => s.doctorId === reg.user.id && s.id === sch.id));

  const mondayDate = nextWeekdayISO(1); // Monday
  const avail = api.opd.getAvailableSlots(reception, reg.user.id, mondayDate);
  assert.equal(avail.slots.length, 6, '10:00-12:00 at 20-min slots = 6 slots');
  assert.equal(avail.slots[0].time, '10:00');

  // Book and arrive -> uses Cardiology consultation service tariff (₹1,200 = 120000 paise)
  const patient = api.patients.search(reception, 'Aarav Vyas')[0];
  const apt = api.opd.bookAppointment(reception, {
    patientId: patient.id,
    doctorId: reg.user.id,
    appointmentDate: mondayDate,
    slotTime: '10:00',
    source: 'reception',
    visitType: 'new',
    arriveImmediately: true,
  });
  assert.equal(apt.departmentName, 'Cardiology');
  const chg = db.charges.find((c) => c.id === apt.chargeId)!;
  assert.equal(chg.serviceId, cardService.id);
  assert.equal(chg.unitPricePaise, 120000);

  // Mark leave for registered doctor -> blocks slots and booking on next Wednesday
  const wednesdayDate = nextWeekdayISO(3);
  api.opd.addLeave(admin, {
    doctorId: reg.user.id,
    doctorName: reg.user.fullName,
    date: wednesdayDate,
    kind: 'leave',
    reason: 'Cardiac symposium',
  });
  const wedAvail = api.opd.getAvailableSlots(reception, reg.user.id, wednesdayDate);
  assert.equal(wedAvail.slots.length, 0);
  assert.throws(
    () =>
      api.opd.bookAppointment(reception, {
        patientId: patient.id,
        doctorId: reg.user.id,
        appointmentDate: wednesdayDate,
        slotTime: '10:20',
        source: 'reception',
        visitType: 'new',
      }),
    ValidationError
  );
});

test('Inactive doctor or paused schedule is excluded from OPD dropdown and blocked from slots & booking', () => {
  setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const patientSession = api.auth.login('patient@arogyacare.in', 'demo123');

  const reg = api.admin.registerDoctor(admin, {
    fullName: 'Dr. Rakesh Solanki',
    email: 'rakesh.solanki@arogyacare.in',
    mobile: '9825011920',
    designation: 'Consultant Physician',
    departmentName: 'General Medicine',
    branchId: 'br-ahm',
  });

  const sch = api.opd.createSchedule(admin, {
    doctorId: reg.user.id,
    branchId: 'br-ahm',
    departmentName: 'General Medicine',
    roomNumber: 'OPD-11',
    workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    sessions: [{ label: 'Morning', startTime: '09:00', endTime: '12:00' }],
    slotLengthMinutes: 15,
    overbookLimit: 1,
    followUpFreeDays: 7,
    consultationServiceId: 'srv-ten-arogya-1',
  });

  // Active initially
  assert.ok(api.opd.getBookableSchedules(reception, 'br-ahm').some((s) => s.doctorId === reg.user.id));
  assert.ok(
    api.patientPortal.getPortalDashboard(patientSession).doctors.some((d) => d.doctorId === reg.user.id)
  );

  // Deactivate via HR status -> synced to User.isActive = false and excluded everywhere
  api.hrPayroll.updateEmployeeStatus(admin, reg.hrEmployee!.id, 'inactive');
  assert.equal(
    api.opd.getBookableSchedules(reception, 'br-ahm').some((s) => s.doctorId === reg.user.id),
    false
  );
  assert.equal(
    api.patientPortal.getPortalDashboard(patientSession).doctors.some((d) => d.doctorId === reg.user.id),
    false
  );
  const monday = nextWeekdayISO(1);
  assert.equal(api.opd.getAvailableSlots(reception, reg.user.id, monday).slots.length, 0);

  const patient = api.patients.search(reception, 'Aarav Vyas')[0];
  assert.throws(
    () =>
      api.opd.bookAppointment(reception, {
        patientId: patient.id,
        doctorId: reg.user.id,
        appointmentDate: monday,
        slotTime: '09:00',
        source: 'reception',
        visitType: 'new',
      }),
    ValidationError
  );

  // Reactivating restores availability
  api.hrPayroll.updateEmployeeStatus(admin, reg.hrEmployee!.id, 'active');
  assert.ok(api.opd.getBookableSchedules(reception, 'br-ahm').some((s) => s.doctorId === reg.user.id));

  // Pausing schedule directly also excludes doctor & blocks booking
  api.opd.saveSchedule(admin, sch.id, { isActive: false });
  assert.equal(
    api.opd.getBookableSchedules(reception, 'br-ahm').some((s) => s.doctorId === reg.user.id),
    false
  );
  assert.throws(
    () =>
      api.opd.bookAppointment(reception, {
        patientId: patient.id,
        doctorId: reg.user.id,
        appointmentDate: monday,
        slotTime: '09:00',
        source: 'reception',
        visitType: 'new',
      }),
    ValidationError
  );
});

test('RBAC, tenant isolation, and audit logs enforced on Doctor Registration & Schedule creation', () => {
  const db = setupFreshDb();
  const arogyaAdmin = api.auth.login('admin@arogyacare.in', 'demo123');
  const arogyaRec = api.auth.login('reception@arogyacare.in', 'demo123');
  const suryaOwner = api.auth.login('owner@suryahealth.in', 'demo123');

  // Reception cannot register doctors or create master OPD schedules
  assert.throws(
    () =>
      api.admin.registerDoctor(arogyaRec, {
        fullName: 'Dr. Unauthorized',
        email: 'unauth@arogyacare.in',
        mobile: '9825011990',
        designation: 'Consultant',
        departmentName: 'General Medicine',
        branchId: 'br-ahm',
      }),
    ForbiddenError
  );

  assert.throws(
    () =>
      api.opd.createSchedule(arogyaRec, {
        doctorId: 'usr-arogya-doc1',
        branchId: 'br-ahm',
        departmentName: 'General Medicine',
        roomNumber: 'OPD-99',
        workingDays: ['Mon'],
        sessions: [{ label: 'AM', startTime: '09:00', endTime: '11:00' }],
        slotLengthMinutes: 15,
        overbookLimit: 0,
        followUpFreeDays: 7,
        consultationServiceId: 'srv-ten-arogya-1',
      }),
    ForbiddenError
  );

  // Cross-tenant isolation: Surya owner cannot create schedule for Arogya doctor
  assert.throws(
    () =>
      api.opd.createSchedule(suryaOwner, {
        doctorId: 'usr-arogya-doc1',
        branchId: 'br-pun',
        departmentName: 'Interventional Cardiology',
        roomNumber: 'CCU-9',
        workingDays: ['Mon'],
        sessions: [{ label: 'AM', startTime: '09:00', endTime: '11:00' }],
        slotLengthMinutes: 15,
        overbookLimit: 0,
        followUpFreeDays: 7,
        consultationServiceId: 'srv-ten-surya-1',
      }),
    TenantIsolationError
  );

  // Audit entries recorded for doctor registration and schedule creation
  const reg = api.admin.registerDoctor(arogyaAdmin, {
    fullName: 'Dr. Audit Check',
    email: 'audit.doc@arogyacare.in',
    mobile: '9825011933',
    designation: 'Consultant',
    departmentName: 'General Medicine',
    branchId: 'br-ahm',
  });
  const sch = api.opd.createSchedule(arogyaAdmin, {
    doctorId: reg.user.id,
    branchId: 'br-ahm',
    departmentName: 'General Medicine',
    roomNumber: 'OPD-12',
    workingDays: ['Mon'],
    sessions: [{ label: 'AM', startTime: '09:00', endTime: '11:00' }],
    slotLengthMinutes: 15,
    overbookLimit: 0,
    followUpFreeDays: 7,
    consultationServiceId: 'srv-ten-arogya-1',
  });

  assert.ok(
    db.auditEvents.some(
      (a) => a.tenantId === 'ten-arogya' && a.resource === 'users' && a.recordId === reg.user.id
    )
  );
  assert.ok(
    db.auditEvents.some(
      (a) => a.tenantId === 'ten-arogya' && a.resource === 'doctor_schedules' && a.recordId === sch.id
    )
  );
});
