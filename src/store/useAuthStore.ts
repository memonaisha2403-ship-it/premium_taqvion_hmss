import { create } from 'zustand';
import { api } from '../api';
import {
  flushSyncNow,
  startAuthenticatedCloudSync,
  stopAuthenticatedCloudSync,
} from '../api/cloudSync';
import { saveStoredSession } from '../api/store';
import type { LanguageCode, PermissionCode, SessionContext } from '../types/auth';

interface AuthState {
  session: SessionContext | null;
  language: LanguageCode;
  sidebarCollapsed: boolean;
  login: (email: string, password: string) => SessionContext;
  loginAsync: (identifier: string, password: string) => Promise<SessionContext>;
  demoLoginAsync: (email: string) => Promise<SessionContext>;
  setupFounderAsync: (email: string, password: string) => Promise<SessionContext>;
  changePasswordAsync: (currentPassword: string, newPassword: string) => Promise<void>;
  loginPatientOtp: (mobile: string, otpCode: string) => SessionContext;
  logout: (reason?: string) => void;
  switchRole: (roleId: string) => void;
  switchBranch: (branchId: string) => void;
  switchHospital: (tenantId: string, hospitalId?: string) => void;
  setLanguage: (lang: LanguageCode) => void;
  toggleSidebar: () => void;
  can: (permission: PermissionCode) => boolean;
}

async function parseApiJson<T>(res: Response): Promise<{ isJson: boolean; data: T | null }> {
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    return { isJson: false, data: null };
  }
  try {
    return { isJson: true, data: (await res.json()) as T };
  } catch {
    return { isJson: false, data: null };
  }
}

function backendMissingMessage(status: number): string {
  if (status === 404 || status === 405 || status === 200) {
    return 'Backend server is not running on this URL. Static hosts like Vercel only serve the frontend — deploy the full backend server (e.g. Render, Railway, Cloud Run, or connect /api/v1) to enable sign-in and cross-device sync.';
  }
  return `Backend server unavailable (HTTP ${status}). Please check your server deployment and try again.`;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  session: api.auth.getStoredSession(),
  language: 'en',
  sidebarCollapsed: false,

  login: (email, password) => {
    const session = api.auth.login(email, password);
    set({ session });
    return session;
  },

  loginAsync: async (identifier, password) => {
    const normIdentifier = identifier.trim().toLowerCase();

    const res = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: normIdentifier, identifier: normIdentifier, password }),
    });

    const parsed = await parseApiJson<{
      session?: SessionContext;
      accessToken?: string;
      message?: string;
    }>(res);

    if (!parsed.isJson) {
      throw new Error(backendMissingMessage(res.status));
    }

    if (res.ok && parsed.data?.session) {
      const session: SessionContext = {
        ...parsed.data.session,
        sessionToken: parsed.data.accessToken ?? parsed.data.session.sessionToken,
      };
      saveStoredSession(session);
      await startAuthenticatedCloudSync(session.sessionToken);
      set({ session });
      return session;
    }

    throw new Error(parsed.data?.message || 'Invalid email/username or password.');
  },

  demoLoginAsync: async (email) => {
    const normEmail = email.trim().toLowerCase();
    const res = await fetch('/api/v1/auth/demo-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: normEmail }),
    });
    const parsed = await parseApiJson<{
      session?: SessionContext;
      accessToken?: string;
      message?: string;
    }>(res);
    if (!parsed.isJson) {
      throw new Error(backendMissingMessage(res.status));
    }
    if (!res.ok || !parsed.data?.session) {
      throw new Error(parsed.data?.message || 'Demo sign-in unavailable for this account.');
    }
    const session: SessionContext = {
      ...parsed.data.session,
      sessionToken: parsed.data.accessToken ?? parsed.data.session.sessionToken,
    };
    saveStoredSession(session);
    await startAuthenticatedCloudSync(session.sessionToken);
    set({ session });
    return session;
  },

  setupFounderAsync: async (email, password) => {
    const res = await fetch('/api/v1/auth/founder-setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
    });
    const parsed = await parseApiJson<{
      session?: SessionContext;
      accessToken?: string;
      message?: string;
    }>(res);
    if (!parsed.isJson) {
      throw new Error(backendMissingMessage(res.status));
    }
    if (!res.ok || !parsed.data?.session) {
      throw new Error(parsed.data?.message || 'Founder setup failed.');
    }
    const session: SessionContext = {
      ...parsed.data.session,
      sessionToken: parsed.data.accessToken ?? parsed.data.session.sessionToken,
    };
    saveStoredSession(session);
    await startAuthenticatedCloudSync(session.sessionToken);
    set({ session });
    return session;
  },

  changePasswordAsync: async (currentPassword, newPassword) => {
    const current = get().session;
    if (!current?.sessionToken) {
      throw new Error('Active authenticated session required.');
    }
    const res = await fetch('/api/v1/auth/change-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${current.sessionToken}`,
      },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      throw new Error(body.message || 'Unable to change password.');
    }
    const updated = api.auth.markPasswordChanged(current);
    set({ session: updated });
  },

  loginPatientOtp: (mobile, otpCode) => {
    const session = api.patientPortal.verifyDemoOtpLogin(mobile, otpCode);
    set({ session });
    return session;
  },

  logout: (reason) => {
    const current = get().session;
    const token = current?.sessionToken;
    api.auth.logout(current, reason);
    if (token && typeof window !== 'undefined' && navigator.onLine) {
      void flushSyncNow().finally(() => {
        void fetch('/api/v1/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => {});
      });
    }
    stopAuthenticatedCloudSync();
    set({ session: null });
  },

  switchRole: (roleId) => {
    const current = get().session;
    if (!current) return;
    const updated = api.auth.switchRole(current, roleId);
    set({ session: updated });
  },

  switchBranch: (branchId) => {
    const current = get().session;
    if (!current) return;
    const updated = api.auth.switchBranch(current, branchId);
    set({ session: updated });
  },

  switchHospital: (tenantId, hospitalId) => {
    const current = get().session;
    if (!current) return;
    const updated = api.auth.switchHospital(current, tenantId, hospitalId);
    set({ session: updated });
  },

  setLanguage: (language) => set({ language }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

  can: (permission) => {
    const sess = get().session;
    return sess ? sess.permissions.includes(permission) : false;
  },
}));
