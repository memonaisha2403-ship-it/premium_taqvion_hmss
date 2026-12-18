import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Copy, Lock, Plus, Printer, Search, ShieldAlert, Star, Trash2 } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { AllergyRecord, Encounter, Prescription, PrescriptionItem, PrescriptionTemplate } from '../../types/emr';
import type { Patient } from '../../types/patient';
import { searchDrugs } from '../../data/drugs';
import { DEMO_CLINICAL_RULE_NOTICE } from '../../utils/clinicalAlerts';
import { formatISTDateTime } from '../../utils/format';
import { Button, Input, Select, StatusChip, Textarea } from '../../components/ui';
import { RxPrintModal } from './RxPrintModal';

interface Props {
  encounter: Encounter;
  patient: Patient;
  allergies: AllergyRecord[];
  prescriptions: Prescription[];
  attendingDoctors: { id: string; name: string; department: string }[];
  onRefresh: () => void;
}

export function EPrescriptionPanel({
  encounter,
  patient,
  allergies,
  prescriptions,
  attendingDoctors,
  onRefresh,
}: Props) {
  const { session, can, language } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [activeRxId, setActiveRxId] = useState<string | undefined>(() =>
    prescriptions.find((p) => p.encounterId === encounter.id && p.status !== 'signed')?.id ??
    prescriptions.find((p) => p.encounterId === encounter.id)?.id
  );

  const selectedRx = prescriptions.find((p) => p.id === activeRxId);
  const isSigned = selectedRx?.status === 'signed';
  const canSign = can('prescriptions.sign');

  const [items, setItems] = useState<PrescriptionItem[]>(() => selectedRx?.items ?? []);
  const [generalAdvice, setGeneralAdvice] = useState(() => selectedRx?.generalAdvice ?? '');
  const [followUpDate, setFollowUpDate] = useState(() => selectedRx?.followUpDate ?? '');
  const [drugQuery, setDrugQuery] = useState('');
  const [overrideReasons, setOverrideReasons] = useState<Record<string, string>>({});
  const [tplName, setTplName] = useState('');
  const [cosignerId, setCosignerId] = useState(attendingDoctors[0]?.id ?? '');
  const [addendumNote, setAddendumNote] = useState('');
  const [printRx, setPrintRx] = useState<Prescription | null>(null);

  const templates = useMemo(() => (session ? api.rx.listTemplates(session) : []), [session]);
  const drugMatches = useMemo(() => searchDrugs(drugQuery, 12), [drugQuery]);
  const liveAlerts = useMemo(
    () => (session && items.length > 0 ? api.rx.previewAlerts(session, patient.id, items) : []),
    [session, patient.id, items, allergies]
  );

  if (!session) return null;

  const loadRxIntoEditor = (rx: Prescription) => {
    setActiveRxId(rx.id);
    setItems(rx.items);
    setGeneralAdvice(rx.generalAdvice);
    setFollowUpDate(rx.followUpDate ?? '');
    setOverrideReasons({});
  };

  const applyTemplate = (tpl: PrescriptionTemplate) => {
    if (isSigned) return;
    setItems((prev) => [
      ...prev,
      ...tpl.items.map((it, idx) => ({ ...it, id: `rxi-${Date.now()}-${idx}` })),
    ]);
    if (!generalAdvice && tpl.generalAdvice) setGeneralAdvice(tpl.generalAdvice);
    pushToast({ variant: 'info', title: `Applied template: ${tpl.name}` });
  };

  const saveDraftRx = (): Prescription | null => {
    try {
      const saved = api.rx.saveDraft(session, {
        rxId: isSigned ? undefined : activeRxId,
        encounterId: encounter.id,
        items,
        generalAdvice,
        followUpDate: followUpDate || undefined,
        printLanguage: language,
      });
      setActiveRxId(saved.id);
      onRefresh();
      return saved;
    } catch (err) {
      pushToast({ variant: 'error', title: 'Unable to save Rx', message: err instanceof Error ? err.message : '' });
      return null;
    }
  };

  const handleSignRx = () => {
    const saved = saveDraftRx();
    if (!saved) return;
    try {
      const signed = api.rx.signPrescription(session, saved.id, overrideReasons);
      setActiveRxId(signed.id);
      pushToast({ variant: 'success', title: `${signed.rxNumber} signed & QR generated` });
      onRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Alert Override / Sign Blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleRequestCosign = () => {
    const saved = saveDraftRx();
    if (!saved || !cosignerId) return;
    try {
      api.rx.requestRxCosign(session, saved.id, cosignerId, overrideReasons);
      pushToast({ variant: 'info', title: 'Prescription submitted for consultant co-sign' });
      onRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Co-sign submission blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  return (
    <div className="space-y-5">
      {/* Mandatory Demo Rule Disclaimer */}
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 flex items-start gap-2.5 text-xs text-amber-950">
        <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
        <div>
          <strong>Clinical Decision Support Notice:</strong> {DEMO_CLINICAL_RULE_NOTICE}
        </div>
      </div>

      {/* Existing Prescriptions Selector & Repeat Rx */}
      {prescriptions.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-[#020B2D]">Patient Prescriptions ({prescriptions.length})</h3>
            {can('prescriptions.create') && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setActiveRxId(undefined);
                  setItems([]);
                  setGeneralAdvice('');
                }}
              >
                + New Blank Rx
              </Button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {prescriptions.map((rx) => (
              <div
                key={rx.id}
                className={`rounded-lg border px-3 py-2 text-xs flex items-center gap-2 ${
                  rx.id === activeRxId ? 'border-[#020B2D] bg-slate-50' : 'border-slate-200 bg-white'
                }`}
              >
                <button type="button" onClick={() => loadRxIntoEditor(rx)} className="text-left cursor-pointer">
                  <div className="font-mono font-bold text-[#020B2D]">{rx.rxNumber}</div>
                  <div className="text-[11px] text-slate-500">
                    {rx.items.length} drugs · {rx.status.replace('_', ' ')}
                  </div>
                </button>
                <Button variant="ghost" size="sm" onClick={() => setPrintRx(rx)} aria-label="Print prescription">
                  <Printer className="h-3.5 w-3.5" />
                </Button>
                {can('prescriptions.create') && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      const repeated = api.rx.repeatPrescription(session, rx.id, encounter.id);
                      loadRxIntoEditor(repeated);
                      pushToast({ variant: 'success', title: `Repeated ${rx.rxNumber} as new draft` });
                      onRefresh();
                    }}
                    title="Repeat prescription into current visit"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Templates & Favourites Bar */}
      {!isSigned && can('prescriptions.create') && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
          <div className="text-xs font-bold text-[#020B2D]">Templates &amp; Favourites</div>
          <div className="flex flex-wrap gap-2">
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => applyTemplate(tpl)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-[#020B2D] hover:bg-slate-100 cursor-pointer"
              >
                {tpl.isFavourite && <Star className="h-3 w-3 text-amber-500 fill-amber-500" />}
                {tpl.name} ({tpl.items.length})
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Drug Search & Editor */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-[#020B2D]">
              {selectedRx ? `Rx Editor — ${selectedRx.rxNumber}` : 'New E-Prescription'}
            </h3>
            {selectedRx && (
              <StatusChip
                tone={isSigned ? 'green' : selectedRx.status === 'pending_cosign' ? 'amber' : 'neutral'}
                label={selectedRx.status.replace('_', ' ')}
              />
            )}
          </div>
          {selectedRx && (
            <Button variant="outline" size="sm" leftIcon={<Printer className="h-4 w-4" />} onClick={() => setPrintRx(selectedRx)}>
              Print Multilingual Rx + QR
            </Button>
          )}
        </div>

        {isSigned && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0" />
            <span>Signed Rx is locked. Append an addendum below or use Repeat Rx to issue a new prescription.</span>
          </div>
        )}

        {!isSigned && can('prescriptions.create') && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={drugQuery}
              onChange={(e) => setDrugQuery(e.target.value)}
              placeholder="Search generic or brand drug (e.g. Augmentin, Amoxicillin, Dolo, Ibuprofen, Telma)..."
              className="hms-focus w-full h-10 rounded-lg border border-slate-300 pl-9 pr-3 text-xs"
            />
            {drugQuery.trim().length > 0 && (
              <div className="mt-1 max-h-52 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 divide-y divide-slate-200">
                {drugMatches.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => {
                      setItems((prev) => [
                        ...prev,
                        {
                          id: `rxi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                          drugId: d.id,
                          genericName: d.genericName,
                          brandName: d.brandName,
                          drugClass: d.drugClass,
                          allergyGroup: d.allergyGroup,
                          dose: d.defaultDose,
                          frequency: d.defaultFrequency.split(' ')[0],
                          durationDays: 5,
                          route: d.defaultRoute,
                          timingInstruction: 'After Food',
                        },
                      ]);
                      setDrugQuery('');
                    }}
                    className="w-full px-3 py-2 text-left text-xs hover:bg-white flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <div>
                      <strong className="text-[#020B2D]">{d.genericName}</strong> ({d.brandName}) · {d.strength}
                    </div>
                    <span className="text-[11px] text-slate-500">{d.drugClass}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Drug Line Items */}
        {items.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center">Search and add medicines above or apply a template.</p>
        ) : (
          <div className="space-y-2.5">
            {items.map((item, idx) => (
              <div key={item.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <div className="sm:col-span-3">
                  <div className="text-xs font-bold text-[#020B2D]">
                    {idx + 1}. {item.genericName}
                  </div>
                  <div className="text-[11px] text-slate-500">{item.brandName} · {item.drugClass}</div>
                </div>
                <div className="sm:col-span-2">
                  <Input
                    label="Dose"
                    disabled={isSigned}
                    value={item.dose}
                    onChange={(e) =>
                      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, dose: e.target.value } : x)))
                    }
                  />
                </div>
                <div className="sm:col-span-2">
                  <Select
                    label="Freq"
                    disabled={isSigned}
                    value={item.frequency}
                    onChange={(e) =>
                      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, frequency: e.target.value } : x)))
                    }
                    options={[
                      { value: 'OD', label: 'OD (1-0-0)' },
                      { value: 'BD', label: 'BD (1-0-1)' },
                      { value: 'TDS', label: 'TDS (1-1-1)' },
                      { value: 'QID', label: 'QID (4x)' },
                      { value: 'HS', label: 'HS (Bedtime)' },
                      { value: 'SOS', label: 'SOS' },
                      { value: 'Stat', label: 'Stat' },
                      { value: 'Weekly', label: 'Weekly' },
                    ]}
                  />
                </div>
                <div className="sm:col-span-1">
                  <Input
                    label="Days"
                    type="number"
                    min={1}
                    disabled={isSigned}
                    value={String(item.durationDays)}
                    onChange={(e) =>
                      setItems((prev) =>
                        prev.map((x) => (x.id === item.id ? { ...x, durationDays: Number(e.target.value) || 1 } : x))
                      )
                    }
                  />
                </div>
                <div className="sm:col-span-2">
                  <Select
                    label="Route"
                    disabled={isSigned}
                    value={item.route}
                    onChange={(e) =>
                      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, route: e.target.value } : x)))
                    }
                    options={['Oral', 'IV', 'IM', 'SC', 'Topical', 'Inhalation', 'Ophthalmic', 'Nasal'].map((r) => ({
                      value: r,
                      label: r,
                    }))}
                  />
                </div>
                <div className="sm:col-span-2 flex items-end gap-1">
                  <div className="flex-1">
                    <Select
                      label="Timing"
                      disabled={isSigned}
                      value={item.timingInstruction}
                      onChange={(e) =>
                        setItems((prev) =>
                          prev.map((x) => (x.id === item.id ? { ...x, timingInstruction: e.target.value } : x))
                        )
                      }
                      options={['After Food', 'Before Food', 'With Food', 'At Bedtime', 'Empty Stomach', 'As Directed'].map(
                        (t) => ({ value: t, label: t })
                      )}
                    />
                  </div>
                  {!isSigned && (
                    <button
                      type="button"
                      onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
                      className="h-10 px-2 text-slate-400 hover:text-red-600 cursor-pointer"
                      aria-label="Remove drug"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Live Drug-Allergy & Duplicate Therapy Alerts */}
        {liveAlerts.length > 0 && !isSigned && (
          <div className="rounded-xl border border-red-300 bg-red-50 p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-red-900">
              <AlertTriangle className="h-4 w-4 text-red-700" />
              <span>{liveAlerts.length} Advisory Clinical Alert(s) Triggered — Override Reason Required to Sign</span>
            </div>
            {liveAlerts.map((al) => (
              <div key={al.id} className="rounded-lg border border-red-200 bg-white p-3 space-y-2 text-xs">
                <div className="font-bold text-red-900">{al.title}</div>
                <div className="text-slate-700">{al.detail}</div>
                <Input
                  label="Mandatory Override Justification (logged to Audit Trail) *"
                  value={overrideReasons[al.id] ?? ''}
                  onChange={(e) => setOverrideReasons((prev) => ({ ...prev, [al.id]: e.target.value }))}
                  placeholder="e.g. Patient tolerated prior dose / specialist cleared"
                />
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <Textarea
              label="General Advice & Diet Instructions"
              rows={2}
              disabled={isSigned}
              value={generalAdvice}
              onChange={(e) => setGeneralAdvice(e.target.value)}
            />
          </div>
          <Input
            label="Follow-Up Date"
            type="date"
            disabled={isSigned}
            value={followUpDate}
            onChange={(e) => setFollowUpDate(e.target.value)}
          />
        </div>

        {/* Actions */}
        {!isSigned && can('prescriptions.create') && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={saveDraftRx}>
                Save Draft Rx
              </Button>
              {canSign ? (
                selectedRx?.status === 'pending_cosign' ? (
                  <Button
                    variant="primary"
                    leftIcon={<CheckCircle2 className="h-4 w-4" />}
                    onClick={() => {
                      const res = api.rx.cosignPrescription(session, selectedRx.id);
                      setActiveRxId(res.id);
                      pushToast({ variant: 'success', title: `Co-signed ${res.rxNumber}` });
                      onRefresh();
                    }}
                  >
                    Co-Sign &amp; Issue Rx
                  </Button>
                ) : (
                  <Button variant="primary" leftIcon={<CheckCircle2 className="h-4 w-4" />} onClick={handleSignRx}>
                    Sign &amp; Issue Rx
                  </Button>
                )
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Consultant for Rx co-sign"
                    value={cosignerId}
                    onChange={(e) => setCosignerId(e.target.value)}
                    className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                  >
                    {attendingDoctors.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                  <Button variant="primary" size="sm" onClick={handleRequestCosign}>
                    Submit Rx for Co-Sign
                  </Button>
                </div>
              )}
            </div>

            {items.length > 0 && (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  placeholder="Save as template name..."
                  className="h-9 rounded-lg border border-slate-300 px-2.5 text-xs"
                />
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => {
                    try {
                      api.rx.saveTemplate(session, {
                        name: tplName,
                        specialtyCode: encounter.specialtyCode,
                        items: items.map(({ id: _omit, ...rest }) => rest),
                        generalAdvice,
                        isFavourite: true,
                      });
                      setTplName('');
                      pushToast({ variant: 'success', title: 'Saved to Rx Templates & Favourites' });
                    } catch (err) {
                      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
                    }
                  }}
                >
                  Save Template
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Signed Overrides & Addendum Chain */}
        {selectedRx && selectedRx.alertOverrides.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs space-y-1">
            <strong>Logged Alert Overrides:</strong>
            {selectedRx.alertOverrides.map((ov, i) => (
              <div key={i}>
                {ov.drugName} ({ov.alertType.replace('_', ' ')}): &ldquo;{ov.reason}&rdquo; — {ov.overriddenByName}
              </div>
            ))}
          </div>
        )}

        {isSigned && selectedRx && (
          <div className="pt-3 border-t border-slate-100 space-y-3">
            <h4 className="text-xs font-bold text-[#020B2D]">
              Prescription Addenda ({selectedRx.addenda.length})
            </h4>
            {selectedRx.addenda.map((a) => (
              <div key={a.id} className="text-xs rounded bg-slate-50 p-2.5 border border-slate-200">
                <strong>Addendum #{a.addendumNumber}</strong> ({a.authoredByName}, {formatISTDateTime(a.authoredAt)}): {a.note}
              </div>
            ))}
            {can('prescriptions.create') && (
              <div className="flex gap-2 items-end">
                <div className="flex-1">
                  <Input
                    label="Append Addendum to Signed Rx"
                    value={addendumNote}
                    onChange={(e) => setAddendumNote(e.target.value)}
                    placeholder="e.g. Clarify evening dose after meal"
                  />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    try {
                      const updated = api.rx.addRxAddendum(session, selectedRx.id, addendumNote);
                      setAddendumNote('');
                      loadRxIntoEditor(updated);
                      onRefresh();
                    } catch (err) {
                      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
                    }
                  }}
                >
                  Append
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {printRx && (
        <RxPrintModal
          open={Boolean(printRx)}
          onClose={() => setPrintRx(null)}
          rx={printRx}
          patient={patient}
          encounter={encounter}
        />
      )}
    </div>
  );
}
