import { useEffect, useState, type ChangeEvent } from 'react';
import {
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  MessageCircle,
  QrCode,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type { HospitalPaymentQrConfig, PaymentQrSubmission } from '../../types/billing';
import {
  buildUpiIntentUrl,
  isValidSafeQrDataUrl,
  isValidUpiId,
  paymentQrClient,
} from '../../api/paymentQrClient';
import { formatINR, rupeesToPaise } from '../../utils/format';
import { useToastStore } from '../../store/useToastStore';
import { Button, Input, Modal, StatusChip, Textarea } from '../ui';
import { WhatsAppShareModal } from '../common/WhatsAppShareModal';

export interface PayHospitalQrModalProps {
  open: boolean;
  onClose: () => void;
  hospitalId: string;
  hospitalName: string;
  hospitalLogoUrl?: string;
  targetType: 'bill' | 'teleconsult';
  billId?: string;
  billNumber?: string;
  teleconsultId?: string;
  appointmentId?: string;
  patientId: string;
  patientName: string;
  patientPhone?: string;
  serviceDescription: string;
  totalPaise: number;
  paidPaise: number;
  outstandingPaise: number;
  onSubmitted?: (submission: PaymentQrSubmission) => void;
}

export function PayHospitalQrModal({
  open,
  onClose,
  hospitalId,
  hospitalName,
  hospitalLogoUrl,
  targetType,
  billId,
  billNumber,
  teleconsultId,
  appointmentId,
  patientId,
  patientName,
  patientPhone,
  serviceDescription,
  totalPaise,
  paidPaise,
  outstandingPaise,
  onSubmitted,
}: PayHospitalQrModalProps) {
  const pushToast = useToastStore((s) => s.push);
  const [loading, setLoading] = useState(false);
  const [config, setConfig] = useState<HospitalPaymentQrConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [step, setStep] = useState<'pay' | 'confirm' | 'submitted'>('pay');
  const [amountRupees, setAmountRupees] = useState('');
  const [utr, setUtr] = useState('');
  const [payerUpiId, setPayerUpiId] = useState('');
  const [payerNote, setPayerNote] = useState('');
  const [proofDataUrl, setProofDataUrl] = useState<string | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submission, setSubmission] = useState<PaymentQrSubmission | null>(null);
  const [shareOpen, setShareOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setStep('pay');
    setAmountRupees((Math.max(0, outstandingPaise) / 100).toFixed(2));
    setUtr('');
    setPayerUpiId('');
    setPayerNote('');
    setProofDataUrl(undefined);
    setFormError(null);
    setSubmission(null);
    setLoadError(null);
    setLoading(true);
    paymentQrClient
      .getConfig(hospitalId)
      .then((cfg) => setConfig(cfg))
      .catch((err) => setLoadError(err instanceof Error ? err.message : 'Unable to load payment QR.'))
      .finally(() => setLoading(false));
  }, [open, hospitalId, outstandingPaise]);

  if (!open) return null;

  const isActive = Boolean(config?.active && (isValidSafeQrDataUrl(config.qrImageDataUrl) || isValidUpiId(config.upiId)));
  const payAmountPaise = Math.min(outstandingPaise, Math.max(0, rupeesToPaise(Number(amountRupees) || 0)));
  const upiIntentUrl = isActive
    ? buildUpiIntentUrl({
        upiId: config?.upiId,
        payeeName: config?.displayName || hospitalName,
        amountPaise: payAmountPaise || outstandingPaise,
        note: billNumber || serviceDescription,
      })
    : null;

  const handleCopyUpi = async () => {
    if (!config?.upiId) return;
    try {
      await navigator.clipboard?.writeText(config.upiId);
      pushToast({ variant: 'info', title: 'UPI ID copied', message: config.upiId });
    } catch {
      pushToast({ variant: 'error', title: 'Could not copy UPI ID' });
    }
  };

  const handleDownloadQr = () => {
    if (!config?.qrImageDataUrl || !isValidSafeQrDataUrl(config.qrImageDataUrl)) return;
    const link = document.createElement('a');
    link.href = config.qrImageDataUrl;
    const safeName = (config.displayName || hospitalName).replace(/[^a-zA-Z0-9_-]+/g, '_');
    link.download = `${safeName}_UPI_QR.png`;
    link.click();
  };

  const handleProofUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setFormError('Upload a PNG, JPG, or WebP screenshot only.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setFormError('Screenshot must be 2 MB or smaller.');
      return;
    }
    setFormError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (isValidSafeQrDataUrl(result)) {
        setProofDataUrl(result);
      } else {
        setFormError('Invalid image format.');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitProof = async () => {
    setFormError(null);
    const paise = rupeesToPaise(Number(amountRupees) || 0);
    if (paise <= 0 || paise > outstandingPaise) {
      setFormError(`Enter a valid amount between ₹1 and ${formatINR(outstandingPaise)}.`);
      return;
    }
    if (utr.trim().length < 6) {
      setFormError('Enter your UTR / UPI transaction reference number (at least 6 characters).');
      return;
    }
    if (payerUpiId.trim() && !isValidUpiId(payerUpiId.trim())) {
      setFormError('Enter a valid payer UPI ID (e.g. name@bank) or leave it blank.');
      return;
    }
    setSubmitting(true);
    try {
      const rec = await paymentQrClient.submitPaymentProof({
        hospitalId,
        targetType,
        billId,
        teleconsultId,
        appointmentId,
        patientId,
        serviceDescription,
        amountPaise: paise,
        utrReference: utr.trim(),
        payerUpiId: payerUpiId.trim() || undefined,
        payerNote: payerNote.trim() || undefined,
        proofImageDataUrl: proofDataUrl,
      });
      setSubmission(rec);
      setStep('submitted');
      onSubmitted?.(rec);
      pushToast({
        variant: 'info',
        title: 'Payment reference submitted',
        message: 'Status is Awaiting Verification until confirmed by hospital billing.',
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to submit payment reference.');
    } finally {
      setSubmitting(false);
    }
  };

  const shareText = [
    `*${config?.displayName || hospitalName}*`,
    'Payment Instructions',
    '',
    `Patient: ${patientName}`,
    billNumber ? `Invoice: ${billNumber}` : `Service: ${serviceDescription}`,
    `Amount Due: ${formatINR(outstandingPaise)}`,
    config?.upiId ? `UPI ID: ${config.upiId}` : '',
    '',
    config?.instructions ||
      'Please pay using the hospital UPI QR code and share your UTR / transaction reference number with the hospital billing desk for verification.',
    config?.verificationContact ? `Verification Contact: ${config.verificationContact}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={`Pay ${config?.displayName || hospitalName}`}
        subtitle={billNumber ? `Invoice ${billNumber}` : serviceDescription}
        maxWidthClass="max-w-xl"
        footer={
          step === 'pay' ? (
            <>
              <Button variant="outline" onClick={onClose}>
                Close
              </Button>
              {isActive && (
                <Button variant="primary" onClick={() => setStep('confirm')}>
                  I Have Paid — Submit Reference
                </Button>
              )}
            </>
          ) : step === 'confirm' ? (
            <>
              <Button variant="outline" onClick={() => setStep('pay')}>
                Back to QR
              </Button>
              <Button variant="primary" isLoading={submitting} onClick={() => void handleSubmitProof()}>
                Submit for Verification
              </Button>
            </>
          ) : (
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          )
        }
      >
        <div className="space-y-4 text-xs">
          {/* Hospital & Invoice Summary */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {hospitalLogoUrl && (
                <img
                  src={hospitalLogoUrl}
                  alt={hospitalName}
                  className="h-10 w-10 rounded-lg border border-slate-200 bg-white object-contain p-1 shrink-0"
                />
              )}
              <div className="min-w-0">
                <div className="font-bold text-[#020B2D] truncate">{config?.displayName || hospitalName}</div>
                <div className="text-[11px] text-slate-600 truncate">
                  {patientName} · {serviceDescription}
                </div>
              </div>
            </div>
            <div className="text-right tabular-nums">
              <div className="text-[11px] text-slate-500">Outstanding Balance</div>
              <div className="text-base font-bold text-[#020B2D]">{formatINR(outstandingPaise)}</div>
              {paidPaise > 0 && (
                <div className="text-[10px] text-slate-500">
                  Total {formatINR(totalPaise)} · Paid {formatINR(paidPaise)}
                </div>
              )}
            </div>
          </div>

          {loading && (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-slate-500">
              Loading hospital payment QR...
            </div>
          )}

          {!loading && loadError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-800">{loadError}</div>
          )}

          {!loading && !loadError && !isActive && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-center space-y-2">
              <QrCode className="h-8 w-8 mx-auto text-amber-700" />
              <div className="text-sm font-bold text-amber-900">UPI QR Payments Not Configured</div>
              <p className="text-xs text-amber-800 max-w-md mx-auto">
                This hospital has not activated an official UPI QR code yet. Please pay at the hospital billing counter or contact reception for payment assistance.
              </p>
            </div>
          )}

          {/* STEP 1: Display Active QR */}
          {!loading && !loadError && isActive && step === 'pay' && config && (
            <div className="space-y-4">
              <div className="flex flex-col items-center rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                {config.qrImageDataUrl && isValidSafeQrDataUrl(config.qrImageDataUrl) && (
                  <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                    <img
                      src={config.qrImageDataUrl}
                      alt={`${config.displayName} UPI QR Code`}
                      className="h-56 w-56 object-contain mx-auto"
                    />
                  </div>
                )}

                <div className="text-center space-y-0.5">
                  <div className="text-sm font-bold text-[#020B2D]">{config.accountHolderName}</div>
                  {config.upiId && (
                    <div className="flex items-center justify-center gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-700">{config.upiId}</span>
                      <button
                        type="button"
                        onClick={() => void handleCopyUpi()}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-[#020B2D] hover:bg-slate-100 cursor-pointer"
                      >
                        <Copy className="h-3 w-3" />
                        Copy
                      </button>
                    </div>
                  )}
                </div>

                {config.acceptedMethods.length > 0 && (
                  <div className="flex flex-wrap justify-center gap-1.5 text-[10px] font-semibold text-slate-600">
                    {config.acceptedMethods.map((m) => (
                      <span key={m} className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5">
                        {m}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap justify-center gap-2 pt-1">
                  {upiIntentUrl && (
                    <a
                      href={upiIntentUrl}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#020B2D] px-3.5 text-xs font-semibold text-white hover:bg-[#0F1D4A]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open in UPI App
                    </a>
                  )}
                  {config.qrImageDataUrl && (
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<Download className="h-3.5 w-3.5" />}
                      onClick={handleDownloadQr}
                    >
                      Download QR
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    leftIcon={<MessageCircle className="h-3.5 w-3.5" />}
                    onClick={() => setShareOpen(true)}
                  >
                    Share Instructions
                  </Button>
                </div>
              </div>

              <div className="rounded-lg border border-blue-200 bg-blue-50/80 p-3 text-[11px] text-blue-950 space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-blue-700" />
                  How Payment Verification Works
                </div>
                <p>{config.instructions}</p>
                {config.verificationContact && (
                  <p className="font-medium">Verification contact: {config.verificationContact}</p>
                )}
              </div>
            </div>
          )}

          {/* STEP 2: Honest UTR Reference Submission */}
          {step === 'confirm' && (
            <div className="space-y-3">
              {formError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800 font-medium">
                  {formError}
                </div>
              )}
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                Submitting your reference does <strong>not</strong> immediately mark the bill as Paid. Your payment status becomes <strong>Awaiting Verification</strong> until our billing desk verifies it in the hospital bank statement.
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Amount Paid (₹)"
                  type="number"
                  min={1}
                  max={outstandingPaise / 100}
                  step="0.01"
                  value={amountRupees}
                  onChange={(e) => setAmountRupees(e.target.value)}
                />
                <Input
                  label="UTR / UPI Transaction Reference *"
                  value={utr}
                  onChange={(e) => setUtr(e.target.value)}
                  placeholder="12-digit UTR or ref number"
                />
              </div>
              <Input
                label="Your UPI ID (optional)"
                value={payerUpiId}
                onChange={(e) => setPayerUpiId(e.target.value)}
                placeholder="example@okicici"
              />
              <Textarea
                label="Payment Note (optional)"
                rows={2}
                value={payerNote}
                onChange={(e) => setPayerNote(e.target.value)}
                placeholder="Account holder name or payment time"
              />
              <div className="space-y-1.5">
                <span className="block text-xs font-semibold text-slate-700">
                  Payment Screenshot (optional · PNG/JPG/WebP, max 2 MB)
                </span>
                <label className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#020B2D] hover:bg-slate-50 cursor-pointer">
                  <Upload className="h-3.5 w-3.5" />
                  <span>{proofDataUrl ? 'Replace Screenshot' : 'Upload Screenshot'}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleProofUpload}
                    className="hidden"
                  />
                </label>
                {proofDataUrl && (
                  <div className="flex items-center gap-3 pt-1">
                    <img
                      src={proofDataUrl}
                      alt="Payment proof preview"
                      className="h-16 w-16 rounded border border-slate-200 object-cover"
                    />
                    <Button variant="ghost" size="sm" onClick={() => setProofDataUrl(undefined)}>
                      Remove
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP 3: Honest Awaiting Verification Confirmation */}
          {step === 'submitted' && submission && (
            <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-5 space-y-3 text-center">
              <div className="flex justify-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                  <Clock className="h-6 w-6" />
                </div>
              </div>
              <div className="space-y-1">
                <StatusChip tone="amber" label="Awaiting Verification" />
                <h3 className="text-base font-bold text-[#020B2D] pt-1">Payment Reference Received</h3>
                <p className="text-xs text-slate-700 max-w-md mx-auto">
                  Reference <strong className="font-mono">{submission.utrReference}</strong> for{' '}
                  <strong>{formatINR(submission.amountPaise)}</strong> has been submitted to{' '}
                  <strong>{hospitalName}</strong>. Your official receipt will appear once billing verifies the credit.
                </p>
              </div>
              <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-600">
                <CheckCircle2 className="h-3.5 w-3.5 text-amber-700" />
                <span>You can track verification status anytime in Bills &amp; Payments.</span>
              </div>
            </div>
          )}
        </div>
      </Modal>

      <WhatsAppShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        hospitalId={hospitalId}
        hospitalName={config?.displayName || hospitalName}
        senderDepartment="Billing Desk"
        patientName={patientName}
        initialPhone={patientPhone || ''}
        documentType="Payment Instructions"
        documentName={billNumber || serviceDescription}
        initialMessage={shareText}
      />
    </>
  );
}
