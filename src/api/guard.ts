import type { AuditAction, AuditEvent, BaseEntity } from '../types/common';
import { ForbiddenError, TenantIsolationError } from '../types/common';
import type { PermissionCode, SessionContext } from '../types/auth';
import type { HmsDatabase } from './store';
import { generateId } from './store';
import { nowISO } from '../utils/format';

export function hasPermission(session: SessionContext | null, permission: PermissionCode): boolean {
  if (!session) return false;
  return session.permissions.includes(permission);
}

export function requireSession(session: SessionContext | null): SessionContext {
  if (!session) {
    throw new ForbiddenError('Authentication required.');
  }
  return session;
}

export function requirePermission(
  db: HmsDatabase,
  session: SessionContext | null,
  permission: PermissionCode,
  resourceName: string
): SessionContext {
  const active = requireSession(session);
  if (!hasPermission(active, permission)) {
    recordAudit(db, active, {
      action: 'access_denied',
      resource: resourceName,
      recordId: '*',
      summary: `Blocked ${permission} by ${active.activeRoleName}`,
      tenantIdOverride: active.tenantId,
    });
    throw new ForbiddenError(
      `Missing permission "${permission}" for role "${active.activeRoleName}".`
    );
  }
  return active;
}

export function requireSuperAdmin(db: HmsDatabase, session: SessionContext | null): SessionContext {
  const active = requireSession(session);
  if (!active.isSuperAdmin) {
    recordAudit(db, active, {
      action: 'access_denied',
      resource: 'platform',
      recordId: '*',
      summary: `Non-super-admin attempted platform operation (${active.activeRoleName})`,
      tenantIdOverride: active.tenantId,
    });
    throw new ForbiddenError('Platform Super Admin privilege required.');
  }
  return active;
}

export function assertTenantScope(
  db: HmsDatabase,
  session: SessionContext,
  targetTenantId: string,
  resourceName: string,
  recordId: string
): void {
  if (session.isSuperAdmin) {
    return;
  }
  if (session.tenantId !== targetTenantId) {
    recordAudit(db, session, {
      action: 'access_denied',
      resource: resourceName,
      recordId,
      summary: `Cross-tenant access attempt blocked: session tenant ${session.tenantId} -> target ${targetTenantId}`,
      tenantIdOverride: session.tenantId,
    });
    throw new TenantIsolationError(
      `Tenant "${session.tenantId}" cannot access records belonging to "${targetTenantId}".`
    );
  }
}

export function filterTenantRecords<T extends BaseEntity>(
  session: SessionContext,
  records: T[],
  includeDeleted = false
): T[] {
  return records.filter((r) => {
    if (!includeDeleted && r.deletedAt !== null) return false;
    if (session.isSuperAdmin) return true;
    return r.tenantId === session.tenantId;
  });
}

export function recordAudit(
  db: HmsDatabase,
  session: Pick<
    SessionContext,
    'userId' | 'userName' | 'activeRoleName' | 'tenantId' | 'hospitalId' | 'branchId'
  >,
  input: {
    action: AuditAction;
    resource: string;
    recordId: string;
    summary: string;
    reason?: string;
    tenantIdOverride?: string;
    hospitalIdOverride?: string;
    branchIdOverride?: string;
  }
): AuditEvent {
  const ts = nowISO();
  db.auditSequence += 1;
  const event: AuditEvent = {
    id: generateId('aud'),
    tenantId: input.tenantIdOverride ?? session.tenantId,
    hospitalId: input.hospitalIdOverride ?? (session.hospitalId || undefined),
    branchId: input.branchIdOverride ?? (session.branchId || undefined),
    actorId: session.userId,
    actorName: session.userName,
    actorRole: session.activeRoleName,
    action: input.action,
    resource: input.resource,
    recordId: input.recordId,
    summary: input.summary,
    reason: input.reason,
    timestamp: ts,
    sequence: db.auditSequence,
    createdAt: ts,
    createdBy: session.userId,
    updatedAt: ts,
    updatedBy: session.userId,
    version: 1,
    deletedAt: null,
  };
  db.auditEvents.unshift(event);
  return event;
}
