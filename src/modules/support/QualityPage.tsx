import { useState } from 'react';
import { Award, FileCheck2, Info, Plus } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { ControlledDocument, IncidentStatus, QualityIncident, QualityIndicator } from '../../types/support';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';

export function QualityPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<'incidents' | 'indicators' | 'checklists' | 'documents'>('incidents');

  const [incModal, setIncModal] = useState(false);
  const [rcaTarget, setRcaTarget] = useState<QualityIncident | null>(null);
  const [indModal, setIndModal] = useState(false);
  const [docModal, setDocModal] = useState(false);

  const [incLoc, setIncLoc] = useState('Sardar General Ward');
  const [incCat, setIncCat] = useState<QualityIncident['category']>('Near Miss');
  const [incSev, setIncSev] = useState<QualityIncident['severity']>('minor');
  const [incDesc, setIncDesc] = useState('');

  const [rcaNext, setRcaNext] = useState<IncidentStatus>('capa_assigned');
  const [rcaSummary, setRcaSummary] = useState('');
  const [capaAction, setCapaAction] = useState('');
  const [capaOwner, setCapaOwner] = useState('Nursing Supervisor');

  const [indCode, setIndCode] = useState('');
  const [indName, setIndName] = useState('');
  const [indCat, setIndCat] = useState<QualityIndicator['category']>('Patient Safety');
  const [indTarget, setIndTarget] = useState('2');
  const [indActual, setIndActual] = useState('1.1');

  const [docCode, setDocCode] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [docDept, setDocDept] = useState('Nursing');
  const [docStatus, setDocStatus] = useState<ControlledDocument['status']>('approved');

  if (!session) return null;
  const ws = api.quality.getWorkspace(session);

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Quality action blocked', message: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Award className="h-5 w-5 text-blue-600" />
            Quality Management &amp; Clinical Governance
          </h1>
          <p className="text-xs text-slate-600">
            Internal quality indicators, incident reporting, RCA, CAPA, audit checklists &amp; SOP document control
          </p>
        </div>
        {can('quality.create') && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setIndModal(true)}>
              Add Indicator
            </Button>
            <Button variant="outline" leftIcon={<FileCheck2 className="h-4 w-4" />} onClick={() => setDocModal(true)}>
              Add SOP Doc
            </Button>
            <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setIncModal(true)}>
              Report Incident
            </Button>
          </div>
        )}
      </div>

      {/* Explicit Support Tooling Only Notice (Never Claim Accreditation) */}
      <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-950 flex items-start gap-2.5">
        <Info className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
        <span>{ws.toolingNotice}</span>
      </div>

      <div className="flex gap-2 border-b border-slate-200">
        {(['incidents', 'indicators', 'checklists', 'documents'] as const).map((tKey) => (
          <button
            key={tKey}
            type="button"
            onClick={() => setTab(tKey)}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 cursor-pointer capitalize ${
              tab === tKey ? 'border-[#020B2D] text-[#020B2D]' : 'border-transparent text-slate-500'
            }`}
          >
            {tKey === 'incidents'
              ? `Incidents / RCA / CAPA (${ws.incidents.length})`
              : tKey === 'indicators'
              ? `Indicators (${ws.indicators.length})`
              : tKey === 'checklists'
              ? `Audit Checklists (${ws.checklists.length})`
              : `Document Control (${ws.documents.length})`}
          </button>
        ))}
      </div>

      {tab === 'incidents' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Incident #</th>
                <th className="p-3">Category &amp; Location</th>
                <th className="p-3">RCA &amp; CAPA</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.incidents.map((i) => (
                <tr key={i.id}>
                  <td className="p-3 font-mono font-semibold">{i.incidentNumber}</td>
                  <td className="p-3">
                    <div className="font-medium text-[#020B2D]">{i.category} ({i.severity}) — {i.location}</div>
                    <div className="text-[11px] text-slate-600">{i.description}</div>
                  </td>
                  <td className="p-3 text-[11px]">
                    <div>RCA: {i.rcaSummary ?? '-'}</div>
                    <div>CAPA: {i.capaAction ? `${i.capaAction} (${i.capaOwnerName ?? ''})` : '-'}</div>
                  </td>
                  <td className="p-3">
                    <StatusChip tone={i.status === 'closed' ? 'green' : 'amber'} label={i.status} />
                  </td>
                  <td className="p-3 text-right">
                    {can('quality.update') && i.status !== 'closed' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setRcaSummary(i.rcaSummary ?? '');
                          setCapaAction(i.capaAction ?? '');
                          setRcaNext(i.status === 'reported' ? 'rca_in_progress' : i.status === 'rca_in_progress' ? 'capa_assigned' : 'closed');
                          setRcaTarget(i);
                        }}
                      >
                        Update RCA / CAPA
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'indicators' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Code</th>
                <th className="p-3">Indicator</th>
                <th className="p-3">Target</th>
                <th className="p-3">Actual</th>
                <th className="p-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.indicators.map((ind) => (
                <tr key={ind.id}>
                  <td className="p-3 font-mono font-semibold">{ind.code}</td>
                  <td className="p-3 font-medium">{ind.name} ({ind.category})</td>
                  <td className="p-3 font-mono">{ind.targetValue} {ind.unit}</td>
                  <td className="p-3 font-mono font-bold">{ind.actualValue} {ind.unit}</td>
                  <td className="p-3">
                    <StatusChip
                      tone={ind.status === 'on_target' ? 'green' : ind.status === 'watch' ? 'amber' : 'red'}
                      label={ind.status}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'checklists' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Audit Checklist</th>
                <th className="p-3">Department</th>
                <th className="p-3">Date / Auditor</th>
                <th className="p-3">Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.checklists.map((c) => (
                <tr key={c.id}>
                  <td className="p-3 font-medium">{c.title}</td>
                  <td className="p-3">{c.department}</td>
                  <td className="p-3">{c.auditDate} · {c.auditorName}</td>
                  <td className="p-3"><StatusChip tone={c.scorePercent >= 85 ? 'green' : 'amber'} label={`${c.passedItems}/${c.totalItems} (${c.scorePercent}%)`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'documents' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">SOP Code</th>
                <th className="p-3">Title &amp; Department</th>
                <th className="p-3">Version</th>
                <th className="p-3">Review Due</th>
                <th className="p-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.documents.map((d) => (
                <tr key={d.id}>
                  <td className="p-3 font-mono font-semibold">{d.docCode}</td>
                  <td className="p-3">{d.title} ({d.department})</td>
                  <td className="p-3 font-mono">v{d.versionNo}</td>
                  <td className="p-3 font-mono">{d.reviewDueDate}</td>
                  <td className="p-3"><StatusChip tone={d.status === 'approved' ? 'green' : 'amber'} label={d.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={incModal} onClose={() => setIncModal(false)} title="Report Quality / Patient Safety Incident">
        <div className="space-y-3">
          <Input label="Location" value={incLoc} onChange={(e) => setIncLoc(e.target.value)} />
          <div className="grid grid-cols-2 gap-3">
            <Select label="Category" value={incCat} onChange={(e) => setIncCat(e.target.value as QualityIncident['category'])}>
              <option value="Near Miss">Near Miss</option>
              <option value="Medication Error">Medication Error</option>
              <option value="Patient Fall">Patient Fall</option>
              <option value="Needle Stick">Needle Stick</option>
              <option value="Equipment Failure">Equipment Failure</option>
              <option value="Documentation">Documentation</option>
            </Select>
            <Select label="Severity" value={incSev} onChange={(e) => setIncSev(e.target.value as QualityIncident['severity'])}>
              <option value="near_miss">Near Miss</option>
              <option value="minor">Minor</option>
              <option value="moderate">Moderate</option>
              <option value="sentinel">Sentinel</option>
            </Select>
          </div>
          <Input label="Description" value={incDesc} onChange={(e) => setIncDesc(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setIncModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.quality.reportIncident(session, { location: incLoc, category: incCat, severity: incSev, description: incDesc });
                  setIncModal(false);
                  setIncDesc('');
                }, 'Incident reported')
              }
            >
              Submit Incident
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={Boolean(rcaTarget)} onClose={() => setRcaTarget(null)} title={`RCA & CAPA — ${rcaTarget?.incidentNumber ?? ''}`}>
        {rcaTarget && (
          <div className="space-y-3">
            <Select label="Next Status" value={rcaNext} onChange={(e) => setRcaNext(e.target.value as IncidentStatus)}>
              <option value="rca_in_progress">RCA In Progress</option>
              <option value="capa_assigned">CAPA Assigned</option>
              <option value="closed">Closed</option>
            </Select>
            <Input label="Root Cause Analysis (RCA)" value={rcaSummary} onChange={(e) => setRcaSummary(e.target.value)} />
            <Input label="Corrective & Preventive Action (CAPA)" value={capaAction} onChange={(e) => setCapaAction(e.target.value)} />
            <Input label="CAPA Owner" value={capaOwner} onChange={(e) => setCapaOwner(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setRcaTarget(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.quality.updateIncidentRcaCapa(session, rcaTarget.id, {
                      nextStatus: rcaNext,
                      rcaSummary,
                      capaAction,
                      capaOwnerName: capaOwner,
                      capaDueDate: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
                    });
                    setRcaTarget(null);
                  }, 'Incident RCA/CAPA updated')
                }
              >
                Save Update
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={indModal} onClose={() => setIndModal(false)} title="Add Quality Indicator">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Code" value={indCode} onChange={(e) => setIndCode(e.target.value)} placeholder="QI-TAT-03" />
            <Select label="Category" value={indCat} onChange={(e) => setIndCat(e.target.value as QualityIndicator['category'])}>
              <option value="Clinical">Clinical</option>
              <option value="Patient Safety">Patient Safety</option>
              <option value="Operational">Operational</option>
              <option value="Infection">Infection</option>
            </Select>
          </div>
          <Input label="Indicator Name" value={indName} onChange={(e) => setIndName(e.target.value)} />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Target Max Value" type="number" value={indTarget} onChange={(e) => setIndTarget(e.target.value)} />
            <Input label="Actual Value" type="number" value={indActual} onChange={(e) => setIndActual(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setIndModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.quality.addIndicator(session, {
                    code: indCode,
                    name: indName,
                    category: indCat,
                    targetValue: Number(indTarget),
                    actualValue: Number(indActual),
                    unit: '%',
                    period: new Date().toISOString().slice(0, 7),
                  });
                  setIndModal(false);
                }, 'Quality indicator saved')
              }
            >
              Save Indicator
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={docModal} onClose={() => setDocModal(false)} title="Add Controlled SOP Document">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="SOP Code" value={docCode} onChange={(e) => setDocCode(e.target.value)} />
            <Input label="Department" value={docDept} onChange={(e) => setDocDept(e.target.value)} />
          </div>
          <Input label="Document Title" value={docTitle} onChange={(e) => setDocTitle(e.target.value)} />
          <Select label="Status" value={docStatus} onChange={(e) => setDocStatus(e.target.value as ControlledDocument['status'])}>
            <option value="approved">Approved</option>
            <option value="draft">Draft</option>
            <option value="under_review">Under Review</option>
          </Select>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setDocModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  const today = new Date().toISOString().slice(0, 10);
                  api.quality.addDocument(session, {
                    docCode,
                    title: docTitle,
                    department: docDept,
                    versionNo: '1.0',
                    effectiveDate: today,
                    reviewDueDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
                    status: docStatus,
                  });
                  setDocModal(false);
                }, 'Controlled document added')
              }
            >
              Save Document
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
