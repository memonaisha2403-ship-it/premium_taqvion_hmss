import { useState } from 'react';
import { AlertOctagon, Flame, Plus, RotateCcw } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { CssdSet } from '../../types/support';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatDateTimeIST } from '../../utils/format';

const STATUS_TONE: Record<CssdSet['status'], 'neutral' | 'blue' | 'green' | 'amber' | 'red'> = {
  dirty: 'amber',
  sterilising: 'blue',
  sterile: 'green',
  issued: 'blue',
  returned: 'neutral',
  recalled: 'red',
};

export function CssdPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [setModal, setSetModal] = useState(false);
  const [cycleModal, setCycleModal] = useState(false);
  const [issueSetTarget, setIssueSetTarget] = useState<CssdSet | null>(null);
  const [recallBatchCode, setRecallBatchCode] = useState<string | null>(null);

  const [setCode, setSetCode] = useState('');
  const [setName, setSetName] = useState('');
  const [setDept, setSetDept] = useState('OT Complex');
  const [instList, setInstList] = useState('Scalpel Handle #4:2, Mosquito Artery Forceps:6');

  const [autoclaveId, setAutoclaveId] = useState('AUTOCLAVE-01');
  const [batchCode, setBatchCode] = useState(`BATCH-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-A`);
  const [tempC, setTempC] = useState('134');
  const [ci, setCi] = useState<'pass' | 'fail'>('pass');
  const [bi, setBi] = useState<'pass' | 'fail' | 'pending'>('pass');
  const [selectedSets, setSelectedSets] = useState<string[]>([]);

  const [issueLocation, setIssueLocation] = useState('Modular OT-1');
  const [recallReason, setRecallReason] = useState('');

  if (!session) return null;
  const ws = api.cssd.getWorkspace(session);

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'CSSD Action Blocked', message: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Flame className="h-5 w-5 text-amber-600" />
            CSSD &amp; Sterilisation Control
          </h1>
          <p className="text-xs text-slate-600">
            Instrument sets, autoclave cycles with CI/BI validation, OT/ward issue-return &amp; batch recall
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can('cssd.create') && (
            <>
              <Button variant="outline" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setSetModal(true)}>
                New Instrument Set
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  setSelectedSets(ws.sets.filter((s) => s.status === 'dirty').map((s) => s.id));
                  setCycleModal(true);
                }}
              >
                Run Sterilisation Cycle
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Instrument Sets */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <div className="border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-[#020B2D]">
          Instrument Sets ({ws.sets.length})
        </div>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200 text-left">
              <th className="p-3">Set Code</th>
              <th className="p-3">Set Name &amp; Instruments</th>
              <th className="p-3">Department / Location</th>
              <th className="p-3">Batch</th>
              <th className="p-3">Status</th>
              <th className="p-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.sets.map((s) => (
              <tr key={s.id}>
                <td className="p-3 font-mono font-semibold text-[#020B2D]">{s.setCode}</td>
                <td className="p-3">
                  <div className="font-medium text-[#020B2D]">{s.name}</div>
                  <div className="text-[11px] text-slate-500">
                    {s.instruments.map((i) => `${i.name} (${i.qty})`).join(', ')}
                  </div>
                </td>
                <td className="p-3">
                  <div>{s.department}</div>
                  {s.issuedToLocation && <div className="text-[11px] text-blue-700">At: {s.issuedToLocation}</div>}
                </td>
                <td className="p-3 font-mono">{s.currentBatchCode ?? '-'}</td>
                <td className="p-3">
                  <StatusChip tone={STATUS_TONE[s.status]} label={s.status} />
                  {s.recallReason && <div className="text-[11px] text-red-600 mt-0.5">{s.recallReason}</div>}
                </td>
                <td className="p-3 text-right space-x-1.5">
                  {can('cssd.update') && s.status !== 'issued' && s.status !== 'returned' && (
                    <Button size="sm" variant="primary" onClick={() => setIssueSetTarget(s)}>
                      Issue to OT/Ward
                    </Button>
                  )}
                  {can('cssd.update') && s.status === 'issued' && (
                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                      onClick={() => runAction(() => api.cssd.returnSet(session, s.id), `Returned ${s.setCode} for washing`)}
                    >
                      Return Used Set
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Sterilisation Cycles */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <div className="border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-[#020B2D]">
          Autoclave Cycles &amp; Batch Tracking ({ws.cycles.length})
        </div>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200 text-left">
              <th className="p-3">Cycle #</th>
              <th className="p-3">Batch Code</th>
              <th className="p-3">Parameters</th>
              <th className="p-3">Indicators</th>
              <th className="p-3">Sets Included</th>
              <th className="p-3">Status</th>
              <th className="p-3 text-right">Recall</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.cycles.map((c) => (
              <tr key={c.id}>
                <td className="p-3 font-mono font-semibold">{c.cycleNumber}</td>
                <td className="p-3 font-mono font-bold text-[#020B2D]">{c.batchCode}</td>
                <td className="p-3">
                  {c.autoclaveId} · {c.temperatureC}°C · {c.pressurePsi} PSI ({c.holdingMinutes}m)
                  <div className="text-[11px] text-slate-500">{formatDateTimeIST(c.cycleDate)}</div>
                </td>
                <td className="p-3 text-[11px]">
                  CI: <strong>{c.chemicalIndicator}</strong> · BI: <strong>{c.biologicalIndicator}</strong>
                </td>
                <td className="p-3 font-mono">{c.setCodes.join(', ')}</td>
                <td className="p-3">
                  <StatusChip
                    tone={c.status === 'passed' ? 'green' : c.status === 'running' ? 'blue' : 'red'}
                    label={c.status}
                  />
                </td>
                <td className="p-3 text-right">
                  {can('cssd.approve') && c.status === 'passed' && (
                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<AlertOctagon className="h-3.5 w-3.5 text-red-600" />}
                      onClick={() => setRecallBatchCode(c.batchCode)}
                    >
                      Recall Batch
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Create Set Modal */}
      <Modal open={setModal} onClose={() => setSetModal(false)} title="Create Instrument Set">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Set Code" value={setCode} onChange={(e) => setSetCode(e.target.value)} placeholder="CSSD-GEN-02" />
            <Input label="Department" value={setDept} onChange={(e) => setSetDept(e.target.value)} />
          </div>
          <Input label="Set Name" value={setName} onChange={(e) => setSetName(e.target.value)} />
          <Input label="Instruments (Name:Qty, comma-separated)" value={instList} onChange={(e) => setInstList(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setSetModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  const instruments = instList.split(',').map((part) => {
                    const [name, q] = part.split(':').map((x) => x.trim());
                    return { name: name || 'Instrument', qty: Number(q) || 1 };
                  });
                  api.cssd.createSet(session, { setCode, name: setName, department: setDept, instruments });
                  setSetModal(false);
                }, 'Instrument set created')
              }
            >
              Save Set
            </Button>
          </div>
        </div>
      </Modal>

      {/* Run Cycle Modal */}
      <Modal open={cycleModal} onClose={() => setCycleModal(false)} title="Run Autoclave Sterilisation Cycle">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Autoclave ID" value={autoclaveId} onChange={(e) => setAutoclaveId(e.target.value)} />
            <Input label="Batch Code" value={batchCode} onChange={(e) => setBatchCode(e.target.value)} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Input label="Temp (°C)" type="number" value={tempC} onChange={(e) => setTempC(e.target.value)} />
            <Select label="Chemical Indicator" value={ci} onChange={(e) => setCi(e.target.value as 'pass' | 'fail')}>
              <option value="pass">Pass</option>
              <option value="fail">Fail</option>
            </Select>
            <Select label="Biological Indicator" value={bi} onChange={(e) => setBi(e.target.value as 'pass' | 'fail' | 'pending')}>
              <option value="pass">Pass</option>
              <option value="pending">Pending</option>
              <option value="fail">Fail</option>
            </Select>
          </div>
          <div>
            <div className="text-xs font-semibold text-[#020B2D] mb-1">Select Sets</div>
            <div className="max-h-36 overflow-y-auto space-y-1 border border-slate-200 rounded-lg p-2">
              {ws.sets.map((s) => (
                <label key={s.id} className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={selectedSets.includes(s.id)}
                    onChange={(e) =>
                      setSelectedSets((prev) =>
                        e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id)
                      )
                    }
                  />
                  <span>{s.setCode} — {s.name} ({s.status})</span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setCycleModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.cssd.runSterilisationCycle(session, {
                    autoclaveId,
                    batchCode,
                    temperatureC: Number(tempC),
                    pressurePsi: 30,
                    holdingMinutes: 18,
                    chemicalIndicator: ci,
                    biologicalIndicator: bi,
                    setIds: selectedSets,
                  });
                  setCycleModal(false);
                }, 'Sterilisation cycle recorded')
              }
            >
              Complete Cycle
            </Button>
          </div>
        </div>
      </Modal>

      {/* Issue Modal */}
      <Modal open={Boolean(issueSetTarget)} onClose={() => setIssueSetTarget(null)} title={`Issue Set ${issueSetTarget?.setCode ?? ''}`}>
        {issueSetTarget && (
          <div className="space-y-3">
            <Input label="Destination OT / Ward" value={issueLocation} onChange={(e) => setIssueLocation(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setIssueSetTarget(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.cssd.issueSet(session, issueSetTarget.id, issueLocation);
                    setIssueSetTarget(null);
                  }, `Issued ${issueSetTarget.setCode}`)
                }
              >
                Confirm Issue
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Recall Modal */}
      <Modal open={Boolean(recallBatchCode)} onClose={() => setRecallBatchCode(null)} title={`Recall Batch ${recallBatchCode ?? ''}`}>
        {recallBatchCode && (
          <div className="space-y-3">
            <Input label="Mandatory Recall Reason" value={recallReason} onChange={(e) => setRecallReason(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setRecallBatchCode(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.cssd.recallBatch(session, recallBatchCode, recallReason);
                    setRecallBatchCode(null);
                    setRecallReason('');
                  }, `Batch ${recallBatchCode} recalled`)
                }
              >
                Execute Batch Recall
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
