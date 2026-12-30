import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CalendarPlus,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  HeartHandshake,
  HelpCircle,
  ImageOff,
  MessageSquarePlus,
  Phone,
  Pill,
  Printer,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Star,
  Type,
  Users,
  Video,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { api, getDb } from '../../api';
import { pullServerSnapshot } from '../../api/cloudSync';
import { doctorMeetingLinksClient } from '../../api/doctorMeetingLinksClient';
import { integrationsClient } from '../../api/integrationsClient';
import { patientFeedbackClient } from '../../api/patientFeedbackClient';
import { paymentQrClient } from '../../api/paymentQrClient';
import { DPDP_STANDALONE_NOTICES } from '../../api/seedStep10';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { LanguageCode } from '../../types/auth';
import type { DpdpRequestType } from '../../types/compliance';
import type { ConsentType } from '../../types/patient';
import type { ManualPaymentSubmission, PatientPaymentQrPublic } from '../../types/paymentQr';
import type { LabReportVersion } from '../../types/lis';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { downloadLabReportPdf } from '../../utils/labReportPdf';
import { normalizeGoogleMeetHref } from '../../utils/whatsappLink';
import { Button, ErrorState, Input, Modal, Select, StatusChip, Textarea } from '../../components/ui';
import { HospitalBrandMark } from '../../components/common/HospitalBrandMark';
import { PWAInstallButton } from '../../components/layout/PWAInstallButton';
import { OfflineIndicator } from '../../components/layout/OfflineIndicator';
import { TelemedicineRoomModal } from '../telemedicine/TelemedicineRoomModal';
import { SmartPatientCardModal } from '../../components/patients/SmartPatientCardModal';
import { PatientAfterCareCard } from '../../components/portal/PatientAfterCareCard';
import { LabReportPrintModal } from '../lis/LabReportPrintModal';

type PortalTab = 'home' | 'appointments' | 'records' | 'bills' | 'consent';

const PORTAL_COPY: Record<
  LanguageCode,
  {
    title: string;
    home: string;
    appointments: string;
    records: string;
    bills: string;
    consent: string;
    largeText: string;
    lowBandwidth: string;
    queueHeading: string;
    noQueue: string;
    releasedNotice: string;
  }
> = {
  en: {
    title: 'Patient & Family Health Portal',
    home: 'Home & Status',
    appointments: 'Appointments',
    records: 'Records & Rx',
    bills: 'Bills & Pay',
    consent: 'Profile & Privacy',
    largeText: 'Large Text',
    lowBandwidth: 'Low Bandwidth',
    queueHeading: 'My Appointment Status',
    noQueue: 'No active OPD queue token today.',
    releasedNotice: 'Only hospital-released Lab/Imaging reports and Doctor-signed Prescriptions & Discharge summaries are shown here.',
  },
  hi: {
    title: 'रोगी एवं परिवार स्वास्थ्य पोर्टल',
    home: 'होम और स्थिति',
    appointments: 'अपॉइंटमेंट',
    records: 'रिपोर्ट और दवा',
    bills: 'बिल और भुगतान',
    consent: 'प्रोफ़ाइल और सहमति',
    largeText: 'बड़ा फ़ॉन्ट',
    lowBandwidth: 'लो-बैंडविड्थ मोड',
    queueHeading: 'मेरी अपॉइंटमेंट स्थिति',
    noQueue: 'आज कोई सक्रिय ओपीडी टोकन नहीं है।',
    releasedNotice: 'सुरक्षा फ़िल्टर सक्रिय: केवल रिलीज़ की गई रिपोर्ट और हस्ताक्षरित पर्चे ही दिखते हैं।',
  },
  gu: {
    title: 'દર્દી અને પરિવાર આરોગ્ય પોર્ટલ',
    home: 'હોમ અને સ્થિતિ',
    appointments: 'એપોઇન્ટમેન્ટ',
    records: 'રિપોર્ટ અને દવા',
    bills: 'બિલ અને ચુકવણી',
    consent: 'પ્રોફાઇલ અને સંમતિ',
    largeText: 'મોટા અક્ષર',
    lowBandwidth: 'લો-બેન્ડવિડ્થ મોડ',
    queueHeading: 'મારી એપોઇન્ટમેન્ટ સ્થિતિ',
    noQueue: 'આજે કોઈ સક્રિય ઓપીડી ટોકન નથી.',
    releasedNotice: 'સુરક્ષા ફિલ્ટર સક્રિય: માત્ર રિલીઝ થયેલા રિપોર્ટ્સ અને સહી થયેલ પ્રિસ્ક્રિપ્શન જ દેખાય છે.',
  },
};

export function PatientPortalPage() {
  const navigate = useNavigate();
  const { session, setLanguage } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [tick, setTick] = useState(0);
  const [selectedPatientId, setSelectedPatientId] = useState<string | undefined>(undefined);
  const [tab, setTab] = useState<PortalTab>('home');

  // Booking form
  const [visitMode, setVisitMode] = useState<'opd' | 'teleconsultation'>('opd');
  const [teleDept, setTeleDept] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [aptDate, setAptDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [slotTime, setSlotTime] = useState('10:30');
  const [complaint, setComplaint] = useState('');
  const [activeTeleRoomId, setActiveTeleRoomId] = useState<string | null>(null);
  const [smartIdOpen, setSmartIdOpen] = useState(false);
  const [selectedLabReportForPdf, setSelectedLabReportForPdf] = useState<LabReportVersion | null>(null);
  const [labReportAutoPrint, setLabReportAutoPrint] = useState(false);

  // Hospital-wise patient-safe teleconsult doctors & slots
  const [teleDoctors, setTeleDoctors] = useState<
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
  const [teleDepartments, setTeleDepartments] = useState<string[]>([]);
  const [teleDoctorsLoading, setTeleDoctorsLoading] = useState(false);
  const [teleDoctorsError, setTeleDoctorsError] = useState<string | null>(null);
  const [teleSlotsState, setTeleSlotsState] = useState<{ time: string; available: boolean; sessionLabel: string }[]>([]);
  const [teleSlotsLoading, setTeleSlotsLoading] = useState(false);
  const [teleSlotsError, setTeleSlotsError] = useState<string | null>(null);

  // Hospital QR Payment Modal & Submissions
  const [payBillId, setPayBillId] = useState<string | null>(null);
  const [payAmountInr, setPayAmountInr] = useState('');
  const [payMethod, setPayMethod] = useState<'upi_qr' | 'bank_transfer'>('upi_qr');
  const [payUtr, setPayUtr] = useState('');
  const [payProofNote, setPayProofNote] = useState('');
  const [paySubmitting, setPaySubmitting] = useState(false);
  const [hospitalQr, setHospitalQr] = useState<PatientPaymentQrPublic | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [mySubmissions, setMySubmissions] = useState<ManualPaymentSubmission[]>([]);
  const [recordFilter, setRecordFilter] = useState<'all' | 'lab' | 'imaging' | 'rx' | 'discharge'>('all');

  // Consent revoke modal
  const [revokeConsentId, setRevokeConsentId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  // Feedback form
  const [rating, setRating] = useState(5);
  const [fbSubject, setFbSubject] = useState('');
  const [fbComments, setFbComments] = useState('');
  const [fbSubmitting, setFbSubmitting] = useState(false);
  const [fbAckId, setFbAckId] = useState<string | null>(null);

  // DPDP principal request state
  const [dpdpReqType, setDpdpReqType] = useState<DpdpRequestType>('access');
  const [dpdpReqDetails, setDpdpReqDetails] = useState('');
  const [fbCategory, setFbCategory] = useState<'Clinical Care' | 'Waiting Time' | 'Billing' | 'Housekeeping' | 'Staff Behaviour' | 'Other'>('Clinical Care');

  const data = useMemo(() => {
    void tick;
    if (!session) return { error: 'Sign in required' };
    try {
      const dash = api.patientPortal.getPortalDashboard(session, selectedPatientId);
      const tele = api.telemedicine.getWorkspaceData(session);
      return { dash, tele, error: null };
    } catch (err) {
      return { dash: null, tele: null, error: err instanceof Error ? err.message : 'Unable to load portal' };
    }
  }, [session, selectedPatientId, tick]);

  const refresh = () => setTick((t) => t + 1);

  const handleSwitchFamilyProfile = (patientId: string) => {
    setSelectedPatientId(patientId);
    setSelectedLabReportForPdf(null);
    setLabReportAutoPrint(false);
    setActiveTeleRoomId(null);
    setPayBillId(null);
    setRevokeConsentId(null);
    setSmartIdOpen(false);
    if (session?.sessionToken) {
      void pullServerSnapshot(false).then((updated) => {
        if (updated) setTick((t) => t + 1);
      });
    }
  };

  const handlePortalLabAction = (reportId: string, mode: 'view' | 'download' | 'print') => {
    if (!session || !data.dash?.activePatient) return;
    try {
      const authorized = api.patientPortal.getPatientLabReportForPrint(
        session,
        data.dash.activePatient.id,
        reportId
      );
      if (mode === 'download') {
        const filename = downloadLabReportPdf(authorized, data.dash.hospitalMeta);
        pushToast({ variant: 'success', title: 'Lab report downloaded', message: filename });
      } else {
        setLabReportAutoPrint(mode === 'print');
        setSelectedLabReportForPdf(authorized);
      }
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Unable to open lab report',
        message: err instanceof Error ? err.message : 'Report access denied.',
      });
    }
  };

  useEffect(() => {
    if (!session?.sessionToken) return;
    let active = true;
    const syncOnce = () => {
      void pullServerSnapshot(false).then((updated) => {
        if (active && updated) setTick((t) => t + 1);
      });
    };
    const onFocus = () => syncOnce();
    const timer = window.setInterval(syncOnce, 20000);
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [session?.sessionToken]);

  // Reconcile any legacy local-only feedback tickets (e.g. previously saved in browser storage) and pull latest admin resolution updates
  useEffect(() => {
    if (!session?.sessionToken || !session.tenantId) return;
    let active = true;
    const syncFeedback = async () => {
      try {
        const db = getDb();
        const familyIds = new Set((data.dash?.familyProfiles ?? []).map((p) => p.id));
        const localTickets = db.grievanceTickets.filter(
          (t) =>
            t.tenantId === session.tenantId &&
            t.deletedAt === null &&
            Boolean(t.patientId) &&
            (familyIds.size === 0 || familyIds.has(t.patientId!))
        );
        const res =
          localTickets.length > 0
            ? await patientFeedbackClient.reconcile(session.sessionToken, localTickets)
            : await patientFeedbackClient.list(session.sessionToken);
        if (!active || !res.ok || !Array.isArray(res.tickets)) return;
        const currentSerialized = JSON.stringify(localTickets.map((t) => [t.id, t.ticketNumber, t.status, t.version, t.updatedAt, t.resolutionNote, t.patientAcknowledged]));
        const nextSerialized = JSON.stringify(res.tickets.map((t) => [t.id, t.ticketNumber, t.status, t.version, t.updatedAt, t.resolutionNote, t.patientAcknowledged]));
        const migratedCount = 'migratedCount' in res && typeof res.migratedCount === 'number' ? res.migratedCount : 0;
        if (currentSerialized !== nextSerialized || migratedCount > 0) {
          api.patientPortal.syncFeedbackTicketsFromServer(session, res.tickets);
          setTick((t) => t + 1);
        }
      } catch {
        // Non-blocking background reconciliation; user gets explicit errors on manual submit
      }
    };
    void syncFeedback();
    return () => {
      active = false;
    };
  }, [session?.sessionToken, session?.tenantId, tab]);

  useEffect(() => {
    if (!session?.hospitalId || !session?.sessionToken) return;
    let active = true;
    setQrLoading(true);
    paymentQrClient
      .getPatientHospitalQr(session.hospitalId)
      .then((res) => {
        if (active) setHospitalQr(res.paymentQr || null);
      })
      .catch(() => {
        if (active) setHospitalQr(null);
      })
      .finally(() => {
        if (active) setQrLoading(false);
      });
    paymentQrClient
      .listSubmissions(session.hospitalId)
      .then((res) => {
        if (active) setMySubmissions(res.submissions || []);
      })
      .catch(() => {
        if (active) setMySubmissions([]);
      });
    return () => {
      active = false;
    };
  }, [session?.hospitalId, session?.sessionToken, tick]);

  // Clear stale doctor/slot state on role, user, tenant, or hospital switch
  useEffect(() => {
    setTeleDept('');
    setDoctorId('');
    setSlotTime('10:30');
    setTeleDoctors([]);
    setTeleDepartments([]);
    setTeleDoctorsError(null);
    setTeleSlotsState([]);
    setTeleSlotsError(null);
  }, [session?.userId, session?.activeRoleCode, session?.tenantId, session?.hospitalId]);

  // Fetch hospital-wise eligible teleconsult doctors (server API when online, shared local helper otherwise)
  useEffect(() => {
    if (!session || visitMode !== 'teleconsultation') return;
    if (!session.sessionToken) {
      try {
        const localAll = api.telemedicine.getHospitalTeleconsultDoctors(session, {
          hospitalId: session.hospitalId,
        });
        setTeleDepartments(Array.from(new Set(localAll.map((d) => d.departmentName).filter(Boolean))).sort());
        setTeleDoctors(teleDept ? localAll.filter((d) => d.departmentName === teleDept) : localAll);
        setTeleDoctorsError(null);
      } catch {
        setTeleDoctors([]);
        setTeleDoctorsError('Unable to load availability. Please try again.');
      } finally {
        setTeleDoctorsLoading(false);
      }
      return;
    }

    let cancelled = false;
    setTeleDoctorsLoading(true);
    setTeleDoctorsError(null);
    doctorMeetingLinksClient
      .getPatientTeleconsultDoctors({
        hospitalId: session.hospitalId,
        department: teleDept || undefined,
      })
      .then((res) => {
        if (cancelled) return;
        setTeleDoctors(res.doctors || []);
        setTeleDepartments(res.departments || []);
        setTeleDoctorsError(null);
      })
      .catch(() => {
        if (cancelled) return;
        setTeleDoctors([]);
        setTeleDoctorsError('Unable to load availability. Please try again.');
      })
      .finally(() => {
        if (!cancelled) setTeleDoctorsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.userId, session?.tenantId, session?.hospitalId, session?.sessionToken, visitMode, teleDept, tick]);

  const resolvedTeleDocId =
    visitMode === 'teleconsultation'
      ? (doctorId && teleDoctors.some((d) => d.doctorId === doctorId)
          ? doctorId
          : teleDoctors[0]?.doctorId || '')
      : '';
  const selectedTeleDoc = teleDoctors.find((d) => d.doctorId === resolvedTeleDocId) || null;

  // Fetch doctor-wise available slots on server whenever doctor or date changes
  useEffect(() => {
    if (!session || visitMode !== 'teleconsultation') return;
    if (!resolvedTeleDocId || !aptDate) {
      setTeleSlotsState([]);
      setTeleSlotsError(null);
      setTeleSlotsLoading(false);
      return;
    }
    if (!session.sessionToken) {
      try {
        setTeleSlotsState(
          api.telemedicine.getAvailableSlots(session, resolvedTeleDocId, aptDate, selectedTeleDoc?.branchId)
        );
        setTeleSlotsError(null);
      } catch {
        setTeleSlotsState([]);
        setTeleSlotsError('Unable to load availability. Please try again.');
      } finally {
        setTeleSlotsLoading(false);
      }
      return;
    }

    let cancelled = false;
    setTeleSlotsState([]);
    setTeleSlotsLoading(true);
    setTeleSlotsError(null);
    doctorMeetingLinksClient
      .getPatientTeleconsultSlots({
        hospitalId: session.hospitalId,
        branchId: selectedTeleDoc?.branchId,
        doctorId: resolvedTeleDocId,
        date: aptDate,
      })
      .then((res) => {
        if (cancelled) return;
        setTeleSlotsState(res.slots || []);
        setTeleSlotsError(null);
      })
      .catch(() => {
        if (cancelled) return;
        setTeleSlotsState([]);
        setTeleSlotsError('Unable to load availability. Please try again.');
      })
      .finally(() => {
        if (!cancelled) setTeleSlotsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.userId, session?.tenantId, session?.hospitalId, session?.sessionToken, visitMode, resolvedTeleDocId, selectedTeleDoc?.branchId, aptDate, tick]);

  if (!session) return null;
  if (data.error || !data.dash) {
    return <ErrorState title="Patient Portal Unavailable" message={data.error ?? 'Unknown error'} />;
  }

  const { dash } = data;
  const prefs = dash.preferences;
  const copy = PORTAL_COPY[prefs.language] ?? PORTAL_COPY.en;
  const isLarge = prefs.largeText;
  const isLowBw = prefs.lowBandwidth;

  const textBase = isLarge ? 'text-base' : 'text-xs sm:text-sm';
  const headingCls = isLarge ? 'text-xl font-bold' : 'text-base font-bold';
  const cardCls = isLowBw
    ? 'rounded-lg border border-slate-300 bg-white p-3.5'
    : 'rounded-xl border border-slate-200 bg-white p-4 shadow-xs';

  const activeDocId =
    visitMode === 'teleconsultation'
      ? resolvedTeleDocId
      : doctorId || dash.doctors[0]?.doctorId || '';

  const teleSlots = visitMode === 'teleconsultation' ? teleSlotsState : [];
  const activeTeleSlot = slotTime && teleSlots.some((s) => s.time === slotTime && s.available)
    ? slotTime
    : teleSlots.find((s) => s.available)?.time || '';

  const myTeleSessions = (data.tele?.sessions ?? []).filter((s) => s.patientId === dash.activePatient.id);
  const myTeleNotifs = (data.tele?.notifications ?? []).filter((n) => n.recipientPatientId === dash.activePatient.id);

  const handleTogglePref = (patch: Partial<{ language: LanguageCode; largeText: boolean; lowBandwidth: boolean }>) => {
    try {
      const updated = api.patientPortal.updatePreferences(session, patch);
      if (patch.language) setLanguage(patch.language);
      pushToast({ variant: 'info', title: 'Portal preferences updated', message: `Language: ${updated.language.toUpperCase()}` });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Preference update failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleBook = async () => {
    if (!activeDocId) return;
    try {
      if (visitMode === 'teleconsultation') {
        if (!activeTeleSlot) {
          pushToast({ variant: 'error', title: 'No teleconsultation slot available on selected date.' });
          return;
        }
        if (session.sessionToken) {
          const booked = await doctorMeetingLinksClient.bookPatientTeleconsultation({
            patientId: dash.activePatient.id,
            doctorId: activeDocId,
            hospitalId: session.hospitalId,
            scheduledDate: aptDate,
            slotTime: activeTeleSlot,
            chiefComplaint: complaint || 'Video Teleconsultation from Portal',
          });
          setComplaint('');
          await pullServerSnapshot(true);
          void integrationsClient.notifyAppointmentEvent(session, {
            templateKey: 'appointment_confirmation',
            hospitalId: booked.teleconsult.hospitalId,
            branchId: booked.teleconsult.branchId,
            appointmentId: booked.teleconsult.appointmentId,
            teleconsultId: booked.teleconsult.id,
            patientName: dash.activePatient.fullName,
            patientPhone: dash.activePatient.mobile,
            doctorName: booked.teleconsult.doctorName,
            appointmentDate: aptDate,
            slotTime: activeTeleSlot,
            appointmentType: 'teleconsultation',
            notifyDoctor: true,
          });
          pushToast({
            variant: 'success',
            title: `Video Teleconsult Booked (${booked.teleconsult.roomCode})`,
            message: `Complete pre-visit UPI payment (${formatINR(booked.teleconsult.feePaise)}) & consent before joining.`,
          });
          refresh();
          return;
        }
        const tc = api.telemedicine.bookTeleconsultation(session, {
          patientId: dash.activePatient.id,
          doctorId: activeDocId,
          scheduledDate: aptDate,
          slotTime: activeTeleSlot,
          chiefComplaint: complaint || 'Video Teleconsultation from Portal',
        });
        setComplaint('');
        void integrationsClient.notifyAppointmentEvent(session, {
          templateKey: 'appointment_confirmation',
          hospitalId: tc.hospitalId,
          branchId: tc.branchId,
          appointmentId: tc.appointmentId,
          teleconsultId: tc.id,
          patientName: dash.activePatient.fullName,
          patientPhone: dash.activePatient.mobile,
          doctorName: tc.doctorName,
          appointmentDate: aptDate,
          slotTime: activeTeleSlot,
          appointmentType: 'teleconsultation',
          notifyDoctor: true,
        });
        pushToast({
          variant: 'success',
          title: `Video Teleconsult Booked (${tc.roomCode})`,
          message: `Complete pre-visit UPI payment (${formatINR(tc.feePaise)}) & consent before joining.`,
        });
      } else {
        const apt = api.patientPortal.bookAppointment(session, {
          patientId: dash.activePatient.id,
          doctorId: activeDocId,
          appointmentDate: aptDate,
          slotTime,
          chiefComplaint: complaint,
        });
        setComplaint('');
        void integrationsClient.notifyAppointmentEvent(session, {
          templateKey: 'appointment_confirmation',
          hospitalId: apt.hospitalId,
          branchId: apt.branchId,
          appointmentId: apt.id,
          patientName: dash.activePatient.fullName,
          patientPhone: dash.activePatient.mobile,
          doctorName: apt.doctorName,
          appointmentDate: aptDate,
          slotTime,
          appointmentType: 'in_person',
          notifyDoctor: true,
        });
        pushToast({ variant: 'success', title: 'Appointment booked', message: `${aptDate} at ${slotTime}` });
      }
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Booking blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handlePayTeleUpi = (teleconsultId: string) => {
    const tc = (data.tele?.sessions ?? []).find((s) => s.id === teleconsultId);
    const linkedBill = tc?.billId ? dash.bills.find((b) => b.id === tc.billId) : dash.bills.find((b) => b.balanceDuePaise > 0);
    if (linkedBill) {
      setPayBillId(linkedBill.id);
      setPayAmountInr((linkedBill.balanceDuePaise / 100).toFixed(2));
      setPayUtr('');
      setPayProofNote('');
      setTab('bills');
      return;
    }
    setTab('bills');
    pushToast({
      variant: 'info',
      title: 'Pay at Bills & Payments',
      message: tc
        ? `Scan the hospital QR or contact reception to complete your ${formatINR(tc.feePaise)} consultation fee.`
        : 'Open Bills & Payments to pay using your hospital QR code.',
    });
  };

  const handleCancelApt = (aptId: string) => {
    try {
      const cancelled = api.patientPortal.cancelAppointment(session, aptId);
      void integrationsClient.notifyAppointmentEvent(session, {
        templateKey: 'appointment_cancelled',
        hospitalId: cancelled.hospitalId,
        branchId: cancelled.branchId,
        appointmentId: cancelled.id,
        patientName: dash.activePatient.fullName,
        patientPhone: dash.activePatient.mobile,
        doctorName: cancelled.doctorName,
        appointmentDate: cancelled.appointmentDate,
        slotTime: cancelled.slotTime,
        appointmentType: cancelled.appointmentType ?? 'in_person',
        notifyDoctor: true,
      });
      pushToast({ variant: 'info', title: 'Appointment cancelled' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Cancel failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleSubmitQrPayment = async () => {
    if (!payBillId) return;
    const targetBill = dash.bills.find((b) => b.id === payBillId);
    if (!targetBill) return;
    const amtPaise = Math.round((Number(payAmountInr) || 0) * 100);
    if (amtPaise <= 0 || amtPaise > targetBill.balanceDuePaise) {
      pushToast({
        variant: 'error',
        title: 'Invalid payment amount',
        message: `Enter an amount between ₹1 and ${formatINR(targetBill.balanceDuePaise)}.`,
      });
      return;
    }
    const cleanUtr = payUtr.trim();
    if (cleanUtr.length < 6) {
      pushToast({
        variant: 'error',
        title: 'Transaction reference required',
        message: 'Enter the UTR / reference number shown in your UPI or bank app (minimum 6 characters).',
      });
      return;
    }
    setPaySubmitting(true);
    try {
      await paymentQrClient.submitManualPayment({
        hospitalId: targetBill.hospitalId,
        branchId: targetBill.branchId,
        billId: targetBill.id,
        billNumber: targetBill.billNumber,
        patientId: targetBill.patientId,
        patientName: targetBill.patientName,
        patientUhid: targetBill.patientUhid,
        amountPaise: amtPaise,
        paymentMethod: payMethod,
        utrReference: cleanUtr,
        proofNote: payProofNote.trim() || undefined,
      });
      setPayBillId(null);
      setPayUtr('');
      setPayProofNote('');
      pushToast({
        variant: 'success',
        title: 'Payment reference submitted',
        message: 'Status is now Payment Verification Pending. Your receipt will appear after hospital billing staff confirms it.',
      });
      refresh();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Submission failed',
        message: err instanceof Error ? err.message : 'Unable to submit payment reference.',
      });
    } finally {
      setPaySubmitting(false);
    }
  };

  const handleRevokeConsent = () => {
    if (!revokeConsentId) return;
    try {
      api.patientPortal.revokeConsent(session, revokeConsentId, revokeReason);
      setRevokeConsentId(null);
      setRevokeReason('');
      pushToast({ variant: 'warning', title: 'Consent revoked', message: 'Related actions are now blocked.' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Revoke failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleGrantConsent = (type: ConsentType) => {
    try {
      api.patientPortal.grantConsent(session, dash.activePatient.id, type, prefs.language);
      pushToast({ variant: 'success', title: `${type.replace('_', ' ')} consent granted` });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Grant failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleSubmitFeedback = async () => {
    const cleanSubject = fbSubject.trim();
    const cleanComments = fbComments.trim();
    if (!cleanSubject || !cleanComments) {
      pushToast({ variant: 'error', title: 'Feedback error', message: 'Feedback subject and comments are required.' });
      return;
    }
    setFbSubmitting(true);
    try {
      if (session.sessionToken) {
        const res = await patientFeedbackClient.submit(session.sessionToken, {
          patientId: dash.activePatient.id,
          rating,
          subject: cleanSubject,
          comments: cleanComments,
          category: fbCategory,
        });
        api.patientPortal.upsertFeedbackTicketFromServer(res.ticket);
        setFbSubject('');
        setFbComments('');
        pushToast({
          variant: 'success',
          title: 'Feedback submitted',
          message: `Ticket ${res.ticket.ticketNumber} sent to Hospital Grievance Desk.`,
        });
        refresh();
      } else {
        const tkt = api.patientPortal.submitFeedback(session, {
          patientId: dash.activePatient.id,
          rating,
          subject: cleanSubject,
          comments: cleanComments,
          category: fbCategory,
        });
        setFbSubject('');
        setFbComments('');
        pushToast({ variant: 'success', title: 'Feedback submitted', message: `Ticket ${tkt.ticketNumber}` });
        refresh();
      }
    } catch (err) {
      pushToast({ variant: 'error', title: 'Feedback error', message: err instanceof Error ? err.message : 'Unable to submit feedback.' });
    } finally {
      setFbSubmitting(false);
    }
  };

  const handleAcknowledgeFeedback = async (ticketId: string, currentRating?: number) => {
    if (!session.sessionToken) return;
    setFbAckId(ticketId);
    try {
      const res = await patientFeedbackClient.acknowledge(session.sessionToken, ticketId, {
        rating: currentRating ?? 5,
      });
      api.patientPortal.upsertFeedbackTicketFromServer(res.ticket);
      pushToast({
        variant: 'success',
        title: 'Resolution acknowledged',
        message: `Thank you for confirming ticket ${res.ticket.ticketNumber}.`,
      });
      refresh();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Acknowledgement failed',
        message: err instanceof Error ? err.message : 'Unable to acknowledge resolution.',
      });
    } finally {
      setFbAckId(null);
    }
  };

  const navItems: { id: PortalTab; label: string; icon: typeof Smartphone }[] = [
    { id: 'home', label: copy.home, icon: Activity },
    { id: 'appointments', label: copy.appointments, icon: CalendarPlus },
    { id: 'records', label: copy.records, icon: FileCheck2 },
    { id: 'bills', label: copy.bills, icon: CreditCard },
    { id: 'consent', label: copy.consent, icon: HeartHandshake },
  ];

  return (
    <div className={`mx-auto max-w-2xl pb-24 space-y-4 ${textBase}`}>
      {/* Mobile-First PWA Header */}
      <div className="rounded-xl bg-[#020B2D] text-white p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <HospitalBrandMark size="md" dark showName={false} />
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-[#12D9FF] truncate">
                {dash.hospitalName} · {dash.branchName}
              </div>
              <h1 className="text-lg font-bold tracking-tight">{copy.title}</h1>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(['en', 'hi', 'gu'] as LanguageCode[]).map((lng) => (
              <button
                key={lng}
                type="button"
                onClick={() => handleTogglePref({ language: lng })}
                className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
                  prefs.language === lng
                    ? 'bg-[#12D9FF] text-[#020B2D]'
                    : 'bg-white/10 text-white hover:bg-white/20'
                }`}
              >
                {lng.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        {/* Accessibility & Bandwidth Mode Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleTogglePref({ largeText: !isLarge })}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                isLarge ? 'bg-[#12D9FF] text-[#020B2D]' : 'bg-white/10 text-slate-200'
              }`}
            >
              <Type className="h-3.5 w-3.5" />
              {copy.largeText}: {isLarge ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={() => handleTogglePref({ lowBandwidth: !isLowBw })}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                isLowBw ? 'bg-amber-400 text-[#020B2D]' : 'bg-white/10 text-slate-200'
              }`}
            >
              <WifiOff className="h-3.5 w-3.5" />
              {copy.lowBandwidth}: {isLowBw ? 'ON' : 'OFF'}
            </button>
          </div>
          {!isLowBw && (
            <div className="w-40">
              <PWAInstallButton />
            </div>
          )}
        </div>

        {/* Family Profile Switcher */}
        <div className="pt-2 border-t border-white/10">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-300 mb-1.5">
            <Users className="h-3.5 w-3.5" /> Family Profiles ({dash.familyProfiles.length})
          </div>
          <div className="flex flex-wrap gap-2">
            {dash.familyProfiles.map((member) => {
              const active = member.id === dash.activePatient.id;
              return (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => handleSwitchFamilyProfile(member.id)}
                  className={`rounded-lg px-3 py-1.5 text-left text-xs font-semibold cursor-pointer transition-colors ${
                    active ? 'bg-white text-[#020B2D]' : 'bg-white/10 text-slate-200 hover:bg-white/20'
                  }`}
                >
                  <div>{member.fullName}</div>
                  <div className={`text-[10px] ${active ? 'text-slate-600' : 'text-slate-300'}`}>
                    {member.uhid} · {member.ageYears}y {member.ageYears < 18 ? '(Minor · Guardian)' : '(Self)'}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Minor Guardian Consent Guard Banner */}
      {dash.guardianConsentBlocked && (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-900 space-y-2">
          <div className="flex items-center gap-2 font-bold">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            Guardian Consent Required / Revoked for {dash.activePatient.fullName}
          </div>
          <p className="text-xs">
            Clinical records and appointment booking for minors require active guardian treatment/data-sharing consent.
          </p>
          <Button
            variant="primary"
            size="sm"
            onClick={() => handleGrantConsent('treatment')}
          >
            Re-Grant Guardian Treatment Consent
          </Button>
        </div>
      )}

      {/* Desktop/Tablet Inline Tabs */}
      <div className="flex flex-wrap gap-1.5 rounded-lg bg-slate-200/80 p-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex-1 min-w-[110px] inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-2 font-semibold cursor-pointer ${
                active ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-700'
              }`}
            >
              {!isLowBw && <Icon className="h-3.5 w-3.5 shrink-0" />}
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: HOME & QUEUE */}
      {tab === 'home' && (
        <div className="space-y-4">
          <div className={cardCls}>
            <div className="flex items-center justify-between gap-2 mb-2">
              <h2 className={headingCls}>{copy.queueHeading}</h2>
              <StatusChip tone={dash.queueStatus ? 'green' : 'neutral'} label={dash.queueStatus ? dash.queueStatus.status : 'No Token'} />
            </div>
            {dash.queueStatus ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                  <div className="text-[11px] text-slate-500">Token</div>
                  <div className="text-xl font-bold tabular-nums text-[#020B2D]">#{dash.queueStatus.tokenNumber}</div>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                  <div className="text-[11px] text-slate-500">Patients Ahead</div>
                  <div className="text-xl font-bold tabular-nums text-[#020B2D]">{dash.queueStatus.peopleAhead}</div>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                  <div className="text-[11px] text-slate-500">Est. Wait</div>
                  <div className="text-xl font-bold tabular-nums text-[#020B2D]">~{dash.queueStatus.estimatedWaitMinutes}m</div>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                  <div className="text-[11px] text-slate-500">Consultant</div>
                  <div className="font-bold text-[#020B2D] truncate">{dash.queueStatus.doctorName}</div>
                  <div className="text-[11px] text-slate-500 truncate">{dash.queueStatus.departmentName}</div>
                </div>
              </div>
            ) : (
              <p className="text-slate-600">{copy.noQueue}</p>
            )}
            <div className="mt-3 pt-2 border-t border-slate-100 flex justify-end">
              <Button variant="outline" size="sm" onClick={() => navigate('/waiting-room')}>
                Open Digital Waiting Room
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className={cardCls}>
              <div className="text-slate-500">Released Reports</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
                {dash.releasedLabReports.length + dash.releasedRadReports.length}
              </div>
              <Button variant="outline" size="sm" className="mt-2 w-full" onClick={() => setTab('records')}>
                View Reports &amp; Rx
              </Button>
            </div>
            <div className={cardCls}>
              <div className="text-slate-500">Outstanding Dues</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
                {formatINR(dash.bills.reduce((s, b) => s + b.balanceDuePaise, 0))}
              </div>
              <Button variant="primary" size="sm" className="mt-2 w-full" onClick={() => setTab('bills')}>
                Pay via Hospital QR
              </Button>
            </div>
          </div>

          <div className={cardCls}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <h3 className="font-bold text-[#020B2D]">Active Patient Summary</h3>
              <Button
                variant="outline"
                size="sm"
                leftIcon={<QrCode className="h-3.5 w-3.5" />}
                onClick={() => setSmartIdOpen(true)}
              >
                My Smart ID
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2 text-slate-700">
              <div>Name: <strong>{dash.activePatient.fullName}</strong></div>
              <div>UHID: <strong className="font-mono">{dash.activePatient.uhid}</strong></div>
              <div>Mobile: <strong className="font-mono">{dash.activePatient.mobile}</strong></div>
              <div>Blood Group: <strong>{dash.activePatient.bloodGroup}</strong></div>
              {dash.activePatient.guardianName && (
                <div className="col-span-2">Guardian: <strong>{dash.activePatient.guardianName}</strong></div>
              )}
            </div>
          </div>

          <PatientAfterCareCard
            appointments={dash.appointments}
            signedPrescriptions={dash.signedPrescriptions}
            signedDischargeSummaries={dash.signedDischargeSummaries}
            releasedLabCount={dash.releasedLabReports.length}
            releasedRadCount={dash.releasedRadReports.length}
            onBookNextVisit={() => setTab('appointments')}
            onOpenVideo={() => setTab('appointments')}
            onOpenRecords={() => setTab('records')}
            onOpenFeedback={() => setTab('consent')}
            cardClassName={`${cardCls} space-y-3`}
          />

          <div className={cardCls}>
            <div className="flex items-start gap-2.5">
              <HelpCircle className="h-4 w-4 text-[#020B2D] shrink-0 mt-0.5" />
              <div className="space-y-1 text-xs">
                <div className="font-bold text-[#020B2D]">Hospital Contact &amp; Help</div>
                <p className="text-slate-600">
                  For appointment changes, billing verification, or urgent care assistance, please contact <strong>{dash.hospitalName}</strong> ({dash.branchName}).
                </p>
                {hospitalQr?.contactPhone && (
                  <div className="inline-flex items-center gap-1.5 font-mono font-semibold text-[#020B2D] pt-0.5">
                    <Phone className="h-3.5 w-3.5" />
                    <a href={`tel:${hospitalQr.contactPhone}`} className="hover:underline">
                      {hospitalQr.contactPhone}
                    </a>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: APPOINTMENTS & TELECONSULTATION */}
      {tab === 'appointments' && (
        <div className="space-y-4">
          {myTeleNotifs.length > 0 && (
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-3.5 space-y-1.5">
              <div className="text-xs font-bold text-[#020B2D]">Video Consultation Alerts</div>
              {myTeleNotifs.slice(0, 3).map((n) => (
                <div key={n.id} className="text-xs text-blue-950 flex items-center justify-between gap-2">
                  <span>
                    <strong>{n.title}:</strong> {n.message}
                  </span>
                  <StatusChip tone={n.kind === 'doctor_ready' ? 'green' : 'blue'} label={n.kind.replace('_', ' ')} />
                </div>
              ))}
            </div>
          )}

          {/* Video Teleconsultation Sessions */}
          <div className={`${cardCls} space-y-2.5`}>
            <div className="flex items-center justify-between">
              <h2 className={headingCls}>Video Teleconsultations ({myTeleSessions.length})</h2>
              <StatusChip tone="blue" label="Consent-Protected Video Room" />
            </div>
            {myTeleSessions.length === 0 ? (
              <p className="text-slate-500">No video teleconsultations booked yet.</p>
            ) : (
              <div className="space-y-2.5">
                {myTeleSessions.map((tc) => {
                  const isGoogleMeet =
                    tc.videoProvider === 'google_meet_manual' || tc.videoProvider === 'google_meet';
                  const directGoogleMeetUrl =
                    normalizeGoogleMeetHref(tc.meetingUrl) || normalizeGoogleMeetHref(tc.consultJoinUrl);
                  const providerLabel = isGoogleMeet || directGoogleMeetUrl
                    ? 'Google Meet'
                    : tc.videoProvider === 'jitsi'
                      ? 'Jitsi Meet'
                      : tc.videoProvider === 'manual'
                        ? 'Verified Link'
                        : 'Pending Setup';
                  const isReady = isGoogleMeet
                    ? Boolean(directGoogleMeetUrl)
                    : Boolean(tc.meetingUrl && tc.meetingProviderStatus === 'created');
                  const missingGoogleConfig = isGoogleMeet && !directGoogleMeetUrl;
                  return (
                    <div key={tc.id} className="rounded-lg border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="font-bold text-[#020B2D]">
                          {tc.scheduledDate} · {tc.slotTime} — {tc.doctorName} ({tc.roomCode})
                        </div>
                        <div className="text-xs text-slate-600">
                          Appt ID: {tc.appointmentId} · {tc.departmentName} · Video Provider: {providerLabel} · Fee {formatINR(tc.feePaise)} ({tc.paymentStatus.toUpperCase()}) · {tc.chiefComplaint}
                        </div>
                        {(tc.status === 'booked' || tc.status === 'patient_waiting' || tc.status === 'in_consultation') && (
                          <div className="text-[11px] text-amber-800 mt-0.5">
                            {directGoogleMeetUrl
                              ? 'Click Join Google Meet to open your doctor’s Google Meet consultation directly.'
                              : missingGoogleConfig
                                ? tc.meetingProviderError || 'Google Meet link is not configured or needs repair for this doctor. Please contact hospital reception.'
                                : tc.meetingRoomStatus === 'room_pending'
                                  ? 'Online room setup is pending. Please contact reception for assistance.'
                                  : 'Waiting for doctor to prepare the video consultation room.'}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusChip
                          tone={
                            tc.status === 'completed'
                              ? 'green'
                              : tc.status === 'cancelled'
                                ? 'red'
                                : isReady
                                  ? 'green'
                                  : 'amber'
                          }
                          label={
                            tc.status === 'completed' || tc.status === 'cancelled'
                              ? tc.status
                              : directGoogleMeetUrl
                                ? 'Google Meet Ready'
                                : missingGoogleConfig || tc.meetingRoomStatus === 'room_pending'
                                  ? 'Room Pending'
                                  : 'Pending Setup'
                          }
                        />
                        {tc.paymentStatus === 'pending' && tc.status !== 'cancelled' && (
                          <Button variant="outline" size="sm" leftIcon={<QrCode className="h-3.5 w-3.5" />} onClick={() => handlePayTeleUpi(tc.id)}>
                            Pay {formatINR(tc.feePaise)} via QR
                          </Button>
                        )}
                        {(tc.status === 'booked' || tc.status === 'patient_waiting' || tc.status === 'in_consultation') && (
                          directGoogleMeetUrl ? (
                            <>
                              <a
                                href={directGoogleMeetUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white transition-colors"
                              >
                                <Video className="h-3.5 w-3.5" />
                                Join Google Meet
                                <ExternalLink className="h-3 w-3" />
                              </a>
                              <Button
                                variant="outline"
                                size="sm"
                                leftIcon={<Copy className="h-3.5 w-3.5" />}
                                onClick={() => {
                                  void navigator.clipboard?.writeText(directGoogleMeetUrl);
                                  pushToast({ variant: 'success', title: 'Google Meet link copied' });
                                }}
                              >
                                Copy Google Meet Link
                              </Button>
                            </>
                          ) : missingGoogleConfig ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                void pullServerSnapshot(false).then(() => refresh());
                              }}
                            >
                              Retry Link Check
                            </Button>
                          ) : (
                            <Button
                              variant="primary"
                              size="sm"
                              leftIcon={<Video className="h-3.5 w-3.5" />}
                              onClick={() => setActiveTeleRoomId(tc.id)}
                            >
                              {tc.preConsultConsent ? 'Join Video Room' : 'Consent & Join'}
                            </Button>
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className={`${cardCls} space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className={headingCls}>Book Appointment ({dash.activePatient.fullName})</h2>
              <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setVisitMode('opd');
                    setDoctorId('');
                  }}
                  className={`px-2.5 py-1 rounded-md cursor-pointer ${visitMode === 'opd' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'}`}
                >
                  In-Person OPD
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVisitMode('teleconsultation');
                    setDoctorId('');
                  }}
                  className={`px-2.5 py-1 rounded-md cursor-pointer ${visitMode === 'teleconsultation' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'}`}
                >
                  Video Teleconsultation
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {visitMode === 'teleconsultation' && (
                <Select
                  label="Department (Optional)"
                  value={teleDept}
                  onChange={(e) => {
                    setTeleDept(e.target.value);
                    setDoctorId('');
                    setSlotTime('');
                  }}
                  options={[
                    { value: '', label: 'All Departments' },
                    ...teleDepartments.map((d) => ({ value: d, label: d })),
                  ]}
                />
              )}
              <Select
                label="Consultant Doctor"
                value={activeDocId}
                disabled={visitMode === 'teleconsultation' && teleDoctorsLoading}
                onChange={(e) => {
                  setDoctorId(e.target.value);
                  if (visitMode === 'teleconsultation') setSlotTime('');
                }}
                options={
                  visitMode === 'teleconsultation'
                    ? teleDoctorsLoading
                      ? [{ value: '', label: 'Loading available doctors…' }]
                      : teleDoctorsError
                        ? [{ value: '', label: 'Unable to load availability. Please try again.' }]
                        : teleDoctors.length > 0
                          ? teleDoctors.map((d) => ({
                              value: d.doctorId,
                              label: `${d.doctorName} — ${d.departmentName} — ${d.branchName} — ${formatINR(d.feePaise)}`,
                            }))
                          : [{ value: '', label: 'No teleconsult doctors are currently available at this hospital.' }]
                    : dash.doctors.map((d) => ({
                        value: d.doctorId,
                        label: `${d.doctorName} (${d.departmentName})`,
                      }))
                }
              />
              <Input
                label="Preferred Date"
                type="date"
                value={aptDate}
                onChange={(e) => {
                  setAptDate(e.target.value);
                  if (visitMode === 'teleconsultation') setSlotTime('');
                }}
              />
              <Select
                label={visitMode === 'teleconsultation' ? 'Teleconsult Slot' : 'Time Slot'}
                value={visitMode === 'teleconsultation' ? activeTeleSlot : slotTime}
                disabled={visitMode === 'teleconsultation' && teleSlotsLoading}
                onChange={(e) => setSlotTime(e.target.value)}
                options={
                  visitMode === 'teleconsultation'
                    ? teleSlotsLoading
                      ? [{ value: '', label: 'Loading available slots…' }]
                      : teleSlotsError
                        ? [{ value: '', label: 'Unable to load availability. Please try again.' }]
                        : teleSlots.filter((s) => s.available).length > 0
                          ? teleSlots
                              .filter((s) => s.available)
                              .map((s) => ({ value: s.time, label: `${s.time} (${s.sessionLabel})` }))
                          : [{ value: '', label: 'No available slots for this doctor on the selected date.' }]
                    : ['09:30', '10:00', '10:30', '11:00', '11:30', '16:00', '16:30', '17:00'].map((s) => ({
                        value: s,
                        label: s,
                      }))
                }
              />
              <Input
                label="Reason / Chief Complaint"
                placeholder="e.g. Follow-up BP check"
                value={complaint}
                onChange={(e) => setComplaint(e.target.value)}
              />
            </div>
            {visitMode === 'teleconsultation' && teleDoctorsError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
                Unable to load availability. Please try again.
              </div>
            )}
            <Button
              variant="primary"
              leftIcon={<CalendarPlus className="h-4 w-4" />}
              disabled={visitMode === 'teleconsultation' && (!activeDocId || !activeTeleSlot)}
              onClick={handleBook}
            >
              {visitMode === 'teleconsultation' ? 'Confirm Video Teleconsultation Booking' : 'Confirm Appointment Booking'}
            </Button>
          </div>

          <div className={`${cardCls} space-y-2.5`}>
            <h3 className={headingCls}>Your Appointments ({dash.appointments.length})</h3>
            {dash.appointments.length === 0 ? (
              <p className="text-slate-500">No appointments booked yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {dash.appointments.map((apt) => (
                  <li key={apt.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-[#020B2D]">
                        {apt.appointmentDate} · {apt.slotTime} — {apt.doctorName}
                      </div>
                      <div className="text-slate-600">{apt.departmentName} · {apt.chiefComplaint ?? 'OPD Visit'}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusChip
                        tone={apt.status === 'cancelled' ? 'red' : apt.status === 'completed' ? 'green' : 'amber'}
                        label={apt.status}
                      />
                      {(apt.status === 'booked' || apt.status === 'arrived') && (
                        <Button variant="outline" size="sm" onClick={() => handleCancelApt(apt.id)}>
                          Cancel
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: RELEASED REPORTS & SIGNED RX ONLY */}
      {tab === 'records' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>{copy.releasedNotice}</span>
            </div>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Printer className="h-3.5 w-3.5" />}
              onClick={() => window.print()}
            >
              Print / Save PDF
            </Button>
          </div>

          <div className="flex flex-wrap gap-1.5 bg-slate-100 rounded-lg p-1 text-xs font-semibold">
            {(
              [
                ['all', 'All Records'],
                ['lab', `Lab (${dash.releasedLabReports.length})`],
                ['imaging', `Imaging (${dash.releasedRadReports.length})`],
                ['rx', `Prescriptions (${dash.signedPrescriptions.length})`],
                ['discharge', `Discharge (${dash.signedDischargeSummaries.length})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setRecordFilter(id)}
                className={`px-3 py-1.5 rounded-md cursor-pointer transition-colors ${
                  recordFilter === id ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600 hover:text-[#020B2D]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {(recordFilter === 'all' || recordFilter === 'lab') && (
          <div className={`${cardCls} space-y-2.5`}>
            <h2 className={headingCls}>Released Lab Reports ({dash.releasedLabReports.length})</h2>
            {dash.releasedLabReports.length === 0 ? (
              <p className="text-slate-500">No released lab reports available.</p>
            ) : (
              <div className="space-y-2.5">
                {dash.releasedLabReports.map((rep) => (
                  <div key={rep.id} className="rounded-lg border border-slate-200 p-3 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-[#020B2D]">{rep.testName}</span>
                          {rep.isOutsourced && (
                            <StatusChip tone="amber" label={rep.outsourcedLabName ? `Outsourced · ${rep.outsourcedLabName}` : 'Outsourced'} />
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-600 mt-0.5">
                          Report ID: {rep.reportNumber} · Lab ID: {rep.accessionNumber} · v{rep.versionNumber}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Validated by {rep.validatedByName} · Released {formatISTDateTime(rep.releasedAt)}
                        </div>
                      </div>
                      <StatusChip tone="green" label="Released" />
                    </div>
                    <ul className="text-xs space-y-0.5 pt-1.5 border-t border-slate-100">
                      {rep.resultValues.map((p) => (
                        <li key={p.code} className="flex justify-between gap-2">
                          <span>{p.name}</span>
                          <span className="font-mono font-semibold">
                            {p.valueText} {p.unit} ({p.flag.replace('_', ' ')})
                          </span>
                        </li>
                      ))}
                    </ul>
                    <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-slate-100 no-print">
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<Eye className="h-3.5 w-3.5" />}
                        onClick={() => handlePortalLabAction(rep.id, 'view')}
                      >
                        View PDF
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<Download className="h-3.5 w-3.5" />}
                        onClick={() => handlePortalLabAction(rep.id, 'download')}
                      >
                        Download PDF
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        leftIcon={<Printer className="h-3.5 w-3.5" />}
                        onClick={() => handlePortalLabAction(rep.id, 'print')}
                      >
                        Print PDF
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          )}

          {(recordFilter === 'all' || recordFilter === 'imaging') && (
          <div className={`${cardCls} space-y-2.5`}>
            <h2 className={headingCls}>Final Radiology Reports ({dash.releasedRadReports.length})</h2>
            {dash.releasedRadReports.length === 0 ? (
              <p className="text-slate-500">No final radiology reports available.</p>
            ) : (
              dash.releasedRadReports.map((rad) => {
                const fin = rad.reportVersions[rad.reportVersions.length - 1];
                return (
                  <div key={rad.id} className="rounded-lg border border-slate-200 p-3">
                    <div className="flex justify-between">
                      <strong className="text-[#020B2D]">{rad.studyName} ({rad.modality})</strong>
                      <StatusChip tone="green" label="FINAL" />
                    </div>
                    {fin && <p className="mt-1 text-slate-700">Impression: {fin.impression}</p>}
                  </div>
                );
              })
            )}
          </div>
          )}

          {(recordFilter === 'all' || recordFilter === 'rx') && (
          <div className={`${cardCls} space-y-2.5`}>
            <h2 className={headingCls}>Signed Prescriptions ({dash.signedPrescriptions.length})</h2>
            {dash.signedPrescriptions.length === 0 ? (
              <p className="text-slate-500">No signed prescriptions available.</p>
            ) : (
              dash.signedPrescriptions.map((rx) => (
                <div key={rx.id} className="rounded-lg border border-slate-200 p-3 space-y-1">
                  <div className="flex justify-between items-center">
                    <strong className="font-mono text-[#020B2D] flex items-center gap-1.5">
                      {!isLowBw && <Pill className="h-3.5 w-3.5" />} {rx.rxNumber}
                    </strong>
                    <StatusChip tone="green" label="SIGNED" />
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Prescribed by {rx.doctorName} · Signed {rx.signedAt ? formatISTDateTime(rx.signedAt) : ''}
                  </div>
                  <ul className="list-disc pl-4 text-slate-700 pt-1">
                    {rx.items.map((item) => (
                      <li key={item.id}>
                        {item.genericName} {item.dose} — {item.frequency} × {item.durationDays}d
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </div>
          )}

          {(recordFilter === 'all' || recordFilter === 'discharge') && (
          <div className={`${cardCls} space-y-2`}>
            <h2 className={headingCls}>Signed Discharge Summaries ({dash.signedDischargeSummaries.length})</h2>
            {dash.signedDischargeSummaries.length === 0 ? (
              <p className="text-slate-500">No signed discharge summaries on file.</p>
            ) : (
              dash.signedDischargeSummaries.map((ds) => (
                <div key={ds.id} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex justify-between">
                    <strong className="text-[#020B2D]">IPD {ds.ipdNumber} · {ds.diagnosisSummary}</strong>
                    <StatusChip tone="green" label="SIGNED" />
                  </div>
                  <p className="mt-1 text-slate-700">{ds.advice}</p>
                </div>
              ))
            )}
          </div>
          )}
        </div>
      )}

      {/* TAB 4: BILLS & HOSPITAL QR PAYMENTS */}
      {tab === 'bills' && (
        <div className="space-y-4">
          <div className={`${cardCls} space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className={headingCls}>Hospital Bills &amp; Payments ({dash.bills.length})</h2>
              <Button variant="outline" size="sm" leftIcon={<Printer className="h-3.5 w-3.5" />} onClick={() => window.print()}>
                Print / Download
              </Button>
            </div>
            {dash.bills.length === 0 ? (
              <p className="text-slate-500">No bills found for {dash.activePatient.fullName}.</p>
            ) : (
              <div className="space-y-3">
                {dash.bills.map((bill) => {
                  const billSubs = mySubmissions.filter((s) => s.billId === bill.id);
                  const hasPending = billSubs.some((s) => s.status === 'pending_verification');
                  const statusLabel =
                    bill.balanceDuePaise === 0
                      ? 'Paid'
                      : hasPending
                        ? 'Verification Pending'
                        : bill.paidPaise > 0
                          ? 'Partially Paid'
                          : bill.status === 'cancelled_by_credit_note'
                            ? 'Cancelled'
                            : 'Unpaid';
                  const statusTone =
                    bill.balanceDuePaise === 0
                      ? 'green'
                      : hasPending
                        ? 'blue'
                        : bill.status === 'cancelled_by_credit_note'
                          ? 'red'
                          : 'amber';
                  return (
                    <div key={bill.id} className="rounded-lg border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="font-mono font-bold text-[#020B2D]">{bill.billNumber}</div>
                        <div className="text-slate-600 tabular-nums">
                          Total: {formatINR(bill.netPayablePaise)} · Paid: {formatINR(bill.paidPaise)} ·{' '}
                          <strong className={bill.balanceDuePaise > 0 ? 'text-red-700' : 'text-emerald-700'}>
                            Due: {formatINR(bill.balanceDuePaise)}
                          </strong>
                        </div>
                        {billSubs.length > 0 && (
                          <div className="mt-1 text-[11px] text-slate-600 space-y-0.5">
                            {billSubs.slice(0, 2).map((sub) => (
                              <div key={sub.id}>
                                Ref <span className="font-mono font-semibold">{sub.utrReference}</span> ({formatINR(sub.amountPaise)}) —{' '}
                                <span className={sub.status === 'verified' ? 'text-emerald-700 font-semibold' : sub.status === 'rejected' ? 'text-red-700 font-semibold' : 'text-blue-700 font-semibold'}>
                                  {sub.status === 'pending_verification'
                                    ? 'Pending billing verification'
                                    : sub.status === 'verified'
                                      ? `Verified${sub.receiptNumber ? ` · Receipt ${sub.receiptNumber}` : ''}`
                                      : `Rejected${sub.reviewNote ? ` (${sub.reviewNote})` : ''}`}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusChip tone={statusTone} label={statusLabel} />
                        {bill.balanceDuePaise > 0 && bill.status !== 'cancelled_by_credit_note' && (
                          <Button
                            variant="primary"
                            size="sm"
                            leftIcon={<QrCode className="h-3.5 w-3.5" />}
                            onClick={() => {
                              setPayBillId(bill.id);
                              setPayAmountInr((bill.balanceDuePaise / 100).toFixed(2));
                              setPayUtr('');
                              setPayProofNote('');
                            }}
                          >
                            Pay via Hospital QR
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className={`${cardCls} space-y-2`}>
            <h3 className={headingCls}>Verified Receipts ({dash.payments.length})</h3>
            {dash.payments.length === 0 ? (
              <p className="text-slate-500">Receipts appear here once hospital billing confirms your payment.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {dash.payments.map((p) => (
                  <li key={p.id} className="py-2 flex justify-between items-center">
                    <div>
                      <div className="font-mono font-bold text-[#020B2D]">{p.receiptNumber}</div>
                      <div className="text-[11px] text-slate-500">
                        {p.collectedByName} · {formatISTDateTime(p.collectedAt)}
                      </div>
                    </div>
                    <strong className="tabular-nums text-emerald-700">{formatINR(p.totalAmountPaise)}</strong>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: CONSENT CENTRE & FEEDBACK */}
      {tab === 'consent' && (
        <div className="space-y-4">
          <div className={`${cardCls} space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className={headingCls}>Consent Centre ({dash.consents.length})</h2>
              <div className="flex flex-wrap gap-1.5">
                {(['treatment', 'data_sharing', 'communication'] as ConsentType[]).map((ct) => (
                  <Button key={ct} variant="outline" size="sm" onClick={() => handleGrantConsent(ct)}>
                    + Grant {ct.replace('_', ' ')}
                  </Button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              {dash.consents.map((con) => (
                <div key={con.id} className="rounded-lg border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-[#020B2D] uppercase">
                      {con.consentType.replace('_', ' ')} · <span className="font-mono">{con.consentVersion}</span> ({con.language.toUpperCase()})
                    </div>
                    <div className="text-[11px] text-slate-600">
                      Granted: {formatISTDateTime(con.grantedAt)}
                      {con.revokedAt ? ` · Revoked: ${formatISTDateTime(con.revokedAt)} (${con.revokedReason})` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusChip tone={con.status === 'active' ? 'green' : 'red'} label={con.status} />
                    {con.status === 'active' && (
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<XCircle className="h-3.5 w-3.5 text-red-600" />}
                        onClick={() => setRevokeConsentId(con.id)}
                      >
                        Revoke
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className={`${cardCls} space-y-3`}>
            <h2 className={headingCls}>DPDP Standalone Notices &amp; Data Rights ({prefs.language.toUpperCase()})</h2>
            <p className="text-xs text-slate-600">
              {DPDP_STANDALONE_NOTICES[0].purposeSummary[prefs.language]}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              {DPDP_STANDALONE_NOTICES.slice(0, 2).map((n) => (
                <div key={n.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                  <div className="font-bold text-[#020B2D]">{n.title[prefs.language]}</div>
                  <div className="text-[11px] text-slate-600">{n.rightsSummary[prefs.language]}</div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-100">
              <Select
                label="DPDP Right Request"
                value={dpdpReqType}
                onChange={(e) => setDpdpReqType(e.target.value as DpdpRequestType)}
                options={[
                  { value: 'access', label: 'Request Data Access' },
                  { value: 'erasure', label: 'Request Data Erasure' },
                ]}
              />
              <div className="sm:col-span-2 flex items-end gap-2">
                <div className="flex-1">
                  <Input
                    label="Request Details"
                    value={dpdpReqDetails}
                    onChange={(e) => setDpdpReqDetails(e.target.value)}
                    placeholder="Reason or specific records requested..."
                  />
                </div>
                <Button
                  size="sm"
                  onClick={() => {
                    if (!session || !dash.activePatient) return;
                    try {
                      api.compliance.submitDpdpRequest(session, {
                        patientId: dash.activePatient.id,
                        requestType: dpdpReqType,
                        details: dpdpReqDetails || 'Submitted from Patient Portal',
                        guardianName: dash.activePatient.guardianName,
                        guardianConfirmed: dash.activePatient.ageYears >= 18 || Boolean(dash.activePatient.guardianName),
                      });
                      setDpdpReqDetails('');
                      pushToast({ variant: 'success', title: 'DPDP Request Submitted' });
                    } catch (err) {
                      pushToast({ variant: 'error', title: 'Request Error', message: err instanceof Error ? err.message : '' });
                    }
                  }}
                >
                  Submit
                </Button>
              </div>
            </div>
          </div>

          <div className={`${cardCls} space-y-3`}>
            <h2 className={headingCls}>Share Care Experience &amp; Feedback</h2>
            <div className="flex items-center gap-1.5">
              <span className="mr-2 font-medium text-slate-700">Rating:</span>
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  onClick={() => setRating(star)}
                  className="p-1 cursor-pointer"
                  aria-label={`Rate ${star} stars`}
                >
                  <Star
                    className={`h-5 w-5 ${star <= rating ? 'fill-amber-400 text-amber-500' : 'text-slate-300'}`}
                  />
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Select
                label="Category"
                value={fbCategory}
                onChange={(e) => setFbCategory(e.target.value as typeof fbCategory)}
                options={['Clinical Care', 'Waiting Time', 'Billing', 'Housekeeping', 'Staff Behaviour', 'Other'].map((c) => ({
                  value: c,
                  label: c,
                }))}
              />
              <Input
                label="Subject"
                placeholder="e.g. Prompt lab sample collection"
                value={fbSubject}
                onChange={(e) => setFbSubject(e.target.value)}
              />
            </div>
            <Textarea
              label="Comments"
              rows={2}
              value={fbComments}
              onChange={(e) => setFbComments(e.target.value)}
              placeholder="Share feedback for hospital quality team..."
            />
            <Button
              variant="primary"
              isLoading={fbSubmitting}
              leftIcon={<MessageSquarePlus className="h-4 w-4" />}
              onClick={() => void handleSubmitFeedback()}
            >
              Submit Feedback
            </Button>

            {dash.feedbackTickets.length > 0 && (
              <div className="pt-2 border-t border-slate-100 space-y-2">
                <div className="font-bold text-[#020B2D]">Submitted Feedback ({dash.feedbackTickets.length})</div>
                {dash.feedbackTickets.map((tkt) => (
                  <div key={tkt.id} className="text-xs border border-slate-200 rounded-lg p-2.5 space-y-1.5 bg-slate-50/50">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <strong className="font-mono text-[#020B2D]">{tkt.ticketNumber}</strong> · {tkt.subject}{' '}
                        <span className="text-amber-600 font-semibold">({tkt.patientRating ?? 0}/5 ★)</span>
                      </span>
                      <StatusChip
                        tone={
                          tkt.status === 'resolved' || tkt.status === 'acknowledged'
                            ? 'green'
                            : tkt.status === 'escalated'
                              ? 'red'
                              : 'amber'
                        }
                        label={tkt.status}
                      />
                    </div>
                    <div className="text-[11px] text-slate-600">
                      {tkt.category} · Submitted {formatISTDateTime(tkt.createdAt)}
                    </div>
                    <div className="text-[11px] text-slate-700 whitespace-pre-wrap">
                      {tkt.description || tkt.patientFeedbackComment}
                    </div>
                    {tkt.escalationReason && tkt.status === 'escalated' && (
                      <div className="rounded bg-red-50 border border-red-200 px-2 py-1 text-[11px] text-red-700">
                        {tkt.escalationReason}
                      </div>
                    )}
                    {tkt.resolutionNote && (
                      <div className="rounded bg-emerald-50 border border-emerald-200 px-2 py-1.5 text-[11px] text-emerald-900 space-y-0.5">
                        <div className="font-semibold">
                          Resolution Note{tkt.resolvedByName ? ` — ${tkt.resolvedByName}` : ''}
                        </div>
                        <div className="whitespace-pre-wrap">{tkt.resolutionNote}</div>
                        {tkt.resolvedAt && (
                          <div className="text-[10px] text-emerald-700">
                            Updated {formatISTDateTime(tkt.resolvedAt)}
                          </div>
                        )}
                      </div>
                    )}
                    {session.sessionToken && tkt.status === 'resolved' && !tkt.patientAcknowledged && (
                      <div className="pt-1 flex justify-end">
                        <Button
                          size="sm"
                          variant="outline"
                          isLoading={fbAckId === tkt.id}
                          onClick={() => void handleAcknowledgeFeedback(tkt.id, tkt.patientRating)}
                        >
                          Acknowledge Resolution
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Mobile Sticky Bottom Bar */}
      <nav
        aria-label="Mobile portal quick tabs"
        className="sm:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white flex justify-around py-1.5 px-1"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex flex-col items-center gap-0.5 px-2 py-1 rounded text-[10px] font-semibold cursor-pointer ${
                active ? 'text-[#020B2D]' : 'text-slate-500'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label.split(' ')[0]}</span>
            </button>
          );
        })}
      </nav>

      {/* Hospital-Specific QR Payment Modal (Zero Demo Placeholders) */}
      {(() => {
        const activeBill = payBillId ? dash.bills.find((b) => b.id === payBillId) : null;
        return (
          <Modal
            open={Boolean(activeBill)}
            onClose={() => !paySubmitting && setPayBillId(null)}
            title="Pay Hospital Bill"
            subtitle={activeBill ? `${dash.hospitalName} · Invoice ${activeBill.billNumber}` : undefined}
            maxWidthClass="max-w-lg"
            footer={
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" onClick={() => setPayBillId(null)} disabled={paySubmitting}>
                  Close
                </Button>
                {hospitalQr?.qrEnabled && (
                  <Button
                    variant="primary"
                    isLoading={paySubmitting}
                    leftIcon={<CheckCircle2 className="h-4 w-4" />}
                    onClick={() => void handleSubmitQrPayment()}
                  >
                    I Have Paid / Submit Reference
                  </Button>
                )}
              </div>
            }
          >
            {activeBill && (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 tabular-nums">
                  <div>
                    <div className="text-slate-500">Bill Total</div>
                    <div className="font-bold text-[#020B2D]">{formatINR(activeBill.netPayablePaise)}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Already Paid</div>
                    <div className="font-bold text-emerald-700">{formatINR(activeBill.paidPaise)}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Balance Due</div>
                    <div className="font-bold text-red-700">{formatINR(activeBill.balanceDuePaise)}</div>
                  </div>
                </div>

                {qrLoading ? (
                  <div className="py-6 text-center text-slate-500">Loading hospital payment QR...</div>
                ) : hospitalQr?.qrEnabled && hospitalQr.qrImageDataUrl ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-4 text-center space-y-2.5">
                    <div className="font-bold text-[#020B2D]">{hospitalQr.displayName}</div>
                    <img
                      src={hospitalQr.qrImageDataUrl}
                      alt={`Payment QR for ${hospitalQr.displayName}`}
                      referrerPolicy="no-referrer"
                      className="h-52 w-52 object-contain mx-auto border border-slate-200 rounded-lg p-1.5"
                    />
                    {hospitalQr.upiId && (
                      <div className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs font-semibold text-[#020B2D]">
                        <span>UPI: {hospitalQr.upiId}</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(hospitalQr.upiId || '');
                            pushToast({ variant: 'success', title: 'UPI ID copied' });
                          }}
                          className="text-cyan-700 hover:underline cursor-pointer"
                        >
                          Copy
                        </button>
                      </div>
                    )}
                    {hospitalQr.instructions && (
                      <p className="text-[11px] text-slate-600 text-left leading-relaxed">
                        {hospitalQr.instructions}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5 text-center space-y-2">
                    <ImageOff className="h-6 w-6 text-slate-400 mx-auto" />
                    <div className="font-semibold text-[#020B2D]">Online QR payment is not configured for this hospital yet</div>
                    <p className="text-slate-600">
                      Please pay at the hospital billing counter or contact reception for payment help
                      {hospitalQr?.contactPhone ? ` (${hospitalQr.contactPhone})` : ''}.
                    </p>
                  </div>
                )}

                {hospitalQr?.qrEnabled && (
                  <div className="space-y-3 border-t border-slate-100 pt-3">
                    <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] text-blue-950 flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
                      <span>
                        Payments made via static QR are verified manually by hospital billing staff before a bill is marked <strong>Paid</strong> and a receipt is issued.
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <Select
                        label="Payment Method"
                        value={payMethod}
                        onChange={(e) => setPayMethod(e.target.value as 'upi_qr' | 'bank_transfer')}
                        options={[
                          { value: 'upi_qr', label: 'Hospital UPI QR' },
                          { value: 'bank_transfer', label: 'Bank Transfer (NEFT/IMPS)' },
                        ]}
                      />
                      <Input
                        label="Amount Paid (INR)"
                        type="number"
                        min="1"
                        value={payAmountInr}
                        onChange={(e) => setPayAmountInr(e.target.value)}
                      />
                    </div>
                    <Input
                      label="UTR / Transaction Reference Number"
                      value={payUtr}
                      onChange={(e) => setPayUtr(e.target.value)}
                      placeholder="e.g., 436128945612"
                    />
                    <Input
                      label="Note / Sender Name (Optional)"
                      value={payProofNote}
                      onChange={(e) => setPayProofNote(e.target.value)}
                      placeholder="Optional note for billing desk verification"
                    />
                  </div>
                )}
              </div>
            )}
          </Modal>
        );
      })()}

      {/* Revoke Consent Modal */}
      <Modal
        open={Boolean(revokeConsentId)}
        onClose={() => setRevokeConsentId(null)}
        title="Revoke Consent"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRevokeConsentId(null)}>Keep Active</Button>
            <Button variant="danger" onClick={handleRevokeConsent}>Confirm Revoke</Button>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-slate-600">
            Revoking treatment or minor guardian consent immediately blocks appointment booking and clinical record visibility until re-granted.
          </p>
          <Input
            label="Reason for Revocation"
            value={revokeReason}
            onChange={(e) => setRevokeReason(e.target.value)}
            placeholder="e.g. Switching provider / Temporary pause"
          />
        </div>
      </Modal>

      <TelemedicineRoomModal
        teleconsultId={activeTeleRoomId}
        open={Boolean(activeTeleRoomId)}
        onClose={() => setActiveTeleRoomId(null)}
        onRefresh={refresh}
      />

      {dash.activePatient && (
        <SmartPatientCardModal
          open={smartIdOpen}
          onClose={() => setSmartIdOpen(false)}
          patient={dash.activePatient}
          patientViewOnly
        />
      )}

      <LabReportPrintModal
        open={Boolean(selectedLabReportForPdf)}
        onClose={() => {
          setSelectedLabReportForPdf(null);
          setLabReportAutoPrint(false);
        }}
        report={selectedLabReportForPdf}
        hospitalMeta={dash.hospitalMeta}
        isPortalView
        autoPrint={labReportAutoPrint}
      />

      <OfflineIndicator />
    </div>
  );
}
