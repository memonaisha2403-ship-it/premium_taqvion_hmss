import type { Service } from '../types/catalog';
import type { LabQcEntry, LabReportVersion, LabTestCatalogItem, LabWorkOrder } from '../types/lis';
import type { Patient } from '../types/patient';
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

const SEED_TS = '2026-04-02T10:30:00.000Z';

function base(id: string, tenantId: string, createdBy = 'system') {
  return {
    id,
    tenantId,
    createdAt: SEED_TS,
    createdBy,
    updatedAt: SEED_TS,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null,
  };
}

function addDaysIso(days: number): string {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

export function buildStep4SeedData(services: Service[], patients: Patient[]): {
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
} {
  const srv = (code: string) => services.find((s) => s.tenantId === 'ten-arogya' && s.code === code);
  const pAarav = patients.find((p) => p.id === 'pat-arogya-1') ?? patients[0];
  const pDiya = patients.find((p) => p.id === 'pat-arogya-2') ?? patients[1];
  const pKishan = patients.find((p) => p.id === 'pat-arogya-3') ?? patients[2];
  const today = new Date().toISOString().slice(0, 10);

  const labTestCatalog: LabTestCatalogItem[] = [
    {
      ...base('lt-cbc', 'ten-arogya'),
      code: 'LAB-CBC-01',
      name: 'Complete Blood Count (CBC with ESR)',
      category: 'profile',
      isProfile: true,
      specimenType: 'EDTA Blood',
      containerColor: 'Lavender (EDTA)',
      tatMinutes: 120,
      isOutsourced: false,
      serviceId: srv('LAB-CBC-01')?.id,
      cashPricePaise: 45000,
      isActive: true,
      parameters: [
        {
          id: 'prm-hb',
          code: 'HB',
          name: 'Haemoglobin',
          unit: 'g/dL',
          dataType: 'numeric',
          ranges: [
            { sex: 'M', minAgeYears: 12, maxAgeYears: 120, low: 13.0, high: 17.0, criticalLow: 7.0, criticalHigh: 20.0 },
            { sex: 'F', minAgeYears: 12, maxAgeYears: 120, low: 12.0, high: 15.5, criticalLow: 7.0, criticalHigh: 20.0 },
            { sex: 'Any', minAgeYears: 0, maxAgeYears: 11, low: 11.0, high: 14.5, criticalLow: 7.0, criticalHigh: 19.0 },
          ],
        },
        {
          id: 'prm-wbc',
          code: 'WBC',
          name: 'Total Leucocyte Count (TLC)',
          unit: '/µL',
          dataType: 'numeric',
          ranges: [
            { sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 4000, high: 11000, criticalLow: 2000, criticalHigh: 30000 },
          ],
        },
        {
          id: 'prm-plt',
          code: 'PLT',
          name: 'Platelet Count',
          unit: '×10³/µL',
          dataType: 'numeric',
          ranges: [
            { sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 150, high: 450, criticalLow: 50, criticalHigh: 1000 },
          ],
        },
      ],
    },
    {
      ...base('lt-kft', 'ten-arogya'),
      code: 'LAB-KFT-01',
      name: 'Kidney Function Test (KFT / RFT)',
      category: 'profile',
      isProfile: true,
      specimenType: 'Serum (SST)',
      containerColor: 'Yellow (SST)',
      tatMinutes: 180,
      isOutsourced: false,
      serviceId: srv('LAB-KFT-01')?.id,
      cashPricePaise: 85000,
      isActive: true,
      parameters: [
        {
          id: 'prm-cr',
          code: 'CREAT',
          name: 'Serum Creatinine',
          unit: 'mg/dL',
          dataType: 'numeric',
          ranges: [
            { sex: 'M', minAgeYears: 12, maxAgeYears: 120, low: 0.7, high: 1.3, criticalHigh: 5.0 },
            { sex: 'F', minAgeYears: 12, maxAgeYears: 120, low: 0.5, high: 1.1, criticalHigh: 5.0 },
            { sex: 'Any', minAgeYears: 0, maxAgeYears: 11, low: 0.3, high: 0.8, criticalHigh: 3.5 },
          ],
        },
        {
          id: 'prm-k',
          code: 'K',
          name: 'Serum Potassium (K+)',
          unit: 'mEq/L',
          dataType: 'numeric',
          ranges: [
            { sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 3.5, high: 5.1, criticalLow: 2.8, criticalHigh: 6.0 },
          ],
        },
        {
          id: 'prm-na',
          code: 'NA',
          name: 'Serum Sodium (Na+)',
          unit: 'mEq/L',
          dataType: 'numeric',
          ranges: [
            { sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 135, high: 145, criticalLow: 120, criticalHigh: 160 },
          ],
        },
      ],
    },
    {
      ...base('lt-trop', 'ten-arogya'),
      code: 'LAB-TROP-01',
      name: 'Troponin-I Quantitative (High Sensitivity)',
      category: 'biochemistry',
      isProfile: false,
      specimenType: 'Serum (SST)',
      containerColor: 'Yellow (SST)',
      tatMinutes: 45,
      isOutsourced: false,
      serviceId: srv('LAB-TROP-01')?.id,
      cashPricePaise: 160000,
      isActive: true,
      parameters: [
        {
          id: 'prm-tropi',
          code: 'TROPI',
          name: 'hs-Troponin I',
          unit: 'ng/L',
          dataType: 'numeric',
          ranges: [
            { sex: 'M', minAgeYears: 0, maxAgeYears: 120, low: 0, high: 19, criticalHigh: 50 },
            { sex: 'F', minAgeYears: 0, maxAgeYears: 120, low: 0, high: 14, criticalHigh: 50 },
          ],
        },
      ],
    },
    {
      ...base('lt-hba1c', 'ten-arogya'),
      code: 'LAB-HBA1C',
      name: 'Glycosylated Haemoglobin (HbA1c)',
      category: 'biochemistry',
      isProfile: false,
      specimenType: 'EDTA Blood',
      containerColor: 'Lavender (EDTA)',
      tatMinutes: 180,
      isOutsourced: false,
      serviceId: srv('LAB-HBA1C')?.id,
      cashPricePaise: 65000,
      isActive: true,
      parameters: [
        {
          id: 'prm-a1c',
          code: 'HBA1C',
          name: 'HbA1c (HPLC)',
          unit: '%',
          dataType: 'numeric',
          ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 4.0, high: 5.6, criticalHigh: 12.0 }],
        },
      ],
    },
    {
      ...base('lt-fbs', 'ten-arogya'),
      code: 'LAB-FBS-01',
      name: 'Fasting Blood Sugar (FBS)',
      category: 'biochemistry',
      isProfile: false,
      specimenType: 'Whole Blood',
      containerColor: 'Grey (Fluoride)',
      tatMinutes: 60,
      isOutsourced: false,
      serviceId: srv('LAB-FBS-01')?.id,
      cashPricePaise: 12000,
      isActive: true,
      parameters: [
        {
          id: 'prm-fbs',
          code: 'FBS',
          name: 'Fasting Plasma Glucose',
          unit: 'mg/dL',
          dataType: 'numeric',
          ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 70, high: 99, criticalLow: 45, criticalHigh: 400 }],
        },
      ],
    },
    {
      ...base('lt-lft', 'ten-arogya'),
      code: 'LAB-LFT-01',
      name: 'Liver Function Test (LFT Profile)',
      category: 'profile',
      isProfile: true,
      specimenType: 'Serum (SST)',
      containerColor: 'Yellow (SST)',
      tatMinutes: 180,
      isOutsourced: false,
      serviceId: srv('LAB-LFT-01')?.id,
      cashPricePaise: 95000,
      isActive: true,
      parameters: [
        {
          id: 'prm-bili',
          code: 'TBIL',
          name: 'Total Bilirubin',
          unit: 'mg/dL',
          dataType: 'numeric',
          ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 0.2, high: 1.2, criticalHigh: 10.0 }],
        },
        {
          id: 'prm-sgpt',
          code: 'ALT',
          name: 'SGPT (ALT)',
          unit: 'U/L',
          dataType: 'numeric',
          ranges: [
            { sex: 'M', minAgeYears: 0, maxAgeYears: 120, low: 7, high: 45, criticalHigh: 500 },
            { sex: 'F', minAgeYears: 0, maxAgeYears: 120, low: 7, high: 35, criticalHigh: 500 },
          ],
        },
      ],
    },
    {
      ...base('lt-vitd', 'ten-arogya'),
      code: 'LAB-VITD-01',
      name: '25-OH Vitamin D3 Assay',
      category: 'serology',
      isProfile: false,
      specimenType: 'Serum (SST)',
      containerColor: 'Yellow (SST)',
      tatMinutes: 720,
      isOutsourced: true,
      outsourcedLabName: 'Metropolis Reference Lab, Ahmedabad',
      serviceId: srv('LAB-VITD-01')?.id,
      cashPricePaise: 135000,
      isActive: true,
      parameters: [
        {
          id: 'prm-vitd',
          code: 'VITD',
          name: '25-Hydroxy Vitamin D',
          unit: 'ng/mL',
          dataType: 'numeric',
          ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 30, high: 100 }],
        },
      ],
    },
    {
      ...base('lt-cult', 'ten-arogya'),
      code: 'LAB-CULT-01',
      name: 'Blood Culture & Sensitivity (Automated)',
      category: 'microbiology',
      isProfile: false,
      specimenType: 'Whole Blood',
      containerColor: 'BACTEC Bottle',
      tatMinutes: 2880,
      isOutsourced: false,
      serviceId: srv('LAB-CULT-01')?.id,
      cashPricePaise: 145000,
      isActive: true,
      parameters: [
        {
          id: 'prm-cult',
          code: 'CULT',
          name: 'Organism & Sensitivity',
          unit: '',
          dataType: 'text',
          ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, textReference: 'No growth after 48 hours' }],
        },
      ],
    },
  ];

  // Seed 3 LIS WorkOrders at different stages + 1 released report version
  const labWorkOrders: LabWorkOrder[] = [
    {
      ...base('lwo-seed-1', 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      accessionNumber: 'LAB-AHM/2026-27/00001',
      barcodeValue: 'LAB-AHM/2026-27/00001',
      clinicalOrderId: 'ord-seed-1',
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      patientAgeYears: pAarav.ageYears,
      patientSex: pAarav.sex,
      payerClass: pAarav.payerClass,
      orderingDoctorId: 'usr-arogya-doc1',
      orderingDoctorName: 'Dr. Kavita Deshmukh',
      testId: 'lt-cbc',
      testCode: 'LAB-CBC-01',
      testName: 'Complete Blood Count (CBC with ESR)',
      specimenType: 'EDTA Blood',
      containerColor: 'Lavender (EDTA)',
      tatMinutes: 120,
      isOutsourced: false,
      priority: 'routine',
      status: 'released',
      collectedByName: 'Harshad Parmar',
      collectedAt: `${today}T08:05:00.000Z`,
      receivedByName: 'Harshad Parmar',
      receivedAt: `${today}T08:18:00.000Z`,
      recollectCount: 0,
      resultValues: [
        { parameterId: 'prm-hb', code: 'HB', name: 'Haemoglobin', unit: 'g/dL', valueText: '13.8', valueNumeric: 13.8, refRangeLabel: '13 – 17', flag: 'normal' },
        { parameterId: 'prm-wbc', code: 'WBC', name: 'Total Leucocyte Count (TLC)', unit: '/µL', valueText: '7400', valueNumeric: 7400, refRangeLabel: '4000 – 11000', flag: 'normal' },
        { parameterId: 'prm-plt', code: 'PLT', name: 'Platelet Count', unit: '×10³/µL', valueText: '245', valueNumeric: 245, refRangeLabel: '150 – 450', flag: 'normal' },
      ],
      interpretation: 'Normocytic normochromic blood picture within reference limits.',
      enteredBy: 'usr-arogya-labtech',
      enteredByName: 'Harshad Parmar',
      enteredAt: `${today}T08:50:00.000Z`,
      verifiedBy: 'usr-arogya-labtech',
      verifiedByName: 'Harshad Parmar',
      verifiedAt: `${today}T09:00:00.000Z`,
      validatedBy: 'usr-arogya-path',
      validatedByName: 'Dr. Ananya Banerjee',
      validatedAt: `${today}T09:15:00.000Z`,
      releasedAt: `${today}T09:18:00.000Z`,
      hasCriticalValue: false,
      chargeId: 'chg-ord-seed-1',
      sourceRef: 'order:ord-seed-1',
    },
    {
      ...base('lwo-seed-2', 'ten-arogya', 'usr-arogya-doc3'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      accessionNumber: 'LAB-AHM/2026-27/00002',
      barcodeValue: 'LAB-AHM/2026-27/00002',
      patientId: pKishan.id,
      patientName: pKishan.fullName,
      patientUhid: pKishan.uhid,
      patientAgeYears: pKishan.ageYears,
      patientSex: pKishan.sex,
      payerClass: pKishan.payerClass,
      orderingDoctorId: 'usr-arogya-doc3',
      orderingDoctorName: 'Dr. Siddharth Nair',
      testId: 'lt-kft',
      testCode: 'LAB-KFT-01',
      testName: 'Kidney Function Test (KFT / RFT)',
      specimenType: 'Serum (SST)',
      containerColor: 'Yellow (SST)',
      tatMinutes: 180,
      isOutsourced: false,
      priority: 'stat',
      status: 'verified',
      collectedByName: 'Harshad Parmar',
      collectedAt: `${today}T09:05:00.000Z`,
      receivedByName: 'Harshad Parmar',
      receivedAt: `${today}T09:12:00.000Z`,
      recollectCount: 0,
      resultValues: [
        { parameterId: 'prm-cr', code: 'CREAT', name: 'Serum Creatinine', unit: 'mg/dL', valueText: '1.9', valueNumeric: 1.9, refRangeLabel: '0.7 – 1.3', flag: 'high' },
        { parameterId: 'prm-k', code: 'K', name: 'Serum Potassium (K+)', unit: 'mEq/L', valueText: '6.3', valueNumeric: 6.3, refRangeLabel: '3.5 – 5.1', flag: 'critical_high' },
        { parameterId: 'prm-na', code: 'NA', name: 'Serum Sodium (Na+)', unit: 'mEq/L', valueText: '138', valueNumeric: 138, refRangeLabel: '135 – 145', flag: 'normal' },
      ],
      interpretation: 'Critical hyperkalaemia (6.3 mEq/L) — urgent clinical correlation advised.',
      enteredBy: 'usr-arogya-labtech',
      enteredByName: 'Harshad Parmar',
      enteredAt: `${today}T09:28:00.000Z`,
      verifiedBy: 'usr-arogya-labtech',
      verifiedByName: 'Harshad Parmar',
      verifiedAt: `${today}T09:30:00.000Z`,
      hasCriticalValue: true,
      criticalDetectedAt: `${today}T09:28:00.000Z`,
      sourceRef: 'lis:lwo-seed-2',
    },
    {
      ...base('lwo-seed-3', 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      accessionNumber: 'LAB-AHM/2026-27/00003',
      barcodeValue: 'LAB-AHM/2026-27/00003',
      patientId: pDiya.id,
      patientName: pDiya.fullName,
      patientUhid: pDiya.uhid,
      patientAgeYears: pDiya.ageYears,
      patientSex: pDiya.sex,
      payerClass: pDiya.payerClass,
      orderingDoctorId: 'usr-arogya-doc1',
      orderingDoctorName: 'Dr. Kavita Deshmukh',
      testId: 'lt-hba1c',
      testCode: 'LAB-HBA1C',
      testName: 'Glycosylated Haemoglobin (HbA1c)',
      specimenType: 'EDTA Blood',
      containerColor: 'Lavender (EDTA)',
      tatMinutes: 180,
      isOutsourced: false,
      priority: 'routine',
      status: 'ordered',
      recollectCount: 0,
      resultValues: [],
      hasCriticalValue: false,
      sourceRef: 'lis:lwo-seed-3',
    },
  ];

  const labReportVersions: LabReportVersion[] = [
    {
      ...base('lrpt-seed-1', 'ten-arogya', 'usr-arogya-path'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      labWorkOrderId: 'lwo-seed-1',
      accessionNumber: 'LAB-AHM/2026-27/00001',
      reportNumber: 'RPT-AHM/2026-27/00001-V1',
      versionNumber: 1,
      status: 'released',
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      patientAgeYears: pAarav.ageYears,
      patientSex: pAarav.sex,
      orderingDoctorId: 'usr-arogya-doc1',
      orderingDoctorName: 'Dr. Kavita Deshmukh',
      testName: 'Complete Blood Count (CBC with ESR)',
      specimenType: 'EDTA Blood',
      resultValues: labWorkOrders[0].resultValues,
      interpretation: 'Normocytic normochromic blood picture within reference limits.',
      hasCriticalValue: false,
      verifiedByName: 'Harshad Parmar',
      validatedByName: 'Dr. Ananya Banerjee',
      releasedAt: `${today}T09:18:00.000Z`,
      verificationToken: 'lab-verify-ahm-00001',
    },
  ];

  const labQcEntries: LabQcEntry[] = [
    { ...base('qc-1', 'ten-arogya', 'usr-arogya-labtech'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', testId: 'lt-cbc', parameterCode: 'HB', parameterName: 'Haemoglobin', unit: 'g/dL', controlLevel: 'Level 1 (Normal)', lotNumber: 'BIO-QC-26A', targetMean: 13.5, targetSd: 0.3, measuredValue: 13.4, zScore: -0.33, westgardStatus: 'in_control', measuredAt: '2026-04-01T08:00:00.000Z', performedByName: 'Harshad Parmar' },
    { ...base('qc-2', 'ten-arogya', 'usr-arogya-labtech'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', testId: 'lt-cbc', parameterCode: 'HB', parameterName: 'Haemoglobin', unit: 'g/dL', controlLevel: 'Level 1 (Normal)', lotNumber: 'BIO-QC-26A', targetMean: 13.5, targetSd: 0.3, measuredValue: 13.8, zScore: 1.0, westgardStatus: 'in_control', measuredAt: '2026-04-02T08:00:00.000Z', performedByName: 'Harshad Parmar' },
    { ...base('qc-3', 'ten-arogya', 'usr-arogya-labtech'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', testId: 'lt-cbc', parameterCode: 'HB', parameterName: 'Haemoglobin', unit: 'g/dL', controlLevel: 'Level 1 (Normal)', lotNumber: 'BIO-QC-26A', targetMean: 13.5, targetSd: 0.3, measuredValue: 13.2, zScore: -1.0, westgardStatus: 'in_control', measuredAt: '2026-04-03T08:00:00.000Z', performedByName: 'Harshad Parmar' },
    { ...base('qc-4', 'ten-arogya', 'usr-arogya-labtech'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', testId: 'lt-cbc', parameterCode: 'HB', parameterName: 'Haemoglobin', unit: 'g/dL', controlLevel: 'Level 1 (Normal)', lotNumber: 'BIO-QC-26A', targetMean: 13.5, targetSd: 0.3, measuredValue: 14.15, zScore: 2.17, westgardStatus: 'warning_1_2s', measuredAt: `${today}T07:45:00.000Z`, performedByName: 'Harshad Parmar' },
  ];

  // Pharmacy Formulary (10 realistic Indian drugs incl. OTC, H, H1, X_Narcotic)
  const formularyDrugs: FormularyDrug[] = [
    { ...base('fd-1', 'ten-arogya'), code: 'PH-DOLO650', genericName: 'Paracetamol', brandName: 'Dolo 650 (Micro Labs)', manufacturer: 'Micro Labs', drugClass: 'Analgesic / Antipyretic', allergyGroup: 'paracetamol', scheduleClass: 'OTC', gstPercent: 12, mrpPaise: 3400, packUnit: 'Strip of 15', dispenseUnit: 'Tablet', unitsPerPack: 15, unitMrpPaise: 227, reorderLevelUnits: 120, allowGenericSubstitution: true, substituteGroup: 'PCM_650', isActive: true },
    { ...base('fd-2', 'ten-arogya'), code: 'PH-AUG625', genericName: 'Amoxicillin + Clavulanic Acid', brandName: 'Augmentin 625 Duo', manufacturer: 'GSK India', drugClass: 'Beta-lactam Antibiotic', allergyGroup: 'penicillin', scheduleClass: 'H1', gstPercent: 12, mrpPaise: 22300, packUnit: 'Strip of 10', dispenseUnit: 'Tablet', unitsPerPack: 10, unitMrpPaise: 2230, reorderLevelUnits: 60, allowGenericSubstitution: true, substituteGroup: 'AMOXCLAV_625', isActive: true },
    { ...base('fd-3', 'ten-arogya'), code: 'PH-CLAVAM', genericName: 'Amoxicillin + Clavulanic Acid', brandName: 'Clavam 625 (Alkem)', manufacturer: 'Alkem Laboratories', drugClass: 'Beta-lactam Antibiotic', allergyGroup: 'penicillin', scheduleClass: 'H1', gstPercent: 12, mrpPaise: 19800, packUnit: 'Strip of 10', dispenseUnit: 'Tablet', unitsPerPack: 10, unitMrpPaise: 1980, reorderLevelUnits: 40, allowGenericSubstitution: true, substituteGroup: 'AMOXCLAV_625', isActive: true },
    { ...base('fd-4', 'ten-arogya'), code: 'PH-AZITH500', genericName: 'Azithromycin', brandName: 'Azithral 500 (Alembic)', manufacturer: 'Alembic Pharma', drugClass: 'Macrolide Antibiotic', allergyGroup: 'macrolide', scheduleClass: 'H1', gstPercent: 12, mrpPaise: 13200, packUnit: 'Strip of 5', dispenseUnit: 'Tablet', unitsPerPack: 5, unitMrpPaise: 2640, reorderLevelUnits: 50, allowGenericSubstitution: true, substituteGroup: 'AZITH_500', isActive: true },
    { ...base('fd-5', 'ten-arogya'), code: 'PH-TELMA40', genericName: 'Telmisartan', brandName: 'Telma 40 (Glenmark)', manufacturer: 'Glenmark', drugClass: 'ARB Antihypertensive', allergyGroup: 'arb', scheduleClass: 'H', gstPercent: 12, mrpPaise: 18500, packUnit: 'Strip of 15', dispenseUnit: 'Tablet', unitsPerPack: 15, unitMrpPaise: 1233, reorderLevelUnits: 90, allowGenericSubstitution: true, substituteGroup: 'TELMI_40', isActive: true },
    { ...base('fd-6', 'ten-arogya'), code: 'PH-GLYCO500', genericName: 'Metformin', brandName: 'Glycomet SR 500 (USV)', manufacturer: 'USV Private Ltd', drugClass: 'Biguanide Antidiabetic', allergyGroup: 'biguanide', scheduleClass: 'H', gstPercent: 5, mrpPaise: 4800, packUnit: 'Strip of 20', dispenseUnit: 'Tablet', unitsPerPack: 20, unitMrpPaise: 240, reorderLevelUnits: 150, allowGenericSubstitution: true, substituteGroup: 'MET_500SR', isActive: true },
    { ...base('fd-7', 'ten-arogya'), code: 'PH-PAN40', genericName: 'Pantoprazole', brandName: 'Pan 40 (Alkem)', manufacturer: 'Alkem Laboratories', drugClass: 'PPI', allergyGroup: 'ppi', scheduleClass: 'H', gstPercent: 12, mrpPaise: 15500, packUnit: 'Strip of 15', dispenseUnit: 'Tablet', unitsPerPack: 15, unitMrpPaise: 1033, reorderLevelUnits: 100, allowGenericSubstitution: true, substituteGroup: 'PANTO_40', isActive: true },
    { ...base('fd-8', 'ten-arogya'), code: 'PH-ALPRAX', genericName: 'Alprazolam', brandName: 'Alprax 0.25 (Torrent)', manufacturer: 'Torrent Pharma', drugClass: 'Benzodiazepine', allergyGroup: 'benzodiazepine', scheduleClass: 'H1', gstPercent: 12, mrpPaise: 3200, packUnit: 'Strip of 15', dispenseUnit: 'Tablet', unitsPerPack: 15, unitMrpPaise: 213, reorderLevelUnits: 30, allowGenericSubstitution: false, isActive: true },
    { ...base('fd-9', 'ten-arogya'), code: 'PH-MORPH10', genericName: 'Morphine Sulphate Inj', brandName: 'Morcontin / Vermor 10 mg', manufacturer: 'Modi-Mundi Pharma', drugClass: 'Opioid Analgesic', allergyGroup: 'opioid', scheduleClass: 'X_Narcotic', gstPercent: 5, mrpPaise: 6200, packUnit: '1 mL Ampoule', dispenseUnit: 'Ampoule', unitsPerPack: 1, unitMrpPaise: 6200, reorderLevelUnits: 15, allowGenericSubstitution: false, isActive: true },
    { ...base('fd-10', 'ten-arogya'), code: 'PH-FENT50', genericName: 'Fentanyl Citrate Inj', brandName: 'Fendrop 50 mcg/mL', manufacturer: 'Sun Pharma', drugClass: 'Opioid Analgesic', allergyGroup: 'opioid', scheduleClass: 'X_Narcotic', gstPercent: 5, mrpPaise: 11500, packUnit: '2 mL Ampoule', dispenseUnit: 'Ampoule', unitsPerPack: 1, unitMrpPaise: 11500, reorderLevelUnits: 10, allowGenericSubstitution: false, isActive: true },
  ];

  // Stock batches across pharmacy & central store (including 25d, 55d, 85d near-expiry for alerts + FEFO pairs)
  const stockBatches: StockBatch[] = [
    // Telmisartan FEFO pair (earlier batch 25 days left, later batch 320 days left)
    { ...base('sb-1', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-5', itemCode: 'PH-TELMA40', itemName: 'Telma 40 (Glenmark)', batchNumber: 'TEL-25A', expiryDate: addDaysIso(25), purchaseRatePaise: 850, mrpPaise: 1233, gstPercent: 12, qtyAvailable: 30 },
    { ...base('sb-2', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-5', itemCode: 'PH-TELMA40', itemName: 'Telma 40 (Glenmark)', batchNumber: 'TEL-26B', expiryDate: addDaysIso(320), purchaseRatePaise: 860, mrpPaise: 1233, gstPercent: 12, qtyAvailable: 150 },
    // Dolo 650 (50 days near expiry + 400 days)
    { ...base('sb-3', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-1', itemCode: 'PH-DOLO650', itemName: 'Dolo 650 (Micro Labs)', batchNumber: 'DOLO-101', expiryDate: addDaysIso(50), purchaseRatePaise: 140, mrpPaise: 227, gstPercent: 12, qtyAvailable: 90 },
    { ...base('sb-4', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-1', itemCode: 'PH-DOLO650', itemName: 'Dolo 650 (Micro Labs)', batchNumber: 'DOLO-202', expiryDate: addDaysIso(400), purchaseRatePaise: 145, mrpPaise: 227, gstPercent: 12, qtyAvailable: 300 },
    // Metformin (82 days near expiry)
    { ...base('sb-5', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-6', itemCode: 'PH-GLYCO500', itemName: 'Glycomet SR 500 (USV)', batchNumber: 'GLY-88C', expiryDate: addDaysIso(82), purchaseRatePaise: 150, mrpPaise: 240, gstPercent: 5, qtyAvailable: 240 },
    // Azithral low stock (below reorder 50)
    { ...base('sb-6', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-4', itemCode: 'PH-AZITH500', itemName: 'Azithral 500 (Alembic)', batchNumber: 'AZT-11', expiryDate: addDaysIso(250), purchaseRatePaise: 1850, mrpPaise: 2640, gstPercent: 12, qtyAvailable: 25 },
    // Clavam 625 (available for substitution if Augmentin out of stock or low)
    { ...base('sb-7', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-3', itemCode: 'PH-CLAVAM', itemName: 'Clavam 625 (Alkem)', batchNumber: 'CLV-40', expiryDate: addDaysIso(290), purchaseRatePaise: 1320, mrpPaise: 1980, gstPercent: 12, qtyAvailable: 100 },
    // Pan 40
    { ...base('sb-8', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-7', itemCode: 'PH-PAN40', itemName: 'Pan 40 (Alkem)', batchNumber: 'PAN-90', expiryDate: addDaysIso(310), purchaseRatePaise: 620, mrpPaise: 1033, gstPercent: 12, qtyAvailable: 180 },
    // Schedule H1 Alprax & X Narcotic Morphine/Fentanyl
    { ...base('sb-9', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-8', itemCode: 'PH-ALPRAX', itemName: 'Alprax 0.25 (Torrent)', batchNumber: 'ALP-19', expiryDate: addDaysIso(270), purchaseRatePaise: 130, mrpPaise: 213, gstPercent: 12, qtyAvailable: 45 },
    { ...base('sb-10', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-9', itemCode: 'PH-MORPH10', itemName: 'Morcontin / Vermor 10 mg', batchNumber: 'MOR-07', expiryDate: addDaysIso(360), purchaseRatePaise: 4200, mrpPaise: 6200, gstPercent: 5, qtyAvailable: 20 },
    { ...base('sb-11', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'pharmacy', itemType: 'drug', drugId: 'fd-10', itemCode: 'PH-FENT50', itemName: 'Fendrop 50 mcg/mL', batchNumber: 'FEN-03', expiryDate: addDaysIso(380), purchaseRatePaise: 7800, mrpPaise: 11500, gstPercent: 5, qtyAvailable: 12 },
    // Central Store reserve stock
    { ...base('sb-cs-1', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'central_store', itemType: 'drug', drugId: 'fd-4', itemCode: 'PH-AZITH500', itemName: 'Azithral 500 (Alembic)', batchNumber: 'AZT-CS-22', expiryDate: addDaysIso(420), purchaseRatePaise: 1820, mrpPaise: 2640, gstPercent: 12, qtyAvailable: 200 },
    { ...base('sb-cs-2', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'central_store', itemType: 'drug', drugId: 'fd-1', itemCode: 'PH-DOLO650', itemName: 'Dolo 650 (Micro Labs)', batchNumber: 'DOLO-CS-9', expiryDate: addDaysIso(480), purchaseRatePaise: 138, mrpPaise: 227, gstPercent: 12, qtyAvailable: 600 },
    { ...base('sb-cs-3', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'central_store', itemType: 'consumable', itemCode: 'STR-EDTA-1', itemName: 'BD Vacutainer EDTA 3 mL (Box/100)', batchNumber: 'BD-V44', expiryDate: addDaysIso(540), purchaseRatePaise: 65000, mrpPaise: 85000, gstPercent: 12, qtyAvailable: 40 },
    { ...base('sb-cs-4', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', location: 'central_store', itemType: 'consumable', itemCode: 'STR-GLV-1', itemName: 'Nitrile Examination Gloves M (Box/100)', batchNumber: 'GLV-18', expiryDate: addDaysIso(600), purchaseRatePaise: 38000, mrpPaise: 52000, gstPercent: 12, qtyAvailable: 55 },
  ];

  // Seed Schedule H1 / X Narcotic opening receipt entries so ledger reconciles to batch.qtyAvailable!
  const narcoticRegister: NarcoticRegisterEntry[] = [
    {
      ...base('narc-1', 'ten-arogya', 'usr-arogya-pharm'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      drugId: 'fd-8',
      drugName: 'Alprax 0.25 (Torrent)',
      scheduleClass: 'H1',
      batchNumber: 'ALP-19',
      entryType: 'receipt',
      refNumber: 'OPEN-FY26/001',
      patientOrVendorName: 'Gujarat Pharma Distributors Pvt Ltd',
      openingBalance: 0,
      qtyIn: 45,
      qtyOut: 0,
      closingBalance: 45,
      makerId: 'usr-arogya-pharm',
      makerName: 'Manish Joshi',
      madeAt: SEED_TS,
      checkerStatus: 'verified',
      checkerId: 'usr-arogya-pharm2',
      checkerName: 'Ritu Dave',
      checkedAt: SEED_TS,
      checkerNote: 'Opening physical count verified',
    },
    {
      ...base('narc-2', 'ten-arogya', 'usr-arogya-pharm'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      drugId: 'fd-9',
      drugName: 'Morcontin / Vermor 10 mg',
      scheduleClass: 'X_Narcotic',
      batchNumber: 'MOR-07',
      entryType: 'receipt',
      refNumber: 'OPEN-FY26/002',
      patientOrVendorName: 'Medanta Surgicals & Narcotics Agency',
      openingBalance: 0,
      qtyIn: 20,
      qtyOut: 0,
      closingBalance: 20,
      makerId: 'usr-arogya-pharm',
      makerName: 'Manish Joshi',
      madeAt: SEED_TS,
      checkerStatus: 'verified',
      checkerId: 'usr-arogya-pharm2',
      checkerName: 'Ritu Dave',
      checkedAt: SEED_TS,
      checkerNote: 'Narcotic vault seal #MV-412 verified',
    },
    {
      ...base('narc-3', 'ten-arogya', 'usr-arogya-pharm'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      drugId: 'fd-10',
      drugName: 'Fendrop 50 mcg/mL',
      scheduleClass: 'X_Narcotic',
      batchNumber: 'FEN-03',
      entryType: 'receipt',
      refNumber: 'OPEN-FY26/003',
      patientOrVendorName: 'Medanta Surgicals & Narcotics Agency',
      openingBalance: 0,
      qtyIn: 12,
      qtyOut: 0,
      closingBalance: 12,
      makerId: 'usr-arogya-pharm',
      makerName: 'Manish Joshi',
      madeAt: SEED_TS,
      checkerStatus: 'verified',
      checkerId: 'usr-arogya-pharm2',
      checkerName: 'Ritu Dave',
      checkedAt: SEED_TS,
      checkerNote: 'Opening narcotic stock matched',
    },
    {
      ...base('narc-4', 'ten-arogya', 'usr-arogya-pharm'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      drugId: 'fd-3',
      drugName: 'Clavam 625 (Alkem)',
      scheduleClass: 'H1',
      batchNumber: 'CLV-40',
      entryType: 'receipt',
      refNumber: 'OPEN-FY26/004',
      patientOrVendorName: 'Gujarat Pharma Distributors Pvt Ltd',
      openingBalance: 0,
      qtyIn: 100,
      qtyOut: 0,
      closingBalance: 100,
      makerId: 'usr-arogya-pharm',
      makerName: 'Manish Joshi',
      madeAt: SEED_TS,
      checkerStatus: 'verified',
      checkerId: 'usr-arogya-pharm2',
      checkerName: 'Ritu Dave',
      checkedAt: SEED_TS,
      checkerNote: 'Schedule H1 antibiotic opening verified',
    },
    {
      ...base('narc-5', 'ten-arogya', 'usr-arogya-pharm'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      drugId: 'fd-4',
      drugName: 'Azithral 500 (Alembic)',
      scheduleClass: 'H1',
      batchNumber: 'AZT-11',
      entryType: 'receipt',
      refNumber: 'OPEN-FY26/005',
      patientOrVendorName: 'Gujarat Pharma Distributors Pvt Ltd',
      openingBalance: 0,
      qtyIn: 25,
      qtyOut: 0,
      closingBalance: 25,
      makerId: 'usr-arogya-pharm',
      makerName: 'Manish Joshi',
      madeAt: SEED_TS,
      checkerStatus: 'verified',
      checkerId: 'usr-arogya-pharm2',
      checkerName: 'Ritu Dave',
      checkedAt: SEED_TS,
      checkerNote: 'Schedule H1 antibiotic opening verified',
    },
  ];

  // Vendors, Store Items, Seed PO, GRN & Indent
  const vendors: Vendor[] = [
    { ...base('vnd-1', 'ten-arogya'), code: 'VND-GPD', name: 'Gujarat Pharma Distributors Pvt Ltd', gstin: '24AAACG7812K1Z5', drugLicenseNo: 'GJ-AHM-20B/21B-8812', contactPerson: 'Bhavesh Patel', phone: '9825011900', email: 'orders@gujaratpharma.in', city: 'Ahmedabad', paymentTermsDays: 30, isActive: true },
    { ...base('vnd-2', 'ten-arogya'), code: 'VND-MED', name: 'Medanta Surgicals & Narcotics Agency', gstin: '24AABCM4410L1Z2', drugLicenseNo: 'GJ-AHM-NDPS-409', contactPerson: 'Suresh Shah', phone: '9825022900', email: 'supply@medantasurgicals.in', city: 'Vadodara', paymentTermsDays: 15, isActive: true },
    { ...base('vnd-3', 'ten-arogya'), code: 'VND-DIAG', name: 'BioLine Diagnostics Reagents India', gstin: '24AAACB1920P1Z9', drugLicenseNo: 'DL-IVD-2026-119', contactPerson: 'Kunal Deshmukh', phone: '9825033900', email: 'billing@bioline.in', city: 'Surat', paymentTermsDays: 45, isActive: true },
    { ...base('vnd-4', 'ten-surya'), code: 'VND-PUN1', name: 'Sahyadri Medical Supplies', gstin: '27AAACS9912A1Z1', drugLicenseNo: 'MH-PUN-20B-7712', contactPerson: 'Amol Kulkarni', phone: '9822088100', email: 'sales@sahyadrimed.in', city: 'Pune', paymentTermsDays: 30, isActive: true },
  ];

  const storeItems: StoreItem[] = [
    { ...base('si-1', 'ten-arogya'), code: 'PH-AZITH500', name: 'Azithral 500 (Alembic)', category: 'drug', linkedDrugId: 'fd-4', unit: 'Tablet', reorderLevel: 100, gstPercent: 12 },
    { ...base('si-2', 'ten-arogya'), code: 'PH-DOLO650', name: 'Dolo 650 (Micro Labs)', category: 'drug', linkedDrugId: 'fd-1', unit: 'Tablet', reorderLevel: 200, gstPercent: 12 },
    { ...base('si-3', 'ten-arogya'), code: 'PH-TELMA40', name: 'Telma 40 (Glenmark)', category: 'drug', linkedDrugId: 'fd-5', unit: 'Tablet', reorderLevel: 120, gstPercent: 12 },
    { ...base('si-4', 'ten-arogya'), code: 'STR-EDTA-1', name: 'BD Vacutainer EDTA 3 mL (Box/100)', category: 'lab_reagent', unit: 'Box', reorderLevel: 15, gstPercent: 12 },
    { ...base('si-5', 'ten-arogya'), code: 'STR-GLV-1', name: 'Nitrile Examination Gloves M (Box/100)', category: 'surgical_consumable', unit: 'Box', reorderLevel: 20, gstPercent: 12 },
  ];

  const indents: DepartmentIndent[] = [
    {
      ...base('ind-seed-1', 'ten-arogya', 'usr-arogya-pharm'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      indentNumber: 'IND-AHM/2026-27/00001',
      departmentName: 'Pharmacy',
      requestedByName: 'Manish Joshi',
      status: 'submitted',
      items: [
        { itemId: 'si-1', itemCode: 'PH-AZITH500', itemName: 'Azithral 500 (Alembic)', requestedQty: 50, approvedQty: 0, issuedQty: 0 },
      ],
    },
  ];

  const purchaseOrders: PurchaseOrder[] = [
    {
      ...base('po-seed-1', 'ten-arogya', 'usr-arogya-store'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      poNumber: 'PO-AHM/2026-27/00001',
      vendorId: 'vnd-1',
      vendorName: 'Gujarat Pharma Distributors Pvt Ltd',
      status: 'approved',
      items: [
        { itemId: 'si-2', itemCode: 'PH-DOLO650', itemName: 'Dolo 650 (Micro Labs)', qtyOrdered: 300, qtyReceived: 0, unitCostPaise: 140, gstPercent: 12 },
      ],
      totalPaise: Math.round(300 * 140 * 1.12),
      approvedBy: 'usr-arogya-admin',
      approvedByName: 'Meera Trivedi',
      approvedAt: SEED_TS,
    },
  ];

  return {
    labTestCatalog,
    labWorkOrders,
    labReportVersions,
    labQcEntries,
    formularyDrugs,
    stockBatches,
    pharmacyDispenses: [],
    pharmacyReturns: [],
    narcoticRegister,
    vendors,
    storeItems,
    indents,
    purchaseOrders,
    grns: [],
    stockAdjustments: [],
    stockTakes: [],
  };
}
