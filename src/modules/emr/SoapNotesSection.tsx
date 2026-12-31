import { useMemo, useState } from 'react';
import { CheckCircle2, Lock, Plus, Save, Search, ShieldCheck, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { Encounter, EncounterDiagnosis, EncounterProcedure, SpecialtyCode, SpecialtyTemplate } from '../../types/emr';
import { searchIcd10 } from '../../data/icd10';
import { formatISTDateTime } from '../../utils/format';
import { Button, Input, Select, StatusChip, Textarea } from '../../components/ui';

interface Props {
  encounter: Encounter;
  templates: SpecialtyTemplate[];
  attendingDoctors: { id: string; name: string; department: string }[];
  onRefresh: () => void;
}

export function SoapNotesSection({ encounter, templates, attendingDoctors, onRefresh }: Props) {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const isSigned = encounter.status === 'signed';
  const canSign = can('clinical_notes.sign');

  const [specialtyCode, setSpecialtyCode] = useState<SpecialtyCode>(encounter.specialtyCode);
  const [subjective, setSubjective] = useState(encounter.subjective);
  const [hpi, setHpi] = useState(encounter.historyOfPresentIllness);
  const [pmh, setPmh] = useState(encounter.pastMedicalHistory);
  const [objective, setObjective] = useState(encounter.objective);
  const [examFindings, setExamFindings] = useState(encounter.examinationFindings);
  const [specialtyFields, setSpecialtyFields] = useState<Record<string, string>>(encounter.specialtyFields);
  const [assessment, setAssessment] = useState(encounter.assessment);
  const [plan, setPlan] = useState(encounter.plan);
  const [diagnoses, setDiagnoses] = useState<EncounterDiagnosis[]>(encounter.icd10Diagnoses);
  const [procedures, setProcedures] = useState<EncounterProcedure[]>(encounter.proceduresPerformed);
  const [followUpDate, setFollowUpDate] = useState(encounter.followUpDate ?? '');
  const [followUpNotes, setFollowUpNotes] = useState(encounter.followUpInstructions ?? '');

  const [icdQuery, setIcdQuery] = useState('');
  const [procCode, setProcCode] = useState('');
  const [procName, setProcName] = useState('');
  const [cosignerId, setCosignerId] = useState(attendingDoctors[0]?.id ?? '');
  const [addendumNote, setAddendumNote] = useState('');
  const [dictationInput, setDictationInput] = useState('');
  const [showAiBox, setShowAiBox] = useState(false);

  const activeTemplate = useMemo(
    () => templates.find((t) => t.specialtyCode === specialtyCode) ?? templates[0],
    [templates, specialtyCode]
  );

  const icdMatches = useMemo(() => searchIcd10(icdQuery, 15), [icdQuery]);

  if (!session) return null;

  const handleSaveDraft = () => {
    try {
      api.emr.saveEncounter(session, encounter.id, {
        specialtyCode,
        subjective,
        historyOfPresentIllness: hpi,
        pastMedicalHistory: pmh,
        objective,
        examinationFindings: examFindings,
        specialtyFields,
        assessment,
        plan,
        icd10Diagnoses: diagnoses,
        proceduresPerformed: procedures,
        followUpDate: followUpDate || undefined,
        followUpInstructions: followUpNotes || undefined,
      });
      pushToast({ variant: 'success', title: 'SOAP note draft saved' });
      onRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Save blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleSign = () => {
    try {
      api.emr.saveEncounter(session, encounter.id, {
        specialtyCode,
        subjective,
        historyOfPresentIllness: hpi,
        pastMedicalHistory: pmh,
        objective,
        examinationFindings: examFindings,
        specialtyFields,
        assessment,
        plan,
        icd10Diagnoses: diagnoses,
        proceduresPerformed: procedures,
        followUpDate: followUpDate || undefined,
        followUpInstructions: followUpNotes || undefined,
      });
      api.emr.signEncounter(session, encounter.id);
      pushToast({ variant: 'success', title: 'Encounter signed & locked' });
      onRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Sign failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleRequestCosign = () => {
    if (!cosignerId) return;
    try {
      handleSaveDraft();
      api.emr.requestEncounterCosign(session, encounter.id, cosignerId);
      pushToast({ variant: 'info', title: 'Submitted for consultant co-sign' });
      onRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Co-sign request failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleCosign = () => {
    try {
      api.emr.cosignEncounter(session, encounter.id);
      pushToast({ variant: 'success', title: 'Resident note co-signed & locked' });
      onRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Co-sign failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleAddAddendum = () => {
    try {
      api.emr.addEncounterAddendum(session, encounter.id, addendumNote);
      setAddendumNote('');
      pushToast({ variant: 'success', title: 'Versioned addendum recorded' });
      onRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Addendum failed', message: err instanceof Error ? err.message : '' });
    }
  };

  return (
    <div className="space-y-5">
      {/* Status & Specialty Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <StatusChip
            tone={isSigned ? 'green' : encounter.status === 'pending_cosign' ? 'amber' : 'neutral'}
            label={isSigned ? 'Signed & Immutable' : encounter.status.replace('_', ' ')}
          />
          {encounter.signedAt && (
            <span className="text-xs text-slate-600">
              Signed by {encounter.signedByName} at {formatISTDateTime(encounter.signedAt)}
              {encounter.cosignedByName ? ` · Co-signed by ${encounter.cosignedByName}` : ''}
            </span>
          )}
          {encounter.status === 'pending_cosign' && encounter.cosignRequestedToDoctorName && (
            <span className="text-xs text-amber-800 font-medium">
              Awaiting co-sign from {encounter.cosignRequestedToDoctorName}
            </span>
          )}
        </div>

        <div className="w-60">
          <Select
            aria-label="Specialty template"
            disabled={isSigned}
            value={specialtyCode}
            onChange={(e) => setSpecialtyCode(e.target.value as SpecialtyCode)}
            options={templates.map((t) => ({ value: t.specialtyCode, label: t.specialtyName }))}
          />
        </div>
      </div>

      {!isSigned && can('ai_assistant.create') && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#020B2D]" />
              <span className="text-xs font-bold text-[#020B2D]">
                Assistive AI Visit Note Draft (AI DRAFT — Clinician Edit &amp; Review Required)
              </span>
              {encounter.aiDraftLogId && (
                <StatusChip
                  tone={encounter.aiDraftHumanEdited ? 'green' : 'amber'}
                  label={encounter.aiDraftHumanEdited ? 'AI Draft Edited by Clinician' : 'AI DRAFT — Edit Required Before Sign'}
                />
              )}
            </div>
            <Button variant="outline" size="sm" onClick={() => setShowAiBox((v) => !v)}>
              {showAiBox ? 'Hide Dictation Box' : 'Draft from Dictation'}
            </Button>
          </div>
          {showAiBox && (
            <div className="space-y-2 pt-1">
              <Textarea
                label="Dictation / Voice Note Transcript (Assistive Only — Never Diagnoses or Prescribes)"
                rows={2}
                value={dictationInput}
                onChange={(e) => setDictationInput(e.target.value)}
                placeholder="e.g. Fever for 2 days with dry cough. BP 118/76, SpO2 98%, chest clear."
              />
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Sparkles className="h-3.5 w-3.5" />}
                onClick={() => {
                  try {
                    const res = api.ai.generateVisitNoteDraft(session, {
                      encounterId: encounter.id,
                      dictationText: dictationInput,
                      applyToEncounter: true,
                    });
                    setSubjective(res.encounter.subjective);
                    setHpi(res.encounter.historyOfPresentIllness);
                    setObjective(res.encounter.objective);
                    setAssessment(res.encounter.assessment);
                    setPlan(res.encounter.plan);
                    setShowAiBox(false);
                    pushToast({
                      variant: 'info',
                      title: 'AI DRAFT applied to SOAP fields',
                      message: 'Edit at least one SOAP field and save before signing.',
                    });
                    onRefresh();
                  } catch (err) {
                    pushToast({ variant: 'error', title: 'AI Draft error', message: err instanceof Error ? err.message : '' });
                  }
                }}
              >
                Generate AI Draft into SOAP
              </Button>
            </div>
          )}
        </div>
      )}

      {isSigned && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 flex items-center gap-2 text-xs text-emerald-900">
          <Lock className="h-4 w-4 shrink-0" />
          <span>
            This clinical note is signed and immutable. Any corrections or follow-up updates must be appended as a versioned addendum below.
          </span>
        </div>
      )}

      {/* SOAP Form */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#020B2D]">Subjective &amp; History</h3>
          <Textarea
            label="Chief Complaint & Subjective (S)"
            rows={2}
            disabled={isSigned}
            placeholder={activeTemplate?.chiefComplaintPrompt}
            value={subjective}
            onChange={(e) => setSubjective(e.target.value)}
          />
          <Textarea
            label="History of Present Illness"
            rows={3}
            disabled={isSigned}
            value={hpi}
            onChange={(e) => setHpi(e.target.value)}
          />
          {activeTemplate && (
            <div className="text-[11px] text-slate-500">
              Template prompts: {activeTemplate.historyChecklist.join(' · ')}
            </div>
          )}
          <Textarea
            label="Past Medical / Surgical / Family History"
            rows={2}
            disabled={isSigned}
            value={pmh}
            onChange={(e) => setPmh(e.target.value)}
          />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#020B2D]">
            Objective &amp; {activeTemplate?.specialtyName} Exam
          </h3>
          <Textarea
            label="Objective Findings & Vitals Summary (O)"
            rows={2}
            disabled={isSigned}
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
          />
          {activeTemplate?.examFields.map((fld) => (
            <Input
              key={fld.key}
              label={fld.label}
              disabled={isSigned}
              placeholder={fld.placeholder}
              value={specialtyFields[fld.key] ?? ''}
              onChange={(e) => setSpecialtyFields((prev) => ({ ...prev, [fld.key]: e.target.value }))}
            />
          ))}
          <Textarea
            label="Additional Examination Notes"
            rows={2}
            disabled={isSigned}
            value={examFindings}
            onChange={(e) => setExamFindings(e.target.value)}
          />
        </div>
      </div>

      {/* ICD-10 Diagnoses & Procedures */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#020B2D]">ICD-10 Diagnoses (315+ Code Demo Search)</h3>
          {!isSigned && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="search"
                value={icdQuery}
                onChange={(e) => setIcdQuery(e.target.value)}
                placeholder="Search ICD-10 by code or diagnosis (e.g. I10, Dengue, J06)..."
                className="hms-focus w-full h-9 rounded-lg border border-slate-300 pl-9 pr-3 text-xs"
              />
              {icdQuery.trim().length > 0 && (
                <div className="mt-1 max-h-44 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 divide-y divide-slate-200">
                  {icdMatches.length === 0 ? (
                    <div className="p-2 text-xs text-slate-500">No ICD-10 code matched.</div>
                  ) : (
                    icdMatches.map((entry) => (
                      <button
                        key={entry.code}
                        type="button"
                        onClick={() => {
                          if (!diagnoses.some((d) => d.code === entry.code)) {
                            setDiagnoses((prev) => [
                              ...prev,
                              { code: entry.code, title: entry.title, isPrimary: prev.length === 0 },
                            ]);
                          }
                          setIcdQuery('');
                        }}
                        className="w-full px-3 py-1.5 text-left text-xs hover:bg-white flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span>
                          <strong className="font-mono text-[#020B2D]">{entry.code}</strong> — {entry.title}
                        </span>
                        <span className="text-[10px] text-slate-500">{entry.chapter}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {diagnoses.length === 0 ? (
            <p className="text-xs text-slate-500">No ICD-10 codes attached yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {diagnoses.map((d) => (
                <li key={d.code} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-mono font-bold text-[#020B2D]">{d.code}</span> — {d.title}
                    {d.isPrimary && (
                      <span className="ml-2 text-[10px] font-semibold text-emerald-700">(Primary)</span>
                    )}
                  </div>
                  {!isSigned && (
                    <button
                      type="button"
                      onClick={() => setDiagnoses((prev) => prev.filter((x) => x.code !== d.code))}
                      className="text-slate-400 hover:text-red-600 cursor-pointer"
                      aria-label="Remove diagnosis"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#020B2D]">Assessment, Plan &amp; Office Procedures</h3>
          <Textarea
            label="Assessment (A)"
            rows={2}
            disabled={isSigned}
            value={assessment}
            onChange={(e) => setAssessment(e.target.value)}
          />
          <Textarea
            label="Management Plan (P)"
            rows={2}
            disabled={isSigned}
            placeholder={activeTemplate?.defaultPlanChecklist.join('; ')}
            value={plan}
            onChange={(e) => setPlan(e.target.value)}
          />
          {!isSigned && (
            <div className="flex gap-2 items-end">
              <div className="w-28">
                <Input label="Proc Code" value={procCode} onChange={(e) => setProcCode(e.target.value)} placeholder="PROC-01" />
              </div>
              <div className="flex-1">
                <Input label="Office Procedure" value={procName} onChange={(e) => setProcName(e.target.value)} placeholder="e.g. Ear syringing / Dressing" />
              </div>
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => {
                  if (!procName.trim()) return;
                  setProcedures((prev) => [...prev, { code: procCode.trim() || 'PROC', name: procName.trim() }]);
                  setProcCode('');
                  setProcName('');
                }}
              >
                Add
              </Button>
            </div>
          )}
          {procedures.length > 0 && (
            <ul className="text-xs space-y-1">
              {procedures.map((pr, idx) => (
                <li key={`${pr.code}-${idx}`} className="flex justify-between text-slate-700">
                  <span><strong className="font-mono">{pr.code}</strong> · {pr.name}</span>
                  {!isSigned && (
                    <button
                      type="button"
                      onClick={() => setProcedures((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-red-600 text-[11px] cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Follow-Up Date" type="date" disabled={isSigned} value={followUpDate} onChange={(e) => setFollowUpDate(e.target.value)} />
            <Input label="Follow-Up Instructions" disabled={isSigned} value={followUpNotes} onChange={(e) => setFollowUpNotes(e.target.value)} />
          </div>
        </div>
      </div>

      {/* Actions */}
      {!isSigned && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" leftIcon={<Save className="h-4 w-4" />} onClick={handleSaveDraft}>
              Save Draft
            </Button>
            {canSign ? (
              encounter.status === 'pending_cosign' ? (
                <Button variant="primary" leftIcon={<ShieldCheck className="h-4 w-4" />} onClick={handleCosign}>
                  Co-Sign &amp; Lock Note
                </Button>
              ) : (
                <Button variant="primary" leftIcon={<CheckCircle2 className="h-4 w-4" />} onClick={handleSign}>
                  Sign &amp; Lock Encounter
                </Button>
              )
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-amber-800 font-medium">
                  Resident role requires consultant co-sign:
                </span>
                <select
                  aria-label="Co-sign consultant"
                  value={cosignerId}
                  onChange={(e) => setCosignerId(e.target.value)}
                  className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                >
                  {attendingDoctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.department})
                    </option>
                  ))}
                </select>
                <Button variant="primary" size="sm" onClick={handleRequestCosign}>
                  Submit for Co-Sign
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Versioned Addendum Chain */}
      {isSigned && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-bold text-[#020B2D]">
            Addendum Chain ({encounter.addenda.length})
          </h3>
          {encounter.addenda.length === 0 ? (
            <p className="text-xs text-slate-500">No addenda appended to this signed encounter.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {encounter.addenda.map((a) => (
                <div key={a.id} className="py-2.5 text-xs">
                  <div className="font-bold text-[#020B2D]">
                    Addendum #{a.addendumNumber} · {a.authoredByName} · {formatISTDateTime(a.authoredAt)}
                  </div>
                  <div className="mt-1 text-slate-700">{a.note}</div>
                </div>
              ))}
            </div>
          )}
          {can('clinical_notes.update') && (
            <div className="flex flex-col sm:flex-row gap-2 items-end pt-2 border-t border-slate-100">
              <div className="flex-1 w-full">
                <Textarea
                  label="Append Versioned Addendum"
                  rows={2}
                  value={addendumNote}
                  onChange={(e) => setAddendumNote(e.target.value)}
                  placeholder="Enter clinical clarification or post-visit update..."
                />
              </div>
              <Button variant="primary" size="sm" onClick={handleAddAddendum}>
                Append Addendum
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
