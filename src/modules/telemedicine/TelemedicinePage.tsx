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
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  Video,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { flushSyncNow, getCloudSyncStatus, subscribeCloudSync, type CloudSyncStatus } from '../../api/cloudSync';
import { integrationsClient } from '../../api/integrationsClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { PaymentMode } from '../../types/billing';
import type { DayOfWeek, ScheduleSession } from '../../types/opd';
import type { DrugScheduleClass } from '../../types/pharmacy';
import type { TeleconsultSchedule } from '../../types/telemedicine';
import { formatINR, formatISTDateTime } from '../../utils/format';
import {
  buildVideoConsultWhatsAppMessage,
  buildWhatsAppShareUrl,
  normalizeWhatsAppDigits,
} from '../../utils/whatsappLink';
import { HospitalBrandMark } from '../../components/common/HospitalBrandMark';
import { Button, ErrorState, Input, Modal, Select, StatusChip } from '../../components/ui';
import { TelemedicineRoomModal } from './TelemedicineRoomModal';

const ALL_DAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DEFAULT_VIDEO_DAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DEFAULT_VIDEO_SESSIONS: ScheduleSession[] = [
  { label: 'Morning Tele-OPD', startTime: '10:00', endTime: '12:00' },
];

type TeleTab = 'queue' | 'book' | 'schedules' | 'policy';

export function TelemedicinePage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const navigate = useNavigate();

  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<TeleTab>('queue');
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [cloudSync, setCloudSync] = useState<CloudSyncStatus>(() => getCloudSyncStatus());

  useEffect(() => subscribeCloudSync((st) => setCloudSync(st)), []);

  // Reception booking form
  const [patientId, setPatientId] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [schedDate, setSchedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [slotTime, setSlotTime] = useState('');
  const [complaint, setComplaint] = useState('');
  const [isFirstConsult, setIsFirstConsult] = useState(false);
  const [waCountryCode, setWaCountryCode] = useState('+91');
  const [waMobileInput, setWaMobileInput] = useState('');
  const [waConsent, setWaConsent] = useState(false);
  const [bookingBusy, setBookingBusy] = useState(false);
  const [retryingRoom, setRetryingRoom] = useState(false);
  const [retryingSync, setRetryingSync] = useState(false);
  const [sendingWa, setSendingWa] = useState(false);
  const [resendingWa, setResendingWa] = useState(false);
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
    consultJoinUrl?: string;
    meetingUrl?: string;
    roomStatus: 'PENDING' | 'READY' | 'FAILED';
    roomError?: string;
    lastLogId?: string;
    waState: 'not_sent' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed';
    lastWaMessage?: string;
    apiUnconfigured?: boolean;
    cloudSyncState: 'pending' | 'synced' | 'failed';
    cloudSyncError?: string;
  } | null>(null);

  // WhatsApp delivery status modal
  const [waStatusModalOpen, setWaStatusModalOpen] = useState(false);
  const [waStatusLoading, setWaStatusLoading] = useState(false);
  const [waStatusLogs, setWaStatusLogs] = useState<
    {
      id: string;
      maskedPhone: string;
      templateName: string;
      templateKey: string;
      status: string;
      providerMessageId?: string;
      attempts: number;
      lastError?: string;
      technicalError?: string;
      sentAt: string;
      deliveredAt?: string;
      readAt?: string;
      sentBy?: string;
    }[]
  >([]);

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
      const patients = can('patients.view') ? api.patients.search(session, '') : [];
      return { ws, eligibleDoctors, patients, error: null };
    } catch (err) {
      return {
        ws: null,
        eligibleDoctors: [],
        patients: [],
        error: err instanceof Error ? err.message : 'Unable to load telemedicine',
      };
    }
  }, [session, can, tick]);

  const activeDocId =
    doctorId && workspace.ws?.schedules.some((s) => s.doctorId === doctorId)
      ? doctorId
      : workspace.ws?.schedules[0]?.doctorId || '';
  const activePatientId = patientId || workspace.patients?.[0]?.id || '';

  const slots = useMemo(() => {
    void tick;
    if (!session || !activeDocId || !schedDate) return [];
    try {
      return api.telemedicine.getAvailableSlots(session, activeDocId, schedDate);
    } catch {
      return [];
    }
  }, [session, activeDocId, schedDate, tick]);

  const refresh = () => setTick((t) => t + 1);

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
      ? sessions.filter((s) => s.doctorId === session.userId)
      : sessions;

  const waitingQueue = myOrBranchSessions.filter(
    (s) => s.status === 'booked' || s.status === 'patient_waiting' || s.status === 'in_consultation'
  );

  const selectedSchedule = schedules.find((s) => s.doctorId === activeDocId);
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

  const toCanonicalJoinUrl = (rawUrl?: string): string | undefined => {
    if (!rawUrl) return undefined;
    const match = rawUrl.match(/\/consult\/join\/([A-Za-z0-9_-]+)/);
    if (match && typeof window !== 'undefined') {
      return `${window.location.origin}/consultation/join?token=${match[1]}`;
    }
    return rawUrl;
  };

  const provisionVideoRoom = async (target: {
    teleconsultId: string;
    appointmentId: string;
    patientName: string;
    doctorName: string;
    scheduledDate: string;
    slotTime: string;
    slotLengthMinutes: number;
  }): Promise<{
    roomStatus: 'READY' | 'FAILED';
    consultJoinUrl?: string;
    meetingUrl?: string;
    roomError?: string;
  }> => {
    try {
      // Omit provider so backend uses the hospital's configured video provider mode (least privilege)
      const startIso = new Date(`${target.scheduledDate}T${target.slotTime}:00`).toISOString();
      const gen = await integrationsClient.generateVideoMeeting({
        hospitalId: session.hospitalId,
        teleconsultId: target.teleconsultId,
        appointmentId: target.appointmentId,
        summary: `Video Consultation: ${target.patientName} with ${target.doctorName}`,
        startIso: Number.isNaN(Date.parse(startIso)) ? new Date().toISOString() : startIso,
        durationMinutes: target.slotLengthMinutes || 15,
      });
      const joinUrl = toCanonicalJoinUrl(gen.consultJoinUrl);
      if (gen.status === 'READY' && (joinUrl || gen.meetingUrl)) {
        return {
          roomStatus: 'READY',
          consultJoinUrl: joinUrl,
          meetingUrl: gen.meetingUrl,
        };
      }
      return {
        roomStatus: 'FAILED',
        roomError: 'Video room was not marked ready by the server. Please retry.',
      };
    } catch (err) {
      return {
        roomStatus: 'FAILED',
        roomError: toFriendlyError(
          err,
          'Unable to create the video consultation room. Verify the hospital video provider settings or retry.'
        ),
      };
    }
  };

  const handleBook = async () => {
    if (!activePatientId || !activeDocId || !selectedSlotTime) {
      pushToast({ variant: 'error', title: 'Select patient, doctor, and an available teleconsult slot.' });
      return;
    }
    const whatsappE164 = toE164(waCountryCode, effectiveWaRaw);
    if (!whatsappE164) {
      pushToast({
        variant: 'error',
        title: 'Invalid WhatsApp number',
        message: 'Enter a valid mobile number with country code (E.164 format, e.g. +919876543210).',
      });
      return;
    }
    setBookingBusy(true);
    try {
      const created = api.telemedicine.bookTeleconsultation(session, {
        patientId: activePatientId,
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
        waState: 'not_sent' as const,
        cloudSyncState: 'pending' as const,
      };
      setConfirmedBooking(baseBooking);
      setComplaint('');
      setSlotTime('');

      // 1. Flush confirmed appointment to cloud via staff-scoped /api/v1/state/sync BEFORE provisioning the room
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

      // 2. Provision (or retrieve existing) secure video consultation room
      const roomRes = await provisionVideoRoom(baseBooking);
      setConfirmedBooking((prev) =>
        prev && prev.teleconsultId === created.id
          ? {
              ...prev,
              roomStatus: roomRes.roomStatus,
              consultJoinUrl: roomRes.consultJoinUrl,
              meetingUrl: roomRes.meetingUrl,
              roomError: roomRes.roomError,
            }
          : prev
      );

      // 3. Persist updated local room fields cleanly if needed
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
            ? `Consultation charge posted (${formatINR(created.feePaise)}). You can now copy the link or send it on WhatsApp.`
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

  const handleRetryRoomCreation = async () => {
    if (!confirmedBooking) return;
    setRetryingRoom(true);
    setConfirmedBooking((prev) =>
      prev ? { ...prev, roomStatus: 'PENDING', roomError: undefined } : prev
    );
    try {
      const synced = await flushSyncNow().catch(() => false);
      const roomRes = await provisionVideoRoom(confirmedBooking);
      setConfirmedBooking((prev) =>
        prev
          ? {
              ...prev,
              roomStatus: roomRes.roomStatus,
              consultJoinUrl: roomRes.consultJoinUrl ?? prev.consultJoinUrl,
              meetingUrl: roomRes.meetingUrl ?? prev.meetingUrl,
              roomError: roomRes.roomError,
              cloudSyncState: synced ? 'synced' : prev.cloudSyncState,
            }
          : prev
      );
      if (roomRes.roomStatus === 'READY') {
        void flushSyncNow();
        pushToast({
          variant: 'success',
          title: 'Video consultation room is READY',
          message: 'You can now copy the consultation link and notify the patient on WhatsApp.',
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

  const handleSendConfirmedWhatsApp = async (isResend = false) => {
    if (!confirmedBooking) return;
    if (!waConsent) {
      pushToast({
        variant: 'error',
        title: 'Patient consent required',
        message: 'Confirm patient WhatsApp opt-in consent before submitting the message.',
      });
      return;
    }
    if (isResend) setResendingWa(true);
    else setSendingWa(true);
    setConfirmedBooking((prev) => (prev ? { ...prev, waState: 'sending', lastWaMessage: undefined } : prev));
    try {
      let res: {
        log: { id: string; status: string; lastError?: string };
        accepted?: boolean;
        delivered: boolean;
        deduplicated?: boolean;
        message?: string;
      };
      if (isResend && confirmedBooking.lastLogId && confirmedBooking.waState === 'failed') {
        res = await integrationsClient.retryWhatsAppLog(confirmedBooking.lastLogId);
      } else {
        const joinLink = confirmedBooking.consultJoinUrl || confirmedBooking.meetingUrl || '';
        res = await integrationsClient.sendWhatsAppNotification({
          hospitalId: session.hospitalId,
          branchId: session.branchId,
          templateKey: 'video_consultation_confirmation',
          recipientRole: 'patient',
          recipientName: confirmedBooking.patientName,
          recipientPhone: confirmedBooking.whatsappE164,
          consentConfirmed: true,
          isResend,
          appointmentId: confirmedBooking.appointmentId,
          teleconsultId: confirmedBooking.teleconsultId,
          variables: {
            patientName: confirmedBooking.patientName,
            doctorName: confirmedBooking.doctorName,
            date: confirmedBooking.scheduledDate,
            time: confirmedBooking.slotTime,
            type: 'Online Video Consultation',
            appointmentId: confirmedBooking.roomCode,
            meetingUrl: joinLink,
            hospitalName: safeHospitalName,
          },
        });
      }
      const msg =
        res.message ||
        (res.accepted
          ? 'Appointment message successfully submitted to WhatsApp.'
          : res.log?.lastError || 'Message could not be sent. Please verify the WhatsApp configuration or retry.');
      const unconfigured = /not configured/i.test(msg);
      const nextWaState: 'sent' | 'delivered' | 'read' | 'failed' =
        res.log?.status === 'read'
          ? 'read'
          : res.log?.status === 'delivered'
            ? 'delivered'
            : res.accepted
              ? 'sent'
              : 'failed';
      setConfirmedBooking((prev) =>
        prev
          ? {
              ...prev,
              lastLogId: res.log?.id ?? prev.lastLogId,
              waState: nextWaState,
              lastWaMessage: msg,
              apiUnconfigured: unconfigured,
            }
          : prev
      );
      pushToast({
        variant: res.accepted ? 'success' : unconfigured ? 'warning' : 'error',
        title: res.accepted ? 'Submitted to WhatsApp' : unconfigured ? 'WhatsApp API Not Configured' : 'WhatsApp Send Failed',
        message: msg,
      });
    } catch (err) {
      const msg = toFriendlyError(
        err,
        'Message could not be sent. Please verify the WhatsApp configuration or retry.'
      );
      const unconfigured = /not configured/i.test(msg);
      setConfirmedBooking((prev) =>
        prev ? { ...prev, waState: 'failed', lastWaMessage: msg, apiUnconfigured: unconfigured } : prev
      );
      pushToast({ variant: 'error', title: 'WhatsApp Error', message: msg });
    } finally {
      setSendingWa(false);
      setResendingWa(false);
    }
  };

  const handleOpenWhatsAppStatusModal = async () => {
    if (!confirmedBooking) return;
    setWaStatusModalOpen(true);
    setWaStatusLoading(true);
    try {
      const res = await integrationsClient.getAppointmentWhatsAppStatus({
        hospitalId: session.hospitalId,
        appointmentId: confirmedBooking.appointmentId,
        teleconsultId: confirmedBooking.teleconsultId,
      });
      const logs = res.logs ?? [];
      setWaStatusLogs(logs);
      const latest = logs[0];
      if (latest) {
        const mapped =
          latest.status === 'read'
            ? 'read'
            : latest.status === 'delivered'
              ? 'delivered'
              : latest.status === 'sent'
                ? 'sent'
                : latest.status === 'failed'
                  ? 'failed'
                  : undefined;
        if (mapped) {
          setConfirmedBooking((prev) => (prev ? { ...prev, waState: mapped } : prev));
        }
      }
    } catch (err) {
      setWaStatusLogs([]);
      pushToast({
        variant: 'error',
        title: 'Status fetch failed',
        message: toFriendlyError(err, 'Unable to load WhatsApp delivery status.'),
      });
    } finally {
      setWaStatusLoading(false);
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
          Waiting Room &amp; Sessions ({myOrBranchSessions.length})
        </button>
        {can('telemedicine.create') && (
          <button
            type="button"
            onClick={() => setTab('book')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              tab === 'book' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Book Slot (Reception)
          </button>
        )}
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
      </div>

      {/* TAB 1: WAITING ROOM & SESSIONS */}
      {tab === 'queue' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-8 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                  <Users className="h-4 w-4" />
                  Doctor Waiting Room &amp; Active Teleconsultations ({waitingQueue.length})
                </h2>
                <span className="text-[11px] text-slate-500">Strict access: Assigned Doctor + Linked Patient only</span>
              </div>

              {myOrBranchSessions.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">No teleconsultation visits found.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {myOrBranchSessions.map((tc) => {
                    const isAssignedDoctor =
                      (session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident') &&
                      session.userId === tc.doctorId;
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
                              label={tc.status.replace('_', ' ')}
                            />
                            <StatusChip
                              tone={tc.paymentStatus === 'paid' ? 'green' : 'red'}
                              label={tc.paymentStatus === 'paid' ? `Paid ${formatINR(tc.feePaise)}` : `Due ${formatINR(tc.feePaise)}`}
                            />
                          </div>
                          <div className="text-[11px] text-slate-600">
                            {tc.scheduledDate} · {tc.slotTime} · <strong>{tc.doctorName}</strong> ({tc.departmentName}) ·{' '}
                            {tc.chiefComplaint}
                          </div>
                          <div className="text-[11px] text-slate-500 flex flex-wrap gap-3 items-center">
                            <span>Consent: {tc.preConsultConsent ? `Accepted (${tc.preConsultConsent.language.toUpperCase()})` : 'Pending'}</span>
                            <span>ID Check: {tc.identityCheck ? 'Confirmed' : 'Pending'}</span>
                            <span>Recording: {tc.recordingEnabled ? 'ON' : 'OFF (Default)'}</span>
                            <span>
                              Provider:{' '}
                              <strong>
                                {tc.videoProvider === 'jitsi'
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
                                  : tc.meetingUrl && tc.meetingProviderStatus === 'created'
                                    ? 'READY'
                                    : 'Pending'}
                              </strong>
                            </span>
                            {tc.durationMinutes ? <span>Duration: {tc.durationMinutes}m</span> : null}
                            {tc.meetingUrl && tc.meetingProviderStatus === 'created' && (
                              <>
                                <a
                                  href={tc.meetingUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  Join Video Call
                                </a>
                                <a
                                  href={buildWhatsAppShareUrl(
                                    tc.patientMobile,
                                    buildVideoConsultWhatsAppMessage({
                                      patientName: tc.patientName,
                                      doctorName: tc.doctorName,
                                      appointmentDate: tc.scheduledDate,
                                      slotTime: tc.slotTime,
                                      joinUrl: tc.consultJoinUrl || tc.meetingUrl,
                                      roomCode: tc.roomCode,
                                    })
                                  )}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline"
                                >
                                  <MessageSquare className="h-3 w-3" />
                                  Send on WhatsApp
                                </a>
                              </>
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
                          {isAssignedDoctor && (tc.status === 'booked' || tc.status === 'patient_waiting') && (
                            <Button variant="outline" size="sm" onClick={() => handleDoctorReady(tc.id)}>
                              Doctor Ready Alert
                            </Button>
                          )}
                          {isAssignedDoctor && (
                            <Button
                              variant="primary"
                              size="sm"
                              leftIcon={<Video className="h-3.5 w-3.5" />}
                              onClick={() => setActiveRoomId(tc.id)}
                            >
                              Enter Room
                            </Button>
                          )}
                          {!isAssignedDoctor && (session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident') && (
                            <Button variant="outline" size="sm" onClick={() => setActiveRoomId(tc.id)}>
                              Test Access Lock
                            </Button>
                          )}
                          {(tc.status === 'booked' || tc.status === 'patient_waiting') && (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleMarkOutcome(tc.id, 'no_show')}
                              >
                                No-Show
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
                    <h2 className="text-sm font-bold">Registration &amp; Online Consultation Confirmed</h2>
                  </div>
                </div>

                {/* Separate Real Status Row */}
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
                        label={confirmedBooking.roomStatus === 'READY' ? 'Ready' : confirmedBooking.roomStatus === 'FAILED' ? 'Failed' : 'Pending'}
                      />
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500 font-semibold">WhatsApp</div>
                    <div className="mt-1">
                      <StatusChip
                        tone={
                          confirmedBooking.waState === 'delivered' || confirmedBooking.waState === 'read'
                            ? 'green'
                            : confirmedBooking.waState === 'sent'
                              ? 'blue'
                              : confirmedBooking.waState === 'failed'
                                ? 'red'
                                : confirmedBooking.waState === 'sending'
                                  ? 'amber'
                                  : 'neutral'
                        }
                        label={
                          confirmedBooking.waState === 'not_sent'
                            ? 'Not Sent'
                            : confirmedBooking.waState === 'sending'
                              ? 'Sending'
                              : confirmedBooking.waState === 'sent'
                                ? 'Sent'
                                : confirmedBooking.waState === 'delivered'
                                  ? 'Delivered'
                                  : confirmedBooking.waState === 'read'
                                    ? 'Read'
                                    : 'Failed'
                        }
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
                              ? 'Failed'
                              : 'Pending'
                        }
                      />
                    </div>
                  </div>
                </div>

                {confirmedBooking.roomStatus !== 'READY' && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-950 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold">
                        {confirmedBooking.roomStatus === 'FAILED' ? 'Video Room Provisioning Failed' : 'Video Room Pending'}
                      </div>
                      <div className="mt-0.5">
                        {confirmedBooking.roomError || 'Your appointment is safely confirmed. Provision the room to unlock the patient consultation link.'}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                      isLoading={retryingRoom}
                      onClick={() => void handleRetryRoomCreation()}
                    >
                      Retry Room Creation
                    </Button>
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
                    <div className="text-[11px] text-slate-500">Registered WhatsApp Number</div>
                    <div className="font-mono font-semibold text-[#020B2D]">{confirmedBooking.whatsappE164}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Appointment ID / Code</div>
                    <div className="font-mono font-bold text-[#020B2D]">{confirmedBooking.roomCode}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Assigned Doctor &amp; Specialization</div>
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
                    <div className="text-[11px] text-slate-500">Consultation Type</div>
                    <div className="font-semibold text-[#020B2D]">Online Video Consultation</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Consultation Tariff</div>
                    <div className="font-semibold text-[#020B2D]">{formatINR(confirmedBooking.feePaise)}</div>
                  </div>
                </div>

                {confirmedBooking.lastWaMessage && (
                  <div
                    className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                      confirmedBooking.waState === 'sent' ||
                      confirmedBooking.waState === 'delivered' ||
                      confirmedBooking.waState === 'read'
                        ? 'border-emerald-200 bg-white text-emerald-950'
                        : 'border-amber-300 bg-amber-50 text-amber-950'
                    }`}
                  >
                    <div className="font-semibold">
                      WhatsApp Status: {confirmedBooking.waState.replace('_', ' ').toUpperCase()}
                    </div>
                    <div className="mt-0.5">{confirmedBooking.lastWaMessage}</div>
                    {(confirmedBooking.apiUnconfigured || confirmedBooking.waState === 'failed') && (
                      <div className="mt-2">
                        <a
                          href={buildWhatsAppShareUrl(
                            confirmedBooking.whatsappE164,
                            buildVideoConsultWhatsAppMessage({
                              hospitalName: safeHospitalName,
                              patientName: confirmedBooking.patientName,
                              doctorName: confirmedBooking.doctorName,
                              appointmentDate: confirmedBooking.scheduledDate,
                              slotTime: confirmedBooking.slotTime,
                              joinUrl:
                                confirmedBooking.consultJoinUrl ||
                                confirmedBooking.meetingUrl ||
                                `${window.location.origin}/patient-portal`,
                              roomCode: confirmedBooking.roomCode,
                            })
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Manual WhatsApp Share (wa.me) — Does Not Track Delivery
                        </a>
                      </div>
                    )}
                  </div>
                )}

                <label className="flex items-start gap-2 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={waConsent}
                    onChange={(e) => setWaConsent(e.target.checked)}
                    className="mt-0.5 accent-[#020B2D]"
                  />
                  <span>Patient has consented to receive appointment &amp; video consultation messages on WhatsApp.</span>
                </label>
              </div>

              {/* 5 Required Action Buttons Immediately Below Success Card */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={sendingWa}
                  onClick={() => void handleSendConfirmedWhatsApp(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#25D366] hover:bg-[#1fb858] disabled:opacity-60 px-4 py-2 text-xs font-bold text-white cursor-pointer transition-colors"
                >
                  <MessageSquare className="h-4 w-4" />
                  {sendingWa ? 'Submitting...' : 'Send Appointment Message on WhatsApp'}
                </button>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                  isLoading={resendingWa}
                  onClick={() => void handleSendConfirmedWhatsApp(true)}
                >
                  Resend WhatsApp Message
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Copy className="h-3.5 w-3.5" />}
                  disabled={confirmedBooking.roomStatus !== 'READY' || (!confirmedBooking.consultJoinUrl && !confirmedBooking.meetingUrl)}
                  onClick={() => {
                    const url = confirmedBooking.consultJoinUrl || confirmedBooking.meetingUrl || '';
                    void navigator.clipboard?.writeText(url);
                    pushToast({ variant: 'info', title: 'Consultation link copied' });
                  }}
                >
                  Copy Consultation Link
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Bell className="h-3.5 w-3.5" />}
                  onClick={() => void handleOpenWhatsAppStatusModal()}
                >
                  View WhatsApp Delivery Status
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<Video className="h-3.5 w-3.5" />}
                  onClick={() => {
                    const isAssignedDoctor =
                      (session.activeRoleCode === 'doctor' || session.activeRoleCode === 'resident') &&
                      session.userId === confirmedBooking.doctorId;
                    if (isAssignedDoctor) {
                      setActiveRoomId(confirmedBooking.teleconsultId);
                    } else {
                      navigate('/waiting-room');
                    }
                  }}
                >
                  Open Consultation Waiting Room
                </Button>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <Button variant="ghost" size="sm" onClick={() => setConfirmedBooking(null)}>
                  + Book Another Consultation
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setTab('queue')}>
                  Go to Waiting Room Queue
                </Button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <h2 className="text-sm font-bold text-[#020B2D]">Book Video Teleconsultation (Reception Desk)</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                <Select
                  label="Teleconsult Doctor"
                  value={activeDocId}
                  onChange={(e) => {
                    setDoctorId(e.target.value);
                    setSlotTime('');
                  }}
                  options={
                    schedules.length > 0
                      ? schedules.map((s) => {
                          const loc = scheduleLocations[s.id];
                          return {
                            value: s.doctorId,
                            label: `${s.doctorName} (${s.departmentName}${loc ? ` · ${loc.branchName}` : ''}) · ${formatINR(s.feePaise)}`,
                          };
                        })
                      : [{ value: '', label: 'No active teleconsult doctors configured' }]
                  }
                />
                <Input
                  label="Country Code"
                  value={waCountryCode}
                  onChange={(e) => setWaCountryCode(e.target.value)}
                  placeholder="+91"
                />
                <Input
                  label="WhatsApp Mobile Number (E.164 verified)"
                  value={effectiveWaRaw}
                  onChange={(e) => setWaMobileInput(e.target.value)}
                  placeholder="9876543210"
                />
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
                  onChange={(e) => setSlotTime(e.target.value)}
                  options={
                    slots.filter((s) => s.available).length > 0
                      ? slots
                          .filter((s) => s.available)
                          .map((s) => ({ value: s.time, label: `${s.time} (${s.sessionLabel})` }))
                      : [{ value: '', label: 'No teleconsult slots on selected date' }]
                  }
                />
              </div>
              <Input
                label="Reason / Chief Complaint"
                value={complaint}
                onChange={(e) => setComplaint(e.target.value)}
                placeholder="e.g. Lab report review & dosage titration"
              />
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={waConsent}
                    onChange={(e) => setWaConsent(e.target.checked)}
                    className="accent-[#020B2D]"
                  />
                  Patient consents to receiving WhatsApp appointment &amp; video consultation link notifications
                </label>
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
              {schedules.length === 0 ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  No active teleconsultation doctor schedules are configured for this branch yet. Ask Hospital Admin to add a doctor under <strong>Doctor Video Schedules</strong>.
                </div>
              ) : (
                selectedSchedule && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Online Video Consultation Tariff: <strong>{formatINR(selectedSchedule.feePaise)}</strong> · Slot Length:{' '}
                      {selectedSchedule.slotLengthMinutes} mins
                    </span>
                    <Button variant="primary" isLoading={bookingBusy} onClick={() => void handleBook()} disabled={!selectedSlotTime}>
                      Confirm Teleconsult Booking &amp; Post Fee
                    </Button>
                  </div>
                )
              )}
            </div>
          )}
        </div>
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

      {/* WhatsApp Delivery Status Modal */}
      <Modal
        open={waStatusModalOpen}
        onClose={() => setWaStatusModalOpen(false)}
        title="WhatsApp Delivery Status"
        maxWidthClass="max-w-xl"
      >
        <div className="space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-600">
              Delivery confirmation updates automatically via Meta webhook.
            </span>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
              isLoading={waStatusLoading}
              onClick={() => void handleOpenWhatsAppStatusModal()}
            >
              Refresh
            </Button>
          </div>
          {waStatusLoading ? (
            <div className="py-6 text-center text-slate-500">Loading delivery status...</div>
          ) : waStatusLogs.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-slate-600">
              No WhatsApp Cloud API delivery records found for this appointment yet.
            </div>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {waStatusLogs.map((l) => (
                <div key={l.id} className="rounded-lg border border-slate-200 bg-white p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-[#020B2D]">{l.maskedPhone}</span>
                    <StatusChip
                      tone={
                        l.status === 'delivered' || l.status === 'read'
                          ? 'green'
                          : l.status === 'sent'
                            ? 'blue'
                            : l.status === 'failed'
                              ? 'red'
                              : 'amber'
                      }
                      label={l.status}
                    />
                  </div>
                  <div className="text-[11px] text-slate-600">
                    Template: <span className="font-mono">{l.templateName}</span> · Retries: {l.attempts}/3
                  </div>
                  {l.providerMessageId && (
                    <div className="text-[11px] text-slate-500 font-mono truncate">
                      Message ID: {l.providerMessageId}
                    </div>
                  )}
                  <div className="text-[11px] text-slate-500">
                    Sent: {formatISTDateTime(l.sentAt)}
                    {l.deliveredAt ? ` · Delivered: ${formatISTDateTime(l.deliveredAt)}` : ''}
                    {l.readAt ? ` · Read: ${formatISTDateTime(l.readAt)}` : ''}
                  </div>
                  {l.sentBy && <div className="text-[11px] text-slate-500">Sent by: {l.sentBy}</div>}
                  {l.lastError && <div className="text-[11px] text-red-700 font-medium">Reason: {l.lastError}</div>}
                  {isAdminSession && l.technicalError && l.technicalError !== l.lastError && (
                    <div className="text-[10px] text-slate-500 font-mono">Admin detail: {l.technicalError}</div>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="flex justify-end pt-2">
            <Button variant="outline" onClick={() => setWaStatusModalOpen(false)}>
              Close
            </Button>
          </div>
        </div>
      </Modal>

      {/* Mock Video Room Modal */}
      <TelemedicineRoomModal
        teleconsultId={activeRoomId}
        open={Boolean(activeRoomId)}
        onClose={() => setActiveRoomId(null)}
        onRefresh={refresh}
      />
    </div>
  );
}
