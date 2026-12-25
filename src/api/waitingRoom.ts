import { NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Appointment, AppointmentStatus, QueuePriority, QueueToken } from '../types/opd';
import type { DoctorAvailabilityState } from '../types/integrations';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { nowISO } from '../utils/format';

export type WaitingRoomDisplayStatus =
  | 'waiting'
  | 'checked_in'
  | 'in_consultation'
  | 'completed'
  | 'cancelled';

export interface WaitingRoomEntry {
  appointmentId: string;
  appointmentNumber: string;
  tokenId?: string;
  tokenNumber: string;
  queuePosition: number;
  estimatedWaitMinutes: number;
  patientId: string;
  patientName: string;
  patientUhid: string;
  patientMobile?: string;
  doctorId: string;
  doctorName: string;
  departmentName: string;
  roomNumber: string;
  appointmentDate: string;
  slotTime: string;
  appointmentType: 'in_person' | 'teleconsultation';
  priority: QueuePriority;
  priorityRank: number;
  rawStatus: AppointmentStatus;
  displayStatus: WaitingRoomDisplayStatus;
  doctorAvailability: DoctorAvailabilityState['status'];
  teleconsultId?: string;
  teleconsultStatus?: string;
  meetingUrl?: string;
  consultJoinUrl?: string;
  roomCode?: string;
  chiefComplaint?: string;
  arrivedAt?: string;
  consultStartedAt?: string;
  completedAt?: string;
}

export interface WaitingRoomDoctorCard {
  doctorId: string;
  doctorName: string;
  departmentName: string;
  roomNumber: string;
  slotLengthMinutes: number;
  availability: DoctorAvailabilityState['status'];
  waitingCount: number;
  inConsultationCount: number;
  completedCount: number;
  nowServing?: WaitingRoomEntry;
  nextPatient?: WaitingRoomEntry;
}

export function mapToDisplayStatus(status: AppointmentStatus): WaitingRoomDisplayStatus {
  switch (status) {
    case 'booked':
      return 'waiting';
    case 'arrived':
    case 'triaged':
      return 'checked_in';
    case 'in_consultation':
      return 'in_consultation';
    case 'completed':
      return 'completed';
    case 'cancelled':
    case 'no_show':
      return 'cancelled';
    default:
      return 'waiting';
  }
}

function getPriorityInfo(apt: Appointment, patientAge: number, existing?: QueueToken): { priority: QueuePriority; rank: number } {
  if (existing) return { priority: existing.priority, rank: existing.priorityRank };
  if (apt.visitType === 'emergency') return { priority: 'emergency', rank: 1 };
  if (patientAge >= 60) return { priority: 'senior_citizen', rank: 2 };
  if (apt.visitType === 'follow_up') return { priority: 'follow_up', rank: 3 };
  return { priority: 'routine', rank: 4 };
}

function ensureRoomPermission(db: ReturnType<typeof getDb>, session: SessionContext) {
  if (
    hasPermission(session, 'appointments.view') ||
    hasPermission(session, 'clinical_notes.view') ||
    hasPermission(session, 'telemedicine.view') ||
    hasPermission(session, 'patient_portal.view')
  ) {
    return;
  }
  requirePermission(db, session, 'appointments.view', 'appointments');
}

export const waitingRoomApi = {
  getDoctorAvailabilityMap(session: SessionContext): Record<string, DoctorAvailabilityState['status']> {
    const db = getDb();
    ensureRoomPermission(db, session);
    const out: Record<string, DoctorAvailabilityState['status']> = {};
    for (const row of db.doctorAvailability ?? []) {
      if (row.tenantId === session.tenantId) {
        out[row.doctorId] = row.status;
      }
    }
    return out;
  },

  setDoctorAvailability(
    session: SessionContext,
    doctorId: string,
    status: DoctorAvailabilityState['status']
  ): DoctorAvailabilityState {
    const db = getDb();
    if (
      !hasPermission(session, 'appointments.update') &&
      !hasPermission(session, 'clinical_notes.create') &&
      session.userId !== doctorId
    ) {
      requirePermission(db, session, 'appointments.update', 'appointments');
    }
    const doctor = db.users.find((u) => u.id === doctorId && u.deletedAt === null);
    if (!doctor) throw new NotFoundError('Doctor not found.');
    if (!db.doctorAvailability) db.doctorAvailability = [];

    const ts = nowISO();
    const existing = db.doctorAvailability.find(
      (d) => d.tenantId === session.tenantId && d.doctorId === doctorId
    );
    if (existing) {
      existing.status = status;
      existing.updatedAt = ts;
      recordAudit(db, session, {
        action: 'update',
        resource: 'appointments',
        recordId: doctorId,
        summary: `Doctor availability for ${doctor.fullName} set to ${status}`,
      });
      persistDb(db);
      return existing;
    }

    const entry: DoctorAvailabilityState = {
      doctorId,
      doctorName: doctor.fullName,
      tenantId: session.tenantId,
      branchId: session.branchId,
      status,
      updatedAt: ts,
    };
    db.doctorAvailability.push(entry);
    recordAudit(db, session, {
      action: 'create',
      resource: 'appointments',
      recordId: doctorId,
      summary: `Doctor availability for ${doctor.fullName} set to ${status}`,
    });
    persistDb(db);
    return entry;
  },

  getOverview(session: SessionContext, date?: string) {
    const db = getDb();
    ensureRoomPermission(db, session);
    const targetDate = date || new Date().toISOString().slice(0, 10);

    const appointments = filterTenantRecords(session, db.appointments).filter(
      (a) => a.appointmentDate === targetDate
    );
    const tokens = filterTenantRecords(session, db.queueTokens).filter(
      (q) => q.queueDate === targetDate
    );
    const teleSessions = filterTenantRecords(session, db.teleconsultSessions).filter(
      (t) => t.scheduledDate === targetDate
    );
    const schedules = filterTenantRecords(session, db.doctorSchedules).filter((s) => s.isActive);
    const teleSchedules = filterTenantRecords(session, db.teleconsultSchedules).filter((s) => s.isActive);
    const patientsMap = new Map(filterTenantRecords(session, db.patients).map((p) => [p.id, p]));
    const availMap = new Map(
      (db.doctorAvailability ?? [])
        .filter((d) => d.tenantId === session.tenantId)
        .map((d) => [d.doctorId, d.status])
    );

    const tokenByApt = new Map(tokens.map((t) => [t.appointmentId, t]));
    const teleByApt = new Map(teleSessions.map((t) => [t.appointmentId, t]));
    const schByDoc = new Map(schedules.map((s) => [s.doctorId, s]));
    const teleSchByDoc = new Map(teleSchedules.map((s) => [s.doctorId, s]));

    // Build doctor metadata map from active schedules + appointments on date
    const doctorInfoMap = new Map<
      string,
      { doctorId: string; doctorName: string; departmentName: string; roomNumber: string; slotLengthMinutes: number }
    >();
    for (const sch of schedules) {
      doctorInfoMap.set(sch.doctorId, {
        doctorId: sch.doctorId,
        doctorName: sch.doctorName,
        departmentName: sch.departmentName,
        roomNumber: sch.roomNumber || 'OPD-1',
        slotLengthMinutes: sch.slotLengthMinutes || 15,
      });
    }
    for (const ts of teleSchedules) {
      if (!doctorInfoMap.has(ts.doctorId)) {
        doctorInfoMap.set(ts.doctorId, {
          doctorId: ts.doctorId,
          doctorName: ts.doctorName,
          departmentName: ts.departmentName,
          roomNumber: 'TELE',
          slotLengthMinutes: ts.slotLengthMinutes || 15,
        });
      }
    }
    for (const apt of appointments) {
      if (!doctorInfoMap.has(apt.doctorId)) {
        doctorInfoMap.set(apt.doctorId, {
          doctorId: apt.doctorId,
          doctorName: apt.doctorName,
          departmentName: apt.departmentName,
          roomNumber: apt.appointmentType === 'teleconsultation' ? 'TELE' : 'OPD',
          slotLengthMinutes: 15,
        });
      }
    }

    // Raw entries
    const entries: WaitingRoomEntry[] = appointments.map((apt) => {
      const tok = tokenByApt.get(apt.id);
      const tc = teleByApt.get(apt.id);
      const pat = patientsMap.get(apt.patientId);
      const sch = schByDoc.get(apt.doctorId);
      const { priority, rank } = getPriorityInfo(apt, pat?.ageYears ?? 30, tok);
      const docAvail: DoctorAvailabilityState['status'] =
        availMap.get(apt.doctorId) ??
        (appointments.some((a) => a.doctorId === apt.doctorId && a.status === 'in_consultation')
          ? 'in_consultation'
          : 'available');

      const effectiveStatus: AppointmentStatus =
        tc && tc.status === 'in_consultation'
          ? 'in_consultation'
          : tc && tc.status === 'completed'
            ? 'completed'
            : tc && tc.status === 'patient_waiting' && apt.status === 'booked'
              ? 'arrived'
              : apt.status;

      const aptNum = apt.id.slice(-6).toUpperCase();
      return {
        appointmentId: apt.id,
        appointmentNumber: `APT-${aptNum}`,
        tokenId: tok?.id,
        tokenNumber:
          tok?.tokenNumber ??
          `${apt.appointmentType === 'teleconsultation' ? 'T' : apt.departmentName.slice(0, 2).toUpperCase()}-${apt.slotTime.replace(':', '')}`,
        queuePosition: 0,
        estimatedWaitMinutes: 0,
        patientId: apt.patientId,
        patientName: apt.patientName,
        patientUhid: apt.patientUhid,
        patientMobile: pat?.mobile,
        doctorId: apt.doctorId,
        doctorName: apt.doctorName,
        departmentName: apt.departmentName,
        roomNumber:
          tok?.roomNumber ??
          sch?.roomNumber ??
          (apt.appointmentType === 'teleconsultation' ? 'Online Video' : 'OPD-1'),
        appointmentDate: apt.appointmentDate,
        slotTime: apt.slotTime,
        appointmentType: apt.appointmentType ?? (tc ? 'teleconsultation' : 'in_person'),
        priority,
        priorityRank: rank,
        rawStatus: effectiveStatus,
        displayStatus: mapToDisplayStatus(effectiveStatus),
        doctorAvailability: docAvail,
        teleconsultId: tc?.id,
        teleconsultStatus: tc?.status,
        meetingUrl: tc?.meetingUrl,
        consultJoinUrl: tc?.consultJoinUrl,
        roomCode: tc?.roomCode,
        chiefComplaint: apt.chiefComplaint,
        arrivedAt: apt.arrivedAt ?? tc?.patientJoinedAt,
        consultStartedAt: apt.consultStartedAt,
        completedAt: apt.completedAt ?? tc?.endedAt,
      };
    });

    // Compute per-doctor queue positions and estimated wait times
    const doctorCards: WaitingRoomDoctorCard[] = [];
    for (const doc of doctorInfoMap.values()) {
      const docEntries = entries
        .filter((e) => e.doctorId === doc.doctorId)
        .sort((a, b) => {
          const order: Record<WaitingRoomDisplayStatus, number> = {
            in_consultation: 0,
            checked_in: 1,
            waiting: 2,
            completed: 3,
            cancelled: 4,
          };
          if (order[a.displayStatus] !== order[b.displayStatus]) {
            return order[a.displayStatus] - order[b.displayStatus];
          }
          if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
          return (a.arrivedAt || a.slotTime).localeCompare(b.arrivedAt || b.slotTime);
        });

      const slotMins = doc.slotLengthMinutes || teleSchByDoc.get(doc.doctorId)?.slotLengthMinutes || 15;
      const nowServing = docEntries.find((e) => e.displayStatus === 'in_consultation');
      let pos = 0;
      for (const e of docEntries) {
        if (e.displayStatus === 'in_consultation') {
          e.queuePosition = 0;
          e.estimatedWaitMinutes = 0;
        } else if (e.displayStatus === 'checked_in' || e.displayStatus === 'waiting') {
          pos += 1;
          e.queuePosition = pos;
          e.estimatedWaitMinutes = (pos - (nowServing ? 0 : 1)) * slotMins + (nowServing ? Math.round(slotMins * 0.6) : 0);
        }
      }

      const waitingList = docEntries.filter(
        (e) => e.displayStatus === 'checked_in' || e.displayStatus === 'waiting'
      );
      const docAvail: DoctorAvailabilityState['status'] =
        availMap.get(doc.doctorId) ?? (nowServing ? 'in_consultation' : 'available');

      doctorCards.push({
        doctorId: doc.doctorId,
        doctorName: doc.doctorName,
        departmentName: doc.departmentName,
        roomNumber: doc.roomNumber,
        slotLengthMinutes: slotMins,
        availability: docAvail,
        waitingCount: waitingList.length,
        inConsultationCount: nowServing ? 1 : 0,
        completedCount: docEntries.filter((e) => e.displayStatus === 'completed').length,
        nowServing,
        nextPatient: waitingList[0],
      });
    }

    // Patient portal users see only their own family entries
    const visibleEntries =
      session.activeRoleCode === 'patient_portal'
        ? (() => {
            const user = db.users.find((u) => u.id === session.userId && u.deletedAt === null);
            const myIds = new Set(
              db.patients
                .filter(
                  (p) =>
                    p.tenantId === session.tenantId &&
                    p.deletedAt === null &&
                    (user ? p.mobile === user.mobile || p.email === user.email : p.id === session.userId)
                )
                .map((p) => p.id)
            );
            return entries.filter((e) => myIds.has(e.patientId));
          })()
        : entries;

    visibleEntries.sort((a, b) => {
      const order: Record<WaitingRoomDisplayStatus, number> = {
        in_consultation: 0,
        checked_in: 1,
        waiting: 2,
        completed: 3,
        cancelled: 4,
      };
      if (order[a.displayStatus] !== order[b.displayStatus]) {
        return order[a.displayStatus] - order[b.displayStatus];
      }
      if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
      return a.slotTime.localeCompare(b.slotTime);
    });

    const summary = {
      total: visibleEntries.length,
      waiting: visibleEntries.filter((e) => e.displayStatus === 'waiting').length,
      checkedIn: visibleEntries.filter((e) => e.displayStatus === 'checked_in').length,
      inConsultation: visibleEntries.filter((e) => e.displayStatus === 'in_consultation').length,
      completed: visibleEntries.filter((e) => e.displayStatus === 'completed').length,
      cancelled: visibleEntries.filter((e) => e.displayStatus === 'cancelled').length,
      online: visibleEntries.filter((e) => e.appointmentType === 'teleconsultation').length,
    };

    return {
      date: targetDate,
      entries: visibleEntries,
      doctors: doctorCards.sort((a, b) => a.doctorName.localeCompare(b.doctorName)),
      summary,
    };
  },

  addPatientToQueue(
    session: SessionContext,
    input: {
      patientId: string;
      doctorId: string;
      appointmentDate?: string;
      slotTime?: string;
      appointmentType?: 'in_person' | 'teleconsultation';
      visitType?: 'new' | 'follow_up' | 'emergency';
      chiefComplaint?: string;
      autoCheckIn?: boolean;
    }
  ): { appointment: Appointment; token: QueueToken } {
    const db = getDb();
    requirePermission(db, session, 'appointments.create', 'appointments');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const doctor = db.users.find((u) => u.id === input.doctorId && u.deletedAt === null);
    if (!doctor) throw new NotFoundError('Doctor not found.');

    const sch = db.doctorSchedules.find(
      (s) => s.tenantId === session.tenantId && s.doctorId === input.doctorId && s.deletedAt === null
    );
    const ts = nowISO();
    const queueDate = input.appointmentDate || ts.slice(0, 10);
    const slotTime = input.slotTime || ts.slice(11, 16);
    const visitType = input.visitType || 'new';
    const aptType = input.appointmentType || 'in_person';

    // Prevent duplicate active queue entry for same patient + doctor + date + slot
    const existingApt = db.appointments.find(
      (a) =>
        a.tenantId === session.tenantId &&
        a.patientId === patient.id &&
        a.doctorId === doctor.id &&
        a.appointmentDate === queueDate &&
        a.status !== 'completed' &&
        a.status !== 'cancelled' &&
        a.status !== 'no_show' &&
        a.deletedAt === null
    );
    if (existingApt) {
      throw new ValidationError(
        `${patient.fullName} is already in today's waiting queue for ${doctor.fullName} (${existingApt.status.replace('_', ' ')}).`
      );
    }

    const aptId = generateId('apt');
    const initialStatus: AppointmentStatus = input.autoCheckIn === false ? 'booked' : 'arrived';
    const apt: Appointment = {
      id: aptId,
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: sch?.branchId ?? session.branchId,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      doctorId: doctor.id,
      doctorName: doctor.fullName,
      departmentName: sch?.departmentName ?? doctor.departmentName ?? 'General Medicine',
      appointmentDate: queueDate,
      slotTime,
      source: 'walk_in',
      visitType,
      appointmentType: aptType,
      status: initialStatus,
      chiefComplaint: input.chiefComplaint?.trim() || 'Added via Digital Waiting Room',
      bookedAt: ts,
      arrivedAt: initialStatus === 'arrived' ? ts : undefined,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.appointments.unshift(apt);

    let priority: QueuePriority = 'routine';
    let priorityRank = 4;
    if (visitType === 'emergency') {
      priority = 'emergency';
      priorityRank = 1;
    } else if (patient.ageYears >= 60) {
      priority = 'senior_citizen';
      priorityRank = 2;
    } else if (visitType === 'follow_up') {
      priority = 'follow_up';
      priorityRank = 3;
    }

    const sameDayCount = db.queueTokens.filter(
      (q) => q.tenantId === session.tenantId && q.doctorId === doctor.id && q.queueDate === queueDate
    ).length;
    const prefix =
      priority === 'emergency' ? 'E' : aptType === 'teleconsultation' ? 'T' : apt.departmentName.slice(0, 2).toUpperCase();
    const token: QueueToken = {
      id: generateId('tok'),
      tenantId: session.tenantId,
      hospitalId: apt.hospitalId,
      branchId: apt.branchId,
      appointmentId: apt.id,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      doctorId: doctor.id,
      doctorName: doctor.fullName,
      roomNumber: aptType === 'teleconsultation' ? 'Online Video' : sch?.roomNumber ?? 'OPD-1',
      tokenNumber: `${prefix}-${String(sameDayCount + 1).padStart(2, '0')}`,
      priority,
      priorityRank,
      queueDate,
      status: initialStatus,
      issuedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.queueTokens.push(token);

    recordAudit(db, session, {
      action: 'create',
      resource: 'appointments',
      recordId: apt.id,
      summary: `Added ${patient.fullName} (${token.tokenNumber}) to Digital Waiting Room for ${doctor.fullName}`,
    });
    persistDb(db);
    return { appointment: apt, token };
  },

  updateQueueStatus(
    session: SessionContext,
    appointmentId: string,
    targetStatus: WaitingRoomDisplayStatus,
    reason?: string
  ): Appointment {
    const db = getDb();
    if (!hasPermission(session, 'appointments.update') && !hasPermission(session, 'clinical_notes.create')) {
      requirePermission(db, session, 'appointments.update', 'appointments');
    }
    const apt = db.appointments.find((a) => a.id === appointmentId && a.deletedAt === null);
    if (!apt) throw new NotFoundError('Appointment not found.');
    assertTenantScope(db, session, apt.tenantId, 'appointments', apt.id);

    const statusMap: Record<WaitingRoomDisplayStatus, AppointmentStatus> = {
      waiting: 'booked',
      checked_in: 'arrived',
      in_consultation: 'in_consultation',
      completed: 'completed',
      cancelled: 'cancelled',
    };
    const nextRaw = statusMap[targetStatus];
    const ts = nowISO();

    apt.status = nextRaw;
    apt.updatedAt = ts;
    apt.updatedBy = session.userId;
    apt.version += 1;
    if (nextRaw === 'arrived' && !apt.arrivedAt) apt.arrivedAt = ts;
    if (nextRaw === 'in_consultation' && !apt.consultStartedAt) apt.consultStartedAt = ts;
    if (nextRaw === 'completed') apt.completedAt = ts;
    if (nextRaw === 'cancelled' && reason?.trim()) apt.cancelledReason = reason.trim();

    // Ensure token exists when checking in or starting consultation
    let tok = db.queueTokens.find(
      (q) => q.tenantId === session.tenantId && q.appointmentId === apt.id && q.deletedAt === null
    );
    if (!tok && (nextRaw === 'arrived' || nextRaw === 'in_consultation')) {
      const sch = db.doctorSchedules.find(
        (s) => s.tenantId === session.tenantId && s.doctorId === apt.doctorId && s.deletedAt === null
      );
      const count = db.queueTokens.filter(
        (q) => q.tenantId === session.tenantId && q.doctorId === apt.doctorId && q.queueDate === apt.appointmentDate
      ).length;
      tok = {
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
        roomNumber: apt.appointmentType === 'teleconsultation' ? 'Online Video' : sch?.roomNumber ?? 'OPD-1',
        tokenNumber: `${apt.departmentName.slice(0, 2).toUpperCase()}-${String(count + 1).padStart(2, '0')}`,
        priority: apt.visitType === 'emergency' ? 'emergency' : apt.visitType === 'follow_up' ? 'follow_up' : 'routine',
        priorityRank: apt.visitType === 'emergency' ? 1 : apt.visitType === 'follow_up' ? 3 : 4,
        queueDate: apt.appointmentDate,
        status: nextRaw,
        issuedAt: ts,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.queueTokens.push(tok);
    } else if (tok) {
      tok.status = nextRaw;
      tok.updatedAt = ts;
      tok.updatedBy = session.userId;
      tok.version += 1;
    }

    // Keep linked teleconsultation session synced
    const tc = db.teleconsultSessions.find(
      (t) => t.tenantId === session.tenantId && t.appointmentId === apt.id && t.deletedAt === null
    );
    if (tc) {
      if (nextRaw === 'in_consultation') {
        tc.status = 'in_consultation';
        tc.doctorJoinedAt = tc.doctorJoinedAt ?? ts;
      } else if (nextRaw === 'completed') {
        tc.status = 'completed';
        tc.endedAt = ts;
      } else if (nextRaw === 'cancelled') {
        tc.status = 'cancelled';
        tc.cancellationReason = reason?.trim() || 'Cancelled from Waiting Room';
      } else if (nextRaw === 'arrived' && tc.status === 'booked') {
        tc.status = 'patient_waiting';
        tc.patientJoinedAt = tc.patientJoinedAt ?? ts;
      }
      tc.updatedAt = ts;
      tc.updatedBy = session.userId;
      tc.version += 1;
    }

    // Sync doctor availability state
    if (!db.doctorAvailability) db.doctorAvailability = [];
    const avail = db.doctorAvailability.find(
      (d) => d.tenantId === session.tenantId && d.doctorId === apt.doctorId
    );
    if (nextRaw === 'in_consultation') {
      if (avail) {
        avail.status = 'in_consultation';
        avail.updatedAt = ts;
      } else {
        db.doctorAvailability.push({
          doctorId: apt.doctorId,
          doctorName: apt.doctorName,
          tenantId: session.tenantId,
          branchId: apt.branchId,
          status: 'in_consultation',
          updatedAt: ts,
        });
      }
    } else if (nextRaw === 'completed' || nextRaw === 'cancelled') {
      const stillActive = db.appointments.some(
        (a) =>
          a.tenantId === session.tenantId &&
          a.doctorId === apt.doctorId &&
          a.id !== apt.id &&
          a.status === 'in_consultation' &&
          a.deletedAt === null
      );
      if (!stillActive && avail && avail.status === 'in_consultation') {
        avail.status = 'available';
        avail.updatedAt = ts;
      }
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'appointments',
      recordId: apt.id,
      summary: `Waiting Room status for ${apt.patientName} -> ${targetStatus}`,
      reason,
    });
    persistDb(db);
    return apt;
  },

  callNextPatient(
    session: SessionContext,
    doctorId: string,
    date?: string,
    completeCurrent = false
  ): WaitingRoomEntry {
    const overview = this.getOverview(session, date);
    const docCard = overview.doctors.find((d) => d.doctorId === doctorId);
    if (!docCard) {
      throw new NotFoundError('Doctor not found in today\'s queue.');
    }

    if (docCard.nowServing) {
      if (completeCurrent) {
        this.updateQueueStatus(session, docCard.nowServing.appointmentId, 'completed');
      } else {
        throw new ValidationError(
          `Currently consulting ${docCard.nowServing.patientName} (${docCard.nowServing.tokenNumber}). Complete the current consultation first.`
        );
      }
    }

    // Re-read after optional completion
    const refreshed = this.getOverview(session, date);
    const next = refreshed.entries.find(
      (e) =>
        e.doctorId === doctorId &&
        (e.displayStatus === 'checked_in' || e.displayStatus === 'waiting')
    );
    if (!next) {
      throw new ValidationError(`No waiting patients in queue for ${docCard.doctorName}.`);
    }

    this.updateQueueStatus(session, next.appointmentId, 'in_consultation');
    return {
      ...next,
      rawStatus: 'in_consultation',
      displayStatus: 'in_consultation',
      doctorAvailability: 'in_consultation',
    };
  },
};
