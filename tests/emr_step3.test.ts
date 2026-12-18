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
import { hasPermission } from '../src/api/guard';
import { DRUG_CATALOG, searchDrugs } from '../src/data/drugs';
import { ICD10_CATALOG, searchIcd10 } from '../src/data/icd10';
import { RX_PRINT_LABELS } from '../src/i18n/rxPrintStrings';
import { ForbiddenError, StateTransitionError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

test('Step 3 datasets: ICD-10 has >= 300 codes and Drug catalog supports generic & brand search', () => {
  assert.ok(ICD10_CATALOG.length >= 300, `Expected >= 300 ICD-10 codes, got ${ICD10_CATALOG.length}`);
  assert.ok(DRUG_CATALOG.length >= 50, `Expected >= 50 drugs, got ${DRUG_CATALOG.length}`);
  assert.ok(searchIcd10('J06').some((c) => c.code === 'J06.9'));
  assert.ok(searchDrugs('Dolo').some((d) => d.genericName === 'Paracetamol'));
  assert.ok(searchDrugs('Amoxicillin').some((d) => d.brandName.includes('Augmentin')));
  assert.ok(RX_PRINT_LABELS.en && RX_PRINT_LABELS.hi && RX_PRINT_LABELS.gu);
});

test('Step 3 RBAC: reception cannot view clinical notes; doctor cannot edit billing or admin templates; resident requires co-sign', () => {
  const db = setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const resident = api.auth.login('resident@arogyacare.in', 'demo123');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');

  // Reception blocked from clinical EMR & prescriptions
  assert.throws(() => api.emr.getDoctorDashboard(reception), ForbiddenError);
  assert.throws(() => api.emr.getPatientChart(reception, 'pat-arogya-1'), ForbiddenError);
  assert.throws(() => api.emr.getOrCreateEncounterForAppointment(reception, 'apt-ahm-1'), ForbiddenError);

  // Reception Patient 360 hides clinical encounters & Rx
  const rec360 = api.patients.get360Data(reception, 'pat-arogya-1');
  assert.equal(rec360.timeline.some((t) => t.kind === 'encounter' || t.kind === 'prescription'), false);

  // Doctor cannot edit billing and cannot edit specialty templates
  assert.equal(hasPermission(doctor, 'billing.create'), false);
  assert.equal(hasPermission(doctor, 'billing.update'), false);
  const templates = api.emr.getTemplates(doctor);
  assert.equal(templates.length, 9);
  assert.throws(
    () => api.emr.updateTemplate(doctor, templates[0].id, { chiefComplaintPrompt: 'Unauthorized edit' }),
    ForbiddenError
  );

  // Hospital Admin can edit specialty templates
  const updatedTpl = api.emr.updateTemplate(admin, templates[0].id, {
    chiefComplaintPrompt: 'Updated specialty intake prompt',
  });
  assert.equal(updatedTpl.chiefComplaintPrompt, 'Updated specialty intake prompt');

  // Resident can draft & request co-sign, but CANNOT sign directly
  const enc = api.emr.getOrCreateEncounterForAppointment(resident, 'apt-ahm-4');
  api.emr.saveEncounter(resident, enc.id, {
    subjective: 'Chest discomfort on exertion for 2 days',
    assessment: 'Stable angina evaluation',
  });
  assert.throws(() => api.emr.signEncounter(resident, enc.id), ForbiddenError);

  const pendingEnc = api.emr.requestEncounterCosign(resident, enc.id, doctor.userId);
  assert.equal(pendingEnc.status, 'pending_cosign');

  const cosignedEnc = api.emr.cosignEncounter(doctor, enc.id);
  assert.equal(cosignedEnc.status, 'signed');
  assert.equal(cosignedEnc.cosignedBy, doctor.userId);

  // Resident Rx co-sign flow
  const rxDraft = api.rx.saveDraft(resident, {
    encounterId: enc.id,
    items: [
      {
        id: 'i1',
        drugId: 'drg-1',
        genericName: 'Paracetamol',
        brandName: 'Dolo 650',
        drugClass: 'Analgesic / Antipyretic',
        allergyGroup: 'paracetamol',
        dose: '1 tab',
        frequency: 'SOS',
        durationDays: 3,
        route: 'Oral',
        timingInstruction: 'After Food',
      },
    ],
    generalAdvice: 'Rest and hydration',
    printLanguage: 'hi',
  });
  assert.throws(() => api.rx.signPrescription(resident, rxDraft.id), ForbiddenError);
  const pendingRx = api.rx.requestRxCosign(resident, rxDraft.id, doctor.userId);
  assert.equal(pendingRx.status, 'pending_cosign');
  const cosignedRx = api.rx.cosignPrescription(doctor, rxDraft.id);
  assert.equal(cosignedRx.status, 'signed');
  assert.equal(cosignedRx.cosignedByName, doctor.userName);

  // Resident certificate co-sign flow
  const cert = api.orders.createDocument(resident, {
    encounterId: enc.id,
    docType: 'referral_letter',
    title: 'Cardiology Referral',
    diagnosisSummary: 'Exertional chest discomfort',
    body: 'Kindly evaluate for TMT and 2D Echo.',
    referredToSpecialty: 'Cardiology',
  });
  assert.throws(() => api.orders.signDocument(resident, cert.id), ForbiddenError);
  api.orders.requestDocumentCosign(resident, cert.id, doctor.userId);
  const cosignedCert = api.orders.cosignDocument(doctor, cert.id);
  assert.equal(cosignedCert.status, 'signed');
});

test('Signed encounter, Rx, and certificate become immutable and maintain a versioned addendum chain', () => {
  setupFreshDb();
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');

  const enc = api.emr.getOrCreateEncounterForAppointment(doctor, 'apt-ahm-1');
  api.emr.saveEncounter(doctor, enc.id, {
    subjective: 'Knee pain after stair climbing',
    objective: 'Mild medial joint line tenderness',
    assessment: 'Early knee osteoarthritis',
    plan: 'Physiotherapy and topical analgesia',
    icd10Diagnoses: [{ code: 'M17.9', title: 'Osteoarthritis of knee, unspecified', isPrimary: true }],
  });
  const signedEnc = api.emr.signEncounter(doctor, enc.id);
  assert.equal(signedEnc.status, 'signed');

  // Direct edits blocked
  assert.throws(
    () => api.emr.saveEncounter(doctor, signedEnc.id, { assessment: 'Tampered assessment' }),
    ForbiddenError
  );

  // Versioned addenda chain
  api.emr.addEncounterAddendum(doctor, signedEnc.id, 'Patient also reports morning stiffness ~15 min.');
  const withTwoAddenda = api.emr.addEncounterAddendum(doctor, signedEnc.id, 'X-ray AP standing ordered.');
  assert.equal(withTwoAddenda.addenda.length, 2);
  assert.equal(withTwoAddenda.addenda[0].addendumNumber, 1);
  assert.equal(withTwoAddenda.addenda[1].addendumNumber, 2);

  // Certificate immutability & addendum chain
  const cert = api.orders.createDocument(doctor, {
    encounterId: signedEnc.id,
    docType: 'medical_certificate',
    title: 'Leave & Fitness Certificate',
    diagnosisSummary: 'Acute knee strain',
    body: 'Advised 3 days rest.',
    fitnessStatus: 'light_duty',
  });
  api.orders.signDocument(doctor, cert.id);
  assert.throws(() => api.orders.updateDocument(doctor, cert.id, { body: 'Edited body' }), ForbiddenError);
  const certWithAdd = api.orders.addDocumentAddendum(doctor, cert.id, 'Extended light duty for 1 additional week.');
  assert.equal(certWithAdd.addenda.length, 1);
  assert.equal(certWithAdd.addenda[0].addendumNumber, 1);
});

test('Drug-allergy and duplicate-therapy alerts fire, require override reason, and log override to AuditEvent; QR verification hides PHI', () => {
  const db = setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');

  // pat-arogya-1 (Aarav Vyas) has seeded severe Penicillin allergy; book a fresh OPD visit today
  const today = new Date().toISOString().slice(0, 10);
  const apt = api.opd.bookAppointment(reception, {
    patientId: 'pat-arogya-1',
    doctorId: doctor.userId,
    appointmentDate: today,
    slotTime: '17:30',
    source: 'reception',
    visitType: 'follow_up',
    arriveImmediately: true,
  });
  const enc = api.emr.getOrCreateEncounterForAppointment(doctor, apt.id);
  api.emr.saveEncounter(doctor, enc.id, {
    subjective: 'Acute sinusitis symptoms',
    assessment: 'Acute bacterial rhinosinusitis',
  });

  const augmentin = DRUG_CATALOG.find((d) => d.id === 'drg-3')!;
  const brufen = DRUG_CATALOG.find((d) => d.id === 'drg-16')!;
  const voveran = DRUG_CATALOG.find((d) => d.id === 'drg-17')!;

  const rx = api.rx.saveDraft(doctor, {
    encounterId: enc.id,
    items: [
      {
        id: 'rx-it-1',
        drugId: augmentin.id,
        genericName: augmentin.genericName,
        brandName: augmentin.brandName,
        drugClass: augmentin.drugClass,
        allergyGroup: augmentin.allergyGroup,
        dose: '1 tab',
        frequency: 'BD',
        durationDays: 5,
        route: 'Oral',
        timingInstruction: 'After Food',
      },
      {
        id: 'rx-it-2',
        drugId: brufen.id,
        genericName: brufen.genericName,
        brandName: brufen.brandName,
        drugClass: brufen.drugClass,
        allergyGroup: brufen.allergyGroup,
        dose: '1 tab',
        frequency: 'BD',
        durationDays: 3,
        route: 'Oral',
        timingInstruction: 'After Food',
      },
      {
        id: 'rx-it-3',
        drugId: voveran.id,
        genericName: voveran.genericName,
        brandName: voveran.brandName,
        drugClass: voveran.drugClass,
        allergyGroup: voveran.allergyGroup,
        dose: '1 tab',
        frequency: 'OD',
        durationDays: 3,
        route: 'Oral',
        timingInstruction: 'After Food',
      },
    ],
    generalAdvice: 'Report immediately if rash or wheezing develops.',
    printLanguage: 'gu',
  });

  const alerts = api.rx.previewAlerts(doctor, enc.patientId, rx.items);
  const allergyAlert = alerts.find((a) => a.alertType === 'drug_allergy');
  const dupAlert = alerts.find((a) => a.alertType === 'duplicate_therapy');
  assert.ok(allergyAlert, 'Expected drug_allergy alert for Penicillin allergy + Augmentin');
  assert.ok(dupAlert, 'Expected duplicate_therapy alert for dual NSAIDs');

  // Signing without override reasons must fail
  assert.throws(() => api.rx.signPrescription(doctor, rx.id, {}), /ALERT_OVERRIDE_REQUIRED/);

  // Signing with clinical justification succeeds and writes an AuditEvent
  const reasons: Record<string, string> = {
    [allergyAlert.id]: 'Desensitization protocol cleared by immunology consult',
    [dupAlert.id]: 'Alternating daytime/nighttime dosing verified with patient',
  };
  const signedRx = api.rx.signPrescription(doctor, rx.id, reasons);
  assert.equal(signedRx.status, 'signed');
  assert.equal(signedRx.alertOverrides.length, 2);

  const overrideAudit = db.auditEvents.find(
    (ev) => ev.recordId === signedRx.id && ev.action === 'approve' && ev.resource === 'prescriptions'
  );
  assert.ok(overrideAudit, 'Alert override must be recorded in AuditEvent');
  assert.ok((overrideAudit.reason ?? '').includes('Desensitization protocol'));

  // Signed Rx cannot be overwritten directly
  assert.throws(
    () =>
      api.rx.saveDraft(doctor, {
        rxId: signedRx.id,
        encounterId: enc.id,
        items: signedRx.items,
        generalAdvice: 'Tamper test',
        printLanguage: 'en',
      }),
    ForbiddenError
  );

  // Repeat Rx creates a fresh draft
  const repeated = api.rx.repeatPrescription(doctor, signedRx.id, enc.id);
  assert.equal(repeated.status, 'draft');
  assert.notEqual(repeated.id, signedRx.id);

  // Public QR verification confirms authenticity WITHOUT exposing patient PHI or drug items
  const verified = api.rx.verifyPrescriptionPublic(signedRx.verificationToken);
  assert.equal(verified.valid, true);
  assert.equal(verified.rxNumber, signedRx.rxNumber);
  assert.equal(verified.doctorName, doctor.userName);
  assert.ok(verified.signatureDigest);
  assert.equal('patientName' in verified, false);
  assert.equal('patientUhid' in verified, false);
  assert.equal('items' in verified, false);

  // Draft/unknown token not valid publicly
  const draftCheck = api.rx.verifyPrescriptionPublic(repeated.verificationToken);
  assert.equal(draftCheck.valid, false);
  assert.equal(api.rx.verifyPrescriptionPublic('nonexistent-token').valid, false);
});

test('Clinical order creates exactly one payer-class charge; lifecycle transitions enforced; critical result requires action note; views audited', () => {
  const db = setupFreshDb();
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');

  const enc = api.emr.getOrCreateEncounterForAppointment(doctor, 'apt-ahm-1');
  const patient = db.patients.find((p) => p.id === enc.patientId)!;
  const cbcSrv = db.services.find((s) => s.tenantId === doctor.tenantId && s.code === 'LAB-CBC-01')!;

  const ord = api.orders.createOrder(doctor, {
    encounterId: enc.id,
    orderType: 'lab',
    serviceId: cbcSrv.id,
    serviceName: cbcSrv.name,
    priority: 'urgent',
    clinicalIndication: 'Rule out leukocytosis with persistent fever',
  });

  const matchingCharges = db.charges.filter((c) => c.sourceRef === `order:${ord.id}`);
  assert.equal(matchingCharges.length, 1);
  assert.equal(matchingCharges[0].priceList, patient.payerClass);

  // Lifecycle transitions enforced without duplicating charges
  assert.throws(() => api.orders.transitionOrder(doctor, ord.id, 'completed'), StateTransitionError);
  api.orders.transitionOrder(doctor, ord.id, 'accepted');
  api.orders.transitionOrder(doctor, ord.id, 'in_progress');
  const doneOrd = api.orders.transitionOrder(doctor, ord.id, 'completed');
  assert.equal(doneOrd.status, 'completed');
  assert.equal(db.charges.filter((c) => c.sourceRef === `order:${ord.id}`).length, 1);

  // Critical lab result acknowledgement requires clinical action note
  const pending = api.emr.listResults(doctor, true);
  const criticalRes = pending.find((r) => r.isCritical)!;
  assert.ok(criticalRes, 'Seeded critical result must exist');
  assert.throws(() => api.emr.acknowledgeResult(doctor, criticalRes.id, 'ok'), ValidationError);
  const acked = api.emr.acknowledgeResult(
    doctor,
    criticalRes.id,
    'Called patient and arranged urgent cardiology ER review'
  );
  assert.ok(acked.acknowledgedAt);

  // Patient chart view is audited
  const beforeViews = db.auditEvents.filter(
    (e) => e.action === 'view' && e.recordId === patient.id && e.actorId === doctor.userId
  ).length;
  api.emr.getPatientChart(doctor, patient.id);
  const afterViews = db.auditEvents.filter(
    (e) => e.action === 'view' && e.recordId === patient.id && e.actorId === doctor.userId
  ).length;
  assert.equal(afterViews, beforeViews + 1);
});
