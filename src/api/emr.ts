import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type {
  AllergyCategory,
  AllergyRecord,
  AllergySeverity,
  DocumentAddendum,
  Encounter,
  EncounterDiagnosis,
  EncounterProcedure,
  HealthReading,
  LabDiagnosticResult,
  ProblemListItem,
  SpecialtyCode,
  SpecialtyTemplate,
  VaccinationRecord,
} from '../types/emr';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { patientsApi } from './patients';
import { nowISO } from '../utils/format';
import type { LetterheadConfig } from '../types/tenant';
import { buildRegisteredDoctors } from './doctorDirectory';

function syncPatientAllergyTags(db: ReturnType<typeof getDb>, patientId: string) {
  const pat = db.patients.find((p) => p.id === patientId && p.deletedAt === null);
  if (!pat) return;
  const active = db.allergies.filter(
    (a) => a.tenantId === pat.tenantId && a.patientId === patientId && a.status === 'active' && a.deletedAt === null
  );
  pat.allergies = active.map(
    (a) => `${a.substance} (${a.severity.charAt(0).toUpperCase() + a.severity.slice(1).replace('_', ' ')})`
  );
}

export const emrApi = {
  getDoctorDashboard(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.view', 'clinical_notes');
    const today = new Date().toISOString().slice(0, 10);

    const isResident = session.activeRoleCode === 'resident';
    const myQueue = filterTenantRecords(session, db.appointments)
      .filter(
        (a) =>
          a.appointmentDate === today &&
          a.status !== 'cancelled' &&
          a.status !== 'no_show' &&
          (isResident || session.activeRoleCode === 'hospital_admin' || a.doctorId === session.userId)
      )
      .sort((a, b) => a.slotTime.localeCompare(b.slotTime));

    const pendingResults = filterTenantRecords(session, db.labResults)
      .filter((r) => !r.acknowledgedAt)
      .sort((a, b) => Number(b.isCritical) - Number(a.isCritical) || b.reportedAt.localeCompare(a.reportedAt));

    const unsignedEncounters = filterTenantRecords(session, db.encounters).filter(
      (e) => e.status !== 'signed' && (isResident || e.doctorId === session.userId || e.cosignRequestedToDoctorId === session.userId)
    );
    const unsignedRx = filterTenantRecords(session, db.prescriptions).filter(
      (p) => p.status !== 'signed' && (isResident || p.doctorId === session.userId || p.cosignRequestedToDoctorId === session.userId)
    );
    const unsignedDocs = filterTenantRecords(session, db.clinicalDocuments).filter(
      (d) => d.status !== 'signed' && (isResident || d.doctorId === session.userId || d.cosignRequestedToDoctorId === session.userId)
    );

    const attendingDoctors = buildRegisteredDoctors(db, session.tenantId, {
      includeInactive: false,
    }).map((d) => ({
      id: d.doctorId,
      name: d.fullName,
      department: d.departmentName,
    }));

    return {
      myQueue,
      pendingResults,
      unsignedEncounters,
      unsignedRx,
      unsignedDocs,
      attendingDoctors,
    };
  },

  getLetterhead(session: SessionContext, hospitalId?: string): LetterheadConfig | undefined {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.view', 'clinical_notes');
    const hosp =
      db.hospitals.find(
        (h) => h.tenantId === session.tenantId && h.deletedAt === null && (!hospitalId || h.id === hospitalId)
      ) ?? db.hospitals.find((h) => h.tenantId === session.tenantId && h.deletedAt === null);
    return hosp?.letterhead;
  },

  getTemplates(session: SessionContext): SpecialtyTemplate[] {
    const db = getDb();
    requirePermission(db, session, 'emr_templates.view', 'emr_templates');
    return filterTenantRecords(session, db.specialtyTemplates).sort((a, b) =>
      a.specialtyName.localeCompare(b.specialtyName)
    );
  },

  updateTemplate(
    session: SessionContext,
    templateId: string,
    patch: Partial<Pick<SpecialtyTemplate, 'chiefComplaintPrompt' | 'historyChecklist' | 'examFields' | 'defaultPlanChecklist' | 'isActive'>>
  ): SpecialtyTemplate {
    const db = getDb();
    requirePermission(db, session, 'emr_templates.update', 'emr_templates');
    const tpl = db.specialtyTemplates.find((t) => t.id === templateId && t.deletedAt === null);
    if (!tpl) throw new NotFoundError('Specialty template not found.');
    assertTenantScope(db, session, tpl.tenantId, 'emr_templates', templateId);

    Object.assign(tpl, patch, {
      version: tpl.version + 1,
      updatedAt: nowISO(),
      updatedBy: session.userId,
    });
    recordAudit(db, session, {
      action: 'update',
      resource: 'emr_templates',
      recordId: templateId,
      summary: `Updated ${tpl.specialtyName} EMR template`,
    });
    persistDb(db);
    return tpl;
  },

  getPatientChart(session: SessionContext, patientId: string) {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.view', 'clinical_notes');
    const patient = patientsApi.getById(session, patientId);

    const encounters = filterTenantRecords(session, db.encounters)
      .filter((e) => e.patientId === patientId)
      .sort((a, b) => b.visitDate.localeCompare(a.visitDate));
    const allergies = filterTenantRecords(session, db.allergies)
      .filter((a) => a.patientId === patientId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const problems = filterTenantRecords(session, db.problems)
      .filter((p) => p.patientId === patientId)
      .sort((a, b) => b.onsetDate.localeCompare(a.onsetDate));
    const vaccinations = filterTenantRecords(session, db.vaccinations)
      .filter((v) => v.patientId === patientId)
      .sort((a, b) => b.administeredDate.localeCompare(a.administeredDate));
    const healthReadings = filterTenantRecords(session, db.healthReadings)
      .filter((h) => h.patientId === patientId)
      .sort((a, b) => a.readingDate.localeCompare(b.readingDate));
    const vitals = filterTenantRecords(session, db.vitals)
      .filter((v) => v.patientId === patientId)
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    const orders = filterTenantRecords(session, db.clinicalOrders)
      .filter((o) => o.patientId === patientId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const prescriptions = filterTenantRecords(session, db.prescriptions)
      .filter((p) => p.patientId === patientId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const documents = filterTenantRecords(session, db.clinicalDocuments)
      .filter((d) => d.patientId === patientId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const results = filterTenantRecords(session, db.labResults)
      .filter((r) => r.patientId === patientId)
      .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt));

    return {
      patient,
      encounters,
      allergies,
      problems,
      vaccinations,
      healthReadings,
      vitals,
      orders,
      prescriptions,
      documents,
      results,
    };
  },

  getOrCreateEncounterForAppointment(session: SessionContext, appointmentId: string): Encounter {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.view', 'clinical_notes');
    const apt = db.appointments.find((a) => a.id === appointmentId && a.deletedAt === null);
    if (!apt) throw new NotFoundError('Appointment not found.');
    assertTenantScope(db, session, apt.tenantId, 'appointments', appointmentId);

    const existing = db.encounters.find(
      (e) => e.tenantId === session.tenantId && e.appointmentId === appointmentId && e.deletedAt === null
    );
    if (existing) {
      recordAudit(db, session, {
        action: 'view',
        resource: 'clinical_notes',
        recordId: existing.id,
        summary: `Opened encounter for ${existing.patientName} (${existing.patientUhid})`,
      });
      persistDb(db);
      return existing;
    }

    requirePermission(db, session, 'clinical_notes.create', 'clinical_notes');
    const deptLower = apt.departmentName.toLowerCase();
    let specialtyCode: SpecialtyCode = 'general_medicine';
    if (deptLower.includes('paed')) specialtyCode = 'paediatrics';
    else if (deptLower.includes('card')) specialtyCode = 'cardiology';
    else if (deptLower.includes('ortho')) specialtyCode = 'orthopaedics';
    else if (deptLower.includes('obg') || deptLower.includes('obstet')) specialtyCode = 'obg';

    const ts = nowISO();
    const enc: Encounter = {
      id: generateId('enc'),
      tenantId: session.tenantId,
      hospitalId: apt.hospitalId,
      branchId: apt.branchId,
      appointmentId: apt.id,
      patientId: apt.patientId,
      patientName: apt.patientName,
      patientUhid: apt.patientUhid,
      doctorId: session.userId,
      doctorName: session.userName,
      specialtyCode,
      visitDate: apt.appointmentDate,
      status: 'draft',
      subjective: apt.chiefComplaint ?? '',
      historyOfPresentIllness: '',
      pastMedicalHistory: '',
      objective: '',
      examinationFindings: '',
      specialtyFields: {},
      assessment: '',
      plan: '',
      icd10Diagnoses: [],
      proceduresPerformed: [],
      addenda: [],
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.encounters.unshift(enc);
    recordAudit(db, session, {
      action: 'create',
      resource: 'clinical_notes',
      recordId: enc.id,
      summary: `Created OPD encounter for ${apt.patientUhid} (${apt.departmentName})`,
    });
    persistDb(db);
    return enc;
  },

  saveEncounter(
    session: SessionContext,
    encounterId: string,
    patch: Partial<{
      specialtyCode: SpecialtyCode;
      subjective: string;
      historyOfPresentIllness: string;
      pastMedicalHistory: string;
      objective: string;
      examinationFindings: string;
      specialtyFields: Record<string, string>;
      assessment: string;
      plan: string;
      icd10Diagnoses: EncounterDiagnosis[];
      proceduresPerformed: EncounterProcedure[];
      followUpDate: string;
      followUpInstructions: string;
      humanEditedConfirmed: boolean;
    }>
  ): Encounter {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.update', 'clinical_notes');
    const enc = db.encounters.find((e) => e.id === encounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('Encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'clinical_notes', encounterId);

    if (enc.status === 'signed') {
      throw new ForbiddenError('Signed clinical encounter is immutable. Append a versioned addendum instead.');
    }

    const { humanEditedConfirmed, ...fieldPatch } = patch;
    Object.assign(enc, fieldPatch, {
      version: enc.version + 1,
      updatedAt: nowISO(),
      updatedBy: session.userId,
    });

    if (enc.aiDraftLogId) {
      const currentSnapshot = JSON.stringify({
        subjective: enc.subjective,
        hpi: enc.historyOfPresentIllness,
        objective: enc.objective,
        assessment: enc.assessment,
        plan: enc.plan,
      });
      if (humanEditedConfirmed || (enc.aiDraftOriginalSnapshot && currentSnapshot !== enc.aiDraftOriginalSnapshot)) {
        enc.aiDraftHumanEdited = true;
      }
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'clinical_notes',
      recordId: enc.id,
      summary: `Updated draft SOAP encounter for ${enc.patientUhid}`,
    });
    persistDb(db);
    return enc;
  },

  signEncounter(session: SessionContext, encounterId: string): Encounter {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.sign', 'clinical_notes');
    const enc = db.encounters.find((e) => e.id === encounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('Encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'clinical_notes', encounterId);

    if (enc.status === 'signed') {
      throw new ValidationError('Encounter is already signed.');
    }
    if (enc.aiDraftLogId && !enc.aiDraftHumanEdited) {
      throw new ValidationError(
        'AI-generated visit note draft cannot be signed until reviewed and edited by a clinician.'
      );
    }
    if (!enc.subjective.trim() || !enc.assessment.trim()) {
      throw new ValidationError('Subjective (chief complaint) and Assessment are required before signing.');
    }

    const ts = nowISO();
    enc.status = 'signed';
    enc.signedBy = session.userId;
    enc.signedByName = session.userName;
    enc.signedAt = ts;
    enc.version += 1;
    enc.updatedAt = ts;
    enc.updatedBy = session.userId;

    if (enc.aiDraftLogId) {
      const aiLog = db.aiInteractionLogs.find((l) => l.id === enc.aiDraftLogId);
      if (aiLog) {
        aiLog.reviewerAction = 'edited_signed';
        aiLog.reviewerId = session.userId;
        aiLog.reviewerName = session.userName;
        aiLog.reviewedAt = ts;
        aiLog.updatedAt = ts;
      }
    }

    recordAudit(db, session, {
      action: 'sign',
      resource: 'clinical_notes',
      recordId: enc.id,
      summary: `Signed clinical encounter for ${enc.patientUhid}`,
    });
    persistDb(db);
    return enc;
  },

  requestEncounterCosign(session: SessionContext, encounterId: string, cosignerDoctorId: string): Encounter {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.update', 'clinical_notes');
    const enc = db.encounters.find((e) => e.id === encounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('Encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'clinical_notes', encounterId);
    if (enc.status === 'signed') throw new ValidationError('Encounter is already signed.');

    const cosigner = db.users.find((u) => u.id === cosignerDoctorId && u.deletedAt === null);
    if (!cosigner) throw new NotFoundError('Co-signing consultant not found.');
    assertTenantScope(db, session, cosigner.tenantId, 'users', cosigner.id);

    enc.status = 'pending_cosign';
    enc.cosignRequestedToDoctorId = cosigner.id;
    enc.cosignRequestedToDoctorName = cosigner.fullName;
    enc.version += 1;
    enc.updatedAt = nowISO();
    enc.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'clinical_notes',
      recordId: enc.id,
      summary: `Submitted encounter for co-sign to ${cosigner.fullName}`,
    });
    persistDb(db);
    return enc;
  },

  cosignEncounter(session: SessionContext, encounterId: string): Encounter {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.sign', 'clinical_notes');
    const enc = db.encounters.find((e) => e.id === encounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('Encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'clinical_notes', encounterId);
    if (enc.status === 'signed') throw new ValidationError('Encounter is already signed.');
    if (enc.aiDraftLogId && !enc.aiDraftHumanEdited) {
      throw new ValidationError(
        'AI-generated visit note draft cannot be co-signed until edited by a clinician.'
      );
    }

    const ts = nowISO();
    enc.status = 'signed';
    enc.signedBy = enc.doctorId;
    enc.signedByName = enc.doctorName;
    enc.signedAt = ts;
    enc.cosignedBy = session.userId;
    enc.cosignedByName = session.userName;
    enc.cosignedAt = ts;
    enc.version += 1;
    enc.updatedAt = ts;
    enc.updatedBy = session.userId;

    if (enc.aiDraftLogId) {
      const aiLog = db.aiInteractionLogs.find((l) => l.id === enc.aiDraftLogId);
      if (aiLog) {
        aiLog.reviewerAction = 'edited_signed';
        aiLog.reviewerId = session.userId;
        aiLog.reviewerName = session.userName;
        aiLog.reviewedAt = ts;
        aiLog.updatedAt = ts;
      }
    }

    recordAudit(db, session, {
      action: 'sign',
      resource: 'clinical_notes',
      recordId: enc.id,
      summary: `Co-signed resident encounter for ${enc.patientUhid}`,
    });
    persistDb(db);
    return enc;
  },

  addEncounterAddendum(session: SessionContext, encounterId: string, note: string): Encounter {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.update', 'clinical_notes');
    const enc = db.encounters.find((e) => e.id === encounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('Encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'clinical_notes', encounterId);
    if (enc.status !== 'signed') {
      throw new ValidationError('Addenda are only for signed encounters; edit the draft directly.');
    }
    if (!note.trim() || note.trim().length < 5) {
      throw new ValidationError('Addendum note (min 5 characters) is required.');
    }

    const ts = nowISO();
    const canSign = hasPermission(session, 'clinical_notes.sign');
    const addendum: DocumentAddendum = {
      id: generateId('add'),
      addendumNumber: enc.addenda.length + 1,
      note: note.trim(),
      authoredBy: session.userId,
      authoredByName: session.userName,
      authoredAt: ts,
      cosignedBy: canSign ? session.userId : undefined,
      cosignedByName: canSign ? session.userName : undefined,
      cosignedAt: canSign ? ts : undefined,
    };
    enc.addenda.push(addendum);
    enc.version += 1;
    enc.updatedAt = ts;
    enc.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'clinical_notes',
      recordId: enc.id,
      summary: `Added addendum #${addendum.addendumNumber} to signed encounter ${enc.patientUhid}`,
      reason: note.trim(),
    });
    persistDb(db);
    return enc;
  },

  addAllergy(
    session: SessionContext,
    input: { patientId: string; category: AllergyCategory; substance: string; drugClass?: string; severity: AllergySeverity; reaction: string }
  ): AllergyRecord {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.create', 'clinical_notes');
    const pat = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!pat) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, pat.tenantId, 'patients', pat.id);
    if (!input.substance.trim() || !input.reaction.trim()) {
      throw new ValidationError('Substance and reaction description are required.');
    }

    const ts = nowISO();
    const rec: AllergyRecord = {
      id: generateId('alg'),
      tenantId: session.tenantId,
      patientId: pat.id,
      category: input.category,
      substance: input.substance.trim(),
      drugClass: input.drugClass?.trim() || undefined,
      severity: input.severity,
      reaction: input.reaction.trim(),
      status: 'active',
      recordedByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.allergies.unshift(rec);
    syncPatientAllergyTags(db, pat.id);
    recordAudit(db, session, {
      action: 'create',
      resource: 'clinical_notes',
      recordId: rec.id,
      summary: `Recorded ${input.severity} allergy (${input.substance}) for ${pat.uhid}`,
    });
    persistDb(db);
    return rec;
  },

  resolveAllergy(session: SessionContext, allergyId: string): AllergyRecord {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.update', 'clinical_notes');
    const rec = db.allergies.find((a) => a.id === allergyId && a.deletedAt === null);
    if (!rec) throw new NotFoundError('Allergy record not found.');
    assertTenantScope(db, session, rec.tenantId, 'clinical_notes', allergyId);
    rec.status = 'resolved';
    rec.version += 1;
    rec.updatedAt = nowISO();
    rec.updatedBy = session.userId;
    syncPatientAllergyTags(db, rec.patientId);
    persistDb(db);
    return rec;
  },

  addProblem(
    session: SessionContext,
    input: { patientId: string; icd10Code?: string; title: string; status: 'active' | 'chronic' | 'resolved'; onsetDate: string; notes?: string }
  ): ProblemListItem {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.create', 'clinical_notes');
    const pat = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!pat) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, pat.tenantId, 'patients', pat.id);
    if (!input.title.trim()) throw new ValidationError('Problem title is required.');
    const ts = nowISO();
    const prob: ProblemListItem = {
      id: generateId('prob'),
      tenantId: session.tenantId,
      patientId: input.patientId,
      icd10Code: input.icd10Code,
      title: input.title.trim(),
      status: input.status,
      onsetDate: input.onsetDate,
      notes: input.notes?.trim(),
      recordedByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.problems.unshift(prob);
    persistDb(db);
    return prob;
  },

  addVaccination(
    session: SessionContext,
    input: { patientId: string; vaccineName: string; doseLabel: string; administeredDate: string; lotNumber?: string; site?: string; nextDueDate?: string }
  ): VaccinationRecord {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.create', 'clinical_notes');
    const pat = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!pat) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, pat.tenantId, 'patients', pat.id);
    if (!input.vaccineName.trim()) throw new ValidationError('Vaccine name is required.');
    const ts = nowISO();
    const vac: VaccinationRecord = {
      id: generateId('vac'),
      tenantId: session.tenantId,
      patientId: input.patientId,
      vaccineName: input.vaccineName.trim(),
      doseLabel: input.doseLabel.trim() || 'Dose 1',
      administeredDate: input.administeredDate,
      lotNumber: input.lotNumber?.trim(),
      site: input.site?.trim(),
      nextDueDate: input.nextDueDate || undefined,
      givenBy: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.vaccinations.unshift(vac);
    persistDb(db);
    return vac;
  },

  addHealthReading(
    session: SessionContext,
    input: {
      patientId: string;
      readingDate: string;
      readingType: 'bp' | 'glucose' | 'weight_height';
      bpSystolic?: number;
      bpDiastolic?: number;
      fastingGlucoseMgDl?: number;
      ppGlucoseMgDl?: number;
      weightKg?: number;
      heightCm?: number;
      notes?: string;
    }
  ): HealthReading {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.create', 'clinical_notes');
    const pat = db.patients.find((p) => p.id === input.patientId && p.deletedAt === null);
    if (!pat) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, pat.tenantId, 'patients', pat.id);
    const ts = nowISO();
    const rec: HealthReading = {
      id: generateId('hr'),
      tenantId: session.tenantId,
      patientId: input.patientId,
      recordedAt: ts,
      readingDate: input.readingDate,
      readingType: input.readingType,
      bpSystolic: input.bpSystolic,
      bpDiastolic: input.bpDiastolic,
      fastingGlucoseMgDl: input.fastingGlucoseMgDl,
      ppGlucoseMgDl: input.ppGlucoseMgDl,
      weightKg: input.weightKg,
      heightCm: input.heightCm,
      notes: input.notes?.trim(),
      recordedByName: session.userName,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.healthReadings.push(rec);
    persistDb(db);
    return rec;
  },

  listResults(session: SessionContext, onlyUnacknowledged = false): LabDiagnosticResult[] {
    const db = getDb();
    requirePermission(db, session, 'lab.view', 'lab');
    return filterTenantRecords(session, db.labResults)
      .filter((r) => (onlyUnacknowledged ? !r.acknowledgedAt : true))
      .sort((a, b) => Number(b.isCritical) - Number(a.isCritical) || b.reportedAt.localeCompare(a.reportedAt));
  },

  acknowledgeResult(session: SessionContext, resultId: string, note: string): LabDiagnosticResult {
    const db = getDb();
    requirePermission(db, session, 'clinical_notes.view', 'clinical_notes');
    const res = db.labResults.find((r) => r.id === resultId && r.deletedAt === null);
    if (!res) throw new NotFoundError('Diagnostic result not found.');
    assertTenantScope(db, session, res.tenantId, 'lab', resultId);
    if (res.isCritical && (!note.trim() || note.trim().length < 4)) {
      throw new ValidationError('Critical result acknowledgement requires a clinical action note.');
    }

    const ts = nowISO();
    res.acknowledgedBy = session.userId;
    res.acknowledgedByName = session.userName;
    res.acknowledgedAt = ts;
    res.acknowledgementNote = note.trim() || 'Reviewed and acknowledged';
    res.version += 1;
    res.updatedAt = ts;
    res.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'approve',
      resource: 'lab',
      recordId: res.id,
      summary: `Acknowledged ${res.isCritical ? 'CRITICAL ' : ''}result: ${res.testName} (${res.patientUhid})`,
      reason: res.acknowledgementNote,
    });
    persistDb(db);
    return res;
  },
};
