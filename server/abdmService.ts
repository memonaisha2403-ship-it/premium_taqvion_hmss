export interface AbdmHospitalConfig {
  hipId?: string;
  hipName?: string;
  facilityId?: string;
  environment: 'sandbox' | 'production';
  callbackBaseUrl?: string;
  updatedAt?: string;
  updatedByName?: string;
  lastSandboxVerifyAt?: string;
  lastSandboxVerifyOk?: boolean;
  lastSandboxVerifyMessage?: string;
}

export type AbdmConnectionLabel = 'NOT CONNECTED' | 'SANDBOX CONNECTED' | 'VERIFIED INTEGRATION';

export interface AbdmCapabilityStatus {
  key:
    | 'abha_verification'
    | 'hip_configuration'
    | 'care_context_linking'
    | 'consent_management'
    | 'fhir_r4_validation'
    | 'integration_audit_logs';
  label: string;
  uiReady: boolean;
  sandboxConnected: boolean;
  verifiedIntegration: boolean;
  statusLabel: 'UI READY · NOT CONNECTED' | 'UI READY · LOCAL ONLY' | 'SANDBOX CONNECTED' | 'VERIFIED INTEGRATION';
  detail: string;
}

export interface AbdmStatusResponse {
  ok: boolean;
  hospitalId: string;
  tenantId: string;
  dataEnvironment: 'DEMO / TEST DATA' | 'PRODUCTION';
  tiers: {
    uiReady: boolean;
    sandboxConnected: boolean;
    verifiedIntegration: boolean;
  };
  overallStatus: AbdmConnectionLabel;
  envStatus: {
    clientIdConfigured: boolean;
    clientSecretConfigured: boolean;
    baseUrlConfigured: boolean;
    baseUrlHost: string | null;
    baseUrlAllowed: boolean;
    cmIdConfigured: boolean;
    missingEnvVars: string[];
  };
  hospitalConfig: AbdmHospitalConfig;
  capabilities: AbdmCapabilityStatus[];
  certificationDisclaimer: string;
  counts: {
    totalPatients: number;
    abhaFieldsPopulated: number;
    careContexts: number;
    consentArtefacts: number;
    auditEvents: number;
  };
}

const ALLOWED_ABDM_HOSTS = new Set([
  'dev.abdm.gov.in',
  'abhasbx.abdm.gov.in',
  'healthidsbx.abdm.gov.in',
  'live.abdm.gov.in',
  'abha.abdm.gov.in',
]);

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().trim();
  if (!h || h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
    return true;
  }
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function validateOfficialAbdmBaseUrl(raw?: string): {
  ok: boolean;
  normalized?: string;
  host?: string;
  reason?: string;
} {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { ok: false, reason: 'ABDM_SANDBOX_BASE_URL is not configured.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'ABDM_SANDBOX_BASE_URL must be a valid HTTPS URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'ABDM_SANDBOX_BASE_URL must use https://.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLoopbackHost(host)) {
    return { ok: false, reason: 'Private or loopback ABDM base URLs are blocked.' };
  }
  if (!ALLOWED_ABDM_HOSTS.has(host)) {
    return {
      ok: false,
      reason: `Host "${host}" is not on the official ABDM gateway allowlist (${Array.from(ALLOWED_ABDM_HOSTS).join(', ')}).`,
    };
  }
  return { ok: true, normalized: parsed.origin, host };
}

export function validateCallbackBaseUrl(raw?: string): { ok: boolean; value?: string; reason?: string } {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { ok: true, value: undefined };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Callback Base URL must be a valid HTTPS URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Callback Base URL must use https://.' };
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return { ok: false, reason: 'Callback Base URL cannot point to localhost or a private IP range.' };
  }
  return { ok: true, value: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}` };
}

export function inspectAbdmEnv() {
  const clientIdConfigured = Boolean((process.env.ABDM_CLIENT_ID || '').trim());
  const clientSecretConfigured = Boolean((process.env.ABDM_CLIENT_SECRET || '').trim());
  const cmIdConfigured = Boolean((process.env.ABDM_CM_ID || '').trim());
  const rawBaseUrl = (process.env.ABDM_SANDBOX_BASE_URL || '').trim();
  const baseCheck = rawBaseUrl ? validateOfficialAbdmBaseUrl(rawBaseUrl) : { ok: false };

  const missingEnvVars: string[] = [];
  if (!clientIdConfigured) missingEnvVars.push('ABDM_CLIENT_ID');
  if (!clientSecretConfigured) missingEnvVars.push('ABDM_CLIENT_SECRET');
  if (!rawBaseUrl) missingEnvVars.push('ABDM_SANDBOX_BASE_URL');
  else if (!baseCheck.ok) missingEnvVars.push('ABDM_SANDBOX_BASE_URL (must be allowlisted official HTTPS host)');
  if (!cmIdConfigured) missingEnvVars.push('ABDM_CM_ID');

  return {
    clientIdConfigured,
    clientSecretConfigured,
    baseUrlConfigured: Boolean(rawBaseUrl),
    baseUrlHost: baseCheck.host || null,
    baseUrlNormalized: baseCheck.ok ? baseCheck.normalized : undefined,
    baseUrlAllowed: Boolean(baseCheck.ok),
    cmIdConfigured,
    missingEnvVars,
  };
}

export function buildAbdmStatusResponse(params: {
  hospitalId: string;
  tenantId: string;
  hospitalName: string;
  config?: AbdmHospitalConfig;
  counts: AbdmStatusResponse['counts'];
  isDemoData: boolean;
}): AbdmStatusResponse {
  const env = inspectAbdmEnv();
  const config: AbdmHospitalConfig = {
    environment: params.config?.environment === 'production' ? 'production' : 'sandbox',
    hipId: params.config?.hipId || '',
    hipName: params.config?.hipName || params.hospitalName,
    facilityId: params.config?.facilityId || '',
    callbackBaseUrl: params.config?.callbackBaseUrl || '',
    updatedAt: params.config?.updatedAt,
    updatedByName: params.config?.updatedByName,
    lastSandboxVerifyAt: params.config?.lastSandboxVerifyAt,
    lastSandboxVerifyOk: Boolean(params.config?.lastSandboxVerifyOk),
    lastSandboxVerifyMessage: params.config?.lastSandboxVerifyMessage,
  };

  const sandboxCredsReady =
    env.clientIdConfigured && env.clientSecretConfigured && env.baseUrlAllowed && env.cmIdConfigured;
  const sandboxConnected = Boolean(sandboxCredsReady && config.lastSandboxVerifyOk);
  // Verified government/NHA production integration is strictly false unless explicitly certified out-of-band.
  const verifiedIntegration = false;

  const hipConfigured = Boolean(config.hipId && config.facilityId && config.callbackBaseUrl);

  const capabilities: AbdmCapabilityStatus[] = [
    {
      key: 'abha_verification',
      label: 'ABHA Verification / Linking',
      uiReady: true,
      sandboxConnected: false,
      verifiedIntegration: false,
      statusLabel: 'UI READY · NOT CONNECTED',
      detail: sandboxConnected
        ? 'Gateway session reachable, but ABHA OTP/Aadhaar verification endpoints are not yet executed.'
        : 'Format validation and fields are ready; live ABHA M1 verification requires ABDM sandbox credentials.',
    },
    {
      key: 'hip_configuration',
      label: 'HIP Configuration (Hospital-Wise)',
      uiReady: true,
      sandboxConnected,
      verifiedIntegration: false,
      statusLabel: sandboxConnected ? 'SANDBOX CONNECTED' : 'UI READY · NOT CONNECTED',
      detail: hipConfigured
        ? `Hospital HIP metadata saved (${config.hipId} / ${config.facilityId}). External HFR registration unverified.`
        : 'Enter non-secret HIP ID, HFR Facility ID, and HTTPS callback URL for this hospital.',
    },
    {
      key: 'care_context_linking',
      label: 'Care-Context Linking (M2)',
      uiReady: true,
      sandboxConnected: false,
      verifiedIntegration: false,
      statusLabel: 'UI READY · NOT CONNECTED',
      detail: `${params.counts.careContexts} local care-context draft(s). Live /v0.5/links/link/add-contexts push is NOT CONNECTED.`,
    },
    {
      key: 'consent_management',
      label: 'Consent Management (HIE-CM / M3)',
      uiReady: true,
      sandboxConnected: false,
      verifiedIntegration: false,
      statusLabel: 'UI READY · NOT CONNECTED',
      detail: `${params.counts.consentArtefacts} local placeholder artefact(s). Cryptographic HIE-CM consent signing is NOT CONNECTED.`,
    },
    {
      key: 'fhir_r4_validation',
      label: 'FHIR R4 Bundle Validation',
      uiReady: true,
      sandboxConnected: false,
      verifiedIntegration: false,
      statusLabel: 'UI READY · LOCAL ONLY',
      detail: 'Local structural R4 validator is active (Bundle, references, resource schemas). Official NHA NRCES IG validator is NOT CONNECTED.',
    },
    {
      key: 'integration_audit_logs',
      label: 'Integration Audit Logs',
      uiReady: true,
      sandboxConnected,
      verifiedIntegration: false,
      statusLabel: 'UI READY · LOCAL ONLY',
      detail: `${params.counts.auditEvents} compliance/ABDM audit event(s) logged locally with tenant/hospital scoping.`,
    },
  ];

  return {
    ok: true,
    hospitalId: params.hospitalId,
    tenantId: params.tenantId,
    dataEnvironment: params.isDemoData ? 'DEMO / TEST DATA' : 'PRODUCTION',
    tiers: {
      uiReady: true,
      sandboxConnected,
      verifiedIntegration,
    },
    overallStatus: verifiedIntegration
      ? 'VERIFIED INTEGRATION'
      : sandboxConnected
        ? 'SANDBOX CONNECTED'
        : 'NOT CONNECTED',
    envStatus: {
      clientIdConfigured: env.clientIdConfigured,
      clientSecretConfigured: env.clientSecretConfigured,
      baseUrlConfigured: env.baseUrlConfigured,
      baseUrlHost: env.baseUrlHost,
      baseUrlAllowed: env.baseUrlAllowed,
      cmIdConfigured: env.cmIdConfigured,
      missingEnvVars: env.missingEnvVars,
    },
    hospitalConfig: config,
    capabilities,
    certificationDisclaimer:
      'NOT ABDM/NHA CERTIFIED and NOT a guarantee of DPDP legal compliance. Do not represent sandbox or local validation checks as government certification.',
    counts: params.counts,
  };
}

export async function verifyAbdmSandboxSession(): Promise<{
  ok: boolean;
  verifiedAt: string;
  httpStatus?: number;
  message: string;
  missingEnvVars?: string[];
}> {
  const env = inspectAbdmEnv();
  const verifiedAt = new Date().toISOString();
  if (env.missingEnvVars.length > 0 || !env.baseUrlNormalized) {
    return {
      ok: false,
      verifiedAt,
      missingEnvVars: env.missingEnvVars,
      message: `NOT CONNECTED — Missing server environment configuration: ${env.missingEnvVars.join(', ')}. Configure these in server environment / Settings > Secrets.`,
    };
  }

  const targetUrl = `${env.baseUrlNormalized}/gateway/v0.5/sessions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        clientId: process.env.ABDM_CLIENT_ID!.trim(),
        clientSecret: process.env.ABDM_CLIENT_SECRET!.trim(),
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return {
        ok: false,
        verifiedAt,
        httpStatus: res.status,
        message: `NOT CONNECTED — ABDM sandbox gateway (${env.baseUrlHost}) responded HTTP ${res.status}. Verify ABDM_CLIENT_ID / ABDM_CLIENT_SECRET and sandbox onboarding.`,
      };
    }
    const payload = (await res.json().catch(() => null)) as { accessToken?: string } | null;
    if (!payload?.accessToken) {
      return {
        ok: false,
        verifiedAt,
        httpStatus: res.status,
        message: `NOT CONNECTED — ABDM sandbox gateway responded HTTP ${res.status} without an accessToken.`,
      };
    }
    return {
      ok: true,
      verifiedAt,
      httpStatus: res.status,
      message: `SANDBOX CONNECTED — Verified session token issued by ${env.baseUrlHost} (token discarded; not stored or returned).`,
    };
  } catch (err) {
    clearTimeout(timer);
    const detail = err instanceof Error && err.name === 'AbortError' ? 'request timed out' : 'network connectivity failed';
    return {
      ok: false,
      verifiedAt,
      message: `NOT CONNECTED — Could not reach official ABDM sandbox host (${env.baseUrlHost}): ${detail}.`,
    };
  }
}
