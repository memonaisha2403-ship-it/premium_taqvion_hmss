import { useMemo, useState, type FormEvent } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { LabQcEntry, LabTestCatalogItem } from '../../types/lis';
import { Button, Input, Select, StatusChip } from '../../components/ui';
import { formatISTDateTime } from '../../utils/format';

interface LabQcPanelProps {
  catalog: LabTestCatalogItem[];
  qcEntries: LabQcEntry[];
  onRefresh: () => void;
}

export function LabQcPanel({ catalog, qcEntries, onRefresh }: LabQcPanelProps) {
  const { session, can } = useAuthStore();
  const [selectedTestId, setSelectedTestId] = useState<string>(catalog[0]?.id ?? 'lt-cbc');
  const selectedTest = catalog.find((t) => t.id === selectedTestId) ?? catalog[0];
  const numericParams = selectedTest?.parameters.filter((p) => p.dataType === 'numeric') ?? [];
  const [paramCode, setParamCode] = useState<string>(numericParams[0]?.code ?? 'HB');
  const [controlLevel, setControlLevel] = useState<LabQcEntry['controlLevel']>('Level 1 (Normal)');
  const [lotNumber, setLotNumber] = useState('BIO-QC-26A');
  const [targetMean, setTargetMean] = useState('13.5');
  const [targetSd, setTargetSd] = useState('0.3');
  const [measuredValue, setMeasuredValue] = useState('');

  const filteredEntries = useMemo(
    () =>
      qcEntries.filter(
        (q) => q.testId === selectedTest?.id && q.parameterCode === paramCode
      ),
    [qcEntries, selectedTest, paramCode]
  );

  const chartMean = filteredEntries[0]?.targetMean ?? (Number(targetMean) || 13.5);
  const chartSd = filteredEntries[0]?.targetSd ?? (Number(targetSd) || 0.3);

  const chartData = filteredEntries.map((q, idx) => ({
    run: `#${idx + 1}`,
    date: formatISTDateTime(q.measuredAt).slice(0, 12),
    value: q.measuredValue,
    zScore: q.zScore,
    status: q.westgardStatus,
  }));

  const handleRecordQc = (e: FormEvent) => {
    e.preventDefault();
    if (!session || !selectedTest) return;
    const prm = selectedTest.parameters.find((p) => p.code === paramCode) ?? selectedTest.parameters[0];
    if (!prm) return;
    try {
      const entry = api.lis.recordQcEntry(session, {
        testId: selectedTest.id,
        parameterCode: prm.code,
        parameterName: prm.name,
        unit: prm.unit,
        controlLevel,
        lotNumber,
        targetMean: Number(targetMean),
        targetSd: Number(targetSd),
        measuredValue: Number(measuredValue),
      });
      if (entry.westgardStatus === 'reject_1_3s') {
        toast.error(`Westgard 1-3s REJECT (z = ${entry.zScore}). Hold patient reporting & recalibrate.`);
      } else if (entry.westgardStatus === 'warning_1_2s') {
        toast.warning(`Westgard 1-2s Warning (z = ${entry.zScore}).`);
      } else {
        toast.success(`IQC logged in control (z = ${entry.zScore}).`);
      }
      setMeasuredValue('');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to log QC');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div>
          <h3 className="text-sm font-bold text-[#020B2D]">Log Internal QC Run</h3>
          <p className="text-xs text-slate-500">Westgard 1-2s warning &amp; 1-3s rejection rules</p>
        </div>
        <form onSubmit={handleRecordQc} className="space-y-3">
          <Select
            label="Test / Profile"
            value={selectedTest?.id ?? ''}
            onChange={(e) => {
              const t = catalog.find((x) => x.id === e.target.value);
              setSelectedTestId(e.target.value);
              if (t && t.parameters[0]) setParamCode(t.parameters[0].code);
            }}
            options={catalog.map((t) => ({ value: t.id, label: `${t.code} — ${t.name}` }))}
          />
          <Select
            label="Parameter"
            value={paramCode}
            onChange={(e) => setParamCode(e.target.value)}
            options={numericParams.map((p) => ({ value: p.code, label: `${p.name} (${p.unit})` }))}
          />
          <Select
            label="Control Level"
            value={controlLevel}
            onChange={(e) => setControlLevel(e.target.value as LabQcEntry['controlLevel'])}
            options={[
              { value: 'Level 1 (Normal)', label: 'Level 1 (Normal)' },
              { value: 'Level 2 (High)', label: 'Level 2 (High)' },
            ]}
          />
          <Input
            label="QC Lot Number"
            required
            value={lotNumber}
            onChange={(e) => setLotNumber(e.target.value)}
          />
          <div className="grid grid-cols-3 gap-2">
            <Input
              label="Target Mean"
              type="number"
              step="0.01"
              required
              value={targetMean}
              onChange={(e) => setTargetMean(e.target.value)}
            />
            <Input
              label="Target SD"
              type="number"
              step="0.01"
              required
              value={targetSd}
              onChange={(e) => setTargetSd(e.target.value)}
            />
            <Input
              label="Observed"
              type="number"
              step="0.01"
              required
              value={measuredValue}
              onChange={(e) => setMeasuredValue(e.target.value)}
              placeholder="13.6"
            />
          </div>
          {can('lab.update') && (
            <Button variant="primary" type="submit" className="w-full">
              Record IQC Run
            </Button>
          )}
        </form>
      </div>

      <div className="lg:col-span-8 space-y-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="text-sm font-bold text-[#020B2D]">
                Levey-Jennings Chart — {selectedTest?.name} ({paramCode})
              </h3>
              <p className="text-xs text-slate-500 font-mono">
                Mean: {chartMean} · SD: ±{chartSd} · ±2SD: {(chartMean - 2 * chartSd).toFixed(2)}–
                {(chartMean + 2 * chartSd).toFixed(2)} · ±3SD: {(chartMean - 3 * chartSd).toFixed(2)}–
                {(chartMean + 3 * chartSd).toFixed(2)}
              </p>
            </div>
          </div>

          {chartData.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              No IQC runs recorded for {paramCode} yet. Log a run on the left to plot the Levey-Jennings chart.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 10, right: 28, left: 4, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="run" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis
                    domain={[
                      Number((chartMean - 3.5 * chartSd).toFixed(2)),
                      Number((chartMean + 3.5 * chartSd).toFixed(2)),
                    ]}
                    tick={{ fontSize: 11, fill: '#475569' }}
                  />
                  <Tooltip />
                  <ReferenceLine y={chartMean} stroke="#020B2D" strokeWidth={1.5} label={{ value: 'Mean', fontSize: 10, fill: '#020B2D' }} />
                  <ReferenceLine y={chartMean + chartSd} stroke="#94A3B8" strokeDasharray="2 2" />
                  <ReferenceLine y={chartMean - chartSd} stroke="#94A3B8" strokeDasharray="2 2" />
                  <ReferenceLine y={chartMean + 2 * chartSd} stroke="#D97706" strokeDasharray="4 3" label={{ value: '+2SD', fontSize: 10, fill: '#B45309' }} />
                  <ReferenceLine y={chartMean - 2 * chartSd} stroke="#D97706" strokeDasharray="4 3" label={{ value: '-2SD', fontSize: 10, fill: '#B45309' }} />
                  <ReferenceLine y={chartMean + 3 * chartSd} stroke="#DC2626" label={{ value: '+3SD', fontSize: 10, fill: '#B91C1C' }} />
                  <ReferenceLine y={chartMean - 3 * chartSd} stroke="#DC2626" label={{ value: '-3SD', fontSize: 10, fill: '#B91C1C' }} />
                  <Line type="monotone" dataKey="value" name="Observed" stroke="#020B2D" strokeWidth={2} dot={{ r: 4, fill: '#12D9FF', stroke: '#020B2D', strokeWidth: 1.5 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-3">Timestamp (IST)</th>
                <th className="py-2.5 px-3">Lot / Level</th>
                <th className="py-2.5 px-3 text-right">Observed</th>
                <th className="py-2.5 px-3 text-right">Z-Score</th>
                <th className="py-2.5 px-3">Westgard Rule</th>
                <th className="py-2.5 px-3">Tech</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredEntries.map((q) => (
                <tr key={q.id}>
                  <td className="py-2 px-3 font-mono text-slate-600">{formatISTDateTime(q.measuredAt)}</td>
                  <td className="py-2 px-3">
                    <span className="font-mono">{q.lotNumber}</span> · {q.controlLevel}
                  </td>
                  <td className="py-2 px-3 text-right font-mono font-bold tabular-nums">
                    {q.measuredValue} {q.unit}
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{q.zScore}</td>
                  <td className="py-2 px-3">
                    <StatusChip
                      tone={
                        q.westgardStatus === 'reject_1_3s'
                          ? 'red'
                          : q.westgardStatus === 'warning_1_2s'
                          ? 'amber'
                          : 'green'
                      }
                      label={q.westgardStatus.replace(/_/g, ' ').toUpperCase()}
                    />
                  </td>
                  <td className="py-2 px-3 text-slate-600">{q.performedByName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
