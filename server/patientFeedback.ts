import crypto from 'node:crypto';
import type { HmsDatabase } from '../src/api/store';
import type { GrievanceCategory, GrievanceTicket } from '../src/types/support';

const VALID_CATEGORIES = new Set<GrievanceCategory>([
  'Billing',
  'Clinical Care',
  'Waiting Time',
  'Housekeeping',
  'Staff Behaviour',
  'Food/Dietary',
  'Other',
]);

export function getIndianFiscalYearLabel(date = new Date()): string {
  const year = date.getFullYear();
  const month = date.getMonth(); // 0-indexed (Apr = 3)
  const startYear = month >= 3 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}-${endShort}`;
}

export function resolveHospitalCode(db: HmsDatabase, tenantId: string, hospitalId: string): string {
  const hosp = (db.hospitals || []).find((h) => h.id === hospitalId && h.tenantId === tenantId);
  const raw = String(hosp?.code || 'HSP').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return raw || 'HSP';
}

export function resolveHospitalOwnerForTicket(
  db: HmsDatabase,
  tenantId: string,
  hospitalId: string
): { ownerId: string; ownerName: string } {
  const tenantRoles = (db.roles || []).filter((r) => r.tenantId === tenantId && r.deletedAt === null);
  const ownerRoleIds = new Set(
    tenantRoles.filter((r) => r.code === 'hospital_owner').map((r) => r.id)
  );
  const adminRoleIds = new Set(
    tenantRoles.filter((r) => r.code === 'hospital_admin').map((r) => r.id)
  );

  const memberships = (db.memberships || []).filter(
    (m) =>
      m.tenantId === tenantId &&
      m.deletedAt === null &&
      m.isActive &&
      (!m.hospitalId || m.hospitalId === hospitalId)
  );

  const ownerMem =
    memberships.find((m) => (m.roleIds || []).some((rid) => ownerRoleIds.has(rid))) ||
    memberships.find((m) => (m.roleIds || []).some((rid) => adminRoleIds.has(rid))) ||
    memberships[0];

  if (ownerMem) {
    const user = (db.users || []).find((u) => u.id === ownerMem.userId && u.deletedAt === null);
    if (user) {
      return { ownerId: user.id, ownerName: user.fullName || 'Hospital Owner' };
    }
  }
  return { ownerId: `owner-${hospitalId}`, ownerName: 'Hospital Administration' };
}

function parseTicketSeqNumber(ticketNumber: string, prefix: string): number {
  if (!ticketNumber.startsWith(prefix)) return 0;
  const suffix = ticketNumber.slice(prefix.length);
  const parsed = Number.parseInt(suffix, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function allocateNextGrievanceNumber(
  db: HmsDatabase,
  tenantId: string,
  hospitalId: string,
  sequencesMap: Record<string, number>,
  now = new Date()
): string {
  const code = resolveHospitalCode(db, tenantId, hospitalId);
  const fy = getIndianFiscalYearLabel(now);
  const prefix = `GRV-${code}/${fy}/`;
  const key = `${tenantId}:${hospitalId}:${fy}`;

  let highest = Number(sequencesMap[key] || 0);
  for (const t of db.grievanceTickets || []) {
    if (t.tenantId === tenantId && t.hospitalId === hospitalId && typeof t.ticketNumber === 'string') {
      const n = parseTicketSeqNumber(t.ticketNumber, prefix);
      if (n > highest) highest = n;
    }
  }
  const next = highest + 1;
  sequencesMap[key] = next;
  return `${prefix}${String(next).padStart(5, '0')}`;
}

export function bumpGrievanceSequenceFromTicketNumber(
  db: HmsDatabase,
  tenantId: string,
  hospitalId: string,
  ticketNumber: string,
  sequencesMap: Record<string, number>
): void {
  const code = resolveHospitalCode(db, tenantId, hospitalId);
  const m = ticketNumber.match(/^GRV-([A-Z0-9]+)\/(\d{4}-\d{2})\/(\d+)$/);
  if (!m || m[1] !== code) return;
  const fy = m[2];
  const n = Number.parseInt(m[3], 10);
  if (!Number.isFinite(n) || n <= 0) return;
  const key = `${tenantId}:${hospitalId}:${fy}`;
  if (n > Number(sequencesMap[key] || 0)) {
    sequencesMap[key] = n;
  }
  // Ensure we stay aligned with existing DB rows too
  const prefix = `GRV-${code}/${fy}/`;
  for (const t of db.grievanceTickets || []) {
    if (t.tenantId === tenantId && t.hospitalId === hospitalId && typeof t.ticketNumber === 'string') {
      const existingN = parseTicketSeqNumber(t.ticketNumber, prefix);
      if (existingN > Number(sequencesMap[key] || 0)) sequencesMap[key] = existingN;
    }
  }
}

export function normalizeCategory(raw: unknown): GrievanceCategory {
  const s = String(raw || '').trim() as GrievanceCategory;
  return VALID_CATEGORIES.has(s) ? s : 'Other';
}

export function listPatientFeedbackTickets(
  db: HmsDatabase,
  tenantId: string,
  hospitalId: string,
  patientId: string
): GrievanceTicket[] {
  return (db.grievanceTickets || [])
    .filter(
      (t) =>
        t.deletedAt === null &&
        t.tenantId === tenantId &&
        t.hospitalId === hospitalId &&
        t.patientId === patientId
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function createPatientFeedbackTicket(params: {
  db: HmsDatabase;
  tenantId: string;
  hospitalId: string;
  patientId: string;
  sequencesMap: Record<string, number>;
  rating: number;
  category?: unknown;
  subject: string;
  comments: string;
  id?: string;
  ticketNumber?: string;
  createdAt?: string;
}): { ok: true; ticket: GrievanceTicket; deduplicated: boolean } | { ok: false; status: number; code: string; message: string } {
  const { db, tenantId, hospitalId, patientId, sequencesMap } = params;
  const patient = (db.patients || []).find(
    (p) =>
      p.id === patientId &&
      p.tenantId === tenantId &&
      p.hospitalId === hospitalId &&
      p.deletedAt === null
  );
  if (!patient) {
    return { ok: false, status: 404, code: 'PATIENT_NOT_FOUND', message: 'Patient record not found for this hospital.' };
  }

  const subject = String(params.subject || '').trim();
  const comments = String(params.comments || '').trim();
  if (!subject || subject.length < 2) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Feedback subject is required.' };
  }
  if (!comments || comments.length < 2) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Feedback comments are required.' };
  }
  const rating = Math.min(5, Math.max(1, Math.round(Number(params.rating) || 5)));

  if (!Array.isArray(db.grievanceTickets)) {
    db.grievanceTickets = [];
  }

  // Idempotency check if caller supplies id or ticketNumber
  const requestedId = String(params.id || '').trim();
  const requestedNumber = String(params.ticketNumber || '').trim();
  const existing = db.grievanceTickets.find(
    (t) =>
      t.deletedAt === null &&
      t.tenantId === tenantId &&
      t.hospitalId === hospitalId &&
      t.patientId === patientId &&
      ((requestedId && t.id === requestedId) || (requestedNumber && t.ticketNumber === requestedNumber))
  );
  if (existing) {
    return { ok: true, ticket: existing, deduplicated: true };
  }

  const ts = params.createdAt && !Number.isNaN(Date.parse(params.createdAt))
    ? params.createdAt
    : new Date().toISOString();
  const ticketNumber =
    requestedNumber && /^GRV-[A-Z0-9]+\/\d{4}-\d{2}\/\d+$/.test(requestedNumber)
      ? requestedNumber
      : allocateNextGrievanceNumber(db, tenantId, hospitalId, sequencesMap, new Date(ts));
  if (requestedNumber) {
    bumpGrievanceSequenceFromTicketNumber(db, tenantId, hospitalId, ticketNumber, sequencesMap);
  }

  const owner = resolveHospitalOwnerForTicket(db, tenantId, hospitalId);
  const slaHours = rating <= 2 ? 24 : 72;
  const slaDeadlineAt = new Date(Date.parse(ts) + slaHours * 3600_000).toISOString();

  const ticket: GrievanceTicket = {
    id: requestedId || `grv-${crypto.randomUUID()}`,
    tenantId,
    hospitalId,
    branchId: patient.branchId,
    ticketNumber,
    patientId: patient.id,
    complainantName: patient.fullName,
    mobile: patient.mobile,
    category: normalizeCategory(params.category),
    severity: rating <= 2 ? 'high' : rating === 3 ? 'medium' : 'low',
    subject: subject.slice(0, 180),
    description: comments.slice(0, 2000),
    ownerId: owner.ownerId,
    ownerName: owner.ownerName,
    status: 'open',
    slaHours,
    slaDeadlineAt,
    escalationLevel: 0,
    patientAcknowledged: false,
    patientRating: rating,
    createdAt: ts,
    createdBy: patient.id,
    updatedAt: ts,
    updatedBy: patient.id,
    version: 1,
    deletedAt: null,
  };

  db.grievanceTickets.unshift(ticket);
  return { ok: true, ticket, deduplicated: false };
}
