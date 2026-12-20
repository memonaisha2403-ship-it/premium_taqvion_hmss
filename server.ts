import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { buildSeedDatabase } from './src/api/seed.ts';
import type { HmsDatabase } from './src/api/store.ts';

const PORT = Number(process.env.PORT || 3000);
const DJANGO_BACKEND_URL = (process.env.DJANGO_BACKEND_URL || '').trim().replace(/\/+$/, '');
const TOKEN_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const DATA_DIR = path.resolve(process.cwd(), '.data');
const BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
const DB_FILE = path.resolve(DATA_DIR, 'taqvion_server_db.json');
const CREDS_FILE = path.resolve(DATA_DIR, 'taqvion_server_creds.json');
const META_FILE = path.resolve(DATA_DIR, 'taqvion_server_meta.json');

interface ServerCredEntry {
  userId: string;
  email: string;
  salt: string;
  hash: string;
}

interface ServerMeta {
  revision: number;
  updatedAt: string;
  processedMutations: string[];
}

interface SseClient {
  id: string;
  res: Response;
}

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
  const tmpPath = `${resolved}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, resolved);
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

function syncCredsFromUsers(users: HmsDatabase['users']): void {
  let changed = false;
  for (const u of users) {
    const normEmail = u.email.trim().toLowerCase();
    const rawPw = typeof u.passwordDemo === 'string' ? u.passwordDemo : '';
    const hasRealIncomingPw = rawPw.length > 0 && rawPw !== '__SERVER_MANAGED__';
    if (!serverCreds[u.id] && hasRealIncomingPw) {
      const { salt, hash } = hashPasswordScrypt(rawPw);
      serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash };
      changed = true;
    } else if (!serverCreds[u.id] && !hasRealIncomingPw) {
      // Fallback only for legacy records that never supplied a password
      const { salt, hash } = hashPasswordScrypt('demo123');
      serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash };
      changed = true;
    } else if (serverCreds[u.id] && hasRealIncomingPw) {
      // Update server-side scrypt hash when a real password is created or reset
      if (!verifyPasswordScrypt(rawPw, serverCreds[u.id].salt, serverCreds[u.id].hash)) {
        const { salt, hash } = hashPasswordScrypt(rawPw);
        serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash };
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

function sanitizeDbForClient(db: HmsDatabase): HmsDatabase {
  // Never leak raw passwords outside the server boundary
  return {
    ...db,
    users: (db.users || []).map((u) => ({
      ...u,
      passwordDemo: u.isDemoAccount ? u.passwordDemo : '__SERVER_MANAGED__',
    })),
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
    } catch {
      serverMeta = { revision: 1, updatedAt: new Date().toISOString(), processedMutations: [] };
    }
  }
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) as HmsDatabase;
      if (parsed && parsed.schemaVersion === 11 && Array.isArray(parsed.tenants)) {
        serverDb = parsed;
        syncCredsFromUsers(serverDb.users);
        return;
      }
    } catch {
      // fall back to fresh seed below
    }
  }
  serverDb = buildSeedDatabase();
  syncCredsFromUsers(serverDb.users);
  writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
  writeFileAtomic(META_FILE, JSON.stringify(serverMeta, null, 2));
}

function persistServerState(sourceClientId?: string): void {
  serverMeta.revision += 1;
  serverMeta.updatedAt = new Date().toISOString();
  writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
  writeFileAtomic(META_FILE, JSON.stringify(serverMeta, null, 2));
  broadcastRevision(sourceClientId);
}

function broadcastRevision(sourceClientId?: string): void {
  const payload = JSON.stringify({
    type: 'revision',
    revision: serverMeta.revision,
    updatedAt: serverMeta.updatedAt,
    sourceClientId: sourceClientId || null,
    backend: DJANGO_BACKEND_URL ? 'django-postgresql-rls-proxy' : 'express-transactional-store',
  });
  for (const client of sseClients) {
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

function mergeArrayById<T extends { id?: string; version?: number; updatedAt?: string }>(
  existing: T[],
  incoming: T[]
): { merged: T[]; importedCount: number } {
  const map = new Map<string, T>();
  for (const row of existing) {
    if (row?.id) map.set(row.id, row);
  }
  let importedCount = 0;
  for (const row of incoming) {
    if (!row?.id) continue;
    const prev = map.get(row.id);
    if (!prev || (row.version ?? 0) >= (prev.version ?? 0)) {
      map.set(row.id, row);
      importedCount += 1;
    }
  }
  return { merged: [...map.values()], importedCount };
}

async function startServer(): Promise<void> {
  loadServerState();
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '25mb' }));

  // Basic security headers for every response
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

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
      res.json({
        status: 'ok',
        backend: 'express-transactional-store',
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        connectedClients: sseClients.size,
      });
    });

    app.get('/api/v1/sync/events', (req, res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const client: SseClient = { id: crypto.randomUUID(), res };
      sseClients.add(client);
      res.write(
        `data: ${JSON.stringify({
          type: 'connected',
          revision: serverMeta.revision,
          backend: 'express-transactional-store',
        })}\n\n`
      );

      const keepAlive = setInterval(() => {
        try {
          res.write(': keepalive\n\n');
        } catch {
          clearInterval(keepAlive);
          sseClients.delete(client);
        }
      }, 25000);

      req.on('close', () => {
        clearInterval(keepAlive);
        sseClients.delete(client);
      });
    });

    app.post('/api/v1/auth/login', (req, res) => {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const preferredTenantId = String(req.body?.tenantId || '').trim() || undefined;

      if (!email || !password) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Email and password are required.' });
        return;
      }

      const user = serverDb.users.find(
        (u) => u.email.trim().toLowerCase() === email && u.deletedAt === null
      );
      if (!user) {
        res.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
        return;
      }
      const cred = serverCreds[user.id];
      const matchesScrypt = cred ? verifyPasswordScrypt(password, cred.salt, cred.hash) : false;
      if (!matchesScrypt) {
        res.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
        return;
      }
      if (!user.isActive) {
        res.status(403).json({ code: 'ACCOUNT_INACTIVE', message: 'This user account is deactivated.' });
        return;
      }

      const allMemberships = serverDb.memberships.filter(
        (m) => m.userId === user.id && m.deletedAt === null
      );
      const usableMems = allMemberships.filter((m) => {
        if (!m.isActive || m.status === 'inactive' || m.status === 'revoked') return false;
        if (!Array.isArray(m.roleIds) || m.roleIds.length === 0) return false;
        if (user.isSuperAdmin) return true;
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
        if (!user.isSuperAdmin && allMemberships.some((m) => m.isActive && m.status !== 'revoked')) {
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

      const { token, exp } = signToken({
        sub: user.id,
        email: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        isSuperAdmin: user.isSuperAdmin,
      });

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
        isSuperAdmin: user.isSuperAdmin,
        loginAt: new Date().toISOString(),
        sessionToken: token,
        availableHospitals,
        passwordResetRequired: user.passwordResetRequired,
      };

      res.json({
        accessToken: token,
        expiresAt: new Date(exp * 1000).toISOString(),
        userId: user.id,
        tenantId: mem.tenantId,
        session,
      });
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

    app.get('/api/v1/state/snapshot', (_req, res) => {
      res.json({
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        backend: 'express-transactional-store',
        db: sanitizeDbForClient(serverDb),
      });
    });

    app.post('/api/v1/state/sync', (req, res) => {
      const mutationId = String(req.body?.clientMutationId || '').trim();
      const baseRevision = Number(req.body?.baseRevision ?? 0);
      const sourceClientId = String(req.body?.clientId || req.headers['x-client-id'] || '').trim();
      const incoming = req.body?.db as HmsDatabase | undefined;

      if (!incoming || incoming.schemaVersion !== 11 || !Array.isArray(incoming.tenants)) {
        res.status(400).json({ code: 'INVALID_PAYLOAD', message: 'Expected valid HmsDatabase v11 payload.' });
        return;
      }

      if (mutationId && serverMeta.processedMutations.includes(mutationId)) {
        res.json({
          revision: serverMeta.revision,
          updatedAt: serverMeta.updatedAt,
          deduplicated: true,
        });
        return;
      }

      if (baseRevision > 0 && baseRevision < serverMeta.revision) {
        res.status(409).json({
          code: 'REVISION_CONFLICT',
          message: `Stale base revision ${baseRevision}; server is at revision ${serverMeta.revision}.`,
          serverRevision: serverMeta.revision,
        });
        return;
      }

      // Preserve existing server-side password values so scrubbed client snapshots never clobber real passwords
      const existingUsersById = new Map((serverDb.users || []).map((u) => [u.id, u]));
      const reconciledUsers = (incoming.users || []).map((u) => {
        const prev = existingUsersById.get(u.id);
        if (u.passwordDemo === '__SERVER_MANAGED__' && prev && prev.passwordDemo !== '__SERVER_MANAGED__') {
          return { ...u, passwordDemo: prev.passwordDemo };
        }
        return u;
      });
      const nextServerDb: HmsDatabase = { ...incoming, users: reconciledUsers };

      syncCredsFromUsers(nextServerDb.users);
      serverDb = nextServerDb;
      if (mutationId) {
        serverMeta.processedMutations = [...serverMeta.processedMutations.slice(-200), mutationId];
      }
      persistServerState(sourceClientId);

      res.json({
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        deduplicated: false,
      });
    });

    app.post('/api/v1/migration/import', (req, res) => {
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

      // Create timestamped pre-migration backup snapshot (never lose existing server data)
      const backupName = `pre-migration-rev${serverMeta.revision}-${Date.now()}.json`;
      const backupPath = path.resolve(BACKUP_DIR, backupName);
      writeFileAtomic(backupPath, JSON.stringify(serverDb));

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
          ? ((serverDb as unknown as Record<string, unknown>)[key] as { id?: string; version?: number }[])
          : [];
        const incomingArr =
          key === 'users'
            ? (value as HmsDatabase['users']).map((u) => {
                const prev = u?.id ? existingUsersById.get(u.id) : undefined;
                if (u.passwordDemo === '__SERVER_MANAGED__' && prev && prev.passwordDemo !== '__SERVER_MANAGED__') {
                  return { ...u, passwordDemo: prev.passwordDemo };
                }
                return u;
              })
            : value;
        const { merged, importedCount } = mergeArrayById(currentArr, incomingArr as { id?: string; version?: number }[]);
        nextDb[key] = merged;
        importedCounts[key] = importedCount;
      }

      serverDb = nextDb as unknown as HmsDatabase;
      syncCredsFromUsers(serverDb.users || []);
      persistServerState(sourceClientId);

      const postAnalysis = analyzeDb(serverDb);
      res.json({
        status: 'completed',
        backupFile: backupName,
        revision: serverMeta.revision,
        analysis,
        importedCounts,
        verifiedTotalServerRecords: postAnalysis.totalRecords,
        timestamp: serverMeta.updatedAt,
      });
    });
  }

  // Mount Vite middleware in dev, or static dist/ in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[taqvion] server listening on http://0.0.0.0:${PORT} (${DJANGO_BACKEND_URL ? 'django-proxy' : 'express-transactional-store'}, rev=${serverMeta.revision})`
    );
  });
}

startServer().catch((err) => {
  console.error('[taqvion] failed to start server:', err);
  process.exit(1);
});
