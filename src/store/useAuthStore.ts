import { create } from 'zustand';
import { api } from '../api';
import {
  flushSyncNow,
  startAuthenticatedCloudSync,
  stopAuthenticatedCloudSync,
} from '../api/cloudSync';
import { demoAccessClient, DemoApiError } from '../api/demoAccessClient';
import {
  patientOtpClient,
  type PatientOtpProfileOption,
  type PatientOtpSendResponse,
} from '../api/patientOtpClient';
import { saveStoredSession } from '../api/store';
import type { LanguageCode, PermissionCode, SessionContext } from '../types/auth';

interface AuthState {
  session: SessionContext | null;
  language: LanguageCode;
  sidebarCollapsed: boolean;
  login: (email: string, password: string) => SessionContext;
  loginAsync: (identifier: string, password: string) => Promise<SessionContext>;
  demoLoginAsync: (email: string) => Promise<SessionContext>;
  demoCredentialLoginAsync: (
    email: string,
    password: string
  ) => Promise<{ session: SessionContext; landingRoute: string }>;
  switchDemoPanelAsync: (panelId: string) => Promise<{ session: SessionContext; defaultRoute: string }>;
  refreshDemoSessionAsync: () => Promise<{ ok: true; session: SessionContext } | { ok: false; message: string }>;
  setupFounderAsync: (email: string, password: string) => Promise<SessionContext>;
  changePasswordAsync: (currentPassword: string, newPassword: string) => Promise<void>;
  loginPatientOtp: (mobile: string, otpCode: string) => SessionContext;
  loginPatientPortalAsync: (params: {
    hospitalId: string;
    countryCode: string;
    mobile: string;
    uhid?: string;
    dob?: string;
  }) => Promise<
    | { ok: true; message: string; session: SessionContext }
    | { ok: false; code: string; message: string }
  >;
  sendPatientOtpAsync: (mobile: string) => Promise<PatientOtpSendResponse>;
  resendPatientOtpAsync: (mobile: string) => Promise<PatientOtpSendResponse>;
  verifyPatientOtpAsync: (params: {
    mobile: string;
    otp: string;
    challengeId?: string;
  }) => Promise<
    | { requiresSelection: true; selectionToken: string; message: string; profiles: PatientOtpProfileOption[] }
    | { requiresSelection: false; message: string; session: SessionContext }
  >;
  selectPatientProfileAsync: (params: {
    selectionToken: string;
    patientId: string;
  }) => Promise<{ message: string; session: SessionContext }>;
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
    return `Backend API is unreachable (HTTP ${status}). Please verify the server deployment and retry.`;
  }
  return `Service temporarily unavailable (HTTP ${status}). Please try again shortly or contact your administrator.`;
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
      code?: string;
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

    if (res.status >= 500 || parsed.data?.code === 'DATABASE_QUOTA_EXCEEDED' || parsed.data?.code === 'DATABASE_UNAVAILABLE') {
      throw new Error(
        parsed.data?.message ||
          'Database service is temporarily unavailable. Please contact your administrator.'
      );
    }

    throw new Error(parsed.data?.message || 'Invalid email/username or password.');
  },

  demoLoginAsync: async () => {
    throw new Error('Public demo auto-login has been disabled. Please sign in using Login for Demo View.');
  },

  demoCredentialLoginAsync: async (email, password) => {
    const res = await demoAccessClient.login(email.trim().toLowerCase(), password);
    const session: SessionContext = {
      ...res.session,
      sessionToken: res.accessToken,
      isDemoAccess: true,
    };
    saveStoredSession(session);
    await startAuthenticatedCloudSync(session.sessionToken, { forceOverwrite: true });
    set({ session });
    return { session, landingRoute: res.landingRoute };
  },

  switchDemoPanelAsync: async (panelId) => {
    const current = get().session;
    if (!current?.isDemoAccess || !current.sessionToken) {
      throw new Error('Active demo session required.');
    }
    const res = await demoAccessClient.switchPanel(panelId, current.sessionToken);
    const session: SessionContext = {
      ...res.session,
      sessionToken: current.sessionToken,
      isDemoAccess: true,
    };
    saveStoredSession(session);
    await startAuthenticatedCloudSync(session.sessionToken, { forceOverwrite: true });
    set({ session });
    return {
      session,
      defaultRoute: res.panel?.defaultRoute ?? res.defaultRoute ?? '/demo/panels',
    };
  },

  refreshDemoSessionAsync: async () => {
    const current = get().session;
    if (!current?.isDemoAccess || !current.sessionToken) {
      return { ok: false, message: 'Your demo session has expired. Please log in again.' };
    }
    try {
      const res = await demoAccessClient.me(current.sessionToken);
      const session: SessionContext = {
        ...res.session,
        sessionToken: current.sessionToken,
        isDemoAccess: true,
      };
      saveStoredSession(session);
      set({ session });
      return { ok: true, session };
    } catch (err) {
      const msg =
        err instanceof DemoApiError
          ? err.message
          : 'Your demo session has expired. Please log in again.';
      api.auth.logout(current, msg);
      stopAuthenticatedCloudSync();
      set({ session: null });
      return { ok: false, message: msg };
    }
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

  loginPatientPortalAsync: async (params) => {
    const res = await patientOtpClient.loginRegisteredPatient(params);
    if (!res.ok) {
      return { ok: false, code: res.error.code, message: res.error.message };
    }
    const session: SessionContext = {
      ...res.data.session,
      sessionToken: res.data.accessToken,
    };
    saveStoredSession(session);
    await startAuthenticatedCloudSync(session.sessionToken, { forceOverwrite: true });
    set({ session });
    return {
      ok: true,
      message: res.data.message,
      session,
    };
  },

  sendPatientOtpAsync: async (mobile) => {
    return patientOtpClient.sendOtp(mobile);
  },

  resendPatientOtpAsync: async (mobile) => {
    return patientOtpClient.resendOtp(mobile);
  },

  verifyPatientOtpAsync: async ({ mobile, otp, challengeId }) => {
    const res = await patientOtpClient.verifyOtp({ mobile, otp, challengeId });
    if (res.requiresSelection && res.selectionToken && res.profiles) {
      return {
        requiresSelection: true,
        selectionToken: res.selectionToken,
        message: res.message,
        profiles: res.profiles,
      };
    }
    if (!res.session) {
      throw new Error(res.message || 'Verification failed. Please try again.');
    }
    const session: SessionContext = {
      ...res.session,
      sessionToken: res.accessToken ?? res.session.sessionToken,
    };
    saveStoredSession(session);
    await startAuthenticatedCloudSync(session.sessionToken, { forceOverwrite: true });
    set({ session });
    return {
      requiresSelection: false,
      message: res.message || 'Verification successful. Opening your Patient Portal.',
      session,
    };
  },

  selectPatientProfileAsync: async ({ selectionToken, patientId }) => {
    const res = await patientOtpClient.selectProfile({ selectionToken, patientId });
    if (!res.session) {
      throw new Error(res.message || 'Verification failed. Please try again.');
    }
    const session: SessionContext = {
      ...res.session,
      sessionToken: res.accessToken ?? res.session.sessionToken,
    };
    saveStoredSession(session);
    await startAuthenticatedCloudSync(session.sessionToken, { forceOverwrite: true });
    set({ session });
    return {
      message: res.message || 'Verification successful. Opening your Patient Portal.',
      session,
    };
  },

  logout: (reason) => {
    const current = get().session;
    const token = current?.sessionToken;
    const isPatientPortal = current?.activeRoleCode === 'patient_portal';
    const isDemo = Boolean(current?.isDemoAccess);
    api.auth.logout(current, reason);
    if (token && typeof window !== 'undefined' && navigator.onLine) {
      if (isDemo) {
        void demoAccessClient.logout(token).catch(() => {});
      } else if (isPatientPortal) {
        void patientOtpClient.logout(token);
      } else {
        void flushSyncNow().finally(() => {
          void fetch('/api/v1/auth/logout', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          }).catch(() => {});
        });
      }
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
