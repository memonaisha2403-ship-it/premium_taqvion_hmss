import type {
  TrainingGuideCategory,
  TrainingGuideLanguage,
  TrainingGuideResource,
  TrainingResourceType,
} from '../types/trainingAcademy';

export const EXHIBITION_CONTACT_INFO = {
  brandName: 'TAQVION HMS',
  website: 'taqvionhms.site',
  websiteUrl: 'https://taqvionhms.site',
  whatsapp: '7487861240',
  whatsappUrl: 'https://wa.me/917487861240',
  call: '8460768898',
  callHref: 'tel:+918460768898',
  email: 'taqvion91@gmail.com',
  emailHref: 'mailto:taqvion91@gmail.com',
} as const;

export const EXHIBITION_HIGHLIGHTS: {
  id: string;
  metric: string;
  title: string;
  subtitle: string;
}[] = [
  {
    id: 'modules',
    metric: '14+',
    title: 'Connected Departments',
    subtitle: 'OPD, IPD, ER, ICU, OT, Lab, Radiology, Pharmacy, Billing & 11 Support units.',
  },
  {
    id: 'smart-id',
    metric: '0 PHI',
    title: 'Opaque Smart Patient ID',
    subtitle: 'QR codes carry only an opaque reference token with full scan audit & revocation.',
  },
  {
    id: 'languages',
    metric: 'EN · HI · GU',
    title: 'Multilingual Patient Portal',
    subtitle: 'After-Care schedules, released reports, and privacy-safe WhatsApp templates.',
  },
  {
    id: 'discharge',
    metric: '7-Dept',
    title: 'Smart Discharge Center',
    subtitle: 'Weighted readiness meter, blocker alerts, signed summaries & follow-up reminders.',
  },
];

export const TRAINING_ROLE_OPTIONS: { code: string; label: string }[] = [
  { code: 'all', label: 'All Roles' },
  { code: 'reception', label: 'Reception' },
  { code: 'doctor', label: 'Doctor' },
  { code: 'resident', label: 'Resident' },
  { code: 'nurse', label: 'Nurse' },
  { code: 'lab_tech', label: 'Lab Tech' },
  { code: 'pathologist', label: 'Pathologist' },
  { code: 'pharmacist', label: 'Pharmacist' },
  { code: 'billing', label: 'Billing' },
  { code: 'tpa_desk', label: 'TPA Desk' },
  { code: 'hospital_admin', label: 'Hospital Admin' },
  { code: 'hospital_owner', label: 'Hospital Owner' },
];

export const TRAINING_CATEGORY_LABELS: Record<TrainingGuideCategory, string> = {
  patient_id: 'Smart Patient ID',
  opd_queue: 'Live Queue & TV',
  clinical_emr: 'Clinical EMR & Meet',
  diagnostics: 'Lab & Radiology',
  pharmacy: 'Pharmacy & Store',
  billing_qr: 'Billing & UPI QR',
  ipd_discharge: 'IPD & Discharge',
  admin_compliance: 'Admin & Compliance',
};

export const TRAINING_TYPE_LABELS: Record<TrainingResourceType, string> = {
  guide: 'Step-by-Step Guide',
  video: 'Training Video',
  manual: 'SOP Manual',
};

export const TRAINING_LANGUAGE_LABELS: Record<TrainingGuideLanguage, string> = {
  en: 'English',
  hi: 'हिन्दी',
  gu: 'ગુજરાતી',
};

export function isSafeExternalUrl(raw?: string): boolean {
  if (!raw || !raw.trim()) return true;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const DEFAULT_TS = '2026-01-01T00:00:00.000Z';

export const DEFAULT_TRAINING_GUIDES: TrainingGuideResource[] = [
  {
    id: 'builtin-guide-smart-id',
    tenantId: 'system',
    hospitalId: 'system',
    resourceType: 'guide',
    category: 'patient_id',
    targetRoles: ['reception', 'hospital_admin'],
    estimatedMinutes: 4,
    route: '/patients',
    content: {
      en: {
        title: 'Smart Patient ID & Opaque QR Check-In',
        summary: 'Register a synthetic patient, issue a printable Smart ID QR card, and practice secure desk scanning.',
        steps: [
          'Open Patient Directory and register a demo patient (never use real data in practice mode).',
          'Open the patient Smart ID card to print or download the opaque QR image.',
          'Use the QR Scanner modal at Reception or fall back to manual UHID/name search.',
          'Review the Scan Audit tab to confirm every authorized scan is logged.',
        ],
      },
      hi: {
        title: 'स्मार्ट रोगी आईडी और सुरक्षित QR चेक-इन',
        summary: 'डेमो रोगी का पंजीकरण करें, प्रिंट करने योग्य स्मार्ट आईडी QR कार्ड जारी करें और सुरक्षित स्कैनिंग सीखें।',
        steps: [
          'रोगी निर्देशिका खोलें और अभ्यास के लिए केवल डेमो रोगी जोड़ें।',
          'स्मार्ट आईडी कार्ड खोलकर QR प्रिंट या डाउनलोड करें।',
          'रिसेप्शन पर QR स्कैनर का उपयोग करें या UHID/नाम से खोजें।',
          'स्कैन ऑडिट टैब में हर स्कैन का रिकॉर्ड जांचें।',
        ],
      },
      gu: {
        title: 'સ્માર્ટ દર્દી આઈડી અને સુરક્ષિત QR ચેક-ઇન',
        summary: 'ડેમો દર્દીની નોંધણી કરો, પ્રિન્ટ કરી શકાય તેવું સ્માર્ટ આઈડી QR કાર્ડ બનાવો અને સુરક્ષિત સ્કેનિંગ શીખો.',
        steps: [
          'દર્દી ડિરેક્ટરી ખોલો અને પ્રેક્ટિસ માટે ફક્ત ડેમો દર્દી ઉમેરો.',
          'સ્માર્ટ આઈડી કાર્ડ ખોલી QR પ્રિન્ટ અથવા ડાઉનલોડ કરો.',
          'રિસેપ્શન પર QR સ્કેનર વાપરો અથવા UHID/નામથી શોધો.',
          'સ્કેન ઓડિટ ટેબમાં દરેક અધિકૃત સ્કેનનો લોગ તપાસો.',
        ],
      },
    },
    isCustom: false,
    isPublished: true,
    createdAt: DEFAULT_TS,
    createdBy: 'system',
    updatedAt: DEFAULT_TS,
    updatedBy: 'system',
    version: 1,
    deletedAt: null,
  },
  {
    id: 'builtin-guide-queue-tv',
    tenantId: 'system',
    hospitalId: 'system',
    resourceType: 'guide',
    category: 'opd_queue',
    targetRoles: ['reception', 'nurse'],
    estimatedMinutes: 3,
    route: '/opd/waiting-board',
    content: {
      en: {
        title: 'Live Doctor Queue & TV Privacy Mode',
        summary: 'Issue OPD tokens, track waiting durations, and protect patient privacy on public reception displays.',
        steps: [
          'Check in a walk-in or scheduled appointment in OPD & Appointments.',
          'Open Waiting-Room TV Board on the reception screen.',
          'Keep Privacy Mode ON so names are masked and full UHIDs remain hidden.',
          'Verify the highlighted Next Token updates automatically as doctors progress.',
        ],
      },
      hi: {
        title: 'लाइव डॉक्टर कतार और टीवी प्राइवेसी मोड',
        summary: 'ओपीडी टोकन जारी करें, प्रतीक्षा समय देखें और टीवी स्क्रीन पर रोगी की गोपनीयता बनाए रखें।',
        steps: [
          'ओपीडी और अपॉइंटमेंट में रोगी का चेक-इन कर टोकन जारी करें।',
          'रिसेप्शन स्क्रीन पर वेटिंग-रूम टीवी बोर्ड खोलें।',
          'प्राइवेसी मोड चालू रखें ताकि नाम और पूरा UHID छिपा रहे।',
          'डॉक्टर के आगे बढ़ने पर अगला टोकन स्वतः अपडेट होता देखें।',
        ],
      },
      gu: {
        title: 'લાઇવ ડૉક્ટર ક્યુ અને ટીવી પ્રાઇવસી મોડ',
        summary: 'ઓપીડી ટોકન આપો, વેઇટિંગ સમય ટ્રૅક કરો અને પબ્લિક ટીવી સ્ક્રીન પર ગોપનીયતા જાળવો.',
        steps: [
          'ઓપીડી અને એપોઇન્ટમેન્ટમાં દર્દીને ચેક-ઇન કરીને ટોકન આપો.',
          'રિસેપ્શન સ્ક્રીન પર વેઇટિંગ-રૂમ ટીવી બોર્ડ ખોલો.',
          'પ્રાઇવસી મોડ ચાલુ રાખો જેથી નામ અને પૂરો UHID છુપાયેલા રહે.',
          'ડૉક્ટર આગળ વધે તેમ હાઇલાઇટ કરેલું નેક્સ્ટ ટોકન અપડેટ થાય છે તેની ખાતરી કરો.',
        ],
      },
    },
    isCustom: false,
    isPublished: true,
    createdAt: DEFAULT_TS,
    createdBy: 'system',
    updatedAt: DEFAULT_TS,
    updatedBy: 'system',
    version: 1,
    deletedAt: null,
  },
  {
    id: 'builtin-guide-emr-meet',
    tenantId: 'system',
    hospitalId: 'system',
    resourceType: 'guide',
    category: 'clinical_emr',
    targetRoles: ['doctor', 'resident'],
    estimatedMinutes: 6,
    route: '/emr/home',
    content: {
      en: {
        title: 'Doctor Workbench, Timeline 360° & Google Meet',
        summary: 'Document SOAP notes, sign QR-verifiable prescriptions, and launch doctor-wise Google Meet video consults.',
        steps: [
          'Open Doctor Workbench and select an active demo consultation.',
          'Use Patient Timeline 360° category and date filters to review history.',
          'Draft SOAP notes and sign the e-prescription only after clinical review.',
          'For video visits, use the admin-configured doctor Google Meet link from Telemedicine.',
        ],
      },
      hi: {
        title: 'डॉक्टर वर्कबेंच, टाइमलाइन 360° और गूगल मीट',
        summary: 'SOAP नोट्स लिखें, QR-सत्यापित प्रिस्क्रिप्शन साइन करें और डॉक्टर-वार गूगल मीट वीडियो कॉल शुरू करें।',
        steps: [
          'डॉक्टर वर्कबेंच खोलकर सक्रिय डेमो परामर्श चुनें।',
          'रोगी का इतिहास देखने के लिए टाइमलाइन 360° फ़िल्टर का उपयोग करें।',
          'क्लिनिकल समीक्षा के बाद ही ई-प्रिस्क्रिप्शन साइन करें।',
          'वीडियो परामर्श के लिए टेलीमेडिसिन से डॉक्टर का गूगल मीट लिंक लॉन्च करें।',
        ],
      },
      gu: {
        title: 'ડૉક્ટર વર્કબેન્ચ, ટાઇમલાઇન 360° અને ગૂગલ મીટ',
        summary: 'SOAP નોટ્સ લખો, QR-ચકાસાયેલ પ્રિસ્ક્રિપ્શન સાઇન કરો અને ડૉક્ટર-વાઇઝ ગૂગલ મીટ વિડિયો કોલ શરૂ કરો.',
        steps: [
          'ડૉક્ટર વર્કબેન્ચ ખોલી સક્રિય ડેમો કન્સલ્ટેશન પસંદ કરો.',
          'દર્દીનો ઇતિહાસ જોવા માટે ટાઇમલાઇન 360° ફિલ્ટરનો ઉપયોગ કરો.',
          'ક્લિનિકલ સમીક્ષા પછી જ ઈ-પ્રિસ્ક્રિપ્શન સાઇન કરો.',
          'વિડિયો કન્સલ્ટ માટે ટેલિમેડિસિનમાંથી ડૉક્ટરની ગૂગલ મીટ લિંક લોન્ચ કરો.',
        ],
      },
    },
    isCustom: false,
    isPublished: true,
    createdAt: DEFAULT_TS,
    createdBy: 'system',
    updatedAt: DEFAULT_TS,
    updatedBy: 'system',
    version: 1,
    deletedAt: null,
  },
  {
    id: 'builtin-guide-lis-release',
    tenantId: 'system',
    hospitalId: 'system',
    resourceType: 'guide',
    category: 'diagnostics',
    targetRoles: ['lab_tech', 'pathologist'],
    estimatedMinutes: 5,
    route: '/lis',
    content: {
      en: {
        title: 'Lab Sample Tracking & Safe Report Release',
        summary: 'Process orders through collection, verification, and gated patient portal release.',
        steps: [
          'Verify incoming lab worklist orders by sample barcode and department.',
          'Enter test readings and review critical value flags carefully.',
          'Pathologist approves and finalizes the report before release.',
          'Confirm only finalized reports appear in Patient Portal and After-Care.',
        ],
      },
      hi: {
        title: 'लैब सैंपल ट्रैकिंग और सुरक्षित रिपोर्ट रिलीज़',
        summary: 'सैंपल कलेक्शन से लेकर पैथोलॉजिस्ट सत्यापन और रोगी पोर्टल रिलीज़ तक पूरी प्रक्रिया समझें।',
        steps: [
          'लैब वर्कलिस्ट में सैंपल बारकोड और विभाग की पुष्टि करें।',
          'जांच मान दर्ज करें और क्रिटिकल अलर्ट ध्यान से देखें।',
          'रिलीज़ से पहले पैथोलॉजिस्ट द्वारा रिपोर्ट को अंतिम रूप दें।',
          'सुनिश्चित करें कि केवल फाइनल रिपोर्ट ही रोगी पोर्टल पर दिखें।',
        ],
      },
      gu: {
        title: 'લેબ સેમ્પલ ટ્રેકિંગ અને સુરક્ષિત રિપોર્ટ રિલીઝ',
        summary: 'સેમ્પલ કલેક્શનથી પેથોલોજિસ્ટ મંજૂરી અને દર્દી પોર્ટલ રિલીઝ સુધીની પ્રક્રિયા શીખો.',
        steps: [
          'લેબ વર્કલિસ્ટમાં સેમ્પલ બારકોડ અને વિભાગ ચકાસો.',
          'ટેસ્ટ રીડિંગ દાખલ કરો અને ક્રિટિકલ એલર્ટની સમીક્ષા કરો.',
          'રિલીઝ પહેલાં પેથોલોજિસ્ટ દ્વારા રિપોર્ટ ફાઇનલ કરો.',
          'ખાતરી કરો કે ફક્ત ફાઇનલ રિપોર્ટ જ દર્દી પોર્ટલમાં દેખાય છે.',
        ],
      },
    },
    isCustom: false,
    isPublished: true,
    createdAt: DEFAULT_TS,
    createdBy: 'system',
    updatedAt: DEFAULT_TS,
    updatedBy: 'system',
    version: 1,
    deletedAt: null,
  },
  {
    id: 'builtin-guide-pharmacy-fefo',
    tenantId: 'system',
    hospitalId: 'system',
    resourceType: 'guide',
    category: 'pharmacy',
    targetRoles: ['pharmacist'],
    estimatedMinutes: 4,
    route: '/pharmacy',
    content: {
      en: {
        title: 'Pharmacy FEFO Dispensing & Expiry Control',
        summary: 'Dispense signed prescriptions by nearest-expiry batch and track returns accurately.',
        steps: [
          'Open Pharmacy queue and review signed electronic prescriptions.',
          'Select stock batches following First-Expiry-First-Out (FEFO) order.',
          'Record controlled drug register entries when applicable.',
          'Process IPD ward returns promptly to unblock Smart Discharge.',
        ],
      },
      hi: {
        title: 'फार्मेसी FEFO वितरण और एक्सपायरी नियंत्रण',
        summary: 'साइन किए गए प्रिस्क्रिप्शन के अनुसार सबसे पहले समाप्त होने वाले बैच से दवा वितरित करें।',
        steps: [
          'फार्मेसी कतार खोलें और साइन किए गए ई-प्रिस्क्रिप्शन देखें।',
          'FEFO क्रम (पहले एक्सपायर होने वाला बैच) का पालन करें।',
          'आवश्यक होने पर नियंत्रित दवा रजिस्टर में प्रविष्टि करें।',
          'स्मार्ट डिस्चार्ज के लिए आईपीडी दवा रिटर्न समय पर प्रोसेस करें।',
        ],
      },
      gu: {
        title: 'ફાર્મસી FEFO વિતરણ અને એક્સપાયરી નિયંત્રણ',
        summary: 'સાઇન કરેલા પ્રિસ્ક્રિપ્શન મુજબ નજીકની એક્સપાયરીવાળા બેચમાંથી દવા આપો.',
        steps: [
          'ફાર્મસી ક્યુ ખોલી સાઇન કરેલા ઈ-પ્રિસ્ક્રિપ્શન તપાસો.',
          'FEFO (ફર્સ્ટ-એક્સપાયરી-ફર્સ્ટ-આઉટ) બેચ પસંદ કરો.',
          'જરૂર હોય ત્યાં કન્ટ્રોલ્ડ ડ્રગ રજિસ્ટરમાં નોંધ કરો.',
          'સ્માર્ટ ડિસ્ચાર્જ માટે આઈપીડી દવા રિટર્ન સમયસર પૂર્ણ કરો.',
        ],
      },
    },
    isCustom: false,
    isPublished: true,
    createdAt: DEFAULT_TS,
    createdBy: 'system',
    updatedAt: DEFAULT_TS,
    updatedBy: 'system',
    version: 1,
    deletedAt: null,
  },
  {
    id: 'builtin-guide-billing-qr',
    tenantId: 'system',
    hospitalId: 'system',
    resourceType: 'guide',
    category: 'billing_qr',
    targetRoles: ['billing', 'tpa_desk', 'hospital_admin'],
    estimatedMinutes: 5,
    route: '/billing',
    content: {
      en: {
        title: 'Hospital UPI Payment QR & Verification Queue',
        summary: 'Collect UPI payments using your hospital QR, verify UTR references, and share receipts via WhatsApp.',
        steps: [
          'Confirm the hospital UPI QR image is configured under Branding & Integrations.',
          'Show Pay via Hospital QR on any invoice for patient payment.',
          'Verify the submitted UTR reference in the Payment Verification Queue.',
          'Send a privacy-safe Click-to-WhatsApp receipt link after approval.',
        ],
      },
      hi: {
        title: 'अस्पताल UPI भुगतान QR और सत्यापन कतार',
        summary: 'अपने अस्पताल के QR से भुगतान लें, UTR सत्यापित करें और व्हाट्सऐप द्वारा रसीद साझा करें।',
        steps: [
          'ब्रांडिंग व इंटीग्रेशन में अस्पताल का UPI QR सेट है या नहीं जांचें।',
          'बिल पर रोगी को "अस्पताल QR द्वारा भुगतान" दिखाएं।',
          'पेमेंट सत्यापन कतार में UTR संदर्भ की पुष्टि करें।',
          'स्वीकृति के बाद व्हाट्सऐप द्वारा सुरक्षित रसीद लिंक भेजें।',
        ],
      },
      gu: {
        title: 'હોસ્પિટલ UPI પેમેન્ટ QR અને ચકાસણી ક્યુ',
        summary: 'તમારી હોસ્પિટલના QR થી ચુકવણી લો, UTR ચકાસો અને વોટ્સએપ દ્વારા રસીદ શેર કરો.',
        steps: [
          'બ્રાન્ડિંગ અને ઇન્ટિગ્રેશનમાં હોસ્પિટલ UPI QR સેટ છે તેની ખાતરી કરો.',
          'કોઈપણ બિલ પર "હોસ્પિટલ QR દ્વારા ચુકવણી" બતાવો.',
          'પેમેન્ટ વેરિફિકેશન ક્યુમાં UTR રેફરન્સ ચકાસો.',
          'મંજૂરી પછી વોટ્સએપ દ્વારા સુરક્ષિત રસીદ લિંક મોકલો.',
        ],
      },
    },
    isCustom: false,
    isPublished: true,
    createdAt: DEFAULT_TS,
    createdBy: 'system',
    updatedAt: DEFAULT_TS,
    updatedBy: 'system',
    version: 1,
    deletedAt: null,
  },
  {
    id: 'builtin-guide-ipd-discharge',
    tenantId: 'system',
    hospitalId: 'system',
    resourceType: 'guide',
    category: 'ipd_discharge',
    targetRoles: ['nurse', 'doctor', 'billing'],
    estimatedMinutes: 5,
    route: '/ipd',
    content: {
      en: {
        title: 'IPD Smart Discharge Readiness Workflow',
        summary: 'Clear all 7 departments, resolve blocker chips, sign the discharge summary, and set follow-up dates.',
        steps: [
          'Open IPD & Nursing → Discharge tab to view the readiness KPI strip.',
          'Filter admissions by stage to spot Pending Clearances or Blockers.',
          'Open Discharge Readiness to complete mandatory department clearances.',
          'Confirm the signed summary and follow-up date reach 100% readiness.',
        ],
      },
      hi: {
        title: 'आईपीडी स्मार्ट डिस्चार्ज तैयारी प्रक्रिया',
        summary: 'सभी 7 विभागों की मंजूरी पूरी करें, ब्लॉकर हटाएं, डिस्चार्ज सारांश साइन करें और फॉलो-अप तय करें।',
        steps: [
          'आईपीडी और नर्सिंग → डिस्चार्ज टैब खोलकर तैयारी KPI देखें।',
          'लंबित मंजूरी और ब्लॉकर पहचानने के लिए स्टेज फ़िल्टर का उपयोग करें।',
          'अनिवार्य विभाग मंजूरी पूरी करने के लिए डिस्चार्ज रेडीनेस खोलें।',
          'साइन सारांश और फॉलो-अप तिथि के साथ 100% तैयारी की पुष्टि करें।',
        ],
      },
      gu: {
        title: 'આઈપીડી સ્માર્ટ ડિસ્ચાર્જ તૈયારી પ્રક્રિયા',
        summary: 'તમામ 7 વિભાગોની મંજૂરી પૂરી કરો, બ્લોકર દૂર કરો, ડિસ્ચાર્જ સમરી સાઇન કરો અને ફોલો-અપ તારીખ નક્કી કરો.',
        steps: [
          'આઈપીડી અને નર્સિંગ → ડિસ્ચાર્જ ટેબ ખોલી રેડીનેસ KPI જુઓ.',
          'બાકી મંજૂરી અને બ્લોકર શોધવા માટે સ્ટેજ ફિલ્ટર વાપરો.',
          'ફરજિયાત વિભાગીય મંજૂરી માટે ડિસ્ચાર્જ રેડીનેસ ખોલો.',
          'સાઇન કરેલ સમરી અને ફોલો-અપ તારીખ સાથે 100% તૈયારી ખાતરી કરો.',
        ],
      },
    },
    isCustom: false,
    isPublished: true,
    createdAt: DEFAULT_TS,
    createdBy: 'system',
    updatedAt: DEFAULT_TS,
    updatedBy: 'system',
    version: 1,
    deletedAt: null,
  },
  {
    id: 'builtin-guide-admin-command',
    tenantId: 'system',
    hospitalId: 'system',
    resourceType: 'guide',
    category: 'admin_compliance',
    targetRoles: ['hospital_admin', 'hospital_owner'],
    estimatedMinutes: 5,
    route: '/admin/branding',
    content: {
      en: {
        title: 'Command Center, Digital Presence & Audit Governance',
        summary: 'Monitor live hospital KPIs, configure public website sections, and maintain DPDP compliance.',
        steps: [
          'Review the 6 live tenant-scoped pulse counters in Owner KPI Analytics.',
          'Manage branding, WhatsApp EN/HI/GU templates, and Digital Presence sections.',
          'Add hospital-specific training videos or SOP manuals inside Training Academy.',
          'Inspect Audit Log Viewer regularly for privileged or break-glass events.',
        ],
      },
      hi: {
        title: 'कमांड सेंटर, डिजिटल उपस्थिति और ऑडिट गवर्नेंस',
        summary: 'लाइव अस्पताल KPI देखें, वेबसाइट अनुभाग कॉन्फ़िगर करें और DPDP अनुपालन बनाए रखें।',
        steps: [
          'ओनर KPI एनालिटिक्स में 6 लाइव हॉस्पिटल काउंटर देखें।',
          'ब्रांडिंग, व्हाट्सऐप EN/HI/GU टेम्पलेट और डिजिटल प्रेजेंस अनुभाग प्रबंधित करें।',
          'ट्रेनिंग एकेडमी में अस्पताल के वीडियो या SOP मैनुअल जोड़ें।',
          'विशेषाधिकार और ब्रेक-ग्लास घटनाओं के लिए नियमित ऑडिट लॉग जांचें।',
        ],
      },
      gu: {
        title: 'કમાન્ડ સેન્ટર, ડિજિટલ હાજરી અને ઓડિટ નિયમન',
        summary: 'લાઇવ હોસ્પિટલ KPI જુઓ, વેબસાઇટ સેક્શન ગોઠવો અને DPDP પાલન જાળવો.',
        steps: [
          'ઓનર KPI એનાલિટિક્સમાં 6 લાઇવ હોસ્પિટલ કાઉન્ટરની સમીક્ષા કરો.',
          'બ્રાન્ડિંગ, વોટ્સએપ EN/HI/GU ટેમ્પ્લેટ અને ડિજિટલ પ્રેઝન્સ સેક્શન સંચાલિત કરો.',
          'ટ્રેનિંગ એકેડેમીમાં હોસ્પિટલના વિડિયો અથવા SOP મેન્યુઅલ ઉમેરો.',
          'વિશેષ અને બ્રેક-ગ્લાસ ઇવેન્ટ્સ માટે નિયમિત ઓડિટ લોગ તપાસો.',
        ],
      },
    },
    isCustom: false,
    isPublished: true,
    createdAt: DEFAULT_TS,
    createdBy: 'system',
    updatedAt: DEFAULT_TS,
    updatedBy: 'system',
    version: 1,
    deletedAt: null,
  },
];
