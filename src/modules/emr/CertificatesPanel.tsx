import { useState } from 'react';
import { CheckCircle2, Lock, MessageCircle, Plus, Printer } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { CertificateDocType, ClinicalDocument, Encounter } from '../../types/emr';
import type { Patient } from '../../types/patient';
import { formatISTDateTime } from '../../utils/format';
import { Button, Input, PrintPreview, Select, StatusChip, Textarea } from '../../components/ui';
import { WhatsAppShareModal } from '../../components/common/WhatsAppShareModal';

interface Props {
  encounter: Encounter;
  patient: Patient;
  documents: ClinicalDocument[];
  attendingDoctors: { id: string; name: string; department: string }[];
  onRefresh: () => void;
}

export function CertificatesPanel({ encounter, patient, documents, attendingDoctors, onRefresh }: Props) {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const canSign = can('clinical_notes.sign');

  const [docType, setDocType] = useState<CertificateDocType>('medical_certificate');
  const [title, setTitle] = useState('Medical Fitness / Rest Certificate');
  const [diagnosisSummary, setDiagnosisSummary] = useState(encounter.assessment || '');
  const [body, setBody] = useState(
    `This is to certify that ${patient.fullName} (${patient.uhid}) was examined at OPD and is advised rest / medically fit.`
  );
  const [fitnessStatus, setFitnessStatus] = useState<'fit' | 'unfit_for_duty' | 'light_duty'>('fit');
  const [leaveFrom, setLeaveFrom] = useState('');
  const [leaveTo, setLeaveTo] = useState('');
  const [refFacility, setRefFacility] = useState('');
  const [refSpecialty, setRefSpecialty] = useState('');
  const [cosignerId, setCosignerId] = useState(attendingDoctors[0]?.id ?? '');
  const [addendumNotes, setAddendumNotes] = useState<Record<string, string>>({});
  const [printDoc, setPrintDoc] = useState<ClinicalDocument | null>(null);
  const [shareDoc, setShareDoc] = useState<ClinicalDocument | null>(null);

  if (!session) return null;
  const letterhead = api.emr.getLetterhead(session, encounter.hospitalId);

  const handleCreate = () => {
    try {
      api.orders.createDocument(session, {
        encounterId: encounter.id,
        docType,
        title,
        diagnosisSummary,
        body,
        fitnessStatus: docType === 'medical_certificate' ? fitnessStatus : undefined,
        leaveFrom: leaveFrom || undefined,
        leaveTo: leaveTo || undefined,
        referredToFacility: docType === 'referral_letter' ? refFacility : undefined,
        referredToSpecialty: docType === 'referral_letter' ? refSpecialty : undefined,
      });
      pushToast({ variant: 'success', title: 'Draft certificate/referral created' });
      onRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  return (
    <div className="space-y-5">
      {can('clinical_notes.create') && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h3 className="text-sm font-bold text-[#020B2D]">Issue Medical Certificate or Referral Letter</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Select
              label="Document Type"
              value={docType}
              onChange={(e) => {
                const v = e.target.value as CertificateDocType;
                setDocType(v);
                setTitle(v === 'medical_certificate' ? 'Medical Fitness / Rest Certificate' : 'Specialist Referral Letter');
              }}
              options={[
                { value: 'medical_certificate', label: 'Medical / Fitness Certificate' },
                { value: 'referral_letter', label: 'Referral Letter' },
              ]}
            />
            <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
            {docType === 'medical_certificate' ? (
              <Select
                label="Fitness Status"
                value={fitnessStatus}
                onChange={(e) => setFitnessStatus(e.target.value as 'fit' | 'unfit_for_duty' | 'light_duty')}
                options={[
                  { value: 'fit', label: 'Medically Fit for Duty' },
                  { value: 'unfit_for_duty', label: 'Unfit / Advised Rest' },
                  { value: 'light_duty', label: 'Fit for Light Duty' },
                ]}
              />
            ) : (
              <Input label="Referred Specialty" value={refSpecialty} onChange={(e) => setRefSpecialty(e.target.value)} placeholder="e.g. Cardiothoracic Surgery" />
            )}
          </div>
          {docType === 'medical_certificate' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="Leave From (optional)" type="date" value={leaveFrom} onChange={(e) => setLeaveFrom(e.target.value)} />
              <Input label="Leave To (optional)" type="date" value={leaveTo} onChange={(e) => setLeaveTo(e.target.value)} />
            </div>
          ) : (
            <Input label="Referred Hospital / Specialist" value={refFacility} onChange={(e) => setRefFacility(e.target.value)} placeholder="e.g. Apex Heart Institute, Ahmedabad" />
          )}
          <Input label="Diagnosis / Clinical Summary" value={diagnosisSummary} onChange={(e) => setDiagnosisSummary(e.target.value)} />
          <Textarea label="Certificate / Referral Body" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
          <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={handleCreate}>
            Create Draft Document
          </Button>
        </div>
      )}

      <div className="space-y-3">
        {documents.map((doc) => {
          const isSigned = doc.status === 'signed';
          return (
            <div key={doc.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-bold text-[#020B2D]">{doc.documentNumber}</span>
                  <span className="text-sm font-bold text-[#020B2D]">{doc.title}</span>
                  <StatusChip
                    tone={isSigned ? 'green' : doc.status === 'pending_cosign' ? 'amber' : 'neutral'}
                    label={isSigned ? 'Signed & Immutable' : doc.status.replace('_', ' ')}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" leftIcon={<Printer className="h-3.5 w-3.5" />} onClick={() => setPrintDoc(doc)}>
                    Print
                  </Button>
                  <Button variant="outline" size="sm" leftIcon={<MessageCircle className="h-3.5 w-3.5 text-[#16A34A]" />} onClick={() => setShareDoc(doc)}>
                    WhatsApp
                  </Button>
                  {!isSigned && canSign && (
                    <Button
                      variant="primary"
                      size="sm"
                      leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                      onClick={() => {
                        if (doc.status === 'pending_cosign') api.orders.cosignDocument(session, doc.id);
                        else api.orders.signDocument(session, doc.id);
                        pushToast({ variant: 'success', title: `${doc.documentNumber} signed` });
                        onRefresh();
                      }}
                    >
                      {doc.status === 'pending_cosign' ? 'Co-Sign' : 'Sign Document'}
                    </Button>
                  )}
                  {!isSigned && !canSign && can('clinical_notes.update') && (
                    <>
                      <select
                        aria-label="Co-sign consultant"
                        value={cosignerId}
                        onChange={(e) => setCosignerId(e.target.value)}
                        className="h-8 rounded border border-slate-300 text-xs px-2"
                      >
                        {attendingDoctors.map((d) => (
                          <option key={d.id} value={d.id}>{d.name}</option>
                        ))}
                      </select>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          api.orders.requestDocumentCosign(session, doc.id, cosignerId);
                          onRefresh();
                        }}
                      >
                        Request Co-Sign
                      </Button>
                    </>
                  )}
                </div>
              </div>

              <div className="text-xs text-slate-700 whitespace-pre-line">{doc.body}</div>
              {doc.signedAt && (
                <div className="text-[11px] text-emerald-800 flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5" />
                  Signed by {doc.signedByName} at {formatISTDateTime(doc.signedAt)}
                  {doc.cosignedByName ? ` · Co-signed by ${doc.cosignedByName}` : ''}
                </div>
              )}

              {isSigned && (
                <div className="pt-2 border-t border-slate-100 space-y-2">
                  {doc.addenda.map((a) => (
                    <div key={a.id} className="text-xs bg-slate-50 rounded p-2 border border-slate-200">
                      <strong>Addendum #{a.addendumNumber}</strong> ({a.authoredByName}): {a.note}
                    </div>
                  ))}
                  {can('clinical_notes.update') && (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={addendumNotes[doc.id] ?? ''}
                        onChange={(e) => setAddendumNotes((p) => ({ ...p, [doc.id]: e.target.value }))}
                        placeholder="Append versioned addendum..."
                        className="flex-1 h-9 rounded-lg border border-slate-300 px-3 text-xs"
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          try {
                            api.orders.addDocumentAddendum(session, doc.id, addendumNotes[doc.id] ?? '');
                            setAddendumNotes((p) => ({ ...p, [doc.id]: '' }));
                            onRefresh();
                          } catch (err) {
                            pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
                          }
                        }}
                      >
                        Add Addendum
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {printDoc && (
        <PrintPreview
          open={Boolean(printDoc)}
          onClose={() => setPrintDoc(null)}
          title={printDoc.documentNumber}
          letterhead={letterhead}
        >
          <div className="space-y-4 text-xs">
            <div className="flex justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-[#020B2D]">{printDoc.title}</h2>
                <div>Document No: <strong className="font-mono">{printDoc.documentNumber}</strong></div>
              </div>
              <div className="text-right">
                <div>Patient: <strong>{patient.fullName}</strong> ({patient.ageYears}y/{patient.sex})</div>
                <div>UHID: <strong className="font-mono">{patient.uhid}</strong></div>
              </div>
            </div>
            {printDoc.diagnosisSummary && (
              <div><strong>Diagnosis / Summary:</strong> {printDoc.diagnosisSummary}</div>
            )}
            <p className="leading-relaxed text-sm whitespace-pre-line">{printDoc.body}</p>
            {printDoc.leaveFrom && (
              <div><strong>Recommended Leave:</strong> {printDoc.leaveFrom} to {printDoc.leaveTo || 'review'}</div>
            )}
            {printDoc.addenda.length > 0 && (
              <div className="border-t border-slate-200 pt-2 space-y-1">
                <strong>Addenda:</strong>
                {printDoc.addenda.map((a) => (
                  <div key={a.id}>#{a.addendumNumber} ({a.authoredByName}): {a.note}</div>
                ))}
              </div>
            )}
            <div className="pt-8 text-right">
              <div className="font-bold">{printDoc.signedByName ?? printDoc.doctorName}</div>
              {printDoc.cosignedByName && <div>Co-Signed: {printDoc.cosignedByName}</div>}
              <div className="text-slate-500">{printDoc.signedAt ? `Signed ${formatISTDateTime(printDoc.signedAt)}` : 'Draft'}</div>
            </div>
          </div>
        </PrintPreview>
      )}

      {shareDoc && (
        <WhatsAppShareModal
          open={Boolean(shareDoc)}
          onClose={() => setShareDoc(null)}
          hospitalId={encounter.hospitalId}
          hospitalName={letterhead?.headerTitle || session.availableHospitals?.find((h) => h.hospitalId === encounter.hospitalId)?.hospitalName || 'Hospital'}
          senderDepartment="Doctor / OPD"
          patientName={patient.fullName}
          initialPhone={patient.mobile}
          documentType={shareDoc.docType === 'referral_letter' ? 'Referral Letter' : 'Medical Certificate'}
          documentName={shareDoc.documentNumber}
          initialMessage={[
            `*${letterhead?.headerTitle || session.availableHospitals?.find((h) => h.hospitalId === encounter.hospitalId)?.hospitalName || 'Hospital'}*`,
            `Dear ${patient.fullName},`,
            '',
            `Your ${shareDoc.title} (${shareDoc.documentNumber}) is ${shareDoc.status === 'signed' ? 'signed and ready' : 'in draft'}.`,
            'For privacy, clinical details are not included in this message. Please collect your printed copy from reception or view it inside the Patient Portal.',
          ].join('\n')}
          onDownloadDocument={() => {
            setShareDoc(null);
            setPrintDoc(shareDoc);
          }}
        />
      )}
    </div>
  );
}
