import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Building2,
  CalendarClock,
  CalendarPlus,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  HeartPulse,
  KeyRound,
  LogOut,
  Mail,
  MapPin,
  Megaphone,
  Mic,
  MicOff,
  Phone,
  ShieldCheck,
  Stethoscope,
  Type,
  Users,
  Video,
  WifiOff,
} from 'lucide-react';
import { integrationsClient } from '../../api/integrationsClient';
import type { LimitedPatientPortalAccessResponse } from '../../api/patientOtpClient';
import { isSafeImageUrl } from '../../components/common/HospitalBrandMark';
import { Button, Input, StatusChip } from '../../components/ui';
import type { LanguageCode } from '../../types/auth';
import { formatINR } from '../../utils/format';

interface LimitedPatientPortalViewProps {
  portalData: LimitedPatientPortalAccessResponse;
  onExit: () => void;
  onOpenOtpLogin?: () => void;
}

type LimitedTab = 'home' | 'video' | 'doctors' | 'help';

type PublicDoctor = {
  doctorId: string;
  fullName: string;
  departmentName: string;
  designation: string;
  supportsOnline: boolean;
  consultationFeePaise: number;
  slots: { time: string; available: boolean }[];
};

const COPY: Record<
  LanguageCode,
  {
    badge: string;
    home: string;
    video: string;
    doctors: string;
    help: string;
    largeText: string;
    lowBandwidth: string;
    exit: string;
    privacyTitle: string;
    videoTitle: string;
    videoSubtitle: string;
    doctorsTitle: string;
    helpTitle: string;
    fullPortalTitle: string;
    fullPortalBtn: string;
    bookBtn: string;
  }
> = {
  en: {
    badge: 'Patient Portal · Limited Access',
    home: 'Home',
    video: 'Video Call',
    doctors: 'Doctors',
    help: 'Help & Contact',
    largeText: 'Large Text',
    lowBandwidth: 'Low Bandwidth',
    exit: 'Exit Portal',
    privacyTitle: 'Privacy & Record Protection',
    videoTitle: 'Online Video Consultation',
    videoSubtitle: 'Direct Google Meet Waiting Room',
    doctorsTitle: 'Hospital Doctors & OPD Timings',
    helpTitle: 'Reception & Support',
    fullPortalTitle: 'Need Reports, Prescriptions, Bills or Live Queue?',
    fullPortalBtn: 'Verify with OTP (Full Portal)',
    bookBtn: 'Book Appointment',
  },
  hi: {
    badge: 'रोगी पोर्टल · सीमित पहुँच',
    home: 'होम',
    video: 'वीडियो कॉल',
    doctors: 'डॉक्टर',
    help: 'सहायता और संपर्क',
    largeText: 'बड़ा फ़ॉन्ट',
    lowBandwidth: 'लो-बैंडविड्थ',
    exit: 'पोर्टल बंद करें',
    privacyTitle: 'गोपनीयता एवं रिकॉर्ड सुरक्षा',
    videoTitle: 'ऑनलाइन वीडियो परामर्श',
    videoSubtitle: 'सीधा Google Meet प्रतीक्षालय',
    doctorsTitle: 'अस्पताल के डॉक्टर और OPD समय',
    helpTitle: 'रिसेप्शन और सहायता',
    fullPortalTitle: 'रिपोर्ट, पर्चे, बिल या लाइव कतार देखनी है?',
    fullPortalBtn: 'OTP से सत्यापित करें (पूरा पोर्टल)',
    bookBtn: 'अपॉइंटमेंट बुक करें',
  },
  gu: {
    badge: 'દર્દી પોર્ટલ · મર્યાદિત ઍક્સેસ',
    home: 'હોમ',
    video: 'વીડિયો કૉલ',
    doctors: 'ડૉક્ટર્સ',
    help: 'મદદ અને સંપર્ક',
    largeText: 'મોટા અક્ષર',
    lowBandwidth: 'લો-બેન્ડવિડ્થ',
    exit: 'પોર્ટલ બંધ કરો',
    privacyTitle: 'ગોપનીયતા અને રેકોર્ડ સુરક્ષા',
    videoTitle: 'ઓનલાઇન વીડિયો કન્સલ્ટેશન',
    videoSubtitle: 'સીધો Google Meet વેઇટિંગ રૂમ',
    doctorsTitle: 'હોસ્પિટલના ડૉક્ટર્સ અને OPD સમય',
    helpTitle: 'રિસેપ્શન અને મદદ',
    fullPortalTitle: 'રિપોર્ટ, પ્રિસ્ક્રિપ્શન, બિલ કે લાઇવ કતાર જોવી છે?',
    fullPortalBtn: 'OTP થી ચકાસો (સંપૂર્ણ પોર્ટલ)',
    bookBtn: 'એપોઇન્ટમેન્ટ બુક કરો',
  },
};

const PREP_CHECKLIST = [
  'Keep your WhatsApp consultation link ready 5 minutes before your appointment.',
  'Sit in a quiet, well-lit room with a stable internet connection.',
  'Keep your current medicines, recent lab reports, and past prescriptions nearby.',
  'Test your camera and microphone below before entering Google Meet.',
  'Wait briefly if Google Meet shows "Ask to join" — your doctor will admit you.',
];

function extractSafeConsultPath(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  let pathname = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      pathname = parsed.pathname;
    } catch {
      return null;
    }
  } else if (!pathname.startsWith('/')) {
    if (/^[A-Za-z0-9_-]{12,128}$/.test(trimmed)) {
      return `/teleconsult/patient/${encodeURIComponent(trimmed)}`;
    }
    return null;
  }

  const match = pathname.match(/^\/(teleconsult\/patient|consult\/join|guest-consult)\/([A-Za-z0-9_-]{6,128})\/?$/);
  if (!match) return null;
  return `/${match[1]}/${match[2]}`;
}

export function LimitedPatientPortalView({
  portalData,
  onExit,
  onOpenOtpLogin,
}: LimitedPatientPortalViewProps) {
  const navigate = useNavigate();
  const { hospital, guidance, services, announcements } = portalData;

  const [tab, setTab] = useState<LimitedTab>('home');
  const [language, setLanguage] = useState<LanguageCode>('en');
  const [largeText, setLargeText] = useState(false);
  const [lowBandwidth, setLowBandwidth] = useState(false);

  // Video link opener
  const [consultLinkInput, setConsultLinkInput] = useState('');
  const [consultLinkError, setConsultLinkError] = useState<string | null>(null);

  // Camera & Mic readiness check
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [testActive, setTestActive] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);

  // Public doctor directory (non-sensitive hospital info)
  const [doctors, setDoctors] = useState<PublicDoctor[]>([]);
  const [doctorsLoading, setDoctorsLoading] = useState(false);
  const [deptFilter, setDeptFilter] = useState('all');

  const stopDeviceTest = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTestActive(false);
  };

  useEffect(() => {
    return () => stopDeviceTest();
  }, []);

  useEffect(() => {
    if (tab !== 'doctors' || doctors.length > 0) return;
    let active = true;
    setDoctorsLoading(true);
    const today = new Date().toISOString().slice(0, 10);
    integrationsClient
      .getPublicHospitalDoctors(hospital.id, today)
      .then((res) => {
        if (active) setDoctors(res.doctors ?? []);
      })
      .catch(() => {
        if (active) setDoctors([]);
      })
      .finally(() => {
        if (active) setDoctorsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tab, hospital.id, doctors.length]);

  const startDeviceTest = async () => {
    setTestError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setTestError('Camera/microphone check is not supported in this browser.');
      return;
    }
    setTestBusy(true);
    stopDeviceTest();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setMicMuted(false);
      setCamOff(false);
      setTestActive(true);
    } catch {
      setTestError('Camera or microphone permission was denied. Please allow access in your browser settings.');
    } finally {
      setTestBusy(false);
    }
  };

  const toggleMic = () => {
    const next = !micMuted;
    setMicMuted(next);
    streamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
  };

  const toggleCam = () => {
    const next = !camOff;
    setCamOff(next);
    streamRef.current?.getVideoTracks().forEach((t) => {
      t.enabled = !next;
    });
  };

  const departments = useMemo(() => {
    const set = new Set(doctors.map((d) => d.departmentName).filter(Boolean));
    return ['all', ...Array.from(set).sort()];
  }, [doctors]);

  const filteredDoctors = useMemo(() => {
    if (deptFilter === 'all') return doctors;
    return doctors.filter((d) => d.departmentName === deptFilter);
  }, [doctors, deptFilter]);

  const copy = COPY[language];
  const textBase = largeText ? 'text-base' : 'text-xs sm:text-sm';
  const cardCls = lowBandwidth
    ? 'rounded-xl border border-slate-300 bg-white p-4'
    : 'rounded-xl border border-slate-200 bg-white p-5 shadow-sm';

  const addressParts = [
    hospital.addressLine1,
    hospital.city,
    hospital.state,
    hospital.pinCode,
  ].filter(Boolean);

  const handleOpenConsultLink = (e: FormEvent) => {
    e.preventDefault();
    setConsultLinkError(null);
    const safePath = extractSafeConsultPath(consultLinkInput);
    if (!safePath) {
      setConsultLinkError(
        'Please paste the valid private consultation link shared by hospital reception on WhatsApp.'
      );
      return;
    }
    stopDeviceTest();
    navigate(safePath);
  };

  return (
    <div className={`min-h-screen bg-[#F5F7FA] py-6 px-4 sm:px-6 lg:px-8 ${textBase}`}>
      <div className="mx-auto max-w-4xl space-y-4">
        {/* Header with Language, Accessibility & Exit */}
        <div className="rounded-xl bg-[#020B2D] text-white p-5 shadow-sm space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              {hospital.logoDataUrl && isSafeImageUrl(hospital.logoDataUrl) ? (
                <img
                  src={hospital.logoDataUrl}
                  alt={hospital.name}
                  className="h-12 w-12 shrink-0 rounded-lg border border-white/20 object-contain bg-white p-0.5"
                />
              ) : (
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-[#12D9FF]/15 text-[#12D9FF]">
                  <Building2 className="h-6 w-6" />
                </div>
              )}
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#12D9FF]">
                  {copy.badge}
                </p>
                <h1 className="text-lg sm:text-xl font-bold truncate">{hospital.name}</h1>
                {addressParts.length > 0 && (
                  <p className="text-xs text-slate-300 truncate">{addressParts.join(', ')}</p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {(['en', 'hi', 'gu'] as LanguageCode[]).map((lng) => (
                <button
                  key={lng}
                  type="button"
                  onClick={() => setLanguage(lng)}
                  className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
                    language === lng ? 'bg-[#12D9FF] text-[#020B2D]' : 'bg-white/10 text-white hover:bg-white/20'
                  }`}
                >
                  {lng.toUpperCase()}
                </button>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-white/25 bg-white/10 text-white hover:bg-white/20"
                onClick={() => {
                  stopDeviceTest();
                  onExit();
                }}
                leftIcon={<LogOut className="h-3.5 w-3.5" />}
              >
                {copy.exit}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/10">
            <button
              type="button"
              onClick={() => setLargeText((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                largeText ? 'bg-[#12D9FF] text-[#020B2D]' : 'bg-white/10 text-slate-200'
              }`}
            >
              <Type className="h-3.5 w-3.5" />
              {copy.largeText}: {largeText ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={() => setLowBandwidth((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                lowBandwidth ? 'bg-amber-400 text-[#020B2D]' : 'bg-white/10 text-slate-200'
              }`}
            >
              <WifiOff className="h-3.5 w-3.5" />
              {copy.lowBandwidth}: {lowBandwidth ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
          {(
            [
              { id: 'home', label: copy.home, icon: HeartPulse },
              { id: 'video', label: copy.video, icon: Video },
              { id: 'doctors', label: copy.doctors, icon: Users },
              { id: 'help', label: copy.help, icon: Phone },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id !== 'video') stopDeviceTest();
                  setTab(item.id);
                }}
                className={`flex-1 min-w-[100px] inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold cursor-pointer transition-colors ${
                  active ? 'bg-[#020B2D] text-white' : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Privacy Notice */}
        <div className="rounded-xl border border-cyan-200 bg-cyan-50/70 p-3.5 flex items-start gap-2.5">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[#020B2D] mt-0.5" />
          <div className="text-xs text-slate-800">
            <span className="font-bold text-[#020B2D]">{copy.privacyTitle}: </span>
            {guidance.medicalRecordsNotice}
          </div>
        </div>

        {/* TAB 1: HOME */}
        {tab === 'home' && (
          <div className="space-y-4">
            {/* Quick Action Tiles */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => setTab('video')}
                className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-left hover:bg-emerald-100 transition-colors cursor-pointer space-y-1"
              >
                <Video className="h-5 w-5 text-emerald-700" />
                <div className="text-sm font-bold text-emerald-950">{copy.video}</div>
                <p className="text-[11px] text-emerald-800">Paste your WhatsApp link to join Google Meet.</p>
              </button>
              <button
                type="button"
                onClick={() => setTab('doctors')}
                className="rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-[#020B2D] transition-colors cursor-pointer space-y-1 shadow-xs"
              >
                <Users className="h-5 w-5 text-[#020B2D]" />
                <div className="text-sm font-bold text-[#020B2D]">{copy.doctors}</div>
                <p className="text-[11px] text-slate-600">Check doctors, specialties, fees &amp; slots.</p>
              </button>
              <Link
                to={`/book/${hospital.id}`}
                className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-left hover:bg-blue-100 transition-colors space-y-1 block"
              >
                <CalendarPlus className="h-5 w-5 text-blue-700" />
                <div className="text-sm font-bold text-blue-950">{copy.bookBtn}</div>
                <p className="text-[11px] text-blue-800">Schedule an OPD or video consultation.</p>
              </Link>
            </div>

            {/* Upgrade to Full Verified Portal Card */}
            {onOpenOtpLogin && (
              <div className={`${cardCls} flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3`}>
                <div className="space-y-0.5">
                  <div className="text-sm font-bold text-[#020B2D]">{copy.fullPortalTitle}</div>
                  <p className="text-xs text-slate-600">
                    Sign in with WhatsApp/SMS OTP to unlock the full Patient Portal (Live OPD Queue, Prescriptions, Lab Reports, Bills &amp; Family Profiles).
                  </p>
                </div>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={onOpenOtpLogin}
                  leftIcon={<KeyRound className="h-3.5 w-3.5" />}
                >
                  {copy.fullPortalBtn}
                </Button>
              </div>
            )}

            {/* Services & Announcements */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className={`${cardCls} space-y-3`}>
                <div className="flex items-center gap-2">
                  <Stethoscope className="h-4 w-4 text-[#020B2D]" />
                  <h2 className="text-sm font-bold text-[#020B2D]">Hospital Services</h2>
                </div>
                <ul className="space-y-1.5 text-xs text-slate-700">
                  {services.map((service) => (
                    <li
                      key={service}
                      className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 font-medium text-slate-800"
                    >
                      {service}
                    </li>
                  ))}
                </ul>
              </div>

              <div className={`${cardCls} space-y-3`}>
                <div className="flex items-center gap-2">
                  <Megaphone className="h-4 w-4 text-[#020B2D]" />
                  <h2 className="text-sm font-bold text-[#020B2D]">Hospital Announcements</h2>
                </div>
                <div className="space-y-2.5">
                  {announcements.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-1"
                    >
                      <p className="text-xs font-bold text-[#020B2D]">{item.title}</p>
                      <p className="text-[11px] text-slate-600 leading-relaxed">{item.body}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: VIDEO CALL + CAMERA/MIC CHECK + PREP CHECKLIST */}
        {tab === 'video' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className={`${cardCls} space-y-3`}>
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                  <Video className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-[#020B2D]">{copy.videoTitle}</h2>
                  <p className="text-[11px] text-slate-500">{copy.videoSubtitle}</p>
                </div>
              </div>
              <p className="text-xs text-slate-600">{guidance.teleconsultationAccess}</p>
              <form onSubmit={handleOpenConsultLink} className="space-y-2.5 pt-1">
                <Input
                  label="Paste Private WhatsApp Consultation Link"
                  type="text"
                  value={consultLinkInput}
                  onChange={(e) => {
                    setConsultLinkError(null);
                    setConsultLinkInput(e.target.value);
                  }}
                  placeholder="https://.../teleconsult/patient/..."
                />
                {consultLinkError && (
                  <p className="text-[11px] font-medium text-red-700">{consultLinkError}</p>
                )}
                <Button type="submit" variant="primary" className="w-full" leftIcon={<Video className="h-4 w-4" />}>
                  Open Waiting Room &amp; Join Google Meet
                </Button>
              </form>

              <div className="pt-2 border-t border-slate-100 space-y-1.5">
                <div className="text-xs font-bold text-[#020B2D]">Before Your Call Checklist</div>
                <ul className="space-y-1 text-[11px] text-slate-600">
                  {PREP_CHECKLIST.map((tip) => (
                    <li key={tip} className="flex items-start gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      <span>{tip}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Camera & Mic Readiness Check */}
            <div className={`${cardCls} space-y-3`}>
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#020B2D]">Camera &amp; Mic Readiness Test</h2>
                <StatusChip tone={testActive ? 'green' : 'neutral'} label={testActive ? 'Ready' : 'Optional'} />
              </div>
              <div className="relative overflow-hidden rounded-xl bg-slate-900 aspect-video flex items-center justify-center">
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  autoPlay
                  className={`h-full w-full object-cover ${testActive && !camOff ? 'block' : 'hidden'}`}
                />
                {(!testActive || camOff) && (
                  <div className="text-center text-slate-300 text-xs px-4">
                    <Camera className="h-7 w-7 mx-auto mb-1.5 opacity-60" />
                    {testActive ? 'Camera is turned off' : 'Click below to test your camera & microphone'}
                  </div>
                )}
              </div>
              {testError && (
                <p className="text-[11px] text-red-700 font-medium">{testError}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {!testActive ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    isLoading={testBusy}
                    onClick={() => void startDeviceTest()}
                    leftIcon={<Camera className="h-3.5 w-3.5" />}
                  >
                    Test Camera &amp; Mic
                  </Button>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={toggleMic}
                      leftIcon={micMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                    >
                      {micMuted ? 'Unmute Mic' : 'Mute Mic'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={toggleCam}
                      leftIcon={camOff ? <CameraOff className="h-3.5 w-3.5" /> : <Camera className="h-3.5 w-3.5" />}
                    >
                      {camOff ? 'Show Camera' : 'Hide Camera'}
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={stopDeviceTest}>
                      Stop Test
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: HOSPITAL DOCTORS & OPD TIMINGS */}
        {tab === 'doctors' && (
          <div className={`${cardCls} space-y-4`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">{copy.doctorsTitle}</h2>
                <p className="text-[11px] text-slate-500">Live public doctor directory &amp; today&apos;s consultation slots</p>
              </div>
              <select
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                className="hms-focus h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              >
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d === 'all' ? 'All Departments' : d}
                  </option>
                ))}
              </select>
            </div>

            {doctorsLoading ? (
              <p className="text-xs text-slate-500 py-6 text-center">Loading hospital doctors...</p>
            ) : filteredDoctors.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">
                Doctor timings are currently unavailable online. Please call hospital reception for schedules.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {filteredDoctors.map((doc) => {
                  const openSlots = doc.slots.filter((s) => s.available).length;
                  return (
                    <div
                      key={doc.doctorId}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-xs font-bold text-[#020B2D]">{doc.fullName}</div>
                          <div className="text-[11px] text-slate-600">
                            {doc.departmentName} · {doc.designation}
                          </div>
                        </div>
                        <StatusChip
                          tone={doc.supportsOnline ? 'green' : 'neutral'}
                          label={doc.supportsOnline ? 'Video + OPD' : 'OPD Only'}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3 text-slate-500" />
                          {openSlots > 0 ? `${openSlots} slots today` : 'Call reception'}
                        </span>
                        <span className="font-bold text-[#020B2D]">
                          {doc.consultationFeePaise > 0 ? formatINR(doc.consultationFeePaise) : 'Ask Desk'}
                        </span>
                      </div>
                      <Link
                        to={`/book/${hospital.id}`}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#020B2D]/20 bg-white px-3 py-1.5 text-[11px] font-bold text-[#020B2D] hover:bg-[#020B2D] hover:text-white transition-colors"
                      >
                        <CalendarPlus className="h-3.5 w-3.5" />
                        Request Appointment
                      </Link>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 4: HELP & CONTACT */}
        {tab === 'help' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className={`${cardCls} space-y-3`}>
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-[#020B2D]">
                  <CalendarClock className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-[#020B2D]">{copy.helpTitle}</h2>
                  <p className="text-[11px] text-slate-500">Appointment &amp; Support Desk</p>
                </div>
              </div>
              <p className="text-xs text-slate-600">{guidance.appointmentAssistance}</p>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2 text-xs text-slate-700">
                {hospital.phone ? (
                  <div className="flex items-center gap-2">
                    <Phone className="h-3.5 w-3.5 text-[#020B2D] shrink-0" />
                    <a href={`tel:${hospital.phone}`} className="font-semibold text-[#020B2D] hover:underline">
                      {hospital.phone}
                    </a>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-slate-500">
                    <Phone className="h-3.5 w-3.5 shrink-0" />
                    <span>Contact the hospital front desk directly.</span>
                  </div>
                )}
                {hospital.email && (
                  <div className="flex items-center gap-2">
                    <Mail className="h-3.5 w-3.5 text-[#020B2D] shrink-0" />
                    <a href={`mailto:${hospital.email}`} className="text-slate-700 hover:underline truncate">
                      {hospital.email}
                    </a>
                  </div>
                )}
                {addressParts.length > 0 && (
                  <div className="flex items-start gap-2">
                    <MapPin className="h-3.5 w-3.5 text-[#020B2D] shrink-0 mt-0.5" />
                    <span>{addressParts.join(', ')}</span>
                  </div>
                )}
              </div>
            </div>

            <div className={`${cardCls} space-y-3`}>
              <h2 className="text-sm font-bold text-[#020B2D]">Full Verified Portal Access</h2>
              <p className="text-xs text-slate-600">
                To view private medical records, lab reports, prescriptions, bills, UPI payments, or live OPD queue tokens, verify your identity with OTP.
              </p>
              {onOpenOtpLogin && (
                <Button
                  type="button"
                  variant="primary"
                  className="w-full"
                  onClick={onOpenOtpLogin}
                  leftIcon={<KeyRound className="h-4 w-4" />}
                >
                  {copy.fullPortalBtn}
                </Button>
              )}
              <Link
                to={`/book/${hospital.id}`}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-[#020B2D] hover:bg-slate-50"
              >
                <CalendarPlus className="h-4 w-4" />
                {copy.bookBtn}
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
