export type HospitalPaymentMethod =
  | 'upi_qr'
  | 'cash'
  | 'bank_transfer'
  | 'card'
  | 'online_gateway';

export interface HospitalPaymentSettings {
  hospitalId: string;
  tenantId: string;
  qrEnabled: boolean;
  qrImageDataUrl?: string;
  displayName: string;
  upiId?: string;
  instructions?: string;
  enabledMethods: HospitalPaymentMethod[];
  updatedAt?: string;
  updatedBy?: string;
  updatedByName?: string;
}

export interface PatientPaymentQrPublic {
  hospitalId: string;
  hospitalName: string;
  contactPhone?: string;
  qrEnabled: boolean;
  qrImageDataUrl?: string;
  displayName: string;
  upiId?: string;
  instructions?: string;
  enabledMethods: HospitalPaymentMethod[];
}

export type ManualPaymentSubmissionStatus =
  | 'pending_verification'
  | 'verified'
  | 'rejected';

export interface ManualPaymentSubmission {
  id: string;
  tenantId: string;
  hospitalId: string;
  branchId?: string;
  billId: string;
  billNumber: string;
  patientId: string;
  patientName: string;
  patientUhid?: string;
  amountPaise: number;
  paymentMethod: 'upi_qr' | 'bank_transfer';
  utrReference: string;
  proofNote?: string;
  status: ManualPaymentSubmissionStatus;
  submittedByUserId: string;
  submittedByName: string;
  submittedAt: string;
  reviewedByUserId?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  reviewNote?: string;
  receiptNumber?: string;
}
