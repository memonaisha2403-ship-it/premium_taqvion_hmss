import { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { AvpuLevel, IcuFlowsheetEntry, News2RiskLevel } from '../../types/erIcuOtRad';
import { calculateNews2 } from '../../utils/news2';
import { formatISTDateTime } from '../../utils/format';
import { Button, Input, Modal, Select, StatusChip, type StatusTone } from '../../components/ui';

const NEWS2_TONE: Record<News2RiskLevel, StatusTone> = {
  low: 'green',
  low_medium: 'amber',
  medium: 'amber',
  high: 'red',
};

function elapsedMinsLabel(iso: string, nowMs: number): string {
  const mins = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 60000));
  const hrs = Math.floor(mins / 60);
  return hrs > 0 ? `${hrs}h ${String(mins % 60).padStart(2, '0')}m` : `${mins}m`;
}

export function IcuDashboardPage() {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [selectedAdmId, setSelectedAdmId] = useState('');
  const [ackAlertId, setAckAlertId] = useState<string | null>(null);
  const [ackNote, setAckNote] = useState('');

  // Flowsheet & NEWS2 inputs
  const [rr, setRr] = useState('18');
  const [spo2, setSpo2] = useState('96');
  const [scale2, setScale2] = useState(false);
  const [onO2, setOnO2] = useState(false);
  const [tempC, setTempC] = useState('37.0');
  const [sbp, setSbp] = useState('120');
  const [hr, setHr] = useState('80');
  const [avpu, setAvpu] = useState<AvpuLevel>('A');
  const [ventMode, setVentMode] = useState<NonNullable<IcuFlowsheetEntry['ventMode']>>('None (Spontaneous)');
  const [fio2, setFio2] = useState('21');
  const [peep, setPeep] = useState('5');
  const [tidalVol, setTidalVol] = useState('450');
  const [infDrug, setInfDrug] = useState('');
  const [infRate, setInfRate] = useState('');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const board = useMemo(() => {
    if (!session) return null;
    return api.icu.getIcuBoard(session);
  }, [session, tick]);

  if (!session || !board) return null;
  const refresh = () => setTick((t) => t + 1);

  const activeAdmId = selectedAdmId || board.patientsBoard[0]?.admission.id || '';
  const selectedRow = board.patientsBoard.find((p) => p.admission.id === activeAdmId) ?? board.patientsBoard[0];

  const liveNews2 = calculateNews2({
    respirationRate: Number(rr) || 16,
    spo2: Number(spo2) || 96,
    isHypercapnicScale2: scale2,
    onSupplementalO2: onO2,
    tempCelsius: Number(tempC) || 37,
    systolicBp: Number(sbp) || 120,
    heartRate: Number(hr) || 80,
    consciousness: avpu,
  });

  const handleSaveFlowsheet = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAdmId) return;
    try {
      const { entry, triggeredAlert } = api.icu.recordFlowsheet(session, {
        admissionId: activeAdmId,
        news2Input: {
          respirationRate: Number(rr) || 16,
          spo2: Number(spo2) || 96,
          isHypercapnicScale2: scale2,
          onSupplementalO2: onO2,
          tempCelsius: Number(tempC) || 37,
          systolicBp: Number(sbp) || 120,
          heartRate: Number(hr) || 80,
          consciousness: avpu,
        },
        ventMode,
        fio2Percent: ventMode === 'None (Spontaneous)' ? undefined : Number(fio2) || 40,
        peepCmH2o: ventMode === 'None (Spontaneous)' ? undefined : Number(peep) || 5,
        tidalVolumeMl: ventMode === 'None (Spontaneous)' ? undefined : Number(tidalVol) || 450,
        infusionDrug: infDrug || undefined,
        infusionRateMlHr: infRate ? Number(infRate) : undefined,
        notes,
      });
      if (triggeredAlert) {
        toast.warning(`Flowsheet saved — NEWS2 Score ${entry.news2Result.totalScore} (${triggeredAlert.riskLevel.toUpperCase()}) ESCALATION TRIGGERED!`);
      } else {
        toast.success(`ICU flowsheet saved — NEWS2 Score ${entry.news2Result.totalScore} (Low Risk).`);
      }
      setNotes('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleAckAlert = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ackAlertId) return;
    try {
      api.icu.acknowledgeNews2Alert(session, ackAlertId, ackNote);
      toast.success('NEWS2 escalation alert acknowledged & response logged.');
      setAckAlertId(null);
      setAckNote('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">ICU Flowsheet &amp; NEWS2 Escalation</h1>
          <p className="text-xs text-slate-600">
            Hourly Vitals · Ventilator &amp; Infusion Logs · Published RCP NEWS2 Early-Warning Scoring · Escalation Timers
          </p>
        </div>
        <div className="text-xs font-semibold text-amber-800 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5">
          Clinical Sign-Off Notice: NEWS2 scoring &amp; thresholds require hospital clinical governance sign-off before live use.
        </div>
      </div>

      {/* Active Escalation Alerts Banner */}
      {board.activeAlerts.length > 0 && (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-bold text-red-900">
            <AlertTriangle className="h-4 w-4" />
            <span>ACTIVE NEWS2 ESCALATION ALERTS ({board.activeAlerts.length})</span>
          </div>
          <div className="space-y-2">
            {board.activeAlerts.map((al) => (
              <div key={al.id} className="rounded-lg border border-red-200 bg-white p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-bold text-[#020B2D]">
                    {al.patientName} ({al.bedCode}) — NEWS2 Score {al.news2Score} ({al.riskLevel.toUpperCase()})
                  </div>
                  <div className="text-[11px] text-red-800">
                    {al.escalationTarget} · Triggered {formatISTDateTime(al.triggeredAt)} · Unacknowledged:{' '}
                    <strong className="tabular-nums">{elapsedMinsLabel(al.triggeredAt, nowMs)}</strong>
                  </div>
                </div>
                {can('icu.update') && (
                  <Button size="sm" variant="primary" onClick={() => setAckAlertId(al.id)}>
                    Acknowledge Escalation
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ICU Bed Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {board.patientsBoard.map(({ admission, latestFlowsheet, activeAlert }) => {
          const isSelected = admission.id === selectedRow?.admission.id;
          return (
            <div
              key={admission.id}
              className={`rounded-xl border p-4 bg-white space-y-2.5 cursor-pointer ${
                isSelected ? 'border-2 border-[#020B2D]' : 'border-slate-200'
              }`}
              onClick={() => setSelectedAdmId(admission.id)}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-[#020B2D]">{admission.bedCode} · {admission.patientName}</div>
                  <div className="text-[11px] text-slate-500">{admission.ipdNumber} · Dr. {admission.admittingDoctorName}</div>
                </div>
                {latestFlowsheet ? (
                  <StatusChip
                    tone={NEWS2_TONE[latestFlowsheet.news2Result.riskLevel]}
                    label={`NEWS2: ${latestFlowsheet.news2Result.totalScore}`}
                  />
                ) : (
                  <StatusChip tone="neutral" label="NO SCORE" />
                )}
              </div>

              {latestFlowsheet && (
                <div className="text-xs text-slate-700 space-y-1 tabular-nums">
                  <div>
                    RR {latestFlowsheet.news2Input.respirationRate} · SpO2 {latestFlowsheet.news2Input.spo2}%
                    {latestFlowsheet.news2Input.onSupplementalO2 ? ' (O2)' : ' (Air)'} · BP {latestFlowsheet.news2Input.systolicBp} · HR {latestFlowsheet.news2Input.heartRate} · {latestFlowsheet.news2Input.tempCelsius}°C
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Vent: {latestFlowsheet.ventMode ?? 'Spontaneous'}
                    {latestFlowsheet.fio2Percent ? ` (FiO2 ${latestFlowsheet.fio2Percent}%, PEEP ${latestFlowsheet.peepCmH2o})` : ''}
                    {latestFlowsheet.infusionDrug ? ` · Infusion: ${latestFlowsheet.infusionDrug} @ ${latestFlowsheet.infusionRateMlHr ?? 0} mL/hr` : ''}
                  </div>
                </div>
              )}
              {activeAlert && (
                <div className="text-[11px] font-semibold text-red-700">
                  Escalation pending {elapsedMinsLabel(activeAlert.triggeredAt, nowMs)}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Flowsheet Entry + Patient History */}
      {selectedRow && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {can('icu.create') && (
            <form onSubmit={handleSaveFlowsheet} className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-bold text-[#020B2D]">Record Flowsheet · {selectedRow.admission.bedCode}</h2>
                  <div className="text-[11px] text-slate-500">{selectedRow.admission.patientName}</div>
                </div>
                <StatusChip tone={NEWS2_TONE[liveNews2.riskLevel]} label={`Live NEWS2: ${liveNews2.totalScore} (${liveNews2.riskLevel.toUpperCase()})`} />
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-700">
                {liveNews2.escalationGuidance}
              </div>

              <div className="grid grid-cols-3 gap-2">
                <Input label="Resp Rate" type="number" value={rr} onChange={(e) => setRr(e.target.value)} />
                <Input label="SpO2 %" type="number" value={spo2} onChange={(e) => setSpo2(e.target.value)} />
                <Input label="Temp °C" type="number" step="0.1" value={tempC} onChange={(e) => setTempC(e.target.value)} />
                <Input label="Systolic BP" type="number" value={sbp} onChange={(e) => setSbp(e.target.value)} />
                <Input label="Heart Rate" type="number" value={hr} onChange={(e) => setHr(e.target.value)} />
                <Select
                  label="ACVPU"
                  value={avpu}
                  onChange={(e) => setAvpu(e.target.value as AvpuLevel)}
                  options={[
                    { value: 'A', label: 'A — Alert (0)' },
                    { value: 'C', label: 'C — Confusion (3)' },
                    { value: 'V', label: 'V — Voice (3)' },
                    { value: 'P', label: 'P — Pain (3)' },
                    { value: 'U', label: 'U — Unresponsive (3)' },
                  ]}
                />
              </div>

              <div className="flex flex-wrap gap-4 text-xs text-[#020B2D]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={onO2} onChange={(e) => setOnO2(e.target.checked)} />
                  On Supplemental O2 (+2)
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={scale2} onChange={(e) => setScale2(e.target.checked)} />
                  SpO2 Scale 2 (Hypercapnic COPD)
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-100">
                <div className="col-span-2">
                  <Select
                    label="Ventilator / O2 Mode"
                    value={ventMode}
                    onChange={(e) => setVentMode(e.target.value as NonNullable<IcuFlowsheetEntry['ventMode']>)}
                    options={[
                      { value: 'None (Spontaneous)', label: 'None (Spontaneous)' },
                      { value: 'HFNC', label: 'HFNC' },
                      { value: 'NIV-BiPAP', label: 'NIV-BiPAP' },
                      { value: 'VC-CMV', label: 'VC-CMV' },
                      { value: 'PC-SIMV', label: 'PC-SIMV' },
                      { value: 'PSV', label: 'PSV' },
                    ]}
                  />
                </div>
                <Input label="FiO2 %" type="number" value={fio2} onChange={(e) => setFio2(e.target.value)} disabled={ventMode === 'None (Spontaneous)'} />
                <Input label="PEEP" type="number" value={peep} onChange={(e) => setPeep(e.target.value)} disabled={ventMode === 'None (Spontaneous)'} />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <Input label="Continuous Infusion Drug" value={infDrug} onChange={(e) => setInfDrug(e.target.value)} placeholder="e.g., Noradrenaline 4mg/50mL" />
                </div>
                <Input label="Rate (mL/hr)" type="number" value={infRate} onChange={(e) => setInfRate(e.target.value)} placeholder="6" />
              </div>

              <Input label="Bedside Note" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="ABG pending; airway clear" />
              <Button type="submit" variant="primary" leftIcon={<Activity className="h-4 w-4" />}>
                Save ICU Flowsheet &amp; Score NEWS2
              </Button>
            </form>
          )}

          <div className="lg:col-span-7 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h2 className="text-sm font-bold text-[#020B2D] mb-2">Flowsheet History · {selectedRow.admission.patientName}</h2>
              <div className="overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-[11px] text-slate-500">
                    <tr>
                      <th className="py-1.5 pr-2">Time</th>
                      <th className="py-1.5 pr-2">NEWS2</th>
                      <th className="py-1.5 pr-2">Vitals</th>
                      <th className="py-1.5 pr-2">Ventilator &amp; Infusion</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {selectedRow.flowsheets.map((f) => (
                      <tr key={f.id}>
                        <td className="py-2 pr-2 text-[11px] text-slate-500">{formatISTDateTime(f.recordedAt)}</td>
                        <td className="py-2 pr-2">
                          <StatusChip tone={NEWS2_TONE[f.news2Result.riskLevel]} label={`${f.news2Result.totalScore}`} />
                        </td>
                        <td className="py-2 pr-2">
                          RR {f.news2Input.respirationRate} · SpO2 {f.news2Input.spo2}% · BP {f.news2Input.systolicBp} · HR {f.news2Input.heartRate} · {f.news2Input.tempCelsius}°C · {f.news2Input.consciousness}
                        </td>
                        <td className="py-2 pr-2 text-[11px] text-slate-600">
                          {f.ventMode}{f.fio2Percent ? ` (${f.fio2Percent}% / PEEP ${f.peepCmH2o})` : ''}{f.infusionDrug ? ` · ${f.infusionDrug} (${f.infusionRateMlHr ?? 0} mL/h)` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h2 className="text-sm font-bold text-[#020B2D] mb-2">NEWS2 Escalation Audit Log</h2>
              <div className="divide-y divide-slate-100 text-xs">
                {board.alertHistory.slice(0, 6).map((al) => (
                  <div key={al.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-[#020B2D]">{al.patientName} ({al.bedCode}) · Score {al.news2Score}</div>
                      <div className="text-[11px] text-slate-500">
                        {al.acknowledgementNote ? `Ack by ${al.acknowledgedByName}: ${al.acknowledgementNote}` : al.escalationTarget}
                      </div>
                    </div>
                    {al.status === 'acknowledged' ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Acknowledged
                      </span>
                    ) : (
                      <StatusChip tone={al.status === 'active' ? 'red' : 'neutral'} label={al.status.toUpperCase()} />
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      <Modal open={Boolean(ackAlertId)} onClose={() => setAckAlertId(null)} title="Acknowledge NEWS2 Escalation Alert">
        <form onSubmit={handleAckAlert} className="space-y-3">
          <Input
            label="Clinician Bedside Response Note (min 4 chars)"
            required
            value={ackNote}
            onChange={(e) => setAckNote(e.target.value)}
            placeholder="e.g., Bedside evaluation done; ABG ordered & FiO2 titrated to 50%"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setAckAlertId(null)}>Cancel</Button>
            <Button type="submit" variant="primary">Confirm Acknowledgement</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
