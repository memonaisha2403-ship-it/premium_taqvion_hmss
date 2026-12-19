import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { Button, Input } from '../../components/ui';
import { PWAInstallButton } from '../../components/layout/PWAInstallButton';

const loginSchema = z.object({
  email: z.string().email('Enter a valid work email address'),
  password: z.string().min(3, 'Enter your password'),
});

type LoginForm = z.infer<typeof loginSchema>;

export function LoginPage() {
  const loginAsync = useAuthStore((s) => s.loginAsync);
  const loginPatientOtp = useAuthStore((s) => s.loginPatientOtp);
  const pushToast = useToastStore((s) => s.push);
  const [authMode, setAuthMode] = useState<'staff' | 'patient_otp'>('staff');
  const [authError, setAuthError] = useState<string | null>(null);

  // Patient OTP state
  const [otpMobile, setOtpMobile] = useState('9825099001');
  const [otpCode, setOtpCode] = useState('');
  const [otpChallenge, setOtpChallenge] = useState<{ demoOtpCode: string; patientName: string; uhid: string } | null>(null);

  const demoAccounts = useMemo(() => api.auth.listDemoAccounts(), []);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: 'admin@arogyacare.in', password: 'demo123' },
  });

  const onSubmit = async (data: LoginForm) => {
    setAuthError(null);
    try {
      const session = await loginAsync(data.email, data.password);
      pushToast({
        variant: 'success',
        title: `Welcome, ${session.userName}`,
        message: `Signed in as ${session.activeRoleName}`,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
    }
  };

  const quickSignIn = async (email: string, passwordDemo: string) => {
    setValue('email', email);
    setValue('password', passwordDemo);
    setAuthError(null);
    try {
      const session = await loginAsync(email, passwordDemo);
      pushToast({
        variant: 'success',
        title: `Signed in as ${session.activeRoleName}`,
        message: session.userName,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
    }
  };

  const handleRequestOtp = () => {
    setAuthError(null);
    try {
      const res = api.patientPortal.requestDemoOtp(otpMobile);
      setOtpChallenge(res);
      setOtpCode(res.demoOtpCode);
      pushToast({
        variant: 'info',
        title: `Demo OTP Sent: ${res.demoOtpCode}`,
        message: `Patient: ${res.patientName} (${res.uhid})`,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'OTP request failed');
    }
  };

  const handleVerifyOtp = () => {
    setAuthError(null);
    try {
      const sess = loginPatientOtp(otpMobile, otpCode);
      pushToast({
        variant: 'success',
        title: `Welcome, ${sess.userName}`,
        message: 'Signed in to Patient Portal PWA',
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'OTP verification failed');
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex flex-col justify-center py-8 px-4 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Login Form */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 sm:p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3 mb-5">
              <svg className="h-9 w-9 shrink-0" viewBox="0 0 64 64" fill="none" aria-hidden="true">
                <rect width="64" height="64" rx="14" fill="#020B2D" />
                <path d="M27 15H37V27H49V37H37V49H27V37H15V27H27V15Z" fill="#12D9FF" />
              </svg>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[#020B2D]">TAQVION HMS</h1>
                <p className="text-xs text-slate-500">Multi-Hospital Management System · India</p>
              </div>
            </div>

            <div className="flex rounded-lg bg-slate-100 p-1 mb-4">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('staff');
                  setAuthError(null);
                }}
                className={`flex-1 rounded-md py-1.5 text-xs font-bold cursor-pointer ${
                  authMode === 'staff' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                }`}
              >
                Staff Workspace
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('patient_otp');
                  setAuthError(null);
                }}
                className={`flex-1 rounded-md py-1.5 text-xs font-bold cursor-pointer ${
                  authMode === 'patient_otp' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                }`}
              >
                Patient Mobile OTP
              </button>
            </div>

            <h2 className="text-base font-bold text-[#020B2D]">
              {authMode === 'staff' ? 'Sign in to your workspace' : 'Patient Portal Demo OTP Login'}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {authMode === 'staff'
                ? 'All actions are tenant-scoped, RBAC-checked, and logged in IST. Sessions lock after 15 minutes idle.'
                : 'Enter registered mobile number (demo: 9825099001 for Aarav Vyas & family) to sign in via OTP.'}
            </p>

            {authError && (
              <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
                {authError}
              </div>
            )}

            {authMode === 'staff' ? (
              <form onSubmit={handleSubmit(onSubmit)} className="mt-5 space-y-4">
                <Input
                  label="Work Email"
                  type="email"
                  autoComplete="username"
                  error={errors.email?.message}
                  {...register('email')}
                />
                <Input
                  label="Password"
                  type="password"
                  autoComplete="current-password"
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
              </form>
            ) : (
              <div className="mt-5 space-y-4">
                <Input
                  label="10-Digit Mobile Number"
                  value={otpMobile}
                  onChange={(e) => setOtpMobile(e.target.value)}
                  placeholder="9825099001"
                />
                <Button type="button" variant="outline" className="w-full" onClick={handleRequestOtp}>
                  Send Demo OTP
                </Button>
                {otpChallenge && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-2">
                    <div>
                      Demo OTP for <strong>{otpChallenge.patientName}</strong> ({otpChallenge.uhid}):{' '}
                      <code className="font-mono font-bold">{otpChallenge.demoOtpCode}</code>
                    </div>
                    <Input
                      label="Enter 6-Digit OTP"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="482910"
                    />
                    <Button type="button" variant="primary" className="w-full" onClick={handleVerifyOtp}>
                      Verify &amp; Open Patient Portal
                    </Button>
                  </div>
                )}
              </div>
            )}

            <div className="mt-4">
              <PWAInstallButton />
            </div>
          </div>

          <div className="mt-6 border-t border-slate-200 pt-4 text-[11px] text-slate-500 flex items-center justify-between gap-2">
            <span>TAQVION AI &amp; TECHNOLOGY AGENCY</span>
            <span className="inline-flex items-center gap-1 text-[#020B2D] font-medium">
              <ShieldCheck className="h-3.5 w-3.5" />
              ABDM-ready fields
            </span>
          </div>
        </div>

        {/* Right: Demo Accounts Panel */}
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 mb-4">
            <div>
              <h2 className="text-sm font-bold text-[#020B2D]">Demo accounts (one per role)</h2>
              <p className="text-xs text-slate-500">
                Click any account to sign in immediately. Demo password:{' '}
                <code className="font-mono font-semibold text-[#020B2D]">demo123</code>
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 overflow-y-auto max-h-[430px] pr-1">
            {demoAccounts.map((acc) => (
              <button
                key={acc.userId}
                type="button"
                onClick={() => quickSignIn(acc.email, acc.passwordDemo)}
                className="hms-focus flex flex-col justify-between rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-left hover:border-[#020B2D] hover:bg-white transition-colors cursor-pointer"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-bold text-[#020B2D]">{acc.roleLabel}</span>
                  <span className="text-[10px] font-medium text-slate-500 shrink-0">
                    {acc.tenantName}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-700">{acc.fullName}</div>
                <div className="mt-1 font-mono text-[11px] text-slate-500 truncate">{acc.email}</div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
