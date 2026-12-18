import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type {
  CertificateDocType,
  ClinicalDocument,
  ClinicalOrder,
  ClinicalOrderStatus,
  ClinicalOrderType,
  DocumentAddendum,
  OrderPriority,
} from '../types/emr';
import type { Charge } from '../types/opd';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { assertTransition, ORDER_TRANSITIONS } from '../utils/stateMachine';
import { nowISO } from '../utils/format';

export const ordersApi = {
  createOrder(
    session: SessionContext,
    input: {
      encounterId: string;
      orderType: ClinicalOrderType;
      serviceId?: string;
      serviceName: string;
      priority: OrderPriority;
      clinicalIndication: string;
      targetSpecialty?: string;
      referredToDoctor?: string;
    }
  ): ClinicalOrder {
    const db = getDb();
    requirePermission(db, session, 'lab.create', 'lab');
    const enc = db.encounters.find((e) => e.id === input.encounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('Encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'clinical_notes', enc.id);

    if (!input.clinicalIndication.trim() || input.clinicalIndication.trim().length < 3) {
      throw new ValidationError('Clinical indication is required for every order.');
    }
    const patient = db.patients.find((p) => p.id === enc.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');

    const ts = nowISO();
    const orderId = generateId('ord');
    const seq = db.clinicalOrders.filter((o) => o.tenantId === session.tenantId).length + 1;
    const branch = db.branches.find((b) => b.id === enc.branchId);
    const orderNumber = `ORD-${branch?.code ?? 'HMS'}/2026-27/${String(seq).padStart(5, '0')}`;
    const sourceRef = `order:${orderId}`;

    const service = input.serviceId
      ? db.services.find((s) => s.id === input.serviceId && s.deletedAt === null)
      : undefined;

    const order: ClinicalOrder = {
      id: orderId,
      tenantId: session.tenantId,
      hospitalId: enc.hospitalId,
      branchId: enc.branchId,
      orderNumber,
      encounterId: enc.id,
      appointmentId: enc.appointmentId,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      orderedByDoctorId: session.userId,
      orderedByDoctorName: session.userName,
      orderType: input.orderType,
      serviceId: service?.id,
      serviceName: service?.name ?? input.serviceName.trim(),
      priority: input.priority,
      clinicalIndication: input.clinicalIndication.trim(),
      targetSpecialty: input.targetSpecialty?.trim() || undefined,
      referredToDoctor: input.referredToDoctor?.trim() || undefined,
      status: 'ordered',
      sourceRef,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    // Idempotent single charge creation using patient's payer class
    const existingCharge = db.charges.find(
      (c) => c.tenantId === session.tenantId && c.sourceRef === sourceRef && c.deletedAt === null
    );
    if (!existingCharge) {
      const pv = service
        ? db.priceVersions.find(
            (p) =>
              p.tenantId === session.tenantId &&
              p.serviceId === service.id &&
              p.priceList === patient.payerClass &&
              p.isCurrent &&
              p.deletedAt === null
          ) ??
          db.priceVersions.find(
            (p) => p.tenantId === session.tenantId && p.serviceId === service.id && p.priceList === 'cash' && p.isCurrent
          )
        : undefined;

      const unitPricePaise = pv?.amountPaise ?? (input.orderType === 'referral' ? 0 : 45000);
      const charge: Charge = {
        id: generateId('chg'),
        tenantId: session.tenantId,
        hospitalId: enc.hospitalId,
        branchId: enc.branchId,
        patientId: patient.id,
        appointmentId: enc.appointmentId,
        sourceRef,
        serviceId: service?.id ?? `ord-${input.orderType}`,
        serviceName: order.serviceName,
        priceVersionId: pv?.id,
        priceList: patient.payerClass,
        quantity: 1,
        unitPricePaise,
        gstPercent: service?.gstPercent ?? 0,
        totalPaise: unitPricePaise,
        description: `Clinical Order ${orderNumber} (${patient.payerClass.toUpperCase()} tariff)`,
        status: unitPricePaise === 0 ? 'waived' : 'unbilled',
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.charges.unshift(charge);
      order.chargeId = charge.id;
    } else {
      order.chargeId = existingCharge.id;
    }

    db.clinicalOrders.unshift(order);
    recordAudit(db, session, {
      action: 'create',
      resource: 'lab',
      recordId: order.id,
      summary: `Placed ${input.priority.toUpperCase()} ${input.orderType} order ${orderNumber}: ${order.serviceName}`,
    });
    persistDb(db);
    return order;
  },

  transitionOrder(
    session: SessionContext,
    orderId: string,
    nextStatus: ClinicalOrderStatus,
    reason?: string
  ): ClinicalOrder {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    const order = db.clinicalOrders.find((o) => o.id === orderId && o.deletedAt === null);
    if (!order) throw new NotFoundError('Order not found.');
    assertTenantScope(db, session, order.tenantId, 'lab', orderId);

    assertTransition('Clinical order', ORDER_TRANSITIONS, order.status, nextStatus);
    if (nextStatus === 'cancelled' && (!reason || reason.trim().length < 4)) {
      throw new ValidationError('Cancellation reason (min 4 characters) is required.');
    }

    const ts = nowISO();
    order.status = nextStatus;
    if (reason) order.cancelledReason = reason.trim();
    order.version += 1;
    order.updatedAt = ts;
    order.updatedBy = session.userId;

    // Never create a second charge; if cancelled and still unbilled, void/waive note
    if (nextStatus === 'cancelled' && order.chargeId) {
      const chg = db.charges.find((c) => c.id === order.chargeId);
      if (chg && chg.status === 'unbilled') {
        chg.status = 'waived';
        chg.totalPaise = 0;
        chg.description = `${chg.description} — Cancelled (${reason?.trim()})`;
        chg.updatedAt = ts;
      }
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'lab',
      recordId: order.id,
      summary: `Order ${order.orderNumber} -> ${nextStatus}`,
      reason,
    });
    persistDb(db);
    return order;
  },

  createDocument(
    session: SessionContext,
    input: {
      encounterId: string;
      docType: CertificateDocType;
      title: string;
      diagnosisSummary: string;
      body: string;
      leaveFrom?: string;
      leaveTo?: string;
      fitnessStatus?: 'fit' | 'unfit_for_duty' | 'light_duty';
      referredToFacility?: string;
      referredToSpecialty?: string;
    }
  ): ClinicalDocument {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.create', 'clinical_notes');
    const enc = db.encounters.find((e) => e.id === input.encounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('Encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'clinical_notes', enc.id);

    if (!input.title.trim() || !input.body.trim()) {
      throw new ValidationError('Document title and body text are required.');
    }

    const ts = nowISO();
    const seq = db.clinicalDocuments.filter((d) => d.tenantId === session.tenantId).length + 1;
    const branch = db.branches.find((b) => b.id === enc.branchId);
    const documentNumber = `DOC-${branch?.code ?? 'HMS'}/2026-27/${String(seq).padStart(5, '0')}`;

    const doc: ClinicalDocument = {
      id: generateId('cdoc'),
      tenantId: session.tenantId,
      hospitalId: enc.hospitalId,
      branchId: enc.branchId,
      documentNumber,
      docType: input.docType,
      encounterId: enc.id,
      patientId: enc.patientId,
      patientName: enc.patientName,
      patientUhid: enc.patientUhid,
      doctorId: session.userId,
      doctorName: session.userName,
      title: input.title.trim(),
      diagnosisSummary: input.diagnosisSummary.trim(),
      body: input.body.trim(),
      leaveFrom: input.leaveFrom || undefined,
      leaveTo: input.leaveTo || undefined,
      fitnessStatus: input.fitnessStatus,
      referredToFacility: input.referredToFacility?.trim() || undefined,
      referredToSpecialty: input.referredToSpecialty?.trim() || undefined,
      status: 'draft',
      addenda: [],
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.clinicalDocuments.unshift(doc);
    recordAudit(db, session, {
      action: 'create',
      resource: 'clinical_notes',
      recordId: doc.id,
      summary: `Drafted ${input.docType.replace('_', ' ')} ${documentNumber} for ${enc.patientUhid}`,
    });
    persistDb(db);
    return doc;
  },

  updateDocument(
    session: SessionContext,
    docId: string,
    patch: Partial<Pick<ClinicalDocument, 'title' | 'body' | 'diagnosisSummary' | 'leaveFrom' | 'leaveTo' | 'fitnessStatus' | 'referredToFacility' | 'referredToSpecialty'>>
  ): ClinicalDocument {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.update', 'clinical_notes');
    const doc = db.clinicalDocuments.find((d) => d.id === docId && d.deletedAt === null);
    if (!doc) throw new NotFoundError('Clinical document not found.');
    assertTenantScope(db, session, doc.tenantId, 'clinical_notes', docId);
    if (doc.status === 'signed') {
      throw new ForbiddenError('Signed certificate/referral is immutable. Create a versioned addendum instead.');
    }

    Object.assign(doc, patch, {
      version: doc.version + 1,
      updatedAt: nowISO(),
      updatedBy: session.userId,
    });
    persistDb(db);
    return doc;
  },

  signDocument(session: SessionContext, docId: string): ClinicalDocument {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.sign', 'clinical_notes');
    const doc = db.clinicalDocuments.find((d) => d.id === docId && d.deletedAt === null);
    if (!doc) throw new NotFoundError('Clinical document not found.');
    assertTenantScope(db, session, doc.tenantId, 'clinical_notes', docId);
    if (doc.status === 'signed') throw new ValidationError('Document is already signed.');

    const ts = nowISO();
    doc.status = 'signed';
    doc.signedBy = session.userId;
    doc.signedByName = session.userName;
    doc.signedAt = ts;
    doc.version += 1;
    doc.updatedAt = ts;
    doc.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'sign',
      resource: 'clinical_notes',
      recordId: doc.id,
      summary: `Signed ${doc.docType.replace('_', ' ')} ${doc.documentNumber} for ${doc.patientUhid}`,
    });
    persistDb(db);
    return doc;
  },

  requestDocumentCosign(session: SessionContext, docId: string, cosignerDoctorId: string): ClinicalDocument {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.update', 'clinical_notes');
    const doc = db.clinicalDocuments.find((d) => d.id === docId && d.deletedAt === null);
    if (!doc) throw new NotFoundError('Clinical document not found.');
    assertTenantScope(db, session, doc.tenantId, 'clinical_notes', docId);
    const cosigner = db.users.find((u) => u.id === cosignerDoctorId && u.deletedAt === null);
    if (!cosigner) throw new NotFoundError('Consultant not found.');
    assertTenantScope(db, session, cosigner.tenantId, 'users', cosigner.id);

    doc.status = 'pending_cosign';
    doc.cosignRequestedToDoctorId = cosigner.id;
    doc.cosignRequestedToDoctorName = cosigner.fullName;
    doc.version += 1;
    doc.updatedAt = nowISO();
    doc.updatedBy = session.userId;
    persistDb(db);
    return doc;
  },

  cosignDocument(session: SessionContext, docId: string): ClinicalDocument {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.sign', 'clinical_notes');
    const doc = db.clinicalDocuments.find((d) => d.id === docId && d.deletedAt === null);
    if (!doc) throw new NotFoundError('Clinical document not found.');
    assertTenantScope(db, session, doc.tenantId, 'clinical_notes', docId);
    if (doc.status === 'signed') throw new ValidationError('Document is already signed.');

    const ts = nowISO();
    doc.status = 'signed';
    doc.signedBy = doc.doctorId;
    doc.signedByName = doc.doctorName;
    doc.signedAt = ts;
    doc.cosignedBy = session.userId;
    doc.cosignedByName = session.userName;
    doc.cosignedAt = ts;
    doc.version += 1;
    doc.updatedAt = ts;
    doc.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'sign',
      resource: 'clinical_notes',
      recordId: doc.id,
      summary: `Co-signed ${doc.documentNumber} for ${doc.patientUhid}`,
    });
    persistDb(db);
    return doc;
  },

  addDocumentAddendum(session: SessionContext, docId: string, note: string): ClinicalDocument {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.update', 'clinical_notes');
    const doc = db.clinicalDocuments.find((d) => d.id === docId && d.deletedAt === null);
    if (!doc) throw new NotFoundError('Clinical document not found.');
    assertTenantScope(db, session, doc.tenantId, 'clinical_notes', docId);
    if (doc.status !== 'signed') {
      throw new ValidationError('Addenda only apply to signed documents.');
    }
    if (!note.trim() || note.trim().length < 5) {
      throw new ValidationError('Addendum text (min 5 chars) is required.');
    }

    const ts = nowISO();
    const canSign = hasPermission(session, 'clinical_notes.sign');
    const addendum: DocumentAddendum = {
      id: generateId('add'),
      addendumNumber: doc.addenda.length + 1,
      note: note.trim(),
      authoredBy: session.userId,
      authoredByName: session.userName,
      authoredAt: ts,
      cosignedBy: canSign ? session.userId : undefined,
      cosignedByName: canSign ? session.userName : undefined,
      cosignedAt: canSign ? ts : undefined,
    };
    doc.addenda.push(addendum);
    doc.version += 1;
    doc.updatedAt = ts;
    doc.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'clinical_notes',
      recordId: doc.id,
      summary: `Appended addendum #${addendum.addendumNumber} to signed ${doc.documentNumber}`,
      reason: note.trim(),
    });
    persistDb(db);
    return doc;
  },

  listOrdersForEncounter(session: SessionContext, encounterId: string): ClinicalOrder[] {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    return filterTenantRecords(session, db.clinicalOrders).filter((o) => o.encounterId === encounterId);
  },
};
