import { useState } from 'react';
import { FileBadge, Plus, Printer, ShieldCheck } from 'lucide-react';
import { api, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { MortuaryRecord } from '../../types/support';
import { Button, Input, Modal, PrintPreview, Select, StatusChip } from '../../components/ui';
import { formatDateTimeIST } from '../../utils/format';

export function MortuaryPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [admitModal, setAdmitModal] = useState(false);
  const [tagTarget, setTagTarget] = useState<MortuaryRecord | null>(null);
  const [releaseTarget, setReleaseTarget] = useState<MortuaryRecord | null>(null);
  const [printRec, setPrintRec] = useState<MortuaryRecord | null>(null);

  const [deceasedName, setDeceasedName] = useState('');
  const [age, setAge] = useState('65');
  const [sex, setSex] = useState<'M' | 'F' | 'O'>('M');
  const [cause, setCause] = useState('');
  const [chamber, setChamber] = useState('MORT-CH-02');
  const [isMlc, setIsMlc] = useState(false);
  const [policeStation, setPoliceStation] = useState('');

  const [tagNo, setTagNo] = useState('TAG-2026-009');
  const [mccdNo, setMccdNo] = useState('MCCD-AHM-2026-0911');
  const [nocOk, setNocOk] = useState(false);

  const [relName, setRelName] = useState('');
  const [relRelation, setRelRelation] = useState('Son');
  const [relIdProof, setRelIdProof] = useState('');

  if (!session) return null;
  const db = getDb();
  const ws = api.mortuary.getWorkspace(session);
  const hosp = db.hospitals.find((h) => h.id === session.hospitalId);

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Mortuary action blocked', message: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <FileBadge className="h-5 w-5 text-slate-700" />
            Mortuary Register &amp; Release Control
          </h1>
          <p className="text-xs text-slate-600">
            Chamber tracking, body tagging, MCCD &amp; Police NOC verification, accounts billing clearance &amp; release slip
          </p>
        </div>
        {can('mortuary.create') && (
          <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setAdmitModal(true)}>
            Admit to Mortuary
          </Button>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200 text-left">
              <th className="p-3">Mortuary # / Chamber</th>
              <th className="p-3">Deceased &amp; Cause</th>
              <th className="p-3">Tag &amp; Documents</th>
              <th className="p-3">Billing Clearance</th>
              <th className="p-3">Status</th>
              <th className="p-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.records.map((r) => (
              <tr key={r.id}>
                <td className="p-3 font-mono font-semibold text-[#020B2D]">
                  <div>{r.mortuaryNumber}</div>
                  <div className="text-[11px] text-slate-500">{r.chamberCode}</div>
                </td>
                <td className="p-3">
                  <div className="font-medium text-[#020B2D]">{r.deceasedName} ({r.ageYears}y/{r.sex})</div>
                  <div className="text-[11px] text-slate-500">{r.causeOfDeath} {r.isMlc ? `· MLC (${r.mlcPoliceStation})` : ''}</div>
                </td>
                <td className="p-3 text-[11px]">
                  <div>Tag: <strong>{r.tagNumber ?? 'Pending'}</strong></div>
                  <div>MCCD: <strong>{r.deathCertificateNo ?? 'Pending'}</strong></div>
                  {r.isMlc && <div>Police NOC: <strong>{r.nocPoliceObtained ? 'Obtained' : 'Pending'}</strong></div>}
                </td>
                <td className="p-3">
                  <StatusChip tone={r.billingCleared ? 'green' : 'amber'} label={r.billingCleared ? 'Cleared' : 'Dues Check Pending'} />
                </td>
                <td className="p-3">
                  <StatusChip tone={r.status === 'released' ? 'green' : 'blue'} label={r.status} />
                </td>
                <td className="p-3 text-right space-x-1.5">
                  {can('mortuary.update') && r.status !== 'released' && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setTagNo(r.tagNumber ?? `TAG-${Date.now().toString().slice(-4)}`);
                        setMccdNo(r.deathCertificateNo ?? '');
                        setNocOk(r.nocPoliceObtained);
                        setTagTarget(r);
                      }}
                    >
                      Tag / Docs
                    </Button>
                  )}
                  {can('mortuary.approve') && !r.billingCleared && r.status !== 'released' && (
                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<ShieldCheck className="h-3.5 w-3.5" />}
                      onClick={() => runAction(() => api.mortuary.clearBilling(session, r.id), 'Billing clearance granted')}
                    >
                      Clear Billing
                    </Button>
                  )}
                  {can('mortuary.approve') && r.status !== 'released' && (
                    <Button size="sm" variant="primary" onClick={() => setReleaseTarget(r)}>
                      Authorise Release
                    </Button>
                  )}
                  {r.status === 'released' && (
                    <Button size="sm" variant="outline" leftIcon={<Printer className="h-3.5 w-3.5" />} onClick={() => setPrintRec(r)}>
                      Slip
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal open={admitModal} onClose={() => setAdmitModal(false)} title="Admit Body to Mortuary">
        <div className="space-y-3">
          <Input label="Deceased Full Name" value={deceasedName} onChange={(e) => setDeceasedName(e.target.value)} />
          <div className="grid grid-cols-3 gap-3">
            <Input label="Age" type="number" value={age} onChange={(e) => setAge(e.target.value)} />
            <Select label="Sex" value={sex} onChange={(e) => setSex(e.target.value as 'M' | 'F' | 'O')}>
              <option value="M">M</option>
              <option value="F">F</option>
              <option value="O">O</option>
            </Select>
            <Input label="Chamber Code" value={chamber} onChange={(e) => setChamber(e.target.value)} />
          </div>
          <Input label="Cause of Death" value={cause} onChange={(e) => setCause(e.target.value)} />
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={isMlc} onChange={(e) => setIsMlc(e.target.checked)} />
            <span>Medico-Legal Case (MLC — requires Police NOC before release)</span>
          </label>
          {isMlc && <Input label="Police Station" value={policeStation} onChange={(e) => setPoliceStation(e.target.value)} />}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setAdmitModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.mortuary.admitBody(session, {
                    deceasedName,
                    ageYears: Number(age),
                    sex,
                    dateTimeOfDeath: new Date().toISOString(),
                    causeOfDeath: cause,
                    isMlc,
                    mlcPoliceStation: policeStation,
                    chamberCode: chamber,
                  });
                  setAdmitModal(false);
                }, 'Mortuary record registered')
              }
            >
              Register
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={Boolean(tagTarget)} onClose={() => setTagTarget(null)} title={`Tag & Verify Docs — ${tagTarget?.mortuaryNumber ?? ''}`}>
        {tagTarget && (
          <div className="space-y-3">
            <Input label="Body Tag Number" value={tagNo} onChange={(e) => setTagNo(e.target.value)} />
            <Input label="Death Certificate (MCCD) #" value={mccdNo} onChange={(e) => setMccdNo(e.target.value)} />
            {tagTarget.isMlc && (
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={nocOk} onChange={(e) => setNocOk(e.target.checked)} />
                <span>Police NOC / Post-Mortem Release Order Received</span>
              </label>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setTagTarget(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.mortuary.tagAndPrepareDocs(session, tagTarget.id, {
                      tagNumber: tagNo,
                      deathCertificateNo: mccdNo,
                      nocPoliceObtained: nocOk,
                    });
                    setTagTarget(null);
                  }, 'Tag & documents saved')
                }
              >
                Save
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={Boolean(releaseTarget)} onClose={() => setReleaseTarget(null)} title={`Authorise Release — ${releaseTarget?.mortuaryNumber ?? ''}`}>
        {releaseTarget && (
          <div className="space-y-3">
            <Input label="Relative / Claimant Full Name" value={relName} onChange={(e) => setRelName(e.target.value)} />
            <div className="grid grid-cols-2 gap-3">
              <Input label="Relationship" value={relRelation} onChange={(e) => setRelRelation(e.target.value)} />
              <Input label="Government ID Proof #" value={relIdProof} onChange={(e) => setRelIdProof(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setReleaseTarget(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.mortuary.releaseBody(session, releaseTarget.id, {
                      relativeName: relName,
                      relativeRelation: relRelation,
                      relativeIdProof: relIdProof,
                    });
                    setReleaseTarget(null);
                  }, 'Mortuary release authorised')
                }
              >
                Confirm Release
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <PrintPreview
        open={Boolean(printRec)}
        onClose={() => setPrintRec(null)}
        title={`Mortuary Release Certificate — ${printRec?.mortuaryNumber ?? ''}`}
        letterhead={hosp?.letterhead}
      >
        {printRec && (
          <div className="space-y-3 text-xs">
            <h3 className="text-sm font-bold border-b pb-1">Mortuary Handover &amp; Release Slip</h3>
            <div className="grid grid-cols-2 gap-2">
              <div><strong>Mortuary #:</strong> {printRec.mortuaryNumber}</div>
              <div><strong>Deceased Name:</strong> {printRec.deceasedName}</div>
              <div><strong>Tag #:</strong> {printRec.tagNumber}</div>
              <div><strong>MCCD #:</strong> {printRec.deathCertificateNo}</div>
              <div><strong>Claimant:</strong> {printRec.relativeName} ({printRec.relativeRelation})</div>
              <div><strong>Released At:</strong> {printRec.releasedAt ? formatDateTimeIST(printRec.releasedAt) : '-'}</div>
            </div>
          </div>
        )}
      </PrintPreview>
    </div>
  );
}
