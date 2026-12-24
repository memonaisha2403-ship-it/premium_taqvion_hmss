import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  FileSignature,
  FlaskConical,
  Megaphone,
  Stethoscope,
  Video,
} from 'lucide-react';
import { api } from '../../api';
import { integrationsClient } from '../../api/integrationsClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { formatISTDateTime } from '../../utils/format';
import { Button, StatusChip } from '../../components/ui';
import { HospitalBrandMark } from '../../components/common/HospitalBrandMark';

export function DoctorHomePage() {
  const navigate = useNavigate();
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);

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
        appointmentDate: aptDate || new Date().toISOString().slice(0, 10),
        slotTime: slotTime || '',
        appointmentType: aptType || 'in_person',
      });
      pushToast({ variant: 'success', title: 'Consultation completed' });
      setTick((x) => x + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Update failed', message: err instanceof Error ? err.message : '' });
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
            {myDocCard.nowServing.meetingUrl && (
              <a
                href={myDocCard.nowServing.meetingUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#020B2D] px-3 py-1.5 text-xs font-semibold text-white"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Join Meet
              </a>
            )}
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
    </div>
  );
}
