import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Calendar, Clock, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { integrationsClient } from '../../api/integrationsClient';
import { isSafeImageUrl } from '../../components/common/HospitalBrandMark';
import { Button, StatusChip } from '../../components/ui';

type TrackData = Awaited<ReturnType<typeof integrationsClient.trackPublicAppointment>>;

export function PublicAppointmentTrackPage() {
  const { token = '' } = useParams();
  const [data, setData] = useState<TrackData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    setError(null);
    integrationsClient
      .trackPublicAppointment(token)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load appointment status.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 20000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const logoUrl = isSafeImageUrl(data?.hospital?.logoDataUrl) ? data?.hospital?.logoDataUrl : undefined;

  return (
    <div className="min-h-screen bg-[#F5F7FB] text-[#020B2D]">
      <header className="bg-[#020B2D] text-white">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {logoUrl ? (
              <img src={logoUrl} alt={data?.hospital?.name || 'Hospital'} className="h-9 w-9 rounded-lg bg-white p-1 object-contain" />
            ) : (
              <div className="h-9 w-9 rounded-lg bg-[#12D9FF]/20 text-[#12D9FF] font-bold flex items-center justify-center">
                {(data?.hospital?.name || 'T').slice(0, 1).toUpperCase()}
              </div>
            )}
            <div>
              <div className="text-sm font-bold">{data?.hospital?.name || 'Appointment Tracker'}</div>
              <div className="text-[11px] text-white/70">Live Queue Status (No Medical Records Exposed)</div>
            </div>
          </div>
          <Link to="/book" className="text-xs font-semibold text-white/80 hover:text-white inline-flex items-center gap-1">
            <ArrowLeft className="h-3.5 w-3.5" />
            Book Another
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-8">
        {loading && !data ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
            Loading live appointment status...
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-red-200 bg-white p-8 text-center space-y-3">
            <div className="text-sm font-bold text-red-700">{error}</div>
            <Link to="/book">
              <Button variant="primary" size="sm">Book New Appointment</Button>
            </Link>
          </div>
        ) : data ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[11px] text-slate-500">Appointment ID</div>
                <div className="font-mono text-xl font-bold text-[#020B2D]">{data.appointmentCode}</div>
              </div>
              <div className="flex items-center gap-2">
                <StatusChip
                  tone={
                    data.status === 'completed'
                      ? 'green'
                      : data.status === 'in_consultation' || data.status === 'arrived'
                        ? 'blue'
                        : data.status === 'cancelled'
                          ? 'red'
                          : 'amber'
                  }
                  label={data.status.replace('_', ' ')}
                />
                <Button variant="outline" size="sm" leftIcon={<RefreshCw className="h-3.5 w-3.5" />} onClick={load}>
                  Refresh
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs">
              <div>
                <div className="text-slate-500">Visitor / Patient</div>
                <div className="font-semibold text-[#020B2D]">{data.guestName}</div>
              </div>
              <div>
                <div className="text-slate-500">Doctor</div>
                <div className="font-semibold text-[#020B2D]">{data.doctorName} ({data.departmentName})</div>
              </div>
              <div className="flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-slate-400" />
                <span className="font-semibold">{data.appointmentDate}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                <span className="font-semibold">{data.slotTime} · {data.appointmentType === 'teleconsultation' ? 'Online Video' : 'In-Person'}</span>
              </div>
            </div>

            {data.queuePosition !== null && (
              <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-bold text-[#020B2D]">
                  <Users className="h-4 w-4 text-blue-700" />
                  Live Queue Position
                </div>
                <div className="text-lg font-bold tabular-nums text-blue-900">
                  #{data.queuePosition} <span className="text-xs font-normal text-slate-600">of {data.totalInQueue}</span>
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 text-[11px] text-slate-500">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              For your privacy, prescriptions and medical records are never displayed on public tracking links.
            </div>
          </div>
        ) : null}
      </main>
    </div>
  );
}
