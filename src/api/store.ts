import type { AuditEvent } from '../types/common';
import type { Role, User, Membership, SessionContext } from '../types/auth';
import type {
  Bed,
  Branch,
  Department,
  Hospital,
  NumberingConfig,
  NumberingEntityType,
  Tenant,
} from '../types/tenant';
import type { Invoice, InvoiceLine, PriceVersion, Service } from '../types/catalog';
import type {
  BreakGlassEvent,
  Consent,
  Patient,
  PatientIdentifier,
  PatientMergeRequest,
} from '../types/patient';
import type { PatientQrCard, PatientQrScanLog } from '../types/patientQr';
import type { HospitalDigitalPresence } from '../types/digitalPresence';
import type { TrainingGuideResource } from '../types/trainingAcademy';
import type {
  Appointment,
  Charge,
  DoctorLeave,
  DoctorSchedule,
  QueueToken,
  Vitals,
  WaitlistEntry,
} from '../types/opd';
import type {
  AllergyRecord,
  ClinicalDocument,
  ClinicalOrder,
  Encounter,
  HealthReading,
  LabDiagnosticResult,
  Prescription,
  PrescriptionTemplate,
  ProblemListItem,
  SpecialtyTemplate,
  VaccinationRecord,
} from '../types/emr';
import type { LabQcEntry, LabReportVersion, LabTestCatalogItem, LabWorkOrder } from '../types/lis';
import type {
  FormularyDrug,
  NarcoticRegisterEntry,
  PharmacyDispense,
  PharmacyReturn,
  StockBatch,
} from '../types/pharmacy';
import type {
  DepartmentIndent,
  GoodsReceiptNote,
  PurchaseOrder,
  StockAdjustment,
  StockTake,
  StoreItem,
  Vendor,
} from '../types/store';
import type {
  BillingDocument,
  CashierClosing,
  CreditNote,
  DepositAdvance,
  DiscountRequest,
  IpdStayRecord,
  PackageMaster,
  PaymentRecord,
  RefundRequest,
} from '../types/billing';
import type { InsuranceClaim, InsurancePolicy, PayerTpaMaster } from '../types/insurance';
import type {
  BedTransferRequest,
  DischargeClearanceItem,
  DischargeSummaryDoc,
  IpdAdmission,
  IpdMarAdminRecord,
  IpdMarSchedule,
  IpdRoundNote,
  IpdVitalIoEntry,
  NursingCarePlan,
  NursingRiskAssessment,
  SbarHandover,
} from '../types/ipd';
import type {
  ErEncounter,
  IcuFlowsheetEntry,
  News2EscalationAlert,
  OtBooking,
  OtRoom,
  RadOrder,
  RadReportTemplate,
} from '../types/erIcuOtRad';
import type {
  AmbulanceTrip,
  AmbulanceVehicle,
  BiomedAsset,
  BiomedBreakdown,
  BiomedServiceLog,
  BloodCrossmatch,
  BloodDonor,
  BloodUnit,
  BmwLog,
  ControlledDocument,
  CssdCycle,
  CssdSet,
  DietOrder,
  FacilityTicket,
  GrievanceTicket,
  HaiCase,
  HandHygieneAudit,
  HkTask,
  HrAttendanceRecord,
  HrEmployee,
  HrLeaveRequest,
  HrPayrollRun,
  HrRosterShift,
  LinenLog,
  MortuaryRecord,
  QualityChecklist,
  QualityIncident,
  QualityIndicator,
  TransfusionReaction,
} from '../types/support';
import type {
  AiInteractionLog,
  OtpChallenge,
  PatientPortalPreferences,
  ScheduledReportConfig,
  TenantAiConfig,
} from '../types/step9';
import type {
  TeleconsultChatMessage,
  TeleconsultNotification,
  TeleconsultPolicyConfig,
  TeleconsultSchedule,
  TeleconsultSession,
  TeleconsultSharedFile,
} from '../types/telemedicine';
import type {
  AbdmCareContext,
  AbdmConsentArtefact,
  DpdpBreachRecord,
  DpdpPrincipalRequest,
  DpdpRetentionRule,
  OfflineQueueItem,
} from '../types/compliance';
import type {
  DoctorAvailabilityState,
  NursingNoteEntry,
  NursingTaskEntry,
  WhatsAppNotificationLog,
} from '../types/integrations';
import { getStorageAdapter } from './storage';
import { buildSeedDatabase } from './seed';

export const DB_STORAGE_KEY = 'taqvion_hms_db_v11';
export const SESSION_STORAGE_KEY = 'taqvion_hms_session_v1';
export const OPD_BROADCAST_CHANNEL = 'taqvion_hms_opd_sync';

export interface HmsDatabase {
  schemaVersion: number;
  auditSequence: number;
  tenants: Tenant[];
  hospitals: Hospital[];
  branches: Branch[];
  departments: Department[];
  beds: Bed[];
  roles: Role[];
  users: User[];
  memberships: Membership[];
  services: Service[];
  priceVersions: PriceVersion[];
  invoices: Invoice[];
  invoiceLines: InvoiceLine[];
  numberingConfigs: NumberingConfig[];
  patients: Patient[];
  patientIdentifiers: PatientIdentifier[];
  consents: Consent[];
  mergeRequests: PatientMergeRequest[];
  doctorSchedules: DoctorSchedule[];
  doctorLeaves: DoctorLeave[];
  appointments: Appointment[];
  waitlist: WaitlistEntry[];
  queueTokens: QueueToken[];
  vitals: Vitals[];
  charges: Charge[];
  specialtyTemplates: SpecialtyTemplate[];
  encounters: Encounter[];
  allergies: AllergyRecord[];
  problems: ProblemListItem[];
  vaccinations: VaccinationRecord[];
  healthReadings: HealthReading[];
  clinicalOrders: ClinicalOrder[];
  prescriptions: Prescription[];
  prescriptionTemplates: PrescriptionTemplate[];
  clinicalDocuments: ClinicalDocument[];
  labResults: LabDiagnosticResult[];
  labTestCatalog: LabTestCatalogItem[];
  labWorkOrders: LabWorkOrder[];
  labReportVersions: LabReportVersion[];
  labQcEntries: LabQcEntry[];
  formularyDrugs: FormularyDrug[];
  stockBatches: StockBatch[];
  pharmacyDispenses: PharmacyDispense[];
  pharmacyReturns: PharmacyReturn[];
  narcoticRegister: NarcoticRegisterEntry[];
  vendors: Vendor[];
  storeItems: StoreItem[];
  indents: DepartmentIndent[];
  purchaseOrders: PurchaseOrder[];
  grns: GoodsReceiptNote[];
  stockAdjustments: StockAdjustment[];
  stockTakes: StockTake[];
  billingDocuments: BillingDocument[];
  paymentRecords: PaymentRecord[];
  deposits: DepositAdvance[];
  creditNotes: CreditNote[];
  discountRequests: DiscountRequest[];
  refundRequests: RefundRequest[];
  packages: PackageMaster[];
  cashierClosings: CashierClosing[];
  ipdStays: IpdStayRecord[];
  payers: PayerTpaMaster[];
  insurancePolicies: InsurancePolicy[];
  insuranceClaims: InsuranceClaim[];
  ipdAdmissions: IpdAdmission[];
  bedTransfers: BedTransferRequest[];
  ipdRoundNotes: IpdRoundNote[];
  nursingCarePlans: NursingCarePlan[];
  ipdVitalsIo: IpdVitalIoEntry[];
  marSchedules: IpdMarSchedule[];
  marAdminRecords: IpdMarAdminRecord[];
  nursingRiskAssessments: NursingRiskAssessment[];
  sbarHandovers: SbarHandover[];
  dischargeClearances: DischargeClearanceItem[];
  dischargeSummaries: DischargeSummaryDoc[];
  erEncounters: ErEncounter[];
  icuFlowsheets: IcuFlowsheetEntry[];
  news2Alerts: News2EscalationAlert[];
  otRooms: OtRoom[];
  otBookings: OtBooking[];
  radReportTemplates: RadReportTemplate[];
  radOrders: RadOrder[];
  bloodDonors: BloodDonor[];
  bloodUnits: BloodUnit[];
  bloodCrossmatches: BloodCrossmatch[];
  transfusionReactions: TransfusionReaction[];
  cssdSets: CssdSet[];
  cssdCycles: CssdCycle[];
  dietOrders: DietOrder[];
  hkTasks: HkTask[];
  linenLogs: LinenLog[];
  bmwLogs: BmwLog[];
  facilityTickets: FacilityTicket[];
  biomedAssets: BiomedAsset[];
  biomedServiceLogs: BiomedServiceLog[];
  biomedBreakdowns: BiomedBreakdown[];
  ambulanceVehicles: AmbulanceVehicle[];
  ambulanceTrips: AmbulanceTrip[];
  mortuaryRecords: MortuaryRecord[];
  haiCases: HaiCase[];
  handHygieneAudits: HandHygieneAudit[];
  qualityIndicators: QualityIndicator[];
  qualityIncidents: QualityIncident[];
  qualityChecklists: QualityChecklist[];
  controlledDocuments: ControlledDocument[];
  grievanceTickets: GrievanceTicket[];
  hrEmployees: HrEmployee[];
  hrRosterShifts: HrRosterShift[];
  hrAttendance: HrAttendanceRecord[];
  hrLeaves: HrLeaveRequest[];
  hrPayrollRuns: HrPayrollRun[];
  aiFeatureConfigs: TenantAiConfig[];
  aiInteractionLogs: AiInteractionLog[];
  scheduledReports: ScheduledReportConfig[];
  patientPortalPrefs: PatientPortalPreferences[];
  otpChallenges: OtpChallenge[];
  teleconsultSchedules: TeleconsultSchedule[];
  teleconsultPolicies: TeleconsultPolicyConfig[];
  teleconsultSessions: TeleconsultSession[];
  teleconsultMessages: TeleconsultChatMessage[];
  teleconsultSharedFiles: TeleconsultSharedFile[];
  teleconsultNotifications: TeleconsultNotification[];
  abdmCareContexts: AbdmCareContext[];
  abdmConsentArtefacts: AbdmConsentArtefact[];
  dpdpRequests: DpdpPrincipalRequest[];
  dpdpBreachLogs: DpdpBreachRecord[];
  dpdpRetentionRules: DpdpRetentionRule[];
  offlineSyncQueue: OfflineQueueItem[];
  breakGlassEvents: BreakGlassEvent[];
  auditEvents: AuditEvent[];
  nursingNotes?: NursingNoteEntry[];
  nursingTasks?: NursingTaskEntry[];
  whatsappLogs?: WhatsAppNotificationLog[];
  doctorAvailability?: DoctorAvailabilityState[];
  patientQrCards?: PatientQrCard[];
  patientQrScanLogs?: PatientQrScanLog[];
  hospitalDigitalPresence?: HospitalDigitalPresence[];
  trainingGuides?: TrainingGuideResource[];
}

let cachedDb: HmsDatabase | null = null;
let cloudSyncHook: ((db: HmsDatabase) => void) | null = null;
let pendingTombstones: Record<string, Record<string, string>> = {};
const dbChangeListeners = new Set<() => void>();
const remoteSyncListeners = new Set<() => void>();

export function setCloudSyncHook(fn: ((db: HmsDatabase) => void) | null): void {
  cloudSyncHook = fn;
}

export function recordTombstone(collection: string, id: string): void {
  if (!collection || !id) return;
  if (!pendingTombstones[collection]) pendingTombstones[collection] = {};
  pendingTombstones[collection][id] = new Date().toISOString();
}

export function getPendingTombstones(): Record<string, Record<string, string>> {
  return JSON.parse(JSON.stringify(pendingTombstones)) as Record<string, Record<string, string>>;
}

export function mergePendingTombstones(incoming: Record<string, Record<string, string>> | undefined): void {
  if (!incoming) return;
  for (const [col, idMap] of Object.entries(incoming)) {
    if (!idMap || typeof idMap !== 'object') continue;
    if (!pendingTombstones[col]) pendingTombstones[col] = {};
    Object.assign(pendingTombstones[col], idMap);
  }
}

export function clearPendingTombstones(sent?: Record<string, Record<string, string>>): void {
  if (!sent) {
    pendingTombstones = {};
    return;
  }
  for (const [col, idMap] of Object.entries(sent)) {
    if (!pendingTombstones[col]) continue;
    for (const id of Object.keys(idMap || {})) {
      delete pendingTombstones[col][id];
    }
    if (Object.keys(pendingTombstones[col]).length === 0) {
      delete pendingTombstones[col];
    }
  }
}

export function subscribeDbChange(listener: () => void): () => void {
  dbChangeListeners.add(listener);
  return () => {
    dbChangeListeners.delete(listener);
  };
}

export function subscribeRemoteSync(listener: () => void): () => void {
  remoteSyncListeners.add(listener);
  return () => {
    remoteSyncListeners.delete(listener);
  };
}

function notifyDbListeners(): void {
  dbChangeListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // keep store notifications resilient
    }
  });
}

function notifyRemoteSyncListeners(): void {
  remoteSyncListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // keep listener notifications resilient
    }
  });
}

export function broadcastOpdSync(): void {
  if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(OPD_BROADCAST_CHANNEL);
      ch.postMessage({ type: 'sync', ts: Date.now() });
      ch.close();
    } catch {
      // ignore in restricted environments
    }
  }
}

const REQUIRED_ARRAY_COLLECTIONS: (keyof HmsDatabase)[] = [
  'tenants',
  'hospitals',
  'branches',
  'departments',
  'beds',
  'roles',
  'users',
  'memberships',
  'services',
  'priceVersions',
  'invoices',
  'invoiceLines',
  'numberingConfigs',
  'patients',
  'patientIdentifiers',
  'consents',
  'mergeRequests',
  'doctorSchedules',
  'doctorLeaves',
  'appointments',
  'waitlist',
  'queueTokens',
  'vitals',
  'charges',
  'specialtyTemplates',
  'encounters',
  'allergies',
  'problems',
  'vaccinations',
  'healthReadings',
  'clinicalOrders',
  'prescriptions',
  'prescriptionTemplates',
  'clinicalDocuments',
  'labResults',
  'labTestCatalog',
  'labWorkOrders',
  'labReportVersions',
  'labQcEntries',
  'formularyDrugs',
  'stockBatches',
  'pharmacyDispenses',
  'pharmacyReturns',
  'narcoticRegister',
  'vendors',
  'storeItems',
  'indents',
  'purchaseOrders',
  'grns',
  'stockAdjustments',
  'stockTakes',
  'billingDocuments',
  'paymentRecords',
  'deposits',
  'creditNotes',
  'discountRequests',
  'refundRequests',
  'packages',
  'cashierClosings',
  'ipdStays',
  'payers',
  'insurancePolicies',
  'insuranceClaims',
  'ipdAdmissions',
  'bedTransfers',
  'ipdRoundNotes',
  'nursingCarePlans',
  'ipdVitalsIo',
  'marSchedules',
  'marAdminRecords',
  'nursingRiskAssessments',
  'sbarHandovers',
  'dischargeClearances',
  'dischargeSummaries',
  'erEncounters',
  'icuFlowsheets',
  'news2Alerts',
  'otRooms',
  'otBookings',
  'radReportTemplates',
  'radOrders',
  'bloodDonors',
  'bloodUnits',
  'bloodCrossmatches',
  'transfusionReactions',
  'cssdSets',
  'cssdCycles',
  'dietOrders',
  'hkTasks',
  'linenLogs',
  'bmwLogs',
  'facilityTickets',
  'biomedAssets',
  'biomedServiceLogs',
  'biomedBreakdowns',
  'ambulanceVehicles',
  'ambulanceTrips',
  'mortuaryRecords',
  'haiCases',
  'handHygieneAudits',
  'qualityIndicators',
  'qualityIncidents',
  'qualityChecklists',
  'controlledDocuments',
  'grievanceTickets',
  'hrEmployees',
  'hrRosterShifts',
  'hrAttendance',
  'hrLeaves',
  'hrPayrollRuns',
  'aiFeatureConfigs',
  'aiInteractionLogs',
  'scheduledReports',
  'patientPortalPrefs',
  'otpChallenges',
  'teleconsultSchedules',
  'teleconsultPolicies',
  'teleconsultSessions',
  'teleconsultMessages',
  'teleconsultSharedFiles',
  'teleconsultNotifications',
  'abdmCareContexts',
  'abdmConsentArtefacts',
  'dpdpRequests',
  'dpdpBreachLogs',
  'dpdpRetentionRules',
  'offlineSyncQueue',
  'breakGlassEvents',
  'auditEvents',
  'nursingNotes',
  'nursingTasks',
  'whatsappLogs',
  'doctorAvailability',
  'patientQrCards',
  'patientQrScanLogs',
  'hospitalDigitalPresence',
  'trainingGuides',
];

export const CURRENT_DB_SCHEMA_VERSION = 11;

export function normalizeDbShape(db: HmsDatabase): HmsDatabase {
  const rec = db as unknown as Record<string, unknown>;
  for (const key of REQUIRED_ARRAY_COLLECTIONS) {
    if (!Array.isArray(rec[key as string])) {
      rec[key as string] = [];
    }
  }
  if (typeof db.auditSequence !== 'number' || !Number.isFinite(db.auditSequence)) {
    db.auditSequence = db.auditEvents.length;
  }

  // Migrate legacy patient records safely without deleting or inventing clinical facts
  for (const p of db.patients) {
    if (!p || typeof p !== 'object') continue;
    if (!Array.isArray(p.allergies)) {
      p.allergies = [];
      if (!p.allergyStatus) {
        p.allergyStatus = 'unverified';
      }
    } else {
      p.allergies = p.allergies.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
      if (p.allergies.length > 0) {
        p.allergyStatus = 'recorded';
      }
    }
    if (!Array.isArray(p.alerts)) {
      p.alerts = [];
    } else {
      p.alerts = p.alerts.filter((item): item is string => typeof item === 'string');
    }
  }

  // Migrate legacy diet orders safely
  for (const o of db.dietOrders) {
    if (!o || typeof o !== 'object') continue;
    if (!Array.isArray(o.mealItems)) {
      o.mealItems = [];
    } else {
      o.mealItems = o.mealItems.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }
    if (typeof o.createdAt !== 'string') {
      o.createdAt = typeof o.updatedAt === 'string' ? o.updatedAt : '';
    }
    if (typeof o.isNpo !== 'boolean') {
      o.isNpo = o.dietType === 'NPO';
    }
    if (typeof o.billableMeal !== 'boolean') {
      o.billableMeal = false;
    }
    if (typeof o.mealChargePaise !== 'number' || !Number.isFinite(o.mealChargePaise)) {
      o.mealChargePaise = 0;
    }
  }

  // Ensure existing hospital_owner system roles include Central Store management permissions
  const requiredOwnerStorePerms = ['store.view', 'store.create', 'store.update', 'store.approve', 'store.export'] as const;
  for (const r of db.roles) {
    if (!r || typeof r !== 'object' || r.code !== 'hospital_owner' || !r.isSystem || r.deletedAt !== null) continue;
    if (!Array.isArray(r.permissions)) continue;
    for (const perm of requiredOwnerStorePerms) {
      if (!r.permissions.includes(perm)) {
        r.permissions.push(perm);
      }
    }
  }

  // Default existing store items without explicit isActive flag to active (no fake stock created)
  for (const s of db.storeItems) {
    if (!s || typeof s !== 'object') continue;
    if (typeof s.isActive !== 'boolean') {
      s.isActive = true;
    }
  }

  return db;
}

export function getDb(): HmsDatabase {
  if (cachedDb) {
    return normalizeDbShape(cachedDb);
  }
  const storage = getStorageAdapter();
  const raw = storage.getItem(DB_STORAGE_KEY);
  if (raw) {
    let parsed: HmsDatabase | null = null;
    try {
      parsed = JSON.parse(raw) as HmsDatabase;
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.tenants)) {
      try {
        const migrated = normalizeDbShape(parsed);
        if (typeof migrated.schemaVersion !== 'number' || migrated.schemaVersion < CURRENT_DB_SCHEMA_VERSION) {
          migrated.schemaVersion = CURRENT_DB_SCHEMA_VERSION;
        }
        cachedDb = migrated;
        return cachedDb;
      } catch (err) {
        // Preserve the original stored data instead of wiping localStorage on migration error
        throw new Error(
          `Database migration failed; original data preserved. ${err instanceof Error ? err.message : 'Unknown error'}`
        );
      }
    }
  }
  cachedDb = normalizeDbShape(buildSeedDatabase());
  persistDb(cachedDb);
  return cachedDb;
}

export function persistDb(db: HmsDatabase): void {
  cachedDb = normalizeDbShape(db);
  getStorageAdapter().setItem(DB_STORAGE_KEY, JSON.stringify(cachedDb));
  broadcastOpdSync();
  notifyDbListeners();
  if (cloudSyncHook) {
    cloudSyncHook(cachedDb);
  }
}

/** Hydrate state from authoritative server snapshot without triggering an echo upload. */
export function replaceDbFromServer(db: HmsDatabase): void {
  cachedDb = normalizeDbShape(db);
  getStorageAdapter().setItem(DB_STORAGE_KEY, JSON.stringify(cachedDb));
  broadcastOpdSync();
  notifyDbListeners();
  notifyRemoteSyncListeners();
}

export function resetDbToSeed(): HmsDatabase {
  const fresh = buildSeedDatabase();
  persistDb(fresh);
  return fresh;
}

export function clearDbCache(): void {
  cachedDb = null;
}

export function generateId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const ts = Date.now().toString(36);
  return `${prefix}-${ts}-${rand}`;
}

export function allocateNumber(
  db: HmsDatabase,
  tenantId: string,
  branchId: string,
  entityType: NumberingEntityType,
  actorId: string
): string {
  let cfg = db.numberingConfigs.find(
    (c) =>
      c.tenantId === tenantId &&
      c.branchId === branchId &&
      c.entityType === entityType &&
      c.deletedAt === null
  );
  if (!cfg) {
    const branch = db.branches.find(
      (b) => b.id === branchId && b.tenantId === tenantId && b.deletedAt === null
    );
    if (!branch) {
      throw new Error(`Numbering config missing for ${entityType} on branch ${branchId}`);
    }
    const prefixMap: Record<NumberingEntityType, string> = {
      uhid: branch.code,
      bill: `INV-${branch.code}`,
      opd_bill: `OPD-${branch.code}`,
      pharm_bill: `PHB-${branch.code}`,
      lab_bill: `LBB-${branch.code}`,
      ipd_bill: `IPB-${branch.code}`,
      receipt: `RCPT-${branch.code}`,
      credit_note: `CN-${branch.code}`,
      refund: `REF-${branch.code}`,
      cashier_close: `CLS-${branch.code}`,
      claim: `CLM-${branch.code}`,
      lab_accession: `LAB-${branch.code}`,
      ipd: `IPD-${branch.code}`,
      er: `ER-${branch.code}`,
      ot: `OT-${branch.code}`,
      rad: `RAD-${branch.code}`,
      bb_unit: `BB-${branch.code}`,
      cssd_cycle: `CSSD-${branch.code}`,
      hk_task: `HK-${branch.code}`,
      amb_trip: `AMB-${branch.code}`,
      mortuary: `MORT-${branch.code}`,
      grievance: `GRV-${branch.code}`,
      payroll: `PAY-${branch.code}`,
    };
    const ts = new Date().toISOString();
    cfg = {
      id: generateId('num'),
      tenantId,
      hospitalId: branch.hospitalId,
      branchId,
      entityType,
      prefix: prefixMap[entityType],
      financialYear: '2026-27',
      padding: 5,
      nextSequence: 1,
      createdAt: ts,
      createdBy: actorId,
      updatedAt: ts,
      updatedBy: actorId,
      version: 1,
      deletedAt: null,
    };
    db.numberingConfigs.push(cfg);
  }
  const seq = cfg.nextSequence;
  cfg.nextSequence += 1;
  cfg.version += 1;
  cfg.updatedAt = new Date().toISOString();
  cfg.updatedBy = actorId;
  const padded = String(seq).padStart(cfg.padding, '0');
  return `${cfg.prefix}/${cfg.financialYear}/${padded}`;
}

export function getStoredSession(): SessionContext | null {
  const raw = getStorageAdapter().getItem(SESSION_STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SessionContext;
  } catch {
    return null;
  }
}

export function saveStoredSession(session: SessionContext | null): void {
  const storage = getStorageAdapter();
  if (!session) {
    storage.removeItem(SESSION_STORAGE_KEY);
    return;
  }
  storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
}
