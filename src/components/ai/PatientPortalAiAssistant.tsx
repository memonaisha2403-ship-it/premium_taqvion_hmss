import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Globe,
  Mic,
  MicOff,
  PhoneCall,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { aiClient, type AiHealthStatus, type AiLanguage, type AiResponseKind } from '../../api/aiClient';
import { useAuthStore } from '../../store/useAuthStore';
import { Button, StatusChip } from '../ui';

const LANGUAGE_OPTIONS: Array<{ value: AiLanguage; speechLang: string; label: string }> = [
  { value: 'en', speechLang: 'en-IN', label: 'English (en-IN)' },
  { value: 'hi', speechLang: 'hi-IN', label: 'हिन्दी (hi-IN)' },
  { value: 'gu', speechLang: 'gu-IN', label: 'ગુજરાતી (gu-IN)' },
];

const QUICK_PROMPTS: Record<AiLanguage, string[]> = {
  en: [
    'How do I download my lab report?',
    'How do I book an appointment?',
    'How do I join my video teleconsultation?',
    'Where can I view my signed prescriptions?',
    'How do I check my invoices and pending balance?',
  ],
  hi: [
    'मैं अपनी लैब रिपोर्ट कहाँ से डाउनलोड कर सकता हूँ?',
    'अपॉइंटमेंट कैसे बुक करें?',
    'वीडियो टेलीकंसल्टेशन में कैसे जुड़ें?',
    'मेरा प्रिस्क्रिप्शन कहाँ दिखेगा?',
  ],
  gu: [
    'મારો lab report ક્યાંથી download કરી શકું?',
    'એપોઇન્ટમેન્ટ કેવી રીતે બુક કરવી?',
    'વિડિયો ટેલિમેડિસિનમાં કેવી રીતે જોડાવું?',
    'મારા બિલ અને ઇન્વોઇસ ક્યાં જોવા?',
  ],
};

function getTtsSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

function getSpeechLang(lang: AiLanguage): string {
  return LANGUAGE_OPTIONS.find((l) => l.value === lang)?.speechLang || 'en-IN';
}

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

interface PatientChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  isDemoFallback?: boolean;
  responseKind?: AiResponseKind;
  model?: string;
  createdAt: string;
}

interface PatientHealthState {
  status: AiHealthStatus;
  configured: boolean;
  isDemoFallback: boolean;
  reason: string;
}

function statusTone(status?: AiHealthStatus): 'green' | 'amber' | 'red' {
  if (status === 'AI CONNECTED') return 'green';
  if (status === 'DEMO MODE') return 'amber';
  return 'red';
}

export function PatientPortalAiAssistant() {
  const session = useAuthStore((s) => s.session);

  const [open, setOpen] = useState(false);
  const [health, setHealth] = useState<PatientHealthState | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [useDemoMode, setUseDemoMode] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [messages, setMessages] = useState<PatientChatMessage[]>([]);
  const [isListening, setIsListening] = useState(false);
  const [micNotice, setMicNotice] = useState('');
  const [language, setLanguage] = useState<AiLanguage>('en');
  const [voiceRepliesEnabled, setVoiceRepliesEnabled] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [ttsNotice, setTtsNotice] = useState('');
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const ttsSupported = getTtsSupported();

  const loadHealth = useCallback(async () => {
    if (!session) return;
    setCheckingHealth(true);
    try {
      const res = await aiClient.patientHealth();
      setHealth({
        status: res.status,
        configured: res.configured,
        isDemoFallback: res.isDemoFallback,
        reason: res.reason,
      });
      if (res.status === 'DEMO MODE') {
        setUseDemoMode(true);
      } else if (res.status === 'AI CONNECTED') {
        setUseDemoMode(false);
      }
    } catch (err) {
      setHealth({
        status: 'AI UNAVAILABLE',
        configured: false,
        isDemoFallback: false,
        reason: err instanceof Error ? err.message : 'Unable to reach Patient AI Assistant.',
      });
    } finally {
      setCheckingHealth(false);
    }
  }, [session]);

  useEffect(() => {
    if (open && session && !health) {
      void loadHealth();
    }
  }, [open, session, health, loadHealth]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const stopSpeaking = useCallback(() => {
    if (getTtsSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore speech cancel errors
      }
    }
    setSpeakingMessageId(null);
  }, []);

  const speakText = useCallback(
    (messageId: string, rawText: string, langOverride?: AiLanguage) => {
      if (!getTtsSupported()) {
        setTtsNotice('Voice playback (Text-to-Speech) is not supported in this browser.');
        return;
      }
      stopSpeaking();
      const targetLang = getSpeechLang(langOverride ?? language);
      const cleanText = rawText.replace(/^\[[^\]]+\]\s*/g, '').replace(/[•→]/g, ' ').trim();
      if (!cleanText) return;
      try {
        const utterance = new SpeechSynthesisUtterance(cleanText);
        utterance.lang = targetLang;
        const voices = window.speechSynthesis.getVoices?.() || [];
        const langPrefix = targetLang.split('-')[0].toLowerCase();
        const matchingVoice = voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
        if (matchingVoice) {
          utterance.voice = matchingVoice;
          setTtsNotice('');
        } else if (langPrefix === 'gu' || langPrefix === 'hi') {
          setTtsNotice(
            `No ${langPrefix === 'gu' ? 'Gujarati' : 'Hindi'} voice is installed on this browser/OS. Playback uses the system default voice.`
          );
        } else {
          setTtsNotice('');
        }
        utterance.onend = () => setSpeakingMessageId(null);
        utterance.onerror = () => {
          setSpeakingMessageId(null);
          setTtsNotice('Voice playback failed in this browser.');
        };
        setSpeakingMessageId(messageId);
        window.speechSynthesis.speak(utterance);
      } catch {
        setSpeakingMessageId(null);
        setTtsNotice('Voice playback is unavailable in this browser.');
      }
    },
    [language, stopSpeaking]
  );

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore teardown errors
      }
      stopSpeaking();
    };
  }, [stopSpeaking]);

  if (!session) return null;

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
      rec.lang = getSpeechLang(language);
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
        const errCode = ev.error || 'permission denied';
        setMicNotice(
          errCode === 'not-allowed' || errCode === 'permission-denied'
            ? 'Microphone permission denied. Allow mic access in browser settings or type your message.'
            : `Voice input stopped (${errCode}). You can edit or type your message below.`
        );
        setIsListening(false);
      };
      rec.onend = () => setIsListening(false);
      recognitionRef.current = rec;
      setMicNotice(
        language === 'gu'
          ? 'Listening in Gujarati (gu-IN). Accuracy depends on browser/OS speech support. Edit text before sending.'
          : language === 'hi'
            ? 'Listening in Hindi (hi-IN). Edit text before sending.'
            : 'Listening in English (en-IN). Edit text before sending.'
      );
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

    setMessages((prev) => [
      ...prev,
      {
        id: `pu-${Date.now()}`,
        role: 'user',
        text,
        createdAt: new Date().toISOString(),
      },
    ]);
    setSending(true);

    try {
      const res = await aiClient.patientChat({
        message: text,
        language,
        mode: useDemoMode ? 'demo' : 'live',
      });
      const replyId = `pa-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: replyId,
          role: 'assistant',
          text: res.reply,
          isDemoFallback: res.isDemoFallback,
          responseKind: res.responseKind,
          model: res.model,
          createdAt: res.generatedAt,
        },
      ]);
      if (voiceRepliesEnabled && ttsSupported) {
        speakText(replyId, res.reply, res.language ?? language);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Patient Portal assistant.';
      setErrorMsg(msg);
      const errStatus = (err as { healthStatus?: AiHealthStatus }).healthStatus;
      if (errStatus) {
        setHealth((prev) => (prev ? { ...prev, status: errStatus, reason: msg } : prev));
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open TAQVION AI Assistant"
          data-testid="floating-ai-button"
          className="hms-focus fixed right-5 bottom-5 z-40 inline-flex items-center gap-2 rounded-full bg-[#020B2D] px-4 py-3 text-xs font-bold text-white shadow-lg border border-[#12D9FF]/50 hover:bg-[#0b194d] cursor-pointer transition"
        >
          <Sparkles className="h-4 w-4 text-[#12D9FF]" />
          <span className="hidden sm:inline">AI Assistant</span>
        </button>
      )}

      {open && (
        <div
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col bg-white shadow-2xl border-l border-slate-200"
          role="dialog"
          aria-modal="false"
          aria-label="TAQVION AI Assistant — Patient Assistance"
          data-testid="patient-ai-drawer"
        >
          {/* Header */}
          <div className="bg-[#020B2D] px-4 py-3 text-white flex items-start justify-between gap-2">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-2 font-bold text-sm">
                <Bot className="h-4 w-4 text-[#12D9FF] shrink-0" />
                <span className="truncate">TAQVION AI Assistant</span>
              </div>
              <p className="text-[11px] text-slate-300 truncate">Patient Assistance</p>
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

          {/* Status & Controls Bar */}
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <StatusChip
                tone={statusTone(health?.status)}
                label={health?.status ?? 'CHECKING...'}
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadHealth()}
                  disabled={checkingHealth}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-[#020B2D] hover:border-[#020B2D] cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${checkingHealth ? 'animate-spin' : ''}`} />
                  Refresh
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

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                <Globe className="h-3.5 w-3.5 text-slate-500" />
                <select
                  aria-label="Assistant language"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as AiLanguage)}
                  className="hms-focus rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-[#020B2D]"
                >
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                onClick={() => {
                  if (voiceRepliesEnabled) stopSpeaking();
                  setVoiceRepliesEnabled((v) => !v);
                }}
                disabled={!ttsSupported}
                title={ttsSupported ? 'Toggle spoken voice replies' : 'Text-to-Speech unavailable in this browser'}
                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                  voiceRepliesEnabled
                    ? 'border-[#020B2D] bg-[#020B2D] text-[#12D9FF]'
                    : 'border-slate-300 bg-white text-slate-700 hover:border-[#020B2D]'
                }`}
              >
                {voiceRepliesEnabled ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
                Voice replies {voiceRepliesEnabled ? 'On' : 'Off'}
              </button>
            </div>

            {health?.reason && (
              <p className="text-[11px] text-slate-600 leading-snug">{health.reason}</p>
            )}

            <div className="flex items-center gap-1.5 text-[10px] font-medium text-slate-600">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#020B2D]" />
              <span>Shows only your own account &amp; RELEASED lab reports. Does not diagnose or prescribe. For emergencies call 108.</span>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#F5F7FA]">
            {messages.length === 0 && (
              <div className="space-y-3">
                <p className="text-xs text-slate-600">
                  How can we help with your <strong>Patient Portal</strong> today?
                </p>
                <div className="space-y-2">
                  {QUICK_PROMPTS[language].map((prompt) => (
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

            {messages.map((m) => {
              const isEmergency = m.responseKind === 'emergency_redirect';
              return (
                <div
                  key={m.id}
                  className={`rounded-xl px-3 py-2.5 text-xs whitespace-pre-wrap leading-relaxed ${
                    m.role === 'user'
                      ? 'ml-8 bg-[#020B2D] text-white'
                      : isEmergency
                        ? 'mr-4 bg-red-50 border-2 border-red-400 text-red-950'
                        : m.isDemoFallback
                          ? 'mr-4 bg-white border border-slate-200 text-[#020B2D]'
                          : 'mr-4 bg-white border border-emerald-200 text-[#020B2D]'
                  }`}
                >
                  {m.role === 'assistant' && (
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-bold">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isEmergency ? (
                          <span className="inline-flex items-center gap-1 rounded bg-red-600 px-1.5 py-0.5 text-white">
                            <PhoneCall className="h-2.5 w-2.5" />
                            Emergency — Call 108
                          </span>
                        ) : (
                          <span className="rounded bg-[#020B2D]/10 px-1.5 py-0.5 text-[#020B2D]">
                            Patient Portal Guidance
                          </span>
                        )}
                        {m.isDemoFallback && !isEmergency && (
                          <span className="rounded bg-amber-100 border border-amber-300 px-1.5 py-0.5 text-amber-900">
                            Demo Mode
                          </span>
                        )}
                      </div>
                      {ttsSupported && (
                        <button
                          type="button"
                          onClick={() =>
                            speakingMessageId === m.id
                              ? stopSpeaking()
                              : speakText(m.id, m.text)
                          }
                          aria-label={speakingMessageId === m.id ? 'Stop speaking' : 'Speak reply'}
                          className="inline-flex items-center gap-0.5 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:border-[#020B2D] cursor-pointer"
                        >
                          {speakingMessageId === m.id ? (
                            <>
                              <Square className="h-2.5 w-2.5" />
                              Stop
                            </>
                          ) : (
                            <>
                              <Volume2 className="h-2.5 w-2.5" />
                              Speak
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                  {m.text}
                </div>
              );
            })}

            {sending && (
              <div className="mr-4 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-500">
                Checking your portal information…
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
                    Switch to Demo Mode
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
            {ttsNotice && (
              <div className="rounded bg-slate-100 border border-slate-300 px-2 py-1 text-[11px] text-slate-700">
                {ttsNotice}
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
                placeholder="Ask about appointments, reports, or bills…"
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
