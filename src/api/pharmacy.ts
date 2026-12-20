import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Charge } from '../types/opd';
import type {
  FormularyDrug,
  NarcoticRegisterEntry,
  PharmacyDispense,
  PharmacyDispenseItem,
  PharmacyReturn,
  StockBatch,
  StockLocation,
} from '../types/pharmacy';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { nowISO } from '../utils/format';

function daysUntil(expiryDate: string): number {
  const diff = new Date(expiryDate).getTime() - Date.now();
  return Math.ceil(diff / 86400000);
}

export const pharmacyApi = {
  listFormulary(session: SessionContext): FormularyDrug[] {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.view', 'pharmacy');
    return filterTenantRecords(session, db.formularyDrugs).sort((a, b) => a.brandName.localeCompare(b.brandName));
  },

  saveFormularyDrug(
    session: SessionContext,
    input: Omit<FormularyDrug, 'id' | 'tenantId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'version' | 'deletedAt' | 'unitMrpPaise'>
  ): FormularyDrug {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.create', 'pharmacy');
    const ts = nowISO();
    const drug: FormularyDrug = {
      ...input,
      id: generateId('fd'),
      tenantId: session.tenantId,
      unitMrpPaise: Math.max(1, Math.round(input.mrpPaise / Math.max(1, input.unitsPerPack))),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.formularyDrugs.unshift(drug);
    persistDb(db);
    return drug;
  },

  updateFormularyDrug(
    session: SessionContext,
    drugId: string,
    patch: Partial<Omit<FormularyDrug, 'id' | 'tenantId' | 'createdAt' | 'createdBy' | 'version' | 'deletedAt'>>
  ): FormularyDrug {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.update', 'pharmacy');
    const drug = db.formularyDrugs.find((d) => d.id === drugId && d.deletedAt === null);
    if (!drug) throw new NotFoundError('Formulary drug not found.');
    assertTenantScope(db, session, drug.tenantId, 'pharmacy', drug.id);
    Object.assign(drug, patch);
    if (patch.mrpPaise !== undefined || patch.unitsPerPack !== undefined) {
      drug.unitMrpPaise = Math.max(1, Math.round(drug.mrpPaise / Math.max(1, drug.unitsPerPack)));
    }
    drug.updatedAt = nowISO();
    drug.updatedBy = session.userId;
    drug.version += 1;
    recordAudit(db, session, {
      action: 'update',
      resource: 'pharmacy',
      recordId: drug.id,
      summary: `Updated formulary drug ${drug.code} (${drug.brandName})`,
    });
    persistDb(db);
    return drug;
  },

  getLetterhead(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.view', 'pharmacy');
    return db.hospitals.find(
      (h) => h.tenantId === session.tenantId && h.id === session.hospitalId && h.deletedAt === null
    )?.letterhead;
  },

  listPharmacyVendors(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.view', 'pharmacy');
    return filterTenantRecords(session, db.vendors).sort((a, b) => a.name.localeCompare(b.name));
  },

  savePharmacyVendor(
    session: SessionContext,
    input: {
      id?: string;
      code: string;
      name: string;
      gstin: string;
      drugLicenseNo: string;
      contactPerson: string;
      phone: string;
      email: string;
      city: string;
      paymentTermsDays: number;
    }
  ) {
    const db = getDb();
    requirePermission(db, session, input.id ? 'pharmacy.update' : 'pharmacy.create', 'pharmacy');
    if (!input.name.trim() || !input.gstin.trim()) {
      throw new ValidationError('Vendor name and GSTIN are required.');
    }
    const ts = nowISO();
    if (input.id) {
      const existing = db.vendors.find((v) => v.id === input.id && v.deletedAt === null);
      if (!existing) throw new NotFoundError('Vendor not found.');
      assertTenantScope(db, session, existing.tenantId, 'store', existing.id);
      Object.assign(existing, {
        ...input,
        code: input.code.trim().toUpperCase(),
        name: input.name.trim(),
        updatedAt: ts,
        updatedBy: session.userId,
        version: existing.version + 1,
      });
      persistDb(db);
      return existing;
    }
    const vendor = {
      ...input,
      id: generateId('vnd'),
      tenantId: session.tenantId,
      code: input.code.trim().toUpperCase() || `VND-${Date.now().toString().slice(-4)}`,
      name: input.name.trim(),
      isActive: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.vendors.unshift(vendor);
    recordAudit(db, session, {
      action: 'create',
      resource: 'store',
      recordId: vendor.id,
      summary: `Added pharmacy vendor ${vendor.name} (${vendor.gstin})`,
    });
    persistDb(db);
    return vendor;
  },

  receivePharmacyStock(
    session: SessionContext,
    input: {
      drugId: string;
      batchNumber: string;
      expiryDate: string;
      qtyAdded: number;
      purchaseRatePaise: number;
      mrpPaise: number;
      gstPercent?: number;
      vendorName?: string;
      invoiceNumber?: string;
    }
  ): StockBatch {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.create', 'pharmacy');
    if (input.qtyAdded <= 0) {
      throw new ValidationError('Received quantity must be greater than zero.');
    }
    if (!input.batchNumber.trim()) {
      throw new ValidationError('Batch number is required.');
    }
    const today = new Date().toISOString().slice(0, 10);
    if (!input.expiryDate || input.expiryDate <= today) {
      throw new ValidationError('Expiry date must be in the future.');
    }

    const drug = db.formularyDrugs.find((d) => d.id === input.drugId && d.deletedAt === null);
    if (!drug) throw new NotFoundError('Formulary drug not found.');
    assertTenantScope(db, session, drug.tenantId, 'pharmacy', drug.id);

    const ts = nowISO();
    const normBatch = input.batchNumber.trim().toUpperCase();
    let batch = db.stockBatches.find(
      (b) =>
        b.tenantId === session.tenantId &&
        b.location === 'pharmacy' &&
        b.drugId === drug.id &&
        b.batchNumber.trim().toUpperCase() === normBatch &&
        b.deletedAt === null
    );

    if (batch) {
      batch.qtyAvailable += input.qtyAdded;
      batch.expiryDate = input.expiryDate;
      batch.purchaseRatePaise = input.purchaseRatePaise;
      batch.mrpPaise = input.mrpPaise;
      batch.updatedAt = ts;
      batch.updatedBy = session.userId;
      batch.version += 1;
    } else {
      batch = {
        id: generateId('bat'),
        tenantId: session.tenantId,
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        location: 'pharmacy',
        itemType: 'drug',
        drugId: drug.id,
        itemCode: drug.code,
        itemName: drug.brandName,
        batchNumber: normBatch,
        expiryDate: input.expiryDate,
        purchaseRatePaise: input.purchaseRatePaise,
        mrpPaise: input.mrpPaise,
        gstPercent: input.gstPercent ?? drug.gstPercent,
        qtyAvailable: input.qtyAdded,
        grnId: input.invoiceNumber?.trim() || undefined,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.stockBatches.unshift(batch);
    }

    if (drug.scheduleClass === 'H1' || drug.scheduleClass === 'X_Narcotic') {
      const priorEntries = db.narcoticRegister.filter(
        (n) => n.tenantId === session.tenantId && n.drugId === drug.id && n.batchNumber === normBatch
      );
      const opening = priorEntries.length > 0 ? priorEntries[0].closingBalance : 0;
      db.narcoticRegister.unshift({
        id: generateId('narc'),
        tenantId: session.tenantId,
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        drugId: drug.id,
        drugName: drug.brandName,
        scheduleClass: drug.scheduleClass,
        batchNumber: normBatch,
        entryType: 'receipt',
        refNumber: input.invoiceNumber?.trim() || `GRN-${normBatch}`,
        patientOrVendorName: input.vendorName?.trim() || 'Direct Stock Receipt',
        openingBalance: opening,
        qtyIn: input.qtyAdded,
        qtyOut: 0,
        closingBalance: opening + input.qtyAdded,
        makerId: session.userId,
        makerName: session.userName,
        madeAt: ts,
        checkerStatus: 'pending_verification',
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
    }

    recordAudit(db, session, {
      action: 'create',
      resource: 'pharmacy',
      recordId: batch.id,
      summary: `Received +${input.qtyAdded} units of ${drug.brandName} [Batch ${normBatch}, Inv: ${input.invoiceNumber || 'Direct'}]`,
    });
    persistDb(db);
    return batch;
  },

  listBatches(session: SessionContext, location?: StockLocation): StockBatch[] {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.view', 'pharmacy');
    return filterTenantRecords(session, db.stockBatches)
      .filter((b) => (location ? b.location === location : true))
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  },

  getStockAlerts(session: SessionContext) {
    const batches = this.listBatches(session, 'pharmacy').filter((b) => b.qtyAvailable > 0);
    const formulary = this.listFormulary(session);

    const expired = batches.filter((b) => daysUntil(b.expiryDate) <= 0);
    const expiring30 = batches.filter((b) => {
      const d = daysUntil(b.expiryDate);
      return d > 0 && d <= 30;
    });
    const expiring60 = batches.filter((b) => {
      const d = daysUntil(b.expiryDate);
      return d > 30 && d <= 60;
    });
    const expiring90 = batches.filter((b) => {
      const d = daysUntil(b.expiryDate);
      return d > 60 && d <= 90;
    });

    const today = new Date().toISOString().slice(0, 10);
    const lowStock = formulary
      .map((drug) => {
        const avail = batches
          .filter((b) => b.drugId === drug.id && b.expiryDate > today)
          .reduce((sum, b) => sum + b.qtyAvailable, 0);
        return { drug, qtyAvailable: avail };
      })
      .filter((x) => x.qtyAvailable <= x.drug.reorderLevelUnits);

    return { expired, expiring30, expiring60, expiring90, lowStock };
  },

  listSignedPrescriptions(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.view', 'pharmacy');
    return filterTenantRecords(session, db.prescriptions)
      .filter((rx) => rx.status === 'signed')
      .sort((a, b) => (b.signedAt ?? b.createdAt).localeCompare(a.signedAt ?? a.createdAt));
  },

  getDispensedQtyForPrescription(session: SessionContext, prescriptionId: string): Record<string, number> {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.view', 'pharmacy');
    const dispenses = filterTenantRecords(session, db.pharmacyDispenses).filter(
      (d) => d.prescriptionId === prescriptionId && d.status !== 'returned'
    );
    const totals: Record<string, number> = {};
    for (const d of dispenses) {
      for (const it of d.items) {
        const key = it.genericName.toLowerCase();
        totals[key] = (totals[key] ?? 0) + it.dispensedQty;
      }
    }
    return totals;
  },

  listDispenses(session: SessionContext): PharmacyDispense[] {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.view', 'pharmacy');
    return filterTenantRecords(session, db.pharmacyDispenses).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  listReturns(session: SessionContext): PharmacyReturn[] {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.view', 'pharmacy');
    return filterTenantRecords(session, db.pharmacyReturns).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  _allocateFefo(
    db: ReturnType<typeof getDb>,
    session: SessionContext,
    drug: FormularyDrug,
    qtyNeeded: number,
    opts: {
      prescribedQty?: number;
      substitutedFromDrugName?: string;
      refNumber: string;
      patientName: string;
      prescriberName?: string;
    }
  ): PharmacyDispenseItem[] {
    if (qtyNeeded <= 0) {
      throw new ValidationError('Dispense quantity must be greater than zero.');
    }
    const today = new Date().toISOString().slice(0, 10);
    const eligible = db.stockBatches
      .filter(
        (b) =>
          b.tenantId === session.tenantId &&
          b.location === 'pharmacy' &&
          b.drugId === drug.id &&
          b.qtyAvailable > 0 &&
          b.expiryDate > today &&
          b.deletedAt === null
      )
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));

    const totalAvail = eligible.reduce((sum, b) => sum + b.qtyAvailable, 0);
    if (totalAvail < qtyNeeded) {
      throw new ValidationError(
        `Insufficient non-expired stock for ${drug.brandName} (requested ${qtyNeeded}, available ${totalAvail}). Negative stock is blocked.`
      );
    }

    const allocated: PharmacyDispenseItem[] = [];
    let remaining = qtyNeeded;
    const ts = nowISO();

    for (const batch of eligible) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, batch.qtyAvailable);
      const openingBal = db.stockBatches
        .filter((b) => b.tenantId === session.tenantId && b.location === 'pharmacy' && b.drugId === drug.id && b.batchNumber === batch.batchNumber)
        .reduce((s, b) => s + b.qtyAvailable, 0);

      batch.qtyAvailable -= take;
      batch.version += 1;
      batch.updatedAt = ts;
      batch.updatedBy = session.userId;
      remaining -= take;

      const lineTotalPaise = take * batch.mrpPaise;
      allocated.push({
        drugId: drug.id,
        genericName: drug.genericName,
        brandName: drug.brandName,
        scheduleClass: drug.scheduleClass,
        batchId: batch.id,
        batchNumber: batch.batchNumber,
        expiryDate: batch.expiryDate,
        prescribedQty: opts.prescribedQty,
        dispensedQty: take,
        substitutedFromDrugName: opts.substitutedFromDrugName,
        unitPricePaise: batch.mrpPaise,
        gstPercent: drug.gstPercent,
        lineTotalPaise,
      });

      if (drug.scheduleClass === 'H1' || drug.scheduleClass === 'X_Narcotic') {
        const entry: NarcoticRegisterEntry = {
          id: generateId('narc'),
          tenantId: session.tenantId,
          hospitalId: session.hospitalId,
          branchId: session.branchId,
          drugId: drug.id,
          drugName: drug.brandName,
          scheduleClass: drug.scheduleClass,
          batchNumber: batch.batchNumber,
          entryType: 'dispense',
          refNumber: opts.refNumber,
          patientOrVendorName: opts.patientName,
          prescriberName: opts.prescriberName,
          openingBalance: openingBal,
          qtyIn: 0,
          qtyOut: take,
          closingBalance: openingBal - take,
          makerId: session.userId,
          makerName: session.userName,
          madeAt: ts,
          checkerStatus: 'pending_verification',
          createdAt: ts,
          createdBy: session.userId,
          updatedAt: ts,
          updatedBy: session.userId,
          version: 1,
          deletedAt: null,
        };
        db.narcoticRegister.unshift(entry);
      }
    }

    return allocated;
  },

  dispenseFromPrescription(
    session: SessionContext,
    input: {
      prescriptionId: string;
      lines: {
        formularyDrugId: string;
        qty: number;
        prescribedQty?: number;
        substitutedFromDrugName?: string;
      }[];
      isPartial?: boolean;
    }
  ): PharmacyDispense {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.create', 'pharmacy');
    const rx = db.prescriptions.find((p) => p.id === input.prescriptionId && p.deletedAt === null);
    if (!rx) throw new NotFoundError('Prescription not found.');
    assertTenantScope(db, session, rx.tenantId, 'prescriptions', rx.id);
    if (rx.status !== 'signed') {
      throw new ForbiddenError('Only signed prescriptions can be dispensed.');
    }
    if (input.lines.length === 0) {
      throw new ValidationError('Select at least one medicine to dispense.');
    }

    const patient = db.patients.find((p) => p.id === rx.patientId);
    const ts = nowISO();
    const dispId = generateId('disp');
    const seq = db.pharmacyDispenses.filter((d) => d.tenantId === session.tenantId).length + 1;
    const branch = db.branches.find((b) => b.id === session.branchId);
    const dispenseNumber = `PHM-${branch?.code ?? 'HMS'}/2026-27/${String(seq).padStart(5, '0')}`;

    const items: PharmacyDispenseItem[] = [];
    for (const ln of input.lines) {
      if (ln.qty <= 0) continue;
      const drug = db.formularyDrugs.find((d) => d.id === ln.formularyDrugId && d.tenantId === session.tenantId);
      if (!drug) throw new NotFoundError('Formulary drug not found.');

      if (ln.substitutedFromDrugName && !drug.allowGenericSubstitution) {
        throw new ForbiddenError(`Generic substitution is disallowed for ${drug.brandName}.`);
      }

      const batchItems = this._allocateFefo(db, session, drug, ln.qty, {
        prescribedQty: ln.prescribedQty,
        substitutedFromDrugName: ln.substitutedFromDrugName,
        refNumber: dispenseNumber,
        patientName: `${rx.patientName} (${rx.patientUhid})`,
        prescriberName: rx.doctorName,
      });
      items.push(...batchItems);
    }

    if (items.length === 0) {
      throw new ValidationError('Enter a positive dispense quantity.');
    }

    const totalPaise = items.reduce((s, it) => s + it.lineTotalPaise, 0);
    const gstPaise = items.reduce(
      (s, it) => s + Math.round((it.lineTotalPaise * it.gstPercent) / (100 + it.gstPercent)),
      0
    );
    const subtotalPaise = totalPaise - gstPaise;
    const sourceRef = `rx_dispense:${dispId}`;

    const charge: Charge = {
      id: generateId('chg'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      patientId: rx.patientId,
      appointmentId: rx.appointmentId,
      sourceRef,
      serviceId: 'srv-pharmacy-dispense',
      serviceName: `Pharmacy Dispense (${dispenseNumber})`,
      priceList: patient?.payerClass ?? 'cash',
      quantity: 1,
      unitPricePaise: totalPaise,
      gstPercent: 0,
      totalPaise,
      description: `Rx ${rx.rxNumber} — ${items.length} line(s) incl. GST`,
      status: 'unbilled',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.charges.unshift(charge);

    const dispense: PharmacyDispense = {
      id: dispId,
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      dispenseNumber,
      saleType: 'prescription',
      prescriptionId: rx.id,
      rxNumber: rx.rxNumber,
      patientId: rx.patientId,
      patientName: rx.patientName,
      patientUhid: rx.patientUhid,
      prescriberName: rx.doctorName,
      status: input.isPartial ? 'partially_dispensed' : 'dispensed',
      items,
      subtotalPaise,
      gstPaise,
      totalPaise,
      chargeId: charge.id,
      sourceRef,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.pharmacyDispenses.unshift(dispense);

    recordAudit(db, session, {
      action: 'create',
      resource: 'pharmacy',
      recordId: dispense.id,
      summary: `Dispensed ${dispenseNumber} against ${rx.rxNumber} (${items.length} batch lines, ₹${(totalPaise / 100).toFixed(2)})`,
    });
    persistDb(db);
    return dispense;
  },

  counterSale(
    session: SessionContext,
    input: {
      patientName: string;
      patientId?: string;
      lines: { formularyDrugId: string; qty: number }[];
    }
  ): PharmacyDispense {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.create', 'pharmacy');
    if (!input.patientName.trim()) throw new ValidationError('Customer/patient name is required.');
    if (input.lines.length === 0) throw new ValidationError('Add at least one OTC/counter item.');

    const ts = nowISO();
    const dispId = generateId('disp');
    const seq = db.pharmacyDispenses.filter((d) => d.tenantId === session.tenantId).length + 1;
    const branch = db.branches.find((b) => b.id === session.branchId);
    const dispenseNumber = `OTC-${branch?.code ?? 'HMS'}/2026-27/${String(seq).padStart(5, '0')}`;

    const items: PharmacyDispenseItem[] = [];
    for (const ln of input.lines) {
      const drug = db.formularyDrugs.find((d) => d.id === ln.formularyDrugId && d.tenantId === session.tenantId);
      if (!drug) throw new NotFoundError('Drug not found.');
      if (drug.scheduleClass === 'H1' || drug.scheduleClass === 'X_Narcotic') {
        throw new ForbiddenError(`Schedule ${drug.scheduleClass} drug (${drug.brandName}) cannot be sold over-the-counter without a signed Rx.`);
      }
      items.push(
        ...this._allocateFefo(db, session, drug, ln.qty, {
          refNumber: dispenseNumber,
          patientName: input.patientName.trim(),
        })
      );
    }

    const totalPaise = items.reduce((s, it) => s + it.lineTotalPaise, 0);
    const gstPaise = items.reduce((s, it) => s + Math.round((it.lineTotalPaise * it.gstPercent) / (100 + it.gstPercent)), 0);
    const sourceRef = `otc_dispense:${dispId}`;

    let chargeId: string | undefined;
    if (input.patientId) {
      const pat = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
      if (!pat) throw new NotFoundError('Patient not found.');
      assertTenantScope(db, session, pat.tenantId, 'patients', pat.id);
      const chg: Charge = {
        id: generateId('chg'),
        tenantId: session.tenantId,
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        patientId: pat.id,
        sourceRef,
        serviceId: 'srv-pharmacy-otc',
        serviceName: `Pharmacy Counter Sale (${dispenseNumber})`,
        priceList: 'cash',
        quantity: 1,
        unitPricePaise: totalPaise,
        gstPercent: 0,
        totalPaise,
        description: `Counter Sale ${dispenseNumber}`,
        status: 'unbilled',
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.charges.unshift(chg);
      chargeId = chg.id;
    }

    const dispense: PharmacyDispense = {
      id: dispId,
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      dispenseNumber,
      saleType: 'counter_sale',
      patientId: input.patientId,
      patientName: input.patientName.trim(),
      status: 'dispensed',
      items,
      subtotalPaise: totalPaise - gstPaise,
      gstPaise,
      totalPaise,
      chargeId,
      sourceRef,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.pharmacyDispenses.unshift(dispense);
    recordAudit(db, session, {
      action: 'create',
      resource: 'pharmacy',
      recordId: dispense.id,
      summary: `Counter sale ${dispenseNumber} to ${dispense.patientName} (₹${(totalPaise / 100).toFixed(2)})`,
    });
    persistDb(db);
    return dispense;
  },

  processReturn(
    session: SessionContext,
    input: {
      dispenseId: string;
      reason: string;
      items: { batchId: string; drugId: string; qtyReturned: number }[];
    }
  ): PharmacyReturn {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.update', 'pharmacy');
    if (!input.reason || input.reason.trim().length < 5) {
      throw new ValidationError('Return reason (min 5 chars) is required.');
    }
    const disp = db.pharmacyDispenses.find((d) => d.id === input.dispenseId && d.deletedAt === null);
    if (!disp) throw new NotFoundError('Dispense record not found.');
    assertTenantScope(db, session, disp.tenantId, 'pharmacy', disp.id);
    if (disp.status === 'returned') {
      throw new ValidationError('This dispense has already been fully returned.');
    }

    const priorReturns = db.pharmacyReturns.filter(
      (r) => r.tenantId === session.tenantId && r.dispenseId === disp.id && r.deletedAt === null
    );
    const alreadyReturnedMap = new Map<string, number>();
    for (const pr of priorReturns) {
      for (const pri of pr.items) {
        const key = `${pri.batchId}:${pri.drugId}`;
        alreadyReturnedMap.set(key, (alreadyReturnedMap.get(key) ?? 0) + pri.qtyReturned);
      }
    }

    const ts = nowISO();
    const seq = db.pharmacyReturns.filter((r) => r.tenantId === session.tenantId).length + 1;
    const returnNumber = `RET/${String(seq).padStart(5, '0')}`;
    const retItems: PharmacyReturn['items'] = [];

    for (const ri of input.items) {
      if (ri.qtyReturned <= 0) continue;
      const dispItem = disp.items.find((it) => it.batchId === ri.batchId && it.drugId === ri.drugId);
      if (!dispItem) {
        throw new ValidationError('Return item does not belong to this dispense.');
      }
      const key = `${ri.batchId}:${ri.drugId}`;
      const priorQty = alreadyReturnedMap.get(key) ?? 0;
      if (priorQty + ri.qtyReturned > dispItem.dispensedQty) {
        throw new ValidationError(
          `Return quantity exceeds remaining returnable quantity (${dispItem.dispensedQty - priorQty} left).`
        );
      }
      alreadyReturnedMap.set(key, priorQty + ri.qtyReturned);
      const batch = db.stockBatches.find((b) => b.id === ri.batchId);
      const drug = db.formularyDrugs.find((d) => d.id === ri.drugId);
      if (batch) {
        const openingBal = db.stockBatches
          .filter((b) => b.tenantId === session.tenantId && b.location === 'pharmacy' && b.drugId === ri.drugId && b.batchNumber === batch.batchNumber)
          .reduce((s, b) => s + b.qtyAvailable, 0);
        batch.qtyAvailable += ri.qtyReturned;
        batch.updatedAt = ts;

        if (drug && (drug.scheduleClass === 'H1' || drug.scheduleClass === 'X_Narcotic')) {
          db.narcoticRegister.unshift({
            id: generateId('narc'),
            tenantId: session.tenantId,
            hospitalId: session.hospitalId,
            branchId: session.branchId,
            drugId: drug.id,
            drugName: drug.brandName,
            scheduleClass: drug.scheduleClass,
            batchNumber: batch.batchNumber,
            entryType: 'return',
            refNumber: returnNumber,
            patientOrVendorName: disp.patientName,
            openingBalance: openingBal,
            qtyIn: ri.qtyReturned,
            qtyOut: 0,
            closingBalance: openingBal + ri.qtyReturned,
            makerId: session.userId,
            makerName: session.userName,
            madeAt: ts,
            checkerStatus: 'pending_verification',
            createdAt: ts,
            createdBy: session.userId,
            updatedAt: ts,
            updatedBy: session.userId,
            version: 1,
            deletedAt: null,
          });
        }
      }
      retItems.push({
        batchId: ri.batchId,
        drugId: ri.drugId,
        brandName: dispItem.brandName,
        qtyReturned: ri.qtyReturned,
        refundPaise: ri.qtyReturned * dispItem.unitPricePaise,
      });
    }

    if (retItems.length === 0) throw new ValidationError('Enter return quantity > 0.');
    const totalRefundPaise = retItems.reduce((s, i) => s + i.refundPaise, 0);
    const fullyReturned = disp.items.every(
      (it) => (alreadyReturnedMap.get(`${it.batchId}:${it.drugId}`) ?? 0) >= it.dispensedQty
    );
    if (fullyReturned) {
      disp.status = 'returned';
    }
    disp.updatedAt = ts;

    const ret: PharmacyReturn = {
      id: generateId('pret'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      returnNumber,
      dispenseId: disp.id,
      dispenseNumber: disp.dispenseNumber,
      patientId: disp.patientId,
      patientName: disp.patientName,
      reason: input.reason.trim(),
      items: retItems,
      totalRefundPaise,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.pharmacyReturns.unshift(ret);
    recordAudit(db, session, {
      action: 'update',
      resource: 'pharmacy',
      recordId: ret.id,
      summary: `Pharmacy return ${returnNumber} on ${disp.dispenseNumber} (₹${(totalRefundPaise / 100).toFixed(2)})`,
      reason: input.reason.trim(),
    });
    persistDb(db);
    return ret;
  },

  listNarcoticRegister(session: SessionContext): NarcoticRegisterEntry[] {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.view', 'pharmacy');
    return filterTenantRecords(session, db.narcoticRegister).sort((a, b) => b.madeAt.localeCompare(a.madeAt));
  },

  verifyNarcoticEntry(
    session: SessionContext,
    entryId: string,
    decision: 'verified' | 'flagged',
    note?: string
  ): NarcoticRegisterEntry {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.approve', 'pharmacy');
    const entry = db.narcoticRegister.find((n) => n.id === entryId && n.deletedAt === null);
    if (!entry) throw new NotFoundError('Schedule H1/Narcotic entry not found.');
    assertTenantScope(db, session, entry.tenantId, 'pharmacy', entryId);

    if (entry.makerId === session.userId) {
      throw new ForbiddenError('Maker-checker violation: a different pharmacist/admin must verify this Schedule H1 / Narcotic register entry.');
    }

    const ts = nowISO();
    entry.checkerStatus = decision;
    entry.checkerId = session.userId;
    entry.checkerName = session.userName;
    entry.checkedAt = ts;
    entry.checkerNote = note?.trim();
    entry.version += 1;
    entry.updatedAt = ts;
    entry.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'pharmacy',
      recordId: entry.id,
      summary: `Schedule ${entry.scheduleClass} register entry ${entry.refNumber} ${decision} by checker`,
      reason: note,
    });
    persistDb(db);
    return entry;
  },

  getNarcoticReconciliation(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'pharmacy.view', 'pharmacy');
    const controlledDrugs = filterTenantRecords(session, db.formularyDrugs).filter(
      (d) => d.scheduleClass === 'H1' || d.scheduleClass === 'X_Narcotic'
    );
    const entries = filterTenantRecords(session, db.narcoticRegister);
    const batches = filterTenantRecords(session, db.stockBatches).filter((b) => b.location === 'pharmacy');

    return controlledDrugs.map((drug) => {
      const drugEntries = entries.filter((e) => e.drugId === drug.id);
      const totalIn = drugEntries.reduce((s, e) => s + e.qtyIn, 0);
      const totalOut = drugEntries.reduce((s, e) => s + e.qtyOut, 0);
      const ledgerBalance = totalIn - totalOut;
      const physicalStock = batches.filter((b) => b.drugId === drug.id).reduce((s, b) => s + b.qtyAvailable, 0);
      return {
        drugId: drug.id,
        drugName: drug.brandName,
        scheduleClass: drug.scheduleClass as 'H1' | 'X_Narcotic',
        totalIn,
        totalOut,
        ledgerBalance,
        physicalStock,
        reconciled: ledgerBalance === physicalStock,
        pendingCheckerCount: drugEntries.filter((e) => e.checkerStatus === 'pending_verification').length,
      };
    });
  },
};
