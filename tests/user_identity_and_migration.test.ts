import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { api } from '../src/api';
import { analyzeDatabasePayload } from '../src/api/cloudSync';
import { clearDbCache, getDb, resetDbToSeed } from '../src/api/store';
import { createMemoryStorageAdapter, setStorageAdapter } from '../src/api/storage';
import { ApiError } from '../src/types/common';
import type { SessionContext } from '../src/types/auth';

function setupCleanDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

function getDemoTenants() {
  const db = getDb();
  const tenants = db.tenants.filter((t) => t.deletedAt === null);
  assert.ok(tenants.length >= 2, 'Seed database must contain at least 2 tenants');
  return [tenants[0], tenants[1]];
}

function loginAsTenantAdmin(tenantId: string): SessionContext {
  const db = getDb();
  const adminRole = db.roles.find(
    (r) => r.tenantId === tenantId && (r.code === 'hospital_admin' || r.code === 'hospital_owner')
  );
  assert.ok(adminRole, `Admin role missing for tenant ${tenantId}`);
  const mem = db.memberships.find(
    (m) => m.tenantId === tenantId && m.isActive && m.roleIds.includes(adminRole.id)
  );
  assert.ok(mem, `Admin membership missing for tenant ${tenantId}`);
  const user = db.users.find((u) => u.id === mem.userId);
  assert.ok(user, `Admin user missing for tenant ${tenantId}`);
  return api.auth.login(user.email, user.passwordDemo, tenantId);
}

describe('Global User Identity, Multi-Hospital Memberships & Migration Analyzer', () => {
  beforeEach(() => {
    setupCleanDb();
  });

  it('normalizes emails, prevents same-hospital duplicates, and links existing global user across hospitals', () => {
    const [tenantA, tenantB] = getDemoTenants();
    const sessionA = loginAsTenantAdmin(tenantA.id);
    const sessionB = loginAsTenantAdmin(tenantB.id);

    const db = getDb();
    const docRoleA = db.roles.find((r) => r.tenantId === tenantA.id && r.code === 'doctor')!;
    const docRoleB = db.roles.find((r) => r.tenantId === tenantB.id && r.code === 'doctor')!;
    const hospA = db.hospitals.find((h) => h.tenantId === tenantA.id)!;
    const branchA = db.branches.find((b) => b.tenantId === tenantA.id)!;
    const hospB = db.hospitals.find((h) => h.tenantId === tenantB.id)!;
    const branchB = db.branches.find((b) => b.tenantId === tenantB.id)!;

    // 1. Create global doctor user with mixed-case / padded email in Hospital A
    const created = api.admin.createUser(sessionA, {
      fullName: 'Dr. Kavya Rao',
      email: '  Dr.Kavya.Rao@SharedCare.IN  ',
      mobile: '9876501234',
      designation: 'Senior Consultant',
      departmentName: 'General Medicine',
      hospitalId: hospA.id,
      branchId: branchA.id,
      allowedBranchIds: [branchA.id],
      roleIds: [docRoleA.id],
    });
    assert.equal(created.email, 'dr.kavya.rao@sharedcare.in');

    // 2. Duplicate create inside SAME hospital throws DUPLICATE_MEMBERSHIP
    assert.throws(
      () =>
        api.admin.createUser(sessionA, {
          fullName: 'Dr. Kavya Duplicate',
          email: 'dr.kavya.rao@sharedcare.in',
          mobile: '9876509999',
          designation: 'Consultant',
          hospitalId: hospA.id,
          branchId: branchA.id,
          allowedBranchIds: [branchA.id],
          roleIds: [docRoleA.id],
        }),
      (err: unknown) => err instanceof ApiError && err.code === 'DUPLICATE_MEMBERSHIP'
    );

    // 3. Create inside Hospital B detects global user and returns USER_EXISTS_OTHER_HOSPITAL
    assert.throws(
      () =>
        api.admin.createUser(sessionB, {
          fullName: 'Dr. Kavya Rao',
          email: 'DR.KAVYA.RAO@SHAREDCARE.IN',
          mobile: '9876501234',
          designation: 'Visiting Consultant',
          hospitalId: hospB.id,
          branchId: branchB.id,
          allowedBranchIds: [branchB.id],
          roleIds: [docRoleB.id],
        }),
      (err: unknown) => err instanceof ApiError && err.code === 'USER_EXISTS_OTHER_HOSPITAL'
    );

    // 4. Link existing global user to Hospital B (NO duplicate User row!)
    const beforeUserCount = getDb().users.length;
    const linked = api.admin.linkExistingUser(sessionB, {
      email: 'Dr.Kavya.Rao@sharedcare.in',
      hospitalId: hospB.id,
      branchId: branchB.id,
      allowedBranchIds: [branchB.id],
      roleIds: [docRoleB.id],
      departmentName: 'General Medicine',
    });
    assert.equal(getDb().users.length, beforeUserCount);
    assert.equal(linked.user.id, created.id);

    // 5. Doctor appears in BOTH hospitals' doctor directory via Membership
    const docsA = api.opd.getRegisteredDoctors(sessionA, { branchId: branchA.id });
    const docsB = api.opd.getRegisteredDoctors(sessionB, { branchId: branchB.id });
    assert.ok(docsA.some((d) => d.doctorId === created.id));
    assert.ok(docsB.some((d) => d.doctorId === created.id));

    // 6. Doctor can login and switch between Hospital A and Hospital B seamlessly
    const docSession = api.auth.login('dr.kavya.rao@sharedcare.in', 'demo123');
    assert.equal(docSession.availableHospitals?.length, 2);
    const switched = api.auth.switchHospital(docSession, tenantB.id, hospB.id);
    assert.equal(switched.tenantId, tenantB.id);
    assert.equal(switched.hospitalId, hospB.id);

    // 7. Deactivating membership in Hospital A leaves Hospital B login working
    api.admin.setMembershipStatus(sessionA, created.id, false);
    const stillActiveInB = api.auth.login('dr.kavya.rao@sharedcare.in', 'demo123');
    assert.equal(stillActiveInB.tenantId, tenantB.id);

    // 8. Revoking Hospital B membership blocks login completely
    api.admin.revokeMembership(sessionB, created.id, 'Visiting contract completed');
    assert.throws(
      () => api.auth.login('dr.kavya.rao@sharedcare.in', 'demo123'),
      (err: unknown) => err instanceof ApiError && err.status === 403
    );

    // 9. Password reset updates credentials and marks passwordResetRequired
    api.admin.resetUserPassword(sessionA, created.id, 'TempPass99!', true);
    const refreshedUser = getDb().users.find((u) => u.id === created.id)!;
    assert.equal(refreshedUser.passwordDemo, 'TempPass99!');
    assert.equal(refreshedUser.passwordResetRequired, true);
  });

  it('validates clean seed DB and flags duplicate emails in migration analyzer', () => {
    const db = getDb();
    const clean = analyzeDatabasePayload(db);
    assert.equal(clean.schemaVersion, 11);
    assert.ok(clean.totalRecords > 50);
    assert.equal(clean.duplicateEmails.length, 0);
    assert.equal(clean.orphanMemberships.length, 0);

    // Simulate duplicate normalized emails in backup payload
    const corrupted = {
      ...db,
      users: [
        ...db.users,
        { ...db.users[0], id: 'usr-dup-test', email: ` ${db.users[0].email.toUpperCase()} ` },
      ],
    };
    const bad = analyzeDatabasePayload(corrupted);
    assert.ok(bad.duplicateEmails.length >= 1);
  });
});
