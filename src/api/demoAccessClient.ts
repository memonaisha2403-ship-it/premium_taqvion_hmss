import { getStoredSession } from './store';
import type { SessionContext } from '../types/auth';
import type {
  DemoAccountStatus,
  DemoAccountSummary,
  DemoAuditLogEntry,
  DemoDashboardStats,
  DemoPanelDefinition,
  DemoValidityPreset,
} from '../types/demoAccess';

export interface DemoLoginResponse {
  accessToken: string;
  expiresAt: string;
  demoAccount: DemoAccountSummary;
  authorizedPanels: DemoPanelDefinition[];
  activePanelId: string;
  landingRoute: string;
  session: SessionContext;
}

export interface DemoMeResponse {
  demoAccount: DemoAccountSummary;
  authorizedPanels: DemoPanelDefinition[];
  activePanelId: string;
  session: SessionContext;
}

export interface DemoAdminListResponse {
  accounts: DemoAccountSummary[];
  stats: DemoDashboardStats;
  panelCatalog: DemoPanelDefinition[];
}

export interface DemoAdminDetailResponse {
  account: DemoAccountSummary;
  auditLogs: DemoAuditLogEntry[];
  activeSessions: {
    id: string;
    activePanelId: string;
    createdAt: string;
    expiresAt: string;
    lastSeenAt: string;
    userAgent: string;
  }[];
}

export interface CreateDemoAccountPayload {
  clientName: string;
  organizationName?: string;
  email: string;
  contactNumber?: string;
  autoGeneratePassword?: boolean;
  password?: string;
  validityPreset: DemoValidityPreset;
  customExpiresAt?: string | null;
  allowedPanels: string[];
  status?: DemoAccountStatus;
  notes?: string;
}

export interface GeneratedDemoAccountResponse {
  account: DemoAccountSummary;
  password: string;
  loginUrl: string;
}

export class DemoApiError extends Error {
  code: string;
  status: number;
  constructor(message: string, code = 'ERROR', status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function getBearerToken(overrideToken?: string): string | null {
  if (overrideToken) return overrideToken;
  return getStoredSession()?.sessionToken ?? null;
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  overrideToken?: string
): Promise<T> {
  const token = getBearerToken(overrideToken);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(url, {
    ...options,
    headers,
    cache: 'no-store',
  });

  const ct = res.headers.get('content-type') || '';
  const isJson = ct.includes('application/json');
  const data = isJson ? await res.json().catch(() => null) : null;

  if (!res.ok) {
    const msg =
      (data as { message?: string } | null)?.message ||
      (res.status === 401
        ? 'Your demo session has expired. Please log in again.'
        : res.status === 403
          ? 'You do not have permission to perform this action.'
          : `Request failed (HTTP ${res.status}).`);
    const code = (data as { code?: string } | null)?.code || 'HTTP_ERROR';
    throw new DemoApiError(msg, code, res.status);
  }

  if (!isJson || data === null) {
    throw new DemoApiError(
      'Received an invalid response from the server. Please refresh and try again.',
      'INVALID_RESPONSE',
      res.status || 502
    );
  }

  return data as T;
}

export const demoAccessClient = {
  // Public / Demo client auth
  login(email: string, password: string): Promise<DemoLoginResponse> {
    return requestJson<DemoLoginResponse>('/api/demo/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  logout(token?: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(
      '/api/demo/auth/logout',
      { method: 'POST' },
      token
    );
  },

  me(token?: string): Promise<DemoMeResponse> {
    return requestJson<DemoMeResponse>('/api/demo/auth/me', { method: 'GET' }, token);
  },

  authorizedPanels(token?: string): Promise<{
    panels: DemoPanelDefinition[];
    activePanelId: string;
    expiresAt: string | null;
  }> {
    return requestJson('/api/demo/authorized-panels', { method: 'GET' }, token);
  },

  switchPanel(
    panelId: string,
    token?: string
  ): Promise<{
    activePanelId: string;
    panel?: DemoPanelDefinition;
    defaultRoute?: string;
    session: SessionContext;
  }> {
    return requestJson(
      '/api/demo/auth/switch-panel',
      {
        method: 'POST',
        body: JSON.stringify({ panelId }),
      },
      token
    );
  },

  // Founder / Super Admin management
  async listAccounts(): Promise<DemoAdminListResponse> {
    const data = await requestJson<Partial<DemoAdminListResponse>>('/api/admin/demo-accounts', {
      method: 'GET',
    });
    const rawStats = data?.stats;
    return {
      accounts: Array.isArray(data?.accounts) ? data.accounts : [],
      stats: {
        totalAccounts: typeof rawStats?.totalAccounts === 'number' ? rawStats.totalAccounts : 0,
        activeAccounts: typeof rawStats?.activeAccounts === 'number' ? rawStats.activeAccounts : 0,
        expiredAccounts: typeof rawStats?.expiredAccounts === 'number' ? rawStats.expiredAccounts : 0,
        inactiveOrRevokedAccounts:
          typeof rawStats?.inactiveOrRevokedAccounts === 'number'
            ? rawStats.inactiveOrRevokedAccounts
            : 0,
        activeSessions: typeof rawStats?.activeSessions === 'number' ? rawStats.activeSessions : 0,
        expiringSoonAccounts:
          typeof rawStats?.expiringSoonAccounts === 'number' ? rawStats.expiringSoonAccounts : 0,
      },
      panelCatalog: Array.isArray(data?.panelCatalog) ? data.panelCatalog : [],
    };
  },

  async listAuditLogs(): Promise<{ auditLogs: DemoAuditLogEntry[] }> {
    const data = await requestJson<{
      auditLogs?: DemoAuditLogEntry[];
      logs?: DemoAuditLogEntry[];
    }>('/api/admin/demo-accounts-audit', {
      method: 'GET',
    });
    const list = Array.isArray(data?.auditLogs)
      ? data.auditLogs
      : Array.isArray(data?.logs)
        ? data.logs
        : [];
    return { auditLogs: list };
  },

  async getAccountDetail(id: string): Promise<DemoAdminDetailResponse> {
    const data = await requestJson<{
      account: DemoAccountSummary;
      auditLogs?: DemoAuditLogEntry[];
      logs?: DemoAuditLogEntry[];
      activeSessions?: DemoAdminDetailResponse['activeSessions'];
      sessions?: (DemoAdminDetailResponse['activeSessions'][number] & { isActive?: boolean })[];
    }>(`/api/admin/demo-accounts/${encodeURIComponent(id)}`, {
      method: 'GET',
    });
    if (!data?.account) {
      throw new DemoApiError('Demo account details could not be loaded.', 'INVALID_RESPONSE', 502);
    }
    const auditLogs = Array.isArray(data.auditLogs)
      ? data.auditLogs
      : Array.isArray(data.logs)
        ? data.logs
        : [];
    const activeSessions = Array.isArray(data.activeSessions)
      ? data.activeSessions
      : Array.isArray(data.sessions)
        ? data.sessions.filter((s) => s.isActive !== false)
        : [];
    return {
      account: data.account,
      auditLogs,
      activeSessions,
    };
  },

  createAccount(payload: CreateDemoAccountPayload): Promise<GeneratedDemoAccountResponse> {
    return requestJson<GeneratedDemoAccountResponse>('/api/admin/demo-accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAccount(
    id: string,
    patch: {
      clientName?: string;
      organizationName?: string;
      contactNumber?: string;
      notes?: string;
      allowedPanels?: string[];
    }
  ): Promise<{ account: DemoAccountSummary }> {
    return requestJson(`/api/admin/demo-accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  resetPassword(
    id: string,
    payload: { autoGeneratePassword?: boolean; password?: string }
  ): Promise<GeneratedDemoAccountResponse> {
    return requestJson<GeneratedDemoAccountResponse>(
      `/api/admin/demo-accounts/${encodeURIComponent(id)}/reset-password`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  extendValidity(
    id: string,
    payload: { validityPreset: DemoValidityPreset; customExpiresAt?: string | null }
  ): Promise<{ account: DemoAccountSummary }> {
    return requestJson(`/api/admin/demo-accounts/${encodeURIComponent(id)}/extend`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  disableAccount(id: string): Promise<{ account: DemoAccountSummary }> {
    return requestJson(`/api/admin/demo-accounts/${encodeURIComponent(id)}/disable`, {
      method: 'POST',
    });
  },

  enableAccount(id: string): Promise<{ account: DemoAccountSummary }> {
    return requestJson(`/api/admin/demo-accounts/${encodeURIComponent(id)}/enable`, {
      method: 'POST',
    });
  },

  revokeAccount(id: string): Promise<{ account: DemoAccountSummary }> {
    return requestJson(`/api/admin/demo-accounts/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
    });
  },

  deleteAccount(id: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/admin/demo-accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
};
