import { useMemo, useState } from 'react';
import { CheckCircle2, Flag } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { BreakGlassEvent } from '../../types/patient';
import { formatISTDateTime } from '../../utils/format';
import {
  Button,
  DataTable,
  Modal,
  StatusChip,
  Textarea,
  type DataColumn,
} from '../../components/ui';

export function BreakGlassQueuePage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [reviewTarget, setReviewTarget] = useState<BreakGlassEvent | null>(null);
  const [decision, setDecision] = useState<'approved' | 'flagged'>('approved');
  const [note, setNote] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const events = useMemo(() => {
    void tick;
    if (!session) return [];
    return api.breakGlass.list(session);
  }, [session, tick]);

  if (!session) return null;

  const openReview = (ev: BreakGlassEvent, dec: 'approved' | 'flagged') => {
    setReviewTarget(ev);
    setDecision(dec);
    setNote('');
    setErrMsg('');
  };

  const submitReview = () => {
    if (!reviewTarget) return;
    try {
      api.breakGlass.review(session, reviewTarget.id, decision, note);
      setReviewTarget(null);
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: `Break-glass marked ${decision}` });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Review failed');
    }
  };

  const columns: DataColumn<BreakGlassEvent>[] = [
    {
      key: 'time',
      header: 'Accessed (IST)',
      sortValue: (r) => r.accessedAt,
      csvValue: (r) => formatISTDateTime(r.accessedAt),
      render: (r) => <span className="font-mono text-xs">{formatISTDateTime(r.accessedAt)}</span>,
    },
    {
      key: 'actor',
      header: 'Clinician',
      sortValue: (r) => r.actorName,
      csvValue: (r) => `${r.actorName} (${r.actorRole})`,
      render: (r) => (
        <div>
          <div className="font-semibold text-[#020B2D]">{r.actorName}</div>
          <div className="text-[11px] text-slate-500">{r.actorRole}</div>
        </div>
      ),
    },
    {
      key: 'patient',
      header: 'Patient',
      csvValue: (r) => `${r.patientName} (${r.patientUhid})`,
      render: (r) => (
        <div>
          <div className="font-semibold">{r.patientName}</div>
          <div className="font-mono text-[11px] text-slate-500">{r.patientUhid}</div>
        </div>
      ),
    },
    {
      key: 'reason',
      header: 'Entered Justification',
      csvValue: (r) => r.reason,
      render: (r) => <div className="text-xs max-w-sm text-slate-700">{r.reason}</div>,
    },
    {
      key: 'status',
      header: 'Review Status',
      sortValue: (r) => r.status,
      csvValue: (r) => r.status,
      render: (r) => (
        <div>
          <StatusChip
            tone={r.status === 'approved' ? 'green' : r.status === 'pending_review' ? 'amber' : 'red'}
            label={r.status.replace('_', ' ')}
          />
          {r.reviewedBy && (
            <div className="mt-1 text-[11px] text-slate-500">
              {r.reviewedBy}: {r.reviewNote}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Review',
      align: 'right',
      render: (r) =>
        can('break_glass.approve') && r.status !== 'approved' ? (
          <div className="inline-flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />}
              onClick={() => openReview(r, 'approved')}
            >
              Approve
            </Button>
            {r.status === 'pending_review' && (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Flag className="h-3.5 w-3.5 text-red-700" />}
                onClick={() => openReview(r, 'flagged')}
              >
                Flag
              </Button>
            )}
          </div>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-[#020B2D]">Break-Glass Review Queue</h1>
        <p className="text-xs text-slate-600">
          Every emergency out-of-scope patient chart access requires clinical justification and
          Medical Superintendent review.
        </p>
      </div>

      <DataTable
        rows={events}
        columns={columns}
        keyField={(r) => r.id}
        searchText={(r) => `${r.actorName} ${r.patientName} ${r.patientUhid} ${r.reason}`}
        exportFilename="break-glass-events.csv"
      />

      <Modal
        open={Boolean(reviewTarget)}
        onClose={() => setReviewTarget(null)}
        title={decision === 'approved' ? 'Approve Break-Glass Access' : 'Flag Break-Glass Access'}
        subtitle={reviewTarget ? `${reviewTarget.actorName} -> ${reviewTarget.patientUhid}` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setReviewTarget(null)}>Cancel</Button>
            <Button
              variant={decision === 'approved' ? 'primary' : 'danger'}
              onClick={submitReview}
            >
              Confirm {decision}
            </Button>
          </>
        }
      >
        <Textarea
          label="Reviewer Note (min 5 characters)"
          required
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="e.g. Verified emergency transfer sheet from Surat branch."
          error={errMsg}
        />
      </Modal>
    </div>
  );
}
