import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Plus, ShieldCheck } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { ClaimStatus, PayerTpaMaster } from '../../types/insurance';
import { formatINR, rupeesToPaise } from '../../utils/format';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { ClaimWorkspaceModal } from './ClaimWorkspaceModal';

type InsuranceTab = 'claims' | 'policies' | 'payers' | 'analytics';

export function InsuranceTpaPage() {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<InsuranceTab>('claims');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [activeClaimId, setActiveClaimId] = useState<string | null>(null);

  // New Pre-Auth modal
  const [showPreAuth, setShowPreAuth] = useState(false);
  const [paPolicyId, setPaPolicyId] = useState('');
  const [paBillId, setPaBillId] = useState('');
  const [paPackageId, setPaPackageId] = useState('');
  const [paEstAmt, setPaEstAmt] = useState('35000');
  const [paClinicalSummary, setPaClinicalSummary] = useState('');

  // Capture Policy modal
  const [showPolicyModal, setShowPolicyModal] = useState(false);
  const [polPatId, setPolPatId] = useState('');
  const [polPayerId, setPolPayerId] = useState('');
  const [polNumber, setPolNumber] = useState('');
  const [polMemberId, setPolMemberId] = useState('');
  const [polSumInsured, setPolSumInsured] = useState('500000');
  const [polValidFrom, setPolValidFrom] = useState('2026-01-01');
  const [polValidTo, setPolValidTo] = useState('2026-12-31');

  // New Payer modal
  const [showPayerModal, setShowPayerModal] = useState(false);
  const [pyrCode, setPyrCode] = useState('');
  const [pyrName, setPyrName] = useState('');
  const [pyrType, setPyrType] = useState<PayerTpaMaster['payerType']>('tpa');
  const [pyrEmail, setPyrEmail] = useState('');
  const [pyrPhone, setPyrPhone] = useState('');

  const data = useMemo(() => {
    if (!session) return null;
    const payers = api.insurance.listPayers(session);
    const policies = api.insurance.listPolicies(session);
    const claims = api.insurance.listClaims(session);
    const analytics = api.insurance.getRejectionAnalytics(session);
    const patients = api.patients.search(session, '');
    const bills = can('billing.view') ? api.billing.listBills(session) : [];
    const packages = can('billing.view') ? api.revenue.listPackages(session) : [];
    return { payers, policies, claims, analytics, patients, bills, packages };
  }, [session, can, tick]);

  if (!session || !data) return null;
  const refresh = () => setTick((t) => t + 1);

  const filteredClaims = data.claims.filter((c) =>
    statusFilter === 'all' ? true : c.status === statusFilter
  );

  const openPreAuthModal = () => {
    setPaPolicyId(data.policies[0]?.id || '');
    setPaBillId('');
    setPaPackageId('');
    setShowPreAuth(true);
  };

  const handleCreatePreAuth = () => {
    try {
      const claim = api.insurance.createPreAuth(session, {
        policyId: paPolicyId || data.policies[0]?.id || '',
        billId: paBillId || undefined,
        packageId: paPackageId || undefined,
        clinicalSummaryForClaim: paClinicalSummary,
        estimatedAmountPaise: rupeesToPaise(Number(paEstAmt) || 0),
      });
      toast.success(`Pre-Auth ${claim.claimNumber} created.`);
      setShowPreAuth(false);
      setPaClinicalSummary('');
      setActiveClaimId(claim.id);
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const handleCapturePolicy = () => {
    try {
      const pol = api.insurance.capturePolicy(session, {
        patientId: polPatId || data.patients[0]?.id || '',
        payerId: polPayerId || data.payers[0]?.id || '',
        policyNumber: polNumber,
        memberIdCard: polMemberId,
        sumInsuredPaise: rupeesToPaise(Number(polSumInsured) || 0),
        validFrom: polValidFrom,
        validTo: polValidTo,
      });
      toast.success(`Policy ${pol.policyNumber} saved.`);
      setShowPolicyModal(false);
      setPolNumber('');
      setPolMemberId('');
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const handleCreatePayer = () => {
    try {
      const pyr = api.insurance.createPayer(session, {
        code: pyrCode,
        name: pyrName,
        payerType: pyrType,
        contactEmail: pyrEmail || 'claims@payer.in',
        tollFree: pyrPhone || '1800-000-0000',
        tatPreAuthHours: 4,
        tatSettlementDays: 21,
        requiredChecklistItems: ['Pre-Auth Form', 'KYC & Policy Card', 'Clinical Summary', 'Itemised Final Bill'],
      });
      toast.success(`Payer ${pyr.name} added.`);
      setShowPayerModal(false);
      setPyrCode('');
      setPyrName('');
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const selectedPaPolicy = data.policies.find((p) => p.id === (paPolicyId || data.policies[0]?.id));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">TPA &amp; Insurance Desk</h1>
          <p className="text-xs text-slate-600">
            Claim-relevant workspace · Eligibility &amp; Pre-Auth · Document Checklist Completeness · Settlement Reconciliation
          </p>
        </div>
        {can('insurance.create') && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setShowPolicyModal(true)}>
              Capture Policy
            </Button>
            <Button variant="primary" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={openPreAuthModal}>
              New Pre-Auth Claim
            </Button>
          </div>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Total Claims</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-[#020B2D]">{data.claims.length}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Settled Claims</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-emerald-700">{data.analytics.settledCount}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Total Settled</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-emerald-700">
            {formatINR(data.analytics.totalSettledPaise)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Disallowed / Deductions</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-amber-700">
            {formatINR(data.analytics.totalDisallowedPaise)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Rejected / Denied</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-red-700">{data.analytics.rejectedOrDeniedCount}</div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
        {(
          [
            ['claims', 'Claims Pipeline'],
            ['policies', 'Policies & Eligibility'],
            ['payers', 'Payer / TPA Master'],
            ['analytics', 'Rejection & Settlement Analytics'],
          ] as [InsuranceTab, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`rounded-lg px-3 py-2 text-xs font-semibold cursor-pointer ${
              tab === k ? 'bg-[#020B2D] text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'claims' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200">
            <span className="text-sm font-bold text-[#020B2D]">Claims ({filteredClaims.length})</span>
            <select
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All Statuses</option>
              {(
                [
                  'pre_auth_requested',
                  'pre_auth_approved',
                  'query',
                  'claim_prepared',
                  'submitted',
                  'claim_approved',
                  'settled',
                  'rejected',
                  'denied',
                ] as ClaimStatus[]
              ).map((st) => (
                <option key={st} value={st}>
                  {st.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2.5">Claim #</th>
                  <th className="px-4 py-2.5">Patient</th>
                  <th className="px-4 py-2.5">Payer / Policy</th>
                  <th className="px-4 py-2.5 text-right">Est / Approved</th>
                  <th className="px-4 py-2.5">Completeness</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredClaims.map((c) => {
                  const isUnverified = c.payerName.includes('UNVERIFIED') || c.packageName?.includes('Placeholder');
                  return (
                    <tr key={c.id}>
                      <td className="px-4 py-2.5">
                        <div className="font-mono font-semibold text-[#020B2D]">{c.claimNumber}</div>
                        {c.billNumber && <div className="text-[11px] text-slate-500">Bill: {c.billNumber}</div>}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-[#020B2D]">{c.patientName}</div>
                        <div className="font-mono text-[11px] text-slate-500">{c.patientUhid}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-[#020B2D]">{c.payerName}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {c.policyNumber} {isUnverified && '· UNVERIFIED'}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        <div className="font-semibold text-[#020B2D]">{formatINR(c.estimatedAmountPaise)}</div>
                        {c.preAuthApprovedPaise > 0 && (
                          <div className="text-[11px] text-emerald-700">Auth: {formatINR(c.preAuthApprovedPaise)}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-16 rounded-full bg-slate-200 overflow-hidden">
                            <div className="h-full bg-[#020B2D]" style={{ width: `${c.completenessScore}%` }} />
                          </div>
                          <span className="font-mono font-semibold tabular-nums">{c.completenessScore}%</span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusChip
                          tone={
                            c.status === 'settled' || c.status === 'claim_approved' || c.status === 'pre_auth_approved'
                              ? 'green'
                              : c.status === 'rejected' || c.status === 'denied'
                              ? 'red'
                              : c.status === 'query'
                              ? 'amber'
                              : 'blue'
                          }
                          label={c.status.replace(/_/g, ' ')}
                        />
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Button size="sm" variant="outline" onClick={() => setActiveClaimId(c.id)}>
                          Manage Claim
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'policies' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 text-sm font-bold text-[#020B2D]">
            Captured Insurance Policies ({data.policies.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2.5">Patient</th>
                  <th className="px-4 py-2.5">Payer &amp; Policy #</th>
                  <th className="px-4 py-2.5 text-right">Sum Insured</th>
                  <th className="px-4 py-2.5 text-right">Avail Balance</th>
                  <th className="px-4 py-2.5">Eligibility</th>
                  <th className="px-4 py-2.5 text-right">Verify</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.policies.map((pol) => (
                  <tr key={pol.id}>
                    <td className="px-4 py-2.5 font-semibold text-[#020B2D]">
                      {pol.patientName} <span className="font-mono font-normal text-slate-500">· {pol.patientUhid}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <div>{pol.payerName}</div>
                      <div className="font-mono text-[11px] text-slate-500">{pol.policyNumber} · {pol.validFrom} to {pol.validTo}</div>
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(pol.sumInsuredPaise)}</td>
                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{formatINR(pol.balanceAvailablePaise)}</td>
                    <td className="px-4 py-2.5">
                      <StatusChip
                        tone={pol.eligibilityStatus === 'verified_eligible' ? 'green' : pol.eligibilityStatus === 'ineligible' ? 'red' : 'amber'}
                        label={pol.eligibilityStatus.replace('_', ' ')}
                      />
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {can('insurance.update') && (
                        <div className="inline-flex gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                            onClick={() => {
                              api.insurance.verifyEligibility(session, pol.id, true);
                              toast.success('Policy verified eligible.');
                              refresh();
                            }}
                          >
                            Eligible
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => {
                              api.insurance.verifyEligibility(session, pol.id, false, 'Coverage expired or excluded');
                              toast.info('Policy marked ineligible.');
                              refresh();
                            }}
                          >
                            Ineligible
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'payers' && (
        <div className="space-y-4">
          {can('insurance.create') && (
            <div className="flex justify-end">
              <Button size="sm" variant="primary" leftIcon={<Plus className="h-3.5 w-3.5" />} onClick={() => setShowPayerModal(true)}>
                Add Payer / TPA
              </Button>
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {data.payers.map((p) => (
              <div key={p.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-mono text-[11px] text-slate-500">{p.code} · TAT {p.tatPreAuthHours}h pre-auth / {p.tatSettlementDays}d</div>
                    <div className="text-sm font-bold text-[#020B2D]">{p.name}</div>
                  </div>
                  <StatusChip tone={p.isUnverifiedScheme ? 'amber' : 'blue'} label={p.isUnverifiedScheme ? 'UNVERIFIED' : p.payerType.toUpperCase()} />
                </div>
                {p.isUnverifiedScheme && (
                  <div className="flex items-center gap-1.5 rounded bg-amber-50 border border-amber-200 p-2 text-[11px] text-amber-900">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                    <span>UNVERIFIED CONFIGURABLE PLACEHOLDER — Do not represent as government-certified.</span>
                  </div>
                )}
                <div className="text-slate-600">
                  Required Checklist ({p.requiredChecklistItems.length}): {p.requiredChecklistItems.join(' · ')}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'analytics' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#020B2D]">Rejection &amp; Denial Reasons</h3>
              <ShieldCheck className="h-4 w-4 text-slate-400" />
            </div>
            {data.analytics.byReason.length === 0 ? (
              <p className="text-slate-500">No rejected claims recorded.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {data.analytics.byReason.map((r) => (
                  <div key={r.reason} className="py-2.5 flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-[#020B2D]">{r.reason.replace(/_/g, ' ').toUpperCase()}</div>
                      <div className="text-slate-500">{r.count} claim(s)</div>
                    </div>
                    <div className="font-mono font-bold tabular-nums text-red-700">{formatINR(r.amountPaise)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-[#020B2D]">Payer-Wise Settlement &amp; Disallowance</h3>
            <div className="divide-y divide-slate-100">
              {data.analytics.byPayer.map((p) => (
                <div key={p.payerName} className="py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[#020B2D]">{p.payerName}</div>
                    <div className="text-slate-500">
                      {p.totalClaims} claims · {p.settledCount} settled · {p.rejectedCount} rejected
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="font-mono font-bold text-emerald-700">{formatINR(p.settledPaise)}</div>
                    <div className="text-[11px] text-amber-700">Disallowed: {formatINR(p.disallowedPaise)}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Claim Detail Workspace Modal */}
      <ClaimWorkspaceModal
        open={Boolean(activeClaimId)}
        claimId={activeClaimId}
        onClose={() => setActiveClaimId(null)}
        onUpdated={refresh}
      />

      {/* New Pre-Auth Modal */}
      <Modal
        open={showPreAuth}
        onClose={() => setShowPreAuth(false)}
        title="Initiate Pre-Authorisation Request"
        footer={
          <>
            <Button variant="outline" onClick={() => setShowPreAuth(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleCreatePreAuth}>Create Pre-Auth Claim</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            label="Patient Policy"
            value={paPolicyId || data.policies[0]?.id || ''}
            onChange={(e) => setPaPolicyId(e.target.value)}
            options={data.policies.map((p) => ({
              value: p.id,
              label: `${p.patientName} · ${p.payerName} (${p.policyNumber})`,
            }))}
          />
          <Select
            label="Link Existing Bill (Optional)"
            value={paBillId}
            onChange={(e) => setPaBillId(e.target.value)}
            options={[
              { value: '', label: 'None — Pre-Auth prior to billing' },
              ...data.bills
                .filter((b) => !selectedPaPolicy || b.patientId === selectedPaPolicy.patientId)
                .map((b) => ({ value: b.id, label: `${b.billNumber} (${formatINR(b.netPayablePaise)})` })),
            ]}
          />
          <Select
            label="Package (Optional)"
            value={paPackageId}
            onChange={(e) => setPaPackageId(e.target.value)}
            options={[
              { value: '', label: 'None — Standard tariff' },
              ...data.packages.map((p) => ({
                value: p.id,
                label: `${p.name}${p.isUnverifiedPlaceholder ? ' [UNVERIFIED]' : ''}`,
              })),
            ]}
          />
          <Input label="Estimated Pre-Auth Amount (₹)" type="number" value={paEstAmt} onChange={(e) => setPaEstAmt(e.target.value)} />
          <Input label="Clinical Summary for Claim" placeholder="Diagnosis, planned procedure, ICU indication" value={paClinicalSummary} onChange={(e) => setPaClinicalSummary(e.target.value)} />
        </div>
      </Modal>

      {/* Capture Policy Modal */}
      <Modal
        open={showPolicyModal}
        onClose={() => setShowPolicyModal(false)}
        title="Capture Patient Insurance Policy"
        footer={
          <>
            <Button variant="outline" onClick={() => setShowPolicyModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleCapturePolicy}>Save Policy</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            label="Patient"
            value={polPatId || data.patients[0]?.id || ''}
            onChange={(e) => setPolPatId(e.target.value)}
            options={data.patients.map((p) => ({ value: p.id, label: `${p.fullName} (${p.uhid})` }))}
          />
          <Select
            label="Payer / TPA"
            value={polPayerId || data.payers[0]?.id || ''}
            onChange={(e) => setPolPayerId(e.target.value)}
            options={data.payers.map((p) => ({ value: p.id, label: p.name }))}
          />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Policy Number" placeholder="SH-2026-001" value={polNumber} onChange={(e) => setPolNumber(e.target.value)} />
            <Input label="Member / TPA Card ID" placeholder="MEM-9920" value={polMemberId} onChange={(e) => setPolMemberId(e.target.value)} />
            <Input label="Sum Insured (₹)" type="number" value={polSumInsured} onChange={(e) => setPolSumInsured(e.target.value)} />
            <Input label="Valid From" type="date" value={polValidFrom} onChange={(e) => setPolValidFrom(e.target.value)} />
            <Input label="Valid To" type="date" value={polValidTo} onChange={(e) => setPolValidTo(e.target.value)} />
          </div>
        </div>
      </Modal>

      {/* New Payer Modal */}
      <Modal
        open={showPayerModal}
        onClose={() => setShowPayerModal(false)}
        title="Add Payer / TPA Master"
        footer={
          <>
            <Button variant="outline" onClick={() => setShowPayerModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleCreatePayer}>Save Payer</Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Payer Code" placeholder="ICICI-LOMB" value={pyrCode} onChange={(e) => setPyrCode(e.target.value)} />
            <Select
              label="Payer Type"
              value={pyrType}
              onChange={(e) => setPyrType(e.target.value as PayerTpaMaster['payerType'])}
              options={[
                { value: 'tpa', label: 'TPA' },
                { value: 'insurer', label: 'Health Insurer' },
                { value: 'corporate', label: 'Corporate Tie-up' },
                { value: 'pmjay_unverified', label: 'PM-JAY (UNVERIFIED Placeholder)' },
                { value: 'state_scheme_unverified', label: 'State Scheme (UNVERIFIED)' },
              ]}
            />
          </div>
          <Input label="Payer Name" placeholder="ICICI Lombard Health" value={pyrName} onChange={(e) => setPyrName(e.target.value)} />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Contact Email" placeholder="claims@icicilombard.com" value={pyrEmail} onChange={(e) => setPyrEmail(e.target.value)} />
            <Input label="Toll-Free Helpline" placeholder="1800-2666" value={pyrPhone} onChange={(e) => setPyrPhone(e.target.value)} />
          </div>
        </div>
      </Modal>
    </div>
  );
}
