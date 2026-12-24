import { ApiError, NotFoundError, ValidationError } from '../types/common';
import type { PermissionCode, Role, SessionContext, User } from '../types/auth';
import type {
  Bed,
  BedStatus,
  Branch,
  Department,
  DepartmentType,
  Hospital,
  LetterheadConfig,
  NumberingConfig,
  NumberingEntityType,
  WardType,
} from '../types/tenant';
import { allocateNumber, generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { assertTransition, BED_TRANSITIONS } from '../utils/stateMachine';
import { nowISO } from '../utils/format';
import { enqueueBedTurnaroundTask } from './supportClinical';
import type { Membership } from '../types/auth';
import type { HrEmployee } from '../types/support';
import {
  assertNoDuplicateDoctorContact,
  ensureHrEmployeeForDoctorUser,
  hasDoctorRole,
  resolveTenantDoctorRoleId,
} from './doctorDirectory';

export interface SetupChecklistItem {
  key: string;
  title: string;
  description: string;
  completed: boolean;
  metricLabel: string;
  route: string;
}

export const hospitalAdminApi = {
  getHospitals(session: SessionContext): Hospital[] {
    const db = getDb();
    requirePermission(db, session, 'hospitals.view', 'hospitals');
    return filterTenantRecords(session, db.hospitals);
  },

  updateHospital(
    session: SessionContext,
    hospitalId: string,
    patch: Partial<Pick<Hospital, 'name' | 'registrationNumber' | 'gstin' | 'phone' | 'email' | 'website' | 'address'>>
  ): Hospital {
    const db = getDb();
    requirePermission(db, session, 'hospitals.update', 'hospitals');
    const hosp = db.hospitals.find((h) => h.id === hospitalId && h.deletedAt === null);
    if (!hosp) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hosp.tenantId, 'hospitals', hospitalId);

    Object.assign(hosp, patch, {
      version: hosp.version + 1,
      updatedAt: nowISO(),
      updatedBy: session.userId,
    });
    if (patch.website !== undefined && hosp.letterhead) {
      hosp.letterhead = { ...hosp.letterhead, website: patch.website };
    }
    recordAudit(db, session, {
      action: 'update',
      resource: 'hospitals',
      recordId: hospitalId,
      summary: `Updated hospital profile "${hosp.name}"`,
    });
    persistDb(db);
    return hosp;
  },

  updateLetterhead(session: SessionContext, hospitalId: string, letterhead: LetterheadConfig): Hospital {
    const db = getDb();
    requirePermission(db, session, 'letterhead.update', 'letterhead');
    const hosp = db.hospitals.find((h) => h.id === hospitalId && h.deletedAt === null);
    if (!hosp) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hosp.tenantId, 'letterhead', hospitalId);

    hosp.letterhead = { ...letterhead };
    hosp.version += 1;
    hosp.updatedAt = nowISO();
    hosp.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'letterhead',
      recordId: hospitalId,
      summary: `Updated hospital letterhead & branding for "${hosp.name}"`,
    });
    persistDb(db);
    return hosp;
  },

  getBranches(session: SessionContext): Branch[] {
    const db = getDb();
    // Allow logged-in tenant members to read their branches for the top-bar branch switcher
    return filterTenantRecords(session, db.branches);
  },

  createBranch(
    session: SessionContext,
    input: {
      hospitalId: string;
      name: string;
      code: string;
      phone: string;
      email: string;
      line1: string;
      city: string;
      state: string;
      pinCode: string;
    }
  ): Branch {
    const db = getDb();
    requirePermission(db, session, 'branches.create', 'branches');
    const hosp = db.hospitals.find((h) => h.id === input.hospitalId && h.deletedAt === null);
    if (!hosp) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hosp.tenantId, 'hospitals', hosp.id);
    if (!/^\d{6}$/.test(input.pinCode)) {
      throw new ValidationError('PIN code must be 6 digits.');
    }
    const ts = nowISO();
    const code = input.code.trim().toUpperCase();
    const branch: Branch = {
      id: generateId('br'),
      tenantId: session.tenantId,
      hospitalId: input.hospitalId,
      name: input.name.trim(),
      code,
      phone: input.phone.trim(),
      email: input.email.trim(),
      address: {
        line1: input.line1.trim(),
        city: input.city.trim(),
        state: input.state.trim(),
        pinCode: input.pinCode,
      },
      isMain: false,
      isActive: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.branches.push(branch);

    // Automatically seed numbering configs for the new branch
    const numTypes: { type: NumberingEntityType; prefix: string }[] = [
      { type: 'uhid', prefix: code },
      { type: 'bill', prefix: `INV-${code}` },
      { type: 'receipt', prefix: `RCPT-${code}` },
      { type: 'lab_accession', prefix: `LAB-${code}` },
      { type: 'ipd', prefix: `IPD-${code}` },
    ];
    numTypes.forEach((nt) => {
      db.numberingConfigs.push({
        id: generateId('num'),
        tenantId: session.tenantId,
        hospitalId: input.hospitalId,
        branchId: branch.id,
        entityType: nt.type,
        prefix: nt.prefix,
        financialYear: '2026-27',
        padding: 5,
        nextSequence: 1,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
    });

    recordAudit(db, session, {
      action: 'create',
      resource: 'branches',
      recordId: branch.id,
      summary: `Created branch "${branch.name}" (${branch.code})`,
    });
    persistDb(db);
    return branch;
  },

  getDepartments(session: SessionContext, branchId?: string): Department[] {
    const db = getDb();
    requirePermission(db, session, 'departments.view', 'departments');
    return filterTenantRecords(session, db.departments).filter((d) =>
      branchId ? d.branchId === branchId : true
    );
  },

  createDepartment(
    session: SessionContext,
    input: {
      hospitalId: string;
      branchId: string;
      name: string;
      code: string;
      type: DepartmentType;
      headName?: string;
    }
  ): Department {
    const db = getDb();
    requirePermission(db, session, 'departments.create', 'departments');
    const hosp = db.hospitals.find((h) => h.id === input.hospitalId && h.deletedAt === null);
    if (!hosp) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hosp.tenantId, 'hospitals', hosp.id);
    const branch = db.branches.find((b) => b.id === input.branchId && b.deletedAt === null);
    if (!branch) throw new NotFoundError('Branch not found.');
    assertTenantScope(db, session, branch.tenantId, 'branches', branch.id);
    const ts = nowISO();
    const dept: Department = {
      id: generateId('dept'),
      tenantId: session.tenantId,
      hospitalId: input.hospitalId,
      branchId: input.branchId,
      name: input.name.trim(),
      code: input.code.trim().toUpperCase(),
      type: input.type,
      headName: input.headName?.trim(),
      isActive: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.departments.push(dept);
    recordAudit(db, session, {
      action: 'create',
      resource: 'departments',
      recordId: dept.id,
      summary: `Added department "${dept.name}" (${dept.code})`,
    });
    persistDb(db);
    return dept;
  },

  getBeds(session: SessionContext, branchId?: string): Bed[] {
    const db = getDb();
    requirePermission(db, session, 'beds.view', 'beds');
    return filterTenantRecords(session, db.beds).filter((b) =>
      branchId ? b.branchId === branchId : true
    );
  },

  createBed(
    session: SessionContext,
    input: {
      hospitalId: string;
      branchId: string;
      departmentId: string;
      wardName: string;
      wardType: WardType;
      roomNumber: string;
      bedCode: string;
      dailyRatePaise: number;
    }
  ): Bed {
    const db = getDb();
    requirePermission(db, session, 'beds.create', 'beds');
    const hosp = db.hospitals.find((h) => h.id === input.hospitalId && h.deletedAt === null);
    if (!hosp) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hosp.tenantId, 'hospitals', hosp.id);
    const branch = db.branches.find((b) => b.id === input.branchId && b.deletedAt === null);
    if (!branch) throw new NotFoundError('Branch not found.');
    assertTenantScope(db, session, branch.tenantId, 'branches', branch.id);
    const dept = db.departments.find((d) => d.id === input.departmentId && d.deletedAt === null);
    if (!dept) throw new NotFoundError('Department not found.');
    assertTenantScope(db, session, dept.tenantId, 'departments', dept.id);
    const exists = db.beds.some(
      (b) =>
        b.tenantId === session.tenantId &&
        b.branchId === input.branchId &&
        b.bedCode.toLowerCase() === input.bedCode.trim().toLowerCase() &&
        b.deletedAt === null
    );
    if (exists) {
      throw new ValidationError(`Bed code "${input.bedCode}" already exists in this branch.`);
    }
    const ts = nowISO();
    const bed: Bed = {
      id: generateId('bed'),
      tenantId: session.tenantId,
      hospitalId: input.hospitalId,
      branchId: input.branchId,
      departmentId: input.departmentId,
      wardName: input.wardName.trim(),
      wardType: input.wardType,
      roomNumber: input.roomNumber.trim(),
      bedCode: input.bedCode.trim().toUpperCase(),
      status: 'available',
      dailyRatePaise: Math.max(0, Math.round(input.dailyRatePaise)),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.beds.push(bed);
    recordAudit(db, session, {
      action: 'create',
      resource: 'beds',
      recordId: bed.id,
      summary: `Created bed ${bed.bedCode} in ${bed.wardName}`,
    });
    persistDb(db);
    return bed;
  },

  updateBedStatus(session: SessionContext, bedId: string, nextStatus: BedStatus): Bed {
    const db = getDb();
    requirePermission(db, session, 'beds.update', 'beds');
    const bed = db.beds.find((b) => b.id === bedId && b.deletedAt === null);
    if (!bed) throw new NotFoundError('Bed not found.');
    assertTenantScope(db, session, bed.tenantId, 'beds', bedId);

    const activeOccupant = db.ipdAdmissions.find(
      (a) => a.bedId === bed.id && a.status !== 'discharged' && a.deletedAt === null
    );
    if (activeOccupant && nextStatus !== 'occupied') {
      throw new ValidationError(
        `Bed ${bed.bedCode} is actively occupied by ${activeOccupant.patientName} (${activeOccupant.ipdNumber}). Transfer or discharge first.`
      );
    }

    assertTransition('Bed status', BED_TRANSITIONS, bed.status, nextStatus);
    if (bed.status === 'cleaning' && nextStatus === 'available') {
      throw new ValidationError(
        `Bed ${bed.bedCode} cannot return to available until Housekeeping completes its bed-turnaround ticket.`
      );
    }
    const prev = bed.status;
    bed.status = nextStatus;
    if (nextStatus === 'cleaning') {
      enqueueBedTurnaroundTask(db, session, bed);
    }
    bed.version += 1;
    bed.updatedAt = nowISO();
    bed.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'beds',
      recordId: bedId,
      summary: `Updated bed ${bed.bedCode}: ${prev} -> ${nextStatus}`,
    });
    persistDb(db);
    return bed;
  },

  getUsersWithMemberships(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'users.view', 'users');
    const tenantMemberships = db.memberships.filter(
      (m) => m.tenantId === session.tenantId && m.deletedAt === null
    );
    const memberByUserId = new Map(tenantMemberships.map((m) => [m.userId, m]));
    const users = db.users.filter(
      (u) =>
        !u.isSuperAdmin &&
        u.deletedAt === null &&
        (memberByUserId.has(u.id) || u.tenantId === session.tenantId)
    );
    return users.map((u) => {
      const membership = memberByUserId.get(u.id);
      const roleNames = (membership?.roleIds ?? []).map(
        (rid) => db.roles.find((r) => r.id === rid)?.name ?? rid
      );
      return { user: u, membership, roleNames };
    });
  },

  findUserByEmail(
    session: SessionContext,
    email: string
  ): {
    userId: string;
    fullName: string;
    email: string;
    designation: string;
    isActive: boolean;
    isDeleted: boolean;
    hasMembershipInCurrentTenant: boolean;
    currentTenantMembershipStatus?: 'active' | 'inactive' | 'revoked';
    otherHospitalCount: number;
  } | null {
    const db = getDb();
    requirePermission(db, session, 'users.create', 'users');
    const normalized = email.trim().toLowerCase();
    if (!normalized) return null;

    const user = db.users.find((u) => u.email.trim().toLowerCase() === normalized);
    if (!user) return null;

    const currentMem = db.memberships.find(
      (m) =>
        m.userId === user.id &&
        m.tenantId === session.tenantId &&
        m.deletedAt === null
    );
    const otherHospitalCount = db.memberships.filter(
      (m) =>
        m.userId === user.id &&
        m.tenantId !== session.tenantId &&
        m.deletedAt === null
    ).length;

    const currentStatus = currentMem
      ? currentMem.status ?? (currentMem.isActive ? 'active' : 'inactive')
      : undefined;

    return {
      userId: user.id,
      fullName: user.fullName,
      email: user.email,
      designation: user.designation,
      isActive: user.isActive,
      isDeleted: user.deletedAt !== null,
      hasMembershipInCurrentTenant: Boolean(currentMem),
      currentTenantMembershipStatus: currentStatus,
      otherHospitalCount,
    };
  },

  createUser(
    session: SessionContext,
    input: {
      fullName: string;
      email: string;
      mobile: string;
      designation: string;
      departmentName?: string;
      hospitalId: string;
      branchId: string;
      allowedBranchIds: string[];
      roleIds: string[];
      initialPassword?: string;
    }
  ): User {
    const db = getDb();
    requirePermission(db, session, 'users.create', 'users');
    const normalizedEmail = input.email.trim().toLowerCase();
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      throw new ValidationError('Enter a valid email address.');
    }
    if (!/^\d{10}$/.test(input.mobile)) {
      throw new ValidationError('Mobile number must be exactly 10 digits.');
    }
    if (input.roleIds.length === 0) {
      throw new ValidationError('Select at least one role.');
    }
    const hosp = db.hospitals.find((h) => h.id === input.hospitalId && h.deletedAt === null);
    if (!hosp) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hosp.tenantId, 'hospitals', hosp.id);
    const branch = db.branches.find((b) => b.id === input.branchId && b.deletedAt === null);
    if (!branch) throw new NotFoundError('Branch not found.');
    assertTenantScope(db, session, branch.tenantId, 'branches', branch.id);
    for (const bid of input.allowedBranchIds) {
      const ab = db.branches.find((b) => b.id === bid && b.deletedAt === null);
      if (!ab) throw new NotFoundError(`Branch "${bid}" not found.`);
      assertTenantScope(db, session, ab.tenantId, 'branches', ab.id);
    }
    for (const rid of input.roleIds) {
      const role = db.roles.find((r) => r.id === rid && r.deletedAt === null);
      if (!role) throw new NotFoundError(`Role "${rid}" not found.`);
      assertTenantScope(db, session, role.tenantId, 'roles', role.id);
    }

    const existingUser = db.users.find((u) => u.email.trim().toLowerCase() === normalizedEmail);
    if (existingUser) {
      if (existingUser.deletedAt !== null) {
        throw new ApiError(
          409,
          'USER_SOFT_DELETED',
          `An archived account for "${normalizedEmail}" exists. Contact platform support or restore the account before linking.`
        );
      }
      const sameHospitalMem = db.memberships.find(
        (m) =>
          m.userId === existingUser.id &&
          m.tenantId === session.tenantId &&
          m.hospitalId === input.hospitalId &&
          m.deletedAt === null
      );
      if (sameHospitalMem) {
        const st = sameHospitalMem.status ?? (sameHospitalMem.isActive ? 'active' : 'inactive');
        throw new ApiError(
          409,
          'DUPLICATE_MEMBERSHIP',
          st === 'revoked'
            ? `"${existingUser.fullName}" (${normalizedEmail}) has a revoked membership in this hospital. Use "Link Existing User" or reactivate their membership.`
            : `"${existingUser.fullName}" (${normalizedEmail}) already has a membership in this hospital.`
        );
      }
      throw new ApiError(
        409,
        'USER_EXISTS_OTHER_HOSPITAL',
        `A global account for "${normalizedEmail}" already exists in another hospital. Use "Link Existing User" to add a hospital membership without creating a duplicate account.`
      );
    }

    const ts = nowISO();
    const userId = generateId('usr');
    const user: User = {
      id: userId,
      tenantId: session.tenantId,
      fullName: input.fullName.trim(),
      email: normalizedEmail,
      mobile: input.mobile,
      passwordDemo: input.initialPassword?.trim() || 'demo123',
      designation: input.designation.trim(),
      departmentName: input.departmentName?.trim(),
      isSuperAdmin: false,
      isActive: true,
      passwordResetRequired: Boolean(input.initialPassword?.trim()),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.users.push(user);

    db.memberships.push({
      id: generateId('mem'),
      tenantId: session.tenantId,
      userId,
      hospitalId: input.hospitalId,
      branchId: input.branchId,
      allowedBranchIds: input.allowedBranchIds.length > 0 ? input.allowedBranchIds : [input.branchId],
      roleIds: input.roleIds,
      isActive: true,
      status: 'active',
      departmentName: input.departmentName?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    });

    if (hasDoctorRole(db, session.tenantId, input.roleIds)) {
      assertNoDuplicateDoctorContact(db, session.tenantId, normalizedEmail, input.mobile, userId);
      ensureHrEmployeeForDoctorUser(db, session, user, {
        hospitalId: input.hospitalId,
        branchId: input.branchId,
        department: input.departmentName?.trim() || 'General Medicine',
      });
    }

    recordAudit(db, session, {
      action: 'create',
      resource: 'users',
      recordId: userId,
      summary: `Created global user "${user.fullName}" (${user.email}) with hospital membership`,
    });
    persistDb(db);
    return user;
  },

  linkExistingUser(
    session: SessionContext,
    input: {
      email: string;
      hospitalId: string;
      branchId: string;
      allowedBranchIds: string[];
      roleIds: string[];
      departmentName?: string;
    }
  ): { user: User; membership: Membership } {
    return this.addHospitalMembership(session, input);
  },

  addHospitalMembership(
    session: SessionContext,
    input: {
      email?: string;
      userId?: string;
      hospitalId: string;
      branchId: string;
      allowedBranchIds: string[];
      roleIds: string[];
      departmentName?: string;
    }
  ): { user: User; membership: Membership } {
    const db = getDb();
    requirePermission(db, session, 'users.create', 'users');

    const normalizedEmail = input.email?.trim().toLowerCase() ?? '';
    const user = input.userId
      ? db.users.find((u) => u.id === input.userId && u.deletedAt === null)
      : db.users.find((u) => u.email.trim().toLowerCase() === normalizedEmail && u.deletedAt === null);

    if (!user) {
      throw new NotFoundError('No active global user found with that email address.');
    }
    if (!user.isActive) {
      throw new ValidationError(
        `User account "${user.email}" is globally deactivated. Reactivate the user or contact Platform Admin first.`
      );
    }
    if (user.isSuperAdmin) {
      throw new ValidationError('Platform Super Admin cannot be linked as hospital staff.');
    }
    if (input.roleIds.length === 0) {
      throw new ValidationError('Select at least one role for this hospital membership.');
    }

    const hosp = db.hospitals.find((h) => h.id === input.hospitalId && h.deletedAt === null);
    if (!hosp) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hosp.tenantId, 'hospitals', hosp.id);

    const branch = db.branches.find((b) => b.id === input.branchId && b.deletedAt === null);
    if (!branch) throw new NotFoundError('Branch not found.');
    assertTenantScope(db, session, branch.tenantId, 'branches', branch.id);
    if (branch.hospitalId !== hosp.id) {
      throw new ValidationError('Selected branch does not belong to the selected hospital.');
    }

    const allowedBranchIds =
      input.allowedBranchIds.length > 0
        ? [...new Set([branch.id, ...input.allowedBranchIds])]
        : [branch.id];
    for (const bid of allowedBranchIds) {
      const ab = db.branches.find((b) => b.id === bid && b.deletedAt === null);
      if (!ab) throw new NotFoundError(`Branch "${bid}" not found.`);
      assertTenantScope(db, session, ab.tenantId, 'branches', ab.id);
    }
    for (const rid of input.roleIds) {
      const role = db.roles.find((r) => r.id === rid && r.deletedAt === null);
      if (!role) throw new NotFoundError(`Role "${rid}" not found.`);
      assertTenantScope(db, session, role.tenantId, 'roles', role.id);
    }

    const existingMem = db.memberships.find(
      (m) =>
        m.userId === user.id &&
        m.tenantId === session.tenantId &&
        m.hospitalId === hosp.id &&
        m.deletedAt === null
    );
    const ts = nowISO();
    let membership: Membership;

    if (existingMem) {
      if (existingMem.status !== 'revoked') {
        throw new ApiError(
          409,
          'DUPLICATE_MEMBERSHIP',
          `"${user.fullName}" (${user.email}) already has a membership in ${hosp.name}. Manage their existing roles and branches instead.`
        );
      }
      // Reactivate previously revoked membership inside same hospital without duplicating rows
      existingMem.branchId = branch.id;
      existingMem.allowedBranchIds = allowedBranchIds;
      existingMem.roleIds = [...new Set(input.roleIds)];
      existingMem.departmentName = input.departmentName?.trim() || existingMem.departmentName;
      existingMem.isActive = true;
      existingMem.status = 'active';
      existingMem.revokedAt = undefined;
      existingMem.revokedReason = undefined;
      existingMem.version += 1;
      existingMem.updatedAt = ts;
      existingMem.updatedBy = session.userId;
      membership = existingMem;
    } else {
      membership = {
        id: generateId('mem'),
        tenantId: session.tenantId,
        userId: user.id,
        hospitalId: hosp.id,
        branchId: branch.id,
        allowedBranchIds,
        roleIds: [...new Set(input.roleIds)],
        isActive: true,
        status: 'active',
        departmentName: input.departmentName?.trim() || user.departmentName,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.memberships.push(membership);
    }

    if (hasDoctorRole(db, session.tenantId, input.roleIds)) {
      ensureHrEmployeeForDoctorUser(db, session, user, {
        hospitalId: hosp.id,
        branchId: branch.id,
        department: input.departmentName?.trim() || user.departmentName || 'General Medicine',
      });
    }

    recordAudit(db, session, {
      action: existingMem ? 'update' : 'create',
      resource: 'memberships',
      recordId: membership.id,
      summary: `Linked existing user "${user.fullName}" (${user.email}) to ${hosp.name}`,
    });
    persistDb(db);
    return { user, membership };
  },

  assignMembershipRoles(session: SessionContext, userId: string, roleIds: string[]): Membership {
    const db = getDb();
    requirePermission(db, session, 'users.update', 'users');
    if (roleIds.length === 0) throw new ValidationError('Assign at least one role.');

    for (const rid of roleIds) {
      const role = db.roles.find((r) => r.id === rid && r.deletedAt === null);
      if (!role) throw new NotFoundError(`Role "${rid}" not found.`);
      assertTenantScope(db, session, role.tenantId, 'roles', role.id);
    }

    const mem = db.memberships.find(
      (m) => m.userId === userId && m.tenantId === session.tenantId && m.deletedAt === null
    );
    if (!mem) throw new NotFoundError('Membership not found in this hospital.');

    const ts = nowISO();
    mem.roleIds = [...new Set(roleIds)];
    mem.version += 1;
    mem.updatedAt = ts;
    mem.updatedBy = session.userId;

    if (hasDoctorRole(db, session.tenantId, mem.roleIds)) {
      const user = db.users.find((u) => u.id === userId && u.deletedAt === null);
      if (user) {
        ensureHrEmployeeForDoctorUser(db, session, user, {
          hospitalId: mem.hospitalId,
          branchId: mem.branchId,
          department: mem.departmentName || user.departmentName || 'General Medicine',
        });
      }
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'memberships',
      recordId: mem.id,
      summary: `Updated role assignments (${mem.roleIds.length}) for user ${userId}`,
    });
    persistDb(db);
    return mem;
  },

  updateMembershipBranches(
    session: SessionContext,
    userId: string,
    branchId: string,
    allowedBranchIds: string[]
  ): Membership {
    const db = getDb();
    requirePermission(db, session, 'users.update', 'users');
    const mem = db.memberships.find(
      (m) => m.userId === userId && m.tenantId === session.tenantId && m.deletedAt === null
    );
    if (!mem) throw new NotFoundError('Membership not found in this hospital.');

    const primary = db.branches.find((b) => b.id === branchId && b.deletedAt === null);
    if (!primary) throw new NotFoundError('Primary branch not found.');
    assertTenantScope(db, session, primary.tenantId, 'branches', primary.id);

    const uniqueBranches = [...new Set([branchId, ...allowedBranchIds])];
    for (const bid of uniqueBranches) {
      const ab = db.branches.find((b) => b.id === bid && b.deletedAt === null);
      if (!ab) throw new NotFoundError(`Branch "${bid}" not found.`);
      assertTenantScope(db, session, ab.tenantId, 'branches', ab.id);
    }

    mem.branchId = branchId;
    mem.hospitalId = primary.hospitalId;
    mem.allowedBranchIds = uniqueBranches;
    mem.version += 1;
    mem.updatedAt = nowISO();
    mem.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'memberships',
      recordId: mem.id,
      summary: `Updated branch access (${uniqueBranches.length} branch(es)) for user ${userId}`,
    });
    persistDb(db);
    return mem;
  },

  setMembershipStatus(session: SessionContext, userId: string, isActive: boolean): Membership {
    const db = getDb();
    requirePermission(db, session, 'users.update', 'users');
    const mem = db.memberships.find(
      (m) => m.userId === userId && m.tenantId === session.tenantId && m.deletedAt === null
    );
    if (!mem) throw new NotFoundError('Membership not found in this hospital.');

    const ts = nowISO();
    mem.isActive = isActive;
    mem.status = isActive ? 'active' : 'inactive';
    if (isActive) {
      mem.revokedAt = undefined;
      mem.revokedReason = undefined;
    }
    mem.version += 1;
    mem.updatedAt = ts;
    mem.updatedBy = session.userId;

    const hrEmp = db.hrEmployees.find(
      (e) => e.tenantId === session.tenantId && e.linkedUserId === userId && e.deletedAt === null
    );
    if (hrEmp) {
      if (!isActive && hrEmp.status === 'active') {
        hrEmp.status = 'inactive';
        hrEmp.version += 1;
        hrEmp.updatedAt = ts;
        hrEmp.updatedBy = session.userId;
      } else if (isActive && (hrEmp.status === 'inactive' || hrEmp.status === 'suspended')) {
        hrEmp.status = 'active';
        hrEmp.version += 1;
        hrEmp.updatedAt = ts;
        hrEmp.updatedBy = session.userId;
      }
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'memberships',
      recordId: mem.id,
      summary: `${isActive ? 'Activated' : 'Deactivated'} hospital membership for user ${userId}`,
    });
    persistDb(db);
    return mem;
  },

  revokeMembership(session: SessionContext, userId: string, reason: string): Membership {
    const db = getDb();
    requirePermission(db, session, 'users.update', 'users');
    if (!reason.trim()) {
      throw new ValidationError('Provide a reason for revoking hospital access.');
    }
    const mem = db.memberships.find(
      (m) => m.userId === userId && m.tenantId === session.tenantId && m.deletedAt === null
    );
    if (!mem) throw new NotFoundError('Membership not found in this hospital.');

    const ts = nowISO();
    mem.isActive = false;
    mem.status = 'revoked';
    mem.revokedAt = ts;
    mem.revokedReason = reason.trim();
    mem.version += 1;
    mem.updatedAt = ts;
    mem.updatedBy = session.userId;

    const hrEmp = db.hrEmployees.find(
      (e) => e.tenantId === session.tenantId && e.linkedUserId === userId && e.deletedAt === null
    );
    if (hrEmp && hrEmp.status === 'active') {
      hrEmp.status = 'inactive';
      hrEmp.version += 1;
      hrEmp.updatedAt = ts;
      hrEmp.updatedBy = session.userId;
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'memberships',
      recordId: mem.id,
      summary: `Revoked hospital membership for user ${userId}`,
      reason: reason.trim(),
    });
    persistDb(db);
    return mem;
  },

  resetUserPassword(
    session: SessionContext,
    userId: string,
    newPassword: string,
    requireChangeOnNextLogin = true
  ): { userId: string; resetAt: string } {
    const db = getDb();
    requirePermission(db, session, 'users.update', 'users');
    if (!newPassword || newPassword.length < 6) {
      throw new ValidationError('New password must be at least 6 characters.');
    }

    const mem = db.memberships.find(
      (m) => m.userId === userId && m.tenantId === session.tenantId && m.deletedAt === null
    );
    const user = db.users.find(
      (u) =>
        u.id === userId &&
        u.deletedAt === null &&
        (u.tenantId === session.tenantId || Boolean(mem))
    );
    if (!user) throw new NotFoundError('User not found in this hospital.');

    const ts = nowISO();
    user.passwordDemo = newPassword;
    user.passwordResetRequired = requireChangeOnNextLogin;
    user.lastPasswordResetAt = ts;
    user.version += 1;
    user.updatedAt = ts;
    user.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'users',
      recordId: user.id,
      summary: `Reset password for ${user.fullName} (requireChange=${requireChangeOnNextLogin})`,
    });
    persistDb(db);
    return { userId: user.id, resetAt: ts };
  },

  registerDoctor(
    session: SessionContext,
    input: {
      existingUserId?: string;
      fullName?: string;
      email?: string;
      mobile?: string;
      designation?: string;
      departmentName: string;
      hospitalId?: string;
      branchId: string;
      allowedBranchIds?: string[];
      licenceType?: string;
      licenceNumber?: string;
      licenceExpiryDate?: string;
      basicSalaryPaise?: number;
      revenueSharePercent?: number;
      createHrProfile?: boolean;
    }
  ): { user: User; membership: Membership; hrEmployee?: HrEmployee } {
    const db = getDb();
    requirePermission(db, session, 'users.create', 'users');

    const hospitalId = input.hospitalId || session.hospitalId;
    const hosp = db.hospitals.find((h) => h.id === hospitalId && h.deletedAt === null);
    if (!hosp) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hosp.tenantId, 'hospitals', hosp.id);

    const branch = db.branches.find((b) => b.id === input.branchId && b.deletedAt === null);
    if (!branch) throw new NotFoundError('Branch not found.');
    assertTenantScope(db, session, branch.tenantId, 'branches', branch.id);
    if (branch.hospitalId !== hosp.id) {
      throw new ValidationError('Selected branch does not belong to the selected hospital.');
    }

    const allowedBranchIds =
      input.allowedBranchIds && input.allowedBranchIds.length > 0
        ? [...new Set([branch.id, ...input.allowedBranchIds])]
        : [branch.id];
    for (const bid of allowedBranchIds) {
      const ab = db.branches.find((b) => b.id === bid && b.deletedAt === null);
      if (!ab) throw new NotFoundError(`Branch "${bid}" not found.`);
      assertTenantScope(db, session, ab.tenantId, 'branches', ab.id);
    }

    const deptName = input.departmentName.trim();
    if (!deptName) {
      throw new ValidationError('Doctor department is required.');
    }
    const branchDepts = db.departments.filter(
      (d) =>
        d.tenantId === session.tenantId &&
        d.branchId === branch.id &&
        d.isActive &&
        d.deletedAt === null
    );
    if (
      branchDepts.length > 0 &&
      !branchDepts.some((d) => d.name.toLowerCase() === deptName.toLowerCase())
    ) {
      throw new ValidationError(
        `Department "${deptName}" is not configured for branch "${branch.name}".`
      );
    }
    const canonicalDept =
      branchDepts.find((d) => d.name.toLowerCase() === deptName.toLowerCase())?.name ?? deptName;

    const doctorRoleId = resolveTenantDoctorRoleId(db, session.tenantId);
    const ts = nowISO();

    let user: User;
    let membership: Membership;

    if (input.existingUserId) {
      const found = db.users.find((u) => u.id === input.existingUserId && u.deletedAt === null);
      if (!found) throw new NotFoundError('Existing staff user not found.');
      assertTenantScope(db, session, found.tenantId, 'users', found.id);

      user = found;
      user.departmentName = canonicalDept;
      if (input.designation?.trim()) user.designation = input.designation.trim();
      user.isActive = true;
      user.version += 1;
      user.updatedAt = ts;
      user.updatedBy = session.userId;

      const existingMem = db.memberships.find(
        (m) => m.userId === user.id && m.tenantId === session.tenantId && m.deletedAt === null
      );
      if (existingMem) {
        existingMem.hospitalId = hosp.id;
        existingMem.branchId = existingMem.branchId || branch.id;
        existingMem.allowedBranchIds = [...new Set([...existingMem.allowedBranchIds, ...allowedBranchIds])];
        if (!existingMem.roleIds.includes(doctorRoleId)) {
          existingMem.roleIds = [...existingMem.roleIds, doctorRoleId];
        }
        existingMem.isActive = true;
        existingMem.version += 1;
        existingMem.updatedAt = ts;
        existingMem.updatedBy = session.userId;
        membership = existingMem;
      } else {
        membership = {
          id: generateId('mem'),
          tenantId: session.tenantId,
          userId: user.id,
          hospitalId: hosp.id,
          branchId: branch.id,
          allowedBranchIds,
          roleIds: [doctorRoleId],
          isActive: true,
          createdAt: ts,
          createdBy: session.userId,
          updatedAt: ts,
          updatedBy: session.userId,
          version: 1,
          deletedAt: null,
        };
        db.memberships.push(membership);
      }
    } else {
      const fullName = input.fullName?.trim() ?? '';
      const email = input.email?.trim().toLowerCase() ?? '';
      const mobile = input.mobile?.trim() ?? '';
      const designation = input.designation?.trim() || 'Consultant Doctor';

      if (!fullName || !email) {
        throw new ValidationError('Doctor full name and email are required.');
      }
      if (!/^\d{10}$/.test(mobile)) {
        throw new ValidationError('Mobile number must be exactly 10 digits.');
      }
      assertNoDuplicateDoctorContact(db, session.tenantId, email, mobile);

      const userId = generateId('usr');
      user = {
        id: userId,
        tenantId: session.tenantId,
        fullName,
        email,
        mobile,
        passwordDemo: 'demo123',
        designation,
        departmentName: canonicalDept,
        isSuperAdmin: false,
        isActive: true,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.users.push(user);

      membership = {
        id: generateId('mem'),
        tenantId: session.tenantId,
        userId,
        hospitalId: hosp.id,
        branchId: branch.id,
        allowedBranchIds,
        roleIds: [doctorRoleId],
        isActive: true,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.memberships.push(membership);
    }

    let hrEmployee: HrEmployee | undefined;
    if (input.createHrProfile !== false) {
      hrEmployee = ensureHrEmployeeForDoctorUser(db, session, user, {
        hospitalId: hosp.id,
        branchId: branch.id,
        department: canonicalDept,
        basicSalaryPaise: input.basicSalaryPaise,
        revenueSharePercent: input.revenueSharePercent,
        licenceType: input.licenceType,
        licenceNumber: input.licenceNumber,
        licenceExpiryDate: input.licenceExpiryDate,
      });
    }

    recordAudit(db, session, {
      action: input.existingUserId ? 'update' : 'create',
      resource: 'users',
      recordId: user.id,
      summary: `Registered doctor "${user.fullName}" (${canonicalDept}, ${branch.name})${hrEmployee ? ` linked to ${hrEmployee.employeeCode}` : ''}`,
    });
    persistDb(db);
    return { user, membership, hrEmployee };
  },

  updateUserRoles(session: SessionContext, userId: string, roleIds: string[], isActive: boolean): void {
    const db = getDb();
    requirePermission(db, session, 'users.update', 'users');
    const mem = db.memberships.find(
      (m) => m.userId === userId && m.tenantId === session.tenantId && m.deletedAt === null
    );
    const user = db.users.find(
      (u) =>
        u.id === userId &&
        u.deletedAt === null &&
        (u.tenantId === session.tenantId || Boolean(mem))
    );
    if (!user) throw new NotFoundError('User not found.');
    if (!mem) assertTenantScope(db, session, user.tenantId, 'users', userId);
    if (roleIds.length === 0) throw new ValidationError('At least one role must remain assigned.');

    const ts = nowISO();
    if (mem) {
      mem.roleIds = [...roleIds];
      mem.isActive = isActive;
      mem.status = isActive ? 'active' : 'inactive';
      if (isActive) {
        mem.revokedAt = undefined;
        mem.revokedReason = undefined;
      }
      mem.version += 1;
      mem.updatedAt = ts;
      mem.updatedBy = session.userId;
    }

    // Only flip global user.isActive off when the user has no other active memberships in other hospitals
    if (isActive) {
      user.isActive = true;
      user.version += 1;
      user.updatedAt = ts;
      user.updatedBy = session.userId;
    } else {
      const hasOtherActive = db.memberships.some(
        (m) =>
          m.userId === userId &&
          m.tenantId !== session.tenantId &&
          m.deletedAt === null &&
          m.isActive &&
          m.status !== 'revoked'
      );
      if (!hasOtherActive && user.tenantId === session.tenantId) {
        user.isActive = false;
        user.version += 1;
        user.updatedAt = ts;
        user.updatedBy = session.userId;
      }
    }

    const hrEmp = db.hrEmployees.find(
      (e) => e.tenantId === session.tenantId && e.linkedUserId === userId && e.deletedAt === null
    );
    if (hrEmp) {
      if (!isActive && hrEmp.status === 'active') {
        hrEmp.status = 'inactive';
        hrEmp.version += 1;
        hrEmp.updatedAt = ts;
        hrEmp.updatedBy = session.userId;
      } else if (isActive && (hrEmp.status === 'inactive' || hrEmp.status === 'suspended')) {
        hrEmp.status = 'active';
        hrEmp.version += 1;
        hrEmp.updatedAt = ts;
        hrEmp.updatedBy = session.userId;
      }
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'users',
      recordId: userId,
      summary: `Updated roles & active=${isActive} for ${user.fullName} in tenant ${session.tenantId}`,
    });
    persistDb(db);
  },

  getRoles(session: SessionContext): Role[] {
    const db = getDb();
    requirePermission(db, session, 'roles.view', 'roles');
    return filterTenantRecords(session, db.roles);
  },

  updateRolePermissions(session: SessionContext, roleId: string, permissions: PermissionCode[]): Role {
    const db = getDb();
    requirePermission(db, session, 'roles.update', 'roles');
    const role = db.roles.find((r) => r.id === roleId && r.deletedAt === null);
    if (!role) throw new NotFoundError('Role not found.');
    assertTenantScope(db, session, role.tenantId, 'roles', roleId);

    role.permissions = [...new Set(permissions)];
    role.version += 1;
    role.updatedAt = nowISO();
    role.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'roles',
      recordId: roleId,
      summary: `Updated permission matrix for role "${role.name}" (${role.permissions.length} permissions)`,
    });
    persistDb(db);
    return role;
  },

  getNumberingConfigs(session: SessionContext, branchId?: string): NumberingConfig[] {
    const db = getDb();
    requirePermission(db, session, 'numbering.view', 'numbering');
    return filterTenantRecords(session, db.numberingConfigs).filter((n) =>
      branchId ? n.branchId === branchId : true
    );
  },

  updateNumberingConfig(
    session: SessionContext,
    configId: string,
    patch: { prefix: string; financialYear: string; padding: number }
  ): NumberingConfig {
    const db = getDb();
    requirePermission(db, session, 'numbering.update', 'numbering');
    const cfg = db.numberingConfigs.find((n) => n.id === configId && n.deletedAt === null);
    if (!cfg) throw new NotFoundError('Numbering configuration not found.');
    assertTenantScope(db, session, cfg.tenantId, 'numbering', configId);

    cfg.prefix = patch.prefix.trim().toUpperCase();
    cfg.financialYear = patch.financialYear.trim();
    cfg.padding = Math.min(8, Math.max(3, patch.padding));
    cfg.version += 1;
    cfg.updatedAt = nowISO();
    cfg.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'numbering',
      recordId: configId,
      summary: `Updated ${cfg.entityType} numbering format to ${cfg.prefix}/${cfg.financialYear}`,
    });
    persistDb(db);
    return cfg;
  },

  testAllocateNumber(
    session: SessionContext,
    branchId: string,
    entityType: NumberingEntityType
  ): string {
    const db = getDb();
    requirePermission(db, session, 'numbering.update', 'numbering');
    const allocated = allocateNumber(db, session.tenantId, branchId, entityType, session.userId);
    recordAudit(db, session, {
      action: 'create',
      resource: 'numbering',
      recordId: `${branchId}:${entityType}`,
      summary: `Allocated sequential ${entityType} number: ${allocated}`,
    });
    persistDb(db);
    return allocated;
  },

  getSetupChecklist(session: SessionContext): SetupChecklistItem[] {
    const db = getDb();
    const hospitals = filterTenantRecords(session, db.hospitals);
    const branches = filterTenantRecords(session, db.branches);
    const depts = filterTenantRecords(session, db.departments);
    const beds = filterTenantRecords(session, db.beds);
    const services = filterTenantRecords(session, db.services);
    const numbering = filterTenantRecords(session, db.numberingConfigs);
    const users = filterTenantRecords(session, db.users).filter((u) => !u.isSuperAdmin && u.isActive);

    const hosp = hospitals[0];
    const hasHospitalProfile = Boolean(hosp && hosp.registrationNumber && hosp.gstin);
    const hasLetterhead = Boolean(hosp && hosp.letterhead.headerTitle && hosp.letterhead.registrationLine);
    const hasDoctors = users.filter((u) => u.designation.toLowerCase().includes('dr') || (u.departmentName && u.fullName.startsWith('Dr.'))).length >= 1;

    return [
      {
        key: 'hospital_profile',
        title: 'Hospital Legal & GSTIN Profile',
        description: 'Configure registration number, GSTIN, and registered address.',
        completed: hasHospitalProfile,
        metricLabel: hasHospitalProfile ? hosp.gstin : 'Missing GSTIN / Reg No.',
        route: '/admin/organization',
      },
      {
        key: 'branches',
        title: 'Active Hospital Branches',
        description: 'At least 1 active branch configured with PIN code.',
        completed: branches.filter((b) => b.isActive).length >= 1,
        metricLabel: `${branches.filter((b) => b.isActive).length} active branch(es)`,
        route: '/admin/organization',
      },
      {
        key: 'departments',
        title: 'Clinical & Diagnostic Departments',
        description: 'Configure at least 3 departments across clinical/diagnostic units.',
        completed: depts.length >= 3,
        metricLabel: `${depts.length} departments`,
        route: '/admin/organization',
      },
      {
        key: 'beds',
        title: 'Wards, Rooms & Beds',
        description: 'Set up inpatient wards and beds with daily tariff rates.',
        completed: beds.length >= 4,
        metricLabel: `${beds.length} beds configured`,
        route: '/admin/organization',
      },
      {
        key: 'users_roles',
        title: 'Clinical & Front-Desk Staff Accounts',
        description: 'Activate doctors, reception, and admin staff with RBAC roles.',
        completed: users.length >= 2 && hasDoctors,
        metricLabel: `${users.length} active staff`,
        route: '/admin/users-roles',
      },
      {
        key: 'services',
        title: 'Service Catalogue & Tariff Lists',
        description: 'Publish at least 10 priced services across Cash/TPA/Corporate/PM-JAY.',
        completed: services.length >= 10,
        metricLabel: `${services.length} services`,
        route: '/admin/services',
      },
      {
        key: 'numbering',
        title: 'Gap-Free Document Numbering',
        description: 'Verify UHID, Bill, Receipt, Lab Accession, and IPD series per branch.',
        completed: numbering.length >= 5,
        metricLabel: `${numbering.length} active series`,
        route: '/admin/numbering',
      },
      {
        key: 'letterhead',
        title: 'Hospital Letterhead & Logo',
        description: 'Configure official header, registration line, and upload hospital logo.',
        completed: hasLetterhead && Boolean(hosp?.letterhead.logoDataUrl),
        metricLabel: hosp?.letterhead.logoDataUrl ? 'Logo uploaded' : 'Text header ready (upload logo)',
        route: '/admin/numbering',
      },
    ];
  },
};
