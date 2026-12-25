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
    ) as Error & { code?: string; status?: number };
    err.code = (data as { code?: string } | null)?.code;
    err.status = res.status;
    throw err;
  }
  return data as T;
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
};
