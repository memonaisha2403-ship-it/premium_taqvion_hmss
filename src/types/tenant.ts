import type { Address, BaseEntity, MoneyPaise } from './common';

export type SubscriptionStatus = 'trial' | 'active' | 'suspended';
export type TenantEdition = 'starter' | 'growth' | 'enterprise';

export type HmsModuleKey =
  | 'opd'
  | 'emr'
  | 'lab'
  | 'pharmacy'
  | 'store'
  | 'billing'
  | 'insurance'
  | 'ipd'
  | 'er_icu_ot'
  | 'support'
  | 'portal'
  | 'ai_assistant';

export interface Tenant extends BaseEntity {
  name: string;
  legalName: string;
  edition: TenantEdition;
  subscriptionStatus: SubscriptionStatus;
  primaryContactName: string;
  primaryContactEmail: string;
  primaryContactMobile: string;
  modules: Record<HmsModuleKey, boolean>;
  trialEndsAt?: string;
}

export interface LetterheadConfig {
  logoDataUrl?: string;
  headerTitle: string;
  headerSubtitle: string;
  registrationLine: string;
  footerLine: string;
  website?: string;
  primaryColor?: string;
  accentColor?: string;
  showLogoOnPortals?: boolean;
}

export interface Hospital extends BaseEntity {
  name: string;
  code: string;
  registrationNumber: string;
  gstin: string;
  phone: string;
  email: string;
  website?: string;
  address: Address;
  letterhead: LetterheadConfig;
}

export interface Branch extends BaseEntity {
  hospitalId: string;
  name: string;
  code: string;
  phone: string;
  email: string;
  address: Address;
  isMain: boolean;
  isActive: boolean;
}

export type DepartmentType = 'clinical' | 'diagnostic' | 'support' | 'administrative';

export interface Department extends BaseEntity {
  hospitalId: string;
  branchId: string;
  name: string;
  code: string;
  type: DepartmentType;
  headName?: string;
  isActive: boolean;
}

export type BedStatus =
  | 'available'
  | 'occupied'
  | 'reserved'
  | 'cleaning'
  | 'maintenance'
  | 'blocked';

export type WardType = 'general' | 'semi_private' | 'private' | 'icu' | 'nicu' | 'emergency';

export interface Bed extends BaseEntity {
  hospitalId: string;
  branchId: string;
  departmentId: string;
  wardName: string;
  wardType: WardType;
  roomNumber: string;
  bedCode: string;
  status: BedStatus;
  dailyRatePaise: MoneyPaise;
}

export type NumberingEntityType =
  | 'uhid'
  | 'bill'
  | 'opd_bill'
  | 'pharm_bill'
  | 'lab_bill'
  | 'ipd_bill'
  | 'receipt'
  | 'credit_note'
  | 'refund'
  | 'cashier_close'
  | 'claim'
  | 'lab_accession'
  | 'ipd'
  | 'er'
  | 'ot'
  | 'rad'
  | 'bb_unit'
  | 'cssd_cycle'
  | 'hk_task'
  | 'amb_trip'
  | 'mortuary'
  | 'grievance'
  | 'payroll';

export interface NumberingConfig extends BaseEntity {
  hospitalId: string;
  branchId: string;
  entityType: NumberingEntityType;
  prefix: string;
  financialYear: string;
  padding: number;
  nextSequence: number;
}
