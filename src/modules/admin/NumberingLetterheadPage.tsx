import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { Hash, Printer, Save, Upload } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { LetterheadConfig, NumberingConfig } from '../../types/tenant';
import { Button, Input, PrintPreview, Select } from '../../components/ui';

export function NumberingLetterheadPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [selectedBranchId, setSelectedBranchId] = useState(session?.branchId ?? '');
  const [printOpen, setPrintOpen] = useState(false);

  const { branches, hospital, configs } = useMemo(() => {
    void tick;
    if (!session) return { branches: [], hospital: undefined, configs: [] };
    const brs = api.admin.getBranches(session);
    const activeBr = brs.some((b) => b.id === selectedBranchId)
      ? selectedBranchId
      : brs[0]?.id ?? '';
    return {
      branches: brs,
      hospital:
        api.admin.getHospitals(session).find((h) => h.id === session.hospitalId) ??
        api.admin.getHospitals(session)[0],
      configs: api.admin.getNumberingConfigs(session, activeBr),
    };
  }, [session, tick, selectedBranchId]);

  const [letterhead, setLetterhead] = useState<LetterheadConfig>(() =>
    hospital?.letterhead ?? {
      headerTitle: '',
      headerSubtitle: '',
      registrationLine: '',
      footerLine: '',
    }
  );

  useEffect(() => {
    if (hospital?.letterhead) {
      setLetterhead({ ...hospital.letterhead });
    }
  }, [hospital?.id, hospital?.updatedAt]);

  if (!session) return null;

  const handleSaveNumbering = (cfg: NumberingConfig, prefix: string, fy: string, padding: number) => {
    try {
      api.admin.updateNumberingConfig(session, cfg.id, { prefix, financialYear: fy, padding });
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: `Updated ${cfg.entityType.toUpperCase()} series` });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleTestAllocate = (cfg: NumberingConfig) => {
    try {
      const nextVal = api.admin.testAllocateNumber(session, cfg.branchId, cfg.entityType);
      setTick((x) => x + 1);
      pushToast({
        variant: 'info',
        title: `Allocated ${cfg.entityType.toUpperCase()}`,
        message: `Next gap-free number: ${nextVal}`,
      });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleLogoUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      pushToast({ variant: 'error', title: 'Logo file must be under 512 KB' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setLetterhead((prev) => ({ ...prev, logoDataUrl: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveLetterhead = () => {
    if (!hospital) return;
    try {
      api.admin.updateLetterhead(session, hospital.id, letterhead);
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: 'Letterhead & logo saved' });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#020B2D]">Numbering Series &amp; Letterhead</h1>
        <p className="text-xs text-slate-600">
          Gap-free per-branch financial-year document sequences and printable hospital letterhead.
        </p>
      </div>

      {/* Numbering Section */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#020B2D]">Document Numbering Series</h2>
            <p className="text-xs text-slate-500">
              Unique, sequential, gap-free per branch and financial year.
            </p>
          </div>
          <div className="w-64">
            <Select
              value={selectedBranchId || branches[0]?.id || ''}
              onChange={(e) => setSelectedBranchId(e.target.value)}
              options={branches.map((b) => ({ value: b.id, label: b.name }))}
            />
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {configs.map((cfg) => (
            <NumberingRow
              key={cfg.id}
              cfg={cfg}
              canEdit={can('numbering.update')}
              onSave={handleSaveNumbering}
              onTest={handleTestAllocate}
            />
          ))}
        </div>
      </section>

      {/* Letterhead Section */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#020B2D]">Hospital Letterhead &amp; Logo</h2>
            <p className="text-xs text-slate-500">
              Used on OPD prescriptions, lab reports, discharge summaries, and GST tax invoices.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Printer className="h-4 w-4" />}
              onClick={() => setPrintOpen(true)}
            >
              Print Preview
            </Button>
            {can('letterhead.update') && (
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Save className="h-4 w-4" />}
                onClick={handleSaveLetterhead}
              >
                Save Letterhead
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
          <div className="md:col-span-4 space-y-3">
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center">
              {letterhead.logoDataUrl ? (
                <img
                  src={letterhead.logoDataUrl}
                  alt="Uploaded hospital logo"
                  className="mx-auto h-24 w-24 object-contain rounded bg-white p-1 border border-slate-200"
                />
              ) : (
                <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-lg bg-[#020B2D] text-[#12D9FF] text-2xl font-bold">
                  +
                </div>
              )}
              <label className="mt-3 inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#020B2D] hover:bg-slate-50 cursor-pointer">
                <Upload className="h-3.5 w-3.5" />
                <span>Upload Logo (PNG/SVG)</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml"
                  onChange={handleLogoUpload}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          <div className="md:col-span-8 grid grid-cols-1 gap-3">
            <Input
              label="Header Title"
              value={letterhead.headerTitle}
              onChange={(e) => setLetterhead((l) => ({ ...l, headerTitle: e.target.value }))}
            />
            <Input
              label="Subtitle / Group Tagline"
              value={letterhead.headerSubtitle}
              onChange={(e) => setLetterhead((l) => ({ ...l, headerSubtitle: e.target.value }))}
            />
            <Input
              label="Registration & GSTIN Line"
              value={letterhead.registrationLine}
              onChange={(e) => setLetterhead((l) => ({ ...l, registrationLine: e.target.value }))}
            />
            <Input
              label="Footer Address & Helpline"
              value={letterhead.footerLine}
              onChange={(e) => setLetterhead((l) => ({ ...l, footerLine: e.target.value }))}
            />
          </div>
        </div>
      </section>

      <PrintPreview
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title="Official Hospital Letterhead"
        letterhead={letterhead}
        onBeforePrint={() =>
          api.audit.recordPrint(
            session,
            'letterhead',
            hospital?.id ?? 'hosp',
            `Printed letterhead preview for ${letterhead.headerTitle}`
          )
        }
      >
        <div className="min-h-[260px] flex flex-col justify-between text-xs text-slate-600">
          <div className="space-y-2">
            <div className="font-semibold text-[#020B2D]">Sample Document Body Area</div>
            <p>
              This preview demonstrates how OPD prescriptions, diagnostic reports, and GST bills
              render using the active branch letterhead, registration line, and hospital logo.
            </p>
          </div>
          <div className="pt-8 flex justify-end">
            <div className="text-right">
              <div className="h-10 w-40 border-b border-slate-400" />
              <div className="mt-1 text-[11px] font-semibold text-[#020B2D]">
                Authorised Signatory
              </div>
            </div>
          </div>
        </div>
      </PrintPreview>
    </div>
  );
}

function NumberingRow({
  cfg,
  canEdit,
  onSave,
  onTest,
}: {
  cfg: NumberingConfig;
  canEdit: boolean;
  onSave: (cfg: NumberingConfig, prefix: string, fy: string, padding: number) => void;
  onTest: (cfg: NumberingConfig) => void;
}) {
  const [prefix, setPrefix] = useState(cfg.prefix);
  const [fy, setFy] = useState(cfg.financialYear);
  const [padding, setPadding] = useState(cfg.padding);
  const sample = `${prefix}/${fy}/${String(cfg.nextSequence).padStart(padding, '0')}`;

  return (
    <div className="py-3 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
      <div className="md:col-span-3">
        <div className="text-xs font-bold uppercase text-[#020B2D]">
          {cfg.entityType.replace('_', ' ')}
        </div>
        <div className="font-mono text-xs text-slate-500 mt-0.5">Next: {sample}</div>
      </div>
      <div className="md:col-span-2">
        <Input label="Prefix" value={prefix} onChange={(e) => setPrefix(e.target.value)} disabled={!canEdit} />
      </div>
      <div className="md:col-span-2">
        <Input label="FY" value={fy} onChange={(e) => setFy(e.target.value)} disabled={!canEdit} />
      </div>
      <div className="md:col-span-2">
        <Input
          label="Digits"
          type="number"
          min={3}
          max={8}
          value={padding}
          onChange={(e) => setPadding(Number(e.target.value) || 5)}
          disabled={!canEdit}
        />
      </div>
      <div className="md:col-span-3 flex items-center justify-end gap-2">
        {canEdit && (
          <>
            <Button variant="outline" size="sm" onClick={() => onSave(cfg, prefix, fy, padding)}>
              Save
            </Button>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Hash className="h-3.5 w-3.5" />}
              onClick={() => onTest(cfg)}
            >
              Issue Next
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
