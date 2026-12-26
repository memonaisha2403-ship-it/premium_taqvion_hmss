import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  AlertCircle,
  Building2,
  KeyRound,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../../api';
import { integrationsClient, type PublicHospitalSummary } from '../../api/integrationsClient';
import {
  checkRegisteredPatientPortalAccess,
  isValidIndianMobileClient,
  normalizeIndianMobileClient,
  type LimitedPatientPortalAccessResponse,
  type PatientOtpProfileOption,
} from '../../api/patientOtpClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { Button, Input } from '../../components/ui';
import { PWAInstallButton } from '../../components/layout/PWAInstallButton';
import { LimitedPatientPortalView } from '../portal/LimitedPatientPortalView';

const loginSchema = z.object({
  identifier: z.string().trim().min(3, 'Enter your work email or username'),
  password: z.string().min(1, 'Enter your password'),
});

type LoginForm = z.infer<typeof loginSchema>;

interface FounderStatus {
  needsSetup: boolean;
  founderEmail: string;
  storageMode?: 'postgresql' | 'ephemeral-tmp' | 'local-disk';
}

interface PublicDemoAccount {
  userId: string;
  fullName: string;
  email: string;
  roleLabel: string;
  tenantName: string;
}

const COUNTRY_CODE_OPTIONS = [
  { code: '+91', label: 'India (+91)' },
  { code: '+1', label: 'USA / Canada (+1)' },
  { code: '+44', label: 'UK (+44)' },
  { code: '+971', label: 'UAE (+971)' },
  { code: '+966', label: 'Saudi Arabia (+966)' },
  { code: '+65', label: 'Singapore (+65)' },
  { code: '+61', label: 'Australia (+61)' },
];

export function LoginPage() {
  const loginAsync = useAuthStore((s) => s.loginAsync);
  const demoLoginAsync = useAuthStore((s) => s.demoLoginAsync);
  const setupFounderAsync = useAuthStore((s) => s.setupFounderAsync);
  const sendPatientOtpAsync = useAuthStore((s) => s.sendPatientOtpAsync);
  const resendPatientOtpAsync = useAuthStore((s) => s.resendPatientOtpAsync);
  const verifyPatientOtpAsync = useAuthStore((s) => s.verifyPatientOtpAsync);
  const selectPatientProfileAsync = useAuthStore((s) => s.selectPatientProfileAsync);
  const pushToast = useToastStore((s) => s.push);

  const [authMode, setAuthMode] = useState<'staff' | 'patient_portal' | 'patient_otp' | 'founder_setup'>('staff');
  const [authError, setAuthError] = useState<string | null>(null);
  const [demoLoadingEmail, setDemoLoadingEmail] = useState<string | null>(null);

  // Registered-patient-only limited portal access state (in-memory only, NO auth token, NO OTP)
  const [publicHospitals, setPublicHospitals] = useState<PublicHospitalSummary[]>([]);
  const [portalHospitalId, setPortalHospitalId] = useState('');
  const [portalCountryCode, setPortalCountryCode] = useState('+91');
  const [portalMobile, setPortalMobile] = useState('');
  const [portalChecking, setPortalChecking] = useState(false);
  const [portalDenied, setPortalDenied] = useState<{ title: string; message: string; detail: string } | null>(null);
  const [showReceptionContact, setShowReceptionContact] = useState(false);
  const [limitedPortalData, setLimitedPortalData] = useState<LimitedPatientPortalAccessResponse | null>(null);

  // Restored Full Patient Portal OTP login state
  const [otpMobile, setOtpMobile] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [otpChallengeId, setOtpChallengeId] = useState<string | null>(null);
  const [otpStep, setOtpStep] = useState<'mobile' | 'verify' | 'select_profile'>('mobile');
  const [otpInfoMessage, setOtpInfoMessage] = useState<string | null>(null);
  const [otpSending, setOtpSending] = useState(false);
  const [otpVerifying, setOtpVerifying] = useState(false);
  const [otpResendSeconds, setOtpResendSeconds] = useState(0);
  const [otpExpirySeconds, setOtpExpirySeconds] = useState(0);
  const [otpSelectionToken, setOtpSelectionToken] = useState<string | null>(null);
  const [otpProfiles, setOtpProfiles] = useState<PatientOtpProfileOption[]>([]);
  const [otpSelectingPatientId, setOtpSelectingPatientId] = useState<string | null>(null);
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);

  // First-run founder setup status
  const [founderStatus, setFounderStatus] = useState<FounderStatus | null>(null);
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [setupBusy, setSetupBusy] = useState(false);

  // Server-provided hospital staff demo accounts (no Platform Super Admin, no Patient demo accounts)
  const [demoAccounts, setDemoAccounts] = useState<PublicDemoAccount[]>([]);
  const [founderLabelEmail, setFounderLabelEmail] = useState('taqvion91@gmail.com');
  const [backendOffline, setBackendOffline] = useState(false);
  const [backendDiagnostic, setBackendDiagnostic] = useState<string | null>(null);

  useEffect(() => {
    if (otpStep !== 'verify') return;
    if (otpResendSeconds <= 0 && otpExpirySeconds <= 0) return;
    const timer = window.setInterval(() => {
      setOtpResendSeconds((prev) => (prev > 0 ? prev - 1 : 0));
      setOtpExpirySeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [otpStep, otpResendSeconds > 0, otpExpirySeconds > 0]);

  useEffect(() => {
    let active = true;
    fetch('/api/v1/auth/founder-status', { cache: 'no-store' })
      .then(async (res) => {
        const ct = res.headers.get('content-type') || '';
        if (!res.ok || !ct.includes('application/json')) {
          let detail = `HTTP ${res.status}`;
          if (ct.includes('application/json')) {
            const errJson = (await res.json().catch(() => null)) as { message?: string } | null;
            if (errJson?.message) detail = `HTTP ${res.status}: ${errJson.message}`;
          }
          if (active) {
            setBackendOffline(true);
            setBackendDiagnostic(detail);
          }
          return null;
        }
        return (await res.json()) as FounderStatus;
      })
      .then((data: FounderStatus | null) => {
        if (!active || !data) return;
        if (typeof data.needsSetup === 'boolean') {
          setBackendOffline(false);
          setBackendDiagnostic(null);
          setFounderStatus(data);
          if (data.founderEmail) {
            setFounderLabelEmail(data.founderEmail);
          }
        }
      })
      .catch(() => {
        if (active) setBackendOffline(true);
      });

    fetch('/api/v1/auth/demo-accounts', { cache: 'no-store' })
      .then(async (res) => {
        const ct = res.headers.get('content-type') || '';
        if (!res.ok || !ct.includes('application/json')) return null;
        return (await res.json()) as { accounts?: PublicDemoAccount[]; founderEmail?: string };
      })
      .then((data) => {
        if (!active) return;
        if (data?.accounts && Array.isArray(data.accounts)) {
          setDemoAccounts(data.accounts);
          if (data.founderEmail) {
            setFounderLabelEmail(data.founderEmail);
          }
        } else {
          const fallback = api.auth.listDemoAccounts().map((a) => ({
            userId: a.userId,
            fullName: a.fullName,
            email: a.email,
            roleLabel: a.roleLabel,
            tenantName: a.tenantName,
          }));
          setDemoAccounts(fallback);
        }
      })
      .catch(() => {
        if (!active) return;
        const fallback = api.auth.listDemoAccounts().map((a) => ({
          userId: a.userId,
          fullName: a.fullName,
          email: a.email,
          roleLabel: a.roleLabel,
          tenantName: a.tenantName,
        }));
        setDemoAccounts(fallback);
      });

    integrationsClient
      .listPublicHospitals()
      .then((list) => {
        if (!active) return;
        setPublicHospitals(list);
        if (list[0]?.id) setPortalHospitalId((prev) => prev || list[0].id);
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, []);

  const {
    register,
    handleSubmit,
    setValue,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
    defaultValues: { identifier: '', password: '' },
  });

  const onSubmit = async (data: LoginForm) => {
    setAuthError(null);
    try {
      const session = await loginAsync(data.identifier, data.password);
      pushToast({
        variant: 'success',
        title: `Welcome, ${session.userName}`,
        message: `Signed in as ${session.activeRoleName}`,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
    }
  };

  const handleDemoSignIn = async (account: PublicDemoAccount) => {
    setAuthError(null);
    setDemoLoadingEmail(account.email);
    try {
      const session = await demoLoginAsync(account.email);
      pushToast({
        variant: 'success',
        title: `Welcome, ${session.userName}`,
        message: `Signed in as ${session.activeRoleName}`,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Demo sign-in failed');
    } finally {
      setDemoLoadingEmail(null);
    }
  };

  const handleSelectLockedFounder = () => {
    setAuthMode('staff');
    setAuthError(null);
    setValue('identifier', founderLabelEmail, { shouldValidate: false });
    setValue('password', '', { shouldValidate: false });
    window.setTimeout(() => setFocus('password'), 20);
  };

  const handleFounderSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!founderStatus?.founderEmail) return;
    if (setupPassword.length < 10) {
      setAuthError('Founder password must be at least 10 characters.');
      return;
    }
    if (setupPassword !== setupConfirm) {
      setAuthError('Passwords do not match.');
      return;
    }
    setSetupBusy(true);
    try {
      const session = await setupFounderAsync(founderStatus.founderEmail, setupPassword);
      setSetupPassword('');
      setSetupConfirm('');
      pushToast({
        variant: 'success',
        title: 'Founder account secured',
        message: `Signed in as ${session.activeRoleName}`,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Founder setup failed.');
    } finally {
      setSetupBusy(false);
    }
  };

  const selectedHospital = publicHospitals.find((h) => h.id === portalHospitalId) ?? publicHospitals[0] ?? null;

  const handleOpenPatientPortal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (portalChecking) return;
    setAuthError(null);
    setPortalDenied(null);
    setShowReceptionContact(false);

    if (!portalHospitalId) {
      setAuthError('Please select a hospital to continue.');
      return;
    }

    const digitsOnly = portalMobile.replace(/\D+/g, '');
    if (portalCountryCode === '+91') {
      const normalized =
        digitsOnly.length === 12 && digitsOnly.startsWith('91')
          ? digitsOnly.slice(2)
          : digitsOnly.length === 11 && digitsOnly.startsWith('0')
            ? digitsOnly.slice(1)
            : digitsOnly;
      if (!/^[6-9]\d{9}$/.test(normalized)) {
        setAuthError('Please enter a valid 10-digit Indian mobile number.');
        return;
      }
    } else if (digitsOnly.length < 6 || digitsOnly.length > 14) {
      setAuthError('Please enter a valid mobile number.');
      return;
    }

    setPortalChecking(true);
    try {
      const result = await checkRegisteredPatientPortalAccess({
        hospitalId: portalHospitalId,
        countryCode: portalCountryCode,
        mobile: portalMobile,
      });

      if (!result.ok) {
        if (result.error.code === 'PATIENT_NOT_REGISTERED') {
          setPortalDenied({
            title: 'PATIENT NOT REGISTERED',
            message: 'Patient Not Registered. Please contact your hospital reception.',
            detail:
              'This mobile number is not eligible for Patient Portal access at this hospital. Please contact hospital reception for registration assistance.',
          });
          return;
        }
        setAuthError(result.error.message);
        return;
      }

      // Hold limited portal state strictly in memory — NO auth token or localStorage session created.
      setLimitedPortalData(result.data);
    } finally {
      setPortalChecking(false);
    }
  };

  // Restored OTP login handlers (for Full Patient Portal with records, queue, bills, Rx)
  const resetPatientOtpFlow = () => {
    setOtpStep('mobile');
    setOtpDigits(['', '', '', '', '', '']);
    setOtpChallengeId(null);
    setOtpInfoMessage(null);
    setOtpResendSeconds(0);
    setOtpExpirySeconds(0);
    setOtpSelectionToken(null);
    setOtpProfiles([]);
    setOtpSelectingPatientId(null);
    setAuthError(null);
  };

  const handleRequestOtp = async () => {
    if (otpSending) return;
    setAuthError(null);
    setOtpInfoMessage(null);
    const mobile = normalizeIndianMobileClient(otpMobile);
    if (!isValidIndianMobileClient(mobile)) {
      setAuthError('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    setOtpSending(true);
    try {
      const res = await sendPatientOtpAsync(mobile);
      setOtpMobile(mobile);
      setOtpChallengeId(res.challengeId ?? null);
      setOtpDigits(['', '', '', '', '', '']);
      setOtpInfoMessage(res.message || 'Your verification code has been sent to your registered WhatsApp number.');
      setOtpResendSeconds(res.resendCooldownSeconds ?? 60);
      setOtpExpirySeconds(res.expiresInSeconds ?? 300);
      setOtpStep('verify');
      window.setTimeout(() => otpInputRefs.current[0]?.focus(), 30);
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Verification code service is not configured right now. You can use the Patient Portal tab with your registered mobile number instead.'
      );
    } finally {
      setOtpSending(false);
    }
  };

  const handleResendOtp = async () => {
    if (otpSending || otpResendSeconds > 0) return;
    setAuthError(null);
    setOtpInfoMessage(null);
    const mobile = normalizeIndianMobileClient(otpMobile);
    if (!isValidIndianMobileClient(mobile)) {
      setAuthError('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    setOtpSending(true);
    try {
      const res = await resendPatientOtpAsync(mobile);
      setOtpChallengeId(res.challengeId ?? null);
      setOtpDigits(['', '', '', '', '', '']);
      setOtpInfoMessage(res.message || 'Your verification code has been sent to your registered WhatsApp number.');
      setOtpResendSeconds(res.resendCooldownSeconds ?? 60);
      setOtpExpirySeconds(res.expiresInSeconds ?? 300);
      window.setTimeout(() => otpInputRefs.current[0]?.focus(), 30);
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Verification code service is not configured right now. You can use the Patient Portal tab with your registered mobile number instead.'
      );
    } finally {
      setOtpSending(false);
    }
  };

  const handleOtpDigitChange = (index: number, raw: string) => {
    const digitsOnly = raw.replace(/\D/g, '');
    if (!digitsOnly) {
      setOtpDigits((prev) => {
        const next = [...prev];
        next[index] = '';
        return next;
      });
      return;
    }
    setAuthError(null);
    if (digitsOnly.length > 1) {
      const pasted = digitsOnly.slice(0, 6).split('');
      setOtpDigits((prev) => {
        const next = [...prev];
        for (let i = 0; i < 6; i += 1) next[i] = pasted[i] ?? '';
        return next;
      });
      const focusIdx = Math.min(pasted.length, 5);
      window.setTimeout(() => otpInputRefs.current[focusIdx]?.focus(), 0);
      return;
    }
    setOtpDigits((prev) => {
      const next = [...prev];
      next[index] = digitsOnly;
      return next;
    });
    if (index < 5) otpInputRefs.current[index + 1]?.focus();
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      otpInputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      e.preventDefault();
      otpInputRefs.current[index + 1]?.focus();
    } else if (e.key === 'Enter' && otpDigits.join('').length === 6) {
      e.preventDefault();
      void handleVerifyOtp();
    }
  };

  const handleOtpPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!text) return;
    e.preventDefault();
    setAuthError(null);
    setOtpDigits(Array.from({ length: 6 }, (_, i) => text[i] ?? ''));
    const focusIdx = Math.min(text.length, 5);
    window.setTimeout(() => otpInputRefs.current[focusIdx]?.focus(), 0);
  };

  const handleVerifyOtp = async () => {
    if (otpVerifying) return;
    setAuthError(null);
    const code = otpDigits.join('');
    if (!/^\d{6}$/.test(code)) {
      setAuthError('The OTP entered is incorrect.');
      return;
    }
    setOtpVerifying(true);
    try {
      const result = await verifyPatientOtpAsync({
        mobile: normalizeIndianMobileClient(otpMobile),
        otp: code,
        challengeId: otpChallengeId ?? undefined,
      });
      if (result.requiresSelection) {
        setOtpSelectionToken(result.selectionToken);
        setOtpProfiles(result.profiles);
        setOtpInfoMessage(result.message);
        setOtpStep('select_profile');
        return;
      }
      pushToast({
        variant: 'success',
        title: `Welcome, ${result.session.userName}`,
        message: result.message || 'Verification successful. Opening your Patient Portal.',
      });
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'The OTP entered is incorrect. Please try again.'
      );
    } finally {
      setOtpVerifying(false);
    }
  };

  const handleSelectPatientProfile = async (patientId: string) => {
    if (!otpSelectionToken || otpSelectingPatientId) return;
    setAuthError(null);
    setOtpSelectingPatientId(patientId);
    try {
      const result = await selectPatientProfileAsync({
        selectionToken: otpSelectionToken,
        patientId,
      });
      pushToast({
        variant: 'success',
        title: `Welcome, ${result.session.userName}`,
        message: result.message || 'Verification successful. Opening your Patient Portal.',
      });
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Your verification session has expired. Please request a new OTP.'
      );
      resetPatientOtpFlow();
    } finally {
      setOtpSelectingPatientId(null);
    }
  };

  const formatMmSs = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  if (limitedPortalData) {
    return (
      <LimitedPatientPortalView
        portalData={limitedPortalData}
        onExit={() => {
          setLimitedPortalData(null);
          setPortalDenied(null);
          setShowReceptionContact(false);
          setAuthError(null);
        }}
        onOpenOtpLogin={() => {
          setLimitedPortalData(null);
          setPortalDenied(null);
          setShowReceptionContact(false);
          setAuthError(null);
          setAuthMode('patient_otp');
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex flex-col justify-center items-center py-8 px-4 sm:px-6 lg:px-8">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Login / Registered Patient Portal / Full Patient OTP card */}
        <div className="lg:col-span-5 w-full rounded-xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm">
          <div className="flex items-center gap-3 mb-6">
            <svg className="h-10 w-10 shrink-0" viewBox="0 0 64 64" fill="none" aria-hidden="true">
              <rect width="64" height="64" rx="14" fill="#020B2D" />
              <path d="M27 15H37V27H49V37H37V49H27V37H15V27H27V15Z" fill="#12D9FF" />
            </svg>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-[#020B2D]">TAQVION HMS</h1>
              <p className="text-xs text-slate-500">Multi-Hospital Management System · India</p>
            </div>
          </div>

          <div className="flex rounded-lg bg-slate-100 p-1 mb-4 gap-1">
            <button
              type="button"
              onClick={() => {
                setAuthMode('staff');
                setAuthError(null);
                setPortalDenied(null);
                setShowReceptionContact(false);
              }}
              className={`flex-1 rounded-md py-1.5 text-[11px] font-bold cursor-pointer transition-colors ${
                authMode === 'staff' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Staff / Doctor
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('patient_portal');
                setAuthError(null);
                setPortalDenied(null);
                setShowReceptionContact(false);
              }}
              className={`flex-1 rounded-md py-1.5 text-[11px] font-bold cursor-pointer transition-colors ${
                authMode === 'patient_portal' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Patient Portal
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('patient_otp');
                setAuthError(null);
                setPortalDenied(null);
                setShowReceptionContact(false);
              }}
              className={`flex-1 rounded-md py-1.5 text-[11px] font-bold cursor-pointer transition-colors ${
                authMode === 'patient_otp' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Full Portal (OTP)
            </button>
          </div>

          <Link
            to="/book"
            className="mb-4 flex items-center justify-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 transition-colors"
          >
            Book Appointment Online →
          </Link>

          <h2 className="text-base font-bold text-[#020B2D]">
            {authMode === 'staff'
              ? 'Sign in to your workspace'
              : authMode === 'founder_setup'
                ? 'First-Time Founder Security Setup'
                : authMode === 'patient_otp'
                  ? 'Full Patient Portal (OTP Verification)'
                  : 'Patient Portal'}
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            {authMode === 'staff'
              ? 'Enter your authorized email or username and password. Data syncs securely across all your devices.'
              : authMode === 'founder_setup'
                ? `No initial founder password is configured on the server yet. Set a strong password (min 10 characters) for ${founderStatus?.founderEmail}. This setup locks immediately after completion.`
                : authMode === 'patient_otp'
                  ? 'Verify your registered mobile number with OTP to view Live Queue, Appointments, Reports, Prescriptions, Bills & Family Profiles.'
                  : 'Enter the mobile number registered with the hospital.'}
          </p>

          {backendOffline && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
              <strong className="block font-semibold">
                {backendDiagnostic && !backendDiagnostic.startsWith('HTTP 404') && !backendDiagnostic.startsWith('HTTP 200')
                  ? 'Backend server error'
                  : 'Backend server not connected'}
              </strong>
              {backendDiagnostic && !backendDiagnostic.startsWith('HTTP 404') && !backendDiagnostic.startsWith('HTTP 200') ? (
                <span>{backendDiagnostic}</span>
              ) : (
                <span>
                  This URL is only serving the frontend screens ({backendDiagnostic || 'no API response'}). Please try again shortly.
                </span>
              )}
            </div>
          )}

          {!backendOffline && founderStatus?.storageMode === 'ephemeral-tmp' && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
              <strong className="block font-semibold">Temporary storage active</strong>
              Connect a PostgreSQL database to keep accounts, passwords, and hospital data permanently synced across all devices.
            </div>
          )}

          {authError && (
            <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
              {authError}
            </div>
          )}

          {authMode === 'staff' && (
            <form onSubmit={handleSubmit(onSubmit)} className="mt-5 space-y-4">
              <Input
                label="Work Email or Username"
                type="text"
                autoComplete="username"
                placeholder="name@hospital.in"
                error={errors.identifier?.message}
                {...register('identifier')}
              />
              <Input
                label="Password"
                type="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                error={errors.password?.message}
                {...register('password')}
              />
              <Button
                type="submit"
                variant="primary"
                className="w-full"
                isLoading={isSubmitting}
                leftIcon={<KeyRound className="h-4 w-4" />}
              >
                Sign In
              </Button>

              {founderStatus?.needsSetup && (
                <div className="pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('founder_setup');
                      setAuthError(null);
                    }}
                    className="w-full flex items-center justify-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    <span>Complete First-Time Founder Setup</span>
                  </button>
                </div>
              )}
            </form>
          )}

          {authMode === 'founder_setup' && founderStatus?.needsSetup && (
            <form onSubmit={handleFounderSetup} className="mt-5 space-y-4">
              <Input
                label="Authorized Founder Email"
                type="email"
                value={founderStatus.founderEmail}
                disabled
              />
              <Input
                label="Set Founder Password (min 10 chars)"
                type="password"
                autoComplete="new-password"
                value={setupPassword}
                onChange={(e) => setSetupPassword(e.target.value)}
                placeholder="Create a strong private password"
                required
              />
              <Input
                label="Confirm Founder Password"
                type="password"
                autoComplete="new-password"
                value={setupConfirm}
                onChange={(e) => setSetupConfirm(e.target.value)}
                placeholder="Re-enter your password"
                required
              />
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setAuthMode('staff');
                    setAuthError(null);
                  }}
                >
                  Back
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  className="flex-1"
                  isLoading={setupBusy}
                  leftIcon={<ShieldCheck className="h-4 w-4" />}
                >
                  Secure &amp; Enter Console
                </Button>
              </div>
            </form>
          )}

          {authMode === 'patient_portal' && (
            <div className="mt-5 space-y-4">
              {portalDenied ? (
                <div
                  className="rounded-xl border border-red-200 bg-red-50/80 p-4 space-y-3"
                  role="alert"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="h-5 w-5 text-red-700 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <h3 className="text-sm font-bold text-red-900">{portalDenied.title}</h3>
                      <p className="text-xs font-semibold text-red-800">{portalDenied.message}</p>
                      <p className="text-[11px] text-red-700 leading-relaxed">{portalDenied.detail}</p>
                    </div>
                  </div>

                  {showReceptionContact && selectedHospital && (
                    <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-1.5 text-xs text-slate-700">
                      <p className="font-bold text-[#020B2D]">{selectedHospital.name}</p>
                      {selectedHospital.phone && (
                        <div className="flex items-center gap-1.5">
                          <Phone className="h-3.5 w-3.5 text-[#020B2D]" />
                          <a href={`tel:${selectedHospital.phone}`} className="font-semibold text-[#020B2D] hover:underline">
                            {selectedHospital.phone}
                          </a>
                        </div>
                      )}
                      {selectedHospital.email && (
                        <div className="flex items-center gap-1.5">
                          <Mail className="h-3.5 w-3.5 text-[#020B2D]" />
                          <span className="truncate">{selectedHospital.email}</span>
                        </div>
                      )}
                      {(selectedHospital.city || selectedHospital.state) && (
                        <div className="flex items-center gap-1.5">
                          <MapPin className="h-3.5 w-3.5 text-[#020B2D]" />
                          <span>{[selectedHospital.city, selectedHospital.state].filter(Boolean).join(', ')}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2 pt-1">
                    <Button
                      type="button"
                      variant="primary"
                      className="flex-1"
                      onClick={() => {
                        setPortalDenied(null);
                        setShowReceptionContact(false);
                        setAuthError(null);
                      }}
                    >
                      Try Again
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="flex-1"
                      onClick={() => setShowReceptionContact(true)}
                    >
                      Contact Hospital Reception
                    </Button>
                  </div>
                </div>
              ) : (
                <form className="space-y-4" onSubmit={(e) => void handleOpenPatientPortal(e)}>
                  {publicHospitals.length > 0 && (
                    <div>
                      <label
                        htmlFor="portal-hospital-select"
                        className="block text-xs font-semibold text-slate-700 mb-1.5"
                      >
                        Hospital
                      </label>
                      <select
                        id="portal-hospital-select"
                        value={portalHospitalId}
                        onChange={(e) => {
                          setAuthError(null);
                          setPortalHospitalId(e.target.value);
                        }}
                        className="hms-focus h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-900"
                        required
                      >
                        {publicHospitals.map((h) => (
                          <option key={h.id} value={h.id}>
                            {h.name} {h.city ? `(${h.city})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="patient-portal-mobile"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Registered Mobile Number
                    </label>
                    <div className="flex rounded-lg border border-slate-300 bg-white overflow-hidden focus-within:border-[#020B2D] focus-within:ring-2 focus-within:ring-[#12D9FF]/30 transition-shadow">
                      <select
                        aria-label="Country code"
                        value={portalCountryCode}
                        onChange={(e) => {
                          setAuthError(null);
                          setPortalCountryCode(e.target.value);
                        }}
                        className="bg-slate-50 border-r border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-700 focus:outline-none"
                      >
                        {COUNTRY_CODE_OPTIONS.map((opt) => (
                          <option key={opt.code} value={opt.code}>
                            {opt.code}
                          </option>
                        ))}
                      </select>
                      <input
                        id="patient-portal-mobile"
                        type="tel"
                        inputMode="numeric"
                        autoComplete="tel-national"
                        maxLength={15}
                        value={portalMobile}
                        onChange={(e) => {
                          setAuthError(null);
                          setPortalMobile(e.target.value.replace(/[^\d\s-]/g, ''));
                        }}
                        placeholder={portalCountryCode === '+91' ? 'Enter 10-digit mobile number' : 'Enter mobile number'}
                        className="w-full px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
                        required
                      />
                    </div>
                  </div>

                  <Button
                    type="submit"
                    variant="primary"
                    className="w-full"
                    isLoading={portalChecking}
                    disabled={portalChecking}
                  >
                    {portalChecking ? 'Checking registration...' : 'OPEN PATIENT PORTAL'}
                  </Button>

                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Only patients registered by the hospital, doctor or reception can access this portal. No OTP or password is required for this limited portal view.
                  </p>
                </form>
              )}
            </div>
          )}

          {authMode === 'patient_otp' && (
            <div className="mt-5 space-y-4">
              {otpStep === 'mobile' && (
                <form
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleRequestOtp();
                  }}
                >
                  <div>
                    <label
                      htmlFor="patient-otp-mobile"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      10-Digit Registered Mobile Number
                    </label>
                    <div className="flex rounded-lg border border-slate-300 bg-white overflow-hidden focus-within:border-[#020B2D] focus-within:ring-2 focus-within:ring-[#12D9FF]/30 transition-shadow">
                      <span
                        className="inline-flex items-center px-3 bg-slate-50 border-r border-slate-200 text-xs font-semibold text-slate-700 select-none"
                        aria-hidden="true"
                      >
                        +91
                      </span>
                      <input
                        id="patient-otp-mobile"
                        type="tel"
                        inputMode="numeric"
                        autoComplete="tel-national"
                        maxLength={10}
                        value={otpMobile}
                        onChange={(e) => {
                          setAuthError(null);
                          setOtpMobile(normalizeIndianMobileClient(e.target.value));
                        }}
                        placeholder="Enter 10-digit mobile number"
                        className="w-full px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
                        aria-label="10-digit registered Indian mobile number"
                        required
                      />
                    </div>
                  </div>
                  <Button
                    type="submit"
                    variant="primary"
                    className="w-full"
                    isLoading={otpSending}
                    disabled={otpSending}
                    leftIcon={!otpSending ? <MessageCircle className="h-4 w-4" /> : undefined}
                  >
                    {otpSending ? 'Sending OTP...' : 'Send OTP on WhatsApp'}
                  </Button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthError(null);
                      setAuthMode('patient_portal');
                    }}
                    className="w-full text-center text-[11px] font-semibold text-[#020B2D] underline hover:text-cyan-700 cursor-pointer"
                  >
                    No OTP configured? Open Patient Portal with registered mobile →
                  </button>
                </form>
              )}

              {otpStep === 'verify' && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs text-slate-700">
                      {otpInfoMessage && (
                        <p className="font-semibold text-emerald-800">{otpInfoMessage}</p>
                      )}
                      <p className="mt-1 text-slate-600">
                        Number: <span className="font-mono font-semibold text-slate-900">+91 {otpMobile}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={resetPatientOtpFlow}
                      className="shrink-0 text-[11px] font-semibold text-[#020B2D] underline hover:text-cyan-700 cursor-pointer"
                    >
                      Edit mobile
                    </button>
                  </div>

                  <div>
                    <span className="block text-xs font-semibold text-slate-700 mb-2">
                      Enter 6-Digit Verification Code
                    </span>
                    <div
                      className="grid grid-cols-6 gap-2"
                      role="group"
                      aria-label="6-digit verification code"
                    >
                      {otpDigits.map((digit, index) => (
                        <input
                          key={index}
                          ref={(el) => {
                            otpInputRefs.current[index] = el;
                          }}
                          type="text"
                          inputMode="numeric"
                          pattern="\d*"
                          maxLength={6}
                          autoComplete={index === 0 ? 'one-time-code' : 'off'}
                          aria-label={`Digit ${index + 1} of 6`}
                          value={digit}
                          onChange={(e) => handleOtpDigitChange(index, e.target.value)}
                          onKeyDown={(e) => handleOtpKeyDown(index, e)}
                          onPaste={handleOtpPaste}
                          className="h-11 w-full rounded-lg border border-slate-300 bg-white text-center text-base font-bold font-mono text-[#020B2D] focus:border-[#020B2D] focus:outline-none focus:ring-2 focus:ring-[#12D9FF]/40"
                        />
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-600">
                    <span>
                      {otpExpirySeconds > 0
                        ? `OTP expires in ${formatMmSs(otpExpirySeconds)}`
                        : 'Your OTP has expired. Please request a new OTP.'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleResendOtp()}
                      disabled={otpResendSeconds > 0 || otpSending}
                      className={`font-semibold ${
                        otpResendSeconds > 0 || otpSending
                          ? 'text-slate-400 cursor-not-allowed'
                          : 'text-[#020B2D] underline hover:text-cyan-700 cursor-pointer'
                      }`}
                    >
                      {otpResendSeconds > 0 ? `Resend OTP in ${otpResendSeconds}s` : 'Resend OTP'}
                    </button>
                  </div>

                  <Button
                    type="button"
                    variant="primary"
                    className="w-full"
                    isLoading={otpVerifying}
                    disabled={otpVerifying || otpDigits.join('').length !== 6}
                    onClick={() => void handleVerifyOtp()}
                  >
                    {otpVerifying ? 'Verifying...' : 'Verify & Open Full Patient Portal'}
                  </Button>
                </div>
              )}

              {otpStep === 'select_profile' && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <div>
                    <h3 className="text-xs font-bold text-[#020B2D]">Select Patient Profile</h3>
                    <p className="mt-0.5 text-[11px] text-slate-600">
                      {otpInfoMessage || 'Multiple patient profiles are registered with this mobile number.'}
                    </p>
                  </div>
                  <div className="space-y-2">
                    {otpProfiles.map((profile) => (
                      <button
                        key={profile.patientId}
                        type="button"
                        disabled={Boolean(otpSelectingPatientId)}
                        onClick={() => void handleSelectPatientProfile(profile.patientId)}
                        className="w-full text-left rounded-lg border border-slate-200 bg-white px-3 py-2.5 hover:border-[#020B2D] hover:bg-cyan-50/40 transition-colors cursor-pointer disabled:opacity-60"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#020B2D]">{profile.fullName}</span>
                          <span className="text-[11px] font-medium text-slate-500">
                            {profile.relationLabel} · {profile.ageYears}y
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-600">
                          UHID: <span className="font-mono">{profile.uhid}</span> · {profile.hospitalName}
                        </div>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={resetPatientOtpFlow}
                    className="w-full text-center text-[11px] font-semibold text-slate-600 underline hover:text-[#020B2D] cursor-pointer"
                  >
                    Use a different mobile number
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="mt-5">
            <PWAInstallButton />
          </div>

          <div className="mt-6 border-t border-slate-200 pt-4 text-[11px] text-slate-500 flex items-center justify-between gap-2">
            <span>TAQVION AI &amp; TECHNOLOGY AGENCY</span>
            <span className="inline-flex items-center gap-1 text-[#020B2D] font-medium">
              <ShieldCheck className="h-3.5 w-3.5" />
              Protected Access
            </span>
          </div>
        </div>

        {/* Right: Hospital Staff Demo Panel + Locked Founder Console Card */}
        <div className="lg:col-span-7 w-full rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-bold text-[#020B2D]">Staff demo accounts (one per role)</h2>
              <p className="text-xs text-slate-600">
                Explore hospital staff workflows with live multi-device sync. Platform Super Admin stays locked for the founder only.
              </p>
            </div>
          </div>

          {/* Locked Platform Super Admin card */}
          <button
            type="button"
            onClick={handleSelectLockedFounder}
            className="w-full mb-4 rounded-xl border-2 border-[#020B2D]/20 bg-[#020B2D] p-4 text-left text-white transition-colors hover:bg-[#09184a] cursor-pointer"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#12D9FF]/15 text-[#12D9FF]">
                  <Lock className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold tracking-tight">Platform Super Admin</span>
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-400/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                      <Lock className="h-2.5 w-2.5" />
                      Locked · Founder Only
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-300 truncate">{founderLabelEmail}</p>
                </div>
              </div>
              <span className="shrink-0 rounded-md border border-white/20 px-2.5 py-1 text-[11px] font-semibold text-white">
                Enter Password
              </span>
            </div>
          </button>

          {/* Hospital staff role demo buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {demoAccounts.map((acc) => {
              const isLoading = demoLoadingEmail === acc.email;
              return (
                <button
                  key={acc.userId}
                  type="button"
                  disabled={Boolean(demoLoadingEmail)}
                  onClick={() => void handleDemoSignIn(acc)}
                  className="group rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-left transition-colors hover:border-[#020B2D] hover:bg-white disabled:opacity-60 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#020B2D] truncate">{acc.roleLabel}</span>
                    {isLoading ? (
                      <span className="text-[10px] font-semibold text-slate-500 shrink-0">Signing in…</span>
                    ) : (
                      <Building2 className="h-3.5 w-3.5 shrink-0 text-slate-400 group-hover:text-[#020B2D]" />
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-700 truncate">{acc.fullName}</p>
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="truncate">{acc.email}</span>
                    <span className="shrink-0 font-medium text-slate-400">{acc.tenantName}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {demoAccounts.length === 0 && (
            <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
              Hospital demo accounts are currently unavailable. Use your email and password to sign in.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
