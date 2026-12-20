import type { BaseEntity, MoneyPaise } from './common';
import type { PriceListType } from './catalog';

// 1. EMERGENCY (ER)
export type ErTriageLevel = 1 | 2 | 3 | 4 | 5; // 1=Resuscitation, 2=Emergent, 3=Urgent, 4=Less Urgent, 5=Non-Urgent
export type ErDisposition = 'discharge' | 'admit' | 'refer' | 'ot' | 'death';
export type ErStatus = 'waiting' | 'triaged' | 'in_bay' | 'disposed';

export interface ErEncounter extends BaseEntity {
  hospitalId: string;
  branchId: string;
  erNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  isUnknownPatient: boolean;
  mergedIntoPatientId?: string;
  triageLevel: ErTriageLevel;
  triageNote: string;
  chiefComplaint: string;
  bayCode: string; // ER-BAY-01 .. ER-BAY-04
  attendingDoctorId?: string;
  attendingDoctorName?: string;
  bpSystolic?: number;
  bpDiastolic?: number;
  pulse?: number;
  spo2?: number;
  tempCelsius?: number;
  isMlc: boolean;
  mlcNumber?: string;
  policeStation?: string;
  broughtBy?: string;
  quickOrders: { id: string; name: string; chargeId?: string; orderedAt: string }[];
  status: ErStatus;
  arrivedAt: string;
  triagedAt?: string;
  disposition?: ErDisposition;
  dispositionNote?: string;
  disposedAt?: string;
  linkedAdmissionId?: string;
  linkedOtBookingId?: string;
}

// 2. ICU FLOWSHEET & NEWS2
export type News2RiskLevel = 'low' | 'low_medium' | 'medium' | 'high';
export type AvpuLevel = 'A' | 'C' | 'V' | 'P' | 'U';

export interface News2Input {
  respirationRate: number;
  spo2: number;
  isHypercapnicScale2: boolean;
  onSupplementalO2: boolean;
  tempCelsius: number;
  systolicBp: number;
  heartRate: number;
  consciousness: AvpuLevel;
}

export interface News2Result {
  totalScore: number;
  riskLevel: News2RiskLevel;
  hasExtremeSingleParam: boolean;
  componentScores: {
    respirationRate: number;
    spo2: number;
    airOrO2: number;
    systolicBp: number;
    heartRate: number;
    consciousness: number;
    temperature: number;
  };
  escalationGuidance: string;
}

export interface IcuFlowsheetEntry extends BaseEntity {
  admissionId: string;
  patientId: string;
  patientName: string;
  bedCode: string;
  recordedAt: string;
  recordedByName: string;
  news2Input: News2Input;
  news2Result: News2Result;
  // Ventilator log
  ventMode?: 'None (Spontaneous)' | 'VC-CMV' | 'PC-SIMV' | 'PSV' | 'HFNC' | 'NIV-BiPAP';
  fio2Percent?: number;
  peepCmH2o?: number;
  setRr?: number;
  tidalVolumeMl?: number;
  // Infusion log
  infusionDrug?: string;
  infusionRateMlHr?: number;
  infusionDoseLabel?: string;
  notes?: string;
}

export interface News2EscalationAlert extends BaseEntity {
  admissionId: string;
  patientId: string;
  patientName: string;
  bedCode: string;
  flowsheetEntryId: string;
  news2Score: number;
  riskLevel: News2RiskLevel;
  hasExtremeSingleParam: boolean;
  escalationTarget: string;
  triggeredAt: string;
  status: 'active' | 'acknowledged' | 'resolved';
  acknowledgedBy?: string;
  acknowledgedByName?: string;
  acknowledgedAt?: string;
  acknowledgementNote?: string;
}

// 3. OPERATION THEATRE (OT)
export type OtBookingStatus =
  | 'requested'
  | 'approved'
  | 'pre_op_ready'
  | 'in_theatre'
  | 'recovery'
  | 'completed'
  | 'cancelled'
  | 'postponed';

export type OtRoomType =
  | 'General'
  | 'Modular'
  | 'Emergency'
  | 'Cardiac'
  | 'Orthopedic'
  | 'Neuro'
  | 'Obstetric'
  | 'Other';

export type OtRoomStatus = 'available' | 'occupied' | 'maintenance' | 'inactive';

export interface OtRoom {
  id: string;
  tenantId?: string;
  branchId: string;
  name: string;
  code: string;
  specialty: string;
  department?: string;
  floor?: string;
  capacity?: number;
  otType?: OtRoomType;
  equipmentAvailable?: string[];
  assignedStaff?: string;
  status?: OtRoomStatus;
  isActive?: boolean;
  notes?: string;
  isEmergencyDedicated: boolean;
}

export interface OtConsumableLine {
  storeItemId: string;
  itemName: string;
  quantity: number;
  unitPricePaise: MoneyPaise;
  isImplant: boolean;
  serialOrLotNumber?: string;
}

export interface OtBooking extends BaseEntity {
  hospitalId: string;
  branchId: string;
  otNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  payerClass: PriceListType;
  admissionId?: string;
  erEncounterId?: string;
  procedureName: string;
  specialty: string;
  otRoomId: string;
  otRoomName: string;
  scheduledDate: string; // YYYY-MM-DD
  startTime: string;     // HH:mm
  endTime: string;       // HH:mm
  isEmergency: boolean;
  priority?: 'routine' | 'urgent' | 'emergency';
  preOpInstructions?: string;
  surgeonId: string;
  surgeonName: string;
  anaesthetistId: string;
  anaesthetistName: string;
  nurseIds: string[];
  nurseNames: string[];
  equipmentTags: string[];
  status: OtBookingStatus;
  consentVerified: boolean;
  preOpChecklist: {
    fastingConfirmed: boolean;
    siteMarked: boolean;
    investigationsReviewed: boolean;
    bloodReserved: boolean;
  };
  whoChecklist: {
    signInDone: boolean;
    signInByName?: string;
    signInAt?: string;
    timeOutDone: boolean;
    timeOutByName?: string;
    timeOutAt?: string;
    signOutDone: boolean;
    signOutByName?: string;
    signOutAt?: string;
  };
  anaesthesiaRecord?: {
    anaesthesiaType: 'GA' | 'Spinal' | 'Epidural' | 'Regional Block' | 'MAC / Sedation';
    asaGrade: 'I' | 'II' | 'III' | 'IV' | 'V';
    agentsUsed: string;
    intraOpNotes: string;
  };
  operationNote?: string;
  swabInstrumentCount: {
    swabsInitial: number;
    swabsFinal: number;
    instrumentsMatched: boolean;
    verifiedByName?: string;
  };
  consumablesUsed: OtConsumableLine[];
  consumablesPosted: boolean;
  consumablesChargeIds: string[];
  postOpOrders?: string;
  cancelOrPostponeReason?: string;
}

// 4. RADIOLOGY
export type RadModality = 'X-Ray' | 'CT' | 'MRI' | 'USG' | 'Mammography';
export type RadOrderStatus = 'ordered' | 'scheduled' | 'in_progress' | 'preliminary' | 'final' | 'cancelled';

export interface RadReportTemplate {
  id: string;
  modality: RadModality;
  title: string;
  defaultFindings: string;
  defaultImpression: string;
}

export interface RadReportVersion {
  versionNumber: number;
  stage: 'preliminary' | 'final' | 'addendum';
  findings: string;
  impression: string;
  authoredById: string;
  authoredByName: string;
  authoredAt: string;
  signedById?: string;
  signedByName?: string;
  signedAt?: string;
}

export interface RadOrder extends BaseEntity {
  hospitalId: string;
  branchId: string;
  accessionNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  payerClass: PriceListType;
  orderedByDoctorId: string;
  orderedByDoctorName: string;
  modality: RadModality;
  studyName: string;
  priority: 'routine' | 'urgent' | 'stat';
  clinicalIndication: string;
  status: RadOrderStatus;
  scheduledAt?: string;
  roomOrMachine?: string;
  orderedAt: string;
  finalizedAt?: string;
  tatMinutes?: number;
  criticalFinding: boolean;
  criticalReadBackNote?: string;
  criticalAcknowledgedByName?: string;
  criticalAcknowledgedAt?: string;
  chargeId?: string;
  dicomViewerPlaceholderUrl: string;
  pacsIntegrationNote: string;
  reportVersions: RadReportVersion[];
}
