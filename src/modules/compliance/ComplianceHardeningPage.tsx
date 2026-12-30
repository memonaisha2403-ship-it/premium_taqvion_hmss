import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  Download,
  FileJson,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Wifi,
} from 'lucide-react';
import { api } from '../../api';
import { abdmClient, type AbdmStatusDto } from '../../api/abdmClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { LanguageCode } from '../../types/auth';
import type {
  AbdmConsentArtefact,
  BreachSeverity,
  DpdpBreachRecord,
  DpdpPrincipalRequest,
  DpdpRequestType,
  FhirR4Bundle,
  FhirValidationResult,
  OfflineQueueItem,
} from '../../types/compliance';
import type { ConsentType } from '../../types/patient';
import { downloadCsvFile } from '../../utils/csv';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { scrubForLog } from '../../utils/logScrubber';
import {
  Button,
  Input,
  Modal,
  Select,
  StatusChip,
  Textarea,
  VirtualizedList,
} from '../../components/ui';

type ComplianceTab = 'abdm' | 'dpdp' | 'offline' | 'export';

function downloadJsonFile(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function ComplianceHardeningPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [tab, setTab] = useState<ComplianceTab>('abdm');
  const [tick, setTick] = useState(0);

  // ABDM state
  const [ccPatientId, setCcPatientId] = useState('');
  const [ccAbhaNum, setCcAbhaNum] = useState('');
  const [ccAbhaAddr, setCcAbhaAddr] = useState('');
  const [ccTitle, setCcTitle] = useState('');
  const [artPatientId, setArtPatientId] = useState('');
  const [artHandle, setArtHandle] = useState('');
  const [artPurpose, setArtPurpose] = useState<AbdmConsentArtefact['purposeCode']>('CAREMGT');
  const [fhirPatientId, setFhirPatientId] = useState('');
  const [fhirPreview, setFhirPreview] = useState<{
    bundle: FhirR4Bundle;
    validation: FhirValidationResult;
    serverValidated?: boolean;
  } | null>(null);
  const [abdmStatus, setAbdmStatus] = useState<AbdmStatusDto | null>(null);
  const [abdmStatusError, setAbdmStatusError] = useState('');
  const [abdmLoading, setAbdmLoading] = useState(false);
  const [abdmVerifying, setAbdmVerifying] = useState(false);
  const [abdmSaving, setAbdmSaving] = useState(false);
  const [abdmVerifyMsg, setAbdmVerifyMsg] = useState('');
  const [hipId, setHipId] = useState('');
  const [hipName, setHipName] = useState('');
  const [facilityId, setFacilityId] = useState('');
  const [abdmEnv, setAbdmEnv] = useState<'sandbox' | 'production'>('sandbox');
  const [callbackBaseUrl, setCallbackBaseUrl] = useState('');

  const loadAbdmStatus = useCallback(async () => {
    if (!session) return;
    setAbdmLoading(true);
    setAbdmStatusError('');
    try {
      const st = await abdmClient.getStatus(session.hospitalId);
      setAbdmStatus(st);
      setHipId(st.hospitalConfig.hipId || '');
      setHipName(st.hospitalConfig.hipName || '');
      setFacilityId(st.hospitalConfig.facilityId || '');
      setAbdmEnv(st.hospitalConfig.environment || 'sandbox');
      setCallbackBaseUrl(st.hospitalConfig.callbackBaseUrl || '');
    } catch (err) {
      setAbdmStatusError(err instanceof Error ? err.message : 'Unable to load backend ABDM status.');
    } finally {
      setAbdmLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void loadAbdmStatus();
  }, [loadAbdmStatus]);

  // DPDP state
  const [noticeLang, setNoticeLang] = useState<LanguageCode>('en');
  const [reqPatientId, setReqPatientId] = useState('');
  const [reqType, setReqType] = useState<DpdpRequestType>('erasure');
  const [reqDetails, setReqDetails] = useState('');
  const [reqGuardianName, setReqGuardianName] = useState('');
  const [reqGuardianConfirmed, setReqGuardianConfirmed] = useState(false);
  const [reqCorrField, setReqCorrField] =
    useState<NonNullable<DpdpPrincipalRequest['correctionField']>>('city');
  const [reqCorrValue, setReqCorrValue] = useState('');
  const [processModalReq, setProcessModalReq] = useState<DpdpPrincipalRequest | null>(null);
  const [processAction, setProcessAction] = useState<'fulfill' | 'block_legal_retention' | 'reject'>('fulfill');
  const [processNotes, setProcessNotes] = useState('');

  // Consent withdrawal
  const [wdPatientId, setWdPatientId] = useState('');
  const [wdConsentType, setWdConsentType] = useState<ConsentType>('data_sharing');
  const [wdReason, setWdReason] = useState('');

  // Breach form
  const [breachTitle, setBreachTitle] = useState('');
  const [breachCategory, setBreachCategory] =
    useState<DpdpBreachRecord['category']>('misdirected_print_or_message');
  const [breachSeverity, setBreachSeverity] = useState<BreachSeverity>('medium');
  const [breachAffected, setBreachAffected] = useState('1');
  const [breachRootCause, setBreachRootCause] = useState('');
  const [breachContainment, setBreachContainment] = useState('');

  // Offline Queue state
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [offKind, setOffKind] = useState<'opd_checkin' | 'billing_payment' | 'opd_appointment'>('opd_checkin');
  const [offAppointmentId, setOffAppointmentId] = useState('');
  const [offBillId, setOffBillId] = useState('');
  const [offPayAmountInr, setOffPayAmountInr] = useState('200');
  const [offPatientId, setOffPatientId] = useState('');
  const [offDoctorId, setOffDoctorId] = useState('');
  const [offSlotTime, setOffSlotTime] = useState('11:00');
  const [offIdempotencyKey, setOffIdempotencyKey] = useState('');
  const [syncing, setSyncing] = useState(false);

  // Scrubber preview
  const [scrubberResult, setScrubberResult] = useState<string>('');

  const data = useMemo(() => {
    void tick;
    if (!session) return null;
    const abdm = api.compliance.getAbdmWorkspace(session);
    const dpdp = api.compliance.getDpdpWorkspace(session);
    const offlineQueue = api.compliance.listOfflineQueue(session);
    const patients = can('patients.view') ? api.patients.search(session, '') : [];
    const appointments = can('appointments.view') ? api.opd.listAppointments(session) : [];
    const schedules = can('appointments.view')
      ? api.opd.getBookableSchedules(session, session.branchId)
      : [];
    const bills = can('billing.view') ? api.billing.listBills(session) : [];
    return { abdm, dpdp, offlineQueue, patients, appointments, schedules, bills };
  }, [session, can, tick]);

  if (!session || !data) return null;

  const selectedReqPatient = data.patients.find((p) => p.id === (reqPatientId || data.patients[0]?.id));
  const previewHolds =
    selectedReqPatient && reqType === 'erasure'
      ? api.compliance.previewRetentionHolds(session, selectedReqPatient.id)
      : [];

  const queuedCount = data.offlineQueue.filter((q) => q.status === 'queued').length;
  const conflictCount = data.offlineQueue.filter((q) => q.status === 'conflict').length;

  const handleReplay = async () => {
    setSyncing(true);
    try {
      const res = await api.compliance.replayOfflineQueue(session, { simulateOffline });
      setTick((x) => x + 1);
      pushToast({
        variant: res.conflicts > 0 ? 'warning' : 'success',
        title: 'Offline Queue Replay Complete',
        message: `${res.synced} synced · ${res.skippedIdempotent} idempotent skipped · ${res.conflicts} conflict(s).`,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Sync Paused',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleResolveConflict = async (
    item: OfflineQueueItem,
    resolution: 'keep_server' | 'apply_local' | 'discard'
  ) => {
    try {
      await api.compliance.resolveOfflineConflict(session, item.id, resolution);
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: `Conflict Resolved (${resolution})`,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Conflict Resolution Failed',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">
            Compliance Readiness &amp; Hardening
          </h1>
          <p className="text-xs text-slate-600">
            ABDM-ready screens (not certified), DPDP data principal &amp; breach tooling, encrypted offline OPD/billing queue, and tenant export.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-xl bg-slate-200/70 p-1" role="tablist" aria-label="Compliance workspace sections">
          {(
            [
              { id: 'abdm', label: 'ABDM Readiness (Not Certified)' },
              { id: 'dpdp', label: 'DPDP Notices, Rights & Breaches' },
              { id: 'offline', label: `Offline Queue (${queuedCount}Q / ${conflictCount}C)` },
              { id: 'export', label: 'Tenant Export & Security' },
            ] as const
          ).map((tItem) => (
            <button
              key={tItem.id}
              type="button"
              role="tab"
              aria-selected={tab === tItem.id}
              onClick={() => setTab(tItem.id)}
              className={`hms-focus px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                tab === tItem.id ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-700 hover:text-[#020B2D]'
              }`}
            >
              {tItem.label}
            </button>
          ))}
        </div>
      </div>

      {/* Mandatory ABDM Sandbox Banner */}
      <div
        role="alert"
        className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950"
      >
        <AlertTriangle className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
        <div className="text-xs">
          <div className="font-bold text-sm">{data.abdm.bannerText}</div>
          <p className="mt-0.5 text-amber-900">
            External NHA ABDM Milestone M1/M2/M3 sandbox APIs, HIE-CM cryptographic signing, and statutory DPDP legal interpretations are NOT connected and are marked{' '}
            <strong className="font-mono">UNVERIFIED</strong>. Do not represent this build as government-certified.
          </p>
        </div>
      </div>

      {/* TAB 1: ABDM READINESS */}
      {tab === 'abdm' && (
        <div className="space-y-6">
          {/* 3-Tier Honest Status Separation + Data Environment */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">
                  ABDM Integration Readiness — 3-Tier Status Separation
                </h2>
                <p className="text-[11px] text-slate-600">
                  Hospital-scoped ({session.hospitalId}). External integrations remain explicitly NOT CONNECTED until verified with real credentials and an official ABDM gateway response.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip
                  tone={abdmStatus?.dataEnvironment === 'PRODUCTION' ? 'green' : 'amber'}
                  label={abdmStatus?.dataEnvironment ?? 'DEMO / TEST DATA'}
                />
                <Button
                  size="sm"
                  variant="outline"
                  isLoading={abdmLoading}
                  leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                  onClick={() => void loadAbdmStatus()}
                >
                  Refresh Status
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs">
                <div className="flex items-center justify-between font-bold text-[#020B2D]">
                  <span>1. UI Ready</span>
                  <StatusChip tone="green" label={abdmStatus?.tiers.uiReady !== false ? 'READY' : 'PENDING'} />
                </div>
                <p className="mt-1 text-[11px] text-slate-700">
                  Screens, fields, local structural FHIR R4 validator, care-context drafts, and consent UI exist locally.
                </p>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs">
                <div className="flex items-center justify-between font-bold text-[#020B2D]">
                  <span>2. Sandbox Connected</span>
                  <StatusChip
                    tone={abdmStatus?.tiers.sandboxConnected ? 'green' : 'red'}
                    label={abdmStatus?.tiers.sandboxConnected ? 'CONNECTED' : 'NOT CONNECTED'}
                  />
                </div>
                <p className="mt-1 text-[11px] text-slate-700">
                  {abdmStatus?.envStatus.missingEnvVars.length
                    ? `Missing server env: ${abdmStatus.envStatus.missingEnvVars.join(', ')}`
                    : abdmStatus?.hospitalConfig.lastSandboxVerifyMessage || 'Not yet verified against official ABDM sandbox.'}
                </p>
              </div>
              <div className="rounded-lg border border-red-200 bg-red-50/60 p-3 text-xs">
                <div className="flex items-center justify-between font-bold text-[#020B2D]">
                  <span>3. Verified Integration</span>
                  <StatusChip tone="red" label="NOT CONNECTED" />
                </div>
                <p className="mt-1 text-[11px] text-slate-700">
                  Not ABDM/NHA certified. Production HIE-CM/M1/M2/M3 certification and legal DPDP sign-off are pending.
                </p>
              </div>
            </div>

            {abdmStatusError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
                Backend ABDM status check failed: {abdmStatusError}
              </div>
            )}

            {/* Per-Capability Matrix */}
            {abdmStatus && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3">Capability</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {abdmStatus.capabilities.map((cap) => (
                      <tr key={cap.key}>
                        <td className="py-2 pr-3 font-semibold text-[#020B2D] whitespace-nowrap">{cap.label}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          <StatusChip
                            tone={cap.verifiedIntegration || cap.sandboxConnected ? 'green' : 'amber'}
                            label={cap.statusLabel}
                          />
                        </td>
                        <td className="py-2 text-slate-600">{cap.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Hospital-Wise HIP Configuration (Non-Secret Metadata Only) */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-[#020B2D]">
                    Hospital-Wise ABDM HIP Configuration (Non-Secret Metadata)
                  </h3>
                  <p className="text-[11px] text-slate-600">
                    Client credentials (<code className="font-mono">ABDM_CLIENT_ID</code>, <code className="font-mono">ABDM_CLIENT_SECRET</code>, <code className="font-mono">ABDM_SANDBOX_BASE_URL</code>, <code className="font-mono">ABDM_CM_ID</code>) are read exclusively from server environment variables.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  isLoading={abdmVerifying}
                  onClick={async () => {
                    setAbdmVerifying(true);
                    setAbdmVerifyMsg('');
                    try {
                      const res = await abdmClient.verifySandbox(session.hospitalId);
                      setAbdmVerifyMsg(res.message);
                      pushToast({
                        variant: res.ok ? 'success' : 'warning',
                        title: res.status,
                        message: res.message,
                      });
                      await loadAbdmStatus();
                    } catch (err) {
                      const msg = err instanceof Error ? err.message : 'Verification request failed.';
                      setAbdmVerifyMsg(msg);
                      pushToast({ variant: 'error', title: 'Verification Failed', message: msg });
                    } finally {
                      setAbdmVerifying(false);
                    }
                  }}
                >
                  Verify Sandbox Connectivity
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                <Input label="HIP ID" value={hipId} onChange={(e) => setHipId(e.target.value)} placeholder="IN24XXXXXXXX" />
                <Input label="HIP Name" value={hipName} onChange={(e) => setHipName(e.target.value)} placeholder="Hospital Name" />
                <Input label="HFR Facility ID" value={facilityId} onChange={(e) => setFacilityId(e.target.value)} placeholder="HFR-ID" />
                <Select
                  label="Environment"
                  value={abdmEnv}
                  onChange={(e) => setAbdmEnv(e.target.value === 'production' ? 'production' : 'sandbox')}
                  options={[
                    { value: 'sandbox', label: 'Sandbox' },
                    { value: 'production', label: 'Production (Unverified)' },
                  ]}
                />
                <Input
                  label="HTTPS Callback Base URL"
                  value={callbackBaseUrl}
                  onChange={(e) => setCallbackBaseUrl(e.target.value)}
                  placeholder="https://hospital.example/abdm"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-600">
                  {abdmVerifyMsg || abdmStatus?.hospitalConfig.lastSandboxVerifyMessage || 'Not yet verified against ABDM gateway.'}
                </span>
                {can('compliance_hardening.approve') && (
                  <Button
                    size="sm"
                    isLoading={abdmSaving}
                    onClick={async () => {
                      setAbdmSaving(true);
                      try {
                        await abdmClient.saveConfig({
                          hospitalId: session.hospitalId,
                          hipId,
                          hipName,
                          facilityId,
                          environment: abdmEnv,
                          callbackBaseUrl,
                        });
                        pushToast({
                          variant: 'success',
                          title: 'HIP Metadata Saved',
                          message: 'Re-verify sandbox connectivity after configuration updates.',
                        });
                        await loadAbdmStatus();
                      } catch (err) {
                        pushToast({
                          variant: 'error',
                          title: 'Save Failed',
                          message: err instanceof Error ? err.message : '',
                        });
                      } finally {
                        setAbdmSaving(false);
                      }
                    }}
                  >
                    Save HIP Metadata
                  </Button>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-600">Patients with ABHA Fields</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
                {data.abdm.abhaLinkedCount} / {data.abdm.totalPatients}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">14-digit ABHA &amp; @abdm/@sbx address fields</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-600">ABDM Care Contexts</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
                {data.abdm.careContexts.length}
              </div>
              <div className="mt-1 text-[11px] text-amber-700 font-semibold">NOT CONNECTED · UNVERIFIED HIP</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-600">Consent Artefacts</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
                {data.abdm.consentArtefacts.length}
              </div>
              <div className="mt-1 text-[11px] text-amber-700 font-semibold">NOT CONNECTED · UNVERIFIED HIE-CM</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Care Context Linking */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#020B2D]">
                  Care-Context Registry (HIP Draft)
                </h2>
                <StatusChip tone="amber" label="UNVERIFIED" />
              </div>

              {can('compliance_hardening.create') && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <Select
                    label="Patient"
                    value={ccPatientId || (data.patients[0]?.id ?? '')}
                    onChange={(e) => setCcPatientId(e.target.value)}
                    options={data.patients.map((p) => ({
                      value: p.id,
                      label: `${p.fullName} (${p.uhid})`,
                    }))}
                  />
                  <Input
                    label="ABHA Number (optional)"
                    value={ccAbhaNum}
                    onChange={(e) => setCcAbhaNum(e.target.value)}
                    placeholder="91-XXXX-XXXX-XXXX"
                  />
                  <Input
                    label="ABHA Address (optional)"
                    value={ccAbhaAddr}
                    onChange={(e) => setCcAbhaAddr(e.target.value)}
                    placeholder="name@abdm"
                  />
                  <Input
                    label="Care-Context Title"
                    value={ccTitle}
                    onChange={(e) => setCcTitle(e.target.value)}
                    placeholder="e.g. Cardiology OPD Visit 2026-04"
                  />
                  <div className="sm:col-span-2 flex justify-end">
                    <Button
                      size="sm"
                      onClick={() => {
                        try {
                          const pid = ccPatientId || data.patients[0]?.id;
                          if (!pid) return;
                          api.compliance.linkAbdmCareContext(session, {
                            patientId: pid,
                            abhaNumber: ccAbhaNum || undefined,
                            abhaAddress: ccAbhaAddr || undefined,
                            displayTitle: ccTitle,
                          });
                          setCcTitle('');
                          setTick((x) => x + 1);
                          pushToast({ variant: 'success', title: 'Care-Context Draft Created' });
                        } catch (err) {
                          pushToast({
                            variant: 'error',
                            title: 'Care-Context Error',
                            message: err instanceof Error ? err.message : '',
                          });
                        }
                      }}
                    >
                      Add Care Context
                    </Button>
                  </div>
                </div>
              )}

              <VirtualizedList
                items={data.abdm.careContexts}
                itemHeight={76}
                containerHeight={280}
                keyExtractor={(c) => c.id}
                emptyMessage="No ABDM care-contexts recorded."
                renderItem={(c) => (
                  <div className="p-3 border-b border-slate-100 flex items-start justify-between gap-2 text-xs">
                    <div>
                      <div className="font-semibold text-[#020B2D]">{c.displayTitle}</div>
                      <div className="font-mono text-[11px] text-slate-600">
                        {c.careContextReference} · {c.patientName} ({c.patientUhid})
                      </div>
                      <div className="text-[11px] text-amber-800">{c.hipEndpointMarker}</div>
                    </div>
                    <StatusChip tone="amber" label={c.linkedStatus} />
                  </div>
                )}
              />
            </div>

            {/* Consent Artefacts */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#020B2D]">
                  ABDM Consent Artefacts (HIE-CM Placeholder)
                </h2>
                <StatusChip tone="amber" label="UNVERIFIED" />
              </div>

              {can('compliance_hardening.create') && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <Select
                    label="Patient"
                    value={artPatientId || (data.patients[0]?.id ?? '')}
                    onChange={(e) => setArtPatientId(e.target.value)}
                    options={data.patients.map((p) => ({
                      value: p.id,
                      label: `${p.fullName}`,
                    }))}
                  />
                  <Input
                    label="ABHA Handle"
                    value={artHandle}
                    onChange={(e) => setArtHandle(e.target.value)}
                    placeholder="patient@sbx"
                  />
                  <Select
                    label="Purpose"
                    value={artPurpose}
                    onChange={(e) => setArtPurpose(e.target.value as AbdmConsentArtefact['purposeCode'])}
                    options={[
                      { value: 'CAREMGT', label: 'CAREMGT — Care Mgmt' },
                      { value: 'HPAYMT', label: 'HPAYMT — Insurance' },
                      { value: 'BTG', label: 'BTG — Break Glass' },
                    ]}
                  />
                  <div className="sm:col-span-3 flex justify-end">
                    <Button
                      size="sm"
                      onClick={() => {
                        try {
                          const pid = artPatientId || data.patients[0]?.id;
                          if (!pid) return;
                          api.compliance.recordConsentArtefact(session, {
                            patientId: pid,
                            hiecmHandle: artHandle || 'patient@sbx',
                            purposeCode: artPurpose,
                            hiTypes: ['OPConsultation', 'Prescription', 'DiagnosticReport'],
                            dateRangeFrom: '2026-01-01',
                            dateRangeTo: '2026-12-31',
                          });
                          setArtHandle('');
                          setTick((x) => x + 1);
                          pushToast({ variant: 'success', title: 'Consent Artefact Recorded' });
                        } catch (err) {
                          pushToast({
                            variant: 'error',
                            title: 'Error',
                            message: err instanceof Error ? err.message : '',
                          });
                        }
                      }}
                    >
                      Record Artefact
                    </Button>
                  </div>
                </div>
              )}

              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {data.abdm.consentArtefacts.map((art) => (
                  <div key={art.id} className="py-3 flex items-start justify-between gap-2 text-xs">
                    <div>
                      <div className="font-mono font-semibold text-[#020B2D]">
                        {art.artefactId} · {art.purposeCode}
                      </div>
                      <div className="text-slate-700">
                        {art.patientName} · {art.hiecmHandle}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        HI Types: {art.hiTypes.join(', ')}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <StatusChip
                        tone={art.status === 'granted' ? 'green' : art.status === 'revoked' ? 'red' : 'amber'}
                        label={art.status}
                      />
                      {art.status === 'granted' && can('compliance_hardening.update') && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            api.compliance.revokeAbdmConsentArtefact(session, art.id);
                            setTick((x) => x + 1);
                          }}
                        >
                          Revoke
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* FHIR R4 Bundle Export & Structural Validation */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">
                  FHIR R4 JSON Patient Bundle Export &amp; Structural Validation
                </h2>
                <p className="text-xs text-slate-600">
                  Generates an R4 Bundle containing Patient, AllergyIntolerance, Condition, Encounter, MedicationRequest, DiagnosticReport, and Observation resources.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Select patient for FHIR R4 export"
                  value={fhirPatientId || (data.patients[0]?.id ?? '')}
                  onChange={(e) => setFhirPatientId(e.target.value)}
                  className="hms-focus h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs text-[#020B2D]"
                >
                  {data.patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName} ({p.uhid})
                    </option>
                  ))}
                </select>
                <Button
                  leftIcon={<FileJson className="h-4 w-4" />}
                  onClick={async () => {
                    try {
                      const pid = fhirPatientId || data.patients[0]?.id;
                      if (!pid) return;
                      const out = api.compliance.exportPatientFhirR4Bundle(session, pid);
                      let serverValidated = false;
                      let finalValidation = out.validation;
                      try {
                        const srv = await abdmClient.validateFhirBundle(session.hospitalId, out.bundle);
                        finalValidation = srv.validation;
                        serverValidated = true;
                      } catch {
                        // Fall back to local structural check cleanly
                      }
                      setFhirPreview({ bundle: out.bundle, validation: finalValidation, serverValidated });
                      pushToast({
                        variant: finalValidation.valid ? 'success' : 'error',
                        title: finalValidation.valid
                          ? `FHIR R4 Bundle Validated (${out.bundle.total} resources · ${serverValidated ? 'Server + Local' : 'Local Only'})`
                          : 'FHIR Validation Errors Found',
                      });
                    } catch (err) {
                      pushToast({
                        variant: 'error',
                        title: 'Export Failed',
                        message: err instanceof Error ? err.message : '',
                      });
                    }
                  }}
                >
                  Generate &amp; Validate FHIR R4
                </Button>
                {fhirPreview && (
                  <Button
                    variant="outline"
                    leftIcon={<Download className="h-4 w-4" />}
                    onClick={() =>
                      downloadJsonFile(`fhir-r4-bundle-${fhirPreview.bundle.id}.json`, fhirPreview.bundle)
                    }
                  >
                    Download JSON
                  </Button>
                )}
              </div>
            </div>

            {fhirPreview && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-5 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#020B2D]">
                      Validation Result {fhirPreview.serverValidated ? '(Server + Local R4)' : '(Local R4 Only)'}
                    </span>
                    <StatusChip
                      tone={fhirPreview.validation.valid ? 'green' : 'red'}
                      label={fhirPreview.validation.valid ? 'Structurally Valid R4' : 'Invalid'}
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {Object.entries(fhirPreview.validation.resourceCounts).map(([rt, cnt]) => (
                      <span key={rt} className="rounded bg-white border border-slate-200 px-2 py-0.5 font-mono text-[11px]">
                        {rt}: {cnt}
                      </span>
                    ))}
                  </div>
                  {fhirPreview.validation.warnings.map((w, idx) => (
                    <div key={idx} className="text-[11px] text-amber-800">{w}</div>
                  ))}
                  {fhirPreview.validation.errors.map((e, idx) => (
                    <div key={idx} className="text-[11px] text-red-700 font-semibold">{e}</div>
                  ))}
                </div>
                <pre className="lg:col-span-7 max-h-64 overflow-auto rounded-lg bg-[#020B2D] p-3 text-[11px] font-mono text-cyan-100">
                  {JSON.stringify(fhirPreview.bundle, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: DPDP TOOLING */}
      {tab === 'dpdp' && (
        <div className="space-y-6">
          {/* Standalone Purpose-Specific Multilingual Notices */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">
                  Standalone Purpose-Specific DPDP Consent Notices
                </h2>
                <p className="text-xs text-slate-600">
                  Itemised notices in English, Hindi, and Gujarati covering clinical care, diagnostics, billing/TPA, and children&apos;s guardian consent.
                </p>
              </div>
              <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
                {(['en', 'hi', 'gu'] as const).map((lng) => (
                  <button
                    key={lng}
                    type="button"
                    onClick={() => setNoticeLang(lng)}
                    className={`hms-focus px-3 py-1 rounded text-xs font-semibold cursor-pointer ${
                      noticeLang === lng ? 'bg-[#020B2D] text-white' : 'text-slate-700'
                    }`}
                  >
                    {lng === 'en' ? 'English' : lng === 'hi' ? 'हिन्दी' : 'ગુજરાતી'}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.dpdp.notices.map((notice) => (
                <div key={notice.id} className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-bold text-[#020B2D]">{notice.title[noticeLang]}</div>
                    <span className="font-mono text-[10px] rounded bg-white border border-slate-200 px-1.5 py-0.5">
                      {notice.version}
                    </span>
                  </div>
                  <p className="text-slate-700">{notice.purposeSummary[noticeLang]}</p>
                  <div className="text-[11px] text-slate-600">
                    <strong>Categories:</strong> {notice.dataCategories[noticeLang].join(' · ')}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    <strong>Retention:</strong> {notice.retentionSummary[noticeLang]}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    <strong>Rights:</strong> {notice.rightsSummary[noticeLang]}
                  </div>
                  <div className="text-[11px] text-amber-800 font-medium">
                    {notice.grievanceOfficerLine[noticeLang]}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Submit Data Principal Request + Guardian Verification */}
            <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-bold text-[#020B2D]">
                Data Principal Request (Access / Correction / Erasure)
              </h2>
              <Select
                label="Patient / Data Principal"
                value={reqPatientId || (data.patients[0]?.id ?? '')}
                onChange={(e) => setReqPatientId(e.target.value)}
                options={data.patients.map((p) => ({
                  value: p.id,
                  label: `${p.fullName} (${p.ageYears}y · ${p.uhid})`,
                }))}
              />
              <Select
                label="Request Type"
                value={reqType}
                onChange={(e) => setReqType(e.target.value as DpdpRequestType)}
                options={[
                  { value: 'access', label: 'Right to Access Data Summary' },
                  { value: 'correction', label: 'Right to Correction / Updating' },
                  { value: 'erasure', label: 'Right to Erasure (Checks Legal-Retention Exceptions)' },
                ]}
              />
              {reqType === 'correction' && (
                <div className="grid grid-cols-2 gap-2">
                  <Select
                    label="Field"
                    value={reqCorrField}
                    onChange={(e) =>
                      setReqCorrField(e.target.value as NonNullable<DpdpPrincipalRequest['correctionField']>)
                    }
                    options={[
                      { value: 'city', label: 'City' },
                      { value: 'mobile', label: 'Mobile' },
                      { value: 'addressLine1', label: 'Address Line 1' },
                      { value: 'emergencyContactName', label: 'Emergency Contact' },
                    ]}
                  />
                  <Input
                    label="New Value"
                    value={reqCorrValue}
                    onChange={(e) => setReqCorrValue(e.target.value)}
                  />
                </div>
              )}

              {selectedReqPatient && selectedReqPatient.ageYears < 18 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2 text-xs">
                  <div className="font-bold text-amber-950 flex items-center gap-1.5">
                    <UserCheck className="h-4 w-4" />
                    Minor (&lt;18y) Verifiable Guardian Consent Required
                  </div>
                  <Input
                    label="Parent / Guardian Name"
                    value={reqGuardianName || selectedReqPatient.guardianName || ''}
                    onChange={(e) => setReqGuardianName(e.target.value)}
                  />
                  <label className="flex items-center gap-2 text-xs text-amber-950 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={reqGuardianConfirmed}
                      onChange={(e) => setReqGuardianConfirmed(e.target.checked)}
                    />
                    <span>Guardian identity &amp; consent verified per hospital policy (UNVERIFIED demo check)</span>
                  </label>
                </div>
              )}

              {reqType === 'erasure' && previewHolds.length > 0 && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs space-y-1">
                  <div className="font-bold text-red-900">
                    Legal-Retention Exception Holds Detected ({previewHolds.length})
                  </div>
                  {previewHolds.map((h, i) => (
                    <div key={i} className="text-[11px] text-red-800">
                      • <strong>{h.category}</strong> (until {h.retainUntil}): {h.reason}
                    </div>
                  ))}
                </div>
              )}

              <Textarea
                label="Request Details"
                rows={2}
                value={reqDetails}
                onChange={(e) => setReqDetails(e.target.value)}
                placeholder="Describe principal access, correction, or erasure request..."
              />
              <Button
                className="w-full"
                onClick={() => {
                  try {
                    const pid = reqPatientId || data.patients[0]?.id;
                    if (!pid) return;
                    api.compliance.submitDpdpRequest(session, {
                      patientId: pid,
                      requestType: reqType,
                      details: reqDetails,
                      guardianName: reqGuardianName || selectedReqPatient?.guardianName,
                      guardianConfirmed: reqGuardianConfirmed,
                      correctionField: reqType === 'correction' ? reqCorrField : undefined,
                      correctionNewValue: reqType === 'correction' ? reqCorrValue : undefined,
                    });
                    setReqDetails('');
                    setReqCorrValue('');
                    setTick((x) => x + 1);
                    pushToast({ variant: 'success', title: 'DPDP Request Logged' });
                  } catch (err) {
                    pushToast({
                      variant: 'error',
                      title: 'Request Blocked',
                      message: err instanceof Error ? err.message : '',
                    });
                  }
                }}
              >
                Submit DPDP Request
              </Button>

              {/* Consent Withdrawal Quick Action */}
              <div className="pt-3 border-t border-slate-200 space-y-2">
                <div className="text-xs font-bold text-[#020B2D]">Withdraw Consent</div>
                <div className="grid grid-cols-2 gap-2">
                  <Select
                    label="Patient"
                    value={wdPatientId || (data.patients[0]?.id ?? '')}
                    onChange={(e) => setWdPatientId(e.target.value)}
                    options={data.patients.map((p) => ({ value: p.id, label: p.fullName }))}
                  />
                  <Select
                    label="Consent Type"
                    value={wdConsentType}
                    onChange={(e) => setWdConsentType(e.target.value as ConsentType)}
                    options={[
                      { value: 'data_sharing', label: 'Data Sharing' },
                      { value: 'communication', label: 'Communication' },
                      { value: 'treatment', label: 'Treatment' },
                    ]}
                  />
                </div>
                <Input
                  label="Withdrawal Reason"
                  value={wdReason}
                  onChange={(e) => setWdReason(e.target.value)}
                  placeholder="Patient withdrew consent via portal/desk"
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    try {
                      const pid = wdPatientId || data.patients[0]?.id;
                      if (!pid) return;
                      const out = api.compliance.withdrawDpdpConsent(session, {
                        patientId: pid,
                        consentType: wdConsentType,
                        reason: wdReason,
                      });
                      setWdReason('');
                      setTick((x) => x + 1);
                      pushToast({
                        variant: 'info',
                        title: `Consent Withdrawn (${out.revokedCount} active consent(s) revoked)`,
                      });
                    } catch (err) {
                      pushToast({
                        variant: 'error',
                        title: 'Withdrawal Failed',
                        message: err instanceof Error ? err.message : '',
                      });
                    }
                  }}
                >
                  Revoke Consent
                </Button>
              </div>
            </div>

            {/* Principal Requests Queue */}
            <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <h2 className="text-sm font-bold text-[#020B2D]">
                Data Principal Requests Queue ({data.dpdp.requests.length})
              </h2>
              <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
                {data.dpdp.requests.map((r) => (
                  <div key={r.id} className="py-3 flex flex-wrap items-start justify-between gap-3 text-xs">
                    <div className="space-y-1 max-w-xl">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-[#020B2D]">{r.requestNumber}</span>
                        <StatusChip tone="blue" label={r.requestType} />
                        <StatusChip
                          tone={
                            r.status === 'fulfilled'
                              ? 'green'
                              : r.status === 'blocked_legal_retention' || r.status === 'rejected'
                              ? 'red'
                              : 'amber'
                          }
                          label={r.status}
                        />
                        {r.isMinor && <StatusChip tone="amber" label="Minor / Guardian" />}
                      </div>
                      <div className="font-semibold text-[#020B2D]">
                        {r.patientName} ({r.patientUhid})
                        {r.guardianName ? ` · Guardian: ${r.guardianName}` : ''}
                      </div>
                      <div className="text-slate-600">{r.details}</div>
                      {r.retentionHolds.length > 0 && (
                        <div className="text-[11px] text-red-700 font-medium">
                          Legal-retention holds: {r.retentionHolds.map((h) => h.category).join(', ')}
                        </div>
                      )}
                      {r.resolutionNotes && (
                        <div className="text-[11px] text-slate-500">
                          Resolution: {r.resolutionNotes}
                        </div>
                      )}
                    </div>
                    {r.status === 'submitted' && can('compliance_hardening.approve') && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setProcessModalReq(r);
                          setProcessAction(
                            r.requestType === 'erasure' && r.retentionHolds.length > 0
                              ? 'block_legal_retention'
                              : 'fulfill'
                          );
                          setProcessNotes('');
                        }}
                      >
                        Process Request
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Retention Schedule + Breach Log */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#020B2D]">Retention Schedule Settings</h2>
                <StatusChip tone="amber" label="UNVERIFIED Rules" />
              </div>
              <div className="divide-y divide-slate-100">
                {data.dpdp.retentionRules.map((rule) => (
                  <div key={rule.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-semibold text-[#020B2D]">{rule.categoryLabel}</div>
                      <div className="text-[11px] text-slate-500">
                        {rule.minorRuleNote ?? rule.legalBasisNote}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono font-bold text-[#020B2D]">{rule.retentionYears}y</span>
                      {can('compliance_hardening.approve') && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            api.compliance.updateRetentionRule(session, rule.id, {
                              retentionYears: rule.retentionYears + 1,
                              blocksErasureWhileActive: rule.blocksErasureWhileActive,
                            });
                            setTick((x) => x + 1);
                          }}
                        >
                          +1y
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-[#020B2D]">
                  Breach Register &amp; Exportable Report
                </h2>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<Download className="h-3.5 w-3.5" />}
                    onClick={() => {
                      const rows = api.compliance.exportBreachReport(session);
                      downloadCsvFile('dpdp-breach-report.csv', rows, [
                        { header: 'Incident #', accessor: (r) => r.incidentNumber },
                        { header: 'Discovered (IST)', accessor: (r) => formatISTDateTime(r.discoveredAt) },
                        { header: 'Title', accessor: (r) => r.title },
                        { header: 'Severity', accessor: (r) => r.severity },
                        { header: 'Affected Patients', accessor: (r) => r.affectedPatientCount },
                        { header: 'Status', accessor: (r) => r.status },
                        { header: 'Containment', accessor: (r) => r.containmentActions },
                      ]);
                    }}
                  >
                    Export Breach CSV
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<FileJson className="h-3.5 w-3.5" />}
                    onClick={() => {
                      const rows = api.compliance.exportBreachReport(session);
                      downloadJsonFile('dpdp-breach-report.json', rows);
                    }}
                  >
                    Export Breach JSON
                  </Button>
                </div>
              </div>

              {can('compliance_hardening.create') && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <Input
                    label="Incident Title"
                    value={breachTitle}
                    onChange={(e) => setBreachTitle(e.target.value)}
                    placeholder="e.g. Misdirected WhatsApp/SMS template"
                  />
                  <Select
                    label="Category"
                    value={breachCategory}
                    onChange={(e) => setBreachCategory(e.target.value as DpdpBreachRecord['category'])}
                    options={[
                      { value: 'misdirected_print_or_message', label: 'Misdirected Print/Message' },
                      { value: 'unauthorized_access', label: 'Unauthorized Access' },
                      { value: 'device_loss', label: 'Device Loss' },
                      { value: 'configuration_exposure', label: 'Config Exposure' },
                      { value: 'other', label: 'Other' },
                    ]}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <Select
                      label="Severity"
                      value={breachSeverity}
                      onChange={(e) => setBreachSeverity(e.target.value as BreachSeverity)}
                      options={[
                        { value: 'low', label: 'Low' },
                        { value: 'medium', label: 'Medium' },
                        { value: 'high', label: 'High' },
                        { value: 'critical', label: 'Critical' },
                      ]}
                    />
                    <Input
                      label="Affected"
                      type="number"
                      value={breachAffected}
                      onChange={(e) => setBreachAffected(e.target.value)}
                    />
                  </div>
                  <Input
                    label="Root Cause"
                    value={breachRootCause}
                    onChange={(e) => setBreachRootCause(e.target.value)}
                  />
                  <Input
                    label="Containment Actions"
                    value={breachContainment}
                    onChange={(e) => setBreachContainment(e.target.value)}
                  />
                  <div className="flex items-end">
                    <Button
                      size="sm"
                      className="w-full"
                      onClick={() => {
                        try {
                          api.compliance.logBreachEvent(session, {
                            title: breachTitle,
                            category: breachCategory,
                            severity: breachSeverity,
                            affectedPatientCount: Number(breachAffected) || 1,
                            dataCategoriesExposed: ['Patient Demographics'],
                            rootCause: breachRootCause,
                            containmentActions: breachContainment,
                          });
                          setBreachTitle('');
                          setBreachRootCause('');
                          setBreachContainment('');
                          setTick((x) => x + 1);
                          pushToast({ variant: 'warning', title: 'Breach Incident Logged' });
                        } catch (err) {
                          pushToast({
                            variant: 'error',
                            title: 'Error',
                            message: err instanceof Error ? err.message : '',
                          });
                        }
                      }}
                    >
                      Log Breach
                    </Button>
                  </div>
                </div>
              )}

              <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                {data.dpdp.breachLogs.map((b) => (
                  <div key={b.id} className="py-2.5 flex items-start justify-between gap-2 text-xs">
                    <div>
                      <div className="font-semibold text-[#020B2D]">
                        <span className="font-mono">{b.incidentNumber}</span> · {b.title}
                      </div>
                      <div className="text-[11px] text-slate-600">
                        Affected: {b.affectedPatientCount} · {b.containmentActions}
                      </div>
                      <div className="text-[11px] text-amber-800">{b.dpbReportingDeadlineNote}</div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <StatusChip
                        tone={b.severity === 'critical' || b.severity === 'high' ? 'red' : 'amber'}
                        label={`${b.severity} · ${b.status}`}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: OFFLINE ENCRYPTED OPD & BILLING QUEUE */}
      {tab === 'offline' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-3">
              {simulateOffline ? (
                <CloudOff className="h-5 w-5 text-amber-600" />
              ) : (
                <Wifi className="h-5 w-5 text-emerald-600" />
              )}
              <div className="text-xs">
                <div className="font-bold text-[#020B2D]">
                  Connectivity Mode: {simulateOffline ? 'OFFLINE (Encrypted Local Queueing)' : 'ONLINE (Ready to Replay)'}
                </div>
                <div className="text-slate-600">
                  Payloads are encrypted with AES-GCM-256 before persistence and replayed idempotently with version conflict checks.
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant={simulateOffline ? 'primary' : 'outline'}
                size="sm"
                onClick={() => setSimulateOffline((v) => !v)}
              >
                {simulateOffline ? 'Go Online' : 'Simulate Offline'}
              </Button>
              <Button
                variant="primary"
                size="sm"
                isLoading={syncing}
                leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                onClick={handleReplay}
              >
                Replay Encrypted Queue ({queuedCount})
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-bold text-[#020B2D]">
                Queue Encrypted Offline OPD / Billing Action
              </h2>
              <Select
                label="Operation Type"
                value={offKind}
                onChange={(e) => setOffKind(e.target.value as typeof offKind)}
                options={[
                  { value: 'opd_checkin', label: 'OPD Arrival Check-In' },
                  { value: 'billing_payment', label: 'Billing Payment Receipt' },
                  { value: 'opd_appointment', label: 'OPD Appointment Booking' },
                ]}
              />
              <Input
                label="Idempotency Key (auto if blank)"
                value={offIdempotencyKey}
                onChange={(e) => setOffIdempotencyKey(e.target.value)}
                placeholder="e.g. OFF-DESK1-001"
              />

              {offKind === 'opd_checkin' && (
                <Select
                  label="Booked Appointment"
                  value={
                    offAppointmentId ||
                    (data.appointments.find((a) => a.status === 'booked')?.id ??
                      data.appointments[0]?.id ??
                      '')
                  }
                  onChange={(e) => setOffAppointmentId(e.target.value)}
                  options={data.appointments.map((a) => ({
                    value: a.id,
                    label: `${a.patientUhid} · ${a.slotTime} · ${a.status} (v${a.version})`,
                  }))}
                />
              )}

              {offKind === 'billing_payment' && (
                <>
                  <Select
                    label="Invoice"
                    value={
                      offBillId ||
                      (data.bills.find((b) => b.balanceDuePaise > 0)?.id ??
                        data.bills[0]?.id ??
                        '')
                    }
                    onChange={(e) => setOffBillId(e.target.value)}
                    options={data.bills.map((b) => ({
                      value: b.id,
                      label: `${b.billNumber} · Due ${formatINR(b.balanceDuePaise)} (v${b.version})`,
                    }))}
                  />
                  <Input
                    label="Payment Amount (INR ₹)"
                    type="number"
                    value={offPayAmountInr}
                    onChange={(e) => setOffPayAmountInr(e.target.value)}
                  />
                </>
              )}

              {offKind === 'opd_appointment' && (
                <>
                  <Select
                    label="Patient"
                    value={offPatientId || (data.patients[0]?.id ?? '')}
                    onChange={(e) => setOffPatientId(e.target.value)}
                    options={data.patients.map((p) => ({
                      value: p.id,
                      label: `${p.fullName} (${p.uhid})`,
                    }))}
                  />
                  <Select
                    label="Doctor"
                    value={offDoctorId || (data.schedules[0]?.doctorId ?? '')}
                    onChange={(e) => setOffDoctorId(e.target.value)}
                    options={data.schedules.map((s) => ({
                      value: s.doctorId,
                      label: s.doctorName,
                    }))}
                  />
                  <Input
                    label="Slot Time (HH:MM)"
                    value={offSlotTime}
                    onChange={(e) => setOffSlotTime(e.target.value)}
                  />
                </>
              )}

              <Button
                className="w-full"
                leftIcon={<Lock className="h-4 w-4" />}
                onClick={async () => {
                  try {
                    if (offKind === 'opd_checkin') {
                      const apt = data.appointments.find(
                        (a) =>
                          a.id ===
                          (offAppointmentId ||
                            data.appointments.find((x) => x.status === 'booked')?.id ||
                            data.appointments[0]?.id)
                      );
                      if (!apt) throw new Error('No OPD appointment selected.');
                      await api.compliance.enqueueOfflineAction(session, {
                        operationKind: 'opd_checkin',
                        idempotencyKey: offIdempotencyKey || undefined,
                        targetRecordId: apt.id,
                        expectedVersion: apt.version,
                        summaryLabel: `OPD Check-In ${apt.patientUhid} (${apt.slotTime})`,
                        payload: { appointmentId: apt.id, expectedVersion: apt.version },
                      });
                    } else if (offKind === 'billing_payment') {
                      const bill = data.bills.find(
                        (b) =>
                          b.id ===
                          (offBillId ||
                            data.bills.find((x) => x.balanceDuePaise > 0)?.id ||
                            data.bills[0]?.id)
                      );
                      if (!bill) throw new Error('No invoice selected.');
                      const amtPaise = Math.round((Number(offPayAmountInr) || 100) * 100);
                      await api.compliance.enqueueOfflineAction(session, {
                        operationKind: 'billing_payment',
                        idempotencyKey: offIdempotencyKey || undefined,
                        targetRecordId: bill.id,
                        expectedVersion: bill.version,
                        summaryLabel: `Cash Receipt ₹${offPayAmountInr} -> ${bill.billNumber}`,
                        payload: {
                          billId: bill.id,
                          expectedVersion: bill.version,
                          splits: [{ mode: 'cash', amountPaise: amtPaise }],
                          notes: 'Offline OPD counter payment',
                        },
                      });
                    } else {
                      const patId = offPatientId || data.patients[0]?.id;
                      const docId = offDoctorId || data.schedules[0]?.doctorId;
                      if (!patId || !docId) throw new Error('Select patient and doctor.');
                      const dateStr = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
                      await api.compliance.enqueueOfflineAction(session, {
                        operationKind: 'opd_appointment',
                        idempotencyKey: offIdempotencyKey || undefined,
                        summaryLabel: `OPD Booking ${dateStr} ${offSlotTime}`,
                        payload: {
                          patientId: patId,
                          doctorId: docId,
                          appointmentDate: dateStr,
                          slotTime: offSlotTime,
                          source: 'walk_in',
                          visitType: 'follow_up',
                        },
                      });
                    }
                    setOffIdempotencyKey('');
                    setTick((x) => x + 1);
                    pushToast({ variant: 'success', title: 'Encrypted Offline Action Queued' });
                  } catch (err) {
                    pushToast({
                      variant: 'error',
                      title: 'Queue Failed',
                      message: err instanceof Error ? err.message : '',
                    });
                  }
                }}
              >
                Encrypt &amp; Enqueue Locally
              </Button>
            </div>

            <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <h2 className="text-sm font-bold text-[#020B2D]">
                Encrypted Queue &amp; Conflict Resolution Screen
              </h2>
              <VirtualizedList
                items={data.offlineQueue}
                itemHeight={108}
                containerHeight={380}
                keyExtractor={(q) => q.id}
                emptyMessage="No offline actions queued yet."
                renderItem={(q) => (
                  <div className="p-3 border-b border-slate-100 flex flex-wrap items-start justify-between gap-3 text-xs">
                    <div className="space-y-1 max-w-md">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-[#020B2D]">{q.summaryLabel}</span>
                        <StatusChip
                          tone={
                            q.status === 'synced'
                              ? 'green'
                              : q.status === 'conflict'
                              ? 'red'
                              : q.status === 'discarded'
                              ? 'neutral'
                              : 'amber'
                          }
                          label={q.status}
                        />
                      </div>
                      <div className="font-mono text-[11px] text-slate-600">
                        Key: {q.idempotencyKey} · Cipher: {q.encryptedEnvelope.algorithm} (
                        {q.encryptedEnvelope.ciphertextBase64.slice(0, 18)}…)
                      </div>
                      {q.conflictReason && (
                        <div className="text-[11px] text-red-700 font-semibold">
                          Conflict: {q.conflictReason}
                        </div>
                      )}
                      {q.resultRef && (
                        <div className="text-[11px] text-emerald-700">Synced Ref: {q.resultRef}</div>
                      )}
                    </div>

                    {q.status === 'conflict' && (
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleResolveConflict(q, 'keep_server')}
                        >
                          Keep Server
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => handleResolveConflict(q, 'apply_local')}
                        >
                          Apply Local
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => handleResolveConflict(q, 'discard')}
                        >
                          Discard
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: TENANT EXPORT & SECURITY PASS */}
      {tab === 'export' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="text-sm font-bold text-[#020B2D]">
              Full Tenant Data Export (CSV &amp; JSON)
            </h2>
            <p className="text-xs text-slate-600">
              Exports all records belonging strictly to your active hospital tenant (zero cross-tenant leakage, password credentials stripped).
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                leftIcon={<FileJson className="h-4 w-4" />}
                onClick={() => {
                  try {
                    const { pkg } = api.compliance.exportFullTenantData(session);
                    downloadJsonFile(`taqvion-tenant-${pkg.tenantId}-export.json`, pkg);
                    pushToast({
                      variant: 'success',
                      title: 'Tenant JSON Export Ready',
                      message: `Exported ${Object.values(pkg.collectionCounts).reduce((a, b) => a + b, 0)} scoped records.`,
                    });
                  } catch (err) {
                    pushToast({
                      variant: 'error',
                      title: 'Export Blocked',
                      message: err instanceof Error ? err.message : '',
                    });
                  }
                }}
              >
                Export Full Tenant JSON
              </Button>
              <Button
                variant="outline"
                leftIcon={<Download className="h-4 w-4" />}
                onClick={() => {
                  try {
                    const { csvRows, pkg } = api.compliance.exportFullTenantData(session);
                    downloadCsvFile(`taqvion-tenant-${pkg.tenantId}-export.csv`, csvRows, [
                      { header: 'Dataset', accessor: (r) => r.dataset },
                      { header: 'Record ID', accessor: (r) => r.recordId },
                      { header: 'Primary Ref', accessor: (r) => r.primaryRef },
                      { header: 'Created At', accessor: (r) => r.createdAt },
                      { header: 'Summary', accessor: (r) => r.summary },
                    ]);
                    pushToast({
                      variant: 'success',
                      title: 'Tenant CSV Export Ready',
                      message: `${csvRows.length} rows exported.`,
                    });
                  } catch (err) {
                    pushToast({
                      variant: 'error',
                      title: 'Export Blocked',
                      message: err instanceof Error ? err.message : '',
                    });
                  }
                }}
              >
                Export Full Tenant CSV
              </Button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#020B2D]">
                Security Hardening &amp; PHI Log Scrubber Verification
              </h2>
              <ShieldCheck className="h-5 w-5 text-emerald-600" />
            </div>
            <ul className="space-y-1.5 text-xs text-slate-700">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                <span>CSP-friendly HTML meta policy, zero inline eval or dangerouslySetInnerHTML sinks</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                <span>15-minute idle session auto-lock &amp; zero hardcoded secrets in client bundle</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                <span>WCAG 2.1 AA skip-to-content link, landmark regions, table column scopes &amp; cyan focus rings</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                <span>Route code-splitting (React.lazy) &amp; virtualised high-volume lists</span>
              </li>
            </ul>
            <Button
              size="sm"
              variant="outline"
              leftIcon={<ShieldAlert className="h-3.5 w-3.5" />}
              onClick={() => {
                const samplePat = data.patients[0];
                if (!samplePat) return;
                const scrubbed = scrubForLog(
                  {
                    event: 'test_trace',
                    patientName: samplePat.fullName,
                    mobile: samplePat.mobile,
                    abhaNumber: samplePat.abhaNumber ?? '91-4421-8801-1000',
                    note: `Patient ${samplePat.fullName} called from ${samplePat.mobile} regarding ABHA 91-4421-8801-1000`,
                  },
                  [samplePat.fullName, samplePat.mobile]
                );
                setScrubberResult(JSON.stringify(scrubbed, null, 2));
              }}
            >
              Run Live PHI Log Scrubber Check
            </Button>
            {scrubberResult && (
              <pre className="rounded-lg bg-[#020B2D] p-3 text-[11px] font-mono text-cyan-100 overflow-x-auto">
                {scrubberResult}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* Modal: Process DPDP Request */}
      <Modal
        open={Boolean(processModalReq)}
        onClose={() => setProcessModalReq(null)}
        title={`Process DPDP Request ${processModalReq?.requestNumber ?? ''}`}
        subtitle={
          processModalReq
            ? `${processModalReq.patientName} (${processModalReq.requestType.toUpperCase()})`
            : undefined
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setProcessModalReq(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (!processModalReq) return;
                try {
                  const res = api.compliance.processDpdpRequest(session, processModalReq.id, {
                    action: processAction,
                    resolutionNotes: processNotes,
                  });
                  setProcessModalReq(null);
                  setTick((x) => x + 1);
                  pushToast({
                    variant: res.status === 'blocked_legal_retention' ? 'warning' : 'success',
                    title: `Request -> ${res.status}`,
                  });
                } catch (err) {
                  pushToast({
                    variant: 'error',
                    title: 'Action Failed',
                    message: err instanceof Error ? err.message : '',
                  });
                }
              }}
            >
              Confirm Decision
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            label="Decision"
            value={processAction}
            onChange={(e) => setProcessAction(e.target.value as typeof processAction)}
            options={[
              { value: 'fulfill', label: 'Fulfill Request (Auto-blocked if legal holds apply)' },
              { value: 'block_legal_retention', label: 'Block — Legal Retention Exception' },
              { value: 'reject', label: 'Reject Request' },
            ]}
          />
          <Textarea
            label="Resolution Notes (min 5 characters)"
            rows={3}
            value={processNotes}
            onChange={(e) => setProcessNotes(e.target.value)}
            placeholder="Document basis for fulfillment or statutory retention exception..."
          />
        </div>
      </Modal>
    </div>
  );
}
