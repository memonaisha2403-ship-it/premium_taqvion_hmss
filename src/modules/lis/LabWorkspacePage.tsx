import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  ClipboardPlus,
  Clock,
  Download,
  FileEdit,
  Eye,
  FlaskConical,
  Plus,
  Printer,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { api } from '../../api';
import { subscribeCloudSync } from '../../api/cloudSync';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { LabReportVersion, LabSpecimenStatus, LabWorkOrder } from '../../types/lis';
import { Button, Input, Modal, StatusChip, type StatusTone } from '../../components/ui';
import { formatISTDateTime } from '../../utils/format';
import { downloadLabReportPdf } from '../../utils/labReportPdf';
import { LabBarcodeModal } from './LabBarcodeModal';
import { LabReportPrintModal } from './LabReportPrintModal';
import { LabCataloguePanel } from './LabCataloguePanel';
import { LabQcPanel } from './LabQcPanel';
import {
  LabResultEntryModal,
  NewLabOrderModal,
  RequestCorrectionModal,
} from './LabResultModals';

type LisTab = 'queue' | 'corrections' | 'catalogue' | 'qc';

function statusTone(s: LabSpecimenStatus): StatusTone {
  if (s === 'released' || s === 'validated') return 'green';
  if (s === 'rejected_sample') return 'red';
  if (s === 'verified' || s === 'resulted' || s === 'in_process') return 'blue';
  return 'amber';
}

function formatElapsed(iso?: string, nowMs = Date.now()): string {
  if (!iso) return '00:00';
  const sec = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function LabWorkspacePage() {
  const { session, can } = useAuthStore();
  const [tab, setTab] = useState<LisTab>('queue');
  const [statusFilter, setStatusFilter] = useState<'all' | LabSpecimenStatus>('all');
  const [queueSearch, setQueueSearch] = useState('');
  const [tick, setTick] = useState(Date.now());
  const [versionTick, setVersionTick] = useState(0);

  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [barcodeWo, setBarcodeWo] = useState<LabWorkOrder | null>(null);
  const [resultWo, setResultWo] = useState<LabWorkOrder | null>(null);
  const [rejectWo, setRejectWo] = useState<LabWorkOrder | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [critWo, setCritWo] = useState<LabWorkOrder | null>(null);
  const [readBackPerson, setReadBackPerson] = useState('');
  const [readBackNote, setReadBackNote] = useState('');
  const [printReport, setPrintReport] = useState<LabReportVersion | null>(null);
  const [printAutoPrint, setPrintAutoPrint] = useState(false);
  const [correctionReport, setCorrectionReport] = useState<LabReportVersion | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setTick(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let lastTick = 0;
    return subscribeCloudSync((sync) => {
      if (sync.remoteSyncTick !== lastTick) {
        lastTick = sync.remoteSyncTick;
        setVersionTick((v) => v + 1);
      }
    });
  }, []);

  const refresh = () => setVersionTick((v) => v + 1);

  const openReportModal = (report: LabReportVersion, autoPrint = false) => {
    setPrintAutoPrint(autoPrint);
    setPrintReport(report);
  };

  const handleOpenDraftPreview = (wo: LabWorkOrder) => {
    if (!session) return;
    try {
      const preview = api.lis.getReportPreview(session, wo.id);
      openReportModal(preview, false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to preview report');
    }
  };

  const handleDownloadPdf = (report: LabReportVersion) => {
    if (!session) return;
    try {
      const hospitalMeta = api.lis.getHospitalInfo(session, report.hospitalId);
      const filename = downloadLabReportPdf(report, hospitalMeta);
      toast.success(`Downloaded ${filename}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to download PDF');
    }
  };

  const data = useMemo(() => {
    if (!session) return null;
    return {
      catalog: api.lis.listCatalog(session),
      workOrders: api.lis.listWorkOrders(session),
      pendingDoctorOrders: api.lis.listPendingClinicalLabOrders(session),
      reportVersions: api.lis.listReportVersions(session),
      qcEntries: api.lis.listQcEntries(session),
      patients: can('patients.view') ? api.patients.search(session, '') : [],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, versionTick, can]);

  const groupedReports = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, LabReportVersion[]>();
    for (const r of data.reportVersions) {
      const arr = map.get(r.labWorkOrderId) ?? [];
      arr.push(r);
      map.set(r.labWorkOrderId, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => b.versionNumber - a.versionNumber);
    }
    return Array.from(map.values());
  }, [data]);

  if (!session || !data) return null;

  const qLower = queueSearch.trim().toLowerCase();
  const filteredOrders = data.workOrders.filter((w) => {
    const matchSt = statusFilter === 'all' ? true : w.status === statusFilter;
    const matchQ =
      !qLower ||
      w.patientName.toLowerCase().includes(qLower) ||
      w.patientUhid.toLowerCase().includes(qLower) ||
      w.accessionNumber.toLowerCase().includes(qLower) ||
      w.barcodeValue.toLowerCase().includes(qLower) ||
      w.testName.toLowerCase().includes(qLower);
    return matchSt && matchQ;
  });
  const unackCritCount = data.workOrders.filter(
    (w) => w.hasCriticalValue && !w.criticalReadBackAt
  ).length;
  const pendingCorrectionCount = data.reportVersions.filter(
    (r) => r.status === 'pending_correction_approval'
  ).length;

  const handleTransition = (woId: string, next: LabSpecimenStatus, reason?: string) => {
    try {
      api.lis.transitionSpecimen(session, woId, next, reason);
      toast.success(`Specimen moved to ${next.replace('_', ' ')}.`);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Transition failed');
    }
  };

  const handleRejectSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!rejectWo) return;
    handleTransition(rejectWo.id, 'rejected_sample', rejectReason);
    setRejectWo(null);
    setRejectReason('');
  };

  const handleReadBackSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!critWo) return;
    try {
      api.lis.recordCriticalReadBack(session, critWo.id, readBackPerson, readBackNote);
      toast.success(`Critical read-back acknowledged for ${critWo.accessionNumber}.`);
      setCritWo(null);
      setReadBackPerson('');
      setReadBackNote('');
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to log read-back');
    }
  };

  const handleAccessionDoctorOrder = (ordId: string, patientId: string, serviceId?: string, serviceName?: string) => {
    const match =
      data.catalog.find((c) => serviceId && c.serviceId === serviceId) ??
      data.catalog.find((c) => serviceName && c.name.toLowerCase().includes(serviceName.toLowerCase().slice(0, 8))) ??
      data.catalog[0];
    if (!match) {
      toast.error('No matching catalogue test found.');
      return;
    }
    try {
      const wo = api.lis.createWorkOrder(session, {
        patientId,
        testId: match.id,
        clinicalOrderId: ordId,
      });
      toast.success(`Accessioned doctor order as ${wo.accessionNumber}.`);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to accession order');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Laboratory Information System (LIS)</h1>
          <p className="text-xs text-slate-600">
            Accessioning, barcodes, dual-user tech verify &rarr; pathologist validate, critical read-back, corrected version chains &amp; IQC
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {can('lab.create') && (
            <Button
              variant="primary"
              leftIcon={<Plus className="h-4 w-4" />}
              onClick={() => setNewOrderOpen(true)}
            >
              Register Lab Order
            </Button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Active Work Orders</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.workOrders.filter((w) => w.status !== 'released').length}
          </div>
          <div className="text-[11px] text-slate-600 tabular-nums">
            {data.pendingDoctorOrders.length} unaccessioned EMR orders
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Critical Values Pending Read-Back</div>
          <div className={`mt-1 text-2xl font-bold tabular-nums ${unackCritCount > 0 ? 'text-red-700' : 'text-[#020B2D]'}`}>
            {unackCritCount}
          </div>
          <div className="text-[11px] text-slate-600">Live escalation timer active</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Released Reports</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.reportVersions.filter((r) => r.status === 'released').length}
          </div>
          <div className="text-[11px] text-slate-600 tabular-nums">
            {pendingCorrectionCount} correction(s) awaiting approval
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Test Catalogue &amp; IQC Runs</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {data.catalog.length} / {data.qcEntries.length}
          </div>
          <div className="text-[11px] text-slate-600">Levey-Jennings Westgard tracked</div>
        </div>
      </div>

      {/* Lab Technician Stage Breakdown */}
      <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2">
        {[
          { label: 'Pending Collect', val: data.workOrders.filter((w) => w.status === 'ordered' || w.status === 'recollect').length, st: 'ordered' as const },
          { label: 'Collected', val: data.workOrders.filter((w) => w.status === 'collected').length, st: 'collected' as const },
          { label: 'Received', val: data.workOrders.filter((w) => w.status === 'received').length, st: 'received' as const },
          { label: 'Processing', val: data.workOrders.filter((w) => w.status === 'in_process').length, st: 'in_process' as const },
          { label: 'Pending Verify', val: data.workOrders.filter((w) => w.status === 'resulted').length, st: 'resulted' as const },
          { label: 'Path. Review', val: data.workOrders.filter((w) => w.status === 'verified').length, st: 'verified' as const },
          { label: 'Urgent / STAT', val: data.workOrders.filter((w) => (w.priority === 'urgent' || w.priority === 'stat') && w.status !== 'released').length, st: 'all' as const },
          { label: 'Rejected', val: data.workOrders.filter((w) => w.status === 'rejected_sample').length, st: 'rejected_sample' as const },
          { label: 'Released', val: data.workOrders.filter((w) => w.status === 'released').length, st: 'released' as const },
        ].map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={() => {
              setTab('queue');
              setStatusFilter(card.st);
            }}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left hover:border-[#020B2D] cursor-pointer"
          >
            <div className="text-[10px] font-medium text-slate-500 truncate">{card.label}</div>
            <div className="text-base font-bold tabular-nums text-[#020B2D]">{card.val}</div>
          </button>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
        {(
          [
            ['queue', 'Specimen Queue & Results'],
            ['corrections', `Reports & Version Chain (${groupedReports.length})`],
            ['catalogue', `Test Catalogue (${data.catalog.length})`],
            ['qc', 'IQC & Levey-Jennings'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
              tab === key
                ? 'bg-[#020B2D] text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'queue' && (
        <div className="space-y-4">
          {data.pendingDoctorOrders.length > 0 && can('lab.create') && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold text-[#020B2D]">
                  Incoming Doctor EMR Lab Orders ({data.pendingDoctorOrders.length})
                </div>
                <span className="text-[11px] text-slate-600">Already billed once on order placement</span>
              </div>
              <div className="space-y-2">
                {data.pendingDoctorOrders.map((ord) => (
                  <div
                    key={ord.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs"
                  >
                    <div>
                      <strong className="text-[#020B2D]">{ord.serviceName}</strong> ·{' '}
                      <span>{ord.patientName}</span>{' '}
                      <span className="font-mono text-slate-500">({ord.patientUhid})</span> ·{' '}
                      <span className="uppercase font-semibold text-blue-800">{ord.priority}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      leftIcon={<ClipboardPlus className="h-3.5 w-3.5" />}
                      onClick={() =>
                        handleAccessionDoctorOrder(ord.id, ord.patientId, ord.serviceId, ord.serviceName)
                      }
                    >
                      Generate Accession
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Patient / Barcode Search + Status filter bar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={queueSearch}
              onChange={(e) => setQueueSearch(e.target.value)}
              placeholder="Scan barcode or search patient name, UHID, accession..."
              className="hms-focus w-full sm:w-80 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                'all',
                'ordered',
                'collected',
                'received',
                'in_process',
                'resulted',
                'verified',
                'validated',
                'released',
                'rejected_sample',
                'recollect',
              ] as const
            ).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                  statusFilter === st
                    ? 'bg-[#020B2D] text-[#12D9FF]'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                {st === 'all' ? 'All Specimens' : st.replace('_', ' ').toUpperCase()}
              </button>
            ))}
          </div>

          <div className="space-y-3">
            {filteredOrders.map((wo) => {
              const relatedReports = data.reportVersions
                .filter((r) => r.labWorkOrderId === wo.id)
                .sort((a, b) => b.versionNumber - a.versionNumber);
              const latestReleasedReport =
                relatedReports.find((r) => r.status === 'released') ?? relatedReports[0];
              const isSameUserAsTech =
                wo.verifiedBy === session.userId || wo.enteredBy === session.userId;
              const hasSavedResults = wo.resultValues.length > 0;

              return (
                <div
                  key={wo.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-bold text-[#020B2D]">
                          {wo.accessionNumber}
                        </span>
                        <StatusChip tone={statusTone(wo.status)} label={wo.status.replace('_', ' ').toUpperCase()} />
                        {wo.priority !== 'routine' && (
                          <StatusChip tone="red" label={wo.priority.toUpperCase()} />
                        )}
                        {wo.isOutsourced && (
                          <StatusChip
                            tone="amber"
                            label={wo.outsourcedLabName ? `Outsourced · ${wo.outsourcedLabName}` : 'Outsourced'}
                          />
                        )}
                      </div>
                      <h3 className="text-sm font-bold text-[#020B2D] mt-1">
                        {wo.testName}{' '}
                        <span className="text-xs font-normal text-slate-500">
                          ({wo.specimenType} · {wo.containerColor})
                        </span>
                      </h3>
                      <div className="text-xs text-slate-600 mt-0.5">
                        <strong>{wo.patientName}</strong> ·{' '}
                        <span className="font-mono">{wo.patientUhid}</span> · {wo.patientAgeYears}Y/{wo.patientSex} ·{' '}
                        Ordered by {wo.orderingDoctorName}
                        {wo.barcodeValue && (
                          <>
                            {' '}· Barcode: <span className="font-mono">{wo.barcodeValue}</span>
                          </>
                        )}
                        {wo.recollectCount > 0 && ` · Recollect #${wo.recollectCount}`}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        leftIcon={<Barcode className="h-3.5 w-3.5" />}
                        onClick={() => setBarcodeWo(wo)}
                      >
                        Barcode
                      </Button>

                      {/* Enforced State Machine Buttons */}
                      {can('lab.update') && (wo.status === 'ordered' || wo.status === 'recollect') && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => handleTransition(wo.id, 'collected')}
                        >
                          Mark Collected
                        </Button>
                      )}
                      {can('lab.update') && wo.status === 'collected' && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => handleTransition(wo.id, 'received')}
                        >
                          Receive in Lab
                        </Button>
                      )}
                      {can('lab.update') && wo.status === 'received' && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => handleTransition(wo.id, 'in_process')}
                        >
                          Start Processing
                        </Button>
                      )}
                      {can('lab.update') &&
                        (wo.status === 'collected' || wo.status === 'received' || wo.status === 'in_process') && (
                          <Button
                            size="sm"
                            variant="outline"
                            leftIcon={<XCircle className="h-3.5 w-3.5 text-red-600" />}
                            onClick={() => setRejectWo(wo)}
                          >
                            Reject Sample
                          </Button>
                        )}
                      {can('lab.update') && wo.status === 'rejected_sample' && (
                        <Button
                          size="sm"
                          variant="primary"
                          leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                          onClick={() => handleTransition(wo.id, 'recollect')}
                        >
                          Trigger Recollect
                        </Button>
                      )}
                      {can('lab.update') && (wo.status === 'in_process' || wo.status === 'resulted') && (
                        <Button
                          size="sm"
                          variant="primary"
                          leftIcon={<FlaskConical className="h-3.5 w-3.5" />}
                          onClick={() => setResultWo(wo)}
                        >
                          {wo.status === 'resulted' ? 'Edit Draft Results' : 'Enter Results'}
                        </Button>
                      )}
                      {can('lab.update') && wo.status === 'resulted' && (
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />}
                          onClick={() => {
                            try {
                              api.lis.verifyByTechnician(session, wo.id);
                              toast.success(`Technician verified ${wo.accessionNumber}. Ready for Pathologist.`);
                              refresh();
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : 'Verification failed');
                            }
                          }}
                        >
                          Tech Verify
                        </Button>
                      )}
                      {can('lab.sign') && wo.status === 'verified' && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={isSameUserAsTech}
                          title={
                            isSameUserAsTech
                              ? 'A different authorized pathologist must validate results you entered or verified.'
                              : 'Validate verified results before releasing the final report'
                          }
                          leftIcon={<ShieldCheck className="h-3.5 w-3.5" />}
                          onClick={() => {
                            try {
                              api.lis.validateByPathologist(session, wo.id);
                              toast.success(`Pathologist validated ${wo.accessionNumber}. Ready to release.`);
                              refresh();
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : 'Validation failed');
                            }
                          }}
                        >
                          Validate Report
                        </Button>
                      )}
                      {can('lab.sign') && wo.status === 'validated' && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            try {
                              const rpt = api.lis.releaseReport(session, wo.id);
                              toast.success(`Released ${rpt.reportNumber} to clinician inbox & Patient Portal.`);
                              refresh();
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : 'Release failed');
                            }
                          }}
                        >
                          Release Report
                        </Button>
                      )}
                      {wo.status !== 'released' && hasSavedResults && (
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<Eye className="h-3.5 w-3.5" />}
                          onClick={() => handleOpenDraftPreview(wo)}
                        >
                          {wo.status === 'resulted'
                            ? 'Preview Draft PDF'
                            : wo.status === 'validated'
                            ? 'View Validated PDF'
                            : 'Preview PDF'}
                        </Button>
                      )}
                      {wo.status === 'released' && latestReleasedReport && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            leftIcon={<Printer className="h-3.5 w-3.5" />}
                            onClick={() => openReportModal(latestReleasedReport, false)}
                          >
                            Print PDF
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            leftIcon={<Download className="h-3.5 w-3.5" />}
                            onClick={() => handleDownloadPdf(latestReleasedReport)}
                          >
                            Download PDF
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Role / Approval Status Guidance (never leave reports silently stuck) */}
                  {wo.status === 'resulted' && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-[11px] text-blue-950">
                      <strong>Draft Results Saved:</strong> Preview Draft PDF is watermarked and hidden from the Patient Portal.
                      {can('lab.update')
                        ? ' Click Tech Verify to submit this investigation for Pathologist validation.'
                        : ' Awaiting Lab Technician verification (requires lab.update permission).'}
                    </div>
                  )}
                  {wo.status === 'verified' && !can('lab.sign') && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-950">
                      <strong>Awaiting Pathologist Validation:</strong> Results are technician-verified. Final PDF and Patient Portal release require an authorized Pathologist (<span className="font-mono">lab.sign</span>). Preview PDF is watermarked as NOT RELEASED.
                    </div>
                  )}
                  {wo.status === 'verified' && can('lab.sign') && isSameUserAsTech && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-950">
                      <strong>Dual-User Check:</strong> You entered or verified this investigation. Sign in as a different authorized Pathologist to validate and release it.
                    </div>
                  )}
                  {wo.status === 'validated' && !can('lab.sign') && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-3 py-2 text-[11px] text-emerald-950">
                      <strong>Validated — Pending Release:</strong> Pathologist validation is complete. An authorized Pathologist (<span className="font-mono">lab.sign</span>) must click <strong>Release Report</strong> to publish the final PDF to the Results Inbox and Patient Portal.
                    </div>
                  )}

                  {wo.rejectionReason && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
                      <strong>Sample Rejected:</strong> {wo.rejectionReason}
                    </div>
                  )}

                  {/* Critical Value Alert & Live Timer */}
                  {wo.hasCriticalValue && (
                    <div
                      className={`rounded-lg border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs ${
                        wo.criticalReadBackAt
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                          : 'border-red-300 bg-red-50 text-red-950'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        {wo.criticalReadBackAt ? (
                          <span>
                            <strong>Critical Read-Back Logged:</strong> Communicated to{' '}
                            <strong>{wo.criticalReadBackPerson}</strong> at{' '}
                            {formatISTDateTime(wo.criticalReadBackAt)} ({wo.criticalReadBackNote})
                          </span>
                        ) : (
                          <span className="flex items-center gap-2 font-semibold">
                            CRITICAL VALUE ALERT — Read-back required!
                            <span className="inline-flex items-center gap-1 rounded bg-red-700 text-white px-2 py-0.5 font-mono text-[11px] tabular-nums">
                              <Clock className="h-3 w-3" />
                              {formatElapsed(wo.criticalDetectedAt, tick)}
                            </span>
                          </span>
                        )}
                      </div>
                      {!wo.criticalReadBackAt && (
                        <Button size="sm" variant="danger" onClick={() => setCritWo(wo)}>
                          Log Read-Back Ack
                        </Button>
                      )}
                    </div>
                  )}

                  {/* Result Values Preview */}
                  {wo.resultValues.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                      {wo.resultValues.map((rv) => {
                        const crit = rv.flag === 'critical_high' || rv.flag === 'critical_low';
                        const abn = rv.flag !== 'normal';
                        return (
                          <div
                            key={rv.parameterId}
                            className={`rounded-lg border px-3 py-2 text-xs ${
                              crit
                                ? 'border-red-300 bg-red-50'
                                : abn
                                ? 'border-amber-200 bg-amber-50/70'
                                : 'border-slate-200 bg-slate-50'
                            }`}
                          >
                            <div className="flex items-center justify-between text-[11px] text-slate-500">
                              <span>{rv.name}</span>
                              <span className="font-mono">{rv.refRangeLabel}</span>
                            </div>
                            <div className="mt-0.5 flex items-center justify-between">
                              <span className="font-mono font-bold tabular-nums text-[#020B2D]">
                                {rv.valueText} {rv.unit}
                              </span>
                              {abn && (
                                <span
                                  className={`text-[10px] font-bold uppercase ${
                                    crit ? 'text-red-700' : 'text-amber-800'
                                  }`}
                                >
                                  {rv.flag.replace('_', ' ')}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 border-t border-slate-100 pt-2">
                    <span>
                      Collected: {wo.collectedByName ? `${wo.collectedByName}${wo.collectedAt ? ` (${formatISTDateTime(wo.collectedAt)})` : ''}` : 'Pending'}
                    </span>
                    <span>
                      Tech Verified: {wo.verifiedByName ? `${wo.verifiedByName}${wo.verifiedAt ? ` (${formatISTDateTime(wo.verifiedAt)})` : ''}` : 'Pending'}
                    </span>
                    <span>
                      Pathologist Validated: {wo.validatedByName ? `${wo.validatedByName}${wo.validatedAt ? ` (${formatISTDateTime(wo.validatedAt)})` : ''}` : 'Pending'}
                    </span>
                    <span>
                      Released: {wo.releasedAt ? `${wo.releasedByName ? `${wo.releasedByName} ` : ''}(${formatISTDateTime(wo.releasedAt)})` : 'Not released'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'corrections' && (
        <div className="space-y-4">
          {groupedReports.map((chain) => {
            const head = chain[0];
            const releasedLatest = chain.find((c) => c.status === 'released');
            const workOrder = data.workOrders.find((w) => w.id === head.labWorkOrderId);

            return (
              <div
                key={head.labWorkOrderId}
                className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-bold text-[#020B2D]">
                      {head.testName} · {head.patientName} ({head.patientUhid})
                    </div>
                    <div className="text-xs text-slate-500 font-mono">
                      Accession {head.accessionNumber} · Ordered by {head.orderingDoctorName}
                    </div>
                  </div>
                  {releasedLatest && can('lab.update') && (
                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<FileEdit className="h-3.5 w-3.5" />}
                      onClick={() => setCorrectionReport(releasedLatest)}
                    >
                      Request Correction (V{releasedLatest.versionNumber + 1})
                    </Button>
                  )}
                </div>

                {/* Version Chain */}
                <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {chain.map((ver) => (
                    <div
                      key={ver.id}
                      className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-[#020B2D]">
                            V{ver.versionNumber} · {ver.reportNumber}
                          </span>
                          <StatusChip
                            tone={
                              ver.status === 'released'
                                ? 'green'
                                : ver.status === 'superseded'
                                ? 'neutral'
                                : 'amber'
                            }
                            label={ver.status.replace(/_/g, ' ').toUpperCase()}
                          />
                        </div>
                        <div className="text-slate-600">
                          {ver.resultValues.map((r) => `${r.code}: ${r.valueText} ${r.unit}`).join(' · ')}
                        </div>
                        {ver.correctionReason && (
                          <div className="text-[11px] text-amber-900">
                            Correction reason: {ver.correctionReason} (Requested by {ver.requestedByName})
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        {ver.status === 'pending_correction_approval' && can('lab.approve') && (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                              try {
                                const approved = api.lis.approveReportCorrection(session, ver.id);
                                toast.success(
                                  `Approved ${approved.reportNumber}; prior version marked superseded & ordering doctor notified.`
                                );
                                refresh();
                              } catch (err) {
                                toast.error(err instanceof Error ? err.message : 'Approval failed');
                              }
                            }}
                          >
                            Approve Correction &amp; Notify Doctor
                          </Button>
                        )}
                        {(ver.status === 'released' || ver.status === 'superseded') && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              leftIcon={<Printer className="h-3.5 w-3.5" />}
                              onClick={() => openReportModal(ver, false)}
                            >
                              View / Print V{ver.versionNumber}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              leftIcon={<Download className="h-3.5 w-3.5" />}
                              onClick={() => handleDownloadPdf(ver)}
                            >
                              Download PDF
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {tab === 'catalogue' && (
        <LabCataloguePanel catalog={data.catalog} onRefresh={refresh} />
      )}

      {tab === 'qc' && (
        <LabQcPanel catalog={data.catalog} qcEntries={data.qcEntries} onRefresh={refresh} />
      )}

      {/* Modals */}
      <NewLabOrderModal
        open={newOrderOpen}
        onClose={() => setNewOrderOpen(false)}
        patients={data.patients}
        catalog={data.catalog}
        onDone={refresh}
      />

      <LabBarcodeModal
        open={Boolean(barcodeWo)}
        onClose={() => setBarcodeWo(null)}
        workOrder={barcodeWo}
      />

      <LabResultEntryModal
        workOrder={resultWo}
        testDef={resultWo ? data.catalog.find((c) => c.id === resultWo.testId) : undefined}
        onClose={() => setResultWo(null)}
        onDone={refresh}
      />

      <RequestCorrectionModal
        report={correctionReport}
        catalog={data.catalog}
        workOrder={
          correctionReport
            ? data.workOrders.find((w) => w.id === correctionReport.labWorkOrderId)
            : undefined
        }
        onClose={() => setCorrectionReport(null)}
        onDone={refresh}
      />

      <LabReportPrintModal
        open={Boolean(printReport)}
        onClose={() => {
          setPrintReport(null);
          setPrintAutoPrint(false);
        }}
        report={printReport}
        autoPrint={printAutoPrint}
        versionChain={
          printReport && !printReport.isDraftPreview
            ? data.reportVersions
                .filter((r) => r.labWorkOrderId === printReport.labWorkOrderId)
                .sort((a, b) => a.versionNumber - b.versionNumber)
            : []
        }
      />

      {/* Reject Sample Modal */}
      <Modal
        open={Boolean(rejectWo)}
        onClose={() => setRejectWo(null)}
        title={`Reject Specimen — ${rejectWo?.accessionNumber ?? ''}`}
      >
        <form onSubmit={handleRejectSubmit} className="space-y-3">
          <Input
            label="Rejection Reason (e.g., Haemolysed / Clotted / QNS)"
            required
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="Sample haemolysed during transit; request fresh EDTA sample"
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => setRejectWo(null)}>
              Cancel
            </Button>
            <Button variant="danger" type="submit">
              Confirm Rejection
            </Button>
          </div>
        </form>
      </Modal>

      {/* Critical Value Read-Back Modal */}
      <Modal
        open={Boolean(critWo)}
        onClose={() => setCritWo(null)}
        title={`Critical Value Read-Back — ${critWo?.accessionNumber ?? ''}`}
        subtitle="Document verbal telephonic intimation and read-back verification."
      >
        <form onSubmit={handleReadBackSubmit} className="space-y-3">
          <Input
            label="Clinician / Nurse Spoken To"
            required
            value={readBackPerson}
            onChange={(e) => setReadBackPerson(e.target.value)}
            placeholder="e.g., Dr. Siddharth Nair / Ward Nurse"
          />
          <Input
            label="Read-Back Confirmation Note"
            required
            value={readBackNote}
            onChange={(e) => setReadBackNote(e.target.value)}
            placeholder="Read back K+ 6.3 mEq/L confirmed by Dr. Nair at bedside"
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => setCritWo(null)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit">
              Record Read-Back
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
