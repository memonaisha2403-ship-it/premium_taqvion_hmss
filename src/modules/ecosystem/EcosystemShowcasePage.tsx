import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Network } from 'lucide-react';
import { useAuthStore } from '../../store/useAuthStore';
import { InteractiveHospitalJourney } from '../../components/ecosystem/InteractiveHospitalJourney';
import { DigitalHospitalTwin } from '../../components/ecosystem/DigitalHospitalTwin';
import { Button, StatusChip } from '../../components/ui';

/**
 * Standalone interactive showcase for the 10-step Hospital Journey & 14-department Digital Hospital Twin.
 * Uses synthetic demo data only (zero PHI) and does not alter any existing operational screens.
 */
export function EcosystemShowcasePage() {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);

  const handleNavigate = session ? (route: string) => navigate(route) : undefined;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Network className="h-5 w-5 text-[#020B2D]" />
            <h1 className="text-xl font-bold text-[#020B2D]">
              TAQVION Hospital Ecosystem &amp; Digital Twin
            </h1>
            <StatusChip tone="blue" label="Synthetic Demo View" />
          </div>
          <p className="text-xs text-slate-600 mt-1">
            Interactive patient journey and 14-department connected hospital architecture.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          leftIcon={<ArrowLeft className="h-4 w-4" />}
          onClick={() => navigate(session ? '/' : '/login')}
        >
          {session ? 'Back to Dashboard' : 'Back to Login'}
        </Button>
      </div>

      <InteractiveHospitalJourney onNavigate={handleNavigate} />
      <DigitalHospitalTwin onNavigate={handleNavigate} />
    </div>
  );
}
