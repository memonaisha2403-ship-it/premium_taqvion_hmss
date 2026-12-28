import { NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Bed } from '../types/tenant';
import type { Charge } from '../types/opd';
import type {
  BloodComponentType,
  BloodCrossmatch,
  BloodDonor,
  BloodGroup,
  BloodUnit,
  BloodUnitStatus,
  BmwLog,
  CssdCycle,
  CssdSet,
  DietOrder,
  DietOrderStatus,
  FacilityTicket,
  FacilityTicketStatus,
  HkTask,
  HkTaskKind,
  HkTaskStatus,
  LinenLog,
  ScreeningMarkerResult,
  TherapeuticDietType,
  TransfusionReaction,
} from '../types/support';
import { allocateNumber, generateId, getDb, normalizeDbShape, persistDb, type HmsDatabase } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import {
  BLOOD_UNIT_TRANSITIONS,
  CSSD_SET_TRANSITIONS,
  HK_TASK_TRANSITIONS,
  assertTransition,
} from '../utils/stateMachine';
import { nowISO } from '../utils/format';

export function enqueueBedTurnaroundTask(
  db: HmsDatabase,
  session: SessionContext,
  bed: Bed,
  admissionId?: string,
  notes?: string
): HkTask {
  const existing = db.hkTasks.find(
    (t) =>
      t.tenantId === session.tenantId &&
      t.bedId === bed.id &&
      t.taskKind === 'bed_turnaround' &&
      (t.status === 'pending' || t.status === 'in_progress') &&
      t.deletedAt === null
  );
  if (existing) return existing;

  const ts = nowISO();
  const taskNumber = allocateNumber(db, session.tenantId, bed.branchId, 'hk_task', session.userId);
  const task: HkTask = {
    id: generateId('hkt'),
    tenantId: session.tenantId,
    hospitalId: bed.hospitalId,
    branchId: bed.branchId,
    taskNumber,
    taskKind: 'bed_turnaround',
    bedId: bed.id,
    bedCode: bed.bedCode,
    wardName: bed.wardName,
    priority: 'urgent',
    assignedToName: 'Rameshbhai Solanki (HK Team)',
    status: 'pending',
    slaMinutes: 30,
    requestedAt: ts,
    notes: notes ?? `Post-occupancy terminal cleaning for ${bed.bedCode}`,
    admissionId,
    createdAt: ts,
    createdBy: session.userId,
    updatedAt: ts,
    updatedBy: session.userId,
    version: 1,
    deletedAt: null,
  };
  db.hkTasks.unshift(task);
  return task;
}

function postSupportCharge(
  db: HmsDatabase,
  session: SessionContext,
  input: {
    patientId: string;
    sourceRef: string;
    serviceId: string;
    serviceName: string;
    category: string;
    unitPricePaise: number;
    gstPercent?: number;
    description: string;
  }
): Charge {
  const existing = db.charges.find(
    (c) => c.tenantId === session.tenantId && c.sourceRef === input.sourceRef && c.deletedAt === null
  );
  if (existing) return existing;

  const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
  const ts = nowISO();
  const gst = input.gstPercent ?? 0;
  const total = Math.round(input.unitPricePaise * (1 + gst / 100));
  const charge: Charge = {
    id: generateId('chg'),
    tenantId: session.tenantId,
    hospitalId: patient?.hospitalId ?? session.hospitalId,
    branchId: patient?.branchId ?? session.branchId,
    patientId: input.patientId,
    sourceRef: input.sourceRef,
    serviceId: input.serviceId,
    serviceName: input.serviceName,
    category: input.category,
    priceList: patient?.payerClass ?? 'cash',
    quantity: 1,
    unitPricePaise: input.unitPricePaise,
    gstPercent: gst,
    totalPaise: total,
    description: input.description,
    status: 'unbilled',
    createdAt: ts,
    createdBy: session.userId,
    updatedAt: ts,
    updatedBy: session.userId,
    version: 1,
    deletedAt: null,
  };
  db.charges.unshift(charge);
  return charge;
}

const BLOOD_COMPONENT_FEES_PAISE: Record<BloodComponentType, number> = {
  'Whole Blood': 185000,
  PRBC: 165000,
  FFP: 95000,
  'Platelet Concentrate': 125000,
  Cryoprecipitate: 110000,
};

const BLOOD_GROUPS: BloodGroup[] = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'];
const BLOOD_COMPONENTS: BloodComponentType[] = [
  'Whole Blood',
  'PRBC',
  'FFP',
  'Platelet Concentrate',
  'Cryoprecipitate',
];

export const bloodBankApi = {
  getWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'blood_bank.view', 'blood_bank');
    const donors = filterTenantRecords(session, db.bloodDonors).filter((d) => d.branchId === session.branchId);
    const units = filterTenantRecords(session, db.bloodUnits)
      .filter((u) => u.branchId === session.branchId)
      .sort((a, b) => b.collectedAt.localeCompare(a.collectedAt));
    const crossmatches = filterTenantRecords(session, db.bloodCrossmatches)
      .filter((c) => c.branchId === session.branchId)
      .sort((a, b) => b.testedAt.localeCompare(a.testedAt));
    const reactions = filterTenantRecords(session, db.transfusionReactions)
      .filter((r) => r.branchId === session.branchId)
      .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt));

    const now = nowISO();
    const inventoryMatrix = BLOOD_GROUPS.map((group) => {
      const byComp: Record<BloodComponentType, number> = {
        'Whole Blood': 0,
        PRBC: 0,
        FFP: 0,
        'Platelet Concentrate': 0,
        Cryoprecipitate: 0,
      };
      for (const u of units) {
        if (
          u.bloodGroup === group &&
          (u.status === 'available' || u.status === 'reserved') &&
          u.expiresAt >= now
        ) {
          byComp[u.component] += 1;
        }
      }
      return { bloodGroup: group, ...byComp };
    });

    const expiredBlockingCount = units.filter(
      (u) => (u.status === 'available' || u.status === 'reserved' || u.status === 'tested') && u.expiresAt < now
    ).length;

    return {
      donors,
      units,
      crossmatches,
      reactions,
      inventoryMatrix,
      components: BLOOD_COMPONENTS,
      groups: BLOOD_GROUPS,
      expiredBlockingCount,
    };
  },

  registerDonor(
    session: SessionContext,
    input: {
      fullName: string;
      age: number;
      sex: 'M' | 'F' | 'O';
      bloodGroup: BloodGroup;
      mobile: string;
      eligibilityStatus: 'eligible' | 'deferred';
      deferralReason?: string;
    }
  ): BloodDonor {
    const db = getDb();
    requirePermission(db, session, 'blood_bank.create', 'blood_bank');
    if (!input.fullName.trim()) throw new ValidationError('Donor full name is required.');
    if (input.age < 18 || input.age > 65) {
      throw new ValidationError('Voluntary blood donor age must be between 18 and 65 years.');
    }
    if (!/^[6-9]\d{9}$/.test(input.mobile.trim())) {
      throw new ValidationError('Valid 10-digit Indian mobile number is required.');
    }
    const ts = nowISO();
    const seq = db.bloodDonors.filter((d) => d.tenantId === session.tenantId).length + 1;
    const donor: BloodDonor = {
      id: generateId('bdn'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      donorCode: `DON-${String(seq).padStart(4, '0')}`,
      fullName: input.fullName.trim(),
      age: input.age,
      sex: input.sex,
      bloodGroup: input.bloodGroup,
      mobile: input.mobile.trim(),
      eligibilityStatus: input.eligibilityStatus,
      deferralReason: input.eligibilityStatus === 'deferred' ? input.deferralReason?.trim() : undefined,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.bloodDonors.unshift(donor);
    recordAudit(db, session, {
      action: 'create',
      resource: 'blood_bank',
      recordId: donor.id,
      summary: `Registered donor ${donor.donorCode} (${donor.bloodGroup}, ${donor.eligibilityStatus})`,
    });
    persistDb(db);
    return donor;
  },

  collectUnit(
    session: SessionContext,
    input: {
      donorId: string;
      component: BloodComponentType;
      volumeMl: number;
      expiresAt: string;
    }
  ): BloodUnit {
    const db = getDb();
    requirePermission(db, session, 'blood_bank.create', 'blood_bank');
    const donor = db.bloodDonors.find((d) => d.id === input.donorId && d.deletedAt === null);
    if (!donor) throw new NotFoundError('Donor not found.');
    assertTenantScope(db, session, donor.tenantId, 'blood_bank', donor.id);
    if (donor.eligibilityStatus === 'deferred') {
      throw new ValidationError(`Donor ${donor.fullName} is deferred (${donor.deferralReason ?? 'Medically deferred'}).`);
    }
    const ts = nowISO();
    const unitNumber = allocateNumber(db, session.tenantId, session.branchId, 'bb_unit', session.userId);
    const unit: BloodUnit = {
      id: generateId('bbu'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      unitNumber,
      donorId: donor.id,
      donorName: donor.fullName,
      bloodGroup: donor.bloodGroup,
      component: input.component,
      volumeMl: Math.max(50, Math.round(input.volumeMl || 350)),
      collectedAt: ts,
      expiresAt: input.expiresAt,
      status: 'collected',
      screening: {
        hiv: 'pending',
        hbv: 'pending',
        hcv: 'pending',
        malaria: 'pending',
        syphilis: 'pending',
      },
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    donor.lastDonationDate = ts.slice(0, 10);
    db.bloodUnits.unshift(unit);
    recordAudit(db, session, {
      action: 'create',
      resource: 'blood_bank',
      recordId: unit.id,
      summary: `Collected blood unit ${unit.unitNumber} (${unit.bloodGroup} ${unit.component})`,
    });
    persistDb(db);
    return unit;
  },

  recordScreening(
    session: SessionContext,
    unitId: string,
    screening: Record<'hiv' | 'hbv' | 'hcv' | 'malaria' | 'syphilis', ScreeningMarkerResult>,
    markAvailableIfSafe = true
  ): BloodUnit {
    const db = getDb();
    requirePermission(db, session, 'blood_bank.update', 'blood_bank');
    const unit = db.bloodUnits.find((u) => u.id === unitId && u.deletedAt === null);
    if (!unit) throw new NotFoundError('Blood unit not found.');
    assertTenantScope(db, session, unit.tenantId, 'blood_bank', unit.id);

    if (unit.status !== 'collected' && unit.status !== 'tested') {
      throw new ValidationError(`Screening can only be updated on collected/tested units (current: ${unit.status}).`);
    }

    const ts = nowISO();
    unit.screening = { ...screening };
    unit.testedByName = session.userName;
    unit.testedAt = ts;

    const values = Object.values(screening);
    const anyReactive = values.includes('reactive');
    const anyPending = values.includes('pending');

    if (unit.status === 'collected') {
      assertTransition('Blood Unit', BLOOD_UNIT_TRANSITIONS, unit.status, 'tested');
      unit.status = 'tested';
    }

    if (anyReactive) {
      assertTransition('Blood Unit', BLOOD_UNIT_TRANSITIONS, unit.status, 'discarded');
      unit.status = 'discarded';
      unit.discardReason = 'TTI screening reactive — mandatory quarantine discard';
    } else if (markAvailableIfSafe && !anyPending) {
      if (unit.expiresAt < ts) {
        throw new ValidationError(`Unit ${unit.unitNumber} is expired (${unit.expiresAt.slice(0, 10)}); cannot release to inventory.`);
      }
      assertTransition('Blood Unit', BLOOD_UNIT_TRANSITIONS, unit.status, 'available');
      unit.status = 'available';
    }

    unit.updatedAt = ts;
    unit.updatedBy = session.userId;
    unit.version += 1;
    recordAudit(db, session, {
      action: 'update',
      resource: 'blood_bank',
      recordId: unit.id,
      summary: `Blood screening recorded for ${unit.unitNumber} -> ${unit.status}`,
    });
    persistDb(db);
    return unit;
  },

  releaseToAvailable(session: SessionContext, unitId: string): BloodUnit {
    const db = getDb();
    requirePermission(db, session, 'blood_bank.approve', 'blood_bank');
    const unit = db.bloodUnits.find((u) => u.id === unitId && u.deletedAt === null);
    if (!unit) throw new NotFoundError('Blood unit not found.');
    assertTenantScope(db, session, unit.tenantId, 'blood_bank', unit.id);

    const ts = nowISO();
    if (unit.expiresAt < ts) {
      throw new ValidationError(`Expiry block: Unit ${unit.unitNumber} expired on ${unit.expiresAt.slice(0, 10)}.`);
    }
    const markers = Object.values(unit.screening);
    if (markers.includes('reactive') || markers.includes('pending')) {
      throw new ValidationError('All TTI screening markers must be non_reactive before releasing unit to inventory.');
    }
    assertTransition('Blood Unit', BLOOD_UNIT_TRANSITIONS, unit.status, 'available');
    unit.status = 'available';
    unit.updatedAt = ts;
    unit.updatedBy = session.userId;
    persistDb(db);
    return unit;
  },

  performCrossmatch(
    session: SessionContext,
    input: {
      unitId: string;
      patientId: string;
      compatibility: 'compatible' | 'incompatible';
      notes?: string;
    }
  ): BloodCrossmatch {
    const db = getDb();
    requirePermission(db, session, 'blood_bank.update', 'blood_bank');
    const unit = db.bloodUnits.find((u) => u.id === input.unitId && u.deletedAt === null);
    if (!unit) throw new NotFoundError('Blood unit not found.');
    assertTenantScope(db, session, unit.tenantId, 'blood_bank', unit.id);

    const ts = nowISO();
    if (unit.expiresAt < ts) {
      throw new ValidationError(`Expiry block: Blood unit ${unit.unitNumber} expired on ${unit.expiresAt.slice(0, 10)}.`);
    }
    if (unit.status !== 'available' && unit.status !== 'reserved') {
      throw new ValidationError(`Unit ${unit.unitNumber} must be available for crossmatch (status: ${unit.status}).`);
    }

    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const validUntil = new Date(Date.now() + 72 * 3600000).toISOString();
    const seq = db.bloodCrossmatches.filter((c) => c.tenantId === session.tenantId).length + 1;
    const cm: BloodCrossmatch = {
      id: generateId('xm'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      crossmatchNumber: `XM-${String(seq).padStart(5, '0')}`,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      patientBloodGroup: (patient.bloodGroup as BloodGroup) || unit.bloodGroup,
      unitId: unit.id,
      unitNumber: unit.unitNumber,
      unitBloodGroup: unit.bloodGroup,
      component: unit.component,
      compatibility: input.compatibility,
      testedById: session.userId,
      testedByName: session.userName,
      testedAt: ts,
      validUntil,
      notes: input.notes?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    if (input.compatibility === 'compatible' && unit.status === 'available') {
      assertTransition('Blood Unit', BLOOD_UNIT_TRANSITIONS, unit.status, 'reserved');
      unit.status = 'reserved';
      unit.reservedForPatientId = patient.id;
      unit.reservedForPatientName = patient.fullName;
      unit.crossmatchId = cm.id;
      unit.updatedAt = ts;
    }

    db.bloodCrossmatches.unshift(cm);
    recordAudit(db, session, {
      action: 'create',
      resource: 'blood_bank',
      recordId: cm.id,
      summary: `Crossmatch ${cm.crossmatchNumber}: ${unit.unitNumber} x ${patient.uhid} (${input.compatibility})`,
    });
    persistDb(db);
    return cm;
  },

  issueUnit(
    session: SessionContext,
    input: { unitId: string; patientId: string; crossmatchId: string }
  ): BloodUnit {
    const db = getDb();
    requirePermission(db, session, 'blood_bank.approve', 'blood_bank');
    const unit = db.bloodUnits.find((u) => u.id === input.unitId && u.deletedAt === null);
    if (!unit) throw new NotFoundError('Blood unit not found.');
    assertTenantScope(db, session, unit.tenantId, 'blood_bank', unit.id);

    const ts = nowISO();
    if (unit.expiresAt < ts) {
      throw new ValidationError(`Expiry block: Cannot issue expired blood unit ${unit.unitNumber}.`);
    }
    if (!input.crossmatchId) {
      throw new ValidationError('Crossmatch record is mandatory before issuing blood components.');
    }
    const xm = db.bloodCrossmatches.find(
      (c) =>
        c.id === input.crossmatchId &&
        c.unitId === unit.id &&
        c.patientId === input.patientId &&
        c.deletedAt === null
    );
    if (!xm) {
      throw new ValidationError('Issue blocked: Valid crossmatch record for this unit and patient is required.');
    }
    if (xm.compatibility !== 'compatible') {
      throw new ValidationError('Issue blocked: Crossmatch result is incompatible.');
    }
    if (xm.validUntil < ts) {
      throw new ValidationError('Issue blocked: Crossmatch validity (72h) has expired.');
    }

    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');

    assertTransition('Blood Unit', BLOOD_UNIT_TRANSITIONS, unit.status, 'issued');
    unit.status = 'issued';
    unit.crossmatchId = xm.id;
    unit.issuedToPatientId = patient.id;
    unit.issuedToPatientName = patient.fullName;
    unit.issuedToPatientUhid = patient.uhid;
    unit.issuedAt = ts;
    unit.issuedByName = session.userName;
    unit.updatedAt = ts;
    unit.updatedBy = session.userId;
    unit.version += 1;

    const charge = postSupportCharge(db, session, {
      patientId: patient.id,
      sourceRef: `bb_issue:${unit.id}`,
      serviceId: `bb-${unit.component.toLowerCase().replace(/\s+/g, '-')}`,
      serviceName: `Blood Bank Processing & Issue — ${unit.component} (${unit.bloodGroup})`,
      category: 'blood_bank',
      unitPricePaise: BLOOD_COMPONENT_FEES_PAISE[unit.component] ?? 150000,
      description: `Unit ${unit.unitNumber} · Crossmatch ${xm.crossmatchNumber}`,
    });
    unit.chargeId = charge.id;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'blood_bank',
      recordId: unit.id,
      summary: `Issued ${unit.unitNumber} (${unit.bloodGroup} ${unit.component}) to ${patient.uhid} against ${xm.crossmatchNumber}`,
    });
    persistDb(db);
    return unit;
  },

  transitionUnitStatus(
    session: SessionContext,
    unitId: string,
    nextStatus: Extract<BloodUnitStatus, 'transfused' | 'discarded' | 'available'>,
    reason?: string
  ): BloodUnit {
    const db = getDb();
    requirePermission(db, session, 'blood_bank.update', 'blood_bank');
    const unit = db.bloodUnits.find((u) => u.id === unitId && u.deletedAt === null);
    if (!unit) throw new NotFoundError('Blood unit not found.');
    assertTenantScope(db, session, unit.tenantId, 'blood_bank', unit.id);

    if (nextStatus === 'discarded' && (!reason || reason.trim().length < 4)) {
      throw new ValidationError('Discard reason (min 4 characters) is required.');
    }
    assertTransition('Blood Unit', BLOOD_UNIT_TRANSITIONS, unit.status, nextStatus);
    const ts = nowISO();
    unit.status = nextStatus;
    if (nextStatus === 'transfused') unit.transfusedAt = ts;
    if (nextStatus === 'discarded') unit.discardReason = reason?.trim();
    if (nextStatus === 'available') {
      unit.reservedForPatientId = undefined;
      unit.reservedForPatientName = undefined;
      unit.crossmatchId = undefined;
    }
    unit.updatedAt = ts;
    unit.updatedBy = session.userId;
    unit.version += 1;
    persistDb(db);
    return unit;
  },

  reportReaction(
    session: SessionContext,
    input: {
      unitId: string;
      severity: TransfusionReaction['severity'];
      symptoms: string;
      actionTaken: string;
    }
  ): TransfusionReaction {
    const db = getDb();
    requirePermission(db, session, 'blood_bank.create', 'blood_bank');
    const unit = db.bloodUnits.find((u) => u.id === input.unitId && u.deletedAt === null);
    if (!unit) throw new NotFoundError('Blood unit not found.');
    assertTenantScope(db, session, unit.tenantId, 'blood_bank', unit.id);
    if (!unit.issuedToPatientId) {
      throw new ValidationError('Transfusion reaction can only be logged against an issued/transfused unit.');
    }
    const ts = nowISO();
    const rx: TransfusionReaction = {
      id: generateId('bbrx'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      unitId: unit.id,
      unitNumber: unit.unitNumber,
      patientId: unit.issuedToPatientId,
      patientName: unit.issuedToPatientName ?? 'Patient',
      patientUhid: unit.issuedToPatientUhid ?? '',
      severity: input.severity,
      symptoms: input.symptoms.trim(),
      actionTaken: input.actionTaken.trim(),
      reportedByName: session.userName,
      reportedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.transfusionReactions.unshift(rx);
    recordAudit(db, session, {
      action: 'create',
      resource: 'blood_bank',
      recordId: rx.id,
      summary: `Transfusion reaction (${rx.severity}) logged for ${unit.unitNumber} / ${rx.patientUhid}`,
    });
    persistDb(db);
    return rx;
  },
};

export const cssdApi = {
  getWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'cssd.view', 'cssd');
    const sets = filterTenantRecords(session, db.cssdSets)
      .filter((s) => s.branchId === session.branchId)
      .sort((a, b) => a.setCode.localeCompare(b.setCode));
    const cycles = filterTenantRecords(session, db.cssdCycles)
      .filter((c) => c.branchId === session.branchId)
      .sort((a, b) => b.cycleDate.localeCompare(a.cycleDate));
    return { sets, cycles };
  },

  createSet(
    session: SessionContext,
    input: { setCode: string; name: string; department: string; instruments: { name: string; qty: number }[] }
  ): CssdSet {
    const db = getDb();
    requirePermission(db, session, 'cssd.create', 'cssd');
    if (!input.setCode.trim() || !input.name.trim()) {
      throw new ValidationError('Set code and set name are required.');
    }
    const ts = nowISO();
    const set: CssdSet = {
      id: generateId('cset'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      setCode: input.setCode.trim().toUpperCase(),
      name: input.name.trim(),
      department: input.department.trim() || 'OT Complex',
      instruments: input.instruments.length > 0 ? input.instruments : [{ name: 'Standard Tray Instrument', qty: 1 }],
      status: 'dirty',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.cssdSets.unshift(set);
    persistDb(db);
    return set;
  },

  runSterilisationCycle(
    session: SessionContext,
    input: {
      autoclaveId: string;
      batchCode: string;
      temperatureC: number;
      pressurePsi: number;
      holdingMinutes: number;
      chemicalIndicator: 'pass' | 'fail';
      biologicalIndicator: 'pass' | 'fail' | 'pending';
      setIds: string[];
    }
  ): CssdCycle {
    const db = getDb();
    requirePermission(db, session, 'cssd.create', 'cssd');
    if (input.setIds.length === 0) {
      throw new ValidationError('Select at least one instrument set for sterilisation cycle.');
    }
    const sets = db.cssdSets.filter((s) => input.setIds.includes(s.id) && s.deletedAt === null);
    if (sets.length !== input.setIds.length) {
      throw new NotFoundError('One or more selected CSSD sets not found.');
    }
    for (const s of sets) {
      assertTenantScope(db, session, s.tenantId, 'cssd', s.id);
    }

    const ts = nowISO();
    const cycleNumber = allocateNumber(db, session.tenantId, session.branchId, 'cssd_cycle', session.userId);
    const passed =
      input.chemicalIndicator === 'pass' &&
      input.biologicalIndicator !== 'fail' &&
      input.temperatureC >= 121;
    const cycleStatus: CssdCycle['status'] = input.chemicalIndicator === 'fail' || input.biologicalIndicator === 'fail'
      ? 'failed'
      : input.biologicalIndicator === 'pending'
      ? 'running'
      : passed
      ? 'passed'
      : 'failed';

    const cycle: CssdCycle = {
      id: generateId('ccyc'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      cycleNumber,
      autoclaveId: input.autoclaveId.trim() || 'AUTOCLAVE-01',
      batchCode: input.batchCode.trim().toUpperCase(),
      cycleDate: ts,
      temperatureC: input.temperatureC,
      pressurePsi: input.pressurePsi,
      holdingMinutes: input.holdingMinutes,
      chemicalIndicator: input.chemicalIndicator,
      biologicalIndicator: input.biologicalIndicator,
      status: cycleStatus,
      setIds: sets.map((s) => s.id),
      setCodes: sets.map((s) => s.setCode),
      operatorName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    for (const s of sets) {
      s.currentCycleId = cycle.id;
      s.currentBatchCode = cycle.batchCode;
      s.status = cycleStatus === 'passed' ? 'sterile' : cycleStatus === 'running' ? 'sterilising' : 'dirty';
      s.updatedAt = ts;
      s.updatedBy = session.userId;
      s.version += 1;
    }

    db.cssdCycles.unshift(cycle);
    recordAudit(db, session, {
      action: 'create',
      resource: 'cssd',
      recordId: cycle.id,
      summary: `CSSD Cycle ${cycle.cycleNumber} (Batch ${cycle.batchCode}): ${cycle.status}`,
    });
    persistDb(db);
    return cycle;
  },

  issueSet(session: SessionContext, setId: string, issuedToLocation: string): CssdSet {
    const db = getDb();
    requirePermission(db, session, 'cssd.update', 'cssd');
    const set = db.cssdSets.find((s) => s.id === setId && s.deletedAt === null);
    if (!set) throw new NotFoundError('CSSD set not found.');
    assertTenantScope(db, session, set.tenantId, 'cssd', set.id);

    const cycle = set.currentCycleId
      ? db.cssdCycles.find((c) => c.id === set.currentCycleId && c.deletedAt === null)
      : undefined;
    if (!cycle || cycle.status !== 'passed' || cycle.chemicalIndicator !== 'pass' || cycle.biologicalIndicator !== 'pass') {
      throw new ValidationError(
        `Issue blocked: Set ${set.setCode} cannot be issued without a passed sterilisation cycle (CI & BI pass).`
      );
    }
    assertTransition('CSSD Set', CSSD_SET_TRANSITIONS, set.status, 'issued');
    const ts = nowISO();
    set.status = 'issued';
    set.issuedToLocation = issuedToLocation.trim() || 'OT-1';
    set.issuedAt = ts;
    set.issuedByName = session.userName;
    set.updatedAt = ts;
    set.version += 1;
    persistDb(db);
    return set;
  },

  returnSet(session: SessionContext, setId: string): CssdSet {
    const db = getDb();
    requirePermission(db, session, 'cssd.update', 'cssd');
    const set = db.cssdSets.find((s) => s.id === setId && s.deletedAt === null);
    if (!set) throw new NotFoundError('CSSD set not found.');
    assertTenantScope(db, session, set.tenantId, 'cssd', set.id);

    assertTransition('CSSD Set', CSSD_SET_TRANSITIONS, set.status, 'returned');
    const ts = nowISO();
    set.status = 'returned';
    set.returnedAt = ts;
    set.updatedAt = ts;
    // Immediately queue as dirty for decontamination
    assertTransition('CSSD Set', CSSD_SET_TRANSITIONS, set.status, 'dirty');
    set.status = 'dirty';
    set.issuedToLocation = undefined;
    set.version += 1;
    persistDb(db);
    return set;
  },

  recallBatch(session: SessionContext, batchCode: string, reason: string): { cycle: CssdCycle; affectedSets: CssdSet[] } {
    const db = getDb();
    requirePermission(db, session, 'cssd.approve', 'cssd');
    if (!reason.trim() || reason.trim().length < 5) {
      throw new ValidationError('Batch recall reason (min 5 characters) is required.');
    }
    const code = batchCode.trim().toUpperCase();
    const cycle = db.cssdCycles.find(
      (c) => c.tenantId === session.tenantId && c.batchCode === code && c.deletedAt === null
    );
    if (!cycle) throw new NotFoundError(`CSSD batch ${code} not found.`);

    const ts = nowISO();
    cycle.status = 'recalled';
    cycle.recallReason = reason.trim();
    cycle.recalledAt = ts;
    cycle.updatedAt = ts;

    const affectedSets = db.cssdSets.filter(
      (s) =>
        s.tenantId === session.tenantId &&
        s.currentBatchCode === code &&
        (s.status === 'sterile' || s.status === 'issued') &&
        s.deletedAt === null
    );
    for (const s of affectedSets) {
      assertTransition('CSSD Set', CSSD_SET_TRANSITIONS, s.status, 'recalled');
      s.status = 'recalled';
      s.recallReason = reason.trim();
      s.updatedAt = ts;
      s.version += 1;
    }

    recordAudit(db, session, {
      action: 'approve',
      resource: 'cssd',
      recordId: cycle.id,
      summary: `Recalled CSSD Batch ${code} (${affectedSets.length} set(s) recalled): ${reason.trim()}`,
      reason: reason.trim(),
    });
    persistDb(db);
    return { cycle, affectedSets };
  },
};

const DIET_ORDER_TRANSITIONS: Record<DietOrderStatus, DietOrderStatus[]> = {
  ordered: ['ticket_generated', 'cancelled'],
  ticket_generated: ['preparing', 'dispatched', 'delivered', 'cancelled'],
  preparing: ['dispatched', 'delivered', 'cancelled'],
  dispatched: ['delivered'],
  delivered: [],
  cancelled: [],
};

export const dietaryApi = {
  getWorkspace(session: SessionContext) {
    const db = normalizeDbShape(getDb());
    requirePermission(db, session, 'dietary.view', 'dietary');
    const orders = filterTenantRecords(session, db.dietOrders)
      .filter((o) => o && (!session.branchId || o.branchId === session.branchId))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const activeAdmissions = filterTenantRecords(session, db.ipdAdmissions).filter(
      (a) => a && a.status !== 'discharged' && (!session.branchId || a.branchId === session.branchId)
    );
    return { orders, activeAdmissions };
  },

  createDietOrder(
    session: SessionContext,
    input: {
      patientId: string;
      admissionId?: string;
      wardBed: string;
      dietType: TherapeuticDietType;
      mealSlot: DietOrder['mealSlot'];
      mealItems: string[];
      calorieTarget?: number;
      specialInstructions?: string;
      billableMeal?: boolean;
      mealChargePaise?: number;
    }
  ): DietOrder {
    const db = normalizeDbShape(getDb());
    requirePermission(db, session, 'dietary.create', 'dietary');
    if (!input.patientId || !input.patientId.trim()) {
      throw new ValidationError('Please select a patient for the diet order.');
    }
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const isNpo = input.dietType === 'NPO';
    const cleanedItems = Array.isArray(input.mealItems)
      ? input.mealItems.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean)
      : [];
    if (!isNpo && cleanedItems.length === 0) {
      throw new ValidationError('Enter at least one meal item for a non-NPO diet order.');
    }

    const admission = input.admissionId
      ? db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null)
      : undefined;
    if (admission) {
      assertTenantScope(db, session, admission.tenantId, 'ipd', admission.id);
    }

    const ts = nowISO();
    const seq = db.dietOrders.filter((o) => o.tenantId === session.tenantId).length + 1;
    const billableMeal = !isNpo && Boolean(input.billableMeal);
    const order: DietOrder = {
      id: generateId('diet'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      orderNumber: `DIET-${String(seq).padStart(5, '0')}`,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      admissionId: admission?.id,
      wardBed: input.wardBed.trim() || admission?.bedCode || 'Ward Bed',
      dietType: input.dietType,
      isNpo,
      mealSlot: input.mealSlot,
      mealItems: isNpo ? ['NPO — Nil Per Oral'] : cleanedItems,
      calorieTarget: input.calorieTarget,
      specialInstructions: input.specialInstructions?.trim() || undefined,
      status: 'ordered',
      billableMeal,
      mealChargePaise: billableMeal ? Math.max(0, input.mealChargePaise ?? 25000) : 0,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.dietOrders.unshift(order);
    recordAudit(db, session, {
      action: 'create',
      resource: 'dietary',
      recordId: order.id,
      summary: `Created ${order.dietType} diet order ${order.orderNumber} (${order.mealSlot}) for ${patient.uhid}`,
    });
    persistDb(db);
    return order;
  },

  generateKitchenTicket(session: SessionContext, orderId: string): DietOrder {
    const db = normalizeDbShape(getDb());
    requirePermission(db, session, 'dietary.update', 'dietary');
    const order = db.dietOrders.find((o) => o.id === orderId && o.deletedAt === null);
    if (!order) throw new NotFoundError('Diet order not found.');
    assertTenantScope(db, session, order.tenantId, 'dietary', order.id);

    if (order.status !== 'ordered') {
      throw new ValidationError(`Kitchen ticket already generated or closed (status: ${order.status}).`);
    }

    // Check 1: NPO conflict (either this order is NPO or patient has another active NPO order)
    const activeNpo = db.dietOrders.some(
      (o) =>
        o.tenantId === session.tenantId &&
        o.patientId === order.patientId &&
        o.isNpo &&
        o.status !== 'cancelled' &&
        o.deletedAt === null
    );
    if (order.isNpo || activeNpo) {
      throw new ValidationError(
        `Ticket blocked: Patient ${order.patientName} (${order.patientUhid}) has an active NPO (Nil Per Oral) order.`
      );
    }

    // Check 2: Food / ingredient allergy conflict (recorded patient + EMR allergies)
    const patient = db.patients.find((p) => p.id === order.patientId && p.deletedAt === null);
    const patientAllergies = Array.isArray(patient?.allergies) ? patient.allergies : [];
    const emrAllergies = db.allergies
      .filter(
        (a) =>
          a.tenantId === session.tenantId &&
          a.patientId === order.patientId &&
          a.status === 'active' &&
          a.deletedAt === null
      )
      .map((a) => a.substance);
    const allAllergens = [...patientAllergies, ...emrAllergies]
      .filter((x): x is string => typeof x === 'string')
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);

    const safeMealItems = Array.isArray(order.mealItems) ? order.mealItems : [];
    const conflicts: string[] = [];
    for (const item of safeMealItems) {
      if (typeof item !== 'string') continue;
      const lower = item.toLowerCase();
      for (const allergen of allAllergens) {
        if (
          lower.includes(allergen) ||
          (allergen.includes('dairy') && lower.includes('milk')) ||
          (allergen.includes('nut') && lower.includes('peanut'))
        ) {
          conflicts.push(`"${item}" conflicts with recorded allergy "${allergen}"`);
        }
      }
    }
    if (conflicts.length > 0) {
      throw new ValidationError(`Dietary allergy block: ${conflicts.join('; ')}.`);
    }

    const ts = nowISO();
    order.kitchenTicketNumber = `KOT-${order.orderNumber.slice(-5)}`;
    order.ticketGeneratedAt = ts;
    order.status = 'ticket_generated';
    order.updatedAt = ts;
    order.updatedBy = session.userId;
    order.version += 1;

    if (order.billableMeal && order.mealChargePaise > 0) {
      const chg = postSupportCharge(db, session, {
        patientId: order.patientId,
        sourceRef: `diet_order:${order.id}`,
        serviceId: 'diet-therapeutic-meal',
        serviceName: `Therapeutic / Special Meal (${order.dietType} — ${order.mealSlot})`,
        category: 'dietary',
        unitPricePaise: order.mealChargePaise,
        description: `Kitchen Ticket ${order.kitchenTicketNumber}`,
      });
      order.chargeId = chg.id;
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'dietary',
      recordId: order.id,
      summary: `Generated KOT ${order.kitchenTicketNumber} for diet order ${order.orderNumber} (${order.patientUhid})`,
    });
    persistDb(db);
    return order;
  },

  advanceStatus(session: SessionContext, orderId: string, nextStatus: DietOrderStatus): DietOrder {
    const db = normalizeDbShape(getDb());
    requirePermission(db, session, 'dietary.update', 'dietary');
    const order = db.dietOrders.find((o) => o.id === orderId && o.deletedAt === null);
    if (!order) throw new NotFoundError('Diet order not found.');
    assertTenantScope(db, session, order.tenantId, 'dietary', order.id);

    if (nextStatus === 'ticket_generated') {
      return this.generateKitchenTicket(session, orderId);
    }

    assertTransition('Diet Order', DIET_ORDER_TRANSITIONS, order.status, nextStatus);
    const ts = nowISO();
    order.status = nextStatus;
    if (nextStatus === 'delivered') {
      order.deliveredAt = ts;
      order.deliveredByName = session.userName;
    }
    order.updatedAt = ts;
    order.updatedBy = session.userId;
    order.version += 1;
    recordAudit(db, session, {
      action: 'update',
      resource: 'dietary',
      recordId: order.id,
      summary: `Diet order ${order.orderNumber} transitioned to ${nextStatus}`,
    });
    persistDb(db);
    return order;
  },
};

export const housekeepingApi = {
  getWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'housekeeping.view', 'housekeeping');
    const tasks = filterTenantRecords(session, db.hkTasks)
      .filter((t) => t.branchId === session.branchId)
      .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
    const linenLogs = filterTenantRecords(session, db.linenLogs)
      .filter((l) => l.branchId === session.branchId)
      .sort((a, b) => b.logDate.localeCompare(a.logDate));
    const bmwLogs = filterTenantRecords(session, db.bmwLogs)
      .filter((b) => b.branchId === session.branchId)
      .sort((a, b) => b.logDate.localeCompare(a.logDate));
    const facilityTickets = filterTenantRecords(session, db.facilityTickets)
      .filter((f) => f.branchId === session.branchId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const cleaningBeds = filterTenantRecords(session, db.beds).filter(
      (b) => b.branchId === session.branchId && b.status === 'cleaning'
    );
    return { tasks, linenLogs, bmwLogs, facilityTickets, cleaningBeds };
  },

  createTask(
    session: SessionContext,
    input: {
      taskKind: HkTaskKind;
      bedId?: string;
      wardName: string;
      priority: 'urgent' | 'routine';
      assignedToName: string;
      slaMinutes?: number;
      notes?: string;
    }
  ): HkTask {
    const db = getDb();
    requirePermission(db, session, 'housekeeping.create', 'housekeeping');
    const bed = input.bedId ? db.beds.find((b) => b.id === input.bedId && b.deletedAt === null) : undefined;
    const ts = nowISO();
    const taskNumber = allocateNumber(db, session.tenantId, session.branchId, 'hk_task', session.userId);
    const task: HkTask = {
      id: generateId('hkt'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      taskNumber,
      taskKind: input.taskKind,
      bedId: bed?.id,
      bedCode: bed?.bedCode,
      wardName: bed?.wardName ?? (input.wardName.trim() || 'General Ward'),
      priority: input.priority,
      assignedToName: input.assignedToName.trim() || 'Housekeeping Duty Staff',
      status: 'pending',
      slaMinutes: input.slaMinutes ?? (input.priority === 'urgent' ? 30 : 60),
      requestedAt: ts,
      notes: input.notes?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.hkTasks.unshift(task);
    persistDb(db);
    return task;
  },

  transitionTask(session: SessionContext, taskId: string, nextStatus: HkTaskStatus): HkTask {
    const db = getDb();
    requirePermission(db, session, 'housekeeping.update', 'housekeeping');
    const task = db.hkTasks.find((t) => t.id === taskId && t.deletedAt === null);
    if (!task) throw new NotFoundError('Housekeeping task not found.');
    assertTenantScope(db, session, task.tenantId, 'housekeeping', task.id);

    assertTransition('Housekeeping task', HK_TASK_TRANSITIONS, task.status, nextStatus);
    const ts = nowISO();
    task.status = nextStatus;
    if (nextStatus === 'in_progress') {
      task.startedAt = ts;
    }
    if (nextStatus === 'completed') {
      task.completedAt = ts;
      const mins = Math.max(1, Math.round((new Date(ts).getTime() - new Date(task.requestedAt).getTime()) / 60000));
      task.turnaroundMinutes = mins;

      // Bed-turnaround link: return linked bed from cleaning -> available ONLY upon housekeeping completion
      if (task.bedId) {
        const bed = db.beds.find((b) => b.id === task.bedId && b.deletedAt === null);
        if (bed && bed.status === 'cleaning') {
          bed.status = 'available';
          bed.updatedAt = ts;
          bed.updatedBy = session.userId;
          bed.version += 1;
        }
      }
      if (task.admissionId) {
        const clr = db.dischargeClearances.find(
          (c) => c.admissionId === task.admissionId && c.department === 'housekeeping' && c.status === 'pending'
        );
        if (clr) {
          clr.status = 'cleared';
          clr.clearedAt = ts;
          clr.clearedBy = session.userId;
          clr.clearedByName = session.userName;
          clr.remarks = `Completed via ${task.taskNumber}`;
        }
      }
    }
    task.updatedAt = ts;
    task.updatedBy = session.userId;
    task.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'housekeeping',
      recordId: task.id,
      summary: `Housekeeping ${task.taskNumber} (${task.bedCode ?? task.wardName}) -> ${nextStatus}`,
    });
    persistDb(db);
    return task;
  },

  logLinen(
    session: SessionContext,
    input: { wardName: string; itemName: string; dirtyQty: number; cleanIssuedQty: number; damagedQty: number }
  ): LinenLog {
    const db = getDb();
    requirePermission(db, session, 'housekeeping.create', 'housekeeping');
    const ts = nowISO();
    const row: LinenLog = {
      id: generateId('lin'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      logDate: ts.slice(0, 10),
      wardName: input.wardName.trim(),
      itemName: input.itemName.trim(),
      dirtyQty: Math.max(0, input.dirtyQty),
      cleanIssuedQty: Math.max(0, input.cleanIssuedQty),
      damagedQty: Math.max(0, input.damagedQty),
      status: input.cleanIssuedQty > 0 ? 'issued' : 'collected',
      handledByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.linenLogs.unshift(row);
    persistDb(db);
    return row;
  },

  logBmw(
    session: SessionContext,
    input: { wardName: string; yellowKg: number; redKg: number; whiteKg: number; blueKg: number; handedOverTo: string }
  ): BmwLog {
    const db = getDb();
    requirePermission(db, session, 'housekeeping.create', 'housekeeping');
    const ts = nowISO();
    const seq = db.bmwLogs.filter((b) => b.tenantId === session.tenantId).length + 1;
    const row: BmwLog = {
      id: generateId('bmw'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      logDate: ts.slice(0, 10),
      wardName: input.wardName.trim(),
      yellowKg: Math.max(0, input.yellowKg),
      redKg: Math.max(0, input.redKg),
      whiteKg: Math.max(0, input.whiteKg),
      blueKg: Math.max(0, input.blueKg),
      manifestNumber: `BMW-${ts.slice(0, 7).replace('-', '')}-${String(seq).padStart(4, '0')}`,
      handedOverTo: input.handedOverTo.trim() || 'CBWTF Authorised Vehicle',
      status: 'logged',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.bmwLogs.unshift(row);
    persistDb(db);
    return row;
  },

  dispatchBmw(session: SessionContext, id: string): BmwLog {
    const db = getDb();
    requirePermission(db, session, 'housekeeping.update', 'housekeeping');
    const row = db.bmwLogs.find((b) => b.id === id && b.deletedAt === null);
    if (!row) throw new NotFoundError('BMW log not found.');
    assertTenantScope(db, session, row.tenantId, 'housekeeping', row.id);
    row.status = 'dispatched';
    row.updatedAt = nowISO();
    persistDb(db);
    return row;
  },

  createFacilityTicket(
    session: SessionContext,
    input: {
      location: string;
      category: FacilityTicket['category'];
      description: string;
      priority: 'urgent' | 'routine';
    }
  ): FacilityTicket {
    const db = getDb();
    requirePermission(db, session, 'housekeeping.create', 'housekeeping');
    if (!input.description.trim()) throw new ValidationError('Maintenance issue description is required.');
    const ts = nowISO();
    const seq = db.facilityTickets.filter((f) => f.tenantId === session.tenantId).length + 1;
    const tkt: FacilityTicket = {
      id: generateId('fac'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      ticketNumber: `FAC-${String(seq).padStart(5, '0')}`,
      location: input.location.trim(),
      category: input.category,
      description: input.description.trim(),
      priority: input.priority,
      status: 'open',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.facilityTickets.unshift(tkt);
    persistDb(db);
    return tkt;
  },

  updateFacilityTicket(
    session: SessionContext,
    ticketId: string,
    status: FacilityTicketStatus,
    assignedToName?: string,
    resolutionNotes?: string
  ): FacilityTicket {
    const db = getDb();
    requirePermission(db, session, 'housekeeping.update', 'housekeeping');
    const tkt = db.facilityTickets.find((f) => f.id === ticketId && f.deletedAt === null);
    if (!tkt) throw new NotFoundError('Facility ticket not found.');
    assertTenantScope(db, session, tkt.tenantId, 'housekeeping', tkt.id);
    const ts = nowISO();
    tkt.status = status;
    if (assignedToName) tkt.assignedToName = assignedToName.trim();
    if (status === 'resolved') {
      tkt.resolvedAt = ts;
      tkt.resolutionNotes = resolutionNotes?.trim() || 'Resolved by engineering team';
    }
    tkt.updatedAt = ts;
    persistDb(db);
    return tkt;
  },
};
