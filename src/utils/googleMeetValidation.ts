/**
 * Strict, client-safe Google Meet URL validation and masking helpers.
 * Accepts legitimate HTTPS Google Meet room URLs only (e.g., https://meet.google.com/abc-defg-hij).
 * Never performs network fetches or substring hostname checks.
 */

const GOOGLE_MEET_CODE_PATH_RE = /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/i;

export interface GoogleMeetValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  meetingCode?: string;
  maskedUrl?: string;
  reason?: string;
}

export function validateGoogleMeetUrl(rawUrl: string): GoogleMeetValidationResult {
  if (typeof rawUrl !== 'string') {
    return { valid: false, reason: 'Google Meet URL is required.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Google Meet URL is required.' };
  }
  // Reject control characters or whitespace inside URL
  if (/[\u0000-\u001F\u007F\s]/.test(trimmed)) {
    return { valid: false, reason: 'Google Meet URL contains invalid characters or spaces.' };
  }
  // Reject non-HTTPS schemes explicitly (including javascript:, data:, http:)
  if (!/^https:\/\//i.test(trimmed)) {
    return { valid: false, reason: 'Only HTTPS Google Meet URLs (https://meet.google.com/...) are allowed.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Enter a valid HTTPS Google Meet URL (e.g., https://meet.google.com/abc-defg-hij).' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Only HTTPS Google Meet URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Embedded credentials are not allowed in meeting URLs.' };
  }
  if (parsed.port) {
    return { valid: false, reason: 'Custom ports are not allowed in Google Meet URLs.' };
  }
  // Exact hostname check — blocks subdomains, suffixes, and lookalikes
  if (parsed.hostname.toLowerCase() !== 'meet.google.com') {
    return {
      valid: false,
      reason: 'Only official Google Meet links on meet.google.com are allowed (no external redirects or lookalike domains).',
    };
  }
  // Block query parameters and fragments that could introduce unexpected redirects
  if (parsed.search || parsed.hash) {
    return {
      valid: false,
      reason: 'Remove query parameters or fragments from the Google Meet URL. Use only https://meet.google.com/xxx-xxxx-xxx.',
    };
  }

  const match = parsed.pathname.match(GOOGLE_MEET_CODE_PATH_RE);
  if (!match) {
    return {
      valid: false,
      reason: 'Invalid Google Meet room code. Expected format: https://meet.google.com/abc-defg-hij',
    };
  }

  const meetingCode = match[1].toLowerCase();
  const normalizedUrl = `https://meet.google.com/${meetingCode}`;
  return {
    valid: true,
    normalizedUrl,
    meetingCode,
    maskedUrl: maskMeetingUrl(normalizedUrl),
  };
}

export function maskMeetingUrl(url: string | undefined | null): string {
  if (!url) return '';
  const trimmed = String(url).trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const match = parsed.pathname.match(GOOGLE_MEET_CODE_PATH_RE);
    if (parsed.hostname.toLowerCase() === 'meet.google.com' && match) {
      const code = match[1].toLowerCase();
      return `https://meet.google.com/${code.slice(0, 3)}-••••-${code.slice(-3)}`;
    }
    const seg = parsed.pathname.replace(/^\/+/, '');
    if (seg.length <= 6) return `${parsed.origin}/••••`;
    return `${parsed.origin}/${seg.slice(0, 3)}••••${seg.slice(-3)}`;
  } catch {
    return '••••';
  }
}

export function normalizeGoogleMeetDuplicateKey(url: string): string {
  const checked = validateGoogleMeetUrl(url);
  return checked.valid && checked.normalizedUrl ? checked.normalizedUrl : url.trim().toLowerCase();
}
