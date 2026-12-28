import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { api } from '../../api';
import { paymentQrClient } from '../../api/paymentQrClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { BillingDocument } from '../../types/billing';
import type { ManualPaymentSubmission } from '../../types/paymentQr';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { Button, Input, Modal, StatusChip } from '../ui';

interface PendingQrPaymentsPanelProps {
  bills: BillingDocument[];
  onRefresh: () => void;
}

export function PendingQrPaymentsPanel({ bills, onRefresh }: PendingQrPaymentsPanelProps) {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [submissions, setSubmissions] = useState<ManualPaymentSubmission[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<ManualPaymentSubmission | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const load = useCallback(async () => {
    if (!session?.hospitalId || !session?.sessionToken) return;
    setLoading(true);
    try {
      const res = await paymentQrClient.listSubmissions(session.hospitalId);
      setSubmissions(res.submissions || []);
    } catch {
      setSubmissions([]);
    } finally {
      setLoading(false);
    }
  }, [session?.hospitalId, session?.sessionToken]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) return null;

  const canReview = can('billing.create') || can('billing.update') || session.activeRoleCode === 'hospital_owner' || session.activeRoleCode === 'hospital_admin';
  const pendingCount = submissions.filter((s) => s.status === 'pending_verification').length;

  const handleVerify = async (sub: ManualPaymentSubmission) => {
    setBusyId(sub.id);
    try {
      let receiptNumber: string | undefined;
      const linkedBill = bills.find((b) => b.id === sub.billId && b.balanceDuePaise > 0);
      if (linkedBill) {
        const payAmt = Math.min(linkedBill.balanceDuePaise, sub.amountPaise);
        const rec = api.billing.recordPayment(session, {
          billId: linkedBill.id,
          splits: [
            {
              mode: sub.paymentMethod === 'bank_transfer' ? 'cheque' : 'upi',
              amountPaise: payAmt,
              referenceNumber: sub.utrReference,
            },
          ],
          notes: `Verified Hospital QR payment (UTR: ${sub.utrReference})`,
        });
        receiptNumber = rec.receiptNumber;
      }
      await paymentQrClient.reviewSubmission(sub.id, {
        hospitalId: session.hospitalId,
        decision: 'verify',
        reviewNote: receiptNumber ? `Verified and receipt ${receiptNumber} issued.` : 'Verified by billing desk.',
        receiptNumber,
      });
      pushToast({
        variant: 'success',
        title: receiptNumber ? `Payment verified — Receipt ${receiptNumber}` : 'Payment submission verified',
        message: `UTR ${sub.utrReference} (${formatINR(sub.amountPaise)}) confirmed.`,
      });
      await load();
      onRefresh();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Verification failed',
        message: err instanceof Error ? err.message : 'Unable to verify payment.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async () => {
    if (!rejectTarget) return;
    if (rejectReason.trim().length < 3) {
      pushToast({ variant: 'error', title: 'Please provide a brief rejection reason.' });
      return;
    }
    setBusyId(rejectTarget.id);
    try {
      await paymentQrClient.reviewSubmission(rejectTarget.id, {
        hospitalId: session.hospitalId,
        decision: 'reject',
        reviewNote: rejectReason.trim(),
      });
      pushToast({
        variant: 'info',
        title: 'Payment reference rejected',
        message: `UTR ${rejectTarget.utrReference} marked rejected.`,
      });
      setRejectTarget(null);
      setRejectReason('');
      await load();
      onRefresh();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Rejection failed',
        message: err instanceof Error ? err.message : 'Unable to reject submission.',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#020B2D]">
            Patient QR Payment Verification Queue ({pendingCount} pending)
          </h3>
          <p className="text-xs text-slate-600">
            Verify the UTR against your hospital bank/UPI statement before confirming. Unverified submissions never mark a bill as paid.
          </p>
        </div>
        <Button variant="outline" size="sm" leftIcon={<RefreshCw className="h-3.5 w-3.5" />} onClick={load} isLoading={loading}>
          Refresh
        </Button>
      </div>

      {submissions.length === 0 ? (
        <p className="text-xs text-slate-500 py-3">
          No patient-submitted QR or bank transfer references yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-3 py-2">Submitted</th>
                <th className="px-3 py-2">Patient / Bill</th>
                <th className="px-3 py-2">UTR / Reference</th>
                <th className="px-3 py-2 text-right">Amount</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {submissions.map((sub) => (
                <tr key={sub.id}>
                  <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                    {formatISTDateTime(sub.submittedAt)}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-semibold text-[#020B2D]">{sub.patientName}</div>
                    <div className="font-mono text-[11px] text-slate-500">{sub.billNumber}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-mono font-bold text-[#020B2D]">{sub.utrReference}</div>
                    {sub.proofNote && <div className="text-[11px] text-slate-500">{sub.proofNote}</div>}
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                    {formatINR(sub.amountPaise)}
                  </td>
                  <td className="px-3 py-2.5">
                    <StatusChip
                      tone={
                        sub.status === 'verified'
                          ? 'green'
                          : sub.status === 'rejected'
                            ? 'red'
                            : 'amber'
                      }
                      label={
                        sub.status === 'pending_verification'
                          ? 'Pending Verification'
                          : sub.status === 'verified'
                            ? 'Verified'
                            : 'Rejected'
                      }
                    />
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    {sub.status === 'pending_verification' && canReview ? (
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          variant="primary"
                          size="sm"
                          isLoading={busyId === sub.id}
                          leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                          onClick={() => void handleVerify(sub)}
                        >
                          Verify
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busyId === sub.id}
                          leftIcon={<XCircle className="h-3.5 w-3.5 text-red-600" />}
                          onClick={() => {
                            setRejectTarget(sub);
                            setRejectReason('');
                          }}
                        >
                          Reject
                        </Button>
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-500">
                        {sub.receiptNumber ? `Receipt ${sub.receiptNumber}` : sub.reviewNote || '—'}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={Boolean(rejectTarget)}
        onClose={() => setRejectTarget(null)}
        title={`Reject Payment Reference — ${rejectTarget?.utrReference ?? ''}`}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRejectTarget(null)}>Cancel</Button>
            <Button variant="danger" isLoading={Boolean(busyId)} onClick={() => void handleReject()}>
              Confirm Rejection
            </Button>
          </div>
        }
      >
        <Input
          label="Mandatory Rejection Reason"
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
          placeholder="e.g., UTR not found in hospital bank statement"
        />
      </Modal>
    </div>
  );
}
