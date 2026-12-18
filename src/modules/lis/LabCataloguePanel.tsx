import { useState, type FormEvent } from 'react';
import { Plus, Search } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { LabCategory, LabSpecimenType, LabTestCatalogItem } from '../../types/lis';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatINR } from '../../utils/format';

interface LabCataloguePanelProps {
  catalog: LabTestCatalogItem[];
  onRefresh: () => void;
}

export function LabCataloguePanel({ catalog, onRefresh }: LabCataloguePanelProps) {
  const { session, can } = useAuthStore();
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<'all' | LabCategory>('all');
  const [modalOpen, setModalOpen] = useState(false);

  // Add Test State
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<LabCategory>('biochemistry');
  const [specimenType, setSpecimenType] = useState<LabSpecimenType>('Serum (SST)');
  const [containerColor, setContainerColor] = useState('Yellow (SST)');
  const [tatMinutes, setTatMinutes] = useState('120');
  const [cashRupees, setCashRupees] = useState('450');
  const [isOutsourced, setIsOutsourced] = useState(false);
  const [outsourcedLabName, setOutsourcedLabName] = useState('');
  const [prmCode, setPrmCode] = useState('VAL');
  const [prmName, setPrmName] = useState('');
  const [prmUnit, setPrmUnit] = useState('mg/dL');
  const [low, setLow] = useState('0');
  const [high, setHigh] = useState('100');
  const [critHigh, setCritHigh] = useState('');

  const filtered = catalog.filter((t) => {
    const q = search.trim().toLowerCase();
    const matchQ = !q || t.name.toLowerCase().includes(q) || t.code.toLowerCase().includes(q);
    const matchCat = catFilter === 'all' || t.category === catFilter;
    return matchQ && matchCat;
  });

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    try {
      api.lis.saveCatalogTest(session, {
        code,
        name,
        category,
        isProfile: false,
        specimenType,
        containerColor,
        tatMinutes: Number(tatMinutes) || 120,
        isOutsourced,
        outsourcedLabName: isOutsourced ? outsourcedLabName : undefined,
        cashPricePaise: Math.round((Number(cashRupees) || 0) * 100),
        parameters: [
          {
            id: `prm-${Date.now()}`,
            code: prmCode.trim().toUpperCase() || 'VAL',
            name: prmName.trim() || name.trim(),
            unit: prmUnit.trim(),
            dataType: 'numeric',
            ranges: [
              {
                sex: 'Any',
                minAgeYears: 0,
                maxAgeYears: 120,
                low: low !== '' ? Number(low) : undefined,
                high: high !== '' ? Number(high) : undefined,
                criticalHigh: critHigh !== '' ? Number(critHigh) : undefined,
              },
            ],
          },
        ],
      });
      toast.success('Added test to laboratory catalogue.');
      setModalOpen(false);
      setCode('');
      setName('');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save lab test');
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
              placeholder="Search test code or name..."
              className="hms-focus w-full min-h-[40px] rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm"
            />
          </div>
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value as 'all' | LabCategory)}
            className="hms-focus min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-[#020B2D]"
          >
            <option value="all">All Categories</option>
            <option value="profile">Profiles</option>
            <option value="haematology">Haematology</option>
            <option value="biochemistry">Biochemistry</option>
            <option value="microbiology">Microbiology</option>
            <option value="serology">Serology</option>
          </select>
        </div>

        {can('lab.create') && (
          <Button
            variant="primary"
            size="sm"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => setModalOpen(true)}
          >
            Add Lab Test
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filtered.map((test) => (
          <div
            key={test.id}
            className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-mono text-slate-500">
                  {test.code} · {test.category.toUpperCase()}
                  {test.isProfile ? ' · PROFILE' : ''}
                </div>
                <h3 className="text-sm font-bold text-[#020B2D] mt-0.5">{test.name}</h3>
                <div className="mt-1 text-xs text-slate-600">
                  Specimen: <strong>{test.specimenType}</strong> ({test.containerColor}) · TAT:{' '}
                  <span className="tabular-nums">{test.tatMinutes} min</span>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-sm font-bold tabular-nums text-[#020B2D]">
                  {formatINR(test.cashPricePaise)}
                </div>
                {test.isOutsourced ? (
                  <StatusChip tone="amber" label="Outsourced" className="mt-1" />
                ) : (
                  <StatusChip tone="blue" label="In-House" className="mt-1" />
                )}
              </div>
            </div>

            {test.isOutsourced && test.outsourcedLabName && (
              <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1">
                Referred to: {test.outsourcedLabName}
              </div>
            )}

            <div className="border-t border-slate-100 pt-2.5 space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Parameters &amp; Age/Sex / Critical Ranges ({test.parameters.length})
              </div>
              {test.parameters.map((p) => (
                <div key={p.id} className="text-xs bg-slate-50 rounded-md px-2.5 py-1.5">
                  <div className="flex items-center justify-between font-medium text-[#020B2D]">
                    <span>
                      {p.name} <span className="font-mono text-[11px] text-slate-500">({p.code})</span>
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
          </div>
        ))}
      </div>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Add Laboratory Test to Catalogue"
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSave} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Test Code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g., LAB-TSH-01"
            />
            <Input
              label="Test Name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Thyroid Stimulating Hormone (TSH)"
            />
            <Select
              label="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value as LabCategory)}
              options={[
                { value: 'biochemistry', label: 'Biochemistry' },
                { value: 'haematology', label: 'Haematology' },
                { value: 'serology', label: 'Serology' },
                { value: 'microbiology', label: 'Microbiology' },
                { value: 'pathology', label: 'Pathology' },
                { value: 'profile', label: 'Profile' },
              ]}
            />
            <Select
              label="Specimen Type"
              value={specimenType}
              onChange={(e) => setSpecimenType(e.target.value as LabSpecimenType)}
              options={[
                { value: 'Serum (SST)', label: 'Serum (SST)' },
                { value: 'EDTA Blood', label: 'EDTA Blood' },
                { value: 'Whole Blood', label: 'Whole Blood' },
                { value: 'Urine', label: 'Urine' },
                { value: 'Swab', label: 'Swab' },
                { value: 'Stool', label: 'Stool' },
                { value: 'CSF', label: 'CSF' },
              ]}
            />
            <Input
              label="Container / Tube"
              value={containerColor}
              onChange={(e) => setContainerColor(e.target.value)}
            />
            <div className="grid grid-cols-2 gap-2">
              <Input
                label="TAT (min)"
                type="number"
                value={tatMinutes}
                onChange={(e) => setTatMinutes(e.target.value)}
              />
              <Input
                label="Cash Price (₹)"
                type="number"
                value={cashRupees}
                onChange={(e) => setCashRupees(e.target.value)}
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-medium text-[#020B2D]">
            <input
              type="checkbox"
              checked={isOutsourced}
              onChange={(e) => setIsOutsourced(e.target.checked)}
            />
            Outsourced to Reference Lab
          </label>
          {isOutsourced && (
            <Input
              label="Reference Lab Name"
              value={outsourcedLabName}
              onChange={(e) => setOutsourcedLabName(e.target.value)}
              placeholder="Metropolis Reference Lab"
            />
          )}

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="text-xs font-bold text-[#020B2D]">Primary Parameter &amp; Range</div>
            <div className="grid grid-cols-3 gap-2">
              <Input label="Code" value={prmCode} onChange={(e) => setPrmCode(e.target.value)} />
              <Input label="Parameter Name" value={prmName} onChange={(e) => setPrmName(e.target.value)} />
              <Input label="Unit" value={prmUnit} onChange={(e) => setPrmUnit(e.target.value)} />
              <Input label="Low" type="number" step="0.01" value={low} onChange={(e) => setLow(e.target.value)} />
              <Input label="High" type="number" step="0.01" value={high} onChange={(e) => setHigh(e.target.value)} />
              <Input label="Critical High" type="number" step="0.01" value={critHigh} onChange={(e) => setCritHigh(e.target.value)} />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" type="button" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit">
              Save Test
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
