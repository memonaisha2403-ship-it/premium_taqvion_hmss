import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, GitMerge, QrCode, RotateCcw, UserPlus } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { Patient, PatientMergeRequest } from '../../types/patient';
import { formatISTDateTime } from '../../utils/format';
import {
  Button,
  DataTable,
  Modal,
  StatusChip,
  Textarea,
  type DataColumn,
} from '../../components/ui';
import { PatientRegistrationDrawer } from './PatientRegistrationDrawer';
import { PatientQrScannerModal } from '../../components/patients/PatientQrScannerModal';

export function PatientDirectoryPage() {
  const navigate = useNavigate();
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tab, setTab] = useState<'directory' | 'merges'>('directory');
  const [tick, setTick] = useState(0);
  const [regOpen, setRegOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Undo merge modal
  const [undoTarget, setUndoTarget] = useState<PatientMergeRequest | null>(null);
  const [undoReason, setUndoReason] = useState('');

  const { patients, merges } = useMemo(() => {
    void tick;
    if (!session) return { patients: [], merges: [] };
    return {
      patients: api.patients.search(session, ''),
      merges: api.patients.listMergeRequests(session),
    };
  }, [session, tick]);

  if (!session) return null;

  const patientColumns: DataColumn<Patient>[] = [
    {
      key: 'uhid',
      header: 'UHID',
      sortValue: (r) => r.uhid,
      csvValue: (r) => r.uhid,
      render: (r) => <span className="font-mono text-xs font-semibold">{r.uhid}</span>,
    },
    {
      key: 'name',
      header: 'Patient',
      sortValue: (r) => r.fullName,
      csvValue: (r) => r.fullName,
      render: (r) => (
        <div>
          <div className="font-semibold text-[#020B2D]">{r.fullName}</div>
          <div className="text-[11px] text-slate-500">
            {r.ageYears}y / {r.sex} · {r.city} ({r.pinCode})
          </div>
        </div>
      ),
    },
    {
      key: 'mobile',
      header: 'Mobile',
      csvValue: (r) => r.mobile,
      render: (r) => <span className="font-mono text-xs">{r.mobile}</span>,
    },
    {
      key: 'payer',
      header: 'Payer',
      sortValue: (r) => r.payerClass,
      csvValue: (r) => r.payerClass,
      render: (r) => <span className="uppercase text-xs font-semibold">{r.payerClass}</span>,
    },
    {
      key: 'abha',
      header: 'ABDM-Ready',
      csvValue: (r) => r.abhaNumber ?? '',
      render: (r) =>
        r.abhaNumber ? (
          <StatusChip tone="green" label={r.abhaNumber} />
        ) : (
          <span className="text-xs text-slate-400">Not linked</span>
        ),
    },
    {
      key: 'action',
      header: 'Record',
      align: 'right',
      render: (r) => (
        <Button variant="outline" size="sm" onClick={() => navigate(`/patients/${r.id}`)}>
          Patient 360
        </Button>
      ),
    },
  ];

  const mergeColumns: DataColumn<PatientMergeRequest>[] = [
    {
      key: 'time',
      header: 'Requested (IST)',
      sortValue: (r) => r.requestedAt,
      render: (r) => <span className="font-mono text-xs">{formatISTDateTime(r.requestedAt)}</span>,
    },
    {
      key: 'pair',
      header: 'Source -> Target',
      render: (r) => (
        <div className="text-xs">
          <div>
            <strong>{r.sourcePatientName}</strong>{' '}
            <span className="font-mono text-slate-500">({r.sourceUhid})</span>
          </div>
          <div className="text-slate-600">
            → <strong>{r.targetPatientName}</strong>{' '}
            <span className="font-mono text-slate-500">({r.targetUhid})</span>
          </div>
        </div>
      ),
    },
    {
      key: 'maker',
      header: 'Requested By',
      render: (r) => <span className="text-xs">{r.requestedByName}</span>,
    },
    {
      key: 'reason',
      header: 'Reason',
      render: (r) => <span className="text-xs text-slate-600">{r.reason}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <StatusChip
          tone={
            r.status === 'merged'
              ? 'green'
              : r.status === 'pending_approval'
              ? 'amber'
              : 'neutral'
          }
          label={r.status.replace('_', ' ')}
        />
      ),
    },
    {
      key: 'actions',
      header: 'Maker-Checker',
      align: 'right',
      render: (r) => (
        <div className="inline-flex items-center gap-2">
          {r.status === 'pending_approval' && can('patients.approve') && (
            <Button
              variant="primary"
              size="sm"
              leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
              onClick={() => {
                try {
                  api.patients.approveMerge(session, r.id);
                  setTick((x) => x + 1);
                  pushToast({
                    variant: 'success',
                    title: 'Patient Merge Approved',
                    message: 'Child records repointed; 30-day undo active.',
                  });
                } catch (err) {
                  pushToast({
                    variant: 'error',
                    title: 'Approval Blocked',
                    message: err instanceof Error ? err.message : '',
                  });
                }
              }}
            >
              Approve Merge
            </Button>
          )}
          {r.status === 'merged' && can('patients.approve') && (
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              onClick={() => {
                setUndoTarget(r);
                setUndoReason('');
              }}
            >
              Undo (30d)
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Patient Registration &amp; Directory</h1>
          <p className="text-xs text-slate-600">
            Quick &amp; full registration with phonetic duplicate detection, consent capture, and
            maker–checker merge governance.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
            <button
              type="button"
              onClick={() => setTab('directory')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                tab === 'directory' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Patients ({patients.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('merges')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 ${
                tab === 'merges' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              <GitMerge className="h-3.5 w-3.5" />
              Merge Queue ({merges.length})
            </button>
          </div>

          <Button
            variant="outline"
            leftIcon={<QrCode className="h-4 w-4" />}
            onClick={() => setScannerOpen(true)}
          >
            Scan Patient QR
          </Button>

          {can('patients.create') && (
            <Button
              variant="primary"
              leftIcon={<UserPlus className="h-4 w-4" />}
              onClick={() => setRegOpen(true)}
            >
              Register Patient
            </Button>
          )}
        </div>
      </div>

      {tab === 'directory' ? (
        <DataTable
          rows={patients}
          columns={patientColumns}
          keyField={(r) => r.id}
          searchText={(r) => `${r.uhid} ${r.fullName} ${r.mobile} ${r.abhaNumber ?? ''} ${r.city}`}
          searchPlaceholder="Search UHID, name, mobile, ABHA..."
          onRowClick={(r) => navigate(`/patients/${r.id}`)}
        />
      ) : (
        <DataTable
          rows={merges}
          columns={mergeColumns}
          keyField={(r) => r.id}
          searchText={(r) => `${r.sourcePatientName} ${r.targetPatientName} ${r.sourceUhid} ${r.targetUhid}`}
          emptyTitle="No merge requests"
          emptyDescription="Request a duplicate merge from any Patient 360 record."
        />
      )}

      <PatientRegistrationDrawer
        open={regOpen}
        onClose={() => setRegOpen(false)}
        onRegistered={(patient, openBooking) => {
          setRegOpen(false);
          setTick((x) => x + 1);
          if (openBooking) {
            navigate(`/opd/appointments?bookPatientId=${patient.id}`);
          } else {
            navigate(`/patients/${patient.id}`);
          }
        }}
      />

      <Modal
        open={Boolean(undoTarget)}
        onClose={() => setUndoTarget(null)}
        title="Undo Patient Merge (Within 30 Days)"
        subtitle={
          undoTarget ? `Restore ${undoTarget.sourceUhid} and revert repointed records` : undefined
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setUndoTarget(null)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                if (!undoTarget) return;
                try {
                  api.patients.undoMerge(session, undoTarget.id, undoReason);
                  setUndoTarget(null);
                  setTick((x) => x + 1);
                  pushToast({ variant: 'success', title: 'Merge undone & records restored' });
                } catch (err) {
                  pushToast({ variant: 'error', title: 'Undo failed', message: err instanceof Error ? err.message : '' });
                }
              }}
            >
              Confirm Undo Merge
            </Button>
          </>
        }
      >
        <Textarea
          label="Undo Reason (min 5 characters)"
          required
          rows={3}
          value={undoReason}
          onChange={(e) => setUndoReason(e.target.value)}
          placeholder="e.g. Verified two distinct patients with matching surname and mobile."
        />
      </Modal>

      <PatientQrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onSelectPatient={(patient) => navigate(`/patients/${patient.id}`)}
      />
    </div>
  );
}
