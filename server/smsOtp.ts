import crypto from 'node:crypto';

export type SmsProviderName = 'msg91' | 'fast2sms' | 'twilio_verify' | 'mock';
export type SmsDeliveryStatus =
  | 'pending_provider'
  | 'accepted_by_provider'
  | 'delivered'
  | 'failed'
  | 'rejected';

export interface SmsSendResult {
  accepted: boolean;
  provider: SmsProviderName;
  providerRequestId?: string;
  deliveryStatus: SmsDeliveryStatus;
  errorCode?: 'NOT_CONFIGURED' | 'PROVIDER_REJECTED' | 'PROVIDER_TIMEOUT' | 'NETWORK_ERROR';
  safeMessage?: string;
}

export interface SmsVerifyResult {
  verified: boolean;
  reason?: 'incorrect' | 'expired' | 'provider_error' | 'unavailable';
  safeMessage?: string;
}

export interface SmsProvider {
  readonly name: SmsProviderName;
  readonly mode: 'server_generated' | 'provider_managed';
  isConfigured(): boolean;
  sendOtp(params: {
    mobileE164: string;
    mobile10: string;
    otpCode?: string;
    expirySeconds: number;
  }): Promise<SmsSendResult>;
  verifyOtp?(params: { mobileE164: string; otpCode: string }): Promise<SmsVerifyResult>;
}

export interface OtpConfig {
  providerName: SmsProviderName | 'none';
  expirySeconds: number;
  resendCooldownSeconds: number;
  maxAttempts: number;
  lockoutSeconds: number;
  dailySmsLimit: number;
  perMobileWindowSeconds: number;
  perMobileWindowMax: number;
  perIpWindowSeconds: number;
  perIpWindowMax: number;
  webhookSecret: string;
  isProduction: boolean;
  allowMockInDev: boolean;
  timeoutMs: number;
}

export interface OtpChallengeRecord {
  id: string;
  mobileHash: string;
  mobileLast4: string;
  mobileE164: string;
  otpHash?: string;
  provider: SmsProviderName | 'none';
  providerMode: 'server_generated' | 'provider_managed';
  providerRequestId?: string;
  deliveryStatus: SmsDeliveryStatus;
  deliveryUpdatedAt?: string;
  tenantId: string;
  hospitalId: string;
  patientIds: string[];
  isDecoy: boolean;
  status: 'pending' | 'consuming' | 'consumed' | 'expired' | 'locked' | 'invalidated' | 'provider_failed';
  attempts: number;
  maxAttempts: number;
  resendCount: number;
  createdAt: string;
  lastSentAt: string;
  expiresAt: string;
  consumedAt?: string;
}

export interface OtpRateLimitBucket {
  timestamps: number[];
  lockedUntil?: number;
}

export interface OtpStateStore {
  version: 1;
  challenges: OtpChallengeRecord[];
  mobileLimits: Record<string, OtpRateLimitBucket>;
  ipLimits: Record<string, OtpRateLimitBucket>;
  dailyCounter: { dateKey: string; count: number };
}

export interface SafeOtpLogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error';
  event: string;
  meta?: Record<string, string | number | boolean | null | undefined>;
}

const MAX_STORED_CHALLENGES = 1000;
const ALLOWED_LOG_META_KEYS = new Set([
  'provider',
  'challengeId',
  'mobileLast4',
  'tenantId',
  'hospitalId',
  'deliveryStatus',
  'errorCode',
  'statusCode',
  'attempts',
  'resendCount',
  'expirySeconds',
  'reason',
  'matchedCount',
  'isDecoy',
  'dailyCount',
]);

export function createEmptyOtpState(): OtpStateStore {
  return {
    version: 1,
    challenges: [],
    mobileLimits: {},
    ipLimits: {},
    dailyCounter: { dateKey: todayDateKey(), count: 0 },
  };
}

export function todayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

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

export function isProductionRuntime(): boolean {
  const nodeEnv = normalizeEnv(process.env.NODE_ENV).toLowerCase();
  const vercelEnv = normalizeEnv(process.env.VERCEL_ENV).toLowerCase();
  if (vercelEnv === 'production') return true;
  if (nodeEnv === 'production') return true;
  return false;
}

export function loadOtpConfig(): OtpConfig {
  const isProd = isProductionRuntime();
  const rawProvider = normalizeEnv(process.env.SMS_PROVIDER).toLowerCase();
  let providerName: SmsProviderName | 'none' = 'none';

  if (rawProvider === 'twilio') {
    providerName = 'twilio_verify';
  } else if (rawProvider === 'msg91' || rawProvider === 'fast2sms' || rawProvider === 'twilio_verify' || rawProvider === 'mock') {
    providerName = rawProvider;
  } else if (!rawProvider) {
    // Auto-detect configured real provider without ever silently enabling mock
    if (normalizeEnv(process.env.MSG91_AUTH_KEY) && normalizeEnv(process.env.MSG91_TEMPLATE_ID)) {
      providerName = 'msg91';
    } else if (
      normalizeEnv(process.env.TWILIO_ACCOUNT_SID) &&
      normalizeEnv(process.env.TWILIO_AUTH_TOKEN) &&
      normalizeEnv(process.env.TWILIO_VERIFY_SERVICE_SID)
    ) {
      providerName = 'twilio_verify';
    } else if (normalizeEnv(process.env.FAST2SMS_API_KEY)) {
      providerName = 'fast2sms';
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
    dailySmsLimit: clampInt(process.env.OTP_DAILY_SMS_LIMIT, 200, 1, 100000),
    perMobileWindowSeconds: 15 * 60,
    perMobileWindowMax: clampInt(process.env.OTP_PER_MOBILE_LIMIT, 5, 1, 20),
    perIpWindowSeconds: 15 * 60,
    perIpWindowMax: clampInt(process.env.OTP_PER_IP_LIMIT, 12, 1, 100),
    webhookSecret: normalizeEnv(process.env.SMS_WEBHOOK_SECRET),
    isProduction: isProd,
    allowMockInDev,
    timeoutMs: 10_000,
  };
}

export function normalizeIndianMobile(raw: unknown): {
  valid: boolean;
  mobile10: string;
  mobileE164: string;
} {
  if (typeof raw !== 'string') {
    return { valid: false, mobile10: '', mobileE164: '' };
  }
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  let digits = cleaned;
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (digits.startsWith('0091')) digits = digits.slice(4);
  else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);

  if (!/^[6-9]\d{9}$/.test(digits)) {
    return { valid: false, mobile10: '', mobileE164: '' };
  }
  return {
    valid: true,
    mobile10: digits,
    mobileE164: `+91${digits}`,
  };
}

export function generateSecureOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function hashOtpValue(challengeId: string, mobileE164: string, otpCode: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${challengeId}:${mobileE164}:${otpCode}`)
    .digest('hex');
}

export function hashIdentifier(value: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`id:${value}`).digest('hex').slice(0, 32);
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

export function verifyWebhookSignature(rawBody: string, headerSig: string, secret: string): boolean {
  if (!secret || !headerSig) return false;
  const cleanSig = headerSig.replace(/^sha256=/i, '').trim();
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return timingSafeEqualHex(cleanSig, expected);
}

let customLogSink: ((entry: SafeOtpLogEntry) => void) | null = null;

export function setOtpLogSink(sink: ((entry: SafeOtpLogEntry) => void) | null): void {
  customLogSink = sink;
}

export function safeOtpLog(
  level: 'info' | 'warn' | 'error',
  event: string,
  meta?: Record<string, string | number | boolean | null | undefined>
): SafeOtpLogEntry {
  const sanitizedMeta: Record<string, string | number | boolean | null | undefined> = {};
  if (meta) {
    for (const [k, v] of Object.entries(meta)) {
      if (!ALLOWED_LOG_META_KEYS.has(k)) continue;
      if (typeof v === 'string') {
        sanitizedMeta[k] = v.replace(/(?:\+?91[-\s]?)?[6-9]\d{9}/g, '[REDACTED_MOBILE]').slice(0, 120);
      } else {
        sanitizedMeta[k] = v;
      }
    }
  }
  const entry: SafeOtpLogEntry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...(Object.keys(sanitizedMeta).length > 0 ? { meta: sanitizedMeta } : {}),
  };
  if (customLogSink) {
    customLogSink(entry);
  } else {
    const line = JSON.stringify(entry);
    if (level === 'error') console.error('[taqvion-otp]', line);
    else if (level === 'warn') console.warn('[taqvion-otp]', line);
    else console.info('[taqvion-otp]', line);
  }
  return entry;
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

export class MSG91Provider implements SmsProvider {
  readonly name: SmsProviderName = 'msg91';
  readonly mode = 'server_generated' as const;
  private readonly authKey: string;
  private readonly templateId: string;
  private readonly senderId: string;
  private readonly timeoutMs: number;

  constructor(opts?: { authKey?: string; templateId?: string; senderId?: string; timeoutMs?: number }) {
    this.authKey = normalizeEnv(opts?.authKey ?? process.env.MSG91_AUTH_KEY);
    this.templateId = normalizeEnv(opts?.templateId ?? process.env.MSG91_TEMPLATE_ID);
    this.senderId = normalizeEnv(opts?.senderId ?? process.env.MSG91_SENDER_ID);
    this.timeoutMs = opts?.timeoutMs ?? 10_000;
  }

  isConfigured(): boolean {
    return Boolean(this.authKey && this.templateId);
  }

  async sendOtp(params: {
    mobileE164: string;
    mobile10: string;
    otpCode?: string;
    expirySeconds: number;
  }): Promise<SmsSendResult> {
    if (!this.isConfigured() || !params.otpCode) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'failed',
        errorCode: 'NOT_CONFIGURED',
        safeMessage: 'MSG91 credentials or template ID missing.',
      };
    }

    const mobileDigits = `91${params.mobile10}`;
    const otpExpiryMinutes = Math.max(1, Math.round(params.expirySeconds / 60));
    const url = new URL('https://control.msg91.com/api/v5/otp');
    url.searchParams.set('template_id', this.templateId);
    url.searchParams.set('mobile', mobileDigits);
    url.searchParams.set('otp', params.otpCode);
    url.searchParams.set('otp_expiry', String(otpExpiryMinutes));
    url.searchParams.set('otp_length', '6');

    const payload: Record<string, unknown> = {};
    if (this.senderId) {
      payload.sender = this.senderId;
    }

    try {
      const res = await fetchWithTimeout(
        url.toString(),
        {
          method: 'POST',
          headers: {
            authkey: this.authKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        },
        this.timeoutMs
      );
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const type = String(data.type || '').toLowerCase();
      if (res.ok && type !== 'error') {
        const reqId = typeof data.request_id === 'string' ? data.request_id : undefined;
        return {
          accepted: true,
          provider: this.name,
          providerRequestId: reqId,
          deliveryStatus: 'accepted_by_provider',
        };
      }
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'rejected',
        errorCode: 'PROVIDER_REJECTED',
        safeMessage: `MSG91 rejected OTP request (HTTP ${res.status}).`,
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'failed',
        errorCode: isAbort ? 'PROVIDER_TIMEOUT' : 'NETWORK_ERROR',
        safeMessage: isAbort ? 'MSG91 request timed out.' : 'MSG91 network error.',
      };
    }
  }
}

export class Fast2SMSProvider implements SmsProvider {
  readonly name: SmsProviderName = 'fast2sms';
  readonly mode = 'server_generated' as const;
  private readonly apiKey: string;
  private readonly route: string;
  private readonly senderId: string;
  private readonly templateId: string;
  private readonly timeoutMs: number;

  constructor(opts?: {
    apiKey?: string;
    route?: string;
    senderId?: string;
    templateId?: string;
    timeoutMs?: number;
  }) {
    this.apiKey = normalizeEnv(opts?.apiKey ?? process.env.FAST2SMS_API_KEY);
    this.route = normalizeEnv(opts?.route ?? process.env.FAST2SMS_ROUTE) || 'otp';
    this.senderId = normalizeEnv(opts?.senderId ?? process.env.FAST2SMS_SENDER_ID);
    this.templateId = normalizeEnv(opts?.templateId ?? process.env.FAST2SMS_TEMPLATE_ID);
    this.timeoutMs = opts?.timeoutMs ?? 10_000;
  }

  isConfigured(): boolean {
    if (!this.apiKey) return false;
    if (this.route === 'dlt') return Boolean(this.senderId && this.templateId);
    return true;
  }

  async sendOtp(params: {
    mobileE164: string;
    mobile10: string;
    otpCode?: string;
    expirySeconds: number;
  }): Promise<SmsSendResult> {
    if (!this.isConfigured() || !params.otpCode) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'failed',
        errorCode: 'NOT_CONFIGURED',
        safeMessage: 'Fast2SMS credentials missing.',
      };
    }

    const body: Record<string, unknown> =
      this.route === 'dlt'
        ? {
            route: 'dlt',
            sender_id: this.senderId,
            message: this.templateId,
            variables_values: params.otpCode,
            numbers: params.mobile10,
          }
        : {
            route: 'otp',
            variables_values: params.otpCode,
            numbers: params.mobile10,
          };

    try {
      const res = await fetchWithTimeout(
        'https://www.fast2sms.com/dev/bulkV2',
        {
          method: 'POST',
          headers: {
            authorization: this.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
        this.timeoutMs
      );
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok && data.return === true) {
        const reqId = typeof data.request_id === 'string' ? data.request_id : undefined;
        return {
          accepted: true,
          provider: this.name,
          providerRequestId: reqId,
          deliveryStatus: 'accepted_by_provider',
        };
      }
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'rejected',
        errorCode: 'PROVIDER_REJECTED',
        safeMessage: `Fast2SMS rejected OTP request (HTTP ${res.status}).`,
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'failed',
        errorCode: isAbort ? 'PROVIDER_TIMEOUT' : 'NETWORK_ERROR',
        safeMessage: isAbort ? 'Fast2SMS request timed out.' : 'Fast2SMS network error.',
      };
    }
  }
}

export class TwilioVerifyProvider implements SmsProvider {
  readonly name: SmsProviderName = 'twilio_verify';
  readonly mode = 'provider_managed' as const;
  private readonly accountSid: string;
  private readonly authToken: string;
  private readonly serviceSid: string;
  private readonly timeoutMs: number;

  constructor(opts?: {
    accountSid?: string;
    authToken?: string;
    serviceSid?: string;
    timeoutMs?: number;
  }) {
    this.accountSid = normalizeEnv(opts?.accountSid ?? process.env.TWILIO_ACCOUNT_SID);
    this.authToken = normalizeEnv(opts?.authToken ?? process.env.TWILIO_AUTH_TOKEN);
    this.serviceSid = normalizeEnv(opts?.serviceSid ?? process.env.TWILIO_VERIFY_SERVICE_SID);
    this.timeoutMs = opts?.timeoutMs ?? 10_000;
  }

  isConfigured(): boolean {
    return Boolean(this.accountSid && this.authToken && this.serviceSid);
  }

  private getAuthHeader(): string {
    return `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64')}`;
  }

  async sendOtp(params: { mobileE164: string; mobile10: string; expirySeconds: number }): Promise<SmsSendResult> {
    if (!this.isConfigured()) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'failed',
        errorCode: 'NOT_CONFIGURED',
        safeMessage: 'Twilio Verify credentials missing.',
      };
    }

    const url = `https://verify.twilio.com/v2/Services/${encodeURIComponent(this.serviceSid)}/Verifications`;
    const form = new URLSearchParams({ To: params.mobileE164, Channel: 'sms' });

    try {
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: {
            Authorization: this.getAuthHeader(),
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
        },
        this.timeoutMs
      );
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok && (data.status === 'pending' || data.status === 'approved')) {
        return {
          accepted: true,
          provider: this.name,
          providerRequestId: typeof data.sid === 'string' ? data.sid : undefined,
          deliveryStatus: 'accepted_by_provider',
        };
      }
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'rejected',
        errorCode: 'PROVIDER_REJECTED',
        safeMessage: `Twilio Verify rejected OTP request (HTTP ${res.status}).`,
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'failed',
        errorCode: isAbort ? 'PROVIDER_TIMEOUT' : 'NETWORK_ERROR',
        safeMessage: isAbort ? 'Twilio Verify request timed out.' : 'Twilio Verify network error.',
      };
    }
  }

  async verifyOtp(params: { mobileE164: string; otpCode: string }): Promise<SmsVerifyResult> {
    if (!this.isConfigured()) {
      return { verified: false, reason: 'unavailable', safeMessage: 'Twilio Verify credentials missing.' };
    }
    const url = `https://verify.twilio.com/v2/Services/${encodeURIComponent(this.serviceSid)}/VerificationCheck`;
    const form = new URLSearchParams({ To: params.mobileE164, Code: params.otpCode });
    try {
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: {
            Authorization: this.getAuthHeader(),
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
        },
        this.timeoutMs
      );
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok && data.status === 'approved' && data.valid === true) {
        return { verified: true };
      }
      if (res.status === 404) {
        return { verified: false, reason: 'expired' };
      }
      if (res.ok && data.status === 'pending') {
        return { verified: false, reason: 'incorrect' };
      }
      return { verified: false, reason: 'provider_error' };
    } catch {
      return { verified: false, reason: 'provider_error' };
    }
  }
}

export class DevelopmentMockProvider implements SmsProvider {
  readonly name: SmsProviderName = 'mock';
  readonly mode = 'server_generated' as const;
  private readonly sink?: (msg: { mobileE164: string; otpCode: string }) => void;

  constructor(sink?: (msg: { mobileE164: string; otpCode: string }) => void) {
    this.sink = sink;
  }

  isConfigured(): boolean {
    return !isProductionRuntime();
  }

  async sendOtp(params: {
    mobileE164: string;
    mobile10: string;
    otpCode?: string;
    expirySeconds: number;
  }): Promise<SmsSendResult> {
    if (isProductionRuntime()) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: 'rejected',
        errorCode: 'NOT_CONFIGURED',
        safeMessage: 'Mock SMS provider is disabled in production.',
      };
    }
    if (this.sink && params.otpCode) {
      this.sink({ mobileE164: params.mobileE164, otpCode: params.otpCode });
    }
    return {
      accepted: true,
      provider: this.name,
      providerRequestId: `mock-${crypto.randomUUID().slice(0, 8)}`,
      deliveryStatus: 'accepted_by_provider',
    };
  }
}

let testProviderOverride: SmsProvider | null = null;

/** For automated tests only; blocked unconditionally in production runtime. */
export function setTestSmsProvider(provider: SmsProvider | null): void {
  if (isProductionRuntime() && provider !== null) {
    throw new Error('Test SMS provider override is disabled in production.');
  }
  testProviderOverride = provider;
}

export function createSmsProvider(config: OtpConfig): SmsProvider | null {
  if (!config.isProduction && testProviderOverride) {
    return testProviderOverride;
  }
  switch (config.providerName) {
    case 'msg91':
      return new MSG91Provider({ timeoutMs: config.timeoutMs });
    case 'fast2sms':
      return new Fast2SMSProvider({ timeoutMs: config.timeoutMs });
    case 'twilio_verify':
      return new TwilioVerifyProvider({ timeoutMs: config.timeoutMs });
    case 'mock':
      if (!config.isProduction && config.allowMockInDev) {
        return new DevelopmentMockProvider();
      }
      return null;
    default:
      return null;
  }
}

export function pruneOtpState(store: OtpStateStore, nowMs = Date.now()): void {
  const cutoff = nowMs - 24 * 60 * 60 * 1000;
  store.challenges = store.challenges
    .filter((c) => {
      const created = Date.parse(c.createdAt) || 0;
      if (created < cutoff) return false;
      return true;
    })
    .slice(0, MAX_STORED_CHALLENGES);

  for (const map of [store.mobileLimits, store.ipLimits]) {
    for (const [k, bucket] of Object.entries(map)) {
      const recent = (bucket.timestamps || []).filter((ts) => ts >= nowMs - 3600_000);
      const locked = bucket.lockedUntil && bucket.lockedUntil > nowMs ? bucket.lockedUntil : undefined;
      if (recent.length === 0 && !locked) {
        delete map[k];
      } else {
        map[k] = { timestamps: recent, ...(locked ? { lockedUntil: locked } : {}) };
      }
    }
  }

  const today = todayDateKey();
  if (!store.dailyCounter || store.dailyCounter.dateKey !== today) {
    store.dailyCounter = { dateKey: today, count: 0 };
  }
}

export function checkAndRecordRateLimit(
  map: Record<string, OtpRateLimitBucket>,
  key: string,
  windowSeconds: number,
  maxRequests: number,
  nowMs = Date.now()
): { allowed: boolean; retryAfterSeconds?: number } {
  const bucket = map[key] || { timestamps: [] };
  if (bucket.lockedUntil && bucket.lockedUntil > nowMs) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.lockedUntil - nowMs) / 1000)),
    };
  }
  const windowStart = nowMs - windowSeconds * 1000;
  const recent = (bucket.timestamps || []).filter((t) => t >= windowStart);
  if (recent.length >= maxRequests) {
    const oldest = recent[0] ?? nowMs;
    const retry = Math.max(1, Math.ceil((oldest + windowSeconds * 1000 - nowMs) / 1000));
    map[key] = { timestamps: recent };
    return { allowed: false, retryAfterSeconds: retry };
  }
  recent.push(nowMs);
  map[key] = { timestamps: recent };
  return { allowed: true };
}
