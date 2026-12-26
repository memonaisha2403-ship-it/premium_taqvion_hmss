import type { MoneyPaise } from '../types/common';

const inrFormatter = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatINR(paise: MoneyPaise): string {
  const rupees = paise / 100;
  const sign = rupees < 0 ? '-' : '';
  return `${sign}₹${inrFormatter.format(Math.abs(rupees))}`;
}

export function rupeesToPaise(rupees: number): MoneyPaise {
  return Math.round(rupees * 100);
}

export function formatISTDateTime(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date) + ' IST';
}

export const formatDateTimeIST = formatISTDateTime;

export function formatISTDate(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function nowISO(): string {
  return new Date().toISOString();
}

export function maskMobile(mobile: string): string {
  if (mobile.length < 6) return mobile;
  return `${mobile.slice(0, 2)}XXXX${mobile.slice(-4)}`;
}

/** Returns current calendar date (YYYY-MM-DD) in Asia/Kolkata (IST). */
export function getTodayIST(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/** Converts a YYYY-MM-DD + HH:mm hospital slot into an explicit IST ISO string (+05:30). */
export function istSlotToIso(dateYmd: string, slotTime: string): string {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(dateYmd) ? dateYmd : getTodayIST();
  const safeTime = /^\d{2}:\d{2}$/.test(slotTime) ? slotTime : '09:00';
  return `${safeDate}T${safeTime}:00+05:30`;
}

/** Formats an HH:mm hospital slot time into 12-hour AM/PM IST label without timezone shifting. */
export function formatISTSlotTime(slotTime: string): string {
  const match = /^(\d{1,2}):(\d{2})/.exec((slotTime || '').trim());
  if (!match) return slotTime || '—';
  const h24 = Number(match[1]);
  const mins = match[2];
  if (!Number.isFinite(h24) || h24 < 0 || h24 > 23) return slotTime;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${mins} ${period} IST`;
}

/** Formats a YYYY-MM-DD hospital appointment date into a readable label without timezone shifting. */
export function formatISTDateLabel(dateYmd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test((dateYmd || '').trim())) return dateYmd || '—';
  const d = new Date(`${dateYmd}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateYmd;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}
