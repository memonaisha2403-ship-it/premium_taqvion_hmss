import type { BaseEntity } from './common';

export type PatientQrCardStatus = 'active' | 'revoked';

/**
 * Opaque QR reference record for TAQVION Smart Patient ID.
 * SECURITY: The QR payload contains ONLY the random opaque `token` —
 * NEVER patient name, UHID, mobile, Aadhaar, diagnosis, or any clinical data.
 */
export interface PatientQrCard extends BaseEntity {
  hospitalId: string;
  branchId: string;
  patientId: string;
  /** Random opaque token rendered into the QR code (e.g. TQID-...) */
  token: string;
  status: PatientQrCardStatus;
  issuedAt: string;
  issuedByName: string;
  revokedAt: string | null;
  revokedByName?: string;
  revokedReason?: string;
  cardVersion: number;
}

export type PatientQrScanOutcome =
  | 'authorized'
  | 'revoked'
  | 'not_found'
  | 'cross_tenant_blocked'
  | 'unauthorized_role';

export interface PatientQrScanLog extends BaseEntity {
  hospitalId: string;
  branchId: string;
  patientId: string | null;
  cardId: string | null;
  tokenPrefix: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  outcome: PatientQrScanOutcome;
  reason?: string;
  scannedAt: string;
}
