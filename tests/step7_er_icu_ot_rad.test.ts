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
import { calculateNews2 } from '../src/utils/news2';
import { ForbiddenError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

test('Step 7.1: Published RCP NEWS2 scoring matches standard & Scale 2 reference cases', () => {
  // Case 1: Baseline normal -> 0 (low)
  const normal = calculateNews2({
    respirationRate: 16,
    spo2: 97,
    isHypercapnicScale2: false,
    onSupplementalO2: false,
    tempCelsius: 36.8,
    systolicBp: 120,
    heartRate: 72,
    consciousness: 'A',
  });
  assert.equal(normal.totalScore, 0);
  assert.equal(normal.riskLevel, 'low');

  // Case 2: Aggregate 6 (Medium threshold: RR=2, SpO2=1, Air=0, SBP=1, HR=1, Temp=1, A=0)
  const medium = calculateNews2({
    respirationRate: 22,
    spo2: 94,
    isHypercapnicScale2: false,
    onSupplementalO2: false,
    tempCelsius: 38.2,
    systolicBp: 105,
    heartRate: 96,
    consciousness: 'A',
  });
  assert.equal(medium.totalScore, 6);
  assert.equal(medium.riskLevel, 'medium');

  // Case 3: Single parameter = 3 with total < 5 -> low_medium
  const singleExtreme = calculateNews2({
    respirationRate: 18,
    spo2: 96,
    isHypercapnicScale2: false,
    onSupplementalO2: false,
    tempCelsius: 36.8,
    systolicBp: 120,
    heartRate: 135,
    consciousness: 'A',
  });
  assert.equal(singleExtreme.totalScore, 3);
  assert.equal(singleExtreme.hasExtremeSingleParam, true);
  assert.equal(singleExtreme.riskLevel, 'low_medium');

  // Case 4: Scale 2 COPD on room air with SpO2 95% -> 0, vs on O2 with SpO2 95% -> 2 + O2(2) = 4
  const scale2Air = calculateNews2({
    respirationRate: 18,
    spo2: 95,
    isHypercapnicScale2: true,
    onSupplementalO2: false,
    tempCelsius: 37.0,
    systolicBp: 120,
    heartRate: 75,
    consciousness: 'A',
  });
  assert.equal(scale2Air.totalScore, 0);

  const scale2High = calculateNews2({
    respirationRate: 26, // 3
    spo2: 95, // 2 on O2
    isHypercapnicScale2: true,
    onSupplementalO2: true, // 2
    tempCelsius: 39.2, // 2
    systolicBp: 88, // 3
    heartRate: 118, // 2
    consciousness: 'C', // 3
  });
  assert.equal(scale2High.totalScore, 17);
  assert.equal(scale2High.riskLevel, 'high');
});

test('Step 7.2: ER rapid unknown registration, double-bay block, merge to UHID, and disposition', () => {
  setupFreshDb();
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const doc = api.auth.login('doctor@arogyacare.in', 'demo123');

  // Double bay blocked on occupied ER-BAY-01
  assert.throws(
    () =>
      api.er.rapidRegister(nurse, {
        isUnknownPatient: true,
        triageLevel: 2,
        chiefComplaint: 'Severe vertigo',
        bayCode: 'ER-BAY-01',
        isMlc: false,
      }),
    ValidationError
  );

  // Rapid unknown patient arrival in free ER-BAY-02
  const enc = api.er.rapidRegister(nurse, {
    isUnknownPatient: true,
    displayName: 'Unknown Female ~40y',
    sex: 'F',
    estimatedAge: 40,
    triageLevel: 2,
    chiefComplaint: 'Syncope at railway station',
    bayCode: 'ER-BAY-02',
    attendingDoctorId: doc.userId,
    isMlc: false,
  });
  assert.equal(enc.isUnknownPatient, true);
  assert.equal(enc.bayCode, 'ER-BAY-02');

  // Quick STAT order + Merge to verified patient pat-arogya-1 + Disposition
  api.er.placeQuickOrder(doc, enc.id, 'STAT Blood Sugar & ECG', 45000);
  const merged = api.er.mergeUnknownPatient(nurse, enc.id, 'pat-arogya-1');
  assert.equal(merged.isUnknownPatient, false);
  assert.equal(merged.patientId, 'pat-arogya-1');

  const disposed = api.er.recordDisposition(doc, enc.id, 'admit', 'Admitted to Cardiac Ward for Holter');
  assert.equal(disposed.status, 'disposed');
  const bay2 = api.er.getBoard(doc).bays.find((b) => b.bayCode === 'ER-BAY-02');
  assert.equal(bay2?.occupant, null);
});

test('Step 7.3: ICU flowsheet triggers NEWS2 escalation alerts and supports acknowledgement', () => {
  setupFreshDb();
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const doc = api.auth.login('doctor@arogyacare.in', 'demo123');

  const { triggeredAlert } = api.icu.recordFlowsheet(nurse, {
    admissionId: 'adm-ahm-101',
    news2Input: {
      respirationRate: 24,
      spo2: 93,
      isHypercapnicScale2: false,
      onSupplementalO2: true,
      tempCelsius: 38.3,
      systolicBp: 108,
      heartRate: 114,
      consciousness: 'A',
    },
    ventMode: 'NIV-BiPAP',
    fio2Percent: 45,
    peepCmH2o: 6,
  });
  assert.ok(triggeredAlert, 'Score >= 7 must trigger ICU NEWS2 escalation alert');
  assert.equal(triggeredAlert!.riskLevel, 'high');

  const ack = api.icu.acknowledgeNews2Alert(doc, triggeredAlert!.id, 'Reviewed patient at bedside; started sepsis bundle');
  assert.equal(ack.status, 'acknowledged');
});

test('Step 7.4: OT detects 5-resource conflicts, gates In-Theatre on WHO Time-Out, and posts consumables once', () => {
  setupFreshDb();
  const doc = api.auth.login('doctor@arogyacare.in', 'demo123');
  const today = new Date().toISOString().slice(0, 10);

  // Overlapping with ot-seed-1 (10:00-12:00 on today): conflicts across Room, Surgeon, Anaesthetist, Nurse, Equipment
  assert.throws(
    () =>
      api.ot.bookSurgery(doc, {
        patientId: 'pat-arogya-2',
        procedureName: 'Right Knee Arthroscopy',
        specialty: 'Orthopaedics',
        otRoomId: 'ot-ahm-1',
        scheduledDate: today,
        startTime: '10:30',
        endTime: '11:30',
        isEmergency: false,
        surgeonId: 'usr-arogya-doc4',
        anaesthetistId: 'usr-arogya-doc1',
        nurseIds: ['usr-arogya-nurse'],
        equipmentTags: ['C-Arm Fluoroscopy'],
        consentVerified: true,
      }),
    (err: unknown) => {
      assert.ok(err instanceof ValidationError);
      assert.match(err.message, /OT Room/);
      assert.match(err.message, /Surgeon/);
      assert.match(err.message, /Anaesthetist/);
      assert.match(err.message, /OT Nurse/);
      assert.match(err.message, /Equipment/);
      return true;
    }
  );

  // Emergency insertion succeeds when allowEmergencyOverride = true
  const emgOt = api.ot.bookSurgery(doc, {
    patientId: 'pat-arogya-6',
    procedureName: 'Emergency Craniotomy',
    specialty: 'Neurosurgery',
    otRoomId: 'ot-ahm-emg',
    scheduledDate: today,
    startTime: '10:30',
    endTime: '12:30',
    isEmergency: true,
    allowEmergencyOverride: true,
    surgeonId: 'usr-arogya-doc4',
    anaesthetistId: 'usr-arogya-doc1',
    nurseIds: [],
    equipmentTags: [],
    consentVerified: true,
  });
  assert.equal(emgOt.status, 'approved');

  // WHO Surgical Safety Checklist Gate: ot-seed-1 has timeOutDone=false -> in_theatre blocked!
  assert.throws(() => api.ot.transitionStatus(doc, 'ot-seed-1', 'in_theatre'), ValidationError);

  // Complete Time-Out -> in_theatre succeeds
  api.ot.updateChecklists(doc, 'ot-seed-1', { timeOutDone: true });
  const inTheatre = api.ot.transitionStatus(doc, 'ot-seed-1', 'in_theatre');
  assert.equal(inTheatre.status, 'in_theatre');

  // Consumables & implants deducted from stock and billed ONCE
  const beforePlate = getDb().stockBatches.find((b) => b.id === 'sb-ot-2')!.qtyAvailable;
  const posted = api.ot.postImplantAndConsumables(doc, 'ot-seed-1', [
    { storeItemId: 'si-ot-2', itemName: 'Titanium Clavicle Locking Plate 7-Hole (Implant)', quantity: 1, unitPricePaise: 1850000, isImplant: true, serialOrLotNumber: 'IMP-TI-8841' },
    { storeItemId: 'si-ot-1', itemName: 'Vicryl 2-0 Absorbable Suture (Ethicon)', quantity: 2, unitPricePaise: 45000, isImplant: false },
  ]);
  assert.equal(posted.consumablesPosted, true);
  assert.equal(posted.consumablesChargeIds.length, 2);
  assert.equal(getDb().stockBatches.find((b) => b.id === 'sb-ot-2')!.qtyAvailable, beforePlate - 1);

  // Repeat posting must fail and leave stock untouched
  assert.throws(
    () =>
      api.ot.postImplantAndConsumables(doc, 'ot-seed-1', [
        { storeItemId: 'si-ot-2', itemName: 'Titanium Clavicle Locking Plate 7-Hole (Implant)', quantity: 1, unitPricePaise: 1850000, isImplant: true },
      ]),
    ValidationError
  );
  assert.equal(getDb().stockBatches.find((b) => b.id === 'sb-ot-2')!.qtyAvailable, beforePlate - 1);
});

test('Step 7.5: Radiology modality scheduling, versioned reports, TAT calculation & critical read-back', () => {
  setupFreshDb();
  const tech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const resident = api.auth.login('resident@arogyacare.in', 'demo123');
  const rad = api.auth.login('pathologist@arogyacare.in', 'demo123');
  const doc = api.auth.login('doctor@arogyacare.in', 'demo123');

  const ord = api.radiology.createOrder(doc, {
    patientId: 'pat-arogya-1',
    modality: 'CT',
    studyName: 'HRCT Thorax',
    priority: 'urgent',
    clinicalIndication: 'Persistent fever & hypoxemia',
  });
  const scheduled = api.radiology.scheduleOrder(tech, ord.id, new Date().toISOString(), 'CT 128-Slice Suite');
  assert.equal(scheduled.status, 'scheduled');

  // Resident cannot sign Final report
  assert.throws(
    () =>
      api.radiology.saveReportVersion(resident, ord.id, {
        stage: 'final',
        findings: 'Patchy GGO',
        impression: 'Viral pneumonitis',
        criticalFinding: false,
      }),
    ForbiddenError
  );

  // Resident saves preliminary v1; Radiologist signs final v2 + critical finding
  const prelim = api.radiology.saveReportVersion(resident, ord.id, {
    stage: 'preliminary',
    findings: 'Bilateral ground-glass opacities in lower lobes.',
    impression: 'Findings suggestive of acute pneumonitis.',
    criticalFinding: false,
  });
  assert.equal(prelim.reportVersions.length, 1);
  assert.equal(prelim.status, 'preliminary');

  const finalized = api.radiology.saveReportVersion(rad, ord.id, {
    stage: 'final',
    findings: 'Bilateral patchy consolidation with small right pneumothorax (2.5 cm).',
    impression: 'CRITICAL: Right apical pneumothorax + bilateral pneumonia.',
    criticalFinding: true,
  });
  assert.equal(finalized.reportVersions.length, 2);
  assert.equal(finalized.status, 'final');
  assert.ok((finalized.tatMinutes ?? 0) >= 1);

  const ack = api.radiology.acknowledgeCriticalFinding(doc, ord.id, 'Informed pulmonology team; ICD tray prepped');
  assert.ok(ack.criticalAcknowledgedAt);
});
