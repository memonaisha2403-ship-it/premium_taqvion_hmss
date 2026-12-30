import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowRightLeft, Building, CheckCircle2, Download, Edit3, Package, Plus, Search, XCircle } from 'lucide-react';
import { api } from '../../api';
import { flushSyncNow, pullServerSnapshot, subscribeCloudSync } from '../../api/cloudSync';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import { STORE_ITEM_CATEGORIES, type StoreItem, type StoreItemCategory } from '../../types/store';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatINR } from '../../utils/format';
import { downloadCsvFile } from '../../utils/csv';
import { StoreProcurementPanel } from './StoreProcurementPanel';
import { StoreAuditPanel } from './StoreAuditPanel';

type StoreTab = 'indents' | 'items' | 'procurement' | 'vendors' | 'audit';

const LEGACY_CATEGORY_LABELS: Record<string, string> = {
  drug: 'Medicine (Legacy)',
  lab_reagent: 'Laboratory (Legacy)',
  surgical_consumable: 'Surgical (Legacy)',
  general: 'Other (Legacy)',
};

function formatCategoryLabel(category: StoreItemCategory): string {
  const match = STORE_ITEM_CATEGORIES.find((c) => c.value === category);
  if (match) return match.label;
  return LEGACY_CATEGORY_LABELS[category] ?? category;
}

export function StorePage() {
  const { session, can } = useAuthStore();
  const [tab, setTab] = useState<StoreTab>('indents');
  const [tick, setTick] = useState(0);
  const [remoteSyncTick, setRemoteSyncTick] = useState(0);
  const [stockSearch, setStockSearch] = useState('');
  const [itemSearch, setItemSearch] = useState('');

  // Item Master Modal (Add / Edit)
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<StoreItem | null>(null);
  const [itemCode, setItemCode] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemCategory, setItemCategory] = useState<StoreItemCategory>('Consumable');
  const [itemUnit, setItemUnit] = useState('');
  const [itemManufacturer, setItemManufacturer] = useState('');
  const [itemReorderLevel, setItemReorderLevel] = useState('0');
  const [itemGstPercent, setItemGstPercent] = useState('12');
  const [itemStatus, setItemStatus] = useState<'active' | 'inactive'>('active');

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

  const syncAfterMutation = () => {
    if (session?.sessionToken && !session.isDemoAccess) {
      void flushSyncNow();
    }
  };

  useEffect(() => {
    if (!session) return;
    let lastRemoteTick = -1;
    const unsub = subscribeCloudSync((status) => {
      if (status.remoteSyncTick !== lastRemoteTick) {
        lastRemoteTick = status.remoteSyncTick;
        setRemoteSyncTick(status.remoteSyncTick);
      }
    });
    if (session.sessionToken && !session.isDemoAccess) {
      void pullServerSnapshot(false);
    }
    return unsub;
  }, [session?.userId, session?.tenantId, session?.hospitalId, session?.sessionToken, session?.isDemoAccess]);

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
  }, [session, tick, remoteSyncTick, can]);

  const activeStoreItems = useMemo(
    () => (data ? data.storeItems.filter((s) => s.isActive !== false) : []),
    [data]
  );

  useEffect(() => {
    if (activeStoreItems.length === 0) {
      if (indItemId !== '') setIndItemId('');
      return;
    }
    if (!indItemId || !activeStoreItems.some((s) => s.id === indItemId)) {
      setIndItemId(activeStoreItems[0].id);
    }
  }, [activeStoreItems, indItemId]);

  if (!session || !data) return null;

  const openAddItemModal = () => {
    setEditingItem(null);
    setItemCode('');
    setItemName('');
    setItemCategory('Consumable');
    setItemUnit('');
    setItemManufacturer('');
    setItemReorderLevel('0');
    setItemGstPercent('12');
    setItemStatus('active');
    setItemModalOpen(true);
  };

  const openEditItemModal = (item: StoreItem) => {
    setEditingItem(item);
    setItemCode(item.code);
    setItemName(item.name);
    setItemCategory(item.category);
    setItemUnit(item.unit);
    setItemManufacturer(item.manufacturer ?? '');
    setItemReorderLevel(String(item.reorderLevel ?? 0));
    setItemGstPercent(String(item.gstPercent ?? 12));
    setItemStatus(item.isActive === false ? 'inactive' : 'active');
    setItemModalOpen(true);
  };

  const handleSaveStoreItem = (e: FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        code: itemCode,
        name: itemName,
        category: itemCategory,
        unit: itemUnit,
        manufacturer: itemManufacturer.trim() || undefined,
        reorderLevel: Number(itemReorderLevel) || 0,
        gstPercent: itemGstPercent.trim() === '' ? 12 : Number(itemGstPercent),
        isActive: itemStatus === 'active',
      };
      if (editingItem) {
        const updated = api.store.updateItem(session, editingItem.id, payload);
        toast.success(`Updated Store Item ${updated.code} — ${updated.name}.`);
      } else {
        const created = api.store.createItem(session, payload);
        toast.success(`Added Store Item ${created.code} — ${created.name}.`);
      }
      setItemModalOpen(false);
      setEditingItem(null);
      refresh();
      syncAfterMutation();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save store item');
    }
  };

  const handleToggleItemActive = (item: StoreItem) => {
    try {
      const nextActive = item.isActive === false;
      const updated = api.store.updateItem(session, item.id, { isActive: nextActive });
      toast.success(
        `${updated.code} marked ${nextActive ? 'Active' : 'Inactive'}.`
      );
      refresh();
      syncAfterMutation();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update item status');
    }
  };

  const handleCreateIndent = (e: FormEvent) => {
    e.preventDefault();
    const selectedId =
      indItemId && activeStoreItems.some((s) => s.id === indItemId)
        ? indItemId
        : activeStoreItems[0]?.id;
    if (!selectedId) {
      toast.error('Add an active Store Item in Item Master before submitting an indent.');
      return;
    }
    try {
      const ind = api.store.createIndent(session, {
        departmentName: deptName,
        items: [{ itemId: selectedId, requestedQty: Number(indQty) || 1 }],
      });
      toast.success(`Submitted indent ${ind.indentNumber}.`);
      setIndentModal(false);
      refresh();
      syncAfterMutation();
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
      syncAfterMutation();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to add vendor');
    }
  };

  const filteredItems = data.storeItems.filter((item) => {
    const q = itemSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      item.code.toLowerCase().includes(q) ||
      item.name.toLowerCase().includes(q) ||
      formatCategoryLabel(item.category).toLowerCase().includes(q) ||
      (item.manufacturer ?? '').toLowerCase().includes(q)
    );
  });

  const getItemStockQty = (item: StoreItem) =>
    data.centralBatches
      .filter(
        (b) =>
          b.storeItemId === item.id ||
          b.itemCode.trim().toUpperCase() === item.code.trim().toUpperCase()
      )
      .reduce((sum, b) => sum + b.qtyAvailable, 0);

  const categoryOptions = STORE_ITEM_CATEGORIES.some((c) => c.value === itemCategory)
    ? STORE_ITEM_CATEGORIES.map((c) => ({ value: c.value, label: c.label }))
    : [
        { value: itemCategory, label: formatCategoryLabel(itemCategory) },
        ...STORE_ITEM_CATEGORIES.map((c) => ({ value: c.value, label: c.label })),
      ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Central Medical Store &amp; Procurement</h1>
          <p className="text-xs text-slate-600">
            Item master, department indents (FEFO issue), Purchase Orders, GRN with 3-way invoice match, vendors &amp; stock-take variance approval
          </p>
        </div>
        {can('store.create') && (
          <Button
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => {
              if (!indItemId || !activeStoreItems.some((s) => s.id === indItemId)) {
                setIndItemId(activeStoreItems[0]?.id ?? '');
              }
              setIndentModal(true);
            }}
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
            ['items', `Item Master (${data.storeItems.length})`],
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
                            syncAfterMutation();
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
                            syncAfterMutation();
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
                            syncAfterMutation();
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

      {tab === 'items' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
            <div>
              <h3 className="text-sm font-bold text-[#020B2D]">Central Store Item Master</h3>
              <p className="text-[11px] text-slate-500">
                Manage medicines, surgical items, consumables, lab supplies &amp; equipment for indents and PO/GRN. Actual stock enters only via Purchase Order &amp; GRN.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={itemSearch}
                  onChange={(e) => setItemSearch(e.target.value)}
                  placeholder="Search code, name, category..."
                  className="hms-focus rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs min-h-[34px] w-56"
                />
              </div>
              {can('store.create') && (
                <Button
                  size="sm"
                  variant="primary"
                  leftIcon={<Plus className="h-3.5 w-3.5" />}
                  onClick={openAddItemModal}
                >
                  + Add Store Item
                </Button>
              )}
            </div>
          </div>

          {filteredItems.length === 0 ? (
            <div className="py-12 px-4 text-center space-y-2">
              <Package className="h-8 w-8 text-slate-300 mx-auto" />
              <div className="text-sm font-semibold text-[#020B2D]">
                {data.storeItems.length === 0
                  ? 'No store items configured for this hospital yet'
                  : 'No store items match your search'}
              </div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {data.storeItems.length === 0
                  ? 'Add medicines, saline bottles, gloves, syringes, or lab consumables to populate the New Dept Indent and Create PO dropdowns.'
                  : 'Try clearing or adjusting your search query.'}
              </p>
              {data.storeItems.length === 0 && can('store.create') && (
                <div className="pt-2">
                  <Button
                    size="sm"
                    variant="primary"
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
                    onClick={openAddItemModal}
                  >
                    + Add Store Item
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3">Item Code</th>
                    <th className="py-2.5 px-3">Item Name</th>
                    <th className="py-2.5 px-3">Category</th>
                    <th className="py-2.5 px-3">Unit</th>
                    <th className="py-2.5 px-3">Manufacturer / Brand</th>
                    <th className="py-2.5 px-3 text-right">Reorder Level</th>
                    <th className="py-2.5 px-3 text-right">Stock Qty</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredItems.map((item) => {
                    const active = item.isActive !== false;
                    const stockQty = getItemStockQty(item);
                    return (
                      <tr key={item.id} className={active ? '' : 'bg-slate-50/70'}>
                        <td className="py-2.5 px-3 font-mono font-semibold text-[#020B2D]">
                          {item.code}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-[#020B2D]">
                          {item.name}
                          <div className="text-[11px] font-normal text-slate-500">
                            GST {item.gstPercent}%
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">
                          {formatCategoryLabel(item.category)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">{item.unit}</td>
                        <td className="py-2.5 px-3 text-slate-600">
                          {item.manufacturer || '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                          {item.reorderLevel}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-[#020B2D]">
                          {stockQty}
                        </td>
                        <td className="py-2.5 px-3">
                          <StatusChip
                            tone={active ? 'green' : 'neutral'}
                            label={active ? 'Active' : 'Inactive'}
                          />
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {can('store.update') ? (
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                leftIcon={<Edit3 className="h-3.5 w-3.5" />}
                                onClick={() => openEditItemModal(item)}
                              >
                                Edit
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleToggleItemActive(item)}
                              >
                                {active ? 'Deactivate' : 'Activate'}
                              </Button>
                            </div>
                          ) : (
                            <span className="text-slate-400">View only</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'procurement' && (
        <StoreProcurementPanel
          vendors={data.vendors}
          storeItems={activeStoreItems}
          purchaseOrders={data.purchaseOrders}
          grns={data.grns}
          onRefresh={() => {
            refresh();
            syncAfterMutation();
          }}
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
          onRefresh={() => {
            refresh();
            syncAfterMutation();
          }}
        />
      )}

      {/* Add / Edit Store Item Modal */}
      <Modal
        open={itemModalOpen}
        onClose={() => {
          setItemModalOpen(false);
          setEditingItem(null);
        }}
        title={editingItem ? `Edit Store Item — ${editingItem.code}` : 'Add Store Item'}
        subtitle="Central Store inventory master (separate from billable Service Catalogue)"
      >
        <form onSubmit={handleSaveStoreItem} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Item Code"
              required
              value={itemCode}
              onChange={(e) => setItemCode(e.target.value.toUpperCase())}
              placeholder="STR-SALINE-01"
            />
            <Select
              label="Category"
              value={itemCategory}
              onChange={(e) => setItemCategory(e.target.value as StoreItemCategory)}
              options={categoryOptions}
            />
          </div>
          <Input
            label="Item Name"
            required
            value={itemName}
            onChange={(e) => setItemName(e.target.value)}
            placeholder="Normal Saline 500 mL"
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Unit"
              required
              value={itemUnit}
              onChange={(e) => setItemUnit(e.target.value)}
              placeholder="Bottle"
            />
            <Input
              label="Manufacturer / Brand"
              value={itemManufacturer}
              onChange={(e) => setItemManufacturer(e.target.value)}
              placeholder="Optional (e.g. Baxter / Cipla)"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input
              label="Reorder Level"
              type="number"
              min={0}
              value={itemReorderLevel}
              onChange={(e) => setItemReorderLevel(e.target.value)}
            />
            <Input
              label="GST %"
              type="number"
              min={0}
              max={28}
              step="0.01"
              value={itemGstPercent}
              onChange={(e) => setItemGstPercent(e.target.value)}
            />
            <Select
              label="Status"
              value={itemStatus}
              onChange={(e) => setItemStatus(e.target.value as 'active' | 'inactive')}
              options={[
                { value: 'active', label: 'Active' },
                { value: 'inactive', label: 'Inactive' },
              ]}
            />
          </div>
          <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
            No opening stock quantity is created here. Receive actual stock batches through{' '}
            <strong>PO &amp; GRN 3-Way Match</strong>.
          </p>
          <div className="flex justify-end gap-2 pt-1">
            <Button
              variant="outline"
              type="button"
              onClick={() => {
                setItemModalOpen(false);
                setEditingItem(null);
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" type="submit">
              {editingItem ? 'Save Changes' : 'Save Store Item'}
            </Button>
          </div>
        </form>
      </Modal>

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
            options={
              activeStoreItems.length > 0
                ? activeStoreItems.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }))
                : [{ value: '', label: 'No active store items available' }]
            }
          />
          {activeStoreItems.length === 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 flex flex-wrap items-center justify-between gap-2">
              <span>No active store items yet. Add items in Item Master first.</span>
              {can('store.create') && (
                <button
                  type="button"
                  className="font-semibold underline cursor-pointer"
                  onClick={() => {
                    setIndentModal(false);
                    setTab('items');
                    openAddItemModal();
                  }}
                >
                  + Add Store Item
                </button>
              )}
            </div>
          )}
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
            <Button variant="primary" type="submit" disabled={activeStoreItems.length === 0}>
              Submit Indent
            </Button>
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
