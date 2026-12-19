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
import { emrApi } from './emr';
import { TELECONSULT_TRANSITIONS, assertTransition } from '../utils/stateMachine';
import { nowISO } from '../utils/format';
import { TELEMEDICINE_LEGAL_DISCLAIMER } from './seedStep9b';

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

function resolvePortalPatients(db: HmsDatabase, session: SessionContext): Patient[] {
  const user = db.users.find((u) => u.id === session.userId && u.deletedAt === null);
  const primary =
    db.patients.find(
      (p) =>
        p.tenantId === session.tenantId &&
        p.deletedAt === null &&
        !p.mergedIntoPatientId &&
        (user ? p.mobile === user.mobile || p.id === 'pat-arogya-1' : p.id === session.userId)
    ) ??
    db.patients.find((p) => p.tenantId === session.tenantId && p.deletedAt === null && !p.mergedIntoPatientId);
  if (!primary) return [];
  return db.patients.filter(
    (p) =>
      p.tenantId === session.tenantId &&
      p.deletedAt === null &&
      !p.mergedIntoPatientId &&
      (p.id === primary.id || p.mobile === primary.mobile)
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

function assertParticipantAccess(
  db: HmsDatabase,
  session: SessionContext,
  tc: TeleconsultSession
): 'doctor' | 'patient' {
  assertTenantScope(db, session, tc.tenantId, 'telemedicine', tc.id);
  if (session.activeRoleCode === 'patient_portal') {
    const family = resolvePortalPatients(db, session);
    const pat = family.find((f) => f.id === tc.patientId);
    if (!pat) {
      throw new ForbiddenError('Access denied: Only the linked patient or authorized minor guardian may access this room.');
    }
    if (!hasActiveMinorConsent(db, session.tenantId, pat)) {
      throw new ForbiddenError('Access denied: Active guardian consent is required for minor teleconsultation.');
    }
    return 'patient';
  }
  if (
    (session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident') &&
    session.userId === tc.doctorId
  ) {
    return 'doctor';
  }
  throw new ForbiddenError(
    'Access denied: Only the assigned doctor and the linked patient (or authorized guardian) may join this consultation room.'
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

export interface TeleconsultSlotOption {
  time: string;
  available: boolean;
  sessionLabel: string;
}

export const telemedicineApi = {
  getWorkspaceData(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');
    const schedules = filterTenantRecords(session, db.teleconsultSchedules).filter((s) => s.isActive);
    let sessions = filterTenantRecords(session, db.teleconsultSessions).sort((a, b) =>
      `${b.scheduledDate} ${b.slotTime}`.localeCompare(`${a.scheduledDate} ${a.slotTime}`)
    );

    if (session.activeRoleCode === 'patient_portal') {
      const familyIds = new Set(resolvePortalPatients(db, session).map((p) => p.id));
      sessions = sessions.filter((s) => familyIds.has(s.patientId));
    }

    const policy = getOrEnsureTenantPolicy(db, session);
    const notifications = filterTenantRecords(session, db.teleconsultNotifications)
      .filter((n) =>
        session.activeRoleCode === 'patient_portal'
          ? resolvePortalPatients(db, session).some((p) => p.id === n.recipientPatientId)
          : true
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const reports = telemedicineApi.getTelemedicineReports(session);

    return {
      schedules,
      sessions,
      policy,
      notifications,
      reports,
    };
  },

  getAvailableSlots(session: SessionContext, doctorId: string, date: string): TeleconsultSlotOption[] {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');
    const sch = db.teleconsultSchedules.find(
      (s) => s.tenantId === session.tenantId && s.doctorId === doctorId && s.isActive && s.deletedAt === null
    );
    if (!sch) return [];
    const d = new Date(`${date}T00:00:00`);
    const dayName = WEEKDAYS[d.getDay()];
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
      workingDays: DayOfWeek[];
      sessions: { label: string; startTime: string; endTime: string }[];
      slotLengthMinutes: number;
      maxSlotsPerSession: number;
      feePaise: number;
      isActive: boolean;
    }
  ): TeleconsultSchedule {
    const db = getDb();
    if (!hasPermission(session, 'telemedicine.approve') && session.activeRoleCode !== 'doctor') {
      requirePermission(db, session, 'telemedicine.approve', 'telemedicine');
    }
    if (input.slotLengthMinutes < 5 || input.feePaise < 0) {
      throw new ValidationError('Slot length must be at least 5 minutes and fee cannot be negative.');
    }
    const ts = nowISO();

    if (input.scheduleId) {
      const sch = db.teleconsultSchedules.find((s) => s.id === input.scheduleId && s.deletedAt === null);
      if (!sch) throw new NotFoundError('Teleconsultation schedule not found.');
      assertTenantScope(db, session, sch.tenantId, 'telemedicine', sch.id);
      Object.assign(sch, {
        workingDays: input.workingDays,
        sessions: input.sessions,
        slotLengthMinutes: input.slotLengthMinutes,
        maxSlotsPerSession: input.maxSlotsPerSession,
        feePaise: input.feePaise,
        isActive: input.isActive,
        updatedAt: ts,
        updatedBy: session.userId,
        version: sch.version + 1,
      });
      recordAudit(db, session, {
        action: 'update',
        resource: 'telemedicine',
        recordId: sch.id,
        summary: `Updated teleconsultation schedule for ${sch.doctorName} (Fee: ₹${(sch.feePaise / 100).toFixed(0)})`,
      });
      persistDb(db);
      return sch;
    }

    const docMem = db.memberships.find(
      (m) =>
        m.userId === input.doctorId &&
        m.tenantId === session.tenantId &&
        m.deletedAt === null &&
        m.isActive &&
        m.status !== 'revoked'
    );
    const doc = db.users.find(
      (u) =>
        u.id === input.doctorId &&
        u.deletedAt === null &&
        (u.tenantId === session.tenantId || Boolean(docMem))
    );
    if (!doc) throw new NotFoundError('Doctor not found in tenant.');
    const sch: TeleconsultSchedule = {
      id: generateId('telsch'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      doctorId: doc.id,
      doctorName: doc.fullName,
      departmentName: docMem?.departmentName ?? doc.departmentName ?? 'General Medicine',
      workingDays: input.workingDays,
      sessions: input.sessions,
      slotLengthMinutes: input.slotLengthMinutes,
      maxSlotsPerSession: input.maxSlotsPerSession,
      teleconsultServiceId: `srv-${session.tenantId}-tele-1`,
      feePaise: input.feePaise,
      isActive: input.isActive,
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
      summary: `Created teleconsultation schedule for ${doc.fullName}`,
    });
    persistDb(db);
    return sch;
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

    const sch = db.teleconsultSchedules.find(
      (s) => s.tenantId === session.tenantId && s.doctorId === input.doctorId && s.isActive && s.deletedAt === null
    );
    if (!sch) throw new NotFoundError('Doctor has no active teleconsultation schedule.');

    const policy = getOrEnsureTenantPolicy(db, session);
    if (input.isFirstConsult && !policy.allowFirstConsultRoutine) {
      throw new ValidationError(
        'Tenant UNVERIFIED teleconsultation policy currently restricts first-time consultations to in-person visits.'
      );
    }

    const slots = telemedicineApi.getAvailableSlots(session, input.doctorId, input.scheduledDate);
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
    const pv = srv
      ? db.priceVersions.find((p) => p.serviceId === srv.id && p.priceList === patient.payerClass && p.isCurrent) ??
        db.priceVersions.find((p) => p.serviceId === srv.id && p.priceList === 'cash' && p.isCurrent)
      : undefined;
    const feePaise = pv?.amountPaise ?? sch.feePaise;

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
        priceVersionId: pv?.id,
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
    if (session.activeRoleCode === 'patient_portal') {
      assertParticipantAccess(db, session, tc);
      if (input.outcome !== 'cancelled') {
        throw new ForbiddenError('Patients may only cancel upcoming sessions.');
      }
    } else if (session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident') {
      if (tc.doctorId !== session.userId) {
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

  getRoomContext(session: SessionContext, teleconsultId: string) {
    const db = getDb();
    requirePermission(db, session, 'telemedicine.view', 'telemedicine');
    const tc = db.teleconsultSessions.find((t) => t.id === teleconsultId && t.deletedAt === null);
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
