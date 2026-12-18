import { useState } from 'react';
import { CheckCircle2, Flag, ShieldAlert } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { NarcoticRegisterEntry } from '../../types/pharmacy';
import { Button, Input, Modal, StatusChip } from '../../components/ui';
import { formatISTDateTime } from '../../utils/format';

interface ReconciliationRow {
  drugId: string;
  drugName: string;
  scheduleClass: 'H1' | 'X_Narcotic';
  totalIn: number;
  totalOut: number;
  ledgerBalance: number;
  physicalStock: number;
  reconciled: boolean;
  pendingCheckerCount: number;
}

interface NarcoticRegisterPanelProps {
  entries: NarcoticRegisterEntry[];
  reconciliation: ReconciliationRow[];
  onRefresh: () => void;
}

export function NarcoticRegisterPanel({
  entries,
  reconciliation,
  onRefresh,
}: NarcoticRegisterPanelProps) {
  const { session, can } = useAuthStore();
  const [filterClass, setFilterClass] = useState<'all' | 'H1' | 'X_Narcotic'>('all');
  const [flagEntry, setFlagEntry] = useState<NarcoticRegisterEntry | null>(null);
  const [flagNote, setFlagNote] = useState('');

  if (!session) return null;

  const filtered = entries.filter((e) =>
    filterClass === 'all' ? true : e.scheduleClass === filterClass
  );

  const handleVerify = (entryId: string, decision: 'verified' | 'flagged', note?: string) => {
    try {
      api.pharmacy.verifyNarcoticEntry(session, entryId, decision, note);
      toast.success(
        decision === 'verified'
          ? 'Register entry verified by checker.'
          : 'Entry flagged for discrepancy review.'
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Verification failed');
    }
  };

  return (
    <div className="space-y-5">
      {/* Live Reconciliation Summary */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#020B2D]">
              Schedule H1 &amp; Narcotic Stock Reconciliation
            </h3>
            <p className="text-xs text-slate-600">
              Compares Opening + Receipts − Dispenses against live physical Pharmacy batches
            </p>
          </div>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2 px-3">Drug</th>
                <th className="py-2 px-3">Schedule</th>
                <th className="py-2 px-3 text-right">Total In</th>
                <th className="py-2 px-3 text-right">Total Out</th>
                <th className="py-2 px-3 text-right">Ledger Balance</th>
                <th className="py-2 px-3 text-right">Physical Stock</th>
                <th className="py-2 px-3">Pending Checker</th>
                <th className="py-2 px-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {reconciliation.map((row) => (
                <tr key={row.drugId}>
                  <td className="py-2.5 px-3 font-semibold text-[#020B2D]">{row.drugName}</td>
                  <td className="py-2.5 px-3">
                    <StatusChip
                      tone={row.scheduleClass === 'X_Narcotic' ? 'red' : 'amber'}
                      label={row.scheduleClass === 'X_Narcotic' ? 'Schedule X' : 'Schedule H1'}
                    />
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{row.totalIn}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{row.totalOut}</td>
                  <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums">
                    {row.ledgerBalance}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums">
                    {row.physicalStock}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums">
                    {row.pendingCheckerCount}
                  </td>
                  <td className="py-2.5 px-3">
                    <StatusChip
                      tone={row.reconciled ? 'green' : 'red'}
                      label={row.reconciled ? 'Reconciled' : 'Variance'}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Maker-Checker Register Ledger */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-[#020B2D]" />
            <h3 className="text-sm font-bold text-[#020B2D]">
              Statutory Schedule H1 &amp; Narcotic Register (Maker-Checker)
            </h3>
          </div>
          <div className="flex gap-1.5">
            {(['all', 'H1', 'X_Narcotic'] as const).map((cls) => (
              <button
                key={cls}
                type="button"
                onClick={() => setFilterClass(cls)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                  filterClass === cls
                    ? 'bg-[#020B2D] text-[#12D9FF]'
                    : 'border border-slate-200 bg-white text-slate-600'
                }`}
              >
                {cls === 'all' ? 'All Controlled' : cls.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-3">Timestamp (IST)</th>
                <th className="py-2.5 px-3">Ref / Type</th>
                <th className="py-2.5 px-3">Drug / Batch</th>
                <th className="py-2.5 px-3">Patient / Vendor</th>
                <th className="py-2.5 px-3 text-right">Open</th>
                <th className="py-2.5 px-3 text-right">In</th>
                <th className="py-2.5 px-3 text-right">Out</th>
                <th className="py-2.5 px-3 text-right">Close</th>
                <th className="py-2.5 px-3">Maker / Checker</th>
                <th className="py-2.5 px-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((n) => (
                <tr key={n.id}>
                  <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">
                    {formatISTDateTime(n.madeAt)}
                  </td>
                  <td className="py-2.5 px-3">
                    <div className="font-mono font-semibold text-[#020B2D]">{n.refNumber}</div>
                    <div className="text-[11px] text-slate-500 uppercase">{n.entryType}</div>
                  </td>
                  <td className="py-2.5 px-3">
                    <div className="font-semibold text-[#020B2D]">{n.drugName}</div>
                    <div className="font-mono text-[11px] text-slate-500">
                      Batch: {n.batchNumber} · {n.scheduleClass}
                    </div>
                  </td>
                  <td className="py-2.5 px-3">
                    <div>{n.patientOrVendorName}</div>
                    {n.prescriberName && (
                      <div className="text-[11px] text-slate-500">Rx: {n.prescriberName}</div>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{n.openingBalance}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                    {n.qtyIn > 0 ? `+${n.qtyIn}` : '0'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-red-700">
                    {n.qtyOut > 0 ? `-${n.qtyOut}` : '0'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums">
                    {n.closingBalance}
                  </td>
                  <td className="py-2.5 px-3 text-[11px]">
                    <div>Maker: {n.makerName}</div>
                    <div className="text-slate-500">
                      {n.checkerName ? `Checker: ${n.checkerName}` : 'Awaiting Checker'}
                    </div>
                    <StatusChip
                      className="mt-1"
                      tone={
                        n.checkerStatus === 'verified'
                          ? 'green'
                          : n.checkerStatus === 'flagged'
                          ? 'red'
                          : 'amber'
                      }
                      label={n.checkerStatus.replace('_', ' ').toUpperCase()}
                    />
                  </td>
                  <td className="py-2.5 px-3">
                    {n.checkerStatus === 'pending_verification' && can('pharmacy.approve') && (
                      <div className="flex flex-col gap-1">
                        <Button
                          size="sm"
                          variant="primary"
                          leftIcon={<CheckCircle2 className="h-3 w-3" />}
                          onClick={() => handleVerify(n.id, 'verified', 'Physical count verified')}
                        >
                          Verify
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<Flag className="h-3 w-3 text-red-600" />}
                          onClick={() => setFlagEntry(n)}
                        >
                          Flag
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={Boolean(flagEntry)}
        onClose={() => setFlagEntry(null)}
        title={`Flag Narcotic Register Entry — ${flagEntry?.refNumber ?? ''}`}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!flagEntry) return;
            handleVerify(flagEntry.id, 'flagged', flagNote);
            setFlagEntry(null);
            setFlagNote('');
          }}
          className="space-y-3"
        >
          <Input
            label="Discrepancy / Audit Note"
            required
            value={flagNote}
            onChange={(e) => setFlagNote(e.target.value)}
            placeholder="Physical ampoule seal mismatch; escalate to Pharmacy In-Charge"
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => setFlagEntry(null)}>
              Cancel
            </Button>
            <Button variant="danger" type="submit">
              Flag Entry
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
