import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Bot,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  FileText,
  Mic,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { api, getDb } from '../../api';
import { aiClient, type AiChatResponse, type AiHealthResponse } from '../../api/aiClient';
import { filterTenantRecords } from '../../api/guard';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { AiFeatureKey, AiInteractionLog } from '../../types/step9';
import { formatISTDateTime } from '../../utils/format';
import { Button, ErrorState, Input, Select, StatusChip, Textarea } from '../../components/ui';
import { VoiceToRxPreviewPanel } from '../../components/ai/VoiceToRxPreviewPanel';

type AiTab = 'visit_note_draft' | 'voice_rx_preview' | 'chart_summary' | 'billing_anomaly' | 'no_show_risk' | 'owner_kpi_qa' | 'logs';

const FEATURE_LABELS: Record<AiFeatureKey, string> = {
  visit_note_draft: '1. Visit Note Draft (Dictation -> SOAP)',
  chart_summary: '2. Patient Chart Summary w/ Source Links',
  billing_anomaly: '3. Billing Anomaly & Revenue Leak Hints',
  no_show_risk: '4. OPD Appointment No-Show Risk Score',
  owner_kpi_qa: '5. Owner KPI Q&A (Zero PHI Sent)',
};

export function AiAssistantPage() {
  const navigate = useNavigate();
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [tab, setTab] = useState<AiTab>('visit_note_draft');
  const [tick, setTick] = useState(0);
  const [latestOutput, setLatestOutput] = useState<AiInteractionLog | null>(null);
  const [aiHealth, setAiHealth] = useState<AiHealthResponse | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [liveDraftResult, setLiveDraftResult] = useState<AiChatResponse | null>(null);
  const [liveDraftError, setLiveDraftError] = useState('');
  const [runningLiveDraft, setRunningLiveDraft] = useState(false);

  // Inputs
  const [encounterId, setEncounterId] = useState('');
  const [dictation, setDictation] = useState('Patient presents with 3 days fever and dry cough. BP 118/76, SpO2 98%, chest clear. Advised hydration and review after blood work.');
  const [patientId, setPatientId] = useState('');
  const [appointmentId, setAppointmentId] = useState('');
  const [ownerQuestion, setOwnerQuestion] = useState('How are total revenue, collections, bed occupancy, and lab TAT trending?');

  const verifyBackendAiHealth = useCallback(
    async (verify: boolean) => {
      if (!session) return;
      setCheckingHealth(true);
      try {
        const res = await aiClient.checkHealth({ hospitalId: session.hospitalId, verify });
        setAiHealth(res);
        if (verify) {
          pushToast({
            variant: res.status === 'AI CONNECTED' ? 'success' : res.status === 'DEMO MODE' ? 'warning' : 'error',
            title: res.status,
            message: res.reason,
          });
        }
      } catch (err) {
        setAiHealth({
          ok: false,
          status: 'AI UNAVAILABLE',
          provider: 'Server AI Endpoint',
          model: 'unavailable',
          configured: false,
          connected: false,
          isDemoFallback: false,
          verifiedAt: null,
          reason: err instanceof Error ? err.message : 'Unable to reach /api/v1/ai/health.',
        });
      } finally {
        setCheckingHealth(false);
      }
    },
    [session, pushToast]
  );

  useEffect(() => {
    void verifyBackendAiHealth(false);
  }, [verifyBackendAiHealth]);

  const data = useMemo(() => {
    void tick;
    if (!session) return { error: 'Not signed in' };
    try {
      const config = api.ai.getConfig(session);
      const logs = api.ai.listLogs(session);
      const providerInfo = api.ai.getProviderInfo();
      const db = getDb();
      const encounters = filterTenantRecords(session, db.encounters).filter((e) => e.status !== 'signed');
      const patients = filterTenantRecords(session, db.patients).filter((p) => !p.mergedIntoPatientId);
      const appointments = filterTenantRecords(session, db.appointments).filter((a) => a.status === 'booked' || a.status === 'arrived');
      return { config, logs, providerInfo, encounters, patients, appointments, error: null };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Unable to open AI Assistant' };
    }
  }, [session, tick]);

  const refresh = () => setTick((t) => t + 1);

  if (!session) return null;
  if (data.error || !data.config) {
    return <ErrorState title="AI Assistant Unavailable" message={data.error ?? 'Unknown error'} />;
  }

  const { config, logs, providerInfo, encounters = [], patients = [], appointments = [] } = data;
  const activeEncId = encounterId || encounters[0]?.id || '';
  const activePatId = patientId || patients[0]?.id || '';
  const activeAptId = appointmentId || appointments[0]?.id || '';

  const handleToggleFeature = (feature: AiFeatureKey) => {
    try {
      const next = !config.features[feature];
      api.ai.setFeatureToggle(session, feature, next);
      void aiClient
        .setFeatureToggle({ hospitalId: session.hospitalId, feature, enabled: next })
        .catch(() => {
          // Keep local workbench responsive when server sync is unavailable offline
        });
      pushToast({ variant: 'info', title: `${feature.replace(/_/g, ' ')} ${next ? 'enabled' : 'disabled'}` });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Toggle denied', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleGenerateVisitNote = () => {
    if (!activeEncId) {
      pushToast({ variant: 'warning', title: 'No draft encounter available in branch' });
      return;
    }
    try {
      const res = api.ai.generateVisitNoteDraft(session, {
        encounterId: activeEncId,
        dictationText: dictation,
        applyToEncounter: true,
      });
      setLatestOutput(res.log);
      pushToast({
        variant: 'info',
        title: 'AI DRAFT applied to Encounter',
        message: 'Clinician must review, edit, and sign before locking.',
      });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Draft failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleChartSummary = () => {
    if (!activePatId) return;
    try {
      const log = api.ai.generateChartSummary(session, activePatId);
      setLatestOutput(log);
      pushToast({ variant: 'success', title: 'AI Chart Summary generated' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Chart summary blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleBillingAnomaly = () => {
    try {
      const log = api.ai.analyzeBillingAnomalies(session);
      setLatestOutput(log);
      pushToast({ variant: 'success', title: 'Billing anomaly scan complete' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Scan blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleNoShowRisk = () => {
    if (!activeAptId) return;
    try {
      const res = api.ai.scoreNoShowRisk(session, activeAptId);
      setLatestOutput(res.log);
      pushToast({ variant: 'success', title: `No-show risk: ${res.scorePercent}% (${res.riskBand})` });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Risk scoring blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleOwnerQa = () => {
    try {
      const log = api.ai.answerOwnerKpiQuestion(session, ownerQuestion, 30);
      setLatestOutput(log);
      pushToast({ variant: 'success', title: 'Owner KPI Q&A generated (Zero PHI)' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'KPI Q&A blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleReviewLog = (logId: string, action: 'reviewed_noted' | 'discarded') => {
    try {
      const updated = api.ai.reviewLog(session, logId, action);
      if (latestOutput?.id === logId) setLatestOutput(updated);
      pushToast({ variant: 'info', title: `Log marked "${action}"` });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Review failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const runServerGeminiDraft = async (
    feature: 'visit_note_draft' | 'owner_kpi_qa',
    prompt: string,
    mode: 'live' | 'demo' = 'live'
  ) => {
    setRunningLiveDraft(true);
    setLiveDraftError('');
    try {
      const res = await aiClient.generateDraft({
        hospitalId: session.hospitalId,
        feature,
        prompt,
        mode,
      });
      setLiveDraftResult(res);
      if (!res.isDemoFallback) {
        setAiHealth((prev) =>
          prev
            ? { ...prev, status: 'AI CONNECTED', connected: true, configured: true, isDemoFallback: false, verifiedAt: res.generatedAt }
            : prev
        );
      }
      pushToast({
        variant: res.isDemoFallback ? 'warning' : 'success',
        title: res.isDemoFallback ? 'Explicit Demo Draft Generated' : 'Gemini AI Draft Generated',
        message: 'AI DRAFT only — review carefully before clinical or operational use.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Server AI draft failed.';
      setLiveDraftError(msg);
      const errStatus = (err as { healthStatus?: AiHealthResponse['status'] }).healthStatus;
      if (errStatus) {
        setAiHealth((prev) => (prev ? { ...prev, status: errStatus, connected: false, reason: msg } : prev));
      }
      pushToast({ variant: 'error', title: 'Live AI Draft Unavailable', message: msg });
    } finally {
      setRunningLiveDraft(false);
    }
  };

  const healthTone: 'green' | 'amber' | 'red' =
    aiHealth?.status === 'AI CONNECTED'
      ? 'green'
      : aiHealth?.status === 'DEMO MODE'
        ? 'amber'
        : 'red';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Bot className="h-5 w-5" />
            TAQVION Assistive AI Workbench
          </h1>
          <p className="text-xs text-slate-600">
            Assistive drafts only — AI never diagnoses, prescribes, orders, or releases lab results. Every output is labelled AI DRAFT and logged.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip
            tone={healthTone}
            label={`${aiHealth?.status ?? 'CHECKING...'} · ${aiHealth?.model ?? providerInfo.modelId}`}
          />
          <Button
            size="sm"
            variant="outline"
            isLoading={checkingHealth}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void verifyBackendAiHealth(true)}
          >
            Verify AI Connection
          </Button>
        </div>
      </div>

      {/* Live Backend AI Provider Health Banner */}
      <div
        className={`rounded-xl border p-4 text-xs flex items-start gap-3 ${
          aiHealth?.status === 'AI CONNECTED'
            ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
            : aiHealth?.status === 'AI UNAVAILABLE'
              ? 'border-red-300 bg-red-50 text-red-950'
              : 'border-amber-300 bg-amber-50 text-amber-950'
        }`}
      >
        {aiHealth?.status === 'AI CONNECTED' ? (
          <CheckCircle2 className="h-5 w-5 text-emerald-700 shrink-0 mt-0.5" />
        ) : (
          <AlertTriangle
            className={`h-5 w-5 shrink-0 mt-0.5 ${
              aiHealth?.status === 'AI UNAVAILABLE' ? 'text-red-700' : 'text-amber-700'
            }`}
          />
        )}
        <div className="space-y-1">
          <div className="font-bold">
            Provider Status: {aiHealth?.status ?? 'CHECKING'} — {aiHealth?.provider ?? providerInfo.providerLabel}
          </div>
          <p>
            {aiHealth?.reason ??
              'Checking authenticated backend AI endpoint (/api/v1/ai/health)...'}{' '}
            {aiHealth?.verifiedAt && (
              <span className="font-mono text-[11px]">
                (Last checked: {formatISTDateTime(aiHealth.verifiedAt)})
              </span>
            )}
          </p>
          <p className="text-[11px] opacity-90">
            Zero LLM keys exist in browser bundles. Local deterministic <code className="font-mono">MockAssistiveAiProvider</code> remains available strictly as an explicit DEMO MODE fallback and is never presented as live Gemini AI. Unedited AI visit drafts are blocked from clinical signature until edited by a clinician.
          </p>
        </div>
      </div>

      {liveDraftError && (
        <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900 flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong>Server AI Unavailable:</strong> {liveDraftError}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void runServerGeminiDraft(
                tab === 'owner_kpi_qa' ? 'owner_kpi_qa' : 'visit_note_draft',
                tab === 'owner_kpi_qa' ? ownerQuestion : dictation,
                'demo'
              )
            }
          >
            Run Explicit Demo Fallback
          </Button>
        </div>
      )}

      {liveDraftResult && (
        <div
          className={`rounded-xl border-2 p-4 space-y-2 ${
            liveDraftResult.isDemoFallback
              ? 'border-amber-400 bg-amber-50/60'
              : 'border-emerald-500 bg-emerald-50/50'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <StatusChip
                tone={liveDraftResult.isDemoFallback ? 'amber' : 'green'}
                label={liveDraftResult.isDemoFallback ? 'DEMO MODE · AI DRAFT' : 'GEMINI LIVE · AI DRAFT'}
              />
              <span className="font-mono text-xs text-slate-600">{liveDraftResult.model}</span>
            </div>
            <Button size="sm" variant="outline" onClick={() => setLiveDraftResult(null)}>
              Dismiss
            </Button>
          </div>
          <pre className="whitespace-pre-wrap rounded-lg bg-white border border-slate-200 p-3 text-xs text-[#020B2D] font-sans">
            {liveDraftResult.reply}
          </pre>
        </div>
      )}

      {/* Tenant-Level Feature Switches */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" /> Tenant AI Feature Switches
          </h2>
          {!can('ai_assistant.approve') && (
            <span className="text-[11px] text-slate-500">View only — Admin/Owner approval permission required to toggle</span>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {(Object.keys(FEATURE_LABELS) as AiFeatureKey[]).map((key) => {
            const on = config.features[key];
            return (
              <button
                key={key}
                type="button"
                disabled={!can('ai_assistant.approve')}
                onClick={() => handleToggleFeature(key)}
                className={`rounded-lg border p-2.5 text-left text-xs transition-colors ${
                  on ? 'border-emerald-300 bg-emerald-50/70 text-[#020B2D]' : 'border-slate-200 bg-slate-50 text-slate-500'
                } ${can('ai_assistant.approve') ? 'cursor-pointer hover:border-[#020B2D]' : 'opacity-80 cursor-not-allowed'}`}
              >
                <div className="flex items-center justify-between gap-1 font-bold">
                  <span>{on ? 'ENABLED' : 'OFF'}</span>
                  <span className={`h-2.5 w-2.5 rounded-full ${on ? 'bg-emerald-600' : 'bg-slate-400'}`} />
                </div>
                <div className="mt-1 font-medium leading-snug">{FEATURE_LABELS[key]}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Interactive Tabs */}
      <div className="flex flex-wrap gap-1.5 rounded-lg bg-slate-200/70 p-1 w-fit">
        {(
          [
            ['visit_note_draft', 'Visit Note Draft', FileText],
            ['voice_rx_preview', 'Voice-to-Rx (Preview)', Mic],
            ['chart_summary', 'Chart Summary', Sparkles],
            ['billing_anomaly', 'Billing Anomaly', Receipt],
            ['no_show_risk', 'No-Show Risk', CalendarClock],
            ['owner_kpi_qa', 'Owner Q&A (Zero PHI)', TrendingUp],
            ['logs', `AI Audit Log (${logs.length})`, ShieldCheck],
          ] as [AiTab, string, typeof Bot][]
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              tab === id ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* Workspace Panels */}
      {tab === 'visit_note_draft' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h2 className="text-sm font-bold text-[#020B2D]">1. Visit Note Draft from Clinician Dictation</h2>
          {can('clinical_notes.update') ? (
            <>
              <Select
                label="Target Draft OPD Encounter"
                value={activeEncId}
                onChange={(e) => setEncounterId(e.target.value)}
                options={encounters.map((e) => ({
                  value: e.id,
                  label: `${e.patientName} (${e.patientUhid}) · ${e.visitDate} · ${e.status}`,
                }))}
              />
              <Textarea
                label="Clinician Dictation / Transcript"
                rows={3}
                value={dictation}
                onChange={(e) => setDictation(e.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" leftIcon={<Sparkles className="h-4 w-4" />} onClick={handleGenerateVisitNote}>
                  Generate &amp; Apply Demo SOAP Draft to Encounter
                </Button>
                <Button
                  variant="outline"
                  isLoading={runningLiveDraft}
                  leftIcon={<Bot className="h-4 w-4" />}
                  onClick={() => void runServerGeminiDraft('visit_note_draft', dictation, 'live')}
                >
                  Draft via Server Gemini AI (Review Only)
                </Button>
              </div>
            </>
          ) : (
            <p className="text-xs text-slate-600">Clinical note edit permission required to generate encounter drafts.</p>
          )}
        </div>
      )}

      {tab === 'voice_rx_preview' && <VoiceToRxPreviewPanel />}

      {tab === 'chart_summary' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h2 className="text-sm font-bold text-[#020B2D]">2. Patient Chart Summary with Source Links</h2>
          <Select
            label="Select Patient"
            value={activePatId}
            onChange={(e) => setPatientId(e.target.value)}
            options={patients.map((p) => ({
              value: p.id,
              label: `${p.fullName} (${p.uhid})`,
            }))}
          />
          <Button variant="primary" leftIcon={<Sparkles className="h-4 w-4" />} onClick={handleChartSummary}>
            Generate Chart Summary Draft
          </Button>
        </div>
      )}

      {tab === 'billing_anomaly' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-bold text-[#020B2D]">3. Billing Anomaly &amp; Pre-Discharge Leak Hints</h2>
          <p className="text-xs text-slate-600">
            Scans active IPD stays for unbilled bed days/MAR/consumables/orders, stale unbilled charges (&gt;7d), cancelled order charges, and high discounts without modifying invoices.
          </p>
          <Button variant="primary" leftIcon={<Receipt className="h-4 w-4" />} onClick={handleBillingAnomaly}>
            Scan Branch for Billing Anomalies
          </Button>
        </div>
      )}

      {tab === 'no_show_risk' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h2 className="text-sm font-bold text-[#020B2D]">4. OPD Appointment No-Show Risk Score</h2>
          <Select
            label="Booked / Arrived Appointment"
            value={activeAptId}
            onChange={(e) => setAppointmentId(e.target.value)}
            options={appointments.map((a) => ({
              value: a.id,
              label: `${a.appointmentDate} ${a.slotTime} · ${a.patientName} (${a.doctorName})`,
            }))}
          />
          <Button variant="primary" leftIcon={<CalendarClock className="h-4 w-4" />} onClick={handleNoShowRisk}>
            Compute No-Show Risk Score
          </Button>
        </div>
      )}

      {tab === 'owner_kpi_qa' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-[#020B2D]">5. Owner KPI Q&amp;A (Aggregated Metrics Only)</h2>
            <StatusChip tone="green" label="ZERO PHI SENT" />
          </div>
          <Input
            label="Ask an executive question across Revenue, Bed Occupancy, Lab TAT, Claims, Satisfaction, Attendance"
            value={ownerQuestion}
            onChange={(e) => setOwnerQuestion(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" leftIcon={<TrendingUp className="h-4 w-4" />} onClick={handleOwnerQa}>
              Answer Over KPIs (Local Demo)
            </Button>
            <Button
              variant="outline"
              isLoading={runningLiveDraft}
              leftIcon={<Bot className="h-4 w-4" />}
              onClick={() => void runServerGeminiDraft('owner_kpi_qa', ownerQuestion, 'live')}
            >
              Ask Server Gemini AI (Zero PHI)
            </Button>
          </div>
        </div>
      )}

      {/* Latest Output Box */}
      {latestOutput && tab !== 'logs' && tab !== 'voice_rx_preview' && (
        <div className="rounded-xl border-2 border-[#020B2D] bg-white p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <StatusChip tone="amber" label="AI DRAFT" />
              <span className="font-mono text-xs text-slate-600">
                {latestOutput.model} · {latestOutput.promptVersion}
              </span>
              {latestOutput.phiExcluded && <StatusChip tone="green" label="PHI Excluded" />}
            </div>
            <StatusChip
              tone={latestOutput.reviewerAction === 'pending_review' ? 'amber' : 'green'}
              label={`Reviewer: ${latestOutput.reviewerAction}`}
            />
          </div>

          <pre className="whitespace-pre-wrap rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs text-[#020B2D] font-sans">
            {latestOutput.outputText}
          </pre>

          {latestOutput.sourceLinks.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-600">Source Links:</span>
              {latestOutput.sourceLinks.map((lnk, i) => (
                <Button
                  key={`${lnk.recordId}-${i}`}
                  variant="outline"
                  size="sm"
                  leftIcon={<ExternalLink className="h-3 w-3" />}
                  onClick={() => navigate(lnk.route)}
                >
                  {lnk.label}
                </Button>
              ))}
            </div>
          )}

          {latestOutput.reviewerAction === 'pending_review' && can('ai_assistant.update') && (
            <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
              {!latestOutput.encounterId && (
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                  onClick={() => handleReviewLog(latestOutput.id, 'reviewed_noted')}
                >
                  Mark Reviewed &amp; Noted
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleReviewLog(latestOutput.id, 'discarded')}
              >
                Discard AI Draft
              </Button>
            </div>
          )}
        </div>
      )}

      {/* AI Audit Log Table */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="text-sm font-bold text-[#020B2D]">
          AI Governance &amp; Audit Log ({logs.length} invocations)
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3">Timestamp (IST)</th>
                <th className="py-2 pr-3">Feature</th>
                <th className="py-2 pr-3">Model / Prompt</th>
                <th className="py-2 pr-3">Input Summary</th>
                <th className="py-2 pr-3">Reviewer Status</th>
                <th className="py-2">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.map((log) => (
                <tr key={log.id}>
                  <td className="py-2.5 pr-3 whitespace-nowrap text-slate-600">{formatISTDateTime(log.createdAt)}</td>
                  <td className="py-2.5 pr-3 font-semibold text-[#020B2D]">
                    {log.feature.replace(/_/g, ' ')}
                    {log.phiExcluded && (
                      <span className="ml-1.5 text-[10px] text-emerald-700 font-mono">[ZERO PHI]</span>
                    )}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-600">
                    {log.model} · {log.promptVersion}
                  </td>
                  <td className="py-2.5 pr-3 max-w-xs truncate text-slate-700">{log.inputSummary}</td>
                  <td className="py-2.5 pr-3">
                    <StatusChip
                      tone={
                        log.reviewerAction === 'edited_signed' || log.reviewerAction === 'reviewed_noted'
                          ? 'green'
                          : log.reviewerAction === 'discarded'
                            ? 'red'
                            : 'amber'
                      }
                      label={log.reviewerAction}
                    />
                  </td>
                  <td className="py-2.5 whitespace-nowrap">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setLatestOutput(log);
                        if (tab === 'logs' || tab === 'voice_rx_preview') setTab(log.feature);
                      }}
                    >
                      Inspect
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
