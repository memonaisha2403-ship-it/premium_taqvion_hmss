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

test('Step 4 LIS: enforced specimen flow, rejection/recollect, critical read-back, distinct-user validation, and 1 charge', () => {
  const db = setupFreshDb();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const pathologist = api.auth.login('pathologist@arogyacare.in', 'demo123');

  const initialCharges = db.charges.length;
  const wo = api.lis.createWorkOrder(labTech, {
    patientId: 'pat-arogya-2',
    testId: 'lt-kft',
    priority: 'stat',
  });
  assert.ok(wo.accessionNumber.startsWith('LAB-'));
  assert.equal(db.charges.length, initialCharges + 1);
  assert.equal(db.charges[0].id, wo.chargeId);

  // Invalid transition ordered -> in_process must fail
  assert.throws(() => api.lis.transitionSpecimen(labTech, wo.id, 'in_process'), StateTransitionError);

  // Collect -> Reject -> Recollect -> Collect -> Receive -> In Process
  api.lis.transitionSpecimen(labTech, wo.id, 'collected');
  const rejected = api.lis.transitionSpecimen(labTech, wo.id, 'rejected_sample', 'Hemolysed EDTA sample');
  assert.equal(rejected.status, 'rejected_sample');
  const recollect = api.lis.transitionSpecimen(labTech, wo.id, 'recollect');
  assert.equal(recollect.recollectCount, 1);
  api.lis.transitionSpecimen(labTech, wo.id, 'collected');
  api.lis.transitionSpecimen(labTech, wo.id, 'received');
  api.lis.transitionSpecimen(labTech, wo.id, 'in_process');

  // Enter results with critical potassium (6.4 mEq/L >= 6.0)
  const resulted = api.lis.enterResults(
    labTech,
    wo.id,
    [
      { parameterId: 'prm-cr', valueText: '1.2' },
      { parameterId: 'prm-k', valueText: '6.4' },
      { parameterId: 'prm-na', valueText: '139' },
    ],
    'Critical hyperkalaemia'
  );
  assert.equal(resulted.hasCriticalValue, true);
  assert.ok(resulted.criticalDetectedAt);
  assert.equal(resulted.resultValues.find((r) => r.code === 'K')?.flag, 'critical_high');

  // Critical read-back
  const readBacked = api.lis.recordCriticalReadBack(
    labTech,
    wo.id,
    'Dr. Kavita Deshmukh',
    'K+ 6.4 mEq/L read back and acknowledged'
  );
  assert.ok(readBacked.criticalReadBackAt);

  // Tech verify
  api.lis.verifyByTechnician(labTech, wo.id);

  // Lab tech lacks lab.sign permission
  assert.throws(() => api.lis.validateByPathologist(labTech, wo.id), ForbiddenError);

  // Even if someone has lab.sign, validator cannot be same user who entered/verified
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const patRole = db.roles.find((r) => r.tenantId === 'ten-arogya' && r.code === 'pathologist')!;
  const prevPerms = [...patRole.permissions];
  patRole.permissions = [...prevPerms, 'lab.update'];
  const pathWithUpdate = api.auth.login('pathologist@arogyacare.in', 'demo123');
  const woSameUser = api.lis.createWorkOrder(labTech, { patientId: 'pat-arogya-2', testId: 'lt-fbs' });
  api.lis.transitionSpecimen(pathWithUpdate, woSameUser.id, 'collected');
  api.lis.transitionSpecimen(pathWithUpdate, woSameUser.id, 'received');
  api.lis.transitionSpecimen(pathWithUpdate, woSameUser.id, 'in_process');
  api.lis.enterResults(pathWithUpdate, woSameUser.id, [{ parameterId: 'prm-fbs', valueText: '95' }]);
  api.lis.verifyByTechnician(pathWithUpdate, woSameUser.id);
  assert.throws(() => api.lis.validateByPathologist(pathWithUpdate, woSameUser.id), ForbiddenError);
  patRole.permissions = prevPerms;
  assert.ok(admin);

  // Valid different-user pathologist validate + release
  const validated = api.lis.validateByPathologist(pathologist, wo.id);
  assert.equal(validated.status, 'validated');
  const report = api.lis.releaseReport(pathologist, wo.id);
  assert.equal(report.versionNumber, 1);
  assert.equal(report.status, 'released');

  // Public zero-PHI verify endpoint
  const pub = api.lis.verifyLabReportPublic(report.verificationToken);
  assert.equal(pub.valid, true);
  assert.equal(pub.reportNumber, report.reportNumber);
});

test('Step 4 LIS: released report immutability, corrected report version chain, doctor notification & Westgard QC', () => {
  const db = setupFreshDb();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const pathologist = api.auth.login('pathologist@arogyacare.in', 'demo123');

  // Seeded released report V1
  const v1 = api.lis.listReportVersions(labTech, 'lwo-seed-1')[0];
  assert.equal(v1.versionNumber, 1);
  assert.equal(v1.status, 'released');

  // Released workOrder cannot be re-edited directly
  assert.throws(
    () => api.lis.enterResults(labTech, 'lwo-seed-1', [{ parameterId: 'prm-hb', valueText: '14.5' }]),
    StateTransitionError
  );

  // Request correction -> spawns V2 pending approval, V1 untouched
  const v2Pending = api.lis.requestReportCorrection(labTech, v1.id, {
    entries: [
      { parameterId: 'prm-hb', valueText: '13.9' },
      { parameterId: 'prm-wbc', valueText: '7600' },
      { parameterId: 'prm-plt', valueText: '248' },
    ],
    interpretation: 'Repeat analyzer check after clot check',
    correctionReason: 'Repeat verification confirmed slight Hb variance',
  });
  assert.equal(v2Pending.versionNumber, 2);
  assert.equal(v2Pending.status, 'pending_correction_approval');
  assert.equal(v1.status, 'released');

  // Lab tech cannot approve correction
  assert.throws(() => api.lis.approveReportCorrection(labTech, v2Pending.id), ForbiddenError);

  const beforeInbox = db.labResults.length;
  const v2Approved = api.lis.approveReportCorrection(pathologist, v2Pending.id);
  assert.equal(v2Approved.status, 'released');
  assert.equal(v1.status, 'superseded');
  assert.equal(v1.supersededByVersion, 2);
  assert.equal(db.labResults.length, beforeInbox + 1);
  assert.ok(db.labResults[0].testName.includes('CORRECTED V2'));

  // Version chain has 2 versions
  const chain = api.lis.listReportVersions(labTech, 'lwo-seed-1');
  assert.equal(chain.length, 2);
  assert.equal(chain[0].status, 'released');
  assert.equal(chain[1].status, 'superseded');

  // Cannot request correction on a superseded report
  assert.throws(
    () =>
      api.lis.requestReportCorrection(labTech, v1.id, {
        entries: [{ parameterId: 'prm-hb', valueText: '14.0' }],
        interpretation: 'Attempt on old version',
        correctionReason: 'Should fail on superseded version',
      }),
    ForbiddenError
  );

  // Westgard IQC evaluation
  const qcWarn = api.lis.recordQcEntry(labTech, {
    testId: 'lt-cbc',
    parameterCode: 'HB',
    parameterName: 'Haemoglobin',
    unit: 'g/dL',
    controlLevel: 'Level 1 (Normal)',
    lotNumber: 'BIO-QC-26A',
    targetMean: 13.5,
    targetSd: 0.3,
    measuredValue: 14.2,
  });
  assert.equal(qcWarn.westgardStatus, 'warning_1_2s');

  const qcReject = api.lis.recordQcEntry(labTech, {
    testId: 'lt-cbc',
    parameterCode: 'HB',
    parameterName: 'Haemoglobin',
    unit: 'g/dL',
    controlLevel: 'Level 1 (Normal)',
    lotNumber: 'BIO-QC-26A',
    targetMean: 13.5,
    targetSd: 0.3,
    measuredValue: 14.5,
  });
  assert.equal(qcReject.westgardStatus, 'reject_1_3s');
});

test('Step 4 Pharmacy: FEFO batch picking, signed Rx only, substitution, counter sale rules, near-expiry alerts & H1/Narcotic reconciliation', () => {
  const db = setupFreshDb();
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const pharm1 = api.auth.login('pharmacy@arogyacare.in', 'demo123');
  const pharm2 = api.auth.login('pharmacy2@arogyacare.in', 'demo123');

  // Near-expiry & reorder alerts
  const alerts = api.pharmacy.getStockAlerts(pharm1);
  assert.ok(alerts.expiring30.some((b) => b.batchNumber === 'TEL-25A'));
  assert.ok(alerts.expiring60.some((b) => b.batchNumber === 'DOLO-101'));
  assert.ok(alerts.expiring90.some((b) => b.batchNumber === 'GLY-88C'));
  assert.ok(alerts.lowStock.some((x) => x.drug.code === 'PH-AZITH500'));

  // Counter sale blocks Schedule H1 / X_Narcotic without signed Rx
  assert.throws(
    () =>
      api.pharmacy.counterSale(pharm1, {
        patientName: 'Walk-in Test',
        lines: [{ formularyDrugId: 'fd-8', qty: 2 }],
      }),
    ForbiddenError
  );
  assert.throws(
    () =>
      api.pharmacy.counterSale(pharm1, {
        patientName: 'Walk-in Test',
        lines: [{ formularyDrugId: 'fd-9', qty: 1 }],
      }),
    ForbiddenError
  );

  // Create encounter & draft Rx -> dispensing draft must fail
  const enc = api.emr.getOrCreateEncounterForAppointment(doctor, 'apt-ahm-1');
  const rx = api.rx.saveDraft(doctor, {
    encounterId: enc.id,
    items: [
      {
        id: 'rx-i1',
        drugId: 'drg-telma',
        genericName: 'Telmisartan',
        brandName: 'Telma 40',
        drugClass: 'ARB',
        allergyGroup: 'arb',
        dose: '40 mg',
        frequency: 'OD',
        durationDays: 35,
        route: 'Oral',
        timingInstruction: 'Morning',
      },
      {
        id: 'rx-i2',
        drugId: 'drg-alprax',
        genericName: 'Alprazolam',
        brandName: 'Alprax 0.25',
        drugClass: 'Benzodiazepine',
        allergyGroup: 'benzodiazepine',
        dose: '0.25 mg',
        frequency: 'HS',
        durationDays: 5,
        route: 'Oral',
        timingInstruction: 'Bedtime',
      },
    ],
    generalAdvice: 'Monitor BP',
    printLanguage: 'en',
  });
  assert.throws(
    () =>
      api.pharmacy.dispenseFromPrescription(pharm1, {
        prescriptionId: rx.id,
        lines: [{ formularyDrugId: 'fd-5', qty: 10 }],
      }),
    ForbiddenError
  );

  // Sign Rx, then dispense 40 units of Telmisartan (30 from TEL-25A [exp 25d] + 10 from TEL-26B [exp 320d]) + 5 Alprax
  api.rx.signPrescription(doctor, rx.id);
  const chargeCountBefore = db.charges.length;
  const disp = api.pharmacy.dispenseFromPrescription(pharm1, {
    prescriptionId: rx.id,
    lines: [
      { formularyDrugId: 'fd-5', qty: 40, prescribedQty: 40 },
      { formularyDrugId: 'fd-8', qty: 5, prescribedQty: 5 },
    ],
  });

  // 1 charge posted for the dispense
  assert.equal(db.charges.length, chargeCountBefore + 1);
  assert.equal(disp.chargeId, db.charges[0].id);

  // Verify FEFO order on Telmisartan
  const telLines = disp.items.filter((i) => i.drugId === 'fd-5');
  assert.equal(telLines.length, 2);
  assert.equal(telLines[0].batchNumber, 'TEL-25A');
  assert.equal(telLines[0].dispensedQty, 30);
  assert.equal(telLines[1].batchNumber, 'TEL-26B');
  assert.equal(telLines[1].dispensedQty, 10);

  // Negative stock strictly blocked
  assert.throws(
    () =>
      api.pharmacy.counterSale(pharm1, {
        patientName: 'Overdraw Test',
        lines: [{ formularyDrugId: 'fd-5', qty: 500 }],
      }),
    ValidationError
  );

  // Generic substitution allowed on Amoxicillin+Clav (Clavam 625 instead of Augmentin)
  const subDisp = api.pharmacy.dispenseFromPrescription(pharm1, {
    prescriptionId: rx.id,
    lines: [{ formularyDrugId: 'fd-3', qty: 6, prescribedQty: 10, substitutedFromDrugName: 'Augmentin 625' }],
    isPartial: true,
  });
  assert.equal(subDisp.status, 'partially_dispensed');
  assert.equal(subDisp.items[0].substitutedFromDrugName, 'Augmentin 625');

  // Schedule H1 Maker-Checker: pharm1 (maker) cannot verify own entry; pharm2 (different user) verifies
  const pendingNarc = api.pharmacy.listNarcoticRegister(pharm1).find((n) => n.checkerStatus === 'pending_verification')!;
  assert.ok(pendingNarc);
  assert.throws(() => api.pharmacy.verifyNarcoticEntry(pharm1, pendingNarc.id, 'verified'), ForbiddenError);
  const verifiedNarc = api.pharmacy.verifyNarcoticEntry(pharm2, pendingNarc.id, 'verified', 'Checked strip count');
  assert.equal(verifiedNarc.checkerStatus, 'verified');

  // Return 2 units of Alprax -> restores batch and reconciles register
  const alpraxItem = disp.items.find((i) => i.drugId === 'fd-8')!;
  api.pharmacy.processReturn(pharm1, {
    dispenseId: disp.id,
    reason: 'Patient discontinued sleep medication',
    items: [{ batchId: alpraxItem.batchId, drugId: 'fd-8', qtyReturned: 2 }],
  });

  // Narcotic reconciliation must reconcile 100% across all controlled drugs
  const recon = api.pharmacy.getNarcoticReconciliation(pharm1);
  assert.ok(recon.length >= 3);
  for (const row of recon) {
    assert.equal(row.reconciled, true, `Expected ${row.drugName} ledger (${row.ledgerBalance}) == physical (${row.physicalStock})`);
  }
});

test('Step 4 Central Store: Indent FEFO issue, PO -> GRN 3-way match, and maker-checker Stock Adjustments / Stock-Take', () => {
  setupFreshDb();
  const storeMgr = api.auth.login('store@arogyacare.in', 'demo123');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const pharm1 = api.auth.login('pharmacy@arogyacare.in', 'demo123');

  // 1. Seeded Indent: approve by admin -> issue FEFO by store manager -> transfers Azithral to Pharmacy
  const azBeforePharm = api.pharmacy.listBatches(pharm1, 'pharmacy').filter((b) => b.drugId === 'fd-4').reduce((s, b) => s + b.qtyAvailable, 0);
  api.store.approveIndent(admin, 'ind-seed-1', true);
  const issuedInd = api.store.issueIndent(storeMgr, 'ind-seed-1');
  assert.equal(issuedInd.status, 'issued');
  const azAfterPharm = api.pharmacy.listBatches(pharm1, 'pharmacy').filter((b) => b.drugId === 'fd-4').reduce((s, b) => s + b.qtyAvailable, 0);
  assert.equal(azAfterPharm, azBeforePharm + 50);

  // 2. PO -> GRN 3-way match (matched & variance_flagged)
  const grnMatched = api.store.receiveGrn(storeMgr, {
    poId: 'po-seed-1',
    vendorInvoiceNumber: 'GPD/INV/2026-01',
    vendorInvoiceDate: '2026-04-02',
    vendorInvoiceAmountPaise: Math.round(300 * 140 * 1.12),
    items: [
      {
        itemId: 'si-2',
        batchNumber: 'DOLO-GRN-1',
        expiryDate: '2028-06-30',
        qtyReceived: 300,
        unitCostPaise: 140,
        mrpPaise: 227,
      },
    ],
  });
  assert.equal(grnMatched.threeWayMatchStatus, 'matched');

  const po2 = api.store.createPurchaseOrder(storeMgr, {
    vendorId: 'vnd-1',
    items: [{ itemId: 'si-3', qtyOrdered: 100, unitCostPaise: 850 }],
  });
  api.store.approvePurchaseOrder(admin, po2.id);
  const grnVariance = api.store.receiveGrn(storeMgr, {
    poId: po2.id,
    vendorInvoiceNumber: 'GPD/INV/2026-02',
    vendorInvoiceDate: '2026-04-02',
    vendorInvoiceAmountPaise: 120000, // intentional variance from ~95200
    items: [
      {
        itemId: 'si-3',
        batchNumber: 'TEL-GRN-2',
        expiryDate: '2028-08-31',
        qtyReceived: 100,
        unitCostPaise: 850,
        mrpPaise: 1233,
      },
    ],
  });
  assert.equal(grnVariance.threeWayMatchStatus, 'variance_flagged');

  // 3. Stock adjustment blocks negative stock & requires maker != checker
  const centralBatch = api.store.listCentralBatches(storeMgr)[0];
  assert.throws(
    () =>
      api.store.requestStockAdjustment(storeMgr, {
        batchId: centralBatch.id,
        deltaQty: -(centralBatch.qtyAvailable + 10),
        reason: 'Attempt negative stock',
      }),
    ValidationError
  );
  const adj = api.store.requestStockAdjustment(storeMgr, {
    batchId: centralBatch.id,
    deltaQty: -2,
    reason: 'Damaged outer carton on inspection',
  });
  // Self-approval blocked (maker-checker)
  assert.throws(() => api.store.approveStockAdjustment(storeMgr, adj.id, true), ForbiddenError);
  const qtyBeforeAdj = centralBatch.qtyAvailable;
  api.store.approveStockAdjustment(admin, adj.id, true);
  assert.equal(centralBatch.qtyAvailable, qtyBeforeAdj - 2);

  // 4. Stock-take variance approval
  const st = api.store.createStockTake(storeMgr, {
    location: 'central_store',
    counts: [{ batchId: centralBatch.id, countedQty: centralBatch.qtyAvailable - 1 }],
  });
  assert.equal(st.totalVarianceUnits, -1);
  assert.throws(() => api.store.approveStockTake(storeMgr, st.id), ForbiddenError);
  const approvedSt = api.store.approveStockTake(admin, st.id);
  assert.equal(approvedSt.status, 'approved');
});
