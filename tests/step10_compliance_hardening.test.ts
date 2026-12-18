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
import { DPDP_STANDALONE_NOTICES } from '../src/api/seedStep10';
import { validateFhirR4Bundle } from '../src/utils/fhirR4';
import { safeLog, scrubForLog } from '../src/utils/logScrubber';
import { TenantIsolationError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

test('Step 10.1: ABDM-ready screens (not certified), care contexts, artefacts & FHIR R4 structural validation', () => {
  setupFreshDb();
  const docSession = api.auth.login('doctor@arogyacare.in', 'demo123');
  const adminSession = api.auth.login('admin@arogyacare.in', 'demo123');

  const ws = api.compliance.getAbdmWorkspace(docSession);
  assert.equal(ws.bannerText, 'ABDM sandbox integration not yet completed');
  assert.equal(ws.isCertified, false);
  assert.ok(ws.careContexts.length >= 2);
  assert.ok(ws.careContexts.every((c) => c.isUnverified === true));
  assert.ok(ws.consentArtefacts.every((a) => a.isUnverified === true));

  const cc = api.compliance.linkAbdmCareContext(adminSession, {
    patientId: 'pat-arogya-2',
    abhaNumber: '91-4421-8801-1099',
    abhaAddress: 'diya.parmar@abdm',
    displayTitle: 'OPD Follow-Up Endocrinology',
  });
  assert.equal(cc.isUnverified, true);
  assert.ok(cc.hipEndpointMarker.includes('UNVERIFIED'));

  const art = api.compliance.recordConsentArtefact(adminSession, {
    patientId: 'pat-arogya-2',
    hiecmHandle: 'diya.parmar@sbx',
    purposeCode: 'CAREMGT',
    hiTypes: ['OPConsultation', 'Prescription'],
    dateRangeFrom: '2026-01-01',
    dateRangeTo: '2026-12-31',
  });
  assert.equal(art.status, 'granted');
  assert.equal(art.isUnverified, true);
  const revoked = api.compliance.revokeAbdmConsentArtefact(adminSession, art.id);
  assert.equal(revoked.status, 'revoked');

  // Export & validate FHIR R4 Bundle
  const { bundle, validation } = api.compliance.exportPatientFhirR4Bundle(docSession, 'pat-arogya-1');
  assert.equal(bundle.resourceType, 'Bundle');
  assert.equal(bundle.type, 'collection');
  assert.equal(bundle.total, bundle.entry.length);
  assert.equal(validation.valid, true, `Expected valid FHIR R4 bundle, got errors: ${validation.errors.join('; ')}`);
  assert.ok((validation.resourceCounts.Patient ?? 0) >= 1);

  // Structural validator rejects broken reference
  const broken = structuredClone(bundle);
  broken.entry.push({
    fullUrl: 'urn:uuid:broken-obs',
    resource: {
      resourceType: 'Observation',
      id: 'broken-obs',
      status: 'final',
      code: { text: 'Test' },
      subject: { reference: 'Patient/non-existent-id' },
    },
  });
  broken.total = broken.entry.length;
  const badRes = validateFhirR4Bundle(broken);
  assert.equal(badRes.valid, false);
  assert.ok(badRes.errors.some((e) => e.includes('unknown patient')));

  // Tenant isolation check
  assert.throws(
    () => api.compliance.exportPatientFhirR4Bundle(adminSession, 'pat-surya-1'),
    TenantIsolationError
  );
});

test('Step 10.2: DPDP multilingual notices, minor guardian consent, legal-retention exception blocking erasure & breach export', () => {
  setupFreshDb();
  const adminSession = api.auth.login('admin@arogyacare.in', 'demo123');
  const recSession = api.auth.login('reception@arogyacare.in', 'demo123');

  // Notices in English, Hindi, Gujarati
  assert.ok(DPDP_STANDALONE_NOTICES.length >= 4);
  for (const n of DPDP_STANDALONE_NOTICES) {
    assert.ok(n.title.en.length > 5 && n.title.hi.length > 5 && n.title.gu.length > 5);
    assert.ok(n.purposeSummary.en && n.purposeSummary.hi && n.purposeSummary.gu);
  }

  // Minor (<18y) guardian consent required
  assert.throws(
    () =>
      api.compliance.submitDpdpRequest(recSession, {
        patientId: 'pat-arogya-minor1',
        requestType: 'access',
        details: 'Attempt without guardian confirmation',
        guardianConfirmed: false,
      }),
    ValidationError
  );

  const minorReq = api.compliance.submitDpdpRequest(recSession, {
    patientId: 'pat-arogya-minor1',
    requestType: 'access',
    details: 'Guardian verified access request for paediatric immunisation summary',
    guardianName: 'Aarav Vyas (Father)',
    guardianConfirmed: true,
  });
  assert.equal(minorReq.isMinor, true);
  assert.equal(minorReq.guardianVerified, true);

  // Correction request updates city cleanly
  const corrReq = api.compliance.submitDpdpRequest(recSession, {
    patientId: 'pat-arogya-2',
    requestType: 'correction',
    details: 'Update city to Gandhinagar',
    correctionField: 'city',
    correctionNewValue: 'Gandhinagar',
  });
  const processedCorr = api.compliance.processDpdpRequest(adminSession, corrReq.id, {
    action: 'fulfill',
    resolutionNotes: 'Verified updated address proof',
  });
  assert.equal(processedCorr.status, 'fulfilled');
  assert.equal(api.patients.getById(adminSession, 'pat-arogya-2').city, 'Gandhinagar');

  // Legal-retention exception blocks erasure for patient with billing/clinical/MLC records
  const erasureReq = api.compliance.submitDpdpRequest(recSession, {
    patientId: 'pat-arogya-1',
    requestType: 'erasure',
    details: 'Patient requested erasure of all records',
  });
  assert.ok(erasureReq.retentionHolds.length >= 1);
  const blockedErasure = api.compliance.processDpdpRequest(adminSession, erasureReq.id, {
    action: 'fulfill',
    resolutionNotes: 'Attempted fulfillment — statutory retention check runs automatically',
  });
  assert.equal(blockedErasure.status, 'blocked_legal_retention');
  assert.equal(api.patients.getById(adminSession, 'pat-arogya-1').fullName, 'Aarav Vyas');

  // Synthetic patient with zero holds CAN be erased
  const tempPat = api.patients.create(recSession, {
    fullName: 'Temporary Erasure Candidate',
    sex: 'F',
    dob: '1992-05-12',
    mobile: '9825099887',
    city: 'Ahmedabad',
    pinCode: '380009',
    payerClass: 'cash',
    consents: { treatment: true, data_sharing: false, communication: false, language: 'en' },
  });
  const cleanErasure = api.compliance.submitDpdpRequest(recSession, {
    patientId: tempPat.id,
    requestType: 'erasure',
    details: 'Zero clinical/billing holds — erase demographic data',
  });
  assert.equal(cleanErasure.retentionHolds.length, 0);
  const doneErasure = api.compliance.processDpdpRequest(adminSession, cleanErasure.id, {
    action: 'fulfill',
    resolutionNotes: 'No statutory holds exist; personal identifiers erased.',
  });
  assert.equal(doneErasure.status, 'fulfilled');
  assert.ok(api.patients.getById(adminSession, tempPat.id).fullName.startsWith('[ERASED PER DPDP'));

  // Consent withdrawal + breach log export
  const wd = api.compliance.withdrawDpdpConsent(recSession, {
    patientId: 'pat-arogya-2',
    consentType: 'treatment',
    reason: 'Patient requested withdrawal',
  });
  assert.ok(wd.revokedCount >= 1);

  const breach = api.compliance.logBreachEvent(adminSession, {
    title: 'Test Device Screen Lock Delay',
    category: 'configuration_exposure',
    severity: 'medium',
    affectedPatientCount: 2,
    dataCategoriesExposed: ['UHID', 'Queue Token'],
    rootCause: 'Kiosk browser idle check bypassed manually',
    containmentActions: 'Enforced 15-minute idle lock and cleared kiosk session',
  });
  const exportedBreaches = api.compliance.exportBreachReport(adminSession);
  assert.ok(exportedBreaches.some((b) => b.id === breach.id));
});

test('Step 10.3: Offline encrypted OPD & billing queue, idempotent replay & conflict resolution', async () => {
  setupFreshDb();
  const recSession = api.auth.login('reception@arogyacare.in', 'demo123');
  const billSession = api.auth.login('billing@arogyacare.in', 'demo123');

  // Create a fresh booked appointment and fresh unbilled bill to test offline queue
  const aptDate = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const apt = api.opd.bookAppointment(recSession, {
    patientId: 'pat-arogya-1',
    doctorId: 'usr-arogya-doc1',
    appointmentDate: aptDate,
    slotTime: '10:00',
    source: 'walk_in',
    visitType: 'follow_up',
  });

  const chg = api.billing.postCharge(billSession, {
    patientId: 'pat-arogya-1',
    sourceRef: 'offline-test-chg-1',
    serviceName: 'Offline Follow-Up Dressing',
    quantity: 1,
    unitPricePaise: 50000,
    gstPercent: 0,
    description: 'Dressing charge for offline payment test',
  });
  const bill = api.billing.createBill(billSession, {
    patientId: 'pat-arogya-1',
    seriesType: 'opd',
    chargeIds: [chg.id],
  });

  const qCheckin = await api.compliance.enqueueOfflineAction(recSession, {
    operationKind: 'opd_checkin',
    idempotencyKey: 'OFF-CHK-UNIQUE-01',
    targetRecordId: apt.id,
    expectedVersion: apt.version,
    summaryLabel: `Check-In ${apt.patientUhid}`,
    payload: { appointmentId: apt.id, expectedVersion: apt.version },
  });

  const qPay = await api.compliance.enqueueOfflineAction(billSession, {
    operationKind: 'billing_payment',
    idempotencyKey: 'OFF-PAY-UNIQUE-01',
    targetRecordId: bill.id,
    expectedVersion: bill.version,
    summaryLabel: `Payment ₹250 -> ${bill.billNumber}`,
    payload: {
      billId: bill.id,
      expectedVersion: bill.version,
      splits: [{ mode: 'cash', amountPaise: 25000 }],
      notes: 'Offline cash desk',
    },
  });

  // Verify payload stored encrypted (zero plaintext mobile/billId/amount strings in ciphertext envelope)
  const serializedPayEnv = JSON.stringify(qPay.encryptedEnvelope);
  assert.ok(qPay.encryptedEnvelope.ciphertextBase64.length > 16);
  assert.ok(!serializedPayEnv.includes(bill.id));
  assert.ok(!serializedPayEnv.includes('25000'));
  assert.ok(!JSON.stringify(qCheckin.encryptedEnvelope).includes(apt.id));

  // Offline mode rejects replay
  await assert.rejects(
    () => api.compliance.replayOfflineQueue(billSession, { simulateOffline: true }),
    ValidationError
  );

  // Reconnect replay syncs both actions (reception holds both appointments.update & billing.create)
  const sync1 = await api.compliance.replayOfflineQueue(recSession);
  assert.equal(sync1.synced, 2);
  assert.equal(sync1.conflicts, 0);

  // Duplicate queue entry with SAME idempotencyKey replays idempotently (does NOT double-pay)
  await api.compliance.enqueueOfflineAction(billSession, {
    operationKind: 'billing_payment',
    idempotencyKey: 'OFF-PAY-UNIQUE-01',
    targetRecordId: bill.id,
    expectedVersion: bill.version,
    summaryLabel: `Duplicate Payment ₹250 -> ${bill.billNumber}`,
    payload: {
      billId: bill.id,
      expectedVersion: bill.version,
      splits: [{ mode: 'cash', amountPaise: 25000 }],
    },
  });
  const sync2 = await api.compliance.replayOfflineQueue(billSession);
  assert.equal(sync2.skippedIdempotent, 1);
  assert.equal(sync2.synced, 0);

  const updatedBill = api.billing.listBills(billSession, 'pat-arogya-1').find((b) => b.id === bill.id)!;
  assert.equal(updatedBill.paidPaise, 25000);
  assert.equal(updatedBill.balanceDuePaise, 25000);

  // Conflict detection & resolution: queue payment with stale version after server payment advances bill
  const staleVersion = updatedBill.version;
  await api.billing.recordPayment(billSession, {
    billId: bill.id,
    splits: [{ mode: 'upi', amountPaise: 10000 }],
  });
  const conflictItem = await api.compliance.enqueueOfflineAction(billSession, {
    operationKind: 'billing_payment',
    idempotencyKey: 'OFF-PAY-CONFLICT-01',
    targetRecordId: bill.id,
    expectedVersion: staleVersion,
    summaryLabel: `Stale Payment ₹200 -> ${bill.billNumber}`,
    payload: {
      billId: bill.id,
      expectedVersion: staleVersion,
      splits: [{ mode: 'cash', amountPaise: 20000 }],
    },
  });
  const syncConflict = await api.compliance.replayOfflineQueue(billSession);
  assert.equal(syncConflict.conflicts, 1);

  const dbAfterConflict = getDb();
  const flagged = dbAfterConflict.offlineSyncQueue.find((q) => q.id === conflictItem.id)!;
  assert.equal(flagged.status, 'conflict');
  assert.ok(flagged.conflictReason?.includes('version'));

  // Resolve conflict with Keep Server
  const resolved = await api.compliance.resolveOfflineConflict(billSession, flagged.id, 'keep_server');
  assert.equal(resolved.status, 'discarded');
  assert.equal(resolved.resolutionChoice, 'keep_server');
});

test('Step 10.4 & 10.5: Full tenant export isolation & PHI log scrubber removes all patient identifiers', () => {
  setupFreshDb();
  const ownerSession = api.auth.login('owner@arogyacare.in', 'demo123');

  const { pkg, csvRows } = api.compliance.exportFullTenantData(ownerSession);
  assert.equal(pkg.tenantId, 'ten-arogya');
  assert.ok(csvRows.length > 20);

  // Verify zero passwordDemo leaked and zero ten-surya data leaked
  const jsonExport = JSON.stringify(pkg);
  assert.ok(!jsonExport.includes('demo123'));
  assert.ok(!jsonExport.includes('ten-surya'));
  assert.ok(!jsonExport.includes('Omkar Deshpande'));

  // Log scrubber test: prove ZERO patient PHI appears in console/structured logs
  const patient = api.patients.getById(ownerSession, 'pat-arogya-1');
  const sensitivePayload = {
    action: 'encounter_save',
    patientName: patient.fullName,
    fullName: patient.fullName,
    mobile: patient.mobile,
    abhaNumber: '91-4421-8801-1000',
    abhaAddress: 'aarav.vyas@abdm',
    idProofNumberMasked: 'XXXX-XXXX-8842',
    email: 'aarav.vyas@example.in',
    otpCode: '482910',
    subjective: 'Chest tightness since 2 days',
    error: new Error(
      `Failed notification to ${patient.fullName} mobile 9825099001 ABHA 91-4421-8801-1000 ID XXXX-XXXX-8842`
    ),
  };

  const scrubbed = scrubForLog(sensitivePayload, [patient.fullName, patient.mobile]);
  const lines: string[] = [];
  safeLog('info', 'audit_trace', scrubbed, [patient.fullName, patient.mobile], (line) => lines.push(line));
  const logLine = lines[0];

  assert.ok(!logLine.includes(patient.fullName), 'Patient fullName leaked into log');
  assert.ok(!logLine.includes(patient.mobile), 'Patient mobile leaked into log');
  assert.ok(!logLine.includes('91-4421-8801-1000'), 'ABHA number leaked into log');
  assert.ok(!logLine.includes('aarav.vyas@abdm'), 'ABHA address leaked into log');
  assert.ok(!logLine.includes('XXXX-XXXX-8842'), 'Masked ID leaked into log');
  assert.ok(!logLine.includes('aarav.vyas@example.in'), 'Email leaked into log');
  assert.ok(!logLine.includes('482910'), 'OTP leaked into log');
  assert.ok(!logLine.includes('Chest tightness'), 'Clinical note leaked into log');
});
