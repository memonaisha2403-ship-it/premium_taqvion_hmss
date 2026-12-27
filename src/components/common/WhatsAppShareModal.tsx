import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  MessageCircle,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { Button, Input, Modal, Textarea } from '../ui';
import {
  buildWhatsAppShareUrl,
  INVALID_WHATSAPP_NUMBER_MESSAGE,
  normalizeWhatsAppDigits,
} from '../../utils/whatsappLink';
import { getAuthToken } from '../../api/cloudSync';
import { useToastStore } from '../../store/useToastStore';

export interface WhatsAppShareModalProps {
  open: boolean;
  onClose: () => void;
  hospitalId?: string;
  hospitalName: string;
  senderDepartment?: string;
  patientName: string;
  initialPhone?: string;
  defaultCountryCode?: string;
  documentType: string;
  documentName: string;
  initialMessage: string;
  allowEditPhone?: boolean;
  onDownloadDocument?: () => void;
  onShareEvent?: (event: {
    mode: 'manual' | 'api';
    status: 'whatsapp_opened' | 'provider_submitted' | 'failed';
    phoneDigits: string;
  }) => void;
}

export function WhatsAppShareModal({
  open,
  onClose,
  hospitalId,
  hospitalName,
  senderDepartment = 'Hospital Desk',
  patientName,
  initialPhone = '',
  defaultCountryCode = '91',
  documentType,
  documentName,
  initialMessage,
  allowEditPhone = true,
  onDownloadDocument,
  onShareEvent,
}: WhatsAppShareModalProps) {
  const pushToast = useToastStore((s) => s.push);
  const [phone, setPhone] = useState(initialPhone);
  const [message, setMessage] = useState(initialMessage);
  const [consentConfirmed, setConsentConfirmed] = useState(true);
  const [copied, setCopied] = useState(false);
  const [sendingApi, setSendingApi] = useState(false);
  const [apiStatusNote, setApiStatusNote] = useState<string | null>(null);
  const [manualOpened, setManualOpened] = useState(false);
  const [cloudConfigured, setCloudConfigured] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPhone(initialPhone);
    setMessage(initialMessage);
    setConsentConfirmed(true);
    setCopied(false);
    setApiStatusNote(null);
    setManualOpened(false);

    if (hospitalId && getAuthToken()) {
      fetch(`/api/v1/telemedicine/whatsapp-status?hospitalId=${encodeURIComponent(hospitalId)}`, {
        headers: { Authorization: `Bearer ${getAuthToken()}` },
        cache: 'no-store',
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { configured?: boolean } | null) => {
          setCloudConfigured(Boolean(data?.configured));
        })
        .catch(() => setCloudConfigured(false));
    } else {
      setCloudConfigured(false);
    }
  }, [open, initialPhone, initialMessage, hospitalId]);

  if (!open) return null;

  const digits = normalizeWhatsAppDigits(phone, defaultCountryCode);
  const phoneError = phone.trim().length > 0 && !digits ? INVALID_WHATSAPP_NUMBER_MESSAGE : null;
  const waHref = buildWhatsAppShareUrl(phone, message, defaultCountryCode);

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(message);
      setCopied(true);
      pushToast({ variant: 'info', title: 'Message copied to clipboard' });
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      pushToast({ variant: 'error', title: 'Could not copy message' });
    }
  };

  const handleSendViaOfficialApi = async () => {
    if (!hospitalId || !digits) return;
    setSendingApi(true);
    setApiStatusNote(null);
    try {
      const token = getAuthToken();
      const res = await fetch('/api/v1/integrations/whatsapp/send-any', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          hospitalId,
          toPhone: `+${digits}`,
          recipientName: patientName,
          messageText: message,
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (!res.ok || !data?.ok) {
        const errMsg = data?.message || 'Official WhatsApp API did not accept this message.';
        setApiStatusNote(`Not sent via API: ${errMsg}. Use Manual WhatsApp below instead.`);
        onShareEvent?.({ mode: 'api', status: 'failed', phoneDigits: digits });
        return;
      }
      setApiStatusNote(
        'Submitted to Official WhatsApp Business API. Actual delivery depends on WhatsApp provider confirmation.'
      );
      pushToast({
        variant: 'info',
        title: 'Submitted to WhatsApp provider',
        message: 'Check delivery logs for final recipient status.',
      });
      onShareEvent?.({ mode: 'api', status: 'provider_submitted', phoneDigits: digits });
    } catch {
      setApiStatusNote('Network error contacting WhatsApp Business API. Use Manual WhatsApp below instead.');
      onShareEvent?.({ mode: 'api', status: 'failed', phoneDigits: digits });
    } finally {
      setSendingApi(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Share via WhatsApp"
      subtitle={`${documentType} · ${documentName}`}
      maxWidthClass="max-w-xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {onDownloadDocument && (
            <Button
              variant="outline"
              leftIcon={<Download className="h-3.5 w-3.5" />}
              onClick={onDownloadDocument}
            >
              Print / Save PDF
            </Button>
          )}
          <Button
            variant="outline"
            leftIcon={copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            onClick={() => void handleCopy()}
          >
            {copied ? 'Copied' : 'Copy Message'}
          </Button>
          {cloudConfigured && (
            <Button
              variant="primary"
              isLoading={sendingApi}
              disabled={!digits || !consentConfirmed || !message.trim()}
              leftIcon={<Send className="h-3.5 w-3.5" />}
              onClick={() => void handleSendViaOfficialApi()}
            >
              Send via Business API
            </Button>
          )}
          {digits && consentConfirmed && message.trim() ? (
            <a
              href={waHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                setManualOpened(true);
                onShareEvent?.({ mode: 'manual', status: 'whatsapp_opened', phoneDigits: digits });
              }}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#16A34A] px-4 text-xs sm:text-sm font-semibold text-white hover:bg-[#15803D] transition-colors"
            >
              <MessageCircle className="h-4 w-4" />
              <span>Open WhatsApp</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          ) : (
            <Button variant="primary" disabled leftIcon={<MessageCircle className="h-4 w-4" />}>
              Open WhatsApp
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div>
            <div className="text-[11px] text-slate-500">Patient / Recipient</div>
            <div className="font-bold text-[#020B2D]">{patientName}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Document</div>
            <div className="font-semibold text-[#020B2D]">
              {documentType}: <span className="font-mono">{documentName}</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Hospital</div>
            <div className="font-semibold text-[#020B2D]">{hospitalName}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Sender Department</div>
            <div className="font-semibold text-[#020B2D]">{senderDepartment}</div>
          </div>
        </div>

        <Input
          label="Recipient WhatsApp Mobile (with country code)"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          disabled={!allowEditPhone}
          placeholder="e.g. +91 9876543210"
          error={phoneError ?? undefined}
        />

        <Textarea
          label="Message Preview"
          rows={6}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />

        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 flex items-start gap-2">
          <ShieldCheck className="h-4 w-4 text-[#020B2D] shrink-0 mt-0.5" />
          <div>
            <strong>Privacy check:</strong> Avoid sharing sensitive diagnoses or confidential clinical details in plain WhatsApp text. To attach a PDF file during manual sharing, save the PDF using <em>Print / Save PDF</em> and attach it inside WhatsApp.
          </div>
        </div>

        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
          <strong>Sharing Mode:</strong>{' '}
          {cloudConfigured
            ? 'Official WhatsApp Business API is configured for this hospital. You may submit through the Business API or open WhatsApp manually.'
            : 'Manual WhatsApp Sharing (click-to-chat). Opening WhatsApp prepares the message only — TAQVION HMS does not automatically mark it delivered.'}
        </div>

        {manualOpened && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] text-blue-900">
            <strong>Status: WhatsApp Opened.</strong> Please review and tap Send inside WhatsApp to complete sharing with the recipient.
          </div>
        )}

        {apiStatusNote && (
          <div className="rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-2 text-[11px] text-[#020B2D]">
            {apiStatusNote}
          </div>
        )}

        <label className="flex items-start gap-2 cursor-pointer text-[11px] text-slate-700">
          <input
            type="checkbox"
            checked={consentConfirmed}
            onChange={(e) => setConsentConfirmed(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            I confirm the recipient has consented to receive this hospital communication on WhatsApp and the mobile number belongs to the authorized patient/guardian.
          </span>
        </label>
      </div>
    </Modal>
  );
}
