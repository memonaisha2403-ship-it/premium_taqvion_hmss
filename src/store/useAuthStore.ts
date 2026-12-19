import { create } from 'zustand';
import { api } from '../api';
import type { LanguageCode, PermissionCode, SessionContext } from '../types/auth';

interface AuthState {
  session: SessionContext | null;
  language: LanguageCode;
  sidebarCollapsed: boolean;
  login: (email: string, password: string) => SessionContext;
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

  loginPatientOtp: (mobile, otpCode) => {
    const session = api.patientPortal.verifyDemoOtpLogin(mobile, otpCode);
    set({ session });
    return session;
  },

  logout: (reason) => {
    api.auth.logout(get().session, reason);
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
