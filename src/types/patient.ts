import type { BaseEntity } from './common';
import type { PriceListType } from './catalog';
import type { LanguageCode } from './auth';

export type Sex = 'M' | 'F' | 'O';
export type IdProofType = 'aadhaar' | 'pan' | 'passport' | 'driving_license' | 'voter_id';

export interface Patient extends BaseEntity {
  hospitalId: string;
  branchId: string;
  uhid: string;
  fullName: string;
  localName?: string;
  sex: Sex;
  dob: string;
  ageYears: number;
  isEstimatedAge?: boolean;
  mobile: string;
  alternateMobile?: string;
  email?: string;
  addressLine1?: string;
  city: string;
  state?: string;
  pinCode: string;
  idProofType?: IdProofType;
  idProofNumberMasked?: string;
  abhaNumber?: string;
  abhaAddress?: string;
  bloodGroup?: string;
  guardianName?: string;
  guardianRelation?: string;
  emergencyContactName?: string;
  emergencyContactMobile?: string;
  photoDataUrl?: string;
  allergies: string[];
  allergyStatus?: 'recorded' | 'no_known_allergies' | 'unverified';
  alerts: string[];
  payerClass: PriceListType;
  isRestrictedScope?: boolean;
  mergedIntoPatientId?: string | null;
}

export interface PatientIdentifier extends BaseEntity {
  patientId: string;
  identifierType: 'uhid' | 'abha_number' | 'abha_address' | 'id_proof';
  valueMasked: string;
}

export type ConsentType = 'treatment' | 'data_sharing' | 'communication';
export type ConsentStatus = 'active' | 'revoked';

export interface Consent extends BaseEntity {
  patientId: string;
  consentType: ConsentType;
  consentVersion: string;
  language: LanguageCode;
  status: ConsentStatus;
  grantedAt: string;
  revokedAt: string | null;
  revokedReason?: string;
  capturedBy: string;
}

export type MergeStatus = 'pending_approval' | 'merged' | 'rejected' | 'undone';

export interface PatientMergeRequest extends BaseEntity {
  hospitalId: string;
  sourcePatientId: string;
  sourcePatientName: string;
  sourceUhid: string;
  targetPatientId: string;
  targetPatientName: string;
  targetUhid: string;
  reason: string;
  requestedBy: string;
  requestedByName: string;
  requestedAt: string;
  status: MergeStatus;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
  undoneBy?: string;
  undoneAt?: string;
  undoReason?: string;
  undoDeadlineAt?: string;
  repointedRecordIds?: {
    consents: string[];
    appointments: string[];
    queueTokens: string[];
    vitals: string[];
    charges: string[];
    breakGlassEvents: string[];
  };
}

export type BreakGlassStatus = 'pending_review' | 'approved' | 'flagged';

export interface BreakGlassEvent extends BaseEntity {
  hospitalId: string;
  branchId: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  reason: string;
  accessedAt: string;
  status: BreakGlassStatus;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
}
