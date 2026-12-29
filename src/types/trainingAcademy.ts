import type { BaseEntity } from './common';

export type TrainingGuideLanguage = 'en' | 'hi' | 'gu';

export type TrainingResourceType = 'guide' | 'video' | 'manual';

export type TrainingGuideCategory =
  | 'patient_id'
  | 'opd_queue'
  | 'clinical_emr'
  | 'diagnostics'
  | 'pharmacy'
  | 'billing_qr'
  | 'ipd_discharge'
  | 'admin_compliance';

export interface TrainingLocalizedContent {
  title: string;
  summary: string;
  steps: string[];
}

/**
 * Tenant-isolated custom training guide, video, or manual managed by hospital admins.
 * Built-in default guides are read-only templates merged dynamically at read time.
 */
export interface TrainingGuideResource extends BaseEntity {
  hospitalId: string;
  resourceType: TrainingResourceType;
  category: TrainingGuideCategory;
  targetRoles: string[];
  estimatedMinutes: number;
  route?: string;
  externalUrl?: string;
  content: Record<TrainingGuideLanguage, TrainingLocalizedContent>;
  isCustom: boolean;
  isPublished: boolean;
}
