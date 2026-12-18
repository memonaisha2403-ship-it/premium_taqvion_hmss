import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { LabReportVersion, LabTestCatalogItem, LabWorkOrder } from '../../types/lis';
import type { Patient } from '../../types/patient';
import { Button, Input, Modal, Select, Textarea } from '../../components/ui';

interface NewOrderModalProps {
  open: boolean;
  onClose: () => void;
  patients: Patient[];
  catalog: LabTestCatalogItem[];
  onDone: () => void;
}

export function NewLabOrderModal({ open, onClose, patients, catalog, onDone }: NewOrderModalProps) {
  const session = useAuthStore((s) => s.session);
  const [patientId, setPatientId] = useState(patients[0]?.id ?? '');
  const [testId, setTestId] = useState(catalog[0]?.id ?? '');
  const [priority, setPriority] = useState<'routine' | 'urgent' | 'stat'>('routine');

  useEffect(() => {
    if (!patientId && patients[0]) setPatientId(patients[0].id);
    if (!testId && catalog[0]) setTestId(catalog[0].id);
  }, [patients, catalog, patientId, testId]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!session || !patientId || !testId) return;
    try {
      const wo = api.lis.createWorkOrder(session, { patientId, testId, priority });
      toast.success(`Accession ${wo.accessionNumber} created & 1 charge posted.`);
      onDone();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to create lab order');
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Register New Lab Order & Accession">
      <form onSubmit={handleSubmit} className="space-y-3">
        <Select
          label="Patient"
          required
          value={patientId}
          onChange={(e) => setPatientId(e.target.value)}
          options={patients.slice(0, 60).map((p) => ({
            value: p.id,
            label: `${p.fullName} (${p.uhid} · ${p.ageYears}Y/${p.sex})`,
          }))}
        />
        <Select
          label="Investigation / Profile"
          required
          value={testId}
          onChange={(e) => setTestId(e.target.value)}
          options={catalog.map((t) => ({
            value: t.id,
            label: `${t.code} — ${t.name} (₹${(t.cashPricePaise / 100).toFixed(0)})`,
          }))}
        />
        <Select
          label="Priority"
          value={priority}
          onChange={(e) => setPriority(e.target.value as 'routine' | 'urgent' | 'stat')}
          options={[
            { value: 'routine', label: 'Routine' },
            { value: 'urgent', label: 'Urgent' },
            { value: 'stat', label: 'STAT (Immediate)' },
          ]}
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit">
            Register &amp; Generate Accession
          </Button>
        </div>
      </form>
    </Modal>
  );
}

interface ResultEntryModalProps {
  workOrder: LabWorkOrder | null;
  testDef: LabTestCatalogItem | undefined;
  onClose: () => void;
  onDone: () => void;
}

export function LabResultEntryModal({ workOrder, testDef, onClose, onDone }: ResultEntryModalProps) {
  const session = useAuthStore((s) => s.session);
  const [values, setValues] = useState<Record<string, string>>({});
  const [interpretation, setInterpretation] = useState('');

  useEffect(() => {
    if (!workOrder || !testDef) return;
    const init: Record<string, string> = {};
    for (const p of testDef.parameters) {
      const existing = workOrder.resultValues.find((rv) => rv.parameterId === p.id);
      init[p.id] = existing?.valueText ?? '';
    }
    setValues(init);
    setInterpretation(workOrder.interpretation ?? '');
  }, [workOrder, testDef]);

  if (!workOrder || !testDef) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    try {
      const updated = api.lis.enterResults(
        session,
        workOrder.id,
        testDef.parameters.map((p) => ({ parameterId: p.id, valueText: values[p.id] ?? '' })),
        interpretation
      );
      if (updated.hasCriticalValue) {
        toast.error(`Critical value flagged on ${updated.accessionNumber}! Initiate read-back log.`);
      } else {
        toast.success(`Results saved for ${updated.accessionNumber}. Ready for technician verification.`);
      }
      onDone();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save results');
    }
  };

  return (
    <Modal
      open={Boolean(workOrder)}
      onClose={onClose}
      title={`Enter Results — ${workOrder.accessionNumber}`}
      subtitle={`${workOrder.patientName} (${workOrder.patientUhid}) · ${workOrder.patientAgeYears}Y/${workOrder.patientSex} · ${testDef.name}`}
      maxWidthClass="max-w-xl"
    >
      <form onSubmit={handleSubmit} className="space-y-3">
        {testDef.parameters.map((prm) => {
          const range =
            prm.ranges.find(
              (r) =>
                r.sex === workOrder.patientSex &&
                workOrder.patientAgeYears >= r.minAgeYears &&
                workOrder.patientAgeYears <= r.maxAgeYears
            ) ??
            prm.ranges.find(
              (r) =>
                r.sex === 'Any' &&
                workOrder.patientAgeYears >= r.minAgeYears &&
                workOrder.patientAgeYears <= r.maxAgeYears
            ) ??
            prm.ranges[0];
          const refText = range?.textReference
            ? range.textReference
            : `${range?.low ?? '—'} – ${range?.high ?? '—'} ${prm.unit}`;
          return (
            <div key={prm.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="flex items-center justify-between text-xs mb-1.5">
                <strong className="text-[#020B2D]">
                  {prm.name} ({prm.code})
                </strong>
                <span className="font-mono text-slate-600">Ref: {refText}</span>
              </div>
              <Input
                required
                value={values[prm.id] ?? ''}
                onChange={(e) => setValues((prev) => ({ ...prev, [prm.id]: e.target.value }))}
                placeholder={`Enter ${prm.dataType === 'numeric' ? 'numeric value' : 'finding'} (${prm.unit || 'text'})`}
              />
            </div>
          );
        })}

        <Textarea
          label="Interpretation / Pathologist Comment"
          rows={2}
          value={interpretation}
          onChange={(e) => setInterpretation(e.target.value)}
          placeholder="Optional clinical correlation note..."
        />

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit">
            Save Results
          </Button>
        </div>
      </form>
    </Modal>
  );
}

interface CorrectionModalProps {
  report: LabReportVersion | null;
  catalog: LabTestCatalogItem[];
  workOrder: LabWorkOrder | undefined;
  onClose: () => void;
  onDone: () => void;
}

export function RequestCorrectionModal({
  report,
  catalog,
  workOrder,
  onClose,
  onDone,
}: CorrectionModalProps) {
  const session = useAuthStore((s) => s.session);
  const [values, setValues] = useState<Record<string, string>>({});
  const [interpretation, setInterpretation] = useState('');
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!report) return;
    const init: Record<string, string> = {};
    for (const rv of report.resultValues) {
      init[rv.parameterId] = rv.valueText;
    }
    setValues(init);
    setInterpretation(report.interpretation);
    setReason('');
  }, [report]);

  if (!report) return null;
  const test = workOrder ? catalog.find((t) => t.id === workOrder.testId) : undefined;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    try {
      const next = api.lis.requestReportCorrection(session, report.id, {
        entries: (test?.parameters ?? report.resultValues.map((r) => ({ id: r.parameterId }))).map((p) => ({
          parameterId: p.id,
          valueText: values[p.id] ?? '',
        })),
        interpretation,
        correctionReason: reason,
      });
      toast.success(`Correction V${next.versionNumber} queued for Pathologist approval. V${report.versionNumber} stays immutable.`);
      onDone();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to request correction');
    }
  };

  return (
    <Modal
      open={Boolean(report)}
      onClose={onClose}
      title={`Issue Corrected Report (From V${report.versionNumber})`}
      subtitle={`${report.reportNumber} · Released reports cannot be mutated; this creates V${report.versionNumber + 1} awaiting approval.`}
      maxWidthClass="max-w-xl"
    >
      <form onSubmit={handleSubmit} className="space-y-3">
        {report.resultValues.map((rv) => (
          <Input
            key={rv.parameterId}
            label={`${rv.name} (${rv.unit || 'text'}) — Previous: ${rv.valueText}`}
            required
            value={values[rv.parameterId] ?? ''}
            onChange={(e) => setValues((p) => ({ ...p, [rv.parameterId]: e.target.value }))}
          />
        ))}
        <Textarea
          label="Updated Interpretation"
          rows={2}
          value={interpretation}
          onChange={(e) => setInterpretation(e.target.value)}
        />
        <Textarea
          label="Mandatory Reason for Correction (min 8 chars)"
          required
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g., Dilution factor re-calculated after repeat analyser run"
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit">
            Submit Correction for Approval
          </Button>
        </div>
      </form>
    </Modal>
  );
}
