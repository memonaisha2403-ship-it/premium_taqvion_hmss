import type { BaseEntity, MoneyPaise } from './common';
import type { LanguageCode } from './auth';

export type AiFeatureKey =
  | 'visit_note_draft'
  | 'chart_summary'
  | 'billing_anomaly'
  | 'no_show_risk'
  | 'owner_kpi_qa';

export type AiReviewerAction =
  | 'pending_review'
  | 'edited_signed'
  | 'reviewed_noted'
  | 'discarded';

export interface TenantAiConfig extends BaseEntity {
  features: Record<AiFeatureKey, boolean>;
  providerName: string;
  modelId: string;
  isMockProvider: boolean;
}

export interface AiSourceLink {
  label: string;
  recordType: 'patient' | 'encounter' | 'lab_report' | 'prescription' | 'admission' | 'bill' | 'kpi';
  recordId: string;
  route: string;
}

export interface AiInteractionLog extends BaseEntity {
  hospitalId: string;
  branchId: string;
  feature: AiFeatureKey;
  providerLabel: string;
  model: string;
  promptVersion: string;
  patientId?: string;
  encounterId?: string;
  inputSummary: string;
  outputText: string;
  sourceLinks: AiSourceLink[];
  isAiDraft: true;
  requiresClinicianSignoff: boolean;
  reviewerAction: AiReviewerAction;
  reviewerId?: string;
  reviewerName?: string;
  reviewedAt?: string;
  reviewNote?: string;
  linkedRecordId?: string;
  phiExcluded: boolean;
}

export interface ScheduledReportConfig extends BaseEntity {
  hospitalId: string;
  branchId: string;
  name: string;
  reportType: 'owner_kpi_summary' | 'data_quality_audit' | 'revenue_reconciliation';
  cadence: 'daily' | 'weekly' | 'monthly';
  format: 'csv' | 'pdf';
  recipients: string;
  lastRunAt?: string;
  isActive: boolean;
}

export interface PatientPortalPreferences {
  patientId: string;
  language: LanguageCode;
  largeText: boolean;
  lowBandwidth: boolean;
  updatedAt: string;
}

export interface OtpChallenge {
  id: string;
  mobile: string;
  otpCode: string;
  patientId: string;
  tenantId: string;
  expiresAt: string;
  verified: boolean;
}

export interface OwnerKpiDrillRow {
  id: string;
  label: string;
  secondary: string;
  metricDisplay: string;
  date?: string;
  route?: string;
}

export interface OwnerKpiMetric {
  id: string;
  title: string;
  category: 'Revenue' | 'Clinical & Bed' | 'OPD & Diagnostics' | 'Quality & People';
  value: number;
  formattedValue: string;
  unit: string;
  numeratorLabel: string;
  numeratorValue: number;
  denominatorLabel: string;
  denominatorValue: number;
  inclusionRules: string;
  requiredPermission: string;
  drilldownRestricted: boolean;
  drilldownRows: OwnerKpiDrillRow[];
}

export interface OwnerKpiSnapshot {
  tenantId: string;
  branchId: string;
  generatedAt: string;
  periodDays: number;
  kpis: OwnerKpiMetric[];
  departmentRevenue: { department: string; amountPaise: number; amountInr: number }[];
  doctorProductivity: { doctorName: string; encounters: number; billedPaise: number; billedInr: number }[];
  summaryTotals: {
    billedPaise: MoneyPaise;
    collectedPaise: MoneyPaise;
    occupancyPercent: number;
    alosDays: number;
    opdTotal: number;
    newPatients: number;
    repeatPatients: number;
    claimRejectionPercent: number;
    dischargeTurnaroundMins: number;
    labTatMins: number;
    opdWaitMins: number;
    pharmacyExpiryValuePaise: MoneyPaise;
    satisfactionScore: number;
    attendancePercent: number;
  };
}

export type DataQualityCategory = 'missing_fields' | 'orphan_charges' | 'stuck_statuses';

export interface DataQualityIssue {
  id: string;
  category: DataQualityCategory;
  severity: 'high' | 'medium' | 'low';
  entityType: string;
  entityId: string;
  recordRef: string;
  title: string;
  detail: string;
  recommendedAction: string;
  route: string;
}
