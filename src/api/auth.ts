import { ForbiddenError, ValidationError } from '../types/common';
import type { HospitalMembershipSummary, Membership, SessionContext, User } from '../types/auth';
import { getDb, persistDb, saveStoredSession, getStoredSession } from './store';
import { recordAudit, requireSession } from './guard';
import type { HmsDatabase } from './store';

export interface DemoAccountSummary {
  userId: string;
  fullName: string;
  email: string;
  passwordDemo: string;
  roleLabel: string;
  tenantName: string;
}

function getUsableMembershipsForUser(db: HmsDatabase, user: User): Membership[] {
  return db.memberships.filter((m) => {
    if (m.userId !== user.id || m.deletedAt !== null) return false;
    if (!m.isActive || m.status === 'inactive' || m.status === 'revoked') return false;
    if (m.roleIds.length === 0) return false;
    if (user.isSuperAdmin) return true;
    const tenant = db.tenants.find((t) => t.id === m.tenantId && t.deletedAt === null);
    return Boolean(tenant && tenant.subscriptionStatus !== 'suspended');
  });
}

function buildHospitalSummaries(db: HmsDatabase, memberships: Membership[]): HospitalMembershipSummary[] {
  return memberships.map((m) => {
    const tenant = db.tenants.find((t) => t.id === m.tenantId);
    const hospital = db.hospitals.find((h) => h.id === m.hospitalId);
    return {
      membershipId: m.id,
      tenantId: m.tenantId,
      tenantName: tenant?.name ?? m.tenantId,
      hospitalId: m.hospitalId,
      hospitalName: hospital?.name ?? m.hospitalId,
      branchId: m.branchId,
      roleIds: [...m.roleIds],
    };
  });
}

export const authApi = {
  listDemoAccounts(): DemoAccountSummary[] {
    const db = getDb();
    return db.users
      .filter(
        (u) =>
          u.isDemoAccount &&
          u.isActive &&
          u.deletedAt === null &&
          !u.isSuperAdmin &&
          u.email.trim().toLowerCase() !== 'taqvion91@gmail.com' &&
          u.email.trim().toLowerCase() !== 'superadmin@taqvion.ai'
      )
      .map((u) => {
        const mem = db.memberships.find(
          (m) =>
            m.userId === u.id &&
            m.tenantId !== 'platform' &&
            m.deletedAt === null &&
            m.isActive &&
            m.status !== 'revoked'
        );
        if (!mem) return null;
        const roleObjs = mem.roleIds
          .map((rid) => db.roles.find((r) => r.id === rid))
          .filter((r): r is NonNullable<typeof r> => Boolean(r));
        if (roleObjs.length === 0 || roleObjs.every((r) => r.code === 'patient_portal')) return null;
        const roleNames = roleObjs.map((r) => r.name).join(' / ');
        const tenant = db.tenants.find((t) => t.id === mem.tenantId);
        return {
          userId: u.id,
          fullName: u.fullName,
          email: u.email,
          passwordDemo: '',
          roleLabel: roleNames || u.designation,
          tenantName: tenant?.name ?? mem.tenantId,
        };
      })
      .filter((x): x is DemoAccountSummary => Boolean(x));
  },

  login(identifier: string, password: string, preferredTenantId?: string): SessionContext {
    const db = getDb();
    const trimmed = identifier.trim().toLowerCase();
    const user: User | undefined = db.users.find(
      (u) =>
        u.deletedAt === null &&
        (u.email.trim().toLowerCase() === trimmed ||
          (u.username ? u.username.trim().toLowerCase() === trimmed : false))
    );
    if (!user || !password || user.passwordDemo === '__SERVER_MANAGED__' || user.passwordDemo !== password) {
      throw new ValidationError('Invalid email/username or password.');
    }
    if (!user.isActive) {
      throw new ForbiddenError('This user account is deactivated.');
    }

    const allMemberships = db.memberships.filter(
      (m) => m.userId === user.id && m.deletedAt === null
    );
    const usable = getUsableMembershipsForUser(db, user);

    if (usable.length === 0) {
      if (allMemberships.length > 0 && allMemberships.every((m) => m.status === 'revoked')) {
        throw new ForbiddenError('Your hospital access has been revoked. Contact the hospital administrator.');
      }
      if (
        !user.isSuperAdmin &&
        allMemberships.some((m) => m.isActive && m.status !== 'revoked')
      ) {
        throw new ForbiddenError('Tenant subscription is suspended. Contact TAQVION Platform Admin.');
      }
      throw new ForbiddenError('No active branch or role membership assigned to this user.');
    }

    const mem =
      (preferredTenantId ? usable.find((m) => m.tenantId === preferredTenantId) : undefined) ??
      usable[0];

    const activeRole = db.roles.find((r) => r.id === mem.roleIds[0] && r.deletedAt === null);
    if (!activeRole) {
      throw new ForbiddenError('Assigned role definition is missing.');
    }

    const session: SessionContext = {
      userId: user.id,
      userName: user.fullName,
      userEmail: user.email,
      tenantId: mem.tenantId,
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
      availableHospitals: buildHospitalSummaries(db, usable),
      passwordResetRequired: user.passwordResetRequired,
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

  switchHospital(session: SessionContext, targetTenantId: string, targetHospitalId?: string): SessionContext {
    const db = getDb();
    const active = requireSession(session);
    const user = db.users.find((u) => u.id === active.userId && u.deletedAt === null);
    if (!user || !user.isActive) {
      throw new ForbiddenError('User account is inactive.');
    }

    const usable = getUsableMembershipsForUser(db, user);
    const targetMem = usable.find(
      (m) =>
        m.tenantId === targetTenantId &&
        (!targetHospitalId || m.hospitalId === targetHospitalId)
    );
    if (!targetMem) {
      throw new ForbiddenError('You do not have an active membership in the requested hospital.');
    }

    const activeRole = db.roles.find((r) => r.id === targetMem.roleIds[0] && r.deletedAt === null);
    if (!activeRole) {
      throw new ValidationError('No valid role configured for the requested hospital membership.');
    }

    const updated: SessionContext = {
      ...active,
      tenantId: targetMem.tenantId,
      hospitalId: targetMem.hospitalId,
      branchId: targetMem.branchId,
      allowedBranchIds: [...targetMem.allowedBranchIds],
      activeRoleId: activeRole.id,
      activeRoleCode: activeRole.code,
      activeRoleName: activeRole.name,
      availableRoleIds: [...targetMem.roleIds],
      permissions: [...activeRole.permissions],
      availableHospitals: buildHospitalSummaries(db, usable),
    };

    recordAudit(db, updated, {
      action: 'role_switch',
      resource: 'session_hospital',
      recordId: targetMem.hospitalId,
      summary: `Switched active hospital context to ${targetMem.hospitalId}`,
    });
    persistDb(db);
    saveStoredSession(updated);
    return updated;
  },

  switchRole(session: SessionContext, nextRoleId: string): SessionContext {
    const db = getDb();
    const active = requireSession(session);
    if (!active.availableRoleIds.includes(nextRoleId)) {
      throw new ForbiddenError('You are not assigned to the requested role.');
    }
    const role = db.roles.find(
      (r) => r.id === nextRoleId && r.tenantId === active.tenantId && r.deletedAt === null
    );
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

  markPasswordChanged(session: SessionContext): SessionContext {
    const updated: SessionContext = {
      ...session,
      passwordResetRequired: false,
    };
    saveStoredSession(updated);
    return updated;
  },
};
