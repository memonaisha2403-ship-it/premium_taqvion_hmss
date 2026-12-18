import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { AllergyCategory, AllergyRecord, AllergySeverity, HealthReading, ProblemListItem, VaccinationRecord } from '../../types/emr';
import type { Patient } from '../../types/patient';
import { GROWTH_CURVE_BOYS, GROWTH_CURVE_GIRLS } from '../../data/growthReference';
import { Button, Input, Select, StatusChip } from '../../components/ui';

interface Props {
  mode: 'history' | 'trends';
  patient: Patient;
  allergies: AllergyRecord[];
  problems: ProblemListItem[];
  vaccinations: VaccinationRecord[];
  healthReadings: HealthReading[];
  onRefresh: () => void;
}

export function ClinicalHistoryPanel({
  mode,
  patient,
  allergies,
  problems,
  vaccinations,
  healthReadings,
  onRefresh,
}: Props) {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  // Allergy form
  const [algCategory, setAlgCategory] = useState<AllergyCategory>('drug');
  const [algSubstance, setAlgSubstance] = useState('');
  const [algClass, setAlgClass] = useState('penicillin');
  const [algSeverity, setAlgSeverity] = useState<AllergySeverity>('moderate');
  const [algReaction, setAlgReaction] = useState('');

  // Problem form
  const [probTitle, setProbTitle] = useState('');
  const [probIcd, setProbIcd] = useState('');
  const [probStatus, setProbStatus] = useState<'active' | 'chronic' | 'resolved'>('chronic');

  // Vaccine form
  const [vacName, setVacName] = useState('');
  const [vacDose, setVacDose] = useState('Dose 1');
  const [vacDate, setVacDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [vacLot, setVacLot] = useState('');

  // Health Reading form
  const [rdDate, setRdDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [rdSys, setRdSys] = useState('126');
  const [rdDia, setRdDia] = useState('82');
  const [rdFbs, setRdFbs] = useState('112');
  const [rdWeight, setRdWeight] = useState('68');
  const [rdHeight, setRdHeight] = useState('168');

  const growthChartData = useMemo(() => {
    const curve = patient.sex === 'F' ? GROWTH_CURVE_GIRLS : GROWTH_CURVE_BOYS;
    const dobMs = new Date(patient.dob).getTime();
    const childPoints = healthReadings
      .filter((h) => typeof h.weightKg === 'number' || typeof h.heightCm === 'number')
      .map((h) => {
        const ageAtReading = Math.max(
          0,
          Math.min(18, Math.round(((new Date(h.readingDate).getTime() - dobMs) / (365.25 * 86400000)) * 2) / 2)
        );
        return { ageYears: ageAtReading, weightKg: h.weightKg, heightCm: h.heightCm };
      });

    return curve.map((pt) => {
      const match = childPoints.find((c) => Math.abs(c.ageYears - pt.ageYears) <= 1);
      return {
        ageLabel: `${pt.ageYears}y`,
        ...pt,
        patientWeight: match?.weightKg ?? null,
        patientHeight: match?.heightCm ?? null,
      };
    });
  }, [patient, healthReadings]);

  if (!session) return null;

  if (mode === 'trends') {
    const bpData = healthReadings
      .filter((h) => h.bpSystolic || h.fastingGlucoseMgDl || h.weightKg)
      .map((h) => ({
        date: h.readingDate,
        systolic: h.bpSystolic ?? null,
        diastolic: h.bpDiastolic ?? null,
        fbs: h.fastingGlucoseMgDl ?? null,
        ppbs: h.ppGlucoseMgDl ?? null,
        weight: h.weightKg ?? null,
      }));

    return (
      <div className="space-y-5">
        {can('clinical_notes.create') && (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-bold text-[#020B2D] mb-3">Log Health-Monitoring / Growth Reading</h3>
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 items-end">
              <Input label="Date" type="date" value={rdDate} onChange={(e) => setRdDate(e.target.value)} />
              <Input label="Sys BP" type="number" value={rdSys} onChange={(e) => setRdSys(e.target.value)} />
              <Input label="Dia BP" type="number" value={rdDia} onChange={(e) => setRdDia(e.target.value)} />
              <Input label="FBS (mg/dL)" type="number" value={rdFbs} onChange={(e) => setRdFbs(e.target.value)} />
              <Input label="Weight (kg)" type="number" step="0.1" value={rdWeight} onChange={(e) => setRdWeight(e.target.value)} />
              <Input label="Height (cm)" type="number" value={rdHeight} onChange={(e) => setRdHeight(e.target.value)} />
            </div>
            <Button
              variant="primary"
              size="sm"
              className="mt-3"
              leftIcon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => {
                api.emr.addHealthReading(session, {
                  patientId: patient.id,
                  readingDate: rdDate,
                  readingType: 'bp',
                  bpSystolic: Number(rdSys) || undefined,
                  bpDiastolic: Number(rdDia) || undefined,
                  fastingGlucoseMgDl: Number(rdFbs) || undefined,
                  weightKg: Number(rdWeight) || undefined,
                  heightCm: Number(rdHeight) || undefined,
                });
                pushToast({ variant: 'success', title: 'Health reading recorded' });
                onRefresh();
              }}
            >
              Add Reading
            </Button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-sm font-bold text-[#020B2D] mb-3">BP, Glucose &amp; Weight Trends</h3>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={bpData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  <Line type="monotone" dataKey="systolic" name="Sys BP" stroke="#020B2D" strokeWidth={2} connectNulls />
                  <Line type="monotone" dataKey="diastolic" name="Dia BP" stroke="#64748B" strokeWidth={2} connectNulls />
                  <Line type="monotone" dataKey="fbs" name="FBS mg/dL" stroke="#0284C7" strokeWidth={2} connectNulls />
                  <Line type="monotone" dataKey="weight" name="Weight kg" stroke="#059669" strokeWidth={2} connectNulls />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-sm font-bold text-[#020B2D] mb-1">
              Paediatric Growth Chart ({patient.sex === 'F' ? 'Girls' : 'Boys'} Weight-for-Age, Demo IAP/WHO Reference)
            </h3>
            <p className="text-[11px] text-slate-500 mb-3">
              Plots patient weight measurements against reference 3rd, 50th, and 97th percentiles (ages 0–18y).
            </p>
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={growthChartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="ageLabel" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} unit=" kg" />
                  <Tooltip />
                  <Legend />
                  <Line type="monotone" dataKey="weightP3" name="3rd %ile" stroke="#94A3B8" strokeDasharray="4 4" dot={false} />
                  <Line type="monotone" dataKey="weightP50" name="50th %ile" stroke="#0284C7" strokeDasharray="4 4" dot={false} />
                  <Line type="monotone" dataKey="weightP97" name="97th %ile" stroke="#94A3B8" strokeDasharray="4 4" dot={false} />
                  <Line type="monotone" dataKey="patientWeight" name="Patient Weight (kg)" stroke="#020B2D" strokeWidth={3} connectNulls />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // History Mode: Coded Allergies, Problem List, Vaccinations
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      {/* Coded Allergies */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <h3 className="text-sm font-bold text-[#020B2D]">Coded Allergies &amp; Severity</h3>
        {can('clinical_notes.create') && (
          <div className="space-y-2 border-b border-slate-100 pb-3">
            <div className="grid grid-cols-2 gap-2">
              <Select
                label="Category"
                value={algCategory}
                onChange={(e) => setAlgCategory(e.target.value as AllergyCategory)}
                options={[
                  { value: 'drug', label: 'Drug' },
                  { value: 'food', label: 'Food' },
                  { value: 'environment', label: 'Environment' },
                ]}
              />
              <Select
                label="Severity"
                value={algSeverity}
                onChange={(e) => setAlgSeverity(e.target.value as AllergySeverity)}
                options={[
                  { value: 'mild', label: 'Mild' },
                  { value: 'moderate', label: 'Moderate' },
                  { value: 'severe', label: 'Severe' },
                  { value: 'life_threatening', label: 'Life Threatening' },
                ]}
              />
            </div>
            <Input
              label="Substance"
              value={algSubstance}
              onChange={(e) => setAlgSubstance(e.target.value)}
              placeholder="e.g. Penicillin, Ibuprofen, Sulfa"
            />
            {algCategory === 'drug' && (
              <Select
                label="Cross-Reactivity Class"
                value={algClass}
                onChange={(e) => setAlgClass(e.target.value)}
                options={[
                  { value: 'penicillin', label: 'Penicillin / Beta-lactam' },
                  { value: 'cephalosporin', label: 'Cephalosporin' },
                  { value: 'nsaid', label: 'NSAID / Salicylate' },
                  { value: 'sulfa', label: 'Sulfonamide (Sulfa)' },
                  { value: 'fluoroquinolone', label: 'Fluoroquinolone' },
                  { value: 'macrolide', label: 'Macrolide' },
                  { value: 'paracetamol', label: 'Paracetamol' },
                ]}
              />
            )}
            <Input label="Reaction" value={algReaction} onChange={(e) => setAlgReaction(e.target.value)} placeholder="e.g. Urticaria, Bronchospasm" />
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                try {
                  api.emr.addAllergy(session, {
                    patientId: patient.id,
                    category: algCategory,
                    substance: algSubstance,
                    drugClass: algCategory === 'drug' ? algClass : undefined,
                    severity: algSeverity,
                    reaction: algReaction,
                  });
                  setAlgSubstance('');
                  setAlgReaction('');
                  pushToast({ variant: 'success', title: 'Allergy recorded & banner updated' });
                  onRefresh();
                } catch (err) {
                  pushToast({ variant: 'error', title: 'Validation error', message: err instanceof Error ? err.message : '' });
                }
              }}
            >
              Add Allergy
            </Button>
          </div>
        )}
        <div className="divide-y divide-slate-100">
          {allergies.length === 0 ? (
            <p className="text-xs text-slate-500">No coded allergies documented.</p>
          ) : (
            allergies.map((a) => (
              <div key={a.id} className="py-2 text-xs flex items-start justify-between gap-2">
                <div>
                  <div className="font-bold text-[#020B2D]">{a.substance}</div>
                  <div className="text-slate-600">{a.reaction}</div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <StatusChip tone={a.status === 'active' ? 'red' : 'neutral'} label={`${a.severity.replace('_', ' ')} · ${a.status}`} />
                  </div>
                </div>
                {a.status === 'active' && can('clinical_notes.update') && (
                  <Button variant="ghost" size="sm" onClick={() => { api.emr.resolveAllergy(session, a.id); onRefresh(); }}>
                    Resolve
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Problem List */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <h3 className="text-sm font-bold text-[#020B2D]">Problem List</h3>
        {can('clinical_notes.create') && (
          <div className="space-y-2 border-b border-slate-100 pb-3">
            <Input label="Problem / Condition" value={probTitle} onChange={(e) => setProbTitle(e.target.value)} placeholder="e.g. Bronchial Asthma" />
            <div className="grid grid-cols-2 gap-2">
              <Input label="ICD-10 (opt)" value={probIcd} onChange={(e) => setProbIcd(e.target.value)} placeholder="J45.9" />
              <Select
                label="Status"
                value={probStatus}
                onChange={(e) => setProbStatus(e.target.value as 'active' | 'chronic' | 'resolved')}
                options={[
                  { value: 'active', label: 'Active' },
                  { value: 'chronic', label: 'Chronic' },
                  { value: 'resolved', label: 'Resolved' },
                ]}
              />
            </div>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                try {
                  api.emr.addProblem(session, {
                    patientId: patient.id,
                    icd10Code: probIcd.trim() || undefined,
                    title: probTitle,
                    status: probStatus,
                    onsetDate: new Date().toISOString().slice(0, 10),
                  });
                  setProbTitle('');
                  setProbIcd('');
                  onRefresh();
                } catch (err) {
                  pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
                }
              }}
            >
              Add Problem
            </Button>
          </div>
        )}
        <div className="divide-y divide-slate-100">
          {problems.length === 0 ? (
            <p className="text-xs text-slate-500">No problems on list.</p>
          ) : (
            problems.map((pr) => (
              <div key={pr.id} className="py-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#020B2D]">
                    {pr.icd10Code ? `${pr.icd10Code} · ` : ''}{pr.title}
                  </span>
                  <StatusChip tone={pr.status === 'resolved' ? 'green' : 'amber'} label={pr.status} />
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">Onset: {pr.onsetDate}</div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Vaccinations */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <h3 className="text-sm font-bold text-[#020B2D]">Vaccination Records</h3>
        {can('clinical_notes.create') && (
          <div className="space-y-2 border-b border-slate-100 pb-3">
            <Input label="Vaccine" value={vacName} onChange={(e) => setVacName(e.target.value)} placeholder="e.g. Pentavalent / Td / Influenza" />
            <div className="grid grid-cols-2 gap-2">
              <Input label="Dose" value={vacDose} onChange={(e) => setVacDose(e.target.value)} />
              <Input label="Date" type="date" value={vacDate} onChange={(e) => setVacDate(e.target.value)} />
            </div>
            <Input label="Batch / Lot #" value={vacLot} onChange={(e) => setVacLot(e.target.value)} placeholder="SII-2026-01" />
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                try {
                  api.emr.addVaccination(session, {
                    patientId: patient.id,
                    vaccineName: vacName,
                    doseLabel: vacDose,
                    administeredDate: vacDate,
                    lotNumber: vacLot,
                  });
                  setVacName('');
                  setVacLot('');
                  onRefresh();
                } catch (err) {
                  pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
                }
              }}
            >
              Record Vaccine
            </Button>
          </div>
        )}
        <div className="divide-y divide-slate-100">
          {vaccinations.length === 0 ? (
            <p className="text-xs text-slate-500">No vaccination records.</p>
          ) : (
            vaccinations.map((v) => (
              <div key={v.id} className="py-2 text-xs">
                <div className="font-bold text-[#020B2D]">
                  {v.vaccineName} ({v.doseLabel})
                </div>
                <div className="text-[11px] text-slate-500">
                  Given {v.administeredDate} by {v.givenBy}
                  {v.lotNumber ? ` · Lot ${v.lotNumber}` : ''}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
