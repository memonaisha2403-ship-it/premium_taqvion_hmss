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
import { ForbiddenError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

test('Step 6.1: Double-bed assignment blocked across admission, bed status update, and transfer approval', () => {
  setupFreshDb();
  const rec = api.auth.login('reception@arogyacare.in', 'demo123');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');

  // Cannot admit into already occupied bed-ahm-icu-1
  assert.throws(
    () =>
      api.ipd.admitPatient(rec, {
        patientId: 'pat-arogya-1',
        bedId: 'bed-ahm-icu-1',
        admittingDoctorId: 'usr-arogya-doc1',
        admissionDiagnosis: 'Acute gastritis observation',
        consentSigned: true,
        attendantName: 'Kiran Patel',
        attendantMobile: '9825011229',
        attendantRelation: 'Spouse',
        isMlc: false,
        isInsurance: false,
      }),
    ValidationError
  );

  // Cannot manually mark occupied bed as available while occupant is active
  assert.throws(
    () => api.ipd.updateBedStatus(admin, 'bed-ahm-icu-1', 'available'),
    ValidationError
  );

  // Pick an available bed (leaving bed-ahm-gw-5 free for trf-seed-1)
  const freeBed = api.ipd
    .getBedBoard(admin, 'br-ahm')
    .beds.find((x) => x.bed.status === 'available' && x.bed.id !== 'bed-ahm-gw-5')!.bed;

  // Valid admission into available bed succeeds and locks bed as occupied
  const adm = api.ipd.admitPatient(rec, {
    patientId: 'pat-arogya-1',
    bedId: freeBed.id,
    admittingDoctorId: 'usr-arogya-doc1',
    admissionDiagnosis: 'Post-OPD observation for dehydration',
    depositAmountPaise: 500000,
    consentSigned: true,
    attendantName: 'Kiran Patel',
    attendantMobile: '9825011229',
    attendantRelation: 'Spouse',
    isMlc: false,
    isInsurance: false,
  });
  assert.equal(adm.bedCode, freeBed.bedCode);
  const boardAfter = api.ipd.getBedBoard(admin, 'br-ahm');
  const assignedBed = boardAfter.beds.find((x) => x.bed.id === freeBed.id);
  assert.equal(assignedBed?.bed.status, 'occupied');
  assert.equal(assignedBed?.occupant?.id, adm.id);

  // Seeded pending transfer trf-seed-1 (AHM-ICU-01 -> AHM-GW-05): approve atomically moves patient
  const trf = api.ipd.decideBedTransfer(admin, 'trf-seed-1', true, 'Step-down approved');
  assert.equal(trf.status, 'approved');

  const boardAfterTransfer = api.ipd.getBedBoard(admin, 'br-ahm');
  const oldBed = boardAfterTransfer.beds.find((x) => x.bed.id === 'bed-ahm-icu-1');
  const newBed = boardAfterTransfer.beds.find((x) => x.bed.id === 'bed-ahm-gw-5');
  assert.equal(oldBed?.bed.status, 'cleaning');
  assert.equal(oldBed?.occupant, null);
  assert.equal(newBed?.bed.status, 'occupied');
  assert.equal(newBed?.occupant?.id, 'adm-ahm-101');
});

test('Step 6.2: MAR enforces one record per scheduled dose, high-risk double-check, reasons, and charge', () => {
  setupFreshDb();
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const today = new Date().toISOString().slice(0, 10);

  // High-risk drug mar-seed-1 (Heparin) @ 08:00 requires different second clinician
  assert.throws(
    () =>
      api.nursing.recordMarDose(nurse, {
        scheduleId: 'mar-seed-1',
        scheduledDate: today,
        scheduledTime: '08:00',
        outcome: 'given',
      }),
    ValidationError
  );

  // Self-double-check blocked
  assert.throws(
    () =>
      api.nursing.recordMarDose(nurse, {
        scheduleId: 'mar-seed-1',
        scheduledDate: today,
        scheduledTime: '08:00',
        outcome: 'given',
        doubleCheckedById: nurse.userId,
      }),
    ForbiddenError
  );

  // Valid high-risk double-check by Dr. Kavita Deshmukh (usr-arogya-doc1)
  const rec1 = api.nursing.recordMarDose(nurse, {
    scheduleId: 'mar-seed-1',
    scheduledDate: today,
    scheduledTime: '08:00',
    outcome: 'given',
    doubleCheckedById: 'usr-arogya-doc1',
  });
  assert.equal(rec1.outcome, 'given');
  assert.ok(rec1.chargeId, 'Given dose must post an unbilled pharmacy charge');

  // Strictly 1 record per scheduled dose (duplicate doseKey blocked)
  assert.throws(
    () =>
      api.nursing.recordMarDose(nurse, {
        scheduleId: 'mar-seed-1',
        scheduledDate: today,
        scheduledTime: '08:00',
        outcome: 'given',
        doubleCheckedById: 'usr-arogya-doc1',
      }),
    ValidationError
  );

  // Non-given outcome requires mandatory reason
  assert.throws(
    () =>
      api.nursing.recordMarDose(nurse, {
        scheduleId: 'mar-seed-1',
        scheduledDate: today,
        scheduledTime: '20:00',
        outcome: 'withheld',
        reason: 'ok',
      }),
    ValidationError
  );

  const withheld = api.nursing.recordMarDose(nurse, {
    scheduleId: 'mar-seed-1',
    scheduledDate: today,
    scheduledTime: '20:00',
    outcome: 'withheld',
    reason: 'Elevated aPTT — held per Dr. Kavita instructions',
  });
  assert.equal(withheld.outcome, 'withheld');
  assert.equal(withheld.chargeId, undefined);
});

test('Step 6.3: Daily charge accrual is idempotent per date and adjusts by payer tariff', () => {
  setupFreshDb();
  const doc = api.auth.login('doctor@arogyacare.in', 'demo123');

  // adm-ahm-104 is PM-JAY (0.7x tariff) on bed-ahm-gw-3 (₹1,800/day base)
  const targetDate = '2026-04-12';
  const created = api.ipd.accrueDailyCharges(doc, 'adm-ahm-104', targetDate);
  assert.equal(created.length, 3, 'Should accrue bed + nursing + consumables');

  const bedCharge = created.find((c) => c.serviceId === 'ipd-bed');
  assert.equal(bedCharge?.unitPricePaise, 126000, '180000 * 0.7 PM-JAY multiplier = 126000 paise');

  // Re-running same date posts 0 duplicate charges
  const repeat = api.ipd.accrueDailyCharges(doc, 'adm-ahm-104', targetDate);
  assert.equal(repeat.length, 0);
});

test('Step 6.4: Discharge blocked until mandatory clearances done or overridden with supervisor approval', () => {
  setupFreshDb();
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');

  // adm-ahm-102 is in clearances_pending with 6/7 cleared and 1 pending (housekeeping)
  assert.throws(
    () => api.ipd.transitionAdmissionStatus(nurse, 'adm-ahm-102', 'discharged', 'routine'),
    ValidationError
  );

  const detail = api.ipd.getAdmissionDetail(admin, 'adm-ahm-102');
  const hk = detail.clearances.find((c) => c.department === 'housekeeping')!;
  assert.equal(hk.status, 'pending');

  // Nurse lacks ipd.approve so cannot override
  assert.throws(
    () => api.ipd.overrideClearance(nurse, hk.id, 'Cleaning will complete in 10 mins'),
    ForbiddenError
  );

  // Admin overrides with mandatory reason -> clearance becomes overridden & audit logged
  const overridden = api.ipd.overrideClearance(admin, hk.id, 'Terminal cleaning team scheduled immediately post-exit');
  assert.equal(overridden.status, 'overridden');

  // Now discharge succeeds and moves bed to cleaning
  const discharged = api.ipd.transitionAdmissionStatus(admin, 'adm-ahm-102', 'discharged', 'routine');
  assert.equal(discharged.status, 'discharged');
  assert.equal(discharged.dischargeType, 'routine');
  const bed = getDb().beds.find((b) => b.id === discharged.bedId);
  assert.equal(bed?.status, 'cleaning');
});

test('Step 6.5: Discharge summary signing auto-clears doctor_summary and books OPD follow-up; RBAC & Ward Census checks', () => {
  setupFreshDb();
  const doc = api.auth.login('doctor@arogyacare.in', 'demo123');
  const resident = api.auth.login('resident@arogyacare.in', 'demo123');
  const rec = api.auth.login('reception@arogyacare.in', 'demo123');
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');

  // Reception cannot read clinical round notes
  const recView = api.ipd.getAdmissionDetail(rec, 'adm-ahm-103');
  assert.equal(recView.roundNotes.length, 0);

  // Draft & sign summary on adm-ahm-103: resident blocked from signing, senior doctor succeeds + books follow-up
  const draft = api.ipd.saveDischargeSummary(resident, {
    admissionId: 'adm-ahm-103',
    dischargeType: 'routine',
    diagnosisSummary: 'Resolved Community Acquired Pneumonia',
    hospitalCourse: 'Responded well to IV Ceftriaxone; transitioned to oral antibiotics.',
    proceduresDone: 'None',
    conditionAtDischarge: 'Afebrile, SpO2 98% on room air',
    takeHomeRx: [
      { drugName: 'Tab Cefuroxime 500mg', dose: '1 Tab', frequency: '1-0-1', durationDays: 5, instructions: 'After food' },
    ],
    advice: 'Complete antibiotic course; deep breathing exercises.',
    followUpDate: '2026-04-20',
  });
  assert.throws(() => api.ipd.signDischargeSummary(resident, draft.id, true), ForbiddenError);

  const signed = api.ipd.signDischargeSummary(doc, draft.id, true);
  assert.equal(signed.status, 'signed');
  assert.ok(signed.followUpBookedAppointmentId, 'Follow-up OPD appointment should be auto-booked');

  const docClearance = api.ipd
    .getAdmissionDetail(doc, 'adm-ahm-103')
    .clearances.find((c) => c.department === 'doctor_summary');
  assert.equal(docClearance?.status, 'cleared');

  // Ward census & due-medications widgets + SBAR handover acknowledgement (self-ack blocked)
  const wardDash = api.nursing.getWardDashboard(nurse);
  assert.ok(wardDash.wardCensus.length >= 2);
  assert.ok(wardDash.dueMedications.length >= 2);

  assert.throws(() => api.nursing.acknowledgeSbarHandover(nurse, 'sbar-seed-1'), ForbiddenError);
  const ack = api.nursing.acknowledgeSbarHandover(doc, 'sbar-seed-1');
  assert.equal(ack.receivedByName, doc.userName);
});
