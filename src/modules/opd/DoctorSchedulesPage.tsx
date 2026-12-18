import { useMemo, useState } from 'react';
import { CalendarOff, Plus, Save } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { DayOfWeek, DoctorSchedule } from '../../types/opd';
import { Button, DatePicker, Input, Modal, Select, StatusChip } from '../../components/ui';

const ALL_DAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function DoctorSchedulesPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [leaveModal, setLeaveModal] = useState(false);
  const [lvDoctorId, setLvDoctorId] = useState('');
  const [lvDate, setLvDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [lvKind, setLvKind] = useState<'leave' | 'holiday'>('leave');
  const [lvReason, setLvReason] = useState('');

  const { schedules, leaves } = useMemo(() => {
    void tick;
    if (!session) return { schedules: [], leaves: [] };
    return {
      schedules: api.opd.getSchedules(session),
      leaves: api.opd.listLeaves(session),
    };
  }, [session, tick]);

  if (!session) return null;

  const handleAddLeave = () => {
    const sch = schedules.find((s) => s.doctorId === (lvDoctorId || schedules[0]?.doctorId));
    if (!sch) return;
    try {
      api.opd.addLeave(session, {
        doctorId: sch.doctorId,
        doctorName: sch.doctorName,
        date: lvDate,
        kind: lvKind,
        reason: lvReason,
      });
      setLeaveModal(false);
      setLvReason('');
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: `${lvKind} saved for ${lvDate}` });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Doctor Schedules, Leaves &amp; Follow-up Rules</h1>
          <p className="text-xs text-slate-600">
            Configure OPD sessions, slot length, overbook limit, and follow-up free window days per
            doctor.
          </p>
        </div>
        {can('appointments.update') && (
          <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setLeaveModal(true)}>
            Add Leave / Holiday
          </Button>
        )}
      </div>

      <div className="space-y-4">
        {schedules.map((sch) => (
          <ScheduleCard
            key={sch.id}
            schedule={sch}
            canEdit={can('appointments.update')}
            onSave={(patch) => {
              api.opd.saveSchedule(session, sch.id, patch);
              setTick((x) => x + 1);
              pushToast({ variant: 'success', title: `Updated ${sch.doctorName} schedule` });
            }}
          />
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-[#020B2D]">
          <CalendarOff className="h-4 w-4" />
          <span>Scheduled Doctor Leaves &amp; Holidays</span>
        </div>
        {leaves.length === 0 ? (
          <p className="text-xs text-slate-500">No upcoming leaves or holidays recorded.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {leaves.map((l) => (
              <div key={l.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div>
                  <span className="font-mono font-bold text-[#020B2D]">{l.date}</span> ·{' '}
                  <strong>{l.doctorName}</strong> — {l.reason}
                </div>
                <StatusChip tone={l.kind === 'holiday' ? 'blue' : 'amber'} label={l.kind} />
              </div>
            ))}
          </div>
        )}
      </div>

      <Modal
        open={leaveModal}
        onClose={() => setLeaveModal(false)}
        title="Schedule Doctor Leave or Hospital Holiday"
        footer={
          <>
            <Button variant="outline" onClick={() => setLeaveModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleAddLeave}>Save</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            label="Doctor"
            value={lvDoctorId || schedules[0]?.doctorId || ''}
            onChange={(e) => setLvDoctorId(e.target.value)}
            options={schedules.map((s) => ({ value: s.doctorId, label: s.doctorName }))}
          />
          <DatePicker label="Date" value={lvDate} onChange={(e) => setLvDate(e.target.value)} />
          <Select
            label="Type"
            value={lvKind}
            onChange={(e) => setLvKind(e.target.value as 'leave' | 'holiday')}
            options={[
              { value: 'leave', label: 'Doctor Leave' },
              { value: 'holiday', label: 'Hospital Public Holiday (All Doctors)' },
            ]}
          />
          <Input
            label="Reason"
            required
            value={lvReason}
            onChange={(e) => setLvReason(e.target.value)}
            placeholder="e.g. CME Conference / Diwali Holiday"
          />
        </div>
      </Modal>
    </div>
  );
}

function ScheduleCard({
  schedule,
  canEdit,
  onSave,
}: {
  schedule: DoctorSchedule;
  canEdit: boolean;
  onSave: (patch: Partial<DoctorSchedule>) => void;
}) {
  const [days, setDays] = useState<DayOfWeek[]>(schedule.workingDays);
  const [slotLen, setSlotLen] = useState(schedule.slotLengthMinutes);
  const [overbook, setOverbook] = useState(schedule.overbookLimit);
  const [freeDays, setFreeDays] = useState(schedule.followUpFreeDays);
  const [room, setRoom] = useState(schedule.roomNumber);

  const toggleDay = (d: DayOfWeek) => {
    setDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]));
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#020B2D]">{schedule.doctorName}</h3>
          <p className="text-xs text-slate-500">
            {schedule.departmentName} · Sessions:{' '}
            {schedule.sessions.map((s) => `${s.label} (${s.startTime}–${s.endTime})`).join(', ')}
          </p>
        </div>
        {canEdit && (
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Save className="h-3.5 w-3.5" />}
            onClick={() =>
              onSave({
                workingDays: days,
                slotLengthMinutes: slotLen,
                overbookLimit: overbook,
                followUpFreeDays: freeDays,
                roomNumber: room,
              })
            }
          >
            Save Schedule
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {ALL_DAYS.map((d) => (
          <button
            key={d}
            type="button"
            disabled={!canEdit}
            onClick={() => toggleDay(d)}
            className={`px-2.5 py-1 rounded-md text-xs font-semibold border cursor-pointer ${
              days.includes(d)
                ? 'bg-[#020B2D] text-white border-[#020B2D]'
                : 'bg-white text-slate-500 border-slate-200'
            }`}
          >
            {d}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Input
          label="Room"
          value={room}
          disabled={!canEdit}
          onChange={(e) => setRoom(e.target.value)}
        />
        <Input
          label="Slot Length (min)"
          type="number"
          min={5}
          max={60}
          value={slotLen}
          disabled={!canEdit}
          onChange={(e) => setSlotLen(Number(e.target.value) || 15)}
        />
        <Input
          label="Overbook Limit / Slot"
          type="number"
          min={0}
          max={5}
          value={overbook}
          disabled={!canEdit}
          onChange={(e) => setOverbook(Number(e.target.value) || 0)}
        />
        <Input
          label="Follow-up Free Window (Days)"
          type="number"
          min={0}
          max={30}
          value={freeDays}
          disabled={!canEdit}
          onChange={(e) => setFreeDays(Number(e.target.value) || 0)}
        />
      </div>
    </div>
  );
}
