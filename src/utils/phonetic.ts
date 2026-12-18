import type { Patient } from '../types/patient';

/**
 * Indian-friendly phonetic encoder (handles common transliteration variants:
 * Ph/F, Bh/B, Kh/K, V/W, Sh/S, Z/J, K/C, double vowels & silent h).
 */
export function phoneticKey(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .trim();
  if (!cleaned) return '';

  return cleaned
    .split(/\s+/)
    .map((word) => {
      let w = word
        .replace(/ph/g, 'f')
        .replace(/bh/g, 'b')
        .replace(/kh/g, 'k')
        .replace(/gh/g, 'g')
        .replace(/th/g, 't')
        .replace(/dh/g, 'd')
        .replace(/sh/g, 's')
        .replace(/ch/g, 'c')
        .replace(/ee/g, 'i')
        .replace(/oo/g, 'u')
        .replace(/aa/g, 'a')
        .replace(/[vw]/g, 'v')
        .replace(/[zq]/g, 'j')
        .replace(/c(?=[aou])/g, 'k')
        .replace(/(.)\1+/g, '$1');
      // Keep first char, drop internal vowels for consonant skeleton
      if (w.length > 2) {
        w = w[0] + w.slice(1).replace(/[aeiou]/g, '');
      }
      return w;
    })
    .join(' ');
}

function levenshtein(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

export function stringSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  return 1 - levenshtein(a, b) / maxLen;
}

export interface DuplicateCandidateInput {
  fullName: string;
  mobile: string;
  dob?: string;
  ageYears?: number;
  abhaNumber?: string;
}

export interface DuplicateMatch {
  patient: Patient;
  score: number; // 0-100
  reasons: string[];
}

export const DUPLICATE_FORCE_REVIEW_THRESHOLD = 55;

export function findPotentialDuplicates(
  input: DuplicateCandidateInput,
  existingPatients: Patient[]
): DuplicateMatch[] {
  const inputPhonetic = phoneticKey(input.fullName);
  const inputMobile = input.mobile.replace(/\D/g, '');
  const inputAbha = (input.abhaNumber ?? '').trim();

  const matches: DuplicateMatch[] = [];

  for (const pat of existingPatients) {
    if (pat.deletedAt !== null || pat.mergedIntoPatientId) continue;

    let score = 0;
    const reasons: string[] = [];

    if (inputAbha && pat.abhaNumber && inputAbha === pat.abhaNumber) {
      score += 65;
      reasons.push('Exact ABHA Number match');
    }

    const patMobile = pat.mobile.replace(/\D/g, '');
    if (inputMobile && patMobile === inputMobile) {
      score += 40;
      reasons.push('Exact 10-digit mobile match');
    }

    const patPhonetic = phoneticKey(pat.fullName);
    const phoneticSim = stringSimilarity(inputPhonetic, patPhonetic);
    if (phoneticSim >= 0.8) {
      score += 40;
      reasons.push('Phonetic name match');
    } else if (phoneticSim >= 0.65) {
      score += 22;
      reasons.push('Similar phonetic name');
    }

    if (input.dob && pat.dob === input.dob) {
      score += 25;
      reasons.push('Exact DOB match');
    } else if (
      typeof input.ageYears === 'number' &&
      Math.abs(input.ageYears - pat.ageYears) <= 2 &&
      phoneticSim >= 0.65
    ) {
      score += 12;
      reasons.push('Similar age (±2y)');
    }

    const capped = Math.min(100, score);
    if (capped >= 40) {
      matches.push({ patient: pat, score: capped, reasons });
    }
  }

  return matches.sort((a, b) => b.score - a.score);
}
