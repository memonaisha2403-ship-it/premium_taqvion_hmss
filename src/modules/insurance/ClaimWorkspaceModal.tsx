import { useMemo, useState } from 'react';
import { AlertTriangle, Check, Plus, X } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { InsuranceClaim } from '../../types/insurance';
import { formatINR, rupeesToPaise } from '../../utils/format';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';

interface ClaimWorkspaceModalProps {
  open: boolean;
  claimId: string | null;
  onClose: () => void;
  onUpdated: () => void;
}

export function ClaimWorkspaceModal({
  open,
  claimId,
  onClose,
  onUpdated,
}: ClaimWorkspaceModalProps) {
  const { session, can } = useAuthStore();
  const [tick, setTick] = useState(0);

  // Enhancement inputs
  const [enhAmt, setEnhAmt] = useState('15000');
  const [enhNote, setEnhNote] = useState('');

  // Transition inputs
  const [approvedAmt, setApprovedAmt] = useState('');
  const [queryText, setQueryText] = useState('');
  const [rejCode, setRejCode] =
    useState<NonNullable<InsuranceClaim['rejectionReasonCode']>>('insufficient_documents');
  const [rejNote, setRejNote] = useState('');

  // Settlement inputs
  const [settledAmt, setSettledAmt] = useState('');
  const [disallowedAmt, setDisallowedAmt] = useState('0');
  const [tdsAmt, setTdsAmt] = useState('0');
  const [utr, setUtr] = useState('');

  const summary = useMemo(() => {
    if (!session || !open || !claimId) return null;
    try {
      return api.insurance.getClaimPackageSummary(session, claimId);
    } catch {
      return null;
    }
  }, [session, open, claimId, tick]);

  if (!session || !open || !summary) return null;

  const { claim, policy, linkedBill, isUnverifiedScheme } = summary;
  const bump = () => {
    setTick((x) => x + 1);
    onUpdated();
  };

  const handleToggleChecklist = (itemId: string, current: boolean) => {
    try {
      api.insurance.toggleChecklistItem(session, claim.id, itemId, !current);
      bump();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const handleRequestEnhancement = () => {
    try {
      api.insurance.requestEnhancement(session, claim.id, rupeesToPaise(Number(enhAmt) || 0), enhNote);
      toast.success('Enhancement request submitted.');
      setEnhNote('');
      bump();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const runTransition = (
    nextStatus: InsuranceClaim['status'],
    payload?: Parameters<typeof api.insurance.transitionClaim>[3]
  ) => {
    try {
      api.insurance.transitionClaim(session, claim.id, nextStatus, payload);
      toast.success(`Claim moved to ${nextStatus.replace(/_/g, ' ')}.`);
      bump();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Claim Workspace — ${claim.claimNumber}`}
      subtitle={`${claim.patientName} (${claim.patientUhid}) · ${claim.payerName}`}
      maxWidthClass="max-w-3xl"
      footer={
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-4 text-xs">
        {isUnverifiedScheme && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              <strong>UNVERIFIED SCHEME PLACEHOLDER:</strong> PM-JAY / State Health Scheme tariff and checklist rules are unverified demo placeholders. Verify official portal rules before live claims.
            </span>
          </div>
        )}

        {/* Header Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg bg-slate-50 border border-slate-200 p-3">
          <div>
            <div className="text-slate-500">Status</div>
            <div className="mt-1">
              <StatusChip
                tone={
                  claim.status === 'settled' || claim.status === 'claim_approved' || claim.status === 'pre_auth_approved'
                    ? 'green'
                    : claim.status === 'rejected' || claim.status === 'denied'
                    ? 'red'
                    : claim.status === 'query'
                    ? 'amber'
                    : 'blue'
                }
                label={claim.status.replace(/_/g, ' ')}
              />
            </div>
          </div>
          <div>
            <div className="text-slate-500">Policy / Balance</div>
            <div className="font-mono font-semibold text-[#020B2D]">{claim.policyNumber}</div>
            {policy && <div className="text-[11px] text-slate-600">Avail: {formatINR(policy.balanceAvailablePaise)}</div>}
          </div>
          <div>
            <div className="text-slate-500">Pre-Auth / Claimed</div>
            <div className="font-semibold tabular-nums">Pre-Auth: {formatINR(claim.preAuthApprovedPaise)}</div>
            <div className="tabular-nums text-slate-600">Est/Bill: {formatINR(linkedBill?.netPayablePaise ?? claim.estimatedAmountPaise)}</div>
          </div>
          <div>
            <div className="text-slate-500">Package Completeness</div>
            <div className="text-base font-bold tabular-nums text-[#020B2D]">{claim.completenessScore}%</div>
            <div className="mt-1 h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
              <div className="h-full bg-[#020B2D]" style={{ width: `${claim.completenessScore}%` }} />
            </div>
          </div>
        </div>

        {/* Claim-Relevant Documents Only Note */}
        <div className="rounded-lg border border-slate-200 p-3 space-y-1">
          <div className="font-bold text-[#020B2D]">Claim Clinical Summary &amp; Linked Bill</div>
          <p className="text-slate-600">{claim.clinicalSummaryForClaim}</p>
          {linkedBill ? (
            <div className="text-slate-700 pt-1">
              Linked Bill: <span className="font-mono font-semibold">{linkedBill.billNumber}</span> · Net{' '}
              <span className="tabular-nums font-semibold">{formatINR(linkedBill.netPayablePaise)}</span> · Balance{' '}
              <span className="tabular-nums font-semibold">{formatINR(linkedBill.balanceDuePaise)}</span>
              {claim.reconciledToBill && ' · Reconciled'}
            </div>
          ) : (
            <div className="text-slate-500 pt-1">No bill linked yet.</div>
          )}
        </div>

        {/* Per-Payer Checklist */}
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="font-bold text-[#020B2D]">
            Per-Payer Document Checklist (Min 70% completeness required to submit)
          </div>
          <div className="divide-y divide-slate-100">
            {claim.checklist.map((item) => (
              <label key={item.id} className="flex items-center justify-between py-2 cursor-pointer">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={item.uploaded}
                    disabled={!can('insurance.update')}
                    onChange={() => handleToggleChecklist(item.id, item.uploaded)}
                  />
                  <span className={item.uploaded ? 'text-[#020B2D] font-medium' : 'text-slate-600'}>
                    {item.label}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  {item.uploaded ? item.documentRef ?? 'Attached' : 'Pending'}
                </span>
              </label>
            ))}
          </div>
        </div>

        {/* Enhancements */}
        <div className="rounded-lg border border-slate-200 p-3 space-y-2.5">
          <div className="font-bold text-[#020B2D]">Enhancement Requests ({claim.enhancements.length})</div>
          {claim.enhancements.map((enh) => (
            <div key={enh.id} className="flex items-center justify-between gap-2 rounded border border-slate-100 bg-slate-50 p-2">
              <div>
                <div className="font-semibold text-[#020B2D] tabular-nums">
                  {formatINR(enh.requestedAmountPaise)} — {enh.clinicalJustification}
                </div>
                <div className="text-[11px] text-slate-500">Status: {enh.status}</div>
              </div>
              {enh.status === 'requested' && can('insurance.approve') && (
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    variant="primary"
                    leftIcon={<Check className="h-3.5 w-3.5" />}
                    onClick={() => {
                      api.insurance.decideEnhancement(session, claim.id, enh.id, true);
                      toast.success('Enhancement approved.');
                      bump();
                    }}
                  >
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    leftIcon={<X className="h-3.5 w-3.5" />}
                    onClick={() => {
                      api.insurance.decideEnhancement(session, claim.id, enh.id, false);
                      toast.info('Enhancement denied.');
                      bump();
                    }}
                  >
                    Deny
                  </Button>
                </div>
              )}
            </div>
          ))}
          {can('insurance.update') && claim.status !== 'settled' && claim.status !== 'rejected' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
              <Input label="Add Enhancement (₹)" type="number" value={enhAmt} onChange={(e) => setEnhAmt(e.target.value)} />
              <Input label="Clinical Justification" placeholder="e.g. Extended ICU stay" value={enhNote} onChange={(e) => setEnhNote(e.target.value)} />
              <div className="flex items-end">
                <Button size="sm" variant="outline" leftIcon={<Plus className="h-3.5 w-3.5" />} onClick={handleRequestEnhancement}>
                  Request Enhancement
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Lifecycle Transitions */}
        {can('insurance.update') && claim.status !== 'settled' && claim.status !== 'rejected' && claim.status !== 'denied' && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
            <div className="font-bold text-[#020B2D]">Claim Lifecycle Actions</div>

            {claim.status === 'pre_auth_requested' && (
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-44">
                  <Input
                    label="Approve Amount (₹)"
                    type="number"
                    placeholder={String(claim.estimatedAmountPaise / 100)}
                    value={approvedAmt}
                    onChange={(e) => setApprovedAmt(e.target.value)}
                  />
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    runTransition('pre_auth_approved', {
                      preAuthApprovedPaise: approvedAmt ? rupeesToPaise(Number(approvedAmt)) : claim.estimatedAmountPaise,
                    })
                  }
                >
                  Approve Pre-Auth
                </Button>
              </div>
            )}

            {claim.status === 'pre_auth_approved' && (
              <Button size="sm" variant="primary" onClick={() => runTransition('claim_prepared')}>
                Prepare Final Claim Package
              </Button>
            )}

            {(claim.status === 'claim_prepared' || claim.status === 'query') && (
              <Button size="sm" variant="primary" onClick={() => runTransition('submitted')}>
                Submit Claim to Insurer / TPA
              </Button>
            )}

            {claim.status === 'submitted' && (
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-44">
                  <Input
                    label="Approved Amount (₹)"
                    type="number"
                    placeholder={String(claim.claimedAmountPaise / 100)}
                    value={approvedAmt}
                    onChange={(e) => setApprovedAmt(e.target.value)}
                  />
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    runTransition('claim_approved', {
                      approvedAmountPaise: approvedAmt ? rupeesToPaise(Number(approvedAmt)) : claim.claimedAmountPaise,
                    })
                  }
                >
                  Mark Claim Approved
                </Button>
              </div>
            )}

            {claim.status === 'claim_approved' && can('insurance.approve') && (
              <div className="space-y-2 border-t border-slate-200 pt-2">
                <div className="font-semibold text-[#020B2D]">Settle &amp; Reconcile to Bill Receivable</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <Input
                    label="Settled (₹)"
                    type="number"
                    placeholder={String(claim.approvedAmountPaise / 100)}
                    value={settledAmt}
                    onChange={(e) => setSettledAmt(e.target.value)}
                  />
                  <Input label="Disallowed (₹)" type="number" value={disallowedAmt} onChange={(e) => setDisallowedAmt(e.target.value)} />
                  <Input label="TDS (₹)" type="number" value={tdsAmt} onChange={(e) => setTdsAmt(e.target.value)} />
                  <Input label="NEFT / UTR Ref" placeholder="NEFT..." value={utr} onChange={(e) => setUtr(e.target.value)} />
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    runTransition('settled', {
                      settledAmountPaise: settledAmt ? rupeesToPaise(Number(settledAmt)) : claim.approvedAmountPaise,
                      deductionDisallowedPaise: rupeesToPaise(Number(disallowedAmt) || 0),
                      tdsPaise: rupeesToPaise(Number(tdsAmt) || 0),
                      settlementUtr: utr,
                    })
                  }
                >
                  Confirm Settlement &amp; Reconcile
                </Button>
              </div>
            )}

            {/* Query / Reject helpers */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-slate-200 pt-2">
              {['pre_auth_requested', 'pre_auth_approved', 'claim_prepared', 'submitted'].includes(claim.status) && (
                <div className="flex items-end gap-2">
                  <Input label="TPA Query Remarks" placeholder="Missing indoor paper..." value={queryText} onChange={(e) => setQueryText(e.target.value)} />
                  <Button size="sm" variant="outline" onClick={() => runTransition('query', { queryNotes: queryText })}>
                    Log Query
                  </Button>
                </div>
              )}
              {(claim.status === 'submitted' || claim.status === 'query') && (
                <div className="flex items-end gap-2">
                  <Select
                    label="Rejection Reason"
                    value={rejCode}
                    onChange={(e) => setRejCode(e.target.value as NonNullable<InsuranceClaim['rejectionReasonCode']>)}
                    options={[
                      { value: 'insufficient_documents', label: 'Insufficient Documents' },
                      { value: 'non_payable_consumables', label: 'Non-Payable Consumables' },
                      { value: 'pre_existing_exclusion', label: 'Pre-Existing Exclusion' },
                      { value: 'excess_stay_unjustified', label: 'Excess Stay Unjustified' },
                      { value: 'tariff_mismatch', label: 'Tariff Mismatch' },
                      { value: 'late_submission', label: 'Late Submission' },
                    ]}
                  />
                  <Input label="Remarks" placeholder="Optional" value={rejNote} onChange={(e) => setRejNote(e.target.value)} />
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => runTransition('rejected', { rejectionReasonCode: rejCode, rejectionRemarks: rejNote })}
                  >
                    Reject
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
