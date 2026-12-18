import type { BaseEntity, MoneyPaise } from './common';

export type ServiceCategory =
  | 'consultation'
  | 'laboratory'
  | 'radiology'
  | 'procedure'
  | 'room_bed'
  | 'package';

export type PriceListType = 'cash' | 'corporate' | 'tpa' | 'pmjay' | 'staff';

export interface Service extends BaseEntity {
  hospitalId: string;
  code: string;
  name: string;
  category: ServiceCategory;
  departmentName: string;
  sacHsnCode: string;
  gstPercent: number;
  isActive: boolean;
}

export interface PriceVersion extends BaseEntity {
  serviceId: string;
  priceList: PriceListType;
  amountPaise: MoneyPaise;
  effectiveFrom: string;
  supersededAt: string | null;
  changeReason: string;
  isCurrent: boolean;
}

export interface InvoiceLine extends BaseEntity {
  invoiceId: string;
  serviceId: string;
  serviceName: string;
  priceVersionId: string;
  priceList: PriceListType;
  quantity: number;
  unitPricePaise: MoneyPaise;
  gstPercent: number;
  lineTotalPaise: MoneyPaise;
}

export interface Invoice extends BaseEntity {
  hospitalId: string;
  branchId: string;
  invoiceNumber: string;
  patientName: string;
  uhid: string;
  billedAt: string;
  status: 'paid' | 'issued';
  totalPaise: MoneyPaise;
}
