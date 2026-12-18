import type { BaseEntity, MoneyPaise } from './common';
import type { StockLocation } from './pharmacy';

export interface Vendor extends BaseEntity {
  code: string;
  name: string;
  gstin: string;
  drugLicenseNo: string;
  contactPerson: string;
  phone: string;
  email: string;
  city: string;
  paymentTermsDays: number;
  isActive: boolean;
}

export type StoreItemCategory = 'drug' | 'lab_reagent' | 'surgical_consumable' | 'general';

export interface StoreItem extends BaseEntity {
  code: string;
  name: string;
  category: StoreItemCategory;
  linkedDrugId?: string;
  unit: string;
  reorderLevel: number;
  gstPercent: number;
}

export type IndentStatus = 'submitted' | 'approved' | 'issued' | 'rejected';

export interface DepartmentIndentItem {
  itemId: string;
  itemCode: string;
  itemName: string;
  requestedQty: number;
  approvedQty: number;
  issuedQty: number;
}

export interface DepartmentIndent extends BaseEntity {
  hospitalId: string;
  branchId: string;
  indentNumber: string;
  departmentName: string;
  requestedByName: string;
  status: IndentStatus;
  items: DepartmentIndentItem[];
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
  issuedBy?: string;
  issuedByName?: string;
  issuedAt?: string;
  rejectionReason?: string;
}

export type PurchaseOrderStatus = 'draft' | 'approved' | 'partially_received' | 'received' | 'cancelled';

export interface PurchaseOrderItem {
  itemId: string;
  itemCode: string;
  itemName: string;
  qtyOrdered: number;
  qtyReceived: number;
  unitCostPaise: MoneyPaise;
  gstPercent: number;
}

export interface PurchaseOrder extends BaseEntity {
  hospitalId: string;
  branchId: string;
  poNumber: string;
  vendorId: string;
  vendorName: string;
  status: PurchaseOrderStatus;
  items: PurchaseOrderItem[];
  totalPaise: MoneyPaise;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
}

export interface GrnItem {
  itemId: string;
  itemCode: string;
  itemName: string;
  batchNumber: string;
  expiryDate: string;
  qtyReceived: number;
  unitCostPaise: MoneyPaise;
  mrpPaise: MoneyPaise;
  gstPercent: number;
}

export type ThreeWayMatchStatus = 'matched' | 'variance_flagged' | 'approved_with_variance';

export interface GoodsReceiptNote extends BaseEntity {
  hospitalId: string;
  branchId: string;
  grnNumber: string;
  poId: string;
  poNumber: string;
  vendorId: string;
  vendorName: string;
  vendorInvoiceNumber: string;
  vendorInvoiceDate: string;
  vendorInvoiceAmountPaise: MoneyPaise;
  items: GrnItem[];
  poComputedTotalPaise: MoneyPaise;
  grnComputedTotalPaise: MoneyPaise;
  threeWayMatchStatus: ThreeWayMatchStatus;
  varianceNote?: string;
  approvedByName?: string;
}

export interface StockAdjustment extends BaseEntity {
  hospitalId: string;
  branchId: string;
  adjustmentNumber: string;
  batchId: string;
  itemName: string;
  batchNumber: string;
  location: StockLocation;
  deltaQty: number;
  reason: string;
  status: 'pending_approval' | 'approved' | 'rejected';
  requestedBy: string;
  requestedByName: string;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
}

export interface StockTakeLine {
  batchId: string;
  itemName: string;
  batchNumber: string;
  systemQty: number;
  countedQty: number;
  variance: number;
}

export interface StockTake extends BaseEntity {
  hospitalId: string;
  branchId: string;
  stockTakeNumber: string;
  location: StockLocation;
  status: 'draft' | 'submitted' | 'approved';
  lines: StockTakeLine[];
  totalVarianceUnits: number;
  conductedBy: string;
  conductedByName: string;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
}
