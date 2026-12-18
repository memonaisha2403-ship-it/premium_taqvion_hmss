import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Charge } from '../types/opd';
import type {
  BillSeriesType,
  BillingDocument,
  BillingDocumentLine,
  CreditNote,
  DepositAdvance,
  DiscountReasonCode,
  DiscountRequest,
  PaymentRecord,
  PaymentSplitLine,
  RefundRequest,
} from '../types/billing';
import type { LetterheadConfig, NumberingEntityType } from '../types/tenant';
import { allocateNumber, generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { nowISO } from '../utils/format';

const SERIES_MAP: Record<BillSeriesType, NumberingEntityType> = {
  opd: 'opd_bill',
  pharmacy: 'pharm_bill',
  lab: 'lab_bill',
  ipd_interim: 'ipd_bill',
  ipd_final: 'ipd_bill',
};

const AUTO_DISCOUNT_MAX_PERCENT = 10;

export const billingApi = {
  getLetterhead(session: SessionContext, hospitalId?: string): LetterheadConfig | undefined {
    const db = getDb();
    if (!hasPermission(session, 'billing.view') && !hasPermission(session, 'insurance.view')) {
      requirePermission(db, session, 'billing.view', 'billing');
    }
    const hosp =
      db.hospitals.find(
        (h) => h.tenantId === session.tenantId && h.deletedAt === null && (!hospitalId || h.id === hospitalId)
      ) ?? db.hospitals.find((h) => h.tenantId === session.tenantId && h.deletedAt === null);
    return hosp?.letterhead;
  },

  listCharges(session: SessionContext, patientId?: string): Charge[] {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    let rows = filterTenantRecords(session, db.charges);
    if (session.activeRoleCode === 'tpa_desk') {
      const claimPatientIds = new Set(
        filterTenantRecords(session, db.insuranceClaims).map((c) => c.patientId)
      );
      rows = rows.filter((c) => claimPatientIds.has(c.patientId));
    }
    return rows
      .filter((c) => (patientId ? c.patientId === patientId : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  postCharge(
    session: SessionContext,
    input: {
      patientId: string;
      sourceRef: string;
      serviceId?: string;
      serviceName: string;
      category?: string;
      quantity: number;
      unitPricePaise?: number;
      gstPercent?: number;
      description: string;
      doctorId?: string;
      doctorName?: string;
      isManual?: boolean;
      manualReason?: string;
    }
  ): Charge {
    const db = getDb();
    requirePermission(db, session, 'billing.create', 'billing');
    const sourceRef = input.sourceRef.trim();
    if (!sourceRef) throw new ValidationError('sourceRef idempotency key is required.');

    // Idempotent check: return existing non-deleted charge if same sourceRef already posted
    const existing = db.charges.find(
      (c) => c.tenantId === session.tenantId && c.sourceRef === sourceRef && c.deletedAt === null
    );
    if (existing) {
      return existing;
    }

    if (input.isManual && (!input.manualReason || input.manualReason.trim().length < 5)) {
      throw new ValidationError('Manual charge requires a clinical/billing reason (min 5 characters).');
    }
    if (input.quantity <= 0) {
      throw new ValidationError('Charge quantity must be positive.');
    }

    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const srv = input.serviceId ? db.services.find((s) => s.id === input.serviceId) : undefined;
    const pv = srv
      ? db.priceVersions.find(
          (p) => p.serviceId === srv.id && p.priceList === patient.payerClass && p.isCurrent
        ) ?? db.priceVersions.find((p) => p.serviceId === srv.id && p.priceList === 'cash' && p.isCurrent)
      : undefined;

    const unitPricePaise = input.unitPricePaise ?? pv?.amountPaise ?? 0;
    const gstPercent = input.gstPercent ?? srv?.gstPercent ?? 0;
    const baseTotal = Math.round(unitPricePaise * input.quantity);
    const totalPaise = Math.round(baseTotal * (1 + gstPercent / 100));
    const ts = nowISO();

    const charge: Charge = {
      id: generateId('chg'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      patientId: patient.id,
      sourceRef,
      serviceId: srv?.id ?? input.serviceId ?? 'manual-charge',
      serviceName: srv?.name ?? input.serviceName.trim(),
      category: input.category ?? srv?.category ?? 'procedure',
      doctorId: input.doctorId,
      doctorName: input.doctorName,
      priceVersionId: pv?.id,
      priceList: patient.payerClass,
      quantity: input.quantity,
      unitPricePaise,
      gstPercent,
      totalPaise,
      description: input.description.trim(),
      manualReason: input.isManual ? input.manualReason?.trim() : undefined,
      status: totalPaise === 0 ? 'waived' : 'unbilled',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    db.charges.unshift(charge);
    recordAudit(db, session, {
      action: 'create',
      resource: 'billing',
      recordId: charge.id,
      summary: `Posted ${input.isManual ? 'manual ' : ''}charge (${sourceRef}): ${charge.serviceName}`,
      reason: input.manualReason,
    });
    persistDb(db);
    return charge;
  },

  listBills(session: SessionContext, patientId?: string): BillingDocument[] {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    let docs = filterTenantRecords(session, db.billingDocuments);
    // TPA Desk role sees ONLY claim-relevant bills
    if (session.activeRoleCode === 'tpa_desk') {
      docs = docs.filter((b) => Boolean(b.claimId) || b.payerClass === 'tpa' || b.payerClass === 'pmjay');
    }
    if (patientId) {
      docs = docs.filter((b) => b.patientId === patientId);
    }
    return docs.sort((a, b) => b.billedAt.localeCompare(a.billedAt));
  },

  deleteOrEditBillBlocked(): never {
    throw new ForbiddenError('Bills are immutable once issued and can only be cancelled by issuing a Credit Note.');
  },

  createBill(
    session: SessionContext,
    input: {
      patientId: string;
      seriesType: BillSeriesType;
      chargeIds: string[];
      packageId?: string;
      discountPaise?: number;
      discountReasonCode?: DiscountReasonCode;
      discountReasonNote?: string;
      approvedDiscountRequestId?: string;
      markAsTpaReceivable?: boolean;
    }
  ): BillingDocument {
    const db = getDb();
    requirePermission(db, session, 'billing.create', 'billing');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const charges = input.chargeIds
      .map((cid) => db.charges.find((c) => c.id === cid && c.tenantId === session.tenantId && c.deletedAt === null))
      .filter((c): c is Charge => Boolean(c));

    if (charges.length === 0 && !input.packageId) {
      throw new ValidationError('Select at least one unbilled charge or package to generate a bill.');
    }
    for (const c of charges) {
      if (c.patientId !== patient.id) {
        throw new ValidationError(`Charge ${c.serviceName} belongs to a different patient.`);
      }
      if (c.status !== 'unbilled') {
        throw new ValidationError(`Charge "${c.serviceName}" is already ${c.status} (idempotent billing guard).`);
      }
    }

    const pkg = input.packageId
      ? db.packages.find((p) => p.id === input.packageId && p.tenantId === session.tenantId && p.deletedAt === null)
      : undefined;

    const lines: BillingDocumentLine[] = charges.map((c) => {
      const grossLine = Math.round(c.unitPricePaise * c.quantity);
      const isPkgCovered = pkg
        ? pkg.inclusions.some((inc) =>
            c.serviceName.toLowerCase().includes(inc.toLowerCase().split(' ')[0])
          )
        : false;
      const effectiveGross = isPkgCovered ? 0 : grossLine;
      const gstPaise = Math.round((effectiveGross * c.gstPercent) / 100);
      return {
        id: generateId('bln'),
        chargeId: c.id,
        sourceRef: c.sourceRef,
        serviceId: c.serviceId,
        serviceName: isPkgCovered ? `${c.serviceName} [Package Included]` : c.serviceName,
        category: c.category ?? 'service',
        doctorId: c.doctorId,
        doctorName: c.doctorName,
        quantity: c.quantity,
        unitPricePaise: isPkgCovered ? 0 : c.unitPricePaise,
        discountPaise: 0,
        gstPercent: c.gstPercent,
        taxablePaise: effectiveGross,
        gstPaise,
        lineTotalPaise: effectiveGross + gstPaise,
        packageIncluded: isPkgCovered,
      };
    });

    if (pkg) {
      const pkgGst = Math.round((pkg.packagePricePaise * pkg.gstPercent) / 100);
      lines.unshift({
        id: generateId('bln'),
        serviceId: pkg.id,
        serviceName: `${pkg.name}${pkg.isUnverifiedPlaceholder ? ' [UNVERIFIED PLACEHOLDER]' : ''}`,
        category: 'package',
        quantity: 1,
        unitPricePaise: pkg.packagePricePaise,
        discountPaise: 0,
        gstPercent: pkg.gstPercent,
        taxablePaise: pkg.packagePricePaise,
        gstPaise: pkgGst,
        lineTotalPaise: pkg.packagePricePaise + pkgGst,
      });
    }

    const grossPaise = lines.reduce((s, l) => s + l.taxablePaise, 0);
    const totalGstBeforeDisc = lines.reduce((s, l) => s + l.gstPaise, 0);
    const requestedDiscount = Math.max(0, Math.round(input.discountPaise ?? 0));

    if (requestedDiscount > grossPaise) {
      throw new ValidationError('Discount cannot exceed gross taxable amount.');
    }

    let approvedBy: string | undefined;
    let approvedByName: string | undefined;
    if (requestedDiscount > 0) {
      if (!input.discountReasonCode) {
        throw new ValidationError('Discount reason code is mandatory when applying a discount.');
      }
      const pct = grossPaise > 0 ? (requestedDiscount / grossPaise) * 100 : 0;
      if (pct > AUTO_DISCOUNT_MAX_PERCENT) {
        if (input.approvedDiscountRequestId) {
          const req = db.discountRequests.find(
            (r) =>
              r.id === input.approvedDiscountRequestId &&
              r.tenantId === session.tenantId &&
              r.status === 'approved' &&
              r.deletedAt === null
          );
          if (!req) throw new ForbiddenError('Referenced discount approval request is not approved.');
          if (req.patientId !== patient.id) {
            throw new ForbiddenError('Approved discount request belongs to a different patient.');
          }
          if (req.appliedToBillId) {
            throw new ForbiddenError('This approved discount request has already been applied to a bill.');
          }
          if (requestedDiscount > req.requestedDiscountPaise) {
            throw new ForbiddenError(
              `Requested discount (₹${(requestedDiscount / 100).toFixed(2)}) exceeds approved limit (₹${(
                req.requestedDiscountPaise / 100
              ).toFixed(2)}).`
            );
          }
          approvedBy = req.approvedBy;
          approvedByName = req.approvedByName;
          req.appliedToBillId = 'pending';
        } else if (hasPermission(session, 'billing.approve')) {
          approvedBy = session.userId;
          approvedByName = session.userName;
        } else {
          throw new ForbiddenError(
            `Discount of ${pct.toFixed(1)}% exceeds ${AUTO_DISCOUNT_MAX_PERCENT}% threshold and requires Supervisor Approval.`
          );
        }
      }
    }

    // Pro-rate GST after discount
    const discRatio = grossPaise > 0 ? (grossPaise - requestedDiscount) / grossPaise : 1;
    const taxablePaise = grossPaise - requestedDiscount;
    const gstPaise = Math.round(totalGstBeforeDisc * discRatio);
    const netPayablePaise = taxablePaise + gstPaise;

    const ts = nowISO();
    const dueDate = new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10);
    const billNumber = allocateNumber(
      db,
      session.tenantId,
      session.branchId,
      SERIES_MAP[input.seriesType],
      session.userId
    );
    const billId = generateId('bill');

    const tpaReceivablePaise =
      input.markAsTpaReceivable || patient.payerClass === 'tpa' || patient.payerClass === 'pmjay'
        ? netPayablePaise
        : 0;

    const bill: BillingDocument = {
      id: billId,
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      billNumber,
      seriesType: input.seriesType,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      payerClass: patient.payerClass,
      packageId: pkg?.id,
      packageName: pkg?.name,
      billedAt: ts,
      dueDate,
      status: netPayablePaise === 0 ? 'paid' : 'issued',
      lines,
      grossPaise,
      discountPaise: requestedDiscount,
      discountReasonCode: input.discountReasonCode,
      discountReasonNote: input.discountReasonNote?.trim(),
      discountApprovedBy: approvedBy,
      discountApprovedByName: approvedByName,
      taxablePaise,
      gstPaise,
      netPayablePaise,
      paidPaise: 0,
      refundedPaise: 0,
      balanceDuePaise: netPayablePaise,
      tpaReceivablePaise,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    for (const c of charges) {
      c.status = 'billed';
      c.billingDocId = billId;
      c.updatedAt = ts;
      c.updatedBy = session.userId;
    }

    if (input.approvedDiscountRequestId) {
      const req = db.discountRequests.find((r) => r.id === input.approvedDiscountRequestId);
      if (req) req.appliedToBillId = billId;
    }

    db.billingDocuments.unshift(bill);
    recordAudit(db, session, {
      action: 'create',
      resource: 'billing',
      recordId: bill.id,
      summary: `Issued ${input.seriesType.toUpperCase()} bill ${billNumber} for ${patient.uhid} (₹${(netPayablePaise / 100).toFixed(2)})`,
    });
    persistDb(db);
    return bill;
  },

  listCreditNotes(session: SessionContext): CreditNote[] {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    let rows = filterTenantRecords(session, db.creditNotes);
    if (session.activeRoleCode === 'tpa_desk') {
      const claimPatientIds = new Set(filterTenantRecords(session, db.insuranceClaims).map((c) => c.patientId));
      rows = rows.filter((c) => claimPatientIds.has(c.patientId));
    }
    return rows.sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  },

  cancelBillByCreditNote(session: SessionContext, billId: string, reason: string): CreditNote {
    const db = getDb();
    requirePermission(db, session, 'billing.update', 'billing');
    if (!reason || reason.trim().length < 6) {
      throw new ValidationError('Credit note cancellation reason (min 6 characters) is required.');
    }
    const bill = db.billingDocuments.find((b) => b.id === billId && b.deletedAt === null);
    if (!bill) throw new NotFoundError('Bill not found.');
    assertTenantScope(db, session, bill.tenantId, 'billing', billId);
    if (bill.status === 'cancelled_by_credit_note') {
      throw new ValidationError('Bill is already cancelled by a credit note.');
    }

    const ts = nowISO();
    const cnNumber = allocateNumber(db, session.tenantId, bill.branchId, 'credit_note', session.userId);
    const cn: CreditNote = {
      id: generateId('cn'),
      tenantId: session.tenantId,
      hospitalId: bill.hospitalId,
      branchId: bill.branchId,
      creditNoteNumber: cnNumber,
      billId: bill.id,
      billNumber: bill.billNumber,
      patientId: bill.patientId,
      patientName: bill.patientName,
      patientUhid: bill.patientUhid,
      amountPaise: bill.netPayablePaise,
      reason: reason.trim(),
      issuedBy: session.userId,
      issuedByName: session.userName,
      issuedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    bill.status = 'cancelled_by_credit_note';
    bill.creditNoteId = cn.id;
    bill.creditNoteNumber = cnNumber;
    bill.balanceDuePaise = 0;
    bill.tpaReceivablePaise = 0;
    bill.updatedAt = ts;
    bill.updatedBy = session.userId;
    bill.version += 1;

    // Release billed charges back to unbilled so they can be re-billed cleanly if needed
    for (const ln of bill.lines) {
      if (ln.chargeId) {
        const chg = db.charges.find((c) => c.id === ln.chargeId);
        if (chg && chg.billingDocId === bill.id) {
          chg.status = 'unbilled';
          chg.billingDocId = undefined;
          chg.updatedAt = ts;
        }
      }
    }

    db.creditNotes.unshift(cn);
    recordAudit(db, session, {
      action: 'update',
      resource: 'billing',
      recordId: bill.id,
      summary: `Cancelled bill ${bill.billNumber} via Credit Note ${cnNumber}`,
      reason: reason.trim(),
    });
    persistDb(db);
    return cn;
  },

  listPayments(session: SessionContext, patientId?: string): PaymentRecord[] {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    let rows = filterTenantRecords(session, db.paymentRecords);
    if (session.activeRoleCode === 'tpa_desk') {
      const claimPatientIds = new Set(filterTenantRecords(session, db.insuranceClaims).map((c) => c.patientId));
      rows = rows.filter((p) => claimPatientIds.has(p.patientId));
    }
    return rows
      .filter((p) => (patientId ? p.patientId === patientId : true))
      .sort((a, b) => b.collectedAt.localeCompare(a.collectedAt));
  },

  listDeposits(session: SessionContext, patientId?: string): DepositAdvance[] {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    let rows = filterTenantRecords(session, db.deposits);
    if (session.activeRoleCode === 'tpa_desk') {
      const claimPatientIds = new Set(filterTenantRecords(session, db.insuranceClaims).map((c) => c.patientId));
      rows = rows.filter((d) => claimPatientIds.has(d.patientId));
    }
    return rows
      .filter((d) => (patientId ? d.patientId === patientId : true))
      .sort((a, b) => b.collectedAt.localeCompare(a.collectedAt));
  },

  recordDeposit(
    session: SessionContext,
    input: {
      patientId: string;
      amountPaise: number;
      mode: DepositAdvance['mode'];
      referenceNumber?: string;
    }
  ): DepositAdvance {
    const db = getDb();
    requirePermission(db, session, 'billing.create', 'billing');
    if (input.amountPaise <= 0) throw new ValidationError('Deposit amount must be positive.');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const ts = nowISO();
    const receiptNumber = allocateNumber(db, session.tenantId, session.branchId, 'receipt', session.userId);
    const dep: DepositAdvance = {
      id: generateId('dep'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      receiptNumber,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      originalAmountPaise: input.amountPaise,
      balanceRemainingPaise: input.amountPaise,
      mode: input.mode,
      referenceNumber: input.referenceNumber?.trim() || undefined,
      collectedByName: session.userName,
      collectedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    const payRec: PaymentRecord = {
      id: generateId('pay'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      receiptNumber,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      kind: 'advance_deposit',
      splits: [{ mode: input.mode, amountPaise: input.amountPaise, referenceNumber: input.referenceNumber }],
      totalAmountPaise: input.amountPaise,
      collectedBy: session.userId,
      collectedByName: session.userName,
      collectedAt: ts,
      notes: 'IPD / Patient Advance Deposit',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    db.deposits.unshift(dep);
    db.paymentRecords.unshift(payRec);
    recordAudit(db, session, {
      action: 'create',
      resource: 'billing',
      recordId: dep.id,
      summary: `Collected advance deposit ${receiptNumber} from ${patient.uhid}: ₹${(input.amountPaise / 100).toFixed(2)}`,
    });
    persistDb(db);
    return dep;
  },

  recordPayment(
    session: SessionContext,
    input: {
      billId: string;
      splits: PaymentSplitLine[];
      notes?: string;
    }
  ): PaymentRecord {
    const db = getDb();
    requirePermission(db, session, 'billing.create', 'billing');
    const bill = db.billingDocuments.find((b) => b.id === input.billId && b.deletedAt === null);
    if (!bill) throw new NotFoundError('Bill not found.');
    assertTenantScope(db, session, bill.tenantId, 'billing', bill.id);
    if (bill.status === 'cancelled_by_credit_note') {
      throw new ValidationError('Cannot collect payment against a cancelled bill.');
    }

    const validSplits = input.splits.filter((s) => s.amountPaise > 0);
    if (validSplits.length === 0) throw new ValidationError('Enter at least one positive payment split.');
    const totalPay = validSplits.reduce((s, l) => s + l.amountPaise, 0);
    if (totalPay > bill.balanceDuePaise) {
      throw new ValidationError(
        `Payment ₹${(totalPay / 100).toFixed(2)} exceeds balance due ₹${(bill.balanceDuePaise / 100).toFixed(2)}.`
      );
    }

    // Apply any deposit_adjustment split against patient's DepositAdvance balances
    const depNeeded = validSplits
      .filter((s) => s.mode === 'deposit_adjustment')
      .reduce((s, l) => s + l.amountPaise, 0);
    if (depNeeded > 0) {
      const patDeposits = db.deposits.filter(
        (d) => d.tenantId === session.tenantId && d.patientId === bill.patientId && d.balanceRemainingPaise > 0
      );
      const availDep = patDeposits.reduce((s, d) => s + d.balanceRemainingPaise, 0);
      if (availDep < depNeeded) {
        throw new ValidationError('Insufficient patient advance deposit balance for adjustment.');
      }
      let rem = depNeeded;
      for (const d of patDeposits) {
        if (rem <= 0) break;
        const use = Math.min(rem, d.balanceRemainingPaise);
        d.balanceRemainingPaise -= use;
        rem -= use;
      }
    }

    const ts = nowISO();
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
      splits: validSplits,
      totalAmountPaise: totalPay,
      collectedBy: session.userId,
      collectedByName: session.userName,
      collectedAt: ts,
      notes: input.notes?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    bill.paidPaise += totalPay;
    bill.balanceDuePaise -= totalPay;
    bill.status = bill.balanceDuePaise === 0 ? 'paid' : 'partially_paid';
    bill.updatedAt = ts;
    bill.updatedBy = session.userId;

    db.paymentRecords.unshift(rec);
    recordAudit(db, session, {
      action: 'create',
      resource: 'billing',
      recordId: rec.id,
      summary: `Collected ${receiptNumber} against ${bill.billNumber}: ₹${(totalPay / 100).toFixed(2)} (${validSplits.map((s) => s.mode).join('+')})`,
    });
    persistDb(db);
    return rec;
  },

  listDiscountRequests(session: SessionContext): DiscountRequest[] {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    return filterTenantRecords(session, db.discountRequests).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  requestDiscount(
    session: SessionContext,
    input: {
      patientId: string;
      grossPaise: number;
      requestedDiscountPaise: number;
      reasonCode: DiscountReasonCode;
      reasonNote: string;
    }
  ): DiscountRequest {
    const db = getDb();
    requirePermission(db, session, 'billing.create', 'billing');
    const pat = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!pat) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, pat.tenantId, 'patients', pat.id);
    if (!input.reasonNote || input.reasonNote.trim().length < 5) {
      throw new ValidationError('Discount justification (min 5 chars) is required.');
    }
    const ts = nowISO();
    const req: DiscountRequest = {
      id: generateId('dsc'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      patientId: pat.id,
      patientName: pat.fullName,
      patientUhid: pat.uhid,
      grossPaise: input.grossPaise,
      requestedDiscountPaise: input.requestedDiscountPaise,
      discountPercent: input.grossPaise > 0 ? Number(((input.requestedDiscountPaise / input.grossPaise) * 100).toFixed(1)) : 0,
      reasonCode: input.reasonCode,
      reasonNote: input.reasonNote.trim(),
      status: 'pending_approval',
      requestedBy: session.userId,
      requestedByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.discountRequests.unshift(req);
    persistDb(db);
    return req;
  },

  approveDiscount(session: SessionContext, discountId: string, approve = true): DiscountRequest {
    const db = getDb();
    requirePermission(db, session, 'billing.approve', 'billing');
    const req = db.discountRequests.find((r) => r.id === discountId && r.deletedAt === null);
    if (!req) throw new NotFoundError('Discount request not found.');
    assertTenantScope(db, session, req.tenantId, 'billing', discountId);
    if (req.requestedBy === session.userId) {
      throw new ForbiddenError('Discount approval requires a different supervisor (maker-checker).');
    }
    const ts = nowISO();
    req.status = approve ? 'approved' : 'rejected';
    req.approvedBy = session.userId;
    req.approvedByName = session.userName;
    req.approvedAt = ts;
    req.updatedAt = ts;
    persistDb(db);
    return req;
  },

  listRefunds(session: SessionContext): RefundRequest[] {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    return filterTenantRecords(session, db.refundRequests).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  },

  requestRefund(
    session: SessionContext,
    input: {
      patientId: string;
      billId?: string;
      amountPaise: number;
      mode: RefundRequest['mode'];
      reason: string;
    }
  ): RefundRequest {
    const db = getDb();
    requirePermission(db, session, 'billing.create', 'billing');
    if (input.amountPaise <= 0) throw new ValidationError('Refund amount must be positive.');
    if (!input.reason || input.reason.trim().length < 5) {
      throw new ValidationError('Refund reason (min 5 characters) is required.');
    }
    const pat = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!pat) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, pat.tenantId, 'patients', pat.id);
    const bill = input.billId ? db.billingDocuments.find((b) => b.id === input.billId && b.deletedAt === null) : undefined;
    if (input.billId && !bill) throw new NotFoundError('Referenced bill not found.');
    if (bill) {
      assertTenantScope(db, session, bill.tenantId, 'billing', bill.id);
    }

    const ts = nowISO();
    const refundNumber = allocateNumber(db, session.tenantId, session.branchId, 'refund', session.userId);
    const ref: RefundRequest = {
      id: generateId('ref'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      refundNumber,
      patientId: pat.id,
      patientName: pat.fullName,
      patientUhid: pat.uhid,
      billId: bill?.id,
      billNumber: bill?.billNumber,
      amountPaise: input.amountPaise,
      mode: input.mode,
      reason: input.reason.trim(),
      status: 'pending_approval',
      requestedBy: session.userId,
      requestedByName: session.userName,
      requestedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.refundRequests.unshift(ref);
    recordAudit(db, session, {
      action: 'create',
      resource: 'billing',
      recordId: ref.id,
      summary: `Requested refund ${refundNumber} for ${pat.uhid}: ₹${(input.amountPaise / 100).toFixed(2)}`,
      reason: input.reason.trim(),
    });
    persistDb(db);
    return ref;
  },

  approveRefund(session: SessionContext, refundId: string, approve = true, rejectionReason?: string): RefundRequest {
    const db = getDb();
    requirePermission(db, session, 'billing.approve', 'billing');
    const ref = db.refundRequests.find((r) => r.id === refundId && r.deletedAt === null);
    if (!ref) throw new NotFoundError('Refund request not found.');
    assertTenantScope(db, session, ref.tenantId, 'billing', refundId);
    if (ref.status !== 'pending_approval') {
      throw new ValidationError('Refund request is already processed.');
    }
    if (ref.requestedBy === session.userId) {
      throw new ForbiddenError('Maker-checker violation: refund approval requires a second approver.');
    }

    const ts = nowISO();
    ref.status = approve ? 'approved' : 'rejected';
    ref.approvedBy = session.userId;
    ref.approvedByName = session.userName;
    ref.approvedAt = ts;
    ref.rejectionReason = approve ? undefined : rejectionReason?.trim() || 'Rejected';
    ref.updatedAt = ts;

    if (approve && ref.billId) {
      const bill = db.billingDocuments.find((b) => b.id === ref.billId);
      if (bill) {
        bill.refundedPaise += ref.amountPaise;
        bill.updatedAt = ts;
      }
    }

    recordAudit(db, session, {
      action: 'approve',
      resource: 'billing',
      recordId: ref.id,
      summary: `Refund ${ref.refundNumber} ${approve ? 'APPROVED' : 'REJECTED'} by ${session.userName}`,
      reason: ref.rejectionReason ?? ref.reason,
    });
    persistDb(db);
    return ref;
  },
};
