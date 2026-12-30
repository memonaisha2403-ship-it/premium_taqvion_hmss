export type SupportedAiLanguage = 'en' | 'hi' | 'gu';

export interface HmsKnowledgeTopic {
  id: string;
  route: string;
  menuLabel: string;
  kind?: 'workflow_guidance' | 'clinical_draft';
  keywords: string[];
  answer: Record<SupportedAiLanguage, string>;
}

export function detectLanguage(text: string, explicit?: string): SupportedAiLanguage {
  if (explicit === 'gu' || explicit === 'gu-IN') return 'gu';
  if (explicit === 'hi' || explicit === 'hi-IN') return 'hi';
  if (explicit === 'en' || explicit === 'en-IN') {
    // Allow automatic detection if the user explicitly typed Gujarati or Devanagari script
    if (/[\u0A80-\u0AFF]/.test(text)) return 'gu';
    if (/[\u0900-\u097F]/.test(text)) return 'hi';
    return 'en';
  }
  if (/[\u0A80-\u0AFF]/.test(text)) return 'gu';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  return 'en';
}

export const VERIFIED_HMS_TOPICS: HmsKnowledgeTopic[] = [
  {
    id: 'patient_registration',
    route: '/patients',
    menuLabel: 'Patient Directory',
    keywords: [
      'patient registration',
      'register patient',
      'new patient',
      'uhid',
      'consent',
      'रजिस्ट्रेशन',
      'पंजीकरण',
      'नया मरीज',
      'રજિસ્ટ્રેશન',
      'નોંધણી',
      'નવો દર્દી',
      'પેશન્ટ',
    ],
    answer: {
      en: [
        'Verified Patient Registration Workflow (Menu: Patient Directory → /patients):',
        '1. Confirm the active hospital/branch in the top bar before creating any record.',
        '2. Open "Patient Directory" (/patients) and search by mobile/UHID/name first to avoid duplicates.',
        '3. Click "Register Patient" to enter demographics, mobile number, and ABHA details (optional).',
        '4. Capture patient registration consent before saving; the system generates the hospital-scoped UHID automatically.',
        '5. After saving, proceed to "OPD & Appointments" (/opd/appointments) to book a visit slot.',
      ].join('\n'),
      hi: [
        'सत्यापित रोगी पंजीकरण प्रक्रिया (मेनू: रोगी निर्देशिका → /patients):',
        '1. नया रिकॉर्ड बनाने से पहले ऊपर बार में सक्रिय अस्पताल/शाखा की पुष्टि करें।',
        '2. "रोगी निर्देशिका" (/patients) खोलें और डुप्लीकेट से बचने के लिए पहले मोबाइल, UHID या नाम से खोजें।',
        '3. नया पंजीकरण खोलकर मरीज का विवरण, मोबाइल नंबर और ABHA (वैकल्पिक) दर्ज करें।',
        '4. सेव करने से पहले रोगी की सहमति (consent) दर्ज करें; सिस्टम स्वतः अस्पताल-वार UHID बनाता है।',
        '5. इसके बाद "ओपीडी और अपॉइंटमेंट" (/opd/appointments) से स्लॉट बुक करें।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ દર્દી રજિસ્ટ્રેશન પ્રક્રિયા (મેનૂ: દર્દી ડિરેક્ટરી → /patients):',
        '1. નવો રેકોર્ડ બનાવતા પહેલા ટોપ બારમાં સક્રિય હોસ્પિટલ/બ્રાન્ચની ખાતરી કરો.',
        '2. "દર્દી ડિરેક્ટરી" (/patients) ખોલો અને ડુપ્લિકેટ ટાળવા પહેલા મોબાઇલ, UHID અથવા નામથી શોધો.',
        '3. નવું રજિસ્ટ્રેશન ખોલીને દર્દીની વિગતો, મોબાઇલ નંબર અને ABHA (વૈકલ્પિક) ભરો.',
        '4. સેવ કરતા પહેલા દર્દીની સંમતિ (consent) નોંધો; સિસ્ટમ આપોઆપ હોસ્પિટલ-વાર UHID જનરેટ કરે છે.',
        '5. ત્યારબાદ "ઓપીડી અને એપોઇન્ટમેન્ટ" (/opd/appointments) માંથી સ્લોટ બુક કરો.',
      ].join('\n'),
    },
  },
  {
    id: 'store_item_creation',
    route: '/store',
    menuLabel: 'Central Store → Item Master',
    keywords: [
      'store item',
      'item master',
      'central store',
      'add item',
      'create item',
      'medicine item',
      'new medicine',
      'manufacturer',
      'brand',
      'inventory',
      'स्टोर आइटम',
      'आइटम मास्टर',
      'सेंट्रल स्टोर',
      'સ્ટોર આઇટમ',
      'આઇટમ માસ્ટર',
      'સેન્ટ્રલ સ્ટોર',
      'નવી medicine item',
      'item કેવી રીતે add',
    ],
    answer: {
      en: [
        'Verified Central Store Item Creation (Menu: Central Store → /store → tab "Item Master"):',
        '1. Open "Central Store" (/store) with an authorized store/admin/owner role.',
        '2. Switch to the "Item Master" tab ("Central Store Item Master").',
        '3. Click to add a new Store Item and fill code, name, category, unit, Manufacturer / Brand, GST/reorder levels, and active status.',
        '4. Save the item. Once active in Item Master, it becomes selectable for indents, purchase orders, and stock receipts.',
        '5. I cannot confirm whether a specific item already exists in your live DB; check Item Master directly.',
      ].join('\n'),
      hi: [
        'सत्यापित सेंट्रल स्टोर आइटम बनाना (मेनू: सेंट्रल स्टोर → /store → टैब "Item Master"):',
        '1. अधिकृत स्टोर/एडमिन/ओनर भूमिका से "सेंट्रल स्टोर" (/store) खोलें।',
        '2. "Item Master" टैब चुनें।',
        '3. नया आइटम जोड़कर कोड, नाम, श्रेणी, यूनिट, Manufacturer / Brand, रीऑर्डर स्तर और सक्रिय स्थिति भरें।',
        '4. आइटम सेव करें; सक्रिय होने के बाद यह इंडेंट और खरीद प्रक्रिया में उपलब्ध होगा।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ સેન્ટ્રલ સ્ટોર આઇટમ બનાવવી (મેનૂ: સેન્ટ્રલ સ્ટોર → /store → ટેબ "Item Master"):',
        '1. અધિકૃત સ્ટોર/એડમિન/ઓનર ભૂમિકાથી "સેન્ટ્રલ સ્ટોર" (/store) ખોલો.',
        '2. "Item Master" ટેબ પસંદ કરો.',
        '3. નવી આઇટમ ઉમેરીને કોડ, નામ, કેટેગરી, યુનિટ, Manufacturer / Brand, રીઓર્ડર લેવલ અને સક્રિય સ્થિતિ ભરો.',
        '4. આઇટમ સેવ કરો; સક્રિય થયેલ આઇટમ ઇન્ડેન્ટ અને સ્ટોક પ્રક્રિયામાં પસંદ કરી શકાશે.',
      ].join('\n'),
    },
  },
  {
    id: 'patient_feedback_grievance',
    route: '/support/grievance',
    menuLabel: 'Grievance & Feedback',
    keywords: [
      'feedback',
      'grievance',
      'complaint',
      'patient feedback',
      'rating',
      'शिकायत',
      'प्रतिक्रिया',
      'ફરિયાદ',
      'પ્રતિસાદ',
    ],
    answer: {
      en: [
        'Verified Patient Feedback & Grievance Workflow (Menu: Grievance & Feedback → /support/grievance):',
        '1. Patients submit feedback/grievances from the Patient Portal (/portal) scoped to their hospital.',
        '2. Authorized staff review, assign, escalate, and close tickets inside "Grievance & Feedback" (/support/grievance).',
        '3. Every status change and resolution note is tenant/hospital isolated and audit-logged.',
      ].join('\n'),
      hi: [
        'सत्यापित शिकायत एवं प्रतिक्रिया प्रक्रिया (मेनू: शिकायत एवं प्रतिक्रिया → /support/grievance):',
        '1. रोगी अपने अस्पताल से संबंधित प्रतिक्रिया/शिकायत रोगी पोर्टल (/portal) से दर्ज कर सकते हैं।',
        '2. अधिकृत स्टाफ "शिकायत एवं प्रतिक्रिया" (/support/grievance) में टिकट की समीक्षा, असाइन और समाधान करते हैं।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ ફરિયાદ અને પ્રતિસાદ પ્રક્રિયા (મેનૂ: ફરિયાદ અને પ્રતિસાદ → /support/grievance):',
        '1. દર્દીઓ પોતાની હોસ્પિટલ માટે દર્દી પોર્ટલ (/portal) માંથી પ્રતિસાદ/ફરિયાદ મોકલી શકે છે.',
        '2. અધિકૃત સ્ટાફ "ફરિયાદ અને પ્રતિસાદ" (/support/grievance) માં ટિકિટની સમીક્ષા અને નિરાકરણ કરે છે.',
      ].join('\n'),
    },
  },
  {
    id: 'hospital_profile',
    route: '/admin/organization',
    menuLabel: 'Hospitals, Depts & Beds',
    keywords: [
      'hospital profile',
      'organization',
      'branch',
      'department',
      'ward',
      'bed',
      'अस्पताल प्रोफाइल',
      'विभाग',
      'હોસ્પિટલ પ્રોફાઇલ',
      'વિભાગ',
    ],
    answer: {
      en: [
        'Verified Hospital Profile & Organization Setup (Menu: Hospitals, Depts & Beds → /admin/organization):',
        '1. Open "Hospitals, Depts & Beds" (/admin/organization) with Admin/Owner access.',
        '2. Update hospital profile, branches, departments, wards, and beds scoped to your tenant.',
        '3. For logo, theme branding, WhatsApp Cloud API, Google Meet, or Payment QR settings, open "Branding & Integrations" (/admin/branding).',
      ].join('\n'),
      hi: [
        'सत्यापित अस्पताल प्रोफाइल सेटअप (मेनू: अस्पताल, विभाग और बेड → /admin/organization):',
        '1. एडमिन/ओनर भूमिका से "अस्पताल, विभाग और बेड" (/admin/organization) खोलें।',
        '2. अस्पताल प्रोफाइल, शाखाएं, विभाग, वार्ड और बेड अपडेट करें।',
        '3. लोगो, व्हाट्सएप, गूगल मीट और पेमेंट QR के लिए "ब्रांडिंग व इंटीग्रेशन" (/admin/branding) खोलें।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ હોસ્પિટલ પ્રોફાઇલ સેટઅપ (મેનૂ: હોસ્પિટલ, વિભાગ અને બેડ → /admin/organization):',
        '1. એડમિન/ઓનર ભૂમિકાથી "હોસ્પિટલ, વિભાગ અને બેડ" (/admin/organization) ખોલો.',
        '2. હોસ્પિટલ પ્રોફાઇલ, બ્રાન્ચ, વિભાગ, વોર્ડ અને બેડ અપડેટ કરો.',
        '3. લોગો, વોટ્સએપ, ગૂગલ મીટ અને પેમેન્ટ QR માટે "બ્રાન્ડિંગ અને ઇન્ટિગ્રેશન" (/admin/branding) ખોલો.',
      ].join('\n'),
    },
  },
  {
    id: 'hospital_logo_and_qr',
    route: '/admin/branding',
    menuLabel: 'Branding & Integrations',
    keywords: [
      'hospital logo',
      'upload logo',
      'branding',
      'payment qr',
      'hospital qr',
      'upi qr',
      'logo',
      'लोगो',
      'ब्रांडिंग',
      'क्यूआर',
      'લોગો',
      'બ્રાન્ડિંગ',
    ],
    answer: {
      en: [
        'Verified Hospital Logo & Payment QR Setup (Menu: Branding & Integrations → /admin/branding):',
        '• Hospital Logo: Open "Branding & Integrations" (/admin/branding) → "Logo & Branding" tab to upload and save your hospital logo (applies hospital-wise to headers, bills, and PDFs).',
        '• Billing & Payment QR: In the same screen (/admin/branding), switch to the "Billing & Payment QR" tab to configure the hospital UPI/payment QR used during billing.',
        '• WhatsApp Cloud API and Google Meet modes are also isolated per hospital on this page.',
      ].join('\n'),
      hi: [
        'सत्यापित अस्पताल लोगो और पेमेंट QR सेटअप (मेनू: ब्रांडिंग व इंटीग्रेशन → /admin/branding):',
        '• अस्पताल लोगो: "ब्रांडिंग व इंटीग्रेशन" (/admin/branding) में "Logo & Branding" टैब से लोगो अपलोड करके सेव करें।',
        '• पेमेंट QR: उसी पेज पर "Billing & Payment QR" टैब से अस्पताल का UPI/पेमेंट QR सेट करें।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ હોસ્પિટલ લોગો અને પેમેન્ટ QR સેટઅપ (મેનૂ: બ્રાન્ડિંગ અને ઇન્ટિગ્રેશન → /admin/branding):',
        '• હોસ્પિટલ લોગો: "બ્રાન્ડિંગ અને ઇન્ટિગ્રેશન" (/admin/branding) માં "Logo & Branding" ટેબથી લોગો અપલોડ કરી સેવ કરો.',
        '• પેમેન્ટ QR: તે જ પેજ પર "Billing & Payment QR" ટેબથી હોસ્પિટલનો UPI/પેમેન્ટ QR સેટ કરો.',
      ].join('\n'),
    },
  },
  {
    id: 'doctor_creation_and_visibility',
    route: '/admin/users-roles',
    menuLabel: 'Users & Role Matrix + Doctor Schedules',
    keywords: [
      'create doctor',
      'add doctor',
      'doctor visibility',
      'doctor not showing',
      'doctor missing',
      'doctor schedule',
      'role permissions',
      'role matrix',
      'permissions',
      'डॉक्टर कैसे जोड़ें',
      'डॉक्टर शेड्यूल',
      'भूमिकाएं',
      'ડૉક્ટર કેવી રીતે ઉમેરવા',
      'ડૉક્ટર શેડ્યૂલ',
      'ભૂમિકાઓ',
    ],
    answer: {
      en: [
        'Verified Doctor Setup, Visibility & Role Permissions:',
        '1. Create Doctor User & Permissions: Open "Users & Role Matrix" (/admin/users-roles) and assign the Doctor role, active status, hospital/branch membership, and required permissions.',
        '2. Configure OPD / Teleconsult Visibility: Open "Doctor Schedules" (/opd/schedules) and configure active schedules/slots for the selected hospital/branch.',
        '3. If a doctor is missing from appointment selection, verify: (a) active user status, (b) matching hospital/branch assignment, (c) active OPD or teleconsult schedule on the selected date.',
        '4. For Telemedicine Google Meet bookings, also configure the doctor’s personal Google Meet URL under "Branding & Integrations" (/admin/branding) or Telemedicine doctor links.',
      ].join('\n'),
      hi: [
        'सत्यापित डॉक्टर सेटअप, दृश्यता और भूमिका अनुमतियां:',
        '1. "उपयोगकर्ता और भूमिकाएं" (/admin/users-roles) में डॉक्टर खाता बनाएं, सक्रिय अस्पताल/शाखा जोड़ें और भूमिका अनुमतियां सेट करें।',
        '2. "डॉक्टर शेड्यूल" (/opd/schedules) में OPD/टेलीकंसल्ट स्लॉट सक्रिय करें।',
        '3. यदि डॉक्टर अपॉइंटमेंट सूची में न दिखें तो जांचें: सक्रिय स्थिति, सही अस्पताल/शाखा, और चुनी गई तारीख का सक्रिय शेड्यूल।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ ડૉક્ટર સેટઅપ, દૃશ્યતા અને ભૂમિકા પરવાનગીઓ:',
        '1. "વપરાશકર્તાઓ અને ભૂમિકાઓ" (/admin/users-roles) માં ડૉક્ટર એકાઉન્ટ બનાવો, સક્રિય હોસ્પિટલ/બ્રાન્ચ અને પરવાનગીઓ સેટ કરો.',
        '2. "ડૉક્ટર શેડ્યૂલ" (/opd/schedules) માં OPD/ટેલિમેડિસિન સ્લોટ સક્રિય કરો.',
        '3. જો ડૉક્ટર એપોઇન્ટમેન્ટ યાદીમાં ન દેખાય તો તપાસો: સક્રિય સ્થિતિ, સાચી હોસ્પિટલ/બ્રાન્ચ અને પસંદ કરેલ તારીખનું સક્રિય શેડ્યૂલ.',
      ].join('\n'),
    },
  },
  {
    id: 'opd_appointment',
    route: '/opd/appointments',
    menuLabel: 'OPD & Appointments',
    keywords: [
      'opd appointment',
      'book appointment',
      'appointment slot',
      'check-in',
      'token',
      'queue',
      'अपॉइंटमेंट',
      'ओपीडी',
      'એપોઇન્ટમેન્ટ',
      'ઓપીડી',
    ],
    answer: {
      en: [
        'Verified OPD Appointment Workflow (Menu: OPD & Appointments → /opd/appointments):',
        '1. Confirm the active hospital/branch and open "OPD & Appointments" (/opd/appointments).',
        '2. Select the registered patient (or register first via "Patient Directory" → /patients).',
        '3. Choose an active doctor and available slot from "Doctor Schedules" (/opd/schedules).',
        '4. Confirm visit type, payment mode, and token/queue check-in. No appointment was booked by this assistant.',
      ].join('\n'),
      hi: [
        'सत्यापित OPD अपॉइंटमेंट प्रक्रिया (मेनू: ओपीडी और अपॉइंटमेंट → /opd/appointments):',
        '1. सक्रिय अस्पताल/शाखा की पुष्टि कर "ओपीडी और अपॉइंटमेंट" (/opd/appointments) खोलें।',
        '2. पंजीकृत रोगी चुनें (या पहले /patients में पंजीकरण करें)।',
        '3. सक्रिय डॉक्टर व उपलब्ध स्लॉट चुनकर टोकन/चेक-इन पूरा करें।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ OPD એપોઇન્ટમેન્ટ પ્રક્રિયા (મેનૂ: ઓપીડી અને એપોઇન્ટમેન્ટ → /opd/appointments):',
        '1. સક્રિય હોસ્પિટલ/બ્રાન્ચ ચકાસીને "ઓપીડી અને એપોઇન્ટમેન્ટ" (/opd/appointments) ખોલો.',
        '2. રજિસ્ટર્ડ દર્દી પસંદ કરો (અથવા પહેલા /patients માં રજિસ્ટ્રેશન કરો).',
        '3. સક્રિય ડૉક્ટર અને ઉપલબ્ધ સ્લોટ પસંદ કરી ટોકન/ચેક-ઇન પૂર્ણ કરો.',
      ].join('\n'),
    },
  },
  {
    id: 'teleconsultation_google_meet',
    route: '/telemedicine',
    menuLabel: 'Telemedicine (Video)',
    keywords: [
      'teleconsult',
      'telemedicine',
      'video consultation',
      'google meet',
      'meeting link',
      'doctor meeting',
      'टेलीमेडिसिन',
      'टेलीकंसल्ट',
      'गूगल मीट',
      'ટેલિમેડિસિન',
      'ગૂગલ મીટ',
      'વિડિયો',
    ],
    answer: {
      en: [
        'Verified Teleconsultation & Doctor-Wise Google Meet Workflow (Menu: Telemedicine (Video) → /telemedicine):',
        '1. Open "Telemedicine (Video)" (/telemedicine) to book, manage, or start video consultations scoped by hospital.',
        '2. Doctor-Wise Google Meet Mode: Configure "Google Meet — Doctor-Wise Manual Links (No API)" inside "Branding & Integrations" (/admin/branding). Each doctor gets their own saved Google Meet URL so parallel consultations do not collide.',
        '3. When starting a teleconsultation, the system resolves only the assigned doctor’s configured link and never leaks meeting URLs before booking.',
        '4. Doctors can also launch consultations from their scheduled teleconsult link (/teleconsult/doctor/:appointmentId) or from /telemedicine.',
      ].join('\n'),
      hi: [
        'सत्यापित टेलीकंसल्टेशन और डॉक्टर-वार गूगल मीट प्रक्रिया (मेनू: टेलीमेडिसिन (वीडियो) → /telemedicine):',
        '1. वीडियो परामर्श बुक या शुरू करने के लिए "टेलीमेडिसिन (वीडियो)" (/telemedicine) खोलें।',
        '2. "ब्रांडिंग व इंटीग्रेशन" (/admin/branding) में "Google Meet — Doctor-Wise Manual Links (No API)" चुनकर प्रत्येक डॉक्टर का अलग गूगल मीट लिंक सेव करें।',
        '3. परामर्श शुरू करते समय सिस्टम केवल निर्धारित डॉक्टर का सुरक्षित लिंक खोलता है।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ ટેલિમેડિસિન અને ડૉક્ટર-વાર ગૂગલ મીટ પ્રક્રિયા (મેનૂ: ટેલિમેડિસિન (વિડિયો) → /telemedicine):',
        '1. વિડિયો પરામર્શ બુક અથવા શરૂ કરવા માટે "ટેલિમેડિસિન (વિડિયો)" (/telemedicine) ખોલો.',
        '2. "બ્રાન્ડિંગ અને ઇન્ટિગ્રેશન" (/admin/branding) માં "Google Meet — Doctor-Wise Manual Links (No API)" પસંદ કરી દરેક ડૉક્ટરની અલગ ગૂગલ મીટ લિંક સેવ કરો.',
        '3. પરામર્શ શરૂ કરતી વખતે સિસ્ટમ માત્ર નિયુક્ત ડૉક્ટરની સુરક્ષિત લિંક ખોલે છે.',
      ].join('\n'),
    },
  },
  {
    id: 'lab_pdf_and_portal_visibility',
    route: '/lis',
    menuLabel: 'Laboratory (LIS)',
    keywords: [
      'lab report',
      'lab pdf',
      'print pdf',
      'lab catalog',
      'multiple lab',
      'released',
      'verified',
      'validated',
      'patient portal report',
      'lis',
      'लैब रिपोर्ट',
      'लैब पीडीएफ',
      'प्रयोगशाला',
      'લેબ રિપોર્ટ',
      'લેબ પીડીએફ',
      'લેબોરેટરી',
    ],
    answer: {
      en: [
        'Verified Laboratory (LIS), Report PDF & Patient Portal Visibility (Menu: Laboratory (LIS) → /lis):',
        '1. Independent Lifecycle per Investigation: ORDERED → COLLECTED → RECEIVED → IN PROCESS → RESULTED → VERIFIED → VALIDATED → RELEASED.',
        '2. Multiple investigations on the same order progress independently — one pending test does not block another released report PDF.',
        '3. Draft / Verified previews are watermarked "DRAFT - NOT RELEASED" for staff review only and stay hidden from the Patient Portal.',
        '4. After authorized pathologist validation and release (status = RELEASED), the final PDF becomes visible inside Patient Portal (/portal → Records & Rx → Lab) strictly scoped to that patient.',
        '5. Lab catalog/test definitions are managed inside Laboratory (LIS) (/lis) and Services & Pricing (/admin/services).',
      ].join('\n'),
      hi: [
        'सत्यापित प्रयोगशाला (LIS), रिपोर्ट PDF और रोगी पोर्टल दृश्यता (मेनू: प्रयोगशाला (LIS) → /lis):',
        '1. प्रत्येक जांच की स्वतंत्र प्रक्रिया है: ORDERED → COLLECTED → RECEIVED → IN PROCESS → RESULTED → VERIFIED → VALIDATED → RELEASED।',
        '2. ड्राफ्ट/वेरिफाइड प्रीव्यू पर "DRAFT - NOT RELEASED" वॉटरमार्क रहता है और वे रोगी पोर्टल पर नहीं दिखते।',
        '3. अधिकृत पैथोलॉजिस्ट द्वारा VALIDATED और RELEASED होने पर अंतिम PDF रोगी पोर्टल (/portal → Records & Rx → Lab) में केवल संबंधित रोगी को दिखती है।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ લેબોરેટરી (LIS), રિપોર્ટ PDF અને દર્દી પોર્ટલ દૃશ્યતા (મેનૂ: લેબોરેટરી (LIS) → /lis):',
        '1. દરેક ટેસ્ટની સ્વતંત્ર પ્રક્રિયા છે: ORDERED → COLLECTED → RECEIVED → IN PROCESS → RESULTED → VERIFIED → VALIDATED → RELEASED.',
        '2. ડ્રાફ્ટ/વેરિફાઇડ પ્રિવ્યૂ પર "DRAFT - NOT RELEASED" વોટરમાર્ક રહે છે અને તે દર્દી પોર્ટલમાં દેખાતા નથી.',
        '3. અધિકૃત પેથોલોજિસ્ટ દ્વારા VALIDATED અને RELEASED થયા પછી અંતિમ PDF દર્દી પોર્ટલ (/portal → Records & Rx → Lab) માં માત્ર તે જ દર્દીને દેખાય છે.',
      ].join('\n'),
    },
  },
  {
    id: 'pharmacy_fefo',
    route: '/pharmacy',
    menuLabel: 'Pharmacy & Narcotics',
    keywords: [
      'pharmacy',
      'fefo',
      'expiry',
      'dispense',
      'narcotics',
      'schedule h',
      'फार्मेसी',
      'एक्सपायरी',
      'ફાર્મસી',
      'એક્સપાયરી',
    ],
    answer: {
      en: [
        'Verified Pharmacy & FEFO Workflow (Menu: Pharmacy & Narcotics → /pharmacy):',
        '1. Follow FEFO (First-Expiry-First-Out) batch selection when dispensing medicines.',
        '2. Review 30/60/90-day expiry alerts inside Pharmacy (/pharmacy) to prevent expired stock dispensing.',
        '3. Verify active signed prescription and Schedule H/H1/X narcotics register entries before completing dispense.',
      ].join('\n'),
      hi: [
        'सत्यापित फार्मेसी और FEFO प्रक्रिया (मेनू: फार्मेसी और नारकोटिक्स → /pharmacy):',
        '1. दवा देते समय FEFO (पहले एक्सपायर होने वाला बैच पहले) नियम का पालन करें।',
        '2. 30/60/90 दिन के एक्सपायरी अलर्ट नियमित जांचें और शेड्यूल H/H1/X रजिस्टर सत्यापित करें।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ ફાર્મસી અને FEFO પ્રક્રિયા (મેનૂ: ફાર્મસી અને નાર્કોટિક્સ → /pharmacy):',
        '1. દવા આપતી વખતે FEFO (પહેલા એક્સપાયર થતો બેચ પહેલા) નિયમનું પાલન કરો.',
        '2. 30/60/90 દિવસના એક્સપાયરી એલર્ટ નિયમિત તપાસો અને શેડ્યૂલ H/H1/X રજિસ્ટર ચકાસો.',
      ].join('\n'),
    },
  },
  {
    id: 'billing_workflow',
    route: '/billing',
    menuLabel: 'Billing & Accounts',
    keywords: [
      'billing',
      'invoice',
      'receipt',
      'refund',
      'tpa',
      'claim',
      'unbilled',
      'बिलिंग',
      'बिल',
      'બિલિંગ',
      'બિલ',
    ],
    answer: {
      en: [
        'Verified Billing & Accounts Workflow (Menu: Billing & Accounts → /billing):',
        '1. Open "Billing & Accounts" (/billing) to prepare invoices, collect payments (Cash/Card/UPI/Hospital QR), and issue receipts.',
        '2. Run pre-discharge checks for unbilled bed days, MAR charges, or stale unbilled charges (>7 days).',
        '3. For insurance/TPA claims, open "Insurance / TPA" (/insurance). Hospital Payment QR is configured under "Branding & Integrations" (/admin/branding).',
      ].join('\n'),
      hi: [
        'सत्यापित बिलिंग और लेखा प्रक्रिया (मेनू: बिलिंग और लेखा → /billing):',
        '1. इनवॉइस बनाने और भुगतान लेने के लिए "बिलिंग और लेखा" (/billing) खोलें।',
        '2. डिस्चार्ज से पहले अनबिल्ड चार्ज और TPA दावों (/insurance) की जांच करें।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ બિલિંગ અને એકાઉન્ટ્સ પ્રક્રિયા (મેનૂ: બિલિંગ અને એકાઉન્ટ્સ → /billing):',
        '1. ઇન્વોઇસ બનાવવા અને ચુકવણી મેળવવા માટે "બિલિંગ અને એકાઉન્ટ્સ" (/billing) ખોલો.',
        '2. ડિસ્ચાર્જ પહેલા અનબિલ્ડ ચાર્જ અને TPA દાવાઓ (/insurance) ચકાસો.',
      ].join('\n'),
    },
  },
  {
    id: 'dietary_kitchen',
    route: '/support/dietary',
    menuLabel: 'Dietary & Kitchen',
    keywords: [
      'diet',
      'dietary',
      'kitchen',
      'meal',
      'आहार',
      'रसोई',
      'આહાર',
      'રસોડું',
    ],
    answer: {
      en: [
        'Verified Dietary & Kitchen Workflow (Menu: Dietary & Kitchen → /support/dietary):',
        '1. Open "Dietary & Kitchen" (/support/dietary) to review inpatient diet orders, meal prep schedules, and dietary restrictions.',
        '2. Coordinate updates with ward nursing staff in IPD & Nursing (/ipd) before marking meals delivered.',
      ].join('\n'),
      hi: [
        'सत्यापित आहार एवं रसोई प्रक्रिया (मेनू: आहार एवं रसोई → /support/dietary):',
        '1. भर्ती मरीजों के डाइट ऑर्डर और भोजन शेड्यूल देखने के लिए "आहार एवं रसोई" (/support/dietary) खोलें।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ આહાર અને રસોડું પ્રક્રિયા (મેનૂ: આહાર અને રસોડું → /support/dietary):',
        '1. દાખલ દર્દીઓના ડાયેટ ઓર્ડર અને ભોજન શેડ્યૂલ જોવા માટે "આહાર અને રસોડું" (/support/dietary) ખોલો.',
      ].join('\n'),
    },
  },
  {
    id: 'operation_theatre',
    route: '/ot',
    menuLabel: 'Operation Theatre',
    keywords: [
      'operation theatre',
      'ot schedule',
      'surgery',
      'ot',
      'ऑपरेशन थिएटर',
      'सर्जरी',
      'ઓપરેશન થિયેટર',
      'સર્જરી',
    ],
    answer: {
      en: [
        'Verified Operation Theatre Workflow (Menu: Operation Theatre → /ot):',
        '1. Open "Operation Theatre" (/ot) to view OT bookings, pre-op checklists, theatre readiness, and post-op handoff notes.',
        '2. Confirm surgeon/anesthetist assignment and patient consent before proceeding.',
      ].join('\n'),
      hi: [
        'सत्यापित ऑपरेशन थिएटर प्रक्रिया (मेनू: ऑपरेशन थिएटर (OT) → /ot):',
        '1. OT बुकिंग, प्री-ऑप चेकलिस्ट और पोस्ट-ऑप नोट्स के लिए "ऑपरेशन थिएटर (OT)" (/ot) खोलें।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ ઓપરેશન થિયેટર પ્રક્રિયા (મેનૂ: ઓપરેશન થિયેટર (OT) → /ot):',
        '1. OT બુકિંગ, પ્રી-ઓપ ચેકલિસ્ટ અને પોસ્ટ-ઓપ નોટ્સ માટે "ઓપરેશન થિયેટર (OT)" (/ot) ખોલો.',
      ].join('\n'),
    },
  },
  {
    id: 'patient_portal',
    route: '/portal',
    menuLabel: 'Patient Portal (PWA)',
    keywords: [
      'patient portal',
      'portal',
      'pwa',
      'रोगी पोर्टल',
      'દર્દી પોર્ટલ',
    ],
    answer: {
      en: [
        'Verified Patient Portal (Menu: Patient Portal (PWA) → /portal):',
        '• Registered patients sign in to view only their own appointments, released lab reports (RELEASED status only), prescriptions, and hospital feedback/grievance submissions.',
        '• Staff-only Assistive AI endpoints are strictly isolated and blocked from patient portal sessions; the portal uses its own patient-safe assistant.',
      ].join('\n'),
      hi: [
        'सत्यापित रोगी पोर्टल (मेनू: रोगी पोर्टल (PWA) → /portal):',
        '• पंजीकृत रोगी केवल अपने अपॉइंटमेंट, RELEASED लैब रिपोर्ट, प्रिस्क्रिप्शन और फीडबैक देख सकते हैं।',
        '• स्टाफ AI सेवाएं रोगी पोर्टल से पूरी तरह पृथक हैं; पोर्टल के लिए अलग रोगी-सुरक्षित सहायक उपलब्ध है।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ દર્દી પોર્ટલ (મેનૂ: દર્દી પોર્ટલ (PWA) → /portal):',
        '• રજિસ્ટર્ડ દર્દીઓ માત્ર પોતાની એપોઇન્ટમેન્ટ, RELEASED લેબ રિપોર્ટ, પ્રિસ્ક્રિપ્શન અને પ્રતિસાદ જોઈ શકે છે.',
        '• સ્ટાફ AI સેવાઓ દર્દી પોર્ટલથી સંપૂર્ણપણે અલગ છે; પોર્ટલ માટે અલગ દર્દી-સુરક્ષિત સહાયક ઉપલબ્ધ છે.',
      ].join('\n'),
    },
  },
  {
    id: 'discharge_summary_checklist',
    route: '/ipd',
    menuLabel: 'IPD & Nursing / EMR Encounter',
    kind: 'clinical_draft',
    keywords: [
      'discharge summary',
      'discharge checklist',
      'routine stay',
      'discharge note',
      'डिस्चार्ज समरी',
      'डिस्चार्ज चेकलिस्ट',
      'ડિસ્ચાર્જ સમરી',
      'ડિસ્ચાર્જ ચેકલિસ્ટ',
    ],
    answer: {
      en: [
        'CLINICAL DOCUMENTATION DRAFT — Requires treating clinician review & sign-off:',
        'Discharge Summary Checklist for a Routine Stay:',
        '• Patient identification, admission/discharge dates, and attending consultant.',
        '• Presenting complaints, brief hospital course, and confirmed final diagnosis (entered by clinician).',
        '• Key investigations (link only verified/released lab or radiology reports).',
        '• Discharge medications with duration/instructions (clinician-reviewed & signed — never auto-prescribed).',
        '• Warning signs, diet/activity advice, and follow-up date/department.',
        'Note: Actual clinical decisions, prescriptions, and final signing require a licensed clinician.',
      ].join('\n'),
      hi: [
        'CLINICAL DOCUMENTATION DRAFT — चिकित्सक समीक्षा और हस्ताक्षर आवश्यक:',
        'सामान्य भर्ती के लिए डिस्चार्ज समरी चेकलिस्ट:',
        '• रोगी पहचान, भर्ती/डिस्चार्ज तिथि और परामर्शदाता चिकित्सक।',
        '• मुख्य लक्षण, अस्पताल उपचार विवरण और चिकित्सक द्वारा पुष्ट अंतिम निदान।',
        '• प्रमुख जांच (केवल RELEASED रिपोर्ट शामिल करें)।',
        '• डिस्चार्ज दवाएं, सावधानियां, आहार सलाह और फॉलो-अप तिथि।',
      ].join('\n'),
      gu: [
        'CLINICAL DOCUMENTATION DRAFT — ડૉક્ટરની સમીક્ષા અને સહી ફરજિયાત:',
        'સામાન્ય દાખલા માટે ડિસ્ચાર્જ સમરી ચેકલિસ્ટ:',
        '• દર્દીની ઓળખ, દાખલ/ડિસ્ચાર્જ તારીખ અને નિયુક્ત ડૉક્ટર.',
        '• મુખ્ય લક્ષણો, હોસ્પિટલ સારવારનો સારાંશ અને ડૉક્ટર દ્વારા નિશ્ચિત અંતિમ નિદાન.',
        '• મુખ્ય તપાસ (માત્ર RELEASED રિપોર્ટ જોડો).',
        '• ડિસ્ચાર્જ દવાઓ, ચેતવણી ચિહ્નો, આહાર સલાહ અને ફોલો-અપ તારીખ.',
      ].join('\n'),
    },
  },
  {
    id: 'doctor_schedule_slots',
    route: '/opd/schedules',
    menuLabel: 'Doctor Schedules',
    keywords: [
      'time slot',
      'doctor slot',
      'schedule slot',
      'opd schedule',
      'patient booking visibility',
      'टाइम स्लॉट',
      'શૅડ્યૂલ',
      'ટાઇમ સ્લોટ',
    ],
    answer: {
      en: [
        'Verified Doctor Schedules & Slot Visibility (Menu: Doctor Schedules → /opd/schedules):',
        '1. Configure clinic days, start/end times, slot duration, and teleconsult eligibility per hospital/branch.',
        '2. Reception OPD bookings (/opd/appointments) and authorized Patient Portal bookings (/portal) read active schedules hospital-wise.',
        '3. Verify active user status and matching hospital/branch membership if slots do not appear.',
      ].join('\n'),
      hi: [
        'सत्यापित डॉक्टर शेड्यूल और स्लॉट (मेनू: डॉक्टर शेड्यूल → /opd/schedules):',
        '1. प्रत्येक अस्पताल/शाखा के लिए दिन, समय, स्लॉट अवधि और टेलीकंसल्ट योग्यता सेट करें।',
        '2. रिसेप्शन (/opd/appointments) और रोगी पोर्टल (/portal) दोनों सक्रिय शेड्यूल का उपयोग करते हैं।',
      ].join('\n'),
      gu: [
        'ચકાસાયેલ ડૉક્ટર શેડ્યૂલ અને સ્લોટ (મેનૂ: ડૉક્ટર શેડ્યૂલ → /opd/schedules):',
        '1. દરેક હોસ્પિટલ/બ્રાન્ચ માટે દિવસ, સમય, સ્લોટ અવધિ અને ટેલિમેડિસિન પાત્રતા સેટ કરો.',
        '2. રિસેપ્શન (/opd/appointments) અને દર્દી પોર્ટલ (/portal) બંને સક્રિય શેડ્યૂલનો ઉપયોગ કરે છે.',
      ].join('\n'),
    },
  },
];

export function matchVerifiedHmsKnowledge(
  query: string,
  language: SupportedAiLanguage
): { topic: HmsKnowledgeTopic; text: string } | null {
  const q = query.toLowerCase().trim();
  if (!q) return null;

  let best: { topic: HmsKnowledgeTopic; score: number } | null = null;
  for (const topic of VERIFIED_HMS_TOPICS) {
    let score = 0;
    for (const kw of topic.keywords) {
      if (q.includes(kw.toLowerCase())) {
        // Prefer longer/more specific phrases (explicit user intent overrides broad module matches)
        score += kw.length >= 12 ? 6 : kw.length >= 6 ? 3 : 2;
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { topic, score };
    }
  }
  if (!best) return null;
  return {
    topic: best.topic,
    text: best.topic.answer[language] || best.topic.answer.en,
  };
}

export function buildVerifiedRouteSummaryForSystemPrompt(): string {
  return [
    'VERIFIED TAQVION HMS ROUTES & MENU NAMES (use ONLY these real routes, never invent menus):',
    '• Patient Directory & Registration: /patients',
    '• OPD & Appointments: /opd/appointments',
    '• Doctor Schedules: /opd/schedules',
    '• Telemedicine (Video): /telemedicine (doctor launch: /teleconsult/doctor/:appointmentId)',
    '• Doctor Home / EMR Encounter / Results Inbox: /emr/home, /emr/encounter/:appointmentId, /emr/results',
    '• Laboratory (LIS) & Catalog / PDFs: /lis (independent lifecycle: ORDERED → COLLECTED → RECEIVED → IN PROCESS → RESULTED → VERIFIED → VALIDATED → RELEASED)',
    '• Pharmacy & Narcotics (FEFO): /pharmacy',
    '• Central Store (tab: Item Master): /store',
    '• Billing & Accounts: /billing | Insurance / TPA: /insurance',
    '• IPD & Nursing: /ipd | Emergency: /er | ICU: /icu | Operation Theatre: /ot | Radiology: /radiology',
    '• Dietary & Kitchen: /support/dietary | Grievance & Feedback: /support/grievance',
    '• Patient Portal (PWA): /portal (shows RELEASED lab reports only; blocked from staff AI)',
    '• Owner KPI Analytics: /analytics/owner | Assistive AI Workbench: /ai-assistant',
    '• Hospitals, Depts & Beds (profile): /admin/organization',
    '• Users & Role Matrix (doctors & permissions): /admin/users-roles',
    '• Services & Pricing: /admin/services',
    '• Branding & Integrations (Logo & Branding, Billing & Payment QR, Doctor-Wise Manual Google Meet links, WhatsApp Cloud API): /admin/branding',
    '• Compliance & Audit: /governance/compliance, /governance/audit',
  ].join('\n');
}
