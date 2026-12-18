import { useState } from 'react';
import { AlertTriangle, Cpu, Plus, Wrench } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { BiomedAsset, BiomedBreakdown } from '../../types/support';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatDateTimeIST, formatINR } from '../../utils/format';

export function BiomedicalPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [assetModal, setAssetModal] = useState(false);
  const [svcAsset, setSvcAsset] = useState<BiomedAsset | null>(null);
  const [brkAsset, setBrkAsset] = useState<BiomedAsset | null>(null);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [mfg, setMfg] = useState('');
  const [dept, setDept] = useState('Cardiac ICU');
  const [nextCal, setNextCal] = useState(new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10));
  const [amcVendor, setAmcVendor] = useState('');

  const [svcKind, setSvcKind] = useState<'calibration' | 'pm'>('calibration');
  const [svcCert, setSvcCert] = useState('CAL-2026-881');
  const [svcNextDue, setSvcNextDue] = useState(new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10));

  const [faultDesc, setFaultDesc] = useState('');
  const [severity, setSeverity] = useState<BiomedBreakdown['severity']>('major');

  if (!session) return null;
  const ws = api.biomedical.getWorkspace(session);
  const overdueAssets = ws.assets.filter((a) => a.isCalibrationOverdue);

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Biomedical action blocked', message: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Cpu className="h-5 w-5 text-indigo-600" />
            Biomedical Equipment, Calibration &amp; AMC
          </h1>
          <p className="text-xs text-slate-600">
            Asset register, preventive maintenance schedule, calibration logs, breakdown tickets &amp; overdue calibration flags
          </p>
        </div>
        {can('biomedical.create') && (
          <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setAssetModal(true)}>
            Register Asset
          </Button>
        )}
      </div>

      {overdueAssets.length > 0 && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-950 flex items-center gap-2.5">
          <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
          <span>
            <strong>Overdue Calibration Alert:</strong> {overdueAssets.map((a) => `${a.assetCode} (${a.name})`).join(', ')} — calibration due date has passed.
          </span>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <div className="border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-[#020B2D]">
          Equipment Asset Register ({ws.assets.length})
        </div>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200 text-left">
              <th className="p-3">Asset Code</th>
              <th className="p-3">Equipment &amp; Location</th>
              <th className="p-3">PM / Calibration Due</th>
              <th className="p-3">AMC</th>
              <th className="p-3">Status</th>
              <th className="p-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.assets.map((a) => (
              <tr key={a.id} className={a.isCalibrationOverdue ? 'bg-red-50/50' : ''}>
                <td className="p-3 font-mono font-semibold text-[#020B2D]">{a.assetCode}</td>
                <td className="p-3">
                  <div className="font-medium text-[#020B2D]">{a.name} ({a.manufacturer} {a.model})</div>
                  <div className="text-[11px] text-slate-500">{a.department} · {a.location} · SN: {a.serialNumber}</div>
                </td>
                <td className="p-3 text-[11px]">
                  <div>PM Due: {a.nextPmDate}</div>
                  <div className={a.isCalibrationOverdue ? 'font-bold text-red-700' : ''}>
                    Cal Due: {a.nextCalibrationDate} {a.isCalibrationOverdue ? '(OVERDUE)' : ''}
                  </div>
                </td>
                <td className="p-3 text-[11px]">{a.amcVendor ? `${a.amcVendor} (exp ${a.amcExpiry})` : 'In Warranty / None'}</td>
                <td className="p-3">
                  <StatusChip
                    tone={a.status === 'operational' ? 'green' : a.status === 'calibration_overdue' || a.status === 'under_repair' ? 'red' : 'amber'}
                    label={a.status}
                  />
                </td>
                <td className="p-3 text-right space-x-1.5">
                  {can('biomedical.update') && (
                    <Button size="sm" variant="primary" onClick={() => setSvcAsset(a)}>
                      Log PM / Cal
                    </Button>
                  )}
                  {can('biomedical.create') && (
                    <Button size="sm" variant="outline" leftIcon={<Wrench className="h-3.5 w-3.5" />} onClick={() => setBrkAsset(a)}>
                      Breakdown
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <div className="border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-[#020B2D]">
          Breakdown Tickets ({ws.breakdowns.length})
        </div>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200 text-left">
              <th className="p-3">Ticket #</th>
              <th className="p-3">Asset</th>
              <th className="p-3">Fault &amp; Severity</th>
              <th className="p-3">Cost / Downtime</th>
              <th className="p-3">Status</th>
              <th className="p-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.breakdowns.map((b) => (
              <tr key={b.id}>
                <td className="p-3 font-mono font-semibold">{b.ticketNumber}</td>
                <td className="p-3">{b.assetCode} — {b.assetName}</td>
                <td className="p-3">
                  <div>{b.faultDescription}</div>
                  <div className="text-[11px] text-slate-500">{b.severity} · {formatDateTimeIST(b.reportedAt)}</div>
                </td>
                <td className="p-3 font-mono">{formatINR(b.repairCostPaise)} {b.downtimeHours ? `(${b.downtimeHours}h)` : ''}</td>
                <td className="p-3"><StatusChip tone={b.status === 'resolved' ? 'green' : 'red'} label={b.status} /></td>
                <td className="p-3 text-right">
                  {can('biomedical.update') && b.status !== 'resolved' && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() =>
                        runAction(
                          () => api.biomedical.resolveBreakdown(session, b.id, { repairCostPaise: 250000, resolutionNotes: 'Calibrated & restored' }),
                          'Breakdown resolved'
                        )
                      }
                    >
                      Mark Resolved
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal open={assetModal} onClose={() => setAssetModal(false)} title="Register Biomedical Equipment">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Asset Code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="BME-OT-005" />
            <Input label="Department" value={dept} onChange={(e) => setDept(e.target.value)} />
          </div>
          <Input label="Equipment Name" value={name} onChange={(e) => setName(e.target.value)} />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Manufacturer" value={mfg} onChange={(e) => setMfg(e.target.value)} />
            <Input label="AMC Vendor (Optional)" value={amcVendor} onChange={(e) => setAmcVendor(e.target.value)} />
          </div>
          <Input label="Next Calibration Due Date" type="date" value={nextCal} onChange={(e) => setNextCal(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setAssetModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  const today = new Date().toISOString().slice(0, 10);
                  api.biomedical.registerAsset(session, {
                    assetCode: code,
                    name,
                    manufacturer: mfg,
                    model: 'Clinical Pro',
                    serialNumber: '',
                    department: dept,
                    location: dept,
                    purchaseDate: today,
                    warrantyUntil: nextCal,
                    amcVendor,
                    amcExpiry: nextCal,
                    nextPmDate: nextCal,
                    nextCalibrationDate: nextCal,
                  });
                  setAssetModal(false);
                }, 'Biomedical asset registered')
              }
            >
              Save Asset
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={Boolean(svcAsset)} onClose={() => setSvcAsset(null)} title={`Record PM / Calibration — ${svcAsset?.assetCode ?? ''}`}>
        {svcAsset && (
          <div className="space-y-3">
            <Select label="Service Type" value={svcKind} onChange={(e) => setSvcKind(e.target.value as 'calibration' | 'pm')}>
              <option value="calibration">Calibration</option>
              <option value="pm">Preventive Maintenance (PM)</option>
            </Select>
            <Input label="Certificate / Report #" value={svcCert} onChange={(e) => setSvcCert(e.target.value)} />
            <Input label="Next Due Date" type="date" value={svcNextDue} onChange={(e) => setSvcNextDue(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setSvcAsset(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.biomedical.recordServiceLog(session, {
                      assetId: svcAsset.id,
                      kind: svcKind,
                      performedDate: new Date().toISOString().slice(0, 10),
                      performedBy: session.userName,
                      certificateNo: svcCert,
                      result: 'pass',
                      nextDueDate: svcNextDue,
                    });
                    setSvcAsset(null);
                  }, 'Service certificate logged')
                }
              >
                Save Pass Log
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={Boolean(brkAsset)} onClose={() => setBrkAsset(null)} title={`Report Breakdown — ${brkAsset?.assetCode ?? ''}`}>
        {brkAsset && (
          <div className="space-y-3">
            <Select label="Severity" value={severity} onChange={(e) => setSeverity(e.target.value as BiomedBreakdown['severity'])}>
              <option value="critical">Critical (Patient Care Impact)</option>
              <option value="major">Major</option>
              <option value="minor">Minor</option>
            </Select>
            <Input label="Fault Description" value={faultDesc} onChange={(e) => setFaultDesc(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setBrkAsset(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.biomedical.reportBreakdown(session, { assetId: brkAsset.id, faultDescription: faultDesc, severity });
                    setBrkAsset(null);
                    setFaultDesc('');
                  }, 'Breakdown ticket created')
                }
              >
                Submit Breakdown
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
