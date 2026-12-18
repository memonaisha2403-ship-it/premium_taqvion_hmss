import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type {
  CashierClosing,
  IpdStayRecord,
  PackageMaster,
  PreDischargeAuditResult,
  PreDischargeLeakItem,
} from '../types/billing';
import { allocateNumber, generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { billingApi } from './billing';
import { nowISO } from '../utils/format';

export const revenueReportsApi = {
  listPackages(session: SessionContext): PackageMaster[] {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    return filterTenantRecords(session, db.packages).sort((a, b) => a.name.localeCompare(b.name));
  },

  createPackage(
    session: SessionContext,
    input: {
      code: string;
      name: string;
      schemeType: PackageMaster['schemeType'];
      packagePricePaise: number;
      gstPercent: number;
      stayDaysIncluded: number;
      inclusions: string[];
      exclusions: string[];
    }
  ): PackageMaster {
    const db = getDb();
    requirePermission(db, session, 'billing.create', 'billing');
    const isUnverified = input.schemeType !== 'hospital_package';
    const ts = nowISO();
    const pkg: PackageMaster = {
      id: generateId('pkg'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      schemeType: input.schemeType,
      isUnverifiedPlaceholder: isUnverified,
      disclaimerNote: isUnverified
        ? 'UNVERIFIED CONFIGURABLE PLACEHOLDER — Verify official NHA / State HBP tariff rates before production go-live.'
        : undefined,
      packagePricePaise: input.packagePricePaise,
      gstPercent: input.gstPercent,
      stayDaysIncluded: input.stayDaysIncluded,
      inclusions: input.inclusions,
      exclusions: input.exclusions,
      isActive: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.packages.unshift(pkg);
    persistDb(db);
    return pkg;
  },

  listIpdStays(session: SessionContext): IpdStayRecord[] {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    return filterTenantRecords(session, db.ipdStays).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  runPreDischargeAudit(session: SessionContext, stayId: string): PreDischargeAuditResult {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    const stay = db.ipdStays.find((s) => s.id === stayId && s.deletedAt === null);
    if (!stay) throw new NotFoundError('IPD stay record not found.');
    assertTenantScope(db, session, stay.tenantId, 'billing', stayId);

    const patCharges = db.charges.filter(
      (c) => c.tenantId === session.tenantId && c.patientId === stay.patientId && c.deletedAt === null
    );
    const leaks: PreDischargeLeakItem[] = [];

    // 1. Bed days vs Length of Stay
    const bedCharges = patCharges.filter((c) => c.sourceRef.startsWith(`ipd_bed:${stay.ipdNumber}`));
    const billedBedDays = bedCharges.reduce((s, c) => s + c.quantity, 0);
    if (billedBedDays < stay.expectedLosDays) {
      const missingDays = stay.expectedLosDays - billedBedDays;
      leaks.push({
        category: 'bed_days',
        title: `Missing Bed/Room Days (${missingDays} day(s))`,
        expectedDetail: `${stay.expectedLosDays} LOS days (${stay.wardName})`,
        billedDetail: `${billedBedDays} day(s) posted`,
        estimatedLeakPaise: missingDays * stay.dailyBedRatePaise,
        suggestedSourceRef: `ipd_bed:${stay.ipdNumber}:missing:${stay.expectedLosDays}`,
        suggestedServiceName: `${stay.wardName} Bed Charges (${stay.bedCode})`,
        suggestedQty: missingDays,
        suggestedUnitPricePaise: stay.dailyBedRatePaise,
      });
    }

    // 2. Drugs administered vs billed
    for (const d of stay.administeredDrugs) {
      const match = patCharges.find((c) => c.sourceRef === d.sourceRef);
      const billedQty = match?.quantity ?? 0;
      if (billedQty < d.qtyAdministered) {
        const diff = d.qtyAdministered - billedQty;
        leaks.push({
          category: 'drugs_administered',
          title: `Unbilled Ward Drug: ${d.drugName}`,
          expectedDetail: `${d.qtyAdministered} units administered on MAR`,
          billedDetail: `${billedQty} units charged`,
          estimatedLeakPaise: diff * d.unitPricePaise,
          suggestedSourceRef: d.sourceRef,
          suggestedServiceName: d.drugName,
          suggestedQty: diff,
          suggestedUnitPricePaise: d.unitPricePaise,
        });
      }
    }

    // 3. Consumables per procedure
    for (const proc of stay.performedProcedures) {
      for (const cons of proc.requiredConsumables) {
        const match = patCharges.find((c) => c.sourceRef === cons.sourceRef);
        const billedQty = match?.quantity ?? 0;
        if (billedQty < cons.qty) {
          const diff = cons.qty - billedQty;
          leaks.push({
            category: 'procedure_consumables',
            title: `Missing Procedure Consumable (${proc.procedureName}): ${cons.name}`,
            expectedDetail: `${cons.qty} kit(s) required for ${proc.procedureName}`,
            billedDetail: `${billedQty} kit(s) charged`,
            estimatedLeakPaise: diff * cons.unitPricePaise,
            suggestedSourceRef: cons.sourceRef,
            suggestedServiceName: cons.name,
            suggestedQty: diff,
            suggestedUnitPricePaise: cons.unitPricePaise,
          });
        }
      }
    }

    // 4. Investigations ordered vs billed
    for (const inv of stay.orderedInvestigations) {
      const match = patCharges.find((c) => c.sourceRef === inv.sourceRef);
      if (!match) {
        leaks.push({
          category: 'investigations',
          title: `Unbilled Investigation: ${inv.testName}`,
          expectedDetail: `Ordered in IPD stay ${stay.ipdNumber}`,
          billedDetail: `No charge event recorded`,
          estimatedLeakPaise: inv.unitPricePaise,
          suggestedSourceRef: inv.sourceRef,
          suggestedServiceName: inv.testName,
          suggestedQty: 1,
          suggestedUnitPricePaise: inv.unitPricePaise,
        });
      }
    }

    return {
      stayId: stay.id,
      ipdNumber: stay.ipdNumber,
      patientId: stay.patientId,
      patientName: stay.patientName,
      patientUhid: stay.patientUhid,
      losDays: stay.expectedLosDays,
      billedBedDays,
      leaks,
      totalEstimatedLeakPaise: leaks.reduce((s, l) => s + l.estimatedLeakPaise, 0),
      clean: leaks.length === 0,
    };
  },

  capturePreDischargeLeaks(session: SessionContext, stayId: string): number {
    const audit = this.runPreDischargeAudit(session, stayId);
    const db = getDb();
    const stay = db.ipdStays.find((s) => s.id === stayId);
    let posted = 0;
    for (const leak of audit.leaks) {
      billingApi.postCharge(session, {
        patientId: audit.patientId,
        sourceRef: leak.suggestedSourceRef,
        serviceName: leak.suggestedServiceName,
        category: leak.category === 'bed_days' ? 'room_bed' : leak.category === 'investigations' ? 'laboratory' : 'procedure',
        quantity: leak.suggestedQty,
        unitPricePaise: leak.suggestedUnitPricePaise,
        gstPercent: leak.category === 'drugs_administered' || leak.category === 'procedure_consumables' ? 12 : 0,
        description: `Pre-discharge leak recovery (${audit.ipdNumber}): ${leak.title}`,
        doctorId: stay?.doctorId,
        doctorName: stay?.doctorName,
      });
      posted += 1;
    }
    return posted;
  },

  listCashierClosings(session: SessionContext): CashierClosing[] {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    return filterTenantRecords(session, db.cashierClosings).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  submitCashierClosing(
    session: SessionContext,
    input: { closingDate: string; countedCashPaise: number; varianceNote?: string }
  ): CashierClosing {
    const db = getDb();
    requirePermission(db, session, 'billing.create', 'billing');
    const openPayments = filterTenantRecords(session, db.paymentRecords).filter(
      (p) => !p.cashierClosingId && p.collectedAt.slice(0, 10) <= input.closingDate
    );

    let expectedCash = 0;
    let upi = 0;
    let card = 0;
    let cheque = 0;
    for (const p of openPayments) {
      for (const sp of p.splits) {
        if (sp.mode === 'cash') expectedCash += sp.amountPaise;
        else if (sp.mode === 'upi') upi += sp.amountPaise;
        else if (sp.mode === 'card') card += sp.amountPaise;
        else if (sp.mode === 'cheque') cheque += sp.amountPaise;
      }
    }

    const refundsCash = filterTenantRecords(session, db.refundRequests)
      .filter((r) => r.status === 'approved' && r.mode === 'cash' && (r.approvedAt ?? r.requestedAt).slice(0, 10) === input.closingDate)
      .reduce((s, r) => s + r.amountPaise, 0);

    const netExpectedCash = Math.max(0, expectedCash - refundsCash);
    const variancePaise = input.countedCashPaise - netExpectedCash;
    if (variancePaise !== 0 && (!input.varianceNote || input.varianceNote.trim().length < 5)) {
      throw new ValidationError('Variance explanation (min 5 chars) is required when counted cash differs from expected cash.');
    }

    const ts = nowISO();
    const closingNumber = allocateNumber(db, session.tenantId, session.branchId, 'cashier_close', session.userId);
    const closing: CashierClosing = {
      id: generateId('cls'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      closingNumber,
      closingDate: input.closingDate,
      cashierId: session.userId,
      cashierName: session.userName,
      expectedCashPaise: netExpectedCash,
      countedCashPaise: input.countedCashPaise,
      variancePaise,
      upiTotalPaise: upi,
      cardTotalPaise: card,
      chequeTotalPaise: cheque,
      refundsCashPaise: refundsCash,
      receiptCount: openPayments.length,
      varianceNote: input.varianceNote?.trim(),
      status: 'submitted',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    for (const p of openPayments) {
      p.cashierClosingId = closing.id;
    }
    db.cashierClosings.unshift(closing);
    recordAudit(db, session, {
      action: 'create',
      resource: 'billing',
      recordId: closing.id,
      summary: `Submitted Cashier Closing ${closingNumber} (Variance: ₹${(variancePaise / 100).toFixed(2)})`,
    });
    persistDb(db);
    return closing;
  },

  approveCashierClosing(session: SessionContext, closingId: string, approve = true): CashierClosing {
    const db = getDb();
    requirePermission(db, session, 'billing.approve', 'billing');
    const cls = db.cashierClosings.find((c) => c.id === closingId && c.deletedAt === null);
    if (!cls) throw new NotFoundError('Cashier closing not found.');
    assertTenantScope(db, session, cls.tenantId, 'billing', closingId);
    if (cls.cashierId === session.userId) {
      throw new ForbiddenError('Cashier closing lock requires approval by a different supervisor.');
    }
    const ts = nowISO();
    cls.status = approve ? 'approved_locked' : 'rejected';
    cls.approvedBy = session.userId;
    cls.approvedByName = session.userName;
    cls.approvedAt = ts;
    cls.updatedAt = ts;
    recordAudit(db, session, {
      action: 'approve',
      resource: 'billing',
      recordId: cls.id,
      summary: `Cashier Closing ${cls.closingNumber} ${cls.status}`,
    });
    persistDb(db);
    return cls;
  },

  getPatientLedger(session: SessionContext, patientId: string) {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    const bills = filterTenantRecords(session, db.billingDocuments).filter((b) => b.patientId === patientId);
    const payments = filterTenantRecords(session, db.paymentRecords).filter((p) => p.patientId === patientId);
    const creditNotes = filterTenantRecords(session, db.creditNotes).filter((c) => c.patientId === patientId);
    const refunds = filterTenantRecords(session, db.refundRequests).filter(
      (r) => r.patientId === patientId && r.status === 'approved'
    );

    const entries = [
      ...bills.map((b) => ({
        date: b.billedAt,
        ref: b.billNumber,
        type: 'Bill Issued',
        debitPaise: b.netPayablePaise,
        creditPaise: 0,
      })),
      ...payments.map((p) => ({
        date: p.collectedAt,
        ref: p.receiptNumber,
        type: p.kind === 'advance_deposit' ? 'Advance Deposit' : 'Payment Receipt',
        debitPaise: 0,
        creditPaise: p.totalAmountPaise,
      })),
      ...creditNotes.map((cn) => ({
        date: cn.issuedAt,
        ref: cn.creditNoteNumber,
        type: `Credit Note (${cn.billNumber})`,
        debitPaise: 0,
        creditPaise: cn.amountPaise,
      })),
      ...refunds.map((r) => ({
        date: r.approvedAt ?? r.requestedAt,
        ref: r.refundNumber,
        type: 'Refund Paid',
        debitPaise: r.amountPaise,
        creditPaise: 0,
      })),
    ].sort((a, b) => a.date.localeCompare(b.date));

    let running = 0;
    const rows = entries.map((e) => {
      running += e.debitPaise - e.creditPaise;
      return { ...e, balancePaise: running };
    });

    return { rows, netBalancePaise: running };
  },

  getReceivablesAgeing(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    const openBills = filterTenantRecords(session, db.billingDocuments).filter(
      (b) => b.status !== 'cancelled_by_credit_note' && b.balanceDuePaise > 0
    );
    const now = Date.now();
    const buckets = { d0_30: 0, d31_60: 0, d61_90: 0, d90Plus: 0, total: 0 };
    const items = openBills.map((b) => {
      const ageDays = Math.max(0, Math.floor((now - new Date(b.billedAt).getTime()) / 86400000));
      if (ageDays <= 30) buckets.d0_30 += b.balanceDuePaise;
      else if (ageDays <= 60) buckets.d31_60 += b.balanceDuePaise;
      else if (ageDays <= 90) buckets.d61_90 += b.balanceDuePaise;
      else buckets.d90Plus += b.balanceDuePaise;
      buckets.total += b.balanceDuePaise;
      return { bill: b, ageDays };
    });
    return { buckets, items };
  },

  getDoctorRevenueReport(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'billing.view', 'billing');
    const activeBills = filterTenantRecords(session, db.billingDocuments).filter(
      (b) => b.status !== 'cancelled_by_credit_note'
    );
    const map = new Map<string, { doctorName: string; billLineCount: number; netRevenuePaise: number }>();
    for (const b of activeBills) {
      for (const ln of b.lines) {
        if (!ln.doctorName) continue;
        const key = ln.doctorId ?? ln.doctorName;
        const cur = map.get(key) ?? { doctorName: ln.doctorName, billLineCount: 0, netRevenuePaise: 0 };
        cur.billLineCount += 1;
        cur.netRevenuePaise += ln.lineTotalPaise;
        map.set(key, cur);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.netRevenuePaise - a.netRevenuePaise);
  },

  exportAccountingCsv(session: SessionContext): string {
    const db = getDb();
    requirePermission(db, session, 'billing.export', 'billing');
    const bills = filterTenantRecords(session, db.billingDocuments);
    const cns = filterTenantRecords(session, db.creditNotes);
    const rows: string[] = [
      'DocType,DocNumber,Date,UHID,Patient,PayerClass,TaxableINR,GST_INR,TotalINR,PaidINR,BalanceINR,Status',
      ...bills.map((b) =>
        [
          b.seriesType.toUpperCase(),
          b.billNumber,
          b.billedAt.slice(0, 10),
          b.patientUhid,
          `"${b.patientName}"`,
          b.payerClass,
          (b.taxablePaise / 100).toFixed(2),
          (b.gstPaise / 100).toFixed(2),
          (b.netPayablePaise / 100).toFixed(2),
          (b.paidPaise / 100).toFixed(2),
          (b.balanceDuePaise / 100).toFixed(2),
          b.status,
        ].join(',')
      ),
      ...cns.map((c) =>
        [
          'CREDIT_NOTE',
          c.creditNoteNumber,
          c.issuedAt.slice(0, 10),
          c.patientUhid,
          `"${c.patientName}"`,
          'adjustment',
          `-${(c.amountPaise / 100).toFixed(2)}`,
          '0.00',
          `-${(c.amountPaise / 100).toFixed(2)}`,
          '0.00',
          '0.00',
          'issued',
        ].join(',')
      ),
    ];
    recordAudit(db, session, {
      action: 'export',
      resource: 'billing',
      recordId: session.branchId,
      summary: `Exported accounting CSV (${bills.length} bills, ${cns.length} credit notes)`,
    });
    persistDb(db);
    return rows.join('\n');
  },
};
