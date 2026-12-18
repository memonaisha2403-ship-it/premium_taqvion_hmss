import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type { Encounter } from '../types/emr';
import type {
  AiFeatureKey,
  AiInteractionLog,
  AiReviewerAction,
  AiSourceLink,
  TenantAiConfig,
} from '../types/step9';
import { generateId, getDb, persistDb, type HmsDatabase } from '../api/store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from '../api/guard';
import { analyticsApi } from '../api/analytics';
import { revenueReportsApi } from '../api/revenueReports';
import { nowISO } from '../utils/format';
import { AI_PROVIDER_INFO, MockAssistiveAiProvider } from './provider';

export function computeEncounterAiSnapshot(enc: Pick<Encounter, 'subjective' | 'historyOfPresentIllness' | 'objective' | 'assessment' | 'plan'>): string {
  return JSON.stringify({
    subjective: enc.subjective,
    hpi: enc.historyOfPresentIllness,
    objective: enc.objective,
    assessment: enc.assessment,
    plan: enc.plan,
  });
}

function getOrCreateTenantAiConfig(db: HmsDatabase, tenantId: string, actorId = 'system'): TenantAiConfig {
  let cfg = db.aiFeatureConfigs.find((c) => c.tenantId === tenantId && c.deletedAt === null);
  if (!cfg) {
    const ts = nowISO();
    cfg = {
      id: generateId('aiconf'),
      tenantId,
      features: {
        visit_note_draft: true,
        chart_summary: true,
        billing_anomaly: true,
        no_show_risk: true,
        owner_kpi_qa: true,
      },
      providerName: AI_PROVIDER_INFO.providerLabel,
      modelId: AI_PROVIDER_INFO.modelId,
      isMockProvider: AI_PROVIDER_INFO.isMockProvider,
      createdAt: ts,
      createdBy: actorId,
      updatedAt: ts,
      updatedBy: actorId,
      version: 1,
      deletedAt: null,
    };
    db.aiFeatureConfigs.push(cfg);
  }
  return cfg;
}

function assertFeatureEnabled(db: HmsDatabase, session: SessionContext, feature: AiFeatureKey): TenantAiConfig {
  const cfg = getOrCreateTenantAiConfig(db, session.tenantId, session.userId);
  if (!cfg.features[feature]) {
    throw new ValidationError(
      `AI feature "${feature.replace(/_/g, ' ')}" is turned off for this hospital tenant.`
    );
  }
  return cfg;
}

function appendAiLog(
  db: HmsDatabase,
  session: SessionContext,
  input: {
    feature: AiFeatureKey;
    promptVersion: string;
    patientId?: string;
    encounterId?: string;
    inputSummary: string;
    outputText: string;
    sourceLinks: AiSourceLink[];
    requiresClinicianSignoff: boolean;
    linkedRecordId?: string;
    phiExcluded: boolean;
  }
): AiInteractionLog {
  const ts = nowISO();
  const log: AiInteractionLog = {
    id: generateId('ailog'),
    tenantId: session.tenantId,
    hospitalId: session.hospitalId,
    branchId: session.branchId,
    feature: input.feature,
    providerLabel: AI_PROVIDER_INFO.providerLabel,
    model: AI_PROVIDER_INFO.modelId,
    promptVersion: input.promptVersion,
    patientId: input.patientId,
    encounterId: input.encounterId,
    inputSummary: input.inputSummary,
    outputText: input.outputText,
    sourceLinks: input.sourceLinks,
    isAiDraft: true,
    requiresClinicianSignoff: input.requiresClinicianSignoff,
    reviewerAction: 'pending_review',
    linkedRecordId: input.linkedRecordId,
    phiExcluded: input.phiExcluded,
    createdAt: ts,
    createdBy: session.userId,
    updatedAt: ts,
    updatedBy: session.userId,
    version: 1,
    deletedAt: null,
  };
  db.aiInteractionLogs.unshift(log);
  recordAudit(db, session, {
    action: 'create',
    resource: 'ai_assistant',
    recordId: log.id,
    summary: `AI ${input.feature} invoked (${AI_PROVIDER_INFO.modelId}, ${input.promptVersion})`,
  });
  return log;
}

export const aiAssistant = {
  getProviderInfo() {
    return AI_PROVIDER_INFO;
  },

  getConfig(session: SessionContext): TenantAiConfig {
    const db = getDb();
    requirePermission(db, session, 'ai_assistant.view', 'ai_assistant');
    const cfg = getOrCreateTenantAiConfig(db, session.tenantId, session.userId);
    persistDb(db);
    return cfg;
  },

  setFeatureToggle(session: SessionContext, feature: AiFeatureKey, enabled: boolean): TenantAiConfig {
    const db = getDb();
    requirePermission(db, session, 'ai_assistant.approve', 'ai_assistant');
    const cfg = getOrCreateTenantAiConfig(db, session.tenantId, session.userId);
    cfg.features[feature] = enabled;
    cfg.updatedAt = nowISO();
    cfg.updatedBy = session.userId;
    cfg.version += 1;
    recordAudit(db, session, {
      action: 'update',
      resource: 'ai_assistant',
      recordId: cfg.id,
      summary: `${enabled ? 'Enabled' : 'Disabled'} AI feature "${feature}" for tenant`,
    });
    persistDb(db);
    return cfg;
  },

  listLogs(session: SessionContext, featureFilter?: AiFeatureKey): AiInteractionLog[] {
    const db = getDb();
    requirePermission(db, session, 'ai_assistant.view', 'ai_assistant');
    return filterTenantRecords(session, db.aiInteractionLogs)
      .filter((l) => (!featureFilter ? true : l.feature === featureFilter))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  reviewLog(
    session: SessionContext,
    logId: string,
    action: Exclude<AiReviewerAction, 'pending_review'>,
    reviewNote?: string
  ): AiInteractionLog {
    const db = getDb();
    requirePermission(db, session, 'ai_assistant.update', 'ai_assistant');
    const log = db.aiInteractionLogs.find((l) => l.id === logId && l.deletedAt === null);
    if (!log) throw new NotFoundError('AI interaction log not found.');
    assertTenantScope(db, session, log.tenantId, 'ai_assistant', logId);

    const ts = nowISO();
    log.reviewerAction = action;
    log.reviewerId = session.userId;
    log.reviewerName = session.userName;
    log.reviewedAt = ts;
    log.reviewNote = reviewNote?.trim() || undefined;
    log.updatedAt = ts;
    log.updatedBy = session.userId;

    recordAudit(db, session, {
      action: 'update',
      resource: 'ai_assistant',
      recordId: log.id,
      summary: `AI output marked "${action}" by ${session.userName}`,
    });
    persistDb(db);
    return log;
  },

  generateVisitNoteDraft(
    session: SessionContext,
    input: { encounterId: string; dictationText: string; applyToEncounter?: boolean }
  ): { log: AiInteractionLog; encounter: Encounter; draft: ReturnType<typeof MockAssistiveAiProvider.draftVisitNote> } {
    const db = getDb();
    requirePermission(db, session, 'ai_assistant.create', 'ai_assistant');
    requirePermission(db, session, 'clinical_notes.update', 'clinical_notes');
    assertFeatureEnabled(db, session, 'visit_note_draft');

    if (!input.dictationText.trim() || input.dictationText.trim().length < 8) {
      throw new ValidationError('Enter clinician dictation text (min 8 characters) to generate a draft.');
    }

    const enc = db.encounters.find((e) => e.id === input.encounterId && e.deletedAt === null);
    if (!enc) throw new NotFoundError('Encounter not found.');
    assertTenantScope(db, session, enc.tenantId, 'clinical_notes', enc.id);
    if (enc.status === 'signed') {
      throw new ForbiddenError('Cannot apply AI draft onto an already signed encounter.');
    }

    const draft = MockAssistiveAiProvider.draftVisitNote({
      dictationText: input.dictationText,
      specialtyCode: enc.specialtyCode,
      patientUhid: enc.patientUhid,
    });

    const log = appendAiLog(db, session, {
      feature: 'visit_note_draft',
      promptVersion: 'v1.2-soap-assist',
      patientId: enc.patientId,
      encounterId: enc.id,
      inputSummary: `Dictation (${input.dictationText.trim().length} chars) for ${enc.patientUhid}`,
      outputText: draft.fullDraftText,
      sourceLinks: [
        {
          label: `Encounter (${enc.visitDate})`,
          recordType: 'encounter',
          recordId: enc.id,
          route: enc.appointmentId ? `/emr/encounter/${enc.appointmentId}` : `/patients/${enc.patientId}`,
        },
      ],
      requiresClinicianSignoff: true,
      linkedRecordId: enc.id,
      phiExcluded: false,
    });

    if (input.applyToEncounter !== false) {
      enc.subjective = draft.subjective;
      enc.historyOfPresentIllness = draft.historyOfPresentIllness;
      enc.objective = draft.objective;
      enc.assessment = draft.assessment;
      enc.plan = draft.plan;
      enc.aiDraftLogId = log.id;
      enc.aiDraftOriginalSnapshot = computeEncounterAiSnapshot(enc);
      enc.aiDraftHumanEdited = false;
      enc.updatedAt = nowISO();
      enc.updatedBy = session.userId;
      enc.version += 1;
    }

    persistDb(db);
    return { log, encounter: enc, draft };
  },

  generateChartSummary(session: SessionContext, patientId: string): AiInteractionLog {
    const db = getDb();
    requirePermission(db, session, 'ai_assistant.create', 'ai_assistant');
    requirePermission(db, session, 'clinical_notes.view', 'clinical_notes');
    assertFeatureEnabled(db, session, 'chart_summary');

    const pat = db.patients.find((p) => p.id === patientId && p.deletedAt === null);
    if (!pat) throw new NotFoundError('Patient not found.');
    assertTenantScope(db, session, pat.tenantId, 'patients', patientId);

    const allergies = filterTenantRecords(session, db.allergies).filter((a) => a.patientId === patientId);
    const problems = filterTenantRecords(session, db.problems).filter((p) => p.patientId === patientId);
    const encounters = filterTenantRecords(session, db.encounters)
      .filter((e) => e.patientId === patientId)
      .sort((a, b) => b.visitDate.localeCompare(a.visitDate));
    const releasedLabs = filterTenantRecords(session, db.labReportVersions)
      .filter((r) => r.patientId === patientId && r.status === 'released')
      .map((r) => ({
        id: r.id,
        testName: r.testName,
        accessionNumber: r.accessionNumber,
        releasedAt: r.releasedAt,
        hasCritical: (r.resultValues ?? []).some((p) => p.flag === 'critical_high' || p.flag === 'critical_low'),
      }));
    const signedRx = filterTenantRecords(session, db.prescriptions).filter(
      (rx) => rx.patientId === patientId && rx.status === 'signed'
    );
    const admissions = filterTenantRecords(session, db.ipdAdmissions).filter((a) => a.patientId === patientId);

    const res = MockAssistiveAiProvider.summarizeChart({
      patientId: pat.id,
      patientUhid: pat.uhid,
      ageYears: pat.ageYears,
      sex: pat.sex,
      allergies: allergies.map((a) => ({ allergen: a.substance, severity: a.severity })),
      problems: problems.map((p) => ({ problemName: p.title, icdCode: p.icd10Code, status: p.status })),
      encounters,
      releasedLabs,
      signedRx: signedRx.map((r) => ({ id: r.id, rxNumber: r.rxNumber, itemsCount: r.items.length, signedAt: r.signedAt })),
      admissions,
    });

    const log = appendAiLog(db, session, {
      feature: 'chart_summary',
      promptVersion: 'v1.1-chart-summary',
      patientId: pat.id,
      inputSummary: `Chart summary for ${pat.uhid} (${encounters.length} encounters, ${releasedLabs.length} labs)`,
      outputText: res.outputText,
      sourceLinks: res.sourceLinks,
      requiresClinicianSignoff: true,
      linkedRecordId: pat.id,
      phiExcluded: false,
    });

    persistDb(db);
    return log;
  },

  analyzeBillingAnomalies(session: SessionContext): AiInteractionLog {
    const db = getDb();
    requirePermission(db, session, 'ai_assistant.create', 'ai_assistant');
    requirePermission(db, session, 'billing.view', 'billing');
    assertFeatureEnabled(db, session, 'billing_anomaly');

    const branchId = session.branchId;
    const branch = db.branches.find((b) => b.id === branchId);
    const stays = filterTenantRecords(session, db.ipdStays).filter(
      (a) => a.branchId === branchId && a.status !== 'discharged'
    );

    const preDischargeFindings: {
      admissionId: string;
      ipdNumber: string;
      patientName: string;
      issuesCount: number;
      details: string[];
    }[] = [];

    for (const stay of stays) {
      try {
        const audit = revenueReportsApi.runPreDischargeAudit(session, stay.id);
        if (audit.leaks.length > 0) {
          preDischargeFindings.push({
            admissionId: stay.id,
            ipdNumber: stay.ipdNumber,
            patientName: stay.patientName,
            issuesCount: audit.leaks.length,
            details: audit.leaks.map((f) => f.title),
          });
        }
      } catch {
        // Ignore stays without audit data
      }
    }

    const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const charges = filterTenantRecords(session, db.charges).filter((c) => c.branchId === branchId);
    const staleCharges = charges.filter((c) => c.status === 'unbilled' && c.createdAt < sevenDaysAgo);
    const cancelledOrdCharges = charges.filter((c) => {
      if (c.status !== 'unbilled' || !c.sourceRef.startsWith('ord:')) return false;
      const ord = db.clinicalOrders.find((o) => o.id === c.sourceRef.slice(4));
      return ord?.status === 'cancelled';
    });
    const highDiscounts = filterTenantRecords(session, db.billingDocuments).filter(
      (b) =>
        b.branchId === branchId &&
        b.status !== 'cancelled_by_credit_note' &&
        b.grossPaise > 0 &&
        b.discountPaise / b.grossPaise >= 0.15
    );

    const res = MockAssistiveAiProvider.analyzeBillingAnomalies({
      branchName: branch?.name ?? branchId,
      preDischargeFindings,
      staleUnbilledCount: staleCharges.length,
      staleUnbilledPaise: staleCharges.reduce((s, c) => s + c.totalPaise, 0),
      cancelledOrderChargesCount: cancelledOrdCharges.length,
      highDiscountsCount: highDiscounts.length,
    });

    const log = appendAiLog(db, session, {
      feature: 'billing_anomaly',
      promptVersion: 'v1.0-rcm-anomaly',
      inputSummary: `Branch anomaly scan (${stays.length} stays, ${charges.length} ledger charges)`,
      outputText: res.outputText,
      sourceLinks: res.sourceLinks,
      requiresClinicianSignoff: false,
      phiExcluded: false,
    });

    persistDb(db);
    return log;
  },

  scoreNoShowRisk(
    session: SessionContext,
    appointmentId: string
  ): { log: AiInteractionLog; scorePercent: number; riskBand: 'low' | 'medium' | 'high'; factors: string[] } {
    const db = getDb();
    requirePermission(db, session, 'ai_assistant.create', 'ai_assistant');
    requirePermission(db, session, 'appointments.view', 'appointments');
    assertFeatureEnabled(db, session, 'no_show_risk');

    const apt = db.appointments.find((a) => a.id === appointmentId && a.deletedAt === null);
    if (!apt) throw new NotFoundError('Appointment not found.');
    assertTenantScope(db, session, apt.tenantId, 'appointments', apt.id);

    const patApts = filterTenantRecords(session, db.appointments).filter(
      (a) => a.patientId === apt.patientId && a.id !== apt.id
    );
    const priorNoShows = patApts.filter((a) => a.status === 'no_show').length;
    const priorCompleted = patApts.filter((a) => a.status === 'completed').length;
    const leadDays = Math.max(
      0,
      Math.round((new Date(apt.appointmentDate).getTime() - new Date(apt.bookedAt.slice(0, 10)).getTime()) / 86400000)
    );

    const scored = MockAssistiveAiProvider.scoreNoShowRisk({
      appointmentId: apt.id,
      patientUhid: apt.patientUhid,
      appointmentDate: apt.appointmentDate,
      slotTime: apt.slotTime,
      visitType: apt.visitType,
      source: apt.source,
      priorNoShows,
      priorCompleted,
      leadDays,
    });

    const log = appendAiLog(db, session, {
      feature: 'no_show_risk',
      promptVersion: 'v1.0-noshow-heuristic',
      patientId: apt.patientId,
      inputSummary: `No-show risk for ${apt.patientUhid} (${apt.appointmentDate} ${apt.slotTime})`,
      outputText: scored.outputText,
      sourceLinks: [
        {
          label: `Appointment ${apt.appointmentDate} ${apt.slotTime}`,
          recordType: 'patient',
          recordId: apt.patientId,
          route: '/opd/appointments',
        },
      ],
      requiresClinicianSignoff: false,
      linkedRecordId: apt.id,
      phiExcluded: false,
    });

    persistDb(db);
    return { log, scorePercent: scored.scorePercent, riskBand: scored.riskBand, factors: scored.factors };
  },

  answerOwnerKpiQuestion(
    session: SessionContext,
    question: string,
    periodDays = 30
  ): AiInteractionLog {
    const db = getDb();
    requirePermission(db, session, 'ai_assistant.create', 'ai_assistant');
    requirePermission(db, session, 'owner_analytics.view', 'owner_analytics');
    assertFeatureEnabled(db, session, 'owner_kpi_qa');

    if (!question.trim() || question.trim().length < 4) {
      throw new ValidationError('Enter an operational or financial question to query KPIs.');
    }

    // Strict zero-PHI gate: extract ONLY aggregated summaryTotals, departmentRevenue, and doctorProductivity counts
    const snapshot = analyticsApi.getOwnerDashboard(session, periodDays);
    const res = MockAssistiveAiProvider.answerOwnerKpiQuestion({
      question: question.trim(),
      periodDays,
      summaryTotals: snapshot.summaryTotals,
      departmentRevenue: snapshot.departmentRevenue,
      doctorProductivity: snapshot.doctorProductivity,
    });

    const log = appendAiLog(db, session, {
      feature: 'owner_kpi_qa',
      promptVersion: 'v1.0-owner-kpi-zerophi',
      inputSummary: `Owner KPI Q&A (${periodDays}d aggregate, zero PHI): "${question.trim().slice(0, 80)}"`,
      outputText: res.outputText,
      sourceLinks: res.sourceLinks,
      requiresClinicianSignoff: false,
      phiExcluded: true,
    });

    persistDb(db);
    return log;
  },
};
