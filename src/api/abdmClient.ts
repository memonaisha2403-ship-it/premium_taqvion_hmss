import { getAuthToken } from './cloudSync';
import type { FhirR4Bundle, FhirValidationResult } from '../types/compliance';

export interface AbdmHospitalConfigDto {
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

export interface AbdmCapabilityDto {
  key: string;
  label: string;
  uiReady: boolean;
  sandboxConnected: boolean;
  verifiedIntegration: boolean;
  statusLabel: string;
  detail: string;
}

export interface AbdmStatusDto {
  ok: boolean;
  hospitalId: string;
  tenantId: string;
  dataEnvironment: 'DEMO / TEST DATA' | 'PRODUCTION';
  tiers: {
    uiReady: boolean;
    sandboxConnected: boolean;
    verifiedIntegration: boolean;
  };
  overallStatus: 'NOT CONNECTED' | 'SANDBOX CONNECTED' | 'VERIFIED INTEGRATION';
  envStatus: {
    clientIdConfigured: boolean;
    clientSecretConfigured: boolean;
    baseUrlConfigured: boolean;
    baseUrlHost: string | null;
    baseUrlAllowed: boolean;
    cmIdConfigured: boolean;
    missingEnvVars: string[];
  };
  hospitalConfig: AbdmHospitalConfigDto;
  capabilities: AbdmCapabilityDto[];
  certificationDisclaimer: string;
  counts: {
    totalPatients: number;
    abhaFieldsPopulated: number;
    careContexts: number;
    consentArtefacts: number;
    auditEvents: number;
  };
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
    ) as Error & { code?: string; status?: number; payload?: unknown };
    err.code = (data as { code?: string } | null)?.code;
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data as T;
}

export const abdmClient = {
  async getStatus(hospitalId?: string): Promise<AbdmStatusDto> {
    const qs = hospitalId ? `?hospitalId=${encodeURIComponent(hospitalId)}` : '';
    const res = await fetch(`/api/v1/abdm/status${qs}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    return readJsonOrThrow<AbdmStatusDto>(res);
  },

  async saveConfig(input: {
    hospitalId: string;
    hipId: string;
    hipName: string;
    facilityId: string;
    environment: 'sandbox' | 'production';
    callbackBaseUrl: string;
  }): Promise<{ ok: boolean; hospitalConfig: AbdmHospitalConfigDto }> {
    const res = await fetch('/api/v1/abdm/config', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow<{ ok: boolean; hospitalConfig: AbdmHospitalConfigDto }>(res);
  },

  async verifySandbox(hospitalId: string): Promise<{
    ok: boolean;
    status: string;
    verifiedAt: string;
    httpStatus?: number;
    message: string;
    missingEnvVars?: string[];
  }> {
    const res = await fetch('/api/v1/abdm/verify-sandbox', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ hospitalId }),
    });
    const data = await res.json().catch(() => null);
    if (!data) {
      throw new Error(`ABDM verification returned unexpected HTTP ${res.status}.`);
    }
    return data as {
      ok: boolean;
      status: string;
      verifiedAt: string;
      httpStatus?: number;
      message: string;
      missingEnvVars?: string[];
    };
  },

  async validateFhirBundle(
    hospitalId: string,
    bundle: FhirR4Bundle
  ): Promise<{
    ok: boolean;
    validation: FhirValidationResult;
    validatorScope: string;
    nhaValidatorConnected: boolean;
  }> {
    const res = await fetch('/api/v1/abdm/validate-fhir', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ hospitalId, bundle }),
    });
    return readJsonOrThrow(res);
  },
};
