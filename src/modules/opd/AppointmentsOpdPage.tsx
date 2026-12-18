import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  CalendarPlus,
  Clock,
  MonitorPlay,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { api, OPD_BROADCAST_CHANNEL } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { Appointment, AppointmentStatus, BookingSource } from '../../types/opd';
import { calculateBmi } from '../../utils/validation';
import {
  Button,
  DataTable,
  DatePicker,
  Drawer,
  Input,
  Modal,
  Select,
  StatusChip,
  Textarea,
  type DataColumn,
  type StatusTone,
} from '../../components/ui';
import { PatientRegistrationDrawer } from '../patients/PatientRegistrationDrawer';

const STATUS_TONE: Record<AppointmentStatus, StatusTone> = {
  booked: 'blue',
  arrived: 'amber',
  triaged: 'amber',
  in_consultation: 'green',
  completed: 'green',
  no_show: 'red',
  cancelled: 'neutral',
};

export function AppointmentsOpdPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<'queue' | 'waitlist'>('queue');
  const [selectedDate, setSelectedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [statusFilter, setStatusFilter] = useState<string>('all');

  // Registration drawer (for <60s rapid new/returning flow)
  const [regOpen, setRegOpen] = useState(false);

  // Booking modal
  const [bookModal, setBookModal] = useState(false);
  const [patientQuery, setPatientQuery] = useState('');
  const [bookPatientId, setBookPatientId] = useState('');
  const [bookDoctorId, setBookDoctorId] = useState('');
  const [bookDate, setBookDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [bookSlot, setBookSlot] = useState('');
  const [bookSource, setBookSource] = useState<BookingSource>('reception');
  const [bookVisitType, setBookVisitType] = useState<'new' | 'follow_up' | 'emergency'>('new');
  const [bookComplaint, setBookComplaint] = useState('');
  const [arriveImmediately, setArriveImmediately] = useState(false);
  const [isBookingSubmit, setIsBookingSubmit] = useState(false);

  // Triage Vitals drawer
  const [triageApt, setTriageApt] = useState<Appointment | null>(null);
  const [bpSys, setBpSys] = useState('120');
  const [bpDia, setBpDia] = useState('80');
  const [pulse, setPulse] = useState('76');
  const [tempF, setTempF] = useState('98.6');
  const [spo2, setSpo2] = useState('98');
  const [weightKg, setWeightKg] = useState('65');
  const [heightCm, setHeightCm] = useState('168');
  const [painScore, setPainScore] = useState('2');
  const [triageNotes, setTriageNotes] = useState('');

  // Reschedule & Cancel modals
  const [cancelApt, setCancelApt] = useState<Appointment | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [rescheduleApt, setRescheduleApt] = useState<Appointment | null>(null);
  const [resDate, setResDate] = useState('');
  const [resSlot, setResSlot] = useState('');

  // Sync across tabs
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(OPD_BROADCAST_CHANNEL);
    ch.onmessage = () => setTick((x) => x + 1);
    return () => ch.close();
  }, []);

  // Open booking modal directly if navigated from Patient 360 or Quick Registration
  useEffect(() => {
    const pid = searchParams.get('bookPatientId');
    if (pid) {
      setBookPatientId(pid);
      setBookModal(true);
      setSearchParams({});
    }
  }, [searchParams, setSearchParams]);

  const { appointments, tokens, schedules, waitlist, matchingPatients } = useMemo(() => {
    void tick;
    if (!session) {
      return { appointments: [], tokens: [], schedules: [], waitlist: [], matchingPatients: [] };
    }
    const apts = api.opd.listAppointments(session, selectedDate);
    return {
      appointments: statusFilter === 'all' ? apts : apts.filter((a) => a.status === statusFilter),
      tokens: api.opd.getQueueBoard(session, selectedDate),
      schedules: api.opd.getBookableSchedules(session, session.branchId),
      waitlist: api.opd.listWaitlist(session),
      matchingPatients: api.patients.search(session, patientQuery),
    };
  }, [session, tick, selectedDate, statusFilter, patientQuery]);

  const activeDocId = schedules.some((s) => s.doctorId === bookDoctorId)
    ? bookDoctorId
    : schedules[0]?.doctorId ?? '';
  const slotInfo = useMemo(() => {
    void tick;
    if (!session || !activeDocId || !bookDate) return { schedule: null, leave: null, slots: [] };
    return api.opd.getAvailableSlots(session, activeDocId, bookDate);
  }, [session, activeDocId, bookDate, tick]);

  const resSlotInfo = useMemo(() => {
    if (!session || !rescheduleApt || !resDate) return { slots: [] };
    return api.opd.getAvailableSlots(session, rescheduleApt.doctorId, resDate);
  }, [session, rescheduleApt, resDate]);

  if (!session) return null;

  const liveBmi = calculateBmi(Number(weightKg) || 0, Number(heightCm) || 0);

  const handleBookSubmit = () => {
    if (isBookingSubmit) return;
    if (!bookPatientId || !activeDocId || !bookSlot) {
      pushToast({ variant: 'error', title: 'Select patient, doctor, and time slot' });
      return;
    }
    setIsBookingSubmit(true);
    try {
      const apt = api.opd.bookAppointment(session, {
        patientId: bookPatientId,
        doctorId: activeDocId,
        appointmentDate: bookDate,
        slotTime: bookSlot,
        source: bookSource,
        visitType: bookVisitType,
        chiefComplaint: bookComplaint,
        arriveImmediately: arriveImmediately || bookSource === 'walk_in',
      });
      setBookModal(false);
      setBookSlot('');
      setBookComplaint('');
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: `Appointment ${apt.status === 'arrived' ? 'Checked In' : 'Booked'}`,
        message: `${apt.patientName} · ${apt.doctorName} (${apt.slotTime})`,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Booking Blocked',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setIsBookingSubmit(false);
    }
  };

  const handleTransition = (apt: Appointment, next: AppointmentStatus, reason?: string) => {
    try {
      api.opd.transitionAppointment(session, apt.id, next, reason);
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: `${apt.patientName} -> ${next.replace('_', ' ')}`,
        message: next === 'arrived' ? 'Token issued & consultation charge posted' : undefined,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Action Blocked',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  const handleSaveVitals = () => {
    if (!triageApt) return;
    try {
      const vit = api.opd.recordVitals(session, {
        appointmentId: triageApt.id,
        bpSystolic: Number(bpSys),
        bpDiastolic: Number(bpDia),
        pulseBpm: Number(pulse),
        temperatureF: Number(tempF),
        spo2Percent: Number(spo2),
        weightKg: Number(weightKg),
        heightCm: Number(heightCm),
        painScore: Number(painScore),
        triageNotes,
      });
      setTriageApt(null);
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: `Vitals Saved (BMI ${vit.bmi})`,
        message: `${triageApt.patientName} moved to Triaged`,
      });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const columns: DataColumn<Appointment>[] = [
    {
      key: 'slot',
      header: 'Slot & Token',
      sortValue: (r) => r.slotTime,
      csvValue: (r) => r.slotTime,
      render: (r) => {
        const tok = tokens.find((t) => t.appointmentId === r.id);
        return (
          <div>
            <div className="font-mono text-xs font-bold text-[#020B2D]">
              {r.slotTime} {tok ? `· ${tok.tokenNumber}` : ''}
            </div>
            <div className="text-[11px] text-slate-500 capitalize">
              {r.source.replace('_', ' ')} {tok && tok.priority !== 'routine' ? `· ${tok.priority.replace('_', ' ')}` : ''}
            </div>
          </div>
        );
      },
    },
    {
      key: 'patient',
      header: 'Patient',
      sortValue: (r) => r.patientName,
      csvValue: (r) => `${r.patientName} (${r.patientUhid})`,
      render: (r) => (
        <button
          type="button"
          onClick={() => navigate(`/patients/${r.patientId}`)}
          className="text-left hover:underline cursor-pointer"
        >
          <div className="font-semibold text-[#020B2D]">{r.patientName}</div>
          <div className="font-mono text-[11px] text-slate-500">{r.patientUhid}</div>
        </button>
      ),
    },
    {
      key: 'doctor',
      header: 'Doctor & Dept',
      sortValue: (r) => r.doctorName,
      csvValue: (r) => r.doctorName,
      render: (r) => (
        <div>
          <div className="text-xs font-semibold">{r.doctorName}</div>
          <div className="text-[11px] text-slate-500">{r.departmentName}</div>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      sortValue: (r) => r.status,
      csvValue: (r) => r.status,
      render: (r) => <StatusChip tone={STATUS_TONE[r.status]} label={r.status.replace('_', ' ')} />,
    },
    {
      key: 'actions',
      header: 'Queue Workflow',
      align: 'right',
      render: (r) => (
        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
          {r.status === 'booked' && can('appointments.update') && (
            <>
              <Button variant="primary" size="sm" onClick={() => handleTransition(r, 'arrived')}>
                Arrive
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setRescheduleApt(r);
                  setResDate(r.appointmentDate);
                  setResSlot('');
                }}
              >
                Reschedule
              </Button>
              <Button variant="outline" size="sm" onClick={() => handleTransition(r, 'no_show')}>
                No-Show
              </Button>
            </>
          )}
          {(r.status === 'arrived' || r.status === 'triaged') && can('appointments.update') && (
            <>
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Activity className="h-3.5 w-3.5" />}
                onClick={() => setTriageApt(r)}
              >
                Triage Vitals
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => handleTransition(r, 'in_consultation')}
              >
                Start Consult
              </Button>
            </>
          )}
          {r.status === 'in_consultation' && can('appointments.update') && (
            <Button variant="primary" size="sm" onClick={() => handleTransition(r, 'completed')}>
              Complete
            </Button>
          )}
          {(r.status === 'triaged' || r.status === 'in_consultation' || r.status === 'completed') &&
            can('clinical_notes.view') && (
              <Button variant="outline" size="sm" onClick={() => navigate(`/emr/encounter/${r.id}`)}>
                Open EMR
              </Button>
            )}
          {(r.status === 'booked' || r.status === 'arrived' || r.status === 'triaged') &&
            can('appointments.update') && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCancelApt(r);
                  setCancelReason('');
                }}
              >
                Cancel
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
          <h1 className="text-xl font-bold text-[#020B2D]">OPD Appointments &amp; Triage Queue</h1>
          <p className="text-xs text-slate-600">
            Arrive patients to issue priority tokens and post a single payer-class consultation
            charge.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            leftIcon={<MonitorPlay className="h-4 w-4" />}
            onClick={() => navigate('/opd/waiting-board')}
          >
            Live Waiting-Room TV
          </Button>
          {can('patients.create') && (
            <Button
              variant="secondary"
              leftIcon={<UserPlus className="h-4 w-4" />}
              onClick={() => setRegOpen(true)}
            >
              Quick Register
            </Button>
          )}
          {can('appointments.create') && (
            <Button
              variant="primary"
              leftIcon={<CalendarPlus className="h-4 w-4" />}
              onClick={() => setBookModal(true)}
            >
              Book Appointment
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          <button
            type="button"
            onClick={() => setTab('queue')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              tab === 'queue' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Appointments &amp; Queue ({appointments.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('waitlist')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              tab === 'waitlist' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Waitlist ({waitlist.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="w-40">
            <DatePicker value={selectedDate} onChange={(e) => setSelectedDate(e.target.value)} />
          </div>
          <select
            aria-label="Filter status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium"
          >
            <option value="all">All Statuses</option>
            <option value="booked">Booked</option>
            <option value="arrived">Arrived</option>
            <option value="triaged">Triaged</option>
            <option value="in_consultation">In Consultation</option>
            <option value="completed">Completed</option>
            <option value="no_show">No Show</option>
          </select>
        </div>
      </div>

      {tab === 'queue' ? (
        <DataTable
          rows={appointments}
          columns={columns}
          keyField={(r) => r.id}
          searchText={(r) => `${r.patientName} ${r.patientUhid} ${r.doctorName} ${r.status}`}
          searchPlaceholder="Filter patient, UHID, doctor..."
          exportFilename="opd-appointments.csv"
        />
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
          {waitlist.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">No patients currently on the waitlist.</div>
          ) : (
            waitlist.map((w) => (
              <div key={w.id} className="p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-bold text-[#020B2D]">
                    {w.patientName} <span className="font-mono text-slate-500">({w.patientUhid})</span>
                  </div>
                  <div className="text-slate-600">
                    For {w.doctorName} on {w.preferredDate} · {w.notes || 'No notes'}
                  </div>
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<Clock className="h-3.5 w-3.5" />}
                  onClick={() => {
                    try {
                      const avail = api.opd.getAvailableSlots(session, w.doctorId, w.preferredDate);
                      const open = avail.slots.find((s) => s.isAvailable);
                      if (!open) throw new Error('No open slots available to promote into.');
                      api.opd.promoteWaitlist(session, w.id, open.time);
                      setTick((x) => x + 1);
                      pushToast({ variant: 'success', title: `Promoted to ${open.time}` });
                    } catch (err) {
                      pushToast({ variant: 'error', title: 'Cannot promote', message: err instanceof Error ? err.message : '' });
                    }
                  }}
                >
                  Promote to Open Slot
                </Button>
              </div>
            ))
          )}
        </div>
      )}

      {/* Book Appointment Modal */}
      <Modal
        open={bookModal}
        onClose={() => setBookModal(false)}
        title="Book OPD Appointment / Walk-in"
        subtitle="Prevents double-booking and checks doctor leaves & holidays"
        maxWidthClass="max-w-2xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setBookModal(false)}>Cancel</Button>
            {bookPatientId && activeDocId && slotInfo.slots.length > 0 && slotInfo.slots.every((s) => !s.isAvailable) && (
              <Button
                variant="secondary"
                onClick={() => {
                  api.opd.addToWaitlist(session, {
                    patientId: bookPatientId,
                    doctorId: activeDocId,
                    preferredDate: bookDate,
                    notes: bookComplaint,
                  });
                  setBookModal(false);
                  setTick((x) => x + 1);
                  pushToast({ variant: 'info', title: 'Added to Waitlist' });
                }}
              >
                Add to Waitlist
              </Button>
            )}
            <Button variant="primary" isLoading={isBookingSubmit} onClick={handleBookSubmit}>
              {arriveImmediately || bookSource === 'walk_in' ? 'Check-In & Issue Token' : 'Confirm Booking'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Find Patient (Name / Mobile / UHID)"
              value={patientQuery}
              onChange={(e) => setPatientQuery(e.target.value)}
              placeholder="Type to filter patients..."
            />
            <Select
              label="Select Patient"
              placeholderOption="Choose patient..."
              value={bookPatientId}
              onChange={(e) => setBookPatientId(e.target.value)}
              options={matchingPatients.map((p) => ({
                value: p.id,
                label: `${p.fullName} (${p.uhid}) — ${p.mobile}`,
              }))}
            />
            <Select
              label="Doctor"
              value={activeDocId}
              disabled={schedules.length === 0}
              onChange={(e) => {
                setBookDoctorId(e.target.value);
                setBookSlot('');
              }}
              placeholderOption={schedules.length === 0 ? 'No active scheduled doctors in this branch' : undefined}
              options={schedules.map((s) => ({
                value: s.doctorId,
                label: `${s.doctorName} (${s.departmentName} · ${s.roomNumber})`,
              }))}
            />
            {schedules.length === 0 && can('appointments.approve') && (
              <div className="sm:col-span-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 flex items-center justify-between gap-2 text-xs text-amber-950">
                <span>No active Doctor OPD schedules configured for this branch.</span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setBookModal(false);
                    navigate('/opd/schedules');
                  }}
                >
                  Open Doctor Schedules
                </Button>
              </div>
            )}
            <DatePicker
              label="Appointment Date"
              value={bookDate}
              onChange={(e) => {
                setBookDate(e.target.value);
                setBookSlot('');
              }}
            />
            <Select
              label="Booking Source"
              value={bookSource}
              onChange={(e) => setBookSource(e.target.value as BookingSource)}
              options={[
                { value: 'reception', label: 'Reception Desk' },
                { value: 'walk_in', label: 'Walk-in (Immediate Check-in)' },
                { value: 'phone', label: 'Phone Call' },
                { value: 'portal', label: 'Patient Portal' },
              ]}
            />
            <Select
              label="Visit Type / Priority"
              value={bookVisitType}
              onChange={(e) => setBookVisitType(e.target.value as 'new' | 'follow_up' | 'emergency')}
              options={[
                { value: 'new', label: 'New Consultation' },
                { value: 'follow_up', label: 'Follow-up (Checks free window)' },
                { value: 'emergency', label: 'Emergency Priority' },
              ]}
            />
          </div>

          <div>
            <div className="text-xs font-semibold text-[#020B2D] mb-2">
              Available Time Slots {slotInfo.leave ? `(Unavailable: ${slotInfo.leave.reason})` : ''}
            </div>
            {slotInfo.slots.length === 0 ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                No active slots on this date (doctor off-day or leave).
              </div>
            ) : (
              <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5 max-h-40 overflow-y-auto">
                {slotInfo.slots.map((s) => (
                  <button
                    key={s.time}
                    type="button"
                    disabled={!s.isAvailable}
                    onClick={() => setBookSlot(s.time)}
                    className={`rounded-md border px-2 py-1.5 font-mono text-xs font-semibold cursor-pointer ${
                      !s.isAvailable
                        ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed line-through'
                        : bookSlot === s.time
                        ? 'bg-[#020B2D] text-white border-[#020B2D]'
                        : s.isOverbookOnly
                        ? 'bg-amber-50 text-amber-800 border-amber-300'
                        : 'bg-white text-[#020B2D] border-slate-300 hover:border-[#020B2D]'
                    }`}
                  >
                    {s.time}
                  </button>
                ))}
              </div>
            )}
          </div>

          <Input
            label="Chief Complaint / Reason for Visit"
            value={bookComplaint}
            onChange={(e) => setBookComplaint(e.target.value)}
            placeholder="e.g. Fever for 2 days, BP follow-up"
          />

          {bookSource !== 'walk_in' && (
            <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={arriveImmediately}
                onChange={(e) => setArriveImmediately(e.target.checked)}
              />
              <span>Mark Arrived immediately (issues token &amp; consultation charge)</span>
            </label>
          )}
        </div>
      </Modal>

      {/* Triage Vitals Drawer */}
      <Drawer
        open={Boolean(triageApt)}
        onClose={() => setTriageApt(null)}
        title="OPD Triage & Vitals Capture"
        subtitle={triageApt ? `${triageApt.patientName} (${triageApt.patientUhid})` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setTriageApt(null)}>Cancel</Button>
            <Button variant="primary" leftIcon={<UserCheck className="h-4 w-4" />} onClick={handleSaveVitals}>
              Save Vitals &amp; Mark Triaged
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Input label="BP Systolic (mmHg)" type="number" value={bpSys} onChange={(e) => setBpSys(e.target.value)} />
            <Input label="BP Diastolic (mmHg)" type="number" value={bpDia} onChange={(e) => setBpDia(e.target.value)} />
            <Input label="Pulse (bpm)" type="number" value={pulse} onChange={(e) => setPulse(e.target.value)} />
            <Input label="Temperature (°F)" type="number" step="0.1" value={tempF} onChange={(e) => setTempF(e.target.value)} />
            <Input label="SpO₂ (%)" type="number" value={spo2} onChange={(e) => setSpo2(e.target.value)} />
            <Input label="Pain Score (0–10)" type="number" min={0} max={10} value={painScore} onChange={(e) => setPainScore(e.target.value)} />
            <Input label="Weight (kg)" type="number" step="0.1" value={weightKg} onChange={(e) => setWeightKg(e.target.value)} />
            <Input label="Height (cm)" type="number" value={heightCm} onChange={(e) => setHeightCm(e.target.value)} />
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-center justify-between text-xs">
            <span className="font-semibold text-[#020B2D]">Auto-Calculated BMI</span>
            <span className="font-mono text-base font-bold text-[#020B2D]">{liveBmi} kg/m²</span>
          </div>

          <Textarea
            label="Triage Nursing Notes"
            rows={3}
            value={triageNotes}
            onChange={(e) => setTriageNotes(e.target.value)}
            placeholder="Allergy check confirmed, patient comfortable..."
          />
        </div>
      </Drawer>

      {/* Cancel Modal */}
      <Modal
        open={Boolean(cancelApt)}
        onClose={() => setCancelApt(null)}
        title="Cancel Appointment"
        footer={
          <>
            <Button variant="outline" onClick={() => setCancelApt(null)}>Back</Button>
            <Button
              variant="danger"
              onClick={() => {
                if (!cancelApt) return;
                handleTransition(cancelApt, 'cancelled', cancelReason);
                setCancelApt(null);
              }}
            >
              Confirm Cancellation
            </Button>
          </>
        }
      >
        <Textarea
          label="Cancellation Reason (min 4 chars)"
          required
          rows={3}
          value={cancelReason}
          onChange={(e) => setCancelReason(e.target.value)}
        />
      </Modal>

      {/* Reschedule Modal */}
      <Modal
        open={Boolean(rescheduleApt)}
        onClose={() => setRescheduleApt(null)}
        title="Reschedule Appointment"
        subtitle={rescheduleApt ? `${rescheduleApt.patientName} — ${rescheduleApt.doctorName}` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setRescheduleApt(null)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (!rescheduleApt || !resSlot) return;
                try {
                  api.opd.rescheduleAppointment(session, rescheduleApt.id, resDate, resSlot);
                  setRescheduleApt(null);
                  setTick((x) => x + 1);
                  pushToast({ variant: 'success', title: 'Appointment rescheduled' });
                } catch (err) {
                  pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
                }
              }}
            >
              Save New Slot
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <DatePicker label="New Date" value={resDate} onChange={(e) => setResDate(e.target.value)} />
          <Select
            label="Available Slot"
            placeholderOption="Choose slot..."
            value={resSlot}
            onChange={(e) => setResSlot(e.target.value)}
            options={resSlotInfo.slots
              .filter((s) => s.isAvailable)
              .map((s) => ({ value: s.time, label: s.time }))}
          />
        </div>
      </Modal>

      {/* Quick Patient Registration Drawer */}
      <PatientRegistrationDrawer
        open={regOpen}
        onClose={() => setRegOpen(false)}
        onRegistered={(pat) => {
          setRegOpen(false);
          setBookPatientId(pat.id);
          setBookModal(true);
          setTick((x) => x + 1);
        }}
      />
    </div>
  );
}
