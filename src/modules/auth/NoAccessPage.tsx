import { useNavigate } from 'react-router-dom';
import { ShieldOff } from 'lucide-react';
import { useAuthStore } from '../../store/useAuthStore';
import { Button } from '../../components/ui';

export function NoAccessPage({ requiredPermission }: { requiredPermission?: string }) {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);
  const isPatient = session?.activeRoleId === 'patient_portal';
  const isAdmin =
    session?.activeRoleId === 'hospital_admin' ||
    session?.activeRoleId === 'hospital_owner' ||
    session?.activeRoleId === 'super_admin';

  const fallbackPath = isPatient ? '/portal' : '/';
  const fallbackLabel = isPatient ? 'Go to Patient Portal' : 'Return to Home Dashboard';

  return (
    <div className="mx-auto max-w-lg rounded-xl border border-slate-200 bg-white p-8 text-center mt-8 shadow-sm">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-amber-50 text-amber-700 mb-4">
        <ShieldOff className="h-6 w-6" />
      </div>
      <h1 className="text-lg font-bold text-[#020B2D]">Restricted Area</h1>
      <p className="mt-2 text-sm text-slate-600">
        Your current role <strong>{session?.activeRoleName ?? 'Guest'}</strong> does not have access
        to this screen. Please return to your workspace or contact your hospital administrator if
        you need access.
      </p>
      {isAdmin && requiredPermission && (
        <p className="mt-3 rounded-lg bg-slate-50 border border-slate-200 px-3 py-1.5 font-mono text-[11px] text-slate-500 inline-block">
          Reference: {requiredPermission}
        </p>
      )}
      <div className="mt-6 flex justify-center gap-3">
        <Button variant="primary" onClick={() => navigate(fallbackPath)}>
          {fallbackLabel}
        </Button>
      </div>
    </div>
  );
}
