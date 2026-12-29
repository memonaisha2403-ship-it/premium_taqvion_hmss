import type {
  DoctorMeetingBookingStatus,
  DoctorVideoMeetingConfigPublic,
  ResolvedDoctorMeetingResult,
} from '../types/telemedicine';
import { getAuthToken } from './cloudSync';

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
    ) as Error & { code?: string; status?: number; activeConsultation?: ActiveConsultationSummary };
    err.code = (data as { code?: string } | null)?.code;
    err.status = res.status;
    err.activeConsultation = (data as { activeConsultation?: ActiveConsultationSummary } | null)?.activeConsultation;
    throw err;
  }
  return data as T;
}

export interface ActiveConsultationSummary {
  id: string;
  appointmentId: string;
  patientName: string;
  roomCode?: string;
  scheduledDate?: string;
  slotTime?: string;
  startedAt?: string;
}

export interface DoctorMeetingLinksListResponse {
  ok: boolean;
  hospitalId: string;
  branchId?: string;
  canManageLinks: boolean;
  doctors: DoctorVideoMeetingConfigPublic[];
  departments: string[];
  branches: { id: string; name: string }[];
  summary: {
    totalDoctors: number;
    configuredCount: number;
    disabledCount: number;
    notConfiguredCount: number;
  };
}

export const doctorMeetingLinksClient = {
  async list(input: {
    hospitalId: string;
    branchId?: string;
    department?: string;
    search?: string;
    status?: 'all' | 'configured' | 'disabled' | 'not_configured';
  }): Promise<DoctorMeetingLinksListResponse> {
    const qs = new URLSearchParams({ hospitalId: input.hospitalId });
    if (input.branchId) qs.set('branchId', input.branchId);
    if (input.department) qs.set('department', input.department);
    if (input.search) qs.set('search', input.search);
    if (input.status && input.status !== 'all') qs.set('status', input.status);
    const res = await fetch(`/api/v1/telemedicine/doctor-meeting-links?${qs.toString()}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    return readJsonOrThrow<DoctorMeetingLinksListResponse>(res);
  },

  async getBookingStatus(input: {
    hospitalId: string;
    branchId?: string;
    doctorId: string;
  }): Promise<DoctorMeetingBookingStatus> {
    const qs = new URLSearchParams({
      hospitalId: input.hospitalId,
      doctorId: input.doctorId,
    });
    if (input.branchId) qs.set('branchId', input.branchId);
    const res = await fetch(`/api/v1/telemedicine/doctor-meeting-links/status?${qs.toString()}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    return readJsonOrThrow<DoctorMeetingBookingStatus>(res);
  },

  async revealUrl(input: {
    hospitalId: string;
    branchId?: string;
    doctorId: string;
  }): Promise<{ ok: boolean; meetingUrl: string; maskedUrl: string; isActive: boolean }> {
    const qs = new URLSearchParams({ hospitalId: input.hospitalId });
    if (input.branchId) qs.set('branchId', input.branchId);
    const res = await fetch(
      `/api/v1/telemedicine/doctor-meeting-links/${encodeURIComponent(input.doctorId)}/reveal?${qs.toString()}`,
      {
        headers: authHeaders(),
        cache: 'no-store',
      }
    );
    return readJsonOrThrow(res);
  },

  async upsert(input: {
    hospitalId: string;
    branchId?: string;
    doctorId: string;
    meetingUrl: string;
    isActive?: boolean;
    doctorGoogleEmail?: string;
    meetingOrganizerEmail?: string;
  }): Promise<{ ok: boolean; config: DoctorVideoMeetingConfigPublic }> {
    const res = await fetch('/api/v1/telemedicine/doctor-meeting-links', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async toggle(input: {
    hospitalId: string;
    configId: string;
    isActive: boolean;
  }): Promise<{ ok: boolean; config: DoctorVideoMeetingConfigPublic }> {
    const res = await fetch(`/api/v1/telemedicine/doctor-meeting-links/${encodeURIComponent(input.configId)}/toggle`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ hospitalId: input.hospitalId, isActive: input.isActive }),
    });
    return readJsonOrThrow(res);
  },

  async remove(input: {
    hospitalId: string;
    configId: string;
  }): Promise<{ ok: boolean; removed: boolean }> {
    const res = await fetch(
      `/api/v1/telemedicine/doctor-meeting-links/${encodeURIComponent(input.configId)}?hospitalId=${encodeURIComponent(input.hospitalId)}`,
      {
        method: 'DELETE',
        headers: authHeaders(),
      }
    );
    return readJsonOrThrow(res);
  },

  async resolveAppointmentMeeting(input: {
    hospitalId: string;
    teleconsultId: string;
    appointmentId?: string;
  }): Promise<ResolvedDoctorMeetingResult> {
    const res = await fetch('/api/v1/telemedicine/meetings/resolve', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow<ResolvedDoctorMeetingResult>(res);
  },

  async startConsultation(input: {
    hospitalId: string;
    teleconsultId: string;
  }): Promise<{
    ok: boolean;
    status: string;
    teleconsultId: string;
    appointmentId?: string;
    doctorId?: string;
    doctorStarted?: boolean;
    rejoined?: boolean;
    patientWasWaiting?: boolean;
    meeting?: ResolvedDoctorMeetingResult;
  }> {
    const res = await fetch('/api/v1/telemedicine/consultations/start', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async completeConsultation(input: {
    hospitalId: string;
    teleconsultId: string;
    notes?: string;
  }): Promise<{
    ok: boolean;
    teleconsultId: string;
    appointmentId: string;
    status: string;
    endedAt?: string;
    durationMinutes?: number;
    alreadyCompleted?: boolean;
  }> {
    const res = await fetch('/api/v1/telemedicine/consultations/complete', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async getPatientTeleconsultDoctors(input?: {
    hospitalId?: string;
    branchId?: string;
    department?: string;
  }): Promise<{
    ok: boolean;
    hospitalId: string;
    departments: string[];
    doctors: {
      doctorId: string;
      doctorName: string;
      designation: string;
      departmentName: string;
      hospitalId: string;
      hospitalName: string;
      branchId: string;
      branchName: string;
      feePaise: number;
      slotLengthMinutes: number;
      workingDays: string[];
      scheduleId: string;
      available: boolean;
    }[];
  }> {
    const qs = new URLSearchParams();
    if (input?.hospitalId) qs.set('hospitalId', input.hospitalId);
    if (input?.branchId) qs.set('branchId', input.branchId);
    if (input?.department) qs.set('department', input.department);
    const query = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(`/api/v1/patient/telemedicine/doctors${query}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    return readJsonOrThrow(res);
  },

  async getPatientTeleconsultSlots(input: {
    doctorId: string;
    date: string;
    hospitalId?: string;
    branchId?: string;
  }): Promise<{
    ok: boolean;
    hospitalId: string;
    doctorId: string;
    date: string;
    slots: { time: string; available: boolean; sessionLabel: string }[];
  }> {
    const qs = new URLSearchParams({
      doctorId: input.doctorId,
      date: input.date,
    });
    if (input.hospitalId) qs.set('hospitalId', input.hospitalId);
    if (input.branchId) qs.set('branchId', input.branchId);
    const res = await fetch(`/api/v1/patient/telemedicine/slots?${qs.toString()}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    return readJsonOrThrow(res);
  },

  async bookPatientTeleconsultation(input: {
    patientId: string;
    doctorId: string;
    scheduledDate: string;
    slotTime: string;
    hospitalId?: string;
    chiefComplaint?: string;
  }): Promise<{
    ok: boolean;
    teleconsult: { id: string; appointmentId: string; roomCode: string; feePaise: number; doctorName: string; hospitalId: string; branchId: string };
    appointment: { id: string };
  }> {
    const res = await fetch('/api/v1/patient/teleconsultations/book', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
    });
    return readJsonOrThrow(res);
  },

  async rtcJoin(input: {
    teleconsultId?: string;
    hospitalId?: string;
    publicToken?: string;
    displayName?: string;
  }): Promise<{
    ok: boolean;
    peerId: string;
    peerSecret: string;
    role: 'doctor' | 'patient';
    displayName: string;
    iceServers: RTCIceServer[];
    peers: { peerId: string; role: 'doctor' | 'patient'; displayName: string }[];
    lastSeq: number;
    sessionStatus?: string;
  }> {
    const url = input.publicToken
      ? `/api/v1/public/consult/join/${encodeURIComponent(input.publicToken)}/rtc/join`
      : `/api/v1/telemedicine/rtc/${encodeURIComponent(input.teleconsultId || '')}/join`;
    const headers = input.publicToken ? { 'Content-Type': 'application/json' } : authHeaders();
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(
        input.publicToken
          ? { displayName: input.displayName }
          : { hospitalId: input.hospitalId }
      ),
    });
    return readJsonOrThrow(res);
  },

  async rtcSignal(input: {
    teleconsultId?: string;
    hospitalId?: string;
    publicToken?: string;
    peerId: string;
    peerSecret: string;
    toPeerId?: string;
    type: 'offer' | 'answer' | 'ice' | 'leave' | 'heartbeat';
    payload?: unknown;
  }): Promise<{ ok: boolean; seq: number }> {
    const url = input.publicToken
      ? `/api/v1/public/consult/join/${encodeURIComponent(input.publicToken)}/rtc/signal`
      : `/api/v1/telemedicine/rtc/${encodeURIComponent(input.teleconsultId || '')}/signal`;
    const headers = input.publicToken ? { 'Content-Type': 'application/json' } : authHeaders();
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        hospitalId: input.hospitalId,
        peerId: input.peerId,
        peerSecret: input.peerSecret,
        toPeerId: input.toPeerId,
        type: input.type,
        payload: input.payload,
      }),
    });
    return readJsonOrThrow(res);
  },

  async rtcPoll(input: {
    teleconsultId?: string;
    hospitalId?: string;
    publicToken?: string;
    peerId: string;
    peerSecret: string;
    since: number;
  }): Promise<{
    ok: boolean;
    events: {
      seq: number;
      fromPeerId: string;
      fromRole: 'doctor' | 'patient';
      toPeerId?: string;
      type: 'offer' | 'answer' | 'ice' | 'leave' | 'heartbeat';
      payload: unknown;
      atMs: number;
    }[];
    peers: { peerId: string; role: 'doctor' | 'patient'; displayName: string }[];
    doctorOnline: boolean;
    patientOnline: boolean;
    lastSeq: number;
    sessionStatus?: string;
  }> {
    const qs = new URLSearchParams({
      peerId: input.peerId,
      since: String(input.since),
    });
    if (!input.publicToken && input.hospitalId) {
      qs.set('hospitalId', input.hospitalId);
    }
    const url = input.publicToken
      ? `/api/v1/public/consult/join/${encodeURIComponent(input.publicToken)}/rtc/poll?${qs.toString()}`
      : `/api/v1/telemedicine/rtc/${encodeURIComponent(input.teleconsultId || '')}/poll?${qs.toString()}`;
    const headers = input.publicToken
      ? { 'X-Rtc-Peer-Secret': input.peerSecret }
      : authHeaders({ 'X-Rtc-Peer-Secret': input.peerSecret });
    const res = await fetch(url, { headers, cache: 'no-store' });
    return readJsonOrThrow(res);
  },
};
