import { api, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import type { BillingDocument, CreditNote, PaymentRecord } from '../../types/billing';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { buildBillWhatsAppMessage } from '../../utils/whatsappLink';
import { WhatsAppShareButton } from '../../components/common/WhatsAppShareButton';
import { PrintPreview } from '../../components/ui';

interface BillPrintModalProps {
  open: boolean;
  onClose: () => void;
  bill?: BillingDocument | null;
  creditNote?: CreditNote | null;
  payments?: PaymentRecord[];
}

export function BillPrintModal({
  open,
  onClose,
  bill,
  creditNote,
  payments = [],
}: BillPrintModalProps) {
  const { session } = useAuthStore();
  if (!session || !open) return null;

  const letterhead = api.billing.getLetterhead(session, bill?.hospitalId ?? creditNote?.hospitalId);

  if (creditNote) {
    return (
      <PrintPreview
        open={open}
        onClose={onClose}
        title={`Credit Note ${creditNote.creditNoteNumber}`}
        letterhead={letterhead}
      >
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div>
              <div className="text-base font-bold text-[#020B2D]">CREDIT NOTE</div>
              <div className="font-mono text-slate-600">{creditNote.creditNoteNumber}</div>
            </div>
            <div className="text-right text-slate-600">
              <div>Issued: {formatISTDateTime(creditNote.issuedAt)}</div>
              <div>Original Bill: {creditNote.billNumber}</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 border border-slate-200">
            <div>
              <div className="text-slate-500">Patient</div>
              <div className="font-bold text-[#020B2D]">
                {creditNote.patientName} ({creditNote.patientUhid})
              </div>
            </div>
            <div className="text-right">
              <div className="text-slate-500">Credit Amount</div>
              <div className="text-base font-bold tabular-nums text-[#020B2D]">
                {formatINR(creditNote.amountPaise)}
              </div>
            </div>
          </div>
          <div>
            <div className="font-semibold text-slate-600">Cancellation Reason</div>
            <p className="mt-1 rounded border border-slate-200 p-2.5">{creditNote.reason}</p>
          </div>
          <div className="pt-6 text-right text-slate-600">
            Authorised Signatory: <strong>{creditNote.issuedByName}</strong>
          </div>
        </div>
      </PrintPreview>
    );
  }

  if (!bill) return null;

  const billPayments = payments.filter((p) => p.billId === bill.id);
  const patientRecord = api.patients.search(session, bill.patientUhid).find((p) => p.id === bill.patientId);
  const hospitalRecord = getDb().hospitals.find((h) => h.id === bill.hospitalId && h.deletedAt === null);

  return (
    <PrintPreview
      open={open}
      onClose={onClose}
      title={`${bill.seriesType.toUpperCase()} Bill ${bill.billNumber}`}
      letterhead={letterhead}
    >
      <div className="space-y-4 text-xs">
        <div className="no-print flex flex-wrap items-center justify-end gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <WhatsAppShareButton
            variant="primary"
            size="sm"
            phone={patientRecord?.mobile}
            label="Send Bill via WhatsApp"
            message={buildBillWhatsAppMessage({
              hospitalName: hospitalRecord?.name || letterhead?.headerTitle,
              hospitalPhone: hospitalRecord?.phone,
              patientName: bill.patientName,
              patientUhid: bill.patientUhid,
              billNumber: bill.billNumber,
              billedDate: bill.billedAt.slice(0, 10),
              netPayableFormatted: formatINR(bill.netPayablePaise),
              paidFormatted: formatINR(bill.paidPaise),
              balanceDueFormatted: formatINR(bill.balanceDuePaise),
              statusLabel: bill.status.replace(/_/g, ' ').toUpperCase(),
            })}
          />
        </div>
        <div className="flex items-start justify-between border-b border-slate-200 pb-3">
          <div>
            <div className="text-base font-bold text-[#020B2D]">
              TAX INVOICE / HOSPITAL BILL ({bill.seriesType.replace('_', ' ').toUpperCase()})
            </div>
            <div className="font-mono text-sm font-semibold text-[#020B2D]">{bill.billNumber}</div>
            {bill.status === 'cancelled_by_credit_note' && (
              <div className="mt-1 inline-block border border-red-600 px-2 py-0.5 font-bold text-red-700">
                CANCELLED BY CREDIT NOTE {bill.creditNoteNumber}
              </div>
            )}
          </div>
          <div className="text-right text-slate-600">
            <div>Billed: {formatISTDateTime(bill.billedAt)}</div>
            <div>Due Date: {bill.dueDate}</div>
            <div>Payer Class: {bill.payerClass.toUpperCase()}</div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 border border-slate-200">
          <div>
            <div className="text-slate-500">Patient Name</div>
            <div className="font-bold text-[#020B2D]">{bill.patientName}</div>
            <div className="font-mono text-slate-600">UHID: {bill.patientUhid}</div>
          </div>
          <div className="text-right">
            {bill.packageName && (
              <div>
                <span className="text-slate-500">Package: </span>
                <span className="font-semibold">{bill.packageName}</span>
              </div>
            )}
            {bill.claimId && <div className="text-slate-600">Linked Claim Ref: {bill.claimId}</div>}
          </div>
        </div>

        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-slate-300 text-left text-[11px] text-slate-600">
              <th className="py-2">#</th>
              <th className="py-2">Service / Particulars</th>
              <th className="py-2 text-right">Qty</th>
              <th className="py-2 text-right">Rate</th>
              <th className="py-2 text-right">GST %</th>
              <th className="py-2 text-right">GST ₹</th>
              <th className="py-2 text-right">Total ₹</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {bill.lines.map((ln, idx) => (
              <tr key={ln.id}>
                <td className="py-1.5 tabular-nums">{idx + 1}</td>
                <td className="py-1.5">
                  <div className="font-medium text-[#020B2D]">{ln.serviceName}</div>
                  {ln.doctorName && <div className="text-[10px] text-slate-500">{ln.doctorName}</div>}
                </td>
                <td className="py-1.5 text-right tabular-nums">{ln.quantity}</td>
                <td className="py-1.5 text-right tabular-nums">{formatINR(ln.unitPricePaise)}</td>
                <td className="py-1.5 text-right tabular-nums">{ln.gstPercent}%</td>
                <td className="py-1.5 text-right tabular-nums">{formatINR(ln.gstPaise)}</td>
                <td className="py-1.5 text-right font-semibold tabular-nums">
                  {formatINR(ln.lineTotalPaise)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="flex justify-end">
          <div className="w-full max-w-xs space-y-1 border-t border-slate-300 pt-2">
            <div className="flex justify-between">
              <span className="text-slate-600">Gross Total</span>
              <span className="tabular-nums">{formatINR(bill.grossPaise)}</span>
            </div>
            {bill.discountPaise > 0 && (
              <div className="flex justify-between text-emerald-700">
                <span>Discount ({bill.discountReasonCode})</span>
                <span className="tabular-nums">-{formatINR(bill.discountPaise)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-slate-600">Taxable Value</span>
              <span className="tabular-nums">{formatINR(bill.taxablePaise)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Total GST</span>
              <span className="tabular-nums">{formatINR(bill.gstPaise)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-200 pt-1 font-bold text-sm text-[#020B2D]">
              <span>Net Payable</span>
              <span className="tabular-nums">{formatINR(bill.netPayablePaise)}</span>
            </div>
            <div className="flex justify-between text-emerald-700">
              <span>Paid / Adjusted</span>
              <span className="tabular-nums">{formatINR(bill.paidPaise)}</span>
            </div>
            <div className="flex justify-between font-bold text-[#020B2D]">
              <span>Balance Due</span>
              <span className="tabular-nums">{formatINR(bill.balanceDuePaise)}</span>
            </div>
          </div>
        </div>

        {billPayments.length > 0 && (
          <div className="border-t border-slate-200 pt-2">
            <div className="font-semibold text-slate-600 mb-1">Receipts Recorded</div>
            {billPayments.map((p) => (
              <div key={p.id} className="flex justify-between text-[11px] text-slate-600">
                <span>
                  {p.receiptNumber} · {p.splits.map((s) => `${s.mode.toUpperCase()} ${formatINR(s.amountPaise)}`).join(' + ')}
                </span>
                <span className="tabular-nums font-semibold">{formatINR(p.totalAmountPaise)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </PrintPreview>
  );
}
