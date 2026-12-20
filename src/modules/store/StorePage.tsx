import { useMemo, useState, type FormEvent } from 'react';
import { ArrowRightLeft, Building, CheckCircle2, Download, Plus, Search, XCircle } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatINR } from '../../utils/format';
import { downloadCsvFile } from '../../utils/csv';
import { StoreProcurementPanel } from './StoreProcurementPanel';
import { StoreAuditPanel } from './StoreAuditPanel';

type StoreTab = 'indents' | 'procurement' | 'vendors' | 'audit';

export function StorePage() {
  const { session, can } = useAuthStore();
  const [tab, setTab] = useState<StoreTab>('indents');
  const [tick, setTick] = useState(0);
  const [stockSearch, setStockSearch] = useState('');

  // New Indent Modal
  const [indentModal, setIndentModal] = useState(false);
  const [deptName, setDeptName] = useState('Pharmacy');
  const [indItemId, setIndItemId] = useState('');
  const [indQty, setIndQty] = useState('40');

  // New Vendor Modal
  const [vendorModal, setVendorModal] = useState(false);
  const [vCode, setVCode] = useState('');
  const [vName, setVName] = useState('');
  const [vGstin, setVGstin] = useState('');
  const [vDl, setVDl] = useState('');
  const [vContact, setVContact] = useState('');
  const [vPhone, setVPhone] = useState('');
  const [vCity, setVCity] = useState('Ahmedabad');

  const refresh = () => setTick((t) => t + 1);

  const data = useMemo(() => {
    if (!session) return null;
    return {
      vendors: api.store.listVendors(session),
      storeItems: api.store.listItems(session),
      centralBatches: api.store.listCentralBatches(session),
      pharmacyBatches: can('pharmacy.view') ? api.pharmacy.listBatches(session, 'pharmacy') : [],
      indents: api.store.listIndents(session),
      purchaseOrders: api.store.listPurchaseOrders(session),
      grns: api.store.listGrns(session),
      adjustments: api.store.listAdjustments(session),
      stockTakes: api.store.listStockTakes(session),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, tick, can]);

  if (!session || !data) return null;

  const handleCreateIndent = (e: FormEvent) => {
    e.preventDefault();
    try {
      const ind = api.store.createIndent(session, {
        departmentName: deptName,
        items: [{ itemId: indItemId || data.storeItems[0]?.id, requestedQty: Number(indQty) || 1 }],
      });
      toast.success(`Submitted indent ${ind.indentNumber}.`);
      setIndentModal(false);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to create indent');
    }
  };

  const handleCreateVendor = (e: FormEvent) => {
    e.preventDefault();
    try {
      const v = api.store.createVendor(session, {
        code: vCode,
        name: vName,
        gstin: vGstin,
        drugLicenseNo: vDl || 'GJ-DL-2026',
        contactPerson: vContact || 'Sales Desk',
        phone: vPhone || '9825000000',
        email: 'orders@vendor.in',
        city: vCity,
        paymentTermsDays: 30,
      });
      toast.success(`Added vendor ${v.name}.`);
      setVendorModal(false);
      setVCode('');
      setVName('');
      setVGstin('');
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to add vendor');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Central Medical Store &amp; Procurement</h1>
          <p className="text-xs text-slate-600">
            Department indents (FEFO issue), Purchase Orders, GRN with 3-way invoice match, vendors &amp; stock-take variance approval
          </p>
        </div>
        {can('store.create') && (
          <Button
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => setIndentModal(true)}
          >
            New Dept Indent
          </Button>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Pending / Approved Indents</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.indents.filter((i) => i.status === 'submitted' || i.status === 'approved').length}
          </div>
          <div className="text-[11px] text-slate-500">FEFO transfer to departments</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Open Purchase Orders</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.purchaseOrders.filter((p) => p.status !== 'received' && p.status !== 'cancelled').length}
          </div>
          <div className="text-[11px] text-slate-500">{data.grns.length} GRN(s) booked</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Central Store Batches</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.centralBatches.length}
          </div>
          <div className="text-[11px] text-slate-500">
            {data.centralBatches.reduce((s, b) => s + b.qtyAvailable, 0)} units ·{' '}
            {formatINR(
              data.centralBatches.reduce((s, b) => s + b.qtyAvailable * b.purchaseRatePaise, 0)
            )}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Approved Vendors</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.vendors.length}
          </div>
          <div className="text-[11px] text-slate-500">GSTIN &amp; Drug License verified</div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
        {(
          [
            ['indents', `Indents & Central Stock (${data.indents.length})`],
            ['procurement', `PO & GRN 3-Way Match (${data.purchaseOrders.length})`],
            ['vendors', `Vendors (${data.vendors.length})`],
            ['audit', 'Adjustments & Stock-Take'],
          ] as const
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer ${
              tab === k
                ? 'bg-[#020B2D] text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {lbl}
          </button>
        ))}
      </div>

      {tab === 'indents' && (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h3 className="text-sm font-bold text-[#020B2D]">Department Requisitions / Indents</h3>
            <div className="space-y-2.5">
              {data.indents.map((ind) => (
                <div
                  key={ind.id}
                  className="rounded-lg border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-[#020B2D]">{ind.indentNumber}</span>
                      <StatusChip
                        tone={
                          ind.status === 'issued'
                            ? 'green'
                            : ind.status === 'rejected'
                            ? 'red'
                            : ind.status === 'approved'
                            ? 'blue'
                            : 'amber'
                        }
                        label={ind.status.toUpperCase()}
                      />
                    </div>
                    <div className="mt-0.5 text-slate-700 font-medium">
                      To: {ind.departmentName} · Requested by {ind.requestedByName}
                    </div>
                    <div className="text-slate-500 font-mono">
                      {ind.items.map((it) => `${it.itemName} × ${it.requestedQty} (Issued ${it.issuedQty})`).join(' · ')}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {ind.status === 'submitted' && can('store.approve') && (
                      <>
                        <Button
                          size="sm"
                          variant="primary"
                          leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                          onClick={() => {
                            api.store.approveIndent(session, ind.id, true);
                            toast.success(`Approved ${ind.indentNumber}.`);
                            refresh();
                          }}
                        >
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<XCircle className="h-3.5 w-3.5 text-red-600" />}
                          onClick={() => {
                            api.store.approveIndent(session, ind.id, false, 'Stock held');
                            toast.info(`Rejected ${ind.indentNumber}.`);
                            refresh();
                          }}
                        >
                          Reject
                        </Button>
                      </>
                    )}
                    {ind.status === 'approved' && can('store.update') && (
                      <Button
                        size="sm"
                        variant="primary"
                        leftIcon={<ArrowRightLeft className="h-3.5 w-3.5" />}
                        onClick={() => {
                          try {
                            api.store.issueIndent(session, ind.id);
                            toast.success(`Issued ${ind.indentNumber} via FEFO.`);
                            refresh();
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : 'Issue blocked');
                          }
                        }}
                      >
                        Issue Stock (FEFO)
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
              <div>
                <h3 className="text-sm font-bold text-[#020B2D]">Central Store Batch Ledger</h3>
                <p className="text-[11px] text-slate-500">Batch-wise expiry &amp; purchase valuation</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={stockSearch}
                    onChange={(e) => setStockSearch(e.target.value)}
                    placeholder="Search item / code / batch..."
                    className="hms-focus rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs min-h-[34px] w-56"
                  />
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  leftIcon={<Download className="h-3.5 w-3.5" />}
                  onClick={() => {
                    const q = stockSearch.trim().toLowerCase();
                    const rows = data.centralBatches.filter(
                      (b) =>
                        !q ||
                        b.itemName.toLowerCase().includes(q) ||
                        b.itemCode.toLowerCase().includes(q) ||
                        b.batchNumber.toLowerCase().includes(q)
                    );
                    downloadCsvFile('central_store_stock.csv', rows, [
                      { header: 'Item Code', accessor: (b) => b.itemCode },
                      { header: 'Item Name', accessor: (b) => b.itemName },
                      { header: 'Batch', accessor: (b) => b.batchNumber },
                      { header: 'Expiry', accessor: (b) => b.expiryDate },
                      { header: 'Purchase Rate (INR)', accessor: (b) => (b.purchaseRatePaise / 100).toFixed(2) },
                      { header: 'Available Qty', accessor: (b) => b.qtyAvailable },
                      {
                        header: 'Stock Value (INR)',
                        accessor: (b) => ((b.qtyAvailable * b.purchaseRatePaise) / 100).toFixed(2),
                      },
                    ]);
                  }}
                >
                  Stock CSV
                </Button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3">Item Code &amp; Name</th>
                    <th className="py-2.5 px-3">Batch</th>
                    <th className="py-2.5 px-3">Expiry</th>
                    <th className="py-2.5 px-3 text-right">Purchase Rate</th>
                    <th className="py-2.5 px-3 text-right">Avail Qty</th>
                    <th className="py-2.5 px-3 text-right">Stock Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.centralBatches
                    .filter((b) => {
                      const q = stockSearch.trim().toLowerCase();
                      return (
                        !q ||
                        b.itemName.toLowerCase().includes(q) ||
                        b.itemCode.toLowerCase().includes(q) ||
                        b.batchNumber.toLowerCase().includes(q)
                      );
                    })
                    .map((b) => (
                      <tr key={b.id}>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-[#020B2D]">{b.itemName}</div>
                          <div className="font-mono text-[11px] text-slate-500">{b.itemCode}</div>
                        </td>
                        <td className="py-2.5 px-3 font-mono font-semibold">{b.batchNumber}</td>
                        <td className="py-2.5 px-3 font-mono">{b.expiryDate}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {formatINR(b.purchaseRatePaise)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-[#020B2D]">
                          {b.qtyAvailable}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                          {formatINR(b.qtyAvailable * b.purchaseRatePaise)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'procurement' && (
        <StoreProcurementPanel
          vendors={data.vendors}
          storeItems={data.storeItems}
          purchaseOrders={data.purchaseOrders}
          grns={data.grns}
          onRefresh={refresh}
        />
      )}

      {tab === 'vendors' && (
        <div className="space-y-3">
          <div className="flex justify-end">
            {can('store.create') && (
              <Button size="sm" variant="primary" leftIcon={<Building className="h-3.5 w-3.5" />} onClick={() => setVendorModal(true)}>
                Add Vendor
              </Button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {data.vendors.map((v) => (
              <div key={v.id} className="rounded-xl border border-slate-200 bg-white p-4 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-slate-500">{v.code}</span>
                  <StatusChip tone="green" label={`Net ${v.paymentTermsDays}d`} />
                </div>
                <div className="text-sm font-bold text-[#020B2D]">{v.name}</div>
                <div className="font-mono text-slate-600">GSTIN: {v.gstin} · DL: {v.drugLicenseNo}</div>
                <div className="text-slate-600">
                  {v.contactPerson} · {v.phone} · {v.city}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <StoreAuditPanel
          centralBatches={data.centralBatches}
          pharmacyBatches={data.pharmacyBatches}
          adjustments={data.adjustments}
          stockTakes={data.stockTakes}
          onRefresh={refresh}
        />
      )}

      {/* New Indent Modal */}
      <Modal open={indentModal} onClose={() => setIndentModal(false)} title="Submit Department Indent">
        <form onSubmit={handleCreateIndent} className="space-y-3">
          <Select
            label="Requesting Department"
            value={deptName}
            onChange={(e) => setDeptName(e.target.value)}
            options={[
              { value: 'Pharmacy', label: 'Pharmacy (Auto-credits Pharmacy Stock)' },
              { value: 'Laboratory', label: 'Laboratory' },
              { value: 'ICU / OT', label: 'ICU / OT' },
            ]}
          />
          <Select
            label="Store Item"
            value={indItemId}
            onChange={(e) => setIndItemId(e.target.value)}
            options={data.storeItems.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }))}
          />
          <Input
            label="Requested Quantity"
            type="number"
            min={1}
            required
            value={indQty}
            onChange={(e) => setIndQty(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => setIndentModal(false)}>Cancel</Button>
            <Button variant="primary" type="submit">Submit Indent</Button>
          </div>
        </form>
      </Modal>

      {/* Add Vendor Modal */}
      <Modal open={vendorModal} onClose={() => setVendorModal(false)} title="Register Approved Vendor">
        <form onSubmit={handleCreateVendor} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Vendor Code" required value={vCode} onChange={(e) => setVCode(e.target.value)} placeholder="VND-CIPLA" />
            <Input label="City" value={vCity} onChange={(e) => setVCity(e.target.value)} />
          </div>
          <Input label="Legal Name" required value={vName} onChange={(e) => setVName(e.target.value)} placeholder="Western Pharma Agencies" />
          <div className="grid grid-cols-2 gap-3">
            <Input label="GSTIN" required value={vGstin} onChange={(e) => setVGstin(e.target.value)} placeholder="24AAACW1234K1Z2" />
            <Input label="Drug License No." value={vDl} onChange={(e) => setVDl(e.target.value)} placeholder="GJ-AHM-20B-991" />
            <Input label="Contact Person" value={vContact} onChange={(e) => setVContact(e.target.value)} />
            <Input label="Phone" value={vPhone} onChange={(e) => setVPhone(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => setVendorModal(false)}>Cancel</Button>
            <Button variant="primary" type="submit">Save Vendor</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
