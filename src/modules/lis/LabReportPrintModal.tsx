import { useEffect, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import type { LabReportVersion } from '../../types/lis';
import { Button, PrintPreview, StatusChip } from '../../components/ui';
import { WhatsAppShareModal } from '../../components/common/WhatsAppShareModal';
import { formatISTDateTime } from '../../utils/format';
import { buildLabVerificationUrl, generateQrDataUrl } from '../../utils/qr';

interface LabReportPrintModalProps {
  open: boolean;
  onClose: () => void;
  report: LabReportVersion | null;
  versionChain?: LabReportVersion[];
}

export function LabReportPrintModal({
  open,
  onClose,
  report,
  versionChain = [],
}: LabReportPrintModalProps) {
  const session = useAuthStore((s) => s.session);
  const [qrUrl, setQrUrl] = useState<string>('');
  const [shareOpen, setShareOpen] = useState(false);

  const letterhead =
    session && report ? api.lis.getLetterhead(session, report.hospitalId) : undefined;

  useEffect(() => {
    if (!open || !report) return;
    let active = true;
    generateQrDataUrl(buildLabVerificationUrl(report.verificationToken))
      .then((url) => {
        if (active) setQrUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, report]);

  if (!report) return null;

  const isSuperseded = report.status === 'superseded';

  return (
    <PrintPreview
      open={open}
      onClose={onClose}
      title={`${report.reportNumber} (${report.testName})`}
      letterhead={letterhead}
    >
      <div className="space-y-4 text-xs text-[#020B2D]">
        {isSuperseded && (
          <div className="rounded-lg border-2 border-red-400 bg-red-50 px-4 py-2.5 text-red-900 font-semibold">
            SUPERSEDED REPORT (V{report.versionNumber}) — Replaced by Version{' '}
            {report.supersededByVersion ?? report.versionNumber + 1} on{' '}
            {report.supersededAt ? formatISTDateTime(report.supersededAt) : '—'}. Do not use for new clinical decisions.
          </div>
        )}

        {report.versionNumber > 1 && report.correctionReason && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-amber-950">
            <strong>CORRECTED REPORT (V{report.versionNumber}):</strong> {report.correctionReason}
          </div>
        )}

        {/* Demographics & Report Header */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
          <div className="space-y-1">
            <div>
              <span className="text-slate-500">Patient Name:</span>{' '}
              <strong className="text-sm">{report.patientName}</strong>
            </div>
            <div className="font-mono">
              <span className="text-slate-500 font-sans">UHID / Demographics:</span>{' '}
              {report.patientUhid} · {report.patientAgeYears} Y / {report.patientSex}
            </div>
            <div>
              <span className="text-slate-500">Referring Clinician:</span>{' '}
              {report.orderingDoctorName}
            </div>
          </div>
          <div className="space-y-1 sm:text-right">
            <div className="font-mono font-bold">
              Report No: {report.reportNumber}
            </div>
            <div className="font-mono">
              Accession: {report.accessionNumber} · Specimen: {report.specimenType}
            </div>
            <div className="font-mono text-slate-600">
              Released (IST): {formatISTDateTime(report.releasedAt)}
            </div>
          </div>
        </div>

        {/* Test Title */}
        <div className="flex items-center justify-between border-b border-slate-200 pb-2">
          <h3 className="text-sm font-bold uppercase tracking-wide text-[#020B2D]">
            {report.testName}
          </h3>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-mono text-slate-600">
              Version {report.versionNumber} · {report.status.toUpperCase()}
            </span>
            {report.status !== 'superseded' && (
              <span className="no-print">
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<MessageCircle className="h-3.5 w-3.5 text-[#16A34A]" />}
                  onClick={() => setShareOpen(true)}
                >
                  WhatsApp
                </Button>
              </span>
            )}
          </div>
        </div>

        {/* Results Table */}
        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600 uppercase">
                <th className="py-2 px-3">Investigation / Parameter</th>
                <th className="py-2 px-3 text-right">Observed Value</th>
                <th className="py-2 px-3">Unit</th>
                <th className="py-2 px-3">Reference Interval</th>
                <th className="py-2 px-3">Flag</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report.resultValues.map((rv) => {
                const isCrit = rv.flag === 'critical_high' || rv.flag === 'critical_low';
                const isAbn = rv.flag !== 'normal';
                return (
                  <tr key={rv.parameterId} className={isCrit ? 'bg-red-50/70' : ''}>
                    <td className="py-2.5 px-3 font-medium">
                      {rv.name}{' '}
                      <span className="font-mono text-[10px] text-slate-500">({rv.code})</span>
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                        isCrit
                          ? 'font-extrabold text-red-700'
                          : isAbn
                          ? 'font-bold text-amber-800'
                          : 'font-semibold text-[#020B2D]'
                      }`}
                    >
                      {rv.valueText}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">{rv.unit || '—'}</td>
                    <td className="py-2.5 px-3 font-mono text-slate-600">{rv.refRangeLabel || '—'}</td>
                    <td className="py-2.5 px-3">
                      {rv.flag === 'normal' ? (
                        <span className="text-slate-500">Normal</span>
                      ) : (
                        <StatusChip
                          tone={isCrit ? 'red' : 'amber'}
                          label={rv.flag.replace('_', ' ').toUpperCase()}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Clinical Interpretation */}
        <div className="rounded-lg border border-slate-200 p-3 bg-white">
          <div className="text-[11px] font-bold uppercase text-slate-500 mb-1">
            Laboratory Interpretation &amp; Comments
          </div>
          <p className="text-xs text-[#020B2D] leading-relaxed">{report.interpretation}</p>
        </div>

        {/* Signature Block & QR */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-t border-slate-200 pt-4">
          <div className="flex items-center gap-3">
            {qrUrl && (
              <img
                src={qrUrl}
                alt="Lab report verification QR"
                className="h-20 w-20 rounded border border-slate-200 bg-white p-1"
              />
            )}
            <div className="space-y-0.5 text-[11px] text-slate-600">
              <div className="font-semibold text-[#020B2D]">Scan QR for Report Authenticity</div>
              <div className="font-mono text-[10px]">Token: {report.verificationToken}</div>
              <div>Pathology reports are electronically validated.</div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6 text-right">
            <div>
              <div className="font-semibold text-[#020B2D]">{report.verifiedByName}</div>
              <div className="text-[11px] text-slate-500">Lab Technologist (Verified)</div>
            </div>
            <div>
              <div className="font-semibold text-[#020B2D]">{report.validatedByName}</div>
              <div className="text-[11px] text-slate-500">Consultant Pathologist (Validated)</div>
            </div>
          </div>
        </div>

        {/* Version Chain if multiple versions */}
        {versionChain.length > 1 && (
          <div className="border-t border-slate-200 pt-3">
            <div className="text-[11px] font-bold uppercase text-slate-500 mb-1.5">
              Immutable Version Chain ({versionChain.length} versions)
            </div>
            <div className="space-y-1 text-[11px] text-slate-600">
              {versionChain.map((v) => (
                <div key={v.id} className="flex items-center justify-between gap-2 font-mono">
                  <span>
                    V{v.versionNumber} · {v.reportNumber} · {v.status.toUpperCase()}
                  </span>
                  <span>
                    {v.correctionReason ? `Reason: ${v.correctionReason}` : 'Original Release'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {session && (
        <WhatsAppShareModal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          hospitalId={report.hospitalId}
          hospitalName={letterhead?.headerTitle || session.availableHospitals?.find((h) => h.hospitalId === report.hospitalId)?.hospitalName || 'Hospital'}
          senderDepartment="Laboratory"
          patientName={report.patientName}
          initialPhone=""
          documentType="Laboratory Report"
          documentName={`${report.reportNumber} (${report.testName})`}
          initialMessage={[
            `*${letterhead?.headerTitle || session.availableHospitals?.find((h) => h.hospitalId === report.hospitalId)?.hospitalName || 'Hospital'}*`,
            `Dear ${report.patientName},`,
            '',
            `Your laboratory report is now ready:`,
            `Report No: ${report.reportNumber}`,
            `Test: ${report.testName}`,
            `Released: ${formatISTDateTime(report.releasedAt)}`,
            '',
            `Verify authenticity: ${buildLabVerificationUrl(report.verificationToken)}`,
            'For your privacy, test values are not included here. Please view or download your full report securely in the Patient Portal.',
          ].join('\n')}
          onDownloadDocument={() => {
            setShareOpen(false);
            window.print();
          }}
        />
      )}
    </PrintPreview>
  );
}
