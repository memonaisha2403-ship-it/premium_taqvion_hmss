import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Database, ExternalLink, RefreshCw } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import type { DataQualityCategory } from '../../types/step9';
import { formatISTDateTime } from '../../utils/format';
import { Button, ErrorState, Input, StatusChip } from '../../components/ui';

export function DataQualityPage() {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);
  const [tick, setTick] = useState(0);
  const [category, setCategory] = useState<'all' | DataQualityCategory>('all');
  const [query, setQuery] = useState('');

  const data = useMemo(() => {
    void tick;
    if (!session) return { error: 'Not signed in' };
    try {
      const report = api.dataQuality.getReport(session);
      return { report, error: null };
    } catch (err) {
      return { report: null, error: err instanceof Error ? err.message : 'Unable to scan data quality' };
    }
  }, [session, tick]);

  if (!session) return null;
  if (data.error || !data.report) {
    return <ErrorState title="Data Quality Dashboard Unavailable" message={data.error ?? 'Unknown error'} />;
  }

  const { report } = data;
  const filtered = report.issues.filter((i) => {
    if (category !== 'all' && i.category !== category) return false;
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return (
      i.title.toLowerCase().includes(q) ||
      i.detail.toLowerCase().includes(q) ||
      i.recordRef.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Database className="h-5 w-5" />
            Data Quality &amp; Exception Monitor
          </h1>
          <p className="text-xs text-slate-600">
            Detects missing mandatory demographics/ICD-10 fields, orphan/unbilled charges, and stuck operational statuses. Last scanned: {formatISTDateTime(report.scannedAt)}
          </p>
        </div>

        <Button variant="outline" size="sm" leftIcon={<RefreshCw className="h-4 w-4" />} onClick={() => setTick((t) => t + 1)}>
          Re-scan Branch
        </Button>
      </div>

      {/* Category Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => setCategory('all')}
          className={`text-left rounded-xl border p-4 cursor-pointer ${
            category === 'all' ? 'border-[#020B2D] bg-white ring-1 ring-[#020B2D]' : 'border-slate-200 bg-white'
          }`}
        >
          <div className="text-xs text-slate-500">Total Exceptions</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{report.counts.total}</div>
        </button>
        <button
          type="button"
          onClick={() => setCategory('missing_fields')}
          className={`text-left rounded-xl border p-4 cursor-pointer ${
            category === 'missing_fields' ? 'border-[#020B2D] bg-white ring-1 ring-[#020B2D]' : 'border-slate-200 bg-white'
          }`}
        >
          <div className="text-xs text-slate-500">Missing Required Fields</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-700">{report.counts.missingFields}</div>
        </button>
        <button
          type="button"
          onClick={() => setCategory('orphan_charges')}
          className={`text-left rounded-xl border p-4 cursor-pointer ${
            category === 'orphan_charges' ? 'border-[#020B2D] bg-white ring-1 ring-[#020B2D]' : 'border-slate-200 bg-white'
          }`}
        >
          <div className="text-xs text-slate-500">Orphan / Stale Charges</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-red-700">{report.counts.orphanCharges}</div>
        </button>
        <button
          type="button"
          onClick={() => setCategory('stuck_statuses')}
          className={`text-left rounded-xl border p-4 cursor-pointer ${
            category === 'stuck_statuses' ? 'border-[#020B2D] bg-white ring-1 ring-[#020B2D]' : 'border-slate-200 bg-white'
          }`}
        >
          <div className="text-xs text-slate-500">Stuck Workflow Statuses</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{report.counts.stuckStatuses}</div>
        </button>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
        <div className="max-w-md">
          <Input
            label="Filter Exceptions"
            placeholder="Search UHID, charge ref, accession..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {filtered.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-600 flex flex-col items-center gap-2">
            <CheckCircle2 className="h-6 w-6 text-emerald-600" />
            <span>No data-quality exceptions in this category.</span>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filtered.map((issue) => (
              <div key={issue.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertCircle
                      className={`h-4 w-4 shrink-0 ${
                        issue.severity === 'high' ? 'text-red-600' : issue.severity === 'medium' ? 'text-amber-600' : 'text-slate-500'
                      }`}
                    />
                    <span className="font-bold text-[#020B2D]">{issue.title}</span>
                    <StatusChip
                      tone={issue.severity === 'high' ? 'red' : issue.severity === 'medium' ? 'amber' : 'neutral'}
                      label={issue.severity}
                    />
                    <span className="font-mono text-[11px] text-slate-500">{issue.entityType}: {issue.recordRef}</span>
                  </div>
                  <div className="text-slate-600">{issue.detail}</div>
                  <div className="text-[11px] text-emerald-800 font-medium">Recommended: {issue.recommendedAction}</div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
                  onClick={() => navigate(issue.route)}
                >
                  Open Record
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
