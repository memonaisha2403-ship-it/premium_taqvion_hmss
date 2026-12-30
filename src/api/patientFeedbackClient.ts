import type { GrievanceCategory, GrievanceTicket } from '../types/support';
import { getAuthToken } from './cloudSync';

function authHeaders(sessionToken?: string | null): Record<string, string> {
  const token = sessionToken || getAuthToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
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

export const patientFeedbackClient = {
  async list(
    sessionToken?: string | null,
    patientId?: string
  ): Promise<{ ok: boolean; tickets: GrievanceTicket[] }> {
    const qs = patientId ? `?patientId=${encodeURIComponent(patientId)}` : '';
    const res = await fetch(`/api/v1/patient-portal/feedback${qs}`, {
      headers: authHeaders(sessionToken),
    });
    return readJsonOrThrow(res);
  },

  async submit(
    sessionToken: string | null | undefined,
    payload: {
      patientId: string;
      rating: number;
      subject: string;
      comments: string;
      category?: GrievanceCategory;
      id?: string;
      ticketNumber?: string;
      createdAt?: string;
    }
  ): Promise<{ ok: boolean; ticket: GrievanceTicket; deduplicated?: boolean }> {
    const res = await fetch('/api/v1/patient-portal/feedback', {
      method: 'POST',
      headers: authHeaders(sessionToken),
      body: JSON.stringify(payload),
    });
    return readJsonOrThrow(res);
  },

  async reconcile(
    sessionToken: string | null | undefined,
    tickets: GrievanceTicket[]
  ): Promise<{ ok: boolean; migratedCount: number; skippedCount: number; tickets: GrievanceTicket[] }> {
    const res = await fetch('/api/v1/patient-portal/feedback/reconcile', {
      method: 'POST',
      headers: authHeaders(sessionToken),
      body: JSON.stringify({ tickets }),
    });
    return readJsonOrThrow(res);
  },

  async acknowledge(
    sessionToken: string | null | undefined,
    ticketId: string,
    payload?: { rating?: number; comment?: string }
  ): Promise<{ ok: boolean; ticket: GrievanceTicket }> {
    const res = await fetch(`/api/v1/patient-portal/feedback/${encodeURIComponent(ticketId)}/acknowledge`, {
      method: 'POST',
      headers: authHeaders(sessionToken),
      body: JSON.stringify(payload ?? {}),
    });
    return readJsonOrThrow(res);
  },
};
