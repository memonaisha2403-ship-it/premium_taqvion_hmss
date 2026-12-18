import { useState } from 'react';
import { Clock, MessageSquareWarning, Plus, ThumbsUp } from 'lucide-react';
import { api, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { GrievanceCategory, GrievanceTicket } from '../../types/support';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';

export function GrievancePage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [resolveTarget, setResolveTarget] = useState<GrievanceTicket | null>(null);
  const [ackTarget, setAckTarget] = useState<GrievanceTicket | null>(null);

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

  if (!session) return null;
  const db = getDb();
  const ws = api.grievance.getWorkspace(session);
  const staff = db.users.filter((u) => u.tenantId === session.tenantId && u.isActive && u.deletedAt === null);

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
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
            {ws.tickets.map((t) => (
              <tr key={t.id} className={t.isSlaBreached ? 'bg-red-50/50' : ''}>
                <td className="p-3 font-mono font-semibold text-[#020B2D]">{t.ticketNumber}</td>
                <td className="p-3">
                  <div className="font-medium text-[#020B2D]">{t.subject}</div>
                  <div className="text-[11px] text-slate-500">
                    {t.complainantName} ({t.mobile}) · {t.category} ({t.severity})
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
                  {t.patientAcknowledged && (
                    <div className="text-[11px] text-emerald-700 font-semibold">
                      Patient Ack: {t.patientRating}/5 ★
                    </div>
                  )}
                </td>
                <td className="p-3 text-right space-x-1.5">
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
