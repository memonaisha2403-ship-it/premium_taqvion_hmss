import type {
  AbdmCareContext,
  AbdmConsentArtefact,
  DpdpBreachRecord,
  DpdpNotice,
  DpdpPrincipalRequest,
  DpdpRetentionRule,
  OfflineQueueItem,
} from '../types/compliance';
import type { Patient } from '../types/patient';

const SEED_TS = '2026-04-12T10:00:00.000Z';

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

export const DPDP_STANDALONE_NOTICES: DpdpNotice[] = [
  {
    id: 'dpdp-notice-clinical',
    purposeCode: 'clinical_care',
    version: 'v1.0-draft',
    title: {
      en: 'Clinical Care & Electronic Medical Record Notice',
      hi: 'चिकित्सा उपचार एवं इलेक्ट्रॉनिक मेडिकल रिकॉर्ड सूचना',
      gu: 'તબીબી સારવાર અને ઇલેક્ટ્રોનિક મેડિકલ રેકોર્ડ નોટિસ',
    },
    purposeSummary: {
      en: 'We collect your identity, clinical history, vitals, examination notes, and prescriptions strictly to provide medical diagnosis and treatment.',
      hi: 'हम आपकी पहचान, चिकित्सा इतिहास, वाइटल्स, जांच नोट्स और पर्चे केवल चिकित्सा निदान और उपचार प्रदान करने के लिए एकत्र करते हैं।',
      gu: 'અમે તમારી ઓળખ, તબીબી ઇતિહાસ, વાઇટલ્સ, તપાસ નોંધો અને પ્રિસ્ક્રિપ્શન ફક્ત તબીબી નિદાન અને સારવાર આપવા માટે એકત્રિત કરીએ છીએ.',
    },
    dataCategories: {
      en: ['Demographics & UHID', 'Clinical Notes & Diagnoses', 'Allergies & Prescriptions', 'Vitals & Encounter Summary'],
      hi: ['जनसांख्यिकी और UHID', 'क्लिनिकल नोट्स व निदान', 'एलर्जी और दवा पर्चे', 'वाइटल्स और विज़िट सारांश'],
      gu: ['વસ્તી વિષયક માહિતી અને UHID', 'ક્લિનિકલ નોંધો અને નિદાન', 'એલર્જી અને પ્રિસ્ક્રિપ્શન', 'વાઇટલ્સ અને મુલાકાત સારાંશ'],
    },
    retentionSummary: {
      en: 'Retained per hospital schedule (default 5 years OPD/IPD; statutory MLC/tax/minor holds override early erasure).',
      hi: 'अस्पताल अनुसूची के अनुसार सुरक्षित (सामान्य ओपीडी/आईपीडी 5 वर्ष; वैधानिक MLC/कर/नाबालिग रिकॉर्ड अपवाद लागू)।',
      gu: 'હોસ્પિટલના સમયપત્રક મુજબ જાળવણી (સામાન્ય OPD/IPD 5 વર્ષ; કાયદેસર MLC/ટેક્સ/સગીર હોલ્ડ્સ લાગુ પડશે).',
    },
    rightsSummary: {
      en: 'You may request access, correction, erasure (subject to legal retention holds), or withdraw non-statutory consent anytime.',
      hi: 'आप कभी भी डेटा देखने, सुधार, विलोपन (वैधानिक अवरोध के अधीन) का अनुरोध कर सकते हैं या सहमति वापस ले सकते हैं।',
      gu: 'તમે ગમે ત્યારે ડેટાની પહોંચ, સુધારો, નાબૂદી (કાયદેસર જાળવણી અપવાદને આધીન) વિનંતી કરી શકો છો અથવા સંમતિ પાછી ખેંચી શકો છો.',
    },
    grievanceOfficerLine: {
      en: 'Hospital Data Protection Grievance Desk: dpo-desk@arogyacare.in · +91-79-2640-1100 (UNVERIFIED template)',
      hi: 'डेटा संरक्षण शिकायत डेस्क: dpo-desk@arogyacare.in · +91-79-2640-1100 (असत्यापित टेम्पलेट)',
      gu: 'ડેટા પ્રોટેક્શન ફરિયાદ ડેસ્ક: dpo-desk@arogyacare.in · +91-79-2640-1100 (UNVERIFIED ટેમ્પ્લેટ)',
    },
    isUnverifiedNote: 'UNVERIFIED: Legal review against final DPDP Rules & clinical retention statutes required prior to production go-live.',
  },
  {
    id: 'dpdp-notice-diagnostics',
    purposeCode: 'diagnostics_pharmacy',
    version: 'v1.0-draft',
    title: {
      en: 'Laboratory, Radiology & Pharmacy Dispensing Notice',
      hi: 'प्रयोगशाला, रेडियोलॉजी और फार्मेसी वितरण सूचना',
      gu: 'લેબોરેટરી, રેડિયોલોજી અને ફાર્મસી વિતરણ નોટિસ',
    },
    purposeSummary: {
      en: 'Processing diagnostic test samples, imaging reports, and Schedule H/H1/X pharmacy dispensing strictly for ordered clinical care.',
      hi: 'आदेशित उपचार के लिए लैब नमूने, रेडियोलॉजी रिपोर्ट और शेड्यूल H/H1/X दवा वितरण डेटा का प्रसंस्करण।',
      gu: 'તબીબી સારવાર માટે લેબ સેમ્પલ, રેડિયોલોજી રિપોર્ટ અને શેડ્યૂલ H/H1/X દવાના વિતરણની પ્રક્રિયા.',
    },
    dataCategories: {
      en: ['Specimen & Accession Logs', 'Validated Lab & Radiology Reports', 'Dispensed Batch & Narcotic Registers'],
      hi: ['नमूना और एक्सेशन लॉग', 'सत्यापित लैब/रेडियोलॉजी रिपोर्ट', 'दवा बैच एवं नारकोटिक रजिस्टर'],
      gu: ['સેમ્પલ અને એક્સેશન લોગ', 'માન્ય લેબ/રેડિયોલોજી રિપોર્ટ', 'દવા બેચ અને નાર્કોટિક રજિસ્ટર'],
    },
    retentionSummary: {
      en: 'Lab QC and narcotic registers follow statutory audit schedules; verified reports remain linked to patient UHID.',
      hi: 'लैब QC और नारकोटिक रजिस्टर वैधानिक ऑडिट अनुसूची के अनुसार रखे जाते हैं।',
      gu: 'લેબ QC અને નાર્કોટિક રજિસ્ટર કાયદેસર ઓડિટ સમયપત્રક મુજબ જાળવવામાં આવે છે.',
    },
    rightsSummary: {
      en: 'Signed diagnostic reports cannot be silently altered; factual demographic corrections can be requested.',
      hi: 'हस्ताक्षरित जांच रिपोर्ट बदली नहीं जा सकती; जनसांख्यिकीय सुधार का अनुरोध किया जा सकता है।',
      gu: 'સહી થયેલા રિપોર્ટ્સ બદલી શકાતા નથી; વસ્તી વિષયક સુધારા માટે વિનંતી કરી શકાય છે.',
    },
    grievanceOfficerLine: {
      en: 'Diagnostics & Pharmacy Privacy Contact: quality-desk@arogyacare.in (UNVERIFIED template)',
      hi: 'डायग्नोस्टिक्स गोपनीयता संपर्क: quality-desk@arogyacare.in (असत्यापित टेम्पलेट)',
      gu: 'ડાયગ્નોસ્ટિક્સ પ્રાઇવસી સંપર્ક: quality-desk@arogyacare.in (UNVERIFIED ટેમ્પ્લેટ)',
    },
    isUnverifiedNote: 'UNVERIFIED: Pending hospital legal counsel sign-off.',
  },
  {
    id: 'dpdp-notice-billing',
    purposeCode: 'billing_tpa',
    version: 'v1.0-draft',
    title: {
      en: 'Billing, GST Accounting & TPA Insurance Claim Notice',
      hi: 'बिलिंग, GST लेखा और TPA बीमा दावा सूचना',
      gu: 'બિલિંગ, GST એકાઉન્ટિંગ અને TPA વીમા દાવા નોટિસ',
    },
    purposeSummary: {
      en: 'Issuing GST tax invoices, receipts, credit notes, and sharing claim-relevant bills with your chosen TPA/insurer.',
      hi: 'GST बिल, रसीदें, क्रेडिट नोट जारी करना और आपके चुने हुए TPA/बीमाकर्ता को दावा-संबंधी दस्तावेज़ साझा करना।',
      gu: 'GST બિલ, રસીદો, ક્રેડિટ નોટ્સ જારી કરવા અને તમારા પસંદ કરેલા TPA/વીમા કંપની સાથે દાવાના દસ્તાવેજો શેર કરવા.',
    },
    dataCategories: {
      en: ['GST Invoices & Receipts', 'Policy Number & Pre-Auth Documents', 'Discharge Bill Summary'],
      hi: ['GST बिल और रसीदें', 'पॉलिसी नंबर और प्री-ऑथ दस्तावेज़', 'डिस्चार्ज बिल सारांश'],
      gu: ['GST બિલ અને રસીદો', 'પોલિસી નંબર અને પ્રી-ઓથ દસ્તાવેજો', 'ડિસ્ચાર્જ બિલ સારાંશ'],
    },
    retentionSummary: {
      en: 'Statutory GST & accounting books are retained for 8 financial years and are exempt from early erasure.',
      hi: 'वैधानिक GST और लेखा रिकॉर्ड 8 वित्तीय वर्षों तक सुरक्षित रखे जाते हैं और समयपूर्व विलोपन से मुक्त हैं।',
      gu: 'કાયદેસર GST અને એકાઉન્ટિંગ રેકોર્ડ 8 નાણાકીય વર્ષ સુધી જાળવવામાં આવે છે અને અકાળે નાબૂદીથી મુક્ત છે.',
    },
    rightsSummary: {
      en: 'You can revoke TPA/communication sharing prospectively; issued invoices remain preserved for tax law.',
      hi: 'आप भविष्य के लिए TPA साझाकरण सहमति वापस ले सकते हैं; जारी बिल कर कानून के तहत सुरक्षित रहेंगे।',
      gu: 'તમે ભવિષ્ય માટે TPA શેરિંગ સંમતિ પાછી ખેંચી શકો છો; જારી કરાયેલા બિલો કર કાયદા હેઠળ જળવાઈ રહેશે.',
    },
    grievanceOfficerLine: {
      en: 'Billing & TPA Grievance Contact: accounts-desk@arogyacare.in (UNVERIFIED template)',
      hi: 'बिलिंग शिकायत संपर्क: accounts-desk@arogyacare.in (असत्यापित टेम्पलेट)',
      gu: 'બિલિંગ ફરિયાદ સંપર્ક: accounts-desk@arogyacare.in (UNVERIFIED ટેમ્પ્લેટ)',
    },
    isUnverifiedNote: 'UNVERIFIED: Statutory tax retention horizon must be confirmed by chartered accountant.',
  },
  {
    id: 'dpdp-notice-guardian',
    purposeCode: 'guardian_minor',
    version: 'v1.0-draft',
    title: {
      en: "Children's Data (<18 Years) & Verifiable Guardian Consent Notice",
      hi: 'बच्चों का डेटा (<18 वर्ष) एवं अभिभावक सहमति सूचना',
      gu: 'બાળકોનો ડેટા (<18 વર્ષ) અને વાલી સંમતિ નોટિસ',
    },
    purposeSummary: {
      en: 'Processing personal data of patients under 18 years strictly with verifiable parent/lawful guardian consent, without behavioural tracking or targeted promotion.',
      hi: '18 वर्ष से कम उम्र के रोगियों का डेटा केवल सत्यापित माता-पिता/कानूनी अभिभावक की सहमति से, बिना किसी ट्रैकिंग या विज्ञापन के उपयोग किया जाता है।',
      gu: '18 વર્ષથી ઓછી ઉંમરના દર્દીઓનો ડેટા માત્ર ચકાસાયેલ માતાપિતા/કાયદેસર વાલીની સંમતિથી જ, કોઈપણ ટ્રેકિંગ કે જાહેરાત વિના વપરાય છે.',
    },
    dataCategories: {
      en: ['Minor Demographics & Guardian Identity', 'Paediatric Growth & Immunisation Records', 'Care Encounters'],
      hi: ['नाबालिग विवरण और अभिभावक पहचान', 'बाल विकास व टीकाकरण रिकॉर्ड', 'उपचार परामर्श'],
      gu: ['સગીરની વિગતો અને વાલીની ઓળખ', 'બાળ વિકાસ અને રસીકરણ રેકોર્ડ', 'સારવાર મુલાકાત'],
    },
    retentionSummary: {
      en: 'Paediatric & immunisation records are retained per hospital retention schedule (configured default: up to age 21 or statutory minimum).',
      hi: 'बाल चिकित्सा और टीकाकरण रिकॉर्ड अस्पताल नीति के अनुसार (डिफ़ॉल्ट: 21 वर्ष की आयु तक) सुरक्षित रखे जाते हैं।',
      gu: 'બાળરોગ અને રસીકરણ રેકોર્ડ હોસ્પિટલ નીતિ મુજબ (ડિફોલ્ટ: 21 વર્ષની ઉંમર સુધી) જાળવવામાં આવે છે.',
    },
    rightsSummary: {
      en: 'The parent or lawful guardian may exercise access, correction, or consent withdrawal rights on behalf of the child.',
      hi: 'माता-पिता या कानूनी अभिभावक बच्चे की ओर से डेटा पहुंच, सुधार या सहमति वापसी का अधिकार उपयोग कर सकते हैं।',
      gu: 'માતાપિતા અથવા કાયદેસર વાલી બાળક વતી પહોંચ, સુધારો અથવા સંમતિ પાછી ખેંચવાના અધિકારો વાપરી શકે છે.',
    },
    grievanceOfficerLine: {
      en: 'Paediatric Privacy Contact: paeds-privacy@arogyacare.in (UNVERIFIED template)',
      hi: 'बाल गोपनीयता संपर्क: paeds-privacy@arogyacare.in (असत्यापित टेम्पलेट)',
      gu: 'બાળ પ્રાઇવસી સંપર્ક: paeds-privacy@arogyacare.in (UNVERIFIED ટેમ્પ્લેટ)',
    },
    isUnverifiedNote: 'UNVERIFIED: Verifiable guardian mechanism relies on demo demographic check; Aadhaar/DigiLocker e-Sign is NOT integrated.',
  },
];

export function buildStep10SeedData(patients: Patient[]): {
  extraMinorPatients: Patient[];
  abdmCareContexts: AbdmCareContext[];
  abdmConsentArtefacts: AbdmConsentArtefact[];
  dpdpRequests: DpdpPrincipalRequest[];
  dpdpBreachLogs: DpdpBreachRecord[];
  dpdpRetentionRules: DpdpRetentionRule[];
  offlineSyncQueue: OfflineQueueItem[];
} {
  // Seed one minor patient under 18 (for guardian consent workflow)
  const minorPatient: Patient = {
    ...base('pat-arogya-minor1', 'ten-arogya'),
    hospitalId: 'hosp-arogya-1',
    branchId: 'br-ahm',
    uhid: 'AHM/2026-27/00090',
    fullName: 'Vivaan Patel (Minor)',
    sex: 'M',
    dob: '2018-06-15',
    ageYears: 8,
    mobile: '9825099001',
    city: 'Ahmedabad',
    pinCode: '380009',
    bloodGroup: 'B+',
    guardianName: 'Aarav Vyas (Father)',
    guardianRelation: 'Father',
    allergies: [],
    alerts: ['Paediatric — Verifiable Guardian Consent Required (DPDP)'],
    payerClass: 'cash',
    isRestrictedScope: false,
  };

  const p1 = patients[0];
  const p2 = patients[1] ?? patients[0];
  const suryaPat = patients.find((p) => p.tenantId === 'ten-surya') ?? patients[0];

  const abdmCareContexts: AbdmCareContext[] = [
    {
      ...base('abdm-cc-1', 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      abhaNumber: p1.abhaNumber ?? '91-4421-8801-1000',
      abhaAddress: p1.abhaAddress ?? 'aarav.vyas@abdm',
      careContextReference: `CC-${p1.uhid}-OPD-202604`,
      displayTitle: 'General Medicine OPD Visit — Hypertension & Diabetes Review',
      linkedStatus: 'sandbox_pending',
      hipEndpointMarker: 'UNVERIFIED (/v0.5/links/link/add-contexts)',
      isUnverified: true,
      linkedAt: '2026-04-08T10:30:00.000Z',
    },
    {
      ...base('abdm-cc-2', 'ten-arogya', 'usr-arogya-path'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      abhaNumber: p1.abhaNumber ?? '91-4421-8801-1000',
      abhaAddress: p1.abhaAddress ?? 'aarav.vyas@abdm',
      careContextReference: `CC-${p1.uhid}-LAB-202604`,
      displayTitle: 'Pathology Diagnostics — CBC & HbA1c Released Report',
      linkedStatus: 'draft',
      hipEndpointMarker: 'UNVERIFIED (/v0.5/links/link/add-contexts)',
      isUnverified: true,
      linkedAt: '2026-04-09T14:15:00.000Z',
    },
    {
      ...base('abdm-cc-surya-1', 'ten-surya', 'usr-surya-owner'),
      hospitalId: 'hosp-surya-1',
      branchId: 'br-pun',
      patientId: suryaPat.id,
      patientName: suryaPat.fullName,
      patientUhid: suryaPat.uhid,
      abhaNumber: suryaPat.abhaNumber ?? '91-5531-7201-2000',
      careContextReference: `CC-${suryaPat.uhid}-CARD-202604`,
      displayTitle: 'Interventional Cardiology Outpatient Summary',
      linkedStatus: 'draft',
      hipEndpointMarker: 'UNVERIFIED (/v0.5/links/link/add-contexts)',
      isUnverified: true,
      linkedAt: '2026-04-10T11:00:00.000Z',
    },
  ];

  const abdmConsentArtefacts: AbdmConsentArtefact[] = [
    {
      ...base('abdm-ca-1', 'ten-arogya', 'usr-arogya-doc1'),
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      artefactId: 'ART-SBX-2026-000184',
      hiecmHandle: 'aarav.vyas@sbx (UNVERIFIED)',
      purposeCode: 'CAREMGT',
      purposeLabel: 'Care Management',
      hiTypes: ['OPConsultation', 'Prescription', 'DiagnosticReport'],
      status: 'granted',
      dateRangeFrom: '2026-01-01',
      dateRangeTo: '2026-12-31',
      expiryAt: '2026-12-31T18:29:59.000Z',
      verificationNote: 'UNVERIFIED: Local placeholder artefact — not signed by NHA ABDM HIE-CM.',
      isUnverified: true,
    },
    {
      ...base('abdm-ca-2', 'ten-arogya', 'usr-arogya-rec'),
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      artefactId: 'ART-SBX-2026-000199',
      hiecmHandle: 'diya.parmar@sbx (UNVERIFIED)',
      purposeCode: 'HPAYMT',
      purposeLabel: 'Health Insurance / Claims Verification',
      hiTypes: ['DischargeSummary', 'DiagnosticReport'],
      status: 'requested',
      dateRangeFrom: '2026-03-01',
      dateRangeTo: '2026-06-30',
      expiryAt: '2026-06-30T18:29:59.000Z',
      verificationNote: 'UNVERIFIED: Awaiting ABDM HIE-CM sandbox webhook callback.',
      isUnverified: true,
    },
  ];

  const dpdpRetentionRules: DpdpRetentionRule[] = [
    ...(['ten-arogya', 'ten-surya'] as const).flatMap((tid) => [
      {
        ...base(`ret-${tid}-opd`, tid),
        categoryCode: 'opd_records' as const,
        categoryLabel: 'OPD Clinical Notes & Prescriptions',
        retentionYears: 5,
        legalBasisNote: 'Hospital clinical continuity schedule (NMC/clinical practice guideline baseline — configurable).',
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true as const,
      },
      {
        ...base(`ret-${tid}-ipd`, tid),
        categoryCode: 'ipd_records' as const,
        categoryLabel: 'IPD Case Sheets, MAR & Discharge Summaries',
        retentionYears: 5,
        legalBasisNote: 'Inpatient medical record retention (Hospital Policy — configurable).',
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true as const,
      },
      {
        ...base(`ret-${tid}-mlc`, tid),
        categoryCode: 'mlc_medico_legal' as const,
        categoryLabel: 'Medico-Legal (MLC), ER Trauma & Death Records',
        retentionYears: 10,
        legalBasisNote: 'UNVERIFIED statutory minimum — judicial / police MLC records must not be erased while under legal hold.',
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true as const,
      },
      {
        ...base(`ret-${tid}-billing`, tid),
        categoryCode: 'billing_gst' as const,
        categoryLabel: 'GST Tax Invoices, Credit Notes & Ledger',
        retentionYears: 8,
        legalBasisNote: 'UNVERIFIED: CGST/Income Tax books retention window.',
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true as const,
      },
      {
        ...base(`ret-${tid}-paed`, tid),
        categoryCode: 'paediatric_minor' as const,
        categoryLabel: 'Paediatric & Minor (<18y) Care Records',
        retentionYears: 18,
        minorRuleNote: 'Retain until minor attains age 21 or configured retention years, whichever is later.',
        legalBasisNote: 'DPDP Section 9 guardian protection + paediatric continuity.',
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true as const,
      },
      {
        ...base(`ret-${tid}-audit`, tid),
        categoryCode: 'audit_logs' as const,
        categoryLabel: 'Immutable Security & Access Audit Trail',
        retentionYears: 7,
        legalBasisNote: 'Security & accountability logs are append-only.',
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true as const,
      },
    ]),
  ];

  const dpdpRequests: DpdpPrincipalRequest[] = [
    {
      ...base('dpdp-req-1', 'ten-arogya', 'usr-arogya-patient'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      requestNumber: 'DPDP/AHM/2026-27/00001',
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      isMinor: false,
      guardianVerified: true,
      requestType: 'access',
      details: 'Requesting consolidated summary of stored clinical records, consents, and billing disclosures.',
      status: 'submitted',
      retentionHolds: [],
    },
    {
      ...base('dpdp-req-2', 'ten-arogya', 'usr-arogya-rec'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      requestNumber: 'DPDP/AHM/2026-27/00002',
      patientId: minorPatient.id,
      patientName: minorPatient.fullName,
      patientUhid: minorPatient.uhid,
      isMinor: true,
      guardianName: 'Aarav Vyas (Father)',
      guardianVerified: true,
      requestType: 'correction',
      details: 'Update emergency contact city spelling for paediatric profile.',
      correctionField: 'city',
      correctionNewValue: 'Ahmedabad West',
      status: 'submitted',
      retentionHolds: [],
    },
  ];

  const dpdpBreachLogs: DpdpBreachRecord[] = [
    {
      ...base('breach-1', 'ten-arogya', 'usr-arogya-admin'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      incidentNumber: 'SEC-INC/AHM/2026-27/00001',
      title: 'Misdirected OPD Prescription Print Pickup (Contained at Desk)',
      discoveredAt: '2026-04-06T12:20:00.000Z',
      category: 'misdirected_print_or_message',
      severity: 'low',
      affectedPatientCount: 1,
      dataCategoriesExposed: ['Patient Name', 'OPD Rx Printout'],
      rootCause: 'Shared reception printer tray picked up without UHID barcode verification.',
      containmentActions: 'Retrieved physical printout within 3 minutes before patient exited; retrained counter staff.',
      dpbReportingDeadlineNote: 'UNVERIFIED: Evaluate intimation threshold to Data Protection Board of India (DPB) & affected principal.',
      certInReportingNote: 'UNVERIFIED: Evaluate CERT-In 6-hour cyber incident reporting applicability per official directions.',
      status: 'contained',
      reportedByName: 'Meera Trivedi',
    },
  ];

  return {
    extraMinorPatients: [minorPatient],
    abdmCareContexts,
    abdmConsentArtefacts,
    dpdpRequests,
    dpdpBreachLogs,
    dpdpRetentionRules,
    offlineSyncQueue: [],
  };
}
