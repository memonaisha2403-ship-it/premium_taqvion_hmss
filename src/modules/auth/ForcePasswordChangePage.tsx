import { useState } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { Button, Input } from '../../components/ui';

export function ForcePasswordChangePage() {
  const session = useAuthStore((s) => s.session)!;
  const changePasswordAsync = useAuthStore((s) => s.changePasswordAsync);
  const logout = useAuthStore((s) => s.logout);
  const pushToast = useToastStore((s) => s.push);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await changePasswordAsync('', newPassword);
      pushToast({
        variant: 'success',
        title: 'Password updated',
        message: 'Your account is now secured.',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#020B2D] text-[#12D9FF]">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-[#020B2D]">Set Your Permanent Password</h1>
            <p className="text-xs text-slate-600">{session.userEmail}</p>
          </div>
        </div>

        <p className="text-xs text-slate-600">
          For security, please replace your initial password before accessing the HMS workspace.
        </p>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <Input
            label="New Password (min 8 characters)"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
          />
          <Input
            label="Confirm New Password"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
          />
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={() => logout('Cancelled first-time password change')}>
              Sign Out
            </Button>
            <Button
              type="submit"
              variant="primary"
              className="flex-1"
              isLoading={busy}
              leftIcon={<ShieldCheck className="h-4 w-4" />}
            >
              Update Password &amp; Continue
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
