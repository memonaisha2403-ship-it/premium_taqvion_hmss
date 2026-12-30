import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { LanguageCode, SessionContext } from '../types/auth';
import type { BillingDocument, PaymentRecord } from '../types/billing';
import type { Appointment, QueueToken } from '../types/opd';
import type { Consent, ConsentType, Patient } from '../types/patient';
import type { PatientPortalPreferences } from '../types/step9';
import {
  allocateNumber,
  generateId,
  getDb,
  persistDb,
  replaceDbFromServer,
  saveStoredSession,
  type HmsDatabase,
} from './store';
import { recordAudit, requirePermission } from './guard';
import { nowISO } from '../utils/format';
import { isScheduleBookable } from './doctorDirectory';
import { formatHospitalAddressLine } from './lis';
import type { LabReportVersion } from '../types/lis';

function isProductionRuntime(): boolean {
  const viteProd =
    typeof import.meta !== 'undefined' &&
    Boolean((import.meta as { env?: { PROD?: boolean } }).env?.PROD);
  const nodeProd =
    typeof process !== 'undefined' && process.env?.NODE_ENV === 'production';
  return viteProd || nodeProd;
}

function last10Digits(raw: string | undefined | null): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits.slice(-10);
}

function resolveFamilyPatients(db: HmsDatabase, session: SessionContext): { primary: Patient; family: Patient[] } {
  const directById = db.patients.find(
    (p) =>
      p.tenantId === session.tenantId &&
      p.deletedAt === null &&
      !p.mergedIntoPatientId &&
      p.id === session.userId
  );

  const user = !directById
    ? db.users.find((u) => u.id === session.userId && u.tenantId === session.tenantId && u.deletedAt === null)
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

  if (!primary) {
    throw new NotFoundError('No patient profile linked to this portal session.');
  }

  const primaryMobile10 = last10Digits(primary.mobile);
  const family = db.patients.filter(
    (p) =>
      p.tenantId === session.tenantId &&
      p.deletedAt === null &&
      !p.mergedIntoPatientId &&
      (p.id === primary.id || (Boolean(primaryMobile10) && last10Digits(p.mobile) === primaryMobile10))
  );

  return { primary, family };
}

function assertPortalPatientAccess(
  db: HmsDatabase,
  session: SessionContext,
  patientId?: string
): { primary: Patient; family: Patient[]; activePatient: Patient; guardianConsentBlocked: boolean } {
  const { primary, family } = resolveFamilyPatients(db, session);
  const activePatient = patientId ? family.find((f) => f.id === patientId) : primary;
  if (!activePatient) {
    throw new ForbiddenError('Access denied: You may only access linked family profiles.');
  }

  let guardianConsentBlocked = false;
  if (activePatient.ageYears < 18) {
    const hasGuardian = Boolean(activePatient.guardianName?.trim());
    const activeMinorConsent = db.consents.some(
      (c) =>
        c.tenantId === session.tenantId &&
        c.patientId === activePatient.id &&
        (c.consentType === 'treatment' || c.consentType === 'data_sharing') &&
        c.status === 'active' &&
        c.deletedAt === null
    );
    guardianConsentBlocked = !hasGuardian || !activeMinorConsent;
  }

  return { primary, family, activePatient, guardianConsentBlocked };
}

export const patientPortalApi = {
  /** @deprecated Disabled in production. Use backend /api/v1/auth/patient/send-otp via patientOtpClient. */
  requestDemoOtp(mobileRaw: string): { challengeId: string; mobile: string; demoOtpCode: string; patientName: string; uhid: string } {
    if (isProductionRuntime()) {
      throw new ForbiddenError('SMS service is currently unavailable. Please contact the hospital.');
    }
    const db = getDb();
    const mobile = mobileRaw.trim();
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      throw new ValidationError('Enter a valid 10-digit Indian mobile number.');
    }
    const patient = db.patients.find((p) => p.mobile === mobile && p.deletedAt === null && !p.mergedIntoPatientId);
    if (!patient) {
      throw new NotFoundError('No registered patient found with this mobile number. Try demo 9825099001.');
    }
    const otpCode = '482910';
    const challenge = {
      id: generateId('otp'),
      mobile,
      otpCode,
      patientId: patient.id,
      tenantId: patient.tenantId,
      expiresAt: new Date(Date.now() + 10 * 60000).toISOString(),
      verified: false,
    };
    db.otpChallenges.unshift(challenge);
    persistDb(db);
    return {
      challengeId: challenge.id,
      mobile,
      demoOtpCode: otpCode,
      patientName: patient.fullName,
      uhid: patient.uhid,
    };
  },

  /** @deprecated Disabled in production. Use backend /api/v1/auth/patient/verify-otp via patientOtpClient. */
  verifyDemoOtpLogin(mobileRaw: string, otpCodeRaw: string): SessionContext {
    if (isProductionRuntime()) {
      throw new ForbiddenError('SMS service is currently unavailable. Please contact the hospital.');
    }
    const db = getDb();
    const mobile = mobileRaw.trim();
    const otp = otpCodeRaw.trim();
    const now = nowISO();
    const challenge = db.otpChallenges.find(
      (c) => c.mobile === mobile && c.otpCode === otp && !c.verified && c.expiresAt >= now
    );
    if (!challenge) {
      throw new ValidationError('Invalid or expired demo OTP code.');
    }
    const patient = db.patients.find((p) => p.id === challenge.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient record not found.');

    const portalRole = db.roles.find((r) => r.tenantId === patient.tenantId && r.code === 'patient_portal');
    if (!portalRole) throw new ForbiddenError('Patient Portal role is not configured for this hospital.');

    const linkedUser = db.users.find(
      (u) => u.tenantId === patient.tenantId && u.mobile === mobile && u.isActive && u.deletedAt === null
    );

    challenge.verified = true;
    const session: SessionContext = {
      userId: linkedUser?.id ?? patient.id,
      userName: `${patient.fullName} (Portal)`,
      userEmail: linkedUser?.email ?? patient.email ?? `${patient.uhid}@portal.taqvion.in`,
      tenantId: patient.tenantId,
      hospitalId: patient.hospitalId,
      branchId: patient.branchId,
      allowedBranchIds: [patient.branchId],
      activeRoleId: portalRole.id,
      activeRoleCode: portalRole.code,
      activeRoleName: portalRole.name,
      availableRoleIds: [portalRole.id],
      permissions: [...portalRole.permissions],
      isSuperAdmin: false,
      loginAt: now,
    };

    recordAudit(db, session, {
      action: 'login',
      resource: 'patient_portal',
      recordId: patient.id,
      summary: `Patient Portal OTP login for ${patient.fullName} (${patient.uhid})`,
    });
    persistDb(db);
    saveStoredSession(session);
    return session;
  },

  getPortalDashboard(session: SessionContext, selectedPatientId?: string) {
    const db = getDb();
    requirePermission(db, session, 'patient_portal.view', 'patient_portal');
    const { primary, family, activePatient, guardianConsentBlocked } = assertPortalPatientAccess(
      db,
      session,
      selectedPatientId
    );

    const today = nowISO().slice(0, 10);
    const appointments = db.appointments
      .filter((a) => a.tenantId === session.tenantId && a.patientId === activePatient.id && a.deletedAt === null)
      .sort((a, b) => `${b.appointmentDate} ${b.slotTime}`.localeCompare(`${a.appointmentDate} ${a.slotTime}`));

    // Live queue status for active appointment today
    const activeToken: QueueToken | undefined = db.queueTokens.find(
      (q) =>
        q.tenantId === session.tenantId &&
        q.patientId === activePatient.id &&
        q.queueDate === today &&
        q.status !== 'completed' &&
        q.status !== 'cancelled' &&
        q.deletedAt === null
    );
    let peopleAhead = 0;
    if (activeToken) {
      peopleAhead = db.queueTokens.filter(
        (q) =>
          q.tenantId === session.tenantId &&
          q.doctorId === activeToken.doctorId &&
          q.queueDate === today &&
          q.status !== 'completed' &&
          q.status !== 'cancelled' &&
          q.deletedAt === null &&
          q.tokenNumber < activeToken.tokenNumber
      ).length;
    }

    // STRICT SAFETY GATE: Patients see ONLY released lab reports, final radiology, signed Rx, and signed discharge summaries
    const releasedLabReports = guardianConsentBlocked
      ? []
      : db.labReportVersions
          .filter(
            (r) =>
              r.tenantId === session.tenantId &&
              r.hospitalId === activePatient.hospitalId &&
              r.patientId === activePatient.id &&
              r.status === 'released' &&
              !r.isDraftPreview &&
              r.deletedAt === null
          )
          .sort((a, b) => b.releasedAt.localeCompare(a.releasedAt));

    const releasedRadReports = guardianConsentBlocked
      ? []
      : db.radOrders
          .filter(
            (r) =>
              r.tenantId === session.tenantId &&
              r.patientId === activePatient.id &&
              r.status === 'final' &&
              r.deletedAt === null
          )
          .map((r) => ({
            ...r,
            reportVersions: r.reportVersions.filter((v) => v.stage === 'final'),
          }))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const signedPrescriptions = guardianConsentBlocked
      ? []
      : db.prescriptions
          .filter(
            (rx) =>
              rx.tenantId === session.tenantId &&
              rx.patientId === activePatient.id &&
              rx.status === 'signed' &&
              rx.deletedAt === null
          )
          .sort((a, b) => (b.signedAt ?? b.createdAt).localeCompare(a.signedAt ?? a.createdAt));

    const signedDischargeSummaries = guardianConsentBlocked
      ? []
      : db.dischargeSummaries
          .filter(
            (ds) =>
              ds.tenantId === session.tenantId &&
              ds.patientId === activePatient.id &&
              ds.status === 'signed' &&
              ds.deletedAt === null
          )
          .sort((a, b) => (b.signedAt ?? b.createdAt).localeCompare(a.signedAt ?? a.createdAt));

    const bills: BillingDocument[] = db.billingDocuments
      .filter(
        (b) =>
          b.tenantId === session.tenantId &&
          b.patientId === activePatient.id &&
          b.status !== 'cancelled_by_credit_note' &&
          b.deletedAt === null
      )
      .sort((a, b) => b.billedAt.localeCompare(a.billedAt));

    const payments: PaymentRecord[] = db.paymentRecords
      .filter((p) => p.tenantId === session.tenantId && p.patientId === activePatient.id && p.deletedAt === null)
      .sort((a, b) => b.collectedAt.localeCompare(a.collectedAt));

    const consents: Consent[] = db.consents
      .filter((c) => c.tenantId === session.tenantId && c.patientId === activePatient.id && c.deletedAt === null)
      .sort((a, b) => b.grantedAt.localeCompare(a.grantedAt));

    const feedbackTickets = db.grievanceTickets
      .filter((g) => g.tenantId === session.tenantId && g.patientId === activePatient.id && g.deletedAt === null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const doctors = db.doctorSchedules.filter(
      (s) =>
        s.tenantId === session.tenantId &&
        s.branchId === activePatient.branchId &&
        s.deletedAt === null &&
        isScheduleBookable(db, session.tenantId, s)
    );

    const preferences: PatientPortalPreferences = db.patientPortalPrefs.find(
      (pr) => pr.patientId === primary.id
    ) ?? {
      patientId: primary.id,
      language: 'en',
      largeText: false,
      lowBandwidth: false,
      updatedAt: nowISO(),
    };

    const branch = db.branches.find((b) => b.id === activePatient.branchId);
    const hospital = db.hospitals.find((h) => h.id === activePatient.hospitalId);

    const activeQueueApt = activeToken
      ? appointments.find((a) => a.id === activeToken.appointmentId)
      : undefined;

    return {
      primaryPatient: primary,
      familyProfiles: family,
      activePatient,
      guardianConsentBlocked,
      hospitalName: hospital?.name ?? 'Arogya Care Hospital',
      hospitalMeta: {
        name: hospital?.name ?? 'Arogya Care Hospital',
        phone: hospital?.phone,
        email: hospital?.email,
        addressLine: formatHospitalAddressLine(hospital?.address),
        letterhead: hospital?.letterhead,
      },
      branchName: branch?.name ?? 'Ahmedabad Main',
      appointments,
      queueStatus: activeToken
        ? {
            tokenNumber: activeToken.tokenNumber,
            doctorName: activeToken.doctorName,
            departmentName: activeQueueApt?.departmentName ?? `Room ${activeToken.roomNumber}`,
            status: activeToken.status,
            peopleAhead,
            estimatedWaitMinutes: peopleAhead * 12,
          }
        : null,
      releasedLabReports,
      releasedRadReports,
      signedPrescriptions,
      signedDischargeSummaries,
      bills,
      payments,
      consents,
      feedbackTickets,
      doctors,
      preferences,
    };
  },

  getPatientLabReportForPrint(
    session: SessionContext,
    selectedPatientId: string | undefined,
    reportId: string
  ): LabReportVersion {
    const db = getDb();
    requirePermission(db, session, 'patient_portal.view', 'patient_portal');
    const { activePatient, guardianConsentBlocked } = assertPortalPatientAccess(
      db,
      session,
      selectedPatientId
    );
    if (guardianConsentBlocked) {
      throw new ForbiddenError('Guardian consent is required to view this minor family member’s lab report.');
    }
    const report = db.labReportVersions.find((r) => r.id === reportId && r.deletedAt === null);
    if (!report) {
      throw new NotFoundError('Released laboratory report not found.');
    }
    if (
      report.tenantId !== session.tenantId ||
      report.hospitalId !== activePatient.hospitalId ||
      report.patientId !== activePatient.id
    ) {
      throw new ForbiddenError('Access denied: This laboratory report does not belong to the selected patient profile.');
    }
    if (report.status !== 'released' || report.isDraftPreview) {
      throw new ForbiddenError('Access denied: Only hospital-released laboratory reports are accessible in the Patient Portal.');
    }
    return report;
  },

  bookAppointment(
    session: SessionContext,
    input: { patientId: string; doctorId: string; appointmentDate: string; slotTime: string; chiefComplaint?: string }
  ): Appointment {
    const db = getDb();
    requirePermission(db, session, 'patient_portal.create', 'patient_portal');
    const { activePatient, guardianConsentBlocked } = assertPortalPatientAccess(db, session, input.patientId);

    if (guardianConsentBlocked) {
      throw new ValidationError('Guardian consent is required or was revoked for this minor family profile.');
    }
    const treatmentRevoked = db.consents.some(
      (c) =>
        c.tenantId === session.tenantId &&
        c.patientId === activePatient.id &&
        c.consentType === 'treatment' &&
        c.status === 'revoked' &&
        c.deletedAt === null
    );
    const hasActiveTreatment = db.consents.some(
      (c) =>
        c.tenantId === session.tenantId &&
        c.patientId === activePatient.id &&
        c.consentType === 'treatment' &&
        c.status === 'active' &&
        c.deletedAt === null
    );
    if (treatmentRevoked && !hasActiveTreatment) {
      throw new ValidationError('Appointment booking blocked: Treatment consent is currently revoked. Re-grant in Consent Centre.');
    }

    const sch =
      db.doctorSchedules.find(
        (s) =>
          s.tenantId === session.tenantId &&
          s.doctorId === input.doctorId &&
          s.branchId === activePatient.branchId &&
          s.deletedAt === null
      ) ??
      db.doctorSchedules.find(
        (s) => s.tenantId === session.tenantId && s.doctorId === input.doctorId && s.deletedAt === null
      );
    if (!sch) throw new NotFoundError('Doctor schedule not found.');
    if (!isScheduleBookable(db, session.tenantId, sch)) {
      throw new ValidationError(`Doctor "${sch.doctorName}" is currently inactive or unavailable for booking.`);
    }

    const leave = db.doctorLeaves.find(
      (l) =>
        l.tenantId === session.tenantId &&
        l.date === input.appointmentDate &&
        (l.doctorId === input.doctorId || l.kind === 'holiday') &&
        l.deletedAt === null
    );
    if (leave) throw new ValidationError(`Doctor is unavailable on ${input.appointmentDate}: ${leave.reason}`);

    const slotTaken = db.appointments.filter(
      (a) =>
        a.tenantId === session.tenantId &&
        a.doctorId === sch.doctorId &&
        a.appointmentDate === input.appointmentDate &&
        a.slotTime === input.slotTime &&
        a.status !== 'cancelled' &&
        a.deletedAt === null
    );
    if (slotTaken.some((a) => a.patientId === activePatient.id)) {
      throw new ValidationError(`You already have a booking for ${input.slotTime} on ${input.appointmentDate}.`);
    }
    if (slotTaken.length >= 1 + sch.overbookLimit) {
      throw new ValidationError(`Slot ${input.slotTime} is full. Please select another slot.`);
    }

    const ts = nowISO();
    const apt: Appointment = {
      id: generateId('apt'),
      tenantId: session.tenantId,
      hospitalId: sch.hospitalId,
      branchId: sch.branchId,
      patientId: activePatient.id,
      patientName: activePatient.fullName,
      patientUhid: activePatient.uhid,
      doctorId: sch.doctorId,
      doctorName: sch.doctorName,
      departmentName: sch.departmentName,
      appointmentDate: input.appointmentDate,
      slotTime: input.slotTime,
      source: 'portal',
      visitType: 'follow_up',
      status: 'booked',
      chiefComplaint: input.chiefComplaint?.trim() || 'Booked via Patient Portal PWA',
      bookedAt: ts,
      isOverbooked: slotTaken.length >= 1,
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
      resource: 'patient_portal',
      recordId: apt.id,
      summary: `Patient Portal booked ${apt.appointmentDate} ${apt.slotTime} with ${sch.doctorName}`,
    });
    persistDb(db);
    return apt;
  },

  cancelAppointment(session: SessionContext, appointmentId: string, reason = 'Cancelled by patient in portal'): Appointment {
    const db = getDb();
    requirePermission(db, session, 'patient_portal.update', 'patient_portal');
    const { family } = resolveFamilyPatients(db, session);
    const apt = db.appointments.find((a) => a.id === appointmentId && a.deletedAt === null);
    if (!apt) throw new NotFoundError('Appointment not found.');
    if (!family.some((f) => f.id === apt.patientId)) {
      throw new ForbiddenError('Cannot cancel another patient appointment.');
    }
    if (apt.status === 'completed' || apt.status === 'in_consultation') {
      throw new ValidationError(`Cannot cancel appointment in status "${apt.status}".`);
    }
    apt.status = 'cancelled';
    apt.cancelledReason = reason.trim();
    apt.updatedAt = nowISO();
    apt.version += 1;
    recordAudit(db, session, {
      action: 'update',
      resource: 'patient_portal',
      recordId: apt.id,
      summary: `Patient Portal cancelled appointment ${apt.appointmentDate} ${apt.slotTime}`,
    });
    persistDb(db);
    return apt;
  },

  payBillWithUpiPlaceholder(
    session: SessionContext,
    input: { billId: string; upiId: string; amountPaise?: number }
  ): PaymentRecord {
    const db = getDb();
    requirePermission(db, session, 'patient_portal.update', 'patient_portal');
    const { family } = resolveFamilyPatients(db, session);
    const bill = db.billingDocuments.find((b) => b.id === input.billId && b.deletedAt === null);
    if (!bill) throw new NotFoundError('Bill not found.');
    if (!family.some((f) => f.id === bill.patientId)) {
      throw new ForbiddenError('Cannot pay bill belonging to another patient.');
    }
    if (bill.status === 'cancelled_by_credit_note') {
      throw new ValidationError('Bill is cancelled by credit note.');
    }
    if (bill.balanceDuePaise <= 0) {
      throw new ValidationError('Bill is already paid in full.');
    }
    if (!input.upiId.includes('@')) {
      throw new ValidationError('Enter a valid UPI ID (e.g. aarav@okicici).');
    }
    const payAmount = Math.min(bill.balanceDuePaise, input.amountPaise ?? bill.balanceDuePaise);
    if (payAmount <= 0) throw new ValidationError('Payment amount must be greater than zero.');

    const ts = nowISO();
    const receiptNumber = allocateNumber(db, session.tenantId, bill.branchId, 'receipt', session.userId);
    const refNo = `UPI-PLACEHOLDER-${Date.now().toString().slice(-6)}`;
    const rec: PaymentRecord = {
      id: generateId('pay'),
      tenantId: session.tenantId,
      hospitalId: bill.hospitalId,
      branchId: bill.branchId,
      receiptNumber,
      patientId: bill.patientId,
      patientName: bill.patientName,
      patientUhid: bill.patientUhid,
      billId: bill.id,
      billNumber: bill.billNumber,
      kind: 'bill_payment',
      splits: [{ mode: 'upi', amountPaise: payAmount, referenceNumber: refNo }],
      totalAmountPaise: payAmount,
      collectedBy: session.userId,
      collectedByName: `Patient Portal UPI (${input.upiId.trim()})`,
      collectedAt: ts,
      notes: 'Simulated UPI Payment Placeholder (Patient Portal PWA)',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.paymentRecords.unshift(rec);
    bill.paidPaise += payAmount;
    bill.balanceDuePaise = Math.max(0, bill.netPayablePaise - bill.paidPaise);
    bill.status = bill.balanceDuePaise === 0 ? 'paid' : 'partially_paid';
    bill.updatedAt = ts;

    recordAudit(db, session, {
      action: 'create',
      resource: 'patient_portal',
      recordId: rec.id,
      summary: `UPI Placeholder payment ₹${(payAmount / 100).toFixed(2)} for ${bill.billNumber} (${receiptNumber})`,
    });
    persistDb(db);
    return rec;
  },

  revokeConsent(session: SessionContext, consentId: string, reason: string): Consent {
    const db = getDb();
    requirePermission(db, session, 'patient_portal.update', 'patient_portal');
    const { family } = resolveFamilyPatients(db, session);
    const con = db.consents.find((c) => c.id === consentId && c.deletedAt === null);
    if (!con) throw new NotFoundError('Consent record not found.');
    if (!family.some((f) => f.id === con.patientId)) {
      throw new ForbiddenError('Cannot modify consent for another patient.');
    }
    if (!reason.trim() || reason.trim().length < 3) {
      throw new ValidationError('Please provide a brief reason for revoking consent.');
    }
    con.status = 'revoked';
    con.revokedAt = nowISO();
    con.revokedReason = reason.trim();
    con.updatedAt = con.revokedAt;
    con.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'patient_portal',
      recordId: con.id,
      summary: `Patient revoked ${con.consentType} consent`,
      reason: reason.trim(),
    });
    persistDb(db);
    return con;
  },

  grantConsent(session: SessionContext, patientId: string, consentType: ConsentType, language: LanguageCode): Consent {
    const db = getDb();
    requirePermission(db, session, 'patient_portal.update', 'patient_portal');
    const { family } = resolveFamilyPatients(db, session);
    const pat = family.find((f) => f.id === patientId);
    if (!pat) throw new ForbiddenError('Cannot modify consent for another patient.');

    const ts = nowISO();
    const con: Consent = {
      id: generateId('con'),
      tenantId: session.tenantId,
      patientId: pat.id,
      consentType,
      consentVersion: 'v2.2-PORTAL',
      language,
      status: 'active',
      grantedAt: ts,
      revokedAt: null,
      capturedBy: `${session.userName} (Self/Guardian Portal)`,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.consents.unshift(con);
    recordAudit(db, session, {
      action: 'create',
      resource: 'patient_portal',
      recordId: con.id,
      summary: `Granted ${consentType} consent via Patient Portal for ${pat.uhid}`,
    });
    persistDb(db);
    return con;
  },

  submitFeedback(
    session: SessionContext,
    input: { patientId: string; rating: number; subject: string; comments: string; category?: 'Clinical Care' | 'Waiting Time' | 'Billing' | 'Housekeeping' | 'Staff Behaviour' | 'Other' }
  ) {
    const db = getDb();
    requirePermission(db, session, 'patient_portal.create', 'patient_portal');
    const { activePatient } = assertPortalPatientAccess(db, session, input.patientId);
    if (!input.subject.trim() || !input.comments.trim()) {
      throw new ValidationError('Feedback subject and details are required.');
    }
    const ts = nowISO();
    const ticketNumber = allocateNumber(db, session.tenantId, activePatient.branchId, 'grievance', session.userId);
    const rolesById = new Map(
      db.roles.filter((r) => r.tenantId === session.tenantId && r.deletedAt === null).map((r) => [r.id, r.code])
    );
    const hospitalOwnerCandidate = db.memberships
      .filter(
        (m) =>
          m.tenantId === session.tenantId &&
          m.hospitalId === activePatient.hospitalId &&
          m.deletedAt === null &&
          m.isActive &&
          m.status !== 'revoked' &&
          m.status !== 'inactive'
      )
      .map((m) => {
        const user = db.users.find(
          (u) => u.id === m.userId && u.tenantId === session.tenantId && !u.isSuperAdmin && u.isActive && u.deletedAt === null
        );
        if (!user) return null;
        const codes = m.roleIds.map((rid) => rolesById.get(rid) || '');
        const rank = codes.includes('hospital_admin')
          ? 1
          : codes.includes('hospital_owner')
            ? 2
            : codes.includes('quality_manager')
              ? 3
              : codes.every((c) => c === 'patient_portal')
                ? 999
                : 10;
        if (rank === 999) return null;
        return { id: user.id, fullName: user.fullName, score: rank + (m.branchId === activePatient.branchId ? 0 : 10) };
      })
      .filter((x): x is { id: string; fullName: string; score: number } => Boolean(x))
      .sort((a, b) => a.score - b.score)[0];
    const fallbackAdmin = db.users.find(
      (u) => u.tenantId === session.tenantId && !u.isSuperAdmin && u.isActive && u.deletedAt === null
    );
    const tkt = {
      id: generateId('grv'),
      tenantId: session.tenantId,
      hospitalId: activePatient.hospitalId,
      branchId: activePatient.branchId,
      ticketNumber,
      patientId: activePatient.id,
      complainantName: activePatient.fullName,
      mobile: activePatient.mobile,
      category: input.category ?? 'Other',
      severity: 'low' as const,
      subject: input.subject.trim(),
      description: input.comments.trim(),
      ownerId: hospitalOwnerCandidate?.id ?? fallbackAdmin?.id ?? `hospital-admin-${activePatient.hospitalId}`,
      ownerName: hospitalOwnerCandidate?.fullName ?? fallbackAdmin?.fullName ?? 'Hospital Admin',
      status: 'open' as const,
      slaHours: 48,
      slaDeadlineAt: new Date(Date.now() + 48 * 3600000).toISOString(),
      escalationLevel: 0,
      patientAcknowledged: false,
      patientRating: Math.min(5, Math.max(1, Math.round(input.rating))),
      patientFeedbackComment: input.comments.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.grievanceTickets.unshift(tkt);
    persistDb(db);
    return tkt;
  },

  /** Replace/upsert authoritative server feedback tickets into local cache without triggering full-state sync echo. */
  syncFeedbackTicketsFromServer(session: SessionContext, serverTickets: HmsDatabase['grievanceTickets']): void {
    const db = getDb();
    const { family } = resolveFamilyPatients(db, session);
    const allowedIds = new Set(family.map((p) => p.id));
    const map = new Map<string, HmsDatabase['grievanceTickets'][number]>();
    for (const existing of db.grievanceTickets) {
      if (existing.tenantId === session.tenantId && existing.patientId && allowedIds.has(existing.patientId)) {
        continue;
      }
      map.set(existing.id, existing);
    }
    for (const tkt of serverTickets) {
      if (tkt && tkt.id && tkt.tenantId === session.tenantId && tkt.patientId && allowedIds.has(tkt.patientId)) {
        map.set(tkt.id, tkt);
      }
    }
    db.grievanceTickets = [...map.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    replaceDbFromServer(db);
  },

  upsertFeedbackTicketFromServer(ticket: HmsDatabase['grievanceTickets'][number]): void {
    const db = getDb();
    const idx = db.grievanceTickets.findIndex(
      (t) => t.id === ticket.id || t.ticketNumber.toUpperCase() === ticket.ticketNumber.toUpperCase()
    );
    if (idx >= 0) {
      db.grievanceTickets[idx] = ticket;
    } else {
      db.grievanceTickets.unshift(ticket);
    }
    replaceDbFromServer(db);
  },

  updatePreferences(
    session: SessionContext,
    patch: Partial<Pick<PatientPortalPreferences, 'language' | 'largeText' | 'lowBandwidth'>>
  ): PatientPortalPreferences {
    const db = getDb();
    requirePermission(db, session, 'patient_portal.update', 'patient_portal');
    const { primary } = resolveFamilyPatients(db, session);
    let pref = db.patientPortalPrefs.find((p) => p.patientId === primary.id);
    const ts = nowISO();
    if (!pref) {
      pref = {
        patientId: primary.id,
        language: 'en',
        largeText: false,
        lowBandwidth: false,
        updatedAt: ts,
      };
      db.patientPortalPrefs.push(pref);
    }
    Object.assign(pref, patch, { updatedAt: ts });
    persistDb(db);
    return pref;
  },
};
