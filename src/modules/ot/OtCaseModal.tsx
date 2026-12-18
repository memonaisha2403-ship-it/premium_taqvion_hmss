import { useEffect, useState } from 'react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { OtBooking, OtBookingStatus, OtConsumableLine } from '../../types/erIcuOtRad';
import type { StockBatch } from '../../types/pharmacy';
import type { StoreItem } from '../../types/store';
import { formatINR, rupeesToPaise } from '../../utils/format';
import { Button, Input, Modal, Select, StatusChip, Textarea } from '../../components/ui';

interface OtCaseModalProps {
  open: boolean;
  booking: OtBooking | null;
  surgicalItems: StoreItem[];
  storeBatches: StockBatch[];
  onClose: () => void;
  onUpdated: () => void;
}

export function OtCaseModal({
  open,
  booking,
  surgicalItems,
  storeBatches,
  onClose,
  onUpdated,
}: OtCaseModalProps) {
  const { session, can } = useAuthStore();
  const [anaType, setAnaType] = useState<'GA' | 'Spinal' | 'Epidural' | 'Regional Block' | 'MAC / Sedation'>('GA');
  const [asaGrade, setAsaGrade] = useState<'I' | 'II' | 'III' | 'IV' | 'V'>('II');
  const [agentsUsed, setAgentsUsed] = useState('Propofol + Fentanyl + Sevoflurane');
  const [intraOpNotes, setIntraOpNotes] = useState('Haemodynamically stable throughout induction and maintenance.');
  const [opNote, setOpNote] = useState('');
  const [swabsInit, setSwabsInit] = useState('12');
  const [swabsFinal, setSwabsFinal] = useState('12');
  const [instrMatch, setInstrMatch] = useState(true);
  const [postOpOrders, setPostOpOrders] = useState('NPO x 6 hrs; IV Ceftriaxone 1g BD; Inj Paracetamol 1g IV TDS; check neurovascular status hourly');
  const [cancelReason, setCancelReason] = useState('');

  // Consumables & Implants draft lines
  const [lines, setLines] = useState<OtConsumableLine[]>([]);

  useEffect(() => {
    if (!booking) return;
    setAnaType(booking.anaesthesiaRecord?.anaesthesiaType ?? 'GA');
    setAsaGrade(booking.anaesthesiaRecord?.asaGrade ?? 'II');
    setAgentsUsed(booking.anaesthesiaRecord?.agentsUsed ?? 'Propofol + Fentanyl + Sevoflurane');
    setIntraOpNotes(booking.anaesthesiaRecord?.intraOpNotes ?? 'Haemodynamically stable throughout.');
    setOpNote(booking.operationNote ?? `${booking.procedureName} performed under aseptic precautions. Haemostasis secured.`);
    setSwabsInit(String(booking.swabInstrumentCount.swabsInitial));
    setSwabsFinal(String(booking.swabInstrumentCount.swabsFinal));
    setInstrMatch(booking.swabInstrumentCount.instrumentsMatched);
    if (booking.postOpOrders) setPostOpOrders(booking.postOpOrders);

    if (booking.consumablesUsed.length > 0) {
      setLines(booking.consumablesUsed);
    } else if (surgicalItems.length > 0) {
      const first = surgicalItems[0];
      const batch = storeBatches.find((b) => b.storeItemId === first.id);
      setLines([
        {
          storeItemId: first.id,
          itemName: first.name,
          quantity: 1,
          unitPricePaise: batch?.mrpPaise ?? 45000,
          isImplant: first.name.toLowerCase().includes('implant') || first.name.toLowerCase().includes('plate'),
          serialOrLotNumber: batch?.batchNumber ?? '',
        },
      ]);
    }
  }, [booking?.id]);

  if (!session || !open || !booking) return null;

  const handleCheck = (patch: Parameters<typeof api.ot.updateChecklists>[2]) => {
    try {
      api.ot.updateChecklists(session, booking.id, patch);
      toast.success('OT safety checklist updated.');
      onUpdated();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleTransition = (next: OtBookingStatus) => {
    try {
      api.ot.transitionStatus(session, booking.id, next, next === 'cancelled' || next === 'postponed' ? cancelReason : undefined);
      toast.success(`OT case ${booking.otNumber} moved to "${next.replace('_', ' ')}".`);
      onUpdated();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleSaveRecord = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      api.ot.saveIntraOpRecord(session, booking.id, {
        anaesthesiaRecord: { anaesthesiaType: anaType, asaGrade, agentsUsed, intraOpNotes },
        operationNote: opNote,
        swabsInitial: Number(swabsInit) || 0,
        swabsFinal: Number(swabsFinal) || 0,
        instrumentsMatched: instrMatch,
        postOpOrders,
      });
      toast.success('Anaesthesia, op note, swab counts & post-op orders saved.');
      onUpdated();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handlePostConsumables = () => {
    try {
      api.ot.postImplantAndConsumables(session, booking.id, lines);
      toast.success('OT implants & consumables deducted from store stock and billed once.');
      onUpdated();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${booking.otNumber} · ${booking.procedureName}`}
      subtitle={`${booking.patientName} (${booking.patientUhid}) · ${booking.otRoomName} · ${booking.scheduledDate} ${booking.startTime}–${booking.endTime} · Surgeon: ${booking.surgeonName} · Anaesth: ${booking.anaesthetistName}`}
      maxWidthClass="max-w-5xl"
    >
      <div className="space-y-4">
        {/* Status & Stage Transitions */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StatusChip tone={booking.status === 'completed' ? 'green' : booking.status === 'in_theatre' ? 'red' : 'blue'} label={booking.status.replace('_', ' ').toUpperCase()} />
            {booking.isEmergency && <StatusChip tone="red" label="EMERGENCY INSERTION" />}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {booking.status === 'requested' && can('ot.approve') && (
              <Button size="sm" variant="primary" onClick={() => handleTransition('approved')}>Approve Slot</Button>
            )}
            {booking.status === 'approved' && (
              <Button size="sm" variant="primary" onClick={() => handleTransition('pre_op_ready')}>Mark Pre-Op Ready</Button>
            )}
            {booking.status === 'pre_op_ready' && (
              <Button size="sm" variant="primary" onClick={() => handleTransition('in_theatre')}>Move In Theatre (WHO Gate)</Button>
            )}
            {booking.status === 'in_theatre' && (
              <Button size="sm" variant="primary" onClick={() => handleTransition('recovery')}>Move to Recovery</Button>
            )}
            {(booking.status === 'recovery' || booking.status === 'in_theatre') && (
              <Button size="sm" variant="primary" onClick={() => handleTransition('completed')}>Complete Case</Button>
            )}
          </div>
        </div>

        {/* Pre-Op & WHO Surgical Safety Checklist */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-lg border border-slate-200 p-3 space-y-2 text-xs">
            <div className="font-bold text-[#020B2D]">Pre-Op Verification &amp; Consent</div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={booking.consentVerified} onChange={(e) => handleCheck({ consentVerified: e.target.checked })} />
              Informed Surgical &amp; Anaesthesia Consent Verified
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={booking.preOpChecklist.fastingConfirmed} onChange={(e) => handleCheck({ preOpChecklist: { fastingConfirmed: e.target.checked } })} />
              NPO / Fasting Status Confirmed
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={booking.preOpChecklist.siteMarked} onChange={(e) => handleCheck({ preOpChecklist: { siteMarked: e.target.checked } })} />
              Surgical Site Marked &amp; Laterality Verified
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={booking.preOpChecklist.investigationsReviewed} onChange={(e) => handleCheck({ preOpChecklist: { investigationsReviewed: e.target.checked } })} />
              Pre-op Labs, ECG &amp; Imaging Reviewed
            </label>
          </div>

          <div className="rounded-lg border border-slate-200 p-3 space-y-2 text-xs">
            <div className="font-bold text-[#020B2D]">WHO Surgical Safety Checklist (3-Phase Gate)</div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={booking.whoChecklist.signInDone} onChange={(e) => handleCheck({ signInDone: e.target.checked })} />
              <span><strong>Sign-In</strong> (Before induction: identity, site, pulse ox, allergy check)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={booking.whoChecklist.timeOutDone} onChange={(e) => handleCheck({ timeOutDone: e.target.checked })} />
              <span><strong>Time-Out</strong> (Mandatory before &quot;In Theatre&quot;: team intro, antibiotic prophylaxis)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={booking.whoChecklist.signOutDone} onChange={(e) => handleCheck({ signOutDone: e.target.checked })} />
              <span><strong>Sign-Out</strong> (Mandatory before &quot;Completed&quot;: swab/instrument counts &amp; specimen check)</span>
            </label>
            {!booking.whoChecklist.timeOutDone && (
              <p className="text-[11px] font-semibold text-amber-800">
                Transition to &quot;In Theatre&quot; is strictly blocked until WHO Sign-In and Time-Out are checked.
              </p>
            )}
          </div>
        </div>

        {/* Anaesthesia, Operation Note, Swab/Instrument Count & Post-Op Orders */}
        <form onSubmit={handleSaveRecord} className="rounded-lg border border-slate-200 p-3 space-y-2.5">
          <div className="text-xs font-bold text-[#020B2D]">Anaesthesia Record, Operation Note &amp; Counts</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Select
              label="Anaesthesia"
              value={anaType}
              onChange={(e) => setAnaType(e.target.value as typeof anaType)}
              options={[
                { value: 'GA', label: 'General (GA)' },
                { value: 'Spinal', label: 'Spinal' },
                { value: 'Epidural', label: 'Epidural' },
                { value: 'Regional Block', label: 'Regional Block' },
                { value: 'MAC / Sedation', label: 'MAC / Sedation' },
              ]}
            />
            <Select
              label="ASA Grade"
              value={asaGrade}
              onChange={(e) => setAsaGrade(e.target.value as typeof asaGrade)}
              options={['I', 'II', 'III', 'IV', 'V'].map((g) => ({ value: g, label: `ASA ${g}` }))}
            />
            <Input label="Initial Swabs" type="number" min={0} value={swabsInit} onChange={(e) => setSwabsInit(e.target.value)} />
            <Input label="Final Swabs" type="number" min={0} value={swabsFinal} onChange={(e) => setSwabsFinal(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Input label="Induction / Maintenance Agents" value={agentsUsed} onChange={(e) => setAgentsUsed(e.target.value)} />
            <div className="flex items-end pb-2">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
                <input type="checkbox" checked={instrMatch} onChange={(e) => setInstrMatch(e.target.checked)} />
                All Surgical Instruments &amp; Needles Count Matched
              </label>
            </div>
          </div>
          <Textarea label="Operation Note" rows={2} value={opNote} onChange={(e) => setOpNote(e.target.value)} />
          <Input label="Post-Op Orders & Recovery Instructions" value={postOpOrders} onChange={(e) => setPostOpOrders(e.target.value)} />
          <Button type="submit" size="sm" variant="outline">Save Intra-Op &amp; Post-Op Record</Button>
        </form>

        {/* Implant & Consumables Single-Post to Stock + Billing */}
        <div className="rounded-lg border border-slate-200 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-[#020B2D]">Implants &amp; OT Consumables (Single-Post to Store Stock &amp; Billing)</div>
              <div className="text-[11px] text-slate-500">
                {booking.consumablesPosted
                  ? `Posted (${booking.consumablesChargeIds.length} charge line(s) generated — repeat posting blocked)`
                  : 'Select consumables/implants used in OT; posting deducts store stock FEFO and bills once.'}
              </div>
            </div>
            {!booking.consumablesPosted && (
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const first = surgicalItems[0];
                    if (!first) return;
                    const batch = storeBatches.find((b) => b.storeItemId === first.id);
                    setLines((prev) => [
                      ...prev,
                      {
                        storeItemId: first.id,
                        itemName: first.name,
                        quantity: 1,
                        unitPricePaise: batch?.mrpPaise ?? 45000,
                        isImplant: false,
                        serialOrLotNumber: batch?.batchNumber ?? '',
                      },
                    ]);
                  }}
                >
                  + Add Line
                </Button>
                <Button size="sm" variant="primary" onClick={handlePostConsumables}>
                  Deduct Stock &amp; Post Charges (Once)
                </Button>
              </div>
            )}
          </div>

          <div className="space-y-2">
            {lines.map((ln, idx) => (
              <div key={idx} className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-center text-xs">
                <div className="sm:col-span-2">
                  <Select
                    disabled={booking.consumablesPosted}
                    value={ln.storeItemId}
                    onChange={(e) => {
                      const si = surgicalItems.find((s) => s.id === e.target.value);
                      const batch = storeBatches.find((b) => b.storeItemId === e.target.value);
                      setLines((prev) =>
                        prev.map((row, i) =>
                          i === idx
                            ? {
                                ...row,
                                storeItemId: e.target.value,
                                itemName: si?.name ?? row.itemName,
                                unitPricePaise: batch?.mrpPaise ?? row.unitPricePaise,
                                serialOrLotNumber: batch?.batchNumber ?? '',
                                isImplant: (si?.name ?? '').toLowerCase().includes('implant') || (si?.name ?? '').toLowerCase().includes('plate'),
                              }
                            : row
                        )
                      );
                    }}
                    options={surgicalItems.map((s) => ({ value: s.id, label: s.name }))}
                  />
                </div>
                <Input
                  type="number"
                  min={1}
                  disabled={booking.consumablesPosted}
                  value={String(ln.quantity)}
                  onChange={(e) =>
                    setLines((prev) => prev.map((r, i) => (i === idx ? { ...r, quantity: Number(e.target.value) || 1 } : r)))
                  }
                />
                <Input
                  type="number"
                  min={0}
                  disabled={booking.consumablesPosted}
                  value={(ln.unitPricePaise / 100).toFixed(0)}
                  onChange={(e) =>
                    setLines((prev) => prev.map((r, i) => (i === idx ? { ...r, unitPricePaise: rupeesToPaise(Number(e.target.value) || 0) } : r)))
                  }
                />
                <div className="font-semibold tabular-nums text-[#020B2D]">
                  {formatINR(ln.unitPricePaise * ln.quantity)} · {ln.isImplant ? 'Implant' : 'Consumable'}
                </div>
              </div>
            ))}
          </div>
        </div>

        {(booking.status === 'requested' || booking.status === 'approved' || booking.status === 'pre_op_ready') && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
            <div className="flex-1 min-w-[200px]">
              <Input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Reason if cancelling or postponing OT..." />
            </div>
            <Button size="sm" variant="outline" onClick={() => handleTransition('postponed')}>Postpone</Button>
            <Button size="sm" variant="outline" onClick={() => handleTransition('cancelled')}>Cancel Case</Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
