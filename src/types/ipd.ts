import type { BaseEntity, MoneyPaise } from './common';
import type { PriceListType } from './catalog';
import type { WardType } from './tenant';

export type IpdAdmissionStatus =
  | 'admitted'
  | 'under_treatment'
  | 'discharge_planned'
  | 'clearances_pending'
  | 'discharged';

export type DischargeType = 'routine' | 'lama' | 'referred' | 'absconded' | 'death';

export type ClearanceDepartment =
  | 'doctor_summary'
  | 'pharmacy_returns'
  | 'lab_dues'
  | 'billing_final'
  | 'nursing'
  | 'insurance_approval'
  | 'housekeeping';

export type ClearanceStatus = 'pending' | 'cleared' | 'overridden';

export type MarDoseOutcome = 'given' | 'withheld' | 'refused' | 'missed';

export interface IpdAdmission extends BaseEntity {
  hospitalId: string;
  branchId: string;
  ipdNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  sourceAppointmentId?: string;
  bedId: string;
  bedCode: string;
  wardName: string;
  wardType: WardType;
  admittingDoctorId: string;
  admittingDoctorName: string;
  departmentName: string;
  admissionDiagnosis: string;
  payerClass: PriceListType;
  depositAmountPaise: MoneyPaise;
  estimatedCostPaise: MoneyPaise;
  consentSigned: boolean;
  attendantName: string;
  attendantMobile: string;
  attendantRelation: string;
  isMlc: boolean;
  mlcNumber?: string;
  policeStation?: string;
  isInsurance: boolean;
  policyNumber?: string;
  tpaName?: string;
  vitalsFrequencyMinutes: number;
  status: IpdAdmissionStatus;
  admittedAt: string;
  dischargePlannedAt?: string;
  dischargedAt?: string;
  dischargeType?: DischargeType;
  accruedDates: string[];
}

export interface BedTransferRequest extends BaseEntity {
  hospitalId: string;
  branchId: string;
  admissionId: string;
  ipdNumber: string;
  patientName: string;
  fromBedId: string;
  fromBedCode: string;
  toBedId: string;
  toBedCode: string;
  toWardName: string;
  reason: string;
  status: 'pending_approval' | 'approved' | 'rejected';
  requestedBy: string;
  requestedByName: string;
  requestedAt: string;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
  decisionNote?: string;
}

export interface IpdRoundNote extends BaseEntity {
  admissionId: string;
  patientId: string;
  doctorId: string;
  doctorName: string;
  roundAt: string;
  progressNote: string;
  clinicalOrdersText: string;
  dietInstruction: string;
  planForDay: string;
}

export interface NursingCarePlan extends BaseEntity {
  admissionId: string;
  patientId: string;
  nursingDiagnosis: string;
  goal: string;
  interventions: string;
  frequencyMinutes: number;
  status: 'active' | 'resolved';
  authoredByName: string;
}

export interface IpdVitalIoEntry extends BaseEntity {
  admissionId: string;
  patientId: string;
  recordedAt: string;
  bpSystolic?: number;
  bpDiastolic?: number;
  pulse?: number;
  tempCelsius?: number;
  spo2?: number;
  respRate?: number;
  intakeOralMl: number;
  intakeIvMl: number;
  outputUrineMl: number;
  outputDrainMl: number;
  netFluidBalanceMl: number;
  notes?: string;
  recordedByName: string;
}

export interface IpdMarSchedule extends BaseEntity {
  admissionId: string;
  patientId: string;
  drugName: string;
  dose: string;
  route: string;
  frequencyLabel: string;
  scheduledTimes: string[]; // e.g. ["08:00", "14:00", "20:00"]
  isHighRisk: boolean;
  unitPricePaise: MoneyPaise;
  orderedByName: string;
  isActive: boolean;
}

export interface IpdMarAdminRecord extends BaseEntity {
  admissionId: string;
  scheduleId: string;
  patientId: string;
  drugName: string;
  dose: string;
  route: string;
  scheduledDate: string; // YYYY-MM-DD
  scheduledTime: string; // HH:mm
  doseKey: string; // `${scheduleId}:${scheduledDate}:${scheduledTime}` - strictly 1 record per dose
  outcome: MarDoseOutcome;
  reason?: string;
  isHighRisk: boolean;
  administeredById: string;
  administeredByName: string;
  doubleCheckedById?: string;
  doubleCheckedByName?: string;
  administeredAt: string;
  chargeId?: string;
}

export interface NursingRiskAssessment extends BaseEntity {
  admissionId: string;
  patientId: string;
  assessedAt: string;
  fallRiskScore: number; // Morse 0-125
  fallRiskBand: 'low' | 'moderate' | 'high';
  pressureInjuryScore: number; // Braden 6-23 (lower = higher risk)
  pressureInjuryBand: 'low' | 'moderate' | 'high';
  precautions: string;
  assessedByName: string;
}

export interface SbarHandover extends BaseEntity {
  admissionId: string;
  branchId: string;
  patientName: string;
  bedCode: string;
  shiftLabel: 'Morning' | 'Afternoon' | 'Night';
  situation: string;
  background: string;
  assessment: string;
  recommendation: string;
  handedOverBy: string;
  handedOverByName: string;
  handedOverAt: string;
  receivedBy?: string;
  receivedByName?: string;
  acknowledgedAt?: string;
}

export interface DischargeClearanceItem extends BaseEntity {
  admissionId: string;
  department: ClearanceDepartment;
  departmentLabel: string;
  ownerRoleCode: string;
  mandatory: boolean;
  status: ClearanceStatus;
  startedAt: string;
  clearedAt?: string;
  clearedBy?: string;
  clearedByName?: string;
  remarks?: string;
  overrideReason?: string;
  overriddenBy?: string;
  overriddenByName?: string;
}

export interface TakeHomeRxLine {
  drugName: string;
  dose: string;
  frequency: string;
  durationDays: number;
  instructions: string;
}

export interface DischargeSummaryDoc extends BaseEntity {
  hospitalId: string;
  branchId: string;
  admissionId: string;
  ipdNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  doctorId: string;
  doctorName: string;
  dischargeType: DischargeType;
  diagnosisSummary: string;
  hospitalCourse: string;
  proceduresDone: string;
  conditionAtDischarge: string;
  takeHomeRx: TakeHomeRxLine[];
  advice: string;
  followUpDate?: string;
  followUpBookedAppointmentId?: string;
  status: 'draft' | 'signed';
  signedBy?: string;
  signedByName?: string;
  signedAt?: string;
}
