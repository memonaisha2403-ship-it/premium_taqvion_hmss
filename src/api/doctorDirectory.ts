import { ValidationError } from '../types/common';
import type { Membership, SessionContext, User } from '../types/auth';
import type { DoctorSchedule } from '../types/opd';
import type { HrEmployee } from '../types/support';
import type { HmsDatabase } from './store';
import { generateId } from './store';
import { nowISO } from '../utils/format';

export const CANONICAL_TELEMEDICINE_LABEL = 'Telemedicine / Video Consultation';

const TELEMEDICINE_DEPT_ALIASES = new Set([
  'teleconsult',
  'teleconsultation',
  'tele-consult',
  'tele-opd',
  'teleopd',
  'telemedicine',
  'tele medicine',
  'video consult',
  'video consultation',
  'online consultation',
  'telemedicine / video consultation',
]);

export function isTelemedicineDepartment(raw: string | undefined | null): boolean {
  if (!raw) return false;
  const cleaned = raw.trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
  const compact = cleaned.replace(/\s+/g, '');
  return (
    TELEMEDICINE_DEPT_ALIASES.has(cleaned) ||
    TELEMEDICINE_DEPT_ALIASES.has(compact) ||
    compact.includes('teleconsult') ||
    compact.includes('telemedicine')
  );
}

export function normalizeDepartmentLabel(raw: string | undefined | null): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return 'General Medicine';
  return isTelemedicineDepartment(trimmed) ? CANONICAL_TELEMEDICINE_LABEL : trimmed;
}

export interface RegisteredDoctorOption {
  doctorId: string;
  fullName: string;
  email: string;
  mobile: string;
  designation: string;
  departmentName: string;
  hospitalId: string;
  branchId: string;
  allowedBranchIds: string[];
  isUserActive: boolean;
  isHrActive: boolean;
  isActive: boolean;
  hrEmployeeId?: string;
  hrEmployeeCode?: string;
  hrStatus?: HrEmployee['status'];
  hasSchedule: boolean;
  scheduleId?: string;
  scheduleActive: boolean;
  scheduleBranchId?: string;
  scheduleDepartment?: string;
  roomNumber?: string;
}

export function hasDoctorRole(db: HmsDatabase, tenantId: string, roleIds: string[]): boolean {
  return roleIds.some((rid) => {
    const role = db.roles.find((r) => r.id === rid && r.tenantId === tenantId && r.deletedAt === null);
    return role?.code === 'doctor';
  });
}

export function isMembershipUsable(m: Membership | undefined): boolean {
  if (!m || m.deletedAt !== null) return false;
  if (m.status === 'revoked' || m.status === 'inactive') return false;
  return m.isActive;
}

export function resolveDoctorActiveState(
  db: HmsDatabase,
  tenantId: string,
  doctorId: string
): {
  user: User | undefined;
  membership: Membership | undefined;
  hrEmp: HrEmployee | undefined;
  isUserActive: boolean;
  isHrActive: boolean;
  isActive: boolean;
} {
  const membership = db.memberships.find(
    (m) => m.userId === doctorId && m.tenantId === tenantId && m.deletedAt === null
  );
  // Authorize global user via active membership in this tenant (supports multi-hospital doctors)
  const user = db.users.find(
    (u) =>
      u.id === doctorId &&
      u.deletedAt === null &&
      (u.tenantId === tenantId || Boolean(membership))
  );
  const hrEmp = db.hrEmployees.find(
    (e) => e.tenantId === tenantId && e.linkedUserId === doctorId && e.deletedAt === null
  );

  const isUserActive = Boolean(
    user && user.isActive && (!membership ? user.tenantId === tenantId : isMembershipUsable(membership))
  );
  const isHrActive = hrEmp ? hrEmp.status === 'active' : true;
  const isActive = isUserActive && isHrActive;

  return { user, membership, hrEmp, isUserActive, isHrActive, isActive };
}

export function isScheduleConfigValid(sch: DoctorSchedule): boolean {
  return (
    sch.deletedAt === null &&
    sch.isActive &&
    sch.workingDays.length > 0 &&
    sch.sessions.length > 0 &&
    sch.slotLengthMinutes >= 5
  );
}

export function isScheduleBookable(db: HmsDatabase, tenantId: string, sch: DoctorSchedule): boolean {
  if (!isScheduleConfigValid(sch)) return false;
  return resolveDoctorActiveState(db, tenantId, sch.doctorId).isActive;
}

export function buildRegisteredDoctors(
  db: HmsDatabase,
  tenantId: string,
  opts?: { branchId?: string; includeInactive?: boolean }
): RegisteredDoctorOption[] {
  const includeInactive = opts?.includeInactive ?? true;
  const branchId = opts?.branchId;

  // Include both home-tenant users and global users linked via hospital Membership
  const memberUserIds = new Set(
    db.memberships
      .filter((m) => m.tenantId === tenantId && m.deletedAt === null)
      .map((m) => m.userId)
  );
  const tenantUsers = db.users.filter(
    (u) =>
      !u.isSuperAdmin &&
      u.deletedAt === null &&
      (memberUserIds.has(u.id) || u.tenantId === tenantId)
  );

  const results: RegisteredDoctorOption[] = [];

  for (const user of tenantUsers) {
    const membership = db.memberships.find(
      (m) => m.userId === user.id && m.tenantId === tenantId && m.deletedAt === null
    );
    const hasDocRole = membership ? hasDoctorRole(db, tenantId, membership.roleIds) : false;
    const doctorSchedules = db.doctorSchedules.filter(
      (s) => s.tenantId === tenantId && s.doctorId === user.id && s.deletedAt === null
    );
    if (!hasDocRole && doctorSchedules.length === 0) continue;

    const hrEmp = db.hrEmployees.find(
      (e) => e.tenantId === tenantId && e.linkedUserId === user.id && e.deletedAt === null
    );

    const allowedBranchIds = membership?.allowedBranchIds ?? (hrEmp ? [hrEmp.branchId] : []);
    const primaryBranchId = membership?.branchId ?? hrEmp?.branchId ?? doctorSchedules[0]?.branchId ?? '';

    if (branchId && !allowedBranchIds.includes(branchId) && primaryBranchId !== branchId) {
      if (!doctorSchedules.some((s) => s.branchId === branchId)) continue;
    }

    const activeState = resolveDoctorActiveState(db, tenantId, user.id);
    if (!includeInactive && !activeState.isActive) continue;

    const matchedSchedule =
      (branchId ? doctorSchedules.find((s) => s.branchId === branchId) : undefined) ??
      doctorSchedules[0];

    results.push({
      doctorId: user.id,
      fullName: user.fullName,
      email: user.email,
      mobile: user.mobile,
      designation: user.designation,
      departmentName:
        membership?.departmentName ||
        hrEmp?.department ||
        user.departmentName ||
        matchedSchedule?.departmentName ||
        'General Medicine',
      hospitalId: membership?.hospitalId ?? hrEmp?.hospitalId ?? matchedSchedule?.hospitalId ?? '',
      branchId: primaryBranchId,
      allowedBranchIds: allowedBranchIds.length > 0 ? allowedBranchIds : primaryBranchId ? [primaryBranchId] : [],
      isUserActive: activeState.isUserActive,
      isHrActive: activeState.isHrActive,
      isActive: activeState.isActive,
      hrEmployeeId: hrEmp?.id,
      hrEmployeeCode: hrEmp?.employeeCode,
      hrStatus: hrEmp?.status,
      hasSchedule: Boolean(matchedSchedule),
      scheduleId: matchedSchedule?.id,
      scheduleActive: Boolean(matchedSchedule?.isActive),
      scheduleBranchId: matchedSchedule?.branchId,
      scheduleDepartment: matchedSchedule?.departmentName,
      roomNumber: matchedSchedule?.roomNumber,
    });
  }

  return results.sort((a, b) => a.fullName.localeCompare(b.fullName));
}

export function assertNoDuplicateDoctorContact(
  db: HmsDatabase,
  tenantId: string,
  email: string,
  mobile: string,
  excludeUserId?: string,
  allowExistingGlobalUser = false
): void {
  const normEmail = email.trim().toLowerCase();
  const normMobile = mobile.trim();

  if (normEmail) {
    const existingUser = db.users.find(
      (u) => u.deletedAt === null && u.id !== excludeUserId && u.email.trim().toLowerCase() === normEmail
    );
    if (existingUser) {
      const sameTenantMem = db.memberships.find(
        (m) => m.userId === existingUser.id && m.tenantId === tenantId && m.deletedAt === null
      );
      if (sameTenantMem || !allowExistingGlobalUser) {
        throw new ValidationError(
          sameTenantMem
            ? `Duplicate doctor/staff membership: "${normEmail}" is already registered in this hospital.`
            : `Email "${normEmail}" already belongs to an existing TAQVION user in another hospital. Use "Link Existing User" to add them to this hospital.`
        );
      }
    }
  }

  if (
    normEmail &&
    db.hrEmployees.some(
      (e) =>
        e.deletedAt === null &&
        e.tenantId === tenantId &&
        e.linkedUserId !== excludeUserId &&
        e.email.trim().toLowerCase() === normEmail
    )
  ) {
    throw new ValidationError(`Duplicate HR record: an employee with email "${normEmail}" already exists.`);
  }

  if (
    normMobile &&
    db.users.some((u) => {
      if (u.deletedAt !== null || u.id === excludeUserId || u.mobile !== normMobile) return false;
      const mem = db.memberships.find(
        (m) => m.userId === u.id && m.tenantId === tenantId && m.deletedAt === null
      );
      return mem ? hasDoctorRole(db, tenantId, mem.roleIds) : false;
    })
  ) {
    throw new ValidationError(`Duplicate doctor mobile: another doctor in this hospital already uses mobile "${normMobile}".`);
  }
}

export function ensureHrEmployeeForDoctorUser(
  db: HmsDatabase,
  session: SessionContext,
  user: User,
  opts: {
    hospitalId: string;
    branchId: string;
    department: string;
    basicSalaryPaise?: number;
    revenueSharePercent?: number;
    licenceType?: string;
    licenceNumber?: string;
    licenceExpiryDate?: string;
  }
): HrEmployee {
  const existingByLink = db.hrEmployees.find(
    (e) => e.tenantId === session.tenantId && e.linkedUserId === user.id && e.deletedAt === null
  );
  if (existingByLink) {
    return existingByLink;
  }

  const existingByEmail = db.hrEmployees.find(
    (e) =>
      e.tenantId === session.tenantId &&
      e.deletedAt === null &&
      e.email.toLowerCase() === user.email.toLowerCase()
  );
  if (existingByEmail) {
    if (existingByEmail.linkedUserId && existingByEmail.linkedUserId !== user.id) {
      throw new ValidationError(
        `HR employee "${existingByEmail.fullName}" is already linked to another user account.`
      );
    }
    existingByEmail.linkedUserId = user.id;
    existingByEmail.department = opts.department || existingByEmail.department;
    existingByEmail.branchId = opts.branchId || existingByEmail.branchId;
    existingByEmail.version += 1;
    existingByEmail.updatedAt = nowISO();
    existingByEmail.updatedBy = session.userId;
    return existingByEmail;
  }

  const ts = nowISO();
  const seq = db.hrEmployees.filter((e) => e.tenantId === session.tenantId).length + 1;
  const basic = Math.max(0, Math.round(opts.basicSalaryPaise ?? 12000000));
  const emp: HrEmployee = {
    id: generateId('emp'),
    tenantId: session.tenantId,
    hospitalId: opts.hospitalId,
    branchId: opts.branchId,
    employeeCode: `EMP-${String(seq).padStart(4, '0')}`,
    fullName: user.fullName,
    roleTitle: user.designation,
    department: opts.department || user.departmentName || 'General Medicine',
    mobile: user.mobile,
    email: user.email,
    linkedUserId: user.id,
    joiningDate: ts.slice(0, 10),
    basicSalaryPaise: basic,
    hraPaise: Math.round(basic * 0.35),
    allowancesPaise: 300000,
    pfApplicable: true,
    esicApplicable: basic <= 2100000,
    professionalTaxPaise: 20000,
    revenueSharePercent: Math.max(0, Math.min(80, opts.revenueSharePercent ?? 15)),
    licenceType: opts.licenceType?.trim() || 'NMC / State Medical Council',
    licenceNumber: opts.licenceNumber?.trim() || undefined,
    licenceExpiryDate: opts.licenceExpiryDate || undefined,
    graceDays: 15,
    status: user.isActive ? 'active' : 'inactive',
    createdAt: ts,
    createdBy: session.userId,
    updatedAt: ts,
    updatedBy: session.userId,
    version: 1,
    deletedAt: null,
  };
  db.hrEmployees.unshift(emp);
  return emp;
}

export function resolveTenantDoctorRoleId(db: HmsDatabase, tenantId: string): string {
  const role = db.roles.find(
    (r) => r.tenantId === tenantId && r.code === 'doctor' && r.deletedAt === null
  );
  if (!role) {
    throw new ValidationError('Tenant "doctor" role is not configured.');
  }
  return role.id;
}
