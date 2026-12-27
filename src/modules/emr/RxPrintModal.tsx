import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ExternalLink, MessageCircle } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import type { LanguageCode } from '../../types/auth';
import type { Encounter, Prescription } from '../../types/emr';
import type { Patient } from '../../types/patient';
import { RX_PRINT_LABELS } from '../../i18n/rxPrintStrings';
import { buildVerificationUrl, generateQrDataUrl } from '../../utils/qr';
import { formatISTDateTime } from '../../utils/format';
import { Button, PrintPreview } from '../../components/ui';
import { WhatsAppShareModal } from '../../components/common/WhatsAppShareModal';

interface Props {
  open: boolean;
  onClose: () => void;
  rx: Prescription;
  patient: Patient;
  encounter?: Encounter;
}

export function RxPrintModal({ open, onClose, rx, patient, encounter }: Props) {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);
  const [lang, setLang] = useState<LanguageCode>(rx.printLanguage || 'en');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [shareOpen, setShareOpen] = useState(false);

  const verifyUrl = buildVerificationUrl(rx.verificationToken);

  useEffect(() => {
    if (!open) return;
    generateQrDataUrl(verifyUrl).then(setQrDataUrl).catch(() => setQrDataUrl(''));
  }, [open, verifyUrl]);

  if (!session) return null;

  const letterhead = api.emr.getLetterhead(session, rx.hospitalId);
  const lbl = RX_PRINT_LABELS[lang];

  return (
    <PrintPreview
      open={open}
      onClose={onClose}
      title={`${rx.rxNumber} (${lang.toUpperCase()})`}
      letterhead={letterhead}
      onBeforePrint={() => api.rx.recordPrintAudit(session, rx.id, lang)}
    >
      <div className="space-y-4">
        {/* Language selector (hidden during print) */}
        <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <span className="text-xs font-semibold text-[#020B2D]">Print Language:</span>
          <div className="flex items-center gap-1">
            {(
              [
                ['en', 'English'],
                ['hi', 'हिन्दी'],
                ['gu', 'ગુજરાતી'],
              ] as [LanguageCode, string][]
            ).map(([code, name]) => (
              <button
                key={code}
                type="button"
                onClick={() => setLang(code)}
                className={`px-3 py-1 rounded text-xs font-semibold cursor-pointer ${
                  lang === code ? 'bg-[#020B2D] text-white' : 'bg-white text-slate-700 border border-slate-300'
                }`}
              >
                {name}
              </button>
            ))}
          </div>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<MessageCircle className="h-3.5 w-3.5 text-[#16A34A]" />}
            onClick={() => setShareOpen(true)}
          >
            Share via WhatsApp
          </Button>
        </div>

        {/* Heading & Metadata */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-3">
          <div>
            <h2 className="text-base font-bold text-[#020B2D]">{lbl.rxHeading}</h2>
            <div className="mt-1 text-xs text-slate-600 space-y-0.5">
              <div>
                <strong>{lbl.patient}:</strong> {patient.fullName} ({patient.ageYears}y/{patient.sex})
              </div>
              <div>
                <strong>{lbl.uhid}:</strong> <span className="font-mono">{patient.uhid}</span>
              </div>
              {encounter && encounter.icd10Diagnoses.length > 0 && (
                <div>
                  <strong>{lbl.diagnosis}:</strong>{' '}
                  {encounter.icd10Diagnoses.map((d) => `${d.code} ${d.title}`).join('; ')}
                </div>
              )}
            </div>
          </div>

          <div className="text-right text-xs text-slate-600 space-y-0.5">
            <div>
              <strong>{lbl.rxNumber}:</strong> <span className="font-mono font-bold text-[#020B2D]">{rx.rxNumber}</span>
            </div>
            <div>
              <strong>{lbl.date}:</strong> {formatISTDateTime(rx.signedAt ?? rx.createdAt)}
            </div>
            <div>
              <strong>{lbl.doctor}:</strong> {rx.doctorName}
            </div>
            <div className="text-[11px] text-slate-500">{rx.doctorQualification}</div>
          </div>
        </div>

        {/* Medication Table (Full Clinical Layout) */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 text-left text-[#020B2D]">
                <th className="border border-slate-300 px-2 py-2 w-8">#</th>
                <th className="border border-slate-300 px-2.5 py-2">{lbl.medicine}</th>
                <th className="border border-slate-300 px-2 py-2">Strength</th>
                <th className="border border-slate-300 px-2 py-2">Dose</th>
                <th className="border border-slate-300 px-2 py-2">Route</th>
                <th className="border border-slate-300 px-2 py-2">{lbl.dosage}</th>
                <th className="border border-slate-300 px-2 py-2">{lbl.duration}</th>
                <th className="border border-slate-300 px-2.5 py-2">{lbl.instructions}</th>
              </tr>
            </thead>
            <tbody>
              {rx.items.map((item, idx) => {
                const strengthMatch = item.brandName.match(/\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|IU|%))\b/i) ?? item.genericName.match(/\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|IU|%))\b/i);
                const strengthLabel = strengthMatch ? strengthMatch[1] : item.dose;
                return (
                  <tr key={item.id}>
                    <td className="border border-slate-300 px-2 py-2 tabular-nums">{idx + 1}</td>
                    <td className="border border-slate-300 px-2.5 py-2">
                      <div className="font-bold text-[#020B2D]">{item.genericName}</div>
                      <div className="text-[11px] text-slate-600">{item.brandName}</div>
                    </td>
                    <td className="border border-slate-300 px-2 py-2 tabular-nums text-slate-700">
                      {strengthLabel}
                    </td>
                    <td className="border border-slate-300 px-2 py-2 font-semibold">{item.dose}</td>
                    <td className="border border-slate-300 px-2 py-2">{item.route}</td>
                    <td className="border border-slate-300 px-2 py-2">
                      <div className="font-semibold">{item.frequency}</div>
                      <div className="text-[10px] text-slate-600">
                        {lbl.freqMap[item.frequency] ?? item.frequency}
                      </div>
                    </td>
                    <td className="border border-slate-300 px-2 py-2 tabular-nums whitespace-nowrap">
                      {item.durationDays} {lbl.daysWord}
                    </td>
                    <td className="border border-slate-300 px-2.5 py-2">
                      <div>{lbl.timingMap[item.timingInstruction] ?? item.timingInstruction}</div>
                      {item.notes && <div className="text-[11px] text-slate-500">{item.notes}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {rx.generalAdvice && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            <strong>{lbl.advice}:</strong> {rx.generalAdvice}
            {rx.followUpDate && (
              <div className="mt-1">
                <strong>{lbl.followUp}:</strong> {rx.followUpDate}
              </div>
            )}
          </div>
        )}

        {rx.addenda.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs space-y-1">
            <strong>Addenda:</strong>
            {rx.addenda.map((a) => (
              <div key={a.id}>
                #{a.addendumNumber} ({a.authoredByName}, {formatISTDateTime(a.authoredAt)}): {a.note}
              </div>
            ))}
          </div>
        )}

        {/* Signature & QR Verification Footer */}
        <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {qrDataUrl && (
              <img
                src={qrDataUrl}
                alt={`QR verification code for ${rx.rxNumber}`}
                className="h-24 w-24 border border-slate-200 rounded p-1 bg-white"
              />
            )}
            <div className="text-[11px] text-slate-600 max-w-xs space-y-1">
              <div className="font-semibold text-[#020B2D]">{lbl.qrCaption}</div>
              {rx.signatureDigest && (
                <div className="font-mono text-[10px]">Digest: {rx.signatureDigest}</div>
              )}
              <div className="no-print">
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<ExternalLink className="h-3 w-3" />}
                  onClick={() => {
                    onClose();
                    navigate(`/verify/rx/${rx.verificationToken}`);
                  }}
                >
                  Open Public QR Verification
                </Button>
              </div>
            </div>
          </div>

          <div className="text-right text-xs space-y-1">
            <div className="font-bold text-[#020B2D]">
              {rx.status === 'signed' ? `${lbl.signature}: ${rx.signedByName}` : 'DRAFT — NOT SIGNED'}
            </div>
            {rx.cosignedByName && (
              <div className="text-[11px] text-slate-700">
                {lbl.cosignedBy}: {rx.cosignedByName}
              </div>
            )}
            <div className="text-[11px] text-slate-500">{rx.doctorQualification}</div>
          </div>
        </div>
      </div>

      <WhatsAppShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        hospitalId={rx.hospitalId}
        hospitalName={letterhead?.headerTitle || session.availableHospitals?.find((h) => h.hospitalId === rx.hospitalId)?.hospitalName || 'Hospital'}
        senderDepartment="Doctor / OPD"
        patientName={patient.fullName}
        initialPhone={patient.mobile}
        documentType="Prescription"
        documentName={rx.rxNumber}
        initialMessage={[
          `*${letterhead?.headerTitle || session.availableHospitals?.find((h) => h.hospitalId === rx.hospitalId)?.hospitalName || 'Hospital'}*`,
          `Dear ${patient.fullName},`,
          '',
          `Your prescription (${rx.rxNumber}) from ${rx.doctorName} is ready.`,
          rx.followUpDate ? `Follow-up date: ${rx.followUpDate}` : '',
          '',
          `Verify document authenticity: ${verifyUrl}`,
          'For privacy, medicine details are not included in this message. Please view or download your full prescription from the Patient Portal or ask reception for a printed copy.',
        ]
          .filter(Boolean)
          .join('\n')}
        onDownloadDocument={() => {
          setShareOpen(false);
          window.print();
        }}
      />
    </PrintPreview>
  );
}
