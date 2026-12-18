const SENSITIVE_KEYS = new Set([
  'fullname',
  'patientname',
  'localname',
  'mobile',
  'alternatemobile',
  'phone',
  'email',
  'dob',
  'addressline1',
  'abhanumber',
  'abhaaddress',
  'idproofnumber',
  'idproofnumbermasked',
  'passworddemo',
  'otpcode',
  'guardianname',
  'emergencycontactname',
  'emergencycontactmobile',
  'photodataurl',
  'chiefcomplaint',
  'subjective',
  'historyofpresentillness',
  'pastmedicalhistory',
  'objective',
  'examinationfindings',
  'assessment',
  'plan',
  'clinicalindication',
  'diagnosissummary',
  'allergies',
  'alerts',
  'notes',
]);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function scrubPhiString(text: string, knownTokens: string[] = []): string {
  let out = text;

  // Redact ABHA numbers (XX-XXXX-XXXX-XXXX)
  out = out.replace(/\b\d{2}-\d{4}-\d{4}-\d{4}\b/g, '[REDACTED_ABHA]');

  // Redact ABHA addresses
  out = out.replace(/\b[a-zA-Z0-9._-]+@(?:abdm|sbx)\b/gi, '[REDACTED_ABHA_ADDR]');

  // Redact 12-digit Aadhaar or masked XXXX-XXXX-1234 patterns
  out = out.replace(/\b(?:X{4}|x{4}|\d{4})[-\s]?(?:X{4}|x{4}|\d{4})[-\s]?\d{4}\b/g, '[REDACTED_ID]');

  // Redact 10-digit Indian mobile numbers (optional +91)
  out = out.replace(/(?:\+91[-\s]?)?(?<!\d)[6-9]\d{9}(?!\d)/g, '[REDACTED_MOBILE]');

  // Redact email addresses
  out = out.replace(/\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g, '[REDACTED_EMAIL]');

  // Redact explicit patient tokens (names, mobiles, UHIDs if requested)
  for (const rawTok of knownTokens) {
    const tok = rawTok.trim();
    if (tok.length < 3) continue;
    out = out.replace(new RegExp(escapeRegex(tok), 'gi'), '[REDACTED_PHI]');
  }

  return out;
}

export function scrubForLog(
  value: unknown,
  knownTokens: string[] = [],
  depth = 0
): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return scrubPhiString(value, knownTokens);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubPhiString(value.message, knownTokens),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubForLog(item, knownTokens, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = scrubForLog(v, knownTokens, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export interface SafeLogRecord {
  ts: string;
  level: 'info' | 'warn' | 'error';
  eventCode: string;
  payload: unknown;
}

export function buildSafeLogEntry(
  level: 'info' | 'warn' | 'error',
  eventCode: string,
  payload?: unknown,
  knownTokens: string[] = []
): SafeLogRecord {
  return {
    ts: new Date().toISOString(),
    level,
    eventCode,
    payload: payload !== undefined ? scrubForLog(payload, knownTokens) : undefined,
  };
}

export function safeLog(
  level: 'info' | 'warn' | 'error',
  eventCode: string,
  payload?: unknown,
  knownTokens: string[] = [],
  sink?: (line: string) => void
): SafeLogRecord {
  const entry = buildSafeLogEntry(level, eventCode, payload, knownTokens);
  const serialized = JSON.stringify(entry);
  if (sink) {
    sink(serialized);
  }
  return entry;
}
