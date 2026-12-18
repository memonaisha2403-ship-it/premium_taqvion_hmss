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
import { getLicenceCompliance } from '../src/api/hrPayroll';
import { ForbiddenError, StateTransitionError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

test('Step 8.1: Blood bank donor/collection, TTI reactive quarantine, expiry block, crossmatch gate, issue charge & RBAC', () => {
  setupFreshDb();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const path = api.auth.login('pathologist@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');

  // Permission denial: reception has no blood_bank access; lab_tech cannot approve/issue units
  assert.throws(() => api.bloodBank.getWorkspace(reception), ForbiddenError);
  assert.throws(
    () =>
      api.bloodBank.issueUnit(labTech, {
        unitId: 'bbu-seed-4',
        patientId: 'pat-arogya-1',
        crossmatchId: 'xm-seed-1',
      }),
    ForbiddenError
  );

  // Register donor & collect two units
  const donor = api.bloodBank.registerDonor(labTech, {
    fullName: 'Chiragbhai Chauhan',
    age: 29,
    sex: 'M',
    bloodGroup: 'AB+',
    mobile: '9825199001',
    eligibilityStatus: 'eligible',
  });
  const futureExp = new Date(Date.now() + 35 * 86400000).toISOString();
  const unitSafe = api.bloodBank.collectUnit(labTech, {
    donorId: donor.id,
    component: 'PRBC',
    volumeMl: 350,
    expiresAt: futureExp,
  });
  const unitReactive = api.bloodBank.collectUnit(labTech, {
    donorId: donor.id,
    component: 'FFP',
    volumeMl: 200,
    expiresAt: futureExp,
  });

  // Reactive TTI auto-discards
  const discarded = api.bloodBank.recordScreening(labTech, unitReactive.id, {
    hiv: 'non_reactive',
    hbv: 'reactive',
    hcv: 'non_reactive',
    malaria: 'non_reactive',
    syphilis: 'non_reactive',
  });
  assert.equal(discarded.status, 'discarded');

  // Safe TTI releases to available
  const available = api.bloodBank.recordScreening(labTech, unitSafe.id, {
    hiv: 'non_reactive',
    hbv: 'non_reactive',
    hcv: 'non_reactive',
    malaria: 'non_reactive',
    syphilis: 'non_reactive',
  });
  assert.equal(available.status, 'available');

  // Expiry block on seeded expired unit bbu-seed-2
  assert.throws(
    () =>
      api.bloodBank.performCrossmatch(labTech, {
        unitId: 'bbu-seed-2',
        patientId: 'pat-arogya-2',
        compatibility: 'compatible',
      }),
    ValidationError
  );

  // Issue blocked without crossmatch record
  assert.throws(
    () => api.bloodBank.issueUnit(path, { unitId: unitSafe.id, patientId: 'pat-arogya-2', crossmatchId: '' }),
    ValidationError
  );

  // Crossmatch -> Reserve -> Issue -> Charge -> Transfuse -> Reaction
  const xm = api.bloodBank.performCrossmatch(labTech, {
    unitId: unitSafe.id,
    patientId: 'pat-arogya-2',
    compatibility: 'compatible',
  });
  assert.equal(getDb().bloodUnits.find((u) => u.id === unitSafe.id)!.status, 'reserved');

  const issued = api.bloodBank.issueUnit(path, {
    unitId: unitSafe.id,
    patientId: 'pat-arogya-2',
    crossmatchId: xm.id,
  });
  assert.equal(issued.status, 'issued');
  assert.ok(issued.chargeId, 'Issuing blood unit must post a charge event');

  const transfused = api.bloodBank.transitionUnitStatus(labTech, unitSafe.id, 'transfused');
  assert.equal(transfused.status, 'transfused');

  const rx = api.bloodBank.reportReaction(labTech, {
    unitId: unitSafe.id,
    severity: 'mild',
    symptoms: 'Mild transient urticaria',
    actionTaken: 'Slowed transfusion, IV Chlorpheniramine given',
  });
  assert.equal(rx.unitId, unitSafe.id);
});

test('Step 8.2: CSSD sterilisation cycle gate, issue/return lifecycle, batch recall & RBAC', () => {
  setupFreshDb();
  const storeMgr = api.auth.login('store@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');

  // Permission denial: doctor cannot access CSSD
  assert.throws(() => api.cssd.getWorkspace(doctor), ForbiddenError);

  const newSet = api.cssd.createSet(storeMgr, {
    setCode: 'CSSD-ENT-09',
    name: 'ENT Micro-Ear Surgery Tray',
    department: 'ENT OT',
    instruments: [{ name: 'Rosen Knife', qty: 2 }],
  });
  assert.equal(newSet.status, 'dirty');

  // Cannot issue dirty set without passed cycle
  assert.throws(() => api.cssd.issueSet(storeMgr, newSet.id, 'OT-2'), ValidationError);

  // Failed CI blocks issue
  const failedCycle = api.cssd.runSterilisationCycle(storeMgr, {
    autoclaveId: 'AUTOCLAVE-02',
    batchCode: 'BATCH-FAIL-01',
    temperatureC: 134,
    pressurePsi: 30,
    holdingMinutes: 18,
    chemicalIndicator: 'fail',
    biologicalIndicator: 'pass',
    setIds: [newSet.id],
  });
  assert.equal(failedCycle.status, 'failed');
  assert.throws(() => api.cssd.issueSet(storeMgr, newSet.id, 'OT-2'), ValidationError);

  // Passed cycle unlocks issue -> return resets to dirty
  const passCycle = api.cssd.runSterilisationCycle(storeMgr, {
    autoclaveId: 'AUTOCLAVE-01',
    batchCode: 'BATCH-PASS-99',
    temperatureC: 134,
    pressurePsi: 30,
    holdingMinutes: 18,
    chemicalIndicator: 'pass',
    biologicalIndicator: 'pass',
    setIds: [newSet.id],
  });
  assert.equal(passCycle.status, 'passed');

  const issued = api.cssd.issueSet(storeMgr, newSet.id, 'OT-2');
  assert.equal(issued.status, 'issued');

  const returned = api.cssd.returnSet(storeMgr, newSet.id);
  assert.equal(returned.status, 'dirty');

  // Batch recall marks sterile/issued sets in batch as recalled
  const recalled = api.cssd.recallBatch(storeMgr, 'BATCH-2026-041', 'Delayed BI spore positive check on sibling cassette');
  assert.equal(recalled.cycle.status, 'recalled');
  assert.ok(recalled.affectedSets.length >= 1);
  assert.equal(recalled.affectedSets[0].status, 'recalled');
});

test('Step 8.3: Dietary orders, NPO block, allergy conflict block, KOT charge hook & RBAC', () => {
  setupFreshDb();
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');

  // Permission denial: billing has no dietary access
  assert.throws(() => api.dietary.getWorkspace(billing), ForbiddenError);

  // NPO conflict: pat-arogya-1 has active NPO order (diet-seed-2)
  assert.throws(() => api.dietary.generateKitchenTicket(nurse, 'diet-seed-2'), ValidationError);
  const conflictOrder = api.dietary.createDietOrder(nurse, {
    patientId: 'pat-arogya-1',
    wardBed: 'AHM-GW-01',
    dietType: 'Soft',
    mealSlot: 'Lunch',
    mealItems: ['Soft Khichdi'],
  });
  assert.throws(() => api.dietary.generateKitchenTicket(nurse, conflictOrder.id), ValidationError);

  // Food allergy conflict: record Dairy allergy on pat-arogya-4, then order Milk item
  api.emr.addAllergy(doctor, {
    patientId: 'pat-arogya-4',
    category: 'food',
    substance: 'Dairy',
    severity: 'severe',
    reaction: 'Angioedema & wheezing',
  });
  const allergyOrder = api.dietary.createDietOrder(nurse, {
    patientId: 'pat-arogya-4',
    wardBed: 'AHM-ICU-02',
    dietType: 'Liquid',
    mealSlot: 'Evening Snack',
    mealItems: ['Warm Milk with Oats'],
  });
  assert.throws(() => api.dietary.generateKitchenTicket(nurse, allergyOrder.id), ValidationError);

  // Valid billable therapeutic meal generates KOT, charge, and delivers
  const validOrder = api.dietary.createDietOrder(nurse, {
    patientId: 'pat-arogya-3',
    admissionId: 'adm-ahm-101',
    wardBed: 'AHM-ICU-01',
    dietType: 'Diabetic',
    mealSlot: 'Dinner',
    mealItems: ['2 Phulka Roti', 'Palak Dal', 'Salad'],
    billableMeal: true,
    mealChargePaise: 28000,
  });
  const kot = api.dietary.generateKitchenTicket(nurse, validOrder.id);
  assert.equal(kot.status, 'ticket_generated');
  assert.ok(kot.chargeId, 'Billable meal must post charge on KOT generation');
  const delivered = api.dietary.advanceStatus(nurse, validOrder.id, 'delivered');
  assert.equal(delivered.status, 'delivered');
});

test('Step 8.4: Housekeeping bed-turnaround gate (cleaning -> available only via HK), linen, BMW & facility', () => {
  setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const storeMgr = api.auth.login('store@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');

  // Permission denial: doctor cannot manage housekeeping
  assert.throws(() => api.housekeeping.getWorkspace(doctor), ForbiddenError);

  // bed-ahm-gw-4 is in 'cleaning' status; direct IPD/Admin toggle cleaning -> available MUST be blocked
  assert.throws(() => api.ipd.updateBedStatus(nurse, 'bed-ahm-gw-4', 'available'), ValidationError);
  assert.throws(() => api.admin.updateBedStatus(admin, 'bed-ahm-gw-4', 'available'), ValidationError);

  // Completing seeded bed-turnaround task hkt-seed-1 transitions bed-ahm-gw-4 -> available
  api.housekeeping.transitionTask(storeMgr, 'hkt-seed-1', 'in_progress');
  const doneTask = api.housekeeping.transitionTask(storeMgr, 'hkt-seed-1', 'completed');
  assert.equal(doneTask.status, 'completed');
  assert.ok((doneTask.turnaroundMinutes ?? 0) >= 1);
  assert.equal(getDb().beds.find((b) => b.id === 'bed-ahm-gw-4')!.status, 'available');

  // Invalid backward transition blocked by state machine
  assert.throws(() => api.housekeeping.transitionTask(storeMgr, 'hkt-seed-1', 'pending'), StateTransitionError);

  // Linen, BMW manifest & Facility ticket
  const linen = api.housekeeping.logLinen(storeMgr, {
    wardName: 'General Ward',
    itemName: 'Blankets',
    dirtyQty: 5,
    cleanIssuedQty: 5,
    damagedQty: 0,
  });
  assert.equal(linen.status, 'issued');

  const bmw = api.housekeeping.logBmw(storeMgr, {
    wardName: 'OT Complex',
    yellowKg: 4.5,
    redKg: 7.0,
    whiteKg: 1.2,
    blueKg: 2.0,
    handedOverTo: 'CBWTF Van',
  });
  const dispatchedBmw = api.housekeeping.dispatchBmw(storeMgr, bmw.id);
  assert.equal(dispatchedBmw.status, 'dispatched');

  const fac = api.housekeeping.createFacilityTicket(storeMgr, {
    location: 'OPD Wing 2',
    category: 'Plumbing',
    description: 'Sink tap leaking in Consultation Room 3',
    priority: 'routine',
  });
  const resolvedFac = api.housekeeping.updateFacilityTicket(storeMgr, fac.id, 'resolved', 'Raju Plumber', 'Washer replaced');
  assert.equal(resolvedFac.status, 'resolved');
});

test('Step 8.5: Biomedical overdue calibration auto-flag, calibration pass clears flag, breakdown & RBAC', () => {
  setupFreshDb();
  const storeMgr = api.auth.login('store@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');

  assert.throws(() => api.biomedical.getWorkspace(reception), ForbiddenError);

  const ws = api.biomedical.getWorkspace(storeMgr);
  const overdueAsset = ws.assets.find((a) => a.id === 'bme-seed-2')!;
  assert.equal(overdueAsset.isCalibrationOverdue, true);
  assert.equal(overdueAsset.status, 'calibration_overdue');

  // Register a new asset with past calibration date -> auto-flagged calibration_overdue
  const pastDate = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  const futureDate = new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10);
  const created = api.biomedical.registerAsset(storeMgr, {
    assetCode: 'BME-OT-099',
    name: 'Syringe Infusion Pump',
    manufacturer: 'B. Braun',
    model: 'Perfusor Space',
    serialNumber: 'BB-99210',
    department: 'OT Complex',
    location: 'OT-1',
    purchaseDate: '2024-01-01',
    warrantyUntil: '2027-01-01',
    nextPmDate: futureDate,
    nextCalibrationDate: pastDate,
  });
  assert.equal(created.status, 'calibration_overdue');

  // Calibration pass clears overdue flag -> operational
  api.biomedical.recordServiceLog(storeMgr, {
    assetId: created.id,
    kind: 'calibration',
    performedDate: new Date().toISOString().slice(0, 10),
    performedBy: 'NABL Engineer',
    certificateNo: 'CAL-8812',
    result: 'pass',
    nextDueDate: futureDate,
  });
  assert.equal(getDb().biomedAssets.find((a) => a.id === created.id)!.status, 'operational');

  // Breakdown -> under_repair -> resolve -> operational
  const brk = api.biomedical.reportBreakdown(storeMgr, {
    assetId: created.id,
    faultDescription: 'Occlusion sensor alarm error',
    severity: 'major',
  });
  assert.equal(getDb().biomedAssets.find((a) => a.id === created.id)!.status, 'under_repair');

  const resolved = api.biomedical.resolveBreakdown(storeMgr, brk.id, {
    repairCostPaise: 320000,
    resolutionNotes: 'Cleaned pressure sensor & verified flow rate',
  });
  assert.equal(resolved.status, 'resolved');
  assert.equal(getDb().biomedAssets.find((a) => a.id === created.id)!.status, 'operational');
});

test('Step 8.6: Ambulance dispatch, odometer fare calculation, charge hook & RBAC', () => {
  setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const pharmacy = api.auth.login('pharmacy@arogyacare.in', 'demo123');

  assert.throws(() => api.ambulance.getWorkspace(pharmacy), ForbiddenError);

  const v = api.ambulance.registerVehicle(reception, {
    vehicleNumber: 'GJ-01-AM-9999',
    vehicleType: 'ALS',
    driverName: 'Mahesh Jadeja',
    driverMobile: '9825099999',
    emtName: 'Sonal Patel',
    odometerKm: 10000,
  });
  const trip = api.ambulance.bookTrip(reception, {
    vehicleId: v.id,
    patientId: 'pat-arogya-2',
    patientName: 'Patient 2',
    contactMobile: '9825000002',
    pickupLocation: 'Navrangpura',
    dropLocation: 'Arogya Emergency',
    tripKind: 'incoming_er',
    baseFarePaise: 250000,
    perKmPaise: 6500,
  });
  assert.equal(trip.status, 'booked');

  const disp = api.ambulance.transitionTrip(reception, trip.id, 'dispatched');
  assert.equal(disp.status, 'dispatched');
  assert.equal(getDb().ambulanceVehicles.find((x) => x.id === v.id)!.status, 'dispatched');

  const comp = api.ambulance.transitionTrip(reception, trip.id, 'completed', 10020);
  assert.equal(comp.status, 'completed');
  assert.equal(comp.distanceKm, 20);
  assert.equal(comp.totalFarePaise, 250000 + 20 * 6500);
  assert.ok(comp.chargeId, 'Completed trip for patient must post charge');
  assert.equal(getDb().ambulanceVehicles.find((x) => x.id === v.id)!.status, 'available');
});

test('Step 8.7: Mortuary register, MLC/MCCD/billing release gates & RBAC', () => {
  setupFreshDb();
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');

  // Nurse has no mortuary.create / mortuary.approve permission
  assert.throws(() => api.mortuary.clearBilling(nurse, 'mort-seed-1'), ForbiddenError);

  // MLC admit requires police station
  assert.throws(
    () =>
      api.mortuary.admitBody(doctor, {
        deceasedName: 'John Doe MLC',
        ageYears: 45,
        sex: 'M',
        dateTimeOfDeath: new Date().toISOString(),
        causeOfDeath: 'RTA polytrauma',
        isMlc: true,
        chamberCode: 'MORT-CH-02',
      }),
    ValidationError
  );

  const mlcRec = api.mortuary.admitBody(doctor, {
    patientId: 'pat-arogya-2',
    deceasedName: 'Deceased MLC Case',
    ageYears: 45,
    sex: 'M',
    dateTimeOfDeath: new Date().toISOString(),
    causeOfDeath: 'RTA polytrauma',
    isMlc: true,
    mlcPoliceStation: 'Navrangpura Police Station',
    chamberCode: 'MORT-CH-02',
  });

  // Cannot release before tag, MCCD, Police NOC & billing clearance
  assert.throws(
    () =>
      api.mortuary.releaseBody(admin, mlcRec.id, {
        relativeName: 'Brother Patel',
        relativeRelation: 'Brother',
        relativeIdProof: 'Aadhaar-XXXX-1234',
      }),
    ValidationError
  );

  // Add tag & MCCD without Police NOC -> still blocked
  api.mortuary.tagAndPrepareDocs(doctor, mlcRec.id, {
    tagNumber: 'TAG-MLC-02',
    deathCertificateNo: 'MCCD-2026-991',
    nocPoliceObtained: false,
  });
  api.mortuary.clearBilling(billing, mlcRec.id);
  assert.throws(
    () =>
      api.mortuary.releaseBody(admin, mlcRec.id, {
        relativeName: 'Brother Patel',
        relativeRelation: 'Brother',
        relativeIdProof: 'Aadhaar-XXXX-1234',
      }),
    ValidationError
  );

  // Obtain Police NOC -> release succeeds
  api.mortuary.tagAndPrepareDocs(doctor, mlcRec.id, {
    tagNumber: 'TAG-MLC-02',
    deathCertificateNo: 'MCCD-2026-991',
    nocPoliceObtained: true,
  });
  const released = api.mortuary.releaseBody(admin, mlcRec.id, {
    relativeName: 'Brother Patel',
    relativeRelation: 'Brother',
    relativeIdProof: 'Aadhaar-XXXX-1234',
  });
  assert.equal(released.status, 'released');
});

test('Step 8.8: Infection Control HAI surveillance, outbreak rule (>=2 same ward/type in 14d), hand hygiene & RBAC', () => {
  setupFreshDb();
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');

  assert.throws(() => api.infectionControl.getWorkspace(reception), ForbiddenError);
  assert.throws(() => api.infectionControl.updateHaiStatus(nurse, 'hai-seed-2', 'resolved'), ForbiddenError);

  const ws1 = api.infectionControl.getWorkspace(doctor);
  assert.ok(ws1.outbreakAlerts.length >= 1, 'Seeded 2 active Cardiac ICU CAUTI cases must trigger outbreak alert');
  assert.equal(ws1.outbreakAlerts[0].wardName, 'Cardiac ICU');

  // Resolving one case drops active count below 2 and clears the outbreak alert
  api.infectionControl.updateHaiStatus(doctor, 'hai-seed-2', 'resolved');
  const ws2 = api.infectionControl.getWorkspace(doctor);
  assert.equal(ws2.outbreakAlerts.length, 0);

  // Report new HAI case + Hand Hygiene audit
  const newHai = api.infectionControl.reportHaiCase(nurse, {
    patientId: 'pat-arogya-6',
    wardName: 'General Ward',
    bedCode: 'AHM-GW-02',
    infectionType: 'SSI',
    organism: 'MRSA',
    isolationRequired: true,
    isolationType: 'Contact',
  });
  assert.equal(newHai.status, 'suspected');

  const hh = api.infectionControl.recordHandHygieneAudit(nurse, {
    wardName: 'General Ward',
    staffCategory: 'Doctors',
    opportunitiesObserved: 25,
    compliantMoments: 22,
  });
  assert.equal(hh.compliancePercent, 88);
});

test('Step 8.9: Quality tooling (no accreditation claims), indicators, RCA/CAPA, audits & SOP docs', () => {
  setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');

  assert.throws(() => api.quality.getWorkspace(reception), ForbiddenError);

  const ws = api.quality.getWorkspace(admin);
  assert.match(ws.toolingNotice, /Support Tooling Only/i);
  assert.doesNotMatch(ws.toolingNotice, /NABH certified|accredited by/i);

  const ind = api.quality.addIndicator(admin, {
    code: 'QI-ER-01',
    name: 'ER Door-to-Doctor Time (median mins)',
    category: 'Clinical',
    targetValue: 10,
    actualValue: 8,
    unit: 'min',
    period: '2026-04',
  });
  assert.equal(ind.status, 'on_target');

  const inc = api.quality.reportIncident(admin, {
    location: 'Pharmacy Counter',
    category: 'Medication Error',
    severity: 'minor',
    description: 'Wrong strength dispensed and caught at bedside double-check',
  });
  const rca = api.quality.updateIncidentRcaCapa(admin, inc.id, {
    nextStatus: 'rca_in_progress',
    rcaSummary: '5-Why: Similar strip blister packs adjacent in bin',
  });
  const capa = api.quality.updateIncidentRcaCapa(admin, rca.id, {
    nextStatus: 'capa_assigned',
    capaAction: 'Separate strength shelves with red LASA dividers',
    capaOwnerName: 'Manish Joshi',
    capaDueDate: '2026-05-01',
  });
  const closed = api.quality.updateIncidentRcaCapa(admin, capa.id, { nextStatus: 'closed' });
  assert.equal(closed.status, 'closed');

  const chk = api.quality.addChecklist(admin, {
    title: 'OT Fire & Gas Manifold Audit',
    department: 'OT Complex',
    totalItems: 10,
    passedItems: 10,
  });
  assert.equal(chk.scorePercent, 100);

  const doc = api.quality.addDocument(admin, {
    docCode: 'SOP-LAB-009',
    title: 'Critical Value Read-Back Escalation SOP',
    department: 'Pathology',
    versionNo: '1.0',
    effectiveDate: '2026-04-01',
    reviewDueDate: '2027-04-01',
    status: 'approved',
  });
  assert.equal(doc.docCode, 'SOP-LAB-009');
});

test('Step 8.10: Grievance SLA timers, auto-escalation, resolution & patient acknowledgement', () => {
  setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const patientUser = api.auth.login('patient@arogyacare.in', 'demo123');

  // Seeded grv-seed-1 is already past SLA deadline
  const ws = api.grievance.getWorkspace(admin);
  const breached = ws.tickets.find((t) => t.id === 'grv-seed-1')!;
  assert.equal(breached.isSlaBreached, true);
  assert.ok(breached.remainingMinutes < 0);

  // Auto-escalation moves breached open ticket -> escalated
  const escalatedList = api.grievance.runSlaEscalationCheck(admin);
  assert.ok(escalatedList.some((t) => t.id === 'grv-seed-1'));
  assert.equal(getDb().grievanceTickets.find((t) => t.id === 'grv-seed-1')!.status, 'escalated');

  // Resolve and patient acknowledges
  const resolved = api.grievance.resolveTicket(admin, 'grv-seed-1', 'Explained tariff difference and waived bed upgrade delta.');
  assert.equal(resolved.status, 'resolved');

  const ack = api.grievance.acknowledgeResolution(patientUser, 'grv-seed-1', 5, 'Resolved promptly, thank you');
  assert.equal(ack.status, 'acknowledged');
  assert.equal(ack.patientAcknowledged, true);
});

test('Step 8.11: HR & Payroll licence expiry scheduling block, CSV attendance import, statutory PF/ESIC/PT/TDS, doctor revenue share & RBAC', () => {
  setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const nurse = api.auth.login('nurse@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');

  // Permission denial: nurse & reception cannot access HR/Payroll
  assert.throws(() => api.hrPayroll.getWorkspace(nurse), ForbiddenError);
  assert.throws(() => api.hrPayroll.getWorkspace(reception), ForbiddenError);

  // emp-seed-3 has licence expired 45 days ago (past 15d grace period)
  const emp3 = getDb().hrEmployees.find((e) => e.id === 'emp-seed-3')!;
  assert.equal(getLicenceCompliance(emp3).status, 'expired_blocked');

  const today = new Date().toISOString().slice(0, 10);
  assert.throws(
    () => api.hrPayroll.scheduleShift(admin, { employeeId: 'emp-seed-3', shiftDate: today, shiftCode: 'Evening' }),
    ValidationError
  );

  // Renewing licence unblocks scheduling
  const nextYear = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
  api.hrPayroll.renewLicence(admin, 'emp-seed-3', nextYear, 'AHT-2026-889');
  const shift = api.hrPayroll.scheduleShift(admin, { employeeId: 'emp-seed-3', shiftDate: today, shiftCode: 'Evening' });
  assert.equal(shift.status, 'scheduled');

  // Attendance CSV import & Leave decision
  const month = '2026-04';
  const csvResult = api.hrPayroll.importAttendanceCsv(
    admin,
    `employeeCode,date,status,hours\nEMP-0003,2026-04-02,absent,0\nEMP-0002,2026-04-02,present,8`
  );
  assert.equal(csvResult.importedCount, 2);

  const lv = api.hrPayroll.applyLeave(admin, {
    employeeId: 'emp-seed-3',
    leaveType: 'EL',
    fromDate: '2026-04-15',
    toDate: '2026-04-16',
    days: 2,
    reason: 'Personal work',
  });
  const approvedLv = api.hrPayroll.decideLeave(admin, lv.id, true);
  assert.equal(approvedLv.status, 'approved');

  // Payroll run computes EPF, ESIC, PT, TDS, LOP and Doctor Revenue Share
  const run = api.hrPayroll.runPayroll(admin, month);
  const docLine = run.lines.find((l) => l.employeeId === 'emp-seed-1')!;
  const techLine = run.lines.find((l) => l.employeeId === 'emp-seed-3')!;

  assert.ok(docLine.epfPaise > 0, 'EPF must be deducted');
  assert.ok(docLine.professionalTaxPaise > 0, 'Professional tax must be deducted');
  assert.ok(docLine.tdsPaise > 0, 'High-salary doctor must have TDS calculated');
  assert.ok(docLine.revenueSharePaise >= 0);
  assert.equal(techLine.lopDays, 1, '1 absent day in CSV must deduct 1 LOP day');
  assert.ok(techLine.esicPaise > 0, 'ESIC-eligible employee must have ESIC calculated');

  const approvedRun = api.hrPayroll.approveOrPayPayroll(admin, run.id, 'approve');
  assert.equal(approvedRun.status, 'approved');
  const paidRun = api.hrPayroll.approveOrPayPayroll(admin, run.id, 'pay');
  assert.equal(paidRun.status, 'paid');
});
