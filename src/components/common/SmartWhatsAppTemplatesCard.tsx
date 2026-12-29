import { useMemo, useState } from 'react';
import { Copy, MessageCircle, ShieldCheck } from 'lucide-react';
import {
  buildSmartWhatsAppTemplateMessage,
  buildWhatsAppShareUrl,
  normalizeWhatsAppDigits,
  SMART_WHATSAPP_TEMPLATE_LIBRARY,
  type SmartWhatsAppTemplateId,
  type SupportedMessageLang,
} from '../../utils/whatsappLink';
import { useToastStore } from '../../store/useToastStore';
import { Button, Input, Select } from '../ui';

interface SmartWhatsAppTemplatesCardProps {
  hospitalName: string;
  hospitalPhone?: string;
}

/**
 * Privacy-safe manual Click-to-WhatsApp template library (EN / HI / GU).
 * Preserves the existing doctor-wise Google Meet link workflow without API credentials.
 */
export function SmartWhatsAppTemplatesCard({
  hospitalName,
  hospitalPhone,
}: SmartWhatsAppTemplatesCardProps) {
  const pushToast = useToastStore((s) => s.push);
  const [templateId, setTemplateId] = useState<SmartWhatsAppTemplateId>('follow_up_reminder');
  const [lang, setLang] = useState<SupportedMessageLang>('en');
  const [patientName, setPatientName] = useState('');
  const [phone, setPhone] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [date, setDate] = useState('');
  const [reference, setReference] = useState('');

  const selectedDef = useMemo(
    () =>
      SMART_WHATSAPP_TEMPLATE_LIBRARY.find((t) => t.id === templateId) ??
      SMART_WHATSAPP_TEMPLATE_LIBRARY[0],
    [templateId]
  );

  const preview = useMemo(
    () =>
      buildSmartWhatsAppTemplateMessage(templateId, lang, {
        hospitalName,
        hospitalPhone,
        patientName: patientName || 'Patient Name',
        doctorName: doctorName || undefined,
        date: date || undefined,
        reference: reference || undefined,
      }),
    [templateId, lang, hospitalName, hospitalPhone, patientName, doctorName, date, reference]
  );

  const validPhone = Boolean(normalizeWhatsAppDigits(phone));

  const handleOpenWhatsApp = () => {
    const url = buildWhatsAppShareUrl(phone, preview);
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.click();
    pushToast({
      variant: 'success',
      title: 'WhatsApp opened',
      message: 'Review the pre-filled privacy-safe message and tap Send in WhatsApp.',
    });
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#020B2D]">
            Smart WhatsApp Communication Center (EN / HI / GU)
          </h3>
          <p className="text-xs text-slate-600">
            Hospital-ready manual Click-to-WhatsApp templates for follow-ups, reports, discharge,
            wellness check-ins, feedback, and billing reminders.
          </p>
        </div>
        <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
          {(['en', 'hi', 'gu'] as SupportedMessageLang[]).map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => setLang(code)}
              className={`rounded-md px-2.5 py-1 uppercase cursor-pointer ${
                lang === code ? 'bg-[#020B2D] text-white' : 'text-slate-600'
              }`}
            >
              {code}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <Select
          label="Template"
          value={templateId}
          onChange={(e) => setTemplateId(e.target.value as SmartWhatsAppTemplateId)}
          options={SMART_WHATSAPP_TEMPLATE_LIBRARY.map((t) => ({
            value: t.id,
            label: t.label,
          }))}
        />
        <Input
          label="Patient Name"
          value={patientName}
          onChange={(e) => setPatientName(e.target.value)}
          placeholder="e.g. Meera Patel"
        />
        <Input
          label="WhatsApp Mobile"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="10-digit mobile (+91)"
        />
        <Input
          label="Doctor Name (optional)"
          value={doctorName}
          onChange={(e) => setDoctorName(e.target.value)}
          placeholder="e.g. Kavita Deshmukh"
        />
        <Input
          label="Date (optional)"
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <Input
          label="Reference # (optional)"
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          placeholder="e.g. BILL-104 / LAB-22 / IPD-9"
        />
      </div>

      <div className="text-[11px] text-slate-500">{selectedDef.description}</div>

      <pre className="whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-[#020B2D] font-sans leading-relaxed">
        {preview}
      </pre>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
          <ShieldCheck className="h-3.5 w-3.5 text-[#0F1D4A] shrink-0" />
          Privacy-safe: excludes diagnoses, test values, and medicine names.
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Copy className="h-3.5 w-3.5" />}
            onClick={() => {
              void navigator.clipboard?.writeText(preview);
              pushToast({ variant: 'info', title: 'Template message copied' });
            }}
          >
            Copy Message
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!validPhone}
            leftIcon={<MessageCircle className="h-3.5 w-3.5" />}
            onClick={handleOpenWhatsApp}
          >
            Open WhatsApp
          </Button>
        </div>
      </div>
    </div>
  );
}
