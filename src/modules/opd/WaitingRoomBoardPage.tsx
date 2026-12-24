import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Maximize2 } from 'lucide-react';
import { api, clearDbCache, DB_STORAGE_KEY, OPD_BROADCAST_CHANNEL } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { Button, StatusChip } from '../../components/ui';
import { HospitalBrandMark } from '../../components/common/HospitalBrandMark';

export function WaitingRoomBoardPage() {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);
  const [tick, setTick] = useState(0);
  const [clock, setClock] = useState(() =>
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(new Date())
  );

  // Live clock + cross-tab storage & BroadcastChannel sync
  useEffect(() => {
    const timer = window.setInterval(() => {
      setClock(
        new Intl.DateTimeFormat('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: true,
        }).format(new Date())
      );
    }, 1000);

    const onStorage = (e: StorageEvent) => {
      if (e.key === DB_STORAGE_KEY) {
        clearDbCache();
        setTick((x) => x + 1);
      }
    };
    window.addEventListener('storage', onStorage);

    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel(OPD_BROADCAST_CHANNEL);
      ch.onmessage = () => {
        clearDbCache();
        setTick((x) => x + 1);
      };
    }

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('storage', onStorage);
      ch?.close();
    };
  }, []);

  const boardGroups = useMemo(() => {
    void tick;
    if (!session) return [];
    const tokens = api.opd.getQueueBoard(session);
    const schedules = api.opd.getBookableSchedules(session, session.branchId);
    return schedules.map((sch) => {
      const docTokens = tokens.filter(
        (t) => t.doctorId === sch.doctorId && t.status !== 'completed'
      );
      const serving = docTokens.find((t) => t.status === 'in_consultation') ?? null;
      const waiting = docTokens.filter((t) => t.id !== serving?.id);
      return { schedule: sch, serving, waiting };
    });
  }, [session, tick]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
  };

  if (!session) return null;

  return (
    <div className="min-h-screen bg-[#020B2D] text-white p-6 flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/15 pb-4">
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<ArrowLeft className="h-4 w-4" />}
            onClick={() => navigate('/waiting-room')}
          >
            Back to Desk
          </Button>
          <HospitalBrandMark size="md" showName={false} />
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
              Live Digital Waiting-Room Display
            </h1>
            <p className="text-xs text-[#12D9FF]">
              Priority order: Emergency → Senior Citizen (60+) → Follow-up → Routine · Auto-updates live
            </p>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="font-mono text-lg sm:text-xl font-bold tabular-nums text-[#12D9FF]">
            {clock} IST
          </div>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<Maximize2 className="h-4 w-4" />}
            onClick={toggleFullscreen}
          >
            Fullscreen TV
          </Button>
        </div>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5 flex-1">
        {boardGroups.map(({ schedule, serving, waiting }) => (
          <div
            key={schedule.id}
            className="rounded-xl border border-white/15 bg-white text-[#020B2D] flex flex-col overflow-hidden"
          >
            <div className="bg-[#0F1D4A] text-white px-5 py-3.5 flex items-center justify-between">
              <div>
                <div className="text-base font-bold">{schedule.doctorName}</div>
                <div className="text-xs text-slate-300">{schedule.departmentName}</div>
              </div>
              <div className="rounded-lg bg-[#12D9FF]/20 border border-[#12D9FF]/40 px-3 py-1 font-mono text-sm font-bold text-[#12D9FF]">
                {schedule.roomNumber}
              </div>
            </div>

            {/* Now Serving */}
            <div className="border-b border-slate-200 bg-emerald-50/70 px-5 py-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                Now Serving
              </div>
              {serving ? (
                <div className="mt-1 flex items-center justify-between">
                  <span className="font-mono text-3xl font-bold text-[#020B2D]">
                    {serving.tokenNumber}
                  </span>
                  <div className="text-right">
                    <div className="text-sm font-bold text-[#020B2D]">{serving.patientName}</div>
                    <div className="font-mono text-xs text-slate-500">{serving.patientUhid}</div>
                  </div>
                </div>
              ) : (
                <div className="mt-1 text-sm text-slate-500">Calling next patient shortly</div>
              )}
            </div>

            {/* Waiting Queue */}
            <div className="p-4 flex-1 space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Up Next ({waiting.length})
              </div>
              {waiting.length === 0 ? (
                <div className="text-xs text-slate-400 py-4">No patients waiting in queue</div>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {waiting.map((tok) => (
                    <li key={tok.id} className="py-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-base font-bold text-[#020B2D]">
                          {tok.tokenNumber}
                        </span>
                        <div>
                          <div className="text-xs font-semibold text-[#020B2D]">
                            {tok.patientName}
                          </div>
                          <div className="text-[10px] uppercase text-slate-500">
                            {tok.priority.replace('_', ' ')}
                          </div>
                        </div>
                      </div>
                      <StatusChip
                        tone={tok.status === 'triaged' ? 'green' : 'amber'}
                        label={tok.status === 'triaged' ? 'Triaged' : 'Arrived'}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
