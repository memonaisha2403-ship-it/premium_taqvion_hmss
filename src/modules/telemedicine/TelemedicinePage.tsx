import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Building2,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  Plus,
  Printer,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api';
import { flushSyncNow, getCloudSyncStatus, pullServerSnapshot, subscribeCloudSync, type CloudSyncStatus } from '../../api/cloudSync';
import { integrationsClient } from '../../api/integrationsClient';
import { doctorMeetingLinksClient, type ActiveConsultationSummary } from '../../api/doctorMeetingLinksClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { PaymentMode } from '../../types/billing';
import type { DayOfWeek, ScheduleSession } from '../../types/opd';
import type { DrugScheduleClass } from '../../types/pharmacy';
import type { DoctorMeetingBookingStatus, TeleconsultSchedule } from '../../types/telemedicine';
import { formatINR, formatISTDateTime } from '../../utils/format';
import {
  buildVideoConsultWhatsAppMessage,
  INVALID_WHATSAPP_NUMBER_MESSAGE,
  isValidGoogleMeetUrl,
  normalizeGoogleMeetHref,
  normalizeWhatsAppDigits,
  WHATSAPP_SHARE_STATUS_LABELS,
  type SupportedMessageLang,
  type WhatsAppShareStatus,
} from '../../utils/whatsappLink';
import { HospitalBrandMark } from '../../components/common/HospitalBrandMark';
import { WhatsAppShareButton } from '../../components/common/WhatsAppShareButton';
import { DoctorMeetingLinksManager } from '../../components/telemedicine/DoctorMeetingLinksManager';
import { VideoConsultModal } from '../../components/telemedicine/VideoConsultModal';
import { Button, ErrorState, Input, Modal, Select, StatusChip } from '../../components/ui';
import { TelemedicineRoomModal } from './TelemedicineRoomModal';

const ALL_DAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DEFAULT_VIDEO_DAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DEFAULT_VIDEO_SESSIONS: ScheduleSession[] = [
  { label: 'Morning Tele-OPD', startTime: '10:00', endTime: '12:00' },
];

type TeleTab = 'queue' | 'book' | 'meeting_links' | 'schedules' | 'policy';
type QueueFilter = 'all' | 'today' | 'waiting' | 'in_progress' | 'upcoming' | 'completed' | 'cancelled';

export function TelemedicinePage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const navigate = useNavigate();
  const { appointmentId: routeAppointmentId } = useParams();

  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<TeleTab>('queue');
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [cloudSync, setCloudSync] = useState<CloudSyncStatus>(() => getCloudSyncStatus());

  // Hospital telemedicine sharing config (zero-API defaults)
  const [shareLang, setShareLang] = useState<SupportedMessageLang>('en');
  const [customTemplates, setCustomTemplates] = useState<{ en?: string; hi?: string; gu?: string } | undefined>(undefined);
  const [allowReceptionJoin, setAllowReceptionJoin] = useState(false);
  const [videoProviderMode, setVideoProviderMode] = useState<'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready'>('jitsi');
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [bookDepartment, setBookDepartment] = useState('');
  const [patientDoctors, setPatientDoctors] = useState<
    {
      doctorId: string;
      doctorName: string;
      designation: string;
      departmentName: string;
      hospitalId: string;
      hospitalName: string;
      branchId: string;
      branchName: string;
      feePaise: number;
      slotLengthMinutes: number;
      workingDays: string[];
      scheduleId: string;
      available: boolean;
    }[]
  >([]);
  const [patientDepartments, setPatientDepartments] = useState<string[]>([]);
  const [patientDoctorsLoading, setPatientDoctorsLoading] = useState(false);
  const [patientDoctorsError, setPatientDoctorsError] = useState<string | null>(null);
  const [patientSlots, setPatientSlots] = useState<{ time: string; available: boolean; sessionLabel: string }[]>([]);
  const [patientSlotsLoading, setPatientSlotsLoading] = useState(false);
  const [patientSlotsError, setPatientSlotsError] = useState<string | null>(null);
  const [docMeetStatus, setDocMeetStatus] = useState<DoctorMeetingBookingStatus | null>(null);
  const [docMeetStatusLoading, setDocMeetStatusLoading] = useState(false);
  const [openingMeetId, setOpeningMeetId] = useState<string | null>(null);
  const [startingConsultId, setStartingConsultId] = useState<string | null>(null);
  const [repairingSessionId, setRepairingSessionId] = useState<string | null>(null);
  const [doctorOpenMeetUrl, setDoctorOpenMeetUrl] = useState<{
    doctorName: string;
    patientName: string;
    url: string;
    mode: 'start' | 'rejoin';
    roomCode?: string;
  } | null>(null);
  const [myDoctorMeetUrl, setMyDoctorMeetUrl] = useState<string | null>(null);
  const [myDoctorHostInfo, setMyDoctorHostInfo] = useState<{
    status?: string;
    message?: string;
    doctorGoogleEmail?: string;
    meetingOrganizerEmail?: string;
  } | null>(null);
  const [completingConsultId, setCompletingConsultId] = useState<string | null>(null);
  const [blockedByActiveConsult, setBlockedByActiveConsult] = useState<{
    active: ActiveConsultationSummary;
    nextTeleconsultId: string;
    nextPatientName: string;
  } | null>(null);
  const [activeBuiltInVideo, setActiveBuiltInVideo] = useState<{
    teleconsultId: string;
    appointmentId: string;
    hospitalId: string;
    patientName: string;
    departmentName?: string;
    roomCode?: string;
    scheduledDate?: string;
    slotTime?: string;
    provider: string;
    meetingUrl: string;
    status: string;
  } | null>(null);

  useEffect(() => subscribeCloudSync((st) => setCloudSync(st)), []);

  useEffect(() => {
    if (!session?.hospitalId || !session?.userId) return;
    if (
      session.activeRoleCode !== 'doctor' &&
      session.activeRoleCode !== 'resident' &&
      session.activeRoleCode !== 'hospital_owner' &&
      session.activeRoleCode !== 'hospital_admin'
    ) {
      return;
    }
    let active = true;
    doctorMeetingLinksClient
      .revealUrl({ hospitalId: session.hospitalId, branchId: session.branchId, doctorId: session.userId })
      .then((res) => {
        if (active) setMyDoctorMeetUrl(res.ok && res.isActive && res.meetingUrl ? res.meetingUrl : null);
      })
      .catch(() => {
        if (active) setMyDoctorMeetUrl(null);
      });
    doctorMeetingLinksClient
      .list({ hospitalId: session.hospitalId, branchId: session.branchId })
      .then((res) => {
        if (!active) return;
        const own = (res.doctors || []).find((d) => d.doctorId === session.userId);
        if (own) {
          setMyDoctorHostInfo({
            status: own.hostPermissionStatus,
            message: own.hostPermissionMessage,
            doctorGoogleEmail: own.doctorGoogleEmail,
            meetingOrganizerEmail: own.meetingOrganizerEmail,
          });
        } else {
          setMyDoctorHostInfo(null);
        }
      })
      .catch(() => {
        if (active) setMyDoctorHostInfo(null);
      });
    return () => {
      active = false;
    };
  }, [session?.hospitalId, session?.branchId, session?.userId, session?.activeRoleCode, tick]);

  useEffect(() => {
    if (!session?.hospitalId) return;
    integrationsClient
      .getConfig(session.hospitalId)
      .then((cfg) => {
        if (cfg.google.videoProviderMode) {
          setVideoProviderMode(cfg.google.videoProviderMode);
        }
        if (cfg.whatsapp.defaultCountryCode) {
          setWaCountryCode(cfg.whatsapp.defaultCountryCode);
        }
        const tplLang = cfg.whatsapp.templateLanguage;
        if (tplLang === 'en' || tplLang === 'hi' || tplLang === 'gu') {
          setShareLang(tplLang);
        }
        if (cfg.whatsapp.customShareTemplates) {
          setCustomTemplates(cfg.whatsapp.customShareTemplates);
        }
        setAllowReceptionJoin(Boolean(cfg.whatsapp.allowReceptionJoin));
      })
      .catch(() => {
        // Fall back gracefully to zero-API defaults
      });
  }, [session?.hospitalId]);

  // Reception booking form (supports Existing Patient OR Quick Register without email)
  const [patientMode, setPatientMode] = useState<'existing' | 'new'>('existing');
  const [newPatientName, setNewPatientName] = useState('');
  const [newPatientSex, setNewPatientSex] = useState<'M' | 'F' | 'O'>('M');
  const [newPatientAge, setNewPatientAge] = useState('30');
  const [patientId, setPatientId] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [schedDate, setSchedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [slotTime, setSlotTime] = useState('');
  const [complaint, setComplaint] = useState('');
  const [isFirstConsult, setIsFirstConsult] = useState(false);
  const [waCountryCode, setWaCountryCode] = useState('+91');
  const [waMobileInput, setWaMobileInput] = useState('');
  const [bookingBusy, setBookingBusy] = useState(false);
  const [retryingRoom, setRetryingRoom] = useState(false);
  const [retryingSync, setRetryingSync] = useState(false);
  const [checkingRoom, setCheckingRoom] = useState(false);
  const [shareStatuses, setShareStatuses] = useState<Record<string, WhatsAppShareStatus>>({});
  const [confirmedBooking, setConfirmedBooking] = useState<{
    teleconsultId: string;
    appointmentId: string;
    roomCode: string;
    appointmentStatus: 'confirmed' | 'pending' | 'cancelled';
    patientName: string;
    patientUhid: string;
    whatsappE164: string;
    doctorId: string;
    doctorName: string;
    departmentName: string;
    scheduledDate: string;
    slotTime: string;
    slotLengthMinutes: number;
    feePaise: number;
    patientJoinUrl?: string;
    consultJoinUrl?: string;
    meetingUrl?: string;
    provider?: 'google_meet_manual' | 'jitsi' | 'google_meet' | 'manual';
    roomStatus: 'PENDING' | 'READY' | 'ROOM_PENDING' | 'FAILED';
    roomError?: string;
    shareStatus: WhatsAppShareStatus;
    shareAttemptedAt?: string;
    cloudSyncState: 'pending' | 'synced' | 'failed';
    cloudSyncError?: string;
  } | null>(null);

  // Payment modal
  const [paySessionId, setPaySessionId] = useState<string | null>(null);
  const [payMode, setPayMode] = useState<PaymentMode>('upi');
  const [payRef, setPayRef] = useState('UPI-DESK-REF');

  // Add / Edit Teleconsult Doctor Schedule modal
  const [schModalOpen, setSchModalOpen] = useState(false);
  const [editSchId, setEditSchId] = useState<string | null>(null);
  const [schDoctorId, setSchDoctorId] = useState('');
  const [schBranchId, setSchBranchId] = useState('');
  const [schDays, setSchDays] = useState<DayOfWeek[]>(DEFAULT_VIDEO_DAYS);
  const [schSessions, setSchSessions] = useState<ScheduleSession[]>(DEFAULT_VIDEO_SESSIONS);
  const [schFeeInr, setSchFeeInr] = useState('500');
  const [schSlotMins, setSchSlotMins] = useState('15');
  const [schMaxSlots, setSchMaxSlots] = useState('8');
  const [schIsActive, setSchIsActive] = useState(true);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<TeleconsultSchedule | null>(null);
  const [deleteReason, setDeleteReason] = useState('');

  const isPatientPortal = session?.activeRoleCode === 'patient_portal';

  // Reset stale role/hospital/department/doctor/slot state whenever identity or hospital changes
  useEffect(() => {
    setBookDepartment('');
    setDoctorId('');
    setSlotTime('');
    setPatientDoctors([]);
    setPatientDepartments([]);
    setPatientDoctorsError(null);
    setPatientSlots([]);
    setPatientSlotsError(null);
    setConfirmedBooking(null);
    if (session?.activeRoleCode === 'patient_portal' && (tab === 'meeting_links' || tab === 'schedules' || tab === 'policy')) {
      setTab('book');
    }
  }, [session?.userId, session?.activeRoleCode, session?.tenantId, session?.hospitalId]);

  const workspace = useMemo(() => {
    void tick;
    if (!session) return { error: 'Sign in required' };
    try {
      const ws = api.telemedicine.getWorkspaceData(session);
      const canFetchDoctors = can('telemedicine.approve') || session.activeRoleCode === 'doctor';
      const allEligible = canFetchDoctors ? api.telemedicine.getEligibleDoctors(session) : [];
      const eligibleDoctors =
        can('telemedicine.approve') || session.activeRoleCode !== 'doctor'
          ? allEligible
          : allEligible.filter((d) => d.doctorId === session.userId);
      const patients =
        !isPatientPortal && can('patients.view') ? api.patients.search(session, '') : [];
      const hospitalTeleDoctors = api.telemedicine.getHospitalTeleconsultDoctors(session, {
        hospitalId: session.hospitalId,
      });
      return { ws, eligibleDoctors, patients, hospitalTeleDoctors, error: null };
    } catch (err) {
      return {
        ws: null,
        eligibleDoctors: [],
        patients: [],
        hospitalTeleDoctors: [],
        error: err instanceof Error ? err.message : 'Unable to load telemedicine',
      };
    }
  }, [session, can, tick, isPatientPortal]);

  // Fetch hospital-wise eligible doctors via patient-safe API when signed in as Patient Portal
  useEffect(() => {
    if (!session || !isPatientPortal) return;
    if (!session.sessionToken) {
      try {
        const localAll = api.telemedicine.getHospitalTeleconsultDoctors(session, {
          hospitalId: session.hospitalId,
        });
        const localFiltered = bookDepartment
          ? localAll.filter((d) => d.departmentName === bookDepartment)
          : localAll;
        setPatientDoctors(localFiltered);
        setPatientDepartments(Array.from(new Set(localAll.map((d) => d.departmentName).filter(Boolean))).sort());
        setPatientDoctorsError(null);
      } catch {
        setPatientDoctors([]);
        setPatientDoctorsError('Unable to load availability. Please try again.');
      } finally {
        setPatientDoctorsLoading(false);
      }
      return;
    }

    let cancelled = false;
    setPatientDoctorsLoading(true);
    setPatientDoctorsError(null);
    doctorMeetingLinksClient
      .getPatientTeleconsultDoctors({
        hospitalId: session.hospitalId,
        department: bookDepartment || undefined,
      })
      .then((res) => {
        if (cancelled) return;
        setPatientDoctors(res.doctors || []);
        setPatientDepartments(res.departments || []);
        setPatientDoctorsError(null);
      })
      .catch(() => {
        if (cancelled) return;
        setPatientDoctors([]);
        setPatientDoctorsError('Unable to load availability. Please try again.');
      })
      .finally(() => {
        if (!cancelled) setPatientDoctorsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.userId, session?.activeRoleCode, session?.tenantId, session?.hospitalId, session?.sessionToken, isPatientPortal, bookDepartment, tick]);

  const bookingDepartments = useMemo(() => {
    if (isPatientPortal) return patientDepartments;
    const list = workspace.hospitalTeleDoctors || [];
    return Array.from(new Set(list.map((s) => s.departmentName).filter(Boolean))).sort();
  }, [isPatientPortal, patientDepartments, workspace.hospitalTeleDoctors]);

  const bookingDoctorOptions = useMemo(() => {
    if (isPatientPortal) return patientDoctors;
    const list = workspace.hospitalTeleDoctors || [];
    if (!bookDepartment) return list;
    return list.filter((s) => s.departmentName === bookDepartment);
  }, [isPatientPortal, patientDoctors, workspace.hospitalTeleDoctors, bookDepartment]);

  const filteredBookingSchedules = useMemo(() => {
    const list = workspace.ws?.schedules || [];
    if (!bookDepartment) return list;
    return list.filter((s) => s.departmentName === bookDepartment);
  }, [workspace.ws?.schedules, bookDepartment]);

  const activeDocId =
    doctorId && bookingDoctorOptions.some((d) => d.doctorId === doctorId)
      ? doctorId
      : bookingDoctorOptions[0]?.doctorId || '';
  const selectedHospitalDoctor = bookingDoctorOptions.find((d) => d.doctorId === activeDocId) || null;
  const activePatientId = isPatientPortal
    ? (() => {
        try {
          return session ? api.patientPortal.getPortalDashboard(session).activePatient.id : '';
        } catch {
          return '';
        }
      })()
    : patientId || workspace.patients?.[0]?.id || '';

  // Check selected doctor's Google Meet config status (NEVER returns raw URL before booking!)
  useEffect(() => {
    if (!session?.hospitalId || !activeDocId || tab !== 'book') {
      setDocMeetStatus(null);
      return;
    }
    const sched = filteredBookingSchedules.find((s) => s.doctorId === activeDocId);
    let cancelled = false;
    setDocMeetStatus(null);
    setDocMeetStatusLoading(true);
    doctorMeetingLinksClient
      .getBookingStatus({
        hospitalId: session.hospitalId,
        branchId: sched?.branchId,
        doctorId: activeDocId,
      })
      .then((res) => {
        if (!cancelled) setDocMeetStatus(res);
      })
      .catch(() => {
        if (!cancelled) setDocMeetStatus(null);
      })
      .finally(() => {
        if (!cancelled) setDocMeetStatusLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.hospitalId, activeDocId, tab, filteredBookingSchedules, tick]);

  // Fetch patient-safe slots from server whenever doctor or date changes
  useEffect(() => {
    if (!session || !isPatientPortal) return;
    if (!activeDocId || !schedDate) {
      setPatientSlots([]);
      setPatientSlotsError(null);
      setPatientSlotsLoading(false);
      return;
    }
    if (!session.sessionToken) {
      try {
        setPatientSlots(
          api.telemedicine.getAvailableSlots(session, activeDocId, schedDate, selectedHospitalDoctor?.branchId)
        );
        setPatientSlotsError(null);
      } catch {
        setPatientSlots([]);
        setPatientSlotsError('Unable to load availability. Please try again.');
      } finally {
        setPatientSlotsLoading(false);
      }
      return;
    }

    let cancelled = false;
    setPatientSlots([]);
    setPatientSlotsLoading(true);
    setPatientSlotsError(null);
    doctorMeetingLinksClient
      .getPatientTeleconsultSlots({
        hospitalId: session.hospitalId,
        branchId: selectedHospitalDoctor?.branchId,
        doctorId: activeDocId,
        date: schedDate,
      })
      .then((res) => {
        if (cancelled) return;
        setPatientSlots(res.slots || []);
        setPatientSlotsError(null);
      })
      .catch(() => {
        if (cancelled) return;
        setPatientSlots([]);
        setPatientSlotsError('Unable to load availability. Please try again.');
      })
      .finally(() => {
        if (!cancelled) setPatientSlotsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.userId, session?.tenantId, session?.hospitalId, session?.sessionToken, isPatientPortal, activeDocId, selectedHospitalDoctor?.branchId, schedDate, tick]);

  const staffSlots = useMemo(() => {
    void tick;
    if (!session || isPatientPortal || !activeDocId || !schedDate) return [];
    try {
      return api.telemedicine.getAvailableSlots(session, activeDocId, schedDate, selectedHospitalDoctor?.branchId);
    } catch {
      return [];
    }
  }, [session, isPatientPortal, activeDocId, selectedHospitalDoctor?.branchId, schedDate, tick]);

  const slots = isPatientPortal ? patientSlots : staffSlots;

  const refresh = () => setTick((t) => t + 1);

  // Live waiting-room synchronization for doctors & reception while viewing My Online Appointments / Queue
  useEffect(() => {
    if (!session?.hospitalId || tab !== 'queue') return;
    let active = true;
    const syncId = window.setInterval(() => {
      void pullServerSnapshot(false)
        .then((updated) => {
          if (active && updated) setTick((t) => t + 1);
        })
        .catch(() => {});
    }, 8000);
    return () => {
      active = false;
      window.clearInterval(syncId);
    };
  }, [session?.hospitalId, tab]);

  // Auto-open matching room when navigated via /teleconsult/doctor/:appointmentId (assigned doctor only)
  useEffect(() => {
    if (!routeAppointmentId || !session || !workspace.ws?.sessions?.length) return;
    const match = workspace.ws.sessions.find(
      (s) => s.id === routeAppointmentId || s.appointmentId === routeAppointmentId
    );
    if (match) {
      setTab('queue');
      if (api.telemedicine.isAssignedDoctor(session, match)) {
        setActiveRoomId(match.id);
      } else {
        pushToast({
          variant: 'info',
          title: 'Assigned Doctor & Patient Only',
          message: `Only ${match.doctorName} and the linked patient can join this live video room. Use the queue controls to share the patient link or manage this appointment.`,
        });
        navigate('/telemedicine', { replace: true });
      }
    }
  }, [routeAppointmentId, session, workspace.ws?.sessions, navigate, pushToast]);

  if (!session) return null;
  if (workspace.error || !workspace.ws) {
    return <ErrorState title="Telemedicine Workspace Unavailable" message={workspace.error ?? 'Unknown error'} />;
  }

  const { ws, eligibleDoctors, patients } = workspace;
  const { schedules, allSchedules, scheduleLocations, sessions, policy, notifications, reports } = ws;

  const canManageSchedule = (targetDoctorId?: string) => {
    if (can('telemedicine.approve')) return true;
    if (session.activeRoleCode === 'doctor') {
      return !targetDoctorId || targetDoctorId === session.userId;
    }
    return false;
  };

  const myOrBranchSessions =
    session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident'
      ? sessions.filter((s) => api.telemedicine.isAssignedDoctor(session, s))
      : sessions;

  const waitingQueue = myOrBranchSessions.filter(
    (s) => s.status === 'booked' || s.status === 'patient_waiting' || s.status === 'in_consultation'
  );

  const todayIso = new Date().toISOString().slice(0, 10);
  const displayedSessions = myOrBranchSessions.filter((s) => {
    if (queueFilter === 'all') return true;
    if (queueFilter === 'today') return s.scheduledDate === todayIso;
    if (queueFilter === 'waiting') return s.status === 'patient_waiting';
    if (queueFilter === 'in_progress') return s.status === 'in_consultation';
    if (queueFilter === 'upcoming') return s.status === 'booked';
    if (queueFilter === 'completed') return s.status === 'completed';
    if (queueFilter === 'cancelled') return s.status === 'cancelled' || s.status === 'no_show' || s.status === 'technical_failure';
    return true;
  });

  const selectedSchedule = filteredBookingSchedules.find((s) => s.doctorId === activeDocId);
  const selectedSlotTime =
    slotTime && slots.some((s) => s.time === slotTime && s.available)
      ? slotTime
      : slots.find((s) => s.available)?.time || '';

  const activeCount = allSchedules.filter((s) => s.isActive).length;
  const pausedCount = allSchedules.length - activeCount;
  const unscheduledDoctors = eligibleDoctors.filter((d) => !d.hasSchedule);
  const editingSchedule = editSchId ? allSchedules.find((s) => s.id === editSchId) ?? null : null;
  const selectedEligibleDoctor = eligibleDoctors.find((d) => d.doctorId === schDoctorId) ?? null;

  const selectedPatientObj = workspace.patients.find((p) => p.id === activePatientId);
  const effectiveWaRaw = waMobileInput.trim() || (selectedPatientObj?.mobile ?? '').replace(/^\+\d{1,3}/, '').replace(/\D+/g, '').slice(-10);

  const toE164 = (cc: string, rawPhone: string): string | null => {
    const cleanCc = cc.replace(/\D+/g, '') || '91';
    const rawDigits = rawPhone.replace(/\D+/g, '');
    if (!rawDigits) return null;
    if (rawPhone.trim().startsWith('+')) {
      const normalized = `+${rawDigits}`;
      return /^\+[1-9]\d{9,14}$/.test(normalized) ? normalized : null;
    }
    const digits = normalizeWhatsAppDigits(rawDigits, cleanCc) || `${cleanCc}${rawDigits}`;
    const candidate = `+${digits}`;
    return /^\+[1-9]\d{9,14}$/.test(candidate) ? candidate : null;
  };

  const isAdminSession =
    session.isSuperAdmin ||
    ['hospital_owner', 'hospital_admin', 'tenant_admin', 'super_admin'].includes(session.activeRoleCode);

  const safeHospitalName =
    session.availableHospitals?.find((h) => h.hospitalId === session.hospitalId)?.hospitalName ||
    Object.values(scheduleLocations)[0]?.hospitalName ||
    'Hospital';

  const toFriendlyError = (err: unknown, fallback: string): string => {
    const raw = err instanceof Error ? err.message : String(err || '');
    if (!raw) return fallback;
    if (!isAdminSession && /Missing permission|hospitals\.view/i.test(raw)) {
      return 'You do not have permission for this administrative detail. Please contact Hospital Administration if this issue persists.';
    }
    return raw;
  };

  const resolveCanonicalShareUrl = (b: {
    provider?: string;
    videoProvider?: string;
    meetingUrl?: string;
    consultJoinUrl?: string;
    patientJoinUrl?: string;
  }): string => {
    const prov = b.provider || b.videoProvider || '';
    const isGoogleMeet = prov === 'google_meet_manual' || prov === 'google_meet';
    const meetUrl =
      normalizeGoogleMeetHref(b.meetingUrl) ||
      normalizeGoogleMeetHref(b.consultJoinUrl) ||
      normalizeGoogleMeetHref(b.patientJoinUrl);
    if (meetUrl) return meetUrl;
    if (isGoogleMeet) {
      // STRICT: Never fall back to internal /teleconsult/patient/ or /consult/join/ URL for Google Meet.
      return '';
    }
    return toCanonicalJoinUrl(b.consultJoinUrl, b.patientJoinUrl) || b.meetingUrl || '';
  };

  const toCanonicalJoinUrl = (rawUrl?: string, patientJoinUrl?: string): string | undefined => {
    const directMeet = normalizeGoogleMeetHref(patientJoinUrl) || normalizeGoogleMeetHref(rawUrl);
    if (directMeet) return directMeet;
    if (patientJoinUrl) {
      return patientJoinUrl.startsWith('http')
        ? patientJoinUrl
        : `${typeof window !== 'undefined' ? window.location.origin : ''}${patientJoinUrl}`;
    }
    if (!rawUrl) return undefined;
    const match = rawUrl.match(/\/(?:consult\/join|teleconsult\/patient)\/([A-Za-z0-9_-]+)/);
    if (match && typeof window !== 'undefined') {
      return `${window.location.origin}/teleconsult/patient/${match[1]}`;
    }
    return rawUrl;
  };

  const buildShareMessageForBooking = (
    b: {
      patientName: string;
      patientUhid?: string;
      doctorName: string;
      departmentName?: string;
      scheduledDate: string;
      slotTime: string;
      roomCode: string;
      provider?: string;
      videoProvider?: string;
      patientJoinUrl?: string;
      consultJoinUrl?: string;
      meetingUrl?: string;
    },
    kind: 'confirmation' | 'rescheduled' | 'cancelled' = 'confirmation'
  ) => {
    const joinUrl = kind === 'cancelled' ? '' : resolveCanonicalShareUrl(b);
    return buildVideoConsultWhatsAppMessage({
      hospitalName: safeHospitalName,
      patientName: b.patientName,
      patientUhid: b.patientUhid,
      doctorName: b.doctorName,
      departmentName: b.departmentName,
      appointmentDate: b.scheduledDate,
      slotTime: b.slotTime,
      joinUrl,
      roomCode: b.roomCode,
      event: kind,
      language: shareLang,
      customTemplate: kind === 'confirmation' ? customTemplates?.[shareLang] : undefined,
    });
  };

  const trackWhatsAppShare = (
    teleconsultId: string,
    appointmentId: string | undefined,
    status: WhatsAppShareStatus,
    updateConfirmed = false
  ) => {
    setShareStatuses((prev) => ({ ...prev, [teleconsultId]: status }));
    if (updateConfirmed) {
      setConfirmedBooking((prev) =>
        prev && prev.teleconsultId === teleconsultId
          ? { ...prev, shareStatus: status, shareAttemptedAt: new Date().toISOString() }
          : prev
      );
    }
    if (status === 'not_shared') return;
    void integrationsClient
      .recordWhatsAppShareEvent({
        hospitalId: session.hospitalId,
        teleconsultId,
        status,
      })
      .catch(() => {
        // Non-blocking audit event
      });
  };

  const provisionVideoRoom = async (
    target: {
      teleconsultId: string;
      appointmentId: string;
      patientName: string;
      doctorName: string;
      scheduledDate: string;
      slotTime: string;
      slotLengthMinutes: number;
    },
    forceRegenerate = false
  ): Promise<{
    roomStatus: 'READY' | 'ROOM_PENDING' | 'FAILED';
    patientJoinUrl?: string;
    consultJoinUrl?: string;
    meetingUrl?: string;
    provider?: 'google_meet_manual' | 'jitsi' | 'google_meet' | 'manual';
    roomError?: string;
  }> => {
    try {
      const startIso = new Date(`${target.scheduledDate}T${target.slotTime}:00`).toISOString();
      const preferredProvider =
        videoProviderMode === 'google_meet_manual' ||
        docMeetStatus?.configStatus === 'configured' ||
        docMeetStatus?.configStatus === 'disabled'
          ? 'google_meet_manual'
          : undefined;
      const gen = await integrationsClient.generateVideoMeeting({
        hospitalId: session.hospitalId,
        teleconsultId: target.teleconsultId,
        appointmentId: target.appointmentId,
        provider: preferredProvider,
        forceRegenerate,
        summary: `Video Consultation: ${target.patientName} with ${target.doctorName}`,
        startIso: Number.isNaN(Date.parse(startIso)) ? new Date().toISOString() : startIso,
        durationMinutes: target.slotLengthMinutes || 15,
      });
      const isGoogleMeet = gen.provider === 'google_meet_manual' || gen.provider === 'google_meet';
      const canonicalMeet = isGoogleMeet
        ? normalizeGoogleMeetHref(gen.meetingUrl) ||
          normalizeGoogleMeetHref(gen.patientJoinUrl) ||
          normalizeGoogleMeetHref(gen.consultJoinUrl)
        : '';
      if (isGoogleMeet) {
        if (gen.status === 'READY' && canonicalMeet) {
          return {
            roomStatus: 'READY',
            patientJoinUrl: canonicalMeet,
            consultJoinUrl: canonicalMeet,
            meetingUrl: canonicalMeet,
            provider: gen.provider,
          };
        }
        return {
          roomStatus: 'ROOM_PENDING',
          provider: gen.provider,
          roomError:
            'Google Meet link is not configured for the selected doctor. Please configure the doctor’s meeting link before confirming this video consultation.',
        };
      }
      const patientUrl = toCanonicalJoinUrl(gen.consultJoinUrl, gen.patientJoinUrl);
      if (gen.status === 'READY' && (patientUrl || gen.meetingUrl)) {
        return {
          roomStatus: 'READY',
          patientJoinUrl: patientUrl,
          consultJoinUrl: gen.consultJoinUrl,
          meetingUrl: gen.meetingUrl,
          provider: gen.provider,
        };
      }
      return {
        roomStatus: 'FAILED',
        roomError: 'Video room was not marked ready by the server. Please retry.',
      };
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'DOCTOR_MEETING_NOT_CONFIGURED' || code === 'DOCTOR_MEETING_DISABLED') {
        return {
          roomStatus: 'ROOM_PENDING',
          provider: 'google_meet_manual',
          roomError:
            err instanceof Error
              ? err.message
              : 'Google Meet link is not configured for this doctor. Configure it in Manage Doctor Meeting Links and click Retry Room Creation.',
        };
      }
      return {
        roomStatus: 'FAILED',
        roomError: toFriendlyError(
          err,
          'Unable to create the video consultation room. Please retry.'
        ),
      };
    }
  };

  const handleBook = async () => {
    if (!activeDocId || !selectedSlotTime) {
      pushToast({ variant: 'error', title: 'Select doctor and an available teleconsult slot.' });
      return;
    }

    if (isPatientPortal) {
      if (!activePatientId) {
        pushToast({ variant: 'error', title: 'Unable to verify your patient profile.' });
        return;
      }
      setBookingBusy(true);
      try {
        if (session.sessionToken) {
          const booked = await doctorMeetingLinksClient.bookPatientTeleconsultation({
            patientId: activePatientId,
            doctorId: activeDocId,
            hospitalId: session.hospitalId,
            scheduledDate: schedDate,
            slotTime: selectedSlotTime,
            chiefComplaint: complaint || 'Video Teleconsultation from Portal',
          });
          setComplaint('');
          setSlotTime('');
          await pullServerSnapshot(true);
          pushToast({
            variant: 'success',
            title: `Video Teleconsult Booked (${booked.teleconsult.roomCode})`,
            message: `Doctor: ${booked.teleconsult.doctorName} · Fee: ${formatINR(booked.teleconsult.feePaise)}.`,
          });
          refresh();
          setTab('queue');
          return;
        }
        const tc = api.telemedicine.bookTeleconsultation(session, {
          patientId: activePatientId,
          doctorId: activeDocId,
          scheduledDate: schedDate,
          slotTime: selectedSlotTime,
          chiefComplaint: complaint || 'Video Teleconsultation from Portal',
        });
        setComplaint('');
        setSlotTime('');
        pushToast({
          variant: 'success',
          title: `Video Teleconsult Booked (${tc.roomCode})`,
          message: `Doctor: ${tc.doctorName} · Fee: ${formatINR(tc.feePaise)}.`,
        });
        refresh();
        setTab('queue');
      } catch (err) {
        pushToast({
          variant: 'error',
          title: 'Booking blocked',
          message: toFriendlyError(err, 'Unable to confirm appointment.'),
        });
      } finally {
        setBookingBusy(false);
      }
      return;
    }

    if (patientMode === 'existing' && !activePatientId) {
      pushToast({ variant: 'error', title: 'Select a patient or switch to Quick Register New Patient.' });
      return;
    }
    if (patientMode === 'new' && newPatientName.trim().length < 2) {
      pushToast({ variant: 'error', title: 'Enter the new patient full name.' });
      return;
    }
    const whatsappE164 = toE164(waCountryCode, effectiveWaRaw);
    if (!whatsappE164) {
      pushToast({
        variant: 'error',
        title: 'Invalid WhatsApp number',
        message: INVALID_WHATSAPP_NUMBER_MESSAGE,
      });
      return;
    }

    setBookingBusy(true);
    try {
      let targetPatientId = activePatientId;
      if (patientMode === 'new') {
        const local10 = whatsappE164.replace(/\D+/g, '').slice(-10);
        if (!/^[6-9]\d{9}$/.test(local10) && local10.length !== 10) {
          pushToast({
            variant: 'error',
            title: 'Invalid mobile number',
            message: 'Quick registration requires a 10-digit mobile number (no email required).',
          });
          setBookingBusy(false);
          return;
        }
        const hosp = api.admin.getHospitals(session).find((h) => h.id === session.hospitalId);
        const ageNum = Math.max(18, Math.min(120, Number(newPatientAge) || 30));
        const newPatient = api.patients.create(session, {
          fullName: newPatientName.trim(),
          sex: newPatientSex,
          estimatedAge: ageNum,
          mobile: local10,
          city: hosp?.address?.city || 'Ahmedabad',
          state: hosp?.address?.state || 'Gujarat',
          pinCode: hosp?.address?.pinCode && /^\d{6}$/.test(hosp.address.pinCode) ? hosp.address.pinCode : '380001',
          payerClass: 'cash',
          consents: {
            treatment: true,
            data_sharing: false,
            communication: true,
            language: shareLang,
          },
          duplicateOverrideReason: 'Quick registered during online video consultation booking',
        });
        targetPatientId = newPatient.id;
        setPatientId(newPatient.id);
        setPatientMode('existing');
        setNewPatientName('');
      }

      const created = api.telemedicine.bookTeleconsultation(session, {
        patientId: targetPatientId,
        doctorId: activeDocId,
        scheduledDate: schedDate,
        slotTime: selectedSlotTime,
        chiefComplaint: complaint,
        isFirstConsult,
      });

      const baseBooking = {
        teleconsultId: created.id,
        appointmentId: created.appointmentId || created.id,
        roomCode: created.roomCode,
        appointmentStatus: 'confirmed' as const,
        patientName: created.patientName,
        patientUhid: created.patientUhid,
        whatsappE164,
        doctorId: created.doctorId,
        doctorName: created.doctorName,
        departmentName: created.departmentName,
        scheduledDate: created.scheduledDate,
        slotTime: created.slotTime,
        slotLengthMinutes: selectedSchedule?.slotLengthMinutes ?? 15,
        feePaise: created.feePaise,
        roomStatus: 'PENDING' as const,
        shareStatus: 'not_shared' as WhatsAppShareStatus,
        cloudSyncState: 'pending' as const,
      };
      setConfirmedBooking(baseBooking);
      setComplaint('');
      setSlotTime('');

      // 1. Flush confirmed appointment to cloud BEFORE provisioning the room
      const synced = await flushSyncNow().catch(() => false);
      const syncErr = synced ? undefined : getCloudSyncStatus().lastError || 'Cloud sync is still pending.';
      setConfirmedBooking((prev) =>
        prev && prev.teleconsultId === created.id
          ? {
              ...prev,
              cloudSyncState: synced ? 'synced' : 'failed',
              cloudSyncError: syncErr,
            }
          : prev
      );

      // 2. Provision secure video consultation room automatically (no email required)
      const roomRes = await provisionVideoRoom(baseBooking);
      const initialShareStatus: WhatsAppShareStatus = roomRes.roomStatus === 'READY' ? 'message_prepared' : 'not_shared';
      setConfirmedBooking((prev) =>
        prev && prev.teleconsultId === created.id
          ? {
              ...prev,
              roomStatus: roomRes.roomStatus,
              patientJoinUrl: roomRes.patientJoinUrl,
              consultJoinUrl: roomRes.consultJoinUrl,
              meetingUrl: roomRes.meetingUrl,
              provider: roomRes.provider,
              roomError: roomRes.roomError,
              shareStatus: initialShareStatus,
            }
          : prev
      );
      if (initialShareStatus === 'message_prepared') {
        trackWhatsAppShare(created.id, baseBooking.appointmentId, 'message_prepared', false);
      }

      if (roomRes.roomStatus === 'READY') {
        const postSync = await flushSyncNow().catch(() => false);
        setConfirmedBooking((prev) =>
          prev && prev.teleconsultId === created.id
            ? {
                ...prev,
                cloudSyncState: postSync ? 'synced' : prev.cloudSyncState,
                cloudSyncError: postSync ? undefined : prev.cloudSyncError,
              }
            : prev
        );
      }

      pushToast({
        variant: roomRes.roomStatus === 'READY' ? 'success' : 'warning',
        title:
          roomRes.roomStatus === 'READY'
            ? `Appointment & Video Room Ready (${created.roomCode})`
            : `Appointment Confirmed (${created.roomCode}) — Room Pending Retry`,
        message:
          roomRes.roomStatus === 'READY'
            ? `Fee posted (${formatINR(created.feePaise)}). Ready to share on WhatsApp or copy the consultation link.`
            : roomRes.roomError || 'Appointment is saved. Click Retry Room Creation to provision the video link.',
      });
      refresh();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Booking blocked',
        message: toFriendlyError(err, 'Unable to confirm appointment.'),
      });
    } finally {
      setBookingBusy(false);
    }
  };

  const handleRetryRoomCreation = async (forceRegenerate = false) => {
    if (!confirmedBooking) return;
    setRetryingRoom(true);
    setConfirmedBooking((prev) =>
      prev ? { ...prev, roomStatus: 'PENDING', roomError: undefined } : prev
    );
    try {
      const synced = await flushSyncNow().catch(() => false);
      const roomRes = await provisionVideoRoom(confirmedBooking, forceRegenerate);
      setConfirmedBooking((prev) =>
        prev
          ? {
              ...prev,
              roomStatus: roomRes.roomStatus,
              patientJoinUrl: roomRes.patientJoinUrl ?? (forceRegenerate ? undefined : prev.patientJoinUrl),
              consultJoinUrl: roomRes.consultJoinUrl ?? (forceRegenerate ? undefined : prev.consultJoinUrl),
              meetingUrl: roomRes.meetingUrl ?? (forceRegenerate ? undefined : prev.meetingUrl),
              provider: roomRes.provider ?? prev.provider,
              roomError: roomRes.roomError,
              shareStatus: roomRes.roomStatus === 'READY' ? 'message_prepared' : prev.shareStatus,
              cloudSyncState: synced ? 'synced' : prev.cloudSyncState,
            }
          : prev
      );
      if (roomRes.roomStatus === 'READY') {
        void flushSyncNow();
        pushToast({
          variant: 'success',
          title: forceRegenerate ? 'New video room generated' : 'Video consultation room is READY',
          message: 'You can now share the updated consultation link on WhatsApp.',
        });
      } else {
        pushToast({
          variant: 'error',
          title: 'Room creation failed',
          message: roomRes.roomError || 'Unable to provision the video consultation room.',
        });
      }
      refresh();
    } finally {
      setRetryingRoom(false);
    }
  };

  const handleCheckRoomStatus = async () => {
    if (!confirmedBooking) return;
    setCheckingRoom(true);
    try {
      const token =
        confirmedBooking.patientJoinUrl?.match(/\/teleconsult\/patient\/([A-Za-z0-9_-]+)/)?.[1] ||
        confirmedBooking.consultJoinUrl?.match(/\/consult\/join\/([A-Za-z0-9_-]+)/)?.[1];
      if (!token) {
        const directMeetUrl =
          normalizeGoogleMeetHref(confirmedBooking.meetingUrl) ||
          normalizeGoogleMeetHref(confirmedBooking.consultJoinUrl) ||
          normalizeGoogleMeetHref(confirmedBooking.patientJoinUrl);
        pushToast({
          variant: directMeetUrl || confirmedBooking.roomStatus === 'READY' ? 'success' : 'warning',
          title: directMeetUrl
            ? 'Room READY — Google Meet Linked'
            : `Room Status: ${confirmedBooking.roomStatus}`,
          message: directMeetUrl
            ? `Direct Google Meet link is ready for ${confirmedBooking.doctorName}: ${directMeetUrl}`
            : confirmedBooking.roomError || 'Click Retry Room Creation to generate a fresh patient link.',
        });
        return;
      }
      const info = await integrationsClient.getConsultJoinInfo(token);
      pushToast({
        variant: info.consultationEnded ? 'info' : 'success',
        title: info.consultationEnded
          ? 'Consultation Ended'
          : info.doctorJoined
            ? 'Room READY — Doctor Joined'
            : 'Room READY — Waiting for Doctor',
        message: `${info.doctorName} · ${info.appointmentDate} ${info.slotTime}`,
      });
    } catch (err) {
      pushToast({
        variant: 'warning',
        title: 'Room link check failed',
        message: err instanceof Error ? err.message : 'Unable to verify room status right now.',
      });
    } finally {
      setCheckingRoom(false);
    }
  };

  const handleRetryCloudSync = async () => {
    setRetryingSync(true);
    try {
      const ok = await flushSyncNow().catch(() => false);
      const err = ok ? undefined : getCloudSyncStatus().lastError || 'Unable to sync right now.';
      setConfirmedBooking((prev) =>
        prev ? { ...prev, cloudSyncState: ok ? 'synced' : 'failed', cloudSyncError: err } : prev
      );
      pushToast({
        variant: ok ? 'success' : 'warning',
        title: ok ? 'Cloud sync completed' : 'Cloud sync still pending',
        message: err,
      });
    } finally {
      setRetryingSync(false);
    }
  };

  const handleCollectPayment = () => {
    if (!paySessionId) return;
    try {
      api.telemedicine.collectPreVisitPayment(session, paySessionId, {
        mode: payMode,
        reference: payRef,
      });
      setPaySessionId(null);
      pushToast({ variant: 'success', title: 'Pre-visit teleconsultation fee collected' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Payment error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleMarkOutcome = (id: string, outcome: 'no_show' | 'cancelled' | 'technical_failure') => {
    try {
      api.telemedicine.completeOrCloseSession(session, id, {
        outcome,
        reasonOrNotes: `Updated from workspace queue (${outcome})`,
      });
      pushToast({ variant: 'info', title: `Updated to ${outcome.replace('_', ' ')}` });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Transition blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleDoctorReady = (id: string) => {
    try {
      api.telemedicine.sendDoctorReadyAlert(session, id);
      pushToast({ variant: 'success', title: '"Doctor is ready" notification sent to patient' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Alert failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleRepairSessionProvider = async (tc: (typeof sessions)[number]) => {
    setRepairingSessionId(tc.id);
    try {
      await flushSyncNow().catch(() => false);
      const startIso = new Date(`${tc.scheduledDate}T${tc.slotTime}:00`).toISOString();
      const gen = await integrationsClient.generateVideoMeeting({
        hospitalId: session.hospitalId,
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId,
        // Intentionally omit provider so backend strictly resolves the assigned doctor's saved Google Meet link
        forceRegenerate: true,
        summary: `Video Consultation: ${tc.patientName} with ${tc.doctorName}`,
        startIso: Number.isNaN(Date.parse(startIso)) ? new Date().toISOString() : startIso,
        durationMinutes: tc.durationMinutes || 15,
      });
      await flushSyncNow().catch(() => false);
      if (gen.provider === 'google_meet_manual') {
        pushToast({
          variant: 'success',
          title: 'Repaired to Doctor Google Meet',
          message: `Session ${tc.roomCode} now resolves to ${tc.doctorName}'s saved Google Meet link.`,
        });
      } else {
        pushToast({
          variant: 'info',
          title: 'Session provider updated',
          message: `No doctor-wise Google Meet link was found; current provider is ${gen.provider}.`,
        });
      }
      refresh();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Repair blocked',
        message: toFriendlyError(err, 'Doctor Google Meet link is not configured or unavailable.'),
      });
    } finally {
      setRepairingSessionId(null);
    }
  };

  const handleDoctorCompleteConsultation = async (tcId: string, nextTeleconsultId?: string) => {
    setCompletingConsultId(tcId);
    try {
      await doctorMeetingLinksClient.completeConsultation({
        hospitalId: session.hospitalId,
        teleconsultId: tcId,
      });
      await pullServerSnapshot(false).catch(() => false);
      setBlockedByActiveConsult(null);
      refresh();
      pushToast({
        variant: 'success',
        title: 'Consultation completed',
        message: 'Previous consultation marked completed. Clinical records, prescriptions, and billing are preserved.',
      });
      if (nextTeleconsultId) {
        await handleDoctorStartConsultation(nextTeleconsultId, false);
      }
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Unable to complete consultation',
        message: err instanceof Error ? err.message : 'Please try completing from the session details modal.',
      });
    } finally {
      setCompletingConsultId(null);
    }
  };

  const handleDoctorStartConsultation = async (tcId: string, openedDirectly = false) => {
    setStartingConsultId(tcId);
    try {
      await flushSyncNow().catch(() => false);
      const out = await doctorMeetingLinksClient.startConsultation({
        hospitalId: session.hospitalId,
        teleconsultId: tcId,
      });
      await pullServerSnapshot(false).catch(() => false);
      pushToast({
        variant: 'success',
        title: out.rejoined ? 'Ready to rejoin your Google Meet room' : 'Consultation started',
        message: out.rejoined
          ? 'Reopening your assigned Google Meet room without creating a new link.'
          : 'Open Google Meet to admit your patient when they tap Ask to Join.',
      });
      if (!openedDirectly && out.meeting?.meetingUrl) {
        const s = sessions.find((x) => x.id === tcId);
        if (out.meeting.provider === 'google_meet_manual') {
          setDoctorOpenMeetUrl({
            doctorName: s?.doctorName || session.userName || 'Doctor',
            patientName: s?.patientName || 'Patient',
            url: out.meeting.meetingUrl,
            mode: out.rejoined ? 'rejoin' : 'start',
            roomCode: s?.roomCode,
          });
        } else {
          setActiveBuiltInVideo({
            teleconsultId: tcId,
            appointmentId: s?.appointmentId || tcId,
            hospitalId: s?.hospitalId || session.hospitalId,
            patientName: s?.patientName || 'Patient',
            departmentName: s?.departmentName,
            roomCode: s?.roomCode,
            scheduledDate: s?.scheduledDate,
            slotTime: s?.slotTime,
            provider: out.meeting.provider || 'jitsi',
            meetingUrl: out.meeting.meetingUrl,
            status: 'in_consultation',
          });
        }
      }
      refresh();
    } catch (err) {
      const typedErr = err as Error & { code?: string; activeConsultation?: ActiveConsultationSummary };
      const localOther = sessions.find(
        (x) => x.id !== tcId && x.doctorId === session.userId && x.status === 'in_consultation'
      );
      if (typedErr.code === 'PREVIOUS_CONSULTATION_ACTIVE' && (typedErr.activeConsultation || localOther)) {
        const nextSession = sessions.find((x) => x.id === tcId);
        const activeInfo: ActiveConsultationSummary = typedErr.activeConsultation || {
          id: localOther!.id,
          appointmentId: localOther!.appointmentId,
          patientName: localOther!.patientName,
          roomCode: localOther!.roomCode,
          scheduledDate: localOther!.scheduledDate,
          slotTime: localOther!.slotTime,
          startedAt: localOther!.startedAt || localOther!.updatedAt,
        };
        setBlockedByActiveConsult({
          active: activeInfo,
          nextTeleconsultId: tcId,
          nextPatientName: nextSession?.patientName || 'next patient',
        });
        return;
      }
      pushToast({
        variant: 'error',
        title: 'Cannot start consultation',
        message: err instanceof Error ? err.message : 'Unable to start consultation right now.',
      });
    } finally {
      setStartingConsultId(null);
    }
  };

  const handleDoctorOpenGoogleMeet = async (tcId: string) => {
    setOpeningMeetId(tcId);
    try {
      await flushSyncNow().catch(() => false);
      const res = await doctorMeetingLinksClient.resolveAppointmentMeeting({
        hospitalId: session.hospitalId,
        teleconsultId: tcId,
      });
      if (res.ok && res.meetingUrl) {
        const s = sessions.find((x) => x.id === tcId);
        if (res.provider === 'google_meet_manual') {
          setDoctorOpenMeetUrl({
            doctorName: s?.doctorName || session.userName || 'Doctor',
            patientName: s?.patientName || 'Patient',
            url: res.meetingUrl,
            mode: s?.status === 'in_consultation' ? 'rejoin' : 'start',
            roomCode: s?.roomCode,
          });
        } else {
          setActiveBuiltInVideo({
            teleconsultId: tcId,
            appointmentId: s?.appointmentId || tcId,
            hospitalId: s?.hospitalId || session.hospitalId,
            patientName: s?.patientName || 'Patient',
            departmentName: s?.departmentName,
            roomCode: s?.roomCode,
            scheduledDate: s?.scheduledDate,
            slotTime: s?.slotTime,
            provider: res.provider || 'jitsi',
            meetingUrl: res.meetingUrl,
            status: s?.status || 'in_consultation',
          });
        }
      } else {
        pushToast({
          variant: 'warning',
          title: 'Video room unavailable',
          message: res.message || 'Meeting link is not ready for this consultation.',
        });
      }
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Unable to open video room',
        message: err instanceof Error ? err.message : 'Access denied or room not configured.',
      });
    } finally {
      setOpeningMeetId(null);
    }
  };

  const syncSchedulesToServer = () => {
    void flushSyncNow();
  };

  const openAddScheduleModal = () => {
    const candidate =
      (session.activeRoleCode === 'doctor' && !can('telemedicine.approve')
        ? eligibleDoctors.find((d) => d.doctorId === session.userId)
        : undefined) ??
      unscheduledDoctors[0] ??
      eligibleDoctors[0] ??
      null;
    setEditSchId(null);
    setSchDoctorId(candidate?.doctorId ?? '');
    setSchBranchId(candidate?.branchId ?? session.branchId);
    setSchDays([...DEFAULT_VIDEO_DAYS]);
    setSchSessions(DEFAULT_VIDEO_SESSIONS.map((s) => ({ ...s })));
    setSchFeeInr('500');
    setSchSlotMins('15');
    setSchMaxSlots('8');
    setSchIsActive(true);
    setSchModalOpen(true);
  };

  const openEditScheduleModal = (sch: TeleconsultSchedule) => {
    setEditSchId(sch.id);
    setSchDoctorId(sch.doctorId);
    setSchBranchId(sch.branchId);
    setSchDays([...sch.workingDays]);
    setSchSessions(sch.sessions.map((s) => ({ ...s })));
    setSchFeeInr(String(sch.feePaise / 100));
    setSchSlotMins(String(sch.slotLengthMinutes));
    setSchMaxSlots(String(sch.maxSlotsPerSession));
    setSchIsActive(sch.isActive);
    setSchModalOpen(true);
  };

  const handleSelectScheduleDoctor = (nextDoctorId: string) => {
    setSchDoctorId(nextDoctorId);
    const doc = eligibleDoctors.find((d) => d.doctorId === nextDoctorId);
    if (!doc) return;
    const unscheduledBranch = doc.allowedBranchIds.find((bid) => !doc.scheduledBranchIds.includes(bid));
    setSchBranchId(unscheduledBranch ?? doc.branchId);
  };

  const toggleScheduleDay = (day: DayOfWeek) => {
    setSchDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : ALL_DAYS.filter((d) => d === day || prev.includes(d))
    );
  };

  const updateScheduleSessionRow = (idx: number, patch: Partial<ScheduleSession>) => {
    setSchSessions((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  const addScheduleSessionRow = () => {
    setSchSessions((prev) => [
      ...prev,
      { label: `Evening Tele-OPD`, startTime: '17:00', endTime: '19:00' },
    ]);
  };

  const removeScheduleSessionRow = (idx: number) => {
    setSchSessions((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  };

  const handleSaveSchedule = () => {
    if (!editSchId && !schDoctorId) {
      pushToast({ variant: 'error', title: 'Select an active Doctor or Resident Doctor first.' });
      return;
    }
    try {
      const saved = api.telemedicine.upsertSchedule(session, {
        scheduleId: editSchId ?? undefined,
        doctorId: editSchId ? editingSchedule?.doctorId ?? schDoctorId : schDoctorId,
        branchId: schBranchId || undefined,
        workingDays: schDays,
        sessions: schSessions,
        slotLengthMinutes: Number(schSlotMins),
        maxSlotsPerSession: Number(schMaxSlots),
        feePaise: Math.round(Number(schFeeInr) * 100),
        isActive: schIsActive,
      });
      syncSchedulesToServer();
      setSchModalOpen(false);
      setEditSchId(null);
      if (saved.isActive) {
        setDoctorId(saved.doctorId);
      }
      pushToast({
        variant: 'success',
        title: editSchId
          ? `Updated video schedule for ${saved.doctorName}`
          : `Added ${saved.doctorName} to Telemedicine`,
        message: saved.isActive
          ? `${formatINR(saved.feePaise)} · Now available in Reception & Portal booking`
          : 'Saved as Paused. Activate when ready for bookings.',
      });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Schedule error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleToggleScheduleActive = (sch: TeleconsultSchedule) => {
    try {
      const updated = api.telemedicine.setScheduleActive(session, sch.id, !sch.isActive);
      syncSchedulesToServer();
      pushToast({
        variant: updated.isActive ? 'success' : 'info',
        title: `${updated.doctorName}: ${updated.isActive ? 'Activated' : 'Paused'}`,
        message: updated.isActive
          ? 'Doctor is now bookable in Reception & Patient Portal.'
          : 'Doctor hidden from new bookings until reactivated.',
      });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Status update failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleConfirmDeleteSchedule = () => {
    if (!deleteTarget) return;
    try {
      api.telemedicine.deleteSchedule(session, deleteTarget.id, deleteReason);
      syncSchedulesToServer();
      pushToast({
        variant: 'info',
        title: `Deleted video schedule for ${deleteTarget.doctorName}`,
      });
      setDeleteTarget(null);
      setDeleteReason('');
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Delete blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleUpdatePolicy = (patch: Parameters<typeof api.telemedicine.updatePolicySettings>[1]) => {
    try {
      api.telemedicine.updatePolicySettings(session, patch);
      pushToast({ variant: 'info', title: 'UNVERIFIED Telemedicine Policy Updated' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Policy update denied', message: err instanceof Error ? err.message : '' });
    }
  };

  const toggleRestrictedClass = (cls: DrugScheduleClass) => {
    const exists = policy.restrictedDrugClasses.includes(cls);
    const next = exists
      ? policy.restrictedDrugClasses.filter((c) => c !== cls)
      : [...policy.restrictedDrugClasses, cls];
    handleUpdatePolicy({ restrictedDrugClasses: next });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <HospitalBrandMark size="sm" subtitle="Telemedicine Video Consultation Hub" />
          <p className="text-xs text-slate-600">
            Dedicated teleconsultation schedules &amp; fees · Google Calendar &amp; Meet integration · Dual-consent recording gate · Pluggable WebRTC-ready room
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" leftIcon={<ShieldCheck className="h-4 w-4" />} onClick={() => setTab('meeting_links')}>
            Manage Doctor Meeting Links
          </Button>
          <Link to="/waiting-room">
            <Button variant="outline" leftIcon={<Users className="h-4 w-4" />}>
              Digital Waiting Room
            </Button>
          </Link>
          {can('telemedicine.create') && (
            <Button variant="primary" leftIcon={<CalendarPlus className="h-4 w-4" />} onClick={() => setTab('book')}>
              Book Teleconsultation
            </Button>
          )}
        </div>
      </div>

      {/* Reports & Telemetry Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Total Tele-Consults</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{reports.totalSessions}</div>
          <div className="text-[11px] text-slate-600">{reports.completedCount} completed</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Waiting / Active</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {reports.waitingCount + reports.inConsultationCount}
          </div>
          <div className="text-[11px] text-slate-600">{reports.bookedCount} upcoming booked</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">No-Show Rate</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{reports.noShowRatePercent}%</div>
          <div className="text-[11px] text-slate-600">{reports.noShowCount} no-show · {reports.technicalFailureCount} tech fail</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Avg Duration</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">{reports.avgDurationMinutes}m</div>
          <div className="text-[11px] text-slate-600">Across completed calls</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Collected Tele-Fees</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
            {formatINR(reports.collectedRevenuePaise)}
          </div>
          <div className="text-[11px] text-slate-600">Pre-visit OPD bills</div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1.5 rounded-lg bg-slate-200/70 p-1 w-fit">
        <button
          type="button"
          onClick={() => setTab('queue')}
          className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
            tab === 'queue' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
          }`}
        >
          {session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident'
            ? `My Online Appointments (${myOrBranchSessions.length})`
            : `Waiting Room & Sessions (${myOrBranchSessions.length})`}
        </button>
        {can('telemedicine.create') && (
          <button
            type="button"
            onClick={() => setTab('book')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              tab === 'book' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            {isPatientPortal ? 'Book Slot' : 'Book Slot (Reception)'}
          </button>
        )}
        {!isPatientPortal && (
          <>
            <button
              type="button"
              onClick={() => setTab('meeting_links')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                tab === 'meeting_links' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Manage Doctor Meeting Links
            </button>
            <button
              type="button"
              onClick={() => setTab('schedules')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                tab === 'schedules' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Doctor Video Schedules ({allSchedules.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('policy')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                tab === 'policy' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Policy Rules [UNVERIFIED]
            </button>
          </>
        )}
      </div>

      {/* TAB 1: WAITING ROOM & SESSIONS */}
      {tab === 'queue' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-8 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                  <Users className="h-4 w-4" />
                  {session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident'
                    ? `My Online Appointments (${waitingQueue.length} active)`
                    : `Doctor Waiting Room & Active Teleconsultations (${waitingQueue.length})`}
                </h2>
                <span className="text-[11px] text-slate-500">Strict access: Assigned Doctor + Linked Patient only</span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {([
                  ['all', 'All'],
                  ['today', "Today's Online"],
                  ['waiting', 'Waiting'],
                  ['in_progress', 'In Progress'],
                  ['upcoming', 'Upcoming'],
                  ['completed', 'Completed'],
                  ['cancelled', 'Cancelled / Closed'],
                ] as [QueueFilter, string][]).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setQueueFilter(id)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                      queueFilter === id
                        ? 'border-[#020B2D] bg-[#020B2D] text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {displayedSessions.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">No teleconsultation visits found for this filter.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {displayedSessions.map((tc) => {
                    const isAssignedDoctor = api.telemedicine.isAssignedDoctor(session, tc);
                    const isManualDoctorMeet = tc.videoProvider === 'google_meet_manual';
                    const isGoogleMeetSession = isManualDoctorMeet || tc.videoProvider === 'google_meet';
                    const shareJoinUrl = resolveCanonicalShareUrl(tc);
                    const hasDirectGoogleMeet = isValidGoogleMeetUrl(shareJoinUrl);
                    const needsLegacyRepair =
                      (tc.status === 'booked' || tc.status === 'patient_waiting' || tc.status === 'in_consultation') &&
                      (tc.videoProvider === 'jitsi' || (isGoogleMeetSession && !hasDirectGoogleMeet));
                    return (
                      <div key={tc.id} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-bold text-[#020B2D]">{tc.roomCode}</span>
                            <span className="text-xs font-bold text-[#020B2D]">{tc.patientName}</span>
                            <span className="font-mono text-[11px] text-slate-500">{tc.patientUhid}</span>
                            <StatusChip
                              tone={
                                tc.status === 'in_consultation'
                                  ? 'blue'
                                  : tc.status === 'patient_waiting'
                                  ? 'amber'
                                  : tc.status === 'completed'
                                  ? 'green'
                                  : tc.status === 'booked'
                                  ? 'neutral'
                                  : 'red'
                              }
                              label={
                                tc.status === 'in_consultation'
                                  ? 'In Progress'
                                  : tc.status === 'patient_waiting'
                                    ? 'Patient Waiting'
                                    : tc.status === 'booked'
                                      ? 'Booked / Upcoming'
                                      : tc.status.replace('_', ' ')
                              }
                            />
                            <StatusChip
                              tone={tc.paymentStatus === 'paid' ? 'green' : 'red'}
                              label={tc.paymentStatus === 'paid' ? `Paid ${formatINR(tc.feePaise)}` : `Due ${formatINR(tc.feePaise)}`}
                            />
                          </div>
                          <div className="text-[11px] text-slate-600">
                            <span className="font-mono text-slate-500">Appt ID: {tc.appointmentId}</span> · {tc.scheduledDate} · {tc.slotTime} ·{' '}
                            <strong>{tc.doctorName}</strong> ({tc.departmentName}) · {tc.chiefComplaint}
                          </div>
                          <div className="text-[11px] text-slate-500 flex flex-wrap gap-3 items-center">
                            <span>
                              Patient Waiting:{' '}
                              <strong className={tc.status === 'patient_waiting' ? 'text-amber-800' : tc.status === 'in_consultation' ? 'text-emerald-700' : 'text-slate-700'}>
                                {tc.status === 'patient_waiting'
                                  ? 'Patient Waiting'
                                  : tc.status === 'in_consultation'
                                    ? 'Admitted / In Call'
                                    : tc.status === 'completed'
                                      ? 'Completed'
                                      : tc.status === 'cancelled' || tc.status === 'no_show'
                                        ? 'Closed'
                                        : 'Not Joined Yet'}
                              </strong>
                            </span>
                            <span>Consent: {tc.preConsultConsent ? `Accepted (${tc.preConsultConsent.language.toUpperCase()})` : 'Pending'}</span>
                            <span>ID Check: {tc.identityCheck ? 'Confirmed' : 'Pending'}</span>
                            <span>Recording: {tc.recordingEnabled ? 'ON' : 'OFF (Default)'}</span>
                            <span>
                              Provider:{' '}
                              <strong>
                                {tc.videoProvider === 'google_meet_manual'
                                  ? 'Google Meet (Doctor-Wise)'
                                  : tc.videoProvider === 'jitsi'
                                    ? 'Jitsi Meet'
                                    : tc.videoProvider === 'manual'
                                      ? 'Manual Link'
                                      : tc.videoProvider === 'google_meet'
                                        ? 'Google Meet'
                                        : 'Not set'}
                              </strong>
                            </span>
                            <span>
                              Meeting:{' '}
                              <strong>
                                {tc.meetingProviderStatus === 'cancelled'
                                  ? 'Cancelled'
                                  : tc.meetingRoomStatus === 'room_pending'
                                    ? 'Room Pending'
                                    : isGoogleMeetSession
                                      ? hasDirectGoogleMeet
                                        ? 'Google Meet READY'
                                        : 'Link Needs Repair'
                                      : tc.meetingUrl && tc.meetingProviderStatus === 'created'
                                        ? 'READY'
                                        : 'Pending'}
                              </strong>
                            </span>
                            {tc.durationMinutes ? <span>Duration: {tc.durationMinutes}m</span> : null}
                            {Boolean(shareJoinUrl) && (
                              <>
                                {!isManualDoctorMeet && tc.meetingUrl && isAssignedDoctor && (
                                  tc.videoProvider === 'jitsi' ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setActiveBuiltInVideo({
                                          teleconsultId: tc.id,
                                          appointmentId: tc.appointmentId,
                                          hospitalId: tc.hospitalId,
                                          patientName: tc.patientName,
                                          departmentName: tc.departmentName,
                                          roomCode: tc.roomCode,
                                          scheduledDate: tc.scheduledDate,
                                          slotTime: tc.slotTime,
                                          provider: 'jitsi',
                                          meetingUrl: tc.meetingUrl || '',
                                          status: tc.status,
                                        })
                                      }
                                      className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline cursor-pointer"
                                    >
                                      <Video className="h-3 w-3" />
                                      Join Video Call
                                    </button>
                                  ) : (
                                    <a
                                      href={tc.meetingUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                      Join Google Meet
                                    </a>
                                  )
                                )}
                                <WhatsAppShareButton
                                  variant="icon"
                                  phone={tc.patientMobile}
                                  countryCode={waCountryCode}
                                  label="Share on WhatsApp"
                                  message={buildShareMessageForBooking({
                                    patientName: tc.patientName,
                                    patientUhid: tc.patientUhid,
                                    doctorName: tc.doctorName,
                                    departmentName: tc.departmentName,
                                    scheduledDate: tc.scheduledDate,
                                    slotTime: tc.slotTime,
                                    roomCode: tc.roomCode,
                                    videoProvider: tc.videoProvider,
                                    consultJoinUrl: tc.consultJoinUrl,
                                    meetingUrl: tc.meetingUrl,
                                  })}
                                  onShareOpened={() => trackWhatsAppShare(tc.id, tc.appointmentId, 'whatsapp_opened')}
                                />
                                <button
                                  type="button"
                                  title={hasDirectGoogleMeet ? 'Copy Google Meet Link' : 'Copy Consultation Link'}
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(shareJoinUrl);
                                    pushToast({
                                      variant: 'info',
                                      title: hasDirectGoogleMeet ? 'Google Meet link copied' : 'Consultation link copied',
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 hover:text-[#020B2D] cursor-pointer"
                                >
                                  <Copy className="h-3 w-3" />
                                  {hasDirectGoogleMeet ? 'Copy Google Meet Link' : 'Copy Link'}
                                </button>
                                {(shareStatuses[tc.id] || tc.whatsappShareStatus) && (
                                  <StatusChip
                                    tone={(shareStatuses[tc.id] || tc.whatsappShareStatus) === 'manually_confirmed_sent' ? 'green' : 'blue'}
                                    label={WHATSAPP_SHARE_STATUS_LABELS[(shareStatuses[tc.id] || tc.whatsappShareStatus) as WhatsAppShareStatus] || 'Not Shared'}
                                  />
                                )}
                              </>
                            )}
                            {tc.status === 'cancelled' && tc.patientMobile && (
                              <WhatsAppShareButton
                                variant="icon"
                                phone={tc.patientMobile}
                                countryCode={waCountryCode}
                                label="Share Cancellation on WhatsApp"
                                message={buildShareMessageForBooking(
                                  {
                                    patientName: tc.patientName,
                                    patientUhid: tc.patientUhid,
                                    doctorName: tc.doctorName,
                                    departmentName: tc.departmentName,
                                    scheduledDate: tc.scheduledDate,
                                    slotTime: tc.slotTime,
                                    roomCode: tc.roomCode,
                                  },
                                  'cancelled'
                                )}
                                onShareOpened={() => trackWhatsAppShare(tc.id, tc.appointmentId, 'whatsapp_opened')}
                              />
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {tc.paymentStatus === 'pending' && can('telemedicine.update') && (
                            <Button
                              variant="outline"
                              size="sm"
                              leftIcon={<CreditCard className="h-3.5 w-3.5" />}
                              onClick={() => setPaySessionId(tc.id)}
                            >
                              Collect Fee
                            </Button>
                          )}
                          {isAssignedDoctor && (tc.status === 'booked' || tc.status === 'patient_waiting') && (() => {
                            const otherActiveForDoc = isManualDoctorMeet
                              ? sessions.find((x) => x.id !== tc.id && x.doctorId === tc.doctorId && x.status === 'in_consultation')
                              : undefined;
                            return (
                              <>
                                {myDoctorMeetUrl && isManualDoctorMeet && !otherActiveForDoc ? (
                                  <a
                                    href={myDoctorMeetUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => {
                                      void handleDoctorStartConsultation(tc.id, true);
                                    }}
                                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#020B2D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0b1b54] transition-colors"
                                  >
                                    <Video className="h-3.5 w-3.5" />
                                    Start &amp; Join Google Meet
                                    <ExternalLink className="h-3 w-3" />
                                  </a>
                                ) : (
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    leftIcon={<PlayCircle className="h-3.5 w-3.5" />}
                                    isLoading={startingConsultId === tc.id}
                                    onClick={() => void handleDoctorStartConsultation(tc.id, false)}
                                  >
                                    {isManualDoctorMeet ? 'Start & Join Google Meet' : 'Start Video Consultation'}
                                  </Button>
                                )}
                                <Button variant="outline" size="sm" onClick={() => handleDoctorReady(tc.id)}>
                                  Doctor Ready Alert
                                </Button>
                              </>
                            );
                          })()}
                          {isAssignedDoctor && tc.status === 'in_consultation' && (
                            <>
                              {isManualDoctorMeet && (
                                myDoctorMeetUrl ? (
                                  <a
                                    href={myDoctorMeetUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 transition-colors"
                                  >
                                    <Video className="h-3.5 w-3.5" />
                                    Rejoin Google Meet
                                    <ExternalLink className="h-3 w-3" />
                                  </a>
                                ) : (
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
                                    isLoading={openingMeetId === tc.id}
                                    onClick={() => void handleDoctorOpenGoogleMeet(tc.id)}
                                  >
                                    Rejoin Video Consultation
                                  </Button>
                                )
                              )}
                              <Button
                                variant="outline"
                                size="sm"
                                leftIcon={<CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />}
                                isLoading={completingConsultId === tc.id}
                                onClick={() => void handleDoctorCompleteConsultation(tc.id)}
                              >
                                Complete Consultation
                              </Button>
                            </>
                          )}
                          {isAssignedDoctor &&
                            myDoctorMeetUrl &&
                            isManualDoctorMeet &&
                            (tc.status === 'booked' || tc.status === 'patient_waiting' || tc.status === 'in_consultation') && (
                              <Button
                                variant="outline"
                                size="sm"
                                leftIcon={<Copy className="h-3.5 w-3.5" />}
                                onClick={() => {
                                  void navigator.clipboard?.writeText(myDoctorMeetUrl);
                                  pushToast({ variant: 'success', title: 'Google Meet link copied' });
                                }}
                              >
                                Copy Link
                              </Button>
                            )}
                          {isAssignedDoctor && isManualDoctorMeet && myDoctorHostInfo && (
                            <div
                              className={`w-full mt-1 rounded-md border px-2.5 py-1 text-[11px] ${
                                myDoctorHostInfo.status === 'requires_attention'
                                  ? 'border-red-200 bg-red-50 text-red-900'
                                  : myDoctorHostInfo.status === 'organizer_info_available'
                                    ? 'border-blue-200 bg-blue-50 text-blue-900'
                                    : 'border-amber-200 bg-amber-50 text-amber-950'
                              }`}
                            >
                              <strong className="mr-1">
                                {myDoctorHostInfo.status === 'requires_attention'
                                  ? 'Meeting configuration requires attention:'
                                  : myDoctorHostInfo.status === 'organizer_info_available'
                                    ? 'Organizer info available:'
                                    : 'Host permission not verified:'}
                              </strong>
                              {myDoctorHostInfo.message || 'Sign in with your own Google account inside Google Meet.'}
                            </div>
                          )}
                          <Link to={`/patients/${tc.patientId}`}>
                            <Button variant="outline" size="sm">
                              View Patient
                            </Button>
                          </Link>
                          {needsLegacyRepair &&
                            (can('telemedicine.update') || isAssignedDoctor) && (
                              <Button
                                variant="outline"
                                size="sm"
                                leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                                isLoading={repairingSessionId === tc.id}
                                onClick={() => void handleRepairSessionProvider(tc)}
                              >
                                Repair Google Meet Link
                              </Button>
                            )}
                          {isAssignedDoctor && (
                            <Button
                              variant="outline"
                              size="sm"
                              leftIcon={<Video className="h-3.5 w-3.5" />}
                              onClick={() => setActiveRoomId(tc.id)}
                            >
                              Enter Room
                            </Button>
                          )}
                          {(tc.status === 'booked' || tc.status === 'patient_waiting' || tc.status === 'in_consultation') && (
                            <>
                              {tc.status === 'in_consultation' && isAssignedDoctor && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    try {
                                      api.telemedicine.completeOrCloseSession(session, tc.id, {
                                        outcome: 'completed',
                                        reasonOrNotes: 'Completed by assigned doctor from queue',
                                      });
                                      void flushSyncNow();
                                      pushToast({ variant: 'success', title: 'Consultation completed — HMS admission closed' });
                                      refresh();
                                    } catch (err) {
                                      pushToast({ variant: 'error', title: 'Complete failed', message: err instanceof Error ? err.message : '' });
                                    }
                                  }}
                                >
                                  Complete Consultation
                                </Button>
                              )}
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleMarkOutcome(tc.id, 'no_show')}
                              >
                                No-Show
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleMarkOutcome(tc.id, 'technical_failure')}
                              >
                                Tech Issue
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleMarkOutcome(tc.id, 'cancelled')}
                              >
                                Cancel
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Notifications Feed */}
          <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
              <Bell className="h-4 w-4" />
              Teleconsult Alerts &amp; Reminders ({notifications.length})
            </h2>
            {notifications.length === 0 ? (
              <p className="text-xs text-slate-500">No telemedicine notifications yet.</p>
            ) : (
              <div className="space-y-2 max-h-[420px] overflow-y-auto">
                {notifications.map((n) => (
                  <div key={n.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#020B2D]">{n.title}</span>
                      <StatusChip
                        tone={n.kind === 'doctor_ready' ? 'green' : n.kind === 'reminder' ? 'blue' : 'red'}
                        label={n.kind.replace('_', ' ')}
                      />
                    </div>
                    <p className="text-slate-600">{n.message}</p>
                    <div className="text-[10px] text-slate-400">{formatISTDateTime(n.createdAt)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: RECEPTION BOOKING */}
      {tab === 'book' && (
        <div className="space-y-5 max-w-3xl">
          {confirmedBooking ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-emerald-900">
                    <CheckCircle2 className="h-5 w-5 text-emerald-700" />
                    <h2 className="text-sm font-bold">Appointment Confirmed — Online Video Consultation</h2>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {(['en', 'hi', 'gu'] as SupportedMessageLang[]).map((lng) => (
                      <button
                        key={lng}
                        type="button"
                        onClick={() => setShareLang(lng)}
                        className={`rounded px-2 py-0.5 text-[11px] font-bold uppercase cursor-pointer ${
                          shareLang === lng ? 'bg-[#020B2D] text-white' : 'bg-white text-slate-700 border border-slate-300'
                        }`}
                      >
                        {lng}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Honest Status Row — NEVER falsely reports Delivered/Read/Seen for click-to-chat */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500 font-semibold">Appointment</div>
                    <div className="mt-1">
                      <StatusChip
                        tone={confirmedBooking.appointmentStatus === 'confirmed' ? 'green' : confirmedBooking.appointmentStatus === 'cancelled' ? 'red' : 'amber'}
                        label={confirmedBooking.appointmentStatus === 'confirmed' ? 'Confirmed' : confirmedBooking.appointmentStatus === 'cancelled' ? 'Cancelled' : 'Pending'}
                      />
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500 font-semibold">Video Room</div>
                    <div className="mt-1">
                      <StatusChip
                        tone={confirmedBooking.roomStatus === 'READY' ? 'green' : confirmedBooking.roomStatus === 'FAILED' ? 'red' : 'amber'}
                        label={
                          confirmedBooking.roomStatus === 'READY'
                            ? 'READY'
                            : confirmedBooking.roomStatus === 'ROOM_PENDING'
                              ? 'Room Pending'
                              : confirmedBooking.roomStatus === 'FAILED'
                                ? 'Failed'
                                : 'Pending'
                        }
                      />
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500 font-semibold">WhatsApp Share</div>
                    <div className="mt-1">
                      <StatusChip
                        tone={
                          confirmedBooking.shareStatus === 'manually_confirmed_sent'
                            ? 'green'
                            : confirmedBooking.shareStatus === 'whatsapp_opened' || confirmedBooking.shareStatus === 'sharing_attempted'
                              ? 'blue'
                              : confirmedBooking.shareStatus === 'message_prepared'
                                ? 'amber'
                                : 'neutral'
                        }
                        label={WHATSAPP_SHARE_STATUS_LABELS[confirmedBooking.shareStatus]}
                      />
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500 font-semibold">Cloud Sync</div>
                    <div className="mt-1">
                      <StatusChip
                        tone={
                          confirmedBooking.cloudSyncState === 'synced' || cloudSync.state === 'synced'
                            ? 'green'
                            : confirmedBooking.cloudSyncState === 'failed' || cloudSync.state === 'offline'
                              ? 'red'
                              : 'amber'
                        }
                        label={
                          confirmedBooking.cloudSyncState === 'synced' && cloudSync.state !== 'pending'
                            ? 'Synced'
                            : confirmedBooking.cloudSyncState === 'failed' || cloudSync.state === 'offline'
                              ? 'Pending'
                              : 'Pending'
                        }
                      />
                    </div>
                  </div>
                </div>

                {confirmedBooking.roomStatus !== 'READY' && (
                  <div className={`rounded-lg border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                    confirmedBooking.roomStatus === 'ROOM_PENDING'
                      ? 'border-amber-200 bg-amber-50 text-amber-950'
                      : 'border-red-200 bg-red-50 text-red-950'
                  }`}>
                    <div>
                      <div className="font-semibold">
                        {confirmedBooking.roomStatus === 'ROOM_PENDING'
                          ? 'Room Pending — Doctor Google Meet Link Required'
                          : confirmedBooking.roomStatus === 'FAILED'
                            ? 'Video Room Pending Retry'
                            : 'Provisioning Video Consultation Room...'}
                      </div>
                      <div className="mt-0.5">
                        {confirmedBooking.roomError || 'Your appointment is safely confirmed. Click Retry Room Creation to generate the patient consultation link.'}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {confirmedBooking.roomStatus === 'ROOM_PENDING' && (
                        <Button variant="outline" size="sm" onClick={() => setTab('meeting_links')}>
                          Manage Doctor Meeting Links
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                        isLoading={retryingRoom}
                        onClick={() => void handleRetryRoomCreation(false)}
                      >
                        Retry Room Creation
                      </Button>
                    </div>
                  </div>
                )}

                {confirmedBooking.cloudSyncState === 'failed' && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold">Cloud Sync Pending</div>
                      <div className="mt-0.5">{confirmedBooking.cloudSyncError || 'Changes are saved locally and queued for sync.'}</div>
                    </div>
                    <Button variant="outline" size="sm" isLoading={retryingSync} onClick={() => void handleRetryCloudSync()}>
                      Retry Sync
                    </Button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-emerald-200 bg-white p-4 text-xs">
                  <div>
                    <div className="text-[11px] text-slate-500">Patient Name</div>
                    <div className="font-bold text-[#020B2D]">{confirmedBooking.patientName}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Patient ID / UHID</div>
                    <div className="font-mono font-bold text-[#020B2D]">{confirmedBooking.patientUhid}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">WhatsApp Mobile Number</div>
                    <div className="font-mono font-semibold text-[#020B2D]">{confirmedBooking.whatsappE164}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Appointment ID / Code</div>
                    <div className="font-mono font-bold text-[#020B2D]">{confirmedBooking.roomCode}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Assigned Doctor &amp; Department</div>
                    <div className="font-semibold text-[#020B2D]">
                      {confirmedBooking.doctorName} ({confirmedBooking.departmentName})
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Date &amp; Time</div>
                    <div className="font-semibold text-[#020B2D]">
                      {confirmedBooking.scheduledDate} · {confirmedBooking.slotTime}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Video Provider</div>
                    <div className="font-semibold text-[#020B2D]">
                      {confirmedBooking.provider === 'google_meet_manual' || confirmedBooking.provider === 'google_meet'
                        ? 'Google Meet'
                        : confirmedBooking.provider === 'manual'
                          ? 'Verified Link'
                          : confirmedBooking.provider === 'jitsi'
                            ? 'Jitsi Meet'
                            : 'Not Configured'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Consultation Tariff</div>
                    <div className="font-semibold text-[#020B2D]">{formatINR(confirmedBooking.feePaise)}</div>
                  </div>
                  {(() => {
                    const confirmUrl = resolveCanonicalShareUrl(confirmedBooking);
                    const isGoogleMeetConfirm =
                      confirmedBooking.provider === 'google_meet_manual' ||
                      confirmedBooking.provider === 'google_meet' ||
                      isValidGoogleMeetUrl(confirmUrl);
                    return confirmUrl ? (
                      <div className="sm:col-span-2 pt-1 border-t border-slate-100">
                        <div className="text-[11px] text-slate-500">
                          {isGoogleMeetConfirm ? 'Google Meet Consultation Link' : 'Video Consultation Link'}
                        </div>
                        <a
                          href={confirmUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-mono text-[11px] text-blue-700 hover:underline break-all mt-0.5 inline-block"
                        >
                          {confirmUrl}
                        </a>
                      </div>
                    ) : null;
                  })()}
                </div>

                {/* Click-to-WhatsApp note */}
                <div className="rounded-lg border border-emerald-200 bg-white px-3.5 py-2 text-[11px] text-slate-600 flex items-start gap-2">
                  <MessageSquare className="h-4 w-4 text-[#25D366] shrink-0 mt-0.5" />
                  <span>
                    Zero-API Click-to-WhatsApp sharing opens WhatsApp Web or the mobile app with your pre-filled appointment message and the exact doctor Google Meet link. After tapping Send inside WhatsApp, click <strong>Mark Sent Manually</strong> to log it honestly.
                  </span>
                </div>
              </div>

              {/* Action Controls Immediately Below Success Card */}
              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const confirmShareUrl = resolveCanonicalShareUrl(confirmedBooking);
                  const canShareConfirmed = confirmedBooking.roomStatus === 'READY' && Boolean(confirmShareUrl);
                  const isGoogleMeetConfirm =
                    confirmedBooking.provider === 'google_meet_manual' ||
                    confirmedBooking.provider === 'google_meet' ||
                    isValidGoogleMeetUrl(confirmShareUrl);
                  return (
                    <>
                      <WhatsAppShareButton
                        variant="primary"
                        phone={confirmedBooking.whatsappE164}
                        countryCode={waCountryCode}
                        label="Send Appointment on WhatsApp"
                        message={buildShareMessageForBooking(confirmedBooking)}
                        disabled={!canShareConfirmed}
                        disabledReason="Configure the doctor’s Google Meet link before sharing the appointment."
                        onShareOpened={() => trackWhatsAppShare(confirmedBooking.teleconsultId, confirmedBooking.appointmentId, 'whatsapp_opened', true)}
                      />
                      <WhatsAppShareButton
                        variant="outline"
                        phone={confirmedBooking.whatsappE164}
                        countryCode={waCountryCode}
                        label="Resend WhatsApp Message"
                        message={buildShareMessageForBooking(confirmedBooking)}
                        disabled={!canShareConfirmed}
                        disabledReason="Google Meet link is not ready yet."
                        onShareOpened={() => trackWhatsAppShare(confirmedBooking.teleconsultId, confirmedBooking.appointmentId, 'sharing_attempted', true)}
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />}
                        onClick={() => {
                          trackWhatsAppShare(confirmedBooking.teleconsultId, confirmedBooking.appointmentId, 'manually_confirmed_sent', true);
                          pushToast({ variant: 'success', title: 'Marked Sent Manually', message: 'Recorded as manually confirmed sent by Reception.' });
                        }}
                      >
                        Mark Sent Manually
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<Copy className="h-3.5 w-3.5" />}
                        disabled={!canShareConfirmed}
                        onClick={() => {
                          const msg = buildShareMessageForBooking(confirmedBooking);
                          void navigator.clipboard?.writeText(msg);
                          pushToast({ variant: 'info', title: 'Appointment message copied' });
                        }}
                      >
                        Copy Appointment Message
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<Copy className="h-3.5 w-3.5" />}
                        disabled={!canShareConfirmed}
                        onClick={() => {
                          void navigator.clipboard?.writeText(confirmShareUrl);
                          pushToast({
                            variant: 'info',
                            title: isGoogleMeetConfirm ? 'Google Meet link copied' : 'Consultation link copied',
                          });
                        }}
                      >
                        {isGoogleMeetConfirm ? 'Copy Google Meet Link' : 'Copy Consultation Link'}
                      </Button>
                    </>
                  );
                })()}
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<Video className="h-3.5 w-3.5" />}
                  onClick={() => setTab('queue')}
                >
                  View Appointment
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Printer className="h-3.5 w-3.5" />}
                  onClick={() => window.print()}
                >
                  Print Appointment Confirmation
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={<X className="h-3.5 w-3.5" />}
                  onClick={() => setConfirmedBooking(null)}
                >
                  Back to Telemedicine
                </Button>
              </div>

              {/* Room Management & Utility Controls */}
              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-200">
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                  isLoading={checkingRoom}
                  onClick={() => void handleCheckRoomStatus()}
                >
                  Check Room Status
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                  isLoading={retryingRoom}
                  onClick={() => void handleRetryRoomCreation(true)}
                >
                  Regenerate Session
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmedBooking(null)}>
                  + Book Another Consultation
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setTab('queue')}>
                  Go to Queue
                </Button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-[#020B2D]">
                  {isPatientPortal
                    ? 'Book Video Teleconsultation'
                    : 'Book Video Teleconsultation (Reception Desk)'}
                </h2>
                {!isPatientPortal && (
                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setPatientMode('existing')}
                      className={`rounded-md px-3 py-1 font-semibold cursor-pointer ${
                        patientMode === 'existing' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      Select Existing Patient
                    </button>
                    <button
                      type="button"
                      onClick={() => setPatientMode('new')}
                      className={`rounded-md px-3 py-1 font-semibold cursor-pointer ${
                        patientMode === 'new' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      + Quick Register New Patient
                    </button>
                  </div>
                )}
              </div>

              {patientMode === 'new' && (
                <div className="rounded-lg border border-cyan-200 bg-cyan-50/40 p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-3 text-[11px] text-slate-700 font-medium">
                    Quick register using Name and WhatsApp mobile number only — <strong>no email required</strong>. UHID is generated automatically.
                  </div>
                  <Input
                    label="Patient Full Name *"
                    value={newPatientName}
                    onChange={(e) => setNewPatientName(e.target.value)}
                    placeholder="e.g. Rajesh Patel"
                  />
                  <Select
                    label="Sex"
                    value={newPatientSex}
                    onChange={(e) => setNewPatientSex(e.target.value as 'M' | 'F' | 'O')}
                    options={[
                      { value: 'M', label: 'Male' },
                      { value: 'F', label: 'Female' },
                      { value: 'O', label: 'Other' },
                    ]}
                  />
                  <Input
                    label="Approx. Age (Years)"
                    type="number"
                    min="18"
                    max="120"
                    value={newPatientAge}
                    onChange={(e) => setNewPatientAge(e.target.value)}
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {isPatientPortal ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 flex flex-col justify-center">
                    <span className="font-semibold text-[#020B2D]">Booking For</span>
                    <span>{session.userName} · {safeHospitalName}</span>
                  </div>
                ) : patientMode === 'existing' ? (
                  <Select
                    label="Select Patient"
                    value={activePatientId}
                    onChange={(e) => {
                      setPatientId(e.target.value);
                      const p = patients.find((x) => x.id === e.target.value);
                      if (p?.mobile) {
                        setWaMobileInput(p.mobile.replace(/\D+/g, '').slice(-10));
                      }
                    }}
                    options={patients.map((p) => ({
                      value: p.id,
                      label: `${p.fullName} (${p.uhid}) · ${p.mobile}`,
                    }))}
                  />
                ) : (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 flex flex-col justify-center">
                    <span className="font-semibold text-[#020B2D]">Consultation Type</span>
                    <span>Online Video Consultation (auto-creates secure room)</span>
                  </div>
                )}
                <Select
                  label="Department"
                  value={bookDepartment}
                  onChange={(e) => {
                    setBookDepartment(e.target.value);
                    setDoctorId('');
                    setSlotTime('');
                  }}
                  options={[
                    { value: '', label: 'All Departments' },
                    ...bookingDepartments.map((d) => ({ value: d, label: d })),
                  ]}
                />
                <Select
                  label="Teleconsult Doctor"
                  value={activeDocId}
                  disabled={isPatientPortal && patientDoctorsLoading}
                  onChange={(e) => {
                    setDoctorId(e.target.value);
                    setSlotTime('');
                  }}
                  options={
                    isPatientPortal && patientDoctorsLoading
                      ? [{ value: '', label: 'Loading available doctors…' }]
                      : isPatientPortal && patientDoctorsError
                        ? [{ value: '', label: 'Unable to load availability. Please try again.' }]
                        : bookingDoctorOptions.length > 0
                          ? bookingDoctorOptions.map((d) => ({
                              value: d.doctorId,
                              label: `${d.doctorName} — ${d.departmentName} — ${d.branchName} — ${formatINR(d.feePaise)}`,
                            }))
                          : [{ value: '', label: 'No teleconsult doctors are currently available at this hospital.' }]
                  }
                />
                {selectedSchedule && (
                  <div className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-3">
                        <span>
                          Doctor: <strong className="text-[#020B2D]">{selectedSchedule.doctorName}</strong>
                        </span>
                        <span className="text-slate-600">{selectedSchedule.departmentName}</span>
                        <span>
                          Video Provider:{' '}
                          <strong>
                            {docMeetStatus?.configStatus === 'configured' ||
                            docMeetStatus?.configStatus === 'disabled' ||
                            videoProviderMode === 'google_meet_manual' ||
                            videoProviderMode === 'google_meet'
                              ? 'Google Meet (Doctor-Wise)'
                              : videoProviderMode === 'jitsi'
                                ? 'Jitsi Meet'
                                : 'Not Configured'}
                          </strong>
                        </span>
                      </div>
                      {docMeetStatusLoading ? (
                        <StatusChip tone="neutral" label="Checking link..." />
                      ) : docMeetStatus?.configStatus === 'configured' ? (
                        <StatusChip tone="green" label="Configured" />
                      ) : docMeetStatus?.configStatus === 'disabled' ? (
                        <StatusChip tone="amber" label="Disabled" />
                      ) : (
                        <StatusChip tone="neutral" label="Not Configured" />
                      )}
                    </div>
                    {!docMeetStatusLoading &&
                      docMeetStatus &&
                      (docMeetStatus.configStatus === 'disabled' ||
                        (videoProviderMode === 'google_meet_manual' && docMeetStatus.configStatus !== 'configured')) && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-950">
                        <span>
                          {docMeetStatus.configStatus === 'disabled'
                            ? 'Google Meet link is currently disabled for this doctor.'
                            : 'Google Meet link is not configured for this doctor.'}{' '}
                          Booking can proceed as <strong>Room Pending</strong> without using another doctor&apos;s link or falling back to Jitsi.
                        </span>
                        {docMeetStatus.canConfigure && (
                          <button
                            type="button"
                            onClick={() => setTab('meeting_links')}
                            className="font-semibold text-[#020B2D] underline cursor-pointer shrink-0"
                          >
                            Configure Link
                          </button>
                        )}
                      </div>
                    )}
                    {!docMeetStatusLoading && docMeetStatus?.configStatus === 'configured' && (
                      <div className="text-[11px] text-slate-600">
                        Doctor&apos;s personal Google Meet link is verified and encrypted on the server. Booking will use this doctor&apos;s configured Google Meet link and will never fall back to Jitsi.
                      </div>
                    )}
                  </div>
                )}
                {!isPatientPortal && (
                  <>
                    <Input
                      label="Country Code"
                      value={waCountryCode}
                      onChange={(e) => setWaCountryCode(e.target.value)}
                      placeholder="+91"
                    />
                    <Input
                      label="WhatsApp Mobile Number"
                      value={patientMode === 'new' ? waMobileInput : effectiveWaRaw}
                      onChange={(e) => setWaMobileInput(e.target.value)}
                      placeholder="9876543210"
                    />
                  </>
                )}
                <Input
                  label="Consultation Date"
                  type="date"
                  value={schedDate}
                  onChange={(e) => {
                    setSchedDate(e.target.value);
                    setSlotTime('');
                  }}
                />
                <Select
                  label="Available Video Slot"
                  value={selectedSlotTime}
                  disabled={isPatientPortal && patientSlotsLoading}
                  onChange={(e) => setSlotTime(e.target.value)}
                  options={
                    isPatientPortal && patientSlotsLoading
                      ? [{ value: '', label: 'Loading available slots…' }]
                      : isPatientPortal && patientSlotsError
                        ? [{ value: '', label: 'Unable to load availability. Please try again.' }]
                        : slots.filter((s) => s.available).length > 0
                          ? slots
                              .filter((s) => s.available)
                              .map((s) => ({ value: s.time, label: `${s.time} (${s.sessionLabel})` }))
                          : [{ value: '', label: 'No available slots for this doctor on the selected date.' }]
                  }
                />
              </div>
              <Input
                label="Reason / Chief Complaint"
                value={complaint}
                onChange={(e) => setComplaint(e.target.value)}
                placeholder="e.g. Lab report review & dosage titration"
              />
              {!isPatientPortal && (
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isFirstConsult}
                      onChange={(e) => setIsFirstConsult(e.target.checked)}
                      className="accent-[#020B2D]"
                    />
                    First-time consultation with this department (checked against UNVERIFIED tenant eligibility rule)
                  </label>
                </div>
              )}
              {isPatientPortal && patientDoctorsError ? (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
                  Unable to load availability. Please try again.
                </div>
              ) : bookingDoctorOptions.length === 0 ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  No teleconsult doctors are currently available at this hospital.
                </div>
              ) : (
                selectedHospitalDoctor && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Online Video Consultation Tariff: <strong>{formatINR(selectedHospitalDoctor.feePaise)}</strong> · Slot Length:{' '}
                      {selectedHospitalDoctor.slotLengthMinutes} mins
                    </span>
                    <Button variant="primary" isLoading={bookingBusy} onClick={() => void handleBook()} disabled={!selectedSlotTime}>
                      {isPatientPortal ? 'Confirm Video Teleconsultation' : 'Confirm Teleconsult Booking & Create Room'}
                    </Button>
                  </div>
                )
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB: MANAGE DOCTOR GOOGLE MEET LINKS */}
      {tab === 'meeting_links' && (
        <DoctorMeetingLinksManager
          hospitalId={session.hospitalId}
          hospitalName={safeHospitalName}
          contextLabel="Reception → Telemedicine → Manage Doctor Meeting Links"
          onUpdated={refresh}
        />
      )}

      {/* TAB 3: DEDICATED TELECONSULT DOCTOR SCHEDULES */}
      {tab === 'schedules' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <div className="space-y-0.5">
              <h2 className="text-sm font-bold text-[#020B2D]">Doctor Video Schedules</h2>
              <p className="text-xs text-slate-600">
                Active: <strong>{activeCount}</strong> · Paused: <strong>{pausedCount}</strong> · Eligible Doctors without video schedule: <strong>{unscheduledDoctors.length}</strong>
              </p>
            </div>
            {canManageSchedule() && (
              <Button
                variant="primary"
                leftIcon={<UserPlus className="h-4 w-4" />}
                onClick={openAddScheduleModal}
              >
                + Add Teleconsult Doctor
              </Button>
            )}
          </div>

          {allSchedules.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center space-y-3">
              <div className="text-sm font-bold text-[#020B2D]">No teleconsultation doctors configured yet</div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Link an existing active Doctor or Resident Doctor account to enable video consultation slots, fees, Reception booking, and Patient Portal access.
              </p>
              {canManageSchedule() && (
                <Button variant="primary" leftIcon={<UserPlus className="h-4 w-4" />} onClick={openAddScheduleModal}>
                  + Add Teleconsult Doctor
                </Button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {allSchedules.map((sch) => {
                const loc = scheduleLocations[sch.id];
                const canEditThis = canManageSchedule(sch.doctorId);
                return (
                  <div
                    key={sch.id}
                    className={`rounded-xl border bg-white p-4 space-y-2.5 ${
                      sch.isActive ? 'border-slate-200' : 'border-amber-200 bg-amber-50/20'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-[#020B2D]">{sch.doctorName}</span>
                          {loc?.roleLabel && <StatusChip tone="blue" label={loc.roleLabel} />}
                        </div>
                        <div className="text-xs text-slate-600">{sch.departmentName}</div>
                        {loc && (
                          <div className="text-[11px] text-slate-500 flex items-center gap-1">
                            <Building2 className="h-3 w-3 text-slate-400" />
                            {loc.hospitalName} · {loc.branchName}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <StatusChip tone="green" label={`Fee ${formatINR(sch.feePaise)}`} />
                        {!loc?.isDoctorActive ? (
                          <StatusChip tone="red" label="Doctor Inactive" />
                        ) : (
                          <StatusChip
                            tone={sch.isActive ? 'green' : 'amber'}
                            label={sch.isActive ? 'Active' : 'Paused'}
                          />
                        )}
                      </div>
                    </div>
                    <div className="text-xs text-slate-700 flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-slate-400" />
                      {sch.workingDays.join(', ')} · {sch.slotLengthMinutes}m slots (max {sch.maxSlotsPerSession}/session)
                    </div>
                    <div className="space-y-1">
                      {sch.sessions.map((sess, i) => (
                        <div key={i} className="rounded bg-slate-50 px-2.5 py-1.5 text-xs flex justify-between">
                          <span className="font-semibold">{sess.label}</span>
                          <span className="font-mono">
                            {sess.startTime} – {sess.endTime}
                          </span>
                        </div>
                      ))}
                    </div>
                    {canEditThis && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openEditScheduleModal(sch)}
                        >
                          Edit Schedule
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          leftIcon={
                            sch.isActive ? (
                              <PauseCircle className="h-3.5 w-3.5" />
                            ) : (
                              <PlayCircle className="h-3.5 w-3.5" />
                            )
                          }
                          onClick={() => handleToggleScheduleActive(sch)}
                        >
                          {sch.isActive ? 'Pause' : 'Activate'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          leftIcon={<Trash2 className="h-3.5 w-3.5 text-red-600" />}
                          onClick={() => {
                            setDeleteTarget(sch);
                            setDeleteReason('');
                          }}
                        >
                          <span className="text-red-700">Delete</span>
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: CONFIGURABLE POLICY RULES (EVERY RULE MARKED UNVERIFIED + LEGAL DISCLAIMER) */}
      {tab === 'policy' && (
        <div className="space-y-4">
          <div className="rounded-xl border-2 border-red-300 bg-red-50 p-4 text-xs text-red-950 flex items-start gap-2.5">
            <AlertTriangle className="h-5 w-5 text-red-700 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-sm">MANDATORY LEGAL REVIEW DISCLAIMER — ALL RULES UNVERIFIED</div>
              <p className="mt-1">{policy.legalDisclaimer}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#020B2D]">Recording Privacy Setting</span>
                <StatusChip tone="amber" label="UNVERIFIED" />
              </div>
              <p className="text-xs text-slate-600">
                Video recording is <strong>OFF by default</strong>. Even if enabled here, recording in the room stays blocked unless the patient also grants explicit consent inside the session.
              </p>
              <label className="flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
                <input
                  type="checkbox"
                  checked={policy.recordingAllowedByTenant}
                  disabled={!can('telemedicine.approve')}
                  onChange={(e) => handleUpdatePolicy({ recordingAllowedByTenant: e.target.checked })}
                  className="h-4 w-4 accent-[#020B2D]"
                />
                Allow Teleconsultation Video Recording at Tenant Level (Current:{' '}
                {policy.recordingAllowedByTenant ? 'ALLOWED' : 'BLOCKED'})
              </label>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#020B2D]">First-Consult &amp; Pre-Pay Rules</span>
                <StatusChip tone="amber" label="UNVERIFIED" />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={policy.allowFirstConsultRoutine}
                  disabled={!can('telemedicine.approve')}
                  onChange={(e) => handleUpdatePolicy({ allowFirstConsultRoutine: e.target.checked })}
                  className="h-4 w-4 accent-[#020B2D]"
                />
                Allow First-Time Routine Video Consultations (Uncheck to force Follow-up Only)
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={policy.requirePreVisitPayment}
                  disabled={!can('telemedicine.approve')}
                  onChange={(e) => handleUpdatePolicy({ requirePreVisitPayment: e.target.checked })}
                  className="h-4 w-4 accent-[#020B2D]"
                />
                Require Pre-Visit Payment Before Room Entry
              </label>
              <div className="flex items-end gap-2">
                <Input
                  label="Max Follow-Up Gap (Days)"
                  type="number"
                  value={String(policy.maxFollowUpGapDays)}
                  disabled={!can('telemedicine.approve')}
                  onChange={(e) => handleUpdatePolicy({ maxFollowUpGapDays: Number(e.target.value) || 30 })}
                />
              </div>
            </div>

            <div className="md:col-span-2 rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#020B2D] flex items-center gap-1.5">
                  <ShieldAlert className="h-4 w-4 text-red-600" />
                  Restricted Drug Schedule Classes on Teleconsultation
                </span>
                <StatusChip tone="amber" label="UNVERIFIED" />
              </div>
              <p className="text-xs text-slate-600">
                Select drug schedules flagged/prohibited on teleconsultation prescriptions per editable hospital policy (verify against current NMC Prohibited List):
              </p>
              <div className="flex flex-wrap gap-3">
                {(['X_Narcotic', 'H1', 'H', 'OTC'] as DrugScheduleClass[]).map((cls) => (
                  <label key={cls} className="inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={policy.restrictedDrugClasses.includes(cls)}
                      disabled={!can('telemedicine.approve')}
                      onChange={() => toggleRestrictedClass(cls)}
                      className="accent-[#020B2D]"
                    />
                    Schedule {cls}
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
            <div className="text-xs font-bold text-[#020B2D] flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4" />
              Stored Policy Rules Matrix (All Marked UNVERIFIED)
            </div>
            <div className="divide-y divide-slate-100">
              {policy.rules.map((r) => (
                <div key={r.key} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold text-[#020B2D]">{r.label}</div>
                    <div className="text-[11px] text-slate-500">{r.description}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-slate-700">{r.valueText}</span>
                    <StatusChip tone="amber" label="UNVERIFIED" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Pre-Visit Fee Collection Modal (Reception) */}
      <Modal
        open={Boolean(paySessionId)}
        onClose={() => setPaySessionId(null)}
        title="Collect Pre-Visit Teleconsultation Fee"
        maxWidthClass="max-w-md"
      >
        <div className="space-y-3">
          <Select
            label="Payment Mode"
            value={payMode}
            onChange={(e) => setPayMode(e.target.value as PaymentMode)}
            options={[
              { value: 'upi', label: 'UPI' },
              { value: 'card', label: 'Card' },
              { value: 'cash', label: 'Cash' },
            ]}
          />
          <Input
            label="Reference / Transaction ID"
            value={payRef}
            onChange={(e) => setPayRef(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setPaySessionId(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleCollectPayment}>
              Confirm Payment
            </Button>
          </div>
        </div>
      </Modal>

      {/* Add / Edit Teleconsult Doctor Schedule Modal */}
      <Modal
        open={schModalOpen}
        onClose={() => {
          setSchModalOpen(false);
          setEditSchId(null);
        }}
        title={editSchId ? 'Edit Teleconsultation Schedule' : 'Add Teleconsult Doctor'}
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4">
          {!editSchId ? (
            eligibleDoctors.length === 0 ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                No active Doctor or Resident Doctor accounts found for this hospital/branch. Create or activate one in <strong>Users &amp; Role Matrix</strong> first.
              </div>
            ) : (
              <Select
                label="Select Existing Doctor / Resident Doctor"
                value={schDoctorId}
                onChange={(e) => handleSelectScheduleDoctor(e.target.value)}
                options={eligibleDoctors.map((d) => ({
                  value: d.doctorId,
                  label: `${d.fullName} — ${d.roleLabel} (${d.departmentName})${
                    d.hasSchedule ? ` [${d.scheduleActive ? 'Already Active' : 'Paused Schedule'}]` : ''
                  }`,
                }))}
              />
            )
          ) : null}

          {(editingSchedule || selectedEligibleDoctor) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div>
                <div className="text-[11px] text-slate-500">Doctor Name</div>
                <div className="font-bold text-[#020B2D]">
                  {editingSchedule ? editingSchedule.doctorName : selectedEligibleDoctor?.fullName}
                </div>
                <div className="text-[11px] text-slate-500">
                  {editingSchedule
                    ? scheduleLocations[editingSchedule.id]?.roleLabel ?? 'Doctor'
                    : selectedEligibleDoctor?.roleLabel}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Department</div>
                <div className="font-semibold text-[#020B2D]">
                  {editingSchedule ? editingSchedule.departmentName : selectedEligibleDoctor?.departmentName}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Hospital</div>
                <div className="font-semibold text-[#020B2D]">
                  {editingSchedule
                    ? scheduleLocations[editingSchedule.id]?.hospitalName ?? editingSchedule.hospitalId
                    : selectedEligibleDoctor?.allowedBranches.find((b) => b.id === schBranchId)?.hospitalName ??
                      selectedEligibleDoctor?.hospitalName}
                </div>
              </div>
              <div>
                {selectedEligibleDoctor && selectedEligibleDoctor.allowedBranches.length > 1 && !editSchId ? (
                  <Select
                    label="Branch"
                    value={schBranchId}
                    onChange={(e) => setSchBranchId(e.target.value)}
                    options={selectedEligibleDoctor.allowedBranches.map((b) => ({
                      value: b.id,
                      label: `${b.name}${
                        selectedEligibleDoctor.scheduledBranchIds.includes(b.id) ? ' (Already Scheduled)' : ''
                      }`,
                    }))}
                  />
                ) : (
                  <>
                    <div className="text-[11px] text-slate-500">Branch</div>
                    <div className="font-semibold text-[#020B2D]">
                      {editingSchedule
                        ? scheduleLocations[editingSchedule.id]?.branchName ?? editingSchedule.branchId
                        : selectedEligibleDoctor?.branchName}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-[#020B2D]">Video Consultation Days</div>
            <div className="flex flex-wrap gap-2">
              {ALL_DAYS.map((day) => {
                const checked = schDays.includes(day);
                return (
                  <label
                    key={day}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                      checked
                        ? 'border-[#020B2D] bg-[#020B2D] text-white'
                        : 'border-slate-300 bg-white text-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleScheduleDay(day)}
                      className="sr-only"
                    />
                    {day}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-[#020B2D]">Video Consultation Timings</div>
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                onClick={addScheduleSessionRow}
              >
                Add Session
              </Button>
            </div>
            <div className="space-y-2">
              {schSessions.map((sess, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end rounded-lg border border-slate-200 p-2.5">
                  <div className="sm:col-span-5">
                    <Input
                      label="Session Label"
                      value={sess.label}
                      onChange={(e) => updateScheduleSessionRow(idx, { label: e.target.value })}
                      placeholder="Morning Tele-OPD"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <Input
                      label="Start Time"
                      type="time"
                      value={sess.startTime}
                      onChange={(e) => updateScheduleSessionRow(idx, { startTime: e.target.value })}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <Input
                      label="End Time"
                      type="time"
                      value={sess.endTime}
                      onChange={(e) => updateScheduleSessionRow(idx, { endTime: e.target.value })}
                    />
                  </div>
                  <div className="sm:col-span-1 flex justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={schSessions.length <= 1}
                      onClick={() => removeScheduleSessionRow(idx)}
                    >
                      <Trash2 className="h-4 w-4 text-slate-500" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input
              label="Video Consultation Fee (₹ INR)"
              type="number"
              min="0"
              value={schFeeInr}
              onChange={(e) => setSchFeeInr(e.target.value)}
            />
            <Input
              label="Slot Duration (Minutes)"
              type="number"
              min="5"
              max="240"
              value={schSlotMins}
              onChange={(e) => setSchSlotMins(e.target.value)}
            />
            <Input
              label="Max Bookings / Session"
              type="number"
              min="1"
              max="200"
              value={schMaxSlots}
              onChange={(e) => setSchMaxSlots(e.target.value)}
            />
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
            <input
              type="checkbox"
              checked={schIsActive}
              onChange={(e) => setSchIsActive(e.target.checked)}
              className="h-4 w-4 accent-[#020B2D]"
            />
            Active (immediately bookable in Reception &amp; Patient Portal)
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="outline"
              onClick={() => {
                setSchModalOpen(false);
                setEditSchId(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleSaveSchedule}
              disabled={!editSchId && eligibleDoctors.length === 0}
            >
              {editSchId ? 'Save Changes' : 'Save Teleconsult Schedule'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete Teleconsult Schedule Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Teleconsultation Schedule"
        maxWidthClass="max-w-md"
      >
        <div className="space-y-3 text-xs text-slate-700">
          <p>
            Remove video consultation schedule for <strong>{deleteTarget?.doctorName}</strong> ({deleteTarget?.departmentName})? This action is soft-deleted and recorded in the audit log. Active or upcoming bookings must be closed first.
          </p>
          <Input
            label="Reason (optional)"
            value={deleteReason}
            onChange={(e) => setDeleteReason(e.target.value)}
            placeholder="e.g. Doctor moved to in-person OPD only"
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleConfirmDeleteSchedule}>
              Confirm Delete
            </Button>
          </div>
        </div>
      </Modal>

      {/* Doctor Open / Rejoin Google Meet Modal */}
      <Modal
        open={Boolean(doctorOpenMeetUrl)}
        onClose={() => setDoctorOpenMeetUrl(null)}
        title={
          doctorOpenMeetUrl?.mode === 'rejoin'
            ? 'Rejoin Video Consultation (Google Meet)'
            : 'Start Video Consultation (Google Meet)'
        }
        subtitle={
          doctorOpenMeetUrl
            ? `${doctorOpenMeetUrl.doctorName} — Patient: ${doctorOpenMeetUrl.patientName}${doctorOpenMeetUrl.roomCode ? ` (${doctorOpenMeetUrl.roomCode})` : ''}`
            : undefined
        }
        maxWidthClass="max-w-md"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setDoctorOpenMeetUrl(null)}>
              Close
            </Button>
            {doctorOpenMeetUrl && (
              <a
                href={doctorOpenMeetUrl.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#020B2D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0b1b54]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {doctorOpenMeetUrl.mode === 'rejoin' ? 'Rejoin Google Meet' : 'Open Google Meet'}
              </a>
            )}
          </div>
        }
      >
        <div className="space-y-2.5 text-xs text-slate-700">
          <p>
            {doctorOpenMeetUrl?.mode === 'rejoin'
              ? 'This reopens your exact same saved Google Meet room without creating a new room or changing your patient link.'
              : 'Click below to open your assigned Google Meet room in a new tab using your own authenticated Google account.'}
          </p>
          <p className="text-[11px] text-slate-500">
            Closing the Google Meet browser tab does not automatically complete a clinical consultation. After finishing, click <strong>Complete Consultation</strong> in My Online Appointments.
          </p>
        </div>
      </Modal>

      {/* Previous Active Consultation Resolution Modal */}
      <Modal
        open={Boolean(blockedByActiveConsult)}
        onClose={() => !completingConsultId && setBlockedByActiveConsult(null)}
        title="Previous Consultation Still Active"
        subtitle={
          blockedByActiveConsult
            ? `Complete the active consultation before starting ${blockedByActiveConsult.nextPatientName}`
            : undefined
        }
        maxWidthClass="max-w-lg"
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={Boolean(completingConsultId)}
              onClick={() => setBlockedByActiveConsult(null)}
            >
              Cancel
            </Button>
            {blockedByActiveConsult && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const prevId = blockedByActiveConsult.active.id;
                    setBlockedByActiveConsult(null);
                    setActiveRoomId(prevId);
                  }}
                >
                  Open Previous Session
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  isLoading={completingConsultId === blockedByActiveConsult.active.id}
                  onClick={() => void handleDoctorCompleteConsultation(blockedByActiveConsult.active.id)}
                >
                  Complete Previous Only
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  isLoading={completingConsultId === blockedByActiveConsult.active.id}
                  onClick={() =>
                    void handleDoctorCompleteConsultation(
                      blockedByActiveConsult.active.id,
                      blockedByActiveConsult.nextTeleconsultId
                    )
                  }
                >
                  Complete &amp; Start Next
                </Button>
              </>
            )}
          </div>
        }
      >
        {blockedByActiveConsult && (
          <div className="space-y-3 text-xs text-slate-700">
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-1">
              <div className="font-bold text-[#020B2D]">
                {blockedByActiveConsult.active.patientName}
              </div>
              <div className="text-[11px] text-slate-700">
                Appointment ID: <span className="font-mono font-semibold">{blockedByActiveConsult.active.roomCode || blockedByActiveConsult.active.appointmentId}</span>
                {blockedByActiveConsult.active.scheduledDate ? ` · ${blockedByActiveConsult.active.scheduledDate}` : ''}
                {blockedByActiveConsult.active.slotTime ? ` · ${blockedByActiveConsult.active.slotTime}` : ''}
              </div>
              {blockedByActiveConsult.active.startedAt && (
                <div className="text-[11px] text-amber-900">
                  Started: {new Date(blockedByActiveConsult.active.startedAt).toLocaleString()}
                </div>
              )}
            </div>
            <p className="text-[11px] text-slate-600">
              To keep patients from overlapping in your shared Google Meet room, complete the previous consultation first. All clinical notes, prescriptions, billing, and appointment history remain safely preserved.
            </p>
          </div>
        )}
      </Modal>

      {/* Video Room Modal */}
      <TelemedicineRoomModal
        teleconsultId={activeRoomId}
        open={Boolean(activeRoomId)}
        onClose={() => setActiveRoomId(null)}
        onRefresh={refresh}
      />

      {/* Built-In Direct Video Consultation Modal (for non-Google-Meet rooms) */}
      {activeBuiltInVideo && (
        <VideoConsultModal
          open={Boolean(activeBuiltInVideo)}
          onClose={() => setActiveBuiltInVideo(null)}
          role="doctor"
          provider={activeBuiltInVideo.provider}
          meetingUrl={activeBuiltInVideo.meetingUrl}
          participantName={session.userName}
          counterpartyName={activeBuiltInVideo.patientName}
          departmentName={activeBuiltInVideo.departmentName}
          appointmentId={activeBuiltInVideo.appointmentId}
          teleconsultId={activeBuiltInVideo.teleconsultId}
          hospitalId={activeBuiltInVideo.hospitalId}
          roomCode={activeBuiltInVideo.roomCode}
          scheduledDate={activeBuiltInVideo.scheduledDate}
          slotTime={activeBuiltInVideo.slotTime}
          sessionStatus={activeBuiltInVideo.status}
          onEndConsultation={() => {
            try {
              api.telemedicine.completeOrCloseSession(session, activeBuiltInVideo.teleconsultId, {
                outcome: 'completed',
                reasonOrNotes: 'Completed by assigned doctor from video room',
              });
              void flushSyncNow();
              pushToast({ variant: 'success', title: 'Consultation completed' });
              refresh();
            } catch (err) {
              pushToast({ variant: 'error', title: 'Complete failed', message: err instanceof Error ? err.message : '' });
            } finally {
              setActiveBuiltInVideo(null);
            }
          }}
        />
      )}
    </div>
  );
}
