import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { PriceListType } from '../types/catalog';
import type {
  Appointment,
  AppointmentStatus,
  BookingSource,
  Charge,
  DayOfWeek,
  DoctorLeave,
  DoctorSchedule,
  QueuePriority,
  QueueToken,
  Vitals,
  WaitlistEntry,
} from '../types/opd';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { patientsApi } from './patients';
import { APPOINTMENT_TRANSITIONS, assertTransition } from '../utils/stateMachine';
import { calculateBmi } from '../utils/validation';
import { nowISO } from '../utils/format';
import {
  buildRegisteredDoctors,
  hasDoctorRole,
  isScheduleBookable,
  resolveDoctorActiveState,
  type RegisteredDoctorOption,
} from './doctorDirectory';

export type { RegisteredDoctorOption };

export interface SlotAvailability {
  time: string;
  bookedCount: number;
  capacity: number;
  isAvailable: boolean;
  isOverbookOnly: boolean;
}

const WEEKDAYS: DayOfWeek[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function validateSessionsAndDays(
  workingDays: DayOfWeek[],
  sessions: { label: string; startTime: string; endTime: string }[]
): { days: DayOfWeek[]; sessions: { label: string; startTime: string; endTime: string }[] } {
  const validDays = new Set<DayOfWeek>(WEEKDAYS);
  const dedupDays = [...new Set(workingDays)].filter((d) => validDays.has(d));
  if (dedupDays.length === 0) {
    throw new ValidationError('Select at least one working day for the OPD schedule.');
  }
  if (!sessions || sessions.length === 0) {
    throw new ValidationError('Configure at least one OPD session with valid start and end times.');
  }
  const normalizedSessions = sessions.map((s, idx) => {
    const label = s.label.trim() || `Session ${idx + 1}`;
    if (!/^\d{2}:\d{2}$/.test(s.startTime) || !/^\d{2}:\d{2}$/.test(s.endTime)) {
      throw new ValidationError(`Session "${label}" must use HH:MM 24-hour time format.`);
    }
    if (parseMinutes(s.startTime) >= parseMinutes(s.endTime)) {
      throw new ValidationError(`Session "${label}" end time must be after start time.`);
    }
    return { label, startTime: s.startTime, endTime: s.endTime };
  });
  return { days: dedupDays, sessions: normalizedSessions };
}

export const opdApi = {
  getRegisteredDoctors(
    session: SessionContext,
    opts?: { branchId?: string; includeInactive?: boolean }
  ): RegisteredDoctorOption[] {
    const db = getDb();
    requirePermission(db, session, 'appointments.view', 'appointments');
    return buildRegisteredDoctors(db, session.tenantId, opts);
  },

  getScheduleFormOptions(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'appointments.view', 'appointments');
    const branches = filterTenantRecords(session, db.branches).filter((b) => b.isActive);
    const departments = filterTenantRecords(session, db.departments).filter((d) => d.isActive);
    const consultationServices = filterTenantRecords(session, db.services)
      .filter((s) => s.isActive && s.category === 'consultation')
      .map((s) => {
        const cashPv = db.priceVersions.find(
          (p) =>
            p.tenantId === session.tenantId &&
            p.serviceId === s.id &&
            p.priceList === 'cash' &&
            p.isCurrent &&
            p.deletedAt === null
        );
        return {
          ...s,
          cashPricePaise: cashPv?.amountPaise ?? 0,
        };
      });
    return { branches, departments, consultationServices };
  },

  getSchedules(session: SessionContext, branchId?: string): DoctorSchedule[] {
    const db = getDb();
    requirePermission(db, session, 'appointments.view', 'appointments');
    return filterTenantRecords(session, db.doctorSchedules).filter((s) =>
      branchId ? s.branchId === branchId : true
    );
  },

  getBookableSchedules(session: SessionContext, branchId?: string): DoctorSchedule[] {
    const db = getDb();
    requirePermission(db, session, 'appointments.view', 'appointments');
    return filterTenantRecords(session, db.doctorSchedules).filter(
      (s) => (branchId ? s.branchId === branchId : true) && isScheduleBookable(db, session.tenantId, s)
    );
  },

  createSchedule(
    session: SessionContext,
    input: {
      doctorId: string;
      branchId: string;
      departmentName: string;
      roomNumber: string;
      workingDays: DayOfWeek[];
      sessions: { label: string; startTime: string; endTime: string }[];
      slotLengthMinutes: number;
      overbookLimit: number;
      followUpFreeDays: number;
      consultationServiceId: string;
      isActive?: boolean;
    }
  ): DoctorSchedule {
    const db = getDb();
    requirePermission(db, session, 'appointments.approve', 'appointments');

    const user = db.users.find((u) => u.id === input.doctorId && u.deletedAt === null);
    if (!user) throw new NotFoundError('Doctor account not found.');
    const activeState = resolveDoctorActiveState(db, session.tenantId, user.id);
    if (!activeState.membership) {
      assertTenantScope(db, session, user.tenantId, 'users', user.id);
    }
    if (!activeState.membership || !hasDoctorRole(db, session.tenantId, activeState.membership.roleIds)) {
      throw new ValidationError(`"${user.fullName}" does not hold the Doctor clinical role.`);
    }
    if (!activeState.isActive) {
      throw new ValidationError(
        `Cannot create OPD schedule: "${user.fullName}" is currently inactive in Users or HR.`
      );
    }

    const branch = db.branches.find((b) => b.id === input.branchId && b.deletedAt === null);
    if (!branch) throw new NotFoundError('Branch not found.');
    assertTenantScope(db, session, branch.tenantId, 'branches', branch.id);
    if (!branch.isActive) {
      throw new ValidationError(`Branch "${branch.name}" is inactive.`);
    }
    if (
      activeState.membership.allowedBranchIds.length > 0 &&
      !activeState.membership.allowedBranchIds.includes(branch.id)
    ) {
      throw new ValidationError(
        `Doctor "${user.fullName}" is not assigned to branch "${branch.name}". Update branch access first.`
      );
    }

    const dupSchedule = db.doctorSchedules.find(
      (s) =>
        s.tenantId === session.tenantId &&
        s.doctorId === user.id &&
        s.branchId === branch.id &&
        s.deletedAt === null
    );
    if (dupSchedule) {
      throw new ValidationError(
        `An OPD schedule already exists for ${user.fullName} at ${branch.name}. Edit the existing schedule instead.`
      );
    }

    const deptInput = input.departmentName.trim();
    if (!deptInput) throw new ValidationError('Department is required.');
    const branchDepts = db.departments.filter(
      (d) =>
        d.tenantId === session.tenantId &&
        d.branchId === branch.id &&
        d.isActive &&
        d.deletedAt === null
    );
    const matchedDept = branchDepts.find(
      (d) => d.name.toLowerCase() === deptInput.toLowerCase()
    );
    if (branchDepts.length > 0 && !matchedDept) {
      throw new ValidationError(
        `Department "${deptInput}" does not exist in branch "${branch.name}".`
      );
    }
    const canonicalDept = matchedDept?.name ?? deptInput;

    const roomNumber = input.roomNumber.trim();
    if (!roomNumber) throw new ValidationError('Consultation room is required.');

    const { days, sessions } = validateSessionsAndDays(input.workingDays, input.sessions);

    if (
      !Number.isFinite(input.slotLengthMinutes) ||
      input.slotLengthMinutes < 5 ||
      input.slotLengthMinutes > 120
    ) {
      throw new ValidationError('Slot duration must be between 5 and 120 minutes.');
    }
    if (
      !Number.isFinite(input.overbookLimit) ||
      input.overbookLimit < 0 ||
      input.overbookLimit > 10
    ) {
      throw new ValidationError('Overbooking limit must be between 0 and 10.');
    }
    if (
      !Number.isFinite(input.followUpFreeDays) ||
      input.followUpFreeDays < 0 ||
      input.followUpFreeDays > 90
    ) {
      throw new ValidationError('Follow-up free window must be between 0 and 90 days.');
    }

    const service = db.services.find(
      (s) => s.id === input.consultationServiceId && s.deletedAt === null
    );
    if (!service) throw new NotFoundError('Consultation service not found.');
    assertTenantScope(db, session, service.tenantId, 'services', service.id);
    if (!service.isActive || service.category !== 'consultation') {
      throw new ValidationError('Selected service must be an active Consultation service.');
    }

    const ts = nowISO();
    // Keep doctor department consistent across User & linked HR Employee
    user.departmentName = canonicalDept;
    user.updatedAt = ts;
    user.updatedBy = session.userId;
    user.version += 1;
    if (activeState.hrEmp) {
      activeState.hrEmp.department = canonicalDept;
      activeState.hrEmp.updatedAt = ts;
      activeState.hrEmp.updatedBy = session.userId;
      activeState.hrEmp.version += 1;
    }

    const sch: DoctorSchedule = {
      id: generateId('sch'),
      tenantId: session.tenantId,
      hospitalId: branch.hospitalId,
      branchId: branch.id,
      doctorId: user.id,
      doctorName: user.fullName,
      departmentName: canonicalDept,
      roomNumber,
      workingDays: days,
      sessions,
      slotLengthMinutes: Math.round(input.slotLengthMinutes),
      overbookLimit: Math.round(input.overbookLimit),
      followUpFreeDays: Math.round(input.followUpFreeDays),
      consultationServiceId: service.id,
      isActive: input.isActive !== false,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.doctorSchedules.push(sch);
    recordAudit(db, session, {
      action: 'create',
      resource: 'doctor_schedules',
      recordId: sch.id,
      summary: `Created OPD schedule for ${sch.doctorName} (${sch.departmentName}, ${branch.name}, room ${sch.roomNumber})`,
    });
    persistDb(db);
    return sch;
  },

  saveSchedule(
    session: SessionContext,
    scheduleId: string,
    patch: Partial<
      Pick<
        DoctorSchedule,
        | 'workingDays'
        | 'sessions'
        | 'slotLengthMinutes'
        | 'overbookLimit'
        | 'followUpFreeDays'
        | 'roomNumber'
        | 'isActive'
        | 'departmentName'
        | 'branchId'
        | 'consultationServiceId'
      >
    >
  ): DoctorSchedule {
    const db = getDb();
    requirePermission(db, session, 'appointments.update', 'appointments');
    const sch = db.doctorSchedules.find((s) => s.id === scheduleId && s.deletedAt === null);
    if (!sch) throw new NotFoundError('Doctor schedule not found.');
    assertTenantScope(db, session, sch.tenantId, 'doctor_schedules', scheduleId);

    const activeState = resolveDoctorActiveState(db, session.tenantId, sch.doctorId);
    if (patch.isActive === true && !activeState.isActive) {
      throw new ValidationError(
        `Cannot activate OPD schedule while doctor "${sch.doctorName}" is inactive in Users or HR.`
      );
    }

    let nextBranchId = sch.branchId;
    if (patch.branchId && patch.branchId !== sch.branchId) {
      const branch = db.branches.find((b) => b.id === patch.branchId && b.deletedAt === null);
      if (!branch) throw new NotFoundError('Branch not found.');
      assertTenantScope(db, session, branch.tenantId, 'branches', branch.id);
      if (
        db.doctorSchedules.some(
          (s) =>
            s.id !== sch.id &&
            s.tenantId === session.tenantId &&
            s.doctorId === sch.doctorId &&
            s.branchId === branch.id &&
            s.deletedAt === null
        )
      ) {
        throw new ValidationError(`Another schedule already exists for ${sch.doctorName} at ${branch.name}.`);
      }
      if (
        activeState.membership &&
        activeState.membership.allowedBranchIds.length > 0 &&
        !activeState.membership.allowedBranchIds.includes(branch.id)
      ) {
        throw new ValidationError(
          `Doctor "${sch.doctorName}" is not assigned to branch "${branch.name}".`
        );
      }
      nextBranchId = branch.id;
    }

    let nextDept = sch.departmentName;
    if (patch.departmentName !== undefined) {
      const deptTrim = patch.departmentName.trim();
      if (!deptTrim) throw new ValidationError('Department is required.');
      const branchDepts = db.departments.filter(
        (d) =>
          d.tenantId === session.tenantId &&
          d.branchId === nextBranchId &&
          d.isActive &&
          d.deletedAt === null
      );
      const matchedDept = branchDepts.find(
        (d) => d.name.toLowerCase() === deptTrim.toLowerCase()
      );
      if (branchDepts.length > 0 && !matchedDept) {
        throw new ValidationError(`Department "${deptTrim}" is not active on this branch.`);
      }
      nextDept = matchedDept?.name ?? deptTrim;
    }

    if (patch.consultationServiceId !== undefined) {
      const srv = db.services.find(
        (s) => s.id === patch.consultationServiceId && s.deletedAt === null
      );
      if (!srv) throw new NotFoundError('Consultation service not found.');
      assertTenantScope(db, session, srv.tenantId, 'services', srv.id);
      if (!srv.isActive || srv.category !== 'consultation') {
        throw new ValidationError('Selected service must be an active Consultation service.');
      }
    }

    if (patch.roomNumber !== undefined && !patch.roomNumber.trim()) {
      throw new ValidationError('Consultation room is required.');
    }

    const nextDays = patch.workingDays ?? sch.workingDays;
    const nextSessions = patch.sessions ?? sch.sessions;
    const validated = validateSessionsAndDays(nextDays, nextSessions);

    const nextSlotLen = patch.slotLengthMinutes ?? sch.slotLengthMinutes;
    if (nextSlotLen < 5 || nextSlotLen > 120) {
      throw new ValidationError('Slot duration must be between 5 and 120 minutes.');
    }
    const nextOverbook = patch.overbookLimit ?? sch.overbookLimit;
    if (nextOverbook < 0 || nextOverbook > 10) {
      throw new ValidationError('Overbooking limit must be between 0 and 10.');
    }
    const nextFreeDays = patch.followUpFreeDays ?? sch.followUpFreeDays;
    if (nextFreeDays < 0 || nextFreeDays > 90) {
      throw new ValidationError('Follow-up free window must be between 0 and 90 days.');
    }

    const ts = nowISO();
    Object.assign(sch, patch, {
      branchId: nextBranchId,
      departmentName: nextDept,
      roomNumber: patch.roomNumber !== undefined ? patch.roomNumber.trim() : sch.roomNumber,
      workingDays: validated.days,
      sessions: validated.sessions,
      slotLengthMinutes: Math.round(nextSlotLen),
      overbookLimit: Math.round(nextOverbook),
      followUpFreeDays: Math.round(nextFreeDays),
      version: sch.version + 1,
      updatedAt: ts,
      updatedBy: session.userId,
    });

    if (patch.departmentName !== undefined && activeState.user) {
      activeState.user.departmentName = nextDept;
      activeState.user.updatedAt = ts;
      activeState.user.updatedBy = session.userId;
      activeState.user.version += 1;
      if (activeState.hrEmp) {
        activeState.hrEmp.department = nextDept;
        activeState.hrEmp.updatedAt = ts;
        activeState.hrEmp.updatedBy = session.userId;
        activeState.hrEmp.version += 1;
      }
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'doctor_schedules',
      recordId: scheduleId,
      summary: `Updated OPD schedule for ${sch.doctorName} (${sch.slotLengthMinutes}m slots, overbook ${sch.overbookLimit}, free follow-up ${sch.followUpFreeDays}d, active=${sch.isActive})`,
    });
    persistDb(db);
    return sch;
  },

  listLeaves(session: SessionContext, branchId?: string): DoctorLeave[] {
    const db = getDb();
    requirePermission(db, session, 'appointments.view', 'appointments');
    return filterTenantRecords(session, db.doctorLeaves)
      .filter((l) => (branchId ? l.branchId === branchId : true))
      .sort((a, b) => a.date.localeCompare(b.date));
  },

  addLeave(
    session: SessionContext,
    input: { doctorId: string; doctorName: string; date: string; kind: 'leave' | 'holiday'; reason: string }
  ): DoctorLeave {
    const db = getDb();
    requirePermission(db, session, 'appointments.update', 'appointments');
    if (!input.reason.trim()) throw new ValidationError('Leave/holiday reason is required.');

    let branchId = session.branchId;
    let doctorName = input.doctorName.trim();
    if (input.kind === 'leave') {
      const user = db.users.find((u) => u.id === input.doctorId && u.deletedAt === null);
      if (!user) throw new NotFoundError('Registered doctor not found.');
      const mem = db.memberships.find(
        (m) => m.userId === user.id && m.tenantId === session.tenantId && m.deletedAt === null
      );
      if (!mem) {
        assertTenantScope(db, session, user.tenantId, 'users', user.id);
      }
      doctorName = user.fullName;
      const sch = db.doctorSchedules.find(
        (s) => s.tenantId === session.tenantId && s.doctorId === user.id && s.deletedAt === null
      );
      branchId = sch?.branchId ?? mem?.branchId ?? session.branchId;
    }

    const ts = nowISO();
    const lv: DoctorLeave = {
      id: generateId('lv'),
      tenantId: session.tenantId,
      branchId,
      doctorId: input.doctorId,
      doctorName,
      date: input.date,
      kind: input.kind,
      reason: input.reason.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.doctorLeaves.push(lv);
    recordAudit(db, session, {
      action: 'create',
      resource: 'doctor_leaves',
      recordId: lv.id,
      summary: `Marked ${input.kind} on ${input.date} for ${doctorName}`,
      reason: input.reason.trim(),
    });
    persistDb(db);
    return lv;
  },

  getAvailableSlots(session: SessionContext, doctorId: string, date: string): {
    schedule: DoctorSchedule | null;
    leave: DoctorLeave | null;
    slots: SlotAvailability[];
  } {
    const db = getDb();
    requirePermission(db, session, 'appointments.view', 'appointments');
    const sch =
      db.doctorSchedules.find(
        (s) =>
          s.tenantId === session.tenantId &&
          s.doctorId === doctorId &&
          s.branchId === session.branchId &&
          s.deletedAt === null
      ) ??
      db.doctorSchedules.find(
        (s) => s.tenantId === session.tenantId && s.doctorId === doctorId && s.deletedAt === null
      );
    if (!sch || !isScheduleBookable(db, session.tenantId, sch)) {
      return { schedule: null, leave: null, slots: [] };
    }

    const leave = db.doctorLeaves.find(
      (l) =>
        l.tenantId === session.tenantId &&
        l.date === date &&
        (l.doctorId === doctorId || l.kind === 'holiday') &&
        l.deletedAt === null
    ) ?? null;
    if (leave) return { schedule: sch, leave, slots: [] };

    const dayIdx = new Date(date + 'T00:00:00Z').getUTCDay();
    const dayName = WEEKDAYS[dayIdx];
    if (!sch.workingDays.includes(dayName)) {
      return { schedule: sch, leave: null, slots: [] };
    }

    const activeAppointments = db.appointments.filter(
      (a) =>
        a.tenantId === session.tenantId &&
        a.doctorId === doctorId &&
        a.appointmentDate === date &&
        a.status !== 'cancelled' &&
        a.deletedAt === null
    );

    const slots: SlotAvailability[] = [];
    for (const sess of sch.sessions) {
      let cur = parseMinutes(sess.startTime);
      const end = parseMinutes(sess.endTime);
      while (cur + sch.slotLengthMinutes <= end) {
        const time = formatMinutes(cur);
        const bookedCount = activeAppointments.filter((a) => a.slotTime === time).length;
        const capacity = 1 + sch.overbookLimit;
        slots.push({
          time,
          bookedCount,
          capacity,
          isAvailable: bookedCount < capacity,
          isOverbookOnly: bookedCount >= 1 && bookedCount < capacity,
        });
        cur += sch.slotLengthMinutes;
      }
    }
    return { schedule: sch, leave: null, slots };
  },

  listAppointments(session: SessionContext, dateFilter?: string): Appointment[] {
    const db = getDb();
    requirePermission(db, session, 'appointments.view', 'appointments');
    return filterTenantRecords(session, db.appointments)
      .filter((a) => (dateFilter ? a.appointmentDate === dateFilter : true))
      .sort((a, b) => `${a.appointmentDate} ${a.slotTime}`.localeCompare(`${b.appointmentDate} ${b.slotTime}`));
  },

  bookAppointment(
    session: SessionContext,
    input: {
      patientId: string;
      doctorId: string;
      appointmentDate: string;
      slotTime: string;
      source: BookingSource;
      visitType: 'new' | 'follow_up' | 'emergency';
      chiefComplaint?: string;
      arriveImmediately?: boolean;
    }
  ): Appointment {
    const db = getDb();
    requirePermission(db, session, 'appointments.create', 'appointments');

    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const sch =
      db.doctorSchedules.find(
        (s) =>
          s.tenantId === session.tenantId &&
          s.doctorId === input.doctorId &&
          s.branchId === session.branchId &&
          s.deletedAt === null
      ) ??
      db.doctorSchedules.find(
        (s) => s.tenantId === session.tenantId && s.doctorId === input.doctorId && s.deletedAt === null
      );
    if (!sch) throw new NotFoundError('Doctor schedule not found.');
    if (!sch.isActive) {
      throw new ValidationError(`OPD schedule for ${sch.doctorName} is currently inactive.`);
    }
    if (!resolveDoctorActiveState(db, session.tenantId, sch.doctorId).isActive) {
      throw new ValidationError(`Doctor "${sch.doctorName}" is inactive and cannot receive OPD appointments.`);
    }
    if (sch.workingDays.length === 0 || sch.sessions.length === 0 || sch.slotLengthMinutes < 5) {
      throw new ValidationError(`OPD schedule for ${sch.doctorName} has invalid working days or sessions.`);
    }

    const leave = db.doctorLeaves.find(
      (l) =>
        l.tenantId === session.tenantId &&
        l.date === input.appointmentDate &&
        (l.doctorId === input.doctorId || l.kind === 'holiday') &&
        l.deletedAt === null
    );
    if (leave) {
      throw new ValidationError(`Doctor unavailable on ${input.appointmentDate}: ${leave.reason}`);
    }

    // Prevent exact duplicate booking for same patient, doctor, date & slot
    const samePatientDup = db.appointments.some(
      (a) =>
        a.tenantId === session.tenantId &&
        a.patientId === patient.id &&
        a.doctorId === input.doctorId &&
        a.appointmentDate === input.appointmentDate &&
        a.slotTime === input.slotTime &&
        a.status !== 'cancelled' &&
        a.deletedAt === null
    );
    if (samePatientDup) {
      throw new ValidationError(
        `Double-booking prevented: ${patient.fullName} already has an active appointment in the ${input.slotTime} slot.`
      );
    }

    // Enforce slot capacity (1 + overbookLimit)
    const slotCount = db.appointments.filter(
      (a) =>
        a.tenantId === session.tenantId &&
        a.doctorId === input.doctorId &&
        a.appointmentDate === input.appointmentDate &&
        a.slotTime === input.slotTime &&
        a.status !== 'cancelled' &&
        a.deletedAt === null
    ).length;

    const capacity = 1 + sch.overbookLimit;
    if (slotCount >= capacity) {
      throw new ValidationError(
        `Slot ${input.slotTime} is full (${slotCount}/${capacity}). Add patient to Waitlist or choose another slot.`
      );
    }

    const ts = nowISO();
    const apt: Appointment = {
      id: generateId('apt'),
      tenantId: session.tenantId,
      hospitalId: sch.hospitalId,
      branchId: sch.branchId,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      doctorId: sch.doctorId,
      doctorName: sch.doctorName,
      departmentName: sch.departmentName,
      appointmentDate: input.appointmentDate,
      slotTime: input.slotTime,
      source: input.source,
      visitType: input.visitType,
      status: 'booked',
      chiefComplaint: input.chiefComplaint?.trim(),
      bookedAt: ts,
      isOverbooked: slotCount >= 1,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.appointments.unshift(apt);

    recordAudit(db, session, {
      action: 'create',
      resource: 'appointments',
      recordId: apt.id,
      summary: `Booked ${input.source} appointment for ${patient.uhid} with ${sch.doctorName} on ${input.appointmentDate} ${input.slotTime}`,
    });
    persistDb(db);

    if (input.arriveImmediately) {
      return this.transitionAppointment(session, apt.id, 'arrived');
    }
    return apt;
  },

  transitionAppointment(
    session: SessionContext,
    appointmentId: string,
    nextStatus: AppointmentStatus,
    reason?: string
  ): Appointment {
    const db = getDb();
    requirePermission(db, session, 'appointments.update', 'appointments');
    const apt = db.appointments.find((a) => a.id === appointmentId && a.deletedAt === null);
    if (!apt) throw new NotFoundError('Appointment not found.');
    assertTenantScope(db, session, apt.tenantId, 'appointments', appointmentId);

    assertTransition('Appointment', APPOINTMENT_TRANSITIONS, apt.status, nextStatus);

    if (nextStatus === 'cancelled' && (!reason || reason.trim().length < 4)) {
      throw new ValidationError('Cancellation reason (min 4 characters) is required.');
    }

    const patient = db.patients.find((p) => p.id === apt.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');

    // Consent enforcement: arrival/triage/consult requires active treatment consent
    if (nextStatus === 'arrived' || nextStatus === 'triaged' || nextStatus === 'in_consultation') {
      if (!patientsApi.hasActiveConsent(session.tenantId, patient.id, 'treatment')) {
        throw new ForbiddenError(
          `Treatment consent is missing or revoked for ${patient.fullName} (${patient.uhid}). Capture active treatment consent first.`
        );
      }
    }

    const ts = nowISO();
    apt.status = nextStatus;
    apt.version += 1;
    apt.updatedAt = ts;
    apt.updatedBy = session.userId;
    if (reason) apt.cancelledReason = reason.trim();

    if (nextStatus === 'arrived') {
      apt.arrivedAt = ts;
      this._ensureQueueToken(db, session, apt, patient);
      this._ensureArrivalCharge(db, session, apt, patient);
    } else if (nextStatus === 'triaged') {
      apt.triagedAt = ts;
    } else if (nextStatus === 'in_consultation') {
      apt.consultStartedAt = ts;
    } else if (nextStatus === 'completed') {
      apt.completedAt = ts;
    }

    // Keep queue token status synced
    const tok = db.queueTokens.find(
      (q) => q.tenantId === session.tenantId && q.appointmentId === apt.id && q.deletedAt === null
    );
    if (tok) {
      tok.status = nextStatus;
      tok.updatedAt = ts;
      tok.updatedBy = session.userId;
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'appointments',
      recordId: apt.id,
      summary: `OPD appointment ${apt.patientUhid} -> ${nextStatus}`,
      reason,
    });
    persistDb(db);
    return apt;
  },

  _ensureQueueToken(
    db: ReturnType<typeof getDb>,
    session: SessionContext,
    apt: Appointment,
    patient: { ageYears: number }
  ) {
    const existing = db.queueTokens.find(
      (q) => q.tenantId === session.tenantId && q.appointmentId === apt.id && q.deletedAt === null
    );
    if (existing) return existing;

    const sch = db.doctorSchedules.find(
      (s) => s.tenantId === session.tenantId && s.doctorId === apt.doctorId && s.deletedAt === null
    );
    let priority: QueuePriority = 'routine';
    let priorityRank = 4;
    if (apt.visitType === 'emergency') {
      priority = 'emergency';
      priorityRank = 1;
    } else if (patient.ageYears >= 60) {
      priority = 'senior_citizen';
      priorityRank = 2;
    } else if (apt.visitType === 'follow_up') {
      priority = 'follow_up';
      priorityRank = 3;
    }

    const sameDayCount = db.queueTokens.filter(
      (q) => q.tenantId === session.tenantId && q.doctorId === apt.doctorId && q.queueDate === apt.appointmentDate
    ).length;
    const prefix = priority === 'emergency' ? 'E' : apt.departmentName.slice(0, 2).toUpperCase();
    const tokenNumber = `${prefix}-${String(sameDayCount + 1).padStart(2, '0')}`;
    const ts = nowISO();

    const token: QueueToken = {
      id: generateId('tok'),
      tenantId: session.tenantId,
      hospitalId: apt.hospitalId,
      branchId: apt.branchId,
      appointmentId: apt.id,
      patientId: apt.patientId,
      patientName: apt.patientName,
      patientUhid: apt.patientUhid,
      doctorId: apt.doctorId,
      doctorName: apt.doctorName,
      roomNumber: sch?.roomNumber ?? 'OPD-1',
      tokenNumber,
      priority,
      priorityRank,
      queueDate: apt.appointmentDate,
      status: apt.status,
      issuedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.queueTokens.push(token);
    return token;
  },

  _ensureArrivalCharge(
    db: ReturnType<typeof getDb>,
    session: SessionContext,
    apt: Appointment,
    patient: { payerClass: PriceListType }
  ) {
    const sourceRef = `appointment:${apt.id}:consultation`;
    const existing = db.charges.find(
      (c) => c.tenantId === session.tenantId && c.sourceRef === sourceRef && c.deletedAt === null
    );
    if (existing) {
      apt.chargeId = existing.id;
      return existing;
    }

    const sch = db.doctorSchedules.find(
      (s) => s.tenantId === session.tenantId && s.doctorId === apt.doctorId && s.deletedAt === null
    );
    const service =
      db.services.find((s) => s.id === sch?.consultationServiceId && s.deletedAt === null) ??
      db.services.find((s) => s.tenantId === session.tenantId && s.category === 'consultation');

    const pv = service
      ? db.priceVersions.find(
          (p) =>
            p.tenantId === session.tenantId &&
            p.serviceId === service.id &&
            p.priceList === patient.payerClass &&
            p.isCurrent &&
            p.deletedAt === null
        ) ??
        db.priceVersions.find(
          (p) =>
            p.tenantId === session.tenantId &&
            p.serviceId === service.id &&
            p.priceList === 'cash' &&
            p.isCurrent
        )
      : undefined;

    // Check configurable follow-up free window
    const freeDays = sch?.followUpFreeDays ?? 7;
    const cutoffDate = new Date(Date.now() - freeDays * 86400000).toISOString().slice(0, 10);
    const withinFreeWindow =
      apt.visitType === 'follow_up' &&
      db.appointments.some(
        (prev) =>
          prev.tenantId === session.tenantId &&
          prev.id !== apt.id &&
          prev.patientId === apt.patientId &&
          prev.doctorId === apt.doctorId &&
          prev.status === 'completed' &&
          prev.appointmentDate >= cutoffDate
      );

    const unitPricePaise = withinFreeWindow ? 0 : pv?.amountPaise ?? 50000;
    const ts = nowISO();

    const charge: Charge = {
      id: generateId('chg'),
      tenantId: session.tenantId,
      hospitalId: apt.hospitalId,
      branchId: apt.branchId,
      patientId: apt.patientId,
      appointmentId: apt.id,
      sourceRef,
      serviceId: service?.id ?? 'consult-default',
      serviceName: service?.name ?? 'OPD Consultation',
      priceVersionId: pv?.id,
      priceList: patient.payerClass,
      quantity: 1,
      unitPricePaise,
      gstPercent: service?.gstPercent ?? 0,
      totalPaise: unitPricePaise,
      description: withinFreeWindow
        ? `Follow-up Free Window (${freeDays} days) Applied`
        : `OPD Consultation at arrival (${String(patient.payerClass).toUpperCase()} tariff)`,
      status: withinFreeWindow ? 'waived' : 'unbilled',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.charges.unshift(charge);
    apt.chargeId = charge.id;
    return charge;
  },

  rescheduleAppointment(
    session: SessionContext,
    appointmentId: string,
    newDate: string,
    newSlotTime: string
  ): Appointment {
    const db = getDb();
    requirePermission(db, session, 'appointments.update', 'appointments');
    const apt = db.appointments.find((a) => a.id === appointmentId && a.deletedAt === null);
    if (!apt) throw new NotFoundError('Appointment not found.');
    assertTenantScope(db, session, apt.tenantId, 'appointments', appointmentId);
    if (apt.status !== 'booked') {
      throw new ValidationError('Only appointments in "booked" status can be rescheduled.');
    }

    const sch = db.doctorSchedules.find(
      (s) => s.tenantId === session.tenantId && s.doctorId === apt.doctorId && s.deletedAt === null
    );
    if (!sch || !isScheduleBookable(db, session.tenantId, sch)) {
      throw new ValidationError(`Doctor "${apt.doctorName}" or their OPD schedule is currently inactive.`);
    }
    const leave = db.doctorLeaves.find(
      (l) =>
        l.tenantId === session.tenantId &&
        l.date === newDate &&
        (l.doctorId === apt.doctorId || l.kind === 'holiday') &&
        l.deletedAt === null
    );
    if (leave) {
      throw new ValidationError(`Doctor unavailable on ${newDate}: ${leave.reason}`);
    }
    const slotCount = db.appointments.filter(
      (a) =>
        a.tenantId === session.tenantId &&
        a.id !== apt.id &&
        a.doctorId === apt.doctorId &&
        a.appointmentDate === newDate &&
        a.slotTime === newSlotTime &&
        a.status !== 'cancelled' &&
        a.deletedAt === null
    ).length;
    if (slotCount >= 1 + (sch?.overbookLimit ?? 0)) {
      throw new ValidationError(`Target slot ${newSlotTime} on ${newDate} is full.`);
    }

    const prev = `${apt.appointmentDate} ${apt.slotTime}`;
    apt.appointmentDate = newDate;
    apt.slotTime = newSlotTime;
    apt.version += 1;
    apt.updatedAt = nowISO();
    apt.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'appointments',
      recordId: apt.id,
      summary: `Rescheduled ${apt.patientUhid}: ${prev} -> ${newDate} ${newSlotTime}`,
    });
    persistDb(db);
    return apt;
  },

  listWaitlist(session: SessionContext): WaitlistEntry[] {
    const db = getDb();
    requirePermission(db, session, 'appointments.view', 'appointments');
    return filterTenantRecords(session, db.waitlist).filter((w) => w.status === 'waiting');
  },

  addToWaitlist(
    session: SessionContext,
    input: { patientId: string; doctorId: string; preferredDate: string; notes?: string }
  ): WaitlistEntry {
    const db = getDb();
    requirePermission(db, session, 'appointments.create', 'appointments');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    const sch = db.doctorSchedules.find(
      (s) => s.tenantId === session.tenantId && s.doctorId === input.doctorId && s.deletedAt === null
    );
    if (!patient || !sch) throw new NotFoundError('Patient or doctor schedule not found.');
    if (!isScheduleBookable(db, session.tenantId, sch)) {
      throw new ValidationError(`Doctor "${sch.doctorName}" or schedule is currently inactive.`);
    }
    const ts = nowISO();
    const wl: WaitlistEntry = {
      id: generateId('wl'),
      tenantId: session.tenantId,
      branchId: session.branchId,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      doctorId: sch.doctorId,
      doctorName: sch.doctorName,
      preferredDate: input.preferredDate,
      notes: input.notes?.trim(),
      status: 'waiting',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.waitlist.unshift(wl);
    recordAudit(db, session, {
      action: 'create',
      resource: 'waitlist',
      recordId: wl.id,
      summary: `Added ${patient.uhid} to waitlist for ${sch.doctorName} (${input.preferredDate})`,
    });
    persistDb(db);
    return wl;
  },

  promoteWaitlist(session: SessionContext, waitlistId: string, slotTime: string): Appointment {
    const db = getDb();
    requirePermission(db, session, 'appointments.create', 'appointments');
    const wl = db.waitlist.find((w) => w.id === waitlistId && w.deletedAt === null);
    if (!wl) throw new NotFoundError('Waitlist entry not found.');
    assertTenantScope(db, session, wl.tenantId, 'waitlist', waitlistId);

    const apt = this.bookAppointment(session, {
      patientId: wl.patientId,
      doctorId: wl.doctorId,
      appointmentDate: wl.preferredDate,
      slotTime,
      source: 'reception',
      visitType: 'new',
      chiefComplaint: wl.notes || 'Promoted from waitlist',
    });
    wl.status = 'promoted';
    wl.updatedAt = nowISO();
    wl.updatedBy = session.userId;
    persistDb(db);
    return apt;
  },

  getQueueBoard(session: SessionContext, date?: string): QueueToken[] {
    const db = getDb();
    requirePermission(db, session, 'appointments.view', 'appointments');
    const targetDate = date || new Date().toISOString().slice(0, 10);
    return filterTenantRecords(session, db.queueTokens)
      .filter((q) => q.queueDate === targetDate && q.status !== 'cancelled' && q.status !== 'no_show')
      .sort((a, b) => {
        if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
        return a.issuedAt.localeCompare(b.issuedAt);
      });
  },

  recordVitals(
    session: SessionContext,
    input: {
      appointmentId: string;
      bpSystolic: number;
      bpDiastolic: number;
      pulseBpm: number;
      temperatureF: number;
      spo2Percent: number;
      weightKg: number;
      heightCm: number;
      painScore: number;
      triageNotes?: string;
    }
  ): Vitals {
    const db = getDb();
    requirePermission(db, session, 'appointments.update', 'appointments');
    const apt = db.appointments.find((a) => a.id === input.appointmentId && a.deletedAt === null);
    if (!apt) throw new NotFoundError('Appointment not found.');
    assertTenantScope(db, session, apt.tenantId, 'appointments', apt.id);

    if (input.painScore < 0 || input.painScore > 10) {
      throw new ValidationError('Pain score must be between 0 and 10.');
    }
    const ts = nowISO();
    const vit: Vitals = {
      id: generateId('vit'),
      tenantId: session.tenantId,
      branchId: apt.branchId,
      patientId: apt.patientId,
      appointmentId: apt.id,
      recordedAt: ts,
      recordedByName: session.userName,
      bpSystolic: input.bpSystolic,
      bpDiastolic: input.bpDiastolic,
      pulseBpm: input.pulseBpm,
      temperatureF: input.temperatureF,
      spo2Percent: input.spo2Percent,
      weightKg: input.weightKg,
      heightCm: input.heightCm,
      bmi: calculateBmi(input.weightKg, input.heightCm),
      painScore: input.painScore,
      triageNotes: input.triageNotes?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.vitals.unshift(vit);

    if (apt.status === 'arrived') {
      this.transitionAppointment(session, apt.id, 'triaged');
    } else {
      persistDb(db);
    }

    recordAudit(db, session, {
      action: 'create',
      resource: 'vitals',
      recordId: vit.id,
      summary: `Recorded triage vitals for ${apt.patientUhid} (BMI ${vit.bmi}, BP ${vit.bpSystolic}/${vit.bpDiastolic})`,
    });
    persistDb(db);
    return vit;
  },

  getOpdReports(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'opd_reports.view', 'opd_reports');
    const apts = filterTenantRecords(session, db.appointments);
    const schedules = filterTenantRecords(session, db.doctorSchedules);

    const waitMinutes = apts
      .filter((a) => a.arrivedAt && a.consultStartedAt)
      .map((a) =>
        Math.max(
          0,
          Math.round((new Date(a.consultStartedAt!).getTime() - new Date(a.arrivedAt!).getTime()) / 60000)
        )
      );
    const avgWaitMinutes =
      waitMinutes.length > 0
        ? Math.round(waitMinutes.reduce((acc, n) => acc + n, 0) / waitMinutes.length)
        : 0;

    const totalBooked = apts.length;
    const noShows = apts.filter((a) => a.status === 'no_show').length;
    const noShowRatePct = totalBooked > 0 ? Math.round((noShows / totalBooked) * 100) : 0;

    const sourceCounts: Record<BookingSource, number> = {
      reception: apts.filter((a) => a.source === 'reception').length,
      walk_in: apts.filter((a) => a.source === 'walk_in').length,
      phone: apts.filter((a) => a.source === 'phone').length,
      portal: apts.filter((a) => a.source === 'portal').length,
    };

    const doctorUtilisation = schedules.map((s) => {
      const docApts = apts.filter((a) => a.doctorId === s.doctorId && a.status !== 'cancelled');
      const completed = docApts.filter((a) => a.status === 'completed').length;
      const dailyCap = s.sessions.reduce(
        (sum, sess) =>
          sum + Math.floor((parseMinutes(sess.endTime) - parseMinutes(sess.startTime)) / s.slotLengthMinutes),
        0
      );
      return {
        doctorId: s.doctorId,
        doctorName: s.doctorName,
        departmentName: s.departmentName,
        booked: docApts.length,
        completed,
        dailySlotCapacity: dailyCap,
        utilisationPct: dailyCap > 0 ? Math.min(100, Math.round((docApts.length / dailyCap) * 100)) : 0,
      };
    });

    return {
      totalAppointments: totalBooked,
      avgWaitMinutes,
      noShowCount: noShows,
      noShowRatePct,
      sourceBreakdown: Object.entries(sourceCounts).map(([source, count]) => ({ source, count })),
      doctorUtilisation,
    };
  },
};
