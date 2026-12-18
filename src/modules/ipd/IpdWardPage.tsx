import { useMemo, useState } from 'react';
import { ArrowRightLeft, BedDouble, ClipboardCheck, Pill, Plus, ShieldAlert } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { BedStatus } from '../../types/tenant';
import type { IpdAdmission } from '../../types/ipd';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { Button, Input, Modal, Select, StatusChip, type StatusTone } from '../../components/ui';
import { AdmitPatientModal } from './AdmitPatientModal';
import { InpatientChartModal, type ChartTab } from './InpatientChartModal';
import { DischargeReadinessModal, formatElapsedTimer } from './DischargeReadinessModal';

type IpdTab = 'beds' | 'patients' | 'nursing' | 'discharge';

const BED_TONE: Record<BedStatus, StatusTone> = {
  available: 'green',
  occupied: 'blue',
  reserved: 'amber',
  cleaning: 'amber',
  maintenance: 'red',
  blocked: 'neutral',
};

export function IpdWardPage() {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<IpdTab>('beds');
  const [wardFilter, setWardFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAdmit, setShowAdmit] = useState(false);
  const [preselectBedId, setPreselectBedId] = useState<string | undefined>();
  const [chartTarget, setChartTarget] = useState<{ admissionId: string; tab: ChartTab } | null>(null);
  const [dischargeAdmId, setDischargeAdmId] = useState<string | null>(null);

  // Transfer request modal
  const [transferAdm, setTransferAdm] = useState<IpdAdmission | null>(null);
  const [transferToBedId, setTransferToBedId] = useState('');
  const [transferReason, setTransferReason] = useState('');

  const data = useMemo(() => {
    if (!session) return null;
    const board = api.ipd.getBedBoard(session, session.branchId);
    const admissions = api.ipd.listAdmissions(session);
    const wardDash = api.nursing.getWardDashboard(session);
    const activeAdmissions = admissions.filter((a) => a.status !== 'discharged');
    const clearancesMap = new Map(
      activeAdmissions.map((a) => [a.id, api.ipd.getAdmissionDetail(session, a.id).clearances])
    );
    const sbarFeed = activeAdmissions
      .flatMap((a) => api.ipd.getAdmissionDetail(session, a.id).sbarHandovers)
      .sort((a, b) => b.handedOverAt.localeCompare(a.handedOverAt));
    return { board, admissions, activeAdmissions, wardDash, clearancesMap, sbarFeed };
  }, [session, tick]);

  if (!session || !data) return null;
  const refresh = () => setTick((t) => t + 1);

  const availableBeds = data.board.beds.filter((x) => !x.occupant && x.bed.status === 'available').map((x) => x.bed);
  const pendingTransfers = data.board.transfers.filter((t) => t.status === 'pending_approval');
  const wards = Array.from(new Set(data.board.beds.map((x) => x.bed.wardName)));

  const filteredBeds = data.board.beds.filter((x) => (wardFilter ? x.bed.wardName === wardFilter : true));
  const filteredAdmissions = data.admissions.filter((a) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      a.patientName.toLowerCase().includes(q) ||
      a.patientUhid.toLowerCase().includes(q) ||
      a.ipdNumber.toLowerCase().includes(q) ||
      a.bedCode.toLowerCase().includes(q)
    );
  });

  const handleBedStatusChange = (bedId: string, status: BedStatus) => {
    try {
      api.ipd.updateBedStatus(session, bedId, status);
      toast.success(`Bed status updated to "${status}".`);
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleRequestTransfer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferAdm) return;
    const toId = transferToBedId || availableBeds[0]?.id;
    if (!toId) {
      toast.error('No available target bed for transfer.');
      return;
    }
    try {
      api.ipd.requestBedTransfer(session, transferAdm.id, toId, transferReason);
      toast.success(`Bed transfer requested for ${transferAdm.patientName}.`);
      setTransferAdm(null);
      setTransferReason('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleDecideTransfer = (transferId: string, approve: boolean) => {
    try {
      api.ipd.decideBedTransfer(session, transferId, approve);
      toast.success(approve ? 'Bed transfer approved & beds updated.' : 'Bed transfer rejected.');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleAckSbar = (id: string) => {
    try {
      api.nursing.acknowledgeSbarHandover(session, id);
      toast.success('Shift SBAR handover acknowledged.');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">IPD &amp; Nursing Station</h1>
          <p className="text-xs text-slate-600">
            Live Bed Board · Ward Census · MAR &amp; Vitals/I&amp;O · Daily Accrual · Discharge-Readiness Clearances
          </p>
        </div>
        {can('ipd.create') && (
          <Button
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => {
              setPreselectBedId(undefined);
              setShowAdmit(true);
            }}
          >
            Admit Patient
          </Button>
        )}
      </div>

      {/* Ward Census & KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Active Inpatients</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{data.activeAdmissions.length}</div>
          <div className="text-[11px] text-slate-500">Branch admissions</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Available / Total Beds</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {availableBeds.length} / {data.board.beds.length}
          </div>
          <div className="text-[11px] text-slate-500">Live branch capacity</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Due MAR Doses Today</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-700">{data.wardDash.dueMedications.length}</div>
          <div className="text-[11px] text-slate-500 tabular-nums">{data.wardDash.completedDosesToday} administered today</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Pending Transfers</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{pendingTransfers.length}</div>
          <div className="text-[11px] text-slate-500">Awaiting approval</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Discharge Clearances</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.activeAdmissions.filter((a) => a.status === 'discharge_planned' || a.status === 'clearances_pending').length}
          </div>
          <div className="text-[11px] text-slate-500">Patients in discharge workflow</div>
        </div>
      </div>

      {/* Ward Census + Due-Medication Alert Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xs font-bold text-[#020B2D]">Ward Census</h2>
            <BedDouble className="h-4 w-4 text-slate-400" />
          </div>
          <div className="space-y-2 text-xs">
            {data.wardDash.wardCensus.map((w) => (
              <div key={w.wardName} className="flex items-center justify-between border-b last:border-b-0 border-slate-100 pb-1.5">
                <span className="font-medium text-[#020B2D]">{w.wardName}</span>
                <span className="tabular-nums text-slate-600">
                  <strong>{w.occupied}</strong>/{w.total} occupied · <span className="text-emerald-700 font-semibold">{w.available} free</span>
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xs font-bold text-[#020B2D]">Due-Medication Queue (Today)</h2>
            <Pill className="h-4 w-4 text-amber-600" />
          </div>
          {data.wardDash.dueMedications.length === 0 ? (
            <p className="text-xs text-slate-500">All scheduled MAR doses recorded for today.</p>
          ) : (
            <div className="divide-y divide-slate-100 max-h-36 overflow-y-auto text-xs">
              {data.wardDash.dueMedications.slice(0, 6).map((d) => (
                <div key={d.doseKey} className="py-1.5 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-bold text-[#020B2D] mr-2">{d.scheduledTime}</span>
                    <span className="font-semibold text-[#020B2D]">{d.schedule.drugName}</span>
                    {d.schedule.isHighRisk && <span className="ml-1.5 text-[11px] font-bold text-red-700">HIGH RISK</span>}
                    <div className="text-[11px] text-slate-500">{d.patientName} · Bed {d.bedCode} · {d.schedule.dose} ({d.schedule.route})</div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setChartTarget({ admissionId: d.admissionId, tab: 'mar' })}
                  >
                    Open MAR
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Workspace Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {(
          [
            ['beds', 'Live Bed Board & Transfers'],
            ['patients', `Admitted Patients (${data.admissions.length})`],
            ['nursing', 'Nursing Desk & SBAR'],
            ['discharge', 'Discharge-Readiness Board'],
          ] as [IpdTab, string][]
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer ${
              tab === k ? 'bg-[#020B2D] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {lbl}
          </button>
        ))}
      </div>

      {tab === 'beds' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="w-60">
              <Select
                value={wardFilter}
                onChange={(e) => setWardFilter(e.target.value)}
                placeholderOption="All Wards"
                options={wards.map((w) => ({ value: w, label: w }))}
              />
            </div>
            <div className="text-xs text-slate-500">
              Double-bed assignment blocked across admissions, transfers, and status overrides.
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredBeds.map(({ bed, occupant }) => (
              <div key={bed.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-[#020B2D]">{bed.bedCode} · {bed.wardName}</div>
                    <div className="text-[11px] text-slate-500">
                      Room {bed.roomNumber} · {bed.wardType.toUpperCase()} · {formatINR(bed.dailyRatePaise)}/day
                    </div>
                  </div>
                  <StatusChip tone={BED_TONE[bed.status]} label={bed.status.toUpperCase()} />
                </div>

                {occupant ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs space-y-1">
                    <div className="font-bold text-[#020B2D]">{occupant.patientName} ({occupant.patientUhid})</div>
                    <div className="text-[11px] text-slate-600">{occupant.ipdNumber} · Dr. {occupant.admittingDoctorName}</div>
                    <div className="text-[11px] text-slate-500">
                      {occupant.payerClass.toUpperCase()}
                      {occupant.isMlc ? ` · MLC ${occupant.mlcNumber}` : ''}
                      {occupant.isInsurance ? ` · ${occupant.tpaName}` : ''}
                    </div>
                    <div className="flex flex-wrap gap-1.5 pt-1.5">
                      <Button size="sm" variant="primary" onClick={() => setChartTarget({ admissionId: occupant.id, tab: 'rounds' })}>
                        Open Chart
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        leftIcon={<ArrowRightLeft className="h-3 w-3" />}
                        onClick={() => {
                          setTransferAdm(occupant);
                          setTransferToBedId(availableBeds[0]?.id ?? '');
                        }}
                      >
                        Transfer
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setDischargeAdmId(occupant.id)}>
                        Discharge
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    {can('beds.update') && (
                      <select
                        value={bed.status}
                        onChange={(e) => handleBedStatusChange(bed.id, e.target.value as BedStatus)}
                        className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-[#020B2D]"
                      >
                        <option value="available">Available</option>
                        <option value="reserved">Reserved</option>
                        <option value="cleaning">Cleaning</option>
                        <option value="maintenance">Maintenance</option>
                        <option value="blocked">Blocked</option>
                      </select>
                    )}
                    {(bed.status === 'available' || bed.status === 'reserved') && can('ipd.create') && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setPreselectBedId(bed.id);
                          setShowAdmit(true);
                        }}
                      >
                        Admit Here
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <h2 className="text-sm font-bold text-[#020B2D] mb-3">Bed Transfer Requests ({data.board.transfers.length})</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Patient / IPD</th>
                    <th className="py-2 pr-3">Move</th>
                    <th className="py-2 pr-3">Reason</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.board.transfers.map((tr) => (
                    <tr key={tr.id}>
                      <td className="py-2.5 pr-3 font-semibold text-[#020B2D]">{tr.patientName} · {tr.ipdNumber}</td>
                      <td className="py-2.5 pr-3 font-mono">{tr.fromBedCode} &rarr; {tr.toBedCode} ({tr.toWardName})</td>
                      <td className="py-2.5 pr-3 text-slate-600">{tr.reason}</td>
                      <td className="py-2.5 pr-3">
                        <StatusChip
                          tone={tr.status === 'approved' ? 'green' : tr.status === 'rejected' ? 'red' : 'amber'}
                          label={tr.status.replace('_', ' ').toUpperCase()}
                        />
                      </td>
                      <td className="py-2.5 text-right space-x-1.5">
                        {tr.status === 'pending_approval' && can('ipd.approve') && (
                          <>
                            <Button size="sm" variant="primary" onClick={() => handleDecideTransfer(tr.id, true)}>Approve</Button>
                            <Button size="sm" variant="outline" onClick={() => handleDecideTransfer(tr.id, false)}>Reject</Button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'patients' && (
        <div className="space-y-4">
          <div className="max-w-sm">
            <Input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Filter by patient name, UHID, IPD#, or bed..." />
          </div>
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">IPD # &amp; Patient</th>
                  <th className="px-3 py-2.5">Bed &amp; Ward</th>
                  <th className="px-3 py-2.5">Doctor &amp; Diagnosis</th>
                  <th className="px-3 py-2.5">Flags / Accrual</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAdmissions.map((a) => (
                  <tr key={a.id}>
                    <td className="px-3 py-2.5">
                      <div className="font-bold text-[#020B2D]">{a.patientName} ({a.patientUhid})</div>
                      <div className="text-[11px] font-mono text-slate-500">{a.ipdNumber} · Admitted {formatISTDateTime(a.admittedAt)}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-[#020B2D]">{a.bedCode}</div>
                      <div className="text-[11px] text-slate-500">{a.wardName}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-[#020B2D]">{a.admittingDoctorName}</div>
                      <div className="text-[11px] text-slate-600">{a.admissionDiagnosis}</div>
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-slate-600">
                      <div>{a.payerClass.toUpperCase()} · {a.accruedDates.length} day(s) accrued</div>
                      {a.isMlc && <div className="font-semibold text-red-700 flex items-center gap-1"><ShieldAlert className="h-3 w-3" /> MLC {a.mlcNumber}</div>}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusChip
                        tone={a.status === 'discharged' ? 'green' : a.status === 'clearances_pending' ? 'amber' : 'blue'}
                        label={a.status.replace('_', ' ').toUpperCase()}
                      />
                    </td>
                    <td className="px-3 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                      <Button size="sm" variant="primary" onClick={() => setChartTarget({ admissionId: a.id, tab: 'rounds' })}>
                        Chart &amp; MAR
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setDischargeAdmId(a.id)}>
                        Discharge Board
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'nursing' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h2 className="text-sm font-bold text-[#020B2D]">All Due MAR Doses ({data.wardDash.dueMedications.length})</h2>
            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto text-xs">
              {data.wardDash.dueMedications.map((d) => (
                <div key={d.doseKey} className="py-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[#020B2D]">
                      <span className="font-mono mr-1.5">{d.scheduledTime}</span> · {d.schedule.drugName} {d.schedule.isHighRisk ? '(HIGH RISK)' : ''}
                    </div>
                    <div className="text-[11px] text-slate-500">{d.patientName} · Bed {d.bedCode} · {d.schedule.dose} {d.schedule.route}</div>
                  </div>
                  <Button size="sm" variant="primary" onClick={() => setChartTarget({ admissionId: d.admissionId, tab: 'mar' })}>
                    Administer
                  </Button>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h2 className="text-sm font-bold text-[#020B2D]">Recent SBAR Shift Handovers ({data.sbarFeed.length})</h2>
            <div className="space-y-2.5 max-h-96 overflow-y-auto text-xs">
              {data.sbarFeed.map((s) => (
                <div key={s.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#020B2D]">{s.patientName} ({s.bedCode}) · {s.shiftLabel} Shift</span>
                    {s.acknowledgedAt ? (
                      <StatusChip tone="green" label={`Ack: ${s.receivedByName}`} />
                    ) : (
                      <Button size="sm" variant="primary" onClick={() => handleAckSbar(s.id)} disabled={s.handedOverBy === session.userId}>
                        Acknowledge
                      </Button>
                    )}
                  </div>
                  <div><strong>S:</strong> {s.situation}</div>
                  <div><strong>R:</strong> {s.recommendation}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'discharge' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
              <tr>
                <th className="px-3 py-2.5">Patient / Bed</th>
                <th className="px-3 py-2.5">Workflow Stage</th>
                <th className="px-3 py-2.5">Clearances (7 Depts)</th>
                <th className="px-3 py-2.5">Pending Departments</th>
                <th className="px-3 py-2.5">Elapsed</th>
                <th className="px-3 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.activeAdmissions.map((a) => {
                const clrs = data.clearancesMap.get(a.id) ?? [];
                const done = clrs.filter((c) => c.status !== 'pending').length;
                const pendingNames = clrs.filter((c) => c.status === 'pending').map((c) => c.departmentLabel);
                return (
                  <tr key={a.id}>
                    <td className="px-3 py-2.5">
                      <div className="font-bold text-[#020B2D]">{a.patientName}</div>
                      <div className="text-[11px] text-slate-500">{a.ipdNumber} · Bed {a.bedCode}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusChip
                        tone={a.status === 'clearances_pending' ? 'amber' : a.status === 'discharge_planned' ? 'blue' : 'neutral'}
                        label={a.status.replace('_', ' ').toUpperCase()}
                      />
                    </td>
                    <td className="px-3 py-2.5 font-bold tabular-nums text-[#020B2D]">
                      {done} / {clrs.length}
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-slate-600">
                      {pendingNames.length === 0 ? 'All mandatory cleared' : pendingNames.join(' · ')}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums font-semibold text-slate-700">
                      {a.dischargePlannedAt ? formatElapsedTimer(a.dischargePlannedAt) : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <Button size="sm" variant="primary" leftIcon={<ClipboardCheck className="h-3.5 w-3.5" />} onClick={() => setDischargeAdmId(a.id)}>
                        Manage Clearances
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <AdmitPatientModal
        open={showAdmit}
        preselectedBedId={preselectBedId}
        onClose={() => setShowAdmit(false)}
        onAdmitted={refresh}
      />

      <InpatientChartModal
        open={Boolean(chartTarget)}
        admissionId={chartTarget?.admissionId ?? null}
        initialTab={chartTarget?.tab ?? 'rounds'}
        onClose={() => setChartTarget(null)}
        onUpdated={refresh}
      />

      <DischargeReadinessModal
        open={Boolean(dischargeAdmId)}
        admissionId={dischargeAdmId}
        onClose={() => setDischargeAdmId(null)}
        onUpdated={refresh}
      />

      <Modal
        open={Boolean(transferAdm)}
        onClose={() => setTransferAdm(null)}
        title={`Request Bed Transfer · ${transferAdm?.patientName ?? ''}`}
        subtitle={`Current bed: ${transferAdm?.bedCode ?? ''} (${transferAdm?.wardName ?? ''})`}
      >
        <form onSubmit={handleRequestTransfer} className="space-y-3">
          <Select
            label="Target Available Bed"
            required
            value={transferToBedId || availableBeds[0]?.id || ''}
            onChange={(e) => setTransferToBedId(e.target.value)}
            options={availableBeds.map((b) => ({
              value: b.id,
              label: `${b.bedCode} · ${b.wardName} (${formatINR(b.dailyRatePaise)}/day)`,
            }))}
          />
          <Input
            label="Clinical / Administrative Transfer Reason"
            required
            value={transferReason}
            onChange={(e) => setTransferReason(e.target.value)}
            placeholder="e.g., Step-down from ICU after 48h stability"
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setTransferAdm(null)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={availableBeds.length === 0}>Submit Transfer Request</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
