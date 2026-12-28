import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import {
  CheckCircle2,
  ImageOff,
  QrCode,
  Save,
  Trash2,
  Upload,
  AlertTriangle,
} from 'lucide-react';
import { paymentQrClient } from '../../api/paymentQrClient';
import { useToastStore } from '../../store/useToastStore';
import type { HospitalPaymentMethod, HospitalPaymentSettings } from '../../types/paymentQr';
import { formatISTDateTime } from '../../utils/format';
import { Button, Input, Textarea } from '../ui';

interface HospitalPaymentQrSettingsProps {
  hospitalId: string;
  hospitalName: string;
  canEdit: boolean;
}

const ALL_METHODS: { id: HospitalPaymentMethod; label: string; desc: string }[] = [
  { id: 'upi_qr', label: 'Hospital UPI QR', desc: 'Patient scans your uploaded QR and submits UTR for staff verification' },
  { id: 'cash', label: 'Cash at Counter', desc: 'Collect cash at hospital reception or billing desk' },
  { id: 'bank_transfer', label: 'Bank Transfer (NEFT/IMPS)', desc: 'Direct bank transfer verified by accounts team' },
  { id: 'card', label: 'Card (Desk POS)', desc: 'Debit/credit card machine at hospital counter' },
  { id: 'online_gateway', label: 'Online Payment Gateway', desc: 'Only enable when a real gateway is configured on the server' },
];

const MAX_BYTES = 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export function HospitalPaymentQrSettings({
  hospitalId,
  hospitalName,
  canEdit,
}: HospitalPaymentQrSettingsProps) {
  const pushToast = useToastStore((s) => s.push);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [qrEnabled, setQrEnabled] = useState(false);
  const [qrImageDataUrl, setQrImageDataUrl] = useState<string | undefined>(undefined);
  const [displayName, setDisplayName] = useState(hospitalName);
  const [upiId, setUpiId] = useState('');
  const [instructions, setInstructions] = useState(
    'Scan the hospital UPI QR using any UPI app (GPay, PhonePe, Paytm, BHIM), then submit your UTR reference number for billing verification.'
  );
  const [enabledMethods, setEnabledMethods] = useState<HospitalPaymentMethod[]>(['upi_qr', 'cash', 'bank_transfer']);
  const [meta, setMeta] = useState<Pick<HospitalPaymentSettings, 'updatedAt' | 'updatedByName'>>({});

  const loadSettings = useCallback(async () => {
    if (!hospitalId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await paymentQrClient.getHospitalSettings(hospitalId);
      const s = res.settings;
      setQrEnabled(Boolean(s.qrEnabled));
      setQrImageDataUrl(s.qrImageDataUrl);
      setDisplayName(s.displayName || hospitalName);
      setUpiId(s.upiId || '');
      setInstructions(
        s.instructions ||
          'Scan the hospital UPI QR using any UPI app (GPay, PhonePe, Paytm, BHIM), then submit your UTR reference number for billing verification.'
      );
      setEnabledMethods(
        Array.isArray(s.enabledMethods) && s.enabledMethods.length > 0
          ? s.enabledMethods
          : ['upi_qr', 'cash', 'bank_transfer']
      );
      setMeta({ updatedAt: s.updatedAt, updatedByName: s.updatedByName });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load payment settings.');
    } finally {
      setLoading(false);
    }
  }, [hospitalId, hospitalName]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!ALLOWED_TYPES.has(file.type)) {
      pushToast({
        variant: 'error',
        title: 'Unsupported image format',
        message: 'Upload a PNG, JPEG, or WebP QR image.',
      });
      return;
    }
    if (file.size > MAX_BYTES) {
      pushToast({
        variant: 'error',
        title: 'Image too large',
        message: 'Please keep the QR image under 1 MB.',
      });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const out = typeof reader.result === 'string' ? reader.result : '';
      if (out) {
        setQrImageDataUrl(out);
        setQrEnabled(true);
      }
    };
    reader.readAsDataURL(file);
  };

  const toggleMethod = (id: HospitalPaymentMethod) => {
    setEnabledMethods((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((m) => m !== id) : prev) : [...prev, id]
    );
  };

  const handleSave = async () => {
    if (!displayName.trim()) {
      pushToast({ variant: 'error', title: 'Payment display name is required' });
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await paymentQrClient.saveHospitalSettings(hospitalId, {
        qrEnabled,
        qrImageDataUrl: qrImageDataUrl ?? null,
        displayName: displayName.trim(),
        upiId: upiId.trim(),
        instructions: instructions.trim(),
        enabledMethods,
      });
      setMeta({ updatedAt: res.settings.updatedAt, updatedByName: res.settings.updatedByName });
      setQrImageDataUrl(res.settings.qrImageDataUrl);
      pushToast({
        variant: 'success',
        title: 'Hospital payment QR settings saved',
        message: 'This QR is isolated exclusively to this hospital tenant.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save payment settings.';
      setError(msg);
      pushToast({ variant: 'error', title: 'Save failed', message: msg });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
        Loading hospital payment QR configuration...
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#020B2D]">Hospital Payment QR &amp; Methods</h2>
            <p className="text-xs text-slate-600">
              Configured exclusively for <strong>{hospitalName}</strong>. Static QR payments require billing staff verification before marking a bill paid.
            </p>
          </div>
          {canEdit && (
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Save className="h-4 w-4" />}
              isLoading={saving}
              onClick={handleSave}
            >
              Save Payment Settings
            </Button>
          )}
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <QrCode className="h-4 w-4 text-[#020B2D]" />
              <span className="text-xs font-bold text-[#020B2D]">UPI QR Code Image (PNG, JPEG, or WebP · Max 1 MB)</span>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
              <input
                type="checkbox"
                checked={qrEnabled}
                disabled={!canEdit}
                onChange={(e) => setQrEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              Enable QR Payments in Patient Portal
            </label>
          </div>

          {canEdit && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#020B2D] hover:bg-slate-100 cursor-pointer">
                <Upload className="h-3.5 w-3.5" />
                {qrImageDataUrl ? 'Replace QR Image' : 'Upload Hospital QR Code'}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>
              {qrImageDataUrl && (
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Trash2 className="h-3.5 w-3.5 text-red-600" />}
                  onClick={() => {
                    setQrImageDataUrl(undefined);
                    setQrEnabled(false);
                  }}
                >
                  Remove QR
                </Button>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Hospital Payment Display Name"
            value={displayName}
            disabled={!canEdit}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="e.g., Arogya Care Hospital Billing"
          />
          <Input
            label="Hospital UPI ID (Optional)"
            value={upiId}
            disabled={!canEdit}
            onChange={(e) => setUpiId(e.target.value)}
            placeholder="e.g., arogyacare@okhdfcbank"
          />
        </div>

        <Textarea
          label="Patient Payment Instructions"
          rows={3}
          value={instructions}
          disabled={!canEdit}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="Instructions shown beside the QR code in the Patient Portal..."
        />

        <div className="space-y-2">
          <div className="text-xs font-bold text-[#020B2D]">Supported Payment Methods</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {ALL_METHODS.map((m) => (
              <label
                key={m.id}
                className="flex items-start gap-2 rounded-lg border border-slate-200 p-2.5 text-xs cursor-pointer hover:bg-slate-50"
              >
                <input
                  type="checkbox"
                  checked={enabledMethods.includes(m.id)}
                  disabled={!canEdit}
                  onChange={() => toggleMethod(m.id)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300"
                />
                <span>
                  <span className="font-semibold text-[#020B2D] block">{m.label}</span>
                  <span className="text-[11px] text-slate-500">{m.desc}</span>
                </span>
              </label>
            ))}
          </div>
        </div>

        {meta.updatedAt && (
          <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
            <span>
              Last updated {formatISTDateTime(meta.updatedAt)}
              {meta.updatedByName ? ` by ${meta.updatedByName}` : ''}
            </span>
          </div>
        )}
      </div>

      {/* Live Patient Preview */}
      <div className="lg:col-span-5 space-y-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <div className="text-xs font-bold text-[#020B2D]">Patient View Preview</div>
            <div className="text-[11px] text-slate-500">
              How patients of {hospitalName} see the Pay Hospital Bill screen
            </div>
          </div>

          <div className="space-y-3 text-center">
            <div className="text-sm font-bold text-[#020B2D]">{displayName || hospitalName}</div>
            {qrEnabled && qrImageDataUrl ? (
              <div className="inline-block rounded-xl border border-slate-200 bg-white p-3">
                <img
                  src={qrImageDataUrl}
                  alt={`UPI QR code preview for ${displayName || hospitalName}`}
                  referrerPolicy="no-referrer"
                  className="h-52 w-52 object-contain mx-auto"
                />
              </div>
            ) : (
              <div className="mx-auto flex h-44 w-56 flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 text-center text-xs text-slate-500 gap-2">
                <ImageOff className="h-6 w-6 text-slate-400" />
                <span>
                  {qrImageDataUrl
                    ? 'QR payment is currently turned off. Patients will be asked to contact reception.'
                    : 'No QR image uploaded yet. Patients will see a fallback message to pay at the billing desk.'}
                </span>
              </div>
            )}

            {upiId && qrEnabled && (
              <div className="font-mono text-xs font-semibold text-[#020B2D] bg-slate-50 rounded-lg border border-slate-200 py-1.5 px-3 inline-block">
                UPI ID: {upiId}
              </div>
            )}

            {instructions && (
              <p className="text-xs text-slate-600 text-left leading-relaxed border-t border-slate-100 pt-3">
                {instructions}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
