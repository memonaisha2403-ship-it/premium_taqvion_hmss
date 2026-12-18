import { useNavigate } from 'react-router-dom';
import { ShieldOff } from 'lucide-react';
import { useAuthStore } from '../../store/useAuthStore';
import { Button } from '../../components/ui';

export function NoAccessPage({ requiredPermission }: { requiredPermission?: string }) {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);

  return (
    <div className="mx-auto max-w-lg rounded-xl border border-red-200 bg-white p-8 text-center mt-8">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-50 text-red-700 mb-4">
        <ShieldOff className="h-6 w-6" />
      </div>
      <h1 className="text-lg font-bold text-[#020B2D]">Access Denied (403)</h1>
      <p className="mt-2 text-sm text-slate-600">
        Your current role <strong>{session?.activeRoleName ?? 'Unknown'}</strong> does not have
        permission to access this screen.
      </p>
      {requiredPermission && (
        <p className="mt-2 font-mono text-xs text-slate-500">
          Required permission: {requiredPermission}
        </p>
      )}
      <div className="mt-6 flex justify-center gap-3">
        <Button variant="primary" onClick={() => navigate('/')}>
          Return to Home Dashboard
        </Button>
      </div>
    </div>
  );
}
