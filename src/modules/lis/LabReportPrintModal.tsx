import { useEffect, useState } from 'react';
import { Download, MessageCircle } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import type { LabReportVersion } from '../../types/lis';
import { Button, PrintPreview, StatusChip } from '../../components/ui';
import { WhatsAppShareModal } from '../../components/common/WhatsAppShareModal';
import { formatISTDateTime } from '../../utils/format';
import { buildLabVerificationUrl, generateQrDataUrl } from '../../utils/qr';
import { downloadLabReportPdf, type LabReportHospitalMeta } from '../../utils/labReportPdf';

interface LabReportPrintModalProps {
  open: boolean;
  onClose: () => void;
  report: LabReportVersion | null;
  versionChain?: LabReportVersion[];
  isDraft?: boolean;
  draftStatusLabel?: string;
  barcodeValue?: string;
  hospitalMeta?: LabReportHospitalMeta;
  patientViewOnly?: boolean;
}

export function LabReportPrintModal({
  open,
  onClose,
  report,
  versionChain = [],
  isDraft = false,
  draftStatusLabel,
  barcodeValue,
  hospitalMeta: hospitalMetaProp,
  patientViewOnly = false,
}: LabReportPrintModalProps) {
  const session = useAuthStore((s) => s.session);
  const [qrUrl, setQrUrl] = useState<string>('');
  const [shareOpen, setShareOpen] = useState(false);

  const hospitalMeta: LabReportHospitalMeta | undefined =
    hospitalMetaProp ??
    (session && report ? api.lis.getHospitalReportMeta(session, report.hospitalId) : undefined);
  const letterhead = hospitalMeta?.letterhead;

  useEffect(() => {
    if (!open || !report || isDraft) {
      setQrUrl('');
      return;
    }
    let active = true;
    generateQrDataUrl(buildLabVerificationUrl(report.verificationToken))
      .then((url) => {
        if (active) setQrUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, report, isDraft]);

  if (!report) return null;

  const isSuperseded = !isDraft && report.status === 'superseded';
  const contactSummary = [
    hospitalMeta?.phone ? `Tel: ${hospitalMeta.phone}` : '',
    hospitalMeta?.email ? `Email: ${hospitalMeta.email}` : '',
    hospitalMeta?.address || '',
  ]
    .filter(Boolean)
    .join(' · ');

  const handleDownload = () => {
    downloadLabReportPdf({
      report,
      hospitalMeta,
      isDraft,
      draftStatusLabel,
      barcodeValue,
    });
  };

  return (
    <PrintPreview
      open={open}
      onClose={onClose}
      title={isDraft ? `DRAFT — ${report.accessionNumber} (${report.testName})` : `${report.reportNumber} (${report.testName})`}
      letterhead={letterhead}
    >
      <div className="relative space-y-4 text-xs text-[#020B2D]">
        {/* Watermark for Draft / Unreleased Preview */}
        {isDraft && (
          <div
            aria-hidden="true"
            className="pointer-events-none select-none absolute inset-0 flex items-center justify-center overflow-hidden z-0"
          >
            <div className="-rotate-30 text-4xl sm:text-5xl font-black tracking-widest text-amber-500/15 uppercase whitespace-nowrap">
              DRAFT / NOT RELEASED
            </div>
          </div>
        )}

        <div className="relative z-10 space-y-4">
          {contactSummary && (
            <div className="text-[11px] text-slate-600 -mt-2 border-b border-slate-100 pb-1.5">
              {contactSummary}
            </div>
          )}

          {isDraft && (
            <div className="rounded-lg border-2 border-amber-400 bg-amber-50 px-4 py-2.5 text-amber-950 font-semibold">
              DRAFT / NOT RELEASED ({(draftStatusLabel || 'UNRELEASED').toUpperCase()}) — Preview for authorized laboratory review only. This report is hidden from the Patient Portal until validated and formally released.
            </div>
          )}

          {isSuperseded && (
            <div className="rounded-lg border-2 border-red-400 bg-red-50 px-4 py-2.5 text-red-900 font-semibold">
              SUPERSEDED REPORT (V{report.versionNumber}) — Replaced by Version{' '}
              {report.supersededByVersion ?? report.versionNumber + 1} on{' '}
              {report.supersededAt ? formatISTDateTime(report.supersededAt) : '—'}. Do not use for new clinical decisions.
            </div>
          )}

          {!isDraft && report.versionNumber > 1 && report.correctionReason && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-amber-950">
              <strong>CORRECTED REPORT (V{report.versionNumber}):</strong> {report.correctionReason}
            </div>
          )}

          {/* Demographics & Report Header */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 print-keep-together">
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
              <div className="font-mono text-[11px] text-slate-600">
                <span className="font-sans text-slate-500">Collected:</span>{' '}
                {report.collectedAt ? formatISTDateTime(report.collectedAt) : '—'}
              </div>
              <div className="font-mono text-[11px] text-slate-600">
                <span className="font-sans text-slate-500">Resulted:</span>{' '}
                {report.resultedAt ? formatISTDateTime(report.resultedAt) : '—'}
              </div>
            </div>
            <div className="space-y-1 sm:text-right">
              <div className="font-mono font-bold">
                Report No: {isDraft ? 'DRAFT PREVIEW' : report.reportNumber}
              </div>
              <div className="font-mono">
                Lab ID: {report.accessionNumber} · {report.specimenType}
              </div>
              <div className="font-mono text-[11px] text-slate-600">
                Barcode: {barcodeValue || report.accessionNumber}
              </div>
              <div className="font-mono text-[11px] text-slate-600">
                Validated: {report.validatedAt ? formatISTDateTime(report.validatedAt) : isDraft ? 'Pending' : '—'}
              </div>
              <div className="font-mono text-[11px] text-slate-600">
                Released (IST): {isDraft ? 'Pending Release' : formatISTDateTime(report.releasedAt)}
              </div>
            </div>
          </div>

          {/* Test Title & Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold uppercase tracking-wide text-[#020B2D]">
                {report.testName}
              </h3>
              {report.isOutsourced && (
                <StatusChip
                  tone="amber"
                  label={report.outsourcedLabName ? `Outsourced · ${report.outsourcedLabName}` : 'Outsourced'}
                />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-mono text-slate-600">
                {isDraft
                  ? `DRAFT · ${(draftStatusLabel || 'UNRELEASED').toUpperCase()}`
                  : `Version ${report.versionNumber} · ${report.status.toUpperCase()}`}
              </span>
              <span className="no-print flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Download className="h-3.5 w-3.5" />}
                  onClick={handleDownload}
                >
                  Download PDF
                </Button>
                {!patientViewOnly && !isDraft && report.status !== 'superseded' && (
                  <Button
                    variant="outline"
                    size="sm"
                    leftIcon={<MessageCircle className="h-3.5 w-3.5 text-[#16A34A]" />}
                    onClick={() => setShareOpen(true)}
                  >
                    WhatsApp
                  </Button>
                )}
              </span>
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
                    <tr key={rv.parameterId} className={isCrit ? 'bg-red-50/70' : isAbn ? 'bg-amber-50/40' : ''}>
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
          <div className="rounded-lg border border-slate-200 p-3 bg-white print-keep-together">
            <div className="text-[11px] font-bold uppercase text-slate-500 mb-1">
              Laboratory Interpretation &amp; Comments
            </div>
            <p className="text-xs text-[#020B2D] leading-relaxed">{report.interpretation}</p>
          </div>

          {/* Signature Block & QR */}
          <div className="flex flex-wrap items-end justify-between gap-4 border-t border-slate-200 pt-4 print-keep-together">
            <div className="flex items-center gap-3">
              {!isDraft && qrUrl && (
                <img
                  src={qrUrl}
                  alt="Lab report verification QR"
                  className="h-20 w-20 rounded border border-slate-200 bg-white p-1"
                />
              )}
              <div className="space-y-0.5 text-[11px] text-slate-600">
                {isDraft ? (
                  <>
                    <div className="font-semibold text-amber-900">DRAFT — Verification QR Pending Release</div>
                    <div>Final authenticity QR is issued only after pathologist validation &amp; release.</div>
                  </>
                ) : (
                  <>
                    <div className="font-semibold text-[#020B2D]">Scan QR for Report Authenticity</div>
                    <div className="font-mono text-[10px]">Token: {report.verificationToken}</div>
                    <div>Pathology reports are electronically validated.</div>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-6 text-right">
              <div>
                <div className="font-semibold text-[#020B2D]">{report.verifiedByName}</div>
                <div className="text-[11px] text-slate-500">Lab Technologist (Verified)</div>
                {report.verifiedAt && (
                  <div className="text-[10px] font-mono text-slate-400">{formatISTDateTime(report.verifiedAt)}</div>
                )}
              </div>
              <div>
                <div className="font-semibold text-[#020B2D]">
                  {isDraft && !report.validatedAt ? 'Pending Validation' : report.validatedByName}
                </div>
                <div className="text-[11px] text-slate-500">Consultant Pathologist (Validated)</div>
                {report.validatedAt && (
                  <div className="text-[10px] font-mono text-slate-400">{formatISTDateTime(report.validatedAt)}</div>
                )}
              </div>
            </div>
          </div>

          {/* Version Chain if multiple versions */}
          {!isDraft && versionChain.length > 1 && (
            <div className="border-t border-slate-200 pt-3 print-keep-together">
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
      </div>

      {session && !patientViewOnly && !isDraft && (
        <WhatsAppShareModal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          hospitalId={report.hospitalId}
          hospitalName={hospitalMeta?.hospitalName || letterhead?.headerTitle || 'Hospital'}
          senderDepartment="Laboratory"
          patientName={report.patientName}
          initialPhone=""
          documentType="Laboratory Report"
          documentName={`${report.reportNumber} (${report.testName})`}
          initialMessage={[
            `*${hospitalMeta?.hospitalName || letterhead?.headerTitle || 'Hospital'}*`,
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
            handleDownload();
          }}
        />
      )}
    </PrintPreview>
  );
}
