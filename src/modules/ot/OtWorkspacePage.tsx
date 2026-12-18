import { useMemo, useState } from 'react';
import { CalendarClock, ClipboardCheck, Plus, ShieldAlert } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { OtBookingStatus } from '../../types/erIcuOtRad';
import { Button, Input, Modal, Select, StatusChip, type StatusTone } from '../../components/ui';
import { OtCaseModal } from './OtCaseModal';

const OT_TONE: Record<OtBookingStatus, StatusTone> = {
  requested: 'neutral',
  approved: 'blue',
  pre_op_ready: 'amber',
  in_theatre: 'red',
  recovery: 'amber',
  completed: 'green',
  cancelled: 'neutral',
  postponed: 'amber',
};

export function OtWorkspacePage() {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showBook, setShowBook] = useState(false);

  // Booking form
  const today = new Date().toISOString().slice(0, 10);
  const [patientId, setPatientId] = useState('');
  const [procedureName, setProcedureName] = useState('');
  const [specialty, setSpecialty] = useState('Orthopaedics');
  const [otRoomId, setOtRoomId] = useState('');
  const [schedDate, setSchedDate] = useState(today);
  const [startTime, setStartTime] = useState('10:00');
  const [endTime, setEndTime] = useState('11:30');
  const [surgeonId, setSurgeonId] = useState('');
  const [anaesthetistId, setAnaesthetistId] = useState('');
  const [nurseId, setNurseId] = useState('');
  const [equipmentTag, setEquipmentTag] = useState('C-Arm Fluoroscopy');
  const [isEmergency, setIsEmergency] = useState(false);
  const [allowOverride, setAllowOverride] = useState(false);
  const [consentVerified, setConsentVerified] = useState(true);

  const data = useMemo(() => {
    if (!session) return null;
    const board = api.ot.getBoard(session);
    const patients = can('patients.view') ? api.patients.search(session, '') : [];
    const roster = api.ipd.listStaffRoster(session);
    const doctors = roster.filter((u) => u.roleCodes.some((c) => c === 'doctor' || c === 'resident'));
    const nurses = roster.filter((u) => u.roleCodes.includes('nurse'));
    return { board, patients, doctors, nurses };
  }, [session, tick, can]);

  if (!session || !data) return null;
  const refresh = () => setTick((t) => t + 1);

  const selectedBooking = data.board.bookings.find((b) => b.id === selectedId) ?? null;

  const handleBook = (e: React.FormEvent) => {
    e.preventDefault();
    const pid = patientId || data.patients[0]?.id;
    const rid = otRoomId || data.board.rooms[0]?.id;
    const sid = surgeonId || data.doctors[0]?.id;
    const aid = anaesthetistId || data.doctors[1]?.id || data.doctors[0]?.id;
    if (!pid || !rid || !sid || !aid) return;
    try {
      const b = api.ot.bookSurgery(session, {
        patientId: pid,
        procedureName,
        specialty,
        otRoomId: rid,
        scheduledDate: schedDate,
        startTime,
        endTime,
        isEmergency,
        allowEmergencyOverride: isEmergency && allowOverride,
        surgeonId: sid,
        anaesthetistId: aid,
        nurseIds: nurseId ? [nurseId] : [],
        equipmentTags: equipmentTag ? [equipmentTag] : [],
        consentVerified,
      });
      toast.success(`${b.isEmergency ? 'Emergency OT Inserted' : 'Booked'} ${b.otNumber} in ${b.otRoomName}.`);
      setShowBook(false);
      setProcedureName('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Operation Theatre (OT)</h1>
          <p className="text-xs text-slate-600">
            5-Resource Conflict Detection · Emergency Insertion · WHO Safety Checklist Gate · Swab Counts &amp; Single-Post Stock/Billing
          </p>
        </div>
        {can('ot.create') && (
          <Button
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => {
              setOtRoomId(data.board.rooms[0]?.id ?? '');
              setSurgeonId(data.doctors[0]?.id ?? '');
              setAnaesthetistId(data.doctors[1]?.id ?? data.doctors[0]?.id ?? '');
              setNurseId(data.nurses[0]?.id ?? '');
              setShowBook(true);
            }}
          >
            Book OT / Emergency Insert
          </Button>
        )}
      </div>

      {/* OT Rooms Live Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {data.board.rooms.map((room) => {
          const activeCase = data.board.bookings.find((b) => b.otRoomId === room.id && b.status === 'in_theatre');
          const roomCases = data.board.bookings.filter((b) => b.otRoomId === room.id && b.status !== 'cancelled' && b.status !== 'completed');
          return (
            <div key={room.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-[#020B2D]">{room.name}</div>
                  <div className="text-[11px] text-slate-500">{room.specialty} · {roomCases.length} active case(s)</div>
                </div>
                {activeCase ? (
                  <StatusChip tone="red" label="IN SURGERY" />
                ) : room.isEmergencyDedicated ? (
                  <StatusChip tone="amber" label="EMERGENCY STANDBY" />
                ) : (
                  <StatusChip tone="green" label="OPEN" />
                )}
              </div>
              {activeCase && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-900">
                  <strong>{activeCase.procedureName}</strong> · {activeCase.patientName} ({activeCase.surgeonName})
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* OT Schedule Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
            <tr>
              <th className="px-3 py-2.5">OT # &amp; Slot</th>
              <th className="px-3 py-2.5">Patient &amp; Procedure</th>
              <th className="px-3 py-2.5">Team &amp; Equipment</th>
              <th className="px-3 py-2.5">WHO Gate &amp; Consumables</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5 text-right">Workspace</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.board.bookings.map((b) => (
              <tr key={b.id}>
                <td className="px-3 py-2.5">
                  <div className="font-mono font-bold text-[#020B2D]">{b.otNumber}</div>
                  <div className="text-[11px] tabular-nums text-slate-600 flex items-center gap-1">
                    <CalendarClock className="h-3 w-3" /> {b.scheduledDate} · {b.startTime}–{b.endTime}
                  </div>
                  <div className="text-[11px] text-slate-500">{b.otRoomName}</div>
                </td>
                <td className="px-3 py-2.5">
                  <div className="font-bold text-[#020B2D]">
                    {b.procedureName} {b.isEmergency && <span className="text-red-700 font-bold">· EMERGENCY</span>}
                  </div>
                  <div className="text-[11px] text-slate-600">{b.patientName} ({b.patientUhid})</div>
                </td>
                <td className="px-3 py-2.5 text-[11px] text-slate-600">
                  <div>Surgeon: <strong>{b.surgeonName}</strong> · Anaesth: {b.anaesthetistName}</div>
                  <div>
                    Nurses: {b.nurseNames.join(', ') || 'Unassigned'} · Equip: {b.equipmentTags.join(', ') || 'Standard'}
                  </div>
                </td>
                <td className="px-3 py-2.5 text-[11px]">
                  <div>
                    WHO: {b.whoChecklist.signInDone ? 'Sign-In ✓' : 'Sign-In —'} ·{' '}
                    <span className={b.whoChecklist.timeOutDone ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                      {b.whoChecklist.timeOutDone ? 'Time-Out ✓' : 'Time-Out Pending'}
                    </span>
                  </div>
                  <div className="text-slate-500">
                    {b.consumablesPosted ? 'Stock & Billing Posted ✓' : 'Consumables not posted'}
                  </div>
                </td>
                <td className="px-3 py-2.5">
                  <StatusChip tone={OT_TONE[b.status]} label={b.status.replace('_', ' ').toUpperCase()} />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <Button size="sm" variant="primary" leftIcon={<ClipboardCheck className="h-3.5 w-3.5" />} onClick={() => setSelectedId(b.id)}>
                    Open OT Case
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Book Surgery Modal */}
      <Modal
        open={showBook}
        onClose={() => setShowBook(false)}
        title="Schedule Operation Theatre Case"
        subtitle="Detects scheduling conflicts across OT Room, Surgeon, Anaesthetist, OT Nurse & Equipment"
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleBook} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Patient"
              value={patientId || data.patients[0]?.id || ''}
              onChange={(e) => setPatientId(e.target.value)}
              options={data.patients.map((p) => ({ value: p.id, label: `${p.fullName} · ${p.uhid}` }))}
            />
            <Select
              label="OT Room"
              value={otRoomId || data.board.rooms[0]?.id || ''}
              onChange={(e) => setOtRoomId(e.target.value)}
              options={data.board.rooms.map((r) => ({ value: r.id, label: r.name }))}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <Input label="Surgical Procedure" required value={procedureName} onChange={(e) => setProcedureName(e.target.value)} placeholder="e.g., Appendicectomy / ORIF Distal Radius" />
            </div>
            <Input label="Specialty" value={specialty} onChange={(e) => setSpecialty(e.target.value)} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Input label="Date" type="date" value={schedDate} onChange={(e) => setSchedDate(e.target.value)} />
            <Input label="Start Time" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            <Input label="End Time" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Primary Surgeon"
              value={surgeonId || data.doctors[0]?.id || ''}
              onChange={(e) => setSurgeonId(e.target.value)}
              options={data.doctors.map((d) => ({ value: d.id, label: `${d.fullName} (${d.departmentName})` }))}
            />
            <Select
              label="Anaesthetist"
              value={anaesthetistId || data.doctors[1]?.id || ''}
              onChange={(e) => setAnaesthetistId(e.target.value)}
              options={data.doctors.map((d) => ({ value: d.id, label: d.fullName }))}
            />
            <Select
              label="Scrub / OT Nurse"
              value={nurseId}
              onChange={(e) => setNurseId(e.target.value)}
              placeholderOption="None assigned"
              options={data.nurses.map((n) => ({ value: n.id, label: n.fullName }))}
            />
            <Select
              label="Reserved OT Equipment"
              value={equipmentTag}
              onChange={(e) => setEquipmentTag(e.target.value)}
              placeholderOption="Standard OT Setup Only"
              options={data.board.equipmentCatalog.map((eq) => ({ value: eq, label: eq }))}
            />
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
            <label className="flex items-center gap-2 font-semibold text-red-700 cursor-pointer">
              <input type="checkbox" checked={isEmergency} onChange={(e) => setIsEmergency(e.target.checked)} />
              <ShieldAlert className="h-3.5 w-3.5" /> Emergency OT Insertion (Auto-Approved Priority)
            </label>
            {isEmergency && (
              <label className="flex items-center gap-2 text-slate-700 cursor-pointer pl-5">
                <input type="checkbox" checked={allowOverride} onChange={(e) => setAllowOverride(e.target.checked)} />
                Allow Emergency Override of Elective Slot Conflicts
              </label>
            )}
            <label className="flex items-center gap-2 text-[#020B2D] cursor-pointer">
              <input type="checkbox" checked={consentVerified} onChange={(e) => setConsentVerified(e.target.checked)} />
              Surgical Consent Verified
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setShowBook(false)}>Cancel</Button>
            <Button type="submit" variant="primary">Schedule OT Slot</Button>
          </div>
        </form>
      </Modal>

      <OtCaseModal
        open={Boolean(selectedBooking)}
        booking={selectedBooking}
        surgicalItems={data.board.surgicalItems}
        storeBatches={data.board.storeBatches}
        onClose={() => setSelectedId(null)}
        onUpdated={refresh}
      />
    </div>
  );
}
