import { useMemo } from 'react';
import { PrintPreview } from '../../components/ui';
import type { LabWorkOrder } from '../../types/lis';
import { formatISTDateTime } from '../../utils/format';

interface LabBarcodeModalProps {
  open: boolean;
  onClose: () => void;
  workOrder: LabWorkOrder | null;
}

function buildBarcodeBars(value: string): { x: number; w: number }[] {
  const bars: { x: number; w: number }[] = [];
  let cursor = 4;
  // Start guard
  bars.push({ x: cursor, w: 2 });
  cursor += 4;
  bars.push({ x: cursor, w: 1 });
  cursor += 3;

  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const pattern = [
      (code % 3) + 1,
      ((code >> 2) % 2) + 1,
      ((code >> 4) % 3) + 1,
      ((code >> 5) % 2) + 1,
    ];
    for (let j = 0; j < pattern.length; j++) {
      if (j % 2 === 0) {
        bars.push({ x: cursor, w: pattern[j] * 1.4 });
      }
      cursor += pattern[j] * 1.8;
    }
  }
  // Stop guard
  bars.push({ x: cursor, w: 2 });
  cursor += 4;
  bars.push({ x: cursor, w: 2 });
  return bars;
}

export function LabBarcodeModal({ open, onClose, workOrder }: LabBarcodeModalProps) {
  const bars = useMemo(
    () => (workOrder ? buildBarcodeBars(workOrder.barcodeValue) : []),
    [workOrder]
  );

  if (!workOrder) return null;
  const totalWidth = bars.length > 0 ? bars[bars.length - 1].x + 10 : 220;

  return (
    <PrintPreview
      open={open}
      onClose={onClose}
      title={`Specimen Barcode — ${workOrder.accessionNumber}`}
    >
      <div className="mx-auto max-w-md rounded-xl border-2 border-dashed border-slate-300 bg-white p-5">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-2.5">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-[#020B2D]">
              {workOrder.patientName}
            </div>
            <div className="text-[11px] font-mono text-slate-600">
              {workOrder.patientUhid} · {workOrder.patientAgeYears}Y/{workOrder.patientSex}
            </div>
          </div>
          <span className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[10px] font-bold uppercase text-[#020B2D]">
            {workOrder.priority}
          </span>
        </div>

        <div className="my-3 flex flex-col items-center">
          <svg
            viewBox={`0 0 ${totalWidth} 52`}
            className="h-14 w-full max-w-[300px]"
            role="img"
            aria-label={`Barcode ${workOrder.barcodeValue}`}
          >
            <rect width={totalWidth} height="52" fill="#FFFFFF" />
            {bars.map((b, idx) => (
              <rect key={idx} x={b.x} y={4} width={b.w} height="44" fill="#020B2D" />
            ))}
          </svg>
          <div className="mt-1 font-mono text-xs font-bold tracking-widest text-[#020B2D]">
            {workOrder.accessionNumber}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 border-t border-slate-200 pt-2.5 text-[11px] text-slate-700">
          <div>
            <span className="text-slate-500">Test:</span>{' '}
            <strong className="text-[#020B2D]">{workOrder.testCode}</strong>
          </div>
          <div className="text-right">
            <span className="text-slate-500">Tube:</span>{' '}
            <strong className="text-[#020B2D]">{workOrder.containerColor}</strong>
          </div>
          <div className="col-span-2 truncate">
            {workOrder.testName} ({workOrder.specimenType})
          </div>
          <div className="col-span-2 text-[10px] text-slate-500 font-mono">
            Ordered: {formatISTDateTime(workOrder.createdAt)} · Dr: {workOrder.orderingDoctorName}
          </div>
        </div>
      </div>
    </PrintPreview>
  );
}
