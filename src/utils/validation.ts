export function isValidIndianMobile(mobile: string): boolean {
  return /^[6-9]\d{9}$/.test(mobile.trim()) || /^\d{10}$/.test(mobile.trim());
}

export function isNotFutureDate(isoDate: string): boolean {
  if (!isoDate) return false;
  const parsed = new Date(isoDate + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime())) return false;
  const todayStr = new Date().toISOString().slice(0, 10);
  return isoDate <= todayStr;
}

export function computeAgeYears(dobIso: string): number {
  const dob = new Date(dobIso + 'T00:00:00Z');
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const mDiff = now.getUTCMonth() - dob.getUTCMonth();
  if (mDiff < 0 || (mDiff === 0 && now.getUTCDate() < dob.getUTCDate())) {
    age -= 1;
  }
  return Math.max(0, age);
}

export function dobFromEstimatedAge(ageYears: number): string {
  const year = new Date().getUTCFullYear() - Math.max(0, Math.min(120, Math.round(ageYears)));
  return `${year}-01-01`;
}

export function isValidAbhaNumber(val: string): boolean {
  if (!val.trim()) return true;
  return /^\d{2}-\d{4}-\d{4}-\d{4}$/.test(val.trim());
}

export function isValidAbhaAddress(val: string): boolean {
  if (!val.trim()) return true;
  return /^[a-zA-Z0-9._-]{3,}@(abdm|sbx)$/i.test(val.trim());
}

export function maskIdProof(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '';
  if (clean.length <= 4) return 'XXXX';
  return `${'X'.repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

export function calculateBmi(weightKg: number, heightCm: number): number {
  if (weightKg <= 0 || heightCm <= 0) return 0;
  const hMeters = heightCm / 100;
  return Number((weightKg / (hMeters * hMeters)).toFixed(1));
}
