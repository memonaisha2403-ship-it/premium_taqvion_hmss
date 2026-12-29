import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowRightLeft,
  BedDouble,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Pill,
  Plus,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { BedStatus } from '../../types/tenant';
import type { IpdAdmission } from '../../types/ipd';
import type { NursingNoteCategory, NursingTaskPriority, NursingTaskStatus } from '../../types/integrations';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { computeSmartDischargeReadiness } from '../../utils/dischargeReadiness';
import { Button, ErrorState, Input, Modal, Select, StatusChip, Textarea, type StatusTone } from '../../components/ui';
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

  // Nursing Note & Task state
  const [noteAdmId, setNoteAdmId] = useState('');
  const [noteCat, setNoteCat] = useState<NursingNoteCategory>('care');
  const [noteText, setNoteText] = useState('');
  const [taskAdmId, setTaskAdmId] = useState('');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDetails, setTaskDetails] = useState('');
  const [taskPriority, setTaskPriority] = useState<NursingTaskPriority>('routine');
  const [taskAssigneeId, setTaskAssigneeId] = useState('');
  const [taskStatusFilter, setTaskStatusFilter] = useState<'all' | NursingTaskStatus>('all');
  const [dischargeStageFilter, setDischargeStageFilter] = useState<'all' | 'ready' | 'pending' | 'unsigned'>('all');

  const result = useMemo(() => {
    void tick;
    if (!session) return { data: null, error: null };
    try {
      const canBeds = can('beds.view');
      const board = canBeds
        ? api.ipd.getBedBoard(session, session.branchId)
        : { beds: [], wardCensus: [], transfers: [] };
      const admissions = api.ipd.listAdmissions(session);
      const wardDash = api.nursing.getWardDashboard(session);
      const activeAdmissions = admissions.filter((a) => a.status !== 'discharged');
      const detailPairs = activeAdmissions.map((a) => {
        try {
          const d = api.ipd.getAdmissionDetail(session, a.id);
          return [a.id, d] as const;
        } catch {
          return [a.id, null] as const;
        }
      });
      const clearancesMap = new Map(
        detailPairs.map(([id, d]) => [id, d?.clearances ?? []])
      );
      const summariesMap = new Map(
        detailPairs.map(([id, d]) => [id, d?.summary ?? null])
      );
      const sbarFeed = detailPairs
        .flatMap(([, d]) => d?.sbarHandovers || [])
        .sort((a, b) => (b.handedOverAt || '').localeCompare(a.handedOverAt || ''));
      return {
        data: { board, admissions, activeAdmissions, wardDash, clearancesMap, summariesMap, sbarFeed, canBeds },
        error: null,
      };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Unable to load IPD & Nursing dashboard.',
      };
    }
  }, [session, can, tick]);

  if (!session) return null;
  if (result.error || !result.data) {
    return (
      <ErrorState
        title="IPD & Nursing Module Unavailable"
        message={result.error ?? 'Unable to load ward and nursing data.'}
      />
    );
  }
  const data = result.data;
  const refresh = () => setTick((t) => t + 1);

  const availableBeds = data.board.beds.filter((x) => !x.occupant && x.bed.status === 'available').map((x) => x.bed);
  const pendingTransfers = data.board.transfers.filter((t) => t.status === 'pending_approval');
  const wards = Array.from(new Set(data.board.beds.map((x) => x.bed.wardName)));
  const pendingTasks = (data.wardDash.nursingTasks || []).filter((t) => t.status !== 'completed');
  const visibleTasks = (data.wardDash.nursingTasks || []).filter((t) =>
    taskStatusFilter === 'all' ? true : t.status === taskStatusFilter
  );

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

  const handleAddNursingNote = (e: React.FormEvent) => {
    e.preventDefault();
    const targetAdmId = noteAdmId || data.activeAdmissions[0]?.id;
    if (!targetAdmId) {
      toast.error('Select an active admitted patient first.');
      return;
    }
    try {
      api.nursing.addNursingNote(session, {
        admissionId: targetAdmId,
        category: noteCat,
        note: noteText,
      });
      toast.success('Nursing care note recorded.');
      setNoteText('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleCreateTask = (e: React.FormEvent) => {
    e.preventDefault();
    const targetAdmId = taskAdmId || data.activeAdmissions[0]?.id;
    if (!targetAdmId) {
      toast.error('Select an active admitted patient first.');
      return;
    }
    try {
      api.nursing.createNursingTask(session, {
        admissionId: targetAdmId,
        title: taskTitle,
        details: taskDetails,
        priority: taskPriority,
        assignedToUserId: taskAssigneeId || data.wardDash.nursingStaff[0]?.userId,
      });
      toast.success('Nursing task assigned.');
      setTaskTitle('');
      setTaskDetails('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleUpdateTaskStatus = (taskId: string, status: NursingTaskStatus) => {
    try {
      api.nursing.updateNursingTaskStatus(session, taskId, status);
      toast.success(`Task marked ${status.replace('_', ' ')}.`);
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
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Nursing Staff</span>
            <Users className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.wardDash.nursingStaff.length}
          </div>
          <div className="text-[11px] text-slate-500">Active nurses</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Assigned Patients</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{data.activeAdmissions.length}</div>
          <div className="text-[11px] text-slate-500">Active inpatients</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Available / Total Beds</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {availableBeds.length} / {data.board.beds.length}
          </div>
          <div className="text-[11px] text-slate-500">Live capacity</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Pending Tasks</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-700">{pendingTasks.length}</div>
          <div className="text-[11px] text-slate-500">Care actions open</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Due MAR Doses</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-700">{data.wardDash.dueMedications.length}</div>
          <div className="text-[11px] text-slate-500 tabular-nums">{data.wardDash.completedDosesToday} given today</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Discharge Queue</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.activeAdmissions.filter((a) => a.status === 'discharge_planned' || a.status === 'clearances_pending').length}
          </div>
          <div className="text-[11px] text-slate-500">{pendingTransfers.length} transfers pending</div>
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
        <div className="space-y-4">
          {/* Row 1: Nursing Staff Roster & Duty Schedules */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                  <Users className="h-4 w-4 text-slate-500" />
                  Nursing Staff Directory ({data.wardDash.nursingStaff.length})
                </h2>
                <StatusChip tone="green" label="Live DB" />
              </div>
              {data.wardDash.nursingStaff.length === 0 ? (
                <p className="text-xs text-slate-500 py-4">
                  No active nurse accounts registered yet. Add nurses in Users &amp; Role Matrix.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto text-xs">
                  {data.wardDash.nursingStaff.map((n) => (
                    <div key={n.userId} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#020B2D]">{n.fullName}</div>
                        <div className="text-[11px] text-slate-500">
                          {n.designation} · {n.departmentName}
                          {n.employeeCode ? ` · ${n.employeeCode}` : ''}
                        </div>
                      </div>
                      <div className="text-right text-[11px] text-slate-500">
                        <div>{n.mobile}</div>
                        <div className="truncate max-w-[160px]">{n.email}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                  <CalendarClock className="h-4 w-4 text-slate-500" />
                  Nursing Duty Schedules ({data.wardDash.nursingRosterShifts.length})
                </h2>
                <span className="text-[11px] text-slate-500">From HR Roster</span>
              </div>
              {data.wardDash.nursingRosterShifts.length === 0 ? (
                <p className="text-xs text-slate-500 py-4">
                  No nursing shifts scheduled yet. Assign shifts in HR &amp; Payroll → Roster.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto text-xs">
                  {data.wardDash.nursingRosterShifts.map((sh) => (
                    <div key={sh.id} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#020B2D]">{sh.employeeName}</div>
                        <div className="text-[11px] text-slate-500">
                          {sh.shiftDate} · {sh.shiftCode} · {sh.department}
                        </div>
                      </div>
                      <StatusChip
                        tone={sh.shiftCode === 'Night' ? 'blue' : sh.shiftCode === 'Evening' ? 'amber' : 'green'}
                        label={`${sh.shiftCode} · ${sh.status}`}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Row 2: Pending Nursing Tasks + Nursing Care Notes */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-slate-500" />
                  Nursing Care Tasks ({visibleTasks.length})
                </h2>
                <select
                  value={taskStatusFilter}
                  onChange={(e) => setTaskStatusFilter(e.target.value as 'all' | NursingTaskStatus)}
                  className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-[#020B2D]"
                >
                  <option value="all">All Statuses</option>
                  <option value="pending">Pending</option>
                  <option value="in_progress">In Progress</option>
                  <option value="completed">Completed</option>
                </select>
              </div>
              {can('ipd.update') && data.activeAdmissions.length > 0 && (
                <form onSubmit={handleCreateTask} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Select
                      label="Patient / Bed"
                      value={taskAdmId || data.activeAdmissions[0]?.id || ''}
                      onChange={(e) => setTaskAdmId(e.target.value)}
                      options={data.activeAdmissions.map((a) => ({
                        value: a.id,
                        label: `${a.patientName} (${a.bedCode})`,
                      }))}
                    />
                    <Select
                      label="Priority"
                      value={taskPriority}
                      onChange={(e) => setTaskPriority(e.target.value as NursingTaskPriority)}
                      options={[
                        { value: 'stat', label: 'STAT' },
                        { value: 'high', label: 'High' },
                        { value: 'routine', label: 'Routine' },
                        { value: 'low', label: 'Low' },
                      ]}
                    />
                  </div>
                  <Input
                    label="Task Title"
                    required
                    value={taskTitle}
                    onChange={(e) => setTaskTitle(e.target.value)}
                    placeholder="e.g., Check SpO2 & IV cannula patency"
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-end">
                    <Select
                      label="Assign Nurse"
                      value={taskAssigneeId || data.wardDash.nursingStaff[0]?.userId || ''}
                      onChange={(e) => setTaskAssigneeId(e.target.value)}
                      placeholderOption="Unassigned"
                      options={data.wardDash.nursingStaff.map((n) => ({
                        value: n.userId,
                        label: n.fullName,
                      }))}
                    />
                    <Button type="submit" size="sm" variant="primary" leftIcon={<Plus className="h-3.5 w-3.5" />}>
                      Add Task
                    </Button>
                  </div>
                </form>
              )}
              {visibleTasks.length === 0 ? (
                <p className="text-xs text-slate-500 py-3">No nursing tasks recorded for this filter.</p>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto text-xs">
                  {visibleTasks.map((t) => (
                    <div key={t.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-[#020B2D]">
                          {t.title}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <StatusChip
                            tone={t.priority === 'stat' ? 'red' : t.priority === 'high' ? 'amber' : 'neutral'}
                            label={t.priority.toUpperCase()}
                          />
                          <StatusChip
                            tone={t.status === 'completed' ? 'green' : t.status === 'in_progress' ? 'blue' : 'amber'}
                            label={t.status.replace('_', ' ')}
                          />
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-600">
                        {t.patientName} · Bed {t.bedCode} ({t.wardName})
                        {t.assignedToName ? ` · Assigned: ${t.assignedToName}` : ''}
                      </div>
                      {can('ipd.update') && t.status !== 'completed' && (
                        <div className="flex gap-1.5 pt-1">
                          {t.status === 'pending' && (
                            <Button size="sm" variant="outline" onClick={() => handleUpdateTaskStatus(t.id, 'in_progress')}>
                              Start
                            </Button>
                          )}
                          <Button size="sm" variant="primary" onClick={() => handleUpdateTaskStatus(t.id, 'completed')}>
                            Mark Done
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                <FileText className="h-4 w-4 text-slate-500" />
                Nursing Care Notes ({(data.wardDash.nursingNotes || []).length})
              </h2>
              {can('ipd.update') && data.activeAdmissions.length > 0 && (
                <form onSubmit={handleAddNursingNote} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Select
                      label="Patient / Bed"
                      value={noteAdmId || data.activeAdmissions[0]?.id || ''}
                      onChange={(e) => setNoteAdmId(e.target.value)}
                      options={data.activeAdmissions.map((a) => ({
                        value: a.id,
                        label: `${a.patientName} (${a.bedCode})`,
                      }))}
                    />
                    <Select
                      label="Category"
                      value={noteCat}
                      onChange={(e) => setNoteCat(e.target.value as NursingNoteCategory)}
                      options={[
                        { value: 'care', label: 'Patient Care' },
                        { value: 'assessment', label: 'Assessment' },
                        { value: 'medication', label: 'Medication' },
                        { value: 'shift_note', label: 'Shift Note' },
                        { value: 'escalation', label: 'Escalation' },
                      ]}
                    />
                  </div>
                  <Textarea
                    label="Nursing Note"
                    required
                    rows={2}
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    placeholder="Document patient observations, interventions, response..."
                  />
                  <Button type="submit" size="sm" variant="primary">Save Nursing Note</Button>
                </form>
              )}
              {(data.wardDash.nursingNotes || []).length === 0 ? (
                <p className="text-xs text-slate-500 py-3">No nursing care notes recorded yet.</p>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto text-xs">
                  {(data.wardDash.nursingNotes || []).map((n) => (
                    <div key={n.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#020B2D]">{n.patientName} · Bed {n.bedCode}</span>
                        <StatusChip
                          tone={n.category === 'escalation' ? 'red' : n.category === 'medication' ? 'amber' : 'blue'}
                          label={n.category.replace('_', ' ')}
                        />
                      </div>
                      <p className="text-slate-700">{n.note}</p>
                      <div className="text-[10px] text-slate-500">
                        {n.authorName} · {formatISTDateTime(n.recordedAt)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Row 3: Due MAR + SBAR + Recent Vitals */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                <Pill className="h-4 w-4 text-amber-600" />
                Due MAR Doses ({data.wardDash.dueMedications.length})
              </h2>
              {data.wardDash.dueMedications.length === 0 ? (
                <p className="text-xs text-slate-500">All scheduled MAR doses recorded for today.</p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto text-xs">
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
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                <Activity className="h-4 w-4 text-cyan-700" />
                Recent Vitals &amp; I/O ({(data.wardDash.recentVitals || []).length})
              </h2>
              {(data.wardDash.recentVitals || []).length === 0 ? (
                <p className="text-xs text-slate-500">No inpatient vitals logged yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto text-xs">
                  {(data.wardDash.recentVitals || []).slice(0, 8).map((v) => {
                    const adm = data.activeAdmissions.find((a) => a.id === v.admissionId);
                    return (
                      <div key={v.id} className="py-2 flex items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-[#020B2D]">
                            {adm?.patientName || 'Inpatient'} ({adm?.bedCode || '—'})
                          </div>
                          <div className="text-[11px] text-slate-600 tabular-nums">
                            BP {v.bpSystolic}/{v.bpDiastolic} · HR {v.pulse} · SpO2 {v.spo2}% · T {v.tempCelsius}°C
                          </div>
                          <div className="text-[10px] text-slate-500">
                            Net fluid: {v.netFluidBalanceMl >= 0 ? '+' : ''}{v.netFluidBalanceMl}ml · {v.recordedByName}
                          </div>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => setChartTarget({ admissionId: v.admissionId, tab: 'vitals' })}>
                          Chart
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <h2 className="text-sm font-bold text-[#020B2D]">SBAR Shift Handovers ({data.sbarFeed.length})</h2>
              {data.sbarFeed.length === 0 ? (
                <p className="text-xs text-slate-500">No shift handovers recorded yet.</p>
              ) : (
                <div className="space-y-2.5 max-h-72 overflow-y-auto text-xs">
                  {data.sbarFeed.map((s) => (
                    <div key={s.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[#020B2D]">{s.patientName} ({s.bedCode}) · {s.shiftLabel}</span>
                        {s.acknowledgedAt ? (
                          <StatusChip tone="green" label={`Ack: ${s.receivedByName}`} />
                        ) : (
                          <Button size="sm" variant="primary" onClick={() => handleAckSbar(s.id)} disabled={s.handedOverBy === session.userId}>
                            Ack
                          </Button>
                        )}
                      </div>
                      <div><strong>S:</strong> {s.situation}</div>
                      <div><strong>R:</strong> {s.recommendation}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'discharge' && (() => {
        const rows = data.activeAdmissions.map((a) => {
          const clrs = data.clearancesMap.get(a.id) ?? [];
          const summary = data.summariesMap.get(a.id) ?? null;
          const readiness = computeSmartDischargeReadiness(a, clrs, summary);
          return { admission: a, clrs, summary, readiness };
        });
        const readyCount = rows.filter((r) => r.readiness.readyForDischarge).length;
        const pendingClrCount = rows.filter((r) => r.readiness.mandatoryPendingCount > 0).length;
        const unsignedCount = rows.filter((r) => !r.readiness.summarySigned).length;
        const filteredRows = rows.filter((r) => {
          if (dischargeStageFilter === 'ready') return r.readiness.readyForDischarge;
          if (dischargeStageFilter === 'pending') return r.readiness.mandatoryPendingCount > 0;
          if (dischargeStageFilter === 'unsigned') return !r.readiness.summarySigned;
          return true;
        });

        return (
          <div className="space-y-4">
            {/* Smart Discharge Center KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                { label: 'Active Inpatients', value: rows.length, tone: 'text-[#020B2D]' },
                { label: 'Ready to Discharge', value: readyCount, tone: 'text-emerald-700' },
                { label: 'Clearances Pending', value: pendingClrCount, tone: 'text-amber-700' },
                { label: 'Summaries Unsigned', value: unsignedCount, tone: 'text-blue-700' },
              ].map((kpi) => (
                <div key={kpi.label} className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">{kpi.label}</div>
                  <div className={`mt-1 text-2xl font-bold tabular-nums ${kpi.tone}`}>{kpi.value}</div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-white p-1 gap-1">
                {([
                  ['all', `All (${rows.length})`],
                  ['ready', `Ready (${readyCount})`],
                  ['pending', `Pending Clearances (${pendingClrCount})`],
                  ['unsigned', `Unsigned Summary (${unsignedCount})`],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDischargeStageFilter(key)}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                      dischargeStageFilter === key
                        ? 'bg-[#020B2D] text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">Patient / Bed</th>
                    <th className="px-3 py-2.5">Readiness</th>
                    <th className="px-3 py-2.5">Clearances (7 Depts)</th>
                    <th className="px-3 py-2.5">Blockers / Next Step</th>
                    <th className="px-3 py-2.5">Elapsed</th>
                    <th className="px-3 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-8 text-center text-xs text-slate-500">
                        No admissions match the selected discharge filter.
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map(({ admission: a, readiness }) => (
                      <tr key={a.id}>
                        <td className="px-3 py-2.5">
                          <div className="font-bold text-[#020B2D]">{a.patientName}</div>
                          <div className="text-[11px] text-slate-500">{a.ipdNumber} · Bed {a.bedCode}</div>
                        </td>
                        <td className="px-3 py-2.5 min-w-[150px]">
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <StatusChip tone={readiness.stageTone} label={readiness.stageLabel} />
                            <span className="font-mono text-[11px] font-bold tabular-nums text-[#020B2D]">
                              {readiness.percentComplete}%
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                readiness.readyForDischarge ? 'bg-emerald-500' : 'bg-[#12D9FF]'
                              }`}
                              style={{ width: `${readiness.percentComplete}%` }}
                            />
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-bold tabular-nums text-[#020B2D]">
                          {readiness.clearedCount} / {readiness.totalClearances}
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-600">
                          {readiness.blockers.length === 0
                            ? 'Ready for final discharge'
                            : readiness.blockers.slice(0, 2).join(' · ')}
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
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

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
