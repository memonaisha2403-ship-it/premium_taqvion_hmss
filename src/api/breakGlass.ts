import { NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { BreakGlassEvent, BreakGlassStatus, Patient } from '../types/patient';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { assertTransition, BREAK_GLASS_TRANSITIONS } from '../utils/stateMachine';
import { nowISO } from '../utils/format';

export const breakGlassApi = {
  list(session: SessionContext): BreakGlassEvent[] {
    const db = getDb();
    requirePermission(db, session, 'break_glass.view', 'break_glass');
    return filterTenantRecords(session, db.breakGlassEvents).sort((a, b) =>
      b.accessedAt.localeCompare(a.accessedAt)
    );
  },

  triggerAccess(session: SessionContext, patientId: string, reason: string): {
    event: BreakGlassEvent;
    patient: Patient;
  } {
    const db = getDb();
    requirePermission(db, session, 'break_glass.create', 'break_glass');
    if (!reason || reason.trim().length < 10) {
      throw new ValidationError('Break-glass reason must be at least 10 characters.');
    }

    const patient = db.patients.find((p) => p.id === patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient record not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patientId);

    const ts = nowISO();
    const event: BreakGlassEvent = {
      id: generateId('bg'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      actorId: session.userId,
      actorName: session.userName,
      actorRole: session.activeRoleName,
      reason: reason.trim(),
      accessedAt: ts,
      status: 'pending_review',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.breakGlassEvents.unshift(event);

    recordAudit(db, session, {
      action: 'break_glass',
      resource: 'patients',
      recordId: patient.id,
      summary: `Break-glass access triggered for ${patient.fullName} (${patient.uhid})`,
      reason: reason.trim(),
    });
    persistDb(db);
    return { event, patient };
  },

  review(
    session: SessionContext,
    eventId: string,
    decision: Exclude<BreakGlassStatus, 'pending_review'>,
    reviewNote: string
  ): BreakGlassEvent {
    const db = getDb();
    requirePermission(db, session, 'break_glass.approve', 'break_glass');
    if (!reviewNote || reviewNote.trim().length < 5) {
      throw new ValidationError('Review note (min 5 characters) is required.');
    }

    const ev = db.breakGlassEvents.find((b) => b.id === eventId && b.deletedAt === null);
    if (!ev) throw new NotFoundError('Break-glass event not found.');
    assertTenantScope(db, session, ev.tenantId, 'break_glass', eventId);

    assertTransition('Break-glass review', BREAK_GLASS_TRANSITIONS, ev.status, decision);

    const ts = nowISO();
    ev.status = decision;
    ev.reviewedBy = session.userName;
    ev.reviewedAt = ts;
    ev.reviewNote = reviewNote.trim();
    ev.version += 1;
    ev.updatedAt = ts;
    ev.updatedBy = session.userId;

    recordAudit(db, session, {
      action: decision === 'approved' ? 'approve' : 'reject',
      resource: 'break_glass',
      recordId: eventId,
      summary: `Break-glass access for ${ev.patientUhid} marked as ${decision}`,
      reason: reviewNote.trim(),
    });
    persistDb(db);
    return ev;
  },
};
