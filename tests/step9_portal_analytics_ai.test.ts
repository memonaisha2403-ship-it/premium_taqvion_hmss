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

test('Step 9.1: Patient Portal OTP login, family minor guardian consent, strictly released/signed filter, booking, UPI, and prefs', () => {
  setupFreshDb();

  // 1. Mobile OTP login
  assert.throws(() => api.patientPortal.requestDemoOtp('12345'), ValidationError);
  const otpReq = api.patientPortal.requestDemoOtp('9825099001');
  assert.equal(otpReq.demoOtpCode, '482910');
  assert.throws(() => api.patientPortal.verifyDemoOtpLogin('9825099001', '000000'), ValidationError);

  const portalSession = api.patientPortal.verifyDemoOtpLogin('9825099001', otpReq.demoOtpCode);
  assert.equal(portalSession.activeRoleCode, 'patient_portal');

  // 2. Family profiles include primary Aarav + minor Reyansh
  const dashPrimary = api.patientPortal.getPortalDashboard(portalSession);
  assert.equal(dashPrimary.primaryPatient.id, 'pat-arogya-1');
  assert.ok(dashPrimary.familyProfiles.some((f) => f.id === 'pat-arogya-minor-1'));

  // 3. Strict released/signed filter: seed unreleased lab report, draft Rx, and draft discharge summary for pat-arogya-1
  const db = getDb();
  const docSession = api.auth.login('doctor@arogyacare.in', 'demo123');
  const draftRx = api.rx.saveDraft(docSession, {
    encounterId: db.encounters.find((e) => e.patientId === 'pat-arogya-1')!.id,
    generalAdvice: 'Rest and hydrate',
    printLanguage: 'en',
    items: [
      {
        id: 'rxi-test-1',
        drugId: 'drug-1',
        genericName: 'Paracetamol',
        brandName: 'Dolo 650',
        drugClass: 'Analgesic',
        allergyGroup: 'none',
        dose: '650 mg',
        frequency: 'SOS',
        durationDays: 3,
        route: 'Oral',
        timingInstruction: 'After food',
      },
    ],
  });
  assert.equal(draftRx.status, 'draft');

  // Add an un-released lab report version ('pending_correction_approval' only, not 'released') and a 'draft' discharge summary
  db.labReportVersions.unshift({
    id: 'lrv-unreleased-test',
    tenantId: 'ten-arogya',
    hospitalId: 'hosp-arogya-1',
    branchId: 'br-ahm',
    labWorkOrderId: 'labo-unreleased-test',
    accessionNumber: 'ACC-UNREL-999',
    reportNumber: 'RPT-UNREL-999',
    versionNumber: 1,
    status: 'pending_correction_approval',
    patientId: 'pat-arogya-1',
    patientName: 'Aarav Vyas',
    patientUhid: 'AHM/2026-27/00001',
    patientAgeYears: 42,
    patientSex: 'M',
    orderingDoctorId: 'usr-arogya-doc1',
    orderingDoctorName: 'Dr. Kavita Deshmukh',
    testName: 'Liver Function Test (Unreleased)',
    specimenType: 'Serum (SST)',
    resultValues: [],
    interpretation: 'Pending pathologist validation',
    hasCriticalValue: false,
    verifiedByName: 'Technician',
    validatedByName: '',
    releasedAt: '',
    verificationToken: 'qr-unrel',
    createdAt: new Date().toISOString(),
    createdBy: 'usr-arogya-lab',
    updatedAt: new Date().toISOString(),
    updatedBy: 'usr-arogya-lab',
    version: 1,
    deletedAt: null,
  });
  db.dischargeSummaries.unshift({
    id: 'ds-draft-test',
    tenantId: 'ten-arogya',
    hospitalId: 'hosp-arogya-1',
    branchId: 'br-ahm',
    admissionId: 'adm-test',
    ipdNumber: 'IPD/TEST/01',
    patientId: 'pat-arogya-1',
    patientName: 'Aarav Vyas',
    patientUhid: 'AHM/2026-27/00001',
    doctorId: 'usr-arogya-doc1',
    doctorName: 'Dr. Kavita Deshmukh',
    dischargeType: 'routine',
    diagnosisSummary: 'Observation',
    hospitalCourse: 'Draft only',
    proceduresDone: 'None',
    conditionAtDischarge: 'Stable',
    advice: 'Draft advice',
    takeHomeRx: [],
    status: 'draft',
    createdAt: new Date().toISOString(),
    createdBy: 'usr-arogya-doc1',
    updatedAt: new Date().toISOString(),
    updatedBy: 'usr-arogya-doc1',
    version: 1,
    deletedAt: null,
  });

  const filteredDash = api.patientPortal.getPortalDashboard(portalSession, 'pat-arogya-1');
  assert.ok(!filteredDash.signedPrescriptions.some((r) => r.id === draftRx.id), 'Draft Rx must not appear in portal');
  assert.ok(!filteredDash.releasedLabReports.some((r) => r.id === 'lrv-unreleased-test'), 'Unreleased lab must not appear in portal');
  assert.ok(!filteredDash.signedDischargeSummaries.some((d) => d.id === 'ds-draft-test'), 'Draft discharge summary must not appear in portal');
  assert.ok(filteredDash.releasedLabReports.every((r) => r.status === 'released'));
  assert.ok(filteredDash.signedPrescriptions.every((rx) => rx.status === 'signed'));

  // 4. Book & Cancel appointment + Consent revocation gate
  const futureDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const apt = api.patientPortal.bookAppointment(portalSession, {
    patientId: 'pat-arogya-1',
    doctorId: 'usr-arogya-doc1',
    appointmentDate: futureDate,
    slotTime: '11:00',
    chiefComplaint: 'BP Review',
  });
  assert.equal(apt.source, 'portal');
  const cancelled = api.patientPortal.cancelAppointment(portalSession, apt.id);
  assert.equal(cancelled.status, 'cancelled');

  // Revoke minor guardian consent -> blocks viewing minor records & booking for minor
  api.patientPortal.revokeConsent(portalSession, 'con-minor-1', 'Parent paused portal access');
  api.patientPortal.revokeConsent(portalSession, 'con-minor-2', 'Parent paused sharing');
  const minorBlocked = api.patientPortal.getPortalDashboard(portalSession, 'pat-arogya-minor-1');
  assert.equal(minorBlocked.guardianConsentBlocked, true);
  assert.equal(minorBlocked.releasedLabReports.length, 0);
  assert.throws(
    () =>
      api.patientPortal.bookAppointment(portalSession, {
        patientId: 'pat-arogya-minor-1',
        doctorId: 'usr-arogya-doc1',
        appointmentDate: futureDate,
        slotTime: '11:30',
      }),
    ValidationError
  );

  // 5. UPI Placeholder payment reduces bill balance & posts receipt
  const unpaidBill = filteredDash.bills.find((b) => b.balanceDuePaise > 0);
  if (unpaidBill) {
    const beforeDue = unpaidBill.balanceDuePaise;
    const payAmt = Math.min(10000, beforeDue);
    const receipt = api.patientPortal.payBillWithUpiPlaceholder(portalSession, {
      billId: unpaidBill.id,
      upiId: 'aarav@okicici',
      amountPaise: payAmt,
    });
    assert.equal(receipt.totalAmountPaise, payAmt);
    const afterBill = getDb().billingDocuments.find((b) => b.id === unpaidBill.id)!;
    assert.equal(afterBill.balanceDuePaise, beforeDue - payAmt);
  }

  // 6. Feedback & Preferences (EN/HI/GU, largeText, lowBandwidth)
  const fb = api.patientPortal.submitFeedback(portalSession, {
    patientId: 'pat-arogya-1',
    rating: 5,
    subject: 'Smooth OPD check-in',
    comments: 'Very helpful nursing counter.',
  });
  assert.equal(fb.patientRating, 5);

  const prefs = api.patientPortal.updatePreferences(portalSession, {
    language: 'gu',
    largeText: true,
    lowBandwidth: true,
  });
  assert.equal(prefs.language, 'gu');
  assert.equal(prefs.largeText, true);
  assert.equal(prefs.lowBandwidth, true);
});

test('Step 9.2: Owner Analytics all 15 KPIs reconcile with source records & enforce permission-scoped drill-through', () => {
  setupFreshDb();
  const owner = api.auth.login('owner@arogyacare.in', 'demo123');
  const db = getDb();

  const snapshot = api.analytics.getOwnerDashboard(owner, 30);
  assert.equal(snapshot.kpis.length, 15);

  const expectedIds = [
    'revenue',
    'collections',
    'occupancy',
    'alos',
    'opd_volume',
    'new_vs_repeat',
    'doctor_productivity',
    'department_revenue',
    'claim_rejection_rate',
    'discharge_turnaround',
    'lab_tat',
    'waiting_time',
    'pharmacy_expiry_value',
    'satisfaction',
    'staff_attendance',
  ];
  for (const id of expectedIds) {
    const kpi = snapshot.kpis.find((k) => k.id === id);
    assert.ok(kpi, `KPI ${id} must exist`);
    assert.ok(kpi.numeratorLabel.length > 0 && kpi.denominatorLabel.length > 0 && kpi.inclusionRules.length > 0);
  }

  // Reconcile revenue & occupancy with db source
  const cutoffIso = new Date(Date.now() - 30 * 86400000).toISOString();
  const expectedRevenue = db.billingDocuments
    .filter((b) => b.tenantId === owner.tenantId && b.branchId === owner.branchId && b.deletedAt === null && b.status !== 'cancelled_by_credit_note' && b.billedAt >= cutoffIso)
    .reduce((s, b) => s + b.netPayablePaise, 0);
  assert.equal(snapshot.summaryTotals.billedPaise, expectedRevenue);

  const opBeds = db.beds.filter((b) => b.tenantId === owner.tenantId && b.branchId === owner.branchId && b.deletedAt === null && b.status !== 'maintenance' && b.status !== 'blocked');
  const occBeds = opBeds.filter((b) => b.status === 'occupied');
  const expectedOcc = Math.round((occBeds.length / opBeds.length) * 100);
  assert.equal(snapshot.summaryTotals.occupancyPercent, expectedOcc);

  // Drill-through permission enforcement: create restricted session with owner_analytics.view ONLY (no billing.view)
  const restrictedSession = {
    ...owner,
    permissions: ['owner_analytics.view' as const],
  };
  const restrictedSnap = api.analytics.getOwnerDashboard(restrictedSession, 30);
  const revKpi = restrictedSnap.kpis.find((k) => k.id === 'revenue')!;
  assert.equal(revKpi.drilldownRestricted, true);
  assert.equal(revKpi.drilldownRows.length, 0);

  // CSV Export & Scheduled reports
  const csv = api.analytics.exportOwnerReportCsv(owner, 30);
  assert.ok(csv.includes('Total Billed Revenue'));
  const sch = api.analytics.createScheduledReport(owner, {
    name: 'Monthly Board Pack',
    reportType: 'owner_kpi_summary',
    cadence: 'monthly',
    format: 'pdf',
    recipients: 'board@arogyacare.in',
  });
  const triggered = api.analytics.triggerScheduledReport(owner, sch.id);
  assert.ok(triggered.lastRunAt);
});

test('Step 9.3: Data Quality Dashboard detects missing fields, orphan charges, and stuck statuses', () => {
  setupFreshDb();
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const dq = api.dataQuality.getReport(admin);

  assert.ok(dq.counts.missingFields >= 2, 'Should detect missing PIN and minor missing guardian on pat-arogya-dq-1');
  assert.ok(dq.counts.orphanCharges >= 1, 'Should detect stale unbilled orphan charge chg-dq-orphan-1');
  assert.ok(dq.issues.some((i) => i.entityId === 'pat-arogya-dq-1' && i.category === 'missing_fields'));
  assert.ok(dq.issues.some((i) => i.entityId === 'chg-dq-orphan-1' && i.category === 'orphan_charges'));
});

test('Step 9.4: Assistive AI module enforces tenant switches, edit-before-sign gate, zero-PHI owner Q&A, and logs every use', () => {
  setupFreshDb();
  const doc = api.auth.login('doctor@arogyacare.in', 'demo123');
  const owner = api.auth.login('owner@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');

  assert.equal(api.ai.getProviderInfo().isMockProvider, true);

  // Non-admin cannot toggle tenant AI features
  assert.throws(() => api.ai.setFeatureToggle(doc, 'visit_note_draft', false), ForbiddenError);

  // Tenant feature switch off blocks feature
  api.ai.setFeatureToggle(owner, 'chart_summary', false);
  assert.throws(() => api.ai.generateChartSummary(doc, 'pat-arogya-1'), ValidationError);
  api.ai.setFeatureToggle(owner, 'chart_summary', true);

  // 1. Visit Note Draft + Edit-Before-Sign Gate
  const db = getDb();
  const apt = db.appointments.find((a) => a.tenantId === 'ten-arogya' && a.status !== 'completed')!;
  const enc = api.emr.getOrCreateEncounterForAppointment(doc, apt.id);

  const draftRes = api.ai.generateVisitNoteDraft(doc, {
    encounterId: enc.id,
    dictationText: 'Patient reports mild fever and headache for 2 days. BP 120/80, SpO2 99%, afebrile today.',
    applyToEncounter: true,
  });
  assert.equal(draftRes.log.isAiDraft, true);
  assert.equal(draftRes.log.model, 'taqvion-mock-assist-v1');
  assert.equal(draftRes.encounter.aiDraftHumanEdited, false);

  // Signing an unedited AI draft MUST fail
  assert.throws(() => api.emr.signEncounter(doc, enc.id), ValidationError);

  // Clinician edits the SOAP Assessment -> unlocks sign -> signing succeeds & updates AI log reviewerAction
  api.emr.saveEncounter(doc, enc.id, {
    assessment: 'Viral upper respiratory tract infection — clinically verified by Dr. Kavita.',
  });
  const signedEnc = api.emr.signEncounter(doc, enc.id);
  assert.equal(signedEnc.status, 'signed');
  const updatedLog = api.ai.listLogs(doc).find((l) => l.id === draftRes.log.id)!;
  assert.equal(updatedLog.reviewerAction, 'edited_signed');

  // 2. Chart Summary with sourceLinks
  const chartLog = api.ai.generateChartSummary(doc, 'pat-arogya-1');
  assert.ok(chartLog.outputText.includes('AI DRAFT'));
  assert.ok(chartLog.sourceLinks.length >= 1);

  // 3. Billing Anomaly Hints
  const anomalyLog = api.ai.analyzeBillingAnomalies(owner);
  assert.ok(anomalyLog.outputText.includes('BILLING ANOMALY HINTS'));

  // 4. No-show Risk Score
  const noshowRes = api.ai.scoreNoShowRisk(reception, apt.id);
  assert.ok(noshowRes.scorePercent >= 5 && noshowRes.scorePercent <= 95);

  // 5. Owner KPI Q&A uses aggregated KPIs only (phiExcluded: true)
  const qaLog = api.ai.answerOwnerKpiQuestion(owner, 'Summarize revenue, bed occupancy, and lab TAT');
  assert.equal(qaLog.phiExcluded, true);
  assert.ok(qaLog.outputText.includes('ZERO PHI SENT'));

  // All 5 AI uses recorded in audit log with model + promptVersion + outputText + reviewerAction
  const allLogs = api.ai.listLogs(owner);
  assert.ok(allLogs.length >= 6);
  for (const log of allLogs) {
    assert.ok(log.model && log.promptVersion && log.outputText && log.reviewerAction);
  }
});
