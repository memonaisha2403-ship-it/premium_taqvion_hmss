import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarPlus,
  Clock,
  CreditCard,
  ShieldAlert,
  ShieldCheck,
  Users,
  Video,
} from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { PaymentMode } from '../../types/billing';
import type { DrugScheduleClass } from '../../types/pharmacy';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { Button, ErrorState, Input, Modal, Select, StatusChip } from '../../components/ui';
import { TelemedicineRoomModal } from './TelemedicineRoomModal';

type TeleTab = 'queue' | 'book' | 'schedules' | 'policy';

export function TelemedicinePage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<TeleTab>('queue');
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);

  // Reception booking form
  const [patientId, setPatientId] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [schedDate, setSchedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [slotTime, setSlotTime] = useState('');
  const [complaint, setComplaint] = useState('');
  const [isFirstConsult, setIsFirstConsult] = useState(false);

  // Payment modal
  const [paySessionId, setPaySessionId] = useState<string | null>(null);
  const [payMode, setPayMode] = useState<PaymentMode>('upi');
  const [payRef, setPayRef] = useState('UPI-DESK-REF');

  // Schedule edit modal
  const [editSchId, setEditSchId] = useState<string | null>(null);
  const [editFeeInr, setEditFeeInr] = useState('500');
  const [editSlotMins, setEditSlotMins] = useState('15');
  const [editMaxSlots, setEditMaxSlots] = useState('6');

  const workspace = useMemo(() => {
    void tick;
    if (!session) return { error: 'Sign in required' };
    try {
      const ws = api.telemedicine.getWorkspaceData(session);
      const patients = can('patients.view') ? api.patients.search(session, '') : [];
      return { ws, patients, error: null };
    } catch (err) {
      return { ws: null, patients: [], error: err instanceof Error ? err.message : 'Unable to load telemedicine' };
    }
  }, [session, can, tick]);

  const activeDocId = doctorId || workspace.ws?.schedules[0]?.doctorId || '';
  const activePatientId = patientId || workspace.patients?.[0]?.id || '';

  const slots = useMemo(() => {
    void tick;
    if (!session || !activeDocId || !schedDate) return [];
    try {
      return api.telemedicine.getAvailableSlots(session, activeDocId, schedDate);
    } catch {
      return [];
    }
  }, [session, activeDocId, schedDate, tick]);

  const refresh = () => setTick((t) => t + 1);

  if (!session) return null;
  if (workspace.error || !workspace.ws) {
    return <ErrorState title="Telemedicine Workspace Unavailable" message={workspace.error ?? 'Unknown error'} />;
  }

  const { ws, patients } = workspace;
  const { schedules, sessions, policy, notifications, reports } = ws;

  const myOrBranchSessions =
    session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident'
      ? sessions.filter((s) => s.doctorId === session.userId)
      : sessions;

  const waitingQueue = myOrBranchSessions.filter(
    (s) => s.status === 'booked' || s.status === 'patient_waiting' || s.status === 'in_consultation'
  );

  const selectedSchedule = schedules.find((s) => s.doctorId === activeDocId);
  const selectedSlotTime = slotTime || slots.find((s) => s.available)?.time || '';

  const handleBook = () => {
    if (!activePatientId || !activeDocId || !selectedSlotTime) {
      pushToast({ variant: 'error', title: 'Select patient, doctor, and an available teleconsult slot.' });
      return;
    }
    try {
      const created = api.telemedicine.bookTeleconsultation(session, {
        patientId: activePatientId,
        doctorId: activeDocId,
        scheduledDate: schedDate,
        slotTime: selectedSlotTime,
        chiefComplaint: complaint,
        isFirstConsult,
      });
      setComplaint('');
      setSlotTime('');
      setTab('queue');
      pushToast({
        variant: 'success',
        title: `Teleconsultation Booked (${created.roomCode})`,
        message: `1 consultation charge posted (${formatINR(created.feePaise)}). Collect pre-visit payment before room join.`,
      });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Booking blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleCollectPayment = () => {
    if (!paySessionId) return;
    try {
      api.telemedicine.collectPreVisitPayment(session, paySessionId, {
        mode: payMode,
        reference: payRef,
      });
      setPaySessionId(null);
      pushToast({ variant: 'success', title: 'Pre-visit teleconsultation fee collected' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Payment error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleMarkOutcome = (id: string, outcome: 'no_show' | 'cancelled' | 'technical_failure') => {
    try {
      api.telemedicine.completeOrCloseSession(session, id, {
        outcome,
        reasonOrNotes: `Updated from workspace queue (${outcome})`,
      });
      pushToast({ variant: 'info', title: `Updated to ${outcome.replace('_', ' ')}` });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Transition blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleDoctorReady = (id: string) => {
    try {
      api.telemedicine.sendDoctorReadyAlert(session, id);
      pushToast({ variant: 'success', title: '"Doctor is ready" notification sent to patient' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Alert failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleSaveSchedule = () => {
    if (!editSchId) return;
    const sch = schedules.find((s) => s.id === editSchId);
    if (!sch) return;
    try {
      api.telemedicine.upsertSchedule(session, {
        scheduleId: sch.id,
        doctorId: sch.doctorId,
        workingDays: sch.workingDays,
        sessions: sch.sessions,
        slotLengthMinutes: Number(editSlotMins),
        maxSlotsPerSession: Number(editMaxSlots),
        feePaise: Math.round(Number(editFeeInr) * 100),
        isActive: sch.isActive,
      });
      setEditSchId(null);
      pushToast({ variant: 'success', title: 'Teleconsultation schedule updated' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Schedule error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleUpdatePolicy = (patch: Parameters<typeof api.telemedicine.updatePolicySettings>[1]) => {
    try {
      api.telemedicine.updatePolicySettings(session, patch);
      pushToast({ variant: 'info', title: 'UNVERIFIED Telemedicine Policy Updated' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Policy update denied', message: err instanceof Error ? err.message : '' });
    }
  };

  const toggleRestrictedClass = (cls: DrugScheduleClass) => {
    const exists = policy.restrictedDrugClasses.includes(cls);
    const next = exists
      ? policy.restrictedDrugClasses.filter((c) => c !== cls)
      : [...policy.restrictedDrugClasses, cls];
    handleUpdatePolicy({ restrictedDrugClasses: next });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Video className="h-5 w-5 text-[#020B2D]" />
            Telemedicine Video Consultation Hub
          </h1>
          <p className="text-xs text-slate-600">
            Dedicated teleconsultation schedules &amp; fees · Pre-consult consent &amp; identity check · Dual-consent recording gate · Mock WebRTC room
          </p>
        </div>
        {can('telemedicine.create') && (
          <Button variant="primary" leftIcon={<CalendarPlus className="h-4 w-4" />} onClick={() => setTab('book')}>
            Book Teleconsultation
          </Button>
        )}
      </div>

      {/* Reports & Telemetry Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Total Tele-Consults</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{reports.totalSessions}</div>
          <div className="text-[11px] text-slate-600">{reports.completedCount} completed</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Waiting / Active</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {reports.waitingCount + reports.inConsultationCount}
          </div>
          <div className="text-[11px] text-slate-600">{reports.bookedCount} upcoming booked</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">No-Show Rate</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{reports.noShowRatePercent}%</div>
          <div className="text-[11px] text-slate-600">{reports.noShowCount} no-show · {reports.technicalFailureCount} tech fail</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Avg Duration</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{reports.avgDurationMinutes}m</div>
          <div className="text-[11px] text-slate-600">Across completed calls</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Collected Tele-Fees</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {formatINR(reports.collectedRevenuePaise)}
          </div>
          <div className="text-[11px] text-slate-600">Pre-visit OPD bills</div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1.5 rounded-lg bg-slate-200/70 p-1 w-fit">
        <button
          type="button"
          onClick={() => setTab('queue')}
          className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
            tab === 'queue' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
          }`}
        >
          Waiting Room &amp; Sessions ({myOrBranchSessions.length})
        </button>
        {can('telemedicine.create') && (
          <button
            type="button"
            onClick={() => setTab('book')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              tab === 'book' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Book Slot (Reception)
          </button>
        )}
        <button
          type="button"
          onClick={() => setTab('schedules')}
          className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
            tab === 'schedules' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
          }`}
        >
          Doctor Video Schedules ({schedules.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('policy')}
          className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
            tab === 'policy' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
          }`}
        >
          Policy Rules [UNVERIFIED]
        </button>
      </div>

      {/* TAB 1: WAITING ROOM & SESSIONS */}
      {tab === 'queue' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-8 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                  <Users className="h-4 w-4" />
                  Doctor Waiting Room &amp; Active Teleconsultations ({waitingQueue.length})
                </h2>
                <span className="text-[11px] text-slate-500">Strict access: Assigned Doctor + Linked Patient only</span>
              </div>

              {myOrBranchSessions.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">No teleconsultation visits found.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {myOrBranchSessions.map((tc) => {
                    const isAssignedDoctor =
                      (session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident') &&
                      session.userId === tc.doctorId;
                    return (
                      <div key={tc.id} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-bold text-[#020B2D]">{tc.roomCode}</span>
                            <span className="text-xs font-bold text-[#020B2D]">{tc.patientName}</span>
                            <span className="font-mono text-[11px] text-slate-500">{tc.patientUhid}</span>
                            <StatusChip
                              tone={
                                tc.status === 'in_consultation'
                                  ? 'blue'
                                  : tc.status === 'patient_waiting'
                                  ? 'amber'
                                  : tc.status === 'completed'
                                  ? 'green'
                                  : tc.status === 'booked'
                                  ? 'neutral'
                                  : 'red'
                              }
                              label={tc.status.replace('_', ' ')}
                            />
                            <StatusChip
                              tone={tc.paymentStatus === 'paid' ? 'green' : 'red'}
                              label={tc.paymentStatus === 'paid' ? `Paid ${formatINR(tc.feePaise)}` : `Due ${formatINR(tc.feePaise)}`}
                            />
                          </div>
                          <div className="text-[11px] text-slate-600">
                            {tc.scheduledDate} · {tc.slotTime} · <strong>{tc.doctorName}</strong> ({tc.departmentName}) ·{' '}
                            {tc.chiefComplaint}
                          </div>
                          <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                            <span>Consent: {tc.preConsultConsent ? `Accepted (${tc.preConsultConsent.language.toUpperCase()})` : 'Pending'}</span>
                            <span>ID Check: {tc.identityCheck ? 'Confirmed' : 'Pending'}</span>
                            <span>Recording: {tc.recordingEnabled ? 'ON' : 'OFF (Default)'}</span>
                            {tc.durationMinutes ? <span>Duration: {tc.durationMinutes}m</span> : null}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {tc.paymentStatus === 'pending' && can('telemedicine.update') && (
                            <Button
                              variant="outline"
                              size="sm"
                              leftIcon={<CreditCard className="h-3.5 w-3.5" />}
                              onClick={() => setPaySessionId(tc.id)}
                            >
                              Collect Fee
                            </Button>
                          )}
                          {isAssignedDoctor && (tc.status === 'booked' || tc.status === 'patient_waiting') && (
                            <Button variant="outline" size="sm" onClick={() => handleDoctorReady(tc.id)}>
                              Doctor Ready Alert
                            </Button>
                          )}
                          {isAssignedDoctor && (
                            <Button
                              variant="primary"
                              size="sm"
                              leftIcon={<Video className="h-3.5 w-3.5" />}
                              onClick={() => setActiveRoomId(tc.id)}
                            >
                              Enter Room
                            </Button>
                          )}
                          {!isAssignedDoctor && (session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident') && (
                            <Button variant="outline" size="sm" onClick={() => setActiveRoomId(tc.id)}>
                              Test Access Lock
                            </Button>
                          )}
                          {(tc.status === 'booked' || tc.status === 'patient_waiting') && (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleMarkOutcome(tc.id, 'no_show')}
                              >
                                No-Show
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleMarkOutcome(tc.id, 'cancelled')}
                              >
                                Cancel
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Notifications Feed */}
          <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
              <Bell className="h-4 w-4" />
              Teleconsult Alerts &amp; Reminders ({notifications.length})
            </h2>
            {notifications.length === 0 ? (
              <p className="text-xs text-slate-500">No telemedicine notifications yet.</p>
            ) : (
              <div className="space-y-2 max-h-[420px] overflow-y-auto">
                {notifications.map((n) => (
                  <div key={n.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#020B2D]">{n.title}</span>
                      <StatusChip
                        tone={n.kind === 'doctor_ready' ? 'green' : n.kind === 'reminder' ? 'blue' : 'red'}
                        label={n.kind.replace('_', ' ')}
                      />
                    </div>
                    <p className="text-slate-600">{n.message}</p>
                    <div className="text-[10px] text-slate-400">{formatISTDateTime(n.createdAt)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: RECEPTION BOOKING */}
      {tab === 'book' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 max-w-3xl">
          <h2 className="text-sm font-bold text-[#020B2D]">Book Video Teleconsultation (Reception Desk)</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Select Patient"
              value={activePatientId}
              onChange={(e) => setPatientId(e.target.value)}
              options={patients.map((p) => ({
                value: p.id,
                label: `${p.fullName} (${p.uhid}) · ${p.mobile}`,
              }))}
            />
            <Select
              label="Teleconsult Doctor"
              value={activeDocId}
              onChange={(e) => {
                setDoctorId(e.target.value);
                setSlotTime('');
              }}
              options={schedules.map((s) => ({
                value: s.doctorId,
                label: `${s.doctorName} (${s.departmentName}) · ${formatINR(s.feePaise)}`,
              }))}
            />
            <Input
              label="Consultation Date"
              type="date"
              value={schedDate}
              onChange={(e) => {
                setSchedDate(e.target.value);
                setSlotTime('');
              }}
            />
            <Select
              label="Available Video Slot"
              value={selectedSlotTime}
              onChange={(e) => setSlotTime(e.target.value)}
              options={
                slots.filter((s) => s.available).length > 0
                  ? slots
                      .filter((s) => s.available)
                      .map((s) => ({ value: s.time, label: `${s.time} (${s.sessionLabel})` }))
                  : [{ value: '', label: 'No teleconsult slots on selected date' }]
              }
            />
          </div>
          <Input
            label="Reason / Chief Complaint"
            value={complaint}
            onChange={(e) => setComplaint(e.target.value)}
            placeholder="e.g. Lab report review & dosage titration"
          />
          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={isFirstConsult}
              onChange={(e) => setIsFirstConsult(e.target.checked)}
              className="accent-[#020B2D]"
            />
            First-time consultation with this department (checked against UNVERIFIED tenant eligibility rule)
          </label>
          {selectedSchedule && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 flex items-center justify-between">
              <span>
                Teleconsultation Fee (Dedicated Tariff): <strong>{formatINR(selectedSchedule.feePaise)}</strong> · Slot Length:{' '}
                {selectedSchedule.slotLengthMinutes} mins
              </span>
              <Button variant="primary" onClick={handleBook} disabled={!selectedSlotTime}>
                Confirm Teleconsult Booking &amp; Post Fee
              </Button>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: DEDICATED TELECONSULT DOCTOR SCHEDULES */}
      {tab === 'schedules' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {schedules.map((sch) => (
            <div key={sch.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-[#020B2D]">{sch.doctorName}</div>
                  <div className="text-xs text-slate-500">{sch.departmentName}</div>
                </div>
                <StatusChip tone="green" label={`Fee ${formatINR(sch.feePaise)}`} />
              </div>
              <div className="text-xs text-slate-700 flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                {sch.workingDays.join(', ')} · {sch.slotLengthMinutes}m slots (max {sch.maxSlotsPerSession}/session)
              </div>
              <div className="space-y-1">
                {sch.sessions.map((sess, i) => (
                  <div key={i} className="rounded bg-slate-50 px-2.5 py-1.5 text-xs flex justify-between">
                    <span className="font-semibold">{sess.label}</span>
                    <span className="font-mono">
                      {sess.startTime} – {sess.endTime}
                    </span>
                  </div>
                ))}
              </div>
              {can('telemedicine.approve') && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEditSchId(sch.id);
                    setEditFeeInr(String(sch.feePaise / 100));
                    setEditSlotMins(String(sch.slotLengthMinutes));
                    setEditMaxSlots(String(sch.maxSlotsPerSession));
                  }}
                >
                  Edit Video Schedule &amp; Fee
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* TAB 4: CONFIGURABLE POLICY RULES (EVERY RULE MARKED UNVERIFIED + LEGAL DISCLAIMER) */}
      {tab === 'policy' && (
        <div className="space-y-4">
          <div className="rounded-xl border-2 border-red-300 bg-red-50 p-4 text-xs text-red-950 flex items-start gap-2.5">
            <AlertTriangle className="h-5 w-5 text-red-700 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-sm">MANDATORY LEGAL REVIEW DISCLAIMER — ALL RULES UNVERIFIED</div>
              <p className="mt-1">{policy.legalDisclaimer}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#020B2D]">Recording Privacy Setting</span>
                <StatusChip tone="amber" label="UNVERIFIED" />
              </div>
              <p className="text-xs text-slate-600">
                Video recording is <strong>OFF by default</strong>. Even if enabled here, recording in the room stays blocked unless the patient also grants explicit consent inside the session.
              </p>
              <label className="flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
                <input
                  type="checkbox"
                  checked={policy.recordingAllowedByTenant}
                  disabled={!can('telemedicine.approve')}
                  onChange={(e) => handleUpdatePolicy({ recordingAllowedByTenant: e.target.checked })}
                  className="h-4 w-4 accent-[#020B2D]"
                />
                Allow Teleconsultation Video Recording at Tenant Level (Current:{' '}
                {policy.recordingAllowedByTenant ? 'ALLOWED' : 'BLOCKED'})
              </label>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#020B2D]">First-Consult &amp; Pre-Pay Rules</span>
                <StatusChip tone="amber" label="UNVERIFIED" />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={policy.allowFirstConsultRoutine}
                  disabled={!can('telemedicine.approve')}
                  onChange={(e) => handleUpdatePolicy({ allowFirstConsultRoutine: e.target.checked })}
                  className="h-4 w-4 accent-[#020B2D]"
                />
                Allow First-Time Routine Video Consultations (Uncheck to force Follow-up Only)
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={policy.requirePreVisitPayment}
                  disabled={!can('telemedicine.approve')}
                  onChange={(e) => handleUpdatePolicy({ requirePreVisitPayment: e.target.checked })}
                  className="h-4 w-4 accent-[#020B2D]"
                />
                Require Pre-Visit Payment Before Room Entry
              </label>
              <div className="flex items-end gap-2">
                <Input
                  label="Max Follow-Up Gap (Days)"
                  type="number"
                  value={String(policy.maxFollowUpGapDays)}
                  disabled={!can('telemedicine.approve')}
                  onChange={(e) => handleUpdatePolicy({ maxFollowUpGapDays: Number(e.target.value) || 30 })}
                />
              </div>
            </div>

            <div className="md:col-span-2 rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#020B2D] flex items-center gap-1.5">
                  <ShieldAlert className="h-4 w-4 text-red-600" />
                  Restricted Drug Schedule Classes on Teleconsultation
                </span>
                <StatusChip tone="amber" label="UNVERIFIED" />
              </div>
              <p className="text-xs text-slate-600">
                Select drug schedules flagged/prohibited on teleconsultation prescriptions per editable hospital policy (verify against current NMC Prohibited List):
              </p>
              <div className="flex flex-wrap gap-3">
                {(['X_Narcotic', 'H1', 'H', 'OTC'] as DrugScheduleClass[]).map((cls) => (
                  <label key={cls} className="inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={policy.restrictedDrugClasses.includes(cls)}
                      disabled={!can('telemedicine.approve')}
                      onChange={() => toggleRestrictedClass(cls)}
                      className="accent-[#020B2D]"
                    />
                    Schedule {cls}
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
            <div className="text-xs font-bold text-[#020B2D] flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4" />
              Stored Policy Rules Matrix (All Marked UNVERIFIED)
            </div>
            <div className="divide-y divide-slate-100">
              {policy.rules.map((r) => (
                <div key={r.key} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold text-[#020B2D]">{r.label}</div>
                    <div className="text-[11px] text-slate-500">{r.description}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-slate-700">{r.valueText}</span>
                    <StatusChip tone="amber" label="UNVERIFIED" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Pre-Visit Fee Collection Modal (Reception) */}
      <Modal
        open={Boolean(paySessionId)}
        onClose={() => setPaySessionId(null)}
        title="Collect Pre-Visit Teleconsultation Fee"
        maxWidthClass="max-w-md"
      >
        <div className="space-y-3">
          <Select
            label="Payment Mode"
            value={payMode}
            onChange={(e) => setPayMode(e.target.value as PaymentMode)}
            options={[
              { value: 'upi', label: 'UPI' },
              { value: 'card', label: 'Card' },
              { value: 'cash', label: 'Cash' },
            ]}
          />
          <Input
            label="Reference / Transaction ID"
            value={payRef}
            onChange={(e) => setPayRef(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setPaySessionId(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleCollectPayment}>
              Confirm Payment
            </Button>
          </div>
        </div>
      </Modal>

      {/* Edit Teleconsult Schedule Modal */}
      <Modal
        open={Boolean(editSchId)}
        onClose={() => setEditSchId(null)}
        title="Edit Teleconsultation Schedule & Fee"
        maxWidthClass="max-w-md"
      >
        <div className="space-y-3">
          <Input label="Consultation Fee (₹ INR)" type="number" value={editFeeInr} onChange={(e) => setEditFeeInr(e.target.value)} />
          <Input label="Slot Length (Minutes)" type="number" value={editSlotMins} onChange={(e) => setEditSlotMins(e.target.value)} />
          <Input label="Max Slots Per Session" type="number" value={editMaxSlots} onChange={(e) => setEditMaxSlots(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setEditSchId(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleSaveSchedule}>
              Save Schedule
            </Button>
          </div>
        </div>
      </Modal>

      {/* Mock Video Room Modal */}
      <TelemedicineRoomModal
        teleconsultId={activeRoomId}
        open={Boolean(activeRoomId)}
        onClose={() => setActiveRoomId(null)}
        onRefresh={refresh}
      />
    </div>
  );
}
