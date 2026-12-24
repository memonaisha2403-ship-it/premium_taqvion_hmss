import { useMemo } from 'react';
import { getDb } from '../../api/store';
import { useAuthStore } from '../../store/useAuthStore';
import type { Hospital } from '../../types/tenant';

export function isSafeImageUrl(url?: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (trimmed.startsWith('data:image/png;base64,')) return true;
  if (trimmed.startsWith('data:image/jpeg;base64,')) return true;
  if (trimmed.startsWith('data:image/webp;base64,')) return true;
  if (trimmed.startsWith('data:image/svg+xml;base64,')) return true;
  if (/^https?:\/\//i.test(trimmed)) return true;
  return false;
}

export function useActiveHospitalBranding(): Hospital | null {
  const session = useAuthStore((s) => s.session);
  return useMemo(() => {
    if (!session || session.isSuperAdmin) return null;
    const db = getDb();
    return (
      db.hospitals.find(
        (h) =>
          h.tenantId === session.tenantId &&
          h.id === session.hospitalId &&
          h.deletedAt === null
      ) ??
      db.hospitals.find(
        (h) => h.tenantId === session.tenantId && h.deletedAt === null
      ) ??
      null
    );
  }, [session?.tenantId, session?.hospitalId, session?.isSuperAdmin]);
}

interface HospitalBrandMarkProps {
  hospital?: Hospital | null;
  size?: 'sm' | 'md' | 'lg';
  dark?: boolean;
  showContact?: boolean;
  showName?: boolean;
  nameClassName?: string;
  subtitle?: string;
}

export function HospitalBrandMark({
  hospital: hospitalProp,
  size = 'md',
  dark = false,
  showContact = false,
  showName = true,
  nameClassName,
  subtitle,
}: HospitalBrandMarkProps) {
  const activeHospital = useActiveHospitalBranding();
  const hospital = hospitalProp !== undefined ? hospitalProp : activeHospital;

  const boxSize =
    size === 'sm' ? 'h-8 w-8 text-xs' : size === 'lg' ? 'h-12 w-12 text-lg' : 'h-10 w-10 text-sm';
  const titleSize =
    size === 'sm' ? 'text-xs font-bold' : size === 'lg' ? 'text-lg font-bold' : 'text-sm font-bold';

  const logoSrc = hospital?.letterhead?.logoDataUrl;
  const safeLogo = isSafeImageUrl(logoSrc) ? logoSrc : undefined;
  const displayName = hospital?.letterhead?.headerTitle || hospital?.name || 'TAQVION HMS';
  const displaySub = subtitle ?? (showName ? hospital?.letterhead?.headerSubtitle ?? '' : '');

  return (
    <div className="flex items-center gap-3 min-w-0">
      {safeLogo ? (
        <img
          src={safeLogo}
          alt={`${displayName} logo`}
          className={`${boxSize} shrink-0 rounded-lg border ${
            dark ? 'border-white/20 bg-white' : 'border-slate-200 bg-white'
          } object-contain p-1`}
        />
      ) : (
        <div
          className={`${boxSize} shrink-0 flex items-center justify-center rounded-lg font-bold ${
            dark ? 'bg-[#12D9FF]/20 text-[#12D9FF] border border-[#12D9FF]/40' : 'bg-[#020B2D] text-[#12D9FF]'
          }`}
        >
          {displayName
            .split(/\s+/)
            .slice(0, 2)
            .map((w) => w[0] || '')
            .join('')
            .toUpperCase() || '+'}
        </div>
      )}
      {showName && (
        <div className="min-w-0">
          <div className={`${titleSize} truncate ${nameClassName ?? (dark ? 'text-white' : 'text-[#020B2D]')}`}>
            {displayName}
          </div>
          {displaySub && (
            <div className={`text-[11px] truncate ${dark ? 'text-slate-300' : 'text-slate-500'}`}>
              {displaySub}
            </div>
          )}
          {showContact && hospital && (
            <div className={`text-[11px] truncate ${dark ? 'text-cyan-200' : 'text-slate-500'}`}>
              {[hospital.phone, hospital.email, hospital.website].filter(Boolean).join(' · ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
