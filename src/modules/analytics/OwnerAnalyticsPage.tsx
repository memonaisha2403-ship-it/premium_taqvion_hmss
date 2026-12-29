import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3,
  CalendarClock,
  Download,
  ExternalLink,
  Info,
  Lock,
  Play,
  Printer,
  ShieldAlert,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { OwnerKpiMetric, ScheduledReportConfig } from '../../types/step9';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { Button, ErrorState, Input, Modal, Select, StatusChip } from '../../components/ui';
import { HospitalCommandCenterStrip } from '../../components/analytics/HospitalCommandCenterStrip';

export function OwnerAnalyticsPage() {
  const navigate = useNavigate();
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [periodDays, setPeriodDays] = useState(30);
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | OwnerKpiMetric['category']>('ALL');
  const [selectedKpi, setSelectedKpi] = useState<OwnerKpiMetric | null>(null);
  const [tick, setTick] = useState(0);

  // Scheduled report form
  const [schName, setSchName] = useState('');
  const [schType, setSchType] = useState<ScheduledReportConfig['reportType']>('owner_kpi_summary');
  const [schCadence, setSchCadence] = useState<ScheduledReportConfig['cadence']>('weekly');
  const [schFormat, setSchFormat] = useState<ScheduledReportConfig['format']>('csv');
  const [schRecipients, setSchRecipients] = useState(session?.userEmail ?? '');

  const data = useMemo(() => {
    void tick;
    if (!session) return { error: 'Not authenticated' };
    try {
      const snapshot = api.analytics.getOwnerDashboard(session, periodDays);
      const schedules = api.analytics.listScheduledReports(session);
      return { snapshot, schedules, error: null };
    } catch (err) {
      return { snapshot: null, schedules: [], error: err instanceof Error ? err.message : 'Unable to load KPIs' };
    }
  }, [session, periodDays, tick]);

  const refresh = () => setTick((t) => t + 1);

  if (!session) return null;
  if (data.error || !data.snapshot) {
    return <ErrorState title="Owner Dashboard Unavailable" message={data.error ?? 'Unknown error'} />;
  }

  const { snapshot, schedules } = data;
  const filteredKpis =
    categoryFilter === 'ALL'
      ? snapshot.kpis
      : snapshot.kpis.filter((k) => k.category === categoryFilter);

  const handleExportCsv = () => {
    try {
      const csv = api.analytics.exportOwnerReportCsv(session, periodDays);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `taqvion-owner-kpis-${periodDays}d.csv`;
      a.click();
      URL.revokeObjectURL(url);
      pushToast({ variant: 'success', title: 'CSV exported', message: `${snapshot.kpis.length} KPIs downloaded` });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Export denied', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleCreateSchedule = () => {
    try {
      api.analytics.createScheduledReport(session, {
        name: schName,
        reportType: schType,
        cadence: schCadence,
        format: schFormat,
        recipients: schRecipients,
      });
      setSchName('');
      pushToast({ variant: 'success', title: 'Scheduled report saved' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Save failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleRunNow = (id: string) => {
    try {
      const rec = api.analytics.triggerScheduledReport(session, id);
      pushToast({ variant: 'success', title: `Ran "${rec.name}" (${rec.format.toUpperCase()})` });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Run failed', message: err instanceof Error ? err.message : '' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-[#020B2D]" />
            Owner Executive Analytics (15 Live KPIs)
          </h1>
          <p className="text-xs text-slate-600">
            Every metric reconciles live with source operational records, displays numerator/denominator rules, and enforces role permissions on drill-through.
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-2">
          <div className="w-36">
            <Select
              aria-label="Period window"
              value={String(periodDays)}
              onChange={(e) => setPeriodDays(Number(e.target.value))}
              options={[
                { value: '7', label: 'Last 7 Days' },
                { value: '30', label: 'Last 30 Days' },
                { value: '90', label: 'Last 90 Days' },
              ]}
            />
          </div>
          {can('owner_analytics.export') && (
            <>
              <Button variant="outline" size="sm" leftIcon={<Download className="h-4 w-4" />} onClick={handleExportCsv}>
                Export CSV
              </Button>
              <Button variant="outline" size="sm" leftIcon={<Printer className="h-4 w-4" />} onClick={() => window.print()}>
                Print PDF
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Live Hospital Command Center Operational Pulse */}
      <HospitalCommandCenterStrip />

      {/* Category Filter */}
      <div className="no-print flex flex-wrap gap-1.5 rounded-lg bg-slate-200/70 p-1 w-fit">
        {(['ALL', 'Revenue', 'Clinical & Bed', 'OPD & Diagnostics', 'Quality & People'] as const).map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategoryFilter(cat)}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              categoryFilter === cat ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            {cat === 'ALL' ? `All KPIs (${snapshot.kpis.length})` : cat}
          </button>
        ))}
      </div>

      {/* 15 KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {filteredKpis.map((kpi) => (
          <div key={kpi.id} className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between space-y-3">
            <div>
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500">{kpi.category}</span>
                {kpi.drilldownRestricted ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
                    <Lock className="h-3 w-3" /> Restricted Drilldown
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setSelectedKpi(kpi)}
                    className="text-[11px] font-semibold text-[#020B2D] hover:underline cursor-pointer"
                  >
                    Drill-through ({kpi.drilldownRows.length}) →
                  </button>
                )}
              </div>

              <h2 className="mt-1 text-sm font-bold text-[#020B2D]">{kpi.title}</h2>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-[#020B2D]">
                {kpi.formattedValue}
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-[11px] text-slate-700 space-y-1">
              <div className="font-semibold text-[#020B2D] flex items-center gap-1">
                <Info className="h-3.5 w-3.5 shrink-0" /> KPI Formula &amp; Inclusion Rules
              </div>
              <div>
                <strong>Numerator:</strong> {kpi.numeratorLabel} ({kpi.unit === 'INR' ? formatINR(kpi.numeratorValue) : kpi.numeratorValue})
              </div>
              <div>
                <strong>Denominator:</strong> {kpi.denominatorLabel} ({kpi.unit === 'INR' && kpi.id === 'department_revenue' ? formatINR(kpi.denominatorValue) : kpi.denominatorValue})
              </div>
              <div className="text-slate-500">{kpi.inclusionRules}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Charts: Department Revenue & Doctor Productivity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-bold text-[#020B2D] mb-4">Department Charge Revenue (INR)</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={snapshot.departmentRevenue}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="department" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip />
                <Bar dataKey="amountInr" name="Billed (INR)" fill="#020B2D" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-bold text-[#020B2D] mb-4">Doctor Productivity (Encounters)</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={snapshot.doctorProductivity}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="doctorName" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip />
                <Bar dataKey="encounters" name="Encounters" fill="#12D9FF" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Scheduled Exports */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
            <CalendarClock className="h-4 w-4" /> Scheduled Report Exports (CSV &amp; PDF)
          </h3>
        </div>

        {can('owner_analytics.export') && (
          <div className="no-print grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end bg-slate-50 border border-slate-200 rounded-lg p-3">
            <div className="sm:col-span-2">
              <Input label="Schedule Name" value={schName} onChange={(e) => setSchName(e.target.value)} placeholder="Weekly Executive Digest" />
            </div>
            <Select
              label="Report"
              value={schType}
              onChange={(e) => setSchType(e.target.value as ScheduledReportConfig['reportType'])}
              options={[
                { value: 'owner_kpi_summary', label: 'Owner KPI Summary' },
                { value: 'revenue_reconciliation', label: 'Revenue Reconciliation' },
                { value: 'data_quality_audit', label: 'Data Quality Audit' },
              ]}
            />
            <Select
              label="Cadence"
              value={schCadence}
              onChange={(e) => setSchCadence(e.target.value as ScheduledReportConfig['cadence'])}
              options={[
                { value: 'daily', label: 'Daily' },
                { value: 'weekly', label: 'Weekly' },
                { value: 'monthly', label: 'Monthly' },
              ]}
            />
            <Select
              label="Format"
              value={schFormat}
              onChange={(e) => setSchFormat(e.target.value as ScheduledReportConfig['format'])}
              options={[
                { value: 'csv', label: 'CSV' },
                { value: 'pdf', label: 'PDF' },
              ]}
            />
            <div className="flex gap-2 items-end">
              <Input label="Recipients" value={schRecipients} onChange={(e) => setSchRecipients(e.target.value)} />
              <Button variant="primary" size="sm" onClick={handleCreateSchedule}>Add</Button>
            </div>
          </div>
        )}

        <div className="divide-y divide-slate-100">
          {schedules.map((sch) => (
            <div key={sch.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <div className="font-bold text-[#020B2D]">{sch.name}</div>
                <div className="text-slate-600">
                  {sch.cadence.toUpperCase()} · {sch.format.toUpperCase()} · To: {sch.recipients} · Last run:{' '}
                  {sch.lastRunAt ? formatISTDateTime(sch.lastRunAt) : 'Never'}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <StatusChip tone={sch.isActive ? 'green' : 'neutral'} label={sch.isActive ? 'active' : 'paused'} />
                {can('owner_analytics.export') && (
                  <Button variant="outline" size="sm" leftIcon={<Play className="h-3.5 w-3.5" />} onClick={() => handleRunNow(sch.id)}>
                    Run Now
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Drill-through Modal */}
      <Modal
        open={Boolean(selectedKpi)}
        onClose={() => setSelectedKpi(null)}
        title={selectedKpi ? `${selectedKpi.title} — Source Drill-Through` : ''}
        maxWidthClass="max-w-3xl"
      >
        {selectedKpi && (
          <div className="space-y-3 text-xs">
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <strong>Formula:</strong> {selectedKpi.numeratorLabel} / {selectedKpi.denominatorLabel}
              <div className="text-slate-500 mt-1">{selectedKpi.inclusionRules}</div>
            </div>

            {selectedKpi.drilldownRestricted ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900 flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>
                  Source row drill-through requires permission <code className="font-mono font-bold">{selectedKpi.requiredPermission}</code>.
                </span>
              </div>
            ) : selectedKpi.drilldownRows.length === 0 ? (
              <p className="text-slate-500">No source records in the selected window.</p>
            ) : (
              <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {selectedKpi.drilldownRows.map((row) => (
                  <div key={row.id} className="p-2.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-bold text-[#020B2D]">{row.label}</div>
                      <div className="text-slate-500">{row.secondary} {row.date ? `· ${row.date}` : ''}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold text-[#020B2D]">{row.metricDisplay}</span>
                      {row.route && (
                        <Button variant="outline" size="sm" onClick={() => navigate(row.route!)} leftIcon={<ExternalLink className="h-3 w-3" />}>
                          Open
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
