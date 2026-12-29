import { useEffect, useMemo, useState } from 'react';
import { MessageCircle, Printer } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { DischargeType, TakeHomeRxLine } from '../../types/ipd';
import { formatISTDate, formatISTDateTime } from '../../utils/format';
import { computeSmartDischargeReadiness } from '../../utils/dischargeReadiness';
import { Button, Input, Modal, PrintPreview, Select, StatusChip, Textarea } from '../../components/ui';
import { WhatsAppShareModal } from '../../components/common/WhatsAppShareModal';

interface DischargeReadinessModalProps {
  open: boolean;
  admissionId: string | null;
  onClose: () => void;
  onUpdated: () => void;
}

export function formatElapsedTimer(startedAt: string, endedAt?: string, nowMs = Date.now()): string {
  const start = new Date(startedAt).getTime();
  const end = endedAt ? new Date(endedAt).getTime() : nowMs;
  const mins = Math.max(0, Math.floor((end - start) / 60000));
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    return `${days}d ${hrs % 24}h`;
  }
  return hrs > 0 ? `${hrs}h ${String(remMins).padStart(2, '0')}m` : `${remMins}m`;
}

export function DischargeReadinessModal({
  open,
  admissionId,
  onClose,
  onUpdated,
}: DischargeReadinessModalProps) {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [dischargeType, setDischargeType] = useState<DischargeType>('routine');
  const [overrideTargetId, setOverrideTargetId] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [showPrint, setShowPrint] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  // Summary form fields
  const [dxSummary, setDxSummary] = useState('');
  const [course, setCourse] = useState('');
  const [procedures, setProcedures] = useState('');
  const [condition, setCondition] = useState('Hemodynamically stable, afebrile, tolerating oral diet');
  const [advice, setAdvice] = useState('Continue prescribed medicines; report immediately if fever, chest pain, or breathlessness recurs.');
  const [followUpDate, setFollowUpDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  });
  const [bookFollowUp, setBookFollowUp] = useState(true);
  const [rxLines, setRxLines] = useState<TakeHomeRxLine[]>([
    { drugName: 'Tab Augmentin 625mg', dose: '1 Tab', frequency: '1-0-1', durationDays: 5, instructions: 'After food' },
  ]);

  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, [open]);

  const detail = useMemo(() => {
    if (!session || !open || !admissionId) return null;
    return api.ipd.getAdmissionDetail(session, admissionId);
  }, [session, open, admissionId, tick]);

  useEffect(() => {
    if (!detail) return;
    const s = detail.summary;
    if (s) {
      setDischargeType(s.dischargeType);
      setDxSummary(s.diagnosisSummary);
      setCourse(s.hospitalCourse);
      setProcedures(s.proceduresDone);
      setCondition(s.conditionAtDischarge);
      setAdvice(s.advice);
      if (s.followUpDate) setFollowUpDate(s.followUpDate);
      if (s.takeHomeRx.length > 0) setRxLines(s.takeHomeRx);
    } else {
      setDxSummary(detail.admission.admissionDiagnosis);
      setCourse(`Admitted under ${detail.admission.admittingDoctorName} (${detail.admission.wardName}). Managed conservatively with IV fluids, targeted medications, and routine monitoring.`);
      setProcedures('Conservative medical management & bedside monitoring');
      setDischargeType(detail.admission.dischargeType ?? 'routine');
    }
  }, [detail?.admission.id, detail?.summary?.id]);

  if (!session || !open || !admissionId || !detail) return null;

  const { admission, clearances, summary } = detail;
  const letterhead = api.ipd.getHospitalLetterhead(session, admission.hospitalId);
  const refresh = () => {
    setTick((t) => t + 1);
    onUpdated();
  };

  const pendingMandatoryCount = clearances.filter((c) => c.mandatory && c.status === 'pending').length;
  const clearedCount = clearances.filter((c) => c.status !== 'pending').length;
  const isSigned = summary?.status === 'signed';
  const readiness = computeSmartDischargeReadiness(admission, clearances, summary);

  const handleToggleClearance = (clearanceId: string, currentlyPending: boolean) => {
    try {
      api.ipd.updateClearance(session, clearanceId, currentlyPending, currentlyPending ? 'Verified & cleared by desk' : 'Reopened');
      toast.success(currentlyPending ? 'Department clearance marked cleared.' : 'Clearance reopened.');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleOverrideSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideTargetId) return;
    try {
      api.ipd.overrideClearance(session, overrideTargetId, overrideReason);
      toast.success('Mandatory clearance overridden with supervisor audit log.');
      setOverrideTargetId(null);
      setOverrideReason('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleTransition = (next: 'discharge_planned' | 'clearances_pending' | 'discharged') => {
    try {
      const updated = api.ipd.transitionAdmissionStatus(session, admission.id, next, dischargeType);
      toast.success(
        next === 'discharged'
          ? `Patient discharged (${dischargeType.toUpperCase()}). Bed ${updated.bedCode} moved to Cleaning.`
          : `Status updated to "${next.replace('_', ' ')}".`
      );
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleSaveSummary = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      api.ipd.saveDischargeSummary(session, {
        admissionId: admission.id,
        dischargeType,
        diagnosisSummary: dxSummary,
        hospitalCourse: course,
        proceduresDone: procedures,
        conditionAtDischarge: condition,
        takeHomeRx: rxLines.filter((r) => r.drugName.trim()),
        advice,
        followUpDate,
      });
      toast.success('Discharge summary draft saved.');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleSignSummary = () => {
    try {
      let sumId = summary?.id;
      if (!sumId) {
        const created = api.ipd.saveDischargeSummary(session, {
          admissionId: admission.id,
          dischargeType,
          diagnosisSummary: dxSummary,
          hospitalCourse: course,
          proceduresDone: procedures,
          conditionAtDischarge: condition,
          takeHomeRx: rxLines.filter((r) => r.drugName.trim()),
          advice,
          followUpDate,
        });
        sumId = created.id;
      }
      const signed = api.ipd.signDischargeSummary(session, sumId, bookFollowUp);
      toast.success(
        signed.followUpBookedAppointmentId
          ? 'Discharge summary signed, Doctor clearance auto-cleared & OPD follow-up booked.'
          : 'Discharge summary signed & Doctor clearance auto-cleared.'
      );
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={`Discharge-Readiness Board · ${admission.patientName}`}
        subtitle={`${admission.ipdNumber} · Bed ${admission.bedCode} · Status: ${admission.status.replace('_', ' ').toUpperCase()} · ${clearedCount}/${clearances.length} clearances complete`}
        maxWidthClass="max-w-5xl"
      >
        <div className="space-y-5">
          {/* Status & Discharge Gate Strip */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <StatusChip
                tone={admission.status === 'discharged' ? 'green' : pendingMandatoryCount === 0 ? 'blue' : 'amber'}
                label={admission.status.replace('_', ' ').toUpperCase()}
              />
              <Select
                value={dischargeType}
                onChange={(e) => setDischargeType(e.target.value as DischargeType)}
                disabled={admission.status === 'discharged'}
                options={[
                  { value: 'routine', label: 'Routine Discharge' },
                  { value: 'lama', label: 'LAMA (Left Against Medical Advice)' },
                  { value: 'referred', label: 'Referred to Higher Centre' },
                  { value: 'absconded', label: 'Absconded' },
                  { value: 'death', label: 'Expired / Death' },
                ]}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(admission.status === 'admitted' || admission.status === 'under_treatment') && (
                <Button size="sm" variant="outline" onClick={() => handleTransition('discharge_planned')}>
                  Plan Discharge
                </Button>
              )}
              {admission.status === 'discharge_planned' && (
                <Button size="sm" variant="outline" onClick={() => handleTransition('clearances_pending')}>
                  Start Clearances
                </Button>
              )}
              {admission.status !== 'discharged' && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={admission.status === 'admitted' || admission.status === 'under_treatment'}
                  onClick={() => handleTransition('discharged')}
                >
                  Complete Discharge ({pendingMandatoryCount} Pending)
                </Button>
              )}
              {summary && (
                <>
                  <Button size="sm" variant="outline" leftIcon={<Printer className="h-3.5 w-3.5" />} onClick={() => setShowPrint(true)}>
                    Print Summary
                  </Button>
                  <Button size="sm" variant="outline" leftIcon={<MessageCircle className="h-3.5 w-3.5 text-[#16A34A]" />} onClick={() => setShareOpen(true)}>
                    WhatsApp
                  </Button>
                </>
              )}
            </div>
          </div>

          {/* Smart Discharge Readiness Meter */}
          <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-[#020B2D]">
                  Smart Discharge Readiness
                </span>
                <StatusChip tone={readiness.stageTone} label={readiness.stageLabel} />
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 tabular-nums">
                <span>Clearances: <strong>{readiness.clearedCount}/{readiness.totalClearances}</strong></span>
                <span>Take-Home Rx: <strong>{readiness.takeHomeRxCount}</strong></span>
                <span>Follow-Up: <strong>{readiness.hasFollowUpDate ? formatISTDate(summary?.followUpDate ?? '') : 'Not set'}</strong></span>
                <span className="font-mono font-bold text-[#020B2D]">{readiness.percentComplete}%</span>
              </div>
            </div>
            <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  readiness.readyForDischarge ? 'bg-emerald-500' : 'bg-[#020B2D]'
                }`}
                style={{ width: `${readiness.percentComplete}%` }}
              />
            </div>
            {readiness.blockers.length > 0 && admission.status !== 'discharged' && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {readiness.blockers.map((b) => (
                  <span
                    key={b}
                    className="rounded bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] text-amber-800"
                  >
                    {b}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 7 Department Clearances */}
          <div className="rounded-lg border border-slate-200 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
                <tr>
                  <th className="px-3 py-2">Department Clearance</th>
                  <th className="px-3 py-2">Owner Role</th>
                  <th className="px-3 py-2">Elapsed Timer</th>
                  <th className="px-3 py-2">Status &amp; Remarks</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {clearances.map((c) => {
                  const isPending = c.status === 'pending';
                  return (
                    <tr key={c.id}>
                      <td className="px-3 py-2 font-semibold text-[#020B2D]">
                        {c.departmentLabel} {c.mandatory ? '' : <span className="text-[11px] font-normal text-slate-500">(Optional)</span>}
                      </td>
                      <td className="px-3 py-2 text-slate-600 font-mono text-[11px]">{c.ownerRoleCode}</td>
                      <td className="px-3 py-2 tabular-nums font-semibold text-slate-700">
                        {formatElapsedTimer(c.startedAt, c.clearedAt, nowMs)}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusChip
                            tone={c.status === 'cleared' ? 'green' : c.status === 'overridden' ? 'blue' : 'amber'}
                            label={c.status.toUpperCase()}
                          />
                          <span className="text-[11px] text-slate-600">
                            {c.overrideReason ? `Override: ${c.overrideReason} (${c.overriddenByName})` : c.remarks || c.clearedByName || 'Awaiting clearance'}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right space-x-1.5 whitespace-nowrap">
                        {admission.status !== 'discharged' && (
                          <>
                            <Button
                              size="sm"
                              variant={isPending ? 'primary' : 'outline'}
                              onClick={() => handleToggleClearance(c.id, isPending)}
                            >
                              {isPending ? 'Clear' : 'Reopen'}
                            </Button>
                            {isPending && can('ipd.approve') && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setOverrideTargetId(c.id);
                                  setOverrideReason('');
                                }}
                              >
                                Override
                              </Button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {overrideTargetId && (
            <form onSubmit={handleOverrideSubmit} className="rounded-lg border-2 border-amber-400 bg-amber-50 p-3 flex flex-wrap items-end gap-2">
              <div className="flex-1 min-w-[240px]">
                <Input
                  label="Supervisor Override Reason (Audit Logged, min 6 chars)"
                  required
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="e.g., Late lab result will be emailed; Medical Supt. approved release"
                />
              </div>
              <Button type="submit" size="sm" variant="primary">Confirm Override</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setOverrideTargetId(null)}>Cancel</Button>
            </form>
          )}

          {/* Discharge Summary & Take-Home Rx */}
          <form onSubmit={handleSaveSummary} className="rounded-lg border border-slate-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-[#020B2D]">Discharge Summary &amp; Take-Home Prescription</div>
                <div className="text-[11px] text-slate-500">
                  {isSigned
                    ? `Signed by ${summary.signedByName} on ${formatISTDateTime(summary.signedAt ?? '')}`
                    : 'Draft editable until signed by consultant'}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {!isSigned && (
                  <>
                    <Button type="submit" size="sm" variant="outline">Save Draft</Button>
                    {can('ipd.sign') && (
                      <Button type="button" size="sm" variant="primary" onClick={handleSignSummary}>
                        Sign Summary {bookFollowUp ? '& Book Follow-Up' : ''}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="Final Diagnosis" disabled={isSigned} value={dxSummary} onChange={(e) => setDxSummary(e.target.value)} />
              <Input label="Condition at Discharge" disabled={isSigned} value={condition} onChange={(e) => setCondition(e.target.value)} />
            </div>
            <Textarea label="Hospital Course & Treatment Given" rows={2} disabled={isSigned} value={course} onChange={(e) => setCourse(e.target.value)} />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="Procedures / Interventions" disabled={isSigned} value={procedures} onChange={(e) => setProcedures(e.target.value)} />
              <Input label="Post-Discharge Advice & Warning Signs" disabled={isSigned} value={advice} onChange={(e) => setAdvice(e.target.value)} />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#020B2D]">Take-Home Prescription</span>
                {!isSigned && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setRxLines((prev) => [
                        ...prev,
                        { drugName: '', dose: '1 Tab', frequency: '0-0-1', durationDays: 5, instructions: 'After meals' },
                      ])
                    }
                  >
                    + Add Drug
                  </Button>
                )}
              </div>
              {rxLines.map((rx, idx) => (
                <div key={idx} className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <Input
                    placeholder="Drug name"
                    disabled={isSigned}
                    value={rx.drugName}
                    onChange={(e) =>
                      setRxLines((prev) => prev.map((r, i) => (i === idx ? { ...r, drugName: e.target.value } : r)))
                    }
                  />
                  <Input
                    placeholder="Dose"
                    disabled={isSigned}
                    value={rx.dose}
                    onChange={(e) =>
                      setRxLines((prev) => prev.map((r, i) => (i === idx ? { ...r, dose: e.target.value } : r)))
                    }
                  />
                  <Input
                    placeholder="Freq (1-0-1)"
                    disabled={isSigned}
                    value={rx.frequency}
                    onChange={(e) =>
                      setRxLines((prev) => prev.map((r, i) => (i === idx ? { ...r, frequency: e.target.value } : r)))
                    }
                  />
                  <Input
                    type="number"
                    min={1}
                    placeholder="Days"
                    disabled={isSigned}
                    value={String(rx.durationDays)}
                    onChange={(e) =>
                      setRxLines((prev) => prev.map((r, i) => (i === idx ? { ...r, durationDays: Number(e.target.value) || 1 } : r)))
                    }
                  />
                  <Input
                    placeholder="Instructions"
                    disabled={isSigned}
                    value={rx.instructions}
                    onChange={(e) =>
                      setRxLines((prev) => prev.map((r, i) => (i === idx ? { ...r, instructions: e.target.value } : r)))
                    }
                  />
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center pt-1">
              <Input label="Follow-Up Date" type="date" disabled={isSigned} value={followUpDate} onChange={(e) => setFollowUpDate(e.target.value)} />
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#020B2D] pt-4 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isSigned}
                  checked={bookFollowUp}
                  onChange={(e) => setBookFollowUp(e.target.checked)}
                />
                Automatically book OPD follow-up appointment when signed
              </label>
            </div>
          </form>
        </div>
      </Modal>

      {summary && (
        <PrintPreview
          open={showPrint}
          onClose={() => setShowPrint(false)}
          title={`Discharge Summary ${admission.ipdNumber}`}
          letterhead={letterhead}
        >
          <div className="space-y-4 text-xs">
            <div className="flex justify-between border-b border-slate-200 pb-3">
              <div>
                <div className="text-base font-bold text-[#020B2D]">IPD DISCHARGE SUMMARY ({summary.dischargeType.toUpperCase()})</div>
                <div className="font-mono text-slate-600">{admission.ipdNumber} · Bed {admission.bedCode} ({admission.wardName})</div>
              </div>
              <div className="text-right text-slate-600">
                <div>Admitted: {formatISTDateTime(admission.admittedAt)}</div>
                <div>{admission.dischargedAt ? `Discharged: ${formatISTDateTime(admission.dischargedAt)}` : 'Planned Discharge'}</div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div>
                <div className="text-slate-500">Patient</div>
                <div className="font-bold text-[#020B2D]">{admission.patientName} ({admission.patientUhid})</div>
                <div className="text-[11px] text-slate-600">Attendant: {admission.attendantName} ({admission.attendantMobile})</div>
              </div>
              <div className="text-right">
                <div className="text-slate-500">Treating Consultant</div>
                <div className="font-bold text-[#020B2D]">{admission.admittingDoctorName}</div>
                <div className="text-[11px] text-slate-600">{admission.departmentName}</div>
              </div>
            </div>
            <div><strong>Final Diagnosis:</strong> {summary.diagnosisSummary}</div>
            <div><strong>Hospital Course:</strong> {summary.hospitalCourse}</div>
            <div><strong>Procedures:</strong> {summary.proceduresDone}</div>
            <div><strong>Condition at Discharge:</strong> {summary.conditionAtDischarge}</div>
            <div>
              <div className="font-bold mb-1">Take-Home Medications</div>
              <table className="w-full border border-slate-200 text-left">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="p-1.5">Medicine</th>
                    <th className="p-1.5">Dose</th>
                    <th className="p-1.5">Frequency</th>
                    <th className="p-1.5">Days</th>
                    <th className="p-1.5">Instructions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {summary.takeHomeRx.map((r, i) => (
                    <tr key={i}>
                      <td className="p-1.5 font-semibold">{r.drugName}</td>
                      <td className="p-1.5">{r.dose}</td>
                      <td className="p-1.5">{r.frequency}</td>
                      <td className="p-1.5 tabular-nums">{r.durationDays}d</td>
                      <td className="p-1.5">{r.instructions}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div><strong>Advice &amp; Red Flags:</strong> {summary.advice}</div>
            {summary.followUpDate && (
              <div><strong>Follow-Up Review:</strong> {formatISTDate(summary.followUpDate)} with {admission.admittingDoctorName}</div>
            )}
            <div className="pt-6 text-right text-slate-600">
              Authorised Signatory: <strong>{summary.signedByName ?? 'Draft — Unsigned'}</strong>
            </div>
          </div>
        </PrintPreview>
      )}

      {summary && (
        <WhatsAppShareModal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          hospitalId={admission.hospitalId}
          hospitalName={letterhead?.headerTitle || session.availableHospitals?.find((h) => h.hospitalId === admission.hospitalId)?.hospitalName || 'Hospital'}
          senderDepartment="IPD / Discharge Desk"
          patientName={admission.patientName}
          initialPhone={admission.attendantMobile || ''}
          documentType="Discharge Summary"
          documentName={admission.ipdNumber}
          initialMessage={[
            `*${letterhead?.headerTitle || session.availableHospitals?.find((h) => h.hospitalId === admission.hospitalId)?.hospitalName || 'Hospital'}*`,
            `Dear ${admission.patientName} / Family,`,
            '',
            `Your hospital discharge summary (${admission.ipdNumber}) is ${isSigned ? 'signed and ready' : 'being prepared'}.`,
            summary.followUpDate ? `Recommended follow-up date: ${formatISTDate(summary.followUpDate)}` : '',
            `Consultant: ${admission.admittingDoctorName}`,
            '',
            'For privacy, clinical details are not included in this message. Please view or download your signed discharge summary from the Patient Portal or collect it from the IPD desk.',
          ]
            .filter(Boolean)
            .join('\n')}
          onDownloadDocument={() => {
            setShareOpen(false);
            setShowPrint(true);
          }}
        />
      )}
    </>
  );
}
