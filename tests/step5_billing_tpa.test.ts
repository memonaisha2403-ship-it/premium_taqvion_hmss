import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  clearDbCache,
  createMemoryStorageAdapter,
  resetDbToSeed,
  setStorageAdapter,
} from '../src/api';
import { ForbiddenError, StateTransitionError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

test('Step 5.1: Charge engine is idempotent per sourceRef and manual charges require a reason', () => {
  setupFreshDb();
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');

  const first = api.billing.postCharge(billing, {
    patientId: 'pat-arogya-1',
    sourceRef: 'opd_consult:test:evt-101',
    serviceName: 'OPD Follow-up Consult',
    quantity: 1,
    unitPricePaise: 40000,
    gstPercent: 0,
    description: 'OPD consult event',
  });
  const duplicate = api.billing.postCharge(billing, {
    patientId: 'pat-arogya-1',
    sourceRef: 'opd_consult:test:evt-101',
    serviceName: 'OPD Follow-up Consult',
    quantity: 1,
    unitPricePaise: 40000,
    gstPercent: 0,
    description: 'Duplicate retry',
  });
  assert.equal(first.id, duplicate.id, 'Repeated sourceRef must return exact same charge record');

  assert.throws(
    () =>
      api.billing.postCharge(billing, {
        patientId: 'pat-arogya-1',
        sourceRef: 'manual:test:1',
        serviceName: 'Emergency Kit',
        quantity: 1,
        unitPricePaise: 25000,
        description: 'Manual charge without reason',
        isManual: true,
        manualReason: 'abc',
      }),
    ValidationError
  );

  const manualOk = api.billing.postCharge(billing, {
    patientId: 'pat-arogya-1',
    sourceRef: 'manual:test:2',
    serviceName: 'Emergency Dressing Kit',
    quantity: 1,
    unitPricePaise: 25000,
    gstPercent: 12,
    description: 'After-hours dressing',
    isManual: true,
    manualReason: 'Emergency dressing applied in casualty',
  });
  assert.equal(manualOk.totalPaise, 28000);
});

test('Step 5.2: Gap-free per-series numbering holds under 15 rapid concurrent bill creations', async () => {
  setupFreshDb();
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');

  const charges = Array.from({ length: 15 }, (_, idx) =>
    api.billing.postCharge(billing, {
      patientId: 'pat-arogya-1',
      sourceRef: `concurrent:test:${idx + 1}`,
      serviceName: `Lab Panel ${idx + 1}`,
      quantity: 1,
      unitPricePaise: 50000,
      gstPercent: 0,
      description: `Concurrent test charge ${idx + 1}`,
    })
  );

  const bills = await Promise.all(
    charges.map((chg) =>
      Promise.resolve().then(() =>
        api.billing.createBill(billing, {
          patientId: 'pat-arogya-1',
          seriesType: 'opd',
          chargeIds: [chg.id],
        })
      )
    )
  );

  const numbers = bills.map((b) => b.billNumber).sort();
  assert.equal(new Set(numbers).size, 15, 'All concurrent bill numbers must be unique');
  // Seeded OPD bills were 00001 and 00002 -> next 15 must be 00003 through 00017 with zero gaps
  assert.equal(numbers[0], 'OPD-AHM/2026-27/00003');
  assert.equal(numbers[14], 'OPD-AHM/2026-27/00017');
});

test('Step 5.3: Bills cannot be deleted/edited and are cancelled only by Credit Note (releasing charges)', () => {
  setupFreshDb();
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');
  assert.throws(() => api.billing.deleteOrEditBillBlocked(), ForbiddenError);

  const chg = api.billing.postCharge(billing, {
    patientId: 'pat-arogya-5',
    sourceRef: 'cn:test:1',
    serviceName: 'ECG Resting 12-Lead',
    quantity: 1,
    unitPricePaise: 35000,
    gstPercent: 0,
    description: 'ECG',
  });
  const bill = api.billing.createBill(billing, {
    patientId: 'pat-arogya-5',
    seriesType: 'opd',
    chargeIds: [chg.id],
  });

  const cn = api.billing.cancelBillByCreditNote(billing, bill.id, 'Patient billed under wrong payer class');
  assert.equal(cn.creditNoteNumber, 'CN-AHM/2026-27/00001');

  const updatedBill = api.billing.listBills(billing, 'pat-arogya-5').find((b) => b.id === bill.id)!;
  assert.equal(updatedBill.status, 'cancelled_by_credit_note');
  assert.equal(updatedBill.balanceDuePaise, 0);

  const releasedCharge = api.billing.listCharges(billing, 'pat-arogya-5').find((c) => c.id === chg.id)!;
  assert.equal(releasedCharge.status, 'unbilled', 'Cancelling bill by credit note restores charge to unbilled');
});

test('Step 5.4: >10% discount approval gate, split payments with deposit adjustment, and maker-checker refunds & closing', () => {
  setupFreshDb();
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');
  const admin = api.auth.login('admin@arogyacare.in', 'demo123');

  const chg = api.billing.postCharge(billing, {
    patientId: 'pat-arogya-2',
    sourceRef: 'disc:test:1',
    serviceName: 'MRI Brain Screening',
    quantity: 1,
    unitPricePaise: 750000,
    gstPercent: 0,
    description: 'MRI',
  });

  // Billing officer cannot apply 20% discount without supervisor approval
  assert.throws(
    () =>
      api.billing.createBill(billing, {
        patientId: 'pat-arogya-2',
        seriesType: 'lab',
        chargeIds: [chg.id],
        discountPaise: 150000,
        discountReasonCode: 'financial_hardship',
      }),
    ForbiddenError
  );

  // Maker-checker discount approval
  const dReq = api.billing.requestDiscount(billing, {
    patientId: 'pat-arogya-2',
    grossPaise: 750000,
    requestedDiscountPaise: 150000,
    reasonCode: 'financial_hardship',
    reasonNote: 'Approved concession from medical board',
  });
  assert.throws(() => api.billing.approveDiscount(billing, dReq.id, true), ForbiddenError);
  api.billing.approveDiscount(admin, dReq.id, true);

  const bill = api.billing.createBill(billing, {
    patientId: 'pat-arogya-2',
    seriesType: 'lab',
    chargeIds: [chg.id],
    discountPaise: 150000,
    discountReasonCode: 'financial_hardship',
    approvedDiscountRequestId: dReq.id,
  });
  assert.equal(bill.netPayablePaise, 600000);

  // Split payment using Advance Deposit Adjustment (₹4,000) + UPI (₹2,000)
  const receipt = api.billing.recordPayment(billing, {
    billId: bill.id,
    splits: [
      { mode: 'deposit_adjustment', amountPaise: 400000 },
      { mode: 'upi', amountPaise: 200000, referenceNumber: 'UPI99887766' },
    ],
  });
  assert.equal(receipt.totalAmountPaise, 600000);

  // Maker-checker refund: seeded ref-seed-1 requested by billing cannot be approved by billing
  assert.throws(() => api.billing.approveRefund(billing, 'ref-seed-1', true), ForbiddenError);
  const approvedRef = api.billing.approveRefund(admin, 'ref-seed-1', true);
  assert.equal(approvedRef.status, 'approved');

  // Cashier closing requires variance note on mismatch and second-user supervisor lock
  const today = new Date().toISOString().slice(0, 10);
  const cls = api.revenue.submitCashierClosing(billing, {
    closingDate: today,
    countedCashPaise: 10000,
    varianceNote: 'Petty cash voucher ₹100 verified',
  });
  assert.throws(() => api.revenue.approveCashierClosing(billing, cls.id, true), ForbiddenError);
  const locked = api.revenue.approveCashierClosing(admin, cls.id, true);
  assert.equal(locked.status, 'approved_locked');
});

test('Step 5.5: Pre-discharge audit detects all 4 seeded leak categories and captures them idempotently', () => {
  setupFreshDb();
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');

  const initialAudit = api.revenue.runPreDischargeAudit(billing, 'stay-ahm-leak-1');
  assert.equal(initialAudit.clean, false);
  const categories = new Set(initialAudit.leaks.map((l) => l.category));
  assert.ok(categories.has('bed_days'), 'Flags missing bed days vs LOS');
  assert.ok(categories.has('drugs_administered'), 'Flags unbilled administered ward drugs');
  assert.ok(categories.has('procedure_consumables'), 'Flags missing procedure consumables');
  assert.ok(categories.has('investigations'), 'Flags unbilled ordered investigations');

  const postedCount = api.revenue.capturePreDischargeLeaks(billing, 'stay-ahm-leak-1');
  assert.equal(postedCount, 4);

  const postAudit = api.revenue.runPreDischargeAudit(billing, 'stay-ahm-leak-1');
  assert.equal(postAudit.clean, true, 'Audit must become clean after capturing leaks');
  assert.equal(postAudit.leaks.length, 0);

  const cleanStayAudit = api.revenue.runPreDischargeAudit(billing, 'stay-ahm-clean-2');
  assert.equal(cleanStayAudit.clean, true);
});

test('Step 5.6: Insurance/TPA lifecycle, checklist completeness, PM-JAY UNVERIFIED flag, settlement reconciliation & TPA privacy', () => {
  setupFreshDb();
  const tpa = api.auth.login('tpa@arogyacare.in', 'demo123');
  const billing = api.auth.login('billing@arogyacare.in', 'demo123');

  // 1. TPA Desk sees ONLY claim-relevant bills (excludes cash OPD/Pharm bills)
  const tpaBills = api.billing.listBills(tpa);
  const billingBills = api.billing.listBills(billing);
  assert.ok(billingBills.some((b) => b.billNumber === 'OPD-AHM/2026-27/00001'));
  assert.equal(
    tpaBills.some((b) => b.billNumber === 'OPD-AHM/2026-27/00001'),
    false,
    'TPA role must NOT see cash-only OPD bills'
  );
  assert.equal(tpa.permissions.includes('clinical_notes.view'), false);

  // 2. PM-JAY & State-Scheme placeholders must be explicitly marked UNVERIFIED
  const packages = api.revenue.listPackages(billing);
  const pmjayPkg = packages.find((p) => p.schemeType === 'pmjay_unverified')!;
  assert.equal(pmjayPkg.isUnverifiedPlaceholder, true);
  assert.ok(pmjayPkg.disclaimerNote?.includes('UNVERIFIED'));

  // 3. Policy eligibility + checklist completeness + enhancement + settlement reconciliation
  const pol = api.insurance.capturePolicy(tpa, {
    patientId: 'pat-arogya-1',
    payerId: 'pyr-star',
    policyNumber: 'SH-TEST-2026',
    memberIdCard: 'STAR-9911',
    sumInsuredPaise: 40000000,
    validFrom: '2026-01-01',
    validTo: '2026-12-31',
  });
  const verifiedPol = api.insurance.verifyEligibility(tpa, pol.id, true, 'Verified');
  assert.equal(verifiedPol.eligibilityStatus, 'verified_eligible');

  // Seeded claim clm-ahm-2 has 80% completeness & enhancement request
  const enhDone = api.insurance.decideEnhancement(tpa, 'clm-ahm-2', 'enh-seed-1', true, 1000000);
  assert.equal(enhDone.preAuthApprovedPaise, 4500000);

  // Invalid state jump blocked
  assert.throws(() => api.insurance.transitionClaim(tpa, 'clm-ahm-2', 'settled'), StateTransitionError);

  // Seeded claim clm-ahm-3 is claim_approved linked to bill-ipd-tpa-2 (₹28,400)
  const settled = api.insurance.transitionClaim(tpa, 'clm-ahm-3', 'settled', {
    settledAmountPaise: 2600000,
    deductionDisallowedPaise: 120000,
    tdsPaise: 120000,
    settlementUtr: 'NEFT88776655',
  });
  assert.equal(settled.status, 'settled');
  assert.equal(settled.reconciledToBill, true);

  const reconciledBill = api.billing.listBills(tpa).find((b) => b.id === 'bill-ipd-tpa-2')!;
  assert.equal(reconciledBill.tpaReceivablePaise, 0, 'TPA receivable cleared upon settlement');
  assert.equal(reconciledBill.paidPaise, 2720000);

  // Rejection analytics captures seeded rejected claim
  const analytics = api.insurance.getRejectionAnalytics(tpa);
  assert.ok(analytics.rejectedOrDeniedCount >= 1);
  assert.ok(analytics.byReason.some((r) => r.reason === 'insufficient_documents'));
});
