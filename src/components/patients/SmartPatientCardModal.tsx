import { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Download,
  History,
  Printer,
  QrCode,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { api, buildPatientQrPayload, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { Patient } from '../../types/patient';
import type { PatientQrCard } from '../../types/patientQr';
import { generateQrDataUrl } from '../../utils/qr';
import { formatISTDateTime } from '../../utils/format';
import { Button, Modal, StatusChip, Textarea } from '../ui';

interface SmartPatientCardModalProps {
  open: boolean;
  onClose: () => void;
  patient: Pick<
    Patient,
    'id' | 'tenantId' | 'hospitalId' | 'branchId' | 'fullName' | 'uhid' | 'sex' | 'ageYears' | 'bloodGroup'
  >;
  /** When true (Patient Portal view), hides staff-only revoke/regenerate and scan logs. */
  patientViewOnly?: boolean;
}

type CardModalTab = 'card' | 'history';

const OUTCOME_TONE = {
  authorized: 'green',
  revoked: 'red',
  not_found: 'amber',
  cross_tenant_blocked: 'red',
  unauthorized_role: 'red',
} as const;

export function SmartPatientCardModal({
  open,
  onClose,
  patient,
  patientViewOnly = false,
}: SmartPatientCardModalProps) {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tab, setTab] = useState<CardModalTab>('card');
  const [tick, setTick] = useState(0);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [actionMode, setActionMode] = useState<'none' | 'regenerate' | 'revoke'>('none');
  const [reason, setReason] = useState('');
  const [cardState, setCardState] = useState<{
    activeCard: PatientQrCard | null;
    allCards: PatientQrCard[];
    scanLogs: ReturnType<typeof api.patientQr.listScanLogs>;
    error: string | null;
    loading: boolean;
  }>({
    activeCard: null,
    allCards: [],
    scanLogs: [],
    error: null,
    loading: false,
  });

  const isStaffManager =
    !patientViewOnly &&
    session?.activeRoleCode !== 'patient_portal' &&
    (can('patients.update') || can('patients.create'));

  const canViewHistory =
    !patientViewOnly &&
    session?.activeRoleCode !== 'patient_portal' &&
    can('patients.view');

  const hospitalName = useMemo(() => {
    void open;
    try {
      const db = getDb();
      return (
        db.hospitals.find((h) => h.id === patient.hospitalId)?.name || 'TAQVION Hospital'
      );
    } catch {
      return 'TAQVION Hospital';
    }
  }, [open, patient.hospitalId]);

  useEffect(() => {
    if (!open || !session) {
      setCardState({ activeCard: null, allCards: [], scanLogs: [], error: null, loading: false });
      return;
    }

    try {
      if (canViewHistory) {
        const allCards = api.patientQr.listCardsForPatient(session, patient.id);
        const existingActive = allCards.find((c) => c.status === 'active') ?? null;
        let nextActive = existingActive;
        let nextAll = allCards;
        // Only auto-create if patient has never had any card yet (if revoked, show revoked state cleanly)
        if (!existingActive && allCards.length === 0) {
          nextActive = api.patientQr.getOrCreateActiveCard(session, patient.id);
          nextAll = [nextActive];
        }
        let logs: ReturnType<typeof api.patientQr.listScanLogs> = [];
        try {
          logs = api.patientQr.listScanLogs(session, patient.id);
        } catch {
          logs = [];
        }
        setCardState({
          activeCard: nextActive,
          allCards: nextAll,
          scanLogs: logs,
          error: null,
          loading: false,
        });
        return;
      }

      const activeCard = api.patientQr.getOrCreateActiveCard(session, patient.id);
      setCardState({
        activeCard,
        allCards: [activeCard],
        scanLogs: [],
        error: null,
        loading: false,
      });
    } catch (err) {
      setCardState({
        activeCard: null,
        allCards: [],
        scanLogs: [],
        error: err instanceof Error ? err.message : 'Unable to load Smart Patient ID.',
        loading: false,
      });
    }
  }, [open, session, patient.id, canViewHistory, tick]);

  useEffect(() => {
    if (!open || !cardState.activeCard) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    const payload = buildPatientQrPayload(cardState.activeCard.token);
    generateQrDataUrl(payload, 220)
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, cardState.activeCard]);

  if (!open || !session) return null;

  const { activeCard, allCards, scanLogs, error: cardError } = cardState;

  const handleDownloadQr = () => {
    if (!qrDataUrl || !activeCard) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `taqvion-smart-id-${patient.uhid.replace(/[^a-zA-Z0-9-]/g, '_')}.png`;
    a.click();
    pushToast({ variant: 'success', title: 'QR image downloaded' });
  };

  const handlePrint = () => {
    window.print();
  };

  const handleRegenerate = () => {
    if (!session) return;
    try {
      api.patientQr.regenerateCard(session, patient.id, reason || 'Reissued by authorized staff');
      setActionMode('none');
      setReason('');
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: 'Smart Patient ID regenerated',
        message: 'Previous QR code is now revoked and cannot be scanned.',
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Regeneration failed',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  const handleRevoke = () => {
    if (!session) return;
    try {
      api.patientQr.revokeCard(session, patient.id, reason);
      setActionMode('none');
      setReason('');
      setTick((x) => x + 1);
      pushToast({
        variant: 'info',
        title: 'Smart Patient ID revoked',
        message: 'Scanning this card is now blocked until a new card is issued.',
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Revoke failed',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        setActionMode('none');
        setReason('');
        setTab('card');
        onClose();
      }}
      title="TAQVION Smart Patient ID"
      subtitle="Privacy-safe opaque QR identity card — contains zero diagnosis, phone, or Aadhaar data"
      maxWidthClass="max-w-2xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {activeCard && qrDataUrl && (
            <>
              <Button
                variant="outline"
                leftIcon={<Download className="h-4 w-4" />}
                onClick={handleDownloadQr}
              >
                Download QR
              </Button>
              <Button
                variant="primary"
                leftIcon={<Printer className="h-4 w-4" />}
                onClick={handlePrint}
              >
                Print Card
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {canViewHistory && (
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1 print:hidden">
            <button
              type="button"
              onClick={() => setTab('card')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                tab === 'card' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              <QrCode className="h-3.5 w-3.5" />
              Digital ID Card
            </button>
            <button
              type="button"
              onClick={() => setTab('history')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                tab === 'history' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              Scan Audit ({scanLogs.length})
            </button>
          </div>
        )}

        {cardError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {cardError}
          </div>
        )}

        {tab === 'card' && (
          <div className="space-y-4">
            {/* Printable Smart Patient ID Card */}
            <div className="rounded-2xl border border-[#0F1D4A] bg-[#020B2D] text-white p-5 sm:p-6 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/15 pb-4">
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-widest text-[#12D9FF]">
                    TAQVION Smart Patient ID
                  </div>
                  <div className="mt-1 text-base font-bold text-white">{hospitalName}</div>
                </div>
                {activeCard ? (
                  <StatusChip tone="green" label={`Active · v${activeCard.cardVersion}`} />
                ) : (
                  <StatusChip tone="red" label="Revoked" />
                )}
              </div>

              <div className="mt-4 flex flex-col sm:flex-row items-center sm:items-start justify-between gap-5">
                <div className="space-y-2.5 text-center sm:text-left">
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">
                      Patient Name
                    </div>
                    <div className="text-lg font-bold text-white">{patient.fullName}</div>
                  </div>
                  <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs">
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">UHID</div>
                      <div className="font-mono font-semibold text-[#12D9FF]">{patient.uhid}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">
                        Age / Sex
                      </div>
                      <div className="font-semibold text-white">
                        {patient.ageYears}y / {patient.sex}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">
                        Blood Group
                      </div>
                      <div className="font-semibold text-white">{patient.bloodGroup || '—'}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">
                        QR Ref
                      </div>
                      <div className="font-mono text-[11px] text-slate-200">
                        {activeCard ? `${activeCard.token.slice(0, 12)}…` : 'None'}
                      </div>
                    </div>
                  </div>
                  {activeCard && (
                    <div className="pt-1 text-[10px] text-slate-400">
                      Issued {formatISTDateTime(activeCard.issuedAt)}
                    </div>
                  )}
                </div>

                <div className="shrink-0 rounded-xl bg-white p-3 text-center">
                  {activeCard && qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`Smart Patient ID QR for ${patient.uhid}`}
                      className="h-36 w-36 mx-auto"
                    />
                  ) : activeCard ? (
                    <div className="h-36 w-36 flex items-center justify-center text-xs text-slate-500">
                      Generating QR…
                    </div>
                  ) : (
                    <div className="h-36 w-36 flex flex-col items-center justify-center gap-2 text-xs text-red-600">
                      <Ban className="h-7 w-7" />
                      <span>Card Revoked</span>
                    </div>
                  )}
                  <div className="mt-1.5 font-mono text-[9px] font-semibold text-[#020B2D]">
                    {activeCard ? 'SCAN AT RECEPTION' : 'INVALID / REVOKED'}
                  </div>
                </div>
              </div>

              <div className="mt-4 flex items-center gap-2 border-t border-white/10 pt-3 text-[11px] text-slate-300">
                <ShieldCheck className="h-4 w-4 text-[#12D9FF] shrink-0" />
                <span>
                  Privacy protected: This QR encodes only an opaque lookup token. Clinical records
                  require authorized hospital login.
                </span>
              </div>
            </div>

            {/* Staff-only lifecycle controls */}
            {isStaffManager && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3 print:hidden">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-[#020B2D]">
                      Card Security Controls (Staff Only)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Regenerating revokes the previous QR code immediately.
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                      onClick={() => {
                        setActionMode(actionMode === 'regenerate' ? 'none' : 'regenerate');
                        setReason('');
                      }}
                    >
                      {activeCard ? 'Regenerate QR' : 'Issue New Card'}
                    </Button>
                    {activeCard && (
                      <Button
                        variant="danger"
                        size="sm"
                        leftIcon={<Ban className="h-3.5 w-3.5" />}
                        onClick={() => {
                          setActionMode(actionMode === 'revoke' ? 'none' : 'revoke');
                          setReason('');
                        }}
                      >
                        Revoke Card
                      </Button>
                    )}
                  </div>
                </div>

                {actionMode !== 'none' && (
                  <div className="space-y-2.5 border-t border-slate-200 pt-3">
                    <Textarea
                      label={
                        actionMode === 'revoke'
                          ? 'Revocation Reason (required, min 4 chars)'
                          : 'Reissue Reason (optional)'
                      }
                      rows={2}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder={
                        actionMode === 'revoke'
                          ? 'e.g. Patient reported lost printed card.'
                          : 'e.g. Replacement card issued at Reception.'
                      }
                    />
                    <div className="flex justify-end gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setActionMode('none')}>
                        Cancel
                      </Button>
                      {actionMode === 'regenerate' ? (
                        <Button variant="primary" size="sm" onClick={handleRegenerate}>
                          Confirm Regenerate
                        </Button>
                      ) : (
                        <Button variant="danger" size="sm" onClick={handleRevoke}>
                          Confirm Revoke
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'history' && canViewHistory && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 text-xs font-bold text-[#020B2D]">
                Card Versions ({allCards.length})
              </div>
              {allCards.length === 0 ? (
                <div className="p-4 text-xs text-slate-500">No card history yet.</div>
              ) : (
                <ul className="divide-y divide-slate-100 text-xs">
                  {allCards.map((c) => (
                    <li key={c.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-bold text-[#020B2D]">v{c.cardVersion}</span>
                        <span className="mx-2 text-slate-300">|</span>
                        <span className="font-mono text-slate-600">{c.token.slice(0, 12)}…</span>
                        {c.revokedReason && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Reason: {c.revokedReason}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-slate-500">
                          {formatISTDateTime(c.issuedAt)}
                        </span>
                        <StatusChip
                          tone={c.status === 'active' ? 'green' : 'red'}
                          label={c.status === 'active' ? 'Active' : 'Revoked'}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 text-xs font-bold text-[#020B2D]">
                Scan Audit History ({scanLogs.length})
              </div>
              {scanLogs.length === 0 ? (
                <div className="p-4 text-xs text-slate-500">No QR scans recorded yet.</div>
              ) : (
                <ul className="divide-y divide-slate-100 text-xs max-h-56 overflow-y-auto">
                  {scanLogs.map((log) => (
                    <li key={log.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#020B2D]">
                          {log.actorName}{' '}
                          <span className="font-normal text-slate-500">({log.actorRole})</span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {log.tokenPrefix} · {log.reason || log.outcome}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-slate-500">
                          {formatISTDateTime(log.scannedAt)}
                        </span>
                        <StatusChip
                          tone={OUTCOME_TONE[log.outcome]}
                          label={log.outcome.replace(/_/g, ' ')}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
