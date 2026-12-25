import type { BaseEntity } from './common';

export type NursingNoteCategory = 'assessment' | 'care' | 'medication' | 'shift_note' | 'escalation';

export interface NursingNoteEntry extends BaseEntity {
  hospitalId: string;
  branchId: string;
  admissionId: string;
  patientId: string;
  patientName: string;
  bedCode: string;
  wardName: string;
  category: NursingNoteCategory;
  note: string;
  authorId: string;
  authorName: string;
  recordedAt: string;
}

export type NursingTaskStatus = 'pending' | 'in_progress' | 'completed';
export type NursingTaskPriority = 'low' | 'routine' | 'high' | 'stat';

export interface NursingTaskEntry extends BaseEntity {
  hospitalId: string;
  branchId: string;
  admissionId: string;
  patientId: string;
  patientName: string;
  bedCode: string;
  wardName: string;
  title: string;
  details?: string;
  priority: NursingTaskPriority;
  status: NursingTaskStatus;
  assignedToUserId?: string;
  assignedToName?: string;
  dueAt?: string;
  completedAt?: string;
  completedByName?: string;
}

export type WhatsAppTemplateKey =
  | 'patient_otp'
  | 'appointment_confirmation'
  | 'video_consultation_confirmation'
  | 'appointment_rescheduled'
  | 'appointment_cancelled'
  | 'appointment_reminder'
  | 'doctor_delay'
  | 'doctor_ready'
  | 'join_teleconsultation'
  | 'consultation_completed'
  | 'followup_reminder'
  | 'payment_confirmation'
  | 'prescription_available'
  | 'lab_report_available'
  | 'guest_invite'
  | 'guest_otp';

export type WhatsAppRecipientRole =
  | 'patient'
  | 'doctor'
  | 'reception'
  | 'admin'
  | 'staff'
  | 'guest'
  | 'external';

export type WhatsAppDeliveryStatus = 'queued' | 'sent' | 'delivered' | 'read' | 'failed';

export interface WhatsAppNotificationLog extends BaseEntity {
  hospitalId: string;
  branchId?: string;
  tenantId: string;
  idempotencyKey: string;
  templateKey: WhatsAppTemplateKey;
  templateName: string;
  recipientRole: WhatsAppRecipientRole;
  recipientName: string;
  recipientPhone: string;
  appointmentId?: string;
  teleconsultId?: string;
  messagePreview: string;
  status: WhatsAppDeliveryStatus;
  providerMessageId?: string;
  attempts: number;
  lastError?: string;
  lastAttemptAt?: string;
  deliveredAt?: string;
  readAt?: string;
}

export interface HospitalIntegrationPublicConfig {
  hospitalId: string;
  tenantId: string;
  whatsapp: {
    enabled: boolean;
    configured?: boolean;
    phoneNumberId: string;
    businessAccountId: string;
    apiVersion: string;
    senderName: string;
    receptionWhatsAppNumber: string;
    hasAccessToken: boolean;
    tokenLast4: string;
    webhookVerifyTokenSet: boolean;
    hasAppSecret?: boolean;
    otpTemplateName?: string;
    templateLanguage?: string;
    consultLinkExpiryHours?: number;
    enableReminders?: boolean;
    enableCancellationAlerts?: boolean;
    enableRescheduleAlerts?: boolean;
    allowManualResend?: boolean;
    whatsappShareEnabled?: boolean;
    videoConsultEnabled?: boolean;
    defaultCountryCode?: string;
    patientJoinBeforeMinutes?: number;
    doctorJoinBeforeMinutes?: number;
    allowReceptionJoin?: boolean;
    allowRescheduling?: boolean;
    enableWaitingRoom?: boolean;
    customShareTemplates?: {
      en?: string;
      hi?: string;
      gu?: string;
    };
    templates: Record<WhatsAppTemplateKey, string>;
    source: 'hospital' | 'env' | 'none';
    updatedAt?: string;
  };
  google: {
    connected: boolean;
    accountEmail: string;
    calendarId: string;
    hasClientId: boolean;
    hasClientSecret: boolean;
    hasRefreshToken: boolean;
    jitsiEnabled?: boolean;
    jitsiBaseUrl?: string;
    jitsiRecordingDisabled?: boolean;
    jitsiLiveStreamingDisabled?: boolean;
    allowedMeetingDomains?: string[];
    videoProviderMode: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready';
    videoProviderStatus?: 'ready' | 'not_configured' | 'future';
    source: 'hospital' | 'env' | 'none';
    lastConnectedAt?: string;
    updatedAt?: string;
  };
}

export interface DoctorAvailabilityState {
  doctorId: string;
  doctorName: string;
  tenantId: string;
  branchId: string;
  status: 'available' | 'in_consultation' | 'break' | 'offline';
  updatedAt: string;
}

export type GuestApprovalStatus = 'pending_verification' | 'waiting_approval' | 'approved' | 'denied';

export interface GuestConsultInvite {
  id: string;
  tenantId: string;
  hospitalId: string;
  branchId: string;
  appointmentId: string;
  teleconsultId?: string;
  tokenHash: string;
  trackingTokenHash: string;
  guestName: string;
  guestPhoneE164: string;
  guestWhatsAppE164: string;
  guestEmail?: string;
  doctorId: string;
  doctorName: string;
  departmentName: string;
  appointmentDate: string;
  slotTime: string;
  appointmentType: 'in_person' | 'teleconsultation';
  reason?: string;
  whatsappConsent: boolean;
  consentCapturedAt?: string;
  expiresAt: string;
  otpHash?: string;
  otpSalt?: string;
  otpExpiresAt?: string;
  otpAttempts: number;
  otpLastSentAt?: string;
  staffHandoffCode?: string;
  verifiedAt?: string;
  verifiedName?: string;
  checkedInAt?: string;
  doctorApprovalStatus: GuestApprovalStatus;
  approvedByDoctorId?: string;
  approvedByDoctorName?: string;
  approvedAt?: string;
  createdAt: string;
  updatedAt: string;
}

