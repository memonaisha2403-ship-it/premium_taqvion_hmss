import { useMemo } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { DataTable, type DataColumn } from '../../components/ui';

export function OpdReportsPage() {
  const session = useAuthStore((s) => s.session)!;
  const report = useMemo(() => api.opd.getOpdReports(session), [session]);

  type DocUtilRow = (typeof report.doctorUtilisation)[number];
  const columns: DataColumn<DocUtilRow>[] = [
    { key: 'doc', header: 'Doctor', sortValue: (r) => r.doctorName, csvValue: (r) => r.doctorName, render: (r) => <span className="font-semibold">{r.doctorName}</span> },
    { key: 'dept', header: 'Department', csvValue: (r) => r.departmentName, render: (r) => r.departmentName },
    { key: 'booked', header: 'Booked', align: 'right', sortValue: (r) => r.booked, csvValue: (r) => r.booked, render: (r) => r.booked },
    { key: 'completed', header: 'Completed', align: 'right', sortValue: (r) => r.completed, csvValue: (r) => r.completed, render: (r) => r.completed },
    { key: 'cap', header: 'Daily Slot Cap', align: 'right', csvValue: (r) => r.dailySlotCapacity, render: (r) => r.dailySlotCapacity },
    { key: 'util', header: 'Utilisation %', align: 'right', sortValue: (r) => r.utilisationPct, csvValue: (r) => `${r.utilisationPct}%`, render: (r) => <span className="font-mono font-bold">{r.utilisationPct}%</span> },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#020B2D]">OPD Operational Reports</h1>
        <p className="text-xs text-slate-600">
          Waiting time (arrival to consultation start), doctor slot utilisation, no-show rate, and
          booking channel mix.
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Average Wait Time</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {report.avgWaitMinutes} min
          </div>
          <div className="text-[11px] text-slate-500">Arrival → Consultation Start</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Appointments</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {report.totalAppointments}
          </div>
          <div className="text-[11px] text-slate-500">Across all OPD sources</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">No-Show Rate</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {report.noShowRatePct}%
          </div>
          <div className="text-[11px] text-slate-500">{report.noShowCount} missed visit(s)</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Active Doctors</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {report.doctorUtilisation.length}
          </div>
          <div className="text-[11px] text-slate-500">With configured OPD slots</div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-bold text-[#020B2D] mb-4">Booking Source Breakdown</h2>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={report.sourceBreakdown}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="source" tick={{ fontSize: 12, fill: '#475569' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#475569' }} />
                <Tooltip />
                <Bar dataKey="count" name="Appointments" fill="#020B2D" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-bold text-[#020B2D] mb-4">Doctor Utilisation (%)</h2>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={report.doctorUtilisation}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="doctorName" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis unit="%" tick={{ fontSize: 12, fill: '#475569' }} />
                <Tooltip />
                <Bar dataKey="utilisationPct" name="Utilisation %" fill="#12D9FF" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <DataTable
        rows={report.doctorUtilisation}
        columns={columns}
        keyField={(r) => r.doctorId}
        exportFilename="opd-doctor-utilisation.csv"
        onExportLogged={(c) => api.audit.recordExport(session, 'opd_reports', c)}
      />
    </div>
  );
}
