import type { BaseEntity } from './common';
import type { LanguageCode } from './auth';

export type SpecialtyCode =
  | 'general_medicine'
  | 'paediatrics'
  | 'obg'
  | 'orthopaedics'
  | 'ent'
  | 'ophthalmology'
  | 'dermatology'
  | 'cardiology'
  | 'dental';

export interface SpecialtyFieldDef {
  key: string;
  label: string;
  placeholder?: string;
}

export interface SpecialtyTemplate extends BaseEntity {
  specialtyCode: SpecialtyCode;
  specialtyName: string;
  chiefComplaintPrompt: string;
  historyChecklist: string[];
  examFields: SpecialtyFieldDef[];
  defaultPlanChecklist: string[];
  isActive: boolean;
}

export interface DocumentAddendum {
  id: string;
  addendumNumber: number;
  note: string;
  authoredBy: string;
  authoredByName: string;
  authoredAt: string;
  cosignedBy?: string;
  cosignedByName?: string;
  cosignedAt?: string;
}

export type ClinicalDocStatus = 'draft' | 'pending_cosign' | 'signed';

export interface EncounterDiagnosis {
  code: string;
  title: string;
  isPrimary: boolean;
}

export interface EncounterProcedure {
  code: string;
  name: string;
  notes?: string;
}

export interface Encounter extends BaseEntity {
  hospitalId: string;
  branchId: string;
  appointmentId: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  doctorId: string;
  doctorName: string;
  specialtyCode: SpecialtyCode;
  visitDate: string;
  status: ClinicalDocStatus;
  subjective: string;
  historyOfPresentIllness: string;
  pastMedicalHistory: string;
  objective: string;
  examinationFindings: string;
  specialtyFields: Record<string, string>;
  assessment: string;
  plan: string;
  icd10Diagnoses: EncounterDiagnosis[];
  proceduresPerformed: EncounterProcedure[];
  followUpDate?: string;
  followUpInstructions?: string;
  aiDraftLogId?: string;
  aiDraftOriginalSnapshot?: string;
  aiDraftHumanEdited?: boolean;
  cosignRequestedToDoctorId?: string;
  cosignRequestedToDoctorName?: string;
  signedBy?: string;
  signedByName?: string;
  signedAt?: string;
  cosignedBy?: string;
  cosignedByName?: string;
  cosignedAt?: string;
  addenda: DocumentAddendum[];
}

export type AllergySeverity = 'mild' | 'moderate' | 'severe' | 'life_threatening';
export type AllergyCategory = 'drug' | 'food' | 'environment';

export interface AllergyRecord extends BaseEntity {
  patientId: string;
  category: AllergyCategory;
  substance: string;
  drugClass?: string;
  severity: AllergySeverity;
  reaction: string;
  status: 'active' | 'resolved';
  recordedByName: string;
}

export interface ProblemListItem extends BaseEntity {
  patientId: string;
  icd10Code?: string;
  title: string;
  status: 'active' | 'chronic' | 'resolved';
  onsetDate: string;
  notes?: string;
  recordedByName: string;
}

export interface VaccinationRecord extends BaseEntity {
  patientId: string;
  vaccineName: string;
  doseLabel: string;
  administeredDate: string;
  lotNumber?: string;
  site?: string;
  nextDueDate?: string;
  givenBy: string;
}

export interface HealthReading extends BaseEntity {
  patientId: string;
  recordedAt: string;
  readingDate: string;
  readingType: 'bp' | 'glucose' | 'weight_height';
  bpSystolic?: number;
  bpDiastolic?: number;
  fastingGlucoseMgDl?: number;
  ppGlucoseMgDl?: number;
  weightKg?: number;
  heightCm?: number;
  notes?: string;
  recordedByName: string;
}

export type ClinicalOrderType = 'lab' | 'imaging' | 'procedure' | 'referral';
export type OrderPriority = 'routine' | 'urgent' | 'stat';
export type ClinicalOrderStatus = 'ordered' | 'accepted' | 'in_progress' | 'completed' | 'cancelled';

export interface ClinicalOrder extends BaseEntity {
  hospitalId: string;
  branchId: string;
  orderNumber: string;
  encounterId: string;
  appointmentId?: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  orderedByDoctorId: string;
  orderedByDoctorName: string;
  orderType: ClinicalOrderType;
  serviceId?: string;
  serviceName: string;
  priority: OrderPriority;
  clinicalIndication: string;
  targetSpecialty?: string;
  referredToDoctor?: string;
  status: ClinicalOrderStatus;
  chargeId?: string;
  sourceRef: string;
  cancelledReason?: string;
}

export interface DrugCatalogItem {
  id: string;
  genericName: string;
  brandName: string;
  drugClass: string;
  allergyGroup: string;
  form: string;
  strength: string;
  defaultDose: string;
  defaultRoute: string;
  defaultFrequency: string;
}

export interface PrescriptionItem {
  id: string;
  drugId: string;
  genericName: string;
  brandName: string;
  drugClass: string;
  allergyGroup: string;
  dose: string;
  frequency: string;
  durationDays: number;
  route: string;
  timingInstruction: string;
  notes?: string;
}

export interface ClinicalDrugAlert {
  id: string;
  severity: 'high' | 'moderate';
  alertType: 'drug_allergy' | 'duplicate_therapy';
  drugName: string;
  title: string;
  detail: string;
}

export interface DrugAlertOverride {
  alertId: string;
  alertType: 'drug_allergy' | 'duplicate_therapy';
  drugName: string;
  reason: string;
  overriddenBy: string;
  overriddenByName: string;
  overriddenAt: string;
}

export interface Prescription extends BaseEntity {
  hospitalId: string;
  branchId: string;
  rxNumber: string;
  encounterId: string;
  appointmentId?: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  doctorId: string;
  doctorName: string;
  doctorQualification: string;
  status: ClinicalDocStatus;
  items: PrescriptionItem[];
  generalAdvice: string;
  followUpDate?: string;
  printLanguage: LanguageCode;
  alertOverrides: DrugAlertOverride[];
  verificationToken: string;
  signatureDigest?: string;
  cosignRequestedToDoctorId?: string;
  cosignRequestedToDoctorName?: string;
  signedBy?: string;
  signedByName?: string;
  signedAt?: string;
  cosignedBy?: string;
  cosignedByName?: string;
  cosignedAt?: string;
  addenda: DocumentAddendum[];
}

export interface PrescriptionTemplate extends BaseEntity {
  doctorId: string;
  name: string;
  specialtyCode: SpecialtyCode;
  isFavourite: boolean;
  items: Omit<PrescriptionItem, 'id'>[];
  generalAdvice: string;
}

export type CertificateDocType = 'medical_certificate' | 'referral_letter';

export interface ClinicalDocument extends BaseEntity {
  hospitalId: string;
  branchId: string;
  documentNumber: string;
  docType: CertificateDocType;
  encounterId: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  doctorId: string;
  doctorName: string;
  title: string;
  body: string;
  diagnosisSummary: string;
  leaveFrom?: string;
  leaveTo?: string;
  fitnessStatus?: 'fit' | 'unfit_for_duty' | 'light_duty';
  referredToFacility?: string;
  referredToSpecialty?: string;
  status: ClinicalDocStatus;
  cosignRequestedToDoctorId?: string;
  cosignRequestedToDoctorName?: string;
  signedBy?: string;
  signedByName?: string;
  signedAt?: string;
  cosignedBy?: string;
  cosignedByName?: string;
  cosignedAt?: string;
  addenda: DocumentAddendum[];
}

export interface LabDiagnosticResult extends BaseEntity {
  hospitalId: string;
  branchId: string;
  orderId?: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  doctorId: string;
  testName: string;
  category: 'lab' | 'imaging';
  resultSummary: string;
  referenceRange?: string;
  resultStatus: 'preliminary' | 'final';
  isCritical: boolean;
  reportedAt: string;
  reportedByName: string;
  acknowledgedBy?: string;
  acknowledgedByName?: string;
  acknowledgedAt?: string;
  acknowledgementNote?: string;
}

export interface Icd10Entry {
  code: string;
  title: string;
  chapter: string;
}
