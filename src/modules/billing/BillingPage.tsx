import { useMemo, useState } from 'react';
import { CreditCard, FileText, MessageCircle, Plus, Printer, QrCode, ShieldAlert } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { BillingDocument, CreditNote, PaymentMode } from '../../types/billing';
import { formatINR, formatISTDate, rupeesToPaise } from '../../utils/format';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { PayHospitalQrModal } from '../../components/billing/PayHospitalQrModal';
import { PaymentVerificationQueuePanel } from '../../components/billing/PaymentVerificationQueuePanel';
import { WhatsAppShareModal } from '../../components/common/WhatsAppShareModal';
import { CreateBillModal } from './CreateBillModal';
import { BillPrintModal } from './BillPrintModal';
import { PaymentsAndClosingPanel } from './PaymentsAndClosingPanel';
import { AuditPackagesReportsPanel } from './AuditPackagesReportsPanel';

type BillingTab = 'bills' | 'payments' | 'qr_verify' | 'audit' | 'packages' | 'closing' | 'reports';

export function BillingPage() {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<BillingTab>('bills');
  const [showCreateBill, setShowCreateBill] = useState(false);
  const [showManualCharge, setShowManualCharge] = useState(false);
  const [printBill, setPrintBill] = useState<BillingDocument | null>(null);
  const [printCn, setPrintCn] = useState<CreditNote | null>(null);
  const [qrPayBill, setQrPayBill] = useState<BillingDocument | null>(null);
  const [shareBill, setShareBill] = useState<BillingDocument | null>(null);

  // Split payment modal state
  const [payBill, setPayBill] = useState<BillingDocument | null>(null);
  const [split1Mode, setSplit1Mode] = useState<PaymentMode>('upi');
  const [split1Amt, setSplit1Amt] = useState('0');
  const [split1Ref, setSplit1Ref] = useState('');
  const [split2Mode, setSplit2Mode] = useState<PaymentMode>('cash');
  const [split2Amt, setSplit2Amt] = useState('0');

  // Credit note modal state
  const [cancelBill, setCancelBill] = useState<BillingDocument | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Manual charge form state
  const [mcPatId, setMcPatId] = useState('');
  const [mcName, setMcName] = useState('');
  const [mcAmt, setMcAmt] = useState('500');
  const [mcGst, setMcGst] = useState('0');
  const [mcReason, setMcReason] = useState('');

  const data = useMemo(() => {
    if (!session) return null;
    const patients = api.patients.search(session, '');
    const bills = api.billing.listBills(session);
    const charges = api.billing.listCharges(session);
    const creditNotes = api.billing.listCreditNotes(session);
    const payments = api.billing.listPayments(session);
    const deposits = api.billing.listDeposits(session);
    const discountRequests = api.billing.listDiscountRequests(session);
    const refunds = api.billing.listRefunds(session);
    const closings = api.revenue.listCashierClosings(session);
    const ipdStays = api.revenue.listIpdStays(session);
    const packages = api.revenue.listPackages(session);
    return {
      patients,
      bills,
      charges,
      creditNotes,
      payments,
      deposits,
      discountRequests,
      refunds,
      closings,
      ipdStays,
      packages,
    };
  }, [session, tick]);

  if (!session || !data) return null;

  const isTpaOnly = session.activeRoleCode === 'tpa_desk';
  const refresh = () => setTick((t) => t + 1);

  const activeBills = data.bills.filter((b) => b.status !== 'cancelled_by_credit_note');
  const totalBilled = activeBills.reduce((s, b) => s + b.netPayablePaise, 0);
  const totalPaid = activeBills.reduce((s, b) => s + b.paidPaise, 0);
  const totalOpenAr = activeBills.reduce((s, b) => s + b.balanceDuePaise, 0);
  const unbilledCount = data.charges.filter((c) => c.status === 'unbilled').length;
  const pendingApprovals =
    data.refunds.filter((r) => r.status === 'pending_approval').length +
    data.discountRequests.filter((d) => d.status === 'pending_approval').length;

  const openPayModal = (bill: BillingDocument) => {
    setPayBill(bill);
    setSplit1Mode('upi');
    setSplit1Amt((bill.balanceDuePaise / 100).toFixed(2));
    setSplit1Ref('');
    setSplit2Mode('cash');
    setSplit2Amt('0');
  };

  const handleCollectPayment = () => {
    if (!payBill) return;
    try {
      const splits = [
        { mode: split1Mode, amountPaise: rupeesToPaise(Number(split1Amt) || 0), referenceNumber: split1Ref || undefined },
        { mode: split2Mode, amountPaise: rupeesToPaise(Number(split2Amt) || 0) },
      ].filter((s) => s.amountPaise > 0);
      const rec = api.billing.recordPayment(session, { billId: payBill.id, splits });
      toast.success(`Payment receipt ${rec.receiptNumber} recorded.`);
      setPayBill(null);
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const handleIssueCreditNote = () => {
    if (!cancelBill) return;
    try {
      const cn = api.billing.cancelBillByCreditNote(session, cancelBill.id, cancelReason);
      toast.success(`Bill cancelled by Credit Note ${cn.creditNoteNumber}.`);
      setCancelBill(null);
      setCancelReason('');
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const handlePostManualCharge = () => {
    try {
      const patId = mcPatId || data.patients[0]?.id || '';
      const chg = api.billing.postCharge(session, {
        patientId: patId,
        sourceRef: `manual:${patId}:${Date.now()}`,
        serviceName: mcName,
        quantity: 1,
        unitPricePaise: rupeesToPaise(Number(mcAmt) || 0),
        gstPercent: Number(mcGst) || 0,
        description: mcName,
        isManual: true,
        manualReason: mcReason,
      });
      toast.success(`Manual charge posted: ${chg.serviceName}`);
      setShowManualCharge(false);
      setMcName('');
      setMcReason('');
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Billing &amp; Revenue Cycle</h1>
          <p className="text-xs text-slate-600">
            Idempotent charge engine · Gap-free per-series bills · Credit-note-only cancellations · Pre-discharge audit
          </p>
        </div>
        {!isTpaOnly && can('billing.create') && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setShowManualCharge(true)}>
              Post Manual Charge
            </Button>
            <Button variant="primary" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setShowCreateBill(true)}>
              Issue New Bill
            </Button>
          </div>
        )}
      </div>

      {isTpaOnly && (
        <div className="flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900">
          <ShieldAlert className="h-4 w-4 text-sky-700 shrink-0" />
          <span>TPA Desk Scope Active: Showing claim-relevant bills and TPA receivables only. Cash-only bills and clinical notes are hidden.</span>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Gross Active Billed</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-[#020B2D]">{formatINR(totalBilled)}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Collected / Adjusted</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-emerald-700">{formatINR(totalPaid)}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Open Receivables</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-amber-700">{formatINR(totalOpenAr)}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Unbilled Charge Events</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-[#020B2D]">{unbilledCount}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Pending Approvals</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-[#020B2D]">{pendingApprovals}</div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
        {(
          [
            ['bills', 'Bills & Charge Engine'],
            ['payments', 'Payments, Deposits & Refunds'],
            ['qr_verify', 'UPI Verification Queue'],
            ['audit', 'Pre-Discharge Audit'],
            ['packages', 'Packages & Scheme Rates'],
            ['closing', 'Day-End Cashier Closing'],
            ['reports', 'Ledger, Ageing & CSV'],
          ] as [BillingTab, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`rounded-lg px-3 py-2 text-xs font-semibold cursor-pointer ${
              tab === k ? 'bg-[#020B2D] text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'bills' && (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 text-sm font-bold text-[#020B2D]">
              Issued Bills ({data.bills.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-2.5">Bill Number</th>
                    <th className="px-4 py-2.5">Patient</th>
                    <th className="px-4 py-2.5">Series / Payer</th>
                    <th className="px-4 py-2.5 text-right">Net Payable</th>
                    <th className="px-4 py-2.5 text-right">Paid</th>
                    <th className="px-4 py-2.5 text-right">Balance</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.bills.map((b) => (
                    <tr key={b.id}>
                      <td className="px-4 py-2.5">
                        <div className="font-mono font-semibold text-[#020B2D]">{b.billNumber}</div>
                        <div className="text-[11px] text-slate-500">{formatISTDate(b.billedAt)}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-[#020B2D]">{b.patientName}</div>
                        <div className="font-mono text-[11px] text-slate-500">{b.patientUhid}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        {b.seriesType.toUpperCase()} · {b.payerClass.toUpperCase()}
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{formatINR(b.netPayablePaise)}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-emerald-700">{formatINR(b.paidPaise)}</td>
                      <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{formatINR(b.balanceDuePaise)}</td>
                      <td className="px-4 py-2.5">
                        <StatusChip
                          tone={
                            b.status === 'paid'
                              ? 'green'
                              : b.status === 'cancelled_by_credit_note'
                              ? 'red'
                              : b.status === 'partially_paid'
                              ? 'amber'
                              : 'blue'
                          }
                          label={b.status.replace(/_/g, ' ')}
                        />
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <Button size="sm" variant="outline" leftIcon={<Printer className="h-3.5 w-3.5" />} onClick={() => setPrintBill(b)}>
                            Print
                          </Button>
                          <Button size="sm" variant="outline" leftIcon={<MessageCircle className="h-3.5 w-3.5" />} onClick={() => setShareBill(b)}>
                            WhatsApp
                          </Button>
                          {!isTpaOnly && b.balanceDuePaise > 0 && b.status !== 'cancelled_by_credit_note' && (
                            <Button size="sm" variant="outline" leftIcon={<QrCode className="h-3.5 w-3.5" />} onClick={() => setQrPayBill(b)}>
                              Pay QR
                            </Button>
                          )}
                          {!isTpaOnly && can('billing.create') && b.balanceDuePaise > 0 && b.status !== 'cancelled_by_credit_note' && (
                            <Button size="sm" variant="primary" leftIcon={<CreditCard className="h-3.5 w-3.5" />} onClick={() => openPayModal(b)}>
                              Collect
                            </Button>
                          )}
                          {!isTpaOnly && can('billing.update') && b.status !== 'cancelled_by_credit_note' && (
                            <Button size="sm" variant="danger" onClick={() => setCancelBill(b)}>
                              Credit Note
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {data.creditNotes.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
              <h3 className="text-sm font-bold text-[#020B2D]">Credit Notes ({data.creditNotes.length})</h3>
              <div className="divide-y divide-slate-100 text-xs">
                {data.creditNotes.map((cn) => (
                  <div key={cn.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-[#020B2D]">{cn.creditNoteNumber}</span> · Cancels{' '}
                      <span className="font-mono">{cn.billNumber}</span> · {cn.patientName} · {cn.reason}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold tabular-nums">{formatINR(cn.amountPaise)}</span>
                      <Button size="sm" variant="outline" leftIcon={<FileText className="h-3.5 w-3.5" />} onClick={() => setPrintCn(cn)}>
                        View CN
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {(tab === 'payments' || tab === 'closing') && (
        <PaymentsAndClosingPanel
          mode={tab}
          patients={data.patients}
          bills={data.bills}
          payments={data.payments}
          deposits={data.deposits}
          discountRequests={data.discountRequests}
          refunds={data.refunds}
          closings={data.closings}
          onRefresh={refresh}
        />
      )}

      {tab === 'qr_verify' && (
        <PaymentVerificationQueuePanel
          hospitalId={session.hospitalId}
          canVerify={
            !isTpaOnly &&
            (can('billing.approve') ||
              can('billing.create') ||
              can('billing.update') ||
              session.activeRoleCode === 'hospital_owner' ||
              session.activeRoleCode === 'hospital_admin')
          }
          onVerified={refresh}
        />
      )}

      {(tab === 'audit' || tab === 'packages' || tab === 'reports') && (
        <AuditPackagesReportsPanel
          mode={tab}
          patients={data.patients}
          ipdStays={data.ipdStays}
          packages={data.packages}
          onRefresh={refresh}
        />
      )}

      {/* Modals */}
      <CreateBillModal
        open={showCreateBill}
        onClose={() => setShowCreateBill(false)}
        patients={data.patients}
        charges={data.charges}
        packages={data.packages}
        discountRequests={data.discountRequests}
        onCreated={refresh}
      />

      <BillPrintModal
        open={Boolean(printBill || printCn)}
        onClose={() => {
          setPrintBill(null);
          setPrintCn(null);
        }}
        bill={printBill}
        creditNote={printCn}
        payments={data.payments}
      />

      {qrPayBill && (
        <PayHospitalQrModal
          open={Boolean(qrPayBill)}
          onClose={() => setQrPayBill(null)}
          hospitalId={qrPayBill.hospitalId}
          hospitalName={session.availableHospitals?.find((h) => h.hospitalId === qrPayBill.hospitalId)?.hospitalName ?? 'Hospital'}
          targetType="bill"
          billId={qrPayBill.id}
          billNumber={qrPayBill.billNumber}
          patientId={qrPayBill.patientId}
          patientName={qrPayBill.patientName}
          patientPhone={data.patients.find((p) => p.id === qrPayBill.patientId)?.mobile}
          serviceDescription={`Hospital Invoice ${qrPayBill.billNumber}`}
          totalPaise={qrPayBill.netPayablePaise}
          paidPaise={qrPayBill.paidPaise}
          outstandingPaise={qrPayBill.balanceDuePaise}
          onSubmitted={refresh}
        />
      )}

      {shareBill && (
        <WhatsAppShareModal
          open={Boolean(shareBill)}
          onClose={() => setShareBill(null)}
          hospitalId={shareBill.hospitalId}
          hospitalName={session.availableHospitals?.find((h) => h.hospitalId === shareBill.hospitalId)?.hospitalName ?? 'Hospital'}
          senderDepartment="Billing Desk"
          patientName={shareBill.patientName}
          initialPhone={data.patients.find((p) => p.id === shareBill.patientId)?.mobile || ''}
          documentType="Invoice / Bill"
          documentName={shareBill.billNumber}
          initialMessage={[
            `*${session.availableHospitals?.find((h) => h.hospitalId === shareBill.hospitalId)?.hospitalName ?? 'Hospital'}*`,
            `Dear ${shareBill.patientName},`,
            '',
            `Your hospital invoice details:`,
            `Invoice No: ${shareBill.billNumber}`,
            `Date: ${formatISTDate(shareBill.billedAt)}`,
            `Total Amount: ${formatINR(shareBill.netPayablePaise)}`,
            `Paid: ${formatINR(shareBill.paidPaise)}`,
            `Balance Due: ${formatINR(shareBill.balanceDuePaise)}`,
            `Status: ${shareBill.status.replace(/_/g, ' ').toUpperCase()}`,
            '',
            'Please contact the hospital billing desk for any questions.',
          ].join('\n')}
          onDownloadDocument={() => {
            setShareBill(null);
            setPrintBill(shareBill);
          }}
        />
      )}

      {/* Split Payment Modal */}
      <Modal
        open={Boolean(payBill)}
        onClose={() => setPayBill(null)}
        title={`Collect Split Payment — ${payBill?.billNumber ?? ''}`}
        subtitle={payBill ? `Balance Due: ${formatINR(payBill.balanceDuePaise)}` : ''}
        footer={
          <>
            <Button variant="outline" onClick={() => setPayBill(null)}>Cancel</Button>
            <Button variant="primary" onClick={handleCollectPayment}>Record Payment Receipt</Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Select
              label="Split 1 Mode"
              value={split1Mode}
              onChange={(e) => setSplit1Mode(e.target.value as PaymentMode)}
              options={[
                { value: 'upi', label: 'UPI' },
                { value: 'cash', label: 'Cash' },
                { value: 'card', label: 'Card' },
                { value: 'cheque', label: 'Cheque' },
                { value: 'deposit_adjustment', label: 'Advance Deposit Adj.' },
              ]}
            />
            <Input label="Split 1 Amount (₹)" type="number" min="0" value={split1Amt} onChange={(e) => setSplit1Amt(e.target.value)} />
            <Input label="Ref / UTR" placeholder="Optional" value={split1Ref} onChange={(e) => setSplit1Ref(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Select
              label="Split 2 Mode (Optional)"
              value={split2Mode}
              onChange={(e) => setSplit2Mode(e.target.value as PaymentMode)}
              options={[
                { value: 'cash', label: 'Cash' },
                { value: 'upi', label: 'UPI' },
                { value: 'card', label: 'Card' },
                { value: 'deposit_adjustment', label: 'Advance Deposit Adj.' },
              ]}
            />
            <Input label="Split 2 Amount (₹)" type="number" min="0" value={split2Amt} onChange={(e) => setSplit2Amt(e.target.value)} />
          </div>
        </div>
      </Modal>

      {/* Credit Note Modal */}
      <Modal
        open={Boolean(cancelBill)}
        onClose={() => setCancelBill(null)}
        title={`Cancel Bill via Credit Note — ${cancelBill?.billNumber ?? ''}`}
        subtitle="Bills cannot be edited or deleted directly. Issuing a credit note voids this bill and releases its charges."
        footer={
          <>
            <Button variant="outline" onClick={() => setCancelBill(null)}>Keep Bill</Button>
            <Button variant="danger" onClick={handleIssueCreditNote}>Issue Credit Note &amp; Void Bill</Button>
          </>
        }
      >
        <Input
          label="Mandatory Credit Note Reason"
          placeholder="e.g. Payer class corrected from Cash to TPA"
          value={cancelReason}
          onChange={(e) => setCancelReason(e.target.value)}
        />
      </Modal>

      {/* Post Manual Charge Modal */}
      <Modal
        open={showManualCharge}
        onClose={() => setShowManualCharge(false)}
        title="Post Manual Charge (Audit Logged)"
        subtitle="Manual charges require an explicit clinical or billing justification."
        footer={
          <>
            <Button variant="outline" onClick={() => setShowManualCharge(false)}>Cancel</Button>
            <Button variant="primary" onClick={handlePostManualCharge}>Post Charge Event</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            label="Patient"
            value={mcPatId || data.patients[0]?.id || ''}
            onChange={(e) => setMcPatId(e.target.value)}
            options={data.patients.map((p) => ({ value: p.id, label: `${p.fullName} (${p.uhid})` }))}
          />
          <Input label="Service / Item Name" placeholder="e.g. Special Dressing Kit" value={mcName} onChange={(e) => setMcName(e.target.value)} />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Rate (₹)" type="number" min="1" value={mcAmt} onChange={(e) => setMcAmt(e.target.value)} />
            <Input label="GST %" type="number" min="0" value={mcGst} onChange={(e) => setMcGst(e.target.value)} />
          </div>
          <Input label="Mandatory Manual Charge Reason" placeholder="e.g. Emergency ward dressing after hours" value={mcReason} onChange={(e) => setMcReason(e.target.value)} />
        </div>
      </Modal>
    </div>
  );
}
