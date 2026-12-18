import { useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ShieldCheck, ShieldX } from 'lucide-react';
import { api } from '../../api';
import { formatISTDateTime } from '../../utils/format';
import { Button } from '../../components/ui';

export function PublicLabVerifyPage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();

  const verification = useMemo(
    () => (token ? api.lis.verifyLabReportPublic(token) : { found: false, valid: false }),
    [token]
  );

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 sm:p-8 space-y-5">
        <div className="flex items-center gap-3 border-b border-slate-200 pb-4">
          <svg className="h-8 w-8 shrink-0" viewBox="0 0 64 64" fill="none" aria-hidden="true">
            <rect width="64" height="64" rx="14" fill="#020B2D" />
            <path d="M27 15H37V27H49V37H37V49H27V37H15V27H27V15Z" fill="#12D9FF" />
          </svg>
          <div>
            <div className="text-base font-bold text-[#020B2D]">TAQVION HMS</div>
            <div className="text-xs text-slate-500">Public Laboratory Report Authenticity Verification</div>
          </div>
        </div>

        {verification.valid ? (
          <div className="space-y-4">
            <div
              className={`rounded-lg border p-4 flex items-start gap-3 ${
                verification.status === 'superseded'
                  ? 'border-amber-200 bg-amber-50'
                  : 'border-emerald-200 bg-emerald-50'
              }`}
            >
              <ShieldCheck
                className={`h-6 w-6 shrink-0 ${
                  verification.status === 'superseded' ? 'text-amber-700' : 'text-emerald-700'
                }`}
              />
              <div>
                <div className="text-sm font-bold text-[#020B2D]">
                  {verification.status === 'superseded'
                    ? 'Authentic Report (Superseded by Newer Version)'
                    : 'Authentic Validated Lab Report'}
                </div>
                <div className="text-xs text-slate-700 mt-0.5">
                  To protect patient privacy, no patient demographics or analyte values are shown publicly.
                </div>
              </div>
            </div>

            <dl className="divide-y divide-slate-100 text-xs">
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-slate-500">Report Number</dt>
                <dd className="font-mono font-bold text-[#020B2D]">{verification.reportNumber}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-slate-500">Accession Number</dt>
                <dd className="font-mono text-[#020B2D]">{verification.accessionNumber}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-slate-500">Issuing Hospital</dt>
                <dd className="font-semibold text-[#020B2D]">{verification.hospitalName}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-slate-500">Validated By</dt>
                <dd className="font-semibold text-[#020B2D]">{verification.validatedByName}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-slate-500">Released At (IST)</dt>
                <dd className="font-mono text-[#020B2D]">
                  {verification.releasedAt ? formatISTDateTime(verification.releasedAt) : '—'}
                </dd>
              </div>
            </dl>
          </div>
        ) : (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 flex items-start gap-3">
            <ShieldX className="h-6 w-6 text-red-700 shrink-0" />
            <div>
              <div className="text-sm font-bold text-red-950">Report Not Found or Unreleased</div>
              <div className="text-xs text-red-800 mt-0.5">
                No released laboratory report matches this QR verification token.
              </div>
            </div>
          </div>
        )}

        <div className="pt-2 border-t border-slate-100 flex justify-between items-center">
          <span className="text-[11px] text-slate-500">Zero-PHI Verification Endpoint</span>
          <Button variant="outline" size="sm" onClick={() => navigate('/')}>
            Return to TAQVION HMS
          </Button>
        </div>
      </div>
    </div>
  );
}
