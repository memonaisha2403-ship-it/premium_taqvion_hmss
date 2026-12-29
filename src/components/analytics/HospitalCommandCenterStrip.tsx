import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  BedDouble,
  ClipboardCheck,
  FlaskConical,
  MessageSquareWarning,
  QrCode,
  Users,
} from 'lucide-react';
import { getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { StatusChip } from '../ui';

/**
 * Hospital Command Center live operational pulse strip.
 * Reads real tenant-scoped records directly from the active HMS database.
 */
export function HospitalCommandCenterStrip() {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);

  const pulse = useMemo(() => {
    if (!session) return null;
    const db = getDb();
    const tid = session.tenantId;
    const isActive = (r: { tenantId: string; deletedAt: string | null }) =>
      r.tenantId === tid && r.deletedAt === null;

    const today = new Date().toISOString().slice(0, 10);
    const activeQueue = db.queueTokens.filter(
      (t) =>
        isActive(t) &&
        t.status !== 'completed' &&
        (t.createdAt || '').slice(0, 10) <= today
    ).length;

    const scopedBeds = db.beds.filter(isActive);
    const occupiedBeds = scopedBeds.filter((b) => b.status === 'occupied').length;
    const totalBeds = scopedBeds.length;

    const pendingDischarges = db.ipdAdmissions.filter(
      (a) =>
        isActive(a) &&
        (a.status === 'discharge_planned' || a.status === 'clearances_pending')
    ).length;

    const openOrders = db.clinicalOrders.filter(
      (o) => isActive(o) && o.status === 'ordered'
    ).length;

    const activeSmartIds = (db.patientQrCards ?? []).filter(
      (c) => isActive(c) && c.status === 'active'
    ).length;

    const openGrievances = db.grievanceTickets.filter(
      (g) => isActive(g) && g.status !== 'resolved'
    ).length;

    return {
      activeQueue,
      occupiedBeds,
      totalBeds,
      pendingDischarges,
      openOrders,
      activeSmartIds,
      openGrievances,
    };
  }, [session]);

  if (!session || !pulse) return null;

  const cards = [
    {
      label: 'Live OPD Queue',
      value: String(pulse.activeQueue),
      sub: 'Waiting / active',
      icon: Users,
      tone: 'text-[#020B2D]',
      to: '/waiting-room',
    },
    {
      label: 'Bed Occupancy',
      value: `${pulse.occupiedBeds}/${pulse.totalBeds}`,
      sub: 'Occupied / total',
      icon: BedDouble,
      tone: 'text-blue-700',
      to: '/ipd',
    },
    {
      label: 'Pending Discharges',
      value: String(pulse.pendingDischarges),
      sub: 'Clearance stage',
      icon: ClipboardCheck,
      tone: 'text-amber-700',
      to: '/ipd',
    },
    {
      label: 'Open Orders',
      value: String(pulse.openOrders),
      sub: 'Lab / imaging',
      icon: FlaskConical,
      tone: 'text-cyan-700',
      to: '/lis',
    },
    {
      label: 'Active Smart IDs',
      value: String(pulse.activeSmartIds),
      sub: 'Opaque QR cards',
      icon: QrCode,
      tone: 'text-emerald-700',
      to: '/patients',
    },
    {
      label: 'Open Grievances',
      value: String(pulse.openGrievances),
      sub: 'Needs attention',
      icon: MessageSquareWarning,
      tone: pulse.openGrievances > 0 ? 'text-red-700' : 'text-slate-700',
      to: '/support/grievance',
    },
  ];

  return (
    <section className="rounded-xl border border-[#0F1D4A]/15 bg-white p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-[#020B2D]" />
          <h2 className="text-sm font-bold text-[#020B2D]">
            Hospital Command Center — Live Operational Pulse
          </h2>
        </div>
        <StatusChip tone="green" label="Live Hospital Data" />
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <button
              key={c.label}
              type="button"
              onClick={() => navigate(c.to)}
              className="text-left rounded-lg border border-slate-200 bg-slate-50/70 hover:bg-slate-100/80 p-3 transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-slate-500">
                <span className="truncate">{c.label}</span>
                <Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </div>
              <div className={`mt-1 text-xl font-bold tabular-nums ${c.tone}`}>{c.value}</div>
              <div className="text-[10px] text-slate-500">{c.sub}</div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
