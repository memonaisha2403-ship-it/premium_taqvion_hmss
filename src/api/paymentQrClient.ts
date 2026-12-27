import { getAuthToken } from './cloudSync';
import type {
  HospitalPaymentQrConfig,
  PaymentQrSubmission,
} from '../types/billing';

export const DEFAULT_ACCEPTED_UPI_METHODS = [
  'Google Pay',
  'PhonePe',
  'Paytm',
  'BHIM UPI',
  'Bank UPI App',
];

export function isValidUpiId(raw: string | undefined | null): boolean {
  if (!raw) return false;
  return /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/.test(raw.trim());
}

export function isValidSafeQrDataUrl(raw: string | undefined | null): boolean {
  if (!raw) return false;
  return /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(raw.trim());
}

export function buildUpiIntentUrl(input: {
  upiId?: string | null;
  payeeName: string;
  amountPaise: number;
  note?: string;
}): string | null {
  if (!input.upiId || !isValidUpiId(input.upiId)) return null;
  const amount = Math.max(0, input.amountPaise) / 100;
  const params = new URLSearchParams({
    pa: input.upiId.trim(),
    pn: (input.payeeName || 'Hospital').trim().slice(0, 60),
    cu: 'INR',
  });
  if (amount > 0) {
    params.set('am', amount.toFixed(2));
  }
  if (input.note && input.note.trim()) {
    params.set('tn', input.note.trim().slice(0, 80));
  }
  return `upi://pay?${params.toString()}`;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(url, { ...init, headers, cache: 'no-store' });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    const message =
      (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string'
        ? data.message
        : '') || `Request failed (HTTP ${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

export const paymentQrClient = {
  async getConfig(hospitalId: string): Promise<HospitalPaymentQrConfig | null> {
    const res = await apiJson<{ ok: boolean; config: HospitalPaymentQrConfig | null }>(
      `/api/v1/integrations/payment-qr?hospitalId=${encodeURIComponent(hospitalId)}`
    );
    return res.config ?? null;
  },

  async saveConfig(input: {
    hospitalId: string;
    active: boolean;
    displayName: string;
    accountHolderName: string;
    upiId?: string;
    qrImageDataUrl?: string | null;
    instructions: string;
    acceptedMethods: string[];
    verificationContact?: string;
    merchantNote?: string;
  }): Promise<HospitalPaymentQrConfig> {
    const res = await apiJson<{ ok: boolean; config: HospitalPaymentQrConfig }>(
      '/api/v1/integrations/payment-qr',
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
    return res.config;
  },

  async removeConfig(hospitalId: string): Promise<HospitalPaymentQrConfig> {
    const res = await apiJson<{ ok: boolean; config: HospitalPaymentQrConfig }>(
      `/api/v1/integrations/payment-qr?hospitalId=${encodeURIComponent(hospitalId)}`,
      { method: 'DELETE' }
    );
    return res.config;
  },

  async listSubmissions(hospitalId: string): Promise<PaymentQrSubmission[]> {
    const res = await apiJson<{ ok: boolean; submissions: PaymentQrSubmission[] }>(
      `/api/v1/payments/qr-submissions?hospitalId=${encodeURIComponent(hospitalId)}`
    );
    return Array.isArray(res.submissions) ? res.submissions : [];
  },

  async submitPaymentProof(input: {
    hospitalId: string;
    targetType: 'bill' | 'teleconsult';
    billId?: string;
    teleconsultId?: string;
    appointmentId?: string;
    patientId: string;
    serviceDescription: string;
    amountPaise: number;
    utrReference: string;
    payerUpiId?: string;
    payerNote?: string;
    proofImageDataUrl?: string;
  }): Promise<PaymentQrSubmission> {
    const res = await apiJson<{ ok: boolean; submission: PaymentQrSubmission }>(
      '/api/v1/payments/qr-submissions',
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
    return res.submission;
  },

  async verifySubmission(input: {
    hospitalId: string;
    submissionId: string;
    decision: 'verify' | 'reject';
    rejectionReason?: string;
  }): Promise<{ submission: PaymentQrSubmission; receiptNumber?: string }> {
    const res = await apiJson<{
      ok: boolean;
      submission: PaymentQrSubmission;
      receiptNumber?: string;
    }>(`/api/v1/payments/qr-submissions/${encodeURIComponent(input.submissionId)}/verify`, {
      method: 'POST',
      body: JSON.stringify({
        hospitalId: input.hospitalId,
        decision: input.decision,
        rejectionReason: input.rejectionReason,
      }),
    });
    return { submission: res.submission, receiptNumber: res.receiptNumber };
  },
};
