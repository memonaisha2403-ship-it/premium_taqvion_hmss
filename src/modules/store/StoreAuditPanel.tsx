import { useState, type FormEvent } from 'react';
import { CheckCircle2, ClipboardCheck, Plus, XCircle } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { StockBatch, StockLocation } from '../../types/pharmacy';
import type { StockAdjustment, StockTake } from '../../types/store';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';

interface StoreAuditPanelProps {
  centralBatches: StockBatch[];
  pharmacyBatches: StockBatch[];
  adjustments: StockAdjustment[];
  stockTakes: StockTake[];
  onRefresh: () => void;
}

export function StoreAuditPanel({
  centralBatches,
  pharmacyBatches,
  adjustments,
  stockTakes,
  onRefresh,
}: StoreAuditPanelProps) {
  const { session, can } = useAuthStore();
  const allBatches = [...centralBatches, ...pharmacyBatches];

  const [adjModal, setAdjModal] = useState(false);
  const [adjBatchId, setAdjBatchId] = useState(allBatches[0]?.id ?? '');
  const [adjDelta, setAdjDelta] = useState('-2');
  const [adjReason, setAdjReason] = useState('');

  const [stModal, setStModal] = useState(false);
  const [stLocation, setStLocation] = useState<StockLocation>('central_store');
  const [counts, setCounts] = useState<Record<string, number>>({});

  if (!session) return null;

  const targetBatches = stLocation === 'central_store' ? centralBatches : pharmacyBatches;

  const handleRequestAdj = (e: FormEvent) => {
    e.preventDefault();
    try {
      const adj = api.store.requestStockAdjustment(session, {
        batchId: adjBatchId || allBatches[0]?.id,
        deltaQty: Number(adjDelta),
        reason: adjReason,
      });
      toast.success(`Submitted adjustment ${adj.adjustmentNumber} for maker-checker approval.`);
      setAdjModal(false);
      setAdjReason('');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Adjustment blocked');
    }
  };

  const handleCreateStockTake = (e: FormEvent) => {
    e.preventDefault();
    try {
      const st = api.store.createStockTake(session, {
        location: stLocation,
        counts: targetBatches.slice(0, 6).map((b) => ({
          batchId: b.id,
          countedQty: counts[b.id] ?? b.qtyAvailable,
        })),
      });
      toast.success(`Submitted Stock-Take ${st.stockTakeNumber} (Variance: ${st.totalVarianceUnits} units).`);
      setStModal(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Stock-take submission failed');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* Stock Adjustments */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#020B2D]">Stock Adjustments (Maker-Checker)</h3>
            <p className="text-xs text-slate-600">Negative stock adjustments are blocked; requires approver</p>
          </div>
          {can('store.create') && (
            <Button size="sm" variant="outline" leftIcon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAdjModal(true)}>
              New Adjustment
            </Button>
          )}
        </div>

        {adjustments.length === 0 ? (
          <p className="text-xs text-slate-500 py-6 text-center">No stock adjustments requested.</p>
        ) : (
          <div className="space-y-2">
            {adjustments.map((adj) => (
              <div key={adj.id} className="rounded-lg border border-slate-200 p-3 text-xs space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-[#020B2D]">
                    {adj.adjustmentNumber} · {adj.deltaQty > 0 ? `+${adj.deltaQty}` : adj.deltaQty} units
                  </span>
                  <StatusChip
                    tone={adj.status === 'approved' ? 'green' : adj.status === 'rejected' ? 'red' : 'amber'}
                    label={adj.status.replace('_', ' ').toUpperCase()}
                  />
                </div>
                <div className="font-medium text-[#020B2D]">
                  {adj.itemName} (Batch {adj.batchNumber} · {adj.location.replace('_', ' ')})
                </div>
                <div className="text-slate-600">
                  Reason: {adj.reason} · By {adj.requestedByName}
                </div>
                {adj.status === 'pending_approval' && can('store.approve') && (
                  <div className="flex gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="primary"
                      leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                      onClick={() => {
                        try {
                          api.store.approveStockAdjustment(session, adj.id, true);
                          toast.success(`Approved ${adj.adjustmentNumber}.`);
                          onRefresh();
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : 'Approval blocked');
                        }
                      }}
                    >
                      Approve
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<XCircle className="h-3.5 w-3.5 text-red-600" />}
                      onClick={() => {
                        try {
                          api.store.approveStockAdjustment(session, adj.id, false);
                          toast.info(`Rejected ${adj.adjustmentNumber}.`);
                          onRefresh();
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : 'Rejection failed');
                        }
                      }}
                    >
                      Reject
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Physical Stock-Take */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#020B2D]">Physical Stock-Take &amp; Variance Approval</h3>
            <p className="text-xs text-slate-600">Counts physical batches and reconciles variances with dual sign-off</p>
          </div>
          {can('store.create') && (
            <Button
              size="sm"
              variant="outline"
              leftIcon={<ClipboardCheck className="h-3.5 w-3.5" />}
              onClick={() => {
                const init: Record<string, number> = {};
                targetBatches.forEach((b) => {
                  init[b.id] = b.qtyAvailable;
                });
                setCounts(init);
                setStModal(true);
              }}
            >
              Conduct Stock-Take
            </Button>
          )}
        </div>

        {stockTakes.length === 0 ? (
          <p className="text-xs text-slate-500 py-6 text-center">No physical stock-takes recorded yet.</p>
        ) : (
          <div className="space-y-2">
            {stockTakes.map((st) => (
              <div key={st.id} className="rounded-lg border border-slate-200 p-3 text-xs space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-[#020B2D]">
                    {st.stockTakeNumber} · {st.location.replace('_', ' ').toUpperCase()}
                  </span>
                  <StatusChip
                    tone={st.status === 'approved' ? 'green' : 'amber'}
                    label={st.status.toUpperCase()}
                  />
                </div>
                <div className="text-slate-600">
                  Lines: {st.lines.length} · Total Variance:{' '}
                  <strong className="font-mono tabular-nums">{st.totalVarianceUnits} units</strong> · By {st.conductedByName}
                </div>
                {st.status === 'submitted' && can('store.approve') && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      try {
                        api.store.approveStockTake(session, st.id);
                        toast.success(`Approved stock-take ${st.stockTakeNumber} & reconciled batches.`);
                        onRefresh();
                      } catch (err) {
                        toast.error(err instanceof Error ? err.message : 'Approval failed');
                      }
                    }}
                  >
                    Approve Variance &amp; Post
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Request Adjustment Modal */}
      <Modal open={adjModal} onClose={() => setAdjModal(false)} title="Request Stock Adjustment">
        <form onSubmit={handleRequestAdj} className="space-y-3">
          <Select
            label="Target Batch"
            value={adjBatchId}
            onChange={(e) => setAdjBatchId(e.target.value)}
            options={allBatches.map((b) => ({
              value: b.id,
              label: `[${b.location}] ${b.itemName} (${b.batchNumber} · Qty ${b.qtyAvailable})`,
            }))}
          />
          <Input
            label="Delta Quantity (+ add / - deduct)"
            type="number"
            required
            value={adjDelta}
            onChange={(e) => setAdjDelta(e.target.value)}
          />
          <Input
            label="Mandatory Reason (min 5 chars)"
            required
            value={adjReason}
            onChange={(e) => setAdjReason(e.target.value)}
            placeholder="Breakage / spillage in dispensing counter"
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => setAdjModal(false)}>Cancel</Button>
            <Button variant="primary" type="submit">Submit for Approval</Button>
          </div>
        </form>
      </Modal>

      {/* Conduct Stock-Take Modal */}
      <Modal
        open={stModal}
        onClose={() => setStModal(false)}
        title="Physical Stock-Take Count"
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleCreateStockTake} className="space-y-3">
          <Select
            label="Store Location"
            value={stLocation}
            onChange={(e) => {
              const loc = e.target.value as StockLocation;
              setStLocation(loc);
              const list = loc === 'central_store' ? centralBatches : pharmacyBatches;
              const init: Record<string, number> = {};
              list.forEach((b) => {
                init[b.id] = b.qtyAvailable;
              });
              setCounts(init);
            }}
            options={[
              { value: 'central_store', label: 'Central Medical Store' },
              { value: 'pharmacy', label: 'Hospital Pharmacy' },
            ]}
          />
          <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {targetBatches.slice(0, 6).map((b) => (
              <div key={b.id} className="p-2.5 flex items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-semibold text-[#020B2D]">{b.itemName}</div>
                  <div className="font-mono text-[11px] text-slate-500">
                    Batch {b.batchNumber} · System Qty: {b.qtyAvailable}
                  </div>
                </div>
                <input
                  type="number"
                  min={0}
                  value={counts[b.id] ?? b.qtyAvailable}
                  onChange={(e) =>
                    setCounts((p) => ({ ...p, [b.id]: Math.max(0, Number(e.target.value) || 0) }))
                  }
                  className="hms-focus w-24 min-h-[36px] rounded border border-slate-300 px-2 text-right tabular-nums"
                />
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => setStModal(false)}>Cancel</Button>
            <Button variant="primary" type="submit">Submit Stock-Take</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
