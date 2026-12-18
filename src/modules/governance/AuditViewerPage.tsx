import { useMemo, useState } from 'react';
import { Lock } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import type { AuditAction, AuditEvent } from '../../types/common';
import { formatISTDateTime } from '../../utils/format';
import { DataTable, StatusChip, type DataColumn, type StatusTone } from '../../components/ui';

const ACTION_TONE: Record<AuditAction, StatusTone> = {
  view: 'neutral',
  create: 'green',
  update: 'blue',
  approve: 'green',
  reject: 'red',
  sign: 'green',
  export: 'amber',
  print: 'blue',
  login: 'neutral',
  logout: 'neutral',
  role_switch: 'amber',
  break_glass: 'amber',
  access_denied: 'red',
};

export function AuditViewerPage() {
  const session = useAuthStore((s) => s.session)!;
  const [actionFilter, setActionFilter] = useState<AuditAction | 'all'>('all');

  const events = useMemo(
    () => api.audit.list(session, { action: actionFilter }),
    [session, actionFilter]
  );

  const columns: DataColumn<AuditEvent>[] = [
    {
      key: 'seq',
      header: '#',
      align: 'right',
      sortValue: (r) => r.sequence,
      csvValue: (r) => r.sequence,
      render: (r) => <span className="font-mono text-xs text-slate-500">{r.sequence}</span>,
    },
    {
      key: 'time',
      header: 'Timestamp (IST)',
      sortValue: (r) => r.timestamp,
      csvValue: (r) => formatISTDateTime(r.timestamp),
      render: (r) => <span className="font-mono text-xs whitespace-nowrap">{formatISTDateTime(r.timestamp)}</span>,
    },
    {
      key: 'actor',
      header: 'Actor & Role',
      sortValue: (r) => r.actorName,
      csvValue: (r) => `${r.actorName} (${r.actorRole})`,
      render: (r) => (
        <div>
          <div className="font-semibold text-[#020B2D]">{r.actorName}</div>
          <div className="text-[11px] text-slate-500">{r.actorRole}</div>
        </div>
      ),
    },
    {
      key: 'action',
      header: 'Action',
      sortValue: (r) => r.action,
      csvValue: (r) => r.action,
      render: (r) => <StatusChip tone={ACTION_TONE[r.action]} label={r.action} />,
    },
    {
      key: 'resource',
      header: 'Resource / Record',
      csvValue: (r) => `${r.resource}:${r.recordId}`,
      render: (r) => (
        <div className="font-mono text-xs">
          <div>{r.resource}</div>
          <div className="text-slate-400 text-[11px]">{r.recordId}</div>
        </div>
      ),
    },
    {
      key: 'summary',
      header: 'Summary & Reason',
      csvValue: (r) => (r.reason ? `${r.summary} | Reason: ${r.reason}` : r.summary),
      render: (r) => (
        <div className="text-xs max-w-md">
          <div className="text-[#020B2D]">{r.summary}</div>
          {r.reason && (
            <div className="mt-0.5 text-[11px] text-amber-800 font-medium">Reason: {r.reason}</div>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Immutable Audit Trail</h1>
          <p className="text-xs text-slate-600">
            Append-only log of logins, role switches, creates, updates, exports, prints, patient
            views, and blocked access attempts.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-[#020B2D]">
          <Lock className="h-3.5 w-3.5" />
          Append-only · Edit/Delete Disabled
        </span>
      </div>

      <DataTable
        rows={events}
        columns={columns}
        keyField={(r) => r.id}
        searchText={(r) => `${r.actorName} ${r.actorRole} ${r.resource} ${r.summary} ${r.reason ?? ''}`}
        searchPlaceholder="Search actor, resource, summary, reason..."
        exportFilename="taqvion-audit-log.csv"
        onExportLogged={(count) => api.audit.recordExport(session, 'audit', count)}
        toolbarExtra={
          <select
            aria-label="Filter by audit action"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value as AuditAction | 'all')}
            className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-[#020B2D]"
          >
            <option value="all">All Actions</option>
            <option value="view">view</option>
            <option value="create">create</option>
            <option value="update">update</option>
            <option value="approve">approve</option>
            <option value="break_glass">break_glass</option>
            <option value="access_denied">access_denied</option>
            <option value="export">export</option>
            <option value="print">print</option>
            <option value="login">login</option>
            <option value="role_switch">role_switch</option>
          </select>
        }
      />
    </div>
  );
}
