import type { LanguageCode } from '../types/auth';

interface RxPrintLabels {
  rxHeading: string;
  rxNumber: string;
  date: string;
  patient: string;
  uhid: string;
  doctor: string;
  diagnosis: string;
  medicine: string;
  dosage: string;
  duration: string;
  instructions: string;
  advice: string;
  followUp: string;
  signature: string;
  cosignedBy: string;
  qrCaption: string;
  daysWord: string;
  freqMap: Record<string, string>;
  timingMap: Record<string, string>;
}

export const RX_PRINT_LABELS: Record<LanguageCode, RxPrintLabels> = {
  en: {
    rxHeading: 'OPD E-Prescription (Rx)',
    rxNumber: 'Rx No.',
    date: 'Date',
    patient: 'Patient',
    uhid: 'UHID',
    doctor: 'Prescribing Clinician',
    diagnosis: 'Diagnosis / Assessment',
    medicine: 'Medicine (Generic / Brand)',
    dosage: 'Dose & Frequency',
    duration: 'Duration',
    instructions: 'Route & Timing',
    advice: 'General Advice',
    followUp: 'Follow-Up Visit',
    signature: 'Digitally Signed',
    cosignedBy: 'Co-Signed By',
    qrCaption: 'Scan QR to verify authenticity (no clinical data exposed)',
    daysWord: 'days',
    freqMap: {
      OD: 'Once daily (1-0-0)',
      BD: 'Twice daily (1-0-1)',
      TDS: 'Three times daily (1-1-1)',
      QID: 'Four times daily',
      HS: 'At bedtime (0-0-1)',
      SOS: 'When required (SOS)',
      Stat: 'Immediately (Stat)',
      Weekly: 'Once a week',
    },
    timingMap: {
      'After Food': 'After Food',
      'Before Food': 'Before Food',
      'With Food': 'With Food',
      'At Bedtime': 'At Bedtime',
      'Empty Stomach': 'Empty Stomach',
      'As Directed': 'As Directed',
    },
  },
  hi: {
    rxHeading: 'ओपीडी ई-पर्ची (Rx)',
    rxNumber: 'पर्ची क्र.',
    date: 'दिनांक',
    patient: 'रोगी',
    uhid: 'UHID',
    doctor: 'चिकित्सक',
    diagnosis: 'निदान',
    medicine: 'दवा (जेनेरिक / ब्रांड)',
    dosage: 'खुराक और समय',
    duration: 'अवधि',
    instructions: 'सेवन विधि',
    advice: 'सामान्य सलाह',
    followUp: 'अगली जांच',
    signature: 'डिजिटल हस्ताक्षर',
    cosignedBy: 'सह-हस्ताक्षर',
    qrCaption: 'पर्ची की प्रमाणिकता जांचने हेतु QR स्कैन करें',
    daysWord: 'दिन',
    freqMap: {
      OD: 'दिन में 1 बार (1-0-0)',
      BD: 'दिन में 2 बार (1-0-1)',
      TDS: 'दिन में 3 बार (1-1-1)',
      QID: 'दिन में 4 बार',
      HS: 'सोते समय (0-0-1)',
      SOS: 'आवश्यकता पड़ने पर (SOS)',
      Stat: 'तुरंत एक बार',
      Weekly: 'सप्ताह में 1 बार',
    },
    timingMap: {
      'After Food': 'भोजन के बाद',
      'Before Food': 'भोजन से पहले',
      'With Food': 'भोजन के साथ',
      'At Bedtime': 'सोते समय',
      'Empty Stomach': 'खाली पेट',
      'As Directed': 'निर्देशानुसार',
    },
  },
  gu: {
    rxHeading: 'ઓપીડી ઈ-પ્રિસ્ક્રિપ્શન (Rx)',
    rxNumber: 'પ્રિસ્ક્રિપ્શન નં.',
    date: 'તારીખ',
    patient: 'દર્દી',
    uhid: 'UHID',
    doctor: 'ડોક્ટર',
    diagnosis: 'નિદાન',
    medicine: 'દવા (જેનેરિક / બ્રાન્ડ)',
    dosage: 'માત્રા અને સમય',
    duration: 'દિવસો',
    instructions: 'લેવાની રીત',
    advice: 'સામાન્ય સલાહ',
    followUp: 'ફરી તપાસ',
    signature: 'ડિજિટલ હસ્તાક્ષર',
    cosignedBy: 'સહ-હસ્તાક્ષર',
    qrCaption: 'અધિકૃતતા ચકાસવા માટે QR સ્કેન કરો',
    daysWord: 'દિવસ',
    freqMap: {
      OD: 'દિવસમાં 1 વખત (1-0-0)',
      BD: 'દિવસમાં 2 વખત (1-0-1)',
      TDS: 'દિવસમાં 3 વખત (1-1-1)',
      QID: 'દિવસમાં 4 વખત',
      HS: 'રાત્રે સૂતી વખતે (0-0-1)',
      SOS: 'જરૂર પડે ત્યારે (SOS)',
      Stat: 'તાત્કાલિક એકવાર',
      Weekly: 'અઠવાડિયામાં 1 વખત',
    },
    timingMap: {
      'After Food': 'જમ્યા પછી',
      'Before Food': 'જમ્યા પહેલાં',
      'With Food': 'જમવા સાથે',
      'At Bedtime': 'રાત્રે સૂતી વખતે',
      'Empty Stomach': 'ખાલી પેટે',
      'As Directed': 'સૂચના મુજબ',
    },
  },
};
