import type { LanguageCode } from './auth';
import type { BaseEntity, MoneyPaise } from './common';
import type { DayOfWeek, ScheduleSession } from './opd';
import type { DrugScheduleClass } from './pharmacy';

export type TeleconsultStatus =
  | 'booked'
  | 'patient_waiting'
  | 'in_consultation'
  | 'completed'
  | 'no_show'
  | 'cancelled'
  | 'technical_failure';

export interface TeleconsultSchedule extends BaseEntity {
  hospitalId: string;
  branchId: string;
  doctorId: string;
  doctorName: string;
  departmentName: string;
  workingDays: DayOfWeek[];
  sessions: ScheduleSession[];
  slotLengthMinutes: number;
  maxSlotsPerSession: number;
  teleconsultServiceId: string;
  feePaise: MoneyPaise;
  isActive: boolean;
}

export interface TeleconsultPreConsent {
  version: string;
  language: LanguageCode;
  acceptedAt: string;
  acceptedByUserId: string;
  acceptedByName: string;
  statement: string;
}

export interface TeleconsultIdentityCheck {
  confirmedAt: string;
  confirmedByDoctorId: string;
  confirmedByDoctorName: string;
  confirmedName: string;
  confirmedAgeYears: number;
  confirmedUhid: string;
}

export interface TeleconsultPolicyRule {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  valueText: string;
  isUnverified: true;
}

export interface TeleconsultPolicyConfig extends BaseEntity {
  hospitalId: string;
  recordingAllowedByTenant: boolean;
  allowFirstConsultRoutine: boolean;
  maxFollowUpGapDays: number;
  restrictedDrugClasses: DrugScheduleClass[];
  requirePreVisitPayment: boolean;
  legalDisclaimer: string;
  rules: TeleconsultPolicyRule[];
}

export interface TeleconsultChatMessage extends BaseEntity {
  teleconsultId: string;
  senderUserId: string;
  senderName: string;
  senderRole: 'doctor' | 'patient';
  message: string;
  sentAt: string;
}

export interface TeleconsultSharedFile extends BaseEntity {
  teleconsultId: string;
  uploadedByUserId: string;
  uploadedByName: string;
  uploadedByRole: 'doctor' | 'patient';
  kind: 'lab_report' | 'rad_report' | 'image' | 'document';
  title: string;
  refId?: string;
  mimeType?: string;
  sizeBytes?: number;
  summary: string;
  sharedAt: string;
}

export interface TeleconsultNotification extends BaseEntity {
  teleconsultId: string;
  recipientUserId: string;
  recipientPatientId: string;
  kind: 'reminder' | 'doctor_ready' | 'missed_call' | 'technical_failure';
  title: string;
  message: string;
  createdForDate: string;
  readAt?: string;
}

export interface TeleconsultSession extends BaseEntity {
  hospitalId: string;
  branchId: string;
  appointmentId: string;
  appointmentType: 'teleconsultation';
  roomCode: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  patientAgeYears: number;
  patientMobile: string;
  doctorId: string;
  doctorName: string;
  departmentName: string;
  scheduledDate: string; // YYYY-MM-DD
  slotTime: string;      // HH:mm
  bookingSource: 'portal' | 'reception';
  chiefComplaint: string;
  status: TeleconsultStatus;
  serviceId: string;
  feePaise: MoneyPaise;
  chargeId?: string;
  billId?: string;
  paymentId?: string;
  paymentStatus: 'pending' | 'paid';
  preConsultConsent?: TeleconsultPreConsent;
  identityCheck?: TeleconsultIdentityCheck;
  recordingEnabled: boolean;
  patientRecordingConsent: boolean;
  patientRecordingConsentAt?: string;
  patientJoinedAt?: string;
  doctorJoinedAt?: string;
  startedAt?: string;
  endedAt?: string;
  durationMinutes?: number;
  encounterId?: string;
  prescriptionId?: string;
  outcomeNotes?: string;
  cancellationReason?: string;
  videoProvider?: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready' | 'browser_room';
  doctorMeetingConfigId?: string;
  meetingRoomStatus?:
    | 'ready'
    | 'waiting_for_doctor'
    | 'waiting_previous_consultation'
    | 'room_pending'
    | 'not_configured'
    | 'disabled'
    | 'cancelled'
    | 'completed';
  meetingUrl?: string;
  meetingUrlEncrypted?: string;
  meetingId?: string;
  calendarEventId?: string;
  consultJoinUrl?: string;
  linkVersion?: number;
  meetingExpiresAt?: string;
  meetingCancelledAt?: string;
  meetingProviderStatus?: 'not_configured' | 'pending' | 'created' | 'failed' | 'cancelled';
  meetingProviderError?: string;
  roomLastError?: string;
  roomRetryCount?: number;
  whatsappNotifiedAt?: string;
  whatsappShareStatus?: 'not_shared' | 'message_prepared' | 'whatsapp_opened' | 'sharing_attempted' | 'manually_confirmed_sent';
  whatsappShareAttemptedAt?: string;
  whatsappShareAttemptedBy?: string;
}

export interface TeleconsultReportSummary {
  totalSessions: number;
  bookedCount: number;
  waitingCount: number;
  inConsultationCount: number;
  completedCount: number;
  noShowCount: number;
  cancelledCount: number;
  technicalFailureCount: number;
  noShowRatePercent: number;
  avgDurationMinutes: number;
  collectedRevenuePaise: MoneyPaise;
}

export type DoctorMeetingConfigStatus = 'configured' | 'disabled' | 'not_configured';

export type OrganizerAccountType = 'personal_gmail' | 'google_workspace' | 'unknown';

export type HostPermissionStatus =
  | 'not_configured'
  | 'verified'
  | 'organizer_info_available'
  | 'not_verified'
  | 'requires_attention';

export interface DoctorVideoMeetingConfigPublic {
  id: string | null;
  tenantId: string;
  hospitalId: string;
  branchId: string;
  branchName: string;
  doctorId: string;
  doctorName: string;
  departmentName: string;
  provider: 'google_meet_manual';
  maskedUrl: string;
  isActive: boolean;
  configStatus: DoctorMeetingConfigStatus;
  doctorGoogleEmail?: string;
  meetingOrganizerEmail?: string;
  organizerAccountType?: OrganizerAccountType;
  hostPermissionStatus?: HostPermissionStatus;
  hostPermissionMessage?: string;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
  createdByName?: string;
  updatedBy?: string;
  updatedByName?: string;
  canEdit: boolean;
  canReveal: boolean;
  canRemove: boolean;
}

export interface DoctorMeetingBookingStatus {
  doctorId: string;
  doctorName: string;
  departmentName: string;
  branchId: string;
  provider: 'google_meet_manual';
  providerLabel: string;
  configured: boolean;
  isActive: boolean;
  configStatus: DoctorMeetingConfigStatus;
  roomStatus: 'ready' | 'room_pending' | 'not_configured' | 'disabled';
  message: string;
  canConfigure: boolean;
}

export interface ResolvedDoctorMeetingResult {
  ok: boolean;
  provider: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready';
  configId?: string;
  state:
    | 'ready'
    | 'waiting_for_doctor'
    | 'waiting_previous_consultation'
    | 'not_configured'
    | 'disabled'
    | 'closed'
    | 'outside_window'
    | 'forbidden';
  meetingUrl?: string;
  maskedUrl?: string;
  message: string;
  recordingDisabledByDefault: boolean;
}
