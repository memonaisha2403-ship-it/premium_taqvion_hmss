import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { LanguageCode, SessionContext } from '../types/auth';
import type {
  ClinicalDrugAlert,
  DocumentAddendum,
  DrugAlertOverride,
  Prescription,
  PrescriptionItem,
  PrescriptionTemplate,
  SpecialtyCode,
} from '../types/emr';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { evaluatePrescriptionAlerts } from '../utils/clinicalAlerts';
import { computeSignatureDigest } from '../utils/qr';
import { nowISO } from '../utils/format';

export interface PublicRxVerificationResult {
  found: boolean;
  valid: boolean;
  rxNumber?: string;
  hospitalName?: string;
  hospitalSubtitle?: string;
  registrationLine?: string;
  doctorName?: string;
  doctorQualification?: string;
  cosignedByName?: string;
  signedAt?: string;
  signatureDigest?: string;
  addendumCount?: number;
}

export const rxApi = {
  listTemplates(session: SessionContext): PrescriptionTemplate[] {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.view', 'prescriptions');
    return filterTenantRecords(session, db.prescriptionTemplates).sort(
      (a, b) => Number(b.isFavourite) - Number(a.isFavourite) || a.name.localeCompare(b.name)
    );
  },

  saveTemplate(
    session: SessionContext,
    input: { name: string; specialtyCode: SpecialtyCode; items: Omit<PrescriptionItem, 'id'>[]; generalAdvice: string; isFavourite?: boolean }
  ): PrescriptionTemplate {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.create', 'prescriptions');
    if (!input.name.trim() || input.items.length === 0) {
      throw new ValidationError('Template name and at least one drug item are required.');
    }
    const ts = nowISO();
    const tpl: PrescriptionTemplate = {
      id: generateId('rxtpl'),
      tenantId: session.tenantId,
      doctorId: session.userId,
      name: input.name.trim(),
      specialtyCode: input.specialtyCode,
      isFavourite: input.isFavourite ?? true,
      items: input.items,
      generalAdvice: input.generalAdvice.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.prescriptionTemplates.unshift(tpl);
    persistDb(db);
    return tpl;
  },

  toggleFavouriteTemplate(session: SessionContext, templateId: string): PrescriptionTemplate {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.view', 'prescriptions');
    const tpl = db.prescriptionTemplates.find((t) => t.id === templateId && t.deletedAt === null);
    if (!tpl) throw new NotFoundError('Prescription template not found.');
    assertTenantScope(db, session, tpl.tenantId, 'prescriptions', templateId);
    tpl.isFavourite = !tpl.isFavourite;
    tpl.updatedAt = nowISO();
    persistDb(db);
    return tpl;
  },

  previewAlerts(
    session: SessionContext,
    patientId: string,
    items: Pick<PrescriptionItem, 'drugId' | 'genericName' | 'brandName' | 'drugClass' | 'allergyGroup'>[]
  ): ClinicalDrugAlert[] {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.view', 'prescriptions');
    const allergies = filterTenantRecords(session, db.allergies).filter((a) => a.patientId === patientId);
    return evaluatePrescriptionAlerts(items, allergies);
  },

  saveDraft(
    session: SessionContext,
    input: {
      rxId?: string;
      encounterId: string;
      items: PrescriptionItem[];
      generalAdvice: string;
      followUpDate?: string;
      printLanguage: LanguageCode;
    }
  ): Prescription {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.create', 'prescriptions');
    const enc = db.encounters.find((e) => e.id === input.encounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('Encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'clinical_notes', enc.id);

    if (input.items.length === 0) {
      throw new ValidationError('Add at least one medicine to save the prescription.');
    }

    const ts = nowISO();
    if (input.rxId) {
      const existing = db.prescriptions.find((p) => p.id === input.rxId && p.deletedAt === null);
      if (!existing) throw new NotFoundError('Prescription not found.');
      assertTenantScope(db, session, existing.tenantId, 'prescriptions', existing.id);
      if (existing.status === 'signed') {
        throw new ForbiddenError('Signed prescription is immutable. Append an addendum or create a repeat prescription.');
      }
      existing.items = input.items;
      existing.generalAdvice = input.generalAdvice.trim();
      existing.followUpDate = input.followUpDate || undefined;
      existing.printLanguage = input.printLanguage;
      existing.version += 1;
      existing.updatedAt = ts;
      existing.updatedBy = session.userId;
      persistDb(db);
      return existing;
    }

    const seq = db.prescriptions.filter((p) => p.tenantId === session.tenantId).length + 1;
    const branch = db.branches.find((b) => b.id === enc.branchId);
    const user = db.users.find((u) => u.id === session.userId);
    const rxNumber = `RX-${branch?.code ?? 'HMS'}/2026-27/${String(seq).padStart(5, '0')}`;
    const verificationToken = `rxv-${generateId('tok')}`;

    const rx: Prescription = {
      id: generateId('rx'),
      tenantId: session.tenantId,
      hospitalId: enc.hospitalId,
      branchId: enc.branchId,
      rxNumber,
      encounterId: enc.id,
      appointmentId: enc.appointmentId,
      patientId: enc.patientId,
      patientName: enc.patientName,
      patientUhid: enc.patientUhid,
      doctorId: session.userId,
      doctorName: session.userName,
      doctorQualification: user?.designation ?? 'Consultant Clinician',
      status: 'draft',
      items: input.items,
      generalAdvice: input.generalAdvice.trim(),
      followUpDate: input.followUpDate || undefined,
      printLanguage: input.printLanguage,
      alertOverrides: [],
      verificationToken,
      addenda: [],
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.prescriptions.unshift(rx);
    recordAudit(db, session, {
      action: 'create',
      resource: 'prescriptions',
      recordId: rx.id,
      summary: `Drafted e-prescription ${rxNumber} for ${enc.patientUhid} (${input.items.length} items)`,
    });
    persistDb(db);
    return rx;
  },

  _validateAndRecordOverrides(
    db: ReturnType<typeof getDb>,
    session: SessionContext,
    rx: Prescription,
    overrideReasons: Record<string, string>
  ) {
    const allergies = db.allergies.filter(
      (a) => a.tenantId === session.tenantId && a.patientId === rx.patientId && a.deletedAt === null
    );
    const alerts = evaluatePrescriptionAlerts(rx.items, allergies);
    if (alerts.length === 0) return;

    const ts = nowISO();
    const recorded: DrugAlertOverride[] = [];
    for (const al of alerts) {
      const reason = (overrideReasons[al.id] ?? '').trim();
      if (reason.length < 6) {
        throw new ValidationError(
          `ALERT_OVERRIDE_REQUIRED: ${al.title} — enter a clinical justification (min 6 chars) to override.`
        );
      }
      recorded.push({
        alertId: al.id,
        alertType: al.alertType,
        drugName: al.drugName,
        reason,
        overriddenBy: session.userId,
        overriddenByName: session.userName,
        overriddenAt: ts,
      });
    }

    rx.alertOverrides = recorded;
    recordAudit(db, session, {
      action: 'approve',
      resource: 'prescriptions',
      recordId: rx.id,
      summary: `Overrode ${recorded.length} clinical drug alert(s) on ${rx.rxNumber}`,
      reason: recorded.map((r) => `${r.drugName}: ${r.reason}`).join(' | '),
    });
  },

  signPrescription(
    session: SessionContext,
    rxId: string,
    overrideReasons: Record<string, string> = {}
  ): Prescription {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.sign', 'prescriptions');
    const rx = db.prescriptions.find((p) => p.id === rxId && p.deletedAt === null);
    if (!rx) throw new NotFoundError('Prescription not found.');
    assertTenantScope(db, session, rx.tenantId, 'prescriptions', rxId);
    if (rx.status === 'signed') throw new ValidationError('Prescription is already signed.');

    this._validateAndRecordOverrides(db, session, rx, overrideReasons);

    const ts = nowISO();
    rx.status = 'signed';
    rx.signedBy = session.userId;
    rx.signedByName = session.userName;
    rx.signedAt = ts;
    rx.signatureDigest = computeSignatureDigest([rx.rxNumber, session.userId, ts, String(rx.items.length)]);
    rx.version += 1;
    rx.updatedAt = ts;
    rx.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'sign',
      resource: 'prescriptions',
      recordId: rx.id,
      summary: `Signed e-prescription ${rx.rxNumber} for ${rx.patientUhid}`,
    });
    persistDb(db);
    return rx;
  },

  requestRxCosign(
    session: SessionContext,
    rxId: string,
    cosignerDoctorId: string,
    overrideReasons: Record<string, string> = {}
  ): Prescription {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.create', 'prescriptions');
    const rx = db.prescriptions.find((p) => p.id === rxId && p.deletedAt === null);
    if (!rx) throw new NotFoundError('Prescription not found.');
    assertTenantScope(db, session, rx.tenantId, 'prescriptions', rxId);
    const cosigner = db.users.find((u) => u.id === cosignerDoctorId && u.deletedAt === null);
    if (!cosigner) throw new NotFoundError('Consultant doctor not found.');
    assertTenantScope(db, session, cosigner.tenantId, 'users', cosigner.id);

    this._validateAndRecordOverrides(db, session, rx, overrideReasons);

    rx.status = 'pending_cosign';
    rx.cosignRequestedToDoctorId = cosigner.id;
    rx.cosignRequestedToDoctorName = cosigner.fullName;
    rx.version += 1;
    rx.updatedAt = nowISO();
    rx.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'prescriptions',
      recordId: rx.id,
      summary: `Submitted prescription ${rx.rxNumber} to ${cosigner.fullName} for co-sign`,
    });
    persistDb(db);
    return rx;
  },

  cosignPrescription(session: SessionContext, rxId: string): Prescription {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.sign', 'prescriptions');
    const rx = db.prescriptions.find((p) => p.id === rxId && p.deletedAt === null);
    if (!rx) throw new NotFoundError('Prescription not found.');
    assertTenantScope(db, session, rx.tenantId, 'prescriptions', rxId);
    if (rx.status === 'signed') throw new ValidationError('Prescription is already signed.');

    const ts = nowISO();
    rx.status = 'signed';
    rx.signedBy = rx.doctorId;
    rx.signedByName = rx.doctorName;
    rx.signedAt = ts;
    rx.cosignedBy = session.userId;
    rx.cosignedByName = session.userName;
    rx.cosignedAt = ts;
    rx.signatureDigest = computeSignatureDigest([rx.rxNumber, rx.doctorId, session.userId, ts]);
    rx.version += 1;
    rx.updatedAt = ts;
    rx.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'sign',
      resource: 'prescriptions',
      recordId: rx.id,
      summary: `Co-signed e-prescription ${rx.rxNumber} for ${rx.patientUhid}`,
    });
    persistDb(db);
    return rx;
  },

  addRxAddendum(session: SessionContext, rxId: string, note: string): Prescription {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.create', 'prescriptions');
    const rx = db.prescriptions.find((p) => p.id === rxId && p.deletedAt === null);
    if (!rx) throw new NotFoundError('Prescription not found.');
    assertTenantScope(db, session, rx.tenantId, 'prescriptions', rxId);
    if (rx.status !== 'signed') {
      throw new ValidationError('Addenda only apply to signed prescriptions.');
    }
    if (!note.trim() || note.trim().length < 5) {
      throw new ValidationError('Addendum note (min 5 characters) is required.');
    }

    const ts = nowISO();
    const canSign = hasPermission(session, 'prescriptions.sign');
    const addendum: DocumentAddendum = {
      id: generateId('add'),
      addendumNumber: rx.addenda.length + 1,
      note: note.trim(),
      authoredBy: session.userId,
      authoredByName: session.userName,
      authoredAt: ts,
      cosignedBy: canSign ? session.userId : undefined,
      cosignedByName: canSign ? session.userName : undefined,
      cosignedAt: canSign ? ts : undefined,
    };
    rx.addenda.push(addendum);
    rx.version += 1;
    rx.updatedAt = ts;
    rx.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'prescriptions',
      recordId: rx.id,
      summary: `Appended addendum #${addendum.addendumNumber} to signed Rx ${rx.rxNumber}`,
      reason: note.trim(),
    });
    persistDb(db);
    return rx;
  },

  repeatPrescription(session: SessionContext, sourceRxId: string, encounterId: string): Prescription {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.create', 'prescriptions');
    const src = db.prescriptions.find((p) => p.id === sourceRxId && p.deletedAt === null);
    if (!src) throw new NotFoundError('Source prescription not found.');
    assertTenantScope(db, session, src.tenantId, 'prescriptions', sourceRxId);

    const clonedItems = src.items.map((it) => ({ ...it, id: generateId('rxi') }));
    return this.saveDraft(session, {
      encounterId,
      items: clonedItems,
      generalAdvice: src.generalAdvice,
      printLanguage: src.printLanguage,
    });
  },

  recordPrintAudit(session: SessionContext, rxId: string, language: LanguageCode) {
    const db = getDb();
    requirePermission(db, session, 'prescriptions.print', 'prescriptions');
    const rx = db.prescriptions.find((p) => p.id === rxId && p.deletedAt === null);
    if (!rx) return;
    assertTenantScope(db, session, rx.tenantId, 'prescriptions', rxId);
    recordAudit(db, session, {
      action: 'print',
      resource: 'prescriptions',
      recordId: rx.id,
      summary: `Printed Rx ${rx.rxNumber} in ${language.toUpperCase()}`,
    });
    persistDb(db);
  },

  // Public verification lookup (no login required, ZERO patient PHI or drugs exposed!)
  verifyPrescriptionPublic(token: string): PublicRxVerificationResult {
    const db = getDb();
    const rx = db.prescriptions.find((p) => p.verificationToken === token && p.deletedAt === null);
    if (!rx || rx.status !== 'signed') {
      return { found: Boolean(rx), valid: false };
    }
    const hospital = db.hospitals.find((h) => h.id === rx.hospitalId);
    return {
      found: true,
      valid: true,
      rxNumber: rx.rxNumber,
      hospitalName: hospital?.letterhead.headerTitle ?? hospital?.name ?? 'TAQVION HMS Hospital',
      hospitalSubtitle: hospital?.letterhead.headerSubtitle ?? '',
      registrationLine: hospital?.letterhead.registrationLine ?? '',
      doctorName: rx.doctorName,
      doctorQualification: rx.doctorQualification,
      cosignedByName: rx.cosignedByName,
      signedAt: rx.signedAt,
      signatureDigest: rx.signatureDigest,
      addendumCount: rx.addenda.length,
    };
  },
};
