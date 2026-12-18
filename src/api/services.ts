import { NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type {
  Invoice,
  InvoiceLine,
  PriceListType,
  PriceVersion,
  Service,
  ServiceCategory,
} from '../types/catalog';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { nowISO } from '../utils/format';

export interface ServiceWithPrices {
  service: Service;
  currentPrices: Record<PriceListType, PriceVersion | undefined>;
}

export const servicesApi = {
  list(session: SessionContext): ServiceWithPrices[] {
    const db = getDb();
    requirePermission(db, session, 'services.view', 'services');
    const services = filterTenantRecords(session, db.services);
    const pvs = filterTenantRecords(session, db.priceVersions);

    return services.map((service) => {
      const forService = pvs.filter((p) => p.serviceId === service.id && p.isCurrent);
      return {
        service,
        currentPrices: {
          cash: forService.find((p) => p.priceList === 'cash'),
          corporate: forService.find((p) => p.priceList === 'corporate'),
          tpa: forService.find((p) => p.priceList === 'tpa'),
          pmjay: forService.find((p) => p.priceList === 'pmjay'),
          staff: forService.find((p) => p.priceList === 'staff'),
        },
      };
    });
  },

  createService(
    session: SessionContext,
    input: {
      hospitalId: string;
      code: string;
      name: string;
      category: ServiceCategory;
      departmentName: string;
      sacHsnCode: string;
      gstPercent: number;
      cashPricePaise: number;
    }
  ): Service {
    const db = getDb();
    requirePermission(db, session, 'services.create', 'services');
    const hosp = db.hospitals.find((h) => h.id === input.hospitalId && h.deletedAt === null);
    if (!hosp) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hosp.tenantId, 'hospitals', hosp.id);
    if (input.cashPricePaise < 0) {
      throw new ValidationError('Service tariff cannot be negative.');
    }
    const code = input.code.trim().toUpperCase();
    const dup = db.services.some(
      (s) => s.tenantId === session.tenantId && s.code === code && s.deletedAt === null
    );
    if (dup) {
      throw new ValidationError(`Service code "${code}" already exists.`);
    }

    const ts = nowISO();
    const serviceId = generateId('srv');
    const service: Service = {
      id: serviceId,
      tenantId: session.tenantId,
      hospitalId: input.hospitalId,
      code,
      name: input.name.trim(),
      category: input.category,
      departmentName: input.departmentName.trim(),
      sacHsnCode: input.sacHsnCode.trim(),
      gstPercent: input.gstPercent,
      isActive: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.services.push(service);

    const multipliers: Record<PriceListType, number> = {
      cash: 1.0,
      corporate: 0.9,
      tpa: 1.15,
      pmjay: 0.7,
      staff: 0.5,
    };

    (Object.keys(multipliers) as PriceListType[]).forEach((plist) => {
      db.priceVersions.push({
        id: generateId('pv'),
        tenantId: session.tenantId,
        serviceId,
        priceList: plist,
        amountPaise: Math.round((input.cashPricePaise * multipliers[plist]) / 100) * 100,
        effectiveFrom: ts,
        supersededAt: null,
        changeReason: 'Initial service creation',
        isCurrent: true,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
    });

    recordAudit(db, session, {
      action: 'create',
      resource: 'services',
      recordId: serviceId,
      summary: `Created service "${service.name}" (${service.code})`,
    });
    persistDb(db);
    return service;
  },

  updatePrice(
    session: SessionContext,
    serviceId: string,
    priceList: PriceListType,
    newAmountPaise: number,
    reason: string
  ): PriceVersion {
    const db = getDb();
    requirePermission(db, session, 'services.update', 'services');
    if (newAmountPaise < 0) {
      throw new ValidationError('Tariff amount cannot be negative.');
    }
    if (!reason || reason.trim().length < 4) {
      throw new ValidationError('Price change reason (min 4 characters) is required.');
    }

    const service = db.services.find((s) => s.id === serviceId && s.deletedAt === null);
    if (!service) throw new NotFoundError('Service not found.');
    assertTenantScope(db, session, service.tenantId, 'services', serviceId);

    const ts = nowISO();
    const prevCurrent = db.priceVersions.find(
      (p) =>
        p.tenantId === session.tenantId &&
        p.serviceId === serviceId &&
        p.priceList === priceList &&
        p.isCurrent &&
        p.deletedAt === null
    );

    if (prevCurrent) {
      prevCurrent.isCurrent = false;
      prevCurrent.supersededAt = ts;
      prevCurrent.updatedAt = ts;
      prevCurrent.updatedBy = session.userId;
      prevCurrent.version += 1;
    }

    // Create a brand new immutable PriceVersion so historical invoices remain untouched
    const nextVersion: PriceVersion = {
      id: generateId('pv'),
      tenantId: session.tenantId,
      serviceId,
      priceList,
      amountPaise: Math.round(newAmountPaise),
      effectiveFrom: ts,
      supersededAt: null,
      changeReason: reason.trim(),
      isCurrent: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: (prevCurrent?.version ?? 0) + 1,
      deletedAt: null,
    };
    db.priceVersions.push(nextVersion);

    recordAudit(db, session, {
      action: 'update',
      resource: 'services',
      recordId: serviceId,
      summary: `New ${priceList.toUpperCase()} price version for ${service.code}: ${prevCurrent?.amountPaise ?? 0} -> ${nextVersion.amountPaise} paise`,
      reason: reason.trim(),
    });
    persistDb(db);
    return nextVersion;
  },

  getPriceHistory(session: SessionContext, serviceId: string): PriceVersion[] {
    const db = getDb();
    requirePermission(db, session, 'services.view', 'services');
    const service = db.services.find((s) => s.id === serviceId && s.deletedAt === null);
    if (!service) throw new NotFoundError('Service not found.');
    assertTenantScope(db, session, service.tenantId, 'services', serviceId);

    return db.priceVersions
      .filter((p) => p.tenantId === session.tenantId && p.serviceId === serviceId && p.deletedAt === null)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  },

  getHistoricalInvoices(session: SessionContext): { invoice: Invoice; lines: InvoiceLine[] }[] {
    const db = getDb();
    requirePermission(db, session, 'services.view', 'services');
    const invoices = filterTenantRecords(session, db.invoices);
    return invoices.map((invoice) => ({
      invoice,
      lines: db.invoiceLines.filter(
        (l) => l.tenantId === invoice.tenantId && l.invoiceId === invoice.id && l.deletedAt === null
      ),
    }));
  },
};
