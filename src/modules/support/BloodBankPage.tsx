import { useState } from 'react';
import { AlertTriangle, Droplets, Plus, Printer, ShieldAlert, TestTube } from 'lucide-react';
import { api, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { BloodComponentType, BloodGroup, BloodUnit, ScreeningMarkerResult } from '../../types/support';
import { Button, Input, Modal, PrintPreview, Select, StatusChip } from '../../components/ui';
import { formatDateTimeIST, formatINR } from '../../utils/format';

const GROUPS: BloodGroup[] = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'];
const COMPONENTS: BloodComponentType[] = [
  'Whole Blood',
  'PRBC',
  'FFP',
  'Platelet Concentrate',
  'Cryoprecipitate',
];

const STATUS_TONE: Record<BloodUnit['status'], 'neutral' | 'blue' | 'green' | 'amber' | 'red'> = {
  collected: 'blue',
  tested: 'amber',
  available: 'green',
  reserved: 'amber',
  issued: 'blue',
  transfused: 'neutral',
  discarded: 'red',
};

export function BloodBankPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<'inventory' | 'donors' | 'crossmatch' | 'reactions'>('inventory');

  const [donorModal, setDonorModal] = useState(false);
  const [collectModal, setCollectModal] = useState(false);
  const [screenUnit, setScreenUnit] = useState<BloodUnit | null>(null);
  const [xmUnit, setXmUnit] = useState<BloodUnit | null>(null);
  const [rxUnit, setRxUnit] = useState<BloodUnit | null>(null);
  const [printUnit, setPrintUnit] = useState<BloodUnit | null>(null);

  // Donor form
  const [dName, setDName] = useState('');
  const [dAge, setDAge] = useState('28');
  const [dSex, setDSex] = useState<'M' | 'F' | 'O'>('M');
  const [dGroup, setDGroup] = useState<BloodGroup>('O+');
  const [dMobile, setDMobile] = useState('');

  // Collect form
  const [cDonorId, setCDonorId] = useState('');
  const [cComp, setCComp] = useState<BloodComponentType>('PRBC');
  const [cVol, setCVol] = useState('350');
  const [cExpDays, setCExpDays] = useState('35');

  // Screening form
  const [scr, setScr] = useState<Record<'hiv' | 'hbv' | 'hcv' | 'malaria' | 'syphilis', ScreeningMarkerResult>>({
    hiv: 'non_reactive',
    hbv: 'non_reactive',
    hcv: 'non_reactive',
    malaria: 'non_reactive',
    syphilis: 'non_reactive',
  });

  // Crossmatch form
  const [xmPatientId, setXmPatientId] = useState('');
  const [xmCompat, setXmCompat] = useState<'compatible' | 'incompatible'>('compatible');

  // Reaction form
  const [rxSeverity, setRxSeverity] = useState<'mild' | 'moderate' | 'severe_hemolytic'>('mild');
  const [rxSymptoms, setRxSymptoms] = useState('');
  const [rxAction, setRxAction] = useState('');

  if (!session) return null;
  const db = getDb();
  const ws = api.bloodBank.getWorkspace(session);
  const patients = db.patients.filter((p) => p.tenantId === session.tenantId && p.deletedAt === null);
  const hosp = db.hospitals.find((h) => h.id === session.hospitalId);
  const nowIso = new Date().toISOString();

  const refresh = () => setTick((n) => n + 1);

  const runAction = (fn: () => void, successTitle: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title: successTitle });
      refresh();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Blood Bank action blocked',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Droplets className="h-5 w-5 text-red-600" />
            Blood Bank &amp; Transfusion Services
          </h1>
          <p className="text-xs text-slate-600">
            Component inventory by group, TTI screening, expiry blocking, crossmatch gating &amp; reaction register
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can('blood_bank.create') && (
            <>
              <Button variant="outline" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setDonorModal(true)}>
                Register Donor
              </Button>
              <Button
                variant="primary"
                leftIcon={<Droplets className="h-4 w-4" />}
                onClick={() => {
                  setCDonorId(ws.donors.find((d) => d.eligibilityStatus === 'eligible')?.id ?? '');
                  setCollectModal(true);
                }}
              >
                Collect Unit
              </Button>
            </>
          )}
        </div>
      </div>

      {ws.expiredBlockingCount > 0 && (
        <div className="flex items-center gap-3 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-900">
          <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
          <span>
            <strong>{ws.expiredBlockingCount} expired blood unit(s)</strong> are blocked from crossmatch and issue. Please quarantine-discard them from the inventory register.
          </span>
        </div>
      )}

      {/* Inventory Matrix */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 overflow-x-auto">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
          Live Unexpired Stock Matrix (Available + Reserved Units)
        </h2>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1.5 pr-3">Blood Group</th>
              {COMPONENTS.map((c) => (
                <th key={c} className="py-1.5 px-2 text-center">{c}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.inventoryMatrix.map((row) => (
              <tr key={row.bloodGroup}>
                <td className="py-1.5 pr-3 font-bold text-[#020B2D]">{row.bloodGroup}</td>
                {COMPONENTS.map((c) => (
                  <td key={c} className="py-1.5 px-2 text-center font-mono tabular-nums">
                    <span className={row[c] > 0 ? 'font-bold text-emerald-700' : 'text-slate-300'}>
                      {row[c]}
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 border-b border-slate-200">
        {(['inventory', 'donors', 'crossmatch', 'reactions'] as const).map((tKey) => (
          <button
            key={tKey}
            type="button"
            onClick={() => setTab(tKey)}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 cursor-pointer capitalize ${
              tab === tKey ? 'border-[#020B2D] text-[#020B2D]' : 'border-transparent text-slate-500'
            }`}
          >
            {tKey === 'inventory'
              ? `Units & Issue (${ws.units.length})`
              : tKey === 'donors'
              ? `Donors (${ws.donors.length})`
              : tKey === 'crossmatch'
              ? `Crossmatches (${ws.crossmatches.length})`
              : `Reactions (${ws.reactions.length})`}
          </button>
        ))}
      </div>

      {tab === 'inventory' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Unit #</th>
                <th className="p-3">Group / Component</th>
                <th className="p-3">Donor &amp; Expiry</th>
                <th className="p-3">Screening</th>
                <th className="p-3">Status / Patient</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.units.map((u) => {
                const isExpired = u.expiresAt < nowIso;
                const xm = u.crossmatchId ? ws.crossmatches.find((c) => c.id === u.crossmatchId) : undefined;
                return (
                  <tr key={u.id} className={isExpired && u.status !== 'discarded' ? 'bg-red-50/60' : ''}>
                    <td className="p-3 font-mono font-semibold text-[#020B2D]">{u.unitNumber}</td>
                    <td className="p-3">
                      <span className="font-bold text-red-700">{u.bloodGroup}</span> · {u.component} ({u.volumeMl} mL)
                    </td>
                    <td className="p-3">
                      <div>{u.donorName}</div>
                      <div className={`text-[11px] ${isExpired ? 'font-bold text-red-700' : 'text-slate-500'}`}>
                        Exp: {u.expiresAt.slice(0, 10)} {isExpired ? '(EXPIRED)' : ''}
                      </div>
                    </td>
                    <td className="p-3 text-[11px]">
                      HIV: {u.screening.hiv} · HBV: {u.screening.hbv}
                    </td>
                    <td className="p-3 space-y-1">
                      <StatusChip tone={STATUS_TONE[u.status]} label={u.status} />
                      {(u.reservedForPatientName || u.issuedToPatientName) && (
                        <div className="text-[11px] text-slate-600">
                          {u.issuedToPatientName ?? u.reservedForPatientName}
                          {xm ? ` (${xm.crossmatchNumber})` : ''}
                        </div>
                      )}
                    </td>
                    <td className="p-3 text-right space-x-1.5 whitespace-nowrap">
                      {can('blood_bank.update') && (u.status === 'collected' || u.status === 'tested') && (
                        <Button size="sm" variant="outline" onClick={() => setScreenUnit(u)}>
                          Screen TTI
                        </Button>
                      )}
                      {can('blood_bank.update') && (u.status === 'available' || u.status === 'reserved') && !isExpired && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setXmPatientId(patients[0]?.id ?? '');
                            setXmUnit(u);
                          }}
                        >
                          Crossmatch
                        </Button>
                      )}
                      {can('blood_bank.approve') && u.status === 'reserved' && u.crossmatchId && u.reservedForPatientId && !isExpired && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() =>
                            runAction(
                              () =>
                                api.bloodBank.issueUnit(session, {
                                  unitId: u.id,
                                  patientId: u.reservedForPatientId!,
                                  crossmatchId: u.crossmatchId!,
                                }),
                              `Issued ${u.unitNumber} & posted charge`
                            )
                          }
                        >
                          Issue Unit
                        </Button>
                      )}
                      {can('blood_bank.update') && u.status === 'issued' && (
                        <>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                              runAction(
                                () => api.bloodBank.transitionUnitStatus(session, u.id, 'transfused'),
                                'Marked transfused'
                              )
                            }
                          >
                            Mark Transfused
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setRxUnit(u)}>
                            Log Reaction
                          </Button>
                        </>
                      )}
                      {can('blood_bank.update') && u.status !== 'transfused' && u.status !== 'discarded' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            runAction(
                              () =>
                                api.bloodBank.transitionUnitStatus(
                                  session,
                                  u.id,
                                  'discarded',
                                  isExpired ? 'Expired shelf life quarantine discard' : 'Damaged / non-utilised discard'
                                ),
                              'Unit discarded'
                            )
                          }
                        >
                          Discard
                        </Button>
                      )}
                      {(u.status === 'issued' || u.status === 'transfused') && (
                        <Button size="sm" variant="outline" leftIcon={<Printer className="h-3.5 w-3.5" />} onClick={() => setPrintUnit(u)}>
                          Slip
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'donors' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Donor Code</th>
                <th className="p-3">Name</th>
                <th className="p-3">Group</th>
                <th className="p-3">Age / Sex</th>
                <th className="p-3">Mobile</th>
                <th className="p-3">Eligibility</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.donors.map((d) => (
                <tr key={d.id}>
                  <td className="p-3 font-mono font-semibold">{d.donorCode}</td>
                  <td className="p-3 font-medium text-[#020B2D]">{d.fullName}</td>
                  <td className="p-3 font-bold text-red-700">{d.bloodGroup}</td>
                  <td className="p-3">{d.age}y / {d.sex}</td>
                  <td className="p-3 font-mono">{d.mobile}</td>
                  <td className="p-3">
                    <StatusChip tone={d.eligibilityStatus === 'eligible' ? 'green' : 'red'} label={d.eligibilityStatus} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'crossmatch' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Crossmatch #</th>
                <th className="p-3">Unit #</th>
                <th className="p-3">Patient</th>
                <th className="p-3">Compatibility</th>
                <th className="p-3">Tested By</th>
                <th className="p-3">Valid Until</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.crossmatches.map((c) => (
                <tr key={c.id}>
                  <td className="p-3 font-mono font-semibold">{c.crossmatchNumber}</td>
                  <td className="p-3 font-mono">{c.unitNumber} ({c.unitBloodGroup})</td>
                  <td className="p-3">{c.patientName} ({c.patientUhid})</td>
                  <td className="p-3">
                    <StatusChip tone={c.compatibility === 'compatible' ? 'green' : 'red'} label={c.compatibility} />
                  </td>
                  <td className="p-3">{c.testedByName}</td>
                  <td className="p-3 text-[11px]">{formatDateTimeIST(c.validUntil)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'reactions' && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
          {ws.reactions.length === 0 ? (
            <p className="text-xs text-slate-500">No adverse transfusion reactions reported.</p>
          ) : (
            ws.reactions.map((r) => (
              <div key={r.id} className="rounded-lg border border-red-200 bg-red-50/40 p-3 text-xs flex justify-between gap-4">
                <div>
                  <div className="font-bold text-[#020B2D] flex items-center gap-2">
                    <ShieldAlert className="h-4 w-4 text-red-600" />
                    {r.unitNumber} — {r.patientName} ({r.severity})
                  </div>
                  <div className="text-slate-600 mt-1">Symptoms: {r.symptoms} · Action: {r.actionTaken}</div>
                </div>
                <div className="text-[11px] text-slate-500">{formatDateTimeIST(r.reportedAt)}</div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Donor Modal */}
      <Modal open={donorModal} onClose={() => setDonorModal(false)} title="Register Blood Donor">
        <div className="space-y-3">
          <Input label="Donor Full Name" value={dName} onChange={(e) => setDName(e.target.value)} />
          <div className="grid grid-cols-3 gap-3">
            <Input label="Age (18-65)" type="number" value={dAge} onChange={(e) => setDAge(e.target.value)} />
            <Select label="Sex" value={dSex} onChange={(e) => setDSex(e.target.value as 'M' | 'F' | 'O')}>
              <option value="M">Male</option>
              <option value="F">Female</option>
              <option value="O">Other</option>
            </Select>
            <Select label="Blood Group" value={dGroup} onChange={(e) => setDGroup(e.target.value as BloodGroup)}>
              {GROUPS.map((g) => <option key={g} value={g}>{g}</option>)}
            </Select>
          </div>
          <Input label="Mobile (10 digits)" value={dMobile} onChange={(e) => setDMobile(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setDonorModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.bloodBank.registerDonor(session, {
                    fullName: dName,
                    age: Number(dAge),
                    sex: dSex,
                    bloodGroup: dGroup,
                    mobile: dMobile,
                    eligibilityStatus: 'eligible',
                  });
                  setDonorModal(false);
                  setDName('');
                  setDMobile('');
                }, 'Donor registered')
              }
            >
              Save Donor
            </Button>
          </div>
        </div>
      </Modal>

      {/* Collect Modal */}
      <Modal open={collectModal} onClose={() => setCollectModal(false)} title="Collect Blood Unit">
        <div className="space-y-3">
          <Select label="Eligible Donor" value={cDonorId} onChange={(e) => setCDonorId(e.target.value)}>
            {ws.donors.filter((d) => d.eligibilityStatus === 'eligible').map((d) => (
              <option key={d.id} value={d.id}>{d.donorCode} — {d.fullName} ({d.bloodGroup})</option>
            ))}
          </Select>
          <div className="grid grid-cols-3 gap-3">
            <Select label="Component" value={cComp} onChange={(e) => setCComp(e.target.value as BloodComponentType)}>
              {COMPONENTS.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
            <Input label="Volume (mL)" type="number" value={cVol} onChange={(e) => setCVol(e.target.value)} />
            <Input label="Shelf Life (Days)" type="number" value={cExpDays} onChange={(e) => setCExpDays(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setCollectModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  const exp = new Date(Date.now() + Number(cExpDays) * 86400000).toISOString();
                  api.bloodBank.collectUnit(session, {
                    donorId: cDonorId,
                    component: cComp,
                    volumeMl: Number(cVol),
                    expiresAt: exp,
                  });
                  setCollectModal(false);
                }, 'Blood unit collected')
              }
            >
              Record Collection
            </Button>
          </div>
        </div>
      </Modal>

      {/* Screening Modal */}
      <Modal open={Boolean(screenUnit)} onClose={() => setScreenUnit(null)} title={`TTI Screening — ${screenUnit?.unitNumber ?? ''}`}>
        {screenUnit && (
          <div className="space-y-3">
            {(['hiv', 'hbv', 'hcv', 'malaria', 'syphilis'] as const).map((k) => (
              <Select
                key={k}
                label={k.toUpperCase()}
                value={scr[k]}
                onChange={(e) => setScr({ ...scr, [k]: e.target.value as ScreeningMarkerResult })}
              >
                <option value="non_reactive">Non-Reactive</option>
                <option value="reactive">Reactive (Quarantine Discard)</option>
                <option value="pending">Pending</option>
              </Select>
            ))}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setScreenUnit(null)}>Cancel</Button>
              <Button
                variant="primary"
                leftIcon={<TestTube className="h-4 w-4" />}
                onClick={() =>
                  runAction(() => {
                    api.bloodBank.recordScreening(session, screenUnit.id, scr, true);
                    setScreenUnit(null);
                  }, 'TTI screening saved')
                }
              >
                Save Screening
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Crossmatch Modal */}
      <Modal open={Boolean(xmUnit)} onClose={() => setXmUnit(null)} title={`Crossmatch Unit ${xmUnit?.unitNumber ?? ''}`}>
        {xmUnit && (
          <div className="space-y-3">
            <Select label="Recipient Patient" value={xmPatientId} onChange={(e) => setXmPatientId(e.target.value)}>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>{p.fullName} ({p.uhid}) · {p.bloodGroup ?? '?'}</option>
              ))}
            </Select>
            <Select label="Compatibility Result" value={xmCompat} onChange={(e) => setXmCompat(e.target.value as 'compatible' | 'incompatible')}>
              <option value="compatible">Compatible (Reserve for Patient)</option>
              <option value="incompatible">Incompatible</option>
            </Select>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setXmUnit(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.bloodBank.performCrossmatch(session, {
                      unitId: xmUnit.id,
                      patientId: xmPatientId,
                      compatibility: xmCompat,
                    });
                    setXmUnit(null);
                  }, 'Crossmatch recorded')
                }
              >
                Save Crossmatch
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Reaction Modal */}
      <Modal open={Boolean(rxUnit)} onClose={() => setRxUnit(null)} title={`Report Transfusion Reaction — ${rxUnit?.unitNumber ?? ''}`}>
        {rxUnit && (
          <div className="space-y-3">
            <Select label="Severity" value={rxSeverity} onChange={(e) => setRxSeverity(e.target.value as 'mild' | 'moderate' | 'severe_hemolytic')}>
              <option value="mild">Mild (Urticaria / Chills)</option>
              <option value="moderate">Moderate (Febrile non-hemolytic)</option>
              <option value="severe_hemolytic">Severe Hemolytic / Anaphylactic</option>
            </Select>
            <Input label="Symptoms" value={rxSymptoms} onChange={(e) => setRxSymptoms(e.target.value)} />
            <Input label="Immediate Action Taken" value={rxAction} onChange={(e) => setRxAction(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setRxUnit(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.bloodBank.reportReaction(session, {
                      unitId: rxUnit.id,
                      severity: rxSeverity,
                      symptoms: rxSymptoms,
                      actionTaken: rxAction,
                    });
                    setRxUnit(null);
                    setRxSymptoms('');
                    setRxAction('');
                  }, 'Transfusion reaction logged')
                }
              >
                Submit Reaction
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Print Slip */}
      <PrintPreview
        open={Boolean(printUnit)}
        onClose={() => setPrintUnit(null)}
        title={`Blood Issue & Compatibility Slip — ${printUnit?.unitNumber ?? ''}`}
        letterhead={hosp?.letterhead}
      >
        {printUnit && (
          <div className="space-y-3 text-xs">
            <h3 className="text-sm font-bold border-b pb-1">Blood Component Issue &amp; Crossmatch Slip</h3>
            <div className="grid grid-cols-2 gap-2">
              <div><strong>Unit Number:</strong> {printUnit.unitNumber}</div>
              <div><strong>Component:</strong> {printUnit.bloodGroup} {printUnit.component} ({printUnit.volumeMl} mL)</div>
              <div><strong>Patient:</strong> {printUnit.issuedToPatientName} ({printUnit.issuedToPatientUhid})</div>
              <div><strong>Issued At:</strong> {printUnit.issuedAt ? formatDateTimeIST(printUnit.issuedAt) : '-'}</div>
              <div><strong>Issued By:</strong> {printUnit.issuedByName}</div>
              <div><strong>Processing Fee:</strong> {formatINR(BLOOD_COMPONENT_FEES_UI[printUnit.component] ?? 150000)}</div>
            </div>
          </div>
        )}
      </PrintPreview>
    </div>
  );
}

const BLOOD_COMPONENT_FEES_UI: Record<BloodComponentType, number> = {
  'Whole Blood': 185000,
  PRBC: 165000,
  FFP: 95000,
  'Platelet Concentrate': 125000,
  Cryoprecipitate: 110000,
};
