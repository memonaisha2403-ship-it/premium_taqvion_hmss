import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  XCircle,
} from 'lucide-react';

export type StatusTone = 'green' | 'amber' | 'red' | 'blue' | 'neutral';

interface StatusChipProps {
  tone: StatusTone;
  label: string;
  className?: string;
}

const TONE_MAP: Record<StatusTone, { classes: string; Icon: typeof CheckCircle2 }> = {
  green: {
    classes: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Icon: CheckCircle2,
  },
  amber: {
    classes: 'bg-amber-50 text-amber-800 border-amber-200',
    Icon: Clock,
  },
  red: {
    classes: 'bg-red-50 text-red-800 border-red-200',
    Icon: XCircle,
  },
  blue: {
    classes: 'bg-blue-50 text-blue-800 border-blue-200',
    Icon: Info,
  },
  neutral: {
    classes: 'bg-slate-100 text-slate-700 border-slate-200',
    Icon: AlertTriangle,
  },
};

export function StatusChip({ tone, label, className = '' }: StatusChipProps) {
  const { classes, Icon } = TONE_MAP[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold whitespace-nowrap shrink-0 ${classes} ${className}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
