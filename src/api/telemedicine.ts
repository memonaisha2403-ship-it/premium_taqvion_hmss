import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { LanguageCode, SessionContext } from '../types/auth';
import type { BillingDocument, PaymentMode, PaymentRecord } from '../types/billing';
import type { Appointment, Charge, DayOfWeek } from '../types/opd';
import type { PrescriptionItem } from '../types/emr';
import type { Patient } from '../types/patient';
import type { DrugScheduleClass } from '../types/pharmacy';
import type {
  TeleconsultChatMessage,
  TeleconsultNotification,
  TeleconsultPolicyConfig,
  TeleconsultReportSummary,
  TeleconsultSchedule,
  TeleconsultSession,
  TeleconsultSharedFile,
  TeleconsultStatus,
} from '../types/telemedicine';
import { allocateNumber, generateId, getDb, persistDb, type HmsDatabase } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { CANONICAL_TELEMEDICINE_LABEL, isMembershipUsable, isTelemedicineDepartment, normalizeDepartmentLabel } from './doctorDirectory';
import { emrApi } from './emr';
import { TELECONSULT_TRANSITIONS, assertTransition } from '../utils/stateMachine';
import { nowISO } from '../utils/format';
import { TELEMEDICINE_LEGAL_DISCLAIMER } from './seedStep9b';

const WEEKDAYS: DayOfWeek[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function last10Digits(raw: string | undefined | null): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits.slice(-10);
}

function resolvePortalPatients(db: HmsDatabase, session: SessionContext): Patient[] {
  const directById = db.patients.find(
    (p) =>
      p.tenantId === session.tenantId &&
      p.deletedAt === null &&
      !p.mergedIntoPatientId &&
      p.id === session.userId
  );
  const hasTenantMembership = db.memberships.some(
    (m) => m.userId === session.userId && m.tenantId === session.tenantId && m.deletedAt === null && isMembershipUsable(m)
  );
  const user = !directById
    ? db.users.find(
        (u) =>
          u.id === session.userId &&
          u.deletedAt === null &&
          (u.tenantId === session.tenantId || hasTenantMembership)
      )
    : undefined;
  const userMobile10 = last10Digits(user?.mobile);
  const primary =
    directById ??
    (userMobile10
      ? db.patients.find(
          (p) =>
            p.tenantId === session.tenantId &&
            p.deletedAt === null &&
            !p.mergedIntoPatientId &&
            last10Digits(p.mobile) === userMobile10
        )
      : undefined);
  if (!primary) return [];
  const primaryMobile10 = last10Digits(primary.mobile);
  return db.patients.filter(
    (p) =>
      p.tenantId === session.tenantId &&
      p.deletedAt === null &&
      !p.mergedIntoPatientId &&
      (p.id === primary.id || (Boolean(primaryMobile10) && last10Digits(p.mobile) === primaryMobile10))
  );
}

function resolveDoctorIdentityIds(db: HmsDatabase, tenantId: string, idOrUserId: string): Set<string> {
  const ids = new Set<string>();
  if (!idOrUserId) return ids;
  ids.add(idOrUserId);
  for (const emp of db.hrEmployees) {
    if (emp.tenantId !== tenantId || emp.deletedAt !== null) continue;
    if (emp.linkedUserId === idOrUserId) {
      ids.add(emp.id);
    } else if (emp.id === idOrUserId && emp.linkedUserId) {
      ids.add(emp.linkedUserId);
    }
  }
  return ids;
}

function hasDoctorRoleInTenant(db: HmsDatabase, session: SessionContext, tenantId: string): boolean {
  if (session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident') {
    return true;
  }
  const roleIds = new Set<string>(session.availableRoleIds || []);
  for (const m of db.memberships) {
    if (m.userId === session.userId && m.tenantId === tenantId && isMembershipUsable(m)) {
      for (const rid of m.roleIds) roleIds.add(rid);
    }
  }
  return db.roles.some(
    (r) =>
      r.tenantId === tenantId &&
      r.deletedAt === null &&
      roleIds.has(r.id) &&
      (r.code === 'doctor' || r.code === 'resident')
  );
}

function isAssignedDoctorIdentity(
  db: HmsDatabase,
  session: SessionContext,
  tc: TeleconsultSession,
  apt?: Appointment
): boolean {
  if (!hasDoctorRoleInTenant(db, session, tc.tenantId)) return false;
  const myIds = resolveDoctorIdentityIds(db, tc.tenantId, session.userId);
  if (myIds.has(tc.doctorId)) return true;
  if (apt?.doctorId && myIds.has(apt.doctorId)) return true;
  return false;
}

function findTeleconsultByIdOrAppointment(db: HmsDatabase, idOrApptId: string): TeleconsultSession | undefined {
  return db.teleconsultSessions.find(
    (t) => t.deletedAt === null && (t.id === idOrApptId || t.appointmentId === idOrApptId)
  );
}

function hasActiveMinorConsent(db: HmsDatabase, tenantId: string, patient: Patient): boolean {
  if (patient.ageYears >= 18) return true;
  if (!patient.guardianName?.trim()) return false;
  return db.consents.some(
    (c) =>
      c.tenantId === tenantId &&
      c.patientId === patient.id &&
      (c.consentType === 'treatment' || c.consentType === 'data_sharing') &&
      c.status === 'active' &&
      c.deletedAt === null
  );
}

function logTeleconsultAuthDiag(details: {
  appointmentFound: boolean;
  consultationFound: boolean;
  activeRole: string;
  doctorProfileResolved: boolean;
  patientProfileResolved: boolean;
  assignedDoctorMatches: boolean;
  linkedPatientMatches: boolean;
  tenantMatches: boolean;
  allowed: boolean;
  reason: string;
}) {
  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn('[teleconsult-auth]', details);
  }
}

function assertParticipantAccess(
  db: HmsDatabase,
  session: SessionContext,
  tc: TeleconsultSession
): 'doctor' | 'patient' {
  const tenantMatches = session.tenantId === tc.tenantId;
  assertTenantScope(db, session, tc.tenantId, 'telemedicine', tc.id);
  const apt = db.appointments.find((a) => a.id === tc.appointmentId && a.deletedAt === null);

  // Check if authenticated user is the linked patient or authorized guardian
  const isPortalRole = session.activeRoleCode === 'patient_portal';
  if (isPortalRole) {
    const family = resolvePortalPatients(db, session);
    const pat = family.find((f) => f.id === tc.patientId || (apt && f.id === apt.patientId));
    if (!pat) {
      logTeleconsultAuthDiag({
        appointmentFound: Boolean(apt),
        consultationFound: true,
        activeRole: session.activeRoleCode,
        doctorProfileResolved: false,
        patientProfileResolved: family.length > 0,
        assignedDoctorMatches: false,
        linkedPatientMatches: false,
        tenantMatches,
        allowed: false,
        reason: 'patient_mismatch',
      });
      throw new ForbiddenError(
        'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.'
      );
    }
    if (!hasActiveMinorConsent(db, session.tenantId, pat)) {
      logTeleconsultAuthDiag({
        appointmentFound: Boolean(apt),
        consultationFound: true,
        activeRole: session.activeRoleCode,
        doctorProfileResolved: false,
        patientProfileResolved: true,
        assignedDoctorMatches: false,
        linkedPatientMatches: true,
        tenantMatches,
        allowed: false,
        reason: 'minor_guardian_consent_missing',
      });
      throw new ForbiddenError(
        'Active guardian consent is required before joining this minor patient consultation. Please contact hospital reception.'
      );
    }
    return 'patient';
  }

  // Check if authenticated user is the assigned doctor (resolving multi-role doctors & HR staff ID links)
  const hasDocRole = hasDoctorRoleInTenant(db, session, tc.tenantId);
  const doctorMatches = isAssignedDoctorIdentity(db, session, tc, apt);
  if (doctorMatches) {
    return 'doctor';
  }

  logTeleconsultAuthDiag({
    appointmentFound: Boolean(apt),
    consultationFound: true,
    activeRole: session.activeRoleCode,
    doctorProfileResolved: hasDocRole,
    patientProfileResolved: false,
    assignedDoctorMatches: false,
    linkedPatientMatches: false,
    tenantMatches,
    allowed: false,
    reason: hasDocRole ? 'assigned_doctor_mismatch' : 'non_participant_role',
  });
  throw new ForbiddenError(
    'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.'
  );
}

function getOrEnsureTenantPolicy(db: HmsDatabase, session: SessionContext): TeleconsultPolicyConfig {
  let pol = db.teleconsultPolicies.find((p) => p.tenantId === session.tenantId && p.deletedAt === null);
  if (!pol) {
    const ts = nowISO();
    pol = {
      id: generateId('telpol'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      recordingAllowedByTenant: false,
      allowFirstConsultRoutine: true,
      maxFollowUpGapDays: 90,
      restrictedDrugClasses: ['X_Narcotic', 'H1'],
      requirePreVisitPayment: true,
      legalDisclaimer: TELEMEDICINE_LEGAL_DISCLAIMER,
      rules: [],
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.teleconsultPolicies.push(pol);
  }
  return pol;
}

function canAccessBranch(session: SessionContext, branchId: string): boolean {
  if (
    session.isSuperAdmin ||
    session.activeRoleCode === 'hospital_admin' ||
    session.activeRoleCode === 'hospital_owner' ||
    session.activeRoleCode === 'patient_portal'
  ) {
    return true;
  }
  return session.allowedBranchIds.includes(branchId);
}

function getTeleconsultRoleCodes(db: HmsDatabase, tenantId: string, roleIds: string[]): ('doctor' | 'resident')[] {
  const codes = new Set<'doctor' | 'resident'>();
  for (const rid of roleIds) {
    const role = db.roles.find((r) => r.id === rid && r.tenantId === tenantId && r.deletedAt === null);
    if (role?.code === 'doctor' || role?.code === 'resident') {
      codes.add(role.code);
    }
  }
  return [...codes];
}

function resolveEligibleTeleconsultDoctor(db: HmsDatabase, tenantId: string, doctorId: string) {
  const membership = db.memberships.find(
    (m) => m.userId === doctorId && m.tenantId === tenantId && m.deletedAt === null
  );
  const user = db.users.find(
    (u) =>
      u.id === doctorId &&
      u.deletedAt === null &&
      (u.tenantId === tenantId || Boolean(membership))
  );
  const hrEmp = db.hrEmployees.find(
    (e) => e.tenantId === tenantId && e.linkedUserId === doctorId && e.deletedAt === null
  );
  const roleCodes = membership ? getTeleconsultRoleCodes(db, tenantId, membership.roleIds) : [];
  const isUserActive = Boolean(user && user.isActive && isMembershipUsable(membership));
  const isHrActive = hrEmp ? hrEmp.status === 'active' : true;
  const isActive = isUserActive && isHrActive && roleCodes.length > 0;
  return { user, membership, hrEmp, roleCodes, isUserActive, isHrActive, isActive };
}

function validateScheduleInput(input: {
  workingDays: DayOfWeek[];
  sessions: { label: string; startTime: string; endTime: string }[];
  slotLengthMinutes: number;
  maxSlotsPerSession: number;
  feePaise: number;
}): {
  workingDays: DayOfWeek[];
  sessions: { label: string; startTime: string; endTime: string }[];
  slotLengthMinutes: number;
  maxSlotsPerSession: number;
  feePaise: number;
} {
  const dedupDays = [...new Set(input.workingDays.filter((d) => WEEKDAYS.includes(d)))];
  if (dedupDays.length === 0) {
    throw new ValidationError('Select at least one working day for video consultations.');
  }
  if (!Array.isArray(input.sessions) || input.sessions.length === 0) {
    throw new ValidationError('Add at least one video consultation timing session.');
  }
  const normalizedSessions = input.sessions.map((s, idx) => {
    const label = s.label.trim() || `Video Session ${idx + 1}`;
    if (!TIME_RE.test(s.startTime) || !TIME_RE.test(s.endTime)) {
      throw new ValidationError(`Session "${label}" must use valid HH:mm start and end times.`);
    }
    if (parseMinutes(s.startTime) >= parseMinutes(s.endTime)) {
      throw new ValidationError(`Session "${label}" start time must be earlier than end time.`);
    }
    return { label, startTime: s.startTime, endTime: s.endTime };
  });
  const slotLengthMinutes = Math.round(Number(input.slotLengthMinutes));
  if (!Number.isFinite(slotLengthMinutes) || slotLengthMinutes < 5 || slotLengthMinutes > 240) {
    throw new ValidationError('Slot duration must be between 5 and 240 minutes.');
  }
  const maxSlotsPerSession = Math.round(Number(input.maxSlotsPerSession));
  if (!Number.isFinite(maxSlotsPerSession) || maxSlotsPerSession < 1 || maxSlotsPerSession > 200) {
    throw new ValidationError('Maximum bookings per session must be between 1 and 200.');
  }
  const feePaise = Math.round(Number(input.feePaise));
  if (!Number.isFinite(feePaise) || feePaise < 0) {
    throw new ValidationError('Consultation fee cannot be negative.');
  }
  return {
    workingDays: dedupDays,
    sessions: normalizedSessions,
    slotLengthMinutes,
    maxSlotsPerSession,
    feePaise,
  };
}

function assertScheduleManager(
  db: HmsDatabase,
  session: SessionContext,
  targetDoctorId: string,
  targetBranchId?: string
): boolean {
  const canApprove = hasPermission(session, 'telemedicine.approve');
  if (!canApprove) {
    if (session.activeRoleCode !== 'doctor' || targetDoctorId !== session.userId) {
      requirePermission(db, session, 'telemedicine.approve', 'telemedicine');
    }
  }
  if (targetBranchId && !canAccessBranch(session, targetBranchId)) {
    throw new ForbiddenError('You do not have permission to manage teleconsultation schedules for this branch.');
  }
  return canApprove;
}

export interface TeleconsultSlotOption {
  time: string;
  available: boolean;
  sessionLabel: string;
}

export interface EligibleTeleconsultDoctor {
  doctorId: string;
  fullName: string;
  email: string;
  mobile: string;
  designation: string;
  departmentName: string;
  hospitalId: string;
  hospitalName: string;
  branchId: string;
  branchName: string;
  allowedBranchIds: string[];
  allowedBranches: { id: string; name: string; hospitalId: string; hospitalName: string }[];
  roleCodes: ('doctor' | 'resident')[];
  roleLabel: string;
  isActive: boolean;
  hasSchedule: boolean;
  scheduleId?: string;
  scheduleActive?: boolean;
  scheduledBranchIds: string[];
  canonicalServiceLabel: string;
  ineligibilityReasons?: string[];
}

export interface TeleconsultScheduleLocation {
  hospitalName: string;
  branchName: string;
  isDoctorActive: boolean;
  roleLabel: string;
}

/**
 * Minimal patient-safe doctor projection shared by Reception and Patient Portal.
 * Never exposes Google Meet URLs, organizer emails, credentials, emails, mobiles, or internal notes.
 */
export interface HospitalTeleconsultDoctor {
  doctorId: string;
  doctorName: string;
  designation: string;
  departmentName: string;
  hospitalId: string;
  hospitalName: string;
  branchId: string;
  branchName: string;
  feePaise: number;
  slotLengthMinutes: number;
  workingDays: DayOfWeek[];
  scheduleId: string;
  available: boolean;
}

function hasStaffDirectoryInDb(db: HmsDatabase, tenantId: string): boolean {
  // Server-sanitized patient snapshots intentionally contain only the patient's own user/membership/role.
  // Full staff/test databases always include doctor or resident role definitions.
  return db.roles.some(
    (r) =>
      r.tenantId === tenantId &&
      r.deletedAt === null &&
      (r.code === 'doctor' || r.code === 'resident')
  );
}

function isScheduleDoctorEligibleForView(
  db: HmsDatabase,
  session: SessionContext,
  sch: TeleconsultSchedule
): boolean {
  if (!sch.isActive || sch.deletedAt !== null) return false;
  if (session.activeRoleCode === 'patient_portal' && !hasStaffDirectoryInDb(db, session.tenantId)) {
    // Trust server-pre-filtered active schedules from filterDbForPatientSession()
    return true;
  }
  return resolveEligibleTeleconsultDoctor(db, session.tenantId, sch.doctorId).isActive;
}

export const telemedicineApi = {
  /**
   * Shared hospital-wise teleconsult doctor availability service for Reception & Patient Portal.
   * Uses identical eligibility rules and returns strictly minimal patient-safe fields.
   */
  getHospitalTeleconsultDoctors(
    session: SessionContext,
    options?: { hospitalId?: string; branchId?: string; department?: string }
  ): HospitalTeleconsultDoctor[] {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');

    const targetHospitalId = (options?.hospitalId || '').trim() || session.hospitalId;
    if (!targetHospitalId) return [];

    // Strict tenant & hospital isolation: reject cross-tenant or unauthorized hospital requests
    const hospital = db.hospitals.find(
      (h) => h.id === targetHospitalId && h.tenantId === session.tenantId && h.deletedAt === null
    );
    if (!hospital) {
      throw new ForbiddenError('You are not authorized to view doctors for this hospital.');
    }
    if (session.activeRoleCode === 'patient_portal' && options?.hospitalId && options.hospitalId !== session.hospitalId) {
      throw new ForbiddenError('You are not authorized to view doctors for another hospital.');
    }
    if (options?.branchId && !canAccessBranch(session, options.branchId)) {
      throw new ForbiddenError('You do not have access to this branch.');
    }

    const branchMap = new Map(
      db.branches
        .filter((b) => b.tenantId === session.tenantId && b.deletedAt === null && b.isActive)
        .map((b) => [b.id, b])
    );
    const userMap = new Map(
      db.users.filter((u) => u.deletedAt === null && u.isActive).map((u) => [u.id, u])
    );
    const deptFilter = (options?.department || '').trim().toLowerCase();
    const branchFilter = (options?.branchId || '').trim();

    const results: HospitalTeleconsultDoctor[] = [];
    for (const sch of db.teleconsultSchedules) {
      if (sch.deletedAt !== null || !sch.isActive) continue;
      if (sch.tenantId !== session.tenantId) continue;
      const branch = branchMap.get(sch.branchId);
      const resolvedHospitalId = sch.hospitalId || branch?.hospitalId || '';
      if (resolvedHospitalId !== targetHospitalId) continue;
      if (branchFilter && sch.branchId !== branchFilter) continue;
      if (!canAccessBranch(session, sch.branchId)) continue;
      if (!isScheduleDoctorEligibleForView(db, session, sch)) continue;
      if (deptFilter && (sch.departmentName || '').trim().toLowerCase() !== deptFilter) continue;

      const user = userMap.get(sch.doctorId);
      results.push({
        doctorId: sch.doctorId,
        doctorName: sch.doctorName || user?.fullName || 'Doctor',
        designation: user?.designation || '',
        departmentName: sch.departmentName || 'General Medicine',
        hospitalId: resolvedHospitalId,
        hospitalName: hospital.name,
        branchId: sch.branchId,
        branchName: branch?.name || sch.branchId,
        feePaise: sch.feePaise,
        slotLengthMinutes: sch.slotLengthMinutes,
        workingDays: [...sch.workingDays],
        scheduleId: sch.id,
        available: true,
      });
    }

    return results.sort((a, b) => a.doctorName.localeCompare(b.doctorName));
  },

  getEligibleDoctors(session: SessionContext, branchId?: string): EligibleTeleconsultDoctor[] {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');
    if (branchId && !canAccessBranch(session, branchId)) {
      throw new ForbiddenError('You do not have access to this branch.');
    }

    const tenantBranches = db.branches.filter(
      (b) => b.tenantId === session.tenantId && b.deletedAt === null && b.isActive
    );
    const tenantHospitals = db.hospitals.filter(
      (h) => h.tenantId === session.tenantId && h.deletedAt === null
    );
    const branchMap = new Map(tenantBranches.map((b) => [b.id, b]));
    const hospitalMap = new Map(tenantHospitals.map((h) => [h.id, h]));

    const memberIds = new Set(
      db.memberships
        .filter((m) => m.tenantId === session.tenantId && m.deletedAt === null && isMembershipUsable(m))
        .map((m) => m.userId)
    );

    const results: EligibleTeleconsultDoctor[] = [];
    for (const userId of memberIds) {
      const resolved = resolveEligibleTeleconsultDoctor(db, session.tenantId, userId);
      if (!resolved.isActive || !resolved.user || !resolved.membership) continue;
      const { user, membership, hrEmp, roleCodes } = resolved;

      const allowedIds = [...new Set([...(membership.allowedBranchIds || []), membership.branchId].filter(Boolean))].filter(
        (id) => branchMap.has(id)
      );
      if (allowedIds.length === 0) continue;

      if (branchId && !allowedIds.includes(branchId)) continue;
      if (!branchId && !allowedIds.some((id) => canAccessBranch(session, id))) continue;

      const scopedBranchIds = allowedIds.filter((id) => canAccessBranch(session, id));
      const primaryBranchId =
        (branchId && scopedBranchIds.includes(branchId) ? branchId : undefined) ??
        (scopedBranchIds.includes(membership.branchId) ? membership.branchId : scopedBranchIds[0]);
      const primaryBranch = branchMap.get(primaryBranchId);
      const primaryHospitalId = primaryBranch?.hospitalId ?? membership.hospitalId;
      const primaryHospital = hospitalMap.get(primaryHospitalId);

      const doctorSchedules = db.teleconsultSchedules.filter(
        (s) => s.tenantId === session.tenantId && s.doctorId === user.id && s.deletedAt === null
      );
      const matchedSchedule = branchId
        ? doctorSchedules.find((s) => s.branchId === branchId)
        : doctorSchedules.find((s) => s.branchId === primaryBranchId) ?? doctorSchedules[0];

      const roleLabel = roleCodes.includes('doctor') ? 'Doctor' : 'Resident Doctor';

      const rawDept =
        membership.departmentName || hrEmp?.department || user.departmentName || 'General Medicine';
      const ineligibilityReasons: string[] = [];
      if (!matchedSchedule) {
        ineligibilityReasons.push('No video consultation schedule configured yet.');
      } else if (!matchedSchedule.isActive) {
        ineligibilityReasons.push('Video consultation schedule is currently paused.');
      }

      results.push({
        doctorId: user.id,
        fullName: user.fullName,
        email: user.email,
        mobile: user.mobile,
        designation: user.designation,
        departmentName: normalizeDepartmentLabel(rawDept),
        hospitalId: primaryHospitalId,
        hospitalName: primaryHospital?.name ?? primaryHospitalId,
        branchId: primaryBranchId,
        branchName: primaryBranch?.name ?? primaryBranchId,
        allowedBranchIds: scopedBranchIds,
        allowedBranches: scopedBranchIds.map((id) => {
          const b = branchMap.get(id)!;
          const h = hospitalMap.get(b.hospitalId);
          return {
            id: b.id,
            name: b.name,
            hospitalId: b.hospitalId,
            hospitalName: h?.name ?? b.hospitalId,
          };
        }),
        roleCodes,
        roleLabel,
        isActive: true,
        hasSchedule: Boolean(matchedSchedule),
        scheduleId: matchedSchedule?.id,
        scheduleActive: matchedSchedule?.isActive,
        scheduledBranchIds: doctorSchedules.map((s) => s.branchId),
        canonicalServiceLabel: isTelemedicineDepartment(rawDept)
          ? CANONICAL_TELEMEDICINE_LABEL
          : CANONICAL_TELEMEDICINE_LABEL,
        ineligibilityReasons: ineligibilityReasons.length > 0 ? ineligibilityReasons : undefined,
      });
    }

    return results.sort((a, b) => a.fullName.localeCompare(b.fullName));
  },

  getWorkspaceData(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');

    const isPortalRole = session.activeRoleCode === 'patient_portal';
    const hasStaffDir = hasStaffDirectoryInDb(db, session.tenantId);

    // Strict tenant isolation (even when Super Admin is scoped to a hospital) + branch/hospital isolation
    const allSchedules = db.teleconsultSchedules
      .filter((s) => {
        if (s.deletedAt !== null || s.tenantId !== session.tenantId) return false;
        if (!canAccessBranch(session, s.branchId)) return false;
        if (isPortalRole && session.hospitalId && s.hospitalId && s.hospitalId !== session.hospitalId) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.doctorName.localeCompare(b.doctorName) || a.branchId.localeCompare(b.branchId));

    const branchMap = new Map(
      db.branches.filter((b) => b.tenantId === session.tenantId && b.deletedAt === null).map((b) => [b.id, b])
    );
    const hospitalMap = new Map(
      db.hospitals.filter((h) => h.tenantId === session.tenantId && h.deletedAt === null).map((h) => [h.id, h])
    );

    const scheduleLocations: Record<string, TeleconsultScheduleLocation> = {};
    const schedules: TeleconsultSchedule[] = [];

    for (const s of allSchedules) {
      const branch = branchMap.get(s.branchId);
      const hospital = hospitalMap.get(s.hospitalId || branch?.hospitalId || '');
      if (isPortalRole && !hasStaffDir) {
        const activeForPortal = Boolean(s.isActive);
        scheduleLocations[s.id] = {
          hospitalName: hospital?.name ?? s.hospitalId,
          branchName: branch?.name ?? s.branchId,
          isDoctorActive: activeForPortal,
          roleLabel: 'Doctor',
        };
        if (activeForPortal) schedules.push(s);
        continue;
      }

      const resolved = resolveEligibleTeleconsultDoctor(db, session.tenantId, s.doctorId);
      scheduleLocations[s.id] = {
        hospitalName: hospital?.name ?? s.hospitalId,
        branchName: branch?.name ?? s.branchId,
        isDoctorActive: resolved.isActive,
        roleLabel: resolved.roleCodes.includes('doctor')
          ? 'Doctor'
          : resolved.roleCodes.includes('resident')
          ? 'Resident Doctor'
          : 'Staff',
      };
      if (s.isActive && resolved.isActive) {
        schedules.push(s);
      }
    }

    let sessions = db.teleconsultSessions
      .filter((s) => s.deletedAt === null && s.tenantId === session.tenantId && canAccessBranch(session, s.branchId))
      .sort((a, b) => `${b.scheduledDate} ${b.slotTime}`.localeCompare(`${a.scheduledDate} ${a.slotTime}`));

    if (isPortalRole) {
      const familyIds = new Set(resolvePortalPatients(db, session).map((p) => p.id));
      sessions = sessions.filter((s) => familyIds.has(s.patientId));
    }

    const policy = getOrEnsureTenantPolicy(db, session);
    const notifications = db.teleconsultNotifications
      .filter((n) => n.deletedAt === null && n.tenantId === session.tenantId)
      .filter((n) =>
        isPortalRole
          ? resolvePortalPatients(db, session).some((p) => p.id === n.recipientPatientId)
          : true
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const reports = isPortalRole
      ? {
          totalSessions: sessions.length,
          bookedCount: sessions.filter((r) => r.status === 'booked').length,
          waitingCount: sessions.filter((r) => r.status === 'patient_waiting').length,
          inConsultationCount: sessions.filter((r) => r.status === 'in_consultation').length,
          completedCount: sessions.filter((r) => r.status === 'completed').length,
          noShowCount: 0,
          cancelledCount: sessions.filter((r) => r.status === 'cancelled').length,
          technicalFailureCount: 0,
          noShowRatePercent: 0,
          avgDurationMinutes: 0,
          collectedRevenuePaise: 0,
        }
      : telemedicineApi.getTelemedicineReports(session);

    return {
      schedules,
      allSchedules: isPortalRole ? schedules : allSchedules,
      scheduleLocations,
      sessions,
      policy,
      notifications,
      reports,
    };
  },

  getAvailableSlots(
    session: SessionContext,
    doctorId: string,
    date: string,
    branchId?: string
  ): TeleconsultSlotOption[] {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];

    const isPortalRole = session.activeRoleCode === 'patient_portal';
    const activeSchedules = db.teleconsultSchedules.filter(
      (s) =>
        s.tenantId === session.tenantId &&
        s.doctorId === doctorId &&
        s.isActive &&
        s.deletedAt === null &&
        canAccessBranch(session, s.branchId) &&
        (!isPortalRole || !session.hospitalId || !s.hospitalId || s.hospitalId === session.hospitalId)
    );
    const sch =
      (branchId ? activeSchedules.find((s) => s.branchId === branchId) : undefined) ??
      activeSchedules.find((s) => s.branchId === session.branchId) ??
      activeSchedules[0];
    if (!sch) return [];

    if (!isScheduleDoctorEligibleForView(db, session, sch)) return [];

    const d = new Date(`${date}T12:00:00Z`);
    if (Number.isNaN(d.getTime())) return [];
    const dayName = WEEKDAYS[d.getUTCDay()];
    if (!sch.workingDays.includes(dayName)) return [];

    const onLeave = db.doctorLeaves.some(
      (l) =>
        l.tenantId === session.tenantId &&
        l.date === date &&
        (l.doctorId === doctorId || l.kind === 'holiday') &&
        l.deletedAt === null
    );
    if (onLeave) return [];

    const takenTimes = new Set(
      db.teleconsultSessions
        .filter(
          (t) =>
            t.tenantId === session.tenantId &&
            t.doctorId === doctorId &&
            t.scheduledDate === date &&
            t.status !== 'cancelled' &&
            t.deletedAt === null
        )
        .map((t) => t.slotTime)
    );

    const out: TeleconsultSlotOption[] = [];
    for (const sess of sch.sessions) {
      let cur = parseMinutes(sess.startTime);
      const end = parseMinutes(sess.endTime);
      let count = 0;
      while (cur + sch.slotLengthMinutes <= end && count < sch.maxSlotsPerSession) {
        const hhmm = formatMinutes(cur);
        out.push({
          time: hhmm,
          available: !takenTimes.has(hhmm),
          sessionLabel: sess.label,
        });
        cur += sch.slotLengthMinutes;
        count += 1;
      }
    }
    return out;
  },

  upsertSchedule(
    session: SessionContext,
    input: {
      scheduleId?: string;
      doctorId: string;
      hospitalId?: string;
      branchId?: string;
      departmentName?: string;
      workingDays: DayOfWeek[];
      sessions: { label: string; startTime: string; endTime: string }[];
      slotLengthMinutes: number;
      maxSlotsPerSession: number;
      feePaise: number;
      isActive: boolean;
    }
  ): TeleconsultSchedule {
    const db = getDb();
    const validated = validateScheduleInput(input);
    const ts = nowISO();

    if (input.scheduleId) {
      const sch = db.teleconsultSchedules.find((s) => s.id === input.scheduleId && s.deletedAt === null);
      if (!sch) throw new NotFoundError('Teleconsultation schedule not found.');
      assertTenantScope(db, session, sch.tenantId, 'telemedicine', sch.id);
      assertScheduleManager(db, session, sch.doctorId, sch.branchId);

      const nextBranchId = input.branchId?.trim() || sch.branchId;
      if (nextBranchId !== sch.branchId) {
        const branch = db.branches.find(
          (b) => b.id === nextBranchId && b.tenantId === session.tenantId && b.deletedAt === null && b.isActive
        );
        if (!branch) throw new NotFoundError('Selected branch not found in current hospital tenant.');
        if (!canAccessBranch(session, branch.id)) {
          throw new ForbiddenError('You do not have access to the selected branch.');
        }
        const dup = db.teleconsultSchedules.find(
          (s) =>
            s.id !== sch.id &&
            s.tenantId === session.tenantId &&
            s.branchId === branch.id &&
            s.doctorId === sch.doctorId &&
            s.deletedAt === null
        );
        if (dup) {
          throw new ValidationError(`${sch.doctorName} already has a teleconsultation schedule in ${branch.name}.`);
        }
        sch.branchId = branch.id;
        sch.hospitalId = branch.hospitalId;
      }

      const prevActive = sch.isActive;
      Object.assign(sch, {
        departmentName: input.departmentName?.trim() || sch.departmentName,
        workingDays: validated.workingDays,
        sessions: validated.sessions,
        slotLengthMinutes: validated.slotLengthMinutes,
        maxSlotsPerSession: validated.maxSlotsPerSession,
        feePaise: validated.feePaise,
        isActive: Boolean(input.isActive),
        updatedAt: ts,
        updatedBy: session.userId,
        version: sch.version + 1,
      });

      const statusNote =
        prevActive !== sch.isActive ? ` · Status: ${sch.isActive ? 'Active' : 'Paused'}` : '';
      recordAudit(db, session, {
        action: 'update',
        resource: 'telemedicine',
        recordId: sch.id,
        branchIdOverride: sch.branchId,
        hospitalIdOverride: sch.hospitalId,
        summary: `Updated teleconsultation schedule for ${sch.doctorName} (Fee: ₹${(sch.feePaise / 100).toFixed(0)}, ${sch.workingDays.join('/')})${statusNote}`,
      });
      persistDb(db);
      return sch;
    }

    // Creating a new teleconsultation schedule linked to an existing active Doctor / Resident Doctor
    assertScheduleManager(db, session, input.doctorId, input.branchId);
    const resolved = resolveEligibleTeleconsultDoctor(db, session.tenantId, input.doctorId);
    if (!resolved.user) {
      throw new NotFoundError('Doctor not found in current hospital tenant.');
    }
    if (!resolved.membership || resolved.roleCodes.length === 0) {
      throw new ValidationError(
        `"${resolved.user.fullName}" does not hold an active Doctor or Resident Doctor role in this tenant.`
      );
    }
    if (!resolved.isActive) {
      throw new ValidationError(`"${resolved.user.fullName}" is inactive and cannot be scheduled for teleconsultation.`);
    }

    const { user: doc, membership: docMem, hrEmp } = resolved;
    const targetBranchId = input.branchId?.trim() || docMem.branchId || session.branchId;
    const branch = db.branches.find(
      (b) => b.id === targetBranchId && b.tenantId === session.tenantId && b.deletedAt === null && b.isActive
    );
    if (!branch) {
      throw new NotFoundError('Selected branch not found in current hospital tenant.');
    }
    if (!canAccessBranch(session, branch.id)) {
      throw new ForbiddenError('You do not have permission to create a schedule in this branch.');
    }
    const allowedBranches = new Set([...(docMem.allowedBranchIds || []), docMem.branchId].filter(Boolean));
    if (allowedBranches.size > 0 && !allowedBranches.has(branch.id)) {
      throw new ValidationError(`"${doc.fullName}" is not assigned to branch "${branch.name}".`);
    }

    const existingDup = db.teleconsultSchedules.find(
      (s) =>
        s.tenantId === session.tenantId &&
        s.branchId === branch.id &&
        s.doctorId === doc.id &&
        s.deletedAt === null
    );
    if (existingDup) {
      throw new ValidationError(
        `${doc.fullName} already has a teleconsultation schedule in ${branch.name} (${existingDup.isActive ? 'Active' : 'Paused'}). Edit or reactivate it instead.`
      );
    }

    const deptName =
      input.departmentName?.trim() ||
      docMem.departmentName ||
      hrEmp?.department ||
      doc.departmentName ||
      'General Medicine';
    const matchingTeleSrv =
      db.services.find(
        (s) =>
          s.tenantId === session.tenantId &&
          s.deletedAt === null &&
          s.isActive &&
          s.code.toUpperCase().includes('TELE') &&
          s.departmentName.toLowerCase() === deptName.toLowerCase()
      ) ??
      db.services.find(
        (s) =>
          s.tenantId === session.tenantId &&
          s.deletedAt === null &&
          s.isActive &&
          s.code.toUpperCase().includes('TELE')
      );

    const sch: TeleconsultSchedule = {
      id: generateId('telsch'),
      tenantId: session.tenantId,
      hospitalId: branch.hospitalId,
      branchId: branch.id,
      doctorId: doc.id,
      doctorName: doc.fullName,
      departmentName: deptName,
      workingDays: validated.workingDays,
      sessions: validated.sessions,
      slotLengthMinutes: validated.slotLengthMinutes,
      maxSlotsPerSession: validated.maxSlotsPerSession,
      teleconsultServiceId: matchingTeleSrv?.id ?? `srv-${session.tenantId}-tele-1`,
      feePaise: validated.feePaise,
      isActive: Boolean(input.isActive),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.teleconsultSchedules.push(sch);
    recordAudit(db, session, {
      action: 'create',
      resource: 'telemedicine',
      recordId: sch.id,
      branchIdOverride: sch.branchId,
      hospitalIdOverride: sch.hospitalId,
      summary: `Created teleconsultation schedule for ${doc.fullName} (${deptName}, ${branch.name}, Fee: ₹${(sch.feePaise / 100).toFixed(0)}, ${sch.isActive ? 'Active' : 'Paused'})`,
    });
    persistDb(db);
    return sch;
  },

  setScheduleActive(
    session: SessionContext,
    scheduleId: string,
    isActive: boolean,
    reason?: string
  ): TeleconsultSchedule {
    const db = getDb();
    const sch = db.teleconsultSchedules.find((s) => s.id === scheduleId && s.deletedAt === null);
    if (!sch) throw new NotFoundError('Teleconsultation schedule not found.');
    assertTenantScope(db, session, sch.tenantId, 'telemedicine', sch.id);
    assertScheduleManager(db, session, sch.doctorId, sch.branchId);

    if (sch.isActive === isActive) return sch;
    if (isActive) {
      const resolved = resolveEligibleTeleconsultDoctor(db, session.tenantId, sch.doctorId);
      if (!resolved.isActive) {
        throw new ValidationError(
          `Cannot activate schedule: "${sch.doctorName}" is currently inactive or missing Doctor/Resident Doctor role.`
        );
      }
    }

    sch.isActive = isActive;
    sch.updatedAt = nowISO();
    sch.updatedBy = session.userId;
    sch.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: sch.id,
      branchIdOverride: sch.branchId,
      hospitalIdOverride: sch.hospitalId,
      summary: `${isActive ? 'Activated' : 'Paused'} teleconsultation schedule for ${sch.doctorName}`,
      reason: reason?.trim() || undefined,
    });
    persistDb(db);
    return sch;
  },

  deleteSchedule(session: SessionContext, scheduleId: string, reason?: string): void {
    const db = getDb();
    const sch = db.teleconsultSchedules.find((s) => s.id === scheduleId && s.deletedAt === null);
    if (!sch) throw new NotFoundError('Teleconsultation schedule not found.');
    assertTenantScope(db, session, sch.tenantId, 'telemedicine', sch.id);
    assertScheduleManager(db, session, sch.doctorId, sch.branchId);

    const activeBookings = db.teleconsultSessions.filter(
      (t) =>
        t.tenantId === session.tenantId &&
        t.branchId === sch.branchId &&
        t.doctorId === sch.doctorId &&
        t.deletedAt === null &&
        (t.status === 'booked' || t.status === 'patient_waiting' || t.status === 'in_consultation')
    );
    if (activeBookings.length > 0) {
      throw new ValidationError(
        `Cannot delete schedule: ${activeBookings.length} active or upcoming teleconsultation booking(s) exist for ${sch.doctorName}. Pause the schedule instead or close those sessions first.`
      );
    }

    const ts = nowISO();
    sch.isActive = false;
    sch.deletedAt = ts;
    sch.updatedAt = ts;
    sch.updatedBy = session.userId;
    sch.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: sch.id,
      branchIdOverride: sch.branchId,
      hospitalIdOverride: sch.hospitalId,
      summary: `Deleted teleconsultation schedule for ${sch.doctorName} (${sch.departmentName})`,
      reason: reason?.trim() || undefined,
    });
    persistDb(db);
  },

  updatePolicySettings(
    session: SessionContext,
    patch: Partial<
      Pick<
        TeleconsultPolicyConfig,
        | 'recordingAllowedByTenant'
        | 'allowFirstConsultRoutine'
        | 'maxFollowUpGapDays'
        | 'restrictedDrugClasses'
        | 'requirePreVisitPayment'
      >
    >
  ): TeleconsultPolicyConfig {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.approve', 'telemedicine');
    const pol = getOrEnsureTenantPolicy(db, session);
    Object.assign(pol, patch, {
      legalDisclaimer: TELEMEDICINE_LEGAL_DISCLAIMER,
      updatedAt: nowISO(),
      updatedBy: session.userId,
      version: pol.version + 1,
    });
    // Sync rule preview badges (always UNVERIFIED)
    pol.rules = pol.rules.map((r) => {
      if (r.key === 'recording_privacy_gate') {
        return {
          ...r,
          enabled: pol.recordingAllowedByTenant,
          valueText: pol.recordingAllowedByTenant ? 'Allowed (requires patient consent)' : 'Disabled by default',
          isUnverified: true,
        };
      }
      if (r.key === 'first_consult_eligibility') {
        return {
          ...r,
          enabled: pol.allowFirstConsultRoutine,
          valueText: pol.allowFirstConsultRoutine ? 'Routine / Chronic Screening Allowed' : 'Follow-up Only',
          isUnverified: true,
        };
      }
      if (r.key === 'restricted_drug_classes') {
        return {
          ...r,
          valueText: pol.restrictedDrugClasses.join(', ') || 'None',
          isUnverified: true,
        };
      }
      if (r.key === 'max_followup_gap') {
        return {
          ...r,
          valueText: `${pol.maxFollowUpGapDays} days`,
          isUnverified: true,
        };
      }
      return { ...r, isUnverified: true };
    });

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: pol.id,
      summary: `Updated UNVERIFIED Telemedicine policy (Recording Allowed=${pol.recordingAllowedByTenant}, Restricted=${pol.restrictedDrugClasses.join(',')})`,
    });
    persistDb(db);
    return pol;
  },

  bookTeleconsultation(
    session: SessionContext,
    input: {
      patientId: string;
      doctorId: string;
      scheduledDate: string;
      slotTime: string;
      chiefComplaint: string;
      isFirstConsult?: boolean;
    }
  ): TeleconsultSession {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.create', 'telemedicine');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    if (session.activeRoleCode === 'patient_portal') {
      const family = resolvePortalPatients(db, session);
      if (!family.some((f) => f.id === patient.id)) {
        throw new ForbiddenError('Portal booking is restricted to your own or linked family profiles.');
      }
      if (!hasActiveMinorConsent(db, session.tenantId, patient)) {
        throw new ValidationError('Minor teleconsultation requires active guardian consent.');
      }
    }

    const treatmentRevoked = db.consents.some(
      (c) =>
        c.tenantId === session.tenantId &&
        c.patientId === patient.id &&
        c.consentType === 'treatment' &&
        c.status === 'revoked' &&
        c.deletedAt === null
    );
    const hasTreatment = db.consents.some(
      (c) =>
        c.tenantId === session.tenantId &&
        c.patientId === patient.id &&
        c.consentType === 'treatment' &&
        c.status === 'active' &&
        c.deletedAt === null
    );
    if (treatmentRevoked && !hasTreatment) {
      throw new ValidationError('Teleconsultation booking blocked: Treatment consent is revoked.');
    }

    const activeMatches = db.teleconsultSchedules.filter(
      (s) =>
        s.tenantId === session.tenantId &&
        s.doctorId === input.doctorId &&
        s.isActive &&
        s.deletedAt === null &&
        canAccessBranch(session, s.branchId)
    );
    const sch =
      activeMatches.find((s) => s.branchId === session.branchId) ??
      activeMatches[0];
    if (!sch) throw new NotFoundError('Doctor has no active teleconsultation schedule.');

    const resolvedDoc = resolveEligibleTeleconsultDoctor(db, session.tenantId, input.doctorId);
    if (!resolvedDoc.isActive) {
      throw new ValidationError('Selected doctor is currently inactive and cannot accept teleconsultation bookings.');
    }

    const policy = getOrEnsureTenantPolicy(db, session);
    if (input.isFirstConsult && !policy.allowFirstConsultRoutine) {
      throw new ValidationError(
        'Tenant UNVERIFIED teleconsultation policy currently restricts first-time consultations to in-person visits.'
      );
    }

    const slots = telemedicineApi.getAvailableSlots(session, input.doctorId, input.scheduledDate, sch.branchId);
    const matchSlot = slots.find((sl) => sl.time === input.slotTime);
    if (!matchSlot || !matchSlot.available) {
      throw new ValidationError(`Teleconsultation slot ${input.slotTime} on ${input.scheduledDate} is unavailable or already booked.`);
    }

    const ts = nowISO();
    const teleconsultId = generateId('tele');
    const appointmentId = generateId('apt');
    const sourceRef = `teleconsult:${teleconsultId}:fee`;
    const roomCode = `TELE-${sch.branchId.replace('br-', '').toUpperCase()}-${Math.random()
      .toString(36)
      .slice(2, 7)
      .toUpperCase()}`;

    const srv = db.services.find((s) => s.id === sch.teleconsultServiceId);
    const cashPv = srv
      ? db.priceVersions.find((p) => p.serviceId === srv.id && p.priceList === 'cash' && p.isCurrent)
      : undefined;
    const payerPv = srv
      ? db.priceVersions.find((p) => p.serviceId === srv.id && p.priceList === patient.payerClass && p.isCurrent) ??
        cashPv
      : undefined;
    // Apply service payer-class tariff only when it matches the schedule's configured base fee;
    // otherwise honor the custom fee explicitly set on the doctor's teleconsultation schedule.
    const useServiceTariff = Boolean(payerPv && cashPv && cashPv.amountPaise === sch.feePaise);
    const feePaise = useServiceTariff ? payerPv!.amountPaise : sch.feePaise;

    // 1. Backing Appointment (type = teleconsultation)
    const apt: Appointment = {
      id: appointmentId,
      tenantId: session.tenantId,
      hospitalId: sch.hospitalId,
      branchId: sch.branchId,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      doctorId: sch.doctorId,
      doctorName: sch.doctorName,
      departmentName: sch.departmentName,
      appointmentDate: input.scheduledDate,
      slotTime: input.slotTime,
      source: session.activeRoleCode === 'patient_portal' ? 'portal' : 'reception',
      visitType: input.isFirstConsult ? 'new' : 'follow_up',
      appointmentType: 'teleconsultation',
      status: 'booked',
      chiefComplaint: input.chiefComplaint.trim() || 'Video Teleconsultation',
      bookedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.appointments.unshift(apt);

    // 2. Idempotent single Charge for teleconsultation fee
    let charge = db.charges.find(
      (c) => c.tenantId === session.tenantId && c.sourceRef === sourceRef && c.deletedAt === null
    );
    if (!charge) {
      charge = {
        id: generateId('chg'),
        tenantId: session.tenantId,
        hospitalId: sch.hospitalId,
        branchId: sch.branchId,
        patientId: patient.id,
        appointmentId,
        sourceRef,
        serviceId: srv?.id ?? sch.teleconsultServiceId,
        serviceName: srv?.name ?? `Video Teleconsultation — ${sch.departmentName}`,
        category: 'consultation',
        doctorId: sch.doctorId,
        doctorName: sch.doctorName,
        priceVersionId: useServiceTariff ? payerPv?.id : undefined,
        priceList: patient.payerClass,
        quantity: 1,
        unitPricePaise: feePaise,
        gstPercent: srv?.gstPercent ?? 0,
        totalPaise: feePaise,
        description: `Teleconsultation fee (${input.scheduledDate} ${input.slotTime})`,
        status: feePaise === 0 ? 'waived' : 'billed',
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.charges.unshift(charge);
    }
    apt.chargeId = charge.id;

    // 3. Issue OPD BillingDocument ready for pre-visit collection
    const billNumber = allocateNumber(db, session.tenantId, sch.branchId, 'opd_bill', session.userId);
    const bill: BillingDocument = {
      id: generateId('bdoc'),
      tenantId: session.tenantId,
      hospitalId: sch.hospitalId,
      branchId: sch.branchId,
      billNumber,
      seriesType: 'opd',
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      payerClass: patient.payerClass,
      billedAt: ts,
      dueDate: input.scheduledDate,
      status: feePaise === 0 ? 'paid' : 'issued',
      lines: [
        {
          id: generateId('bl'),
          chargeId: charge.id,
          sourceRef,
          serviceId: charge.serviceId,
          serviceName: charge.serviceName,
          category: 'consultation',
          quantity: 1,
          unitPricePaise: feePaise,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: feePaise,
          gstPaise: 0,
          lineTotalPaise: feePaise,
        },
      ],
      grossPaise: feePaise,
      discountPaise: 0,
      taxablePaise: feePaise,
      gstPaise: 0,
      netPayablePaise: feePaise,
      paidPaise: 0,
      refundedPaise: 0,
      balanceDuePaise: feePaise,
      tpaReceivablePaise: 0,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    charge.billingDocId = bill.id;
    db.billingDocuments.unshift(bill);

    // 4. Create TeleconsultSession (recording OFF by default)
    const tc: TeleconsultSession = {
      id: teleconsultId,
      tenantId: session.tenantId,
      hospitalId: sch.hospitalId,
      branchId: sch.branchId,
      appointmentId,
      appointmentType: 'teleconsultation',
      roomCode,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      patientAgeYears: patient.ageYears,
      patientMobile: patient.mobile,
      doctorId: sch.doctorId,
      doctorName: sch.doctorName,
      departmentName: sch.departmentName,
      scheduledDate: input.scheduledDate,
      slotTime: input.slotTime,
      bookingSource: session.activeRoleCode === 'patient_portal' ? 'portal' : 'reception',
      chiefComplaint: input.chiefComplaint.trim() || 'Video Teleconsultation',
      status: 'booked',
      serviceId: charge.serviceId,
      feePaise,
      chargeId: charge.id,
      billId: bill.id,
      paymentStatus: feePaise === 0 ? 'paid' : 'pending',
      recordingEnabled: false,
      patientRecordingConsent: false,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.teleconsultSessions.unshift(tc);

    // 5. Schedule pre-call reminder notification
    db.teleconsultNotifications.unshift({
      id: generateId('telnotif'),
      tenantId: session.tenantId,
      teleconsultId: tc.id,
      recipientUserId: session.userId,
      recipientPatientId: patient.id,
      kind: 'reminder',
      title: 'Pre-Call Teleconsultation Reminder',
      message: `Video consultation with ${sch.doctorName} booked for ${input.scheduledDate} at ${input.slotTime}. Pre-visit consent and fee check required before joining.`,
      createdForDate: input.scheduledDate,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    });

    recordAudit(db, session, {
      action: 'create',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Booked teleconsultation ${tc.roomCode} for ${patient.fullName} with ${sch.doctorName} (${input.scheduledDate} ${input.slotTime})`,
    });
    persistDb(db);
    return tc;
  },

  collectPreVisitPayment(
    session: SessionContext,
    teleconsultId: string,
    input: { mode: PaymentMode; reference: string }
  ): TeleconsultSession {
    const db = getDb();
    if (!hasPermission(session, 'telemedicine.update') && !hasPermission(session, 'billing.create')) {
      requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    }
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    assertTenantScope(db, session, tc.tenantId, 'telemedicine', tc.id);

    if (session.activeRoleCode === 'patient_portal') {
      const family = resolvePortalPatients(db, session);
      if (!family.some((f) => f.id === tc.patientId)) {
        throw new ForbiddenError('Cannot pay for another patient teleconsultation.');
      }
    }

    if (tc.paymentStatus === 'paid') return tc;

    const bill = tc.billId ? db.billingDocuments.find((b) => b.id === tc.billId) : undefined;
    const ts = nowISO();
    const receiptNumber = allocateNumber(db, session.tenantId, tc.branchId, 'receipt', session.userId);
    const amount = bill?.balanceDuePaise ?? tc.feePaise;

    const rec: PaymentRecord = {
      id: generateId('pay'),
      tenantId: session.tenantId,
      hospitalId: tc.hospitalId,
      branchId: tc.branchId,
      receiptNumber,
      billId: bill?.id ?? tc.id,
      billNumber: bill?.billNumber ?? tc.roomCode,
      patientId: tc.patientId,
      patientName: tc.patientName,
      patientUhid: tc.patientUhid,
      kind: 'bill_payment',
      totalAmountPaise: amount,
      splits: [{ mode: input.mode, amountPaise: amount, referenceNumber: input.reference.trim() || 'TELE-PREPAY' }],
      collectedBy: session.userId,
      collectedByName: session.userName,
      collectedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.paymentRecords.unshift(rec);

    if (bill) {
      bill.paidPaise += amount;
      bill.balanceDuePaise = Math.max(0, bill.netPayablePaise - bill.paidPaise);
      bill.status = bill.balanceDuePaise === 0 ? 'paid' : 'partially_paid';
      bill.updatedAt = ts;
      bill.version += 1;
    }

    tc.paymentId = rec.id;
    tc.paymentStatus = 'paid';
    tc.updatedAt = ts;
    tc.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Collected pre-visit teleconsultation fee (${receiptNumber}, ${input.mode.toUpperCase()}) for ${tc.roomCode}`,
    });
    persistDb(db);
    return tc;
  },

  capturePreConsultConsent(
    session: SessionContext,
    teleconsultId: string,
    input: { language: LanguageCode; accepted: boolean; consentVersion?: string }
  ): TeleconsultSession {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const participant = assertParticipantAccess(db, session, tc);
    if (participant !== 'patient') {
      throw new ForbiddenError('Pre-consult consent must be accepted by the patient or authorized minor guardian.');
    }
    if (!input.accepted) {
      throw new ValidationError('Patient must accept the pre-consultation informed consent before joining.');
    }
    const ts = nowISO();
    const version = input.consentVersion ?? 'v1.0-TELE-2026';
    const statements: Record<LanguageCode, string> = {
      en: 'I consent to a video teleconsultation, understand physical exam limitations, and know to visit ER immediately for acute red-flag symptoms.',
      hi: 'मैं वीडियो टेलीकंसल्टेशन के लिए सहमति देता/देती हूँ और आपातकालीन लक्षणों में तुरंत अस्पताल आने की आवश्यकता को समझता/समझती हूँ।',
      gu: 'હું વિડિયો ટેલિકન્સલ્ટેશન માટે સંમતિ આપું છું અને તાત્કાલિક લક્ષણોમાં તરત હોસ્પિટલ જવાની જરૂરિયાત સમજું છું.',
    };

    tc.preConsultConsent = {
      version,
      language: input.language,
      acceptedAt: ts,
      acceptedByUserId: session.userId,
      acceptedByName: session.userName,
      statement: statements[input.language],
    };
    tc.updatedAt = ts;
    tc.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Captured pre-consult consent (${version}, ${input.language.toUpperCase()}) for ${tc.roomCode}`,
    });
    persistDb(db);
    return tc;
  },

  joinWaitingRoom(session: SessionContext, teleconsultId: string): TeleconsultSession {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const role = assertParticipantAccess(db, session, tc);
    if (role !== 'patient') {
      throw new ForbiddenError('Only the linked patient (or authorized minor guardian) enters the patient waiting room.');
    }

    const policy = getOrEnsureTenantPolicy(db, session);
    if (policy.requirePreVisitPayment && tc.paymentStatus !== 'paid') {
      throw new ValidationError('Pre-visit payment is pending. Please complete fee payment before joining.');
    }
    if (!tc.preConsultConsent) {
      throw new ValidationError('Pre-consult informed consent is required before entering the video waiting room.');
    }

    if (tc.status === 'booked') {
      assertTransition('Teleconsultation', TELECONSULT_TRANSITIONS, tc.status, 'patient_waiting');
      tc.status = 'patient_waiting';
    } else if (tc.status !== 'patient_waiting' && tc.status !== 'in_consultation') {
      throw new ValidationError(`Cannot join waiting room when session status is "${tc.status}".`);
    }

    const ts = nowISO();
    tc.patientJoinedAt = tc.patientJoinedAt ?? ts;
    tc.updatedAt = ts;
    tc.version += 1;

    const apt = db.appointments.find((a) => a.id === tc.appointmentId);
    if (apt && apt.status === 'booked') {
      apt.status = 'arrived';
      apt.arrivedAt = ts;
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Patient joined video waiting room (${tc.roomCode})`,
    });
    persistDb(db);
    return tc;
  },

  sendDoctorReadyAlert(session: SessionContext, teleconsultId: string): TeleconsultNotification {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const role = assertParticipantAccess(db, session, tc);
    if (role !== 'doctor') {
      throw new ForbiddenError('Only the assigned doctor can send a Doctor Ready alert.');
    }
    const ts = nowISO();
    tc.doctorJoinedAt = tc.doctorJoinedAt ?? ts;

    const notif: TeleconsultNotification = {
      id: generateId('telnotif'),
      tenantId: session.tenantId,
      teleconsultId: tc.id,
      recipientUserId: tc.createdBy,
      recipientPatientId: tc.patientId,
      kind: 'doctor_ready',
      title: 'Doctor is Ready in Video Room',
      message: `${tc.doctorName} is ready in video room ${tc.roomCode}. Please complete consent/check-in and join now.`,
      createdForDate: tc.scheduledDate,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.teleconsultNotifications.unshift(notif);

    recordAudit(db, session, {
      action: 'create',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Doctor joined & sent "Doctor is ready" alert for ${tc.roomCode}`,
    });
    persistDb(db);
    return notif;
  },

  confirmPatientIdentityAndStart(
    session: SessionContext,
    teleconsultId: string,
    input: { confirmedName: string; confirmedAgeYears: number; confirmedUhid: string }
  ): TeleconsultSession {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const role = assertParticipantAccess(db, session, tc);
    if (role !== 'doctor') {
      throw new ForbiddenError('Only the assigned doctor can verify patient identity and start the teleconsultation.');
    }

    const policy = getOrEnsureTenantPolicy(db, session);
    if (policy.requirePreVisitPayment && tc.paymentStatus !== 'paid') {
      throw new ValidationError('Pre-visit teleconsultation fee has not been paid yet.');
    }
    if (!tc.preConsultConsent) {
      throw new ValidationError('Patient has not completed the pre-consult informed consent screen.');
    }

    assertTransition('Teleconsultation', TELECONSULT_TRANSITIONS, tc.status, 'in_consultation');

    // Verify identity against patient master
    const nameMatch = input.confirmedName.trim().toLowerCase() === tc.patientName.trim().toLowerCase();
    const ageMatch = Number(input.confirmedAgeYears) === tc.patientAgeYears;
    const uhidMatch = input.confirmedUhid.trim().toLowerCase() === tc.patientUhid.trim().toLowerCase();
    if (!nameMatch || !ageMatch || !uhidMatch) {
      throw new ValidationError(
        `Identity verification failed. Must match registered patient: ${tc.patientName}, Age ${tc.patientAgeYears}, UHID ${tc.patientUhid}.`
      );
    }

    const ts = nowISO();
    tc.identityCheck = {
      confirmedAt: ts,
      confirmedByDoctorId: session.userId,
      confirmedByDoctorName: session.userName,
      confirmedName: input.confirmedName.trim(),
      confirmedAgeYears: Number(input.confirmedAgeYears),
      confirmedUhid: input.confirmedUhid.trim(),
    };
    tc.doctorJoinedAt = tc.doctorJoinedAt ?? ts;
    tc.startedAt = ts;
    tc.status = 'in_consultation';
    tc.updatedAt = ts;
    tc.version += 1;

    const apt = db.appointments.find((a) => a.id === tc.appointmentId);
    if (apt) {
      apt.status = 'in_consultation';
      apt.consultStartedAt = ts;
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Doctor confirmed patient identity (${tc.patientUhid}) and started video teleconsultation ${tc.roomCode}`,
    });
    persistDb(db);
    return tc;
  },

  setPatientRecordingConsent(session: SessionContext, teleconsultId: string, granted: boolean): TeleconsultSession {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const role = assertParticipantAccess(db, session, tc);
    if (role !== 'patient') {
      throw new ForbiddenError('Only the linked patient (or minor guardian) can grant or revoke recording consent.');
    }
    const ts = nowISO();
    tc.patientRecordingConsent = granted;
    tc.patientRecordingConsentAt = granted ? ts : undefined;
    if (!granted && tc.recordingEnabled) {
      tc.recordingEnabled = false;
    }
    tc.updatedAt = ts;
    tc.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Patient ${granted ? 'GRANTED' : 'REVOKED'} recording consent for ${tc.roomCode}`,
    });
    persistDb(db);
    return tc;
  },

  toggleRecording(session: SessionContext, teleconsultId: string, enabled: boolean): TeleconsultSession {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    assertParticipantAccess(db, session, tc);

    const policy = getOrEnsureTenantPolicy(db, session);
    if (enabled) {
      if (!policy.recordingAllowedByTenant) {
        throw new ForbiddenError(
          'Recording blocked: Tenant-level telemedicine recording setting is OFF in Hospital Policy.'
        );
      }
      if (!tc.patientRecordingConsent) {
        throw new ForbiddenError(
          'Recording blocked: Explicit patient recording consent is required before switching recording ON.'
        );
      }
    }

    tc.recordingEnabled = enabled;
    tc.updatedAt = nowISO();
    tc.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Teleconsultation recording switched ${enabled ? 'ON' : 'OFF'} for ${tc.roomCode}`,
    });
    persistDb(db);
    return tc;
  },

  leaveRoom(session: SessionContext, teleconsultId: string): void {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const role = assertParticipantAccess(db, session, tc);

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `${role === 'doctor' ? 'Doctor' : 'Patient'} left video room ${tc.roomCode}`,
    });
    persistDb(db);
  },

  completeOrCloseSession(
    session: SessionContext,
    teleconsultId: string,
    input: {
      outcome: Extract<TeleconsultStatus, 'completed' | 'no_show' | 'cancelled' | 'technical_failure'>;
      reasonOrNotes?: string;
      overrideDurationMinutes?: number;
    }
  ): TeleconsultSession {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    assertTenantScope(db, session, tc.tenantId, 'telemedicine', tc.id);

    // Patient can only cancel before consultation starts; clinical outcomes require assigned doctor or admin
    const aptForStatus = db.appointments.find((a) => a.id === tc.appointmentId && a.deletedAt === null);
    if (session.activeRoleCode === 'patient_portal') {
      assertParticipantAccess(db, session, tc);
      if (input.outcome !== 'cancelled') {
        throw new ForbiddenError('Patients may only cancel upcoming sessions.');
      }
    } else if (session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident') {
      if (!isAssignedDoctorIdentity(db, session, tc, aptForStatus)) {
        throw new ForbiddenError('Only the assigned doctor may update this consultation status.');
      }
    }

    assertTransition('Teleconsultation', TELECONSULT_TRANSITIONS, tc.status, input.outcome);
    const ts = nowISO();
    tc.status = input.outcome;
    tc.endedAt = ts;
    tc.recordingEnabled = false;
    if (input.outcome === 'completed') {
      const calcMin = tc.startedAt
        ? Math.max(1, Math.round((new Date(ts).getTime() - new Date(tc.startedAt).getTime()) / 60000))
        : 10;
      tc.durationMinutes = input.overrideDurationMinutes ?? calcMin;
      tc.outcomeNotes = input.reasonOrNotes?.trim() || tc.outcomeNotes;
    } else if (input.outcome === 'cancelled') {
      tc.cancellationReason = input.reasonOrNotes?.trim() || 'Cancelled';
    } else {
      tc.outcomeNotes = input.reasonOrNotes?.trim() || input.outcome.replace('_', ' ');
      db.teleconsultNotifications.unshift({
        id: generateId('telnotif'),
        tenantId: session.tenantId,
        teleconsultId: tc.id,
        recipientUserId: tc.createdBy,
        recipientPatientId: tc.patientId,
        kind: input.outcome === 'no_show' ? 'missed_call' : 'technical_failure',
        title: input.outcome === 'no_show' ? 'Missed Video Consultation' : 'Video Consultation Technical Failure',
        message:
          input.outcome === 'no_show'
            ? `Your video visit ${tc.roomCode} with ${tc.doctorName} was marked No-Show. Please reschedule from the portal.`
            : `Video visit ${tc.roomCode} ended due to a technical failure (${tc.outcomeNotes}). Front desk will assist with re-booking.`,
        createdForDate: tc.scheduledDate,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
    }

    tc.updatedAt = ts;
    tc.version += 1;

    const apt = db.appointments.find((a) => a.id === tc.appointmentId);
    if (apt) {
      if (input.outcome === 'completed') {
        apt.status = 'completed';
        apt.completedAt = ts;
      } else if (input.outcome === 'no_show') {
        apt.status = 'no_show';
      } else {
        apt.status = 'cancelled';
        apt.cancelledReason = tc.outcomeNotes ?? tc.cancellationReason;
      }
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Teleconsultation ${tc.roomCode} transitioned to ${input.outcome}`,
      reason: input.reasonOrNotes,
    });
    persistDb(db);
    return tc;
  },

  isAssignedDoctor(session: SessionContext, tc: Pick<TeleconsultSession, 'tenantId' | 'doctorId' | 'appointmentId'>): boolean {
    const db = getDb();
    const apt = db.appointments.find((a) => a.id === tc.appointmentId && a.deletedAt === null);
    return isAssignedDoctorIdentity(db, session, tc as TeleconsultSession, apt);
  },

  getRoomContext(session: SessionContext, teleconsultId: string) {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');
    const tc = findTeleconsultByIdOrAppointment(db, teleconsultId);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const participantRole = assertParticipantAccess(db, session, tc);

    const patient = db.patients.find((p) => p.id === tc.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Linked patient not found.');

    const messages = filterTenantRecords(session, db.teleconsultMessages)
      .filter((m) => m.teleconsultId === tc.id)
      .sort((a, b) => a.sentAt.localeCompare(b.sentAt));
    const sharedFiles = filterTenantRecords(session, db.teleconsultSharedFiles)
      .filter((f) => f.teleconsultId === tc.id)
      .sort((a, b) => a.sharedAt.localeCompare(b.sharedAt));
    const policy = getOrEnsureTenantPolicy(db, session);

    // Released reports only for patient view, full clinical summary for assigned doctor
    const releasedLabReports = db.labReportVersions
      .filter(
        (r) =>
          r.tenantId === session.tenantId &&
          r.patientId === patient.id &&
          r.status === 'released' &&
          r.deletedAt === null
      )
      .sort((a, b) => b.releasedAt.localeCompare(a.releasedAt));

    const releasedRadReports = db.radOrders
      .filter(
        (r) =>
          r.tenantId === session.tenantId &&
          r.patientId === patient.id &&
          r.status === 'final' &&
          r.deletedAt === null
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    if (participantRole === 'patient') {
      return {
        participantRole,
        teleconsult: tc,
        patient,
        policy,
        messages,
        sharedFiles,
        releasedLabReports,
        releasedRadReports,
        allergies: [],
        vitals: [],
        previousEncounters: [],
        prescriptions: [],
      };
    }

    const allergies = filterTenantRecords(session, db.allergies).filter(
      (a) => a.patientId === patient.id && a.status === 'active'
    );
    const vitals = filterTenantRecords(session, db.vitals)
      .filter((v) => v.patientId === patient.id)
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    const previousEncounters = filterTenantRecords(session, db.encounters)
      .filter((e) => e.patientId === patient.id)
      .sort((a, b) => b.visitDate.localeCompare(a.visitDate));
    const prescriptions = filterTenantRecords(session, db.prescriptions)
      .filter((rx) => rx.encounterId === tc.encounterId || rx.appointmentId === tc.appointmentId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return {
      participantRole,
      teleconsult: tc,
      patient,
      policy,
      messages,
      sharedFiles,
      releasedLabReports,
      releasedRadReports,
      allergies,
      vitals,
      previousEncounters,
      prescriptions,
    };
  },

  sendChatMessage(session: SessionContext, teleconsultId: string, messageText: string): TeleconsultChatMessage {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const role = assertParticipantAccess(db, session, tc);
    const clean = messageText.trim();
    if (!clean) throw new ValidationError('Message cannot be empty.');
    const ts = nowISO();
    const msg: TeleconsultChatMessage = {
      id: generateId('telmsg'),
      tenantId: session.tenantId,
      teleconsultId: tc.id,
      senderUserId: session.userId,
      senderName: session.userName,
      senderRole: role,
      message: clean,
      sentAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.teleconsultMessages.push(msg);
    persistDb(db);
    return msg;
  },

  shareFileMetadata(
    session: SessionContext,
    teleconsultId: string,
    input: {
      kind: 'lab_report' | 'rad_report' | 'image' | 'document';
      title: string;
      refId?: string;
      mimeType?: string;
      sizeBytes?: number;
      summary: string;
    }
  ): TeleconsultSharedFile {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const role = assertParticipantAccess(db, session, tc);

    if (!input.title.trim()) throw new ValidationError('Shared file title is required.');
    // Guard against ever storing raw video/audio media in HmsDatabase
    if (input.mimeType && (input.mimeType.startsWith('video/') || input.mimeType.startsWith('audio/'))) {
      throw new ValidationError('Video and audio media files cannot be stored in the HMS database.');
    }

    const ts = nowISO();
    const file: TeleconsultSharedFile = {
      id: generateId('teldoc'),
      tenantId: session.tenantId,
      teleconsultId: tc.id,
      uploadedByUserId: session.userId,
      uploadedByName: session.userName,
      uploadedByRole: role,
      kind: input.kind,
      title: input.title.trim(),
      refId: input.refId,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      summary: input.summary.trim(),
      sharedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.teleconsultSharedFiles.push(file);

    recordAudit(db, session, {
      action: 'create',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Shared ${input.kind} "${file.title}" in teleconsultation room ${tc.roomCode}`,
    });
    persistDb(db);
    return file;
  },

  ensureTeleconsultEncounter(session: SessionContext, teleconsultId: string) {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.view', 'clinical_notes');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const role = assertParticipantAccess(db, session, tc);
    if (role !== 'doctor') {
      throw new ForbiddenError('Only the assigned doctor may open or write the clinical encounter.');
    }
    const enc = emrApi.getOrCreateEncounterForAppointment(session, tc.appointmentId);
    if (tc.encounterId !== enc.id) {
      tc.encounterId = enc.id;
      tc.updatedAt = nowISO();
      recordAudit(db, session, {
        action: 'update',
        resource: 'telemedicine',
        recordId: tc.id,
        summary: `Opened clinical encounter ${enc.id} from teleconsultation ${tc.roomCode}`,
      });
      persistDb(db);
    }
    return enc;
  },

  linkSignedPrescription(session: SessionContext, teleconsultId: string, prescriptionId: string): TeleconsultSession {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.update', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
    if (!tc) throw new NotFoundError('Teleconsultation session not found.');
    const role = assertParticipantAccess(db, session, tc);
    if (role !== 'doctor') throw new ForbiddenError('Only the assigned doctor may link signed Rx.');
    tc.prescriptionId = prescriptionId;
    tc.updatedAt = nowISO();
    recordAudit(db, session, {
      action: 'sign',
      resource: 'telemedicine',
      recordId: tc.id,
      summary: `Signed e-Prescription ${prescriptionId} linked to teleconsultation ${tc.roomCode}`,
    });
    persistDb(db);
    return tc;
  },

  evaluateTeleconsultRxPolicy(
    session: SessionContext,
    items: Pick<PrescriptionItem, 'drugId' | 'genericName' | 'brandName' | 'drugClass'>[]
  ): {
    isUnverifiedNotice: string;
    restrictedMatches: { drugName: string; scheduleClass: DrugScheduleClass; reason: string }[];
  } {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');
    const pol = getOrEnsureTenantPolicy(db, session);
    const restricted = new Set(pol.restrictedDrugClasses);
    const formulary = filterTenantRecords(session, db.formularyDrugs);

    const matches: { drugName: string; scheduleClass: DrugScheduleClass; reason: string }[] = [];
    for (const item of items) {
      const formMatch = formulary.find(
        (f) =>
          f.genericName.toLowerCase() === item.genericName.toLowerCase() ||
          f.brandName.toLowerCase() === item.brandName.toLowerCase()
      );
      let inferredClass: DrugScheduleClass = formMatch?.scheduleClass ?? 'H';
      const lower = `${item.genericName} ${item.brandName} ${item.drugClass}`.toLowerCase();
      if (lower.includes('morphine') || lower.includes('fentanyl') || lower.includes('pethidine') || lower.includes('oxycodone') || lower.includes('narcotic')) {
        inferredClass = 'X_Narcotic';
      } else if (lower.includes('alprazolam') || lower.includes('tramadol') || lower.includes('zolpidem') || lower.includes('codeine') || lower.includes('cefotaxime') || lower.includes('levofloxacin')) {
        if (!formMatch) inferredClass = 'H1';
      }

      if (restricted.has(inferredClass)) {
        matches.push({
          drugName: `${item.brandName} (${item.genericName})`,
          scheduleClass: inferredClass,
          reason: `UNVERIFIED POLICY RULE: Schedule "${inferredClass}" drugs are restricted for teleconsultation under hospital policy. Verify current NMC Telemedicine Practice Guidelines before signing.`,
        });
      }
    }

    return {
      isUnverifiedNotice: TELEMEDICINE_LEGAL_DISCLAIMER,
      restrictedMatches: matches,
    };
  },

  getTelemedicineReports(session: SessionContext): TeleconsultReportSummary {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');
    const rows = filterTenantRecords(session, db.teleconsultSessions);
    const totalSessions = rows.length;
    const bookedCount = rows.filter((r) => r.status === 'booked').length;
    const waitingCount = rows.filter((r) => r.status === 'patient_waiting').length;
    const inConsultationCount = rows.filter((r) => r.status === 'in_consultation').length;
    const completedRows = rows.filter((r) => r.status === 'completed');
    const completedCount = completedRows.length;
    const noShowCount = rows.filter((r) => r.status === 'no_show').length;
    const cancelledCount = rows.filter((r) => r.status === 'cancelled').length;
    const technicalFailureCount = rows.filter((r) => r.status === 'technical_failure').length;

    const terminalOrVisited = completedCount + noShowCount + technicalFailureCount;
    const noShowRatePercent =
      terminalOrVisited > 0 ? Math.round((noShowCount / terminalOrVisited) * 1000) / 10 : 0;

    const durations = completedRows
      .map((r) => r.durationMinutes ?? 0)
      .filter((d) => d > 0);
    const avgDurationMinutes =
      durations.length > 0 ? Math.round((durations.reduce((s, d) => s + d, 0) / durations.length) * 10) / 10 : 0;

    const collectedRevenuePaise = rows
      .filter((r) => r.paymentStatus === 'paid')
      .reduce((s, r) => s + r.feePaise, 0);

    return {
      totalSessions,
      bookedCount,
      waitingCount,
      inConsultationCount,
      completedCount,
      noShowCount,
      cancelledCount,
      technicalFailureCount,
      noShowRatePercent,
      avgDurationMinutes,
      collectedRevenuePaise,
    };
  },
};
