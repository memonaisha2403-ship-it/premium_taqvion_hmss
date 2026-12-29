export type DemoAccountStatus = 'active' | 'inactive' | 'revoked';
export type DemoEffectiveStatus = 'active' | 'inactive' | 'expired' | 'revoked';

export type DemoValidityPreset =
  | '1d'
  | '3d'
  | '7d'
  | '15d'
  | '30d'
  | 'custom'
  | 'never';

export interface DemoPanelDefinition {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  category: 'Management' | 'Clinical' | 'Diagnostics' | 'Operations' | 'Support' | 'Patient';
  backingRoleCode: string;
  backingUserId: string;
  defaultRoute: string;
  allowedRoutePrefixes: string[];
  extraPermissions?: string[];
}

export interface DemoAccountSummary {
  id: string;
  clientName: string;
  organizationName: string;
  email: string;
  contactNumber: string;
  allowedPanels: string[];
  status: DemoAccountStatus;
  effectiveStatus: DemoEffectiveStatus;
  expiresAt: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  notes: string;
  activeSessionCount: number;
}

export interface DemoAuditLogEntry {
  id: string;
  demoAccountId: string | null;
  clientEmail: string;
  clientName?: string;
  action:
    | 'account_created'
    | 'account_updated'
    | 'permissions_updated'
    | 'validity_extended'
    | 'password_reset'
    | 'account_disabled'
    | 'account_enabled'
    | 'account_revoked'
    | 'account_deleted'
    | 'login_success'
    | 'login_failed'
    | 'logout'
    | 'panel_access'
    | 'panel_switch'
    | 'access_denied';
  panel?: string;
  actorName: string;
  details: string;
  timestamp: string;
}

export interface DemoDashboardStats {
  totalAccounts: number;
  activeAccounts: number;
  expiredAccounts: number;
  inactiveOrRevokedAccounts: number;
  activeSessions: number;
  expiringSoonAccounts: number;
}

export interface GeneratedDemoCredentials {
  account: DemoAccountSummary;
  password: string;
  loginUrl: string;
}
