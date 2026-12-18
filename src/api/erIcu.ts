import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Charge } from '../types/opd';
import type { Patient, Sex } from '../types/patient';
import type {
  ErDisposition,
  ErEncounter,
  ErTriageLevel,
  IcuFlowsheetEntry,
  News2EscalationAlert,
  News2Input,
} from '../types/erIcuOtRad';
import { allocateNumber, generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { calculateNews2 } from '../utils/news2';
import { nowISO } from '../utils/format';

export const ER_BAYS = ['ER-BAY-01', 'ER-BAY-02', 'ER-BAY-03', 'ER-BAY-04', 'ER-RESUS-01', 'ER-TRAUMA-01'];

export const erApi = {
  getBoard(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'er.view', 'er');
    const encounters = filterTenantRecords(session, db.erEncounters)
      .filter((e) => e.branchId === session.branchId)
      .sort((a, b) => {
        if (a.status === 'disposed' && b.status !== 'disposed') return 1;
        if (a.status !== 'disposed' && b.status === 'disposed') return -1;
        return a.triageLevel - b.triageLevel || b.arrivedAt.localeCompare(a.arrivedAt);
      });

    const activeBays = new Map<string, ErEncounter>();
    for (const e of encounters) {
      if (e.status !== 'disposed' && e.bayCode) {
        activeBays.set(e.bayCode, e);
      }
    }

    const bays = ER_BAYS.map((bayCode) => ({
      bayCode,
      occupant: activeBays.get(bayCode) ?? null,
    }));

    return { encounters, bays };
  },

  rapidRegister(
    session: SessionContext,
    input: {
      patientId?: string;
      isUnknownPatient: boolean;
      displayName?: string;
      sex?: Sex;
      estimatedAge?: number;
      mobile?: string;
      triageLevel: ErTriageLevel;
      chiefComplaint: string;
      triageNote?: string;
      bayCode: string;
      attendingDoctorId?: string;
      isMlc: boolean;
      mlcNumber?: string;
      policeStation?: string;
      broughtBy?: string;
      bpSystolic?: number;
      bpDiastolic?: number;
      pulse?: number;
      spo2?: number;
      tempCelsius?: number;
    }
  ): ErEncounter {
    const db = getDb();
    requirePermission(db, session, 'er.create', 'er');
    if (!input.chiefComplaint.trim()) {
      throw new ValidationError('Chief complaint is required for ER registration.');
    }
    if (input.isMlc && !input.mlcNumber?.trim()) {
      throw new ValidationError('MLC registration number is required for medico-legal ER cases.');
    }

    const bayBusy = db.erEncounters.find(
      (e) =>
        e.tenantId === session.tenantId &&
        e.branchId === session.branchId &&
        e.bayCode === input.bayCode &&
        e.status !== 'disposed' &&
        e.deletedAt === null
    );
    if (bayBusy) {
      throw new ValidationError(`ER Bay ${input.bayCode} is currently occupied by ${bayBusy.patientName} (${bayBusy.erNumber}).`);
    }

    const ts = nowISO();
    let patient: Patient | undefined;

    if (!input.isUnknownPatient && input.patientId) {
      patient = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
      if (!patient) throw new NotFoundError('Selected patient not found.');
      assertTenantScope(db, session, patient.tenantId, 'patients', patient.id);
    } else {
      const uhid = allocateNumber(db, session.tenantId, session.branchId, 'uhid', session.userId);
      const patId = generateId('pat');
      const age = Math.max(0, Math.min(115, input.estimatedAge ?? 35));
      const dobYear = new Date().getFullYear() - age;
      patient = {
        id: patId,
        tenantId: session.tenantId,
        hospitalId: session.hospitalId,
        branchId: session.branchId,
        uhid,
        fullName: input.displayName?.trim() || `Unknown ER Patient (${uhid.slice(-5)})`,
        sex: input.sex ?? 'M',
        dob: `${dobYear}-01-01`,
        ageYears: age,
        isEstimatedAge: true,
        mobile: input.mobile?.trim() || '9999900000',
        city: 'Ahmedabad',
        pinCode: '380009',
        allergies: [],
        alerts: input.isUnknownPatient ? ['UNKNOWN_ER_PATIENT — Merge with verified UHID later'] : [],
        payerClass: 'cash',
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.patients.unshift(patient);
    }

    const doc = input.attendingDoctorId
      ? db.users.find((u) => u.id === input.attendingDoctorId && u.deletedAt === null)
      : undefined;
    if (doc) {
      assertTenantScope(db, session, doc.tenantId, 'users', doc.id);
    }
    const erNumber = allocateNumber(db, session.tenantId, session.branchId, 'er', session.userId);
    const enc: ErEncounter = {
      id: generateId('er'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      erNumber,
      patientId: patient.id,
      patientName: patient.fullName,
      patientUhid: patient.uhid,
      isUnknownPatient: input.isUnknownPatient,
      triageLevel: input.triageLevel,
      triageNote: input.triageNote?.trim() || `Level ${input.triageLevel} triage assigned on arrival`,
      chiefComplaint: input.chiefComplaint.trim(),
      bayCode: input.bayCode,
      attendingDoctorId: doc?.id,
      attendingDoctorName: doc?.fullName,
      bpSystolic: input.bpSystolic,
      bpDiastolic: input.bpDiastolic,
      pulse: input.pulse,
      spo2: input.spo2,
      tempCelsius: input.tempCelsius,
      isMlc: input.isMlc,
      mlcNumber: input.mlcNumber?.trim(),
      policeStation: input.policeStation?.trim(),
      broughtBy: input.broughtBy?.trim() || 'Self / Family',
      quickOrders: [],
      status: 'in_bay',
      arrivedAt: ts,
      triagedAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.erEncounters.unshift(enc);

    // Idempotent ER registration charge
    const chg: Charge = {
      id: generateId('chg'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      patientId: patient.id,
      sourceRef: `er_reg:${erNumber}`,
      serviceId: 'er-triage-consult',
      serviceName: `Emergency Triage & Resuscitation Care (Level ${input.triageLevel})`,
      category: 'consultation',
      doctorId: doc?.id,
      doctorName: doc?.fullName,
      priceList: patient.payerClass,
      quantity: 1,
      unitPricePaise: input.triageLevel <= 2 ? 150000 : 80000,
      gstPercent: 0,
      totalPaise: input.triageLevel <= 2 ? 150000 : 80000,
      description: `ER Arrival ${erNumber} · ${input.bayCode}`,
      status: 'unbilled',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.charges.unshift(chg);

    recordAudit(db, session, {
      action: 'create',
      resource: 'er',
      recordId: enc.id,
      summary: `ER Rapid Reg ${erNumber} (${patient.fullName}, Triage L${input.triageLevel}, ${input.bayCode})`,
    });
    persistDb(db);
    return enc;
  },

  mergeUnknownPatient(session: SessionContext, erEncounterId: string, targetPatientId: string): ErEncounter {
    const db = getDb();
    requirePermission(db, session, 'er.update', 'er');
    const enc = db.erEncounters.find((e) => e.id === erEncounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('ER encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'er', erEncounterId);
    if (!enc.isUnknownPatient) {
      throw new ValidationError('This ER encounter is already linked to a verified patient record.');
    }

    const target = db.patients.find((p) => p.id === targetPatientId && p.deletedAt === null);
    if (!target) throw new NotFoundError('Target verified patient not found.');
    assertTenantScope(db, session, target.tenantId, 'patients', target.id);

    const oldPatId = enc.patientId;
    const oldPat = db.patients.find((p) => p.id === oldPatId);
    const ts = nowISO();

    if (oldPat && oldPat.id !== target.id) {
      oldPat.mergedIntoPatientId = target.id;
      oldPat.updatedAt = ts;
    }

    // Re-point charges, billing, orders, diagnostics, vitals, consents & ER encounter to target verified patient
    for (const c of db.charges) {
      if (c.tenantId === session.tenantId && c.patientId === oldPatId) {
        c.patientId = target.id;
        c.updatedAt = ts;
      }
    }
    for (const b of db.billingDocuments) {
      if (b.tenantId === session.tenantId && b.patientId === oldPatId) {
        b.patientId = target.id;
        b.patientName = target.fullName;
        b.patientUhid = target.uhid;
        b.updatedAt = ts;
      }
    }
    for (const p of db.paymentRecords) {
      if (p.tenantId === session.tenantId && p.patientId === oldPatId) {
        p.patientId = target.id;
        p.patientName = target.fullName;
        p.patientUhid = target.uhid;
        p.updatedAt = ts;
      }
    }
    for (const r of db.radOrders) {
      if (r.tenantId === session.tenantId && r.patientId === oldPatId) {
        r.patientId = target.id;
        r.patientName = target.fullName;
        r.patientUhid = target.uhid;
        r.updatedAt = ts;
      }
    }
    for (const l of db.labWorkOrders) {
      if (l.tenantId === session.tenantId && l.patientId === oldPatId) {
        l.patientId = target.id;
        l.patientName = target.fullName;
        l.patientUhid = target.uhid;
        l.updatedAt = ts;
      }
    }
    for (const o of db.clinicalOrders) {
      if (o.tenantId === session.tenantId && o.patientId === oldPatId) {
        o.patientId = target.id;
        o.updatedAt = ts;
      }
    }
    for (const v of db.vitals) {
      if (v.tenantId === session.tenantId && v.patientId === oldPatId) {
        v.patientId = target.id;
        v.updatedAt = ts;
      }
    }
    for (const cs of db.consents) {
      if (cs.tenantId === session.tenantId && cs.patientId === oldPatId) {
        cs.patientId = target.id;
        cs.updatedAt = ts;
      }
    }
    enc.mergedIntoPatientId = target.id;
    enc.patientId = target.id;
    enc.patientName = target.fullName;
    enc.patientUhid = target.uhid;
    enc.isUnknownPatient = false;
    enc.updatedAt = ts;
    enc.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'er',
      recordId: enc.id,
      summary: `Merged Unknown ER patient into verified ${target.uhid} (${target.fullName})`,
    });
    persistDb(db);
    return enc;
  },

  updateTriageAndBay(
    session: SessionContext,
    erEncounterId: string,
    patch: {
      triageLevel?: ErTriageLevel;
      bayCode?: string;
      bpSystolic?: number;
      bpDiastolic?: number;
      pulse?: number;
      spo2?: number;
      tempCelsius?: number;
      triageNote?: string;
    }
  ): ErEncounter {
    const db = getDb();
    requirePermission(db, session, 'er.update', 'er');
    const enc = db.erEncounters.find((e) => e.id === erEncounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('ER encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'er', erEncounterId);
    if (enc.status === 'disposed') {
      throw new ValidationError('Cannot modify triage or bay assignment after ER disposition.');
    }

    if (patch.bayCode && patch.bayCode !== enc.bayCode) {
      const busy = db.erEncounters.find(
        (e) =>
          e.id !== enc.id &&
          e.tenantId === session.tenantId &&
          e.branchId === session.branchId &&
          e.bayCode === patch.bayCode &&
          e.status !== 'disposed'
      );
      if (busy) throw new ValidationError(`ER Bay ${patch.bayCode} is occupied by ${busy.patientName}.`);
    }

    Object.assign(enc, patch, { updatedAt: nowISO(), updatedBy: session.userId, version: enc.version + 1 });
    persistDb(db);
    return enc;
  },

  placeQuickOrder(
    session: SessionContext,
    erEncounterId: string,
    orderName: string,
    unitPricePaise = 65000
  ): ErEncounter {
    const db = getDb();
    requirePermission(db, session, 'er.update', 'er');
    const enc = db.erEncounters.find((e) => e.id === erEncounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('ER encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'er', erEncounterId);
    if (!orderName.trim()) throw new ValidationError('Order name is required.');

    const ts = nowISO();
    const ordId = generateId('erord');
    const chg: Charge = {
      id: generateId('chg'),
      tenantId: session.tenantId,
      hospitalId: enc.hospitalId,
      branchId: enc.branchId,
      patientId: enc.patientId,
      sourceRef: `er_order:${enc.erNumber}:${ordId}`,
      serviceId: 'er-stat-order',
      serviceName: `STAT ER: ${orderName.trim()}`,
      category: 'laboratory',
      doctorId: enc.attendingDoctorId ?? session.userId,
      doctorName: enc.attendingDoctorName ?? session.userName,
      priceList: 'cash',
      quantity: 1,
      unitPricePaise: Math.max(0, unitPricePaise),
      gstPercent: 0,
      totalPaise: Math.max(0, unitPricePaise),
      description: `ER Quick Order (${enc.erNumber})`,
      status: 'unbilled',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.charges.unshift(chg);
    enc.quickOrders.push({ id: ordId, name: orderName.trim(), chargeId: chg.id, orderedAt: ts });
    enc.updatedAt = ts;
    persistDb(db);
    return enc;
  },

  recordDisposition(
    session: SessionContext,
    erEncounterId: string,
    disposition: ErDisposition,
    note: string
  ): ErEncounter {
    const db = getDb();
    requirePermission(db, session, 'er.update', 'er');
    const enc = db.erEncounters.find((e) => e.id === erEncounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('ER encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'er', erEncounterId);
    if (enc.status === 'disposed') throw new ValidationError('ER encounter already disposed.');
    if (!note.trim()) throw new ValidationError('Disposition summary note is required.');

    const ts = nowISO();
    enc.disposition = disposition;
    enc.dispositionNote = note.trim();
    enc.disposedAt = ts;
    enc.status = 'disposed';
    enc.updatedAt = ts;
    enc.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'er',
      recordId: enc.id,
      summary: `ER Disposition ${enc.erNumber}: ${disposition.toUpperCase()} — ${note.trim()}`,
    });
    persistDb(db);
    return enc;
  },
};

export const icuApi = {
  getIcuBoard(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'icu.view', 'icu');
    const icuAdmissions = filterTenantRecords(session, db.ipdAdmissions).filter(
      (a) => a.branchId === session.branchId && a.status !== 'discharged' && (a.wardType === 'icu' || a.wardType === 'nicu')
    );
    const allActiveAdmissions = filterTenantRecords(session, db.ipdAdmissions).filter(
      (a) => a.branchId === session.branchId && a.status !== 'discharged'
    );
    const flowsheets = filterTenantRecords(session, db.icuFlowsheets).sort((a, b) =>
      b.recordedAt.localeCompare(a.recordedAt)
    );
    const alerts = filterTenantRecords(session, db.news2Alerts).sort((a, b) =>
      b.triggeredAt.localeCompare(a.triggeredAt)
    );

    const patientsBoard = (icuAdmissions.length > 0 ? icuAdmissions : allActiveAdmissions).map((adm) => {
      const entries = flowsheets.filter((f) => f.admissionId === adm.id);
      const activeAlert = alerts.find((al) => al.admissionId === adm.id && al.status === 'active') ?? null;
      return {
        admission: adm,
        latestFlowsheet: entries[0] ?? null,
        flowsheets: entries,
        activeAlert,
      };
    });

    return {
      patientsBoard,
      allActiveAdmissions,
      activeAlerts: alerts.filter((a) => a.status === 'active'),
      alertHistory: alerts,
    };
  },

  recordFlowsheet(
    session: SessionContext,
    input: {
      admissionId: string;
      news2Input: News2Input;
      ventMode?: IcuFlowsheetEntry['ventMode'];
      fio2Percent?: number;
      peepCmH2o?: number;
      setRr?: number;
      tidalVolumeMl?: number;
      infusionDrug?: string;
      infusionRateMlHr?: number;
      infusionDoseLabel?: string;
      notes?: string;
    }
  ): { entry: IcuFlowsheetEntry; triggeredAlert: News2EscalationAlert | null } {
    const db = getDb();
    requirePermission(db, session, 'icu.create', 'icu');
    const adm = db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null);
    if (!adm) throw new NotFoundError('Active IPD/ICU admission not found.');
    assertTenantScope(db, session, adm.tenantId, 'icu', adm.id);

    const news2Result = calculateNews2(input.news2Input);
    const ts = nowISO();
    const entry: IcuFlowsheetEntry = {
      id: generateId('icuf'),
      tenantId: session.tenantId,
      admissionId: adm.id,
      patientId: adm.patientId,
      patientName: adm.patientName,
      bedCode: adm.bedCode,
      recordedAt: ts,
      recordedByName: session.userName,
      news2Input: input.news2Input,
      news2Result,
      ventMode: input.ventMode ?? 'None (Spontaneous)',
      fio2Percent: input.fio2Percent,
      peepCmH2o: input.peepCmH2o,
      setRr: input.setRr,
      tidalVolumeMl: input.tidalVolumeMl,
      infusionDrug: input.infusionDrug?.trim() || undefined,
      infusionRateMlHr: input.infusionRateMlHr,
      infusionDoseLabel: input.infusionDoseLabel?.trim() || undefined,
      notes: input.notes?.trim() || undefined,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.icuFlowsheets.unshift(entry);

    // Trigger NEWS2 escalation alert for medium (>=5), high (>=7), or single extreme parameter (low_medium)
    let triggeredAlert: News2EscalationAlert | null = null;
    if (news2Result.riskLevel !== 'low') {
      // Resolve previous active alerts for this admission
      for (const old of db.news2Alerts) {
        if (old.admissionId === adm.id && old.status === 'active') {
          old.status = 'resolved';
          old.updatedAt = ts;
        }
      }
      triggeredAlert = {
        id: generateId('newsal'),
        tenantId: session.tenantId,
        admissionId: adm.id,
        patientId: adm.patientId,
        patientName: adm.patientName,
        bedCode: adm.bedCode,
        flowsheetEntryId: entry.id,
        news2Score: news2Result.totalScore,
        riskLevel: news2Result.riskLevel,
        hasExtremeSingleParam: news2Result.hasExtremeSingleParam,
        escalationTarget:
          news2Result.riskLevel === 'high'
            ? 'Critical Care / Intensivist Immediate Stat Review'
            : news2Result.riskLevel === 'medium'
            ? 'Duty Physician Urgent Sepsis & Clinical Review'
            : 'Ward Doctor & Senior ICU Nurse Bedside Review',
        triggeredAt: ts,
        status: 'active',
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.news2Alerts.unshift(triggeredAlert);
    }

    recordAudit(db, session, {
      action: 'create',
      resource: 'icu',
      recordId: entry.id,
      summary: `ICU flowsheet ${adm.bedCode} (${adm.patientName}): NEWS2 = ${news2Result.totalScore} (${news2Result.riskLevel})`,
    });
    persistDb(db);
    return { entry, triggeredAlert };
  },

  acknowledgeNews2Alert(session: SessionContext, alertId: string, note: string): News2EscalationAlert {
    const db = getDb();
    requirePermission(db, session, 'icu.update', 'icu');
    const al = db.news2Alerts.find((a) => a.id === alertId && a.deletedAt === null);
    if (!al) throw new NotFoundError('NEWS2 alert not found.');
    assertTenantScope(db, session, al.tenantId, 'icu', alertId);
    if (!note || note.trim().length < 4) {
      throw new ValidationError('Clinical acknowledgement note (min 4 chars) is required.');
    }
    const ts = nowISO();
    al.status = 'acknowledged';
    al.acknowledgedBy = session.userId;
    al.acknowledgedByName = session.userName;
    al.acknowledgedAt = ts;
    al.acknowledgementNote = note.trim();
    al.updatedAt = ts;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'icu',
      recordId: al.id,
      summary: `Acknowledged NEWS2 Score ${al.news2Score} alert for ${al.patientName} (${al.bedCode})`,
      reason: note.trim(),
    });
    persistDb(db);
    return al;
  },
};
