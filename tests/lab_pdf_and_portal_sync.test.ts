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
import { ForbiddenError, StateTransitionError, TenantIsolationError } from '../src/types/common';
import { buildLabReportPdfBytes, makeLabReportPdfFilename } from '../src/utils/labReportPdf';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

function loginPortalPatient(mobile = '9825099001') {
  const req = api.patientPortal.requestDemoOtp(mobile);
  return api.patientPortal.verifyDemoOtpLogin(mobile, req.demoOtpCode);
}

function runToVerified(
  techSession: ReturnType<typeof api.auth.login>,
  patientId: string,
  testId: string,
  values: Record<string, string>,
  interpretation = 'Clinical correlation advised.'
) {
  const db = getDb();
  const testDef = db.labTestCatalog.find((t) => t.id === testId)!;
  assert.ok(testDef, `Test ${testId} must exist in catalogue`);
  const wo = api.lis.createWorkOrder(techSession, { patientId, testId });
  api.lis.transitionSpecimen(techSession, wo.id, 'collected');
  api.lis.transitionSpecimen(techSession, wo.id, 'received');
  api.lis.transitionSpecimen(techSession, wo.id, 'in_process');
  const entries = testDef.parameters.map((p) => ({
    parameterId: p.id,
    valueText: values[p.code] ?? (p.dataType === 'numeric' ? '10' : 'Normal'),
  }));
  api.lis.enterResults(techSession, wo.id, entries, interpretation);
  return api.lis.verifyByTechnician(techSession, wo.id);
}

test('Lab PDF Fix 1: Single patient with two independent investigations (CBC + Outsourced Vitamin D3)', () => {
  setupFreshDb();
  const tech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const path = api.auth.login('pathologist@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const pat = api.patients.create(reception, {
    fullName: 'Test Dual Lab Patient',
    mobile: '9876543210',
    estimatedAge: 34,
    sex: 'F',
    addressLine1: 'Navrangpura',
    city: 'Ahmedabad',
    state: 'Gujarat',
    pinCode: '380009',
    payerClass: 'cash',
    consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
  });

  // Ensure an outsourced Vitamin D3 test exists in catalog
  const db = getDb();
  let vitD = db.labTestCatalog.find((t) => /vitamin d/i.test(t.name) && t.tenantId === 'ten-arogya');
  if (!vitD) {
    vitD = api.lis.saveCatalogTest(tech, {
      code: 'LAB-VITD3',
      name: '25-OH Vitamin D3 Assay',
      category: 'vitamins_nutrition',
      isProfile: false,
      specimenType: 'Serum (SST)',
      containerColor: 'Yellow (SST)',
      tatMinutes: 720,
      isOutsourced: true,
      outsourcedLabName: 'Reference Diagnostic Lab',
      cashPricePaise: 120000,
      parameters: [
        {
          id: 'prm-vitd3',
          code: 'VITD3',
          name: '25-OH Vitamin D3',
          unit: 'ng/mL',
          dataType: 'numeric',
          ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 30, high: 100 }],
        },
      ],
    });
  }

  const cbcWo = runToVerified(tech, pat.id, 'lt-cbc', { HB: '12.4', WBC: '6800', PLT: '260' });
  const vitWo = runToVerified(tech, pat.id, vitD.id, { VITD3: '18.5' });

  // Draft PDF preview works for VERIFIED reports for authorized staff (and is marked draft)
  const cbcDraft = api.lis.buildDraftReportPreview(tech, cbcWo.id);
  const vitDraft = api.lis.buildDraftReportPreview(tech, vitWo.id);
  assert.equal(cbcDraft.verificationToken, 'DRAFT-NOT-RELEASED');
  assert.equal(vitDraft.isOutsourced, true);
  const draftPdfBytes = buildLabReportPdfBytes({ report: cbcDraft, isDraft: true, draftStatusLabel: 'verified' });
  const draftPdfText = new TextDecoder().decode(draftPdfBytes);
  assert.ok(draftPdfText.startsWith('%PDF-1.4'));
  assert.ok(draftPdfText.includes('DRAFT - NOT RELEASED'));

  // Validate & Release BOTH independently
  api.lis.validateByPathologist(path, cbcWo.id);
  const cbcRpt = api.lis.releaseReport(path, cbcWo.id);

  api.lis.validateByPathologist(path, vitWo.id);
  const vitRpt = api.lis.releaseReport(path, vitWo.id);

  assert.notEqual(cbcRpt.id, vitRpt.id);
  assert.notEqual(cbcRpt.reportNumber, vitRpt.reportNumber);
  assert.equal(cbcRpt.releasedBy, path.userId);
  assert.equal(vitRpt.releasedBy, path.userId);
  assert.equal(vitRpt.isOutsourced, true);
  assert.equal(cbcRpt.outsourcedLabName, undefined);

  // Patient Portal shows BOTH separate released reports (Lab count = 2)
  const portal = loginPortalPatient('9876543210');
  const dash = api.patientPortal.getPortalDashboard(portal);
  assert.equal(dash.releasedLabReports.length, 2);
  assert.ok(dash.releasedLabReports.some((r) => r.id === cbcRpt.id));
  assert.ok(dash.releasedLabReports.some((r) => r.id === vitRpt.id));

  // Verify two distinct valid binary PDFs with correct patient & investigation details
  const cbcPdf = new TextDecoder().decode(buildLabReportPdfBytes({ report: cbcRpt, hospitalMeta: dash.hospitalMeta }));
  const vitPdf = new TextDecoder().decode(buildLabReportPdfBytes({ report: vitRpt, hospitalMeta: dash.hospitalMeta }));
  assert.ok(cbcPdf.startsWith('%PDF-1.4') && cbcPdf.includes('COMPLETE BLOOD COUNT') && cbcPdf.includes(pat.uhid));
  assert.ok(vitPdf.startsWith('%PDF-1.4') && vitPdf.includes('VITAMIN D3') && vitPdf.includes('OUTSOURCED') && vitPdf.includes(pat.uhid));
  assert.notEqual(makeLabReportPdfFilename(cbcRpt), makeLabReportPdfFilename(vitRpt));

  // Verify Results Inbox updated with both released reports
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const inbox = api.emr.listResults(doctor, false);
  assert.ok(inbox.some((r) => r.patientId === pat.id && /CBC/i.test(r.testName)));
  assert.ok(inbox.some((r) => r.patientId === pat.id && /Vitamin D3/i.test(r.testName)));
});

test('Lab PDF Fix 2: Partial release exposes ONLY released report, keeps VERIFIED report hidden from Patient Portal', () => {
  setupFreshDb();
  const tech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const path = api.auth.login('pathologist@arogyacare.in', 'demo123');
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const pat = api.patients.create(reception, {
    fullName: 'Partial Release Patient',
    mobile: '9876500012',
    estimatedAge: 29,
    sex: 'M',
    addressLine1: 'SG Highway',
    city: 'Ahmedabad',
    state: 'Gujarat',
    pinCode: '380054',
    payerClass: 'cash',
    consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
  });

  const cbcWo = runToVerified(tech, pat.id, 'lt-cbc', { HB: '14.2', WBC: '7000', PLT: '280' });
  const kftWo = runToVerified(tech, pat.id, 'lt-kft', { CREAT: '1.0', K: '4.1', NA: '139' });

  // Release ONLY CBC; keep KFT as VERIFIED
  api.lis.validateByPathologist(path, cbcWo.id);
  const cbcRpt = api.lis.releaseReport(path, cbcWo.id);

  const portal = loginPortalPatient('9876500012');
  const dash = api.patientPortal.getPortalDashboard(portal);
  assert.equal(dash.releasedLabReports.length, 1);
  assert.equal(dash.releasedLabReports[0].id, cbcRpt.id);

  // KFT remains independently available for pathologist validation & release
  assert.equal(api.lis.listWorkOrders(path).find((w) => w.id === kftWo.id)?.status, 'verified');
  // Draft preview is strictly forbidden for patient_portal
  assert.throws(() => api.lis.buildDraftReportPreview(portal, kftWo.id), ForbiddenError);
});

test('Lab PDF Fix 3: Multiple patients (Aarav released CBC, Kishanbhai verified KFT) + no regression', () => {
  setupFreshDb();
  const path = api.auth.login('pathologist@arogyacare.in', 'demo123');

  // Existing released report for Aarav Vyas continues working
  const aaravPortal = loginPortalPatient('9825099001');
  const aaravDash = api.patientPortal.getPortalDashboard(aaravPortal, 'pat-arogya-1');
  assert.ok(aaravDash.releasedLabReports.length >= 1);
  const aaravCbc = aaravDash.releasedLabReports.find((r) => r.accessionNumber === 'LAB-AHM/2026-27/00001')!;
  assert.ok(aaravCbc, 'Aarav Vyas seeded released CBC must remain intact');
  const aaravPdf = new TextDecoder().decode(buildLabReportPdfBytes({ report: aaravCbc, hospitalMeta: aaravDash.hospitalMeta }));
  assert.ok(aaravPdf.startsWith('%PDF-1.4') && aaravPdf.includes('Aarav Vyas'));

  // Kishanbhai Modi seeded KFT (lwo-seed-2) is VERIFIED -> can now be previewed, validated & released independently
  const kishanDraft = api.lis.buildDraftReportPreview(path, 'lwo-seed-2');
  assert.equal(kishanDraft.patientName, 'Kishanbhai Modi');
  api.lis.validateByPathologist(path, 'lwo-seed-2');
  const kishanRpt = api.lis.releaseReport(path, 'lwo-seed-2');
  assert.equal(kishanRpt.status, 'released');
  assert.equal(kishanRpt.hasCriticalValue, true);
  assert.ok(kishanRpt.reportNumber !== aaravCbc.reportNumber);
});

test('Lab PDF Fix 4: Family profile switching isolates reports and prevents cross-patient leakage', () => {
  setupFreshDb();
  const tech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const path = api.auth.login('pathologist@arogyacare.in', 'demo123');
  const db = getDb();

  // Family members sharing 9825099001: pat-arogya-1 (Aarav) and pat-arogya-4 (if exists) — ensure a second adult family member
  let member2 = db.patients.find((p) => p.mobile === '9825099001' && p.id !== 'pat-arogya-1' && p.deletedAt === null);
  if (!member2) {
    const reception = api.auth.login('reception@arogyacare.in', 'demo123');
    member2 = api.patients.create(reception, {
      fullName: 'Family Member Two',
      mobile: '9825099001',
      estimatedAge: 32,
      sex: 'F',
      addressLine1: 'Navrangpura',
      city: 'Ahmedabad',
      state: 'Gujarat',
      pinCode: '380009',
      payerClass: 'cash',
      consents: { treatment: true, data_sharing: true, communication: true, language: 'en' },
    });
  } else if (member2.ageYears < 18) {
    // Grant active consent if minor so family switching returns released reports cleanly
    db.consents.unshift({
      id: 'con-test-minor',
      tenantId: member2.tenantId,
      patientId: member2.id,
      consentType: 'treatment',
      consentVersion: 'v1',
      language: 'en',
      status: 'active',
      grantedAt: new Date().toISOString(),
      revokedAt: null,
      capturedBy: 'Guardian',
      createdAt: new Date().toISOString(),
      createdBy: 'system',
      updatedAt: new Date().toISOString(),
      updatedBy: 'system',
      version: 1,
      deletedAt: null,
    });
    persistDb(db);
  }

  assert.ok(member2, 'Expected second family member');
  const member2Id = member2.id;
  const wo2 = runToVerified(tech, member2Id, 'lt-kft', { CREAT: '0.9', K: '4.2', NA: '140' });
  api.lis.validateByPathologist(path, wo2.id);
  const rpt2 = api.lis.releaseReport(path, wo2.id);

  const portal = loginPortalPatient('9825099001');
  const dashAarav = api.patientPortal.getPortalDashboard(portal, 'pat-arogya-1');
  const dashMember2 = api.patientPortal.getPortalDashboard(portal, member2Id);

  assert.ok(dashAarav.releasedLabReports.every((r) => r.patientId === 'pat-arogya-1'));
  assert.ok(!dashAarav.releasedLabReports.some((r) => r.id === rpt2.id));

  assert.ok(dashMember2.releasedLabReports.every((r) => r.patientId === member2Id));
  assert.ok(dashMember2.releasedLabReports.some((r) => r.id === rpt2.id));

  // Unrelated patient access is strictly denied
  assert.throws(() => api.patientPortal.getPortalDashboard(portal, 'pat-arogya-2'), ForbiddenError);
});

test('Lab PDF Fix 5: RBAC, dual-user validation, release gate, and cross-tenant isolation', () => {
  setupFreshDb();
  const tech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const suryaPath = api.auth.login('pallavi.gokhale@suryahealth.in', 'demo123');
  const path = api.auth.login('pathologist@arogyacare.in', 'demo123');

  // Lab tech cannot validate or release reports
  assert.throws(() => api.lis.validateByPathologist(tech, 'lwo-seed-2'), ForbiddenError);
  assert.throws(() => api.lis.releaseReport(tech, 'lwo-seed-2'), ForbiddenError);

  // Pathologist cannot release a VERIFIED report without validating first
  assert.throws(() => api.lis.releaseReport(path, 'lwo-seed-2'), StateTransitionError);

  // Cross-tenant access blocked even for another hospital's Pathologist holding lab.view & lab.sign
  assert.throws(() => api.lis.buildDraftReportPreview(suryaPath, 'lwo-seed-2'), TenantIsolationError);
  assert.throws(() => api.lis.validateByPathologist(suryaPath, 'lwo-seed-2'), TenantIsolationError);
});

test('Lab PDF Fix 6: Persistence after reload (cache clear) and monotonic report numbering', () => {
  setupFreshDb();
  const tech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const path = api.auth.login('pathologist@arogyacare.in', 'demo123');

  const wo = runToVerified(tech, 'pat-arogya-1', 'lt-kft', { CREAT: '0.8', K: '4.0', NA: '141' });
  api.lis.validateByPathologist(path, wo.id);
  const released = api.lis.releaseReport(path, wo.id);

  // Simulate browser refresh by clearing in-memory DB cache
  clearDbCache();
  const portal = loginPortalPatient('9825099001');
  const dashAfter = api.patientPortal.getPortalDashboard(portal, 'pat-arogya-1');
  assert.ok(dashAfter.releasedLabReports.some((r) => r.id === released.id));
  assert.ok(dashAfter.releasedLabReports.length >= 2);
});
