import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  CalendarClock,
  LogOut,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Button } from '../../components/ui';
import { DEMO_PANEL_MAP, getDemoPanelById } from '../../data/demoPanels';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { DemoPanelDefinition } from '../../types/demoAccess';

const CATEGORY_ORDER: DemoPanelDefinition['category'][] = [
  'Management',
  'Clinical',
  'Diagnostics',
  'Operations',
  'Support',
  'Patient',
];

function formatExpiryLabel(expiresAt: string | null | undefined): string {
  if (!expiresAt) return 'No expiry (active until revoked)';
  const d = new Date(expiresAt);
  if (Number.isNaN(d.getTime())) return 'Active';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }) + ' IST';
}

export function DemoPanelSelectorPage() {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);
  const switchDemoPanelAsync = useAuthStore((s) => s.switchDemoPanelAsync);
  const logout = useAuthStore((s) => s.logout);
  const pushToast = useToastStore((s) => s.push);
  const [launchingId, setLaunchingId] = useState<string | null>(null);

  const allowedIds = (session?.demoAllowedPanels ?? []).filter((id) => Boolean(DEMO_PANEL_MAP[id]));
  const panels = allowedIds
    .map((id) => getDemoPanelById(id))
    .filter((p): p is DemoPanelDefinition => Boolean(p));

  const grouped = CATEGORY_ORDER.map((cat) => ({
    category: cat,
    items: panels.filter((p) => p.category === cat),
  })).filter((g) => g.items.length > 0);

  const handleOpenPanel = async (panel: DemoPanelDefinition) => {
    setLaunchingId(panel.id);
    try {
      const { defaultRoute } = await switchDemoPanelAsync(panel.id);
      navigate(defaultRoute);
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Cannot open panel',
        message: err instanceof Error ? err.message : 'Unable to switch demo panel.',
      });
    } finally {
      setLaunchingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-[#020B2D] p-6 text-white shadow-sm">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="mb-2 inline-flex items-center gap-1.5 rounded-md bg-[#12D9FF]/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-[#12D9FF]">
              <Sparkles className="h-3.5 w-3.5" />
              <span>DEMO ENVIRONMENT</span>
            </div>
            <h1 className="text-xl font-bold tracking-tight">
              Welcome, {session?.demoClientName || session?.userName}
            </h1>
            <p className="mt-1 text-xs text-slate-300">
              {session?.demoOrganizationName
                ? `${session.demoOrganizationName} · `
                : ''}
              Select any authorized demo panel below. All records shown belong to an isolated synthetic demo hospital.
            </p>
          </div>
          <div className="flex flex-col items-start gap-2 md:items-end shrink-0">
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-slate-200">
              <CalendarClock className="h-3.5 w-3.5 text-[#12D9FF]" />
              <span>Valid until: {formatExpiryLabel(session?.demoExpiresAt)}</span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="border-white/25 bg-white/10 text-white hover:bg-white/20"
              leftIcon={<LogOut className="h-3.5 w-3.5" />}
              onClick={() => logout('demo_user_logout')}
            >
              Exit Demo
            </Button>
          </div>
        </div>
      </div>

      {panels.length === 0 ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-center text-sm text-amber-900">
          You do not have permission to access any demo panel. Please contact TAQVION support.
        </div>
      ) : (
        <div className="space-y-6">
          {grouped.map((group) => (
            <section key={group.category} className="space-y-3">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                {group.category} Panels
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {group.items.map((panel) => {
                  const isActive = session?.demoActivePanel === panel.id;
                  const isBusy = launchingId === panel.id;
                  return (
                    <button
                      key={panel.id}
                      type="button"
                      disabled={Boolean(launchingId)}
                      onClick={() => void handleOpenPanel(panel)}
                      className={`group flex flex-col justify-between rounded-xl border p-4 text-left transition-all cursor-pointer disabled:opacity-60 ${
                        isActive
                          ? 'border-[#020B2D] bg-white shadow-sm ring-1 ring-[#020B2D]/10'
                          : 'border-slate-200 bg-white hover:border-[#020B2D] hover:shadow-sm'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold text-[#020B2D]">{panel.label}</span>
                          {isActive && (
                            <span className="rounded-md bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                              Active
                            </span>
                          )}
                        </div>
                        <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                          {panel.description}
                        </p>
                      </div>
                      <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs font-semibold text-[#020B2D]">
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                          Authorized
                        </span>
                        <span className="inline-flex items-center gap-1 group-hover:translate-x-0.5 transition-transform">
                          {isBusy ? 'Opening...' : 'Open Panel'}
                          <ArrowRight className="h-3.5 w-3.5" />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
