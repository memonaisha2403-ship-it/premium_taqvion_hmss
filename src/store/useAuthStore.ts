import { create } from 'zustand';
import { api } from '../api';
import {
  flushSyncNow,
  startAuthenticatedCloudSync,
  stopAuthenticatedCloudSync,
  syncLocalChangesToServerNow,
} from '../api/cloudSync';
import { saveStoredSession } from '../api/store';
import type { LanguageCode, PermissionCode, SessionContext } from '../types/auth';

interface AuthState {
  session: SessionContext | null;
  language: LanguageCode;
  sidebarCollapsed: boolean;
  login: (email: string, password: string) => SessionContext;
  loginAsync: (email: string, password: string) => Promise<SessionContext>;
  loginPatientOtp: (mobile: string, otpCode: string) => SessionContext;
  logout: (reason?: string) => void;
  switchRole: (roleId: string) => void;
  switchBranch: (branchId: string) => void;
  switchHospital: (tenantId: string, hospitalId?: string) => void;
  setLanguage: (lang: LanguageCode) => void;
  toggleSidebar: () => void;
  can: (permission: PermissionCode) => boolean;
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

  loginAsync: async (email, password) => {
    const normEmail = email.trim().toLowerCase();

    // Flush any pending writes (e.g. newly onboarded hospital tenant) before authenticating
    await flushSyncNow();

    let authRejected = false;
    try {
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normEmail, password }),
      });

      if (res.ok) {
        const body = (await res.json()) as { session?: SessionContext; accessToken?: string };
        if (body.session) {
          const session: SessionContext = {
            ...body.session,
            sessionToken: body.accessToken ?? body.session.sessionToken,
          };
          saveStoredSession(session);
          // Connect authenticated SSE + pull authoritative tenant-scoped server snapshot
          await startAuthenticatedCloudSync(session.sessionToken);
          set({ session });
          return session;
        }
      }

      if (res.status === 403) {
        const errBody = (await res.json().catch(() => ({}))) as { message?: string };
        authRejected = true;
        throw new Error(errBody.message || 'Access denied for this account.');
      }

      if (res.status === 401) {
        const errBody = (await res.json().catch(() => ({}))) as { message?: string };
        // If this browser created a valid account locally that hasn't reached the server yet,
        // verify it locally and immediately push/merge it to the server.
        try {
          const localSession = api.auth.login(normEmail, password);
          void syncLocalChangesToServerNow();
          set({ session: localSession });
          return localSession;
        } catch {
          authRejected = true;
          throw new Error(errBody.message || 'Invalid email or password.');
        }
      }
    } catch (err) {
      if (authRejected) {
        throw err;
      }
    }

    // Offline / static-host fallback
    const session = api.auth.login(normEmail, password);
    set({ session });
    return session;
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
