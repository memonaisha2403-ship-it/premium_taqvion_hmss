import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, CircleDashed } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { Button, StatusChip } from '../../components/ui';
import { CloudMigrationCard } from '../../components/admin/CloudMigrationCard';

export function SetupChecklistPage() {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session)!;
  const items = useMemo(() => api.admin.getSetupChecklist(session), [session]);
  const completed = items.filter((i) => i.completed).length;
  const pct = items.length > 0 ? Math.round((completed / items.length) * 100) : 0;

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Hospital Setup-Completeness Checklist</h1>
          <p className="text-xs text-slate-600">
            Live verification of branches, departments, beds, staff RBAC, service tariffs,
            numbering, and letterhead.
          </p>
        </div>
        <StatusChip
          tone={pct === 100 ? 'green' : 'amber'}
          label={`${completed} of ${items.length} complete (${pct}%)`}
        />
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between text-xs font-semibold mb-2">
          <span>Go-Live Readiness</span>
          <span className="tabular-nums">{pct}%</span>
        </div>
        <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
          <div className="h-full bg-[#020B2D] transition-all" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
        {items.map((item) => (
          <div key={item.key} className="p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              {item.completed ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-600 mt-0.5 shrink-0" />
              ) : (
                <CircleDashed className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
              )}
              <div>
                <div className="text-sm font-bold text-[#020B2D]">{item.title}</div>
                <div className="text-xs text-slate-600">{item.description}</div>
                <div className="mt-1 font-mono text-[11px] text-slate-500">{item.metricLabel}</div>
              </div>
            </div>
            <Button
              variant={item.completed ? 'outline' : 'primary'}
              size="sm"
              leftIcon={<ArrowRight className="h-3.5 w-3.5" />}
              onClick={() => navigate(item.route)}
            >
              {item.completed ? 'Review' : 'Complete'}
            </Button>
          </div>
        ))}
      </div>

      <CloudMigrationCard />
    </div>
  );
}
