/**
 * Simple manual WhatsApp sharing utility using official wa.me links.
 * Requires zero WhatsApp Business API setup, tokens, or template approvals.
 * IMPORTANT: Never include diagnoses, prescriptions, or sensitive clinical notes in messages.
 */

export function normalizeWhatsAppDigits(raw: string | undefined | null, defaultCountryCode = '91'): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D+/g, '');
  if (!digits) return null;
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    return `${defaultCountryCode}${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]/.test(digits.slice(1))) {
    return `${defaultCountryCode}${digits.slice(1)}`;
  }
  if (digits.length >= 11 && digits.length <= 15) {
    return digits;
  }
  return null;
}

export function buildWhatsAppShareUrl(phone: string | undefined | null, message: string): string {
  const encodedText = encodeURIComponent(message.trim());
  const digits = normalizeWhatsAppDigits(phone);
  return digits ? `https://wa.me/${digits}?text=${encodedText}` : `https://wa.me/?text=${encodedText}`;
}

export function buildVideoConsultWhatsAppMessage(input: {
  hospitalName?: string;
  hospitalPhone?: string;
  patientName: string;
  doctorName: string;
  appointmentDate: string;
  slotTime: string;
  joinUrl: string;
  roomCode?: string;
}): string {
  const lines = [
    `Hello ${input.patientName},`,
    '',
    `Your online video consultation${input.hospitalName ? ` with ${input.hospitalName}` : ''} is READY.`,
    input.roomCode ? `Consultation ID: ${input.roomCode}` : '',
    `Doctor: ${input.doctorName}`,
    `Date: ${input.appointmentDate}`,
    `Time: ${input.slotTime}`,
    '',
    `Join Video Call: ${input.joinUrl}`,
    '',
    'Please open the link 5 minutes early and allow Camera & Microphone access.',
    input.hospitalPhone ? `Hospital Helpdesk: ${input.hospitalPhone}` : '',
  ].filter((line, idx, arr) => {
    if (line !== '') return true;
    return arr[idx - 1] !== '';
  });
  return lines.join('\n').trim();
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
  if (input.customText && input.customText.trim()) {
    const greeting = input.recipientName?.trim() ? `Hello ${input.recipientName.trim()},\n\n` : '';
    const signOff = input.hospitalName ? `\n\n— ${input.hospitalName}${input.hospitalPhone ? ` (${input.hospitalPhone})` : ''}` : '';
    return `${greeting}${input.customText.trim()}${signOff}`;
  }
  const lines = [
    input.recipientName?.trim() ? `Hello ${input.recipientName.trim()},` : 'Hello,',
    '',
    `This is a reminder from ${input.hospitalName || 'our hospital'}.`,
    input.doctorName ? `Doctor: ${input.doctorName}` : '',
    input.appointmentDate ? `Date: ${input.appointmentDate}` : '',
    input.slotTime ? `Time: ${input.slotTime}` : '',
    input.hospitalPhone ? `Contact: ${input.hospitalPhone}` : '',
  ].filter((line, idx, arr) => {
    if (line !== '') return true;
    return arr[idx - 1] !== '';
  });
  return lines.join('\n').trim();
}
