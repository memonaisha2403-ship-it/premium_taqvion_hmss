import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { api } from '../../api';
import { subscribeCloudSync } from '../../api/cloudSync';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { LabDiagnosticResult } from '../../types/emr';
import { formatISTDateTime } from '../../utils/format';
import { Button, Modal, StatusChip, Textarea } from '../../components/ui';

export function ResultsInboxPage() {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);
  const pushToast = useToastStore((s) => s.push);
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const [tick, setTick] = useState(0);
  const [ackTarget, setAckTarget] = useState<LabDiagnosticResult | null>(null);
  const [ackNote, setAckNote] = useState('');

  useEffect(() => {
    let lastTick = 0;
    return subscribeCloudSync((sync) => {
      if (sync.remoteSyncTick !== lastTick) {
        lastTick = sync.remoteSyncTick;
        setTick((t) => t + 1);
      }
    });
  }, []);

  const results = useMemo(() => {
    void tick;
    if (!session) return [];
    return api.emr.listResults(session, filter === 'pending');
  }, [session, filter, tick]);

  if (!session) return null;

  const handleAcknowledge = () => {
    if (!ackTarget) return;
    try {
      api.emr.acknowledgeResult(session, ackTarget.id, ackNote);
      setAckTarget(null);
      setAckNote('');
      pushToast({ variant: 'success', title: 'Diagnostic result acknowledged & audited' });
      setTick((t) => t + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Acknowledgement required', message: err instanceof Error ? err.message : '' });
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Clinical Results Inbox</h1>
          <p className="text-xs text-slate-600">
            Review released laboratory &amp; imaging reports. Critical values require explicit acknowledgement and action notes.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          <button
            type="button"
            onClick={() => setFilter('pending')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              filter === 'pending' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Pending Acknowledgement
          </button>
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              filter === 'all' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            All Results
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {results.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
            No pending results in inbox.
          </div>
        ) : (
          results.map((r) => (
            <div
              key={r.id}
              className={`rounded-xl border p-4 flex flex-wrap items-start justify-between gap-4 ${
                r.isCritical && !r.acknowledgedAt
                  ? 'border-red-300 bg-red-50'
                  : 'border-slate-200 bg-white'
              }`}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  {r.isCritical && <AlertTriangle className="h-4 w-4 text-red-700" />}
                  <span className="text-sm font-bold text-[#020B2D]">{r.testName}</span>
                  <StatusChip tone={r.isCritical ? 'red' : 'blue'} label={r.isCritical ? 'CRITICAL VALUE' : r.resultStatus} />
                  {r.acknowledgedAt && <StatusChip tone="green" label="Acknowledged" />}
                </div>
                <div className="text-xs text-slate-700">
                  Patient:{' '}
                  <button
                    type="button"
                    onClick={() => navigate(`/patients/${r.patientId}`)}
                    className="font-bold text-[#020B2D] hover:underline cursor-pointer"
                  >
                    {r.patientName} ({r.patientUhid})
                  </button>{' '}
                  · Reported by {r.reportedByName} on {formatISTDateTime(r.reportedAt)}
                </div>
                <div className={`text-xs font-semibold ${r.isCritical ? 'text-red-900' : 'text-[#020B2D]'}`}>
                  Result: {r.resultSummary}
                  {r.referenceRange ? ` (Ref: ${r.referenceRange})` : ''}
                </div>
                {r.acknowledgedAt && (
                  <div className="text-[11px] text-emerald-800">
                    Acknowledged by {r.acknowledgedByName} at {formatISTDateTime(r.acknowledgedAt)} — &ldquo;{r.acknowledgementNote}&rdquo;
                  </div>
                )}
              </div>

              {!r.acknowledgedAt && (
                <Button
                  variant={r.isCritical ? 'danger' : 'primary'}
                  size="sm"
                  leftIcon={<CheckCircle2 className="h-4 w-4" />}
                  onClick={() => {
                    setAckTarget(r);
                    setAckNote(r.isCritical ? '' : 'Reviewed; clinical correlation OK');
                  }}
                >
                  {r.isCritical ? 'Acknowledge Critical Result' : 'Acknowledge'}
                </Button>
              )}
            </div>
          ))
        )}
      </div>

      <Modal
        open={Boolean(ackTarget)}
        onClose={() => setAckTarget(null)}
        title={ackTarget?.isCritical ? 'Acknowledge Critical Result' : 'Acknowledge Diagnostic Result'}
        subtitle={ackTarget ? `${ackTarget.testName} — ${ackTarget.patientName}` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setAckTarget(null)}>Cancel</Button>
            <Button variant={ackTarget?.isCritical ? 'danger' : 'primary'} onClick={handleAcknowledge}>
              Confirm &amp; Log Acknowledgement
            </Button>
          </>
        }
      >
        {ackTarget && (
          <div className="space-y-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <strong>Value:</strong> {ackTarget.resultSummary}
            </div>
            <Textarea
              label="Clinical Action / Acknowledgement Note *"
              rows={3}
              value={ackNote}
              onChange={(e) => setAckNote(e.target.value)}
              placeholder="e.g. Patient contacted immediately; referred to ER / repeat ECG ordered"
            />
          </div>
        )}
      </Modal>
    </div>
  );
}
