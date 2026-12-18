import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, ShieldAlert, Lock, ExternalLink } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { Patient } from '../../types/patient';
import { t } from '../../i18n/translations';
import { Modal, Button, Textarea } from '../ui';
import { PatientBanner } from '../clinical/PatientBanner';

export function GlobalPatientSearch() {
  const navigate = useNavigate();
  const { session, language, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Patient[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [isBreakGlassView, setIsBreakGlassView] = useState(false);
  const [breakGlassTarget, setBreakGlassTarget] = useState<Patient | null>(null);
  const [bgReason, setBgReason] = useState('');
  const [bgError, setBgError] = useState('');

  const hasPatientAccess = can('patients.view');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!session || !hasPatientAccess || !query.trim()) {
      setResults([]);
      return;
    }
    try {
      setResults(api.patients.search(session, query));
    } catch {
      setResults([]);
    }
  }, [query, session, hasPatientAccess]);

  const handleOpenPatient = (patient: Patient) => {
    if (!session) return;
    setOpen(false);
    try {
      const loaded = api.patients.getById(session, patient.id);
      setIsBreakGlassView(false);
      setSelectedPatient(loaded);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Access blocked';
      if (msg.includes('BREAK_GLASS_REQUIRED')) {
        if (can('break_glass.create')) {
          setBreakGlassTarget(patient);
          setBgReason('');
          setBgError('');
        } else {
          pushToast({
            variant: 'error',
            title: 'Out-of-scope patient',
            message: 'Your role cannot initiate Break-Glass access for cross-branch restricted patients.',
          });
        }
      } else {
        pushToast({ variant: 'error', title: 'Access Error', message: msg });
      }
    }
  };

  const handleBreakGlassSubmit = () => {
    if (!session || !breakGlassTarget) return;
    try {
      const res = api.breakGlass.triggerAccess(session, breakGlassTarget.id, bgReason);
      setBreakGlassTarget(null);
      setIsBreakGlassView(true);
      setSelectedPatient(res.patient);
      pushToast({
        variant: 'warning',
        title: 'Break-Glass Access Logged',
        message: 'This emergency view has been recorded for Medical Superintendent review.',
      });
    } catch (err) {
      setBgError(err instanceof Error ? err.message : 'Unable to log break-glass access.');
    }
  };

  return (
    <>
      <div className="relative flex-1 max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 180)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          disabled={!hasPatientAccess}
          placeholder={
            hasPatientAccess
              ? t(language, 'searchPlaceholder')
              : 'Patient search disabled for this role (Press /)'
          }
          aria-label="Global patient search"
          className="hms-focus w-full min-h-[38px] rounded-lg border border-slate-300 bg-slate-50 pl-9 pr-10 py-1.5 text-xs sm:text-sm text-[#020B2D] placeholder:text-slate-400 focus:bg-white disabled:cursor-not-allowed disabled:opacity-70"
        />
        <kbd className="pointer-events-none hidden sm:inline-flex absolute right-2.5 top-1/2 -translate-y-1/2 items-center rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-500">
          /
        </kbd>

        {open && query.trim() && hasPatientAccess && (
          <div className="absolute left-0 right-0 top-full z-40 mt-1.5 max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
            {results.length === 0 ? (
              <div className="px-4 py-4 text-xs text-slate-500">
                No patients in your tenant matched &ldquo;{query}&rdquo;.
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {results.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleOpenPatient(p);
                      }}
                      className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-slate-50 cursor-pointer"
                    >
                      <div>
                        <div className="text-xs font-bold text-[#020B2D]">
                          {p.fullName}{' '}
                          <span className="font-normal text-slate-500">
                            ({p.ageYears}y/{p.sex})
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {p.uhid} · {p.mobile}
                          {p.abhaNumber ? ` · ABHA ${p.abhaNumber}` : ''}
                        </div>
                      </div>
                      {p.isRestrictedScope && p.branchId !== session?.branchId && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700">
                          <Lock className="h-3 w-3" />
                          Break-Glass
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Patient Banner Viewer Modal */}
      <Modal
        open={Boolean(selectedPatient)}
        onClose={() => setSelectedPatient(null)}
        title="Patient Record Summary"
        subtitle="Audit-logged patient banner view"
        maxWidthClass="max-w-3xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setSelectedPatient(null)}>
              Close
            </Button>
            {selectedPatient && (
              <Button
                variant="primary"
                leftIcon={<ExternalLink className="h-4 w-4" />}
                onClick={() => {
                  const id = selectedPatient.id;
                  setSelectedPatient(null);
                  navigate(`/patients/${id}`);
                }}
              >
                Open Patient 360
              </Button>
            )}
          </>
        }
      >
        {selectedPatient && (
          <div className="space-y-4">
            <PatientBanner patient={selectedPatient} isBreakGlass={isBreakGlassView} />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div>
                <div className="text-slate-500">Date of Birth</div>
                <div className="font-semibold font-mono text-[#020B2D]">{selectedPatient.dob}</div>
              </div>
              <div>
                <div className="text-slate-500">City & PIN</div>
                <div className="font-semibold text-[#020B2D]">
                  {selectedPatient.city} — {selectedPatient.pinCode}
                </div>
              </div>
              <div>
                <div className="text-slate-500">ABHA Address</div>
                <div className="font-semibold font-mono text-[#020B2D]">
                  {selectedPatient.abhaAddress || 'Not linked'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Payer Class</div>
                <div className="font-semibold uppercase text-[#020B2D]">
                  {selectedPatient.payerClass}
                </div>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Break-Glass Prompt Modal */}
      <Modal
        open={Boolean(breakGlassTarget)}
        onClose={() => setBreakGlassTarget(null)}
        title="Emergency Break-Glass Access Required"
        subtitle="This patient belongs to a restricted cross-branch scope. Access is logged and reviewed by Hospital Administration."
        footer={
          <>
            <Button variant="outline" onClick={() => setBreakGlassTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleBreakGlassSubmit}>
              Log Reason & Open Record
            </Button>
          </>
        }
      >
        {breakGlassTarget && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <strong>{breakGlassTarget.fullName}</strong> ({breakGlassTarget.uhid}) is outside your
                active branch scope. Enter a clinical justification (minimum 10 characters).
              </div>
            </div>
            <Textarea
              label="Clinical Break-Glass Reason"
              rows={3}
              required
              value={bgReason}
              onChange={(e) => setBgReason(e.target.value)}
              placeholder="e.g. Emergency cardiology referral from Surat casualty; urgent allergy verification required."
              error={bgError}
            />
          </div>
        )}
      </Modal>
    </>
  );
}
