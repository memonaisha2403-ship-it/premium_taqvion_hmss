import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Patient } from '../types/patient';
import type { PatientQrCard, PatientQrScanLog, PatientQrScanOutcome } from '../types/patientQr';
import { generateId, getDb, persistDb, type HmsDatabase } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { nowISO } from '../utils/format';

const QR_PREFIX = 'TQID-';
const QR_PAYLOAD_SCHEME = 'taqvion-id:';

/**
 * Generates an unguessable opaque Smart Patient ID token.
 * Contains zero PHI (no name, phone, Aadhaar, UHID, diagnosis, or DOB).
 */
export function generateOpaquePatientQrToken(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const length = 20;
  const bytes = new Uint8Array(length);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let body = '';
  for (let i = 0; i < length; i += 1) {
    body += alphabet[bytes[i] % alphabet.length];
  }
  return `${QR_PREFIX}${body}`;
}

export function buildPatientQrPayload(token: string): string {
  return `${QR_PAYLOAD_SCHEME}${token.trim().toUpperCase()}`;
}

/**
 * Extracts an opaque TQID token from a raw scanned payload, URL, or pasted code.
 */
export function extractPatientQrToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase().startsWith(QR_PAYLOAD_SCHEME)) {
    return trimmed.slice(QR_PAYLOAD_SCHEME.length).trim().toUpperCase();
  }
  const urlMatch = trimmed.match(/(?:[?&]pid=|\/qr\/)(TQID-[A-Za-z0-9]+)/i);
  if (urlMatch) {
    return urlMatch[1].toUpperCase();
  }
  const directMatch = trimmed.match(/(TQID-[A-Za-z0-9]{8,40})/i);
  if (directMatch) {
    return directMatch[1].toUpperCase();
  }
  return trimmed.toUpperCase();
}

function tokenPrefixOf(token: string): string {
  if (!token) return 'EMPTY';
  return token.length > 10 ? `${token.slice(0, 10)}...` : token;
}

function ensureQrCollections(db: HmsDatabase): {
  cards: PatientQrCard[];
  logs: PatientQrScanLog[];
} {
  if (!Array.isArray(db.patientQrCards)) {
    db.patientQrCards = [];
  }
  if (!Array.isArray(db.patientQrScanLogs)) {
    db.patientQrScanLogs = [];
  }
  return { cards: db.patientQrCards, logs: db.patientQrScanLogs };
}

function appendScanLog(
  db: HmsDatabase,
  session: SessionContext,
  input: {
    tenantId: string;
    hospitalId: string;
    branchId: string;
    patientId: string | null;
    cardId: string | null;
    token: string;
    outcome: PatientQrScanOutcome;
    reason?: string;
  }
): PatientQrScanLog {
  const { logs } = ensureQrCollections(db);
  const ts = nowISO();
  const log: PatientQrScanLog = {
    id: generateId('qrlog'),
    tenantId: input.tenantId,
    hospitalId: input.hospitalId,
    branchId: input.branchId,
    patientId: input.patientId,
    cardId: input.cardId,
    tokenPrefix: tokenPrefixOf(input.token),
    actorId: session.userId,
    actorName: session.userName,
    actorRole: session.activeRoleCode,
    outcome: input.outcome,
    reason: input.reason,
    scannedAt: ts,
    createdAt: ts,
    createdBy: session.userId,
    updatedAt: ts,
    updatedBy: session.userId,
    version: 1,
    deletedAt: null,
  };
  logs.unshift(log);
  return log;
}

function isUniqueToken(cards: PatientQrCard[], token: string): boolean {
  return !cards.some((c) => c.token === token);
}

/**
 * Ensures the given patient has an active opaque QR card inside the provided DB snapshot.
 * Called automatically during patient registration without extra DB writes.
 */
export function ensureActiveCardInDb(
  db: HmsDatabase,
  session: SessionContext,
  patient: Pick<Patient, 'id' | 'tenantId' | 'hospitalId' | 'branchId'>
): PatientQrCard {
  const { cards } = ensureQrCollections(db);
  const existing = cards.find(
    (c) =>
      c.tenantId === patient.tenantId &&
      c.patientId === patient.id &&
      c.status === 'active' &&
      c.deletedAt === null
  );
  if (existing) return existing;

  let token = generateOpaquePatientQrToken();
  while (!isUniqueToken(cards, token)) {
    token = generateOpaquePatientQrToken();
  }

  const prevMaxVersion = cards
    .filter((c) => c.tenantId === patient.tenantId && c.patientId === patient.id)
    .reduce((max, c) => Math.max(max, c.cardVersion), 0);

  const ts = nowISO();
  const card: PatientQrCard = {
    id: generateId('pqrc'),
    tenantId: patient.tenantId,
    hospitalId: patient.hospitalId,
    branchId: patient.branchId,
    patientId: patient.id,
    token,
    status: 'active',
    issuedAt: ts,
    issuedByName: session.userName,
    revokedAt: null,
    cardVersion: prevMaxVersion + 1,
    createdAt: ts,
    createdBy: session.userId,
    updatedAt: ts,
    updatedBy: session.userId,
    version: 1,
    deletedAt: null,
  };
  cards.unshift(card);
  return card;
}

function canStaffManageQr(session: SessionContext): boolean {
  if (session.activeRoleCode === 'patient_portal') return false;
  return hasPermission(session, 'patients.update') || hasPermission(session, 'patients.create');
}

export const patientQrApi = {
  /**
   * Returns the patient's active Smart Patient ID card, creating an opaque one if absent.
   * For `patient_portal` sessions, enforces that the target patient belongs to the tenant.
   */
  getOrCreateActiveCard(session: SessionContext, patientId: string): PatientQrCard {
    const db = getDb();
    requirePermission(db, session, 'patients.view', 'patients');
    const patient = db.patients.find((p) => p.id === patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patientId);

    const { cards } = ensureQrCollections(db);
    const patientCards = cards.filter(
      (c) => c.tenantId === patient.tenantId && c.patientId === patient.id && c.deletedAt === null
    );
    const existing = patientCards.find((c) => c.status === 'active');
    if (existing) return existing;

    if (patientCards.some((c) => c.status === 'revoked')) {
      throw new ValidationError(
        'This patient’s Smart Patient ID card was revoked. Authorized staff must issue a replacement card.'
      );
    }

    const created = ensureActiveCardInDb(db, session, patient);
    recordAudit(db, session, {
      action: 'create',
      resource: 'patients',
      recordId: patient.id,
      summary: `Issued Smart Patient ID card v${created.cardVersion} for ${patient.uhid}`,
    });
    persistDb(db);
    return created;
  },

  /**
   * Returns active and revoked card history for a patient (staff only).
   */
  listCardsForPatient(session: SessionContext, patientId: string): PatientQrCard[] {
    const db = getDb();
    requirePermission(db, session, 'patients.view', 'patients');
    if (session.activeRoleCode === 'patient_portal') {
      throw new ForbiddenError('Patient portal accounts cannot view internal card history.');
    }
    const { cards } = ensureQrCollections(db);
    return filterTenantRecords(session, cards)
      .filter((c) => c.patientId === patientId)
      .sort((a, b) => b.cardVersion - a.cardVersion);
  },

  /**
   * Revokes any active Smart Patient ID card and issues a brand-new opaque token.
   */
  regenerateCard(session: SessionContext, patientId: string, reason = 'Lost or reissued card'): PatientQrCard {
    const db = getDb();
    if (!canStaffManageQr(session)) {
      throw new ForbiddenError('Only authorized hospital staff can regenerate a Smart Patient ID.');
    }
    const patient = db.patients.find((p) => p.id === patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patientId);

    const { cards } = ensureQrCollections(db);
    const ts = nowISO();
    const cleanedReason = reason.trim() || 'Lost or reissued card';
    for (const c of cards) {
      if (c.tenantId === patient.tenantId && c.patientId === patient.id && c.status === 'active') {
        c.status = 'revoked';
        c.revokedAt = ts;
        c.revokedByName = session.userName;
        c.revokedReason = cleanedReason;
        c.updatedAt = ts;
        c.updatedBy = session.userId;
        c.version += 1;
      }
    }

    const nextCard = ensureActiveCardInDb(db, session, patient);
    recordAudit(db, session, {
      action: 'update',
      resource: 'patients',
      recordId: patient.id,
      summary: `Regenerated Smart Patient ID card v${nextCard.cardVersion} for ${patient.uhid}`,
      reason: cleanedReason,
    });
    persistDb(db);
    return nextCard;
  },

  /**
   * Revokes a patient's active Smart Patient ID card without issuing a replacement.
   */
  revokeCard(session: SessionContext, patientId: string, reason: string): PatientQrCard {
    const db = getDb();
    if (!canStaffManageQr(session)) {
      throw new ForbiddenError('Only authorized hospital staff can revoke a Smart Patient ID.');
    }
    if (!reason.trim() || reason.trim().length < 4) {
      throw new ValidationError('Provide a short reason (at least 4 characters) to revoke this card.');
    }
    const patient = db.patients.find((p) => p.id === patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patientId);

    const { cards } = ensureQrCollections(db);
    const active = cards.find(
      (c) =>
        c.tenantId === patient.tenantId &&
        c.patientId === patient.id &&
        c.status === 'active' &&
        c.deletedAt === null
    );
    if (!active) {
      throw new NotFoundError('No active Smart Patient ID card found for this patient.');
    }

    const ts = nowISO();
    active.status = 'revoked';
    active.revokedAt = ts;
    active.revokedByName = session.userName;
    active.revokedReason = reason.trim();
    active.updatedAt = ts;
    active.updatedBy = session.userId;
    active.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'patients',
      recordId: patient.id,
      summary: `Revoked Smart Patient ID card v${active.cardVersion} for ${patient.uhid}`,
      reason: reason.trim(),
    });
    persistDb(db);
    return active;
  },

  /**
   * Looks up a patient by scanned opaque QR token.
   * Requires authorized staff role, enforces tenant isolation, blocks revoked tokens,
   * and writes a scan audit record for every attempt.
   */
  lookupByQrToken(
    session: SessionContext,
    rawTokenOrPayload: string
  ): { patient: Patient; card: PatientQrCard } {
    const db = getDb();
    const token = extractPatientQrToken(rawTokenOrPayload);

    if (session.activeRoleCode === 'patient_portal') {
      appendScanLog(db, session, {
        tenantId: session.tenantId,
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        patientId: null,
        cardId: null,
        token,
        outcome: 'unauthorized_role',
        reason: 'Patient portal role attempted staff QR scan lookup',
      });
      persistDb(db);
      throw new ForbiddenError('Only authorized hospital staff can scan patient QR cards.');
    }

    requirePermission(db, session, 'patients.view', 'patients');

    if (!token || !token.startsWith(QR_PREFIX)) {
      appendScanLog(db, session, {
        tenantId: session.tenantId,
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        patientId: null,
        cardId: null,
        token,
        outcome: 'not_found',
        reason: 'Unrecognized QR token format',
      });
      persistDb(db);
      throw new ValidationError('Unrecognized TAQVION Smart Patient ID format. Expected a TQID-... QR code or use manual UHID search.');
    }

    const { cards } = ensureQrCollections(db);
    const card = cards.find((c) => c.token === token && c.deletedAt === null);

    if (!card) {
      appendScanLog(db, session, {
        tenantId: session.tenantId,
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        patientId: null,
        cardId: null,
        token,
        outcome: 'not_found',
        reason: 'Token not registered',
      });
      persistDb(db);
      throw new NotFoundError('No Smart Patient ID matches this QR code. Try manual UHID or name search.');
    }

    if (card.tenantId !== session.tenantId && !session.isSuperAdmin) {
      appendScanLog(db, session, {
        tenantId: session.tenantId,
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        patientId: null,
        cardId: null,
        token,
        outcome: 'cross_tenant_blocked',
        reason: 'Blocked cross-tenant QR scan attempt',
      });
      recordAudit(db, session, {
        action: 'view',
        resource: 'patients',
        recordId: card.id,
        summary: 'Blocked cross-tenant Smart Patient ID scan attempt',
        reason: 'Cross-tenant access denied',
      });
      persistDb(db);
      throw new ForbiddenError('Cross-tenant access denied: this Smart Patient ID belongs to another hospital.');
    }

    if (card.status === 'revoked') {
      appendScanLog(db, session, {
        tenantId: card.tenantId,
        hospitalId: card.hospitalId,
        branchId: session.branchId,
        patientId: card.patientId,
        cardId: card.id,
        token,
        outcome: 'revoked',
        reason: card.revokedReason || 'Card revoked',
      });
      persistDb(db);
      throw new ValidationError(
        `This Smart Patient ID card (v${card.cardVersion}) was revoked${card.revokedReason ? `: ${card.revokedReason}` : ''}. Ask Reception to issue or scan the latest active card.`
      );
    }

    const patient = db.patients.find((p) => p.id === card.patientId && p.deletedAt === null);
    if (!patient) {
      appendScanLog(db, session, {
        tenantId: card.tenantId,
        hospitalId: card.hospitalId,
        branchId: session.branchId,
        patientId: card.patientId,
        cardId: card.id,
        token,
        outcome: 'not_found',
        reason: 'Linked patient record unavailable',
      });
      persistDb(db);
      throw new NotFoundError('Linked patient record could not be found.');
    }

    appendScanLog(db, session, {
      tenantId: card.tenantId,
      hospitalId: card.hospitalId,
      branchId: session.branchId,
      patientId: patient.id,
      cardId: card.id,
      token,
      outcome: 'authorized',
      reason: 'Verified Smart Patient ID scan',
    });
    recordAudit(db, session, {
      action: 'view',
      resource: 'patients',
      recordId: patient.id,
      summary: `Scanned Smart Patient ID card v${card.cardVersion} for ${patient.uhid}`,
    });
    persistDb(db);
    return { patient, card };
  },

  /**
   * Lists Smart Patient ID scan audit events (authorized staff only).
   */
  listScanLogs(session: SessionContext, patientId?: string): PatientQrScanLog[] {
    const db = getDb();
    requirePermission(db, session, 'patients.view', 'patients');
    if (session.activeRoleCode === 'patient_portal') {
      throw new ForbiddenError('Patient portal accounts cannot view internal scan audit history.');
    }
    const { logs } = ensureQrCollections(db);
    return filterTenantRecords(session, logs)
      .filter((l) => (patientId ? l.patientId === patientId : true))
      .sort((a, b) => b.scannedAt.localeCompare(a.scannedAt));
  },
};
