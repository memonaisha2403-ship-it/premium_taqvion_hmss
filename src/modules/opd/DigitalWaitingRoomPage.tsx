import { useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Megaphone,
  MonitorPlay,
  Plus,
  RefreshCw,
  Search,
  Stethoscope,
  UserCheck,
  Users,
  Video,
  XCircle,
} from 'lucide-react';
import { api, clearDbCache, DB_STORAGE_KEY, OPD_BROADCAST_CHANNEL } from '../../api';
import type { WaitingRoomDisplayStatus, WaitingRoomEntry } from '../../api/waitingRoom';
import { integrationsClient } from '../../api/integrationsClient';
import type { DoctorAvailabilityState, GuestApprovalStatus } from '../../types/integrations';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { HospitalBrandMark } from '../../components/common/HospitalBrandMark';
import { WhatsAppShareButton } from '../../components/common/WhatsAppShareButton';
import { buildVideoConsultWhatsAppMessage } from '../../utils/whatsappLink';
import { Button, EmptyState, ErrorState, Input, Modal, Select, StatusChip } from '../../components/ui';

type ViewMode = 'receptionist' | 'doctor' | 'patient';

const STATUS_META: Record<
  WaitingRoomDisplayStatus,
  { label: string; tone: 'amber' | 'blue' | 'green' | 'red' | 'neutral' }
> = {
  waiting: { label: 'Waiting', tone: 'amber' },
  checked_in: { label: 'Checked-In', tone: 'blue' },
  in_consultation: { label: 'In Consultation', tone: 'blue' },
  completed: { label: 'Completed', tone: 'green' },
  cancelled: { label: 'Cancelled', tone: 'red' },
};

const AVAIL_META: Record<
  DoctorAvailabilityState['status'],
  { label: string; tone: 'green' | 'blue' | 'amber' | 'neutral' }
> = {
  available: { label: 'Available', tone: 'green' },
  in_consultation: { label: 'In Consultation', tone: 'blue' },
  break: { label: 'On Break', tone: 'amber' },
  offline: { label: 'Offline', tone: 'neutral' },
};

function defaultViewForRole(roleCode?: string): ViewMode {
  if (roleCode === 'patient_portal') return 'patient';
  if (roleCode === 'doctor' || roleCode === 'resident') return 'doctor';
  return 'receptionist';
}

export function DigitalWaitingRoomPage() {
  const navigate = useNavigate();
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [tick, setTick] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>(() => defaultViewForRole(session?.activeRoleCode));
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | WaitingRoomDisplayStatus>('all');
  const [doctorFilter, setDoctorFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'in_person' | 'teleconsultation'>('all');

  // Add to Queue modal
  const [addOpen, setAddOpen] = useState(false);
  const [addPatientId, setAddPatientId] = useState('');
  const [addDoctorId, setAddDoctorId] = useState('');
  const [addType, setAddType] = useState<'in_person' | 'teleconsultation'>('in_person');
  const [addVisitType, setAddVisitType] = useState<'new' | 'follow_up' | 'emergency'>('new');
  const [addComplaint, setAddComplaint] = useState('');

  // Guest consultation invites & doctor approval gate
  const [guestInvites, setGuestInvites] = useState<
    {
      id: string;
      appointmentId: string;
      teleconsultId?: string;
      guestName: string;
      guestPhoneE164: string;
      guestWhatsAppE164: string;
      doctorId: string;
      doctorName: string;
      departmentName: string;
      appointmentDate: string;
      slotTime: string;
      appointmentType: 'in_person' | 'teleconsultation';
      expiresAt: string;
      verifiedAt?: string;
      checkedInAt?: string;
      doctorApprovalStatus: GuestApprovalStatus;
      approvedByDoctorName?: string;
      approvedAt?: string;
      staffHandoffCode?: string;
    }[]
  >([]);

  const loadGuestInvites = () => {
    if (!session?.hospitalId || session.activeRoleCode === 'patient_portal') return;
    integrationsClient
      .listGuestInvites(session.hospitalId)
      .then(setGuestInvites)
      .catch(() => {});
  };

  useEffect(() => {
    loadGuestInvites();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.hospitalId, tick]);

  const handleGuestDecision = async (inviteId: string, decision: 'approved' | 'denied') => {
    if (!session?.hospitalId) return;
    try {
      await integrationsClient.approveGuestAccess({
        hospitalId: session.hospitalId,
        inviteId,
        decision,
      });
      pushToast({
        variant: decision === 'approved' ? 'success' : 'info',
        title: decision === 'approved' ? 'Guest approved & admitted' : 'Guest entry declined',
        message: decision === 'approved' ? 'The guest can now see the video consultation link.' : undefined,
      });
      loadGuestInvites();
      setTick((x) => x + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Action failed', message: err instanceof Error ? err.message : '' });
    }
  };

  // Auto-update on BroadcastChannel, storage events, and periodic poll
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === DB_STORAGE_KEY) {
        clearDbCache();
        setTick((x) => x + 1);
      }
    };
    window.addEventListener('storage', onStorage);

    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel(OPD_BROADCAST_CHANNEL);
      ch.onmessage = () => {
        clearDbCache();
        setTick((x) => x + 1);
      };
    }

    const timer = window.setInterval(() => {
      setTick((x) => x + 1);
    }, 15_000);

    return () => {
      window.removeEventListener('storage', onStorage);
      ch?.close();
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (session?.activeRoleCode === 'patient_portal') {
      setViewMode('patient');
    }
  }, [session?.activeRoleCode]);

  const overviewResult = useMemo(() => {
    void tick;
    if (!session) return { overview: null, patients: [], doctorOptions: [], error: null };
    try {
      const overview = api.waitingRoom.getOverview(session, date);
      const patients = can('patients.view') ? api.patients.search(session, '') : [];
      const doctorOptions = can('appointments.view')
        ? api.opd.getRegisteredDoctors(session, { includeInactive: false })
        : overview.doctors.map((d) => ({
            doctorId: d.doctorId,
            fullName: d.doctorName,
            departmentName: d.departmentName,
          }));
      return { overview, patients, doctorOptions, error: null };
    } catch (err) {
      return {
        overview: null,
        patients: [],
        doctorOptions: [],
        error: err instanceof Error ? err.message : 'Unable to load waiting room queue.',
      };
    }
  }, [session, date, tick, can]);

  if (!session) return null;
  if (overviewResult.error || !overviewResult.overview) {
    return (
      <ErrorState
        title="Digital Waiting Room Unavailable"
        message={overviewResult.error ?? 'Unknown error'}
      />
    );
  }

  const isPatientRole = session.activeRoleCode === 'patient_portal';
  if (isPatientRole) {
    return <Navigate to="/portal" replace />;
  }
  const { overview, patients, doctorOptions } = overviewResult;
  const isDoctorRole = session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident';

  const myDoctorId = isDoctorRole
    ? session.userId
    : doctorFilter !== 'all'
      ? doctorFilter
      : overview.doctors[0]?.doctorId || '';

  const filteredEntries = overview.entries.filter((e) => {
    if (statusFilter !== 'all' && e.displayStatus !== statusFilter) return false;
    if (doctorFilter !== 'all' && e.doctorId !== doctorFilter) return false;
    if (typeFilter !== 'all' && e.appointmentType !== typeFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        e.patientName.toLowerCase().includes(q) ||
        e.patientUhid.toLowerCase().includes(q) ||
        e.appointmentNumber.toLowerCase().includes(q) ||
        e.tokenNumber.toLowerCase().includes(q) ||
        e.doctorName.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const refresh = () => setTick((x) => x + 1);

  const handleAddToQueue = () => {
    if (!addPatientId || !addDoctorId) {
      pushToast({ variant: 'error', title: 'Select both patient and doctor' });
      return;
    }
    try {
      const res = api.waitingRoom.addPatientToQueue(session, {
        patientId: addPatientId,
        doctorId: addDoctorId,
        appointmentDate: date,
        appointmentType: addType,
        visitType: addVisitType,
        chiefComplaint: addComplaint,
        autoCheckIn: true,
      });
      setAddOpen(false);
      setAddComplaint('');
      pushToast({
        variant: 'success',
        title: `Added ${res.token.tokenNumber} to queue`,
        message: `${res.appointment.patientName} checked in for ${res.appointment.doctorName}`,
      });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Unable to add patient', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleStatusChange = (entry: WaitingRoomEntry, next: WaitingRoomDisplayStatus) => {
    try {
      api.waitingRoom.updateQueueStatus(session, entry.appointmentId, next);
      pushToast({
        variant: 'success',
        title: `${entry.tokenNumber} → ${STATUS_META[next].label}`,
        message: entry.patientName,
      });
      if (next === 'completed') {
        void integrationsClient.notifyAppointmentEvent(session, {
          templateKey: 'consultation_completed',
          hospitalId: session.hospitalId,
          branchId: session.branchId,
          appointmentId: entry.appointmentId,
          teleconsultId: entry.teleconsultId,
          patientName: entry.patientName,
          patientPhone: entry.patientMobile,
          doctorName: entry.doctorName,
          appointmentDate: entry.appointmentDate,
          slotTime: entry.slotTime,
          appointmentType: entry.appointmentType,
        });
      }
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Status update failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleCallNext = (targetDocId: string) => {
    try {
      const called = api.waitingRoom.callNextPatient(session, targetDocId, date, false);
      pushToast({
        variant: 'success',
        title: `Now Calling ${called.tokenNumber}`,
        message: `${called.patientName} (${called.appointmentType === 'teleconsultation' ? 'Online Video' : called.roomNumber})`,
      });
      void integrationsClient.notifyAppointmentEvent(session, {
        templateKey: 'doctor_ready',
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        appointmentId: called.appointmentId,
        teleconsultId: called.teleconsultId,
        patientName: called.patientName,
        patientPhone: called.patientMobile,
        doctorName: called.doctorName,
        appointmentDate: called.appointmentDate,
        slotTime: called.slotTime,
        appointmentType: called.appointmentType,
        meetingUrl: called.meetingUrl,
      });
      refresh();
    } catch (err) {
      pushToast({ variant: 'warning', title: 'Queue Notice', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleDoctorAvailability = (docId: string, status: DoctorAvailabilityState['status']) => {
    try {
      api.waitingRoom.setDoctorAvailability(session, docId, status);
      pushToast({ variant: 'info', title: `Availability updated to ${AVAIL_META[status].label}` });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Update failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const doctorQueueEntries = overview.entries.filter((e) => e.doctorId === myDoctorId);
  const myDocCard = overview.doctors.find((d) => d.doctorId === myDoctorId);

  return (
    <div className="space-y-6">
      {/* Hospital-Branded Header */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <HospitalBrandMark size="md" showName={false} />
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-[#020B2D] truncate">
              {isPatientRole ? 'My Appointment Status' : 'Digital Waiting Room'}
            </h1>
            <p className="text-xs text-slate-600">
              {isPatientRole
                ? 'Your live queue position, estimated wait time & consultation status · Auto-refreshes every 15s'
                : 'Live reception queue, doctor availability & teleconsultation waiting area · Auto-refreshes every 15s'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Queue date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="hms-focus h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-[#020B2D]"
          />
          <Button variant="outline" size="sm" leftIcon={<RefreshCw className="h-3.5 w-3.5" />} onClick={refresh}>
            Refresh
          </Button>
          {!isPatientRole && can('appointments.view') && (
            <Button
              variant="outline"
              size="sm"
              leftIcon={<MonitorPlay className="h-3.5 w-3.5" />}
              onClick={() => navigate('/opd/waiting-board')}
            >
              TV Display
            </Button>
          )}
          {!isPatientRole && can('appointments.create') && (
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => {
                setAddPatientId(patients[0]?.id ?? '');
                setAddDoctorId(doctorOptions[0]?.doctorId ?? '');
                setAddOpen(true);
              }}
            >
              Add to Queue
            </Button>
          )}
        </div>
      </div>

      {/* Role-Specific Dashboard Switcher */}
      {!isPatientRole && (
        <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-white p-1 gap-1">
          {[
            ...(can('appointments.update') || can('appointments.create') || session.activeRoleCode === 'hospital_owner' || session.activeRoleCode === 'hospital_admin'
              ? [{ id: 'receptionist' as ViewMode, label: 'Receptionist Dashboard', icon: Users }]
              : []),
            ...(isDoctorRole || can('clinical_notes.view') || session.activeRoleCode === 'hospital_owner' || session.activeRoleCode === 'hospital_admin'
              ? [{ id: 'doctor' as ViewMode, label: 'Doctor Queue Console', icon: Stethoscope }]
              : []),
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setViewMode(tab.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer transition-colors ${
                  viewMode === tab.id
                    ? 'bg-[#020B2D] text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-[#020B2D]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* KPI Summary Strip (Staff only — never show hospital-wide queue stats to patients) */}
      {!isPatientRole && (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          {[
            { label: 'Total Queue', value: overview.summary.total, accent: 'text-[#020B2D]' },
            { label: 'Waiting', value: overview.summary.waiting, accent: 'text-amber-700' },
            { label: 'Checked-In', value: overview.summary.checkedIn, accent: 'text-cyan-700' },
            { label: 'In Consultation', value: overview.summary.inConsultation, accent: 'text-blue-700' },
            { label: 'Completed', value: overview.summary.completed, accent: 'text-emerald-700' },
            { label: 'Online Video', value: overview.summary.online, accent: 'text-[#020B2D]' },
          ].map((k) => (
            <div key={k.label} className="rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="text-[11px] font-medium text-slate-500">{k.label}</div>
              <div className={`mt-1 text-2xl font-bold tabular-nums ${k.accent}`}>{k.value}</div>
            </div>
          ))}
        </div>
      )}

      {/* Doctor Availability Strip (Visible in Receptionist view only) */}
      {!isPatientRole && overview.doctors.length > 0 && viewMode !== 'doctor' && (
        <section className="space-y-2.5">
          <h2 className="text-sm font-bold text-[#020B2D]">Doctor Availability &amp; Current Token</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {overview.doctors.map((doc) => (
              <div key={doc.doctorId} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[#020B2D] truncate">{doc.doctorName}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {doc.departmentName} · {doc.roomNumber}
                    </div>
                  </div>
                  <StatusChip tone={AVAIL_META[doc.availability].tone} label={AVAIL_META[doc.availability].label} />
                </div>
                <div className="flex items-center justify-between text-xs border-t border-slate-100 pt-2">
                  <span className="text-slate-500">Now Serving</span>
                  <span className="font-mono font-bold text-[#020B2D]">
                    {doc.nowServing ? doc.nowServing.tokenNumber : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
                  <span>{doc.waitingCount} waiting</span>
                  <span>{doc.completedCount} done</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* RECEPTIONIST VIEW */}
      {viewMode === 'receptionist' && !isPatientRole && (
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
              <div className="relative flex-1 max-w-xs">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name, UHID, token, APT..."
                  className="hms-focus h-9 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-xs"
                />
              </div>
              <Select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | WaitingRoomDisplayStatus)}
                options={[
                  { value: 'all', label: 'All Statuses' },
                  { value: 'waiting', label: 'Waiting' },
                  { value: 'checked_in', label: 'Checked-In' },
                  { value: 'in_consultation', label: 'In Consultation' },
                  { value: 'completed', label: 'Completed' },
                  { value: 'cancelled', label: 'Cancelled' },
                ]}
              />
              <Select
                value={doctorFilter}
                onChange={(e) => setDoctorFilter(e.target.value)}
                options={[
                  { value: 'all', label: 'All Doctors' },
                  ...overview.doctors.map((d) => ({ value: d.doctorId, label: d.doctorName })),
                ]}
              />
              <Select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'all' | 'in_person' | 'teleconsultation')}
                options={[
                  { value: 'all', label: 'All Visit Types' },
                  { value: 'in_person', label: 'In-Person' },
                  { value: 'teleconsultation', label: 'Online Video' },
                ]}
              />
            </div>
          </div>

          {filteredEntries.length === 0 ? (
            <div className="p-8">
              <EmptyState
                title="No patients in queue"
                description="Book an appointment or click Add to Queue to check a patient into today's waiting room."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-4 py-3">Token / Appt #</th>
                    <th className="px-4 py-3">Patient</th>
                    <th className="px-4 py-3">Doctor &amp; Dept</th>
                    <th className="px-4 py-3">Slot / Type</th>
                    <th className="px-4 py-3">Pos / Est. Wait</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredEntries.map((entry) => (
                    <tr key={entry.appointmentId} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-mono">
                        <div className="font-bold text-[#020B2D]">{entry.tokenNumber}</div>
                        <div className="text-[10px] text-slate-500">{entry.appointmentNumber}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-bold text-[#020B2D]">{entry.patientName}</div>
                        <div className="text-[11px] text-slate-500 font-mono">{entry.patientUhid}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-[#020B2D]">{entry.doctorName}</div>
                        <div className="text-[11px] text-slate-500">{entry.departmentName}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-mono font-semibold text-[#020B2D]">{entry.slotTime}</div>
                        <div className="mt-0.5">
                          <StatusChip
                            tone={entry.appointmentType === 'teleconsultation' ? 'blue' : 'neutral'}
                            label={entry.appointmentType === 'teleconsultation' ? 'Online Video' : 'In-Person'}
                          />
                        </div>
                      </td>
                      <td className="px-4 py-3 tabular-nums">
                        {entry.displayStatus === 'in_consultation' ? (
                          <span className="font-semibold text-blue-700">Now Serving</span>
                        ) : entry.queuePosition > 0 ? (
                          <div>
                            <span className="font-bold text-[#020B2D]">#{entry.queuePosition}</span>
                            <span className="text-slate-500 ml-1">~{entry.estimatedWaitMinutes} min</span>
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <StatusChip
                          tone={STATUS_META[entry.displayStatus].tone}
                          label={STATUS_META[entry.displayStatus].label}
                        />
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {entry.displayStatus === 'waiting' && (
                            <Button
                              variant="outline"
                              size="sm"
                              leftIcon={<UserCheck className="h-3.5 w-3.5" />}
                              onClick={() => handleStatusChange(entry, 'checked_in')}
                            >
                              Check-In
                            </Button>
                          )}
                          {(entry.displayStatus === 'waiting' || entry.displayStatus === 'checked_in') && (
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => handleStatusChange(entry, 'in_consultation')}
                            >
                              Start
                            </Button>
                          )}
                          {entry.displayStatus === 'in_consultation' && (
                            <Button
                              variant="secondary"
                              size="sm"
                              leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                              onClick={() => handleStatusChange(entry, 'completed')}
                            >
                              Complete
                            </Button>
                          )}
                          {entry.appointmentType === 'teleconsultation' && entry.teleconsultId && (
                            <>
                              {api.telemedicine.isAssignedDoctor(session, {
                                tenantId: session.tenantId,
                                doctorId: entry.doctorId,
                                appointmentId: entry.appointmentId,
                              }) && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  leftIcon={<Video className="h-3.5 w-3.5" />}
                                  onClick={() => navigate(`/teleconsult/doctor/${entry.teleconsultId}`)}
                                >
                                  Video
                                </Button>
                              )}
                              {(entry.consultJoinUrl || entry.meetingUrl) && (
                                <>
                                  <WhatsAppShareButton
                                    variant="icon"
                                    phone={entry.patientMobile}
                                    label="Send on WhatsApp"
                                    message={buildVideoConsultWhatsAppMessage({
                                      patientName: entry.patientName,
                                      patientUhid: entry.patientUhid,
                                      doctorName: entry.doctorName,
                                      departmentName: entry.departmentName,
                                      appointmentDate: entry.appointmentDate,
                                      slotTime: entry.slotTime,
                                      joinUrl: (() => {
                                        const meetCandidate = [entry.meetingUrl, entry.consultJoinUrl].find((u) =>
                                          /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i.test((u || '').trim())
                                        );
                                        if (meetCandidate) return meetCandidate.trim().replace(/\/+$/, '');
                                        const raw = entry.consultJoinUrl || '';
                                        const m = raw.match(/\/(?:consult\/join|teleconsult\/patient)\/([A-Za-z0-9_-]+)/);
                                        if (m && typeof window !== 'undefined') {
                                          return `${window.location.origin}/teleconsult/patient/${m[1]}`;
                                        }
                                        return raw || entry.meetingUrl || '';
                                      })(),
                                      roomCode: entry.roomCode || entry.appointmentNumber,
                                      event: entry.displayStatus === 'cancelled' ? 'cancelled' : 'confirmation',
                                    })}
                                    onShareOpened={() => {
                                      if (!entry.teleconsultId) return;
                                      void integrationsClient
                                        .recordWhatsAppShareEvent({
                                          hospitalId: session.hospitalId,
                                          teleconsultId: entry.teleconsultId,
                                          status: 'whatsapp_opened',
                                        })
                                        .catch(() => {});
                                    }}
                                  />
                                  <button
                                    type="button"
                                    title="Copy Google Meet / Consultation Link"
                                    onClick={() => {
                                      const meetCandidate = [entry.meetingUrl, entry.consultJoinUrl].find((u) =>
                                        /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i.test((u || '').trim())
                                      );
                                      const raw = entry.consultJoinUrl || '';
                                      const m = raw.match(/\/(?:consult\/join|teleconsult\/patient)\/([A-Za-z0-9_-]+)/);
                                      const link = meetCandidate
                                        ? meetCandidate.trim().replace(/\/+$/, '')
                                        : m && typeof window !== 'undefined'
                                          ? `${window.location.origin}/teleconsult/patient/${m[1]}`
                                          : raw || entry.meetingUrl || '';
                                      void navigator.clipboard?.writeText(link);
                                      pushToast({
                                        variant: 'info',
                                        title: meetCandidate ? 'Google Meet link copied' : 'Consultation link copied',
                                      });
                                    }}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-[#020B2D] cursor-pointer"
                                  >
                                    <Copy className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              )}
                            </>
                          )}
                          {can('appointments.update') &&
                            entry.displayStatus !== 'completed' &&
                            entry.displayStatus !== 'cancelled' && (
                              <Button
                                variant="ghost"
                                size="sm"
                                leftIcon={<XCircle className="h-3.5 w-3.5 text-red-600" />}
                                onClick={() => handleStatusChange(entry, 'cancelled')}
                              >
                                Cancel
                              </Button>
                            )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* DOCTOR QUEUE CONSOLE */}
      {viewMode === 'doctor' && !isPatientRole && (
        <section className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              {!isDoctorRole && overview.doctors.length > 0 && (
                <Select
                  label="Viewing Doctor Queue"
                  value={myDoctorId}
                  onChange={(e) => setDoctorFilter(e.target.value)}
                  options={overview.doctors.map((d) => ({
                    value: d.doctorId,
                    label: `${d.doctorName} (${d.departmentName})`,
                  }))}
                />
              )}
              {myDocCard && (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-slate-500">Availability:</span>
                  <Select
                    value={myDocCard.availability}
                    onChange={(e) =>
                      handleDoctorAvailability(myDocCard.doctorId, e.target.value as DoctorAvailabilityState['status'])
                    }
                    options={[
                      { value: 'available', label: 'Available' },
                      { value: 'in_consultation', label: 'In Consultation' },
                      { value: 'break', label: 'On Break' },
                      { value: 'offline', label: 'Offline' },
                    ]}
                  />
                </div>
              )}
            </div>

            {myDocCard && (
              <Button
                variant="primary"
                leftIcon={<Megaphone className="h-4 w-4" />}
                onClick={() => handleCallNext(myDocCard.doctorId)}
              >
                Call Next Patient
              </Button>
            )}
          </div>

          {/* Now Serving Spotlight */}
          {myDocCard?.nowServing ? (
            <div className="rounded-xl border border-blue-300 bg-blue-50/70 p-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-blue-800">
                  Now In Consultation
                </div>
                <div className="mt-1 flex items-center gap-3">
                  <span className="font-mono text-2xl font-bold text-[#020B2D]">
                    {myDocCard.nowServing.tokenNumber}
                  </span>
                  <div>
                    <div className="text-base font-bold text-[#020B2D]">
                      {myDocCard.nowServing.patientName}
                    </div>
                    <div className="text-xs text-slate-600">
                      {myDocCard.nowServing.patientUhid} · {myDocCard.nowServing.appointmentType === 'teleconsultation' ? 'Online Video Consultation' : myDocCard.nowServing.roomNumber}
                    </div>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {myDocCard.nowServing.meetingUrl && (
                  <a
                    href={myDocCard.nowServing.meetingUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-400 bg-white px-3 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {myDocCard.nowServing.meetingUrl.includes('meet.google.com')
                      ? 'Join Google Meet'
                      : 'Join Video Room'}
                  </a>
                )}
                {myDocCard.nowServing.appointmentType === 'teleconsultation' &&
                  api.telemedicine.isAssignedDoctor(session, {
                    tenantId: session.tenantId,
                    doctorId: myDocCard.nowServing.doctorId,
                    appointmentId: myDocCard.nowServing.appointmentId,
                  }) && (
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<Video className="h-3.5 w-3.5" />}
                      onClick={() => {
                        const targetId = myDocCard.nowServing?.teleconsultId;
                        if (targetId) {
                          navigate(`/teleconsult/doctor/${targetId}`);
                        } else {
                          pushToast({
                            variant: 'warning',
                            title: 'Video room not initialized yet',
                            message: 'Opening Telemedicine workspace to launch or create this video consultation.',
                          });
                          navigate('/telemedicine');
                        }
                      }}
                    >
                      Open Video Room
                    </Button>
                  )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate(`/emr/encounter/${myDocCard.nowServing!.appointmentId}`)}
                >
                  Open EMR Chart
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                  onClick={() => handleStatusChange(myDocCard.nowServing!, 'completed')}
                >
                  Complete Consultation
                </Button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-5 text-xs text-slate-500">
              No patient currently in consultation. Click <strong>Call Next Patient</strong> to invite the next waiting patient.
            </div>
          )}

          {/* Waiting Queue List */}
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-bold text-[#020B2D] mb-3">
              Waiting Queue ({doctorQueueEntries.filter((e) => e.displayStatus === 'waiting' || e.displayStatus === 'checked_in').length})
            </h3>
            {doctorQueueEntries.length === 0 ? (
              <EmptyState title="No patients scheduled" description="No appointments in this doctor's queue for the selected date." />
            ) : (
              <div className="divide-y divide-slate-100">
                {doctorQueueEntries.map((entry) => (
                  <div key={entry.appointmentId} className="py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-sm font-bold text-[#020B2D] w-16">{entry.tokenNumber}</span>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-[#020B2D]">{entry.patientName}</span>
                          <StatusChip tone={STATUS_META[entry.displayStatus].tone} label={STATUS_META[entry.displayStatus].label} />
                          {entry.appointmentType === 'teleconsultation' && (
                            <StatusChip tone="blue" label="Online Video" />
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {entry.slotTime} · {entry.patientUhid} · {entry.chiefComplaint || 'General consultation'}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {(entry.displayStatus === 'waiting' || entry.displayStatus === 'checked_in') && (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => handleStatusChange(entry, 'in_consultation')}
                        >
                          Start Consultation
                        </Button>
                      )}
                      {entry.displayStatus === 'in_consultation' && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleStatusChange(entry, 'completed')}
                        >
                          Complete
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* GUEST CONSULTATION INVITES & DOCTOR APPROVAL QUEUE (Staff / Doctors only) */}
      {viewMode !== 'patient' && guestInvites.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#020B2D]">Guest Consultation Invites &amp; Approval Gate ({guestInvites.length})</h2>
              <p className="text-xs text-slate-500">
                Unregistered visitors verify via OTP before appearing here. Approve entry to unlock their genuine Google Meet link.
              </p>
            </div>
            <Button variant="outline" size="sm" leftIcon={<RefreshCw className="h-3.5 w-3.5" />} onClick={loadGuestInvites}>
              Refresh
            </Button>
          </div>
          <div className="divide-y divide-slate-100">
            {guestInvites.slice(0, 12).map((inv) => (
              <div key={inv.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-[#020B2D]">{inv.guestName}</span>
                    <span className="font-mono text-[11px] text-slate-500">{inv.guestWhatsAppE164 || inv.guestPhoneE164}</span>
                    <StatusChip
                      tone={
                        inv.doctorApprovalStatus === 'approved'
                          ? 'green'
                          : inv.doctorApprovalStatus === 'waiting_approval'
                            ? 'amber'
                            : inv.doctorApprovalStatus === 'denied'
                              ? 'red'
                              : 'neutral'
                      }
                      label={inv.doctorApprovalStatus.replace('_', ' ')}
                    />
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {inv.doctorName} · {inv.appointmentDate} · {inv.slotTime}
                    {inv.staffHandoffCode ? (
                      <span className="ml-2 font-mono text-slate-700">
                        Verification Code: <strong>{inv.staffHandoffCode}</strong>
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {inv.doctorApprovalStatus !== 'approved' && (
                    <Button variant="primary" size="sm" onClick={() => handleGuestDecision(inv.id, 'approved')}>
                      Approve &amp; Admit
                    </Button>
                  )}
                  {inv.doctorApprovalStatus !== 'denied' && (
                    <Button variant="outline" size="sm" onClick={() => handleGuestDecision(inv.id, 'denied')}>
                      Decline
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* PATIENT QUEUE VIEW */}
      {viewMode === 'patient' && (
        <section className="space-y-4">
          {overview.entries.length === 0 ? (
            <EmptyState
              title="No active appointments in today's waiting room"
              description="Book an OPD or video consultation to view your live queue position and estimated wait time."
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {overview.entries
                .filter((e) => e.displayStatus !== 'cancelled')
                .map((entry) => (
                  <div key={entry.appointmentId} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono text-[11px] text-slate-500">{entry.appointmentNumber}</div>
                        <div className="text-lg font-bold text-[#020B2D]">Token {entry.tokenNumber}</div>
                        <div className="text-xs font-semibold text-slate-700">{entry.patientName}</div>
                      </div>
                      <StatusChip tone={STATUS_META[entry.displayStatus].tone} label={STATUS_META[entry.displayStatus].label} />
                    </div>

                    <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 border border-slate-100 p-3 text-xs">
                      <div>
                        <div className="text-slate-500">Doctor</div>
                        <div className="font-bold text-[#020B2D]">{entry.doctorName}</div>
                        <div className="text-[11px] text-slate-500">{entry.departmentName}</div>
                      </div>
                      <div>
                        <div className="text-slate-500">Queue Position</div>
                        <div className="font-bold text-[#020B2D]">
                          {entry.displayStatus === 'in_consultation'
                            ? 'Your Turn Now'
                            : entry.displayStatus === 'completed'
                              ? 'Completed'
                              : `#${entry.queuePosition}`}
                        </div>
                        <div className="inline-flex items-center gap-1 text-[11px] text-slate-600">
                          <Clock className="h-3 w-3" />
                          {entry.displayStatus === 'in_consultation'
                            ? 'Join now'
                            : entry.displayStatus === 'completed'
                              ? 'Done'
                              : `Est. ${entry.estimatedWaitMinutes} min`}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-slate-500">
                        Doctor status: <strong className="text-[#020B2D]">{AVAIL_META[entry.doctorAvailability].label}</strong>
                      </span>
                      {entry.appointmentType === 'teleconsultation' && entry.meetingUrl && (
                        <a
                          href={entry.meetingUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#020B2D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0F1D4A]"
                        >
                          <Video className="h-3.5 w-3.5" />
                          Join Video Consultation
                        </a>
                      )}
                      {entry.appointmentType === 'teleconsultation' && !entry.meetingUrl && (
                        <Button
                          variant="outline"
                          size="sm"
                          leftIcon={<Video className="h-3.5 w-3.5" />}
                          onClick={() => navigate('/portal')}
                        >
                          Open Teleconsult Portal
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          )}
        </section>
      )}

      {/* Add Patient to Queue Modal */}
      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add Patient to Digital Waiting Room"
        subtitle={`Queue date: ${date}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleAddToQueue}>
              Check-In to Queue
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            label="Patient"
            value={addPatientId}
            onChange={(e) => setAddPatientId(e.target.value)}
            options={patients.map((p) => ({
              value: p.id,
              label: `${p.fullName} (${p.uhid}) · ${p.mobile}`,
            }))}
          />
          <Select
            label="Doctor"
            value={addDoctorId}
            onChange={(e) => setAddDoctorId(e.target.value)}
            options={doctorOptions.map((d) => ({
              value: d.doctorId,
              label: `${d.fullName} (${d.departmentName})`,
            }))}
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Appointment Type"
              value={addType}
              onChange={(e) => setAddType(e.target.value as 'in_person' | 'teleconsultation')}
              options={[
                { value: 'in_person', label: 'In-Person Visit' },
                { value: 'teleconsultation', label: 'Online Video Consult' },
              ]}
            />
            <Select
              label="Priority / Visit Type"
              value={addVisitType}
              onChange={(e) => setAddVisitType(e.target.value as 'new' | 'follow_up' | 'emergency')}
              options={[
                { value: 'new', label: 'Routine / New' },
                { value: 'follow_up', label: 'Follow-Up' },
                { value: 'emergency', label: 'Emergency (Priority 1)' },
              ]}
            />
          </div>
          <Input
            label="Chief Complaint / Reason"
            value={addComplaint}
            onChange={(e) => setAddComplaint(e.target.value)}
            placeholder="e.g., Fever for 2 days, follow-up report review"
          />
        </div>
      </Modal>
    </div>
  );
}
