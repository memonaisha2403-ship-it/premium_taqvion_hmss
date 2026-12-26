import { useEffect, useState } from 'react';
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
  Phone,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../../api';
import { integrationsClient, type PublicHospitalSummary } from '../../api/integrationsClient';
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
  const loginPatientPortalAsync = useAuthStore((s) => s.loginPatientPortalAsync);
  const pushToast = useToastStore((s) => s.push);

  const [authMode, setAuthMode] = useState<'staff' | 'patient_portal' | 'founder_setup'>('staff');
  const [authError, setAuthError] = useState<string | null>(null);
  const [demoLoadingEmail, setDemoLoadingEmail] = useState<string | null>(null);

  // Registered patient non-OTP sign-in state (requires hospital + registered mobile + UHID or Date of Birth)
  const [publicHospitals, setPublicHospitals] = useState<PublicHospitalSummary[]>([]);
  const [portalHospitalId, setPortalHospitalId] = useState('');
  const [portalCountryCode, setPortalCountryCode] = useState('+91');
  const [portalMobile, setPortalMobile] = useState('');
  const [verifyMethod, setVerifyMethod] = useState<'uhid' | 'dob'>('uhid');
  const [portalUhid, setPortalUhid] = useState('');
  const [portalDob, setPortalDob] = useState('');
  const [portalChecking, setPortalChecking] = useState(false);
  const [portalDenied, setPortalDenied] = useState<{ title: string; message: string; detail: string } | null>(null);
  const [showReceptionContact, setShowReceptionContact] = useState(false);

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

    if (verifyMethod === 'uhid' && !portalUhid.trim()) {
      setAuthError('Please enter your hospital UHID to verify your identity.');
      return;
    }
    if (verifyMethod === 'dob' && !portalDob.trim()) {
      setAuthError('Please enter your Date of Birth to verify your identity.');
      return;
    }

    setPortalChecking(true);
    try {
      const result = await loginPatientPortalAsync({
        hospitalId: portalHospitalId,
        countryCode: portalCountryCode,
        mobile: portalMobile,
        uhid: verifyMethod === 'uhid' ? portalUhid.trim() : undefined,
        dob: verifyMethod === 'dob' ? portalDob.trim() : undefined,
      });

      if (!result.ok) {
        if (result.code === 'PATIENT_NOT_REGISTERED') {
          setPortalDenied({
            title: 'PATIENT NOT REGISTERED',
            message: 'Patient not registered with this hospital. Please contact hospital reception.',
            detail:
              'This mobile number is not registered at this hospital. Please contact hospital reception for registration assistance.',
          });
          return;
        }
        if (result.code === 'UHID_REQUIRED') {
          setVerifyMethod('uhid');
        }
        setAuthError(result.message);
        return;
      }

      pushToast({
        variant: 'success',
        title: 'Signed in to Patient Portal',
        message: result.message,
      });
    } finally {
      setPortalChecking(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex flex-col justify-center items-center py-8 px-4 sm:px-6 lg:px-8">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Staff / Doctor or Registered Patient Portal Sign-In card */}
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
              className={`flex-1 rounded-md py-1.5 text-xs font-bold cursor-pointer transition-colors ${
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
              className={`flex-1 rounded-md py-1.5 text-xs font-bold cursor-pointer transition-colors ${
                authMode === 'patient_portal' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Patient Portal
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
                : 'Patient & Family Health Portal'}
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            {authMode === 'staff'
              ? 'Enter your authorized email or username and password. Data syncs securely across all your devices.'
              : authMode === 'founder_setup'
                ? `No initial founder password is configured on the server yet. Set a strong password (min 10 characters) for ${founderStatus?.founderEmail}. This setup locks immediately after completion.`
                : 'Registered patients can sign in with their hospital mobile number and UHID or Date of Birth. No OTP required.'}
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

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="block text-xs font-semibold text-slate-700">
                        Verify Identity
                      </span>
                      <div className="flex rounded-md bg-slate-100 p-0.5 text-[11px] font-semibold">
                        <button
                          type="button"
                          onClick={() => {
                            setAuthError(null);
                            setVerifyMethod('uhid');
                          }}
                          className={`px-2 py-0.5 rounded cursor-pointer ${
                            verifyMethod === 'uhid' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                          }`}
                        >
                          UHID
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAuthError(null);
                            setVerifyMethod('dob');
                          }}
                          className={`px-2 py-0.5 rounded cursor-pointer ${
                            verifyMethod === 'dob' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                          }`}
                        >
                          Date of Birth
                        </button>
                      </div>
                    </div>

                    {verifyMethod === 'uhid' ? (
                      <input
                        id="patient-portal-uhid"
                        type="text"
                        autoComplete="off"
                        value={portalUhid}
                        onChange={(e) => {
                          setAuthError(null);
                          setPortalUhid(e.target.value);
                        }}
                        placeholder="e.g. AHM/2026-27/00001"
                        aria-label="Hospital UHID"
                        className="hms-focus h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400"
                        required
                      />
                    ) : (
                      <input
                        id="patient-portal-dob"
                        type="date"
                        value={portalDob}
                        onChange={(e) => {
                          setAuthError(null);
                          setPortalDob(e.target.value);
                        }}
                        aria-label="Date of Birth"
                        className="hms-focus h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                        required
                      />
                    )}
                  </div>

                  <Button
                    type="submit"
                    variant="primary"
                    className="w-full"
                    isLoading={portalChecking}
                    disabled={portalChecking}
                  >
                    {portalChecking ? 'Verifying patient record...' : 'OPEN PATIENT PORTAL'}
                  </Button>

                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Only patients registered by the hospital, doctor, or reception can access the portal. Both your registered mobile number and UHID or Date of Birth are verified to protect your medical records.
                  </p>
                </form>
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
