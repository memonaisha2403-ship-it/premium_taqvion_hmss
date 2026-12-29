import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { LanguageCode, SessionContext } from '../types/auth';
import type { PriceListType } from '../types/catalog';
import type {
  Consent,
  ConsentType,
  IdProofType,
  Patient,
  PatientMergeRequest,
  Sex,
} from '../types/patient';
import { allocateNumber, generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { ensureActiveCardInDb } from './patientQr';
import {
  DUPLICATE_FORCE_REVIEW_THRESHOLD,
  findPotentialDuplicates,
  type DuplicateMatch,
} from '../utils/phonetic';
import {
  computeAgeYears,
  dobFromEstimatedAge,
  isNotFutureDate,
  isValidAbhaAddress,
  isValidAbhaNumber,
  isValidIndianMobile,
  maskIdProof,
} from '../utils/validation';
import { assertTransition, MERGE_TRANSITIONS } from '../utils/stateMachine';
import { nowISO } from '../utils/format';

export interface CreatePatientInput {
  fullName: string;
  localName?: string;
  sex: Sex;
  dob?: string;
  estimatedAge?: number;
  mobile: string;
  alternateMobile?: string;
  email?: string;
  addressLine1?: string;
  city: string;
  state?: string;
  pinCode: string;
  idProofType?: IdProofType;
  idProofNumber?: string;
  abhaNumber?: string;
  abhaAddress?: string;
  bloodGroup?: string;
  guardianName?: string;
  guardianRelation?: string;
  emergencyContactName?: string;
  emergencyContactMobile?: string;
  photoDataUrl?: string;
  allergies?: string[];
  alerts?: string[];
  payerClass: PriceListType;
  consents: {
    treatment: boolean;
    data_sharing: boolean;
    communication: boolean;
    language: LanguageCode;
  };
  duplicateOverrideReason?: string;
}

export type TimelineCategory =
  | 'all'
  | 'visits'
  | 'clinical'
  | 'diagnostics'
  | 'ipd'
  | 'billing'
  | 'admin';

export const TIMELINE_CATEGORIES: { value: TimelineCategory; label: string }[] = [
  { value: 'all', label: 'All Events' },
  { value: 'visits', label: 'Visits & Vitals' },
  { value: 'clinical', label: 'Clinical & Rx' },
  { value: 'diagnostics', label: 'Lab & Imaging' },
  { value: 'ipd', label: 'IPD & Discharge' },
  { value: 'billing', label: 'Billing & Payments' },
  { value: 'admin', label: 'Admin & Consent' },
];

export interface TimelineEvent {
  id: string;
  timestamp: string;
  kind:
    | 'registration'
    | 'consent'
    | 'appointment'
    | 'vitals'
    | 'charge'
    | 'break_glass'
    | 'merge'
    | 'encounter'
    | 'prescription'
    | 'order'
    | 'ipd'
    | 'discharge'
    | 'lab'
    | 'imaging'
    | 'payment';
  category?: Exclude<TimelineCategory, 'all'>;
  /** Internal staff-only events (unsigned drafts, preliminary results, audit overrides) — strictly hidden from patients. */
  isInternal?: boolean;
  title: string;
  detail: string;
}

export function timelineCategoryForKind(
  kind: TimelineEvent['kind']
): Exclude<TimelineCategory, 'all'> {
  switch (kind) {
    case 'appointment':
    case 'vitals':
      return 'visits';
    case 'encounter':
    case 'prescription':
    case 'order':
      return 'clinical';
    case 'lab':
    case 'imaging':
      return 'diagnostics';
    case 'ipd':
    case 'discharge':
      return 'ipd';
    case 'charge':
    case 'payment':
      return 'billing';
    case 'registration':
    case 'consent':
    case 'break_glass':
    case 'merge':
    default:
      return 'admin';
  }
}

export function filterTimelineEvents(
  events: TimelineEvent[],
  filter: {
    category?: TimelineCategory;
    fromDate?: string;
    toDate?: string;
    search?: string;
    viewerRole?: string;
  }
): TimelineEvent[] {
  const category = filter.category ?? 'all';
  const fromDate = filter.fromDate?.trim() ?? '';
  const toDate = filter.toDate?.trim() ?? '';
  const q = filter.search?.trim().toLowerCase() ?? '';
  const isPatient = filter.viewerRole === 'patient_portal';

  return events.filter((item) => {
    if (isPatient && item.isInternal) return false;
    const itemCategory = item.category ?? timelineCategoryForKind(item.kind);
    if (category !== 'all' && itemCategory !== category) return false;
    const itemDate = (item.timestamp || '').slice(0, 10);
    if (fromDate && itemDate && itemDate < fromDate) return false;
    if (toDate && itemDate && itemDate > toDate) return false;
    if (q) {
      const haystack = `${item.title} ${item.detail} ${item.kind}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export const patientsApi = {
  search(session: SessionContext, query: string): Patient[] {
    const db = getDb();
    requirePermission(db, session, 'patients.view', 'patients');
    const q = query.trim().toLowerCase();
    const scoped = filterTenantRecords(session, db.patients).filter((p) => !p.mergedIntoPatientId);
    if (!q) return scoped.slice(0, 50);

    return scoped
      .filter(
        (p) =>
          p.fullName.toLowerCase().includes(q) ||
          (p.localName ?? '').toLowerCase().includes(q) ||
          p.uhid.toLowerCase().includes(q) ||
          p.mobile.includes(q) ||
          (p.abhaNumber ?? '').toLowerCase().includes(q) ||
          (p.abhaAddress ?? '').toLowerCase().includes(q)
      )
      .slice(0, 30);
  },

  getById(session: SessionContext, patientId: string): Patient {
    const db = getDb();
    requirePermission(db, session, 'patients.view', 'patients');
    const patient = db.patients.find((p) => p.id === patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patientId);

    const hasBreakGlass = db.breakGlassEvents.some(
      (b) =>
        b.tenantId === session.tenantId &&
        b.patientId === patientId &&
        b.actorId === session.userId &&
        b.status !== 'flagged'
    );
    if (patient.isRestrictedScope && patient.branchId !== session.branchId && !hasBreakGlass) {
      throw new ForbiddenError(
        `BREAK_GLASS_REQUIRED: Patient ${patient.uhid} is outside your active branch scope. Enter a clinical break-glass reason to proceed.`
      );
    }

    recordAudit(db, session, {
      action: 'view',
      resource: 'patients',
      recordId: patient.id,
      summary: `Viewed patient profile for ${patient.fullName} (${patient.uhid})`,
    });
    persistDb(db);
    return patient;
  },

  checkDuplicates(
    session: SessionContext,
    input: { fullName: string; mobile: string; dob?: string; ageYears?: number; abhaNumber?: string }
  ): DuplicateMatch[] {
    const db = getDb();
    requirePermission(db, session, 'patients.view', 'patients');
    const scoped = filterTenantRecords(session, db.patients);
    return findPotentialDuplicates(input, scoped);
  },

  create(session: SessionContext, input: CreatePatientInput): Patient {
    const db = getDb();
    requirePermission(db, session, 'patients.create', 'patients');

    if (!input.fullName.trim() || input.fullName.trim().length < 2) {
      throw new ValidationError('Patient full name is required.');
    }
    if (!isValidIndianMobile(input.mobile)) {
      throw new ValidationError('Primary mobile number must be exactly 10 digits.');
    }
    if (input.alternateMobile && !isValidIndianMobile(input.alternateMobile)) {
      throw new ValidationError('Alternate contact must be 10 digits.');
    }
    if (!/^\d{6}$/.test(input.pinCode.trim())) {
      throw new ValidationError('PIN code must be exactly 6 digits.');
    }
    if (!isValidAbhaNumber(input.abhaNumber ?? '')) {
      throw new ValidationError('ABHA number must match XX-XXXX-XXXX-XXXX format.');
    }
    if (!isValidAbhaAddress(input.abhaAddress ?? '')) {
      throw new ValidationError('ABHA address must end with @abdm or @sbx.');
    }

    let dob = input.dob?.trim() ?? '';
    let isEstimatedAge = false;
    if (dob) {
      if (!isNotFutureDate(dob)) {
        throw new ValidationError('Date of birth cannot be in the future.');
      }
    } else if (typeof input.estimatedAge === 'number' && !Number.isNaN(input.estimatedAge)) {
      if (input.estimatedAge < 0 || input.estimatedAge > 120) {
        throw new ValidationError('Estimated age must be between 0 and 120.');
      }
      dob = dobFromEstimatedAge(input.estimatedAge);
      isEstimatedAge = true;
    } else {
      throw new ValidationError('Provide either Date of Birth or Estimated Age.');
    }

    const ageYears = computeAgeYears(dob);
    if (ageYears < 18 && !input.guardianName?.trim()) {
      throw new ValidationError('Guardian name is mandatory for patients under 18 years.');
    }

    // Duplicate detection gate
    const scoped = filterTenantRecords(session, db.patients);
    const dupes = findPotentialDuplicates(
      {
        fullName: input.fullName,
        mobile: input.mobile,
        dob,
        ageYears,
        abhaNumber: input.abhaNumber,
      },
      scoped
    );
    const highRisk = dupes.filter((d) => d.score >= DUPLICATE_FORCE_REVIEW_THRESHOLD);
    if (highRisk.length > 0 && (!input.duplicateOverrideReason || input.duplicateOverrideReason.trim().length < 5)) {
      throw new ValidationError(
        `DUPLICATE_REVIEW_REQUIRED: ${highRisk.length} potential duplicate match(es) found (top score ${highRisk[0].score}%). Review matches or enter override reason.`
      );
    }

    const ts = nowISO();
    const uhid = allocateNumber(db, session.tenantId, session.branchId, 'uhid', session.userId);
    const patientId = generateId('pat');
    const maskedId = input.idProofNumber?.trim() ? maskIdProof(input.idProofNumber) : undefined;

    const patient: Patient = {
      id: patientId,
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      uhid,
      fullName: input.fullName.trim(),
      localName: input.localName?.trim() || undefined,
      sex: input.sex,
      dob,
      ageYears,
      isEstimatedAge,
      mobile: input.mobile.trim(),
      alternateMobile: input.alternateMobile?.trim() || undefined,
      email: input.email?.trim() || undefined,
      addressLine1: input.addressLine1?.trim() || undefined,
      city: input.city.trim(),
      state: input.state?.trim() || undefined,
      pinCode: input.pinCode.trim(),
      idProofType: input.idProofType,
      idProofNumberMasked: maskedId,
      abhaNumber: input.abhaNumber?.trim() || undefined,
      abhaAddress: input.abhaAddress?.trim() || undefined,
      bloodGroup: input.bloodGroup?.trim() || undefined,
      guardianName: input.guardianName?.trim() || undefined,
      guardianRelation: input.guardianRelation?.trim() || undefined,
      emergencyContactName: input.emergencyContactName?.trim() || undefined,
      emergencyContactMobile: input.emergencyContactMobile?.trim() || undefined,
      photoDataUrl: input.photoDataUrl,
      allergies: input.allergies ?? [],
      alerts: input.alerts ?? [],
      payerClass: input.payerClass,
      mergedIntoPatientId: null,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.patients.unshift(patient);

    db.patientIdentifiers.push({
      id: generateId('pid'),
      tenantId: session.tenantId,
      patientId,
      identifierType: 'uhid',
      valueMasked: uhid,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    });

    const consentFlags: ConsentType[] = ['treatment', 'data_sharing', 'communication'];
    consentFlags.forEach((ctype) => {
      if (input.consents[ctype]) {
        db.consents.push({
          id: generateId('con'),
          tenantId: session.tenantId,
          patientId,
          consentType: ctype,
          consentVersion: 'v1.0',
          language: input.consents.language,
          status: 'active',
          grantedAt: ts,
          revokedAt: null,
          capturedBy: session.userName,
          createdAt: ts,
          createdBy: session.userId,
          updatedAt: ts,
          updatedBy: session.userId,
          version: 1,
          deletedAt: null,
        });
      }
    });

    ensureActiveCardInDb(db, session, patient);

    recordAudit(db, session, {
      action: 'create',
      resource: 'patients',
      recordId: patientId,
      summary: `Registered patient ${patient.fullName} (${uhid})`,
      reason: input.duplicateOverrideReason,
    });
    persistDb(db);
    return patient;
  },

  listConsents(session: SessionContext, patientId: string): Consent[] {
    const db = getDb();
    requirePermission(db, session, 'patients.view', 'patients');
    return filterTenantRecords(session, db.consents)
      .filter((c) => c.patientId === patientId)
      .sort((a, b) => b.grantedAt.localeCompare(a.grantedAt));
  },

  hasActiveConsent(tenantId: string, patientId: string, consentType: ConsentType): boolean {
    const db = getDb();
    return db.consents.some(
      (c) =>
        c.tenantId === tenantId &&
        c.patientId === patientId &&
        c.consentType === consentType &&
        c.status === 'active' &&
        c.deletedAt === null
    );
  },

  grantConsent(
    session: SessionContext,
    patientId: string,
    consentType: ConsentType,
    language: LanguageCode,
    consentVersion = 'v1.1'
  ): Consent {
    const db = getDb();
    requirePermission(db, session, 'patients.update', 'patients');
    const patient = db.patients.find((p) => p.id === patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patientId);

    const ts = nowISO();
    const consent: Consent = {
      id: generateId('con'),
      tenantId: session.tenantId,
      patientId,
      consentType,
      consentVersion,
      language,
      status: 'active',
      grantedAt: ts,
      revokedAt: null,
      capturedBy: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.consents.unshift(consent);
    recordAudit(db, session, {
      action: 'create',
      resource: 'consents',
      recordId: consent.id,
      summary: `Granted ${consentType} consent (${consentVersion}, ${language}) for ${patient.uhid}`,
    });
    persistDb(db);
    return consent;
  },

  revokeConsent(
    session: SessionContext,
    consentId: string,
    reason: string
  ): Consent {
    const db = getDb();
    requirePermission(db, session, 'patients.update', 'patients');
    if (!reason || reason.trim().length < 5) {
      throw new ValidationError('Consent revocation reason (min 5 chars) is required.');
    }
    const consent = db.consents.find((c) => c.id === consentId && c.deletedAt === null);
    if (!consent) throw new NotFoundError('Consent record not found.');
    assertTenantScope(db, session, consent.tenantId, 'consents', consentId);

    if (consent.status === 'revoked') {
      throw new ValidationError('Consent is already revoked.');
    }
    const ts = nowISO();
    consent.status = 'revoked';
    consent.revokedAt = ts;
    consent.revokedReason = reason.trim();
    consent.version += 1;
    consent.updatedAt = ts;
    consent.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'consents',
      recordId: consentId,
      summary: `Revoked ${consent.consentType} consent for patient ${consent.patientId}`,
      reason: reason.trim(),
    });
    persistDb(db);
    return consent;
  },

  exportPatientSummary(session: SessionContext, patientId: string): Record<string, unknown> {
    const db = getDb();
    requirePermission(db, session, 'patients.view', 'patients');
    const patient = this.getById(session, patientId);
    if (!this.hasActiveConsent(session.tenantId, patientId, 'data_sharing')) {
      throw new ForbiddenError(
        'External summary export blocked: Patient has revoked or not granted "data_sharing" consent.'
      );
    }
    recordAudit(db, session, {
      action: 'export',
      resource: 'patients',
      recordId: patientId,
      summary: `Exported shareable patient summary for ${patient.uhid}`,
    });
    persistDb(db);
    return {
      uhid: patient.uhid,
      fullName: patient.fullName,
      ageYears: patient.ageYears,
      sex: patient.sex,
      abhaNumber: patient.abhaNumber,
      allergies: patient.allergies,
      exportedAt: nowISO(),
    };
  },

  requestMerge(
    session: SessionContext,
    sourcePatientId: string,
    targetPatientId: string,
    reason: string
  ): PatientMergeRequest {
    const db = getDb();
    requirePermission(db, session, 'patients.update', 'patients');
    if (sourcePatientId === targetPatientId) {
      throw new ValidationError('Source and target patient cannot be the same record.');
    }
    if (!reason || reason.trim().length < 8) {
      throw new ValidationError('Merge reason (min 8 characters) is required.');
    }

    const source = db.patients.find((p) => p.id === sourcePatientId && p.deletedAt === null);
    const target = db.patients.find((p) => p.id === targetPatientId && p.deletedAt === null);
    if (!source || !target) throw new NotFoundError('Patient record not found.');
    assertTenantScope(db, session, source.tenantId, 'patients', sourcePatientId);
    assertTenantScope(db, session, target.tenantId, 'patients', targetPatientId);

    const ts = nowISO();
    const req: PatientMergeRequest = {
      id: generateId('mrg'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      sourcePatientId: source.id,
      sourcePatientName: source.fullName,
      sourceUhid: source.uhid,
      targetPatientId: target.id,
      targetPatientName: target.fullName,
      targetUhid: target.uhid,
      reason: reason.trim(),
      requestedBy: session.userId,
      requestedByName: session.userName,
      requestedAt: ts,
      status: 'pending_approval',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.mergeRequests.unshift(req);

    recordAudit(db, session, {
      action: 'create',
      resource: 'patient_merge',
      recordId: req.id,
      summary: `Requested merge of ${source.uhid} into ${target.uhid}`,
      reason: reason.trim(),
    });
    persistDb(db);
    return req;
  },

  listMergeRequests(session: SessionContext): PatientMergeRequest[] {
    const db = getDb();
    requirePermission(db, session, 'patients.view', 'patients');
    return filterTenantRecords(session, db.mergeRequests).sort((a, b) =>
      b.requestedAt.localeCompare(a.requestedAt)
    );
  },

  approveMerge(session: SessionContext, mergeRequestId: string): PatientMergeRequest {
    const db = getDb();
    requirePermission(db, session, 'patients.approve', 'patients');
    const req = db.mergeRequests.find((m) => m.id === mergeRequestId && m.deletedAt === null);
    if (!req) throw new NotFoundError('Merge request not found.');
    assertTenantScope(db, session, req.tenantId, 'patient_merge', mergeRequestId);

    if (req.requestedBy === session.userId) {
      throw new ForbiddenError(
        'Maker-Checker Violation: A different authoriser must approve this patient merge.'
      );
    }
    assertTransition('Patient merge', MERGE_TRANSITIONS, req.status, 'merged');

    const source = db.patients.find((p) => p.id === req.sourcePatientId);
    const target = db.patients.find((p) => p.id === req.targetPatientId && p.deletedAt === null);
    if (!source || !target) throw new NotFoundError('Source or target patient missing.');

    const ts = nowISO();
    const repointed = {
      consents: [] as string[],
      appointments: [] as string[],
      queueTokens: [] as string[],
      vitals: [] as string[],
      charges: [] as string[],
      breakGlassEvents: [] as string[],
    };

    db.consents.forEach((c) => {
      if (c.tenantId === session.tenantId && c.patientId === source.id) {
        c.patientId = target.id;
        repointed.consents.push(c.id);
      }
    });
    db.appointments.forEach((a) => {
      if (a.tenantId === session.tenantId && a.patientId === source.id) {
        a.patientId = target.id;
        a.patientName = target.fullName;
        a.patientUhid = target.uhid;
        repointed.appointments.push(a.id);
      }
    });
    db.queueTokens.forEach((q) => {
      if (q.tenantId === session.tenantId && q.patientId === source.id) {
        q.patientId = target.id;
        q.patientName = target.fullName;
        q.patientUhid = target.uhid;
        repointed.queueTokens.push(q.id);
      }
    });
    db.vitals.forEach((v) => {
      if (v.tenantId === session.tenantId && v.patientId === source.id) {
        v.patientId = target.id;
        repointed.vitals.push(v.id);
      }
    });
    db.charges.forEach((ch) => {
      if (ch.tenantId === session.tenantId && ch.patientId === source.id) {
        ch.patientId = target.id;
        repointed.charges.push(ch.id);
      }
    });
    db.breakGlassEvents.forEach((bg) => {
      if (bg.tenantId === session.tenantId && bg.patientId === source.id) {
        bg.patientId = target.id;
        repointed.breakGlassEvents.push(bg.id);
      }
    });

    source.mergedIntoPatientId = target.id;
    source.deletedAt = ts;
    source.updatedAt = ts;
    source.updatedBy = session.userId;

    req.status = 'merged';
    req.approvedBy = session.userId;
    req.approvedByName = session.userName;
    req.approvedAt = ts;
    req.undoDeadlineAt = new Date(Date.now() + 30 * 86400000).toISOString();
    req.repointedRecordIds = repointed;
    req.version += 1;
    req.updatedAt = ts;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'patient_merge',
      recordId: req.id,
      summary: `Approved merge ${req.sourceUhid} -> ${req.targetUhid} (repointed ${
        repointed.appointments.length + repointed.consents.length + repointed.charges.length
      } records; 30-day undo enabled)`,
      reason: req.reason,
    });
    persistDb(db);
    return req;
  },

  undoMerge(session: SessionContext, mergeRequestId: string, reason: string): PatientMergeRequest {
    const db = getDb();
    requirePermission(db, session, 'patients.approve', 'patients');
    if (!reason || reason.trim().length < 5) {
      throw new ValidationError('Undo reason (min 5 characters) is required.');
    }
    const req = db.mergeRequests.find((m) => m.id === mergeRequestId && m.deletedAt === null);
    if (!req) throw new NotFoundError('Merge request not found.');
    assertTenantScope(db, session, req.tenantId, 'patient_merge', mergeRequestId);
    assertTransition('Patient merge', MERGE_TRANSITIONS, req.status, 'undone');

    if (req.undoDeadlineAt && nowISO() > req.undoDeadlineAt) {
      throw new ValidationError('30-day merge undo window has expired.');
    }

    const source = db.patients.find((p) => p.id === req.sourcePatientId);
    if (!source) throw new NotFoundError('Source patient record missing.');

    const rep = req.repointedRecordIds;
    if (rep) {
      db.consents.forEach((c) => {
        if (rep.consents.includes(c.id)) c.patientId = source.id;
      });
      db.appointments.forEach((a) => {
        if (rep.appointments.includes(a.id)) {
          a.patientId = source.id;
          a.patientName = source.fullName;
          a.patientUhid = source.uhid;
        }
      });
      db.queueTokens.forEach((q) => {
        if (rep.queueTokens.includes(q.id)) {
          q.patientId = source.id;
          q.patientName = source.fullName;
          q.patientUhid = source.uhid;
        }
      });
      db.vitals.forEach((v) => {
        if (rep.vitals.includes(v.id)) v.patientId = source.id;
      });
      db.charges.forEach((ch) => {
        if (rep.charges.includes(ch.id)) ch.patientId = source.id;
      });
      db.breakGlassEvents.forEach((bg) => {
        if (rep.breakGlassEvents.includes(bg.id)) bg.patientId = source.id;
      });
    }

    const ts = nowISO();
    source.mergedIntoPatientId = null;
    source.deletedAt = null;
    source.updatedAt = ts;
    source.updatedBy = session.userId;

    req.status = 'undone';
    req.undoneBy = session.userName;
    req.undoneAt = ts;
    req.undoReason = reason.trim();
    req.version += 1;
    req.updatedAt = ts;

    recordAudit(db, session, {
      action: 'update',
      resource: 'patient_merge',
      recordId: req.id,
      summary: `Undid patient merge ${req.sourceUhid} <- ${req.targetUhid} and restored child records`,
      reason: reason.trim(),
    });
    persistDb(db);
    return req;
  },

  get360Data(session: SessionContext, patientId: string) {
    const db = getDb();
    const patient = this.getById(session, patientId);
    const consents = this.listConsents(session, patientId);
    const appointments = filterTenantRecords(session, db.appointments)
      .filter((a) => a.patientId === patientId)
      .sort((a, b) => b.appointmentDate.localeCompare(a.appointmentDate));
    const vitals = filterTenantRecords(session, db.vitals)
      .filter((v) => v.patientId === patientId)
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    const charges = filterTenantRecords(session, db.charges)
      .filter((c) => c.patientId === patientId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const canViewClinical = hasPermission(session, 'clinical_notes.view');
    const encounters = canViewClinical
      ? filterTenantRecords(session, db.encounters).filter((e) => e.patientId === patientId)
      : [];
    const prescriptions = canViewClinical
      ? filterTenantRecords(session, db.prescriptions).filter((p) => p.patientId === patientId)
      : [];
    const clinicalOrders = canViewClinical
      ? filterTenantRecords(session, db.clinicalOrders).filter((o) => o.patientId === patientId)
      : [];

    const isPatientRole = session.activeRoleCode === 'patient_portal';
    const canViewIpd = hasPermission(session, 'ipd.view');
    const canViewLab = hasPermission(session, 'lab.view');
    const canViewRad = hasPermission(session, 'radiology.view');
    const canViewBilling = hasPermission(session, 'billing.view');

    const ipdAdmissions = canViewIpd
      ? filterTenantRecords(session, db.ipdAdmissions).filter((a) => a.patientId === patientId)
      : [];
    const dischargeSummaries = canViewIpd
      ? filterTenantRecords(session, db.dischargeSummaries).filter((s) => s.patientId === patientId)
      : [];
    const labResults = canViewLab
      ? filterTenantRecords(session, db.labResults).filter((r) => r.patientId === patientId)
      : [];
    const radOrders = canViewRad
      ? filterTenantRecords(session, db.radOrders).filter((o) => o.patientId === patientId)
      : [];
    const payments = canViewBilling
      ? filterTenantRecords(session, db.paymentRecords).filter((p) => p.patientId === patientId)
      : [];

    const rawTimeline: TimelineEvent[] = [
      {
        id: `tl-reg-${patient.id}`,
        timestamp: patient.createdAt,
        kind: 'registration',
        category: 'admin',
        title: `Patient Registered (${patient.uhid})`,
        detail: `Payer: ${patient.payerClass.toUpperCase()} · ${patient.city} (${patient.pinCode})`,
      },
      ...consents.map((c) => ({
        id: `tl-con-${c.id}`,
        timestamp: c.revokedAt ?? c.grantedAt,
        kind: 'consent' as const,
        category: 'admin' as const,
        title: `${c.consentType.replace('_', ' ')} consent ${c.status}`,
        detail: `Version ${c.consentVersion} (${c.language.toUpperCase()})${c.revokedReason ? ` · ${c.revokedReason}` : ''}`,
      })),
      ...appointments.map((a) => ({
        id: `tl-apt-${a.id}`,
        timestamp: a.bookedAt,
        kind: 'appointment' as const,
        category: 'visits' as const,
        title: `OPD ${a.status.replace('_', ' ')} — ${a.doctorName}`,
        detail: `${a.appointmentDate} at ${a.slotTime} (${a.source}) · ${a.chiefComplaint || a.departmentName}`,
      })),
      ...vitals.map((v) => ({
        id: `tl-vit-${v.id}`,
        timestamp: v.recordedAt,
        kind: 'vitals' as const,
        category: 'visits' as const,
        title: `Triage Vitals Recorded (BMI ${v.bmi})`,
        detail: `BP ${v.bpSystolic}/${v.bpDiastolic} · HR ${v.pulseBpm} · SpO₂ ${v.spo2Percent}% · Temp ${v.temperatureF}°F · Pain ${v.painScore}/10`,
      })),
      ...encounters.map((e) => ({
        id: `tl-enc-${e.id}`,
        timestamp: e.signedAt ?? e.updatedAt,
        kind: 'encounter' as const,
        category: 'clinical' as const,
        isInternal: e.status !== 'signed',
        title: `EMR Encounter (${e.status.replace('_', ' ')}) — ${e.doctorName}`,
        detail: `${e.assessment || e.subjective || e.specialtyCode}`,
      })),
      ...prescriptions.map((rx) => ({
        id: `tl-rx-${rx.id}`,
        timestamp: rx.signedAt ?? rx.createdAt,
        kind: 'prescription' as const,
        category: 'clinical' as const,
        isInternal: rx.status !== 'signed',
        title: `E-Prescription ${rx.rxNumber} (${rx.status.replace('_', ' ')})`,
        detail: `${rx.items.length} medicines · ${rx.doctorName}`,
      })),
      ...clinicalOrders.map((ord) => ({
        id: `tl-ord-${ord.id}`,
        timestamp: ord.createdAt,
        kind: 'order' as const,
        category: 'clinical' as const,
        title: `${ord.orderType.toUpperCase()} Order ${ord.orderNumber} (${ord.status})`,
        detail: `${ord.serviceName} · ${ord.priority.toUpperCase()}`,
      })),
      ...labResults.map((res) => ({
        id: `tl-lab-${res.id}`,
        timestamp: res.reportedAt,
        kind: 'lab' as const,
        category: 'diagnostics' as const,
        isInternal: res.resultStatus !== 'final',
        title: `Lab Report: ${res.testName} (${res.resultStatus})`,
        detail: `${res.isCritical ? 'CRITICAL · ' : ''}${res.resultSummary}${res.referenceRange ? ` · Ref: ${res.referenceRange}` : ''}`,
      })),
      ...radOrders.map((rad) => ({
        id: `tl-rad-${rad.id}`,
        timestamp: rad.finalizedAt ?? rad.orderedAt,
        kind: 'imaging' as const,
        category: 'diagnostics' as const,
        isInternal: rad.status !== 'final',
        title: `${rad.modality.toUpperCase()} Study: ${rad.studyName} (${rad.status.replace('_', ' ')})`,
        detail: `${rad.accessionNumber} · ${rad.orderedByDoctorName}${rad.criticalFinding ? ' · CRITICAL' : ''}`,
      })),
      ...ipdAdmissions.map((adm) => ({
        id: `tl-ipd-${adm.id}`,
        timestamp: adm.dischargedAt ?? adm.admittedAt,
        kind: 'ipd' as const,
        category: 'ipd' as const,
        title: `IPD ${adm.status.replace('_', ' ')} (${adm.ipdNumber})`,
        detail: `${adm.wardName} Bed ${adm.bedCode} · ${adm.admittingDoctorName} · ${adm.admissionDiagnosis}`,
      })),
      ...dischargeSummaries.map((ds) => ({
        id: `tl-ds-${ds.id}`,
        timestamp: ds.signedAt ?? ds.updatedAt,
        kind: 'discharge' as const,
        category: 'ipd' as const,
        isInternal: ds.status !== 'signed',
        title: `Discharge Summary (${ds.dischargeType.toUpperCase()} · ${ds.status})`,
        detail: `${ds.diagnosisSummary}${ds.followUpDate ? ` · Follow-up: ${ds.followUpDate}` : ''}`,
      })),
      ...charges.map((ch) => ({
        id: `tl-chg-${ch.id}`,
        timestamp: ch.createdAt,
        kind: 'charge' as const,
        category: 'billing' as const,
        title: `Charge: ${ch.serviceName}`,
        detail: `${ch.priceList.toUpperCase()} tariff · ₹${(ch.totalPaise / 100).toFixed(2)} (${ch.status})`,
      })),
      ...payments.map((pay) => ({
        id: `tl-pay-${pay.id}`,
        timestamp: pay.collectedAt,
        kind: 'payment' as const,
        category: 'billing' as const,
        title: `Payment Receipt ${pay.receiptNumber}`,
        detail: `${pay.kind === 'advance_deposit' ? 'Advance deposit' : 'Bill payment'} · ₹${(pay.totalAmountPaise / 100).toFixed(2)}`,
      })),
    ];

    const timeline = rawTimeline
      .filter((item) => !(isPatientRole && item.isInternal))
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    return { patient, consents, appointments, vitals, charges, timeline };
  },
};
