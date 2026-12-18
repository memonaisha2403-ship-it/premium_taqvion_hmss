import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Charge } from '../types/opd';
import type {
  IpdMarAdminRecord,
  IpdMarSchedule,
  IpdVitalIoEntry,
  MarDoseOutcome,
  NursingCarePlan,
  NursingRiskAssessment,
  SbarHandover,
} from '../types/ipd';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { nowISO } from '../utils/format';

export const nursingApi = {
  getWardDashboard(session: SessionContext, dateStr = new Date().toISOString().slice(0, 10)) {
    const db = getDb();
    requirePermission(db, session, 'ipd.view', 'ipd');
    const branchBeds = filterTenantRecords(session, db.beds).filter((b) => b.branchId === session.branchId);
    const activeAdmissions = filterTenantRecords(session, db.ipdAdmissions).filter(
      (a) => a.branchId === session.branchId && a.status !== 'discharged'
    );

    const activeAdmIds = new Set(activeAdmissions.map((a) => a.id));
    const schedules = filterTenantRecords(session, db.marSchedules).filter(
      (m) => activeAdmIds.has(m.admissionId) && m.isActive
    );
    const records = filterTenantRecords(session, db.marAdminRecords).filter(
      (r) => activeAdmIds.has(r.admissionId) && r.scheduledDate === dateStr
    );
    const recordedKeys = new Set(records.map((r) => r.doseKey));

    const dueMedications: {
      schedule: IpdMarSchedule;
      admissionId: string;
      ipdNumber: string;
      patientName: string;
      bedCode: string;
      scheduledDate: string;
      scheduledTime: string;
      doseKey: string;
    }[] = [];

    for (const sched of schedules) {
      const adm = activeAdmissions.find((a) => a.id === sched.admissionId);
      if (!adm) continue;
      for (const tm of sched.scheduledTimes) {
        const doseKey = `${sched.id}:${dateStr}:${tm}`;
        if (!recordedKeys.has(doseKey)) {
          dueMedications.push({
            schedule: sched,
            admissionId: adm.id,
            ipdNumber: adm.ipdNumber,
            patientName: adm.patientName,
            bedCode: adm.bedCode,
            scheduledDate: dateStr,
            scheduledTime: tm,
            doseKey,
          });
        }
      }
    }
    dueMedications.sort((a, b) => a.scheduledTime.localeCompare(b.scheduledTime));

    const wardMap = new Map<string, { wardName: string; total: number; occupied: number; available: number }>();
    for (const b of branchBeds) {
      const row = wardMap.get(b.wardName) ?? { wardName: b.wardName, total: 0, occupied: 0, available: 0 };
      row.total += 1;
      if (b.status === 'occupied') row.occupied += 1;
      if (b.status === 'available') row.available += 1;
      wardMap.set(b.wardName, row);
    }

    return {
      wardCensus: Array.from(wardMap.values()),
      activeAdmissions,
      dueMedications,
      completedDosesToday: records.length,
    };
  },

  addCarePlan(
    session: SessionContext,
    input: {
      admissionId: string;
      nursingDiagnosis: string;
      goal: string;
      interventions: string;
      frequencyMinutes: number;
    }
  ): NursingCarePlan {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const adm = db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null);
    if (!adm) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, adm.tenantId, 'ipd', adm.id);
    if (!input.nursingDiagnosis.trim() || !input.interventions.trim()) {
      throw new ValidationError('Nursing diagnosis and interventions are required.');
    }

    const ts = nowISO();
    const plan: NursingCarePlan = {
      id: generateId('ncp'),
      tenantId: session.tenantId,
      admissionId: adm.id,
      patientId: adm.patientId,
      nursingDiagnosis: input.nursingDiagnosis.trim(),
      goal: input.goal.trim() || 'Maintain physiological stability',
      interventions: input.interventions.trim(),
      frequencyMinutes: Math.max(15, input.frequencyMinutes || 240),
      status: 'active',
      authoredByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    adm.vitalsFrequencyMinutes = plan.frequencyMinutes;
    db.nursingCarePlans.unshift(plan);
    persistDb(db);
    return plan;
  },

  recordVitalIo(
    session: SessionContext,
    input: {
      admissionId: string;
      bpSystolic?: number;
      bpDiastolic?: number;
      pulse?: number;
      tempCelsius?: number;
      spo2?: number;
      respRate?: number;
      intakeOralMl: number;
      intakeIvMl: number;
      outputUrineMl: number;
      outputDrainMl: number;
      notes?: string;
    }
  ): IpdVitalIoEntry {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const adm = db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null);
    if (!adm) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, adm.tenantId, 'ipd', adm.id);

    const net =
      Math.max(0, input.intakeOralMl) +
      Math.max(0, input.intakeIvMl) -
      (Math.max(0, input.outputUrineMl) + Math.max(0, input.outputDrainMl));

    const ts = nowISO();
    const entry: IpdVitalIoEntry = {
      id: generateId('vio'),
      tenantId: session.tenantId,
      admissionId: adm.id,
      patientId: adm.patientId,
      recordedAt: ts,
      bpSystolic: input.bpSystolic,
      bpDiastolic: input.bpDiastolic,
      pulse: input.pulse,
      tempCelsius: input.tempCelsius,
      spo2: input.spo2,
      respRate: input.respRate,
      intakeOralMl: Math.max(0, input.intakeOralMl),
      intakeIvMl: Math.max(0, input.intakeIvMl),
      outputUrineMl: Math.max(0, input.outputUrineMl),
      outputDrainMl: Math.max(0, input.outputDrainMl),
      netFluidBalanceMl: net,
      notes: input.notes?.trim(),
      recordedByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.ipdVitalsIo.unshift(entry);
    persistDb(db);
    return entry;
  },

  createMarSchedule(
    session: SessionContext,
    input: {
      admissionId: string;
      drugName: string;
      dose: string;
      route: string;
      frequencyLabel: string;
      scheduledTimes: string[];
      isHighRisk: boolean;
      unitPricePaise: number;
    }
  ): IpdMarSchedule {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const adm = db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null);
    if (!adm) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, adm.tenantId, 'ipd', adm.id);
    if (!input.drugName.trim() || input.scheduledTimes.length === 0) {
      throw new ValidationError('Drug name and at least one scheduled time are required.');
    }

    const ts = nowISO();
    const sched: IpdMarSchedule = {
      id: generateId('mar'),
      tenantId: session.tenantId,
      admissionId: adm.id,
      patientId: adm.patientId,
      drugName: input.drugName.trim(),
      dose: input.dose.trim() || '1 dose',
      route: input.route.trim() || 'IV',
      frequencyLabel: input.frequencyLabel.trim() || 'TDS',
      scheduledTimes: input.scheduledTimes.map((t) => t.trim()).filter(Boolean),
      isHighRisk: input.isHighRisk,
      unitPricePaise: Math.max(0, Math.round(input.unitPricePaise)),
      orderedByName: session.userName,
      isActive: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.marSchedules.unshift(sched);
    persistDb(db);
    return sched;
  },

  recordMarDose(
    session: SessionContext,
    input: {
      scheduleId: string;
      scheduledDate: string;
      scheduledTime: string;
      outcome: MarDoseOutcome;
      reason?: string;
      doubleCheckedById?: string;
    }
  ): IpdMarAdminRecord {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const sched = db.marSchedules.find((s) => s.id === input.scheduleId && s.deletedAt === null);
    if (!sched) throw new NotFoundError('MAR medication schedule not found.');
    assertTenantScope(db, session, sched.tenantId, 'ipd', sched.id);

    const adm = db.ipdAdmissions.find((a) => a.id === sched.admissionId);
    if (!adm) throw new NotFoundError('Admission not found.');

    const doseKey = `${sched.id}:${input.scheduledDate}:${input.scheduledTime}`;
    const existing = db.marAdminRecords.find((r) => r.doseKey === doseKey && r.deletedAt === null);
    if (existing) {
      throw new ValidationError(
        `Each scheduled dose can have only one record (${sched.drugName} @ ${input.scheduledTime} on ${input.scheduledDate} already marked "${existing.outcome}").`
      );
    }

    if (input.outcome !== 'given' && (!input.reason || input.reason.trim().length < 4)) {
      throw new ValidationError(`Mandatory clinical reason (min 4 chars) is required when marking a dose "${input.outcome}".`);
    }

    let checkerName: string | undefined;
    if (sched.isHighRisk && input.outcome === 'given') {
      if (!input.doubleCheckedById) {
        throw new ValidationError('High-risk medication administration requires second-clinician double-check.');
      }
      if (input.doubleCheckedById === session.userId) {
        throw new ForbiddenError('High-risk drug double-check must be verified by a different clinician.');
      }
      const checker = db.users.find((u) => u.id === input.doubleCheckedById && u.deletedAt === null);
      if (!checker) throw new NotFoundError('Double-check verifier user not found.');
      checkerName = checker.fullName;
    }

    const ts = nowISO();
    let chargeId: string | undefined;
    if (input.outcome === 'given' && sched.unitPricePaise > 0) {
      const sourceRef = `ipd_mar_dose:${adm.ipdNumber}:${doseKey}`;
      const existingCharge = db.charges.find((c) => c.sourceRef === sourceRef && c.deletedAt === null);
      if (!existingCharge) {
        const chg: Charge = {
          id: generateId('chg'),
          tenantId: session.tenantId,
          hospitalId: adm.hospitalId,
          branchId: adm.branchId,
          patientId: adm.patientId,
          sourceRef,
          serviceId: 'ipd-mar-drug',
          serviceName: `${sched.drugName} (${sched.dose})`,
          category: 'pharmacy',
          doctorId: adm.admittingDoctorId,
          doctorName: adm.admittingDoctorName,
          priceList: adm.payerClass,
          quantity: 1,
          unitPricePaise: sched.unitPricePaise,
          gstPercent: 12,
          totalPaise: Math.round(sched.unitPricePaise * 1.12),
          description: `MAR dose ${input.scheduledDate} ${input.scheduledTime} (${adm.ipdNumber})`,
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
      } else {
        chargeId = existingCharge.id;
      }
    }

    const rec: IpdMarAdminRecord = {
      id: generateId('mrec'),
      tenantId: session.tenantId,
      admissionId: adm.id,
      scheduleId: sched.id,
      patientId: adm.patientId,
      drugName: sched.drugName,
      dose: sched.dose,
      route: sched.route,
      scheduledDate: input.scheduledDate,
      scheduledTime: input.scheduledTime,
      doseKey,
      outcome: input.outcome,
      reason: input.reason?.trim(),
      isHighRisk: sched.isHighRisk,
      administeredById: session.userId,
      administeredByName: session.userName,
      doubleCheckedById: input.doubleCheckedById,
      doubleCheckedByName: checkerName,
      administeredAt: ts,
      chargeId,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    db.marAdminRecords.unshift(rec);
    recordAudit(db, session, {
      action: 'create',
      resource: 'ipd',
      recordId: rec.id,
      summary: `MAR ${sched.drugName} (${input.scheduledTime}) -> ${input.outcome}${checkerName ? ` [2x verified by ${checkerName}]` : ''}`,
      reason: input.reason?.trim(),
    });
    persistDb(db);
    return rec;
  },

  recordRiskAssessment(
    session: SessionContext,
    input: {
      admissionId: string;
      fallRiskScore: number;
      pressureInjuryScore: number;
      precautions: string;
    }
  ): NursingRiskAssessment {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const adm = db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null);
    if (!adm) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, adm.tenantId, 'ipd', adm.id);

    const fallBand: NursingRiskAssessment['fallRiskBand'] =
      input.fallRiskScore >= 45 ? 'high' : input.fallRiskScore >= 25 ? 'moderate' : 'low';
    const piBand: NursingRiskAssessment['pressureInjuryBand'] =
      input.pressureInjuryScore <= 12 ? 'high' : input.pressureInjuryScore <= 14 ? 'moderate' : 'low';

    const ts = nowISO();
    const rec: NursingRiskAssessment = {
      id: generateId('rsk'),
      tenantId: session.tenantId,
      admissionId: adm.id,
      patientId: adm.patientId,
      assessedAt: ts,
      fallRiskScore: input.fallRiskScore,
      fallRiskBand: fallBand,
      pressureInjuryScore: input.pressureInjuryScore,
      pressureInjuryBand: piBand,
      precautions: input.precautions.trim() || 'Bed rails up; 2-hourly repositioning',
      assessedByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.nursingRiskAssessments.unshift(rec);
    persistDb(db);
    return rec;
  },

  createSbarHandover(
    session: SessionContext,
    input: {
      admissionId: string;
      shiftLabel: SbarHandover['shiftLabel'];
      situation: string;
      background: string;
      assessment: string;
      recommendation: string;
    }
  ): SbarHandover {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const adm = db.ipdAdmissions.find((a) => a.id === input.admissionId && a.deletedAt === null);
    if (!adm) throw new NotFoundError('Admission not found.');
    assertTenantScope(db, session, adm.tenantId, 'ipd', adm.id);

    if (!input.situation.trim() || !input.recommendation.trim()) {
      throw new ValidationError('SBAR Situation and Recommendation fields are required.');
    }

    const ts = nowISO();
    const sbar: SbarHandover = {
      id: generateId('sbar'),
      tenantId: session.tenantId,
      admissionId: adm.id,
      branchId: adm.branchId,
      patientName: adm.patientName,
      bedCode: adm.bedCode,
      shiftLabel: input.shiftLabel,
      situation: input.situation.trim(),
      background: input.background.trim(),
      assessment: input.assessment.trim(),
      recommendation: input.recommendation.trim(),
      handedOverBy: session.userId,
      handedOverByName: session.userName,
      handedOverAt: ts,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.sbarHandovers.unshift(sbar);
    persistDb(db);
    return sbar;
  },

  acknowledgeSbarHandover(session: SessionContext, handoverId: string): SbarHandover {
    const db = getDb();
    requirePermission(db, session, 'ipd.update', 'ipd');
    const sbar = db.sbarHandovers.find((s) => s.id === handoverId && s.deletedAt === null);
    if (!sbar) throw new NotFoundError('SBAR handover not found.');
    assertTenantScope(db, session, sbar.tenantId, 'ipd', handoverId);
    if (sbar.handedOverBy === session.userId) {
      throw new ForbiddenError('Incoming shift clinician must acknowledge the SBAR handover.');
    }
    const ts = nowISO();
    sbar.receivedBy = session.userId;
    sbar.receivedByName = session.userName;
    sbar.acknowledgedAt = ts;
    sbar.updatedAt = ts;
    persistDb(db);
    return sbar;
  },
};
