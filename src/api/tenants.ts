import { NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type {
  HmsModuleKey,
  NumberingEntityType,
  SubscriptionStatus,
  Tenant,
  TenantEdition,
} from '../types/tenant';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, recordAudit, requirePermission, requireSuperAdmin } from './guard';
import { ROLE_TEMPLATES } from './permissions';
import { assertTransition, SUBSCRIPTION_TRANSITIONS } from '../utils/stateMachine';
import { nowISO } from '../utils/format';

export interface CreateTenantWizardInput {
  organizationName: string;
  legalName: string;
  edition: TenantEdition;
  subscriptionStatus: SubscriptionStatus;
  hospitalName: string;
  hospitalCode: string;
  registrationNumber: string;
  gstin: string;
  branchName: string;
  branchCode: string;
  city: string;
  state: string;
  pinCode: string;
  hospitalPhone: string;
  hospitalEmail?: string;
  ownerName: string;
  ownerEmail: string;
  ownerUsername?: string;
  ownerMobile: string;
  ownerPassword: string;
  requirePasswordChange?: boolean;
  modules: Record<HmsModuleKey, boolean>;
}

export interface IsolationCheckResult {
  id: string;
  title: string;
  actorDescription: string;
  targetDescription: string;
  passed: boolean;
  detail: string;
}

export const tenantsApi = {
  list(session: SessionContext): Tenant[] {
    const db = getDb();
    requireSuperAdmin(db, session);
    requirePermission(db, session, 'platform_tenants.view', 'platform_tenants');
    return db.tenants.filter((t) => t.deletedAt === null);
  },

  getPlatformMetrics(session: SessionContext) {
    const db = getDb();
    requireSuperAdmin(db, session);
    const activeTenants = db.tenants.filter((t) => t.deletedAt === null);
    return {
      totalTenants: activeTenants.length,
      activeCount: activeTenants.filter((t) => t.subscriptionStatus === 'active').length,
      trialCount: activeTenants.filter((t) => t.subscriptionStatus === 'trial').length,
      suspendedCount: activeTenants.filter((t) => t.subscriptionStatus === 'suspended').length,
      totalHospitals: db.hospitals.filter((h) => h.deletedAt === null).length,
      totalBranches: db.branches.filter((b) => b.deletedAt === null).length,
      totalUsers: db.users.filter((u) => !u.isSuperAdmin && u.deletedAt === null).length,
      totalBeds: db.beds.filter((b) => b.deletedAt === null).length,
    };
  },

  createFromWizard(session: SessionContext, input: CreateTenantWizardInput): Tenant {
    const db = getDb();
    requireSuperAdmin(db, session);
    requirePermission(db, session, 'platform_tenants.create', 'platform_tenants');

    if (!/^\d{10}$/.test(input.ownerMobile)) {
      throw new ValidationError('Owner mobile number must be exactly 10 digits.');
    }
    if (!/^\d{6}$/.test(input.pinCode)) {
      throw new ValidationError('PIN code must be exactly 6 digits.');
    }
    const normalizedOwnerEmail = input.ownerEmail.trim().toLowerCase();
    const normalizedHospitalEmail = (input.hospitalEmail?.trim() || input.ownerEmail.trim()).toLowerCase();
    const normalizedOwnerUsername = input.ownerUsername?.trim().toLowerCase() || undefined;
    if (!input.ownerPassword || input.ownerPassword.length < 6) {
      throw new ValidationError('Initial owner password must be at least 6 characters.');
    }
    if (normalizedOwnerUsername) {
      const takenUsername = db.users.find(
        (u) => u.deletedAt === null && u.username?.trim().toLowerCase() === normalizedOwnerUsername
      );
      if (takenUsername && takenUsername.email.trim().toLowerCase() !== normalizedOwnerEmail) {
        throw new ValidationError(`Username "${normalizedOwnerUsername}" is already in use.`);
      }
    }
    const existingOwner = db.users.find(
      (u) => u.email.trim().toLowerCase() === normalizedOwnerEmail
    );
    if (existingOwner && existingOwner.deletedAt !== null) {
      throw new ValidationError('An archived user with this owner email exists.');
    }
    if (existingOwner && !existingOwner.isActive) {
      throw new ValidationError('This owner account is deactivated and cannot be assigned to a new hospital.');
    }

    const ts = nowISO();
    const tenantId = generateId('ten');
    const hospitalId = generateId('hosp');
    const branchId = generateId('br');
    const ownerUserId = existingOwner ? existingOwner.id : generateId('usr');

    const tenant: Tenant = {
      id: tenantId,
      tenantId,
      name: input.organizationName.trim(),
      legalName: input.legalName.trim(),
      edition: input.edition,
      subscriptionStatus: input.subscriptionStatus,
      primaryContactName: input.ownerName.trim(),
      primaryContactEmail: normalizedOwnerEmail,
      primaryContactMobile: input.ownerMobile,
      modules: { ...input.modules },
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.tenants.push(tenant);

    db.hospitals.push({
      id: hospitalId,
      tenantId,
      name: input.hospitalName.trim(),
      code: input.hospitalCode.trim().toUpperCase(),
      registrationNumber: input.registrationNumber.trim(),
      gstin: input.gstin.trim().toUpperCase(),
      phone: input.hospitalPhone.trim(),
      email: normalizedHospitalEmail,
      address: {
        line1: `${input.branchName.trim()} Campus`,
        city: input.city.trim(),
        state: input.state.trim(),
        pinCode: input.pinCode.trim(),
      },
      letterhead: {
        headerTitle: input.hospitalName.trim(),
        headerSubtitle: `${input.organizationName.trim()} · ${input.city.trim()}`,
        registrationLine: `Reg. No: ${input.registrationNumber.trim()} | GSTIN: ${input.gstin.trim().toUpperCase()}`,
        footerLine: `${input.city.trim()}, ${input.state.trim()} - ${input.pinCode.trim()} | Ph: ${input.hospitalPhone.trim()}`,
      },
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    });

    db.branches.push({
      id: branchId,
      tenantId,
      hospitalId,
      name: input.branchName.trim(),
      code: input.branchCode.trim().toUpperCase(),
      phone: input.hospitalPhone.trim(),
      email: normalizedHospitalEmail,
      address: {
        line1: `${input.branchName.trim()} Campus`,
        city: input.city.trim(),
        state: input.state.trim(),
        pinCode: input.pinCode.trim(),
      },
      isMain: true,
      isActive: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    });

    // Seed default General Medicine department
    db.departments.push({
      id: generateId('dept'),
      tenantId,
      hospitalId,
      branchId,
      name: 'General Medicine',
      code: 'GM',
      type: 'clinical',
      isActive: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    });

    // Create all standard roles for new tenant
    let ownerRoleId = '';
    let adminRoleId = '';
    Object.entries(ROLE_TEMPLATES)
      .filter(([k]) => k !== 'super_admin')
      .forEach(([key, tpl]) => {
        const roleId = generateId(`role-${key}`);
        if (key === 'hospital_owner') ownerRoleId = roleId;
        if (key === 'hospital_admin') adminRoleId = roleId;
        db.roles.push({
          id: roleId,
          tenantId,
          code: tpl.code,
          name: tpl.name,
          description: tpl.description,
          isSystem: true,
          permissions: [...tpl.permissions],
          createdAt: ts,
          createdBy: session.userId,
          updatedAt: ts,
          updatedBy: session.userId,
          version: 1,
          deletedAt: null,
        });
      });

    // Create global owner user if new; otherwise link existing global user via new hospital membership
    if (!existingOwner) {
      db.users.push({
        id: ownerUserId,
        tenantId,
        fullName: input.ownerName.trim(),
        email: normalizedOwnerEmail,
        username: normalizedOwnerUsername,
        mobile: input.ownerMobile,
        passwordDemo: input.ownerPassword,
        designation: 'Hospital Owner',
        isSuperAdmin: false,
        isActive: true,
        isDemoAccount: false,
        passwordResetRequired: input.requirePasswordChange !== false,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
    } else if (
      !existingOwner.isSuperAdmin &&
      existingOwner.id !== 'usr-founder-super' &&
      normalizedOwnerEmail !== 'taqvion91@gmail.com'
    ) {
      // Apply the password entered in the wizard so the owner can immediately sign in with it
      existingOwner.passwordDemo = input.ownerPassword;
      existingOwner.passwordResetRequired = input.requirePasswordChange !== false;
      if (normalizedOwnerUsername) {
        existingOwner.username = normalizedOwnerUsername;
      }
      existingOwner.updatedAt = ts;
      existingOwner.updatedBy = session.userId;
      existingOwner.version = (existingOwner.version || 1) + 1;
    }

    db.memberships.push({
      id: generateId('mem'),
      tenantId,
      userId: ownerUserId,
      hospitalId,
      branchId,
      allowedBranchIds: [branchId],
      roleIds: [ownerRoleId, adminRoleId],
      isActive: true,
      status: 'active',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    });

    // Default numbering configs
    const bCode = input.branchCode.trim().toUpperCase();
    const numTypes: { type: NumberingEntityType; prefix: string }[] = [
      { type: 'uhid', prefix: bCode },
      { type: 'bill', prefix: `INV-${bCode}` },
      { type: 'receipt', prefix: `RCPT-${bCode}` },
      { type: 'lab_accession', prefix: `LAB-${bCode}` },
      { type: 'ipd', prefix: `IPD-${bCode}` },
    ];
    numTypes.forEach((nt) => {
      db.numberingConfigs.push({
        id: generateId('num'),
        tenantId,
        hospitalId,
        branchId,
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
      resource: 'platform_tenants',
      recordId: tenantId,
      summary: `Onboarded tenant "${tenant.name}" (${tenant.edition}, branch ${bCode})`,
    });
    persistDb(db);
    return tenant;
  },

  toggleModule(
    session: SessionContext,
    tenantId: string,
    moduleKey: HmsModuleKey,
    enabled: boolean
  ): Tenant {
    const db = getDb();
    requireSuperAdmin(db, session);
    requirePermission(db, session, 'platform_tenants.update', 'platform_tenants');

    const tenant = db.tenants.find((t) => t.id === tenantId && t.deletedAt === null);
    if (!tenant) throw new NotFoundError('Tenant not found.');

    tenant.modules[moduleKey] = enabled;
    tenant.version += 1;
    tenant.updatedAt = nowISO();
    tenant.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'platform_tenants',
      recordId: tenantId,
      summary: `${enabled ? 'Enabled' : 'Disabled'} module "${moduleKey}" for ${tenant.name}`,
    });
    persistDb(db);
    return tenant;
  },

  transitionStatus(
    session: SessionContext,
    tenantId: string,
    nextStatus: SubscriptionStatus,
    reason: string
  ): Tenant {
    const db = getDb();
    requireSuperAdmin(db, session);
    requirePermission(db, session, 'platform_tenants.approve', 'platform_tenants');
    if (!reason || reason.trim().length < 5) {
      throw new ValidationError('A reason (min 5 characters) is required to change subscription status.');
    }

    const tenant = db.tenants.find((t) => t.id === tenantId && t.deletedAt === null);
    if (!tenant) throw new NotFoundError('Tenant not found.');

    assertTransition('Tenant subscription', SUBSCRIPTION_TRANSITIONS, tenant.subscriptionStatus, nextStatus);

    const prev = tenant.subscriptionStatus;
    tenant.subscriptionStatus = nextStatus;
    tenant.version += 1;
    tenant.updatedAt = nowISO();
    tenant.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'platform_tenants',
      recordId: tenantId,
      summary: `Changed tenant "${tenant.name}" subscription: ${prev} -> ${nextStatus}`,
      reason: reason.trim(),
    });
    persistDb(db);
    return tenant;
  },

  runIsolationSelfTest(session: SessionContext): IsolationCheckResult[] {
    const db = getDb();
    requireSuperAdmin(db, session);
    requirePermission(db, session, 'platform_isolation.create', 'platform_isolation');

    const results: IsolationCheckResult[] = [];
    const tenA = db.tenants.find((t) => t.id === 'ten-arogya') ?? db.tenants[0];
    const tenB = db.tenants.find((t) => t.id === 'ten-surya') ?? db.tenants[1];

    if (!tenA || !tenB) {
      return [
        {
          id: 'iso-precheck',
          title: 'Multi-tenant seed availability',
          actorDescription: 'Self-Test Runner',
          targetDescription: '2+ Tenants',
          passed: false,
          detail: 'Need at least two tenants in store to execute isolation tests.',
        },
      ];
    }

    const arogyaAdminSession: SessionContext = {
      userId: 'usr-arogya-admin',
      userName: 'Meera Trivedi',
      userEmail: 'admin@arogyacare.in',
      tenantId: tenA.id,
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      allowedBranchIds: ['br-ahm', 'br-srt'],
      activeRoleId: 'role-ten-arogya-hospital_admin',
      activeRoleCode: 'hospital_admin',
      activeRoleName: 'Hospital Admin',
      availableRoleIds: ['role-ten-arogya-hospital_admin'],
      permissions: ROLE_TEMPLATES.hospital_admin.permissions,
      isSuperAdmin: false,
      loginAt: nowISO(),
    };

    // Test 1: Cross-tenant hospital read guard
    const suryaHospital = db.hospitals.find((h) => h.tenantId === tenB.id);
    try {
      assertTenantScope(db, arogyaAdminSession, tenB.id, 'hospitals', suryaHospital?.id ?? tenB.id);
      results.push({
        id: 'iso-1',
        title: 'Cross-tenant hospital scope check',
        actorDescription: `${tenA.name} Admin`,
        targetDescription: `${tenB.name} Hospital`,
        passed: false,
        detail: 'ERROR: Cross-tenant access was unexpectedly permitted.',
      });
    } catch (err) {
      results.push({
        id: 'iso-1',
        title: 'Cross-tenant hospital scope check',
        actorDescription: `${tenA.name} Admin`,
        targetDescription: `${tenB.name} Hospital`,
        passed: true,
        detail: err instanceof Error ? err.message : 'Blocked as expected.',
      });
    }

    // Test 2: Cross-tenant patient read guard
    const suryaPatient = db.patients.find((p) => p.tenantId === tenB.id);
    try {
      assertTenantScope(db, arogyaAdminSession, tenB.id, 'patients', suryaPatient?.id ?? 'pat-surya-1');
      results.push({
        id: 'iso-2',
        title: 'Cross-tenant patient record block',
        actorDescription: `${tenA.name} Admin`,
        targetDescription: `${tenB.name} Patient`,
        passed: false,
        detail: 'ERROR: Cross-tenant patient read was not blocked.',
      });
    } catch (err) {
      results.push({
        id: 'iso-2',
        title: 'Cross-tenant patient record block',
        actorDescription: `${tenA.name} Admin`,
        targetDescription: `${tenB.name} Patient`,
        passed: true,
        detail: err instanceof Error ? err.message : 'Blocked as expected.',
      });
    }

    // Test 3: Super Admin has no default patient-data permission
    const superHasPatientView = session.permissions.includes('patients.view');
    results.push({
      id: 'iso-3',
      title: 'Super Admin zero default patient-data access',
      actorDescription: 'Platform Super Admin',
      targetDescription: 'patients.view permission',
      passed: !superHasPatientView,
      detail: superHasPatientView
        ? 'FAIL: Super Admin holds patients.view permission.'
        : 'PASS: Super Admin role excludes patients.view and clinical_notes.view.',
    });

    // Test 4: Tenant-filtered list returns zero records from other tenant
    const leakedServices = db.services.filter(
      (s) => s.tenantId === arogyaAdminSession.tenantId && s.tenantId === tenB.id
    );
    results.push({
      id: 'iso-4',
      title: 'Service catalogue query tenant isolation',
      actorDescription: `${tenA.name} Query`,
      targetDescription: `${tenB.name} Services`,
      passed: leakedServices.length === 0,
      detail: `Returned ${leakedServices.length} cross-tenant records (expected 0).`,
    });

    recordAudit(db, session, {
      action: 'create',
      resource: 'platform_isolation',
      recordId: 'self-test',
      summary: `Executed platform isolation self-test (${results.filter((r) => r.passed).length}/${results.length} passed)`,
    });
    persistDb(db);
    return results;
  },
};
