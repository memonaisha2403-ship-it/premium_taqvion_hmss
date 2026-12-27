import { useEffect, useState } from 'react';
import { CheckCircle2, Eye, RefreshCw, XCircle } from 'lucide-react';
import type { PaymentQrSubmission } from '../../types/billing';
import { paymentQrClient } from '../../api/paymentQrClient';
import { pullServerSnapshot } from '../../api/cloudSync';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { useToastStore } from '../../store/useToastStore';
import { Button, EmptyState, Input, Modal, StatusChip } from '../ui';

interface Props {
  hospitalId: string;
  canVerify: boolean;
  onVerified?: () => void;
}

const STATUS_TONE: Record<PaymentQrSubmission['status'], 'amber' | 'green' | 'red' | 'blue' | 'neutral'> = {
  awaiting_verification: 'amber',
  verified: 'green',
  paid: 'green',
  partially_paid: 'blue',
  rejected: 'red',
  failed: 'red',
  refunded: 'neutral',
  cancelled: 'neutral',
  pending: 'amber',
  payment_initiated: 'blue',
};

export function PaymentVerificationQueuePanel({ hospitalId, canVerify, onVerified }: Props) {
  const pushToast = useToastStore((s) => s.push);
  const [loading, setLoading] = useState(false);
  const [submissions, setSubmissions] = useState<PaymentQrSubmission[]>([]);
  const [filter, setFilter] = useState<'all' | 'awaiting_verification' | 'verified' | 'rejected'>('awaiting_verification');
  const [proofPreview, setProofPreview] = useState<PaymentQrSubmission | null>(null);
  const [rejectTarget, setRejectTarget] = useState<PaymentQrSubmission | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    paymentQrClient
      .listSubmissions(hospitalId)
      .then(setSubmissions)
      .catch((err) => {
        pushToast({
          variant: 'error',
          title: 'Failed to load UPI submissions',
          message: err instanceof Error ? err.message : undefined,
        });
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hospitalId]);

  const handleVerify = async (sub: PaymentQrSubmission) => {
    setBusyId(sub.id);
    try {
      const res = await paymentQrClient.verifySubmission({
        hospitalId,
        submissionId: sub.id,
        decision: 'verify',
      });
      await pullServerSnapshot(true).catch(() => {});
      pushToast({
        variant: 'success',
        title: `Payment verified (${res.receiptNumber || 'Receipt issued'})`,
        message: `${formatINR(sub.amountPaise)} applied to ${sub.billNumber || sub.serviceDescription}.`,
      });
      load();
      onVerified?.();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Verification failed',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async () => {
    if (!rejectTarget) return;
    if (rejectReason.trim().length < 4) {
      pushToast({ variant: 'error', title: 'Enter a brief rejection reason (min 4 characters).' });
      return;
    }
    setBusyId(rejectTarget.id);
    try {
      await paymentQrClient.verifySubmission({
        hospitalId,
        submissionId: rejectTarget.id,
        decision: 'reject',
        rejectionReason: rejectReason.trim(),
      });
      pushToast({ variant: 'info', title: 'Payment reference rejected' });
      setRejectTarget(null);
      setRejectReason('');
      load();
      onVerified?.();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Rejection failed',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  };

  const filtered = submissions.filter((s) => {
    if (filter === 'all') return true;
    if (filter === 'verified') return s.status === 'verified' || s.status === 'paid' || s.status === 'partially_paid';
    return s.status === filter;
  });

  const pendingCount = submissions.filter((s) => s.status === 'awaiting_verification').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-white p-1 gap-1">
          {[
            { id: 'awaiting_verification' as const, label: `Awaiting Verification (${pendingCount})` },
            { id: 'verified' as const, label: 'Verified / Paid' },
            { id: 'rejected' as const, label: 'Rejected' },
            { id: 'all' as const, label: 'All' },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                filter === f.id ? 'bg-[#020B2D] text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <Button variant="outline" size="sm" isLoading={loading} leftIcon={<RefreshCw className="h-3.5 w-3.5" />} onClick={load}>
          Refresh Queue
        </Button>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title={filter === 'awaiting_verification' ? 'No pending UPI QR verifications' : 'No submissions found'}
          description="When patients or staff submit UTR references after paying via the hospital UPI QR, they appear here for billing verification."
        />
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Submitted (IST)</th>
                <th className="px-4 py-2.5">Patient</th>
                <th className="px-4 py-2.5">Invoice / Service</th>
                <th className="px-4 py-2.5 text-right">Amount</th>
                <th className="px-4 py-2.5">UTR / Reference</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                    {formatISTDateTime(s.submittedAt)}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-[#020B2D]">{s.patientName}</div>
                    <div className="font-mono text-[10px] text-slate-500">{s.patientUhid}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-[#020B2D]">{s.billNumber || s.serviceDescription}</div>
                    <div className="text-[10px] text-slate-500">{s.targetType === 'teleconsult' ? 'Video Consultation' : 'Hospital Bill'}</div>
                  </td>
                  <td className="px-4 py-3 text-right font-bold tabular-nums text-[#020B2D]">
                    {formatINR(s.amountPaise)}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-mono font-semibold text-[#020B2D]">{s.utrReference}</div>
                    {s.payerUpiId && <div className="text-[10px] text-slate-500">{s.payerUpiId}</div>}
                    {s.receiptNumber && <div className="text-[10px] font-semibold text-emerald-700">Receipt: {s.receiptNumber}</div>}
                    {s.rejectionReason && <div className="text-[10px] text-red-700">Reason: {s.rejectionReason}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <StatusChip tone={STATUS_TONE[s.status]} label={s.status.replace(/_/g, ' ')} />
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                    {s.proofImageDataUrl && (
                      <Button variant="outline" size="sm" leftIcon={<Eye className="h-3 w-3" />} onClick={() => setProofPreview(s)}>
                        Proof
                      </Button>
                    )}
                    {canVerify && s.status === 'awaiting_verification' && (
                      <>
                        <Button
                          variant="primary"
                          size="sm"
                          isLoading={busyId === s.id}
                          leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                          onClick={() => void handleVerify(s)}
                        >
                          Verify
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          leftIcon={<XCircle className="h-3.5 w-3.5 text-red-600" />}
                          onClick={() => {
                            setRejectTarget(s);
                            setRejectReason('');
                          }}
                        >
                          Reject
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={Boolean(proofPreview)}
        onClose={() => setProofPreview(null)}
        title="Payment Proof Screenshot"
        subtitle={proofPreview ? `${proofPreview.patientName} · UTR ${proofPreview.utrReference} · ${formatINR(proofPreview.amountPaise)}` : ''}
        maxWidthClass="max-w-lg"
      >
        {proofPreview?.proofImageDataUrl && (
          <div className="space-y-3 text-xs">
            <img
              src={proofPreview.proofImageDataUrl}
              alt="Payment proof"
              className="w-full max-h-[60vh] object-contain rounded-lg border border-slate-200 bg-slate-50"
            />
            {proofPreview.payerNote && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-slate-700">
                <strong>Note:</strong> {proofPreview.payerNote}
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(rejectTarget)}
        onClose={() => setRejectTarget(null)}
        title="Reject Payment Submission"
        subtitle={rejectTarget ? `UTR ${rejectTarget.utrReference} · ${formatINR(rejectTarget.amountPaise)}` : ''}
        footer={
          <>
            <Button variant="outline" onClick={() => setRejectTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" isLoading={Boolean(busyId)} onClick={() => void handleReject()}>
              Confirm Rejection
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-slate-600">
            This will mark the submitted payment reference as <strong>Rejected</strong> without changing the invoice balance.
          </p>
          <Input
            label="Rejection Reason (min 4 characters)"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="e.g. UTR not found in hospital bank statement"
          />
        </div>
      </Modal>
    </div>
  );
}
