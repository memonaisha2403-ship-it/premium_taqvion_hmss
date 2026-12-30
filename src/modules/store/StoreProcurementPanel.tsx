import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, FileCheck2, Plus } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { GoodsReceiptNote, PurchaseOrder, StoreItem, Vendor } from '../../types/store';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatINR } from '../../utils/format';

interface StoreProcurementPanelProps {
  vendors: Vendor[];
  storeItems: StoreItem[];
  purchaseOrders: PurchaseOrder[];
  grns: GoodsReceiptNote[];
  onRefresh: () => void;
}

export function StoreProcurementPanel({
  vendors,
  storeItems,
  purchaseOrders,
  grns,
  onRefresh,
}: StoreProcurementPanelProps) {
  const { session, can } = useAuthStore();
  const [poModal, setPoModal] = useState(false);
  const [vendorId, setVendorId] = useState(vendors[0]?.id ?? '');
  const [itemId, setItemId] = useState(storeItems[0]?.id ?? '');
  const [qtyOrdered, setQtyOrdered] = useState('100');
  const [unitCostRupees, setUnitCostRupees] = useState('15');

  const [grnPo, setGrnPo] = useState<PurchaseOrder | null>(null);
  const [invNo, setInvNo] = useState('');
  const [invDate, setInvDate] = useState(new Date().toISOString().slice(0, 10));
  const [invAmountRupees, setInvAmountRupees] = useState('');
  const [batchNo, setBatchNo] = useState('');
  const [expiryDate, setExpiryDate] = useState(
    new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
  );
  const [grnQty, setGrnQty] = useState('100');
  const [grnMrpRupees, setGrnMrpRupees] = useState('22');
  const [varianceNote, setVarianceNote] = useState('');

  useEffect(() => {
    if (vendors.length === 0) {
      if (vendorId !== '') setVendorId('');
      return;
    }
    if (!vendorId || !vendors.some((v) => v.id === vendorId)) {
      setVendorId(vendors[0].id);
    }
  }, [vendors, vendorId]);

  useEffect(() => {
    if (storeItems.length === 0) {
      if (itemId !== '') setItemId('');
      return;
    }
    if (!itemId || !storeItems.some((s) => s.id === itemId)) {
      setItemId(storeItems[0].id);
    }
  }, [storeItems, itemId]);

  useEffect(() => {
    if (!grnPo) return;
    const first = grnPo.items[0];
    if (first) {
      const rem = Math.max(1, first.qtyOrdered - first.qtyReceived);
      setGrnQty(String(rem));
      const estTotal = Math.round(rem * first.unitCostPaise * (1 + first.gstPercent / 100));
      setInvAmountRupees((estTotal / 100).toFixed(2));
      setGrnMrpRupees(((first.unitCostPaise * 1.4) / 100).toFixed(2));
    }
    setInvNo('');
    setBatchNo('');
    setVarianceNote('');
  }, [grnPo]);

  if (!session) return null;

  const handleCreatePo = (e: FormEvent) => {
    e.preventDefault();
    const resolvedVendorId =
      vendorId && vendors.some((v) => v.id === vendorId) ? vendorId : vendors[0]?.id;
    const resolvedItemId =
      itemId && storeItems.some((s) => s.id === itemId) ? itemId : storeItems[0]?.id;
    if (!resolvedVendorId) {
      toast.error('Add an approved Vendor before creating a Purchase Order.');
      return;
    }
    if (!resolvedItemId) {
      toast.error('Add an active Store Item in Item Master before creating a Purchase Order.');
      return;
    }
    try {
      const po = api.store.createPurchaseOrder(session, {
        vendorId: resolvedVendorId,
        items: [
          {
            itemId: resolvedItemId,
            qtyOrdered: Number(qtyOrdered) || 1,
            unitCostPaise: Math.round((Number(unitCostRupees) || 0) * 100),
          },
        ],
      });
      toast.success(`Created Purchase Order ${po.poNumber}.`);
      setPoModal(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'PO creation failed');
    }
  };

  const handleReceiveGrn = (e: FormEvent) => {
    e.preventDefault();
    if (!grnPo || !grnPo.items[0]) return;
    const ln = grnPo.items[0];
    try {
      const grn = api.store.receiveGrn(session, {
        poId: grnPo.id,
        vendorInvoiceNumber: invNo,
        vendorInvoiceDate: invDate,
        vendorInvoiceAmountPaise: Math.round((Number(invAmountRupees) || 0) * 100),
        items: [
          {
            itemId: ln.itemId,
            batchNumber: batchNo,
            expiryDate,
            qtyReceived: Number(grnQty) || 1,
            unitCostPaise: ln.unitCostPaise,
            mrpPaise: Math.round((Number(grnMrpRupees) || 0) * 100),
          },
        ],
        varianceNote: varianceNote.trim() || undefined,
      });
      toast.success(
        `GRN ${grn.grnNumber} booked (3-Way Match: ${grn.threeWayMatchStatus.replace(/_/g, ' ').toUpperCase()}).`
      );
      setGrnPo(null);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'GRN booking failed');
    }
  };

  return (
    <div className="space-y-5">
      {/* Purchase Orders */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#020B2D]">Purchase Orders</h3>
            <p className="text-xs text-slate-600">Draft &rarr; Approved &rarr; GRN with Batch, Expiry &amp; 3-Way Match</p>
          </div>
          {can('store.create') && (
            <Button
              size="sm"
              variant="primary"
              leftIcon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => setPoModal(true)}
            >
              Create PO
            </Button>
          )}
        </div>

        <div className="space-y-2.5">
          {purchaseOrders.map((po) => (
            <div
              key={po.id}
              className="rounded-lg border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
            >
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-[#020B2D]">{po.poNumber}</span>
                  <StatusChip
                    tone={
                      po.status === 'received'
                        ? 'green'
                        : po.status === 'approved' || po.status === 'partially_received'
                        ? 'blue'
                        : 'amber'
                    }
                    label={po.status.replace('_', ' ').toUpperCase()}
                  />
                </div>
                <div className="text-slate-700 font-medium">{po.vendorName}</div>
                <div className="text-slate-500 font-mono">
                  {po.items
                    .map((it) => `${it.itemName}: ${it.qtyReceived}/${it.qtyOrdered} @ ${formatINR(it.unitCostPaise)}`)
                    .join(' · ')}
                </div>
              </div>

              <div className="flex items-center gap-3">
                <span className="font-bold tabular-nums text-sm text-[#020B2D]">
                  {formatINR(po.totalPaise)}
                </span>
                {po.status === 'draft' && can('store.approve') && (
                  <Button
                    size="sm"
                    variant="primary"
                    leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                    onClick={() => {
                      api.store.approvePurchaseOrder(session, po.id);
                      toast.success(`Approved ${po.poNumber}.`);
                      onRefresh();
                    }}
                  >
                    Approve PO
                  </Button>
                )}
                {(po.status === 'approved' || po.status === 'partially_received') && can('store.create') && (
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<FileCheck2 className="h-3.5 w-3.5" />}
                    onClick={() => setGrnPo(po)}
                  >
                    Book GRN (3-Way Match)
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* GRN & 3-Way Match Ledger */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <h3 className="text-sm font-bold text-[#020B2D]">
          Goods Receipt Notes &amp; 3-Way Invoice Match
        </h3>
        {grns.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center">
            No GRNs booked yet. Click &ldquo;Book GRN (3-Way Match)&rdquo; on an approved PO above.
          </p>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-3">GRN / PO</th>
                  <th className="py-2 px-3">Vendor Invoice</th>
                  <th className="py-2 px-3">Batches Received</th>
                  <th className="py-2 px-3 text-right">PO Total</th>
                  <th className="py-2 px-3 text-right">GRN Value</th>
                  <th className="py-2 px-3 text-right">Invoice Amt</th>
                  <th className="py-2 px-3">3-Way Match</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {grns.map((g) => (
                  <tr key={g.id}>
                    <td className="py-2.5 px-3 font-mono">
                      <div className="font-bold text-[#020B2D]">{g.grnNumber}</div>
                      <div className="text-slate-500">{g.poNumber}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-mono font-semibold">{g.vendorInvoiceNumber}</div>
                      <div className="text-slate-500">{g.vendorInvoiceDate}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">
                      {g.items.map((it) => `${it.itemCode} [${it.batchNumber}, exp ${it.expiryDate}] × ${it.qtyReceived}`).join(', ')}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {formatINR(g.poComputedTotalPaise)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {formatINR(g.grnComputedTotalPaise)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums">
                      {formatINR(g.vendorInvoiceAmountPaise)}
                    </td>
                    <td className="py-2.5 px-3">
                      <StatusChip
                        tone={
                          g.threeWayMatchStatus === 'matched'
                            ? 'green'
                            : g.threeWayMatchStatus === 'approved_with_variance'
                            ? 'amber'
                            : 'red'
                        }
                        label={g.threeWayMatchStatus.replace(/_/g, ' ').toUpperCase()}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create PO Modal */}
      <Modal open={poModal} onClose={() => setPoModal(false)} title="Create Purchase Order">
        <form onSubmit={handleCreatePo} className="space-y-3">
          <Select
            label="Vendor"
            value={vendorId}
            onChange={(e) => setVendorId(e.target.value)}
            options={
              vendors.length > 0
                ? vendors.map((v) => ({ value: v.id, label: `${v.name} (${v.city})` }))
                : [{ value: '', label: 'No approved vendors available' }]
            }
          />
          <Select
            label="Store Item"
            value={itemId}
            onChange={(e) => setItemId(e.target.value)}
            options={
              storeItems.length > 0
                ? storeItems.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }))
                : [{ value: '', label: 'No active store items available' }]
            }
          />
          {storeItems.length === 0 && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              No active store items yet. Add one in <strong>Item Master</strong>.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Quantity Ordered"
              type="number"
              min={1}
              required
              value={qtyOrdered}
              onChange={(e) => setQtyOrdered(e.target.value)}
            />
            <Input
              label="Purchase Rate / Unit (₹)"
              type="number"
              step="0.01"
              required
              value={unitCostRupees}
              onChange={(e) => setUnitCostRupees(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" type="button" onClick={() => setPoModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              type="submit"
              disabled={storeItems.length === 0 || vendors.length === 0}
            >
              Create Draft PO
            </Button>
          </div>
        </form>
      </Modal>

      {/* Book GRN Modal */}
      <Modal
        open={Boolean(grnPo)}
        onClose={() => setGrnPo(null)}
        title={`Book GRN & 3-Way Match — ${grnPo?.poNumber ?? ''}`}
        subtitle={grnPo?.vendorName}
      >
        {grnPo && (
          <form onSubmit={handleReceiveGrn} className="space-y-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs">
              <strong>{grnPo.items[0]?.itemName}</strong> · PO Rate:{' '}
              {formatINR(grnPo.items[0]?.unitCostPaise ?? 0)} (+{grnPo.items[0]?.gstPercent}% GST)
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Batch Number"
                required
                value={batchNo}
                onChange={(e) => setBatchNo(e.target.value)}
                placeholder="DOLO-NEW-26"
              />
              <Input
                label="Expiry Date"
                type="date"
                required
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
              />
              <Input
                label="Qty Received"
                type="number"
                min={1}
                required
                value={grnQty}
                onChange={(e) => setGrnQty(e.target.value)}
              />
              <Input
                label="Unit MRP (₹)"
                type="number"
                step="0.01"
                required
                value={grnMrpRupees}
                onChange={(e) => setGrnMrpRupees(e.target.value)}
              />
              <Input
                label="Vendor Invoice Number"
                required
                value={invNo}
                onChange={(e) => setInvNo(e.target.value)}
                placeholder="GPD/INV/2026-881"
              />
              <Input
                label="Vendor Invoice Date"
                type="date"
                required
                value={invDate}
                onChange={(e) => setInvDate(e.target.value)}
              />
            </div>
            <Input
              label="Vendor Invoice Total (₹ incl. GST)"
              type="number"
              step="0.01"
              required
              value={invAmountRupees}
              onChange={(e) => setInvAmountRupees(e.target.value)}
            />
            <Input
              label="Variance Note (optional if invoice differs from GRN value)"
              value={varianceNote}
              onChange={(e) => setVarianceNote(e.target.value)}
              placeholder="Freight / rounding adjustment approved"
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" type="button" onClick={() => setGrnPo(null)}>Cancel</Button>
              <Button variant="primary" type="submit">Post GRN &amp; Credit Store Stock</Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
