import crypto from 'node:crypto';
import {
  isProductionRuntime,
  safeOtpLog,
  type SmsDeliveryStatus,
  type SmsSendResult,
} from './smsOtp';

export type WhatsAppProviderName = 'meta' | 'msg91_whatsapp' | 'mock';
export type WhatsAppDeliveryStatus =
  | 'request_created'
  | 'accepted_by_provider'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'rejected';

export interface WhatsAppOtpSendResult {
  accepted: boolean;
  provider: WhatsAppProviderName;
  providerRequestId?: string;
  deliveryStatus: WhatsAppDeliveryStatus;
  errorCode?: 'NOT_CONFIGURED' | 'PROVIDER_REJECTED' | 'PROVIDER_TIMEOUT' | 'NETWORK_ERROR';
  safeMessage?: string;
}

export interface WhatsAppOtpProvider {
  readonly name: WhatsAppProviderName;
  isConfigured(): boolean;
  sendOtp(params: {
    mobileE164: string;
    mobileDigits: string;
    otpCode: string;
    expirySeconds: number;
  }): Promise<WhatsAppOtpSendResult>;
}

export interface WhatsAppOtpConfig {
  providerName: WhatsAppProviderName | 'none';
  expirySeconds: number;
  resendCooldownSeconds: number;
  maxAttempts: number;
  lockoutSeconds: number;
  dailyLimit: number;
  perMobileWindowSeconds: number;
  perMobileWindowMax: number;
  perIpWindowSeconds: number;
  perIpWindowMax: number;
  appSecret: string;
  isProduction: boolean;
  allowMockInDev: boolean;
  timeoutMs: number;
}

export const WHATSAPP_OTP_MESSAGES = {
  unavailable: 'WhatsApp verification service is currently unavailable. Please contact the hospital.',
  invalidMobile: 'Please enter a valid 10-digit Indian mobile number.',
  sent: 'Your verification code has been sent to your registered WhatsApp number.',
  incorrect: 'The OTP entered is incorrect.',
  expired: 'Your OTP has expired. Please request a new OTP.',
  tooManyAttempts: 'Too many attempts. Please try again later.',
  verified: 'Verification successful. Opening your Patient Portal.',
} as const;

function normalizeEnv(raw: string | undefined): string {
  if (typeof raw !== 'string') return '';
  let v = raw.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    v = v.slice(1, -1).trim();
  }
  return v;
}

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const cleaned = normalizeEnv(raw);
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function loadWhatsAppOtpConfig(hospitalOverride?: {
  accessToken?: string;
  phoneNumberId?: string;
  apiVersion?: string;
  otpTemplateName?: string;
  appSecret?: string;
}): WhatsAppOtpConfig {
  const isProd = isProductionRuntime();
  const rawProvider = normalizeEnv(process.env.WHATSAPP_OTP_PROVIDER).toLowerCase();
  let providerName: WhatsAppProviderName | 'none' = 'none';

  const hasMetaCreds = Boolean(
    (hospitalOverride?.accessToken || normalizeEnv(process.env.WHATSAPP_ACCESS_TOKEN)) &&
      (hospitalOverride?.phoneNumberId || normalizeEnv(process.env.WHATSAPP_PHONE_NUMBER_ID))
  );
  const hasMsg91WaCreds = Boolean(
    normalizeEnv(process.env.MSG91_AUTH_KEY) &&
      normalizeEnv(process.env.MSG91_WHATSAPP_INTEGRATED_NUMBER) &&
      normalizeEnv(process.env.MSG91_WHATSAPP_OTP_TEMPLATE)
  );

  if (rawProvider === 'meta' || rawProvider === 'meta_cloud') {
    providerName = 'meta';
  } else if (rawProvider === 'msg91' || rawProvider === 'msg91_whatsapp') {
    providerName = 'msg91_whatsapp';
  } else if (rawProvider === 'mock') {
    providerName = 'mock';
  } else if (!rawProvider) {
    if (hasMetaCreds) {
      providerName = 'meta';
    } else if (hasMsg91WaCreds) {
      providerName = 'msg91_whatsapp';
    }
  }

  // Strictly block mock provider in production
  const allowMockInDev = !isProd && providerName === 'mock';
  if (isProd && providerName === 'mock') {
    providerName = 'none';
  }

  return {
    providerName,
    expirySeconds: clampInt(process.env.OTP_EXPIRY_SECONDS, 300, 60, 300),
    resendCooldownSeconds: clampInt(process.env.OTP_RESEND_COOLDOWN_SECONDS, 60, 30, 300),
    maxAttempts: clampInt(process.env.OTP_MAX_ATTEMPTS, 5, 1, 10),
    lockoutSeconds: clampInt(process.env.OTP_LOCKOUT_MINUTES, 15, 1, 120) * 60,
    dailyLimit: clampInt(process.env.OTP_DAILY_LIMIT || process.env.OTP_DAILY_SMS_LIMIT, 250, 1, 100000),
    perMobileWindowSeconds: 15 * 60,
    perMobileWindowMax: clampInt(process.env.OTP_PER_MOBILE_LIMIT, 5, 1, 20),
    perIpWindowSeconds: 15 * 60,
    perIpWindowMax: clampInt(process.env.OTP_PER_IP_LIMIT, 12, 1, 100),
    appSecret: normalizeEnv(hospitalOverride?.appSecret || process.env.WHATSAPP_APP_SECRET),
    isProduction: isProd,
    allowMockInDev,
    timeoutMs: 10_000,
  };
}

/**
 * Primary Provider: Official Meta WhatsApp Business Cloud API
 * Uses approved WhatsApp Authentication template (NEVER ordinary wa.me links).
 */
export class MetaCloudAPIProvider implements WhatsAppOtpProvider {
  readonly name: WhatsAppProviderName = 'meta';
  private readonly accessToken: string;
  private readonly phoneNumberId: string;
  private readonly apiVersion: string;
  private readonly templateName: string;
  private readonly languageCode: string;
  private readonly includeUrlCopyButton: boolean;
  private readonly timeoutMs: number;

  constructor(opts?: {
    accessToken?: string;
    phoneNumberId?: string;
    apiVersion?: string;
    templateName?: string;
    languageCode?: string;
    includeUrlCopyButton?: boolean;
    timeoutMs?: number;
  }) {
    this.accessToken = normalizeEnv(opts?.accessToken ?? process.env.WHATSAPP_ACCESS_TOKEN);
    this.phoneNumberId = normalizeEnv(opts?.phoneNumberId ?? process.env.WHATSAPP_PHONE_NUMBER_ID);
    this.apiVersion = normalizeEnv(opts?.apiVersion ?? process.env.WHATSAPP_API_VERSION) || 'v21.0';
    this.templateName =
      normalizeEnv(opts?.templateName ?? process.env.WHATSAPP_OTP_TEMPLATE_NAME) || 'taqvion_patient_otp';
    this.languageCode = normalizeEnv(opts?.languageCode ?? process.env.WHATSAPP_OTP_TEMPLATE_LANG) || 'en';
    this.includeUrlCopyButton =
      opts?.includeUrlCopyButton ??
      normalizeEnv(process.env.WHATSAPP_OTP_TEMPLATE_HAS_BUTTON).toLowerCase() === 'true';
    this.timeoutMs = opts?.timeoutMs ?? 10_000;
  }

  isConfigured(): boolean {
    return Boolean(this.accessToken && this.phoneNumberId && this.templateName);
  }

  async sendOtp(params: {
    mobileE164: string;
    mobileDigits: string;
    otpCode: string;
    expirySeconds: number;
  }): Promise<WhatsAppOtpSendResult> {
    if (!this.isConfigured()) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'rejected',
        errorCode: 'NOT_CONFIGURED',
        safeMessage: 'Meta WhatsApp Business Cloud API credentials missing.',
      };
    }

    const components: Array<Record<string, unknown>> = [
      {
        type: 'body',
        parameters: [{ type: 'text', text: params.otpCode }],
      },
    ];
    if (this.includeUrlCopyButton) {
      components.push({
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: params.otpCode }],
      });
    }

    const url = `https://graph.facebook.com/${encodeURIComponent(this.apiVersion)}/${encodeURIComponent(this.phoneNumberId)}/messages`;
    try {
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: params.mobileDigits.replace(/\D/g, ''),
            type: 'template',
            template: {
              name: this.templateName,
              language: { code: this.languageCode },
              components,
            },
          }),
        },
        this.timeoutMs
      );
      const json = (await res.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string; message_status?: string }>;
        error?: { message?: string };
      };
      if (!res.ok || !json.messages?.[0]?.id) {
        return {
          accepted: false,
          provider: this.name,
          deliveryStatus: 'rejected',
          errorCode: 'PROVIDER_REJECTED',
          safeMessage: 'Meta WhatsApp API rejected the OTP template request.',
        };
      }
      return {
        accepted: true,
        provider: this.name,
        providerRequestId: json.messages[0].id,
        deliveryStatus: json.messages[0].message_status === 'sent' ? 'sent' : 'accepted_by_provider',
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'failed',
        errorCode: isAbort ? 'PROVIDER_TIMEOUT' : 'NETWORK_ERROR',
        safeMessage: isAbort ? 'Meta WhatsApp request timed out.' : 'Meta WhatsApp network error.',
      };
    }
  }
}

/**
 * Alternative Provider: MSG91 WhatsApp Business API (approved authentication template)
 */
export class MSG91WhatsAppProvider implements WhatsAppOtpProvider {
  readonly name: WhatsAppProviderName = 'msg91_whatsapp';
  private readonly authKey: string;
  private readonly integratedNumber: string;
  private readonly templateName: string;
  private readonly namespace: string;
  private readonly timeoutMs: number;

  constructor(opts?: {
    authKey?: string;
    integratedNumber?: string;
    templateName?: string;
    namespace?: string;
    timeoutMs?: number;
  }) {
    this.authKey = normalizeEnv(opts?.authKey ?? process.env.MSG91_AUTH_KEY);
    this.integratedNumber = normalizeEnv(
      opts?.integratedNumber ?? process.env.MSG91_WHATSAPP_INTEGRATED_NUMBER
    ).replace(/\D/g, '');
    this.templateName = normalizeEnv(opts?.templateName ?? process.env.MSG91_WHATSAPP_OTP_TEMPLATE);
    this.namespace = normalizeEnv(opts?.namespace ?? process.env.MSG91_WHATSAPP_NAMESPACE);
    this.timeoutMs = opts?.timeoutMs ?? 10_000;
  }

  isConfigured(): boolean {
    return Boolean(this.authKey && this.integratedNumber && this.templateName);
  }

  async sendOtp(params: {
    mobileE164: string;
    mobileDigits: string;
    otpCode: string;
    expirySeconds: number;
  }): Promise<WhatsAppOtpSendResult> {
    if (!this.isConfigured()) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'rejected',
        errorCode: 'NOT_CONFIGURED',
        safeMessage: 'MSG91 WhatsApp credentials missing.',
      };
    }

    const url = 'https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/';
    const payload: Record<string, unknown> = {
      integrated_number: this.integratedNumber,
      content_type: 'template',
      payload: {
        messaging_product: 'whatsapp',
        type: 'template',
        template: {
          name: this.templateName,
          language: { code: 'en', policy: 'deterministic' },
          ...(this.namespace ? { namespace: this.namespace } : {}),
          to_and_components: [
            {
              to: [params.mobileDigits.replace(/\D/g, '')],
              components: {
                body_1: { type: 'text', value: params.otpCode },
                button_1: { subtype: 'url', type: 'text', value: params.otpCode },
              },
            },
          ],
        },
      },
    };

    try {
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: {
            authkey: this.authKey,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
        },
        this.timeoutMs
      );
      const json = (await res.json().catch(() => ({}))) as {
        status?: string;
        hasError?: boolean;
        data?: { request_id?: string };
        request_id?: string;
      };
      if (!res.ok || json.hasError || json.status === 'fail') {
        return {
          accepted: false,
          provider: this.name,
          deliveryStatus: 'rejected',
          errorCode: 'PROVIDER_REJECTED',
          safeMessage: 'MSG91 WhatsApp API rejected the OTP request.',
        };
      }
      return {
        accepted: true,
        provider: this.name,
        providerRequestId: json.data?.request_id || json.request_id || `msg91wa-${crypto.randomUUID().slice(0, 8)}`,
        deliveryStatus: 'accepted_by_provider',
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'failed',
        errorCode: isAbort ? 'PROVIDER_TIMEOUT' : 'NETWORK_ERROR',
        safeMessage: isAbort ? 'MSG91 WhatsApp request timed out.' : 'MSG91 WhatsApp network error.',
      };
    }
  }
}

/** Development/test-only mock WhatsApp OTP provider. Strictly blocked in production. */
export class DevelopmentMockWhatsAppProvider implements WhatsAppOtpProvider {
  readonly name: WhatsAppProviderName = 'mock';
  private readonly sink?: (msg: { mobileE164: string; otpCode: string; requestId: string }) => void;

  constructor(sink?: (msg: { mobileE164: string; otpCode: string; requestId: string }) => void) {
    this.sink = sink;
  }

  isConfigured(): boolean {
    return !isProductionRuntime();
  }

  async sendOtp(params: {
    mobileE164: string;
    mobileDigits: string;
    otpCode: string;
    expirySeconds: number;
  }): Promise<WhatsAppOtpSendResult> {
    if (isProductionRuntime()) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'rejected',
        errorCode: 'NOT_CONFIGURED',
        safeMessage: 'Mock WhatsApp provider is disabled in production.',
      };
    }
    const requestId = `wamock-${crypto.randomUUID().slice(0, 8)}`;
    if (this.sink) {
      this.sink({ mobileE164: params.mobileE164, otpCode: params.otpCode, requestId });
    }
    return {
      accepted: true,
      provider: this.name,
      providerRequestId: requestId,
      deliveryStatus: 'accepted_by_provider',
    };
  }
}

let testWhatsAppProviderOverride: WhatsAppOtpProvider | null = null;

/** For automated tests only; blocked unconditionally in production runtime. */
export function setTestWhatsAppOtpProvider(provider: WhatsAppOtpProvider | null): void {
  if (isProductionRuntime() && provider !== null) {
    throw new Error('Test WhatsApp OTP provider override is disabled in production.');
  }
  testWhatsAppProviderOverride = provider;
}

export function createWhatsAppOtpProvider(
  config: WhatsAppOtpConfig,
  hospitalOverride?: {
    accessToken?: string;
    phoneNumberId?: string;
    apiVersion?: string;
    otpTemplateName?: string;
  }
): WhatsAppOtpProvider | null {
  if (!config.isProduction && testWhatsAppProviderOverride) {
    return testWhatsAppProviderOverride;
  }
  if (config.providerName === 'meta') {
    return new MetaCloudAPIProvider({
      accessToken: hospitalOverride?.accessToken,
      phoneNumberId: hospitalOverride?.phoneNumberId,
      apiVersion: hospitalOverride?.apiVersion,
      templateName: hospitalOverride?.otpTemplateName,
      timeoutMs: config.timeoutMs,
    });
  }
  if (config.providerName === 'msg91_whatsapp') {
    return new MSG91WhatsAppProvider({ timeoutMs: config.timeoutMs });
  }
  if (config.providerName === 'mock' && config.allowMockInDev && !config.isProduction) {
    return new DevelopmentMockWhatsAppProvider();
  }
  return null;
}

/** Verify Meta WhatsApp Webhook X-Hub-Signature-256 header using constant-time HMAC compare. */
export function verifyMetaWebhookSignature(
  rawBody: string,
  headerSignature: string | undefined,
  appSecret: string
): boolean {
  if (!headerSignature || !appSecret) return false;
  const cleaned = headerSignature.trim().toLowerCase();
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex')}`;
  const a = Buffer.from(cleaned, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function mapWhatsAppDeliveryToOtpStatus(raw: string): SmsDeliveryStatus | null {
  const s = raw.trim().toLowerCase();
  if (s === 'delivered' || s === 'read') return 'delivered';
  if (s === 'sent') return 'accepted_by_provider';
  if (s === 'failed' || s === 'rejected') return 'failed';
  return null;
}

export function adaptWhatsAppResultToSendMeta(res: WhatsAppOtpSendResult): Pick<
  SmsSendResult,
  'accepted' | 'providerRequestId' | 'errorCode' | 'safeMessage'
> {
  return {
    accepted: res.accepted,
    providerRequestId: res.providerRequestId,
    errorCode: res.errorCode,
    safeMessage: res.safeMessage,
  };
}

export { safeOtpLog };
