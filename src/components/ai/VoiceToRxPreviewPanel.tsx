import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Mic,
  MicOff,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import {
  SAMPLE_VOICE_RX_TRANSCRIPTS,
  formatReviewedDraftForCopy,
  isDoctorRoleForVoiceRx,
  parseVoiceToRxDraft,
  type VoiceRxDraftLine,
  type VoiceRxLanguage,
} from '../../utils/voiceRxParser';
import { Button, Input, Select, StatusChip, Textarea } from '../ui';

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechCtor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as Record<string, SpeechCtor | undefined>;
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export function VoiceToRxPreviewPanel() {
  const session = useAuthStore((s) => s.session);
  const canReviewAsDoctor = isDoctorRoleForVoiceRx(session?.activeRoleCode);

  const [speechLang, setSpeechLang] = useState<VoiceRxLanguage>('en-IN');
  const [transcript, setTranscript] = useState(SAMPLE_VOICE_RX_TRANSCRIPTS[0].text);
  const [lines, setLines] = useState<VoiceRxDraftLine[]>([]);
  const [globalWarnings, setGlobalWarnings] = useState<string[]>([]);
  const [doctorAttested, setDoctorAttested] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [micNotice, setMicNotice] = useState('');
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);

  const speechSupported = Boolean(getSpeechRecognitionCtor());

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore teardown stop error
      }
    };
  }, []);

  const handleParse = () => {
    const parsed = parseVoiceToRxDraft(transcript, speechLang);
    setLines(parsed.lines);
    setGlobalWarnings(parsed.globalWarnings);
    setDoctorAttested(false);
    if (parsed.lines.length === 0) {
      toast.warning('Nothing to parse', 'Enter or dictate medication notes first.');
    } else {
      toast.info(
        `Parsed ${parsed.lines.length} draft line(s)`,
        'Every line starts UNVERIFIED. Doctor review is mandatory.'
      );
    }
  };

  const handleToggleMic = () => {
    if (isListening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setIsListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setMicNotice(
        'Browser speech recognition is unavailable on this device. You can type or load a synthetic sample below.'
      );
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = speechLang;
      rec.continuous = true;
      rec.interimResults = false;
      rec.onresult = (event) => {
        let added = '';
        for (let i = 0; i < event.results.length; i++) {
          const item = event.results[i];
          if (item?.isFinal && item[0]?.transcript) {
            added += `${item[0].transcript.trim()} `;
          }
        }
        if (added.trim()) {
          setTranscript((prev) => `${prev.trim()} ${added.trim()}`.trim());
        }
      };
      rec.onerror = (ev) => {
        setMicNotice(`Microphone stopped (${ev.error || 'permission required'}). Edit text manually.`);
        setIsListening(false);
      };
      rec.onend = () => setIsListening(false);

      recognitionRef.current = rec;
      setMicNotice('');
      rec.start();
      setIsListening(true);
    } catch {
      setMicNotice('Could not start microphone capture. Check browser permissions or enter text manually.');
      setIsListening(false);
    }
  };

  const updateLine = (id: string, patch: Partial<VoiceRxDraftLine>) => {
    setDoctorAttested(false);
    setLines((prev) =>
      prev.map((line) => (line.id === id ? { ...line, ...patch } : line))
    );
  };

  const removeLine = (id: string) => {
    setDoctorAttested(false);
    setLines((prev) => prev.filter((line) => line.id !== id));
  };

  const allVerified = lines.length > 0 && lines.every((l) => l.doctorVerified);
  const canCopy = canReviewAsDoctor && allVerified && doctorAttested;

  const handleCopyReviewed = async () => {
    try {
      const text = formatReviewedDraftForCopy(lines, doctorAttested);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        toast.success(
          'Reviewed draft copied',
          'Paste into Encounter Workspace and manually sign after full clinical verification.'
        );
      } else {
        toast.info('Clipboard unavailable', 'Select and copy your verified lines manually.');
      }
    } catch (err) {
      toast.error('Review required', err instanceof Error ? err.message : 'Complete all checks first.');
    }
  };

  return (
    <div className="space-y-5">
      {/* Safety Guard Banner */}
      <div className="rounded-xl border border-[#12D9FF]/45 bg-[#020B2D] p-4 text-white">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-[#12D9FF]" />
            <div className="space-y-1 text-xs">
              <div className="flex flex-wrap items-center gap-2 font-bold text-white">
                <span>Voice-to-Prescription — Research Preview</span>
                <span className="rounded border border-[#12D9FF]/40 bg-[#12D9FF]/15 px-2 py-0.5 text-[11px] font-semibold text-[#12D9FF]">
                  Never Auto-Prescribes
                </span>
              </div>
              <p className="leading-relaxed text-slate-300">
                Uses a local, rule-based draft parser (zero cloud LLM calls, zero writes to active prescriptions or pharmacy). Every medication line requires independent clinician verification before it can be copied.
              </p>
            </div>
          </div>
          <StatusChip
            tone={canReviewAsDoctor ? 'blue' : 'amber'}
            label={canReviewAsDoctor ? 'Clinician Review Mode' : 'Read-Only Preview'}
          />
        </div>
      </div>

      {/* Dictation & Input Panel */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-[#020B2D]">
            1. Voice Dictation or Synthetic Demo Text
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-36">
              <Select
                aria-label="Dictation language"
                value={speechLang}
                onChange={(e) => setSpeechLang(e.target.value as VoiceRxLanguage)}
              >
                <option value="en-IN">English (IN)</option>
                <option value="hi-IN">हिन्दी (HI-IN)</option>
                <option value="gu-IN">ગુજરાતી (GU-IN)</option>
              </Select>
            </div>

            <Button
              size="sm"
              variant={isListening ? 'danger' : 'outline'}
              leftIcon={isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              onClick={handleToggleMic}
            >
              {isListening ? 'Stop Listening' : 'Start Mic'}
            </Button>
          </div>
        </div>

        {!speechSupported && !micNotice && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
            Browser SpeechRecognition is not available here — type dictation text or test with a synthetic sample below.
          </div>
        )}
        {micNotice && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {micNotice}
          </div>
        )}

        <Textarea
          aria-label="Dictation transcript"
          rows={4}
          placeholder="Example: Paracetamol 500 mg twice daily after food for 3 days."
          value={transcript}
          onChange={(e) => setTranscript(e.target.value)}
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {SAMPLE_VOICE_RX_TRANSCRIPTS.map((sample) => (
              <button
                key={sample.id}
                type="button"
                onClick={() => {
                  setTranscript(sample.text);
                  setSpeechLang(sample.language);
                  setLines([]);
                  setDoctorAttested(false);
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:border-[#12D9FF] hover:text-[#020B2D] cursor-pointer"
              >
                {sample.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              onClick={() => {
                setTranscript('');
                setLines([]);
                setGlobalWarnings([]);
                setDoctorAttested(false);
              }}
            >
              Clear
            </Button>
            <Button
              size="sm"
              leftIcon={<Sparkles className="h-4 w-4" />}
              onClick={handleParse}
            >
              Parse Safe Draft
            </Button>
          </div>
        </div>
      </div>

      {/* Parsed Draft Lines & Mandatory Doctor Review */}
      {lines.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#020B2D]">
                2. Mandatory Line-by-Line Clinician Review ({lines.filter((l) => l.doctorVerified).length}/{lines.length} Verified)
              </h2>
              <p className="text-[11px] text-slate-500">
                Confidence is intentionally capped below High in research preview. Edit any field and confirm each line.
              </p>
            </div>
            <StatusChip tone="amber" label="DRAFT — NOT PRESCRIBED" />
          </div>

          {globalWarnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 space-y-1">
              {globalWarnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-3">
            {lines.map((line) => (
              <div
                key={line.id}
                className={`rounded-xl border p-4 space-y-3 transition-colors ${
                  line.doctorVerified
                    ? 'border-emerald-300 bg-emerald-50/40'
                    : 'border-slate-200 bg-slate-50/60'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] text-slate-500">
                    Heard: <span className="font-mono text-slate-700">&ldquo;{line.rawClause}&rdquo;</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusChip
                      tone={line.confidence === 'medium' ? 'blue' : 'amber'}
                      label={`Parser confidence: ${line.confidence}`}
                    />
                    <button
                      type="button"
                      onClick={() => removeLine(line.id)}
                      aria-label={`Remove ${line.medicationText}`}
                      className="rounded-lg p-1 text-slate-400 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
                  <div className="lg:col-span-2">
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
                      Medication Name
                    </label>
                    <Input
                      value={line.medicationText}
                      disabled={!canReviewAsDoctor}
                      onChange={(e) =>
                        updateLine(line.id, { medicationText: e.target.value, doctorVerified: false })
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
                      Dose
                    </label>
                    <Input
                      placeholder="e.g. 500 mg"
                      value={line.dose || ''}
                      disabled={!canReviewAsDoctor}
                      onChange={(e) =>
                        updateLine(line.id, { dose: e.target.value || null, doctorVerified: false })
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
                      Frequency
                    </label>
                    <Input
                      placeholder="e.g. BD (2x daily)"
                      value={line.frequency || ''}
                      disabled={!canReviewAsDoctor}
                      onChange={(e) =>
                        updateLine(line.id, { frequency: e.target.value || null, doctorVerified: false })
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
                      Days
                    </label>
                    <Input
                      type="number"
                      min={1}
                      max={365}
                      value={line.durationDays ?? ''}
                      disabled={!canReviewAsDoctor}
                      onChange={(e) =>
                        updateLine(line.id, {
                          durationDays: e.target.value ? Number(e.target.value) : null,
                          doctorVerified: false,
                        })
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
                      Timing / Route
                    </label>
                    <Input
                      placeholder="After food"
                      value={line.timingInstruction || ''}
                      disabled={!canReviewAsDoctor}
                      onChange={(e) =>
                        updateLine(line.id, {
                          timingInstruction: e.target.value || null,
                          doctorVerified: false,
                        })
                      }
                    />
                  </div>
                </div>

                {line.safetyFlags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {line.safetyFlags.map((flag, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-100/70 px-2 py-0.5 text-[11px] font-medium text-amber-900"
                      >
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        {flag}
                      </span>
                    ))}
                  </div>
                )}

                <label
                  className={`inline-flex items-center gap-2 text-xs font-semibold ${
                    canReviewAsDoctor ? 'text-[#020B2D] cursor-pointer' : 'text-slate-400 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={line.doctorVerified}
                    disabled={!canReviewAsDoctor}
                    onChange={(e) => updateLine(line.id, { doctorVerified: e.target.checked })}
                    className="rounded border-slate-300"
                  />
                  {line.doctorVerified ? (
                    <span className="inline-flex items-center gap-1 text-emerald-700">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Verified by clinician
                    </span>
                  ) : (
                    <span>Mark this line as verified by clinician</span>
                  )}
                </label>
              </div>
            ))}
          </div>

          {/* Mandatory Doctor Attestation Gate */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
            {!canReviewAsDoctor && (
              <div className="text-xs font-semibold text-amber-800">
                Only authorized clinicians (Doctor / Resident / Admin) can verify and copy reviewed Voice-to-Rx drafts.
              </div>
            )}

            <label
              className={`flex items-start gap-2.5 text-xs ${
                canReviewAsDoctor && allVerified
                  ? 'text-[#020B2D] cursor-pointer'
                  : 'text-slate-400 cursor-not-allowed'
              }`}
            >
              <input
                type="checkbox"
                checked={doctorAttested}
                disabled={!canReviewAsDoctor || !allVerified}
                onChange={(e) => setDoctorAttested(e.target.checked)}
                className="mt-0.5 rounded border-slate-300"
              />
              <span>
                I have independently verified drug names, doses, frequencies, durations, patient allergies, and interactions. I understand this preview does <strong>not</strong> create or sign a prescription.
              </span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500">
                Does NOT save to patient chart or send to Pharmacy. Copy manually to Encounter Workspace to sign.
              </span>
              <Button
                size="sm"
                variant="primary"
                disabled={!canCopy}
                leftIcon={<ClipboardCopy className="h-4 w-4" />}
                onClick={handleCopyReviewed}
              >
                Copy Reviewed Draft
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
