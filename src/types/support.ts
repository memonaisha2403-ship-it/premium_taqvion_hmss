import type { BaseEntity, MoneyPaise } from './common';

// 1. Blood Bank
export type BloodGroup = 'O+' | 'O-' | 'A+' | 'A-' | 'B+' | 'B-' | 'AB+' | 'AB-';
export type BloodComponentType =
  | 'Whole Blood'
  | 'PRBC'
  | 'FFP'
  | 'Platelet Concentrate'
  | 'Cryoprecipitate';

export type BloodUnitStatus =
  | 'collected'
  | 'tested'
  | 'available'
  | 'reserved'
  | 'issued'
  | 'transfused'
  | 'discarded';

export type ScreeningMarkerResult = 'pending' | 'non_reactive' | 'reactive';

export interface BloodDonor extends BaseEntity {
  hospitalId: string;
  branchId: string;
  donorCode: string;
  fullName: string;
  age: number;
  sex: 'M' | 'F' | 'O';
  bloodGroup: BloodGroup;
  mobile: string;
  lastDonationDate?: string;
  eligibilityStatus: 'eligible' | 'deferred';
  deferralReason?: string;
}

export interface BloodUnit extends BaseEntity {
  hospitalId: string;
  branchId: string;
  unitNumber: string;
  donorId: string;
  donorName: string;
  bloodGroup: BloodGroup;
  component: BloodComponentType;
  volumeMl: number;
  collectedAt: string;
  expiresAt: string;
  status: BloodUnitStatus;
  screening: {
    hiv: ScreeningMarkerResult;
    hbv: ScreeningMarkerResult;
    hcv: ScreeningMarkerResult;
    malaria: ScreeningMarkerResult;
    syphilis: ScreeningMarkerResult;
  };
  testedByName?: string;
  testedAt?: string;
  reservedForPatientId?: string;
  reservedForPatientName?: string;
  crossmatchId?: string;
  issuedToPatientId?: string;
  issuedToPatientName?: string;
  issuedToPatientUhid?: string;
  issuedAt?: string;
  issuedByName?: string;
  transfusedAt?: string;
  discardReason?: string;
  chargeId?: string;
}

export interface BloodCrossmatch extends BaseEntity {
  hospitalId: string;
  branchId: string;
  crossmatchNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  patientBloodGroup: BloodGroup;
  unitId: string;
  unitNumber: string;
  unitBloodGroup: BloodGroup;
  component: BloodComponentType;
  compatibility: 'compatible' | 'incompatible';
  testedById: string;
  testedByName: string;
  testedAt: string;
  validUntil: string;
  notes?: string;
}

export interface TransfusionReaction extends BaseEntity {
  hospitalId: string;
  branchId: string;
  unitId: string;
  unitNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  severity: 'mild' | 'moderate' | 'severe_hemolytic';
  symptoms: string;
  actionTaken: string;
  reportedByName: string;
  reportedAt: string;
}

// 2. CSSD
export type CssdSetStatus =
  | 'dirty'
  | 'sterilising'
  | 'sterile'
  | 'issued'
  | 'returned'
  | 'recalled';

export interface CssdInstrumentItem {
  name: string;
  qty: number;
}

export interface CssdSet extends BaseEntity {
  hospitalId: string;
  branchId: string;
  setCode: string;
  name: string;
  department: string;
  instruments: CssdInstrumentItem[];
  status: CssdSetStatus;
  currentCycleId?: string;
  currentBatchCode?: string;
  issuedToLocation?: string;
  issuedAt?: string;
  issuedByName?: string;
  returnedAt?: string;
  recallReason?: string;
}

export type CssdCycleStatus = 'running' | 'passed' | 'failed' | 'recalled';

export interface CssdCycle extends BaseEntity {
  hospitalId: string;
  branchId: string;
  cycleNumber: string;
  autoclaveId: string;
  batchCode: string;
  cycleDate: string;
  temperatureC: number;
  pressurePsi: number;
  holdingMinutes: number;
  chemicalIndicator: 'pass' | 'fail';
  biologicalIndicator: 'pass' | 'fail' | 'pending';
  status: CssdCycleStatus;
  setIds: string[];
  setCodes: string[];
  operatorName: string;
  recallReason?: string;
  recalledAt?: string;
}

// 3. Dietary
export type TherapeuticDietType =
  | 'Normal'
  | 'Diabetic'
  | 'Renal Low-K'
  | 'Cardiac Low-Salt'
  | 'Soft'
  | 'Liquid'
  | 'High-Protein'
  | 'NPO';

export type DietOrderStatus =
  | 'ordered'
  | 'ticket_generated'
  | 'preparing'
  | 'dispatched'
  | 'delivered'
  | 'cancelled';

export interface DietOrder extends BaseEntity {
  hospitalId: string;
  branchId: string;
  orderNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  admissionId?: string;
  wardBed: string;
  dietType: TherapeuticDietType;
  isNpo: boolean;
  mealSlot: 'Breakfast' | 'Lunch' | 'Evening Snack' | 'Dinner';
  mealItems: string[];
  calorieTarget?: number;
  specialInstructions?: string;
  status: DietOrderStatus;
  kitchenTicketNumber?: string;
  ticketGeneratedAt?: string;
  deliveredAt?: string;
  deliveredByName?: string;
  billableMeal: boolean;
  mealChargePaise: MoneyPaise;
  chargeId?: string;
}

// 4. Housekeeping & Facility
export type HkTaskKind =
  | 'bed_turnaround'
  | 'ward_cleaning'
  | 'ot_terminal_clean'
  | 'spill_sanitisation';

export type HkTaskStatus = 'pending' | 'in_progress' | 'completed' | 'verified';

export interface HkTask extends BaseEntity {
  hospitalId: string;
  branchId: string;
  taskNumber: string;
  taskKind: HkTaskKind;
  bedId?: string;
  bedCode?: string;
  wardName: string;
  priority: 'urgent' | 'routine';
  assignedToName: string;
  status: HkTaskStatus;
  slaMinutes: number;
  requestedAt: string;
  startedAt?: string;
  completedAt?: string;
  turnaroundMinutes?: number;
  notes?: string;
  admissionId?: string;
}

export interface LinenLog extends BaseEntity {
  hospitalId: string;
  branchId: string;
  logDate: string;
  wardName: string;
  itemName: string;
  dirtyQty: number;
  cleanIssuedQty: number;
  damagedQty: number;
  status: 'collected' | 'washing' | 'issued';
  handledByName: string;
}

export interface BmwLog extends BaseEntity {
  hospitalId: string;
  branchId: string;
  logDate: string;
  wardName: string;
  yellowKg: number;
  redKg: number;
  whiteKg: number;
  blueKg: number;
  manifestNumber: string;
  handedOverTo: string;
  status: 'logged' | 'dispatched';
}

export type FacilityTicketStatus = 'open' | 'assigned' | 'in_progress' | 'resolved';

export interface FacilityTicket extends BaseEntity {
  hospitalId: string;
  branchId: string;
  ticketNumber: string;
  location: string;
  category: 'Electrical' | 'Plumbing' | 'HVAC' | 'Civil' | 'Medical Gas Pipeline';
  description: string;
  priority: 'urgent' | 'routine';
  assignedToName?: string;
  status: FacilityTicketStatus;
  resolvedAt?: string;
  resolutionNotes?: string;
}

// 5. Biomedical Equipment
export type BiomedAssetStatus =
  | 'operational'
  | 'pm_due'
  | 'calibration_overdue'
  | 'under_repair'
  | 'condemned';

export interface BiomedAsset extends BaseEntity {
  hospitalId: string;
  branchId: string;
  assetCode: string;
  name: string;
  manufacturer: string;
  model: string;
  serialNumber: string;
  department: string;
  location: string;
  purchaseDate: string;
  warrantyUntil: string;
  amcVendor?: string;
  amcExpiry?: string;
  lastPmDate?: string;
  nextPmDate: string;
  lastCalibrationDate?: string;
  nextCalibrationDate: string;
  status: BiomedAssetStatus;
}

export interface BiomedServiceLog extends BaseEntity {
  hospitalId: string;
  branchId: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  kind: 'pm' | 'calibration';
  performedDate: string;
  performedBy: string;
  certificateNo: string;
  result: 'pass' | 'fail';
  nextDueDate: string;
  notes?: string;
}

export type BiomedBreakdownStatus = 'open' | 'in_repair' | 'resolved';

export interface BiomedBreakdown extends BaseEntity {
  hospitalId: string;
  branchId: string;
  ticketNumber: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  reportedByName: string;
  faultDescription: string;
  severity: 'critical' | 'major' | 'minor';
  status: BiomedBreakdownStatus;
  reportedAt: string;
  resolvedAt?: string;
  downtimeHours?: number;
  repairCostPaise: MoneyPaise;
  resolutionNotes?: string;
}

// 6. Ambulance
export type AmbulanceVehicleStatus = 'available' | 'dispatched' | 'maintenance';
export type AmbulanceTripStatus = 'booked' | 'dispatched' | 'on_scene' | 'completed' | 'cancelled';

export interface AmbulanceVehicle extends BaseEntity {
  hospitalId: string;
  branchId: string;
  vehicleNumber: string;
  vehicleType: 'ALS' | 'BLS' | 'Patient Transport';
  driverName: string;
  driverMobile: string;
  emtName: string;
  odometerKm: number;
  status: AmbulanceVehicleStatus;
}

export interface AmbulanceTrip extends BaseEntity {
  hospitalId: string;
  branchId: string;
  tripNumber: string;
  vehicleId: string;
  vehicleNumber: string;
  vehicleType: string;
  patientId?: string;
  patientName: string;
  patientUhid?: string;
  contactMobile: string;
  pickupLocation: string;
  dropLocation: string;
  tripKind: 'incoming_er' | 'interfacility_transfer' | 'discharge_drop';
  status: AmbulanceTripStatus;
  bookedAt: string;
  dispatchedAt?: string;
  completedAt?: string;
  startKm?: number;
  endKm?: number;
  distanceKm: number;
  baseFarePaise: MoneyPaise;
  perKmPaise: MoneyPaise;
  totalFarePaise: MoneyPaise;
  chargeId?: string;
  notes?: string;
}

// 7. Mortuary
export type MortuaryStatus = 'admitted' | 'tagged' | 'awaiting_clearance' | 'released';

export interface MortuaryRecord extends BaseEntity {
  hospitalId: string;
  branchId: string;
  mortuaryNumber: string;
  patientId?: string;
  deceasedName: string;
  patientUhid?: string;
  ageYears: number;
  sex: 'M' | 'F' | 'O';
  dateTimeOfDeath: string;
  causeOfDeath: string;
  isMlc: boolean;
  mlcPoliceStation?: string;
  chamberCode: string;
  tagNumber?: string;
  taggedByName?: string;
  taggedAt?: string;
  deathCertificateNo?: string;
  nocPoliceObtained: boolean;
  billingCleared: boolean;
  billingClearedByName?: string;
  billingClearedAt?: string;
  relativeName?: string;
  relativeRelation?: string;
  relativeIdProof?: string;
  authorisedByName?: string;
  releasedAt?: string;
  status: MortuaryStatus;
}

// 8. Infection Control
export type HaiType = 'CAUTI' | 'CLABSI' | 'VAP' | 'SSI' | 'MDRO' | 'Other';
export type HaiStatus = 'suspected' | 'confirmed' | 'resolved';

export interface HaiCase extends BaseEntity {
  hospitalId: string;
  branchId: string;
  caseNumber: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  wardName: string;
  bedCode: string;
  infectionType: HaiType;
  organism: string;
  detectedAt: string;
  status: HaiStatus;
  isolationRequired: boolean;
  isolationType?: 'Contact' | 'Droplet' | 'Airborne' | 'Protective';
  notes?: string;
  resolvedAt?: string;
}

export interface HandHygieneAudit extends BaseEntity {
  hospitalId: string;
  branchId: string;
  auditDate: string;
  wardName: string;
  staffCategory: 'Doctors' | 'Nurses' | 'Technicians' | 'Housekeeping';
  opportunitiesObserved: number;
  compliantMoments: number;
  compliancePercent: number;
  auditorName: string;
  remarks?: string;
}

// 9. Quality (Support Tooling Only)
export interface QualityIndicator extends BaseEntity {
  hospitalId: string;
  branchId: string;
  code: string;
  name: string;
  category: 'Clinical' | 'Patient Safety' | 'Operational' | 'Infection';
  targetValue: number;
  actualValue: number;
  unit: string;
  period: string;
  status: 'on_target' | 'watch' | 'breach';
}

export type IncidentStatus = 'reported' | 'rca_in_progress' | 'capa_assigned' | 'closed';

export interface QualityIncident extends BaseEntity {
  hospitalId: string;
  branchId: string;
  incidentNumber: string;
  reportedAt: string;
  reportedByName: string;
  location: string;
  category: 'Medication Error' | 'Patient Fall' | 'Needle Stick' | 'Equipment Failure' | 'Near Miss' | 'Documentation';
  severity: 'near_miss' | 'minor' | 'moderate' | 'sentinel';
  description: string;
  status: IncidentStatus;
  rcaSummary?: string;
  capaAction?: string;
  capaOwnerName?: string;
  capaDueDate?: string;
  closedAt?: string;
}

export interface QualityChecklist extends BaseEntity {
  hospitalId: string;
  branchId: string;
  title: string;
  department: string;
  auditDate: string;
  auditorName: string;
  totalItems: number;
  passedItems: number;
  scorePercent: number;
  status: 'draft' | 'completed';
  findings?: string;
}

export interface ControlledDocument extends BaseEntity {
  hospitalId: string;
  branchId: string;
  docCode: string;
  title: string;
  department: string;
  versionNo: string;
  effectiveDate: string;
  reviewDueDate: string;
  ownerName: string;
  status: 'draft' | 'approved' | 'under_review' | 'superseded';
}

// 10. Grievance & Feedback
export type GrievanceCategory =
  | 'Billing'
  | 'Clinical Care'
  | 'Waiting Time'
  | 'Housekeeping'
  | 'Staff Behaviour'
  | 'Food/Dietary'
  | 'Other';

export type GrievanceStatus = 'open' | 'investigating' | 'escalated' | 'resolved' | 'acknowledged';

export interface GrievanceTicket extends BaseEntity {
  hospitalId: string;
  branchId: string;
  ticketNumber: string;
  patientId?: string;
  complainantName: string;
  mobile: string;
  category: GrievanceCategory;
  severity: 'low' | 'medium' | 'high' | 'critical';
  subject: string;
  description: string;
  ownerId: string;
  ownerName: string;
  status: GrievanceStatus;
  slaHours: number;
  slaDeadlineAt: string;
  escalatedAt?: string;
  escalationLevel: number;
  escalationReason?: string;
  resolutionNote?: string;
  resolvedByName?: string;
  resolvedAt?: string;
  patientAcknowledged: boolean;
  patientAcknowledgedAt?: string;
  patientRating?: number;
  patientFeedbackComment?: string;
}

// 11. HR & Payroll
export interface HrEmployee extends BaseEntity {
  hospitalId: string;
  branchId: string;
  employeeCode: string;
  fullName: string;
  roleTitle: string;
  department: string;
  mobile: string;
  email: string;
  linkedUserId?: string;
  joiningDate: string;
  basicSalaryPaise: MoneyPaise;
  hraPaise: MoneyPaise;
  allowancesPaise: MoneyPaise;
  pfApplicable: boolean;
  esicApplicable: boolean;
  professionalTaxPaise: MoneyPaise;
  revenueSharePercent: number;
  licenceType?: string;
  licenceNumber?: string;
  licenceExpiryDate?: string;
  graceDays: number;
  status: 'active' | 'inactive' | 'on_leave' | 'suspended';
}

export interface HrRosterShift extends BaseEntity {
  hospitalId: string;
  branchId: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  shiftDate: string;
  shiftCode: 'Morning' | 'Evening' | 'Night' | 'On-Call';
  status: 'scheduled' | 'completed' | 'absent';
}

export interface HrAttendanceRecord extends BaseEntity {
  hospitalId: string;
  branchId: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  date: string;
  status: 'present' | 'absent' | 'half_day' | 'leave';
  hoursWorked: number;
  source: 'csv_import' | 'manual';
}

export interface HrLeaveRequest extends BaseEntity {
  hospitalId: string;
  branchId: string;
  employeeId: string;
  employeeName: string;
  leaveType: 'CL' | 'SL' | 'EL' | 'CompOff';
  fromDate: string;
  toDate: string;
  days: number;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedByName?: string;
  reviewedAt?: string;
}

export interface HrPayrollLine {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  daysPresent: number;
  lopDays: number;
  basicPaise: MoneyPaise;
  hraPaise: MoneyPaise;
  allowancesPaise: MoneyPaise;
  revenueSharePaise: MoneyPaise;
  grossPaise: MoneyPaise;
  epfPaise: MoneyPaise;
  esicPaise: MoneyPaise;
  professionalTaxPaise: MoneyPaise;
  tdsPaise: MoneyPaise;
  netPayPaise: MoneyPaise;
}

export interface HrPayrollRun extends BaseEntity {
  hospitalId: string;
  branchId: string;
  runNumber: string;
  month: string; // YYYY-MM
  status: 'draft' | 'approved' | 'paid';
  lines: HrPayrollLine[];
  totalGrossPaise: MoneyPaise;
  totalDeductionsPaise: MoneyPaise;
  totalNetPaise: MoneyPaise;
  approvedByName?: string;
  approvedAt?: string;
  paidAt?: string;
}
