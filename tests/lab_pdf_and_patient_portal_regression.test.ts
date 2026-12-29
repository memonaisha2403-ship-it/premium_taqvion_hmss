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
import { persistDb } from '../src/api/store';
import { ForbiddenError } from '../src/types/common';
import { buildLabReportPdfBytes } from '../src/utils/labReportPdf';

function setupFreshDb() {
  const mem = createMemoryStorageAdapter();
  setStorageAdapter(mem);
  clearDbCache();
  const db = resetDbToSeed();
  return { db, mem };
}

function pdfToString(bytes: Uint8Array): string {
  return new TextDecoder('latin1').decode(bytes);
}

test('Scenario 1 & 2: Two investigations for one patient have independent lifecycles, separate PDFs, and partial release', () => {
  const { db } = setupFreshDb();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const pathologist = api.auth.login('pathologist@arogyacare.in', 'demo123');

  const pat = db.patients.find((p) => p.id === 'pat-arogya-2')!;
  const vitD = api.lis.saveCatalogTest(labTech, {
    code: 'VITD3',
    name: '25-OH Vitamin D3 Assay',
    category: 'vitamins_nutrition',
    isProfile: false,
    specimenType: 'Serum (SST)',
    containerColor: 'Yellow (SST)',
    tatMinutes: 1440,
    isOutsourced: true,
    outsourcedLabName: 'Reference Diagnostics Partner',
    cashPricePaise: 120000,
    parameters: [
      {
        id: 'prm-vitd3',
        code: 'VITD3',
        name: '25-OH Vitamin D',
        unit: 'ng/mL',
        dataType: 'numeric',
        ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 30, high: 100 }],
      },
    ],
  });

  // Create CBC and Vitamin D3 for the same patient
  const cbcWo = api.lis.createWorkOrder(labTech, { patientId: pat.id, testId: 'lt-cbc' });
  const vitDWo = api.lis.createWorkOrder(labTech, { patientId: pat.id, testId: vitD.id });

  // Advance both independently through resulted -> verified
  for (const wo of [cbcWo, vitDWo]) {
    api.lis.transitionSpecimen(labTech, wo.id, 'collected');
    api.lis.transitionSpecimen(labTech, wo.id, 'received');
    api.lis.transitionSpecimen(labTech, wo.id, 'in_process');
  }

  api.lis.enterResults(
    labTech,
    cbcWo.id,
    [
      { parameterId: 'prm-hb', valueText: '13.2' },
      { parameterId: 'prm-wbc', valueText: '6400' },
      { parameterId: 'prm-plt', valueText: '240000' },
      { parameterId: 'prm-esr', valueText: '12' },
    ],
    'Normal CBC.'
  );
  api.lis.enterResults(labTech, vitDWo.id, [{ parameterId: 'prm-vitd3', valueText: '18.5' }], 'Vitamin D insufficiency.');

  // Draft preview available at RESULTED stage, clearly watermarked, NOT in patient portal
  const cbcDraft = api.lis.getReportPreview(labTech, cbcWo.id);
  assert.equal(cbcDraft.isDraftPreview, true);
  assert.equal(cbcDraft.workOrderStatus, 'resulted');
  const draftPdf = pdfToString(buildLabReportPdfBytes(cbcDraft, api.lis.getHospitalInfo(labTech, cbcWo.hospitalId)));
  assert.ok(draftPdf.startsWith('%PDF-1.4'));
  assert.ok(draftPdf.includes('DRAFT / NOT RELEASED'));

  // Verify both
  api.lis.verifyByTechnician(labTech, cbcWo.id);
  api.lis.verifyByTechnician(labTech, vitDWo.id);

  // Preview available at VERIFIED stage
  const vitDVerifiedPreview = api.lis.getReportPreview(labTech, vitDWo.id);
  assert.equal(vitDVerifiedPreview.isDraftPreview, true);
  assert.equal(vitDVerifiedPreview.workOrderStatus, 'verified');
  assert.equal(vitDVerifiedPreview.isOutsourced, true);
  assert.equal(vitDVerifiedPreview.outsourcedLabName, 'Reference Diagnostics Partner');

  // Partial release: validate & release ONLY CBC first
  api.lis.validateByPathologist(pathologist, cbcWo.id);
  const cbcReport = api.lis.releaseReport(pathologist, cbcWo.id);
  assert.equal(cbcReport.status, 'released');
  assert.ok(cbcReport.releasedAt);
  assert.equal(cbcReport.releasedBy, pathologist.userId);
  assert.ok(cbcReport.collectedAt);
  assert.ok(cbcReport.enteredAt);
  assert.ok(cbcReport.verifiedAt);
  assert.ok(cbcReport.validatedAt);

  // Login as patient and check portal shows ONLY released CBC (1 report), NOT verified Vitamin D3
  const otp = api.patientPortal.requestDemoOtp(pat.mobile);
  const patSession = api.patientPortal.verifyDemoOtpLogin(pat.mobile, otp.demoOtpCode);
  const dashPartial = api.patientPortal.getPortalDashboard(patSession, pat.id);
  assert.equal(dashPartial.releasedLabReports.length, 1);
  assert.equal(dashPartial.releasedLabReports[0].id, cbcReport.id);

  // Now validate & release Vitamin D3 separately
  api.lis.validateByPathologist(pathologist, vitDWo.id);
  const vitDReport = api.lis.releaseReport(pathologist, vitDWo.id);
  assert.notEqual(vitDReport.reportNumber, cbcReport.reportNumber);
  assert.equal(vitDReport.isOutsourced, true);
  assert.equal(vitDReport.outsourcedLabName, 'Reference Diagnostics Partner');

  // Portal now displays BOTH released reports separately
  const dashBoth = api.patientPortal.getPortalDashboard(patSession, pat.id);
  assert.equal(dashBoth.releasedLabReports.length, 2);
  const ids = new Set(dashBoth.releasedLabReports.map((r) => r.id));
  assert.ok(ids.has(cbcReport.id));
  assert.ok(ids.has(vitDReport.id));

  // Verify separate downloadable PDFs contain unique report IDs and no cross-patient mixing
  const cbcPdf = pdfToString(buildLabReportPdfBytes(cbcReport, dashBoth.hospitalMeta));
  const vitDPdf = pdfToString(buildLabReportPdfBytes(vitDReport, dashBoth.hospitalMeta));
  assert.ok(cbcPdf.includes(cbcReport.reportNumber));
  assert.ok(!cbcPdf.includes(vitDReport.reportNumber));
  assert.ok(vitDPdf.includes(vitDReport.reportNumber));
  assert.ok(vitDPdf.includes('Reference Diagnostics Partner'));
  assert.ok(!vitDPdf.includes('DRAFT / NOT RELEASED'));

  // Results Inbox contains both released reports
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const inbox = api.emr.listResults(doctor, false);
  assert.ok(inbox.some((r) => r.patientId === pat.id && r.testName.includes('Complete Blood Count')));
  assert.ok(inbox.some((r) => r.patientId === pat.id && r.testName.includes('25-OH Vitamin D3 Assay')));
});

test('Scenario 3: Outsourced test follows full validation and release workflow and syncs to portal', () => {
  setupFreshDb();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const pathologist = api.auth.login('pathologist@arogyacare.in', 'demo123');

  const outTest = api.lis.saveCatalogTest(labTech, {
    code: 'TSH-OUT',
    name: 'Outsourced TSH Assay',
    category: 'thyroid_profile',
    isProfile: false,
    specimenType: 'Serum (SST)',
    containerColor: 'Yellow (SST)',
    tatMinutes: 720,
    isOutsourced: true,
    outsourcedLabName: 'Apex External Labs',
    cashPricePaise: 55000,
    parameters: [
      {
        id: 'prm-tsh-out',
        code: 'TSH',
        name: 'TSH',
        unit: 'uIU/mL',
        dataType: 'numeric',
        ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 0.4, high: 4.0 }],
      },
    ],
  });

  const wo = api.lis.createWorkOrder(labTech, { patientId: 'pat-arogya-2', testId: outTest.id });
  api.lis.transitionSpecimen(labTech, wo.id, 'collected');
  api.lis.transitionSpecimen(labTech, wo.id, 'received');
  api.lis.transitionSpecimen(labTech, wo.id, 'in_process');
  api.lis.enterResults(labTech, wo.id, [{ parameterId: 'prm-tsh-out', valueText: '2.4' }]);
  api.lis.verifyByTechnician(labTech, wo.id);

  // Technician cannot bypass validation or release
  assert.throws(() => api.lis.validateByPathologist(labTech, wo.id), ForbiddenError);
  assert.throws(() => api.lis.releaseReport(labTech, wo.id), ForbiddenError);

  api.lis.validateByPathologist(pathologist, wo.id);
  const released = api.lis.releaseReport(pathologist, wo.id);
  assert.equal(released.isOutsourced, true);
  assert.equal(released.status, 'released');

  const verify = api.lis.verifyLabReportPublic(released.verificationToken);
  assert.equal(verify.found, true);
  assert.equal(verify.valid, true);
});

test('Scenario 4 & 5: Multiple patients isolation & family profile switching with minor guardian consent', () => {
  const { db } = setupFreshDb();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const pathologist = api.auth.login('pathologist@arogyacare.in', 'demo123');

  // Release a report for minor family member pat-arogya-minor-1
  const minorWo = api.lis.createWorkOrder(labTech, { patientId: 'pat-arogya-minor-1', testId: 'lt-fbs' });
  api.lis.transitionSpecimen(labTech, minorWo.id, 'collected');
  api.lis.transitionSpecimen(labTech, minorWo.id, 'received');
  api.lis.transitionSpecimen(labTech, minorWo.id, 'in_process');
  api.lis.enterResults(labTech, minorWo.id, [{ parameterId: 'prm-fbs', valueText: '88' }]);
  api.lis.verifyByTechnician(labTech, minorWo.id);
  api.lis.validateByPathologist(pathologist, minorWo.id);
  const minorRpt = api.lis.releaseReport(pathologist, minorWo.id);

  // Release a report for unrelated patient pat-arogya-2
  const otherWo = api.lis.createWorkOrder(labTech, { patientId: 'pat-arogya-2', testId: 'lt-fbs' });
  api.lis.transitionSpecimen(labTech, otherWo.id, 'collected');
  api.lis.transitionSpecimen(labTech, otherWo.id, 'received');
  api.lis.transitionSpecimen(labTech, otherWo.id, 'in_process');
  api.lis.enterResults(labTech, otherWo.id, [{ parameterId: 'prm-fbs', valueText: '112' }]);
  api.lis.verifyByTechnician(labTech, otherWo.id);
  api.lis.validateByPathologist(pathologist, otherWo.id);
  const otherRpt = api.lis.releaseReport(pathologist, otherWo.id);

  // Login as Aarav Vyas (pat-arogya-1, mobile 9825099001, guardian of minor pat-arogya-minor-1)
  const otp = api.patientPortal.requestDemoOtp('9825099001');
  const aaravSession = api.patientPortal.verifyDemoOtpLogin('9825099001', otp.demoOtpCode);

  const aaravDash = api.patientPortal.getPortalDashboard(aaravSession, 'pat-arogya-1');
  assert.ok(aaravDash.releasedLabReports.every((r) => r.patientId === 'pat-arogya-1'));
  assert.ok(!aaravDash.releasedLabReports.some((r) => r.id === minorRpt.id));
  assert.ok(!aaravDash.releasedLabReports.some((r) => r.id === otherRpt.id));

  // Switch to minor profile -> sees ONLY minor's report, NOT Aarav's or unrelated patient's
  const minorDash = api.patientPortal.getPortalDashboard(aaravSession, 'pat-arogya-minor-1');
  assert.equal(minorDash.activePatient.id, 'pat-arogya-minor-1');
  assert.ok(minorDash.releasedLabReports.some((r) => r.id === minorRpt.id));
  assert.ok(minorDash.releasedLabReports.every((r) => r.patientId === 'pat-arogya-minor-1'));

  // Direct PDF fetch blocks cross-patient access
  assert.throws(
    () => api.patientPortal.getPatientLabReportForPrint(aaravSession, 'pat-arogya-1', minorRpt.id),
    ForbiddenError
  );
  assert.throws(
    () => api.patientPortal.getPatientLabReportForPrint(aaravSession, 'pat-arogya-1', otherRpt.id),
    ForbiddenError
  );
  assert.throws(
    () => api.patientPortal.getPortalDashboard(aaravSession, 'pat-arogya-2'),
    ForbiddenError
  );

  // Ensure another patient record from another tenant can never leak
  const otherTenant = db.tenants.find((t) => t.id !== 'ten-arogya');
  if (otherTenant) {
    assert.throws(
      () => api.patientPortal.getPatientLabReportForPrint(aaravSession, 'pat-arogya-1', 'lrpt-other-tenant'),
      /not found|denied/i
    );
  }
});

test('Scenario 6: Existing Aarav Vyas released CBC report continues working seamlessly', () => {
  setupFreshDb();
  const otp = api.patientPortal.requestDemoOtp('9825099001');
  const session = api.patientPortal.verifyDemoOtpLogin('9825099001', otp.demoOtpCode);
  const dash = api.patientPortal.getPortalDashboard(session, 'pat-arogya-1');
  assert.ok(dash.releasedLabReports.length >= 1);
  const cbc = dash.releasedLabReports.find((r) => r.accessionNumber.includes('00001') || r.testName.includes('CBC'));
  assert.ok(cbc);
  const authorized = api.patientPortal.getPatientLabReportForPrint(session, 'pat-arogya-1', cbc.id);
  assert.equal(authorized.id, cbc.id);
  const pdf = pdfToString(buildLabReportPdfBytes(authorized, dash.hospitalMeta));
  assert.ok(pdf.startsWith('%PDF-1.4'));
  assert.ok(pdf.includes(authorized.reportNumber));
  assert.ok(pdf.includes(authorized.patientName));
});

test('Scenario 7: Generic reproduction pattern — 2 VERIFIED tests (1 internal, 1 outsourced) validated & released independently', () => {
  const { db } = setupFreshDb();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const pathologist = api.auth.login('pathologist@arogyacare.in', 'demo123');

  const reception = api.auth.login('reception@arogyacare.in', 'demo123');

  // Create generic fresh patient (no hardcoded names from bug report)
  const genericPat = api.patients.create(reception, {
    fullName: 'Test Patient Alpha',
    estimatedAge: 34,
    sex: 'F',
    mobile: '9825077889',
    city: 'Ahmedabad',
    state: 'Gujarat',
    pinCode: '380009',
    payerClass: 'cash',
    consents: {
      treatment: true,
      data_sharing: true,
      communication: true,
      language: 'en',
    },
  });

  const extTest = api.lis.saveCatalogTest(labTech, {
    code: 'EXT-BIO',
    name: 'External Biomarker Assay',
    category: 'biochemistry',
    isProfile: false,
    specimenType: 'Serum (SST)',
    containerColor: 'Yellow (SST)',
    tatMinutes: 960,
    isOutsourced: true,
    outsourcedLabName: 'External Ref Lab',
    cashPricePaise: 95000,
    parameters: [
      {
        id: 'prm-ext-bio',
        code: 'EXTB',
        name: 'Biomarker X',
        unit: 'ng/mL',
        dataType: 'numeric',
        ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 10, high: 50 }],
      },
    ],
  });

  const w1 = api.lis.createWorkOrder(labTech, { patientId: genericPat.id, testId: 'lt-cbc' });
  const w2 = api.lis.createWorkOrder(labTech, { patientId: genericPat.id, testId: extTest.id });

  for (const w of [w1, w2]) {
    api.lis.transitionSpecimen(labTech, w.id, 'collected');
    api.lis.transitionSpecimen(labTech, w.id, 'received');
    api.lis.transitionSpecimen(labTech, w.id, 'in_process');
  }
  api.lis.enterResults(labTech, w1.id, [
    { parameterId: 'prm-hb', valueText: '12.6' },
    { parameterId: 'prm-wbc', valueText: '7100' },
    { parameterId: 'prm-plt', valueText: '280000' },
    { parameterId: 'prm-esr', valueText: '10' },
  ]);
  api.lis.enterResults(labTech, w2.id, [{ parameterId: 'prm-ext-bio', valueText: '25.2' }]);
  api.lis.verifyByTechnician(labTech, w1.id);
  api.lis.verifyByTechnician(labTech, w2.id);

  // Confirm 0 reports in portal while VERIFIED
  const otp = api.patientPortal.requestDemoOtp(genericPat.mobile);
  const portal = api.patientPortal.verifyDemoOtpLogin(genericPat.mobile, otp.demoOtpCode);
  assert.equal(api.patientPortal.getPortalDashboard(portal, genericPat.id).releasedLabReports.length, 0);

  // Validate & release both
  api.lis.validateByPathologist(pathologist, w1.id);
  const r1 = api.lis.releaseReport(pathologist, w1.id);
  api.lis.validateByPathologist(pathologist, w2.id);
  const r2 = api.lis.releaseReport(pathologist, w2.id);

  // Confirm both appear with separate IDs & PDFs
  const dash = api.patientPortal.getPortalDashboard(portal, genericPat.id);
  assert.equal(dash.releasedLabReports.length, 2);
  assert.notEqual(r1.id, r2.id);
  assert.notEqual(r1.reportNumber, r2.reportNumber);
  assert.ok(db.labReportVersions.some((r) => r.id === r1.id && r.status === 'released'));
  assert.ok(db.labReportVersions.some((r) => r.id === r2.id && r.status === 'released'));
});

test('Scenario 8: Security — RBAC blocks unauthorized validate/release, blocks portal preview of drafts & public verify of drafts', () => {
  const { db } = setupFreshDb();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');
  const otp = api.patientPortal.requestDemoOtp('9825099001');
  const portalSession = api.patientPortal.verifyDemoOtpLogin('9825099001', otp.demoOtpCode);

  // Seed verified work order lwo-seed-2 (Kishanbhai Modi KFT)
  const kft = db.labWorkOrders.find((w) => w.id === 'lwo-seed-2')!;
  assert.equal(kft.status, 'verified');

  assert.throws(() => api.lis.validateByPathologist(labTech, kft.id), ForbiddenError);
  assert.throws(() => api.lis.releaseReport(labTech, kft.id), ForbiddenError);
  assert.throws(() => api.lis.validateByPathologist(admin, kft.id), ForbiddenError);
  assert.throws(() => api.lis.releaseReport(admin, kft.id), ForbiddenError);
  assert.throws(() => api.lis.getReportPreview(portalSession, kft.id), ForbiddenError);

  const publicDraftVerify = api.lis.verifyLabReportPublic('DRAFT-NOT-RELEASED');
  assert.equal(publicDraftVerify.valid, false);
});

test('Scenario 9: Persistence — released report status, metadata, and portal visibility survive cache clear / reload', () => {
  const { mem } = setupFreshDb();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const pathologist = api.auth.login('pathologist@arogyacare.in', 'demo123');

  const wo = api.lis.createWorkOrder(labTech, { patientId: 'pat-arogya-2', testId: 'lt-fbs' });
  api.lis.transitionSpecimen(labTech, wo.id, 'collected');
  api.lis.transitionSpecimen(labTech, wo.id, 'received');
  api.lis.transitionSpecimen(labTech, wo.id, 'in_process');
  api.lis.enterResults(labTech, wo.id, [{ parameterId: 'prm-fbs', valueText: '98' }]);
  api.lis.verifyByTechnician(labTech, wo.id);
  api.lis.validateByPathologist(pathologist, wo.id);
  const released = api.lis.releaseReport(pathologist, wo.id);
  persistDb(getDb());

  // Simulate full browser refresh / logout + login
  setStorageAdapter(mem);
  clearDbCache();

  const reloadedDb = getDb();
  const persistedOrder = reloadedDb.labWorkOrders.find((w) => w.id === wo.id)!;
  assert.equal(persistedOrder.status, 'released');
  assert.equal(persistedOrder.releasedBy, pathologist.userId);
  assert.ok(persistedOrder.releasedAt);

  const pat = reloadedDb.patients.find((p) => p.id === 'pat-arogya-2')!;
  const otp = api.patientPortal.requestDemoOtp(pat.mobile);
  const newPortalSession = api.patientPortal.verifyDemoOtpLogin(pat.mobile, otp.demoOtpCode);
  const dash = api.patientPortal.getPortalDashboard(newPortalSession, pat.id);
  assert.ok(dash.releasedLabReports.some((r) => r.id === released.id && r.reportNumber === released.reportNumber));
});
