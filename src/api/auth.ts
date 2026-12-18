import { ForbiddenError, ValidationError } from '../types/common';
import type { SessionContext, User } from '../types/auth';
import { getDb, persistDb, saveStoredSession, getStoredSession } from './store';
import { recordAudit, requireSession } from './guard';

export interface DemoAccountSummary {
  userId: string;
  fullName: string;
  email: string;
  passwordDemo: string;
  roleLabel: string;
  tenantName: string;
}

export const authApi = {
  listDemoAccounts(): DemoAccountSummary[] {
    const db = getDb();
    return db.users
      .filter((u) => u.isDemoAccount && u.isActive && u.deletedAt === null)
      .map((u) => {
        const mem = db.memberships.find((m) => m.userId === u.id && m.isActive);
        const roleNames = (mem?.roleIds ?? [])
          .map((rid) => db.roles.find((r) => r.id === rid)?.name ?? rid)
          .join(' / ');
        const tenant = db.tenants.find((t) => t.id === u.tenantId);
        return {
          userId: u.id,
          fullName: u.fullName,
          email: u.email,
          passwordDemo: u.passwordDemo,
          roleLabel: roleNames || u.designation,
          tenantName: u.isSuperAdmin ? 'TAQVION Platform' : tenant?.name ?? u.tenantId,
        };
      });
  },

  login(email: string, password: string): SessionContext {
    const db = getDb();
    const trimmed = email.trim().toLowerCase();
    const user: User | undefined = db.users.find(
      (u) => u.email.toLowerCase() === trimmed && u.deletedAt === null
    );
    if (!user || user.passwordDemo !== password) {
      throw new ValidationError('Invalid email or demo password.');
    }
    if (!user.isActive) {
      throw new ForbiddenError('This user account is deactivated.');
    }
    const mem = db.memberships.find((m) => m.userId === user.id && m.isActive);
    if (!mem || mem.roleIds.length === 0) {
      throw new ForbiddenError('No active branch or role membership assigned to this user.');
    }
    if (!user.isSuperAdmin) {
      const tenant = db.tenants.find((t) => t.id === user.tenantId && t.deletedAt === null);
      if (!tenant || tenant.subscriptionStatus === 'suspended') {
        throw new ForbiddenError('Tenant subscription is suspended. Contact TAQVION Platform Admin.');
      }
    }
    const activeRole = db.roles.find((r) => r.id === mem.roleIds[0]);
    if (!activeRole) {
      throw new ForbiddenError('Assigned role definition is missing.');
    }

    const session: SessionContext = {
      userId: user.id,
      userName: user.fullName,
      userEmail: user.email,
      tenantId: user.tenantId,
      hospitalId: mem.hospitalId,
      branchId: mem.branchId,
      allowedBranchIds: mem.allowedBranchIds,
      activeRoleId: activeRole.id,
      activeRoleCode: activeRole.code,
      activeRoleName: activeRole.name,
      availableRoleIds: mem.roleIds,
      permissions: [...activeRole.permissions],
      isSuperAdmin: user.isSuperAdmin,
      loginAt: new Date().toISOString(),
    };

    recordAudit(db, session, {
      action: 'login',
      resource: 'session',
      recordId: user.id,
      summary: `Signed in as ${user.fullName} (${activeRole.name})`,
    });
    persistDb(db);
    saveStoredSession(session);
    return session;
  },

  switchRole(session: SessionContext, nextRoleId: string): SessionContext {
    const db = getDb();
    const active = requireSession(session);
    if (!active.availableRoleIds.includes(nextRoleId)) {
      throw new ForbiddenError('You are not assigned to the requested role.');
    }
    const role = db.roles.find((r) => r.id === nextRoleId && r.deletedAt === null);
    if (!role) {
      throw new ValidationError('Role not found.');
    }
    const updated: SessionContext = {
      ...active,
      activeRoleId: role.id,
      activeRoleCode: role.code,
      activeRoleName: role.name,
      permissions: [...role.permissions],
    };
    recordAudit(db, updated, {
      action: 'role_switch',
      resource: 'session',
      recordId: active.userId,
      summary: `Switched active role from ${active.activeRoleName} to ${role.name}`,
    });
    persistDb(db);
    saveStoredSession(updated);
    return updated;
  },

  switchBranch(session: SessionContext, nextBranchId: string): SessionContext {
    const db = getDb();
    const active = requireSession(session);
    if (active.isSuperAdmin) {
      throw new ForbiddenError('Platform Super Admin does not operate inside a hospital branch.');
    }
    if (!active.allowedBranchIds.includes(nextBranchId)) {
      throw new ForbiddenError('You do not have access to this branch.');
    }
    const branch = db.branches.find(
      (b) => b.id === nextBranchId && b.tenantId === active.tenantId && b.deletedAt === null
    );
    if (!branch) {
      throw new ValidationError('Branch not found.');
    }
    const updated: SessionContext = {
      ...active,
      branchId: branch.id,
      hospitalId: branch.hospitalId,
    };
    recordAudit(db, updated, {
      action: 'update',
      resource: 'session_branch',
      recordId: branch.id,
      summary: `Switched active branch to ${branch.name}`,
    });
    persistDb(db);
    saveStoredSession(updated);
    return updated;
  },

  logout(session: SessionContext | null, reason = 'User signed out'): void {
    if (session) {
      const db = getDb();
      recordAudit(db, session, {
        action: 'logout',
        resource: 'session',
        recordId: session.userId,
        summary: reason,
        reason,
      });
      persistDb(db);
    }
    saveStoredSession(null);
  },

  getStoredSession(): SessionContext | null {
    return getStoredSession();
  },
};
