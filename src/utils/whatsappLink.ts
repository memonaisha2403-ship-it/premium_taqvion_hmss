/**
 * Zero-API Click-to-WhatsApp Message Sharing Engine.
 * Uses official https://wa.me/NUMBER?text=ENCODED_MESSAGE links.
 * Requires NO Meta Developer Account, NO WhatsApp Business Cloud API, NO tokens, and NO webhooks.
 * IMPORTANT: Never include diagnoses, prescriptions, or sensitive clinical details in WhatsApp messages.
 */

export type WhatsAppShareStatus =
  | 'not_shared'
  | 'message_prepared'
  | 'whatsapp_opened'
  | 'sharing_attempted'
  | 'manually_confirmed_sent';

export const WHATSAPP_SHARE_STATUS_LABELS: Record<WhatsAppShareStatus, string> = {
  not_shared: 'Not Shared',
  message_prepared: 'Message Prepared',
  whatsapp_opened: 'WhatsApp Opened',
  sharing_attempted: 'Sharing Attempted',
  manually_confirmed_sent: 'Manually Confirmed Sent',
};

export const INVALID_WHATSAPP_NUMBER_MESSAGE =
  'Please enter a valid WhatsApp mobile number with country code.';

export type SupportedMessageLang = 'en' | 'hi' | 'gu';

export const DEFAULT_WHATSAPP_TEMPLATES: Record<SupportedMessageLang, string> = {
  en: `Hello {patient_name},

Your online video consultation appointment is confirmed.

Doctor: {doctor_name}
Department: {department_name}
Date: {appointment_date}
Time: {appointment_time} IST
Appointment ID: {appointment_id}

Join your Google Meet consultation:
{secure_patient_consultation_link}

Please join using your own Google account.
If Google Meet shows "Ask to Join", tap it and wait for the authorized meeting host to admit you.
Please keep your camera and microphone ready.

Thank you,
{hospital_name}`,

  hi: `*{hospital_name}*

प्रिय {patient_name},

आपकी ऑनलाइन वीडियो परामर्श अपॉइंटमेंट सफलतापूर्वक कन्फर्म हो गई है।

*अपॉइंटमेंट विवरण*

रोगी का नाम: {patient_name}
रोगी आईडी: {patient_uhid}
डॉक्टर: {doctor_name}
विभाग: {department_name}
तारीख: {appointment_date}
समय: {appointment_time}
परामर्श प्रकार: ऑनलाइन वीडियो परामर्श
अपॉइंटमेंट आईडी: {appointment_id}

*वीडियो परामर्श से जुड़ें*

{secure_patient_consultation_link}

कृपया निर्धारित समय से कुछ मिनट पहले जुड़ें और अपना कैमरा व माइक्रोफ़ोन तैयार रखें।

सहायता के लिए कृपया हमारे अस्पताल रिसेप्शन से संपर्क करें।

यह आपका निजी परामर्श लिंक है। कृपया इसे दूसरों के साथ साझा न करें।

सादर,
{hospital_name}`,

  gu: `*{hospital_name}*

પ્રિય {patient_name},

તમારી ઓનલાઇન વિડિયો કન્સલ્ટેશન એપોઇન્ટમેન્ટ સફળતાપૂર્વક કન્ફર્મ થઈ ગઈ છે.

*એપોઇન્ટમેન્ટ વિગતો*

દર્દીનું નામ: {patient_name}
દર્દી આઈડી: {patient_uhid}
ડોક્ટર: {doctor_name}
વિભાગ: {department_name}
તારીખ: {appointment_date}
સમય: {appointment_time}
કન્સલ્ટેશન પ્રકાર: ઓનલાઇન વિડિયો કન્સલ્ટેશન
એપોઇન્ટમેન્ટ આઈડી: {appointment_id}

*વિડિયો કન્સલ્ટેશનમાં જોડાઓ*

{secure_patient_consultation_link}

કૃપા કરીને નિર્ધારિત સમયથી થોડી મિનિટ પહેલાં જોડાઓ અને તમારો કેમેરા તથા માઇક્રોફોન તૈયાર રાખો.

મદદ માટે કૃપા કરીને અમારા હોસ્પિટલ રિસેપ્શનનો સંપર્ક કરો.

આ તમારી ખાનગી કન્સલ્ટેશન લિંક છે. કૃપા કરીને તેને અન્ય લોકો સાથે શેર કરશો નહીં.

આભાર,
{hospital_name}`,
};

export function normalizeWhatsAppNumber(phone: string | undefined | null, countryCode = '91'): string {
  const cleanCc = String(countryCode || '91').replace(/\D+/g, '') || '91';
  let digits = String(phone || '').replace(/\D+/g, '');

  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    digits = `${cleanCc}${digits}`;
  }
  if (digits.length < 10 || digits.length > 15) {
    throw new Error(INVALID_WHATSAPP_NUMBER_MESSAGE);
  }
  return digits;
}

export function normalizeWhatsAppDigits(
  raw: string | undefined | null,
  defaultCountryCode = '91'
): string | null {
  try {
    return normalizeWhatsAppNumber(raw, defaultCountryCode);
  } catch {
    return null;
  }
}

export function buildWhatsAppShareUrl(
  phone: string | undefined | null,
  message: string,
  countryCode = '91'
): string {
  const encodedText = encodeURIComponent(String(message || '').trim());
  const digits = normalizeWhatsAppDigits(phone, countryCode);
  return digits ? `https://wa.me/${digits}?text=${encodedText}` : `https://wa.me/?text=${encodedText}`;
}

export function renderWhatsAppTemplate(
  template: string,
  vars: Record<string, string | undefined | null>
): string {
  return template
    .replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) => {
      const val = vars[key];
      if (val === undefined || val === null) return '';
      const str = String(val).trim();
      if (str === 'undefined' || str === 'null') return '';
      return str;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function formatDateForMessage(isoDate: string): string {
  if (!isoDate) return '';
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function formatTimeForMessage(slotTime: string): string {
  const raw = String(slotTime || '').trim();
  const m = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return raw;
  const h24 = Number(m[1]);
  const mins = m[2];
  if (Number.isNaN(h24) || h24 < 0 || h24 > 23) return raw;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${mins} ${suffix}`;
}

export function isValidGoogleMeetUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl) return false;
  return /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i.test(rawUrl.trim());
}

export function normalizeGoogleMeetHref(rawUrl: string | undefined | null): string {
  if (!isValidGoogleMeetUrl(rawUrl)) return '';
  return rawUrl!.trim().replace(/\/+$/, '');
}

export function formatDoctorDisplayName(rawName: string | undefined | null): string {
  const clean = String(rawName || '').trim().replace(/^(?:dr\.?\s+)+/i, '').trim();
  if (!clean) return 'Consultant Doctor';
  return `Dr. ${clean}`;
}

export function buildVideoConsultWhatsAppMessage(input: {
  hospitalName?: string;
  hospitalPhone?: string;
  patientName: string;
  patientUhid?: string;
  doctorName: string;
  departmentName?: string;
  appointmentDate: string;
  slotTime: string;
  joinUrl: string;
  roomCode?: string;
  language?: SupportedMessageLang;
  customTemplate?: string;
  event?: 'confirmation' | 'rescheduled' | 'cancelled';
}): string {
  const hospitalName = (input.hospitalName || 'TAQVION Care Hospital').trim();
  const patientName = (input.patientName || 'Patient').trim();
  const patientUhid = (input.patientUhid || '').trim() || 'Registered';
  const doctorName = formatDoctorDisplayName(input.doctorName);
  const departmentName = (input.departmentName || 'Telemedicine / Video Consultation').trim();
  const appointmentDate = formatDateForMessage(input.appointmentDate);
  const appointmentTime = formatTimeForMessage(input.slotTime);
  const appointmentId = (input.roomCode || '').trim() || 'CONFIRMED';
  const joinUrl = (input.joinUrl || '').trim();

  if (input.event === 'cancelled') {
    return renderWhatsAppTemplate(
      `*{hospital_name}*

Dear {patient_name},

Your online video consultation appointment has been cancelled.

*Appointment Details*

Patient Name: {patient_name}
Patient ID: {patient_uhid}
Doctor: {doctor_name}
Department: {department_name}
Appointment Date: {appointment_date}
Appointment Time: {appointment_time}
Appointment ID: {appointment_id}

Please contact our hospital reception if you would like to book a new appointment.

Regards,
{hospital_name}`,
      {
        hospital_name: hospitalName,
        patient_name: patientName,
        patient_uhid: patientUhid,
        doctor_name: doctorName,
        department_name: departmentName,
        appointment_date: appointmentDate,
        appointment_time: appointmentTime,
        appointment_id: appointmentId,
      }
    );
  }

  const lang: SupportedMessageLang = input.language || 'en';
  const baseTemplate =
    input.customTemplate?.trim() ||
    DEFAULT_WHATSAPP_TEMPLATES[lang] ||
    DEFAULT_WHATSAPP_TEMPLATES.en;

  let rendered = renderWhatsAppTemplate(baseTemplate, {
    hospital_name: hospitalName,
    hospital_phone: input.hospitalPhone || '',
    patient_name: patientName,
    patient_uhid: patientUhid,
    doctor_name: doctorName,
    department_name: departmentName,
    appointment_date: appointmentDate,
    appointment_time: appointmentTime,
    appointment_id: appointmentId,
    secure_patient_consultation_link: joinUrl,
    google_meet_url: joinUrl,
  });

  if (input.event === 'rescheduled') {
    rendered = rendered.replace(
      'Your online video consultation appointment has been successfully confirmed.',
      'Your online video consultation appointment has been rescheduled. Please note the updated date and time below.'
    );
  }

  return rendered;
}

export function buildAppointmentWhatsAppMessage(input: {
  hospitalName?: string;
  hospitalPhone?: string;
  recipientName?: string;
  doctorName?: string;
  appointmentDate?: string;
  slotTime?: string;
  customText?: string;
}): string {
  const hosp = (input.hospitalName || 'TAQVION Care Hospital').trim();
  if (input.customText && input.customText.trim()) {
    const greeting = input.recipientName?.trim() ? `Dear ${input.recipientName.trim()},\n\n` : '';
    const signOff = `\n\nRegards,\n${hosp}${input.hospitalPhone ? ` (${input.hospitalPhone})` : ''}`;
    return `${greeting}${input.customText.trim()}${signOff}`;
  }
  const lines = [
    `*${hosp}*`,
    '',
    input.recipientName?.trim() ? `Dear ${input.recipientName.trim()},` : 'Hello,',
    '',
    `This is an appointment reminder from ${hosp}.`,
    input.doctorName ? `Doctor: ${input.doctorName}` : '',
    input.appointmentDate ? `Date: ${formatDateForMessage(input.appointmentDate)}` : '',
    input.slotTime ? `Time: ${input.slotTime}` : '',
    input.hospitalPhone ? `Reception Contact: ${input.hospitalPhone}` : '',
    '',
    'Regards,',
    hosp,
  ].filter((line, idx, arr) => {
    if (line !== '') return true;
    return arr[idx - 1] !== '';
  });
  return lines.join('\n').trim();
}

export function buildBillWhatsAppMessage(input: {
  hospitalName?: string;
  hospitalPhone?: string;
  patientName: string;
  patientUhid?: string;
  billNumber: string;
  billedDate?: string;
  netPayableFormatted: string;
  paidFormatted: string;
  balanceDueFormatted: string;
  statusLabel: string;
  portalHint?: string;
  language?: SupportedMessageLang;
}): string {
  const hosp = (input.hospitalName || 'TAQVION Care Hospital').trim();
  const lang = input.language || 'en';
  const dateText = input.billedDate ? formatDateForMessage(input.billedDate) : '';

  if (lang === 'hi') {
    return [
      `*${hosp}*`,
      '',
      `प्रिय ${input.patientName},`,
      '',
      `आपका अस्पताल बिल विवरण नीचे दिया गया है:`,
      `बिल नंबर: ${input.billNumber}`,
      dateText ? `तारीख: ${dateText}` : '',
      input.patientUhid ? `रोगी आईडी: ${input.patientUhid}` : '',
      `कुल राशि: ${input.netPayableFormatted}`,
      `भुगतान प्राप्त: ${input.paidFormatted}`,
      `बकाया राशि: ${input.balanceDueFormatted}`,
      `स्थिति: ${input.statusLabel}`,
      '',
      input.portalHint || 'बिल देखने या अस्पताल QR से भुगतान करने के लिए अपने रोगी पोर्टल में लॉगिन करें।',
      input.hospitalPhone ? `सहायता: ${input.hospitalPhone}` : '',
      '',
      `सादर, ${hosp}`,
    ].filter(Boolean).join('\n').trim();
  }

  if (lang === 'gu') {
    return [
      `*${hosp}*`,
      '',
      `પ્રિય ${input.patientName},`,
      '',
      `તમારા હોસ્પિટલ બિલની વિગત નીચે મુજબ છે:`,
      `બિલ નંબર: ${input.billNumber}`,
      dateText ? `તારીખ: ${dateText}` : '',
      input.patientUhid ? `દર્દી આઈડી: ${input.patientUhid}` : '',
      `કુલ રકમ: ${input.netPayableFormatted}`,
      `ચૂકવેલ રકમ: ${input.paidFormatted}`,
      `બાકી રકમ: ${input.balanceDueFormatted}`,
      `સ્થિતિ: ${input.statusLabel}`,
      '',
      input.portalHint || 'બિલ જોવા અથવા હોસ્પિટલ QR થી ચૂકવણી કરવા દર્દી પોર્ટલમાં લૉગિન કરો.',
      input.hospitalPhone ? `સહાય: ${input.hospitalPhone}` : '',
      '',
      `આભાર, ${hosp}`,
    ].filter(Boolean).join('\n').trim();
  }

  return [
    `*${hosp}*`,
    '',
    `Hello ${input.patientName},`,
    '',
    `Here are your hospital bill details:`,
    `Bill Number: ${input.billNumber}`,
    dateText ? `Date: ${dateText}` : '',
    input.patientUhid ? `Patient ID: ${input.patientUhid}` : '',
    `Total Amount: ${input.netPayableFormatted}`,
    `Amount Paid: ${input.paidFormatted}`,
    `Balance Due: ${input.balanceDueFormatted}`,
    `Status: ${input.statusLabel}`,
    '',
    input.portalHint || 'Please sign in to your Patient Portal to view your invoice or pay via the hospital QR code.',
    input.hospitalPhone ? `Billing Help: ${input.hospitalPhone}` : '',
    '',
    `Thank you,`,
    hosp,
  ].filter(Boolean).join('\n').trim();
}

export function buildPrescriptionWhatsAppMessage(input: {
  hospitalName?: string;
  hospitalPhone?: string;
  patientName: string;
  doctorName: string;
  rxNumber: string;
  prescribedDate?: string;
  followUpDate?: string;
  verificationUrl?: string;
  language?: SupportedMessageLang;
}): string {
  const hosp = (input.hospitalName || 'TAQVION Care Hospital').trim();
  const doc = formatDoctorDisplayName(input.doctorName);
  const lang = input.language || 'en';
  const dateText = input.prescribedDate ? formatDateForMessage(input.prescribedDate) : '';
  const followText = input.followUpDate ? formatDateForMessage(input.followUpDate) : '';

  if (lang === 'hi') {
    return [
      `*${hosp}*`,
      '',
      `प्रिय ${input.patientName},`,
      '',
      `आपका हस्ताक्षरित ई-प्रिस्क्रिप्शन तैयार है।`,
      `पर्चा नंबर: ${input.rxNumber}`,
      `डॉक्टर: ${doc}`,
      dateText ? `तारीख: ${dateText}` : '',
      followText ? `अगली फॉलो-अप तिथि: ${followText}` : '',
      input.verificationUrl ? `सत्यापन लिंक: ${input.verificationUrl}` : '',
      '',
      'कृपया पूरा पर्चा देखने और डाउनलोड करने के लिए अपने रोगी पोर्टल में लॉगिन करें।',
      input.hospitalPhone ? `संपर्क: ${input.hospitalPhone}` : '',
      '',
      `सादर, ${hosp}`,
    ].filter(Boolean).join('\n').trim();
  }

  if (lang === 'gu') {
    return [
      `*${hosp}*`,
      '',
      `પ્રિય ${input.patientName},`,
      '',
      `તમારું સહી થયેલ ઈ-પ્રિસ્ક્રિપ્શન તૈયાર છે.`,
      `પ્રિસ્ક્રિપ્શન નંબર: ${input.rxNumber}`,
      `ડોક્ટર: ${doc}`,
      dateText ? `તારીખ: ${dateText}` : '',
      followText ? `ફોલો-અપ તારીખ: ${followText}` : '',
      input.verificationUrl ? `ચકાસણી લિંક: ${input.verificationUrl}` : '',
      '',
      'સંપૂર્ણ પ્રિસ્ક્રિપ્શન જોવા અને ડાઉનલોડ કરવા માટે તમારા દર્દી પોર્ટલમાં લૉગિન કરો.',
      input.hospitalPhone ? `સંપર્ક: ${input.hospitalPhone}` : '',
      '',
      `આભાર, ${hosp}`,
    ].filter(Boolean).join('\n').trim();
  }

  return [
    `*${hosp}*`,
    '',
    `Hello ${input.patientName},`,
    '',
    `Your signed prescription from ${hosp} is ready.`,
    `Prescription No: ${input.rxNumber}`,
    `Doctor: ${doc}`,
    dateText ? `Date: ${dateText}` : '',
    followText ? `Follow-up Date: ${followText}` : '',
    input.verificationUrl ? `Verify Prescription: ${input.verificationUrl}` : '',
    '',
    'For your privacy, full medicine details are available inside your Patient Portal.',
    input.hospitalPhone ? `Reception: ${input.hospitalPhone}` : '',
    '',
    `Thank you,`,
    hosp,
  ].filter(Boolean).join('\n').trim();
}

export type SmartWhatsAppTemplateId =
  | 'follow_up_reminder'
  | 'lab_report_ready'
  | 'discharge_ready'
  | 'post_discharge_checkin'
  | 'feedback_request'
  | 'bill_reminder';

export interface SmartWhatsAppTemplateDef {
  id: SmartWhatsAppTemplateId;
  label: string;
  description: string;
  templates: Record<SupportedMessageLang, string>;
}

/**
 * Privacy-safe manual Click-to-WhatsApp template library (EN / HI / GU).
 * Intentionally excludes diagnoses, lab values, and medicine names from WhatsApp text.
 */
export const SMART_WHATSAPP_TEMPLATE_LIBRARY: SmartWhatsAppTemplateDef[] = [
  {
    id: 'follow_up_reminder',
    label: 'Follow-Up Visit Reminder',
    description: 'Remind patient about their upcoming review appointment.',
    templates: {
      en: `*{hospital_name}*\n\nHello {patient_name},\n\nThis is a reminder for your upcoming follow-up visit.\nDoctor: {doctor_name}\nDate: {date}\nRef: {reference}\n\nPlease bring your TAQVION Smart Patient ID or previous prescription. Call {hospital_phone} to reschedule.\n\nThank you,\n{hospital_name}`,
      hi: `*{hospital_name}*\n\nप्रिय {patient_name},\n\nयह आपकी आगामी फॉलो-अप विज़िट का अनुस्मारक है।\nडॉक्टर: {doctor_name}\nतारीख: {date}\nसंदर्भ: {reference}\n\nकृपया अपना स्मार्ट रोगी आईडी साथ लाएं। समय बदलने के लिए {hospital_phone} पर संपर्क करें।\n\nसादर,\n{hospital_name}`,
      gu: `*{hospital_name}*\n\nપ્રિય {patient_name},\n\nઆ તમારી આગામી ફોલો-અપ મુલાકાતનું રિમાઇન્ડર છે.\nડોક્ટર: {doctor_name}\nતારીખ: {date}\nસંદર્ભ: {reference}\n\nકૃપા કરીને તમારું સ્માર્ટ દર્દી આઈડી સાથે લાવશો. સમય બદલવા {hospital_phone} પર સંપર્ક કરો.\n\nઆભાર,\n{hospital_name}`,
    },
  },
  {
    id: 'lab_report_ready',
    label: 'Lab / Imaging Report Ready',
    description: 'Notify patient that a finalized report is available in the portal.',
    templates: {
      en: `*{hospital_name}*\n\nHello {patient_name},\n\nYour finalized diagnostic report ({reference}) is now ready.\n\nFor your privacy, report values are not shared on WhatsApp. Please sign in to the Patient Portal or collect a printed copy from Reception.\nHelpdesk: {hospital_phone}\n\nThank you,\n{hospital_name}`,
      hi: `*{hospital_name}*\n\nप्रिय {patient_name},\n\nआपकी अंतिम जांच रिपोर्ट ({reference}) अब तैयार है।\n\nगोपनीयता के लिए रिपोर्ट विवरण व्हाट्सएप पर नहीं भेजे जाते। कृपया रोगी पोर्टल में लॉगिन करें या रिसेप्शन से प्रिंट प्राप्त करें।\nसहायता: {hospital_phone}\n\nसादर,\n{hospital_name}`,
      gu: `*{hospital_name}*\n\nપ્રિય {patient_name},\n\nતમારો અંતિમ તપાસ રિપોર્ટ ({reference}) હવે તૈયાર છે.\n\nગોપનીયતા માટે રિપોર્ટની વિગતો વોટ્સએપ પર મોકલવામાં આવતી નથી. કૃપા કરીને દર્દી પોર્ટલમાં લૉગિન કરો અથવા રિસેપ્શનથી પ્રિન્ટ મેળવો.\nસહાય: {hospital_phone}\n\nઆભાર,\n{hospital_name}`,
    },
  },
  {
    id: 'discharge_ready',
    label: 'Discharge Summary Ready',
    description: 'Inform family that the signed discharge summary is ready.',
    templates: {
      en: `*{hospital_name}*\n\nHello {patient_name} / Family,\n\nYour signed hospital discharge summary ({reference}) is ready.\nConsultant: {doctor_name}\nRecommended Follow-Up: {date}\n\nPlease view it in your Patient Portal or collect it from the IPD Discharge Desk.\nHelpdesk: {hospital_phone}\n\nThank you,\n{hospital_name}`,
      hi: `*{hospital_name}*\n\nप्रिय {patient_name} / परिवार,\n\nआपका हस्ताक्षरित डिस्चार्ज सारांश ({reference}) तैयार है।\nडॉक्टर: {doctor_name}\nसुझाई गई फॉलो-अप तारीख: {date}\n\nकृपया इसे रोगी पोर्टल में देखें या आईपीडी डिस्चार्ज डेस्क से प्राप्त करें।\nसहायता: {hospital_phone}\n\nसादर,\n{hospital_name}`,
      gu: `*{hospital_name}*\n\nપ્રિય {patient_name} / પરિવાર,\n\nતમારો સહી થયેલ ડિસ્ચાર્જ સારાંશ ({reference}) તૈયાર છે.\nડોક્ટર: {doctor_name}\nસૂચવેલ ફોલો-અપ તારીખ: {date}\n\nકૃપા કરીને તેને દર્દી પોર્ટલમાં જુઓ અથવા આઈપીડી ડિસ્ચાર્જ ડેસ્ક પરથી મેળવો.\nસહાય: {hospital_phone}\n\nઆભાર,\n{hospital_name}`,
    },
  },
  {
    id: 'post_discharge_checkin',
    label: 'Post-Discharge Care Check-In',
    description: 'Warm recovery check-in after returning home.',
    templates: {
      en: `*{hospital_name}*\n\nHello {patient_name},\n\nWe hope your recovery at home is going smoothly.\n\nPlease continue your doctor's prescribed care plan from your Patient Portal. For any concerns or urgent symptoms, contact {hospital_phone} or visit the Emergency desk.\n\nWishing you a speedy recovery,\n{hospital_name}`,
      hi: `*{hospital_name}*\n\nप्रिय {patient_name},\n\nहम आशा करते हैं कि घर पर आपका स्वास्थ्य लाभ अच्छा चल रहा है।\n\nकृपया अपने रोगी पोर्टल में दी गई डॉक्टर की सलाह का पालन करें। किसी भी समस्या या आपात स्थिति में {hospital_phone} पर संपर्क करें।\n\nशीघ्र स्वास्थ्य लाभ की कामना,\n{hospital_name}`,
      gu: `*{hospital_name}*\n\nપ્રિય {patient_name},\n\nઅમે આશા રાખીએ છીએ કે ઘરે તમારી તબિયત ઝડપથી સુધરી રહી છે.\n\nકૃપા કરીને તમારા દર્દી પોર્ટલમાં આપેલી ડોક્ટરની સલાહનું પાલન કરો. કોઈપણ તકલીફ માટે {hospital_phone} પર સંપર્ક કરો.\n\nઝડપી સ્વસ્થતાની શુભેચ્છા,\n{hospital_name}`,
    },
  },
  {
    id: 'feedback_request',
    label: 'Patient Feedback Request',
    description: 'Invite the patient to share their care experience.',
    templates: {
      en: `*{hospital_name}*\n\nHello {patient_name},\n\nThank you for choosing {hospital_name}. Your feedback helps us serve patients better.\n\nPlease sign in to your Patient Portal → Profile & Privacy to share a quick rating about your visit ({reference}).\n\nWarm regards,\n{hospital_name}`,
      hi: `*{hospital_name}*\n\nप्रिय {patient_name},\n\n{hospital_name} चुनने के लिए धन्यवाद। आपकी प्रतिक्रिया हमें बेहतर सेवा देने में मदद करती है।\n\nकृपया अपनी विज़िट ({reference}) का अनुभव साझा करने के लिए रोगी पोर्टल → प्रोफ़ाइल और सहमति पर जाएं।\n\nसादर,\n{hospital_name}`,
      gu: `*{hospital_name}*\n\nપ્રિય {patient_name},\n\n{hospital_name} પસંદ કરવા બદલ આભાર. તમારો પ્રતિસાદ અમને વધુ સારી સેવા આપવામાં મદદ કરે છે.\n\nતમારી મુલાકાત ({reference}) નો અનુભવ શેર કરવા દર્દી પોર્ટલ → પ્રોફાઇલ અને સંમતિ પર જાઓ.\n\nઆભાર,\n{hospital_name}`,
    },
  },
  {
    id: 'bill_reminder',
    label: 'Payment / Bill Reminder',
    description: 'Gentle reminder to review or settle an open bill.',
    templates: {
      en: `*{hospital_name}*\n\nHello {patient_name},\n\nThis is a gentle reminder regarding your hospital bill ({reference}).\nDate: {date}\n\nPlease sign in to your Patient Portal to view the invoice and pay securely via the hospital QR code.\nBilling Help: {hospital_phone}\n\nThank you,\n{hospital_name}`,
      hi: `*{hospital_name}*\n\nप्रिय {patient_name},\n\nयह आपके अस्पताल बिल ({reference}) के संबंध में एक सौम्य अनुस्मारक है।\nतारीख: {date}\n\nकृपया बिल देखने और अस्पताल QR से भुगतान करने के लिए अपने रोगी पोर्टल में लॉगिन करें।\nबिलिंग सहायता: {hospital_phone}\n\nसादर,\n{hospital_name}`,
      gu: `*{hospital_name}*\n\nપ્રિય {patient_name},\n\nઆ તમારા હોસ્પિટલ બિલ ({reference}) અંગેનું નમ્ર રિમાઇન્ડર છે.\nતારીખ: {date}\n\nબિલ જોવા અને હોસ્પિટલ QR થી ચૂકવણી કરવા દર્દી પોર્ટલમાં લૉગિન કરો.\nબિલિંગ સહાય: {hospital_phone}\n\nઆભાર,\n{hospital_name}`,
    },
  },
];

export function buildSmartWhatsAppTemplateMessage(
  templateId: SmartWhatsAppTemplateId,
  language: SupportedMessageLang,
  vars: {
    hospitalName?: string;
    hospitalPhone?: string;
    patientName: string;
    doctorName?: string;
    date?: string;
    reference?: string;
  }
): string {
  const def =
    SMART_WHATSAPP_TEMPLATE_LIBRARY.find((t) => t.id === templateId) ??
    SMART_WHATSAPP_TEMPLATE_LIBRARY[0];
  const raw = def.templates[language] ?? def.templates.en;
  return renderWhatsAppTemplate(raw, {
    hospital_name: (vars.hospitalName || 'TAQVION Care Hospital').trim(),
    hospital_phone: (vars.hospitalPhone || 'Reception').trim(),
    patient_name: (vars.patientName || 'Patient').trim(),
    doctor_name: vars.doctorName ? formatDoctorDisplayName(vars.doctorName) : 'Your Consultant',
    date: vars.date ? formatDateForMessage(vars.date) : 'As scheduled',
    reference: (vars.reference || 'On record').trim(),
  });
}

