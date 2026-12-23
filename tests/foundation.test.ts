import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  clearDbCache,
  createMemoryStorageAdapter,
  getDb,
  resetDbToSeed,
  setStorageAdapter,
  allocateNumber,
} from '../src/api';
import { ForbiddenError, StateTransitionError, TenantIsolationError } from '../src/types/common';
import { formatINR } from '../src/utils/format';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  const db = resetDbToSeed();
  const founder = db.users.find((u) => u.id === 'usr-founder-super');
  if (founder) founder.passwordDemo = 'TestFounder#2026!';
  return db;
}

function loginTestFounder() {
  return api.auth.login('taqvion91@gmail.com', 'TestFounder#2026!');
}

test('Seed data meets Indian quality bar minimums (tenants, branches, beds, services, patients, doctors)', () => {
  const db = setupFreshDb();
  assert.ok(db.tenants.length >= 2, 'At least 2 demo tenants');
  assert.ok(db.hospitals.length >= 2, 'At least 2 hospitals');
  assert.ok(db.branches.length >= 3, 'At least 3 branches');
  assert.ok(db.beds.length >= 20, `Expected >= 20 beds, got ${db.beds.length}`);
  assert.ok(db.services.length >= 60, `Expected >= 60 services, got ${db.services.length}`);
  assert.ok(db.patients.length >= 40, `Expected >= 40 patients, got ${db.patients.length}`);
  const doctors = db.users.filter((u) => u.fullName.startsWith('Dr.'));
  assert.ok(doctors.length >= 6, `Expected >= 6 doctors, got ${doctors.length}`);
});

test('INR formatting uses Indian digit grouping from integer paise', () => {
  assert.equal(formatINR(12500000), '₹1,25,000.00');
  assert.equal(formatINR(60000), '₹600.00');
});

test('RBAC permissions strictly enforced per role across APIs', () => {
  setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  const doctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const superAdmin = loginTestFounder();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');
  const pathologist = api.auth.login('pathologist@arogyacare.in', 'demo123');
  const pharmacist = api.auth.login('pharmacy@arogyacare.in', 'demo123');

  // Reception cannot read clinical notes or manage tenants
  assert.equal(reception.permissions.includes('clinical_notes.view'), false);
  assert.throws(() => api.tenants.list(reception), ForbiddenError);

  // Doctor cannot edit billing or access admin user creation
  assert.equal(doctor.permissions.includes('billing.create'), false);
  assert.equal(doctor.permissions.includes('billing.update'), false);

  // Pharmacist cannot create/sign prescriptions
  assert.equal(pharmacist.permissions.includes('prescriptions.create'), false);
  assert.equal(pharmacist.permissions.includes('prescriptions.sign'), false);

  // Lab tech enters results, pathologist validates/signs
  assert.equal(labTech.permissions.includes('lab.approve'), false);
  assert.equal(pathologist.permissions.includes('lab.approve'), true);
  assert.equal(pathologist.permissions.includes('lab.sign'), true);

  // Super Admin has zero default patient-data access
  assert.equal(superAdmin.permissions.includes('patients.view'), false);
  assert.throws(() => api.patients.search(superAdmin, 'Aarav'), ForbiddenError);
});

test('Multi-tenant isolation blocks cross-tenant reads and updates', () => {
  const db = setupFreshDb();
  const arogyaAdmin = api.auth.login('admin@arogyacare.in', 'demo123');
  const arogyaDoctor = api.auth.login('doctor@arogyacare.in', 'demo123');
  const suryaAdmin = api.auth.login('owner@suryahealth.in', 'demo123');

  // Arogya doctor lists only Arogya patients
  const arogyaPatients = api.patients.search(arogyaDoctor, '');
  assert.ok(arogyaPatients.length > 0);
  assert.ok(arogyaPatients.every((p) => p.tenantId === 'ten-arogya'));

  // Cross-tenant patient view blocked
  const suryaPatient = db.patients.find((p) => p.tenantId === 'ten-surya')!;
  assert.throws(
    () => api.patients.getById(arogyaDoctor, suryaPatient.id),
    TenantIsolationError
  );

  // Cross-tenant service price update blocked
  const suryaService = db.services.find((s) => s.tenantId === 'ten-surya')!;
  assert.throws(
    () => api.services.updatePrice(arogyaAdmin, suryaService.id, 'cash', 99900, 'Unauthorized attempt'),
    TenantIsolationError
  );

  // Platform self-test passes all assertions
  const superAdmin = loginTestFounder();
  const selfTestResults = api.tenants.runIsolationSelfTest(superAdmin);
  assert.ok(selfTestResults.length >= 4);
  assert.ok(selfTestResults.every((r) => r.passed), 'All isolation self-tests must pass');
  assert.ok(suryaAdmin.tenantId === 'ten-surya');
});

test('State machine blocks invalid transitions on tenant subscription, beds, and break-glass', () => {
  setupFreshDb();
  const superAdmin = loginTestFounder();
  const arogyaAdmin = api.auth.login('admin@arogyacare.in', 'demo123');

  // Valid: trial -> active
  const activated = api.tenants.transitionStatus(superAdmin, 'ten-surya', 'active', 'Contract signed');
  assert.equal(activated.subscriptionStatus, 'active');

  // Invalid: active -> trial
  assert.throws(
    () => api.tenants.transitionStatus(superAdmin, 'ten-surya', 'trial', 'Invalid rollback'),
    StateTransitionError
  );

  // Invalid bed transition: occupied -> cleaning is valid, cleaning -> occupied is blocked
  const beds = api.admin.getBeds(arogyaAdmin);
  const cleaningBed = beds.find((b) => b.status === 'cleaning')!;
  assert.throws(
    () => api.admin.updateBedStatus(arogyaAdmin, cleaningBed.id, 'occupied'),
    StateTransitionError
  );

  // Break-glass: pending_review -> approved, then approved -> flagged is blocked
  const bgList = api.breakGlass.list(arogyaAdmin);
  const pending = bgList.find((b) => b.status === 'pending_review')!;
  api.breakGlass.review(arogyaAdmin, pending.id, 'approved', 'Verified emergency transfer');
  assert.throws(
    () => api.breakGlass.review(arogyaAdmin, pending.id, 'flagged', 'Cannot re-flag approved'),
    StateTransitionError
  );
});

test('Price changes create a new PriceVersion and never alter historical invoices', () => {
  setupFreshDb();
  const arogyaAdmin = api.auth.login('admin@arogyacare.in', 'demo123');

  const beforeInvoices = api.services.getHistoricalInvoices(arogyaAdmin);
  const invBefore = beforeInvoices[0];
  const origLine = invBefore.lines[0];
  const origUnitPrice = origLine.unitPricePaise;
  const origTotal = invBefore.invoice.totalPaise;

  // Revise cash price of the billed service
  const newPv = api.services.updatePrice(
    arogyaAdmin,
    origLine.serviceId,
    'cash',
    origUnitPrice + 25000,
    'FY 2026-27 tariff increase'
  );
  assert.notEqual(newPv.id, origLine.priceVersionId);
  assert.equal(newPv.isCurrent, true);

  // Re-fetch historical invoice and verify total & line price are unchanged
  const afterInvoices = api.services.getHistoricalInvoices(arogyaAdmin);
  assert.equal(afterInvoices[0].invoice.totalPaise, origTotal);
  assert.equal(afterInvoices[0].lines[0].unitPricePaise, origUnitPrice);
  assert.equal(afterInvoices[0].lines[0].priceVersionId, origLine.priceVersionId);
});

test('Audit entries are append-only and cannot be edited or deleted', () => {
  setupFreshDb();
  const arogyaAdmin = api.auth.login('admin@arogyacare.in', 'demo123');
  const events = api.audit.list(arogyaAdmin);
  assert.ok(events.length > 0);
  assert.equal(Object.isFrozen(events[0]), true);
  assert.throws(() => api.audit.update(), ForbiddenError);
  assert.throws(() => api.audit.delete(), ForbiddenError);
});

test('Numbering allocator produces unique gap-free sequential IDs per branch & FY', () => {
  const db = setupFreshDb();
  const n1 = allocateNumber(db, 'ten-arogya', 'br-ahm', 'bill', 'usr-arogya-admin');
  const n2 = allocateNumber(db, 'ten-arogya', 'br-ahm', 'bill', 'usr-arogya-admin');
  const n3 = allocateNumber(db, 'ten-arogya', 'br-ahm', 'bill', 'usr-arogya-admin');
  assert.equal(n1, 'INV-AHM/2026-27/00002');
  assert.equal(n2, 'INV-AHM/2026-27/00003');
  assert.equal(n3, 'INV-AHM/2026-27/00004');
});
