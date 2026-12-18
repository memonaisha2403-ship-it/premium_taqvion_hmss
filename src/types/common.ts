export type MoneyPaise = number;

export interface BaseEntity {
  id: string;
  tenantId: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  version: number;
  deletedAt: string | null;
}

export interface Address {
  line1: string;
  line2?: string;
  city: string;
  state: string;
  pinCode: string;
}

export type AuditAction =
  | 'view'
  | 'create'
  | 'update'
  | 'approve'
  | 'reject'
  | 'sign'
  | 'export'
  | 'print'
  | 'login'
  | 'logout'
  | 'role_switch'
  | 'break_glass'
  | 'access_denied';

export interface AuditEvent extends BaseEntity {
  hospitalId?: string;
  branchId?: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  action: AuditAction;
  resource: string;
  recordId: string;
  summary: string;
  reason?: string;
  timestamp: string;
  sequence: number;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export class ForbiddenError extends ApiError {
  constructor(message = 'You do not have permission to perform this action.') {
    super(403, 'FORBIDDEN', message);
  }
}

export class TenantIsolationError extends ApiError {
  constructor(message = 'Cross-tenant access blocked by isolation policy.') {
    super(403, 'TENANT_ISOLATION_VIOLATION', message);
  }
}

export class StateTransitionError extends ApiError {
  constructor(message: string) {
    super(400, 'INVALID_STATE_TRANSITION', message);
  }
}

export class ValidationError extends ApiError {
  constructor(message: string) {
    super(400, 'VALIDATION_ERROR', message);
  }
}

export class NotFoundError extends ApiError {
  constructor(message = 'Requested record was not found.') {
    super(404, 'NOT_FOUND', message);
  }
}
