import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { getPgMetaRevision, isPgEnabled, loadOrCreatePgSecret, loadPgBundle, savePgEntries } from './server/pgStore.ts';
import { buildSeedDatabase } from './src/api/seed.ts';
import type { HmsDatabase } from './src/api/store.ts';

const DJANGO_BACKEND_URL = (process.env.DJANGO_BACKEND_URL || '').trim().replace(/\/+$/, '');
const IS_VERCEL = Boolean(process.env.VERCEL);
let TOKEN_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const DATA_DIR = IS_VERCEL ? path.resolve('/tmp', 'taqvion-data') : path.resolve(process.cwd(), '.data');
const BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
const DB_FILE = path.resolve(DATA_DIR, 'taqvion_server_db.json');
const CREDS_FILE = path.resolve(DATA_DIR, 'taqvion_server_creds.json');
const META_FILE = path.resolve(DATA_DIR, 'taqvion_server_meta.json');

const FOUNDER_EMAIL = (process.env.FOUNDER_EMAIL || 'taqvion91@gmail.com').trim().toLowerCase();
const FOUNDER_USER_ID = 'usr-founder-super';
const FOUNDER_MEMBERSHIP_ID = 'mem-founder-super';

interface ServerCredEntry {
  userId: string;
  email: string;
  salt: string;
  hash: string;
  source?: 'env' | 'setup' | 'changed' | 'sync';
  updatedAt?: string;
}

interface ServerMeta {
  revision: number;
  updatedAt: string;
  processedMutations: string[];
  tombstones?: Record<string, Record<string, string>>;
  lastBackupAt?: string | null;
  lastBackupFile?: string | null;
  lastBackupBytes?: number;
  lastBackupChecksum?: string | null;
  backupCount?: number;
}

interface AuthClaims {
  sub: string;
  email: string;
  tenantId: string;
  hospitalId: string;
  isSuperAdmin: boolean;
  jti?: string;
  exp?: number;
}

interface SseClient {
  id: string;
  res: Response;
  userId: string;
  isSuperAdmin: boolean;
  allowedTenantIds: Set<string>;
}

const MAX_ROLLING_BACKUPS = 30;
const AUTO_BACKUP_MIN_INTERVAL_MS = 20_000;
let lastAutoBackupRunMs = 0;

const sseClients = new Set<SseClient>();
const revokedTokenJtis = new Set<string>();

function ensureDataDirs(): void {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function writeFileAtomic(targetPath: string, content: string): void {
  const resolved = path.resolve(targetPath);
  if (!resolved.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Refusing write outside data directory.');
  }
  if (resolved === DB_FILE) markPgDirty('db');
  else if (resolved === CREDS_FILE) markPgDirty('creds');
  else if (resolved === META_FILE) markPgDirty('meta');

  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const tmpPath = `${resolved}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    // When PostgreSQL is enabled, it is the authoritative store — don't fail a serverless request on /tmp disk errors
    if (!isPgEnabled()) {
      throw err;
    }
  }
}

function hashPasswordScrypt(password: string, salt?: string): { salt: string; hash: string } {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, usedSalt, 64).toString('hex');
  return { salt: usedSalt, hash: derived };
}

function verifyPasswordScrypt(password: string, salt: string, storedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(storedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function signToken(payload: Record<string, unknown>): { token: string; jti: string; exp: number } {
  const jti = crypto.randomUUID();
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 12;
  const fullPayload = Buffer.from(JSON.stringify({ ...payload, jti, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(fullPayload).digest('base64url');
  return { token: `${fullPayload}.${sig}`, jti, exp };
}

function verifyToken(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (typeof parsed.jti === 'string' && revokedTokenJtis.has(parsed.jti)) return null;
    return parsed;
  } catch {
    return null;
  }
}

let serverDb: HmsDatabase;
let serverCreds: Record<string, ServerCredEntry> = {};
let serverMeta: ServerMeta = { revision: 1, updatedAt: new Date().toISOString(), processedMutations: [] };
let pgLoaded = false;
let pgLastCredsUpdatedAt: string | null = null;
const pendingPgDirty = new Set<'db' | 'creds' | 'meta'>();

function markPgDirty(key: 'db' | 'creds' | 'meta'): void {
  if (isPgEnabled()) pendingPgDirty.add(key);
}

async function flushPgWrites(): Promise<void> {
  if (!isPgEnabled() || pendingPgDirty.size === 0) return;
  const keys = [...pendingPgDirty];
  pendingPgDirty.clear();
  const entries: { key: 'db' | 'creds' | 'meta'; value: unknown }[] = [];
  for (const k of keys) {
    if (k === 'db' && serverDb) entries.push({ key: 'db', value: serverDb });
    if (k === 'creds') entries.push({ key: 'creds', value: serverCreds });
    if (k === 'meta') entries.push({ key: 'meta', value: serverMeta });
  }
  try {
    await savePgEntries(entries);
  } catch (err) {
    keys.forEach((k) => pendingPgDirty.add(k));
    throw err;
  }
}

function getStorageMode(): 'postgresql' | 'ephemeral-tmp' | 'local-disk' {
  if (isPgEnabled()) return 'postgresql';
  return IS_VERCEL ? 'ephemeral-tmp' : 'local-disk';
}

function isFounderAccount(u: { id?: string; email?: string; isSuperAdmin?: boolean } | undefined): boolean {
  if (!u) return false;
  return (
    u.id === FOUNDER_USER_ID &&
    typeof u.email === 'string' &&
    u.email.trim().toLowerCase() === FOUNDER_EMAIL &&
    Boolean(u.isSuperAdmin)
  );
}

function syncCredsFromUsers(users: HmsDatabase['users']): void {
  let changed = false;
  for (const u of users) {
    const normEmail = u.email.trim().toLowerCase();
    // Never auto-provision or overwrite the private founder account from client sync payloads
    if (u.id === FOUNDER_USER_ID || normEmail === FOUNDER_EMAIL || u.isSuperAdmin) {
      continue;
    }
    // Never keep active credentials for legacy demo super admin
    if (u.id === 'usr-super' || normEmail === 'superadmin@taqvion.ai') {
      if (serverCreds[u.id]) {
        delete serverCreds[u.id];
        changed = true;
      }
      continue;
    }
    const rawPw = typeof u.passwordDemo === 'string' ? u.passwordDemo : '';
    const hasRealIncomingPw = rawPw.length > 0 && rawPw !== '__SERVER_MANAGED__';
    if (!serverCreds[u.id] && hasRealIncomingPw) {
      const { salt, hash } = hashPasswordScrypt(rawPw);
      serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash, source: 'sync', updatedAt: new Date().toISOString() };
      changed = true;
    } else if (!serverCreds[u.id] && !hasRealIncomingPw && u.isActive && u.isDemoAccount && !u.isSuperAdmin) {
      // Only legacy hospital demo accounts fall back to default demo credentials
      const { salt, hash } = hashPasswordScrypt('demo123');
      serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash, source: 'sync', updatedAt: new Date().toISOString() };
      changed = true;
    } else if (serverCreds[u.id] && hasRealIncomingPw && serverCreds[u.id].source !== 'changed') {
      // Never overwrite an authoritative password set via change-password or admin-reset-password
      if (!verifyPasswordScrypt(rawPw, serverCreds[u.id].salt, serverCreds[u.id].hash)) {
        const { salt, hash } = hashPasswordScrypt(rawPw);
        serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash, source: 'sync', updatedAt: new Date().toISOString() };
        changed = true;
      } else if (serverCreds[u.id].email !== normEmail) {
        serverCreds[u.id].email = normEmail;
        changed = true;
      }
    } else if (serverCreds[u.id] && serverCreds[u.id].email !== normEmail) {
      serverCreds[u.id].email = normEmail;
      changed = true;
    }
  }
  if (changed) {
    writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));
  }
}

function reconcileFounderAccount(): boolean {
  const ts = new Date().toISOString();
  let dbChanged = false;
  let credsChanged = false;

  // Ensure platform super_admin role exists
  if (!serverDb.roles.some((r) => r.id === 'role-platform-super' && r.deletedAt === null)) {
    const template = buildSeedDatabase().roles.find((r) => r.id === 'role-platform-super');
    if (template) {
      serverDb.roles.push(template);
      dbChanged = true;
    }
  }

  // Demote and deactivate legacy demo super admin and any unauthorized super_admin accounts
  for (const u of serverDb.users) {
    const normEmail = u.email.trim().toLowerCase();
    const isLegacyDemoSuper = u.id === 'usr-super' || normEmail === 'superadmin@taqvion.ai';
    const isUnauthorizedSuper = u.isSuperAdmin && !(u.id === FOUNDER_USER_ID && normEmail === FOUNDER_EMAIL);
    if (isLegacyDemoSuper || isUnauthorizedSuper) {
      if (u.isSuperAdmin || u.isActive || u.isDemoAccount || u.passwordDemo !== '__SERVER_MANAGED__') {
        u.isSuperAdmin = false;
        u.isActive = false;
        u.isDemoAccount = false;
        u.passwordDemo = '__SERVER_MANAGED__';
        u.version = (u.version || 1) + 1;
        u.updatedAt = ts;
        dbChanged = true;
      }
      if (serverCreds[u.id]) {
        delete serverCreds[u.id];
        credsChanged = true;
      }
      for (const m of serverDb.memberships) {
        if (m.userId === u.id && (m.isActive || m.status !== 'revoked')) {
          m.isActive = false;
          m.status = 'revoked';
          m.revokedAt = ts;
          m.revokedReason = 'Legacy demo super admin access revoked';
          m.version = (m.version || 1) + 1;
          m.updatedAt = ts;
          dbChanged = true;
        }
      }
    }
  }

  // Ensure the single permanent founder account exists
  let founder = serverDb.users.find((u) => u.id === FOUNDER_USER_ID);
  if (!founder) {
    // Also check if an existing record already uses FOUNDER_EMAIL
    const byEmail = serverDb.users.find((u) => u.email.trim().toLowerCase() === FOUNDER_EMAIL && u.deletedAt === null);
    if (byEmail) {
      founder = byEmail;
      founder.id = FOUNDER_USER_ID;
      founder.tenantId = 'platform';
      founder.isSuperAdmin = true;
      founder.isActive = true;
      founder.isDemoAccount = false;
      founder.passwordDemo = '__SERVER_MANAGED__';
      founder.version = (founder.version || 1) + 1;
      founder.updatedAt = ts;
      dbChanged = true;
    } else {
      founder = {
        id: FOUNDER_USER_ID,
        tenantId: 'platform',
        fullName: 'TAQVION Founder',
        email: FOUNDER_EMAIL,
        username: 'taqvion.founder',
        mobile: '9900000000',
        passwordDemo: '__SERVER_MANAGED__',
        designation: 'Founder & Platform Super Admin',
        isSuperAdmin: true,
        isActive: true,
        isDemoAccount: false,
        passwordResetRequired: false,
        createdAt: ts,
        createdBy: 'system',
        updatedAt: ts,
        updatedBy: 'system',
        version: 1,
        deletedAt: null,
      };
      serverDb.users.unshift(founder);
      dbChanged = true;
    }
  } else {
    if (
      founder.email.trim().toLowerCase() !== FOUNDER_EMAIL ||
      !founder.isSuperAdmin ||
      !founder.isActive ||
      founder.isDemoAccount ||
      founder.passwordDemo !== '__SERVER_MANAGED__'
    ) {
      founder.email = FOUNDER_EMAIL;
      founder.tenantId = 'platform';
      founder.isSuperAdmin = true;
      founder.isActive = true;
      founder.isDemoAccount = false;
      founder.passwordDemo = '__SERVER_MANAGED__';
      founder.version = (founder.version || 1) + 1;
      founder.updatedAt = ts;
      dbChanged = true;
    }
  }

  // Ensure founder active platform membership exists
  let founderMem = serverDb.memberships.find((m) => m.id === FOUNDER_MEMBERSHIP_ID);
  if (!founderMem) {
    founderMem = {
      id: FOUNDER_MEMBERSHIP_ID,
      tenantId: 'platform',
      userId: FOUNDER_USER_ID,
      hospitalId: 'platform',
      branchId: 'platform',
      allowedBranchIds: ['platform'],
      roleIds: ['role-platform-super'],
      isActive: true,
      status: 'active',
      createdAt: ts,
      createdBy: 'system',
      updatedAt: ts,
      updatedBy: 'system',
      version: 1,
      deletedAt: null,
    };
    serverDb.memberships.unshift(founderMem);
    dbChanged = true;
  } else if (!founderMem.isActive || founderMem.status === 'revoked' || founderMem.userId !== FOUNDER_USER_ID || !founderMem.roleIds.includes('role-platform-super')) {
    founderMem.userId = FOUNDER_USER_ID;
    founderMem.isActive = true;
    founderMem.status = 'active';
    founderMem.roleIds = ['role-platform-super'];
    founderMem.version = (founderMem.version || 1) + 1;
    founderMem.updatedAt = ts;
    dbChanged = true;
  }

  // Hash FOUNDER_INITIAL_PASSWORD from server-only env secret if provided and not yet overridden by a manual password change
  const envFounderPassword = process.env.FOUNDER_INITIAL_PASSWORD || '';
  if (envFounderPassword.length >= 8) {
    const existingCred = serverCreds[FOUNDER_USER_ID];
    if (!existingCred || (existingCred.source === 'env' && !verifyPasswordScrypt(envFounderPassword, existingCred.salt, existingCred.hash))) {
      const { salt, hash } = hashPasswordScrypt(envFounderPassword);
      serverCreds[FOUNDER_USER_ID] = {
        userId: FOUNDER_USER_ID,
        email: FOUNDER_EMAIL,
        salt,
        hash,
        source: 'env',
        updatedAt: ts,
      };
      credsChanged = true;
      founder.passwordResetRequired = true;
      founder.updatedAt = ts;
      dbChanged = true;
    }
  }

  if (credsChanged) {
    writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));
  }
  if (dbChanged) {
    writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
  }
  return dbChanged || credsChanged;
}

function sanitizeDbForClient(db: HmsDatabase): HmsDatabase {
  // Never leak any password or secret outside the server boundary
  return {
    ...db,
    users: (db.users || []).map((u) => ({
      ...u,
      passwordDemo: '__SERVER_MANAGED__',
    })),
  };
}

function listBackupFiles(): string[] {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    return fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function createBackupSnapshot(prefix: 'auto' | 'manual' | 'pre-migration' = 'auto', force = false): {
  file: string;
  bytes: number;
  checksum: string;
  createdAt: string;
} | null {
  if (IS_VERCEL && prefix === 'auto') {
    return null;
  }
  const now = Date.now();
  if (!force && prefix === 'auto' && now - lastAutoBackupRunMs < AUTO_BACKUP_MIN_INTERVAL_MS) {
    return null;
  }
  ensureDataDirs();
  const payload = JSON.stringify({
    meta: {
      revision: serverMeta.revision,
      exportedAt: new Date().toISOString(),
      type: prefix,
    },
    db: serverDb,
  });
  const checksum = sha256Hex(payload);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `${prefix}-rev${serverMeta.revision}-${stamp}.json`;
  const target = path.resolve(BACKUP_DIR, fileName);
  writeFileAtomic(target, payload);
  const bytes = Buffer.byteLength(payload, 'utf8');
  const createdAt = new Date().toISOString();

  // Keep rolling backup count bounded
  const files = listBackupFiles();
  if (files.length > MAX_ROLLING_BACKUPS) {
    for (const stale of files.slice(MAX_ROLLING_BACKUPS)) {
      try {
        const stalePath = path.resolve(BACKUP_DIR, stale);
        if (stalePath.startsWith(BACKUP_DIR + path.sep)) {
          fs.unlinkSync(stalePath);
        }
      } catch {
        // ignore cleanup error
      }
    }
  }

  lastAutoBackupRunMs = now;
  serverMeta.lastBackupAt = createdAt;
  serverMeta.lastBackupFile = fileName;
  serverMeta.lastBackupBytes = bytes;
  serverMeta.lastBackupChecksum = checksum;
  serverMeta.backupCount = listBackupFiles().length;
  writeFileAtomic(META_FILE, JSON.stringify(serverMeta, null, 2));
  return { file: fileName, bytes, checksum, createdAt };
}

function getBackupStatusSummary() {
  const files = listBackupFiles();
  return {
    autoBackupEnabled: true,
    revision: serverMeta.revision,
    lastBackupAt: serverMeta.lastBackupAt ?? null,
    lastBackupFile: serverMeta.lastBackupFile ?? (files[0] || null),
    lastBackupBytes: serverMeta.lastBackupBytes ?? 0,
    lastBackupChecksum: serverMeta.lastBackupChecksum ?? null,
    backupCount: files.length,
    maxRollingBackups: MAX_ROLLING_BACKUPS,
    recentBackups: files.slice(0, 8).map((name) => {
      try {
        const st = fs.statSync(path.resolve(BACKUP_DIR, name));
        return { name, bytes: st.size, createdAt: st.mtime.toISOString() };
      } catch {
        return { name, bytes: 0, createdAt: '' };
      }
    }),
  };
}

function loadServerState(): void {
  ensureDataDirs();
  if (fs.existsSync(CREDS_FILE)) {
    try {
      serverCreds = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));
    } catch {
      serverCreds = {};
    }
  }
  if (fs.existsSync(META_FILE)) {
    try {
      serverMeta = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
      if (!serverMeta.tombstones) serverMeta.tombstones = {};
      if (!Array.isArray(serverMeta.processedMutations)) serverMeta.processedMutations = [];
    } catch {
      serverMeta = { revision: 1, updatedAt: new Date().toISOString(), processedMutations: [], tombstones: {} };
    }
  }
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) as HmsDatabase;
      if (parsed && parsed.schemaVersion === 11 && Array.isArray(parsed.tenants)) {
        serverDb = parsed;
        syncCredsFromUsers(serverDb.users);
        reconcileFounderAccount();
        if (listBackupFiles().length === 0) {
          createBackupSnapshot('auto', true);
        }
        return;
      }
    } catch {
      // fall back to fresh seed below
    }
  }
  serverDb = buildSeedDatabase();
  syncCredsFromUsers(serverDb.users);
  reconcileFounderAccount();
  writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
  writeFileAtomic(META_FILE, JSON.stringify(serverMeta, null, 2));
  createBackupSnapshot('auto', true);
}

async function ensurePgStateLoaded(forceCheck = true): Promise<void> {
  if (!isPgEnabled()) return;
  try {
    ensureDataDirs();
  } catch {
    // Ignore read-only/ephemeral disk errors when Postgres is authoritative
  }
  if (!process.env.JWT_SECRET) {
    TOKEN_SECRET = await loadOrCreatePgSecret('jwt_secret', TOKEN_SECRET);
  }
  if (!pgLoaded) {
    const bundle = await loadPgBundle();
    if (bundle) {
      const parsed = bundle.db as HmsDatabase;
      if (parsed && parsed.schemaVersion === 11 && Array.isArray(parsed.tenants)) {
        serverDb = parsed;
        serverCreds = (bundle.creds || {}) as Record<string, ServerCredEntry>;
        const m = (bundle.meta || {}) as Partial<ServerMeta>;
        serverMeta = {
          revision: typeof m.revision === 'number' ? m.revision : 1,
          updatedAt: typeof m.updatedAt === 'string' ? m.updatedAt : new Date().toISOString(),
          processedMutations: Array.isArray(m.processedMutations) ? m.processedMutations : [],
          tombstones: m.tombstones && typeof m.tombstones === 'object' ? m.tombstones : {},
          lastBackupAt: m.lastBackupAt ?? null,
          lastBackupFile: m.lastBackupFile ?? null,
          lastBackupBytes: m.lastBackupBytes ?? 0,
          lastBackupChecksum: m.lastBackupChecksum ?? null,
          backupCount: m.backupCount ?? 0,
        };
        const reconciled = reconcileFounderAccount();
        if (reconciled) {
          await flushPgWrites();
        }
        const info = await getPgMetaRevision();
        pgLastCredsUpdatedAt = info?.credsUpdatedAt ?? null;
        pgLoaded = true;
        return;
      }
    }
    // First-ever boot on empty PostgreSQL database: seed and save cleanly
    serverDb = buildSeedDatabase();
    serverCreds = {};
    serverMeta = { revision: 1, updatedAt: new Date().toISOString(), processedMutations: [], tombstones: {} };
    syncCredsFromUsers(serverDb.users);
    reconcileFounderAccount();
    markPgDirty('db');
    markPgDirty('creds');
    markPgDirty('meta');
    await flushPgWrites();
    const info = await getPgMetaRevision();
    pgLastCredsUpdatedAt = info?.credsUpdatedAt ?? null;
    pgLoaded = true;
    return;
  }
  if (forceCheck) {
    const info = await getPgMetaRevision();
    if (info && (info.revision > serverMeta.revision || (info.credsUpdatedAt && info.credsUpdatedAt !== pgLastCredsUpdatedAt))) {
      const bundle = await loadPgBundle();
      if (bundle) {
        const parsed = bundle.db as HmsDatabase;
        if (parsed && parsed.schemaVersion === 11 && Array.isArray(parsed.tenants)) {
          serverDb = parsed;
          serverCreds = (bundle.creds || {}) as Record<string, ServerCredEntry>;
          const m = (bundle.meta || {}) as Partial<ServerMeta>;
          serverMeta = {
            ...serverMeta,
            ...m,
            processedMutations: Array.isArray(m.processedMutations) ? m.processedMutations : [],
            tombstones: m.tombstones && typeof m.tombstones === 'object' ? m.tombstones : {},
          };
          pgLastCredsUpdatedAt = info.credsUpdatedAt ?? pgLastCredsUpdatedAt;
        }
      }
    }
  }
}

function persistServerState(
  sourceClientId?: string,
  affectedTenantIds?: Set<string> | null,
  forceBackup = false
): void {
  serverMeta.revision += 1;
  serverMeta.updatedAt = new Date().toISOString();
  writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
  writeFileAtomic(META_FILE, JSON.stringify(serverMeta, null, 2));
  createBackupSnapshot('auto', forceBackup);
  broadcastRevision(sourceClientId, affectedTenantIds);
}

function broadcastRevision(sourceClientId?: string, affectedTenantIds?: Set<string> | null): void {
  const payload = JSON.stringify({
    type: 'revision',
    revision: serverMeta.revision,
    updatedAt: serverMeta.updatedAt,
    sourceClientId: sourceClientId || null,
    lastBackupAt: serverMeta.lastBackupAt ?? null,
    backupCount: serverMeta.backupCount ?? listBackupFiles().length,
    backend: DJANGO_BACKEND_URL ? 'django-postgresql-rls-proxy' : 'express-transactional-store',
  });
  for (const client of sseClients) {
    // Only notify Super Admin or clients authorized for at least one affected tenant
    if (
      !client.isSuperAdmin &&
      affectedTenantIds &&
      affectedTenantIds.size > 0 &&
      ![...affectedTenantIds].some((tid) => client.allowedTenantIds.has(tid))
    ) {
      continue;
    }
    try {
      client.res.write(`data: ${payload}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }
}

function analyzeDb(db: HmsDatabase) {
  const collectionCounts: Record<string, number> = {};
  let totalRecords = 0;
  for (const [k, v] of Object.entries(db)) {
    if (Array.isArray(v)) {
      collectionCounts[k] = v.length;
      totalRecords += v.length;
    }
  }
  const emailCounts = new Map<string, number>();
  for (const u of db.users || []) {
    if (u.deletedAt !== null) continue;
    const norm = u.email.trim().toLowerCase();
    emailCounts.set(norm, (emailCounts.get(norm) ?? 0) + 1);
  }
  const duplicateEmails = [...emailCounts.entries()].filter(([, c]) => c > 1).map(([e]) => e);
  const tenantIds = new Set((db.tenants || []).map((t) => t.id));
  const userIds = new Set((db.users || []).map((u) => u.id));
  const orphanMemberships = (db.memberships || [])
    .filter((m) => (m.tenantId !== 'platform' && !tenantIds.has(m.tenantId)) || !userIds.has(m.userId))
    .map((m) => m.id);
  const invalidScheduleDoctorRefs = (db.doctorSchedules || [])
    .filter((s) => s.deletedAt === null && !userIds.has(s.doctorId))
    .map((s) => s.id);
  return {
    schemaVersion: db.schemaVersion,
    totalRecords,
    collectionCounts,
    duplicateEmails,
    orphanMemberships,
    invalidScheduleDoctorRefs,
  };
}

function getAllowedTenantsForClaims(claims: AuthClaims): Set<string> | null {
  if (claims.isSuperAdmin) return null; // null = unrestricted (platform operator)
  const set = new Set<string>();
  for (const m of serverDb.memberships || []) {
    if (m.userId === claims.sub && m.deletedAt === null && m.isActive && m.status !== 'revoked' && m.status !== 'inactive') {
      set.add(m.tenantId);
    }
  }
  if (claims.tenantId) set.add(claims.tenantId);
  return set;
}

function extractAuthClaims(req: Request, allowQueryToken = false): AuthClaims | null {
  const auth = String(req.headers.authorization || '');
  let token = '';
  if (auth.startsWith('Bearer ')) {
    token = auth.slice(7).trim();
  } else if (allowQueryToken && typeof req.query.token === 'string') {
    token = req.query.token.trim();
  }
  if (!token) return null;
  const parsed = verifyToken(token);
  if (!parsed || typeof parsed.sub !== 'string') return null;
  // Always re-verify active user and genuine founder super_admin status against server DB
  const liveUser = (serverDb.users || []).find((u) => u.id === parsed.sub && u.deletedAt === null);
  if (!liveUser || !liveUser.isActive) return null;
  return {
    sub: liveUser.id,
    email: liveUser.email,
    tenantId: String(parsed.tenantId || ''),
    hospitalId: String(parsed.hospitalId || ''),
    isSuperAdmin: isFounderAccount(liveUser),
    jti: typeof parsed.jti === 'string' ? parsed.jti : undefined,
    exp: typeof parsed.exp === 'number' ? parsed.exp : undefined,
  };
}

function requireAuth(req: Request, res: Response, allowQueryToken = false): AuthClaims | null {
  const claims = extractAuthClaims(req, allowQueryToken);
  if (!claims) {
    res.status(401).json({ code: 'UNAUTHORIZED', message: 'Valid session token required.' });
    return null;
  }
  return claims;
}

function appendServerAudit(
  actor: { userId: string; userName: string; actorRole: string; tenantId: string; hospitalId?: string; branchId?: string },
  action: 'create' | 'update' | 'login' | 'logout' | 'access_denied',
  resource: string,
  recordId: string,
  summary: string
): void {
  const ts = new Date().toISOString();
  serverDb.auditSequence = (serverDb.auditSequence || 0) + 1;
  serverDb.auditEvents = serverDb.auditEvents || [];
  serverDb.auditEvents.unshift({
    id: `aud-${crypto.randomBytes(6).toString('hex')}`,
    tenantId: actor.tenantId,
    hospitalId: actor.hospitalId,
    branchId: actor.branchId,
    actorId: actor.userId,
    actorName: actor.userName,
    actorRole: actor.actorRole,
    action,
    resource,
    recordId,
    summary,
    timestamp: ts,
    sequence: serverDb.auditSequence,
    createdAt: ts,
    createdBy: actor.userId,
    updatedAt: ts,
    updatedBy: actor.userId,
    version: 1,
    deletedAt: null,
  });
}

function filterDbForAllowedTenants(db: HmsDatabase, allowedTenantIds: Set<string> | null): HmsDatabase {
  const sanitized = sanitizeDbForClient(db);
  if (allowedTenantIds === null) return sanitized; // Super Admin sees all

  const branchToTenant = new Map<string, string>();
  for (const br of sanitized.branches || []) {
    if (br?.id && br?.tenantId) branchToTenant.set(br.id, br.tenantId);
  }

  const allowedUserIds = new Set<string>();
  for (const m of sanitized.memberships || []) {
    if (allowedTenantIds.has(m.tenantId) && m.userId) allowedUserIds.add(m.userId);
  }

  const filtered: Record<string, unknown> = {
    schemaVersion: sanitized.schemaVersion,
    auditSequence: sanitized.auditSequence,
  };

  for (const [key, value] of Object.entries(sanitized)) {
    if (!Array.isArray(value)) continue;
    if (key === 'tenants') {
      filtered[key] = value.filter((t) => allowedTenantIds.has((t as { id?: string }).id || ''));
    } else if (key === 'users') {
      // Only include users belonging to or holding membership in the allowed tenant(s)
      filtered[key] = value.filter((u) => {
        const usr = u as { id?: string; tenantId?: string };
        return (usr.tenantId && allowedTenantIds.has(usr.tenantId)) || (usr.id && allowedUserIds.has(usr.id));
      });
    } else if (key === 'otRooms') {
      filtered[key] = value.filter((r) => {
        const room = r as { tenantId?: string; branchId?: string };
        const tid = room.tenantId || (room.branchId ? branchToTenant.get(room.branchId) : undefined);
        return tid ? allowedTenantIds.has(tid) : false;
      });
    } else {
      filtered[key] = value.filter((row) => {
        const rec = row as { tenantId?: string; branchId?: string };
        if (typeof rec.tenantId === 'string') {
          return allowedTenantIds.has(rec.tenantId) || rec.tenantId === 'platform';
        }
        if (typeof rec.branchId === 'string') {
          const tid = branchToTenant.get(rec.branchId);
          return tid ? allowedTenantIds.has(tid) : false;
        }
        return true;
      });
    }
  }

  return filtered as unknown as HmsDatabase;
}

function recordBelongsToAllowedTenants(
  collection: string,
  row: Record<string, unknown>,
  allowedTenantIds: Set<string> | null,
  branchToTenant: Map<string, string>
): boolean {
  if (allowedTenantIds === null) return true;
  if (collection === 'tenants') {
    return typeof row.id === 'string' && allowedTenantIds.has(row.id);
  }
  if (collection === 'users') {
    // Non-super-admins can only modify users inside their allowed tenant(s), never founder/super admins
    const tidOk = typeof row.tenantId === 'string' && allowedTenantIds.has(row.tenantId);
    const notFounder =
      row.id !== FOUNDER_USER_ID &&
      row.id !== 'usr-super' &&
      !row.isSuperAdmin &&
      (typeof row.email !== 'string' || row.email.trim().toLowerCase() !== FOUNDER_EMAIL);
    return tidOk && notFounder;
  }
  if (collection === 'memberships') {
    if (row.tenantId === 'platform' || row.id === FOUNDER_MEMBERSHIP_ID) return false;
    return typeof row.tenantId === 'string' && allowedTenantIds.has(row.tenantId);
  }
  if (collection === 'roles') {
    if (row.tenantId === 'platform' || row.code === 'super_admin') return false;
    return typeof row.tenantId === 'string' && allowedTenantIds.has(row.tenantId);
  }
  if (typeof row.tenantId === 'string') {
    return allowedTenantIds.has(row.tenantId);
  }
  if (typeof row.branchId === 'string') {
    const tid = branchToTenant.get(row.branchId);
    return Boolean(tid && allowedTenantIds.has(tid));
  }
  return false;
}

function recordTime(row: { updatedAt?: string; createdAt?: string; timestamp?: string }): number {
  const s = row.updatedAt || row.timestamp || row.createdAt || '';
  const t = Date.parse(s);
  return Number.isNaN(t) ? 0 : t;
}

function mergeArrayById<T extends { id?: string; version?: number; updatedAt?: string; deletedAt?: string | null }>(
  existing: T[],
  incoming: T[],
  tombstoneIds?: Record<string, string>,
  canOverwrite?: (row: T) => boolean
): { merged: T[]; importedCount: number; conflictsResolved: number } {
  const map = new Map<string, T>();
  for (const row of existing) {
    if (!row?.id) continue;
    if (tombstoneIds && tombstoneIds[row.id]) continue;
    map.set(row.id, row);
  }
  let importedCount = 0;
  let conflictsResolved = 0;
  for (const row of incoming) {
    if (!row?.id) continue;
    if (tombstoneIds && tombstoneIds[row.id]) continue;
    if (canOverwrite && !canOverwrite(row)) continue;

    const prev = map.get(row.id);
    if (!prev) {
      map.set(row.id, row);
      importedCount += 1;
      continue;
    }

    const prevVer = prev.version ?? 0;
    const nextVer = row.version ?? 0;
    const prevTime = recordTime(prev as { updatedAt?: string; createdAt?: string; timestamp?: string });
    const nextTime = recordTime(row as { updatedAt?: string; createdAt?: string; timestamp?: string });

    // Soft-delete always wins if newer or equal version
    if (row.deletedAt && !prev.deletedAt && nextVer >= prevVer) {
      map.set(row.id, row);
      importedCount += 1;
      continue;
    }
    if (prev.deletedAt && !row.deletedAt && prevVer >= nextVer) {
      continue;
    }

    if (nextVer > prevVer) {
      map.set(row.id, row);
      importedCount += 1;
    } else if (nextVer === prevVer) {
      if (nextTime > prevTime) {
        map.set(row.id, row);
        importedCount += 1;
      } else if (JSON.stringify(row) !== JSON.stringify(prev)) {
        // Deterministic conflict resolution: keep newer timestamp; count resolved conflict
        conflictsResolved += 1;
      }
    } else if (nextVer < prevVer && nextTime > prevTime) {
      conflictsResolved += 1;
    }
  }
  return { merged: [...map.values()], importedCount, conflictsResolved };
}

function mergeTombstones(
  incomingTombstones: Record<string, Record<string, string>> | undefined
): void {
  if (!incomingTombstones || typeof incomingTombstones !== 'object') return;
  if (!serverMeta.tombstones) serverMeta.tombstones = {};
  for (const [collection, idMap] of Object.entries(incomingTombstones)) {
    if (!idMap || typeof idMap !== 'object') continue;
    if (!serverMeta.tombstones[collection]) serverMeta.tombstones[collection] = {};
    for (const [id, deletedAt] of Object.entries(idMap)) {
      if (typeof id === 'string' && typeof deletedAt === 'string') {
        serverMeta.tombstones[collection][id] = deletedAt;
      }
    }
    // Bound tombstone map size per collection to last 500 entries
    const entries = Object.entries(serverMeta.tombstones[collection]);
    if (entries.length > 500) {
      serverMeta.tombstones[collection] = Object.fromEntries(entries.slice(-500));
    }
  }
}

function isAdminClaims(claims: AuthClaims): boolean {
  if (claims.isSuperAdmin) return true;
  const mems = (serverDb.memberships || []).filter(
    (m) => m.userId === claims.sub && m.deletedAt === null && m.isActive && m.status !== 'revoked'
  );
  for (const m of mems) {
    for (const rid of m.roleIds || []) {
      const role = (serverDb.roles || []).find((r) => r.id === rid && r.deletedAt === null);
      if (role && (role.code === 'hospital_admin' || role.code === 'hospital_owner' || role.code === 'super_admin')) {
        return true;
      }
    }
  }
  return false;
}

export async function createApiApp(): Promise<express.Express> {
  if (isPgEnabled()) {
    await ensurePgStateLoaded(false);
  } else {
    loadServerState();
  }
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '25mb' }));

  // Basic security headers for every response
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Keep serverless instances synchronized with PostgreSQL and flush pending writes before response ends
  if (isPgEnabled() && !DJANGO_BACKEND_URL) {
    app.use('/api/v1', async (req: Request, res: Response, next) => {
      try {
        if (req.path !== '/sync/events') {
          await ensurePgStateLoaded(true);
        }
        const origJson = res.json.bind(res);
        res.json = ((body: unknown) => {
          if (pendingPgDirty.size === 0) {
            return origJson(body);
          }
          flushPgWrites()
            .then(async () => {
              const info = await getPgMetaRevision().catch(() => null);
              if (info?.credsUpdatedAt) pgLastCredsUpdatedAt = info.credsUpdatedAt;
              origJson(body);
            })
            .catch((err) => {
              console.error('[taqvion] pg flush error:', err);
              if (!res.headersSent) {
                res.status(500);
                origJson({ code: 'STORAGE_ERROR', message: 'Failed to persist changes to database.' });
              }
            });
          return res;
        }) as typeof res.json;
        next();
      } catch (err) {
        console.error('[taqvion] pg sync error:', err);
        res.status(503).json({ code: 'DATABASE_UNAVAILABLE', message: 'Database temporarily unavailable. Please try again.' });
      }
    });
  }

  // Transparent proxy when DJANGO_BACKEND_URL is configured (PostgreSQL RLS production mode)
  if (DJANGO_BACKEND_URL) {
    app.use('/api/v1', async (req: Request, res: Response) => {
      try {
        const target = `${DJANGO_BACKEND_URL}/api/v1${req.url}`;
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (typeof req.headers.authorization === 'string') {
          headers.authorization = req.headers.authorization;
        }
        const upstream = await fetch(target, {
          method: req.method,
          headers,
          body: req.method !== 'GET' && req.method !== 'HEAD' ? JSON.stringify(req.body) : undefined,
        });
        const text = await upstream.text();
        res.status(upstream.status).type(upstream.headers.get('content-type') || 'application/json').send(text);
      } catch (err) {
        res.status(502).json({
          code: 'BACKEND_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Django backend unreachable.',
        });
      }
    });
  } else {
    app.get('/api/v1/health', (_req, res) => {
      const backup = getBackupStatusSummary();
      res.json({
        status: 'ok',
        backend: isPgEnabled() ? 'vercel-postgresql-store' : 'express-transactional-store',
        storageMode: getStorageMode(),
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        connectedClients: sseClients.size,
      });
    });

    app.get('/api/v1/sync/revision', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const backup = getBackupStatusSummary();
      res.json({
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        lastBackupChecksum: backup.lastBackupChecksum,
        backend: 'express-transactional-store',
      });
    });

    app.get('/api/v1/sync/events', (req, res) => {
      const claims = requireAuth(req, res, true);
      if (!claims) return;
      const allowed = getAllowedTenantsForClaims(claims);

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const client: SseClient = {
        id: crypto.randomUUID(),
        res,
        userId: claims.sub,
        isSuperAdmin: claims.isSuperAdmin,
        allowedTenantIds: allowed ?? new Set<string>(),
      };
      sseClients.add(client);
      res.write(
        `data: ${JSON.stringify({
          type: 'connected',
          revision: serverMeta.revision,
          updatedAt: serverMeta.updatedAt,
          lastBackupAt: serverMeta.lastBackupAt ?? null,
          backupCount: serverMeta.backupCount ?? listBackupFiles().length,
          backend: 'express-transactional-store',
        })}\n\n`
      );

      if (IS_VERCEL) {
        res.end();
        sseClients.delete(client);
        return;
      }
      const keepAlive = setInterval(() => {
        try {
          res.write(': keepalive\n\n');
        } catch {
          clearInterval(keepAlive);
          sseClients.delete(client);
        }
      }, 20000);

      req.on('close', () => {
        clearInterval(keepAlive);
        sseClients.delete(client);
      });
    });

    app.get('/api/v1/auth/founder-status', (_req, res) => {
      const envSet = Boolean((process.env.FOUNDER_INITIAL_PASSWORD || '').length >= 8);
      const hasCred = Boolean(serverCreds[FOUNDER_USER_ID]);
      res.json({
        needsSetup: !envSet && !hasCred,
        founderEmail: FOUNDER_EMAIL,
        storageMode: getStorageMode(),
      });
    });

    app.post('/api/v1/auth/founder-setup', (req, res) => {
      const envSet = Boolean((process.env.FOUNDER_INITIAL_PASSWORD || '').length >= 8);
      if (envSet || serverCreds[FOUNDER_USER_ID]) {
        res.status(409).json({
          code: 'ALREADY_CONFIGURED',
          message: 'Founder account is already configured. Please sign in normally.',
        });
        return;
      }
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (email !== FOUNDER_EMAIL) {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'Only the authorized TAQVION founder email can complete initial setup.',
        });
        return;
      }
      if (password.length < 10) {
        res.status(400).json({
          code: 'WEAK_PASSWORD',
          message: 'Founder password must be at least 10 characters.',
        });
        return;
      }

      reconcileFounderAccount();
      const founder = serverDb.users.find((u) => u.id === FOUNDER_USER_ID);
      const mem = serverDb.memberships.find((m) => m.id === FOUNDER_MEMBERSHIP_ID && m.deletedAt === null);
      const role = serverDb.roles.find((r) => r.id === 'role-platform-super' && r.deletedAt === null);
      if (!founder || !mem || !role) {
        res.status(500).json({ code: 'FOUNDER_MISSING', message: 'Founder account initialization failed.' });
        return;
      }

      const ts = new Date().toISOString();
      const { salt, hash } = hashPasswordScrypt(password);
      serverCreds[FOUNDER_USER_ID] = {
        userId: FOUNDER_USER_ID,
        email: FOUNDER_EMAIL,
        salt,
        hash,
        source: 'setup',
        updatedAt: ts,
      };
      writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));

      founder.passwordResetRequired = false;
      founder.lastPasswordResetAt = ts;
      founder.updatedAt = ts;
      founder.version = (founder.version || 1) + 1;
      appendServerAudit(
        { userId: founder.id, userName: founder.fullName, actorRole: role.name, tenantId: 'platform', hospitalId: 'platform', branchId: 'platform' },
        'update',
        'auth',
        founder.id,
        'Completed one-time private founder password setup'
      );
      persistServerState(undefined, null, true);

      const { token, exp } = signToken({
        sub: founder.id,
        email: founder.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        isSuperAdmin: true,
      });

      res.status(201).json({
        accessToken: token,
        expiresAt: new Date(exp * 1000).toISOString(),
        session: {
          userId: founder.id,
          userName: founder.fullName,
          userEmail: founder.email,
          tenantId: mem.tenantId,
          hospitalId: mem.hospitalId,
          branchId: mem.branchId,
          allowedBranchIds: [...mem.allowedBranchIds],
          activeRoleId: role.id,
          activeRoleCode: role.code,
          activeRoleName: role.name,
          availableRoleIds: [...mem.roleIds],
          permissions: [...role.permissions],
          isSuperAdmin: true,
          loginAt: ts,
          sessionToken: token,
          availableHospitals: [
            {
              membershipId: mem.id,
              tenantId: mem.tenantId,
              tenantName: 'TAQVION Platform',
              hospitalId: mem.hospitalId,
              hospitalName: 'Platform Console',
              branchId: mem.branchId,
              roleIds: [...mem.roleIds],
            },
          ],
          passwordResetRequired: false,
        },
      });
    });

    app.post('/api/v1/auth/login', (req, res) => {
      const identifier = String(req.body?.email || req.body?.identifier || req.body?.username || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const preferredTenantId = String(req.body?.tenantId || '').trim() || undefined;

      if (!identifier || !password) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Email/username and password are required.' });
        return;
      }

      // Explicitly block legacy demo super admin
      if (identifier === 'superadmin@taqvion.ai') {
        res.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
        return;
      }

      const candidates = serverDb.users
        .filter(
          (u) =>
            u.deletedAt === null &&
            (u.email.trim().toLowerCase() === identifier ||
              (u.username ? u.username.trim().toLowerCase() === identifier : false))
        )
        .sort((a, b) => {
          // Always prioritize the permanent founder record for FOUNDER_EMAIL
          if (a.id === FOUNDER_USER_ID) return -1;
          if (b.id === FOUNDER_USER_ID) return 1;
          // Prefer records with an authoritative changed credential
          const aChanged = serverCreds[a.id]?.source === 'changed' ? 1 : 0;
          const bChanged = serverCreds[b.id]?.source === 'changed' ? 1 : 0;
          if (aChanged !== bChanged) return bChanged - aChanged;
          // Prefer newer updated accounts
          return (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0);
        });

      if (candidates.length === 0) {
        res.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email/username or password.' });
        return;
      }

      // If identifier is FOUNDER_EMAIL, only accept the real founder account (never a stale duplicate)
      const scannable =
        identifier === FOUNDER_EMAIL
          ? candidates.filter((u) => u.id === FOUNDER_USER_ID)
          : candidates;

      const matchedUsers = scannable.filter((u) => {
        const cred = serverCreds[u.id];
        return cred ? verifyPasswordScrypt(password, cred.salt, cred.hash) : false;
      });

      const user = matchedUsers.find((u) => u.isActive) ?? matchedUsers[0];
      if (!user) {
        res.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email/username or password.' });
        return;
      }
      if (!user.isActive) {
        res.status(403).json({ code: 'ACCOUNT_INACTIVE', message: 'This user account is deactivated.' });
        return;
      }

      const verifiedSuperAdmin = isFounderAccount(user);
      const allMemberships = serverDb.memberships.filter(
        (m) => m.userId === user.id && m.deletedAt === null
      );
      const usableMems = allMemberships.filter((m) => {
        if (!m.isActive || m.status === 'inactive' || m.status === 'revoked') return false;
        if (!Array.isArray(m.roleIds) || m.roleIds.length === 0) return false;
        if (verifiedSuperAdmin) return true;
        if (m.tenantId === 'platform') return false;
        const tenant = serverDb.tenants.find((t) => t.id === m.tenantId && t.deletedAt === null);
        return Boolean(tenant && tenant.subscriptionStatus !== 'suspended');
      });

      if (usableMems.length === 0) {
        if (allMemberships.length > 0 && allMemberships.every((m) => m.status === 'revoked')) {
          res.status(403).json({
            code: 'MEMBERSHIP_REVOKED',
            message: 'Your hospital access has been revoked. Contact the hospital administrator.',
          });
          return;
        }
        if (!verifiedSuperAdmin && allMemberships.some((m) => m.isActive && m.status !== 'revoked')) {
          res.status(403).json({
            code: 'TENANT_SUSPENDED',
            message: 'Tenant subscription is suspended. Contact TAQVION Platform Admin.',
          });
          return;
        }
        res.status(403).json({
          code: 'NO_ACTIVE_MEMBERSHIP',
          message: 'No active branch or role membership assigned to this user.',
        });
        return;
      }

      const mem =
        (preferredTenantId ? usableMems.find((m) => m.tenantId === preferredTenantId) : undefined) ??
        usableMems[0];

      const activeRole = serverDb.roles.find(
        (r) => r.id === mem.roleIds[0] && r.deletedAt === null
      );
      if (!activeRole) {
        res.status(403).json({ code: 'ROLE_MISSING', message: 'Assigned role definition is missing.' });
        return;
      }
      if (activeRole.code === 'super_admin' && !verifiedSuperAdmin) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Platform Super Admin access is restricted.' });
        return;
      }

      const { token, exp } = signToken({
        sub: user.id,
        email: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        isSuperAdmin: verifiedSuperAdmin,
      });

      appendServerAudit(
        { userId: user.id, userName: user.fullName, actorRole: activeRole.name, tenantId: mem.tenantId, hospitalId: mem.hospitalId, branchId: mem.branchId },
        'login',
        'session',
        user.id,
        `Authenticated sign-in for ${user.email}`
      );
      writeFileAtomic(DB_FILE, JSON.stringify(serverDb));

      const availableHospitals = usableMems.map((m) => {
        const tenant = serverDb.tenants.find((t) => t.id === m.tenantId);
        const hospital = serverDb.hospitals.find((h) => h.id === m.hospitalId);
        return {
          membershipId: m.id,
          tenantId: m.tenantId,
          tenantName: m.tenantId === 'platform' ? 'TAQVION Platform' : tenant?.name ?? m.tenantId,
          hospitalId: m.hospitalId,
          hospitalName: m.hospitalId === 'platform' ? 'Platform Console' : hospital?.name ?? m.hospitalId,
          branchId: m.branchId,
          roleIds: [...m.roleIds],
        };
      });

      const session = {
        userId: user.id,
        userName: user.fullName,
        userEmail: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        branchId: mem.branchId,
        allowedBranchIds: [...mem.allowedBranchIds],
        activeRoleId: activeRole.id,
        activeRoleCode: activeRole.code,
        activeRoleName: activeRole.name,
        availableRoleIds: [...mem.roleIds],
        permissions: [...activeRole.permissions],
        isSuperAdmin: verifiedSuperAdmin,
        loginAt: new Date().toISOString(),
        sessionToken: token,
        availableHospitals,
        passwordResetRequired: Boolean(user.passwordResetRequired),
      };

      res.json({
        accessToken: token,
        expiresAt: new Date(exp * 1000).toISOString(),
        userId: user.id,
        tenantId: mem.tenantId,
        session,
      });
    });

    const isAllowedHospitalDemoUser = (u: HmsDatabase['users'][number]): boolean => {
      if (u.deletedAt !== null || !u.isActive || !u.isDemoAccount) return false;
      if (u.isSuperAdmin || isFounderAccount(u)) return false;
      const normEmail = u.email.trim().toLowerCase();
      if (normEmail === FOUNDER_EMAIL || normEmail === 'superadmin@taqvion.ai') return false;
      if (u.tenantId === 'platform') return false;
      return true;
    };

    const getUsableHospitalMemberships = (userId: string) =>
      serverDb.memberships.filter((m) => {
        if (m.userId !== userId || m.deletedAt !== null) return false;
        if (!m.isActive || m.status === 'inactive' || m.status === 'revoked') return false;
        if (!Array.isArray(m.roleIds) || m.roleIds.length === 0) return false;
        if (m.tenantId === 'platform') return false;
        const tenant = serverDb.tenants.find((t) => t.id === m.tenantId && t.deletedAt === null);
        return Boolean(tenant && tenant.subscriptionStatus !== 'suspended');
      });

    app.get('/api/v1/auth/demo-accounts', (_req, res) => {
      const accounts = serverDb.users
        .filter((u) => isAllowedHospitalDemoUser(u))
        .map((u) => {
          const usableMems = getUsableHospitalMemberships(u.id);
          const mem = usableMems[0];
          if (!mem) return null;
          const roles = mem.roleIds
            .map((rid) => serverDb.roles.find((r) => r.id === rid && r.deletedAt === null))
            .filter((r): r is NonNullable<typeof r> => Boolean(r));
          if (roles.some((r) => r.code === 'super_admin')) return null;
          const tenant = serverDb.tenants.find((t) => t.id === mem.tenantId);
          return {
            userId: u.id,
            fullName: u.fullName,
            email: u.email,
            roleLabel: roles.map((r) => r.name).join(' / ') || u.designation,
            tenantName: tenant?.name ?? mem.tenantId,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      res.json({
        accounts,
        founderLocked: true,
        founderEmail: FOUNDER_EMAIL,
      });
    });

    app.post('/api/v1/auth/demo-login', (req, res) => {
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!email) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Demo account email is required.' });
        return;
      }

      if (email === FOUNDER_EMAIL || email === 'superadmin@taqvion.ai') {
        res.status(403).json({
          code: 'FOUNDER_LOCKED',
          message: 'Platform Super Admin is locked. Sign in with your founder email and password.',
        });
        return;
      }

      const user = serverDb.users.find(
        (u) => u.deletedAt === null && u.email.trim().toLowerCase() === email
      );
      if (!user || !isAllowedHospitalDemoUser(user)) {
        res.status(403).json({
          code: 'DEMO_ACCESS_DENIED',
          message: 'This account is not available for demo sign-in. Please use email and password.',
        });
        return;
      }

      const usableMems = getUsableHospitalMemberships(user.id);
      if (usableMems.length === 0) {
        res.status(403).json({
          code: 'NO_ACTIVE_MEMBERSHIP',
          message: 'No active hospital membership found for this demo account.',
        });
        return;
      }

      const mem = usableMems[0];
      const activeRole = serverDb.roles.find(
        (r) => r.id === mem.roleIds[0] && r.deletedAt === null
      );
      if (!activeRole || activeRole.code === 'super_admin') {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'Demo sign-in is restricted to hospital roles only.',
        });
        return;
      }

      const { token, exp } = signToken({
        sub: user.id,
        email: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        isSuperAdmin: false,
      });

      appendServerAudit(
        {
          userId: user.id,
          userName: user.fullName,
          actorRole: activeRole.name,
          tenantId: mem.tenantId,
          hospitalId: mem.hospitalId,
          branchId: mem.branchId,
        },
        'login',
        'session',
        user.id,
        `Demo panel sign-in for ${user.email}`
      );
      writeFileAtomic(DB_FILE, JSON.stringify(serverDb));

      const availableHospitals = usableMems.map((m) => {
        const tenant = serverDb.tenants.find((t) => t.id === m.tenantId);
        const hospital = serverDb.hospitals.find((h) => h.id === m.hospitalId);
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

      const session = {
        userId: user.id,
        userName: user.fullName,
        userEmail: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        branchId: mem.branchId,
        allowedBranchIds: [...mem.allowedBranchIds],
        activeRoleId: activeRole.id,
        activeRoleCode: activeRole.code,
        activeRoleName: activeRole.name,
        availableRoleIds: [...mem.roleIds],
        permissions: [...activeRole.permissions],
        isSuperAdmin: false,
        loginAt: new Date().toISOString(),
        sessionToken: token,
        availableHospitals,
        passwordResetRequired: false,
      };

      res.json({
        accessToken: token,
        expiresAt: new Date(exp * 1000).toISOString(),
        userId: user.id,
        tenantId: mem.tenantId,
        session,
      });
    });

    app.post('/api/v1/auth/change-password', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const currentPassword = String(req.body?.currentPassword || '');
      const newPassword = String(req.body?.newPassword || '');
      if (newPassword.length < 8) {
        res.status(400).json({ code: 'WEAK_PASSWORD', message: 'New password must be at least 8 characters.' });
        return;
      }

      const user = serverDb.users.find((u) => u.id === claims.sub && u.deletedAt === null);
      const cred = serverCreds[claims.sub];
      if (!user || !cred) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Account not found.' });
        return;
      }

      if (!user.passwordResetRequired) {
        if (!currentPassword || !verifyPasswordScrypt(currentPassword, cred.salt, cred.hash)) {
          res.status(401).json({ code: 'INVALID_PASSWORD', message: 'Current password is incorrect.' });
          return;
        }
      }

      const ts = new Date().toISOString();
      const { salt, hash } = hashPasswordScrypt(newPassword);
      serverCreds[user.id] = {
        userId: user.id,
        email: user.email.trim().toLowerCase(),
        salt,
        hash,
        source: 'changed',
        updatedAt: ts,
      };
      writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));

      user.passwordDemo = '__SERVER_MANAGED__';
      user.passwordResetRequired = false;
      user.lastPasswordResetAt = ts;
      user.updatedAt = ts;
      user.version = (user.version || 1) + 1;
      appendServerAudit(
        { userId: user.id, userName: user.fullName, actorRole: claims.isSuperAdmin ? 'Platform Super Admin' : 'User', tenantId: claims.tenantId, hospitalId: claims.hospitalId },
        'update',
        'auth',
        user.id,
        'User changed account password'
      );
      persistServerState(undefined, claims.isSuperAdmin ? null : new Set([claims.tenantId]), true);
      res.json({ ok: true, changedAt: ts });
    });

    app.post('/api/v1/auth/admin-reset-password', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Administrator privilege required.' });
        return;
      }
      const targetUserId = String(req.body?.userId || '').trim();
      const targetEmail = String(req.body?.email || '').trim().toLowerCase();
      const newPassword = String(req.body?.newPassword || '');
      const requireChangeOnNextLogin = req.body?.requireChangeOnNextLogin !== false;
      if ((!targetUserId && !targetEmail) || newPassword.length < 8) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Target user and password (min 8 chars) required.' });
        return;
      }
      let target = targetUserId
        ? serverDb.users.find((u) => u.id === targetUserId && u.deletedAt === null)
        : undefined;
      if (!target && targetEmail) {
        target =
          serverDb.users.find(
            (u) =>
              u.deletedAt === null &&
              u.id !== FOUNDER_USER_ID &&
              !u.isSuperAdmin &&
              u.email.trim().toLowerCase() === targetEmail
          ) ??
          serverDb.users.find(
            (u) => u.deletedAt === null && u.email.trim().toLowerCase() === targetEmail
          );
      }
      if (!target) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'User not found.' });
        return;
      }
      if (target.id === FOUNDER_USER_ID && !claims.isSuperAdmin) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Cannot reset Platform Super Admin password.' });
        return;
      }
      if (!claims.isSuperAdmin) {
        if (target.isSuperAdmin || target.id === FOUNDER_USER_ID) {
          res.status(403).json({ code: 'FORBIDDEN', message: 'Cannot reset Platform Super Admin password.' });
          return;
        }
        const allowed = getAllowedTenantsForClaims(claims) || new Set<string>();
        const sameTenant = serverDb.memberships.some(
          (m) => m.userId === target!.id && allowed.has(m.tenantId) && m.deletedAt === null
        );
        if (!sameTenant && !allowed.has(target.tenantId)) {
          res.status(403).json({ code: 'FORBIDDEN', message: 'Cross-tenant password reset blocked.' });
          return;
        }
      }

      const ts = new Date().toISOString();
      const { salt, hash } = hashPasswordScrypt(newPassword);
      serverCreds[target.id] = {
        userId: target.id,
        email: target.email.trim().toLowerCase(),
        salt,
        hash,
        source: 'changed',
        updatedAt: ts,
      };
      writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));

      target.passwordDemo = '__SERVER_MANAGED__';
      target.passwordResetRequired = requireChangeOnNextLogin;
      target.lastPasswordResetAt = ts;
      target.updatedAt = ts;
      target.version = (target.version || 1) + 1;
      appendServerAudit(
        { userId: claims.sub, userName: claims.email, actorRole: claims.isSuperAdmin ? 'Platform Super Admin' : 'Hospital Admin', tenantId: claims.tenantId, hospitalId: claims.hospitalId },
        'update',
        'users',
        target.id,
        `Reset password for ${target.email}`
      );
      persistServerState(undefined, claims.isSuperAdmin ? null : new Set([claims.tenantId]), true);
      res.json({ ok: true, userId: target.id, resetAt: ts });
    });

    app.post('/api/v1/auth/logout', (req, res) => {
      const auth = String(req.headers.authorization || '');
      if (auth.startsWith('Bearer ')) {
        const claims = verifyToken(auth.slice(7).trim());
        if (claims && typeof claims.jti === 'string') {
          revokedTokenJtis.add(claims.jti);
        }
      }
      res.json({ ok: true });
    });

    app.get('/api/v1/state/snapshot', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const allowed = getAllowedTenantsForClaims(claims);
      const backup = getBackupStatusSummary();
      res.json({
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        backend: 'express-transactional-store',
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        lastBackupChecksum: backup.lastBackupChecksum,
        db: filterDbForAllowedTenants(serverDb, allowed),
      });
    });

    app.post('/api/v1/state/sync', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const allowed = getAllowedTenantsForClaims(claims);

      const mutationId = String(req.body?.clientMutationId || '').trim();
      const sourceClientId = String(req.body?.clientId || req.headers['x-client-id'] || '').trim();
      const incoming = req.body?.db as HmsDatabase | undefined;
      const incomingTombstones = req.body?.tombstones as Record<string, Record<string, string>> | undefined;

      if (!incoming || incoming.schemaVersion !== 11 || !Array.isArray(incoming.tenants)) {
        res.status(400).json({ code: 'INVALID_PAYLOAD', message: 'Expected valid HmsDatabase v11 payload.' });
        return;
      }

      if (mutationId && serverMeta.processedMutations.includes(mutationId)) {
        const backup = getBackupStatusSummary();
        res.json({
          revision: serverMeta.revision,
          updatedAt: serverMeta.updatedAt,
          deduplicated: true,
          conflictsResolved: 0,
          lastBackupAt: backup.lastBackupAt,
          backupCount: backup.backupCount,
          lastBackupChecksum: backup.lastBackupChecksum,
          db: filterDbForAllowedTenants(serverDb, allowed),
        });
        return;
      }

      // Build branch -> tenant lookup across both existing and incoming records
      const branchToTenant = new Map<string, string>();
      for (const br of [...(serverDb.branches || []), ...(incoming.branches || [])]) {
        if (br?.id && br?.tenantId) branchToTenant.set(br.id, br.tenantId);
      }

      // Only accept tombstones for records actually owned by caller's allowed tenant(s)
      const scopedTombstones: Record<string, Record<string, string>> = {};
      if (incomingTombstones && typeof incomingTombstones === 'object') {
        for (const [col, idMap] of Object.entries(incomingTombstones)) {
          if (!idMap || typeof idMap !== 'object') continue;
          const currentCol = Array.isArray((serverDb as unknown as Record<string, unknown>)[col])
            ? ((serverDb as unknown as Record<string, unknown>)[col] as Record<string, unknown>[])
            : [];
          for (const [id, deletedAt] of Object.entries(idMap)) {
            if (typeof id !== 'string' || typeof deletedAt !== 'string') continue;
            const existingRow = currentCol.find((r) => r?.id === id);
            if (!existingRow || recordBelongsToAllowedTenants(col, existingRow, allowed, branchToTenant)) {
              if (!scopedTombstones[col]) scopedTombstones[col] = {};
              scopedTombstones[col][id] = deletedAt;
            }
          }
        }
      }
      mergeTombstones(scopedTombstones);

      // Record-level merge with LWW conflict resolution + tenant isolation
      const existingUsersById = new Map((serverDb.users || []).map((u) => [u.id, u]));
      const nextDb: Record<string, unknown> = {
        ...serverDb,
        schemaVersion: 11,
        auditSequence: Math.max(serverDb.auditSequence || 0, incoming.auditSequence || 0),
      };

      let totalMerged = 0;
      let totalConflictsResolved = 0;
      let credsOrUsersChanged = false;
      const affectedTenants = new Set<string>();

      for (const [key, value] of Object.entries(incoming)) {
        if (!Array.isArray(value)) continue;
        const currentArr = Array.isArray((serverDb as unknown as Record<string, unknown>)[key])
          ? ((serverDb as unknown as Record<string, unknown>)[key] as ({ id?: string; version?: number; updatedAt?: string; deletedAt?: string | null; tenantId?: string; branchId?: string })[])
          : [];
        const incomingArr =
          key === 'users'
            ? (value as HmsDatabase['users']).map((u) => {
                const prev = u?.id ? existingUsersById.get(u.id) : undefined;
                // Protect founder and block client-driven privilege escalation to super_admin
                const safeSuper = u.id === FOUNDER_USER_ID && u.email.trim().toLowerCase() === FOUNDER_EMAIL
                  ? true
                  : false;
                const sanitizedIncoming = {
                  ...u,
                  isSuperAdmin: safeSuper,
                };
                if (u.id === FOUNDER_USER_ID && prev) {
                  return prev;
                }
                if (u.passwordDemo === '__SERVER_MANAGED__' && prev && prev.passwordDemo !== '__SERVER_MANAGED__') {
                  return { ...sanitizedIncoming, passwordDemo: prev.passwordDemo };
                }
                if (!prev || prev.passwordDemo !== u.passwordDemo || prev.email !== u.email) {
                  credsOrUsersChanged = true;
                }
                return sanitizedIncoming;
              })
            : (value as ({ id?: string; version?: number; updatedAt?: string; deletedAt?: string | null; tenantId?: string; branchId?: string })[]);

        const { merged, importedCount, conflictsResolved } = mergeArrayById(
          currentArr,
          incomingArr,
          serverMeta.tombstones?.[key],
          (row) => {
            const ok = recordBelongsToAllowedTenants(key, row as unknown as Record<string, unknown>, allowed, branchToTenant);
            if (ok) {
              const tid =
                key === 'tenants'
                  ? (row.id || '')
                  : row.tenantId || (row.branchId ? branchToTenant.get(row.branchId) || '' : '');
              if (tid) affectedTenants.add(tid);
            }
            return ok;
          }
        );

        nextDb[key] = merged;
        totalMerged += importedCount;
        totalConflictsResolved += conflictsResolved;
      }

      // Also honor tombstones on collections that may have been omitted in incoming
      for (const [col, idMap] of Object.entries(serverMeta.tombstones || {})) {
        const arr = nextDb[col];
        if (Array.isArray(arr) && idMap) {
          const before = arr.length;
          nextDb[col] = arr.filter((r) => !(r && typeof (r as { id?: string }).id === 'string' && idMap[(r as { id: string }).id]));
          if ((nextDb[col] as unknown[]).length !== before) {
            totalMerged += before - (nextDb[col] as unknown[]).length;
          }
        }
      }

      serverDb = nextDb as unknown as HmsDatabase;
      syncCredsFromUsers(serverDb.users || []);
      if (mutationId) {
        serverMeta.processedMutations = [...serverMeta.processedMutations.slice(-500), mutationId];
      }

      if (totalMerged > 0 || Object.keys(scopedTombstones).length > 0 || totalConflictsResolved > 0) {
        persistServerState(sourceClientId, allowed === null ? null : affectedTenants, credsOrUsersChanged);
      }

      const backup = getBackupStatusSummary();
      res.json({
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        deduplicated: false,
        mergedCount: totalMerged,
        conflictsResolved: totalConflictsResolved,
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        lastBackupChecksum: backup.lastBackupChecksum,
        db: filterDbForAllowedTenants(serverDb, allowed),
      });
    });

    app.get('/api/v1/backups/status', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const summary = getBackupStatusSummary();
      if (!claims.isSuperAdmin) {
        // Hide raw platform snapshot filenames from tenant-level users
        res.json({
          ...summary,
          lastBackupFile: null,
          recentBackups: [],
        });
        return;
      }
      res.json(summary);
    });

    app.post('/api/v1/backups/run', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin, Owner, or Super Admin can run backups.' });
        return;
      }
      const created = createBackupSnapshot('manual', true);
      res.json({
        ok: true,
        backup: created,
        status: getBackupStatusSummary(),
      });
    });

    app.post('/api/v1/backups/verify', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin, Owner, or Super Admin can verify backups.' });
        return;
      }
      const summary = getBackupStatusSummary();
      if (!summary.lastBackupFile) {
        res.status(404).json({ ok: false, message: 'No backup file found yet.' });
        return;
      }
      const target = path.resolve(BACKUP_DIR, path.basename(summary.lastBackupFile));
      if (!target.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(target)) {
        res.status(404).json({ ok: false, message: 'Latest backup file is missing from disk.' });
        return;
      }
      const raw = fs.readFileSync(target, 'utf8');
      const actualChecksum = sha256Hex(raw);
      const parsed = JSON.parse(raw) as { meta?: { revision?: number }; db?: HmsDatabase };
      const valid = Boolean(parsed?.db?.schemaVersion === 11 && Array.isArray(parsed.db.tenants));
      const checksumMatch = !summary.lastBackupChecksum || actualChecksum === summary.lastBackupChecksum;
      res.json({
        ok: valid && checksumMatch,
        file: claims.isSuperAdmin ? summary.lastBackupFile : 'tenant-scoped-snapshot',
        checksumMatch,
        checksum: actualChecksum,
        bytes: Buffer.byteLength(raw, 'utf8'),
        verifiedAt: new Date().toISOString(),
      });
    });

    app.get('/api/v1/backups/download', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin, Owner, or Super Admin can download backups.' });
        return;
      }
      const allowed = getAllowedTenantsForClaims(claims);
      const scopedDb = filterDbForAllowedTenants(serverDb, allowed);
      const exportPayload = JSON.stringify({
        meta: {
          exportedAt: new Date().toISOString(),
          revision: serverMeta.revision,
          scope: allowed === null ? 'platform_full' : [...allowed],
        },
        db: scopedDb,
      }, null, 2);
      const filename = `taqvion-hms-cloud-backup-rev${serverMeta.revision}-${new Date().toISOString().slice(0, 10)}.json`;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(exportPayload);
    });

    app.post('/api/v1/migration/import', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin, Owner, or Super Admin can migrate data.' });
        return;
      }
      const allowed = getAllowedTenantsForClaims(claims);

      const incoming = req.body?.db as HmsDatabase | undefined;
      const sourceClientId = String(req.body?.clientId || '').trim();
      if (!incoming || incoming.schemaVersion !== 11 || !Array.isArray(incoming.tenants)) {
        res.status(400).json({
          code: 'INVALID_BACKUP',
          message: 'Backup payload must be a valid TAQVION HMS schemaVersion 11 object.',
        });
        return;
      }

      const analysis = analyzeDb(incoming);
      if (analysis.duplicateEmails.length > 0) {
        res.status(409).json({
          code: 'DUPLICATE_EMAILS',
          message: `Duplicate normalized emails found: ${analysis.duplicateEmails.join(', ')}`,
          analysis,
        });
        return;
      }

      // Create verified timestamped pre-migration backup snapshot (never lose existing server data)
      const preBackup = createBackupSnapshot('pre-migration', true);

      const branchToTenant = new Map<string, string>();
      for (const br of [...(serverDb.branches || []), ...(incoming.branches || [])]) {
        if (br?.id && br?.tenantId) branchToTenant.set(br.id, br.tenantId);
      }

      const importedCounts: Record<string, number> = {};
      const nextDb: Record<string, unknown> = {
        ...serverDb,
        schemaVersion: 11,
        auditSequence: Math.max(serverDb.auditSequence || 0, incoming.auditSequence || 0),
      };

      const existingUsersById = new Map((serverDb.users || []).map((u) => [u.id, u]));

      for (const [key, value] of Object.entries(incoming)) {
        if (!Array.isArray(value)) continue;
        const currentArr = Array.isArray((serverDb as unknown as Record<string, unknown>)[key])
          ? ((serverDb as unknown as Record<string, unknown>)[key] as ({ id?: string; version?: number; updatedAt?: string; deletedAt?: string | null })[])
          : [];
        const incomingArr =
          key === 'users'
            ? (value as HmsDatabase['users']).map((u) => {
                const prev = u?.id ? existingUsersById.get(u.id) : undefined;
                if (u.id === FOUNDER_USER_ID && prev) {
                  return prev;
                }
                const sanitized = {
                  ...u,
                  isSuperAdmin: u.id === FOUNDER_USER_ID && u.email.trim().toLowerCase() === FOUNDER_EMAIL,
                };
                if (u.passwordDemo === '__SERVER_MANAGED__' && prev && prev.passwordDemo !== '__SERVER_MANAGED__') {
                  return { ...sanitized, passwordDemo: prev.passwordDemo };
                }
                return sanitized;
              })
            : (value as ({ id?: string; version?: number; updatedAt?: string; deletedAt?: string | null })[]);
        const { merged, importedCount } = mergeArrayById(
          currentArr,
          incomingArr,
          serverMeta.tombstones?.[key],
          (row) => recordBelongsToAllowedTenants(key, row as unknown as Record<string, unknown>, allowed, branchToTenant)
        );
        nextDb[key] = merged;
        importedCounts[key] = importedCount;
      }

      serverDb = nextDb as unknown as HmsDatabase;
      syncCredsFromUsers(serverDb.users || []);
      persistServerState(sourceClientId, allowed, true);

      const postAnalysis = analyzeDb(filterDbForAllowedTenants(serverDb, allowed));
      res.json({
        status: 'completed',
        backupFile: preBackup?.file,
        revision: serverMeta.revision,
        analysis,
        importedCounts,
        verifiedTotalServerRecords: postAnalysis.totalRecords,
        timestamp: serverMeta.updatedAt,
      });
    });
  }

  return app;
}
