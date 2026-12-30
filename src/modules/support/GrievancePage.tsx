import { useEffect, useRef, useState } from 'react';
import { Clock, Eye, MessageSquareWarning, Plus, RefreshCw, ThumbsUp } from 'lucide-react';
import { api, getDb } from '../../api';
import { flushSyncNow, pullServerSnapshot, subscribeCloudSync } from '../../api/cloudSync';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { GrievanceCategory, GrievanceTicket } from '../../types/support';
import { formatISTDateTime } from '../../utils/format';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';

type GrievanceTicketRow = GrievanceTicket & {
  patientUhid?: string;
  isSlaBreached: boolean;
  remainingMinutes: number;
};

export function GrievancePage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailTarget, setDetailTarget] = useState<GrievanceTicketRow | null>(null);
  const [resolveTarget, setResolveTarget] = useState<GrievanceTicket | null>(null);
  const [ackTarget, setAckTarget] = useState<GrievanceTicket | null>(null);
  const lastRemoteTickRef = useRef<number>(0);

  const [complainant, setComplainant] = useState('');
  const [mobile, setMobile] = useState('');
  const [category, setCategory] = useState<GrievanceCategory>('Billing');
  const [severity, setSeverity] = useState<GrievanceTicket['severity']>('medium');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [ownerId, setOwnerId] = useState('');

  const [resNote, setResNote] = useState('');
  const [rating, setRating] = useState('5');
  const [ackComment, setAckComment] = useState('');

  useEffect(() => {
    if (!session) return;
    let active = true;
    const unsubscribe = subscribeCloudSync((status) => {
      if (!active) return;
      if (status.remoteSyncTick !== lastRemoteTickRef.current) {
        lastRemoteTickRef.current = status.remoteSyncTick;
        setTick((n) => n + 1);
      }
    });
    if (session.sessionToken && !session.isDemoAccess) {
      void pullServerSnapshot(false).then((updated) => {
        if (active && updated) setTick((n) => n + 1);
      });
    }
    return () => {
      active = false;
      unsubscribe();
    };
  }, [session?.userId, session?.tenantId, session?.hospitalId, session?.sessionToken, session?.isDemoAccess]);

  if (!session) return null;
  const db = getDb();
  const ws = api.grievance.getWorkspace(session);
  const staff = db.users.filter((u) => u.tenantId === session.tenantId && u.isActive && u.deletedAt === null);

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      if (session.sessionToken && !session.isDemoAccess) {
        await pullServerSnapshot(false);
      }
      setTick((n) => n + 1);
    } finally {
      setRefreshing(false);
    }
  };

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      if (session.sessionToken && !session.isDemoAccess) {
        void flushSyncNow();
      }
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Grievance action failed', message: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <MessageSquareWarning className="h-5 w-5 text-amber-600" />
            Grievance &amp; Patient Feedback Desk
          </h1>
          <p className="text-xs text-slate-600">
            Category ownership, automated SLA escalation timers, resolution notes &amp; patient acknowledgement loop
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            isLoading={refreshing}
            leftIcon={<RefreshCw className="h-4 w-4" />}
            onClick={() => void handleManualRefresh()}
          >
            Refresh
          </Button>
          {can('grievance.update') && (
            <Button
              variant="outline"
              leftIcon={<Clock className="h-4 w-4" />}
              onClick={() =>
                runAction(() => {
                  const escalated = api.grievance.runSlaEscalationCheck(session);
                  if (escalated.length === 0) {
                    pushToast({ variant: 'info', title: 'No new SLA breaches to escalate' });
                  }
                }, 'SLA escalation sweep completed')
              }
            >
              Run SLA Escalation Check
            </Button>
          )}
          {can('grievance.create') && (
            <Button
              variant="primary"
              leftIcon={<Plus className="h-4 w-4" />}
              onClick={() => {
                setOwnerId(staff[0]?.id ?? session.userId);
                setCreateOpen(true);
              }}
            >
              Log Complaint / Feedback
            </Button>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200 text-left">
              <th className="p-3">Ticket #</th>
              <th className="p-3">Complainant &amp; Category</th>
              <th className="p-3">Owner</th>
              <th className="p-3">SLA Timer</th>
              <th className="p-3">Status &amp; Resolution</th>
              <th className="p-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.tickets.length === 0 && (
              <tr>
                <td colSpan={6} className="p-8 text-center text-slate-500">
                  No grievances or patient feedback tickets found for this hospital yet.
                </td>
              </tr>
            )}
            {ws.tickets.map((t) => (
              <tr
                key={t.id}
                onClick={() => setDetailTarget(t)}
                className={`cursor-pointer transition-colors hover:bg-slate-50 ${t.isSlaBreached ? 'bg-red-50/50 hover:bg-red-50/80' : ''}`}
              >
                <td className="p-3 font-mono font-semibold text-[#020B2D]">{t.ticketNumber}</td>
                <td className="p-3">
                  <div className="font-medium text-[#020B2D]">{t.subject}</div>
                  <div className="text-[11px] text-slate-500">
                    {t.complainantName}
                    {t.patientUhid ? ` (${t.patientUhid})` : ''} · {t.mobile} · {t.category} ({t.severity})
                  </div>
                </td>
                <td className="p-3">{t.ownerName}</td>
                <td className="p-3 font-mono text-[11px]">
                  {t.status === 'resolved' || t.status === 'acknowledged' ? (
                    <span className="text-emerald-700">Closed within workflow</span>
                  ) : t.isSlaBreached ? (
                    <span className="font-bold text-red-700">OVERDUE ({Math.abs(t.remainingMinutes)}m)</span>
                  ) : (
                    <span className="text-slate-700">{Math.max(0, Math.round(t.remainingMinutes / 60))}h left ({t.slaHours}h SLA)</span>
                  )}
                </td>
                <td className="p-3 space-y-1">
                  <StatusChip
                    tone={t.status === 'acknowledged' || t.status === 'resolved' ? 'green' : t.status === 'escalated' || t.isSlaBreached ? 'red' : 'amber'}
                    label={t.status}
                  />
                  {t.resolutionNote && <div className="text-[11px] text-slate-600">{t.resolutionNote}</div>}
                  {t.patientAcknowledged ? (
                    <div className="text-[11px] text-emerald-700 font-semibold">
                      Patient Ack: {t.patientRating ?? 5}/5 ★
                    </div>
                  ) : typeof t.patientRating === 'number' ? (
                    <div className="text-[11px] text-amber-700 font-semibold">
                      Rating: {t.patientRating}/5 ★
                    </div>
                  ) : null}
                </td>
                <td className="p-3 text-right whitespace-nowrap space-x-1.5" onClick={(e) => e.stopPropagation()}>
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<Eye className="h-3.5 w-3.5" />}
                    onClick={() => setDetailTarget(t)}
                  >
                    View
                  </Button>
                  {can('grievance.update') && t.status !== 'resolved' && t.status !== 'acknowledged' && (
                    <Button size="sm" variant="primary" onClick={() => setResolveTarget(t)}>
                      Resolve
                    </Button>
                  )}
                  {can('grievance.update') && t.status === 'resolved' && !t.patientAcknowledged && (
                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<ThumbsUp className="h-3.5 w-3.5" />}
                      onClick={() => setAckTarget(t)}
                    >
                      Patient Ack
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal
        open={Boolean(detailTarget)}
        onClose={() => setDetailTarget(null)}
        title={detailTarget ? `${detailTarget.ticketNumber} — Feedback & Grievance Details` : 'Ticket Details'}
        maxWidthClass="max-w-xl"
        footer={
          detailTarget ? (
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => setDetailTarget(null)}>Close</Button>
              {can('grievance.update') && detailTarget.status !== 'resolved' && detailTarget.status !== 'acknowledged' && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setResolveTarget(detailTarget);
                    setDetailTarget(null);
                  }}
                >
                  Resolve Ticket
                </Button>
              )}
              {can('grievance.update') && detailTarget.status === 'resolved' && !detailTarget.patientAcknowledged && (
                <Button
                  variant="outline"
                  leftIcon={<ThumbsUp className="h-3.5 w-3.5" />}
                  onClick={() => {
                    setAckTarget(detailTarget);
                    setDetailTarget(null);
                  }}
                >
                  Patient Ack
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {detailTarget && (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <div className="font-mono text-sm font-bold text-[#020B2D]">{detailTarget.ticketNumber}</div>
                <div className="text-[11px] text-slate-500">Submitted {formatISTDateTime(detailTarget.createdAt)}</div>
              </div>
              <StatusChip
                tone={
                  detailTarget.status === 'acknowledged' || detailTarget.status === 'resolved'
                    ? 'green'
                    : detailTarget.status === 'escalated' || detailTarget.isSlaBreached
                      ? 'red'
                      : 'amber'
                }
                label={detailTarget.status}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg bg-slate-50 border border-slate-200 p-3">
              <div>
                <div className="text-[11px] text-slate-500">Patient Name</div>
                <div className="font-semibold text-[#020B2D]">{detailTarget.complainantName}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Patient ID (UHID)</div>
                <div className="font-mono font-semibold text-[#020B2D]">{detailTarget.patientUhid || detailTarget.patientId || '—'}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Mobile</div>
                <div className="font-medium text-slate-800">{detailTarget.mobile || '—'}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Feedback Category</div>
                <div className="font-medium text-slate-800">{detailTarget.category} ({detailTarget.severity})</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Star Rating</div>
                <div className="font-semibold text-amber-600">
                  {typeof detailTarget.patientRating === 'number' ? `${detailTarget.patientRating}/5 ★` : 'Not rated'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Assigned Owner &amp; SLA</div>
                <div className="font-medium text-slate-800">{detailTarget.ownerName} ({detailTarget.slaHours}h SLA)</div>
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Subject</div>
              <div className="font-semibold text-sm text-[#020B2D]">{detailTarget.subject}</div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Comments</div>
              <div className="rounded-lg border border-slate-200 bg-white p-3 text-slate-800 whitespace-pre-wrap">
                {detailTarget.description || detailTarget.patientFeedbackComment || '—'}
              </div>
            </div>

            {detailTarget.escalationReason && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">
                <div className="font-semibold">Escalation Note (Level {detailTarget.escalationLevel})</div>
                <div className="mt-0.5">{detailTarget.escalationReason}</div>
              </div>
            )}

            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Resolution Notes</div>
              {detailTarget.resolutionNote ? (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900 space-y-1">
                  <div className="whitespace-pre-wrap">{detailTarget.resolutionNote}</div>
                  <div className="text-[11px] text-emerald-700">
                    Resolved by {detailTarget.resolvedByName || 'Hospital Staff'}
                    {detailTarget.resolvedAt ? ` · ${formatISTDateTime(detailTarget.resolvedAt)}` : ''}
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-slate-300 p-3 text-slate-500">
                  No resolution notes added yet.
                </div>
              )}
            </div>

            {detailTarget.patientAcknowledged && (
              <div className="text-[11px] text-emerald-700 font-semibold">
                Patient acknowledged resolution
                {detailTarget.patientAcknowledgedAt ? ` on ${formatISTDateTime(detailTarget.patientAcknowledgedAt)}` : ''}
                {typeof detailTarget.patientRating === 'number' ? ` · ${detailTarget.patientRating}/5 ★` : ''}
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Log Grievance / Feedback">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Complainant Name" value={complainant} onChange={(e) => setComplainant(e.target.value)} />
            <Input label="Mobile" value={mobile} onChange={(e) => setMobile(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Select label="Category" value={category} onChange={(e) => setCategory(e.target.value as GrievanceCategory)}>
              <option value="Billing">Billing</option>
              <option value="Clinical Care">Clinical Care</option>
              <option value="Waiting Time">Waiting Time</option>
              <option value="Housekeeping">Housekeeping</option>
              <option value="Staff Behaviour">Staff Behaviour</option>
              <option value="Food/Dietary">Food/Dietary</option>
              <option value="Other">Other</option>
            </Select>
            <Select label="Severity (SLA)" value={severity} onChange={(e) => setSeverity(e.target.value as GrievanceTicket['severity'])}>
              <option value="critical">Critical (4h SLA)</option>
              <option value="high">High (12h SLA)</option>
              <option value="medium">Medium (24h SLA)</option>
              <option value="low">Low (48h SLA)</option>
            </Select>
          </div>
          <Select label="Assigned Owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
            {staff.map((u) => <option key={u.id} value={u.id}>{u.fullName} ({u.designation})</option>)}
          </Select>
          <Input label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <Input label="Details" value={description} onChange={(e) => setDescription(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.grievance.createTicket(session, {
                    complainantName: complainant,
                    mobile,
                    category,
                    severity,
                    subject,
                    description,
                    ownerId,
                  });
                  setCreateOpen(false);
                  setSubject('');
                  setDescription('');
                }, 'Grievance ticket logged')
              }
            >
              Create Ticket
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={Boolean(resolveTarget)} onClose={() => setResolveTarget(null)} title={`Resolve ${resolveTarget?.ticketNumber ?? ''}`}>
        {resolveTarget && (
          <div className="space-y-3">
            <Input label="Resolution Note (min 5 chars)" value={resNote} onChange={(e) => setResNote(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setResolveTarget(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.grievance.resolveTicket(session, resolveTarget.id, resNote);
                    setResolveTarget(null);
                    setResNote('');
                  }, 'Grievance resolved')
                }
              >
                Mark Resolved
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={Boolean(ackTarget)} onClose={() => setAckTarget(null)} title={`Patient Acknowledgement — ${ackTarget?.ticketNumber ?? ''}`}>
        {ackTarget && (
          <div className="space-y-3">
            <Select label="Satisfaction Rating" value={rating} onChange={(e) => setRating(e.target.value)}>
              <option value="5">5 - Fully Satisfied</option>
              <option value="4">4 - Satisfied</option>
              <option value="3">3 - Acceptable</option>
              <option value="2">2 - Partially Resolved</option>
              <option value="1">1 - Unsatisfied</option>
            </Select>
            <Input label="Patient Comment (Optional)" value={ackComment} onChange={(e) => setAckComment(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setAckTarget(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.grievance.acknowledgeResolution(session, ackTarget.id, Number(rating), ackComment);
                    setAckTarget(null);
                    setAckComment('');
                  }, 'Patient acknowledgement recorded')
                }
              >
                Confirm Acknowledgement
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
