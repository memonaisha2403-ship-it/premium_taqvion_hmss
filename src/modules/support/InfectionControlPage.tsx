import { useState } from 'react';
import { AlertOctagon, Biohazard, Plus, ShieldAlert } from 'lucide-react';
import { api, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { HaiCase, HaiStatus, HaiType, HandHygieneAudit } from '../../types/support';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';

export function InfectionControlPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [haiModal, setHaiModal] = useState(false);
  const [hhModal, setHhModal] = useState(false);

  const [patientId, setPatientId] = useState('');
  const [wardName, setWardName] = useState('Cardiac ICU');
  const [bedCode, setBedCode] = useState('AHM-ICU-01');
  const [haiType, setHaiType] = useState<HaiType>('CAUTI');
  const [organism, setOrganism] = useState('');
  const [isolationReq, setIsolationReq] = useState(true);
  const [isolationType, setIsolationType] = useState<HaiCase['isolationType']>('Contact');

  const [hhWard, setHhWard] = useState('Cardiac ICU');
  const [hhRole, setHhRole] = useState<HandHygieneAudit['staffCategory']>('Nurses');
  const [hhTotal, setHhTotal] = useState('25');
  const [hhComp, setHhComp] = useState('22');

  if (!session) return null;
  const db = getDb();
  const ws = api.infectionControl.getWorkspace(session);
  const patients = db.patients.filter((p) => p.tenantId === session.tenantId && p.deletedAt === null);

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Action failed', message: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Biohazard className="h-5 w-5 text-amber-600" />
            Infection Control &amp; HAI Surveillance
          </h1>
          <p className="text-xs text-slate-600">
            HAI surveillance (CAUTI/CLABSI/VAP/SSI), isolation flags, automated outbreak cluster rule &amp; WHO hand-hygiene audits
          </p>
        </div>
        {can('infection_control.create') && (
          <div className="flex gap-2">
            <Button variant="outline" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setHhModal(true)}>
              Hand-Hygiene Audit
            </Button>
            <Button
              variant="primary"
              leftIcon={<ShieldAlert className="h-4 w-4" />}
              onClick={() => {
                setPatientId(patients[0]?.id ?? '');
                setHaiModal(true);
              }}
            >
              Report HAI Case
            </Button>
          </div>
        )}
      </div>

      {ws.outbreakAlerts.map((al) => (
        <div key={al.key} className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-950 flex items-center gap-2.5">
          <AlertOctagon className="h-4 w-4 text-red-600 shrink-0" />
          <span><strong>{al.message}</strong></span>
        </div>
      ))}

      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <div className="border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-[#020B2D]">
          HAI Case &amp; Isolation Surveillance ({ws.cases.length})
        </div>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200 text-left">
              <th className="p-3">Case #</th>
              <th className="p-3">Patient &amp; Location</th>
              <th className="p-3">HAI Type &amp; Organism</th>
              <th className="p-3">Isolation</th>
              <th className="p-3">Status</th>
              <th className="p-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.cases.map((c) => (
              <tr key={c.id}>
                <td className="p-3 font-mono font-semibold text-[#020B2D]">{c.caseNumber}</td>
                <td className="p-3">
                  <div className="font-medium">{c.patientName} ({c.patientUhid})</div>
                  <div className="text-[11px] text-slate-500">{c.wardName} · {c.bedCode}</div>
                </td>
                <td className="p-3">
                  <span className="font-bold text-[#020B2D]">{c.infectionType}</span> — {c.organism}
                </td>
                <td className="p-3">
                  {c.isolationRequired ? (
                    <StatusChip tone="red" label={`${c.isolationType ?? 'Contact'} Isolation`} />
                  ) : (
                    <span className="text-slate-400">Standard</span>
                  )}
                </td>
                <td className="p-3">
                  <StatusChip
                    tone={c.status === 'resolved' ? 'green' : c.status === 'confirmed' ? 'red' : 'amber'}
                    label={c.status}
                  />
                </td>
                <td className="p-3 text-right space-x-1.5">
                  {can('infection_control.update') && c.status === 'suspected' && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => runAction(() => api.infectionControl.updateHaiStatus(session, c.id, 'confirmed'), 'HAI confirmed')}
                    >
                      Confirm HAI
                    </Button>
                  )}
                  {can('infection_control.update') && c.status !== 'resolved' && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        runAction(
                          () => api.infectionControl.updateHaiStatus(session, c.id, 'resolved' as HaiStatus),
                          'HAI resolved & isolation cleared'
                        )
                      }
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

      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <div className="border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-[#020B2D]">
          Hand-Hygiene Compliance Audits ({ws.audits.length})
        </div>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200 text-left">
              <th className="p-3">Date</th>
              <th className="p-3">Ward</th>
              <th className="p-3">Staff Category</th>
              <th className="p-3">Compliant / Observed</th>
              <th className="p-3">Compliance %</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.audits.map((a) => (
              <tr key={a.id}>
                <td className="p-3 font-mono">{a.auditDate}</td>
                <td className="p-3">{a.wardName}</td>
                <td className="p-3">{a.staffCategory}</td>
                <td className="p-3 font-mono">{a.compliantMoments} / {a.opportunitiesObserved}</td>
                <td className="p-3">
                  <StatusChip tone={a.compliancePercent >= 85 ? 'green' : 'amber'} label={`${a.compliancePercent}%`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal open={haiModal} onClose={() => setHaiModal(false)} title="Report Surveillance HAI Case">
        <div className="space-y-3">
          <Select label="Patient" value={patientId} onChange={(e) => setPatientId(e.target.value)}>
            {patients.map((p) => <option key={p.id} value={p.id}>{p.fullName} ({p.uhid})</option>)}
          </Select>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Ward" value={wardName} onChange={(e) => setWardName(e.target.value)} />
            <Input label="Bed Code" value={bedCode} onChange={(e) => setBedCode(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Select label="HAI Type" value={haiType} onChange={(e) => setHaiType(e.target.value as HaiType)}>
              <option value="CAUTI">CAUTI</option>
              <option value="CLABSI">CLABSI</option>
              <option value="VAP">VAP</option>
              <option value="SSI">SSI</option>
              <option value="MDRO">MDRO</option>
            </Select>
            <Input label="Organism" value={organism} onChange={(e) => setOrganism(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={isolationReq} onChange={(e) => setIsolationReq(e.target.checked)} />
            <span>Isolation Precautions Required</span>
          </label>
          {isolationReq && (
            <Select label="Isolation Type" value={isolationType} onChange={(e) => setIsolationType(e.target.value as HaiCase['isolationType'])}>
              <option value="Contact">Contact</option>
              <option value="Droplet">Droplet</option>
              <option value="Airborne">Airborne</option>
              <option value="Protective">Protective</option>
            </Select>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setHaiModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.infectionControl.reportHaiCase(session, {
                    patientId,
                    wardName,
                    bedCode,
                    infectionType: haiType,
                    organism,
                    isolationRequired: isolationReq,
                    isolationType,
                  });
                  setHaiModal(false);
                }, 'HAI surveillance case logged')
              }
            >
              Submit Case
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={hhModal} onClose={() => setHhModal(false)} title="Record Hand-Hygiene Audit">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Ward" value={hhWard} onChange={(e) => setHhWard(e.target.value)} />
            <Select label="Staff Category" value={hhRole} onChange={(e) => setHhRole(e.target.value as HandHygieneAudit['staffCategory'])}>
              <option value="Nurses">Nurses</option>
              <option value="Doctors">Doctors</option>
              <option value="Technicians">Technicians</option>
              <option value="Housekeeping">Housekeeping</option>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Opportunities Observed" type="number" value={hhTotal} onChange={(e) => setHhTotal(e.target.value)} />
            <Input label="Compliant Moments" type="number" value={hhComp} onChange={(e) => setHhComp(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setHhModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.infectionControl.recordHandHygieneAudit(session, {
                    wardName: hhWard,
                    staffCategory: hhRole,
                    opportunitiesObserved: Number(hhTotal),
                    compliantMoments: Number(hhComp),
                  });
                  setHhModal(false);
                }, 'Hand-hygiene audit saved')
              }
            >
              Save Audit
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
