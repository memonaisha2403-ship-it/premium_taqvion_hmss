import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { PaymentSplitLine } from '../types/billing';
import type { BookingSource } from '../types/opd';
import type { ConsentType, Patient } from '../types/patient';
import type {
  AbdmCareContext,
  AbdmConsentArtefact,
  BreachSeverity,
  BreachStatus,
  DpdpBreachRecord,
  DpdpLegalRetentionHold,
  DpdpPrincipalRequest,
  DpdpRequestType,
  DpdpRetentionRule,
  FhirR4Bundle,
  FhirValidationResult,
  OfflineOperationKind,
  OfflineQueueItem,
  OfflineSyncSummary,
  TenantFullExportPackage,
} from '../types/compliance';
import { allocateNumber, generateId, getDb, persistDb, type HmsDatabase } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { DPDP_STANDALONE_NOTICES } from './seedStep10';
import { buildPatientFhirR4Bundle, validateFhirR4Bundle } from '../utils/fhirR4';
import { decryptOfflinePayload, encryptOfflinePayload } from '../utils/offlineCrypto';
import { isValidAbhaAddress, isValidAbhaNumber, isValidIndianMobile } from '../utils/validation';
import { nowISO } from '../utils/format';
import { opdApi } from './opd';
import { billingApi } from './billing';

export const ABDM_SANDBOX_BANNER = 'ABDM sandbox integration not yet completed';

function evaluateLegalRetentionHolds(
  db: HmsDatabase,
  tenantId: string,
  patient: Patient
): DpdpLegalRetentionHold[] {
  const holds: DpdpLegalRetentionHold[] = [];
  const rules = db.dpdpRetentionRules.filter(
    (r) => r.tenantId === tenantId && r.deletedAt === null
  );
  const getYears = (code: DpdpRetentionRule['categoryCode'], fallback: number) =>
    rules.find((r) => r.categoryCode === code)?.retentionYears ?? fallback;

  const yearNow = new Date().getFullYear();

  // 1. Medico-legal (MLC) emergency encounters
  const mlcCases = db.erEncounters.filter(
    (e) => e.tenantId === tenantId && e.patientId === patient.id && e.isMlc && e.deletedAt === null
  );
  if (mlcCases.length > 0) {
    const mlcRule = rules.find((r) => r.categoryCode === 'mlc_medico_legal');
    if (mlcRule?.blocksErasureWhileActive !== false) {
      holds.push({
        category: 'mlc_medico_legal',
        reason: `Active Medico-Legal (MLC) record (${mlcCases.map((m) => m.erNumber).join(', ')}) cannot be erased during statutory retention (UNVERIFIED statutory rule).`,
        retainUntil: `${yearNow + getYears('mlc_medico_legal', 10)}-03-31`,
        sourceRecordIds: mlcCases.map((m) => m.id),
      });
    }
  }

  // 2. Active IPD admission
  const activeIpd = db.ipdAdmissions.filter(
    (a) =>
      a.tenantId === tenantId &&
      a.patientId === patient.id &&
      a.status !== 'discharged' &&
      a.deletedAt === null
  );
  if (activeIpd.length > 0) {
    holds.push({
      category: 'ipd_records',
      reason: `Active inpatient admission (${activeIpd.map((a) => a.ipdNumber).join(', ')}) is open and subject to clinical/billing retention.`,
      retainUntil: `${yearNow + getYears('ipd_records', 5)}-03-31`,
      sourceRecordIds: activeIpd.map((a) => a.id),
    });
  }

  // 3. Statutory billing / GST invoices
  const bills = db.billingDocuments.filter(
    (b) => b.tenantId === tenantId && b.patientId === patient.id && b.deletedAt === null
  );
  if (bills.length > 0) {
    const billRule = rules.find((r) => r.categoryCode === 'billing_gst');
    if (billRule?.blocksErasureWhileActive !== false) {
      holds.push({
        category: 'billing_gst',
        reason: `Issued tax invoices (${bills.length}) must be preserved for ${getYears('billing_gst', 8)} years under statutory accounting rules (UNVERIFIED).`,
        retainUntil: `${yearNow + getYears('billing_gst', 8)}-03-31`,
        sourceRecordIds: bills.map((b) => b.id),
      });
    }
  }

  // 4. Paediatric minor rule (< 18 years)
  if (patient.ageYears < 18) {
    const yearsTo21 = Math.max(1, 21 - patient.ageYears);
    holds.push({
      category: 'paediatric_minor',
      reason: 'Minor (<18y) clinical & immunisation records retained until age 21 under hospital paediatric schedule (UNVERIFIED).',
      retainUntil: `${yearNow + yearsTo21}-03-31`,
      sourceRecordIds: [patient.id],
    });
  }

  // 5. Recent signed clinical encounters (5y default)
  const encounters = db.encounters.filter(
    (e) => e.tenantId === tenantId && e.patientId === patient.id && e.deletedAt === null
  );
  if (encounters.length > 0) {
    holds.push({
      category: 'opd_records',
      reason: `${encounters.length} clinical encounter note(s) fall within hospital clinical retention period (${getYears('opd_records', 5)}y).`,
      retainUntil: `${yearNow + getYears('opd_records', 5)}-03-31`,
      sourceRecordIds: encounters.map((e) => e.id),
    });
  }

  return holds;
}

export interface OfflineAppointmentPayload {
  patientId: string;
  doctorId: string;
  appointmentDate: string;
  slotTime: string;
  source: BookingSource;
  visitType: 'new' | 'follow_up' | 'emergency';
  chiefComplaint?: string;
}

export interface OfflineCheckInPayload {
  appointmentId: string;
  expectedVersion: number;
}

export interface OfflinePaymentPayload {
  billId: string;
  expectedVersion: number;
  splits: PaymentSplitLine[];
  notes?: string;
}

export const complianceApi = {
  getAbdmWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.view', 'compliance_hardening');
    const careContexts = filterTenantRecords(session, db.abdmCareContexts).sort((a, b) =>
      b.linkedAt.localeCompare(a.linkedAt)
    );
    const consentArtefacts = filterTenantRecords(session, db.abdmConsentArtefacts).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    const patients = filterTenantRecords(session, db.patients).filter((p) => !p.mergedIntoPatientId);
    return {
      bannerText: ABDM_SANDBOX_BANNER,
      isCertified: false as const,
      careContexts,
      consentArtefacts,
      abhaLinkedCount: patients.filter((p) => Boolean(p.abhaNumber)).length,
      totalPatients: patients.length,
    };
  },

  linkAbdmCareContext(
    session: SessionContext,
    input: {
      patientId: string;
      abhaNumber?: string;
      abhaAddress?: string;
      displayTitle: string;
      encounterOrEpisodeId?: string;
    }
  ): AbdmCareContext {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.create', 'compliance_hardening');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const abhaNum = (input.abhaNumber ?? patient.abhaNumber ?? '').trim();
    const abhaAddr = (input.abhaAddress ?? patient.abhaAddress ?? '').trim();
    if (abhaNum && !isValidAbhaNumber(abhaNum)) {
      throw new ValidationError('ABHA number must follow XX-XXXX-XXXX-XXXX format.');
    }
    if (abhaAddr && !isValidAbhaAddress(abhaAddr)) {
      throw new ValidationError('ABHA address must end with @abdm or @sbx.');
    }
    if (!input.displayTitle.trim() || input.displayTitle.trim().length < 4) {
      throw new ValidationError('Care-context display title (min 4 characters) is required.');
    }

    const ts = nowISO();
    if (abhaNum && !patient.abhaNumber) patient.abhaNumber = abhaNum;
    if (abhaAddr && !patient.abhaAddress) patient.abhaAddress = abhaAddr;

    const cc: AbdmCareContext = {
      id: generateId('abdm-cc'),
      tenantId: session.tenantId,
      hospitalId: patient.hospitalId,
      branchId: patient.branchId,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      abhaNumber: abhaNum || undefined,
      abhaAddress: abhaAddr || undefined,
      careContextReference: `CC-${patient.uhid}-${Date.now().toString(36).toUpperCase()}`,
      displayTitle: input.displayTitle.trim(),
      encounterOrEpisodeId: input.encounterOrEpisodeId,
      linkedStatus: 'sandbox_pending',
      hipEndpointMarker: 'UNVERIFIED (/v0.5/links/link/add-contexts)',
      isUnverified: true,
      linkedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.abdmCareContexts.unshift(cc);
    recordAudit(db, session, {
      action: 'create',
      resource: 'compliance_hardening',
      recordId: cc.id,
      summary: `Created ABDM-ready care context ${cc.careContextReference} for ${patient.uhid} (sandbox pending)`,
    });
    persistDb(db);
    return cc;
  },

  recordConsentArtefact(
    session: SessionContext,
    input: {
      patientId: string;
      hiecmHandle: string;
      purposeCode: AbdmConsentArtefact['purposeCode'];
      hiTypes: AbdmConsentArtefact['hiTypes'];
      dateRangeFrom: string;
      dateRangeTo: string;
    }
  ): AbdmConsentArtefact {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.create', 'compliance_hardening');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);
    if (!input.hiecmHandle.trim()) {
      throw new ValidationError('HIE-CM / ABHA handle is required.');
    }
    if (!input.hiTypes || input.hiTypes.length === 0) {
      throw new ValidationError('Select at least one Health Information (HI) type.');
    }

    const purposeMap: Record<AbdmConsentArtefact['purposeCode'], string> = {
      CAREMGT: 'Care Management',
      BTG: 'Break the Glass Emergency',
      PUBHLTH: 'Public Health',
      HPAYMT: 'Insurance / Payment Verification',
    };
    const ts = nowISO();
    const art: AbdmConsentArtefact = {
      id: generateId('abdm-ca'),
      tenantId: session.tenantId,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      artefactId: `ART-SBX-${Date.now().toString(36).toUpperCase()}`,
      hiecmHandle: `${input.hiecmHandle.trim()} (UNVERIFIED)`,
      purposeCode: input.purposeCode,
      purposeLabel: purposeMap[input.purposeCode],
      hiTypes: input.hiTypes,
      status: 'granted',
      dateRangeFrom: input.dateRangeFrom,
      dateRangeTo: input.dateRangeTo,
      expiryAt: new Date(Date.now() + 180 * 86400000).toISOString(),
      verificationNote: 'UNVERIFIED: Local placeholder consent artefact — ABDM HIE-CM sandbox not connected.',
      isUnverified: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.abdmConsentArtefacts.unshift(art);
    recordAudit(db, session, {
      action: 'create',
      resource: 'compliance_hardening',
      recordId: art.id,
      summary: `Recorded ABDM-ready consent artefact ${art.artefactId} for ${patient.uhid}`,
    });
    persistDb(db);
    return art;
  },

  revokeAbdmConsentArtefact(session: SessionContext, artefactId: string): AbdmConsentArtefact {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.update', 'compliance_hardening');
    const art = db.abdmConsentArtefacts.find((a) => a.id === artefactId && a.deletedAt === null);
    if (!art) throw new NotFoundError('Consent artefact not found.');
    assertTenantScope(db, session, art.tenantId, 'compliance_hardening', artefactId);
    art.status = 'revoked';
    art.version += 1;
    art.updatedAt = nowISO();
    art.updatedBy = session.userId;
    recordAudit(db, session, {
      action: 'update',
      resource: 'compliance_hardening',
      recordId: art.id,
      summary: `Revoked ABDM-ready consent artefact ${art.artefactId}`,
    });
    persistDb(db);
    return art;
  },

  exportPatientFhirR4Bundle(
    session: SessionContext,
    patientId: string
  ): { bundle: FhirR4Bundle; validation: FhirValidationResult } {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.export', 'compliance_hardening');
    const patient = db.patients.find((p) => p.id === patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patientId);

    const hosp = db.hospitals.find((h) => h.id === patient.hospitalId);
    const bundle = buildPatientFhirR4Bundle({
      patient,
      hospitalName: hosp?.name ?? 'TAQVION Hospital',
      allergies: db.allergies.filter((a) => a.tenantId === session.tenantId && a.patientId === patient.id && a.deletedAt === null),
      problems: db.problems.filter((p) => p.tenantId === session.tenantId && p.patientId === patient.id && p.deletedAt === null),
      encounters: db.encounters.filter((e) => e.tenantId === session.tenantId && e.patientId === patient.id && e.deletedAt === null),
      prescriptions: db.prescriptions.filter((r) => r.tenantId === session.tenantId && r.patientId === patient.id && r.deletedAt === null),
      labOrders: db.labWorkOrders.filter((l) => l.tenantId === session.tenantId && l.patientId === patient.id && l.deletedAt === null),
      vitals: db.vitals.filter((v) => v.tenantId === session.tenantId && v.patientId === patient.id && v.deletedAt === null),
    });
    const validation = validateFhirR4Bundle(bundle);

    recordAudit(db, session, {
      action: 'export',
      resource: 'compliance_hardening',
      recordId: patient.id,
      summary: `Exported FHIR R4 JSON Bundle (${bundle.total} resources, valid=${validation.valid}) for ${patient.uhid}`,
    });
    persistDb(db);
    return { bundle, validation };
  },

  // --- DPDP Tooling ---
  getDpdpWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.view', 'compliance_hardening');
    const requests = filterTenantRecords(session, db.dpdpRequests).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    const breachLogs = filterTenantRecords(session, db.dpdpBreachLogs).sort((a, b) =>
      b.discoveredAt.localeCompare(a.discoveredAt)
    );
    const retentionRules = filterTenantRecords(session, db.dpdpRetentionRules);
    const patients = filterTenantRecords(session, db.patients).filter((p) => !p.mergedIntoPatientId);
    const minorPatients = patients
      .filter((p) => p.ageYears < 18)
      .map((p) => {
        const consents = db.consents.filter(
          (c) => c.tenantId === session.tenantId && c.patientId === p.id && c.status === 'active'
        );
        return {
          patient: p,
          hasGuardianInfo: Boolean(p.guardianName && p.guardianRelation),
          activeConsentsCount: consents.length,
        };
      });

    return {
      notices: DPDP_STANDALONE_NOTICES,
      requests,
      breachLogs,
      retentionRules,
      minorPatients,
    };
  },

  previewRetentionHolds(session: SessionContext, patientId: string): DpdpLegalRetentionHold[] {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.view', 'compliance_hardening');
    const patient = db.patients.find((p) => p.id === patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patientId);
    return evaluateLegalRetentionHolds(db, session.tenantId, patient);
  },

  submitDpdpRequest(
    session: SessionContext,
    input: {
      patientId: string;
      requestType: DpdpRequestType;
      details: string;
      guardianName?: string;
      guardianConfirmed?: boolean;
      correctionField?: DpdpPrincipalRequest['correctionField'];
      correctionNewValue?: string;
    }
  ): DpdpPrincipalRequest {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.create', 'compliance_hardening');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    if (!input.details.trim() || input.details.trim().length < 5) {
      throw new ValidationError('Provide request details (min 5 characters).');
    }

    const isMinor = patient.ageYears < 18;
    const guardianName = input.guardianName?.trim() || patient.guardianName;
    if (isMinor && (!guardianName || !input.guardianConfirmed)) {
      throw new ValidationError(
        `Child/minor (${patient.ageYears}y) DPDP request requires verifiable parent/guardian name and guardian consent confirmation.`
      );
    }

    if (input.requestType === 'correction') {
      if (!input.correctionField || !input.correctionNewValue?.trim()) {
        throw new ValidationError('Specify correction field and new value for a correction request.');
      }
      if (input.correctionField === 'mobile' && !isValidIndianMobile(input.correctionNewValue)) {
        throw new ValidationError('Corrected mobile must be 10 digits.');
      }
    }

    const holds =
      input.requestType === 'erasure'
        ? evaluateLegalRetentionHolds(db, session.tenantId, patient)
        : [];
    const ts = nowISO();
    const branch = db.branches.find((b) => b.id === patient.branchId);
    const reqNum = `DPDP/${branch?.code ?? 'HMS'}/2026-27/${String(
      db.dpdpRequests.filter((r) => r.tenantId === session.tenantId).length + 1
    ).padStart(5, '0')}`;

    const req: DpdpPrincipalRequest = {
      id: generateId('dpdp-req'),
      tenantId: session.tenantId,
      hospitalId: patient.hospitalId,
      branchId: patient.branchId,
      requestNumber: reqNum,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      isMinor,
      guardianName: isMinor ? guardianName : undefined,
      guardianVerified: isMinor ? Boolean(input.guardianConfirmed) : true,
      requestType: input.requestType,
      details: input.details.trim(),
      correctionField: input.correctionField,
      correctionNewValue: input.correctionNewValue?.trim(),
      status: 'submitted',
      retentionHolds: holds,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    db.dpdpRequests.unshift(req);
    recordAudit(db, session, {
      action: 'create',
      resource: 'compliance_hardening',
      recordId: req.id,
      summary: `Submitted DPDP ${input.requestType} request ${reqNum} for ${patient.uhid}${
        holds.length > 0 ? ` (${holds.length} legal-retention hold(s) detected)` : ''
      }`,
    });
    persistDb(db);
    return req;
  },

  processDpdpRequest(
    session: SessionContext,
    requestId: string,
    input: {
      action: 'fulfill' | 'block_legal_retention' | 'reject';
      resolutionNotes: string;
    }
  ): DpdpPrincipalRequest {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.approve', 'compliance_hardening');
    const req = db.dpdpRequests.find((r) => r.id === requestId && r.deletedAt === null);
    if (!req) throw new NotFoundError('DPDP request not found.');
    assertTenantScope(db, session, req.tenantId, 'compliance_hardening', requestId);

    if (!input.resolutionNotes.trim() || input.resolutionNotes.trim().length < 5) {
      throw new ValidationError('Resolution notes (min 5 characters) are required.');
    }

    const patient = db.patients.find((p) => p.id === req.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Associated patient record not found.');

    const ts = nowISO();
    if (req.requestType === 'erasure') {
      const freshHolds = evaluateLegalRetentionHolds(db, session.tenantId, patient);
      req.retentionHolds = freshHolds;
      if (freshHolds.length > 0 && input.action === 'fulfill') {
        req.status = 'blocked_legal_retention';
        req.resolutionNotes = `Erasure blocked by ${freshHolds.length} statutory/legal retention exception(s): ${freshHolds
          .map((h) => h.category)
          .join(', ')}. ${input.resolutionNotes.trim()}`;
        req.resolvedBy = session.userId;
        req.resolvedByName = session.userName;
        req.resolvedAt = ts;
        req.updatedAt = ts;
        req.updatedBy = session.userId;
        req.version += 1;
        recordAudit(db, session, {
          action: 'reject',
          resource: 'compliance_hardening',
          recordId: req.id,
          summary: `Blocked DPDP erasure ${req.requestNumber} due to legal-retention holds (${freshHolds.map((h) => h.category).join(', ')})`,
          reason: input.resolutionNotes.trim(),
        });
        persistDb(db);
        return req;
      }
    }

    if (input.action === 'block_legal_retention') {
      req.retentionHolds = evaluateLegalRetentionHolds(db, session.tenantId, patient);
      req.status = 'blocked_legal_retention';
    } else if (input.action === 'reject') {
      req.status = 'rejected';
    } else {
      // Fulfill request
      if (req.requestType === 'correction' && req.correctionField && req.correctionNewValue) {
        if (req.correctionField === 'mobile') patient.mobile = req.correctionNewValue;
        if (req.correctionField === 'city') patient.city = req.correctionNewValue;
        if (req.correctionField === 'addressLine1') patient.addressLine1 = req.correctionNewValue;
        if (req.correctionField === 'emergencyContactName') {
          patient.emergencyContactName = req.correctionNewValue;
        }
        patient.version += 1;
        patient.updatedAt = ts;
        patient.updatedBy = session.userId;
      } else if (req.requestType === 'erasure') {
        // Only executes when zero legal retention holds exist
        patient.fullName = `[ERASED PER DPDP ${req.requestNumber}]`;
        patient.mobile = '0000000000';
        patient.email = undefined;
        patient.addressLine1 = undefined;
        patient.abhaNumber = undefined;
        patient.abhaAddress = undefined;
        patient.version += 1;
        patient.updatedAt = ts;
        patient.updatedBy = session.userId;
      }
      req.status = 'fulfilled';
    }

    req.resolutionNotes = input.resolutionNotes.trim();
    req.resolvedBy = session.userId;
    req.resolvedByName = session.userName;
    req.resolvedAt = ts;
    req.updatedAt = ts;
    req.updatedBy = session.userId;
    req.version += 1;

    recordAudit(db, session, {
      action: req.status === 'fulfilled' ? 'approve' : 'reject',
      resource: 'compliance_hardening',
      recordId: req.id,
      summary: `DPDP ${req.requestType} request ${req.requestNumber} -> ${req.status}`,
      reason: input.resolutionNotes.trim(),
    });
    persistDb(db);
    return req;
  },

  withdrawDpdpConsent(
    session: SessionContext,
    input: { patientId: string; consentType: ConsentType; reason: string }
  ) {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.create', 'compliance_hardening');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);
    if (!input.reason.trim() || input.reason.trim().length < 4) {
      throw new ValidationError('Withdrawal reason (min 4 characters) is required.');
    }

    const active = db.consents.filter(
      (c) =>
        c.tenantId === session.tenantId &&
        c.patientId === patient.id &&
        c.consentType === input.consentType &&
        c.status === 'active'
    );
    const ts = nowISO();
    for (const c of active) {
      c.status = 'revoked';
      c.revokedAt = ts;
      c.revokedReason = input.reason.trim();
      c.updatedAt = ts;
      c.updatedBy = session.userId;
      c.version += 1;
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'consents',
      recordId: patient.id,
      summary: `Withdrew ${input.consentType} consent for ${patient.uhid} (${active.length} active record(s) revoked)`,
      reason: input.reason.trim(),
    });
    persistDb(db);
    return { revokedCount: active.length };
  },

  logBreachEvent(
    session: SessionContext,
    input: {
      title: string;
      category: DpdpBreachRecord['category'];
      severity: BreachSeverity;
      affectedPatientCount: number;
      dataCategoriesExposed: string[];
      rootCause: string;
      containmentActions: string;
    }
  ): DpdpBreachRecord {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.create', 'compliance_hardening');
    if (!input.title.trim() || !input.rootCause.trim() || !input.containmentActions.trim()) {
      throw new ValidationError('Title, root cause, and containment actions are required.');
    }
    const ts = nowISO();
    const count = db.dpdpBreachLogs.filter((b) => b.tenantId === session.tenantId).length + 1;
    const branch = db.branches.find((b) => b.id === session.branchId);
    const rec: DpdpBreachRecord = {
      id: generateId('breach'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      incidentNumber: `SEC-INC/${branch?.code ?? 'HMS'}/2026-27/${String(count).padStart(5, '0')}`,
      title: input.title.trim(),
      discoveredAt: ts,
      category: input.category,
      severity: input.severity,
      affectedPatientCount: Math.max(0, input.affectedPatientCount),
      dataCategoriesExposed: input.dataCategoriesExposed,
      rootCause: input.rootCause.trim(),
      containmentActions: input.containmentActions.trim(),
      dpbReportingDeadlineNote: 'UNVERIFIED: Assess Data Protection Board (DPB) & principal intimation obligations.',
      certInReportingNote: 'UNVERIFIED: Assess CERT-In 6-hour reporting applicability.',
      status: 'detected',
      reportedByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.dpdpBreachLogs.unshift(rec);
    recordAudit(db, session, {
      action: 'create',
      resource: 'compliance_hardening',
      recordId: rec.id,
      summary: `Logged security/DPDP breach incident ${rec.incidentNumber} (${rec.severity})`,
    });
    persistDb(db);
    return rec;
  },

  updateBreachStatus(session: SessionContext, breachId: string, status: BreachStatus): DpdpBreachRecord {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.approve', 'compliance_hardening');
    const rec = db.dpdpBreachLogs.find((b) => b.id === breachId && b.deletedAt === null);
    if (!rec) throw new NotFoundError('Breach incident not found.');
    assertTenantScope(db, session, rec.tenantId, 'compliance_hardening', breachId);
    rec.status = status;
    rec.updatedAt = nowISO();
    rec.updatedBy = session.userId;
    rec.version += 1;
    recordAudit(db, session, {
      action: 'update',
      resource: 'compliance_hardening',
      recordId: rec.id,
      summary: `Updated breach ${rec.incidentNumber} status -> ${status}`,
    });
    persistDb(db);
    return rec;
  },

  exportBreachReport(session: SessionContext): DpdpBreachRecord[] {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.export', 'compliance_hardening');
    const rows = filterTenantRecords(session, db.dpdpBreachLogs);
    recordAudit(db, session, {
      action: 'export',
      resource: 'compliance_hardening',
      recordId: session.tenantId,
      summary: `Exported DPDP breach register (${rows.length} incident(s))`,
    });
    persistDb(db);
    return rows;
  },

  updateRetentionRule(
    session: SessionContext,
    ruleId: string,
    patch: { retentionYears: number; blocksErasureWhileActive: boolean; legalBasisNote?: string }
  ): DpdpRetentionRule {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.approve', 'compliance_hardening');
    const rule = db.dpdpRetentionRules.find((r) => r.id === ruleId && r.deletedAt === null);
    if (!rule) throw new NotFoundError('Retention rule not found.');
    assertTenantScope(db, session, rule.tenantId, 'compliance_hardening', ruleId);
    if (patch.retentionYears < 1 || patch.retentionYears > 50) {
      throw new ValidationError('Retention years must be between 1 and 50.');
    }
    rule.retentionYears = patch.retentionYears;
    rule.blocksErasureWhileActive = patch.blocksErasureWhileActive;
    if (patch.legalBasisNote?.trim()) rule.legalBasisNote = patch.legalBasisNote.trim();
    rule.updatedAt = nowISO();
    rule.updatedBy = session.userId;
    rule.version += 1;
    recordAudit(db, session, {
      action: 'update',
      resource: 'compliance_hardening',
      recordId: rule.id,
      summary: `Updated DPDP retention rule ${rule.categoryCode} to ${rule.retentionYears}y`,
    });
    persistDb(db);
    return rule;
  },

  // --- Offline-Tolerant Encrypted OPD & Billing Queue ---
  listOfflineQueue(session: SessionContext): OfflineQueueItem[] {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.view', 'compliance_hardening');
    return filterTenantRecords(session, db.offlineSyncQueue).sort((a, b) =>
      b.queuedAt.localeCompare(a.queuedAt)
    );
  },

  async enqueueOfflineAction(
    session: SessionContext,
    input: {
      operationKind: OfflineOperationKind;
      idempotencyKey?: string;
      targetRecordId?: string;
      expectedVersion?: number;
      summaryLabel: string;
      payload: OfflineAppointmentPayload | OfflineCheckInPayload | OfflinePaymentPayload;
    }
  ): Promise<OfflineQueueItem> {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.create', 'compliance_hardening');
    const key =
      input.idempotencyKey?.trim() ||
      `OFF-${input.operationKind.toUpperCase()}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

    const envelope = await encryptOfflinePayload(session.tenantId, input.payload);
    const ts = nowISO();

    const item: OfflineQueueItem = {
      id: generateId('offq'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      operationKind: input.operationKind,
      idempotencyKey: key,
      targetRecordId: input.targetRecordId,
      expectedVersion: input.expectedVersion,
      summaryLabel: input.summaryLabel.trim() || `${input.operationKind} (${key})`,
      encryptedEnvelope: envelope,
      status: 'queued',
      queuedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    db.offlineSyncQueue.unshift(item);
    recordAudit(db, session, {
      action: 'create',
      resource: 'compliance_hardening',
      recordId: item.id,
      summary: `Queued encrypted offline ${input.operationKind} action (${key}) [${envelope.algorithm}]`,
    });
    persistDb(db);
    return item;
  },

  async replayOfflineQueue(
    session: SessionContext,
    options?: { simulateOffline?: boolean }
  ): Promise<OfflineSyncSummary> {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.update', 'compliance_hardening');
    if (options?.simulateOffline) {
      throw new ValidationError('Offline mode active — reconnect before replaying encrypted queue.');
    }

    const pending = db.offlineSyncQueue
      .filter((q) => q.tenantId === session.tenantId && q.status === 'queued' && q.deletedAt === null)
      .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));

    const summary: OfflineSyncSummary = {
      processed: pending.length,
      synced: 0,
      skippedIdempotent: 0,
      conflicts: 0,
    };

    for (const item of pending) {
      // Idempotent replay check: did another queue entry with same idempotencyKey already sync?
      const alreadySynced = db.offlineSyncQueue.find(
        (other) =>
          other.tenantId === session.tenantId &&
          other.id !== item.id &&
          other.idempotencyKey === item.idempotencyKey &&
          other.status === 'synced' &&
          other.deletedAt === null
      );
      if (alreadySynced) {
        item.status = 'synced';
        item.syncedAt = nowISO();
        item.resultRef = `${alreadySynced.resultRef ?? 'idempotent'} (idempotent-skip)`;
        item.updatedAt = nowISO();
        item.updatedBy = session.userId;
        summary.skippedIdempotent += 1;
        continue;
      }

      try {
        if (item.operationKind === 'opd_appointment') {
          const payload = await decryptOfflinePayload<OfflineAppointmentPayload>(
            session.tenantId,
            item.encryptedEnvelope
          );
          const apt = opdApi.bookAppointment(session, payload);
          item.status = 'synced';
          item.syncedAt = nowISO();
          item.resultRef = apt.id;
          summary.synced += 1;
        } else if (item.operationKind === 'opd_checkin') {
          const payload = await decryptOfflinePayload<OfflineCheckInPayload>(
            session.tenantId,
            item.encryptedEnvelope
          );
          const currentApt = db.appointments.find(
            (a) => a.id === payload.appointmentId && a.tenantId === session.tenantId && a.deletedAt === null
          );
          if (!currentApt) {
            item.status = 'conflict';
            item.conflictReason = 'Target appointment no longer exists on server.';
            item.serverSnapshotSummary = 'Not found';
            summary.conflicts += 1;
          } else if (currentApt.version !== payload.expectedVersion || currentApt.status !== 'booked') {
            item.status = 'conflict';
            item.conflictReason = `Server state changed (expected v${payload.expectedVersion} "booked", server is v${currentApt.version} "${currentApt.status}").`;
            item.serverSnapshotSummary = `${currentApt.patientUhid} · status=${currentApt.status} · v${currentApt.version}`;
            summary.conflicts += 1;
          } else {
            const updated = opdApi.transitionAppointment(session, currentApt.id, 'arrived');
            item.status = 'synced';
            item.syncedAt = nowISO();
            item.resultRef = updated.id;
            summary.synced += 1;
          }
        } else if (item.operationKind === 'billing_payment') {
          const payload = await decryptOfflinePayload<OfflinePaymentPayload>(
            session.tenantId,
            item.encryptedEnvelope
          );
          const currentBill = db.billingDocuments.find(
            (b) => b.id === payload.billId && b.tenantId === session.tenantId && b.deletedAt === null
          );
          const totalPay = payload.splits.reduce((s, l) => s + l.amountPaise, 0);
          if (!currentBill) {
            item.status = 'conflict';
            item.conflictReason = 'Target invoice not found on server.';
            item.serverSnapshotSummary = 'Missing invoice';
            summary.conflicts += 1;
          } else if (
            currentBill.version !== payload.expectedVersion ||
            currentBill.status === 'cancelled_by_credit_note' ||
            totalPay > currentBill.balanceDuePaise
          ) {
            item.status = 'conflict';
            item.conflictReason = `Invoice version/balance conflict (queued v${payload.expectedVersion}, server v${currentBill.version} "${currentBill.status}", balance ₹${(currentBill.balanceDuePaise / 100).toFixed(2)}).`;
            item.serverSnapshotSummary = `${currentBill.billNumber} · status=${currentBill.status} · due=₹${(currentBill.balanceDuePaise / 100).toFixed(2)}`;
            summary.conflicts += 1;
          } else {
            const rec = billingApi.recordPayment(session, {
              billId: payload.billId,
              splits: payload.splits,
              notes: `${payload.notes ?? 'Offline sync'} [${item.idempotencyKey}]`,
            });
            item.status = 'synced';
            item.syncedAt = nowISO();
            item.resultRef = rec.receiptNumber;
            summary.synced += 1;
          }
        }
      } catch (err) {
        item.status = 'conflict';
        item.conflictReason = err instanceof Error ? err.message : 'Sync conflict occurred.';
        item.serverSnapshotSummary = 'Requires manual resolution';
        summary.conflicts += 1;
      }

      item.updatedAt = nowISO();
      item.updatedBy = session.userId;
      item.version += 1;
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'compliance_hardening',
      recordId: session.tenantId,
      summary: `Replayed offline queue: ${summary.synced} synced, ${summary.skippedIdempotent} idempotent skipped, ${summary.conflicts} conflict(s)`,
    });
    persistDb(db);
    return summary;
  },

  async resolveOfflineConflict(
    session: SessionContext,
    itemId: string,
    resolution: 'keep_server' | 'apply_local' | 'discard'
  ): Promise<OfflineQueueItem> {
    const db = getDb();
    requirePermission(db, session, 'compliance_hardening.update', 'compliance_hardening');
    const item = db.offlineSyncQueue.find((q) => q.id === itemId && q.deletedAt === null);
    if (!item) throw new NotFoundError('Offline queue item not found.');
    assertTenantScope(db, session, item.tenantId, 'compliance_hardening', itemId);
    if (item.status !== 'conflict') {
      throw new ValidationError('Only items in conflict state can be resolved.');
    }

    const ts = nowISO();
    if (resolution === 'keep_server' || resolution === 'discard') {
      item.status = 'discarded';
      item.resolutionChoice = resolution;
      item.resolvedByName = session.userName;
      item.resolvedAt = ts;
    } else {
      // apply_local
      if (item.operationKind === 'opd_appointment') {
        const payload = await decryptOfflinePayload<OfflineAppointmentPayload>(
          session.tenantId,
          item.encryptedEnvelope
        );
        const apt = opdApi.bookAppointment(session, payload);
        item.status = 'synced';
        item.resultRef = apt.id;
      } else if (item.operationKind === 'opd_checkin') {
        const payload = await decryptOfflinePayload<OfflineCheckInPayload>(
          session.tenantId,
          item.encryptedEnvelope
        );
        const apt = db.appointments.find((a) => a.id === payload.appointmentId && a.tenantId === session.tenantId);
        if (!apt) throw new NotFoundError('Appointment missing on server.');
        if (apt.status === 'booked') {
          const updated = opdApi.transitionAppointment(session, apt.id, 'arrived');
          item.resultRef = updated.id;
        } else {
          item.resultRef = `${apt.id} (already ${apt.status})`;
        }
        item.status = 'synced';
      } else if (item.operationKind === 'billing_payment') {
        const payload = await decryptOfflinePayload<OfflinePaymentPayload>(
          session.tenantId,
          item.encryptedEnvelope
        );
        const bill = db.billingDocuments.find((b) => b.id === payload.billId && b.tenantId === session.tenantId);
        if (!bill || bill.status === 'cancelled_by_credit_note') {
          throw new ValidationError('Cannot force-apply payment: invoice is missing or cancelled by credit note. Choose Keep Server.');
        }
        const totalPay = payload.splits.reduce((s, l) => s + l.amountPaise, 0);
        if (bill.balanceDuePaise === 0) {
          throw new ValidationError('Server invoice already has ₹0 balance due. Choose Keep Server to avoid overpayment.');
        }
        const adjustedSplits =
          totalPay <= bill.balanceDuePaise
            ? payload.splits
            : [{ ...payload.splits[0], amountPaise: bill.balanceDuePaise }];
        const rec = billingApi.recordPayment(session, {
          billId: bill.id,
          splits: adjustedSplits,
          notes: `Conflict override apply_local [${item.idempotencyKey}]`,
        });
        item.status = 'synced';
        item.resultRef = rec.receiptNumber;
      }
      item.syncedAt = ts;
      item.resolutionChoice = 'apply_local';
      item.resolvedByName = session.userName;
      item.resolvedAt = ts;
    }

    item.updatedAt = ts;
    item.updatedBy = session.userId;
    item.version += 1;
    recordAudit(db, session, {
      action: 'update',
      resource: 'compliance_hardening',
      recordId: item.id,
      summary: `Resolved offline queue conflict ${item.idempotencyKey} -> ${resolution}`,
    });
    persistDb(db);
    return item;
  },

  // --- Full Data Export per Tenant (JSON + CSV) ---
  exportFullTenantData(session: SessionContext): {
    pkg: TenantFullExportPackage;
    csvRows: { dataset: string; recordId: string; primaryRef: string; createdAt: string; summary: string }[];
  } {
    const db = getDb();
    if (!hasPermission(session, 'compliance_hardening.export') && !hasPermission(session, 'owner_analytics.export')) {
      requirePermission(db, session, 'compliance_hardening.export', 'compliance_hardening');
    }

    const tenant = db.tenants.find((t) => t.id === session.tenantId);
    const tid = session.tenantId;
    const scope = <T extends { tenantId: string }>(arr: T[]) => arr.filter((r) => r.tenantId === tid);

    const safeUsers = scope(db.users).map((u) => {
      const { passwordDemo: _omitted, ...safeUser } = u;
      return safeUser;
    });

    const data: Record<string, unknown[]> = {
      hospitals: scope(db.hospitals),
      branches: scope(db.branches),
      departments: scope(db.departments),
      beds: scope(db.beds),
      users: safeUsers,
      patients: scope(db.patients),
      consents: scope(db.consents),
      appointments: scope(db.appointments),
      encounters: scope(db.encounters),
      prescriptions: scope(db.prescriptions),
      labWorkOrders: scope(db.labWorkOrders),
      billingDocuments: scope(db.billingDocuments),
      paymentRecords: scope(db.paymentRecords),
      insuranceClaims: scope(db.insuranceClaims),
      ipdAdmissions: scope(db.ipdAdmissions),
      erEncounters: scope(db.erEncounters),
      otBookings: scope(db.otBookings),
      radOrders: scope(db.radOrders),
      abdmCareContexts: scope(db.abdmCareContexts),
      dpdpRequests: scope(db.dpdpRequests),
      dpdpBreachLogs: scope(db.dpdpBreachLogs),
      auditEvents: scope(db.auditEvents),
    };

    const collectionCounts: Record<string, number> = {};
    for (const [k, arr] of Object.entries(data)) {
      collectionCounts[k] = arr.length;
    }

    const csvRows: { dataset: string; recordId: string; primaryRef: string; createdAt: string; summary: string }[] = [];
    for (const [dataset, rows] of Object.entries(data)) {
      for (const raw of rows as Array<Record<string, unknown>>) {
        csvRows.push({
          dataset,
          recordId: String(raw.id ?? ''),
          primaryRef: String(
            raw.uhid ?? raw.billNumber ?? raw.rxNumber ?? raw.accessionNumber ?? raw.requestNumber ?? raw.code ?? raw.email ?? ''
          ),
          createdAt: String(raw.createdAt ?? raw.timestamp ?? ''),
          summary: String(raw.fullName ?? raw.name ?? raw.summary ?? raw.title ?? raw.status ?? ''),
        });
      }
    }

    const pkg: TenantFullExportPackage = {
      exportedAt: nowISO(),
      exportedBy: session.userName,
      tenantId: tid,
      tenantName: tenant?.name ?? tid,
      schemaVersion: db.schemaVersion,
      disclaimer: 'Tenant-scoped export (strict tenant isolation enforced; credentials omitted).',
      collectionCounts,
      data,
    };

    recordAudit(db, session, {
      action: 'export',
      resource: 'compliance_hardening',
      recordId: tid,
      summary: `Exported full tenant data package (${csvRows.length} total records across ${Object.keys(data).length} datasets)`,
    });
    persistDb(db);
    return { pkg, csvRows };
  },
};
