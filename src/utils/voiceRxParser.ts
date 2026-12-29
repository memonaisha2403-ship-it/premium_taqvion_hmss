export type VoiceRxLanguage = 'en-IN' | 'hi-IN' | 'gu-IN';

export interface VoiceRxDraftLine {
  id: string;
  rawClause: string;
  medicationText: string;
  dose: string | null;
  frequency: string | null;
  durationDays: number | null;
  timingInstruction: string | null;
  route: string;
  confidence: 'low' | 'medium';
  safetyFlags: string[];
  doctorVerified: boolean;
}

export interface VoiceRxParseResult {
  rawTranscript: string;
  language: VoiceRxLanguage;
  lines: VoiceRxDraftLine[];
  globalWarnings: string[];
  canCopyDraft: false;
}

export const SAMPLE_VOICE_RX_TRANSCRIPTS: {
  id: string;
  label: string;
  language: VoiceRxLanguage;
  text: string;
}[] = [
  {
    id: 'demo-uri',
    label: 'Synthetic Demo — Fever & URI',
    language: 'en-IN',
    text:
      'Paracetamol 500 mg twice daily after food for 3 days. ' +
      'Pantoprazole 40 mg once daily before breakfast for 5 days. ' +
      'Cetirizine 10 mg at bedtime for 3 days.',
  },
  {
    id: 'demo-incomplete',
    label: 'Synthetic Demo — Missing Dose Warning',
    language: 'en-IN',
    text:
      'Amoxicillin 500 mg three times daily for 5 days. ' +
      'Tramadol SOS after food. ' +
      'Azithromycin once daily.',
  },
];

const HIGH_ALERT_TERMS = [
  'insulin',
  'warfarin',
  'heparin',
  'enoxaparin',
  'methotrexate',
  'morphine',
  'tramadol',
  'fentanyl',
  'alprazolam',
  'clonazepam',
  'diazepam',
  'codeine',
  'digoxin',
  'lithium',
  'potassium chloride',
];

const FREQUENCY_PATTERNS: { regex: RegExp; normalized: string }[] = [
  { regex: /\b(qid|four times (?:a |daily|per day)|4\s*times(?: a day)?|1-1-1-1)\b/i, normalized: 'QID (4x daily)' },
  { regex: /\b(tid|tds|three times (?:a |daily|per day)|thrice daily|3\s*times(?: a day)?|1-1-1)\b/i, normalized: 'TID (3x daily)' },
  { regex: /\b(bd|bid|twice (?:a |daily|per day)|2\s*times(?: a day)?|1-0-1)\b/i, normalized: 'BD (2x daily)' },
  { regex: /\b(od|once (?:a |daily|per day)|daily|1-0-0|0-0-1)\b/i, normalized: 'OD (Once daily)' },
  { regex: /\b(hs|at bedtime|bedtime|at night|nightly)\b/i, normalized: 'HS (At bedtime)' },
  { regex: /\b(sos|prn|as needed|when needed|if required)\b/i, normalized: 'SOS (As needed)' },
  { regex: /\b(stat|immediately|single dose)\b/i, normalized: 'STAT (Immediate)' },
];

const TIMING_PATTERNS: { regex: RegExp; normalized: string }[] = [
  { regex: /\bbefore breakfast\b/i, normalized: 'Before breakfast' },
  { regex: /\bbefore (?:food|meal|meals|eating)\b/i, normalized: 'Before food' },
  { regex: /\bafter (?:food|meal|meals|eating|dinner|lunch)\b/i, normalized: 'After food' },
  { regex: /\bempty stomach\b/i, normalized: 'Empty stomach' },
  { regex: /\bwith food\b/i, normalized: 'With food' },
  { regex: /\bwith water\b/i, normalized: 'With water' },
  { regex: /\bat bedtime\b/i, normalized: 'At bedtime' },
];

const ROUTE_PATTERNS: { regex: RegExp; normalized: string }[] = [
  { regex: /\b(iv|intravenous)\b/i, normalized: 'IV' },
  { regex: /\b(im|intramuscular)\b/i, normalized: 'IM' },
  { regex: /\b(sc|subcutaneous)\b/i, normalized: 'SC' },
  { regex: /\b(topical|cream|ointment|gel|apply locally)\b/i, normalized: 'Topical' },
  { regex: /\b(inhaler|inhaled|nebuli[sz]e|neb)\b/i, normalized: 'Inhaled' },
  { regex: /\b(eye drop|ophthalmic|ear drop)\b/i, normalized: 'Drops' },
  { regex: /\b(oral|po|tablet|capsule|syrup)\b/i, normalized: 'Oral' },
];

const DOSE_REGEX = /\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|gm|ml|iu|units?|drops?|puffs?|tab(?:let)?s?|cap(?:sule)?s?))\b/i;

function extractDurationDays(clause: string): number | null {
  const daysMatch = clause.match(/\b(?:for|x)\s*(\d+)\s*(?:day|days|d)\b/i)
    || clause.match(/\b(\d+)\s*(?:day|days)\b/i);
  if (daysMatch) {
    const val = Number(daysMatch[1]);
    return Number.isFinite(val) && val > 0 && val <= 365 ? val : null;
  }

  const weeksMatch = clause.match(/\b(?:for|x)\s*(\d+)\s*(?:week|weeks|wk|wks)\b/i);
  if (weeksMatch) {
    const val = Number(weeksMatch[1]) * 7;
    return Number.isFinite(val) && val > 0 && val <= 365 ? val : null;
  }

  const monthsMatch = clause.match(/\b(?:for|x)\s*(\d+)\s*(?:month|months|mo)\b/i);
  if (monthsMatch) {
    const val = Number(monthsMatch[1]) * 30;
    return Number.isFinite(val) && val > 0 && val <= 365 ? val : null;
  }

  return null;
}

function extractMedicationCandidate(clause: string): string {
  let working = clause
    .replace(/\b(?:tab(?:let)?|cap(?:sule)?|syr(?:up)?|inj(?:ection)?)\.?\s+/i, '')
    .trim();

  const doseIdx = working.search(DOSE_REGEX);
  if (doseIdx > 0) {
    working = working.slice(0, doseIdx).trim();
  } else {
    // Otherwise stop at the first frequency/timing/duration cue
    const cueMatch = working.match(
      /\b(od|bd|bid|tid|tds|qid|hs|sos|prn|stat|once|twice|three|four|thrice|before|after|at bedtime|with food|with water|empty stomach|for\s+\d+|iv|im|oral)\b/i
    );
    if (cueMatch && cueMatch.index && cueMatch.index > 0) {
      working = working.slice(0, cueMatch.index).trim();
    }
  }

  working = working.replace(/[,;:\-]+$/, '').trim();
  if (!working) return 'Unrecognized medication — review manually';
  return working.charAt(0).toUpperCase() + working.slice(1);
}

/**
 * Deterministic, client-side Voice-to-Prescription Research Preview parser.
 * Never calls an LLM, never writes to patient charts, and never auto-prescribes.
 */
export function parseVoiceToRxDraft(
  rawTranscript: string,
  language: VoiceRxLanguage = 'en-IN'
): VoiceRxParseResult {
  const cleaned = rawTranscript.trim();
  const globalWarnings = [
    'Research Preview only — never auto-prescribes or submits orders to Pharmacy.',
    'Verify patient allergies, drug interactions, pregnancy/renal status, and exact spelling before drafting any real prescription.',
    'Speech-to-text can mishear sound-alike drugs (e.g., Celebrex vs Celexa) and decimal doses (e.g., 0.5 vs 5).',
  ];

  if (!cleaned) {
    return {
      rawTranscript: '',
      language,
      lines: [],
      globalWarnings,
      canCopyDraft: false,
    };
  }

  const clauses = cleaned
    .split(/(?:\n|;|\.(?!\d))+/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 2);

  const lines: VoiceRxDraftLine[] = clauses.map((clause, index) => {
    const doseMatch = clause.match(DOSE_REGEX);
    const dose = doseMatch ? doseMatch[1].replace(/\s+/g, ' ').trim() : null;

    const freqHit = FREQUENCY_PATTERNS.find((p) => p.regex.test(clause));
    const frequency = freqHit?.normalized ?? null;

    const durationDays = extractDurationDays(clause);

    const timingHit = TIMING_PATTERNS.find((p) => p.regex.test(clause));
    const timingInstruction = timingHit?.normalized ?? null;

    const routeHit = ROUTE_PATTERNS.find((p) => p.regex.test(clause));
    const route = routeHit?.normalized ?? 'Oral';

    const medicationText = extractMedicationCandidate(clause);
    const safetyFlags: string[] = [];

    if (!dose) safetyFlags.push('Missing dose — enter manually');
    if (!frequency) safetyFlags.push('Missing frequency — confirm schedule');
    if (!durationDays && frequency !== 'SOS (As needed)' && frequency !== 'STAT (Immediate)') {
      safetyFlags.push('Missing duration (days)');
    }
    if (
      HIGH_ALERT_TERMS.some((term) => clause.toLowerCase().includes(term))
    ) {
      safetyFlags.push('High-alert / controlled medication — double-check dose & register');
    }
    if (dose && /\.\d/.test(dose)) {
      safetyFlags.push('Decimal dose detected — verify spoken decimal carefully');
    }

    // Confidence is intentionally capped at 'medium' (never 'high') in research preview
    const confidence: 'low' | 'medium' = dose && frequency ? 'medium' : 'low';

    return {
      id: `vrx-line-${index + 1}`,
      rawClause: clause,
      medicationText,
      dose,
      frequency,
      durationDays,
      timingInstruction,
      route,
      confidence,
      safetyFlags,
      doctorVerified: false,
    };
  });

  return {
    rawTranscript: cleaned,
    language,
    lines,
    globalWarnings,
    canCopyDraft: false,
  };
}

export function isDoctorRoleForVoiceRx(activeRoleCode?: string): boolean {
  if (!activeRoleCode) return false;
  return ['doctor', 'resident', 'hospital_admin', 'super_admin'].includes(activeRoleCode);
}

/**
 * Formats doctor-reviewed draft lines for manual copy/paste into Encounter Workspace.
 * Strictly refuses to format unless explicit clinician attestation AND per-line verification are complete.
 */
export function formatReviewedDraftForCopy(
  lines: VoiceRxDraftLine[],
  doctorAttested: boolean
): string {
  if (!doctorAttested) {
    throw new Error('Mandatory doctor attestation is required before copying draft text.');
  }
  if (lines.length === 0) {
    throw new Error('No draft medication lines to copy.');
  }
  const unverified = lines.filter((l) => !l.doctorVerified);
  if (unverified.length > 0) {
    throw new Error(
      `All medication lines must be verified by the clinician (${unverified.length} remaining).`
    );
  }

  const header = '[DOCTOR-REVIEWED VOICE-TO-RX DRAFT — SIGN MANUALLY IN ENCOUNTER WORKSPACE]';
  const body = lines.map((l, idx) => {
    const parts = [
      `${idx + 1}. ${l.medicationText}`,
      l.dose || '[DOSE REQUIRED]',
      l.route,
      l.frequency || '[FREQ REQUIRED]',
      l.durationDays ? `${l.durationDays} days` : '',
      l.timingInstruction || '',
    ].filter(Boolean);
    return parts.join(' · ');
  });

  return [header, ...body].join('\n');
}
