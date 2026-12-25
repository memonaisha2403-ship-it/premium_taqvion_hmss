import type { SessionContext } from '../types/auth';
import type {
  GuestApprovalStatus,
  HospitalIntegrationPublicConfig,
  WhatsAppNotificationLog,
  WhatsAppRecipientRole,
  WhatsAppTemplateKey,
} from '../types/integrations';
import { getAuthToken } from './cloudSync';
import { getDb, persistDb } from './store';

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getAuthToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(extra ?? {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function readJsonOrThrow<T>(res: Response): Promise<T> {
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    const err = new Error(
      (data as { message?: string } | null)?.message || `Request failed (HTTP ${res.status})`
    ) as Error & { code?: string; status?: number };
    err.code = (data as { code?: string } | null)?.code;
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export interface PublicHospitalSummary {
  id: string;
  tenantId: string;
  name: string;
  city?: string;
  logoDataUrl?: string;
}

export const integrationsClient = {
  async listPublicHospitals(): Promise<PublicHospitalSummary[]> {
    const res = await fetch('/api/v1/auth/public-hospitals', { cache: 'no-store' });
    const data = await readJsonOrThrow<{ hospitals: PublicHospitalSummary[] }>(res);
    return data.hospitals ?? [];
  },

  async registerPatientAccount(input: {
    hospitalId: string;
    fullName: string;
    mobile: string;
    email: string;
    password: string;
    gender: 'male' | 'female' | 'other';
    ageYears: number;
  }): Promise<{
    token: string;
    user: Record<string, unknown>;
    membership: Record<string, unknown>;
    role: Record<string, unknown>;
    patient: Record<string, unknown>;
  }> {
    const res = await fetch('/api/v1/auth/patient-register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async getConfig(hospitalId: string): Promise<HospitalIntegrationPublicConfig> {
    const res = await fetch(
      `/api/v1/integrations/config?hospitalId=${encodeURIComponent(hospitalId)}`,
      { headers: authHeaders(), cache: 'no-store' }
    );
    return readJsonOrThrow<HospitalIntegrationPublicConfig>(res);
  },

  async saveGoogleConfig(input: {
    hospitalId: string;
    accountEmail?: string;
    calendarId?: string;
    clientId?: string;
    clientSecret?: string;
    refreshToken?: string;
    jitsiEnabled?: boolean;
    jitsiBaseUrl?: string;
    jitsiRecordingDisabled?: boolean;
    jitsiLiveStreamingDisabled?: boolean;
    videoProviderMode?: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready';
    disconnect?: boolean;
  }): Promise<HospitalIntegrationPublicConfig> {
    const res = await fetch('/api/v1/integrations/google', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow<HospitalIntegrationPublicConfig>(res);
  },

  async testVideoConfig(input: {
    hospitalId: string;
    provider?: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready';
    jitsiBaseUrl?: string;
  }): Promise<{
    ok: boolean;
    provider: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready';
    status: 'ready' | 'not_configured' | 'future';
    message: string;
    checkedUrl?: string;
    allowedDomains?: string[];
  }> {
    const res = await fetch('/api/v1/integrations/video/test', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async getConsultJoinInfo(token: string): Promise<{
    ok: boolean;
    hospital: { id: string; name: string; phone?: string; logoDataUrl?: string };
    patientName?: string;
    doctorName: string;
    departmentName: string;
    appointmentDate: string;
    slotTime: string;
    appointmentCode: string;
    appointmentStatus?: string;
    provider: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready';
    sessionStatus: string;
    doctorJoined?: boolean;
    consultationEnded?: boolean;
    waitingForDoctor: boolean;
    waitingReason?: string;
    meetingReadyToJoin?: boolean;
    requiresConsent: boolean;
    consentAccepted: boolean;
    recordingDisabledByDefault: boolean;
    expiresAt: string;
  }> {
    const res = await fetch(`/api/v1/public/consult/join/${encodeURIComponent(token)}`, {
      cache: 'no-store',
    });
    return readJsonOrThrow(res);
  },

  async acceptConsultJoinConsent(input: {
    token: string;
    consentAccepted: boolean;
    viewerName?: string;
  }): Promise<{
    ok: boolean;
    provider: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready';
    meetingUrl?: string;
    meetingReleased?: boolean;
    waitingForDoctor?: boolean;
    waitingReason?: string;
    message?: string;
    recordingDisabledByDefault: boolean;
  }> {
    const res = await fetch(`/api/v1/public/consult/join/${encodeURIComponent(input.token)}/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        consentAccepted: input.consentAccepted,
        viewerName: input.viewerName,
      }),
    });
    return readJsonOrThrow(res);
  },

  async generateVideoMeeting(input: {
    hospitalId: string;
    teleconsultId: string;
    appointmentId?: string;
    provider?: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual';
    manualUrl?: string;
    forceRegenerate?: boolean;
    summary: string;
    description?: string;
    startIso: string;
    durationMinutes?: number;
    attendeeEmails?: string[];
  }): Promise<{
    ok: boolean;
    provider: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual';
    meetingId?: string;
    meetingUrl: string;
    maskedUrl?: string;
    doctorMeetingConfigId?: string;
    roomStatus?: string;
    calendarEventId?: string;
    consultJoinUrl?: string;
    patientJoinUrl?: string;
    doctorJoinPath?: string;
    status: string;
    expiresAt?: string;
    reused?: boolean;
    recordingDisabledByDefault?: boolean;
  }> {
    const res = await fetch('/api/v1/telemedicine/meeting/generate', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    const out = await readJsonOrThrow<{
      ok: boolean;
      provider: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual';
      meetingId?: string;
      meetingUrl: string;
      maskedUrl?: string;
      doctorMeetingConfigId?: string;
      roomStatus?: string;
      calendarEventId?: string;
      consultJoinUrl?: string;
      patientJoinUrl?: string;
      doctorJoinPath?: string;
      status: string;
      expiresAt?: string;
      reused?: boolean;
      recordingDisabledByDefault?: boolean;
    }>(res);
    try {
      const db = getDb();
      const tc = db.teleconsultSessions.find((s) => s.id === input.teleconsultId);
      if (tc) {
        tc.videoProvider = out.provider;
        tc.meetingUrl = out.provider === 'google_meet_manual' ? undefined : (out.meetingUrl || undefined);
        if (out.doctorMeetingConfigId) tc.doctorMeetingConfigId = out.doctorMeetingConfigId;
        if (out.roomStatus) tc.meetingRoomStatus = out.roomStatus as typeof tc.meetingRoomStatus;
        tc.meetingId = out.meetingId;
        tc.calendarEventId = out.calendarEventId;
        tc.consultJoinUrl = out.consultJoinUrl;
        if (out.expiresAt) tc.meetingExpiresAt = out.expiresAt;
        tc.meetingProviderStatus = 'created';
        tc.meetingProviderError = undefined;
        tc.updatedAt = new Date().toISOString();
        tc.version = (tc.version || 1) + 1;
        persistDb(db);
      }
    } catch {
      // ignore local cache sync errors
    }
    return out;
  },

  async cancelVideoMeeting(input: {
    hospitalId: string;
    teleconsultId: string;
  }): Promise<{ ok: boolean; status: string }> {
    const res = await fetch('/api/v1/telemedicine/meeting/cancel', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    const out = await readJsonOrThrow<{ ok: boolean; status: string }>(res);
    try {
      const db = getDb();
      const tc = db.teleconsultSessions.find((s) => s.id === input.teleconsultId);
      if (tc) {
        tc.meetingUrl = undefined;
        tc.consultJoinUrl = undefined;
        tc.meetingProviderStatus = 'cancelled';
        tc.meetingCancelledAt = new Date().toISOString();
        tc.updatedAt = new Date().toISOString();
        tc.version = (tc.version || 1) + 1;
        persistDb(db);
      }
    } catch {
      // ignore local cache sync errors
    }
    return out;
  },

  async createGoogleMeetLink(input: {
    hospitalId: string;
    teleconsultId: string;
    summary: string;
    description?: string;
    startIso: string;
    durationMinutes?: number;
    attendeeEmails?: string[];
    googleAccessToken?: string;
  }): Promise<{
    meetingUrl: string;
    meetingId?: string;
    calendarEventId: string;
    provider: 'google_meet';
  }> {
    const res = await fetch('/api/v1/integrations/google/create-meet', {
      method: 'POST',
      headers: authHeaders(
        input.googleAccessToken ? { 'X-Google-Access-Token': input.googleAccessToken } : undefined
      ),
      body: JSON.stringify(input),
    });
    const out = await readJsonOrThrow<{
      meetingUrl: string;
      meetingId?: string;
      calendarEventId: string;
      provider: 'google_meet';
    }>(res);

    // Sync into local client DB cache immediately so UI reflects without waiting for poll
    try {
      const db = getDb();
      const tc = db.teleconsultSessions.find((s) => s.id === input.teleconsultId);
      if (tc) {
        tc.videoProvider = 'google_meet';
        tc.meetingUrl = out.meetingUrl;
        tc.meetingId = out.meetingId;
        tc.calendarEventId = out.calendarEventId;
        tc.meetingProviderStatus = 'created';
        tc.meetingProviderError = undefined;
        tc.updatedAt = new Date().toISOString();
        tc.version = (tc.version || 1) + 1;
        persistDb(db);
      }
    } catch {
      // ignore local cache sync errors
    }
    return out;
  },

  async saveWhatsAppConfig(input: {
    hospitalId: string;
    enabled: boolean;
    phoneNumberId?: string;
    businessAccountId?: string;
    apiVersion?: string;
    senderName?: string;
    receptionWhatsAppNumber?: string;
    accessToken?: string;
    webhookVerifyToken?: string;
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
    customShareTemplates?: { en?: string; hi?: string; gu?: string };
    templates?: Partial<Record<WhatsAppTemplateKey, string>>;
  }): Promise<HospitalIntegrationPublicConfig> {
    const res = await fetch('/api/v1/integrations/whatsapp', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow<HospitalIntegrationPublicConfig>(res);
  },

  async recordWhatsAppShareEvent(input: {
    hospitalId: string;
    teleconsultId: string;
    status: 'message_prepared' | 'whatsapp_opened' | 'sharing_attempted' | 'manually_confirmed_sent';
  }): Promise<{
    ok: boolean;
    teleconsultId: string;
    whatsappShareStatus: 'message_prepared' | 'whatsapp_opened' | 'sharing_attempted' | 'manually_confirmed_sent';
    whatsappShareAttemptedAt: string;
    whatsappShareAttemptedBy: string;
  }> {
    const res = await fetch('/api/v1/telemedicine/whatsapp-share-event', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async testWhatsAppConfig(hospitalId: string): Promise<{
    ok: boolean;
    status: 'configured' | 'not_configured';
    message: string;
  }> {
    const res = await fetch('/api/v1/integrations/whatsapp/test', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ hospitalId }),
    });
    return readJsonOrThrow(res);
  },

  async getAppointmentWhatsAppStatus(input: {
    hospitalId: string;
    appointmentId?: string;
    teleconsultId?: string;
  }): Promise<{
    ok: boolean;
    logs: {
      id: string;
      maskedPhone: string;
      templateName: string;
      templateKey: string;
      status: string;
      providerMessageId?: string;
      attempts: number;
      lastError?: string;
      technicalError?: string;
      sentAt: string;
      deliveredAt?: string;
      readAt?: string;
      sentBy?: string;
    }[];
  }> {
    const qs = new URLSearchParams({ hospitalId: input.hospitalId });
    if (input.appointmentId) qs.set('appointmentId', input.appointmentId);
    if (input.teleconsultId) qs.set('teleconsultId', input.teleconsultId);
    const res = await fetch(`/api/v1/telemedicine/whatsapp-status?${qs.toString()}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    return readJsonOrThrow(res);
  },

  async sendWhatsAppToAnyNumber(input: {
    hospitalId: string;
    branchId?: string;
    templateKey: WhatsAppTemplateKey;
    recipientRole: WhatsAppRecipientRole;
    recipientName: string;
    recipientPhone: string;
    consentConfirmed: boolean;
    appointmentId?: string;
    teleconsultId?: string;
    variables: Record<string, string>;
  }): Promise<{ log: WhatsAppNotificationLog; delivered: boolean; deduplicated?: boolean }> {
    const res = await fetch('/api/v1/integrations/whatsapp/send-any', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async getPublicHospitalDoctors(
    hospitalId: string,
    date?: string
  ): Promise<{
    hospital: {
      id: string;
      name: string;
      phone: string;
      email: string;
      website: string;
      city: string;
      state: string;
      logoDataUrl?: string;
    };
    branches: { id: string; name: string; code: string }[];
    doctors: {
      doctorId: string;
      fullName: string;
      departmentName: string;
      canonicalServiceLabel?: string;
      designation: string;
      supportsOnline: boolean;
      hasVideoSchedule?: boolean;
      ineligibilityReason?: string;
      consultationFeePaise: number;
      slots: { time: string; available: boolean }[];
    }[];
  }> {
    const qs = date ? `?date=${encodeURIComponent(date)}` : '';
    const res = await fetch(`/api/v1/public/hospitals/${encodeURIComponent(hospitalId)}/doctors${qs}`, {
      cache: 'no-store',
    });
    return readJsonOrThrow(res);
  },

  async createPublicAppointment(input: {
    fullName: string;
    countryCode: string;
    mobile: string;
    whatsappNumber: string;
    email?: string;
    hospitalId: string;
    doctorId: string;
    departmentName?: string;
    appointmentDate: string;
    slotTime: string;
    appointmentType: 'in_person' | 'teleconsultation';
    reason?: string;
    whatsappConsent: boolean;
  }): Promise<{
    appointmentId: string;
    appointmentCode: string;
    teleconsultId?: string;
    status: string;
    hospital: { id: string; name: string; phone: string; logoDataUrl?: string };
    doctorName: string;
    departmentName: string;
    appointmentDate: string;
    slotTime: string;
    appointmentType: 'in_person' | 'teleconsultation';
    trackingPath: string;
    trackingUrl: string;
    consultPath: string;
    consultUrl: string;
    expiresAt: string;
    notifications: Record<string, { delivered: boolean; status: string; error?: string }>;
  }> {
    const res = await fetch('/api/v1/public/appointments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async trackPublicAppointment(token: string): Promise<{
    appointmentCode: string;
    status: string;
    guestName: string;
    doctorName: string;
    departmentName: string;
    appointmentDate: string;
    slotTime: string;
    appointmentType: 'in_person' | 'teleconsultation';
    queuePosition: number | null;
    totalInQueue: number;
    teleconsultStatus: string | null;
    doctorApprovalStatus: GuestApprovalStatus;
    hospital: { id: string; name: string; phone: string; email: string; logoDataUrl?: string } | null;
  }> {
    const res = await fetch(`/api/v1/public/appointments/track/${encodeURIComponent(token)}`, {
      cache: 'no-store',
    });
    return readJsonOrThrow(res);
  },

  async requestGuestOtp(inviteToken: string): Promise<{
    sentViaWhatsApp: boolean;
    maskedPhone: string;
    expiresInMinutes: number;
    message: string;
  }> {
    const res = await fetch('/api/v1/public/guest/request-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteToken }),
    });
    return readJsonOrThrow(res);
  },

  async verifyGuestOtp(input: {
    inviteToken: string;
    guestName: string;
    otpCode: string;
  }): Promise<{
    guestToken: string;
    guestName: string;
    doctorApprovalStatus: GuestApprovalStatus;
  }> {
    const res = await fetch('/api/v1/public/guest/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async getGuestSession(guestToken: string): Promise<{
    appointmentCode: string;
    guestName: string;
    doctorName: string;
    departmentName: string;
    appointmentDate: string;
    slotTime: string;
    appointmentType: 'in_person' | 'teleconsultation';
    appointmentStatus: string;
    teleconsultStatus: string | null;
    doctorAvailability: string;
    doctorApprovalStatus: GuestApprovalStatus;
    approvedAt?: string;
    queuePosition: number | null;
    estimatedWaitMinutes: number;
    meetingUrl?: string;
    meetingProviderStatus: string;
    hospital: { id: string; name: string; phone: string; logoDataUrl?: string } | null;
  }> {
    const res = await fetch('/api/v1/public/guest/session', {
      headers: { Authorization: `Bearer ${guestToken}` },
      cache: 'no-store',
    });
    return readJsonOrThrow(res);
  },

  async checkInGuestSession(guestToken: string): Promise<{ ok: boolean; doctorApprovalStatus: GuestApprovalStatus }> {
    const res = await fetch('/api/v1/public/guest/check-in', {
      method: 'POST',
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    return readJsonOrThrow(res);
  },

  async listGuestInvites(hospitalId: string): Promise<
    {
      id: string;
      appointmentId: string;
      teleconsultId?: string;
      guestName: string;
      guestPhoneE164: string;
      guestWhatsAppE164: string;
      doctorId: string;
      doctorName: string;
      departmentName: string;
      appointmentDate: string;
      slotTime: string;
      appointmentType: 'in_person' | 'teleconsultation';
      expiresAt: string;
      verifiedAt?: string;
      checkedInAt?: string;
      doctorApprovalStatus: GuestApprovalStatus;
      approvedByDoctorName?: string;
      approvedAt?: string;
      staffHandoffCode?: string;
    }[]
  > {
    const res = await fetch(`/api/v1/telemedicine/guest-invites?hospitalId=${encodeURIComponent(hospitalId)}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    const data = await readJsonOrThrow<{
      invites: {
        id: string;
        appointmentId: string;
        teleconsultId?: string;
        guestName: string;
        guestPhoneE164: string;
        guestWhatsAppE164: string;
        doctorId: string;
        doctorName: string;
        departmentName: string;
        appointmentDate: string;
        slotTime: string;
        appointmentType: 'in_person' | 'teleconsultation';
        expiresAt: string;
        verifiedAt?: string;
        checkedInAt?: string;
        doctorApprovalStatus: GuestApprovalStatus;
        approvedByDoctorName?: string;
        approvedAt?: string;
        staffHandoffCode?: string;
      }[];
    }>(res);
    return data.invites ?? [];
  },

  async createGuestInvite(input: {
    hospitalId: string;
    appointmentId: string;
    whatsappNumber?: string;
    sendWhatsApp?: boolean;
  }): Promise<{
    inviteId: string;
    consultPath: string;
    consultUrl: string;
    trackingPath: string;
    trackingUrl: string;
    staffHandoffCode: string;
    expiresAt: string;
    whatsappDelivered: boolean;
    whatsappError?: string;
  }> {
    const res = await fetch('/api/v1/telemedicine/guest-invite', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async approveGuestAccess(input: {
    hospitalId: string;
    inviteId: string;
    decision: 'approved' | 'denied';
  }): Promise<{
    ok: boolean;
    inviteId: string;
    doctorApprovalStatus: GuestApprovalStatus;
    approvedByDoctorName?: string;
    approvedAt?: string;
  }> {
    const res = await fetch('/api/v1/telemedicine/guest-approve', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async sendWhatsAppNotification(input: {
    hospitalId: string;
    branchId?: string;
    templateKey: WhatsAppTemplateKey;
    recipientRole: 'patient' | 'doctor';
    recipientName: string;
    recipientPhone: string;
    consentConfirmed?: boolean;
    isResend?: boolean;
    appointmentId?: string;
    teleconsultId?: string;
    variables: Record<string, string>;
  }): Promise<{
    log: WhatsAppNotificationLog;
    accepted?: boolean;
    delivered: boolean;
    deduplicated?: boolean;
    message?: string;
  }> {
    const res = await fetch('/api/v1/integrations/whatsapp/send', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async retryWhatsAppLog(logId: string): Promise<{
    log: WhatsAppNotificationLog;
    accepted?: boolean;
    delivered: boolean;
    message?: string;
  }> {
    const res = await fetch(`/api/v1/integrations/whatsapp/retry/${encodeURIComponent(logId)}`, {
      method: 'POST',
      headers: authHeaders(),
    });
    return readJsonOrThrow(res);
  },

  async listWhatsAppLogs(hospitalId?: string): Promise<WhatsAppNotificationLog[]> {
    const qs = hospitalId ? `?hospitalId=${encodeURIComponent(hospitalId)}` : '';
    const res = await fetch(`/api/v1/integrations/whatsapp/logs${qs}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    const data = await readJsonOrThrow<{ logs: WhatsAppNotificationLog[] }>(res);
    return data.logs ?? [];
  },

  /**
   * Fire-and-log helper wired into appointment booking, reschedule, cancel,
   * doctor-ready, Meet link creation, and consultation completion.
   * Never throws or blocks clinical workflow if WhatsApp credentials aren't configured yet.
   */
  async notifyAppointmentEvent(
    session: SessionContext,
    payload: {
      templateKey: WhatsAppTemplateKey;
      hospitalId: string;
      branchId?: string;
      appointmentId?: string;
      teleconsultId?: string;
      patientName: string;
      patientPhone?: string;
      doctorName: string;
      doctorPhone?: string;
      appointmentDate: string;
      slotTime: string;
      appointmentType: 'in_person' | 'teleconsultation';
      meetingUrl?: string;
      notifyDoctor?: boolean;
    }
  ): Promise<{ logs: WhatsAppNotificationLog[] }> {
    if (!getAuthToken()) return { logs: [] };
    try {
      const db = getDb();
      const hosp = db.hospitals.find((h) => h.id === payload.hospitalId);
      const vars: Record<string, string> = {
        hospitalName: hosp?.name ?? 'Hospital',
        hospitalPhone: hosp?.phone ?? '',
        patientName: payload.patientName,
        doctorName: payload.doctorName,
        date: payload.appointmentDate,
        time: payload.slotTime,
        type: payload.appointmentType === 'teleconsultation' ? 'Online Video' : 'In-Person',
        appointmentId: payload.appointmentId ? payload.appointmentId.slice(-8).toUpperCase() : '',
        meetingUrl: payload.meetingUrl ?? '',
      };

      const tasks: Promise<{ log?: WhatsAppNotificationLog } | undefined>[] = [];
      if (payload.patientPhone) {
        tasks.push(
          this.sendWhatsAppNotification({
            hospitalId: payload.hospitalId,
            branchId: payload.branchId ?? session.branchId,
            templateKey: payload.templateKey,
            recipientRole: 'patient',
            recipientName: payload.patientName,
            recipientPhone: payload.patientPhone,
            appointmentId: payload.appointmentId,
            teleconsultId: payload.teleconsultId,
            variables: vars,
          }).catch(() => undefined)
        );
      }
      if (payload.notifyDoctor && payload.doctorPhone) {
        tasks.push(
          this.sendWhatsAppNotification({
            hospitalId: payload.hospitalId,
            branchId: payload.branchId ?? session.branchId,
            templateKey: payload.templateKey,
            recipientRole: 'doctor',
            recipientName: payload.doctorName,
            recipientPhone: payload.doctorPhone,
            appointmentId: payload.appointmentId,
            teleconsultId: payload.teleconsultId,
            variables: vars,
          }).catch(() => undefined)
        );
      }
      const results = await Promise.allSettled(tasks);
      const logs: WhatsAppNotificationLog[] = [];
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value?.log) {
          logs.push(r.value.log);
        }
      }
      return { logs };
    } catch {
      return { logs: [] };
    }
  },
};
