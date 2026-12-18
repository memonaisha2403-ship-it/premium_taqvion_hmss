import { NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type {
  ClaimChecklistItem,
  ClaimStatus,
  InsuranceClaim,
  InsurancePolicy,
  PayerTpaMaster,
} from '../types/insurance';
import type { PaymentRecord } from '../types/billing';
import { allocateNumber, generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { CLAIM_TRANSITIONS, assertTransition } from '../utils/stateMachine';
import { nowISO } from '../utils/format';

function computeCompleteness(checklist: ClaimChecklistItem[]): number {
  const mandatory = checklist.filter((i) => i.mandatory);
  const pool = mandatory.length > 0 ? mandatory : checklist;
  if (pool.length === 0) return 100;
  const done = pool.filter((i) => i.uploaded).length;
  return Math.round((done / pool.length) * 100);
}

export const insuranceApi = {
  listPayers(session: SessionContext): PayerTpaMaster[] {
    const db = getDb();
    requirePermission(db, session, 'insurance.view', 'insurance');
    return filterTenantRecords(session, db.payers).sort((a, b) => a.name.localeCompare(b.name));
  },

  createPayer(
    session: SessionContext,
    input: {
      code: string;
      name: string;
      payerType: PayerTpaMaster['payerType'];
      irdaiRegNo?: string;
      contactEmail: string;
      tollFree: string;
      tatPreAuthHours: number;
      tatSettlementDays: number;
      requiredChecklistItems: string[];
    }
  ): PayerTpaMaster {
    const db = getDb();
    requirePermission(db, session, 'insurance.create', 'insurance');
    if (!input.name.trim() || !input.code.trim()) {
      throw new ValidationError('Payer code and name are required.');
    }
    const isUnverifiedScheme =
      input.payerType === 'pmjay_unverified' || input.payerType === 'state_scheme_unverified';
    const ts = nowISO();
    const payer: PayerTpaMaster = {
      id: generateId('pyr'),
      tenantId: session.tenantId,
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      payerType: input.payerType,
      isUnverifiedScheme,
      irdaiRegNo: input.irdaiRegNo?.trim() || undefined,
      contactEmail: input.contactEmail.trim(),
      tollFree: input.tollFree.trim(),
      tatPreAuthHours: input.tatPreAuthHours,
      tatSettlementDays: input.tatSettlementDays,
      requiredChecklistItems:
        input.requiredChecklistItems.length > 0
          ? input.requiredChecklistItems
          : ['Pre-Auth Form', 'Photo ID & Policy Copy', 'Indoor Case Paper', 'Final Bill & Breakup'],
      isActive: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.payers.unshift(payer);
    recordAudit(db, session, {
      action: 'create',
      resource: 'insurance',
      recordId: payer.id,
      summary: `Added payer ${payer.name} (${payer.payerType})`,
    });
    persistDb(db);
    return payer;
  },

  listPolicies(session: SessionContext, patientId?: string): InsurancePolicy[] {
    const db = getDb();
    requirePermission(db, session, 'insurance.view', 'insurance');
    return filterTenantRecords(session, db.insurancePolicies)
      .filter((p) => (patientId ? p.patientId === patientId : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  capturePolicy(
    session: SessionContext,
    input: {
      patientId: string;
      payerId: string;
      policyNumber: string;
      memberIdCard: string;
      sumInsuredPaise: number;
      balanceAvailablePaise?: number;
      validFrom: string;
      validTo: string;
    }
  ): InsurancePolicy {
    const db = getDb();
    requirePermission(db, session, 'insurance.create', 'insurance');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const payer = db.payers.find((p) => p.id === input.payerId && p.deletedAt === null);
    if (!payer) throw new NotFoundError('Payer / TPA not found.');
    assertTenantScope(db, session, payer.tenantId, 'insurance', payer.id);

    if (!input.policyNumber.trim() || !input.memberIdCard.trim()) {
      throw new ValidationError('Policy number and member ID card number are required.');
    }
    if (input.sumInsuredPaise <= 0) {
      throw new ValidationError('Sum insured must be positive.');
    }
    if (input.validFrom > input.validTo) {
      throw new ValidationError('Policy validFrom cannot be later than validTo.');
    }
    const avail = input.balanceAvailablePaise ?? input.sumInsuredPaise;
    if (avail < 0 || avail > input.sumInsuredPaise) {
      throw new ValidationError('Available balance must be between 0 and Sum Insured.');
    }

    const ts = nowISO();
    const policy: InsurancePolicy = {
      id: generateId('pol'),
      tenantId: session.tenantId,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      payerId: payer.id,
      payerName: payer.name,
      policyNumber: input.policyNumber.trim().toUpperCase(),
      memberIdCard: input.memberIdCard.trim().toUpperCase(),
      sumInsuredPaise: input.sumInsuredPaise,
      balanceAvailablePaise: avail,
      validFrom: input.validFrom,
      validTo: input.validTo,
      eligibilityStatus: 'pending',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    db.insurancePolicies.unshift(policy);
    recordAudit(db, session, {
      action: 'create',
      resource: 'insurance',
      recordId: policy.id,
      summary: `Captured policy ${policy.policyNumber} (${payer.name}) for ${patient.uhid}`,
    });
    persistDb(db);
    return policy;
  },

  verifyEligibility(
    session: SessionContext,
    policyId: string,
    eligible: boolean,
    remarks?: string
  ): InsurancePolicy {
    const db = getDb();
    requirePermission(db, session, 'insurance.update', 'insurance');
    const policy = db.insurancePolicies.find((p) => p.id === policyId && p.deletedAt === null);
    if (!policy) throw new NotFoundError('Insurance policy not found.');
    assertTenantScope(db, session, policy.tenantId, 'insurance', policyId);

    const ts = nowISO();
    policy.eligibilityStatus = eligible ? 'verified_eligible' : 'ineligible';
    policy.eligibilityCheckedAt = ts;
    policy.eligibilityRemarks = remarks?.trim() || (eligible ? 'Active cover verified' : 'Policy inactive or excluded');
    policy.updatedAt = ts;
    policy.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'insurance',
      recordId: policy.id,
      summary: `Policy ${policy.policyNumber} eligibility marked ${policy.eligibilityStatus}`,
      reason: policy.eligibilityRemarks,
    });
    persistDb(db);
    return policy;
  },

  listClaims(session: SessionContext, statusFilter?: ClaimStatus): InsuranceClaim[] {
    const db = getDb();
    requirePermission(db, session, 'insurance.view', 'insurance');
    return filterTenantRecords(session, db.insuranceClaims)
      .filter((c) => (statusFilter ? c.status === statusFilter : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  getClaimPackageSummary(session: SessionContext, claimId: string) {
    const db = getDb();
    requirePermission(db, session, 'insurance.view', 'insurance');
    const claim = db.insuranceClaims.find((c) => c.id === claimId && c.deletedAt === null);
    if (!claim) throw new NotFoundError('Claim not found.');
    assertTenantScope(db, session, claim.tenantId, 'insurance', claimId);

    const payer = db.payers.find((p) => p.id === claim.payerId);
    const policy = db.insurancePolicies.find((p) => p.id === claim.policyId);
    // Only return the claim-linked bill (never non-claim cash bills or raw EMR notes)
    const linkedBill = claim.billId
      ? db.billingDocuments.find((b) => b.id === claim.billId && b.deletedAt === null)
      : undefined;
    const pkg = claim.packageId
      ? db.packages.find((p) => p.id === claim.packageId && p.deletedAt === null)
      : undefined;

    return {
      claim,
      payer,
      policy,
      linkedBill,
      pkg,
      isUnverifiedScheme: Boolean(payer?.isUnverifiedScheme || pkg?.isUnverifiedPlaceholder),
    };
  },

  createPreAuth(
    session: SessionContext,
    input: {
      policyId: string;
      billId?: string;
      packageId?: string;
      clinicalSummaryForClaim: string;
      estimatedAmountPaise: number;
      preUploadedLabels?: string[];
    }
  ): InsuranceClaim {
    const db = getDb();
    requirePermission(db, session, 'insurance.create', 'insurance');
    const policy = db.insurancePolicies.find((p) => p.id === input.policyId && p.deletedAt === null);
    if (!policy) throw new NotFoundError('Policy not found.');
    assertTenantScope(db, session, policy.tenantId, 'insurance', policy.id);

    const payer = db.payers.find((p) => p.id === policy.payerId && p.deletedAt === null);
    if (!payer) throw new NotFoundError('Payer not found.');
    if (input.estimatedAmountPaise <= 0) {
      throw new ValidationError('Estimated pre-auth amount must be positive.');
    }
    if (!input.clinicalSummaryForClaim || input.clinicalSummaryForClaim.trim().length < 8) {
      throw new ValidationError('Clinical summary for claim (min 8 chars) is required.');
    }

    const bill = input.billId
      ? db.billingDocuments.find((b) => b.id === input.billId && b.tenantId === session.tenantId && b.deletedAt === null)
      : undefined;
    if (bill && bill.patientId !== policy.patientId) {
      throw new ValidationError('Selected bill belongs to a different patient.');
    }
    const pkg = input.packageId
      ? db.packages.find((p) => p.id === input.packageId && p.tenantId === session.tenantId && p.deletedAt === null)
      : undefined;

    const ts = nowISO();
    const claimNumber = allocateNumber(db, session.tenantId, session.branchId, 'claim', session.userId);
    const uploadedSet = new Set((input.preUploadedLabels ?? []).map((x) => x.toLowerCase()));

    const checklist: ClaimChecklistItem[] = payer.requiredChecklistItems.map((label, idx) => {
      const uploaded = uploadedSet.has(label.toLowerCase());
      return {
        id: `chk-${idx + 1}`,
        label,
        mandatory: true,
        uploaded,
        documentRef: uploaded ? `DOC-${claimNumber.slice(-5)}-${idx + 1}` : undefined,
        uploadedAt: uploaded ? ts : undefined,
      };
    });

    const claim: InsuranceClaim = {
      id: generateId('clm'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      claimNumber,
      patientId: policy.patientId,
      patientName: policy.patientName,
      patientUhid: policy.patientUhid,
      policyId: policy.id,
      payerId: payer.id,
      payerName: payer.name,
      policyNumber: policy.policyNumber,
      billId: bill?.id,
      billNumber: bill?.billNumber,
      packageId: pkg?.id,
      packageName: pkg?.name,
      clinicalSummaryForClaim: input.clinicalSummaryForClaim.trim(),
      estimatedAmountPaise: input.estimatedAmountPaise,
      preAuthApprovedPaise: 0,
      claimedAmountPaise: bill?.netPayablePaise ?? 0,
      approvedAmountPaise: 0,
      settledAmountPaise: 0,
      deductionDisallowedPaise: 0,
      tdsPaise: 0,
      status: 'pre_auth_requested',
      checklist,
      completenessScore: computeCompleteness(checklist),
      enhancements: [],
      preAuthRequestedAt: ts,
      reconciledToBill: false,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    if (bill) {
      bill.claimId = claim.id;
      if (bill.balanceDuePaise > 0) {
        bill.tpaReceivablePaise = bill.balanceDuePaise;
      }
      bill.updatedAt = ts;
    }

    db.insuranceClaims.unshift(claim);
    recordAudit(db, session, {
      action: 'create',
      resource: 'insurance',
      recordId: claim.id,
      summary: `Created Pre-Auth ${claimNumber} (${payer.name}) for ${policy.patientUhid}`,
    });
    persistDb(db);
    return claim;
  },

  toggleChecklistItem(
    session: SessionContext,
    claimId: string,
    itemId: string,
    uploaded: boolean,
    documentRef?: string
  ): InsuranceClaim {
    const db = getDb();
    requirePermission(db, session, 'insurance.update', 'insurance');
    const claim = db.insuranceClaims.find((c) => c.id === claimId && c.deletedAt === null);
    if (!claim) throw new NotFoundError('Claim not found.');
    assertTenantScope(db, session, claim.tenantId, 'insurance', claimId);

    const item = claim.checklist.find((i) => i.id === itemId);
    if (!item) throw new NotFoundError('Checklist item not found.');

    const ts = nowISO();
    item.uploaded = uploaded;
    item.documentRef = uploaded ? documentRef?.trim() || `ATT-${claim.claimNumber.slice(-5)}-${itemId}` : undefined;
    item.uploadedAt = uploaded ? ts : undefined;
    claim.completenessScore = computeCompleteness(claim.checklist);
    claim.updatedAt = ts;
    claim.updatedBy = session.userId;

    persistDb(db);
    return claim;
  },

  requestEnhancement(
    session: SessionContext,
    claimId: string,
    requestedAmountPaise: number,
    clinicalJustification: string
  ): InsuranceClaim {
    const db = getDb();
    requirePermission(db, session, 'insurance.update', 'insurance');
    const claim = db.insuranceClaims.find((c) => c.id === claimId && c.deletedAt === null);
    if (!claim) throw new NotFoundError('Claim not found.');
    assertTenantScope(db, session, claim.tenantId, 'insurance', claimId);

    if (requestedAmountPaise <= 0) throw new ValidationError('Enhancement amount must be positive.');
    if (!clinicalJustification || clinicalJustification.trim().length < 6) {
      throw new ValidationError('Clinical justification (min 6 chars) is required for enhancement.');
    }

    const ts = nowISO();
    claim.enhancements.push({
      id: generateId('enh'),
      requestedAt: ts,
      requestedAmountPaise,
      clinicalJustification: clinicalJustification.trim(),
      status: 'requested',
    });
    claim.updatedAt = ts;
    recordAudit(db, session, {
      action: 'update',
      resource: 'insurance',
      recordId: claim.id,
      summary: `Requested TPA enhancement of ₹${(requestedAmountPaise / 100).toFixed(2)} on ${claim.claimNumber}`,
      reason: clinicalJustification.trim(),
    });
    persistDb(db);
    return claim;
  },

  decideEnhancement(
    session: SessionContext,
    claimId: string,
    enhancementId: string,
    approve: boolean,
    approvedAmountPaise?: number
  ): InsuranceClaim {
    const db = getDb();
    requirePermission(db, session, 'insurance.approve', 'insurance');
    const claim = db.insuranceClaims.find((c) => c.id === claimId && c.deletedAt === null);
    if (!claim) throw new NotFoundError('Claim not found.');
    assertTenantScope(db, session, claim.tenantId, 'insurance', claimId);

    const enh = claim.enhancements.find((e) => e.id === enhancementId);
    if (!enh) throw new NotFoundError('Enhancement request not found.');
    if (enh.status !== 'requested') throw new ValidationError('Enhancement is already decided.');

    const amt = approve ? approvedAmountPaise ?? enh.requestedAmountPaise : 0;
    enh.status = approve ? 'approved' : 'denied';
    enh.approvedAmountPaise = amt;
    if (approve) {
      claim.preAuthApprovedPaise += amt;
    }
    claim.updatedAt = nowISO();
    persistDb(db);
    return claim;
  },

  transitionClaim(
    session: SessionContext,
    claimId: string,
    nextStatus: ClaimStatus,
    payload?: {
      preAuthApprovedPaise?: number;
      claimedAmountPaise?: number;
      approvedAmountPaise?: number;
      settledAmountPaise?: number;
      deductionDisallowedPaise?: number;
      tdsPaise?: number;
      settlementUtr?: string;
      queryNotes?: string;
      rejectionReasonCode?: InsuranceClaim['rejectionReasonCode'];
      rejectionRemarks?: string;
      billId?: string;
      overrideIncompleteChecklist?: boolean;
    }
  ): InsuranceClaim {
    const db = getDb();
    requirePermission(db, session, 'insurance.update', 'insurance');
    const claim = db.insuranceClaims.find((c) => c.id === claimId && c.deletedAt === null);
    if (!claim) throw new NotFoundError('Claim not found.');
    assertTenantScope(db, session, claim.tenantId, 'insurance', claimId);

    assertTransition('Insurance Claim', CLAIM_TRANSITIONS, claim.status, nextStatus);

    const ts = nowISO();

    if (payload?.billId && !claim.billId) {
      const bill = db.billingDocuments.find((b) => b.id === payload.billId && b.tenantId === session.tenantId);
      if (bill) {
        claim.billId = bill.id;
        claim.billNumber = bill.billNumber;
        bill.claimId = claim.id;
        bill.tpaReceivablePaise = bill.balanceDuePaise;
      }
    }

    if (nextStatus === 'pre_auth_approved') {
      claim.preAuthApprovedPaise = payload?.preAuthApprovedPaise ?? claim.estimatedAmountPaise;
      claim.preAuthApprovedAt = ts;
    } else if (nextStatus === 'query') {
      if (!payload?.queryNotes || payload.queryNotes.trim().length < 5) {
        throw new ValidationError('Query remarks (min 5 chars) are required.');
      }
      claim.queryNotes = payload.queryNotes.trim();
    } else if (nextStatus === 'submitted') {
      if (claim.completenessScore < 70 && !payload?.overrideIncompleteChecklist) {
        throw new ValidationError(
          `Claim package completeness is ${claim.completenessScore}% (minimum 70% required before submission).`
        );
      }
      const bill = claim.billId ? db.billingDocuments.find((b) => b.id === claim.billId) : undefined;
      claim.claimedAmountPaise =
        payload?.claimedAmountPaise ?? bill?.netPayablePaise ?? claim.preAuthApprovedPaise ?? claim.estimatedAmountPaise;
      claim.submittedAt = ts;
    } else if (nextStatus === 'claim_approved') {
      claim.approvedAmountPaise = payload?.approvedAmountPaise ?? claim.claimedAmountPaise;
    } else if (nextStatus === 'rejected' || nextStatus === 'denied') {
      if (nextStatus === 'rejected' && !payload?.rejectionReasonCode) {
        throw new ValidationError('Rejection reason code is mandatory for analytics.');
      }
      claim.rejectionReasonCode = payload?.rejectionReasonCode;
      claim.rejectionRemarks = payload?.rejectionRemarks?.trim() || 'Declined by payer';
    } else if (nextStatus === 'settled') {
      requirePermission(db, session, 'insurance.approve', 'insurance');
      const settled = payload?.settledAmountPaise ?? 0;
      const disallow = payload?.deductionDisallowedPaise ?? 0;
      const tds = payload?.tdsPaise ?? 0;
      if (settled <= 0) throw new ValidationError('Settled amount must be positive.');
      if (!payload?.settlementUtr || payload.settlementUtr.trim().length < 4) {
        throw new ValidationError('Bank settlement UTR / NEFT reference (min 4 chars) is required.');
      }
      claim.settledAmountPaise = settled;
      claim.deductionDisallowedPaise = disallow;
      claim.tdsPaise = tds;
      claim.settlementUtr = payload.settlementUtr.trim().toUpperCase();
      claim.settledAt = ts;

      // Reconcile against InsurancePolicy available balance
      const policy = db.insurancePolicies.find((p) => p.id === claim.policyId);
      if (policy) {
        policy.balanceAvailablePaise = Math.max(0, policy.balanceAvailablePaise - settled);
        policy.updatedAt = ts;
      }

      // Reconcile against linked BillingDocument receivable
      const bill = claim.billId ? db.billingDocuments.find((b) => b.id === claim.billId) : undefined;
      if (bill && bill.status !== 'cancelled_by_credit_note') {
        const totalCredited = Math.min(bill.balanceDuePaise, settled + tds);
        if (totalCredited > 0) {
          const receiptNumber = allocateNumber(db, session.tenantId, bill.branchId, 'receipt', session.userId);
          const rec: PaymentRecord = {
            id: generateId('pay'),
            tenantId: session.tenantId,
            hospitalId: bill.hospitalId,
            branchId: bill.branchId,
            receiptNumber,
            patientId: bill.patientId,
            patientName: bill.patientName,
            patientUhid: bill.patientUhid,
            billId: bill.id,
            billNumber: bill.billNumber,
            kind: 'bill_payment',
            splits: [
              {
                mode: 'cheque',
                amountPaise: totalCredited,
                referenceNumber: `TPA-UTR:${claim.settlementUtr}`,
              },
            ],
            totalAmountPaise: totalCredited,
            collectedBy: session.userId,
            collectedByName: session.userName,
            collectedAt: ts,
            notes: `TPA Settlement (${claim.claimNumber}) · Disallowed: ₹${(disallow / 100).toFixed(2)} · TDS: ₹${(tds / 100).toFixed(2)}`,
            createdAt: ts,
            createdBy: session.userId,
            updatedAt: ts,
            updatedBy: session.userId,
            version: 1,
            deletedAt: null,
          };
          db.paymentRecords.unshift(rec);
          bill.paidPaise += totalCredited;
          bill.balanceDuePaise = Math.max(0, bill.netPayablePaise - bill.paidPaise);
        }
        bill.tpaReceivablePaise = 0;
        bill.status = bill.balanceDuePaise === 0 ? 'paid' : 'partially_paid';
        bill.updatedAt = ts;
        claim.reconciledToBill = true;
      }
    }

    claim.status = nextStatus;
    claim.updatedAt = ts;
    claim.updatedBy = session.userId;
    claim.version += 1;

    recordAudit(db, session, {
      action: nextStatus === 'settled' ? 'approve' : 'update',
      resource: 'insurance',
      recordId: claim.id,
      summary: `Claim ${claim.claimNumber} transitioned to ${nextStatus}`,
      reason: claim.rejectionRemarks ?? claim.queryNotes ?? claim.settlementUtr,
    });
    persistDb(db);
    return claim;
  },

  getRejectionAnalytics(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'insurance.view', 'insurance');
    const claims = filterTenantRecords(session, db.insuranceClaims);

    const reasonCounts = new Map<string, { reason: string; count: number; amountPaise: number }>();
    const payerSummary = new Map<
      string,
      { payerName: string; totalClaims: number; settledCount: number; rejectedCount: number; settledPaise: number; disallowedPaise: number }
    >();

    for (const c of claims) {
      const pEntry = payerSummary.get(c.payerName) ?? {
        payerName: c.payerName,
        totalClaims: 0,
        settledCount: 0,
        rejectedCount: 0,
        settledPaise: 0,
        disallowedPaise: 0,
      };
      pEntry.totalClaims += 1;
      if (c.status === 'settled') {
        pEntry.settledCount += 1;
        pEntry.settledPaise += c.settledAmountPaise;
        pEntry.disallowedPaise += c.deductionDisallowedPaise;
      }
      if (c.status === 'rejected' || c.status === 'denied') {
        pEntry.rejectedCount += 1;
        const code = c.rejectionReasonCode ?? 'other_denial';
        const rEntry = reasonCounts.get(code) ?? { reason: code, count: 0, amountPaise: 0 };
        rEntry.count += 1;
        rEntry.amountPaise += c.claimedAmountPaise || c.estimatedAmountPaise;
        reasonCounts.set(code, rEntry);
      }
      payerSummary.set(c.payerName, pEntry);
    }

    return {
      totalClaims: claims.length,
      settledCount: claims.filter((c) => c.status === 'settled').length,
      rejectedOrDeniedCount: claims.filter((c) => c.status === 'rejected' || c.status === 'denied').length,
      totalSettledPaise: claims.reduce((s, c) => s + c.settledAmountPaise, 0),
      totalDisallowedPaise: claims.reduce((s, c) => s + c.deductionDisallowedPaise, 0),
      byReason: Array.from(reasonCounts.values()).sort((a, b) => b.count - a.count),
      byPayer: Array.from(payerSummary.values()).sort((a, b) => b.totalClaims - a.totalClaims),
    };
  },
};
