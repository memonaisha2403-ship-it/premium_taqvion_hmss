import { useState } from 'react';
import { BedDouble, CheckCircle2, Plus, Sparkles, Wrench } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { FacilityTicket, HkTaskKind } from '../../types/support';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatDateTimeIST } from '../../utils/format';

export function HousekeepingPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<'tasks' | 'linen' | 'bmw' | 'facility'>('tasks');

  const [taskModal, setTaskModal] = useState(false);
  const [bmwModal, setBmwModal] = useState(false);
  const [facModal, setFacModal] = useState(false);

  const [taskKind, setTaskKind] = useState<HkTaskKind>('ward_cleaning');
  const [wardName, setWardName] = useState('Sardar General Ward');
  const [assignedTo, setAssignedTo] = useState('Rameshbhai Solanki');

  const [bmwWard, setBmwWard] = useState('Cardiac ICU');
  const [yellowKg, setYellowKg] = useState('4.5');
  const [redKg, setRedKg] = useState('6.2');
  const [whiteKg, setWhiteKg] = useState('1.1');
  const [blueKg, setBlueKg] = useState('2.0');

  const [facLoc, setFacLoc] = useState('');
  const [facCat, setFacCat] = useState<FacilityTicket['category']>('Electrical');
  const [facDesc, setFacDesc] = useState('');

  if (!session) return null;
  const ws = api.housekeeping.getWorkspace(session);

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Action blocked', message: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-cyan-600" />
            Housekeeping, Bed Turnaround &amp; Facility
          </h1>
          <p className="text-xs text-slate-600">
            Bed turnaround gate (beds return to available ONLY when cleaning completes), linen, BMW manifest &amp; engineering tickets
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can('housekeeping.create') && (
            <>
              <Button variant="outline" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setBmwModal(true)}>
                Log BMW Waste
              </Button>
              <Button variant="outline" leftIcon={<Wrench className="h-4 w-4" />} onClick={() => setFacModal(true)}>
                Maintenance Ticket
              </Button>
              <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setTaskModal(true)}>
                New Cleaning Task
              </Button>
            </>
          )}
        </div>
      </div>

      {ws.cleaningBeds.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 flex items-center gap-2.5">
          <BedDouble className="h-4 w-4 text-amber-700 shrink-0" />
          <span>
            <strong>{ws.cleaningBeds.length} bed(s) in Cleaning status:</strong>{' '}
            {ws.cleaningBeds.map((b) => b.bedCode).join(', ')} — Locked from IPD assignment until Housekeeping turnaround completes.
          </span>
        </div>
      )}

      <div className="flex gap-2 border-b border-slate-200">
        {(['tasks', 'linen', 'bmw', 'facility'] as const).map((tKey) => (
          <button
            key={tKey}
            type="button"
            onClick={() => setTab(tKey)}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 cursor-pointer capitalize ${
              tab === tKey ? 'border-[#020B2D] text-[#020B2D]' : 'border-transparent text-slate-500'
            }`}
          >
            {tKey === 'tasks'
              ? `Cleaning & Turnaround (${ws.tasks.length})`
              : tKey === 'linen'
              ? `Linen (${ws.linenLogs.length})`
              : tKey === 'bmw'
              ? `BMW Register (${ws.bmwLogs.length})`
              : `Facility Maint. (${ws.facilityTickets.length})`}
          </button>
        ))}
      </div>

      {tab === 'tasks' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Task #</th>
                <th className="p-3">Type &amp; Ward / Bed</th>
                <th className="p-3">Assignee</th>
                <th className="p-3">SLA / Turnaround</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.tasks.map((t) => (
                <tr key={t.id}>
                  <td className="p-3 font-mono font-semibold text-[#020B2D]">{t.taskNumber}</td>
                  <td className="p-3">
                    <div className="font-medium text-[#020B2D]">
                      {t.taskKind.replace('_', ' ')} {t.bedCode ? `· Bed ${t.bedCode}` : ''}
                    </div>
                    <div className="text-[11px] text-slate-500">{t.wardName} · {t.notes}</div>
                  </td>
                  <td className="p-3">{t.assignedToName}</td>
                  <td className="p-3 text-[11px]">
                    SLA: {t.slaMinutes}m
                    {t.turnaroundMinutes !== undefined && (
                      <div className="text-emerald-700 font-semibold">Done in {t.turnaroundMinutes}m</div>
                    )}
                  </td>
                  <td className="p-3">
                    <StatusChip
                      tone={t.status === 'completed' || t.status === 'verified' ? 'green' : t.status === 'in_progress' ? 'blue' : 'amber'}
                      label={t.status}
                    />
                  </td>
                  <td className="p-3 text-right space-x-1.5">
                    {can('housekeeping.update') && t.status === 'pending' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => runAction(() => api.housekeeping.transitionTask(session, t.id, 'in_progress'), 'Cleaning started')}
                      >
                        Start
                      </Button>
                    )}
                    {can('housekeeping.update') && (t.status === 'pending' || t.status === 'in_progress') && (
                      <Button
                        size="sm"
                        variant="primary"
                        leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                        onClick={() =>
                          runAction(
                            () => api.housekeeping.transitionTask(session, t.id, 'completed'),
                            t.bedCode ? `Completed — Bed ${t.bedCode} is now Available` : 'Cleaning completed'
                          )
                        }
                      >
                        Complete Clean
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'linen' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Date</th>
                <th className="p-3">Ward</th>
                <th className="p-3">Linen Item</th>
                <th className="p-3">Dirty / Clean / Damaged</th>
                <th className="p-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.linenLogs.map((l) => (
                <tr key={l.id}>
                  <td className="p-3 font-mono">{l.logDate}</td>
                  <td className="p-3">{l.wardName}</td>
                  <td className="p-3 font-medium">{l.itemName}</td>
                  <td className="p-3 font-mono">{l.dirtyQty} / {l.cleanIssuedQty} / {l.damagedQty}</td>
                  <td className="p-3"><StatusChip tone="green" label={l.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'bmw' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Manifest #</th>
                <th className="p-3">Ward / Date</th>
                <th className="p-3">Yellow / Red / White / Blue (kg)</th>
                <th className="p-3">CBWTF Handover</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.bmwLogs.map((b) => (
                <tr key={b.id}>
                  <td className="p-3 font-mono font-semibold">{b.manifestNumber}</td>
                  <td className="p-3">{b.wardName} ({b.logDate})</td>
                  <td className="p-3 font-mono">{b.yellowKg} / {b.redKg} / {b.whiteKg} / {b.blueKg}</td>
                  <td className="p-3">{b.handedOverTo}</td>
                  <td className="p-3"><StatusChip tone={b.status === 'dispatched' ? 'green' : 'amber'} label={b.status} /></td>
                  <td className="p-3 text-right">
                    {can('housekeeping.update') && b.status === 'logged' && (
                      <Button size="sm" variant="primary" onClick={() => runAction(() => api.housekeeping.dispatchBmw(session, b.id), 'BMW dispatched')}>
                        Dispatch CBWTF
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'facility' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Ticket #</th>
                <th className="p-3">Location / Category</th>
                <th className="p-3">Description</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.facilityTickets.map((f) => (
                <tr key={f.id}>
                  <td className="p-3 font-mono font-semibold">{f.ticketNumber}</td>
                  <td className="p-3">
                    <div className="font-medium">{f.location}</div>
                    <div className="text-[11px] text-slate-500">{f.category} · {formatDateTimeIST(f.createdAt)}</div>
                  </td>
                  <td className="p-3">{f.description}</td>
                  <td className="p-3"><StatusChip tone={f.status === 'resolved' ? 'green' : 'amber'} label={f.status} /></td>
                  <td className="p-3 text-right">
                    {can('housekeeping.update') && f.status !== 'resolved' && (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => runAction(() => api.housekeeping.updateFacilityTicket(session, f.id, 'resolved'), 'Ticket resolved')}
                      >
                        Resolve
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={taskModal} onClose={() => setTaskModal(false)} title="Create Cleaning Task">
        <div className="space-y-3">
          <Select label="Task Type" value={taskKind} onChange={(e) => setTaskKind(e.target.value as HkTaskKind)}>
            <option value="ward_cleaning">Ward Cleaning</option>
            <option value="ot_terminal_clean">OT Terminal Clean</option>
            <option value="spill_sanitisation">Biohazard Spill Sanitisation</option>
          </Select>
          <Input label="Ward / Area" value={wardName} onChange={(e) => setWardName(e.target.value)} />
          <Input label="Assign Staff" value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setTaskModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.housekeeping.createTask(session, {
                    taskKind,
                    wardName,
                    priority: 'routine',
                    assignedToName: assignedTo,
                  });
                  setTaskModal(false);
                }, 'Task created')
              }
            >
              Create Task
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={bmwModal} onClose={() => setBmwModal(false)} title="Log Bio-Medical Waste (kg)">
        <div className="space-y-3">
          <Input label="Ward / Source" value={bmwWard} onChange={(e) => setBmwWard(e.target.value)} />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Yellow (Infectious kg)" type="number" value={yellowKg} onChange={(e) => setYellowKg(e.target.value)} />
            <Input label="Red (Plastics kg)" type="number" value={redKg} onChange={(e) => setRedKg(e.target.value)} />
            <Input label="White (Sharps kg)" type="number" value={whiteKg} onChange={(e) => setWhiteKg(e.target.value)} />
            <Input label="Blue (Glassware kg)" type="number" value={blueKg} onChange={(e) => setBlueKg(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setBmwModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.housekeeping.logBmw(session, {
                    wardName: bmwWard,
                    yellowKg: Number(yellowKg),
                    redKg: Number(redKg),
                    whiteKg: Number(whiteKg),
                    blueKg: Number(blueKg),
                    handedOverTo: 'Gujarat Enviro CBWTF',
                  });
                  setBmwModal(false);
                }, 'BMW logged')
              }
            >
              Save Manifest
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={facModal} onClose={() => setFacModal(false)} title="New Facility Maintenance Request">
        <div className="space-y-3">
          <Input label="Location" value={facLoc} onChange={(e) => setFacLoc(e.target.value)} />
          <Select label="Category" value={facCat} onChange={(e) => setFacCat(e.target.value as FacilityTicket['category'])}>
            <option value="Electrical">Electrical</option>
            <option value="Plumbing">Plumbing</option>
            <option value="HVAC">HVAC</option>
            <option value="Civil">Civil</option>
            <option value="Medical Gas Pipeline">Medical Gas Pipeline</option>
          </Select>
          <Input label="Issue Description" value={facDesc} onChange={(e) => setFacDesc(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setFacModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.housekeeping.createFacilityTicket(session, {
                    location: facLoc,
                    category: facCat,
                    description: facDesc,
                    priority: 'urgent',
                  });
                  setFacModal(false);
                  setFacLoc('');
                  setFacDesc('');
                }, 'Maintenance ticket raised')
              }
            >
              Submit Ticket
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
