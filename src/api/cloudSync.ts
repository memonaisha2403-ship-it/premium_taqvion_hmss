import { DB_STORAGE_KEY, getDb, replaceDbFromServer, setCloudSyncHook, type HmsDatabase } from './store';

export type CloudSyncState = 'idle' | 'syncing' | 'synced' | 'offline' | 'conflict';

export interface CloudSyncStatus {
  state: CloudSyncState;
  revision: number;
  lastSyncedAt: string | null;
  pendingMutations: number;
  backendMode: string;
  lastError: string | null;
}

export interface MigrationAnalysis {
  schemaVersion: number;
  totalRecords: number;
  collectionCounts: Record<string, number>;
  duplicateEmails: string[];
  orphanMemberships: string[];
  invalidScheduleDoctorRefs: string[];
}

export interface MigrationReport {
  status: string;
  backupFile?: string;
  revision?: number;
  analysis: MigrationAnalysis;
  importedCounts: Record<string, number>;
  verifiedTotalServerRecords: number;
  timestamp: string;
}

const SYNC_QUEUE_KEY = 'taqvion_hms_sync_queue_v1';
const CLIENT_ID_KEY = 'taqvion_hms_client_id_v1';

interface QueuedSyncMutation {
  clientMutationId: string;
  baseRevision: number;
  db: HmsDatabase;
  queuedAt: string;
}

let status: CloudSyncStatus = {
  state: 'idle',
  revision: 0,
  lastSyncedAt: null,
  pendingMutations: 0,
  backendMode: 'local',
  lastError: null,
};

let initialized = false;
let sse: EventSource | null = null;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pushing = false;
const statusListeners = new Set<(s: CloudSyncStatus) => void>();

function emitStatus(patch: Partial<CloudSyncStatus>): void {
  status = { ...status, ...patch };
  statusListeners.forEach((fn) => {
    try {
      fn(status);
    } catch {
      // ignore listener error
    }
  });
}

export function getCloudSyncStatus(): CloudSyncStatus {
  return status;
}

export function subscribeCloudSync(fn: (s: CloudSyncStatus) => void): () => void {
  statusListeners.add(fn);
  fn(status);
  return () => {
    statusListeners.delete(fn);
  };
}

function getClientId(): string {
  if (typeof window === 'undefined') return 'server';
  let id = window.localStorage.getItem(CLIENT_ID_KEY);
  if (!id) {
    id = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    window.localStorage.setItem(CLIENT_ID_KEY, id);
  }
  return id;
}

function loadOfflineQueue(): QueuedSyncMutation[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SYNC_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(queue: QueuedSyncMutation[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (queue.length === 0) {
      window.localStorage.removeItem(SYNC_QUEUE_KEY);
    } else {
      window.localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(queue.slice(-3)));
    }
  } catch {
    // ignore storage quota errors gracefully
  }
  emitStatus({ pendingMutations: queue.length });
}

function makeMutationId(): string {
  return `mut-${getClientId()}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Pull authoritative snapshot from server (Laptop A <-> Mobile B live sync). */
export async function pullServerSnapshot(forceOverwrite = false): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (!navigator.onLine) {
    emitStatus({ state: 'offline', lastError: 'Device is offline; showing cached copy.' });
    return false;
  }

  emitStatus({ state: 'syncing', lastError: null });
  try {
    const res = await fetch('/api/v1/state/snapshot', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!res.ok) {
      emitStatus({
        state: 'offline',
        lastError: `Server unavailable (${res.status}). Running on local cache.`,
      });
      return false;
    }
    const body = (await res.json()) as {
      revision: number;
      backend?: string;
      updatedAt?: string;
      db: HmsDatabase;
    };
    if (!body?.db || body.db.schemaVersion !== 11) {
      emitStatus({ state: 'offline', lastError: 'Unexpected server schema version.' });
      return false;
    }

    // Do not wipe pending unsynced offline edits unless explicitly resolving conflict
    const pending = loadOfflineQueue();
    if (pending.length > 0 && !forceOverwrite) {
      emitStatus({
        state: 'conflict',
        backendMode: body.backend ?? status.backendMode,
        lastError: `${pending.length} local offline change(s) pending sync.`,
      });
      return false;
    }

    replaceDbFromServer(body.db);
    if (forceOverwrite) {
      saveOfflineQueue([]);
    }
    emitStatus({
      state: 'synced',
      revision: body.revision,
      backendMode: body.backend ?? 'express-transactional-store',
      lastSyncedAt: body.updatedAt ?? new Date().toISOString(),
      lastError: null,
    });
    return true;
  } catch (err) {
    emitStatus({
      state: 'offline',
      lastError: err instanceof Error ? err.message : 'Network error reaching cloud sync server.',
    });
    return false;
  }
}

async function flushMutationQueue(): Promise<void> {
  if (typeof window === 'undefined' || pushing) return;
  const queue = loadOfflineQueue();
  if (queue.length === 0) return;
  if (!navigator.onLine) {
    emitStatus({ state: 'offline' });
    return;
  }

  pushing = true;
  emitStatus({ state: 'syncing', lastError: null });
  const latest = queue[queue.length - 1];

  try {
    const res = await fetch('/api/v1/state/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Client-Id': getClientId(),
      },
      body: JSON.stringify({
        clientMutationId: latest.clientMutationId,
        baseRevision: status.revision || latest.baseRevision,
        clientId: getClientId(),
        db: latest.db,
      }),
    });

    if (res.status === 409) {
      emitStatus({
        state: 'conflict',
        lastError: 'Another device updated the database first. Click Sync to refresh latest state.',
      });
      pushing = false;
      return;
    }

    if (!res.ok) {
      emitStatus({
        state: 'offline',
        lastError: `Sync failed (${res.status}). Changes queued safely for retry.`,
      });
      pushing = false;
      return;
    }

    const body = (await res.json()) as { revision: number; updatedAt: string };
    saveOfflineQueue([]);
    emitStatus({
      state: 'synced',
      revision: body.revision,
      lastSyncedAt: body.updatedAt,
      lastError: null,
    });
  } catch {
    emitStatus({
      state: 'offline',
      lastError: 'Offline — changes safely queued and will sync on reconnect.',
    });
  } finally {
    pushing = false;
  }
}

function schedulePush(db: HmsDatabase): void {
  if (typeof window === 'undefined') return;
  const entry: QueuedSyncMutation = {
    clientMutationId: makeMutationId(),
    baseRevision: status.revision,
    db,
    queuedAt: new Date().toISOString(),
  };
  saveOfflineQueue([entry]);
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    void flushMutationQueue();
  }, 150);
}

/** Immediately flush any queued local mutations to the server (e.g. after onboarding a tenant or resetting a password). */
export async function flushSyncNow(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  await flushMutationQueue();
  return !pushing && loadOfflineQueue().length === 0;
}

/** Force-push current local database via idempotent merge (recovers unsynced local-only accounts without losing server data). */
export async function syncLocalChangesToServerNow(): Promise<boolean> {
  if (typeof window === 'undefined' || !navigator.onLine) return false;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  try {
    await migrateLocalDataToServer();
    saveOfflineQueue([]);
    return true;
  } catch {
    return false;
  }
}

function connectEventStream(): void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  if (sse) {
    sse.close();
    sse = null;
  }
  try {
    sse = new EventSource('/api/v1/sync/events');
    sse.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as {
          type?: string;
          revision?: number;
          sourceClientId?: string;
          backend?: string;
        };
        if (msg.backend) {
          emitStatus({ backendMode: msg.backend });
        }
        if (
          msg.type === 'revision' &&
          typeof msg.revision === 'number' &&
          msg.revision > status.revision &&
          msg.sourceClientId !== getClientId()
        ) {
          void pullServerSnapshot(false);
        }
      } catch {
        // ignore malformed keepalive
      }
    };
    sse.onerror = () => {
      if (!navigator.onLine) {
        emitStatus({ state: 'offline' });
      }
    };
  } catch {
    // fallback to manual / focus refresh
  }
}

export function initCloudSync(): void {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;
  setCloudSyncHook(schedulePush);

  const pending = loadOfflineQueue();
  emitStatus({ pendingMutations: pending.length });

  void pullServerSnapshot(false).then(() => {
    connectEventStream();
    if (loadOfflineQueue().length > 0 && navigator.onLine) {
      void flushMutationQueue();
    }
  });

  window.addEventListener('online', () => {
    void flushMutationQueue().then(() => {
      void pullServerSnapshot(false);
      connectEventStream();
    });
  });

  window.addEventListener('offline', () => {
    emitStatus({ state: 'offline', lastError: 'Device went offline.' });
  });

  // Auto-refresh when switching back to tab/mobile screen
  window.addEventListener('focus', () => {
    if (navigator.onLine && !pushing) {
      void pullServerSnapshot(false);
    }
  });
}

/** Analyze any HmsDatabase snapshot for counts, duplicate emails, and orphan links. */
export function analyzeDatabasePayload(db: HmsDatabase): MigrationAnalysis {
  const collectionCounts: Record<string, number> = {};
  let totalRecords = 0;

  for (const [key, value] of Object.entries(db)) {
    if (Array.isArray(value)) {
      collectionCounts[key] = value.length;
      totalRecords += value.length;
    }
  }

  const emailMap = new Map<string, number>();
  for (const u of db.users ?? []) {
    if (u.deletedAt !== null) continue;
    const norm = u.email.trim().toLowerCase();
    emailMap.set(norm, (emailMap.get(norm) ?? 0) + 1);
  }
  const duplicateEmails = [...emailMap.entries()]
    .filter(([, count]) => count > 1)
    .map(([email]) => email);

  const tenantIds = new Set((db.tenants ?? []).map((t) => t.id));
  const userIds = new Set((db.users ?? []).map((u) => u.id));
  const orphanMemberships = (db.memberships ?? [])
    .filter((m) => (m.tenantId !== 'platform' && !tenantIds.has(m.tenantId)) || !userIds.has(m.userId))
    .map((m) => m.id);

  const invalidScheduleDoctorRefs = (db.doctorSchedules ?? [])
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

/** Non-destructive local backup download from taqvion_hms_db_v11 (never clears storage). */
export function exportLocalBackupJson(): { filename: string; analysis: MigrationAnalysis; json: string } {
  const db = getDb();
  const analysis = analyzeDatabasePayload(db);
  const raw =
    typeof window !== 'undefined'
      ? window.localStorage.getItem(DB_STORAGE_KEY) || JSON.stringify(db)
      : JSON.stringify(db);
  const filename = `taqvion-hms-backup-v${db.schemaVersion}-${new Date().toISOString().slice(0, 10)}.json`;
  return { filename, analysis, json: raw };
}

export function triggerBackupDownload(): MigrationAnalysis {
  const { filename, analysis, json } = exportLocalBackupJson();
  if (typeof window !== 'undefined') {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }
  return analysis;
}

/** Safe, idempotent migration of localStorage data to the server database (preserves local backup). */
export async function migrateLocalDataToServer(): Promise<MigrationReport> {
  const db = getDb();
  const res = await fetch('/api/v1/migration/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ db, clientId: getClientId() }),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ message: `Migration failed (${res.status})` }));
    throw new Error(errBody.message || `Migration failed (${res.status})`);
  }
  const report = (await res.json()) as MigrationReport;
  if (typeof report.revision === 'number') {
    emitStatus({
      state: 'synced',
      revision: report.revision,
      lastSyncedAt: report.timestamp,
      lastError: null,
    });
  }
  return report;
}
