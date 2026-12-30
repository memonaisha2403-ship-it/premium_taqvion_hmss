import { GoogleGenAI } from '@google/genai';
import {
  buildVerifiedRouteSummaryForSystemPrompt,
  detectLanguage,
  matchVerifiedHmsKnowledge,
  type SupportedAiLanguage,
} from './hmsKnowledge';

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

export interface AiHealthResult {
  status: AiHealthStatus;
  provider: string;
  model: string;
  configured: boolean;
  connected: boolean;
  isDemoFallback: boolean;
  verifiedAt: string | null;
  reason: string;
}

export interface AiChatRequestInput {
  panelContext: AiPanelContext;
  message: string;
  mode?: 'live' | 'demo';
  language?: SupportedAiLanguage | string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  contextSummary?: Record<string, unknown>;
  hospitalName?: string;
  roleCode?: string;
}

export type AiResponseKind =
  | 'workflow_guidance'
  | 'operational_assistance'
  | 'clinical_draft';

export interface AiChatResponsePayload {
  ok: boolean;
  status: AiHealthStatus;
  isDemoFallback: boolean;
  isAiDraft: boolean;
  responseKind: AiResponseKind;
  requiresClinicianReview: boolean;
  provider: string;
  model: string;
  panelContext: AiPanelContext;
  language: SupportedAiLanguage;
  reply: string;
  warnings: string[];
  generatedAt: string;
}

export const DEFAULT_GEMINI_MODEL_ID = 'gemini-helium';
export const GEMINI_MODEL_ID = DEFAULT_GEMINI_MODEL_ID;
export const GEMINI_PROVIDER_LABEL = 'Google Gemini (Server-Side Interactions API)';
export const DEMO_PROVIDER_LABEL = 'MockAssistiveAiProvider (Explicit Demo Fallback)';
export const DEMO_MODEL_ID = 'taqvion-mock-assist-v1';

const DEPRECATED_MODEL_PATTERN = /^(?:gemini-1\.|gemini-2\.0|gemini-pro$|gemini-1\.5)/i;

export function resolveGeminiModel(): string {
  const raw = String(process.env.GEMINI_MODEL || '').trim();
  if (!raw) return DEFAULT_GEMINI_MODEL_ID;
  if (DEPRECATED_MODEL_PATTERN.test(raw)) {
    throw new Error(
      `DEPRECATED_MODEL: Configured GEMINI_MODEL "${raw}" is deprecated. Use "${DEFAULT_GEMINI_MODEL_ID}" or a supported current model.`
    );
  }
  return raw;
}

const PANEL_ROLE_ALLOWLIST: Record<AiPanelContext, string[]> = {
  reception: ['super_admin', 'hospital_owner', 'hospital_admin', 'tenant_admin', 'reception', 'receptionist', 'front_desk', 'opd_coordinator'],
  doctor: ['super_admin', 'hospital_owner', 'hospital_admin', 'tenant_admin', 'doctor', 'resident', 'consultant', 'physician', 'surgeon'],
  nursing: ['super_admin', 'hospital_owner', 'hospital_admin', 'tenant_admin', 'nurse', 'nursing_supervisor', 'ward_nurse', 'doctor', 'medical_director'],
  lab: ['super_admin', 'hospital_owner', 'hospital_admin', 'tenant_admin', 'lab_tech', 'lab_technician', 'pathologist', 'lab_admin'],
  pharmacy: ['super_admin', 'hospital_owner', 'hospital_admin', 'tenant_admin', 'pharmacist', 'pharmacy', 'store_keeper', 'inventory'],
  store: ['super_admin', 'hospital_owner', 'hospital_admin', 'tenant_admin', 'store_keeper', 'store_manager', 'inventory', 'pharmacist', 'owner', 'medical_director'],
  billing: ['super_admin', 'hospital_owner', 'hospital_admin', 'tenant_admin', 'billing', 'accountant', 'billing_clerk', 'cashier', 'insurance'],
  owner: ['super_admin', 'hospital_owner', 'hospital_admin', 'tenant_admin', 'owner', 'medical_director'],
  general: [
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
  ],
};

export function normalizeRoleCode(roleCode?: string): string {
  return String(roleCode || '').trim().toLowerCase();
}

export function isAuthorizedForAiPanel(roleCodes: string[], panelContext: AiPanelContext): boolean {
  const normalized = roleCodes.map(normalizeRoleCode).filter(Boolean);
  if (normalized.length === 0) return false;
  if (normalized.includes('patient_portal') && normalized.every((r) => r === 'patient_portal')) {
    return false;
  }
  const allowlist = PANEL_ROLE_ALLOWLIST[panelContext] || PANEL_ROLE_ALLOWLIST.general;
  return normalized.some((r) => allowlist.includes(r));
}

export function isStaffAuthorizedForAi(roleCodes: string[]): boolean {
  return isAuthorizedForAiPanel(roleCodes, 'general');
}

export function redactPhiForAudit(text: string): string {
  return String(text || '')
    .replace(/\b\d{2}-\d{4}-\d{4}-\d{4}\b/g, '[ABHA-REDACTED]')
    .replace(/\b[a-zA-Z0-9._-]+@(?:abdm|sbx)\b/gi, '[ABHA-ADDR-REDACTED]')
    .replace(/\b[6-9]\d{9}\b/g, '[MOBILE-REDACTED]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL-REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

export function buildPanelSystemInstruction(
  panelContext: AiPanelContext,
  hospitalName?: string,
  language: SupportedAiLanguage = 'en'
): string {
  const scopeDesc: Record<AiPanelContext, string> = {
    reception:
      'Reception & Front-Desk context: Assist ONLY with appointments, OPD check-in, registration checklists, queue flow, and patient communication templates.',
    doctor:
      'Doctor & Clinician context: Assist ONLY with structuring clinician-provided dictation into AI DRAFT SOAP notes, visit checklists, or discharge summary drafts.',
    nursing:
      'IPD & Nursing context: Assist ONLY with nursing handoff checklists, MAR verification steps, ward readiness, and dietary coordination guidance.',
    lab:
      'Laboratory (LIS) context: Assist ONLY with sample workflow steps, turnaround optimization, SOP checklists, and drafting review notes.',
    pharmacy:
      'Pharmacy & Inventory context: Assist ONLY with stock rotation, expiry review checklists, FEFO dispensing workflows, and purchase planning guidance.',
    store:
      'Central Store & Inventory context: Assist ONLY with Item Master setup, indent workflows, purchase orders, stock receipts, and reorder checklists.',
    billing:
      'Billing & RCM context: Assist ONLY with invoice reconciliation checklists, pre-discharge audit guidance, TPA claim documentation steps, and payment workflow help.',
    owner:
      'Hospital Owner Executive context: Assist ONLY using aggregated non-PHI operational KPIs provided in the request (revenue, collections, occupancy, ALOS, OPD volume, lab TAT, claim rejection, expiry value, satisfaction, attendance).',
    general:
      'Hospital Operations context: Provide concise workflow assistance scoped to the authorized staff member.',
  };

  const langRule =
    language === 'gu'
      ? 'Respond in clear, natural Gujarati (ગુજરાતી) while keeping exact HMS route paths (like /patients, /store, /lis) in English.'
      : language === 'hi'
        ? 'Respond in clear, natural Hindi (हिन्दी) while keeping exact HMS route paths (like /patients, /store, /lis) in English.'
        : 'Respond in clear, concise English.';

  const hospLine = hospitalName ? `Active Hospital: ${hospitalName}.` : '';

  return [
    `You are the TAQVION AI Assistant. ${hospLine}`,
    `Current Screen Context (supporting hint only — NEVER override the user's explicit question): ${scopeDesc[panelContext] || scopeDesc.general}`,
    'CONTEXT PRIORITY ORDER:',
    '1. Authenticated role and authorization boundaries.',
    '2. Tenant/hospital isolation (never leak cross-hospital data).',
    '3. Explicit user question (answer what the user actually asked, even if it relates to another authorized HMS module, e.g. discharge checklist asked from Results Inbox).',
    '4. Current route/module as supporting context only.',
    '5. Verified HMS routes & menus below.',
    '6. Provided authorized operational data only.',
    langRule,
    buildVerifiedRouteSummaryForSystemPrompt(),
    'STRICT SAFETY & HONESTY RULES:',
    '1. Mark clinical documentation outputs strictly as "CLINICAL DOCUMENTATION DRAFT" requiring licensed clinician review and sign-off.',
    '2. NEVER diagnose a patient, prescribe medications, place clinical orders, release lab reports, modify bills, or alter patient records.',
    '3. NEVER fabricate patient records, lab values, UHIDs, invoice numbers, or statistics not explicitly provided in the user prompt/context.',
    '4. NEVER claim that you completed an action inside the HMS database or sent any message/order.',
    '5. Keep responses concise, structured, and actionable for Indian hospital staff workflows.',
    '6. If patient-specific data or live DB status is missing from the prompt, explicitly state that you cannot see or verify it and ask the staff member to verify in the HMS screen.',
  ].join('\n');
}

export function sanitizeContextSummary(
  panelContext: AiPanelContext,
  raw?: Record<string, unknown>
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  // Owner KPI Q&A strictly drops any keys that look like patient identifiers
  const blockedKeys = new Set([
    'patientname',
    'fullname',
    'mobile',
    'phone',
    'email',
    'abhanumber',
    'abhaaddress',
    'dob',
    'address',
    'password',
    'apikey',
    'token',
    'secret',
  ]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const lk = k.toLowerCase();
    if (blockedKeys.has(lk)) continue;
    if (panelContext === 'owner' && (lk.includes('patient') || lk.includes('uhid'))) continue;
    if (typeof v === 'string') {
      out[k] = v.slice(0, 400);
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 12);
    } else if (typeof v === 'object') {
      out[k] = JSON.parse(JSON.stringify(v).slice(0, 800));
    }
  }
  return out;
}

export function getGeminiApiKeyPresence(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return typeof key === 'string' && key.trim().length > 10;
}

let lastVerifiedHealth: {
  ok: boolean;
  verifiedAt: string;
  reason: string;
} | null = null;

function formatUpstreamError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || 'Unknown Gemini API error');
  if (/API_KEY_INVALID|401|403|PERMISSION_DENIED/i.test(msg)) {
    return 'Gemini API rejected the server-side GEMINI_API_KEY. Verify the secret in Settings > Secrets.';
  }
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return 'Gemini API rate limit or quota exceeded. Retry shortly or check API quota.';
  }
  if (/timeout|abort|ENOTFOUND|ECONNREFUSED|fetch failed/i.test(msg)) {
    return 'Unable to reach Gemini API from the server (network/connectivity error).';
  }
  if (/400|INVALID_ARGUMENT/i.test(msg)) {
    return 'Gemini API rejected the request payload format.';
  }
  return 'Gemini API request failed on the server. Verify GEMINI_API_KEY and connectivity.';
}

function createGeminiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isTransientUpstreamError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/API_KEY_INVALID|401|403|PERMISSION_DENIED|400|INVALID_ARGUMENT|DEPRECATED_MODEL/i.test(msg)) {
    return false;
  }
  return /503|502|500|UNAVAILABLE|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg);
}

export async function checkGeminiHealth(options?: { liveVerify?: boolean }): Promise<AiHealthResult> {
  const configured = getGeminiApiKeyPresence();
  if (!configured) {
    lastVerifiedHealth = null;
    return {
      status: 'DEMO MODE',
      provider: DEMO_PROVIDER_LABEL,
      model: DEMO_MODEL_ID,
      configured: false,
      connected: false,
      isDemoFallback: true,
      verifiedAt: null,
      reason:
        'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets (server-side only) to enable live Gemini AI. Explicit demo fallback remains available.',
    };
  }

  let activeModel = DEFAULT_GEMINI_MODEL_ID;
  try {
    activeModel = resolveGeminiModel();
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Invalid GEMINI_MODEL configured.';
    lastVerifiedHealth = { ok: false, verifiedAt: new Date().toISOString(), reason };
    return {
      status: 'AI UNAVAILABLE',
      provider: GEMINI_PROVIDER_LABEL,
      model: String(process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL_ID),
      configured: true,
      connected: false,
      isDemoFallback: false,
      verifiedAt: lastVerifiedHealth.verifiedAt,
      reason,
    };
  }

  if (!options?.liveVerify) {
    if (lastVerifiedHealth) {
      return {
        status: lastVerifiedHealth.ok ? 'AI CONNECTED' : 'AI UNAVAILABLE',
        provider: GEMINI_PROVIDER_LABEL,
        model: activeModel,
        configured: true,
        connected: lastVerifiedHealth.ok,
        isDemoFallback: false,
        verifiedAt: lastVerifiedHealth.verifiedAt,
        reason: lastVerifiedHealth.reason,
      };
    }
    return {
      status: 'AI UNAVAILABLE',
      provider: GEMINI_PROVIDER_LABEL,
      model: activeModel,
      configured: true,
      connected: false,
      isDemoFallback: false,
      verifiedAt: null,
      reason:
        'GEMINI_API_KEY is present on the server, but live connectivity has not been verified yet. Click "Verify AI Connection" to test.',
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const ai = createGeminiClient();
    const interaction = await Promise.race([
      ai.interactions.create({
        model: activeModel,
        input: 'Reply with the single word READY.',
        store: false,
      }),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(new Error('timeout')));
      }),
    ]);
    clearTimeout(timeout);
    const verifiedAt = new Date().toISOString();
    const okText = String(interaction?.output_text || '').trim();
    if (!okText) {
      lastVerifiedHealth = {
        ok: false,
        verifiedAt,
        reason: 'Gemini returned an empty health check response.',
      };
      return {
        status: 'AI UNAVAILABLE',
        provider: GEMINI_PROVIDER_LABEL,
        model: activeModel,
        configured: true,
        connected: false,
        isDemoFallback: false,
        verifiedAt,
        reason: lastVerifiedHealth.reason,
      };
    }
    lastVerifiedHealth = {
      ok: true,
      verifiedAt,
      reason: `Authenticated server-side health check succeeded using ${activeModel}.`,
    };
    return {
      status: 'AI CONNECTED',
      provider: GEMINI_PROVIDER_LABEL,
      model: activeModel,
      configured: true,
      connected: true,
      isDemoFallback: false,
      verifiedAt,
      reason: lastVerifiedHealth.reason,
    };
  } catch (err) {
    clearTimeout(timeout);
    const verifiedAt = new Date().toISOString();
    const reason = formatUpstreamError(err);
    lastVerifiedHealth = { ok: false, verifiedAt, reason };
    return {
      status: 'AI UNAVAILABLE',
      provider: GEMINI_PROVIDER_LABEL,
      model: activeModel,
      configured: true,
      connected: false,
      isDemoFallback: false,
      verifiedAt,
      reason,
    };
  }
}

export function buildDemoFallbackReply(input: {
  panelContext: AiPanelContext;
  message: string;
  language?: SupportedAiLanguage;
  contextSummary?: Record<string, unknown>;
}): { reply: string; responseKind: AiResponseKind; requiresClinicianReview: boolean } {
  const cleanMsg = input.message.trim();
  const lang = input.language ?? detectLanguage(cleanMsg);
  const q = cleanMsg.toLowerCase();

  const headerFor = (kind: AiResponseKind): string => {
    const labelMap: Record<SupportedAiLanguage, Record<AiResponseKind, string>> = {
      en: {
        workflow_guidance: '[DEMO MODE · HMS Workflow Guidance — Not generated by live Gemini AI.]',
        operational_assistance: '[DEMO MODE · Operational Assistance — Verify live figures in HMS.]',
        clinical_draft: '[DEMO MODE · CLINICAL DRAFT — Clinician review required. Not live Gemini AI.]',
      },
      hi: {
        workflow_guidance: '[DEMO MODE · HMS कार्यप्रणाली मार्गदर्शन — लाइव Gemini AI उत्तर नहीं।]',
        operational_assistance: '[DEMO MODE · परिचालन सहायता — लाइव आंकड़े HMS में जांचें।]',
        clinical_draft: '[DEMO MODE · CLINICAL DRAFT — चिकित्सक समीक्षा आवश्यक। लाइव Gemini AI नहीं।]',
      },
      gu: {
        workflow_guidance: '[DEMO MODE · HMS કાર્યપ્રણાલી માર્ગદર્શન — લાઇવ Gemini AI જવાબ નથી.]',
        operational_assistance: '[DEMO MODE · ઓપરેશનલ સહાય — લાઇવ આંકડા HMS માં ચકાસો.]',
        clinical_draft: '[DEMO MODE · CLINICAL DRAFT — ડૉક્ટરની સમીક્ષા ફરજિયાત. લાઇવ Gemini AI નથી.]',
      },
    };
    return labelMap[lang][kind];
  };

  // 1. Explicit user question matched against verified HMS knowledge ALWAYS takes priority over current page context
  const knowledgeHit = matchVerifiedHmsKnowledge(cleanMsg, lang);
  if (knowledgeHit) {
    const kind: AiResponseKind = knowledgeHit.topic.kind === 'clinical_draft' ? 'clinical_draft' : 'workflow_guidance';
    return {
      reply: `${headerFor(kind)}\n${knowledgeHit.text}`,
      responseKind: kind,
      requiresClinicianReview: kind === 'clinical_draft',
    };
  }

  // 2. Context-specific fallback when no explicit HMS workflow topic matched
  if (input.panelContext === 'reception') {
    return {
      responseKind: 'workflow_guidance',
      requiresClinicianReview: false,
      reply: [
        headerFor('workflow_guidance'),
        `Front-desk checklist for: "${cleanMsg.slice(0, 120)}"`,
        '• Confirm active hospital/branch and verify patient UHID or mobile in Patient Directory (/patients).',
        '• Check live doctor slot availability in OPD & Appointments (/opd/appointments) or Telemedicine (/telemedicine).',
        '• Verify consent status for new registrations and confirm payment mode at desk.',
        'Note: No appointment or registration was modified by this assistant.',
      ].join('\n'),
    };
  }

  if (input.panelContext === 'doctor') {
    const sentences = cleanMsg
      .split(/[.!?\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const lead = sentences[0] || cleanMsg;
    return {
      responseKind: 'clinical_draft',
      requiresClinicianReview: true,
      reply: [
        headerFor('clinical_draft'),
        `Subjective: [CLINICAL DRAFT] ${lead}.`,
        'Objective: [CLINICAL DRAFT] Verify current vitals, allergies, and physical examination findings in Encounter Workspace.',
        'Assessment Consideration: [NOT A DIAGNOSIS] Clinician review required.',
        'Plan Checklist: [NO ORDERS OR RX ISSUED] Review investigations, medication plan, allergies, and follow-up precautions before signing.',
      ].join('\n'),
    };
  }

  if (input.panelContext === 'nursing') {
    return {
      responseKind: 'workflow_guidance',
      requiresClinicianReview: true,
      reply: [
        headerFor('workflow_guidance'),
        `IPD & Nursing workflow checklist for: "${cleanMsg.slice(0, 120)}"`,
        '• Verify bed assignment, active vitals, and MAR medication timings inside IPD & Nursing (/ipd).',
        '• Coordinate patient meal restrictions with Dietary & Kitchen (/support/dietary).',
        '• Escalate abnormal vitals immediately to the assigned physician. No clinical order was modified.',
      ].join('\n'),
    };
  }

  if (input.panelContext === 'lab') {
    return {
      responseKind: 'workflow_guidance',
      requiresClinicianReview: false,
      reply: [
        headerFor('workflow_guidance'),
        `LIS workflow checklist for: "${cleanMsg.slice(0, 120)}"`,
        '• Each investigation follows its own independent lifecycle: ORDERED → COLLECTED → RECEIVED → IN PROCESS → RESULTED → VERIFIED → VALIDATED → RELEASED (/lis).',
        '• Draft/Verified previews stay watermarked DRAFT - NOT RELEASED and hidden from the Patient Portal (/portal).',
        '• Authorized pathologist validation and release are required before final patient PDF access.',
        'Note: No lab status or result was modified by this assistant.',
      ].join('\n'),
    };
  }

  if (input.panelContext === 'pharmacy') {
    return {
      responseKind: 'workflow_guidance',
      requiresClinicianReview: false,
      reply: [
        headerFor('workflow_guidance'),
        `Pharmacy workflow guidance for: "${cleanMsg.slice(0, 120)}"`,
        '• Follow FEFO (First-Expiry-First-Out) batch selection inside Pharmacy & Narcotics (/pharmacy).',
        '• Flag batches expiring within 30/60/90 days for stock rotation or return review.',
        '• Verify active prescription signature and Schedule H/H1/X register requirements before dispensing.',
        'Note: No stock or dispensing record was changed by this assistant.',
      ].join('\n'),
    };
  }

  if (input.panelContext === 'store') {
    return {
      responseKind: 'workflow_guidance',
      requiresClinicianReview: false,
      reply: [
        headerFor('workflow_guidance'),
        `Central Store workflow guidance for: "${cleanMsg.slice(0, 120)}"`,
        '• Manage items inside Central Store (/store) → tab "Item Master".',
        '• Ensure items are marked active before raising indents or purchase orders.',
        '• I cannot verify live stock counts without attached DB context; check /store directly.',
      ].join('\n'),
    };
  }

  if (input.panelContext === 'billing') {
    return {
      responseKind: 'operational_assistance',
      requiresClinicianReview: false,
      reply: [
        headerFor('operational_assistance'),
        `Billing & RCM checklist for: "${cleanMsg.slice(0, 120)}"`,
        '• Run pre-discharge audit in Billing & Accounts (/billing) to spot unbilled bed days, MAR charges, or consumables.',
        '• Check stale unbilled charges (>7 days) and verify cancelled order reversals.',
        '• Confirm UTR/receipt reconciliation and TPA pre-auth attachments in Insurance / TPA (/insurance).',
        'Note: No invoice, payment, or claim was modified by this assistant.',
      ].join('\n'),
    };
  }

  if (input.panelContext === 'owner') {
    const ctx = input.contextSummary || {};
    const stats = Object.entries(ctx)
      .slice(0, 8)
      .map(([k, v]) => `• ${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
    return {
      responseKind: 'operational_assistance',
      requiresClinicianReview: false,
      reply: [
        headerFor('operational_assistance'),
        `Aggregate KPI review (Zero PHI sent) for: "${cleanMsg.slice(0, 120)}"`,
        ...(stats.length > 0
          ? stats
          : ['• No live aggregate KPI numbers were attached. Open Owner KPI Analytics (/analytics/owner) for reconciled figures.']),
        q.includes('trend')
          ? '• Tip: Compare 7d vs 30d billed-to-collected ratio, bed occupancy, and lab TAT inside Owner Analytics.'
          : '• Review underlying drill-down rows inside Owner KPI Analytics (/analytics/owner).',
      ].join('\n'),
    };
  }

  if (lang === 'gu') {
    return {
      responseKind: 'workflow_guidance',
      requiresClinicianReview: false,
      reply: [
        headerFor('workflow_guidance'),
        `તમારા પ્રશ્ન માટે માર્ગદર્શન: "${cleanMsg.slice(0, 120)}"`,
        '• હું આ લાઇવ ડેટા અથવા અચકાસાયેલ વિગતની પુષ્ટિ કરી શકતો નથી. કૃપા કરીને સંબંધિત HMS મેનૂમાં ચકાસો.',
        '• સચોટ લાઇવ AI જવાબો માટે સર્વર પર GEMINI_API_KEY સેટ કરો.',
      ].join('\n'),
    };
  }

  if (lang === 'hi') {
    return {
      responseKind: 'workflow_guidance',
      requiresClinicianReview: false,
      reply: [
        headerFor('workflow_guidance'),
        `आपके प्रश्न के लिए मार्गदर्शन: "${cleanMsg.slice(0, 120)}"`,
        '• मैं लाइव डेटा या असत्यापित जानकारी की पुष्टि नहीं कर सकता। कृपया संबंधित HMS स्क्रीन पर जांचें।',
        '• लाइव Gemini AI उत्तर के लिए सर्वर पर GEMINI_API_KEY कॉन्फ़िगर करें।',
      ].join('\n'),
    };
  }

  return {
    responseKind: 'workflow_guidance',
    requiresClinicianReview: false,
    reply: [
      headerFor('workflow_guidance'),
      `Workflow guidance for: "${cleanMsg.slice(0, 120)}"`,
      '• I cannot verify live patient/database values or unverified workflows in Demo Mode. Enable GEMINI_API_KEY on the server for live AI drafts.',
      '• Verify all clinical, laboratory, billing, and operational facts directly in the authoritative HMS screen.',
    ].join('\n'),
  };
}

export async function runAiChat(input: AiChatRequestInput): Promise<AiChatResponsePayload> {
  const mode = input.mode === 'demo' ? 'demo' : 'live';
  const cleanMessage = String(input.message || '').trim();
  if (!cleanMessage || cleanMessage.length < 2) {
    throw new Error('INVALID_MESSAGE: Enter a message (minimum 2 characters).');
  }
  if (cleanMessage.length > 4000) {
    throw new Error('INVALID_MESSAGE: Message exceeds maximum length of 4,000 characters.');
  }

  const language = detectLanguage(cleanMessage, input.language);
  const safeContext = sanitizeContextSummary(input.panelContext, input.contextSummary);
  const warnings: string[] = [
    'AI DRAFT — Requires human review. Does not diagnose, prescribe, place orders, release results, or alter HMS records.',
  ];

  if (mode === 'demo') {
    const demo = buildDemoFallbackReply({
      panelContext: input.panelContext,
      message: cleanMessage,
      language,
      contextSummary: safeContext,
    });
    warnings.push('DEMO MODE — Explicit deterministic demo fallback active (not live Gemini AI).');
    return {
      ok: true,
      status: 'DEMO MODE',
      isDemoFallback: true,
      isAiDraft: demo.responseKind === 'clinical_draft',
      responseKind: demo.responseKind,
      requiresClinicianReview: demo.requiresClinicianReview,
      provider: DEMO_PROVIDER_LABEL,
      model: DEMO_MODEL_ID,
      panelContext: input.panelContext,
      language,
      reply: demo.reply,
      warnings,
      generatedAt: new Date().toISOString(),
    };
  }

  if (!getGeminiApiKeyPresence()) {
    throw new Error(
      'GEMINI_NOT_CONFIGURED: Live Gemini AI is unavailable because GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets, or explicitly switch to Demo Mode.'
    );
  }

  const activeModel = resolveGeminiModel();

  const historyLines = Array.isArray(input.history)
    ? input.history
        .slice(-6)
        .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string')
        .map((h) => `${h.role === 'user' ? 'Staff' : 'Assistant'}: ${h.text.slice(0, 600)}`)
    : [];

  const contextBlock =
    Object.keys(safeContext).length > 0
      ? `Authorized Panel Context (aggregate/non-secret only):\n${JSON.stringify(safeContext, null, 2)}`
      : '';

  const promptParts = [
    contextBlock,
    historyLines.length > 0 ? `Recent Conversation:\n${historyLines.join('\n')}` : '',
    `Current Staff Request:\n${cleanMessage}`,
  ].filter(Boolean);

  const systemInstruction = buildPanelSystemInstruction(input.panelContext, input.hospitalName, language);
  const fullInput = promptParts.join('\n\n');

  const callOnce = async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);
    try {
      const ai = createGeminiClient();
      return await Promise.race([
        ai.interactions.create({
          model: activeModel,
          system_instruction: systemInstruction,
          input: fullInput,
          store: false,
        }),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error('timeout')));
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  };

  try {
    let interaction;
    try {
      interaction = await callOnce();
    } catch (firstErr) {
      if (!isTransientUpstreamError(firstErr)) throw firstErr;
      await new Promise((r) => setTimeout(r, 600));
      interaction = await callOnce();
    }

    const outputText = String(interaction?.output_text || '').trim();
    if (!outputText) {
      throw new Error('Empty response returned from Gemini API.');
    }

    const now = new Date().toISOString();
    lastVerifiedHealth = {
      ok: true,
      verifiedAt: now,
      reason: `Live Gemini response verified via ${activeModel}.`,
    };

    const isClinicalContext =
      input.panelContext === 'doctor' ||
      input.panelContext === 'nursing' ||
      /discharge|soap|visit note|clinical/i.test(cleanMessage);
    const liveKind: AiResponseKind = isClinicalContext
      ? 'clinical_draft'
      : input.panelContext === 'owner' || input.panelContext === 'billing'
        ? 'operational_assistance'
        : 'workflow_guidance';
    const reply =
      isClinicalContext && !/^\[?(AI DRAFT|CLINICAL)/i.test(outputText)
        ? `[CLINICAL DRAFT]\n${outputText}`
        : outputText;
    return {
      ok: true,
      status: 'AI CONNECTED',
      isDemoFallback: false,
      isAiDraft: liveKind === 'clinical_draft',
      responseKind: liveKind,
      requiresClinicianReview: liveKind === 'clinical_draft',
      provider: GEMINI_PROVIDER_LABEL,
      model: activeModel,
      panelContext: input.panelContext,
      language,
      reply,
      warnings,
      generatedAt: now,
    };
  } catch (err) {
    const reason = formatUpstreamError(err);
    lastVerifiedHealth = {
      ok: false,
      verifiedAt: new Date().toISOString(),
      reason,
    };
    throw new Error(`GEMINI_UNAVAILABLE: ${reason}`);
  }
}
