import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CloudUpload, DatabaseBackup, Download, ShieldCheck } from 'lucide-react';
import { getDb } from '../../api';
import {
  analyzeDatabasePayload,
  downloadServerBackupJson,
  fetchBackupStatus,
  getCloudSyncStatus,
  migrateLocalDataToServer,
  subscribeCloudSync,
  triggerBackupDownload,
  triggerCloudBackupNow,
  verifyLatestCloudBackup,
  type BackupStatusResponse,
  type CloudSyncStatus,
  type MigrationReport,
} from '../../api/cloudSync';
import { useToastStore } from '../../store/useToastStore';
import { Button, StatusChip } from '../ui';

export function CloudMigrationCard() {
  const pushToast = useToastStore((s) => s.push);
  const [migrating, setMigrating] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [report, setReport] = useState<MigrationReport | null>(null);
  const [backupStatus, setBackupStatus] = useState<BackupStatusResponse | null>(null);
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>(() => getCloudSyncStatus());
  const [verifiedMsg, setVerifiedMsg] = useState<string | null>(null);

  useEffect(() => {
    const unsub = subscribeCloudSync(setSyncStatus);
    void fetchBackupStatus().then((b) => {
      if (b) setBackupStatus(b);
    });
    return unsub;
  }, []);

  const analysis = useMemo(() => analyzeDatabasePayload(getDb()), []);
  const issueCount =
    analysis.duplicateEmails.length +
    analysis.orphanMemberships.length +
    analysis.invalidScheduleDoctorRefs.length;

  const handleBackup = async () => {
    try {
      await downloadServerBackupJson();
      pushToast({
        variant: 'success',
        title: 'Cloud backup downloaded',
        message: 'Tenant-scoped verified server backup exported safely.',
      });
    } catch {
      const info = triggerBackupDownload();
      pushToast({
        variant: 'success',
        title: 'Local backup downloaded',
        message: `${info.totalRecords} records exported safely (local data untouched).`,
      });
    }
  };

  const handleRunBackupNow = async () => {
    setBackingUp(true);
    try {
      const next = await triggerCloudBackupNow();
      setBackupStatus(next);
      pushToast({
        variant: 'success',
        title: 'Automatic cloud backup updated',
        message: `Snapshot #${next.revision} saved (${next.backupCount} rolling backups retained).`,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Backup failed',
        message: err instanceof Error ? err.message : 'Server unreachable.',
      });
    } finally {
      setBackingUp(false);
    }
  };

  const handleVerifyBackup = async () => {
    setVerifying(true);
    try {
      const res = await verifyLatestCloudBackup();
      setVerifiedMsg(
        res.ok
          ? `Verified ${res.file} — SHA-256 checksum matches (${(res.bytes / 1024).toFixed(1)} KB)`
          : `Checksum or schema mismatch on ${res.file}`
      );
      pushToast({
        variant: res.ok ? 'success' : 'error',
        title: res.ok ? 'Backup integrity verified' : 'Backup check failed',
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Verification failed',
        message: err instanceof Error ? err.message : 'Unable to verify backup.',
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleMigrate = async () => {
    setMigrating(true);
    try {
      const result = await migrateLocalDataToServer();
      setReport(result);
      const nextBackup = await fetchBackupStatus();
      if (nextBackup) setBackupStatus(nextBackup);
      pushToast({
        variant: 'success',
        title: 'Cloud sync & migration verified',
        message: `${result.verifiedTotalServerRecords} total records on server (pre-backup saved).`,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Migration failed',
        message: err instanceof Error ? err.message : 'Server unreachable.',
      });
    } finally {
      setMigrating(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-700" />
            Automatic Cloud Sync, Backup &amp; Integrity
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Every change syncs automatically across authorized devices of your organization and creates rolling SHA-256 cloud backups.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusChip
            tone={syncStatus.state === 'synced' ? 'green' : syncStatus.state === 'offline' ? 'amber' : 'blue'}
            label={
              syncStatus.state === 'synced'
                ? `Auto-Sync Active (#${syncStatus.revision})`
                : syncStatus.pendingMutations > 0
                  ? `${syncStatus.pendingMutations} Pending`
                  : syncStatus.state.toUpperCase()
            }
          />
          <StatusChip
            tone={issueCount === 0 ? 'green' : 'amber'}
            label={issueCount === 0 ? 'Integrity OK' : `${issueCount} issue(s)`}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-slate-500">Last Successful Sync</div>
          <div className="font-mono font-bold text-[#020B2D] mt-0.5">
            {syncStatus.lastSyncedAt ? new Date(syncStatus.lastSyncedAt).toLocaleTimeString() : '—'}
          </div>
          <div className="text-[11px] text-slate-500">
            {syncStatus.conflictsResolved > 0 ? `${syncStatus.conflictsResolved} conflict(s) auto-merged` : 'Real-time SSE + poll'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-slate-500">Last Auto Backup</div>
          <div className="font-mono font-bold text-[#020B2D] mt-0.5">
            {(backupStatus?.lastBackupAt ?? syncStatus.lastBackupAt)
              ? new Date((backupStatus?.lastBackupAt ?? syncStatus.lastBackupAt)!).toLocaleTimeString()
              : '—'}
          </div>
          <div className="text-[11px] text-slate-500">
            {backupStatus?.backupCount ?? syncStatus.backupCount} rolling snapshots
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-slate-500">Total Records (v{analysis.schemaVersion})</div>
          <div className="font-mono font-bold text-[#020B2D] mt-0.5">{analysis.totalRecords}</div>
          <div className="text-[11px] text-slate-500">
            {analysis.duplicateEmails.length} duplicate email(s)
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-slate-500">Pending Queue</div>
          <div className="font-mono font-bold text-[#020B2D] mt-0.5">{syncStatus.pendingMutations}</div>
          <div className="text-[11px] text-slate-500">
            {syncStatus.pendingMutations === 0 ? 'All changes saved in cloud' : 'Auto-retry active'}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          leftIcon={<DatabaseBackup className="h-4 w-4" />}
          disabled={backingUp}
          onClick={() => {
            void handleRunBackupNow();
          }}
        >
          {backingUp ? 'Backing up…' : 'Create Snapshot Now'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          leftIcon={<CheckCircle2 className="h-4 w-4" />}
          disabled={verifying}
          onClick={() => {
            void handleVerifyBackup();
          }}
        >
          {verifying ? 'Verifying…' : 'Verify Checksum'}
        </Button>
        <Button variant="outline" size="sm" leftIcon={<Download className="h-4 w-4" />} onClick={() => void handleBackup()}>
          Download Backup JSON
        </Button>
        <Button
          variant="primary"
          size="sm"
          leftIcon={<CloudUpload className="h-4 w-4" />}
          disabled={migrating || analysis.duplicateEmails.length > 0}
          onClick={() => {
            void handleMigrate();
          }}
        >
          {migrating ? 'Syncing…' : 'Merge Local Data to Cloud'}
        </Button>
      </div>

      {verifiedMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs font-mono text-emerald-900">
          {verifiedMsg}
        </div>
      )}

      {report && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-950 space-y-1">
          <div className="font-bold">Reconciliation Report — {report.status.toUpperCase()}</div>
          <div>
            Server revision: <span className="font-mono">#{report.revision}</span> · Verified server records:{' '}
            <span className="font-mono">{report.verifiedTotalServerRecords}</span>
          </div>
          {report.backupFile && (
            <div className="text-[11px] font-mono text-emerald-800">
              Pre-migration snapshot: {report.backupFile}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
