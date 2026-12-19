import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { PriceListType } from '../types/catalog';
import type { BedStatus } from '../types/tenant';
import type { Charge } from '../types/opd';
import type { ClinicalOrder, ClinicalOrderType, OrderPriority } from '../types/emr';
import type {
  BedTransferRequest,
  ClearanceDepartment,
  DischargeClearanceItem,
  DischargeSummaryDoc,
  DischargeType,
  IpdAdmission,
  IpdAdmissionStatus,
  IpdRoundNote,
  TakeHomeRxLine,
} from '../types/ipd';
import { allocateNumber, generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { BED_TRANSITIONS, IPD_ADMISSION_TRANSITIONS, assertTransition } from '../utils/stateMachine';
import { nowISO } from '../utils/format';
import { enqueueBedTurnaroundTask } from './supportClinical';

const PAYER_MULTIPLIERS: Record<PriceListType, number> = {
  cash: 1.0,
  corporate: 0.9,
  tpa: 1.15,
  pmjay: 0.7,
  staff: 0.5,
};

function tariffAdjusted(basePaise: number, payerClass: PriceListType): number {
  return Math.round((basePaise * (PAYER_MULTIPLIERS[payerClass] ?? 1.0)) / 100) * 100;
}

const CLEARANCE_DEFS: { dept: ClearanceDepartment; label: string; role: string }[] = [
  { dept: 'doctor_summary', label: 'Doctor & Discharge Summary', role: 'doctor' },
  { dept: 'pharmacy_returns', label: 'Pharmacy Returns & Pending Indents', role: 'pharmacist' },
  { dept: 'lab_dues', label: 'Laboratory Reports & Dues', role: 'lab_tech' },
  { dept: 'billing_final', label: 'Final Billing & Settlement', role: 'billing' },
  { dept: 'nursing', label: 'Nursing Handover & IV Removal', role: 'nurse' },
  { dept: 'insurance_approval', label: 'Insurance / TPA Final Approval', role: 'tpa_desk' },
  { dept: 'housekeeping', label: 'Housekeeping & Bed Sanitisation', role: 'nurse' },
];

export const ipdApi = {
  listStaffRoster(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'ipd.view', 'ipd');
    const memberships = db.memberships.filter((m) => m.tenantId === session.tenantId && m.deletedAt === null);
    const roles = db.roles.filter((r) => r.tenantId === session.tenantId && r.deletedAt === null);
    return filterTenantRecords(session, db.users)
      .filter((u) => u.isActive)
      .map((u) => {
        const userMems = memberships.filter((m) => m.userId === u.id);
        const roleCodes = userMems
          .flatMap((m) => m.roleIds)
          .map((rid) => roles.find((r) => r.id === rid)?.code ?? '')
          .filter(Boolean);
        return {
          id: u.id,
          fullName: u.fullName,
          departmentName: u.departmentName ?? 'General',
          roleCodes,
        };
      });
  },

  getHospitalLetterhead(session: SessionContext, hospitalId?: string) {
    const db = getDb();
    requirePermission(db, session, 'ipd.view', 'ipd');
    const hosp =
      db.hospitals.find((h) => h.tenantId === session.tenantId && (hospitalId ? h.id === hospitalId : true) && h.deletedAt === null) ??
      db.hospitals.find((h) => h.tenantId === session.tenantId && h.deletedAt === null);
    return hosp?.letterhead;
  },

  listAdmissions(session: SessionContext, statusFilter?: IpdAdmissionStatus | 'active'): IpdAdmission[] {
    const db = getDb();
    requirePermission(db, session, 'ipd.view', 'ipd');
    return filterTenantRecords(session, db.ipdAdmissions)
      .filter((a) => {
        if (!statusFilter) return true;
        if (statusFilter === 'active') return a.status !== 'discharged';
        return a.status === statusFilter;
      })
      .sort((a, b) => b.admittedAt.localeCompare(a.admittedAt));
  },

  getAdmissionDetail(session: SessionContext, admissionId: string) {
    const db = getDb();
    requirePermission(db, session, 'ipd.view', 'ipd');
    const admission = db.ipdAdmissions.find((a) => a.id === admissionId && a.deletedAt === null);
    if (!admission) throw new NotFoundError('IPD admission not found.');
    assertTenantScope(db, session, admission.tenantId, 'ipd', admissionId);

    const bed = db.beds.find((b) => b.id === admission.bedId);
    const canSeeClinical = hasPermission(session, 'clinical_notes.view') || hasPermission(session, 'ipd.sign');
    const roundNotes = canSeeClinical
      ? db.ipdRoundNotes.filter((r) => r.admissionId === admissionId && r.deletedAt === null)
      : [];
    const carePlans = canSeeClinical
      ? db.nursingCarePlans.filter((c) => c.admissionId === admissionId && c.deletedAt === null)
      : [];
    const vitalsIo = db.ipdVitalsIo
      .filter((v) => v.admissionId === admissionId && v.deletedAt === null)
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    const marSchedules = db.marSchedules.filter((m) => m.admissionId === admissionId && m.deletedAt === null);
    const marRecords = db.marAdminRecords
      .filter((m) => m.admissionId === admissionId && m.deletedAt === null)
      .sort((a, b) => b.administeredAt.localeCompare(a.administeredAt));
    const riskAssessments = db.nursingRiskAssessments
      .filter((r) => r.admissionId === admissionId && r.deletedAt === null)
      .sort((a, b) => b.assessedAt.localeCompare(a.assessedAt));
    const sbarHandovers = db.sbarHandovers
      .filter((s) => s.admissionId === admissionId && s.deletedAt === null)
      .sort((a, b) => b.handedOverAt.localeCompare(a.handedOverAt));
    const clearances = db.dischargeClearances.filter((c) => c.admissionId === admissionId && c.deletedAt === null);
    const summary = db.dischargeSummaries.find((s) => s.admissionId === admissionId && s.deletedAt === null) ?? null;
    const charges = db.charges.filter(
      (c) =>
        c.tenantId === session.tenantId &&
        c.patientId === admission.patientId &&
        c.sourceRef.includes(admission.ipdNumber) &&
        c.deletedAt === null
    );
    const orders = db.clinicalOrders.filter((o) => o.encounterId === admission.id && o.deletedAt === null);

    return {
      admission,
      bed,
      roundNotes,
      carePlans,
      vitalsIo,
      marSchedules,
      marRecords,
      riskAssessments,
      sbarHandovers,
      clearances,
      summary,
      charges,
      orders,
    };
  },

  getBedBoard(session: SessionContext, branchId?: string) {
    const db = getDb();
    requirePermission(db, session, 'beds.view', 'beds');
    const targetBranch = branchId || session.branchId;
    const beds = filterTenantRecords(session, db.beds).filter((b) =>
      targetBranch ? b.branchId === targetBranch : true
    );
    const activeAdmissions = filterTenantRecords(session, db.ipdAdmissions).filter((a) => a.status !== 'discharged');

    const enrichedBeds = beds.map((bed) => ({
      bed,
      occupant: activeAdmissions.find((a) => a.bedId === bed.id) ?? null,
    }));

    const wardMap = new Map<
      string,
      { wardName: string; wardType: string; total: number; occupied: number; available: number; cleaning: number; reserved: number; maintenance: number; blocked: number }
    >();
    for (const b of beds) {
      const entry = wardMap.get(b.wardName) ?? {
        wardName: b.wardName,
        wardType: b.wardType,
        total: 0,
        occupied: 0,
        available: 0,
        cleaning: 0,
        reserved: 0,
        maintenance: 0,
        blocked: 0,
      };
      entry.total += 1;
      entry[b.status] += 1;
      wardMap.set(b.wardName, entry);
    }

    const transfers = filterTenantRecords(session, db.bedTransfers).sort((a, b) =>
      b.requestedAt.localeCompare(a.requestedAt)
    );

    return {
      beds: enrichedBeds,
      wardCensus: Array.from(wardMap.values()),
      transfers,
    };
  },

  updateBedStatus(session: SessionContext, bedId: string, nextStatus: BedStatus) {
    const db = getDb();
    requirePermission(db, session, 'beds.update', 'beds');
    const bed = db.beds.find((b) => b.id === bedId && b.deletedAt === null);
    if (!bed) throw new NotFoundError('Bed not found.');
    assertTenantScope(db, session, bed.tenantId, 'beds', bedId);

    const activeOccupant = db.ipdAdmissions.find((a) => a.bedId === bed.id && a.status !== 'discharged');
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
    bed.status = nextStatus;
    if (nextStatus === 'cleaning') {
      enqueueBedTurnaroundTask(db, session, bed);
    }
    bed.updatedAt = nowISO();
    bed.updatedBy = session.userId;
    bed.version += 1;
    persistDb(db);
    return bed;
  },

  admitPatient(
    session: SessionContext,
    input: {
      patientId: string;
      bedId: string;
      admittingDoctorId: string;
      admissionDiagnosis: string;
      sourceAppointmentId?: string;
      depositAmountPaise?: number;
      estimatedCostPaise?: number;
      consentSigned: boolean;
      attendantName: string;
      attendantMobile: string;
      attendantRelation: string;
      isMlc: boolean;
      mlcNumber?: string;
      policeStation?: string;
      isInsurance: boolean;
      policyNumber?: string;
      tpaName?: string;
      vitalsFrequencyMinutes?: number;
    }
  ): IpdAdmission {
    const db = getDb();
    requirePermission(db, session, 'ipd.create', 'ipd');

    if (!input.consentSigned) {
      throw new ValidationError('Signed IPD admission & treatment consent is mandatory.');
    }
    if (!input.attendantName.trim() || !/^[6-9]\d{9}$/.test(input.attendantMobile.trim())) {
      throw new ValidationError('Valid attendant name and 10-digit Indian mobile number are required.');
    }
    if (!input.admissionDiagnosis.trim() || input.admissionDiagnosis.trim().length < 4) {
      throw new ValidationError('Provisional admission diagnosis is required.');
    }
    if (input.isMlc && !input.mlcNumber?.trim()) {
      throw new ValidationError('MLC registration number is mandatory for medico-legal admissions.');
    }
    if (input.isInsurance && (!input.policyNumber?.trim() || !input.tpaName?.trim())) {
      throw new ValidationError('Policy number and TPA/Insurer name are required for insured admissions.');
    }

    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const existingActive = db.ipdAdmissions.find(
      (a) => a.tenantId === session.tenantId && a.patientId === patient.id && a.status !== 'discharged' && a.deletedAt === null
    );
    if (existingActive) {
      throw new ValidationError(`Patient already has active IPD admission ${existingActive.ipdNumber} on bed ${existingActive.bedCode}.`);
    }

    const bed = db.beds.find((b) => b.id === input.bedId && b.deletedAt === null);
    if (!bed) throw new NotFoundError('Selected bed not found.');
    assertTenantScope(db, session, bed.tenantId, 'beds', bed.id);

    const bedOccupiedByOther = db.ipdAdmissions.some(
      (a) => a.bedId === bed.id && a.status !== 'discharged' && a.deletedAt === null
    );
    if (bedOccupiedByOther || (bed.status !== 'available' && bed.status !== 'reserved')) {
      throw new ValidationError(`Double-bed assignment blocked: Bed ${bed.bedCode} is currently "${bed.status}".`);
    }

    const docMem = db.memberships.find(
      (m) =>
        m.userId === input.admittingDoctorId &&
        m.tenantId === session.tenantId &&
        m.deletedAt === null
    );
    const doctor = db.users.find(
      (u) =>
        u.id === input.admittingDoctorId &&
        u.deletedAt === null &&
        (u.tenantId === session.tenantId || Boolean(docMem))
    );
    if (!doctor) throw new NotFoundError('Admitting doctor not found in this hospital.');

    const ts = nowISO();
    const today = ts.slice(0, 10);
    const ipdNumber = allocateNumber(db, session.tenantId, bed.branchId, 'ipd', session.userId);
    const admId = generateId('adm');

    const admission: IpdAdmission = {
      id: admId,
      tenantId: session.tenantId,
      hospitalId: bed.hospitalId,
      branchId: bed.branchId,
      ipdNumber,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      sourceAppointmentId: input.sourceAppointmentId,
      bedId: bed.id,
      bedCode: bed.bedCode,
      wardName: bed.wardName,
      wardType: bed.wardType,
      admittingDoctorId: doctor.id,
      admittingDoctorName: doctor.fullName,
      departmentName: doctor.departmentName ?? 'General Medicine',
      admissionDiagnosis: input.admissionDiagnosis.trim(),
      payerClass: patient.payerClass,
      depositAmountPaise: Math.max(0, Math.round(input.depositAmountPaise ?? 0)),
      estimatedCostPaise: Math.max(0, Math.round(input.estimatedCostPaise ?? bed.dailyRatePaise * 3)),
      consentSigned: true,
      attendantName: input.attendantName.trim(),
      attendantMobile: input.attendantMobile.trim(),
      attendantRelation: input.attendantRelation.trim() || 'Family',
      isMlc: input.isMlc,
      mlcNumber: input.mlcNumber?.trim(),
      policeStation: input.policeStation?.trim(),
      isInsurance: input.isInsurance,
      policyNumber: input.policyNumber?.trim(),
      tpaName: input.tpaName?.trim(),
      vitalsFrequencyMinutes: input.vitalsFrequencyMinutes ?? 240,
      status: 'admitted',
      admittedAt: ts,
      accruedDates: [],
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    bed.status = 'occupied';
    bed.updatedAt = ts;
    bed.updatedBy = session.userId;

    // Seed 7 department discharge clearances
    for (const def of CLEARANCE_DEFS) {
      const isIns = def.dept === 'insurance_approval';
      db.dischargeClearances.push({
        id: generateId('clr'),
        tenantId: session.tenantId,
        admissionId: admId,
        department: def.dept,
        departmentLabel: def.label,
        ownerRoleCode: def.role,
        mandatory: isIns ? input.isInsurance : true,
        status: isIns && !input.isInsurance ? 'cleared' : 'pending',
        startedAt: ts,
        clearedAt: isIns && !input.isInsurance ? ts : undefined,
        clearedByName: isIns && !input.isInsurance ? 'System (Self-Pay N/A)' : undefined,
        remarks: isIns && !input.isInsurance ? 'Not applicable for self-pay admission' : undefined,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
    }

    // Record deposit if collected on admission
    if (admission.depositAmountPaise > 0) {
      const receiptNumber = allocateNumber(db, session.tenantId, bed.branchId, 'receipt', session.userId);
      db.deposits.unshift({
        id: generateId('dep'),
        tenantId: session.tenantId,
        hospitalId: bed.hospitalId,
        branchId: bed.branchId,
        receiptNumber,
        patientId: patient.id,
        patientName: patient.fullName,
        patientUhid: patient.uhid,
        originalAmountPaise: admission.depositAmountPaise,
        balanceRemainingPaise: admission.depositAmountPaise,
        mode: 'upi',
        referenceNumber: `IPD-ADM-${ipdNumber.slice(-5)}`,
        collectedByName: session.userName,
        collectedAt: ts,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
      db.paymentRecords.unshift({
        id: generateId('pay'),
        tenantId: session.tenantId,
        hospitalId: bed.hospitalId,
        branchId: bed.branchId,
        receiptNumber,
        patientId: patient.id,
        patientName: patient.fullName,
        patientUhid: patient.uhid,
        kind: 'advance_deposit',
        splits: [{ mode: 'upi', amountPaise: admission.depositAmountPaise }],
        totalAmountPaise: admission.depositAmountPaise,
        collectedBy: session.userId,
        collectedByName: session.userName,
        collectedAt: ts,
        notes: `IPD Admission Deposit (${ipdNumber})`,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
    }

    db.ipdAdmissions.unshift(admission);
    // Accrue Day 1 charges cleanly before persist
    this._accrueChargesIntoDb(db, session, admission, bed, today, ts);

    recordAudit(db, session, {
      action: 'create',
      resource: 'ipd',
      recordId: admId,
      summary: `Admitted ${patient.uhid} to ${bed.bedCode} (${bed.wardName}) · ${ipdNumber}`,
    });
    persistDb(db);
    return admission;
  },

  _accrueChargesIntoDb(
    db: ReturnType<typeof getDb>,
    session: SessionContext,
    admission: IpdAdmission,
    bed: { dailyRatePaise: number; wardType: string; wardName: string; bedCode: string },
    chargeDate: string,
    ts: string
  ): Charge[] {
    const created: Charge[] = [];
    const isIcu = bed.wardType === 'icu' || bed.wardType === 'nicu';
    const items: { suffix: string; name: string; category: string; basePaise: number; gst: number }[] = [
      {
        suffix: 'bed',
        name: `${bed.wardName} Bed Charges (${bed.bedCode}) — ${chargeDate}`,
        category: 'room_bed',
        basePaise: bed.dailyRatePaise,
        gst: 0,
      },
      {
        suffix: 'nursing',
        name: `${isIcu ? 'ICU Critical' : 'Ward'} Nursing Care — ${chargeDate}`,
        category: 'procedure',
        basePaise: isIcu ? 240000 : 120000,
        gst: 0,
      },
      {
        suffix: 'consumables',
        name: `Standard Daily Ward Consumables — ${chargeDate}`,
        category: 'procedure',
        basePaise: isIcu ? 140000 : 65000,
        gst: 12,
      },
    ];

    for (const item of items) {
      const sourceRef = `ipd_daily:${admission.ipdNumber}:${chargeDate}:${item.suffix}`;
      const exists = db.charges.find(
        (c) => c.tenantId === session.tenantId && c.sourceRef === sourceRef && c.deletedAt === null
      );
      if (exists) continue;
      const unitPrice = tariffAdjusted(item.basePaise, admission.payerClass);
      const total = Math.round(unitPrice * (1 + item.gst / 100));
      const chg: Charge = {
        id: generateId('chg'),
        tenantId: session.tenantId,
        hospitalId: admission.hospitalId,
        branchId: admission.branchId,
        patientId: admission.patientId,
        sourceRef,
        serviceId: `ipd-${item.suffix}`,
        serviceName: item.name,
        category: item.category,
        doctorId: admission.admittingDoctorId,
        doctorName: admission.admittingDoctorName,
        priceList: admission.payerClass,
        quantity: 1,
        unitPricePaise: unitPrice,
        gstPercent: item.gst,
        totalPaise: total,
        description: `Daily IPD accrual (${admission.payerClass.toUpperCase()} tariff)`,
        status: 'unbilled',
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.charges.unshift(chg);
      created.push(chg);
    }

    if (!admission.accruedDates.includes(chargeDate)) {
      admission.accruedDates.push(chargeDate);
    }
    return created;
  },

  accrueDailyCharges(session: SessionContext, admissionId: string, chargeDate: string): Charge[] {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const admission = db.ipdAdmissions.find((a) => a.id === admissionId && a.deletedAt === null);
    if (!admission) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, admission.tenantId, 'ipd', admissionId);
    if (admission.status === 'discharged') {
      throw new ValidationError('Cannot accrue daily charges after discharge.');
    }
    const bed = db.beds.find((b) => b.id === admission.bedId);
    if (!bed) throw new NotFoundError('Bed not found.');

    const ts = nowISO();
    const created = this._accrueChargesIntoDb(db, session, admission, bed, chargeDate, ts);
    if (created.length > 0) {
      recordAudit(db, session, {
        action: 'create',
        resource: 'billing',
        recordId: admission.id,
        summary: `Accrued ${created.length} daily IPD charges for ${admission.ipdNumber} (${chargeDate})`,
      });
      persistDb(db);
    }
    return created;
  },

  requestBedTransfer(session: SessionContext, admissionId: string, toBedId: string, reason: string): BedTransferRequest {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const admission = db.ipdAdmissions.find((a) => a.id === admissionId && a.deletedAt === null);
    if (!admission) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, admission.tenantId, 'ipd', admissionId);
    if (admission.status === 'discharged') throw new ValidationError('Patient is already discharged.');
    if (!reason.trim() || reason.trim().length < 4) {
      throw new ValidationError('Transfer reason (min 4 characters) is required.');
    }

    const toBed = db.beds.find((b) => b.id === toBedId && b.deletedAt === null);
    if (!toBed) throw new NotFoundError('Target bed not found.');
    const occupied = db.ipdAdmissions.some((a) => a.bedId === toBed.id && a.status !== 'discharged');
    if (occupied || toBed.status !== 'available') {
      throw new ValidationError(`Target bed ${toBed.bedCode} is not available.`);
    }

    const ts = nowISO();
    const req: BedTransferRequest = {
      id: generateId('trf'),
      tenantId: session.tenantId,
      hospitalId: admission.hospitalId,
      branchId: admission.branchId,
      admissionId: admission.id,
      ipdNumber: admission.ipdNumber,
      patientName: admission.patientName,
      fromBedId: admission.bedId,
      fromBedCode: admission.bedCode,
      toBedId: toBed.id,
      toBedCode: toBed.bedCode,
      toWardName: toBed.wardName,
      reason: reason.trim(),
      status: 'pending_approval',
      requestedBy: session.userId,
      requestedByName: session.userName,
      requestedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.bedTransfers.unshift(req);
    persistDb(db);
    return req;
  },

  decideBedTransfer(session: SessionContext, transferId: string, approve: boolean, note?: string): BedTransferRequest {
    const db = getDb();
    requirePermission(db, session, 'ipd.approve', 'ipd');
    const req = db.bedTransfers.find((t) => t.id === transferId && t.deletedAt === null);
    if (!req) throw new NotFoundError('Bed transfer request not found.');
    assertTenantScope(db, session, req.tenantId, 'ipd', transferId);
    if (req.status !== 'pending_approval') throw new ValidationError('Transfer request already decided.');

    const ts = nowISO();
    if (approve) {
      const admission = db.ipdAdmissions.find((a) => a.id === req.admissionId);
      const fromBed = db.beds.find((b) => b.id === req.fromBedId);
      const toBed = db.beds.find((b) => b.id === req.toBedId);
      if (!admission || !toBed) throw new NotFoundError('Admission or target bed missing.');

      const occupied = db.ipdAdmissions.some((a) => a.bedId === toBed.id && a.status !== 'discharged');
      if (occupied || toBed.status !== 'available') {
        throw new ValidationError(`Transfer blocked: Target bed ${toBed.bedCode} is no longer available.`);
      }

      if (fromBed) {
        fromBed.status = 'cleaning';
        fromBed.updatedAt = ts;
        enqueueBedTurnaroundTask(db, session, fromBed, admission.id, `Bed transfer sanitisation from ${fromBed.bedCode}`);
      }
      toBed.status = 'occupied';
      toBed.updatedAt = ts;

      admission.bedId = toBed.id;
      admission.bedCode = toBed.bedCode;
      admission.wardName = toBed.wardName;
      admission.wardType = toBed.wardType;
      admission.updatedAt = ts;
    }

    req.status = approve ? 'approved' : 'rejected';
    req.approvedBy = session.userId;
    req.approvedByName = session.userName;
    req.approvedAt = ts;
    req.decisionNote = note?.trim();
    req.updatedAt = ts;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'ipd',
      recordId: req.id,
      summary: `Bed transfer ${req.fromBedCode} -> ${req.toBedCode} ${req.status} for ${req.ipdNumber}`,
    });
    persistDb(db);
    return req;
  },

  addRoundNote(
    session: SessionContext,
    input: {
      admissionId: string;
      progressNote: string;
      clinicalOrdersText: string;
      dietInstruction: string;
      planForDay: string;
    }
  ): IpdRoundNote {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.create', 'clinical_notes');
    const adm = db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null);
    if (!adm) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, adm.tenantId, 'ipd', adm.id);
    if (!input.progressNote.trim()) throw new ValidationError('Progress note text is required.');

    const ts = nowISO();
    const note: IpdRoundNote = {
      id: generateId('rnd'),
      tenantId: session.tenantId,
      admissionId: adm.id,
      patientId: adm.patientId,
      doctorId: session.userId,
      doctorName: session.userName,
      roundAt: ts,
      progressNote: input.progressNote.trim(),
      clinicalOrdersText: input.clinicalOrdersText.trim() || 'Continue current orders',
      dietInstruction: input.dietInstruction.trim() || 'Soft diabetic / ward diet',
      planForDay: input.planForDay.trim() || 'Monitor vitals & repeat labs tomorrow',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    if (adm.status === 'admitted') {
      adm.status = 'under_treatment';
      adm.updatedAt = ts;
    }
    db.ipdRoundNotes.unshift(note);
    persistDb(db);
    return note;
  },

  placeInpatientOrder(
    session: SessionContext,
    input: {
      admissionId: string;
      orderType: ClinicalOrderType;
      serviceId?: string;
      serviceName: string;
      priority: OrderPriority;
      clinicalIndication: string;
    }
  ): ClinicalOrder {
    const db = getDb();
    requirePermission(db, session, 'lab.create', 'lab');
    const adm = db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null);
    if (!adm) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, adm.tenantId, 'ipd', adm.id);

    const ts = nowISO();
    const orderId = generateId('ord');
    const seq = db.clinicalOrders.filter((o) => o.tenantId === session.tenantId).length + 1;
    const branch = db.branches.find((b) => b.id === adm.branchId);
    const orderNumber = `ORD-${branch?.code ?? 'HMS'}/2026-27/${String(seq).padStart(5, '0')}`;
    const sourceRef = `ipd_order:${adm.ipdNumber}:${orderId}`;

    const service = input.serviceId ? db.services.find((s) => s.id === input.serviceId) : undefined;
    const pv = service
      ? db.priceVersions.find((p) => p.serviceId === service.id && p.priceList === adm.payerClass && p.isCurrent) ??
        db.priceVersions.find((p) => p.serviceId === service.id && p.priceList === 'cash' && p.isCurrent)
      : undefined;
    const unitPrice = pv?.amountPaise ?? 65000;

    const charge: Charge = {
      id: generateId('chg'),
      tenantId: session.tenantId,
      hospitalId: adm.hospitalId,
      branchId: adm.branchId,
      patientId: adm.patientId,
      sourceRef,
      serviceId: service?.id ?? `ipd-${input.orderType}`,
      serviceName: service?.name ?? input.serviceName.trim(),
      category: input.orderType === 'lab' ? 'laboratory' : input.orderType === 'imaging' ? 'radiology' : 'procedure',
      doctorId: session.userId,
      doctorName: session.userName,
      priceVersionId: pv?.id,
      priceList: adm.payerClass,
      quantity: 1,
      unitPricePaise: unitPrice,
      gstPercent: service?.gstPercent ?? 0,
      totalPaise: unitPrice,
      description: `IPD Order ${orderNumber} (${adm.ipdNumber})`,
      status: 'unbilled',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    const order: ClinicalOrder = {
      id: orderId,
      tenantId: session.tenantId,
      hospitalId: adm.hospitalId,
      branchId: adm.branchId,
      orderNumber,
      encounterId: adm.id,
      patientId: adm.patientId,
      patientName: adm.patientName,
      patientUhid: adm.patientUhid,
      orderedByDoctorId: session.userId,
      orderedByDoctorName: session.userName,
      orderType: input.orderType,
      serviceId: service?.id,
      serviceName: charge.serviceName,
      priority: input.priority,
      clinicalIndication: input.clinicalIndication.trim() || 'Inpatient diagnostic evaluation',
      status: 'ordered',
      chargeId: charge.id,
      sourceRef,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    db.charges.unshift(charge);
    db.clinicalOrders.unshift(order);
    persistDb(db);
    return order;
  },

  updateClearance(session: SessionContext, clearanceId: string, cleared: boolean, remarks?: string): DischargeClearanceItem {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const item = db.dischargeClearances.find((c) => c.id === clearanceId && c.deletedAt === null);
    if (!item) throw new NotFoundError('Clearance item not found.');
    assertTenantScope(db, session, item.tenantId, 'ipd', clearanceId);

    const ts = nowISO();
    item.status = cleared ? 'cleared' : 'pending';
    item.clearedAt = cleared ? ts : undefined;
    item.clearedBy = cleared ? session.userId : undefined;
    item.clearedByName = cleared ? session.userName : undefined;
    item.remarks = remarks?.trim();
    item.updatedAt = ts;
    persistDb(db);
    return item;
  },

  overrideClearance(session: SessionContext, clearanceId: string, reason: string): DischargeClearanceItem {
    const db = getDb();
    requirePermission(db, session, 'ipd.approve', 'ipd');
    const item = db.dischargeClearances.find((c) => c.id === clearanceId && c.deletedAt === null);
    if (!item) throw new NotFoundError('Clearance item not found.');
    assertTenantScope(db, session, item.tenantId, 'ipd', clearanceId);
    if (!reason || reason.trim().length < 6) {
      throw new ValidationError('Mandatory supervisor override reason (min 6 chars) is required.');
    }

    const ts = nowISO();
    item.status = 'overridden';
    item.overrideReason = reason.trim();
    item.overriddenBy = session.userId;
    item.overriddenByName = session.userName;
    item.clearedAt = ts;
    item.updatedAt = ts;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'ipd',
      recordId: item.id,
      summary: `Overrode mandatory discharge clearance "${item.departmentLabel}"`,
      reason: reason.trim(),
    });
    persistDb(db);
    return item;
  },

  saveDischargeSummary(
    session: SessionContext,
    input: {
      admissionId: string;
      dischargeType: DischargeType;
      diagnosisSummary: string;
      hospitalCourse: string;
      proceduresDone: string;
      conditionAtDischarge: string;
      takeHomeRx: TakeHomeRxLine[];
      advice: string;
      followUpDate?: string;
    }
  ): DischargeSummaryDoc {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const adm = db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null);
    if (!adm) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, adm.tenantId, 'ipd', adm.id);

    const ts = nowISO();
    let doc = db.dischargeSummaries.find((s) => s.admissionId === adm.id && s.deletedAt === null);
    if (doc && doc.status === 'signed') {
      throw new ForbiddenError('Signed discharge summary is immutable.');
    }
    if (!doc) {
      doc = {
        id: generateId('dsum'),
        tenantId: session.tenantId,
        hospitalId: adm.hospitalId,
        branchId: adm.branchId,
        admissionId: adm.id,
        ipdNumber: adm.ipdNumber,
        patientId: adm.patientId,
        patientName: adm.patientName,
        patientUhid: adm.patientUhid,
        doctorId: adm.admittingDoctorId,
        doctorName: adm.admittingDoctorName,
        dischargeType: input.dischargeType,
        diagnosisSummary: input.diagnosisSummary.trim(),
        hospitalCourse: input.hospitalCourse.trim(),
        proceduresDone: input.proceduresDone.trim(),
        conditionAtDischarge: input.conditionAtDischarge.trim(),
        takeHomeRx: input.takeHomeRx,
        advice: input.advice.trim(),
        followUpDate: input.followUpDate || undefined,
        status: 'draft',
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.dischargeSummaries.unshift(doc);
    } else {
      Object.assign(doc, {
        dischargeType: input.dischargeType,
        diagnosisSummary: input.diagnosisSummary.trim(),
        hospitalCourse: input.hospitalCourse.trim(),
        proceduresDone: input.proceduresDone.trim(),
        conditionAtDischarge: input.conditionAtDischarge.trim(),
        takeHomeRx: input.takeHomeRx,
        advice: input.advice.trim(),
        followUpDate: input.followUpDate || undefined,
        updatedAt: ts,
        updatedBy: session.userId,
        version: doc.version + 1,
      });
    }
    persistDb(db);
    return doc;
  },

  signDischargeSummary(session: SessionContext, summaryId: string, bookFollowUp = false): DischargeSummaryDoc {
    const db = getDb();
    requirePermission(db, session, 'ipd.sign', 'ipd');
    const doc = db.dischargeSummaries.find((s) => s.id === summaryId && s.deletedAt === null);
    if (!doc) throw new NotFoundError('Discharge summary not found.');
    assertTenantScope(db, session, doc.tenantId, 'ipd', summaryId);
    if (doc.status === 'signed') throw new ValidationError('Summary already signed.');

    const ts = nowISO();
    doc.status = 'signed';
    doc.signedBy = session.userId;
    doc.signedByName = session.userName;
    doc.signedAt = ts;
    doc.updatedAt = ts;

    // Auto-clear doctor_summary clearance
    const clr = db.dischargeClearances.find(
      (c) => c.admissionId === doc.admissionId && c.department === 'doctor_summary'
    );
    if (clr && clr.status === 'pending') {
      clr.status = 'cleared';
      clr.clearedAt = ts;
      clr.clearedBy = session.userId;
      clr.clearedByName = session.userName;
      clr.remarks = 'Signed discharge summary & take-home Rx';
    }

    if (bookFollowUp && doc.followUpDate) {
      const apptId = generateId('apt');
      db.appointments.unshift({
        id: apptId,
        tenantId: session.tenantId,
        hospitalId: doc.hospitalId,
        branchId: doc.branchId,
        patientId: doc.patientId,
        patientName: doc.patientName,
        patientUhid: doc.patientUhid,
        doctorId: doc.doctorId,
        doctorName: doc.doctorName,
        departmentName: 'Post-Discharge Follow-up',
        appointmentDate: doc.followUpDate,
        slotTime: '10:30',
        source: 'reception',
        visitType: 'follow_up',
        status: 'booked',
        chiefComplaint: `IPD Follow-up (${doc.ipdNumber})`,
        bookedAt: ts,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
      doc.followUpBookedAppointmentId = apptId;
    }

    recordAudit(db, session, {
      action: 'sign',
      resource: 'ipd',
      recordId: doc.id,
      summary: `Signed IPD Discharge Summary for ${doc.ipdNumber}`,
    });
    persistDb(db);
    return doc;
  },

  transitionAdmissionStatus(
    session: SessionContext,
    admissionId: string,
    nextStatus: IpdAdmissionStatus,
    dischargeType: DischargeType = 'routine'
  ): IpdAdmission {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const adm = db.ipdAdmissions.find((a) => a.id === admissionId && a.deletedAt === null);
    if (!adm) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, adm.tenantId, 'ipd', admissionId);

    assertTransition('IPD Admission', IPD_ADMISSION_TRANSITIONS, adm.status, nextStatus);
    const ts = nowISO();

    if (nextStatus === 'discharge_planned' || nextStatus === 'clearances_pending') {
      if (!adm.dischargePlannedAt) adm.dischargePlannedAt = ts;
    }

    if (nextStatus === 'discharged') {
      const clearances = db.dischargeClearances.filter((c) => c.admissionId === adm.id && c.deletedAt === null);
      const pendingMandatory = clearances.filter((c) => c.mandatory && c.status === 'pending');
      if (pendingMandatory.length > 0) {
        throw new ValidationError(
          `Discharge blocked: ${pendingMandatory.length} mandatory clearance(s) pending (${pendingMandatory
            .map((p) => p.departmentLabel)
            .join(', ')}). Clear or override with supervisor approval.`
        );
      }
      const bed = db.beds.find((b) => b.id === adm.bedId);
      if (bed) {
        bed.status = 'cleaning';
        bed.updatedAt = ts;
        enqueueBedTurnaroundTask(db, session, bed, adm.id, `Discharge terminal cleaning (${adm.ipdNumber})`);
      }
      adm.dischargedAt = ts;
      adm.dischargeType = dischargeType;
    }

    adm.status = nextStatus;
    adm.updatedAt = ts;
    adm.updatedBy = session.userId;
    adm.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'ipd',
      recordId: adm.id,
      summary: `Admission ${adm.ipdNumber} -> ${nextStatus}${nextStatus === 'discharged' ? ` (${dischargeType})` : ''}`,
    });
    persistDb(db);
    return adm;
  },
};
