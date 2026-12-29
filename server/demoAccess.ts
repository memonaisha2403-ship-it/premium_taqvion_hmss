import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import {
  ALL_DEMO_PANEL_IDS,
  DEMO_BRANCH_ID,
  DEMO_HOSPITAL_ID,
  DEMO_PANEL_CATALOG,
  DEMO_PUBLIC_LOGIN_URL,
  DEMO_TENANT_ID,
  getDemoPanelById,
  isValidDemoPanelId,
  validateDemoPasswordStrength,
} from '../src/data/demoPanels';
import type {
  DemoAccountStatus,
  DemoAccountSummary,
  DemoAuditLogEntry,
  DemoDashboardStats,
  DemoEffectiveStatus,
  DemoValidityPreset,
} from '../src/types/demoAccess';
import type { HmsDatabase } from '../src/api/store';

interface DemoAccountRecord {
  id: string;
  clientName: string;
  organizationName: string;
  email: string;
  contactNumber: string;
  passwordSalt: string;
  passwordHash: string;
  allowedPanels: string[];
  status: DemoAccountStatus;
  expiresAt: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  notes: string;
}

interface DemoSessionRecord {
  id: string;
  jti: string;
  demoAccountId: string;
  activePanelId: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastSeenAt: string;
  userAgent: string;
}

interface DemoStoreState {
  accounts: DemoAccountRecord[];
  sessions: DemoSessionRecord[];
  auditLogs: DemoAuditLogEntry[];
}

export interface DemoAccessClaims {
  sub: string;
  email: string;
  tenantId: string;
  hospitalId: string;
  isSuperAdmin: false;
  isDemoAccess: true;
  demoAccountId: string;
  demoSessionId: string;
  demoActivePanel: string;
  demoAllowedPanels: string[];
  demoExpiresAt: string | null;
  demoClientName: string;
  demoOrganizationName: string;
  jti: string;
  exp: number;
}

export interface DemoAccessDeps {
  dataDir: string;
  getServerDb: () => HmsDatabase;
  hashPasswordScrypt: (password: string, salt?: string) => { salt: string; hash: string };
  verifyPasswordScrypt: (password: string, salt: string, storedHash: string) => boolean;
  signToken: (payload: Record<string, unknown>, ttlSeconds?: number) => { token: string; jti: string; exp: number };
  verifyToken: (token: string) => Record<string, unknown> | null;
  revokeJti: (jti: string) => void;
  requireSuperAdmin: (req: Request, res: Response) => { sub: string; email: string; userName: string } | null;
  writeFileAtomic: (filePath: string, content: string) => void;
}

const MAX_AUDIT_LOGS = 2000;
const LOGIN_IP_WINDOW_MS = 15 * 60_000;
const LOGIN_IP_MAX_ATTEMPTS = 25;
const ACCOUNT_FAIL_THRESHOLD = 5;
const ACCOUNT_LOCKOUT_MS = 15 * 60_000;
const SESSION_MAX_TTL_SECONDS = 60 * 60 * 12;

function generateSecurePasswordServer(length = 14): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*?';
  const all = upper + lower + digits + symbols;
  const pick = (pool: string) => pool[crypto.randomInt(pool.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < length) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function computeExpiryFromPreset(preset: DemoValidityPreset | undefined, customExpiresAt?: string | null): { ok: true; expiresAt: string | null } | { ok: false; message: string } {
  const now = Date.now();
  const dayMs = 24 * 60 * 60_000;
  switch (preset) {
    case '1d':
      return { ok: true, expiresAt: new Date(now + dayMs).toISOString() };
    case '3d':
      return { ok: true, expiresAt: new Date(now + 3 * dayMs).toISOString() };
    case '7d':
    case undefined:
      return { ok: true, expiresAt: new Date(now + 7 * dayMs).toISOString() };
    case '15d':
      return { ok: true, expiresAt: new Date(now + 15 * dayMs).toISOString() };
    case '30d':
      return { ok: true, expiresAt: new Date(now + 30 * dayMs).toISOString() };
    case 'never':
      return { ok: true, expiresAt: null };
    case 'custom': {
      if (!customExpiresAt) {
        return { ok: false, message: 'Custom expiration date and time is required.' };
      }
      const parsed = Date.parse(customExpiresAt);
      if (Number.isNaN(parsed) || parsed <= now) {
        return { ok: false, message: 'Custom expiration date/time must be in the future.' };
      }
      return { ok: true, expiresAt: new Date(parsed).toISOString() };
    }
    default:
      return { ok: false, message: 'Invalid demo validity option.' };
  }
}

function sanitizePanels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    const id = String(item || '').trim();
    if (id === 'all' || id === '*') {
      ALL_DEMO_PANEL_IDS.forEach((p) => unique.add(p));
      break;
    }
    if (isValidDemoPanelId(id)) unique.add(id);
  }
  return [...unique];
}

function getEffectiveStatus(account: DemoAccountRecord, nowMs = Date.now()): DemoEffectiveStatus {
  if (account.status === 'revoked') return 'revoked';
  if (account.status === 'inactive') return 'inactive';
  if (account.expiresAt && Date.parse(account.expiresAt) <= nowMs) return 'expired';
  return 'active';
}

function buildDemoSessionPayload(
  db: HmsDatabase,
  account: DemoAccountRecord,
  panelId: string,
  token: string
) {
  const panel = getDemoPanelById(panelId) ?? getDemoPanelById(account.allowedPanels[0])!;
  const tenant = db.tenants.find((t) => t.id === DEMO_TENANT_ID && t.deletedAt === null);
  const hospital = db.hospitals.find((h) => h.id === DEMO_HOSPITAL_ID && h.deletedAt === null);
  const branch = db.branches.find((b) => b.id === DEMO_BRANCH_ID && b.deletedAt === null);
  const backingUser = db.users.find((u) => u.id === panel.backingUserId && u.deletedAt === null);
  const role = db.roles.find(
    (r) => r.tenantId === DEMO_TENANT_ID && r.code === panel.backingRoleCode && r.deletedAt === null
  );

  // Scoped permissions: strictly derived from the selected panel's backing role + optional extraPermissions,
  // NEVER granting platform_*, super_admin, or cross-tenant permissions.
  const permSet = new Set<string>(role?.permissions ?? []);
  for (const p of panel.extraPermissions ?? []) {
    permSet.add(p);
  }
  for (const p of [...permSet]) {
    if (p.startsWith('platform_')) permSet.delete(p);
  }

  return {
    userId: panel.backingRoleCode === 'patient_portal' ? 'pat-arogya-1' : backingUser?.id ?? `demo-${account.id}`,
    userName: `${account.clientName} (Demo · ${panel.shortLabel})`,
    userEmail: account.email,
    tenantId: DEMO_TENANT_ID,
    hospitalId: DEMO_HOSPITAL_ID,
    branchId: branch?.id ?? DEMO_BRANCH_ID,
    allowedBranchIds: db.branches
      .filter((b) => b.tenantId === DEMO_TENANT_ID && b.deletedAt === null)
      .map((b) => b.id),
    activeRoleId: role?.id ?? `role-demo-${panel.id}`,
    activeRoleCode: panel.backingRoleCode,
    activeRoleName: `Demo · ${panel.label}`,
    availableRoleIds: role ? [role.id] : [],
    permissions: [...permSet],
    isSuperAdmin: false,
    isDemoAccess: true,
    demoAccountId: account.id,
    demoClientName: account.clientName,
    demoOrganizationName: account.organizationName,
    demoActivePanel: panel.id,
    demoAllowedPanels: [...account.allowedPanels],
    demoExpiresAt: account.expiresAt,
    loginAt: new Date().toISOString(),
    sessionToken: token,
    availableHospitals: [
      {
        membershipId: `demo-mem-${account.id}`,
        tenantId: DEMO_TENANT_ID,
        tenantName: `${tenant?.name ?? 'Arogya Care Hospitals'} (Demo)`,
        hospitalId: DEMO_HOSPITAL_ID,
        hospitalName: `${hospital?.name ?? 'Arogya Multispecialty Hospital'} (Demo)`,
        branchId: branch?.id ?? DEMO_BRANCH_ID,
        roleIds: role ? [role.id] : [],
      },
    ],
    passwordResetRequired: false,
  };
}

export function createDemoAccessController(deps: DemoAccessDeps) {
  const storeFile = path.resolve(deps.dataDir, 'taqvion_demo_access.json');
  let state: DemoStoreState = { accounts: [], sessions: [], auditLogs: [] };

  const ipRateBuckets = new Map<string, number[]>();
  const accountFailState = new Map<string, { fails: number; lockedUntil: number }>();

  const loadState = () => {
    try {
      if (fs.existsSync(storeFile)) {
        const raw = JSON.parse(fs.readFileSync(storeFile, 'utf8')) as Partial<DemoStoreState>;
        state = {
          accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
          sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
          auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : [],
        };
      }
    } catch {
      state = { accounts: [], sessions: [], auditLogs: [] };
    }
  };
  loadState();

  const persistState = () => {
    deps.writeFileAtomic(storeFile, JSON.stringify(state, null, 2));
  };

  const addAudit = (entry: Omit<DemoAuditLogEntry, 'id' | 'timestamp'>) => {
    state.auditLogs.unshift({
      ...entry,
      id: `daud-${crypto.randomBytes(6).toString('hex')}`,
      timestamp: new Date().toISOString(),
    });
    if (state.auditLogs.length > MAX_AUDIT_LOGS) {
      state.auditLogs = state.auditLogs.slice(0, MAX_AUDIT_LOGS);
    }
  };

  const countActiveSessions = (accountId: string, nowMs = Date.now()): number =>
    state.sessions.filter(
      (s) =>
        s.demoAccountId === accountId &&
        !s.revokedAt &&
        Date.parse(s.expiresAt) > nowMs
    ).length;

  const toSummary = (account: DemoAccountRecord, nowMs = Date.now()): DemoAccountSummary => ({
    id: account.id,
    clientName: account.clientName,
    organizationName: account.organizationName,
    email: account.email,
    contactNumber: account.contactNumber,
    allowedPanels: [...account.allowedPanels],
    status: account.status,
    effectiveStatus: getEffectiveStatus(account, nowMs),
    expiresAt: account.expiresAt,
    createdBy: account.createdBy,
    createdByName: account.createdByName,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    lastLoginAt: account.lastLoginAt,
    notes: account.notes,
    activeSessionCount: countActiveSessions(account.id, nowMs),
  });

  const revokeAllSessionsForAccount = (accountId: string) => {
    const ts = new Date().toISOString();
    for (const sess of state.sessions) {
      if (sess.demoAccountId === accountId && !sess.revokedAt) {
        sess.revokedAt = ts;
        deps.revokeJti(sess.jti);
      }
    }
  };

  const computeStats = (nowMs = Date.now()): DemoDashboardStats => {
    const soonThreshold = nowMs + 48 * 60 * 60_000;
    let activeAccounts = 0;
    let expiredAccounts = 0;
    let inactiveOrRevokedAccounts = 0;
    let expiringSoonAccounts = 0;
    for (const acc of state.accounts) {
      const eff = getEffectiveStatus(acc, nowMs);
      if (eff === 'active') {
        activeAccounts += 1;
        if (acc.expiresAt) {
          const expMs = Date.parse(acc.expiresAt);
          if (expMs > nowMs && expMs <= soonThreshold) expiringSoonAccounts += 1;
        }
      } else if (eff === 'expired') {
        expiredAccounts += 1;
      } else {
        inactiveOrRevokedAccounts += 1;
      }
    }
    const activeAccountIds = new Set(
      state.accounts.filter((a) => getEffectiveStatus(a, nowMs) === 'active').map((a) => a.id)
    );
    const activeSessions = state.sessions.filter(
      (s) =>
        activeAccountIds.has(s.demoAccountId) &&
        !s.revokedAt &&
        Date.parse(s.expiresAt) > nowMs
    ).length;

    return {
      totalAccounts: state.accounts.length,
      activeAccounts,
      expiredAccounts,
      inactiveOrRevokedAccounts,
      activeSessions,
      expiringSoonAccounts,
    };
  };

  const getIpKey = (req: Request): string => {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const raw = fwd || req.ip || req.socket?.remoteAddress || 'unknown';
    return crypto.createHash('sha256').update(`demo-ip:${raw}`).digest('hex').slice(0, 24);
  };

  const checkIpRateLimit = (ipKey: string): boolean => {
    const now = Date.now();
    const list = (ipRateBuckets.get(ipKey) ?? []).filter((t) => now - t < LOGIN_IP_WINDOW_MS);
    if (list.length >= LOGIN_IP_MAX_ATTEMPTS) {
      ipRateBuckets.set(ipKey, list);
      return false;
    }
    list.push(now);
    ipRateBuckets.set(ipKey, list);
    return true;
  };

  const validateTokenClaims = (
    parsed: Record<string, unknown>
  ): { ok: true; claims: DemoAccessClaims } | { ok: false; code: string; message: string } => {
    if (parsed.kind !== 'demo_access') {
      return { ok: false, code: 'INVALID_DEMO_TOKEN', message: 'Your demo session has expired. Please log in again.' };
    }
    const demoAccountId = typeof parsed.demoAccountId === 'string' ? parsed.demoAccountId : '';
    const demoSessionId = typeof parsed.demoSessionId === 'string' ? parsed.demoSessionId : '';
    const jti = typeof parsed.jti === 'string' ? parsed.jti : '';
    const nowMs = Date.now();

    const sess = state.sessions.find((s) => s.id === demoSessionId && s.jti === jti);
    if (!sess || sess.revokedAt) {
      return { ok: false, code: 'SESSION_REVOKED', message: 'Your demo session has expired. Please log in again.' };
    }
    if (Date.parse(sess.expiresAt) <= nowMs) {
      return { ok: false, code: 'SESSION_EXPIRED', message: 'Your demo session has expired. Please log in again.' };
    }

    const account = state.accounts.find((a) => a.id === demoAccountId);
    if (!account) {
      return { ok: false, code: 'ACCOUNT_UNAVAILABLE', message: 'Your demo access is currently unavailable. Please contact TAQVION.' };
    }

    const eff = getEffectiveStatus(account, nowMs);
    if (eff === 'expired') {
      return {
        ok: false,
        code: 'DEMO_EXPIRED',
        message: 'Your demo access has expired. Please contact TAQVION for renewed access.',
      };
    }
    if (eff !== 'active') {
      return {
        ok: false,
        code: 'DEMO_UNAVAILABLE',
        message: 'Your demo access is currently unavailable. Please contact TAQVION.',
      };
    }

    if (account.allowedPanels.length === 0) {
      return {
        ok: false,
        code: 'NO_PANELS',
        message: 'You do not have permission to access this demo panel.',
      };
    }

    const activePanel = account.allowedPanels.includes(sess.activePanelId)
      ? sess.activePanelId
      : account.allowedPanels[0];

    sess.lastSeenAt = new Date(nowMs).toISOString();

    return {
      ok: true,
      claims: {
        sub: `demo:${account.id}`,
        email: account.email,
        tenantId: DEMO_TENANT_ID,
        hospitalId: DEMO_HOSPITAL_ID,
        isSuperAdmin: false,
        isDemoAccess: true,
        demoAccountId: account.id,
        demoSessionId: sess.id,
        demoActivePanel: activePanel,
        demoAllowedPanels: [...account.allowedPanels],
        demoExpiresAt: account.expiresAt,
        demoClientName: account.clientName,
        demoOrganizationName: account.organizationName,
        jti,
        exp: typeof parsed.exp === 'number' ? parsed.exp : Math.floor(Date.parse(sess.expiresAt) / 1000),
      },
    };
  };

  const requireDemoAuth = (req: Request, res: Response): DemoAccessClaims | null => {
    const auth = String(req.headers.authorization || '');
    if (!auth.startsWith('Bearer ')) {
      res.status(401).json({ code: 'SESSION_EXPIRED', message: 'Your demo session has expired. Please log in again.' });
      return null;
    }
    const token = auth.slice(7).trim();
    const parsed = deps.verifyToken(token);
    if (!parsed) {
      res.status(401).json({ code: 'SESSION_EXPIRED', message: 'Your demo session has expired. Please log in again.' });
      return null;
    }
    const checked = validateTokenClaims(parsed);
    if (!checked.ok) {
      res.status(checked.code === 'DEMO_EXPIRED' || checked.code === 'DEMO_UNAVAILABLE' || checked.code === 'NO_PANELS' ? 403 : 401).json({
        code: checked.code,
        message: checked.message,
      });
      return null;
    }
    return checked.claims;
  };

  const registerRoutes = (app: Express) => {
    // -------------------------------------------------------------------------
    // PUBLIC / CLIENT DEMO AUTHENTICATION ENDPOINTS
    // -------------------------------------------------------------------------
    app.post('/api/demo/auth/login', (req, res) => {
      const ipKey = getIpKey(req);
      if (!checkIpRateLimit(ipKey)) {
        res.status(429).json({
          code: 'RATE_LIMITED',
          message: 'Too many login attempts. Please wait a few minutes before trying again.',
        });
        return;
      }

      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (!email || !password) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Email and password are required.' });
        return;
      }

      const nowMs = Date.now();
      const failRec = accountFailState.get(email);
      if (failRec && failRec.lockedUntil > nowMs) {
        res.status(429).json({
          code: 'ACCOUNT_LOCKED',
          message: 'Too many failed attempts. Please wait 15 minutes or contact TAQVION.',
        });
        return;
      }

      const account = state.accounts.find((a) => a.email.trim().toLowerCase() === email);
      if (!account) {
        addAudit({
          demoAccountId: null,
          clientEmail: email,
          action: 'login_failed',
          actorName: email,
          details: 'Failed demo login attempt (unknown credentials)',
        });
        persistState();
        res.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
        return;
      }

      const pwOk = deps.verifyPasswordScrypt(password, account.passwordSalt, account.passwordHash);
      if (!pwOk) {
        const nextFails = (failRec?.fails ?? 0) + 1;
        accountFailState.set(email, {
          fails: nextFails >= ACCOUNT_FAIL_THRESHOLD ? 0 : nextFails,
          lockedUntil: nextFails >= ACCOUNT_FAIL_THRESHOLD ? nowMs + ACCOUNT_LOCKOUT_MS : 0,
        });
        addAudit({
          demoAccountId: account.id,
          clientEmail: account.email,
          clientName: account.clientName,
          action: 'login_failed',
          actorName: account.clientName,
          details: 'Failed demo login attempt (invalid password)',
        });
        persistState();
        res.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
        return;
      }

      accountFailState.delete(email);

      const eff = getEffectiveStatus(account, nowMs);
      if (eff === 'expired') {
        addAudit({
          demoAccountId: account.id,
          clientEmail: account.email,
          clientName: account.clientName,
          action: 'login_failed',
          actorName: account.clientName,
          details: 'Blocked login attempt on expired demo account',
        });
        persistState();
        res.status(403).json({
          code: 'DEMO_EXPIRED',
          message: 'Your demo access has expired. Please contact TAQVION for renewed access.',
        });
        return;
      }

      if (eff !== 'active') {
        addAudit({
          demoAccountId: account.id,
          clientEmail: account.email,
          clientName: account.clientName,
          action: 'login_failed',
          actorName: account.clientName,
          details: `Blocked login attempt on ${eff} demo account`,
        });
        persistState();
        res.status(403).json({
          code: 'DEMO_UNAVAILABLE',
          message: 'Your demo access is currently unavailable. Please contact TAQVION.',
        });
        return;
      }

      if (account.allowedPanels.length === 0) {
        res.status(403).json({
          code: 'NO_PANELS',
          message: 'You do not have permission to access this demo panel.',
        });
        return;
      }

      const activePanelId = account.allowedPanels[0];
      const maxAccountTtl = account.expiresAt
        ? Math.max(60, Math.floor((Date.parse(account.expiresAt) - nowMs) / 1000))
        : SESSION_MAX_TTL_SECONDS;
      const ttlSeconds = Math.min(SESSION_MAX_TTL_SECONDS, maxAccountTtl);
      const sessionId = `dsess-${crypto.randomUUID()}`;
      const { token, jti, exp } = deps.signToken(
        {
          kind: 'demo_access',
          sub: `demo:${account.id}`,
          email: account.email,
          tenantId: DEMO_TENANT_ID,
          hospitalId: DEMO_HOSPITAL_ID,
          isSuperAdmin: false,
          isDemoAccess: true,
          demoAccountId: account.id,
          demoSessionId: sessionId,
          demoActivePanel: activePanelId,
        },
        ttlSeconds
      );

      const ts = new Date(nowMs).toISOString();
      state.sessions.unshift({
        id: sessionId,
        jti,
        demoAccountId: account.id,
        activePanelId,
        createdAt: ts,
        expiresAt: new Date(exp * 1000).toISOString(),
        revokedAt: null,
        lastSeenAt: ts,
        userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
      });
      // Trim expired/revoked old sessions beyond 500
      if (state.sessions.length > 500) {
        state.sessions = state.sessions.slice(0, 500);
      }

      account.lastLoginAt = ts;
      account.updatedAt = ts;
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: 'login_success',
        panel: activePanelId,
        actorName: account.clientName,
        details: `Demo login succeeded (${account.allowedPanels.length} authorized panel(s))`,
      });
      persistState();

      const session = buildDemoSessionPayload(deps.getServerDb(), account, activePanelId, token);
      const authorizedPanels = account.allowedPanels
        .map((id) => getDemoPanelById(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));

      res.json({
        accessToken: token,
        expiresAt: new Date(exp * 1000).toISOString(),
        demoAccount: toSummary(account, nowMs),
        authorizedPanels,
        activePanelId,
        landingRoute: authorizedPanels.length === 1 ? authorizedPanels[0].defaultRoute : '/demo/panels',
        session,
      });
    });

    app.post('/api/demo/auth/logout', (req, res) => {
      const auth = String(req.headers.authorization || '');
      if (auth.startsWith('Bearer ')) {
        const token = auth.slice(7).trim();
        const parsed = deps.verifyToken(token);
        if (parsed && parsed.kind === 'demo_access') {
          const jti = typeof parsed.jti === 'string' ? parsed.jti : '';
          const sid = typeof parsed.demoSessionId === 'string' ? parsed.demoSessionId : '';
          const accId = typeof parsed.demoAccountId === 'string' ? parsed.demoAccountId : '';
          const sess = state.sessions.find((s) => s.id === sid || (jti && s.jti === jti));
          if (sess && !sess.revokedAt) {
            sess.revokedAt = new Date().toISOString();
          }
          if (jti) deps.revokeJti(jti);
          const acc = state.accounts.find((a) => a.id === accId);
          addAudit({
            demoAccountId: acc?.id ?? null,
            clientEmail: acc?.email ?? String(parsed.email || 'unknown'),
            clientName: acc?.clientName,
            action: 'logout',
            panel: sess?.activePanelId,
            actorName: acc?.clientName ?? 'Demo User',
            details: 'Demo session logged out and invalidated',
          });
          persistState();
        }
      }
      res.json({ ok: true });
    });

    app.get('/api/demo/auth/me', (req, res) => {
      const claims = requireDemoAuth(req, res);
      if (!claims) return;
      const account = state.accounts.find((a) => a.id === claims.demoAccountId);
      if (!account) {
        res.status(403).json({
          code: 'DEMO_UNAVAILABLE',
          message: 'Your demo access is currently unavailable. Please contact TAQVION.',
        });
        return;
      }
      const token = String(req.headers.authorization || '').slice(7).trim();
      const session = buildDemoSessionPayload(deps.getServerDb(), account, claims.demoActivePanel, token);
      const authorizedPanels = account.allowedPanels
        .map((id) => getDemoPanelById(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));

      res.json({
        demoAccount: toSummary(account),
        activePanelId: claims.demoActivePanel,
        authorizedPanels,
        session,
      });
    });

    app.get('/api/demo/authorized-panels', (req, res) => {
      const claims = requireDemoAuth(req, res);
      if (!claims) return;
      const account = state.accounts.find((a) => a.id === claims.demoAccountId);
      if (!account) {
        res.status(403).json({
          code: 'DEMO_UNAVAILABLE',
          message: 'Your demo access is currently unavailable. Please contact TAQVION.',
        });
        return;
      }
      const authorizedPanels = account.allowedPanels
        .map((id) => getDemoPanelById(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));
      res.json({
        activePanelId: claims.demoActivePanel,
        expiresAt: account.expiresAt,
        panels: authorizedPanels,
      });
    });

    app.post('/api/demo/auth/switch-panel', (req, res) => {
      const claims = requireDemoAuth(req, res);
      if (!claims) return;
      const panelId = String(req.body?.panelId || '').trim();
      const account = state.accounts.find((a) => a.id === claims.demoAccountId);
      if (!account) {
        res.status(403).json({
          code: 'DEMO_UNAVAILABLE',
          message: 'Your demo access is currently unavailable. Please contact TAQVION.',
        });
        return;
      }
      if (!isValidDemoPanelId(panelId) || !account.allowedPanels.includes(panelId)) {
        addAudit({
          demoAccountId: account.id,
          clientEmail: account.email,
          clientName: account.clientName,
          action: 'access_denied',
          panel: panelId || 'unknown',
          actorName: account.clientName,
          details: `Blocked unauthorized panel switch attempt (${panelId || 'unknown'})`,
        });
        persistState();
        res.status(403).json({
          code: 'PANEL_FORBIDDEN',
          message: 'You do not have permission to access this demo panel.',
        });
        return;
      }

      const sess = state.sessions.find((s) => s.id === claims.demoSessionId);
      if (sess) {
        sess.activePanelId = panelId;
        sess.lastSeenAt = new Date().toISOString();
      }
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: 'panel_switch',
        panel: panelId,
        actorName: account.clientName,
        details: `Switched to demo panel: ${getDemoPanelById(panelId)?.label ?? panelId}`,
      });
      persistState();

      const token = String(req.headers.authorization || '').slice(7).trim();
      const session = buildDemoSessionPayload(deps.getServerDb(), account, panelId, token);
      const panel = getDemoPanelById(panelId)!;
      res.json({
        activePanelId: panelId,
        panel,
        defaultRoute: panel.defaultRoute,
        session,
      });
    });

    // -------------------------------------------------------------------------
    // FOUNDER / SUPER ADMIN DEMO CREDENTIAL MANAGEMENT ENDPOINTS
    // -------------------------------------------------------------------------
    app.get('/api/admin/demo-accounts', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const nowMs = Date.now();
      const search = String(req.query.search || '').trim().toLowerCase();
      const statusFilter = String(req.query.status || 'all').trim().toLowerCase();
      const expiryFilter = String(req.query.expiry || 'all').trim().toLowerCase();
      const soonThreshold = nowMs + 48 * 60 * 60_000;

      const accounts = state.accounts
        .map((a) => toSummary(a, nowMs))
        .filter((a) => {
          if (search) {
            const hay = `${a.clientName} ${a.organizationName} ${a.email} ${a.contactNumber}`.toLowerCase();
            if (!hay.includes(search)) return false;
          }
          if (statusFilter !== 'all' && a.effectiveStatus !== statusFilter) return false;
          if (expiryFilter === 'expiring_soon') {
            if (!a.expiresAt) return false;
            const ms = Date.parse(a.expiresAt);
            if (!(a.effectiveStatus === 'active' && ms > nowMs && ms <= soonThreshold)) return false;
          } else if (expiryFilter === 'expired') {
            if (a.effectiveStatus !== 'expired') return false;
          } else if (expiryFilter === 'no_expiry') {
            if (a.expiresAt !== null) return false;
          }
          return true;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({
        stats: computeStats(nowMs),
        accounts,
        panelCatalog: DEMO_PANEL_CATALOG,
        defaultLoginUrl: DEMO_PUBLIC_LOGIN_URL,
      });
    });

    app.get('/api/admin/demo-accounts-audit', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const accountId = String(req.query.demoAccountId || '').trim();
      const limit = Math.min(250, Math.max(10, Number(req.query.limit) || 100));
      const logs = state.auditLogs
        .filter((l) => (!accountId ? true : l.demoAccountId === accountId))
        .slice(0, limit);
      res.json({ auditLogs: logs, logs });
    });

    app.get('/api/admin/demo-accounts/:id', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Demo account not found.' });
        return;
      }
      const logs = state.auditLogs.filter((l) => l.demoAccountId === account.id).slice(0, 100);
      const nowMs = Date.now();
      const sessions = state.sessions
        .filter((s) => s.demoAccountId === account.id)
        .slice(0, 20)
        .map((s) => ({
          id: s.id,
          activePanelId: s.activePanelId,
          createdAt: s.createdAt,
          expiresAt: s.expiresAt,
          lastSeenAt: s.lastSeenAt,
          revokedAt: s.revokedAt,
          userAgent: s.userAgent || '',
          isActive: !s.revokedAt && Date.parse(s.expiresAt) > nowMs,
        }));
      const activeSessions = sessions.filter((s) => s.isActive);
      res.json({
        account: toSummary(account, nowMs),
        auditLogs: logs,
        logs,
        activeSessions,
        sessions,
      });
    });

    app.post('/api/admin/demo-accounts', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;

      const clientName = String(req.body?.clientName || '').trim();
      const organizationName = String(req.body?.organizationName || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const contactNumber = String(req.body?.contactNumber || '').trim();
      const notes = String(req.body?.notes || '').trim();
      const rawStatus = String(req.body?.status || 'active').trim().toLowerCase();
      const status: DemoAccountStatus = rawStatus === 'inactive' ? 'inactive' : 'active';
      const autoGenerate = Boolean(req.body?.autoGeneratePassword);
      const requestedPassword = String(req.body?.password || '');
      const allowedPanels = sanitizePanels(req.body?.allowedPanels);
      const validityPreset = (String(req.body?.validityPreset || '7d') as DemoValidityPreset);
      const customExpiresAt = req.body?.customExpiresAt ? String(req.body.customExpiresAt) : null;

      if (!clientName) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Client / Prospect Name is required.' });
        return;
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'A valid client email address is required.' });
        return;
      }
      if (state.accounts.some((a) => a.email.trim().toLowerCase() === email)) {
        res.status(409).json({ code: 'DUPLICATE_EMAIL', message: 'A demo account with this email already exists.' });
        return;
      }
      if (allowedPanels.length === 0) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Select at least one authorized demo panel.' });
        return;
      }

      const expResult = computeExpiryFromPreset(validityPreset, customExpiresAt);
      if (!expResult.ok) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: expResult.message });
        return;
      }

      const plainPassword = autoGenerate ? generateSecurePasswordServer(14) : requestedPassword;
      const strength = validateDemoPasswordStrength(plainPassword);
      if (!strength.valid) {
        res.status(400).json({ code: 'WEAK_PASSWORD', message: strength.error });
        return;
      }

      const { salt, hash } = deps.hashPasswordScrypt(plainPassword);
      const ts = new Date().toISOString();
      const account: DemoAccountRecord = {
        id: `dacc-${crypto.randomBytes(6).toString('hex')}`,
        clientName,
        organizationName,
        email,
        contactNumber,
        passwordSalt: salt,
        passwordHash: hash,
        allowedPanels,
        status,
        expiresAt: expResult.expiresAt,
        createdBy: admin.sub,
        createdByName: admin.userName,
        createdAt: ts,
        updatedAt: ts,
        lastLoginAt: null,
        notes,
      };
      state.accounts.unshift(account);
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: 'account_created',
        actorName: admin.userName,
        details: `Created demo account with ${allowedPanels.length} panel(s) (${validityPreset})`,
      });
      persistState();

      res.status(201).json({
        account: toSummary(account),
        password: plainPassword,
        loginUrl: DEMO_PUBLIC_LOGIN_URL,
      });
    });

    app.patch('/api/admin/demo-accounts/:id', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Demo account not found.' });
        return;
      }

      let permChanged = false;
      if (typeof req.body?.clientName === 'string' && req.body.clientName.trim()) {
        account.clientName = req.body.clientName.trim();
      }
      if (typeof req.body?.organizationName === 'string') {
        account.organizationName = req.body.organizationName.trim();
      }
      if (typeof req.body?.contactNumber === 'string') {
        account.contactNumber = req.body.contactNumber.trim();
      }
      if (typeof req.body?.notes === 'string') {
        account.notes = req.body.notes.trim();
      }
      if (Array.isArray(req.body?.allowedPanels)) {
        const nextPanels = sanitizePanels(req.body.allowedPanels);
        if (nextPanels.length === 0) {
          res.status(400).json({ code: 'VALIDATION_ERROR', message: 'At least one demo panel must remain authorized.' });
          return;
        }
        account.allowedPanels = nextPanels;
        permChanged = true;
        // Immediately reflect removed panels on any active sessions
        for (const sess of state.sessions) {
          if (sess.demoAccountId === account.id && !sess.revokedAt && !nextPanels.includes(sess.activePanelId)) {
            sess.activePanelId = nextPanels[0];
          }
        }
      }
      account.updatedAt = new Date().toISOString();
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: permChanged ? 'permissions_updated' : 'account_updated',
        actorName: admin.userName,
        details: permChanged
          ? `Updated authorized panels (${account.allowedPanels.length} panels)`
          : 'Updated demo account details',
      });
      persistState();
      res.json({ account: toSummary(account) });
    });

    app.post('/api/admin/demo-accounts/:id/reset-password', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Demo account not found.' });
        return;
      }

      const autoGenerate = Boolean(req.body?.autoGeneratePassword);
      const requestedPassword = String(req.body?.password || '');
      const plainPassword = autoGenerate ? generateSecurePasswordServer(14) : requestedPassword;
      const strength = validateDemoPasswordStrength(plainPassword);
      if (!strength.valid) {
        res.status(400).json({ code: 'WEAK_PASSWORD', message: strength.error });
        return;
      }

      const { salt, hash } = deps.hashPasswordScrypt(plainPassword);
      account.passwordSalt = salt;
      account.passwordHash = hash;
      account.updatedAt = new Date().toISOString();
      accountFailState.delete(account.email.trim().toLowerCase());
      revokeAllSessionsForAccount(account.id);

      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: 'password_reset',
        actorName: admin.userName,
        details: 'Reset demo password and invalidated all previous sessions',
      });
      persistState();

      res.json({
        account: toSummary(account),
        password: plainPassword,
        loginUrl: DEMO_PUBLIC_LOGIN_URL,
      });
    });

    app.post('/api/admin/demo-accounts/:id/extend', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Demo account not found.' });
        return;
      }
      const preset = String(req.body?.validityPreset || '7d') as DemoValidityPreset;
      const customExpiresAt = req.body?.customExpiresAt ? String(req.body.customExpiresAt) : null;
      const expResult = computeExpiryFromPreset(preset, customExpiresAt);
      if (!expResult.ok) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: expResult.message });
        return;
      }
      account.expiresAt = expResult.expiresAt;
      if (account.status === 'active' || account.status === 'inactive') {
        account.status = 'active';
      }
      account.updatedAt = new Date().toISOString();
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: 'validity_extended',
        actorName: admin.userName,
        details: `Extended demo validity (${preset})${expResult.expiresAt ? ` -> ${expResult.expiresAt}` : ' (no expiry)'}`,
      });
      persistState();
      res.json({ account: toSummary(account) });
    });

    app.post('/api/admin/demo-accounts/:id/disable', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Demo account not found.' });
        return;
      }
      account.status = 'inactive';
      account.updatedAt = new Date().toISOString();
      revokeAllSessionsForAccount(account.id);
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: 'account_disabled',
        actorName: admin.userName,
        details: 'Disabled demo account and invalidated all active sessions',
      });
      persistState();
      res.json({ account: toSummary(account) });
    });

    app.post('/api/admin/demo-accounts/:id/enable', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Demo account not found.' });
        return;
      }
      account.status = 'active';
      account.updatedAt = new Date().toISOString();
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: 'account_enabled',
        actorName: admin.userName,
        details: 'Re-enabled demo account',
      });
      persistState();
      res.json({ account: toSummary(account) });
    });

    app.post('/api/admin/demo-accounts/:id/revoke', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Demo account not found.' });
        return;
      }
      account.status = 'revoked';
      account.updatedAt = new Date().toISOString();
      revokeAllSessionsForAccount(account.id);
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: 'account_revoked',
        actorName: admin.userName,
        details: 'Revoked demo access and terminated all active sessions',
      });
      persistState();
      res.json({ account: toSummary(account) });
    });

    app.delete('/api/admin/demo-accounts/:id', (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const idx = state.accounts.findIndex((a) => a.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Demo account not found.' });
        return;
      }
      const [removed] = state.accounts.splice(idx, 1);
      revokeAllSessionsForAccount(removed.id);
      state.sessions = state.sessions.filter((s) => s.demoAccountId !== removed.id);
      addAudit({
        demoAccountId: null,
        clientEmail: removed.email,
        clientName: removed.clientName,
        action: 'account_deleted',
        actorName: admin.userName,
        details: 'Deleted demo account and terminated all sessions',
      });
      persistState();
      res.json({ ok: true });
    });
  };

  const revokeSessionByParsed = (parsed: Record<string, unknown>) => {
    if (parsed.kind !== 'demo_access') return;
    const jti = typeof parsed.jti === 'string' ? parsed.jti : '';
    const sid = typeof parsed.demoSessionId === 'string' ? parsed.demoSessionId : '';
    const accId = typeof parsed.demoAccountId === 'string' ? parsed.demoAccountId : '';
    const sess = state.sessions.find((s) => s.id === sid || (jti && s.jti === jti));
    if (sess && !sess.revokedAt) {
      sess.revokedAt = new Date().toISOString();
    }
    if (jti) deps.revokeJti(jti);
    const acc = state.accounts.find((a) => a.id === accId);
    addAudit({
      demoAccountId: acc?.id ?? null,
      clientEmail: acc?.email ?? String(parsed.email || 'unknown'),
      clientName: acc?.clientName,
      action: 'logout',
      panel: sess?.activePanelId,
      actorName: acc?.clientName ?? 'Demo User',
      details: 'Demo session logged out and invalidated',
    });
    persistState();
  };

  const exportState = (): DemoStoreState => ({
    accounts: state.accounts.map((a) => ({ ...a, allowedPanels: [...a.allowedPanels] })),
    sessions: state.sessions.map((s) => ({ ...s })),
    auditLogs: state.auditLogs.map((l) => ({ ...l })),
  });

  const hydrateState = (raw: unknown): void => {
    if (!raw || typeof raw !== 'object') return;
    const obj = raw as Partial<DemoStoreState>;
    state = {
      accounts: Array.isArray(obj.accounts) ? obj.accounts : [],
      sessions: Array.isArray(obj.sessions) ? obj.sessions : [],
      auditLogs: Array.isArray(obj.auditLogs) ? obj.auditLogs : [],
    };
  };

  return {
    registerRoutes,
    validateTokenClaims,
    requireDemoAuth,
    revokeSessionByParsed,
    computeStats,
    exportState,
    hydrateState,
    getAccountCount: () => state.accounts.length,
  };
}
