import { useMemo, useState } from 'react';
import {
  Building2,
  CalendarClock,
  CalendarDays,
  ClipboardCheck,
  Edit3,
  Plus,
  Printer,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type {
  OtBooking,
  OtBookingStatus,
  OtRoom,
  OtRoomStatus,
  OtRoomType,
} from '../../types/erIcuOtRad';
import {
  Button,
  Input,
  Modal,
  PrintPreview,
  Select,
  StatusChip,
  Textarea,
  type StatusTone,
} from '../../components/ui';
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

const ROOM_TONE: Record<OtRoomStatus, StatusTone> = {
  available: 'green',
  occupied: 'red',
  maintenance: 'amber',
  inactive: 'neutral',
};

const OT_TYPES: OtRoomType[] = [
  'General',
  'Modular',
  'Emergency',
  'Cardiac',
  'Orthopedic',
  'Neuro',
  'Obstetric',
  'Other',
];

export function OtWorkspacePage() {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<'schedule' | 'rooms'>('schedule');
  const [viewMode, setViewMode] = useState<'table' | 'daily' | 'weekly'>('table');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | OtBookingStatus>('all');
  const [roomFilter, setRoomFilter] = useState<'all' | OtRoomStatus>('all');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showBook, setShowBook] = useState(false);
  const [printScheduleOpen, setPrintScheduleOpen] = useState(false);
  const [printSlipBooking, setPrintSlipBooking] = useState<OtBooking | null>(null);

  // Room Master Modal state
  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<OtRoom | null>(null);
  const [rName, setRName] = useState('');
  const [rCode, setRCode] = useState('');
  const [rSpecialty, setRSpecialty] = useState('General Surgery');
  const [rDept, setRDept] = useState('Operation Theatre');
  const [rFloor, setRFloor] = useState('2nd Floor');
  const [rCapacity, setRCapacity] = useState('1');
  const [rType, setRType] = useState<OtRoomType>('General');
  const [rEquip, setREquip] = useState('');
  const [rStaff, setRStaff] = useState('');
  const [rStatus, setRStatus] = useState<OtRoomStatus>('available');
  const [rNotes, setRNotes] = useState('');
  const [confirmDeleteRoom, setConfirmDeleteRoom] = useState<OtRoom | null>(null);

  // Booking form
  const today = new Date().toISOString().slice(0, 10);
  const [calendarDate, setCalendarDate] = useState(today);
  const [patientId, setPatientId] = useState('');
  const [procedureName, setProcedureName] = useState('');
  const [specialty, setSpecialty] = useState('Orthopaedics');
  const [otRoomId, setOtRoomId] = useState('');
  const [schedDate, setSchedDate] = useState(today);
  const [startTime, setStartTime] = useState('10:00');
  const [endTime, setEndTime] = useState('11:30');
  const [priority, setPriority] = useState<'routine' | 'urgent' | 'emergency'>('routine');
  const [preOpInstructions, setPreOpInstructions] = useState('');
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
    const letterhead = api.ot.getLetterhead(session);
    const patients = can('patients.view') ? api.patients.search(session, '') : [];
    const roster = api.ipd.listStaffRoster(session);
    const doctors = roster.filter((u) => u.roleCodes.some((c) => c === 'doctor' || c === 'resident'));
    const nurses = roster.filter((u) => u.roleCodes.includes('nurse'));
    return { board, letterhead, patients, doctors, nurses };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, tick, can]);

  if (!session || !data) return null;
  const refresh = () => setTick((t) => t + 1);

  const getEffectiveRoomStatus = (room: OtRoom): OtRoomStatus => {
    if (room.isActive === false || room.status === 'inactive') return 'inactive';
    if (room.status === 'maintenance') return 'maintenance';
    const hasInTheatre = data.board.bookings.some(
      (b) => b.otRoomId === room.id && b.status === 'in_theatre'
    );
    if (hasInTheatre) return 'occupied';
    return room.status ?? 'available';
  };

  const roomsWithStatus = data.board.rooms.map((room) => ({
    room,
    effectiveStatus: getEffectiveRoomStatus(room),
    activeCases: data.board.bookings.filter(
      (b) => b.otRoomId === room.id && b.status !== 'cancelled' && b.status !== 'completed'
    ).length,
    totalCases: data.board.bookings.filter((b) => b.otRoomId === room.id).length,
  }));

  const availableBookableRooms = roomsWithStatus.filter(
    (x) => x.effectiveStatus !== 'inactive' && x.effectiveStatus !== 'maintenance'
  );

  // KPI metrics
  const totalRooms = roomsWithStatus.length;
  const availableCount = roomsWithStatus.filter((r) => r.effectiveStatus === 'available').length;
  const occupiedCount = roomsWithStatus.filter((r) => r.effectiveStatus === 'occupied').length;
  const maintenanceCount = roomsWithStatus.filter((r) => r.effectiveStatus === 'maintenance').length;
  const todaysOps = data.board.bookings.filter((b) => b.scheduledDate === today && b.status !== 'cancelled').length;
  const upcomingOps = data.board.bookings.filter(
    (b) => b.scheduledDate >= today && ['requested', 'approved', 'pre_op_ready'].includes(b.status)
  ).length;
  const completedOps = data.board.bookings.filter((b) => b.status === 'completed').length;
  const cancelledOps = data.board.bookings.filter((b) => b.status === 'cancelled').length;

  const q = search.trim().toLowerCase();
  const filteredBookings = data.board.bookings.filter((b) => {
    const matchStatus = statusFilter === 'all' || b.status === statusFilter;
    const matchQ =
      !q ||
      b.otNumber.toLowerCase().includes(q) ||
      b.patientName.toLowerCase().includes(q) ||
      b.patientUhid.toLowerCase().includes(q) ||
      b.procedureName.toLowerCase().includes(q) ||
      b.surgeonName.toLowerCase().includes(q) ||
      b.otRoomName.toLowerCase().includes(q);
    return matchStatus && matchQ;
  });

  const filteredRooms = roomsWithStatus.filter(({ room, effectiveStatus }) => {
    const matchStatus = roomFilter === 'all' || effectiveStatus === roomFilter;
    const matchQ =
      !q ||
      room.name.toLowerCase().includes(q) ||
      room.code.toLowerCase().includes(q) ||
      room.specialty.toLowerCase().includes(q) ||
      (room.otType ?? '').toLowerCase().includes(q);
    return matchStatus && matchQ;
  });

  const selectedBooking = data.board.bookings.find((b) => b.id === selectedId) ?? null;

  const openAddRoom = () => {
    setEditingRoom(null);
    setRName('');
    setRCode(`OT-${String(data.board.rooms.length + 1).padStart(2, '0')}`);
    setRSpecialty('General Surgery');
    setRDept('Operation Theatre');
    setRFloor('2nd Floor');
    setRCapacity('1');
    setRType('Modular');
    setREquip('Anaesthesia Workstation A1, C-Arm Fluoroscopy');
    setRStaff('');
    setRStatus('available');
    setRNotes('');
    setRoomModalOpen(true);
  };

  const openEditRoom = (room: OtRoom) => {
    setEditingRoom(room);
    setRName(room.name);
    setRCode(room.code);
    setRSpecialty(room.specialty);
    setRDept(room.department ?? 'Operation Theatre');
    setRFloor(room.floor ?? '2nd Floor');
    setRCapacity(String(room.capacity ?? 1));
    setRType(room.otType ?? (room.isEmergencyDedicated ? 'Emergency' : 'General'));
    setREquip((room.equipmentAvailable ?? []).join(', '));
    setRStaff(room.assignedStaff ?? '');
    setRStatus(room.status ?? (room.isActive === false ? 'inactive' : 'available'));
    setRNotes(room.notes ?? '');
    setRoomModalOpen(true);
  };

  const handleSaveRoom = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const equipList = rEquip
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      api.ot.saveRoom(session, {
        id: editingRoom?.id,
        name: rName,
        code: rCode,
        specialty: rSpecialty,
        department: rDept,
        floor: rFloor,
        capacity: Number(rCapacity) || 1,
        otType: rType,
        equipmentAvailable: equipList,
        assignedStaff: rStaff,
        status: rStatus,
        isEmergencyDedicated: rType === 'Emergency',
        notes: rNotes,
      });
      toast.success(editingRoom ? `Updated OT Room ${rCode}.` : `Added OT Room ${rCode}.`);
      setRoomModalOpen(false);
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleToggleRoomActive = (room: OtRoom, effectiveStatus: OtRoomStatus) => {
    const next: OtRoomStatus = effectiveStatus === 'inactive' ? 'available' : 'inactive';
    try {
      api.ot.setRoomStatus(session, room.id, next);
      toast.success(`OT Room ${room.code} marked ${next}.`);
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleDeleteRoom = () => {
    if (!confirmDeleteRoom) return;
    try {
      api.ot.deleteUnusedRoom(session, confirmDeleteRoom.id);
      toast.success(`Deleted unused OT Room ${confirmDeleteRoom.code}.`);
      setConfirmDeleteRoom(null);
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleBook = (e: React.FormEvent) => {
    e.preventDefault();
    const pid = patientId || data.patients[0]?.id;
    const rid = otRoomId || availableBookableRooms[0]?.room.id;
    const sid = surgeonId || data.doctors[0]?.id;
    const aid = anaesthetistId || data.doctors[1]?.id || data.doctors[0]?.id;
    if (!pid || !rid || !sid || !aid) {
      toast.error('Select patient, active OT room, surgeon, and anaesthetist.');
      return;
    }
    try {
      const b = api.ot.bookSurgery(session, {
        patientId: pid,
        procedureName,
        specialty,
        otRoomId: rid,
        scheduledDate: schedDate,
        startTime,
        endTime,
        isEmergency: isEmergency || priority === 'emergency',
        priority,
        preOpInstructions,
        allowEmergencyOverride: (isEmergency || priority === 'emergency') && allowOverride,
        surgeonId: sid,
        anaesthetistId: aid,
        nurseIds: nurseId ? [nurseId] : [],
        equipmentTags: equipmentTag ? [equipmentTag] : [],
        consentVerified,
      });
      toast.success(`${b.isEmergency ? 'Emergency OT Inserted' : 'Booked'} ${b.otNumber} in ${b.otRoomName}.`);
      setShowBook(false);
      setProcedureName('');
      setPreOpInstructions('');
      refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  // Compute 7-day range for weekly view
  const weekDays = (() => {
    const start = new Date(`${calendarDate}T00:00:00`);
    const days: string[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      days.push(d.toISOString().slice(0, 10));
    }
    return days;
  })();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Operation Theatre (OT) &amp; Room Master</h1>
          <p className="text-xs text-slate-600">
            OT Room Management · 5-Resource Conflict Detection · Daily/Weekly Schedule · WHO Safety Gate &amp; Printable Booking Slips
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {can('ot.print') && (
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Printer className="h-4 w-4" />}
              onClick={() => setPrintScheduleOpen(true)}
            >
              Print OT Schedule
            </Button>
          )}
          {can('ot.create') && (
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Building2 className="h-4 w-4" />}
              onClick={openAddRoom}
            >
              Add OT Room
            </Button>
          )}
          {can('ot.create') && (
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Plus className="h-4 w-4" />}
              onClick={() => {
                setOtRoomId(availableBookableRooms[0]?.room.id ?? '');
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
      </div>

      {/* OT KPI Dashboard Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
        {[
          { label: 'Total Rooms', value: totalRooms, cls: 'text-[#020B2D]' },
          { label: 'Available', value: availableCount, cls: 'text-emerald-700' },
          { label: 'Occupied', value: occupiedCount, cls: 'text-red-700' },
          { label: 'Maintenance', value: maintenanceCount, cls: 'text-amber-700' },
          { label: "Today's Ops", value: todaysOps, cls: 'text-[#020B2D]' },
          { label: 'Upcoming', value: upcomingOps, cls: 'text-blue-700' },
          { label: 'Completed', value: completedOps, cls: 'text-emerald-700' },
          { label: 'Cancelled', value: cancelledOps, cls: 'text-slate-500' },
        ].map((k) => (
          <div key={k.label} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{k.label}</div>
            <div className={`mt-0.5 text-xl font-bold tabular-nums ${k.cls}`}>{k.value}</div>
          </div>
        ))}
      </div>

      {/* Tabs & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab('schedule')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer ${
              tab === 'schedule' ? 'bg-[#020B2D] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            OT Schedule &amp; Calendar ({data.board.bookings.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('rooms')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer ${
              tab === 'rooms' ? 'bg-[#020B2D] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            OT Room Master ({data.board.rooms.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tab === 'rooms' ? 'Search rooms, code, type...' : 'Search UHID, patient, OT #...'}
              className="hms-focus rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs w-52"
            />
          </div>
          {tab === 'schedule' ? (
            <>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | OtBookingStatus)}
                className="hms-focus rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="all">All Statuses</option>
                <option value="requested">Requested</option>
                <option value="approved">Approved</option>
                <option value="pre_op_ready">Pre-Op Ready</option>
                <option value="in_theatre">In Theatre</option>
                <option value="recovery">Recovery</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
                {(['table', 'daily', 'weekly'] as const).map((vm) => (
                  <button
                    key={vm}
                    type="button"
                    onClick={() => setViewMode(vm)}
                    className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer capitalize ${
                      viewMode === vm ? 'bg-[#020B2D] text-white' : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {vm}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <select
              value={roomFilter}
              onChange={(e) => setRoomFilter(e.target.value as 'all' | OtRoomStatus)}
              className="hms-focus rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Room Status</option>
              <option value="available">Available</option>
              <option value="occupied">Occupied</option>
              <option value="maintenance">Maintenance</option>
              <option value="inactive">Inactive</option>
            </select>
          )}
        </div>
      </div>

      {/* SCHEDULE TAB */}
      {tab === 'schedule' && (
        <div className="space-y-4">
          {/* Calendar date picker when in daily or weekly mode */}
          {(viewMode === 'daily' || viewMode === 'weekly') && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs">
              <CalendarDays className="h-4 w-4 text-[#020B2D]" />
              <span className="font-semibold text-[#020B2D]">
                {viewMode === 'daily' ? 'Viewing Date:' : 'Week Starting:'}
              </span>
              <input
                type="date"
                value={calendarDate}
                onChange={(e) => setCalendarDate(e.target.value)}
                className="hms-focus rounded border border-slate-300 px-2 py-1 text-xs"
              />
            </div>
          )}

          {viewMode === 'table' && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">OT # &amp; Slot</th>
                    <th className="px-3 py-2.5">Patient &amp; Procedure</th>
                    <th className="px-3 py-2.5">Team &amp; Equipment</th>
                    <th className="px-3 py-2.5">WHO Gate &amp; Consumables</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBookings.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        No OT bookings match your filter.
                      </td>
                    </tr>
                  ) : (
                    filteredBookings.map((b) => (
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
                            {b.procedureName}{' '}
                            {(b.isEmergency || b.priority === 'emergency') && (
                              <span className="text-red-700 font-bold">· EMERGENCY</span>
                            )}
                            {b.priority === 'urgent' && !b.isEmergency && (
                              <span className="text-amber-700 font-bold">· URGENT</span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-600">
                            {b.patientName} ({b.patientUhid})
                          </div>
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
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              leftIcon={<Printer className="h-3.5 w-3.5" />}
                              onClick={() => setPrintSlipBooking(b)}
                            >
                              Slip
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              leftIcon={<ClipboardCheck className="h-3.5 w-3.5" />}
                              onClick={() => setSelectedId(b.id)}
                            >
                              Open
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {viewMode === 'daily' && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {roomsWithStatus.map(({ room, effectiveStatus }) => {
                const dayCases = filteredBookings.filter(
                  (b) => b.otRoomId === room.id && b.scheduledDate === calendarDate
                );
                return (
                  <div key={room.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-sm text-[#020B2D]">{room.name}</div>
                        <div className="text-[11px] font-mono text-slate-500">
                          {room.code} · {room.otType ?? 'General'}
                        </div>
                      </div>
                      <StatusChip tone={ROOM_TONE[effectiveStatus]} label={effectiveStatus.toUpperCase()} />
                    </div>
                    {dayCases.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-slate-200 p-3 text-center text-[11px] text-slate-400">
                        No surgeries scheduled for {calendarDate}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {dayCases.map((b) => (
                          <button
                            key={b.id}
                            type="button"
                            onClick={() => setSelectedId(b.id)}
                            className="w-full text-left rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 p-2.5 text-xs cursor-pointer"
                          >
                            <div className="flex justify-between font-mono text-[11px] font-bold text-[#020B2D]">
                              <span>{b.startTime}–{b.endTime}</span>
                              <span>{b.otNumber}</span>
                            </div>
                            <div className="font-semibold text-[#020B2D] mt-0.5">{b.procedureName}</div>
                            <div className="text-[11px] text-slate-600">{b.patientName} · {b.surgeonName}</div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {viewMode === 'weekly' && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
              <table className="w-full text-left text-[11px]">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2 font-bold text-[#020B2D] sticky left-0 bg-slate-50">OT Room</th>
                    {weekDays.map((d) => (
                      <th key={d} className="px-2.5 py-2 font-mono text-slate-700 min-w-[130px]">{d}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {roomsWithStatus.map(({ room }) => (
                    <tr key={room.id}>
                      <td className="px-3 py-2 font-semibold text-[#020B2D] sticky left-0 bg-white border-r border-slate-100">
                        <div>{room.name}</div>
                        <div className="font-mono text-[10px] text-slate-500">{room.code}</div>
                      </td>
                      {weekDays.map((d) => {
                        const cell = filteredBookings.filter((b) => b.otRoomId === room.id && b.scheduledDate === d);
                        return (
                          <td key={d} className="px-2 py-2 align-top">
                            {cell.map((b) => (
                              <button
                                key={b.id}
                                type="button"
                                onClick={() => setSelectedId(b.id)}
                                className="mb-1 block w-full text-left rounded border border-slate-200 bg-blue-50/70 hover:bg-blue-100 p-1.5 cursor-pointer"
                              >
                                <div className="font-mono font-bold text-[#020B2D]">{b.startTime}–{b.endTime}</div>
                                <div className="font-medium truncate">{b.procedureName}</div>
                                <div className="text-[10px] text-slate-600 truncate">{b.patientName}</div>
                              </button>
                            ))}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* OT ROOM MASTER TAB */}
      {tab === 'rooms' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredRooms.length === 0 ? (
            <div className="col-span-full rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              No OT rooms match your filter. Click &quot;Add OT Room&quot; to create one.
            </div>
          ) : (
            filteredRooms.map(({ room, effectiveStatus, activeCases, totalCases }) => (
              <div key={room.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-mono text-[11px] font-semibold text-slate-500">
                      {room.code} · {room.otType ?? (room.isEmergencyDedicated ? 'Emergency' : 'General')}
                    </div>
                    <h3 className="text-sm font-bold text-[#020B2D]">{room.name}</h3>
                    <div className="text-[11px] text-slate-600 mt-0.5">
                      {room.department ?? 'Operation Theatre'} · {room.specialty} · {room.floor ?? '2nd Floor'}
                    </div>
                  </div>
                  <StatusChip tone={ROOM_TONE[effectiveStatus]} label={effectiveStatus.toUpperCase()} />
                </div>

                <div className="text-[11px] text-slate-600 space-y-1 border-t border-slate-100 pt-2">
                  <div>Capacity: <strong>{room.capacity ?? 1}</strong> · Bookings: <strong>{totalCases}</strong> ({activeCases} active)</div>
                  {room.assignedStaff && <div>Assigned Staff: {room.assignedStaff}</div>}
                  {room.equipmentAvailable && room.equipmentAvailable.length > 0 && (
                    <div>Equipment: {room.equipmentAvailable.join(', ')}</div>
                  )}
                  {room.notes && <div className="italic text-slate-500">{room.notes}</div>}
                </div>

                {can('ot.update') && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100">
                    <Button size="sm" variant="outline" leftIcon={<Edit3 className="h-3.5 w-3.5" />} onClick={() => openEditRoom(room)}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleToggleRoomActive(room, effectiveStatus)}
                    >
                      {effectiveStatus === 'inactive' ? 'Activate' : 'Deactivate'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={totalCases > 0}
                      leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                      onClick={() => setConfirmDeleteRoom(room)}
                    >
                      Delete
                    </Button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Add / Edit OT Room Modal */}
      <Modal
        open={roomModalOpen}
        onClose={() => setRoomModalOpen(false)}
        title={editingRoom ? `Edit OT Room — ${editingRoom.code}` : 'Add Operation Theatre Room'}
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSaveRoom} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Room Name" required value={rName} onChange={(e) => setRName(e.target.value)} placeholder="e.g., Modular OT 3 (Ortho)" />
            <Input label="OT Number / Code" required value={rCode} onChange={(e) => setRCode(e.target.value)} placeholder="e.g., OT-03" />
            <Select
              label="OT Type"
              value={rType}
              onChange={(e) => setRType(e.target.value as OtRoomType)}
              options={OT_TYPES.map((t) => ({ value: t, label: t }))}
            />
            <Select
              label="Room Status"
              value={rStatus}
              onChange={(e) => setRStatus(e.target.value as OtRoomStatus)}
              options={[
                { value: 'available', label: 'Available' },
                { value: 'occupied', label: 'Occupied' },
                { value: 'maintenance', label: 'Maintenance' },
                { value: 'inactive', label: 'Inactive' },
              ]}
            />
            <Input label="Department" value={rDept} onChange={(e) => setRDept(e.target.value)} />
            <Input label="Specialty" value={rSpecialty} onChange={(e) => setRSpecialty(e.target.value)} />
            <Input label="Floor / Wing" value={rFloor} onChange={(e) => setRFloor(e.target.value)} />
            <Input label="Capacity (Tables)" type="number" min={1} value={rCapacity} onChange={(e) => setRCapacity(e.target.value)} />
          </div>
          <Input
            label="Equipment Available (comma-separated)"
            value={rEquip}
            onChange={(e) => setREquip(e.target.value)}
            placeholder="C-Arm Fluoroscopy, Laparoscopy Tower 4K"
          />
          <Input
            label="Assigned Staff"
            value={rStaff}
            onChange={(e) => setRStaff(e.target.value)}
            placeholder="e.g., OT In-Charge Sister Priya"
          />
          <Textarea label="Notes" rows={2} value={rNotes} onChange={(e) => setRNotes(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setRoomModalOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary">{editingRoom ? 'Save Changes' : 'Create OT Room'}</Button>
          </div>
        </form>
      </Modal>

      {/* Delete Room Confirmation Modal */}
      <Modal
        open={Boolean(confirmDeleteRoom)}
        onClose={() => setConfirmDeleteRoom(null)}
        title="Delete Unused OT Room"
      >
        {confirmDeleteRoom && (
          <div className="space-y-4 text-xs text-slate-700">
            <p>
              Permanently remove <strong>{confirmDeleteRoom.name}</strong> ({confirmDeleteRoom.code})?
              Only rooms with zero booking history can be deleted.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setConfirmDeleteRoom(null)}>Cancel</Button>
              <Button variant="primary" onClick={handleDeleteRoom}>Confirm Delete</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Book Surgery Modal */}
      <Modal
        open={showBook}
        onClose={() => setShowBook(false)}
        title="Schedule Operation Theatre Case"
        subtitle="Prevents double-booking of room, surgeon, anaesthetist, nurse & equipment; blocks inactive/maintenance rooms"
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleBook} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Patient (UHID)"
              value={patientId || data.patients[0]?.id || ''}
              onChange={(e) => setPatientId(e.target.value)}
              options={data.patients.map((p) => ({ value: p.id, label: `${p.fullName} · ${p.uhid}` }))}
            />
            <Select
              label="OT Room (Active Only)"
              value={otRoomId || availableBookableRooms[0]?.room.id || ''}
              onChange={(e) => setOtRoomId(e.target.value)}
              options={availableBookableRooms.map(({ room }) => ({
                value: room.id,
                label: `${room.code} — ${room.name}`,
              }))}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <Input label="Surgical Procedure" required value={procedureName} onChange={(e) => setProcedureName(e.target.value)} placeholder="e.g., Appendicectomy / ORIF Distal Radius" />
            </div>
            <Input label="Specialty" value={specialty} onChange={(e) => setSpecialty(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Input label="Date" type="date" value={schedDate} onChange={(e) => setSchedDate(e.target.value)} />
            <Input label="Start Time" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            <Input label="End Time" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
            <Select
              label="Priority"
              value={priority}
              onChange={(e) => {
                const p = e.target.value as 'routine' | 'urgent' | 'emergency';
                setPriority(p);
                setIsEmergency(p === 'emergency');
              }}
              options={[
                { value: 'routine', label: 'Routine' },
                { value: 'urgent', label: 'Urgent' },
                { value: 'emergency', label: 'Emergency' },
              ]}
            />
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
          <Textarea
            label="Pre-Operative Instructions"
            rows={2}
            value={preOpInstructions}
            onChange={(e) => setPreOpInstructions(e.target.value)}
            placeholder="NPO from midnight, crossmatch 2 units PRBC, site marking required..."
          />

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
            <label className="flex items-center gap-2 font-semibold text-red-700 cursor-pointer">
              <input
                type="checkbox"
                checked={isEmergency}
                onChange={(e) => {
                  setIsEmergency(e.target.checked);
                  if (e.target.checked) setPriority('emergency');
                }}
              />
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

      {/* Printable OT Schedule */}
      <PrintPreview
        open={printScheduleOpen}
        onClose={() => setPrintScheduleOpen(false)}
        title="Operation Theatre Schedule"
        letterhead={data.letterhead}
      >
        <div className="space-y-3 text-xs">
          <div className="flex justify-between border-b border-slate-300 pb-2">
            <h2 className="text-base font-bold text-[#020B2D]">OPERATION THEATRE SCHEDULE</h2>
            <span className="font-mono text-slate-600">Printed: {today}</span>
          </div>
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-slate-100 text-left">
                <th className="border border-slate-300 px-2 py-1.5">OT #</th>
                <th className="border border-slate-300 px-2 py-1.5">Date &amp; Time</th>
                <th className="border border-slate-300 px-2 py-1.5">Room</th>
                <th className="border border-slate-300 px-2 py-1.5">Patient / UHID</th>
                <th className="border border-slate-300 px-2 py-1.5">Procedure</th>
                <th className="border border-slate-300 px-2 py-1.5">Surgeon / Anaesth</th>
                <th className="border border-slate-300 px-2 py-1.5">Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredBookings.map((b) => (
                <tr key={b.id}>
                  <td className="border border-slate-300 px-2 py-1.5 font-mono font-bold">{b.otNumber}</td>
                  <td className="border border-slate-300 px-2 py-1.5 font-mono whitespace-nowrap">{b.scheduledDate} {b.startTime}–{b.endTime}</td>
                  <td className="border border-slate-300 px-2 py-1.5">{b.otRoomName}</td>
                  <td className="border border-slate-300 px-2 py-1.5">{b.patientName} ({b.patientUhid})</td>
                  <td className="border border-slate-300 px-2 py-1.5">{b.procedureName}</td>
                  <td className="border border-slate-300 px-2 py-1.5">{b.surgeonName} / {b.anaesthetistName}</td>
                  <td className="border border-slate-300 px-2 py-1.5 uppercase">{b.status.replace('_', ' ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </PrintPreview>

      {/* Printable Operation Booking Slip */}
      <PrintPreview
        open={Boolean(printSlipBooking)}
        onClose={() => setPrintSlipBooking(null)}
        title={printSlipBooking ? `OT Slip ${printSlipBooking.otNumber}` : 'OT Slip'}
        letterhead={data.letterhead}
      >
        {printSlipBooking && (
          <div className="space-y-4 text-xs">
            <div className="flex justify-between border-b border-slate-300 pb-2">
              <div>
                <h2 className="text-base font-bold text-[#020B2D]">OPERATION BOOKING SLIP</h2>
                <div className="font-mono font-semibold text-slate-600">{printSlipBooking.otNumber}</div>
              </div>
              <div className="text-right font-mono">
                <div>Priority: <strong>{(printSlipBooking.priority ?? (printSlipBooking.isEmergency ? 'emergency' : 'routine')).toUpperCase()}</strong></div>
                <div>Status: {printSlipBooking.status.replace('_', ' ').toUpperCase()}</div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div><strong>Patient:</strong> {printSlipBooking.patientName}</div>
              <div><strong>UHID:</strong> <span className="font-mono">{printSlipBooking.patientUhid}</span></div>
              <div><strong>OT Room:</strong> {printSlipBooking.otRoomName}</div>
              <div><strong>Date &amp; Slot:</strong> {printSlipBooking.scheduledDate} · {printSlipBooking.startTime}–{printSlipBooking.endTime}</div>
              <div><strong>Procedure:</strong> {printSlipBooking.procedureName}</div>
              <div><strong>Specialty:</strong> {printSlipBooking.specialty}</div>
              <div><strong>Surgeon:</strong> {printSlipBooking.surgeonName}</div>
              <div><strong>Anaesthetist:</strong> {printSlipBooking.anaesthetistName}</div>
            </div>
            {printSlipBooking.preOpInstructions && (
              <div className="rounded border border-slate-200 p-3">
                <strong>Pre-Operative Instructions:</strong>
                <p className="mt-1">{printSlipBooking.preOpInstructions}</p>
              </div>
            )}
            <div className="grid grid-cols-2 gap-8 pt-8 text-center text-[11px] text-slate-600">
              <div className="border-t border-slate-400 pt-1">Reception / OT Coordinator</div>
              <div className="border-t border-slate-400 pt-1">Operating Surgeon Approval</div>
            </div>
          </div>
        )}
      </PrintPreview>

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
