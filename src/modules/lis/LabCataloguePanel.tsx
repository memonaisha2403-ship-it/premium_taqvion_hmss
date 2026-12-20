import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  Edit3,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type {
  LabCategory,
  LabParameterDataType,
  LabParameterDef,
  LabReferenceRange,
  LabSpecimenType,
  LabTestCatalogItem,
} from '../../types/lis';
import { Button, Input, Modal, Select, StatusChip, Textarea } from '../../components/ui';
import { formatINR } from '../../utils/format';

interface LabCataloguePanelProps {
  catalog: LabTestCatalogItem[];
  onRefresh: () => void;
}

const LAB_CATEGORIES: { value: LabCategory; label: string }[] = [
  { value: 'haematology', label: 'Haematology' },
  { value: 'biochemistry', label: 'Clinical Biochemistry' },
  { value: 'lipid_profile', label: 'Lipid Profile' },
  { value: 'thyroid_profile', label: 'Thyroid Profile' },
  { value: 'cardiac_markers', label: 'Cardiac Markers' },
  { value: 'serology', label: 'Serology & Immunology' },
  { value: 'urine_analysis', label: 'Urine Analysis' },
  { value: 'stool_examination', label: 'Stool Examination' },
  { value: 'microbiology', label: 'Microbiology' },
  { value: 'electrolytes_abg', label: 'Electrolytes & Blood Gas' },
  { value: 'hormones', label: 'Hormones' },
  { value: 'vitamins_nutrition', label: 'Vitamins & Nutrition' },
  { value: 'coagulation', label: 'Coagulation' },
  { value: 'pathology', label: 'Histopathology / Cytology' },
  { value: 'molecular_pcr', label: 'Molecular / PCR' },
  { value: 'profile', label: 'Panel / Profile' },
];

const SPECIMEN_TYPES: LabSpecimenType[] = [
  'Serum (SST)',
  'EDTA Blood',
  'Whole Blood',
  'Urine',
  'Swab',
  'Stool',
  'CSF',
];

const DATA_TYPES: { value: LabParameterDataType; label: string }[] = [
  { value: 'numeric', label: 'Numeric' },
  { value: 'text', label: 'Text' },
  { value: 'dropdown', label: 'Dropdown' },
  { value: 'boolean', label: 'Boolean (Yes/No)' },
  { value: 'qualitative', label: 'Qualitative (+/-)' },
  { value: 'calculated', label: 'Calculated (Formula)' },
];

function makeEmptyRange(): LabReferenceRange {
  return {
    sex: 'Any',
    minAgeYears: 0,
    maxAgeYears: 120,
    low: undefined,
    high: undefined,
    criticalLow: undefined,
    criticalHigh: undefined,
    textReference: '',
    source: '',
    effectiveDate: new Date().toISOString().slice(0, 10),
  };
}

function makeEmptyParam(index: number): LabParameterDef {
  return {
    id: `prm-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 5)}`,
    code: '',
    name: '',
    unit: '',
    dataType: 'numeric',
    decimalPrecision: 2,
    formula: '',
    interpretationNote: '',
    isActive: true,
    ranges: [makeEmptyRange()],
  };
}

export function LabCataloguePanel({ catalog, onRefresh }: LabCataloguePanelProps) {
  const { session, can } = useAuthStore();
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<'all' | LabCategory>('all');
  const [showInactive, setShowInactive] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Test Form State
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [shortName, setShortName] = useState('');
  const [category, setCategory] = useState<LabCategory>('biochemistry');
  const [department, setDepartment] = useState('Biochemistry');
  const [isProfile, setIsProfile] = useState(false);
  const [panelTestIds, setPanelTestIds] = useState<string[]>([]);
  const [specimenType, setSpecimenType] = useState<LabSpecimenType>('Serum (SST)');
  const [containerColor, setContainerColor] = useState('Yellow (SST)');
  const [sampleVolume, setSampleVolume] = useState('3 mL');
  const [tatMinutes, setTatMinutes] = useState('120');
  const [cashRupees, setCashRupees] = useState('450');
  const [loincCode, setLoincCode] = useState('');
  const [methodology, setMethodology] = useState('');
  const [analyzer, setAnalyzer] = useState('');
  const [patientPreparation, setPatientPreparation] = useState('');
  const [clinicalNotes, setClinicalNotes] = useState('');
  const [isOutsourced, setIsOutsourced] = useState(false);
  const [outsourcedLabName, setOutsourcedLabName] = useState('');
  const [parameters, setParameters] = useState<LabParameterDef[]>([makeEmptyParam(1)]);

  const filtered = catalog.filter((t) => {
    if (!showInactive && !t.isActive) return false;
    const q = search.trim().toLowerCase();
    const matchQ =
      !q ||
      t.name.toLowerCase().includes(q) ||
      t.code.toLowerCase().includes(q) ||
      (t.shortName ?? '').toLowerCase().includes(q) ||
      t.parameters.some((p) => p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q));
    const matchCat = catFilter === 'all' || t.category === catFilter;
    return matchQ && matchCat;
  });

  const openCreateModal = () => {
    setEditingId(null);
    setCode('');
    setName('');
    setShortName('');
    setCategory('biochemistry');
    setDepartment('Biochemistry');
    setIsProfile(false);
    setPanelTestIds([]);
    setSpecimenType('Serum (SST)');
    setContainerColor('Yellow (SST)');
    setSampleVolume('3 mL');
    setTatMinutes('120');
    setCashRupees('450');
    setLoincCode('');
    setMethodology('');
    setAnalyzer('');
    setPatientPreparation('');
    setClinicalNotes('');
    setIsOutsourced(false);
    setOutsourcedLabName('');
    setParameters([makeEmptyParam(1)]);
    setModalOpen(true);
  };

  const openEditModal = (t: LabTestCatalogItem) => {
    setEditingId(t.id);
    setCode(t.code);
    setName(t.name);
    setShortName(t.shortName ?? '');
    setCategory(t.category);
    setDepartment(t.department ?? '');
    setIsProfile(t.isProfile);
    setPanelTestIds(t.panelTestIds ?? []);
    setSpecimenType(t.specimenType);
    setContainerColor(t.containerColor);
    setSampleVolume(t.sampleVolume ?? '');
    setTatMinutes(String(t.tatMinutes));
    setCashRupees(String(Math.round(t.cashPricePaise / 100)));
    setLoincCode(t.loincCode ?? '');
    setMethodology(t.methodology ?? '');
    setAnalyzer(t.analyzer ?? '');
    setPatientPreparation(t.patientPreparation ?? '');
    setClinicalNotes(t.clinicalNotes ?? '');
    setIsOutsourced(t.isOutsourced);
    setOutsourcedLabName(t.outsourcedLabName ?? '');
    setParameters(
      t.parameters.length > 0
        ? t.parameters.map((p) => ({
            ...p,
            ranges: p.ranges.length > 0 ? p.ranges.map((r) => ({ ...r })) : [makeEmptyRange()],
          }))
        : [makeEmptyParam(1)]
    );
    setModalOpen(true);
  };

  const updateParam = (idx: number, patch: Partial<LabParameterDef>) => {
    setParameters((prev) => prev.map((p, i) => (i === idx ? { ...p, ...patch } : p)));
  };

  const moveParam = (idx: number, dir: -1 | 1) => {
    setParameters((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const updateRange = (pIdx: number, rIdx: number, patch: Partial<LabReferenceRange>) => {
    setParameters((prev) =>
      prev.map((p, i) =>
        i === pIdx
          ? { ...p, ranges: p.ranges.map((r, j) => (j === rIdx ? { ...r, ...patch } : r)) }
          : p
      )
    );
  };

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    try {
      api.lis.saveCatalogTest(session, {
        id: editingId ?? undefined,
        code,
        name,
        shortName,
        category,
        department,
        isProfile,
        panelTestIds: isProfile ? panelTestIds : undefined,
        specimenType,
        containerColor,
        sampleVolume,
        tatMinutes: Number(tatMinutes) || 120,
        loincCode,
        methodology,
        analyzer,
        patientPreparation,
        clinicalNotes,
        isOutsourced,
        outsourcedLabName: isOutsourced ? outsourcedLabName : undefined,
        cashPricePaise: Math.round((Number(cashRupees) || 0) * 100),
        parameters: parameters.map((p, idx) => ({
          ...p,
          code: p.code.trim().toUpperCase() || `P${idx + 1}`,
          name: p.name.trim() || `Parameter ${idx + 1}`,
          ranges: p.ranges.map((r) => ({
            ...r,
            textReference: r.textReference?.trim() || undefined,
            source: r.source?.trim() || undefined,
          })),
        })),
      });
      toast.success(editingId ? `Updated ${code.toUpperCase()}.` : `Added ${code.toUpperCase()} to catalogue.`);
      setModalOpen(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save lab test');
    }
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(catalog, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `taqvion-lab-catalogue-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${catalog.length} lab test(s).`);
  };

  const handleImportJson = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !session) return;
    try {
      const parsed = JSON.parse(await file.text());
      const arr = Array.isArray(parsed) ? parsed : [];
      const res = api.lis.importCatalogTests(session, arr);
      toast.success(`Imported ${res.imported} test(s), skipped ${res.skipped} duplicate/invalid.`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Invalid JSON file.');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
          <div className="relative flex-1 max-w-sm">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search test code, name, or parameter..."
              className="hms-focus w-full min-h-[40px] rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm"
            />
          </div>
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value as 'all' | LabCategory)}
            className="hms-focus min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-[#020B2D]"
          >
            <option value="all">All Categories ({catalog.length})</option>
            {LAB_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
            />
            Show Inactive
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" leftIcon={<Download className="h-3.5 w-3.5" />} onClick={handleExportJson}>
            Export JSON
          </Button>
          {can('lab.create') && (
            <>
              <input ref={fileInputRef} type="file" accept=".json,application/json" className="hidden" onChange={handleImportJson} />
              <Button variant="outline" size="sm" leftIcon={<Upload className="h-3.5 w-3.5" />} onClick={() => fileInputRef.current?.click()}>
                Import JSON
              </Button>
              <Button variant="primary" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={openCreateModal}>
                Add Lab Test / Panel
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filtered.map((test) => (
          <div
            key={test.id}
            className={`rounded-xl border bg-white p-4 space-y-3 ${
              test.isActive ? 'border-slate-200' : 'border-slate-300 bg-slate-50/60 opacity-80'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-mono text-slate-500">
                  {test.code} · {test.category.replace('_', ' ').toUpperCase()}
                  {test.isProfile ? ' · PANEL' : ''}
                  {!test.isActive ? ' · INACTIVE' : ''}
                </div>
                <h3 className="text-sm font-bold text-[#020B2D] mt-0.5">{test.name}</h3>
                <div className="mt-1 text-xs text-slate-600">
                  Specimen: <strong>{test.specimenType}</strong> ({test.containerColor}) · TAT:{' '}
                  <span className="tabular-nums">{test.tatMinutes} min</span>
                  {test.loincCode ? ` · LOINC: ${test.loincCode}` : ''}
                </div>
                {(test.methodology || test.analyzer) && (
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {test.methodology && <span>Method: {test.methodology}</span>}
                    {test.methodology && test.analyzer && ' · '}
                    {test.analyzer && <span>Analyzer: {test.analyzer}</span>}
                  </div>
                )}
              </div>
              <div className="text-right shrink-0">
                <div className="text-sm font-bold tabular-nums text-[#020B2D]">
                  {formatINR(test.cashPricePaise)}
                </div>
                {test.isOutsourced ? (
                  <StatusChip tone="amber" label="Outsourced" className="mt-1" />
                ) : (
                  <StatusChip tone={test.isActive ? 'blue' : 'neutral'} label={test.isActive ? 'In-House' : 'Inactive'} className="mt-1" />
                )}
              </div>
            </div>

            {test.isProfile && test.panelTestIds && test.panelTestIds.length > 0 && (
              <div className="text-[11px] bg-blue-50 border border-blue-200 rounded px-2.5 py-1 text-blue-900">
                <strong>Panel Includes:</strong>{' '}
                {test.panelTestIds
                  .map((id) => catalog.find((x) => x.id === id)?.code ?? id)
                  .join(', ')}
              </div>
            )}

            <div className="border-t border-slate-100 pt-2.5 space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Parameters &amp; Reference Ranges ({test.parameters.length})
              </div>
              {test.parameters.map((p) => (
                <div key={p.id} className="text-xs bg-slate-50 rounded-md px-2.5 py-1.5">
                  <div className="flex items-center justify-between font-medium text-[#020B2D]">
                    <span>
                      {p.name} <span className="font-mono text-[11px] text-slate-500">({p.code} · {p.dataType})</span>
                    </span>
                    <span className="text-slate-600">{p.unit || 'qualitative'}</span>
                  </div>
                  <div className="mt-0.5 space-y-0.5 text-[11px] font-mono text-slate-600">
                    {p.ranges.map((r, idx) => (
                      <div key={idx}>
                        [{r.sex}, {r.minAgeYears}-{r.maxAgeYears}y]:{' '}
                        {r.textReference
                          ? r.textReference
                          : `${r.low ?? '—'} – ${r.high ?? '—'}`}
                        {(r.criticalLow !== undefined || r.criticalHigh !== undefined) && (
                          <span className="text-red-700 ml-2">
                            Crit: {r.criticalLow !== undefined ? `<=${r.criticalLow}` : ''}{' '}
                            {r.criticalHigh !== undefined ? `>=${r.criticalHigh}` : ''}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {(can('lab.update') || can('lab.create')) && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5">
                {can('lab.update') && (
                  <Button size="sm" variant="outline" leftIcon={<Edit3 className="h-3.5 w-3.5" />} onClick={() => openEditModal(test)}>
                    Edit / Params
                  </Button>
                )}
                {can('lab.create') && (
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<Copy className="h-3.5 w-3.5" />}
                    onClick={() => {
                      if (!session) return;
                      try {
                        api.lis.duplicateCatalogTest(session, test.id);
                        toast.success(`Duplicated ${test.code}.`);
                        onRefresh();
                      } catch (err) {
                        toast.error((err as Error).message);
                      }
                    }}
                  >
                    Duplicate
                  </Button>
                )}
                {can('lab.update') && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (!session) return;
                        api.lis.toggleCatalogTestActive(session, test.id);
                        toast.success(`${test.code} ${test.isActive ? 'deactivated' : 'activated'}.`);
                        onRefresh();
                      }}
                    >
                      {test.isActive ? 'Deactivate' : 'Activate'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                      onClick={() => {
                        if (!session) return;
                        try {
                          api.lis.deleteUnusedCatalogTest(session, test.id);
                          toast.success(`Deleted unused test ${test.code}.`);
                          onRefresh();
                        } catch (err) {
                          toast.error((err as Error).message);
                        }
                      }}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Full Test & Unlimited Parameter Builder Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingId ? `Edit Lab Test & Parameter Builder — ${code}` : 'Add Laboratory Test / Panel'}
        subtitle="Configure unlimited parameters, age/sex/critical ranges, formulas, specimen requirements, and panels"
        maxWidthClass="max-w-4xl"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input label="Test Code" required value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g., LAB-TSH-01" />
            <div className="sm:col-span-2">
              <Input label="Test Name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Thyroid Stimulating Hormone (TSH)" />
            </div>
            <Input label="Short Name" value={shortName} onChange={(e) => setShortName(e.target.value)} placeholder="TSH" />
            <Select
              label="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value as LabCategory)}
              options={LAB_CATEGORIES}
            />
            <Input label="Department" value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="Biochemistry" />
            <Select
              label="Specimen Type"
              value={specimenType}
              onChange={(e) => setSpecimenType(e.target.value as LabSpecimenType)}
              options={SPECIMEN_TYPES.map((s) => ({ value: s, label: s }))}
            />
            <Input label="Container / Tube" value={containerColor} onChange={(e) => setContainerColor(e.target.value)} />
            <Input label="Sample Volume" value={sampleVolume} onChange={(e) => setSampleVolume(e.target.value)} placeholder="3 mL" />
            <Input label="TAT (min)" type="number" value={tatMinutes} onChange={(e) => setTatMinutes(e.target.value)} />
            <Input label="Cash Price (₹)" type="number" value={cashRupees} onChange={(e) => setCashRupees(e.target.value)} />
            <Input label="LOINC Code (optional)" value={loincCode} onChange={(e) => setLoincCode(e.target.value)} placeholder="3016-3" />
            <Input label="Methodology" value={methodology} onChange={(e) => setMethodology(e.target.value)} placeholder="CLIA / Spectrophotometry" />
            <Input label="Analyzer / Equipment" value={analyzer} onChange={(e) => setAnalyzer(e.target.value)} placeholder="Cobas e411" />
            <Input label="Patient Preparation" value={patientPreparation} onChange={(e) => setPatientPreparation(e.target.value)} placeholder="8-12h fasting" />
          </div>

          <div className="flex flex-wrap gap-5 text-xs font-medium text-[#020B2D]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={isProfile} onChange={(e) => setIsProfile(e.target.checked)} />
              Mark as Test Panel / Profile
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={isOutsourced} onChange={(e) => setIsOutsourced(e.target.checked)} />
              Outsourced to Reference Lab
            </label>
          </div>

          {isOutsourced && (
            <Input
              label="Reference Lab Name"
              value={outsourcedLabName}
              onChange={(e) => setOutsourcedLabName(e.target.value)}
              placeholder="Metropolis Reference Lab"
            />
          )}

          {isProfile && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3 space-y-2">
              <div className="text-xs font-bold text-[#020B2D]">Include Tests in This Panel</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-36 overflow-y-auto text-xs">
                {catalog
                  .filter((t) => t.id !== editingId && !t.isProfile)
                  .map((t) => (
                    <label key={t.id} className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={panelTestIds.includes(t.id)}
                        onChange={(e) =>
                          setPanelTestIds((prev) =>
                            e.target.checked ? [...prev, t.id] : prev.filter((x) => x !== t.id)
                          )
                        }
                      />
                      <span className="truncate">{t.code} — {t.name}</span>
                    </label>
                  ))}
              </div>
            </div>
          )}

          {/* Unlimited Parameter Builder */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-bold text-[#020B2D]">
                  Configurable Parameters ({parameters.length})
                </h4>
                <p className="text-[11px] text-slate-500">
                  Add unlimited parameters, reorder them, configure age/sex/critical reference ranges &amp; source provenance.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => setParameters((prev) => [...prev, makeEmptyParam(prev.length + 1)])}
              >
                Add Parameter
              </Button>
            </div>

            <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
              {parameters.map((prm, pIdx) => (
                <div key={prm.id} className="rounded-lg border border-slate-200 bg-white p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#020B2D]">
                      Parameter #{pIdx + 1}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => moveParam(pIdx, -1)}
                        disabled={pIdx === 0}
                        className="p-1 rounded border border-slate-200 text-slate-600 disabled:opacity-30 cursor-pointer"
                        aria-label="Move parameter up"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveParam(pIdx, 1)}
                        disabled={pIdx === parameters.length - 1}
                        className="p-1 rounded border border-slate-200 text-slate-600 disabled:opacity-30 cursor-pointer"
                        aria-label="Move parameter down"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setParameters((prev) => prev.filter((_, i) => i !== pIdx))}
                        disabled={parameters.length <= 1}
                        className="p-1 rounded border border-red-200 text-red-600 disabled:opacity-30 cursor-pointer"
                        aria-label="Remove parameter"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    <Input label="Code" value={prm.code} onChange={(e) => updateParam(pIdx, { code: e.target.value })} placeholder="HGB" />
                    <div className="col-span-2">
                      <Input label="Parameter Name" value={prm.name} onChange={(e) => updateParam(pIdx, { name: e.target.value })} placeholder="Hemoglobin" />
                    </div>
                    <Input label="Unit" value={prm.unit} onChange={(e) => updateParam(pIdx, { unit: e.target.value })} placeholder="g/dL" />
                    <Select
                      label="Data Type"
                      value={prm.dataType}
                      onChange={(e) => updateParam(pIdx, { dataType: e.target.value as LabParameterDataType })}
                      options={DATA_TYPES}
                    />
                  </div>

                  {prm.dataType === 'calculated' && (
                    <Input
                      label="Validated Formula (audit tracked)"
                      value={prm.formula ?? ''}
                      onChange={(e) => updateParam(pIdx, { formula: e.target.value })}
                      placeholder="e.g., (HCT * 10) / RBC"
                    />
                  )}
                  {prm.dataType === 'dropdown' && (
                    <Input
                      label="Dropdown Options (comma-separated)"
                      value={(prm.dropdownOptions ?? []).join(', ')}
                      onChange={(e) =>
                        updateParam(pIdx, {
                          dropdownOptions: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                        })
                      }
                      placeholder="Negative, Trace, +, ++, +++"
                    />
                  )}

                  {/* Reference ranges per parameter */}
                  <div className="space-y-1.5 border-t border-slate-100 pt-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-600">
                        Reference Ranges ({prm.ranges.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          updateParam(pIdx, { ranges: [...prm.ranges, makeEmptyRange()] })
                        }
                        className="text-[11px] font-semibold text-[#020B2D] hover:underline cursor-pointer"
                      >
                        + Add Age/Sex Range
                      </button>
                    </div>
                    {prm.ranges.map((r, rIdx) => (
                      <div key={rIdx} className="grid grid-cols-2 sm:grid-cols-8 gap-1.5 items-end bg-slate-50 rounded p-2 text-[11px]">
                        <Select
                          label="Sex"
                          value={r.sex}
                          onChange={(e) => updateRange(pIdx, rIdx, { sex: e.target.value as 'M' | 'F' | 'Any' })}
                          options={[
                            { value: 'Any', label: 'Any' },
                            { value: 'M', label: 'Male' },
                            { value: 'F', label: 'Female' },
                          ]}
                        />
                        <Input label="Min Y" type="number" value={String(r.minAgeYears)} onChange={(e) => updateRange(pIdx, rIdx, { minAgeYears: Number(e.target.value) || 0 })} />
                        <Input label="Max Y" type="number" value={String(r.maxAgeYears)} onChange={(e) => updateRange(pIdx, rIdx, { maxAgeYears: Number(e.target.value) || 120 })} />
                        <Input label="Low" type="number" step="0.01" value={r.low ?? ''} onChange={(e) => updateRange(pIdx, rIdx, { low: e.target.value === '' ? undefined : Number(e.target.value) })} />
                        <Input label="High" type="number" step="0.01" value={r.high ?? ''} onChange={(e) => updateRange(pIdx, rIdx, { high: e.target.value === '' ? undefined : Number(e.target.value) })} />
                        <Input label="Crit Lo" type="number" step="0.01" value={r.criticalLow ?? ''} onChange={(e) => updateRange(pIdx, rIdx, { criticalLow: e.target.value === '' ? undefined : Number(e.target.value) })} />
                        <Input label="Crit Hi" type="number" step="0.01" value={r.criticalHigh ?? ''} onChange={(e) => updateRange(pIdx, rIdx, { criticalHigh: e.target.value === '' ? undefined : Number(e.target.value) })} />
                        <Input label="Text Ref" value={r.textReference ?? ''} onChange={(e) => updateRange(pIdx, rIdx, { textReference: e.target.value })} placeholder="Negative" />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <Textarea label="Clinical Notes" rows={2} value={clinicalNotes} onChange={(e) => setClinicalNotes(e.target.value)} />

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" type="button" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit">
              {editingId ? 'Save Test & Parameters' : 'Create Test / Panel'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
