import { getAuthToken } from './cloudSync';

export type AiHealthStatus = 'AI CONNECTED' | 'DEMO MODE' | 'AI UNAVAILABLE';

export type AiPanelContext =
  | 'reception'
  | 'doctor'
  | 'nursing'
  | 'lab'
  | 'pharmacy'
  | 'store'
  | 'billing'
  | 'owner'
  | 'general';

export type AiLanguage = 'en' | 'hi' | 'gu';

export interface AiHealthResponse {
  ok: boolean;
  status: AiHealthStatus;
  provider: string;
  model: string;
  configured: boolean;
  connected: boolean;
  isDemoFallback: boolean;
  verifiedAt: string | null;
  reason: string;
  hospitalId?: string;
}

export interface AiChatHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

export type AiResponseKind =
  | 'workflow_guidance'
  | 'operational_assistance'
  | 'clinical_draft'
  | 'patient_guidance'
  | 'emergency_redirect';

export interface AiChatResponse {
  ok: boolean;
  status: AiHealthStatus;
  isDemoFallback: boolean;
  isAiDraft?: boolean;
  responseKind?: AiResponseKind;
  requiresClinicianReview?: boolean;
  provider: string;
  model: string;
  panelContext?: AiPanelContext;
  language?: AiLanguage;
  reply: string;
  warnings: string[];
  generatedAt: string;
}

function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function readJsonOrThrow<T>(res: Response): Promise<T> {
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    const err = new Error(
      (data as { message?: string } | null)?.message || `Request failed (HTTP ${res.status})`
    ) as Error & { code?: string; status?: number; healthStatus?: AiHealthStatus };
    err.code = (data as { code?: string } | null)?.code;
    err.status = res.status;
    err.healthStatus = (data as { status?: AiHealthStatus } | null)?.status;
    throw err;
  }
  return data as T;
}

export const aiClient = {
  async checkHealth(options?: { hospitalId?: string; verify?: boolean }): Promise<AiHealthResponse> {
    const qs = new URLSearchParams();
    if (options?.hospitalId) qs.set('hospitalId', options.hospitalId);
    if (options?.verify) qs.set('verify', '1');
    const query = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(`/api/v1/ai/health${query}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    return readJsonOrThrow<AiHealthResponse>(res);
  },

  async chat(input: {
    hospitalId?: string;
    panelContext: AiPanelContext;
    message: string;
    mode?: 'live' | 'demo';
    language?: AiLanguage;
    history?: AiChatHistoryItem[];
    contextSummary?: Record<string, unknown>;
  }): Promise<AiChatResponse> {
    const res = await fetch('/api/v1/ai/chat', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow<AiChatResponse>(res);
  },

  async generateDraft(input: {
    hospitalId?: string;
    feature: 'visit_note_draft' | 'chart_summary' | 'billing_anomaly' | 'no_show_risk' | 'owner_kpi_qa';
    prompt: string;
    mode?: 'live' | 'demo';
    language?: AiLanguage;
    contextSummary?: Record<string, unknown>;
  }): Promise<AiChatResponse & { feature: string }> {
    const res = await fetch('/api/v1/ai/draft', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow<AiChatResponse & { feature: string }>(res);
  },

  async setFeatureToggle(input: {
    hospitalId?: string;
    feature: 'visit_note_draft' | 'chart_summary' | 'billing_anomaly' | 'no_show_risk' | 'owner_kpi_qa';
    enabled: boolean;
  }): Promise<{ ok: boolean; feature: string; enabled: boolean; features: Record<string, boolean> }> {
    const res = await fetch('/api/v1/ai/feature-toggle', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow<{ ok: boolean; feature: string; enabled: boolean; features: Record<string, boolean> }>(res);
  },

  async patientHealth(): Promise<{
    ok: boolean;
    status: AiHealthStatus;
    configured: boolean;
    isDemoFallback: boolean;
    reason: string;
  }> {
    const res = await fetch('/api/v1/patient-portal/ai/health', {
      headers: authHeaders(),
      cache: 'no-store',
    });
    return readJsonOrThrow(res);
  },

  async patientChat(input: {
    message: string;
    language?: AiLanguage;
    mode?: 'live' | 'demo';
  }): Promise<AiChatResponse> {
    const res = await fetch('/api/v1/patient-portal/ai/chat', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow<AiChatResponse>(res);
  },
};
