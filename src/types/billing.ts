import type { BaseEntity, MoneyPaise } from './common';
import type { PriceListType } from './catalog';

export type BillSeriesType = 'opd' | 'pharmacy' | 'lab' | 'ipd_interim' | 'ipd_final';

export type BillingDocStatus = 'issued' | 'partially_paid' | 'paid' | 'cancelled_by_credit_note';

export type PaymentMode = 'cash' | 'upi' | 'card' | 'cheque' | 'deposit_adjustment';

export type DiscountReasonCode =
  | 'senior_citizen'
  | 'staff_welfare'
  | 'financial_hardship'
  | 'management_courtesy'
  | 'package_adjustment';

export interface BillingDocumentLine {
  id: string;
  chargeId?: string;
  sourceRef?: string;
  serviceId: string;
  serviceName: string;
  category: string;
  doctorId?: string;
  doctorName?: string;
  quantity: number;
  unitPricePaise: MoneyPaise;
  discountPaise: MoneyPaise;
  gstPercent: number;
  taxablePaise: MoneyPaise;
  gstPaise: MoneyPaise;
  lineTotalPaise: MoneyPaise;
  packageIncluded?: boolean;
}

export interface BillingDocument extends BaseEntity {
  hospitalId: string;
  branchId: string;
  billNumber: string;
  seriesType: BillSeriesType;
  patientId: string;
  patientName: string;
  patientUhid: string;
  payerClass: PriceListType;
  packageId?: string;
  packageName?: string;
  billedAt: string;
  dueDate: string;
  status: BillingDocStatus;
  lines: BillingDocumentLine[];
  grossPaise: MoneyPaise;
  discountPaise: MoneyPaise;
  discountReasonCode?: DiscountReasonCode;
  discountReasonNote?: string;
  discountApprovedBy?: string;
  discountApprovedByName?: string;
  taxablePaise: MoneyPaise;
  gstPaise: MoneyPaise;
  netPayablePaise: MoneyPaise;
  paidPaise: MoneyPaise;
  refundedPaise: MoneyPaise;
  creditNoteId?: string;
  creditNoteNumber?: string;
  balanceDuePaise: MoneyPaise;
  tpaReceivablePaise: MoneyPaise;
  claimId?: string;
}

export interface PaymentSplitLine {
  mode: PaymentMode;
  amountPaise: MoneyPaise;
  referenceNumber?: string;
}

export interface PaymentRecord extends BaseEntity {
  hospitalId: string;
  branchId: string;
  receiptNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  billId?: string;
  billNumber?: string;
  kind: 'bill_payment' | 'advance_deposit';
  splits: PaymentSplitLine[];
  totalAmountPaise: MoneyPaise;
  collectedBy: string;
  collectedByName: string;
  collectedAt: string;
  cashierClosingId?: string;
  notes?: string;
}

export interface DepositAdvance extends BaseEntity {
  hospitalId: string;
  branchId: string;
  receiptNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  originalAmountPaise: MoneyPaise;
  balanceRemainingPaise: MoneyPaise;
  mode: Exclude<PaymentMode, 'deposit_adjustment'>;
  referenceNumber?: string;
  collectedByName: string;
  collectedAt: string;
}

export interface CreditNote extends BaseEntity {
  hospitalId: string;
  branchId: string;
  creditNoteNumber: string;
  billId: string;
  billNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  amountPaise: MoneyPaise;
  reason: string;
  issuedBy: string;
  issuedByName: string;
  issuedAt: string;
}

export interface DiscountRequest extends BaseEntity {
  hospitalId: string;
  branchId: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  grossPaise: MoneyPaise;
  requestedDiscountPaise: MoneyPaise;
  discountPercent: number;
  reasonCode: DiscountReasonCode;
  reasonNote: string;
  status: 'pending_approval' | 'approved' | 'rejected';
  requestedBy: string;
  requestedByName: string;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
  appliedToBillId?: string;
}

export interface RefundRequest extends BaseEntity {
  hospitalId: string;
  branchId: string;
  refundNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  billId?: string;
  billNumber?: string;
  amountPaise: MoneyPaise;
  mode: Exclude<PaymentMode, 'deposit_adjustment'>;
  reason: string;
  status: 'pending_approval' | 'approved' | 'rejected';
  requestedBy: string;
  requestedByName: string;
  requestedAt: string;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
  rejectionReason?: string;
}

export interface PackageMaster extends BaseEntity {
  hospitalId: string;
  code: string;
  name: string;
  schemeType: 'hospital_package' | 'pmjay_unverified' | 'state_scheme_unverified';
  isUnverifiedPlaceholder: boolean;
  disclaimerNote?: string;
  packagePricePaise: MoneyPaise;
  gstPercent: number;
  stayDaysIncluded: number;
  inclusions: string[];
  exclusions: string[];
  isActive: boolean;
}

export interface CashierClosing extends BaseEntity {
  hospitalId: string;
  branchId: string;
  closingNumber: string;
  closingDate: string;
  cashierId: string;
  cashierName: string;
  expectedCashPaise: MoneyPaise;
  countedCashPaise: MoneyPaise;
  variancePaise: MoneyPaise;
  upiTotalPaise: MoneyPaise;
  cardTotalPaise: MoneyPaise;
  chequeTotalPaise: MoneyPaise;
  refundsCashPaise: MoneyPaise;
  receiptCount: number;
  varianceNote?: string;
  status: 'submitted' | 'approved_locked' | 'rejected';
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
}

export interface IpdStayRecord extends BaseEntity {
  hospitalId: string;
  branchId: string;
  ipdNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  doctorId: string;
  doctorName: string;
  wardName: string;
  bedCode: string;
  dailyBedRatePaise: MoneyPaise;
  admissionDate: string;
  expectedLosDays: number;
  administeredDrugs: {
    drugName: string;
    qtyAdministered: number;
    sourceRef: string;
    unitPricePaise: MoneyPaise;
  }[];
  performedProcedures: {
    procedureName: string;
    requiredConsumables: { name: string; qty: number; sourceRef: string; unitPricePaise: MoneyPaise }[];
  }[];
  orderedInvestigations: {
    testName: string;
    sourceRef: string;
    unitPricePaise: MoneyPaise;
  }[];
  status: 'admitted' | 'ready_for_discharge' | 'discharged';
}

export interface PreDischargeLeakItem {
  category: 'bed_days' | 'drugs_administered' | 'procedure_consumables' | 'investigations';
  title: string;
  expectedDetail: string;
  billedDetail: string;
  estimatedLeakPaise: MoneyPaise;
  suggestedSourceRef: string;
  suggestedServiceName: string;
  suggestedQty: number;
  suggestedUnitPricePaise: MoneyPaise;
}

export interface PreDischargeAuditResult {
  stayId: string;
  ipdNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  losDays: number;
  billedBedDays: number;
  leaks: PreDischargeLeakItem[];
  totalEstimatedLeakPaise: MoneyPaise;
  clean: boolean;
}

export type PaymentSubmissionStatus =
  | 'pending'
  | 'payment_initiated'
  | 'awaiting_verification'
  | 'verified'
  | 'paid'
  | 'partially_paid'
  | 'failed'
  | 'rejected'
  | 'refunded'
  | 'cancelled';

export interface HospitalPaymentQrAuditEntry {
  id: string;
  action: 'uploaded' | 'replaced' | 'updated' | 'activated' | 'deactivated' | 'removed';
  actorId: string;
  actorName: string;
  actorRole: string;
  timestamp: string;
  summary: string;
}

export interface HospitalPaymentQrConfig {
  hospitalId: string;
  tenantId: string;
  active: boolean;
  displayName: string;
  accountHolderName: string;
  upiId?: string;
  qrImageDataUrl?: string;
  instructions: string;
  acceptedMethods: string[];
  verificationContact?: string;
  merchantNote?: string;
  updatedAt?: string;
  updatedByName?: string;
  auditHistory?: HospitalPaymentQrAuditEntry[];
}

export interface PaymentQrSubmission {
  id: string;
  tenantId: string;
  hospitalId: string;
  branchId: string;
  targetType: 'bill' | 'teleconsult';
  billId?: string;
  billNumber?: string;
  teleconsultId?: string;
  appointmentId?: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  serviceDescription: string;
  amountPaise: MoneyPaise;
  utrReference: string;
  payerUpiId?: string;
  payerNote?: string;
  proofImageDataUrl?: string;
  status: PaymentSubmissionStatus;
  submittedBy: string;
  submittedByName: string;
  submittedByRole: string;
  submittedAt: string;
  verifiedBy?: string;
  verifiedByName?: string;
  verifiedAt?: string;
  rejectionReason?: string;
  receiptNumber?: string;
  paymentRecordId?: string;
}

