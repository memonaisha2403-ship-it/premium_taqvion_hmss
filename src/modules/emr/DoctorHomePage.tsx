import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  FileSignature,
  FlaskConical,
  Megaphone,
  PlayCircle,
  Stethoscope,
  Video,
} from 'lucide-react';
import { api } from '../../api';
import { flushSyncNow, pullServerSnapshot } from '../../api/cloudSync';
import { doctorMeetingLinksClient } from '../../api/doctorMeetingLinksClient';
import { integrationsClient } from '../../api/integrationsClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { formatISTDateLabel, formatISTDateTime, formatISTSlotTime, getTodayIST } from '../../utils/format';
import { Button, StatusChip } from '../../components/ui';
import { VideoConsultModal } from '../../components/telemedicine/VideoConsultModal';
import { HospitalBrandMark } from '../../components/common/HospitalBrandMark';

export function DoctorHomePage() {
  const navigate = useNavigate();
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [teleBusyId, setTeleBusyId] = useState<string | null>(null);
  const [meetModal, setMeetModal] = useState<{
    teleconsultId: string;
    appointmentId: string;
    patientName: string;
    departmentName?: string;
    roomCode: string;
    scheduledDate?: string;
    slotTime?: string;
    sessionStatus?: string;
    provider: string;
    url: string;
    mode: 'start' | 'rejoin';
    waitingMessage?: string;
  } | null>(null);

  useEffect(() => {
    if (!session?.hospitalId) return;
    let active = true;
    const syncId = window.setInterval(() => {
      void pullServerSnapshot(false)
        .then((updated) => {
          if (active && updated) setTick((x) => x + 1);
        })
        .catch(() => {});
    }, 8000);
    return () => {
      active = false;
      window.clearInterval(syncId);
    };
  }, [session?.hospitalId]);

  const data = useMemo(() => {
    void tick;
    if (!session) return null;
    return api.emr.getDoctorDashboard(session);
  }, [session, tick]);

  const waitingOverview = useMemo(() => {
    void tick;
    if (!session) return null;
    try {
      return api.waitingRoom.getOverview(session);
    } catch {
      return null;
    }
  }, [session, tick]);

  const myOnlineAppointments = useMemo(() => {
    void tick;
    if (!session) return [];
    try {
      const ws = api.telemedicine.getWorkspaceData(session);
      return ws.sessions.filter((s) => api.telemedicine.isAssignedDoctor(session, s));
    } catch {
      return [];
    }
  }, [session, tick]);

  if (!session || !data) return null;

  const myDocCard = waitingOverview?.doctors.find((d) => d.doctorId === session.userId);
  const criticalPending = data.pendingResults.filter((r) => r.isCritical);
  const totalUnsigned =
    data.unsignedEncounters.length + data.unsignedRx.length + data.unsignedDocs.length;

  const handleCallNext = () => {
    try {
      const called = api.waitingRoom.callNextPatient(session, session.userId);
      pushToast({
        variant: 'success',
        title: `Now Calling ${called.tokenNumber}`,
        message: called.patientName,
      });
      void integrationsClient.notifyAppointmentEvent(session, {
        templateKey: 'doctor_ready',
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        appointmentId: called.appointmentId,
        teleconsultId: called.teleconsultId,
        patientName: called.patientName,
        patientPhone: called.patientMobile,
        doctorName: called.doctorName,
        appointmentDate: called.appointmentDate,
        slotTime: called.slotTime,
        appointmentType: called.appointmentType,
        meetingUrl: called.meetingUrl,
      });
      setTick((x) => x + 1);
    } catch (err) {
      pushToast({ variant: 'warning', title: 'Waiting Room', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleCompleteCurrent = (appointmentId: string, teleconsultId?: string, patientName?: string, patientPhone?: string, aptDate?: string, slotTime?: string, aptType?: 'in_person' | 'teleconsultation') => {
    try {
      api.waitingRoom.updateQueueStatus(session, appointmentId, 'completed');
      void integrationsClient.notifyAppointmentEvent(session, {
        templateKey: 'consultation_completed',
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        appointmentId,
        teleconsultId,
        patientName: patientName || 'Patient',
        patientPhone,
        doctorName: session.userName,
        appointmentDate: aptDate || getTodayIST(),
        slotTime: slotTime || '',
        appointmentType: aptType || 'in_person',
      });
      pushToast({ variant: 'success', title: 'Consultation completed' });
      setTick((x) => x + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Update failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleStartOnlineConsult = async (tc: {
    id: string;
    appointmentId: string;
    patientName: string;
    departmentName?: string;
    roomCode: string;
    scheduledDate?: string;
    slotTime?: string;
    status?: string;
  }) => {
    setTeleBusyId(tc.id);
    try {
      await flushSyncNow().catch(() => false);
      const out = await doctorMeetingLinksClient.startConsultation({
        hospitalId: session.hospitalId,
        teleconsultId: tc.id,
      });
      await pullServerSnapshot(false).catch(() => false);
      const provider = out.meeting?.provider || 'jitsi';
      if (out.meeting?.meetingUrl) {
        setMeetModal({
          teleconsultId: tc.id,
          appointmentId: tc.appointmentId,
          patientName: tc.patientName,
          departmentName: tc.departmentName,
          roomCode: tc.roomCode,
          scheduledDate: tc.scheduledDate,
          slotTime: tc.slotTime,
          sessionStatus: out.status || 'in_consultation',
          provider,
          url: out.meeting.meetingUrl,
          mode: out.rejoined ? 'rejoin' : 'start',
          waitingMessage: tc.status === 'patient_waiting' ? undefined : 'Waiting for patient to join',
        });
      }
      pushToast({
        variant: 'success',
        title: out.rejoined ? 'Rejoining Video Consultation' : 'Consultation Started — Room Ready',
        message:
          provider === 'google_meet_manual'
            ? 'Your patient waiting room now shows that you are ready.'
            : 'Opening the appointment video room. Your patient joins the exact same room.',
      });
      setTick((x) => x + 1);
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Unable to join consultation',
        message:
          err instanceof Error
            ? err.message
            : 'Please refresh and try again, or contact reception if the appointment was cancelled.',
      });
    } finally {
      setTeleBusyId(null);
    }
  };

  const handleRejoinOnlineConsult = async (tc: {
    id: string;
    appointmentId: string;
    patientName: string;
    departmentName?: string;
    roomCode: string;
    scheduledDate?: string;
    slotTime?: string;
    status?: string;
  }) => {
    setTeleBusyId(tc.id);
    try {
      await flushSyncNow().catch(() => false);
      const res = await doctorMeetingLinksClient.resolveAppointmentMeeting({
        hospitalId: session.hospitalId,
        teleconsultId: tc.id,
      });
      if (res.ok && res.meetingUrl) {
        setMeetModal({
          teleconsultId: tc.id,
          appointmentId: tc.appointmentId,
          patientName: tc.patientName,
          departmentName: tc.departmentName,
          roomCode: tc.roomCode,
          scheduledDate: tc.scheduledDate,
          slotTime: tc.slotTime,
          sessionStatus: tc.status || 'in_consultation',
          provider: res.provider || 'jitsi',
          url: res.meetingUrl,
          mode: 'rejoin',
        });
      } else {
        pushToast({
          variant: 'warning',
          title: 'Video room unavailable',
          message: res.message || 'Please contact reception if you need help opening this consultation.',
        });
      }
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Unable to rejoin consultation',
        message: err instanceof Error ? err.message : 'Please try again in a moment.',
      });
    } finally {
      setTeleBusyId(null);
    }
  };

  const handleCompleteOnlineConsult = (teleconsultId: string) => {
    try {
      api.telemedicine.completeOrCloseSession(session, teleconsultId, {
        outcome: 'completed',
        reasonOrNotes: 'Completed by assigned doctor from Doctor Workbench',
      });
      void flushSyncNow();
      pushToast({ variant: 'success', title: 'Consultation completed — HMS admission closed' });
      setTick((x) => x + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Complete failed', message: err instanceof Error ? err.message : '' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <HospitalBrandMark size="md" showName={false} />
          <div>
            <h1 className="text-xl font-bold text-[#020B2D]">Doctor Clinical Workbench</h1>
            <p className="text-xs text-slate-600">
              {session.userName} · {session.activeRoleName} · My OPD Queue, Waiting Room &amp; Telemedicine
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" leftIcon={<Megaphone className="h-3.5 w-3.5" />} onClick={handleCallNext}>
            Call Next Patient
          </Button>
          <Button variant="outline" size="sm" onClick={() => navigate('/waiting-room')}>
            Waiting Room
          </Button>
          <Button variant="outline" size="sm" leftIcon={<Video className="h-3.5 w-3.5" />} onClick={() => navigate('/telemedicine')}>
            Video Consults
          </Button>
          <Button variant="outline" size="sm" onClick={() => navigate('/emr/results')}>
            Results ({data.pendingResults.length})
          </Button>
          <Button variant="primary" size="sm" onClick={() => navigate('/opd/appointments')}>
            Full OPD Queue
          </Button>
        </div>
      </div>

      {myDocCard?.nowServing && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-blue-800">Now In Consultation</div>
            <div className="text-sm font-bold text-[#020B2D]">
              {myDocCard.nowServing.tokenNumber} · {myDocCard.nowServing.patientName}{' '}
              <span className="font-mono text-xs text-slate-500">({myDocCard.nowServing.patientUhid})</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {myDocCard.nowServing.teleconsultId ? (
              <Button
                variant="primary"
                size="sm"
                leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
                isLoading={teleBusyId === myDocCard.nowServing.teleconsultId}
                onClick={() =>
                  void handleRejoinOnlineConsult({
                    id: myDocCard.nowServing!.teleconsultId!,
                    appointmentId: myDocCard.nowServing!.appointmentId,
                    patientName: myDocCard.nowServing!.patientName,
                    departmentName: myDocCard.nowServing!.departmentName,
                    roomCode: myDocCard.nowServing!.tokenNumber,
                    scheduledDate: myDocCard.nowServing!.appointmentDate,
                    slotTime: myDocCard.nowServing!.slotTime,
                    status: 'in_consultation',
                  })
                }
              >
                Rejoin Video Consultation
              </Button>
            ) : myDocCard.nowServing.meetingUrl ? (
              <a
                href={myDocCard.nowServing.meetingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#020B2D] px-3 py-1.5 text-xs font-semibold text-white"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Join Meet
              </a>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate(`/emr/encounter/${myDocCard.nowServing!.appointmentId}`)}
            >
              Open Chart
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() =>
                handleCompleteCurrent(
                  myDocCard.nowServing!.appointmentId,
                  myDocCard.nowServing!.teleconsultId,
                  myDocCard.nowServing!.patientName,
                  myDocCard.nowServing!.patientMobile,
                  myDocCard.nowServing!.appointmentDate,
                  myDocCard.nowServing!.slotTime,
                  myDocCard.nowServing!.appointmentType
                )
              }
            >
              Complete
            </Button>
          </div>
        </div>
      )}

      {/* KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>My OPD Queue Today</span>
            <Stethoscope className="h-4 w-4 text-[#020B2D]" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.myQueue.filter((a) => a.status !== 'completed').length}
          </div>
          <div className="mt-1 text-xs text-slate-600 tabular-nums">
            {data.myQueue.length} total scheduled today
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Pending Diagnostic Results</span>
            <FlaskConical className="h-4 w-4 text-[#020B2D]" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.pendingResults.length}
          </div>
          <div className="mt-1 text-xs text-red-700 font-medium tabular-nums">
            {criticalPending.length} critical alert(s) needing acknowledgement
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Unsigned / Co-Sign Pending</span>
            <FileSignature className="h-4 w-4 text-[#020B2D]" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-[#020B2D]">
            {totalUnsigned}
          </div>
          <div className="mt-1 text-xs text-slate-600 tabular-nums">
            {data.unsignedEncounters.length} SOAP · {data.unsignedRx.length} Rx · {data.unsignedDocs.length} Certs
          </div>
        </div>
      </div>

      {/* Telemedicine → My Online Appointments (Assigned Doctor Only) */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
              <Video className="h-4 w-4 text-[#020B2D]" />
              Telemedicine — My Online Appointments
            </h2>
            <p className="text-[11px] text-slate-500">
              Showing only online consultations assigned to {session.userName}. Click Join Video Consultation to enter the same room as your patient.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => navigate('/telemedicine')}>
            Open Full Telemedicine View
          </Button>
        </div>

        {myOnlineAppointments.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center">No online appointments assigned to you right now.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {myOnlineAppointments.map((tc) => {
              const providerLabel =
                tc.videoProvider === 'google_meet_manual' || tc.videoProvider === 'google_meet'
                  ? 'Google Meet'
                  : tc.videoProvider === 'jitsi'
                    ? 'Jitsi Meet'
                    : tc.videoProvider === 'manual'
                      ? 'Verified Link'
                      : 'Not Configured';
              const statusTone =
                tc.status === 'in_consultation'
                  ? 'blue'
                  : tc.status === 'patient_waiting'
                    ? 'amber'
                    : tc.status === 'completed'
                      ? 'green'
                      : tc.status === 'booked'
                        ? 'neutral'
                        : 'red';
              const statusLabel =
                tc.status === 'in_consultation'
                  ? 'In Progress'
                  : tc.status === 'patient_waiting'
                    ? 'Patient Waiting'
                    : tc.status === 'booked'
                      ? 'Upcoming'
                      : tc.status.replace('_', ' ');
              const waitingLabel =
                tc.status === 'patient_waiting'
                  ? 'Patient Waiting'
                  : tc.status === 'in_consultation'
                    ? 'Admitted / In Call'
                    : tc.status === 'completed'
                      ? 'Completed'
                      : tc.status === 'cancelled' || tc.status === 'no_show'
                        ? 'Closed'
                        : 'Not Joined Yet';
              return (
                <div key={tc.id} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-[#020B2D]">{tc.patientName}</span>
                      <span className="font-mono text-[11px] text-slate-500">{tc.patientUhid}</span>
                      <StatusChip tone={statusTone} label={statusLabel} />
                      <StatusChip tone="blue" label={`Provider: ${providerLabel}`} />
                    </div>
                    <div className="text-[11px] text-slate-600 flex flex-wrap gap-x-2.5 gap-y-0.5">
                      <span className="font-mono text-slate-500">Appt ID: {tc.roomCode || tc.appointmentId}</span>
                      <span>
                        {formatISTDateLabel(tc.scheduledDate)} · {formatISTSlotTime(tc.slotTime)}
                      </span>
                      <span>{tc.departmentName}</span>
                      <span>
                        Waiting:{' '}
                        <strong className={tc.status === 'patient_waiting' ? 'text-amber-800' : 'text-slate-700'}>
                          {waitingLabel}
                        </strong>
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(tc.status === 'booked' || tc.status === 'patient_waiting') && (
                      <Button
                        variant="primary"
                        size="sm"
                        leftIcon={<PlayCircle className="h-3.5 w-3.5" />}
                        isLoading={teleBusyId === tc.id}
                        onClick={() => void handleStartOnlineConsult(tc)}
                      >
                        Join Video Consultation
                      </Button>
                    )}
                    {tc.status === 'in_consultation' && (
                      <>
                        <Button
                          variant="primary"
                          size="sm"
                          leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
                          isLoading={teleBusyId === tc.id}
                          onClick={() => void handleRejoinOnlineConsult(tc)}
                        >
                          Rejoin Consultation
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleCompleteOnlineConsult(tc.id)}
                        >
                          End Consultation
                        </Button>
                      </>
                    )}
                    <Button variant="outline" size="sm" onClick={() => navigate(`/patients/${tc.patientId}`)}>
                      View Patient
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* My Queue */}
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-bold text-[#020B2D]">My OPD Queue</h2>
            <span className="text-xs text-slate-500 tabular-nums">{data.myQueue.length} visits</span>
          </div>
          {data.myQueue.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">No OPD visits assigned for today.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.myQueue.map((apt) => (
                <div key={apt.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-[#020B2D]">{apt.slotTime}</span>
                      <button
                        type="button"
                        onClick={() => navigate(`/patients/${apt.patientId}`)}
                        className="text-xs font-bold text-[#020B2D] hover:underline cursor-pointer"
                      >
                        {apt.patientName}
                      </button>
                      <StatusChip
                        tone={
                          apt.status === 'completed'
                            ? 'green'
                            : apt.status === 'in_consultation'
                            ? 'blue'
                            : apt.status === 'triaged'
                            ? 'amber'
                            : 'neutral'
                        }
                        label={apt.status.replace('_', ' ')}
                      />
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {apt.patientUhid} · {apt.chiefComplaint || apt.departmentName}
                    </div>
                  </div>

                  <Button
                    variant={apt.status === 'completed' ? 'outline' : 'primary'}
                    size="sm"
                    leftIcon={<ClipboardList className="h-3.5 w-3.5" />}
                    onClick={() => navigate(`/emr/encounter/${apt.id}`)}
                  >
                    {apt.status === 'completed' ? 'View Chart' : 'Open Encounter'}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Pending Results + Unsigned Docs */}
        <div className="lg:col-span-5 space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-bold text-[#020B2D]">Pending Results</h2>
              <Button variant="ghost" size="sm" onClick={() => navigate('/emr/results')}>
                Open Inbox
              </Button>
            </div>
            {data.pendingResults.length === 0 ? (
              <div className="flex items-center gap-2 text-xs text-emerald-700 py-2">
                <CheckCircle2 className="h-4 w-4" />
                All results acknowledged.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {data.pendingResults.slice(0, 5).map((res) => (
                  <div key={res.id} className="py-2.5 flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5">
                        {res.isCritical && <AlertTriangle className="h-3.5 w-3.5 text-red-600 shrink-0" />}
                        <span className="text-xs font-bold text-[#020B2D]">{res.testName}</span>
                      </div>
                      <div className="text-[11px] text-slate-600 mt-0.5">
                        {res.patientName} ({res.patientUhid})
                      </div>
                      <div className={`text-[11px] mt-0.5 ${res.isCritical ? 'text-red-700 font-semibold' : 'text-slate-500'}`}>
                        {res.resultSummary}
                      </div>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => navigate('/emr/results')}>
                      Review
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-bold text-[#020B2D] mb-3">
              Unsigned Documents {can('clinical_notes.sign') ? '& Co-Sign Requests' : '(Drafts)'}
            </h2>
            {totalUnsigned === 0 ? (
              <p className="text-xs text-slate-500">No unsigned clinical notes, prescriptions, or certificates.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {data.unsignedEncounters.map((enc) => (
                  <div key={enc.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-[#020B2D]">SOAP: {enc.patientName}</span>
                        <StatusChip
                          tone={enc.status === 'pending_cosign' ? 'amber' : 'neutral'}
                          label={enc.status.replace('_', ' ')}
                        />
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {enc.doctorName} · {formatISTDateTime(enc.updatedAt)}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => navigate(`/emr/encounter/${enc.appointmentId}`)}
                    >
                      Open
                    </Button>
                  </div>
                ))}
                {data.unsignedRx.map((rx) => (
                  <div key={rx.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-[#020B2D]">{rx.rxNumber}</span>
                        <StatusChip
                          tone={rx.status === 'pending_cosign' ? 'amber' : 'neutral'}
                          label={rx.status.replace('_', ' ')}
                        />
                      </div>
                      <div className="text-[11px] text-slate-500">{rx.patientName} · {rx.items.length} drugs</div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        navigate(rx.appointmentId ? `/emr/encounter/${rx.appointmentId}?tab=rx` : `/patients/${rx.patientId}`)
                      }
                    >
                      Open
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <VideoConsultModal
        open={Boolean(meetModal)}
        onClose={() => setMeetModal(null)}
        role="doctor"
        provider={meetModal?.provider || 'jitsi'}
        meetingUrl={meetModal?.url || ''}
        participantName={session.userName}
        counterpartyName={meetModal?.patientName || 'Patient'}
        departmentName={meetModal?.departmentName}
        appointmentId={meetModal?.appointmentId || ''}
        teleconsultId={meetModal?.teleconsultId}
        hospitalId={session.hospitalId}
        roomCode={meetModal?.roomCode}
        scheduledDate={meetModal?.scheduledDate}
        slotTime={meetModal?.slotTime}
        sessionStatus={meetModal?.sessionStatus}
        waitingMessage={meetModal?.waitingMessage}
        onEndConsultation={
          meetModal
            ? () => {
                handleCompleteOnlineConsult(meetModal.teleconsultId);
                setMeetModal(null);
              }
            : undefined
        }
        onRejoin={
          meetModal
            ? () =>
                void handleRejoinOnlineConsult({
                  id: meetModal.teleconsultId,
                  appointmentId: meetModal.appointmentId,
                  patientName: meetModal.patientName,
                  departmentName: meetModal.departmentName,
                  roomCode: meetModal.roomCode,
                  scheduledDate: meetModal.scheduledDate,
                  slotTime: meetModal.slotTime,
                  status: meetModal.sessionStatus,
                })
            : undefined
        }
      />
    </div>
  );
}
