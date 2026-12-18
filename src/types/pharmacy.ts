import type { BaseEntity, MoneyPaise } from './common';

export type DrugScheduleClass = 'OTC' | 'H' | 'H1' | 'X_Narcotic';

export interface FormularyDrug extends BaseEntity {
  code: string;
  genericName: string;
  brandName: string;
  manufacturer: string;
  drugClass: string;
  allergyGroup: string;
  scheduleClass: DrugScheduleClass;
  gstPercent: number;
  mrpPaise: MoneyPaise;
  packUnit: string;
  dispenseUnit: string;
  unitsPerPack: number;
  unitMrpPaise: MoneyPaise;
  reorderLevelUnits: number;
  allowGenericSubstitution: boolean;
  substituteGroup?: string;
  isActive: boolean;
}

export type StockLocation = 'pharmacy' | 'central_store';

export interface StockBatch extends BaseEntity {
  hospitalId: string;
  branchId: string;
  location: StockLocation;
  itemType: 'drug' | 'consumable';
  drugId?: string;
  storeItemId?: string;
  itemCode: string;
  itemName: string;
  batchNumber: string;
  expiryDate: string;
  purchaseRatePaise: MoneyPaise;
  mrpPaise: MoneyPaise;
  gstPercent: number;
  qtyAvailable: number;
  grnId?: string;
}

export interface PharmacyDispenseItem {
  drugId: string;
  genericName: string;
  brandName: string;
  scheduleClass: DrugScheduleClass;
  batchId: string;
  batchNumber: string;
  expiryDate: string;
  prescribedQty?: number;
  dispensedQty: number;
  substitutedFromDrugName?: string;
  unitPricePaise: MoneyPaise;
  gstPercent: number;
  lineTotalPaise: MoneyPaise;
}

export interface PharmacyDispense extends BaseEntity {
  hospitalId: string;
  branchId: string;
  dispenseNumber: string;
  saleType: 'prescription' | 'counter_sale';
  prescriptionId?: string;
  rxNumber?: string;
  patientId?: string;
  patientName: string;
  patientUhid?: string;
  prescriberName?: string;
  status: 'dispensed' | 'partially_dispensed' | 'returned';
  items: PharmacyDispenseItem[];
  subtotalPaise: MoneyPaise;
  gstPaise: MoneyPaise;
  totalPaise: MoneyPaise;
  chargeId?: string;
  sourceRef: string;
}

export interface PharmacyReturnItem {
  batchId: string;
  drugId: string;
  brandName: string;
  qtyReturned: number;
  refundPaise: MoneyPaise;
}

export interface PharmacyReturn extends BaseEntity {
  hospitalId: string;
  branchId: string;
  returnNumber: string;
  dispenseId: string;
  dispenseNumber: string;
  patientId?: string;
  patientName: string;
  reason: string;
  items: PharmacyReturnItem[];
  totalRefundPaise: MoneyPaise;
  chargeId?: string;
}

export type NarcoticEntryType = 'receipt' | 'dispense' | 'adjustment' | 'return';
export type CheckerStatus = 'pending_verification' | 'verified' | 'flagged';

export interface NarcoticRegisterEntry extends BaseEntity {
  hospitalId: string;
  branchId: string;
  drugId: string;
  drugName: string;
  scheduleClass: 'H1' | 'X_Narcotic';
  batchNumber: string;
  entryType: NarcoticEntryType;
  refNumber: string;
  patientOrVendorName: string;
  prescriberName?: string;
  openingBalance: number;
  qtyIn: number;
  qtyOut: number;
  closingBalance: number;
  makerId: string;
  makerName: string;
  madeAt: string;
  checkerStatus: CheckerStatus;
  checkerId?: string;
  checkerName?: string;
  checkedAt?: string;
  checkerNote?: string;
}
