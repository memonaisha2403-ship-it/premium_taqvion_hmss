import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ClipboardList, FileSignature, FlaskConical, Stethoscope } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { formatISTDateTime } from '../../utils/format';
import { Button, StatusChip } from '../../components/ui';

export function DoctorHomePage() {
  const navigate = useNavigate();
  const { session, can } = useAuthStore();

  const data = useMemo(() => {
    if (!session) return null;
    return api.emr.getDoctorDashboard(session);
  }, [session]);

  if (!session || !data) return null;

  const criticalPending = data.pendingResults.filter((r) => r.isCritical);
  const totalUnsigned =
    data.unsignedEncounters.length + data.unsignedRx.length + data.unsignedDocs.length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Doctor Clinical Workbench</h1>
          <p className="text-xs text-slate-600">
            {session.userName} · {session.activeRoleName} · My OPD Queue, Pending Results &amp; Unsigned Documents
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => navigate('/telemedicine')}>
            Video Telemedicine Queue
          </Button>
          <Button variant="outline" onClick={() => navigate('/emr/results')}>
            Results Inbox ({data.pendingResults.length})
          </Button>
          <Button variant="primary" onClick={() => navigate('/opd/appointments')}>
            Full OPD Queue
          </Button>
        </div>
      </div>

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
