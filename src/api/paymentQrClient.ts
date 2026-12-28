import type {
  HospitalPaymentSettings,
  ManualPaymentSubmission,
  PatientPaymentQrPublic,
} from '../types/paymentQr';
import { getAuthToken } from './cloudSync';

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extra ?? {}),
  };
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

export const paymentQrClient = {
  async getHospitalSettings(hospitalId: string): Promise<{ ok: boolean; settings: HospitalPaymentSettings }> {
    const res = await fetch(`/api/v1/hospitals/${encodeURIComponent(hospitalId)}/payment-settings`, {
      headers: authHeaders(),
    });
    return readJsonOrThrow(res);
  },

  async saveHospitalSettings(
    hospitalId: string,
    payload: {
      qrEnabled: boolean;
      qrImageDataUrl?: string | null;
      displayName: string;
      upiId?: string;
      instructions?: string;
      enabledMethods: HospitalPaymentSettings['enabledMethods'];
    }
  ): Promise<{ ok: boolean; settings: HospitalPaymentSettings }> {
    const res = await fetch(`/api/v1/hospitals/${encodeURIComponent(hospitalId)}/payment-settings`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    return readJsonOrThrow(res);
  },

  async getPatientHospitalQr(hospitalId: string): Promise<{ ok: boolean; paymentQr: PatientPaymentQrPublic }> {
    const res = await fetch(`/api/v1/hospitals/${encodeURIComponent(hospitalId)}/payment-qr/patient`, {
      headers: authHeaders(),
    });
    return readJsonOrThrow(res);
  },

  async listSubmissions(hospitalId: string, billId?: string): Promise<{ ok: boolean; submissions: ManualPaymentSubmission[] }> {
    const qs = new URLSearchParams({ hospitalId });
    if (billId) qs.set('billId', billId);
    const res = await fetch(`/api/v1/billing/payment-submissions?${qs.toString()}`, {
      headers: authHeaders(),
    });
    return readJsonOrThrow(res);
  },

  async submitManualPayment(payload: {
    hospitalId: string;
    branchId?: string;
    billId: string;
    billNumber: string;
    patientId: string;
    patientName: string;
    patientUhid?: string;
    amountPaise: number;
    paymentMethod: 'upi_qr' | 'bank_transfer';
    utrReference: string;
    proofNote?: string;
  }): Promise<{ ok: boolean; submission: ManualPaymentSubmission }> {
    const res = await fetch('/api/v1/billing/payment-submissions', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    return readJsonOrThrow(res);
  },

  async reviewSubmission(
    submissionId: string,
    payload: {
      hospitalId: string;
      decision: 'verify' | 'reject';
      reviewNote?: string;
      receiptNumber?: string;
    }
  ): Promise<{ ok: boolean; submission: ManualPaymentSubmission }> {
    const res = await fetch(`/api/v1/billing/payment-submissions/${encodeURIComponent(submissionId)}/review`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    return readJsonOrThrow(res);
  },
};
