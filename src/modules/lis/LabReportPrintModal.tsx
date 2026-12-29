import { useEffect, useRef, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { LabReportVersion } from '../../types/lis';
import { Button, PrintPreview, StatusChip } from '../../components/ui';
import { WhatsAppShareModal } from '../../components/common/WhatsAppShareModal';
import { formatISTDateTime } from '../../utils/format';
import { buildLabVerificationUrl, generateQrDataUrl } from '../../utils/qr';
import { downloadLabReportPdf, type LabPdfHospitalMeta } from '../../utils/labReportPdf';

interface LabReportPrintModalProps {
  open: boolean;
  onClose: () => void;
  report: LabReportVersion | null;
  versionChain?: LabReportVersion[];
  hospitalMeta?: LabPdfHospitalMeta;
  isPortalView?: boolean;
  autoPrint?: boolean;
}

export function LabReportPrintModal({
  open,
  onClose,
  report,
  versionChain = [],
  hospitalMeta: hospitalMetaProp,
  isPortalView = false,
  autoPrint = false,
}: LabReportPrintModalProps) {
  const session = useAuthStore((s) => s.session);
  const [qrUrl, setQrUrl] = useState<string>('');
  const [shareOpen, setShareOpen] = useState(false);
  const autoPrintedRef = useRef<string | null>(null);

  const hospitalMeta: LabPdfHospitalMeta = hospitalMetaProp
    ? hospitalMetaProp
    : session && report && !isPortalView
    ? api.lis.getHospitalInfo(session, report.hospitalId)
    : { name: 'Hospital Laboratory' };

  const letterhead = hospitalMeta.letterhead;
  const contactParts = [
    hospitalMeta.addressLine,
    hospitalMeta.phone ? `Tel: ${hospitalMeta.phone}` : undefined,
    hospitalMeta.email ? `Email: ${hospitalMeta.email}` : undefined,
  ].filter(Boolean);
  const headerContactLine = contactParts.join(' · ') || undefined;

  const isDraft = Boolean(report?.isDraftPreview);
  const isSuperseded = report?.status === 'superseded';
  const isReleased = Boolean(report && !isDraft && report.status === 'released');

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

  useEffect(() => {
    if (!open || !autoPrint || !report) {
      autoPrintedRef.current = null;
      return;
    }
    if (autoPrintedRef.current === report.id) return;
    autoPrintedRef.current = report.id;
    const timer = window.setTimeout(() => {
      window.print();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [open, autoPrint, report]);

  if (!report) return null;

  const draftBannerText = (() => {
    if (!isDraft) return null;
    if (report.workOrderStatus === 'verified') {
      return 'DRAFT / NOT RELEASED — Technician verified. Awaiting Consultant Pathologist validation and final release.';
    }
    if (report.workOrderStatus === 'validated') {
      return 'NOT RELEASED — Pathologist validated. Awaiting final authorized release before visible in Patient Portal.';
    }
    return 'DRAFT / NOT RELEASED — Preliminary results only. Not validated or released for clinical/patient distribution.';
  })();

  const statusLabel = isDraft
    ? report.workOrderStatus === 'verified'
      ? 'VERIFIED (NOT RELEASED)'
      : report.workOrderStatus === 'validated'
      ? 'VALIDATED (PENDING RELEASE)'
      : 'DRAFT / NOT RELEASED'
    : report.status.replace(/_/g, ' ').toUpperCase();

  const handleDownloadPdf = () => {
    try {
      const filename = downloadLabReportPdf(report, hospitalMeta);
      toast.success(`Downloaded ${filename}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to generate PDF download.');
    }
  };

  return (
    <PrintPreview
      open={open}
      onClose={onClose}
      title={`${report.reportNumber} (${report.testName})`}
      letterhead={letterhead}
      headerContactLine={headerContactLine}
      onDownloadPdf={handleDownloadPdf}
      downloadLabel={isDraft ? 'Download Draft PDF' : 'Download PDF'}
    >
      <div className="relative space-y-4 text-xs text-[#020B2D]">
        {(isDraft || isSuperseded) && (
          <div
            aria-hidden="true"
            className="pointer-events-none select-none fixed sm:absolute inset-0 flex items-center justify-center overflow-hidden z-0"
          >
            <span className="-rotate-24 text-3xl sm:text-5xl font-black tracking-widest uppercase text-red-600/12 whitespace-nowrap">
              {isSuperseded ? 'SUPERSEDED REPORT' : 'DRAFT / NOT RELEASED'}
            </span>
          </div>
        )}

        <div className="relative z-10 space-y-4">
          {draftBannerText && (
            <div className="rounded-lg border-2 border-red-400 bg-red-50 px-4 py-2.5 text-red-900 font-semibold">
              {draftBannerText}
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
              <div className="text-[11px] text-slate-600">
                <span className="text-slate-500">Collected (IST):</span>{' '}
                {report.collectedAt ? formatISTDateTime(report.collectedAt) : 'Not recorded'}
              </div>
              <div className="text-[11px] text-slate-600">
                <span className="text-slate-500">Resulted (IST):</span>{' '}
                {report.enteredAt ? formatISTDateTime(report.enteredAt) : 'Not recorded'}
              </div>
            </div>
            <div className="space-y-1 sm:text-right">
              <div className="font-mono font-bold">
                Report No: {report.reportNumber}
              </div>
              <div className="font-mono">
                Lab ID: {report.accessionNumber} · Sample: {report.specimenType}
              </div>
              {report.barcodeValue && (
                <div className="font-mono text-[11px] text-slate-600">
                  Barcode: {report.barcodeValue}
                </div>
              )}
              <div className="text-[11px] text-slate-600">
                Source:{' '}
                <strong>
                  {report.isOutsourced
                    ? `Outsourced${report.outsourcedLabName ? ` (${report.outsourcedLabName})` : ''}`
                    : 'In-House Laboratory'}
                </strong>
              </div>
              <div className={`font-mono text-[11px] ${isDraft ? 'text-amber-800 font-semibold' : 'text-slate-600'}`}>
                Released (IST): {isDraft ? 'Pending Release' : formatISTDateTime(report.releasedAt)}
              </div>
            </div>
          </div>

          {/* Test Title */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
            <div>
              <h3 className="text-sm font-bold uppercase tracking-wide text-[#020B2D]">
                {report.testName}
              </h3>
              {report.isOutsourced && report.outsourcedLabName && (
                <div className="text-[11px] text-amber-800 font-medium">
                  Reference Laboratory: {report.outsourcedLabName}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <StatusChip
                tone={isReleased ? 'green' : isSuperseded ? 'red' : 'amber'}
                label={statusLabel}
              />
              {!isDraft && !isSuperseded && !isPortalView && (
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
          <div className="overflow-x-auto border border-slate-200 rounded-lg break-inside-auto">
            <table className="w-full text-left border-collapse">
              <thead className="table-header-group">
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
                    <tr
                      key={rv.parameterId}
                      className={`break-inside-avoid ${isCrit ? 'bg-red-50/70' : ''}`}
                    >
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
          <div className="rounded-lg border border-slate-200 p-3 bg-white break-inside-avoid">
            <div className="text-[11px] font-bold uppercase text-slate-500 mb-1">
              Laboratory Interpretation &amp; Comments
            </div>
            <p className="text-xs text-[#020B2D] leading-relaxed">{report.interpretation}</p>
          </div>

          {/* Signature Block & QR */}
          <div className="flex flex-wrap items-end justify-between gap-4 border-t border-slate-200 pt-4 break-inside-avoid">
            {isDraft ? (
              <div className="space-y-0.5 text-[11px] text-red-800 font-medium">
                <div>PREVIEW ONLY — NOT RELEASED</div>
                <div className="text-slate-600 font-normal">
                  QR authenticity verification is generated only after Pathologist validation and report release.
                </div>
              </div>
            ) : (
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
                  <div>
                    Pathology reports are electronically validated
                    {report.releasedByName ? ` & released by ${report.releasedByName}` : ''}.
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-6 text-right">
              <div>
                <div className="font-semibold text-[#020B2D]">{report.verifiedByName}</div>
                <div className="text-[11px] text-slate-500">Lab Technologist (Verified)</div>
                {report.verifiedAt && (
                  <div className="text-[10px] font-mono text-slate-500">
                    {formatISTDateTime(report.verifiedAt)}
                  </div>
                )}
              </div>
              <div>
                <div className="font-semibold text-[#020B2D]">{report.validatedByName}</div>
                <div className="text-[11px] text-slate-500">Consultant Pathologist (Validated)</div>
                {report.validatedAt && (
                  <div className="text-[10px] font-mono text-slate-500">
                    {formatISTDateTime(report.validatedAt)}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Version Chain if multiple versions */}
          {!isDraft && versionChain.length > 1 && (
            <div className="border-t border-slate-200 pt-3 break-inside-avoid">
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

      {session && !isDraft && !isPortalView && (
        <WhatsAppShareModal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          hospitalId={report.hospitalId}
          hospitalName={
            letterhead?.headerTitle ||
            hospitalMeta.name ||
            session.availableHospitals?.find((h) => h.hospitalId === report.hospitalId)?.hospitalName ||
            'Hospital'
          }
          senderDepartment="Laboratory"
          patientName={report.patientName}
          initialPhone=""
          documentType="Laboratory Report"
          documentName={`${report.reportNumber} (${report.testName})`}
          initialMessage={[
            `*${letterhead?.headerTitle || hospitalMeta.name || 'Hospital'}*`,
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
            handleDownloadPdf();
          }}
        />
      )}
    </PrintPreview>
  );
}
