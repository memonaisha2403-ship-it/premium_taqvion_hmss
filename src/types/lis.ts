import type { BaseEntity, MoneyPaise } from './common';
import type { PriceListType } from './catalog';

export type LabCategory =
  | 'haematology'
  | 'biochemistry'
  | 'lipid_profile'
  | 'thyroid_profile'
  | 'cardiac_markers'
  | 'serology'
  | 'urine_analysis'
  | 'stool_examination'
  | 'microbiology'
  | 'electrolytes_abg'
  | 'hormones'
  | 'vitamins_nutrition'
  | 'coagulation'
  | 'pathology'
  | 'molecular_pcr'
  | 'profile';

export type LabSpecimenType =
  | 'EDTA Blood'
  | 'Serum (SST)'
  | 'Urine'
  | 'Whole Blood'
  | 'Swab'
  | 'Stool'
  | 'CSF';

export type LabSpecimenStatus =
  | 'ordered'
  | 'collected'
  | 'received'
  | 'in_process'
  | 'resulted'
  | 'verified'
  | 'validated'
  | 'released'
  | 'rejected_sample'
  | 'recollect';

export type ResultFlag =
  | 'normal'
  | 'low'
  | 'high'
  | 'critical_low'
  | 'critical_high'
  | 'abnormal';

export interface LabReferenceRange {
  sex: 'M' | 'F' | 'Any';
  minAgeYears: number;
  maxAgeYears: number;
  low?: number;
  high?: number;
  criticalLow?: number;
  criticalHigh?: number;
  textReference?: string;
  label?: string;
  source?: string;
  effectiveDate?: string;
  approvedBy?: string;
}

export type LabParameterDataType =
  | 'numeric'
  | 'text'
  | 'dropdown'
  | 'boolean'
  | 'qualitative'
  | 'calculated';

export interface LabParameterDef {
  id: string;
  code: string;
  name: string;
  displayName?: string;
  unit: string;
  dataType: LabParameterDataType;
  decimalPrecision?: number;
  dropdownOptions?: string[];
  formula?: string;
  interpretationNote?: string;
  displayOrder?: number;
  isActive?: boolean;
  ranges: LabReferenceRange[];
}

export interface LabTestCatalogItem extends BaseEntity {
  code: string;
  name: string;
  shortName?: string;
  category: LabCategory;
  department?: string;
  isProfile: boolean;
  panelTestIds?: string[];
  specimenType: LabSpecimenType;
  containerColor: string;
  sampleVolume?: string;
  collectionInstructions?: string;
  patientPreparation?: string;
  processingMethod?: string;
  analyzer?: string;
  methodology?: string;
  reportFormat?: string;
  loincCode?: string;
  clinicalNotes?: string;
  tatMinutes: number;
  isOutsourced: boolean;
  outsourcedLabName?: string;
  serviceId?: string;
  cashPricePaise: MoneyPaise;
  parameters: LabParameterDef[];
  isActive: boolean;
}

export interface LabResultParameterValue {
  parameterId: string;
  code: string;
  name: string;
  unit: string;
  valueText: string;
  valueNumeric?: number;
  refRangeLabel: string;
  flag: ResultFlag;
}

export interface LabWorkOrder extends BaseEntity {
  hospitalId: string;
  branchId: string;
  accessionNumber: string;
  barcodeValue: string;
  clinicalOrderId?: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  patientAgeYears: number;
  patientSex: 'M' | 'F' | 'O';
  payerClass: PriceListType;
  orderingDoctorId: string;
  orderingDoctorName: string;
  testId: string;
  testCode: string;
  testName: string;
  specimenType: LabSpecimenType;
  containerColor: string;
  tatMinutes: number;
  isOutsourced: boolean;
  outsourcedLabName?: string;
  priority: 'routine' | 'urgent' | 'stat';
  status: LabSpecimenStatus;
  collectedByName?: string;
  collectedAt?: string;
  receivedByName?: string;
  receivedAt?: string;
  rejectionReason?: string;
  recollectCount: number;
  resultValues: LabResultParameterValue[];
  interpretation?: string;
  enteredBy?: string;
  enteredByName?: string;
  enteredAt?: string;
  verifiedBy?: string;
  verifiedByName?: string;
  verifiedAt?: string;
  validatedBy?: string;
  validatedByName?: string;
  validatedAt?: string;
  releasedAt?: string;
  releasedBy?: string;
  releasedByName?: string;
  hasCriticalValue: boolean;
  criticalDetectedAt?: string;
  criticalReadBackBy?: string;
  criticalReadBackPerson?: string;
  criticalReadBackAt?: string;
  criticalReadBackNote?: string;
  chargeId?: string;
  sourceRef: string;
}

export type LabReportVersionStatus = 'released' | 'pending_correction_approval' | 'superseded';

export interface LabReportVersion extends BaseEntity {
  hospitalId: string;
  branchId: string;
  labWorkOrderId: string;
  accessionNumber: string;
  barcodeValue?: string;
  reportNumber: string;
  versionNumber: number;
  status: LabReportVersionStatus;
  workOrderStatus?: LabSpecimenStatus;
  isDraftPreview?: boolean;
  isOutsourced?: boolean;
  outsourcedLabName?: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  patientAgeYears: number;
  patientSex: 'M' | 'F' | 'O';
  orderingDoctorId: string;
  orderingDoctorName: string;
  testName: string;
  specimenType: LabSpecimenType;
  collectedAt?: string;
  enteredAt?: string;
  verifiedAt?: string;
  validatedAt?: string;
  resultValues: LabResultParameterValue[];
  interpretation: string;
  hasCriticalValue: boolean;
  verifiedByName: string;
  validatedByName: string;
  releasedAt: string;
  releasedBy?: string;
  releasedByName?: string;
  verificationToken: string;
  correctionReason?: string;
  supersededByVersion?: number;
  supersededAt?: string;
  requestedBy?: string;
  requestedByName?: string;
  approvedBy?: string;
  approvedByName?: string;
}

export interface LabQcEntry extends BaseEntity {
  hospitalId: string;
  branchId: string;
  testId: string;
  parameterCode: string;
  parameterName: string;
  unit: string;
  controlLevel: 'Level 1 (Normal)' | 'Level 2 (High)';
  lotNumber: string;
  targetMean: number;
  targetSd: number;
  measuredValue: number;
  zScore: number;
  westgardStatus: 'in_control' | 'warning_1_2s' | 'reject_1_3s';
  measuredAt: string;
  performedByName: string;
}
