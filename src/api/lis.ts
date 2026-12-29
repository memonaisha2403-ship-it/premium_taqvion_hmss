import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Charge } from '../types/opd';
import type {
  LabQcEntry,
  LabReferenceRange,
  LabReportVersion,
  LabResultParameterValue,
  LabSpecimenStatus,
  LabTestCatalogItem,
  LabWorkOrder,
  ResultFlag,
} from '../types/lis';
import { allocateNumber, generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { assertTransition, LAB_SPECIMEN_TRANSITIONS } from '../utils/stateMachine';
import { computeSignatureDigest } from '../utils/qr';
import { nowISO } from '../utils/format';
import type { LetterheadConfig } from '../types/tenant';
import type { ClinicalOrder } from '../types/emr';

function pickReferenceRange(ranges: LabReferenceRange[], age: number, sex: 'M' | 'F' | 'O'): LabReferenceRange | undefined {
  return (
    ranges.find((r) => r.sex === sex && age >= r.minAgeYears && age <= r.maxAgeYears) ??
    ranges.find((r) => r.sex === 'Any' && age >= r.minAgeYears && age <= r.maxAgeYears) ??
    ranges[0]
  );
}

function evaluateFlag(
  dataType: LabTestCatalogItem['parameters'][number]['dataType'],
  rawText: string,
  range?: LabReferenceRange
): { flag: ResultFlag; numeric?: number; refLabel: string } {
  if (dataType !== 'numeric' && dataType !== 'calculated' || !range) {
    const refLabel = range?.textReference ?? 'Reference';
    const isAbnormal = /positive|reactive|detected|growth/i.test(rawText) && !/no growth|non-reactive|negative/i.test(rawText);
    return { flag: isAbnormal ? 'abnormal' : 'normal', refLabel };
  }
  const num = Number(rawText);
  const refLabel =
    range.low !== undefined && range.high !== undefined
      ? `${range.low} – ${range.high}`
      : range.high !== undefined
      ? `< ${range.high}`
      : range.low !== undefined
      ? `>= ${range.low}`
      : '';
  if (Number.isNaN(num)) {
    return { flag: 'abnormal', refLabel };
  }
  if (range.criticalLow !== undefined && num <= range.criticalLow) {
    return { flag: 'critical_low', numeric: num, refLabel };
  }
  if (range.criticalHigh !== undefined && num >= range.criticalHigh) {
    return { flag: 'critical_high', numeric: num, refLabel };
  }
  if (range.low !== undefined && num < range.low) {
    return { flag: 'low', numeric: num, refLabel };
  }
  if (range.high !== undefined && num > range.high) {
    return { flag: 'high', numeric: num, refLabel };
  }
  return { flag: 'normal', numeric: num, refLabel };
}

export function formatHospitalAddressLine(
  addr?: { line1?: string; line2?: string; city?: string; state?: string; pincode?: string }
): string {
  if (!addr) return '';
  return [addr.line1, addr.line2, addr.city, addr.state, addr.pincode]
    .map((s) => (s ?? '').trim())
    .filter(Boolean)
    .join(', ');
}

export function buildDraftReportPreview(order: LabWorkOrder): LabReportVersion {
  const ts = nowISO();
  return {
    id: `draft-${order.id}`,
    tenantId: order.tenantId,
    hospitalId: order.hospitalId,
    branchId: order.branchId,
    labWorkOrderId: order.id,
    accessionNumber: order.accessionNumber,
    barcodeValue: order.barcodeValue,
    reportNumber: `DRAFT-${order.accessionNumber}`,
    versionNumber: 0,
    status: 'pending_correction_approval',
    workOrderStatus: order.status,
    isDraftPreview: true,
    isOutsourced: order.isOutsourced,
    outsourcedLabName: order.outsourcedLabName,
    patientId: order.patientId,
    patientName: order.patientName,
    patientUhid: order.patientUhid,
    patientAgeYears: order.patientAgeYears,
    patientSex: order.patientSex,
    orderingDoctorId: order.orderingDoctorId,
    orderingDoctorName: order.orderingDoctorName,
    testName: order.testName,
    specimenType: order.specimenType,
    collectedAt: order.collectedAt,
    enteredAt: order.enteredAt,
    verifiedAt: order.verifiedAt,
    validatedAt: order.validatedAt,
    resultValues: order.resultValues,
    interpretation: order.interpretation ?? 'Preliminary — awaiting final validation and release.',
    hasCriticalValue: order.hasCriticalValue,
    verifiedByName: order.verifiedByName ?? 'Pending Technician Verification',
    validatedByName: order.validatedByName ?? 'Pending Pathologist Validation',
    releasedAt: '',
    verificationToken: 'DRAFT-NOT-RELEASED',
    createdAt: order.createdAt,
    createdBy: order.createdBy,
    updatedAt: ts,
    updatedBy: order.updatedBy,
    version: order.version,
    deletedAt: null,
  };
}

function nextUniqueReportSequence(db: ReturnType<typeof getDb>, tenantId: string): number {
  let maxSeq = 0;
  for (const r of db.labReportVersions) {
    if (r.tenantId !== tenantId) continue;
    const m = /\/(\d+)(?:-V\d+)?$/.exec(r.reportNumber);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return maxSeq + 1;
}

export const lisApi = {
  getLetterhead(session: SessionContext, hospitalId?: string): LetterheadConfig | undefined {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    const hosp =
      db.hospitals.find(
        (h) => h.tenantId === session.tenantId && h.deletedAt === null && (!hospitalId || h.id === hospitalId)
      ) ?? db.hospitals.find((h) => h.tenantId === session.tenantId && h.deletedAt === null);
    return hosp?.letterhead;
  },

  getHospitalInfo(
    session: SessionContext,
    hospitalId?: string
  ): {
    name: string;
    phone?: string;
    email?: string;
    addressLine?: string;
    letterhead?: LetterheadConfig;
  } {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    const hosp =
      db.hospitals.find(
        (h) => h.tenantId === session.tenantId && h.deletedAt === null && (!hospitalId || h.id === hospitalId)
      ) ?? db.hospitals.find((h) => h.tenantId === session.tenantId && h.deletedAt === null);
    return {
      name: hosp?.name ?? 'Hospital Laboratory',
      phone: hosp?.phone,
      email: hosp?.email,
      addressLine: formatHospitalAddressLine(hosp?.address),
      letterhead: hosp?.letterhead,
    };
  },

  getReportPreview(session: SessionContext, workOrderId: string): LabReportVersion {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    if (session.activeRoleCode === 'patient_portal') {
      throw new ForbiddenError('Draft or unreleased lab reports cannot be viewed from the Patient Portal.');
    }
    const order = db.labWorkOrders.find((w) => w.id === workOrderId && w.deletedAt === null);
    if (!order) throw new NotFoundError('Lab work order not found.');
    assertTenantScope(db, session, order.tenantId, 'lab', workOrderId);
    if (order.resultValues.length === 0) {
      throw new ValidationError('No saved results available to preview yet.');
    }
    if (order.status === 'released') {
      const released = db.labReportVersions
        .filter((r) => r.tenantId === session.tenantId && r.labWorkOrderId === order.id && r.status === 'released' && r.deletedAt === null)
        .sort((a, b) => b.versionNumber - a.versionNumber)[0];
      if (released) return released;
    }
    return buildDraftReportPreview(order);
  },

  listPendingClinicalLabOrders(session: SessionContext): ClinicalOrder[] {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    const accessionedOrderIds = new Set(
      filterTenantRecords(session, db.labWorkOrders)
        .map((w) => w.clinicalOrderId)
        .filter(Boolean)
    );
    return filterTenantRecords(session, db.clinicalOrders)
      .filter(
        (o) =>
          o.orderType === 'lab' &&
          o.status !== 'cancelled' &&
          !accessionedOrderIds.has(o.id)
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  listCatalog(session: SessionContext): LabTestCatalogItem[] {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    return filterTenantRecords(session, db.labTestCatalog).sort((a, b) => a.code.localeCompare(b.code));
  },

  saveCatalogTest(
    session: SessionContext,
    input: {
      id?: string;
      code: string;
      name: string;
      shortName?: string;
      category: LabTestCatalogItem['category'];
      department?: string;
      isProfile: boolean;
      panelTestIds?: string[];
      specimenType: LabTestCatalogItem['specimenType'];
      containerColor: string;
      sampleVolume?: string;
      collectionInstructions?: string;
      patientPreparation?: string;
      processingMethod?: string;
      analyzer?: string;
      methodology?: string;
      reportFormat?: string;
      loincCode?: string;
      clinicalNotes?: string;
      tatMinutes: number;
      isOutsourced: boolean;
      outsourcedLabName?: string;
      cashPricePaise: number;
      isActive?: boolean;
      parameters: LabTestCatalogItem['parameters'];
    }
  ): LabTestCatalogItem {
    const db = getDb();
    requirePermission(db, session, input.id ? 'lab.update' : 'lab.create', 'lab');
    if (!input.code.trim() || !input.name.trim()) {
      throw new ValidationError('Test code and name are required.');
    }
    const normCode = input.code.trim().toUpperCase();
    const dup = db.labTestCatalog.find(
      (t) =>
        t.tenantId === session.tenantId &&
        t.deletedAt === null &&
        t.code.trim().toUpperCase() === normCode &&
        t.id !== input.id
    );
    if (dup) {
      throw new ValidationError(`A lab test with code "${normCode}" already exists.`);
    }

    const orderedParams = input.parameters.map((p, idx) => ({
      ...p,
      code: p.code.trim().toUpperCase() || `P${idx + 1}`,
      name: p.name.trim() || `Parameter ${idx + 1}`,
      displayOrder: idx + 1,
      isActive: p.isActive ?? true,
    }));

    const ts = nowISO();
    if (input.id) {
      const existing = db.labTestCatalog.find((t) => t.id === input.id && t.deletedAt === null);
      if (!existing) throw new NotFoundError('Lab test not found.');
      assertTenantScope(db, session, existing.tenantId, 'lab', existing.id);
      Object.assign(existing, {
        ...input,
        code: normCode,
        name: input.name.trim(),
        parameters: orderedParams,
        isActive: input.isActive ?? existing.isActive,
        updatedAt: ts,
        updatedBy: session.userId,
        version: existing.version + 1,
      });
      recordAudit(db, session, {
        action: 'update',
        resource: 'lab',
        recordId: existing.id,
        summary: `Updated lab catalogue test ${normCode} (${orderedParams.length} params)`,
      });
      persistDb(db);
      return existing;
    }

    const item: LabTestCatalogItem = {
      id: generateId('lt'),
      tenantId: session.tenantId,
      code: normCode,
      name: input.name.trim(),
      shortName: input.shortName?.trim() || undefined,
      category: input.category,
      department: input.department?.trim() || undefined,
      isProfile: input.isProfile,
      panelTestIds: input.panelTestIds,
      specimenType: input.specimenType,
      containerColor: input.containerColor.trim() || 'Standard Tube',
      sampleVolume: input.sampleVolume?.trim() || undefined,
      collectionInstructions: input.collectionInstructions?.trim() || undefined,
      patientPreparation: input.patientPreparation?.trim() || undefined,
      processingMethod: input.processingMethod?.trim() || undefined,
      analyzer: input.analyzer?.trim() || undefined,
      methodology: input.methodology?.trim() || undefined,
      reportFormat: input.reportFormat?.trim() || undefined,
      loincCode: input.loincCode?.trim() || undefined,
      clinicalNotes: input.clinicalNotes?.trim() || undefined,
      tatMinutes: input.tatMinutes,
      isOutsourced: input.isOutsourced,
      outsourcedLabName: input.outsourcedLabName?.trim() || undefined,
      cashPricePaise: input.cashPricePaise,
      parameters: orderedParams,
      isActive: input.isActive ?? true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.labTestCatalog.unshift(item);
    recordAudit(db, session, {
      action: 'create',
      resource: 'lab',
      recordId: item.id,
      summary: `Created lab catalogue test ${normCode} (${orderedParams.length} params)`,
    });
    persistDb(db);
    return item;
  },

  duplicateCatalogTest(session: SessionContext, testId: string): LabTestCatalogItem {
    const db = getDb();
    requirePermission(db, session, 'lab.create', 'lab');
    const src = db.labTestCatalog.find((t) => t.id === testId && t.deletedAt === null);
    if (!src) throw new NotFoundError('Lab test not found.');
    assertTenantScope(db, session, src.tenantId, 'lab', src.id);
    const ts = nowISO();
    const copy: LabTestCatalogItem = {
      ...src,
      id: generateId('lt'),
      code: `${src.code}-COPY-${Math.floor(Math.random() * 90 + 10)}`,
      name: `${src.name} (Copy)`,
      parameters: src.parameters.map((p, idx) => ({
        ...p,
        id: `prm-${Date.now()}-${idx}`,
        ranges: p.ranges.map((r) => ({ ...r })),
      })),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.labTestCatalog.unshift(copy);
    persistDb(db);
    return copy;
  },

  toggleCatalogTestActive(session: SessionContext, testId: string): LabTestCatalogItem {
    const db = getDb();
    requirePermission(db, session, 'lab.update', 'lab');
    const item = db.labTestCatalog.find((t) => t.id === testId && t.deletedAt === null);
    if (!item) throw new NotFoundError('Lab test not found.');
    assertTenantScope(db, session, item.tenantId, 'lab', item.id);
    item.isActive = !item.isActive;
    item.updatedAt = nowISO();
    item.updatedBy = session.userId;
    item.version += 1;
    persistDb(db);
    return item;
  },

  deleteUnusedCatalogTest(session: SessionContext, testId: string): void {
    const db = getDb();
    requirePermission(db, session, 'lab.update', 'lab');
    const item = db.labTestCatalog.find((t) => t.id === testId && t.deletedAt === null);
    if (!item) throw new NotFoundError('Lab test not found.');
    assertTenantScope(db, session, item.tenantId, 'lab', item.id);
    const used = db.labWorkOrders.some((w) => w.testId === testId && w.deletedAt === null);
    if (used) {
      throw new ValidationError(
        `Cannot delete "${item.name}" because it has existing work orders. Deactivate it instead.`
      );
    }
    item.deletedAt = nowISO();
    item.updatedAt = item.deletedAt;
    item.updatedBy = session.userId;
    persistDb(db);
  },

  importCatalogTests(
    session: SessionContext,
    rawItems: Partial<LabTestCatalogItem>[]
  ): { imported: number; skipped: number } {
    const db = getDb();
    requirePermission(db, session, 'lab.create', 'lab');
    let imported = 0;
    let skipped = 0;
    const ts = nowISO();
    for (const raw of rawItems) {
      const code = String(raw.code ?? '').trim().toUpperCase();
      const name = String(raw.name ?? '').trim();
      if (!code || !name) {
        skipped += 1;
        continue;
      }
      const exists = db.labTestCatalog.some(
        (t) => t.tenantId === session.tenantId && t.deletedAt === null && t.code.toUpperCase() === code
      );
      if (exists) {
        skipped += 1;
        continue;
      }
      db.labTestCatalog.unshift({
        id: generateId('lt'),
        tenantId: session.tenantId,
        code,
        name,
        shortName: raw.shortName,
        category: (raw.category as LabTestCatalogItem['category']) || 'biochemistry',
        department: raw.department,
        isProfile: Boolean(raw.isProfile),
        panelTestIds: Array.isArray(raw.panelTestIds) ? raw.panelTestIds : undefined,
        specimenType: (raw.specimenType as LabTestCatalogItem['specimenType']) || 'Serum (SST)',
        containerColor: raw.containerColor || 'Yellow (SST)',
        tatMinutes: Number(raw.tatMinutes) || 120,
        isOutsourced: Boolean(raw.isOutsourced),
        outsourcedLabName: raw.outsourcedLabName,
        cashPricePaise: Number(raw.cashPricePaise) || 0,
        parameters: Array.isArray(raw.parameters) && raw.parameters.length > 0
          ? raw.parameters.map((p, i) => ({ ...p, id: `prm-${Date.now()}-${imported}-${i}` }))
          : [],
        isActive: raw.isActive ?? true,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
      imported += 1;
    }
    if (imported > 0) persistDb(db);
    return { imported, skipped };
  },

  listWorkOrders(session: SessionContext, statusFilter?: LabSpecimenStatus): LabWorkOrder[] {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    return filterTenantRecords(session, db.labWorkOrders)
      .filter((w) => (statusFilter ? w.status === statusFilter : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  createWorkOrder(
    session: SessionContext,
    input: {
      patientId: string;
      testId: string;
      priority?: 'routine' | 'urgent' | 'stat';
      orderingDoctorId?: string;
      clinicalOrderId?: string;
    }
  ): LabWorkOrder {
    const db = getDb();
    requirePermission(db, session, 'lab.create', 'lab');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const test = db.labTestCatalog.find((t) => t.id === input.testId && t.deletedAt === null);
    if (!test) throw new NotFoundError('Lab catalogue test not found.');
    assertTenantScope(db, session, test.tenantId, 'lab', test.id);

    const doctor =
      db.users.find((u) => u.id === input.orderingDoctorId && u.tenantId === session.tenantId) ??
      db.users.find((u) => u.id === session.userId);

    const ts = nowISO();
    const lwoId = generateId('lwo');
    const accessionNumber = allocateNumber(db, session.tenantId, session.branchId, 'lab_accession', session.userId);
    const sourceRef = input.clinicalOrderId ? `order:${input.clinicalOrderId}` : `lis:${lwoId}`;

    let charge = db.charges.find((c) => c.tenantId === session.tenantId && c.sourceRef === sourceRef && c.deletedAt === null);
    if (!charge) {
      const pv = test.serviceId
        ? db.priceVersions.find((p) => p.serviceId === test.serviceId && p.priceList === patient.payerClass && p.isCurrent) ??
          db.priceVersions.find((p) => p.serviceId === test.serviceId && p.priceList === 'cash' && p.isCurrent)
        : undefined;
      const unitPricePaise = pv?.amountPaise ?? test.cashPricePaise;
      charge = {
        id: generateId('chg'),
        tenantId: session.tenantId,
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        patientId: patient.id,
        sourceRef,
        serviceId: test.serviceId ?? test.id,
        serviceName: test.name,
        priceVersionId: pv?.id,
        priceList: patient.payerClass,
        quantity: 1,
        unitPricePaise,
        gstPercent: 0,
        totalPaise: unitPricePaise,
        description: `LIS Accession ${accessionNumber} (${patient.payerClass.toUpperCase()} tariff)`,
        status: unitPricePaise === 0 ? 'waived' : 'unbilled',
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      } satisfies Charge;
      db.charges.unshift(charge);
    }

    const workOrder: LabWorkOrder = {
      id: lwoId,
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      accessionNumber,
      barcodeValue: accessionNumber,
      clinicalOrderId: input.clinicalOrderId,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      patientAgeYears: patient.ageYears,
      patientSex: patient.sex,
      payerClass: patient.payerClass,
      orderingDoctorId: doctor?.id ?? session.userId,
      orderingDoctorName: doctor?.fullName ?? session.userName,
      testId: test.id,
      testCode: test.code,
      testName: test.name,
      specimenType: test.specimenType,
      containerColor: test.containerColor,
      tatMinutes: test.tatMinutes,
      isOutsourced: test.isOutsourced,
      outsourcedLabName: test.outsourcedLabName,
      priority: input.priority ?? 'routine',
      status: 'ordered',
      recollectCount: 0,
      resultValues: [],
      hasCriticalValue: false,
      chargeId: charge.id,
      sourceRef,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    db.labWorkOrders.unshift(workOrder);
    recordAudit(db, session, {
      action: 'create',
      resource: 'lab',
      recordId: workOrder.id,
      summary: `Registered LIS accession ${accessionNumber} for ${patient.uhid}: ${test.name}`,
    });
    persistDb(db);
    return workOrder;
  },

  transitionSpecimen(
    session: SessionContext,
    workOrderId: string,
    nextStatus: LabSpecimenStatus,
    rejectionReason?: string
  ): LabWorkOrder {
    const db = getDb();
    requirePermission(db, session, 'lab.update', 'lab');
    const order = db.labWorkOrders.find((w) => w.id === workOrderId && w.deletedAt === null);
    if (!order) throw new NotFoundError('Lab work order not found.');
    assertTenantScope(db, session, order.tenantId, 'lab', workOrderId);

    assertTransition('Lab specimen', LAB_SPECIMEN_TRANSITIONS, order.status, nextStatus);
    if (nextStatus === 'rejected_sample' && (!rejectionReason || rejectionReason.trim().length < 5)) {
      throw new ValidationError('Sample rejection reason (min 5 characters) is required.');
    }

    const ts = nowISO();
    order.status = nextStatus;
    if (nextStatus === 'collected') {
      order.collectedByName = session.userName;
      order.collectedAt = ts;
    } else if (nextStatus === 'received') {
      order.receivedByName = session.userName;
      order.receivedAt = ts;
    } else if (nextStatus === 'rejected_sample') {
      order.rejectionReason = rejectionReason?.trim();
    } else if (nextStatus === 'recollect') {
      order.recollectCount += 1;
      order.rejectionReason = undefined;
    }
    order.version += 1;
    order.updatedAt = ts;
    order.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'lab',
      recordId: order.id,
      summary: `Specimen ${order.accessionNumber} -> ${nextStatus}`,
      reason: rejectionReason,
    });
    persistDb(db);
    return order;
  },

  enterResults(
    session: SessionContext,
    workOrderId: string,
    entries: { parameterId: string; valueText: string }[],
    interpretation = ''
  ): LabWorkOrder {
    const db = getDb();
    requirePermission(db, session, 'lab.update', 'lab');
    const order = db.labWorkOrders.find((w) => w.id === workOrderId && w.deletedAt === null);
    if (!order) throw new NotFoundError('Lab work order not found.');
    assertTenantScope(db, session, order.tenantId, 'lab', workOrderId);
    if (order.status !== 'in_process' && order.status !== 'resulted') {
      assertTransition('Lab specimen', LAB_SPECIMEN_TRANSITIONS, order.status, 'resulted');
    }

    const test = db.labTestCatalog.find((t) => t.id === order.testId);
    if (!test) throw new NotFoundError('Lab test definition missing.');

    const evaluated: LabResultParameterValue[] = test.parameters.map((prm) => {
      const val = entries.find((e) => e.parameterId === prm.id)?.valueText.trim() ?? '';
      if (!val) throw new ValidationError(`Result value required for ${prm.name}.`);
      const range = pickReferenceRange(prm.ranges, order.patientAgeYears, order.patientSex);
      const res = evaluateFlag(prm.dataType, val, range);
      return {
        parameterId: prm.id,
        code: prm.code,
        name: prm.name,
        unit: prm.unit,
        valueText: val,
        valueNumeric: res.numeric,
        refRangeLabel: res.refLabel,
        flag: res.flag,
      };
    });

    const ts = nowISO();
    const hasCrit = evaluated.some((e) => e.flag === 'critical_low' || e.flag === 'critical_high');
    order.resultValues = evaluated;
    order.interpretation = interpretation.trim() || undefined;
    order.enteredBy = session.userId;
    order.enteredByName = session.userName;
    order.enteredAt = ts;
    order.hasCriticalValue = hasCrit;
    if (hasCrit && !order.criticalDetectedAt) {
      order.criticalDetectedAt = ts;
    }
    order.status = 'resulted';
    order.version += 1;
    order.updatedAt = ts;
    order.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'lab',
      recordId: order.id,
      summary: `Entered results for ${order.accessionNumber}${hasCrit ? ' [CRITICAL VALUE FLAGGED]' : ''}`,
    });
    persistDb(db);
    return order;
  },

  verifyByTechnician(session: SessionContext, workOrderId: string): LabWorkOrder {
    const db = getDb();
    requirePermission(db, session, 'lab.update', 'lab');
    const order = db.labWorkOrders.find((w) => w.id === workOrderId && w.deletedAt === null);
    if (!order) throw new NotFoundError('Lab work order not found.');
    assertTenantScope(db, session, order.tenantId, 'lab', workOrderId);
    assertTransition('Lab specimen', LAB_SPECIMEN_TRANSITIONS, order.status, 'verified');

    const ts = nowISO();
    order.status = 'verified';
    order.verifiedBy = session.userId;
    order.verifiedByName = session.userName;
    order.verifiedAt = ts;
    order.version += 1;
    order.updatedAt = ts;
    order.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'lab',
      recordId: order.id,
      summary: `Technician verified ${order.accessionNumber}`,
    });
    persistDb(db);
    return order;
  },

  validateByPathologist(session: SessionContext, workOrderId: string): LabWorkOrder {
    const db = getDb();
    requirePermission(db, session, 'lab.sign', 'lab');
    const order = db.labWorkOrders.find((w) => w.id === workOrderId && w.deletedAt === null);
    if (!order) throw new NotFoundError('Lab work order not found.');
    assertTenantScope(db, session, order.tenantId, 'lab', workOrderId);
    assertTransition('Lab specimen', LAB_SPECIMEN_TRANSITIONS, order.status, 'validated');

    if (order.verifiedBy === session.userId || order.enteredBy === session.userId) {
      throw new ForbiddenError(
        'Pathologist validator must be a different user from the technician who entered or verified the result.'
      );
    }

    const ts = nowISO();
    order.status = 'validated';
    order.validatedBy = session.userId;
    order.validatedByName = session.userName;
    order.validatedAt = ts;
    order.version += 1;
    order.updatedAt = ts;
    order.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'sign',
      resource: 'lab',
      recordId: order.id,
      summary: `Pathologist validated ${order.accessionNumber}`,
    });
    persistDb(db);
    return order;
  },

  releaseReport(session: SessionContext, workOrderId: string): LabReportVersion {
    const db = getDb();
    requirePermission(db, session, 'lab.sign', 'lab');
    const order = db.labWorkOrders.find((w) => w.id === workOrderId && w.deletedAt === null);
    if (!order) throw new NotFoundError('Lab work order not found.');
    assertTenantScope(db, session, order.tenantId, 'lab', workOrderId);
    assertTransition('Lab specimen', LAB_SPECIMEN_TRANSITIONS, order.status, 'released');

    const ts = nowISO();
    order.status = 'released';
    order.releasedAt = ts;
    order.releasedBy = session.userId;
    order.releasedByName = session.userName;
    order.version += 1;
    order.updatedAt = ts;
    order.updatedBy = session.userId;

    const seq = nextUniqueReportSequence(db, session.tenantId);
    const branch = db.branches.find((b) => b.id === order.branchId);
    const reportNumber = `RPT-${branch?.code ?? 'HMS'}/2026-27/${String(seq).padStart(5, '0')}-V1`;

    const report: LabReportVersion = {
      id: generateId('lrpt'),
      tenantId: session.tenantId,
      hospitalId: order.hospitalId,
      branchId: order.branchId,
      labWorkOrderId: order.id,
      accessionNumber: order.accessionNumber,
      barcodeValue: order.barcodeValue,
      reportNumber,
      versionNumber: 1,
      status: 'released',
      workOrderStatus: 'released',
      isOutsourced: order.isOutsourced,
      outsourcedLabName: order.outsourcedLabName,
      patientId: order.patientId,
      patientName: order.patientName,
      patientUhid: order.patientUhid,
      patientAgeYears: order.patientAgeYears,
      patientSex: order.patientSex,
      orderingDoctorId: order.orderingDoctorId,
      orderingDoctorName: order.orderingDoctorName,
      testName: order.testName,
      specimenType: order.specimenType,
      collectedAt: order.collectedAt,
      enteredAt: order.enteredAt,
      verifiedAt: order.verifiedAt,
      validatedAt: order.validatedAt,
      resultValues: order.resultValues,
      interpretation: order.interpretation ?? 'Correlate clinically.',
      hasCriticalValue: order.hasCriticalValue,
      verifiedByName: order.verifiedByName ?? 'Lab Technician',
      validatedByName: order.validatedByName ?? session.userName,
      releasedAt: ts,
      releasedBy: session.userId,
      releasedByName: session.userName,
      verificationToken: `labv-${computeSignatureDigest([reportNumber, order.accessionNumber, ts])}`,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.labReportVersions.unshift(report);

    // Push into Doctor Results Inbox
    const summaryStr = order.resultValues.map((rv) => `${rv.name}: ${rv.valueText} ${rv.unit}`).join(' · ');
    const outsourcedSuffix = order.isOutsourced
      ? ` [Outsourced${order.outsourcedLabName ? `: ${order.outsourcedLabName}` : ''}]`
      : '';
    db.labResults.unshift({
      id: generateId('res'),
      tenantId: session.tenantId,
      hospitalId: order.hospitalId,
      branchId: order.branchId,
      orderId: order.clinicalOrderId,
      patientId: order.patientId,
      patientName: order.patientName,
      patientUhid: order.patientUhid,
      doctorId: order.orderingDoctorId,
      testName: `${order.testName}${outsourcedSuffix}`,
      category: 'lab',
      resultSummary: summaryStr,
      referenceRange: order.resultValues[0]?.refRangeLabel,
      resultStatus: 'final',
      isCritical: order.hasCriticalValue,
      reportedAt: ts,
      reportedByName: report.validatedByName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    });

    recordAudit(db, session, {
      action: 'sign',
      resource: 'lab',
      recordId: report.id,
      summary: `Released Lab Report ${reportNumber} (${order.accessionNumber})`,
    });
    persistDb(db);
    return report;
  },

  recordCriticalReadBack(session: SessionContext, workOrderId: string, readBackPerson: string, note: string): LabWorkOrder {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    const order = db.labWorkOrders.find((w) => w.id === workOrderId && w.deletedAt === null);
    if (!order) throw new NotFoundError('Lab work order not found.');
    assertTenantScope(db, session, order.tenantId, 'lab', workOrderId);
    if (!readBackPerson.trim() || note.trim().length < 4) {
      throw new ValidationError('Read-back recipient name and clinical note (min 4 chars) are required.');
    }

    const ts = nowISO();
    order.criticalReadBackBy = session.userName;
    order.criticalReadBackPerson = readBackPerson.trim();
    order.criticalReadBackAt = ts;
    order.criticalReadBackNote = note.trim();
    order.version += 1;
    order.updatedAt = ts;
    order.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'lab',
      recordId: order.id,
      summary: `Critical read-back logged for ${order.accessionNumber} -> ${readBackPerson.trim()}`,
      reason: note.trim(),
    });
    persistDb(db);
    return order;
  },

  listReportVersions(session: SessionContext, labWorkOrderId?: string): LabReportVersion[] {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    return filterTenantRecords(session, db.labReportVersions)
      .filter((r) => (labWorkOrderId ? r.labWorkOrderId === labWorkOrderId : true))
      .sort((a, b) => b.versionNumber - a.versionNumber || b.createdAt.localeCompare(a.createdAt));
  },

  requestReportCorrection(
    session: SessionContext,
    reportId: string,
    input: {
      entries: { parameterId: string; valueText: string }[];
      interpretation: string;
      correctionReason: string;
    }
  ): LabReportVersion {
    const db = getDb();
    requirePermission(db, session, 'lab.update', 'lab');
    const prev = db.labReportVersions.find((r) => r.id === reportId && r.deletedAt === null);
    if (!prev) throw new NotFoundError('Lab report not found.');
    assertTenantScope(db, session, prev.tenantId, 'lab', reportId);
    if (prev.status !== 'released') {
      throw new ForbiddenError('Only a released report can spawn a corrected version. Edit drafts directly.');
    }
    if (!input.correctionReason || input.correctionReason.trim().length < 8) {
      throw new ValidationError('Correction reason (min 8 characters) is required.');
    }

    const order = db.labWorkOrders.find((w) => w.id === prev.labWorkOrderId);
    const test = order ? db.labTestCatalog.find((t) => t.id === order.testId) : undefined;
    const newValues: LabResultParameterValue[] = test
      ? test.parameters.map((prm) => {
          const val = input.entries.find((e) => e.parameterId === prm.id)?.valueText.trim() ?? '';
          const range = pickReferenceRange(prm.ranges, prev.patientAgeYears, prev.patientSex);
          const ev = evaluateFlag(prm.dataType, val, range);
          return {
            parameterId: prm.id,
            code: prm.code,
            name: prm.name,
            unit: prm.unit,
            valueText: val,
            valueNumeric: ev.numeric,
            refRangeLabel: ev.refLabel,
            flag: ev.flag,
          };
        })
      : prev.resultValues;

    const ts = nowISO();
    const nextVersion = prev.versionNumber + 1;
    const baseNum = prev.reportNumber.replace(/-V\d+$/, '');
    const newReport: LabReportVersion = {
      ...prev,
      id: generateId('lrpt'),
      reportNumber: `${baseNum}-V${nextVersion}`,
      versionNumber: nextVersion,
      status: 'pending_correction_approval',
      resultValues: newValues,
      interpretation: input.interpretation.trim() || prev.interpretation,
      hasCriticalValue: newValues.some((v) => v.flag === 'critical_low' || v.flag === 'critical_high'),
      correctionReason: input.correctionReason.trim(),
      requestedBy: session.userId,
      requestedByName: session.userName,
      approvedBy: undefined,
      approvedByName: undefined,
      supersededByVersion: undefined,
      supersededAt: undefined,
      verificationToken: `labv-${computeSignatureDigest([baseNum, String(nextVersion), ts])}`,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
    };

    db.labReportVersions.unshift(newReport);
    recordAudit(db, session, {
      action: 'create',
      resource: 'lab',
      recordId: newReport.id,
      summary: `Requested correction V${nextVersion} for ${prev.reportNumber}`,
      reason: input.correctionReason.trim(),
    });
    persistDb(db);
    return newReport;
  },

  approveReportCorrection(session: SessionContext, correctionReportId: string): LabReportVersion {
    const db = getDb();
    requirePermission(db, session, 'lab.approve', 'lab');
    const newVer = db.labReportVersions.find((r) => r.id === correctionReportId && r.deletedAt === null);
    if (!newVer) throw new NotFoundError('Pending correction report not found.');
    assertTenantScope(db, session, newVer.tenantId, 'lab', correctionReportId);
    if (newVer.status !== 'pending_correction_approval') {
      throw new ValidationError('Report version is not awaiting correction approval.');
    }

    const ts = nowISO();
    // Mark previous released report(s) superseded without mutating their clinical values
    db.labReportVersions
      .filter((r) => r.labWorkOrderId === newVer.labWorkOrderId && r.id !== newVer.id && r.status === 'released')
      .forEach((old) => {
        old.status = 'superseded';
        old.supersededByVersion = newVer.versionNumber;
        old.supersededAt = ts;
        old.updatedAt = ts;
        old.updatedBy = session.userId;
      });

    newVer.status = 'released';
    newVer.workOrderStatus = 'released';
    newVer.approvedBy = session.userId;
    newVer.approvedByName = session.userName;
    newVer.validatedByName = session.userName;
    newVer.validatedAt = ts;
    newVer.releasedAt = ts;
    newVer.releasedBy = session.userId;
    newVer.releasedByName = session.userName;
    newVer.updatedAt = ts;
    newVer.updatedBy = session.userId;

    const order = db.labWorkOrders.find((w) => w.id === newVer.labWorkOrderId);
    if (order) {
      order.resultValues = newVer.resultValues;
      order.interpretation = newVer.interpretation;
      order.hasCriticalValue = newVer.hasCriticalValue;
      order.releasedAt = ts;
      order.releasedBy = session.userId;
      order.releasedByName = session.userName;
      order.updatedAt = ts;
    }

    // Notify ordering doctor in Results Inbox
    const summaryStr = newVer.resultValues.map((rv) => `${rv.name}: ${rv.valueText} ${rv.unit}`).join(' · ');
    db.labResults.unshift({
      id: generateId('res'),
      tenantId: session.tenantId,
      hospitalId: newVer.hospitalId,
      branchId: newVer.branchId,
      patientId: newVer.patientId,
      patientName: newVer.patientName,
      patientUhid: newVer.patientUhid,
      doctorId: newVer.orderingDoctorId,
      testName: `[CORRECTED V${newVer.versionNumber}] ${newVer.testName}`,
      category: 'lab',
      resultSummary: `${summaryStr} (Correction: ${newVer.correctionReason})`,
      resultStatus: 'final',
      isCritical: newVer.hasCriticalValue,
      reportedAt: ts,
      reportedByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    });

    recordAudit(db, session, {
      action: 'approve',
      resource: 'lab',
      recordId: newVer.id,
      summary: `Approved Corrected Lab Report ${newVer.reportNumber}; notified ${newVer.orderingDoctorName}`,
      reason: newVer.correctionReason,
    });
    persistDb(db);
    return newVer;
  },

  listQcEntries(session: SessionContext, testId?: string): LabQcEntry[] {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    return filterTenantRecords(session, db.labQcEntries)
      .filter((q) => (testId ? q.testId === testId : true))
      .sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));
  },

  recordQcEntry(
    session: SessionContext,
    input: {
      testId: string;
      parameterCode: string;
      parameterName: string;
      unit: string;
      controlLevel: LabQcEntry['controlLevel'];
      lotNumber: string;
      targetMean: number;
      targetSd: number;
      measuredValue: number;
    }
  ): LabQcEntry {
    const db = getDb();
    requirePermission(db, session, 'lab.update', 'lab');
    if (input.targetSd <= 0) throw new ValidationError('Target SD must be > 0.');
    const z = Number(((input.measuredValue - input.targetMean) / input.targetSd).toFixed(2));
    const absZ = Math.abs(z);
    const westgardStatus: LabQcEntry['westgardStatus'] =
      absZ >= 3 ? 'reject_1_3s' : absZ >= 2 ? 'warning_1_2s' : 'in_control';
    const ts = nowISO();

    const qc: LabQcEntry = {
      id: generateId('qc'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      testId: input.testId,
      parameterCode: input.parameterCode,
      parameterName: input.parameterName,
      unit: input.unit,
      controlLevel: input.controlLevel,
      lotNumber: input.lotNumber.trim(),
      targetMean: input.targetMean,
      targetSd: input.targetSd,
      measuredValue: input.measuredValue,
      zScore: z,
      westgardStatus,
      measuredAt: ts,
      performedByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.labQcEntries.push(qc);
    recordAudit(db, session, {
      action: 'create',
      resource: 'lab',
      recordId: qc.id,
      summary: `Logged IQC ${input.parameterCode} (${input.controlLevel}): ${input.measuredValue} ${input.unit} [z=${z}, ${westgardStatus}]`,
    });
    persistDb(db);
    return qc;
  },

  verifyLabReportPublic(token: string): {
    found: boolean;
    valid: boolean;
    reportNumber?: string;
    accessionNumber?: string;
    versionNumber?: number;
    status?: LabReportVersion['status'];
    hospitalName?: string;
    validatedByName?: string;
    releasedAt?: string;
  } {
    const db = getDb();
    const rpt = db.labReportVersions.find((r) => r.verificationToken === token && r.deletedAt === null);
    if (!rpt) return { found: false, valid: false };
    const hosp = db.hospitals.find((h) => h.id === rpt.hospitalId);
    return {
      found: true,
      valid: rpt.status === 'released' || rpt.status === 'superseded',
      reportNumber: rpt.reportNumber,
      accessionNumber: rpt.accessionNumber,
      versionNumber: rpt.versionNumber,
      status: rpt.status,
      hospitalName: hosp?.name ?? 'Hospital Laboratory',
      validatedByName: rpt.validatedByName,
      releasedAt: rpt.releasedAt,
    };
  },
};
