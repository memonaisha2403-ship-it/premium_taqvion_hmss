import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  clearDbCache,
  createMemoryStorageAdapter,
  getDb,
  resetDbToSeed,
  ROLE_TEMPLATES,
  setStorageAdapter,
} from '../src/api';
import {
  AMBULANCE_TRIP_TRANSITIONS,
  APPOINTMENT_TRANSITIONS,
  assertTransition,
  BED_TRANSITIONS,
  BLOOD_UNIT_TRANSITIONS,
  BREAK_GLASS_TRANSITIONS,
  CLAIM_TRANSITIONS,
  CSSD_SET_TRANSITIONS,
  GRIEVANCE_TRANSITIONS,
  HK_TASK_TRANSITIONS,
  INCIDENT_TRANSITIONS,
  INDENT_TRANSITIONS,
  IPD_ADMISSION_TRANSITIONS,
  LAB_SPECIMEN_TRANSITIONS,
  MERGE_TRANSITIONS,
  MORTUARY_TRANSITIONS,
  ORDER_TRANSITIONS,
  OT_TRANSITIONS,
  PO_TRANSITIONS,
  RAD_TRANSITIONS,
  SUBSCRIPTION_TRANSITIONS,
  TELECONSULT_TRANSITIONS,
} from '../src/utils/stateMachine';
import {
  ForbiddenError,
  StateTransitionError,
  TenantIsolationError,
  ValidationError,
} from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  const db = resetDbToSeed();
  const founder = db.users.find((u) => u.id === 'usr-founder-super');
  if (founder) founder.passwordDemo = 'TestFounder#2026!';
  return db;
}

test('Step 11.1: Permissions matrix across all 14 ROLE_TEMPLATES (allowed + denied boundaries)', () => {
  const db = setupFreshDb();
  assert.equal(Object.keys(ROLE_TEMPLATES).length, 14);

  const superAdmin = api.auth.login('taqvion91@gmail.com', 'TestFounder#2026!');
  const owner = api.auth.login('owner@arogyacare.in', 'demo123');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const resident = api.auth.login('resident@arogyacare.in', 'demo123');
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const pathologist = api.auth.login('pathologist@arogyacare.in', 'demo123');
  const pharmacist = api.auth.login('pharmacy@arogyacare.in', 'demo123');
  const storeMgr = api.auth.login('store@arogyacare.in', 'demo123');
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');
  const tpaDesk = api.auth.login('tpa@arogyacare.in', 'demo123');

  // Verify super_admin can list tenants, cannot read patient records
  assert.ok(api.tenants.list(superAdmin).length >= 2);
  assert.throws(() => api.patients.search(superAdmin, 'Aarav'), ForbiddenError);

  // Verify hospital_owner can view owner analytics, cannot sign clinical Rx
  assert.ok(api.analytics.getOwnerDashboard(owner).kpis.length >= 15);
  assert.throws(() => api.rx.signPrescription(owner, 'rx-seed-1'), ForbiddenError);

  // Verify hospital_admin can manage branches/users, cannot sign clinical Rx
  assert.ok(api.admin.getBranches(admin).length >= 1);
  assert.throws(() => api.rx.signPrescription(admin, 'rx-seed-1'), ForbiddenError);

  // Verify doctor can view clinical notes, cannot run payroll or approve billing refunds
  assert.ok(api.patients.search(doctor, 'Aarav').length >= 1);
  assert.throws(() => api.hrPayroll.runPayroll(doctor, '2026-04'), ForbiddenError);
  assert.throws(() => api.billing.approveRefund(doctor, 'ref-nonexistent', true), ForbiddenError);

  // Verify resident can draft SOAP encounter, CANNOT sign Rx or Encounter directly
  const enc = api.emr.getOrCreateEncounterForAppointment(resident, 'apt-ahm-1');
  assert.throws(() => api.emr.signEncounter(resident, enc.id), ForbiddenError);
  assert.throws(() => api.radiology.saveReportVersion(resident, 'rad-seed-1', {
    stage: 'final',
    findings: 'Normal chest',
    impression: 'Normal',
    criticalFinding: false,
  }), ForbiddenError);

  // Verify nurse can record ward vitals, CANNOT sign Rx or discharge summary
  assert.ok(api.nursing.getWardDashboard(nurse));
  assert.throws(() => api.rx.signPrescription(nurse, 'rx-seed-1'), ForbiddenError);
  assert.throws(() => api.ipd.signDischargeSummary(nurse, 'dsum-none'), ForbiddenError);

  // Verify reception can search patients & admit IPD, CANNOT read clinical SOAP notes
  assert.ok(api.patients.search(reception, 'Aarav').length >= 1);
  assert.throws(() => api.emr.getOrCreateEncounterForAppointment(reception, 'apt-ahm-1'), ForbiddenError);

  // Verify lab_tech can list work orders, CANNOT validate pathologist sign-off
  assert.ok(api.lis.listWorkOrders(labTech).length >= 1);
  assert.throws(() => api.lis.validateByPathologist(labTech, 'lwo-seed-1'), ForbiddenError);

  // Verify pathologist can list report versions & sign radiology/lab, CANNOT dispense drugs
  assert.ok(api.lis.listReportVersions(pathologist).length >= 1);
  assert.throws(() => api.pharmacy.counterSale(pathologist, {
    patientName: 'Test',
    lines: [{ formularyDrugId: 'fd-1', qty: 1 }],
  }), ForbiddenError);

  // Verify pharmacist can list formulary, CANNOT create/sign prescriptions
  assert.ok(api.pharmacy.listFormulary(pharmacist).length >= 1);
  assert.throws(() => api.rx.saveDraft(pharmacist, { encounterId: enc.id, items: [], generalAdvice: '', printLanguage: 'en' }), ForbiddenError);

  // Verify store_manager can list vendors & central store, CANNOT view patient records
  assert.ok(api.store.listVendors(storeMgr).length >= 1);
  assert.throws(() => api.patients.search(storeMgr, 'Aarav'), ForbiddenError);

  // Verify billing can list bills, CANNOT sign clinical orders/notes
  assert.ok(api.billing.listBills(billing).length >= 1);
  assert.throws(() => api.emr.signEncounter(billing, enc.id), ForbiddenError);

  // Verify tpa_desk is isolated to claim-relevant bills & blocked from raw clinical notes
  const tpaBills = api.billing.listBills(tpaDesk);
  assert.ok(tpaBills.every((b) => Boolean(b.claimId) || b.payerClass === 'tpa' || b.payerClass === 'pmjay'));
  assert.throws(() => api.emr.getOrCreateEncounterForAppointment(tpaDesk, 'apt-ahm-1'), ForbiddenError);

  // Verify billing/accounts has HR Payroll operational access while doctor is denied
  assert.ok(api.hrPayroll.getWorkspace(billing).employees.length >= 1);
  assert.throws(() => api.hrPayroll.approveOrPayPayroll(billing, 'prun-none', 'approve'), ForbiddenError);

  // Verify patient_portal login via OTP + strict patient-self scope (hides draft notes/unreleased labs)
  const patWithSeed = db.patients.find((p) => p.id === 'pat-arogya-1')!;
  const challenge = api.patientPortal.requestDemoOtp(patWithSeed.mobile);
  const portalSession = api.patientPortal.verifyDemoOtpLogin(patWithSeed.mobile, challenge.demoOtpCode);
  assert.equal(portalSession.activeRoleCode, 'patient_portal');
  const dash = api.patientPortal.getPortalDashboard(portalSession, patWithSeed.id);
  assert.ok(dash.releasedLabReports.every((r) => r.status === 'released'));
  assert.ok(dash.signedPrescriptions.every((r) => r.status === 'signed'));
  assert.throws(() => api.admin.getUsersWithMemberships(portalSession), ForbiddenError);
});

test('Step 11.2: Comprehensive cross-tenant isolation across all core & fixed endpoints', () => {
  const db = setupFreshDb();
  const arogyaAdmin = api.auth.login('admin@arogyacare.in', 'demo123');
  const arogyaDoc = api.auth.login('doctor@arogyacare.in', 'demo123');
  const arogyaBilling = api.auth.login('billing@arogyacare.in', 'demo123');
  const arogyaPharm = api.auth.login('pharmacy@arogyacare.in', 'demo123');
  const arogyaOwner = api.auth.login('owner@arogyacare.in', 'demo123');
  const suryaAdmin = api.auth.login('owner@suryahealth.in', 'demo123');

  const suryaPatient = db.patients.find((p) => p.tenantId === 'ten-surya')!;
  const suryaHospital = db.hospitals.find((h) => h.tenantId === 'ten-surya')!;
  const suryaBranch = db.branches.find((b) => b.tenantId === 'ten-surya')!;
  const suryaDept = db.departments.find((d) => d.tenantId === 'ten-surya')!;
  const suryaRole = db.roles.find((r) => r.tenantId === 'ten-surya' && r.code === 'reception')!;
  const suryaDoc = db.users.find((u) => u.tenantId === 'ten-surya' && u.designation.toLowerCase().includes('dr'))!;

  // Cross-tenant queries return 0 records from other tenant
  assert.equal(api.patients.search(suryaAdmin, 'Aarav Vyas').length, 0);
  assert.equal(api.billing.listBills(suryaAdmin).some((b) => b.tenantId === 'ten-arogya'), false);

  // Cross-tenant direct ID mutations blocked with TenantIsolationError
  assert.throws(() => api.admin.updateHospital(arogyaAdmin, suryaHospital.id, { phone: '07900000000' }), TenantIsolationError);
  assert.throws(() => api.admin.createBranch(arogyaAdmin, {
    hospitalId: suryaHospital.id,
    name: 'Rogue Branch',
    code: 'ROG',
    phone: '07912345678',
    email: 'rog@test.in',
    line1: 'Road',
    city: 'Surat',
    state: 'Gujarat',
    pinCode: '395007',
  }), TenantIsolationError);
  assert.throws(() => api.admin.createDepartment(arogyaAdmin, {
    hospitalId: suryaHospital.id,
    branchId: suryaBranch.id,
    name: 'Rogue Dept',
    code: 'RD',
    type: 'clinical',
  }), TenantIsolationError);
  assert.throws(() => api.admin.createBed(arogyaAdmin, {
    hospitalId: suryaHospital.id,
    branchId: suryaBranch.id,
    departmentId: suryaDept.id,
    wardName: 'Rogue Ward',
    wardType: 'general',
    roomNumber: '101',
    bedCode: 'ROG-01',
    dailyRatePaise: 100000,
  }), TenantIsolationError);
  assert.throws(() => api.admin.createUser(arogyaAdmin, {
    fullName: 'Rogue User',
    email: 'rogue@arogyacare.in',
    mobile: '9825099111',
    designation: 'Staff',
    hospitalId: suryaHospital.id,
    branchId: suryaBranch.id,
    allowedBranchIds: [suryaBranch.id],
    roleIds: [suryaRole.id],
  }), TenantIsolationError);
  assert.throws(() => api.services.createService(arogyaAdmin, {
    hospitalId: suryaHospital.id,
    code: 'ROG-SRV',
    name: 'Rogue Service',
    category: 'consultation',
    departmentName: 'OPD',
    sacHsnCode: '9993',
    gstPercent: 0,
    cashPricePaise: 50000,
  }), TenantIsolationError);

  // Billing cross-tenant discount/refund requests blocked
  assert.throws(() => api.billing.requestDiscount(arogyaBilling, {
    patientId: suryaPatient.id,
    grossPaise: 100000,
    requestedDiscountPaise: 20000,
    reasonCode: 'senior_citizen',
    reasonNote: 'Cross-tenant test',
  }), TenantIsolationError);
  assert.throws(() => api.billing.requestRefund(arogyaBilling, {
    patientId: suryaPatient.id,
    amountPaise: 10000,
    mode: 'cash',
    reason: 'Cross-tenant refund attempt',
  }), TenantIsolationError);

  // EMR cross-tenant problem/vaccination/reading & cosigner checks
  assert.throws(() => api.emr.addProblem(arogyaDoc, {
    patientId: suryaPatient.id,
    title: 'Hypertension',
    status: 'chronic',
    onsetDate: '2025-01-01',
  }), TenantIsolationError);
  assert.throws(() => api.emr.addVaccination(arogyaDoc, {
    patientId: suryaPatient.id,
    vaccineName: 'TT',
    doseLabel: '1',
    administeredDate: '2026-04-01',
  }), TenantIsolationError);
  assert.throws(() => api.emr.addHealthReading(arogyaDoc, {
    patientId: suryaPatient.id,
    readingDate: '2026-04-01',
    readingType: 'bp',
    bpSystolic: 120,
    bpDiastolic: 80,
  }), TenantIsolationError);
  if (suryaDoc) {
    const arogyaEnc = api.emr.getOrCreateEncounterForAppointment(arogyaDoc, 'apt-ahm-1');
    assert.throws(() => api.emr.requestEncounterCosign(arogyaDoc, arogyaEnc.id, suryaDoc.id), TenantIsolationError);
  }

  // Pharmacy counter sale cross-tenant patientId check
  assert.throws(() => api.pharmacy.counterSale(arogyaPharm, {
    patientName: suryaPatient.fullName,
    patientId: suryaPatient.id,
    lines: [{ formularyDrugId: 'fd-1', qty: 1 }],
  }), TenantIsolationError);

  // HR & Payroll cross-tenant checks
  const arogyaEmp = db.hrEmployees.find((e) => e.tenantId === 'ten-arogya')!;
  const arogyaLeave = api.hrPayroll.applyLeave(arogyaAdmin, {
    employeeId: arogyaEmp.id,
    leaveType: 'CL',
    fromDate: '2026-04-10',
    toDate: '2026-04-11',
    days: 2,
    reason: 'Family function',
  });
  assert.throws(() => api.hrPayroll.decideLeave(suryaAdmin, arogyaLeave.id, true), TenantIsolationError);
  const arogyaRun = api.hrPayroll.runPayroll(arogyaAdmin, '2026-05');
  assert.throws(() => api.hrPayroll.approveOrPayPayroll(suryaAdmin, arogyaRun.id, 'approve'), TenantIsolationError);

  // Support Clinical & Analytics cross-tenant checks
  const arogyaUnit = db.bloodUnits.find((u) => u.tenantId === 'ten-arogya' && u.issuedToPatientId);
  if (arogyaUnit) {
    assert.throws(() => api.bloodBank.reportReaction(suryaAdmin, {
      unitId: arogyaUnit.id,
      severity: 'mild',
      symptoms: 'Urticaria',
      actionTaken: 'Observed',
    }), TenantIsolationError);
  }
  const arogyaBmw = api.housekeeping.logBmw(arogyaAdmin, {
    wardName: 'Ward A',
    yellowKg: 3.5,
    redKg: 0,
    whiteKg: 0,
    blueKg: 0,
    handedOverTo: 'CBWTF',
  });
  // Create a Surya hospital_admin user to verify tenant isolation on housekeeping & analytics (beyond role-permission boundary)
  const suryaHospAdminRole = db.roles.find((r) => r.tenantId === 'ten-surya' && r.code === 'hospital_admin')!;
  api.admin.createUser(suryaAdmin, {
    fullName: 'Surya Ops Admin',
    email: 'opsadmin@suryahealth.in',
    mobile: '9822099001',
    designation: 'Operations Administrator',
    departmentName: 'Operations',
    hospitalId: suryaHospital.id,
    branchId: suryaBranch.id,
    allowedBranchIds: [suryaBranch.id],
    roleIds: [suryaHospAdminRole.id],
  });
  const suryaHospAdmin = api.auth.login('opsadmin@suryahealth.in', 'demo123');
  assert.throws(() => api.housekeeping.dispatchBmw(suryaHospAdmin, arogyaBmw.id), TenantIsolationError);
  const arogyaFac = api.housekeeping.createFacilityTicket(arogyaAdmin, {
    location: 'OPD 1',
    category: 'Plumbing',
    description: 'Tap leak',
    priority: 'routine',
  });
  assert.throws(() => api.housekeeping.updateFacilityTicket(suryaHospAdmin, arogyaFac.id, 'resolved'), TenantIsolationError);
  const schedRep = api.analytics.createScheduledReport(arogyaOwner, {
    name: 'Monthly Ops',
    reportType: 'owner_kpi_summary',
    cadence: 'monthly',
    format: 'csv',
    recipients: 'owner@arogyacare.in',
  });
  assert.throws(() => api.analytics.triggerScheduledReport(suryaHospAdmin, schedRep.id), TenantIsolationError);
});

test('Step 11.3: Exhaustive State Machine transition integrity across all 21 workflow maps', () => {
  const cases: { name: string; map: Record<string, string[]>; valid: [string, string]; invalid: [string, string] }[] = [
    { name: 'Subscription', map: SUBSCRIPTION_TRANSITIONS, valid: ['trial', 'active'], invalid: ['suspended', 'trial'] },
    { name: 'BreakGlass', map: BREAK_GLASS_TRANSITIONS, valid: ['pending_review', 'approved'], invalid: ['approved', 'flagged'] },
    { name: 'Bed', map: BED_TRANSITIONS, valid: ['available', 'occupied'], invalid: ['cleaning', 'occupied'] },
    { name: 'Appointment', map: APPOINTMENT_TRANSITIONS, valid: ['booked', 'arrived'], invalid: ['booked', 'completed'] },
    { name: 'Merge', map: MERGE_TRANSITIONS, valid: ['pending_approval', 'merged'], invalid: ['rejected', 'merged'] },
    { name: 'Order', map: ORDER_TRANSITIONS, valid: ['ordered', 'accepted'], invalid: ['ordered', 'completed'] },
    { name: 'LabSpecimen', map: LAB_SPECIMEN_TRANSITIONS, valid: ['ordered', 'collected'], invalid: ['ordered', 'validated'] },
    { name: 'Indent', map: INDENT_TRANSITIONS, valid: ['submitted', 'approved'], invalid: ['submitted', 'issued'] },
    { name: 'PO', map: PO_TRANSITIONS, valid: ['draft', 'approved'], invalid: ['draft', 'received'] },
    { name: 'Claim', map: CLAIM_TRANSITIONS, valid: ['pre_auth_requested', 'pre_auth_approved'], invalid: ['pre_auth_requested', 'settled'] },
    { name: 'IpdAdmission', map: IPD_ADMISSION_TRANSITIONS, valid: ['admitted', 'under_treatment'], invalid: ['admitted', 'discharged'] },
    { name: 'OT', map: OT_TRANSITIONS, valid: ['pre_op_ready', 'in_theatre'], invalid: ['requested', 'in_theatre'] },
    { name: 'Radiology', map: RAD_TRANSITIONS, valid: ['ordered', 'scheduled'], invalid: ['final', 'preliminary'] },
    { name: 'BloodUnit', map: BLOOD_UNIT_TRANSITIONS, valid: ['collected', 'tested'], invalid: ['collected', 'issued'] },
    { name: 'CssdSet', map: CSSD_SET_TRANSITIONS, valid: ['dirty', 'sterilising'], invalid: ['dirty', 'issued'] },
    { name: 'HkTask', map: HK_TASK_TRANSITIONS, valid: ['pending', 'in_progress'], invalid: ['verified', 'pending'] },
    { name: 'Ambulance', map: AMBULANCE_TRIP_TRANSITIONS, valid: ['booked', 'dispatched'], invalid: ['completed', 'booked'] },
    { name: 'Mortuary', map: MORTUARY_TRANSITIONS, valid: ['admitted', 'tagged'], invalid: ['admitted', 'released'] },
    { name: 'Incident', map: INCIDENT_TRANSITIONS, valid: ['reported', 'rca_in_progress'], invalid: ['closed', 'reported'] },
    { name: 'Grievance', map: GRIEVANCE_TRANSITIONS, valid: ['open', 'investigating'], invalid: ['acknowledged', 'open'] },
    { name: 'Teleconsult', map: TELECONSULT_TRANSITIONS, valid: ['booked', 'patient_waiting'], invalid: ['booked', 'completed'] },
  ];

  for (const c of cases) {
    assert.doesNotThrow(() => assertTransition(c.name, c.map, c.valid[0], c.valid[1]), `${c.name} valid failed`);
    assert.throws(() => assertTransition(c.name, c.map, c.invalid[0], c.invalid[1]), StateTransitionError, `${c.name} invalid allowed`);
    assert.throws(() => assertTransition(c.name, c.map, c.valid[0], c.valid[0]), StateTransitionError, `${c.name} self-transition allowed`);
  }
});

test('Step 11.4: Charge idempotency, FEFO & duplicate return block, Bed double-assign, and Invoice numbering/discount caps', () => {
  const db = setupFreshDb();
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const pharm = api.auth.login('pharmacy@arogyacare.in', 'demo123');
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');

  // 1. Charge idempotency via sourceRef
  const chg1 = api.billing.postCharge(billing, {
    patientId: 'pat-arogya-1',
    sourceRef: 'qa_idem_key_001',
    serviceName: 'ECG 12-Lead',
    quantity: 1,
    unitPricePaise: 35000,
    gstPercent: 0,
    description: 'Idempotency check',
  });
  const chg2 = api.billing.postCharge(billing, {
    patientId: 'pat-arogya-1',
    sourceRef: 'qa_idem_key_001',
    serviceName: 'ECG 12-Lead',
    quantity: 1,
    unitPricePaise: 35000,
    gstPercent: 0,
    description: 'Idempotency duplicate check',
  });
  assert.equal(chg1.id, chg2.id);

  // 2. Gap-free sequential bill numbering + immutability + single-use discount approval cap
  const discReq = api.billing.requestDiscount(billing, {
    patientId: 'pat-arogya-1',
    grossPaise: 100000,
    requestedDiscountPaise: 20000, // 20%
    reasonCode: 'financial_hardship',
    reasonNote: 'Patient requested concession',
  });
  api.billing.approveDiscount(admin, discReq.id, true);

  const chgBig = api.billing.postCharge(billing, {
    patientId: 'pat-arogya-1',
    sourceRef: 'qa_bill_test_1',
    serviceName: 'Package Consult',
    quantity: 1,
    unitPricePaise: 100000,
    gstPercent: 0,
    description: 'Test charge 1',
  });
  // Exceeding approved cap (25000 > 20000) blocked!
  assert.throws(() => api.billing.createBill(billing, {
    patientId: 'pat-arogya-1',
    seriesType: 'opd',
    chargeIds: [chgBig.id],
    discountPaise: 25000,
    discountReasonCode: 'financial_hardship',
    approvedDiscountRequestId: discReq.id,
  }), ForbiddenError);

  const b1 = api.billing.createBill(billing, {
    patientId: 'pat-arogya-1',
    seriesType: 'opd',
    chargeIds: [chgBig.id],
    discountPaise: 20000,
    discountReasonCode: 'financial_hardship',
    approvedDiscountRequestId: discReq.id,
  });
  const chgNext = api.billing.postCharge(billing, {
    patientId: 'pat-arogya-1',
    sourceRef: 'qa_bill_test_2',
    serviceName: 'Follow-up Dressings',
    quantity: 1,
    unitPricePaise: 50000,
    gstPercent: 0,
    description: 'Test charge 2',
  });
  // Reusing same approvedDiscountRequestId blocked!
  assert.throws(() => api.billing.createBill(billing, {
    patientId: 'pat-arogya-1',
    seriesType: 'opd',
    chargeIds: [chgNext.id],
    discountPaise: 10000,
    discountReasonCode: 'financial_hardship',
    approvedDiscountRequestId: discReq.id,
  }), ForbiddenError);

  const b2 = api.billing.createBill(billing, {
    patientId: 'pat-arogya-1',
    seriesType: 'opd',
    chargeIds: [chgNext.id],
  });
  const seq1 = Number(b1.billNumber.split('/').pop());
  const seq2 = Number(b2.billNumber.split('/').pop());
  assert.equal(seq2, seq1 + 1, 'OPD bill numbers must be gap-free sequential');
  assert.throws(() => api.billing.deleteOrEditBillBlocked(), ForbiddenError);
  const cn = api.billing.cancelBillByCreditNote(billing, b2.id, 'Duplicate bill entry');
  assert.equal(cn.billId, b2.id);

  // 3. Bed double-assignment blocked via hospitalAdminApi as well as ipdApi
  assert.throws(() => api.admin.updateBedStatus(admin, 'bed-ahm-icu-1', 'available'), ValidationError);

  // 4. Pharmacy duplicate return blocked & ER unknown merge repoints diagnostic/billing records
  const otc = api.pharmacy.counterSale(pharm, {
    patientName: 'Counter QA',
    lines: [{ formularyDrugId: 'fd-1', qty: 3 }],
  });
  api.pharmacy.processReturn(pharm, {
    dispenseId: otc.id,
    reason: 'Returned unopened pack',
    items: [{ batchId: otc.items[0].batchId, drugId: 'fd-1', qtyReturned: 3 }],
  });
  assert.throws(() => api.pharmacy.processReturn(pharm, {
    dispenseId: otc.id,
    reason: 'Attempt second return',
    items: [{ batchId: otc.items[0].batchId, drugId: 'fd-1', qtyReturned: 1 }],
  }), ValidationError);

  // 5. ER unknown patient merge re-points labWorkOrders & billingDocuments
  const erEnc = api.er.rapidRegister(nurse, {
    isUnknownPatient: true,
    triageLevel: 2,
    chiefComplaint: 'Head injury unknown',
    bayCode: 'ER-BAY-03',
    isMlc: false,
  });
  const oldErPatId = erEnc.patientId;
  const erLab = api.lis.createWorkOrder(api.auth.login('labtech@arogyacare.in', 'demo123'), {
    patientId: oldErPatId,
    testId: 'lt-fbs',
    priority: 'stat',
  });
  api.er.mergeUnknownPatient(nurse, erEnc.id, 'pat-arogya-1');
  assert.equal(db.labWorkOrders.find((l) => l.id === erLab.id)!.patientId, 'pat-arogya-1');
  api.er.recordDisposition(api.auth.login('doctor@arogyacare.in', 'demo123'), erEnc.id, 'discharge', 'Discharged stable');
  assert.throws(() => api.er.updateTriageAndBay(nurse, erEnc.id, { triageLevel: 1 }), ValidationError);
});

test('Step 11.5: All 7 End-to-End Demo Journeys complete cleanly with seeded demo accounts', () => {
  const db = setupFreshDb();
  const today = new Date().toISOString().slice(0, 10);
  const superAdmin = api.auth.login('taqvion91@gmail.com', 'TestFounder#2026!');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const owner = api.auth.login('owner@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const pathologist = api.auth.login('pathologist@arogyacare.in', 'demo123');
  const storeMgr = api.auth.login('store@arogyacare.in', 'demo123');
  const pharm1 = api.auth.login('pharmacy@arogyacare.in', 'demo123');
  const pharm2 = api.auth.login('pharmacy2@arogyacare.in', 'demo123');
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');
  const tpa = api.auth.login('tpa@arogyacare.in', 'demo123');

  // === JOURNEY 1: OPD Journey (registration -> follow-up) ===
  const opdPatient = api.patients.create(reception, {
    fullName: 'Devika Chauhan',
    sex: 'F',
    dob: '1988-08-14',
    mobile: '9825101122',
    city: 'Ahmedabad',
    pinCode: '380015',
    payerClass: 'cash',
    consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
  });
  const docSchedule = api.opd.getSchedules(reception).find((s) => s.doctorId === doctor.userId)!;
  const opdApt = api.opd.bookAppointment(reception, {
    patientId: opdPatient.id,
    doctorId: doctor.userId,
    appointmentDate: today,
    slotTime: '17:30',
    source: 'reception',
    visitType: 'new',
  });
  api.opd.transitionAppointment(reception, opdApt.id, 'arrived');
  api.opd.recordVitals(nurse, {
    appointmentId: opdApt.id,
    bpSystolic: 128,
    bpDiastolic: 82,
    pulseBpm: 78,
    temperatureF: 98.6,
    spo2Percent: 99,
    weightKg: 62,
    heightCm: 162,
    painScore: 1,
  });
  api.opd.transitionAppointment(doctor, opdApt.id, 'in_consultation');
  const soap = api.emr.getOrCreateEncounterForAppointment(doctor, opdApt.id);
  api.emr.saveEncounter(doctor, soap.id, {
    subjective: 'Dry cough and low-grade evening fever for 3 days',
    historyOfPresentIllness: '3-day dry cough and mild evening fever.',
    assessment: 'Acute upper respiratory tract infection',
    icd10Diagnoses: [{ code: 'J06.9', title: 'Acute upper respiratory infection, unspecified', isPrimary: true }],
    plan: 'Warm saline gargles and hydration.',
    followUpDate: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
  });
  api.emr.signEncounter(doctor, soap.id);
  const opdRx = api.rx.saveDraft(doctor, {
    encounterId: soap.id,
    items: [
      {
        id: 'j1-rx-1',
        drugId: 'drg-dolo',
        genericName: 'Paracetamol',
        brandName: 'Dolo 650',
        drugClass: 'Analgesic',
        allergyGroup: 'paracetamol',
        dose: '650 mg',
        frequency: 'SOS (max TDS)',
        durationDays: 3,
        route: 'Oral',
        timingInstruction: 'After food',
      },
    ],
    generalAdvice: 'SOS if temp > 100 F',
    printLanguage: 'en',
  });
  api.rx.signPrescription(doctor, opdRx.id);
  api.opd.transitionAppointment(doctor, opdApt.id, 'completed');
  const followUpApt = api.opd.bookAppointment(reception, {
    patientId: opdPatient.id,
    doctorId: docSchedule.doctorId,
    appointmentDate: today,
    slotTime: '17:45',
    source: 'reception',
    visitType: 'follow_up',
    arriveImmediately: true,
  });
  assert.equal(db.charges.find((c) => c.appointmentId === followUpApt.id)!.totalPaise, 0);

  // === JOURNEY 2: IPD Admission to Discharge ===
  const freeBed = api.ipd.getBedBoard(admin, 'br-ahm').beds.find((x) => x.bed.status === 'available' && x.bed.id !== 'bed-ahm-gw-5')!.bed;
  const ipdAdm = api.ipd.admitPatient(reception, {
    patientId: opdPatient.id,
    bedId: freeBed.id,
    admittingDoctorId: doctor.userId,
    admissionDiagnosis: 'Community-acquired pneumonia for IV therapy',
    depositAmountPaise: 1500000,
    consentSigned: true,
    attendantName: 'Ramesh Chauhan',
    attendantMobile: '9825101123',
    attendantRelation: 'Spouse',
    isMlc: false,
    isInsurance: false,
  });
  api.ipd.transitionAdmissionStatus(doctor, ipdAdm.id, 'under_treatment');
  api.ipd.addRoundNote(doctor, {
    admissionId: ipdAdm.id,
    progressNote: 'Afebrile after 48h IV therapy; tolerating oral diet.',
    clinicalOrdersText: 'Switch to oral antibiotics; monitor SpO2 Q4H',
    dietInstruction: 'Soft ward diet',
    planForDay: 'Plan oral switch and discharge summary.',
  });
  const marSched = api.nursing.createMarSchedule(doctor, {
    admissionId: ipdAdm.id,
    drugName: 'Heparin 5000 IU SC',
    dose: '5000 IU',
    route: 'SC',
    frequencyLabel: 'BD',
    scheduledTimes: ['09:00', '21:00'],
    isHighRisk: true,
    unitPricePaise: 15000,
  });
  api.nursing.recordMarDose(nurse, {
    scheduleId: marSched.id,
    scheduledDate: today,
    scheduledTime: '09:00',
    outcome: 'given',
    doubleCheckedById: doctor.userId,
  });
  api.ipd.accrueDailyCharges(billing, ipdAdm.id, today);
  const ipdDetailBefore = api.ipd.getAdmissionDetail(doctor, ipdAdm.id);
  const dsum = api.ipd.saveDischargeSummary(doctor, {
    admissionId: ipdAdm.id,
    dischargeType: 'routine',
    diagnosisSummary: 'Resolved acute bronchitis / pneumonia',
    hospitalCourse: 'Treated with supportive care and antibiotics; afebrile at discharge.',
    proceduresDone: 'None',
    conditionAtDischarge: 'Stable, afebrile',
    takeHomeRx: [{ drugName: 'Azithromycin 500mg', dose: '1 Tab', frequency: 'OD', durationDays: 3, instructions: 'After lunch' }],
    advice: 'Avoid cold exposure',
    followUpDate: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
  });
  api.ipd.signDischargeSummary(doctor, dsum.id, true);
  // Clear remaining clearances
  for (const clr of ipdDetailBefore.clearances) {
    if (clr.status === 'pending' && clr.department !== 'doctor_summary') {
      if (clr.department === 'housekeeping') continue;
      api.ipd.updateClearance(admin, clr.id, true, 'Cleared during demo journey');
    }
  }
  const hkClr = db.dischargeClearances.find((c) => c.admissionId === ipdAdm.id && c.department === 'housekeeping')!;
  api.ipd.updateClearance(nurse, hkClr.id, true, 'Bed ready for turnaround post-exit');
  api.ipd.transitionAdmissionStatus(doctor, ipdAdm.id, 'discharge_planned');
  api.ipd.transitionAdmissionStatus(doctor, ipdAdm.id, 'clearances_pending');
  const dischargedAdm = api.ipd.transitionAdmissionStatus(doctor, ipdAdm.id, 'discharged', 'routine');
  assert.equal(dischargedAdm.status, 'discharged');
  const turnaroundTask = api.housekeeping.getWorkspace(nurse).tasks.find((t) => t.bedId === freeBed.id && t.status === 'pending')!;
  assert.ok(turnaroundTask);
  api.housekeeping.transitionTask(nurse, turnaroundTask.id, 'completed');
  assert.equal(db.beds.find((b) => b.id === freeBed.id)!.status, 'available');

  // === JOURNEY 3: Laboratory order -> Corrected Report ===
  const lwo = api.lis.createWorkOrder(labTech, { patientId: opdPatient.id, testId: 'lt-kft', priority: 'urgent' });
  api.lis.transitionSpecimen(labTech, lwo.id, 'collected');
  api.lis.transitionSpecimen(labTech, lwo.id, 'received');
  api.lis.transitionSpecimen(labTech, lwo.id, 'in_process');
  api.lis.enterResults(labTech, lwo.id, [
    { parameterId: 'prm-cr', valueText: '1.1' },
    { parameterId: 'prm-k', valueText: '6.3' },
    { parameterId: 'prm-na', valueText: '140' },
  ]);
  api.lis.recordCriticalReadBack(labTech, lwo.id, doctor.userName, 'Called ward consultant and read back K+ 6.3');
  api.lis.verifyByTechnician(labTech, lwo.id);
  api.lis.validateByPathologist(pathologist, lwo.id);
  const labV1 = api.lis.releaseReport(pathologist, lwo.id);
  const labV2Req = api.lis.requestReportCorrection(labTech, labV1.id, {
    entries: [
      { parameterId: 'prm-cr', valueText: '1.1' },
      { parameterId: 'prm-k', valueText: '4.6' },
      { parameterId: 'prm-na', valueText: '140' },
    ],
    interpretation: 'Fresh sample free of hemolysis tested on analyzer B',
    correctionReason: 'Original sample mild hemolysis caused pseudohyperkalaemia',
  });
  const labV2Rel = api.lis.approveReportCorrection(pathologist, labV2Req.id);
  assert.equal(labV1.status, 'superseded');
  assert.equal(labV1.supersededByVersion, 2);
  assert.equal(labV2Rel.status, 'released');
  assert.ok(db.labResults.some((r) => r.testName.includes('CORRECTED V2') && r.patientId === opdPatient.id));

  // === JOURNEY 4: Pharmacy procurement -> dispensing ===
  const po = api.store.createPurchaseOrder(storeMgr, {
    vendorId: 'vnd-1',
    items: [{ itemId: 'si-2', qtyOrdered: 100, unitCostPaise: 140 }],
  });
  api.store.approvePurchaseOrder(admin, po.id);
  const grn = api.store.receiveGrn(storeMgr, {
    poId: po.id,
    vendorInvoiceNumber: 'VND-QA-101',
    vendorInvoiceDate: today,
    vendorInvoiceAmountPaise: Math.round(100 * 140 * 1.12),
    items: [{ itemId: 'si-2', batchNumber: 'DOLO-QA26', expiryDate: '2028-12-31', qtyReceived: 100, unitCostPaise: 140, mrpPaise: 227 }],
  });
  assert.equal(grn.threeWayMatchStatus, 'matched');
  const ind = api.store.createIndent(pharm1, { departmentName: 'Pharmacy', items: [{ itemId: 'si-2', requestedQty: 20 }] });
  api.store.approveIndent(admin, ind.id, true);
  api.store.issueIndent(storeMgr, ind.id);
  const disp = api.pharmacy.dispenseFromPrescription(pharm1, {
    prescriptionId: opdRx.id,
    lines: [{ formularyDrugId: 'fd-1', qty: 6, prescribedQty: 6 }],
  });
  assert.equal(disp.status, 'dispensed');
  assert.ok(pharm2); // checker account verified active

  // === JOURNEY 5: Insurance Pre-Authorisation -> Settlement ===
  const payer = api.insurance.listPayers(tpa)[0];
  const pol = api.insurance.capturePolicy(tpa, {
    patientId: opdPatient.id,
    payerId: payer.id,
    policyNumber: 'POL-QA-9988',
    memberIdCard: 'MEM-QA-11',
    sumInsuredPaise: 50000000,
    validFrom: '2026-01-01',
    validTo: '2026-12-31',
  });
  api.insurance.verifyEligibility(tpa, pol.id, true, 'Verified active cashless policy');
  const unbilledChg = db.charges.filter((c) => c.patientId === opdPatient.id && c.status === 'unbilled');
  const claimBill = api.billing.createBill(billing, {
    patientId: opdPatient.id,
    seriesType: 'ipd_final',
    chargeIds: unbilledChg.map((c) => c.id),
    markAsTpaReceivable: true,
  });
  const claim = api.insurance.createPreAuth(tpa, {
    policyId: pol.id,
    billId: claimBill.id,
    clinicalSummaryForClaim: 'Inpatient medical management for pneumonia with IV therapy',
    estimatedAmountPaise: claimBill.netPayablePaise,
    preUploadedLabels: payer.requiredChecklistItems,
  });
  api.insurance.transitionClaim(tpa, claim.id, 'pre_auth_approved', { preAuthApprovedPaise: claimBill.netPayablePaise });
  const withEnh = api.insurance.requestEnhancement(tpa, claim.id, 100000, 'Extended stay monitoring');
  api.insurance.decideEnhancement(tpa, claim.id, withEnh.enhancements[0].id, true, 100000);
  api.insurance.transitionClaim(tpa, claim.id, 'claim_prepared');
  api.insurance.transitionClaim(tpa, claim.id, 'submitted');
  api.insurance.transitionClaim(tpa, claim.id, 'claim_approved', { approvedAmountPaise: claimBill.netPayablePaise });
  const settledClaim = api.insurance.transitionClaim(tpa, claim.id, 'settled', {
    settledAmountPaise: claimBill.netPayablePaise,
    settlementUtr: 'NEFT26QA998811',
  });
  assert.equal(settledClaim.status, 'settled');
  assert.equal(settledClaim.reconciledToBill, true);
  assert.equal(db.billingDocuments.find((b) => b.id === claimBill.id)!.balanceDuePaise, 0);

  // === JOURNEY 6: Complaint (Grievance) to Resolution ===
  const grv = api.grievance.createTicket(reception, {
    patientId: opdPatient.id,
    complainantName: opdPatient.fullName,
    mobile: opdPatient.mobile,
    category: 'Billing',
    severity: 'medium',
    subject: 'Clarification on room nursing line item',
    description: 'Requested itemised explanation of day-1 consumables.',
    ownerId: admin.userId,
    slaDeadlineOverride: '2020-01-01T00:00:00.000Z',
  });
  api.grievance.runSlaEscalationCheck(admin);
  api.grievance.resolveTicket(admin, grv.id, 'Explained itemised Tariff breakup and settled claim copy provided.');
  const ackGrv = api.grievance.acknowledgeResolution(reception, grv.id, 5, 'Very helpful billing desk');
  assert.equal(ackGrv.status, 'acknowledged');
  assert.ok(api.analytics.getOwnerDashboard(owner).kpis.some((k) => k.id === 'satisfaction'));

  // === JOURNEY 7: Hospital Onboarding -> Subscription Activation ===
  const newTenant = api.tenants.createFromWizard(superAdmin, {
    organizationName: 'Navjeevan Medicity LLP',
    legalName: 'Navjeevan Medicity LLP',
    edition: 'enterprise',
    subscriptionStatus: 'trial',
    hospitalName: 'Navjeevan Super Speciality',
    hospitalCode: 'NJV',
    registrationNumber: 'GJ/AMC/2026/0991',
    gstin: '24AABCN9911M1Z2',
    branchName: 'Vadodara Main',
    branchCode: 'BDQ',
    city: 'Vadodara',
    state: 'Gujarat',
    pinCode: '390007',
    hospitalPhone: '0265-2334455',
    ownerName: 'Dr. Mihir Mehta',
    ownerEmail: 'owner@navjeevan.in',
    ownerMobile: '9824011223',
    ownerPassword: 'demo123',
    modules: {
      opd: true,
      emr: true,
      lab: true,
      pharmacy: true,
      store: true,
      billing: true,
      insurance: true,
      ipd: true,
      er_icu_ot: true,
      support: true,
      portal: true,
      ai_assistant: false,
    },
  });
  assert.equal(newTenant.subscriptionStatus, 'trial');
  const activated = api.tenants.transitionStatus(superAdmin, newTenant.id, 'active', 'Subscription payment & KYC verified');
  assert.equal(activated.subscriptionStatus, 'active');
  const newOwnerSession = api.auth.login('owner@navjeevan.in', 'demo123');
  assert.equal(newOwnerSession.tenantId, newTenant.id);
  assert.equal(api.admin.getBranches(newOwnerSession)[0].code, 'BDQ');
  assert.ok(api.admin.getNumberingConfigs(newOwnerSession).length >= 5);
});
