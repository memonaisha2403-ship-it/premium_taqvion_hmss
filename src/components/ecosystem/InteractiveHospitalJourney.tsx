import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Pause,
  Play,
  ShieldCheck,
} from 'lucide-react';
import { HOSPITAL_JOURNEY_STEPS } from '../../data/ecosystemData';
import { Button, StatusChip } from '../ui';

interface InteractiveHospitalJourneyProps {
  onNavigate?: (route: string) => void;
}

export function InteractiveHospitalJourney({ onNavigate }: InteractiveHospitalJourneyProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [autoPlay, setAutoPlay] = useState(false);

  useEffect(() => {
    if (!autoPlay) return;
    const id = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % HOSPITAL_JOURNEY_STEPS.length);
    }, 3500);
    return () => window.clearInterval(id);
  }, [autoPlay]);

  const step = HOSPITAL_JOURNEY_STEPS[activeIndex];

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-[#020B2D]">
              Interactive Hospital Journey (10 Connected Steps)
            </h2>
            <StatusChip tone="blue" label="Synthetic Demo Data" />
          </div>
          <p className="text-xs text-slate-600 mt-1">
            Click any stage from Registration to After-Care Follow-Up to explore the complete
            patient flow across TAQVION HMS.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            leftIcon={autoPlay ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            onClick={() => setAutoPlay((p) => !p)}
          >
            {autoPlay ? 'Pause Tour' : 'Auto Tour'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-label="Previous step"
            leftIcon={<ArrowLeft className="h-3.5 w-3.5" />}
            onClick={() =>
              setActiveIndex(
                (i) => (i - 1 + HOSPITAL_JOURNEY_STEPS.length) % HOSPITAL_JOURNEY_STEPS.length
              )
            }
          >
            Prev
          </Button>
          <Button
            variant="primary"
            size="sm"
            aria-label="Next step"
            onClick={() => setActiveIndex((i) => (i + 1) % HOSPITAL_JOURNEY_STEPS.length)}
          >
            <span className="inline-flex items-center gap-1">
              Next <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </Button>
        </div>
      </div>

      {/* 10-step clickable progress strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-2">
        {HOSPITAL_JOURNEY_STEPS.map((s, idx) => {
          const active = idx === activeIndex;
          const completed = idx < activeIndex;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                setAutoPlay(false);
                setActiveIndex(idx);
              }}
              className={`rounded-lg border px-2 py-2.5 text-left transition-colors cursor-pointer ${
                active
                  ? 'border-[#020B2D] bg-[#020B2D] text-white'
                  : completed
                    ? 'border-[#12D9FF] bg-cyan-50/70 text-[#020B2D]'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <div
                className={`font-mono text-[10px] font-bold ${
                  active ? 'text-[#12D9FF]' : 'text-slate-500'
                }`}
              >
                STEP {String(s.stepNumber).padStart(2, '0')}
              </div>
              <div className="mt-0.5 text-[11px] font-semibold leading-tight truncate">
                {s.title}
              </div>
            </button>
          );
        })}
      </div>

      {/* Active step detail card */}
      <div className="rounded-xl border border-[#0F1D4A]/20 bg-[#020B2D] text-white p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-[#12D9FF]">
              <span>STEP {String(step.stepNumber).padStart(2, '0')} / 10</span>
              <span>·</span>
              <span>{step.department}</span>
              <span>·</span>
              <span>Role: {step.actor}</span>
            </div>
            <h3 className="text-xl font-bold text-white">{step.title}</h3>
            <p className="text-xs sm:text-sm text-slate-200 leading-relaxed">{step.summary}</p>
          </div>

          {onNavigate && (
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
              onClick={() => onNavigate(step.route)}
            >
              Open Module
            </Button>
          )}
        </div>

        <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {step.syntheticSample.map((sample) => (
            <div
              key={sample.label}
              className="rounded-lg border border-white/15 bg-white/5 px-3.5 py-2.5"
            >
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                {sample.label}
              </div>
              <div className="mt-0.5 font-mono text-xs font-bold text-[#12D9FF]">
                {sample.value}
              </div>
            </div>
          ))}
          <div className="rounded-lg border border-white/15 bg-white/5 px-3.5 py-2.5 flex items-start gap-2">
            <ShieldCheck className="h-4 w-4 text-[#12D9FF] shrink-0 mt-0.5" />
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Safety &amp; Privacy
              </div>
              <div className="mt-0.5 text-xs text-slate-200">{step.securityNote}</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
