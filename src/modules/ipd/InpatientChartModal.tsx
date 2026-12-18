import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { ClinicalOrderType, OrderPriority } from '../../types/emr';
import type { MarDoseOutcome, SbarHandover } from '../../types/ipd';
import { formatINR, formatISTDateTime, rupeesToPaise } from '../../utils/format';
import { Button, Input, Modal, Select, StatusChip, Textarea } from '../../components/ui';

export type ChartTab = 'rounds' | 'vitals' | 'mar' | 'risk_sbar';

interface InpatientChartModalProps {
  open: boolean;
  admissionId: string | null;
  initialTab?: ChartTab;
  onClose: () => void;
  onUpdated: () => void;
}

export function InpatientChartModal({
  open,
  admissionId,
  initialTab = 'rounds',
  onClose,
  onUpdated,
}: InpatientChartModalProps) {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<ChartTab>(initialTab);
  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab, admissionId]);
  const today = new Date().toISOString().slice(0, 10);

  // Rounds & Orders & Daily Accrual
  const [roundNote, setRoundNote] = useState('');
  const [roundOrders, setRoundOrders] = useState('');
  const [roundDiet, setRoundDiet] = useState('Soft ward diet');
  const [roundPlan, setRoundPlan] = useState('');
  const [orderType, setOrderType] = useState<ClinicalOrderType>('lab');
  const [orderName, setOrderName] = useState('');
  const [orderPriority, setOrderPriority] = useState<OrderPriority>('routine');
  const [orderInd, setOrderInd] = useState('');
  const [accrualDate, setAccrualDate] = useState(today);

  // Care Plan & Vitals / I&O
  const [ncpDiag, setNcpDiag] = useState('');
  const [ncpGoal, setNcpGoal] = useState('');
  const [ncpInterv, setNcpInterv] = useState('');
  const [ncpFreq, setNcpFreq] = useState('240');
  const [bpSys, setBpSys] = useState('124');
  const [bpDia, setBpDia] = useState('78');
  const [pulse, setPulse] = useState('82');
  const [tempC, setTempC] = useState('37.0');
  const [spo2, setSpo2] = useState('98');
  const [rr, setRr] = useState('18');
  const [inOral, setInOral] = useState('450');
  const [inIv, setInIv] = useState('500');
  const [outUrine, setOutUrine] = useState('600');
  const [outDrain, setOutDrain] = useState('0');
  const [vioNotes, setVioNotes] = useState('');

  // MAR
  const [marDrug, setMarDrug] = useState('');
  const [marDose, setMarDose] = useState('1 Tab / Inj');
  const [marRoute, setMarRoute] = useState('IV');
  const [marFreq, setMarFreq] = useState('BD');
  const [marTimes, setMarTimes] = useState('08:00, 20:00');
  const [marHighRisk, setMarHighRisk] = useState(false);
  const [marPriceRupees, setMarPriceRupees] = useState('120');
  const [activeDoseForm, setActiveDoseForm] = useState<{ scheduleId: string; time: string; isHighRisk: boolean; drug: string } | null>(null);
  const [doseOutcome, setDoseOutcome] = useState<MarDoseOutcome>('given');
  const [doseReason, setDoseReason] = useState('');
  const [doubleCheckUserId, setDoubleCheckUserId] = useState('');

  // Risk & SBAR
  const [fallScore, setFallScore] = useState('35');
  const [bradenScore, setBradenScore] = useState('16');
  const [riskPrecautions, setRiskPrecautions] = useState('Side rails up; call bell within reach; 2-hourly turning');
  const [sbarShift, setSbarShift] = useState<SbarHandover['shiftLabel']>('Afternoon');
  const [sbarSit, setSbarSit] = useState('');
  const [sbarBg, setSbarBg] = useState('');
  const [sbarAss, setSbarAss] = useState('');
  const [sbarRec, setSbarRec] = useState('');

  const data = useMemo(() => {
    if (!session || !open || !admissionId) return null;
    const detail = api.ipd.getAdmissionDetail(session, admissionId);
    const roster = api.ipd.listStaffRoster(session);
    const verifiers = roster.filter(
      (u) => u.id !== session.userId && u.roleCodes.some((c) => ['nurse', 'doctor', 'resident', 'hospital_admin'].includes(c))
    );
    return { detail, verifiers };
  }, [session, open, admissionId, tick]);

  if (!session || !open || !admissionId || !data) return null;

  const { admission, roundNotes, carePlans, vitalsIo, marSchedules, marRecords, riskAssessments, sbarHandovers, charges, orders } = data.detail;
  const refresh = () => {
    setTick((t) => t + 1);
    onUpdated();
  };

  const canSeeClinical = can('clinical_notes.view') || can('ipd.sign');
  const totalCharges = charges.reduce((s, c) => s + c.totalPaise, 0);
  const recordedKeySet = new Map(marRecords.map((r) => [r.doseKey, r]));

  const handleAddRound = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      api.ipd.addRoundNote(session, {
        admissionId: admission.id,
        progressNote: roundNote,
        clinicalOrdersText: roundOrders,
        dietInstruction: roundDiet,
        planForDay: roundPlan,
      });
      toast.success('Doctor round progress note saved.');
      setRoundNote('');
      setRoundOrders('');
      setRoundPlan('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handlePlaceOrder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!orderName.trim()) {
      toast.error('Enter test / investigation name.');
      return;
    }
    try {
      const ord = api.ipd.placeInpatientOrder(session, {
        admissionId: admission.id,
        orderType,
        serviceName: orderName,
        priority: orderPriority,
        clinicalIndication: orderInd,
      });
      toast.success(`Inpatient order ${ord.orderNumber} placed & charged.`);
      setOrderName('');
      setOrderInd('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleAccrueDaily = () => {
    try {
      const added = api.ipd.accrueDailyCharges(session, admission.id, accrualDate);
      if (added.length === 0) {
        toast.info(`Daily bed, nursing & consumables already accrued for ${accrualDate} (idempotent).`);
      } else {
        toast.success(`Accrued ${added.length} daily tariff charges for ${accrualDate}.`);
      }
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleRecordVitalIo = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      api.nursing.recordVitalIo(session, {
        admissionId: admission.id,
        bpSystolic: Number(bpSys) || undefined,
        bpDiastolic: Number(bpDia) || undefined,
        pulse: Number(pulse) || undefined,
        tempCelsius: Number(tempC) || undefined,
        spo2: Number(spo2) || undefined,
        respRate: Number(rr) || undefined,
        intakeOralMl: Number(inOral) || 0,
        intakeIvMl: Number(inIv) || 0,
        outputUrineMl: Number(outUrine) || 0,
        outputDrainMl: Number(outDrain) || 0,
        notes: vioNotes,
      });
      toast.success('Vitals & Intake/Output entry recorded.');
      setVioNotes('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleAddCarePlan = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      api.nursing.addCarePlan(session, {
        admissionId: admission.id,
        nursingDiagnosis: ncpDiag,
        goal: ncpGoal,
        interventions: ncpInterv,
        frequencyMinutes: Number(ncpFreq) || 240,
      });
      toast.success('Nursing care plan added.');
      setNcpDiag('');
      setNcpGoal('');
      setNcpInterv('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleCreateMar = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      api.nursing.createMarSchedule(session, {
        admissionId: admission.id,
        drugName: marDrug,
        dose: marDose,
        route: marRoute,
        frequencyLabel: marFreq,
        scheduledTimes: marTimes.split(',').map((s) => s.trim()).filter(Boolean),
        isHighRisk: marHighRisk,
        unitPricePaise: rupeesToPaise(Number(marPriceRupees) || 0),
      });
      toast.success('MAR schedule added.');
      setMarDrug('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleRecordDose = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDoseForm) return;
    try {
      const rec = api.nursing.recordMarDose(session, {
        scheduleId: activeDoseForm.scheduleId,
        scheduledDate: today,
        scheduledTime: activeDoseForm.time,
        outcome: doseOutcome,
        reason: doseOutcome === 'given' ? undefined : doseReason,
        doubleCheckedById:
          activeDoseForm.isHighRisk && doseOutcome === 'given'
            ? doubleCheckUserId || data.verifiers[0]?.id
            : undefined,
      });
      toast.success(`MAR ${rec.drugName} (${rec.scheduledTime}) recorded as "${rec.outcome}".`);
      setActiveDoseForm(null);
      setDoseReason('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleRecordRisk = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      api.nursing.recordRiskAssessment(session, {
        admissionId: admission.id,
        fallRiskScore: Number(fallScore) || 0,
        pressureInjuryScore: Number(bradenScore) || 18,
        precautions: riskPrecautions,
      });
      toast.success('Morse Fall & Braden Pressure-Injury risk scores saved.');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleCreateSbar = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      api.nursing.createSbarHandover(session, {
        admissionId: admission.id,
        shiftLabel: sbarShift,
        situation: sbarSit,
        background: sbarBg,
        assessment: sbarAss,
        recommendation: sbarRec,
      });
      toast.success('SBAR shift handover logged.');
      setSbarSit('');
      setSbarBg('');
      setSbarAss('');
      setSbarRec('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleAckSbar = (id: string) => {
    try {
      api.nursing.acknowledgeSbarHandover(session, id);
      toast.success('SBAR handover acknowledged.');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const netPreview = (Number(inOral) || 0) + (Number(inIv) || 0) - ((Number(outUrine) || 0) + (Number(outDrain) || 0));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${admission.patientName} (${admission.patientUhid})`}
      subtitle={`${admission.ipdNumber} · Bed ${admission.bedCode} (${admission.wardName}) · Dr. ${admission.admittingDoctorName} · ${admission.payerClass.toUpperCase()} · Attendant: ${admission.attendantName} (${admission.attendantMobile})${admission.isMlc ? ` · MLC ${admission.mlcNumber}` : ''}${admission.isInsurance ? ` · ${admission.tpaName}` : ''}`}
      maxWidthClass="max-w-5xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['rounds', 'Rounds, Orders & Daily Charges'],
                ['vitals', 'Vitals, I&O & Care Plans'],
                ['mar', 'MAR (Medication Record)'],
                ['risk_sbar', 'Fall/Braden Risk & SBAR'],
              ] as [ChartTab, string][]
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                  tab === k ? 'bg-[#020B2D] text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
          <div className="text-xs font-semibold tabular-nums text-[#020B2D]">
            IPD Charges Accrued: {formatINR(totalCharges)} ({admission.accruedDates.length} day{admission.accruedDates.length === 1 ? '' : 's'})
          </div>
        </div>

        {tab === 'rounds' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 space-y-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="text-xs font-bold text-[#020B2D]">Daily Bed, Nursing &amp; Consumables Accrual</div>
                <div className="flex items-end gap-2">
                  <Input label="Charge Date" type="date" value={accrualDate} onChange={(e) => setAccrualDate(e.target.value)} />
                  <Button type="button" size="sm" variant="primary" onClick={handleAccrueDaily} disabled={admission.status === 'discharged'}>
                    Accrue Day
                  </Button>
                </div>
                <p className="text-[11px] text-slate-500">
                  Accrued dates: {admission.accruedDates.join(', ') || 'None'} · Idempotent per date &amp; {admission.payerClass.toUpperCase()} tariff.
                </p>
              </div>

              {can('clinical_notes.create') && (
                <form onSubmit={handleAddRound} className="rounded-lg border border-slate-200 p-3 space-y-2.5">
                  <div className="text-xs font-bold text-[#020B2D]">Add Doctor Round Progress Note</div>
                  <Textarea label="Progress Note" required rows={2} value={roundNote} onChange={(e) => setRoundNote(e.target.value)} placeholder="Clinical findings, vitals review, symptom status..." />
                  <Input label="Orders & Plan Summary" value={roundOrders} onChange={(e) => setRoundOrders(e.target.value)} placeholder="Repeat CBC/CRP; continue nebulisation" />
                  <div className="grid grid-cols-2 gap-2">
                    <Input label="Diet Order" value={roundDiet} onChange={(e) => setRoundDiet(e.target.value)} />
                    <Input label="Goal for Day" value={roundPlan} onChange={(e) => setRoundPlan(e.target.value)} placeholder="Ambulate & wean O2" />
                  </div>
                  <Button type="submit" size="sm" variant="primary">Save Round Note</Button>
                </form>
              )}

              {can('lab.create') && (
                <form onSubmit={handlePlaceOrder} className="rounded-lg border border-slate-200 p-3 space-y-2.5">
                  <div className="text-xs font-bold text-[#020B2D]">Place Inpatient Order (Auto-Charges)</div>
                  <div className="grid grid-cols-2 gap-2">
                    <Select
                      label="Type"
                      value={orderType}
                      onChange={(e) => setOrderType(e.target.value as ClinicalOrderType)}
                      options={[
                        { value: 'lab', label: 'Lab Test' },
                        { value: 'imaging', label: 'Imaging / X-Ray' },
                        { value: 'procedure', label: 'Ward Procedure' },
                      ]}
                    />
                    <Select
                      label="Priority"
                      value={orderPriority}
                      onChange={(e) => setOrderPriority(e.target.value as OrderPriority)}
                      options={[
                        { value: 'routine', label: 'Routine' },
                        { value: 'urgent', label: 'Urgent' },
                        { value: 'stat', label: 'STAT' },
                      ]}
                    />
                  </div>
                  <Input label="Investigation / Procedure Name" required value={orderName} onChange={(e) => setOrderName(e.target.value)} placeholder="Serum Electrolytes (Na/K/Cl)" />
                  <Input label="Clinical Indication" value={orderInd} onChange={(e) => setOrderInd(e.target.value)} placeholder="Monitor hyponatremia" />
                  <Button type="submit" size="sm" variant="outline">Place Order &amp; Post Charge</Button>
                </form>
              )}
            </div>

            <div className="lg:col-span-7 space-y-3">
              <div className="rounded-lg border border-slate-200 p-3">
                <div className="text-xs font-bold text-[#020B2D] mb-2">Doctor Round Notes</div>
                {!canSeeClinical ? (
                  <p className="text-xs text-slate-500">Clinical round notes are restricted for your active role.</p>
                ) : roundNotes.length === 0 ? (
                  <p className="text-xs text-slate-500">No round notes documented yet.</p>
                ) : (
                  <ul className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                    {roundNotes.map((r) => (
                      <li key={r.id} className="py-2 text-xs">
                        <div className="flex justify-between text-[11px] text-slate-500">
                          <span className="font-semibold text-[#020B2D]">{r.doctorName}</span>
                          <span>{formatISTDateTime(r.roundAt)}</span>
                        </div>
                        <p className="mt-1 text-slate-700">{r.progressNote}</p>
                        <div className="mt-1 text-[11px] text-slate-500">
                          Orders: {r.clinicalOrdersText} · Diet: {r.dietInstruction}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-lg border border-slate-200 p-3">
                <div className="text-xs font-bold text-[#020B2D] mb-2">Inpatient Orders ({orders.length}) &amp; Charges ({charges.length})</div>
                <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 text-xs">
                  {charges.map((c) => (
                    <div key={c.id} className="py-1.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-[#020B2D]">{c.serviceName}</div>
                        <div className="text-[11px] text-slate-500">{c.category} · {c.status}</div>
                      </div>
                      <span className="font-bold tabular-nums text-[#020B2D]">{formatINR(c.totalPaise)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'vitals' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 space-y-4">
              <form onSubmit={handleRecordVitalIo} className="rounded-lg border border-slate-200 p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-[#020B2D]">Record Vitals &amp; I/O Balance</div>
                  <span className="text-[11px] font-semibold tabular-nums text-slate-600">
                    Q{Math.round(admission.vitalsFrequencyMinutes / 60)}H · Net: {netPreview >= 0 ? '+' : ''}{netPreview} ml
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <Input label="SBP" type="number" value={bpSys} onChange={(e) => setBpSys(e.target.value)} />
                  <Input label="DBP" type="number" value={bpDia} onChange={(e) => setBpDia(e.target.value)} />
                  <Input label="Pulse" type="number" value={pulse} onChange={(e) => setPulse(e.target.value)} />
                  <Input label="Temp °C" type="number" step="0.1" value={tempC} onChange={(e) => setTempC(e.target.value)} />
                  <Input label="SpO2 %" type="number" value={spo2} onChange={(e) => setSpo2(e.target.value)} />
                  <Input label="RR /min" type="number" value={rr} onChange={(e) => setRr(e.target.value)} />
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-100">
                  <Input label="Intake Oral (ml)" type="number" min={0} value={inOral} onChange={(e) => setInOral(e.target.value)} />
                  <Input label="Intake IV (ml)" type="number" min={0} value={inIv} onChange={(e) => setInIv(e.target.value)} />
                  <Input label="Output Urine (ml)" type="number" min={0} value={outUrine} onChange={(e) => setOutUrine(e.target.value)} />
                  <Input label="Output Drain (ml)" type="number" min={0} value={outDrain} onChange={(e) => setOutDrain(e.target.value)} />
                </div>
                <Input label="Clinical Note" value={vioNotes} onChange={(e) => setVioNotes(e.target.value)} placeholder="Patient comfortable; IV site patent" />
                <Button type="submit" size="sm" variant="primary">Save Vitals &amp; I/O</Button>
              </form>

              <form onSubmit={handleAddCarePlan} className="rounded-lg border border-slate-200 p-3 space-y-2">
                <div className="text-xs font-bold text-[#020B2D]">Add Nursing Care Plan</div>
                <Input label="Nursing Diagnosis" required value={ncpDiag} onChange={(e) => setNcpDiag(e.target.value)} placeholder="Impaired gas exchange / Fluid deficit" />
                <Input label="Goal" value={ncpGoal} onChange={(e) => setNcpGoal(e.target.value)} placeholder="SpO2 >= 94% on room air" />
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <Input label="Interventions" required value={ncpInterv} onChange={(e) => setNcpInterv(e.target.value)} placeholder="Nebulise Q6H; chest PT" />
                  </div>
                  <Input label="Freq (min)" type="number" min={15} value={ncpFreq} onChange={(e) => setNcpFreq(e.target.value)} />
                </div>
                <Button type="submit" size="sm" variant="outline">Save Care Plan</Button>
              </form>
            </div>

            <div className="lg:col-span-7 space-y-3">
              <div className="rounded-lg border border-slate-200 p-3">
                <div className="text-xs font-bold text-[#020B2D] mb-2">Vitals &amp; Fluid Balance Chart</div>
                <div className="overflow-x-auto max-h-64 overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 text-[11px] text-slate-500">
                      <tr>
                        <th className="py-1.5 pr-2">Time</th>
                        <th className="py-1.5 pr-2">BP / HR</th>
                        <th className="py-1.5 pr-2">Temp / SpO2</th>
                        <th className="py-1.5 pr-2">In / Out (ml)</th>
                        <th className="py-1.5 text-right">Net Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {vitalsIo.map((v) => (
                        <tr key={v.id}>
                          <td className="py-2 pr-2 text-[11px] text-slate-600">{formatISTDateTime(v.recordedAt)}</td>
                          <td className="py-2 pr-2 font-medium text-[#020B2D]">{v.bpSystolic}/{v.bpDiastolic} · {v.pulse}</td>
                          <td className="py-2 pr-2">{v.tempCelsius}°C · {v.spo2}%</td>
                          <td className="py-2 pr-2">{v.intakeOralMl + v.intakeIvMl} / {v.outputUrineMl + v.outputDrainMl}</td>
                          <td className={`py-2 text-right font-bold ${v.netFluidBalanceMl >= 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
                            {v.netFluidBalanceMl >= 0 ? '+' : ''}{v.netFluidBalanceMl} ml
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-3">
                <div className="text-xs font-bold text-[#020B2D] mb-2">Active Nursing Care Plans ({carePlans.length})</div>
                {!canSeeClinical ? (
                  <p className="text-xs text-slate-500">Care plans hidden for non-clinical role.</p>
                ) : carePlans.length === 0 ? (
                  <p className="text-xs text-slate-500">No care plans logged.</p>
                ) : (
                  <ul className="divide-y divide-slate-100 text-xs">
                    {carePlans.map((cp) => (
                      <li key={cp.id} className="py-2">
                        <div className="font-semibold text-[#020B2D]">{cp.nursingDiagnosis} · Every {cp.frequencyMinutes}m</div>
                        <div className="text-slate-600">Goal: {cp.goal}</div>
                        <div className="text-[11px] text-slate-500">Interventions: {cp.interventions}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'mar' && (
          <div className="space-y-4">
            <form onSubmit={handleCreateMar} className="rounded-lg border border-slate-200 bg-slate-50 p-3 grid grid-cols-2 sm:grid-cols-7 gap-2 items-end">
              <div className="col-span-2">
                <Input label="Drug Name" required value={marDrug} onChange={(e) => setMarDrug(e.target.value)} placeholder="Inj Ceftriaxone 1g" />
              </div>
              <Input label="Dose" value={marDose} onChange={(e) => setMarDose(e.target.value)} />
              <Input label="Route" value={marRoute} onChange={(e) => setMarRoute(e.target.value)} />
              <Input label="Times (24h)" value={marTimes} onChange={(e) => setMarTimes(e.target.value)} placeholder="08:00, 20:00" />
              <Input label="Price ₹" type="number" min={0} value={marPriceRupees} onChange={(e) => setMarPriceRupees(e.target.value)} />
              <div className="flex flex-col gap-1.5">
                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-red-700 cursor-pointer">
                  <input type="checkbox" checked={marHighRisk} onChange={(e) => setMarHighRisk(e.target.checked)} />
                  High-Risk (2x Check)
                </label>
                <Button type="submit" size="sm" variant="primary">Add Order</Button>
              </div>
            </form>

            {activeDoseForm && (
              <form onSubmit={handleRecordDose} className="rounded-lg border-2 border-[#020B2D] bg-white p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-[#020B2D]">
                    Record Scheduled Dose: {activeDoseForm.drug} @ {activeDoseForm.time} ({today})
                  </div>
                  <button type="button" onClick={() => setActiveDoseForm(null)} className="text-xs text-slate-500 hover:text-[#020B2D] cursor-pointer">
                    Cancel
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <Select
                    label="Outcome (1 record per dose)"
                    value={doseOutcome}
                    onChange={(e) => setDoseOutcome(e.target.value as MarDoseOutcome)}
                    options={[
                      { value: 'given', label: 'Given' },
                      { value: 'withheld', label: 'Withheld (Reason Req.)' },
                      { value: 'refused', label: 'Refused (Reason Req.)' },
                      { value: 'missed', label: 'Missed (Reason Req.)' },
                    ]}
                  />
                  {doseOutcome !== 'given' && (
                    <div className="sm:col-span-2">
                      <Input label="Mandatory Clinical Reason" required value={doseReason} onChange={(e) => setDoseReason(e.target.value)} placeholder="e.g., INR > 3.5 / Patient NPO / Refused oral dose" />
                    </div>
                  )}
                  {activeDoseForm.isHighRisk && doseOutcome === 'given' && (
                    <div className="sm:col-span-2">
                      <Select
                        label="High-Risk Double-Check Clinician (Must be different staff)"
                        required
                        value={doubleCheckUserId || data.verifiers[0]?.id || ''}
                        onChange={(e) => setDoubleCheckUserId(e.target.value)}
                        options={data.verifiers.map((u) => ({ value: u.id, label: `${u.fullName} (${u.roleCodes.join(', ')})` }))}
                      />
                    </div>
                  )}
                </div>
                <Button type="submit" size="sm" variant="primary">Confirm Dose Entry</Button>
              </form>
            )}

            <div className="rounded-lg border border-slate-200 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Medication &amp; Route</th>
                    <th className="px-3 py-2">Frequency</th>
                    <th className="px-3 py-2">Today&apos;s Scheduled Slots ({today})</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {marSchedules.map((sched) => (
                    <tr key={sched.id}>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-[#020B2D]">
                          {sched.drugName} {sched.isHighRisk && <span className="text-red-700 font-bold">· HIGH RISK</span>}
                        </div>
                        <div className="text-[11px] text-slate-500">{sched.dose} · {sched.route} · {formatINR(sched.unitPricePaise)}/dose</div>
                      </td>
                      <td className="px-3 py-2.5 text-slate-700">{sched.frequencyLabel}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-2">
                          {sched.scheduledTimes.map((tm) => {
                            const rec = recordedKeySet.get(`${sched.id}:${today}:${tm}`);
                            if (rec) {
                              const tone = rec.outcome === 'given' ? 'green' : rec.outcome === 'withheld' ? 'amber' : 'red';
                              return (
                                <div key={tm} className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px]">
                                  <span className="font-mono font-bold mr-1.5">{tm}</span>
                                  <StatusChip tone={tone} label={rec.outcome.toUpperCase()} />
                                  {rec.doubleCheckedByName && (
                                    <div className="text-[10px] text-slate-500 mt-0.5">2x: {rec.doubleCheckedByName}</div>
                                  )}
                                  {rec.reason && <div className="text-[10px] text-slate-600 mt-0.5">{rec.reason}</div>}
                                </div>
                              );
                            }
                            return (
                              <Button
                                key={tm}
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setActiveDoseForm({ scheduleId: sched.id, time: tm, isHighRisk: sched.isHighRisk, drug: sched.drugName });
                                  setDoseOutcome('given');
                                  setDoseReason('');
                                  setDoubleCheckUserId(data.verifiers[0]?.id ?? '');
                                }}
                              >
                                {tm} · Administer
                              </Button>
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'risk_sbar' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 space-y-4">
              <form onSubmit={handleRecordRisk} className="rounded-lg border border-slate-200 p-3 space-y-2.5">
                <div className="text-xs font-bold text-[#020B2D]">Fall (Morse) &amp; Pressure-Injury (Braden) Risk</div>
                <div className="grid grid-cols-2 gap-2">
                  <Input label="Morse Fall Score (0-125)" type="number" min={0} max={125} value={fallScore} onChange={(e) => setFallScore(e.target.value)} />
                  <Input label="Braden Score (6-23)" type="number" min={6} max={23} value={bradenScore} onChange={(e) => setBradenScore(e.target.value)} />
                </div>
                <Input label="Safety Precautions" value={riskPrecautions} onChange={(e) => setRiskPrecautions(e.target.value)} />
                <Button type="submit" size="sm" variant="primary">Record Risk Score</Button>
              </form>

              <form onSubmit={handleCreateSbar} className="rounded-lg border border-slate-200 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-[#020B2D]">SBAR Shift Handover</div>
                  <select
                    value={sbarShift}
                    onChange={(e) => setSbarShift(e.target.value as SbarHandover['shiftLabel'])}
                    className="rounded border border-slate-300 px-2 py-1 text-xs"
                  >
                    <option value="Morning">Morning</option>
                    <option value="Afternoon">Afternoon</option>
                    <option value="Night">Night</option>
                  </select>
                </div>
                <Input label="S — Situation" required value={sbarSit} onChange={(e) => setSbarSit(e.target.value)} placeholder="Current acute issue & stability" />
                <Input label="B — Background" value={sbarBg} onChange={(e) => setSbarBg(e.target.value)} placeholder="Admission dx, allergies, comorbidities" />
                <Input label="A — Assessment" value={sbarAss} onChange={(e) => setSbarAss(e.target.value)} placeholder="Vitals, labs, fluid status" />
                <Input label="R — Recommendation" required value={sbarRec} onChange={(e) => setSbarRec(e.target.value)} placeholder="Next shift actions & pending consults" />
                <Button type="submit" size="sm" variant="outline">Submit Shift Handover</Button>
              </form>
            </div>

            <div className="lg:col-span-7 space-y-3">
              <div className="rounded-lg border border-slate-200 p-3">
                <div className="text-xs font-bold text-[#020B2D] mb-2">Risk Assessment History ({riskAssessments.length})</div>
                {riskAssessments.map((r) => (
                  <div key={r.id} className="py-2 border-b last:border-b-0 border-slate-100 text-xs flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-[#020B2D] tabular-nums">
                        Morse Fall: {r.fallRiskScore} ({r.fallRiskBand.toUpperCase()}) · Braden: {r.pressureInjuryScore} ({r.pressureInjuryBand.toUpperCase()})
                      </div>
                      <div className="text-[11px] text-slate-600">{r.precautions}</div>
                    </div>
                    <span className="text-[11px] text-slate-500">{r.assessedByName}</span>
                  </div>
                ))}
              </div>

              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <div className="text-xs font-bold text-[#020B2D]">SBAR Handovers ({sbarHandovers.length})</div>
                {sbarHandovers.map((s) => (
                  <div key={s.id} className="rounded border border-slate-200 bg-slate-50 p-2.5 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#020B2D]">{s.shiftLabel} Shift · From {s.handedOverByName}</span>
                      {s.acknowledgedAt ? (
                        <StatusChip tone="green" label={`Ack: ${s.receivedByName}`} />
                      ) : (
                        <Button size="sm" variant="primary" onClick={() => handleAckSbar(s.id)} disabled={s.handedOverBy === session.userId}>
                          Acknowledge Handover
                        </Button>
                      )}
                    </div>
                    <div><strong>S:</strong> {s.situation} · <strong>B:</strong> {s.background}</div>
                    <div><strong>A:</strong> {s.assessment} · <strong>R:</strong> {s.recommendation}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
