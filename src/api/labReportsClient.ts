import type { LabReportVersion } from '../types/lis';
import type { LabReportHospitalMeta } from '../utils/labReportPdf';
import { getAuthToken } from './cloudSync';

function authHeaders(): Record<string, string> {
  const token = getAuthToken();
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

export interface PatientLabReportsResponse {
  ok: boolean;
  patientId: string;
  hospitalId: string;
  guardianConsentBlocked: boolean;
  count: number;
  reports: LabReportVersion[];
  hospitalMeta?: LabReportHospitalMeta;
}

export interface PatientSingleLabReportResponse {
  ok: boolean;
  report: LabReportVersion;
  hospitalMeta?: LabReportHospitalMeta;
}

export const labReportsClient = {
  async listPatientLabReports(input?: {
    patientId?: string;
    hospitalId?: string;
  }): Promise<PatientLabReportsResponse> {
    const qs = new URLSearchParams();
    if (input?.patientId) qs.set('patientId', input.patientId);
    if (input?.hospitalId) qs.set('hospitalId', input.hospitalId);
    const query = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(`/api/v1/patient/lab-reports${query}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    return readJsonOrThrow<PatientLabReportsResponse>(res);
  },

  async getPatientLabReport(reportId: string): Promise<PatientSingleLabReportResponse> {
    const res = await fetch(`/api/v1/patient/lab-reports/${encodeURIComponent(reportId)}`, {
      headers: authHeaders(),
      cache: 'no-store',
    });
    return readJsonOrThrow<PatientSingleLabReportResponse>(res);
  },
};
