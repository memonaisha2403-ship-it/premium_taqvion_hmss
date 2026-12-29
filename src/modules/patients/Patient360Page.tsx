import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarPlus,
  Download,
  GitMerge,
  QrCode,
  Search,
  ShieldCheck,
  ShieldOff,
  X,
} from 'lucide-react';
import { api } from '../../api';
import {
  filterTimelineEvents,
  TIMELINE_CATEGORIES,
  type TimelineCategory,
} from '../../api/patients';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { ConsentType } from '../../types/patient';
import type { LanguageCode } from '../../types/auth';
import { formatINR, formatISTDateTime } from '../../utils/format';
import {
  Button,
  ErrorState,
  Modal,
  Select,
  StatusChip,
  Textarea,
} from '../../components/ui';
import { PatientBanner } from '../../components/clinical/PatientBanner';
import { SmartPatientCardModal } from '../../components/patients/SmartPatientCardModal';

type P360Tab = 'timeline' | 'consents' | 'visits' | 'charges' | 'profile';

export function Patient360Page() {
  const { patientId } = useParams<{ patientId: string }>();
  const navigate = useNavigate();
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tab, setTab] = useState<P360Tab>('timeline');
  const [tick, setTick] = useState(0);

  // Consent grant / revoke modals
  const [grantModal, setGrantModal] = useState(false);
  const [grantType, setGrantType] = useState<ConsentType>('treatment');
  const [grantLang, setGrantLang] = useState<LanguageCode>('en');
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  // Merge request modal
  const [mergeModal, setMergeModal] = useState(false);
  const [targetPatientId, setTargetPatientId] = useState('');
  const [mergeReason, setMergeReason] = useState('');
  const [smartIdOpen, setSmartIdOpen] = useState(false);

  // Timeline 360 filters
  const [tlCategory, setTlCategory] = useState<TimelineCategory>('all');
  const [tlFrom, setTlFrom] = useState('');
  const [tlTo, setTlTo] = useState('');
  const [tlSearch, setTlSearch] = useState('');

  const result = useMemo(() => {
    void tick;
    if (!session || !patientId) return { error: 'Missing patient ID' };
    try {
      return { data: api.patients.get360Data(session, patientId), error: null };
    } catch (err) {
      return { data: null, error: err instanceof Error ? err.message : 'Unable to load patient' };
    }
  }, [session, patientId, tick]);

  const otherPatients = useMemo(() => {
    if (!session || !mergeModal) return [];
    return api.patients.search(session, '').filter((p) => p.id !== patientId);
  }, [session, mergeModal, patientId]);

  if (!session) return null;

  if (result.error || !result.data) {
    return (
      <div className="space-y-4">
        <Button variant="outline" size="sm" leftIcon={<ArrowLeft className="h-4 w-4" />} onClick={() => navigate('/patients')}>
          Back to Directory
        </Button>
        <ErrorState title="Unable to open Patient 360" message={result.error ?? 'Unknown error'} />
      </div>
    );
  }

  const { patient, consents, appointments, vitals, charges, timeline } = result.data;

  const handleExportSummary = () => {
    try {
      const payload = api.patients.exportPatientSummary(session, patient.id);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${patient.uhid.replace(/\//g, '-')}-summary.json`;
      a.click();
      URL.revokeObjectURL(url);
      pushToast({ variant: 'success', title: 'Patient summary exported' });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Consent Enforcement Blocked Export',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button
          variant="outline"
          size="sm"
          leftIcon={<ArrowLeft className="h-4 w-4" />}
          onClick={() => navigate('/patients')}
        >
          Directory
        </Button>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<QrCode className="h-4 w-4" />}
            onClick={() => setSmartIdOpen(true)}
          >
            Smart ID Card
          </Button>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Download className="h-4 w-4" />}
            onClick={handleExportSummary}
          >
            Export Summary
          </Button>
          {can('patients.update') && (
            <Button
              variant="outline"
              size="sm"
              leftIcon={<GitMerge className="h-4 w-4" />}
              onClick={() => {
                setMergeModal(true);
                setMergeReason('');
              }}
            >
              Request Merge
            </Button>
          )}
          {can('appointments.create') && (
            <Button
              variant="primary"
              size="sm"
              leftIcon={<CalendarPlus className="h-4 w-4" />}
              onClick={() => navigate(`/opd/appointments?bookPatientId=${patient.id}`)}
            >
              Book OPD Appointment
            </Button>
          )}
        </div>
      </div>

      {/* Pinned Patient Banner */}
      <PatientBanner patient={patient} />

      {/* Section Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1 w-fit">
        {(
          [
            ['timeline', `360 Timeline (${timeline.length})`],
            ['consents', `Consents (${consents.length})`],
            ['visits', `Visits & Vitals (${appointments.length})`],
            ['charges', `Charges (${charges.length})`],
            ['profile', 'Demographics'],
          ] as [P360Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              tab === key ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'timeline' && (() => {
        const filteredTimeline = filterTimelineEvents(timeline, {
          category: tlCategory,
          fromDate: tlFrom,
          toDate: tlTo,
          search: tlSearch,
          viewerRole: session.activeRoleCode,
        });
        const hasFilters = tlCategory !== 'all' || Boolean(tlFrom) || Boolean(tlTo) || Boolean(tlSearch.trim());
        return (
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">
                  Chronological Patient 360 Timeline
                </h2>
                <p className="text-[11px] text-slate-500">
                  Showing {filteredTimeline.length} of {timeline.length} events
                </p>
              </div>
              {hasFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={<X className="h-3.5 w-3.5" />}
                  onClick={() => {
                    setTlCategory('all');
                    setTlFrom('');
                    setTlTo('');
                    setTlSearch('');
                  }}
                >
                  Reset Filters
                </Button>
              )}
            </div>

            {/* Category & Date Filter Bar */}
            <div className="flex flex-wrap items-end gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="flex-1 min-w-[180px]">
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Search Events
                </label>
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    value={tlSearch}
                    onChange={(e) => setTlSearch(e.target.value)}
                    placeholder="Doctor, test, Rx, IPD..."
                    className="hms-focus h-8 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-2.5 text-xs"
                  />
                </div>
              </div>
              <div className="min-w-[160px]">
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Category
                </label>
                <select
                  value={tlCategory}
                  onChange={(e) => setTlCategory(e.target.value as TimelineCategory)}
                  className="hms-focus h-8 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-[#020B2D]"
                >
                  {TIMELINE_CATEGORIES.map((cat) => (
                    <option key={cat.value} value={cat.value}>
                      {cat.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  From
                </label>
                <input
                  type="date"
                  value={tlFrom}
                  onChange={(e) => setTlFrom(e.target.value)}
                  className="hms-focus h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-[#020B2D]"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  To
                </label>
                <input
                  type="date"
                  value={tlTo}
                  onChange={(e) => setTlTo(e.target.value)}
                  className="hms-focus h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-[#020B2D]"
                />
              </div>
            </div>

            {filteredTimeline.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                No timeline events match the selected filters.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredTimeline.map((item) => (
                  <div key={item.id} className="py-3 flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="uppercase font-mono text-[10px] font-bold rounded bg-slate-100 px-1.5 py-0.5 text-[#020B2D]">
                          {item.kind}
                        </span>
                        <span className="text-xs font-bold text-[#020B2D]">{item.title}</span>
                        {item.isInternal && (
                          <span className="text-[10px] font-semibold rounded bg-amber-100 text-amber-800 px-1.5 py-0.5">
                            Draft / Staff Only
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-xs text-slate-600">{item.detail}</div>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500">
                      {formatISTDateTime(item.timestamp)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {tab === 'consents' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-600">
              Revoking <strong>Treatment</strong> consent blocks OPD check-in/triage; revoking{' '}
              <strong>Data Sharing</strong> blocks external summary export.
            </p>
            {can('patients.update') && (
              <Button
                variant="primary"
                size="sm"
                leftIcon={<ShieldCheck className="h-4 w-4" />}
                onClick={() => setGrantModal(true)}
              >
                Record Consent
              </Button>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
            {consents.map((c) => (
              <div key={c.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold capitalize text-[#020B2D]">
                      {c.consentType.replace('_', ' ')}
                    </span>
                    <StatusChip
                      tone={c.status === 'active' ? 'green' : 'red'}
                      label={c.status}
                    />
                    <span className="font-mono text-xs text-slate-500">
                      {c.consentVersion} · {c.language.toUpperCase()}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    Granted {formatISTDateTime(c.grantedAt)} by {c.capturedBy}
                    {c.revokedAt ? ` · Revoked ${formatISTDateTime(c.revokedAt)} (${c.revokedReason})` : ''}
                  </div>
                </div>
                {c.status === 'active' && can('patients.update') && (
                  <Button
                    variant="outline"
                    size="sm"
                    leftIcon={<ShieldOff className="h-3.5 w-3.5 text-red-600" />}
                    onClick={() => {
                      setRevokeId(c.id);
                      setRevokeReason('');
                    }}
                  >
                    Revoke
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'visits' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#020B2D]">OPD Visits</h2>
            {appointments.length === 0 ? (
              <p className="text-xs text-slate-500">No appointments recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {appointments.map((a) => (
                  <div key={a.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="font-bold text-[#020B2D]">{a.doctorName}</div>
                      <div className="text-slate-500">
                        {a.appointmentDate} · {a.slotTime} · {a.source}
                      </div>
                    </div>
                    <StatusChip
                      tone={
                        a.status === 'completed'
                          ? 'green'
                          : a.status === 'cancelled' || a.status === 'no_show'
                          ? 'red'
                          : 'blue'
                      }
                      label={a.status.replace('_', ' ')}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#020B2D]">Recorded Triage Vitals</h2>
            {vitals.length === 0 ? (
              <p className="text-xs text-slate-500">No triage vitals recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {vitals.map((v) => (
                  <div key={v.id} className="py-2.5 text-xs space-y-1">
                    <div className="flex justify-between font-semibold text-[#020B2D]">
                      <span>
                        BP {v.bpSystolic}/{v.bpDiastolic} · HR {v.pulseBpm} · SpO₂ {v.spo2Percent}%
                      </span>
                      <span className="font-mono">BMI {v.bmi}</span>
                    </div>
                    <div className="text-slate-600">
                      Temp {v.temperatureF}°F · Wt {v.weightKg}kg · Ht {v.heightCm}cm · Pain{' '}
                      {v.painScore}/10
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {formatISTDateTime(v.recordedAt)} · {v.recordedByName}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'charges' && (
        <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
          {charges.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">No charges generated yet.</div>
          ) : (
            charges.map((ch) => (
              <div key={ch.id} className="p-4 flex items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-bold text-[#020B2D]">{ch.serviceName}</div>
                  <div className="text-slate-500">
                    {ch.description} · Ref: <span className="font-mono">{ch.sourceRef}</span>
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono font-bold text-sm text-[#020B2D]">
                    {formatINR(ch.totalPaise)}
                  </div>
                  <StatusChip
                    tone={ch.status === 'billed' ? 'green' : ch.status === 'waived' ? 'blue' : 'amber'}
                    label={ch.status}
                  />
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'profile' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
          <div><div className="text-slate-500">DOB</div><div className="font-semibold font-mono">{patient.dob} ({patient.ageYears}y)</div></div>
          <div><div className="text-slate-500">Mobile</div><div className="font-semibold font-mono">{patient.mobile}</div></div>
          <div><div className="text-slate-500">Address</div><div className="font-semibold">{patient.addressLine1 || '—'}, {patient.city}, {patient.pinCode}</div></div>
          <div><div className="text-slate-500">ID Proof (Masked)</div><div className="font-semibold font-mono">{patient.idProofType?.toUpperCase() || '—'} {patient.idProofNumberMasked || ''}</div></div>
          <div><div className="text-slate-500">Guardian</div><div className="font-semibold">{patient.guardianName ? `${patient.guardianName} (${patient.guardianRelation})` : '—'}</div></div>
          <div><div className="text-slate-500">Emergency Contact</div><div className="font-semibold">{patient.emergencyContactName || '—'} {patient.emergencyContactMobile || ''}</div></div>
        </div>
      )}

      {/* Grant Consent Modal */}
      <Modal
        open={grantModal}
        onClose={() => setGrantModal(false)}
        title="Capture Patient Consent"
        footer={
          <>
            <Button variant="outline" onClick={() => setGrantModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                api.patients.grantConsent(session, patient.id, grantType, grantLang);
                setGrantModal(false);
                setTick((x) => x + 1);
                pushToast({ variant: 'success', title: 'Consent recorded' });
              }}
            >
              Grant Consent
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            label="Consent Type"
            value={grantType}
            onChange={(e) => setGrantType(e.target.value as ConsentType)}
            options={[
              { value: 'treatment', label: 'Treatment Consent' },
              { value: 'data_sharing', label: 'Data Sharing (External / ABDM-ready)' },
              { value: 'communication', label: 'Communication (SMS / Reminders)' },
            ]}
          />
          <Select
            label="Consent Language"
            value={grantLang}
            onChange={(e) => setGrantLang(e.target.value as LanguageCode)}
            options={[
              { value: 'en', label: 'English' },
              { value: 'hi', label: 'Hindi' },
              { value: 'gu', label: 'Gujarati' },
            ]}
          />
        </div>
      </Modal>

      {/* Revoke Consent Modal */}
      <Modal
        open={Boolean(revokeId)}
        onClose={() => setRevokeId(null)}
        title="Revoke Consent"
        footer={
          <>
            <Button variant="outline" onClick={() => setRevokeId(null)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                if (!revokeId) return;
                try {
                  api.patients.revokeConsent(session, revokeId, revokeReason);
                  setRevokeId(null);
                  setTick((x) => x + 1);
                  pushToast({ variant: 'warning', title: 'Consent revoked' });
                } catch (err) {
                  pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
                }
              }}
            >
              Confirm Revoke
            </Button>
          </>
        }
      >
        <Textarea
          label="Revocation Reason"
          required
          rows={3}
          value={revokeReason}
          onChange={(e) => setRevokeReason(e.target.value)}
          placeholder="e.g. Patient requested withdrawal of data sharing consent."
        />
      </Modal>

      {/* Request Merge Modal */}
      <Modal
        open={mergeModal}
        onClose={() => setMergeModal(false)}
        title="Request Duplicate Patient Merge"
        subtitle={`Source ${patient.fullName} (${patient.uhid}) will merge into selected target upon approval by a different user.`}
        footer={
          <>
            <Button variant="outline" onClick={() => setMergeModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                try {
                  api.patients.requestMerge(session, patient.id, targetPatientId, mergeReason);
                  setMergeModal(false);
                  pushToast({
                    variant: 'info',
                    title: 'Merge Request Submitted',
                    message: 'Requires approval by a different authoriser (Maker-Checker).',
                  });
                } catch (err) {
                  pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
                }
              }}
            >
              Submit Merge Request
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            label="Target Surviving Patient Record"
            placeholderOption="Select target patient..."
            value={targetPatientId}
            onChange={(e) => setTargetPatientId(e.target.value)}
            options={otherPatients.map((p) => ({
              value: p.id,
              label: `${p.fullName} (${p.uhid}) — ${p.mobile}`,
            }))}
          />
          <Textarea
            label="Merge Justification (min 8 chars)"
            required
            rows={3}
            value={mergeReason}
            onChange={(e) => setMergeReason(e.target.value)}
            placeholder="e.g. Duplicate UHID created during emergency walk-in; verified matching mobile & DOB."
          />
        </div>
      </Modal>

      <SmartPatientCardModal
        open={smartIdOpen}
        onClose={() => setSmartIdOpen(false)}
        patient={patient}
      />
    </div>
  );
}
