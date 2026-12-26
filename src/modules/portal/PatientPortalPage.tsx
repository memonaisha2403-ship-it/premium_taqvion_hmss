import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CalendarPlus,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  FileCheck2,
  HeartHandshake,
  MessageSquarePlus,
  Pill,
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
import { api } from '../../api';
import { pullServerSnapshot } from '../../api/cloudSync';
import { doctorMeetingLinksClient } from '../../api/doctorMeetingLinksClient';
import { integrationsClient } from '../../api/integrationsClient';
import { DPDP_STANDALONE_NOTICES } from '../../api/seedStep10';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { LanguageCode } from '../../types/auth';
import type { DpdpRequestType } from '../../types/compliance';
import type { ConsentType } from '../../types/patient';
import { formatINR, formatISTDateLabel, formatISTDateTime, formatISTSlotTime, getTodayIST } from '../../utils/format';
import { Button, ErrorState, Input, Modal, Select, StatusChip, Textarea } from '../../components/ui';
import { HospitalBrandMark } from '../../components/common/HospitalBrandMark';
import { PWAInstallButton } from '../../components/layout/PWAInstallButton';
import { OfflineIndicator } from '../../components/layout/OfflineIndicator';
import { VideoConsultModal } from '../../components/telemedicine/VideoConsultModal';
import { TelemedicineRoomModal } from '../telemedicine/TelemedicineRoomModal';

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
    home: 'Home & Queue',
    appointments: 'Appointments',
    records: 'Reports & Rx',
    bills: 'Bills (UPI)',
    consent: 'Consent & Feedback',
    largeText: 'Large Text',
    lowBandwidth: 'Low Bandwidth',
    queueHeading: 'Live OPD Queue Status',
    noQueue: 'No active walk-in or OPD queue token today.',
    releasedNotice: 'Safety filter active: only Released Lab/Radiology reports and Signed Prescriptions/Discharge summaries appear here.',
  },
  hi: {
    title: 'रोगी एवं परिवार स्वास्थ्य पोर्टल',
    home: 'होम और कतार',
    appointments: 'अपॉइंटमेंट',
    records: 'रिपोर्ट और दवा',
    bills: 'बिल (UPI)',
    consent: 'सहमति और राय',
    largeText: 'बड़ा फ़ॉन्ट',
    lowBandwidth: 'लो-बैंडविड्थ मोड',
    queueHeading: 'लाइव ओपीडी कतार स्थिति',
    noQueue: 'आज कोई सक्रिय ओपीडी टोकन नहीं है।',
    releasedNotice: 'सुरक्षा फ़िल्टर सक्रिय: केवल रिलीज़ की गई रिपोर्ट और हस्ताक्षरित पर्चे ही दिखते हैं।',
  },
  gu: {
    title: 'દર્દી અને પરિવાર આરોગ્ય પોર્ટલ',
    home: 'હોમ અને કતાર',
    appointments: 'એપોઇન્ટમેન્ટ',
    records: 'રિપોર્ટ અને દવા',
    bills: 'બિલ (UPI)',
    consent: 'સંમતિ અને પ્રતિસાદ',
    largeText: 'મોટા અક્ષર',
    lowBandwidth: 'લો-બેન્ડવિડ્થ મોડ',
    queueHeading: 'લાઇવ ઓપીડી કતાર સ્થિતિ',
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
  const [doctorId, setDoctorId] = useState('');
  const [aptDate, setAptDate] = useState(() => getTodayIST());
  const [slotTime, setSlotTime] = useState('10:30');
  const [complaint, setComplaint] = useState('');
  const [activeTeleRoomId, setActiveTeleRoomId] = useState<string | null>(null);
  const [joiningTeleId, setJoiningTeleId] = useState<string | null>(null);
  const [videoModal, setVideoModal] = useState<{
    teleconsultId: string;
    appointmentId: string;
    doctorName: string;
    departmentName?: string;
    roomCode?: string;
    scheduledDate?: string;
    slotTime?: string;
    sessionStatus?: string;
    provider: string;
    meetingUrl: string;
    waitingMessage?: string;
  } | null>(null);

  useEffect(() => {
    if (!session?.hospitalId) return;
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
  }, [session?.hospitalId]);

  // UPI Modal
  const [upiBillId, setUpiBillId] = useState<string | null>(null);
  const [upiId, setUpiId] = useState('aarav@okicici');
  const [upiAmountInr, setUpiAmountInr] = useState('');

  // Consent revoke modal
  const [revokeConsentId, setRevokeConsentId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  // Feedback form
  const [rating, setRating] = useState(5);
  const [fbSubject, setFbSubject] = useState('');
  const [fbComments, setFbComments] = useState('');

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
      ? doctorId || data.tele?.schedules[0]?.doctorId || ''
      : doctorId || dash.doctors[0]?.doctorId || '';

  const teleSlots =
    visitMode === 'teleconsultation' && activeDocId
      ? api.telemedicine.getAvailableSlots(session, activeDocId, aptDate)
      : [];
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
        let bookedRoomCode = '';
        let bookedFeePaise = 0;
        let bookedApptId = '';
        let bookedTcId = '';
        let bookedHospitalId = session.hospitalId;
        let bookedBranchId = session.branchId;
        let bookedDoctorName = '';
        if (session.sessionToken) {
          const out = await doctorMeetingLinksClient.bookPatientTeleconsultation({
            patientId: dash.activePatient.id,
            doctorId: activeDocId,
            scheduledDate: aptDate,
            slotTime: activeTeleSlot,
            chiefComplaint: complaint || 'Video Teleconsultation from Portal',
          });
          bookedTcId = out.teleconsult.id;
          bookedApptId = out.teleconsult.appointmentId;
          bookedRoomCode = out.teleconsult.roomCode;
          bookedFeePaise = out.teleconsult.feePaise;
          bookedHospitalId = out.teleconsult.hospitalId;
          bookedBranchId = out.teleconsult.branchId;
          bookedDoctorName = out.teleconsult.doctorName;
          await pullServerSnapshot(true).catch(() => false);
        } else {
          const tc = api.telemedicine.bookTeleconsultation(session, {
            patientId: dash.activePatient.id,
            doctorId: activeDocId,
            scheduledDate: aptDate,
            slotTime: activeTeleSlot,
            chiefComplaint: complaint || 'Video Teleconsultation from Portal',
          });
          bookedTcId = tc.id;
          bookedApptId = tc.appointmentId;
          bookedRoomCode = tc.roomCode;
          bookedFeePaise = tc.feePaise;
          bookedHospitalId = tc.hospitalId;
          bookedBranchId = tc.branchId;
          bookedDoctorName = tc.doctorName;
        }
        setComplaint('');
        void integrationsClient.notifyAppointmentEvent(session, {
          templateKey: 'appointment_confirmation',
          hospitalId: bookedHospitalId,
          branchId: bookedBranchId,
          appointmentId: bookedApptId,
          teleconsultId: bookedTcId,
          patientName: dash.activePatient.fullName,
          patientPhone: dash.activePatient.mobile,
          doctorName: bookedDoctorName,
          appointmentDate: aptDate,
          slotTime: activeTeleSlot,
          appointmentType: 'teleconsultation',
          notifyDoctor: true,
        });
        pushToast({
          variant: 'success',
          title: `Video Teleconsult Booked (${bookedRoomCode})`,
          message: `Your online appointment is confirmed and ready to join (${formatINR(bookedFeePaise)}).`,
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
    try {
      api.telemedicine.collectPreVisitPayment(session, teleconsultId, {
        mode: 'upi',
        reference: `UPI-PORTAL-${Date.now().toString().slice(-5)}`,
      });
      pushToast({ variant: 'success', title: 'Teleconsultation fee paid via UPI (Demo)' });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Payment failed', message: err instanceof Error ? err.message : '' });
    }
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

  const handleUpiPay = () => {
    if (!upiBillId) return;
    try {
      const amtPaise = upiAmountInr.trim() ? Math.round(Number(upiAmountInr) * 100) : undefined;
      const rec = api.patientPortal.payBillWithUpiPlaceholder(session, {
        billId: upiBillId,
        upiId,
        amountPaise: amtPaise,
      });
      setUpiBillId(null);
      setUpiAmountInr('');
      pushToast({
        variant: 'success',
        title: `UPI Receipt ${rec.receiptNumber}`,
        message: `Paid ${formatINR(rec.totalAmountPaise)} (Placeholder)`,
      });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'UPI Payment failed', message: err instanceof Error ? err.message : '' });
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

  const handleSubmitFeedback = () => {
    try {
      const tkt = api.patientPortal.submitFeedback(session, {
        patientId: dash.activePatient.id,
        rating,
        subject: fbSubject,
        comments: fbComments,
        category: fbCategory,
      });
      setFbSubject('');
      setFbComments('');
      pushToast({ variant: 'success', title: 'Feedback submitted', message: `Ticket ${tkt.ticketNumber}` });
      refresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Feedback error', message: err instanceof Error ? err.message : '' });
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
                  onClick={() => setSelectedPatientId(member.id)}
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
                Pay via UPI
              </Button>
            </div>
          </div>

          <div className={cardCls}>
            <h3 className="font-bold text-[#020B2D] mb-2">Active Patient Summary</h3>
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className={headingCls}>Your Online Doctor Appointments ({myTeleSessions.length})</h2>
              <StatusChip tone="blue" label="Secure Video Room" />
            </div>
            {myTeleSessions.length === 0 ? (
              <p className="text-slate-500">No online consultations booked yet.</p>
            ) : (
              <div className="space-y-2.5">
                {myTeleSessions.map((tc) => {
                  const isManualDoctorMeet = tc.videoProvider === 'google_meet_manual';
                  const isClosed =
                    tc.status === 'completed' || tc.status === 'cancelled' || tc.status === 'no_show';
                  const isLive = tc.status === 'in_consultation';
                  const statusTone =
                    tc.status === 'completed'
                      ? 'green'
                      : tc.status === 'cancelled' || tc.status === 'no_show'
                        ? 'red'
                        : isLive
                          ? 'green'
                          : 'blue';
                  const statusLabel =
                    tc.status === 'completed'
                      ? 'Completed'
                      : tc.status === 'cancelled'
                        ? 'Cancelled'
                        : tc.status === 'no_show'
                          ? 'Missed'
                          : isLive
                            ? 'In Consultation'
                            : tc.status === 'patient_waiting'
                              ? 'Ready — Waiting for Doctor'
                              : 'Confirmed';

                  const handlePatientJoin = async () => {
                    setJoiningTeleId(tc.id);
                    try {
                      const res = await doctorMeetingLinksClient.resolveAppointmentMeeting({
                        hospitalId: tc.hospitalId,
                        teleconsultId: tc.id,
                      });
                      if (res.ok && res.meetingUrl) {
                        setVideoModal({
                          teleconsultId: tc.id,
                          appointmentId: tc.appointmentId,
                          doctorName: tc.doctorName,
                          departmentName: tc.departmentName,
                          roomCode: tc.roomCode,
                          scheduledDate: tc.scheduledDate,
                          slotTime: tc.slotTime,
                          sessionStatus: tc.status,
                          provider: res.provider || tc.videoProvider || 'jitsi',
                          meetingUrl: res.meetingUrl,
                          waitingMessage:
                            tc.status === 'in_consultation' ? undefined : 'Waiting for doctor to join',
                        });
                        return;
                      }
                      if (
                        (res.state === 'waiting_for_doctor' ||
                          res.state === 'waiting_previous_consultation') &&
                        tc.consultJoinUrl
                      ) {
                        window.location.assign(tc.consultJoinUrl);
                        return;
                      }
                      pushToast({
                        variant: 'warning',
                        title: 'Unable to join right now',
                        message:
                          res.message ||
                          'Your consultation room is being prepared. Please try again in a moment or contact hospital reception.',
                      });
                    } catch (err) {
                      if (isManualDoctorMeet && tc.consultJoinUrl) {
                        window.location.assign(tc.consultJoinUrl);
                        return;
                      }
                      pushToast({
                        variant: 'error',
                        title: 'Unable to join consultation',
                        message:
                          err instanceof Error
                            ? err.message
                            : 'Please try again or contact hospital reception for help.',
                      });
                    } finally {
                      setJoiningTeleId(null);
                    }
                  };

                  return (
                    <div
                      key={tc.id}
                      className="rounded-lg border border-slate-200 p-3.5 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-blue-700">
                          Your Online Doctor Appointment
                        </div>
                        <div className="font-bold text-[#020B2D]">
                          {tc.doctorName} · <span className="font-normal text-slate-600">{tc.departmentName}</span>
                        </div>
                        <div className="text-xs text-slate-700">
                          {formatISTDateLabel(tc.scheduledDate)} · {formatISTSlotTime(tc.slotTime)} ·{' '}
                          <span className="font-mono text-[11px] text-slate-500">Appt: {tc.roomCode || tc.appointmentId}</span>
                        </div>
                        {!isClosed && (
                          <div className="text-[11px] text-slate-600">
                            {isLive
                              ? 'Your doctor is in the consultation room. Click below to join now.'
                              : isManualDoctorMeet
                                ? 'Click Join Video Consultation to open your waiting room — your link unlocks as soon as the doctor starts.'
                                : 'Click Join Video Consultation to enter your secure room. No extra OTP, room ID, or account needed.'}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusChip tone={statusTone} label={statusLabel} />
                        {tc.paymentStatus === 'pending' && !isClosed && (
                          <Button variant="outline" size="sm" onClick={() => handlePayTeleUpi(tc.id)}>
                            Pay {formatINR(tc.feePaise)} (UPI)
                          </Button>
                        )}
                        {!isClosed && (
                          <Button
                            variant="primary"
                            size="sm"
                            leftIcon={<Video className="h-3.5 w-3.5" />}
                            isLoading={joiningTeleId === tc.id}
                            onClick={() => void handlePatientJoin()}
                          >
                            Join Video Consultation
                          </Button>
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
              <Select
                label="Consultant Doctor"
                value={activeDocId}
                onChange={(e) => setDoctorId(e.target.value)}
                options={
                  visitMode === 'teleconsultation'
                    ? (data.tele?.schedules ?? []).map((s) => ({
                        value: s.doctorId,
                        label: `${s.doctorName} (${s.departmentName}) · ${formatINR(s.feePaise)}`,
                      }))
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
                onChange={(e) => setAptDate(e.target.value)}
              />
              <Select
                label={visitMode === 'teleconsultation' ? 'Teleconsult Slot' : 'Time Slot'}
                value={visitMode === 'teleconsultation' ? activeTeleSlot : slotTime}
                onChange={(e) => setSlotTime(e.target.value)}
                options={
                  visitMode === 'teleconsultation'
                    ? teleSlots.filter((s) => s.available).length > 0
                      ? teleSlots
                          .filter((s) => s.available)
                          .map((s) => ({ value: s.time, label: `${s.time} (${s.sessionLabel})` }))
                      : [{ value: '', label: 'No teleconsult slots on date' }]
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
            <Button variant="primary" leftIcon={<CalendarPlus className="h-4 w-4" />} onClick={() => void handleBook()}>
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
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>{copy.releasedNotice}</span>
          </div>

          <div className={`${cardCls} space-y-2.5`}>
            <h2 className={headingCls}>Released Lab Reports ({dash.releasedLabReports.length})</h2>
            {dash.releasedLabReports.length === 0 ? (
              <p className="text-slate-500">No released lab reports available.</p>
            ) : (
              <div className="space-y-2.5">
                {dash.releasedLabReports.map((rep) => (
                  <div key={rep.id} className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-bold text-[#020B2D]">
                        {rep.testName} (v{rep.versionNumber} · {rep.accessionNumber})
                      </div>
                      <StatusChip tone="green" label="RELEASED" />
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Validated by {rep.validatedByName} · Released {formatISTDateTime(rep.releasedAt)}
                    </div>
                    <ul className="text-xs space-y-0.5 pt-1 border-t border-slate-100">
                      {rep.resultValues.map((p) => (
                        <li key={p.code} className="flex justify-between">
                          <span>{p.name}</span>
                          <span className="font-mono font-semibold">
                            {p.valueText} {p.unit} ({p.flag.replace('_', ' ')})
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>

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
        </div>
      )}

      {/* TAB 4: BILLS & UPI PLACEHOLDER */}
      {tab === 'bills' && (
        <div className="space-y-4">
          <div className={`${cardCls} space-y-3`}>
            <h2 className={headingCls}>Hospital Bills ({dash.bills.length})</h2>
            {dash.bills.length === 0 ? (
              <p className="text-slate-500">No bills found for {dash.activePatient.fullName}.</p>
            ) : (
              <div className="space-y-3">
                {dash.bills.map((bill) => (
                  <div key={bill.id} className="rounded-lg border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-mono font-bold text-[#020B2D]">{bill.billNumber}</div>
                      <div className="text-slate-600">
                        Total: {formatINR(bill.netPayablePaise)} · Paid: {formatINR(bill.paidPaise)} ·{' '}
                        <strong className={bill.balanceDuePaise > 0 ? 'text-red-700' : 'text-emerald-700'}>
                          Due: {formatINR(bill.balanceDuePaise)}
                        </strong>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusChip tone={bill.balanceDuePaise === 0 ? 'green' : 'amber'} label={bill.status.replace('_', ' ')} />
                      {bill.balanceDuePaise > 0 && (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => {
                            setUpiBillId(bill.id);
                            setUpiAmountInr((bill.balanceDuePaise / 100).toFixed(2));
                          }}
                        >
                          Pay UPI (Demo)
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className={`${cardCls} space-y-2`}>
            <h3 className={headingCls}>Receipts History ({dash.payments.length})</h3>
            {dash.payments.length === 0 ? (
              <p className="text-slate-500">No receipts yet.</p>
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
            <Button variant="primary" leftIcon={<MessageSquarePlus className="h-4 w-4" />} onClick={handleSubmitFeedback}>
              Submit Feedback
            </Button>

            {dash.feedbackTickets.length > 0 && (
              <div className="pt-2 border-t border-slate-100 space-y-1.5">
                <div className="font-bold text-[#020B2D]">Submitted Feedback ({dash.feedbackTickets.length})</div>
                {dash.feedbackTickets.map((tkt) => (
                  <div key={tkt.id} className="text-xs flex justify-between border border-slate-100 rounded p-2">
                    <span>
                      <strong className="font-mono">{tkt.ticketNumber}</strong> · {tkt.subject} ({tkt.patientRating}/5 ★)
                    </span>
                    <StatusChip tone={tkt.status === 'resolved' || tkt.status === 'acknowledged' ? 'green' : 'amber'} label={tkt.status} />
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

      {/* UPI Placeholder Modal */}
      <Modal
        open={Boolean(upiBillId)}
        onClose={() => setUpiBillId(null)}
        title="UPI Payment Placeholder (Demo)"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setUpiBillId(null)}>Cancel</Button>
            <Button variant="primary" leftIcon={<CheckCircle2 className="h-4 w-4" />} onClick={handleUpiPay}>
              Simulate UPI Payment
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-amber-900 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Demo placeholder only — no real bank/NPCI gateway call is performed.</span>
          </div>
          <Input label="Patient UPI ID" value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="name@okicici" />
          <Input label="Amount (INR)" type="number" value={upiAmountInr} onChange={(e) => setUpiAmountInr(e.target.value)} />
        </div>
      </Modal>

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

      <VideoConsultModal
        open={Boolean(videoModal)}
        onClose={() => setVideoModal(null)}
        role="patient"
        provider={videoModal?.provider || 'jitsi'}
        meetingUrl={videoModal?.meetingUrl || ''}
        participantName={dash.activePatient.fullName}
        counterpartyName={videoModal?.doctorName || 'Doctor'}
        departmentName={videoModal?.departmentName}
        appointmentId={videoModal?.appointmentId || ''}
        teleconsultId={videoModal?.teleconsultId}
        hospitalId={session.hospitalId}
        roomCode={videoModal?.roomCode}
        scheduledDate={videoModal?.scheduledDate}
        slotTime={videoModal?.slotTime}
        sessionStatus={videoModal?.sessionStatus}
        waitingMessage={videoModal?.waitingMessage}
      />

      <TelemedicineRoomModal
        teleconsultId={activeTeleRoomId}
        open={Boolean(activeTeleRoomId)}
        onClose={() => setActiveTeleRoomId(null)}
        onRefresh={refresh}
      />

      <OfflineIndicator />
    </div>
  );
}
