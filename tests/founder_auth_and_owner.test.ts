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
import { ForbiddenError, TenantIsolationError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

test('Demo accounts list contains only hospital roles, hides passwords, and locks out super admin', () => {
  const db = setupFreshDb();
  const demoList = api.auth.listDemoAccounts();
  assert.ok(demoList.length > 0, 'Hospital demo accounts should be available in the demo panel');
  assert.equal(
    demoList.some((a) => a.email.toLowerCase() === 'taqvion91@gmail.com'),
    false,
    'Founder email must never appear in the public demo list'
  );
  assert.equal(
    demoList.some((a) => a.email.toLowerCase() === 'superadmin@taqvion.ai'),
    false,
    'Legacy superadmin must never appear in the public demo list'
  );
  assert.equal(
    demoList.some((a) => Boolean(a.passwordDemo)),
    false,
    'Demo list must never expose any passwords'
  );
  assert.equal(
    demoList.some((a) => db.users.find((u) => u.id === a.userId)?.isSuperAdmin),
    false,
    'No super admin user may be in the demo list'
  );
  assert.equal(
    db.users.some((u) => u.email.toLowerCase() === 'superadmin@taqvion.ai' && u.isSuperAdmin),
    false
  );
  assert.throws(() => api.auth.login('superadmin@taqvion.ai', 'demo123'), ValidationError);

  const superAdmins = db.users.filter((u) => u.isSuperAdmin && u.deletedAt === null);
  assert.equal(superAdmins.length, 1);
  assert.equal(superAdmins[0].email, 'taqvion91@gmail.com');
  assert.equal(superAdmins[0].isDemoAccount, false);
  assert.equal(superAdmins[0].passwordDemo, '__SERVER_MANAGED__');
  // Must refuse hardcoded demo password or blank password
  assert.throws(() => api.auth.login('taqvion91@gmail.com', 'demo123'), ValidationError);
  assert.throws(() => api.auth.login('taqvion91@gmail.com', '__SERVER_MANAGED__'), ValidationError);
});

test('Founder creates Zydus Hospital, owner logs in via email or username, creates doctor, and isolation holds', () => {
  const db = setupFreshDb();
  const founder = db.users.find((u) => u.id === 'usr-founder-super')!;
  founder.passwordDemo = 'FounderTest#9876!';

  const founderSession = api.auth.login('taqvion91@gmail.com', 'FounderTest#9876!');
  assert.equal(founderSession.isSuperAdmin, true);

  const zydus = api.tenants.createFromWizard(founderSession, {
    organizationName: 'Zydus Hospitals Group',
    legalName: 'Zydus Healthcare Pvt Ltd',
    edition: 'enterprise',
    subscriptionStatus: 'active',
    hospitalName: 'Zydus Hospital',
    hospitalCode: 'ZYD',
    registrationNumber: 'GJ/AHM/HOSP/2026/0901',
    gstin: '24AABCZ1234E1Z5',
    branchName: 'Ahmedabad — Thaltej',
    branchCode: 'ZYDA',
    city: 'Ahmedabad',
    state: 'Gujarat',
    pinCode: '380054',
    hospitalPhone: '07966190200',
    hospitalEmail: 'info@zydushospital.in',
    ownerName: 'Dr. Pankaj Patel',
    ownerEmail: 'owner@zydushospital.in',
    ownerUsername: 'zydus.owner',
    ownerMobile: '9825011999',
    ownerPassword: 'ZydusOwner#2026!',
    requirePasswordChange: true,
    modules: {
      opd: true,
      emr: true,
      lab: true,
      pharmacy: true,
      store: true,
      billing: true,
      insurance: true,
      ipd: true,
      er_icu_ot: true,
      support: true,
      portal: true,
      ai_assistant: false,
    },
  });

  // Verify hospital email stored separately from owner email
  const hosp = getDb().hospitals.find((h) => h.tenantId === zydus.id)!;
  assert.equal(hosp.email, 'info@zydushospital.in');
  assert.equal(zydus.primaryContactEmail, 'owner@zydushospital.in');

  // Owner logs in via email AND via username
  const ownerByEmail = api.auth.login('owner@zydushospital.in', 'ZydusOwner#2026!');
  assert.equal(ownerByEmail.tenantId, zydus.id);
  assert.equal(ownerByEmail.activeRoleCode, 'hospital_owner');
  assert.equal(ownerByEmail.isSuperAdmin, false);
  assert.equal(ownerByEmail.passwordResetRequired, true);

  const ownerByUsername = api.auth.login('zydus.owner', 'ZydusOwner#2026!');
  assert.equal(ownerByUsername.userId, ownerByEmail.userId);
  assert.equal(ownerByUsername.tenantId, zydus.id);

  // Hospital Owner is blocked from Platform Super Admin functions
  assert.throws(() => api.tenants.list(ownerByEmail), ForbiddenError);
  assert.throws(() => api.tenants.runIsolationSelfTest(ownerByEmail), ForbiddenError);

  // Hospital Owner creates a Doctor account inside Zydus Hospital
  const zydusBranch = getDb().branches.find((b) => b.tenantId === zydus.id)!;
  const zydusDoctorRole = getDb().roles.find((r) => r.tenantId === zydus.id && r.code === 'doctor')!;
  const docUser = api.admin.createUser(ownerByEmail, {
    fullName: 'Dr. Rakesh Shah',
    email: 'rakesh.shah@zydushospital.in',
    mobile: '9825099888',
    designation: 'Consultant Physician',
    departmentName: 'General Medicine',
    hospitalId: hosp.id,
    branchId: zydusBranch.id,
    allowedBranchIds: [zydusBranch.id],
    roleIds: [zydusDoctorRole.id],
    initialPassword: 'ZydusDoc#2026!',
  });

  const docSession = api.auth.login(docUser.email, 'ZydusDoc#2026!');
  assert.equal(docSession.tenantId, zydus.id);
  assert.equal(docSession.activeRoleCode, 'doctor');
  assert.equal(docSession.isSuperAdmin, false);

  // Cross-tenant isolation: Zydus owner & doctor cannot access Arogya Care patient
  const arogyaPatient = getDb().patients.find((p) => p.tenantId === 'ten-arogya')!;
  assert.throws(() => api.patients.getById(docSession, arogyaPatient.id), TenantIsolationError);
  assert.equal(api.patients.search(docSession, '').length, 0);

  // Creating a second hospital for an existing non-founder owner email updates their password cleanly
  const zydusTwo = api.tenants.createFromWizard(founderSession, {
    organizationName: 'Zydus Diagnostics Group',
    legalName: 'Zydus Diagnostics Pvt Ltd',
    edition: 'growth',
    subscriptionStatus: 'active',
    hospitalName: 'Zydus Care East',
    hospitalCode: 'ZYDE',
    registrationNumber: 'GJ/AHM/HOSP/2026/0902',
    gstin: '24AABCZ1234E1Z6',
    branchName: 'Ahmedabad — Nikol',
    branchCode: 'ZYDN',
    city: 'Ahmedabad',
    state: 'Gujarat',
    pinCode: '382350',
    hospitalPhone: '07966190201',
    hospitalEmail: 'east@zydushospital.in',
    ownerName: 'Dr. Pankaj Patel',
    ownerEmail: 'owner@zydushospital.in',
    ownerUsername: 'zydus.owner',
    ownerMobile: '9825011999',
    ownerPassword: 'NewOwnerPass#2026!',
    requirePasswordChange: false,
    modules: {
      opd: true,
      emr: true,
      lab: true,
      pharmacy: true,
      store: true,
      billing: true,
      insurance: true,
      ipd: true,
      er_icu_ot: false,
      support: false,
      portal: true,
      ai_assistant: false,
    },
  });
  assert.ok(zydusTwo.id);
  const relogin = api.auth.login('owner@zydushospital.in', 'NewOwnerPass#2026!');
  assert.equal(relogin.availableHospitals?.length, 2);
  assert.equal(relogin.passwordResetRequired, false);
});
