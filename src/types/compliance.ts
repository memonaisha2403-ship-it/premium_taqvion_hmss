import type { BaseEntity } from './common';
import type { LanguageCode } from './auth';

export interface AbdmCareContext extends BaseEntity {
  hospitalId: string;
  branchId: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  abhaNumber?: string;
  abhaAddress?: string;
  careContextReference: string;
  displayTitle: string;
  encounterOrEpisodeId?: string;
  linkedStatus: 'draft' | 'sandbox_pending' | 'linked_mock';
  /** Marked UNVERIFIED until ABDM HIP/HIE-CM sandbox onboarding completes */
  hipEndpointMarker: string;
  isUnverified: true;
  linkedAt: string;
}

export interface AbdmConsentArtefact extends BaseEntity {
  patientId: string;
  patientName: string;
  patientUhid: string;
  artefactId: string;
  hiecmHandle: string;
  purposeCode: 'CAREMGT' | 'BTG' | 'PUBHLTH' | 'HPAYMT';
  purposeLabel: string;
  hiTypes: ('DiagnosticReport' | 'Prescription' | 'OPConsultation' | 'DischargeSummary' | 'ImmunizationRecord')[];
  status: 'requested' | 'granted' | 'revoked' | 'expired';
  dateRangeFrom: string;
  dateRangeTo: string;
  expiryAt: string;
  /** Marked UNVERIFIED because live HIE-CM cryptographic verification is not integrated */
  verificationNote: string;
  isUnverified: true;
}

export interface FhirR4Resource {
  resourceType: string;
  id: string;
  [key: string]: unknown;
}

export interface FhirR4BundleEntry {
  fullUrl: string;
  resource: FhirR4Resource;
}

export interface FhirR4Bundle {
  resourceType: 'Bundle';
  id: string;
  meta: {
    lastUpdated: string;
    profile?: string[];
  };
  type: 'collection';
  timestamp: string;
  total: number;
  entry: FhirR4BundleEntry[];
}

export interface FhirValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  resourceCounts: Record<string, number>;
}

export interface DpdpNotice {
  id: string;
  purposeCode: 'clinical_care' | 'diagnostics_pharmacy' | 'billing_tpa' | 'telemedicine' | 'guardian_minor';
  version: string;
  title: Record<LanguageCode, string>;
  purposeSummary: Record<LanguageCode, string>;
  dataCategories: Record<LanguageCode, string[]>;
  retentionSummary: Record<LanguageCode, string>;
  rightsSummary: Record<LanguageCode, string>;
  grievanceOfficerLine: Record<LanguageCode, string>;
  isUnverifiedNote: string;
}

export type DpdpRequestType = 'access' | 'correction' | 'erasure';
export type DpdpRequestStatus =
  | 'submitted'
  | 'under_review'
  | 'fulfilled'
  | 'blocked_legal_retention'
  | 'rejected';

export interface DpdpLegalRetentionHold {
  category: string;
  reason: string;
  retainUntil: string;
  sourceRecordIds: string[];
}

export interface DpdpPrincipalRequest extends BaseEntity {
  hospitalId: string;
  branchId: string;
  requestNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  isMinor: boolean;
  guardianName?: string;
  guardianVerified: boolean;
  requestType: DpdpRequestType;
  details: string;
  correctionField?: 'mobile' | 'city' | 'addressLine1' | 'emergencyContactName';
  correctionNewValue?: string;
  status: DpdpRequestStatus;
  retentionHolds: DpdpLegalRetentionHold[];
  resolutionNotes?: string;
  resolvedBy?: string;
  resolvedByName?: string;
  resolvedAt?: string;
}

export type BreachSeverity = 'low' | 'medium' | 'high' | 'critical';
export type BreachStatus = 'detected' | 'contained' | 'notified_internal' | 'closed';

export interface DpdpBreachRecord extends BaseEntity {
  hospitalId: string;
  branchId: string;
  incidentNumber: string;
  title: string;
  discoveredAt: string;
  category: 'unauthorized_access' | 'misdirected_print_or_message' | 'device_loss' | 'configuration_exposure' | 'other';
  severity: BreachSeverity;
  affectedPatientCount: number;
  dataCategoriesExposed: string[];
  rootCause: string;
  containmentActions: string;
  dpbReportingDeadlineNote: string;
  certInReportingNote: string;
  status: BreachStatus;
  reportedByName: string;
}

export interface DpdpRetentionRule extends BaseEntity {
  categoryCode: 'opd_records' | 'ipd_records' | 'mlc_medico_legal' | 'billing_gst' | 'paediatric_minor' | 'audit_logs';
  categoryLabel: string;
  retentionYears: number;
  minorRuleNote?: string;
  legalBasisNote: string;
  blocksErasureWhileActive: boolean;
  isUnverifiedStatutoryInterpretation: true;
}

export type OfflineOperationKind = 'opd_appointment' | 'opd_checkin' | 'billing_payment';
export type OfflineQueueStatus = 'queued' | 'synced' | 'conflict' | 'discarded';

export interface EncryptedOfflineEnvelope {
  algorithm: 'AES-GCM-256' | 'SHA256-CTR-FALLBACK';
  ivBase64: string;
  ciphertextBase64: string;
  integrityHmac: string;
  keyVersion: string;
}

export interface OfflineQueueItem extends BaseEntity {
  hospitalId: string;
  branchId: string;
  operationKind: OfflineOperationKind;
  idempotencyKey: string;
  targetRecordId?: string;
  expectedVersion?: number;
  summaryLabel: string;
  encryptedEnvelope: EncryptedOfflineEnvelope;
  status: OfflineQueueStatus;
  queuedAt: string;
  syncedAt?: string;
  resultRef?: string;
  conflictReason?: string;
  serverSnapshotSummary?: string;
  resolutionChoice?: 'keep_server' | 'apply_local' | 'discard';
  resolvedByName?: string;
  resolvedAt?: string;
}

export interface OfflineSyncSummary {
  processed: number;
  synced: number;
  skippedIdempotent: number;
  conflicts: number;
}

export interface TenantFullExportPackage {
  exportedAt: string;
  exportedBy: string;
  tenantId: string;
  tenantName: string;
  schemaVersion: number;
  disclaimer: string;
  collectionCounts: Record<string, number>;
  data: Record<string, unknown[]>;
}
