import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  PackageCheck,
  Pill,
  Plus,
  RotateCcw,
  ShoppingBag,
} from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { Prescription } from '../../types/emr';
import type { DrugScheduleClass, PharmacyDispense } from '../../types/pharmacy';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { PharmacyRxModal } from './PharmacyRxModal';
import { NarcoticRegisterPanel } from './NarcoticRegisterPanel';

type PharmTab = 'rx_queue' | 'counter_sale' | 'history' | 'formulary' | 'narcotic';

export function PharmacyPage() {
  const { session, can } = useAuthStore();
  const [tab, setTab] = useState<PharmTab>('rx_queue');
  const [tick, setTick] = useState(0);
  const [rxToDispense, setRxToDispense] = useState<Prescription | null>(null);
  const [returnDisp, setReturnDisp] = useState<PharmacyDispense | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [returnQtys, setReturnQtys] = useState<Record<string, number>>({});

  // Counter Sale State
  const [otcName, setOtcName] = useState('');
  const [otcDrugId, setOtcDrugId] = useState('');
  const [otcQty, setOtcQty] = useState('10');

  // Add Formulary Drug Modal
  const [addDrugOpen, setAddDrugOpen] = useState(false);
  const [drugCode, setDrugCode] = useState('');
  const [genericName, setGenericName] = useState('');
  const [brandName, setBrandName] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [scheduleClass, setScheduleClass] = useState<DrugScheduleClass>('H');
  const [gstPercent, setGstPercent] = useState('12');
  const [mrpRupees, setMrpRupees] = useState('120');
  const [unitsPerPack, setUnitsPerPack] = useState('10');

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
      narcoticEntries: api.pharmacy.listNarcoticRegister(session),
      narcoticRecon: api.pharmacy.getNarcoticReconciliation(session),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, tick]);

  if (!session || !data) return null;

  const selectedOtcId = otcDrugId || data.formulary[0]?.id || '';

  const handleCounterSale = (e: FormEvent) => {
    e.preventDefault();
    try {
      const disp = api.pharmacy.counterSale(session, {
        patientName: otcName,
        lines: [{ formularyDrugId: selectedOtcId, qty: Number(otcQty) || 1 }],
      });
      toast.success(`Counter sale ${disp.dispenseNumber} completed (${formatINR(disp.totalPaise)}).`);
      setOtcName('');
      setOtcQty('10');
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
      setAddDrugOpen(false);
      setDrugCode('');
      setGenericName('');
      setBrandName('');
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save formulary drug');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Hospital Pharmacy &amp; Narcotics</h1>
          <p className="text-xs text-slate-600">
            FEFO dispensing against signed prescriptions only, near-expiry alerts (90/60/30d), generic substitution, and Schedule H1/X register
          </p>
        </div>
        {can('pharmacy.create') && (
          <Button
            variant="outline"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => setAddDrugOpen(true)}
          >
            Add Formulary Drug
          </Button>
        )}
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
          <div className="text-[11px] text-slate-500">H1 / Narcotic Status</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-[#020B2D]">
            {data.narcoticRecon.every((r) => r.reconciled) ? '100%' : 'Check'}
          </div>
          <div className="text-[11px] text-slate-500">
            {data.narcoticEntries.filter((n) => n.checkerStatus === 'pending_verification').length} pending checker
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
        {(
          [
            ['rx_queue', `Signed Rx Queue (${data.signedRx.length})`],
            ['counter_sale', 'Counter Sale (OTC / H)'],
            ['history', `Dispenses & Returns (${data.dispenses.length})`],
            ['formulary', `Formulary & FEFO Batches (${data.batches.length})`],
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
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <Select
                  label="Medicine (Formulary)"
                  value={selectedOtcId}
                  onChange={(e) => setOtcDrugId(e.target.value)}
                  options={data.formulary.map((d) => ({
                    value: d.id,
                    label: `${d.brandName} [${d.scheduleClass}] — ${formatINR(d.unitMrpPaise)}/${d.dispenseUnit}`,
                  }))}
                />
              </div>
              <Input
                label="Quantity (Units)"
                type="number"
                min={1}
                required
                value={otcQty}
                onChange={(e) => setOtcQty(e.target.value)}
              />
            </div>
            {can('pharmacy.create') && (
              <Button variant="primary" type="submit">
                Complete Counter Sale (FEFO)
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
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-bold tabular-nums text-[#020B2D]">
                      {formatINR(d.totalPaise)}
                    </span>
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
                        Process Return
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
                        {b.qtyAvailable}
                      </td>
                    </tr>
                  );
                })}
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
        title="Add Drug to Hospital Formulary"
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
            <Button variant="primary" type="submit">Save Formulary Drug</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
