import { NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Charge } from '../types/opd';
import type {
  AmbulanceTrip,
  AmbulanceTripStatus,
  AmbulanceVehicle,
  BiomedAsset,
  BiomedBreakdown,
  BiomedServiceLog,
  ControlledDocument,
  GrievanceCategory,
  GrievanceTicket,
  HaiCase,
  HaiStatus,
  HaiType,
  HandHygieneAudit,
  IncidentStatus,
  MortuaryRecord,
  QualityChecklist,
  QualityIncident,
  QualityIndicator,
} from '../types/support';
import { allocateNumber, generateId, getDb, persistDb, type HmsDatabase } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import {
  AMBULANCE_TRIP_TRANSITIONS,
  GRIEVANCE_TRANSITIONS,
  INCIDENT_TRANSITIONS,
  MORTUARY_TRANSITIONS,
  assertTransition,
} from '../utils/stateMachine';
import { nowISO } from '../utils/format';

function isCalibrationOverdue(asset: BiomedAsset, today: string): boolean {
  return asset.status !== 'condemned' && asset.nextCalibrationDate < today;
}

export const biomedicalApi = {
  getWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'biomedical.view', 'biomedical');
    const today = nowISO().slice(0, 10);
    const assets = filterTenantRecords(session, db.biomedAssets)
      .filter((a) => a.branchId === session.branchId)
      .map((a) => {
        const overdue = isCalibrationOverdue(a, today);
        if (overdue && a.status === 'operational') {
          a.status = 'calibration_overdue';
        }
        return { ...a, isCalibrationOverdue: overdue };
      });
    const serviceLogs = filterTenantRecords(session, db.biomedServiceLogs)
      .filter((l) => l.branchId === session.branchId)
      .sort((a, b) => b.performedDate.localeCompare(a.performedDate));
    const breakdowns = filterTenantRecords(session, db.biomedBreakdowns)
      .filter((b) => b.branchId === session.branchId)
      .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt));
    return { assets, serviceLogs, breakdowns };
  },

  registerAsset(
    session: SessionContext,
    input: {
      assetCode: string;
      name: string;
      manufacturer: string;
      model: string;
      serialNumber: string;
      department: string;
      location: string;
      purchaseDate: string;
      warrantyUntil: string;
      amcVendor?: string;
      amcExpiry?: string;
      nextPmDate: string;
      nextCalibrationDate: string;
    }
  ): BiomedAsset {
    const db = getDb();
    requirePermission(db, session, 'biomedical.create', 'biomedical');
    if (!input.assetCode.trim() || !input.name.trim()) {
      throw new ValidationError('Asset code and equipment name are required.');
    }
    const today = nowISO().slice(0, 10);
    const ts = nowISO();
    const overdueCal = input.nextCalibrationDate < today;
    const asset: BiomedAsset = {
      id: generateId('bme'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      assetCode: input.assetCode.trim().toUpperCase(),
      name: input.name.trim(),
      manufacturer: input.manufacturer.trim() || 'Standard Medical Systems',
      model: input.model.trim() || 'Pro-Series',
      serialNumber: input.serialNumber.trim() || `SN-${Date.now().toString().slice(-6)}`,
      department: input.department.trim() || 'ICU',
      location: input.location.trim() || 'Floor 2',
      purchaseDate: input.purchaseDate || today,
      warrantyUntil: input.warrantyUntil || today,
      amcVendor: input.amcVendor?.trim(),
      amcExpiry: input.amcExpiry || undefined,
      nextPmDate: input.nextPmDate,
      nextCalibrationDate: input.nextCalibrationDate,
      status: overdueCal ? 'calibration_overdue' : 'operational',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.biomedAssets.unshift(asset);
    recordAudit(db, session, {
      action: 'create',
      resource: 'biomedical',
      recordId: asset.id,
      summary: `Registered biomedical asset ${asset.assetCode} (${asset.name})`,
    });
    persistDb(db);
    return asset;
  },

  recordServiceLog(
    session: SessionContext,
    input: {
      assetId: string;
      kind: 'pm' | 'calibration';
      performedDate: string;
      performedBy: string;
      certificateNo: string;
      result: 'pass' | 'fail';
      nextDueDate: string;
      notes?: string;
    }
  ): BiomedServiceLog {
    const db = getDb();
    requirePermission(db, session, 'biomedical.update', 'biomedical');
    const asset = db.biomedAssets.find((a) => a.id === input.assetId && a.deletedAt === null);
    if (!asset) throw new NotFoundError('Biomedical asset not found.');
    assertTenantScope(db, session, asset.tenantId, 'biomedical', asset.id);

    const ts = nowISO();
    const today = ts.slice(0, 10);
    const log: BiomedServiceLog = {
      id: generateId('bml'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      assetId: asset.id,
      assetCode: asset.assetCode,
      assetName: asset.name,
      kind: input.kind,
      performedDate: input.performedDate || today,
      performedBy: input.performedBy.trim() || session.userName,
      certificateNo: input.certificateNo.trim() || `CERT-${Date.now().toString().slice(-5)}`,
      result: input.result,
      nextDueDate: input.nextDueDate,
      notes: input.notes?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    if (input.kind === 'pm') {
      asset.lastPmDate = log.performedDate;
      asset.nextPmDate = input.nextDueDate;
    } else {
      asset.lastCalibrationDate = log.performedDate;
      asset.nextCalibrationDate = input.nextDueDate;
    }

    if (input.result === 'fail') {
      asset.status = 'under_repair';
    } else if (asset.nextCalibrationDate < today) {
      asset.status = 'calibration_overdue';
    } else {
      asset.status = 'operational';
    }
    asset.updatedAt = ts;
    asset.version += 1;

    db.biomedServiceLogs.unshift(log);
    persistDb(db);
    return log;
  },

  reportBreakdown(
    session: SessionContext,
    input: { assetId: string; faultDescription: string; severity: BiomedBreakdown['severity'] }
  ): BiomedBreakdown {
    const db = getDb();
    requirePermission(db, session, 'biomedical.create', 'biomedical');
    const asset = db.biomedAssets.find((a) => a.id === input.assetId && a.deletedAt === null);
    if (!asset) throw new NotFoundError('Biomedical asset not found.');
    assertTenantScope(db, session, asset.tenantId, 'biomedical', asset.id);
    if (!input.faultDescription.trim()) throw new ValidationError('Fault description is required.');

    const ts = nowISO();
    const seq = db.biomedBreakdowns.filter((b) => b.tenantId === session.tenantId).length + 1;
    const tkt: BiomedBreakdown = {
      id: generateId('bmb'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      ticketNumber: `BME-BRK-${String(seq).padStart(4, '0')}`,
      assetId: asset.id,
      assetCode: asset.assetCode,
      assetName: asset.name,
      reportedByName: session.userName,
      faultDescription: input.faultDescription.trim(),
      severity: input.severity,
      status: 'open',
      reportedAt: ts,
      repairCostPaise: 0,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    asset.status = 'under_repair';
    asset.updatedAt = ts;
    db.biomedBreakdowns.unshift(tkt);
    persistDb(db);
    return tkt;
  },

  resolveBreakdown(
    session: SessionContext,
    ticketId: string,
    input: { repairCostPaise: number; resolutionNotes: string }
  ): BiomedBreakdown {
    const db = getDb();
    requirePermission(db, session, 'biomedical.update', 'biomedical');
    const tkt = db.biomedBreakdowns.find((b) => b.id === ticketId && b.deletedAt === null);
    if (!tkt) throw new NotFoundError('Breakdown ticket not found.');
    assertTenantScope(db, session, tkt.tenantId, 'biomedical', tkt.id);

    const ts = nowISO();
    const today = ts.slice(0, 10);
    tkt.status = 'resolved';
    tkt.resolvedAt = ts;
    tkt.downtimeHours = Math.max(1, Math.round((new Date(ts).getTime() - new Date(tkt.reportedAt).getTime()) / 3600000));
    tkt.repairCostPaise = Math.max(0, Math.round(input.repairCostPaise));
    tkt.resolutionNotes = input.resolutionNotes.trim() || 'Fault rectified and tested';
    tkt.updatedAt = ts;

    const asset = db.biomedAssets.find((a) => a.id === tkt.assetId);
    if (asset && asset.status === 'under_repair') {
      asset.status = asset.nextCalibrationDate < today ? 'calibration_overdue' : 'operational';
      asset.updatedAt = ts;
    }
    persistDb(db);
    return tkt;
  },
};

export const ambulanceApi = {
  getWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'ambulance.view', 'ambulance');
    const vehicles = filterTenantRecords(session, db.ambulanceVehicles).filter((v) => v.branchId === session.branchId);
    const trips = filterTenantRecords(session, db.ambulanceTrips)
      .filter((t) => t.branchId === session.branchId)
      .sort((a, b) => b.bookedAt.localeCompare(a.bookedAt));
    return { vehicles, trips };
  },

  registerVehicle(
    session: SessionContext,
    input: {
      vehicleNumber: string;
      vehicleType: AmbulanceVehicle['vehicleType'];
      driverName: string;
      driverMobile: string;
      emtName: string;
      odometerKm: number;
    }
  ): AmbulanceVehicle {
    const db = getDb();
    requirePermission(db, session, 'ambulance.create', 'ambulance');
    if (!input.vehicleNumber.trim() || !input.driverName.trim()) {
      throw new ValidationError('Vehicle registration number and driver name are required.');
    }
    const ts = nowISO();
    const v: AmbulanceVehicle = {
      id: generateId('ambv'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      vehicleNumber: input.vehicleNumber.trim().toUpperCase(),
      vehicleType: input.vehicleType,
      driverName: input.driverName.trim(),
      driverMobile: input.driverMobile.trim() || '9825011999',
      emtName: input.emtName.trim() || 'Duty EMT',
      odometerKm: Math.max(0, input.odometerKm),
      status: 'available',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.ambulanceVehicles.unshift(v);
    persistDb(db);
    return v;
  },

  bookTrip(
    session: SessionContext,
    input: {
      vehicleId: string;
      patientId?: string;
      patientName: string;
      contactMobile: string;
      pickupLocation: string;
      dropLocation: string;
      tripKind: AmbulanceTrip['tripKind'];
      baseFarePaise?: number;
      perKmPaise?: number;
      notes?: string;
    }
  ): AmbulanceTrip {
    const db = getDb();
    requirePermission(db, session, 'ambulance.create', 'ambulance');
    const vehicle = db.ambulanceVehicles.find((v) => v.id === input.vehicleId && v.deletedAt === null);
    if (!vehicle) throw new NotFoundError('Ambulance vehicle not found.');
    assertTenantScope(db, session, vehicle.tenantId, 'ambulance', vehicle.id);
    if (vehicle.status !== 'available') {
      throw new ValidationError(`Ambulance ${vehicle.vehicleNumber} is currently "${vehicle.status}".`);
    }

    const patient = input.patientId ? db.patients.find((p) => p.id === input.patientId && p.deletedAt === null) : undefined;
    const ts = nowISO();
    const tripNumber = allocateNumber(db, session.tenantId, session.branchId, 'amb_trip', session.userId);
    const baseFarePaise = input.baseFarePaise ?? (vehicle.vehicleType === 'ALS' ? 250000 : 120000);
    const perKmPaise = input.perKmPaise ?? (vehicle.vehicleType === 'ALS' ? 6500 : 4000);

    const trip: AmbulanceTrip = {
      id: generateId('ambt'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      tripNumber,
      vehicleId: vehicle.id,
      vehicleNumber: vehicle.vehicleNumber,
      vehicleType: vehicle.vehicleType,
      patientId: patient?.id,
      patientName: patient?.fullName ?? input.patientName.trim(),
      patientUhid: patient?.uhid,
      contactMobile: input.contactMobile.trim() || patient?.mobile || '9825000000',
      pickupLocation: input.pickupLocation.trim(),
      dropLocation: input.dropLocation.trim(),
      tripKind: input.tripKind,
      status: 'booked',
      bookedAt: ts,
      startKm: vehicle.odometerKm,
      distanceKm: 0,
      baseFarePaise,
      perKmPaise,
      totalFarePaise: baseFarePaise,
      notes: input.notes?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    db.ambulanceTrips.unshift(trip);
    recordAudit(db, session, {
      action: 'create',
      resource: 'ambulance',
      recordId: trip.id,
      summary: `Booked Ambulance ${vehicle.vehicleNumber} (${trip.tripNumber}) for ${trip.patientName}`,
    });
    persistDb(db);
    return trip;
  },

  transitionTrip(
    session: SessionContext,
    tripId: string,
    nextStatus: AmbulanceTripStatus,
    endKm?: number
  ): AmbulanceTrip {
    const db = getDb();
    requirePermission(db, session, 'ambulance.update', 'ambulance');
    const trip = db.ambulanceTrips.find((t) => t.id === tripId && t.deletedAt === null);
    if (!trip) throw new NotFoundError('Ambulance trip not found.');
    assertTenantScope(db, session, trip.tenantId, 'ambulance', trip.id);

    assertTransition('Ambulance Trip', AMBULANCE_TRIP_TRANSITIONS, trip.status, nextStatus);
    const vehicle = db.ambulanceVehicles.find((v) => v.id === trip.vehicleId);
    const ts = nowISO();

    if (nextStatus === 'dispatched') {
      if (vehicle) {
        if (vehicle.status !== 'available') {
          throw new ValidationError(`Vehicle ${vehicle.vehicleNumber} is not available for dispatch.`);
        }
        vehicle.status = 'dispatched';
        trip.startKm = vehicle.odometerKm;
      }
      trip.dispatchedAt = ts;
    }

    if (nextStatus === 'cancelled') {
      if (vehicle && vehicle.status === 'dispatched') {
        vehicle.status = 'available';
      }
    }

    if (nextStatus === 'completed') {
      const start = trip.startKm ?? vehicle?.odometerKm ?? 0;
      const finalKm = typeof endKm === 'number' && endKm >= start ? endKm : start + 12;
      trip.endKm = finalKm;
      trip.distanceKm = Math.max(1, finalKm - start);
      trip.totalFarePaise = trip.baseFarePaise + trip.distanceKm * trip.perKmPaise;
      trip.completedAt = ts;

      if (vehicle) {
        vehicle.status = 'available';
        vehicle.odometerKm = finalKm;
        vehicle.updatedAt = ts;
      }

      // Post ambulance trip charge to patient account (idempotent)
      if (trip.patientId) {
        const sourceRef = `amb_trip:${trip.id}`;
        const existing = db.charges.find(
          (c) => c.tenantId === session.tenantId && c.sourceRef === sourceRef && c.deletedAt === null
        );
        if (!existing) {
          const patient = db.patients.find((p) => p.id === trip.patientId);
          const chg: Charge = {
            id: generateId('chg'),
            tenantId: session.tenantId,
            hospitalId: trip.hospitalId,
            branchId: trip.branchId,
            patientId: trip.patientId,
            sourceRef,
            serviceId: `amb-${trip.vehicleType.toLowerCase()}`,
            serviceName: `Ambulance Transport (${trip.vehicleType}) — ${trip.distanceKm} km`,
            category: 'ambulance',
            priceList: patient?.payerClass ?? 'cash',
            quantity: 1,
            unitPricePaise: trip.totalFarePaise,
            gstPercent: 0,
            totalPaise: trip.totalFarePaise,
            description: `${trip.tripNumber}: ${trip.pickupLocation} -> ${trip.dropLocation}`,
            status: 'unbilled',
            createdAt: ts,
            createdBy: session.userId,
            updatedAt: ts,
            updatedBy: session.userId,
            version: 1,
            deletedAt: null,
          };
          db.charges.unshift(chg);
          trip.chargeId = chg.id;
        } else {
          trip.chargeId = existing.id;
        }
      }
    }

    trip.status = nextStatus;
    trip.updatedAt = ts;
    trip.updatedBy = session.userId;
    trip.version += 1;
    persistDb(db);
    return trip;
  },
};

export const mortuaryApi = {
  getWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'mortuary.view', 'mortuary');
    const records = filterTenantRecords(session, db.mortuaryRecords)
      .filter((m) => m.branchId === session.branchId)
      .sort((a, b) => b.dateTimeOfDeath.localeCompare(a.dateTimeOfDeath));
    return { records };
  },

  admitBody(
    session: SessionContext,
    input: {
      patientId?: string;
      deceasedName: string;
      ageYears: number;
      sex: 'M' | 'F' | 'O';
      dateTimeOfDeath: string;
      causeOfDeath: string;
      isMlc: boolean;
      mlcPoliceStation?: string;
      chamberCode: string;
    }
  ): MortuaryRecord {
    const db = getDb();
    requirePermission(db, session, 'mortuary.create', 'mortuary');
    if (!input.deceasedName.trim() || !input.causeOfDeath.trim()) {
      throw new ValidationError('Deceased name and cause of death are required.');
    }
    if (input.isMlc && !input.mlcPoliceStation?.trim()) {
      throw new ValidationError('Police station details are mandatory for MLC mortuary cases.');
    }
    const chamberOccupied = db.mortuaryRecords.some(
      (r) =>
        r.tenantId === session.tenantId &&
        r.branchId === session.branchId &&
        r.chamberCode === input.chamberCode.trim() &&
        r.status !== 'released' &&
        r.deletedAt === null
    );
    if (chamberOccupied) {
      throw new ValidationError(`Mortuary chamber ${input.chamberCode} is already occupied.`);
    }

    const patient = input.patientId ? db.patients.find((p) => p.id === input.patientId && p.deletedAt === null) : undefined;
    const ts = nowISO();
    const mortuaryNumber = allocateNumber(db, session.tenantId, session.branchId, 'mortuary', session.userId);
    const rec: MortuaryRecord = {
      id: generateId('mort'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      mortuaryNumber,
      patientId: patient?.id,
      deceasedName: patient?.fullName ?? input.deceasedName.trim(),
      patientUhid: patient?.uhid,
      ageYears: input.ageYears,
      sex: input.sex,
      dateTimeOfDeath: input.dateTimeOfDeath || ts,
      causeOfDeath: input.causeOfDeath.trim(),
      isMlc: input.isMlc,
      mlcPoliceStation: input.mlcPoliceStation?.trim(),
      chamberCode: input.chamberCode.trim().toUpperCase(),
      nocPoliceObtained: !input.isMlc,
      billingCleared: !patient,
      status: 'admitted',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.mortuaryRecords.unshift(rec);
    recordAudit(db, session, {
      action: 'create',
      resource: 'mortuary',
      recordId: rec.id,
      summary: `Mortuary register ${rec.mortuaryNumber}: ${rec.deceasedName} (${rec.chamberCode})`,
    });
    persistDb(db);
    return rec;
  },

  tagAndPrepareDocs(
    session: SessionContext,
    recordId: string,
    input: { tagNumber: string; deathCertificateNo?: string; nocPoliceObtained?: boolean }
  ): MortuaryRecord {
    const db = getDb();
    requirePermission(db, session, 'mortuary.update', 'mortuary');
    const rec = db.mortuaryRecords.find((m) => m.id === recordId && m.deletedAt === null);
    if (!rec) throw new NotFoundError('Mortuary record not found.');
    assertTenantScope(db, session, rec.tenantId, 'mortuary', rec.id);

    const ts = nowISO();
    if (rec.status === 'admitted') {
      assertTransition('Mortuary', MORTUARY_TRANSITIONS, rec.status, 'tagged');
      rec.status = 'tagged';
      rec.taggedAt = ts;
      rec.taggedByName = session.userName;
    }
    rec.tagNumber = input.tagNumber.trim() || rec.tagNumber;
    if (input.deathCertificateNo?.trim()) {
      rec.deathCertificateNo = input.deathCertificateNo.trim();
      if (rec.status === 'tagged') {
        assertTransition('Mortuary', MORTUARY_TRANSITIONS, rec.status, 'awaiting_clearance');
        rec.status = 'awaiting_clearance';
      }
    }
    if (typeof input.nocPoliceObtained === 'boolean') {
      rec.nocPoliceObtained = input.nocPoliceObtained;
    }
    rec.updatedAt = ts;
    rec.version += 1;
    persistDb(db);
    return rec;
  },

  clearBilling(session: SessionContext, recordId: string): MortuaryRecord {
    const db = getDb();
    requirePermission(db, session, 'mortuary.approve', 'mortuary');
    const rec = db.mortuaryRecords.find((m) => m.id === recordId && m.deletedAt === null);
    if (!rec) throw new NotFoundError('Mortuary record not found.');
    assertTenantScope(db, session, rec.tenantId, 'mortuary', rec.id);

    const ts = nowISO();
    rec.billingCleared = true;
    rec.billingClearedByName = session.userName;
    rec.billingClearedAt = ts;
    if (rec.status === 'tagged') {
      assertTransition('Mortuary', MORTUARY_TRANSITIONS, rec.status, 'awaiting_clearance');
      rec.status = 'awaiting_clearance';
    }
    rec.updatedAt = ts;
    recordAudit(db, session, {
      action: 'approve',
      resource: 'mortuary',
      recordId: rec.id,
      summary: `Billing clearance granted for mortuary release ${rec.mortuaryNumber}`,
    });
    persistDb(db);
    return rec;
  },

  releaseBody(
    session: SessionContext,
    recordId: string,
    input: { relativeName: string; relativeRelation: string; relativeIdProof: string }
  ): MortuaryRecord {
    const db = getDb();
    requirePermission(db, session, 'mortuary.approve', 'mortuary');
    const rec = db.mortuaryRecords.find((m) => m.id === recordId && m.deletedAt === null);
    if (!rec) throw new NotFoundError('Mortuary record not found.');
    assertTenantScope(db, session, rec.tenantId, 'mortuary', rec.id);

    if (!rec.tagNumber) {
      throw new ValidationError('Release blocked: Body identification tag number is mandatory.');
    }
    if (!rec.deathCertificateNo) {
      throw new ValidationError('Release blocked: Medical Certificate of Cause of Death (MCCD) number is mandatory.');
    }
    if (rec.isMlc && !rec.nocPoliceObtained) {
      throw new ValidationError('Release blocked: Police NOC / Post-mortem clearance is mandatory for MLC cases.');
    }
    if (!rec.billingCleared) {
      throw new ValidationError('Release blocked: Accounts & Billing clearance is required before mortuary release.');
    }
    if (!input.relativeName.trim() || !input.relativeIdProof.trim()) {
      throw new ValidationError('Next-of-kin name and ID proof details are mandatory.');
    }

    assertTransition('Mortuary', MORTUARY_TRANSITIONS, rec.status, 'released');
    const ts = nowISO();
    rec.relativeName = input.relativeName.trim();
    rec.relativeRelation = input.relativeRelation.trim() || 'Family';
    rec.relativeIdProof = input.relativeIdProof.trim();
    rec.authorisedByName = session.userName;
    rec.releasedAt = ts;
    rec.status = 'released';
    rec.updatedAt = ts;
    rec.version += 1;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'mortuary',
      recordId: rec.id,
      summary: `Released body ${rec.mortuaryNumber} to ${rec.relativeName} (${rec.relativeRelation})`,
    });
    persistDb(db);
    return rec;
  },
};

export function computeOutbreakAlerts(db: HmsDatabase, tenantId: string, branchId: string) {
  const cutoff = new Date(Date.now() - 14 * 86400000).toISOString();
  const active = db.haiCases.filter(
    (h) =>
      h.tenantId === tenantId &&
      h.branchId === branchId &&
      h.status !== 'resolved' &&
      h.detectedAt >= cutoff &&
      h.deletedAt === null
  );
  const byType = new Map<string, HaiCase[]>();
  for (const c of active) {
    const key = `${c.wardName}::${c.infectionType}`;
    const list = byType.get(key) ?? [];
    list.push(c);
    byType.set(key, list);
  }
  const alerts: { key: string; wardName: string; infectionType: HaiType; caseCount: number; message: string }[] = [];
  for (const [key, list] of byType.entries()) {
    if (list.length >= 2) {
      alerts.push({
        key,
        wardName: list[0].wardName,
        infectionType: list[0].infectionType,
        caseCount: list.length,
        message: `Outbreak Rule Triggered: ${list.length} active ${list[0].infectionType} cases in ${list[0].wardName} within 14 days.`,
      });
    }
  }
  return alerts;
}

export const infectionControlApi = {
  getWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'infection_control.view', 'infection_control');
    const cases = filterTenantRecords(session, db.haiCases)
      .filter((c) => c.branchId === session.branchId)
      .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
    const audits = filterTenantRecords(session, db.handHygieneAudits)
      .filter((a) => a.branchId === session.branchId)
      .sort((a, b) => b.auditDate.localeCompare(a.auditDate));
    const outbreakAlerts = computeOutbreakAlerts(db, session.tenantId, session.branchId);
    return { cases, audits, outbreakAlerts };
  },

  reportHaiCase(
    session: SessionContext,
    input: {
      patientId: string;
      wardName: string;
      bedCode: string;
      infectionType: HaiType;
      organism: string;
      isolationRequired: boolean;
      isolationType?: HaiCase['isolationType'];
      notes?: string;
    }
  ): HaiCase {
    const db = getDb();
    requirePermission(db, session, 'infection_control.create', 'infection_control');
    const patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!patient) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);

    const ts = nowISO();
    const seq = db.haiCases.filter((c) => c.tenantId === session.tenantId).length + 1;
    const hai: HaiCase = {
      id: generateId('hai'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      caseNumber: `HAI-${String(seq).padStart(4, '0')}`,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      wardName: input.wardName.trim() || 'ICU',
      bedCode: input.bedCode.trim() || 'BED-01',
      infectionType: input.infectionType,
      organism: input.organism.trim() || 'Pending culture',
      detectedAt: ts,
      status: 'suspected',
      isolationRequired: input.isolationRequired,
      isolationType: input.isolationRequired ? input.isolationType ?? 'Contact' : undefined,
      notes: input.notes?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.haiCases.unshift(hai);
    persistDb(db);
    return hai;
  },

  updateHaiStatus(session: SessionContext, caseId: string, nextStatus: HaiStatus, isolationRequired?: boolean): HaiCase {
    const db = getDb();
    requirePermission(db, session, 'infection_control.update', 'infection_control');
    const hai = db.haiCases.find((c) => c.id === caseId && c.deletedAt === null);
    if (!hai) throw new NotFoundError('HAI case not found.');
    assertTenantScope(db, session, hai.tenantId, 'infection_control', hai.id);

    const ts = nowISO();
    hai.status = nextStatus;
    if (typeof isolationRequired === 'boolean') hai.isolationRequired = isolationRequired;
    if (nextStatus === 'resolved') {
      hai.resolvedAt = ts;
      hai.isolationRequired = false;
    }
    hai.updatedAt = ts;
    persistDb(db);
    return hai;
  },

  recordHandHygieneAudit(
    session: SessionContext,
    input: {
      wardName: string;
      staffCategory: HandHygieneAudit['staffCategory'];
      opportunitiesObserved: number;
      compliantMoments: number;
      remarks?: string;
    }
  ): HandHygieneAudit {
    const db = getDb();
    requirePermission(db, session, 'infection_control.create', 'infection_control');
    if (input.opportunitiesObserved <= 0 || input.compliantMoments > input.opportunitiesObserved) {
      throw new ValidationError('Compliant moments must be between 0 and total observed opportunities.');
    }
    const ts = nowISO();
    const audit: HandHygieneAudit = {
      id: generateId('hha'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      auditDate: ts.slice(0, 10),
      wardName: input.wardName.trim(),
      staffCategory: input.staffCategory,
      opportunitiesObserved: input.opportunitiesObserved,
      compliantMoments: input.compliantMoments,
      compliancePercent: Math.round((input.compliantMoments / input.opportunitiesObserved) * 100),
      auditorName: session.userName,
      remarks: input.remarks?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.handHygieneAudits.unshift(audit);
    persistDb(db);
    return audit;
  },
};

export const qualityApi = {
  getWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'quality.view', 'quality');
    const indicators = filterTenantRecords(session, db.qualityIndicators).filter((i) => i.branchId === session.branchId);
    const incidents = filterTenantRecords(session, db.qualityIncidents)
      .filter((i) => i.branchId === session.branchId)
      .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt));
    const checklists = filterTenantRecords(session, db.qualityChecklists)
      .filter((c) => c.branchId === session.branchId)
      .sort((a, b) => b.auditDate.localeCompare(a.auditDate));
    const documents = filterTenantRecords(session, db.controlledDocuments).filter((d) => d.branchId === session.branchId);
    return {
      indicators,
      incidents,
      checklists,
      documents,
      toolingNotice:
        'Quality Management Support Tooling Only — tracks internal hospital safety indicators, RCA, CAPA, and controlled SOPs. Does not constitute external accreditation or regulatory certification.',
    };
  },

  addIndicator(
    session: SessionContext,
    input: {
      code: string;
      name: string;
      category: QualityIndicator['category'];
      targetValue: number;
      actualValue: number;
      unit: string;
      period: string;
    }
  ): QualityIndicator {
    const db = getDb();
    requirePermission(db, session, 'quality.create', 'quality');
    const ts = nowISO();
    const status: QualityIndicator['status'] =
      input.actualValue <= input.targetValue
        ? 'on_target'
        : input.actualValue <= input.targetValue * 1.25
        ? 'watch'
        : 'breach';
    const ind: QualityIndicator = {
      id: generateId('qind'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      category: input.category,
      targetValue: input.targetValue,
      actualValue: input.actualValue,
      unit: input.unit.trim() || '%',
      period: input.period.trim() || ts.slice(0, 7),
      status,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.qualityIndicators.unshift(ind);
    persistDb(db);
    return ind;
  },

  reportIncident(
    session: SessionContext,
    input: {
      location: string;
      category: QualityIncident['category'];
      severity: QualityIncident['severity'];
      description: string;
    }
  ): QualityIncident {
    const db = getDb();
    requirePermission(db, session, 'quality.create', 'quality');
    if (!input.description.trim()) throw new ValidationError('Incident description is required.');
    const ts = nowISO();
    const seq = db.qualityIncidents.filter((i) => i.tenantId === session.tenantId).length + 1;
    const inc: QualityIncident = {
      id: generateId('qinc'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      incidentNumber: `INC-${String(seq).padStart(5, '0')}`,
      reportedAt: ts,
      reportedByName: session.userName,
      location: input.location.trim(),
      category: input.category,
      severity: input.severity,
      description: input.description.trim(),
      status: 'reported',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.qualityIncidents.unshift(inc);
    persistDb(db);
    return inc;
  },

  updateIncidentRcaCapa(
    session: SessionContext,
    incidentId: string,
    input: {
      nextStatus: IncidentStatus;
      rcaSummary?: string;
      capaAction?: string;
      capaOwnerName?: string;
      capaDueDate?: string;
    }
  ): QualityIncident {
    const db = getDb();
    requirePermission(db, session, 'quality.update', 'quality');
    const inc = db.qualityIncidents.find((i) => i.id === incidentId && i.deletedAt === null);
    if (!inc) throw new NotFoundError('Quality incident not found.');
    assertTenantScope(db, session, inc.tenantId, 'quality', inc.id);

    assertTransition('Quality Incident', INCIDENT_TRANSITIONS, inc.status, input.nextStatus);
    const ts = nowISO();
    if (input.rcaSummary !== undefined) inc.rcaSummary = input.rcaSummary.trim();
    if (input.capaAction !== undefined) inc.capaAction = input.capaAction.trim();
    if (input.capaOwnerName !== undefined) inc.capaOwnerName = input.capaOwnerName.trim();
    if (input.capaDueDate !== undefined) inc.capaDueDate = input.capaDueDate;
    if (input.nextStatus === 'closed') inc.closedAt = ts;
    inc.status = input.nextStatus;
    inc.updatedAt = ts;
    inc.version += 1;
    persistDb(db);
    return inc;
  },

  addChecklist(
    session: SessionContext,
    input: { title: string; department: string; totalItems: number; passedItems: number; findings?: string }
  ): QualityChecklist {
    const db = getDb();
    requirePermission(db, session, 'quality.create', 'quality');
    const ts = nowISO();
    const total = Math.max(1, input.totalItems);
    const passed = Math.min(total, Math.max(0, input.passedItems));
    const chk: QualityChecklist = {
      id: generateId('qchk'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      title: input.title.trim(),
      department: input.department.trim(),
      auditDate: ts.slice(0, 10),
      auditorName: session.userName,
      totalItems: total,
      passedItems: passed,
      scorePercent: Math.round((passed / total) * 100),
      status: 'completed',
      findings: input.findings?.trim(),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.qualityChecklists.unshift(chk);
    persistDb(db);
    return chk;
  },

  addDocument(
    session: SessionContext,
    input: {
      docCode: string;
      title: string;
      department: string;
      versionNo: string;
      effectiveDate: string;
      reviewDueDate: string;
      status: ControlledDocument['status'];
    }
  ): ControlledDocument {
    const db = getDb();
    requirePermission(db, session, 'quality.create', 'quality');
    const ts = nowISO();
    const doc: ControlledDocument = {
      id: generateId('qdoc'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      docCode: input.docCode.trim().toUpperCase(),
      title: input.title.trim(),
      department: input.department.trim(),
      versionNo: input.versionNo.trim() || '1.0',
      effectiveDate: input.effectiveDate || ts.slice(0, 10),
      reviewDueDate: input.reviewDueDate,
      ownerName: session.userName,
      status: input.status,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.controlledDocuments.unshift(doc);
    persistDb(db);
    return doc;
  },
};

const SLA_HOURS: Record<GrievanceTicket['severity'], number> = {
  critical: 4,
  high: 12,
  medium: 24,
  low: 48,
};

export const grievanceApi = {
  getWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'grievance.view', 'grievance');
    const nowMs = Date.now();
    const patientUhidById = new Map(
      db.patients
        .filter((p) => p.tenantId === session.tenantId && p.deletedAt === null)
        .map((p) => [p.id, p.uhid])
    );
    const tickets = filterTenantRecords(session, db.grievanceTickets)
      .filter((t) => (!session.hospitalId ? t.branchId === session.branchId : t.hospitalId === session.hospitalId))
      .map((t) => {
        const isSlaBreached =
          t.status !== 'resolved' &&
          t.status !== 'acknowledged' &&
          new Date(t.slaDeadlineAt).getTime() < nowMs;
        const remainingMinutes = Math.round((new Date(t.slaDeadlineAt).getTime() - nowMs) / 60000);
        const patientUhid = t.patientId ? patientUhidById.get(t.patientId) : undefined;
        return { ...t, patientUhid, isSlaBreached, remainingMinutes };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { tickets };
  },

  createTicket(
    session: SessionContext,
    input: {
      patientId?: string;
      complainantName: string;
      mobile: string;
      category: GrievanceCategory;
      severity: GrievanceTicket['severity'];
      subject: string;
      description: string;
      ownerId: string;
      slaDeadlineOverride?: string;
    }
  ): GrievanceTicket {
    const db = getDb();
    requirePermission(db, session, 'grievance.create', 'grievance');
    if (!input.subject.trim() || !input.description.trim()) {
      throw new ValidationError('Complaint subject and details are required.');
    }
    if (input.patientId) {
      const pat = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
      if (!pat) throw new NotFoundError('Patient not found.');
      assertTenantScope(db, session, pat.tenantId, 'patients', pat.id);
    }
    const owner = db.users.find(
      (u) => u.id === input.ownerId && u.tenantId === session.tenantId && u.deletedAt === null
    ) ?? {
      id: session.userId,
      fullName: session.userName,
    };
    const ts = nowISO();
    const slaHours = SLA_HOURS[input.severity];
    const slaDeadlineAt =
      input.slaDeadlineOverride || new Date(Date.now() + slaHours * 3600000).toISOString();
    const ticketNumber = allocateNumber(db, session.tenantId, session.branchId, 'grievance', session.userId);

    const tkt: GrievanceTicket = {
      id: generateId('grv'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      ticketNumber,
      patientId: input.patientId,
      complainantName: input.complainantName.trim(),
      mobile: input.mobile.trim() || '9825000000',
      category: input.category,
      severity: input.severity,
      subject: input.subject.trim(),
      description: input.description.trim(),
      ownerId: owner.id,
      ownerName: owner.fullName,
      status: 'open',
      slaHours,
      slaDeadlineAt,
      escalationLevel: 0,
      patientAcknowledged: false,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.grievanceTickets.unshift(tkt);
    recordAudit(db, session, {
      action: 'create',
      resource: 'grievance',
      recordId: tkt.id,
      summary: `Grievance ${tkt.ticketNumber} (${tkt.category}, SLA ${slaHours}h) assigned to ${tkt.ownerName}`,
    });
    persistDb(db);
    return tkt;
  },

  runSlaEscalationCheck(session: SessionContext, asOfIso?: string): GrievanceTicket[] {
    const db = getDb();
    requirePermission(db, session, 'grievance.update', 'grievance');
    const nowMs = new Date(asOfIso ?? nowISO()).getTime();
    const ts = nowISO();
    const escalated: GrievanceTicket[] = [];
    for (const t of db.grievanceTickets) {
      const sameHospital = !session.hospitalId ? t.branchId === session.branchId : t.hospitalId === session.hospitalId;
      if (
        t.tenantId === session.tenantId &&
        sameHospital &&
        t.deletedAt === null &&
        (t.status === 'open' || t.status === 'investigating') &&
        new Date(t.slaDeadlineAt).getTime() < nowMs
      ) {
        assertTransition('Grievance Ticket', GRIEVANCE_TRANSITIONS, t.status, 'escalated');
        t.status = 'escalated';
        t.escalatedAt = ts;
        t.escalationLevel += 1;
        t.escalationReason = `Auto-escalated: SLA deadline (${t.slaHours}h) breached`;
        t.updatedAt = ts;
        t.updatedBy = session.userId;
        t.version = (t.version || 1) + 1;
        escalated.push(t);
      }
    }
    if (escalated.length > 0) {
      persistDb(db);
    }
    return escalated;
  },

  escalateTicket(session: SessionContext, ticketId: string, reason: string): GrievanceTicket {
    const db = getDb();
    requirePermission(db, session, 'grievance.update', 'grievance');
    const t = db.grievanceTickets.find((x) => x.id === ticketId && x.deletedAt === null);
    if (!t) throw new NotFoundError('Grievance ticket not found.');
    assertTenantScope(db, session, t.tenantId, 'grievance', t.id);
    if (session.hospitalId && t.hospitalId !== session.hospitalId) {
      throw new NotFoundError('Grievance ticket not found in this hospital.');
    }
    assertTransition('Grievance Ticket', GRIEVANCE_TRANSITIONS, t.status, 'escalated');
    const ts = nowISO();
    t.status = 'escalated';
    t.escalatedAt = ts;
    t.escalationLevel += 1;
    t.escalationReason = reason.trim() || 'Manual SLA / supervisor escalation';
    t.updatedAt = ts;
    t.updatedBy = session.userId;
    t.version = (t.version || 1) + 1;
    persistDb(db);
    return t;
  },

  resolveTicket(session: SessionContext, ticketId: string, resolutionNote: string): GrievanceTicket {
    const db = getDb();
    requirePermission(db, session, 'grievance.update', 'grievance');
    const t = db.grievanceTickets.find((x) => x.id === ticketId && x.deletedAt === null);
    if (!t) throw new NotFoundError('Grievance ticket not found.');
    assertTenantScope(db, session, t.tenantId, 'grievance', t.id);
    if (session.hospitalId && t.hospitalId !== session.hospitalId) {
      throw new NotFoundError('Grievance ticket not found in this hospital.');
    }
    if (!resolutionNote.trim() || resolutionNote.trim().length < 5) {
      throw new ValidationError('Resolution note (min 5 characters) is required.');
    }
    assertTransition('Grievance Ticket', GRIEVANCE_TRANSITIONS, t.status, 'resolved');
    const ts = nowISO();
    t.status = 'resolved';
    t.resolutionNote = resolutionNote.trim();
    t.resolvedByName = session.userName;
    t.resolvedAt = ts;
    t.updatedAt = ts;
    t.updatedBy = session.userId;
    t.version = (t.version || 1) + 1;
    persistDb(db);
    return t;
  },

  acknowledgeResolution(
    session: SessionContext,
    ticketId: string,
    rating = 5,
    comment?: string
  ): GrievanceTicket {
    const db = getDb();
    requirePermission(db, session, 'grievance.update', 'grievance');
    const t = db.grievanceTickets.find((x) => x.id === ticketId && x.deletedAt === null);
    if (!t) throw new NotFoundError('Grievance ticket not found.');
    assertTenantScope(db, session, t.tenantId, 'grievance', t.id);
    if (session.hospitalId && t.hospitalId !== session.hospitalId) {
      throw new NotFoundError('Grievance ticket not found in this hospital.');
    }
    assertTransition('Grievance Ticket', GRIEVANCE_TRANSITIONS, t.status, 'acknowledged');
    const ts = nowISO();
    t.status = 'acknowledged';
    t.patientAcknowledged = true;
    t.patientAcknowledgedAt = ts;
    t.patientRating = Math.min(5, Math.max(1, rating));
    if (comment !== undefined) {
      t.patientFeedbackComment = comment.trim() || t.patientFeedbackComment;
    }
    t.updatedAt = ts;
    t.updatedBy = session.userId;
    t.version = (t.version || 1) + 1;
    persistDb(db);
    return t;
  },
};
