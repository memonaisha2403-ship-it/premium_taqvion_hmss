import { useMemo, useState } from 'react';
import { GitMerge, Plus, ShieldAlert, Siren } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { ErDisposition, ErEncounter, ErTriageLevel } from '../../types/erIcuOtRad';
import type { Sex } from '../../types/patient';
import { formatISTDateTime } from '../../utils/format';
import { Button, Input, Modal, Select, StatusChip, type StatusTone } from '../../components/ui';

const TRIAGE_LABELS: Record<ErTriageLevel, { label: string; tone: StatusTone }> = {
  1: { label: 'L1 · Resuscitation', tone: 'red' },
  2: { label: 'L2 · Emergent', tone: 'amber' },
  3: { label: 'L3 · Urgent', tone: 'blue' },
  4: { label: 'L4 · Less Urgent', tone: 'neutral' },
  5: { label: 'L5 · Non-Urgent', tone: 'green' },
};

export function ErWorkspacePage() {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);
  const [triageFilter, setTriageFilter] = useState('');
  const [showReg, setShowReg] = useState(false);

  // Rapid Registration state
  const [isUnknown, setIsUnknown] = useState(true);
  const [patId, setPatId] = useState('');
  const [dispName, setDispName] = useState('');
  const [sex, setSex] = useState<Sex>('M');
  const [estAge, setEstAge] = useState('35');
  const [mobile, setMobile] = useState('');
  const [triage, setTriage] = useState<ErTriageLevel>(2);
  const [bayCode, setBayCode] = useState('');
  const [docId, setDocId] = useState('');
  const [complaint, setComplaint] = useState('');
  const [bpSys, setBpSys] = useState('110');
  const [bpDia, setBpDia] = useState('72');
  const [hr, setHr] = useState('96');
  const [spo2, setSpo2] = useState('96');
  const [isMlc, setIsMlc] = useState(false);
  const [mlcNum, setMlcNum] = useState('');
  const [police, setPolice] = useState('');
  const [broughtBy, setBroughtBy] = useState('108 Ambulance');

  // Action modals
  const [mergeTarget, setMergeTarget] = useState<ErEncounter | null>(null);
  const [mergePatientId, setMergePatientId] = useState('');
  const [orderTarget, setOrderTarget] = useState<ErEncounter | null>(null);
  const [quickOrderName, setQuickOrderName] = useState('');
  const [dispTarget, setDispTarget] = useState<ErEncounter | null>(null);
  const [dispType, setDispType] = useState<ErDisposition>('admit');
  const [dispNote, setDispNote] = useState('');

  const data = useMemo(() => {
    if (!session) return null;
    const board = api.er.getBoard(session);
    const patients = can('patients.view') ? api.patients.search(session, '') : [];
    const roster = api.ipd.listStaffRoster(session);
    const doctors = roster.filter((u) => u.roleCodes.some((c) => c === 'doctor' || c === 'resident'));
    return { board, patients, doctors };
  }, [session, tick, can]);

  if (!session || !data) return null;
  const refresh = () => setTick((t) => t + 1);

  const freeBays = data.board.bays.filter((b) => !b.occupant).map((b) => b.bayCode);
  const activeCount = data.board.encounters.filter((e) => e.status !== 'disposed').length;
  const l1l2Count = data.board.encounters.filter((e) => e.status !== 'disposed' && e.triageLevel <= 2).length;
  const unknownCount = data.board.encounters.filter((e) => e.isUnknownPatient).length;

  const visibleEncounters = data.board.encounters.filter((e) =>
    triageFilter ? String(e.triageLevel) === triageFilter : true
  );

  const handleRapidReg = (e: React.FormEvent) => {
    e.preventDefault();
    const chosenBay = bayCode || freeBays[0];
    if (!chosenBay) {
      toast.error('All ER bays are currently occupied.');
      return;
    }
    try {
      const enc = api.er.rapidRegister(session, {
        isUnknownPatient: isUnknown,
        patientId: !isUnknown ? patId || data.patients[0]?.id : undefined,
        displayName: isUnknown ? dispName : undefined,
        sex,
        estimatedAge: Number(estAge) || 35,
        mobile,
        triageLevel: triage,
        chiefComplaint: complaint,
        bayCode: chosenBay,
        attendingDoctorId: docId || data.doctors[0]?.id,
        bpSystolic: Number(bpSys) || undefined,
        bpDiastolic: Number(bpDia) || undefined,
        pulse: Number(hr) || undefined,
        spo2: Number(spo2) || undefined,
        isMlc,
        mlcNumber: isMlc ? mlcNum : undefined,
        policeStation: isMlc ? police : undefined,
        broughtBy,
      });
      toast.success(`Registered ${enc.erNumber} in ${enc.bayCode} (${enc.patientName}).`);
      setShowReg(false);
      setComplaint('');
      setDispName('');
      setMlcNum('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleMergeUnknown = (e: React.FormEvent) => {
    e.preventDefault();
    if (!mergeTarget) return;
    const targetId = mergePatientId || data.patients.find((p) => p.id !== mergeTarget.patientId)?.id;
    if (!targetId) return;
    try {
      const updated = api.er.mergeUnknownPatient(session, mergeTarget.id, targetId);
      toast.success(`Merged ER encounter into verified UHID ${updated.patientUhid} (${updated.patientName}).`);
      setMergeTarget(null);
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleQuickOrder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!orderTarget) return;
    try {
      api.er.placeQuickOrder(session, orderTarget.id, quickOrderName);
      toast.success(`STAT order "${quickOrderName}" placed & charged.`);
      setOrderTarget(null);
      setQuickOrderName('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleDisposition = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispTarget) return;
    try {
      const res = api.er.recordDisposition(session, dispTarget.id, dispType, dispNote);
      toast.success(`ER ${res.erNumber} disposed (${dispType.toUpperCase()}); bay ${res.bayCode} released.`);
      setDispTarget(null);
      setDispNote('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Emergency &amp; Trauma (ER)</h1>
          <p className="text-xs text-slate-600">
            Rapid Unknown Registration · 5-Level Triage · Live Bay Board · MLC Documentation · STAT Orders &amp; Disposition
          </p>
        </div>
        {can('er.create') && (
          <Button
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => {
              setBayCode(freeBays[0] ?? '');
              setShowReg(true);
            }}
          >
            Rapid ER Arrival
          </Button>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Active ER Patients</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{activeCount}</div>
          <div className="text-[11px] text-slate-500">{freeBays.length} of {data.board.bays.length} bays free</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Level 1 &amp; 2 Critical</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-red-700">{l1l2Count}</div>
          <div className="text-[11px] text-slate-500">Resuscitation &amp; Emergent</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Unknown ER Patients</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-700">{unknownCount}</div>
          <div className="text-[11px] text-slate-500">Pending verified UHID merge</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">MLC Cases</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.board.encounters.filter((e) => e.isMlc).length}
          </div>
          <div className="text-[11px] text-slate-500">Police intimation logged</div>
        </div>
      </div>

      {/* Live ER Bay Board */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {data.board.bays.map(({ bayCode: code, occupant }) => (
          <div key={code} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-[#020B2D]">
                <Siren className="h-4 w-4 text-slate-500" />
                <span>{code}</span>
              </div>
              {occupant ? (
                <StatusChip tone={TRIAGE_LABELS[occupant.triageLevel].tone} label={TRIAGE_LABELS[occupant.triageLevel].label} />
              ) : (
                <StatusChip tone="green" label="READY" />
              )}
            </div>

            {occupant ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1.5">
                <div className="font-bold text-[#020B2D]">
                  {occupant.patientName} ({occupant.patientUhid})
                </div>
                <div className="text-[11px] text-slate-600">
                  {occupant.erNumber} · {occupant.chiefComplaint}
                </div>
                <div className="text-[11px] tabular-nums text-slate-600">
                  BP {occupant.bpSystolic ?? '—'}/{occupant.bpDiastolic ?? '—'} · HR {occupant.pulse ?? '—'} · SpO2 {occupant.spo2 ?? '—'}%
                </div>
                {occupant.isMlc && (
                  <div className="text-[11px] font-semibold text-red-700 flex items-center gap-1">
                    <ShieldAlert className="h-3.5 w-3.5" /> MLC {occupant.mlcNumber} ({occupant.policeStation || 'Police informed'})
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {can('er.update') && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setOrderTarget(occupant)}>
                        STAT Order ({occupant.quickOrders.length})
                      </Button>
                      {occupant.isUnknownPatient && (
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<GitMerge className="h-3 w-3" />}
                          onClick={() => {
                            setMergeTarget(occupant);
                            setMergePatientId(data.patients.find((p) => p.id !== occupant.patientId)?.id ?? '');
                          }}
                        >
                          Merge UHID
                        </Button>
                      )}
                      <Button size="sm" variant="primary" onClick={() => setDispTarget(occupant)}>
                        Disposition
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="text-xs text-slate-500 py-2">Bay clean &amp; available for immediate triage.</div>
            )}
          </div>
        ))}
      </div>

      {/* ER Register / Triage Queue */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-[#020B2D]">ER Encounter Log ({visibleEncounters.length})</h2>
          <div className="w-48">
            <Select
              value={triageFilter}
              onChange={(e) => setTriageFilter(e.target.value)}
              placeholderOption="All Triage Levels"
              options={[
                { value: '1', label: 'L1 · Resuscitation' },
                { value: '2', label: 'L2 · Emergent' },
                { value: '3', label: 'L3 · Urgent' },
                { value: '4', label: 'L4 · Less Urgent' },
                { value: '5', label: 'L5 · Non-Urgent' },
              ]}
            />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-[11px] text-slate-500">
              <tr>
                <th className="py-2 pr-3">ER # &amp; Patient</th>
                <th className="py-2 pr-3">Triage &amp; Bay</th>
                <th className="py-2 pr-3">Chief Complaint &amp; Orders</th>
                <th className="py-2 pr-3">Arrived</th>
                <th className="py-2 text-right">Status / Disposition</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleEncounters.map((enc) => (
                <tr key={enc.id}>
                  <td className="py-2.5 pr-3">
                    <div className="font-bold text-[#020B2D]">{enc.patientName}</div>
                    <div className="text-[11px] font-mono text-slate-500">{enc.erNumber} · {enc.patientUhid}</div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <StatusChip tone={TRIAGE_LABELS[enc.triageLevel].tone} label={TRIAGE_LABELS[enc.triageLevel].label} />
                    <div className="text-[11px] text-slate-600 mt-0.5">{enc.bayCode}</div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <div className="text-slate-800">{enc.chiefComplaint}</div>
                    {enc.quickOrders.length > 0 && (
                      <div className="text-[11px] text-slate-500">Orders: {enc.quickOrders.map((o) => o.name).join(', ')}</div>
                    )}
                  </td>
                  <td className="py-2.5 pr-3 text-[11px] text-slate-500">{formatISTDateTime(enc.arrivedAt)}</td>
                  <td className="py-2.5 text-right">
                    {enc.status === 'disposed' ? (
                      <StatusChip tone="green" label={`DISPOSED: ${(enc.disposition ?? '').toUpperCase()}`} />
                    ) : (
                      <StatusChip tone="blue" label={enc.status.toUpperCase()} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Rapid Registration Modal */}
      <Modal
        open={showReg}
        onClose={() => setShowReg(false)}
        title="Rapid ER Registration & Triage"
        subtitle="Supports immediate Unknown/Unidentified trauma intake with later UHID merge"
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleRapidReg} className="space-y-3">
          <label className="inline-flex items-center gap-2 text-xs font-bold text-[#020B2D] cursor-pointer">
            <input type="checkbox" checked={isUnknown} onChange={(e) => setIsUnknown(e.target.checked)} />
            Unknown / Unidentified Patient (Generate Temp ER UHID, Merge Later)
          </label>

          {isUnknown ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <Input label="Temporary Label" value={dispName} onChange={(e) => setDispName(e.target.value)} placeholder="Unknown Male ~35y" />
              <Select label="Sex" value={sex} onChange={(e) => setSex(e.target.value as Sex)} options={[{ value: 'M', label: 'Male' }, { value: 'F', label: 'Female' }, { value: 'O', label: 'Other' }]} />
              <Input label="Est. Age (Yrs)" type="number" value={estAge} onChange={(e) => setEstAge(e.target.value)} />
            </div>
          ) : (
            <Select
              label="Select Registered Patient"
              value={patId || data.patients[0]?.id || ''}
              onChange={(e) => setPatId(e.target.value)}
              options={data.patients.map((p) => ({ value: p.id, label: `${p.fullName} · ${p.uhid}` }))}
            />
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Select
              label="5-Level Triage"
              value={String(triage)}
              onChange={(e) => setTriage(Number(e.target.value) as ErTriageLevel)}
              options={[
                { value: '1', label: 'Level 1 — Resuscitation' },
                { value: '2', label: 'Level 2 — Emergent' },
                { value: '3', label: 'Level 3 — Urgent' },
                { value: '4', label: 'Level 4 — Less Urgent' },
                { value: '5', label: 'Level 5 — Non-Urgent' },
              ]}
            />
            <Select
              label="Assign Free Bay"
              value={bayCode || freeBays[0] || ''}
              onChange={(e) => setBayCode(e.target.value)}
              options={freeBays.map((b) => ({ value: b, label: b }))}
            />
            <Select
              label="ER Doctor"
              value={docId || data.doctors[0]?.id || ''}
              onChange={(e) => setDocId(e.target.value)}
              options={data.doctors.map((d) => ({ value: d.id, label: d.fullName }))}
            />
          </div>

          <Input label="Chief Complaint & Mechanism" required value={complaint} onChange={(e) => setComplaint(e.target.value)} placeholder="e.g., Fall from height / Acute chest pain" />

          <div className="grid grid-cols-4 gap-2">
            <Input label="SBP" type="number" value={bpSys} onChange={(e) => setBpSys(e.target.value)} />
            <Input label="DBP" type="number" value={bpDia} onChange={(e) => setBpDia(e.target.value)} />
            <Input label="Pulse" type="number" value={hr} onChange={(e) => setHr(e.target.value)} />
            <Input label="SpO2 %" type="number" value={spo2} onChange={(e) => setSpo2(e.target.value)} />
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
              <Input label="Brought By" value={broughtBy} onChange={(e) => setBroughtBy(e.target.value)} />
              <label className="inline-flex items-center gap-2 text-xs font-bold text-red-700 pt-4 cursor-pointer">
                <input type="checkbox" checked={isMlc} onChange={(e) => setIsMlc(e.target.checked)} />
                Medico-Legal Case (MLC)
              </label>
            </div>
            {isMlc && (
              <div className="grid grid-cols-2 gap-2">
                <Input label="MLC Number" required value={mlcNum} onChange={(e) => setMlcNum(e.target.value)} placeholder="MLC-AHM-2026-0430" />
                <Input label="Police Station" value={police} onChange={(e) => setPolice(e.target.value)} placeholder="Ellisbridge Police Station" />
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setShowReg(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={freeBays.length === 0}>Register &amp; Assign Bay</Button>
          </div>
        </form>
      </Modal>

      {/* Merge Unknown Patient Modal */}
      <Modal open={Boolean(mergeTarget)} onClose={() => setMergeTarget(null)} title="Merge Unknown ER Patient to Verified UHID">
        <form onSubmit={handleMergeUnknown} className="space-y-3">
          <p className="text-xs text-slate-600">
            Re-point ER encounter <strong>{mergeTarget?.erNumber}</strong> and its charges from temporary{' '}
            <strong>{mergeTarget?.patientUhid}</strong> to a verified patient record:
          </p>
          <Select
            label="Target Verified Patient"
            value={mergePatientId}
            onChange={(e) => setMergePatientId(e.target.value)}
            options={data.patients.filter((p) => p.id !== mergeTarget?.patientId).map((p) => ({ value: p.id, label: `${p.fullName} · ${p.uhid}` }))}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setMergeTarget(null)}>Cancel</Button>
            <Button type="submit" variant="primary">Confirm UHID Merge</Button>
          </div>
        </form>
      </Modal>

      {/* Quick Order Modal */}
      <Modal open={Boolean(orderTarget)} onClose={() => setOrderTarget(null)} title={`STAT ER Order · ${orderTarget?.erNumber ?? ''}`}>
        <form onSubmit={handleQuickOrder} className="space-y-3">
          <Input label="STAT Investigation / Procedure" required value={quickOrderName} onChange={(e) => setQuickOrderName(e.target.value)} placeholder="e.g., STAT 12-Lead ECG + ABG" />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setOrderTarget(null)}>Cancel</Button>
            <Button type="submit" variant="primary">Place STAT Order</Button>
          </div>
        </form>
      </Modal>

      {/* Disposition Modal */}
      <Modal open={Boolean(dispTarget)} onClose={() => setDispTarget(null)} title={`ER Disposition · ${dispTarget?.patientName ?? ''}`}>
        <form onSubmit={handleDisposition} className="space-y-3">
          <Select
            label="Disposition Outcome"
            value={dispType}
            onChange={(e) => setDispType(e.target.value as ErDisposition)}
            options={[
              { value: 'admit', label: 'Admit to IPD / ICU' },
              { value: 'ot', label: 'Shift Directly to Emergency OT' },
              { value: 'discharge', label: 'Discharge Home with Advice' },
              { value: 'refer', label: 'Refer to Higher / Specialist Centre' },
              { value: 'death', label: 'Expired / Mortality' },
            ]}
          />
          <Input label="Disposition Clinical Summary" required value={dispNote} onChange={(e) => setDispNote(e.target.value)} placeholder="Handed over to ICU team / Discharged stable" />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDispTarget(null)}>Cancel</Button>
            <Button type="submit" variant="primary">Complete Disposition &amp; Free Bay</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
