import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Building2, KeyRound, Lock, MessageCircle, ShieldCheck } from 'lucide-react';
import { api } from '../../api';
import { integrationsClient, type PublicHospitalSummary } from '../../api/integrationsClient';
import {
  isValidIndianMobileClient,
  normalizeIndianMobileClient,
  type PatientOtpProfileOption,
} from '../../api/patientOtpClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { Button, Input } from '../../components/ui';
import { PWAInstallButton } from '../../components/layout/PWAInstallButton';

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

export function LoginPage() {
  const loginAsync = useAuthStore((s) => s.loginAsync);
  const demoLoginAsync = useAuthStore((s) => s.demoLoginAsync);
  const setupFounderAsync = useAuthStore((s) => s.setupFounderAsync);
  const sendPatientOtpAsync = useAuthStore((s) => s.sendPatientOtpAsync);
  const resendPatientOtpAsync = useAuthStore((s) => s.resendPatientOtpAsync);
  const verifyPatientOtpAsync = useAuthStore((s) => s.verifyPatientOtpAsync);
  const selectPatientProfileAsync = useAuthStore((s) => s.selectPatientProfileAsync);
  const pushToast = useToastStore((s) => s.push);

  const [authMode, setAuthMode] = useState<'staff' | 'patient_otp' | 'patient_register' | 'founder_setup'>('staff');
  const [authError, setAuthError] = useState<string | null>(null);
  const [demoLoadingEmail, setDemoLoadingEmail] = useState<string | null>(null);

  // Patient self-registration state
  const [publicHospitals, setPublicHospitals] = useState<PublicHospitalSummary[]>([]);
  const [regHospitalId, setRegHospitalId] = useState('');
  const [regName, setRegName] = useState('');
  const [regMobile, setRegMobile] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regAge, setRegAge] = useState('30');
  const [regGender, setRegGender] = useState<'male' | 'female' | 'other'>('male');
  const [regBusy, setRegBusy] = useState(false);

  // First-run founder setup status (only active when backend reports FOUNDER_INITIAL_PASSWORD is unset and unclaimed)
  const [founderStatus, setFounderStatus] = useState<FounderStatus | null>(null);
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [setupBusy, setSetupBusy] = useState(false);

  // Server-provided hospital-only demo accounts (no Platform Super Admin, no passwords exposed)
  const [demoAccounts, setDemoAccounts] = useState<PublicDemoAccount[]>([]);
  const [founderLabelEmail, setFounderLabelEmail] = useState('taqvion91@gmail.com');
  const [backendOffline, setBackendOffline] = useState(false);
  const [backendDiagnostic, setBackendDiagnostic] = useState<string | null>(null);

  // Patient Portal real SMS OTP state (no demo OTP codes or pre-verification PII)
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
        if (list[0]?.id) setRegHospitalId((prev) => prev || list[0].id);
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
          : 'WhatsApp verification service is currently unavailable. Please contact the hospital.'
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
          : 'WhatsApp verification service is currently unavailable. Please contact the hospital.'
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
        for (let i = 0; i < 6; i += 1) {
          next[i] = pasted[i] ?? '';
        }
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
    if (index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    }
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

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex flex-col justify-center items-center py-8 px-4 sm:px-6 lg:px-8">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Login card */}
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

          <div className="flex rounded-lg bg-slate-100 p-1 mb-5 gap-1">
            <button
              type="button"
              onClick={() => {
                setAuthMode('staff');
                setAuthError(null);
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
                setAuthMode('patient_otp');
                setAuthError(null);
              }}
              className={`flex-1 rounded-md py-1.5 text-[11px] font-bold cursor-pointer transition-colors ${
                authMode === 'patient_otp' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Patient OTP
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('patient_register');
                setAuthError(null);
              }}
              className={`flex-1 rounded-md py-1.5 text-[11px] font-bold cursor-pointer transition-colors ${
                authMode === 'patient_register' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Patient Register
            </button>
          </div>

          <Link
            to="/book"
            className="mb-4 flex items-center justify-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 transition-colors"
          >
            Book Appointment (No Account Required) →
          </Link>

          <h2 className="text-base font-bold text-[#020B2D]">
            {authMode === 'staff'
              ? 'Sign in to your workspace'
              : authMode === 'founder_setup'
                ? 'First-Time Founder Security Setup'
                : authMode === 'patient_register'
                  ? 'Create Patient Portal Account'
                  : 'Patient Portal OTP Login'}
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            {authMode === 'staff'
              ? 'Enter your authorized email or username and password. Data syncs securely across all your devices.'
              : authMode === 'founder_setup'
                ? `No initial founder password is configured on the server yet. Set a strong password (min 10 characters) for ${founderStatus?.founderEmail}. This setup locks immediately after completion.`
                : authMode === 'patient_register'
                  ? 'Register under your hospital to book consultations, track the live waiting room, join Google Meet calls, and view prescriptions.'
                  : 'Receive your verification code on WhatsApp.'}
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
                  This URL is only serving the frontend screens ({backendDiagnostic || 'no API response'}). Confirm <span className="font-mono">api/index.ts</span> is in your GitHub repo and redeploy on Vercel.
                </span>
              )}
            </div>
          )}

          {!backendOffline && founderStatus?.storageMode === 'ephemeral-tmp' && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
              <strong className="block font-semibold">Temporary storage active</strong>
              Connect a PostgreSQL database (Vercel Storage → Neon Postgres) to keep accounts, passwords, and hospital data permanently synced across all devices.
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
                      Edit mobile number
                    </button>
                  </div>

                  <div>
                    <span className="block text-xs font-semibold text-slate-700 mb-2">
                      Enter 6-Digit Verification Code
                    </span>
                    <div
                      className="grid grid-cols-6 gap-2"
                      role="group"
                      aria-label="6-digit SMS verification code"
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
                    {otpVerifying ? 'Verifying...' : 'Verify & Open Patient Portal'}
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

          {authMode === 'patient_register' && (
            <form
              className="mt-5 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                setAuthError(null);
                setRegBusy(true);
                try {
                  await integrationsClient.registerPatientAccount({
                    hospitalId: regHospitalId,
                    fullName: regName.trim(),
                    mobile: regMobile.trim(),
                    email: regEmail.trim(),
                    password: regPassword,
                    gender: regGender,
                    ageYears: Number(regAge) || 30,
                  });
                  const session = await loginAsync(regEmail.trim(), regPassword);
                  pushToast({
                    variant: 'success',
                    title: `Welcome, ${session.userName}`,
                    message: 'Patient Portal account created successfully.',
                  });
                } catch (err) {
                  setAuthError(err instanceof Error ? err.message : 'Registration failed');
                } finally {
                  setRegBusy(false);
                }
              }}
            >
              <div>
                <label className="block text-xs font-semibold text-[#020B2D] mb-1">Select Hospital</label>
                <select
                  value={regHospitalId}
                  onChange={(e) => setRegHospitalId(e.target.value)}
                  className="hms-focus h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                  required
                >
                  {publicHospitals.length === 0 && <option value="">Loading hospitals...</option>}
                  {publicHospitals.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} {h.city ? `(${h.city})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <Input label="Full Name" value={regName} onChange={(e) => setRegName(e.target.value)} required />
              <div className="grid grid-cols-2 gap-2.5">
                <Input label="10-Digit Mobile" value={regMobile} onChange={(e) => setRegMobile(e.target.value)} inputMode="numeric" maxLength={10} required />
                <Input label="Age (Years)" type="number" min={0} max={125} value={regAge} onChange={(e) => setRegAge(e.target.value)} required />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-[#020B2D] mb-1">Gender</label>
                  <select
                    value={regGender}
                    onChange={(e) => setRegGender(e.target.value as 'male' | 'female' | 'other')}
                    className="hms-focus h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                  >
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <Input label="Email Address" type="email" value={regEmail} onChange={(e) => setRegEmail(e.target.value)} required />
              </div>
              <Input label="Password (min 8 chars)" type="password" value={regPassword} onChange={(e) => setRegPassword(e.target.value)} required />
              <Button type="submit" variant="primary" className="w-full" isLoading={regBusy}>
                Register &amp; Open Patient Portal
              </Button>
            </form>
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

        {/* Right: Hospital Demo Panel + Locked Founder Console Card */}
        <div className="lg:col-span-7 w-full rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-bold text-[#020B2D]">Demo accounts (one per role)</h2>
              <p className="text-xs text-slate-600">
                Explore hospital workflows instantly with live multi-device sync. Platform Super Admin stays locked for the founder only.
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

          {/* Hospital role demo buttons */}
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
