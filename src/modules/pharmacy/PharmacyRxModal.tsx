import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { Prescription } from '../../types/emr';
import type { FormularyDrug, StockBatch } from '../../types/pharmacy';
import { Button, Modal, StatusChip } from '../../components/ui';
import { formatINR } from '../../utils/format';

interface PharmacyRxModalProps {
  rx: Prescription | null;
  formulary: FormularyDrug[];
  batches: StockBatch[];
  onClose: () => void;
  onDone: () => void;
}

interface LineSelection {
  formularyDrugId: string;
  prescribedQty: number;
  qty: number;
  substitutedFromDrugName?: string;
}

function estimateQty(doseFreq: string, days: number): number {
  const f = doseFreq.toUpperCase();
  const perDay = f.includes('TDS') || f.includes('1-1-1') ? 3 : f.includes('BD') || f.includes('1-0-1') ? 2 : 1;
  return Math.max(1, perDay * Math.max(1, days));
}

export function PharmacyRxModal({
  rx,
  formulary,
  batches,
  onClose,
  onDone,
}: PharmacyRxModalProps) {
  const session = useAuthStore((s) => s.session);
  const [selections, setSelections] = useState<Record<string, LineSelection>>({});

  const dispensedMap = useMemo(() => {
    if (!session || !rx) return {};
    return api.pharmacy.getDispensedQtyForPrescription(session, rx.id);
  }, [session, rx]);

  useEffect(() => {
    if (!rx) return;
    const next: Record<string, LineSelection> = {};
    for (const item of rx.items) {
      const est = estimateQty(item.frequency, item.durationDays);
      const already = dispensedMap[item.genericName.toLowerCase()] ?? 0;
      const remaining = Math.max(0, est - already);

      const exact =
        formulary.find((d) => d.brandName.toLowerCase() === item.brandName.toLowerCase()) ??
        formulary.find((d) => d.genericName.toLowerCase() === item.genericName.toLowerCase());
      next[item.id] = {
        formularyDrugId: exact?.id ?? formulary[0]?.id ?? '',
        prescribedQty: est,
        qty: remaining,
        substitutedFromDrugName:
          exact && exact.brandName.toLowerCase() !== item.brandName.toLowerCase()
            ? item.brandName
            : undefined,
      };
    }
    setSelections(next);
  }, [rx, formulary, dispensedMap]);

  if (!rx || !session) return null;
  const today = new Date().toISOString().slice(0, 10);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const lines = Object.values(selections).filter((l) => l.qty > 0);
    if (lines.length === 0) {
      toast.error('Enter a positive dispense quantity for at least one item.');
      return;
    }
    const isPartial = lines.some((l) => l.qty < l.prescribedQty);
    try {
      const disp = api.pharmacy.dispenseFromPrescription(session, {
        prescriptionId: rx.id,
        lines,
        isPartial,
      });
      toast.success(
        `Dispensed ${disp.dispenseNumber} (${formatINR(disp.totalPaise)}). Charge posted.`
      );
      onDone();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Dispense failed');
    }
  };

  return (
    <Modal
      open={Boolean(rx)}
      onClose={onClose}
      title={`FEFO Dispense — ${rx.rxNumber}`}
      subtitle={`${rx.patientName} (${rx.patientUhid}) · Prescribed by ${rx.doctorName}`}
      maxWidthClass="max-w-3xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {rx.items.map((item) => {
          const sel = selections[item.id];
          if (!sel) return null;
          const chosenDrug = formulary.find((d) => d.id === sel.formularyDrugId);
          const already = dispensedMap[item.genericName.toLowerCase()] ?? 0;

          const matchingDrugs = formulary.filter(
            (d) =>
              d.genericName.toLowerCase() === item.genericName.toLowerCase() ||
              (chosenDrug?.substituteGroup && d.substituteGroup === chosenDrug.substituteGroup)
          );
          const dropdownDrugs = matchingDrugs.length > 0 ? matchingDrugs : formulary;

          const eligibleBatches = batches
            .filter(
              (b) =>
                b.location === 'pharmacy' &&
                b.drugId === sel.formularyDrugId &&
                b.qtyAvailable > 0 &&
                b.expiryDate > today
            )
            .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
          const totalAvail = eligibleBatches.reduce((s, b) => s + b.qtyAvailable, 0);

          // Preview FEFO allocation
          let rem = sel.qty;
          const fefoPreview: string[] = [];
          for (const b of eligibleBatches) {
            if (rem <= 0) break;
            const take = Math.min(rem, b.qtyAvailable);
            fefoPreview.push(`${b.batchNumber} (${take}u, exp ${b.expiryDate})`);
            rem -= take;
          }

          return (
            <div key={item.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-[#020B2D]">
                    Rx: {item.brandName} ({item.genericName} · {item.dose})
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {item.frequency} × {item.durationDays} days · Est. Qty:{' '}
                    <strong className="tabular-nums">{sel.prescribedQty}</strong> · Already Dispensed:{' '}
                    <strong className="tabular-nums">{already}</strong>
                  </div>
                </div>
                {chosenDrug && (
                  <StatusChip
                    tone={
                      chosenDrug.scheduleClass === 'X_Narcotic'
                        ? 'red'
                        : chosenDrug.scheduleClass === 'H1'
                        ? 'amber'
                        : 'blue'
                    }
                    label={`Sch ${chosenDrug.scheduleClass}`}
                  />
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                <div className="sm:col-span-6">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Formulary Brand / Generic Substitute
                  </label>
                  <select
                    value={sel.formularyDrugId}
                    onChange={(e) => {
                      const nextDrug = formulary.find((d) => d.id === e.target.value);
                      setSelections((prev) => ({
                        ...prev,
                        [item.id]: {
                          ...sel,
                          formularyDrugId: e.target.value,
                          substitutedFromDrugName:
                            nextDrug && nextDrug.brandName.toLowerCase() !== item.brandName.toLowerCase()
                              ? item.brandName
                              : undefined,
                        },
                      }));
                    }}
                    className="hms-focus w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                  >
                    {dropdownDrugs.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.brandName} ({formatINR(d.unitMrpPaise)}/{d.dispenseUnit})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Qty to Dispense (Avail: {totalAvail})
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={totalAvail}
                    value={sel.qty}
                    onChange={(e) =>
                      setSelections((prev) => ({
                        ...prev,
                        [item.id]: { ...sel, qty: Math.max(0, Number(e.target.value) || 0) },
                      }))
                    }
                    className="hms-focus w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs tabular-nums"
                  />
                </div>

                <div className="sm:col-span-3 text-right text-xs">
                  <div className="text-[11px] text-slate-500">Line Est. (incl. GST)</div>
                  <div className="font-bold tabular-nums text-[#020B2D]">
                    {chosenDrug ? formatINR(sel.qty * chosenDrug.unitMrpPaise) : '—'}
                  </div>
                </div>
              </div>

              <div className="text-[11px] font-mono text-slate-600">
                {sel.qty > 0 ? (
                  totalAvail < sel.qty ? (
                    <span className="text-red-700 font-semibold">
                      Insufficient non-expired stock ({totalAvail} available). Negative stock blocked.
                    </span>
                  ) : (
                    <span>FEFO Batches: {fefoPreview.join(' + ')}</span>
                  )
                ) : (
                  <span>Skipped (0 units selected)</span>
                )}
              </div>
            </div>
          );
        })}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit">
            Confirm FEFO Dispense &amp; Post Charge
          </Button>
        </div>
      </form>
    </Modal>
  );
}
