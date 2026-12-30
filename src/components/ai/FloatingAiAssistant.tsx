import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  Bot,
  Mic,
  MicOff,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import {
  aiClient,
  type AiHealthResponse,
  type AiPanelContext,
} from '../../api/aiClient';
import { useAuthStore } from '../../store/useAuthStore';
import { Button, StatusChip } from '../ui';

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

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  isDemoFallback?: boolean;
  model?: string;
  createdAt: string;
}

const AUTHORIZED_ROLES = new Set([
  'super_admin',
  'hospital_owner',
  'hospital_admin',
  'tenant_admin',
  'doctor',
  'resident',
  'consultant',
  'physician',
  'surgeon',
  'reception',
  'receptionist',
  'front_desk',
  'opd_coordinator',
  'nurse',
  'lab_tech',
  'lab_technician',
  'pathologist',
  'lab_admin',
  'pharmacist',
  'pharmacy',
  'store_keeper',
  'inventory',
  'billing',
  'accountant',
  'billing_clerk',
  'cashier',
  'insurance',
  'owner',
  'medical_director',
  'hr',
]);

const PANEL_META: Record<
  AiPanelContext,
  { label: string; subtitle: string; prompts: string[] }
> = {
  reception: {
    label: 'Reception Workflow',
    subtitle: 'Appointments, registration & check-in guidance',
    prompts: [
      'Checklist for new OPD patient registration',
      'How to handle teleconsult slot conflicts',
      'Draft an appointment reminder message template',
    ],
  },
  doctor: {
    label: 'Clinician Drafts',
    subtitle: 'AI DRAFT documentation — clinician review required',
    prompts: [
      'Structure a SOAP draft from brief fever & cough notes',
      'Discharge summary checklist for a routine stay',
      'Follow-up counselling points checklist for hypertension',
    ],
  },
  lab: {
    label: 'Laboratory Workflow',
    subtitle: 'LIS lifecycle, QC & report release checklist',
    prompts: [
      'Summarize the independent lab report release lifecycle',
      'Checklist before submitting a verified report to pathologist',
      'Handling rejected or hemolyzed sample correction workflow',
    ],
  },
  pharmacy: {
    label: 'Pharmacy & Inventory',
    subtitle: 'FEFO rotation, expiry & dispensing checklist',
    prompts: [
      'FEFO batch rotation checklist for 30-day expiry alerts',
      'Schedule H/H1 verification steps before dispensing',
      'Stock reconciliation checklist for high-value items',
    ],
  },
  billing: {
    label: 'Billing & RCM',
    subtitle: 'Invoice audit, TPA & payment workflow assistance',
    prompts: [
      'Pre-discharge billing leak audit checklist',
      'How to reconcile stale unbilled charges (>7 days)',
      'Checklist for TPA pre-authorization documentation',
    ],
  },
  owner: {
    label: 'Owner Executive KPIs',
    subtitle: 'Aggregated hospital KPIs only — ZERO PHI sent',
    prompts: [
      'Summarize billed revenue, collections, and bed occupancy',
      'Which operational metrics should we review this week?',
      'Key checks for claim rejection and lab TAT trends',
    ],
  },
  general: {
    label: 'HMS Copilot',
    subtitle: 'Role-scoped assistive workflow help',
    prompts: [
      'How should I verify active hospital context?',
      'What actions are restricted for this AI assistant?',
    ],
  },
};

function detectPanelContext(pathname: string, roleCode?: string): AiPanelContext {
  const p = pathname.toLowerCase();
  if (p.startsWith('/lis') || p.includes('/lab')) return 'lab';
  if (p.startsWith('/pharmacy') || p.startsWith('/store')) return 'pharmacy';
  if (p.startsWith('/billing') || p.startsWith('/insurance') || p.startsWith('/revenue')) return 'billing';
  if (p.startsWith('/analytics') || p.startsWith('/owner')) return 'owner';
  if (p.startsWith('/emr') || p.startsWith('/ipd') || p.startsWith('/icu') || p.startsWith('/ot')) return 'doctor';
  if (p.startsWith('/opd') || p.startsWith('/patients') || p.startsWith('/telemedicine')) {
    const r = (roleCode || '').toLowerCase();
    if (r.includes('doc') || r.includes('resident') || r.includes('surgeon')) return 'doctor';
    return 'reception';
  }
  const r = (roleCode || '').toLowerCase();
  if (r.includes('lab') || r.includes('path')) return 'lab';
  if (r.includes('pharm') || r.includes('store')) return 'pharmacy';
  if (r.includes('bill') || r.includes('account') || r.includes('cashier')) return 'billing';
  if (r.includes('owner') || r.includes('admin')) return 'owner';
  if (r.includes('doc') || r.includes('resident') || r.includes('surgeon')) return 'doctor';
  if (r.includes('recep') || r.includes('front')) return 'reception';
  return 'general';
}

function statusTone(status?: AiHealthResponse['status']): 'green' | 'amber' | 'red' {
  if (status === 'AI CONNECTED') return 'green';
  if (status === 'DEMO MODE') return 'amber';
  return 'red';
}

export function FloatingAiAssistant() {
  const location = useLocation();
  const session = useAuthStore((s) => s.session);
  const roleCode = session?.activeRoleCode?.toLowerCase() || '';

  const isVisible = useMemo(() => {
    if (!session) return false;
    if (roleCode === 'patient_portal') return false;
    if (location.pathname.startsWith('/portal')) return false;
    return AUTHORIZED_ROLES.has(roleCode);
  }, [session, roleCode, location.pathname]);

  const panelContext = useMemo(
    () => detectPanelContext(location.pathname, roleCode),
    [location.pathname, roleCode]
  );

  const [open, setOpen] = useState(false);
  const [health, setHealth] = useState<AiHealthResponse | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [useDemoMode, setUseDemoMode] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isListening, setIsListening] = useState(false);
  const [micNotice, setMicNotice] = useState('');
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const speechSupported = Boolean(getSpeechRecognitionCtor());

  const loadHealth = useCallback(
    async (verify = false) => {
      if (!session) return;
      setCheckingHealth(true);
      try {
        const res = await aiClient.checkHealth({
          hospitalId: session.hospitalId,
          verify,
        });
        setHealth(res);
        if (res.status === 'DEMO MODE') {
          setUseDemoMode(true);
        } else if (res.status === 'AI CONNECTED') {
          setUseDemoMode(false);
        }
      } catch (err) {
        setHealth({
          ok: false,
          status: 'AI UNAVAILABLE',
          provider: 'Server AI Endpoint',
          model: 'unavailable',
          configured: false,
          connected: false,
          isDemoFallback: false,
          verifiedAt: null,
          reason: err instanceof Error ? err.message : 'Unable to reach AI health endpoint.',
        });
      } finally {
        setCheckingHealth(false);
      }
    },
    [session]
  );

  useEffect(() => {
    if (open && isVisible && !health) {
      void loadHealth(false);
    }
  }, [open, isVisible, health, loadHealth]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore teardown stop errors
      }
    };
  }, []);

  if (!isVisible || !session) return null;

  const meta = PANEL_META[panelContext];

  const handleToggleVoice = () => {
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
      setMicNotice('Voice input is not supported in this browser. Type your message instead.');
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = 'en-IN';
      rec.continuous = false;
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
          setInput((prev) => `${prev.trim()} ${added.trim()}`.trim());
        }
      };
      rec.onerror = (ev) => {
        setMicNotice(`Voice input stopped (${ev.error || 'permission denied'}).`);
        setIsListening(false);
      };
      rec.onend = () => setIsListening(false);
      recognitionRef.current = rec;
      setMicNotice('');
      rec.start();
      setIsListening(true);
    } catch {
      setMicNotice('Could not start microphone. Check browser permissions.');
      setIsListening(false);
    }
  };

  const handleSend = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;
    setErrorMsg('');
    if (!textOverride) setInput('');

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const res = await aiClient.chat({
        hospitalId: session.hospitalId,
        panelContext,
        message: text,
        mode: useDemoMode ? 'demo' : 'live',
        history: messages.slice(-6).map((m) => ({ role: m.role, text: m.text })),
      });
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: res.reply,
          isDemoFallback: res.isDemoFallback,
          model: res.model,
          createdAt: res.generatedAt,
        },
      ]);
      if (!res.isDemoFallback && res.status === 'AI CONNECTED') {
        setHealth((prev) =>
          prev
            ? { ...prev, status: 'AI CONNECTED', connected: true, configured: true, isDemoFallback: false, verifiedAt: res.generatedAt }
            : prev
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach server AI assistant.';
      setErrorMsg(msg);
      const errStatus = (err as { healthStatus?: AiHealthResponse['status'] }).healthStatus;
      if (errStatus) {
        setHealth((prev) =>
          prev ? { ...prev, status: errStatus, connected: false, reason: msg } : prev
        );
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {/* Right-side floating AI Assistant launcher */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open TAQVION Assistive AI Assistant"
          data-testid="floating-ai-button"
          className="hms-focus fixed right-5 bottom-5 z-40 inline-flex items-center gap-2 rounded-full bg-[#020B2D] px-4 py-3 text-xs font-bold text-white shadow-lg border border-[#12D9FF]/50 hover:bg-[#0b194d] cursor-pointer transition"
        >
          <Sparkles className="h-4 w-4 text-[#12D9FF]" />
          <span className="hidden sm:inline">AI Assistant</span>
        </button>
      )}

      {/* Slide-over drawer */}
      {open && (
        <div
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col bg-white shadow-2xl border-l border-slate-200"
          role="dialog"
          aria-modal="false"
          aria-label="TAQVION Assistive AI Assistant"
          data-testid="floating-ai-drawer"
        >
          {/* Header */}
          <div className="bg-[#020B2D] px-4 py-3 text-white flex items-start justify-between gap-2">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 font-bold text-sm">
                <Bot className="h-4 w-4 text-[#12D9FF] shrink-0" />
                <span className="truncate">TAQVION AI · {meta.label}</span>
              </div>
              <p className="text-[11px] text-slate-300 truncate">{meta.subtitle}</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close AI Assistant"
              className="rounded-lg p-1 text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Health & Safety Bar */}
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <StatusChip
                tone={statusTone(health?.status)}
                label={health?.status ?? 'CHECKING...'}
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadHealth(true)}
                  disabled={checkingHealth}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-[#020B2D] hover:border-[#020B2D] cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${checkingHealth ? 'animate-spin' : ''}`} />
                  Verify
                </button>
                <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useDemoMode}
                    onChange={(e) => setUseDemoMode(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Demo Mode
                </label>
              </div>
            </div>
            {health?.reason && (
              <p className="text-[11px] text-slate-600 leading-snug">{health.reason}</p>
            )}
            <div className="flex items-center gap-1.5 text-[10px] font-semibold text-amber-800">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span>AI DRAFT ONLY — Never diagnoses, prescribes, places orders, or releases lab reports.</span>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#F8FAFC]">
            {messages.length === 0 && (
              <div className="space-y-3">
                <p className="text-xs text-slate-600">
                  Quick prompts for <strong>{meta.label}</strong>:
                </p>
                <div className="space-y-2">
                  {meta.prompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void handleSend(prompt)}
                      className="w-full text-left rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-[#020B2D] hover:border-[#12D9FF] cursor-pointer transition"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`rounded-xl px-3 py-2.5 text-xs whitespace-pre-wrap leading-relaxed ${
                  m.role === 'user'
                    ? 'ml-8 bg-[#020B2D] text-white'
                    : m.isDemoFallback
                      ? 'mr-4 bg-amber-50 border border-amber-300 text-amber-950'
                      : 'mr-4 bg-white border border-slate-200 text-[#020B2D]'
                }`}
              >
                {m.role === 'assistant' && (
                  <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-bold">
                    <span className={m.isDemoFallback ? 'text-amber-800' : 'text-emerald-700'}>
                      {m.isDemoFallback ? 'DEMO MODE · AI DRAFT' : 'AI DRAFT · GEMINI'}
                    </span>
                    {m.model && <span className="font-mono text-slate-500">{m.model}</span>}
                  </div>
                )}
                {m.text}
              </div>
            ))}

            {sending && (
              <div className="mr-4 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-500">
                Drafting response…
              </div>
            )}

            {errorMsg && (
              <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-900 space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-red-700" />
                  <span>{errorMsg}</span>
                </div>
                {!useDemoMode && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setUseDemoMode(true)}
                  >
                    Switch to Explicit Demo Mode
                  </Button>
                )}
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Input composer */}
          <div className="border-t border-slate-200 bg-white p-3 space-y-2">
            {micNotice && (
              <div className="rounded bg-amber-50 border border-amber-200 px-2 py-1 text-[11px] text-amber-900">
                {micNotice}
              </div>
            )}
            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={`Ask ${meta.label} assistant…`}
                className="hms-focus flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#020B2D]"
              />
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={handleToggleVoice}
                  title={speechSupported ? 'Voice input' : 'Voice input unavailable in browser'}
                  aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border cursor-pointer ${
                    isListening
                      ? 'border-red-500 bg-red-600 text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:border-[#020B2D]'
                  }`}
                >
                  {isListening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  disabled={sending || !input.trim()}
                  onClick={() => void handleSend()}
                  aria-label="Send message"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#020B2D] text-[#12D9FF] hover:bg-[#0b194d] disabled:opacity-40 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
