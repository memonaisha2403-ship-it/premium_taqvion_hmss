import {
  DB_STORAGE_KEY,
  OPD_BROADCAST_CHANNEL,
  clearPendingTombstones,
  getDb,
  getPendingTombstones,
  getStoredSession,
  mergePendingTombstones,
  replaceDbFromServer,
  setCloudSyncHook,
  type HmsDatabase,
} from './store';

export type CloudSyncState = 'idle' | 'syncing' | 'synced' | 'pending' | 'offline' | 'conflict';

export interface CloudSyncStatus {
  state: CloudSyncState;
  revision: number;
  lastSyncedAt: string | null;
  lastBackupAt: string | null;
  backupCount: number;
  lastBackupChecksum: string | null;
  conflictsResolved: number;
  pendingMutations: number;
  backendMode: string;
  lastError: string | null;
  remoteSyncTick: number;
}

export interface BackupStatusResponse {
  autoBackupEnabled: boolean;
  revision: number;
  lastBackupAt: string | null;
  lastBackupFile: string | null;
  lastBackupBytes: number;
  lastBackupChecksum: string | null;
  backupCount: number;
  maxRollingBackups: number;
  recentBackups: { name: string; bytes: number; createdAt: string }[];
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

const SYNC_QUEUE_KEY = 'taqvion_hms_sync_queue_v2';
const CLIENT_ID_KEY = 'taqvion_hms_client_id_v1';

interface QueuedSyncMutation {
  clientMutationId: string;
  baseRevision: number;
  db: HmsDatabase;
  tombstones?: Record<string, Record<string, string>>;
  queuedAt: string;
}

let status: CloudSyncStatus = {
  state: 'idle',
  revision: 0,
  lastSyncedAt: null,
  lastBackupAt: null,
  backupCount: 0,
  lastBackupChecksum: null,
  conflictsResolved: 0,
  pendingMutations: 0,
  backendMode: 'local',
  lastError: null,
  remoteSyncTick: 0,
};

let initialized = false;
let sse: EventSource | null = null;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let sseReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempt = 0;
let pollBackoffUntil = 0;
let pollBackoffStep = 0;
let sseReconnectAttempts = 0;
let pushing = false;
let pulling = false;
let activeAuthToken: string | null = null;
let memoryOfflineQueue: QueuedSyncMutation[] | null = null;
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

export function getAuthToken(): string | null {
  return getCurrentToken();
}

function getCurrentToken(): string | null {
  if (activeAuthToken) return activeAuthToken;
  const stored = getStoredSession();
  return stored?.sessionToken ?? null;
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getCurrentToken();
  const headers: Record<string, string> = {
    'X-Client-Id': getClientId(),
    ...(extra ?? {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function loadOfflineQueue(): QueuedSyncMutation[] {
  if (typeof window === 'undefined') return [];
  if (memoryOfflineQueue && memoryOfflineQueue.length > 0) {
    return memoryOfflineQueue;
  }
  try {
    const raw = window.localStorage.getItem(SYNC_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return memoryOfflineQueue ?? [];
  }
}

function saveOfflineQueue(queue: QueuedSyncMutation[]): void {
  if (typeof window === 'undefined') return;
  if (queue.length === 0) {
    memoryOfflineQueue = null;
    try {
      window.localStorage.removeItem(SYNC_QUEUE_KEY);
    } catch {
      // ignore storage cleanup errors
    }
    emitStatus({ pendingMutations: 0 });
    return;
  }
  // Always preserve the latest full snapshot merged with all accumulated tombstones
  const combinedTombstones: Record<string, Record<string, string>> = {};
  for (const q of queue) {
    if (!q.tombstones) continue;
    for (const [col, map] of Object.entries(q.tombstones)) {
      if (!combinedTombstones[col]) combinedTombstones[col] = {};
      Object.assign(combinedTombstones[col], map);
    }
  }
  const latest = queue[queue.length - 1];
  const compacted: QueuedSyncMutation = {
    ...latest,
    tombstones: Object.keys(combinedTombstones).length > 0 ? combinedTombstones : latest.tombstones,
  };
  memoryOfflineQueue = [compacted];
  try {
    window.localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify([compacted]));
    memoryOfflineQueue = null;
  } catch {
    // Keep the compacted mutation in memory so flushSyncNow still uploads it reliably
  }
  emitStatus({ pendingMutations: 1 });
}

/** Apply an authoritative server snapshot returned by an atomic server mutation (e.g. tenant provisioning). */
export function applyServerSnapshot(db: HmsDatabase, revision?: number, updatedAt?: string): void {
  if (!db || db.schemaVersion !== 11) return;
  replaceDbFromServer(db);
  saveOfflineQueue([]);
  clearPendingTombstones();
  emitStatus({
    state: 'synced',
    revision: typeof revision === 'number' ? revision : status.revision,
    lastSyncedAt: updatedAt ?? new Date().toISOString(),
    lastError: null,
    remoteSyncTick: status.remoteSyncTick + 1,
  });
}

function makeMutationId(): string {
  return `mut-${getClientId()}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function clearRetryTimer(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function scheduleRetry(): void {
  if (typeof window === 'undefined' || retryTimer) return;
  if (!getCurrentToken() || loadOfflineQueue().length === 0) return;
  const delays = [3000, 6000, 12000, 20000, 30000];
  const delay = delays[Math.min(retryAttempt, delays.length - 1)];
  retryAttempt += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (navigator.onLine && loadOfflineQueue().length > 0) {
      void flushMutationQueue();
    }
  }, delay);
}

/** Pull authoritative tenant-scoped snapshot from server (Device A <-> Device B live sync). */
export async function pullServerSnapshot(forceOverwrite = false): Promise<boolean> {
  if (typeof window === 'undefined' || pulling) return false;
  const token = getCurrentToken();
  if (!token) {
    // Not signed in yet — do not fetch tenant data unauthenticated
    emitStatus({ state: loadOfflineQueue().length > 0 ? 'pending' : 'idle' });
    return false;
  }
  if (!navigator.onLine) {
    emitStatus({ state: 'offline', lastError: 'Device is offline; showing cached copy.' });
    return false;
  }

  // If local unsynced changes exist and we aren't force-overwriting, push & merge via server first!
  const pending = loadOfflineQueue();
  if (pending.length > 0 && !forceOverwrite) {
    await flushMutationQueue();
    return loadOfflineQueue().length === 0;
  }

  pulling = true;
  emitStatus({ state: 'syncing', lastError: null });
  try {
    const res = await fetch('/api/v1/state/snapshot', {
      method: 'GET',
      headers: authHeaders({ Accept: 'application/json' }),
      cache: 'no-store',
    });
    if (res.status === 401) {
      emitStatus({ state: 'idle', lastError: 'Session expired. Please sign in again.' });
      return false;
    }
    if (!res.ok) {
      emitStatus({
        state: 'offline',
        lastError: `Server unavailable (${res.status}). Running on cached copy.`,
      });
      return false;
    }
    const body = (await res.json()) as {
      revision: number;
      backend?: string;
      updatedAt?: string;
      lastBackupAt?: string | null;
      backupCount?: number;
      lastBackupChecksum?: string | null;
      db: HmsDatabase;
    };
    if (!body?.db || body.db.schemaVersion !== 11) {
      emitStatus({ state: 'offline', lastError: 'Unexpected server schema version.' });
      return false;
    }

    const hadNewRevision = body.revision > status.revision && status.revision > 0;
    replaceDbFromServer(body.db);
    if (forceOverwrite) {
      saveOfflineQueue([]);
      clearPendingTombstones();
    }
    emitStatus({
      state: 'synced',
      revision: body.revision,
      backendMode: body.backend ?? 'express-transactional-store',
      lastSyncedAt: body.updatedAt ?? new Date().toISOString(),
      lastBackupAt: body.lastBackupAt ?? status.lastBackupAt,
      backupCount: body.backupCount ?? status.backupCount,
      lastBackupChecksum: body.lastBackupChecksum ?? status.lastBackupChecksum,
      lastError: null,
      remoteSyncTick: hadNewRevision ? status.remoteSyncTick + 1 : status.remoteSyncTick,
    });
    return true;
  } catch (err) {
    emitStatus({
      state: 'offline',
      lastError: err instanceof Error ? err.message : 'Network error reaching cloud sync server.',
    });
    return false;
  } finally {
    pulling = false;
  }
}

/** Lightweight revision check (tiny JSON) used as polling fallback when SSE drops behind proxies. */
async function checkServerRevision(): Promise<void> {
  if (typeof window === 'undefined' || !getCurrentToken() || !navigator.onLine || pushing || pulling) return;
  if (document.visibilityState === 'hidden') return;
  if (Date.now() < pollBackoffUntil) return;

  // Flush any pending offline queue automatically
  if (loadOfflineQueue().length > 0) {
    void flushMutationQueue();
    return;
  }

  try {
    const res = await fetch('/api/v1/sync/revision', {
      method: 'GET',
      headers: authHeaders({ Accept: 'application/json' }),
      cache: 'no-store',
    });
    if (!res.ok) {
      if (res.status >= 500 || res.status === 429) {
        pollBackoffStep = Math.min(pollBackoffStep + 1, 4);
        const delayMs = Math.min(30_000 * Math.pow(2, pollBackoffStep), 300_000);
        pollBackoffUntil = Date.now() + delayMs;
      }
      return;
    }
    pollBackoffStep = 0;
    pollBackoffUntil = 0;
    const body = (await res.json()) as {
      revision: number;
      lastBackupAt?: string | null;
      backupCount?: number;
      lastBackupChecksum?: string | null;
    };
    if (typeof body.lastBackupAt === 'string') {
      emitStatus({
        lastBackupAt: body.lastBackupAt,
        backupCount: body.backupCount ?? status.backupCount,
        lastBackupChecksum: body.lastBackupChecksum ?? status.lastBackupChecksum,
      });
    }
    if (typeof body.revision === 'number' && body.revision > status.revision) {
      await pullServerSnapshot(false);
    }
  } catch {
    // stay quiet during background poll
  }
}

async function flushMutationQueue(): Promise<void> {
  if (typeof window === 'undefined' || pushing) return;
  if (getStoredSession()?.isDemoAccess) {
    saveOfflineQueue([]);
    clearPendingTombstones();
    emitStatus({ state: 'idle', lastError: null });
    return;
  }
  const queue = loadOfflineQueue();
  if (queue.length === 0) return;

  const token = getCurrentToken();
  if (!token) {
    emitStatus({ state: 'pending', lastError: 'Changes queued — sign in to sync with cloud.' });
    return;
  }
  if (!navigator.onLine) {
    emitStatus({ state: 'offline', lastError: 'Offline — changes safely queued for auto-sync.' });
    return;
  }

  pushing = true;
  clearRetryTimer();
  emitStatus({ state: 'syncing', lastError: null });
  const latest = queue[queue.length - 1];
  const queuedTombstones = latest.tombstones ?? getPendingTombstones();

  try {
    const res = await fetch('/api/v1/state/sync', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        clientMutationId: latest.clientMutationId,
        baseRevision: status.revision || latest.baseRevision,
        clientId: getClientId(),
        db: latest.db,
        tombstones: queuedTombstones,
      }),
    });

    if (res.status === 401) {
      emitStatus({
        state: 'pending',
        lastError: 'Session expired. Pending changes preserved locally — sign in to sync.',
      });
      return;
    }

    if (res.status === 403) {
      saveOfflineQueue([]);
      clearPendingTombstones(queuedTombstones);
      emitStatus({
        state: 'idle',
        lastError: null,
      });
      return;
    }

    if (!res.ok) {
      emitStatus({
        state: 'offline',
        lastError: `Sync failed (${res.status}). Changes queued safely for auto-retry.`,
      });
      scheduleRetry();
      return;
    }

    const body = (await res.json()) as {
      revision: number;
      updatedAt: string;
      conflictsResolved?: number;
      lastBackupAt?: string | null;
      backupCount?: number;
      lastBackupChecksum?: string | null;
      db?: HmsDatabase;
    };

    // Only clear queue if no newer edit was added while this upload was in flight
    const currentQueue = loadOfflineQueue();
    const stillSameMutation =
      currentQueue.length > 0 && currentQueue[currentQueue.length - 1].clientMutationId === latest.clientMutationId;

    clearPendingTombstones(queuedTombstones);

    if (stillSameMutation) {
      saveOfflineQueue([]);
      if (body.db && body.db.schemaVersion === 11) {
        replaceDbFromServer(body.db);
      }
      retryAttempt = 0;
      emitStatus({
        state: 'synced',
        revision: body.revision,
        lastSyncedAt: body.updatedAt,
        lastBackupAt: body.lastBackupAt ?? status.lastBackupAt,
        backupCount: body.backupCount ?? status.backupCount,
        lastBackupChecksum: body.lastBackupChecksum ?? status.lastBackupChecksum,
        conflictsResolved: status.conflictsResolved + (body.conflictsResolved ?? 0),
        lastError: null,
      });
    } else {
      // Another edit happened during upload — immediately push the newer queued state
      pushing = false;
      void flushMutationQueue();
      return;
    }
  } catch {
    emitStatus({
      state: 'offline',
      lastError: 'Offline — changes safely queued and will auto-sync on reconnect.',
    });
    scheduleRetry();
  } finally {
    pushing = false;
  }
}

function schedulePush(db: HmsDatabase): void {
  if (typeof window === 'undefined') return;
  if (getStoredSession()?.isDemoAccess) return;
  const tombstones = getPendingTombstones();
  const prevQueue = loadOfflineQueue();
  const prevTombstones: Record<string, Record<string, string>> = {};
  for (const q of prevQueue) {
    if (!q.tombstones) continue;
    for (const [col, map] of Object.entries(q.tombstones)) {
      if (!prevTombstones[col]) prevTombstones[col] = {};
      Object.assign(prevTombstones[col], map);
    }
  }
  const mergedTombstones: Record<string, Record<string, string>> = { ...prevTombstones };
  for (const [col, map] of Object.entries(tombstones)) {
    mergedTombstones[col] = { ...(mergedTombstones[col] ?? {}), ...map };
  }

  const entry: QueuedSyncMutation = {
    clientMutationId: makeMutationId(),
    baseRevision: status.revision,
    db,
    tombstones: mergedTombstones,
    queuedAt: new Date().toISOString(),
  };
  saveOfflineQueue([entry]);
  if (getCurrentToken() && navigator.onLine) {
    emitStatus({ state: 'pending' });
  } else if (!navigator.onLine) {
    emitStatus({ state: 'offline', lastError: 'Offline — changes queued locally.' });
  }

  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    void flushMutationQueue();
  }, 150);
}

/** Immediately flush any queued local mutations to the server. */
export async function flushSyncNow(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (getStoredSession()?.isDemoAccess) return true;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  for (let i = 0; i < 40 && pushing; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
  }
  await flushMutationQueue();
  for (let i = 0; i < 40 && pushing; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (loadOfflineQueue().length > 0 && navigator.onLine && getCurrentToken()) {
    await flushMutationQueue();
  }
  return !pushing && loadOfflineQueue().length === 0;
}

/** Force-push current local database via idempotent merge. */
export async function syncLocalChangesToServerNow(): Promise<boolean> {
  if (typeof window === 'undefined' || !navigator.onLine || !getCurrentToken()) return false;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  try {
    await migrateLocalDataToServer();
    saveOfflineQueue([]);
    clearPendingTombstones();
    return true;
  } catch {
    return false;
  }
}

function disconnectEventStream(): void {
  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  if (sse) {
    sse.close();
    sse = null;
  }
}

function connectEventStream(): void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  const token = getCurrentToken();
  disconnectEventStream();
  if (!token) return;

  try {
    sse = new EventSource(`/api/v1/sync/events?token=${encodeURIComponent(token)}`);
    sse.onopen = () => {
      sseReconnectAttempts = 0;
    };
    sse.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as {
          type?: string;
          revision?: number;
          sourceClientId?: string;
          lastBackupAt?: string | null;
          backupCount?: number;
          backend?: string;
        };
        if (msg.backend || msg.lastBackupAt !== undefined) {
          emitStatus({
            backendMode: msg.backend ?? status.backendMode,
            lastBackupAt: msg.lastBackupAt ?? status.lastBackupAt,
            backupCount: msg.backupCount ?? status.backupCount,
          });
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
      disconnectEventStream();
      if (!navigator.onLine) {
        emitStatus({ state: 'offline' });
        return;
      }
      if (getCurrentToken() && sseReconnectAttempts < 5 && Date.now() >= pollBackoffUntil) {
        sseReconnectAttempts += 1;
        const delayMs = Math.min(10_000 * Math.pow(2, sseReconnectAttempts - 1), 120_000);
        sseReconnectTimer = setTimeout(() => {
          connectEventStream();
          void checkServerRevision();
        }, delayMs);
      }
    };
  } catch {
    // polling fallback remains active
  }
}

function startPolling(): void {
  if (pollTimer || typeof window === 'undefined') return;
  pollTimer = setInterval(() => {
    void checkServerRevision();
  }, 30_000);
}

function stopPolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** Activate authenticated cloud sync right after login (or restored session). */
export async function startAuthenticatedCloudSync(
  token?: string | null,
  options?: { forceOverwrite?: boolean }
): Promise<void> {
  if (token) activeAuthToken = token;
  if (typeof window === 'undefined') return;
  if (!getCurrentToken()) return;

  if (options?.forceOverwrite) {
    saveOfflineQueue([]);
    await pullServerSnapshot(true);
  } else {
    // Restore any tombstones saved in the offline queue across reloads
    for (const q of loadOfflineQueue()) {
      mergePendingTombstones(q.tombstones);
    }

    if (loadOfflineQueue().length > 0 && navigator.onLine) {
      await flushMutationQueue();
    } else {
      await pullServerSnapshot(false);
    }
  }
  connectEventStream();
  startPolling();
}

/** Cleanly disconnect SSE and polling on logout (never deletes unsynced pending queue). */
export function stopAuthenticatedCloudSync(): void {
  activeAuthToken = null;
  disconnectEventStream();
  stopPolling();
  clearRetryTimer();
  emitStatus({ state: loadOfflineQueue().length > 0 ? 'pending' : 'idle', lastError: null });
}

export function initCloudSync(): void {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;
  setCloudSyncHook(schedulePush);

  const pending = loadOfflineQueue();
  for (const q of pending) {
    mergePendingTombstones(q.tombstones);
  }
  emitStatus({
    pendingMutations: pending.length,
    state: !navigator.onLine ? 'offline' : pending.length > 0 ? 'pending' : 'idle',
  });

  if (getCurrentToken()) {
    void startAuthenticatedCloudSync();
  }

  // Listen to sibling browser tabs on the same device
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(OPD_BROADCAST_CHANNEL);
      ch.onmessage = () => {
        if (getCurrentToken() && navigator.onLine && !pushing) {
          void checkServerRevision();
        }
      };
    } catch {
      // ignore if BroadcastChannel blocked
    }
  }

  window.addEventListener('online', () => {
    void flushMutationQueue().then(() => {
      if (getCurrentToken()) {
        void pullServerSnapshot(false);
        connectEventStream();
      }
    });
  });

  window.addEventListener('offline', () => {
    emitStatus({ state: 'offline', lastError: 'Device went offline — edits queued safely.' });
  });

  window.addEventListener('focus', () => {
    if (getCurrentToken() && navigator.onLine && !pushing) {
      void checkServerRevision();
    }
  });
}

/** Server Cloud Backup APIs */
export async function fetchBackupStatus(): Promise<BackupStatusResponse | null> {
  if (typeof window === 'undefined' || !getCurrentToken()) return null;
  try {
    const res = await fetch('/api/v1/backups/status', {
      headers: authHeaders({ Accept: 'application/json' }),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const body = (await res.json()) as BackupStatusResponse;
    emitStatus({
      lastBackupAt: body.lastBackupAt,
      backupCount: body.backupCount,
      lastBackupChecksum: body.lastBackupChecksum,
      revision: body.revision,
    });
    return body;
  } catch {
    return null;
  }
}

export async function triggerCloudBackupNow(): Promise<BackupStatusResponse> {
  const res = await fetch('/api/v1/backups/run', {
    method: 'POST',
    headers: authHeaders({ Accept: 'application/json' }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: `Backup failed (${res.status})` }));
    throw new Error(err.message || `Backup failed (${res.status})`);
  }
  const body = (await res.json()) as { status: BackupStatusResponse };
  emitStatus({
    lastBackupAt: body.status.lastBackupAt,
    backupCount: body.status.backupCount,
    lastBackupChecksum: body.status.lastBackupChecksum,
  });
  return body.status;
}

export async function verifyLatestCloudBackup(): Promise<{
  ok: boolean;
  file: string;
  checksumMatch: boolean;
  checksum: string;
  bytes: number;
  verifiedAt: string;
}> {
  const res = await fetch('/api/v1/backups/verify', {
    method: 'POST',
    headers: authHeaders({ Accept: 'application/json' }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: `Verification failed (${res.status})` }));
    throw new Error(err.message || `Verification failed (${res.status})`);
  }
  return res.json();
}

export async function downloadServerBackupJson(): Promise<void> {
  const res = await fetch('/api/v1/backups/download', {
    headers: authHeaders({ Accept: 'application/json' }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: `Download failed (${res.status})` }));
    throw new Error(err.message || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `taqvion-hms-cloud-backup-rev${status.revision}-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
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
    headers: authHeaders({ 'Content-Type': 'application/json' }),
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
