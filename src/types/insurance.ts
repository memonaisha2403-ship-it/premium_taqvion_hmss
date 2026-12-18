import type { BaseEntity, MoneyPaise } from './common';

export type ClaimStatus =
  | 'pre_auth_requested'
  | 'pre_auth_approved'
  | 'query'
  | 'denied'
  | 'claim_prepared'
  | 'submitted'
  | 'claim_approved'
  | 'rejected'
  | 'settled';

export interface PayerTpaMaster extends BaseEntity {
  code: string;
  name: string;
  payerType: 'tpa' | 'insurer' | 'corporate' | 'pmjay_unverified' | 'state_scheme_unverified';
  isUnverifiedScheme: boolean;
  irdaiRegNo?: string;
  contactEmail: string;
  tollFree: string;
  tatPreAuthHours: number;
  tatSettlementDays: number;
  requiredChecklistItems: string[];
  isActive: boolean;
}

export interface InsurancePolicy extends BaseEntity {
  patientId: string;
  patientName: string;
  patientUhid: string;
  payerId: string;
  payerName: string;
  policyNumber: string;
  memberIdCard: string;
  sumInsuredPaise: MoneyPaise;
  balanceAvailablePaise: MoneyPaise;
  validFrom: string;
  validTo: string;
  eligibilityStatus: 'pending' | 'verified_eligible' | 'ineligible';
  eligibilityCheckedAt?: string;
  eligibilityRemarks?: string;
}

export interface ClaimChecklistItem {
  id: string;
  label: string;
  mandatory: boolean;
  uploaded: boolean;
  documentRef?: string;
  uploadedAt?: string;
}

export interface ClaimEnhancement {
  id: string;
  requestedAt: string;
  requestedAmountPaise: MoneyPaise;
  clinicalJustification: string;
  status: 'requested' | 'approved' | 'denied';
  approvedAmountPaise?: MoneyPaise;
}

export interface InsuranceClaim extends BaseEntity {
  hospitalId: string;
  branchId: string;
  claimNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  policyId: string;
  payerId: string;
  payerName: string;
  policyNumber: string;
  billId?: string;
  billNumber?: string;
  packageId?: string;
  packageName?: string;
  clinicalSummaryForClaim: string;
  estimatedAmountPaise: MoneyPaise;
  preAuthApprovedPaise: MoneyPaise;
  claimedAmountPaise: MoneyPaise;
  approvedAmountPaise: MoneyPaise;
  settledAmountPaise: MoneyPaise;
  deductionDisallowedPaise: MoneyPaise;
  tdsPaise: MoneyPaise;
  status: ClaimStatus;
  checklist: ClaimChecklistItem[];
  completenessScore: number; // 0-100
  enhancements: ClaimEnhancement[];
  queryNotes?: string;
  rejectionReasonCode?:
    | 'insufficient_documents'
    | 'non_payable_consumables'
    | 'pre_existing_exclusion'
    | 'excess_stay_unjustified'
    | 'tariff_mismatch'
    | 'late_submission';
  rejectionRemarks?: string;
  preAuthRequestedAt?: string;
  preAuthApprovedAt?: string;
  submittedAt?: string;
  settledAt?: string;
  settlementUtr?: string;
  reconciledToBill: boolean;
}
