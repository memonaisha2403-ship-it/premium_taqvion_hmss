import crypto from 'node:crypto';
import type { HmsDatabase } from '../src/api/store';
import { ROLE_TEMPLATES } from '../src/api/permissions';
import type { Membership, Role, User } from '../src/types/auth';
import type { Branch, HmsModuleKey, Hospital, Tenant } from '../src/types/tenant';

const DEMO_TENANT_IDS = new Set(['ten-arogya', 'ten-surya']);
const GSTIN_REGEX = /^[0-9A-Z]{15}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ProvisionTenantDeps {
  db: HmsDatabase;
  founderUserId: string;
  founderEmail: string;
  hashPasswordScrypt: (password: string) => { salt: string; hash: string };
  saveUserCredentials: (userId: string, email: string, salt: string, hash: string, ts: string) => void;
  idempotencyMap: Record<string, { tenantId: string; hospitalId: string; branchId: string; ownerId: string; createdAt: string }>;
  actorUserId: string;
}

export type ProvisionResult =
  | {
      ok: true;
      status: 200 | 201;
      deduplicated: boolean;
      tenant: Tenant;
      hospital: Hospital;
      branch: Branch;
      owner: {
        id: string;
        fullName: string;
        email: string;
        username: string;
        requirePasswordChange: boolean;
        founderPasswordPreserved: boolean;
      };
    }
  | {
      ok: false;
      status: 400 | 409;
      code: string;
      message: string;
    };

export function provisionTenantAtomic(deps: ProvisionTenantDeps, body: Record<string, unknown>): ProvisionResult {
  const { db, founderUserId, founderEmail, idempotencyMap, actorUserId } = deps;

  const idempotencyKey = String(body.idempotencyKey || '').trim();
  const organizationName = String(body.organizationName || '').trim();
  const legalName = String(body.legalName || organizationName).trim();
  const edition = (body.edition === 'starter' || body.edition === 'enterprise' ? body.edition : 'growth') as Tenant['edition'];
  const subscriptionStatus = (
    body.subscriptionStatus === 'trial' || body.subscriptionStatus === 'suspended'
      ? body.subscriptionStatus
      : 'active'
  ) as Tenant['subscriptionStatus'];

  const hospitalName = String(body.hospitalName || '').trim();
  const hospitalCode = String(body.hospitalCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const registrationNumber = String(body.registrationNumber || '').trim();
  const gstin = String(body.gstin || '').trim().toUpperCase();
  const branchName = String(body.branchName || `${hospitalName} Main`).trim();
  const branchCode = String(body.branchCode || hospitalCode).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const city = String(body.city || '').trim();
  const state = String(body.state || '').trim();
  const pinCode = String(body.pinCode || '').trim();
  const hospitalPhone = String(body.hospitalPhone || '').trim();
  const hospitalEmail = String(body.hospitalEmail || '').trim().toLowerCase();

  const ownerName = String(body.ownerName || '').trim();
  const ownerEmail = String(body.ownerEmail || '').trim().toLowerCase();
  const ownerUsername = String(body.ownerUsername || ownerEmail.split('@')[0] || 'owner').trim().toLowerCase();
  const ownerMobile = String(body.ownerMobile || '').trim();
  const ownerPassword = String(body.ownerPassword || '');
  const requirePasswordChange = body.requirePasswordChange !== false;

  const isLinkingFounder =
    Boolean(founderEmail) && ownerEmail === founderEmail.trim().toLowerCase();

  // Check idempotency FIRST before duplicate checks
  if (idempotencyKey && idempotencyMap[idempotencyKey]) {
    const prev = idempotencyMap[idempotencyKey];
    const tenant = (db.tenants || []).find((t) => t.id === prev.tenantId);
    const hospital = (db.hospitals || []).find((h) => h.id === prev.hospitalId);
    const branch = (db.branches || []).find((b) => b.id === prev.branchId);
    const ownerUser = (db.users || []).find((u) => u.id === prev.ownerId);
    if (tenant && hospital && branch && ownerUser) {
      return {
        ok: true,
        status: 200,
        deduplicated: true,
        tenant,
        hospital,
        branch,
        owner: {
          id: ownerUser.id,
          fullName: ownerUser.fullName,
          email: ownerUser.email,
          username: ownerUser.username || ownerUser.email,
          requirePasswordChange: Boolean(ownerUser.passwordResetRequired),
          founderPasswordPreserved: ownerUser.id === founderUserId,
        },
      };
    }
  }

  // Validation
  if (organizationName.length < 2) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Organisation name is required.' };
  }
  if (hospitalName.length < 2) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Hospital name is required.' };
  }
  if (hospitalCode.length < 2 || hospitalCode.length > 8) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Hospital code must be 2–8 alphanumeric characters.' };
  }
  if (registrationNumber.length < 3) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Hospital registration number is required.' };
  }
  if (!GSTIN_REGEX.test(gstin)) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Valid 15-character GSTIN is required.' };
  }
  if (!EMAIL_REGEX.test(ownerEmail)) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Valid owner email is required.' };
  }
  if (!ownerName || ownerName.length < 2) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Owner name is required.' };
  }
  if (!isLinkingFounder && ownerPassword.length < 8) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Owner password must be at least 8 characters.' };
  }

  // Protect demo accounts from owning real hospital tenants
  const existingOwnerUser = (db.users || []).find(
    (u) => u.deletedAt === null && u.email.trim().toLowerCase() === ownerEmail
  );
  if (
    existingOwnerUser &&
    existingOwnerUser.id !== founderUserId &&
    (existingOwnerUser.isDemoAccount || DEMO_TENANT_IDS.has(existingOwnerUser.tenantId))
  ) {
    return {
      ok: false,
      status: 409,
      code: 'OWNER_IS_DEMO',
      message: `Email "${ownerEmail}" belongs to a demo account and cannot own a real hospital tenant.`,
    };
  }

  // Duplicate organization name / hospital code / registration number check
  const dupOrg = (db.tenants || []).some(
    (t) => t.deletedAt === null && t.name.trim().toLowerCase() === organizationName.toLowerCase()
  );
  if (dupOrg) {
    return { ok: false, status: 409, code: 'DUPLICATE_TENANT', message: `Organisation "${organizationName}" already exists.` };
  }
  const dupCode = (db.hospitals || []).some(
    (h) => h.deletedAt === null && h.code.trim().toUpperCase() === hospitalCode
  );
  if (dupCode) {
    return { ok: false, status: 409, code: 'DUPLICATE_HOSPITAL_CODE', message: `Hospital code "${hospitalCode}" is already registered.` };
  }
  const dupReg = (db.hospitals || []).some(
    (h) => h.deletedAt === null && h.registrationNumber.trim().toLowerCase() === registrationNumber.toLowerCase()
  );
  if (dupReg) {
    return { ok: false, status: 409, code: 'DUPLICATE_REG', message: `Registration number "${registrationNumber}" is already registered.` };
  }

  const ts = new Date().toISOString();
  const shortId = crypto.randomUUID().slice(0, 8);
  const tenantId = `ten-${hospitalCode.toLowerCase()}-${shortId}`;
  const hospitalId = `hosp-${hospitalCode.toLowerCase()}-${shortId}`;
  const branchId = `br-${branchCode.toLowerCase()}-${shortId}`;

  const rawModules = (body.modules && typeof body.modules === 'object' ? body.modules : {}) as Record<string, unknown>;
  const modules: Record<HmsModuleKey, boolean> = {
    opd: rawModules.opd !== false,
    emr: rawModules.emr !== false,
    lab: rawModules.lab !== false,
    pharmacy: rawModules.pharmacy !== false,
    store: Boolean(rawModules.store),
    billing: rawModules.billing !== false,
    insurance: rawModules.insurance !== false,
    ipd: rawModules.ipd !== false,
    er_icu_ot: Boolean(rawModules.er_icu_ot),
    support: Boolean(rawModules.support),
    portal: rawModules.portal !== false,
    ai_assistant: Boolean(rawModules.ai_assistant),
  };

  const tenant: Tenant = {
    id: tenantId,
    tenantId,
    name: organizationName,
    legalName,
    edition,
    subscriptionStatus,
    primaryContactName: ownerName,
    primaryContactEmail: ownerEmail,
    primaryContactMobile: ownerMobile || hospitalPhone,
    modules,
    createdAt: ts,
    createdBy: actorUserId,
    updatedAt: ts,
    updatedBy: actorUserId,
    version: 1,
    deletedAt: null,
  };

  const hospital: Hospital = {
    id: hospitalId,
    tenantId,
    name: hospitalName,
    code: hospitalCode,
    registrationNumber,
    gstin,
    phone: hospitalPhone,
    email: hospitalEmail || ownerEmail,
    address: {
      line1: branchName,
      city,
      state,
      pinCode,
    },
    letterhead: {
      headerTitle: hospitalName,
      headerSubtitle: legalName,
      registrationLine: `Reg. No: ${registrationNumber} | GSTIN: ${gstin} | Helpline: ${hospitalPhone}`,
      footerLine: `${branchName}, ${city}, ${state} ${pinCode}`,
      primaryColor: '#020B2D',
    },
    createdAt: ts,
    createdBy: actorUserId,
    updatedAt: ts,
    updatedBy: actorUserId,
    version: 1,
    deletedAt: null,
  };

  const branch: Branch = {
    id: branchId,
    tenantId,
    hospitalId,
    name: branchName,
    code: branchCode,
    phone: hospitalPhone,
    email: hospitalEmail || ownerEmail,
    address: {
      line1: branchName,
      city,
      state,
      pinCode,
    },
    isMain: true,
    isActive: true,
    createdAt: ts,
    createdBy: actorUserId,
    updatedAt: ts,
    updatedBy: actorUserId,
    version: 1,
    deletedAt: null,
  };

  // Clone standard role templates strictly scoped to the new tenant (zero demo records)
  const newRoles: Role[] = Object.values(ROLE_TEMPLATES)
    .filter((tpl) => tpl.code !== 'super_admin')
    .map((tpl) => ({
      id: `role-${hospitalCode.toLowerCase()}-${tpl.code}-${shortId}`,
      tenantId,
      code: tpl.code,
      name: tpl.name,
      description: tpl.description,
      isSystem: true,
      permissions: [...tpl.permissions],
      createdAt: ts,
      createdBy: actorUserId,
      updatedAt: ts,
      updatedBy: actorUserId,
      version: 1,
      deletedAt: null,
    }));

  const ownerRole = newRoles.find((r) => r.code === 'hospital_owner')!;
  let ownerUser: User;
  let founderPasswordPreserved = false;

  if (isLinkingFounder) {
    const existingFounder = (db.users || []).find(
      (u) => u.id === founderUserId || u.email.trim().toLowerCase() === founderEmail.trim().toLowerCase()
    );
    if (!existingFounder) {
      return { ok: false, status: 400, code: 'FOUNDER_MISSING', message: 'Founder account not found on server.' };
    }
    ownerUser = existingFounder;
    founderPasswordPreserved = true;
  } else if (existingOwnerUser) {
    ownerUser = existingOwnerUser;
    const { salt, hash } = deps.hashPasswordScrypt(ownerPassword);
    deps.saveUserCredentials(ownerUser.id, ownerEmail, salt, hash, ts);
    ownerUser.passwordDemo = '__SERVER_MANAGED__';
    ownerUser.passwordResetRequired = requirePasswordChange;
    ownerUser.updatedAt = ts;
    ownerUser.version = (ownerUser.version || 1) + 1;
  } else {
    const ownerUserId = `usr-owner-${hospitalCode.toLowerCase()}-${shortId}`;
    ownerUser = {
      id: ownerUserId,
      tenantId,
      fullName: ownerName,
      email: ownerEmail,
      username: ownerUsername,
      mobile: ownerMobile || hospitalPhone,
      designation: 'Hospital Owner',
      passwordDemo: '__SERVER_MANAGED__',
      isSuperAdmin: false,
      isDemoAccount: false,
      isActive: true,
      passwordResetRequired: requirePasswordChange,
      createdAt: ts,
      createdBy: actorUserId,
      updatedAt: ts,
      updatedBy: actorUserId,
      version: 1,
      deletedAt: null,
    };
    const { salt, hash } = deps.hashPasswordScrypt(ownerPassword);
    deps.saveUserCredentials(ownerUser.id, ownerEmail, salt, hash, ts);
    db.users.push(ownerUser);
  }

  const membership: Membership = {
    id: `mem-${hospitalCode.toLowerCase()}-${shortId}`,
    tenantId,
    userId: ownerUser.id,
    hospitalId,
    branchId,
    allowedBranchIds: [branchId],
    roleIds: [ownerRole.id],
    status: 'active',
    isActive: true,
    createdAt: ts,
    createdBy: actorUserId,
    updatedAt: ts,
    updatedBy: actorUserId,
    version: 1,
    deletedAt: null,
  };

  db.tenants.push(tenant);
  db.hospitals.push(hospital);
  db.branches.push(branch);
  db.roles.push(...newRoles);
  db.memberships.push(membership);

  if (idempotencyKey) {
    idempotencyMap[idempotencyKey] = {
      tenantId,
      hospitalId,
      branchId,
      ownerId: ownerUser.id,
      createdAt: ts,
    };
  }

  return {
    ok: true,
    status: 201,
    deduplicated: false,
    tenant,
    hospital,
    branch,
    owner: {
      id: ownerUser.id,
      fullName: ownerUser.fullName,
      email: ownerUser.email,
      username: ownerUser.username || ownerUsername,
      requirePasswordChange: founderPasswordPreserved ? false : requirePasswordChange,
      founderPasswordPreserved,
    },
  };
}
