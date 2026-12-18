import { ForbiddenError, type AuditAction, type AuditEvent } from '../types/common';
import type { SessionContext } from '../types/auth';
import { getDb, persistDb } from './store';
import { filterTenantRecords, recordAudit, requirePermission } from './guard';

export interface AuditFilter {
  action?: AuditAction | 'all';
  resource?: string;
  query?: string;
  fromDate?: string;
  toDate?: string;
}

export const auditApi = {
  list(session: SessionContext, filter?: AuditFilter): AuditEvent[] {
    const db = getDb();
    requirePermission(db, session, 'audit.view', 'audit');

    let events = filterTenantRecords(session, db.auditEvents);
    if (filter?.action && filter.action !== 'all') {
      events = events.filter((e) => e.action === filter.action);
    }
    if (filter?.resource && filter.resource !== 'all') {
      events = events.filter((e) => e.resource === filter.resource);
    }
    if (filter?.fromDate) {
      events = events.filter((e) => e.timestamp.slice(0, 10) >= filter.fromDate!);
    }
    if (filter?.toDate) {
      events = events.filter((e) => e.timestamp.slice(0, 10) <= filter.toDate!);
    }
    if (filter?.query && filter.query.trim()) {
      const q = filter.query.trim().toLowerCase();
      events = events.filter(
        (e) =>
          e.actorName.toLowerCase().includes(q) ||
          e.summary.toLowerCase().includes(q) ||
          e.resource.toLowerCase().includes(q) ||
          e.recordId.toLowerCase().includes(q) ||
          (e.reason ?? '').toLowerCase().includes(q)
      );
    }

    // Return frozen shallow copies so callers cannot mutate in-memory audit entries
    return events.map((e) => Object.freeze({ ...e }));
  },

  recordExport(session: SessionContext, resource: string, count: number): void {
    const db = getDb();
    requirePermission(db, session, 'audit.export', 'audit');
    recordAudit(db, session, {
      action: 'export',
      resource,
      recordId: 'csv-export',
      summary: `Exported ${count} ${resource} record(s) to CSV`,
    });
    persistDb(db);
  },

  recordPrint(session: SessionContext, resource: string, recordId: string, summary: string): void {
    const db = getDb();
    recordAudit(db, session, {
      action: 'print',
      resource,
      recordId,
      summary,
    });
    persistDb(db);
  },

  update(): never {
    throw new ForbiddenError('Audit entries are append-only and can never be edited.');
  },

  delete(): never {
    throw new ForbiddenError('Audit entries are append-only and can never be deleted.');
  },
};
