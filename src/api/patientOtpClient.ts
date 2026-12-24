import type { SessionContext } from '../types/auth';

export interface PatientOtpSendResponse {
  ok: boolean;
  challengeId?: string;
  message: string;
  expiresInSeconds?: number;
  resendCooldownSeconds?: number;
  deliveryStatus?: string;
  retryAfterSeconds?: number;
  code?: string;
}

export interface PatientOtpProfileOption {
  patientId: string;
  fullName: string;
  uhid: string;
  ageYears: number;
  relationLabel: string;
  hospitalName: string;
}

export interface PatientOtpVerifyResponse {
  ok: boolean;
  message: string;
  code?: string;
  requiresSelection?: boolean;
  selectionToken?: string;
  expiresAt?: string;
  profiles?: PatientOtpProfileOption[];
  accessToken?: string;
  session?: SessionContext;
}

export interface PatientSessionStatusResponse {
  authenticated: boolean;
  patientId?: string;
  uhid?: string;
  fullName?: string;
  tenantId?: string;
  hospitalId?: string;
  hospitalName?: string;
  expiresAt?: string | null;
}

const DEFAULT_UNAVAILABLE_MESSAGE = 'SMS service is currently unavailable. Please contact the hospital.';

async function safeParseJson<T>(res: Response): Promise<{ ok: boolean; data: T | null }> {
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    return { ok: false, data: null };
  }
  try {
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, data: null };
  }
}

export function normalizeIndianMobileClient(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits.slice(0, 10);
}

export function isValidIndianMobileClient(raw: string): boolean {
  const normalized = normalizeIndianMobileClient(raw);
  return /^[6-9]\d{9}$/.test(normalized);
}

async function postOtpEndpoint<T extends { message?: string; code?: string }>(
  path: string,
  payload: Record<string, unknown>
): Promise<{ status: number; ok: boolean; data: T }> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(DEFAULT_UNAVAILABLE_MESSAGE);
  }

  const parsed = await safeParseJson<T>(res);
  if (!parsed.ok || !parsed.data) {
    throw new Error(
      res.status >= 500 || res.status === 404
        ? DEFAULT_UNAVAILABLE_MESSAGE
        : 'Unable to complete verification right now. Please try again.'
    );
  }

  return { status: res.status, ok: res.ok, data: parsed.data };
}

export const patientOtpClient = {
  async sendOtp(mobileRaw: string): Promise<PatientOtpSendResponse> {
    const mobile = normalizeIndianMobileClient(mobileRaw);
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      throw new Error('Please enter a valid 10-digit Indian mobile number.');
    }
    const { ok, data } = await postOtpEndpoint<PatientOtpSendResponse>('/api/v1/auth/patient/send-otp', {
      mobile,
    });
    if (!ok || !data.ok) {
      throw new Error(data.message || DEFAULT_UNAVAILABLE_MESSAGE);
    }
    return data;
  },

  async resendOtp(mobileRaw: string): Promise<PatientOtpSendResponse> {
    const mobile = normalizeIndianMobileClient(mobileRaw);
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      throw new Error('Please enter a valid 10-digit Indian mobile number.');
    }
    const { ok, data } = await postOtpEndpoint<PatientOtpSendResponse>('/api/v1/auth/patient/resend-otp', {
      mobile,
    });
    if (!ok || !data.ok) {
      throw new Error(data.message || DEFAULT_UNAVAILABLE_MESSAGE);
    }
    return data;
  },

  async verifyOtp(params: {
    mobile: string;
    otp: string;
    challengeId?: string;
  }): Promise<PatientOtpVerifyResponse> {
    const mobile = normalizeIndianMobileClient(params.mobile);
    const otp = params.otp.replace(/\D/g, '').slice(0, 6);
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      throw new Error('Please enter a valid 10-digit Indian mobile number.');
    }
    if (!/^\d{6}$/.test(otp)) {
      throw new Error('The OTP entered is incorrect. Please try again.');
    }
    const { ok, data } = await postOtpEndpoint<PatientOtpVerifyResponse>('/api/v1/auth/patient/verify-otp', {
      mobile,
      otp,
      ...(params.challengeId ? { challengeId: params.challengeId } : {}),
    });
    if (!ok || !data.ok) {
      throw new Error(data.message || 'The OTP entered is incorrect. Please try again.');
    }
    return data;
  },

  async selectProfile(params: {
    selectionToken: string;
    patientId: string;
  }): Promise<PatientOtpVerifyResponse> {
    const { ok, data } = await postOtpEndpoint<PatientOtpVerifyResponse>('/api/v1/auth/patient/verify-otp', {
      selectionToken: params.selectionToken,
      patientId: params.patientId,
    });
    if (!ok || !data.ok || !data.session) {
      throw new Error(data.message || 'Your verification session has expired. Please request a new OTP.');
    }
    return data;
  },

  async getSession(token: string): Promise<PatientSessionStatusResponse | null> {
    try {
      const res = await fetch('/api/v1/auth/patient/session', {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) return null;
      const parsed = await safeParseJson<PatientSessionStatusResponse>(res);
      return parsed.ok ? parsed.data : null;
    } catch {
      return null;
    }
  },

  async logout(token: string): Promise<void> {
    await fetch('/api/v1/auth/patient/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
  },
};
