import { useEffect, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { getCloudSyncStatus, subscribeCloudSync, type CloudSyncStatus } from '../../api/cloudSync';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  const [sync, setSync] = useState<CloudSyncStatus>(() => getCloudSyncStatus());

  useEffect(() => subscribeCloudSync(setSync), []);

  if (isOnline && sync.pendingMutations === 0 && sync.state !== 'offline') return null;

  const isQueuedOnline = isOnline && sync.pendingMutations > 0;

  return (
    <div
      className={`no-print fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold shadow-md ${
        isQueuedOnline
          ? 'border-cyan-300 bg-cyan-50 text-cyan-900'
          : 'border-amber-300 bg-amber-50 text-amber-900'
      }`}
    >
      {isQueuedOnline ? (
        <RefreshCw className="h-4 w-4 animate-spin text-cyan-700" />
      ) : (
        <WifiOff className="h-4 w-4 text-amber-700" />
      )}
      <span>
        {isQueuedOnline
          ? `Syncing ${sync.pendingMutations} pending change(s) to cloud…`
          : sync.pendingMutations > 0
            ? `Offline — ${sync.pendingMutations} change(s) queued safely for auto-sync`
            : 'Offline Mode — Changes will queue and auto-sync on reconnect'}
      </span>
    </div>
  );
}
