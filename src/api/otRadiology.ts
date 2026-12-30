import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Charge } from '../types/opd';
import type {
  OtBooking,
  OtBookingStatus,
  OtConsumableLine,
  OtRoom,
  OtRoomStatus,
  OtRoomType,
  RadModality,
  RadOrder,
  RadOrderStatus,
} from '../types/erIcuOtRad';
import { allocateNumber, generateId, getDb, persistDb, recordTombstone } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { OT_TRANSITIONS, RAD_TRANSITIONS, assertTransition } from '../utils/stateMachine';
import { nowISO } from '../utils/format';

export const OT_EQUIPMENT_CATALOG = [
  'C-Arm Fluoroscopy',
  'Laparoscopy Tower 4K',
  'Anaesthesia Workstation A1',
  'Orthopaedic Fracture Table',
  'Operating Microscope',
  'Harmonic Scalpel',
  'Heart-Lung Bypass Console',
];

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function overlaps(s1: string, e1: string, s2: string, e2: string): boolean {
  return toMinutes(s1) < toMinutes(e2) && toMinutes(s2) < toMinutes(e1);
}

export const otApi = {
  getBoard(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'ot.view', 'ot');
    const rooms = db.otRooms.filter((r) => r.branchId === session.branchId);
    const bookings = filterTenantRecords(session, db.otBookings)
      .filter((b) => b.branchId === session.branchId)
      .sort((a, b) => `${a.scheduledDate} ${a.startTime}`.localeCompare(`${b.scheduledDate} ${b.startTime}`));
    const surgicalItems = filterTenantRecords(session, db.storeItems).filter(
      (i) =>
        (!i.hospitalId || !session.hospitalId || i.hospitalId === session.hospitalId) &&
        i.isActive !== false &&
        (i.category === 'surgical_consumable' ||
          i.category === 'general' ||
          i.category === 'Surgical' ||
          i.category === 'Consumable' ||
          i.category === 'Implant' ||
          i.category === 'Equipment')
    );
    const storeBatches = filterTenantRecords(session, db.stockBatches).filter((b) => b.qtyAvailable > 0);
    return { rooms, bookings, surgicalItems, storeBatches, equipmentCatalog: OT_EQUIPMENT_CATALOG };
  },

  getLetterhead(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'ot.view', 'ot');
    return db.hospitals.find(
      (h) => h.tenantId === session.tenantId && h.id === session.hospitalId && h.deletedAt === null
    )?.letterhead;
  },

  saveRoom(
    session: SessionContext,
    input: {
      id?: string;
      name: string;
      code: string;
      specialty: string;
      department?: string;
      floor?: string;
      capacity?: number;
      otType?: OtRoomType;
      equipmentAvailable?: string[];
      assignedStaff?: string;
      status?: OtRoomStatus;
      isEmergencyDedicated?: boolean;
      notes?: string;
    }
  ): OtRoom {
    const db = getDb();
    requirePermission(db, session, input.id ? 'ot.update' : 'ot.create', 'ot');

    const name = input.name.trim();
    const code = input.code.trim().toUpperCase();
    if (!name || !code) {
      throw new ValidationError('OT Room name and OT number/code are required.');
    }

    const dup = db.otRooms.find(
      (r) =>
        r.branchId === session.branchId &&
        r.code.trim().toUpperCase() === code &&
        r.id !== input.id
    );
    if (dup) {
      throw new ValidationError(`An OT room with code "${code}" already exists in this branch.`);
    }

    const status: OtRoomStatus = input.status ?? 'available';
    const isActive = status !== 'inactive';
    const isEmergencyDedicated = Boolean(input.isEmergencyDedicated || input.otType === 'Emergency');

    if (input.id) {
      const existing = db.otRooms.find((r) => r.id === input.id);
      if (!existing) throw new NotFoundError('OT Room not found.');
      const br = db.branches.find((b) => b.id === existing.branchId && b.deletedAt === null);
      if (br) assertTenantScope(db, session, br.tenantId, 'ot', existing.id);

      Object.assign(existing, {
        tenantId: session.tenantId,
        name,
        code,
        specialty: input.specialty.trim() || 'General Surgery',
        department: input.department?.trim() || existing.department,
        floor: input.floor?.trim() || existing.floor,
        capacity: input.capacity !== undefined ? Math.max(1, Number(input.capacity) || 1) : existing.capacity ?? 1,
        otType: input.otType ?? existing.otType ?? 'General',
        equipmentAvailable: input.equipmentAvailable ?? existing.equipmentAvailable ?? [],
        assignedStaff: input.assignedStaff?.trim() ?? existing.assignedStaff,
        status,
        isActive,
        notes: input.notes?.trim() ?? existing.notes,
        isEmergencyDedicated,
      });

      recordAudit(db, session, {
        action: 'update',
        resource: 'ot',
        recordId: existing.id,
        summary: `Updated OT Room ${code} (${name}) — status: ${status}`,
      });
      persistDb(db);
      return existing;
    }

    const room: OtRoom = {
      id: generateId('otr'),
      tenantId: session.tenantId,
      branchId: session.branchId,
      name,
      code,
      specialty: input.specialty.trim() || 'General Surgery',
      department: input.department?.trim() || 'Operation Theatre',
      floor: input.floor?.trim() || '2nd Floor',
      capacity: Math.max(1, Number(input.capacity) || 1),
      otType: input.otType ?? 'General',
      equipmentAvailable: input.equipmentAvailable ?? [],
      assignedStaff: input.assignedStaff?.trim() || undefined,
      status,
      isActive,
      notes: input.notes?.trim() || undefined,
      isEmergencyDedicated,
    };
    db.otRooms.push(room);
    recordAudit(db, session, {
      action: 'create',
      resource: 'ot',
      recordId: room.id,
      summary: `Created OT Room ${room.code} (${room.name})`,
    });
    persistDb(db);
    return room;
  },

  setRoomStatus(session: SessionContext, roomId: string, status: OtRoomStatus): OtRoom {
    const db = getDb();
    requirePermission(db, session, 'ot.update', 'ot');
    const room = db.otRooms.find((r) => r.id === roomId);
    if (!room) throw new NotFoundError('OT Room not found.');
    const br = db.branches.find((b) => b.id === room.branchId && b.deletedAt === null);
    if (br) assertTenantScope(db, session, br.tenantId, 'ot', room.id);

    room.status = status;
    room.isActive = status !== 'inactive';
    recordAudit(db, session, {
      action: 'update',
      resource: 'ot',
      recordId: room.id,
      summary: `OT Room ${room.code} status -> ${status}`,
    });
    persistDb(db);
    return room;
  },

  deleteUnusedRoom(session: SessionContext, roomId: string): void {
    const db = getDb();
    requirePermission(db, session, 'ot.update', 'ot');
    const idx = db.otRooms.findIndex((r) => r.id === roomId);
    if (idx === -1) throw new NotFoundError('OT Room not found.');
    const room = db.otRooms[idx];
    const br = db.branches.find((b) => b.id === room.branchId && b.deletedAt === null);
    if (br) assertTenantScope(db, session, br.tenantId, 'ot', room.id);

    const used = db.otBookings.some(
      (b) => b.otRoomId === roomId && b.deletedAt === null
    );
    if (used) {
      throw new ValidationError(
        `Cannot delete OT Room "${room.name}" because it has existing booking history. Deactivate it instead.`
      );
    }
    db.otRooms.splice(idx, 1);
    recordTombstone('otRooms', room.id);
    recordAudit(db, session, {
      action: 'update',
      resource: 'ot',
      recordId: room.id,
      summary: `Deleted unused OT Room ${room.code} (${room.name})`,
    });
    persistDb(db);
  },

  bookSurgery(
    session: SessionContext,
    input: {
      patientId: string;
      admissionId?: string;
      erEncounterId?: string;
      procedureName: string;
      specialty: string;
      otRoomId: string;
      scheduledDate: string;
      startTime: string;
      endTime: string;
      isEmergency: boolean;
      priority?: 'routine' | 'urgent' | 'emergency';
      preOpInstructions?: string;
      allowEmergencyOverride?: boolean;
      surgeonId: string;
      anaesthetistId: string;
      nurseIds: string[];
      equipmentTags: string[];
      consentVerified: boolean;
    }
  ): OtBooking {
    const db = getDb();
    requirePermission(db, session, 'ot.create', 'ot');

    if (!input.procedureName.trim()) throw new ValidationError('Surgical procedure name is required.');
    if (toMinutes(input.endTime) <= toMinutes(input.startTime)) {
      throw new ValidationError('OT end time must be after start time.');
    }

    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const room = db.otRooms.find((r) => r.id === input.otRoomId);
    if (!room) throw new NotFoundError('Selected OT Room not found.');
    const roomBranch = db.branches.find((br) => br.id === room.branchId && br.deletedAt === null);
    if (!roomBranch) throw new NotFoundError('OT Room branch not found.');
    assertTenantScope(db, session, roomBranch.tenantId, 'ot', room.id);

    if (room.isActive === false || room.status === 'inactive') {
      throw new ValidationError(`OT Room "${room.name}" is inactive and cannot be booked.`);
    }
    if (room.status === 'maintenance') {
      throw new ValidationError(`OT Room "${room.name}" is currently under maintenance and cannot be booked.`);
    }

    if (input.admissionId) {
      const adm = db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null);
      if (!adm) throw new NotFoundError('Linked IPD admission not found.');
      assertTenantScope(db, session, adm.tenantId, 'ipd', adm.id);
    }

    const surgeon = db.users.find((u) => u.id === input.surgeonId && u.deletedAt === null);
    const anaesthetist = db.users.find((u) => u.id === input.anaesthetistId && u.deletedAt === null);
    if (!surgeon || !anaesthetist) throw new NotFoundError('Surgeon or Anaesthetist not found.');
    assertTenantScope(db, session, surgeon.tenantId, 'users', surgeon.id);
    assertTenantScope(db, session, anaesthetist.tenantId, 'users', anaesthetist.id);
    const nurses = db.users.filter((u) => input.nurseIds.includes(u.id) && u.deletedAt === null);
    for (const n of nurses) {
      assertTenantScope(db, session, n.tenantId, 'users', n.id);
    }

    // Conflict detection across room, surgeon, anaesthetist, nurses, and equipment
    const activeSameDay = db.otBookings.filter(
      (b) =>
        b.tenantId === session.tenantId &&
        b.branchId === session.branchId &&
        b.scheduledDate === input.scheduledDate &&
        b.status !== 'cancelled' &&
        b.status !== 'postponed' &&
        b.status !== 'completed' &&
        b.deletedAt === null &&
        overlaps(input.startTime, input.endTime, b.startTime, b.endTime)
    );

    const conflicts: string[] = [];
    for (const b of activeSameDay) {
      if (b.otRoomId === input.otRoomId) conflicts.push(`OT Room (${room.name} busy with ${b.otNumber})`);
      if (b.surgeonId === input.surgeonId) conflicts.push(`Surgeon (${surgeon.fullName} in ${b.otNumber})`);
      if (b.anaesthetistId === input.anaesthetistId) conflicts.push(`Anaesthetist (${anaesthetist.fullName} in ${b.otNumber})`);
      const busyNurses = b.nurseIds.filter((nid) => input.nurseIds.includes(nid));
      if (busyNurses.length > 0) {
        const names = busyNurses.map((id) => nurses.find((n) => n.id === id)?.fullName ?? id).join(', ');
        conflicts.push(`OT Nurse (${names} in ${b.otNumber})`);
      }
      const busyEquip = b.equipmentTags.filter((eq) => input.equipmentTags.includes(eq));
      if (busyEquip.length > 0) {
        conflicts.push(`Equipment (${busyEquip.join(', ')} allocated to ${b.otNumber})`);
      }
    }

    if (conflicts.length > 0 && !(input.isEmergency && input.allowEmergencyOverride)) {
      throw new ValidationError(`OT Resource Conflict Detected: ${conflicts.join('; ')}.`);
    }

    const ts = nowISO();
    const otNumber = allocateNumber(db, session.tenantId, session.branchId, 'ot', session.userId);
    const booking: OtBooking = {
      id: generateId('ot'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      otNumber,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      payerClass: patient.payerClass,
      admissionId: input.admissionId,
      erEncounterId: input.erEncounterId,
      procedureName: input.procedureName.trim(),
      specialty: input.specialty.trim() || 'General Surgery',
      otRoomId: room.id,
      otRoomName: room.name,
      scheduledDate: input.scheduledDate,
      startTime: input.startTime,
      endTime: input.endTime,
      isEmergency: input.isEmergency || input.priority === 'emergency',
      priority: input.priority ?? (input.isEmergency ? 'emergency' : 'routine'),
      preOpInstructions: input.preOpInstructions?.trim() || undefined,
      surgeonId: surgeon.id,
      surgeonName: surgeon.fullName,
      anaesthetistId: anaesthetist.id,
      anaesthetistName: anaesthetist.fullName,
      nurseIds: nurses.map((n) => n.id),
      nurseNames: nurses.map((n) => n.fullName),
      equipmentTags: input.equipmentTags,
      status: input.isEmergency ? 'approved' : 'requested',
      consentVerified: input.consentVerified,
      preOpChecklist: {
        fastingConfirmed: input.isEmergency,
        siteMarked: false,
        investigationsReviewed: input.isEmergency,
        bloodReserved: false,
      },
      whoChecklist: {
        signInDone: false,
        timeOutDone: false,
        signOutDone: false,
      },
      swabInstrumentCount: {
        swabsInitial: 10,
        swabsFinal: 10,
        instrumentsMatched: true,
      },
      consumablesUsed: [],
      consumablesPosted: false,
      consumablesChargeIds: [],
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    db.otBookings.unshift(booking);
    recordAudit(db, session, {
      action: 'create',
      resource: 'ot',
      recordId: booking.id,
      summary: `${input.isEmergency ? 'Emergency OT Insertion' : 'Scheduled OT Booking'} ${otNumber}: ${booking.procedureName} (${room.name})`,
    });
    persistDb(db);
    return booking;
  },

  updateChecklists(
    session: SessionContext,
    bookingId: string,
    patch: {
      consentVerified?: boolean;
      preOpChecklist?: Partial<OtBooking['preOpChecklist']>;
      signInDone?: boolean;
      timeOutDone?: boolean;
      signOutDone?: boolean;
    }
  ): OtBooking {
    const db = getDb();
    requirePermission(db, session, 'ot.update', 'ot');
    const b = db.otBookings.find((x) => x.id === bookingId && x.deletedAt === null);
    if (!b) throw new NotFoundError('OT booking not found.');
    assertTenantScope(db, session, b.tenantId, 'ot', bookingId);

    const ts = nowISO();
    if (patch.consentVerified !== undefined) b.consentVerified = patch.consentVerified;
    if (patch.preOpChecklist) Object.assign(b.preOpChecklist, patch.preOpChecklist);
    if (patch.signInDone !== undefined) {
      b.whoChecklist.signInDone = patch.signInDone;
      b.whoChecklist.signInByName = patch.signInDone ? session.userName : undefined;
      b.whoChecklist.signInAt = patch.signInDone ? ts : undefined;
    }
    if (patch.timeOutDone !== undefined) {
      b.whoChecklist.timeOutDone = patch.timeOutDone;
      b.whoChecklist.timeOutByName = patch.timeOutDone ? session.userName : undefined;
      b.whoChecklist.timeOutAt = patch.timeOutDone ? ts : undefined;
    }
    if (patch.signOutDone !== undefined) {
      b.whoChecklist.signOutDone = patch.signOutDone;
      b.whoChecklist.signOutByName = patch.signOutDone ? session.userName : undefined;
      b.whoChecklist.signOutAt = patch.signOutDone ? ts : undefined;
    }
    b.updatedAt = ts;
    b.version += 1;
    persistDb(db);
    return b;
  },

  transitionStatus(
    session: SessionContext,
    bookingId: string,
    nextStatus: OtBookingStatus,
    reason?: string
  ): OtBooking {
    const db = getDb();
    const perm = nextStatus === 'approved' ? 'ot.approve' : 'ot.update';
    requirePermission(db, session, perm, 'ot');
    const b = db.otBookings.find((x) => x.id === bookingId && x.deletedAt === null);
    if (!b) throw new NotFoundError('OT booking not found.');
    assertTenantScope(db, session, b.tenantId, 'ot', bookingId);

    assertTransition('OT Booking', OT_TRANSITIONS, b.status, nextStatus);

    if (nextStatus === 'pre_op_ready') {
      if (!b.consentVerified) {
        throw new ValidationError('Pre-op readiness blocked: Surgical & anaesthesia consent must be verified.');
      }
      if (!b.preOpChecklist.siteMarked || !b.preOpChecklist.fastingConfirmed) {
        throw new ValidationError('Pre-op checklist requires Fasting Confirmed and Site Marked.');
      }
    }

    if (nextStatus === 'in_theatre') {
      if (!b.whoChecklist.signInDone || !b.whoChecklist.timeOutDone) {
        throw new ValidationError(
          'WHO Surgical Safety Checklist Gate: "Sign-In" and "Time-Out" must be completed before moving patient In Theatre.'
        );
      }
    }

    if (nextStatus === 'completed') {
      if (!b.whoChecklist.signOutDone) {
        throw new ValidationError('Complete WHO "Sign-Out" before closing surgical case.');
      }
      if (b.swabInstrumentCount.swabsInitial !== b.swabInstrumentCount.swabsFinal || !b.swabInstrumentCount.instrumentsMatched) {
        throw new ValidationError('Swab and instrument count mismatch must be reconciled before case completion.');
      }
    }

    if ((nextStatus === 'cancelled' || nextStatus === 'postponed') && (!reason || reason.trim().length < 4)) {
      throw new ValidationError(`Reason (min 4 chars) is required to mark OT "${nextStatus}".`);
    }

    const ts = nowISO();
    b.status = nextStatus;
    if (reason) b.cancelOrPostponeReason = reason.trim();
    b.updatedAt = ts;
    b.updatedBy = session.userId;
    b.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'ot',
      recordId: b.id,
      summary: `OT ${b.otNumber} -> ${nextStatus}`,
      reason: reason?.trim(),
    });
    persistDb(db);
    return b;
  },

  saveIntraOpRecord(
    session: SessionContext,
    bookingId: string,
    input: {
      anaesthesiaRecord?: OtBooking['anaesthesiaRecord'];
      operationNote?: string;
      swabsInitial?: number;
      swabsFinal?: number;
      instrumentsMatched?: boolean;
      postOpOrders?: string;
    }
  ): OtBooking {
    const db = getDb();
    requirePermission(db, session, 'ot.update', 'ot');
    const b = db.otBookings.find((x) => x.id === bookingId && x.deletedAt === null);
    if (!b) throw new NotFoundError('OT booking not found.');
    assertTenantScope(db, session, b.tenantId, 'ot', bookingId);

    if (input.anaesthesiaRecord) b.anaesthesiaRecord = input.anaesthesiaRecord;
    if (input.operationNote !== undefined) b.operationNote = input.operationNote.trim();
    if (input.postOpOrders !== undefined) b.postOpOrders = input.postOpOrders.trim();
    if (input.swabsInitial !== undefined) b.swabInstrumentCount.swabsInitial = input.swabsInitial;
    if (input.swabsFinal !== undefined) b.swabInstrumentCount.swabsFinal = input.swabsFinal;
    if (input.instrumentsMatched !== undefined) b.swabInstrumentCount.instrumentsMatched = input.instrumentsMatched;
    b.swabInstrumentCount.verifiedByName = session.userName;
    b.updatedAt = nowISO();
    persistDb(db);
    return b;
  },

  postImplantAndConsumables(
    session: SessionContext,
    bookingId: string,
    lines: OtConsumableLine[]
  ): OtBooking {
    const db = getDb();
    requirePermission(db, session, 'ot.update', 'ot');
    const b = db.otBookings.find((x) => x.id === bookingId && x.deletedAt === null);
    if (!b) throw new NotFoundError('OT booking not found.');
    assertTenantScope(db, session, b.tenantId, 'ot', bookingId);

    if (b.consumablesPosted) {
      throw new ValidationError(
        `Consumables & implants for ${b.otNumber} have already been deducted from stock and billed (idempotent single-post enforced).`
      );
    }
    if (lines.length === 0) {
      throw new ValidationError('Add at least one surgical consumable or implant item to post.');
    }

    const ts = nowISO();
    const chargeIds: string[] = [];

    for (let idx = 0; idx < lines.length; idx++) {
      const ln = lines[idx];
      if (ln.quantity <= 0) throw new ValidationError(`Invalid quantity for ${ln.itemName}.`);

      // FEFO stock deduction across available non-expired batches for storeItemId
      const today = ts.slice(0, 10);
      const matchingBatches = db.stockBatches
        .filter(
          (sb) =>
            sb.tenantId === session.tenantId &&
            sb.storeItemId === ln.storeItemId &&
            sb.qtyAvailable > 0 &&
            sb.expiryDate > today &&
            sb.deletedAt === null
        )
        .sort((a, z) => a.expiryDate.localeCompare(z.expiryDate));
      const totalAvail = matchingBatches.reduce((s, sb) => s + sb.qtyAvailable, 0);
      if (totalAvail < ln.quantity) {
        throw new ValidationError(`Insufficient non-expired stock for "${ln.itemName}" (Available: ${totalAvail}, Requested: ${ln.quantity}).`);
      }

      let remaining = ln.quantity;
      for (const batch of matchingBatches) {
        if (remaining <= 0) break;
        const take = Math.min(batch.qtyAvailable, remaining);
        batch.qtyAvailable -= take;
        batch.updatedAt = ts;
        remaining -= take;
      }

      const sourceRef = `ot_consumable:${b.otNumber}:${ln.storeItemId}:${idx}`;
      const existingChg = db.charges.find((c) => c.sourceRef === sourceRef && c.deletedAt === null);
      if (!existingChg) {
        const lineTotal = Math.round(ln.unitPricePaise * ln.quantity * 1.12);
        const chg: Charge = {
          id: generateId('chg'),
          tenantId: session.tenantId,
          hospitalId: b.hospitalId,
          branchId: b.branchId,
          patientId: b.patientId,
          sourceRef,
          serviceId: ln.storeItemId,
          serviceName: `${ln.isImplant ? 'Implant: ' : 'OT Consumable: '}${ln.itemName}${ln.serialOrLotNumber ? ` (Lot ${ln.serialOrLotNumber})` : ''}`,
          category: 'procedure',
          doctorId: b.surgeonId,
          doctorName: b.surgeonName,
          priceList: b.payerClass,
          quantity: ln.quantity,
          unitPricePaise: ln.unitPricePaise,
          gstPercent: 12,
          totalPaise: lineTotal,
          description: `OT ${b.otNumber} · ${b.procedureName}`,
          status: 'unbilled',
          createdAt: ts,
          createdBy: session.userId,
          updatedAt: ts,
          updatedBy: session.userId,
          version: 1,
          deletedAt: null,
        };
        db.charges.unshift(chg);
        chargeIds.push(chg.id);
      } else {
        chargeIds.push(existingChg.id);
      }
    }

    b.consumablesUsed = lines;
    b.consumablesPosted = true;
    b.consumablesChargeIds = chargeIds;
    b.updatedAt = ts;
    b.version += 1;

    recordAudit(db, session, {
      action: 'create',
      resource: 'ot',
      recordId: b.id,
      summary: `Posted ${lines.length} OT implant/consumable line(s) to stock & billing for ${b.otNumber}`,
    });
    persistDb(db);
    return b;
  },
};

export const radiologyApi = {
  getLetterhead(session: SessionContext, hospitalId?: string) {
    const db = getDb();
    requirePermission(db, session, 'radiology.view', 'radiology');
    const hosp =
      db.hospitals.find((h) => h.tenantId === session.tenantId && (hospitalId ? h.id === hospitalId : true) && h.deletedAt === null) ??
      db.hospitals.find((h) => h.tenantId === session.tenantId && h.deletedAt === null);
    return hosp?.letterhead;
  },

  getBoard(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'radiology.view', 'radiology');
    const orders = filterTenantRecords(session, db.radOrders)
      .filter((r) => r.branchId === session.branchId)
      .sort((a, b) => b.orderedAt.localeCompare(a.orderedAt));
    const templates = db.radReportTemplates;
    return { orders, templates };
  },

  createOrder(
    session: SessionContext,
    input: {
      patientId: string;
      modality: RadModality;
      studyName: string;
      priority: 'routine' | 'urgent' | 'stat';
      clinicalIndication: string;
      unitPricePaise?: number;
    }
  ): RadOrder {
    const db = getDb();
    requirePermission(db, session, 'radiology.create', 'radiology');
    if (!input.studyName.trim()) throw new ValidationError('Radiology study name is required.');

    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const ts = nowISO();
    const accessionNumber = allocateNumber(db, session.tenantId, session.branchId, 'rad', session.userId);
    const defaultPrice: Record<RadModality, number> = {
      'X-Ray': 65000,
      USG: 140000,
      CT: 420000,
      MRI: 750000,
      Mammography: 240000,
    };
    const unitPrice = input.unitPricePaise ?? defaultPrice[input.modality];

    const chg: Charge = {
      id: generateId('chg'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      patientId: patient.id,
      sourceRef: `rad_order:${accessionNumber}`,
      serviceId: `rad-${input.modality.toLowerCase()}`,
      serviceName: `${input.modality}: ${input.studyName.trim()}`,
      category: 'radiology',
      doctorId: session.userId,
      doctorName: session.userName,
      priceList: patient.payerClass,
      quantity: 1,
      unitPricePaise: unitPrice,
      gstPercent: 0,
      totalPaise: unitPrice,
      description: `Radiology Accession ${accessionNumber}`,
      status: 'unbilled',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.charges.unshift(chg);

    const order: RadOrder = {
      id: generateId('rad'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      accessionNumber,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      payerClass: patient.payerClass,
      orderedByDoctorId: session.userId,
      orderedByDoctorName: session.userName,
      modality: input.modality,
      studyName: input.studyName.trim(),
      priority: input.priority,
      clinicalIndication: input.clinicalIndication.trim() || 'Diagnostic imaging evaluation',
      status: 'ordered',
      orderedAt: ts,
      criticalFinding: false,
      chargeId: chg.id,
      dicomViewerPlaceholderUrl: `pacs://viewer/${accessionNumber}?status=integration_pending`,
      pacsIntegrationNote: 'DICOMweb / PACS viewer integration planned; placeholder study link active for demo.',
      reportVersions: [],
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.radOrders.unshift(order);
    persistDb(db);
    return order;
  },

  scheduleOrder(session: SessionContext, orderId: string, scheduledAt: string, roomOrMachine: string): RadOrder {
    const db = getDb();
    requirePermission(db, session, 'radiology.update', 'radiology');
    const ord = db.radOrders.find((r) => r.id === orderId && r.deletedAt === null);
    if (!ord) throw new NotFoundError('Radiology order not found.');
    assertTenantScope(db, session, ord.tenantId, 'radiology', orderId);
    assertTransition('Radiology order', RAD_TRANSITIONS, ord.status, 'scheduled');

    ord.status = 'scheduled';
    ord.scheduledAt = scheduledAt;
    ord.roomOrMachine = roomOrMachine.trim() || `${ord.modality} Suite 1`;
    ord.updatedAt = nowISO();
    ord.version += 1;
    persistDb(db);
    return ord;
  },

  updateStatus(session: SessionContext, orderId: string, nextStatus: RadOrderStatus): RadOrder {
    const db = getDb();
    requirePermission(db, session, 'radiology.update', 'radiology');
    const ord = db.radOrders.find((r) => r.id === orderId && r.deletedAt === null);
    if (!ord) throw new NotFoundError('Radiology order not found.');
    assertTenantScope(db, session, ord.tenantId, 'radiology', orderId);
    assertTransition('Radiology order', RAD_TRANSITIONS, ord.status, nextStatus);

    ord.status = nextStatus;
    ord.updatedAt = nowISO();
    ord.version += 1;
    persistDb(db);
    return ord;
  },

  saveReportVersion(
    session: SessionContext,
    orderId: string,
    input: {
      stage: 'preliminary' | 'final' | 'addendum';
      findings: string;
      impression: string;
      criticalFinding: boolean;
    }
  ): RadOrder {
    const db = getDb();
    const isFinal = input.stage === 'final' || input.stage === 'addendum';
    if (isFinal && !hasPermission(session, 'radiology.sign')) {
      throw new ForbiddenError('Signing Final Radiology reports requires "radiology.sign" permission.');
    }
    requirePermission(db, session, isFinal ? 'radiology.sign' : 'radiology.update', 'radiology');

    const ord = db.radOrders.find((r) => r.id === orderId && r.deletedAt === null);
    if (!ord) throw new NotFoundError('Radiology order not found.');
    assertTenantScope(db, session, ord.tenantId, 'radiology', orderId);
    if (ord.status === 'cancelled') {
      throw new ValidationError('Cannot author radiology report for a cancelled order.');
    }
    if (input.stage === 'preliminary' && ord.status === 'final') {
      throw new ValidationError('Finalized radiology report cannot be reverted to preliminary; issue an addendum instead.');
    }
    if (input.stage === 'addendum' && ord.status !== 'final') {
      throw new ValidationError('Radiology addendum requires an existing signed Final report.');
    }
    if (!input.findings.trim() || !input.impression.trim()) {
      throw new ValidationError('Radiology findings and impression are required.');
    }

    const ts = nowISO();
    const nextVer = ord.reportVersions.length + 1;
    ord.reportVersions.push({
      versionNumber: nextVer,
      stage: input.stage,
      findings: input.findings.trim(),
      impression: input.impression.trim(),
      authoredById: session.userId,
      authoredByName: session.userName,
      authoredAt: ts,
      signedById: isFinal ? session.userId : undefined,
      signedByName: isFinal ? session.userName : undefined,
      signedAt: isFinal ? ts : undefined,
    });

    if (input.stage === 'preliminary' && ord.status !== 'final') {
      ord.status = 'preliminary';
    }
    if (input.stage === 'final') {
      ord.status = 'final';
      ord.finalizedAt = ts;
      const mins = Math.max(1, Math.round((new Date(ts).getTime() - new Date(ord.orderedAt).getTime()) / 60000));
      ord.tatMinutes = mins;
    }
    if (input.criticalFinding) {
      ord.criticalFinding = true;
    }
    ord.updatedAt = ts;
    ord.version += 1;

    recordAudit(db, session, {
      action: isFinal ? 'sign' : 'update',
      resource: 'radiology',
      recordId: ord.id,
      summary: `Radiology ${ord.accessionNumber} v${nextVer} (${input.stage})${input.criticalFinding ? ' [CRITICAL FINDING]' : ''}`,
    });
    persistDb(db);
    return ord;
  },

  acknowledgeCriticalFinding(session: SessionContext, orderId: string, readBackNote: string): RadOrder {
    const db = getDb();
    requirePermission(db, session, 'radiology.update', 'radiology');
    const ord = db.radOrders.find((r) => r.id === orderId && r.deletedAt === null);
    if (!ord) throw new NotFoundError('Radiology order not found.');
    assertTenantScope(db, session, ord.tenantId, 'radiology', orderId);
    if (!ord.criticalFinding) throw new ValidationError('No critical finding flagged on this study.');
    if (!readBackNote || readBackNote.trim().length < 5) {
      throw new ValidationError('Critical finding read-back acknowledgement note (min 5 chars) is required.');
    }

    const ts = nowISO();
    ord.criticalReadBackNote = readBackNote.trim();
    ord.criticalAcknowledgedByName = session.userName;
    ord.criticalAcknowledgedAt = ts;
    ord.updatedAt = ts;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'radiology',
      recordId: ord.id,
      summary: `Critical radiology finding read-back acknowledged for ${ord.accessionNumber}`,
      reason: readBackNote.trim(),
    });
    persistDb(db);
    return ord;
  },
};
