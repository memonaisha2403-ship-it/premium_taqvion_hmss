import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Eye,
  EyeOff,
  HelpCircle,
  Lock,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '../../components/ui';
import { DemoApiError } from '../../api/demoAccessClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';

export function DemoLoginPage() {
  const navigate = useNavigate();
  const demoCredentialLoginAsync = useAuthStore((s) => s.demoCredentialLoginAsync);
  const pushToast = useToastStore((s) => s.push);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !password) {
      setErrorMsg('Please enter your demo email address and password.');
      return;
    }

    setSubmitting(true);
    try {
      const { session, landingRoute } = await demoCredentialLoginAsync(trimmedEmail, password);
      pushToast({
        variant: 'success',
        title: `Welcome, ${session.demoClientName || session.userName}`,
        message: 'Entered the isolated TAQVION HMS Demo Environment.',
      });
      navigate(landingRoute || '/demo/panels', { replace: true });
    } catch (err) {
      if (err instanceof DemoApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(
          err instanceof Error ? err.message : 'Unable to sign in right now. Please try again.'
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-4">
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-[#020B2D] transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to website</span>
          </Link>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="bg-[#020B2D] px-6 py-6 text-white">
            <div className="flex items-center gap-3 mb-4">
              <svg className="h-10 w-10 shrink-0" viewBox="0 0 64 64" fill="none" aria-hidden="true">
                <rect width="64" height="64" rx="14" fill="#09184a" stroke="#12D9FF" strokeOpacity="0.35" strokeWidth="2" />
                <path d="M27 15H37V27H49V37H37V49H27V37H15V27H27V15Z" fill="#12D9FF" />
              </svg>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-[#12D9FF]">
                  TAQVION HMS · Demo Environment
                </p>
                <h1 className="text-xl font-bold tracking-tight text-white">Explore TAQVION HMS</h1>
              </div>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Enter the demo credentials provided by our team to explore the Hospital Management System.
            </p>
          </div>

          <div className="p-6">
            {errorMsg && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
              >
                <AlertCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              <div>
                <label
                  htmlFor="demo-login-email"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Email address
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="demo-login-email"
                    type="email"
                    autoComplete="username"
                    required
                    value={email}
                    onChange={(e) => {
                      setErrorMsg(null);
                      setEmail(e.target.value);
                    }}
                    placeholder="client@organization.com"
                    className="hms-focus h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="demo-login-password"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="demo-login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => {
                      setErrorMsg(null);
                      setPassword(e.target.value);
                    }}
                    placeholder="Enter your demo password"
                    className="hms-focus h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-10 text-sm text-slate-900 placeholder:text-slate-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-[#020B2D] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                className="w-full"
                isLoading={submitting}
                leftIcon={<ShieldCheck className="h-4 w-4" />}
              >
                Login
              </Button>
            </form>

            <div className="mt-4 flex items-center justify-between gap-2 text-xs">
              <button
                type="button"
                onClick={() => setShowHelp((v) => !v)}
                className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-[#020B2D] cursor-pointer"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                <span>Forgot password / Contact Admin</span>
              </button>
              <Link
                to="/login"
                className="font-semibold text-[#020B2D] hover:underline"
              >
                Hospital Login
              </Link>
            </div>

            {showHelp && (
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-600 leading-relaxed">
                <p className="font-semibold text-[#020B2D] mb-1">Need demo access or a password reset?</p>
                <p>
                  Demo credentials are issued privately by the TAQVION HMS team. To request new credentials,
                  extend an expired demo, or reset your password, please contact your TAQVION administrator
                  directly at <span className="font-semibold text-[#020B2D]">tacvnhms.site</span>.
                </p>
              </div>
            )}

            <div className="mt-5 border-t border-slate-200 pt-4 text-[11px] text-slate-500 flex items-center justify-between gap-2">
              <span>Isolated synthetic demo data only</span>
              <span className="inline-flex items-center gap-1 font-medium text-[#020B2D]">
                <Lock className="h-3 w-3" />
                Invite-Only
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
