import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { StockBatch, StockLocation } from '../types/pharmacy';
import type {
  DepartmentIndent,
  GoodsReceiptNote,
  PurchaseOrder,
  StockAdjustment,
  StockTake,
  StoreItem,
  StoreItemCategory,
  Vendor,
} from '../types/store';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { assertTransition, INDENT_TRANSITIONS, PO_TRANSITIONS } from '../utils/stateMachine';
import { nowISO } from '../utils/format';

const VALID_STORE_CATEGORIES = new Set<StoreItemCategory>([
  'Medicine',
  'Surgical',
  'Laboratory',
  'Consumable',
  'Implant',
  'Equipment',
  'Other',
  'drug',
  'lab_reagent',
  'surgical_consumable',
  'general',
]);

export const storeApi = {
  listVendors(session: SessionContext): Vendor[] {
    const db = getDb();
    requirePermission(db, session, 'store.view', 'store');
    return filterTenantRecords(session, db.vendors).sort((a, b) => a.name.localeCompare(b.name));
  },

  createVendor(
    session: SessionContext,
    input: { code: string; name: string; gstin: string; drugLicenseNo: string; contactPerson: string; phone: string; email: string; city: string; paymentTermsDays: number }
  ): Vendor {
    const db = getDb();
    requirePermission(db, session, 'store.create', 'store');
    if (!input.name.trim() || !input.gstin.trim()) {
      throw new ValidationError('Vendor name and GSTIN are required.');
    }
    const ts = nowISO();
    const vendor: Vendor = {
      ...input,
      id: generateId('vnd'),
      tenantId: session.tenantId,
      code: input.code.trim().toUpperCase(),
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
    persistDb(db);
    return vendor;
  },

  listItems(session: SessionContext, opts?: { activeOnly?: boolean }): StoreItem[] {
    const db = getDb();
    requirePermission(db, session, 'store.view', 'store');
    return filterTenantRecords(session, db.storeItems)
      .filter((item) => !item.hospitalId || !session.hospitalId || item.hospitalId === session.hospitalId)
      .filter((item) => (opts?.activeOnly ? item.isActive !== false : true))
      .sort((a, b) => a.name.localeCompare(b.name));
  },

  createItem(
    session: SessionContext,
    input: {
      code: string;
      name: string;
      category: StoreItemCategory;
      unit: string;
      manufacturer?: string;
      reorderLevel?: number;
      gstPercent?: number;
      isActive?: boolean;
      linkedDrugId?: string;
    }
  ): StoreItem {
    const db = getDb();
    requirePermission(db, session, 'store.create', 'store');
    const code = String(input.code || '').trim().toUpperCase();
    const name = String(input.name || '').trim();
    const unit = String(input.unit || '').trim();
    if (!code) throw new ValidationError('Item Code is required.');
    if (!name) throw new ValidationError('Item Name is required.');
    if (!unit) throw new ValidationError('Unit is required.');
    if (!VALID_STORE_CATEGORIES.has(input.category)) {
      throw new ValidationError('Select a valid Store Item category.');
    }
    const reorderLevel = Number(input.reorderLevel ?? 0);
    if (!Number.isFinite(reorderLevel) || reorderLevel < 0) {
      throw new ValidationError('Reorder level must be 0 or greater.');
    }
    const gstPercent = input.gstPercent === undefined ? 12 : Number(input.gstPercent);
    if (!Number.isFinite(gstPercent) || gstPercent < 0 || gstPercent > 28) {
      throw new ValidationError('GST % must be between 0 and 28.');
    }

    const dup = db.storeItems.find(
      (s) =>
        s.deletedAt === null &&
        s.tenantId === session.tenantId &&
        (!s.hospitalId || !session.hospitalId || s.hospitalId === session.hospitalId) &&
        s.code.trim().toUpperCase() === code
    );
    if (dup) {
      throw new ValidationError(`Store Item code "${code}" already exists in this hospital.`);
    }

    const ts = nowISO();
    const item: StoreItem = {
      id: generateId('si'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId || undefined,
      code,
      name,
      category: input.category,
      unit,
      manufacturer: input.manufacturer?.trim() || undefined,
      reorderLevel: Math.round(reorderLevel),
      gstPercent,
      isActive: input.isActive !== false,
      linkedDrugId: input.linkedDrugId || undefined,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.storeItems.unshift(item);
    recordAudit(db, session, {
      action: 'create',
      resource: 'store',
      recordId: item.id,
      summary: `Created store item ${item.code} (${item.name}, ${item.category}, ${item.unit}, ${item.isActive ? 'active' : 'inactive'})`,
    });
    persistDb(db);
    return item;
  },

  updateItem(
    session: SessionContext,
    itemId: string,
    patch: {
      code?: string;
      name?: string;
      category?: StoreItemCategory;
      unit?: string;
      manufacturer?: string;
      reorderLevel?: number;
      gstPercent?: number;
      isActive?: boolean;
    }
  ): StoreItem {
    const db = getDb();
    requirePermission(db, session, 'store.update', 'store');
    const item = db.storeItems.find((s) => s.id === itemId && s.deletedAt === null);
    if (!item) throw new NotFoundError('Store item not found.');
    assertTenantScope(db, session, item.tenantId, 'store', itemId);
    if (item.hospitalId && session.hospitalId && item.hospitalId !== session.hospitalId) {
      throw new NotFoundError('Store item not found in this hospital.');
    }

    if (patch.code !== undefined) {
      const nextCode = patch.code.trim().toUpperCase();
      if (!nextCode) throw new ValidationError('Item Code is required.');
      const dup = db.storeItems.find(
        (s) =>
          s.id !== item.id &&
          s.deletedAt === null &&
          s.tenantId === session.tenantId &&
          (!s.hospitalId || !session.hospitalId || s.hospitalId === session.hospitalId) &&
          s.code.trim().toUpperCase() === nextCode
      );
      if (dup) throw new ValidationError(`Store Item code "${nextCode}" already exists in this hospital.`);
      item.code = nextCode;
    }
    if (patch.name !== undefined) {
      const nextName = patch.name.trim();
      if (!nextName) throw new ValidationError('Item Name is required.');
      item.name = nextName;
    }
    if (patch.category !== undefined) {
      if (!VALID_STORE_CATEGORIES.has(patch.category)) {
        throw new ValidationError('Select a valid Store Item category.');
      }
      item.category = patch.category;
    }
    if (patch.unit !== undefined) {
      const nextUnit = patch.unit.trim();
      if (!nextUnit) throw new ValidationError('Unit is required.');
      item.unit = nextUnit;
    }
    if (patch.manufacturer !== undefined) {
      item.manufacturer = patch.manufacturer.trim() || undefined;
    }
    if (patch.reorderLevel !== undefined) {
      const rl = Number(patch.reorderLevel);
      if (!Number.isFinite(rl) || rl < 0) throw new ValidationError('Reorder level must be 0 or greater.');
      item.reorderLevel = Math.round(rl);
    }
    if (patch.gstPercent !== undefined) {
      const gst = Number(patch.gstPercent);
      if (!Number.isFinite(gst) || gst < 0 || gst > 28) throw new ValidationError('GST % must be between 0 and 28.');
      item.gstPercent = gst;
    }
    if (patch.isActive !== undefined) {
      item.isActive = Boolean(patch.isActive);
    }

    const ts = nowISO();
    item.updatedAt = ts;
    item.updatedBy = session.userId;
    item.version = (item.version || 1) + 1;
    recordAudit(db, session, {
      action: 'update',
      resource: 'store',
      recordId: item.id,
      summary: `Updated store item ${item.code} (${item.name}, ${item.isActive === false ? 'inactive' : 'active'})`,
    });
    persistDb(db);
    return item;
  },

  listCentralBatches(session: SessionContext): StockBatch[] {
    const db = getDb();
    requirePermission(db, session, 'store.view', 'store');
    return filterTenantRecords(session, db.stockBatches)
      .filter((b) => b.location === 'central_store')
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  },

  listIndents(session: SessionContext): DepartmentIndent[] {
    const db = getDb();
    requirePermission(db, session, 'store.view', 'store');
    return filterTenantRecords(session, db.indents).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  createIndent(
    session: SessionContext,
    input: { departmentName: string; items: { itemId: string; requestedQty: number }[] }
  ): DepartmentIndent {
    const db = getDb();
    requirePermission(db, session, 'store.create', 'store');
    if (input.items.length === 0) throw new ValidationError('Add at least one item to the indent.');

    const ts = nowISO();
    const seq = db.indents.filter((i) => i.tenantId === session.tenantId).length + 1;
    const branch = db.branches.find((b) => b.id === session.branchId);
    const items = input.items.map((ln) => {
      const si = db.storeItems.find(
        (s) =>
          s.id === ln.itemId &&
          s.deletedAt === null &&
          s.tenantId === session.tenantId &&
          (!s.hospitalId || !session.hospitalId || s.hospitalId === session.hospitalId)
      );
      if (!si) throw new NotFoundError('Store item not found.');
      if (si.isActive === false) throw new ValidationError(`Store item ${si.name} is inactive and cannot be indented.`);
      if (ln.requestedQty <= 0) throw new ValidationError('Requested quantity must be positive.');
      return {
        itemId: si.id,
        itemCode: si.code,
        itemName: si.name,
        requestedQty: ln.requestedQty,
        approvedQty: 0,
        issuedQty: 0,
      };
    });

    const indent: DepartmentIndent = {
      id: generateId('ind'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      indentNumber: `IND-${branch?.code ?? 'HMS'}/2026-27/${String(seq).padStart(5, '0')}`,
      departmentName: input.departmentName.trim() || 'Pharmacy',
      requestedByName: session.userName,
      status: 'submitted',
      items,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.indents.unshift(indent);
    persistDb(db);
    return indent;
  },

  approveIndent(session: SessionContext, indentId: string, approve = true, rejectionReason?: string): DepartmentIndent {
    const db = getDb();
    requirePermission(db, session, 'store.approve', 'store');
    const ind = db.indents.find((i) => i.id === indentId && i.deletedAt === null);
    if (!ind) throw new NotFoundError('Indent not found.');
    assertTenantScope(db, session, ind.tenantId, 'store', indentId);

    const nextStatus = approve ? 'approved' : 'rejected';
    assertTransition('Department indent', INDENT_TRANSITIONS, ind.status, nextStatus);
    const ts = nowISO();
    ind.status = nextStatus;
    if (approve) {
      ind.items.forEach((it) => {
        it.approvedQty = it.requestedQty;
      });
      ind.approvedBy = session.userId;
      ind.approvedByName = session.userName;
      ind.approvedAt = ts;
    } else {
      ind.rejectionReason = rejectionReason?.trim() || 'Rejected by store approver';
    }
    ind.version += 1;
    ind.updatedAt = ts;
    ind.updatedBy = session.userId;
    persistDb(db);
    return ind;
  },

  issueIndent(session: SessionContext, indentId: string): DepartmentIndent {
    const db = getDb();
    requirePermission(db, session, 'store.update', 'store');
    const ind = db.indents.find((i) => i.id === indentId && i.deletedAt === null);
    if (!ind) throw new NotFoundError('Indent not found.');
    assertTenantScope(db, session, ind.tenantId, 'store', indentId);
    assertTransition('Department indent', INDENT_TRANSITIONS, ind.status, 'issued');

    const ts = nowISO();
    const today = ts.slice(0, 10);

    for (const line of ind.items) {
      const storeItem = db.storeItems.find((s) => s.id === line.itemId);
      const qtyToIssue = line.approvedQty || line.requestedQty;
      const csBatches = db.stockBatches
        .filter(
          (b) =>
            b.tenantId === session.tenantId &&
            b.location === 'central_store' &&
            b.itemCode === line.itemCode &&
            b.qtyAvailable > 0 &&
            b.expiryDate > today &&
            b.deletedAt === null
        )
        .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));

      const avail = csBatches.reduce((s, b) => s + b.qtyAvailable, 0);
      if (avail < qtyToIssue) {
        throw new ValidationError(
          `Central store has ${avail} units of ${line.itemName}, cannot issue ${qtyToIssue} (negative stock blocked).`
        );
      }

      let remaining = qtyToIssue;
      for (const batch of csBatches) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, batch.qtyAvailable);
        batch.qtyAvailable -= take;
        batch.updatedAt = ts;
        remaining -= take;

        // If transferring drug to Pharmacy, credit pharmacy stock batch
        if (ind.departmentName.toLowerCase().includes('pharm') && storeItem?.linkedDrugId) {
          let phBatch = db.stockBatches.find(
            (b) =>
              b.tenantId === session.tenantId &&
              b.location === 'pharmacy' &&
              b.drugId === storeItem.linkedDrugId &&
              b.batchNumber === batch.batchNumber
          );
          const prevPhQty = phBatch?.qtyAvailable ?? 0;
          if (phBatch) {
            phBatch.qtyAvailable += take;
            phBatch.updatedAt = ts;
          } else {
            phBatch = {
              ...batch,
              id: generateId('sb'),
              location: 'pharmacy',
              qtyAvailable: take,
              createdAt: ts,
              createdBy: session.userId,
              updatedAt: ts,
              updatedBy: session.userId,
              version: 1,
            };
            db.stockBatches.unshift(phBatch);
          }

          const drug = db.formularyDrugs.find((d) => d.id === storeItem.linkedDrugId);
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
              entryType: 'receipt',
              refNumber: ind.indentNumber,
              patientOrVendorName: 'Central Medical Store Transfer',
              openingBalance: prevPhQty,
              qtyIn: take,
              qtyOut: 0,
              closingBalance: prevPhQty + take,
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
      }
      line.issuedQty = qtyToIssue;
    }

    ind.status = 'issued';
    ind.issuedBy = session.userId;
    ind.issuedByName = session.userName;
    ind.issuedAt = ts;
    ind.version += 1;
    ind.updatedAt = ts;

    recordAudit(db, session, {
      action: 'update',
      resource: 'store',
      recordId: ind.id,
      summary: `Issued indent ${ind.indentNumber} to ${ind.departmentName}`,
    });
    persistDb(db);
    return ind;
  },

  listPurchaseOrders(session: SessionContext): PurchaseOrder[] {
    const db = getDb();
    requirePermission(db, session, 'store.view', 'store');
    return filterTenantRecords(session, db.purchaseOrders).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  createPurchaseOrder(
    session: SessionContext,
    input: { vendorId: string; items: { itemId: string; qtyOrdered: number; unitCostPaise: number }[] }
  ): PurchaseOrder {
    const db = getDb();
    requirePermission(db, session, 'store.create', 'store');
    const vendor = db.vendors.find((v) => v.id === input.vendorId && v.tenantId === session.tenantId);
    if (!vendor) throw new NotFoundError('Vendor not found.');
    if (input.items.length === 0) throw new ValidationError('Add at least one PO line.');

    const poItems = input.items.map((ln) => {
      const si = db.storeItems.find(
        (s) =>
          s.id === ln.itemId &&
          s.deletedAt === null &&
          s.tenantId === session.tenantId &&
          (!s.hospitalId || !session.hospitalId || s.hospitalId === session.hospitalId)
      );
      if (!si) throw new NotFoundError('Store item not found.');
      if (si.isActive === false) throw new ValidationError(`Store item ${si.name} is inactive and cannot be ordered.`);
      if (ln.qtyOrdered <= 0) throw new ValidationError(`PO quantity must be positive for ${si.name}.`);
      if (ln.unitCostPaise < 0) throw new ValidationError(`PO unit cost cannot be negative for ${si.name}.`);
      return {
        itemId: si.id,
        itemCode: si.code,
        itemName: si.name,
        qtyOrdered: ln.qtyOrdered,
        qtyReceived: 0,
        unitCostPaise: ln.unitCostPaise,
        gstPercent: si.gstPercent,
      };
    });
    const totalPaise = poItems.reduce(
      (s, it) => s + Math.round(it.qtyOrdered * it.unitCostPaise * (1 + it.gstPercent / 100)),
      0
    );

    const ts = nowISO();
    const seq = db.purchaseOrders.filter((p) => p.tenantId === session.tenantId).length + 1;
    const branch = db.branches.find((b) => b.id === session.branchId);
    const po: PurchaseOrder = {
      id: generateId('po'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      poNumber: `PO-${branch?.code ?? 'HMS'}/2026-27/${String(seq).padStart(5, '0')}`,
      vendorId: vendor.id,
      vendorName: vendor.name,
      status: 'draft',
      items: poItems,
      totalPaise,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.purchaseOrders.unshift(po);
    persistDb(db);
    return po;
  },

  approvePurchaseOrder(session: SessionContext, poId: string): PurchaseOrder {
    const db = getDb();
    requirePermission(db, session, 'store.approve', 'store');
    const po = db.purchaseOrders.find((p) => p.id === poId && p.deletedAt === null);
    if (!po) throw new NotFoundError('Purchase order not found.');
    assertTenantScope(db, session, po.tenantId, 'store', poId);
    assertTransition('Purchase order', PO_TRANSITIONS, po.status, 'approved');

    const ts = nowISO();
    po.status = 'approved';
    po.approvedBy = session.userId;
    po.approvedByName = session.userName;
    po.approvedAt = ts;
    po.version += 1;
    po.updatedAt = ts;
    persistDb(db);
    return po;
  },

  listGrns(session: SessionContext): GoodsReceiptNote[] {
    const db = getDb();
    requirePermission(db, session, 'store.view', 'store');
    return filterTenantRecords(session, db.grns).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  receiveGrn(
    session: SessionContext,
    input: {
      poId: string;
      vendorInvoiceNumber: string;
      vendorInvoiceDate: string;
      vendorInvoiceAmountPaise: number;
      items: {
        itemId: string;
        batchNumber: string;
        expiryDate: string;
        qtyReceived: number;
        unitCostPaise: number;
        mrpPaise: number;
      }[];
      varianceNote?: string;
    }
  ): GoodsReceiptNote {
    const db = getDb();
    requirePermission(db, session, 'store.create', 'store');
    const po = db.purchaseOrders.find((p) => p.id === input.poId && p.deletedAt === null);
    if (!po) throw new NotFoundError('Purchase order not found.');
    assertTenantScope(db, session, po.tenantId, 'store', po.id);
    if (po.status !== 'approved' && po.status !== 'partially_received') {
      throw new ValidationError('GRN can only be booked against an approved Purchase Order.');
    }
    if (!input.vendorInvoiceNumber.trim()) {
      throw new ValidationError('Vendor invoice number is required for 3-way match.');
    }

    const ts = nowISO();
    const grnId = generateId('grn');
    const seq = db.grns.filter((g) => g.tenantId === session.tenantId).length + 1;
    const branch = db.branches.find((b) => b.id === session.branchId);
    const grnNumber = `GRN-${branch?.code ?? 'HMS'}/2026-27/${String(seq).padStart(5, '0')}`;

    let grnComputedTotalPaise = 0;
    const grnItems = input.items.map((gi) => {
      const poLine = po.items.find((p) => p.itemId === gi.itemId);
      const si = db.storeItems.find((s) => s.id === gi.itemId);
      if (!poLine || !si) throw new NotFoundError('PO line item not found.');
      if (gi.qtyReceived <= 0 || !gi.batchNumber.trim() || !gi.expiryDate) {
        throw new ValidationError('Batch number, expiry date, and positive quantity are required.');
      }
      grnComputedTotalPaise += Math.round(gi.qtyReceived * gi.unitCostPaise * (1 + poLine.gstPercent / 100));
      poLine.qtyReceived += gi.qtyReceived;

      // Credit Central Store stock batch
      db.stockBatches.unshift({
        id: generateId('sb'),
        tenantId: session.tenantId,
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        location: 'central_store',
        itemType: si.category === 'drug' || si.category === 'Medicine' ? 'drug' : 'consumable',
        drugId: si.linkedDrugId,
        storeItemId: si.id,
        itemCode: si.code,
        itemName: si.name,
        batchNumber: gi.batchNumber.trim().toUpperCase(),
        expiryDate: gi.expiryDate,
        purchaseRatePaise: gi.unitCostPaise,
        mrpPaise: gi.mrpPaise,
        gstPercent: poLine.gstPercent,
        qtyAvailable: gi.qtyReceived,
        grnId,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });

      return {
        itemId: si.id,
        itemCode: si.code,
        itemName: si.name,
        batchNumber: gi.batchNumber.trim().toUpperCase(),
        expiryDate: gi.expiryDate,
        qtyReceived: gi.qtyReceived,
        unitCostPaise: gi.unitCostPaise,
        mrpPaise: gi.mrpPaise,
        gstPercent: poLine.gstPercent,
      };
    });

    const diff = Math.abs(grnComputedTotalPaise - input.vendorInvoiceAmountPaise);
    const threeWayMatchStatus: GoodsReceiptNote['threeWayMatchStatus'] =
      diff <= 100 ? 'matched' : input.varianceNote?.trim() ? 'approved_with_variance' : 'variance_flagged';

    const allReceived = po.items.every((l) => l.qtyReceived >= l.qtyOrdered);
    po.status = allReceived ? 'received' : 'partially_received';
    po.updatedAt = ts;

    const grn: GoodsReceiptNote = {
      id: grnId,
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      grnNumber,
      poId: po.id,
      poNumber: po.poNumber,
      vendorId: po.vendorId,
      vendorName: po.vendorName,
      vendorInvoiceNumber: input.vendorInvoiceNumber.trim(),
      vendorInvoiceDate: input.vendorInvoiceDate,
      vendorInvoiceAmountPaise: input.vendorInvoiceAmountPaise,
      items: grnItems,
      poComputedTotalPaise: po.totalPaise,
      grnComputedTotalPaise,
      threeWayMatchStatus,
      varianceNote: input.varianceNote?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.grns.unshift(grn);
    recordAudit(db, session, {
      action: 'create',
      resource: 'store',
      recordId: grn.id,
      summary: `Posted GRN ${grnNumber} against ${po.poNumber} (3-way match: ${threeWayMatchStatus})`,
    });
    persistDb(db);
    return grn;
  },

  listAdjustments(session: SessionContext): StockAdjustment[] {
    const db = getDb();
    requirePermission(db, session, 'store.view', 'store');
    return filterTenantRecords(session, db.stockAdjustments).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  requestStockAdjustment(
    session: SessionContext,
    input: { batchId: string; deltaQty: number; reason: string }
  ): StockAdjustment {
    const db = getDb();
    requirePermission(db, session, 'store.create', 'store');
    const batch = db.stockBatches.find((b) => b.id === input.batchId && b.deletedAt === null);
    if (!batch) throw new NotFoundError('Stock batch not found.');
    assertTenantScope(db, session, batch.tenantId, 'store', batch.id);
    if (input.deltaQty === 0) throw new ValidationError('Adjustment delta cannot be 0.');
    if (batch.qtyAvailable + input.deltaQty < 0) {
      throw new ValidationError('Adjustment would cause negative stock, which is blocked.');
    }
    if (!input.reason || input.reason.trim().length < 5) {
      throw new ValidationError('Adjustment reason (min 5 chars) is required.');
    }

    const ts = nowISO();
    const seq = db.stockAdjustments.filter((a) => a.tenantId === session.tenantId).length + 1;
    const adj: StockAdjustment = {
      id: generateId('adj'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      adjustmentNumber: `ADJ/${String(seq).padStart(5, '0')}`,
      batchId: batch.id,
      itemName: batch.itemName,
      batchNumber: batch.batchNumber,
      location: batch.location,
      deltaQty: input.deltaQty,
      reason: input.reason.trim(),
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
    db.stockAdjustments.unshift(adj);
    persistDb(db);
    return adj;
  },

  approveStockAdjustment(session: SessionContext, adjId: string, approve = true): StockAdjustment {
    const db = getDb();
    requirePermission(db, session, 'store.approve', 'store');
    const adj = db.stockAdjustments.find((a) => a.id === adjId && a.deletedAt === null);
    if (!adj) throw new NotFoundError('Stock adjustment not found.');
    assertTenantScope(db, session, adj.tenantId, 'store', adjId);
    if (adj.requestedBy === session.userId) {
      throw new ForbiddenError('Stock adjustment approval requires a different user (maker-checker).');
    }

    const ts = nowISO();
    if (approve) {
      const batch = db.stockBatches.find((b) => b.id === adj.batchId);
      if (!batch) throw new NotFoundError('Target batch missing.');
      if (batch.qtyAvailable + adj.deltaQty < 0) {
        throw new ValidationError('Cannot apply adjustment: resulting stock would be negative.');
      }
      const prevQty = batch.qtyAvailable;
      batch.qtyAvailable += adj.deltaQty;
      batch.updatedAt = ts;

      const drug = batch.drugId ? db.formularyDrugs.find((d) => d.id === batch.drugId) : undefined;
      if (batch.location === 'pharmacy' && drug && (drug.scheduleClass === 'H1' || drug.scheduleClass === 'X_Narcotic')) {
        db.narcoticRegister.unshift({
          id: generateId('narc'),
          tenantId: session.tenantId,
          hospitalId: session.hospitalId,
          branchId: session.branchId,
          drugId: drug.id,
          drugName: drug.brandName,
          scheduleClass: drug.scheduleClass,
          batchNumber: batch.batchNumber,
          entryType: 'adjustment',
          refNumber: adj.adjustmentNumber,
          patientOrVendorName: adj.reason,
          openingBalance: prevQty,
          qtyIn: adj.deltaQty > 0 ? adj.deltaQty : 0,
          qtyOut: adj.deltaQty < 0 ? Math.abs(adj.deltaQty) : 0,
          closingBalance: batch.qtyAvailable,
          makerId: adj.requestedBy,
          makerName: adj.requestedByName,
          madeAt: ts,
          checkerStatus: 'verified',
          checkerId: session.userId,
          checkerName: session.userName,
          checkedAt: ts,
          checkerNote: 'Approved stock adjustment',
          createdAt: ts,
          createdBy: session.userId,
          updatedAt: ts,
          updatedBy: session.userId,
          version: 1,
          deletedAt: null,
        });
      }
    }

    adj.status = approve ? 'approved' : 'rejected';
    adj.approvedBy = session.userId;
    adj.approvedByName = session.userName;
    adj.approvedAt = ts;
    adj.updatedAt = ts;
    persistDb(db);
    return adj;
  },

  listStockTakes(session: SessionContext): StockTake[] {
    const db = getDb();
    requirePermission(db, session, 'store.view', 'store');
    return filterTenantRecords(session, db.stockTakes).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  createStockTake(
    session: SessionContext,
    input: { location: StockLocation; counts: { batchId: string; countedQty: number }[] }
  ): StockTake {
    const db = getDb();
    requirePermission(db, session, 'store.create', 'store');
    const lines = input.counts.map((c) => {
      if (c.countedQty < 0) throw new ValidationError('Counted stock quantity cannot be negative.');
      const b = db.stockBatches.find((sb) => sb.id === c.batchId && sb.tenantId === session.tenantId);
      if (!b) throw new NotFoundError('Batch not found.');
      return {
        batchId: b.id,
        itemName: b.itemName,
        batchNumber: b.batchNumber,
        systemQty: b.qtyAvailable,
        countedQty: c.countedQty,
        variance: c.countedQty - b.qtyAvailable,
      };
    });
    const ts = nowISO();
    const seq = db.stockTakes.filter((st) => st.tenantId === session.tenantId).length + 1;
    const st: StockTake = {
      id: generateId('stk'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      stockTakeNumber: `STK/${String(seq).padStart(5, '0')}`,
      location: input.location,
      status: 'submitted',
      lines,
      totalVarianceUnits: lines.reduce((s, l) => s + l.variance, 0),
      conductedBy: session.userId,
      conductedByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.stockTakes.unshift(st);
    persistDb(db);
    return st;
  },

  approveStockTake(session: SessionContext, stockTakeId: string): StockTake {
    const db = getDb();
    requirePermission(db, session, 'store.approve', 'store');
    const st = db.stockTakes.find((s) => s.id === stockTakeId && s.deletedAt === null);
    if (!st) throw new NotFoundError('Stock-take record not found.');
    assertTenantScope(db, session, st.tenantId, 'store', stockTakeId);
    if (st.conductedBy === session.userId) {
      throw new ForbiddenError('Stock-take variance approval requires a different user.');
    }

    const ts = nowISO();
    for (const ln of st.lines) {
      if (ln.variance === 0) continue;
      const batch = db.stockBatches.find((b) => b.id === ln.batchId);
      if (batch) {
        const prev = batch.qtyAvailable;
        batch.qtyAvailable = ln.countedQty;
        batch.updatedAt = ts;
        const drug = batch.drugId ? db.formularyDrugs.find((d) => d.id === batch.drugId) : undefined;
        if (batch.location === 'pharmacy' && drug && (drug.scheduleClass === 'H1' || drug.scheduleClass === 'X_Narcotic')) {
          db.narcoticRegister.unshift({
            id: generateId('narc'),
            tenantId: session.tenantId,
            hospitalId: session.hospitalId,
            branchId: session.branchId,
            drugId: drug.id,
            drugName: drug.brandName,
            scheduleClass: drug.scheduleClass,
            batchNumber: batch.batchNumber,
            entryType: 'adjustment',
            refNumber: st.stockTakeNumber,
            patientOrVendorName: 'Physical Stock-Take Variance',
            openingBalance: prev,
            qtyIn: ln.variance > 0 ? ln.variance : 0,
            qtyOut: ln.variance < 0 ? Math.abs(ln.variance) : 0,
            closingBalance: ln.countedQty,
            makerId: st.conductedBy,
            makerName: st.conductedByName,
            madeAt: ts,
            checkerStatus: 'verified',
            checkerId: session.userId,
            checkerName: session.userName,
            checkedAt: ts,
            checkerNote: 'Approved stock-take variance',
            createdAt: ts,
            createdBy: session.userId,
            updatedAt: ts,
            updatedBy: session.userId,
            version: 1,
            deletedAt: null,
          });
        }
      }
    }

    st.status = 'approved';
    st.approvedBy = session.userId;
    st.approvedByName = session.userName;
    st.approvedAt = ts;
    st.updatedAt = ts;
    persistDb(db);
    return st;
  },
};
