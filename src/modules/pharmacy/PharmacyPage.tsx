import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Download,
  Edit3,
  PackageCheck,
  PackagePlus,
  Pill,
  Plus,
  Printer,
  RotateCcw,
  ShoppingBag,
  Trash2,
} from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { Prescription } from '../../types/emr';
import type { DrugScheduleClass, FormularyDrug, PharmacyDispense } from '../../types/pharmacy';
import { Button, Input, Modal, PrintPreview, Select, StatusChip } from '../../components/ui';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { PharmacyRxModal } from './PharmacyRxModal';
import { NarcoticRegisterPanel } from './NarcoticRegisterPanel';

type PharmTab = 'rx_queue' | 'counter_sale' | 'history' | 'formulary' | 'vendors' | 'narcotic';

export function PharmacyPage() {
  const { session, can } = useAuthStore();
  const [tab, setTab] = useState<PharmTab>('rx_queue');
  const [tick, setTick] = useState(0);
  const [rxToDispense, setRxToDispense] = useState<Prescription | null>(null);
  const [returnDisp, setReturnDisp] = useState<PharmacyDispense | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [returnQtys, setReturnQtys] = useState<Record<string, number>>({});

  const [printDisp, setPrintDisp] = useState<PharmacyDispense | null>(null);

  // Counter Sale State (multi-medicine capable)
  const [otcName, setOtcName] = useState('');
  const [otcLines, setOtcLines] = useState<{ formularyDrugId: string; qty: string }[]>([
    { formularyDrugId: '', qty: '10' },
  ]);

  // Add / Edit Formulary Drug Modal
  const [addDrugOpen, setAddDrugOpen] = useState(false);
  const [editingDrug, setEditingDrug] = useState<FormularyDrug | null>(null);
  const [drugCode, setDrugCode] = useState('');
  const [genericName, setGenericName] = useState('');
  const [brandName, setBrandName] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [scheduleClass, setScheduleClass] = useState<DrugScheduleClass>('H');
  const [gstPercent, setGstPercent] = useState('12');
  const [mrpRupees, setMrpRupees] = useState('120');
  const [unitsPerPack, setUnitsPerPack] = useState('10');

  // Receive Stock / Add Batch Modal
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [rcvDrugId, setRcvDrugId] = useState('');
  const [rcvBatch, setRcvBatch] = useState('');
  const [rcvExpiry, setRcvExpiry] = useState('2028-06-30');
  const [rcvQty, setRcvQty] = useState('100');
  const [rcvPurchaseRate, setRcvPurchaseRate] = useState('8');
  const [rcvMrp, setRcvMrp] = useState('12');
  const [rcvVendor, setRcvVendor] = useState('');
  const [rcvInvoice, setRcvInvoice] = useState('');

  // Vendor Modal
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [editingVendorId, setEditingVendorId] = useState<string | null>(null);
  const [vCode, setVCode] = useState('');
  const [vName, setVName] = useState('');
  const [vGstin, setVGstin] = useState('');
  const [vDrugLic, setVDrugLic] = useState('');
  const [vContact, setVContact] = useState('');
  const [vPhone, setVPhone] = useState('');
  const [vEmail, setVEmail] = useState('');
  const [vCity, setVCity] = useState('');
  const [vTerms, setVTerms] = useState('30');

  const refresh = () => setTick((t) => t + 1);

  const data = useMemo(() => {
    if (!session) return null;
    return {
      formulary: api.pharmacy.listFormulary(session),
      batches: api.pharmacy.listBatches(session, 'pharmacy'),
      alerts: api.pharmacy.getStockAlerts(session),
      signedRx: api.pharmacy.listSignedPrescriptions(session),
      dispenses: api.pharmacy.listDispenses(session),
      returns: api.pharmacy.listReturns(session),
      vendors: api.pharmacy.listPharmacyVendors(session),
      letterhead: api.pharmacy.getLetterhead(session),
      narcoticEntries: api.pharmacy.listNarcoticRegister(session),
      narcoticRecon: api.pharmacy.getNarcoticReconciliation(session),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, tick]);

  if (!session || !data) return null;

  const totalStockValuePaise = data.batches.reduce(
    (sum, b) => sum + b.qtyAvailable * b.mrpPaise,
    0
  );

  const handleCounterSale = (e: FormEvent) => {
    e.preventDefault();
    try {
      const resolvedLines = otcLines
        .map((ln) => ({
          formularyDrugId: ln.formularyDrugId || data.formulary[0]?.id || '',
          qty: Number(ln.qty) || 0,
        }))
        .filter((ln) => ln.formularyDrugId && ln.qty > 0);
      if (resolvedLines.length === 0) {
        toast.error('Select at least one medicine and quantity.');
        return;
      }
      const disp = api.pharmacy.counterSale(session, {
        patientName: otcName,
        lines: resolvedLines,
      });
      toast.success(`Counter sale ${disp.dispenseNumber} completed (${formatINR(disp.totalPaise)}).`);
      setOtcName('');
      setOtcLines([{ formularyDrugId: data.formulary[0]?.id ?? '', qty: '10' }]);
      setPrintDisp(disp);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Counter sale blocked');
    }
  };

  const handleReturnSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!returnDisp) return;
    try {
      const ret = api.pharmacy.processReturn(session, {
        dispenseId: returnDisp.id,
        reason: returnReason,
        items: returnDisp.items.map((it) => ({
          batchId: it.batchId,
          drugId: it.drugId,
          qtyReturned: returnQtys[it.batchId] ?? it.dispensedQty,
        })),
      });
      toast.success(`Processed return ${ret.returnNumber} (${formatINR(ret.totalRefundPaise)}).`);
      setReturnDisp(null);
      setReturnReason('');
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Return failed');
    }
  };

  const handleAddDrug = (e: FormEvent) => {
    e.preventDefault();
    try {
      if (editingDrug) {
        api.pharmacy.updateFormularyDrug(session, editingDrug.id, {
          code: drugCode.toUpperCase(),
          genericName,
          brandName,
          manufacturer: manufacturer || editingDrug.manufacturer,
          scheduleClass,
          gstPercent: Number(gstPercent) || 12,
          mrpPaise: Math.round((Number(mrpRupees) || 0) * 100),
          unitsPerPack: Math.max(1, Number(unitsPerPack) || 1),
          packUnit: `Strip of ${unitsPerPack}`,
        });
        toast.success(`Updated ${brandName}.`);
      } else {
        api.pharmacy.saveFormularyDrug(session, {
          code: drugCode.toUpperCase(),
          genericName,
          brandName,
          manufacturer: manufacturer || 'Cipla Ltd',
          drugClass: 'General',
          allergyGroup: genericName.trim().toLowerCase() || 'general',
          scheduleClass,
          gstPercent: Number(gstPercent) || 12,
          mrpPaise: Math.round((Number(mrpRupees) || 0) * 100),
          packUnit: `Strip of ${unitsPerPack}`,
          dispenseUnit: 'Tablet',
          unitsPerPack: Math.max(1, Number(unitsPerPack) || 1),
          reorderLevelUnits: 50,
          allowGenericSubstitution: scheduleClass !== 'X_Narcotic',
          isActive: true,
        });
        toast.success('Added drug to hospital formulary.');
      }
      setAddDrugOpen(false);
      setEditingDrug(null);
      setDrugCode('');
      setGenericName('');
      setBrandName('');
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save formulary drug');
    }
  };

  const handleReceiveStock = (e: FormEvent) => {
    e.preventDefault();
    const drugId = rcvDrugId || data.formulary[0]?.id;
    if (!drugId) return;
    try {
      const b = api.pharmacy.receivePharmacyStock(session, {
        drugId,
        batchNumber: rcvBatch,
        expiryDate: rcvExpiry,
        qtyAdded: Number(rcvQty) || 0,
        purchaseRatePaise: Math.round((Number(rcvPurchaseRate) || 0) * 100),
        mrpPaise: Math.round((Number(rcvMrp) || 0) * 100),
        vendorName: rcvVendor,
        invoiceNumber: rcvInvoice,
      });
      toast.success(`Received +${rcvQty} units into Batch ${b.batchNumber}.`);
      setReceiveOpen(false);
      setRcvBatch('');
      setRcvInvoice('');
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Stock receipt failed');
    }
  };

  const handleSaveVendor = (e: FormEvent) => {
    e.preventDefault();
    try {
      api.pharmacy.savePharmacyVendor(session, {
        id: editingVendorId ?? undefined,
        code: vCode,
        name: vName,
        gstin: vGstin,
        drugLicenseNo: vDrugLic,
        contactPerson: vContact,
        phone: vPhone,
        email: vEmail,
        city: vCity,
        paymentTermsDays: Number(vTerms) || 30,
      });
      toast.success(editingVendorId ? `Updated vendor ${vName}.` : `Added vendor ${vName}.`);
      setVendorModalOpen(false);
      setEditingVendorId(null);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Vendor save failed');
    }
  };

  const handleExportStockCsv = () => {
    const header = ['Code', 'Medicine', 'Batch', 'Expiry', 'QtyAvailable', 'PurchaseINR', 'MrpINR', 'GST%'];
    const rows = data.batches.map((b) => [
      b.itemCode,
      `"${b.itemName.replace(/"/g, '""')}"`,
      b.batchNumber,
      b.expiryDate,
      b.qtyAvailable,
      (b.purchaseRatePaise / 100).toFixed(2),
      (b.mrpPaise / 100).toFixed(2),
      b.gstPercent,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `taqvion-pharmacy-stock-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success('Exported pharmacy stock CSV.');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Hospital Pharmacy, Vendors &amp; Stock Ledger</h1>
          <p className="text-xs text-slate-600">
            FEFO dispensing · Direct Stock/GRN Receipt · Vendors · Medicine-wise A4/A5/80mm Bills · Schedule H1/X Register
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" leftIcon={<Download className="h-4 w-4" />} onClick={handleExportStockCsv}>
            Stock CSV
          </Button>
          {can('pharmacy.create') && (
            <>
              <Button
                variant="outline"
                size="sm"
                leftIcon={<PackagePlus className="h-4 w-4" />}
                onClick={() => {
                  const first = data.formulary[0];
                  setRcvDrugId(first?.id ?? '');
                  if (first) setRcvMrp((first.unitMrpPaise / 100).toFixed(2));
                  setRcvVendor(data.vendors[0]?.name ?? '');
                  setReceiveOpen(true);
                }}
              >
                Add Stock / GRN
              </Button>
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={() => {
                  setEditingDrug(null);
                  setDrugCode('');
                  setGenericName('');
                  setBrandName('');
                  setManufacturer('');
                  setScheduleClass('H');
                  setGstPercent('12');
                  setMrpRupees('120');
                  setUnitsPerPack('10');
                  setAddDrugOpen(true);
                }}
              >
                Add Medicine
              </Button>
            </>
          )}
        </div>
      </div>

      {/* KPI & Alerts Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Signed Rx Ready</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-[#020B2D]">
            {data.signedRx.length}
          </div>
          <div className="text-[11px] text-slate-500">Drafts excluded</div>
        </div>
        <div className="rounded-xl border border-red-200 bg-red-50/60 p-3.5">
          <div className="text-[11px] text-red-800 font-semibold">Expiry &le; 30 Days</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-red-700">
            {data.alerts.expiring30.length}
          </div>
          <div className="text-[11px] text-red-700">
            {data.alerts.expired.length} expired blocked
          </div>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5">
          <div className="text-[11px] text-amber-900 font-semibold">Expiry 31–60 / 61–90d</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-amber-800">
            {data.alerts.expiring60.length} / {data.alerts.expiring90.length}
          </div>
          <div className="text-[11px] text-amber-800">FEFO auto-prioritised</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Reorder Alerts</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-[#020B2D]">
            {data.alerts.lowStock.length}
          </div>
          <div className="text-[11px] text-slate-500 truncate">
            {data.alerts.lowStock[0]?.drug.brandName ?? 'All above reorder level'}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Stock Value (MRP)</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-[#020B2D]">
            {formatINR(totalStockValuePaise)}
          </div>
          <div className="text-[11px] text-slate-500">
            {data.batches.length} batches · {data.vendors.length} vendors
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
        {(
          [
            ['rx_queue', `Signed Rx Queue (${data.signedRx.length})`],
            ['counter_sale', 'Counter Sale & Bill'],
            ['history', `Sales & Bills (${data.dispenses.length})`],
            ['formulary', `Inventory & Batches (${data.batches.length})`],
            ['vendors', `Vendors (${data.vendors.length})`],
            ['narcotic', 'H1 & Narcotic Register'],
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

      {tab === 'rx_queue' && (
        <div className="space-y-3">
          {data.signedRx.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              No signed prescriptions pending. Doctors must sign e-prescriptions before pharmacy dispensing.
            </div>
          ) : (
            data.signedRx.map((rx) => {
              const dispQtyMap = api.pharmacy.getDispensedQtyForPrescription(session, rx.id);
              const totalAlready = Object.values(dispQtyMap).reduce((s, n) => s + n, 0);
              return (
                <div
                  key={rx.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-start justify-between gap-4"
                >
                  <div className="space-y-1.5 flex-1 min-w-[260px]">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-bold text-[#020B2D]">{rx.rxNumber}</span>
                      <StatusChip tone="green" label="SIGNED" />
                      {totalAlready > 0 && (
                        <StatusChip tone="blue" label={`${totalAlready} units dispensed`} />
                      )}
                    </div>
                    <div className="text-sm font-bold text-[#020B2D]">
                      {rx.patientName}{' '}
                      <span className="font-mono text-xs font-normal text-slate-500">
                        ({rx.patientUhid})
                      </span>
                    </div>
                    <div className="text-xs text-slate-600">
                      Prescriber: {rx.doctorName} · Signed:{' '}
                      {rx.signedAt ? formatISTDateTime(rx.signedAt) : '—'}
                    </div>
                    <ul className="mt-2 space-y-1 text-xs text-slate-700">
                      {rx.items.map((it) => (
                        <li key={it.id} className="flex items-center gap-2">
                          <Pill className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                          <span>
                            <strong>{it.brandName}</strong> ({it.genericName} {it.dose}) · {it.frequency} ×{' '}
                            {it.durationDays}d
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {can('pharmacy.create') && (
                    <Button
                      variant="primary"
                      size="sm"
                      leftIcon={<PackageCheck className="h-4 w-4" />}
                      onClick={() => setRxToDispense(rx)}
                    >
                      Dispense (FEFO)
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'counter_sale' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 max-w-2xl space-y-4">
          <div className="flex items-start gap-2.5">
            <ShoppingBag className="h-5 w-5 text-[#020B2D] shrink-0" />
            <div>
              <h3 className="text-sm font-bold text-[#020B2D]">Walk-In Counter Sale</h3>
              <p className="text-xs text-slate-600">
                Uses strict FEFO batch picking. Schedule H1 &amp; Schedule X Narcotic medicines are blocked without a signed prescription.
              </p>
            </div>
          </div>

          <form onSubmit={handleCounterSale} className="space-y-3">
            <Input
              label="Customer / Walk-in Patient Name"
              required
              value={otcName}
              onChange={(e) => setOtcName(e.target.value)}
              placeholder="e.g., Sureshbhai Patel"
            />
            <div className="space-y-2">
              {otcLines.map((ln, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                  <div className="sm:col-span-8">
                    <Select
                      label={idx === 0 ? 'Medicine (Formulary)' : undefined}
                      value={ln.formularyDrugId || data.formulary[0]?.id || ''}
                      onChange={(e) =>
                        setOtcLines((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, formularyDrugId: e.target.value } : x))
                        )
                      }
                      options={data.formulary.map((d) => ({
                        value: d.id,
                        label: `${d.brandName} [${d.scheduleClass}] — ${formatINR(d.unitMrpPaise)}/${d.dispenseUnit}`,
                      }))}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <Input
                      label={idx === 0 ? 'Qty' : undefined}
                      type="number"
                      min={1}
                      required
                      value={ln.qty}
                      onChange={(e) =>
                        setOtcLines((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, qty: e.target.value } : x))
                        )
                      }
                    />
                  </div>
                  <div className="sm:col-span-1 flex justify-end pb-1">
                    {otcLines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setOtcLines((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-2 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        aria-label="Remove medicine line"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              <Button
                type="button"
                size="sm"
                variant="outline"
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                onClick={() =>
                  setOtcLines((prev) => [...prev, { formularyDrugId: data.formulary[0]?.id ?? '', qty: '10' }])
                }
              >
                Add Another Medicine
              </Button>
            </div>
            {can('pharmacy.create') && (
              <Button variant="primary" type="submit" leftIcon={<Printer className="h-4 w-4" />}>
                Complete Sale &amp; Print Bill
              </Button>
            )}
          </form>
        </div>
      )}

      {tab === 'history' && (
        <div className="space-y-3">
          {data.dispenses.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              No pharmacy dispenses recorded in this session yet.
            </div>
          ) : (
            data.dispenses.map((d) => (
              <div key={d.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono font-bold text-[#020B2D]">{d.dispenseNumber}</span>
                    <StatusChip
                      tone={d.status === 'returned' ? 'amber' : 'green'}
                      label={d.status.replace('_', ' ').toUpperCase()}
                    />
                    <span className="text-slate-600">
                      {d.patientName} {d.rxNumber ? `· Rx ${d.rxNumber}` : '· Counter Sale'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold tabular-nums text-[#020B2D]">
                      {formatINR(d.totalPaise)}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<Printer className="h-3.5 w-3.5" />}
                      onClick={() => setPrintDisp(d)}
                    >
                      Print Bill
                    </Button>
                    {d.status !== 'returned' && can('pharmacy.update') && (
                      <Button
                        size="sm"
                        variant="outline"
                        leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                        onClick={() => {
                          setReturnDisp(d);
                          const q: Record<string, number> = {};
                          d.items.forEach((it) => {
                            q[it.batchId] = it.dispensedQty;
                          });
                          setReturnQtys(q);
                        }}
                      >
                        Return
                      </Button>
                    )}
                  </div>
                </div>
                <div className="text-xs text-slate-600 font-mono">
                  {d.items
                    .map(
                      (it) =>
                        `${it.brandName} [${it.batchNumber}, exp ${it.expiryDate}] × ${it.dispensedQty}${
                          it.substitutedFromDrugName ? ` (Sub for ${it.substitutedFromDrugName})` : ''
                        }`
                    )
                    .join(' · ')}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'formulary' && (
        <div className="space-y-4">
          {data.alerts.lowStock.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex items-start gap-2.5 text-xs text-amber-950">
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <strong>Reorder Alerts:</strong>{' '}
                {data.alerts.lowStock
                  .map((x) => `${x.drug.brandName} (${x.qtyAvailable} / reorder ${x.drug.reorderLevelUnits})`)
                  .join(' · ')}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-3">Drug / Generic</th>
                  <th className="py-2.5 px-3">Schedule</th>
                  <th className="py-2.5 px-3">Pack Conversion &amp; GST</th>
                  <th className="py-2.5 px-3">Batch (FEFO Order)</th>
                  <th className="py-2.5 px-3">Expiry</th>
                  <th className="py-2.5 px-3 text-right">Purchase</th>
                  <th className="py-2.5 px-3 text-right">Unit MRP</th>
                  <th className="py-2.5 px-3 text-right">Avail Qty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.batches.map((b) => {
                  const drug = data.formulary.find((d) => d.id === b.drugId);
                  const daysLeft = Math.ceil((new Date(b.expiryDate).getTime() - Date.now()) / 86400000);
                  return (
                    <tr key={b.id}>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-[#020B2D]">{b.itemName}</div>
                        <div className="text-[11px] text-slate-500">
                          {drug?.genericName ?? b.itemCode}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        {drug && (
                          <StatusChip
                            tone={
                              drug.scheduleClass === 'X_Narcotic'
                                ? 'red'
                                : drug.scheduleClass === 'H1'
                                ? 'amber'
                                : 'neutral'
                            }
                            label={drug.scheduleClass}
                          />
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-slate-600">
                        {drug ? `1 ${drug.packUnit} = ${drug.unitsPerPack} ${drug.dispenseUnit}` : '—'} · GST{' '}
                        {b.gstPercent}%
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-[#020B2D]">
                        {b.batchNumber}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="font-mono">{b.expiryDate}</span>{' '}
                        {daysLeft <= 30 ? (
                          <StatusChip tone="red" label={`${daysLeft}d`} className="ml-1" />
                        ) : daysLeft <= 60 ? (
                          <StatusChip tone="amber" label={`${daysLeft}d`} className="ml-1" />
                        ) : daysLeft <= 90 ? (
                          <StatusChip tone="blue" label={`${daysLeft}d`} className="ml-1" />
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {formatINR(b.purchaseRatePaise)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {formatINR(b.mrpPaise)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-[#020B2D]">
                        <div className="inline-flex items-center gap-2">
                          <span>{b.qtyAvailable}</span>
                          {drug && can('pharmacy.update') && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingDrug(drug);
                                setDrugCode(drug.code);
                                setGenericName(drug.genericName);
                                setBrandName(drug.brandName);
                                setManufacturer(drug.manufacturer);
                                setScheduleClass(drug.scheduleClass);
                                setGstPercent(String(drug.gstPercent));
                                setMrpRupees(String(Math.round(drug.mrpPaise / 100)));
                                setUnitsPerPack(String(drug.unitsPerPack));
                                setAddDrugOpen(true);
                              }}
                              className="p-1 text-slate-500 hover:text-[#020B2D] cursor-pointer"
                              aria-label="Edit drug"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'vendors' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#020B2D]">Pharmacy Suppliers &amp; Vendors</h2>
            {can('pharmacy.create') && (
              <Button
                size="sm"
                variant="primary"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={() => {
                  setEditingVendorId(null);
                  setVCode('');
                  setVName('');
                  setVGstin('');
                  setVDrugLic('');
                  setVContact('');
                  setVPhone('');
                  setVEmail('');
                  setVCity('');
                  setVTerms('30');
                  setVendorModalOpen(true);
                }}
              >
                Add Vendor
              </Button>
            )}
          </div>
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-3">Code</th>
                  <th className="py-2.5 px-3">Vendor Name</th>
                  <th className="py-2.5 px-3">GSTIN / Drug Lic</th>
                  <th className="py-2.5 px-3">Contact</th>
                  <th className="py-2.5 px-3">Terms</th>
                  <th className="py-2.5 px-3 text-right">Edit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.vendors.map((v) => (
                  <tr key={v.id}>
                    <td className="py-2.5 px-3 font-mono font-semibold">{v.code}</td>
                    <td className="py-2.5 px-3 font-bold text-[#020B2D]">{v.name} <span className="text-[11px] font-normal text-slate-500">({v.city})</span></td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">{v.gstin} · {v.drugLicenseNo || '—'}</td>
                    <td className="py-2.5 px-3">{v.contactPerson} · {v.phone}</td>
                    <td className="py-2.5 px-3 tabular-nums">{v.paymentTermsDays} days</td>
                    <td className="py-2.5 px-3 text-right">
                      {can('pharmacy.update') && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditingVendorId(v.id);
                            setVCode(v.code);
                            setVName(v.name);
                            setVGstin(v.gstin);
                            setVDrugLic(v.drugLicenseNo);
                            setVContact(v.contactPerson);
                            setVPhone(v.phone);
                            setVEmail(v.email);
                            setVCity(v.city);
                            setVTerms(String(v.paymentTermsDays));
                            setVendorModalOpen(true);
                          }}
                        >
                          Edit
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'narcotic' && (
        <NarcoticRegisterPanel
          entries={data.narcoticEntries}
          reconciliation={data.narcoticRecon}
          onRefresh={refresh}
        />
      )}

      <PharmacyRxModal
        rx={rxToDispense}
        formulary={data.formulary}
        batches={data.batches}
        onClose={() => setRxToDispense(null)}
        onDone={refresh}
      />

      <Modal
        open={Boolean(returnDisp)}
        onClose={() => setReturnDisp(null)}
        title={`Pharmacy Return — ${returnDisp?.dispenseNumber ?? ''}`}
      >
        {returnDisp && (
          <form onSubmit={handleReturnSubmit} className="space-y-3">
            {returnDisp.items.map((it) => (
              <div key={it.batchId} className="flex items-center justify-between gap-3 text-xs border border-slate-200 rounded-lg p-2.5">
                <div>
                  <strong className="text-[#020B2D]">{it.brandName}</strong>
                  <div className="font-mono text-[11px] text-slate-500">
                    Batch {it.batchNumber} · Dispensed {it.dispensedQty}
                  </div>
                </div>
                <input
                  type="number"
                  min={0}
                  max={it.dispensedQty}
                  value={returnQtys[it.batchId] ?? 0}
                  onChange={(e) =>
                    setReturnQtys((p) => ({ ...p, [it.batchId]: Number(e.target.value) || 0 }))
                  }
                  className="hms-focus w-20 min-h-[36px] rounded border border-slate-300 px-2 text-right tabular-nums"
                />
              </div>
            ))}
            <Input
              label="Mandatory Return Reason (min 5 chars)"
              required
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              placeholder="Patient therapy changed on review"
            />
            <div className="flex justify-end gap-2">
              <Button variant="outline" type="button" onClick={() => setReturnDisp(null)}>
                Cancel
              </Button>
              <Button variant="primary" type="submit">
                Confirm Return &amp; Restock Batch
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        open={addDrugOpen}
        onClose={() => setAddDrugOpen(false)}
        title={editingDrug ? `Edit Medicine — ${editingDrug.code}` : 'Add Drug to Hospital Formulary'}
      >
        <form onSubmit={handleAddDrug} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Code" required value={drugCode} onChange={(e) => setDrugCode(e.target.value)} placeholder="PH-ATOR10" />
            <Input label="Generic Name" required value={genericName} onChange={(e) => setGenericName(e.target.value)} placeholder="Atorvastatin" />
            <Input label="Brand Name" required value={brandName} onChange={(e) => setBrandName(e.target.value)} placeholder="Atorva 10 (Zydus)" />
            <Input label="Manufacturer" value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} placeholder="Zydus Lifesciences" />
            <Select
              label="Schedule Class"
              value={scheduleClass}
              onChange={(e) => setScheduleClass(e.target.value as DrugScheduleClass)}
              options={[
                { value: 'OTC', label: 'OTC' },
                { value: 'H', label: 'Schedule H' },
                { value: 'H1', label: 'Schedule H1' },
                { value: 'X_Narcotic', label: 'Schedule X / Narcotic' },
              ]}
            />
            <Input label="GST %" type="number" value={gstPercent} onChange={(e) => setGstPercent(e.target.value)} />
            <Input label="Pack MRP (₹)" type="number" value={mrpRupees} onChange={(e) => setMrpRupees(e.target.value)} />
            <Input label="Units per Pack" type="number" value={unitsPerPack} onChange={(e) => setUnitsPerPack(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" type="button" onClick={() => setAddDrugOpen(false)}>Cancel</Button>
            <Button variant="primary" type="submit">{editingDrug ? 'Save Changes' : 'Save Formulary Drug'}</Button>
          </div>
        </form>
      </Modal>

      {/* Receive Stock / GRN Batch Modal */}
      <Modal
        open={receiveOpen}
        onClose={() => setReceiveOpen(false)}
        title="Add Stock / Receive Pharmacy Batch (GRN)"
        subtitle="Automatically updates the FEFO stock ledger and logs H1/X receipts in the Narcotic Register"
      >
        <form onSubmit={handleReceiveStock} className="space-y-3">
          <Select
            label="Medicine"
            value={rcvDrugId || data.formulary[0]?.id || ''}
            onChange={(e) => setRcvDrugId(e.target.value)}
            options={data.formulary.map((d) => ({ value: d.id, label: `${d.code} — ${d.brandName}` }))}
          />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Batch Number" required value={rcvBatch} onChange={(e) => setRcvBatch(e.target.value)} placeholder="BT-2026-A1" />
            <Input label="Expiry Date" type="date" required value={rcvExpiry} onChange={(e) => setRcvExpiry(e.target.value)} />
            <Input label="Quantity (Units)" type="number" min={1} required value={rcvQty} onChange={(e) => setRcvQty(e.target.value)} />
            <Input label="Supplier / Invoice #" value={rcvInvoice} onChange={(e) => setRcvInvoice(e.target.value)} placeholder="INV-PH-101" />
            <Input label="Purchase Rate / Unit (₹)" type="number" step="0.01" required value={rcvPurchaseRate} onChange={(e) => setRcvPurchaseRate(e.target.value)} />
            <Input label="MRP / Unit (₹)" type="number" step="0.01" required value={rcvMrp} onChange={(e) => setRcvMrp(e.target.value)} />
          </div>
          <Select
            label="Vendor / Supplier"
            value={rcvVendor}
            onChange={(e) => setRcvVendor(e.target.value)}
            placeholderOption="Direct Receipt"
            options={data.vendors.map((v) => ({ value: v.name, label: `${v.name} (${v.gstin})` }))}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" type="button" onClick={() => setReceiveOpen(false)}>Cancel</Button>
            <Button variant="primary" type="submit">Receive Stock into Pharmacy</Button>
          </div>
        </form>
      </Modal>

      {/* Add / Edit Vendor Modal */}
      <Modal
        open={vendorModalOpen}
        onClose={() => setVendorModalOpen(false)}
        title={editingVendorId ? 'Edit Pharmacy Vendor' : 'Add Pharmacy Vendor / Supplier'}
      >
        <form onSubmit={handleSaveVendor} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Vendor Code" required value={vCode} onChange={(e) => setVCode(e.target.value)} placeholder="VND-MED01" />
            <Input label="Company Name" required value={vName} onChange={(e) => setVName(e.target.value)} placeholder="Sunrise Pharma Distributors" />
            <Input label="GSTIN" required value={vGstin} onChange={(e) => setVGstin(e.target.value)} placeholder="24ABCDE1234F1Z5" />
            <Input label="Drug Licence No." value={vDrugLic} onChange={(e) => setVDrugLic(e.target.value)} placeholder="GJ-20B-12345" />
            <Input label="Contact Person" value={vContact} onChange={(e) => setVContact(e.target.value)} />
            <Input label="Mobile / Phone" value={vPhone} onChange={(e) => setVPhone(e.target.value)} />
            <Input label="Email" type="email" value={vEmail} onChange={(e) => setVEmail(e.target.value)} />
            <Input label="City" value={vCity} onChange={(e) => setVCity(e.target.value)} />
            <Input label="Payment Terms (days)" type="number" value={vTerms} onChange={(e) => setVTerms(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" type="button" onClick={() => setVendorModalOpen(false)}>Cancel</Button>
            <Button variant="primary" type="submit">Save Vendor</Button>
          </div>
        </form>
      </Modal>

      {/* Isolated Medicine-wise Pharmacy Bill Print Modal (A4 / A5 / 80mm Thermal) */}
      <PrintPreview
        open={Boolean(printDisp)}
        onClose={() => setPrintDisp(null)}
        title={printDisp ? `Pharmacy Bill ${printDisp.dispenseNumber}` : 'Pharmacy Bill'}
        letterhead={data.letterhead}
        defaultPaperSize="a5"
      >
        {printDisp && (
          <div className="space-y-3 text-xs">
            <div className="flex justify-between border-b border-slate-300 pb-2">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">PHARMACY TAX INVOICE</h2>
                <div className="font-mono font-bold">{printDisp.dispenseNumber}</div>
              </div>
              <div className="text-right text-[11px] text-slate-600">
                <div>{formatISTDateTime(printDisp.createdAt)}</div>
                <div>{printDisp.saleType === 'prescription' ? `Rx: ${printDisp.rxNumber}` : 'Counter Sale'}</div>
              </div>
            </div>
            <div className="flex justify-between text-[11px]">
              <div><strong>Patient:</strong> {printDisp.patientName} {printDisp.patientUhid ? `(${printDisp.patientUhid})` : ''}</div>
              {printDisp.prescriberName && <div><strong>Doctor:</strong> {printDisp.prescriberName}</div>}
            </div>
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-slate-300 bg-slate-100 text-left text-[10px]">
                  <th className="py-1.5 px-1.5">Medicine</th>
                  <th className="py-1.5 px-1.5">Batch/Exp</th>
                  <th className="py-1.5 px-1.5 text-right">Qty</th>
                  <th className="py-1.5 px-1.5 text-right">Rate</th>
                  <th className="py-1.5 px-1.5 text-right">GST%</th>
                  <th className="py-1.5 px-1.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {printDisp.items.map((it, idx) => (
                  <tr key={idx}>
                    <td className="py-1.5 px-1.5 font-medium">{it.brandName}</td>
                    <td className="py-1.5 px-1.5 font-mono text-[10px]">{it.batchNumber} / {it.expiryDate}</td>
                    <td className="py-1.5 px-1.5 text-right tabular-nums">{it.dispensedQty}</td>
                    <td className="py-1.5 px-1.5 text-right tabular-nums">{formatINR(it.unitPricePaise)}</td>
                    <td className="py-1.5 px-1.5 text-right tabular-nums">{it.gstPercent}%</td>
                    <td className="py-1.5 px-1.5 text-right font-semibold tabular-nums">{formatINR(it.lineTotalPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex justify-end border-t border-slate-300 pt-2">
              <div className="w-48 space-y-1">
                <div className="flex justify-between"><span>Subtotal:</span><span className="tabular-nums">{formatINR(printDisp.subtotalPaise)}</span></div>
                <div className="flex justify-between"><span>GST:</span><span className="tabular-nums">{formatINR(printDisp.gstPaise)}</span></div>
                <div className="flex justify-between font-bold text-sm border-t border-slate-200 pt-1">
                  <span>Net Total:</span><span className="tabular-nums">{formatINR(printDisp.totalPaise)}</span>
                </div>
              </div>
            </div>
            <div className="pt-4 text-right text-[11px] text-slate-600">
              Authorised Pharmacist: <strong>{session.userName}</strong>
            </div>
          </div>
        )}
      </PrintPreview>
    </div>
  );
}
