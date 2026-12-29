import type { LanguageCode } from '../types/auth';

export const LANGUAGE_LABELS: Record<LanguageCode, string> = {
  en: 'English',
  hi: 'हिन्दी',
  gu: 'ગુજરાતી',
};

type TranslationKeys =
  | 'appName'
  | 'searchPlaceholder'
  | 'dashboardTitle'
  | 'whatNeedsMeNow'
  | 'navPlatform'
  | 'navHospitalAdmin'
  | 'navGovernance'
  | 'navOperations'
  | 'navHome'
  | 'navTenants'
  | 'navCreateTenant'
  | 'navIsolationTest'
  | 'navDemoAccess'
  | 'navOrganization'
  | 'navUsersRoles'
  | 'navServicesPricing'
  | 'navNumberingLetterhead'
  | 'navSetupChecklist'
  | 'navAuditViewer'
  | 'navBreakGlass'
  | 'navPatientSearch'
  | 'navOpdAppointments'
  | 'navDoctorSchedules'
  | 'navWaitingBoard'
  | 'navDigitalWaitingRoom'
  | 'navOpdReports'
  | 'navDoctorHome'
  | 'navResultsInbox'
  | 'navEmrTemplates'
  | 'navLabLis'
  | 'navPharmacy'
  | 'navCentralStore'
  | 'navBilling'
  | 'navInsuranceTpa'
  | 'navIpdNursing'
  | 'navEmergency'
  | 'navIcu'
  | 'navOt'
  | 'navRadiology'
  | 'navSupport'
  | 'navBloodBank'
  | 'navCssd'
  | 'navDietary'
  | 'navHousekeeping'
  | 'navBiomedical'
  | 'navAmbulance'
  | 'navMortuary'
  | 'navInfectionControl'
  | 'navQuality'
  | 'navGrievance'
  | 'navHrPayroll'
  | 'navPatientPortal'
  | 'navOwnerAnalytics'
  | 'navDataQuality'
  | 'navAiAssistant'
  | 'navTelemedicine'
  | 'navCompliance'
  | 'navHospitalBranding'
  | 'navEcosystem'
  | 'navTrainingAcademy'
  | 'navExhibitionMode'
  | 'signOut'
  | 'switchRole'
  | 'branch'
  | 'idleSession'
  | 'notifications'
  | 'noNotifications'
  | 'accessDenied';

export const TRANSLATIONS: Record<LanguageCode, Record<TranslationKeys, string>> = {
  en: {
    appName: 'TAQVION HMS',
    searchPlaceholder: 'Search patient by name, phone, UHID, ABHA (Press /)',
    dashboardTitle: 'Command Workspace',
    whatNeedsMeNow: 'What needs me now',
    navPlatform: 'Platform Administration',
    navHospitalAdmin: 'Hospital Administration',
    navGovernance: 'Compliance & Audit',
    navOperations: 'Clinical & Operations',
    navHome: 'Home Dashboard',
    navTenants: 'Tenants & Modules',
    navCreateTenant: 'Onboard Tenant',
    navIsolationTest: 'Isolation Self-Test',
    navDemoAccess: 'Demo Access',
    navOrganization: 'Hospitals, Depts & Beds',
    navUsersRoles: 'Users & Role Matrix',
    navServicesPricing: 'Service Catalogue & Tariffs',
    navNumberingLetterhead: 'Numbering & Letterhead',
    navSetupChecklist: 'Setup Checklist',
    navAuditViewer: 'Audit Log Viewer',
    navBreakGlass: 'Break-Glass Queue',
    navPatientSearch: 'Patient Directory',
    navOpdAppointments: 'OPD & Appointments',
    navDoctorSchedules: 'Doctor Schedules',
    navWaitingBoard: 'Waiting-Room TV Board',
    navDigitalWaitingRoom: 'Digital Waiting Room',
    navOpdReports: 'OPD Reports',
    navDoctorHome: 'Doctor Workbench',
    navResultsInbox: 'Results Inbox',
    navEmrTemplates: 'EMR Templates',
    navLabLis: 'Laboratory (LIS)',
    navPharmacy: 'Pharmacy & Narcotics',
    navCentralStore: 'Central Store',
    navBilling: 'Billing & Accounts',
    navInsuranceTpa: 'TPA & Insurance Desk',
    navIpdNursing: 'IPD & Nursing',
    navEmergency: 'Emergency (ER)',
    navIcu: 'ICU & NEWS2',
    navOt: 'Operation Theatre',
    navRadiology: 'Radiology',
    navSupport: 'Support Departments',
    navBloodBank: 'Blood Bank',
    navCssd: 'CSSD Sterilisation',
    navDietary: 'Dietary & Kitchen',
    navHousekeeping: 'Housekeeping & BMW',
    navBiomedical: 'Biomedical Assets',
    navAmbulance: 'Ambulance Fleet',
    navMortuary: 'Mortuary Register',
    navInfectionControl: 'Infection Control',
    navQuality: 'Quality Tooling',
    navGrievance: 'Grievance & Feedback',
    navHrPayroll: 'HR & Payroll',
    navPatientPortal: 'Patient Portal (PWA)',
    navOwnerAnalytics: 'Owner KPI Analytics',
    navDataQuality: 'Data Quality Monitor',
    navAiAssistant: 'Assistive AI Workbench',
    navTelemedicine: 'Telemedicine (Video)',
    navCompliance: 'Compliance & DPDP',
    navHospitalBranding: 'Branding & Integrations',
    navEcosystem: 'Ecosystem & Digital Twin',
    navTrainingAcademy: 'Training Academy',
    navExhibitionMode: 'Exhibition Mode',
    signOut: 'Sign out',
    switchRole: 'Switch role',
    branch: 'Branch',
    idleSession: 'Session lock in',
    notifications: 'Actionable Alerts',
    noNotifications: 'All caught up. No pending alerts.',
    accessDenied: 'Access Denied',
  },
  hi: {
    appName: 'TAQVION HMS',
    searchPlaceholder: 'रोगी खोजें: नाम, मोबाइल, UHID, ABHA (/ दबाएं)',
    dashboardTitle: 'कार्य केंद्र',
    whatNeedsMeNow: 'अभी मेरी प्राथमिकताएं',
    navPlatform: 'प्लेटफ़ॉर्म प्रशासन',
    navHospitalAdmin: 'अस्पताल प्रशासन',
    navGovernance: 'ऑडिट और गवर्नेंस',
    navOperations: 'क्लिनिकल और संचालन',
    navHome: 'मुख्य डैशबोर्ड',
    navTenants: 'टेनेंट और मॉड्यूल',
    navCreateTenant: 'नया टेनेंट जोड़ें',
    navIsolationTest: 'आइसोलेशन स्व-परीक्षण',
    navDemoAccess: 'डेमो एक्सेस',
    navOrganization: 'अस्पताल, विभाग और बेड',
    navUsersRoles: 'उपयोगकर्ता और भूमिकाएं',
    navServicesPricing: 'सेवा सूची और शुल्क',
    navNumberingLetterhead: 'नंबरिंग और लेटरहेड',
    navSetupChecklist: 'सेटअप चेकलिस्ट',
    navAuditViewer: 'ऑडिट लॉग',
    navBreakGlass: 'ब्रेक-ग्लास समीक्षा',
    navPatientSearch: 'रोगी निर्देशिका',
    navOpdAppointments: 'ओपीडी और अपॉइंटमेंट',
    navDoctorSchedules: 'डॉक्टर शेड्यूल',
    navWaitingBoard: 'वेटिंग रूम टीवी बोर्ड',
    navDigitalWaitingRoom: 'डिजिटल वेटिंग रूम',
    navOpdReports: 'ओपीडी रिपोर्ट',
    navDoctorHome: 'डॉक्टर क्लिनिकल डेस्क',
    navResultsInbox: 'रिजल्ट इनबॉक्स',
    navEmrTemplates: 'EMR टेम्पलेट्स',
    navLabLis: 'प्रयोगशाला (LIS)',
    navPharmacy: 'फार्मेसी और नारकोटिक्स',
    navCentralStore: 'सेंट्रल स्टोर',
    navBilling: 'बिलिंग और लेखा',
    navInsuranceTpa: 'टीपीए और बीमा डेस्क',
    navIpdNursing: 'आईपीडी और नर्सिंग',
    navEmergency: 'आपातकालीन (ER)',
    navIcu: 'आईसीयू और NEWS2',
    navOt: 'ऑपरेशन थिएटर (OT)',
    navRadiology: 'रेडियोलॉजी',
    navSupport: 'सहायक विभाग',
    navBloodBank: 'ब्लड बैंक',
    navCssd: 'CSSD स्टेरिलाइज़ेशन',
    navDietary: 'आहार एवं रसोई',
    navHousekeeping: 'हाउसकीपिंग और BMW',
    navBiomedical: 'बायोमेडिकल उपकरण',
    navAmbulance: 'एम्बुलेंस सेवा',
    navMortuary: 'शवगृह (Mortuary)',
    navInfectionControl: 'संक्रमण नियंत्रण',
    navQuality: 'गुणवत्ता प्रबंधन',
    navGrievance: 'शिकायत एवं प्रतिक्रिया',
    navHrPayroll: 'HR और पेरोल',
    navPatientPortal: 'रोगी पोर्टल (PWA)',
    navOwnerAnalytics: 'ओनर KPI एनालिटिक्स',
    navDataQuality: 'डेटा गुणवत्ता मॉनिटर',
    navAiAssistant: 'सहायक AI डेस्क',
    navTelemedicine: 'टेलीमेडिसिन (वीडियो)',
    navCompliance: 'अनुपालन और DPDP',
    navHospitalBranding: 'ब्रांडिंग व इंटीग्रेशन',
    navEcosystem: 'इकोसिस्टम व डिजिटल ट्विन',
    navTrainingAcademy: 'ट्रेनिंग एकेडमी',
    navExhibitionMode: 'प्रदर्शनी मोड',
    signOut: 'लॉग आउट',
    switchRole: 'भूमिका बदलें',
    branch: 'शाखा',
    idleSession: 'सत्र लॉक समय',
    notifications: 'सूचनाएं',
    noNotifications: 'कोई लंबित चेतावनी नहीं है।',
    accessDenied: 'अनुमति अस्वीकृत',
  },
  gu: {
    appName: 'TAQVION HMS',
    searchPlaceholder: 'દર્દી શોધો: નામ, મોબાઇલ, UHID, ABHA (/ દબાવો)',
    dashboardTitle: 'કાર્ય કેન્દ્ર',
    whatNeedsMeNow: 'અત્યારે મારી પ્રાથમિકતાઓ',
    navPlatform: 'પ્લેટફોર્મ વહીવટ',
    navHospitalAdmin: 'હોસ્પિટલ વહીવટ',
    navGovernance: 'ઓડિટ અને નિયમન',
    navOperations: 'ક્લિનિકલ અને કામગીરી',
    navHome: 'હોમ ડેશબોર્ડ',
    navTenants: 'ટેનન્ટ્સ અને મોડ્યુલ્સ',
    navCreateTenant: 'નવો ટેનન્ટ ઉમેરો',
    navIsolationTest: 'આઇસોલેશન સેલ્ફ-ટેસ્ટ',
    navDemoAccess: 'ડેમો એક્સેસ',
    navOrganization: 'હોસ્પિટલ, વિભાગ અને બેડ',
    navUsersRoles: 'વપરાશકર્તાઓ અને ભૂમિકાઓ',
    navServicesPricing: 'સેવા સૂચિ અને દરો',
    navNumberingLetterhead: 'નંબરિંગ અને લેટરહેડ',
    navSetupChecklist: 'સેટઅપ ચેકલિસ્ટ',
    navAuditViewer: 'ઓડિટ લોગ',
    navBreakGlass: 'બ્રેક-ગ્લાસ સમીક્ષા',
    navPatientSearch: 'દર્દી ડિરેક્ટરી',
    navOpdAppointments: 'ઓપીડી અને એપોઇન્ટમેન્ટ',
    navDoctorSchedules: 'ડૉક્ટર શેડ્યૂલ',
    navWaitingBoard: 'વેઇટિંગ રૂમ ટીવી બોર્ડ',
    navDigitalWaitingRoom: 'ડિજિટલ વેઇટિંગ રૂમ',
    navOpdReports: 'ઓપીડી રિપોર્ટ્સ',
    navDoctorHome: 'ડૉક્ટર ક્લિનિકલ ડેસ્ક',
    navResultsInbox: 'રિઝલ્ટ ઇનબોક્સ',
    navEmrTemplates: 'EMR ટેમ્પ્લેટ્સ',
    navLabLis: 'લેબોરેટરી (LIS)',
    navPharmacy: 'ફાર્મસી અને નાર્કોટિક્સ',
    navCentralStore: 'સેન્ટ્રલ સ્ટોર',
    navBilling: 'બિલિંગ અને એકાઉન્ટ્સ',
    navInsuranceTpa: 'ટીપીએ અને વીમા ડેસ્ક',
    navIpdNursing: 'આઈપીડી અને નર્સિંગ',
    navEmergency: 'ઇમરજન્સી (ER)',
    navIcu: 'આઈસીયુ અને NEWS2',
    navOt: 'ઓપરેશન થિયેટર (OT)',
    navRadiology: 'રેડિયોલોજી',
    navSupport: 'સહાયક વિભાગો',
    navBloodBank: 'બ્લડ બેંક',
    navCssd: 'CSSD સ્ટરિલાઇઝેશન',
    navDietary: 'આહાર અને રસોડું',
    navHousekeeping: 'હાઉસકીપિંગ અને BMW',
    navBiomedical: 'બાયોમેડિકલ સાધનો',
    navAmbulance: 'એમ્બ્યુલન્સ સેવા',
    navMortuary: 'મોર્ચ્યુરી રજિસ્ટર',
    navInfectionControl: 'ચેપ નિયંત્રણ',
    navQuality: 'ક્વોલિટી ટૂલિંગ',
    navGrievance: 'ફરિયાદ અને પ્રતિસાદ',
    navHrPayroll: 'HR અને પગાર',
    navPatientPortal: 'દર્દી પોર્ટલ (PWA)',
    navOwnerAnalytics: 'ઓનર KPI એनालिटिक्स',
    navDataQuality: 'ડેટા ગુણવત્તા મોનિટર',
    navAiAssistant: 'સહાયક AI ડેસ્ક',
    navTelemedicine: 'ટેલિમેડિસિન (વિડિયો)',
    navCompliance: 'નિયમન અને DPDP',
    navHospitalBranding: 'બ્રાન્ડિંગ અને ઇન્ટિગ્રેશન',
    navEcosystem: 'ઇકોસિસ્ટમ અને ડિજિટલ ટ્વિન',
    navTrainingAcademy: 'ટ્રેનિંગ એકેડેમી',
    navExhibitionMode: 'પ્રદર્શન મોડ',
    signOut: 'લોગ આઉટ',
    switchRole: 'ભૂમિકા બદલો',
    branch: 'શાખા',
    idleSession: 'સત્ર લોક સમય',
    notifications: 'સૂચનાઓ',
    noNotifications: 'કોઈ બાકી સૂચના નથી.',
    accessDenied: 'પ્રવેશ નકાર્યો',
  },
};

export function t(lang: LanguageCode, key: TranslationKeys): string {
  return TRANSLATIONS[lang]?.[key] ?? TRANSLATIONS.en[key];
}
