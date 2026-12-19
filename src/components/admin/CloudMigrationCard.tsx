import { useMemo, useState } from 'react';
import { CloudUpload, Download, ShieldCheck } from 'lucide-react';
import { getDb } from '../../api';
import {
  analyzeDatabasePayload,
  migrateLocalDataToServer,
  triggerBackupDownload,
  type MigrationReport,
} from '../../api/cloudSync';
import { useToastStore } from '../../store/useToastStore';
import { Button, StatusChip } from '../ui';

export function CloudMigrationCard() {
  const pushToast = useToastStore((s) => s.push);
  const [migrating, setMigrating] = useState(false);
  const [report, setReport] = useState<MigrationReport | null>(null);

  const analysis = useMemo(() => analyzeDatabasePayload(getDb()), []);
  const issueCount =
    analysis.duplicateEmails.length +
    analysis.orphanMemberships.length +
    analysis.invalidScheduleDoctorRefs.length;

  const handleBackup = () => {
    try {
      const info = triggerBackupDownload();
      pushToast({
        variant: 'success',
        title: 'Backup downloaded',
        message: `${info.totalRecords} records exported safely (local data untouched).`,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Backup failed',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleMigrate = async () => {
    setMigrating(true);
    try {
      const result = await migrateLocalDataToServer();
      setReport(result);
      pushToast({
        variant: 'success',
        title: 'Cloud migration verified',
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
            Cloud Database Backup &amp; Idempotent Migration
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Safely export <span className="font-mono">taqvion_hms_db_v11</span> or merge existing
            browser records into the server database without clearing local data.
          </p>
        </div>
        <StatusChip
          tone={issueCount === 0 ? 'green' : 'amber'}
          label={issueCount === 0 ? 'Integrity OK' : `${issueCount} issue(s) found`}
        />
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-slate-500">Schema Version</div>
          <div className="font-mono font-bold text-[#020B2D] mt-0.5">v{analysis.schemaVersion}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-slate-500">Total Records</div>
          <div className="font-mono font-bold text-[#020B2D] mt-0.5">{analysis.totalRecords}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-slate-500">Duplicate Emails</div>
          <div className="font-mono font-bold text-[#020B2D] mt-0.5">{analysis.duplicateEmails.length}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-slate-500">Orphan Links</div>
          <div className="font-mono font-bold text-[#020B2D] mt-0.5">
            {analysis.orphanMemberships.length + analysis.invalidScheduleDoctorRefs.length}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" leftIcon={<Download className="h-4 w-4" />} onClick={handleBackup}>
          Download Full Backup JSON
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
          {migrating ? 'Migrating…' : 'Migrate Local Data to Cloud Server'}
        </Button>
      </div>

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
