import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Plus, ShieldAlert } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { IpdStayRecord, PackageMaster } from '../../types/billing';
import type { Patient } from '../../types/patient';
import { formatINR, formatISTDate, rupeesToPaise } from '../../utils/format';
import { Button, Input, Select, StatusChip } from '../../components/ui';

interface AuditPackagesReportsPanelProps {
  mode: 'audit' | 'packages' | 'reports';
  patients: Patient[];
  ipdStays: IpdStayRecord[];
  packages: PackageMaster[];
  onRefresh: () => void;
}

export function AuditPackagesReportsPanel({
  mode,
  patients,
  ipdStays,
  packages,
  onRefresh,
}: AuditPackagesReportsPanelProps) {
  const { session, can } = useAuthStore();
  const [selectedStayId, setSelectedStayId] = useState(ipdStays[0]?.id || '');
  const [ledgerPatientId, setLedgerPatientId] = useState(patients[0]?.id || '');

  // New package form
  const [pkgCode, setPkgCode] = useState('');
  const [pkgName, setPkgName] = useState('');
  const [pkgScheme, setPkgScheme] = useState<PackageMaster['schemeType']>('hospital_package');
  const [pkgPrice, setPkgPrice] = useState('25000');
  const [pkgDays, setPkgDays] = useState('2');
  const [pkgInclusions, setPkgInclusions] = useState('Room stay, Surgeon fee, Routine nursing');
  const [pkgExclusions, setPkgExclusions] = useState('Implants, ICU stay, Blood products');

  const auditResult = useMemo(() => {
    if (!session || mode !== 'audit' || !selectedStayId) return null;
    try {
      return api.revenue.runPreDischargeAudit(session, selectedStayId);
    } catch {
      return null;
    }
  }, [session, mode, selectedStayId, ipdStays]);

  const ledgerData = useMemo(() => {
    if (!session || mode !== 'reports' || !ledgerPatientId) return null;
    return api.revenue.getPatientLedger(session, ledgerPatientId);
  }, [session, mode, ledgerPatientId]);

  const ageingData = useMemo(() => {
    if (!session || mode !== 'reports') return null;
    return api.revenue.getReceivablesAgeing(session);
  }, [session, mode]);

  const docRevenue = useMemo(() => {
    if (!session || mode !== 'reports') return [];
    return api.revenue.getDoctorRevenueReport(session);
  }, [session, mode]);

  if (!session) return null;

  if (mode === 'audit') {
    const stay = ipdStays.find((s) => s.id === selectedStayId);
    const handleCaptureAll = () => {
      if (!selectedStayId) return;
      try {
        const count = api.revenue.capturePreDischargeLeaks(session, selectedStayId);
        toast.success(`Posted ${count} missing leak charge(s) idempotently to patient account.`);
        onRefresh();
      } catch (e) {
        toast.error((e as Error).message);
      }
    };

    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="w-full max-w-md">
              <Select
                label="Select IPD Admission for Pre-Discharge Audit"
                value={selectedStayId}
                onChange={(e) => setSelectedStayId(e.target.value)}
                options={ipdStays.map((s) => ({
                  value: s.id,
                  label: `${s.ipdNumber} · ${s.patientName} (${s.wardName}, LOS ${s.expectedLosDays}d)`,
                }))}
              />
            </div>
            {auditResult && !auditResult.clean && can('billing.create') && (
              <Button variant="primary" size="sm" onClick={handleCaptureAll}>
                Post All {auditResult.leaks.length} Leak Charges ({formatINR(auditResult.totalEstimatedLeakPaise)})
              </Button>
            )}
          </div>

          {stay && auditResult && (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-bold text-[#020B2D]">{auditResult.patientName}</span> · {auditResult.patientUhid} ·{' '}
                  {stay.wardName} ({stay.bedCode}) · Attending: {stay.doctorName}
                </div>
                <div className="flex items-center gap-2">
                  <span>LOS: {auditResult.losDays}d · Bed Billed: {auditResult.billedBedDays}d</span>
                  <StatusChip
                    tone={auditResult.clean ? 'green' : 'red'}
                    label={auditResult.clean ? 'Audit Clean (No Leaks)' : `${auditResult.leaks.length} Leaks · ${formatINR(auditResult.totalEstimatedLeakPaise)}`}
                  />
                </div>
              </div>

              {auditResult.clean ? (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  <span>All bed days, MAR drugs, procedure consumables, and ordered investigations match billed charges.</span>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 rounded-lg border border-red-200 bg-red-50/40">
                  {auditResult.leaks.map((lk) => (
                    <div key={lk.suggestedSourceRef} className="p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="flex items-start gap-2.5">
                        <ShieldAlert className="h-4 w-4 text-red-600 mt-0.5 shrink-0" />
                        <div>
                          <div className="font-bold text-[#020B2D]">{lk.title}</div>
                          <div className="text-slate-600">
                            Expected: {lk.expectedDetail} · Billed: {lk.billedDetail}
                          </div>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[11px] uppercase text-slate-500">{lk.category.replace('_', ' ')}</div>
                        <div className="font-mono font-bold text-red-700 tabular-nums">
                          {formatINR(lk.estimatedLeakPaise)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (mode === 'packages') {
    const handleAddPackage = () => {
      try {
        const created = api.revenue.createPackage(session, {
          code: pkgCode,
          name: pkgName,
          schemeType: pkgScheme,
          packagePricePaise: rupeesToPaise(Number(pkgPrice) || 0),
          gstPercent: 0,
          stayDaysIncluded: Number(pkgDays) || 1,
          inclusions: pkgInclusions.split(',').map((s) => s.trim()).filter(Boolean),
          exclusions: pkgExclusions.split(',').map((s) => s.trim()).filter(Boolean),
        });
        toast.success(`Package ${created.code} added.`);
        setPkgCode('');
        setPkgName('');
        onRefresh();
      } catch (e) {
        toast.error((e as Error).message);
      }
    };

    return (
      <div className="space-y-5">
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
          <span>
            PM-JAY and State Health Scheme packages below are configurable placeholders marked <strong>UNVERIFIED</strong>. Verify official NHA HBP / State tariff schedules before production claim submission.
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {packages.map((pkg) => (
            <div key={pkg.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-[11px] text-slate-500">{pkg.code} · {pkg.stayDaysIncluded} Day(s)</div>
                  <div className="text-sm font-bold text-[#020B2D]">{pkg.name}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-bold tabular-nums text-[#020B2D]">
                    {formatINR(pkg.packagePricePaise)}
                  </div>
                  {pkg.isUnverifiedPlaceholder ? (
                    <StatusChip tone="amber" label="UNVERIFIED" />
                  ) : (
                    <StatusChip tone="blue" label="Hospital Pkg" />
                  )}
                </div>
              </div>
              {pkg.disclaimerNote && (
                <div className="rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
                  {pkg.disclaimerNote}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <div className="font-semibold text-emerald-800 mb-1">Inclusions</div>
                  <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
                    {pkg.inclusions.map((i) => <li key={i}>{i}</li>)}
                  </ul>
                </div>
                <div>
                  <div className="font-semibold text-red-800 mb-1">Exclusions</div>
                  <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
                    {pkg.exclusions.map((x) => <li key={x}>{x}</li>)}
                  </ul>
                </div>
              </div>
            </div>
          ))}
        </div>

        {can('billing.create') && (
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h3 className="text-sm font-bold text-[#020B2D]">Add Configurable Package / Scheme Placeholder</h3>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2.5">
              <Input label="Code" placeholder="PKG-01" value={pkgCode} onChange={(e) => setPkgCode(e.target.value)} />
              <Input label="Package Name" placeholder="Hernia Repair" value={pkgName} onChange={(e) => setPkgName(e.target.value)} />
              <Select
                label="Type"
                value={pkgScheme}
                onChange={(e) => setPkgScheme(e.target.value as PackageMaster['schemeType'])}
                options={[
                  { value: 'hospital_package', label: 'Hospital Package' },
                  { value: 'pmjay_unverified', label: 'PM-JAY (UNVERIFIED)' },
                  { value: 'state_scheme_unverified', label: 'State Scheme (UNVERIFIED)' },
                ]}
              />
              <Input label="Price (₹)" type="number" value={pkgPrice} onChange={(e) => setPkgPrice(e.target.value)} />
              <Input label="Stay Days" type="number" value={pkgDays} onChange={(e) => setPkgDays(e.target.value)} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Input label="Inclusions (comma-separated)" value={pkgInclusions} onChange={(e) => setPkgInclusions(e.target.value)} />
              <Input label="Exclusions (comma-separated)" value={pkgExclusions} onChange={(e) => setPkgExclusions(e.target.value)} />
            </div>
            <Button size="sm" variant="primary" leftIcon={<Plus className="h-3.5 w-3.5" />} onClick={handleAddPackage}>
              Save Package
            </Button>
          </div>
        )}
      </div>
    );
  }

  // Reports Mode: Ledger, Receivables Ageing, Doctor Revenue, CSV Export
  const handleDownloadCsv = () => {
    try {
      const csv = api.revenue.exportAccountingCsv(session);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `taqvion-accounting-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Accounting CSV exported.');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div>
          <h3 className="text-sm font-bold text-[#020B2D]">Accounting Export &amp; Receivables Ageing</h3>
          <p className="text-xs text-slate-500">Taxable value, GST, Net Payable, Credit Notes &amp; open AR buckets.</p>
        </div>
        {can('billing.export') && (
          <Button variant="primary" size="sm" leftIcon={<Download className="h-4 w-4" />} onClick={handleDownloadCsv}>
            Export Accounting CSV
          </Button>
        )}
      </div>

      {ageingData && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="text-xs text-slate-500">0–30 Days</div>
            <div className="mt-1 text-lg font-bold tabular-nums text-[#020B2D]">{formatINR(ageingData.buckets.d0_30)}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="text-xs text-slate-500">31–60 Days</div>
            <div className="mt-1 text-lg font-bold tabular-nums text-amber-700">{formatINR(ageingData.buckets.d31_60)}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="text-xs text-slate-500">61–90 Days</div>
            <div className="mt-1 text-lg font-bold tabular-nums text-amber-800">{formatINR(ageingData.buckets.d61_90)}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="text-xs text-slate-500">&gt; 90 Days</div>
            <div className="mt-1 text-lg font-bold tabular-nums text-red-700">{formatINR(ageingData.buckets.d90Plus)}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="text-xs text-slate-500">Total Open AR</div>
            <div className="mt-1 text-lg font-bold tabular-nums text-[#020B2D]">{formatINR(ageingData.buckets.total)}</div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#020B2D]">Patient Account Ledger</h3>
            <div className="w-64">
              <Select
                label=""
                value={ledgerPatientId}
                onChange={(e) => setLedgerPatientId(e.target.value)}
                options={patients.map((p) => ({ value: p.id, label: `${p.fullName} (${p.uhid})` }))}
              />
            </div>
          </div>
          {ledgerData && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Ref</th>
                      <th className="px-3 py-2">Particulars</th>
                      <th className="px-3 py-2 text-right">Debit</th>
                      <th className="px-3 py-2 text-right">Credit</th>
                      <th className="px-3 py-2 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {ledgerData.rows.map((r, i) => (
                      <tr key={i}>
                        <td className="px-3 py-2">{formatISTDate(r.date)}</td>
                        <td className="px-3 py-2 font-mono">{r.ref}</td>
                        <td className="px-3 py-2">{r.type}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{r.debitPaise ? formatINR(r.debitPaise) : '—'}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-emerald-700">{r.creditPaise ? formatINR(r.creditPaise) : '—'}</td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums">{formatINR(r.balancePaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="text-right text-xs font-bold text-[#020B2D] tabular-nums">
                Net Outstanding Balance: {formatINR(ledgerData.netBalancePaise)}
              </div>
            </>
          )}
        </div>

        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#020B2D]">Doctor-wise Billed Revenue</h3>
          <div className="divide-y divide-slate-100 text-xs">
            {docRevenue.map((d) => (
              <div key={d.doctorName} className="py-2.5 flex items-center justify-between">
                <div>
                  <div className="font-semibold text-[#020B2D]">{d.doctorName}</div>
                  <div className="text-slate-500">{d.billLineCount} billed line item(s)</div>
                </div>
                <div className="font-mono font-bold tabular-nums text-[#020B2D]">
                  {formatINR(d.netRevenuePaise)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
