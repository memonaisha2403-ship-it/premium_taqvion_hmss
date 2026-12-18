import type { PriceVersion, Service } from '../types/catalog';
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
  SpecialtyCode,
  SpecialtyTemplate,
  VaccinationRecord,
} from '../types/emr';
import type { Appointment, Charge } from '../types/opd';
import type { Patient } from '../types/patient';
import { computeSignatureDigest } from '../utils/qr';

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

const SPECIALTY_DEFS: Omit<SpecialtyTemplate, keyof ReturnType<typeof base> | 'isActive'>[] = [
  {
    specialtyCode: 'general_medicine',
    specialtyName: 'General Medicine',
    chiefComplaintPrompt: 'Fever / cough / fatigue / chronic disease review duration & severity',
    historyChecklist: ['Fever pattern', 'Appetite / sleep', 'Diabetes / HTN compliance', 'Travel / sick contact'],
    examFields: [
      { key: 'general', label: 'General & Pallor/Icterus', placeholder: 'Conscious, oriented, no pallor/icterus/oedema' },
      { key: 'cvs', label: 'Cardiovascular (S1/S2)', placeholder: 'S1 S2 normal, no murmur' },
      { key: 'rs', label: 'Respiratory (Air Entry)', placeholder: 'B/L air entry equal, clear' },
      { key: 'abdomen', label: 'Per Abdomen', placeholder: 'Soft, non-tender, no organomegaly' },
    ],
    defaultPlanChecklist: ['Hydration & rest', 'CBC/CRP if fever >3 days', 'Review SOS for red flags'],
  },
  {
    specialtyCode: 'paediatrics',
    specialtyName: 'Paediatrics',
    chiefComplaintPrompt: 'Fever, feeding status, activity level, urine output, immunisation check',
    historyChecklist: ['Birth & perinatal history', 'Feeding / diet intake', 'Milestones appropriate', 'Immunisation up-to-date'],
    examFields: [
      { key: 'anthropometry', label: 'Anthropometry & Fontanelle', placeholder: 'Weight/height plotted on IAP chart; AF flat' },
      { key: 'hydration', label: 'Hydration & Cry', placeholder: 'Active, playful, moist mucosa, CRT < 2s' },
      { key: 'ent_throat', label: 'Throat / Ears', placeholder: 'Tympanic membranes normal, mild pharyngeal erythema' },
      { key: 'chest', label: 'Chest & Wheeze', placeholder: 'No subcostal retractions, clear' },
    ],
    defaultPlanChecklist: ['Weight-based paracetamol', 'ORS after loose stools', 'Update IAP vaccine card'],
  },
  {
    specialtyCode: 'obg',
    specialtyName: 'Obstetrics & Gynaecology',
    chiefComplaintPrompt: 'LMP, gestational age / menstrual cycle, bleeding, fetal movements',
    historyChecklist: ['Obs Score (G P L A)', 'LMP & EDD', 'TT/Tdap & Iron/Calcium', 'GDM / PIH screening'],
    examFields: [
      { key: 'obs_score', label: 'Obstetric Score & LMP/EDD', placeholder: 'G2P1L1 · LMP / EDD' },
      { key: 'pa_fundus', label: 'Per Abdomen / Fundal Height', placeholder: 'Uterus size in weeks, FHR bpm' },
      { key: 'pedal_oedema', label: 'Pedal Oedema / BP Check', placeholder: 'No pedal oedema, BP recorded' },
      { key: 'speculum', label: 'Local / Speculum (if indicated)', placeholder: 'Deferred / normal' },
    ],
    defaultPlanChecklist: ['Continue Iron + Calcium', 'Anomaly/Growth USG schedule', 'Danger signs counselled'],
  },
  {
    specialtyCode: 'orthopaedics',
    specialtyName: 'Orthopaedics',
    chiefComplaintPrompt: 'Site of joint/bone pain, trauma mechanism, swelling, weight-bearing status',
    historyChecklist: ['Trauma / fall history', 'Morning stiffness', 'Neurological tingling/numbness', 'Prior X-ray/MRI'],
    examFields: [
      { key: 'inspection', label: 'Inspection & Swelling', placeholder: 'No deformity, mild joint effusion' },
      { key: 'palpation', label: 'Tenderness & Crepitus', placeholder: 'Medial joint line tenderness' },
      { key: 'rom', label: 'Range of Motion (ROM)', placeholder: 'Flexion 0–120 deg, painful terminal' },
      { key: 'nv_status', label: 'Distal Neurovascular Status', placeholder: 'Intact pulses, sensation & motor intact' },
    ],
    defaultPlanChecklist: ['RICE protocol / bracing', 'Physiotherapy strengthening', 'X-ray AP/Lateral if persistent'],
  },
  {
    specialtyCode: 'ent',
    specialtyName: 'ENT (Ear, Nose & Throat)',
    chiefComplaintPrompt: 'Ear pain/discharge, nasal block, sore throat, vertigo, voice change',
    historyChecklist: ['Allergy / dust trigger', 'Hearing change / tinnitus', 'Dysphagia / odynophagia', 'Vocal strain'],
    examFields: [
      { key: 'ears', label: 'Otoscopy (R & L TM)', placeholder: 'B/L Tympanic membrane intact, pearly grey' },
      { key: 'nose', label: 'Anterior Rhinoscopy', placeholder: 'DNS mild to left, turbinates hypertrophied' },
      { key: 'throat', label: 'Oropharynx & Tonsils', placeholder: 'Tonsils Grade I, posterior pharyngeal wall clear' },
      { key: 'neck', label: 'Neck Nodes / Tuning Fork', placeholder: 'Rinne +ve B/L, no cervical lymphadenopathy' },
    ],
    defaultPlanChecklist: ['Saline nasal irrigation', 'Steam inhalation', 'Avoid cold triggers'],
  },
  {
    specialtyCode: 'ophthalmology',
    specialtyName: 'Ophthalmology',
    chiefComplaintPrompt: 'Blurred vision, redness, watering, itching, glare, diabetes duration',
    historyChecklist: ['Spectacle history', 'Diabetes / HTN', 'Contact lens use', 'Trauma / chemical splash'],
    examFields: [
      { key: 'va_od_os', label: 'Visual Acuity (OD / OS)', placeholder: 'OD 6/6, OS 6/9 (with glasses)' },
      { key: 'anterior', label: 'Slit Lamp Anterior Segment', placeholder: 'Conjunctiva clear, cornea clear, AC quiet' },
      { key: 'iop', label: 'IOP (mmHg)', placeholder: 'OD 14 mmHg, OS 15 mmHg' },
      { key: 'fundus', label: 'Fundus / Optic Disc', placeholder: 'C:D ratio 0.3, macula bright, no DR' },
    ],
    defaultPlanChecklist: ['Lubricating drops', '20-20-20 screen hygiene', 'Annual dilated fundus check'],
  },
  {
    specialtyCode: 'dermatology',
    specialtyName: 'Dermatology',
    chiefComplaintPrompt: 'Rash onset, distribution, itching, scaling, new cosmetic/drug exposure',
    historyChecklist: ['Duration & spread', 'Pruritus severity', 'Household contacts affected', 'Prior OTC steroid cream use'],
    examFields: [
      { key: 'morphology', label: 'Lesion Morphology', placeholder: 'Annular erythematous scaly plaques with central clearing' },
      { key: 'distribution', label: 'Distribution & Sites', placeholder: 'Groin / trunk / flexures' },
      { key: 'nails_scalp', label: 'Scalp, Hair & Nails', placeholder: 'No nail pitting or scalp scaling' },
      { key: 'mucosa', label: 'Mucous Membranes', placeholder: 'Oral mucosa normal' },
    ],
    defaultPlanChecklist: ['Loose cotton clothing', 'Avoid OTC steroid combinations', 'Complete full antifungal course'],
  },
  {
    specialtyCode: 'cardiology',
    specialtyName: 'Cardiology',
    chiefComplaintPrompt: 'Chest pain/tightness, dyspnoea (NYHA class), palpitations, syncope, orthopnoea',
    historyChecklist: ['NYHA Class (I-IV)', 'HTN / DM / Dyslipidaemia', 'Smoking / Family CAD', 'Antiplatelet adherence'],
    examFields: [
      { key: 'jvp_oedema', label: 'JVP & Pedal Oedema', placeholder: 'JVP not raised, no pitting pedal oedema' },
      { key: 'precordium', label: 'Precordium & Auscultation', placeholder: 'Apex 5th ICS MCL; S1 S2 heard, no S3/murmur' },
      { key: 'ecg_summary', label: '12-Lead ECG Interpretation', placeholder: 'NSR 74 bpm, no acute ST-T changes' },
      { key: 'echo_ef', label: '2D Echo / LVEF (if done)', placeholder: 'LVEF 60%, no RWMA' },
    ],
    defaultPlanChecklist: ['Low-salt DASH diet (<5g/day)', 'Home BP log morning/evening', 'Lipid & renal monitoring'],
  },
  {
    specialtyCode: 'dental',
    specialtyName: 'Dental & Oral Surgery',
    chiefComplaintPrompt: 'Toothache quadrant, thermal sensitivity, swelling, bleeding gums',
    historyChecklist: ['Cold/hot sensitivity', 'Bleeding on brushing', 'Anticoagulant / Diabetes status', 'Drug allergies'],
    examFields: [
      { key: 'tooth_chart', label: 'FDI Tooth Notation & Quadrant', placeholder: 'Tooth #36 / #46 — deep occlusal caries' },
      { key: 'percussion', label: 'Tenderness on Percussion (TOP)', placeholder: 'Mild TOP +ve on #36' },
      { key: 'gingiva', label: 'Periodontal & Gingival Status', placeholder: 'Mild calculus, no fluctuant abscess' },
      { key: 'occlusion', label: 'TMJ & Mouth Opening', placeholder: 'Adequate mouth opening (42 mm)' },
    ],
    defaultPlanChecklist: ['Warm saline rinses', 'IOPA X-ray review', 'Soft diet for 48 hrs'],
  },
];

export function buildStep3SeedData(
  patients: Patient[],
  appointments: Appointment[],
  services: Service[],
  priceVersions: PriceVersion[]
): {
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
  extraCharges: Charge[];
} {
  const today = new Date().toISOString().slice(0, 10);
  const twoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const tenDaysAgo = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);

  const specialtyTemplates: SpecialtyTemplate[] = (['ten-arogya', 'ten-surya'] as const).flatMap((tid) =>
    SPECIALTY_DEFS.map((def) => ({
      ...base(`tpl-${tid}-${def.specialtyCode}`, tid),
      ...def,
      isActive: true,
    }))
  );

  // Patient references from Arogya
  const pAarav = patients.find((p) => p.id === 'pat-arogya-1') ?? patients[0];
  const pDiya = patients.find((p) => p.id === 'pat-arogya-2') ?? patients[1];
  const pKishan = patients.find((p) => p.id === 'pat-arogya-3') ?? patients[2];
  // Ensure we also have a paediatric patient for paediatric growth chart + vaccine demo
  const pChild = patients.find((p) => p.id === 'pat-arogya-4') ?? patients[3];
  pChild.ageYears = 6;
  pChild.dob = new Date(Date.now() - 6 * 365.25 * 86400000).toISOString().slice(0, 10);
  pChild.guardianName = 'Harishbhai Jadeja';
  pChild.guardianRelation = 'Father';

  // Coded Allergies (synced to PatientBanner!)
  const allergies: AllergyRecord[] = [
    {
      ...base('alg-1', 'ten-arogya', 'usr-arogya-doc1'),
      patientId: pAarav.id,
      category: 'drug',
      substance: 'Penicillin',
      drugClass: 'penicillin',
      severity: 'severe',
      reaction: 'Generalized urticaria & facial angioedema',
      status: 'active',
      recordedByName: 'Dr. Kavita Deshmukh',
    },
    {
      ...base('alg-2', 'ten-arogya', 'usr-arogya-doc3'),
      patientId: pKishan.id,
      category: 'drug',
      substance: 'NSAID / Ibuprofen',
      drugClass: 'nsaid',
      severity: 'moderate',
      reaction: 'Bronchospasm & gastritis',
      status: 'active',
      recordedByName: 'Dr. Siddharth Nair',
    },
    {
      ...base('alg-3', 'ten-arogya', 'usr-arogya-doc1'),
      patientId: pDiya.id,
      category: 'drug',
      substance: 'Sulfa drugs',
      drugClass: 'sulfa',
      severity: 'mild',
      reaction: 'Maculopapular rash',
      status: 'active',
      recordedByName: 'Dr. Kavita Deshmukh',
    },
  ];
  pAarav.allergies = ['Penicillin (Severe)'];
  pKishan.allergies = ['NSAID / Ibuprofen (Moderate)'];
  pDiya.allergies = ['Sulfa drugs (Mild)'];

  const problems: ProblemListItem[] = [
    {
      ...base('prob-1', 'ten-arogya', 'usr-arogya-doc1'),
      patientId: pAarav.id,
      icd10Code: 'I10',
      title: 'Essential (primary) hypertension',
      status: 'chronic',
      onsetDate: '2023-06-15',
      notes: 'Controlled on Telmisartan 40 mg OD',
      recordedByName: 'Dr. Kavita Deshmukh',
    },
    {
      ...base('prob-2', 'ten-arogya', 'usr-arogya-doc1'),
      patientId: pAarav.id,
      icd10Code: 'E11.9',
      title: 'Type 2 diabetes mellitus without complications',
      status: 'chronic',
      onsetDate: '2024-01-10',
      notes: 'Diet + Metformin SR 500 BD',
      recordedByName: 'Dr. Kavita Deshmukh',
    },
    {
      ...base('prob-3', 'ten-arogya', 'usr-arogya-doc3'),
      patientId: pKishan.id,
      icd10Code: 'I25.1',
      title: 'Coronary artery disease (Post-PTCA LAD)',
      status: 'chronic',
      onsetDate: '2022-11-02',
      recordedByName: 'Dr. Siddharth Nair',
    },
  ];

  const vaccinations: VaccinationRecord[] = [
    {
      ...base('vac-1', 'ten-arogya', 'usr-arogya-doc2'),
      patientId: pChild.id,
      vaccineName: 'DPT Booster-1',
      doseLabel: 'Booster 1',
      administeredDate: '2025-02-14',
      lotNumber: 'SII-DPT-8841',
      site: 'Left anterolateral thigh / deltoid',
      nextDueDate: '2026-08-14',
      givenBy: 'Dr. Rohan Mehta',
    },
    {
      ...base('vac-2', 'ten-arogya', 'usr-arogya-doc2'),
      patientId: pChild.id,
      vaccineName: 'MR (Measles-Rubella) Dose 2',
      doseLabel: 'Dose 2',
      administeredDate: '2024-09-10',
      lotNumber: 'SII-MR-3029',
      site: 'Right upper arm SC',
      givenBy: 'Sister Lincy Thomas',
    },
    {
      ...base('vac-3', 'ten-arogya', 'usr-arogya-doc1'),
      patientId: pAarav.id,
      vaccineName: 'Influenza Quadrivalent (Seasonal)',
      doseLabel: 'Annual 2025-26',
      administeredDate: '2025-11-20',
      lotNumber: 'FLU-IN-7712',
      site: 'Left Deltoid IM',
      nextDueDate: '2026-11-20',
      givenBy: 'Sister Lincy Thomas',
    },
  ];

  const healthReadings: HealthReading[] = [
    { ...base('hr-1', 'ten-arogya', 'usr-arogya-doc1'), patientId: pAarav.id, recordedAt: `${thirtyDaysAgo}T09:30:00.000Z`, readingDate: thirtyDaysAgo, readingType: 'bp', bpSystolic: 146, bpDiastolic: 92, weightKg: 76.5, fastingGlucoseMgDl: 138, ppGlucoseMgDl: 192, notes: 'Before dose titration', recordedByName: 'Sister Lincy Thomas' },
    { ...base('hr-2', 'ten-arogya', 'usr-arogya-doc1'), patientId: pAarav.id, recordedAt: `${tenDaysAgo}T09:45:00.000Z`, readingDate: tenDaysAgo, readingType: 'bp', bpSystolic: 134, bpDiastolic: 84, weightKg: 75.4, fastingGlucoseMgDl: 124, ppGlucoseMgDl: 168, notes: 'Responding to Telmisartan', recordedByName: 'Sister Lincy Thomas' },
    { ...base('hr-3', 'ten-arogya', 'usr-arogya-doc1'), patientId: pAarav.id, recordedAt: `${today}T09:15:00.000Z`, readingDate: today, readingType: 'bp', bpSystolic: 128, bpDiastolic: 80, weightKg: 74.8, fastingGlucoseMgDl: 114, ppGlucoseMgDl: 152, notes: 'Clinic OPD check', recordedByName: 'Sister Lincy Thomas' },
    // Paediatric longitudinal growth readings
    { ...base('hr-c1', 'ten-arogya', 'usr-arogya-doc2'), patientId: pChild.id, recordedAt: '2024-04-01T10:00:00.000Z', readingDate: '2024-04-01', readingType: 'weight_height', weightKg: 16.4, heightCm: 103, notes: 'Age 4y checkup', recordedByName: 'Dr. Rohan Mehta' },
    { ...base('hr-c2', 'ten-arogya', 'usr-arogya-doc2'), patientId: pChild.id, recordedAt: '2025-04-01T10:00:00.000Z', readingDate: '2025-04-01', readingType: 'weight_height', weightKg: 18.6, heightCm: 109, notes: 'Age 5y checkup', recordedByName: 'Dr. Rohan Mehta' },
    { ...base('hr-c3', 'ten-arogya', 'usr-arogya-doc2'), patientId: pChild.id, recordedAt: `${today}T10:00:00.000Z`, readingDate: today, readingType: 'weight_height', weightKg: 20.5, heightCm: 115, notes: 'Age 6y OPD visit', recordedByName: 'Dr. Rohan Mehta' },
  ];

  // Link to seeded appointments
  const aptCompleted = appointments.find((a) => a.id === 'apt-ahm-hist-1') ?? appointments[0];
  const aptInConsult = appointments.find((a) => a.id === 'apt-ahm-2') ?? appointments[2];

  const encounters: Encounter[] = [
    {
      ...base('enc-seed-1', 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      appointmentId: aptCompleted.id,
      patientId: aptCompleted.patientId,
      patientName: aptCompleted.patientName,
      patientUhid: aptCompleted.patientUhid,
      doctorId: 'usr-arogya-doc1',
      doctorName: 'Dr. Kavita Deshmukh',
      specialtyCode: 'general_medicine',
      visitDate: twoDaysAgo,
      status: 'signed',
      subjective: 'Routine hypertension and diabetes follow-up; mild evening fatigue.',
      historyOfPresentIllness: 'Adherent to Telmisartan 40 mg OD and Metformin SR 500 BD. No chest pain or hypoglycaemia.',
      pastMedicalHistory: 'Essential HTN (3 yrs), Type 2 DM (2 yrs). Severe Penicillin allergy.',
      objective: 'BP 134/84 mmHg, Pulse 76 bpm, Afebrile, SpO2 99% RA.',
      examinationFindings: 'Cardiovascular S1/S2 normal; Chest B/L clear; no pedal oedema.',
      specialtyFields: {
        general: 'No pallor, icterus or cyanosis',
        cvs: 'S1 S2 normal, no murmur',
        rs: 'B/L air entry equal, clear',
        abdomen: 'Soft, non-tender',
      },
      assessment: 'Controlled Essential Hypertension & Type 2 Diabetes Mellitus.',
      plan: 'Continue current antihypertensive & OHA. Check HbA1c & KFT. Low-salt diet.',
      icd10Diagnoses: [
        { code: 'I10', title: 'Essential (primary) hypertension', isPrimary: true },
        { code: 'E11.9', title: 'Type 2 diabetes mellitus without complications', isPrimary: false },
      ],
      proceduresPerformed: [],
      followUpDate: today,
      followUpInstructions: 'Return with fasting sugar and KFT report.',
      signedBy: 'usr-arogya-doc1',
      signedByName: 'Dr. Kavita Deshmukh',
      signedAt: `${twoDaysAgo}T11:20:00.000Z`,
      addenda: [],
    },
    {
      ...base('enc-seed-2', 'ten-arogya', 'usr-arogya-resident'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      appointmentId: aptInConsult.id,
      patientId: aptInConsult.patientId,
      patientName: aptInConsult.patientName,
      patientUhid: aptInConsult.patientUhid,
      doctorId: 'usr-arogya-resident',
      doctorName: 'Dr. Pooja Kulkarni',
      specialtyCode: 'general_medicine',
      visitDate: today,
      status: 'pending_cosign',
      subjective: 'Dry cough and low-grade fever for 3 days; mild sore throat.',
      historyOfPresentIllness: 'Onset 3 days ago, evening rise to 100.2 F, no breathlessness.',
      pastMedicalHistory: 'Nil significant.',
      objective: 'Temp 99.6 F, Pulse 88 bpm, SpO2 98% RA.',
      examinationFindings: 'Mild pharyngeal congestion; chest auscultation clear.',
      specialtyFields: {
        general: 'Alert, mild malaise',
        cvs: 'S1 S2 normal',
        rs: 'No crepitations or rhonchi',
        abdomen: 'Soft',
      },
      assessment: 'Acute upper respiratory tract infection (viral URI).',
      plan: 'Symptomatic antipyretic, warm saline gargles, hydration. CBC if fever persists >4 days.',
      icd10Diagnoses: [{ code: 'J06.9', title: 'Acute upper respiratory infection, unspecified', isPrimary: true }],
      proceduresPerformed: [],
      cosignRequestedToDoctorId: 'usr-arogya-doc1',
      cosignRequestedToDoctorName: 'Dr. Kavita Deshmukh',
      addenda: [],
    },
  ];

  // Seed 1 clinical order with 1 matching Charge event
  const cbcSrv = services.find((s) => s.tenantId === 'ten-arogya' && s.code === 'LAB-CBC-01');
  const cbcPv = cbcSrv
    ? priceVersions.find((pv) => pv.serviceId === cbcSrv.id && pv.priceList === pAarav.payerClass && pv.isCurrent) ??
      priceVersions.find((pv) => pv.serviceId === cbcSrv.id && pv.priceList === 'cash' && pv.isCurrent)
    : undefined;

  const ordId = 'ord-seed-1';
  const sourceRef = `order:${ordId}`;
  const chgId = 'chg-ord-seed-1';

  const clinicalOrders: ClinicalOrder[] = [
    {
      ...base(ordId, 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      orderNumber: 'ORD-AHM/2026-27/00001',
      encounterId: 'enc-seed-1',
      appointmentId: aptCompleted.id,
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      orderedByDoctorId: 'usr-arogya-doc1',
      orderedByDoctorName: 'Dr. Kavita Deshmukh',
      orderType: 'lab',
      serviceId: cbcSrv?.id,
      serviceName: cbcSrv?.name ?? 'Complete Blood Count (CBC with ESR)',
      priority: 'routine',
      clinicalIndication: 'Baseline workup with HbA1c & annual screening',
      status: 'completed',
      chargeId: chgId,
      sourceRef,
    },
  ];

  const extraCharges: Charge[] = [
    {
      ...base(chgId, 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      patientId: pAarav.id,
      appointmentId: aptCompleted.id,
      sourceRef,
      serviceId: cbcSrv?.id ?? 'srv-cbc',
      serviceName: cbcSrv?.name ?? 'Complete Blood Count (CBC with ESR)',
      priceVersionId: cbcPv?.id,
      priceList: pAarav.payerClass,
      quantity: 1,
      unitPricePaise: cbcPv?.amountPaise ?? 45000,
      gstPercent: cbcSrv?.gstPercent ?? 0,
      totalPaise: cbcPv?.amountPaise ?? 45000,
      description: `Clinical Order ORD-AHM/2026-27/00001 (${pAarav.payerClass.toUpperCase()} tariff)`,
      status: 'unbilled',
    },
  ];

  // Seed Prescription (signed, with verificationToken & digest)
  const rxToken1 = 'rx-verify-ahm-00001';
  const rxSignedAt = `${twoDaysAgo}T11:22:00.000Z`;
  const prescriptions: Prescription[] = [
    {
      ...base('rx-seed-1', 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      rxNumber: 'RX-AHM/2026-27/00001',
      encounterId: 'enc-seed-1',
      appointmentId: aptCompleted.id,
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      doctorId: 'usr-arogya-doc1',
      doctorName: 'Dr. Kavita Deshmukh',
      doctorQualification: 'MD (General Medicine) · Reg. G-18492',
      status: 'signed',
      items: [
        {
          id: 'rxi-1',
          drugId: 'drg-25',
          genericName: 'Telmisartan',
          brandName: 'Telma 40',
          drugClass: 'ARB Antihypertensive',
          allergyGroup: 'arb',
          dose: '1 tab (40 mg)',
          frequency: 'OD',
          durationDays: 30,
          route: 'Oral',
          timingInstruction: 'After Food',
          notes: 'Morning after breakfast',
        },
        {
          id: 'rxi-2',
          drugId: 'drg-29',
          genericName: 'Metformin',
          brandName: 'Glycomet SR 500',
          drugClass: 'Biguanide Antidiabetic',
          allergyGroup: 'biguanide',
          dose: '1 tab (500 mg)',
          frequency: 'BD',
          durationDays: 30,
          route: 'Oral',
          timingInstruction: 'After Food',
        },
      ],
      generalAdvice: 'Low-salt, low-glycaemic diet. Walk 30 mins daily. Monitor home BP.',
      followUpDate: today,
      printLanguage: 'en',
      alertOverrides: [],
      verificationToken: rxToken1,
      signatureDigest: computeSignatureDigest(['RX-AHM/2026-27/00001', 'usr-arogya-doc1', rxSignedAt]),
      signedBy: 'usr-arogya-doc1',
      signedByName: 'Dr. Kavita Deshmukh',
      signedAt: rxSignedAt,
      addenda: [],
    },
  ];

  const prescriptionTemplates: PrescriptionTemplate[] = [
    {
      ...base('rxtpl-1', 'ten-arogya', 'usr-arogya-doc1'),
      doctorId: 'usr-arogya-doc1',
      name: 'Viral URI Adult Protocol',
      specialtyCode: 'general_medicine',
      isFavourite: true,
      generalAdvice: 'Steam inhalation twice daily, warm saline gargles, adequate oral fluids.',
      items: [
        {
          drugId: 'drg-1',
          genericName: 'Paracetamol',
          brandName: 'Dolo 650',
          drugClass: 'Analgesic / Antipyretic',
          allergyGroup: 'paracetamol',
          dose: '1 tab',
          frequency: 'SOS',
          durationDays: 3,
          route: 'Oral',
          timingInstruction: 'After Food',
          notes: 'For fever > 100 F or body ache',
        },
        {
          drugId: 'drg-41',
          genericName: 'Levocetirizine + Montelukast',
          brandName: 'Montair-LC',
          drugClass: 'Antihistamine + Leukotriene Antagonist',
          allergyGroup: 'antihistamine',
          dose: '1 tab',
          frequency: 'HS',
          durationDays: 5,
          route: 'Oral',
          timingInstruction: 'At Bedtime',
        },
      ],
    },
    {
      ...base('rxtpl-2', 'ten-arogya', 'usr-arogya-doc3'),
      doctorId: 'usr-arogya-doc3',
      name: 'Post-PTCA Dual Antiplatelet + Statin',
      specialtyCode: 'cardiology',
      isFavourite: true,
      generalAdvice: 'Do not stop antiplatelets without cardiologist review. Immediate ER if chest pain.',
      items: [
        {
          drugId: 'drg-20',
          genericName: 'Aspirin',
          brandName: 'Ecosprin 75',
          drugClass: 'Antiplatelet / Salicylate',
          allergyGroup: 'nsaid',
          dose: '1 tab',
          frequency: 'OD',
          durationDays: 30,
          route: 'Oral',
          timingInstruction: 'After Food',
        },
        {
          drugId: 'drg-21',
          genericName: 'Clopidogrel',
          brandName: 'Clopilet 75',
          drugClass: 'Antiplatelet',
          allergyGroup: 'antiplatelet',
          dose: '1 tab',
          frequency: 'OD',
          durationDays: 30,
          route: 'Oral',
          timingInstruction: 'After Food',
        },
        {
          drugId: 'drg-22',
          genericName: 'Atorvastatin',
          brandName: 'Atorva 20',
          drugClass: 'Statin',
          allergyGroup: 'statin',
          dose: '1 tab',
          frequency: 'HS',
          durationDays: 30,
          route: 'Oral',
          timingInstruction: 'At Bedtime',
        },
      ],
    },
  ];

  const clinicalDocuments: ClinicalDocument[] = [
    {
      ...base('cdoc-seed-1', 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      documentNumber: 'DOC-AHM/2026-27/00001',
      docType: 'medical_certificate',
      encounterId: 'enc-seed-1',
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      doctorId: 'usr-arogya-doc1',
      doctorName: 'Dr. Kavita Deshmukh',
      title: 'Medical Fitness Certificate',
      diagnosisSummary: 'Controlled Hypertension & Type 2 Diabetes (Routine Review)',
      body: 'This is to certify that Mr. Aarav Vyas was examined at Arogya Multispecialty Hospital OPD and is medically fit to resume regular office duties.',
      fitnessStatus: 'fit',
      status: 'signed',
      signedBy: 'usr-arogya-doc1',
      signedByName: 'Dr. Kavita Deshmukh',
      signedAt: `${twoDaysAgo}T11:25:00.000Z`,
      addenda: [],
    },
  ];

  const labResults: LabDiagnosticResult[] = [
    {
      ...base('res-seed-1', 'ten-arogya', 'usr-arogya-path'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      orderId: ordId,
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      doctorId: 'usr-arogya-doc1',
      testName: 'Complete Blood Count (CBC with ESR)',
      category: 'lab',
      resultSummary: 'Hb 13.8 g/dL · WBC 7,400 /uL · Platelets 2.45 L/uL · ESR 14 mm/hr',
      referenceRange: 'Hb 13-17 g/dL · WBC 4,000-11,000 /uL',
      resultStatus: 'final',
      isCritical: false,
      reportedAt: `${twoDaysAgo}T16:10:00.000Z`,
      reportedByName: 'Dr. Ananya Banerjee',
    },
    {
      ...base('res-seed-2', 'ten-arogya', 'usr-arogya-path'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      patientId: pKishan.id,
      patientName: pKishan.fullName,
      patientUhid: pKishan.uhid,
      doctorId: 'usr-arogya-doc1',
      testName: 'Troponin-I Quantitative (High Sensitivity)',
      category: 'lab',
      resultSummary: 'Troponin-I: 185 ng/L (CRITICALLY ELEVATED)',
      referenceRange: '< 19 ng/L',
      resultStatus: 'final',
      isCritical: true,
      reportedAt: `${today}T08:40:00.000Z`,
      reportedByName: 'Dr. Ananya Banerjee',
    },
    {
      ...base('res-seed-3', 'ten-arogya', 'usr-arogya-path'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      patientId: pDiya.id,
      patientName: pDiya.fullName,
      patientUhid: pDiya.uhid,
      doctorId: 'usr-arogya-doc1',
      testName: 'Serum Potassium (K+) — KFT Panel',
      category: 'lab',
      resultSummary: 'Serum K+: 6.3 mEq/L (CRITICAL HYPERKALAEMIA)',
      referenceRange: '3.5 - 5.1 mEq/L',
      resultStatus: 'final',
      isCritical: true,
      reportedAt: `${today}T09:05:00.000Z`,
      reportedByName: 'Dr. Ananya Banerjee',
    },
  ];

  return {
    specialtyTemplates,
    encounters,
    allergies,
    problems,
    vaccinations,
    healthReadings,
    clinicalOrders,
    prescriptions,
    prescriptionTemplates,
    clinicalDocuments,
    labResults,
    extraCharges,
  };
}

export function isSupportedSpecialty(code: string): code is SpecialtyCode {
  return SPECIALTY_DEFS.some((s) => s.specialtyCode === code);
}
