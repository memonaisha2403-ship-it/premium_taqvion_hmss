import { useState } from 'react';
import { Check, Lock, Plus, X } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type {
  BillingDocument,
  CashierClosing,
  DepositAdvance,
  DiscountRequest,
  PaymentRecord,
  RefundRequest,
} from '../../types/billing';
import type { Patient } from '../../types/patient';
import { formatINR, formatISTDateTime, rupeesToPaise } from '../../utils/format';
import { Button, Input, Select, StatusChip } from '../../components/ui';

interface PaymentsAndClosingPanelProps {
  mode: 'payments' | 'closing';
  patients: Patient[];
  bills: BillingDocument[];
  payments: PaymentRecord[];
  deposits: DepositAdvance[];
  discountRequests: DiscountRequest[];
  refunds: RefundRequest[];
  closings: CashierClosing[];
  onRefresh: () => void;
}

export function PaymentsAndClosingPanel({
  mode,
  patients,
  bills,
  payments,
  deposits,
  discountRequests,
  refunds,
  closings,
  onRefresh,
}: PaymentsAndClosingPanelProps) {
  const { session, can } = useAuthStore();
  // Deposit form
  const [depPatId, setDepPatId] = useState(patients[0]?.id || '');
  const [depAmt, setDepAmt] = useState('5000');
  const [depMode, setDepMode] = useState<DepositAdvance['mode']>('upi');
  const [depRef, setDepRef] = useState('');

  // Refund request form
  const [refPatId, setRefPatId] = useState(patients[0]?.id || '');
  const [refBillId, setRefBillId] = useState('');
  const [refAmt, setRefAmt] = useState('500');
  const [refMode, setRefMode] = useState<RefundRequest['mode']>('upi');
  const [refReason, setRefReason] = useState('');

  // Cashier closing form
  const [closeDate, setCloseDate] = useState(new Date().toISOString().slice(0, 10));
  const [countedCash, setCountedCash] = useState('0');
  const [varianceNote, setVarianceNote] = useState('');

  if (!session) return null;
  const isTpaOnly = session.activeRoleCode === 'tpa_desk';

  if (mode === 'closing') {
    const openPayments = payments.filter((p) => !p.cashierClosingId && p.collectedAt.slice(0, 10) <= closeDate);
    const expectedCash = openPayments.reduce(
      (s, p) => s + p.splits.filter((sp) => sp.mode === 'cash').reduce((x, sp) => x + sp.amountPaise, 0),
      0
    );

    const handleCloseShift = () => {
      try {
        const cls = api.revenue.submitCashierClosing(session, {
          closingDate: closeDate,
          countedCashPaise: rupeesToPaise(Number(countedCash) || 0),
          varianceNote,
        });
        toast.success(`Cashier closing ${cls.closingNumber} submitted.`);
        setVarianceNote('');
        onRefresh();
      } catch (e) {
        toast.error((e as Error).message);
      }
    };

    const handleApproveClosing = (id: string, approve: boolean) => {
      try {
        api.revenue.approveCashierClosing(session, id, approve);
        toast.success(approve ? 'Cashier closing approved and locked.' : 'Cashier closing rejected.');
        onRefresh();
      } catch (e) {
        toast.error((e as Error).message);
      }
    };

    return (
      <div className="space-y-5">
        {can('billing.create') && (
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">Submit Day-End Cashier Closing</h2>
                <p className="text-xs text-slate-500">
                  Unclosed receipts: {openPayments.length} · Expected Cash: {formatINR(expectedCash)}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Input label="Closing Date" type="date" value={closeDate} onChange={(e) => setCloseDate(e.target.value)} />
              <Input label="Counted Cash in Drawer (₹)" type="number" min="0" value={countedCash} onChange={(e) => setCountedCash(e.target.value)} />
              <Input label="Variance Reason (required if mismatch)" placeholder="e.g. Verified petty cash voucher" value={varianceNote} onChange={(e) => setVarianceNote(e.target.value)} />
            </div>
            <Button variant="primary" size="sm" onClick={handleCloseShift}>
              Submit Shift Closing for Supervisor Lock
            </Button>
          </div>
        )}

        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 text-sm font-bold text-[#020B2D]">
            Cashier Closing History ({closings.length})
          </div>
          {closings.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">No day-end cashier closings submitted yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-2.5">Closing #</th>
                    <th className="px-4 py-2.5">Cashier &amp; Date</th>
                    <th className="px-4 py-2.5 text-right">Expected Cash</th>
                    <th className="px-4 py-2.5 text-right">Counted Cash</th>
                    <th className="px-4 py-2.5 text-right">Variance</th>
                    <th className="px-4 py-2.5 text-right">UPI / Card</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {closings.map((c) => (
                    <tr key={c.id}>
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#020B2D]">{c.closingNumber}</td>
                      <td className="px-4 py-2.5">{c.cashierName} · {c.closingDate}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(c.expectedCashPaise)}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(c.countedCashPaise)}</td>
                      <td className={`px-4 py-2.5 text-right tabular-nums font-semibold ${c.variancePaise !== 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                        {formatINR(c.variancePaise)}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(c.upiTotalPaise + c.cardTotalPaise)}</td>
                      <td className="px-4 py-2.5">
                        <StatusChip
                          tone={c.status === 'approved_locked' ? 'green' : c.status === 'rejected' ? 'red' : 'amber'}
                          label={c.status.replace('_', ' ')}
                        />
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {c.status === 'submitted' && can('billing.approve') && (
                          <div className="inline-flex gap-1.5">
                            <Button size="sm" variant="primary" leftIcon={<Lock className="h-3.5 w-3.5" />} onClick={() => handleApproveClosing(c.id, true)}>
                              Approve &amp; Lock
                            </Button>
                            <Button size="sm" variant="danger" onClick={() => handleApproveClosing(c.id, false)}>
                              Reject
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Payments, Deposits, Discounts & Refunds mode
  const handleRecordDeposit = () => {
    try {
      const dep = api.billing.recordDeposit(session, {
        patientId: depPatId,
        amountPaise: rupeesToPaise(Number(depAmt) || 0),
        mode: depMode,
        referenceNumber: depRef,
      });
      toast.success(`Advance deposit ${dep.receiptNumber} recorded.`);
      setDepRef('');
      onRefresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const handleRequestRefund = () => {
    try {
      const ref = api.billing.requestRefund(session, {
        patientId: refPatId,
        billId: refBillId || undefined,
        amountPaise: rupeesToPaise(Number(refAmt) || 0),
        mode: refMode,
        reason: refReason,
      });
      toast.success(`Refund request ${ref.refundNumber} queued for second approver.`);
      setRefReason('');
      onRefresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      {!isTpaOnly && can('billing.create') && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h3 className="text-sm font-bold text-[#020B2D]">Collect Advance Deposit</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Select
                label="Patient"
                value={depPatId}
                onChange={(e) => setDepPatId(e.target.value)}
                options={patients.map((p) => ({ value: p.id, label: `${p.fullName} (${p.uhid})` }))}
              />
              <Input label="Amount (₹)" type="number" min="1" value={depAmt} onChange={(e) => setDepAmt(e.target.value)} />
              <Select
                label="Mode"
                value={depMode}
                onChange={(e) => setDepMode(e.target.value as DepositAdvance['mode'])}
                options={[
                  { value: 'upi', label: 'UPI' },
                  { value: 'cash', label: 'Cash' },
                  { value: 'card', label: 'Card' },
                  { value: 'cheque', label: 'Cheque' },
                ]}
              />
              <Input label="UTR / Reference" placeholder="Optional txn ref" value={depRef} onChange={(e) => setDepRef(e.target.value)} />
            </div>
            <Button size="sm" variant="primary" leftIcon={<Plus className="h-3.5 w-3.5" />} onClick={handleRecordDeposit}>
              Record Advance Deposit
            </Button>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h3 className="text-sm font-bold text-[#020B2D]">Request Patient Refund (Maker-Checker)</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Select
                label="Patient"
                value={refPatId}
                onChange={(e) => setRefPatId(e.target.value)}
                options={patients.map((p) => ({ value: p.id, label: `${p.fullName} (${p.uhid})` }))}
              />
              <Select
                label="Against Bill (Optional)"
                value={refBillId}
                onChange={(e) => setRefBillId(e.target.value)}
                options={[
                  { value: '', label: 'General Deposit Refund' },
                  ...bills
                    .filter((b) => b.patientId === refPatId)
                    .map((b) => ({ value: b.id, label: `${b.billNumber} (${formatINR(b.netPayablePaise)})` })),
                ]}
              />
              <Input label="Refund Amount (₹)" type="number" min="1" value={refAmt} onChange={(e) => setRefAmt(e.target.value)} />
              <Select
                label="Refund Mode"
                value={refMode}
                onChange={(e) => setRefMode(e.target.value as RefundRequest['mode'])}
                options={[
                  { value: 'upi', label: 'UPI' },
                  { value: 'cash', label: 'Cash' },
                  { value: 'card', label: 'Card Reversal' },
                  { value: 'cheque', label: 'Cheque' },
                ]}
              />
            </div>
            <Input label="Mandatory Refund Reason" placeholder="e.g. Duplicate payment or test cancelled" value={refReason} onChange={(e) => setRefReason(e.target.value)} />
            <Button size="sm" variant="secondary" onClick={handleRequestRefund}>
              Submit Refund Request
            </Button>
          </div>
        </div>
      )}

      {/* Pending Approvals: Refunds & >10% Discounts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#020B2D]">Refund Requests ({refunds.length})</h3>
          <div className="divide-y divide-slate-100">
            {refunds.map((r) => (
              <div key={r.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-semibold text-[#020B2D]">
                    {r.refundNumber} · {r.patientName} · <span className="tabular-nums">{formatINR(r.amountPaise)}</span>
                  </div>
                  <div className="text-slate-500">
                    {r.mode.toUpperCase()} · By {r.requestedByName} · {r.reason}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <StatusChip
                    tone={r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'amber'}
                    label={r.status.replace('_', ' ')}
                  />
                  {r.status === 'pending_approval' && can('billing.approve') && (
                    <>
                      <Button
                        size="sm"
                        variant="primary"
                        leftIcon={<Check className="h-3.5 w-3.5" />}
                        onClick={() => {
                          try {
                            api.billing.approveRefund(session, r.id, true);
                            toast.success(`Refund ${r.refundNumber} approved.`);
                            onRefresh();
                          } catch (e) {
                            toast.error((e as Error).message);
                          }
                        }}
                      >
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        leftIcon={<X className="h-3.5 w-3.5" />}
                        onClick={() => {
                          try {
                            api.billing.approveRefund(session, r.id, false, 'Declined by supervisor');
                            toast.info(`Refund ${r.refundNumber} rejected.`);
                            onRefresh();
                          } catch (e) {
                            toast.error((e as Error).message);
                          }
                        }}
                      >
                        Reject
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#020B2D]">
            &gt;10% Discount Approval Requests ({discountRequests.length})
          </h3>
          <div className="divide-y divide-slate-100">
            {discountRequests.map((d) => (
              <div key={d.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-semibold text-[#020B2D]">
                    {d.patientName} · {d.discountPercent}% ({formatINR(d.requestedDiscountPaise)})
                  </div>
                  <div className="text-slate-500">
                    {d.reasonCode} · By {d.requestedByName} · {d.reasonNote}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <StatusChip
                    tone={d.status === 'approved' ? 'green' : d.status === 'rejected' ? 'red' : 'amber'}
                    label={d.status.replace('_', ' ')}
                  />
                  {d.status === 'pending_approval' && can('billing.approve') && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        try {
                          api.billing.approveDiscount(session, d.id, true);
                          toast.success('Discount request approved.');
                          onRefresh();
                        } catch (e) {
                          toast.error((e as Error).message);
                        }
                      }}
                    >
                      Approve
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Deposits & Receipts Lists */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 text-sm font-bold text-[#020B2D]">
          Payment Receipts &amp; Advance Deposits ({payments.length} receipts · {deposits.length} deposits)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-2.5">Receipt #</th>
                <th className="px-4 py-2.5">Patient</th>
                <th className="px-4 py-2.5">Kind / Bill</th>
                <th className="px-4 py-2.5">Split Modes</th>
                <th className="px-4 py-2.5 text-right">Amount</th>
                <th className="px-4 py-2.5">Collected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.slice(0, 20).map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-2.5 font-mono font-semibold text-[#020B2D]">{p.receiptNumber}</td>
                  <td className="px-4 py-2.5">{p.patientName} · {p.patientUhid}</td>
                  <td className="px-4 py-2.5">{p.billNumber ?? 'Advance Deposit'}</td>
                  <td className="px-4 py-2.5">
                    {p.splits.map((s) => `${s.mode.toUpperCase()} ${formatINR(s.amountPaise)}`).join(' + ')}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{formatINR(p.totalAmountPaise)}</td>
                  <td className="px-4 py-2.5 text-slate-500">{p.collectedByName} · {formatISTDateTime(p.collectedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
