import crypto from 'node:crypto';
import {
  maskMeetingUrl,
  validateGoogleMeetUrl,
  type GoogleMeetValidationResult,
} from '../src/utils/googleMeetValidation';

export { maskMeetingUrl, validateGoogleMeetUrl, type GoogleMeetValidationResult };

export type VideoProviderType = 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready';

export interface VideoMeetingResult {
  ok: boolean;
  provider: VideoProviderType;
  meetingId?: string;
  meetingUrl?: string;
  calendarEventId?: string;
  status: 'created' | 'failed' | 'not_configured';
  errorCode?: string;
  errorMessage?: string;
}

export interface VideoProviderContext {
  hospitalId: string;
  teleconsultId: string;
  appointmentId: string;
  summary: string;
  description: string;
  startIso: string;
  durationMinutes: number;
  attendeeEmails?: string[];
  timezone?: string;
}

const DEFAULT_ALLOWED_MANUAL_HOSTS = [
  'meet.google.com',
  'meet.jit.si',
  '8x8.vc',
  'zoom.us',
  'daily.co',
];

function getEncryptionKey(serverSecret: string): Buffer {
  return crypto.createHash('sha256').update(`taqvion-meeting-enc:${serverSecret}`).digest();
}

/** AES-256-GCM authenticated encryption for storing sensitive video meeting URLs at rest. */
export function encryptMeetingUrl(url: string, serverSecret: string): string {
  const iv = crypto.randomBytes(12);
  const key = getEncryptionKey(serverSecret);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(url, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptMeetingUrl(cipherText: string, serverSecret: string): string | null {
  try {
    const parts = cipherText.split('.');
    if (parts.length !== 3) return null;
    const [ivB64, tagB64, dataB64] = parts;
    const key = getEncryptionKey(serverSecret);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64url')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

/** Cryptographically secure opaque token for /consult/join/:token URLs (never sequential IDs). */
export function generateOpaqueConsultToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

/** Deterministic keyed HMAC hash of normalized meeting URL for duplicate detection without decrypting or exposing URLs. */
export function hashMeetingUrlForUniqueness(normalizedUrl: string, serverSecret: string): string {
  return crypto
    .createHmac('sha256', `taqvion-url-uniq:${serverSecret}`)
    .update(normalizedUrl.trim().toLowerCase(), 'utf8')
    .digest('hex');
}

export function normalizeJitsiBaseUrl(raw?: string): string {
  const value = (raw || process.env.JITSI_BASE_URL || 'https://meet.jit.si').trim().replace(/\/+$/, '');
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:') return 'https://meet.jit.si';
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return 'https://meet.jit.si';
  }
}

export function isAllowedManualMeetingUrl(rawUrl: string, customJitsiBaseUrl?: string): {
  valid: boolean;
  normalizedUrl?: string;
  reason?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Meeting URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Enter a valid HTTPS video meeting URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Only HTTPS video meeting links are allowed.' };
  }
  const host = parsed.hostname.toLowerCase();
  const allowedHosts = [...DEFAULT_ALLOWED_MANUAL_HOSTS];
  const jitsiHost = (() => {
    try {
      return new URL(normalizeJitsiBaseUrl(customJitsiBaseUrl)).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  if (jitsiHost && !allowedHosts.includes(jitsiHost)) {
    allowedHosts.push(jitsiHost);
  }
  const extraHosts = (process.env.ALLOWED_MEETING_DOMAINS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  allowedHosts.push(...extraHosts);

  const isAllowed = allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  if (!isAllowed) {
    return {
      valid: false,
      reason: 'Use a verified provider link (Google Meet, Jitsi Meet, Zoom, or Daily).',
    };
  }
  return { valid: true, normalizedUrl: parsed.toString() };
}

/**
 * Generates an unpredictable appointment-specific Jitsi room URL.
 * Format: HMS-TELE-<SANITIZED_APPT_ID>-<SECURE_RANDOM_HEX>
 * Recording is strictly disabled by default via URL config fragment.
 */
export function createJitsiMeeting(ctx: VideoProviderContext, baseUrl?: string): VideoMeetingResult {
  const origin = normalizeJitsiBaseUrl(baseUrl);
  const rawAppt = (ctx.appointmentId || ctx.teleconsultId || 'VISIT').toUpperCase();
  const cleanAppt = rawAppt.replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'VISIT';
  const secureRandom = crypto.randomBytes(8).toString('hex').toUpperCase();
  const opaqueRoomId = `HMS-TELE-${cleanAppt}-${secureRandom}`;
  const roomUrl = `${origin}/${opaqueRoomId}#config.prejoinPageEnabled=true&config.startWithAudioMuted=false&config.startWithVideoMuted=false&config.disableDeepLinking=true&config.localRecording.disable=true&config.fileRecordingsEnabled=false&config.liveStreamingEnabled=false`;
  return {
    ok: true,
    provider: 'jitsi',
    meetingId: opaqueRoomId,
    meetingUrl: roomUrl,
    status: 'created',
  };
}

export async function createGoogleMeetEvent(
  ctx: VideoProviderContext,
  creds: {
    clientId?: string;
    clientSecret?: string;
    refreshToken?: string;
    calendarId?: string;
    liveAccessToken?: string;
  }
): Promise<VideoMeetingResult> {
  let accessToken = (creds.liveAccessToken || '').trim();
  const calendarId = (creds.calendarId || 'primary').trim() || 'primary';

  if (!accessToken) {
    if (!creds.clientId || !creds.clientSecret || !creds.refreshToken) {
      return {
        ok: false,
        provider: 'google_meet',
        status: 'not_configured',
        errorCode: 'GOOGLE_NOT_CONNECTED',
        errorMessage:
          'Google Calendar & Meet is not connected for this hospital. Configure Google OAuth credentials in Admin → Branding & Integrations, switch to Jitsi Meet, or assign a verified manual link.',
      };
    }
    try {
      const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
          refresh_token: creds.refreshToken,
          grant_type: 'refresh_token',
        }),
      });
      const tokenJson = (await tokenResp.json().catch(() => ({}))) as {
        access_token?: string;
        error_description?: string;
      };
      if (!tokenResp.ok || !tokenJson.access_token) {
        return {
          ok: false,
          provider: 'google_meet',
          status: 'failed',
          errorCode: 'GOOGLE_AUTH_FAILED',
          errorMessage: tokenJson.error_description || 'Failed to exchange Google OAuth refresh token.',
        };
      }
      accessToken = tokenJson.access_token;
    } catch (err) {
      return {
        ok: false,
        provider: 'google_meet',
        status: 'failed',
        errorCode: 'GOOGLE_AUTH_ERROR',
        errorMessage: err instanceof Error ? err.message : 'Network error reaching Google OAuth.',
      };
    }
  }

  const startMs = new Date(ctx.startIso).getTime();
  const validStart = Number.isNaN(startMs) ? new Date() : new Date(startMs);
  const validEnd = new Date(validStart.getTime() + Math.max(5, Math.min(180, ctx.durationMinutes || 20)) * 60_000);
  const requestId = `hms-${ctx.teleconsultId || crypto.randomUUID()}-${Date.now()}`;

  try {
    const gResp = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?conferenceDataVersion=1`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          summary: ctx.summary,
          description: ctx.description,
          start: { dateTime: validStart.toISOString(), timeZone: ctx.timezone || 'Asia/Kolkata' },
          end: { dateTime: validEnd.toISOString(), timeZone: ctx.timezone || 'Asia/Kolkata' },
          attendees: (ctx.attendeeEmails || []).filter((e) => e.includes('@')).map((email) => ({ email })),
          conferenceData: {
            createRequest: {
              requestId,
              conferenceSolutionKey: { type: 'hangoutsMeet' },
            },
          },
        }),
      }
    );
    const eventJson = (await gResp.json().catch(() => ({}))) as {
      id?: string;
      hangoutLink?: string;
      conferenceData?: { conferenceId?: string; entryPoints?: { entryPointType?: string; uri?: string }[] };
      error?: { message?: string };
    };
    if (!gResp.ok) {
      return {
        ok: false,
        provider: 'google_meet',
        status: 'failed',
        errorCode: 'GOOGLE_API_ERROR',
        errorMessage: eventJson?.error?.message || `Google Calendar API error (HTTP ${gResp.status})`,
      };
    }
    const meetingUrl =
      eventJson.hangoutLink ||
      eventJson.conferenceData?.entryPoints?.find((ep) => ep.entryPointType === 'video')?.uri;
    if (!meetingUrl) {
      return {
        ok: false,
        provider: 'google_meet',
        status: 'failed',
        errorCode: 'GOOGLE_MEET_MISSING',
        errorMessage: 'Google Calendar event was created, but no Meet link was returned.',
      };
    }
    return {
      ok: true,
      provider: 'google_meet',
      meetingUrl,
      meetingId: eventJson.conferenceData?.conferenceId,
      calendarEventId: eventJson.id,
      status: 'created',
    };
  } catch (err) {
    return {
      ok: false,
      provider: 'google_meet',
      status: 'failed',
      errorCode: 'GOOGLE_API_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Network error calling Google Calendar API.',
    };
  }
}

export async function cancelGoogleMeetEvent(
  calendarEventId: string,
  creds: {
    clientId?: string;
    clientSecret?: string;
    refreshToken?: string;
    calendarId?: string;
  }
): Promise<{ ok: boolean; error?: string }> {
  if (!calendarEventId || !creds.clientId || !creds.clientSecret || !creds.refreshToken) {
    return { ok: false, error: 'Google Calendar credentials or event ID missing.' };
  }
  const calendarId = (creds.calendarId || 'primary').trim() || 'primary';
  try {
    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    const tokenJson = (await tokenResp.json().catch(() => ({}))) as { access_token?: string };
    if (!tokenResp.ok || !tokenJson.access_token) {
      return { ok: false, error: 'Failed to refresh Google OAuth token.' };
    }
    const delResp = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(calendarEventId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      }
    );
    if (!delResp.ok && delResp.status !== 404 && delResp.status !== 410) {
      return { ok: false, error: `Google Calendar cancel failed (HTTP ${delResp.status}).` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error cancelling event.' };
  }
}
