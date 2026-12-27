import { useEffect, useState, type ChangeEvent } from 'react';
import { QrCode, Save, Trash2, Upload } from 'lucide-react';
import type { HospitalPaymentQrConfig } from '../../types/billing';
import {
  DEFAULT_ACCEPTED_UPI_METHODS,
  isValidSafeQrDataUrl,
  isValidUpiId,
  paymentQrClient,
} from '../../api/paymentQrClient';
import { formatISTDateTime } from '../../utils/format';
import { useToastStore } from '../../store/useToastStore';
import { Button, Input, Modal, StatusChip, Textarea } from '../ui';

interface Props {
  hospitalId: string;
  hospitalName: string;
  canEdit: boolean;
}

export function HospitalPaymentQrSettingsPanel({ hospitalId, hospitalName, canEdit }: Props) {
  const pushToast = useToastStore((s) => s.push);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);
  const [config, setConfig] = useState<HospitalPaymentQrConfig | null>(null);

  const [active, setActive] = useState(false);
  const [displayName, setDisplayName] = useState(hospitalName);
  const [accountHolderName, setAccountHolderName] = useState(hospitalName);
  const [upiId, setUpiId] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string | undefined>(undefined);
  const [qrPendingChange, setQrPendingChange] = useState<string | null | undefined>(undefined);
  const [instructions, setInstructions] = useState(
    'Scan the hospital UPI QR code using any UPI app. After paying, click "I Have Paid" and enter your UTR / transaction reference number so our billing desk can verify and issue your receipt.'
  );
  const [acceptedMethods, setAcceptedMethods] = useState<string[]>(DEFAULT_ACCEPTED_UPI_METHODS);
  const [verificationContact, setVerificationContact] = useState('');
  const [merchantNote, setMerchantNote] = useState('');

  const hydrate = (cfg: HospitalPaymentQrConfig | null) => {
    setConfig(cfg);
    setQrPendingChange(undefined);
    if (!cfg) {
      setActive(false);
      setDisplayName(hospitalName);
      setAccountHolderName(hospitalName);
      setUpiId('');
      setQrDataUrl(undefined);
      setAcceptedMethods(DEFAULT_ACCEPTED_UPI_METHODS);
      setVerificationContact('');
      setMerchantNote('');
      return;
    }
    setActive(cfg.active);
    setDisplayName(cfg.displayName || hospitalName);
    setAccountHolderName(cfg.accountHolderName || hospitalName);
    setUpiId(cfg.upiId || '');
    setQrDataUrl(cfg.qrImageDataUrl);
    setInstructions(cfg.instructions || '');
    setAcceptedMethods(
      cfg.acceptedMethods?.length ? cfg.acceptedMethods : DEFAULT_ACCEPTED_UPI_METHODS
    );
    setVerificationContact(cfg.verificationContact || '');
    setMerchantNote(cfg.merchantNote || '');
  };

  useEffect(() => {
    setLoading(true);
    paymentQrClient
      .getConfig(hospitalId)
      .then(hydrate)
      .catch((err) => {
        pushToast({
          variant: 'error',
          title: 'Failed to load UPI QR settings',
          message: err instanceof Error ? err.message : undefined,
        });
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hospitalId]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      pushToast({ variant: 'error', title: 'Unsupported file', message: 'Upload PNG, JPG, or WebP only.' });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      pushToast({ variant: 'error', title: 'File too large', message: 'Maximum QR image size is 2 MB.' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!isValidSafeQrDataUrl(result)) {
        pushToast({ variant: 'error', title: 'Invalid image content' });
        return;
      }
      setQrDataUrl(result);
      setQrPendingChange(result);
    };
    reader.readAsDataURL(file);
  };

  const toggleMethod = (method: string) => {
    setAcceptedMethods((prev) =>
      prev.includes(method) ? prev.filter((m) => m !== method) : [...prev, method]
    );
  };

  const handleSave = async () => {
    if (upiId.trim() && !isValidUpiId(upiId.trim())) {
      pushToast({ variant: 'error', title: 'Invalid UPI ID', message: 'Example format: hospitalname@okaxis' });
      return;
    }
    if (active && !qrDataUrl && !upiId.trim()) {
      pushToast({
        variant: 'error',
        title: 'QR or UPI ID required',
        message: 'Upload a UPI QR image or enter a valid UPI ID before activating.',
      });
      return;
    }
    setSaving(true);
    try {
      const saved = await paymentQrClient.saveConfig({
        hospitalId,
        active,
        displayName: displayName.trim() || hospitalName,
        accountHolderName: accountHolderName.trim() || hospitalName,
        upiId: upiId.trim() || undefined,
        qrImageDataUrl: qrPendingChange,
        instructions: instructions.trim(),
        acceptedMethods,
        verificationContact: verificationContact.trim() || undefined,
        merchantNote: merchantNote.trim() || undefined,
      });
      hydrate(saved);
      pushToast({ variant: 'success', title: 'Hospital UPI QR settings saved' });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Save failed',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRemove = async () => {
    setSaving(true);
    try {
      const saved = await paymentQrClient.removeConfig(hospitalId);
      hydrate(saved);
      setRemoveConfirmOpen(false);
      pushToast({ variant: 'info', title: 'Hospital UPI QR removed and deactivated' });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Removal failed',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-xs text-slate-500">
        Loading Hospital UPI QR settings...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#020B2D]">Hospital UPI QR Code &amp; Payment Settings</h2>
              <p className="text-[11px] text-slate-600">
                Isolated strictly to <strong>{hospitalName}</strong>. Static QR payments always enter <em>Awaiting Verification</em> until confirmed by your billing team.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <StatusChip tone={active ? 'green' : 'neutral'} label={active ? 'Active' : 'Inactive'} />
              {canEdit && (
                <Button variant="primary" size="sm" isLoading={saving} leftIcon={<Save className="h-4 w-4" />} onClick={() => void handleSave()}>
                  Save Settings
                </Button>
              )}
            </div>
          </div>

          <label className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-semibold text-[#020B2D] cursor-pointer">
            <input
              type="checkbox"
              checked={active}
              disabled={!canEdit}
              onChange={(e) => setActive(e.target.checked)}
            />
            <span>Enable Hospital UPI QR payments for patients and billing desk</span>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Payment Display Name"
              value={displayName}
              disabled={!canEdit}
              onChange={(e) => setDisplayName(e.target.value)}
            />
            <Input
              label="Account Holder / Merchant Name"
              value={accountHolderName}
              disabled={!canEdit}
              onChange={(e) => setAccountHolderName(e.target.value)}
            />
            <Input
              label="UPI ID (optional)"
              value={upiId}
              disabled={!canEdit}
              onChange={(e) => setUpiId(e.target.value)}
              placeholder="hospital@okaxis"
            />
            <Input
              label="Verification Desk Contact (optional)"
              value={verificationContact}
              disabled={!canEdit}
              onChange={(e) => setVerificationContact(e.target.value)}
              placeholder="e.g. Billing Desk +91 98XXXXXXXX"
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-slate-700">Accepted UPI Methods</div>
            <div className="flex flex-wrap gap-2">
              {DEFAULT_ACCEPTED_UPI_METHODS.map((m) => (
                <label
                  key={m}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                    acceptedMethods.includes(m)
                      ? 'border-[#020B2D] bg-[#020B2D]/5 text-[#020B2D]'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={acceptedMethods.includes(m)}
                    disabled={!canEdit}
                    onChange={() => toggleMethod(m)}
                  />
                  <span>{m}</span>
                </label>
              ))}
            </div>
          </div>

          <Textarea
            label="Patient Payment Instructions"
            rows={3}
            disabled={!canEdit}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
          />

          <Input
            label="Internal Bank / Merchant Reference Note (staff only — hidden from patients)"
            value={merchantNote}
            disabled={!canEdit}
            onChange={(e) => setMerchantNote(e.target.value)}
            placeholder="e.g. HDFC Current A/c ending 4821"
          />

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
            {canEdit && (
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#020B2D] hover:bg-slate-50 cursor-pointer">
                <Upload className="h-3.5 w-3.5" />
                <span>{qrDataUrl ? 'Replace QR Image' : 'Upload QR Image'}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>
            )}
            {canEdit && qrDataUrl && (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Trash2 className="h-3.5 w-3.5 text-red-600" />}
                onClick={() => setRemoveConfirmOpen(true)}
              >
                Remove QR
              </Button>
            )}
            <span className="text-[11px] text-slate-500">PNG, JPG, or WebP · Max 2 MB</span>
          </div>

          {config?.updatedAt && (
            <div className="text-[11px] text-slate-500">
              Last updated: <strong>{formatISTDateTime(config.updatedAt)}</strong>
              {config.updatedByName ? ` by ${config.updatedByName}` : ''}
            </div>
          )}
        </div>

        {/* Live Unstretched QR Preview */}
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h3 className="text-xs font-bold text-[#020B2D] uppercase tracking-wide">Live Patient Preview</h3>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-col items-center text-center space-y-3">
            {qrDataUrl && isValidSafeQrDataUrl(qrDataUrl) ? (
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <img
                  src={qrDataUrl}
                  alt="Hospital UPI QR preview"
                  className="h-48 w-48 object-contain mx-auto"
                />
              </div>
            ) : (
              <div className="flex h-48 w-48 flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white text-slate-400">
                <QrCode className="h-10 w-10 mb-2" />
                <span className="text-[11px]">No QR uploaded yet</span>
              </div>
            )}
            <div>
              <div className="text-sm font-bold text-[#020B2D]">{displayName || hospitalName}</div>
              <div className="text-[11px] text-slate-600">{accountHolderName || hospitalName}</div>
              {upiId.trim() && (
                <div className="mt-1 font-mono text-xs font-semibold text-slate-700">{upiId.trim()}</div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Audit History */}
      {(config?.auditHistory?.length ?? 0) > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-3 text-xs font-bold text-[#020B2D]">
            QR Configuration Audit History
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2">Timestamp (IST)</th>
                  <th className="px-4 py-2">Action</th>
                  <th className="px-4 py-2">Changed By</th>
                  <th className="px-4 py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {config!.auditHistory!.slice(0, 15).map((entry) => (
                  <tr key={entry.id}>
                    <td className="px-4 py-2 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                      {formatISTDateTime(entry.timestamp)}
                    </td>
                    <td className="px-4 py-2">
                      <StatusChip tone={entry.action === 'removed' || entry.action === 'deactivated' ? 'amber' : 'blue'} label={entry.action} />
                    </td>
                    <td className="px-4 py-2 font-medium text-[#020B2D]">
                      {entry.actorName} <span className="text-[10px] text-slate-500">({entry.actorRole})</span>
                    </td>
                    <td className="px-4 py-2 text-slate-700">{entry.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal
        open={removeConfirmOpen}
        onClose={() => setRemoveConfirmOpen(false)}
        title="Remove Hospital UPI QR?"
        subtitle={hospitalName}
        footer={
          <>
            <Button variant="outline" onClick={() => setRemoveConfirmOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" isLoading={saving} onClick={() => void handleConfirmRemove()}>
              Yes, Remove &amp; Deactivate
            </Button>
          </>
        }
      >
        <p className="text-xs text-slate-700">
          This will remove the uploaded UPI QR image, clear the UPI ID, and deactivate QR payments for <strong>{hospitalName}</strong>. Past payment receipts and submissions remain untouched for audit compliance.
        </p>
      </Modal>
    </div>
  );
}
