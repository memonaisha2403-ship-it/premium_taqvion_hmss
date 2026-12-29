import type { BaseEntity } from './common';

export type PermissionAction =
  | 'view'
  | 'create'
  | 'update'
  | 'approve'
  | 'sign'
  | 'export'
  | 'print';

export type PermissionResource =
  | 'platform_tenants'
  | 'platform_isolation'
  | 'hospitals'
  | 'branches'
  | 'departments'
  | 'beds'
  | 'users'
  | 'roles'
  | 'services'
  | 'numbering'
  | 'letterhead'
  | 'audit'
  | 'break_glass'
  | 'patients'
  | 'appointments'
  | 'opd_reports'
  | 'clinical_notes'
  | 'emr_templates'
  | 'prescriptions'
  | 'lab'
  | 'pharmacy'
  | 'store'
  | 'billing'
  | 'insurance'
  | 'ipd'
  | 'er'
  | 'icu'
  | 'ot'
  | 'radiology'
  | 'blood_bank'
  | 'cssd'
  | 'dietary'
  | 'housekeeping'
  | 'biomedical'
  | 'ambulance'
  | 'mortuary'
  | 'infection_control'
  | 'quality'
  | 'grievance'
  | 'hr_payroll'
  | 'patient_portal'
  | 'owner_analytics'
  | 'data_quality'
  | 'ai_assistant'
  | 'telemedicine'
  | 'compliance_hardening';

export type PermissionCode = `${PermissionResource}.${PermissionAction}`;

export interface Permission {
  code: PermissionCode;
  resource: PermissionResource;
  action: PermissionAction;
  label: string;
}

export interface Role extends BaseEntity {
  code: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: PermissionCode[];
}

export interface User extends BaseEntity {
  fullName: string;
  email: string;
  username?: string;
  mobile: string;
  passwordDemo: string;
  designation: string;
  departmentName?: string;
  isSuperAdmin: boolean;
  isActive: boolean;
  isDemoAccount?: boolean;
  passwordResetRequired?: boolean;
  lastPasswordResetAt?: string;
}

export type MembershipStatus = 'active' | 'inactive' | 'revoked';

export interface Membership extends BaseEntity {
  userId: string;
  hospitalId: string;
  branchId: string;
  allowedBranchIds: string[];
  roleIds: string[];
  isActive: boolean;
  status?: MembershipStatus;
  revokedAt?: string;
  revokedReason?: string;
  departmentName?: string;
}

export interface HospitalMembershipSummary {
  membershipId: string;
  tenantId: string;
  tenantName: string;
  hospitalId: string;
  hospitalName: string;
  branchId: string;
  roleIds: string[];
}

export interface SessionContext {
  userId: string;
  userName: string;
  userEmail: string;
  tenantId: string;
  hospitalId: string;
  branchId: string;
  allowedBranchIds: string[];
  activeRoleId: string;
  activeRoleCode: string;
  activeRoleName: string;
  availableRoleIds: string[];
  permissions: PermissionCode[];
  isSuperAdmin: boolean;
  loginAt: string;
  sessionToken?: string;
  availableHospitals?: HospitalMembershipSummary[];
  passwordResetRequired?: boolean;
  isDemoAccess?: boolean;
  demoAccountId?: string;
  demoClientName?: string;
  demoOrganizationName?: string;
  demoActivePanel?: string;
  demoAllowedPanels?: string[];
  demoExpiresAt?: string | null;
}

export type LanguageCode = 'en' | 'hi' | 'gu';
