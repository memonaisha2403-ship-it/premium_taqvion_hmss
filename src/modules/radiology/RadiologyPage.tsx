import { useMemo, useState } from 'react';
import { AlertTriangle, Calendar, ExternalLink, FileText, Plus, Printer } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { RadModality, RadOrder, RadOrderStatus } from '../../types/erIcuOtRad';
import { formatISTDateTime } from '../../utils/format';
import { Button, Input, Modal, PrintPreview, Select, StatusChip, Textarea, type StatusTone } from '../../components/ui';

const RAD_TONE: Record<RadOrderStatus, StatusTone> = {
  ordered: 'neutral',
  scheduled: 'blue',
  in_progress: 'amber',
  preliminary: 'amber',
  final: 'green',
  cancelled: 'neutral',
};

export function RadiologyPage() {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);
  const [modFilter, setModFilter] = useState('');
  const [showOrder, setShowOrder] = useState(false);

  // Order form
  const [patId, setPatId] = useState('');
  const [modality, setModality] = useState<RadModality>('CT');
  const [studyName, setStudyName] = useState('');
  const [priority, setPriority] = useState<'routine' | 'urgent' | 'stat'>('routine');
  const [indication, setIndication] = useState('');

  // Scheduling & Reporting modals
  const [schedOrder, setSchedOrder] = useState<RadOrder | null>(null);
  const [schedTime, setSchedTime] = useState(() => new Date().toISOString().slice(0, 16));
  const [roomMachine, setRoomMachine] = useState('CT 128-Slice Suite');

  const [reportOrder, setReportOrder] = useState<RadOrder | null>(null);
  const [repStage, setRepStage] = useState<'preliminary' | 'final' | 'addendum'>('final');
  const [repFindings, setRepFindings] = useState('');
  const [repImpression, setRepImpression] = useState('');
  const [repCritical, setRepCritical] = useState(false);

  const [ackTarget, setAckTarget] = useState<RadOrder | null>(null);
  const [ackNote, setAckNote] = useState('');
  const [pacsOrder, setPacsOrder] = useState<RadOrder | null>(null);
  const [printOrder, setPrintOrder] = useState<RadOrder | null>(null);

  const data = useMemo(() => {
    if (!session) return null;
    const board = api.radiology.getBoard(session);
    const patients = can('patients.view') ? api.patients.search(session, '') : [];
    const letterhead = api.radiology.getLetterhead(session);
    return { board, patients, letterhead };
  }, [session, tick, can]);

  if (!session || !data) return null;
  const refresh = () => setTick((t) => t + 1);

  const visibleOrders = data.board.orders.filter((o) => (modFilter ? o.modality === modFilter : true));
  const criticalPending = data.board.orders.filter((o) => o.criticalFinding && !o.criticalAcknowledgedAt);
  const finalizedOrders = data.board.orders.filter((o) => o.tatMinutes !== undefined);
  const avgTat =
    finalizedOrders.length > 0
      ? Math.round(finalizedOrders.reduce((s, o) => s + (o.tatMinutes ?? 0), 0) / finalizedOrders.length)
      : 0;

  const handleCreateOrder = (e: React.FormEvent) => {
    e.preventDefault();
    const pid = patId || data.patients[0]?.id;
    if (!pid) return;
    try {
      const ord = api.radiology.createOrder(session, {
        patientId: pid,
        modality,
        studyName,
        priority,
        clinicalIndication: indication,
      });
      toast.success(`Radiology order ${ord.accessionNumber} placed & charged.`);
      setShowOrder(false);
      setStudyName('');
      setIndication('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleSchedule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedOrder) return;
    try {
      api.radiology.scheduleOrder(session, schedOrder.id, new Date(schedTime).toISOString(), roomMachine);
      toast.success(`Scheduled ${schedOrder.accessionNumber} in ${roomMachine}.`);
      setSchedOrder(null);
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleSaveReport = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportOrder) return;
    try {
      const updated = api.radiology.saveReportVersion(session, reportOrder.id, {
        stage: repStage,
        findings: repFindings,
        impression: repImpression,
        criticalFinding: repCritical,
      });
      toast.success(`Saved v${updated.reportVersions.length} (${repStage.toUpperCase()}) for ${updated.accessionNumber}.`);
      setReportOrder(null);
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleAckCritical = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ackTarget) return;
    try {
      api.radiology.acknowledgeCriticalFinding(session, ackTarget.id, ackNote);
      toast.success(`Critical finding read-back logged for ${ackTarget.accessionNumber}.`);
      setAckTarget(null);
      setAckNote('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Radiology &amp; Diagnostic Imaging</h1>
          <p className="text-xs text-slate-600">
            Modality Scheduling · Structured Templates · Preliminary &amp; Final Versioned Reports · TAT &amp; Critical Findings · PACS Placeholder
          </p>
        </div>
        {can('radiology.create') && (
          <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setShowOrder(true)}>
            New Imaging Order
          </Button>
        )}
      </div>

      {criticalPending.length > 0 && (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-bold text-red-900">
            <AlertTriangle className="h-4 w-4" />
            <span>CRITICAL RADIOLOGY FINDINGS AWAITING READ-BACK ({criticalPending.length})</span>
          </div>
          {criticalPending.map((c) => (
            <div key={c.id} className="rounded-lg border border-red-200 bg-white p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <div className="font-bold text-[#020B2D]">{c.accessionNumber} · {c.patientName} ({c.modality})</div>
                <div className="text-red-800">{c.reportVersions.at(-1)?.impression ?? c.studyName}</div>
              </div>
              {can('radiology.update') && (
                <Button size="sm" variant="primary" onClick={() => setAckTarget(c)}>
                  Read-Back Acknowledge
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Total Studies</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{data.board.orders.length}</div>
          <div className="text-[11px] text-slate-500">Current branch</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Preliminary / Pending Sign</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-700">
            {data.board.orders.filter((o) => o.status === 'preliminary').length}
          </div>
          <div className="text-[11px] text-slate-500">Awaiting Radiologist final sign-off</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Mean Finalisation TAT</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{avgTat} min</div>
          <div className="text-[11px] text-slate-500">Order to Final report</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">DICOM / PACS Status</div>
          <div className="mt-1 text-sm font-bold text-[#020B2D]">Integration Planned</div>
          <div className="text-[11px] text-slate-500">Placeholder viewer link per study</div>
        </div>
      </div>

      {/* Filter & Worklist */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-[#020B2D]">Radiology Worklist ({visibleOrders.length})</h2>
          <div className="w-48">
            <Select
              value={modFilter}
              onChange={(e) => setModFilter(e.target.value)}
              placeholderOption="All Modalities"
              options={['X-Ray', 'CT', 'MRI', 'USG', 'Mammography'].map((m) => ({ value: m, label: m }))}
            />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-[11px] text-slate-500">
              <tr>
                <th className="py-2 pr-3">Accession &amp; Patient</th>
                <th className="py-2 pr-3">Study &amp; Modality</th>
                <th className="py-2 pr-3">Schedule / TAT</th>
                <th className="py-2 pr-3">Report Versions</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleOrders.map((ord) => (
                <tr key={ord.id}>
                  <td className="py-2.5 pr-3">
                    <div className="font-mono font-bold text-[#020B2D]">{ord.accessionNumber}</div>
                    <div className="text-[11px] text-slate-600">{ord.patientName} ({ord.patientUhid})</div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <div className="font-semibold text-[#020B2D]">
                      {ord.modality} · {ord.studyName} {ord.priority === 'stat' && <span className="text-red-700 font-bold">· STAT</span>}
                    </div>
                    <div className="text-[11px] text-slate-500">{ord.clinicalIndication}</div>
                  </td>
                  <td className="py-2.5 pr-3 text-[11px] text-slate-600">
                    <div>{ord.roomOrMachine ?? 'Not scheduled'}</div>
                    <div className="tabular-nums">{ord.tatMinutes ? `TAT: ${ord.tatMinutes} min` : `Ordered ${formatISTDateTime(ord.orderedAt)}`}</div>
                  </td>
                  <td className="py-2.5 pr-3 text-[11px]">
                    {ord.reportVersions.length === 0 ? (
                      <span className="text-slate-400">No draft yet</span>
                    ) : (
                      <span>
                        {ord.reportVersions.length} ver(s) · Latest: <strong>{ord.reportVersions.at(-1)?.stage.toUpperCase()}</strong>
                      </span>
                    )}
                    {ord.criticalAcknowledgedAt && (
                      <div className="text-emerald-700 font-semibold">Critical ack: {ord.criticalAcknowledgedByName}</div>
                    )}
                  </td>
                  <td className="py-2.5 pr-3">
                    <StatusChip tone={RAD_TONE[ord.status]} label={ord.status.replace('_', ' ').toUpperCase()} />
                  </td>
                  <td className="py-2.5 text-right space-x-1.5 whitespace-nowrap">
                    <Button size="sm" variant="outline" leftIcon={<ExternalLink className="h-3 w-3" />} onClick={() => setPacsOrder(ord)}>
                      DICOM Link
                    </Button>
                    {ord.status === 'ordered' && can('radiology.update') && (
                      <Button size="sm" variant="outline" leftIcon={<Calendar className="h-3 w-3" />} onClick={() => setSchedOrder(ord)}>
                        Schedule
                      </Button>
                    )}
                    {ord.status !== 'cancelled' && (can('radiology.update') || can('radiology.sign')) && (
                      <Button
                        size="sm"
                        variant="primary"
                        leftIcon={<FileText className="h-3 w-3" />}
                        onClick={() => {
                          setReportOrder(ord);
                          const latest = ord.reportVersions.at(-1);
                          const tpl = data.board.templates.find((t) => t.modality === ord.modality);
                          setRepStage(ord.status === 'final' ? 'addendum' : can('radiology.sign') ? 'final' : 'preliminary');
                          setRepFindings(latest?.findings ?? tpl?.defaultFindings ?? '');
                          setRepImpression(latest?.impression ?? tpl?.defaultImpression ?? '');
                          setRepCritical(ord.criticalFinding);
                        }}
                      >
                        Report
                      </Button>
                    )}
                    {ord.reportVersions.length > 0 && (
                      <Button size="sm" variant="outline" leftIcon={<Printer className="h-3 w-3" />} onClick={() => setPrintOrder(ord)}>
                        Print
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Order Modal */}
      <Modal open={showOrder} onClose={() => setShowOrder(false)} title="Place Radiology Imaging Order">
        <form onSubmit={handleCreateOrder} className="space-y-3">
          <Select
            label="Patient"
            value={patId || data.patients[0]?.id || ''}
            onChange={(e) => setPatId(e.target.value)}
            options={data.patients.map((p) => ({ value: p.id, label: `${p.fullName} · ${p.uhid}` }))}
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Modality"
              value={modality}
              onChange={(e) => setModality(e.target.value as RadModality)}
              options={['X-Ray', 'CT', 'MRI', 'USG', 'Mammography'].map((m) => ({ value: m, label: m }))}
            />
            <Select
              label="Priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value as 'routine' | 'urgent' | 'stat')}
              options={[
                { value: 'routine', label: 'Routine' },
                { value: 'urgent', label: 'Urgent' },
                { value: 'stat', label: 'STAT' },
              ]}
            />
          </div>
          <Input label="Study Name" required value={studyName} onChange={(e) => setStudyName(e.target.value)} placeholder="e.g., HRCT Thorax / USG Whole Abdomen" />
          <Input label="Clinical Indication" value={indication} onChange={(e) => setIndication(e.target.value)} placeholder="Persistent cough & fever x 7 days" />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setShowOrder(false)}>Cancel</Button>
            <Button type="submit" variant="primary">Order &amp; Post Charge</Button>
          </div>
        </form>
      </Modal>

      {/* Schedule Modal */}
      <Modal open={Boolean(schedOrder)} onClose={() => setSchedOrder(null)} title={`Schedule Modality Slot · ${schedOrder?.accessionNumber ?? ''}`}>
        <form onSubmit={handleSchedule} className="space-y-3">
          <Input label="Slot Date & Time" type="datetime-local" value={schedTime} onChange={(e) => setSchedTime(e.target.value)} />
          <Input label="Suite / Machine" value={roomMachine} onChange={(e) => setRoomMachine(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setSchedOrder(null)}>Cancel</Button>
            <Button type="submit" variant="primary">Confirm Slot</Button>
          </div>
        </form>
      </Modal>

      {/* Reporting Modal with Templates & Version Chain */}
      <Modal
        open={Boolean(reportOrder)}
        onClose={() => setReportOrder(null)}
        title={`Radiology Report · ${reportOrder?.accessionNumber ?? ''}`}
        subtitle={`${reportOrder?.patientName ?? ''} · ${reportOrder?.modality ?? ''} ${reportOrder?.studyName ?? ''}`}
        maxWidthClass="max-w-3xl"
      >
        <form onSubmit={handleSaveReport} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Report Stage"
              value={repStage}
              onChange={(e) => setRepStage(e.target.value as typeof repStage)}
              options={[
                { value: 'preliminary', label: 'Preliminary (Draft / Resident)' },
                { value: 'final', label: 'Final Signed Report (radiology.sign)' },
                { value: 'addendum', label: 'Signed Addendum' },
              ]}
            />
            <Select
              label="Apply Report Template"
              value=""
              placeholderOption="Choose structured template..."
              onChange={(e) => {
                const tpl = data.board.templates.find((t) => t.id === e.target.value);
                if (tpl) {
                  setRepFindings(tpl.defaultFindings);
                  setRepImpression(tpl.defaultImpression);
                }
              }}
              options={data.board.templates.map((t) => ({ value: t.id, label: `${t.modality} · ${t.title}` }))}
            />
          </div>
          <Textarea label="Findings" required rows={4} value={repFindings} onChange={(e) => setRepFindings(e.target.value)} />
          <Textarea label="Impression" required rows={2} value={repImpression} onChange={(e) => setRepImpression(e.target.value)} />
          <label className="inline-flex items-center gap-2 text-xs font-bold text-red-700 cursor-pointer">
            <input type="checkbox" checked={repCritical} onChange={(e) => setRepCritical(e.target.checked)} />
            Flag Critical Finding Alert (Triggers Clinician Read-Back Requirement)
          </label>
          {reportOrder && reportOrder.reportVersions.length > 0 && (
            <div className="rounded border border-slate-200 bg-slate-50 p-2.5 text-[11px] space-y-1">
              <div className="font-bold text-[#020B2D]">Version History ({reportOrder.reportVersions.length})</div>
              {reportOrder.reportVersions.map((v) => (
                <div key={v.versionNumber}>
                  v{v.versionNumber} ({v.stage.toUpperCase()}) by {v.authoredByName} · {formatISTDateTime(v.authoredAt)}
                </div>
              ))}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setReportOrder(null)}>Cancel</Button>
            <Button type="submit" variant="primary">Save Report Version</Button>
          </div>
        </form>
      </Modal>

      {/* Critical Finding Ack */}
      <Modal open={Boolean(ackTarget)} onClose={() => setAckTarget(null)} title={`Critical Finding Read-Back · ${ackTarget?.accessionNumber ?? ''}`}>
        <form onSubmit={handleAckCritical} className="space-y-3">
          <Input label="Read-Back & Action Note (min 5 chars)" required value={ackNote} onChange={(e) => setAckNote(e.target.value)} placeholder="Read back to Neurosurgery on-call; patient shifted for craniotomy" />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setAckTarget(null)}>Cancel</Button>
            <Button type="submit" variant="primary">Log Read-Back</Button>
          </div>
        </form>
      </Modal>

      {/* DICOM / PACS Placeholder Modal */}
      <Modal open={Boolean(pacsOrder)} onClose={() => setPacsOrder(null)} title="DICOM / PACS Study Viewer (Future Integration)">
        <div className="space-y-3 text-xs">
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
            <strong>Future Integration Documented:</strong> Live DICOMweb / WADO-RS PACS streaming is not connected in this browser prototype. External PACS viewer link below is a placeholder endpoint.
          </div>
          <div className="rounded border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] break-all">
            {pacsOrder?.dicomViewerPlaceholderUrl}
          </div>
          <div className="text-slate-600">
            Accession: <strong>{pacsOrder?.accessionNumber}</strong> · Modality: <strong>{pacsOrder?.modality}</strong> · Study: <strong>{pacsOrder?.studyName}</strong>
          </div>
          <div className="flex justify-end">
            <Button variant="primary" onClick={() => setPacsOrder(null)}>Close</Button>
          </div>
        </div>
      </Modal>

      {/* Print Radiology Report */}
      {printOrder && (
        <PrintPreview
          open={Boolean(printOrder)}
          onClose={() => setPrintOrder(null)}
          title={`Radiology Report ${printOrder.accessionNumber}`}
          letterhead={data.letterhead}
        >
          <div className="space-y-4 text-xs">
            <div className="flex justify-between border-b border-slate-200 pb-3">
              <div>
                <div className="text-base font-bold text-[#020B2D]">RADIOLOGY IMAGING REPORT ({printOrder.modality})</div>
                <div className="font-mono text-slate-600">{printOrder.accessionNumber} · {printOrder.studyName}</div>
              </div>
              <div className="text-right text-slate-600">
                <div>Status: {printOrder.reportVersions.at(-1)?.stage.toUpperCase()}</div>
                <div>Ordered: {formatISTDateTime(printOrder.orderedAt)}</div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 rounded border border-slate-200 bg-slate-50 p-3">
              <div>Patient: <strong>{printOrder.patientName}</strong> ({printOrder.patientUhid})</div>
              <div className="text-right">Referring: <strong>{printOrder.orderedByDoctorName}</strong></div>
            </div>
            <div>
              <div className="font-bold text-[#020B2D] mb-1">Findings</div>
              <p className="whitespace-pre-line">{printOrder.reportVersions.at(-1)?.findings}</p>
            </div>
            <div>
              <div className="font-bold text-[#020B2D] mb-1">Impression</div>
              <p className="font-semibold whitespace-pre-line">{printOrder.reportVersions.at(-1)?.impression}</p>
            </div>
            <div className="pt-6 text-right text-slate-600">
              Reported / Signed by: <strong>{printOrder.reportVersions.at(-1)?.signedByName ?? printOrder.reportVersions.at(-1)?.authoredByName}</strong>
            </div>
          </div>
        </PrintPreview>
      )}
    </div>
  );
}
